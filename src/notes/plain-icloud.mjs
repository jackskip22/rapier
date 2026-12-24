// SPDX-License-Identifier: AGPL-3.0-only
import {createHTTP, jsonBody, fail, refuse, retryAfter} from './provider-http.mjs';
import {plainConflict, plainName, plainBytes, plainFolder} from './plain-store.mjs';
import {
	CLOUDKIT_API_ORIGIN,
	DEFAULT_CONTAINER_ID,
	cloudKitDatabaseUrl,
} from './icloud-auth.mjs';

export const DEFAULT_ZONE_NAME = 'RapierNotes';
export const RECORD_TYPE = 'RapierFile';
const FILE_MAX_BYTES = 50 * 1024 * 1024;
export const CHUNK_BYTES = 512 * 1024;
const CHUNK_WRITE_BYTES = 3 * CHUNK_BYTES;
const CHUNK_READ_RECORDS = 3;
const CLOUDKIT_JSON_MAX_BYTES = 8 * 1024 * 1024;
const CLOUDKIT_HEAD_JSON_BYTES = 2 * 1024 * 1024;
const CLOUDKIT_SMALL_JSON_BYTES = 256 * 1024;
const CONTAINER_PATTERN = /^iCloud\.[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;
const ZONE_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,254}$/;
const validApiToken = value => typeof value === 'string' && /^[A-Za-z0-9._-]{8,512}$/.test(value) && !/^PENDING/i.test(value);
const WEB_TOKEN_PATTERN = /^[^\x00-\x20\x7f]{8,4096}$/;
const REV_PATTERN = /^[^\x00-\x1f\x7f]{1,256}$/;
const HEX64 = /^[a-f0-9]{64}$/;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

const te = new TextEncoder();

async function sha256Hex(bytes) {
	const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
	return Array.from(digest, b => b.toString(16).padStart(2, '0')).join('');
}

export function toBase64(bytes) {
	let text = '';
	for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
	return btoa(text);
}
export function fromBase64(value) {
	if (typeof value !== 'string' || value.length % 4 !== 0 || !BASE64.test(value)) refuse('response', 'icloud sent unreadable file bytes. try syncing again');
	const text = atob(value), bytes = new Uint8Array(text.length);
	for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
	return bytes;
}
export const chunkCount = size => Math.max(1, Math.ceil(size / CHUNK_BYTES));
export const chunkName = (recordName, hash, index) => 'rc_' + recordName.slice(3) + '_' + hash.slice(0, 16) + '_' + index;
const chunkNames = (recordName, hash, size) => Array.from({length: chunkCount(size) - 1}, (_, i) => chunkName(recordName, hash, i + 1));

export async function recordNameForPath(fullPath) {
	if (typeof fullPath !== 'string' || !fullPath) refuse('authority', 'a file path is required');
	return 'rf_' + await sha256Hex(te.encode(fullPath));
}

function parseSafeInt(value) {
	const n = typeof value === 'number' ? value : typeof value === 'string' && /^(?:0|[1-9][0-9]{0,15})$/.test(value) ? Number(value) : NaN;
	if (!Number.isSafeInteger(n) || n < 0) refuse('response', 'icloud sent an unreadable file size. try syncing again');
	return n;
}

function icloudIdentity(options) {
	const containerId = options.containerId ?? DEFAULT_CONTAINER_ID;
	const environment = options.environment ?? 'production';
	const zoneName = options.zoneName ?? DEFAULT_ZONE_NAME;
	if (typeof containerId !== 'string' || containerId.length > 255 || !CONTAINER_PATTERN.test(containerId)) {
		refuse('connection', 'the icloud sync settings are not readable. stop syncing, then connect again.');
	}
	if (environment !== 'production' && environment !== 'development') {
		refuse('connection', 'the icloud sync settings are not readable. stop syncing, then connect again.');
	}
	if (typeof zoneName !== 'string' || !ZONE_PATTERN.test(zoneName)) {
		refuse('connection', 'the icloud sync settings are not readable. stop syncing, then connect again.');
	}
	const folder = plainFolder(options.folder ?? 'Rapier Notes', 'choose a folder name').join('/');
	return ['icloud', containerId, environment, zoneName, folder];
}

function classifyCloudKitError(serverErrorCode, status) {
	if (serverErrorCode === 'AUTHENTICATION_REQUIRED' || serverErrorCode === 'AUTHENTICATION_FAILED' || status === 401 || status === 421) {
		refuse('auth', 'sign in to iCloud again');
	}
	if (serverErrorCode === 'ACCESS_DENIED' || status === 403) {
		refuse('permission', 'iCloud refused access to this container');
	}
	if (serverErrorCode === 'QUOTA_EXCEEDED' || status === 413 || status === 507) {
		refuse('quota', 'your iCloud storage reached its limit; the note is kept');
	}
}

const API_HOST = new URL(CLOUDKIT_API_ORIGIN).hostname;
const rowEvidence = row => ({serverErrorCode: row.serverErrorCode, reason: typeof row.reason === 'string' ? row.reason.slice(0, 200) : ''});
async function atStep(step, host, run, status = () => undefined) {
	try { return await run(); }
	catch (error) {
		if (error && typeof error === 'object' && !Object.isFrozen(error) && error.step === undefined) {
			Object.assign(error, {step, host: error.host ?? host});
			if (error.status === undefined && status() !== undefined) error.status = status();
		}
		throw error;
	}
}

export function createICloudFileStore(options = {}) {
	const {fetch: fetchFn, signal} = options;
	if (typeof fetchFn !== 'function') refuse('fetch', 'an injected fetch is required');
	const identity = icloudIdentity(options);
	const [, containerId, environment, zoneName, customFolder] = identity;
	const authorizedFetch = options.authorizedFetch === true;
	const apiToken = authorizedFetch ? null : (options.apiToken ?? options.clientId ?? '');
	let webAuthToken = authorizedFetch ? null : (typeof options.token === 'string' ? options.token : options.token?.accessToken ?? '');
	if (!authorizedFetch) {
		if (!validApiToken(apiToken)) {
			refuse('client', 'the CloudKit web API token is required');
		}
		if (typeof webAuthToken !== 'string' || !WEB_TOKEN_PATTERN.test(webAuthToken)) {
			refuse('auth', 'sign in to iCloud again');
		}
	}
	const prefix = customFolder + '/';
	const clock = options.now ?? Date.now;
	const http = createHTTP({fetch: fetchFn, signal, timeoutMs: options.timeoutMs ?? 30000, wait: options.wait, detectBlock: options.detectBlock});
	const zoneID = Object.freeze({zoneName});
	let zoneKnown = false;

	function rotateToken(response) {
		if (authorizedFetch) return;
		const next = response.headers.get('x-apple-cloudkit-web-auth-token')?.trim();
		if (next && WEB_TOKEN_PATTERN.test(next) && next !== webAuthToken) {
			webAuthToken = next;
			options.onWebAuthToken?.(next);
		}
	}

	function ckPost(subpath, payload, options) {
		let seen;
		return atStep(subpath, new URL(CLOUDKIT_API_ORIGIN).hostname, () => ckPostOnce(subpath, payload, options, status => { seen = status; }), () => seen);
	}
	async function ckPostOnce(subpath, payload, {safe = false, max = CLOUDKIT_SMALL_JSON_BYTES} = {}, saw) {
		const bodyBytes = te.encode(JSON.stringify(payload));
		const res = await http.retry(() => {
			const url = cloudKitDatabaseUrl({
				containerId,
				environment,
				database: 'private',
				subpath,
				...(authorizedFetch ? {} : {apiToken, webAuthToken}),
			});
			return http.request(url, {
				origin: CLOUDKIT_API_ORIGIN,
				method: 'POST',
				headers: {'Content-Type': 'text/plain'},
				body: bodyBytes,
				maxBytes: max,
			});
		}, response => {
			saw(response.status);
			rotateToken(response);
			if (response.status === 429) {
				let retrySeconds;
				try { retrySeconds = jsonBody(response)?.retryAfter; } catch {}
				return {error: fail('rate', 'iCloud is busy for now; notes are kept', {status: 429}), delay: retryAfter(response, retrySeconds)};
			}
			if (response.status === 503 || response.status >= 500 && response.status !== 507) {
				let retrySeconds;
				try { retrySeconds = jsonBody(response)?.retryAfter; } catch {}
				return {error: fail('server', 'iCloud is not answering for now; notes are kept', {status: response.status}), delay: retryAfter(response, retrySeconds)};
			}
			return null;
		}, safe);
		rotateToken(res);
		let parsed = null;
		if (res.bytes.length) parsed = jsonBody(res);
		const topError = typeof parsed?.serverErrorCode === 'string' ? parsed.serverErrorCode : null;
		classifyCloudKitError(topError, res.status);
		if (topError === 'BAD_REQUEST' || topError === 'LIMIT_EXCEEDED') {
			throw fail('http', 'iCloud refused the request (HTTP ' + res.status + '); the note is kept',
				{status: res.status, serverErrorCode: topError, reason: typeof parsed.reason === 'string' ? parsed.reason.slice(0, 200) : ''});
		}
		return {status: res.status, body: parsed, serverErrorCode: topError};
	}

	const pathOf = file => prefix + plainName(file);

	async function lookupRecord(fullPath, {includeBytes = true} = {}) {
		const recordName = await recordNameForPath(fullPath);
		const desiredKeys = includeBytes ? ['path', 'hash', 'size', 'mtime', 'data'] : ['path', 'hash', 'size', 'mtime'];
		const {status, body, serverErrorCode} = await ckPost('records/lookup', {
			zoneID,
			records: [{recordName}],
			desiredKeys,
		}, {safe: true, max: includeBytes ? CLOUDKIT_HEAD_JSON_BYTES : CLOUDKIT_SMALL_JSON_BYTES});
		if (serverErrorCode === 'ZONE_NOT_FOUND' || serverErrorCode === 'NOT_FOUND' || status === 404) {
			return {zoneMissing: serverErrorCode === 'ZONE_NOT_FOUND', record: null};
		}
		if (status !== 200 || !Array.isArray(body?.records) || body.records.length !== 1) {
			refuse('response', 'icloud sent an unreadable reply while checking a file. try syncing again');
		}
		const item = body.records[0];
		if (typeof item?.serverErrorCode === 'string') {
			if (item.serverErrorCode === 'ZONE_NOT_FOUND') return {zoneMissing: true, record: null};
			if (item.serverErrorCode === 'NOT_FOUND') return {zoneMissing: false, record: null};
			classifyCloudKitError(item.serverErrorCode, status);
			refuse('provider', 'icloud could not read that file right now. try syncing again');
		}
		zoneKnown = true;
		if (item?.recordName !== recordName || item.recordType !== RECORD_TYPE || !REV_PATTERN.test(item.recordChangeTag || '')) {
			refuse('response', 'icloud sent an incomplete file reply. try syncing again');
		}
		const fields = item.fields;
		if (fields?.path?.value !== fullPath || typeof fields?.hash?.value !== 'string' || !HEX64.test(fields.hash.value)) {
			refuse('response', 'icloud sent details for another file. try syncing again');
		}
		const size = parseSafeInt(fields?.size?.value);
		if (size > FILE_MAX_BYTES) refuse('too_large', 'the file is larger than this sync reads');
		return {zoneMissing: false, record: item, recordName, size, hash: fields.hash.value};
	}

	async function readChunks(recordName, hash, size) {
		const names = chunkNames(recordName, hash, size), parts = [];
		for (let at = 0; at < names.length; at += CHUNK_READ_RECORDS) {
			const batch = names.slice(at, at + CHUNK_READ_RECORDS);
			const {status, body} = await ckPost('records/lookup', {zoneID, records: batch.map(name => ({recordName: name})), desiredKeys: ['data']},
				{safe: true, max: CLOUDKIT_JSON_MAX_BYTES});
			if (status !== 200 || !Array.isArray(body?.records) || body.records.length !== batch.length) {
				refuse('response', 'icloud sent an unreadable reply while reading a file. try syncing again');
			}
			for (const [i, item] of body.records.entries()) {
				if (item?.recordName !== batch[i] || typeof item.serverErrorCode === 'string') {
					if (item?.serverErrorCode && item.serverErrorCode !== 'NOT_FOUND') classifyCloudKitError(item.serverErrorCode, status);
					refuse('response', 'a file changed in icloud while it was read. try syncing again');
				}
				parts.push(fromBase64(item.fields?.data?.value ?? ''));
			}
		}
		return parts;
	}

	async function read(file, {statOnly = false} = {}) {
		const fullPath = pathOf(file);
		const found = await lookupRecord(fullPath, {includeBytes: !statOnly});
		if (!found.record) return null;
		if (statOnly) return {rev: found.record.recordChangeTag, size: found.size, hash: found.hash};
		const fields = found.record.fields;
		const parts = [fromBase64(fields?.data?.value ?? ''), ...await readChunks(found.recordName, found.hash, found.size)];
		const bytes = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
		let at = 0; for (const part of parts) { bytes.set(part, at); at += part.length; }
		if (bytes.length !== found.size || await sha256Hex(bytes) !== found.hash) {
			refuse('response', 'a file read from icloud did not match what was saved. try syncing again');
		}
		return {bytes, rev: found.record.recordChangeTag};
	}

	async function ensureZone() {
		if (zoneKnown) return;
		const {status, body, serverErrorCode} = await ckPost('zones/modify', {
			operations: [{operationType: 'create', zone: {zoneID}}],
		});
		if (serverErrorCode === 'EXISTS') {
			zoneKnown = true;
			return;
		}
		if (status !== 200 || !Array.isArray(body?.zones) || body.zones.length !== 1) {
			refuse('response', 'icloud did not confirm the sync folder. try syncing again');
		}
		const item = body.zones[0];
		if (typeof item?.serverErrorCode === 'string' && item.serverErrorCode !== 'EXISTS') {
			classifyCloudKitError(item.serverErrorCode, status);
			refuse('provider', 'icloud could not set up the sync folder. try syncing again');
		}
		if (item?.zoneID?.zoneName && item.zoneID.zoneName !== zoneName) {
			refuse('response', 'icloud opened a different sync folder');
		}
		zoneKnown = true;
	}

	async function write(file, bytes, condition) {
		plainBytes(bytes, FILE_MAX_BYTES);
		const create = condition.ifAbsent === true;
		const operationType = create ? 'create' : REV_PATTERN.test(condition.ifRev || '') ? 'replace'
			: refuse('conditional', 'a file is written only as new or over the recordChangeTag last read');
		await ensureZone();
		const fullPath = pathOf(file);
		const [recordName, fileHash] = await Promise.all([recordNameForPath(fullPath), sha256Hex(bytes)]);
		const before = await lookupRecord(fullPath, {includeBytes: false});
		if (create ? before.record : !before.record || before.record.recordChangeTag !== condition.ifRev) throw plainConflict();
		const parts = Array.from({length: chunkCount(bytes.length)}, (_, i) => bytes.subarray(i * CHUNK_BYTES, (i + 1) * CHUNK_BYTES));
		const names = chunkNames(recordName, fileHash, bytes.length);
		for (let at = 0; at < names.length;) {
			const operations = [];
			for (let sent = 0; at < names.length && (sent === 0 || sent + parts[at + 1].length <= CHUNK_WRITE_BYTES); at++) {
				sent += parts[at + 1].length;
				operations.push({operationType: 'forceReplace', record: {recordName: names[at], recordType: RECORD_TYPE,
					fields: {data: {value: toBase64(parts[at + 1]), type: 'BYTES'}}}});
			}
			const staged = await ckPost('records/modify', {zoneID, operations, desiredKeys: []}, {max: CLOUDKIT_JSON_MAX_BYTES});
			if (staged.serverErrorCode === 'ZONE_NOT_FOUND') refuse('connection', 'your icloud sync folder was removed. stop syncing, then connect again.');
			const rows = staged.body?.records;
			if (staged.status !== 200 || !Array.isArray(rows) || rows.length !== operations.length) {
				refuse('http', 'iCloud did not confirm part of a file (HTTP ' + staged.status + '); the note is kept');
			}
			for (const row of rows) {
				if (typeof row?.serverErrorCode === 'string') {
					classifyCloudKitError(row.serverErrorCode, staged.status);
					throw fail('provider', 'icloud could not save part of that file right now. try syncing again', rowEvidence(row));
				}
			}
		}
		const kept = new Set(names);
		const stale = before.record ? chunkNames(recordName, before.hash, before.size).filter(name => !kept.has(name)) : [];
		const modified = await ckPost('records/modify', {
			zoneID,
			atomic: true,
			operations: [{
				operationType,
				record: {
					recordName,
					recordType: RECORD_TYPE,
					...(create ? {} : {recordChangeTag: condition.ifRev}),
					fields: {
						path: {value: fullPath, type: 'STRING'},
						hash: {value: fileHash, type: 'STRING'},
						size: {value: bytes.length, type: 'INT64'},
						mtime: {value: clock(), type: 'TIMESTAMP'},
						data: {value: toBase64(parts[0]), type: 'BYTES'},
					},
				},
				desiredKeys: [],
			}, ...stale.map(name => ({operationType: 'forceDelete', record: {recordName: name, recordType: RECORD_TYPE}}))],
		});
		if (modified.serverErrorCode === 'CONFLICT' || modified.serverErrorCode === 'EXISTS' ||
			(!create && modified.serverErrorCode === 'NOT_FOUND')) {
			throw plainConflict();
		}
		if (modified.serverErrorCode === 'ZONE_NOT_FOUND') {
			refuse('connection', 'your icloud sync folder was removed. stop syncing, then connect again.');
		}
		if (modified.status !== 200 || !Array.isArray(modified.body?.records) || modified.body.records.length !== 1 + stale.length) {
			refuse('http', 'iCloud did not confirm the record save (HTTP ' + modified.status + '); the note is kept');
		}
		const saved = modified.body.records[0];
		if (typeof saved?.serverErrorCode === 'string') {
			if (saved.serverErrorCode === 'CONFLICT' || saved.serverErrorCode === 'EXISTS' ||
				(!create && saved.serverErrorCode === 'NOT_FOUND')) {
				throw plainConflict();
			}
			if (saved.serverErrorCode === 'ZONE_NOT_FOUND') refuse('connection', 'your icloud sync folder was removed. stop syncing, then connect again.');
			classifyCloudKitError(saved.serverErrorCode, modified.status);
			const cause = modified.body.records.find(row => typeof row?.serverErrorCode === 'string' && row.serverErrorCode !== 'ATOMIC_ERROR') || saved;
			throw fail('provider', 'icloud could not save that file right now. try syncing again', rowEvidence(cause));
		}
		if (saved?.recordName !== recordName || !REV_PATTERN.test(saved.recordChangeTag || '')) {
			refuse('response', 'icloud did not return a file version after saving. try syncing again');
		}
		return {rev: saved.recordChangeTag};
	}

	return Object.freeze({
		stat: async file => { const path = plainName(file); return atStep('records/lookup', API_HOST, () => read(path, {statOnly: true})); },
		get: async file => { const path = plainName(file); return atStep('records/lookup', API_HOST, () => read(path)); },
		put: async (file, bytes, condition = {}) => { const path = plainName(file); return atStep('records/modify', API_HOST, () => write(path, bytes, condition)); },
	});
}

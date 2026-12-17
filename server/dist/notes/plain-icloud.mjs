// SPDX-License-Identifier: AGPL-3.0-only
import {createHTTP, jsonBody, fail, refuse, retryAfter} from './provider-http.mjs';
import {plainConflict, plainName, plainIgnoredName, plainBytes, plainFolder} from './plain-store.mjs';
import {plainPoll} from './plain-poll.mjs';
import {createPlainDestination} from './plain-destination.mjs';
import {
	CLOUDKIT_API_ORIGIN,
	DEFAULT_CONTAINER_ID,
	cloudKitDatabaseUrl,
	isICloudContentOrigin,
} from './icloud-auth.mjs';

export const DEFAULT_ZONE_NAME = 'RapierNotes';
export const RECORD_TYPE = 'RapierFile';
export const CLOUDKIT_ASSET_MAX_BYTES = 50 * 1024 * 1024;
const CLOUDKIT_JSON_MAX_BYTES = 8 * 1024 * 1024;
const CLOUDKIT_SMALL_JSON_BYTES = 256 * 1024;
const RESULTS_LIMIT = 200;
const MAX_LIST_ROWS = 100000;
const MARKER = '.rapier-sync';
const HIDDEN_AREAS = new Set(['.rapier/history', '.rapier/removed']);
const AREAS = new Set(['attachments', 'audio', '.rapier-settings', ...HIDDEN_AREAS]);
const CONTAINER_PATTERN = /^iCloud\.[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;
const ZONE_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,254}$/;
const validApiToken = value => typeof value === 'string' && /^[A-Za-z0-9._-]{8,512}$/.test(value) && !/^PENDING/i.test(value);
const WEB_TOKEN_PATTERN = /^[^\x00-\x20\x7f]{8,4096}$/;
const RECORD_NAME_PATTERN = /^rf_[a-f0-9]{64}$/;
const REV_PATTERN = /^[^\x00-\x1f\x7f]{1,256}$/;
const HEX64 = /^[a-f0-9]{64}$/;

const te = new TextEncoder();

async function sha256Hex(bytes) {
	const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
	return Array.from(digest, b => b.toString(16).padStart(2, '0')).join('');
}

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

function checkedAssetUrl(value, leafName = null) {
	if (typeof value !== 'string' || !value || value.length > 8192) refuse('authority', 'icloud did not supply a valid file link. try syncing again');
	const expanded = leafName === null ? value : value.replaceAll('${f}', encodeURIComponent(leafName));
	const url = URL.parse(expanded);
	if (!url || url.protocol !== 'https:' || url.port || url.username || url.password || url.hash || !isICloudContentOrigin(url.origin)) {
		refuse('authority', 'icloud pointed to an unknown site outside apple. nothing was sent there');
	}
	return url;
}

export function createICloudPlainStore(options = {}) {
	return icloudPlainStore(options);
}

function icloudPlainStore(options, shared = null, area = null) {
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
	const rootPrefix = customFolder + '/';
	const prefix = rootPrefix + (area ? area + '/' : '');
	const clock = options.now ?? Date.now;
	const http = shared?.http || createHTTP({fetch: fetchFn, signal, timeoutMs: options.timeoutMs ?? 30000, wait: options.wait, detectBlock: options.detectBlock});
	const zoneID = Object.freeze({zoneName});

	function rotateToken(response) {
		if (authorizedFetch) return;
		const next = response.headers.get('x-apple-cloudkit-web-auth-token')?.trim();
		if (next && WEB_TOKEN_PATTERN.test(next) && next !== webAuthToken) {
			webAuthToken = next;
			options.onWebAuthToken?.(next);
		}
	}

	async function ckPost(subpath, payload, {safe = false, max = CLOUDKIT_SMALL_JSON_BYTES} = {}) {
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
		return {status: res.status, body: parsed, serverErrorCode: topError};
	}

	const checkedName = file => plainName(file, {area});
	const pathOf = file => prefix + checkedName(file);
	const noteName = file => {
		checkedName(file);
		if (file === MARKER) refuse('authority', 'that file is reserved for sync');
		return file;
	};

	async function lookupRecord(fullPath, {includeAsset = true} = {}) {
		const recordName = await recordNameForPath(fullPath);
		const desiredKeys = includeAsset ? ['path', 'hash', 'size', 'mtime', 'asset'] : ['path', 'hash', 'size', 'mtime'];
		const {status, body, serverErrorCode} = await ckPost('records/lookup', {
			zoneID,
			records: [{recordName}],
			desiredKeys,
		}, {safe: true});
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
		shared.markZonePresent();
		if (item?.recordName !== recordName || item.recordType !== RECORD_TYPE || !REV_PATTERN.test(item.recordChangeTag || '')) {
			refuse('response', 'icloud sent an incomplete file reply. try syncing again');
		}
		const fields = item.fields;
		if (fields?.path?.value !== fullPath || typeof fields?.hash?.value !== 'string' || !HEX64.test(fields.hash.value)) {
			refuse('response', 'icloud sent details for another file. try syncing again');
		}
		const size = parseSafeInt(fields?.size?.value);
		if (size > CLOUDKIT_ASSET_MAX_BYTES) refuse('too_large', 'the file exceeds the CloudKit Asset size limit');
		return {zoneMissing: false, record: item, size, hash: fields.hash.value};
	}

	async function read(file, {statOnly = false} = {}) {
		const fullPath = pathOf(file);
		const found = await lookupRecord(fullPath, {includeAsset: !statOnly});
		if (!found.record) return null;
		if (statOnly) return {rev: found.record.recordChangeTag, size: found.size, hash: found.hash};
		const leaf = fullPath.slice(fullPath.lastIndexOf('/') + 1);
		const downloadUrl = checkedAssetUrl(found.record.fields?.asset?.value?.downloadURL, leaf);
		const assetRes = await http.retry(() => http.request(downloadUrl.href, {
			origin: downloadUrl.origin,
			method: 'GET',
			maxBytes: CLOUDKIT_ASSET_MAX_BYTES,
		}), response => response.status === 429 || response.status >= 500
			? {error: fail(response.status === 429 ? 'rate' : 'server', 'iCloud asset download is busy; notes are kept', {status: response.status}), delay: retryAfter(response)}
			: null, true);
		if (assetRes.status !== 200) refuse('http', 'iCloud did not return the file bytes (HTTP ' + assetRes.status + ')');
		if (assetRes.bytes.length !== found.size || await sha256Hex(assetRes.bytes) !== found.hash) {
			refuse('response', 'a file downloaded from icloud did not match what was saved. try syncing again');
		}
		return {bytes: assetRes.bytes, rev: found.record.recordChangeTag};
	}

	async function ensureZone() {
		if (shared.zonePresent()) return;
		const {status, body, serverErrorCode} = await ckPost('zones/modify', {
			operations: [{operationType: 'create', zone: {zoneID}}],
		});
		if (serverErrorCode === 'EXISTS') {
			shared.markZonePresent();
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
		shared.markZonePresent();
	}

	async function write(file, bytes, condition) {
		plainBytes(bytes, CLOUDKIT_ASSET_MAX_BYTES);
		const create = condition.ifAbsent === true;
		const operationType = create ? 'create' : REV_PATTERN.test(condition.ifRev || '') ? 'replace'
			: refuse('conditional', 'a file is written only as new or over the recordChangeTag last read');
		if (file !== MARKER) await shared.destination.beforeWrite();
		else await ensureZone();
		const fullPath = pathOf(file);
		const [recordName, fileHash] = await Promise.all([recordNameForPath(fullPath), sha256Hex(bytes)]);
		const uploadReq = await ckPost('assets/upload', {
			zoneID,
			tokens: [{recordName, recordType: RECORD_TYPE, fieldName: 'asset'}],
		});
		if (uploadReq.serverErrorCode === 'ZONE_NOT_FOUND') {
			refuse('connection', 'your icloud sync folder was removed. stop syncing, then connect again.');
		}
		if (uploadReq.status !== 200 || !Array.isArray(uploadReq.body?.tokens) || uploadReq.body.tokens.length !== 1) {
			refuse('response', 'icloud did not start the file upload. try syncing again');
		}
		const tokenRow = uploadReq.body.tokens[0];
		if (typeof tokenRow?.serverErrorCode === 'string') {
			if (tokenRow.serverErrorCode === 'ZONE_NOT_FOUND') refuse('connection', 'your icloud sync folder was removed. stop syncing, then connect again.');
			classifyCloudKitError(tokenRow.serverErrorCode, uploadReq.status);
			refuse('provider', 'icloud could not upload that file right now. try syncing again');
		}
		const uploadUrl = checkedAssetUrl(tokenRow?.url);
		const uploaded = await http.request(uploadUrl.href, {
			origin: uploadUrl.origin,
			method: 'POST',
			headers: {},
			body: bytes,
			maxBytes: CLOUDKIT_SMALL_JSON_BYTES,
		});
		if (uploaded.status === 413 || uploaded.status === 507) {
			refuse('quota', 'your iCloud storage reached its limit; the note is kept');
		}
		if (uploaded.status !== 200 && uploaded.status !== 201) {
			refuse('http', 'iCloud did not confirm the asset upload (HTTP ' + uploaded.status + '); the note is kept');
		}
		const singleFile = jsonBody(uploaded)?.singleFile;
		if (!singleFile || typeof singleFile !== 'object' || Array.isArray(singleFile)) {
			refuse('response', 'icloud did not confirm the uploaded file. try syncing again');
		}
		const modified = await ckPost('records/modify', {
			zoneID,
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
						asset: {value: singleFile, type: 'ASSET'},
					},
				},
			}],
		});
		if (modified.serverErrorCode === 'CONFLICT' || modified.serverErrorCode === 'EXISTS' ||
			(!create && modified.serverErrorCode === 'NOT_FOUND')) {
			throw plainConflict();
		}
		if (modified.serverErrorCode === 'ZONE_NOT_FOUND') {
			refuse('connection', 'your icloud sync folder was removed. stop syncing, then connect again.');
		}
		if (modified.status !== 200 || !Array.isArray(modified.body?.records) || modified.body.records.length !== 1) {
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
			refuse('provider', 'icloud could not save that file right now. try syncing again');
		}
		if (saved?.recordName !== recordName || !REV_PATTERN.test(saved.recordChangeTag || '')) {
			refuse('response', 'icloud did not return a file version after saving. try syncing again');
		}
		return {rev: saved.recordChangeTag};
	}

	if (!shared) {
		let rows = new Map(), acceptedSyncToken = null, ready = null, held = null, listedMarkerRev = null, zoneKnown = false;
		const check = (network = true) => { if (held) throw held; if (network) http.check(); };
		const readMarker = async () => {
			const row = await read(MARKER);
			if (listedMarkerRev !== null && row && row.rev !== listedMarkerRev) {
				held = Object.assign(new Error('the sync folder changed during sync. try syncing again.'), {code: 'connection'});
				throw held;
			}
			return row;
		};
		const statMarker = () => read(MARKER, {statOnly: true});
		const destination = createPlainDestination({
			disk: options.disk,
			place: options.place,
			identity: () => identity,
			read: readMarker,
			write: bytes => write(MARKER, bytes, {ifAbsent: true}),
			stat: statMarker,
		});
		const scopedPath = path => {
			if (typeof path !== 'string' || !path || path.split('/').some(part => !part || part === '.' || part === '..')) {
				refuse('authority', 'the listing names a path outside the connected folder');
			}
			return path;
		};
		const storedRow = row => {
			if (!row || typeof row.recordName !== 'string' || !RECORD_NAME_PATTERN.test(row.recordName) ||
				typeof row.path !== 'string' || !REV_PATTERN.test(row.rev || '') ||
				!Number.isSafeInteger(row.size) || row.size < 0 ||
				typeof row.hash !== 'string' || !HEX64.test(row.hash)) {
				refuse('response', 'icloud sent an incomplete folder listing. try syncing again');
			}
			scopedPath(row.path);
			return {recordName: row.recordName, path: row.path, rev: row.rev, size: row.size, hash: row.hash, mtime: Number.isSafeInteger(row.mtime) ? row.mtime : 0};
		};
		async function restore() {
			const saved = await destination.cursor();
			if (typeof saved?.syncToken !== 'string' || !saved.syncToken || saved.syncToken.length > 4096 || !Array.isArray(saved.rows)) return;
			const staged = new Map();
			try {
				for (const value of saved.rows) {
					const row = storedRow(value);
					if (staged.has(row.path)) return;
					staged.set(row.path, row);
				}
			} catch { return; }
			if (staged.get(MARKER)?.size !== 33) return;
			await destination.check(staged.get(MARKER));
			http.check();
			rows = staged;
			acceptedSyncToken = saved.syncToken;
		}
		async function connect() {
			check();
			ready ??= (async () => { await destination.connect(); await restore(); return true; })();
			try { await ready; } catch (error) { ready = null; throw error; }
			destination.place; check(); return true;
		}
		async function scan() {
			await connect();
			let token = acceptedSyncToken;
			let staged = token === null ? new Map() : new Map(rows);
			let byRecordName = new Map([...staged.values()].map(row => [row.recordName, row.path]));
			let resets = 0;
			const tokens = new Set();
			for (let pages = 0; pages < 1000; pages++) {
				const {status, body, serverErrorCode} = await ckPost('changes/zone', {
					zones: [{
						zoneID,
						resultsLimit: RESULTS_LIMIT,
						desiredKeys: ['path', 'hash', 'size', 'mtime'],
						...(token === null ? {} : {syncToken: token}),
					}],
				}, {safe: true, max: CLOUDKIT_JSON_MAX_BYTES});
				const zoneRow = Array.isArray(body?.zones) && body.zones.length === 1 ? body.zones[0] : null;
				const zoneErr = zoneRow?.serverErrorCode || serverErrorCode;
				if (zoneErr === 'CHANGE_TOKEN_EXPIRED' && token !== null && resets < 2) {
					resets++;
					token = null;
					staged = new Map();
					byRecordName = new Map();
					tokens.clear();
					continue;
				}
				if (zoneErr === 'ZONE_NOT_FOUND') {
					held = Object.assign(new Error('the sync destination changed'), {code: 'connection'});
					throw held;
				}
				if (zoneErr) {
					classifyCloudKitError(zoneErr, status);
					refuse('provider', 'icloud could not check for changes right now. try syncing again');
				}
				if (status !== 200 || !zoneRow || zoneRow.zoneID?.zoneName !== zoneName || !Array.isArray(zoneRow.records) ||
					typeof zoneRow.syncToken !== 'string' || !zoneRow.syncToken || zoneRow.syncToken.length > 4096) {
					refuse('response', 'icloud sent an unreadable folder list. try syncing again');
				}
				zoneKnown = true;
				for (const item of zoneRow.records) {
					if (typeof item?.recordName !== 'string') refuse('response', 'icloud sent an incomplete folder list. try syncing again');
					if (!RECORD_NAME_PATTERN.test(item.recordName)) continue;
					if (item.deleted === true) {
						const oldPath = byRecordName.get(item.recordName);
						if (oldPath !== undefined) {
							staged.delete(oldPath);
							byRecordName.delete(item.recordName);
						}
						continue;
					}
					if ('deleted' in item && item.deleted !== false) refuse('response', 'icloud sent an incomplete folder list. try syncing again');
					if (item.recordType !== RECORD_TYPE) continue;
					if (!REV_PATTERN.test(item.recordChangeTag || '')) refuse('response', 'icloud listed a file without a readable version. try syncing again');
					const fullPath = item.fields?.path?.value;
					if (typeof fullPath !== 'string' || await recordNameForPath(fullPath) !== item.recordName) {
						refuse('authority', 'icloud sent a mismatched file name');
					}
					if (!fullPath.startsWith(rootPrefix)) continue;
					const relPath = scopedPath(fullPath.slice(rootPrefix.length));
					const size = parseSafeInt(item.fields?.size?.value);
					const hash = item.fields?.hash?.value;
					const mtime = item.fields?.mtime?.value !== undefined ? parseSafeInt(item.fields.mtime.value) : 0;
					const row = storedRow({recordName: item.recordName, path: relPath, rev: item.recordChangeTag, size, hash, mtime});
					staged.set(relPath, row);
					byRecordName.set(row.recordName, relPath);
				}
				if (staged.size > MAX_LIST_ROWS) refuse('too_large', 'the folder has too many files to list in one sync');
				const more = zoneRow.moreComing === true;
				if (!more) {
					listedMarkerRev = staged.get(MARKER)?.rev ?? null;
					try { await destination.check(staged.get(MARKER)); }
					finally { listedMarkerRev = null; }
					if (staged.get(MARKER)?.size !== 33) refuse('connection', 'the sync folder does not match. stop syncing, then connect again.');
					await destination.save({syncToken: zoneRow.syncToken, rows: [...staged.values()]});
					check();
					rows = staged;
					acceptedSyncToken = zoneRow.syncToken;
					return;
				}
				if (!zoneRow.records.length || zoneRow.syncToken === token || tokens.has(zoneRow.syncToken)) {
					refuse('cursor', 'icloud did not finish listing your folder. try syncing again');
				}
				tokens.add(zoneRow.syncToken);
				token = zoneRow.syncToken;
			}
			refuse('too_large', 'the folder has too many files to list in one sync');
		}
		async function destinationIdentity({create = false} = {}) {
			check();
			await destination.connect({create});
			await connect();
			return Object.freeze({
				containerId,
				environment,
				zoneName,
				folder: customFolder,
				marker: destination.marker,
				storePlace: destination.place,
			});
		}
		shared = {
			http,
			destination,
			destinationIdentity,
			connect,
			check,
			poll: plainPoll(scan),
			rows: () => rows,
			zonePresent: () => zoneKnown,
			markZonePresent: () => { zoneKnown = true; },
		};
	}

	const areas = new Map();
	return Object.freeze({
		pause: http.pause,
		prefix,
		get place() {
			shared.check(false);
			return area ? JSON.stringify([...JSON.parse(shared.destination.place), area]) : shared.destination.place;
		},
		get marker() { return shared.destination.marker; },
		connect: shared.connect,
		destinationIdentity: shared.destinationIdentity,
		async beginPoll() {
			await shared.connect();
			shared.destination.beginPass();
			try { await shared.poll.begin(); } catch (error) { shared.destination.endPass(); throw error; }
		},
		endPoll() { shared.poll.end(); shared.destination.endPass(); },
		markerRows() {
			shared.check();
			const row = shared.rows().get(MARKER);
			return row ? [{name: MARKER, rev: row.rev, size: row.size}] : [];
		},
		area: name => {
			if (area || !AREAS.has(name)) refuse('authority', 'only attachments and audio are sync areas');
			if (!areas.has(name)) areas.set(name, icloudPlainStore(options, shared, name));
			return areas.get(name);
		},
		async list() {
			shared.check();
			await shared.connect();
			await shared.poll.read();
			shared.check();
			const relative = prefix.slice(rootPrefix.length);
			return [...shared.rows().values()]
				.filter(row => row.path.startsWith(relative) &&
					row.path.slice(relative.length) !== MARKER &&
					!row.path.slice(relative.length).includes('/') &&
					!plainIgnoredName(row.path.slice(relative.length)))
				.map(({path, rev, size}) => ({name: path.slice(relative.length), rev, size}));
		},
		async get(file) {
			checkedName(file);
			await shared.connect();
			return read(file);
		},
		async put(file, bytes, condition = {}) {
			noteName(file);
			await shared.connect();
			shared.destination.beginPass();
			try { return await write(file, bytes, condition); }
			finally { shared.destination.endPass(); }
		},
		async remove(file, {ifRev} = {}) {
			noteName(file);
			await shared.connect();
			if (!REV_PATTERN.test(ifRev || '')) refuse('conditional', 'a file is removed only at the recordChangeTag last read');
			shared.destination.beginPass();
			try {
				await shared.destination.beforeWrite();
				const fullPath = pathOf(file);
				const recordName = await recordNameForPath(fullPath);
				const modified = await ckPost('records/modify', {
					zoneID,
					operations: [{
						operationType: 'delete',
						record: {recordName, recordType: RECORD_TYPE, recordChangeTag: ifRev},
					}],
				});
				if (modified.serverErrorCode === 'NOT_FOUND') return false;
				if (modified.serverErrorCode === 'CONFLICT') throw plainConflict();
				if (modified.serverErrorCode === 'ZONE_NOT_FOUND') refuse('connection', 'your icloud sync folder was removed. stop syncing, then connect again.');
				if (modified.status !== 200 || !Array.isArray(modified.body?.records) || modified.body.records.length !== 1) {
					refuse('http', 'iCloud did not confirm the deletion (HTTP ' + modified.status + ')');
				}
				const removed = modified.body.records[0];
				if (typeof removed?.serverErrorCode === 'string') {
					if (removed.serverErrorCode === 'NOT_FOUND') return false;
					if (removed.serverErrorCode === 'CONFLICT') throw plainConflict();
					if (removed.serverErrorCode === 'ZONE_NOT_FOUND') refuse('connection', 'your icloud sync folder was removed. stop syncing, then connect again.');
					classifyCloudKitError(removed.serverErrorCode, modified.status);
					refuse('provider', 'icloud could not remove that file right now. try syncing again');
				}
				if (removed?.recordName !== recordName || removed.deleted !== true) {
					refuse('response', 'icloud did not confirm removing that file. try syncing again');
				}
				return true;
			} finally { shared.destination.endPass(); }
		},
	});
}

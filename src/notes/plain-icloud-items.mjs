// SPDX-License-Identifier: AGPL-3.0-only
import {createHTTP, jsonBody, fail, refuse, retryAfter} from './provider-http.mjs';
import {plainConflict, plainName, areaName, areaPrefix, plainBytes} from './plain-store.mjs';
import {plainPoll} from './plain-poll.mjs';
import {createPlainDestination} from './plain-destination.mjs';
import {CLOUDKIT_API_ORIGIN, DEFAULT_CONTAINER_ID, cloudKitDatabaseUrl} from './icloud-auth.mjs';

export const ITEM_ZONE = 'RapierNotes';
export const ITEM_TYPE = 'RapierItem';
export const KEY_RECORD = 'key';
export const PART_BYTES = 512 * 1024;
export const ITEM_MAX_BYTES = 50 * 1024 * 1024;
const PARTS_A_REQUEST = 2;
const FULL_JSON = 8 * 1024 * 1024, SMALL_JSON = 256 * 1024;
const RESULTS_LIMIT = 200, MAX_LIST_ROWS = 100000, DAY = 86400000;
const MARKER = '.rapier-sync';
const AREAS = new Set(['files', '.rapier-cards', '.rapier-settings', '.rapier/history', '.rapier/removed']);
const CONTAINER_PATTERN = /^iCloud\.[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;
const ZONE_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,254}$/;
const WEB_TOKEN_PATTERN = /^[^\x00-\x20\x7f]{8,4096}$/;
const REV_PATTERN = /^[^\x00-\x1f\x7f]{1,256}$/;
const HEX64 = /^[a-f0-9]{64}$/, HEX32 = /^[a-f0-9]{32}$/, VERSION = /^[a-f0-9]{16}$/;
const FILE_RECORD = /^f_[a-f0-9]{64}$/, PART_RECORD = /^p_[a-f0-9]{64}_[a-f0-9]{16}_[1-9][0-9]{0,2}$/;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
const BUSY = new Set(['ZONE_BUSY', 'THROTTLED', 'TRY_AGAIN_LATER', 'SERVICE_UNAVAILABLE']);
const API_HOST = new URL(CLOUDKIT_API_ORIGIN).hostname;
const te = new TextEncoder(), td = new TextDecoder('utf-8', {fatal: true});

const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
const random = size => crypto.getRandomValues(new Uint8Array(size));
const sha256 = async bytes => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));
function toBase64(bytes) {
	let text = '';
	for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
	return btoa(text);
}
function fromBase64(value) {
	if (typeof value !== 'string' || value.length % 4 !== 0 || !BASE64.test(value)) refuse('response', 'icloud sent incomplete file details. try syncing again');
	const text = atob(value), bytes = new Uint8Array(text.length);
	for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
	return bytes;
}
export const partCount = size => Math.max(1, Math.ceil(size / PART_BYTES)) - 1;
export const partNames = (record, ver, size) => Array.from({length: partCount(size)}, (_, i) => 'p_' + record.slice(2) + '_' + ver + '_' + (i + 1));
export async function createItemNames(keyBytes) {
	const key = await crypto.subtle.importKey('raw', keyBytes, {name: 'HMAC', hash: 'SHA-256'}, false, ['sign']);
	return async path => 'f_' + hex(new Uint8Array(await crypto.subtle.sign('HMAC', key, te.encode(path))));
}
const text = value => ({value, type: 'STRING', isEncrypted: true});
const binary = bytes => ({value: toBase64(bytes), type: 'BYTES', isEncrypted: true});

function refusedBy(code, status) {
	if (code === 'AUTHENTICATION_REQUIRED' || code === 'AUTHENTICATION_FAILED' || status === 401 || status === 421) refuse('auth', 'sign in to iCloud again');
	if (code === 'ACCESS_DENIED' || status === 403) refuse('permission', 'iCloud refused access to this container');
	if (code === 'QUOTA_EXCEEDED' || status === 413 || status === 507) refuse('quota', 'your iCloud storage reached its limit; the note is kept');
}
const removed = () => refuse('connection', 'your icloud sync folder was replaced. stop syncing, then connect again.');
const evidence = row => ({serverErrorCode: row.serverErrorCode, reason: typeof row.reason === 'string' ? row.reason.slice(0, 200) : ''});

export function createICloudPlainStore(options = {}) {
	const {fetch: fetchFn, signal, authorizedFetch = false, containerId = DEFAULT_CONTAINER_ID, environment = 'production', zoneName = ITEM_ZONE} = options;
	if (typeof fetchFn !== 'function') refuse('fetch', 'an injected fetch is required');
	if (typeof containerId !== 'string' || containerId.length > 255 || !CONTAINER_PATTERN.test(containerId) || !['production', 'development'].includes(environment) ||
		typeof zoneName !== 'string' || !ZONE_PATTERN.test(zoneName)) refuse('connection', 'the icloud sync settings are not readable. stop syncing, then connect again.');
	const apiToken = authorizedFetch ? null : options.apiToken ?? '';
	let webAuthToken = authorizedFetch ? null : typeof options.token === 'string' ? options.token : options.token?.accessToken ?? '';
	if (!authorizedFetch) {
		if (typeof apiToken !== 'string' || !/^[A-Za-z0-9._-]{8,512}$/.test(apiToken) || /^PENDING/i.test(apiToken)) refuse('client', 'the CloudKit web API token is required');
		if (typeof webAuthToken !== 'string' || !WEB_TOKEN_PATTERN.test(webAuthToken)) refuse('auth', 'sign in to iCloud again');
	}
	const clock = options.now ?? Date.now, zoneID = Object.freeze({zoneName});
	const http = createHTTP({fetch: fetchFn, signal, timeoutMs: options.timeoutMs ?? 30000, wait: options.wait, detectBlock: options.detectBlock});

	async function ask(step, payload, {safe = false, max = SMALL_JSON} = {}) {
		let status;
		const body = te.encode(JSON.stringify(payload));
		const once = () => http.retry(() => http.request(cloudKitDatabaseUrl({containerId, environment, database: 'private', subpath: step,
			...(authorizedFetch ? {} : {apiToken, webAuthToken})}), {origin: CLOUDKIT_API_ORIGIN, method: 'POST',
			headers: {'Content-Type': 'text/plain'}, body, maxBytes: max}), response => {
			status = response.status;
			const next = authorizedFetch ? null : response.headers.get('x-apple-cloudkit-web-auth-token')?.trim();
			if (next && WEB_TOKEN_PATTERN.test(next) && next !== webAuthToken) { webAuthToken = next; options.onWebAuthToken?.(next); }
			if (status !== 429 && (status < 500 || status === 507)) return null;
			let seconds; try { seconds = jsonBody(response)?.retryAfter; } catch {}
			return {error: status === 429 ? fail('rate', 'iCloud is busy for now; notes are kept', {status}) : fail('server', 'iCloud is not answering for now; notes are kept', {status}), delay: retryAfter(response, seconds)};
		}, safe);
		try {
			for (let attempt = 0; ; attempt++) {
				const response = await once(), reply = response.bytes.length ? jsonBody(response) : null;
				const rows = Array.isArray(reply?.records) ? reply.records : Array.isArray(reply?.zones) ? reply.zones : [];
				const busy = [reply, ...rows].find(row => BUSY.has(row?.serverErrorCode));
				if (busy) {
					const delay = Number.isFinite(busy.retryAfter) && busy.retryAfter > 0 ? busy.retryAfter * 1000 : 1000 * 2 ** attempt;
					if (attempt === 4 || delay > 60000) throw fail('rate', 'iCloud is busy for now; notes are kept', {status, ...evidence(busy), retryAfterMs: delay});
					await http.wait(delay); continue;
				}
				const code = typeof reply?.serverErrorCode === 'string' ? reply.serverErrorCode : null;
				refusedBy(code, status);
				if (code && !['ZONE_NOT_FOUND', 'NOT_FOUND', 'EXISTS', 'CONFLICT', 'CHANGE_TOKEN_EXPIRED'].includes(code)) throw fail('http', 'iCloud refused the request (HTTP ' + status + '); the note is kept', {status, ...evidence(reply)});
				if (status !== 200 && !code) throw fail('http', 'iCloud did not answer the request (HTTP ' + status + '); the note is kept', {status});
				return {code, rows, status};
			}
		} catch (error) {
			if (error && typeof error === 'object' && !Object.isFrozen(error) && error.step === undefined) Object.assign(error, {step, host: error.host ?? API_HOST, ...(error.status === undefined && status !== undefined ? {status} : {})});
			throw error;
		}
	}
	async function lookup(names, desiredKeys, max) {
		const {code, rows, status} = await ask('records/lookup', {zoneID, records: names.map(recordName => ({recordName})), desiredKeys}, {safe: true, max});
		if (code === 'ZONE_NOT_FOUND') return {zone: false, records: names.map(() => null)};
		if (rows.length !== names.length) refuse('response', 'icloud sent incomplete file details. try syncing again');
		return {zone: true, records: rows.map((row, i) => {
			if (row?.serverErrorCode === 'NOT_FOUND') return null;
			if (row?.serverErrorCode) { refusedBy(row.serverErrorCode, status); throw fail('provider', 'your storage turned down that request. try syncing again', evidence(row)); }
			if (row?.recordName !== names[i] || row.recordType !== ITEM_TYPE || !REV_PATTERN.test(row.recordChangeTag || '')) refuse('response', 'icloud sent incomplete file details. try syncing again');
			return row;
		})};
	}
	async function modify(operations, max = SMALL_JSON) {
		const {code, rows, status} = await ask('records/modify', {zoneID, atomic: true, operations}, {max});
		if (code === 'ZONE_NOT_FOUND') removed();
		const cause = rows.find(row => typeof row?.serverErrorCode === 'string' && row.serverErrorCode !== 'ATOMIC_ERROR') || (code ? {serverErrorCode: code} : null);
		if (cause) {
			if (cause.serverErrorCode === 'ZONE_NOT_FOUND') removed();
			if (['CONFLICT', 'EXISTS', 'NOT_FOUND'].includes(cause.serverErrorCode)) throw Object.assign(plainConflict(), {serverErrorCode: cause.serverErrorCode, record: cause.recordName});
			refusedBy(cause.serverErrorCode, status);
			throw fail('provider', 'your storage turned down that request. try syncing again', evidence(cause));
		}
		if (rows.length !== operations.length || rows.some((row, i) => row?.recordName !== operations[i].record.recordName || typeof row.serverErrorCode === 'string')) refuse('response', 'icloud saved a different file or size than expected. try syncing again');
		return rows[0];
	}

	let named = null, keyRev = null, held = null, listedKeyRev = null;
	const nameOf = async path => { if (!named) removed(); return named(path); };
	const parse = record => {
		const value = record?.fields?.about?.value; let out = null;
		try { out = typeof value === 'string' ? JSON.parse(value) : null; } catch {}
		if (!out || typeof out !== 'object' || out.v !== 1) {
			if (Number.isSafeInteger(out?.v) && out.v > 1) refuse('newer', 'update rapier to sync this folder.');
			refuse('response', 'icloud sent incomplete file details. try syncing again');
		}
		return out;
	};
	async function readKey() {
		const {records: [record]} = await lookup([KEY_RECORD], ['about', 'data'], SMALL_JSON);
		if (!record) return null;
		const about = parse(record), bytes = fromBase64(record.fields?.data?.value);
		if (!HEX32.test(about.marker || '') || bytes.length !== 32) refuse('response', 'icloud sent incomplete file details. try syncing again');
		if (listedKeyRev !== null && record.recordChangeTag !== listedKeyRev) { held = fail('connection', 'the sync folder changed.'); throw held; }
		named = await createItemNames(bytes); keyRev = record.recordChangeTag;
		return {bytes: te.encode(about.marker + '\n'), rev: record.recordChangeTag};
	}
	async function makeKey(marker) {
		const {code, rows, status} = await ask('zones/modify', {operations: [{operationType: 'create', zone: {zoneID}}]});
		const row = rows[0], refusal = row?.serverErrorCode ?? code;
		if (refusal && refusal !== 'EXISTS') { refusedBy(refusal, status); throw fail('provider', 'your storage turned down that request. try syncing again', evidence(row ?? {serverErrorCode: code})); }
		if (!refusal && row?.zoneID?.zoneName !== zoneName) refuse('response', 'icloud saved a different file or size than expected. try syncing again');
		return {rev: (await modify([{operationType: 'create', record: {recordName: KEY_RECORD, recordType: ITEM_TYPE,
			fields: {about: text(JSON.stringify({v: 1, marker: td.decode(marker).trim()})), data: binary(random(32))}}}])).recordChangeTag};
	}
	const destination = createPlainDestination({disk: options.disk, place: options.place, identity: () => ['icloud', containerId, environment, zoneName], read: readKey, write: makeKey,
		stat: async () => { const {records: [record]} = await lookup([KEY_RECORD], ['about'], SMALL_JSON); return record && {rev: record.recordChangeTag}; }});

	let rows = new Map(), loose = new Map(), token = null, ready = null;
	const check = (network = true) => { if (held) throw held; if (network) http.check(); };
	function fileRow(record, name = record.recordName) {
		const about = parse(record);
		if (typeof about.path !== 'string' || !about.path || about.path === MARKER || about.path.split('/').some(part => !part || part === '.' || part === '..') || !HEX64.test(about.hash || '') ||
			!Number.isSafeInteger(about.size) || about.size < 0 || !VERSION.test(about.ver || '') || !REV_PATTERN.test(record.recordChangeTag || '')) refuse('response', 'icloud sent a different or incomplete file. try syncing again');
		if (about.size > ITEM_MAX_BYTES) refuse('too_large', 'the file is larger than this sync reads');
		return {name, path: about.path, rev: record.recordChangeTag, hash: about.hash, size: about.size, ver: about.ver, id: HEX32.test(about.id || '') ? about.id : null, time: Number.isSafeInteger(about.time) ? about.time : 0};
	}
	const partsOf = row => partNames(row.name, row.ver, row.size);
	async function restore() {
		const saved = await destination.cursor();
		if (typeof saved?.token !== 'string' || !saved.token || saved.token.length > 4096 || !Array.isArray(saved.rows) || typeof saved.key !== 'string') return;
		const kept = new Map();
		for (const row of saved.rows) {
			if (!row || !FILE_RECORD.test(row.name || '') || typeof row.path !== 'string' || !row.path || kept.has(row.path) || !REV_PATTERN.test(row.rev || '') || !HEX64.test(row.hash || '') ||
				!Number.isSafeInteger(row.size) || row.size < 0 || !VERSION.test(row.ver || '')) return;
			kept.set(row.path, row);
		}
		await destination.check({rev: saved.key}); http.check();
		rows = kept; token = saved.token; loose = new Map(Array.isArray(saved.loose) ? saved.loose.filter(row => PART_RECORD.test(row?.[0] || '') && Number.isSafeInteger(row[1])) : []);
	}
	async function connect() {
		check();
		ready ??= (async () => { await destination.connect(); if (!named) await readKey(); await restore(); return true; })();
		try { await ready; } catch (error) { ready = null; throw error; }
		check(); return true;
	}
	async function scan() {
		await connect();
		let at = token, whole = at === null, staged = new Map(rows), parts = new Map(loose), seenKey = null, resets = 0;
		let byRecord = new Map([...staged.values()].map(row => [row.name, row.path]));
		const seen = new Set();
		for (let pages = 0; pages < 1000; pages++) {
			const {code, rows: zones, status} = await ask('changes/zone', {zones: [{zoneID, resultsLimit: RESULTS_LIMIT, desiredKeys: ['about'], ...(at === null ? {} : {syncToken: at})}]}, {safe: true, max: FULL_JSON});
			const zone = zones.length === 1 ? zones[0] : null, refusal = zone?.serverErrorCode ?? code;
			if (refusal === 'CHANGE_TOKEN_EXPIRED' && at !== null && resets++ < 2) { at = null; whole = true; seenKey = null; staged = new Map(); byRecord = new Map(); parts = new Map(); seen.clear(); continue; }
			if (refusal === 'ZONE_NOT_FOUND') { held = fail('connection', 'your icloud sync folder was replaced. stop syncing, then connect again.'); throw held; }
			if (refusal) { refusedBy(refusal, status); throw fail('provider', 'your storage turned down that request. try syncing again', evidence(zone ?? {serverErrorCode: code})); }
			if (!zone || zone.zoneID?.zoneName !== zoneName || !Array.isArray(zone.records) || typeof zone.syncToken !== 'string' || !zone.syncToken || zone.syncToken.length > 4096) refuse('response', 'icloud did not send a complete folder list. try syncing again');
			for (const record of zone.records) {
				const name = record?.recordName;
				if (typeof name !== 'string' || 'deleted' in record && typeof record.deleted !== 'boolean') refuse('response', 'icloud did not send a complete folder list. try syncing again');
				if (record.deleted) {
					if (name === KEY_RECORD) { held = fail('connection', 'your icloud sync folder was replaced. stop syncing, then connect again.'); throw held; }
					const path = byRecord.get(name); if (path !== undefined) { staged.delete(path); byRecord.delete(name); }
					parts.delete(name); continue;
				}
				if (record.recordType !== ITEM_TYPE) continue;
				if (name === KEY_RECORD) { seenKey = record.recordChangeTag; continue; }
				if (PART_RECORD.test(name)) {
					parts.set(name, parts.get(name) ?? Math.max(clock(), Number.isSafeInteger(record.modified?.timestamp) ? record.modified.timestamp : 0)); continue;
				}
				if (!FILE_RECORD.test(name)) continue;
				const row = fileRow(record);
				if (await nameOf(row.path) !== name) refuse('authority', 'icloud matched another file');
				staged.set(row.path, row); byRecord.set(name, row.path);
			}
			if (staged.size > MAX_LIST_ROWS) refuse('too_large', 'the folder has too many files to list in one sync');
			if (zone.moreComing === true) {
				if (zone.syncToken === at || seen.has(zone.syncToken)) refuse('cursor', 'icloud did not finish listing the folder. try syncing again');
				seen.add(zone.syncToken); at = zone.syncToken; continue;
			}
			if (seenKey !== null) { listedKeyRev = seenKey; try { await destination.check({rev: seenKey}); } finally { listedKeyRev = null; } }
			else if (whole) removed();
			const named = new Set([...staged.values()].flatMap(partsOf));
			for (const name of [...parts.keys()]) if (named.has(name)) parts.delete(name);
			await destination.save({token: zone.syncToken, key: keyRev, rows: [...staged.values()], ...(parts.size ? {loose: [...parts]} : {})});
			check(); rows = staged; loose = parts; token = zone.syncToken;
			return;
		}
		refuse('too_large', 'the folder has too many files to list in one sync');
	}

	async function current(path, name) {
		const {zone, records: [record]} = await lookup([name], ['about'], SMALL_JSON);
		if (!zone) removed();
		if (!record) return null;
		const row = fileRow(record); if (row.path !== path) refuse('response', 'icloud sent a different or incomplete file. try syncing again');
		return row;
	}
	async function read(path) {
		const name = await nameOf(path), known = rows.get(path), ahead = known ? partsOf(known).slice(0, PARTS_A_REQUEST - 1) : [];
		const {zone, records: [record, ...early]} = await lookup([name, ...ahead], ['about', 'data'], FULL_JSON);
		if (!zone) removed();
		if (!record) return null;
		const row = fileRow(record); if (row.path !== path) refuse('response', 'icloud sent a different or incomplete file. try syncing again');
		const wanted = partsOf(row), got = [record, ...(known?.ver === row.ver ? early : [])];
		while (got.length <= wanted.length) got.push(...(await lookup(wanted.slice(got.length - 1, got.length - 1 + PARTS_A_REQUEST), ['data'], FULL_JSON)).records);
		if (got.includes(null)) refuse('response', 'a file changed during transfer. try syncing again');
		const pieces = got.map(part => fromBase64(part.fields?.data?.value ?? '')), bytes = new Uint8Array(pieces.reduce((sum, piece) => sum + piece.length, 0));
		let at = 0; for (const piece of pieces) { bytes.set(piece, at); at += piece.length; }
		if (bytes.length !== row.size || await sha256(bytes) !== row.hash) refuse('response', 'icloud sent a different or incomplete file. try syncing again');
		return {bytes, rev: row.rev};
	}
	async function write(path, bytes, condition) {
		plainBytes(bytes, ITEM_MAX_BYTES);
		const create = condition.ifAbsent === true;
		if (!create && !REV_PATTERN.test(condition.ifRev || '')) refuse('conditional', 'writing needs the version last read');
		await destination.beforeWrite();
		const [name, hash] = await Promise.all([nameOf(path), sha256(bytes)]), ver = hex(random(8)), listed = rows.get(path);
		const begun = clock(), before = create ? null : listed?.rev === condition.ifRev ? listed : await current(path, name);
		if (!create && before?.rev !== condition.ifRev) throw plainConflict();
		const row = {name, path, hash, size: bytes.length, ver}, names = partsOf(row);
		const id = before?.id ?? hex(random(16));
		for (let at = 0; at < names.length; at += PARTS_A_REQUEST) try { await modify(names.slice(at, at + PARTS_A_REQUEST).map((recordName, i) => ({operationType: 'create',
			record: {recordName, recordType: ITEM_TYPE, fields: {data: binary(bytes.subarray((at + i + 1) * PART_BYTES, (at + i + 2) * PART_BYTES))}}})), FULL_JSON); } catch (error) { if (!['EXISTS', 'CONFLICT'].includes(error?.serverErrorCode)) throw error; }
		if (names.length && Math.abs(clock() - begun) > DAY / 2) { await discard(names).catch(() => {}); refuse('response', 'a file changed during transfer. try syncing again'); }
		const about = JSON.stringify({v: 1, path, hash, size: bytes.length, time: clock(), id, ver});
		let saved;
		try {
			saved = await swap({operationType: create ? 'create' : 'replace', record: {recordName: name, recordType: ITEM_TYPE, ...(create ? {} : {recordChangeTag: condition.ifRev}),
				fields: {about: text(about), data: binary(bytes.subarray(0, PART_BYTES))}}}, before ? partsOf(before) : []);
		} catch (error) {
			if (error?.code !== 'conflict') throw error;
			let there; try { there = await current(path, name); } catch { throw error; }
			if (there?.ver === ver) return {rev: there.rev};
			await discard(names).catch(() => {});
			throw error;
		}
		if (!REV_PATTERN.test(saved.recordChangeTag || '')) refuse('response', 'icloud saved a different file or size than expected. try syncing again');
		return {rev: saved.recordChangeTag};
	}
	async function remove(path, ifRev) {
		if (!REV_PATTERN.test(ifRev || '')) refuse('conditional', 'removing needs the version last read');
		await destination.beforeWrite();
		const name = await nameOf(path), listed = rows.get(path), row = listed?.rev === ifRev ? listed : await current(path, name);
		if (!row) return false;
		if (row.rev !== ifRev) throw plainConflict();
		try {
			await swap({operationType: 'delete', record: {recordName: name, recordType: ITEM_TYPE, recordChangeTag: ifRev}}, partsOf(row));
		} catch (error) { if (error?.serverErrorCode === 'NOT_FOUND' && error.record === name) return false; throw error; }
		return true;
	}
	const drop = recordName => ({operationType: 'forceDelete', record: {recordName, recordType: ITEM_TYPE}});
	async function swap(head, stale) {
		for (;;) {
			try { return head || stale.length ? await modify([...(head ? [head] : []), ...stale.map(drop)], FULL_JSON) : null; }
			catch (error) {
				if (error?.serverErrorCode !== 'NOT_FOUND' || !stale.includes(error.record)) throw error;
				stale = stale.filter(name => name !== error.record);
			}
		}
	}
	const discard = async names => { for (let at = 0; at < names.length; at += RESULTS_LIMIT) await swap(null, names.slice(at, at + RESULTS_LIMIT)); };
	async function sweep() {
		const old = [...loose].filter(([, time]) => clock() - time > DAY).map(([name]) => name).slice(0, RESULTS_LIMIT);
		if (!old.length) return;
		await destination.beforeWrite(); await discard(old);
		for (const name of old) loose.delete(name);
	}

	const poll = plainPoll(scan), areas = new Map();
	const inPass = async run => { destination.beginPass(); try { return await run(); } finally { destination.endPass(); } };
	function open(area) {
		const at = file => { plainName(file, {area}); if (file === MARKER) refuse('authority', 'that file is reserved for sync'); return areaPrefix(area) + file; };
		return Object.freeze({
			pause: http.pause,
			get place() { check(false); return area ? JSON.stringify([...JSON.parse(destination.place), area]) : destination.place; },
			get marker() { return destination.marker; },
			connect,
			async destinationIdentity({create = false} = {}) {
				check(); await destination.connect({create}); await connect();
				return Object.freeze({containerId, environment, zoneName, marker: destination.marker, storePlace: destination.place});
			},
			async beginPoll() {
				await connect(); destination.beginPass();
				try { await poll.begin(); } catch (error) { destination.endPass(); throw error; }
				if (!area) try { await sweep(); } catch (error) { poll.end(); destination.endPass(); throw error; }
			},
			endPoll() { poll.end(); destination.endPass(); },
			markerRows() { check(); return rows.size || token !== null ? [{name: MARKER, rev: keyRev, size: 33}] : []; },
			area(name) {
				if (area || !AREAS.has(name)) refuse('authority', 'files is the only sync area');
				if (!areas.has(name)) areas.set(name, open(name));
				return areas.get(name);
			},
			async list() {
				check(); await connect(); await poll.read(); check();
				return [...rows.values()].flatMap(({path, rev, size}) => { const name = areaName(path, area); return name ? [{name, rev, size}] : []; });
			},
			async stat(file) { const path = at(file); await connect(); const row = await current(path, await nameOf(path)); return row && {rev: row.rev, size: row.size, hash: row.hash}; },
			async get(file) { const path = at(file); await connect(); return read(path); },
			async put(file, bytes, condition = {}) { const path = at(file); await connect(); return inPass(() => write(path, bytes, condition)); },
			async remove(file, {ifRev} = {}) { const path = at(file); await connect(); return inPass(() => remove(path, ifRev)); },
		});
	}
	return open(null);
}

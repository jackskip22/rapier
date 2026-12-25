import {admitPreset} from '../presets/record.mjs';
export {admitPreset};

const hash = /^[a-f0-9]{64}$/, writer = /^[a-f0-9]{32}$/;
const strictKnownKey = /^(?:preference\/[A-Za-z][A-Za-z0-9]*|drawing\/[A-Za-z][A-Za-z0-9]*|font\/f[a-f0-9]{24}|preset\/p[a-f0-9]{24}|brush\/own\/[A-Za-z0-9._-]+|plugin\/[a-z][a-z0-9-]{0,31})$/;
const strictFamilyPrefix = /^(?:credential|font|preset|brush|preference|drawing|plugin)\//;
const crossPlatformKey = /^[a-z][a-z0-9-]{0,31}\/[A-Za-z0-9][A-Za-z0-9._/-]{0,147}$/;
const forbiddenNames = new Set(['__proto__', 'constructor', 'prototype']);

const DEVICE_KEYS = new Set(['preference/readOnly', 'preference/fontSize', 'preference/lastMode']);
export const personalTravels = key => !DEVICE_KEYS.has(key);

const assetKey = key => key.startsWith('font/') || key.startsWith('brush/') || key.startsWith('preset/');
const te = new TextEncoder();
const td = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
const fail = (message, code = 'personal_invalid') => { throw Object.assign(new Error(message), {code}); };

function isPlainObject(value) {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
	const proto = Object.getPrototypeOf(value);
	return proto === Object.prototype || proto === null;
}

export function canonicalPersonalJson(value, depth = 0) {
	if (depth > 12) fail('A personal setting exceeds the allowed nesting depth.');
	if (value === null || typeof value === 'boolean') return JSON.stringify(value);
	if (typeof value === 'number') {
		if (!Number.isFinite(value)) fail('A personal setting has a non-finite number.');
		return Object.is(value, -0) ? '0' : String(value);
	}
	if (typeof value === 'string') return JSON.stringify(value);
	if (Array.isArray(value)) return '[' + value.map(item => canonicalPersonalJson(item, depth + 1)).join(',') + ']';
	if (!isPlainObject(value)) fail('A personal setting is not plain JSON data.');
	const keys = Object.keys(value).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
	for (const key of keys) if (forbiddenNames.has(key)) fail('A personal setting contains a forbidden property name.');
	return '{' + keys.map(key => JSON.stringify(key) + ':' + canonicalPersonalJson(value[key], depth + 1)).join(',') + '}';
}

const encodeCanonical = value => te.encode(canonicalPersonalJson(value));
const encodeRaw = value => te.encode(JSON.stringify(value));
const same = (a, b) => canonicalPersonalJson(a === undefined ? null : a) === canonicalPersonalJson(b === undefined ? null : b) && (a === undefined) === (b === undefined);

export async function personalDigest(bytes) {
	return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(n => n.toString(16).padStart(2, '0')).join('');
}

export const PERSONAL_SETTINGS_INLINE_CAP = 2 * 1024 * 1024;
export const PERSONAL_SETTINGS_ASSET_MAX_BYTES = 16 * 1024 * 1024;

async function verifyBlobDigest(content, body) {
	if (!hash.test(content) || !isPlainObject(body)) return false;
	let canonicalBytes;
	try { canonicalBytes = encodeCanonical(body); } catch { return false; }
	if (canonicalBytes.byteLength > PERSONAL_SETTINGS_ASSET_MAX_BYTES) return false;
	if (await personalDigest(canonicalBytes) === content) return true;
	return await personalDigest(encodeRaw(body)) === content;
}

export async function decodePersonalAssetBlob(content, bytes) {
	if (!hash.test(content) || !(bytes instanceof Uint8Array) || bytes.byteLength > PERSONAL_SETTINGS_ASSET_MAX_BYTES)
		fail('Personal settings asset is unreadable.', 'unreadable');
	if (await personalDigest(bytes) !== content)
		fail('Personal settings asset digest mismatch.', 'unreadable');
	let parsed;
	try { parsed = JSON.parse(td.decode(bytes)); }
	catch { fail('Personal settings asset is not valid UTF-8 JSON.', 'unreadable'); }
	if (!isPlainObject(parsed) || !await verifyBlobDigest(content, parsed))
		fail('Personal settings asset is unreadable.', 'unreadable');
	return JSON.parse(canonicalPersonalJson(parsed));
}

function validKey(key) {
	if (typeof key !== 'string' || key.length < 3 || key.length > 180) return false;
	if (key.includes('..') || key.split('/').some(part => !part || forbiddenNames.has(part))) return false;
	if (strictKnownKey.test(key)) return true;
	if (strictFamilyPrefix.test(key)) return false;
	return crossPlatformKey.test(key);
}

export function personalTick(seen = 0, nowMs = Date.now()) {
	const base = Number.isSafeInteger(seen) && seen > 0 ? seen : 0;
	return Math.max(base + 1, Math.floor(nowMs));
}

export function admitPersonal(input = {}, {local = false} = {}) {
	if (!isPlainObject(input) || Object.keys(input).length > 1024) fail('Personal settings are not a readable collection.');
	const out = {};
	for (const key of Object.keys(input).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
		if (DEVICE_KEYS.has(key)) continue;
		const row = input[key];
		if (!validKey(key) || !isPlainObject(row) || Object.keys(row).sort().join(',') !== 'by,n,value' || !writer.test(row.by) || !Number.isSafeInteger(row.n) || row.n < 1)
			fail('A personal setting has an invalid revision.');
		let cleanValue;
		if (assetKey(key)) {
			if (row.value === null) {
				cleanValue = null;
			} else {
				const value = row.value;
				const keys = isPlainObject(value) ? Object.keys(value).sort().join(',') : '';
				const okLegacy = keys === 'content,object' && (hash.test(value.object) || value.object === null);
				const okDirect = keys === 'content';
				if ((!okDirect && !okLegacy) || !hash.test(value.content)) fail('A personal asset has no verified address.');
				cleanValue = {content: value.content};
			}
		} else if (key.startsWith('plugin/')) {
			if (row.value !== null && typeof row.value !== 'boolean') fail('A plug-in setting must be a boolean wish or null.');
			cleanValue = row.value;
		} else if (strictKnownKey.test(key)) {
			if (row.value !== null && !['string', 'boolean', 'number'].includes(typeof row.value) ||
				typeof row.value === 'number' && !Number.isFinite(row.value) ||
				typeof row.value === 'string' && row.value.length > 65536)
				fail('A personal setting has an invalid value.');
			cleanValue = Object.is(row.value, -0) ? 0 : row.value;
		} else {
			const encoded = canonicalPersonalJson(row.value);
			if (te.encode(encoded).byteLength > 262144) fail('A personal setting exceeds the allowed value size.');
			cleanValue = JSON.parse(encoded);
		}
		out[key] = {by: row.by, n: row.n, value: structuredClone(cleanValue)};
	}
	return out;
}

export function mergePersonal(a = {}, b = {}) {
	const left = admitPersonal(a), right = admitPersonal(b), out = {};
	const keys = [...new Set([...Object.keys(left), ...Object.keys(right)])].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));
	for (const key of keys) {
		const l = left[key], r = right[key];
		if (!l) { out[key] = structuredClone(r); continue; }
		if (!r) { out[key] = structuredClone(l); continue; }
		const win = r.n > l.n || (r.n === l.n && r.by > l.by) ? r : l;
		out[key] = structuredClone(win);
	}
	return out;
}

const FIRST_DAY = 'early/day';
function keepFirstDay(profile, day) {
	if (/^\d{4}-\d{2}-\d{2}$/.test(day) && !(profile.records[FIRST_DAY]?.value <= day))
		profile.records[FIRST_DAY] = {by: profile.writer, n: 1e8 - Number(day.replaceAll('-', '')), value: day};
	return profile;
}

function referencedBlobs(records, ledger = []) {
	const needed = new Set();
	for (const [key, row] of Object.entries(records)) {
		if (assetKey(key) && row?.value?.content) needed.add(row.value.content);
	}
	for (const entry of ledger) {
		if (typeof entry?.key === 'string' && assetKey(entry.key) && entry.value?.content) needed.add(entry.value.content);
	}
	return needed;
}

const DAY_MS = 86400000;
function pruneLedger(entries, nowMs) {
	if (!Array.isArray(entries)) return [];
	const cutoff90 = nowMs - 90 * DAY_MS, cutoff7 = nowMs - 7 * DAY_MS;
	const valid = entries.filter(row =>
		isPlainObject(row) && validKey(row.key) && personalTravels(row.key) &&
		writer.test(row.by) && Number.isSafeInteger(row.n) && row.n >= 1 &&
		isPlainObject(row.over) && writer.test(row.over.by) && Number.isSafeInteger(row.over.n) && row.over.n >= 1
	);
	valid.sort((a, b) => (b.at || 0) - (a.at || 0) || b.n - a.n);
	const seenExact = new Set(), seenDay = new Set(), kept = [];
	for (const row of valid) {
		const at = Number.isSafeInteger(row.at) ? row.at : nowMs;
		if (at < cutoff90) continue;
		const exactId = `${row.key}\0${row.by}\0${row.n}`;
		if (seenExact.has(exactId)) continue;
		if (at < cutoff7) {
			const dayKey = `${row.key}\0${Math.floor(at / DAY_MS)}`;
			if (seenDay.has(dayKey)) continue;
			seenDay.add(dayKey);
		}
		seenExact.add(exactId);
		kept.push({
			key: row.key,
			value: structuredClone(row.value),
			by: row.by,
			n: row.n,
			at,
			over: {by: row.over.by, n: row.over.n}
		});
	}
	return kept;
}

export async function encodePersonalSettingsWithAssets(snapshot = {}, {inlineCap = PERSONAL_SETTINGS_INLINE_CAP} = {}) {
	if (!isPlainObject(snapshot)) fail('Personal settings snapshot must be an object.');
	const records = admitPersonal(snapshot.records || {});
	const sourceBlobs = isPlainObject(snapshot.blobs) ? snapshot.blobs : {};
	const blobs = {}, rawAssets = new Map();
	for (const content of [...referencedBlobs(records)].sort()) {
		if (!Object.hasOwn(sourceBlobs, content) || !await verifyBlobDigest(content, sourceBlobs[content]))
			fail('Personal settings have an incomplete asset.');
		const canonicalObj = JSON.parse(canonicalPersonalJson(sourceBlobs[content]));
		let raw = encodeCanonical(canonicalObj);
		if (await personalDigest(raw) !== content) raw = encodeRaw(sourceBlobs[content]);
		blobs[content] = canonicalObj;
		rawAssets.set(content, raw);
	}
	const extra = {};
	if (isPlainObject(snapshot.extra)) {
		for (const key of Object.keys(snapshot.extra).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
			if (['version', 'records', 'blobs', 'ledger'].includes(key) || forbiddenNames.has(key)) continue;
			extra[key] = JSON.parse(canonicalPersonalJson(snapshot.extra[key]));
		}
	}
	let bytes = encodeCanonical({...extra, blobs, records, version: 1});
	const assets = {};
	if (Number.isFinite(inlineCap) && bytes.byteLength > inlineCap) {
		const order = [...rawAssets.entries()].sort((a, b) => b[1].byteLength - a[1].byteLength || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
		for (const [content, raw] of order) {
			if (bytes.byteLength <= inlineCap) break;
			delete blobs[content];
			assets[content] = raw;
			bytes = encodeCanonical({...extra, blobs, records, version: 1});
		}
	}
	return {bytes, assets};
}

export async function encodePersonalSettings(snapshot = {}) {
	return (await encodePersonalSettingsWithAssets(snapshot, {inlineCap: Infinity})).bytes;
}

export async function decodePersonalSettings(bytes, {allowExternal = false, externalBlobs = null} = {}) {
	if (!(bytes instanceof Uint8Array)) fail('Personal settings bytes must be a Uint8Array.', 'unreadable');
	let parsed;
	try { parsed = JSON.parse(td.decode(bytes)); }
	catch { fail('Personal settings are not valid UTF-8 JSON.', 'unreadable'); }
	if (!isPlainObject(parsed)) fail('Personal settings root must be an object.', 'unreadable');
	if (Number.isSafeInteger(parsed.version) && parsed.version > 1)
		throw Object.assign(new Error('This settings file was written by a newer Rapier.'), {code: 'newer', version: parsed.version});
	if (parsed.version !== 1 || !isPlainObject(parsed.records) || (parsed.blobs !== undefined && !isPlainObject(parsed.blobs)))
		fail('Personal settings do not match version 1.', 'unreadable');
	let records;
	try { records = admitPersonal(parsed.records); }
	catch (err) { fail(err.message || 'Personal settings contain an invalid record.', 'unreadable'); }
	const sourceBlobs = parsed.blobs || {}, blobs = {}, external = [];
	const getExternal = content => externalBlobs instanceof Map ? externalBlobs.get(content) :
		(isPlainObject(externalBlobs) && Object.hasOwn(externalBlobs, content) ? externalBlobs[content] : undefined);
	for (const content of [...referencedBlobs(records)].sort()) {
		if (Object.hasOwn(sourceBlobs, content)) {
			if (!await verifyBlobDigest(content, sourceBlobs[content]))
				fail('Personal settings have an incomplete asset.', 'unreadable');
			blobs[content] = JSON.parse(canonicalPersonalJson(sourceBlobs[content]));
			continue;
		}
		const provided = getExternal(content);
		if (provided !== undefined) {
			blobs[content] = provided instanceof Uint8Array
				? await decodePersonalAssetBlob(content, provided)
				: (await verifyBlobDigest(content, provided) ? JSON.parse(canonicalPersonalJson(provided)) : fail('Personal settings have an incomplete asset.', 'unreadable'));
			external.push(content);
			continue;
		}
		if (allowExternal) {
			external.push(content);
			continue;
		}
		fail('Personal settings have an incomplete asset.', 'unreadable');
	}
	const extra = {};
	for (const key of Object.keys(parsed).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
		if (['version', 'records', 'blobs', 'ledger'].includes(key)) continue;
		if (forbiddenNames.has(key)) fail('Personal settings contain a forbidden property.', 'unreadable');
		try { extra[key] = JSON.parse(canonicalPersonalJson(parsed[key])); }
		catch { fail('Personal settings contain unreadable metadata.', 'unreadable'); }
	}
	return allowExternal || external.length ? {version: 1, records, blobs, extra, external} : {version: 1, records, blobs, extra};
}

export function createPersonalOwner({storage, apply = () => {}, validateAsset = () => {}, now = Date.now}) {
	let state = null, tail = Promise.resolve();
	const fresh = () => ({writer: crypto.randomUUID().replaceAll('-', ''), records: {}, blobs: {}, ledger: []});
	const check = value => {
		value ??= fresh();
		if (!writer.test(value.writer)) fail('Personal settings have no local writer.');
		if (!value.records || !value.blobs || typeof value.blobs !== 'object' || Array.isArray(value.blobs)) fail('Personal settings have no complete local record.');
		value.records = admitPersonal(value.records, {local: true});
		value.ledger = pruneLedger(value.ledger || [], Math.floor(now()));
		return value;
	};
	const schedule = work => { const job = tail.then(work); tail = job.catch(() => {}); return job; };
	const ready = schedule(async () => {
		const empty = storage.read && await storage.read() === null;
		state = check(empty ? null : await storage.update(value => check(value)));
		await apply(state);
	});
	const read = async () => { state = check(await (storage.read ? storage.read() : storage.update(raw => check(raw)))); return state; };
	function clock(records) { return Math.max(0, ...Object.values(records).map(row => row.n)); }
	const tick = seen => personalTick(seen, now());
	return Object.freeze({
		ready,
		values(prefix) {
			return Object.fromEntries(
				Object.entries(state?.records || {})
					.filter(([key, row]) => key.startsWith(prefix) && row.value !== null)
					.map(([key, row]) => [key.slice(prefix.length), assetKey(key) ? state.blobs[row.value.content] : row.value])
			);
		},
		set(key, value, assertActive = () => {}) {
			return schedule(async () => {
				if (!personalTravels(key)) return;
				state = check(await storage.update(raw => {
					const next = check(raw);
					assertActive(next);
					if (Object.hasOwn(next.records, key) && same(next.records[key].value, value)) return next;
					next.records[key] = {by: next.writer, n: tick(clock(next.records)), value};
					next.records = admitPersonal(next.records, {local: true});
					const needed = referencedBlobs(next.records, next.ledger);
					for (const blobKey of Object.keys(next.blobs)) if (!needed.has(blobKey)) delete next.blobs[blobKey];
					return next;
				}));
			});
		},
		firstDay(day) { return schedule(async () => { if (!(state?.records[FIRST_DAY]?.value <= day)) state = check(await storage.update(raw => keepFirstDay(check(raw), day))); }); },
		putAsset(key, value, assertActive = () => {}) {
			value = structuredClone(value);
			return schedule(async () => {
				validateAsset(key, value);
				const canonicalBody = JSON.parse(canonicalPersonalJson(value));
				const content = await personalDigest(encodeCanonical(canonicalBody));
				state = check(await storage.update(raw => {
					const next = check(raw);
					assertActive(next);
					next.blobs[content] = canonicalBody;
					if (next.records[key]?.value?.content !== content)
						next.records[key] = {by: next.writer, n: tick(clock(next.records)), value: {content}};
					next.records = admitPersonal(next.records, {local: true});
					const needed = referencedBlobs(next.records, next.ledger);
					for (const blobKey of Object.keys(next.blobs)) if (!needed.has(blobKey)) delete next.blobs[blobKey];
					return next;
				}));
			});
		},
		removeAsset(key, assertActive = () => {}) {
			return schedule(async () => {
				if (!assetKey(key)) fail('Only a font, brush or starter is removed.');
				state = check(await storage.update(raw => {
					const next = check(raw);
					assertActive(next);
					const row = next.records[key];
					if (!row || row.value === null) return next;
					next.records[key] = {by: next.writer, n: tick(clock(next.records)), value: null};
					const needed = referencedBlobs(next.records, next.ledger);
					if (!needed.has(row.value.content)) delete next.blobs[row.value.content];
					next.records = admitPersonal(next.records, {local: true});
					return next;
				}));
			});
		},
		commit(remote, baseline = null) {
			return schedule(async () => {
				if (!isPlainObject(remote)) fail('Personal settings are not a readable collection.');
				const remoteRecords = admitPersonal(remote.records || {});
				const remoteBlobs = isPlainObject(remote.blobs) ? remote.blobs : {};
				const verifiedBlobs = {};
				for (const content of referencedBlobs(remoteRecords)) {
					if (!Object.hasOwn(remoteBlobs, content) || !await verifyBlobDigest(content, remoteBlobs[content]))
						fail('Personal settings have an incomplete asset.');
					const body = JSON.parse(canonicalPersonalJson(remoteBlobs[content]));
					for (const [key, row] of Object.entries(remoteRecords)) {
						if (assetKey(key) && row.value?.content === content) validateAsset(key, structuredClone(body));
					}
					verifiedBlobs[content] = body;
				}
				const baselineRecords = isPlainObject(baseline?.records) ? admitPersonal(baseline.records, {local: true}) : null;
				let changed = false;
				state = check(await storage.update(raw => {
					const next = check(raw);
					const working = structuredClone(next.records);
					const highWater = Math.max(clock(working), clock(remoteRecords));
					if (baselineRecords) {
						for (const [key, row] of Object.entries(working)) {
							if (key === FIRST_DAY) continue;
							const baseRow = baselineRecords[key];
							const editedDuringDownload = !baseRow || baseRow.by !== row.by || baseRow.n !== row.n || !same(baseRow.value, row.value);
							if (editedDuringDownload && row.by === next.writer && remoteRecords[key] && row.n <= remoteRecords[key].n) {
								working[key] = {...row, n: Math.max(tick(highWater), remoteRecords[key].n + 1)};
							}
						}
					}
					const merged = mergePersonal(working, remoteRecords);
					const nowMs = Math.floor(now());
					const additions = [];
					for (const [key, prior] of Object.entries(working)) {
						const win = merged[key];
						if (key !== FIRST_DAY && prior && prior.by === next.writer && win && (win.by !== prior.by || win.n !== prior.n) && !same(win.value, prior.value)) {
							additions.push({
								key,
								value: structuredClone(prior.value),
								by: prior.by,
								n: prior.n,
								at: nowMs,
								over: {by: win.by, n: win.n}
							});
						}
					}
					if (!same(next.records, merged) || additions.length > 0) changed = true;
					for (const [content, body] of Object.entries(verifiedBlobs)) next.blobs[content] = structuredClone(body);
					next.records = merged;
					next.ledger = pruneLedger([...additions, ...next.ledger], nowMs);
					const needed = referencedBlobs(next.records, next.ledger);
					for (const blobKey of Object.keys(next.blobs)) if (!needed.has(blobKey)) delete next.blobs[blobKey];
					return next;
				}));
				if (changed) await apply(state);
				return {records: structuredClone(state.records), blobs: structuredClone(state.blobs)};
			});
		},
		ledger() {
			return schedule(async () => {
				await read();
				return structuredClone(state.ledger || []);
			});
		},
		restore(kept) {
			return schedule(async () => {
				if (!isPlainObject(kept) || !validKey(kept.key) || !personalTravels(kept.key))
					fail('Cannot restore an invalid personal choice.');
				state = check(await storage.update(raw => {
					const next = check(raw);
					if (assetKey(kept.key) && kept.value !== null) {
						const content = kept.value?.content;
						if (!hash.test(content) || !Object.hasOwn(next.blobs, content))
							fail('Personal settings have an incomplete asset.');
					}
					next.records[kept.key] = {
						by: next.writer,
						n: tick(clock(next.records)),
						value: structuredClone(kept.value)
					};
					next.records = admitPersonal(next.records, {local: true});
					next.ledger = next.ledger.filter(row => row.key !== kept.key);
					const needed = referencedBlobs(next.records, next.ledger);
					for (const blobKey of Object.keys(next.blobs)) if (!needed.has(blobKey)) delete next.blobs[blobKey];
					return next;
				}));
				await apply(state);
				return {records: structuredClone(state.records), blobs: structuredClone(state.blobs)};
			});
		},
		snapshot() {
			return schedule(async () => {
				await read();
				const blobs = {};
				for (const content of referencedBlobs(state.records)) {
					if (Object.hasOwn(state.blobs, content)) blobs[content] = structuredClone(state.blobs[content]);
				}
				return {records: structuredClone(state.records), blobs};
			});
		}
	});
}

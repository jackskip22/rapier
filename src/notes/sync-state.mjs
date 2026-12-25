// SPDX-License-Identifier: AGPL-3.0-only
import {sha256} from './integrity.mjs';
import {cardMarks, cleanMarks, markOf} from './sync-card-parts.mjs';
export const SYNC_STATE_FILE = '.rapier-sync.json';
const OWNER_JOURNAL_FILE = '.rapier-owner.json';
const te = new TextEncoder(), td = new TextDecoder('utf-8', {fatal: true});
const fail = message => { throw Object.assign(new Error(message), {code: 'sync_state'}); };
export function decodeSyncState(bytes) {
	if (bytes == null) return {};
	let state;
	try { state = JSON.parse(td.decode(bytes)); } catch { fail('The sync checkpoint is unreadable; it was kept. Restore its saved copy before syncing.'); }
	if (!state || Array.isArray(state) || state.v !== 1) fail('The sync checkpoint has an unreadable version; it was kept.');
	return state;
}
const frozenJsonCache = new WeakMap();
function cachedSubJson(value) {
	if (!value || typeof value !== 'object' || !Object.isFrozen(value)) return JSON.stringify(value);
	let hit = frozenJsonCache.get(value);
	if (hit === undefined) {
		hit = JSON.stringify(value);
		frozenJsonCache.set(value, hit);
	}
	return hit;
}
export function encodeSyncState(state) {
	const full = {...state, v: 1};
	const pm = full.providerMetadata;
	if (pm && typeof pm === 'object' && !Array.isArray(pm) && Object.isFrozen(pm)) {
		const keys = Object.keys(full), parts = ['{'];
		let first = true;
		for (let i = 0; i < keys.length; i++) {
			const k = keys[i], val = full[k];
			if (val === undefined || typeof val === 'function' || typeof val === 'symbol') continue;
			const valJson = k === 'providerMetadata' ? cachedSubJson(pm) : JSON.stringify(val);
			if (valJson === undefined) continue;
			if (!first) parts.push(',');
			first = false;
			parts.push(JSON.stringify(k), ':', valJson);
		}
		parts.push('}');
		return te.encode(parts.join(''));
	}
	return te.encode(JSON.stringify(full));
}
const checkpointCache = new WeakMap();
function freezeDeep(value) {
	if (value && typeof value === 'object' && !Object.isFrozen(value)) {
		for (const child of Object.values(value)) freezeDeep(child);
		Object.freeze(value);
	}
	return value;
}
function cloneSyncValue(value) {
	if (value === null || typeof value !== 'object') return value;
	if (Array.isArray(value)) {
		const out = new Array(value.length);
		for (let i = 0; i < value.length; i++) out[i] = cloneSyncValue(value[i]);
		return out;
	}
	const out = {}, keys = Object.keys(value);
	for (let i = 0; i < keys.length; i++) {
		const k = keys[i], child = value[k];
		out[k] = child !== null && typeof child === 'object' ? cloneSyncValue(child) : child;
	}
	return out;
}
function shallowSyncState(frozen) {
	return {
		...frozen,
		...(frozen.plain && typeof frozen.plain === 'object' ? {plain: {...frozen.plain}} : {}),
		...(frozen.providerMetadata && typeof frozen.providerMetadata === 'object' ? {providerMetadata: {...frozen.providerMetadata}} : {}),
	};
}
const checkpointWritesByStore = new WeakMap();
export function checkpointWriteCount(store) {
	return checkpointWritesByStore.get(store) || 0;
}
function bumpCheckpointWriteCount(store) {
	checkpointWritesByStore.set(store, (checkpointWritesByStore.get(store) || 0) + 1);
}
function sameCheckpoint(a, b) {
	if (a === b) return a != null;
	if (!a || !b || a.length !== b.length) return false;
	if (typeof Buffer === 'function' && a.buffer && b.buffer) {
		return Buffer.from(a.buffer, a.byteOffset, a.byteLength).equals(Buffer.from(b.buffer, b.byteOffset, b.byteLength));
	}
	if (a.length >= 16 && a.buffer && b.buffer) {
		const da = new DataView(a.buffer, a.byteOffset, a.byteLength), db = new DataView(b.buffer, b.byteOffset, b.byteLength);
		const limit = a.length - 4;
		let i = 0;
		for (; i <= limit; i += 4) if (da.getUint32(i, true) !== db.getUint32(i, true)) return false;
		for (; i < a.length; i++) if (a[i] !== b[i]) return false;
		return true;
	}
	for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
	return true;
}
export async function readSyncStateFrozen(store) {
	const bytes = await store.read(SYNC_STATE_FILE);
	if (bytes == null) return {};
	const cached = checkpointCache.get(store);
	if (cached && sameCheckpoint(bytes, cached.bytes)) return cached.frozen;
	const frozen = freezeDeep(decodeSyncState(bytes));
	checkpointCache.set(store, {bytes: bytes.slice(), frozen, digest: null});
	return frozen;
}
export async function readSyncStateBytes(store, {shallow = false} = {}) {
	const bytes = await store.read(SYNC_STATE_FILE);
	if (bytes == null) return {state: {}, bytes: null, digest: null};
	const cached = checkpointCache.get(store);
	if (cached && sameCheckpoint(bytes, cached.bytes)) {
		return {state: shallow ? shallowSyncState(cached.frozen) : cloneSyncValue(cached.frozen), bytes, digest: cached.digest ?? null};
	}
	const parsed = decodeSyncState(bytes);
	const frozen = freezeDeep(cloneSyncValue(parsed));
	checkpointCache.set(store, {bytes: bytes.slice(), frozen, digest: null});
	return {state: shallow ? shallowSyncState(frozen) : parsed, bytes, digest: null};
}
export async function syncStateWrite(state, previous, knownPreviousDigest = null) {
	const bytes = encodeSyncState(state);
	const expectedDigest = previous == null ? null : (knownPreviousDigest || await sha256(previous));
	const knownDigest = await sha256(bytes);
	return {file: SYNC_STATE_FILE, bytes, expectedDigest, knownDigest, ...(previous ? {previousBytes: previous} : {})};
}
export async function readSyncStateFrozenOwned(folder) {
	const lease = await folder.owner.acquire(folder.scope);
	try {
		if (await folder.store.read(OWNER_JOURNAL_FILE) != null) await lease.read();
		return await readSyncStateFrozen(folder.store);
	} finally { await lease.release(); }
}
export async function readSyncState(folder) {
	const lease = await folder.owner.acquire(folder.scope);
	try {
		if (await folder.store.read(OWNER_JOURNAL_FILE) != null) await lease.read();
		return (await readSyncStateBytes(folder.store)).state;
	} finally { await lease.release(); }
}
export async function commitSyncCheckpoint(folder, blobEntries, change, {guard, shallowState = false} = {}) {
	bumpCheckpointWriteCount(folder.store);
	const lease = await folder.owner.acquire(folder.scope);
	let committed = null;
	try {
		const res = await lease.transact(async ({index}) => {
			const writes = [];
			if (blobEntries?.size) {
				for (const [file, blobBytes] of blobEntries) {
					const old = await folder.store.read(file);
					if (old && !sameCheckpoint(old, blobBytes)) throw Object.assign(new Error('storage'), {code: 'storage', file});
					if (!old) writes.push({file, bytes: blobBytes, createOnly: true});
				}
			}
			const {state, bytes, digest} = await readSyncStateBytes(folder.store, {shallow: shallowState}), next = await change(state, index);
			if (!next) {
				committed = null;
				return writes.length ? {kind: 'sync-core-bytes', index, writes} : {index};
			}
			const sw = await syncStateWrite(next, bytes, digest);
			committed = {next: {...next, v: 1}, bytes: sw.bytes, digest: sw.knownDigest};
			writes.push(sw);
			return {kind: 'sync-state', index, writes};
		}, {brief: true, syncOnly: true, admissionGuard: guard});
		bumpCheckpointWriteCount(folder.store);
		if (committed) {
			checkpointCache.set(folder.store, {
				bytes: committed.bytes.slice(),
				frozen: freezeDeep(shallowState ? committed.next : cloneSyncValue(committed.next)),
				digest: committed.digest,
			});
		}
		return res;
	} finally { await lease.release(); }
}
export async function updateSyncState(folder, change, options = {}) {
	return commitSyncCheckpoint(folder, null, change, options);
}

export async function lockedSyncBoundary(folder, parentGuard, initialState = null) {
	if (folder.store.deviceOnly) throw Object.assign(new Error('Locked notes cannot sync.'), {code: 'notes_locked'});
	const start = initialState && typeof initialState === 'object' ? initialState : await readSyncStateFrozen(folder.store);
	let hashes = new Set(start.lockedFiles || []), serial = JSON.stringify([...hashes]), turning = null, waits = new Set(), another = new Set((start.lockedNotes || []).flatMap(row => row.freed || [])), held = (start.lockedNotes || []).some(row => row.held?.length);
	const digests = new Map(), digest = path => { if (!digests.has(path)) digests.set(path, sha256(path)); return digests.get(path); };
	return {
		get serial() { return serial; },
		get held() { return held; },
		another: async path => another.size > 0 && another.has(await digest(path)),
		async allows(path) {
			if (!hashes.size) return true;
			const name = await digest(path);
			return !hashes.has(name) && !waits.has(name);
		},
		async follow(seen) {
			const current = await readSyncStateFrozen(folder.store), notes = (current.lockedNotes || []).map(row => ({...row}));
			const recorded = new Set(notes.flatMap(row => [...row.names, ...(row.files || [])]));
			for (const name of hashes) if (!recorded.has(name)) notes.push({names: [name], marks: [name.slice(0, 16)], loose: [name.slice(0, 16)], young: true});
			const rows = await Promise.all(seen.map(async row => ({...row, name: await digest(row.file), own: cleanMarks(row.card?.marks), marks: cardMarks(row.file, row.card),
				from: typeof row.card?.was?.file === 'string' ? await digest(row.card.was.file) : ''}))), at = row => row.card.was.at || 0;
			for (const note of notes) {
				const before = new Set(note.names), had = new Set(note.held || []), standing = rows.filter(row => before.has(row.name));
				const loose = mark => (note.loose || []).includes(mark) || note.names.some(name => name.startsWith(mark));
				const mine = row => Boolean(row.made) && Boolean(note.made?.includes(row.made));
				const sure = row => mine(row) || row.own.some(mark => note.marks.includes(mark) && !loose(mark));
				const whole = row => sure(row) && (mine(row) || row.own.every(mark => note.marks.includes(mark)));
				for (const row of rows) if (!before.has(row.name) && had.has(row.from) && !whole(row)) note.freed = [...new Set([...(note.freed || []), row.name])];
				const other = row => note.freed?.includes(row.name) && !whole(row);
				const bare = row => Boolean(row.card) && !row.own.length && before.has(row.name) && Boolean(note.sure?.includes(row.name)) && !rows.some(one => one !== row && one.from === row.name);
				let found = rows.filter(row => !other(row) && (mine(row) || bare(row) || row.marks.some(mark => note.marks.includes(mark))));
				if (!found.length && !standing.length && !note.alone && note.marks.every(loose)) {
					found = rows.filter(row => row.from && !other(row) && before.has(row.from)).sort((a, b) => at(b) - at(a)).slice(0, note.note ? 1 : rows.length);
				}
				if (found.length) {
					delete note.young;
					const joined = row => (note.sure?.includes(row.name) || had.has(row.name)) && !found.some(one => one.from === row.name || whole(one) && !before.has(one.name));
					const all = [...new Set([...found, ...standing.filter(row => !row.own.length || row.still || joined(row))])], strong = all.filter(sure), alike = strong.filter(whole), certain = [...(alike.length ? alike : strong), ...all.filter(bare)], open = all.filter(row => row.card && !had.has(row.name));
					const moved = open.filter(row => row.from && row.from !== row.name).sort((a, b) => at(a) - at(b));
					const it = certain.length ? certain : note.gone ? [] : moved.length ? [moved[0]] : open;
					note.names = [...new Set(all.map(row => row.name))]; note.held = all.filter(row => row.card && !row.still && !it.includes(row)).map(row => row.name);
					if (certain.length) delete note.gone;
					if (it.length) note.sure = it.map(row => row.name);
					const named = it.flatMap(row => [...(row.own.length ? [] : row.marks), markOf(row.file)]);
					note.marks = cleanMarks([...note.marks, ...it.filter(row => !sure(row)).flatMap(row => row.marks), ...named]); note.loose = cleanMarks([...(note.loose || []), ...named]);
					continue;
				}
				if (!standing.length && !rows.some(row => !row.shut && !row.card && !row.here)) note.gone = true;
				note.held = [];
				for (const row of standing) if (row.card) {
					if (note.young && row.own.length) { note.marks = cleanMarks([...note.marks, ...row.own]); delete note.young; }
					else if (note.gone && (row.own.length || row.live) || note.alone) note.names = note.names.filter(name => name !== row.name);
					else note.held.push(row.name);
				}
			}
			another = new Set(notes.flatMap(note => note.freed || [])); held = notes.some(note => note.held?.length);
			const early = rows.filter(row => !row.shut && !row.card && !row.here).map(row => row.name), before = current.lockedWaits || [];
			waits = new Set(early.filter(name => !before.includes(name)));
			const list = [...new Set(notes.flatMap(row => [...row.names, ...(row.files || [])]))].sort(), wanted = JSON.stringify(list);
			if (wanted === serial && JSON.stringify(notes) === JSON.stringify(current.lockedNotes || []) && JSON.stringify(early) === JSON.stringify(before)) return;
			turning = wanted;
			await updateSyncState(folder, state => ({...state, lockedFiles: list, lockedNotes: notes, lockedWaits: early}), {guard: parentGuard});
			serial = wanted; hashes = new Set(list); turning = null;
		},
		async guard() {
			const passed = await parentGuard();
			const current = passed && typeof passed === 'object' && passed.v === 1 ? passed : await readSyncStateFrozen(folder.store);
			if (![serial, turning].includes(JSON.stringify(current.lockedFiles || [])))
				throw Object.assign(new Error('A note was locked. Run Sync again; locked notes stay on this phone.'), {code: 'notes_locked'});
			return current;
		},
	};
}

// SPDX-License-Identifier: AGPL-3.0-only
import {sha256} from './integrity.mjs';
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
	return {file: SYNC_STATE_FILE, bytes, expectedDigest, knownDigest, ...(knownPreviousDigest && previous ? {previousBytes: previous} : {})};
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
	const excluded = start.lockedFiles || [];
	const serial = JSON.stringify(excluded), hashes = new Set(excluded), names = new Map();
	return {
		async allows(path) {
			if (!hashes.size) return true;
			if (!names.has(path)) names.set(path, sha256(path).then(hash => !hashes.has(hash)));
			return names.get(path);
		},
		async guard() {
			const passed = await parentGuard();
			const current = passed && typeof passed === 'object' && passed.v === 1 ? passed : await readSyncStateFrozen(folder.store);
			if (JSON.stringify(current.lockedFiles || []) !== serial)
				throw Object.assign(new Error('A note was locked. Run Sync again; locked notes stay on this phone.'), {code: 'notes_locked'});
			return current;
		},
	};
}

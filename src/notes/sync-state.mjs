// SPDX-License-Identifier: AGPL-3.0-only
import {sha256} from './integrity.mjs';
export const SYNC_STATE_FILE = '.rapier-sync.json';
const te = new TextEncoder(), td = new TextDecoder('utf-8', {fatal: true});
const fail = message => { throw Object.assign(new Error(message), {code: 'sync_state'}); };
export function decodeSyncState(bytes) {
	if (bytes == null) return {};
	let state;
	try { state = JSON.parse(td.decode(bytes)); } catch { fail('The sync checkpoint is unreadable; it was kept. Restore its saved copy before syncing.'); }
	if (!state || Array.isArray(state) || state.v !== 1) fail('The sync checkpoint has an unreadable version; it was kept.');
	return state;
}
export function encodeSyncState(state) { return te.encode(JSON.stringify({...state, v: 1})); }
const checkpointCache = new WeakMap();
function freezeDeep(value) {
	if (value && typeof value === 'object' && !Object.isFrozen(value)) {
		for (const child of Object.values(value)) freezeDeep(child);
		Object.freeze(value);
	}
	return value;
}
function sameCheckpoint(a, b) {
	if (!a || !b || a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
	return true;
}
export async function readSyncStateFrozen(store) {
	const bytes = await store.read(SYNC_STATE_FILE);
	if (bytes == null) return {};
	const cached = checkpointCache.get(store);
	if (cached && sameCheckpoint(bytes, cached.bytes)) return cached.frozen;
	const frozen = freezeDeep(decodeSyncState(bytes));
	checkpointCache.set(store, {bytes: bytes.slice(), frozen});
	return frozen;
}
export async function readSyncStateBytes(store) {
	const bytes = await store.read(SYNC_STATE_FILE);
	if (bytes == null) return {state: {}, bytes: null};
	const cached = checkpointCache.get(store);
	if (cached && sameCheckpoint(bytes, cached.bytes)) return {state: structuredClone(cached.frozen), bytes};
	const parsed = decodeSyncState(bytes);
	checkpointCache.set(store, {bytes: bytes.slice(), frozen: freezeDeep(structuredClone(parsed))});
	return {state: parsed, bytes};
}
export async function syncStateWrite(state, previous) {
	return {file: SYNC_STATE_FILE, bytes: encodeSyncState(state), expectedDigest: previous == null ? null : await sha256(previous)};
}
export async function readSyncState(folder) {
	const lease = await folder.owner.acquire(folder.scope);
	try { await lease.read(); return (await readSyncStateBytes(folder.store)).state; }
	finally { await lease.release(); }
}
export async function updateSyncState(folder, change, {guard} = {}) {
	const lease = await folder.owner.acquire(folder.scope);
	try {
		return await lease.transact(async ({index}) => {
			const {state, bytes} = await readSyncStateBytes(folder.store), next = await change(state, index);
			if (!next) return {index};
			return {kind: 'sync-state', index, writes: [await syncStateWrite(next, bytes)]};
		}, {brief: true, admissionGuard: guard});
	} finally { await lease.release(); }
}

export async function lockedSyncBoundary(folder, parentGuard) {
	if (folder.store.deviceOnly) throw Object.assign(new Error('Locked notes cannot sync.'), {code: 'notes_locked'});
	const excluded = (await readSyncStateFrozen(folder.store)).lockedFiles || [];
	const serial = JSON.stringify(excluded), hashes = new Set(excluded), names = new Map();
	return {
		async allows(path) {
			if (!hashes.size) return true;
			if (!names.has(path)) names.set(path, sha256(path).then(hash => !hashes.has(hash)));
			return names.get(path);
		},
		async guard() {
			await parentGuard();
			if (JSON.stringify((await readSyncStateFrozen(folder.store)).lockedFiles || []) !== serial)
				throw Object.assign(new Error('A note was locked. Run Sync again; locked notes stay on this phone.'), {code: 'notes_locked'});
		},
	};
}

// SPDX-License-Identifier: AGPL-3.0-only
import {readSyncStateFrozenOwned, readSyncStateFrozen, updateSyncState, checkpointWriteCount} from './sync-state.mjs';
const te = new TextEncoder(), td = new TextDecoder('utf-8', {fatal: true});
const fail = () => { throw Object.assign(new Error('The provider operation record could not be kept.'), {code: 'storage'}); };
const decodeCache = new Map();
function encode(bytes) {
	if (!(bytes instanceof Uint8Array)) fail();
	let text = '';
	for (let at = 0; at < bytes.length; at += 8192) text += String.fromCharCode(...bytes.subarray(at, at + 8192));
	return btoa(text);
}
function decode(value) {
	if (typeof value !== 'string') fail();
	const cached = decodeCache.get(value);
	if (cached) return cached.slice();
	let raw;
	try { raw = atob(value); } catch { fail(); }
	const bytes = new Uint8Array(raw.length);
	for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
	if (encode(bytes) !== value) fail();
	if (value.length <= 4 * 1024 * 1024) {
		if (decodeCache.size >= 32) decodeCache.delete(decodeCache.keys().next().value);
		decodeCache.set(value, bytes.slice());
	}
	return bytes;
}
export function createProviderMetadata({folder, provider, admit = () => true}) {
	if (!folder?.owner || !/^[a-z][a-z0-9-]{0,31}$/.test(provider || '')) fail();
	const keyOf = key => { if (typeof key !== 'string' || !key || /[\x00-\x1f\x7f]/.test(key)) fail(); return key; };
	const rows = state => {
		const value = state.providerMetadata?.[provider] ?? {};
		if (!value || typeof value !== 'object' || Array.isArray(value)) fail();
		return value;
	};
	let coalesced = null;
	const enqueuePut = (key, value) => new Promise((resolve, reject) => {
		if (!coalesced) {
			const batch = coalesced = [];
			Promise.resolve().then(async () => {
				coalesced = null;
				try {
					await updateSyncState(folder, state => {
						if (!admit(state.plain)) throw Object.assign(new Error('the sync folder changed.'), {code: 'connection'});
						const current = rows(state);
						let changed = false, next = null;
						for (const item of batch) {
							const prior = next ?? current;
							if (Object.hasOwn(prior, item.key) && prior[item.key] === item.value) continue;
							next ||= {...current};
							next[item.key] = item.value;
							changed = true;
						}
						if (!changed) return null;
						return {...state, providerMetadata: {...state.providerMetadata, [provider]: next}};
					}, {shallowState: true});
					const confirmed = rows(await readSyncStateFrozen(folder.store));
					for (const item of batch) {
						if (!Object.hasOwn(confirmed, item.key) || confirmed[item.key] !== item.value) fail();
					}
					for (const item of batch) item.resolve();
				} catch (error) {
					for (const item of batch) item.reject(error);
				}
			});
		}
		coalesced.push({key, value, resolve, reject});
	});
	let cachedState = null, cachedStamp = -1, cachedWrites = -1;
	const readOwnedFast = async () => {
		const owner = folder.owner;
		if (cachedState && typeof owner?.isShared === 'function' && !owner.isShared() && owner.pending === 0 && owner.syncStateStamp === cachedStamp && checkpointWriteCount(folder.store) === cachedWrites) {
			return cachedState;
		}
		const fresh = await readSyncStateFrozenOwned(folder);
		if (typeof owner?.isShared === 'function' && !owner.isShared()) {
			cachedState = fresh;
			cachedStamp = owner.syncStateStamp;
			cachedWrites = checkpointWriteCount(folder.store);
		}
		return fresh;
	};
	const disk = Object.freeze({
		async keys() { return Object.keys(rows(await readOwnedFast())); },
		async get(key) { keyOf(key); const saved = rows(await readOwnedFast()); return Object.hasOwn(saved, key) ? decode(saved[key]) : null; },
		async put(key, bytes) {
			keyOf(key);
			const value = encode(bytes);
			if (bytes.length <= 3 * 1024 * 1024) {
				if (decodeCache.size >= 32) decodeCache.delete(decodeCache.keys().next().value);
				decodeCache.set(value, bytes.slice());
			}
			await enqueuePut(key, value);
		},
		async delete(key) {
			keyOf(key);
			await updateSyncState(folder, state => {
				if (!admit(state.plain)) throw Object.assign(new Error('the sync folder changed.'), {code: 'connection'});
				const current = rows(state);
				if (!Object.hasOwn(current, key)) return null;
				const saved = {...current}; delete saved[key];
				return {...state, providerMetadata: {...state.providerMetadata, [provider]: saved}};
			}, {shallowState: true});
			if (Object.hasOwn(rows(await readSyncStateFrozen(folder.store)), key)) fail();
		},
	});
	const operations = Object.freeze({
		async get(key) { const bytes = await disk.get(key); if (bytes === null) return null; try { return JSON.parse(td.decode(bytes)); } catch { fail(); } },
		async put(key, value) { await disk.put(key, te.encode(JSON.stringify(value))); },
	});
	return Object.freeze({disk, operations});
}

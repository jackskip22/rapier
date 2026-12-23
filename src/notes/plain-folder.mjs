// SPDX-License-Identifier: AGPL-3.0-only
import {refuse} from './provider-http.mjs';
import {plainConflict, plainName, plainProbeName, plainIgnoredName, plainBytes, PLAIN_MAX_BYTES, areaName} from './plain-store.mjs';
import {createPlainDestination} from './plain-destination.mjs';

const MARKER = '.rapier-sync';
const AREAS = new Set(['files', '.rapier-cards', '.rapier-settings', '.rapier/history', '.rapier/removed']);
const hex = bytes => Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
const sha256 = async bytes => hex(await crypto.subtle.digest('SHA-256', bytes));
const etagOf = async bytes => '"sha256-' + await sha256(bytes) + '"';
const sameBytes = (a, b) => a instanceof Uint8Array && b instanceof Uint8Array && a.byteLength === b.byteLength && a.every((v, i) => v === b[i]);

function isErrorNamed(error, name) {
	return error?.name === name || error?.code === name;
}

export function createFolderPlainStore(options = {}) {
	return folderPlainStore(options, null);
}

function folderPlainStore(options, shared) {
	const rootHandle = shared ? shared.rootHandle : options.handle;
	if (!rootHandle || rootHandle.kind !== 'directory' || typeof rootHandle.getFileHandle !== 'function') {
		refuse('config', 'choose a folder');
	}
	const area = shared ? options.area : undefined;
	if (area !== undefined && !AREAS.has(area)) refuse('config', 'only notes, attachments and recordings sync');

	const state = shared || {
		rootHandle,
		interactive: options.interactive === true,
		epoch: 0,
		paused: false,
		locks: new Map(),
		destination: null,
	};
	if (!shared && options.interactive === true) state.interactive = true;

	const guard = ticket => {
		if (state.paused || ticket !== state.epoch) refuse('cancelled', 'sync is paused. your notes are kept.');
	};
	const run = async fn => {
		const ticket = state.epoch;
		guard(ticket);
		const out = await fn(ticket);
		guard(ticket);
		return out;
	};
	const withLock = async (key, fn) => {
		const prev = state.locks.get(key) || Promise.resolve();
		let release;
		const gate = new Promise(resolve => { release = resolve; });
		const tail = prev.then(() => gate, () => gate);
		state.locks.set(key, tail);
		await prev.catch(() => {});
		try {
			return await fn();
		} finally {
			release();
			if (state.locks.get(key) === tail) state.locks.delete(key);
		}
	};

	async function ensurePermission(mode, ticket) {
		guard(ticket);
		if (typeof rootHandle.queryPermission !== 'function') return;
		let perm = await rootHandle.queryPermission({mode});
		guard(ticket);
		if (perm !== 'granted' && state.interactive && typeof rootHandle.requestPermission === 'function') {
			perm = await rootHandle.requestPermission({mode});
			guard(ticket);
		}
		if (perm !== 'granted') refuse('permission', 'allow access to the folder to keep syncing');
	}

	async function areaDirectory(create, ticket, name = '') {
		await ensurePermission(create ? 'readwrite' : 'read', ticket);
		const within = area === 'files' ? name.slice(0, name.lastIndexOf('/')) : area;
		if (!within) return rootHandle;
		try {
			let dir = rootHandle;
			for (const part of within.split('/')) {
				dir = await dir.getDirectoryHandle(part, {create});
				guard(ticket);
			}
			return dir;
		} catch (error) {
			if (!create && isErrorNamed(error, 'NotFoundError')) return null;
			if (isErrorNamed(error, 'TypeMismatchError')) refuse('collection', 'the media folder name is taken by a file');
			if (isErrorNamed(error, 'NotAllowedError') || isErrorNamed(error, 'SecurityError')) refuse('permission', 'allow access to the folder to keep syncing');
			throw error;
		}
	}

	const leafOf = name => name.slice(name.lastIndexOf('/') + 1);
	async function* nestedEntries(dir, prefix = '', depth = 0) {
		for await (const [name, handle] of dir.entries()) {
			const path = prefix + name;
			if (handle.kind === 'file') { if (areaName(path, 'files')) yield [path, handle]; }
			else if (depth < 15 && !name.startsWith('.')) yield* nestedEntries(handle, path + '/', depth + 1);
		}
	}

	async function readHandleRaw(fileHandle, ticket) {
		guard(ticket);
		for (let attempt = 0; attempt < 3; attempt++) {
			let first, bytes, second;
			try {
				first = await fileHandle.getFile();
				guard(ticket);
				if (!Number.isSafeInteger(first.size) || first.size < 0 || first.size > PLAIN_MAX_BYTES) refuse('too_large', 'the file exceeds the sync size limit');
				bytes = new Uint8Array(await first.arrayBuffer());
				guard(ticket);
				second = await fileHandle.getFile();
				guard(ticket);
			} catch (error) {
				if (error?.code) throw error;
				if (isErrorNamed(error, 'NotFoundError')) return null;
				refuse('transfer', 'the file changed while being read');
			}
			if (bytes.byteLength === first.size && second.size === first.size && second.lastModified === first.lastModified) {
				return {bytes, rev: await etagOf(bytes), size: bytes.byteLength};
			}
		}
		refuse('transfer', 'the file changed while being read');
	}

	async function readRaw(dir, name, ticket) {
		if (!dir) return null;
		let fileHandle;
		try {
			fileHandle = await dir.getFileHandle(name);
		} catch (error) {
			if (isErrorNamed(error, 'NotFoundError')) return null;
			if (isErrorNamed(error, 'TypeMismatchError')) refuse('collection', 'a folder stands where a sync file belongs');
			if (isErrorNamed(error, 'NotAllowedError') || isErrorNamed(error, 'SecurityError')) refuse('permission', 'allow access to the folder to keep syncing');
			refuse('missing_root', 'the sync folder could not be read');
		}
		return readHandleRaw(fileHandle, ticket);
	}

	async function writeChecked(dir, name, bytes, condition, ticket) {
		const ifAbsent = condition?.ifAbsent === true;
		const ifRev = typeof condition?.ifRev === 'string' ? condition.ifRev : null;
		if (ifAbsent === Boolean(ifRev)) refuse('conditional', 'a file is written only as new or over the revision last read');
		const lockKey = (area || '') + '/' + name;
		return withLock(lockKey, async () => {
			guard(ticket);
			const existing = await readRaw(dir, name, ticket);
			if (ifAbsent && existing) throw plainConflict();
			if (ifRev && (!existing || existing.rev !== ifRev)) throw plainConflict();

			let fileHandle;
			try {
				fileHandle = await dir.getFileHandle(name, {create: true});
			} catch (error) {
				if (isErrorNamed(error, 'TypeMismatchError')) refuse('collection', 'a folder stands where a sync file belongs');
				if (isErrorNamed(error, 'NotAllowedError') || isErrorNamed(error, 'SecurityError')) refuse('permission', 'allow access to the folder to keep syncing');
				refuse('missing_root', 'the sync folder is missing');
			}
			guard(ticket);

			let writable;
			try {
				try {
					writable = await fileHandle.createWritable({mode: 'exclusive', keepExistingData: true});
				} catch (openErr) {
					if (isErrorNamed(openErr, 'TypeError')) writable = await fileHandle.createWritable({keepExistingData: true});
					else throw openErr;
				}
				guard(ticket);
				const recheck = await readRaw(dir, name, ticket);
				if (ifAbsent ? recheck && recheck.size !== 0 : !recheck || recheck.rev !== ifRev) {
					await writable.abort?.().catch(() => {});
					writable = null;
					throw plainConflict();
				}
				await writable.write(bytes);
				guard(ticket);
				if (typeof writable.truncate === 'function') await writable.truncate(bytes.byteLength);
				await writable.close();
				writable = null;
			} catch (error) {
				if (writable) await writable.abort?.().catch(() => {});
				if (error?.code) throw error;
				if (isErrorNamed(error, 'QuotaExceededError')) refuse('quota', 'your storage is full');
				if (isErrorNamed(error, 'NoModificationAllowedError')) throw plainConflict();
				if (isErrorNamed(error, 'NotAllowedError') || isErrorNamed(error, 'SecurityError')) refuse('permission', 'allow access to the folder to keep syncing');
				refuse('unconfirmed', 'the folder did not confirm the file write');
			}

			guard(ticket);
			const verified = await readRaw(dir, name, ticket);
			const expectedRev = await etagOf(bytes);
			if (!verified || !sameBytes(verified.bytes, bytes) || verified.rev !== expectedRev) {
				refuse('readback', 'the written file did not verify on readback');
			}
			return {rev: expectedRev};
		});
	}

	const destination = state.destination ||= createPlainDestination({
		disk: options.disk,
		place: options.place,
		identity: () => ['folder', String(rootHandle.name || 'folder')],
		read: () => run(async ticket => {
			await ensurePermission('read', ticket);
			return readRaw(rootHandle, MARKER, ticket);
		}),
		stat: () => run(async ticket => {
			await ensurePermission('read', ticket);
			const got = await readRaw(rootHandle, MARKER, ticket);
			return got ? {rev: got.rev} : null;
		}),
		write: bytes => run(async ticket => {
			await ensurePermission('readwrite', ticket);
			return writeChecked(rootHandle, MARKER, bytes, {ifAbsent: true}, ticket);
		}),
	});

	let ready = null;
	function connect() {
		return run(async ticket => {
			await ensurePermission('readwrite', ticket);
			ready ??= destination.connect({create: false}).catch(err => { ready = null; throw err; });
			await ready;
			return true;
		});
	}

	return Object.freeze({
		get marker() { return destination.marker; },
		get place() { return area ? destination.place + ':' + area : destination.place; },
		setInteractive(next) { state.interactive = next === true; },
		pause() {
			state.paused = true;
			state.epoch++;
			return Promise.resolve();
		},
		resume() {
			state.paused = false;
			return Promise.resolve();
		},
		async destinationIdentity({create = false} = {}) {
			return run(async ticket => {
				await ensurePermission(create ? 'readwrite' : 'read', ticket);
				const storePlace = await destination.connect({create});
				return Object.freeze({marker: destination.marker, storePlace});
			});
		},
		connect,
		async beginPoll() {
			await connect();
			destination.beginPass();
			try {
				await destination.beforeWrite();
			} catch (error) {
				destination.endPass();
				throw error;
			}
		},
		endPoll() {
			destination.endPass();
		},
		area: area ? undefined : sub => folderPlainStore({area: sub}, state),
		list: () => run(async ticket => {
			await connect();
			await destination.beforeWrite();
			const dir = await areaDirectory(false, ticket);
			if (!dir) return [];
			const out = [], seen = new Set(), candidates = [];
			try {
				for await (const [entryName, handle] of area === 'files' ? nestedEntries(dir) : dir.entries()) {
					guard(ticket);
					if (typeof entryName !== 'string' || !entryName || area !== 'files' && entryName !== handle?.name) refuse('listing', 'the folder returned an ambiguous file name');
					if (seen.has(entryName)) refuse('listing', 'the folder listed a file twice');
					seen.add(entryName);
					if (handle.kind !== 'file') continue;
					if (entryName.toLowerCase() === MARKER || plainIgnoredName(entryName)) continue;
					try { plainName(entryName, {area}); }
					catch (error) { if (error?.code === 'authority') { out.push({name: entryName, rev: '"0"', size: 0}); continue; } throw error; }
					candidates.push([entryName, handle]);
				}
				let cursor = 0;
				await Promise.all(Array.from({length: Math.min(8, candidates.length)}, async () => {
					while (cursor < candidates.length) {
						const [entryName, handle] = candidates[cursor++];
						const got = await readHandleRaw(handle, ticket);
						if (got) out.push({name: entryName, rev: got.rev, size: got.size});
					}
				}));
			} catch (error) {
				if (error?.code) throw error;
				if (isErrorNamed(error, 'NotFoundError')) refuse('missing_root', 'the sync folder is missing');
				if (isErrorNamed(error, 'NotAllowedError') || isErrorNamed(error, 'SecurityError')) refuse('permission', 'allow access to the folder to keep syncing');
				refuse('listing', 'the sync folder could not be listed');
			}
			out.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
			return out;
		}),
		get: name => run(async ticket => {
			const checked = plainProbeName(name, null, {area});
			await connect();
			await destination.beforeWrite();
			const dir = await areaDirectory(false, ticket, checked);
			const got = await readRaw(dir, leafOf(checked), ticket);
			return got ? {bytes: got.bytes, rev: got.rev} : null;
		}),
		put: (name, bytes, condition = {}) => run(async ticket => {
			const checked = plainName(name, {area});
			if (checked.toLowerCase() === MARKER) refuse('authority', 'the destination marker is not a sync file');
			plainBytes(bytes, PLAIN_MAX_BYTES);
			await connect();
			await destination.beforeWrite();
			const dir = await areaDirectory(true, ticket, checked);
			return writeChecked(dir, leafOf(checked), Uint8Array.from(bytes), condition, ticket);
		}),
		remove: (name, {ifRev} = {}) => run(async ticket => {
			const checked = plainName(name, {area});
			if (checked.toLowerCase() === MARKER) refuse('authority', 'the destination marker is not a sync file');
			if (typeof ifRev !== 'string' || !ifRev) refuse('conditional', 'a file is removed only at the revision last read');
			await connect();
			await destination.beforeWrite();
			const dir = await areaDirectory(false, ticket, checked), leaf = leafOf(checked);
			if (!dir) return false;
			const lockKey = (area || '') + '/' + checked;
			return withLock(lockKey, async () => {
				guard(ticket);
				const current = await readRaw(dir, leaf, ticket);
				if (!current) return false;
				if (current.rev !== ifRev) throw plainConflict();
				try {
					await dir.removeEntry(leaf);
				} catch (error) {
					if (isErrorNamed(error, 'NotFoundError')) return false;
					if (isErrorNamed(error, 'NotAllowedError') || isErrorNamed(error, 'SecurityError')) refuse('permission', 'allow access to the folder to keep syncing');
					refuse('unconfirmed', 'the folder did not confirm file removal');
				}
				guard(ticket);
				const after = await readRaw(dir, leaf, ticket);
				if (after) refuse('readback', 'the removed file is still in the folder');
				return true;
			});
		}),
	});
}

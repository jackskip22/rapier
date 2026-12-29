import {exactBytes, sha256, blobByteChunks, digestByteChunks, checkByteAbort, byteCopyError} from './integrity.mjs';
import {isRecordingPartial, recordingStorageError, recordingStem} from './recording-files.mjs';
import {FOLDERS, isNestedRootNote, parts} from './opfs-paths.mjs';
import {isNoteFile} from './model.mjs';
import {DELETE_FRAME_BYTES, DELETE_HEADER_BYTES, DELETE_RESERVE_FILE, deleteFrameName, isDeletePrivateName, isDeleteOwnedName} from './delete-intent.mjs';

const CHUNK = 48 * 1024;
const fail = (code, message) => Object.assign(new Error(message), {code});
const received = value => ArrayBuffer.isView(value) ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength) : null;

export function createNativeByteStore({call, privateStore = false, token = () => crypto.randomUUID(), beforeStep = async () => {}, afterStep = async () => {}}) {
	let writable, preparing, reason = '';
	const request = (operation, args = {}) => call('notes.store.' + operation, args);
	const prepare = () => {
		if (writable !== undefined) return Promise.resolve(writable);
		if (!preparing) preparing = Promise.resolve().then(() => request('prepare')).then(result => {
			if (result?.storageFull === true) throw Object.assign(fail('quota', result.reason || 'Not enough storage to prepare Notes.'), {name: 'QuotaExceededError'});
			if (typeof result?.writable !== 'boolean') throw fail('protocol', 'The native folder did not report its write capability.');
			writable = result.writable; reason = result.reason || ''; return writable;
		}).finally(() => { preparing = null; });
		return preparing;
	};
	async function* readChunks(name, {chunkBytes = CHUNK, signal, onOpen} = {}) {
		parts(name);
		if (!Number.isSafeInteger(chunkBytes) || chunkBytes < 1) throw fail('protocol', 'The native read chunk needs a positive exact size.');
		const step = Math.min(chunkBytes, CHUNK);
		await beforeStep('read', name);
		const id = token(); let open = false;
		try {
			if (signal?.aborted) throw signal.reason;
			const result = await request('read.begin', {name, id});
			if (result?.missing === true) { onOpen?.(null); return; }
			open = true;
			if (!Number.isSafeInteger(result?.size) || result.size < 0) throw fail('protocol', 'The native folder returned an invalid byte count.');
			onOpen?.(result);
			for (let offset = 0; offset < result.size;) {
				if (signal?.aborted) throw signal.reason;
				const size = Math.min(step, result.size - offset), part = await request('read.chunk', {id, offset, size});
				const chunk = received(part?.bytes);
				if (!chunk || part.offset !== offset || chunk.length !== size) throw fail('protocol', 'The native folder returned an incomplete byte range.');
				offset += chunk.length; if (offset === result.size) open = false; yield chunk;
			}
			open = false;
		} finally { if (open) await request('read.close', {id}); }
	}
	const read = async name => {
		let bytes = null, offset = 0;
		for await (const chunk of readChunks(name, {onOpen: opened => { if (opened) bytes = new Uint8Array(opened.size); }})) {
			bytes.set(chunk, offset); offset += chunk.length;
		}
		return bytes;
	};
	const write = async (name, value) => {
		parts(name); if (!writable) throw fail('read-only', reason || 'These notes are read-only here.');
		const bytes = exactBytes(value), id = token(); let committed = false;
		await beforeStep('write', name, bytes);
		try {
			await request('write.begin', {name, id, size: bytes.length, digest: await sha256(bytes)});
			for (let offset = 0; offset < bytes.length; offset += CHUNK) {
				const end = Math.min(bytes.length, offset + CHUNK), result = await request('write.chunk', {id, offset, bytes: bytes.subarray(offset, end)});
				if (result.offset !== end) throw fail('protocol', 'The native folder did not accept the complete byte range.');
			}
			const result = await request('write.commit', {id});
			if (result?.written !== true) throw fail('verify', 'The native folder did not verify this write.');
			committed = true;
		} finally { if (!committed) await request('write.abort', {id}); }
		await afterStep('write', name, bytes);
	};
	const writeBlob = async (name, blob, {signal, onProgress} = {}) => {
		parts(name); if (!writable) throw fail('read-only', reason || 'These notes are read-only here.');
		if (!(blob instanceof Blob)) throw new TypeError('A file copy needs an original Blob.');
		checkByteAbort(signal); await beforeStep('write', name, blob);
		if (await stat(name) !== null) throw fail('collision', 'Another file already uses ' + name + '. It was kept.');
		const id = token(); let begun = false;
		try {
			onProgress?.({phase: 'hashing', done: 0, total: blob.size});
			const digest = await digestByteChunks(blobByteChunks(blob, {signal}), {size: blob.size, signal,
				onProgress: done => onProgress?.({phase: 'hashing', done, total: blob.size})});
			checkByteAbort(signal);
			begun = true;
			await request('write.begin', {name, id, size: blob.size, digest});
			let offset = 0; onProgress?.({phase: 'writing', done: 0, total: blob.size});
			for await (const bytes of blobByteChunks(blob, {signal, chunkBytes: CHUNK})) {
				const result = await request('write.chunk', {id, offset, bytes}); offset += bytes.length;
				if (result.offset !== offset) throw fail('protocol', 'The native folder did not accept the complete byte range.');
				onProgress?.({phase: 'writing', done: offset, total: blob.size});
			}
			checkByteAbort(signal);
			if (await stat(name) !== null) throw fail('collision', 'Another file arrived under ' + name + '. It was kept.');
			onProgress?.({phase: 'verifying', done: 0, total: blob.size}); checkByteAbort(signal);
			const result = await request('write.commit', {id});
			if (result?.written !== true) throw fail('verify', 'The native folder did not verify this file copy.');
			begun = false;
			return {size: blob.size, digest};
		} catch (error) { throw byteCopyError(error); }
		finally { if (begun) await request('write.abort', {id}); }
	};

	const remove = async name => {
		parts(name); if (!writable) throw fail('read-only', reason || 'These notes are read-only here.');
		await beforeStep('remove', name); await request('remove', {name}); await afterStep('remove', name);
	};
	const misplaced = (name, prefix) => typeof name !== 'string' || prefix !== 'files' && name.includes('/') && (prefix || !isNestedRootNote(name));
	const list = async (prefix = '') => {
		if (!FOLDERS.has(prefix)) throw fail('name', 'This folder is not part of Notes.');
		const result = await request('list', {prefix});
		if (!Array.isArray(result.names)) throw fail('protocol', 'The native folder did not return a file listing.');
		for (const name of result.names) { if (misplaced(name, prefix)) throw fail('protocol', 'The native folder returned a non-sibling name.'); parts(prefix && prefix !== 'files' ? prefix + '/' + name : name); }
		return result.names;
	};
	const stat = async name => {
		parts(name); const result = await request('stat', {name});
		if (result?.missing === true) return null;
		if (!Number.isSafeInteger(result?.size) || result.size < 0) throw fail('protocol', 'The native folder returned an invalid file size.');
		return {size: result.size, modified: Number.isSafeInteger(result.modified) ? result.modified : null};
	};
	const statAll = async (prefix = '') => {
		if (!FOLDERS.has(prefix)) throw fail('name', 'This folder is not part of Notes.');
		const result = await request('stat.all', {prefix}), {names, sizes, modified} = result || {};
		if (!Array.isArray(names) || !Array.isArray(sizes) || !Array.isArray(modified) || sizes.length !== names.length || modified.length !== names.length) throw fail('protocol', 'The native folder did not return a file listing.');
		const out = new Map();
		names.forEach((leaf, at) => {
			if (misplaced(leaf, prefix)) throw fail('protocol', 'The native folder returned a non-sibling name.');
			parts(prefix && prefix !== 'files' ? prefix + '/' + leaf : leaf);
			if (!Number.isSafeInteger(sizes[at]) || sizes[at] < 0) throw fail('protocol', 'The native folder returned an invalid file size.');
			out.set(leaf, {size: sizes[at], modified: Number.isSafeInteger(modified[at]) ? modified[at] : null});
		});
		return out;
	};
	const statMany = async names => {
		if (!Array.isArray(names)) throw new TypeError('A size read needs explicit file names.');
		const wanted = [...new Set(names)]; wanted.forEach(parts);
		const out = new Map(), listed = name => !name.includes('/') || isNestedRootNote(name), top = wanted.filter(listed);
		if (top.length) { const all = await statAll(''); for (const name of top) if (all.has(name)) out.set(name, all.get(name)); }
		for (const name of wanted) if (!listed(name)) { const info = await stat(name); if (info) out.set(name, info); }
		return out;
	};
	const recording = {
		async begin(name) {
			if (!isRecordingPartial(name)) throw fail('name', 'This is not an unfinished recording.');
			if (!await prepare()) throw recordingStorageError();
			const bytes = new Uint8Array(); await beforeStep('write', name, bytes);
			const result = await request('recording.begin', {name});
			if (result?.size !== 0) throw fail('protocol', 'The native folder did not verify the empty recording.');
			await afterStep('write', name, bytes);
		},
		async append(name, offset, value) {
			if (!isRecordingPartial(name)) throw fail('name', 'This is not an unfinished recording.');
			if (!writable) throw recordingStorageError();
			const bytes = exactBytes(value);
			if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(offset + bytes.length)) throw fail('recording-size', 'The recording byte count is not readable.');
			await beforeStep('write', name, bytes);
			for (let at = 0; at < bytes.length || at === 0; at += CHUNK) {
				const part = bytes.subarray(at, at + CHUNK), end = offset + part.length;
				const result = await request('recording.append', {name, offset, bytes: part});
				if (result?.offset !== end) throw fail('protocol', 'The native folder did not verify the recording byte range.');
				offset = end;
			}
			await afterStep('write', name, bytes); return offset;
		}
	};
	const pressureBytes = (value, size) => {
		if (!(value instanceof Uint8Array) || size !== undefined && value.length !== size) throw new TypeError('Deletion custody needs exact bytes.');
		return value.slice();
	};
	const pressureDigest = value => { if (typeof value !== 'string' || !/^[0-9a-f]{64}$/.test(value)) throw new TypeError('Deletion custody needs an exact digest.'); return value; };
	const pressureNote = name => { parts(name); if (!isNoteFile(name) || /[\u0000-\u001f\u007f]/.test(name)) throw fail('name', 'This is not a note filename.'); };
	const pressureBoolean = (result, key) => { if (typeof result?.[key] !== 'boolean') throw fail('protocol', 'The native folder did not report the deletion result.'); return result[key]; };
	const pressureWrite = async (name, expectedDigest, bytes) => {
		const id = token(); let settled = false;
		try {
			await request('delete.write.begin', {name, id, size: bytes.length, digest: await sha256(bytes), expectedDigest});
			for (let offset = 0; offset < bytes.length; offset += CHUNK) {
				const end = Math.min(bytes.length, offset + CHUNK), result = await request('write.chunk', {id, offset, bytes: bytes.subarray(offset, end)});
				if (result?.offset !== end) throw fail('protocol', 'The native folder did not accept the complete byte range.');
			}
			const result = await request('write.commit', {id}), written = pressureBoolean(result, 'written');
			settled = true; return written;
		} finally { if (!settled) await request('write.abort', {id}); }
	};
	const deletePressure = {
		async list() { return (await list()).filter(isDeletePrivateName); },
		async clear(name) {
			if (!isDeletePrivateName(name)) throw fail('name', 'This is not a deletion custody file.');
			await remove(name);
			return true;
		},
		async read(name) {
			if (!isDeletePrivateName(name)) throw fail('name', 'This is not a deletion custody file.');
			return read(name);
		},
		async writeFrame(slot, expected, value, {releaseReserve = null} = {}) {
			deleteFrameName(slot); const bytes = pressureBytes(value, DELETE_FRAME_BYTES);
			expected = expected === null ? null : pressureBytes(expected, DELETE_FRAME_BYTES);
			const reserve = releaseReserve === null ? null : pressureBytes(releaseReserve);
			if (expected && !expected.subarray(0, DELETE_HEADER_BYTES).every((byte, i) => byte === bytes[i])) throw fail('ownership', 'A deletion frame cannot replace its ownership header.');
			return pressureBoolean(await request('delete.frame', {slot, frame: btoa(String.fromCharCode(...bytes)),
				expectedDigest: expected === null ? null : await sha256(expected), reserveDigest: reserve === null ? null : await sha256(reserve)}), 'written');
		},
		async reserve(expected, value) {
			const bytes = pressureBytes(value); expected = expected === null ? null : pressureBytes(expected);
			if (!await prepare()) throw fail('read-only', reason || 'These notes are read-only here.');
			return pressureWrite(DELETE_RESERVE_FILE, expected === null ? null : await sha256(expected), bytes);
		},
		async releaseReserve(value) {
			const bytes = pressureBytes(value);
			return pressureBoolean(await request('delete.remove', {name: DELETE_RESERVE_FILE, digest: await sha256(bytes)}), 'removed');
		},
		async observe(file) {
			pressureNote(file); const result = await request('delete.observe', {name: file});
			if (result?.missing === true) return null;
			pressureDigest(result?.digest);
			if (typeof result?.epoch !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(result.epoch) || !Number.isSafeInteger(result.generation) || result.generation < 0) throw fail('protocol', 'The native folder did not report its file identity.');
			return {digest: result.digest, identity: {epoch: result.epoch, generation: result.generation}};
		},
		async detach(file, {held, digest, identity}) {
			pressureNote(file); pressureDigest(digest);
			if (!isDeletePrivateName(held) || !held.endsWith('.held')) throw fail('name', 'This is not a held deletion body.');
			if (typeof identity?.epoch !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(identity.epoch) || !Number.isSafeInteger(identity.generation) || identity.generation < 0) throw fail('identity', 'The deletion target needs its current native file identity.');
			const result = await request('delete.detach', {name: file, held, digest, epoch: identity.epoch, generation: identity.generation});
			if (!['detached', 'changed', 'missing'].includes(result?.state)) throw fail('protocol', 'The native folder did not report the detach result.');
			return result.state;
		},
		async removeOwned(name, digest) {
			if (!isDeleteOwnedName(name)) throw fail('name', 'This is not an owned deletion path.');
			pressureDigest(digest); return pressureBoolean(await request('delete.remove', {name, digest}), 'removed');
		},
		async checkpoint(value, baseDigest) { const bytes = pressureBytes(value); pressureDigest(baseDigest); return pressureWrite('notes.json', baseDigest, bytes); },
	};
	return {deviceOnly: privateStore, read, readChunks, write, writeBlob, remove, list, stat, statAll, statMany, prepare, recording, deletePressure: privateStore ? null : deletePressure, get streamingAttachments() { return writable === true; }, get writable() { return writable; }, get ascii() { return false; }, get reason() { return reason; }};
}

export function createNativeNotesLocks({call, token = () => crypto.randomUUID(), webLocks = globalThis.navigator?.locks}) {
	let syncTail = Promise.resolve();
	return {async request(name, options = {}, run) {
		if (typeof options === 'function') { run = options; options = {}; }
		if (typeof name === 'string' && name.startsWith('rapier-notes-sync:')) {
			if (typeof webLocks?.request === 'function') return webLocks.request(name, options, run);
			const turn = syncTail.then(() => run({name, mode: 'exclusive'}));
			syncTail = turn.catch(() => {});
			return turn;
		}
		const {signal, mode, ifAvailable = false} = options;
		const prefix = 'rapier-notes-recording:notes:', stem = name.startsWith(prefix) ? name.slice(prefix.length) : '';
		if ((name !== 'rapier-notes:notes' && recordingStem(stem + '.partial') !== stem) || mode !== 'exclusive' || typeof ifAvailable !== 'boolean') throw fail('scope', 'Unknown native Notes lock.');
		if (signal?.aborted) throw new DOMException('Notes lease canceled', 'AbortError');
		const id = token();
		const cancel = () => { void call('notes.store.lock.cancel', {id}).catch(() => {}); };
		signal?.addEventListener('abort', cancel, {once: true});
		try {
			const result = await call('notes.store.lock.acquire', {id, name, ifAvailable});
			if (result?.acquired === false && ifAvailable) return await run(null);
			if (result?.acquired !== true) throw fail('protocol', 'The native folder did not grant its lease.');
			return await run({name, mode: 'exclusive'});
		} catch (error) {
			if (signal?.aborted) throw new DOMException('Notes lease canceled', 'AbortError');
			throw error;
		} finally {
			signal?.removeEventListener('abort', cancel);
			await call('notes.store.lock.release', {id});
		}
	}};
}

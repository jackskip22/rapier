import {createNativeByteStore as nativeByteStore, createNativeNotesLocks as nativeNotesLocks} from './native-store.mjs';
import {createWorkerExecution} from '../shell/worker-execution.mjs';
import {exactBytes, sha256, blobByteChunks, checkByteAbort, byteCopyError} from './integrity.mjs';
import {parts, FOLDERS, listedAs} from './opfs-paths.mjs';
import {stampFor} from './search-store.mjs';
import {directoryEntries, directoryStamps} from './opfs-read.mjs';
import {isRecordingPartial, recordingStorageError} from './recording-files.mjs';
import {notesHostWords, nativeWorkerName} from './host-words.mjs';
import {DELETE_FRAME_BYTES, deleteFrameName, isDeletePrivateName} from './delete-intent.mjs';

export function createNativeByteStore(options) { return nativeByteStore(options); }
export function createNativeNotesLocks(options) { return nativeNotesLocks(options); }

const fail = (code, message) => Object.assign(new Error(message), {code});
const missing = error => error?.name === 'NotFoundError';
function fileWorker() {
 const source = globalThis.RapierNotesOPFSWorker?.workerSource;
 if (typeof source !== 'function' || typeof Worker !== 'function') throw fail('atomic', notesHostWords().Device + ' cannot safely replace a note. These notes are read-only here; opening, search and backup still work.');
 return createWorkerExecution({source, name: nativeWorkerName('rapier-notes-files')});
}
const errorRecord = error => ({name: String(error?.name || 'Error'), message: String(error?.message || error), ...(error?.code !== undefined ? {code: error.code} : {})});
function workerPort(directory, path, createWorker) {
 let worker, fault, sequence = 0; const pending = new Map();
 const finish = (id, error, value) => {
  const job = pending.get(id); if (!job) return;
  pending.delete(id); job.signal?.removeEventListener('abort', job.cancel);
  error ? job.reject(error) : job.resolve(value);
 };
 const stop = error => {
  fault ||= error instanceof Error ? error : new Error(String(error));
  for (const id of pending.keys()) finish(id, fault);
  worker?.terminate();
 };
 const open = () => {
  if (fault) throw fault;
  if (worker) return worker;
  worker = createWorker();
  worker.onerror = event => { event.preventDefault?.(); stop(event.error || Object.assign(new Error(event.message || 'The notes file worker stopped before it answered.'), {name: 'Error'})); };
  worker.onmessageerror = () => stop(new Error('The notes file worker could not read its answer.'));
  worker.onmessage = ({data}) => {
   const job = pending.get(data?.id); if (!job) return;
   if (data.progress) {
    let error;
    try { job.onProgress?.(data.progress); } catch (caught) { error = errorRecord(caught); }
    try { worker.postMessage({id: data.id, operation: 'progress', ...(error ? {error} : {})}); }
    catch (caught) { stop(caught); }
   } else finish(data.id, data.error ? Object.assign(new Error(data.error.message), data.error) : null, data.value);
  };
  return worker;
 };
 const send = async (operation, value = {}, {signal, onProgress} = {}) => {
  checkByteAbort(signal); const port = open(); await directory();
  if (fault) throw fault; checkByteAbort(signal);
  return new Promise((resolve, reject) => {
   const id = ++sequence, cancel = () => { try { port.postMessage({id, operation: 'cancel'}); } catch (error) { stop(error); } };
   pending.set(id, {resolve, reject, signal, cancel, onProgress});
   signal?.addEventListener('abort', cancel, {once: true});
   try { port.postMessage({id, operation, path, ...value, ...(onProgress ? {progress: true} : {})}); }
   catch (error) { finish(id, error); }
  });
 };
 send.close = () => worker?.terminate();
 return send;
}

export function createByteStore({directory, path = ['notes'], memory = null, token = () => crypto.randomUUID(), beforeStep = async () => {}, afterStep = async () => {}, createWorker = fileWorker} = {}) {
	let writable = memory ? true : undefined, ascii = false, reason = '';
	const request = memory ? null : workerPort(directory, path, createWorker);
	const folders = new Map();
	const folderAt = async (path, create) => {
		const key = path.join('/'); let dir = folders.get(key);
		if (!dir) { dir = path.length ? await (await folderAt(path.slice(0, -1), create)).getDirectoryHandle(path.at(-1), {create}) : await directory(); folders.set(key, dir); }
		return dir;
	};
	const locate = async (name, create = false) => { const path = parts(name); return {dir: await folderAt(path.slice(0, -1), create), name: path.at(-1)}; };
	const read = async name => {
		parts(name); await beforeStep('read', name);
		if (memory) { const value = memory.get(name); return value == null ? null : exactBytes(value instanceof Blob ? await value.arrayBuffer() : value); }
		try { const at = await locate(name); return new Uint8Array(await (await (await at.dir.getFileHandle(at.name)).getFile()).arrayBuffer()); }
		catch (error) { if (missing(error)) return null; throw error; }
	};
	const readBlob = async name => {
		parts(name); await beforeStep('read', name);
		if (memory) { const value = memory.get(name); return value == null ? null : value instanceof Blob ? value : new Blob([value]); }
		try { const at = await locate(name); return await (await at.dir.getFileHandle(at.name)).getFile(); }
		catch (error) { if (missing(error)) return null; throw error; }
	};
	async function* readChunks(name, {signal, chunkBytes, onOpen} = {}) {
		const file = await readBlob(name); checkByteAbort(signal);
		onOpen?.(file === null ? null : {size: file.size, modified: memory ? null : file.lastModified});
		if (file !== null) yield* blobByteChunks(file, {signal, chunkBytes});
	}
	const writeBlob = async (name, blob, {signal, onProgress} = {}) => {
		parts(name);
		if (memory) throw fail('memory', 'This tab has only temporary storage. Keep the original file and open Notes with persistent storage.');
		if (!writable) throw fail('read-only', reason || 'These notes are read-only here.');
		if (!(blob instanceof Blob)) throw new TypeError('A file copy needs an original Blob.');
		checkByteAbort(signal); await beforeStep('write', name, blob);
		return request('writeBlob', {name, blob, token: token()}, {signal, onProgress});
	};

	const walk = async prefix => directoryEntries(await directory(), prefix);
	const list = async (prefix = '') => {
		if (!FOLDERS.has(prefix)) throw fail('name', 'This folder is not part of Notes.');
		if (memory) return [...memory.keys()].map(n => listedAs(n, prefix)).filter(n => n !== null);
		try { return (await walk(prefix)).map(([name]) => name); }
		catch (error) { if (prefix && missing(error)) return []; throw error; }
	};
	const stat = async name => {
		parts(name);
		if (memory) { const value = memory.get(name); if (value == null) return null; return {size: value instanceof Blob ? value.size : value.length, modified: null}; }
		try { const at = await locate(name); return stampFor(await (await at.dir.getFileHandle(at.name)).getFile()); }
		catch (error) { if (missing(error)) return null; throw error; }
	};
	const statAll = async (prefix = '', names) => {
		if (!FOLDERS.has(prefix)) throw fail('name', 'This folder is not part of Notes.');
		const wanted = names ? new Set(names) : null;
		if (memory) {
			const out = new Map();
			for (const [path, value] of memory) { const name = listedAs(path, prefix); if (name !== null && (!wanted || wanted.has(name))) out.set(name, {size: value instanceof Blob ? value.size : value.length, modified: null}); }
			return out;
		}
		if (createWorker !== fileWorker || typeof Worker === 'function' && typeof globalThis.RapierNotesOPFSWorker?.workerSource === 'function')
			return request('statAll', {prefix, names: wanted ? [...wanted] : null});
		return directoryStamps(await directory(), prefix, names);
	};
	const remove = async name => {
		parts(name); if (!writable) throw fail('read-only', reason || 'These notes are read-only here.');
		await beforeStep('remove', name);
		if (memory) memory.delete(name);
		else try { const at = await locate(name); await at.dir.removeEntry(at.name); } catch (error) { if (!missing(error)) throw error; }
		await afterStep('remove', name);
	};
	const write = async (name, value) => {
		parts(name); if (!writable) throw fail('read-only', reason || 'These notes are read-only here.');
		const bytes = exactBytes(value);
		await beforeStep('write', name, bytes);
		if (memory) memory.set(name, bytes);
		else await request('write', {name, bytes, token: token()});
		await afterStep('write', name, bytes);
	};
	const prepare = async () => {
		if (writable !== undefined) return writable;
		try { const result = await request('prepare', {token: token()}); ascii = result.ascii; writable = true; }
		catch (error) {
			if (error?.code !== 'atomic' && error?.name !== 'NotSupportedError') throw error;
			writable = false; reason = error.message;
		}
		return writable;
	};
	const recording = memory ? null : {
		async begin(name) {
			if (!isRecordingPartial(name)) throw fail('name', 'This is not an unfinished recording.');
			if (!await prepare()) throw recordingStorageError();
			if (await stat(name) !== null) throw fail('collision', 'This unfinished recording already exists.');
			const bytes = new Uint8Array(); await beforeStep('write', name, bytes);
			await request('begin', {name, token: token()});
			await afterStep('write', name, bytes);
		},
		async append(name, offset, value) {
			if (!isRecordingPartial(name)) throw fail('name', 'This is not an unfinished recording.');
			if (!writable) throw recordingStorageError();
			const bytes = exactBytes(value);
			if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(offset + bytes.length)) throw fail('recording-size', 'The recording byte count is not readable.');
			await beforeStep('write', name, bytes);
			const size = await request('append', {name, offset, bytes, token: token()});
			await afterStep('write', name, bytes); return size;
		},
	};
	const pressureBytes = (value, size) => {
		if (!(value instanceof Uint8Array) || size !== undefined && value.length !== size) throw new TypeError('Deletion custody needs exact bytes.');
		return value.slice();
	};
	const deletePressure = memory ? null : {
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
		async writeFrame(slot, expected, bytes, {releaseReserve = null} = {}) {
			deleteFrameName(slot);
			return request('deleteFrame', {slot, expected: expected === null ? null : pressureBytes(expected, DELETE_FRAME_BYTES),
				bytes: pressureBytes(bytes, DELETE_FRAME_BYTES), releaseReserve: releaseReserve === null ? null : pressureBytes(releaseReserve), token: token()});
		},
		async reserve(expected, bytes) {
			bytes = pressureBytes(bytes); expected = expected === null ? null : pressureBytes(expected);
			if (!await prepare()) throw fail('read-only', reason || 'These notes are read-only here.');
			return request('deleteReserve', {expected, bytes, token: token()});
		},
		releaseReserve: async expected => request('deleteRelease', {expected: pressureBytes(expected)}),
		observe: file => request('deleteObserve', {name: file}),
		detach: (file, {held, digest, identity}) => request('deleteDetach', {name: file, held, digest, identity}),
		removeOwned: (name, digest) => request('deleteRemove', {name, digest}),
		checkpoint: async (bytes, baseDigest) => request('deleteCheckpoint', {bytes: pressureBytes(bytes), baseDigest, token: token()}),
	};
	return {close: () => request?.close(), read, readBlob, readChunks, write, writeBlob, remove, list, stat, statAll, prepare, recording, deletePressure, get streamingAttachments() { return !memory && writable === true; }, get writable() { return writable; }, get ascii() { return ascii; }, get reason() { return reason; }};
}

const isVaultPrivatePath = name => name === 'notes.json' || name === '.rapier-owner.json' ||
	name.startsWith('history/') || name.startsWith('thumbs/') || name.startsWith('imports/') ||
	name.startsWith('.rapier-') || isDeletePrivateName(name);

export function createDirectoryByteStore({handle, privateStore}) {
	if (!handle || !privateStore) throw new TypeError('createDirectoryByteStore needs a directory handle and privateStore.');
	const td = new TextDecoder();
	const trashedSet = new Set();
	const stashKey = name => 'history/blobs/.vault-trash-' + encodeURIComponent(name);

	const locateInVault = async (name, create = false) => {
		const segs = parts(name);
		let dir = handle;
		for (let i = 0; i < segs.length - 1; i++) dir = await dir.getDirectoryHandle(segs[i], {create});
		return {dir, leaf: segs.at(-1), segs};
	};
	const removeFromVault = async name => {
		const segs = parts(name);
		const dirs = [handle];
		try {
			for (let i = 0; i < segs.length - 1; i++) dirs.push(await dirs[i].getDirectoryHandle(segs[i]));
			await dirs.at(-1).removeEntry(segs.at(-1));
		} catch (error) {
			if (!missing(error)) throw error;
			return;
		}
		for (let i = segs.length - 2; i >= 0; i--) {
			const sub = dirs[i + 1];
			let empty = true;
			for await (const _ of sub) { empty = false; break; }
			if (!empty) break;
			try { await dirs[i].removeEntry(segs[i]); } catch (_) { break; }
		}
	};
	const spelled = async name => {
		const segs = parts(name); let dir = handle;
		for (let at = 0; dir && at < segs.length - 1; at++) {
			const alike = []; for await (const [name, found] of dir) if (found.kind === 'directory' && name.normalize('NFC').toLowerCase() === segs[at].normalize('NFC').toLowerCase()) alike.push([name, found]);
			const [name, found] = alike.find(([name]) => name === segs[at]) || alike[0] || [segs[at], null];
			segs[at] = name; dir = found;
		}
		return segs.join('/');
	};
	const writeToVault = async (name, bytes) => {
		const {dir, leaf} = await locateInVault(name, true);
		const fh = await dir.getFileHandle(leaf, {create: true});
		const w = await fh.createWritable();
		try { await w.write(bytes); await w.close(); }
		catch (error) { await w.abort().catch(() => {}); throw error; }
		const back = new Uint8Array(await (await fh.getFile()).arrayBuffer());
		if (back.length !== bytes.length || !back.every((b, i) => b === bytes[i])) throw fail('atomic', 'The folder file write did not read back identically.');
	};
	const readVaultOnly = async name => {
		try {
			const {dir, leaf} = await locateInVault(name, false);
			return new Uint8Array(await (await (await dir.getFileHandle(leaf)).getFile()).arrayBuffer());
		} catch (error) { if (missing(error)) return null; throw error; }
	};
	const syncTrashedWithVault = async indexBytes => {
		let parsed;
		try { parsed = JSON.parse(td.decode(indexBytes)); } catch { return; }
		const notes = parsed?.notes || {};
		for (const [file, entry] of Object.entries(notes)) {
			if (entry?.trashed) {
				trashedSet.add(file);
				try {
					const {dir, leaf} = await locateInVault(file, false);
					const diskBytes = new Uint8Array(await (await (await dir.getFileHandle(leaf)).getFile()).arrayBuffer());
					await privateStore.write(stashKey(file), diskBytes);
					await removeFromVault(file);
				} catch (error) { if (!missing(error)) throw error; }
			} else if (trashedSet.has(file)) {
				trashedSet.delete(file);
				const stashed = await privateStore.read(stashKey(file));
				if (stashed != null) {
					const existing = await readVaultOnly(file);
					if (existing == null) await writeToVault(file, stashed);
					await privateStore.remove(stashKey(file));
				}
			}
		}
	};
	const read = async name => {
		parts(name);
		if (isVaultPrivatePath(name)) return privateStore.read(name);
		const live = await readVaultOnly(name);
		if (live != null) return live;
		if (trashedSet.has(name)) return privateStore.read(stashKey(name));
		return null;
	};
	const readBlob = async name => {
		parts(name);
		if (isVaultPrivatePath(name)) return privateStore.readBlob(name);
		try { const {dir, leaf} = await locateInVault(name, false); return await (await dir.getFileHandle(leaf)).getFile(); }
		catch (error) {
			if (!missing(error)) throw error;
			if (trashedSet.has(name)) return privateStore.readBlob(stashKey(name));
			return null;
		}
	};
	async function* readChunks(name, {signal, chunkBytes, onOpen} = {}) {
		const file = await readBlob(name); checkByteAbort(signal);
		onOpen?.(file === null ? null : {size: file.size, modified: file.lastModified ?? null});
		if (file !== null) yield* blobByteChunks(file, {signal, chunkBytes});
	}
	const write = async (name, value) => {
		parts(name);
		const bytes = exactBytes(value);
		if (isVaultPrivatePath(name)) {
			await privateStore.write(name, bytes);
			if (name === 'notes.json') await syncTrashedWithVault(bytes);
			return;
		}
		if (trashedSet.has(name)) { await privateStore.write(stashKey(name), bytes); return; }
		await writeToVault(name, bytes);
	};
	const writeBlob = async (name, blob, {signal, onProgress} = {}) => {
		parts(name);
		if (!(blob instanceof Blob)) throw new TypeError('A file copy needs an original Blob.');
		checkByteAbort(signal);
		if (isVaultPrivatePath(name)) return privateStore.writeBlob(name, blob, {signal, onProgress});
		if (await stat(name) !== null) throw fail('collision', 'Another file already uses ' + name + '. It was kept; retry adding the original.');
		try {
			const bytes = new Uint8Array(await blob.arrayBuffer());
			checkByteAbort(signal); await writeToVault(name, bytes);
			return {size: bytes.length, digest: await sha256(bytes)};
		} catch (error) { await removeFromVault(name).catch(() => {}); throw byteCopyError(error); }
	};
	const remove = async name => {
		parts(name);
		if (isVaultPrivatePath(name)) return privateStore.remove(name);
		trashedSet.delete(name);
		await privateStore.remove(stashKey(name));
		await removeFromVault(name);
	};
	const list = async (prefix = '') => {
		if (!FOLDERS.has(prefix)) throw fail('name', 'This folder is not part of Notes.');
		if (prefix === 'thumbs' || prefix === 'imports' || prefix.startsWith('history/')) {
			const res = await privateStore.list(prefix);
			return prefix === 'history/blobs' ? res.filter(n => !n.startsWith('.vault-trash-')) : res;
		}
		let names = [];
		try { names = (await directoryEntries(handle, prefix)).map(([n]) => n); }
		catch (error) { if (!(prefix && missing(error))) throw error; }
		if (!prefix) {
			const set = new Set(names.filter(n => !isVaultPrivatePath(n)));
			for (const t of trashedSet) set.add(t);
			return [...set];
		}
		return names;
	};
	const stat = async name => {
		parts(name);
		if (isVaultPrivatePath(name)) return privateStore.stat(name);
		try { const {dir, leaf} = await locateInVault(name, false); return stampFor(await (await dir.getFileHandle(leaf)).getFile()); }
		catch (error) {
			if (!missing(error)) throw error;
			if (trashedSet.has(name)) return privateStore.stat(stashKey(name));
			return null;
		}
	};
	const statAll = async (prefix = '', names) => {
		if (!FOLDERS.has(prefix)) throw fail('name', 'This folder is not part of Notes.');
		if (prefix === 'thumbs' || prefix === 'imports' || prefix.startsWith('history/')) {
			const map = await privateStore.statAll(prefix, names);
			if (prefix === 'history/blobs') for (const k of [...map.keys()]) if (k.startsWith('.vault-trash-')) map.delete(k);
			return map;
		}
		const map = await directoryStamps(handle, prefix, names);
		if (!prefix) {
			for (const k of [...map.keys()]) if (isVaultPrivatePath(k)) map.delete(k);
			for (const t of trashedSet) if (!names || names.includes(t)) {
				const st = await privateStore.stat(stashKey(t));
				if (st) map.set(t, st);
			}
		}
		return map;
	};
	return {
		externalVault: true,
		read, readBlob, readChunks, write, writeBlob, remove, list, stat, statAll, spelled,
		prepare: async () => {
			await privateStore.prepare?.();
			const existing = await privateStore.read('notes.json');
			if (existing) {
				try {
					const parsed = JSON.parse(td.decode(existing));
					for (const [f, e] of Object.entries(parsed?.notes || {})) if (e?.trashed) trashedSet.add(f);
				} catch {}
			}
			return true;
		},
		recording: null,
		deletePressure: null,
		get streamingAttachments() { return true; },
		get writable() { return true; },
		get ascii() { return false; },
		get reason() { return ''; },
	};
}

// SPDX-License-Identifier: AGPL-3.0-only
import {parts} from './opfs-paths.mjs';
import {directoryStamps} from './opfs-read.mjs';
import {sameBytes as same, sha256, sha256State, blobByteChunks, checkByteAbort, byteCopyError} from './integrity.mjs';
import {isRecordingPartial} from './recording-files.mjs';
import {notesHostWords} from './host-words.mjs';
import {isNoteFile} from './model.mjs';
import {DELETE_FRAME_BYTES, DELETE_HEADER_BYTES, deleteFrameName, isDeletePrivateName, isDeleteOwnedName} from './delete-intent.mjs';

const fail = (code, message) => Object.assign(new Error(message), {code});
const missing = error => error?.name === 'NotFoundError';
const atomic = () => fail('atomic', notesHostWords().Device + ' cannot safely replace a note. These notes are read-only here; opening, search and backup still work.');
const failure = error => ({name: String(error?.name || 'Error'), message: String(error?.message || error), ...(error?.code !== undefined ? {code: error.code} : {})});
const synchronous = value => { if (value !== undefined) throw fail('atomic', 'The notes folder did not provide synchronous file access.'); };

async function locate(directory, name, create = false) {
  const path = parts(name); let dir = directory;
  for (const parent of path.slice(0, -1)) dir = await dir.getDirectoryHandle(parent, {create});
  return {dir, name: path.at(-1)};
}
async function fileAt(dir, name) {
  try { return await (await dir.getFileHandle(name)).getFile(); }
  catch (error) { if (missing(error)) return null; throw error; }
}
async function scratch(dir, name) {
  try { await dir.getFileHandle(name); throw fail('collision', 'A temporary file already uses this name. It was kept; retry saving.'); }
  catch (error) { if (!missing(error)) throw error; }
  return dir.getFileHandle(name, {create: true});
}
async function discard(dir, name, handle) {
  try { if (await handle.isSameEntry(await dir.getFileHandle(name))) await dir.removeEntry(name); }
  catch (error) { if (!missing(error)) throw error; }
}
async function accessFor(handle) {
  if (typeof handle.createSyncAccessHandle !== 'function' || typeof handle.move !== 'function') throw atomic();
  return handle.createSyncAccessHandle();
}
function put(access, bytes, offset = 0) {
  for (let at = 0; at < bytes.length;) {
    const count = access.write(bytes.subarray(at), {at: offset + at});
    if (!Number.isSafeInteger(count) || count <= 0 || count > bytes.length - at) throw fail('verify', 'The notes folder did not complete the synchronous write.');
    at += count;
  }
}
function seal(access, size) {
  synchronous(access.truncate(size)); synchronous(access.flush()); synchronous(access.close());
}
async function writerFor(handle) {
  if (typeof handle.move !== 'function') throw atomic();
  if (typeof handle.createWritable === 'function') {
    const writable = await handle.createWritable();
    if (typeof writable?.seek === 'function') {
      let position = 0, closed = false;
      return {
        async write(bytes, offset = position) {
          if (offset !== position) { await writable.seek(offset); position = offset; }
          if (bytes.length) { await writable.write(bytes); position += bytes.length; }
        },
        async flush() {},
        async seal(size, bytes = null) {
          closed = true; await writable.close();
          const access = await accessFor(handle), back = bytes && new Uint8Array(size);
          try { synchronous(access.flush()); return !bytes || access.getSize() === size && (!size || access.read(back, {at: 0}) === size) && same(back, bytes); }
          finally { synchronous(access.close()); }
        },
        async close() { if (!closed) { closed = true; await writable.abort?.(); } }
      };
    }
    await writable?.abort?.();
  }
  const access = await accessFor(handle);
  let closed = false;
  return {
    async write(bytes, offset = 0) { put(access, bytes, offset); },
    async flush() { synchronous(access.flush()); },
    async seal(size, bytes = null) { seal(access, size); closed = true; return !bytes || same(new Uint8Array(await (await handle.getFile()).arrayBuffer()), bytes); },
    async close() { if (!closed) { closed = true; synchronous(access.close()); } }
  };
}
async function write(directory, name, bytes, token, refusal = 'The notes folder did not keep the bytes written to ' + name + '.', fresh = false, condition = null) {
  const at = await locate(directory, name, true), tmp = '.rapier-write-' + token + '.tmp'; let writer, handle, owned = false;
  try {
    handle = await scratch(at.dir, tmp); owned = true; writer = await writerFor(handle);
    await writer.write(bytes, 0); const kept = await writer.seal(bytes.length, bytes); writer = null;
    if (!kept) throw fail('verify', refusal);
    if (fresh && await fileAt(at.dir, at.name) !== null) throw fail('collision', 'This unfinished recording already exists.');
    if (condition && !await condition()) return false;
    await handle.move(at.dir, at.name); owned = false; return true;
  } finally {
    try { if (writer) await writer.close(); }
    finally { if (owned) try { await discard(at.dir, tmp, handle); } catch (error) { if (condition) throw error; } }
  }
}
async function prepare(directory, token) {
  const stem = '.rapier-atomic-' + token, a = stem + '.tmp', b = stem + '-target.tmp', u = stem + '-é.tmp';
  let writer, ascii = false; const owned = new Map();
  const create = async name => { const handle = await scratch(directory, name); owned.set(name, handle); return handle; };
  try {
    const first = await create(a), target = await create(b);
    const old = new Uint8Array([239,187,191,13,10,0,255]), next = new Uint8Array([65,13,10]);
    writer = await writerFor(target); await writer.write(old, 0); await writer.seal(old.length); writer = null;
    writer = await writerFor(first); await writer.write(next, 0); await writer.flush();
    if (!same(new Uint8Array(await (await target.getFile()).arrayBuffer()), old)) throw fail('atomic', notesHostWords().keeper + ' exposed an unfinished file write. These notes are read-only here.');
    await writer.seal(next.length); writer = null;
    if (!same(new Uint8Array(await (await target.getFile()).arrayBuffer()), old)) throw fail('atomic', notesHostWords().keeper + ' did not keep the file after an abandoned write. These notes are read-only here.');
    await first.move(directory, b); owned.delete(a); owned.set(b, first);
    if (!same(new Uint8Array(await (await fileAt(directory, b)).arrayBuffer()), next) || await fileAt(directory, a) !== null) throw fail('atomic', notesHostWords().keeper + ' did not replace the whole file. These notes are read-only here.');
    const empty = await create(a); writer = await writerFor(empty); await writer.seal(0); writer = null;
    await empty.move(directory, b); owned.delete(a); owned.set(b, empty);
    if ((await fileAt(directory, b)).size !== 0) throw fail('atomic', notesHostWords().keeper + ' did not keep an empty file. These notes are read-only here.');
    try { await create(u); }
    catch (error) { if (['TypeMismatchError', 'InvalidCharacterError', 'TypeError'].includes(error?.name)) ascii = true; else throw error; }
    return {ascii};
  } finally {
    try { if (writer) await writer.close(); }
    finally { for (const [name, handle] of owned) try { await discard(directory, name, handle); } catch (_) {} }
  }
}
async function sweep(directory, jobs) {
  for (const path of [[], ['attachments'], ['audio'], ...['manifests', 'texts', 'blobs'].map(sub => ['history', sub])]) try {
    let dir = directory; for (const part of path) dir = await dir.getDirectoryHandle(part);
    for await (const [name, handle] of dir) if (handle.kind === 'file' && /^\.rapier-(?:write|atomic|attachment|recording)-[0-9a-f-]{36}.*\.tmp(?:\.crswap)?$/.test(name) && ![...jobs.values()].some(job => job.token && name.includes(job.token)) && Date.now() - (await handle.getFile()).lastModified > 86400000) await dir.removeEntry(name);
  } catch (_) {}
}
async function writeBlob(request, signal, progress) {
  const {directory, name, blob, token} = request, at = await locate(directory, name, true), tmp = '.rapier-attachment-' + token + '.tmp';
  let writer, handle, staged = false;
  try {
    checkByteAbort(signal);
    if (await fileAt(at.dir, at.name) !== null) throw fail('collision', 'Another file already uses ' + name + '. It was kept; retry adding the original.');
    handle = await scratch(at.dir, tmp); staged = true; writer = await writerFor(handle);
    const hash = sha256State(); let done = 0;
    await progress({phase: 'writing', done, total: blob.size});
    for await (const bytes of blobByteChunks(blob, {signal})) {
      hash.update(bytes); await writer.write(bytes, done); done += bytes.length;
      await progress({phase: 'writing', done, total: blob.size});
    }
    checkByteAbort(signal); await writer.seal(blob.size); writer = null;
    const digest = hash.finish(), back = await handle.getFile();
    if (back.size !== blob.size) throw fail('verify', 'The file copy has a different size. Keep the original file.');
    const actual = sha256State(); done = 0;
    await progress({phase: 'verifying', done, total: blob.size});
    for await (const bytes of blobByteChunks(back, {signal})) {
      actual.update(bytes); done += bytes.length; await progress({phase: 'verifying', done, total: blob.size});
    }
    if (actual.finish() !== digest) throw fail('verify', 'The file copy did not match the original. No link was added. Keep the original file.');
    checkByteAbort(signal);
    if (await fileAt(at.dir, at.name) !== null) throw fail('collision', 'Another file arrived under ' + name + '. It was kept; retry adding the original.');
    checkByteAbort(signal); await handle.move(at.dir, at.name); staged = false;
    return {size: blob.size, digest};
  } catch (error) { throw byteCopyError(error); }
  finally {
    try { if (writer) await writer.close(); }
    finally { if (staged) try { await discard(at.dir, tmp, handle); } catch (error) {
      if (!missing(error)) throw fail('cleanup', 'The unfinished copy could not be removed: attachments/' + tmp + '. No link was added. Keep the original file and retry after storage is available.');
    } }
  }
}
async function recording(request) {
  const {directory, name, bytes, offset, operation, token} = request;
  if (!isRecordingPartial(name)) throw fail('name', 'This is not an unfinished recording.');
  const at = await locate(directory, name, operation === 'begin'), previous = await fileAt(at.dir, at.name);
  if (operation === 'begin') {
    if (previous !== null) throw fail('collision', 'This unfinished recording already exists.');
    await write(directory, name, new Uint8Array(), token, 'The unfinished recording could not be started safely.', true);
    if ((await fileAt(at.dir, at.name)).size !== 0) throw fail('verify', 'The unfinished recording could not be started safely.');
    return;
  }
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(offset + bytes.length)) throw fail('recording-size', 'The recording byte count is not readable.');
  if (previous === null) throw Object.assign(new Error('File not found'), {name: 'NotFoundError'});
  if (previous.size !== offset) throw fail('changed', 'The unfinished recording changed. Its bytes were kept.');
  const tmp = '.rapier-recording-' + token + '.tmp', expected = sha256State(); let writer, handle, owned = false;
  try {
    handle = await scratch(at.dir, tmp); owned = true; writer = await writerFor(handle);
    let done = 0;
    for await (const chunk of blobByteChunks(previous)) { expected.update(chunk); await writer.write(chunk, done); done += chunk.length; }
    expected.update(bytes); await writer.write(bytes, offset); await writer.seal(offset + bytes.length); writer = null;
    const back = await handle.getFile(), actual = sha256State();
    if (back.size !== offset + bytes.length) throw fail('verify', 'The last recording chunk could not be verified. Keep the audio captured so far.');
    for await (const chunk of blobByteChunks(back)) actual.update(chunk);
    if (actual.finish() !== expected.finish()) throw fail('verify', 'The last recording chunk could not be verified. Keep the audio captured so far.');
    await handle.move(at.dir, at.name); owned = false; return back.size;
  } finally {
    try { if (writer) await writer.close(); }
    finally { if (owned) try { await discard(at.dir, tmp, handle); } catch (_) {} }
  }
}

const deletionBytes = (value, size) => {
  if (!(value instanceof Uint8Array) || size !== undefined && value.length !== size) throw new TypeError('Deletion custody needs exact bytes.');
  return value;
};
const deletionDigest = value => { if (typeof value !== 'string' || !/^[0-9a-f]{64}$/.test(value)) throw new TypeError('Deletion custody needs an exact digest.'); return value; };
const deletionNote = name => {
  parts(name);
  if (!isNoteFile(name) || /[\u0000-\u001f\u007f]/.test(name)) throw fail('name', 'This is not a note filename.');
};
const deletionHeld = name => {
  if (!isDeletePrivateName(name) || !name.endsWith('.held')) throw fail('name', 'This is not a held deletion body.');
};
async function deletionRead(directory, name) {
  try { const at = await locate(directory, name); return await fileAt(at.dir, at.name); }
  catch (error) { if (missing(error)) return null; throw error; }
}
async function deletionMatch(directory, name, expected) {
  const file = await deletionRead(directory, name);
  return expected === null ? file === null : file !== null && same(new Uint8Array(await file.arrayBuffer()), expected);
}
const WHOLE_DIGEST_BYTES = 16 * 1024 * 1024;
async function deletionHash(file) {
  if (file === null) return null;
  if (file.size <= WHOLE_DIGEST_BYTES && globalThis.crypto?.subtle?.digest) return sha256(new Uint8Array(await file.arrayBuffer()));
  const hash = sha256State(); for await (const bytes of blobByteChunks(file)) hash.update(bytes); return hash.finish();
}
async function deletionRelease(directory, expected) {
  deletionBytes(expected);
  const name = '.rapier-delete-reserve.bin';
  if (!await deletionMatch(directory, name, expected)) return await deletionRead(directory, name) === null;
  await directory.removeEntry(name);
  if (await deletionRead(directory, name) !== null) throw fail('verify', 'The deletion reserve was not released.');
  return true;
}
async function deletionReplace(request, name, expected, bytes) {
  const {directory, token} = request;
  if (!await deletionMatch(directory, name, expected)) return false;
  if (!await write(directory, name, bytes, token, undefined, false, () => deletionMatch(directory, name, expected))) return false;
  if (!await deletionMatch(directory, name, bytes)) throw fail('verify', 'The deletion custody write could not be verified.');
  return true;
}
async function deletion(request) {
  const {directory, operation, name} = request;
  if (operation === 'deleteFrame') {
    const file = deleteFrameName(request.slot), bytes = deletionBytes(request.bytes, DELETE_FRAME_BYTES);
    const expected = request.expected === null ? null : deletionBytes(request.expected, DELETE_FRAME_BYTES);
    const reserve = request.releaseReserve === null ? null : deletionBytes(request.releaseReserve);
    if (expected && !same(expected.subarray(0, DELETE_HEADER_BYTES), bytes.subarray(0, DELETE_HEADER_BYTES)))
      throw fail('ownership', 'A deletion frame cannot replace its ownership header.');
    if (!await deletionMatch(directory, file, expected)) return false;
    if (reserve !== null && !await deletionMatch(directory, '.rapier-delete-reserve.bin', reserve)) return false;
    if (expected === null) {
      if (!await deletionReplace(request, file, null, bytes)) return false;
    } else {
      const handle = await directory.getFileHandle(file); let access;
      try {
        access = await accessFor(handle);
        const back = new Uint8Array(DELETE_FRAME_BYTES);
        if (access.getSize() !== DELETE_FRAME_BYTES || access.read(back, {at: 0}) !== DELETE_FRAME_BYTES || !same(back, expected)) return false;
        put(access, bytes.subarray(DELETE_HEADER_BYTES), DELETE_HEADER_BYTES);
        synchronous(access.flush()); synchronous(access.close()); access = null;
      } finally { if (access) synchronous(access.close()); }
      if (!await deletionMatch(directory, file, bytes)) throw fail('verify', 'The deletion frame could not be verified.');
    }
    return reserve === null || await deletionRelease(directory, reserve);
  }
  if (operation === 'deleteReserve') {
    const bytes = deletionBytes(request.bytes), expected = request.expected === null ? null : deletionBytes(request.expected);
    return deletionReplace(request, '.rapier-delete-reserve.bin', expected, bytes);
  }
  if (operation === 'deleteRelease') return deletionRelease(directory, request.expected);
  if (operation === 'deleteObserve') {
    deletionNote(name); const digest = await deletionHash(await deletionRead(directory, name));
    return digest === null ? null : {digest, identity: null};
  }
  if (operation === 'deleteDetach') {
    deletionNote(name); deletionHeld(request.held); deletionDigest(request.digest);
    if (request.identity !== null) throw new TypeError('This notes store has no native file identity.');
    if (await deletionRead(directory, request.held) !== null) throw fail('collision', 'The held deletion body already exists.');
    let handle;
    try { const at = await locate(directory, name); handle = await at.dir.getFileHandle(at.name); } catch (error) { if (missing(error)) return 'missing'; throw error; }
    if (await deletionHash(await handle.getFile()) !== request.digest) return 'changed';
    if (typeof handle.move !== 'function') throw atomic();
    if (await deletionRead(directory, request.held) !== null) throw fail('collision', 'The held deletion body already exists.');
    await handle.move(directory, request.held);
    if (await deletionRead(directory, name) !== null || await deletionHash(await deletionRead(directory, request.held)) !== request.digest)
      throw fail('verify', 'The held deletion body could not be verified.');
    return 'detached';
  }
  if (operation === 'deleteRemove') {
    if (!isDeleteOwnedName(name)) throw fail('name', 'This is not an owned deletion path.');
    deletionDigest(request.digest);
    const file = await deletionRead(directory, name);
    if (file === null) return true;
    if (await deletionHash(file) !== request.digest) return false;
    const at = await locate(directory, name); await at.dir.removeEntry(at.name);
    if (await deletionRead(directory, name) !== null) throw fail('verify', 'The owned deletion file was not removed.');
    return true;
  }
  if (operation === 'deleteCheckpoint') {
    const bytes = deletionBytes(request.bytes); deletionDigest(request.baseDigest);
    const file = await deletionRead(directory, 'notes.json');
    if (file === null || await deletionHash(file) !== request.baseDigest) return false;
    return deletionReplace(request, 'notes.json', new Uint8Array(await file.arrayBuffer()), bytes);
  }
  throw new Error('Unknown deletion custody operation');
}

export function createOPFSWorker({postMessage, root = () => navigator.storage.getDirectory()}) {
  const jobs = new Map(); let lastId = 0;
  return async request => {
    const id = request?.id, operation = request?.operation;
    if (!Number.isSafeInteger(id) || id < 1) return;
    const current = jobs.get(id);
    if (operation === 'cancel') { current?.controller.abort(); current?.progress?.reject(Object.assign(new Error('File copy canceled. No unfinished file was kept.'), {name: 'AbortError', code: 'cancelled'})); return; }
    if (operation === 'progress') {
      if (current?.progress) { const pending = current.progress; current.progress = null; request.error ? pending.reject(Object.assign(new Error(request.error.message), request.error)) : pending.resolve(); }
      return;
    }
    if (id <= lastId) return; lastId = id;
    const job = {controller: new AbortController(), progress: null, token: request.token}; jobs.set(id, job);
    const progress = async value => {
      checkByteAbort(job.controller.signal);
      if (request.progress) await new Promise((resolve, reject) => { job.progress = {resolve, reject}; postMessage({id, progress: value}); });
      checkByteAbort(job.controller.signal);
    };
    try {
      let directory = await root();
      for (const part of request.path) directory = await directory.getDirectoryHandle(part, {create: true});
      request = {...request, directory};
      let value;
      if (operation === 'statAll') value = await directoryStamps(request.directory, request.prefix, request.names);
      else if (operation === 'prepare') value = await prepare(request.directory, request.token);
      else if (operation === 'write') value = await write(request.directory, request.name, request.bytes, request.token);
      else if (operation === 'writeBlob') value = await writeBlob(request, job.controller.signal, progress);
      else if (operation === 'begin' || operation === 'append') value = await recording(request);
      else if (operation.startsWith('delete')) value = await deletion(request);
      else throw new Error('Unknown notes file operation');
      postMessage({id, value});
      if (operation === 'prepare') sweep(request.directory, jobs);
    } catch (error) { postMessage({id, error: failure(error)}); }
    finally { jobs.delete(id); }
  };
}
export function installOPFSWorker(scope = globalThis) {
  if (typeof scope.document !== 'undefined') throw new Error('Notes sync storage needs a dedicated worker');
  const receive = createOPFSWorker({postMessage: message => scope.postMessage(message)});
  scope.onmessage = ({data}) => receive(data).catch(error => scope.setTimeout(() => { throw error; }, 0));
}

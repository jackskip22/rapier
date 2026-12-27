// SPDX-License-Identifier: AGPL-3.0-only
import {exactBytes, sameBytes as same, BYTE_CHUNK_BYTES, sha256State, sha256Yielding, blobByteChunks, digestByteChunks, checkByteAbort, byteCopyError} from './integrity.mjs';
import {isRecordingPartial, recordingStem, recordingStorageError} from './recording-files.mjs';
import {FOLDERS, parts, listedAs} from './opfs-paths.mjs';
import {notesHostWords} from './host-words.mjs';
import {isNoteFile} from './model.mjs';
import {DELETE_FRAME_BYTES, DELETE_HEADER_BYTES, deleteFrameName, isDeletePrivateName, isDeleteOwnedName} from './delete-intent.mjs';

const fail = (code, message) => Object.assign(new Error(message), {code});

const PROBE = '\u0000rapier-idb-probe';
const reserved = key => typeof key !== 'string' || key.startsWith('\u0000');
const listed = (name, prefix) => reserved(name) ? null : listedAs(name, prefix), within = (name, prefix) => listed(name, prefix) !== null;

const LIBRARIES = new Map();

function libraryFor(key) {
	let entry = LIBRARIES.get(key);
	if (!entry) { entry = {memory: new Map(), opening: null, ready: null, db: null, durable: null, said: false, fault: null, intakes: new Set(), probeQuota: false, pressureOpened: false, unavailable: null}; LIBRARIES.set(key, entry); }
	return entry;
}

function openDatabase(factory, database, table) {
	return new Promise((resolve, reject) => {
		let req;
		try { req = factory.open(database, 1); } catch (error) { reject(error); return; }
		req.onupgradeneeded = () => { const db = req.result; if (!db.objectStoreNames.contains(table)) db.createObjectStore(table); };
		req.onsuccess = () => resolve(req.result);
		req.onerror = () => reject(req.error || fail('idb', 'the notes database could not be opened'));
		req.onblocked = () => reject(fail('idb', 'the notes database is held open by another tab'));
	});
}

function run(db, table, mode, act) {
	return new Promise((resolve, reject) => {
		let tx;
		try { tx = db.transaction(table, mode, mode === 'readwrite' ? {durability: 'strict'} : undefined); } catch (error) { reject(error); return; }
		let out, failed = null;
		try { out = act(tx.objectStore(table)); } catch (error) { failed = error; try { tx.abort(); } catch (_) {} }
		tx.onabort = () => reject(failed || tx.error || fail('idb', 'the notes database aborted'));
		tx.onerror = () => reject(failed || tx.error || fail('idb', 'the notes database refused'));
		tx.oncomplete = () => { if (failed) reject(failed); else resolve(out && typeof out === 'object' && 'result' in out ? out.result : out); };
	});
}

function readAll(db, table, prefix) {
	return new Promise((resolve, reject) => {
		let tx;
		try { tx = db.transaction(table, 'readonly'); } catch (error) { reject(error); return; }
		const os = tx.objectStore(table), keys = os.getAllKeys(); let names = [], values = [];
		keys.onsuccess = () => {
			names = (keys.result || []).filter(name => within(name, prefix)); values = new Array(names.length);
			names.forEach((name, i) => { const r = os.get(name); r.onsuccess = () => { values[i] = r.result; }; });
		};
		tx.onabort = () => reject(tx.error);
		tx.onerror = () => reject(tx.error);
		tx.oncomplete = () => resolve([names, values]);
	});
}

const readKeys = (db, table) => run(db, table, 'readonly', os => os.getAllKeys()).then(keys => keys || []);

const recordBytes = value => value instanceof Uint8Array ? value : null;
const deleteKey = name => isDeletePrivateName(name) ? '\u0000rapier-delete:' + name : name;
const deleteBytes = (value, size) => {
	if (!(value instanceof Uint8Array) || size !== undefined && value.length !== size) throw new TypeError('Deletion custody needs exact bytes.');
	return value.slice();
};
const deleteDigest = value => { if (typeof value !== 'string' || !/^[0-9a-f]{64}$/.test(value)) throw new TypeError('Deletion custody needs an exact digest.'); return value; };
const deleteNote = name => {
	parts(name); if (!isNoteFile(name) || /[\u0000-\u001f\u007f]/.test(name)) throw fail('name', 'This is not a note filename.');
};
function deleteRecordDigest(value) {
	if (value === undefined) return null;
	const record = chunkRecord(value); if (record) return record.digest;
	const bytes = recordBytes(value); if (!bytes) throw fail('corrupt', 'The deletion target is not a saved file. Its value was kept.');
	const hash = sha256State(); hash.update(bytes); return hash.finish();
}
function sameDeleteRecord(a, b) {
	if (Object.is(a, b)) return true;
	if (a instanceof Uint8Array || b instanceof Uint8Array) return a instanceof Uint8Array && b instanceof Uint8Array && same(a, b);
	if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return false;
	if (Object.getPrototypeOf(a) !== Object.prototype && !Array.isArray(a)) return false;
	const keys = Object.keys(a);
	return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && sameDeleteRecord(a[key], b[key]));
}

const recordingKey = (name, n) => '\u0000rapier-recording:' + name + ':' + n;
const recordingHeader = value => {
	if (value?.kind !== 'rapier-recording-chunks') return null;
	if (value.version !== 1 || !Number.isSafeInteger(value.count) || value.count < 0 ||
		!Number.isSafeInteger(value.size) || value.size < value.count || (!value.count && value.size))
		throw fail('recording-corrupt', 'The unfinished recording could not be read; nothing was lost.');
	return value;
};
function recordingTransaction(db, table, mode, act) {
	return new Promise((resolve, reject) => {
		let tx, result, failed;
		try { tx = db.transaction(table, mode, mode === 'readwrite' ? {durability: 'strict'} : undefined); }
		catch (error) { reject(error); return; }
		const stop = error => { failed = error; try { tx.abort(); } catch (_) { reject(error); } };
		const take = (request, done) => { request.onsuccess = () => { try { done(request.result); } catch (error) { stop(error); } }; };
		tx.onabort = () => reject(failed || tx.error || fail('idb', 'The recording transaction was aborted.'));
		tx.onerror = () => reject(failed || tx.error || fail('idb', 'The recording transaction failed.'));
		tx.oncomplete = () => failed ? reject(failed) : resolve(result);
		try { act(tx.objectStore(table), take, value => { result = value; }); } catch (error) { stop(error); }
	});
}
function readRecording(db, table, name) {
	return recordingTransaction(db, table, 'readonly', (os, take, done) => take(os.get(name), value => {
		const header = recordingHeader(value);
		if (!header) { done(recordBytes(value)); return; }
		const chunks = new Array(header.count); let left = header.count;
		const join = () => {
			if (chunks.reduce((n, part) => n + part.length, 0) !== header.size) throw fail('recording-corrupt', 'The unfinished recording is incomplete; nothing was lost.');
			const bytes = new Uint8Array(header.size); let offset = 0;
			for (const part of chunks) { bytes.set(part, offset); offset += part.length; }
			done(bytes);
		};
		if (!left) { join(); return; }
		for (let n = 0; n < header.count; n++) take(os.get(recordingKey(name, n)), part => {
			const bytes = recordBytes(part);
			if (!bytes?.length) throw fail('recording-corrupt', 'A recording chunk is missing. Its other chunks were kept.');
			chunks[n] = bytes; if (!--left) join();
		});
	}));
}

const chunkKey = (id, n) => '\u0000rapier-file:' + id + ':' + n;
function chunkRecord(value) {
	if (!value || value.type !== 'chunks') return null;
	if (typeof value.id !== 'string' || !/^[A-Za-z0-9-]{1,80}$/.test(value.id) ||
		!Number.isSafeInteger(value.size) || value.size < 0 || value.chunkBytes !== BYTE_CHUNK_BYTES ||
		value.count !== Math.ceil(value.size / BYTE_CHUNK_BYTES) || !/^[0-9a-f]{64}$/.test(value.digest))
		throw fail('corrupt', 'A saved file could not be read; nothing was lost.');
	return value;
}

function intakeRecord(value, id) {
	if (!value || value.type !== 'intake' || value.version !== 1 || value.id !== id ||
		!Number.isSafeInteger(value.size) || value.size < 0 || value.chunkBytes !== BYTE_CHUNK_BYTES ||
		value.count !== Math.ceil(value.size / BYTE_CHUNK_BYTES) || !Number.isSafeInteger(value.written) ||
		value.written < 0 || value.written > value.count || !['writing', 'verifying'].includes(value.phase))
		throw fail('corrupt', 'An unfinished file has no valid ownership record. Its bytes were kept.');
	parts(value.name); return value;
}
function nextIntake(db, table, after = '') {
	return recordingTransaction(db, table, 'readonly', (os, take, done) => {
		const prefix = '\u0000rapier-file:', upper = prefix + '\uffff';
		const range = globalThis.IDBKeyRange?.bound(prefix, upper);
		take(os.openKeyCursor(range), cursor => {
			if (!cursor) {done(null); return;}
			const key = cursor.key;
			if (typeof key === 'string' && key > upper) {done(null); return;}
			if (typeof key === 'string' && key <= after) {cursor.continue(after + '\u0000'); return;}
			const match = typeof key === 'string' && /^\u0000rapier-file:([A-Za-z0-9-]{1,80}):pending$/.exec(key);
			if (match) take(os.get(key), value => done({key, record: intakeRecord(value, match[1])}));
			else {
				const part = typeof key === 'string' && /^\u0000rapier-file:([A-Za-z0-9-]{1,80}):/.exec(key);
				const marker = part && chunkKey(part[1], 'pending');
				if (marker && key < marker) cursor.continue(marker); else cursor.continue();
			}
		});
	});
}
function hasKeptWork(db, table) {
	return recordingTransaction(db, table, 'readonly', (os, take, done) => take(os.openKeyCursor(), cursor => {
		if (!cursor) done(false);
		else if (cursor.key !== PROBE) done(true);
		else cursor.continue();
	}));
}
async function probeDatabase(db, table) {
	const probe = new Uint8Array([82, 97, 112, 105, 101, 114]);
	await run(db, table, 'readwrite', os => os.put(probe, PROBE));
	const back = await run(db, table, 'readonly', os => os.get(PROBE));
	if (!same(recordBytes(back), probe)) throw fail('idb', 'the notes database did not keep the bytes written to it');
	await run(db, table, 'readwrite', os => os.delete(PROBE));
}

export function createIndexedDbByteStore({database = 'rapier-notes-preview', table = 'bytes', factory = undefined,
	beforeStep = async () => {}, afterStep = async () => {}, onFault = () => {}, token = () => crypto.randomUUID(), locks = globalThis.navigator?.locks} = {}) {
	const entry = libraryFor(database + '\u0000' + table);
	const say = (message, error) => {
		if (entry.said) return;
		entry.said = true;
		try { onFault(Object.assign(new Error(message, {cause: error}), {code: 'preview'})); } catch (_) {}
	};
	const unadmit = (message, error) => {
		if (!entry.fault) {
			entry.fault = Object.assign(new Error(message, {cause: error}), {code: 'storage'});
			try { onFault(entry.fault); } catch (_) {}
		}
		return entry;
	};
	const incapable = error => ['SecurityError', 'NotSupportedError'].includes(error?.name) || error?.code === 'no-idb';

	const open = () => entry.opening ||= (async () => {
		let idb = null;
		try { idb = factory === undefined ? (typeof indexedDB === 'undefined' ? null : indexedDB) : factory; }
		catch (error) {
			if (!incapable(error)) return unadmit(notesHostWords().device + '\'s own storage for notes could not be opened this time, so nothing new can be written until it can', error);
			entry.db = null; entry.durable = false; entry.unavailable = error;
			say('the notes could not be kept in ' + notesHostWords().device + '\'s own storage, so they live in this page until it closes', error);
			return entry;
		}
		if (!idb) {
			entry.db = null; entry.durable = false; entry.unavailable = fail('no-idb', 'no indexedDB on this page');
			say('this page has no ' + notesHostWords().kind + ' storage for notes, so they live in this page until it closes', entry.unavailable);
			return entry;
		}
		let db = null;
		try {
			db = await openDatabase(idb, database, table);
			if (!db.objectStoreNames.contains(table)) throw fail('idb', 'the notes database has no place to keep the notes');
		} catch (error) {
			try { db?.close?.(); } catch (_) {}
			entry.db = null;
			if (!incapable(error)) return unadmit(notesHostWords().device + '\'s own storage for notes could not be opened this time, so nothing new can be written until it can', error);
			entry.durable = false; entry.unavailable = error;
			say('the notes could not be kept in ' + notesHostWords().device + '\'s own storage, so they live in this page until it closes', error);
			return entry;
		}
		entry.db = db; return entry;
	})();
	const ready = () => entry.ready ||= (async () => {
		await open();
		if (!entry.db || entry.fault) return entry;
		const db = entry.db;
		try {
			await probeDatabase(db, table);
		} catch (error) {
			let held = null;
			try { held = await hasKeptWork(db, table); } catch (why) { entry.db = db; return unadmit(notesHostWords().device + '\'s own storage for notes refused a write and could not be read either, so nothing new can be written until it can', why); }
			if (held || entry.pressureOpened) { entry.db = db; entry.probeQuota = error?.name === 'QuotaExceededError'; return unadmit(notesHostWords().device + '\'s own storage for notes refused a write while it still holds your notes, so nothing new can be written until it can', error); }
			try { db.close(); } catch (_) {}
			entry.db = null; entry.durable = false;
			say('the notes could not be kept in ' + notesHostWords().device + '\'s own storage, so they live in this page until it closes', error);
			return entry;
		}
		entry.db = db; entry.durable = true;
		return entry;
	})();
	const readable = async () => {
		await open();
		if (!entry.db && entry.fault) throw Object.assign(new Error(entry.fault.message, {cause: entry.fault.cause}), {code: 'storage'});
	};

	const getRecord = async name => {
		parts(name); await beforeStep('read', name); await readable();
		if (!entry.db) return entry.memory.get(name);
		return isRecordingPartial(name) ? readRecording(entry.db, table, name) : run(entry.db, table, 'readonly', os => os.get(deleteKey(name)));
	};
	async function* storedChunks(record, {signal, chunkBytes = BYTE_CHUNK_BYTES} = {}) {
		if (!Number.isSafeInteger(chunkBytes) || chunkBytes < 1 || chunkBytes > BYTE_CHUNK_BYTES) throw fail('size', 'A file read needs a chunk size between 1 byte and 1 MiB.');
		for (let n = 0; n < record.count; n++) {
			checkByteAbort(signal);
			const bytes = recordBytes(await run(entry.db, table, 'readonly', os => os.get(chunkKey(record.id, n))));
			if (!bytes || bytes.length !== Math.min(BYTE_CHUNK_BYTES, record.size - n * BYTE_CHUNK_BYTES))
				throw fail('verify', 'A saved file chunk is missing or incomplete. Keep the original file or restore a backup.');
			for (let at = 0; at < bytes.length; at += chunkBytes) { checkByteAbort(signal); yield bytes.subarray(at, Math.min(bytes.length, at + chunkBytes)); }
		}
	}
	async function* readChunks(name, {signal, chunkBytes = BYTE_CHUNK_BYTES, onOpen, digest = false} = {}) {
		const value = await getRecord(name); checkByteAbort(signal);
		const record = chunkRecord(value);
		if (record) {
			onOpen?.({size: record.size, modified: null, sha256: record.digest}); const hash = sha256State();
			for await (const bytes of storedChunks(record, {signal, chunkBytes})) { hash.update(bytes); yield bytes; }
			if (hash.finish() !== record.digest) throw fail('verify', 'The saved file no longer matches its verified bytes. Restore it from a backup.');
		} else {
			const bytes = entry.db ? recordBytes(value) : value == null ? null : exactBytes(value);
			onOpen?.(bytes == null ? null : {size: bytes.length, modified: null, ...(digest ? {sha256: await sha256Yielding(bytes, {signal})} : {})});
			checkByteAbort(signal);
			if (bytes != null) {
				if (!Number.isSafeInteger(chunkBytes) || chunkBytes < 1 || chunkBytes > BYTE_CHUNK_BYTES) throw new RangeError('File chunks must be between 1 byte and 1 MiB.');
				for (let at = 0; at < bytes.length; at += chunkBytes) {
					checkByteAbort(signal);
					yield bytes.slice(at, Math.min(bytes.length, at + chunkBytes));
					checkByteAbort(signal);
				}
			}
		}
	}
	const read = async name => {
		let out = null, at = 0;
		for await (const bytes of readChunks(name, {onOpen: info => { if (info) out = new Uint8Array(info.size); }})) { out.set(bytes, at); at += bytes.length; }
		return out;
	};

	const list = async (prefix = '') => {
		if (!FOLDERS.has(prefix)) throw fail('name', 'This folder is not part of Notes.');
		await readable();
		const names = entry.db ? await readKeys(entry.db, table) : [...entry.memory.keys()];
		return names.filter(n => typeof n === 'string' && within(n, prefix)).map(n => listed(n, prefix));
	};
	const stat = async (name, {digest = false} = {}) => {
		parts(name); await readable();
		if (!entry.db) { const value = entry.memory.get(name); return value == null ? null : {size: value.length, modified: null, ...(digest ? {sha256: await sha256Yielding(value)} : {})}; }
		const value = digest ? await getRecord(name) : await run(entry.db, table, 'readonly', os => os.get(name)), header = !digest && isRecordingPartial(name) ? recordingHeader(value) : null;
		const record = header ? null : chunkRecord(value), bytes = recordBytes(value);
		return header ? {size: header.size, modified: null} : record ? {size: record.size, modified: null, sha256: record.digest} : bytes == null ? null : {size: bytes.length, modified: null, ...(digest ? {sha256: await sha256Yielding(bytes)} : {})};
	};
	const statMany = async names => {
		if (!Array.isArray(names)) throw new TypeError('A size read needs explicit file names.');
		const wanted = [...new Set(names)]; wanted.forEach(parts); await readable();
		if (!entry.db) return new Map(wanted.filter(name => entry.memory.has(name)).map(name => [name, {size: entry.memory.get(name).length, modified: null}]));
		return recordingTransaction(entry.db, table, 'readonly', (os, take, done) => {
			const out = new Map(); let at = 0;
			const next = () => {
				if (at === wanted.length) { done(out); return; }
				const name = wanted[at++];
				take(os.get(name), value => {
					const header = isRecordingPartial(name) ? recordingHeader(value) : null;
					const record = header || chunkRecord(value), bytes = recordBytes(value);
					if (record || bytes) out.set(name, {size: record ? record.size : bytes.length, modified: null});
					next();
				});
			}; next();
		});
	};
	const statAll = async (prefix = '') => {
		if (!FOLDERS.has(prefix)) throw fail('name', 'This folder is not part of Notes.');
		await readable();
		const out = new Map();
		const pairs = entry.db ? await readAll(entry.db, table, prefix) : [[...entry.memory.keys()], [...entry.memory.values()]];
		const [names, values] = pairs;
		for (let i = 0; i < names.length; i++) {
			const name = names[i];
			if (typeof name !== 'string' || !within(name, prefix)) continue;
			const header = entry.db && isRecordingPartial(name) ? recordingHeader(values[i]) : null;
			if (header) { out.set(name, {size: header.size, modified: null}); continue; }
			const record = entry.db ? chunkRecord(values[i]) : null, value = entry.db ? recordBytes(values[i]) : values[i];
			if (value == null && !record) continue;
			out.set(listed(name, prefix), {size: record ? record.size : value.length, modified: null});
		}
		return out;
	};
	const admitted = () => { if (entry.fault) throw fail('read-only', entry.fault.message); };
	const replaceRecord = (name, value, drop = false) => new Promise((resolve, reject) => {
		const tx = entry.db.transaction(table, 'readwrite', {durability: 'strict'}), os = tx.objectStore(table), get = os.get(name); let failed;
		get.onsuccess = () => {
			try {
				const old = chunkRecord(get.result);
				if (old) for (let n = 0; n < old.count; n++) os.delete(chunkKey(old.id, n));
				if (drop) os.delete(name); else os.put(value, name);
			} catch (error) { failed = error; tx.abort(); }
		};
		tx.oncomplete = () => resolve();
		tx.onabort = () => reject(failed || tx.error || fail('idb', 'The file transaction was aborted.'));
		tx.onerror = () => reject(failed || tx.error || fail('idb', 'The file transaction failed.'));
	});
	const withIntake = async (id, operation, required = false) => {
		const busy = () => { if (required) throw fail('collision', 'This file intake is already live. Keep the original and retry.'); return false; };
		if (entry.intakes.has(id)) return busy();
		const own = async () => {
			if (entry.intakes.has(id)) return busy();
			entry.intakes.add(id);
			try { return await operation(); } finally { entry.intakes.delete(id); }
		};
		return locks?.request ? locks.request('rapier-notes-intake:' + JSON.stringify([database, table, id]),
			{mode: 'exclusive', ifAvailable: true}, lock => lock ? own() : busy()) : own();
	};
	const discardIntake = async intake => {
		const {id, name, written} = intake, key = chunkKey(id, 'pending');
		const reachable = await run(entry.db, table, 'readonly', os => os.get(name));
		if (chunkRecord(reachable)?.id === id) {
			await run(entry.db, table, 'readwrite', os => os.delete(key)); return;
		}
		for (let at = 0; at < written; at += 32) {
			await recordingTransaction(entry.db, table, 'readwrite', (os, take) => take(os.get(key), value => {
				const current = intakeRecord(value, id);
				if (current.name !== name || current.written !== written || current.size !== intake.size)
					throw fail('changed', 'The unfinished file changed during cleanup. Its remaining chunks were kept.');
				for (let n = at; n < Math.min(written, at + 32); n++) os.delete(chunkKey(id, n));
			}));
			await afterStep('intake-delete', name, {id, done: Math.min(written, at + 32), total: written});
		}
		await run(entry.db, table, 'readwrite', os => os.delete(key));
	};
	const recoverIntakes = async () => {
		await ready(); if (!entry.db || entry.fault && !entry.probeQuota) return;
		let after = '', next;
		while ((next = await nextIntake(entry.db, table, after))) {
			after = next.key;
			await withIntake(next.record.id, async () => {
				const marker = await run(entry.db, table, 'readonly', os => os.get(next.key));
				if (marker != null) await discardIntake(intakeRecord(marker, next.record.id));
			});
		}
		if (entry.probeQuota) {
			await probeDatabase(entry.db, table);
			entry.probeQuota = false; entry.fault = null; entry.durable = true;
		}
	};
	const writeBlob = async (name, blob, {signal, onProgress} = {}) => {
		parts(name); await ready(); admitted();
		if (!entry.db) throw fail('memory', 'This tab has only temporary storage. Keep the original file and open Notes with persistent storage.');
		if (!(blob instanceof Blob)) throw new TypeError('A file copy needs an original Blob.');
		checkByteAbort(signal); await beforeStep('write', name, blob);
		if (await stat(name) !== null) throw fail('collision', 'Another file already uses ' + name + '. It was kept; retry adding the original.');
		const id = String(token()), record = {type: 'chunks', id, size: blob.size, count: Math.ceil(blob.size / BYTE_CHUNK_BYTES), chunkBytes: BYTE_CHUNK_BYTES, digest: '0'.repeat(64)};
		chunkRecord(record);
		return withIntake(id, async () => {
			let staged = false;
			const intake = {version: 1, type: 'intake', id, name, size: record.size, count: record.count,
				chunkBytes: BYTE_CHUNK_BYTES, written: 0, phase: record.count ? 'writing' : 'verifying'};
			try {
				await run(entry.db, table, 'readwrite', os => os.add(intake, chunkKey(id, 'pending'))); staged = true;
				await afterStep('intake-reserve', name, intake);
				const hash = sha256State(); let done = 0;
				onProgress?.({phase: 'writing', done, total: blob.size});
				for await (const bytes of blobByteChunks(blob, {signal})) {
					hash.update(bytes);
					const next = {...intake, written: intake.written + 1};
					if (next.written === next.count) next.phase = 'verifying';
					await run(entry.db, table, 'readwrite', os => {
						os.add(bytes, chunkKey(id, intake.written)); return os.put(next, chunkKey(id, 'pending'));
					});
					Object.assign(intake, next); done += bytes.length;
					await afterStep('intake-chunk', name, intake);
					onProgress?.({phase: 'writing', done, total: blob.size});
				}
				record.digest = hash.finish(); onProgress?.({phase: 'verifying', done: 0, total: blob.size});
				const back = await digestByteChunks(storedChunks(record, {signal}), {size: blob.size, signal,
					onProgress: done => onProgress?.({phase: 'verifying', done, total: blob.size})});
				if (back !== record.digest) throw fail('verify', 'The file copy did not match the original. No link was added. Keep the original file.');
				checkByteAbort(signal); await afterStep('intake-verified', name, intake);
				await run(entry.db, table, 'readwrite', os => {
					checkByteAbort(signal); const added = os.add(record, name); os.delete(chunkKey(id, 'pending')); return added;
				});
				staged = false; await afterStep('intake-published', name, record);
				return {size: record.size, digest: record.digest};
			} catch (error) {
				if (error?.name === 'ConstraintError') throw fail('collision', 'Another file arrived under ' + name + '. It was kept; retry adding the original.');
				throw byteCopyError(error);
			} finally {
				if (staged) try { await discardIntake(intake); }
				catch (error) { throw Object.assign(fail('cleanup', 'The unfinished file chunks could not be removed. Their ownership record was kept for the next owned open.'), {cause: error}); }
			}
		}, true);
	};

	const write = async (name, value) => {
		parts(name); admitted();
		const bytes = exactBytes(value);
		await beforeStep('write', name, bytes);
		await ready(); admitted();
		if (entry.db && recordingStem(name)) await recordingTransaction(entry.db, table, 'readwrite', os => os.put(bytes, name));
		else if (entry.db) await replaceRecord(name, bytes);
		else entry.memory.set(name, bytes);
		await afterStep('write', name, bytes);
	};
	const compareWrite = async (expected, writes, {signal, guard = () => {}} = {}) => {
		if (!(expected instanceof Map) || !expected.size || !(writes instanceof Map)) throw new TypeError('A conditional write needs exact named byte receipts.');
		const before = new Map(), next = new Map();
		for (const [name, bytes] of expected) { parts(name); before.set(name, bytes === null ? null : exactBytes(bytes)); }
		for (const [name, bytes] of writes) {
			parts(name); if (!before.has(name)) throw fail('plan', 'A conditional write must guard every destination.');
			next.set(name, exactBytes(bytes));
		}
		const active = () => { checkByteAbort(signal); guard(); };
		active(); admitted();
		for (const name of before.keys()) await beforeStep('read', name);
		for (const [name, bytes] of next) await beforeStep('write', name, bytes);
		await ready(); admitted(); active();
		const matches = (value, bytes) => bytes === null ? value === undefined : value instanceof Uint8Array && same(value, bytes);
		let committed;
		if (entry.db) committed = await recordingTransaction(entry.db, table, 'readwrite', (os, take, done) => {
			let left = before.size, matched = true;
			for (const [name, bytes] of before) take(os.get(name), value => {
				active(); matched = matches(value, bytes) && matched;
				if (--left) return;
				if (matched) { active(); for (const [name, bytes] of next) os.put(bytes, name); }
				done(matched);
			});
		});
		else {
			committed = [...before].every(([name, bytes]) => matches(entry.memory.get(name), bytes));
			if (committed) { active(); for (const [name, bytes] of next) entry.memory.set(name, bytes); }
		}
		if (committed) for (const [name, bytes] of next) await afterStep('write', name, bytes);
		return committed;
	};
	const remove = async name => {
		parts(name); admitted();
		await beforeStep('remove', name);
		await ready(); admitted();
		if (entry.db && isRecordingPartial(name)) await recordingTransaction(entry.db, table, 'readwrite', (os, take) => take(os.get(name), value => {
			const header = recordingHeader(value);
			if (header) for (let n = 0; n < header.count; n++) os.delete(recordingKey(name, n));
			os.delete(name);
		}));
		else if (entry.db && recordingStem(name)) await recordingTransaction(entry.db, table, 'readwrite', os => os.delete(name));
		else if (entry.db) await replaceRecord(name, null, true);
		else entry.memory.delete(name);
		await afterStep('remove', name);
	};
	const removeMatching = async (name, digest) => {
		parts(name); await ready(); admitted();
		return recordingTransaction(entry.db, table, 'readwrite', (os, take, done) => take(os.get(name), value => {
			if (deleteRecordDigest(value) !== deleteDigest(digest)) { done(false); return; }
			const record = chunkRecord(value);
			if (record) for (let n = 0; n < record.count; n++) os.delete(chunkKey(record.id, n));
			os.delete(name); done(true);
		}));
	};
	const prepare = async () => { await ready(); admitted(); return true; };

	const pressureDb = async () => {
		await open();
		if (entry.fault && !entry.probeQuota) throw entry.fault.cause || entry.fault;
		if (!entry.db) throw entry.unavailable || fail('storage', 'Persistent deletion custody is unavailable.');
		entry.pressureOpened = true; return entry.db;
	};
	const pressureRead = async name => {
		if (!isDeletePrivateName(name)) throw fail('name', 'This is not a deletion custody file.');
		await pressureDb();
		const value = await run(entry.db, table, 'readonly', os => os.get(deleteKey(name)));
		const record = chunkRecord(value);
		if (!record) {
			if (value === undefined) return null;
			if (!recordBytes(value)) throw fail('corrupt', 'The deletion custody file is not bytes. Its value was kept.');
			return value;
		}
		const bytes = new Uint8Array(record.size); let at = 0;
		for await (const part of storedChunks(record)) { bytes.set(part, at); at += part.length; }
		if (deleteRecordDigest(bytes) !== record.digest) throw fail('verify', 'The held deletion body does not match its saved digest.');
		return bytes;
	};
	const pressureMatches = (value, expected) => expected === null ? value === undefined : value instanceof Uint8Array && same(value, expected);
	const reserveName = '.rapier-delete-reserve.bin', reserveKey = deleteKey(reserveName);
	const pressureReplace = async (name, expected, bytes, release = null) => {
		await pressureDb(); const key = deleteKey(name);
		const committed = await recordingTransaction(entry.db, table, 'readwrite', (os, take, done) => take(os.get(key), value => {
			if (!pressureMatches(value, expected)) { done(false); return; }
			const commit = () => { if (release !== null) os.delete(reserveKey); os.put(bytes, key); done(true); };
			if (release === null) commit();
			else take(os.get(reserveKey), reserve => { if (pressureMatches(reserve, release)) commit(); else done(false); });
		}));
		if (committed) await recordingTransaction(entry.db, table, 'readonly', (os, take) => {
			take(os.get(key), value => { if (!pressureMatches(value, bytes)) throw fail('verify', 'The deletion custody write could not be verified.'); });
			if (release !== null) take(os.get(reserveKey), value => { if (value !== undefined) throw fail('verify', 'The deletion reserve was not released.'); });
		});
		return committed;
	};
	const pressure = {
		async list() {
			await pressureDb(); const prefix = '\u0000rapier-delete:';
			return (await readKeys(entry.db, table)).filter(key => typeof key === 'string' && key.startsWith(prefix)).map(key => {
				const name = key.slice(prefix.length);
				if (!isDeletePrivateName(name)) throw fail('corrupt', 'An unknown deletion custody key was kept. Backup needs attention.');
				return name;
			});
		},
		async clear(name) {
			if (!isDeletePrivateName(name)) throw fail('name', 'This is not a deletion custody file.');
			await pressureDb();
			await run(entry.db, table, 'readwrite', os => os.delete(deleteKey(name)));
			return true;
		},
		read: pressureRead,
		async writeFrame(slot, expected, value, {releaseReserve = null} = {}) {
			const name = deleteFrameName(slot), bytes = deleteBytes(value, DELETE_FRAME_BYTES);
			expected = expected === null ? null : deleteBytes(expected, DELETE_FRAME_BYTES);
			const release = releaseReserve === null ? null : deleteBytes(releaseReserve);
			if (expected && !same(expected.subarray(0, DELETE_HEADER_BYTES), bytes.subarray(0, DELETE_HEADER_BYTES)))
				throw fail('ownership', 'A deletion frame cannot replace its ownership header.');
			return pressureReplace(name, expected, bytes, release);
		},
		async reserve(expected, value) {
			const bytes = deleteBytes(value); expected = expected === null ? null : deleteBytes(expected);
			await ready(); admitted();
			return pressureReplace(reserveName, expected, bytes);
		},
		async releaseReserve(value) {
			const expected = deleteBytes(value); await pressureDb();
			const committed = await recordingTransaction(entry.db, table, 'readwrite', (os, take, done) => take(os.get(reserveKey), value => {
				if (value === undefined) { done(true); return; }
				if (!pressureMatches(value, expected)) { done(false); return; }
				os.delete(reserveKey); done(true);
			}));
			if (committed && await run(entry.db, table, 'readonly', os => os.get(reserveKey)) !== undefined) throw fail('verify', 'The deletion reserve was not released.');
			return committed;
		},
		async observe(file) {
			deleteNote(file); await pressureDb();
			const digest = deleteRecordDigest(await run(entry.db, table, 'readonly', os => os.get(file)));
			return digest === null ? null : {digest, identity: null};
		},
		async detach(file, {held, digest, identity}) {
			deleteNote(file); deleteDigest(digest);
			if (!isDeletePrivateName(held) || !held.endsWith('.held')) throw fail('name', 'This is not a held deletion body.');
			if (identity !== null) throw new TypeError('This notes store has no native file identity.');
			await pressureDb(); const key = deleteKey(held); let moved;
			const result = await recordingTransaction(entry.db, table, 'readwrite', (os, take, done) => take(os.get(key), existing => {
				if (existing !== undefined) throw fail('collision', 'The held deletion body already exists.');
				take(os.get(file), value => {
					if (value === undefined) { done('missing'); return; }
					if (deleteRecordDigest(value) !== digest) { done('changed'); return; }
					moved = value; os.add(value, key); os.delete(file); done('detached');
				});
			}));
			if (result === 'detached') await recordingTransaction(entry.db, table, 'readonly', (os, take) => {
				take(os.get(key), value => { if (!sameDeleteRecord(value, moved)) throw fail('verify', 'The held deletion body could not be verified.'); });
				take(os.get(file), value => { if (value !== undefined) throw fail('verify', 'The note body was not detached.'); });
			});
			return result;
		},
		async removeOwned(name, digest) {
			if (!isDeleteOwnedName(name)) throw fail('name', 'This is not an owned deletion path.');
			deleteDigest(digest); await pressureDb(); const key = deleteKey(name);
			const result = await recordingTransaction(entry.db, table, 'readwrite', (os, take, done) => take(os.get(key), value => {
				if (value === undefined) { done(true); return; }
				if (deleteRecordDigest(value) !== digest) { done(false); return; }
				const record = chunkRecord(value);
				if (record) for (let n = 0; n < record.count; n++) os.delete(chunkKey(record.id, n));
				os.delete(key); done(true);
			}));
			if (result && await run(entry.db, table, 'readonly', os => os.get(key)) !== undefined) throw fail('verify', 'The owned deletion file was not removed.');
			return result;
		},
		async checkpoint(value, baseDigest) {
			const bytes = deleteBytes(value); deleteDigest(baseDigest); await pressureDb();
			const committed = await recordingTransaction(entry.db, table, 'readwrite', (os, take, done) => take(os.get('notes.json'), value => {
				if (!(value instanceof Uint8Array) || deleteRecordDigest(value) !== baseDigest) { done(false); return; }
				os.put(bytes, 'notes.json'); done(true);
			}));
			if (committed && !same(await run(entry.db, table, 'readonly', os => os.get('notes.json')), bytes)) throw fail('verify', 'The deletion index could not be verified.');
			return committed;
		},
	};

	const recording = {
		async begin(name) {
			if (!isRecordingPartial(name)) throw fail('name', 'This is not an unfinished recording.');
			await ready(); admitted(); if (!entry.db || !entry.durable) throw recordingStorageError();
			await beforeStep('write', name, new Uint8Array());
			await recordingTransaction(entry.db, table, 'readwrite', (os, take) => take(os.get(name), value => {
				if (value !== undefined) throw fail('collision', 'This unfinished recording already exists.');
				os.put({kind: 'rapier-recording-chunks', version: 1, count: 0, size: 0}, name);
			}));
			await afterStep('write', name, new Uint8Array());
		},
		async append(name, offset, value) {
			if (!isRecordingPartial(name)) throw fail('name', 'This is not an unfinished recording.');
			await ready(); admitted(); if (!entry.db || !entry.durable) throw recordingStorageError();
			const bytes = exactBytes(value);
			if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(offset + bytes.length)) throw fail('recording-size', 'The recording byte count is not readable.');
			await beforeStep('write', name, bytes);
			const count = await recordingTransaction(entry.db, table, 'readwrite', (os, take, done) => take(os.get(name), value => {
				const header = recordingHeader(value);
				if (!header || header.size !== offset) throw fail('changed', 'The unfinished recording changed; nothing was lost.');
				if (bytes.length) {
					os.put(bytes, recordingKey(name, header.count));
					os.put({...header, count: header.count + 1, size: offset + bytes.length}, name);
				}
				done(header.count);
			}));
			await recordingTransaction(entry.db, table, 'readonly', (os, take) => {
				take(os.get(name), value => { const h = recordingHeader(value);
					if (!h || h.count !== count + (bytes.length ? 1 : 0) || h.size !== offset + bytes.length) throw fail('verify', 'The recording byte count could not be verified. Its chunks were kept.'); });
				if (bytes.length) take(os.get(recordingKey(name, count)), value => {
					if (!same(recordBytes(value), bytes)) throw fail('verify', 'The last recording chunk could not be verified. Keep the audio captured so far.'); });
			});
			await afterStep('write', name, bytes);
			return offset + bytes.length;
		},
	};

	return {read, readChunks, write, compareWrite, writeBlob, remove, removeMatching, list, stat, statMany, statAll, prepare, recoverIntakes, recording,
		get deletePressure() { return entry.durable === false ? null : pressure; },
		get streamingAttachments() { return !!entry.db && !entry.fault; },
		get writable() { return !entry.fault; },
		get reclaimable() { return !!entry.fault && entry.probeQuota; },
		get ascii() { return false; },
		get reason() { return entry.fault ? entry.fault.message : ''; },
		get durable() { return entry.durable; },
		get kind() { return entry.fault ? 'fault' : entry.db ? 'indexeddb' : entry.durable === false ? 'memory' : 'unasked'; },
	};
}

export async function bringNotesHome(folder, files, {factory = globalThis.indexedDB, database = 'rapier-notes-preview'} = {}) {
	if (!(await factory?.databases?.())?.some(row => row.name === database)) return;
	const kept = createIndexedDbByteStore({database, factory});
	const digestOf = bytes => { const hash = sha256State(); hash.update(bytes); return hash.finish(); };
	const words = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
	const bring = async (name, make) => {
		try {
			const bytes = await kept.read(name);
			if (!bytes) return;
			let at = name;
			if (!same(await files.read(at), bytes)) at = await make(bytes);
			if (same(await files.read(at), bytes)) await kept.removeMatching(name, digestOf(bytes));
		} catch (error) { console.warn('[rapier] notes: kept in the browser database', name, error); }
	};
	for (const path of await kept.list('files')) await bring(path, async bytes => { await folder.createFiles([{path, bytes}]); return path; });
	const names = (await kept.list('')).filter(isNoteFile);
	if (!names.length) return;
	let index = {};
	try { index = JSON.parse(words.decode(await kept.read('notes.json'))).notes || {}; } catch (_) {}
	for (const name of names) await bring(name, async bytes => {
		const {order, canonicalHistory, revision, createdByRequest, ...card} = index[name] || {};
		return (await folder.create(words.decode(bytes), name, card, 'database:' + digestOf(new TextEncoder().encode(name + '\0' + digestOf(bytes))))).file;
	});
}

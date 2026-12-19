// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {createFolder} from '../notes/folder.mjs';
import * as Model from '../notes/model.mjs';
import * as Api from '../notes/sync-api.mjs';

const te = new TextEncoder();
const td = new TextDecoder();

function makeByteStore() {
	const data = new Map([['notes.json', te.encode(Model.serializeIndex(Model.emptyIndex()))]]);
	return {
		data,
		kind: 'opfs',
		ascii: false,
		async prepare() { return true; },
		async read(key) { return data.has(key) ? data.get(key).slice() : null; },
		async write(key, bytes) { data.set(key, bytes instanceof Uint8Array ? bytes.slice() : new Uint8Array(bytes)); },
		async remove(key) { data.delete(key); },
		async list(prefix = '') {
			const out = [];
			for (const key of data.keys()) {
				if (!prefix) {
					if (!key.includes('/')) out.push(key);
				} else if (key.startsWith(prefix + '/')) {
					const rest = key.slice(prefix.length + 1);
					if (rest && !rest.includes('/')) out.push(rest);
				}
			}
			return out.sort();
		},
		async removeThumbnails() {},
	};
}

function makeFakeDirectory(name = 'Rapier Notes', state = {dirs: new Map(), files: new Map(), mtime: 1000}, path = '', permRef = {mode: 'granted'}) {
	const keyOf = child => (path ? path + '/' : '') + child;
	const domError = (errName, msg) => Object.assign(new Error(msg || errName), {name: errName});
	return {
		kind: 'directory',
		name,
		async isSameEntry(other) { return other && other.__state === state && other.__path === path; },
		__state: state,
		__path: path,
		async queryPermission({mode = 'read'} = {}) {
			if (permRef.mode === 'granted') return 'granted';
			if (mode === 'read' && permRef.mode === 'read') return 'granted';
			return permRef.mode;
		},
		async requestPermission() {
			if (permRef.allowRequest !== false) permRef.mode = 'granted';
			return permRef.mode;
		},
		async *entries() {
			const seenDirs = new Set();
			const prefix = path ? path + '/' : '';
			for (const dirPath of [...state.dirs].sort()) {
				if (!dirPath.startsWith(prefix)) continue;
				const rest = dirPath.slice(prefix.length);
				if (!rest || rest.includes('/')) continue;
				seenDirs.add(rest);
				yield [rest, makeFakeDirectory(rest, state, dirPath, permRef)];
			}
			for (const [filePath, entry] of [...state.files.entries()].sort(([a], [b]) => a.localeCompare(b))) {
				if (!filePath.startsWith(prefix)) continue;
				const rest = filePath.slice(prefix.length);
				if (!rest || rest.includes('/') || seenDirs.has(rest)) continue;
				yield [rest, makeFileHandle(rest, filePath, entry)];
			}
		},
		async getDirectoryHandle(child, {create = false} = {}) {
			const full = keyOf(child);
			if (state.files.has(full)) throw domError('TypeMismatchError', 'file exists at directory path');
			if (!state.dirs.has(full)) {
				if (!create) throw domError('NotFoundError', 'directory not found');
				state.dirs.add(full);
			}
			return makeFakeDirectory(child, state, full, permRef);
		},
		async getFileHandle(child, {create = false} = {}) {
			const full = keyOf(child);
			if (state.dirs.has(full)) throw domError('TypeMismatchError', 'directory exists at file path');
			if (!state.files.has(full)) {
				if (!create) throw domError('NotFoundError', 'file not found');
				state.files.set(full, {bytes: new Uint8Array(0), lastModified: ++state.mtime});
			}
			return makeFileHandle(child, full);
		},
		async removeEntry(child) {
			const full = keyOf(child);
			if (!state.files.has(full) && !state.dirs.has(full)) throw domError('NotFoundError', 'entry not found');
			state.files.delete(full);
			state.dirs.delete(full);
		},
	};

	function makeFileHandle(leaf, full) {
		return {
			kind: 'file',
			name: leaf,
			async getFile() {
				const row = state.files.get(full);
				if (!row) throw domError('NotFoundError', 'missing file');
				const snap = state.corruptNextRead === full ? new Uint8Array([...row.bytes, 0x21]) : row.bytes.slice();
				if (state.corruptNextRead === full) state.corruptNextRead = null;
				return {
					name: leaf,
					size: snap.byteLength,
					lastModified: row.lastModified,
					async arrayBuffer() { return snap.buffer.slice(snap.byteOffset, snap.byteOffset + snap.byteLength); },
					slice(start = 0, end = snap.byteLength) {
						const part = snap.subarray(start, end);
						return {async arrayBuffer() { return part.buffer.slice(part.byteOffset, part.byteOffset + part.byteLength); }};
					},
				};
			},
			async createWritable({keepExistingData = false} = {}) {
				if (state.beforeWrite && state.beforeWrite(full)) state.beforeWrite = null;
				const base = state.files.get(full)?.bytes || new Uint8Array(0);
				let buf = keepExistingData ? base.slice() : new Uint8Array(0);
				let closed = false;
				return {
					async write(data) {
						if (closed) throw new Error('stream closed');
						buf = data instanceof Uint8Array ? data.slice() : new Uint8Array(data);
					},
					async truncate(len) {
						buf = buf.subarray(0, len);
					},
					async close() {
						if (closed) return;
						closed = true;
						if (state.corruptWriteReadback === full) {
							state.corruptWriteReadback = null;
							state.files.set(full, {bytes: new Uint8Array([...buf, 0x3f]), lastModified: ++state.mtime});
							return;
						}
						state.files.set(full, {bytes: buf.slice(), lastModified: ++state.mtime});
					},
					async abort() {
						closed = true;
					},
				};
			},
		};
	}
}

function makeHandleStore(initial = null) {
	let held = initial;
	return {
		async get() { return held; },
		async set(h) { held = h; },
		async clear() { held = null; },
	};
}


async function pair() {
	const state = {dirs: new Set(), files: new Map(), mtime: 1000, corruptWriteReadback: null, beforeWrite: null};
	const make = name => {
		const folder = createFolder({store: makeByteStore(), shared: false, namespace: () => name});
		const handle = makeFakeDirectory('Rapier Notes', state, '', {mode: 'granted'});
		return {folder, session: Api.createPlainFolderSession({folder, handles: makeHandleStore(), pick: async () => handle})};
	};
	const a = make('dev-a'), b = make('dev-b');
	await a.folder.create('# Note\n\nShared start.\n', 'Note.md');
	assert.equal((await a.session.connect()).state, 'synced');
	assert.equal((await b.session.connect()).state, 'synced');
	assert.equal((await b.session.syncNow()).state, 'synced');
	return {state, a, b};
}

async function edit(device, file, text) {
	const row = (await device.folder.read()).index.notes[file];
	await device.folder.save({file, id: row.id, expectedDigest: row.revision.slice(7), text});
}

async function live(state, ...devices) {
	const texts = [...state.files.values()].map(row => td.decode(row.bytes));
	for (const device of devices) {
		for (const key of device.folder.store.data.keys()) if (/\.md$/i.test(key) && !key.includes('/')) texts.push(td.decode(device.folder.store.data.get(key)));
	}
	return texts.join('\n=====\n');
}

function notesOf(device) {
	return [...device.folder.store.data.keys()].filter(key => /\.md$/i.test(key) && !key.includes('/')).map(key => td.decode(device.folder.store.data.get(key))).join('\n=====\n');
}

async function settle(...devices) {
	for (let round = 0; round < 4; round++) for (const device of devices) await device.session.syncNow().catch(() => {});
}

test('two tabs save the same note: both sets of words are kept', async () => {
	const {state, a, b} = await pair();
	await edit(a, 'Note.md', '# Note\n\nShared start.\n\nWORDS-A from the first tab.\n');
	await edit(b, 'Note.md', '# Note\n\nShared start.\n\nWORDS-B from the second tab.\n');
	await settle(a, b);
	const seen = await live(state, a, b);
	assert.ok(seen.includes('WORDS-A'), 'the first tab\'s words are kept');
	assert.ok(seen.includes('WORDS-B'), 'the second tab\'s words are kept');
	for (const device of [a, b]) for (const token of ['WORDS-A', 'WORDS-B']) assert.ok(notesOf(device).includes(token), token + ' is in both devices\' notes');
});

test('a file changed on disk between the read and the write: its words and ours are kept', async () => {
	const {state, a, b} = await pair();
	await edit(a, 'Note.md', '# Note\n\nShared start.\n\nWORDS-A written by Rapier.\n');
	state.beforeWrite = full => {
		if (full !== 'Note.md') return false;
		state.files.set(full, {bytes: te.encode('# Note\n\nShared start.\n\nWORDS-EXTERNAL from another app.\n'), lastModified: ++state.mtime});
		return true;
	};
	await settle(a, b);
	assert.equal(state.beforeWrite, null, 'the race really happened');
	const seen = await live(state, a, b);
	assert.ok(seen.includes('WORDS-A'), 'Rapier\'s words are kept');
	assert.ok(seen.includes('WORDS-EXTERNAL'), 'the other app\'s words are kept');
	for (const device of [a, b]) for (const token of ['WORDS-A', 'WORDS-EXTERNAL']) assert.ok(notesOf(device).includes(token), token + ' is in both devices\' notes');
});

test('a note renamed on disk while it is being written: the new words are kept', async () => {
	const {state, a, b} = await pair();
	await edit(a, 'Note.md', '# Note\n\nShared start.\n\nWORDS-A edited while it was renamed.\n');
	state.beforeWrite = full => {
		if (full !== 'Note.md') return false;
		const row = state.files.get('Note.md');
		state.files.delete('Note.md');
		state.files.set('Renamed.md', row);
		return true;
	};
	await settle(a, b);
	assert.equal(state.beforeWrite, null, 'the race really happened');
	assert.ok((await live(state, a, b)).includes('WORDS-A'), 'the edit is kept');
	for (const device of [a, b]) assert.ok(notesOf(device).includes('WORDS-A'), 'the edit is in both devices\' notes');
});

test('a note deleted on disk while it is being written: the new words are kept', async () => {
	const {state, a, b} = await pair();
	await edit(a, 'Note.md', '# Note\n\nShared start.\n\nWORDS-A edited while it was deleted.\n');
	state.beforeWrite = full => { if (full !== 'Note.md') return false; state.files.delete('Note.md'); return true; };
	await settle(a, b);
	assert.equal(state.beforeWrite, null, 'the race really happened');
	assert.ok((await live(state, a, b)).includes('WORDS-A'), 'the edit is kept');
	for (const device of [a, b]) assert.ok(notesOf(device).includes('WORDS-A'), 'the edit is in both devices\' notes');
});

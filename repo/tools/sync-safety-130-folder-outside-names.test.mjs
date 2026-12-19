// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {createFolder} from '../notes/folder.mjs';
import {emptyIndex, serializeIndex} from '../notes/model.mjs';
import {createPlainFolderSession} from '../notes/sync-api.mjs';

const te = new TextEncoder();

function makeByteStore() {
	const data = new Map([['notes.json', te.encode(serializeIndex(emptyIndex()))]]);
	return {
		data,
		kind: 'opfs',
		ascii: false,
		async prepare() { return true; },
		async read(k) { return data.get(k)?.slice() ?? null; },
		async write(k, v) { data.set(k, Uint8Array.from(v)); },
		async remove(k) { data.delete(k); },
		async list(p = '') {
			return [...data.keys()]
				.filter(n => p ? n.startsWith(p + '/') && !n.slice(p.length + 1).includes('/') : !n.includes('/'))
				.map(n => p ? n.slice(p.length + 1) : n)
				.sort();
		},
		async removeThumbnails() {},
	};
}

function makeFakeDirectory(name = 'Rapier Notes', state = {dirs: new Set(), files: new Map(), mtime: 1000}, path = '') {
	const keyOf = child => (path ? path + '/' : '') + child;
	const domError = (errName, msg) => Object.assign(new Error(msg || errName), {name: errName});
	const makeFileHandle = (leaf, full) => ({
		kind: 'file',
		name: leaf,
		async getFile() {
			const row = state.files.get(full);
			if (!row) throw domError('NotFoundError', 'missing');
			if (row.locked) throw domError('NotReadableError', 'exclusively locked by outside editor');
			const snap = row.bytes.slice();
			return {
				name: leaf,
				size: snap.byteLength,
				lastModified: row.lastModified,
				async arrayBuffer() { return snap.buffer.slice(snap.byteOffset, snap.byteOffset + snap.byteLength); },
				slice(s = 0, e = snap.byteLength) {
					const part = snap.subarray(s, e);
					return {async arrayBuffer() { return part.buffer.slice(part.byteOffset, part.byteOffset + part.byteLength); }};
				},
			};
		},
		async createWritable() {
			let buf = new Uint8Array(0);
			return {
				async write(d) { buf = Uint8Array.from(d); },
				async close() { state.files.set(full, {bytes: buf, lastModified: ++state.mtime}); },
				async abort() {},
			};
		},
	});
	return {
		kind: 'directory',
		name,
		__state: state,
		__path: path,
		async isSameEntry(o) { return o?.__state === state && o?.__path === path; },
		async queryPermission() { return 'granted'; },
		async requestPermission() { return 'granted'; },
		async *entries() {
			const prefix = path ? path + '/' : '';
			for (const d of [...state.dirs].sort()) {
				if (!d.startsWith(prefix)) continue;
				const rest = d.slice(prefix.length);
				if (rest && !rest.includes('/')) yield [rest, makeFakeDirectory(rest, state, d)];
			}
			for (const [f] of [...state.files.entries()].sort(([a], [b]) => a.localeCompare(b))) {
				if (!f.startsWith(prefix)) continue;
				const rest = f.slice(prefix.length);
				if (rest && !rest.includes('/')) yield [rest, makeFileHandle(rest, f)];
			}
		},
		async getDirectoryHandle(child, {create = false} = {}) {
			const full = keyOf(child);
			if (!state.dirs.has(full)) {
				if (!create) throw domError('NotFoundError');
				state.dirs.add(full);
			}
			return makeFakeDirectory(child, state, full);
		},
		async getFileHandle(child, {create = false} = {}) {
			const full = keyOf(child);
			if (!state.files.has(full)) {
				if (!create) throw domError('NotFoundError');
				state.files.set(full, {bytes: new Uint8Array(0), lastModified: ++state.mtime});
			}
			return makeFileHandle(child, full);
		},
		async removeEntry(child) {
			const full = keyOf(child);
			if (!state.files.has(full) && !state.dirs.has(full)) throw domError('NotFoundError');
			state.files.delete(full);
			state.dirs.delete(full);
		},
	};
}

test('outside rename to a non-portable filename in a synced folder never silently trashes the note, and locked editor sidecars hold without reading locked bytes', async t => {
	const diskState = {dirs: new Set(), files: new Map(), mtime: 1000};
	const dirHandle = makeFakeDirectory('Rapier Notes', diskState);
	let heldHandle = null;
	const handles = {
		async get() { return heldHandle; },
		async set(h) { heldHandle = h; },
		async clear() { heldHandle = null; },
	};
	const folder = createFolder({store: makeByteStore(), shared: false, namespace: () => 'dev-folder'});
	t.after(() => folder.close());

	await folder.create('# Q4 Meeting\n\nImportant words that must not be trashed.\n', 'Meeting.md');
	const session = createPlainFolderSession({folder, handles, pick: async () => dirHandle});
	assert.equal((await session.connect()).state, 'synced');

	const meetingRow = diskState.files.get('Meeting.md');
	diskState.files.delete('Meeting.md');
	diskState.files.set('Meeting: Q4.md', {bytes: meetingRow.bytes, lastModified: ++diskState.mtime});
	diskState.files.set('~$Budget.md', {bytes: te.encode('lock'), lastModified: ++diskState.mtime, locked: true});
	diskState.files.set('.syncthing.Draft.md.tmp', {bytes: te.encode('partial'), lastModified: ++diskState.mtime, locked: true});

	const res = await session.syncNow();
	assert.notEqual(res.state, 'synced', 'non-portable outside filename and editor lock must not report synced');
	assert.deepEqual(
		res.held.map(r => `${r.name}:${r.why}`).sort(),
		['Meeting: Q4.md:authority', '~$Budget.md:authority'],
		'holds refused outside rename and editor lock file with authority while ignoring .syncthing.*.tmp'
	);

	const after = (await folder.read()).index.notes['Meeting.md'];
	assert.ok(after && !after.trashed, 'Meeting.md remains live and untrashed while folder census is incomplete');

	diskState.files.delete('Meeting: Q4.md');
	diskState.files.delete('~$Budget.md');
	diskState.files.delete('.syncthing.Draft.md.tmp');
	diskState.files.set('Meeting Q4.md', {bytes: meetingRow.bytes, lastModified: ++diskState.mtime});

	const settled = await session.syncNow();
	assert.equal(settled.state, 'synced');
	const finalNotes = (await folder.read()).index.notes;
	assert.ok(finalNotes['Meeting Q4.md'] && !finalNotes['Meeting Q4.md'].trashed, 'portable Meeting Q4.md arrives cleanly');
});

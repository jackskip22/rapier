// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';

import {declarations} from './check-satellite-support.mjs';
import {pageProducts} from '../family/products.mjs';
import * as RapierPro from '../family/pro-state.mjs';
import {createFolder} from '../notes/folder.mjs';
import {createPersonalOwner} from '../notes/personal.mjs';
import * as Model from '../notes/model.mjs';
import * as Api from '../notes/sync-api.mjs';
import {PLAIN_PROVIDERS} from '../notes/sync-plain-session.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '..');
const te = new TextEncoder();
const td = new TextDecoder('utf-8', {fatal: true});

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

function makePersonalShelf() {
	let raw = null;
	return createPersonalOwner({
		storage: {
			async read() { return raw ? structuredClone(raw) : null; },
			async update(fn) {
				raw = fn(raw ? structuredClone(raw) : null);
				return structuredClone(raw);
			},
		},
	});
}

function makeHandleStore(initial = null) {
	let held = initial;
	return {
		async get() { return held; },
		async set(h) { held = h; },
		async clear() { held = null; },
	};
}

test('File System Access API folder sync connects two devices with existing libraries, verifies readbacks, syncs media, and re-prompts after reload', async () => {
	assert.ok(PLAIN_PROVIDERS.includes('folder'), 'PLAIN_PROVIDERS includes folder');
	assert.equal(typeof Api.createFolderPlainStore, 'function', 'sync-api exports createFolderPlainStore');
	assert.equal(typeof Api.createPlainFolderSession, 'function', 'sync-api exports createPlainFolderSession');

	const sharedState = {dirs: new Set(), files: new Map(), mtime: 1000, corruptWriteReadback: null};
	const permA = {mode: 'granted'}, permB = {mode: 'granted'};
	const handleA = makeFakeDirectory('Rapier Notes', sharedState, '', permA);
	const handleB = makeFakeDirectory('Rapier Notes', sharedState, '', permB);
	const handlesA = makeHandleStore(), handlesB = makeHandleStore();

	const folderA = createFolder({store: makeByteStore(), shared: false, namespace: () => 'dev-a'});
	const folderB = createFolder({store: makeByteStore(), shared: false, namespace: () => 'dev-b'});
	await folderA.create('# From A\n\nExisting note on device A.\n', 'Alpha.md');
	await folderB.create('# From B\n\nExisting note on device B.\n', 'Beta.md');

	const sessA = Api.createPlainFolderSession({folder: folderA, handles: handlesA, pick: async () => handleA});
	const sessB = Api.createPlainFolderSession({folder: folderB, handles: handlesB, pick: async () => handleB});

	const runA1 = await sessA.connect();
	assert.equal(runA1.state, 'synced');
	assert.ok(sharedState.files.has('.rapier-sync'), 'writes destination marker');
	assert.equal(td.decode(sharedState.files.get('Alpha.md').bytes), '# From A\n\nExisting note on device A.\n');

	const runB1 = await sessB.connect();
	assert.equal(runB1.state, 'synced');
	assert.ok((await folderB.read()).index.notes['Alpha.md'], 'device B adopts Alpha.md without losing Beta.md');
	assert.ok((await folderB.read()).index.notes['Beta.md'], 'device B keeps Beta.md');

	const runA2 = await sessA.syncNow();
	assert.equal(runA2.state, 'synced');
	assert.ok((await folderA.read()).index.notes['Beta.md'], 'device A adopts Beta.md');

	await folderA.create('# Unverified\n\nMust not claim synced.\n', 'Tampered.md');
	sharedState.corruptWriteReadback = 'Tampered.md';
	const tamperedRun = await sessA.syncNow();
	assert.notEqual(tamperedRun.state, 'synced', 'tampered readback never reports synced');

	sharedState.files.delete('Tampered.md');
	const settledRun = await sessA.syncNow();
	assert.equal(settledRun.state, 'synced');

	const pngBytes = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4);
	const audioBytes = Uint8Array.of(0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20, 5, 6);
	await folderA.createAttachment('pic.png', pngBytes, {exact: true});
	await folderA.createAudio('Media.md', '# Media\n\n![pic](attachments/pic.png)\n\n[clip](audio/clip-20261206-120000.m4a)\n', audioBytes, 'clip-20261206-120000.m4a', {exact: true});
	assert.equal((await sessA.syncNow()).state, 'synced');
	assert.equal((await sessB.syncNow()).state, 'synced');
	assert.deepEqual(await folderB.store.read('attachments/pic.png'), pngBytes);
	assert.deepEqual(await folderB.store.read('audio/clip-20261206-120000.m4a'), audioBytes);

	permB.mode = 'prompt';
	await assert.rejects(sessB.syncNow({interactive: false}), {code: 'permission'});
	const regranted = await sessB.syncNow({interactive: true});
	assert.equal(regranted.state, 'synced');
	assert.equal(permB.mode, 'granted');
});

test('Sync sheet offers a folder as a free option when showDirectoryPicker exists and keeps Drive, OneDrive and Dropbox grayed out', async () => {
	const syncUiSource = readFileSync(join(repoRoot, 'notes/sync-ui.js'), 'utf8');
	const notesFns = declarations(readFileSync(join(repoRoot, 'notes/notes.js'), 'utf8'), [
		'_rapierNotesIsApp', '_rapierNotesIsLocked', '_rapierNotesSyncFacts',
	]);

	class El {
		constructor(tag) {
			this.tagName = tag.toUpperCase(); this.children = []; this.listeners = {}; this.dataset = {}; this.style = {};
			this.attributes = {}; this.className = ''; this.disabled = false; this.own = ''; this.value = ''; this.type = '';
		}
		set textContent(v) { this.own = String(v ?? ''); this.children = []; }
		get textContent() { return this.own + this.children.map(c => c.textContent).join(''); }
		append(...nodes) { for (const n of nodes) if (n) this.children.push(n); }
		appendChild(n) { this.append(n); return n; }
		replaceChildren(...nodes) { this.children = []; this.own = ''; this.append(...nodes); }
		setAttribute(k, v) { this.attributes[k] = String(v); }
		getAttribute(k) { return this.attributes[k] ?? null; }
		toggleAttribute(k, f) { const on = f === undefined ? !(k in this.attributes) : !!f; if (on) this.attributes[k] = ''; else delete this.attributes[k]; return on; }
		addEventListener(t, fn) { (this.listeners[t] ||= []).push(fn); }
		click() { assert.equal(this.disabled, false); for (const fn of this.listeners.click || []) fn({target: this}); }
		focus() {}
		matches(sel) {
			return sel.split(',').some(part => {
				const m = /^([a-z]*)(?:\.([\w-]+))?(?:\[type="(\w+)"\])?$/i.exec(part.trim());
				return m && (!m[1] || this.tagName === m[1].toUpperCase()) && (!m[2] || this.className.split(/\s+/).includes(m[2])) && (!m[3] || this.type === m[3]);
			});
		}
		querySelectorAll(sel) { return this.children.flatMap(c => [...(c.matches(sel) ? [c] : []), ...c.querySelectorAll(sel)]); }
		querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
	}

	const overlay = new El('div'), body = new El('div'), close = new El('button'), heading = new El('h2');
	body.className = 'notes-sync-body'; close.className = 'notes-sync-close'; heading.className = 'settings-section__title';
	overlay.append(heading, body, close);
	const toasts = [], proCalls = [];
	const folder = createFolder({store: makeByteStore(), shared: false, namespace: () => 'ui-folder'});
	const sharedState = {dirs: new Set(), files: new Map(), mtime: 1000};
	const chosenHandle = makeFakeDirectory('Desk Notes', sharedState, '', {mode: 'granted'});

	const context = vm.createContext({
		URL, URLSearchParams, DOMException, TextEncoder, TextDecoder, Uint8Array, crypto, console,
		RapierProducts: pageProducts(), RapierPro,
		RapierNotesSyncSession: {...Api, WEB_SYNC_PRO: true},
		RapierStorage: {scope: ''},
		RapierPlatform: {environment: {id: 'web', ready: () => Promise.resolve()}, pro: {supported: true, state: () => ({unlocked: false})}},
		location: {href: 'https://rapier.website/notes', hash: '', origin: 'https://rapier.website', protocol: 'https:', assign() {}},
		history: {replaceState() {}}, _rapierBootPathAndQuery: () => '/notes',
		navigator: {onLine: true, clipboard: {writeText: async () => {}}},
		showDirectoryPicker: async () => chosenHandle,
		indexedDB: null,
		sessionStorage: {getItem: () => null, setItem() {}, removeItem() {}},
		document: {hidden: false, body: new El('body'), createElement: t => new El(t), querySelector: () => null, getElementById: id => id === 'notes-sync-overlay' ? overlay : null, addEventListener() {}},
		addEventListener() {}, setTimeout: () => 1, clearTimeout() {},
		_rapierFeatureAllowed: () => false,
		_rapierRequireFeature: detail => proCalls.push(detail),
		_rapierNotes: {current: null, syncState: null, locked: false, index: Model.emptyIndex(), titles: new Map()},
		_rapierNotesReady: async () => {},
		_rapierNotesStore: {folder, kind: async () => true, fileReferences: async () => ({attachments: new Map(), recordings: new Map()})},
		_rapierNotesStorageKind: async () => 'opfs',
		_rapierNotesFlush: async () => ({}),
		_rapierMutationStampIsCurrent: () => true,
		_rapierIsDirty: () => false,
		_rapierNotesFolderChanged: async () => { context._rapierNotes.syncState = await Api.readSyncState(folder); },
		_rapierNotesSyncBoxWear() {},
		_rapierProgressOver: () => ({open: () => ({end() {}}), release() {}}),
		openDialog() {}, closeDialog() {}, renderSettings() {},
		_rapierPersonal: makePersonalShelf(),
		showToast: (msg, kind) => toasts.push({msg, kind}),
	});
	context.window = context; context.window.top = context; context.globalThis = context;
	const ui = vm.runInContext(notesFns + '\n' + syncUiSource + '\n;({ui: _rapierNotesSyncUi, facts: _rapierNotesSyncFacts});', context);

	ui.ui.open({others: true});
	while (ui.ui.status().busy) await new Promise(setImmediate);
	while (ui.ui.status().busy) await new Promise(setImmediate);

	const buttons = body.querySelectorAll('button');
	const keys = buttons.map(b => b.dataset.syncKey);
	assert.ok(keys.includes('plain-folder'), 'other sync options includes plain-folder: ' + keys.join(', '));

	const oneDrive = buttons.find(b => b.dataset.syncKey === 'provider:onedrive');
	assert.ok(oneDrive && oneDrive.style.opacity !== '.45' && !oneDrive.textContent.toLowerCase().includes('coming soon'), 'onedrive is lit');
	for (const grayId of ['drive', 'dropbox']) {
		const btn = buttons.find(b => b.dataset.syncKey === 'provider:' + grayId);
		assert.ok(btn, grayId + ' row is shown');
		assert.equal(btn.style.opacity, '.45', grayId + ' is muted');
		assert.ok(btn.textContent.toLowerCase().includes('coming soon'), grayId + ' says coming soon');
		toasts.length = 0;
		btn.click();
		while (ui.ui.status().busy) await new Promise(setImmediate);
		assert.equal(proCalls.length, 0, grayId + ' never opens Pro sheet');
		assert.equal(toasts.length, 1, grayId + ' shows only coming soon toast');
	}

	const folderBtn = buttons.find(b => b.dataset.syncKey === 'plain-folder');
	assert.notEqual(folderBtn.style.opacity, '.45', 'a folder is not muted');
	folderBtn.click();
	while (ui.ui.status().busy) await new Promise(setImmediate);
	assert.equal(proCalls.length, 0, 'a folder is free without Pro');

	const connectBtn = body.querySelectorAll('button').find(b => b.dataset.syncKey === 'plain-connect');
	assert.ok(connectBtn, 'connect plain files button is shown for folder');
	connectBtn.click();
	while (ui.ui.status().busy) await new Promise(setImmediate);

	assert.equal(context._rapierNotes.syncState?.plain?.provider, 'folder');
	assert.equal(context._rapierNotes.syncState?.plain?.place, 'Desk Notes');
	assert.equal(ui.facts().service, 'a folder');
	await context._rapierPersonal.ready;
	await context._rapierPersonal.set('preference/theme', 'dark');
	const syncRes = await ui.ui.syncNow();
	assert.equal(syncRes.synced, true);
	assert.ok(sharedState.files.has('.rapier-settings.json'), 'sync-ui folderOwner publishes .rapier-settings.json');
});

test('the website folder choice is offered, and the races test that allows it is in the tree', () => {
	assert.match(readFileSync(join(repoRoot, 'notes/sync-ui.js'), 'utf8'), /const FOLDER_CHOICE_SHOWN = true;/);
	assert.ok(readFileSync(join(repoRoot, 'tools/sync-plain-folder-races.test.mjs'), 'utf8').includes('two tabs save the same note'));
});

test('folder sync transfers personal settings (.rapier-settings.json) across two devices', async () => {
	const sharedState = {dirs: new Set(), files: new Map(), mtime: 1000};
	const handleA = makeFakeDirectory('Rapier Notes', sharedState, '', {mode: 'granted'});
	const handleB = makeFakeDirectory('Rapier Notes', sharedState, '', {mode: 'granted'});
	const folderA = createFolder({store: makeByteStore(), shared: false, namespace: () => 'set-a'});
	const folderB = createFolder({store: makeByteStore(), shared: false, namespace: () => 'set-b'});
	const personalA = makePersonalShelf();
	const personalB = makePersonalShelf();
	await personalA.ready;
	await personalB.ready;

	const sessA = Api.createPlainFolderSession({
		folder: folderA,
		personal: personalA,
		handles: makeHandleStore(),
		pick: async () => handleA,
	});
	const sessB = Api.createPlainFolderSession({
		folder: folderB,
		personal: personalB,
		handles: makeHandleStore(),
		pick: async () => handleB,
	});

	await personalA.set('preference/theme', 'dark');
	assert.equal((await sessA.connect()).state, 'synced');
	assert.ok(sharedState.files.has('.rapier-settings.json'), 'device A writes .rapier-settings.json to folder');

	assert.equal((await sessB.connect()).state, 'synced');
	assert.equal(personalB.values('preference/').theme, 'dark', 'device B receives theme setting from folder');

	await personalB.set('preference/theme', 'light');
	assert.equal((await sessB.syncNow()).state, 'synced');
	assert.equal((await sessA.syncNow()).state, 'synced');
	assert.equal(personalA.values('preference/').theme, 'light', 'updated setting syncs back to device A');
});

test('folder sync shares .rapier/history and restores 30-day .rapier/removed notes across devices', async () => {
	let clockMs = Date.UTC(2026, 11, 8, 6, 0, 0);
	const sharedState = {dirs: new Set(), files: new Map(), mtime: 1000};
	const handleA = makeFakeDirectory('Rapier Notes', sharedState, '', {mode: 'granted'});
	const handleB = makeFakeDirectory('Rapier Notes', sharedState, '', {mode: 'granted'});
	const folderA = createFolder({store: makeByteStore(), shared: false, namespace: () => 'hist-a', now: () => clockMs});
	const folderB = createFolder({store: makeByteStore(), shared: false, namespace: () => 'hist-b', now: () => clockMs});

	const sessA = Api.createPlainFolderSession({
		folder: folderA,
		handles: makeHandleStore(),
		pick: async () => handleA,
		now: () => clockMs,
	});
	const sessB = Api.createPlainFolderSession({
		folder: folderB,
		handles: makeHandleStore(),
		pick: async () => handleB,
		now: () => clockMs,
	});

	assert.equal(typeof sessA.syncHistory, 'function', 'exposes syncHistory');
	assert.equal(typeof sessA.readNoteHistory, 'function', 'exposes readNoteHistory');
	assert.equal(typeof sessA.restoreNoteHistoryMedia, 'function', 'exposes restoreNoteHistoryMedia');
	assert.equal(typeof sessA.removedNotes, 'function', 'exposes removedNotes');
	assert.equal(typeof sessA.restoreRemovedNote, 'function', 'exposes restoreRemovedNote');

	const v1Text = '# Field Notes\n\nFirst version\n';
	const v2Text = '# Field Notes\n\nSecond version\n';
	await folderA.create(v1Text, 'Field.md');
	await folderA.create('# Old Idea\n\nBring me back across devices\n', 'Old Idea.md');
	assert.equal((await sessA.connect()).state, 'synced');

	clockMs += 120_000;
	const readA = await folderA.read();
	const fieldEntry = readA.index.notes['Field.md'];
	const v1Hash = fieldEntry.revision.replace(/^sha256:/, '');
	await folderA.save({file: 'Field.md', id: fieldEntry.id, expectedDigest: v1Hash, text: v2Text});
	await folderA.mark(['Old Idea.md']);
	assert.equal((await sessA.syncNow()).state, 'synced');

	const histRes = await sessA.syncHistory({deviceLabel: 'Linux'});
	assert.equal(histRes.supported, true, 'folder provider supports syncHistory');
	assert.ok(histRes.uploadedVersions >= 2, 'uploads note versions to .rapier/history');
	assert.equal(histRes.uploadedRemoved, 1, 'uploads removed note to .rapier/removed');
	assert.ok(sharedState.dirs.has('.rapier/history'), 'creates .rapier/history directory');
	assert.ok(sharedState.dirs.has('.rapier/removed'), 'creates .rapier/removed directory');

	assert.equal((await sessB.connect()).state, 'synced');
	assert.equal((await folderB.read()).index.notes['Old Idea.md'], undefined, 'Old Idea.md absent before restore');

	const versionsB = await sessB.readNoteHistory({file: 'Field.md'});
	assert.ok(versionsB.some(v => v.text === v1Text && v.device === 'Linux'), 'device B reads v1 history from folder');

	const removedB = await sessB.removedNotes();
	const oldRemoved = removedB.find(r => r.file === 'Old Idea.md');
	assert.ok(oldRemoved, 'device B lists Old Idea.md in removedNotes()');
	const restored = await sessB.restoreRemovedNote(oldRemoved);
	assert.ok(restored?.file, 'restoreRemovedNote restores note on device B');
	const restoredBytes = await folderB.store.read(restored.file);
	assert.equal(td.decode(restoredBytes), '# Old Idea\n\nBring me back across devices\n');
});

test('folder forget clears saved connection, handle, and provider metadata while keeping notes and files', async () => {
	const sharedState = {dirs: new Set(), files: new Map(), mtime: 1000};
	const handle = makeFakeDirectory('Desk Notes', sharedState, '', {mode: 'granted'});
	const folder = createFolder({store: makeByteStore(), shared: false, namespace: () => 'forget-a'});
	const handles = makeHandleStore();
	const sess = Api.createPlainFolderSession({
		folder,
		handles,
		pick: async () => handle,
	});

	await folder.create('# Keep Me\n\nBoth copies stay\n', 'Keep.md');
	assert.equal((await sess.connect()).state, 'synced');
	const before = await Api.readSyncState(folder);
	assert.equal(before.plain?.provider, 'folder');
	assert.ok(await handles.get(), 'directory handle is stored while connected');

	await sess.forget();

	const after = await Api.readSyncState(folder);
	assert.equal(after.plain, undefined, 'saved plain connection is cleared');
	assert.deepEqual(after.providerMetadata?.folder || {}, {}, 'folder provider metadata keys are cleared');
	assert.equal(await handles.get(), null, 'stored directory handle is cleared');
	assert.equal((await sess.status()).connection, null, 'session reports disconnected');
	assert.ok((await folder.read()).index.notes['Keep.md'], 'local note remains');
	assert.ok(sharedState.files.has('Keep.md'), 'plain file in folder remains');
});

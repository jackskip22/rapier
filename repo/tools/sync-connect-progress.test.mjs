// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';

import {createByteStore} from '../notes/opfs.mjs';
import {createFolder} from '../notes/folder.mjs';
import {createPlainFolderSession} from '../notes/sync-plain-folder.mjs';
import {uploadProgressWords} from '../notes/sync-device.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function makeMemDirHandle(name = 'Rapier Notes') {
	const files = new Map();
	const dirs = new Map();
	const domErr = n => Object.assign(new Error(n), {name: n});
	function makeDir(dirName, fileMap, subDirs) {
		return {
			kind: 'directory',
			name: dirName,
			async queryPermission() { return 'granted'; },
			async requestPermission() { return 'granted'; },
			async *entries() {
				for (const [k, d] of subDirs) yield [k, d];
				for (const [k] of fileMap) yield [k, makeFile(k, fileMap)];
			},
			async getDirectoryHandle(child, {create = false} = {}) {
				if (fileMap.has(child)) throw domErr('TypeMismatchError');
				if (!subDirs.has(child)) {
					if (!create) throw domErr('NotFoundError');
					subDirs.set(child, makeDir(child, new Map(), new Map()));
				}
				return subDirs.get(child);
			},
			async getFileHandle(child, {create = false} = {}) {
				if (subDirs.has(child)) throw domErr('TypeMismatchError');
				if (!fileMap.has(child)) {
					if (!create) throw domErr('NotFoundError');
					fileMap.set(child, {bytes: new Uint8Array(0), lastModified: Date.now()});
				}
				return makeFile(child, fileMap);
			},
			async removeEntry(child) {
				if (!fileMap.has(child) && !subDirs.has(child)) throw domErr('NotFoundError');
				fileMap.delete(child);
				subDirs.delete(child);
			},
		};
	}
	function makeFile(leaf, fileMap) {
		return {
			kind: 'file',
			name: leaf,
			async getFile() {
				const row = fileMap.get(leaf);
				if (!row) throw domErr('NotFoundError');
				const snap = row.bytes.slice();
				return {
					name: leaf,
					size: snap.byteLength,
					lastModified: row.lastModified,
					async arrayBuffer() { return snap.buffer.slice(snap.byteOffset, snap.byteOffset + snap.byteLength); },
				};
			},
			async createWritable({keepExistingData = false} = {}) {
				let buf = keepExistingData && fileMap.has(leaf) ? fileMap.get(leaf).bytes.slice() : new Uint8Array(0);
				return {
					async write(data) { buf = data instanceof Uint8Array ? data.slice() : new Uint8Array(data); },
					async truncate(len) { buf = buf.subarray(0, len); },
					async close() { fileMap.set(leaf, {bytes: buf.slice(), lastModified: Date.now()}); },
					async abort() {},
				};
			},
		};
	}
	return makeDir(name, files, dirs);
}

test('first connect emits Sending upload progress and second device first connect emits Receiving download progress', async () => {
	const sharedHandle = makeMemDirHandle('Rapier Notes');
	const folderA = createFolder({store: createByteStore({memory: new Map()}), shared: false});
	await folderA.create('# First\n\nAlpha words.\n', 'First.md');
	await folderA.create('# Second\n\nBeta words.\n', 'Second.md');

	const uploadEvents = [];
	const sessionA = createPlainFolderSession({folder: folderA, scope: 'a'});
	const resA = await sessionA.connect({handle: sharedHandle, onProgress: info => uploadEvents.push(info)});
	assert.equal(resA.state, 'synced');
	assert.ok(uploadEvents.length >= 2, 'first connect forwards upload progress events');
	assert.match(uploadProgressWords(uploadEvents.at(-1)), /^Sending /);

	const folderB = createFolder({store: createByteStore({memory: new Map()}), shared: false});
	const downloadEvents = [];
	const sessionB = createPlainFolderSession({folder: folderB, scope: 'b'});
	const resB = await sessionB.connect({handle: sharedHandle, onProgress: info => downloadEvents.push(info)});
	assert.equal(resB.state, 'synced');
	assert.ok(downloadEvents.some(e => e.phase === 'download'), 'second device first connect emits download progress');
	const dlWord = uploadProgressWords(downloadEvents.find(e => e.phase === 'download'));
	assert.match(dlWord, /^Receiving /);

	const uiSrc = readFileSync(resolve(repoRoot, 'notes/sync-ui.js'), 'utf8');
	assert.match(uiSrc, /session\.plainConnect\(\{[^\n]*onProgress:\s*reportUploadProgress/);
	assert.match(uiSrc, /keySession\.connect\(\{[^\n]*onProgress:\s*reportUploadProgress/);
	assert.match(uiSrc, /folderOwner\(\)\.connect\(\{[^\n]*onProgress:\s*reportUploadProgress/);
});

test('first connection on a slow store shows This can take a minute through the first upload, clears it when the tick line shows, and adds it to no other wait', async t => {
	const uiSrc = readFileSync(resolve(repoRoot, 'notes/sync-ui.js'), 'utf8');
	const waitsMatch = /const WAITS = (\{[\s\S]*?\});/.exec(uiSrc);
	assert.ok(waitsMatch, 'WAITS table exists in sync-ui.js');
	const waitsTable = vm.runInNewContext('(' + waitsMatch[1] + ')');
	assert.equal(waitsTable.Sync, 'Connecting. This can take a minute');
	for (const [key, label] of Object.entries(waitsTable)) {
		if (key === 'Sync') continue;
		assert.doesNotMatch(label, /take a minute/i, `wait "${key}" must not gain words`);
	}

	class El {
		constructor(tag) {
			this.tagName = tag.toUpperCase(); this.children = []; this.listeners = new Map(); this.attributes = {};
			this.dataset = {}; this.style = {}; this.className = ''; this.value = ''; this.type = ''; this.disabled = false; this.own = '';
		}
		focus() {}
		remove() {}
		set textContent(v) { this.own = String(v); this.children = []; }
		get textContent() { return this.own + this.children.map(c => c.textContent).join(''); }
		append(...c) { this.children.push(...c.filter(Boolean)); }
		appendChild(c) { this.children.push(c); return c; }
		replaceChildren(...c) { this.children = c.filter(Boolean); }
		setAttribute(k, v) { this.attributes[k] = String(v); }
		removeAttribute(k) { delete this.attributes[k]; }
		toggleAttribute(k, f) { const on = f === undefined ? !(k in this.attributes) : !!f; if (on) this.attributes[k] = ''; else delete this.attributes[k]; return on; }
		getAttribute(k) { return this.attributes[k] ?? null; }
		addEventListener(type, fn) { if (!this.listeners.has(type)) this.listeners.set(type, []); this.listeners.get(type).push(fn); }
		click() { for (const fn of this.listeners.get('click') || []) fn({target: this, preventDefault() {}}); }
		all() { return this.children.flatMap(c => [c, ...(typeof c.all === 'function' ? c.all() : [])]); }
		querySelector(sel) {
			if (sel.startsWith('.')) { const cls = sel.slice(1); return this.all().find(n => (n.className || '').split(/\s+/).includes(cls)) || null; }
			if (sel.startsWith('[data-sync-key="')) { const k = sel.slice(16, -2); return this.all().find(n => n.dataset?.syncKey === k) || null; }
			return null;
		}
		querySelectorAll(sel) {
			if (sel === 'button') return this.all().filter(n => n.tagName === 'BUTTON');
			return [];
		}
	}

	const overlay = new El('dialog'), body = new El('div'), closeBtn = new El('button'), heading = new El('h2');
	overlay.id = 'notes-sync-overlay';
	body.className = 'notes-sync-body'; closeBtn.className = 'notes-sync-close'; heading.className = 'settings-section__title';
	overlay.append(heading, closeBtn, body);

	let activePopup = null;
	const popupHistory = [];
	let savedPlain = null;
	let hasConnection = false;
	let busy = false;
	let connectHook = null;
	let syncHook = null;

	const providerSession = {
		status: () => ({provider: 'github', authorized: true, hasConnection, busy, stage: hasConnection ? 'connected' : 'signed-in', gate: {ready: true}}),
		inspect: async () => providerSession.status(),
		plainPending: async () => ({notes: 0, pictures: 0, recordings: 0, files: 0, removals: 0, bytes: 0, total: 0}),
		conflicts: async () => [],
		doorStatus: async () => ({granted: false, code: null, ownerBound: false, paired: false}),
		plainConnect: async ({place, onProgress}) => {
			busy = true;
			try {
				await connectHook({place, onProgress});
				const syncedAt = 1797200000000;
				hasConnection = true;
				savedPlain = {provider: 'github', place, syncedAt};
				notesState.syncState = {plain: savedPlain};
				return {state: 'synced', attention: []};
			} finally {
				busy = false;
			}
		},
		plainSyncNow: async ({onProgress} = {}) => {
			busy = true;
			try {
				await syncHook?.({onProgress});
				return {state: 'synced', attention: []};
			} finally {
				busy = false;
			}
		},
		pause: async () => {},
		lock: async () => {},
	};

	const notesState = {index: {notes: {}, conflicts: [], folderDeviceId: 'dev1'}, titles: new Map(), locking: false, syncState: null};
	const ctx = vm.createContext({
		URL, URLSearchParams, DOMException, TextDecoder, TextEncoder, setTimeout, clearTimeout, Date, Math, Object, Array, Set, Map, Promise, JSON, String, Number, Boolean, RegExp, Error, console,
		location: {href: 'https://rapier.website/notes', protocol: 'https:', origin: 'https://rapier.website', pathname: '/notes', hash: '', assign() {}},
		history: {replaceState() {}},
		sessionStorage: {getItem: () => null, setItem() {}, removeItem() {}},
		navigator: {onLine: true},
		addEventListener() {}, removeEventListener() {},
		document: {
			hidden: false, body: new El('body'),
			createElement: t => new El(t),
			createTextNode: txt => ({textContent: String(txt)}),
			getElementById: id => id === 'notes-sync-overlay' ? overlay : null,
			querySelector: () => null,
			addEventListener() {},
		},
		RapierStorage: {scope: ''},
		RapierPlatform: {environment: {id: 'web', android: false, native: false, ready: () => Promise.resolve()}, pro: {supported: false, state: () => ({unlocked: true})}},
		_rapierBootFactsPublished: Promise.resolve(),
		_rapierBootPathAndQuery: () => '/notes',
		_rapierNotes: notesState,
		_rapierNotesStore: {kind: async () => 'opfs', folder: {store: {read: async () => null}}, fileReferences: async () => ({attachments: new Map(), recordings: new Map()})},
		_rapierNotesReady: async () => {},
		_rapierNotesFlush: async () => 's1',
		_rapierMutationStampIsCurrent: () => true,
		_rapierIsDirty: () => false,
		_rapierNotesFolderChanged: async () => {},
		_rapierNotesIsLocked: () => false,
		_rapierNotesBytesWords: n => (n / 1000).toFixed(1) + ' kB',
		_rapierNotesBackupWhen: () => '13 Dec 2026, 08:20',
		_rapierNotesSyncBoxWear() {},
		_rapierNotesEl: (t, c, txt = '') => { const e = new El(t); e.className = c || ''; if (txt) e.textContent = txt; return e; },
		_rapierNotesInfoBtn: () => new El('button'),
		_rapierNotesSheetCloseSvg: () => new El('span'),
		_rapierProgressOver: () => ({
			open: ({label}) => {
				const row = {
					label,
					fraction: null,
					set(fraction, words) {
						row.fraction = fraction;
						if (words != null) row.label = String(words);
						popupHistory.push(row.label);
					},
					end() {
						if (activePopup === row) activePopup = null;
					},
				};
				activePopup = row;
				popupHistory.push(label);
				return row;
			},
			release() { activePopup = null; },
		}),
		renderSettings() {},
		openDialog: el => { el.open = true; },
		closeDialog: el => { el.open = false; },
		showToast() {},
		RapierNotesSyncSession: {
			WEB_SYNC_PRO: false,
			PROVIDERS: {cloudflare: {label: 'Cloudflare'}, github: {label: 'GitHub'}},
			OTHER_PROVIDERS: ['github'],
			KEY_PLAIN_PROVIDERS: [],
			KEY_PLAIN_LABELS: {},
			uploadProgressWords,
			isOtherProvider: id => id === 'github',
			providerUsesSignIn: () => true,
			providerGate: () => ({ready: true, reason: ''}),
			syncAvailability: () => ({ready: true, reason: ''}),
			createDeviceStorage: () => ({available: false}),
			createRememberedDevice: () => ({available: false}),
			readSyncState: async () => (savedPlain ? {plain: savedPlain} : {}),
			createProviderSession: () => providerSession,
		},
	});
	ctx.globalThis = ctx; ctx.window = ctx; ctx.top = ctx; ctx.fetch = async () => {};
	vm.runInContext(uiSrc + '\nglobalThis._rapierNotesSyncUi = _rapierNotesSyncUi;', ctx);
	t.after(() => ctx._rapierNotesSyncUi.pause());

	const tick = async (n = 8) => { for (let i = 0; i < n; i++) await new Promise(setImmediate); };

	ctx._rapierNotesSyncUi.open({others: true});
	await tick();
	const ghBtn = body.querySelector('[data-sync-key="provider:github"]');
	assert.ok(ghBtn, 'GitHub choice renders');
	ghBtn.click();
	await tick();

	const connectBtn = body.querySelector('[data-sync-key="plain-connect"]');
	assert.ok(connectBtn, 'Sync choice renders after sign-in');
	assert.equal(activePopup, null);
	popupHistory.length = 0;

	let releaseBeforeUpload, releaseAfterUpload, capturedOnProgress;
	const gateBeforeUpload = new Promise(r => { releaseBeforeUpload = r; });
	const gateAfterUpload = new Promise(r => { releaseAfterUpload = r; });
	connectHook = async ({onProgress}) => {
		capturedOnProgress = onProgress;
		await gateBeforeUpload;
		onProgress({phase: 'upload', done: 1, total: 2, bytes: 1200, fraction: 0.5});
		await gateAfterUpload;
	};

	connectBtn.click();
	await tick();
	assert.ok(activePopup, 'progress popup is open while slow first connection waits');
	assert.equal(activePopup.label, 'Connecting. This can take a minute');

	releaseBeforeUpload();
	await tick();
	assert.ok(typeof capturedOnProgress === 'function');
	assert.ok(activePopup, 'progress popup remains open during first upload');
	assert.match(activePopup.label, /^Sending 1 of 2 files \(1\.2 kB\)\. This can take a minute$/);

	releaseAfterUpload();
	await tick(12);
	assert.equal(activePopup, null, 'progress popup closes when first connection finishes');
	const stateEl = body.querySelector('.notes-sync-state');
	assert.ok(stateEl, 'synced state line renders');
	assert.match(stateEl.textContent, /^✓ synced /);
	assert.doesNotMatch(body.textContent, /take a minute/i, 'sheet body never retains take-a-minute after tick line shows');

	popupHistory.length = 0;
	let releaseSync;
	const gateSync = new Promise(r => { releaseSync = r; });
	syncHook = async ({onProgress}) => {
		onProgress?.({phase: 'upload', done: 1, total: 2, bytes: 1200, fraction: 0.5});
		await gateSync;
	};
	const syncNowBtn = body.querySelector('[data-sync-key="sync"]');
	assert.ok(syncNowBtn, 'sync now choice renders');
	syncNowBtn.click();
	await tick();
	assert.ok(activePopup, 'progress popup opens for sync now');
	for (const seen of popupHistory) {
		assert.doesNotMatch(seen, /take a minute/i, `sync now popup must not gain words: "${seen}"`);
	}
	releaseSync();
	await tick();
	assert.equal(activePopup, null);
});

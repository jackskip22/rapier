// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import * as RapierPro from '../family/pro-state.mjs';
import {pageProducts} from '../family/products.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const syncUiSrc = readFileSync(resolve(repoRoot, 'notes/sync-ui.js'), 'utf8');
const engineSrc = readFileSync(resolve(repoRoot, 'editor/engine.js'), 'utf8');
const gateSrc = engineSrc.slice(engineSrc.indexOf('function _rapierProFeatures()'), engineSrc.indexOf('function _rapierAnnouncementTarget()'));

class El {
	constructor(tag, className = '') {
		this.tagName = tag.toUpperCase(); this.className = className; this.children = []; this.listeners = {};
		this.attributes = {}; this.dataset = {}; this.style = {}; this.disabled = false; this.own = '';
	}
	set textContent(v) { this.own = String(v ?? ''); this.children = []; }
	get textContent() { return this.own + this.children.map(c => c.textContent).join(''); }
	append(...n) { this.children.push(...n); }
	appendChild(n) { this.children.push(n); return n; }
	replaceChildren(...n) { this.own = ''; this.children = n; }
	setAttribute(k, v) { this.attributes[k] = String(v); }
	getAttribute(k) { return this.attributes[k] ?? null; }
	toggleAttribute(k, f) { const on = f === undefined ? !(k in this.attributes) : !!f; if (on) this.attributes[k] = ''; else delete this.attributes[k]; return on; }
	addEventListener(k, fn) { (this.listeners[k] ||= []).push(fn); }
	click() { assert.equal(this.disabled, false, 'button must be pressable'); for (const fn of this.listeners.click || []) fn({target: this}); }
	focus() {}
	matches(sel) {
		return sel.split(',').some(part => {
			const m = /^([a-z]*)(?:\.([\w-]+))?$/i.exec(part.trim());
			return !!m && (!m[1] || this.tagName === m[1].toUpperCase()) && (!m[2] || this.className.split(/\s+/).includes(m[2]));
		});
	}
	querySelectorAll(sel) { const out = []; const walk = el => { for (const c of el.children) { if (c.matches(sel)) out.push(c); walk(c); } }; walk(this); return out; }
	querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
}

async function verifyStopPressableWhileFlushing(kind) {
	let finishFlush, stall = false, forgot = 0;
	const stalledFlush = new Promise(r => { finishFlush = r; });
	const overlay = new El('div'), body = new El('div', 'notes-sync-body'), close = new El('button', 'notes-sync-close'), heading = new El('h2', 'settings-section__title');
	overlay.append(heading, body, close);

	let saved = {provider: kind, place: 'Notes', syncedAt: 1765551720000};
	const api = {
		WEB_SYNC_PRO: false,
		PROVIDERS: {github: {label: 'GitHub'}},
		OTHER_PROVIDERS: ['github'],
		PLAIN_DETAIL: '',
		KEY_PLAIN_PROVIDERS: ['webdav', 's3'],
		KEY_PLAIN_LABELS: {webdav: 'WebDAV', s3: 'S3-compatible storage'},
		isOtherProvider: id => id === 'github',
		providerUsesSignIn: id => id === 'github' || id === 'cloudflare',
		syncAvailability: () => ({ready: true, reason: ''}),
		r2KeyAvailability: () => ({ready: true, reason: ''}),
		providerGate: () => ({ready: true, soon: false, reason: ''}),
		workspaceSignInAvailability: () => ({ready: true, reason: ''}),
		pickerRegistered: () => false,
		plainCorsRule: () => [],
		createPlainRelay: () => async () => { throw new Error('unexpected relay'); },
		readSyncState: async () => (saved ? {plain: saved} : {}),
		createDeviceStorage: () => ({}),
		createRememberedDevice: () => ({}),
		createProviderSession: () => ({
			inspect: async () => ({authorized: true, hasConnection: !!saved, notice: ''}),
			status: () => ({provider: kind, authorized: true, hasConnection: !!saved, notice: ''}),
			syncNow: async () => ({state: 'synced', attention: [], conflicts: 0}),
			plainForget: async () => { forgot++; saved = null; },
			signOut: async () => ({}),
			conflicts: async () => [],
		}),
		createPlainKeySession: () => ({
			status: async () => ({connection: saved, keyHeld: true}),
			syncNow: async () => ({state: 'synced', attention: [], conflicts: 0}),
			forget: async () => { forgot++; saved = null; },
			conflicts: async () => [],
		}),
		createPlainFolderSession: () => ({
			status: async () => ({supported: true, connection: saved, granted: true, folderName: 'Notes'}),
			syncNow: async () => ({state: 'synced', attention: [], conflicts: 0}),
			forget: async () => { forgot++; saved = null; },
			conflicts: async () => [],
		}),
	};

	const ctx = vm.createContext({
		URL, URLSearchParams, DOMException, console, RapierProducts: pageProducts(), RapierPro,
		RapierNotesSyncSession: api, RapierStorage: {scope: ''},
		RapierPlatform: {environment: {id: 'web', ready: async () => {}}, pro: {supported: false, state: () => ({unlocked: false})}},
		location: {href: 'https://rapier.website/notes', hash: '', origin: 'https://rapier.website', protocol: 'https:', assign() {}},
		history: {replaceState() {}}, _rapierBootPathAndQuery: () => '/notes',
		navigator: {onLine: true, storage: {getDirectory: async () => ({})}},
		fetch: () => { throw new Error('unexpected fetch'); },
		sessionStorage: {getItem: () => null, setItem() {}, removeItem() {}},
		document: {hidden: false, createElement: t => new El(t), querySelector: () => null, getElementById: id => id === 'notes-sync-overlay' ? overlay : null, addEventListener() {}},
		addEventListener() {}, setTimeout: () => 1, clearTimeout() {},
		showDirectoryPicker: async () => ({}),
		_rapierNotesIsLocked: () => false, _rapierNotesReady: async () => {},
		_rapierNotesStore: {kind: async () => 'persistent', attach() {}, folder: {}},
		_rapierNotesHasStore: () => false, _rapierNotesDir: async () => ({}),
		_rapierNotesFlush: () => (stall ? stalledFlush : Promise.resolve({})),
		_rapierMutationStampIsCurrent: () => true, _rapierNotesStorageKind: async () => 'persistent',
		_rapierIsDirty: () => false, _rapierNotes: {current: 'Note.md', index: {notes: {}}, syncState: {plain: saved}},
		_rapierNotesOpenNote: async () => {}, _rapierNotesAdoptStored: async () => {},
		rapier: {document: {filename: 'Note.md'}}, _rapierNotesFolderChanged: async () => {},
		openDialog() {}, closeDialog() {}, renderSettings() {}, showToast() {},
		_rapierProgressOver: () => ({open: () => ({end() {}}), release() {}}),
	});
	ctx.window = ctx; ctx.top = ctx;
	vm.runInContext(gateSrc + '\n' + syncUiSrc + '\nglobalThis.ui = _rapierNotesSyncUi;', ctx);
	const flush = async (n = 12) => { for (let i = 0; i < n; i++) await new Promise(setImmediate); };

	ctx.ui.open();
	await flush();

	const syncBtn = body.querySelectorAll('button').find(b => b.dataset.syncKey === 'sync');
	assert.ok(syncBtn, `expected sync now button for ${kind}`);

	stall = true;
	syncBtn.click();
	await flush(6);
	assert.equal(ctx.ui.status().busy, true, `${kind} should be busy waiting on _rapierNotesFlush`);

	const stopBtn = body.querySelectorAll('button').find(b => b.dataset.syncKey === 'plain-forget');
	assert.ok(stopBtn, `expected stop syncing button for ${kind} while flushing`);
	assert.equal(stopBtn.disabled, false, `stop syncing must remain pressable for ${kind} while Notes flushes`);
	assert.equal(stopBtn.querySelector('.export-choice__label')?.textContent, 'stop syncing');

	stopBtn.click();
	await flush();
	assert.equal(forgot, 1, `pressing stop syncing during flush forgets ${kind}`);
	finishFlush({});
}

test('Sync sheet keeps Stop syncing pressable while waiting for Notes to flush across OAuth provider, folder, and WebDAV/S3 views', async () => {
	for (const kind of ['github', 'folder', 'webdav']) {
		await verifyStopPressableWhileFlushing(kind);
	}
});

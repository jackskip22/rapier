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
const notesSrc = readFileSync(resolve(repoRoot, 'notes/notes.js'), 'utf8');
const syncUiSrc = readFileSync(resolve(repoRoot, 'notes/sync-ui.js'), 'utf8');
const cssSrc = readFileSync(resolve(repoRoot, 'editor/styles/rapier-source.css'), 'utf8');
const engineSrc = readFileSync(resolve(repoRoot, 'editor/engine.js'), 'utf8');
const gateSrc = engineSrc.slice(engineSrc.indexOf('function _rapierProFeatures()'), engineSrc.indexOf('function _rapierAnnouncementTarget()'));

class El {
	constructor(tag, className = '') {
		this.tagName = tag.toUpperCase();
		this.className = className;
		this.children = [];
		this.listeners = {};
		this.attributes = {};
		this.dataset = {};
		this.style = {};
		this.disabled = false;
		this.hidden = false;
		this.own = '';
		this.classList = {
			add: (...names) => {
				const s = new Set(this.className.split(/\s+/).filter(Boolean));
				for (const n of names) s.add(n);
				this.className = [...s].join(' ');
			},
			remove: (...names) => {
				const drop = new Set(names);
				this.className = this.className.split(/\s+/).filter(n => n && !drop.has(n)).join(' ');
			},
			contains: name => this.className.split(/\s+/).includes(name),
		};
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
	click() { assert.equal(this.disabled, false); for (const fn of this.listeners.click || []) fn({target: this}); }
	focus() {}
	matches(sel) {
		return sel.split(',').some(part => {
			const m = /^([a-z]*)(?:\.([\w-]+))?$/i.exec(part.trim());
			return !!m && (!m[1] || this.tagName === m[1].toUpperCase()) && (!m[2] || this.classList.contains(m[2]));
		});
	}
	querySelectorAll(sel) {
		const out = [];
		const walk = el => { for (const c of el.children) { if (c.matches(sel)) out.push(c); walk(c); } };
		walk(this);
		return out;
	}
	querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
}

function renderSyncBox({plain = null, busy = false}) {
	const start = notesSrc.indexOf('function _rapierNotesSyncFacts()');
	const wear = notesSrc.indexOf('function _rapierNotesSyncBoxWear(b)');
	const end = notesSrc.indexOf('\nfunction ', wear + 1);
	const ctx = vm.createContext({
		_rapierNotesIsApp: () => false,
		_rapierNotes: {syncState: plain ? {plain} : null},
		_rapierNotesSyncUi: {status: () => ({busy})},
		globalThis: {RapierNotesSyncSession: {PROVIDERS: {github: {label: 'GitHub'}}, KEY_PLAIN_LABELS: {webdav: 'WebDAV'}}},
		_rapierNotesEl: (tag, cls, txt = '') => { const e = new El(tag, cls); if (txt) e.textContent = txt; return e; },
		_rapierNotesSyncShown: () => true,
		_rapierNotesBackupWhen: () => '12 Dec 2026, 11:02 pm',
		_rapierNotesModel: () => ({clockWords: () => '11:02 pm'}),
		document: {querySelectorAll: () => []},
	});
	vm.runInContext(notesSrc.slice(start, end), ctx);
	const btn = new El('button', 'settings-action-btn rapier-notes-sync rapier-cloudflare');
	ctx._rapierNotesSyncBoxWear(btn);
	return btn;
}

test('Connecting step says this can take a minute, and main Sync box wears accent color outside Cloudflare, names service, and shows syncing vs tick + synced time', () => {
	assert.ok(/'Sync':\s*'Connecting\. This can take a minute'/.test(syncUiSrc), 'Sync connecting wait says this can take a minute');
	assert.ok(/\.settings-action-btn\.rapier-notes-sync--accent\s*\{[^}]*background:\s*var\(--color-accent\)/.test(cssSrc), 'accent sync class uses --color-accent');

	const disconnected = renderSyncBox({plain: null, busy: false});
	assert.equal(disconnected.classList.contains('rapier-cloudflare'), true);
	assert.equal(disconnected.classList.contains('rapier-notes-sync--accent'), false);
	assert.deepEqual(disconnected.children.map(c => c.textContent), ['sign in with cloudflare']);

	const ghSynced = renderSyncBox({plain: {provider: 'github', syncedAt: 1765551720000}, busy: false});
	assert.equal(ghSynced.classList.contains('rapier-cloudflare'), false);
	assert.equal(ghSynced.classList.contains('rapier-notes-sync--accent'), true);
	assert.equal(ghSynced.children[0].textContent, 'GitHub');
	assert.match(ghSynced.children[1].textContent, /^✓ synced .+11:02 pm$/);

	const ghSyncing = renderSyncBox({plain: {provider: 'github', syncedAt: 1765551720000}, busy: true});
	assert.equal(ghSyncing.classList.contains('rapier-notes-sync--accent'), true);
	assert.deepEqual(ghSyncing.children.map(c => c.textContent), ['GitHub', 'syncing']);

	const cfSynced = renderSyncBox({plain: {provider: 'cloudflare', syncedAt: 1765551720000}, busy: false});
	assert.equal(cfSynced.classList.contains('rapier-cloudflare'), true);
	assert.equal(cfSynced.classList.contains('rapier-notes-sync--accent'), false);
	assert.equal(cfSynced.children[0].textContent, 'Cloudflare');
	assert.match(cfSynced.children[1].textContent, /^✓ synced .+11:02 pm$/);
});

test('Sync runs automatically on note changes while keeping one sync button in a minimal, plain connected sheet', async () => {
	const overlay = new El('div'), body = new El('div', 'notes-sync-body'), close = new El('button', 'notes-sync-close'), heading = new El('h2', 'settings-section__title');
	overlay.append(heading, body, close);
	const saved = {provider: 'github', place: 'Rapier Notes', syncedAt: 1765551720000};
	let scheduledDelay = null;
	const api = {
		WEB_SYNC_PRO: false,
		PROVIDERS: {github: {label: 'GitHub'}},
		OTHER_PROVIDERS: ['github'],
		KEY_PLAIN_PROVIDERS: [],
		KEY_PLAIN_LABELS: {},
		PLAIN_DETAIL: 'This will sync notes and settings in Rapier.',
		isOtherProvider: id => id === 'github',
		providerUsesSignIn: () => true,
		syncAvailability: () => ({ready: false, reason: 'soon'}),
		r2KeyAvailability: () => ({ready: true, reason: ''}),
		providerGate: () => ({ready: true, soon: false, reason: ''}),
		workspaceSignInAvailability: () => ({ready: false, reason: ''}),
		pickerRegistered: () => false,
		plainCorsRule: () => [],
		readSyncState: async () => ({plain: saved}),
		createDeviceStorage: () => ({}),
		createRememberedDevice: () => ({}),
		createProviderSession: () => ({
			inspect: async () => ({authorized: true, hasConnection: true, notice: ''}),
			status: () => ({authorized: true, hasConnection: true, notice: ''}),
			plainSyncNow: async () => ({state: 'synced', attention: [], conflicts: 0}),
			handoffLocal: async () => ({queued: true, state: 'waiting'}),
			plainForget: async () => {},
			signOut: async () => ({}),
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
		addEventListener() {},
		setTimeout: (_fn, ms) => { scheduledDelay = ms; return 1; },
		clearTimeout() {},
		_rapierNotesIsLocked: () => false, _rapierNotesReady: async () => {},
		_rapierNotesStore: {kind: async () => 'persistent', attach() {}, folder: {}},
		_rapierNotesHasStore: () => false, _rapierNotesDir: async () => ({}),
		_rapierNotesFlush: async () => ({}), _rapierMutationStampIsCurrent: () => true, _rapierNotesStorageKind: async () => 'persistent',
		_rapierIsDirty: () => false, _rapierNotes: {current: 'Note.md', index: {notes: {}}, syncState: {plain: saved}},
		_rapierNotesBackupWhen: () => '12 Dec 2026, 11:02 pm',
		_rapierNotesOpenNote: async () => {}, _rapierNotesAdoptStored: async () => {},
		rapier: {document: {filename: 'Note.md'}}, _rapierNotesFolderChanged: async () => {},
		openDialog() {}, closeDialog() {}, renderSettings() {}, showToast() {},
		_rapierProgressOver: () => ({open: () => ({end() {}}), release() {}}),
	});
	ctx.window = ctx; ctx.top = ctx;
	vm.runInContext(gateSrc + '\n' + syncUiSrc + '\nglobalThis.ui = _rapierNotesSyncUi;', ctx);

	ctx.ui.open();
	for (let i = 0; i < 15; i++) await new Promise(setImmediate);

	const paragraphs = body.children.filter(c => c.tagName === 'P').map(p => p.textContent);
	assert.deepEqual(paragraphs, ['GitHub', '✓ synced 12 Dec 2026, 11:02 pm']);

	const choiceButtons = body.querySelectorAll('button.export-choice');
	const labels = choiceButtons.map(b => b.querySelector('.export-choice__label')?.textContent);
	assert.deepEqual(labels, ['sync now', 'stop syncing', 'sign out']);
	for (const btn of choiceButtons) {
		assert.equal(btn.querySelector('.export-choice__description'), null);
	}

	scheduledDelay = null;
	ctx.ui.changed('saved');
	assert.equal(scheduledDelay, 1600);
});

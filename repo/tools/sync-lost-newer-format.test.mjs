// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import {pageProducts} from '../family/products.mjs';
import * as RapierPro from '../family/pro-state.mjs';

const uiSrc = readFileSync(new URL('../notes/sync-ui.js', import.meta.url), 'utf8');
const notesSrc = readFileSync(new URL('../notes/notes.js', import.meta.url), 'utf8');

class Element {
	constructor(tag) {
		this.tagName = tag.toUpperCase(); this.children = []; this.listeners = new Map(); this.attributes = {};
		this.dataset = {}; this.style = {}; this.className = ''; this.value = ''; this.type = ''; this.disabled = false; this.own = '';
	}
	focus() {}
	set textContent(v) { this.own = String(v); this.children = []; }
	get textContent() { return this.own + this.children.map(c => c.textContent).join(''); }
	append(...c) { this.children.push(...c); }
	appendChild(c) { this.children.push(c); return c; }
	replaceChildren(...c) { this.children = c; }
	setAttribute(k, v) { this.attributes[k] = String(v); }
	toggleAttribute(k, f) { const on = f === undefined ? !(k in this.attributes) : !!f; if (on) this.attributes[k] = ''; else delete this.attributes[k]; return on; }
	getAttribute(k) { return this.attributes[k] ?? null; }
	addEventListener(type, fn) { if (!this.listeners.has(type)) this.listeners.set(type, []); this.listeners.get(type).push(fn); }
	click() { for (const fn of this.listeners.get('click') || []) fn({target: this}); }
	matches(sel) {
		return sel.split(',').some(part => {
			const m = /^([a-z]*)(?:\.([\w-]+))?(?:\[type="(\w+)"\])?$/.exec(part.trim());
			return m && (!m[1] || this.tagName === m[1].toUpperCase()) && (!m[2] || this.className.split(/\s+/).includes(m[2])) && (!m[3] || this.type === m[3]);
		});
	}
	querySelectorAll(sel) { return this.children.flatMap(c => [...(c.matches(sel) ? [c] : []), ...c.querySelectorAll(sel)]); }
	querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
}

function mountUi({syncImpl, replicaHolds = {}} = {}) {
	const overlay = new Element('dialog'), body = new Element('div'), close = new Element('button'), heading = new Element('h2');
	body.className = 'notes-sync-body'; close.className = 'notes-sync-close'; heading.className = 'settings-section__title';
	overlay.append(heading, close, body);
	const timers = [];
	let nextTimer = 1;
	const replicaText = JSON.stringify({version: 1, seq: 1, files: {}, base: {}, pending: {}, outcomes: {}, holds: replicaHolds});
	const session = {
		status: () => ({provider: 'cloudflare', authorized: true, hasConnection: true, busy: false, gate: {ready: true}}),
		inspect: async () => {},
		plainPending: async () => ({total: 0}),
		plainSyncNow: syncImpl,
		plainForget: async () => {},
		signOut: async () => ({}),
		conflicts: async () => [],
	};
	const document = {
		hidden: false,
		body: new Element('body'),
		createElement: tag => new Element(tag),
		getElementById: id => (id === 'notes-sync-overlay' ? overlay : null),
		querySelector: () => null,
		addEventListener: () => {},
	};
	const ctx = vm.createContext({
		window: {fetch: async () => {}, open: () => {}},
		document,
		location: {href: 'https://rapier.website/', protocol: 'https:', origin: 'https://rapier.website', hash: '', assign: () => {}},
		history: {replaceState: () => {}},
		sessionStorage: {getItem: () => null, setItem: () => {}, removeItem: () => {}},
		navigator: {onLine: true},
		addEventListener: () => {},
		removeEventListener: () => {},
		URL, URLSearchParams, DOMException, TextDecoder, TextEncoder,
		RapierStorage: {scope: ''},
		RapierProducts: pageProducts(),
		RapierPro,
		RapierPlatform: {environment: {id: 'web', android: false, native: false, ready: () => Promise.resolve()}, pro: {supported: true, state: () => ({unlocked: false})}},
		_rapierNotes: {index: {notes: {}, conflicts: []}, titles: new Map(), locking: false},
		_rapierNotesStore: {kind: async () => 'opfs', folder: {store: {read: async () => null}}, fileReferences: async () => ({attachments: new Map(), recordings: new Map()})},
		_rapierNotesStorageKind: async () => 'opfs',
		_rapierNotesReady: async () => {},
		_rapierNotesFlush: async () => 's1',
		_rapierMutationStampIsCurrent: () => true,
		_rapierIsDirty: () => false,
		_rapierNotesFolderChanged: async () => {},
		_rapierNotesIsLocked: () => false,
		_rapierNotesBytesWords: n => n + ' B',
		_rapierNotesSyncBoxWear: () => {},
		_rapierNotesEl: (tag, cls, txt = '') => { const e = new Element(tag); e.className = cls || ''; if (txt) e.textContent = txt; return e; },
		_rapierNotesInfoBtn: () => new Element('button'),
		_rapierNotesSheetCloseSvg: () => new Element('span'),
		_rapierBootPathAndQuery: () => '/',
		_rapierProgressOver: () => ({open: () => ({set() {}, end() {}}), release() {}}),
		renderSettings: () => {},
		openDialog: el => { el.open = true; },
		closeDialog: el => { el.open = false; },
		showToast: () => {},
		setTimeout: (fn, ms) => { const id = nextTimer++; timers.push({id, fn, ms, cleared: false}); return id; },
		clearTimeout: id => { const t = timers.find(r => r.id === id); if (t) t.cleared = true; },
		Date, Math, Object, Array, Set, Map, Promise, JSON, String, Number, Boolean, RegExp, Error, console,
	});
	ctx.globalThis = ctx; ctx.window = ctx; ctx.top = ctx; ctx.fetch = async () => {};
	ctx.RapierNotesSyncSession = {
		WEB_SYNC_PRO: false,
		PROVIDERS: {cloudflare: {label: 'Cloudflare'}},
		OTHER_PROVIDERS: [],
		KEY_PLAIN_PROVIDERS: ['webdav', 's3'],
		KEY_PLAIN_LABELS: {webdav: 'WebDAV', s3: 'S3'},
		PLAIN_DETAIL: 'plain detail',
		isOtherProvider: () => false,
		providerUsesSignIn: () => true,
		providerGate: () => ({ready: true}),
		syncAvailability: () => ({ready: true}),
		createDeviceStorage: () => ({available: false}),
		createRememberedDevice: () => ({available: false}),
		readSyncState: async () => ({plain: {provider: 'cloudflare', place: 'Rapier Notes', device: 'dev1', replica: {key: 'k', text: replicaText}}}),
		createProviderSession: () => session,
		createPlainKeySession: () => ({busy: () => false, status: async () => ({connection: null, keyHeld: false})}),
	};
	vm.runInContext(uiSrc + '\nglobalThis._rapierNotesSyncUi = _rapierNotesSyncUi;', ctx);
	return {ui: ctx._rapierNotesSyncUi, overlay, body, timers};
}

test('whole-folder newer format shows update Rapier to sync this folder. and pauses automatic 60-second retries', async () => {
	const m = mountUi({
		syncImpl: async () => { throw Object.assign(new Error('newer'), {code: 'newer'}); },
		replicaHolds: {'': 'newer'},
	});
	m.ui.open();
	for (let i = 0; i < 6; i++) await new Promise(setImmediate);
	const syncBtn = m.body.querySelectorAll('button').find(b => b.dataset.syncKey === 'sync');
	assert.ok(syncBtn, 'expected sync now button');
	syncBtn.click();
	for (let i = 0; i < 6; i++) await new Promise(setImmediate);

	assert.match(m.body.textContent, /update rapier to sync this folder\./i);

	m.ui.changed('note-edit');
	const activePolls = m.timers.filter(t => !t.cleared && t.ms >= 1000);
	assert.equal(activePolls.length, 0, 'automatic polling must pause while folder requires a newer Rapier');
});

test('partial .rapier-cards.json newer hold keeps automatic retries alive for ordinary notes and reports accurate words', async () => {
	const m = mountUi({
		syncImpl: async () => ({
			state: 'attention',
			attention: [{name: '.rapier-cards.json', reason: 'newer'}],
			held: [{name: '.rapier-cards.json', why: 'newer'}],
			media: {held: []},
			cards: {held: []},
			conflicts: 0,
		}),
		replicaHolds: {'.rapier-cards.json': 'newer'},
	});
	m.ui.open();
	for (let i = 0; i < 6; i++) await new Promise(setImmediate);
	const syncBtn = m.body.querySelectorAll('button').find(b => b.dataset.syncKey === 'sync');
	syncBtn.click();
	for (let i = 0; i < 6; i++) await new Promise(setImmediate);

	assert.match(m.body.textContent, /notes synced\. update rapier to sync newer card settings\./i);
	const activePolls = m.timers.filter(t => !t.cleared && t.ms >= 1000);
	assert.equal(activePolls.length > 0, true, 'partial card-only newer hold keeps automatic sync alive for plain notes');
});

test('_rapierNotesSyncMark surfaces update rapier to sync when holds include newer', () => {
	const start = notesSrc.indexOf('function _rapierNotesSyncMark(');
	const fnSrc = notesSrc.slice(start, notesSrc.indexOf('\nfunction ', start + 1));
	const replicaText = JSON.stringify({holds: {'.rapier-cards.json': 'newer'}, pending: {}});
	const ctx = vm.createContext({
		_rapierNotes: {syncState: {plain: {provider: 'cloudflare', replica: {text: replicaText}}}, index: {conflicts: []}},
		navigator: {onLine: true},
		JSON, Object, Set,
	});
	vm.runInContext(fnSrc, ctx);
	assert.equal(ctx._rapierNotesSyncMark(), 'update rapier to sync');
});

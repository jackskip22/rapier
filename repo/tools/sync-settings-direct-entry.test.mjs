// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';

import * as RapierPro from '../family/pro-state.mjs';
import {pageProducts} from '../family/products.mjs';
import * as Api from '../notes/sync-api.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const syncUiSource = readFileSync(resolve(repoRoot, 'notes/sync-ui.js'), 'utf8');

class El {
	constructor(tag, className = '') {
		this.tagName = tag.toUpperCase();
		this.id = '';
		this.className = className;
		this.children = [];
		this.parentElement = null;
		this.listeners = {};
		this.attributes = {};
		this.dataset = {};
		this.style = {};
		this.hidden = false;
		this.disabled = false;
		this.type = '';
		this.value = '';
		this.own = '';
	}
	set textContent(v) { this.own = String(v ?? ''); this.children = []; }
	get textContent() { return this.own + this.children.map(c => c.textContent).join(''); }
	append(...nodes) { for (const n of nodes) { if (!n) continue; n.parentElement = this; this.children.push(n); } }
	appendChild(n) { this.append(n); return n; }
	replaceChildren(...nodes) { for (const c of this.children) c.parentElement = null; this.children = []; this.own = ''; this.append(...nodes); }
	setAttribute(k, v) {
		this.attributes[k] = String(v);
		if (k.startsWith('data-')) this.dataset[k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = String(v);
	}
	getAttribute(k) { return this.attributes[k] ?? null; }
	toggleAttribute(k, force) { const next = force === undefined ? !(k in this.attributes) : !!force; if (next) this.attributes[k] = ''; else delete this.attributes[k]; return next; }
	addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
	focus() {}
	matches(selector) {
		return selector.split(',').some(raw => {
			const part = raw.trim();
			if (part.startsWith('#')) return this.id === part.slice(1);
			if (part.startsWith('.')) return this.className.split(/\s+/).includes(part.slice(1));
			const m = /^([a-z]*)(?:\.([\w-]+))?(?:\[([\w-]+)(?:="([^"]*)")?\])?$/i.exec(part);
			if (!m) return false;
			if (m[1] && this.tagName !== m[1].toUpperCase()) return false;
			if (m[2] && !this.className.split(/\s+/).includes(m[2])) return false;
			if (m[3]) {
				const camel = m[3].startsWith('data-') ? m[3].slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase()) : null;
				const actual = this.getAttribute(m[3]) ?? (camel ? this.dataset[camel] : null);
				if (actual == null) return false;
				if (m[4] !== undefined && String(actual) !== m[4]) return false;
			}
			return true;
		});
	}
	querySelectorAll(selector) {
		const out = [];
		const walk = el => { for (const c of el.children) { if (c.matches(selector)) out.push(c); walk(c); } };
		walk(this);
		return out;
	}
	querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
}

function makeHarness({
	icloudReady = Api.providerGate('icloud', {url: 'https://rapier.website/notes', native: false, framed: false}).ready,
	onedriveReady = Api.providerGate('onedrive', {url: 'https://rapier.website/notes', native: false, framed: false}).ready,
	webSyncPro = false,
	webFreeSync = pageProducts().WEB_FREE_SYNC,
	proUnlocked = true,
	directoryPicker = true,
} = {}) {
	const overlay = new El('dialog'), titleEl = new El('h2', 'settings-section__title'), body = new El('div', 'notes-sync-body'), close = new El('button', 'notes-sync-close');
	titleEl.textContent = 'sync';
	overlay.append(titleEl, body, close);
	const assigned = [], proSheets = [], toasts = [], signInStarts = [];
	const customApi = {
		...Api,
		WEB_SYNC_PRO: webSyncPro,
		readSyncState: async () => ({plain: null}),
		providerGate: (id, env, win) => {
			if (id === 'icloud') return icloudReady ? {ready: true, soon: false, reason: ''} : {ready: false, soon: true, reason: 'Sign in with iCloud is coming soon.'};
			if (id === 'onedrive') return onedriveReady ? {ready: true, soon: false, reason: ''} : {ready: false, soon: true, reason: 'Sign in with OneDrive is coming soon.'};
			return Api.providerGate(id, env, win);
		},
		createProviderSession: opts => {
			if (opts.provider === 'onedrive' && onedriveReady) {
				return {
					status: () => ({provider: 'onedrive', authorized: false, hasConnection: false, busy: false, rememberAvailable: true, rememberDevice: false, gate: {ready: true, reason: ''}}),
					inspect: async () => {},
					beginSignIn: async () => {
						signInStarts.push('onedrive');
						return 'https://login.microsoftonline.com/consumers/oauth2/v2.0/authorize?client_id=test-ms';
					},
					cancelSetup: async () => ({revocationPending: false}),
					pause: async () => {},
					lock: async () => {},
				};
			}
			if (opts.provider === 'icloud' && icloudReady) {
				return {
					status: () => ({provider: 'icloud', authorized: false, hasConnection: false, busy: false, rememberAvailable: true, rememberDevice: false, gate: {ready: true, reason: ''}}),
					inspect: async () => {},
					beginSignIn: async () => {
						signInStarts.push('icloud');
						return 'https://idmsa.apple.com/IDMSWebAuth/auth?ckSignInTicket=test-apple';
					},
					cancelSetup: async () => ({revocationPending: false}),
					pause: async () => {},
					lock: async () => {},
				};
			}
			return Api.createProviderSession(opts);
		},
	};
	const products = {...pageProducts(), WEB_FREE_SYNC: Object.freeze([...webFreeSync])};
	const ctx = vm.createContext({
		console, URL, URLSearchParams, DOMException, setTimeout, clearTimeout,
		window: {},
		location: {href: 'https://rapier.website/notes', hash: '', protocol: 'https:', origin: 'https://rapier.website', assign: url => assigned.push(url)},
		history: {replaceState() {}},
		navigator: {onLine: true, userAgent: 'Mozilla/5.0'},
		sessionStorage: {getItem: () => null, setItem() {}, removeItem() {}},
		addEventListener() {}, removeEventListener() {},
		...(directoryPicker ? {showDirectoryPicker: async () => { throw Object.assign(new Error('cancel'), {name: 'AbortError'}); }} : {}),
		document: {
			hidden: false,
			body: new El('body'),
			createElement: tag => new El(tag),
			createElementNS: (_ns, tag) => new El(tag),
			getElementById: id => id === 'notes-sync-overlay' ? overlay : null,
			addEventListener() {},
			querySelector: () => null,
		},
		openDialog() {}, closeDialog() {},
		showToast: (msg, kind) => toasts.push({msg, kind}),
		renderSettings() {},
		_rapierProgressOver: () => ({open: () => ({set() {}, end() {}}), release() {}}),
		RapierStorage: {scope: ''},
		RapierProducts: products,
		RapierPro,
		RapierNotesSyncSession: customApi,
		RapierPlatform: {
			environment: {id: 'web', native: false, network: true},
			pro: {supported: true, state: () => ({unlocked: proUnlocked})},
		},
		_rapierFeatureAllowed: () => proUnlocked,
		_rapierRequireFeature: (feature, detail) => { proSheets.push({feature, ...detail}); return false; },
		_rapierNotesIsLocked: () => false,
		_rapierNotesReady: async () => {},
		_rapierNotesStore: {kind: async () => 'opfs', folder: {}},
		_rapierNotesFlush: async () => 's1',
		_rapierMutationStampIsCurrent: () => true,
		_rapierNotesStorageKind: async () => 'opfs',
		_rapierIsDirty: () => false,
		_rapierNotes: {current: null},
		rapier: {document: {filename: ''}},
		_rapierNotesFolderChanged: async () => {},
		_rapierBootPathAndQuery: () => '/notes',
	});
	ctx.window.top = ctx.window;
	ctx.window.fetch = async () => { throw new Error('unexpected fetch'); };
	vm.runInContext(syncUiSource + '\nglobalThis.__ui = _rapierNotesSyncUi;', ctx);
	return {ui: ctx.__ui, titleEl, body, assigned, proSheets, toasts, signInStarts};
}

const settle = async () => { for (let i = 0; i < 25; i++) await new Promise(r => setImmediate(r)); };

test('Sign in with Apple shows plain iCloud Drive guidance when iCloud registration is off', async () => {
	const h = makeHarness({icloudReady: false, directoryPicker: true});
	h.ui.open({provider: 'icloud'});
	await settle();
	assert.equal(h.titleEl.textContent, 'sync beta', 'heading is sync beta, not cloudflare');
	assert.equal(h.body.querySelector('[data-sync-key="cloudflare"]'), null, 'does not show Sign in with Cloudflare');
	assert.ok(h.body.querySelector('[data-sync-key="plain-folder"]'), 'offers a folder right on the opened sheet for iCloud Drive');
	const alert = h.body.querySelector('[role="alert"]');
	assert.ok(alert && /sign in with apple is coming soon/i.test(alert.textContent), 'explains Sign in with Apple status clearly');
	assert.match(alert.textContent, /icloud drive/i, 'points desktop folder-capable browsers to iCloud Drive via a folder');
	assert.deepEqual(h.assigned, []);
});

test('Sign in with Apple starts CloudKit sign-in immediately in one tap on shipped 1.3.0 config and respects Pro when gated', async () => {
	const locked = makeHarness({icloudReady: true, webSyncPro: true, webFreeSync: ['cloudflare'], proUnlocked: false});
	locked.ui.open({provider: 'icloud'});
	await settle();
	assert.equal(locked.proSheets.length, 1, 'asks for Pro when iCloud is Pro-gated');
	assert.deepEqual(locked.signInStarts, []);
	assert.deepEqual(locked.assigned, [], 'does not redirect before Pro');

	const shipped = makeHarness();
	shipped.ui.open({provider: 'icloud'});
	await settle();
	assert.deepEqual(shipped.signInStarts, ['icloud'], 'starts CloudKit sign-in exactly once');
	assert.equal(shipped.assigned.length, 1, 'redirects directly to Apple IDMSWebAuth once without extra taps');
	assert.match(shipped.assigned[0], /idmsa\.apple\.com\/IDMSWebAuth\/auth/);
});

test('Sign in with Microsoft opens Sync options with OneDrive status when OneDrive registration is off', async () => {
	const h = makeHarness({onedriveReady: false});
	h.ui.open({provider: 'onedrive'});
	await settle();
	assert.equal(h.titleEl.textContent, 'sync beta', 'heading is sync beta, not cloudflare');
	assert.equal(h.body.querySelector('[data-sync-key="cloudflare"]'), null, 'does not show Sign in with Cloudflare');
	const alert = h.body.querySelector('[role="alert"]');
	assert.ok(alert && /sign in with onedrive is coming soon/i.test(alert.textContent), 'shows OneDrive status directly');
	assert.deepEqual(h.assigned, []);
});

test('Sign in with Microsoft starts Microsoft OAuth immediately in one tap on shipped 1.3.0 config and respects Pro when gated', async () => {
	const locked = makeHarness({onedriveReady: true, webSyncPro: true, webFreeSync: ['cloudflare'], proUnlocked: false});
	locked.ui.open({provider: 'onedrive'});
	await settle();
	assert.equal(locked.proSheets.length, 1, 'asks for Pro when OneDrive is Pro-gated');
	assert.deepEqual(locked.signInStarts, []);
	assert.deepEqual(locked.assigned, [], 'does not redirect before Pro');

	const shipped = makeHarness();
	shipped.ui.open({provider: 'onedrive'});
	await settle();
	assert.deepEqual(shipped.signInStarts, ['onedrive'], 'starts Microsoft OAuth sign-in exactly once');
	assert.equal(shipped.assigned.length, 1, 'redirects directly to Microsoft OAuth once without extra taps');
	assert.match(shipped.assigned[0], /login\.microsoftonline\.com/);
});

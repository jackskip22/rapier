// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import * as RapierPro from '../family/pro-state.mjs';
import {pageProducts} from '../family/products.mjs';
import {readICloudRedirect} from '../notes/icloud-auth.mjs';

const platform = readFileSync(new URL('../shell/platform.js', import.meta.url), 'utf8');
const birth = platform.slice(0, platform.indexOf('const _RAPIER_SHARE_MAX_AGE_MS'));
const syncUi = readFileSync(new URL('../notes/sync-ui.js', import.meta.url), 'utf8');
const engine = readFileSync(new URL('../editor/engine.js', import.meta.url), 'utf8');
const gate = engine.slice(engine.indexOf('function _rapierProFeatures()'), engine.indexOf('function _rapierAnnouncementTarget()'));
const consumeFn = engine.slice(engine.indexOf('function _rapierCfConsumeCallback(context)'), engine.indexOf('function _rapierCfToggle('));

class El {
	constructor(tag) {
		this.tagName = tag.toUpperCase(); this.children = []; this.listeners = {}; this.attributes = {};
		this.dataset = {}; this.style = {}; this.className = ''; this.disabled = false; this.own = '';
	}
	set textContent(v) { this.own = String(v ?? ''); this.children = []; }
	get textContent() { return this.own + this.children.map(c => c.textContent).join(''); }
	append(...n) { this.children.push(...n); }
	appendChild(n) { this.children.push(n); return n; }
	replaceChildren(...n) { this.children = n; }
	setAttribute(k, v) { this.attributes[k] = String(v); }
	getAttribute(k) { return this.attributes[k] ?? null; }
	toggleAttribute(k, f) { const on = f === undefined ? !(k in this.attributes) : !!f; if (on) this.attributes[k] = ''; else delete this.attributes[k]; return on; }
	addEventListener(k, fn) { (this.listeners[k] ||= []).push(fn); }
	focus() {}
	matches(sel) {
		return sel.split(',').some(part => {
			const m = /^([a-z]*)(?:\.([\w-]+))?$/i.exec(part.trim());
			return !!m && (!m[1] || this.tagName === m[1].toUpperCase()) && (!m[2] || this.className.split(/\s+/).includes(m[2]));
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

async function runCallbackCase({search, hash, hasPendingICloud = true}) {
	const overlay = new El('div'), body = new El('div'), close = new El('button'), heading = new El('h2');
	body.className = 'notes-sync-body'; close.className = 'notes-sync-close'; heading.className = 'settings-section__title';
	overlay.append(heading, body, close);
	const sessionStore = new Map();
	if (hasPendingICloud) {
		sessionStore.set('rapier:provider:pending', JSON.stringify({
			provider: 'icloud', state: null, verifier: null, at: Date.now(),
			redirectUri: 'https://rapier.website/notes', clientId: 'iCloud.website.rapier', connection: null,
		}));
	}
	let finishedWith = null;
	const api = {
		WEB_SYNC_PRO: false, PROVIDERS: {icloud: {label: 'iCloud'}}, OTHER_PROVIDERS: ['icloud'], OTHER_SYNC: {icloud: {}},
		KEY_PLAIN_PROVIDERS: [], KEY_PLAIN_LABELS: {}, PLAIN_DETAIL: '',
		isOtherProvider: id => id === 'icloud', providerUsesSignIn: () => true,
		syncAvailability: () => ({ready: true, reason: ''}), r2KeyAvailability: () => ({ready: true, reason: ''}),
		providerGate: () => ({ready: true, soon: false, reason: ''}), workspaceSignInAvailability: () => ({ready: false, reason: ''}),
		pickerRegistered: () => false, plainCorsRule: () => [],
		readSyncState: async () => ({}), createDeviceStorage: () => ({}), createRememberedDevice: () => ({}),
		createProviderSession: () => ({
			inspect: async () => ({authorized: false, hasConnection: false, notice: ''}),
			status: () => ({authorized: false, hasConnection: false, notice: ''}),
			cancelSetup: async () => ({revocationPending: false}),
			lock: async () => {},
			finishSignIn: async (rawSearch) => {
				finishedWith = rawSearch;
				try { readICloudRedirect(rawSearch); }
				catch (err) {
					if (err.code === 'denied') sessionStore.delete('rapier:provider:pending');
					throw err;
				}
			},
		}),
	};
	let scrubbed = false;
	const loc = {href: 'https://rapier.website/notes' + search + hash, search, hash, origin: 'https://rapier.website', pathname: '/notes', protocol: 'https:', assign() {}};
	const ctx = vm.createContext({
		URL, URLSearchParams, DOMException, console, RapierProducts: pageProducts(), RapierPro,
		RapierNotesSyncSession: api, RapierStorage: {scope: ''},
		RapierPlatform: {environment: {id: 'web', ready: async () => {}}, pro: {supported: false, state: () => ({unlocked: false})}},
		location: loc,
		history: {state: null, replaceState() { scrubbed = true; loc.hash = ''; }}, _rapierBootPathAndQuery: () => '/notes',
		navigator: {onLine: true, storage: {getDirectory: async () => ({})}},
		fetch: () => { throw new Error('unexpected fetch'); },
		sessionStorage: {getItem: k => sessionStore.get(k) ?? null, setItem: (k, v) => sessionStore.set(k, String(v)), removeItem: k => sessionStore.delete(k)},
		document: {hidden: false, createElement: t => new El(t), querySelector: () => null, getElementById: id => id === 'notes-sync-overlay' ? overlay : null, addEventListener() {}},
		addEventListener() {}, setTimeout: () => 1, clearTimeout() {},
		_rapierNotesIsLocked: () => false, _rapierNotesReady: async () => {},
		_rapierNotesStore: {kind: async () => 'persistent', attach() {}, folder: {}},
		_rapierNotesHasStore: () => false, _rapierNotesDir: async () => ({}),
		_rapierNotesFlush: async () => ({}), _rapierMutationStampIsCurrent: () => true, _rapierNotesStorageKind: async () => 'persistent',
		_rapierIsDirty: () => false, _rapierNotes: {current: 'Note.md', index: {notes: {}}},
		_rapierNotesOpenNote: async () => {}, _rapierNotesAdoptStored: async () => {},
		rapier: {document: {filename: 'Note.md'}}, _rapierNotesFolderChanged: async () => {},
		openDialog(el) { el.open = true; }, closeDialog(el) { el.open = false; }, renderSettings() {}, showToast() {},
		_rapierProgressOver: () => ({open: () => ({end() {}}), release() {}}),
		_rapierPartAvailable: () => true, _rapierPartReady: async () => true,
	});
	ctx.window = ctx; ctx.top = ctx;
	vm.runInContext(birth + '\n' + gate + '\n' + syncUi + '\n' + consumeFn + '\nglobalThis._rapierNotesPart = {sync: _rapierNotesSyncUi}; globalThis.runConsume = _rapierCfConsumeCallback;', ctx);
	ctx.runConsume({search, hash, params: new URLSearchParams(search.replace(/^\?/, ''))});
	for (let i = 0; i < 20; i++) await new Promise(setImmediate);
	return {
		open: !!overlay.open,
		lines: body.children.filter(c => c.tagName === 'P').map(p => p.textContent),
		buttons: body.querySelectorAll('button').map(b => b.textContent),
		pendingLeft: sessionStore.has('rapier:provider:pending'),
		finishedWith,
		scrubbed,
	};
}

test('Apple CloudKit cancel returns carrying ?error= or #error= (without ckError or state) clear pending proof and show one plain line and a way on', async () => {
	const fromQuery = await runCallbackCase({search: '?error=USER_CANCELLED', hash: ''});
	assert.equal(fromQuery.open, true);
	assert.equal(fromQuery.pendingLeft, false);
	assert.deepEqual(fromQuery.lines, ['sign-in was canceled. sign in again when you are ready.']);
	assert.ok(fromQuery.buttons.some(b => /sign in with iCloud/i.test(b)));

	const fromHash = await runCallbackCase({search: '', hash: '#error=access_denied'});
	assert.equal(fromHash.open, true);
	assert.equal(fromHash.pendingLeft, false);
	assert.deepEqual(fromHash.lines, ['sign-in was canceled. sign in again when you are ready.']);
	assert.ok(fromHash.buttons.some(b => /sign in with iCloud/i.test(b)));

	const unsolicited = await runCallbackCase({search: '', hash: '#error=access_denied', hasPendingICloud: false});
	assert.equal(unsolicited.open, false);
	assert.equal(unsolicited.finishedWith, null);
	assert.equal(unsolicited.scrubbed, true);

	const mixedToken = await runCallbackCase({search: '', hash: '#error=access_denied&access_token=evil', hasPendingICloud: true});
	assert.equal(mixedToken.open, false);
	assert.equal(mixedToken.finishedWith, null);
	assert.equal(mixedToken.scrubbed, true);
});

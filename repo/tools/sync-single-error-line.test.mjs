// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import * as RapierPro from '../family/pro-state.mjs';
import {pageProducts} from '../family/products.mjs';

const syncUi = readFileSync(new URL('../notes/sync-ui.js', import.meta.url), 'utf8');
const engine = readFileSync(new URL('../editor/engine.js', import.meta.url), 'utf8');
const gate = engine.slice(engine.indexOf('function _rapierProFeatures()'), engine.indexOf('function _rapierAnnouncementTarget()'));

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

test('Sync sheet renders one plain error line (not both alert message and status notice) when finishSignIn fails a post-exchange check', async () => {
	const overlay = new El('div'), body = new El('div'), close = new El('button'), heading = new El('h2');
	body.className = 'notes-sync-body'; close.className = 'notes-sync-close'; heading.className = 'settings-section__title';
	overlay.append(heading, body, close);
	const sessionStore = new Map([
		['rapier:provider:pending', JSON.stringify({provider: 'github', phase: 'authorize', state: 's'.repeat(43), verifier: 'v'.repeat(43), at: Date.now(), redirectUri: 'https://rapier.website/sync/github', clientId: 'Iv1.test', connection: null})],
		['rapier:github:return', JSON.stringify({callback: 'https://rapier.website/sync/github', search: '?code=abc&state=' + 's'.repeat(43)})],
	]);
	let notice = '';
	const api = {
		WEB_SYNC_PRO: false, PROVIDERS: {github: {label: 'GitHub'}}, OTHER_PROVIDERS: ['github'], OTHER_SYNC: {github: {on: true}},
		KEY_PLAIN_PROVIDERS: [], KEY_PLAIN_LABELS: {}, PLAIN_DETAIL: '',
		isOtherProvider: id => id === 'github', providerUsesSignIn: () => true,
		syncAvailability: () => ({ready: true, reason: ''}), r2KeyAvailability: () => ({ready: true, reason: ''}),
		providerGate: () => ({ready: true, soon: false, reason: ''}), workspaceSignInAvailability: () => ({ready: false, reason: ''}),
		pickerRegistered: () => false, plainCorsRule: () => [],
		readSyncState: async () => ({}), createDeviceStorage: () => ({}), createRememberedDevice: () => ({}),
		createProviderSession: () => ({
			inspect: async () => ({authorized: false, hasConnection: false, notice}),
			status: () => ({authorized: false, hasConnection: false, notice}),
			cancelSetup: async () => ({revocationPending: false}),
			lock: async () => {},
			finishSignIn: async () => {
				notice = 'the app installation must allow only Contents read and write on one selected repository';
				throw Object.assign(new Error(notice), {code: 'permission'});
			},
		}),
	};
	const ctx = vm.createContext({
		URL, URLSearchParams, DOMException, console, RapierProducts: pageProducts(), RapierPro,
		RapierNotesSyncSession: api, RapierStorage: {scope: ''},
		RapierPlatform: {environment: {id: 'web', ready: async () => {}}, pro: {supported: false, state: () => ({unlocked: false})}},
		location: {href: 'https://rapier.website/notes', hash: '', origin: 'https://rapier.website', pathname: '/notes', protocol: 'https:', assign() {}},
		history: {replaceState() {}}, _rapierBootPathAndQuery: () => '/notes',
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
	});
	ctx.window = ctx; ctx.top = ctx;
	vm.runInContext(gate + '\n' + syncUi + '\nglobalThis.ui = _rapierNotesSyncUi;', ctx);
	for (let i = 0; i < 20; i++) await new Promise(setImmediate);
	const lines = body.children.filter(c => c.tagName === 'P');
	assert.equal(lines.length, 1, 'expected exactly 1 plain error line, got: ' + JSON.stringify(lines.map(l => l.textContent)));
	const buttons = body.querySelectorAll('button');
	assert.ok(buttons.some(b => /sign in with GitHub/i.test(b.textContent) && !b.disabled), 'expected way on to sign in again');
});

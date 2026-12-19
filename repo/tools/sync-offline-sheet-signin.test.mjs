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
	click() { for (const fn of this.listeners.click || []) fn({target: this}); }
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

test('Tapping OneDrive or GitHub while offline stays in Rapier Notes with one plain offline line and a way on instead of navigating away', async () => {
	const overlay = new El('div'), body = new El('div'), close = new El('button'), heading = new El('h2');
	body.className = 'notes-sync-body'; close.className = 'notes-sync-close'; heading.className = 'settings-section__title';
	overlay.append(heading, body, close);
	const assigned = [];
	let begunCount = 0;
	const nav = {onLine: true, storage: {getDirectory: async () => ({})}};
	const api = {
		WEB_SYNC_PRO: false,
		PROVIDERS: {onedrive: {label: 'OneDrive'}, github: {label: 'GitHub'}},
		OTHER_PROVIDERS: ['github', 'onedrive'],
		OTHER_SYNC: {onedrive: {}, github: {on: true}},
		KEY_PLAIN_PROVIDERS: [], KEY_PLAIN_LABELS: {}, PLAIN_DETAIL: '',
		isOtherProvider: id => id === 'onedrive' || id === 'github', providerUsesSignIn: () => true,
		syncAvailability: () => ({ready: true, reason: ''}), r2KeyAvailability: () => ({ready: true, reason: ''}),
		providerGate: () => ({ready: true, soon: false, reason: ''}), workspaceSignInAvailability: () => ({ready: false, reason: ''}),
		pickerRegistered: () => false, plainCorsRule: () => [],
		readSyncState: async () => ({}), createDeviceStorage: () => ({}), createRememberedDevice: () => ({}),
		createProviderSession: ({provider}) => ({
			inspect: async () => ({authorized: false, hasConnection: false, notice: ''}),
			status: () => ({authorized: false, hasConnection: false, notice: ''}),
			cancelSetup: async () => ({revocationPending: false}),
			lock: async () => {},
			beginSignIn: async () => {
				begunCount++;
				return provider === 'onedrive' ? 'https://login.microsoftonline.com/consumers/oauth2/v2.0/authorize?x=1' : 'https://github.com/login/oauth/authorize?x=1';
			},
		}),
	};
	const ctx = vm.createContext({
		URL, URLSearchParams, DOMException, console, RapierProducts: pageProducts(), RapierPro,
		RapierNotesSyncSession: api, RapierStorage: {scope: ''},
		RapierPlatform: {environment: {id: 'web', ready: async () => {}}, pro: {supported: false, state: () => ({unlocked: false})}},
		location: {href: 'https://rapier.website/notes', hash: '', origin: 'https://rapier.website', pathname: '/notes', protocol: 'https:', assign: u => assigned.push(u)},
		history: {replaceState() {}}, _rapierBootPathAndQuery: () => '/notes',
		navigator: nav,
		fetch: () => { throw new Error('unexpected fetch'); },
		sessionStorage: {getItem: () => null, setItem() {}, removeItem() {}},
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

	ctx.ui.open({others: true});
	for (let i = 0; i < 15; i++) await new Promise(setImmediate);
	nav.onLine = false;
	const odBtn = body.querySelectorAll('button').find(b => b.dataset.syncKey === 'provider:onedrive');
	assert.ok(odBtn);
	odBtn.click();
	for (let i = 0; i < 20; i++) await new Promise(setImmediate);

	assert.deepEqual(assigned, [], 'must not call location.assign while offline');
	assert.equal(begunCount, 0, 'must not write pending proof while offline');
	const lines = body.children.filter(c => c.tagName === 'P').map(p => p.textContent);
	assert.deepEqual(lines, ['sync is waiting for a connection. your notes are safe here.']);
	assert.ok(body.querySelectorAll('button').some(b => /sign in with OneDrive/i.test(b.textContent) && !b.disabled));

	overlay.open = false;
	await ctx.ui.signIn('github');
	for (let i = 0; i < 20; i++) await new Promise(setImmediate);
	assert.deepEqual(assigned, []);
	assert.equal(overlay.open, true);
	assert.deepEqual(body.children.filter(c => c.tagName === 'P').map(p => p.textContent), ['sync is waiting for a connection. your notes are safe here.']);
});

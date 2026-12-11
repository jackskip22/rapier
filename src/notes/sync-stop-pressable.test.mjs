// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import * as RapierPro from '../family/pro-state.mjs';
import {pageProducts} from '../family/products.mjs';

const syncUi = readFileSync(new URL('./sync-ui.js', import.meta.url), 'utf8');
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
	click() { assert.equal(this.disabled, false); for (const fn of this.listeners.click || []) fn({target: this}); }
	focus() {}
	matches(sel) {
		return sel.split(',').some(part => {
			const m = /^([a-z]*)(?:\.([\w-]+))?(?:\[type="(\w+)"\])?$/i.exec(part.trim());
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

test('stop syncing plain files stays pressable while Sync waits for Notes to finish saving', async () => {
	let finishFlush, stall = false, forgot = 0;
	const stalledFlush = new Promise(resolve => { finishFlush = resolve; });
	const overlay = new El('div'), body = new El('div'), close = new El('button'), heading = new El('h2');
	body.className = 'notes-sync-body'; close.className = 'notes-sync-close'; heading.className = 'settings-section__title';
	overlay.append(heading, body, close);
	let saved = {provider: 'webdav', place: 'Notes'};
	const api = {
		WEB_SYNC_PRO: false, PROVIDERS: {}, OTHER_PROVIDERS: [], PLAIN_DETAIL: '',
		KEY_PLAIN_PROVIDERS: ['webdav', 's3'], KEY_PLAIN_LABELS: {webdav: 'WebDAV', s3: 'S3-compatible storage'},
		providerUsesSignIn: () => false, syncAvailability: () => ({ready: true, reason: ''}),
		r2KeyAvailability: () => ({ready: true, reason: ''}), providerGate: () => ({ready: true, soon: false, reason: ''}),
		workspaceSignInAvailability: () => ({ready: true, reason: ''}), pickerRegistered: () => false, plainCorsRule: () => [],
		createPlainRelay: () => async () => { throw new Error('unexpected relay request'); },
		readSyncState: async () => ({plain: saved}), createDeviceStorage: () => ({}), createRememberedDevice: () => ({}),
		createPlainKeySession: () => ({
			status: async () => ({connection: saved, keyHeld: true}),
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
		fetch: () => { throw new Error('unexpected network request'); },
		sessionStorage: {getItem: () => null, setItem() {}},
		document: {hidden: false, createElement: t => new El(t), querySelector: () => null, getElementById: id => id === 'notes-sync-overlay' ? overlay : null, addEventListener() {}},
		addEventListener() {}, setTimeout: () => 1, clearTimeout() {},
		_rapierNotesIsLocked: () => false, _rapierNotesReady: async () => {},
		_rapierNotesStore: {kind: async () => 'persistent', attach() {}, folder: {}},
		_rapierNotesHasStore: () => false, _rapierNotesDir: async () => ({}),
		_rapierNotesFlush: () => (stall ? stalledFlush : Promise.resolve({})),
		_rapierMutationStampIsCurrent: () => true, _rapierNotesStorageKind: async () => 'persistent',
		_rapierIsDirty: () => false, _rapierNotes: {current: 'Note.md', index: {notes: {}}},
		_rapierNotesOpenNote: async () => {}, _rapierNotesAdoptStored: async () => {},
		rapier: {document: {filename: 'Note.md'}}, _rapierNotesFolderChanged: async () => {},
		openDialog() {}, closeDialog() {}, renderSettings() {}, showToast() {},
		_rapierProgressOver: () => ({open: () => ({end() {}}), release() {}}),
	});
	ctx.window = ctx; ctx.top = ctx;
	vm.runInContext(gate + '\n' + syncUi + '\nglobalThis.ui = _rapierNotesSyncUi;', ctx);
	ctx.ui.open();
	for (let i = 0; i < 10; i++) await new Promise(setImmediate);
	const syncBtn = body.querySelectorAll('button').find(b => b.dataset.syncKey === 'sync');
	assert.ok(syncBtn, 'expected sync now button on saved WebDAV connection');
	stall = true;
	syncBtn.click();
	for (let i = 0; i < 5; i++) await new Promise(setImmediate);
	assert.equal(ctx.ui.status().busy, true);
	const stopBtn = body.querySelectorAll('button').find(b => b.dataset.syncKey === 'plain-forget');
	assert.ok(stopBtn && !stopBtn.disabled);
	stopBtn.click();
	for (let i = 0; i < 10; i++) await new Promise(setImmediate);
	assert.equal(forgot, 1);
	finishFlush({});
});

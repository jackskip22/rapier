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
		this.tagName = tag.toUpperCase();
		this.className = className;
		this.children = [];
		this.listeners = {};
		this.attributes = {};
		this.dataset = {};
		this.style = {};
		this.disabled = false;
		this.own = '';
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

function makeSheetHarness(overrides) {
	const overlay = new El('div'), body = new El('div', 'notes-sync-body'), close = new El('button', 'notes-sync-close'), heading = new El('h2', 'settings-section__title');
	overlay.append(heading, body, close);
	const api = {
		WEB_SYNC_PRO: false,
		PROVIDERS: {onedrive: {label: 'Microsoft'}, github: {label: 'GitHub'}},
		OTHER_PROVIDERS: ['onedrive', 'github'],
		KEY_PLAIN_PROVIDERS: ['webdav', 's3'],
		KEY_PLAIN_LABELS: {webdav: 'WebDAV', s3: 'S3-compatible storage'},
		PLAIN_DETAIL: 'This will sync notes and settings in Rapier.',
		isOtherProvider: id => id !== 'cloudflare',
		providerUsesSignIn: id => ['onedrive', 'github', 'cloudflare'].includes(id),
		syncAvailability: () => ({ready: true, reason: ''}),
		r2KeyAvailability: () => ({ready: true, reason: ''}),
		providerGate: () => ({ready: true, soon: false, reason: ''}),
		workspaceSignInAvailability: () => ({ready: false, reason: ''}),
		pickerRegistered: () => false,
		plainCorsRule: () => [],
		readSyncState: async () => ({}),
		createDeviceStorage: () => ({}),
		createRememberedDevice: () => ({}),
		createPlainKeySession: () => ({status: async () => ({connection: null, keyHeld: false})}),
		...overrides,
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
		_rapierNotesIsLocked: () => false, _rapierNotesReady: async () => {},
		_rapierNotesStore: {kind: async () => 'persistent', attach() {}, folder: {}},
		_rapierNotesHasStore: () => false, _rapierNotesDir: async () => ({}),
		_rapierNotesFlush: async () => ({}), _rapierMutationStampIsCurrent: () => true, _rapierNotesStorageKind: async () => 'persistent',
		_rapierIsDirty: () => false, _rapierNotes: {current: 'Note.md', index: {notes: {}}},
		_rapierNotesOpenNote: async () => {}, _rapierNotesAdoptStored: async () => {},
		rapier: {document: {filename: 'Note.md'}}, _rapierNotesFolderChanged: async () => {},
		openDialog() {}, closeDialog() {}, renderSettings() {}, showToast() {},
		_rapierProgressOver: () => ({open: () => ({end() {}}), release() {}}),
	});
	ctx.window = ctx; ctx.top = ctx;
	vm.runInContext(gateSrc + '\n' + syncUiSrc + '\nglobalThis.ui = _rapierNotesSyncUi;', ctx);
	const flush = async () => { for (let i = 0; i < 15; i++) await new Promise(setImmediate); };
	const buttonLabels = () => body.querySelectorAll('button.export-choice').map(b => b.querySelector('.export-choice__label')?.textContent || b.textContent);
	const failureLines = () => body.children
		.filter(c => c.tagName === 'P' && ['alert', 'status'].includes(c.getAttribute('role')))
		.map(p => p.textContent);
	return {ctx, body, flush, buttonLabels, failureLines};
}

test('Permanent WebDAV conditional-write refusal shows one plain line and a back button to choose another storage (never retry-only)', async () => {
	const h = makeSheetHarness({
		createPlainKeySession: () => ({
			status: async () => ({connection: null, keyHeld: false}),
			connect: async () => { throw Object.assign(new Error('no If-Match'), {code: 'conditional'}); },
		}),
	});
	h.ctx.ui.open({others: true});
	await h.flush();
	const webdavBtn = h.body.querySelectorAll('button').find(b => b.dataset.syncKey === 'plain-key:webdav');
	assert.ok(webdavBtn);
	webdavBtn.click();
	await h.flush();

	const connectBtn = h.body.querySelectorAll('button').find(b => b.dataset.syncKey === 'plain-connect');
	assert.ok(connectBtn);
	connectBtn.click();
	await h.flush();

	assert.deepEqual(h.failureLines(), ['this storage cannot sync safely. choose another. your notes are safe here.']);
	const labels = h.buttonLabels();
	assert.ok(labels.includes('back'), 'must offer back to choose another storage, never a dead-end retry');
	assert.ok(labels.length >= 2, 'never a screen whose only button retries an unsafe storage');
});

test('Expired OAuth sign-in, failed initial provider connect, and pending revocation each show one plain line and a way out', async () => {
	const h1 = makeSheetHarness({
		createProviderSession: () => ({
			inspect: async () => ({authorized: true, hasConnection: false, notice: ''}),
			status: () => ({provider: 'onedrive', authorized: true, hasConnection: false, notice: ''}),
			plainConnect: async () => ({state: 'attention', attention: [{reason: 'quota'}]}),
			signOut: async () => ({}),
		}),
	});
	h1.ctx.ui.open({provider: 'onedrive'});
	await h1.flush();
	const syncBtn = h1.body.querySelectorAll('button').find(b => b.dataset.syncKey === 'plain-connect');
	assert.ok(syncBtn);
	syncBtn.click();
	await h1.flush();
	assert.deepEqual(h1.failureLines(), ['your storage is full. your notes are safe here.']);
	assert.deepEqual(h1.buttonLabels(), ['try again', 'sign out']);

	const saved = {provider: 'onedrive', place: 'Rapier Notes'};
	const h2 = makeSheetHarness({
		readSyncState: async () => ({plain: saved}),
		createProviderSession: () => ({
			inspect: async () => ({authorized: false, hasConnection: true, notice: 'sign in again to keep syncing. your notes are safe here.'}),
			status: () => ({provider: 'onedrive', authorized: false, hasConnection: true, notice: 'sign in again to keep syncing. your notes are safe here.'}),
			plainForget: async () => {},
		}),
	});
	h2.ctx.ui.open();
	await h2.flush();
	assert.deepEqual(h2.failureLines(), ['sign in again to keep syncing. your notes are safe here.']);
	assert.deepEqual(h2.buttonLabels(), ['sign in with Microsoft', 'stop syncing']);

	const h3 = makeSheetHarness({
		createProviderSession: () => ({
			inspect: async () => ({authorized: false, hasConnection: false, revocationPending: true, notice: 'finish removing the previous sign-in before signing in again.'}),
			status: () => ({provider: 'github', authorized: false, hasConnection: false, revocationPending: true, notice: 'finish removing the previous sign-in before signing in again.'}),
			beginSignIn: async () => { throw Object.assign(new Error('revoke'), {code: 'revoke'}); },
			signOut: async () => ({}),
		}),
	});
	h3.ctx.ui.open({provider: 'github'});
	await h3.flush();
	assert.deepEqual(h3.failureLines(), ['finish removing the previous sign-in before signing in again.']);
	assert.deepEqual(h3.buttonLabels(), ['remove access again', 'back']);
});

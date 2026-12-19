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
const read = rel => readFileSync(resolve(repoRoot, rel), 'utf8');
const syncUiSrc = read('notes/sync-ui.js');
const engineSrc = read('editor/engine.js');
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
	click() { assert.equal(this.disabled, false); for (const fn of this.listeners.click || []) fn({target: this}); }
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

test('R2 storage guard is on by default in Worker and Android, and can be turned off only after the notice and a confirm', async () => {
	const worker = read('workspace/sync-sqlite-worker.mjs');
	assert.ok(/ADD COLUMN guard_on INTEGER NOT NULL DEFAULT 1/.test(worker), 'Worker defaults R2 guard_on to 1');
	assert.ok(/if \(guard\.guard_on && \(guard\.stored \+ value\.byteLength > R2_GUARD\.bytes \|\| guard\.class_a \+ 1 > R2_GUARD\.classA\)\) throw fail\('r2_free_limit_reached', 507\)/.test(worker));
	assert.ok(/UPDATE r2_state SET guard_on=\? WHERE id=1/.test(worker), 'Worker exposes guardOn switch');

	const androidScreen = read('android-sync/src/main/java/app/rapier/sync/PlainSetupScreen.kt');
	assert.ok(/R2 limit on/.test(androidScreen) && /Turn limit off/.test(androidScreen) && /Keep limit on/.test(androidScreen), 'Android PlainSetupScreen has R2 limit switch and confirm');
	assert.ok(/R2_NOTICE/.test(androidScreen), 'Android PlainSetupScreen shows R2_NOTICE before turning limit off');

	const overlay = new El('div'), body = new El('div', 'notes-sync-body'), close = new El('button', 'notes-sync-close'), heading = new El('h2', 'settings-section__title');
	overlay.append(heading, body, close);
	const saved = {provider: 'cloudflare', place: 'Rapier Notes', syncedAt: 1765551720000};
	let storageState = {doUsedBytes: 500_000_000, doLimitBytes: 4 * 1024 * 1024 * 1024, r2Enabled: true, r2GuardOn: true, r2UsedBytes: 100_000_000};
	const calls = [];
	const api = {
		WEB_SYNC_PRO: false, PROVIDERS: {}, OTHER_PROVIDERS: [], KEY_PLAIN_PROVIDERS: [], KEY_PLAIN_LABELS: {}, PLAIN_DETAIL: '',
		isOtherProvider: () => false, providerUsesSignIn: () => true,
		syncAvailability: () => ({ready: true, reason: ''}), r2KeyAvailability: () => ({ready: true, reason: ''}),
		providerGate: () => ({ready: true, soon: false, reason: ''}), workspaceSignInAvailability: () => ({ready: false, reason: ''}),
		pickerRegistered: () => false, plainCorsRule: () => [],
		readSyncState: async () => ({plain: saved}), createDeviceStorage: () => ({}), createRememberedDevice: () => ({}),
		createProviderSession: () => ({
			inspect: async () => ({authorized: true, hasConnection: true, notice: ''}),
			status: () => ({provider: 'cloudflare', authorized: true, hasConnection: true, notice: ''}),
			cloudflareStorage: async () => ({...storageState}),
			configureCloudflareStorage: async ({guardOn}) => {
				calls.push(guardOn);
				storageState = {...storageState, r2GuardOn: guardOn};
				return {...storageState};
			},
			plainForget: async () => {}, signOut: async () => ({}), conflicts: async () => [],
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
		_rapierNotesIsLocked: () => false, _rapierNotesReady: async () => {},
		_rapierNotesStore: {kind: async () => 'persistent', attach() {}, folder: {}},
		_rapierNotesHasStore: () => false, _rapierNotesDir: async () => ({}),
		_rapierNotesFlush: async () => ({}), _rapierMutationStampIsCurrent: () => true, _rapierNotesStorageKind: async () => 'persistent',
		_rapierIsDirty: () => false, _rapierNotes: {current: 'Note.md', index: {notes: {}}, syncState: {plain: saved}},
		_rapierNotesOpenNote: async () => {}, _rapierNotesAdoptStored: async () => {},
		rapier: {document: {filename: 'Note.md'}}, _rapierNotesFolderChanged: async () => {},
		openDialog() {}, closeDialog() {}, renderSettings() {}, showToast() {},
		_rapierProgressOver: () => ({open: () => ({end() {}}), release() {}}),
	});
	ctx.window = ctx; ctx.top = ctx;
	vm.runInContext(gateSrc + '\n' + syncUiSrc + '\nglobalThis.ui = _rapierNotesSyncUi;', ctx);
	const flush = async () => { for (let i = 0; i < 15; i++) await new Promise(setImmediate); };

	ctx.ui.open();
	await flush();

	const limitBtn = body.querySelectorAll('button').find(b => b.dataset.syncKey === 'r2-limit');
	assert.ok(limitBtn);
	assert.equal(limitBtn.querySelector('.export-choice__label')?.textContent, 'r2 limit on');

	limitBtn.click();
	await flush();
	assert.deepEqual(calls, [], 'must not disable R2 guard before notice and confirm');
	const paragraphs = body.children.filter(c => c.tagName === 'P').map(p => p.textContent).join(' ');
	assert.match(paragraphs, /Without the limit R2 can pass its free tier and Cloudflare can charge your card\./);
	assert.match(paragraphs, /Our guard keeps R2 inside its free tier as well as we can\./);

	const turnOffBtn = body.querySelectorAll('button').find(b => b.dataset.syncKey === 'r2-limit-off');
	const keepOnBtn = body.querySelectorAll('button').find(b => b.dataset.syncKey === 'r2-limit-keep');
	assert.ok(turnOffBtn && keepOnBtn);

	turnOffBtn.click();
	await flush();
	assert.deepEqual(calls, [false]);
	const afterOffBtn = body.querySelectorAll('button').find(b => b.dataset.syncKey === 'r2-limit');
	assert.equal(afterOffBtn.querySelector('.export-choice__label')?.textContent, 'r2 limit off');

	afterOffBtn.click();
	await flush();
	assert.deepEqual(calls, [false, true]);
});

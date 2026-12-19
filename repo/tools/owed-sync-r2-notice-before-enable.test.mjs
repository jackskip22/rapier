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

const EXPECTED_NOTICE = 'Our guard keeps R2 inside its free tier as well as we can. We cannot promise you will never be charged. R2 is the one part of a Cloudflare account that can charge a card. Cloudflare spending limits cover Workers and Durable Objects only. R2 has budget alerts by email.';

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

test('R2 more-storage step shows the exact billing and Cloudflare limits notice before turning R2 on (website and Android)', async () => {
	const cfSetupKt = read('android-sync/src/main/java/app/rapier/sync/CloudflareSetup.kt');
	const screenKt = read('android-sync/src/main/java/app/rapier/sync/PlainSetupScreen.kt');
	assert.ok(cfSetupKt.includes(`const val R2_NOTICE = "${EXPECTED_NOTICE}"`), 'Android CloudflareSetup.R2_NOTICE matches exact words');
	const noticeIdx = screenKt.indexOf('label(CloudflareSetup.R2_NOTICE, into = chosen)', screenKt.indexOf('More storage with R2'));
	const turnOnIdx = screenKt.indexOf('choice("Turn on R2"', screenKt.indexOf('More storage with R2'));
	assert.ok(noticeIdx > 0 && turnOnIdx > noticeIdx, 'Android PlainSetupScreen displays R2_NOTICE before Turn on R2');

	const overlay = new El('div'), body = new El('div', 'notes-sync-body'), close = new El('button', 'notes-sync-close'), heading = new El('h2', 'settings-section__title');
	overlay.append(heading, body, close);
	const saved = {provider: 'cloudflare', place: 'Rapier Notes', syncedAt: 1765551720000};
	const signInCalls = [];
	let assignedUrl = '';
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
			cloudflareStorage: async () => ({doUsedBytes: 500_000_000, doLimitBytes: 4 * 1024 * 1024 * 1024, r2Enabled: false, r2GuardOn: true, r2UsedBytes: 0}),
			beginSignIn: async opts => { signInCalls.push(opts); return 'https://dash.cloudflare.com/oauth2/auth?r2=1'; },
			plainForget: async () => {}, signOut: async () => ({}), conflicts: async () => [],
		}),
	};
	const ctx = vm.createContext({
		URL, URLSearchParams, DOMException, console, RapierProducts: pageProducts(), RapierPro,
		RapierNotesSyncSession: api, RapierStorage: {scope: ''},
		RapierPlatform: {environment: {id: 'web', ready: async () => {}}, pro: {supported: false, state: () => ({unlocked: false})}},
		location: {href: 'https://rapier.website/notes', hash: '', origin: 'https://rapier.website', protocol: 'https:', assign(u) { assignedUrl = u; }},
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

	const moreBtn = body.querySelectorAll('button').find(b => b.dataset.syncKey === 'r2-more');
	assert.ok(moreBtn, 'shows more storage with r2 button when R2 is off');
	assert.equal(signInCalls.length, 0);

	moreBtn.click();
	await flush();
	assert.equal(signInCalls.length, 0, 'opening R2 step must show notice before starting R2 sign-in');
	const paragraphs = body.children.filter(c => c.tagName === 'P').map(p => p.textContent);
	assert.ok(paragraphs.includes(EXPECTED_NOTICE), 'exact R2 notice is shown before R2 turns on');

	const enableBtn = body.querySelectorAll('button').find(b => b.dataset.syncKey === 'r2-enable');
	const cancelBtn = body.querySelectorAll('button').find(b => b.dataset.syncKey === 'r2-cancel');
	assert.ok(enableBtn && cancelBtn);

	enableBtn.click();
	await flush();
	assert.equal(signInCalls.length, 1);
	assert.equal(signInCalls[0]?.r2, true);
	assert.equal(assignedUrl, 'https://dash.cloudflare.com/oauth2/auth?r2=1');
});

// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';

import {declarations} from './check-satellite-support.mjs';
import * as RapierPro from '../family/pro-state.mjs';
import {nativeProduct, pageProducts} from '../family/products.mjs';
import * as Api from '../notes/sync-api.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const uiHtml = readFileSync(resolve(repoRoot, 'editor/ui.html'), 'utf8');
const css = readFileSync(resolve(repoRoot, 'editor/styles/rapier-source.css'), 'utf8');
const doorSource = readFileSync(resolve(repoRoot, 'notes/door.js'), 'utf8');
const notesSource = readFileSync(resolve(repoRoot, 'notes/notes.js'), 'utf8');
const engineSource = readFileSync(resolve(repoRoot, 'editor/engine.js'), 'utf8');
const syncUiSource = readFileSync(resolve(repoRoot, 'notes/sync-ui.js'), 'utf8');

const OWNER_LINE = 'You can sync with Cloudflare, Apple, Microsoft, GitHub and more for free on rapier.website';

const ANDROID_PRODUCT = nativeProduct('android', 'rapier');
const proReceipt = unlocked => ({
	app: ANDROID_PRODUCT.app,
	product: ANDROID_PRODUCT.product,
	revision: 1,
	state: unlocked ? 'unlocked' : 'locked',
	ownership: unlocked ? 'owned' : 'absent',
	message: '',
});

class FakeClassList {
	constructor(el) { this.el = el; }
	_list() { return this.el.className ? this.el.className.trim().split(/\s+/).filter(Boolean) : []; }
	add(...names) { const s = new Set(this._list()); for (const n of names) if (n) s.add(n); this.el.className = [...s].join(' '); }
	remove(...names) { const drop = new Set(names); this.el.className = this._list().filter(n => !drop.has(n)).join(' '); }
	contains(name) { return this._list().includes(name); }
	toggle(name, force) { const has = this.contains(name); const next = force === undefined ? !has : !!force; if (next) this.add(name); else this.remove(name); return next; }
}

class El {
	constructor(tag, className = '') {
		this.tagName = tag.toUpperCase();
		this.id = '';
		this.className = className;
		this.classList = new FakeClassList(this);
		this.children = [];
		this.parentElement = null;
		this.listeners = {};
		this.attributes = {};
		this.dataset = {};
		this.style = {};
		this.hidden = false;
		this.disabled = false;
		this.type = '';
		this.own = '';
	}
	set textContent(v) { this.own = String(v ?? ''); this.children = []; }
	get textContent() { return this.own + this.children.map(c => c.textContent).join(''); }
	append(...nodes) { for (const n of nodes) { if (!n) continue; n.parentElement = this; this.children.push(n); } }
	appendChild(n) { this.append(n); return n; }
	prepend(...nodes) { for (const n of [...nodes].reverse()) { if (!n) continue; n.parentElement = this; this.children.unshift(n); } }
	replaceChildren(...nodes) { for (const c of this.children) c.parentElement = null; this.children = []; this.own = ''; this.append(...nodes); }
	setAttribute(k, v) {
		this.attributes[k] = String(v);
		if (k.startsWith('data-')) this.dataset[k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = String(v);
	}
	getAttribute(k) { return this.attributes[k] ?? null; }
	toggleAttribute(k, force) { const next = force === undefined ? !(k in this.attributes) : !!force; if (next) this.attributes[k] = ''; else delete this.attributes[k]; return next; }
	addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
	focus() {}
	cloneNode() { const c = new El(this.tagName, this.className); c.own = this.own; return c; }
	matches(selector) {
		return selector.split(',').some(raw => {
			const part = raw.trim();
			if (part.startsWith('#')) return this.id === part.slice(1);
			const m = /^([a-z]*)(?:\.([\w-]+))?(?:\[([\w-]+)(?:="([^"]*)")?\])?$/i.exec(part);
			if (!m) return false;
			if (m[1] && this.tagName !== m[1].toUpperCase()) return false;
			if (m[2] && !this.classList.contains(m[2])) return false;
			if (m[3]) {
				const camel = m[3].startsWith('data-') ? m[3].slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase()) : null;
				const actual = this.getAttribute(m[3]) ?? (camel ? this.dataset[camel] : null);
				if (actual == null) return false;
				if (m[4] !== undefined && String(actual) !== m[4]) return false;
			}
			return true;
		});
	}
	closest(selector) { for (let cur = this; cur; cur = cur.parentElement) if (cur.matches(selector)) return cur; return null; }
	querySelectorAll(selector) {
		const out = [];
		const walk = el => { for (const c of el.children) { if (c.matches(selector)) out.push(c); walk(c); } };
		walk(this);
		return out;
	}
	querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
}

function makeMainSettingsDom() {
	const root = new El('div');
	const section = new El('div'); section.id = 'settings-notes-section';
	const openBtn = new El('button', 'settings-action-btn'); openBtn.id = 'notes-open-btn'; openBtn.setAttribute('data-action', 'notes-open'); openBtn.hidden = true; openBtn.textContent = 'open';
	const cf = new El('button', 'settings-action-btn rapier-notes-sync rapier-cloudflare'); cf.id = 'notes-sync-btn'; cf.setAttribute('data-action', 'notes-sync'); cf.hidden = true; cf.textContent = 'SIGN IN WITH CLOUDFLARE';
	const apple = new El('button', 'settings-action-btn rapier-apple'); apple.id = 'notes-sync-apple-btn'; apple.setAttribute('data-action', 'notes-sync-apple'); apple.hidden = true; apple.append(new El('svg', 'rapier-apple__logo')); apple.own = 'SIGN IN WITH APPLE';
	const ms = new El('button', 'settings-action-btn rapier-microsoft'); ms.id = 'notes-sync-microsoft-btn'; ms.setAttribute('data-action', 'notes-sync-microsoft'); ms.hidden = true; ms.append(new El('svg', 'rapier-microsoft__logo')); ms.own = 'SIGN IN WITH MICROSOFT';
	const other = new El('button', 'settings-action-btn rapier-notes-sync-other'); other.id = 'notes-sync-other-btn'; other.setAttribute('data-action', 'notes-sync-other'); other.hidden = true; other.textContent = 'other sync options';
	section.append(openBtn, cf, apple, ms, other);
	root.append(section);
	return {root, section, buttons: {cf, apple, ms, other}};
}

function extractFeatureCopyFn() {
	const start = engineSource.indexOf('const _rapierUiPro = {');
	const end = engineSource.indexOf('\n// The website\'s restore fields', start);
	assert.ok(start > 0 && end > start, 'found _rapierUiPro in editor/engine.js');
	return engineSource.slice(start, end);
}

function runSettingsRealm({platformId = 'android', proSupported = platformId === 'android', proUnlocked = false, syncState = undefined} = {}) {
	const dom = makeMainSettingsDom();
	const docListeners = {};
	const seen = {proSheets: [], syncOpens: 0, companionOpens: 0, cfToggles: [], partLoads: [], toasts: [], settingsClosed: 0};
	const byId = new Map([
		['settings-notes-section', dom.section],
		['notes-sync-btn', dom.buttons.cf],
		['notes-sync-apple-btn', dom.buttons.apple],
		['notes-sync-microsoft-btn', dom.buttons.ms],
		['notes-sync-other-btn', dom.buttons.other],
	]);
	const settingsOverlay = new El('dialog', 'settings-overlay open');
	const proGateFns = declarations(engineSource, [
		'_rapierProFeatures', '_rapierProUnlocked', '_rapierFeatureAllowedForPlatform', '_rapierFeatureAllowed', '_rapierRequireFeature',
	]);
	const doorFns = declarations(doorSource, ['_rapierSyncOffHere', '_rapierSyncGrey', '_rapierNotesSyncReachable', '_rapierNotesShowDoors']) +
		'\nglobalThis._rapierSyncGrey = _rapierSyncGrey;';
	const notesFns = declarations(notesSource, [
		'_rapierNotesEl', '_rapierNotesIsApp', '_rapierNotesSyncShown', '_rapierNotesIsLocked',
		'_rapierNotesSyncFacts', '_rapierNotesSyncBox', '_rapierNotesSyncMark', '_rapierNotesSyncMarkWear',
		'_rapierNotesSyncBoxWear', '_rapierNotesSyncPress',
	]);
	const platform = {
		environment: {id: platformId, android: platformId === 'android', native: platformId === 'android', network: platformId !== 'android'},
		pro: proSupported
			? {supported: true, state: () => (platformId === 'web' ? {unlocked: proUnlocked} : proReceipt(proUnlocked))}
			: {supported: false},
	};
	const ctx = vm.createContext({
		console, Intl, Date, Set, Map, URL, URLSearchParams,
		RapierProducts: pageProducts(),
		RapierPro,
		RapierPlatform: platform,
		navigator: {onLine: true},
		document: {
			getElementById: id => byId.get(id) || null,
			createElement: tag => new El(tag),
			querySelector: sel => sel === '#notes-sync-apple-btn svg' ? dom.buttons.apple.children[0] : sel === '#notes-sync-microsoft-btn svg' ? dom.buttons.ms.children[0] : dom.root.querySelector(sel),
			querySelectorAll: sel => dom.root.querySelectorAll(sel),
			addEventListener(type, fn) { (docListeners[type] ||= []).push(fn); },
		},
		_rapierPartAvailable: () => true,
		_rapierPartReady: async name => { seen.partLoads.push(name); return true; },
		_rapierPaints: () => true,
		_rapierEmbed: {active: false},
		_rapierNotesPart: null,
		_rapierNotes: {syncState, surface: null, index: null},
		_rapierNotesBackupWhen: () => '9 Dec 2026, 10:19',
		_rapierUi: {refs: {settingsOverlay}},
		closeDialog: el => { if (el === settingsOverlay) seen.settingsClosed++; },
		showToast: (msg, kind) => seen.toasts.push({msg, kind}),
		_rapierCfToggle: opts => seen.cfToggles.push(opts),
		_rapierNotesSyncUi: {open: () => { seen.syncOpens++; }, status: () => ({connected: !!syncState?.plain})},
		_rapierUiSyncOpen: () => { seen.companionOpens++; },
		_rapierUiOpenProSheet: detail => {
			ctx._rapierUiPro.feature = detail.feature;
			seen.proSheets.push({...detail, copy: ctx._rapierUiPro.featureCopy()});
			return true;
		},
	});
	ctx.window = ctx;
	ctx.self = ctx;
	ctx.top = ctx;
	vm.runInContext(
		proGateFns + '\n' + extractFeatureCopyFn() + '\nglobalThis._rapierUiPro = _rapierUiPro;\n' +
		'let _rapierNotesDoorsShown = false;\n' + doorFns + '\n' + notesFns,
		ctx
	);
	return {ctx, dom, seen};
}

test('ui.html and rapier-source.css lay out the four Sync buttons in website order and look', () => {
	const cfIdx = uiHtml.indexOf('id="notes-sync-btn"');
	const appleIdx = uiHtml.indexOf('id="notes-sync-apple-btn"');
	const msIdx = uiHtml.indexOf('id="notes-sync-microsoft-btn"');
	const otherIdx = uiHtml.indexOf('id="notes-sync-other-btn"');
	assert.ok(appleIdx > 0 && msIdx > appleIdx && cfIdx > msIdx && otherIdx > cfIdx,
		'four Sync buttons stand in exact order: Apple, Microsoft, Cloudflare, other sync options');
	assert.match(uiHtml, /id="notes-sync-apple-btn"[^>]*data-action="notes-sync-apple"[^>]*hidden><svg class="rapier-apple__logo"/);
	assert.match(uiHtml, /id="notes-sync-microsoft-btn"[^>]*data-action="notes-sync-microsoft"[^>]*hidden><svg class="rapier-microsoft__logo"/);
	assert.match(css, /\.settings-action-btn\.rapier-cloudflare[^{]*\{background:#f38020;color:#fff\}/);
	assert.match(css, /\.settings-action-btn\.rapier-apple\{background:#000;color:#fff;gap:var\(--space-2\)\}/);
	assert.match(css, /\.settings-action-btn\.rapier-microsoft\{background:#fff;color:#171717;gap:var\(--space-2\)\}/);
	assert.match(css, /\.settings-action-btn\.rapier-notes-sync-other\{background:#3a3a3a;color:#fff\}/);
	assert.match(css, /body\.light \.settings-action-btn\.rapier-notes-sync-other\{background:#d4d4d4;color:#000\}/);
});

const greyedOnAndroid = (name, btn) => {
	assert.equal(btn.hidden, false, name + ' is shown on Android');
	assert.equal(btn.disabled, true, name + ' is disabled on Android');
	assert.equal(btn.getAttribute('aria-disabled'), 'true', name + ' says it is disabled');
	assert.equal(btn.style.opacity, '.45', name + ' wears the website\'s faded look on Android');
};

for (const proUnlocked of [false, true]) test(`on Android ${proUnlocked ? 'with' : 'without'} Pro, all four Sync buttons are shown greyed out and a tap does nothing`, () => {
	const {ctx, dom, seen} = runSettingsRealm({platformId: 'android', proSupported: true, proUnlocked, syncState: null});
	ctx._rapierNotesShowDoors();
	const {cf, apple, ms, other} = dom.buttons;
	const four = [['Cloudflare', cf], ['Apple', apple], ['Microsoft', ms], ['other sync options', other]];
	for (const [name, btn] of four) greyedOnAndroid(name, btn);
	ctx._rapierNotesSyncBoxWear();
	for (const [name, btn] of four) greyedOnAndroid(name, btn);
	assert.equal(cf.textContent.toLowerCase(), 'sign in with cloudflare', 'primary Android box says Sign in with Cloudflare');
	for (const opts of [{}, {provider: 'icloud'}, {provider: 'onedrive'}, {others: true}]) ctx._rapierNotesSyncPress(opts);
	assert.deepEqual(seen.proSheets, [], 'no Pro popup from a Sync button on Android');
	assert.equal(seen.syncOpens, 0, 'the Sync sheet never opens on Android');
	assert.equal(seen.companionOpens, 0, 'Rapier Sync is never asked on Android');
	assert.deepEqual(seen.cfToggles, [], 'website OAuth flow never runs on Android');
	assert.equal(seen.settingsClosed, 0, 'a tap leaves Settings as it was');
	ctx._rapierNotes.syncState = undefined;
	ctx._rapierNotesSyncBoxWear();
	for (const [name, btn] of four) greyedOnAndroid(name, btn);
});

test('inside sync-ui.js on Android without Pro, choices are not greyed out and open Pro popup without syncing', async () => {
	const overlay = new El('div'), body = new El('div'), close = new El('button');
	body.className = 'notes-sync-body'; close.className = 'notes-sync-close'; overlay.append(body, close);
	const proSheets = [], transportCalls = [];
	const ctx = vm.createContext({
		console, URL, URLSearchParams, DOMException, setTimeout, clearTimeout,
		window: {}, location: {href: 'https://appassets.androidplatform.net/rapier.html', hash: '', protocol: 'https:', origin: 'https://appassets.androidplatform.net', assign() {}},
		history: {replaceState() {}}, navigator: {onLine: true}, sessionStorage: {getItem: () => null, setItem() {}, removeItem() {}},
		addEventListener() {}, removeEventListener() {},
		document: {hidden: false, createElement: tag => new El(tag), createElementNS: (_ns, tag) => new El(tag), getElementById: id => id === 'notes-sync-overlay' ? overlay : null, addEventListener() {}, querySelector: () => null},
		openDialog() {}, closeDialog() {}, showToast() {}, renderSettings() {},
		_rapierProgressOver: () => ({open: () => ({set() {}, end() {}}), release() {}}),
		RapierStorage: {scope: ''}, RapierProducts: pageProducts(), RapierPro,
		RapierNotesSyncSession: {...Api, readSyncState: async () => ({plain: {provider: 'companion', place: 'dest'}})},
		RapierPlatform: {
			environment: {id: 'android', android: true},
			pro: {supported: true, state: () => proReceipt(false)},
			host: {syncTransport: async op => { transportCalls.push(op); return {state: 'ready', listing: false}; }},
		},
		_rapierFeatureAllowed: () => false,
		_rapierRequireFeature: (feature, detail) => { proSheets.push({feature, ...detail}); return false; },
		_rapierNotesIsLocked: () => false,
		_rapierNotesReady: async () => {},
		_rapierNotesStore: {kind: async () => 'native', folder: {}},
		_rapierNotesFlush: async () => ({}), _rapierMutationStampIsCurrent: () => true,
		_rapierNotesStorageKind: async () => 'native', _rapierIsDirty: () => false,
		_rapierNotes: {current: null}, rapier: {document: {filename: ''}},
		_rapierNotesFolderChanged: async () => {}, _rapierBootPathAndQuery: () => '/',
	});
	ctx.window.top = ctx.window;
	vm.runInContext(syncUiSource + '\nglobalThis.__ui = _rapierNotesSyncUi;', ctx);
	ctx.__ui.open();
	for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r));
	const syncBtn = body.querySelectorAll('button').find(b => b.dataset.syncKey === 'sync');
	assert.ok(syncBtn, 'saved companion connection shows sync button');
	assert.notEqual(syncBtn.style.opacity, '.45', 'Android sync button is not greyed out');
	for (const fn of syncBtn.listeners.click || []) fn({target: syncBtn});
	assert.deepEqual(proSheets, [{feature: 'sync', source: 'notes-sync'}], 'tapping sync button without Pro opens Pro popup');
	assert.deepEqual(transportCalls, [], 'nothing reaches Rapier Sync without Pro');
});

test('the website shows all four Sync buttons and its Pro copy names the Sync choices that ship', () => {
	const {ctx, dom, seen} = runSettingsRealm({platformId: 'web', proSupported: true, proUnlocked: false, syncState: null});
	ctx._rapierNotesShowDoors();
	ctx._rapierNotesSyncBoxWear();
	assert.equal(dom.buttons.cf.hidden, false, 'website keeps Cloudflare button');
	assert.equal(dom.buttons.other.hidden, false, 'website keeps other sync options');
	assert.equal(dom.buttons.apple.hidden, false, 'website shows the Apple button');
	assert.equal(dom.buttons.ms.hidden, false, 'website shows the Microsoft button');

	ctx._rapierUiPro.feature = 'sync';
	const webCopy = ctx._rapierUiPro.featureCopy();
	assert.ok(!webCopy.includes(OWNER_LINE), 'website Pro popup does not show the Android website-free line');
	assert.ok(!/coming soon/i.test(webCopy), 'website Pro popup no longer promises coming-soon sync');
	assert.equal(webCopy, 'Sync with Cloudflare, Apple, Microsoft, GitHub or your own storage is part of Rapier Pro. The lifetime Pro purchase is $5, paid once, and helps to support development of Rapier. It adds:');

	ctx._rapierNotesSyncPress();
	assert.deepEqual(seen.proSheets, [], 'website Cloudflare tap does not ask Pro');
	assert.equal(seen.cfToggles.length, 1, 'website Cloudflare tap goes on to _rapierCfToggle');
});

test('Notes Settings panel paints all four Sync buttons in order on Android and on the web', () => {
	const paintSrc = declarations(doorSource, ['_rapierSyncOffHere', '_rapierSyncGrey']) + '\nglobalThis._rapierSyncGrey = _rapierSyncGrey;\n' + declarations(notesSource, [
		'_rapierNotesEl', '_rapierNotesIsApp', '_rapierNotesSyncShown', '_rapierNotesIsLocked',
		'_rapierNotesSyncFacts', '_rapierNotesSyncBox', '_rapierNotesSyncMark', '_rapierNotesSyncMarkWear',
		'_rapierNotesSyncBoxWear', '_rapierNotesSettingsPaint',
	]);
	const runPaint = platformId => {
		const dom = makeMainSettingsDom();
		const panel = new El('div', 'settings-panel'); panel.id = 'rapier-notes-settings-panel';
		const panelBody = new El('div', 'settings-panel__body'); panel.append(panelBody);
		const overlay = new El('dialog'); overlay.append(panel);
		dom.root.append(overlay);
		const ctx = vm.createContext({
			console, Intl, Date, Set, Map,
			RapierPlatform: {environment: {id: platformId, android: platformId === 'android', native: platformId === 'android', network: platformId !== 'android'}, host: {}},
			RapierPreferences: {read: () => 'half'},
			RAPIER_NOTES_SORT_ORDER: [['edited', 'Edited']],
			document: {
				querySelector: sel => sel === '#notes-sync-apple-btn svg' ? dom.buttons.apple.children[0] : sel === '#notes-sync-microsoft-btn svg' ? dom.buttons.ms.children[0] : dom.root.querySelector(sel),
				querySelectorAll: sel => dom.root.querySelectorAll(sel),
				createElement: tag => new El(tag),
			},
			_rapierNotes: {settingsEl: overlay, syncState: null, surface: null, index: {notes: {}}},
			_rapierNotesStore: {native: platformId === 'android'},
			_rapierNotesKeepFocus: () => () => {},
			_rapierNotesSettingsFirstRow: () => new El('div'),
			_rapierNotesSettingsTitle: word => new El('div', 'settings-section__title'),
			_rapierNotesSettingsBorrow: () => {},
			renderSwitch: () => {},
		});
		vm.runInContext(paintSrc + '\n_rapierNotesSettingsPaint();', ctx);
		return panelBody.querySelectorAll('button').filter(b => ['sync', 'sync-apple', 'sync-microsoft', 'sync-other'].includes(b.dataset.notesAct));
	};

	const androidBtns = runPaint('android');
	assert.deepEqual(androidBtns.map(b => b.dataset.notesAct), ['sync-apple', 'sync-microsoft', 'sync', 'sync-other']);
	for (const b of androidBtns) greyedOnAndroid('Android Notes Settings ' + b.dataset.notesAct, b);
	assert.ok(androidBtns[0].querySelector('svg'), 'Apple button carries cloned logo');
	assert.ok(androidBtns[1].querySelector('svg'), 'Microsoft button carries cloned logo');
	assert.equal(androidBtns[2].textContent.toLowerCase(), 'sign in with cloudflare');

	const webBtns = runPaint('web');
	assert.deepEqual(webBtns.map(b => [b.dataset.notesAct, b.hidden, b.disabled]), [
		['sync-apple', false, false],
		['sync-microsoft', false, false],
		['sync', false, false],
		['sync-other', false, false],
	]);
});


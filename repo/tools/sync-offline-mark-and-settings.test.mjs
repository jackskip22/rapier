// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import * as Api from '../notes/sync-api.mjs';
import * as Integrity from '../notes/integrity.mjs';
import {listProviders} from '../notes/cloud-providers.mjs';
import {providerAvailability} from '../notes/sync-provider-session.mjs';
import {functionSource, SOURCE_ROOT} from './witnesses/_export-source-lib.mjs';
import {owned, memoryDevice, pendingStorage} from './witnesses/_notes-rig.mjs';
import {otherWorld, WEBDAV_FIXTURE} from './witnesses/_other-storage-fakes.mjs';

const REGISTRATIONS = Object.freeze({
	github: Object.freeze({on: false}),
	drive: Object.freeze({clientId: '', redirectUri: 'https://rapier.website/notes'}),
	onedrive: Object.freeze({clientId: '', redirectUri: 'https://rapier.website/notes'}),
	dropbox: Object.freeze({clientId: '', redirectUri: 'https://rapier.website/notes'}),
});

class El {
	constructor(tag = 'div', className = '', text = '') {
		this.tagName = tag.toUpperCase();
		this.className = className;
		this.own = String(text || '');
		this.children = [];
		this.listeners = {};
		this.attributes = {};
		this.dataset = {};
		this.style = {};
		this.value = '';
		this.disabled = false;
		this.hidden = false;
		this.type = '';
		this.classList = {
			add: () => {},
			remove: () => {},
			contains: () => false,
		};
	}
	set textContent(v) { this.own = String(v ?? ''); this.children = []; }
	get textContent() { return this.own + this.children.map(c => c.textContent).join(''); }
	append(...nodes) { this.children.push(...nodes); }
	appendChild(node) { this.children.push(node); return node; }
	replaceChildren(...nodes) { this.children = nodes; }
	setAttribute(k, v) { this.attributes[k] = String(v); }
	getAttribute(k) { return this.attributes[k] ?? null; }
	toggleAttribute(k, force) {
		const next = force === undefined ? !(k in this.attributes) : !!force;
		if (next) this.attributes[k] = ''; else delete this.attributes[k];
		return next;
	}
	addEventListener(k, fn) { (this.listeners[k] ||= []).push(fn); }
	click() { if (!this.disabled) for (const fn of this.listeners.click || []) fn({target: this}); }
	focus() {}
	querySelectorAll(selector) {
		const out = [];
		const match = el => selector.split(',').some(part => {
			const s = part.trim();
			const attr = /^\[data-sync-key="([^"]+)"\]$/.exec(s);
			if (attr) return el.dataset?.syncKey === attr[1];
			const m = /^([a-z]*)(?:\.([\w-]+))?$/.exec(s);
			return m && (!m[1] || el.tagName === m[1].toUpperCase()) && (!m[2] || el.className.split(/\s+/).includes(m[2]));
		});
		const walk = el => { for (const c of el.children) { if (match(c)) out.push(c); walk(c); } };
		walk(this);
		return out;
	}
	querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
}

test('offline website saves refresh Notes syncState, show "offline, saved here" on the Sync mark, and let connected Notes settings open Sync offline', async t => {
	const sheetSource = await readFile(new URL('../notes/sync-ui.js', import.meta.url), 'utf8');
	const notesSlice = [
		'_rapierNotesIsApp',
		'_rapierNotesIsLocked',
		'_rapierNotesSyncFacts',
		'_rapierNotesSyncMark',
		'_rapierNotesSyncMarkWear',
		'_rapierNotesSyncBoxWear',
		'_rapierNotesSyncPress',
	].map(name => functionSource(SOURCE_ROOT, 'notes/notes.js', name)).join('\n') + "\nif (typeof addEventListener === 'function') { addEventListener('online', () => _rapierNotesSyncMarkWear()); addEventListener('offline', () => _rapierNotesSyncMarkWear()); }";

	const row = owned('offline-mark-web');
	t.after(() => row.folder.close());
	const world = otherWorld();
	const listed = listProviders(REGISTRATIONS);
	const devices = new Map();
	const getDevice = scope => { if (!devices.has(scope)) devices.set(scope, memoryDevice()); return devices.get(scope); };

	let online = true;
	const nav = {get onLine() { return online; }};
	const toasts = [];
	let sheetOpens = 0;

	const markButton = new El('button');
	markButton.hidden = true;
	const syncBoxButton = new El('button', 'rapier-notes-sync');

	const state = {
		current: null,
		syncState: {},
		index: {notes: {}, sections: [], conflicts: []},
		titles: new Map(),
		surface: {querySelector: sel => sel === '[data-notes-act="sync-mark"]' ? markButton : null},
	};
	const store = {
		folder: row.folder,
		bytes: row.folder.store,
		kind: async () => 'persistent',
		fileReferences: () => row.folder.fileReferences(),
	};
	const refreshFolder = async () => {
		const snap = await row.folder.read({syncState: true});
		state.index = snap.index;
		state.syncState = snap.syncState ?? {};
		context._rapierNotesSyncBoxWear();
	};

	const sessionApi = {
		...Api,
		WEB_SYNC_PRO: false,
		OTHER_SYNC: REGISTRATIONS,
		OTHER_PROVIDERS: Object.freeze(Object.keys(Api.PROVIDERS)),
		syncAvailability: () => ({ready: true, reason: ''}),
		providerGate: (id, env) => providerAvailability(id, {environment: env, registration: REGISTRATIONS[id], listed}),
		createDeviceStorage: ({scope}) => getDevice(scope),
		createPlainRelay: () => (url, init) => {
			if (!online) return Promise.reject(new TypeError('Failed to fetch'));
			return world.fetch(url, init);
		},
	};

	const overlay = new El('dialog'), body = new El('div', 'notes-sync-body'), closeBtn = new El('button', 'notes-sync-close'), heading = new El('h2', 'settings-section__title');
	overlay.append(body, closeBtn, heading);
	const win = {fetch: (url, init) => online ? world.fetch(url, init) : Promise.reject(new TypeError('Failed to fetch'))};
	win.top = win;
	const listeners = {};

	const context = vm.createContext({
		console, crypto: webcrypto, URL, URLSearchParams, Headers, Request, Response, DOMException,
		TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, AbortController, atob, btoa, structuredClone, queueMicrotask,
		Object, JSON, Set, Number, String, Array, Map, Promise, Error, TypeError,
		window: win,
		location: {href: 'https://rapier.website/notes', origin: 'https://rapier.website', protocol: 'https:', pathname: '/notes', search: '', hash: '', assign() {}},
		history: {replaceState() {}},
		navigator: nav,
		sessionStorage: pendingStorage(),
		addEventListener(name, fn) { (listeners[name] ||= []).push(fn); },
		removeEventListener() {},
		document: {
			hidden: false,
			addEventListener() {},
			createElement: tag => new El(tag),
			querySelector: () => null,
			querySelectorAll: sel => sel === '.rapier-notes-sync' ? [syncBoxButton] : [],
			getElementById: id => id === 'notes-sync-overlay' ? overlay : null,
		},
		setTimeout: (fn, delay) => delay >= 1500 ? {delay, fn} : setTimeout(fn, delay),
		clearTimeout: () => {},
		openDialog() { sheetOpens++; },
		closeDialog() {},
		renderSettings() {},
		showToast: msg => toasts.push(msg),
		_rapierProgressOver: () => ({open: () => ({end() {}}), release() {}}),
		_rapierNotesEl: (tag, cls, txt) => new El(tag, cls, txt),
		_rapierNotesSyncShown: () => true,
		_rapierNotesBackupWhen: () => '6 Dec 2026, 9:00',
		_rapierNotesModel: () => ({clockWords: () => '9:00'}),
		_rapierUi: null,
		_rapierCfToggle: opts => context.__ui.open(opts),
		RapierNotesSyncSession: sessionApi,
		RapierNotesIntegrity: Integrity,
		RapierStorage: {scope: '/offline-mark'},
		RapierProducts: {WEB_FREE_SYNC: Object.freeze(['cloudflare', 'github', 'webdav', 's3'])},
		RapierPlatform: {environment: {id: 'web'}, pro: {supported: false}, host: {}},
		_rapierFeatureAllowed: () => true,
		_rapierRequireFeature: () => true,
		_rapierBootPathAndQuery: () => '/notes',
		_rapierNotes: state,
		_rapierNotesStore: store,
		_rapierNotesReady: refreshFolder,
		_rapierNotesFolderChanged: refreshFolder,
		_rapierNotesAdoptStored: refreshFolder,
		_rapierNotesBytesWords: n => n + ' B',
		_rapierNotesFlush: async () => ({}),
		_rapierMutationStampIsCurrent: () => true,
		_rapierNotesStorageKind: async () => 'persistent',
		_rapierIsDirty: () => false,
		rapier: {document: {filename: ''}},
	});
	context.globalThis = context;
	vm.runInContext(notesSlice + '\n' + sheetSource + '\n;globalThis.__ui = _rapierNotesSyncUi;', context);

	const settle = async () => {
		for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r));
		while (context.__ui.status().busy) await new Promise(r => setImmediate(r));
		for (let i = 0; i < 6; i++) await new Promise(r => setImmediate(r));
	};

	online = false;
	context._rapierNotesSyncPress();
	assert.deepEqual(toasts, ['You’re offline.']);
	assert.equal(sheetOpens, 0);
	toasts.length = 0;

	online = true;
	await row.folder.create('# Field\n\nInitial synced note.\n', 'Field.md');
	await refreshFolder();
	context.__ui.open({others: true});
	await settle();
	body.querySelector('[data-sync-key="plain-key:webdav"]').click();
	await settle();
	const inputs = body.querySelectorAll('input');
	inputs[0].value = WEBDAV_FIXTURE.endpoint;
	inputs[1].value = WEBDAV_FIXTURE.username;
	inputs[2].value = WEBDAV_FIXTURE.password;
	inputs[3].value = 'Notes';
	body.querySelector('[data-sync-key="plain-connect"]').click();
	await settle();
	closeBtn.click();
	await settle();

	assert.equal(context.__ui.status().connected, true);
	assert.equal(markButton.hidden ? '' : markButton.textContent, '', 'settled sync shows no Sync mark');

	online = false;
	for (const fn of listeners.offline || []) fn();
	assert.equal(markButton.hidden ? '' : markButton.textContent, '', 'going offline with no unsynced edits still shows no Sync mark');

	const created = await row.folder.create('# Offline memo\n\nSaved on phone without signal.\n', 'Offline-memo.md');
	state.index = created.index;
	context.__ui.changed('saved');
	await settle();

	assert.equal(markButton.hidden ? '' : markButton.textContent, 'offline, saved here',
		'saving a note offline on the website must refresh syncState and show "offline, saved here" on the Sync mark');

	const opensBefore = sheetOpens;
	context._rapierNotesSyncPress();
	await settle();
	assert.equal(toasts.length, 0, 'connected Sync press while offline must not block with toast');
	assert.equal(sheetOpens, opensBefore + 1, 'connected Sync press while offline must open the Sync sheet');
	assert.ok(body.querySelector('[data-sync-key="plain-forget"]'), 'stop syncing plain files is reachable while offline');
	closeBtn.click();
	await settle();

	online = true;
	for (const fn of listeners.online || []) fn();
	assert.equal(markButton.hidden ? '' : markButton.textContent, '', 'once back online, changes in flight are not shown as stuck offline');
	const synced = await context.__ui.syncNow();
	assert.equal(synced.complete, true);
	assert.equal(markButton.hidden ? '' : markButton.textContent, '');
});

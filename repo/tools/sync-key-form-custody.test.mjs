// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import * as Api from '../notes/sync-api.mjs';
import * as Integrity from '../notes/integrity.mjs';
import * as QR from '../notes/qr-code.mjs';
import {listProviders} from '../notes/cloud-providers.mjs';
import {providerAvailability} from '../notes/sync-provider-session.mjs';
import {owned, memoryDevice, pendingStorage} from './witnesses/_notes-rig.mjs';
import {S3_FIXTURE, WEBDAV_FIXTURE, otherWorld} from './witnesses/_other-storage-fakes.mjs';

const REGISTRATIONS = Object.freeze({
	github: Object.freeze({on: false}),
	drive: Object.freeze({clientId: 'drive-client.apps.googleusercontent.com', redirectUri: 'https://rapier.website/notes'}),
	onedrive: Object.freeze({clientId: '', redirectUri: 'https://rapier.website/notes'}),
	dropbox: Object.freeze({clientId: '', redirectUri: 'https://rapier.website/notes'}),
});

class SheetEl {
	constructor(tag = 'div') {
		this.tagName = tag.toUpperCase();
		this.children = [];
		this.listeners = {};
		this.attributes = {};
		this.dataset = {};
		this.style = {};
		this.className = '';
		this.value = '';
		this.own = '';
		this.disabled = false;
		this.type = '';
	}
	set textContent(v) { this.own = String(v); this.children = []; }
	get textContent() { return this.own + this.children.map(c => c.textContent).join(''); }
	append(...nodes) { this.children.push(...nodes); }
	replaceChildren(...nodes) { this.children = nodes; }
	setAttribute(k, v) { this.attributes[k] = String(v); }
	getAttribute(k) { return this.attributes[k] ?? null; }
	toggleAttribute(k, force) { const next = force === undefined ? !(k in this.attributes) : !!force; if (next) this.attributes[k] = ''; else delete this.attributes[k]; return next; }
	addEventListener(k, fn) { (this.listeners[k] ||= []).push(fn); }
	dispatch(k, detail = {}) { for (const fn of this.listeners[k] || []) fn({target: this, ...detail}); }
	click() { if (!this.disabled) this.dispatch('click'); }
	focus() {}
	contains(node) { return node === this || this.children.some(c => typeof c.contains === 'function' && c.contains(node)); }
	querySelectorAll(selector) {
		const out = [];
		const match = el => selector.split(',').some(part => {
			const m = /^([a-z]*)(?:\.([\w-]+))?(?:\[type="(\w+)"\])?$/.exec(part.trim());
			return m && (!m[1] || el.tagName === m[1].toUpperCase()) && (!m[2] || el.className.split(/\s+/).includes(m[2])) && (!m[3] || el.type === m[3]);
		});
		const walk = el => { for (const c of el.children) { if (match(c)) out.push(c); walk(c); } };
		walk(this);
		return out;
	}
	querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
}

async function createHarness({row, fetchFn, readSyncStateOverride = null}) {
	const sheetSource = await readFile(new URL('../notes/sync-ui.js', import.meta.url), 'utf8');
	const copied = [], notices = [];
	const docListeners = {};
	const listed = listProviders(REGISTRATIONS);
	const devices = new Map();
	const getDevice = scope => { if (!devices.has(scope)) devices.set(scope, memoryDevice()); return devices.get(scope); };
	const sessionApi = {
		...Api,
		...QR,
		WEB_SYNC_PRO: false,
		OTHER_SYNC: REGISTRATIONS,
		OTHER_PROVIDERS: Object.freeze(Object.keys(Api.PROVIDERS)),
		syncAvailability: () => ({ready: true, reason: ''}),
		providerGate: (id, env) => providerAvailability(id, {environment: env, registration: REGISTRATIONS[id], listed}),
		createDeviceStorage: ({scope}) => getDevice(scope),
		createPlainRelay: () => fetchFn,
		...(readSyncStateOverride ? {readSyncState: readSyncStateOverride} : {}),
	};
	const overlay = new SheetEl('div'), body = new SheetEl('div'), closeBtn = new SheetEl('button'), heading = new SheetEl('p');
	body.className = 'notes-sync-body'; closeBtn.className = 'notes-sync-close'; heading.className = 'settings-section__title';
	overlay.append(body, closeBtn, heading);
	const state = {current: null, index: {notes: {}, sections: []}, titles: new Map()};
	const refreshNotes = async () => { state.index = (await row.folder.read()).index; };
	const store = {folder: row.folder, bytes: row.folder.store, kind: async () => 'persistent', fileReferences: () => row.folder.fileReferences()};
	const location = {href: 'https://rapier.website/notes', origin: 'https://rapier.website', protocol: 'https:', pathname: '/notes', search: '', hash: '', assign() {}};
	const doc = {
		hidden: false,
		body: new SheetEl('body'),
		addEventListener(k, fn) { (docListeners[k] ||= []).push(fn); },
		dispatch(k) { for (const fn of docListeners[k] || []) fn(); },
		createElement: tag => new SheetEl(tag),
		importNode: n => n,
		querySelector: () => null,
		getElementById: id => id === 'notes-sync-overlay' ? overlay : null,
	};
	const win = {fetch: fetchFn}; win.top = win;
	const context = vm.createContext({
		console, crypto: webcrypto, URL, URLSearchParams, Headers, Request, Response, DOMException,
		TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, AbortController, atob, btoa, structuredClone, queueMicrotask,
		DOMParser: class { parseFromString() { return {documentElement: new SheetEl('svg')}; } },
		window: win,
		location,
		history: {replaceState: (_s, _t, url) => { location.hash = String(url).includes('#') ? String(url).slice(String(url).indexOf('#')) : ''; }},
		navigator: {onLine: true, clipboard: {writeText: async text => { copied.push(text); }}},
		sessionStorage: pendingStorage(),
		addEventListener() {}, removeEventListener() {},
		document: doc,
		setTimeout: (fn, delay) => delay >= 1500 ? {delay, fn} : setTimeout(fn, delay),
		clearTimeout: () => {},
		openDialog(el) { el.open = true; },
		closeDialog(el) { el.open = false; },
		renderSettings() {},
		showToast: msg => notices.push(msg),
		_rapierProgressOver: () => ({open: () => ({set() {}, end() {}}), release() {}}),
		RapierNotesSyncSession: sessionApi,
		RapierNotesIntegrity: Integrity,
		RapierStorage: {scope: '/key-form-custody'},
		RapierProducts: {WEB_FREE_SYNC: Object.freeze(['cloudflare'])},
		RapierPlatform: {environment: {id: 'web'}, pro: {supported: true, state: () => ({unlocked: true})}, host: {}},
		_rapierFeatureAllowed: () => true,
		_rapierRequireFeature: () => true,
		_rapierBootPathAndQuery: () => '/notes',
		_rapierNotes: state,
		_rapierNotesStore: store,
		_rapierNotesIsLocked: () => false,
		_rapierNotesReady: refreshNotes,
		_rapierNotesFolderChanged: refreshNotes,
		_rapierNotesAdoptStored: refreshNotes,
		_rapierNotesBytesWords: n => n + ' B',
		_rapierNotesSyncBoxWear() {},
		_rapierNotesFlush: async () => ({}),
		_rapierMutationStampIsCurrent: () => true,
		_rapierNotesStorageKind: async () => 'persistent',
		_rapierIsDirty: () => false,
		rapier: {document: {filename: ''}},
	});
	vm.runInContext(sheetSource + '\n;globalThis.__ui = _rapierNotesSyncUi;', context);
	const settle = async () => {
		for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r));
		while (context.__ui.status().busy) await new Promise(r => setImmediate(r));
		for (let i = 0; i < 6; i++) await new Promise(r => setImmediate(r));
	};
	const findField = labelText => {
		for (const lbl of body.querySelectorAll('label.export-choice')) {
			const span = lbl.children.find(c => c.className === 'export-choice__label');
			if (span?.textContent === labelText) return lbl.children.find(c => c.tagName === 'INPUT') || null;
		}
		return null;
	};
	const setField = (labelText, val) => {
		const input = findField(labelText);
		assert.ok(input, `missing input "${labelText}"`);
		input.value = val;
		input.dispatch('input', {inputType: 'insertText'});
		return input;
	};
	return {ui: context.__ui, body, overlay, closeBtn, doc, location, copied, notices, settle, findField, setField};
}

test('typed-key setup keeps typed password across copy-cors, remember-this-device, and tab return, and zeros it on submit, back, close, and lock', async t => {
	const world = otherWorld();
	const row = owned('key-secret-repaint');
	t.after(() => row.folder.close());
	await row.folder.create('# First\n\nBody.\n', 'First.md');

	const h = await createHarness({row, fetchFn: world.fetch});
	h.ui.open({others: true});
	await h.settle();
	h.body.querySelectorAll('button').find(b => b.dataset.syncKey === 'plain-key:s3').click();
	await h.settle();

	const otherRadio = h.body.querySelectorAll('button').find(b => b.dataset.value === 'other');
	otherRadio.click();
	await h.settle();

	h.setField('endpoint', S3_FIXTURE.endpoint);
	h.setField('bucket', S3_FIXTURE.bucket);
	h.setField('region', S3_FIXTURE.region);
	h.setField('access key id', S3_FIXTURE.accessKeyId);
	h.setField('secret access key', S3_FIXTURE.secretAccessKey);
	h.setField('folder name', 'Vault');

	h.body.querySelectorAll('button').find(b => b.dataset.syncKey === 'copy-cors').click();
	await h.settle();
	assert.equal(h.findField('secret access key')?.value, S3_FIXTURE.secretAccessKey, 'copy-cors wiped typed secret access key');

	const rememberSwitch = h.body.querySelectorAll('button').find(b => b.getAttribute('role') === 'switch');
	assert.ok(rememberSwitch, 'expected remember this device switch');
	rememberSwitch.click();
	await h.settle();
	assert.equal(h.findField('secret access key')?.value, S3_FIXTURE.secretAccessKey, 'remember-this-device toggle wiped typed secret access key');

	h.doc.hidden = false;
	h.doc.dispatch('visibilitychange');
	await h.settle();
	assert.equal(h.findField('secret access key')?.value, S3_FIXTURE.secretAccessKey, 'visibilitychange wiped typed secret access key');

	h.body.querySelectorAll('button').find(b => b.dataset.syncKey === 'back').click();
	await h.settle();
	h.body.querySelectorAll('button').find(b => b.dataset.syncKey === 'plain-key:s3').click();
	await h.settle();
	assert.equal(h.findField('secret access key')?.value, '', 'back did not clear typed secret access key');

	h.setField('secret access key', S3_FIXTURE.secretAccessKey);
	h.closeBtn.click();
	await h.settle();
	h.ui.open({others: true});
	await h.settle();
	h.body.querySelectorAll('button').find(b => b.dataset.syncKey === 'plain-key:s3').click();
	await h.settle();
	assert.equal(h.findField('secret access key')?.value, '', 'close() did not clear typed secret access key');

	h.body.querySelectorAll('button').find(b => b.dataset.value === 'other').click();
	await h.settle();
	h.setField('endpoint', S3_FIXTURE.endpoint);
	h.setField('bucket', S3_FIXTURE.bucket);
	h.setField('region', S3_FIXTURE.region);
	h.setField('access key id', S3_FIXTURE.accessKeyId);
	h.setField('secret access key', S3_FIXTURE.secretAccessKey);
	h.setField('folder name', 'Vault');
	h.body.querySelectorAll('button').find(b => b.getAttribute('role') === 'switch').click();
	await h.settle();
	h.body.querySelectorAll('button').find(b => b.dataset.syncKey === 'plain-connect').click();
	await h.settle();
	assert.ok(h.body.querySelectorAll('button').some(b => b.dataset.syncKey === 'sync'), 'connect plain files failed after toggling remember this device');
	assert.equal(h.body.querySelectorAll('input[type="password"]').length, 0, 'connected keyHeld view must not show password input');

	await h.ui.lock();
	await h.settle();
	assert.equal(h.findField('secret access key')?.value ?? '', '');
});

test('#join= disables inputs while reading saved state and shows the active connection stop button when already syncing', async t => {
	const world = otherWorld();
	const row = owned('join-already-connected');
	t.after(() => row.folder.close());
	await row.folder.create('# Existing\n\nKeep me.\n', 'Existing.md');

	const first = await createHarness({row, fetchFn: world.fetch});
	first.ui.open({others: true});
	await first.settle();
	first.body.querySelectorAll('button').find(b => b.dataset.syncKey === 'plain-key:webdav').click();
	await first.settle();
	first.setField('webdav address', WEBDAV_FIXTURE.endpoint);
	first.setField('user name', WEBDAV_FIXTURE.username);
	first.setField('app password', WEBDAV_FIXTURE.password);
	first.setField('folder name', 'Current Vault');
	first.body.querySelectorAll('button').find(b => b.dataset.syncKey === 'plain-connect').click();
	await first.settle();
	assert.ok(first.body.querySelectorAll('button').some(b => b.dataset.syncKey === 'plain-forget'));

	let releaseRead;
	const gate = new Promise(resolve => { releaseRead = resolve; });
	const cold = await createHarness({
		row,
		fetchFn: world.fetch,
		readSyncStateOverride: async folder => { await gate; return Api.readSyncState(folder); },
	});
	const joinUrl = QR.encodeJoinPayload({
		provider: 's3',
		place: 'Other Team Bucket',
		settings: {endpoint: S3_FIXTURE.endpoint, bucket: S3_FIXTURE.bucket, region: S3_FIXTURE.region, accessKeyId: S3_FIXTURE.accessKeyId},
	});
	const hash = joinUrl.slice(joinUrl.indexOf('#join='));
	cold.location.hash = hash;
	cold.ui.consume({hash, params: new URLSearchParams()});
	await new Promise(r => setImmediate(r));

	const earlyInputs = cold.body.querySelectorAll('input');
	assert.ok(earlyInputs.length > 0);
	assert.equal(earlyInputs.every(el => el.disabled === true), true, 'inputs must be disabled while #join= reads saved state');

	releaseRead();
	await cold.settle();

	const alerts = cold.body.querySelectorAll('p').filter(p => p.getAttribute('role') === 'alert').map(p => p.textContent);
	assert.deepEqual(alerts, ['stop syncing the current folder first before connecting another.']);
	assert.equal(cold.body.querySelectorAll('button').some(b => b.dataset.syncKey === 'plain-forget'), true, 'active connection stop button must be shown');
	assert.equal(cold.body.querySelectorAll('button').some(b => b.dataset.syncKey === 'plain-connect'), false, 'new join connect button must not replace active connection');
});

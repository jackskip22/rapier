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
import {otherWorld, S3_FIXTURE, WEBDAV_FIXTURE} from './witnesses/_other-storage-fakes.mjs';
import {owned, memoryDevice, pendingStorage} from './witnesses/_notes-rig.mjs';

const REGISTRATIONS = Object.freeze({
	github: Object.freeze({on: false}),
	drive: Object.freeze({clientId: '', redirectUri: 'https://rapier.website/notes'}),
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

async function mountSheet({row, fetchFn}) {
	const sheetSource = await readFile(new URL('../notes/sync-ui.js', import.meta.url), 'utf8');
	const devices = new Map();
	const getDevice = scope => { if (!devices.has(scope)) devices.set(scope, memoryDevice()); return devices.get(scope); };
	const listed = listProviders(REGISTRATIONS);
	const sessionApi = {
		...Api,
		WEB_SYNC_PRO: false,
		OTHER_SYNC: REGISTRATIONS,
		OTHER_PROVIDERS: Object.freeze(Object.keys(Api.PROVIDERS)),
		syncAvailability: () => ({ready: true, reason: ''}),
		providerGate: (id, env) => providerAvailability(id, {environment: env, registration: REGISTRATIONS[id], listed}),
		createDeviceStorage: ({scope}) => getDevice(scope),
		createPlainRelay: () => fetchFn,
	};
	const overlay = new SheetEl('div'), body = new SheetEl('div'), closeBtn = new SheetEl('button'), heading = new SheetEl('p');
	body.className = 'notes-sync-body'; closeBtn.className = 'notes-sync-close'; heading.className = 'settings-section__title';
	overlay.append(body, closeBtn, heading);
	const state = {current: null, index: {notes: {}, sections: []}, titles: new Map()};
	const refreshNotes = async () => { state.index = (await row.folder.read()).index; };
	const store = {folder: row.folder, bytes: row.folder.store, kind: async () => 'persistent', fileReferences: () => row.folder.fileReferences()};
	const win = {fetch: fetchFn}; win.top = win;
	const context = vm.createContext({
		console, crypto: webcrypto, URL, URLSearchParams, Headers, Request, Response, DOMException,
		TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, AbortController, atob, btoa, structuredClone, queueMicrotask,
		window: win,
		location: {href: 'https://rapier.website/notes', origin: 'https://rapier.website', protocol: 'https:', pathname: '/notes', search: '', hash: '', assign() {}},
		history: {replaceState() {}},
		navigator: {onLine: true, clipboard: {writeText: async () => {}}},
		sessionStorage: pendingStorage(),
		addEventListener() {}, removeEventListener() {},
		document: {hidden: false, addEventListener() {}, createElement: t => new SheetEl(t), querySelector: () => null, getElementById: id => id === 'notes-sync-overlay' ? overlay : null},
		setTimeout: (fn, delay) => delay >= 1500 ? {delay, fn} : setTimeout(fn, delay),
		clearTimeout: () => {},
		openDialog() {}, closeDialog() {}, renderSettings() {}, showToast() {},
		_rapierProgressOver: () => ({open: () => ({end() {}}), release() {}}),
		RapierNotesSyncSession: sessionApi,
		RapierNotesIntegrity: Integrity,
		RapierStorage: {scope: '/paste-address-test'},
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
		for (let i = 0; i < 8; i++) await new Promise(r => setImmediate(r));
		while (context.__ui.status().busy) await new Promise(r => setImmediate(r));
		for (let i = 0; i < 4; i++) await new Promise(r => setImmediate(r));
	};
	const buttons = () => body.querySelectorAll('button');
	const labeledInputs = () => body.querySelectorAll('label.export-choice').map(rowEl => ({
		label: rowEl.querySelector('.export-choice__label')?.textContent,
		input: rowEl.querySelector('input'),
	}));
	const fieldValue = label => labeledInputs().find(x => x.label === label)?.input?.value;
	const pasteField = (label, val) => {
		const found = labeledInputs().find(x => x.label === label);
		assert.ok(found?.input, `expected input "${label}"`);
		found.input.value = val;
		found.input.dispatch('input', {inputType: 'insertFromPaste'});
	};
	const activePreset = () => buttons().find(b => b.getAttribute('role') === 'radio' && b.getAttribute('aria-checked') === 'true')?.dataset.value;
	return {
		ui: context.__ui, body, settle, buttons, labeledInputs, fieldValue, pasteField, activePreset,
		async openKey(id) { context.__ui.open({others: true}); await settle(); buttons().find(b => b.dataset.syncKey === 'plain-key:' + id).click(); await settle(); },
		async pickPreset(val) { const b = buttons().find(x => x.dataset.value === val); assert.ok(b); b.click(); await settle(); },
		async connect() { const b = buttons().find(x => x.dataset.syncKey === 'plain-connect'); assert.ok(b); b.click(); await settle(); },
	};
}

test('pasting a full S3 address into endpoint fills endpoint, bucket and region across virtual-hosted AWS, path-style, and R2 URLs', async t => {
	const awsFixture = {...S3_FIXTURE, endpoint: 'https://s3.eu-west-1.amazonaws.com', bucket: 'field-journal', region: 'eu-west-1'};
	const world = otherWorld({s3: awsFixture, s3VirtualHostOnly: true});
	const row = owned('paste-s3');
	t.after(() => row.folder.close());
	await row.folder.create('# Pasted S3\n\nBody.\n', 'Pasted.md');

	const sheet = await mountSheet({row, fetchFn: world.fetch});
	await sheet.openKey('s3');
	await sheet.pickPreset('other');

	sheet.pasteField('endpoint', 'https://s3.fr-par.scw.cloud/paris-notes');
	assert.equal(sheet.fieldValue('endpoint'), 'https://s3.fr-par.scw.cloud');
	assert.equal(sheet.fieldValue('bucket'), 'paris-notes');
	assert.equal(sheet.fieldValue('region'), 'fr-par');

	sheet.pasteField('endpoint', '');
	sheet.pasteField('region', '');
	sheet.pasteField('endpoint', 'https://minio.example.com:9000/vault-bucket/subfolder');
	assert.equal(sheet.fieldValue('endpoint'), 'https://minio.example.com:9000');
	assert.equal(sheet.fieldValue('bucket'), 'vault-bucket');
	assert.equal(sheet.fieldValue('region'), 'us-east-1');

	sheet.pasteField('endpoint', 'https://fedcba9876543210fedcba9876543210.r2.cloudflarestorage.com/r2-bucket/');
	assert.equal(sheet.fieldValue('endpoint'), 'https://fedcba9876543210fedcba9876543210.r2.cloudflarestorage.com');
	assert.equal(sheet.fieldValue('bucket'), 'r2-bucket');
	assert.equal(sheet.fieldValue('region'), 'auto');

	sheet.pasteField('endpoint', 'https://fedcba9876543210fedcba9876543210.eu.r2.cloudflarestorage.com/eu-notes');
	assert.equal(sheet.fieldValue('endpoint'), 'https://fedcba9876543210fedcba9876543210.eu.r2.cloudflarestorage.com');
	assert.equal(sheet.fieldValue('bucket'), 'eu-notes');
	assert.equal(sheet.fieldValue('region'), 'auto');

	sheet.pasteField('endpoint', 'https://fly.storage.tigris.dev/older-notes');
	assert.equal(sheet.fieldValue('endpoint'), 'https://fly.storage.tigris.dev');
	assert.equal(sheet.fieldValue('bucket'), 'older-notes');
	assert.equal(sheet.fieldValue('region'), 'auto');

	sheet.pasteField('endpoint', 'https://field-journal.s3.eu-west-1.amazonaws.com/');
	assert.equal(sheet.fieldValue('endpoint'), 'https://s3.eu-west-1.amazonaws.com');
	assert.equal(sheet.fieldValue('bucket'), 'field-journal');
	assert.equal(sheet.fieldValue('region'), 'eu-west-1');

	sheet.pasteField('access key id', awsFixture.accessKeyId);
	sheet.pasteField('secret access key', awsFixture.secretAccessKey);
	await sheet.connect();
	assert.equal(new TextDecoder().decode(world.stores.s3.get('Rapier Notes/Pasted.md')), '# Pasted S3\n\nBody.\n');
});

test('pasting a Nextcloud or ownCloud WebDAV address into WebDAV other picks the preset and fills server and user name', async t => {
	const ncEndpoint = 'https://cloud.fixture.example/remote.php/dav/files/ana%20b/';
	const world = otherWorld({webdav: {...WEBDAV_FIXTURE, endpoint: ncEndpoint, username: 'ana b'}});
	const authHeader = 'Basic ' + Buffer.from('ana b:' + WEBDAV_FIXTURE.password).toString('base64');
	for (const col of ['/remote.php', '/remote.php/dav', '/remote.php/dav/files', '/remote.php/dav/files/ana%20b']) {
		await world.fetch('https://cloud.fixture.example' + col, {method: 'MKCOL', headers: {authorization: authHeader}});
	}
	const row = owned('paste-dav');
	t.after(() => row.folder.close());
	await row.folder.create('# Pasted WebDAV\n\nFrom Nextcloud.\n', 'Dav.md');

	const sheet = await mountSheet({row, fetchFn: world.fetch});
	await sheet.openKey('webdav');
	assert.equal(sheet.activePreset(), 'other');

	sheet.pasteField('webdav address', 'https://files.example.org/owncloud/remote.php/dav/files/leo/');
	await sheet.settle();
	assert.equal(sheet.activePreset(), 'owncloud');
	assert.equal(sheet.fieldValue('server address'), 'https://files.example.org/owncloud');
	assert.equal(sheet.fieldValue('user name'), 'leo');

	await sheet.pickPreset('other');
	sheet.pasteField('webdav address', ncEndpoint);
	await sheet.settle();
	assert.equal(sheet.activePreset(), 'nextcloud');
	assert.equal(sheet.fieldValue('server address'), 'https://cloud.fixture.example');
	assert.equal(sheet.fieldValue('user name'), 'ana b');

	sheet.pasteField('app password', WEBDAV_FIXTURE.password);
	await sheet.connect();
	assert.equal(new TextDecoder().decode(world.stores.webdav.get('/remote.php/dav/files/ana%20b/Rapier%20Notes/Dav.md')?.bytes), '# Pasted WebDAV\n\nFrom Nextcloud.\n');
});

test('on the cloudflare r2 preset, an EU bucket address pasted into account id keeps its jurisdiction and connects', async t => {
	const euFixture = {...S3_FIXTURE, endpoint: 'https://fedcba9876543210fedcba9876543210.eu.r2.cloudflarestorage.com', bucket: 'eu-notes', region: 'auto'};
	const world = otherWorld({s3: euFixture});
	const row = owned('paste-r2-eu');
	t.after(() => row.folder.close());
	await row.folder.create('# EU\n\nKept in the EU.\n', 'EU.md');

	const sheet = await mountSheet({row, fetchFn: world.fetch});
	await sheet.openKey('s3');
	await sheet.pickPreset('r2');
	sheet.pasteField('account id', 'https://fedcba9876543210fedcba9876543210.eu.r2.cloudflarestorage.com/eu-notes');
	assert.equal(sheet.fieldValue('account id'), 'fedcba9876543210fedcba9876543210.eu');
	assert.equal(sheet.fieldValue('bucket'), 'eu-notes');
	sheet.pasteField('access key id', euFixture.accessKeyId);
	sheet.pasteField('secret access key', euFixture.secretAccessKey);
	await sheet.connect();
	assert.equal(new TextDecoder().decode(world.stores.s3.get('Rapier Notes/EU.md')), '# EU\n\nKept in the EU.\n');
});

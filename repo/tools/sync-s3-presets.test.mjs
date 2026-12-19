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
import {otherWorld, S3_FIXTURE} from './witnesses/_other-storage-fakes.mjs';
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
	const copied = [], notices = [];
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
		navigator: {onLine: true, clipboard: {writeText: async t => { copied.push(t); }}},
		sessionStorage: pendingStorage(),
		addEventListener() {}, removeEventListener() {},
		document: {hidden: false, addEventListener() {}, createElement: t => new SheetEl(t), querySelector: () => null, getElementById: id => id === 'notes-sync-overlay' ? overlay : null},
		setTimeout: (fn, delay) => delay >= 1500 ? {delay, fn} : setTimeout(fn, delay),
		clearTimeout: () => {},
		openDialog() {}, closeDialog() {}, renderSettings() {}, showToast: msg => notices.push(msg),
		_rapierProgressOver: () => ({open: () => ({end() {}}), release() {}}),
		RapierNotesSyncSession: sessionApi,
		RapierNotesIntegrity: Integrity,
		RapierStorage: {scope: '/s3-presets-test'},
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
	const setField = (label, val) => {
		const found = labeledInputs().find(x => x.label === label);
		assert.ok(found?.input, `expected input "${label}", found: ${labeledInputs().map(x => x.label).join(', ')}`);
		found.input.value = val;
		found.input.dispatch('input');
	};
	return {
		ui: context.__ui, body, copied, notices, settle, buttons, labeledInputs, setField,
		async openS3() { context.__ui.open({others: true}); await settle(); buttons().find(b => b.dataset.syncKey === 'plain-key:s3').click(); await settle(); },
		async pickPreset(val) { const b = buttons().find(x => x.dataset.value === val); assert.ok(b, `missing preset ${val}`); b.click(); await settle(); },
		async connect() { const b = buttons().find(x => x.dataset.syncKey === 'plain-connect'); assert.ok(b); b.click(); await settle(); },
	};
}

test('S3 joined switcher offers Cloudflare R2, AWS S3, Tigris and other with provider-specific fields', async t => {
	const row = owned('s3-presets-ui');
	t.after(() => row.folder.close());
	const sheet = await mountSheet({row, fetchFn: async () => { throw new Error('unused'); }});
	await sheet.openS3();

	const radios = sheet.buttons().filter(b => b.getAttribute('role') === 'radio');
	assert.deepEqual(radios.map(b => b.textContent), ['aws s3', 'tigris', 'cloudflare r2', 'other']);

	await sheet.pickPreset('r2');
	assert.deepEqual(sheet.labeledInputs().map(x => x.label), [
		'account id', 'bucket', 'access key id', 'secret access key', 'folder name',
	]);

	await sheet.pickPreset('aws');
	assert.deepEqual(sheet.labeledInputs().map(x => x.label), [
		'bucket', 'region', 'access key id', 'secret access key', 'folder name',
	]);

	await sheet.pickPreset('tigris');
	assert.deepEqual(sheet.labeledInputs().map(x => x.label), [
		'bucket', 'access key id', 'secret access key', 'folder name',
	]);

	await sheet.pickPreset('other');
	assert.deepEqual(sheet.labeledInputs().map(x => x.label), [
		'endpoint', 'bucket', 'region', 'access key id', 'secret access key', 'folder name',
	]);
});

test('Cloudflare R2, AWS S3, and Tigris presets each build their exact endpoint and region and sync end-to-end against S3 doubles', async t => {
	{
		const accountId = '0123456789abcdef0123456789abcdef';
		const r2Fixture = {...S3_FIXTURE, endpoint: `https://${accountId}.r2.cloudflarestorage.com`, bucket: 'my-r2-notes', region: 'auto'};
		const world = otherWorld({s3: r2Fixture});
		const row = owned('s3-preset-r2');
		t.after(() => row.folder.close());
		await row.folder.create('# R2 Note\n\nSynced via R2 preset.\n', 'R2.md');

		const sheet = await mountSheet({row, fetchFn: world.fetch});
		await sheet.openS3();
		await sheet.pickPreset('r2');
		sheet.setField('account id', accountId);
		sheet.setField('bucket', 'my-r2-notes');
		sheet.setField('access key id', r2Fixture.accessKeyId);
		sheet.setField('secret access key', r2Fixture.secretAccessKey);
		await sheet.connect();

		assert.equal(new TextDecoder().decode(world.stores.s3.get('Rapier Notes/R2.md')), '# R2 Note\n\nSynced via R2 preset.\n');
	}

	{
		const awsFixture = {...S3_FIXTURE, endpoint: 'https://s3.us-west-2.amazonaws.com', bucket: 'my-aws-notes', region: 'us-west-2'};
		const world = otherWorld({s3: awsFixture, s3VirtualHostOnly: true});
		const row = owned('s3-preset-aws');
		t.after(() => row.folder.close());
		await row.folder.create('# AWS Note\n\nSynced via AWS preset.\n', 'AWS.md');

		const sheet = await mountSheet({row, fetchFn: world.fetch});
		await sheet.openS3();
		await sheet.pickPreset('aws');
		sheet.setField('bucket', 'my-aws-notes');
		sheet.setField('region', 'us-west-2');
		sheet.setField('access key id', awsFixture.accessKeyId);
		sheet.setField('secret access key', awsFixture.secretAccessKey);
		await sheet.connect();

		assert.equal(new TextDecoder().decode(world.stores.s3.get('Rapier Notes/AWS.md')), '# AWS Note\n\nSynced via AWS preset.\n');
	}

	{
		const tigrisFixture = {...S3_FIXTURE, endpoint: 'https://t3.storage.dev', bucket: 'my-tigris-notes', region: 'auto'};
		const world = otherWorld({s3: tigrisFixture});
		const row = owned('s3-preset-tigris');
		t.after(() => row.folder.close());
		await row.folder.create('# Tigris Note\n\nSynced via Tigris preset.\n', 'Tigris.md');

		const sheet = await mountSheet({row, fetchFn: world.fetch});
		await sheet.openS3();
		await sheet.pickPreset('tigris');
		sheet.setField('bucket', 'my-tigris-notes');
		sheet.setField('access key id', tigrisFixture.accessKeyId);
		sheet.setField('secret access key', tigrisFixture.secretAccessKey);
		await sheet.connect();

		assert.equal(new TextDecoder().decode(world.stores.s3.get('Rapier Notes/Tigris.md')), '# Tigris Note\n\nSynced via Tigris preset.\n');
	}
});

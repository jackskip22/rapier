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

export async function mountLastPassSheet({row, fetchFn = async () => { throw new Error('unused'); }, providerSession = null}) {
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
		...(providerSession ? {createProviderSession: providerSession} : {}),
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
		RapierStorage: {scope: '/last-pass'},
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
	return {ui: context.__ui, body, settle};
}

test('every joined Sync switcher gives each option the same room, never narrower than its words, and wraps a full row', async t => {
	for (const [key, count] of [['plain-key:s3', 4], ['plain-key:webdav', 3]]) {
		const row = owned('last-pass-switch-' + count);
		t.after(() => row.folder.close());
		const sheet = await mountLastPassSheet({row});
		sheet.ui.open({others: true});
		await sheet.settle();
		sheet.body.querySelectorAll('button').find(b => b.dataset.syncKey === key).click();
		await sheet.settle();

		const radios = sheet.body.querySelectorAll('button').filter(b => b.getAttribute('role') === 'radio');
		assert.equal(radios.length, count);
		for (const btn of radios) {
			assert.equal(btn.style.paddingInline, 'var(--space-3)', key + ': ' + btn.textContent + ' keeps the chosen option\'s room');
			assert.equal(btn.style.minWidth, 'max-content', key + ': ' + btn.textContent + ' is never narrower than its words');
			assert.equal(btn.style.whiteSpace, 'nowrap');
		}
		const group = sheet.body.querySelectorAll('div').find(div => div.getAttribute('role') === 'radiogroup');
		assert.equal(group.style.flexWrap, 'wrap', key + ': a row that cannot hold every choice wraps');
	}
});

test('preset validation and sign-out notices name only visible fields in plain lowercase words without semicolons', async t => {
	const row = owned('last-pass-words');
	t.after(() => row.folder.close());
	const alertText = sheet => sheet.body.querySelectorAll('p').find(p => p.getAttribute('role') === 'alert')?.textContent || '';

	const s3Sheet = await mountLastPassSheet({row});
	s3Sheet.ui.open({others: true});
	await s3Sheet.settle();
	s3Sheet.body.querySelectorAll('button').find(b => b.dataset.syncKey === 'plain-key:s3').click();
	await s3Sheet.settle();

	const pick = value => s3Sheet.body.querySelectorAll('button').find(b => b.dataset.value === value).click();
	const connect = () => s3Sheet.body.querySelectorAll('button').find(b => b.dataset.syncKey === 'plain-connect').click();

	pick('r2');
	await s3Sheet.settle();
	connect();
	await s3Sheet.settle();
	assert.equal(alertText(s3Sheet), 'enter the account id and bucket.');

	pick('aws');
	await s3Sheet.settle();
	connect();
	await s3Sheet.settle();
	assert.equal(alertText(s3Sheet), 'enter the bucket and region.');

	pick('tigris');
	await s3Sheet.settle();
	connect();
	await s3Sheet.settle();
	assert.equal(alertText(s3Sheet), 'enter the bucket.');

	s3Sheet.body.querySelectorAll('button').find(b => b.dataset.syncKey === 'back').click();
	await s3Sheet.settle();
	s3Sheet.body.querySelectorAll('button').find(b => b.dataset.syncKey === 'plain-key:webdav').click();
	await s3Sheet.settle();
	s3Sheet.body.querySelectorAll('button').find(b => b.dataset.value === 'nextcloud').click();
	await s3Sheet.settle();
	s3Sheet.body.querySelectorAll('button').find(b => b.dataset.syncKey === 'plain-connect').click();
	await s3Sheet.settle();
	assert.equal(alertText(s3Sheet), 'enter the server address.');

	const {REVOCATION: GH_REV} = await import('../notes/github-oauth.mjs');
	const {REVOCATION: OD_REV} = await import('../notes/onedrive-oauth.mjs');
	for (const msg of [GH_REV.message, OD_REV.message]) {
		assert.equal(msg.includes(';'), false);
	}
	assert.equal(GH_REV.message, 'signed out. remove Rapier Sync in GitHub’s authorized apps settings too.');
});

test('pasting an AWS bucket URL on aws s3 fills bucket and region, and pasting a Nextcloud folder URL fills folder name', async t => {
	const row = owned('last-pass-paste-steps');
	t.after(() => row.folder.close());
	const fieldByLabel = (sheet, label) => {
		const rowEl = sheet.body.querySelectorAll('label.export-choice').find(l => l.querySelector('span.export-choice__label')?.textContent === label);
		return rowEl?.querySelector('input') || null;
	};
	const paste = (input, val) => {
		input.value = val;
		input.dispatch('input', {inputType: 'insertFromPaste'});
	};

	const sheet = await mountLastPassSheet({row});
	sheet.ui.open({others: true});
	await sheet.settle();
	sheet.body.querySelectorAll('button').find(b => b.dataset.syncKey === 'plain-key:s3').click();
	await sheet.settle();
	sheet.body.querySelectorAll('button').find(b => b.dataset.value === 'aws').click();
	await sheet.settle();

	paste(fieldByLabel(sheet, 'bucket'), 'https://team-notes.s3.eu-central-1.amazonaws.com');
	assert.equal(fieldByLabel(sheet, 'bucket').value, 'team-notes');
	assert.equal(fieldByLabel(sheet, 'region').value, 'eu-central-1');

	paste(fieldByLabel(sheet, 'bucket'), 'notes.company.org');
	assert.equal(fieldByLabel(sheet, 'bucket').value, 'notes.company.org');

	sheet.body.querySelectorAll('button').find(b => b.dataset.syncKey === 'back').click();
	await sheet.settle();
	sheet.body.querySelectorAll('button').find(b => b.dataset.syncKey === 'plain-key:webdav').click();
	await sheet.settle();

	paste(fieldByLabel(sheet, 'webdav address'), 'https://cloud.example.com/remote.php/dav/files/ana/Work%20Notes/');
	assert.equal(fieldByLabel(sheet, 'server address').value, 'https://cloud.example.com');
	assert.equal(fieldByLabel(sheet, 'user name').value, 'ana');
	assert.equal(fieldByLabel(sheet, 'folder name').value, 'Work Notes');
});

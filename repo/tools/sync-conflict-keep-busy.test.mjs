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
import {WEBDAV_FIXTURE, otherWorld} from './witnesses/_other-storage-fakes.mjs';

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

async function createSheetFor(row, fetchFn, scope) {
	const sheetSource = await readFile(new URL('../notes/sync-ui.js', import.meta.url), 'utf8');
	const listed = listProviders(REGISTRATIONS);
	const devices = new Map();
	const getDevice = s => { if (!devices.has(s)) devices.set(s, memoryDevice()); return devices.get(s); };
	const sessionApi = {
		...Api,
		WEB_SYNC_PRO: false,
		OTHER_SYNC: REGISTRATIONS,
		OTHER_PROVIDERS: Object.freeze(Object.keys(Api.PROVIDERS)),
		syncAvailability: () => ({ready: true, reason: ''}),
		providerGate: (id, env) => providerAvailability(id, {environment: env, registration: REGISTRATIONS[id], listed}),
		createDeviceStorage: ({scope: s}) => getDevice(s),
		createPlainRelay: () => fetchFn,
	};
	const overlay = new SheetEl('div'), body = new SheetEl('div'), closeBtn = new SheetEl('button'), heading = new SheetEl('p');
	body.className = 'notes-sync-body'; closeBtn.className = 'notes-sync-close'; heading.className = 'settings-section__title';
	overlay.append(body, closeBtn, heading);
	const state = {current: null, index: {notes: {}, sections: [], conflicts: []}, titles: new Map()};
	const refreshNotes = async () => { state.index = (await row.folder.read()).index; };
	const store = {folder: row.folder, bytes: row.folder.store, kind: async () => 'persistent', fileReferences: () => row.folder.fileReferences()};
	const win = {fetch: fetchFn}; win.top = win;
	let flushHook = async () => ({});
	const adopted = [];
	const context = vm.createContext({
		console, crypto: webcrypto, URL, URLSearchParams, Headers, Request, Response, DOMException,
		TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, AbortController, atob, btoa, structuredClone, queueMicrotask,
		window: win,
		location: {href: 'https://rapier.website/notes', origin: 'https://rapier.website', protocol: 'https:', pathname: '/notes', search: '', hash: '', assign() {}},
		history: {replaceState() {}},
		navigator: {onLine: true},
		sessionStorage: pendingStorage(),
		addEventListener() {}, removeEventListener() {},
		document: {hidden: false, body: new SheetEl('body'), addEventListener() {}, createElement: tag => new SheetEl(tag), querySelector: () => null, getElementById: id => id === 'notes-sync-overlay' ? overlay : null},
		setTimeout: (fn, delay) => delay >= 1500 ? {delay, fn} : setTimeout(fn, delay),
		clearTimeout: () => {},
		openDialog(el) { el.open = true; },
		closeDialog(el) { el.open = false; },
		renderSettings() {},
		showToast() {},
		_rapierProgressOver: () => ({open: () => ({set() {}, end() {}}), release() {}}),
		RapierNotesSyncSession: sessionApi,
		RapierNotesIntegrity: Integrity,
		RapierStorage: {scope},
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
		_rapierNotesAdoptStored: async (file, id, stamp) => { adopted.push({file, id, stamp}); await refreshNotes(); },
		_rapierNotesBytesWords: n => n + ' B',
		_rapierNotesSyncBoxWear() {},
		_rapierNotesFlush: () => flushHook(),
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
	const setField = (labelText, val) => {
		for (const lbl of body.querySelectorAll('label.export-choice')) {
			const span = lbl.children.find(c => c.className === 'export-choice__label');
			if (span?.textContent === labelText) {
				const inp = lbl.children.find(c => c.tagName === 'INPUT');
				inp.value = val;
				inp.dispatch('input', {inputType: 'insertText'});
				return;
			}
		}
		throw new Error('missing field ' + labelText);
	};
	return {ui: context.__ui, body, state, adopted, settle, setField, setFlushHook(fn) { flushHook = fn; }};
}

test('keepVersion waits for an in-flight background sync or local handoff and resolves the open note conflict cleanly', async t => {
	const world = otherWorld();
	const rowA = owned('conflict-busy-a');
	const rowB = owned('conflict-busy-b');
	t.after(() => { rowA.folder.close(); rowB.folder.close(); });

	let releaseFetch;
	let gateNext = false;
	const gatedFetch = async (url, init) => {
		if (gateNext) {
			gateNext = false;
			await new Promise(resolve => { releaseFetch = resolve; });
		}
		return world.fetch(url, init);
	};
	await rowA.folder.create('# Plan\n\nDate: Tuesday\n', 'Work/Plan.md');
	const devA = await createSheetFor(rowA, gatedFetch, '/conflict-busy-a');
	const devB = await createSheetFor(rowB, world.fetch, '/conflict-busy-b');

	for (const d of [devA, devB]) {
		d.ui.open({others: true});
		await d.settle();
		d.body.querySelectorAll('button').find(b => b.dataset.syncKey === 'plain-key:webdav').click();
		await d.settle();
		d.setField('webdav address', WEBDAV_FIXTURE.endpoint);
		d.setField('user name', WEBDAV_FIXTURE.username);
		d.setField('app password', WEBDAV_FIXTURE.password);
		d.setField('folder name', 'Conflict Vault');
		d.body.querySelectorAll('button').find(b => b.dataset.syncKey === 'plain-connect').click();
		await d.settle();
	}

	const editOn = async (row, nextText) => {
		const snap = await row.folder.read({bodies: ['Work/Plan.md']});
		const raw = snap.bodies.get('Work/Plan.md');
		const dig = [...new Uint8Array(await webcrypto.subtle.digest('SHA-256', raw))].map(x => x.toString(16).padStart(2, '0')).join('');
		await row.folder.save({file: 'Work/Plan.md', id: snap.index.notes['Work/Plan.md'].id, expectedDigest: dig, text: nextText});
	};
	await editOn(rowA, '# Plan\n\nDate: Monday (A)\n');
	await editOn(rowB, '# Plan\n\nDate: Friday (B)\n');

	await devB.ui.syncNow();
	await devA.ui.syncNow();

	const found = await devA.ui.noteConflicts('Work/Plan.md');
	assert.equal(found.length, 1, 'expected 1 conflict on Work/Plan.md');

	gateNext = true;
	const inFlightSync = devA.ui.syncNow();
	for (let i = 0; i < 50 && !releaseFetch; i++) await new Promise(r => setTimeout(r, 5));
	assert.equal(typeof releaseFetch, 'function', 'background syncNow should be in-flight');

	setTimeout(() => releaseFetch(), 120);
	const receipt = await devA.ui.keepVersion(found[0], 0);
	await inFlightSync;

	assert.ok(receipt, 'keepVersion must resolve once in-flight sync finishes');
	assert.equal((await devA.ui.noteConflicts('Work/Plan.md')).length, 0, 'conflict must be resolved');
	const resolvedBody = new TextDecoder().decode((await rowA.folder.read({bodies: ['Work/Plan.md']})).bodies.get('Work/Plan.md'));
	assert.equal(resolvedBody.includes('note-conflict:v1'), false, 'conflict markers must be removed after choosing version');
});

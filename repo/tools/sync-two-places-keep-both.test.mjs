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

class MiniEl {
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
	get textContent() { return this.own + this.children.map(c => typeof c === 'string' ? c : (c?.textContent ?? '')).join(''); }
	append(...nodes) { this.children.push(...nodes); }
	appendChild(node) { this.children.push(node); return node; }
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

async function createDeviceHarness(row, fetchFn, scope) {
	const sheetSource = await readFile(new URL('../notes/sync-ui.js', import.meta.url), 'utf8');
	const registrations = Api.OTHER_SYNC;
	const listed = listProviders(registrations);
	const devices = new Map();
	const getDevice = s => { if (!devices.has(s)) devices.set(s, memoryDevice()); return devices.get(s); };
	const sessionApi = {
		...Api,
		WEB_SYNC_PRO: false,
		syncAvailability: () => ({ready: true, reason: ''}),
		providerGate: (id, env) => providerAvailability(id, {environment: env, registration: registrations[id], listed}),
		createDeviceStorage: ({scope: s}) => getDevice(s),
		createPlainRelay: () => fetchFn,
	};
	const overlay = new MiniEl('div'), body = new MiniEl('div'), closeBtn = new MiniEl('button'), heading = new MiniEl('p');
	body.className = 'notes-sync-body'; closeBtn.className = 'notes-sync-close'; heading.className = 'settings-section__title';
	overlay.append(body, closeBtn, heading);

	let wearCalls = 0;
	const state = {current: null, index: {notes: {}, sections: [], conflicts: []}, titles: new Map(), syncState: null};
	const refreshNotes = async () => {
		const read = await row.folder.read();
		state.index = read.index;
		state.syncState = await Api.readSyncState(row.folder);
	};
	const store = {folder: row.folder, bytes: row.folder.store, kind: async () => 'persistent', fileReferences: () => row.folder.fileReferences()};
	const win = {fetch: fetchFn}; win.top = win;
	const context = vm.createContext({
		console, crypto: webcrypto, URL, URLSearchParams, Headers, Request, Response, DOMException,
		TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, AbortController, atob, btoa, structuredClone, queueMicrotask,
		window: win,
		location: {href: 'https://rapier.website/notes', origin: 'https://rapier.website', protocol: 'https:', pathname: '/notes', search: '', hash: '', assign() {}},
		history: {replaceState() {}},
		navigator: {onLine: true},
		sessionStorage: pendingStorage(),
		addEventListener() {}, removeEventListener() {},
		document: {hidden: false, body: new MiniEl('body'), addEventListener() {}, createElement: tag => new MiniEl(tag), querySelector: () => null, getElementById: id => id === 'notes-sync-overlay' ? overlay : null},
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
		RapierPlatform: {environment: {id: 'ios', native: true, network: true}, pro: {supported: false}, host: {}},
		_rapierFeatureAllowed: () => true,
		_rapierRequireFeature: () => true,
		_rapierBootPathAndQuery: () => '/notes',
		_rapierNotes: state,
		_rapierNotesStore: store,
		_rapierNotesIsLocked: () => false,
		_rapierNotesReady: refreshNotes,
		_rapierNotesFolderChanged: refreshNotes,
		_rapierNotesAdoptStored: async () => { await refreshNotes(); },
		_rapierNotesBytesWords: n => n + ' B',
		_rapierNotesSyncBoxWear() { wearCalls++; },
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
	return {ui: context.__ui, body, state, settle, setField, wearCount: () => wearCalls};
}

test('two-place edits never overwrite silently: both versions are preserved in Markdown and visible sync status updates', async t => {
	const world = otherWorld();
	const iphone = owned('ios-iphone');
	const ipad = owned('ios-ipad');
	t.after(() => { iphone.folder.close(); ipad.folder.close(); });

	await iphone.folder.create('# Field Notes\n\nOriginal paragraph.\n', 'Field Notes.md');
	const devPhone = await createDeviceHarness(iphone, world.fetch, '/ios-iphone');
	const devPad = await createDeviceHarness(ipad, world.fetch, '/ios-ipad');

	for (const dev of [devPhone, devPad]) {
		dev.ui.open({others: true});
		await dev.settle();
		dev.body.querySelectorAll('button').find(b => b.dataset.syncKey === 'plain-key:webdav').click();
		await dev.settle();
		dev.setField('webdav address', WEBDAV_FIXTURE.endpoint);
		dev.setField('user name', WEBDAV_FIXTURE.username);
		dev.setField('app password', WEBDAV_FIXTURE.password);
		dev.setField('folder name', 'Rapier iOS Vault');
		dev.body.querySelectorAll('button').find(b => b.dataset.syncKey === 'plain-connect').click();
		await dev.settle();
	}

	assert.ok(devPhone.wearCount() > 0 && devPad.wearCount() > 0, 'Sync status indicator repaints visibly on connect and sync');
	assert.equal(devPhone.state.syncState?.plain?.provider, 'webdav');
	assert.equal(devPhone.ui.status().connected, true, 'status() reports connected');
	assert.equal(devPhone.ui.status().provider, 'webdav', 'status() reports webdav provider');
	assert.equal(devPhone.ui.status().ready, true, 'status() reports ready');
	assert.ok(Number.isSafeInteger(devPhone.state.syncState?.plain?.syncedAt) && devPhone.state.syncState.plain.syncedAt > 0, 'syncState records visible syncedAt timestamp');
	assert.ok(devPhone.body.querySelectorAll('button').some(b => b.dataset.syncKey === 'sync'), 'Connected Sync sheet displays active sync now control');
	assert.equal(devPhone.state.syncState?.plain?.place, 'Rapier iOS Vault', 'syncState records connected vault folder name');

	const editNote = async (deviceRow, nextMarkdown) => {
		const snap = await deviceRow.folder.read({bodies: ['Field Notes.md']});
		const raw = snap.bodies.get('Field Notes.md');
		const dig = [...new Uint8Array(await webcrypto.subtle.digest('SHA-256', raw))].map(x => x.toString(16).padStart(2, '0')).join('');
		await deviceRow.folder.save({
			file: 'Field Notes.md',
			id: snap.index.notes['Field Notes.md'].id,
			expectedDigest: dig,
			text: nextMarkdown,
		});
	};

	const phoneWords = '# Field Notes\n\nWritten on iPhone while offline on the train.\n';
	const padWords = '# Field Notes\n\nWritten on iPad at the desk before syncing.\n';
	await editNote(iphone, phoneWords);
	await editNote(ipad, padWords);

	await devPad.ui.syncNow();
	await devPhone.ui.syncNow();

	const conflicts = await devPhone.ui.noteConflicts('Field Notes.md');
	assert.equal(conflicts.length, 1, 'Divergent edits in two places must record an explicit conflict instead of overwriting');

	const mergedBytes = (await iphone.folder.read({bodies: ['Field Notes.md']})).bodies.get('Field Notes.md');
	const mergedText = new TextDecoder().decode(mergedBytes);
	assert.ok(mergedText.includes('note-conflict:v1'), 'Note carries visible note-conflict:v1 block');
	assert.ok(mergedText.includes('Written on iPhone while offline on the train.'), 'iPhone version is preserved');
	assert.ok(mergedText.includes('Written on iPad at the desk before syncing.'), 'iPad version is preserved');
});

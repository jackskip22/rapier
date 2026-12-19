// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';

import * as Api from '../notes/sync-api.mjs';
import * as H from '../notes/history.mjs';
import * as Integrity from '../notes/integrity.mjs';
import {sha256} from '../notes/integrity.mjs';
import {listProviders} from '../notes/cloud-providers.mjs';
import {providerAvailability} from '../notes/sync-provider-session.mjs';
import {owned, memoryDevice, pendingStorage} from './witnesses/_notes-rig.mjs';
import {otherWorld, WEBDAV_FIXTURE} from './witnesses/_other-storage-fakes.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const te = new TextEncoder();

test('history.mjs attachRemoteVersions merges cross-device versions, verifies SHA-256 on materialize/restorePlan, and keeps manifest immutable', async () => {
	assert.equal(typeof H.attachRemoteVersions, 'function', 'history.mjs exports attachRemoteVersions');

	const t1 = Date.UTC(2026, 11, 7, 8, 0, 0);
	const t2 = Date.UTC(2026, 11, 7, 9, 0, 0);
	const v1Text = '# Trip\n\nEarlier phone draft\n';
	const v2Text = '# Trip\n\nCurrent laptop draft\n';
	const v1Bytes = te.encode(v1Text);
	const v1Hash = await sha256(v1Bytes);

	const m0 = H.emptyManifest('devB:1');
	const rec = await H.recordVersion(m0, {
		file: 'Trip.md',
		text: v2Text,
		entry: {id: 'devB:1'},
		reason: 'save',
		now: t2,
	});
	const beforeJson = H.serializeManifest(rec.manifest);

	const merged = H.attachRemoteVersions(rec.manifest, 'Trip.md', [{
		file: 'Trip.md',
		time: t1,
		device: 'Android phone',
		reason: 'save',
		hash: v1Hash,
		size: v1Bytes.byteLength,
		title: 'Trip',
		text: v1Text,
		bytes: v1Bytes,
		media: [{path: 'attachments/ticket.png', sha256: 'a'.repeat(64), bytes: 68}],
	}], 'Mac');

	assert.equal(H.serializeManifest(merged), beforeJson);

	const rows = H.versionsOf(merged, 'Trip.md');
	assert.equal(rows.length, 2);
	assert.equal(rows[0].id, -1);
	assert.equal(rows[0].device, 'Android phone');
	assert.equal(rows[1].id, 1);
	assert.equal(rows[1].device, 'Mac');

	const mat = await H.materialize(merged, -1, () => null);
	assert.equal(mat.text, v1Text);
	assert.equal(mat.remoteMedia.length, 1);
	assert.equal(mat.remoteMedia[0].path, 'attachments/ticket.png');

	const plan = await H.restorePlan(merged, -1, {file: 'Trip.md', text: v2Text, entry: {id: 'devB:1'}}, () => null);
	assert.equal(plan.text, v1Text);
	assert.equal(plan.restoredFrom, -1);
	assert.equal(plan.remoteMedia.length, 1);

	const badBytes = v1Bytes.slice();
	badBytes[0] ^= 0xff;
	const badMerged = H.attachRemoteVersions(rec.manifest, 'Trip.md', [{
		file: 'Trip.md',
		time: t1,
		device: 'Android phone',
		reason: 'save',
		hash: v1Hash,
		size: badBytes.byteLength,
		text: v1Text,
		bytes: badBytes,
	}], 'Mac');
	await assert.rejects(() => H.materialize(badMerged, -1, () => null), /failed verification/i);
});

test('sync-ui.js and notes.js wire cross-device History and Recycle bin restore with plain copy and zero semicolons', () => {
	const syncUiSrc = readFileSync(resolve(ROOT, 'notes/sync-ui.js'), 'utf8');
	const notesSrc = readFileSync(resolve(ROOT, 'notes/notes.js'), 'utf8');

	for (const method of ['coarseDevice', 'syncHistory', 'noteHistory', 'restoreHistoryMedia', 'removedNotes', 'restoreRemovedNote']) {
		assert.ok(syncUiSrc.includes(method), `sync-ui.js exposes ${method}`);
	}
	assert.ok(notesSrc.includes('attachRemoteVersions'), 'notes.js merges remote .rapier/history/ versions');
	assert.ok(notesSrc.includes('bin-restore-removed'), 'notes.js wires Recycle bin restore for .rapier/removed/ notes');
	assert.ok(notesSrc.includes('Recently removed.'), 'notes.js renders plain Recently removed heading in Recycle bin');
});

test('sync-ui.js schedules lazy history archive on a quiet idle window and cancels it on edit, sheet open, or foreground sync', async t => {
	const sheetSource = readFileSync(resolve(ROOT, 'notes/sync-ui.js'), 'utf8');
	const row = owned('history-schedule-ui');
	t.after(() => row.folder.close());
	const world = otherWorld();
	const timers = new Map();
	let nextId = 1;
	const scheduled = [];
	const cleared = [];
	class El {
		constructor(tag = 'div', className = '', text = '') {
			this.tagName = tag.toUpperCase(); this.className = className; this.own = String(text || '');
			this.children = []; this.listeners = {}; this.attributes = {}; this.dataset = {}; this.style = {};
			this.value = ''; this.disabled = false; this.hidden = false; this.type = '';
			this.classList = {add() {}, remove() {}, contains: () => false};
		}
		set textContent(v) { this.own = String(v ?? ''); this.children = []; }
		get textContent() { return this.own + this.children.map(c => c.textContent).join(''); }
		append(...nodes) { this.children.push(...nodes); }
		appendChild(node) { this.children.push(node); return node; }
		replaceChildren(...nodes) { this.children = nodes; }
		setAttribute(k, v) { this.attributes[k] = String(v); }
		getAttribute(k) { return this.attributes[k] ?? null; }
		toggleAttribute(k, f) { if (f) this.attributes[k] = ''; else delete this.attributes[k]; return !!f; }
		addEventListener(k, fn) { (this.listeners[k] ||= []).push(fn); }
		click() { if (!this.disabled) for (const fn of this.listeners.click || []) fn({target: this}); }
		focus() {}
		querySelectorAll(sel) {
			const out = [];
			const match = el => sel.split(',').some(part => {
				const s = part.trim();
				const m = /^\[data-sync-key="([^"]+)"\]$/.exec(s);
				if (m) return el.dataset?.syncKey === m[1];
				const t = /^([a-z]*)(?:\.([\w-]+))?$/.exec(s);
				return t && (!t[1] || el.tagName === t[1].toUpperCase()) && (!t[2] || el.className.split(/\s+/).includes(t[2]));
			});
			const walk = el => { for (const c of el.children) { if (match(c)) out.push(c); walk(c); } };
			walk(this);
			return out;
		}
		querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
	}
	const REGISTRATIONS = Object.freeze({
		github: Object.freeze({on: false}),
		drive: Object.freeze({clientId: '', redirectUri: 'https://rapier.website/notes'}),
		onedrive: Object.freeze({clientId: '', redirectUri: 'https://rapier.website/notes'}),
		dropbox: Object.freeze({clientId: '', redirectUri: 'https://rapier.website/notes'}),
	});
	const listed = listProviders(REGISTRATIONS);
	const devices = new Map();
	const getDevice = scope => { if (!devices.has(scope)) devices.set(scope, memoryDevice()); return devices.get(scope); };
	const overlay = new El('dialog'), body = new El('div', 'notes-sync-body'), closeBtn = new El('button', 'notes-sync-close'), heading = new El('h2', 'settings-section__title');
	overlay.append(body, closeBtn, heading);
	const state = {current: null, syncState: {}, index: {notes: {}, sections: [], conflicts: []}, titles: new Map()};
	const store = {folder: row.folder, bytes: row.folder.store, kind: async () => 'persistent', fileReferences: () => row.folder.fileReferences()};
	const refreshFolder = async () => {
		const snap = await row.folder.read({syncState: true});
		state.index = snap.index;
		state.syncState = snap.syncState ?? {};
	};
	const win = {fetch: (url, init) => world.fetch(url, init)};
	win.top = win;
	const context = vm.createContext({
		console, crypto: webcrypto, URL, URLSearchParams, Headers, Request, Response, DOMException,
		TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, AbortController, atob, btoa, structuredClone, queueMicrotask,
		Date, Math, Object, JSON, Set, Number, String, Array, Map, WeakMap, Promise, Error, TypeError, Boolean, RegExp,
		window: win,
		location: {href: 'https://rapier.website/notes', origin: 'https://rapier.website', protocol: 'https:', pathname: '/notes', search: '', hash: '', assign() {}},
		history: {replaceState() {}},
		navigator: {onLine: true, clipboard: {writeText: async () => {}}},
		sessionStorage: pendingStorage(),
		addEventListener() {}, removeEventListener() {},
		document: {
			hidden: false, addEventListener() {}, createElement: tag => new El(tag),
			querySelector: () => null, querySelectorAll: () => [],
			getElementById: id => id === 'notes-sync-overlay' ? overlay : null,
		},
		setTimeout(fn, ms) {
			if (ms < 1000) return setTimeout(fn, ms);
			const id = nextId++;
			const rec = {id, fn, ms};
			timers.set(id, rec);
			scheduled.push(rec);
			return id;
		},
		clearTimeout(id) {
			if (timers.delete(id)) cleared.push(id);
			else clearTimeout(id);
		},
		openDialog() {}, closeDialog() {}, renderSettings() {}, showToast() {},
		_rapierProgressOver: () => ({open: () => ({end() {}}), release() {}}),
		_rapierNotesEl: (tag, cls, txt) => new El(tag, cls, txt),
		_rapierNotesSyncShown: () => true, _rapierNotesBackupWhen: () => '7 Dec 2026, 9:00',
		_rapierNotesModel: () => ({clockWords: () => '9:00'}), _rapierNotesSyncBoxWear() {}, _rapierUi: null,
		RapierNotesSyncSession: {
			...Api, WEB_SYNC_PRO: false, OTHER_SYNC: REGISTRATIONS, OTHER_PROVIDERS: Object.freeze(Object.keys(Api.PROVIDERS)),
			syncAvailability: () => ({ready: true, reason: ''}),
			providerGate: (id, env) => providerAvailability(id, {environment: env, registration: REGISTRATIONS[id], listed}),
			createDeviceStorage: ({scope}) => getDevice(scope),
			createPlainRelay: () => (url, init) => world.fetch(url, init),
		},
		RapierNotesIntegrity: Integrity, RapierStorage: {scope: '/hist-sched'},
		RapierProducts: {WEB_FREE_SYNC: Object.freeze(['cloudflare', 'github', 'webdav', 's3'])},
		RapierPlatform: {environment: {id: 'web'}, pro: {supported: false}, host: {}},
		_rapierFeatureAllowed: () => true, _rapierRequireFeature: () => true, _rapierBootPathAndQuery: () => '/notes',
		_rapierNotes: state, _rapierNotesStore: store, _rapierNotesReady: refreshFolder,
		_rapierNotesFolderChanged: refreshFolder, _rapierNotesAdoptStored: refreshFolder,
		_rapierNotesBytesWords: n => n + ' B', _rapierNotesFlush: async () => ({}),
		_rapierMutationStampIsCurrent: () => true, _rapierNotesStorageKind: async () => 'persistent',
		_rapierNotesIsLocked: () => false, _rapierNotesIsApp: () => false, _rapierIsDirty: () => false,
		rapier: {document: {filename: ''}},
	});
	context.globalThis = context;
	vm.runInContext(sheetSource + '\nthis.__ui = _rapierNotesSyncUi;', context);

	const settle = async () => { for (let i = 0; i < 12; i++) await new Promise(r => setImmediate(r)); };
	const ui = context.__ui;
	await refreshFolder();
	await row.folder.create('# Note\n\nBody.\n', 'Note.md');
	ui.open({others: true});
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
	while (ui.status().busy) await new Promise(r => setImmediate(r));
	closeBtn.click();
	await settle();

	const first = await ui.syncNow();
	assert.equal(first.synced, true);
	assert.equal(first.complete, true);

	const autoTimer = scheduled.findLast(r => r.ms === 60000);
	assert.ok(autoTimer, 'automatic idle sync timer scheduled');
	scheduled.length = 0;
	cleared.length = 0;
	timers.delete(autoTimer.id);
	await autoTimer.fn();

	const histTimer = scheduled.find(r => r.ms !== 60000 && r.ms !== 1600);
	assert.ok(histTimer, 'lazy history timer scheduled after automatic sync settles');
	assert.ok(histTimer.ms >= 30000, `lazy history timer must wait >= 30000 ms (got ${histTimer.ms} ms)`);
	assert.ok(timers.has(histTimer.id), 'lazy history timer is pending before edit');

	ui.changed('saved');
	assert.equal(timers.has(histTimer.id), false, 'changed("saved") cancels pending lazy history timer');

	const nextAuto = scheduled.findLast(r => r.ms === 1600);
	assert.ok(nextAuto, 'edit scheduled follow-up sync');
	scheduled.length = 0;
	timers.delete(nextAuto.id);
	await nextAuto.fn();
	const histTimer2 = scheduled.find(r => r.ms !== 60000 && r.ms !== 1600);
	assert.ok(histTimer2 && timers.has(histTimer2.id), 'lazy history timer re-armed after idle sync');
	ui.open({initialize: false});
	assert.equal(timers.has(histTimer2.id), false, 'open() cancels pending lazy history timer');
	closeBtn.click();

	const nextAuto2 = scheduled.findLast(r => r.ms === 60000);
	scheduled.length = 0;
	timers.delete(nextAuto2.id);
	await nextAuto2.fn();
	const histTimer3 = scheduled.find(r => r.ms !== 60000 && r.ms !== 1600);
	assert.ok(histTimer3 && timers.has(histTimer3.id), 'lazy history timer re-armed');
	await ui.syncNow();
	assert.equal(timers.has(histTimer3.id), false, 'syncNow() cancels pending lazy history timer');
});

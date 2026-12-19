// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';

import {owned, edit, metadata, contentHash, memoryDevice, pendingStorage} from './witnesses/_notes-rig.mjs';
import {otherWorld, REGISTRATIONS} from './witnesses/_other-storage-fakes.mjs';
import {createSharedBackend} from './sync-settle.mjs';
import {listProviders} from '../notes/cloud-providers.mjs';
import * as Api from '../notes/sync-api.mjs';
import * as Integrity from '../notes/integrity.mjs';
import {createPlainSession} from '../notes/sync-plain-session.mjs';
import {providerAvailability} from '../notes/sync-provider-session.mjs';
import {markTrashed} from '../notes/trash.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sheetSource = readFileSync(join(repoRoot, 'notes/sync-ui.js'), 'utf8');
const td = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
const CLOUDFLARE_CONFIG = Object.freeze({
	clientId: 'cf-client-review',
	redirectUri: 'https://rapier.website/notes',
	scopes: Object.freeze(['workers-scripts.write', 'account-settings.read', 'offline_access']),
	browserRoundTripVerified: true,
});
const REGISTRATIONS_ALL = Object.freeze({
	...REGISTRATIONS,
	github: Object.freeze({
		clientId: 'Iv1.reviewgithub',
		appSlug: 'rapier-sync',
		redirectUri: 'https://rapier.website/sync/github',
		on: true,
	}),
});

function cloudflareWorld() {
	const files = new Map(), changes = [], live = new Set(), devices = new Map();
	const account = 'a'.repeat(32), endpoint = 'https://rapier-sync.review.workers.dev';
	const workspaceId = '11111111-1111-4111-8111-111111111111';
	let issuance = 0, revision = 0;
	const wsHeaders = (extra = {}) => ({'X-Rapier-Workspace': workspaceId, ...extra});
	const fetch = async (input, init = {}) => {
		const url = new URL(input), headers = new Headers(init.headers), method = init.method || 'GET';
		const form = new URLSearchParams(typeof init.body === 'string' ? init.body : '');
		if (url.origin === 'https://dash.cloudflare.com') {
			if (url.pathname === '/oauth2/revoke') { live.delete(form.get('token')); return new Response(null, {status: 200}); }
			if (form.get('grant_type') === 'refresh_token') live.delete(form.get('refresh_token'));
			const access = 'cf-access-' + ++issuance, refresh = 'cf-refresh-' + issuance;
			live.add(access); live.add(refresh);
			return Response.json({access_token: access, refresh_token: refresh, token_type: 'Bearer', expires_in: 3600, scope: CLOUDFLARE_CONFIG.scopes.join(' ')});
		}
		const bearer = headers.get('authorization')?.replace(/^Bearer /, '') || '';
		const isDevKey = [...devices.values()].some(d => d.key === bearer);
		if (!live.has(bearer) && !(isDevKey && url.origin === endpoint)) return Response.json({}, {status: 401});
		if (url.origin === 'https://rapier.website') {
			if (url.pathname === '/api/sync/cloudflare/accounts') return Response.json({accounts: [{id: account, name: 'Personal'}]});
			return Response.json({accountId: account, scriptName: 'rapier-sync', storage: 'sqlite', subdomain: 'review', endpoint});
		}
		if (url.pathname === '/health') {
			return Response.json({ok: true, service: 'rapier-cloudflare-sync', version: '5', storage: 'sqlite', workspaceId}, {headers: wsHeaders()});
		}
		if (url.pathname === '/workspace/devices') {
			if (method === 'POST') {
				const payload = init.body ? JSON.parse(typeof init.body === 'string' ? init.body : new TextDecoder().decode(init.body)) : {};
				const id = crypto.randomUUID(), now = Date.now();
				const deviceKey = 'rpk_' + Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url');
				const dev = {id, name: payload.name || 'web browser', createdAt: now, lastSeen: now, key: deviceKey};
				devices.set(id, dev);
				return Response.json({device: {id, name: dev.name, createdAt: now, lastSeen: now}, deviceKey}, {headers: wsHeaders()});
			}
			if (method === 'GET') {
				return Response.json({devices: [...devices.values()].map(d => ({id: d.id, name: d.name, createdAt: d.createdAt, lastSeen: d.lastSeen, current: d.key === bearer}))}, {headers: wsHeaders()});
			}
			if (method === 'DELETE') {
				const id = url.searchParams.get('id');
				const removed = devices.delete(id);
				return Response.json(removed ? {removed: true, id} : {error: 'missing'}, {status: removed ? 200 : 404, headers: wsHeaders()});
			}
		}
		const path = url.searchParams.get('path'), prefix = url.searchParams.get('prefix');
		if (prefix) {
			const since = url.searchParams.get('since'), head = wsHeaders({'X-Rapier-Sequence': String(revision)});
			if (since !== null && Number(since) === revision) return new Response(null, {status: 204, headers: head});
			const rows = since === null
				? [...files].map(([p, v]) => ({path: p, etag: v.etag, bytes: v.bytes.length}))
				: changes.filter(c => c.seq > Number(since)).map(({seq, ...rest}) => rest);
			return Response.json({files: rows.filter(r => r.path.startsWith(prefix)), complete: true, seq: revision}, {headers: head});
		}
		const held = files.get(path);
		if (method === 'PUT') {
			if (headers.get('if-none-match') === '*' ? !!held : headers.get('if-match') !== '"' + held?.etag + '"') {
				return new Response(null, {status: 412, headers: wsHeaders()});
			}
			const bytes = init.body instanceof Uint8Array ? init.body.slice() : new Uint8Array(await new Response(init.body).arrayBuffer());
			const etag = String(++revision);
			files.set(path, {bytes, etag});
			changes.push({path, etag, bytes: bytes.length, seq: revision});
			return new Response(null, {status: 200, headers: wsHeaders({ETag: '"' + etag + '"'})});
		}
		if (method === 'DELETE') {
			if (!held) return new Response(null, {status: 404, headers: wsHeaders()});
			if (headers.get('if-match') !== '"' + held.etag + '"') return new Response(null, {status: 412, headers: wsHeaders()});
			files.delete(path);
			changes.push({path, deleted: true, seq: ++revision});
			return new Response(null, {status: 204, headers: wsHeaders()});
		}
		return held
			? new Response(method === 'HEAD' ? null : held.bytes, {headers: wsHeaders({ETag: '"' + held.etag + '"', 'Content-Length': String(held.bytes.length)})})
			: new Response(null, {status: 404, headers: wsHeaders()});
	};
	const openDevice = async (row, place = 'Rapier Notes') => {
		const session = Api.createProviderSession({
			folder: row.folder,
			fetch,
			pendingStorage: pendingStorage(),
			device: Api.createRememberedDevice({storage: memoryDevice()}),
			config: CLOUDFLARE_CONFIG,
			environment: {url: 'https://rapier.website/notes'},
		});
		const auth = new URL(await session.beginSignIn());
		const cb = 'https://rapier.website/notes?code=cf-code&state=' + auth.searchParams.get('state');
		await session.finishSignIn(new URL(cb).search, cb);
		await session.plainConnect({place});
		return session;
	};
	const externalWrite = (path, bytes) => { const etag = String(++revision); files.set(path, {bytes: bytes.slice(), etag}); changes.push({path, etag, bytes: bytes.length, seq: revision}); };
	return {files, fetch, openDevice, externalWrite};
}

function providerWorld() {
	const base = otherWorld();
	const fetch = async (input, init = {}) => {
		const url = new URL(input);
		if (url.origin === 'https://rapier.website' && url.pathname === '/api/github/oauth/token') {
			return Response.json({access_token: 'ghu_reviewtoken1', refresh_token: 'ghr_reviewrefresh1', token_type: 'bearer', expires_in: 28800, refresh_token_expires_in: 15897600, scope: ''});
		}
		if (url.origin === 'https://api.github.com' && url.pathname === '/user/installations') {
			return Response.json({total_count: 1, installations: [{id: 77, app_slug: 'rapier-sync', repository_selection: 'selected', suspended_at: null, account: {id: 9, login: 'person'}, permissions: {contents: 'write', metadata: 'read'}}]});
		}
		if (url.origin === 'https://api.github.com' && url.pathname === '/user/installations/77/repositories') {
			return Response.json({total_count: 1, repositories: [{id: 501, node_id: 'R_501', full_name: 'person/notes', owner: {id: 9}, archived: false, disabled: false, permissions: {push: true}, default_branch: 'main', private: true}]});
		}
		const res = await base.fetch(input, init);
		if (url.origin !== 'https://graph.microsoft.com' || res.status !== 200 && res.status !== 201) return res;
		const body = await res.json();
		const enrich = row => { if (row?.parentReference) row.parentReference.driveId = 'drive-review'; return row; };
		if (body.value) body.value.forEach(enrich); else enrich(body);
		return new Response(JSON.stringify(body), {status: res.status, headers: res.headers});
	};
	return {...base, fetch};
}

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
	click() { if (!this.disabled) for (const fn of this.listeners.click || []) fn({target: this}); }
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

function mountWebsiteSheet({row, fetchFn, devices = new Map(), webSyncPro = false, proUnlocked = true}) {
	const getDevice = scope => { if (!devices.has(scope)) devices.set(scope, memoryDevice()); return devices.get(scope); };
	const listed = listProviders(REGISTRATIONS_ALL);
	const pStorage = pendingStorage();
	const redirects = [];
	const proPrompts = [];
	let latestProviderSession = null;
	const sessionApi = {
		...Api,
		WEB_SYNC_PRO: webSyncPro,
		OTHER_SYNC: REGISTRATIONS_ALL,
		OTHER_PROVIDERS: Object.freeze(Object.keys(Api.PROVIDERS)),
		syncAvailability: env => Api.syncAvailability(env, CLOUDFLARE_CONFIG),
		providerGate: (id, env) => providerAvailability(id, {environment: env, registration: REGISTRATIONS_ALL[id], listed}),
		createDeviceStorage: ({scope}) => getDevice(scope),
		createPlainRelay: () => fetchFn,
		createProviderSession: opts => (latestProviderSession = Api.createProviderSession({
			...opts,
			config: CLOUDFLARE_CONFIG,
			registrations: REGISTRATIONS_ALL,
			listed,
		})),
	};
	const overlay = new SheetEl('div'), body = new SheetEl('div'), closeBtn = new SheetEl('button'), heading = new SheetEl('p');
	body.className = 'notes-sync-body'; closeBtn.className = 'notes-sync-close'; heading.className = 'settings-section__title';
	overlay.append(body, closeBtn, heading);
	const state = {current: null, index: {notes: {}, sections: []}, titles: new Map()};
	const refreshNotes = async () => { state.index = (await row.folder.read()).index; };
	const store = {
		folder: row.folder,
		bytes: row.folder.store,
		kind: async () => 'persistent',
		fileReferences: () => row.folder.fileReferences(),
	};
	const win = {fetch: fetchFn}; win.top = win;
	const context = vm.createContext({
		console, crypto: webcrypto, URL, URLSearchParams, Headers, Request, Response, DOMException,
		TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, AbortController, atob, btoa, structuredClone, queueMicrotask,
		window: win,
		location: {href: 'https://rapier.website/notes', origin: 'https://rapier.website', protocol: 'https:', pathname: '/notes', search: '', hash: '', assign: u => redirects.push(u)},
		history: {replaceState() {}},
		navigator: {onLine: true},
		sessionStorage: pStorage,
		addEventListener() {}, removeEventListener() {},
		document: {hidden: false, addEventListener() {}, createElement: t => new SheetEl(t), querySelector: () => null, getElementById: id => id === 'notes-sync-overlay' ? overlay : null},
		setTimeout: (fn, delay) => delay >= 1500 ? {delay, fn} : setTimeout(fn, delay),
		clearTimeout: () => {},
		openDialog() {}, closeDialog() {}, renderSettings() {}, showToast() {},
		_rapierProgressOver: () => ({open: () => ({end() {}}), release() {}}),
		RapierNotesSyncSession: sessionApi,
		RapierNotesIntegrity: Integrity,
		RapierStorage: {scope: '/web-review'},
		RapierProducts: {WEB_FREE_SYNC: Object.freeze(['cloudflare'])},
		RapierPlatform: {environment: {id: 'web'}, pro: {supported: true, state: () => ({unlocked: proUnlocked})}, host: {}},
		_rapierFeatureAllowed: () => proUnlocked,
		_rapierRequireFeature: (feature, detail) => { if (!proUnlocked) { proPrompts.push({feature, detail}); return false; } return true; },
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
	const findChoice = labelOrKey => buttons().find(b => b.dataset.syncKey === labelOrKey || b.querySelector('.export-choice__label')?.textContent === labelOrKey);
	return {
		ui: context.__ui, body, heading, closeBtn, redirects, proPrompts, devices, settle, buttons, findChoice,
		get providerSession() { return latestProviderSession; },
		async press(labelOrKey) { const b = findChoice(labelOrKey); assert.ok(b, 'missing control: ' + labelOrKey); b.click(); await settle(); },
	};
}

async function trashNote(row, file, now = 1700000100000) {
	const {index} = await row.folder.read();
	await row.folder.metadata(index, markTrashed(index, file, {digest: await contentHash(row.text(file)), now}));
}

async function restoreNoteFromTrash(row, file) {
	const {index} = await row.folder.read();
	const entry = index.notes[file];
	return row.folder.save({file, id: entry.id, expectedDigest: await contentHash(row.text(file)), text: row.text(file)});
}

test('move a note to Trash on phone and laptop, restore it on laptop, then reconnect phone: the restored note stays live on both', async t => {
	const cf = cloudflareWorld();
	const laptop = owned('review-trash-laptop'), phone = owned('review-trash-phone');
	t.after(async () => { await laptop.folder.close(); await phone.folder.close(); });

	const words = '# Groceries\n\nOats and apples.\n';
	await laptop.folder.create(words, 'Groceries.md');
	const laptopSync = await cf.openDevice(laptop), phoneSync = await cf.openDevice(phone);
	assert.equal((await laptopSync.plainSyncNow()).state, 'synced');
	assert.equal((await phoneSync.plainSyncNow()).state, 'synced');

	await trashNote(phone, 'Groceries.md');
	await trashNote(laptop, 'Groceries.md');
	assert.equal((await laptopSync.plainSyncNow()).state, 'synced');
	await restoreNoteFromTrash(laptop, 'Groceries.md');
	assert.equal((await laptopSync.plainSyncNow()).state, 'synced');

	for (let pass = 0; pass < 3; pass++) {
		await phoneSync.plainSyncNow();
		await laptopSync.plainSyncNow();
	}
	assert.equal((await phone.folder.read()).index.notes['Groceries.md']?.trashed, false, 'restored note must be revived on phone');
	assert.equal((await laptop.folder.read()).index.notes['Groceries.md']?.trashed, false, 'phone must not re-delete laptop restored note');
	assert.equal(phone.text('Groceries.md'), words);
	assert.equal(laptop.text('Groceries.md'), words);
	assert.ok(cf.files.has('Rapier Notes/Groceries.md'), 'restored note remains in Cloudflare storage');
});

test('pin and color a note, move it to Trash and sync both, restore it on laptop, then sync phone: phone receives the restored note and its card choices', async t => {
	const cf = cloudflareWorld();
	const laptop = owned('review-restore-cards-laptop'), phone = owned('review-restore-cards-phone');
	t.after(async () => { await laptop.folder.close(); await phone.folder.close(); });

	const words = '# Packing\n\nPassport and charger.\n';
	await laptop.folder.create(words, 'Packing.md');
	await metadata(laptop, {pinned: true, colour: 'yellow'}, 'Packing.md');
	const laptopSync = await cf.openDevice(laptop), phoneSync = await cf.openDevice(phone);
	await laptopSync.plainSyncNow();
	await phoneSync.plainSyncNow();

	await trashNote(laptop, 'Packing.md');
	await laptopSync.plainSyncNow();
	await phoneSync.plainSyncNow();
	assert.equal((await phone.folder.read()).index.notes['Packing.md']?.trashed, true);

	await restoreNoteFromTrash(laptop, 'Packing.md');
	assert.equal((await laptopSync.plainSyncNow()).state, 'synced');

	let phoneRun;
	for (let pass = 0; pass < 3; pass++) {
		phoneRun = await phoneSync.plainSyncNow();
		await laptopSync.plainSyncNow();
	}
	assert.equal(phoneRun.state, 'synced', 'phone must not wedge on .rapier-cards.json');
	assert.deepEqual(phoneRun.attention, []);
	const phoneNote = (await phone.folder.read()).index.notes['Packing.md'];
	assert.equal(phoneNote?.trashed, false);
	assert.equal(phoneNote?.pinned, true, 'restored note keeps its pin on phone');
	assert.equal(phoneNote?.colour, 'yellow', 'restored note keeps its color on phone');
});

test('write a note on phone and laptop when phone already has another note, and pin it on laptop: card choices merge to synced despite different initial card order', async t => {
	const cf = cloudflareWorld();
	const phone = owned('review-order-phone'), laptop = owned('review-order-laptop');
	t.after(async () => { await phone.folder.close(); await laptop.folder.close(); });

	const phoneSync = await cf.openDevice(phone), laptopSync = await cf.openDevice(laptop);
	await phone.folder.create('# First\n\nExisting note.\n', 'First.md');
	await phone.folder.create('# Today\n\nShared checklist.\n', 'Today.md');
	await laptop.folder.create('# Today\n\nShared checklist.\n', 'Today.md');
	await metadata(laptop, {pinned: true, colour: 'blue'}, 'Today.md');

	let pRes, lRes;
	for (let pass = 0; pass < 4; pass++) {
		pRes = await phoneSync.plainSyncNow();
		lRes = await laptopSync.plainSyncNow();
	}
	assert.equal(pRes.state, 'synced', 'phone settles without .rapier-cards.json attention');
	assert.equal(lRes.state, 'synced', 'laptop settles without .rapier-cards.json attention');
	assert.equal((await phone.folder.read()).index.notes['Today.md']?.pinned, true);
	assert.equal((await phone.folder.read()).index.notes['Today.md']?.colour, 'blue');
});

test('capitalize a note heading on the website while synced to OneDrive or Dropbox after editing the note on a phone: both edits merge under the capitalized name', async t => {
	for (const provider of ['dropbox', 'onedrive']) {
		const backend = await createSharedBackend(provider);
		t.after(() => backend.close());
		const open = async name => {
			const row = owned(`review-case-${provider}-${name}`);
			t.after(() => row.folder.close());
			const store = backend.openStore({fetch: backend.baseFetch, token: await backend.signIn(name)});
			await store.connect();
			const session = createPlainSession({folder: row.folder, store, provider, place: backend.place, device: name});
			await session.connect();
			return {...row, store, session};
		};
		const laptop = await open('laptop'), phone = await open('phone');
		await laptop.folder.create('# draft\n\nShared intro.\n\nDetails.\n', 'draft.md');
		await laptop.session.syncNow();
		await phone.session.syncNow();
		const originalId = (await laptop.store.get('draft.md')).id;

		await edit(phone, '# draft\n\nShared intro.\n\nDetails from phone.\n', 'draft.md');
		await phone.session.syncNow();

		const noteId = (await laptop.folder.read()).index.notes['draft.md'].id;
		const saved = await edit(laptop, '# Draft\n\nShared intro.\n\nDetails.\n', 'draft.md');
		await laptop.folder.rename({file: 'draft.md', id: noteId, expectedDigest: saved.digest, wanted: 'Draft.md'});

		for (let pass = 0; pass < 4; pass++) {
			await laptop.session.syncNow();
			await phone.session.syncNow();
		}
		assert.equal(laptop.session.status().state, 'synced', provider + ' laptop should reach synced');
		assert.equal(phone.session.status().state, 'synced', provider + ' phone should reach synced');
		assert.equal(laptop.text('Draft.md'), '# Draft\n\nShared intro.\n\nDetails from phone.\n');
		assert.equal(phone.text('Draft.md'), '# Draft\n\nShared intro.\n\nDetails from phone.\n');
		assert.equal((await laptop.store.get('Draft.md')).id, originalId, provider + ' keeps original provider item id');
	}
});

test('add a picture and a recording, hit a same-name media conflict, reload the website, and press review conflicts: both copies are offered to choose', async t => {
	const cf = cloudflareWorld();
	const row = owned('review-media-reload'), peer = owned('review-media-peer');
	t.after(async () => { await row.folder.close(); await peer.folder.close(); });

	const picLocal = Uint8Array.of(137, 80, 78, 71, 1, 2, 3), picRemote = Uint8Array.of(137, 80, 78, 71, 9, 8, 7, 6);
	const recLocal = Uint8Array.of(79, 103, 103, 83, 1, 1), recRemote = Uint8Array.of(79, 103, 103, 83, 2, 2, 2);
	await row.folder.createAttachment('sketch.png', picLocal, {exact: true});
	await row.folder.createAudio('Field.md', '', recLocal, 'voice-1.ogg', {exact: true});
	await row.folder.create('# Field\n\n![Sketch](attachments/sketch.png)\n\n[Voice](audio/voice-1.ogg)\n', 'Field.md');

	const sharedDevices = new Map();
	const tab1 = mountWebsiteSheet({row, fetchFn: cf.fetch, devices: sharedDevices});
	tab1.ui.open(); await tab1.settle();
	await tab1.press('cloudflare');
	assert.equal(tab1.redirects.length, 1);
	const authUrl = new URL(tab1.redirects[0]);
	tab1.ui.consume({hash: '', params: new URLSearchParams({code: 'cf-code', state: authUrl.searchParams.get('state')})});
	await tab1.settle();
	await tab1.press('plain-connect');
	assert.equal(cf.files.has('Rapier Notes/attachments/sketch.png'), true);
	assert.equal(cf.files.has('Rapier Notes/audio/voice-1.ogg'), true);

	cf.externalWrite('Rapier Notes/attachments/sketch.png', picRemote);
	cf.externalWrite('Rapier Notes/audio/voice-1.ogg', recRemote);
	await tab1.ui.syncNow();

	const tab2 = mountWebsiteSheet({row, fetchFn: cf.fetch, devices: sharedDevices});
	tab2.ui.open(); await tab2.settle();
	await tab2.press('conflicts');

	const labels = tab2.buttons().map(b => b.querySelector('.export-choice__label')?.textContent);
	assert.ok(labels.includes('keep this device’s copy') && labels.includes('keep the other copy'),
		'reopened Sync sheet must offer media conflict choices instead of saying nothing to choose, got: ' + tab2.body.textContent);
	await tab2.press('keep the other copy');
	assert.match(decodeURIComponent(row.text('Field.md')), /\]\((?:attachments\/[^)]* \(conflict \d{4}-\d{2}-\d{2}(?: [0-9a-f]{12})?\)\.png|audio\/[^)]* \(conflict \d{4}-\d{2}-\d{2}(?: [0-9a-f]{12})?\)\.ogg)\)/);
});

test('sign in with OneDrive or GitHub, sync, sign out, then sign in with Cloudflare: signing out clears device custody without trapping the browser in retry removing access', async t => {
	for (const provider of ['github', 'onedrive']) {
		const world = providerWorld();
		const cf = cloudflareWorld();
		const combinedFetch = (input, init) => {
			const origin = new URL(input).origin;
			if (origin === 'https://dash.cloudflare.com' || origin.endsWith('.workers.dev') || String(input).includes('/api/sync/cloudflare/')) {
				return cf.fetch(input, init);
			}
			return world.fetch(input, init);
		};
		const row = owned('review-signout-' + provider);
		t.after(() => row.folder.close());
		const rememberedStorage = memoryDevice();
		const listed = listProviders(REGISTRATIONS_ALL);

		const pSession = Api.createProviderSession({
			folder: row.folder,
			provider,
			fetch: combinedFetch,
			pendingStorage: pendingStorage(),
			device: Api.createRememberedDevice({storage: rememberedStorage}),
			registrations: REGISTRATIONS_ALL,
			listed,
			environment: {url: 'https://rapier.website/notes'},
		});
		const startUrl = await pSession.beginSignIn();
		if (provider === 'github') {
			const state = new URL(startUrl).searchParams.get('state');
			await pSession.finishSignIn(`?code=gh-code&state=${state}`, 'https://rapier.website/sync/github');
		} else {
			const cb = new URL(world.consent(startUrl));
			await pSession.finishSignIn(cb.search, cb.href);
		}
		assert.equal(pSession.status().authorized, true);

		const out = await pSession.signOut();
		assert.equal(out.revoked, false);
		assert.equal(out.actionRequired, true);
		assert.equal(pSession.status().authorized, false);
		assert.equal(pSession.status().revocationPending, false, provider + ' normal sign-out must not trap session in revocationPending');
		assert.ok(!rememberedStorage.inspect()?.revocationPending, provider + ' normal sign-out must clear device revocationPending');

		const cfSession = Api.createProviderSession({
			folder: row.folder,
			provider: 'cloudflare',
			fetch: combinedFetch,
			pendingStorage: pendingStorage(),
			device: Api.createRememberedDevice({storage: rememberedStorage}),
			config: CLOUDFLARE_CONFIG,
			environment: {url: 'https://rapier.website/notes'},
		});
		await cfSession.inspect();
		assert.equal(cfSession.status().revocationPending, false, 'Cloudflare must not be blocked after signing out of ' + provider);
		const cfUrl = await cfSession.beginSignIn();
		assert.match(cfUrl, /^https:\/\/dash\.cloudflare\.com\/oauth2\/auth\?/);
	}
});

test('sign out of a connected provider or stop Cloudflare sync, then switch provider: sign-out leaves no saved connection, and stop syncing plain files and other sync options stay reachable', async t => {
	const cf = cloudflareWorld();
	const row = owned('review-switch-provider');
	t.after(() => row.folder.close());
	await row.folder.create('# Switch\n\nKeep my words.\n', 'Switch.md');

	const sharedDevices = new Map();
	const page = mountWebsiteSheet({row, fetchFn: cf.fetch, devices: sharedDevices, webSyncPro: true, proUnlocked: false});
	page.ui.open(); await page.settle();
	await page.press('cloudflare');
	const authUrl = new URL(page.redirects[0]);
	page.ui.consume({hash: '', params: new URLSearchParams({code: 'cf-code', state: authUrl.searchParams.get('state')})});
	await page.settle();
	await page.press('plain-connect');
	assert.ok((await Api.readSyncState(row.folder)).plain, 'Cloudflare plain sync is connected');

	await page.press('sign out');
	assert.equal((await Api.readSyncState(row.folder)).plain, undefined, 'sign-out leaves no saved connection');
	assert.equal(page.findChoice('plain-forget'), undefined, 'no second press is needed to stop syncing plain files');
	assert.equal(row.text('Switch.md'), '# Switch\n\nKeep my words.\n', 'the notes stay on the device');
	assert.ok(page.findChoice('cloudflare'), 'the other options stay reachable after sign-out');

	page.redirects.length = 0;
	page.ui.open(); await page.settle();
	await page.press('cloudflare');
	const authUrl2 = new URL(page.redirects[0]);
	page.ui.consume({hash: '', params: new URLSearchParams({code: 'cf-code-2', state: authUrl2.searchParams.get('state')})});
	await page.settle();
	await page.press('plain-connect');
	await page.press('plain-forget');
	page.closeBtn.click(); await page.settle();

	page.ui.open({others: true}); await page.settle();
	assert.equal(page.heading.textContent, 'sync beta', 'OTHER SYNC OPTIONS must open the alternatives sheet, not Cloudflare');
	const dropbox = page.findChoice('provider:dropbox');
	assert.ok(dropbox, 'OTHER SYNC OPTIONS lists alternative providers');
	assert.equal(dropbox.style.opacity, '.45', 'without Pro, OTHER SYNC OPTIONS shows paid options in gray');
	await page.press('provider:dropbox');
	assert.equal(page.proPrompts.length, 1, 'pressing a gray option without Pro opens the Rapier Pro sheet');
	assert.equal(page.proPrompts[0].feature, 'sync');
});

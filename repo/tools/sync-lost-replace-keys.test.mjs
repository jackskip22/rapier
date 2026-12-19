// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {owned} from './witnesses/_notes-rig.mjs';
import {otherWorld, WEBDAV_FIXTURE, S3_FIXTURE} from './witnesses/_other-storage-fakes.mjs';
import {createPlainKeySession} from '../notes/sync-plain-keys.mjs';
import {createRememberedDevice} from '../notes/sync-device.mjs';
import {readSyncState} from '../notes/sync-state.mjs';

const te = new TextEncoder(), td = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});

function memoryDeviceStorage() {
	let remembered = null;
	return {
		available: true,
		async update(change) {
			const next = change(remembered);
			if (next !== undefined) remembered = next;
			return remembered;
		},
	};
}

for (const provider of ['webdav', 's3']) {
	test(provider + ' replaceSettings rotates expired credentials in place after verifying .rapier-sync and refuses a mismatched folder marker', async t => {
		const row = owned('replace-key-' + provider);
		t.after(() => row.folder.close());
		await row.folder.create('# Journal\n\nFirst entry.\n', 'Journal.md');

		const initialCreds = provider === 'webdav'
			? {...WEBDAV_FIXTURE, preset: 'other', password: 'old-dav-password-1'}
			: {...S3_FIXTURE, preset: 'other', accessKeyId: 'OLDKEYID000111222', secretAccessKey: 'old-s3-secret-key-0123456789abcdef'};
		const rotatedCreds = provider === 'webdav'
			? {...WEBDAV_FIXTURE, preset: 'other', password: 'new-dav-password-2'}
			: {...S3_FIXTURE, preset: 'other', accessKeyId: 'NEWKEYID999888777', secretAccessKey: 'new-s3-secret-key-fedcba9876543210'};

		const liveWebdav = {...WEBDAV_FIXTURE, ...(provider === 'webdav' ? initialCreds : {})};
		const liveS3 = {...S3_FIXTURE, ...(provider === 's3' ? initialCreds : {})};
		const world = otherWorld({webdav: liveWebdav, s3: liveS3});

		const storage = memoryDeviceStorage();
		const ks = createPlainKeySession({
			folder: row.folder,
			fetch: (u, i) => world.fetch(u, i),
			device: createRememberedDevice({storage}),
		});
		assert.equal(typeof ks.replaceSettings, 'function');
		assert.equal(typeof ks.coordinates, 'function');

		await ks.connect({provider, place: 'notes', settings: initialCreds});
		const stateBefore = (await readSyncState(row.folder)).plain;
		assert.ok(stateBefore.connectionId);
		assert.match(stateBefore.binding.marker, /^[0-9a-f]{32}$/);

		const coords = await ks.coordinates();
		assert.equal(coords.endpoint, initialCreds.endpoint);
		if (provider === 'webdav') {
			assert.equal(coords.username, initialCreds.username);
			assert.equal(Object.hasOwn(coords, 'password'), false);
		} else {
			assert.equal(coords.bucket, initialCreds.bucket);
			assert.equal(coords.region, initialCreds.region);
			assert.equal(Object.hasOwn(coords, 'accessKeyId'), false);
			assert.equal(Object.hasOwn(coords, 'secretAccessKey'), false);
		}

		if (provider === 'webdav') liveWebdav.password = rotatedCreds.password;
		else { liveS3.accessKeyId = rotatedCreds.accessKeyId; liveS3.secretAccessKey = rotatedCreds.secretAccessKey; }

		const authRun = await ks.syncNow();
		assert.equal(authRun.state, 'attention');
		assert.equal(authRun.attention.some(r => r.reason === 'auth'), true);
		const coldBefore = createPlainKeySession({
			folder: row.folder,
			fetch: (u, i) => world.fetch(u, i),
			device: createRememberedDevice({storage}),
		});
		await assert.rejects(() => coldBefore.syncNow(), err => err.code === 'auth');
		await coldBefore.pause();

		const markerKey = provider === 'webdav' ? '/dav/notes/.rapier-sync' : 'notes/.rapier-sync';
		const savedMarkerEntry = world.stores[provider].get(markerKey);
		world.stores[provider].set(
			markerKey,
			provider === 'webdav' ? {bytes: te.encode('f'.repeat(32) + '\n'), etag: '"wrong-m"'} : te.encode('f'.repeat(32) + '\n'),
		);
		await assert.rejects(
			() => ks.replaceSettings({settings: rotatedCreds}),
			err => err.code === 'connection',
		);
		assert.equal((await readSyncState(row.folder)).plain.connectionId, stateBefore.connectionId);
		assert.equal((await readSyncState(row.folder)).plain.binding.marker, stateBefore.binding.marker);

		world.stores[provider].set(markerKey, savedMarkerEntry);
		await row.folder.create('# Second\n\nAdded after rotation.\n', 'Second.md');
		const res = await ks.replaceSettings({settings: rotatedCreds});
		assert.equal(res.state, 'synced');

		const stateAfter = (await readSyncState(row.folder)).plain;
		assert.equal(stateAfter.connectionId, stateBefore.connectionId);
		assert.equal(stateAfter.binding.marker, stateBefore.binding.marker);
		const remoteSecond = provider === 'webdav'
			? world.stores.webdav.get('/dav/notes/Second.md')?.bytes
			: world.stores.s3.get('notes/Second.md');
		assert.equal(td.decode(remoteSecond), '# Second\n\nAdded after rotation.\n');

		const reopened = createPlainKeySession({
			folder: row.folder,
			fetch: (u, i) => world.fetch(u, i),
			device: createRememberedDevice({storage}),
		});
		const res2 = await reopened.syncNow();
		assert.equal(res2.state, 'synced');
		await reopened.lock();
		await ks.lock();
	});
}

test('sync-ui and Android PlainSetup wire replace storage settings and .rapier-sync marker verification', () => {
	const uiSrc = readFileSync(new URL('../notes/sync-ui.js', import.meta.url), 'utf8');
	assert.match(uiSrc, /replace storage settings/);
	assert.match(uiSrc, /replaceSettings/);
	const ktSetup = readFileSync(new URL('../android-sync/src/main/java/app/rapier/sync/PlainSetup.kt', import.meta.url), 'utf8');
	const ktScreen = readFileSync(new URL('../android-sync/src/main/java/app/rapier/sync/PlainSetupScreen.kt', import.meta.url), 'utf8');
	assert.match(ktSetup, /fun replaceKey\(/);
	assert.match(ktSetup, /PlainMarkers\.check\(store,\s*place\.marker\)/);
	assert.match(ktScreen, /Replace storage settings/);
});

test('sync-ui never renders duplicate key inputs after auth failure or lock/close', async () => {
	const {default: vm} = await import('node:vm');
	const {pageProducts} = await import('../family/products.mjs');
	const RapierPro = await import('../family/pro-state.mjs');
	const uiSrc = readFileSync(new URL('../notes/sync-ui.js', import.meta.url), 'utf8');
	class El {
		constructor(tag) {
			this.tagName = tag.toUpperCase(); this.children = []; this.listeners = new Map(); this.attributes = {};
			this.dataset = {}; this.style = {}; this.className = ''; this.value = ''; this.type = ''; this.disabled = false; this.own = '';
		}
		focus() {}
		set textContent(v) { this.own = String(v); this.children = []; }
		get textContent() { return this.own + this.children.map(c => c.textContent).join(''); }
		append(...c) { this.children.push(...c); }
		appendChild(c) { this.children.push(c); return c; }
		replaceChildren(...c) { this.children = c; }
		setAttribute(k, v) { this.attributes[k] = String(v); }
		toggleAttribute(k, f) { const on = f === undefined ? !(k in this.attributes) : !!f; if (on) this.attributes[k] = ''; else delete this.attributes[k]; return on; }
		getAttribute(k) { return this.attributes[k] ?? null; }
		addEventListener(type, fn) { if (!this.listeners.has(type)) this.listeners.set(type, []); this.listeners.get(type).push(fn); }
		click() { for (const fn of this.listeners.get('click') || []) fn({target: this}); }
		matches(sel) {
			return sel.split(',').some(part => {
				const m = /^([a-z]*)(?:\.([\w-]+))?(?:\[type="(\w+)"\])?$/.exec(part.trim());
				return m && (!m[1] || this.tagName === m[1].toUpperCase()) && (!m[2] || this.className.split(/\s+/).includes(m[2])) && (!m[3] || this.type === m[3]);
			});
		}
		querySelectorAll(sel) { return this.children.flatMap(c => [...(c.matches(sel) ? [c] : []), ...c.querySelectorAll(sel)]); }
		querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
	}
	const overlay = new El('dialog'), body = new El('div'), closeBtn = new El('button'), heading = new El('h2');
	body.className = 'notes-sync-body'; closeBtn.className = 'notes-sync-close'; heading.className = 'settings-section__title';
	overlay.append(heading, closeBtn, body);
	let keyHeld = true, capturedOnLock = null;
	const ks = {
		busy: () => false,
		status: async () => ({connection: {provider: 'webdav', place: 'Notes'}, keyHeld, rememberAvailable: true, rememberDevice: true, busy: false}),
		coordinates: async () => ({provider: 'webdav', place: 'Notes', endpoint: 'https://dav.example.org/files/', username: 'alex'}),
		pending: async () => ({notes: 1, pictures: 0, recordings: 0, files: 0, removals: 0, bytes: 100, total: 1}),
		conflicts: async () => [],
		doorStatus: async () => ({granted: false, code: null, ownerBound: false, paired: false}),
		syncNow: async () => { keyHeld = false; throw Object.assign(new Error('auth failed'), {code: 'auth'}); },
		lock: async () => { keyHeld = false; capturedOnLock?.(); },
		pause: async () => {},
	};
	const ctx = vm.createContext({
		window: {fetch: async () => {}, open: () => {}},
		document: {
			hidden: false, body: new El('body'), createElement: t => new El(t), importNode: n => n,
			getElementById: id => (id === 'notes-sync-overlay' ? overlay : null),
			querySelector: () => null, addEventListener: () => {},
		},
		location: {href: 'https://rapier.website/', protocol: 'https:', origin: 'https://rapier.website', hash: '', assign: () => {}},
		history: {replaceState: () => {}},
		sessionStorage: {getItem: () => null, setItem: () => {}, removeItem: () => {}},
		navigator: {onLine: true},
		addEventListener: () => {}, removeEventListener: () => {},
		URL, URLSearchParams, DOMException, TextDecoder, TextEncoder,
		RapierStorage: {scope: ''}, RapierProducts: pageProducts(), RapierPro,
		RapierPlatform: {environment: {id: 'web', android: false, native: false, ready: () => Promise.resolve()}, pro: {supported: true, state: () => ({unlocked: true})}},
		_rapierNotes: {index: {notes: {}, conflicts: []}, titles: new Map(), locking: false},
		_rapierNotesStore: {kind: async () => 'opfs', folder: {store: {read: async () => null}}, fileReferences: async () => ({attachments: new Map(), recordings: new Map()})},
		_rapierNotesStorageKind: async () => 'opfs',
		_rapierNotesReady: async () => {}, _rapierNotesFlush: async () => 's1',
		_rapierMutationStampIsCurrent: () => true, _rapierIsDirty: () => false,
		_rapierNotesFolderChanged: async () => {}, _rapierNotesIsLocked: () => false,
		_rapierNotesBytesWords: n => n + ' B', _rapierNotesSyncBoxWear: () => {},
		_rapierNotesEl: (t, c, txt = '') => { const e = new El(t); e.className = c || ''; if (txt) e.textContent = txt; return e; },
		_rapierNotesInfoBtn: () => new El('button'), _rapierNotesSheetCloseSvg: () => new El('span'),
		_rapierBootPathAndQuery: () => '/',
		_rapierProgressOver: () => ({open: () => ({set() {}, end() {}}), release() {}}),
		renderSettings: () => {}, openDialog: el => { el.open = true; }, closeDialog: el => { el.open = false; }, showToast: () => {},
		setTimeout, clearTimeout, Date, Math, Object, Array, Set, Map, Promise, JSON, String, Number, Boolean, RegExp, Error, console,
	});
	ctx.globalThis = ctx; ctx.window = ctx; ctx.top = ctx; ctx.fetch = async () => {};
	ctx.RapierNotesSyncSession = {
		WEB_SYNC_PRO: false, PROVIDERS: {cloudflare: {label: 'Cloudflare'}}, OTHER_PROVIDERS: [],
		KEY_PLAIN_PROVIDERS: ['webdav', 's3'], KEY_PLAIN_LABELS: {webdav: 'WebDAV', s3: 'S3'},
		PLAIN_DETAIL: 'plain detail', plainCorsRule: () => [],
		isOtherProvider: () => false, providerUsesSignIn: () => true,
		providerGate: () => ({ready: true}), syncAvailability: () => ({ready: true}),
		createDeviceStorage: () => ({available: false}), createRememberedDevice: () => ({available: false}),
		readSyncState: async () => ({plain: {provider: 'webdav', place: 'Notes'}}),
		createPlainKeySession: opts => { capturedOnLock = opts?.onLock || null; return ks; },
	};
	vm.runInContext(uiSrc + '\nglobalThis._rapierNotesSyncUi = _rapierNotesSyncUi;', ctx);
	ctx._rapierNotesSyncUi.open();
	for (let i = 0; i < 8; i++) await new Promise(setImmediate);

	const syncBtn = body.querySelectorAll('button').find(b => b.dataset.syncKey === 'sync');
	assert.ok(syncBtn);
	syncBtn.click();
	for (let i = 0; i < 10; i++) await new Promise(setImmediate);

	assert.equal(body.querySelectorAll('input[type="password"]').length, 1, 'auth failure with keyHeld=false must render only one password input');

	await ks.lock();
	for (let i = 0; i < 6; i++) await new Promise(setImmediate);
	assert.equal(body.querySelectorAll('input[type="password"]').length, 1, 'direct session lock must render one password input');
	assert.equal(body.querySelectorAll('button').some(b => b.dataset.syncKey === 'save-replaced-key'), false, 'direct session lock must exit replace mode');

	closeBtn.click();
	ctx._rapierNotesSyncUi.open();
	for (let i = 0; i < 10; i++) await new Promise(setImmediate);
	assert.equal(body.querySelectorAll('input[type="password"]').length, 1, 'reopen after lock must render exactly one password input');
	assert.equal(body.querySelectorAll('button').some(b => b.dataset.syncKey === 'save-replaced-key'), false, 'lock/close must exit replace mode');
});

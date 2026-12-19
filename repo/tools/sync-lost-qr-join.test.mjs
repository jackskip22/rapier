// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import {pageProducts} from '../family/products.mjs';
import * as RapierPro from '../family/pro-state.mjs';
import * as QR from '../notes/qr-code.mjs';

class Element {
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

test('qrMatrix and qrSvg generate valid ISO/IEC 18004 QR codes with finder, timing and crisp SVG geometry', () => {
	const url = QR.encodeJoinPayload({
		provider: 's3',
		place: 'Rapier Notes',
		settings: {
			preset: 'r2',
			accountId: 'acc1234567890abcdef',
			endpoint: 'https://acc1234567890abcdef.r2.cloudflarestorage.com',
			bucket: 'my-notes',
			region: 'auto',
			accessKeyId: 'AKIA_MUST_NOT_LEAK',
			secretAccessKey: 'SECRET_KEY_MUST_NOT_LEAK',
		},
	});
	assert.match(url, /^https:\/\/rapier\.website\/#join=[A-Za-z0-9_-]+$/);
	assert.equal(url.includes('AKIA'), false);
	assert.equal(url.includes('SECRET'), false);

	const rawToken = url.slice(url.indexOf('#join=') + 6);
	const rawJson = Buffer.from(rawToken, 'base64url').toString('utf8');
	assert.equal(rawJson.includes('AKIA'), false);
	assert.equal(rawJson.includes('SECRET'), false);

	const matrix = QR.qrMatrix(url);
	assert.equal(matrix.size >= 29 && (matrix.size - 17) % 4 === 0, true);
	for (const [r0, c0] of [[0, 0], [0, matrix.size - 7], [matrix.size - 7, 0]]) {
		assert.equal(matrix.get(r0, c0), true);
		assert.equal(matrix.get(r0 + 3, c0 + 3), true);
		assert.equal(matrix.get(r0 + 1, c0 + 1), false);
	}
	for (let c = 8; c < matrix.size - 8; c++) {
		assert.equal(matrix.get(6, c), c % 2 === 0);
	}

	const svg = QR.qrSvg(url);
	assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 \d+ \d+"/);
	assert.match(svg, /<path /);
	assert.equal(svg.includes('<script'), false);
});

test('encodeJoinPayload strips secrets and decodeJoinPayload rejects tampered secrets, non-HTTPS or userinfo URLs', () => {
	const davLink = QR.encodeJoinPayload({
		provider: 'webdav',
		place: 'Work Notes',
		settings: {
			preset: 'nextcloud',
			server: 'https://cloud.example.org',
			endpoint: 'https://cloud.example.org/remote.php/dav/files/alex/',
			username: 'alex',
			password: 'SUPER_SECRET_PASSWORD',
		},
	});
	const decoded = QR.decodeJoinPayload(davLink);
	assert.deepEqual(decoded, {
		provider: 'webdav',
		place: 'Work Notes',
		draft: {
			preset: 'nextcloud',
			server: 'https://cloud.example.org',
			endpoint: 'https://cloud.example.org/remote.php/dav/files/alex/',
			username: 'alex',
		},
	});

	for (const bad of [
		{v: 1, p: 'webdav', f: 'Notes', e: 'https://cloud.example.org/dav/', password: 'leak'},
		{v: 1, p: 's3', f: 'Notes', e: 'https://s3.us-east-1.amazonaws.com', b: 'b', secretAccessKey: 'leak'},
		{v: 1, p: 'webdav', f: 'Notes', e: 'http://cloud.example.org/dav/'},
		{v: 1, p: 'webdav', f: 'Notes', e: 'https://user:pass@cloud.example.org/dav/'},
		{v: 2, p: 'webdav', f: 'Notes', e: 'https://cloud.example.org/dav/'},
	]) {
		const token = '#join=' + Buffer.from(JSON.stringify(bad), 'utf8').toString('base64url');
		assert.equal(QR.decodeJoinPayload(token), null);
	}
});

test('sync-ui consume(#join=...) pre-fills non-secret WebDAV/S3 coordinates and strips #join= from address bar', async () => {
	const uiSrc = readFileSync(new URL('../notes/sync-ui.js', import.meta.url), 'utf8');
	const joinUrl = QR.encodeJoinPayload({
		provider: 'webdav',
		place: 'Shared Notes',
		settings: {
			preset: 'nextcloud',
			server: 'https://dav.example.com',
			endpoint: 'https://dav.example.com/remote.php/dav/files/maya/',
			username: 'maya',
			password: 'DO_NOT_CARRY',
		},
	});
	const hash = joinUrl.slice(joinUrl.indexOf('#join='));
	const overlay = new Element('dialog'), body = new Element('div'), close = new Element('button'), heading = new Element('h2');
	body.className = 'notes-sync-body'; close.className = 'notes-sync-close'; heading.className = 'settings-section__title';
	overlay.append(heading, close, body);
	const location = {href: 'https://rapier.website/' + hash, protocol: 'https:', origin: 'https://rapier.website', hash, assign: () => {}};
	const ctx = vm.createContext({
		window: {fetch: async () => {}, open: () => {}},
		document: {
			hidden: false,
			body: new Element('body'),
			createElement: tag => new Element(tag),
			importNode: n => n,
			getElementById: id => (id === 'notes-sync-overlay' ? overlay : null),
			querySelector: () => null,
			addEventListener: () => {},
		},
		location,
		history: {replaceState: (_s, _t, url) => { location.hash = url.includes('#') ? url.slice(url.indexOf('#')) : ''; }},
		sessionStorage: {getItem: () => null, setItem: () => {}, removeItem: () => {}},
		navigator: {onLine: true},
		addEventListener: () => {},
		removeEventListener: () => {},
		DOMParser: class { parseFromString() { return {documentElement: new Element('svg')}; } },
		URL, URLSearchParams, DOMException, TextDecoder, TextEncoder,
		RapierStorage: {scope: ''},
		RapierProducts: pageProducts(),
		RapierPro,
		RapierPlatform: {environment: {id: 'web', android: false, native: false, ready: () => Promise.resolve()}, pro: {supported: true, state: () => ({unlocked: false})}},
		_rapierNotes: {index: {notes: {}, conflicts: []}, titles: new Map(), locking: false},
		_rapierNotesStore: {kind: async () => 'opfs', folder: {store: {read: async () => null}}, fileReferences: async () => ({attachments: new Map(), recordings: new Map()})},
		_rapierNotesStorageKind: async () => 'opfs',
		_rapierNotesReady: async () => {},
		_rapierNotesFlush: async () => 's1',
		_rapierMutationStampIsCurrent: () => true,
		_rapierIsDirty: () => false,
		_rapierNotesFolderChanged: async () => {},
		_rapierNotesIsLocked: () => false,
		_rapierNotesBytesWords: n => n + ' B',
		_rapierNotesSyncBoxWear: () => {},
		_rapierNotesEl: (tag, cls, txt = '') => { const e = new Element(tag); e.className = cls || ''; if (txt) e.textContent = txt; return e; },
		_rapierNotesInfoBtn: () => new Element('button'),
		_rapierNotesSheetCloseSvg: () => new Element('span'),
		_rapierBootPathAndQuery: () => '/',
		_rapierProgressOver: () => ({open: () => ({set() {}, end() {}}), release() {}}),
		renderSettings: () => {},
		openDialog: el => { el.open = true; },
		closeDialog: el => { el.open = false; },
		showToast: () => {},
		setTimeout, clearTimeout,
		Date, Math, Object, Array, Set, Map, Promise, JSON, String, Number, Boolean, RegExp, Error, console,
	});
	ctx.globalThis = ctx; ctx.window = ctx; ctx.top = ctx; ctx.fetch = async () => {};
	ctx.RapierNotesSyncSession = {
		WEB_SYNC_PRO: false,
		PROVIDERS: {cloudflare: {label: 'Cloudflare'}},
		OTHER_PROVIDERS: [],
		KEY_PLAIN_PROVIDERS: ['webdav', 's3'],
		KEY_PLAIN_LABELS: {webdav: 'WebDAV', s3: 'S3'},
		PLAIN_DETAIL: 'plain detail',
		...QR,
		isOtherProvider: () => false,
		providerUsesSignIn: () => true,
		providerGate: () => ({ready: true}),
		syncAvailability: () => ({ready: true}),
		createDeviceStorage: () => ({available: false}),
		createRememberedDevice: () => ({available: false}),
		readSyncState: async () => ({}),
		createPlainKeySession: () => ({
			busy: () => false,
			status: async () => ({connection: null, keyHeld: false, rememberAvailable: false, rememberDevice: false, busy: false}),
		}),
	};
	vm.runInContext(uiSrc + '\nglobalThis._rapierNotesSyncUi = _rapierNotesSyncUi;', ctx);
	ctx._rapierNotesSyncUi.consume({hash, params: new URLSearchParams()});
	for (let i = 0; i < 6; i++) await new Promise(setImmediate);

	assert.equal(location.hash, '');
	const inputs = body.querySelectorAll('input');
	const values = inputs.map(el => el.value);
	assert.equal(values.includes('https://dav.example.com'), true);
	assert.equal(values.includes('maya'), true);
	assert.equal(values.includes('Shared Notes'), true);
	const pw = inputs.find(el => el.type === 'password');
	assert.ok(pw);
	assert.equal(pw.value, '');

	const manifest = readFileSync(new URL('../android-sync/src/main/AndroidManifest.xml', import.meta.url), 'utf8');
	assert.equal(manifest.includes('CAMERA'), false);
	const ktQr = readFileSync(new URL('../android-sync/src/main/java/app/rapier/sync/PlainJoinQr.kt', import.meta.url), 'utf8');
	assert.match(ktQr, /encodeJoinUrl/);
	assert.match(ktQr, /decodeJoinUrl/);
});

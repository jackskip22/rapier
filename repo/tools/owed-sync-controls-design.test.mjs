// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {dirname, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';

import * as RapierPro from '../family/pro-state.mjs';
import {pageProducts} from '../family/products.mjs';
import {KEY_PLAIN_LABELS, KEY_PLAIN_PROVIDERS} from '../notes/sync-plain-keys.mjs';
import {OTHER_PROVIDERS, PROVIDERS, providerAvailability, providerUsesSignIn} from '../notes/sync-providers.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

class Element {
	constructor(tag) {
		this.tagName = String(tag).toUpperCase();
		this.children = [];
		this.listeners = new Map();
		this.attributes = {};
		this.dataset = {};
		this.style = {};
		this.className = '';
		this.value = '';
		this.type = '';
		this.disabled = false;
		this.tabIndex = 0;
		this.own = '';
	}
	focus() {}
	set textContent(value) { this.own = String(value); this.children = []; }
	get textContent() { return this.own + this.children.map(child => child.textContent).join(''); }
	append(...nodes) { this.children.push(...nodes); }
	replaceChildren(...nodes) { this.children = nodes; }
	setAttribute(name, value) { this.attributes[name] = String(value); }
	getAttribute(name) { return this.attributes[name] ?? null; }
	toggleAttribute(name, force) {
		const on = force === undefined ? !(name in this.attributes) : !!force;
		if (on) this.attributes[name] = ''; else delete this.attributes[name];
		return on;
	}
	addEventListener(type, cb) {
		if (!this.listeners.has(type)) this.listeners.set(type, []);
		this.listeners.get(type).push(cb);
	}
	click() {
		for (const cb of this.listeners.get('click') || []) cb({target: this});
	}
	matches(selector) {
		return selector.split(',').some(part => {
			const match = /^([a-z]*)(?:\.([\w-]+))?(?:\[type="(\w+)"\])?$/.exec(part.trim());
			if (!match) return false;
			return (!match[1] || this.tagName === match[1].toUpperCase()) &&
				(!match[2] || this.className.split(/\s+/).includes(match[2])) &&
				(!match[3] || this.type === match[3]);
		});
	}
	querySelectorAll(selector) {
		return this.children.flatMap(child => [
			...(child?.matches?.(selector) ? [child] : []),
			...(child?.querySelectorAll?.(selector) || []),
		]);
	}
	querySelector(selector) {
		return this.querySelectorAll(selector)[0] || null;
	}
	walk(out = []) {
		out.push(this);
		for (const child of this.children) if (child && typeof child.walk === 'function') child.walk(out);
		return out;
	}
}

export function auditSyncDom(root) {
	const violations = [];
	const seen = {switches: 0, radiogroups: 0, radios: 0, rapierRows: 0};
	for (const el of root.walk()) {
		if (el.tagName === 'SELECT') violations.push('<select> is forbidden in Sync UI');
		if (el.tagName === 'INPUT') {
			const kind = String(el.type || el.getAttribute('type') || 'text').toLowerCase();
			if (kind === 'checkbox' || kind === 'radio') {
				violations.push(`<input type="${kind}"> is forbidden in Sync UI`);
			} else if (kind !== 'text' && kind !== 'password') {
				violations.push(`unexpected <input type="${kind}"> in Sync UI`);
			}
		}
		if (el.getAttribute('role') === 'switch') {
			seen.switches++;
			if (!/\bonoff-btn\b/.test(el.className)) violations.push('switch control must use Rapier onoff-btn class');
		}
		if (el.getAttribute('role') === 'radiogroup') {
			seen.radiogroups++;
			if (!/\btheme-switcher--joined\b/.test(el.className)) violations.push('joined switcher must use theme-switcher--joined');
		}
		if (el.getAttribute('role') === 'radio') {
			seen.radios++;
			if (el.tagName !== 'BUTTON' || !/\bonoff-btn\b/.test(el.className)) violations.push('radio option must be a Rapier onoff-btn button');
		}
		if (/\bexport-choice\b/.test(el.className)) seen.rapierRows++;
	}
	return {violations, seen};
}

async function mountSyncSheet({platform = 'web', saved = null, companionReady = false, rememberAvailable = false, workspaceCalls = [], workspaceAddress = ''} = {}) {
	const [syncSource, engineSource, notesSource] = await Promise.all([
		readFile(resolve(repoRoot, 'notes/sync-ui.js'), 'utf8'),
		readFile(resolve(repoRoot, 'editor/engine.js'), 'utf8'),
		readFile(resolve(repoRoot, 'notes/notes.js'), 'utf8'),
	]);
	const gate = engineSource.slice(engineSource.indexOf('function _rapierProFeatures()'), engineSource.indexOf('function _rapierAnnouncementTarget()'));
	const storeKind = notesSource.slice(notesSource.indexOf('\tasync kind() {'), notesSource.indexOf('\tqueue(name, job) {'));
	const registrations = Object.fromEntries(OTHER_PROVIDERS.map(id => [id, {clientId: 'test-' + id, redirectUri: 'https://rapier.website/notes'}]));
	Object.assign(registrations, {folder: {}, github: {clientId: 'test-github', redirectUri: 'https://rapier.website/notes'}});

	const overlay = new Element('div'), body = new Element('div'), close = new Element('button'), heading = new Element('p');
	body.className = 'notes-sync-body';
	close.className = 'notes-sync-close';
	heading.className = 'settings-section__title';
	overlay.append(body, close, heading);

	const ready = () => ({ready: true, reason: ''});
	const sessionApi = {
		WEB_SYNC_PRO: false,
		OTHER_PROVIDERS,
		PROVIDERS,
		KEY_PLAIN_PROVIDERS,
		KEY_PLAIN_LABELS,
		providerUsesSignIn,
		syncAvailability: ready,
		r2KeyAvailability: ready,
		providerGate: (id, environment) => providerAvailability(id, {
			environment,
			registration: registrations[id],
			listed: OTHER_PROVIDERS.map(item => ({id: item, ready: true})),
		}),
		workspaceSignInAvailability: ready,
		PLAIN_DETAIL: '',
		plainCorsRule: () => [],
		DRIVE_PICKER: {key: 'k', appId: 'a'},
		pickerRegistered: () => false,
		openDrivePicker: async () => false,
		readSyncState: async () => ({plain: saved}),
		createDeviceStorage: () => ({}),
		createRememberedDevice: () => ({}),
		createProviderSession({provider}) {
			return {
				status: () => ({provider, authorized: !!saved, hasConnection: !!saved, rememberAvailable, rememberDevice: false, busy: false, gate: ready()}),
				inspect: async () => {},
				beginSignIn: async () => 'https://storage.example/auth',
				plainConnect: async () => ({}),
				plainSyncNow: async () => ({}),
				setRememberDevice: async () => {},
				grantDoor: async () => ({granted: true, code: '1234', ownerBound: true, paired: false}),
				revokeDoor: async () => ({granted: false, code: null, ownerBound: false, paired: false}),
				doorStatus: async () => ({granted: false, code: null, ownerBound: false, paired: false}),
				lock: async () => { workspaceCalls.push('lock'); },
				cancelSetup: async () => ({}),
			};
		},
		createPlainKeySession() {
			const keyConn = KEY_PLAIN_PROVIDERS.includes(saved?.provider) ? saved : null;
			return {
				status: async () => ({connection: keyConn, keyHeld: !!keyConn, rememberAvailable, rememberDevice: false}),
				connect: async () => ({}),
				syncNow: async () => ({state: 'synced', attention: [], conflicts: 0}),
				forget: async () => {},
				conflicts: async () => [],
				resolve: async ({file, id}) => ({file, id}),
			};
		},
		createPlainCompanionSession() {
			return {
				status: async () => ({connection: saved?.provider === 'companion' ? saved : null}),
				places: async () => ({places: [{id: 'p1', service: 'cloudflare', label: 'Notes Folder'}]}),
				connect: async () => ({}),
				syncNow: async () => ({state: 'synced', attention: [], conflicts: 0}),
				forget: async () => {},
				conflicts: async () => [],
				resolve: async ({file, id}) => ({file, id}),
			};
		},
		createWorkspaceSignInSession() {
			const wsConn = saved?.provider === 'workspace' ? saved : null;
			let workspace = null;
			return {
				status: () => ({workspace, connection: wsConn, authorized: !!wsConn}),
				selectWorkspace: async origin => { workspaceCalls.push('select ' + origin); workspace = origin; },
				pause: async () => { workspaceCalls.push('pause'); },
				lock: async () => { workspaceCalls.push('lock'); },
				inspect: async () => {},
				signIn: async () => ({url: 'https://storage.example/auth'}),
				finishSignIn: async () => {},
				plainConnect: async () => {},
				plainSyncNow: async () => ({}),
			};
		},
	};

	const storage = new Map();

	if (workspaceAddress) storage.set('rapier-notes-workspace-address', workspaceAddress);
	const host = platform === 'android' && companionReady ? {
		syncTransport: async op => op === 'status'
			? {state: 'ready', listing: true}
			: op === 'places'
				? {places: [{id: 'p1', label: 'Notes Folder'}]}
				: {},
	} : null;

	const context = vm.createContext({
		URL, URLSearchParams, DOMException, console,
		RapierProducts: pageProducts(),
		RapierPro,
		RapierNotesSyncSession: sessionApi,
		RapierStorage: {scope: ''},
		RapierPlatform: {
			environment: {id: platform, ready: () => Promise.resolve()},
			pro: {supported: true, state: () => ({unlocked: true, state: 'unlocked', ownership: 'owned'})},
			...(host ? {host} : {}),
		},
		location: {href: 'https://rapier.website/notes', hash: '', origin: 'https://rapier.website', protocol: 'https:', assign() {}},
		history: {replaceState() {}},
		_rapierBootPathAndQuery: () => '/notes',
		navigator: {onLine: true, storage: {getDirectory: async () => ({})}, clipboard: {writeText: async () => {}}},
		fetch: () => { throw new Error('unexpected network request'); },
		sessionStorage: {getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v)},
		document: {
			hidden: false,
			createElement: tag => new Element(tag),
			querySelector: () => null,
			getElementById: id => id === 'notes-sync-overlay' ? overlay : null,
			addEventListener() {},
		},
		addEventListener() {},
		setTimeout: () => 1,
		clearTimeout() {},
		_rapierUiOpenProSheet: () => true,
		_rapierNotesIsLocked: () => false,
		_rapierNotesReady: async () => {},
		_rapierNotesStore: {attach() {}, folder: {}},
		_rapierNotesHasStore: () => false,
		_rapierNotesDir: async () => ({}),
		_rapierNotesFlush: async () => ({}),
		_rapierMutationStampIsCurrent: () => true,
		_rapierNotesStorageKind: async () => 'persistent',
		_rapierIsDirty: () => false,
		_rapierNotes: {current: null, titles: new Map(), index: {notes: {}}},
		_rapierNotesOpenNote: async () => {},
		_rapierNotesAdoptStored: async () => {},
		rapier: {document: {filename: ''}},
		_rapierNotesFolderChanged: async () => {},
		openDialog() {},
		closeDialog() {},
		renderSettings() {},
		showToast() {},
		_rapierProgressOver: () => ({open: () => ({end() {}}), release() {}}),
	});
	context.window = context;
	context.top = context;
	vm.runInContext(
		'globalThis._rapierNotesStore.kind = ({' + storeKind + '}).kind;\n' + gate + '\n' + syncSource + '\nglobalThis.sheet = _rapierNotesSyncUi;',
		context,
		{filename: 'sync-ui-design-test.js'}
	);
	const settle = async () => {
		for (let i = 0; i < 6; i++) await new Promise(setImmediate);
	};
	return {ui: context.sheet, body, settle};
}

test('Sync source carries zero browser-default checkboxes, selects, or radios', async () => {
	const syncSource = await readFile(resolve(repoRoot, 'notes/sync-ui.js'), 'utf8');
	assert.doesNotMatch(syncSource, /createElement\(\s*['"]select['"]\s*\)/i);
	assert.doesNotMatch(syncSource, /\.type\s*=\s*['"](?:checkbox|radio)['"]/i);
	assert.doesNotMatch(syncSource, /type=["'](?:checkbox|radio)["']/i);
	assert.match(syncSource, /theme-switcher--joined\s+theme-switcher--onoff/);
	assert.match(syncSource, /setAttribute\(\s*['"]role['"]\s*,\s*['"]switch['"]\s*\)/);
	assert.match(syncSource, /setAttribute\(\s*['"]role['"]\s*,\s*['"]radiogroup['"]\s*\)/);
});

test('Website Sync controls use Rapier joined ON/OFF switches, joined switchers, and Rapier rows', async () => {
	const connected = await mountSyncSheet({
		platform: 'web',
		saved: {provider: 'cloudflare', place: 'Rapier Notes'},
		rememberAvailable: true,
	});
	connected.ui.open({initialize: true});
	await connected.settle();
	const cfAudit = auditSyncDom(connected.body);
	assert.deepEqual(cfAudit.violations, []);
	assert.ok(cfAudit.seen.switches >= 1, 'connected sign-in provider renders Rapier joined ON/OFF switch');
	assert.ok(cfAudit.seen.rapierRows >= 1, 'connected sign-in provider renders Rapier choice rows');

	const s3Sheet = await mountSyncSheet({platform: 'web', rememberAvailable: true});
	s3Sheet.ui.open({others: true, initialize: true});
	await s3Sheet.settle();
	const s3Btn = s3Sheet.body.walk().find(el => el.dataset?.syncKey === 'plain-key:s3');
	assert.ok(s3Btn, 'S3-compatible option is rendered');
	s3Btn.click();
	await s3Sheet.settle();
	const s3Audit = auditSyncDom(s3Sheet.body);
	assert.deepEqual(s3Audit.violations, []);
	assert.ok(s3Audit.seen.radiogroups >= 1 && s3Audit.seen.radios >= 2, 'S3-compatible key sheet uses Rapier joined switcher instead of <select>/radio inputs');
	assert.ok(s3Audit.seen.switches >= 1, 'S3-compatible key sheet uses Rapier ON/OFF switch for remember this device');
});

test('Android Sync sheet uses Rapier rows and buttons with zero browser-default form controls', async () => {
	const androidSheet = await mountSyncSheet({platform: 'android', companionReady: true});
	androidSheet.ui.open({others: false, initialize: true});
	await androidSheet.settle();
	const androidAudit = auditSyncDom(androidSheet.body);
	assert.deepEqual(androidAudit.violations, []);
	assert.ok(androidAudit.seen.rapierRows >= 1, 'Android companion sheet renders Rapier choice rows');
});

test('negative control: auditSyncDom catches browser-default checkbox, radio, and select controls', () => {
	const badRoot = new Element('div');
	const badCheck = new Element('input'); badCheck.type = 'checkbox';
	const badRadio = new Element('input'); badRadio.type = 'radio';
	const badSelect = new Element('select');
	badRoot.append(badCheck, badRadio, badSelect);
	const result = auditSyncDom(badRoot);
	assert.equal(result.violations.length, 3);
});

test('Lock reaches a saved Cloudflare workspace and locks its sign-in, not only pauses it', async () => {
	const workspaceCalls = [];
	const {ui, settle} = await mountSyncSheet({workspaceAddress: 'https://notes.example.workers.dev', workspaceCalls});
	await settle();
	await ui.lock();
	assert.deepEqual(workspaceCalls, ['select https://notes.example.workers.dev', 'lock']);
});

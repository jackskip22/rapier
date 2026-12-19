// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {randomBytes, webcrypto} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';

import {declarations} from './check-satellite-support.mjs';
import {createCloudflareDouble} from './live/cloudflare-double.mjs';
import {publicFixtures, SITE} from './live/fixtures.mjs';
import {Miniflare} from './sync-journey-tail.mjs';
import {memoryDevice, pendingStorage} from './witnesses/_notes-rig.mjs';
import {otherWorld, REGISTRATIONS} from './witnesses/_other-storage-fakes.mjs';
import {gitServer} from './witnesses/_sync-plain-github-server.mjs';
import {plainCompanionDouble} from './witnesses/notes-sync-plain-files.mjs';
import * as RapierPro from '../family/pro-state.mjs';
import {pageProducts} from '../family/products.mjs';
import {createFolder} from '../notes/folder.mjs';
import * as History from '../notes/history.mjs';
import * as Integrity from '../notes/integrity.mjs';
import * as Model from '../notes/model.mjs';
import * as Api from '../notes/sync-api.mjs';
import {providerAvailability} from '../notes/sync-providers.mjs';
import * as Trash from '../notes/trash.mjs';
import {createICloudPlainStore, ICLOUD_EMPTY_LINE} from '../notes/plain-icloud.mjs';
import {ICLOUD_FIXTURE_REGISTRATION} from './witnesses/_icloud-cloudkit-fake.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '..');
const te = new TextEncoder();
const td = new TextDecoder('utf-8', {fatal: true});

const PNG_A = new Uint8Array(Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
	'base64'
));
const PNG_B = new Uint8Array(Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
	'base64'
));
const AUDIO_A = Uint8Array.of(0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20, 1, 2, 3);
const AUDIO_B = Uint8Array.of(0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20, 9, 8, 7, 6);

const CF_CONFIG = Object.freeze({...publicFixtures.cloudflare, browserRoundTripVerified: true});
const READY_OTHERS = Object.freeze(Object.keys(Api.PROVIDERS).map(id => Object.freeze({id, ready: true})));

const emptySeed = () => new Map([['notes.json', te.encode(Model.serializeIndex(Model.emptyIndex()))]]);

function makeByteStore(seed = emptySeed()) {
	const data = new Map([...seed].map(([k, v]) => [k, v.slice()]));
	return {
		data,
		kind: 'opfs',
		ascii: false,
		async prepare() { return true; },
		async read(key) { return data.has(key) ? data.get(key).slice() : null; },
		async write(key, bytes) { data.set(key, bytes instanceof Uint8Array ? bytes.slice() : new Uint8Array(bytes)); },
		async remove(key) { data.delete(key); },
		async list(prefix = '') {
			const out = [];
			for (const key of data.keys()) {
				if (!prefix) {
					if (!key.includes('/')) out.push(key);
				} else if (key.startsWith(prefix + '/')) {
					const rest = key.slice(prefix.length + 1);
					if (rest && !rest.includes('/')) out.push(rest);
				}
			}
			return out.sort();
		},
		async removeThumbnails() {},
	};
}

async function withCloudflareDoubles(count, fn) {
	globalThis.__rapierFirstRunMiniflare = {Miniflare, Response: globalThis.Response};
	const shimDir = await mkdtemp(join(tmpdir(), 'first-run-mf-'));
	const shimFile = join(shimDir, 'mf.cjs');
	await writeFile(shimFile, 'module.exports = globalThis.__rapierFirstRunMiniflare;\n');
	process.env.MINIFLARE_MODULE = shimFile;
	const doubles = [];
	try {
		for (let i = 0; i < count; i++) {
			doubles.push(await createCloudflareDouble({
				provider: 'cloudflare',
				repoRoot,
				runId: randomBytes(12).toString('hex'),
				registration: publicFixtures.cloudflare,
			}));
		}
	} finally {
		delete process.env.MINIFLARE_MODULE;
		await rm(shimDir, {recursive: true, force: true});
	}
	try {
		return await fn(...doubles);
	} finally {
		for (const d of doubles) await d.close();
	}
}

async function consentCloudflareUrl(double, authorizeHref) {
	const page = await double.fetch(new Request(authorizeHref));
	assert.equal(page.status, 200);
	const html = await page.text();
	const ticket = /name="id" value="([^"]+)"/.exec(html)?.[1];
	assert.ok(ticket, 'Cloudflare consent double returned a ticket');
	const redirect = await double.fetch(new Request('https://dash.cloudflare.com/__rapier-proof/consent?id=' + encodeURIComponent(ticket)));
	assert.equal(redirect.status, 302);
	return redirect.headers.get('location');
}

class SheetEl {
	constructor(tag) {
		this.tagName = String(tag).toUpperCase();
		this.children = [];
		this.parentElement = null;
		this.listeners = {};
		this.attributes = {};
		this.dataset = {};
		this.style = {};
		this.className = '';
		this.value = '';
		this.type = '';
		this.disabled = false;
		this.own = '';
	}
	set textContent(value) { this.own = String(value ?? ''); this.children = []; }
	get textContent() { return this.own + this.children.map(child => child.textContent).join(''); }
	append(...nodes) {
		for (const node of nodes) {
			if (!node) continue;
			node.parentElement = this;
			this.children.push(node);
		}
	}
	appendChild(node) { this.append(node); return node; }
	replaceChildren(...nodes) {
		for (const child of this.children) child.parentElement = null;
		this.children = [];
		this.own = '';
		this.append(...nodes);
	}
	setAttribute(name, value) {
		this.attributes[name] = String(value);
		if (name.startsWith('data-')) {
			const camel = name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
			this.dataset[camel] = String(value);
		}
	}
	getAttribute(name) { return this.attributes[name] ?? null; }
	toggleAttribute(name, force) {
		const next = force === undefined ? !(name in this.attributes) : !!force;
		if (next) this.attributes[name] = '';
		else delete this.attributes[name];
		return next;
	}
	addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
	dispatch(type, extra = {}) {
		for (const fn of [...(this.listeners[type] || [])]) fn({type, target: this, preventDefault() {}, ...extra});
	}
	click() {
		assert.equal(this.disabled, false, 'control must be enabled before click: ' + this.textContent);
		this.dispatch('click');
	}
	focus() {}
	closest(selector) {
		for (let cur = this; cur; cur = cur.parentElement) if (cur.matches(selector)) return cur;
		return null;
	}
	matches(selector) {
		return selector.split(',').some(branch => {
			const m = /^([a-z]*)(?:\.([\w-]+))?(?:\[([\w-]+)(?:="([^"]*)")?\])?$/i.exec(branch.trim());
			if (!m) return false;
			if (m[1] && this.tagName !== m[1].toUpperCase()) return false;
			if (m[2] && !this.className.split(/\s+/).includes(m[2])) return false;
			if (m[3]) {
				const actual = m[3] === 'type' ? (this.type || this.getAttribute('type')) : (this.getAttribute(m[3]) ?? (m[3] === 'data-value' ? this.dataset.value : null));
				if (actual === null || actual === undefined) return false;
				if (m[4] !== undefined && String(actual) !== m[4]) return false;
			}
			return true;
		});
	}
	querySelectorAll(selector) {
		const out = [];
		const walk = el => {
			for (const child of el.children) {
				if (child.matches(selector)) out.push(child);
				walk(child);
			}
		};
		walk(this);
		return out;
	}
	querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
}

function createSheetHost({
	seed = emptySeed(),
	url = SITE + '/notes',
	platform = 'web',
	fetch: fetchFn = null,
	storage = pendingStorage(),
	remembered = memoryDevice(),
	config = CF_CONFIG,
	others = {registrations: REGISTRATIONS, listed: READY_OTHERS},
	webSyncPro = false,
	proSupported = platform === 'android',
	proUnlocked = true,
	companionTransport = null,
	namespace = 'sheet-host',
} = {}) {
	const syncUiSource = readFileSync(join(repoRoot, 'notes/sync-ui.js'), 'utf8');
	const notesFns = declarations(readFileSync(join(repoRoot, 'notes/notes.js'), 'utf8'), [
		'_rapierNotesIsApp', '_rapierNotesIsLocked', '_rapierNotesSyncPress',
	]);
	const byteStore = makeByteStore(seed);
	const folder = createFolder({store: byteStore, shared: false, namespace: () => namespace, clock: () => 1700000000000});

	const seen = {
		navigations: [],
		toasts: [],
		proRequests: [],
		flushes: 0,
		folderChanges: 0,
		syncSheetOpens: 0,
		companionDoors: 0,
	};
	const windowListeners = new Map();
	const docListeners = new Map();
	const timers = new Map();
	let nextTimerId = 0;
	let pendingActions = 0;
	let proAllowed = proUnlocked;
	let openEditor = null;

	const overlay = new SheetEl('div');
	overlay.id = 'notes-sync-overlay';
	const heading = new SheetEl('h2');
	heading.className = 'settings-section__title';
	const body = new SheetEl('div');
	body.className = 'notes-sync-body';
	const closeBtn = new SheetEl('button');
	closeBtn.className = 'notes-sync-close';
	overlay.append(heading, body, closeBtn);

	const locationObj = {
		href: url,
		hash: new URL(url).hash,
		protocol: new URL(url).protocol,
		origin: new URL(url).origin,
		assign(target) { seen.navigations.push(new URL(target, locationObj.href).href); },
	};
	const win = {
		fetch(...args) {
			if (!fetchFn) throw new Error('unexpected network fetch on offline host');
			return fetchFn(...args);
		},
	};
	win.top = win;

	const notesState = {current: null, syncState: null, locked: false};

	const refreshSyncState = async () => {
		const s = await Api.readSyncState(folder);
		notesState.syncState = s;
		return s;
	};

	const sessionApi = {
		...Api,
		WEB_SYNC_PRO: webSyncPro,
		createPlainRelay: null,
		createDeviceStorage: () => remembered,
		syncAvailability: env => Api.syncAvailability(env, config),
		providerGate: (id, env, winAccess) => winAccess
			? Api.windowsProviderGate(id, winAccess.bootstrap)
			: providerAvailability(id, {environment: env, registration: others.registrations[id], listed: others.listed}),
		workspaceSignInAvailability: () => ({ready: true, reason: ''}),
		async readSyncState(...args) {
			pendingActions++;
			try { return await Api.readSyncState(...args); }
			finally { pendingActions--; }
		},
		createProviderSession(options) {
			const owner = Api.createProviderSession({
				...options,
				config,
				registrations: others.registrations,
				listed: others.listed,
			});
			return Object.freeze(Object.fromEntries(Object.entries(owner).map(([name, value]) => [name,
				typeof value !== 'function' || name === 'status' ? value : (...args) => {
					const res = value(...args);
					if (!res?.then) return res;
					pendingActions++;
					return Promise.resolve(res).finally(() => { pendingActions--; });
				}])));
		},
	};

	const context = vm.createContext({
		console, URL, URLSearchParams, Headers, Request, Response, DOMException,
		TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, Buffer, structuredClone,
		crypto: webcrypto,
		window: win,
		location: locationObj,
		history: {
			replaceState(_state, _title, next) {
				locationObj.href = new URL(next, locationObj.origin).href;
				locationObj.hash = new URL(locationObj.href).hash;
			},
		},
		navigator: {onLine: true},
		sessionStorage: storage,
		addEventListener(type, fn) {
			if (!windowListeners.has(type)) windowListeners.set(type, []);
			windowListeners.get(type).push(fn);
		},
		removeEventListener() {},
		document: {
			hidden: false,
			createElement: tag => new SheetEl(tag),
			createElementNS: (_ns, tag) => new SheetEl(tag),
			getElementById: id => id === 'notes-sync-overlay' ? overlay : null,
			querySelector: () => null,
			querySelectorAll: () => [],
			addEventListener(type, fn) {
				if (!docListeners.has(type)) docListeners.set(type, []);
				docListeners.get(type).push(fn);
			},
		},
		setTimeout(fn, delay) {
			const id = ++nextTimerId;
			timers.set(id, {fn, delay});
			return id;
		},
		clearTimeout(id) { timers.delete(id); },
		openDialog() { seen.syncSheetOpens++; },
		closeDialog() {},
		showToast(msg, kind) { seen.toasts.push({msg, kind}); },
		renderSettings() {},
		_rapierProgressOver: () => ({open: () => ({set() {}, end() {}}), release() {}}),
		RapierStorage: {scope: ''},
		RapierProducts: pageProducts(),
		RapierPro,
		RapierNotesSyncSession: sessionApi,
		RapierNotesHistory: History,
		RapierNotesIntegrity: Integrity,
		RapierNotesTrash: Trash,
		RapierPlatform: {
			environment: {id: platform, android: platform === 'android', ready: async () => {}},
			...(proSupported ? {pro: {supported: true, state: () => ({unlocked: proAllowed, ownership: proAllowed ? 'owned' : 'absent', state: proAllowed ? 'unlocked' : 'locked'})}} : {pro: {supported: false}}),
			host: companionTransport ? {syncTransport: companionTransport} : {},
		},
		_rapierFeatureAllowed: feature => feature === 'sync' ? (!proSupported || proAllowed) : true,
		_rapierRequireFeature(feature, detail) {
			if (!proSupported || proAllowed) return true;
			seen.proRequests.push({feature, ...detail});
			return false;
		},
		_rapierUiSyncOpen() { seen.companionDoors++; },
		_rapierUi: null,
		_rapierCfToggle(opts) { context._rapierNotesSyncUi.open(opts); },
		_rapierNotes: notesState,
		_rapierNotesReady: async () => { await refreshSyncState(); },
		_rapierNotesStore: {kind: async () => platform === 'android' ? 'native' : 'persistent', folder, bytes: byteStore},
		_rapierNotesFlush: async () => {
			seen.flushes++;
			if (openEditor) {
				const snap = await folder.read();
				const entry = snap.index.notes[openEditor.file];
				if (entry) {
					const raw = await byteStore.read(openEditor.file);
					const expectedDigest = raw ? await Integrity.sha256(raw) : undefined;
					if (!raw || td.decode(raw) !== openEditor.text) {
						await folder.save({file: openEditor.file, id: entry.id, expectedDigest, text: openEditor.text});
					}
				}
			}
			return {epoch: 1};
		},
		_rapierMutationStampIsCurrent: () => true,
		_rapierNotesStorageKind: async () => platform === 'android' ? 'native' : 'persistent',
		_rapierIsDirty: () => !!openEditor,
		rapier: {document: {filename: ''}},
		_rapierNotesFolderChanged: async () => {
			seen.folderChanges++;
			await refreshSyncState();
			if (openEditor) {
				const raw = await byteStore.read(openEditor.file);
				if (raw) openEditor.text = td.decode(raw);
			}
		},
		_rapierNotesAdoptStored: async (file) => {
			if (openEditor && openEditor.file === file) {
				const raw = await byteStore.read(file);
				if (raw) openEditor.text = td.decode(raw);
			}
			return true;
		},
		_rapierNotesBytesWords: n => `${n} B`,
		_rapierBootPathAndQuery: () => new URL(locationObj.href).pathname,
	});
	context.window.addEventListener = context.addEventListener;
	vm.runInContext(
		notesFns + '\n' + syncUiSource + '\nglobalThis._rapierNotesSyncUi = _rapierNotesSyncUi;',
		context,
		{filename: 'notes/sync-ui.js'}
	);

	async function settle() {
		for (let idle = 0, last = null; idle < 6;) {
			for (let i = 0; i < 12; i++) await new Promise(resolve => setImmediate(resolve));
			const buttons = body.querySelectorAll('button');
			const shape = body.children.length + ':' + buttons.map(b => (b.disabled ? '0' : '1') + b.textContent).join('|');
			idle = pendingActions || context._rapierNotesSyncUi.status().busy || shape !== last ? 0 : idle + 1;
			last = shape;
		}
		await refreshSyncState();
	}

	const buttonByKey = key => body.querySelectorAll('button').find(b => b.dataset.syncKey === key && !b.disabled);
	const buttonByLabel = label => body.querySelectorAll('button').find(b => b.querySelector('.export-choice__label')?.textContent === label && !b.disabled);
	const pressKey = async key => {
		const btn = buttonByKey(key);
		assert.ok(btn, `expected enabled button [data-sync-key="${key}"], found: ` + body.querySelectorAll('button').map(b => `${b.dataset.syncKey || b.textContent}(disabled=${b.disabled})`).join(', '));
		btn.click();
		await settle();
	};
	const pressLabel = async label => {
		const btn = buttonByLabel(label);
		assert.ok(btn, `expected enabled button "${label}", found: ` + body.querySelectorAll('button').map(b => b.textContent).join(' | '));
		btn.click();
		await settle();
	};

	return {
		ui: context._rapierNotesSyncUi,
		syncPress: opts => context._rapierNotesSyncPress(opts),
		body,
		heading,
		closeSheet: async () => { closeBtn.click(); await settle(); },
		folder,
		data: byteStore.data,
		byteStore,
		storage,
		remembered,
		seen,
		timers,
		settle,
		buttonByKey,
		buttonByLabel,
		pressKey,
		pressLabel,
		setOpenEditor(file, text) {
			openEditor = file ? {file, text} : null;
			notesState.current = file || null;
			context.rapier.document.filename = file || '';
		},
		getOpenEditor: () => openEditor ? {...openEditor} : null,
		setPro(allowed, emitEvent = true) {
			proAllowed = allowed;
			if (emitEvent) {
				for (const fn of windowListeners.get('rapier:pro-changed') || []) fn({type: 'rapier:pro-changed'});
			}
		},
		async close() { await folder.close(); },
	};
}

test("person signs in with Cloudflare, signs out and revokes Account 1, then signs in as Account 2 without leaking Account 2's bearer to Account 1's Worker or trapping an unauthorized saved connection", async () => {
	await withCloudflareDoubles(2, async (cf1, cf2) => {
		let activeAccount = 1;
		const cf1WorkerHost = new URL(cf1.unrelatedRefusal()).hostname;
		const cf2WorkerHost = new URL(cf2.unrelatedRefusal()).hostname;
		const crossAccountRequests = [];

		const fetchRouter = async (input, init) => {
			const req = new Request(input, init);
			const url = new URL(req.url);
			if (url.hostname === cf1WorkerHost) {
				if (activeAccount === 2) {
					crossAccountRequests.push({
						url: req.url,
						method: req.method,
						hasBearer: /^Bearer\s+\S+/i.test(req.headers.get('authorization') || ''),
						workspace: req.headers.get('x-rapier-workspace'),
					});
				}
				return cf1.fetch(req);
			}
			if (url.hostname === cf2WorkerHost) return cf2.fetch(req);
			return (activeAccount === 1 ? cf1 : cf2).fetch(req);
		};

		const tab = {storage: pendingStorage(), remembered: memoryDevice()};
		let host = createSheetHost({fetch: fetchRouter, ...tab});
		await host.folder.create('# Account 1 Note\n\nStays local on device.\n', 'Local.md');

		host.ui.open();
		await host.settle();
		await host.pressKey('cloudflare');
		const callback1 = await consentCloudflareUrl(cf1, host.seen.navigations.at(-1));
		let seed = host.data;
		await host.close();

		host = createSheetHost({seed, url: callback1, fetch: fetchRouter, ...tab});
		host.ui.consume({hash: '', params: new URL(callback1).searchParams});
		await host.settle();
		await host.pressKey('plain-connect');
		assert.equal(host.ui.status().connected, true);

		await host.pressLabel('sign out');

		activeAccount = 2;
		await host.pressKey('cloudflare');
		const callback2 = await consentCloudflareUrl(cf2, host.seen.navigations.at(-1));
		seed = host.data;
		await host.close();

		host = createSheetHost({seed, url: callback2, fetch: fetchRouter, ...tab});
		host.ui.consume({hash: '', params: new URL(callback2).searchParams});
		await host.settle();

		assert.deepEqual(crossAccountRequests, [], "Account 2's OAuth bearer must never be sent to Account 1's Cloudflare Worker");
		assert.ok(host.buttonByKey('plain-connect'), 'Account 2 lands on connect plain files and can sync its own Worker');
		await host.pressKey('plain-connect');
		assert.equal(host.ui.status().connected, true);
		assert.equal(host.ui.status().ready, true);

		const reloadedSeed = host.data;
		await host.close();
		const coldHost = createSheetHost({seed: reloadedSeed, fetch: fetchRouter, storage: pendingStorage(), remembered: memoryDevice()});
		coldHost.ui.open();
		await coldHost.settle();
		assert.ok(coldHost.buttonByKey('plain-forget'), 'unauthenticated saved connection still offers stop syncing plain files');
		await coldHost.pressKey('plain-forget');
		assert.equal(coldHost.ui.status().connected, false);
		await coldHost.close();
	});
});

test("person signs in with OneDrive or GitHub, signs out and revokes, then signs in as another account or moves to Cloudflare without shared device revocation lockout", async () => {
	await withCloudflareDoubles(1, async cf => {
		const world = otherWorld();
		const sharedTab = {storage: pendingStorage(), remembered: memoryDevice()};
		const fetchBoth = async (u, i) => {
			const hostName = new URL(String(u)).hostname;
			if (hostName.endsWith('cloudflare.com') || hostName.endsWith('workers.dev') || new URL(String(u)).pathname.startsWith('/api/sync/cloudflare')) {
				return cf.fetch(new Request(u, i));
			}
			return world.fetch(u, i);
		};

		let host = createSheetHost({fetch: fetchBoth, ...sharedTab});
		await host.folder.create('# Moving from OneDrive\n', 'Move.md');
		host.ui.open({others: true});
		await host.settle();
		await host.pressKey('provider:onedrive');
		const backOneDrive = world.consent(host.seen.navigations.at(-1));
		let seed = host.data;
		await host.close();

		host = createSheetHost({seed, url: backOneDrive, fetch: fetchBoth, ...sharedTab});
		host.ui.consume({hash: '', params: new URL(backOneDrive).searchParams});
		await host.settle();
		await host.pressKey('plain-connect');
		assert.equal(host.ui.status().provider, 'onedrive');

		await host.pressLabel('sign out');
		assert.notEqual(sharedTab.remembered.inspect()?.revocationPending, true, 'OneDrive sign-out erases local credentials without poisoning shared device storage with revocationPending');
		assert.ok(!sharedTab.remembered.inspect()?.payload, 'OneDrive sign-out erases encrypted credential payload');

		seed = host.data;
		await host.close();
		host = createSheetHost({seed, fetch: fetchBoth, ...sharedTab});
		host.ui.open();
		await host.settle();
		await host.pressKey('cloudflare');
		assert.equal(host.seen.navigations.length, 1, 'Cloudflare sign-in starts cleanly after OneDrive sign-out');
		await host.close();

		const git = await gitServer();
		const ghStore = makeByteStore();
		const ghFolder = createFolder({store: ghStore, shared: false, namespace: () => 'gh-signout'});
		try {
		const ghRemembered = memoryDevice();
		const ghPending = pendingStorage();
		const ghReg = {...REGISTRATIONS, github: {on: true, clientId: 'Iv1.fixture', appSlug: 'rapier-sync', redirectUri: 'https://rapier.website/sync/github'}};
		let ghTokenSeq = 0;
		const ghFetch = async (input, init = {}) => {
			const url = new URL(String(input));
			if (url.origin === 'https://rapier.website' && (url.pathname.endsWith('/token') || url.pathname.endsWith('/refresh'))) {
				const n = ++ghTokenSeq;
				return Response.json({access_token: 'ghu_fixture' + n, refresh_token: 'ghr_fixture' + n, token_type: 'bearer', expires_in: 3600, refresh_token_expires_in: 15897600, scope: ''});
			}
			if (url.origin === 'https://api.github.com' && url.pathname === '/user/installations') {
				return Response.json({total_count: 1, installations: [{id: 12, app_slug: 'rapier-sync', repository_selection: 'selected', suspended_at: null, account: {id: 7}, permissions: {contents: 'write', metadata: 'read'}}]});
			}
			if (url.origin === 'https://api.github.com' && url.pathname === '/user/installations/12/repositories') {
				return Response.json({total_count: 1, repositories: [{id: Number(git.metadata.id), node_id: git.metadata.node_id, full_name: git.metadata.full_name, owner: {id: 7}, archived: false, disabled: false, permissions: {push: true}, default_branch: git.metadata.default_branch}]});
			}
			return git.fetch(input, init);
		};
		const ghSession = Api.createProviderSession({
			folder: ghFolder,
			provider: 'github',
			mode: 'provider',
			fetch: ghFetch,
			pendingStorage: ghPending,
			registrations: ghReg,
			listed: READY_OTHERS,
			environment: {url: SITE + '/notes'},
			device: Api.createRememberedDevice({storage: ghRemembered}),
		});
		const authUrl = new URL(await ghSession.beginSignIn());
		assert.equal(authUrl.pathname, '/login/oauth/authorize');
		await ghSession.finishSignIn(`?code=gh-code&state=${authUrl.searchParams.get('state')}`, 'https://rapier.website/sync/github');
		assert.equal(ghSession.status().authorized, true);
		const out = await ghSession.signOut();
		assert.equal(out.revoked, false);
		assert.equal(out.actionRequired, true);
		assert.equal(ghSession.status().revocationPending, false);
		assert.notEqual(ghRemembered.inspect()?.revocationPending, true);
		} finally {
			await ghFolder.close();
			await git.close();
		}
	});
});

test("person edits an open note, then clicks connect plain files (or chooses a Rapier Sync folder on Android) so the open note's latest words sync and enter any same-name conflict", async () => {
	const world = otherWorld();
	const storeA = makeByteStore();
	const folderA = createFolder({store: storeA, shared: false, namespace: () => 'dev-a-flush'});
	await folderA.create('# Shared\n\nWords from Device A.\n', 'Shared.md');
	const sessA = Api.createProviderSession({
		folder: folderA, provider: 'dropbox', mode: 'provider', fetch: world.fetch,
		pendingStorage: pendingStorage(), registrations: REGISTRATIONS, listed: READY_OTHERS,
		environment: {url: SITE + '/notes'}, device: Api.createRememberedDevice({storage: memoryDevice()}),
	});
	const backA = world.consent(await sessA.beginSignIn());
	await sessA.finishSignIn(new URL(backA).search, backA);
	await sessA.plainConnect({place: 'Rapier Notes'});
	await folderA.close();

	const tabB = {storage: pendingStorage(), remembered: memoryDevice()};
	let hostB = createSheetHost({fetch: world.fetch, ...tabB, namespace: 'dev-b-flush'});
	await hostB.folder.create('# Shared\n\nOld initial draft on B.\n', 'Shared.md');
	hostB.ui.open({others: true});
	await hostB.settle();
	await hostB.pressKey('provider:dropbox');
	const backB = world.consent(hostB.seen.navigations.at(-1));
	const seedB = hostB.data;
	await hostB.close();

	hostB = createSheetHost({seed: seedB, url: backB, fetch: world.fetch, ...tabB, namespace: 'dev-b-flush'});
	hostB.ui.consume({hash: '', params: new URL(backB).searchParams});
	await hostB.settle();

	hostB.setOpenEditor('Shared.md', '# Shared\n\nNewest live words typed on Device B!\n');
	await hostB.pressKey('plain-connect');

	const rawSharedB = td.decode(await hostB.byteStore.read('Shared.md'));
	assert.match(rawSharedB, /Newest live words typed on Device B!/, 'open note was flushed before plainConnect reconciled Shared.md');
	assert.match(rawSharedB, /Words from Device A\./, 'Device A version is also preserved in the conflict');
	await hostB.close();

	const double = await plainCompanionDouble();
	const androidHost = createSheetHost({
		platform: 'android',
		url: 'https://appassets.androidplatform.net/rapier.html',
		proSupported: true,
		proUnlocked: true,
		companionTransport: (op, args) => {
			if (op === 'status') return {state: 'ready', listing: true, ready: true};
			if (op === 'plain.status') return {offered: true, outbox: false, destinations: [{id: double.destination, service: 'dropbox', marker: 'a'.repeat(32)}]};
			return double.call(op, args);
		},
		namespace: 'android-flush',
	});
	await androidHost.folder.create('# Phone\n\nInitial.\n', 'Phone.md');
	androidHost.ui.open();
	await androidHost.settle();
	androidHost.setOpenEditor('Phone.md', '# Phone\n\nTyped right before choosing Rapier Sync folder!\n');
	await androidHost.pressKey('plain-place:' + double.destination);
	assert.equal(double.app.read('Phone.md'), '# Phone\n\nTyped right before choosing Rapier Sync folder!\n');
	await androidHost.close();
});

test("in the Android app Sync does nothing, with Rapier Pro on and after it ends: no sheet, no Pro request, no call to Rapier Sync", async () => {
	const double = await plainCompanionDouble();
	const transportCalls = [];
	const companionTransport = async (op, args) => {
		transportCalls.push(op);
		if (op === 'status') return {state: 'ready', listing: true, ready: true};
		if (op === 'plain.status') return {offered: true, outbox: false, destinations: [{id: double.destination, service: 'dropbox', marker: 'a'.repeat(32)}]};
		return double.call(op, args);
	};
	const host = createSheetHost({
		platform: 'android',
		url: 'https://appassets.androidplatform.net/rapier.html',
		proSupported: true,
		proUnlocked: true,
		companionTransport,
		namespace: 'android-pro-end',
	});
	await host.folder.create('# Android Note\n\nMust stay safe when Pro ends.\n', 'Android.md');
	for (const pro of [true, false]) {
		host.setPro(pro, true);
		await host.settle();
		host.syncPress();
		await host.settle();
		assert.equal(host.seen.syncSheetOpens, 0, `the Sync sheet does not open (Pro ${pro})`);
		assert.deepEqual(host.seen.proRequests, [], `Sync asks for no purchase (Pro ${pro})`);
	}
	assert.deepEqual(transportCalls, [], 'Rapier Sync is never queried');
	assert.equal(host.timers.size, 0, 'no background sync timer runs');
	assert.equal(td.decode(await host.byteStore.read('Android.md')), '# Android Note\n\nMust stay safe when Pro ends.\n', 'the note is untouched');
	await host.close();
});

test("person stops syncing plain files and closes the Sync sheet (or opens a Pro-locked saved connection on the website), then switches to Cloudflare or other sync options", async () => {
	await withCloudflareDoubles(1, async cf => {
		const world = otherWorld();
		const fetchBoth = async (u, i) => {
			const parsed = new URL(String(u));
			if (parsed.hostname.endsWith('cloudflare.com') || parsed.hostname.endsWith('workers.dev') || parsed.pathname.startsWith('/api/sync/cloudflare')) {
				return cf.fetch(new Request(u, i));
			}
			return world.fetch(u, i);
		};
		const tab = {storage: pendingStorage(), remembered: memoryDevice()};
		let host = createSheetHost({fetch: fetchBoth, ...tab, namespace: 'move-providers'});
		await host.folder.create('# Portable Note\n\nMoves cleanly across providers.\n', 'Portable.md');

		host.ui.open({others: true});
		await host.settle();
		await host.pressKey('provider:dropbox');
		const backDropbox = world.consent(host.seen.navigations.at(-1));
		let seed = host.data;
		await host.close();

		host = createSheetHost({seed, url: backDropbox, fetch: fetchBoth, ...tab, namespace: 'move-providers'});
		host.ui.consume({hash: '', params: new URL(backDropbox).searchParams});
		await host.settle();
		await host.pressKey('plain-connect');
		assert.equal(host.ui.status().provider, 'dropbox');

		await host.pressKey('plain-forget');
		await host.closeSheet();

		host.ui.open({others: false});
		await host.settle();
		assert.ok(host.buttonByKey('cloudflare'), 'opening main Sync box after stopping Dropbox offers Sign in with Cloudflare');
		assert.equal(host.buttonByKey('plain-connect'), undefined, 'stopped Dropbox form does not hijack Sign in with Cloudflare');

		await host.closeSheet();
		host.ui.open({others: true});
		await host.settle();
		assert.ok(host.buttonByKey('provider:drive'), 'opening other sync options lists Google Drive');
		assert.ok(host.buttonByKey('plain-key:webdav'), 'opening other sync options lists WebDAV');

		await host.closeSheet();
		host.ui.open({others: false});
		await host.settle();
		const navigationsBefore = host.seen.navigations.length;
		await host.pressKey('cloudflare');
		assert.equal(host.seen.navigations.length, navigationsBefore, 'Cloudflare waits while another service is still signed in');
		assert.ok(host.buttonByKey('sign-out'), 'the sheet offers sign out of the service still signed in');
		await host.pressKey('sign-out');

		await host.closeSheet();
		host.ui.open({others: false});
		await host.settle();
		await host.pressKey('cloudflare');
		const callbackCf = await consentCloudflareUrl(cf, host.seen.navigations.at(-1));
		seed = host.data;
		await host.close();

		host = createSheetHost({seed, url: callbackCf, fetch: fetchBoth, ...tab, namespace: 'move-providers'});
		host.ui.consume({hash: '', params: new URL(callbackCf).searchParams});
		await host.settle();
		await host.pressKey('plain-connect');
		assert.equal(host.ui.status().provider, 'cloudflare');
		assert.equal(host.ui.status().ready, true);

		const proWebHost = createSheetHost({
			seed: host.data,
			fetch: fetchBoth,
			webSyncPro: true,
			proSupported: true,
			proUnlocked: true,
			namespace: 'web-pro-move',
		});
		await proWebHost.ui.open();
		await proWebHost.settle();
		await proWebHost.pressKey('plain-forget');
		await proWebHost.closeSheet();
		proWebHost.ui.open({others: true});
		await proWebHost.settle();
		await proWebHost.pressKey('provider:dropbox');
		const backProDropbox = world.consent(proWebHost.seen.navigations.at(-1));
		const seedPro = proWebHost.data;
		await proWebHost.close();

		let authedProHost = createSheetHost({
			seed: seedPro, url: backProDropbox, fetch: fetchBoth,
			webSyncPro: true, proSupported: true, proUnlocked: true,
			storage: proWebHost.storage, remembered: proWebHost.remembered,
			namespace: 'web-pro-move',
		});
		authedProHost.ui.consume({hash: '', params: new URL(backProDropbox).searchParams});
		await authedProHost.settle();
		await authedProHost.pressKey('plain-connect');
		const connectedPaidSeed = authedProHost.data;
		await authedProHost.close();

		const lockedWebHost = createSheetHost({
			seed: connectedPaidSeed, fetch: fetchBoth,
			webSyncPro: true, proSupported: true, proUnlocked: false,
			namespace: 'web-pro-locked',
		});
		lockedWebHost.ui.open({others: false});
		await lockedWebHost.settle();
		assert.ok(lockedWebHost.buttonByKey('plain-forget'), 'saved paid connection with Pro locked still offers stop syncing plain files');
		await lockedWebHost.pressKey('plain-forget');
		assert.equal(lockedWebHost.ui.status().connected, false);
		assert.ok(lockedWebHost.buttonByKey('cloudflare'), 'after stopping locked paid connection, free Sign in with Cloudflare is reachable');
		await lockedWebHost.close();
		await host.close();
	});
});

test("walked journeys: first Cloudflare connect with existing notes/media/cards, second device joining with same-name text/picture/recording/code conflicts, turning Sync off and on again, and clearing browser site data", async () => {
	await withCloudflareDoubles(1, async cf => {
		const cfFetch = (u, i) => cf.fetch(new Request(u, i));

		const tabA = {storage: pendingStorage(), remembered: memoryDevice()};
		let devA = createSheetHost({fetch: cfFetch, ...tabA, namespace: 'clean-dev-a'});
		await devA.folder.create('# Shared\n\nDevice A original paragraph.\n', 'Shared.md');
		await devA.folder.create('# Rich Media\n\n![Shot](attachments/Shot.png)\n[Memo](audio/Memo.m4a)\n', 'Media.md');
		await devA.folder.createAttachment('Shot.png', PNG_A, {exact: true});
		await devA.byteStore.write('audio/Memo.m4a', AUDIO_A);
		await devA.folder.create('export const x = "A";\n', 'util.js');
		await devA.folder.create('# Old Trash\n', 'Bin.md');
		const snapA0 = await devA.folder.read();
		await devA.folder.metadata(snapA0.index, {
			...snapA0.index,
			sections: [{name: 'Projects'}],
			notes: {
				...snapA0.index.notes,
				'Shared.md': {...snapA0.index.notes['Shared.md'], pinned: true, colour: 'sage', category: 'Projects'},
				'Bin.md': {...snapA0.index.notes['Bin.md'], trashed: true, trashedAt: 1700000000000},
			},
		});

		devA.ui.open();
		await devA.settle();
		await devA.pressKey('cloudflare');
		const cbA = await consentCloudflareUrl(cf, devA.seen.navigations.at(-1));
		let seedA = devA.data;
		await devA.close();

		devA = createSheetHost({seed: seedA, url: cbA, fetch: cfFetch, ...tabA, namespace: 'clean-dev-a'});
		devA.ui.consume({hash: '', params: new URL(cbA).searchParams});
		await devA.settle();
		await devA.pressKey('plain-connect');
		assert.equal(devA.ui.status().connected, true);
		assert.equal(devA.ui.status().ready, true);

		const tabB = {storage: pendingStorage(), remembered: memoryDevice()};
		let devB = createSheetHost({fetch: cfFetch, ...tabB, namespace: 'clean-dev-b'});
		await devB.folder.create('# Shared\n\nDevice B independent paragraph.\n', 'Shared.md');
		await devB.folder.create('# B Media\n\n![Shot](attachments/Shot.png)\n[Memo](audio/Memo.m4a)\n', 'BMedia.md');
		await devB.folder.createAttachment('Shot.png', PNG_B, {exact: true});
		await devB.byteStore.write('audio/Memo.m4a', AUDIO_B);
		await devB.folder.create('export const x = "B";\n', 'util.js');

		devB.ui.open();
		await devB.settle();
		await devB.pressKey('cloudflare');
		const cbB = await consentCloudflareUrl(cf, devB.seen.navigations.at(-1));
		const seedB = devB.data;
		await devB.close();

		devB = createSheetHost({seed: seedB, url: cbB, fetch: cfFetch, ...tabB, namespace: 'clean-dev-b'});
		devB.ui.consume({hash: '', params: new URL(cbB).searchParams});
		await devB.settle();
		await devB.pressKey('plain-connect');

		const snapB = await devB.folder.read({bodies: Object.keys((await devB.folder.read()).index.notes)});
		assert.equal(snapB.index.notes['Bin.md'], undefined, 'trashed note on A is not published as live note on B');
		assert.match(td.decode(snapB.bodies.get('Shared.md')), /Device A original paragraph\./);
		assert.match(td.decode(snapB.bodies.get('Shared.md')), /Device B independent paragraph\./);
		const jsFiles = Object.keys(snapB.index.notes).filter(name => name.endsWith('.js'));
		assert.equal(jsFiles.length, 2, 'both util.js versions kept without silent overwrite');
		assert.deepEqual(new Set(jsFiles.map(f => td.decode(snapB.bodies.get(f)))), new Set(['export const x = "A";\n', 'export const x = "B";\n']));
		assert.deepEqual(await devB.byteStore.read('attachments/Shot.png'), PNG_A);
		assert.deepEqual(await devB.byteStore.read('audio/Memo.m4a'), AUDIO_A);
		const bMediaText = td.decode(snapB.bodies.get('BMedia.md'));
		const renamedPic = /attachments\/([^)]+\.png)/.exec(bMediaText)?.[1];
		const renamedAudio = /audio\/([^)]+\.m4a)/.exec(bMediaText)?.[1];
		assert.ok(renamedPic && renamedAudio, 'Device B media links rewritten to conflict-safe filenames');
		assert.deepEqual(await devB.byteStore.read('attachments/' + decodeURIComponent(renamedPic)), PNG_B);
		assert.deepEqual(await devB.byteStore.read('audio/' + decodeURIComponent(renamedAudio)), AUDIO_B);

		await devB.pressKey('conflicts');
		assert.ok(devB.body.querySelectorAll('button').some(b => b.dataset.syncKey === 'conflict-note:Shared.md'), 'review conflicts lists Shared');
		const [sharedConflict] = await devB.ui.noteConflicts('Shared.md');
		assert.ok(sharedConflict, 'Shared.md holds both versions');
		const storedShared = td.decode(await devB.byteStore.read('Shared.md'));
		devB.setOpenEditor('Shared.md', storedShared + '\nTyped under the conflict before choosing.\n');
		await devB.ui.keepVersion(sharedConflict, 0);
		assert.match(td.decode(await devB.byteStore.read('Shared.md')), /Typed under the conflict before choosing\./, 'the typed line was flushed and kept');
		devB.setOpenEditor(null);
		await devB.pressKey('sync');
		await devA.pressKey('sync');

		await devA.pressKey('plain-forget');
		assert.equal(devA.ui.status().connected, false);
		await devA.folder.create('# Offline While Sync Off\n\nAdded with Sync off.\n', 'WhileOff.md');
		await devA.pressKey('plain-connect');
		assert.equal(devA.ui.status().connected, true);

		let wiped = createSheetHost({fetch: cfFetch, storage: pendingStorage(), remembered: memoryDevice(), namespace: 'clean-wiped'});
		wiped.ui.open();
		await wiped.settle();
		await wiped.pressKey('cloudflare');
		const cbWiped = await consentCloudflareUrl(cf, wiped.seen.navigations.at(-1));
		const seedWiped = wiped.data;
		await wiped.close();

		wiped = createSheetHost({seed: seedWiped, url: cbWiped, fetch: cfFetch, storage: wiped.storage, remembered: wiped.remembered, namespace: 'clean-wiped'});
		wiped.ui.consume({hash: '', params: new URL(cbWiped).searchParams});
		await wiped.settle();
		await wiped.pressKey('plain-connect');

		const snapWiped = await wiped.folder.read({bodies: ['Shared.md', 'Media.md', 'BMedia.md', 'WhileOff.md', 'util.js']});
		assert.equal(td.decode(snapWiped.bodies.get('WhileOff.md')), '# Offline While Sync Off\n\nAdded with Sync off.\n');
		assert.equal(snapWiped.index.notes['Shared.md']?.pinned, true, 'card pin restored from .rapier-cards.json');
		assert.equal(snapWiped.index.notes['Shared.md']?.category, 'Projects', 'card section restored from .rapier-cards.json');
		assert.deepEqual(await wiped.byteStore.read('attachments/Shot.png'), PNG_A);
		assert.deepEqual(await wiped.byteStore.read('audio/Memo.m4a'), AUDIO_A);

		await devA.close();
		await devB.close();
		await wiped.close();
	});
});

const FREE_SYNC = ['cloudflare', 'github', 'icloud', 'onedrive', 'companion', 'webdav', 's3', 'workspace'];
const PAID_SYNC = ['drive', 'dropbox'];
const GITHUB_AT_GO_LIVE = Object.freeze({github: Object.freeze({clientId: 'Iv23liOJVS6E01tCaN5Y', appSlug: 'rapier-sync', redirectUri: 'https://rapier.website/sync/github', on: true})});

test('without Pro, the website keeps its free Sync options, Drive, OneDrive and Dropbox stay gray and open no purchase, and Android has no free Sync', async () => {
	const products = pageProducts();
	for (const id of FREE_SYNC) assert.ok(products.WEB_FREE_SYNC.includes(id), id + ' is free on the website');
	for (const id of PAID_SYNC) assert.ok(!products.WEB_FREE_SYNC.includes(id), id + ' stays paid');
	assert.equal(products.APP_FREE_SYNC, undefined, 'Android has no free Sync list');

	const web = createSheetHost({webSyncPro: true, proSupported: true, proUnlocked: false,
		others: {registrations: GITHUB_AT_GO_LIVE, listed: READY_OTHERS}, namespace: 'free-web'});
	web.ui.open({others: true});
	await web.settle();
	for (const key of ['provider:github', 'plain-key:webdav', 'plain-key:s3']) {
		const button = web.buttonByKey(key);
		assert.ok(button, key + ' is offered');
		assert.notEqual(button.style.opacity, '.45', key + ' is not grayed');
		await web.pressKey(key);
		assert.deepEqual(web.seen.proRequests, [], key + ' opens without asking for Pro');
		await web.closeSheet(); web.ui.open({others: true}); await web.settle();
	}
	for (const id of PAID_SYNC) {
		const button = web.body.querySelectorAll('button').find(b => b.dataset.syncKey === 'provider:' + id);
		assert.ok(button, id + ' stays visible');
		assert.equal(button.style.opacity, '.45', id + ' is gray');
		const navigations = web.seen.navigations.length;
		button.click(); await web.settle();
		assert.deepEqual(web.seen.proRequests, [], id + ' opens no purchase');
		assert.equal(web.seen.navigations.length, navigations, id + ' opens no sign-in');
	}
	await web.close();
});

test('on Android, no Sync choice works without Pro and none works with it: the app has no Sync', async () => {
	const double = await plainCompanionDouble();
	const transportCalls = [];
	const companionTransport = async (op, args) => {
		transportCalls.push(op);
		if (op === 'status') return {state: 'ready', listing: true, ready: true};
		if (op === 'plain.status') return {offered: true, outbox: false, destinations: [{id: double.destination, service: 'webdav', marker: 'a'.repeat(32)}]};
		return double.call(op, args);
	};
	const app = createSheetHost({platform: 'android', url: 'https://appassets.androidplatform.net/rapier.html',
		proSupported: true, proUnlocked: false, companionTransport, namespace: 'android-pro-required'});
	await app.folder.create('# Paid\n\nSync is off in the Android app.\n', 'Paid.md');
	for (const pro of [false, true]) {
		app.setPro(pro, true);
		await app.settle();
		const opens = app.seen.syncSheetOpens;
		app.syncPress();
		await app.settle();
		assert.deepEqual(app.seen.proRequests, [], `pressing Sync asks no purchase (Pro ${pro})`);
		assert.equal(app.seen.syncSheetOpens, opens, `the Sync sheet does not open (Pro ${pro})`);
	}
	assert.deepEqual(transportCalls, [], 'Rapier Sync is not queried, with Pro or without');
	await app.close();
});

async function icloudSheet({iphoneNotes = null} = {}) {
	const world = otherWorld();
	const writes = [];
	const fetchWatch = async (u, i) => {
		const url = new URL(String(u));
		if (/\/(records\/modify|zones\/modify|assets\/upload)$/.test(url.pathname) || /contentws\.icloud\.com$/.test(url.hostname)) writes.push(url.pathname);
		return world.fetch(u, i);
	};
	const tab = {storage: pendingStorage(), remembered: memoryDevice()};
	let host = createSheetHost({fetch: fetchWatch, ...tab, namespace: 'icloud-read-only'});
	await host.folder.create('# Written here\n\nStays on this device.\n', 'Here.md');
	host.ui.open({others: true});
	await host.settle();
	await host.pressKey('provider:icloud');
	const back = world.consent(host.seen.navigations.at(-1));
	const seed = host.data;
	await host.close();
	if (iphoneNotes) {
		const raw = /[?&#]ckSession=([^&#]*)/.exec(back)[1];
		const iphone = createICloudPlainStore({...ICLOUD_FIXTURE_REGISTRATION, token: decodeURIComponent(raw), folder: 'Rapier Notes', fetch: world.fetch});
		await iphone.destinationIdentity({create: true});
		for (const [name, text] of Object.entries(iphoneNotes)) await iphone.put(name, new TextEncoder().encode(text), {ifAbsent: true});
	}
	host = createSheetHost({seed, url: back, fetch: fetchWatch, ...tab, namespace: 'icloud-read-only'});
	const returned = new URL(back);
	host.ui.consume({search: returned.search, hash: returned.hash, params: returned.searchParams});
	await host.settle();
	host.ui.open(); await host.settle();
	return {host, writes};
}

test('signed in with Apple on the website, iCloud is read only here: the iPhone\'s notes come in read only, nothing is written', async () => {
	const {host, writes} = await icloudSheet({iphoneNotes: {'From iPhone.md': '# From iPhone\n\nRead here.\n'}});
	assert.ok(host.buttonByKey('sign-out'), 'signed in with Apple, so the sheet offers sign out');
	const words = host.body.textContent;
	assert.ok(words.includes('iCloud is read only here'), 'the sheet says iCloud is read only here: ' + words);
	assert.ok(words.includes('Apple lets Rapier sync iCloud only in Rapier for iPhone. You can still read your notes here.'), 'and why: ' + words);
	assert.equal(host.buttonByKey('plain-connect'), undefined, 'no Sync to press for iCloud');
	assert.equal(host.buttonByKey('sync'), undefined, 'no sync now for iCloud');
	assert.ok(host.buttonByKey('icloud-read'), 'read notes, to read again');
	const {index} = await host.folder.read();
	assert.equal(index.notes['From iPhone.md']?.readOnlyFrom, 'icloud', 'the iPhone\'s note came in, marked read only');
	assert.equal(index.notes['Here.md']?.readOnlyFrom, undefined, 'the note written here stays as it was');
	const now = await host.ui.syncNow();
	assert.equal(now?.synced, false, 'sync now does not run on iCloud');
	assert.deepEqual(writes, [], 'nothing is written to iCloud, and the note written here is never sent');
	await host.close();
});

test('signed in with Apple, an iCloud the iPhone never filled says how to fill it', async () => {
	const {host, writes} = await icloudSheet();
	const words = host.body.textContent;
	assert.ok(words.includes('iCloud is read only here'), words);
	assert.ok(words.includes(ICLOUD_EMPTY_LINE), 'the sheet says how to fill it: ' + words);
	assert.deepEqual(writes, [], 'reading an empty iCloud wrote nothing, not even its zone');
	await host.close();
});

// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {createHash, randomBytes, webcrypto} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {isDeepStrictEqual} from 'node:util';
import vm from 'node:vm';

import {declarations} from './check-satellite-support.mjs';
import {publicFixtures, SITE} from './live/fixtures.mjs';
import {Miniflare} from './sync-journey-tail.mjs';
import {memoryDevice, pendingStorage} from './witnesses/_notes-rig.mjs';
import {REGISTRATIONS} from './witnesses/_other-storage-fakes.mjs';
import * as RapierPro from '../family/pro-state.mjs';
import {receiveCloudflareSetup, RAPIER_SYNC_WORKER_VERSION} from '../cloudflare-setup-server.mjs';
import {readCloudflareSyncIdentity} from '../notes/cloudflare-setup.mjs';
import {createFolder} from '../notes/folder.mjs';
import * as History from '../notes/history.mjs';
import * as Integrity from '../notes/integrity.mjs';
import * as Model from '../notes/model.mjs';
import * as Api from '../notes/sync-api.mjs';
import {providerAvailability} from '../notes/sync-providers.mjs';
import * as Trash from '../notes/trash.mjs';
import {SYNC_SQLITE_WORKER_SOURCE} from '../workspace/sync-sqlite-source.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '..');
const AUTH = 'https://dash.cloudflare.com';
const API = 'https://api.cloudflare.com';
const te = new TextEncoder();
const td = new TextDecoder('utf-8', {fatal: true});
const realDateNow = Date.now.bind(Date);

const PNG_A = new Uint8Array(Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
	'base64',
));
const PNG_B = new Uint8Array(Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
	'base64',
));
const AUDIO_A = Uint8Array.of(0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20, 1, 2, 3, 4);
const AUDIO_B = Uint8Array.of(0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20, 9, 8, 7, 6);

const CF_CONFIG = Object.freeze({...publicFixtures.cloudflare, browserRoundTripVerified: true});
const READY_OTHERS = Object.freeze(Object.keys(Api.PROVIDERS).map(id => Object.freeze({id, ready: true})));
const emptySeed = () => new Map([['notes.json', te.encode(Model.serializeIndex(Model.emptyIndex()))]]);
const json = (value, status = 200, headers = {}) => Response.json(value, {status, headers: {'Cache-Control': 'no-store', ...headers}});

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
	fetch: fetchFn,
	storage = pendingStorage(),
	remembered = memoryDevice(),
	config = CF_CONFIG,
	now = () => realDateNow(),
	namespace = 'cf-life-' + randomBytes(6).toString('hex'),
	apiModule = Api,
} = {}) {
	const syncUiSource = readFileSync(join(repoRoot, 'notes/sync-ui.js'), 'utf8');
	const notesFns = declarations(readFileSync(join(repoRoot, 'notes/notes.js'), 'utf8'), [
		'_rapierNotesIsApp', '_rapierNotesIsLocked', '_rapierNotesSyncPress',
	]);
	const byteStore = makeByteStore(seed);
	const folder = createFolder({store: byteStore, shared: false, namespace: () => namespace, clock: now});
	const seen = {navigations: [], toasts: [], flushes: 0, folderChanges: 0};
	const timers = new Map();
	let nextTimerId = 0, pendingActions = 0;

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
	const win = {fetch: (...args) => fetchFn(...args)};
	win.top = win;
	const notesState = {current: null, syncState: null, locked: false, index: Model.emptyIndex(), titles: new Map()};

	const refreshSyncState = async () => {
		const snap = await folder.read();
		notesState.index = snap.index;
		notesState.syncState = await apiModule.readSyncState(folder);
		return notesState.syncState;
	};

	let lastSession = null;
	const sessionApi = {
		...apiModule,
		WEB_SYNC_PRO: false,
		createPlainRelay: null,
		createDeviceStorage: () => remembered,
		syncAvailability: env => apiModule.syncAvailability(env, config),
		providerGate: (id, env) => providerAvailability(id, {environment: env, registration: REGISTRATIONS[id], listed: READY_OTHERS}),
		workspaceSignInAvailability: () => ({ready: true, reason: ''}),
		async readSyncState(...args) {
			pendingActions++;
			try { return await apiModule.readSyncState(...args); }
			finally { pendingActions--; }
		},
		createProviderSession(options) {
			const owner = apiModule.createProviderSession({
				...options,
				now,
				config,
				registrations: REGISTRATIONS,
				listed: READY_OTHERS,
			});
			lastSession = owner;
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
		history: {replaceState(_s, _t, next) { locationObj.href = new URL(next, locationObj.origin).href; locationObj.hash = new URL(locationObj.href).hash; }},
		navigator: {onLine: true},
		sessionStorage: storage,
		addEventListener() {},
		removeEventListener() {},
		document: {
			hidden: false,
			createElement: tag => new SheetEl(tag),
			createElementNS: (_ns, tag) => new SheetEl(tag),
			getElementById: id => id === 'notes-sync-overlay' ? overlay : null,
			querySelector: () => null,
			querySelectorAll: () => [],
			addEventListener() {},
		},
		setTimeout(fn, delay) { const id = ++nextTimerId; timers.set(id, {fn, delay}); return id; },
		clearTimeout(id) { timers.delete(id); },
		openDialog() {},
		closeDialog() {},
		showToast(msg, kind) { seen.toasts.push({msg, kind}); },
		renderSettings() {},
		_rapierProgressOver: () => ({open: () => ({set() {}, end() {}}), release() {}}),
		RapierStorage: {scope: ''},
		RapierProducts: {WEB_FREE_SYNC: Object.freeze(['cloudflare'])},
		RapierPro,
		RapierNotesSyncSession: sessionApi,
		RapierNotesHistory: History,
		RapierNotesIntegrity: Integrity,
		RapierNotesTrash: Trash,
		RapierPlatform: {environment: {id: 'web', android: false, ready: async () => {}}, pro: {supported: false}, host: {}},
		_rapierFeatureAllowed: () => true,
		_rapierRequireFeature: () => true,
		_rapierUiSyncOpen() {},
		_rapierUi: null,
		_rapierCfToggle(opts) { context._rapierNotesSyncUi.open(opts); },
		_rapierNotes: notesState,
		_rapierNotesReady: async () => { await refreshSyncState(); },
		_rapierNotesStore: {
			kind: async () => 'persistent',
			folder,
			bytes: byteStore,
			async fileReferences() { return {attachments: new Map(), recordings: new Map()}; },
		},
		_rapierNotesFlush: async () => { seen.flushes++; return {epoch: 1}; },
		_rapierMutationStampIsCurrent: () => true,
		_rapierNotesStorageKind: async () => 'persistent',
		_rapierIsDirty: () => false,
		rapier: {document: {filename: ''}},
		_rapierNotesFolderChanged: async () => { seen.folderChanges++; await refreshSyncState(); },
		_rapierNotesAdoptStored: async () => true,
		_rapierNotesBytesWords: n => `${n} B`,
		_rapierBootPathAndQuery: () => new URL(locationObj.href).pathname,
	});
	context.window.addEventListener = context.addEventListener;
	vm.runInContext(notesFns + '\n' + syncUiSource + '\nglobalThis._rapierNotesSyncUi = _rapierNotesSyncUi;', context, {filename: 'notes/sync-ui.js'});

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

	const alerts = () => body.querySelectorAll('p').filter(p => p.getAttribute('role') === 'alert').map(p => p.textContent);
	const buttonByKey = key => body.querySelectorAll('button').find(b => b.dataset.syncKey === key && !b.disabled);
	const pressKey = async key => {
		const btn = buttonByKey(key);
		assert.ok(btn, `expected enabled button [data-sync-key="${key}"], found: ` + body.querySelectorAll('button').map(b => `${b.dataset.syncKey || b.textContent}(disabled=${b.disabled})`).join(', '));
		btn.click();
		await settle();
	};
	const setPlace = value => {
		const input = body.querySelectorAll('input').find(el => el.type !== 'password');
		if (!input) return;
		input.value = value;
		input.dispatch('input');
	};

	return {
		ui: context._rapierNotesSyncUi,
		folder,
		byteStore,
		seen,
		timers,
		storage,
		remembered,
		body,
		alerts,
		buttonByKey,
		pressKey,
		setPlace,
		settle,
		session: () => lastSession,
		async open() { context._rapierNotesSyncUi.open(); await settle(); },
		async close() { await folder.close(); },
	};
}

async function createLifecycleCloudflare({
	subdomain = 'life-account',
	firstSubdomainConflict = false,
	initialWorker = null,
	setupRelay = receiveCloudflareSetup,
	now = () => realDateNow(),
} = {}) {
	const persist = await mkdtemp(join(tmpdir(), 'cf-life-do-'));
	const account = createHash('sha256').update('cf-life-' + randomBytes(8).toString('hex')).digest('hex').slice(0, 32);
	const scriptPath = '/client/v4/accounts/' + account + '/workers/scripts/rapier-sync';
	const pending = new Map(), codes = new Map(), access = new Map(), refresh = new Map();
	const scope = publicFixtures.cloudflare.scopes.join(' ');
	const calls = {management: [], worker: [], oauth: [], deployments: []};

	let currentSubdomain = subdomain;
	let subAttempts = 0;
	let installed = initialWorker ? {...initialWorker} : null;
	const classes = new Set(initialWorker && !initialWorker.foreign ? ['CloudflareSyncFiles', ...(Number(initialWorker.version) >= 5 ? ['CloudflareSyncShard'] : [])] : []);
	let tag = initialWorker && !initialWorker.foreign ? (Number(initialWorker.version) >= 5 ? 'v1' : 'v1') : null;
	let routeEnabled = !!initialWorker;
	let runtime = null;
	let writeFault = null;

	const bindingsFor = version => [
		{type: 'plain_text', name: 'RAPIER_ACCOUNT_ID', text: account},
		{type: 'plain_text', name: 'RAPIER_SYNC_WORKER_VERSION', text: String(version)},
		{type: 'durable_object_namespace', name: 'FILES', class_name: 'CloudflareSyncFiles'},
		...(Number(version) >= 5 ? [{type: 'durable_object_namespace', name: 'SHARDS', class_name: 'CloudflareSyncShard'}] : []),
	];

	async function startRuntime(workerSource, version) {
		if (runtime) await runtime.dispose();
		const realNow = Date.now;
		runtime = new Miniflare({
			cf: false,
			resourcePersistencePath: persist,
			unsafeInspectDurableObjects: true,
			workers: [{
				config: {
					name: 'cf-life-worker',
					compatibilityDate: '2026-10-13',
					manifest: {
						mainModule: 'sync-sqlite-worker.mjs',
						modulesRoot: resolve(repoRoot, 'workspace'),
						modules: {'sync-sqlite-worker.mjs': {type: 'esm', contents: workerSource}},
					},
					env: {
						RAPIER_ACCOUNT_ID: {type: 'text', value: account},
						RAPIER_SYNC_WORKER_VERSION: {type: 'text', value: String(version)},
						FILES: {type: 'durable-object', worker: 'cf-life-worker', exportName: 'CloudflareSyncFiles'},
					},
					exports: {CloudflareSyncFiles: {type: 'durable-object', storage: 'sqlite'}},
				},
				dev: {
					outboundService: {
						type: 'fetcher',
						handler: async req => {
							const res = await management(req);
							return new Response(await res.arrayBuffer(), {status: res.status, headers: res.headers});
						},
					},
				},
			}],
		});
		await runtime.ensureReady();
		const storage = runtime.getStorage('sync');
		const origExec = storage.sql.exec.bind(storage.sql);
		storage.sql.exec = (sqlText, ...params) => {
			if (writeFault && /^\s*(?:INSERT|UPDATE|DELETE)\b/i.test(sqlText)) {
				const err = writeFault(sqlText, params);
				if (err) {
					const savedNow = Date.now;
					Date.now = () => now();
					try { throw err; } finally { Date.now = savedNow; }
				}
			}
			return origExec(sqlText, ...params);
		};
		void realNow;
	}

	if (installed && !installed.foreign) {
		installed.bindings = bindingsFor(installed.version);
		await startRuntime(SYNC_SQLITE_WORKER_SOURCE, installed.version);
	}

	const authorized = request => access.get(request.headers.get('authorization')?.replace(/^Bearer /i, ''))?.active === true;
	const issue = () => {
		const grant = {active: true};
		const bearer = 'cf-life-access-' + randomBytes(16).toString('base64url');
		const renewal = 'cf-life-refresh-' + randomBytes(16).toString('base64url');
		access.set(bearer, grant);
		refresh.set(renewal, grant);
		return json({access_token: bearer, refresh_token: renewal, token_type: 'bearer', expires_in: 3600, scope});
	};

	async function management(request) {
		const url = new URL(request.url);
		calls.management.push({method: request.method, path: url.pathname + url.search});
		if (!authorized(request)) return json({success: false}, 401);
		if (request.method === 'GET' && url.pathname === '/client/v4/accounts') {
			return json({
				success: true,
				result: [{id: account, name: 'Person Cloudflare Account'}],
				result_info: {page: 1, per_page: 50, total_count: 1, total_pages: 1},
			});
		}
		if (request.method === 'GET' && url.pathname === scriptPath + '/settings') {
			if (!installed) return json({success: false}, 404);
			return json({success: true, result: {bindings: installed.bindings}});
		}
		if (url.pathname === '/client/v4/accounts/' + account + '/workers/subdomain') {
			if (request.method === 'GET') {
				return currentSubdomain ? json({success: true, result: {subdomain: currentSubdomain}}) : json({success: false}, 404);
			}
			if (request.method === 'PUT') {
				const body = await request.json();
				subAttempts++;
				if (firstSubdomainConflict && subAttempts === 1) return json({success: false}, 409);
				currentSubdomain = String(body.subdomain).toLowerCase();
				return json({success: true, result: {subdomain: currentSubdomain}});
			}
		}
		if (request.method === 'PUT' && url.pathname === scriptPath) {
			const form = await request.formData();
			const metadata = JSON.parse(String(form.get('metadata')));
			const script = form.get('sync-sqlite-worker.mjs');
			const scriptText = script && typeof script.text === 'function' ? await script.text() : '';
			const migration = metadata.migrations;
			for (const name of migration?.new_sqlite_classes || []) if (classes.has(name)) {
				return json({success: false, errors: [{code: 10074, message: 'Cannot apply new-sqlite-classes migration to existing class ' + name}]}, 400);
			}
			if (migration?.old_tag !== undefined && migration.old_tag !== tag) {
				return json({success: false, errors: [{code: 10073, message: 'Migration old_tag does not match the deployed tag'}]}, 400);
			}
			const migrated = new Set([...classes, ...(migration?.new_sqlite_classes || [])]);
			for (const binding of metadata.bindings || []) if (binding.type === 'durable_object_namespace' && !migrated.has(binding.class_name)) {
				return json({success: false, errors: [{code: 10075, message: 'Missing SQLite Durable Object migration for ' + binding.class_name}]}, 400);
			}
			if (migration?.new_tag) tag = migration.new_tag;
			for (const name of migrated) classes.add(name);
			const version = metadata.bindings?.find(b => b.name === 'RAPIER_SYNC_WORKER_VERSION')?.text || '3';
			installed = {foreign: false, version, bindings: metadata.bindings, source: scriptText};
			calls.deployments.push({metadata, scriptLength: scriptText.length});
			await startRuntime(scriptText, version);
			return json({success: true, result: {id: 'rapier-sync'}});
		}
		if (installed && url.pathname === scriptPath + '/subdomain') {
			if (request.method === 'GET') return json({success: true, result: {enabled: routeEnabled, previews_enabled: false}});
			if (request.method === 'POST') {
				const body = await request.json();
				if (body?.enabled === true) routeEnabled = true;
				return json({success: true, result: {enabled: routeEnabled, previews_enabled: false}});
			}
		}
		return json({success: false}, 502);
	}

	async function oauth(request, url) {
		calls.oauth.push({method: request.method, path: url.pathname});
		if (request.method === 'GET' && url.pathname === '/oauth2/auth') {
			const params = url.searchParams;
			const ticket = randomBytes(12).toString('base64url');
			pending.set(ticket, {state: params.get('state'), challenge: params.get('code_challenge')});
			return new Response(`<form action="/__rapier-proof/consent"><input type="hidden" name="id" value="${ticket}"></form>`, {headers: {'Content-Type': 'text/html'}});
		}
		if (request.method === 'GET' && url.pathname === '/__rapier-proof/consent') {
			const record = pending.get(url.searchParams.get('id'));
			pending.delete(url.searchParams.get('id'));
			const code = randomBytes(16).toString('base64url');
			codes.set(code, record);
			const cb = new URL(publicFixtures.cloudflare.redirectUri);
			cb.searchParams.set('code', code);
			cb.searchParams.set('state', record.state);
			return new Response(null, {status: 302, headers: {Location: cb.href}});
		}
		if (request.method === 'POST' && ['/oauth2/token', '/oauth2/revoke'].includes(url.pathname)) {
			const params = new URLSearchParams(await request.text());
			if (url.pathname === '/oauth2/revoke') {
				const grant = access.get(params.get('token')) || refresh.get(params.get('token'));
				if (grant) grant.active = false;
				return new Response(null, {status: 200});
			}
			if (params.get('grant_type') === 'authorization_code') {
				const record = codes.get(params.get('code'));
				codes.delete(params.get('code'));
				const verifierHash = createHash('sha256').update(params.get('code_verifier') || '').digest('base64url');
				if (!record || verifierHash !== record.challenge) return json({error: 'invalid_grant'}, 400);
				return issue();
			}
			if (params.get('grant_type') === 'refresh_token') {
				const previous = refresh.get(params.get('refresh_token'));
				if (!previous?.active) return json({error: 'invalid_grant'}, 400);
				previous.active = false;
				return issue();
			}
		}
		return json({error: 'unsupported'}, 502);
	}

	const endpointOrigin = () => currentSubdomain ? `https://rapier-sync.${currentSubdomain}.workers.dev` : null;

	return {
		account,
		calls,
		endpointOrigin,
		installed: () => installed,
		setSetupRelay(fn) { setupRelay = fn; },
		setWriteFault(fn) { writeFault = fn; },
		async deleteWorkerInDashboard() {
			if (runtime) { await runtime.dispose(); runtime = null; }
			await rm(persist, {recursive: true, force: true});
			await mkdir(persist, {recursive: true});
			installed = null;
			classes.clear(); tag = null;
			routeEnabled = false;
		},
		async revokeAccessInDashboard() {
			for (const grant of access.values()) grant.active = false;
			for (const grant of refresh.values()) grant.active = false;
			if (installed && !installed.foreign && runtime) {
				try { runtime.getStorage('sync').sql.exec('DELETE FROM devices'); } catch {}
				await startRuntime(installed.source || SYNC_SQLITE_WORKER_SOURCE, installed.version);
			}
		},
		async consent(authorizeHref) {
			const page = await this.fetch(new Request(authorizeHref));
			const ticket = /name="id" value="([^"]+)"/.exec(await page.text())?.[1];
			assert.ok(ticket, 'expected OAuth consent ticket');
			const redirect = await this.fetch(new Request(AUTH + '/__rapier-proof/consent?id=' + encodeURIComponent(ticket)));
			return redirect.headers.get('location');
		},
		async fetch(input, init) {
			const request = input instanceof Request ? (init ? new Request(input, init) : input) : new Request(input, init);
			const url = new URL(request.url);
			if (url.origin === SITE && url.pathname.startsWith('/api/sync/cloudflare')) {
				return setupRelay(request, {__cloudflareFetch: (u, i) => management(new Request(u, i))});
			}
			if (endpointOrigin() && url.origin === endpointOrigin()) {
				calls.worker.push({method: request.method, path: url.pathname + url.search});
				if (!installed || !routeEnabled) return json({error: 'worker_not_found'}, 404);
				if (installed.foreign) return new Response('foreign worker untouched', {status: 200});
				const body = ['GET', 'HEAD', 'OPTIONS'].includes(request.method) ? undefined : await request.arrayBuffer();
				const savedNow = Date.now;
				Date.now = () => now();
				let response;
				try {
					response = await runtime.dispatchFetch(request.url, {method: request.method, headers: request.headers, body});
				} finally {
					Date.now = savedNow;
				}
				return new Response(request.method === 'HEAD' || response.status === 204 ? null : await response.arrayBuffer(), {
					status: response.status,
					headers: response.headers,
				});
			}
			if (url.origin === AUTH) return oauth(request, url);
			throw new Error('Unexpected fetch URL: ' + request.url);
		},
		async close() {
			if (runtime) await runtime.dispose();
			await rm(persist, {recursive: true, force: true});
		},
	};
}

async function signInHost(cf, host) {
	await host.open();
	await host.pressKey('cloudflare');
	assert.equal(host.seen.navigations.length, 1, 'expected redirect to Cloudflare OAuth');
	const callbackHref = await cf.consent(host.seen.navigations.pop());
	const cbUrl = new URL(callbackHref);
	await host.session().finishSignIn(cbUrl.search, cbUrl.href);
	await host.settle();
}

test('person syncs notes, pictures, and recordings when cloudflare free daily limit runs out mid sync and resumes after midnight utc', async t => {
	let clock = Date.parse('2026-10-20T23:58:00Z');
	const cf = await createLifecycleCloudflare({now: () => clock});
	const host = createSheetHost({fetch: (u, i) => cf.fetch(u, i), now: () => clock});
	t.after(async () => { await host.close(); await cf.close(); });

	await host.folder.createAttachment('Map.png', PNG_A, {exact: true});
	await host.folder.create('# Trip\n![map](attachments/Map.png)\n', 'Trip.md');

	await signInHost(cf, host);
	host.setPlace('Notes');
	await host.pressKey('plain-connect');
	assert.deepEqual(host.alerts(), [], 'a synced run says it in the tick line, with no alert');

	await host.folder.createAttachment('Leaf.png', PNG_B, {exact: true});
	await host.folder.createAudio('Field.md', '', AUDIO_A, 'Memo.m4a', {exact: true});
	await host.folder.create('# Field\n![leaf](attachments/Leaf.png)\n[memo](audio/Memo.m4a)\n', 'Field.md');

	let writesAllowedBeforeLimit = 6;
	cf.setWriteFault(() => {
		if (writesAllowedBeforeLimit > 0) {
			writesAllowedBeforeLimit--;
			return null;
		}
		return new Error('Durable Objects free tier daily rows written limit exceeded');
	});

	const workerCallsBefore = cf.calls.worker.length;
	await host.pressKey('sync');

	assert.equal(host.alerts().length, 1, 'Sync sheet must explain why sync stopped at the daily limit');
	const limitWords = host.alerts()[0];
	assert.equal(limitWords, limitWords.toLowerCase(), 'Sync sheet message must be lowercase');
	assert.equal(limitWords.includes(';'), false, 'Sync sheet message must contain no semicolons');
	assert.match(limitWords, /daily limit/);
	assert.match(limitWords, /utc/);
	const workerCallsOnHit = cf.calls.worker.length - workerCallsBefore;
	assert.ok(workerCallsOnHit <= 8, `must not retry 429 5x into an exhausted daily limit (got ${workerCallsOnHit} calls)`);

	clock = Date.parse('2026-10-20T23:59:00Z');
	const beforeRetryCalls = cf.calls.worker.length;
	await host.pressKey('sync');
	assert.equal(cf.calls.worker.length, beforeRetryCalls, 'sync before 00:00 UTC must hold locally without hitting the exhausted Worker');

	clock = Date.parse('2026-10-21T00:00:05Z');
	cf.setWriteFault(null);
	await host.pressKey('sync');
	assert.deepEqual(host.alerts(), [], 'a synced run says it in the tick line, with no alert');

	const peer = createSheetHost({fetch: (u, i) => cf.fetch(u, i), now: () => clock});
	t.after(async () => { await peer.close(); });
	await signInHost(cf, peer);
	peer.setPlace('Notes');
	await peer.pressKey('plain-connect');
	assert.deepEqual(peer.alerts(), [], 'a synced run says it in the tick line, with no alert');
	assert.equal(td.decode(await peer.byteStore.read('Field.md')), '# Field\n![leaf](attachments/Leaf.png)\n[memo](audio/Memo.m4a)\n');
	assert.deepEqual(await peer.byteStore.read('attachments/Leaf.png'), PNG_B);
	assert.deepEqual(await peer.byteStore.read('audio/Memo.m4a'), AUDIO_A);
});

test('person keeps an older page open on one device while rapier ships a newer worker and another device connects in both orders', async t => {
	const v5Dir = await mkdtemp(join(tmpdir(), 'cf-life-v6-'));
	t.after(async () => { await rm(v5Dir, {recursive: true, force: true}); });

	const setupServerV4 = await readFile(join(repoRoot, 'cloudflare-setup-server.mjs'), 'utf8');
	const setupClientV4 = await readFile(join(repoRoot, 'notes/cloudflare-setup.mjs'), 'utf8');
	assert.equal(RAPIER_SYNC_WORKER_VERSION, '5');

	const setupServerV6Path = join(v5Dir, 'cloudflare-setup-server-v6.mjs');
	const setupClientV6Path = join(v5Dir, 'cloudflare-setup-v6.mjs');
	await writeFile(setupServerV6Path, setupServerV4
		.replace("from './notes/provider-http.mjs'", `from ${JSON.stringify(pathToFileURL(join(repoRoot, 'notes/provider-http.mjs')).href)}`)
		.replace("from './workspace/sync-sqlite-source.mjs'", `from ${JSON.stringify(pathToFileURL(join(repoRoot, 'workspace/sync-sqlite-source.mjs')).href)}`)
		.replace("export const RAPIER_SYNC_WORKER_VERSION = '5';", "export const RAPIER_SYNC_WORKER_VERSION = '6';"));
	await writeFile(setupClientV6Path, setupClientV4
		.replace("from './provider-http.mjs'", `from ${JSON.stringify(pathToFileURL(join(repoRoot, 'notes/provider-http.mjs')).href)}`)
		.replace("export const RAPIER_SYNC_WORKER_VERSION = '5';", "export const RAPIER_SYNC_WORKER_VERSION = '6';"));

	const v5Server = await import(pathToFileURL(setupServerV6Path).href);
	const v5Client = await import(pathToFileURL(setupClientV6Path).href);

	const cfA = await createLifecycleCloudflare({subdomain: 'upgrade-order-a'});
	const devA = createSheetHost({fetch: (u, i) => cfA.fetch(u, i), namespace: 'order-a-dev-a'});
	t.after(async () => { await devA.close(); await cfA.close(); });

	await devA.folder.createAttachment('Diagram.png', PNG_A, {exact: true});
	await devA.folder.createAudio('Shared.md', '', AUDIO_A, 'Voice.m4a', {exact: true});
	await devA.folder.create('# Shared\n\nAlpha paragraph.\n\n![d](attachments/Diagram.png)\n[v](audio/Voice.m4a)\n', 'Shared.md');

	await signInHost(cfA, devA);
	devA.setPlace('Notes');
	await devA.pressKey('plain-connect');
	assert.deepEqual(devA.alerts(), [], 'a synced run says it in the tick line, with no alert');
	assert.equal(cfA.installed()?.version, '5');

	cfA.setSetupRelay(v5Server.receiveCloudflareSetup);
	const devB = createSheetHost({fetch: (u, i) => cfA.fetch(u, i), namespace: 'order-a-dev-b'});
	t.after(async () => { await devB.close(); });

	await signInHost(cfA, devB);
	devB.setPlace('Notes');
	await devB.pressKey('plain-connect');
	assert.deepEqual(devB.alerts(), [], 'a synced run says it in the tick line, with no alert');
	assert.equal(cfA.installed()?.version, '6', 'connecting from newer Rapier upgrades rapier-sync in place to v6');
	assert.equal(cfA.calls.deployments.length, 2, 'initial v5 deploy + in-place v6 upgrade without new_sqlite_classes migration error');
	assert.equal(cfA.calls.deployments[1].metadata.migrations, undefined, 'in-place upgrade must omit new_sqlite_classes migration');
	assert.equal(td.decode(await devB.byteStore.read('Shared.md')), '# Shared\n\nAlpha paragraph.\n\n![d](attachments/Diagram.png)\n[v](audio/Voice.m4a)\n');
	assert.deepEqual(await devB.byteStore.read('attachments/Diagram.png'), PNG_A);
	assert.deepEqual(await devB.byteStore.read('audio/Voice.m4a'), AUDIO_A);

	await devB.folder.create('Written after v6 upgrade.\n', 'FromV6.md');
	await devB.pressKey('sync');
	assert.deepEqual(devB.alerts(), [], 'a synced run says it in the tick line, with no alert');

	await devA.pressKey('sync');
	assert.deepEqual(devA.alerts(), [], 'a synced run says it in the tick line, with no alert');
	assert.equal(td.decode(await devA.byteStore.read('FromV6.md')), 'Written after v6 upgrade.\n');
	assert.equal(cfA.installed()?.version, '6', 'older open v5 page never downgrades v6 Worker');

	const openV4Tab = createSheetHost({fetch: (u, i) => cfA.fetch(u, i), namespace: 'order-a-v5-second-tab'});
	t.after(async () => { await openV4Tab.close(); });
	await signInHost(cfA, openV4Tab);
	openV4Tab.setPlace('Notes');
	await openV4Tab.pressKey('plain-connect');
	assert.deepEqual(openV4Tab.alerts(), [], 'a synced run says it in the tick line, with no alert');
	assert.equal(td.decode(await openV4Tab.byteStore.read('FromV6.md')), 'Written after v6 upgrade.\n');

	const cfB = await createLifecycleCloudflare({subdomain: 'upgrade-order-b', initialWorker: {version: '6'}});
	t.after(async () => { await cfB.close(); });

	const wsId = '11111111-1111-4111-8111-111111111111';
	const setupTarget = {
		accountId: cfB.account,
		scriptName: 'rapier-sync',
		subdomain: 'upgrade-order-b',
		endpoint: 'https://rapier-sync.upgrade-order-b.workers.dev',
		storage: 'sqlite',
	};
	await assert.rejects(
		v5Client.readCloudflareSyncIdentity(setupTarget, {
			token: {provider: 'cloudflare', tokenType: 'Bearer', accessToken: 'tok'},
			fetch: async () => Response.json({ok: true, service: 'rapier-cloudflare-sync', version: '5', storage: 'sqlite', workspaceId: wsId},
				{headers: {'X-Rapier-Workspace': wsId}}),
		}),
		err => err.code === 'connection',
	);
	const acceptedWs = await readCloudflareSyncIdentity(setupTarget, {
		token: {provider: 'cloudflare', tokenType: 'Bearer', accessToken: 'tok'},
		fetch: async () => Response.json({ok: true, service: 'rapier-cloudflare-sync', version: '6', storage: 'sqlite', workspaceId: wsId},
			{headers: {'X-Rapier-Workspace': wsId}}),
	});
	assert.equal(acceptedWs, wsId);

	const oldHost = createSheetHost({fetch: (u, i) => cfB.fetch(u, i), namespace: 'order-b-older-setup'});
	t.after(async () => { await oldHost.close(); });
	await signInHost(cfB, oldHost);
	const mgmtBefore = cfB.calls.management.length;
	oldHost.setPlace('Notes');
	await oldHost.pressKey('plain-connect');
	assert.equal(cfB.installed()?.version, '6', 'v6 Worker must never be downgraded by an older v5 setup');
	const writes = cfB.calls.management.slice(mgmtBefore).filter(c => c.method !== 'GET').map(c => [c.method, c.path.split('/').slice(-2).join('/')]);
	assert.ok(writes.length > 0 && writes.every(([method, path]) => method === 'POST' && path === 'rapier-sync/subdomain'),
		'older v5 setup writes only the fixed route when a newer v6 Worker is already installed: ' + JSON.stringify(writes));
	assert.equal(cfB.calls.deployments.length, 0, 'older v5 setup never deploys over a newer Worker');

	const cfC = await createLifecycleCloudflare({subdomain: 'upgrade-order-c', initialWorker: {version: '3'}});
	const devC = createSheetHost({fetch: (u, i) => cfC.fetch(u, i), namespace: 'order-c-v5-page'});
	t.after(async () => { await devC.close(); await cfC.close(); });
	await devC.folder.create('Written before the v5 release.\n', 'Before.md');
	await signInHost(cfC, devC);
	devC.setPlace('Notes');
	await devC.pressKey('plain-connect');
	assert.deepEqual(devC.alerts(), [], 'a synced run says it in the tick line, with no alert');
	assert.equal(cfC.installed()?.version, '5', 'today\'s page upgrades a v3 Worker in place to v5');
	assert.equal(cfC.calls.deployments.length, 1, 'one in-place upgrade deploy');
	assert.deepEqual(cfC.calls.deployments[0].metadata.migrations, {old_tag: 'v1', new_tag: 'v2', new_sqlite_classes: ['CloudflareSyncShard']}, 'the v3 upgrade only adds the shard class');

});

test('person revokes rapier access in the cloudflare dashboard while offline edits wait and signs in again to finish syncing', async t => {
	let clock = Date.parse('2026-10-20T12:00:00Z');
	const cf = await createLifecycleCloudflare({now: () => clock});
	const host = createSheetHost({fetch: (u, i) => cf.fetch(u, i), now: () => clock});
	t.after(async () => { await host.close(); await cf.close(); });

	await host.folder.create('First synced line.\n', 'Journal.md');
	await signInHost(cf, host);
	host.setPlace('Notes');
	await host.pressKey('plain-connect');
	assert.deepEqual(host.alerts(), [], 'a synced run says it in the tick line, with no alert');

	const snap = await host.folder.read();
	const prevDigest = await Integrity.sha256(await host.byteStore.read('Journal.md'));
	await host.folder.createAttachment('Sketch.png', PNG_B, {exact: true});
	await host.folder.createAudio('Journal.md', '', AUDIO_B, 'Clip.m4a', {exact: true});
	await host.folder.save({
		file: 'Journal.md',
		id: snap.index.notes['Journal.md'].id,
		expectedDigest: prevDigest,
		text: 'First synced line.\nAdded offline!\n![s](attachments/Sketch.png)\n[c](audio/Clip.m4a)\n',
	});

	await cf.revokeAccessInDashboard();
	clock += 45_000;

	await host.pressKey('sync');
	assert.deepEqual(host.alerts(), ['sign in again to keep syncing. your notes are safe here.']);
	assert.ok(host.buttonByKey('cloudflare'), 'Sync sheet must offer sign in with cloudflare immediately after revocation');

	const programmatic = await host.ui.syncNow();
	assert.equal(programmatic.synced, false);
	assert.equal(programmatic.reason, 'notes_sync_sign_in_required');

	await host.pressKey('cloudflare');
	const callbackHref = await cf.consent(host.seen.navigations.pop());
	const cbUrl = new URL(callbackHref);
	await host.session().finishSignIn(cbUrl.search, cbUrl.href);
	await host.settle();

	await host.pressKey('sync');
	assert.deepEqual(host.alerts(), [], 'a synced run says it in the tick line, with no alert');

	const peer = createSheetHost({fetch: (u, i) => cf.fetch(u, i), now: () => clock});
	t.after(async () => { await peer.close(); });
	await signInHost(cf, peer);
	peer.setPlace('Notes');
	await peer.pressKey('plain-connect');
	assert.equal(
		td.decode(await peer.byteStore.read('Journal.md')),
		'First synced line.\nAdded offline!\n![s](attachments/Sketch.png)\n[c](audio/Clip.m4a)\n',
	);
	assert.deepEqual(await peer.byteStore.read('attachments/Sketch.png'), PNG_B);
	assert.deepEqual(await peer.byteStore.read('audio/Clip.m4a'), AUDIO_B);
});

test('person hits a foreign rapier-sync worker or deletes rapier-sync in the cloudflare dashboard and recovers to synced', async t => {
	const foreignBindings = [{type: 'plain_text', name: 'CUSTOM_APP', text: 'do-not-touch'}];
	const cfForeign = await createLifecycleCloudflare({
		subdomain: 'foreign-owner',
		initialWorker: {foreign: true, bindings: foreignBindings, source: 'export default {}'},
	});
	const foreignHost = createSheetHost({fetch: (u, i) => cfForeign.fetch(u, i)});
	t.after(async () => { await foreignHost.close(); await cfForeign.close(); });

	await foreignHost.folder.create('Safe local note.\n', 'Local.md');
	await signInHost(cfForeign, foreignHost);
	const mgmtBefore = cfForeign.calls.management.length;
	foreignHost.setPlace('Notes');
	await foreignHost.pressKey('plain-connect');

	assert.deepEqual(
		cfForeign.calls.management.slice(mgmtBefore).filter(c => c.method !== 'GET'),
		[],
		'foreign rapier-sync Worker must never be modified or deleted',
	);
	assert.equal(cfForeign.installed()?.foreign, true);
	assert.equal(foreignHost.alerts().length, 1);
	assert.notEqual(foreignHost.alerts()[0], 'sync is waiting for a connection.', 'must not misreport a foreign Worker as offline');
	assert.equal(foreignHost.alerts()[0].includes(';'), false);
	assert.equal(foreignHost.alerts()[0], foreignHost.alerts()[0].toLowerCase());
	assert.match(foreignHost.alerts()[0], /worker|folder/);

	let clock = Date.parse('2026-10-20T15:00:00Z');
	const cf = await createLifecycleCloudflare({subdomain: 'delete-recover', now: () => clock});
	const host = createSheetHost({fetch: (u, i) => cf.fetch(u, i), now: () => clock});
	t.after(async () => { await host.close(); await cf.close(); });

	await host.folder.createAttachment('Keep.png', PNG_A, {exact: true});
	await host.folder.createAudio('KeepMe.md', '', AUDIO_A, 'Keep.m4a', {exact: true});
	await host.folder.create('# Keep\n![k](attachments/Keep.png)\n[m](audio/Keep.m4a)\n', 'KeepMe.md');

	await signInHost(cf, host);
	host.setPlace('Notes');
	await host.pressKey('plain-connect');
	assert.deepEqual(host.alerts(), [], 'a synced run says it in the tick line, with no alert');

	await cf.deleteWorkerInDashboard();
	await host.folder.create('Written after worker deletion.\n', 'AfterDelete.md');
	await host.pressKey('sync');

	assert.equal(host.alerts().length, 1, 'Sync sheet must surface recovery message when rapier-sync was deleted');
	assert.notEqual(host.alerts()[0], 'sync is waiting for a connection.');
	assert.match(host.alerts()[0], /stop syncing/);
	assert.equal(host.alerts()[0].includes(';'), false);

	await host.pressKey('plain-forget');
	assert.ok(await host.byteStore.read('KeepMe.md'), 'local notes stay on device');
	assert.deepEqual(await host.byteStore.read('attachments/Keep.png'), PNG_A, 'local pictures stay on device');
	assert.deepEqual(await host.byteStore.read('audio/Keep.m4a'), AUDIO_A, 'local recordings stay on device');

	host.setPlace('Notes');
	await host.pressKey('plain-connect');
	assert.deepEqual(host.alerts(), ['sign in again to keep syncing. your notes are safe here.']);
	await signInHost(cf, host);
	host.setPlace('Notes');
	await host.pressKey('plain-connect');
	assert.deepEqual(host.alerts(), [], 'a synced run says it in the tick line, with no alert');
	assert.ok(cf.installed() && !cf.installed().foreign, 'rapier-sync Worker was freshly recreated');

	await cf.revokeAccessInDashboard();
	clock += 3_700_000;
	await host.pressKey('sync');
	assert.deepEqual(host.alerts(), ['sign in again to keep syncing. your notes are safe here.']);
	await cf.deleteWorkerInDashboard();

	await host.pressKey('cloudflare');
	const cb1 = new URL(await cf.consent(host.seen.navigations.pop()));
	await assert.rejects(host.session().finishSignIn(cb1.search, cb1.href), err => err.code === 'connection');
	await host.settle();

	await host.pressKey('plain-forget');
	await signInHost(cf, host);
	host.setPlace('Notes');
	await host.pressKey('plain-connect');
	assert.deepEqual(host.alerts(), [], 'a synced run says it in the tick line, with no alert');

	const peer = createSheetHost({fetch: (u, i) => cf.fetch(u, i)});
	t.after(async () => { await peer.close(); });
	await signInHost(cf, peer);
	peer.setPlace('Notes');
	await peer.pressKey('plain-connect');
	assert.equal(td.decode(await peer.byteStore.read('AfterDelete.md')), 'Written after worker deletion.\n');
	assert.deepEqual(await peer.byteStore.read('attachments/Keep.png'), PNG_A);
	assert.deepEqual(await peer.byteStore.read('audio/Keep.m4a'), AUDIO_A);
});

test('brand new cloudflare account with no workers.dev subdomain and second device signing in keep notes, media, and conflicts clean', async t => {
	const cf = await createLifecycleCloudflare({subdomain: null, firstSubdomainConflict: true});
	const dev1 = createSheetHost({fetch: (u, i) => cf.fetch(u, i), namespace: 'clean-dev-1'});
	const dev2 = createSheetHost({fetch: (u, i) => cf.fetch(u, i), namespace: 'clean-dev-2'});
	t.after(async () => { await dev1.close(); await dev2.close(); await cf.close(); });

	await dev1.folder.createAttachment('Cover.png', PNG_A, {exact: true});
	await dev1.folder.createAudio('Plan.md', '', AUDIO_A, 'Intro.m4a', {exact: true});
	await dev1.folder.create('# Plan\n\nLine one.\n\n![c](attachments/Cover.png)\n[i](audio/Intro.m4a)\n', 'Plan.md');
	await dev1.folder.create('export const answer = 42;\n', 'script.js');

	await signInHost(cf, dev1);
	dev1.setPlace('Notes');
	await dev1.pressKey('plain-connect');
	assert.deepEqual(dev1.alerts(), [], 'a synced run says it in the tick line, with no alert');
	assert.equal(cf.endpointOrigin(), `https://rapier-sync.rapier-${cf.account.slice(0, 20)}.workers.dev`);
	assert.equal(cf.calls.deployments.length, 1);
	assert.ok(!cf.calls.management.some(c => c.path.includes('/r2/')), 'never touches R2');

	await signInHost(cf, dev2);
	dev2.setPlace('Notes');
	await dev2.pressKey('plain-connect');
	assert.deepEqual(dev2.alerts(), [], 'a synced run says it in the tick line, with no alert');
	assert.equal(cf.calls.deployments.length, 1, 'second device reuses existing SQLite Worker without redeploying');
	assert.equal(td.decode(await dev2.byteStore.read('Plan.md')), '# Plan\n\nLine one.\n\n![c](attachments/Cover.png)\n[i](audio/Intro.m4a)\n');
	assert.equal(td.decode(await dev2.byteStore.read('script.js')), 'export const answer = 42;\n');
	assert.deepEqual(await dev2.byteStore.read('attachments/Cover.png'), PNG_A);
	assert.deepEqual(await dev2.byteStore.read('audio/Intro.m4a'), AUDIO_A);

	const s1 = await dev1.folder.read(), s2 = await dev2.folder.read();
	await dev1.folder.save({
		file: 'Plan.md',
		id: s1.index.notes['Plan.md'].id,
		expectedDigest: await Integrity.sha256(await dev1.byteStore.read('Plan.md')),
		text: '# Plan\n\nDevice one edit.\n',
	});
	await dev2.folder.save({
		file: 'Plan.md',
		id: s2.index.notes['Plan.md'].id,
		expectedDigest: await Integrity.sha256(await dev2.byteStore.read('Plan.md')),
		text: '# Plan\n\nDevice two edit.\n',
	});
	await dev1.pressKey('sync');
	await dev2.pressKey('sync');
	await dev1.pressKey('sync');

	const mergedPlan = td.decode(await dev2.byteStore.read('Plan.md'));
	assert.match(mergedPlan, /Device one edit\./);
	assert.match(mergedPlan, /Device two edit\./);
});

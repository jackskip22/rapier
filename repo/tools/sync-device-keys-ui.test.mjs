// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {createHash, randomBytes, webcrypto} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';

import {Miniflare} from './sync-journey-tail.mjs';
import {owned, memoryDevice, pendingStorage} from './witnesses/_notes-rig.mjs';
import {REGISTRATIONS} from './witnesses/_other-storage-fakes.mjs';
import {receiveCloudflareSetup} from '../cloudflare-setup-server.mjs';
import {listProviders} from '../notes/cloud-providers.mjs';
import * as Integrity from '../notes/integrity.mjs';
import * as Api from '../notes/sync-api.mjs';
import {providerAvailability} from '../notes/sync-provider-session.mjs';
import {SYNC_SQLITE_WORKER_SOURCE} from '../workspace/sync-sqlite-source.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sheetSourcePath = join(repoRoot, 'notes/sync-ui.js');

const SITE = 'https://rapier.website';
const AUTH = 'https://dash.cloudflare.com';
const API = 'https://api.cloudflare.com';
const CLOUDFLARE_CONFIG = Object.freeze({
	clientId: 'cf-client-ui-devkeys',
	redirectUri: 'https://rapier.website/notes',
	scopes: Object.freeze(['account.read', 'workers.write', 'offline_access']),
	browserRoundTripVerified: true,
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
	appendChild(n) { this.children.push(n); return n; }
	replaceChildren(...nodes) { this.children = nodes; }
	setAttribute(k, v) { this.attributes[k] = String(v); }
	getAttribute(k) { return this.attributes[k] ?? null; }
	toggleAttribute(k, force) {
		const next = force === undefined ? !(k in this.attributes) : !!force;
		if (next) this.attributes[k] = ''; else delete this.attributes[k];
		return next;
	}
	addEventListener(k, fn) { (this.listeners[k] ||= []).push(fn); }
	click() { if (!this.disabled) for (const fn of this.listeners.click || []) fn({target: this}); }
	focus() {}
	querySelectorAll(selector) {
		const out = [];
		const match = el => selector.split(',').some(part => {
			const m = /^([a-z]*)(?:\.([\w-]+))?(?:\[([\w-]+)="([^"]+)"\])?$/.exec(part.trim());
			return m &&
				(!m[1] || el.tagName === m[1].toUpperCase()) &&
				(!m[2] || el.className.split(/\s+/).includes(m[2])) &&
				(!m[3] || (m[3] === 'type' ? el.type === m[4] : el.attributes[m[3]] === m[4]));
		});
		const walk = el => { for (const c of el.children) { if (match(c)) out.push(c); walk(c); } };
		walk(this);
		return out;
	}
	querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
}

async function createMiniflareCloudflare() {
	const persist = await mkdtemp(join(tmpdir(), 'cf-devkeys-ui-'));
	const account = createHash('sha256').update('ui-' + randomBytes(8).toString('hex')).digest('hex').slice(0, 32);
	const subdomain = 'uidev-' + account.slice(0, 10);
	const endpoint = `https://rapier-sync.${subdomain}.workers.dev`;
	const scriptPath = `/client/v4/accounts/${account}/workers/scripts/rapier-sync`;

	const codes = new Map(), access = new Map(), refresh = new Map();
	const calls = {api: 0, oauth: 0, worker: 0};
	let apiReachable = true, oauthReachable = true;
	let installedVersion = null, migratedSqlite = false, routeEnabled = false, runtime = null;

	const bindingsFor = version => [
		{type: 'plain_text', name: 'RAPIER_ACCOUNT_ID', text: account},
		{type: 'plain_text', name: 'RAPIER_SYNC_WORKER_VERSION', text: String(version)},
		{type: 'durable_object_namespace', name: 'FILES', class_name: 'CloudflareSyncFiles'},
		{type: 'durable_object_namespace', name: 'SHARDS', class_name: 'CloudflareSyncShard'},
	];

	async function startWorker(source, version) {
		if (runtime) await runtime.dispose();
		runtime = new Miniflare({
			cf: false,
			resourcePersistencePath: persist,
			workers: [{
				config: {
					name: 'ui-devkeys-worker',
					compatibilityDate: '2026-10-13',
					manifest: {
						mainModule: 'sync-sqlite-worker.mjs',
						modulesRoot: '/tmp',
						modules: {'sync-sqlite-worker.mjs': {type: 'esm', contents: source}},
					},
					env: {
						RAPIER_ACCOUNT_ID: {type: 'text', value: account},
						RAPIER_SYNC_WORKER_VERSION: {type: 'text', value: String(version)},
						FILES: {type: 'durable-object', worker: 'ui-devkeys-worker', exportName: 'CloudflareSyncFiles'},
					},
					exports: {CloudflareSyncFiles: {type: 'durable-object', storage: 'sqlite'}},
				},
				dev: {outboundService: {type: 'fetcher', handler: req => management(req)}},
			}],
		});
		await runtime.ensureReady();
	}

	const activeToken = req => access.get(req.headers.get('authorization')?.replace(/^Bearer /i, '') || '')?.active === true;

	async function management(request) {
		calls.api++;
		if (!apiReachable) return Response.json({success: false}, {status: 503});
		if (!activeToken(request)) return Response.json({success: false}, {status: 401});
		const url = new URL(request.url);
		if (request.method === 'GET' && url.pathname === '/client/v4/accounts') {
			return Response.json({
				success: true,
				result: [{id: account, name: 'Personal'}],
				result_info: {page: 1, per_page: 50, total_count: 1, total_pages: 1},
			});
		}
		if (request.method === 'GET' && url.pathname === `${scriptPath}/settings`) {
			return installedVersion
				? Response.json({success: true, result: {bindings: bindingsFor(installedVersion)}})
				: Response.json({success: false}, {status: 404});
		}
		if (request.method === 'GET' && url.pathname === `/client/v4/accounts/${account}/workers/subdomain`) {
			return Response.json({success: true, result: {subdomain}});
		}
		if (request.method === 'PUT' && url.pathname === scriptPath) {
			const form = await request.formData();
			const metadata = JSON.parse(String(form.get('metadata')));
			const script = await form.get('sync-sqlite-worker.mjs').text();
			installedVersion = metadata.bindings.find(b => b.name === 'RAPIER_SYNC_WORKER_VERSION').text;
			migratedSqlite = true;
			await startWorker(script, installedVersion);
			return Response.json({success: true, result: {id: 'rapier-sync'}});
		}
		if (installedVersion && url.pathname === `${scriptPath}/subdomain`) {
			if (request.method === 'GET') return Response.json({success: true, result: {enabled: routeEnabled}});
			if (request.method === 'POST') {
				routeEnabled = true;
				return Response.json({success: true, result: {enabled: true}});
			}
		}
		return Response.json({success: false}, {status: 404});
	}

	async function oauth(request, url) {
		calls.oauth++;
		if (!oauthReachable) return Response.json({error: 'oauth_down'}, {status: 503});
		const params = new URLSearchParams(await request.text());
		if (url.pathname === '/oauth2/revoke') {
			const tok = params.get('token');
			const grant = access.get(tok) || refresh.get(tok);
			if (grant) grant.active = false;
			access.delete(tok);
			refresh.delete(tok);
			return new Response(null, {status: 200});
		}
		if (url.pathname === '/oauth2/token' && params.get('grant_type') === 'authorization_code') {
			const rec = codes.get(params.get('code'));
			codes.delete(params.get('code'));
			const challenge = createHash('sha256').update(params.get('code_verifier') || '').digest('base64url');
			if (!rec || rec.challenge !== challenge) return Response.json({error: 'invalid_grant'}, {status: 400});
			const grant = {active: true};
			const acc = 'cf-oauth-acc-' + randomBytes(12).toString('base64url');
			const ref = 'cf-oauth-ref-' + randomBytes(12).toString('base64url');
			access.set(acc, grant);
			refresh.set(ref, grant);
			return Response.json({
				access_token: acc,
				refresh_token: ref,
				token_type: 'Bearer',
				expires_in: 3600,
				scope: CLOUDFLARE_CONFIG.scopes.join(' '),
			});
		}
		return Response.json({error: 'unsupported'}, {status: 400});
	}

	async function fetch(input, init) {
		const request = input instanceof Request ? (init ? new Request(input, init) : input) : new Request(input, init);
		const url = new URL(request.url);
		if (url.origin === SITE && url.pathname.startsWith('/api/sync/cloudflare')) {
			return receiveCloudflareSetup(request, {__cloudflareFetch: (u, i) => management(new Request(u, i))});
		}
		if (url.origin === AUTH) return oauth(request, url);
		if (url.origin === API) return management(request);
		if (url.origin === endpoint) {
			calls.worker++;
			const body = ['GET', 'HEAD', 'OPTIONS'].includes(request.method) ? undefined : await request.arrayBuffer();
			const res = await runtime.dispatchFetch(request.url, {method: request.method, headers: request.headers, body});
			return new Response(request.method === 'HEAD' || res.status === 204 ? null : await res.arrayBuffer(), {
				status: res.status,
				headers: res.headers,
			});
		}
		throw new Error('unexpected fetch: ' + request.url);
	}

	function authorizeRedirect(authUrlString) {
		const authUrl = new URL(authUrlString);
		const code = 'code-' + randomBytes(8).toString('base64url');
		codes.set(code, {challenge: authUrl.searchParams.get('code_challenge')});
		return new URL(`https://rapier.website/notes?code=${encodeURIComponent(code)}&state=${encodeURIComponent(authUrl.searchParams.get('state'))}`);
	}

	return {
		calls,
		fetch,
		authorizeRedirect,
		setCloudflareReachable(ok) { apiReachable = ok; oauthReachable = ok; },
		async dispose() {
			if (runtime) await runtime.dispose();
			await rm(persist, {recursive: true, force: true});
		},
	};
}

function mountSheet({row, fetchFn, userAgent, scope}) {
	const sheetSource = readFileSync(sheetSourcePath, 'utf8');
	const devices = new Map();
	const getDevice = s => { if (!devices.has(s)) devices.set(s, memoryDevice()); return devices.get(s); };
	const listed = listProviders(REGISTRATIONS);
	const pStorage = pendingStorage();
	const redirects = [];
	const sessionApi = {
		...Api,
		WEB_SYNC_PRO: false,
		OTHER_SYNC: REGISTRATIONS,
		OTHER_PROVIDERS: Object.freeze(Object.keys(Api.PROVIDERS)),
		syncAvailability: env => Api.syncAvailability(env, CLOUDFLARE_CONFIG),
		providerGate: (id, env) => providerAvailability(id, {environment: env, registration: REGISTRATIONS[id], listed}),
		createDeviceStorage: ({scope: s}) => getDevice(s),
		createPlainRelay: () => fetchFn,
		createProviderSession: opts => Api.createProviderSession({
			...opts,
			config: CLOUDFLARE_CONFIG,
			registrations: REGISTRATIONS,
			listed,
		}),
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
	const location = {
		href: 'https://rapier.website/notes',
		origin: 'https://rapier.website',
		protocol: 'https:',
		pathname: '/notes',
		search: '',
		hash: '',
		assign: u => redirects.push(u),
	};
	const context = vm.createContext({
		console, crypto: webcrypto, URL, URLSearchParams, Headers, Request, Response, DOMException,
		TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, AbortController, atob, btoa, structuredClone, queueMicrotask, Date, Math, Number,
		window: win,
		location,
		history: {replaceState() {}},
		navigator: {onLine: true, userAgent},
		sessionStorage: pStorage,
		addEventListener() {}, removeEventListener() {},
		document: {
			hidden: false,
			addEventListener() {},
			createElement: t => new SheetEl(t),
			querySelector: () => null,
			getElementById: id => id === 'notes-sync-overlay' ? overlay : null,
		},
		setTimeout: (fn, delay) => delay >= 1500 ? {delay, fn} : setTimeout(fn, delay),
		clearTimeout: () => {},
		openDialog() {}, closeDialog() {}, renderSettings() {}, showToast() {},
		_rapierProgressOver: () => ({open: () => ({end() {}}), release() {}}),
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
		for (let i = 0; i < 6; i++) await new Promise(r => setImmediate(r));
	};
	const buttons = () => body.querySelectorAll('button');
	const findChoice = key => buttons().find(b => b.dataset.syncKey === key || b.querySelector('.export-choice__label')?.textContent === key);
	return {
		ui: context.__ui,
		body,
		location,
		redirects,
		settle,
		buttons,
		findChoice,
		alerts: () => body.querySelectorAll('p[role="alert"]').map(p => p.textContent),
		async press(key) {
			const b = findChoice(key);
			assert.ok(b, 'missing control "' + key + '" among: ' + buttons().map(x => x.dataset.syncKey || x.textContent).join(', '));
			b.click();
			await settle();
		},
	};
}

async function signInAndConnectSheet(sheet, stack) {
	sheet.ui.open();
	await sheet.settle();
	await sheet.press('cloudflare');
	assert.equal(sheet.redirects.length, 1);
	const returned = stack.authorizeRedirect(sheet.redirects.pop());
	sheet.location.href = returned.href;
	sheet.location.search = returned.search;
	sheet.ui.consume({params: returned.searchParams, hash: ''});
	await sheet.settle();
	sheet.location.href = 'https://rapier.website/notes';
	sheet.location.search = '';
	await sheet.press('plain-connect');
}

test('Web Sync sheet lists Cloudflare device keys in Sync style and removes a device at once with zero Cloudflare API calls', async t => {
	const stack = await createMiniflareCloudflare();
	const laptop = owned('ui-devkey-laptop'), phone = owned('ui-devkey-phone');
	t.after(async () => {
		await laptop.folder.close();
		await phone.folder.close();
		await stack.dispose();
	});

	await laptop.folder.create('# Field Notes\n\nFirst entry.\n', 'Field.md');

	const laptopSheet = mountSheet({
		row: laptop,
		fetchFn: stack.fetch,
		userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36',
		scope: '/laptop',
	});
	const phoneSheet = mountSheet({
		row: phone,
		fetchFn: stack.fetch,
		userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36',
		scope: '/phone',
	});

	await signInAndConnectSheet(laptopSheet, stack);
	await signInAndConnectSheet(phoneSheet, stack);
	assert.equal(phone.text('Field.md'), '# Field Notes\n\nFirst entry.\n');

	stack.setCloudflareReachable(false);
	const apiBefore = stack.calls.api;
	const oauthBefore = stack.calls.oauth;

	const devicesChoice = laptopSheet.findChoice('devices');
	assert.ok(devicesChoice, 'connected Cloudflare sheet must expose [data-sync-key="devices"]');
	assert.equal(devicesChoice.querySelector('.export-choice__label')?.textContent, 'devices');
	assert.equal(devicesChoice.querySelector('.export-choice__description')?.textContent, 'see or remove device keys');

	await laptopSheet.press('devices');

	const deviceRows = laptopSheet.buttons().filter(b => b.dataset.syncKey?.startsWith('device-remove:'));
	assert.equal(deviceRows.length, 2, 'both minted devices must appear');

	const renderedText = laptopSheet.body.textContent;
	assert.equal(renderedText.includes(';'), false, 'no semicolons in Sync sheet');
	assert.equal(/on this device/i.test(renderedText), false, 'no "on this device" in connected Sync sheet');
	assert.equal(renderedText.includes('rpk_'), false, 'device secret must never appear in UI');

	const macRow = deviceRows.find(b => b.querySelector('.export-choice__label')?.textContent === 'Mac browser');
	const androidRow = deviceRows.find(b => b.querySelector('.export-choice__label')?.textContent === 'Android browser');
	assert.ok(macRow, 'Mac browser row shown');
	assert.ok(androidRow, 'Android browser row shown');
	assert.match(macRow.querySelector('.export-choice__description')?.textContent || '', /^current\. seen (?:now|\d+[mhd] ago)\. remove$/);
	assert.match(androidRow.querySelector('.export-choice__description')?.textContent || '', /^seen (?:now|\d+[mhd] ago)\. remove$/);

	await laptopSheet.press(androidRow.dataset.syncKey);
	const remainingAfterRemove = laptopSheet.buttons().filter(b => b.dataset.syncKey?.startsWith('device-remove:'));
	assert.equal(remainingAfterRemove.length, 1, 'removed device disappears from list at once');
	assert.equal(remainingAfterRemove[0].querySelector('.export-choice__label')?.textContent, 'Mac browser');

	await phoneSheet.press('sync');
	assert.deepEqual(phoneSheet.alerts(), ['sign in again to keep syncing. your notes are safe here.']);
	assert.ok(phoneSheet.findChoice('cloudflare'), 'removed phone asks to sign in with cloudflare again');
	assert.equal(phone.text('Field.md'), '# Field Notes\n\nFirst entry.\n', 'phone local notes remain safe');

	await laptopSheet.press(macRow.dataset.syncKey);
	assert.ok(laptopSheet.findChoice('cloudflare'), 'removing current device transitions sheet to sign in with cloudflare');
	assert.equal(laptopSheet.buttons().filter(b => b.dataset.syncKey?.startsWith('device-remove:')).length, 0);
	assert.equal(laptop.text('Field.md'), '# Field Notes\n\nFirst entry.\n', 'laptop local notes remain safe');

	assert.equal(stack.calls.api, apiBefore);
	assert.equal(stack.calls.oauth, oauthBefore);
});

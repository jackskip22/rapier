// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {createHash, randomBytes} from 'node:crypto';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {isDeepStrictEqual} from 'node:util';
import {Miniflare} from './sync-journey-tail.mjs';
import {memoryDevice, pendingStorage} from './witnesses/_notes-rig.mjs';
import {receiveCloudflareSetup, RAPIER_SYNC_WORKER_VERSION} from '../cloudflare-setup-server.mjs';
import {createFolder} from '../notes/folder.mjs';
import {createRememberedDevice} from '../notes/sync-device.mjs';
import {createProviderSession} from '../notes/sync-provider-session.mjs';
import {SYNC_SQLITE_WORKER_SOURCE} from '../workspace/sync-sqlite-source.mjs';

const SITE = 'https://rapier.website';
const AUTH = 'https://dash.cloudflare.com';
const API = 'https://api.cloudflare.com';
const CONFIG = Object.freeze({
	clientId: 'rapier-cf-client',
	redirectUri: 'https://rapier.website/notes',
	scopes: Object.freeze(['account.read', 'workers.write', 'offline_access']),
	browserRoundTripVerified: true,
});
const te = new TextEncoder(), td = new TextDecoder();

function memoryNoteFolder(name) {
	const data = new Map();
	const store = {
		read: async k => data.get(k)?.slice() ?? null,
		write: async (k, b) => { data.set(k, new Uint8Array(b).slice()); },
		remove: async k => { data.delete(k); },
		list: async (prefix = '') => [...data.keys()]
			.filter(k => prefix ? k.startsWith(prefix + '/') && !k.slice(prefix.length + 1).includes('/') : !k.includes('/'))
			.map(k => prefix ? k.slice(prefix.length + 1) : k),
	};
	return {data, store, folder: createFolder({store, shared: false, namespace: () => 'devkey-session-' + name})};
}

async function createCloudflareStack({initialVersion = null} = {}) {
	const persist = await mkdtemp(join(tmpdir(), 'cf-devkeys-sess-'));
	const account = createHash('sha256').update('sess-' + randomBytes(8).toString('hex')).digest('hex').slice(0, 32);
	const subdomain = 'devkey-' + account.slice(0, 10);
	const endpoint = `https://rapier-sync.${subdomain}.workers.dev`;
	const scriptPath = `/client/v4/accounts/${account}/workers/scripts/rapier-sync`;

	const codes = new Map(), access = new Map(), refresh = new Map();
	const calls = {api: [], oauth: [], worker: [], deployments: [], buckets: []};
	const scopes = new Set();
	let apiReachable = true, oauthReachable = true;
	let installedVersion = initialVersion;
	let migratedSqlite = initialVersion !== null;
	let routeEnabled = initialVersion !== null;
	let runtime = null, hasR2 = false, bucketExists = false;
	const r2Bucket = 'rapier-sync-' + account.slice(0, 16);

	const bindingsFor = version => [
		{type: 'plain_text', name: 'RAPIER_ACCOUNT_ID', text: account},
		{type: 'plain_text', name: 'RAPIER_SYNC_WORKER_VERSION', text: String(version)},
		{type: 'durable_object_namespace', name: 'FILES', class_name: 'CloudflareSyncFiles'},
		...(Number(version) >= 5 ? [{type: 'durable_object_namespace', name: 'SHARDS', class_name: 'CloudflareSyncShard'}] : []),
		...(hasR2 ? [{type: 'r2_bucket', name: 'R2', bucket_name: r2Bucket}] : []),
	];

	async function startWorker(source, version) {
		if (runtime) await runtime.dispose();
		runtime = new Miniflare({
			cf: false,
			resourcePersistencePath: persist,
			unsafeInspectDurableObjects: true,
			workers: [{
				config: {
					name: 'sess-worker',
					compatibilityDate: '2026-10-13',
					manifest: {
						mainModule: 'sync-sqlite-worker.mjs',
						modulesRoot: '/tmp',
						modules: {'sync-sqlite-worker.mjs': {type: 'esm', contents: source}},
					},
					env: {
						RAPIER_ACCOUNT_ID: {type: 'text', value: account},
						RAPIER_SYNC_WORKER_VERSION: {type: 'text', value: String(version)},
						...(hasR2 ? {R2: {type: 'r2'}} : {}),
						FILES: {type: 'durable-object', worker: 'sess-worker', exportName: 'CloudflareSyncFiles'},
					},
					exports: {CloudflareSyncFiles: {type: 'durable-object', storage: 'sqlite'}},
				},
				dev: {
					outboundService: {
						type: 'fetcher',
						handler: async req => management(req),
					},
				},
			}],
		});
		await runtime.ensureReady();
	}

	if (initialVersion !== null) {
		await startWorker(SYNC_SQLITE_WORKER_SOURCE, initialVersion);
	}

	const activeToken = req => access.get(req.headers.get('authorization')?.replace(/^Bearer /i, '') || '')?.active === true;

	async function management(request) {
		const url = new URL(request.url);
		calls.api.push({method: request.method, path: url.pathname + url.search});
		if (!apiReachable) return Response.json({success: false}, {status: 503});
		if (!activeToken(request)) return Response.json({success: false}, {status: 401});
		if (request.method === 'GET' && url.pathname === '/client/v4/accounts') {
			return Response.json({
				success: true,
				result: [{id: account, name: 'Test Account'}],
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
		if (url.pathname.startsWith(`/client/v4/accounts/${account}/r2/buckets`)) {
			if (!scopes.has('workers-r2.write')) return Response.json({success: false, errors: [{code: 10000}]}, {status: 403});
			if (request.method === 'GET') return bucketExists ? Response.json({success: true, result: {name: r2Bucket}})
				: Response.json({success: false, errors: [{code: 10006}]}, {status: 404});
			const body = await request.json(); assert.equal(body.name, r2Bucket); assert.equal(body.storageClass, 'Standard');
			bucketExists = true; calls.buckets.push(body);
			return Response.json({success: true, result: {name: r2Bucket}});
		}
		if (request.method === 'PUT' && url.pathname === scriptPath) {
			const form = await request.formData();
			const metadata = JSON.parse(String(form.get('metadata')));
			const script = await form.get('sync-sqlite-worker.mjs').text();
			if (!migratedSqlite) {
				assert.deepEqual(metadata.migrations, {new_tag: 'v1', new_sqlite_classes: ['CloudflareSyncFiles', 'CloudflareSyncShard']});
			} else if (Number(installedVersion) < 5) {
				assert.deepEqual(metadata.migrations, {old_tag: 'v1', new_tag: 'v2', new_sqlite_classes: ['CloudflareSyncShard']}, 'an older Worker only gains the shard class');
			} else {
				assert.equal(metadata.migrations, undefined, 'in-place upgrade must not re-run new_sqlite_classes migration');
			}
			const nextVer = metadata.bindings.find(b => b.name === 'RAPIER_SYNC_WORKER_VERSION').text;
			hasR2 = metadata.bindings.some(b => b.name === 'R2');
			assert.ok(isDeepStrictEqual(metadata.bindings, bindingsFor(nextVer)));
			installedVersion = nextVer;
			migratedSqlite = true;
			calls.deployments.push({version: nextVer, metadata});
			await startWorker(script, nextVer);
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
		calls.oauth.push({method: request.method, path: url.pathname});
		if (!oauthReachable) return Response.json({error: 'oauth_unreachable'}, {status: 503});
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
			if (rec.scopes.includes('workers-r2.write')) scopes.add('workers-r2.write');
			const acc = 'cf-oauth-access-' + randomBytes(12).toString('base64url');
			const ref = 'cf-oauth-refresh-' + randomBytes(12).toString('base64url');
			access.set(acc, grant);
			refresh.set(ref, grant);
			return Response.json({
				access_token: acc,
				refresh_token: ref,
				token_type: 'Bearer',
				expires_in: 3600,
				scope: rec.scopes.join(' '),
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
		if (url.origin === endpoint) {
			calls.worker.push({method: request.method, path: url.pathname + url.search, auth: request.headers.get('authorization')});
			if (!installedVersion || !routeEnabled) return Response.json({error: 'not_found'}, {status: 404});
			const body = ['GET', 'HEAD', 'OPTIONS'].includes(request.method) ? undefined : await request.arrayBuffer();
			const res = await runtime.dispatchFetch(request.url, {method: request.method, headers: request.headers, body});
			return new Response(request.method === 'HEAD' || res.status === 204 ? null : await res.arrayBuffer(), {
				status: res.status,
				headers: res.headers,
			});
		}
		throw new Error('Unexpected fetch URL: ' + request.url);
	}

	function issueAuthCallback(beginUrl) {
		const u = new URL(beginUrl);
		const code = 'code-' + randomBytes(8).toString('base64url');
		codes.set(code, {challenge: u.searchParams.get('code_challenge'), state: u.searchParams.get('state'), scopes: (u.searchParams.get('scope') || '').split(' ').filter(Boolean)});
		return `${CONFIG.redirectUri}?code=${encodeURIComponent(code)}&state=${encodeURIComponent(u.searchParams.get('state'))}`;
	}

	return {
		account,
		endpoint,
		calls,
		fetch,
		issueAuthCallback,
		activeOAuthCount: () => [...new Set([...access.values(), ...refresh.values()])].filter(g => g.active).length,
		installedVersion: () => installedVersion,
		workerHasR2: () => hasR2,
		setControlPlaneReachable(v) { apiReachable = v; oauthReachable = v; },
		async inspectDevicesTable() {
			const s = await runtime.unsafeGetDurableObjectStorage('sess-worker', 'CloudflareSyncFiles', {name: 'sync'});
			return s.exec('SELECT id, key_hash, name, created_at, last_seen FROM devices');
		},
		async close() {
			if (runtime) await runtime.dispose();
			await rm(persist, {recursive: true, force: true});
		},
	};
}


const open = name => {
	const mem = memoryNoteFolder(name), rawDevice = memoryDevice();
	return {mem, make: cf => createProviderSession({folder: mem.folder, fetch: cf.fetch, pendingStorage: pendingStorage(),
		device: createRememberedDevice({storage: rawDevice}), config: CONFIG, environment: {url: 'https://rapier.website/notes', deviceName: 'Android browser'}})};
};

test('R2 is turned on from a device-key page by a fresh sign-in with the R2 scope, and the page returns to a device key', async t => {
	const cf = await createCloudflareStack();
	t.after(() => cf.close());
	const {mem, make} = open('one');
	t.after(() => mem.folder.close());
	await mem.folder.create('# Alpha\nWords.\n', 'Alpha.md');
	const session = make(cf);
	const first = await session.beginSignIn();
	assert.ok(!(new URL(first).searchParams.get('scope') || '').includes('workers-r2.write'), 'the first sign-in does not ask for R2');
	const back = cf.issueAuthCallback(first);
	await session.finishSignIn(new URL(back).search, back);
	await session.plainConnect({place: 'Rapier Notes'});
	assert.equal(cf.activeOAuthCount(), 0);

	cf.calls.api.length = 0;
	const before = await session.cloudflareStorage();
	assert.equal(before.r2Enabled, false);
	assert.equal(cf.calls.api.length, 0, 'storage is read with the device key, no control-plane call');

	await assert.rejects(session.enableCloudflareR2(), error => error.code === 'r2_scope_required');
	assert.equal(cf.calls.api.length, 0);
	assert.equal(cf.calls.buckets.length, 0);

	const again = await session.beginSignIn({r2: true});
	assert.ok(new URL(again).searchParams.get('scope').split(' ').includes('workers-r2.write'));
	const callback = cf.issueAuthCallback(again);
	const done = await session.finishSignIn(new URL(callback).search, callback);
	assert.equal(done.r2Upgrade, true);
	assert.equal(session.status().hasR2Scope, true);

	const enabled = await session.enableCloudflareR2();
	assert.equal(enabled.r2Enabled, true);
	assert.equal(cf.workerHasR2(), true);
	assert.deepEqual(cf.calls.buckets, [{name: 'rapier-sync-' + cf.account.slice(0, 16), storageClass: 'Standard'}]);
	assert.equal(cf.installedVersion(), '5', 'one Worker version');

	const run = await session.plainSyncNow();
	assert.equal(run.state, 'synced');
	assert.equal(cf.activeOAuthCount(), 0, 'the R2 sign-in is revoked once the page has a device key again');
	cf.setControlPlaneReachable(false);
	cf.calls.api.length = 0;
	await mem.folder.create('# Beta\nOffline from the control plane.\n', 'Beta.md');
	assert.equal((await session.plainSyncNow()).state, 'synced');
	assert.equal(cf.calls.api.length, 0);
	assert.equal((await session.cloudflareStorage()).r2Enabled, true);
});

test('a plain sign-in reports no R2 upgrade', async t => {
	const cf = await createCloudflareStack();
	t.after(() => cf.close());
	const {mem, make} = open('two');
	t.after(() => mem.folder.close());
	const session = make(cf);
	const url = await session.beginSignIn();
	const callback = cf.issueAuthCallback(url);
	const done = await session.finishSignIn(new URL(callback).search, callback);
	assert.notEqual(done?.r2Upgrade, true);
});

test('a cancelled or failed R2 sign-in leaves the page on its old device key, syncing', async t => {
	const cf = await createCloudflareStack();
	t.after(() => cf.close());
	const {mem, make} = open('three');
	t.after(() => mem.folder.close());
	await mem.folder.create('# Alpha\nWords.\n', 'Alpha.md');
	const session = make(cf);
	const first = await session.beginSignIn();
	const back = cf.issueAuthCallback(first);
	await session.finishSignIn(new URL(back).search, back);
	await session.plainConnect({place: 'Rapier Notes'});
	const before = await cf.inspectDevicesTable();

	await session.beginSignIn({r2: true});
	await session.cancelSetup?.();
	cf.setControlPlaneReachable(false);
	cf.calls.api.length = 0;
	await mem.folder.create('# Beta\nStill syncing.\n', 'Beta.md');
	assert.equal((await session.plainSyncNow()).state, 'synced', 'the old device key still syncs after a cancelled R2 sign-in');
	assert.equal(cf.calls.api.length, 0);

	cf.setControlPlaneReachable(true);
	const again = await session.beginSignIn({r2: true});
	const callback = cf.issueAuthCallback(again).replace(/state=[^&]+/, 'state=wrong');
	await assert.rejects(session.finishSignIn(new URL(callback).search, callback));
	cf.setControlPlaneReachable(false);
	await mem.folder.create('# Gamma\nStill syncing.\n', 'Gamma.md');
	assert.equal((await session.plainSyncNow()).state, 'synced', 'and after a failed one');
	assert.equal((await cf.inspectDevicesTable()).length, before.length, 'no second device was made');
});

test('the free-tier limit is read and changed with the device key, and no control-plane call is made', async t => {
	const cf = await createCloudflareStack();
	t.after(() => cf.close());
	const {mem, make} = open('four');
	t.after(() => mem.folder.close());
	const session = make(cf);
	const url = await session.beginSignIn();
	const back = cf.issueAuthCallback(url);
	await session.finishSignIn(new URL(back).search, back);
	await session.plainConnect({place: 'Rapier Notes'});
	cf.calls.api.length = 0;
	assert.equal((await session.cloudflareStorage()).r2GuardOn, true, 'on by default');
	const off = await session.configureCloudflareStorage({guardOn: false});
	assert.equal(off.r2GuardOn, false);
	assert.equal((await session.cloudflareStorage()).r2GuardOn, false, 'the Worker holds it');
	assert.equal((await session.configureCloudflareStorage({guardOn: true})).r2GuardOn, true);
	assert.equal(cf.calls.api.length, 0);
	await assert.rejects(session.configureCloudflareStorage({guardOn: 'no'}), error => error.code === 'config');
	await assert.rejects(session.configureCloudflareStorage({guardOn: true, preferR2: true}), error => error.code === 'config');
});

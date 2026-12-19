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
	const calls = {api: [], oauth: [], worker: [], deployments: []};
	let apiReachable = true, oauthReachable = true;
	let installedVersion = initialVersion;
	let migratedSqlite = initialVersion !== null;
	let routeEnabled = initialVersion !== null;
	let runtime = null;

	const bindingsFor = version => [
		{type: 'plain_text', name: 'RAPIER_ACCOUNT_ID', text: account},
		{type: 'plain_text', name: 'RAPIER_SYNC_WORKER_VERSION', text: String(version)},
		{type: 'durable_object_namespace', name: 'FILES', class_name: 'CloudflareSyncFiles'},
		...(Number(version) >= 5 ? [{type: 'durable_object_namespace', name: 'SHARDS', class_name: 'CloudflareSyncShard'}] : []),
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
			const acc = 'cf-oauth-access-' + randomBytes(12).toString('base64url');
			const ref = 'cf-oauth-refresh-' + randomBytes(12).toString('base64url');
			access.set(acc, grant);
			refresh.set(ref, grant);
			return Response.json({
				access_token: acc,
				refresh_token: ref,
				token_type: 'Bearer',
				expires_in: 3600,
				scope: CONFIG.scopes.join(' '),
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
		codes.set(code, {challenge: u.searchParams.get('code_challenge'), state: u.searchParams.get('state')});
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

test('RAPIER_SYNC_WORKER_VERSION is bumped to 5', () => {
	assert.equal(RAPIER_SYNC_WORKER_VERSION, '5');
});

test('setup mints Worker device key, revokes and drops Cloudflare OAuth, and syncs across reload and reconnect with 0 API calls', async t => {
	const cf = await createCloudflareStack();
	t.after(() => cf.close());

	const mem1 = memoryNoteFolder('dev1');
	const rawDevice1 = memoryDevice();
	t.after(() => mem1.folder.close());

	await mem1.folder.create('# Alpha\nFirst device words.\n', 'Alpha.md');

	const makeSession1 = () => createProviderSession({
		folder: mem1.folder,
		fetch: cf.fetch,
		pendingStorage: pendingStorage(),
		device: createRememberedDevice({storage: rawDevice1}),
		config: CONFIG,
		environment: {url: 'https://rapier.website/notes', deviceName: 'Android browser'},
	});

	const s1 = makeSession1();
	const authUrl = await s1.beginSignIn();
	const cb = cf.issueAuthCallback(authUrl);
	await s1.finishSignIn(new URL(cb).search, cb);

	const run1 = await s1.plainConnect({place: 'Rapier Notes'});
	assert.equal(run1.state, 'synced');
	assert.equal(cf.installedVersion(), '5');

	assert.equal(cf.activeOAuthCount(), 0, 'all Cloudflare OAuth tokens must be revoked immediately after setup');
	assert.ok(cf.calls.oauth.filter(c => c.path === '/oauth2/revoke').length >= 2, 'both refresh_token and access_token revoked');

	const dbRows = await cf.inspectDevicesTable();
	assert.equal(dbRows.length, 1);
	assert.equal(dbRows[0].name, 'Android browser');

	cf.setControlPlaneReachable(false);
	cf.calls.api.length = 0;
	cf.calls.oauth.length = 0;
	cf.calls.worker.length = 0;

	await mem1.folder.create('# Beta\nSteady state offline from control plane.\n', 'Beta.md');
	const run2 = await s1.plainSyncNow();
	assert.equal(run2.state, 'synced');
	assert.equal(cf.calls.api.length, 0);
	assert.equal(cf.calls.oauth.length, 0);
	assert.ok(cf.calls.worker.length > 0);
	assert.ok(cf.calls.worker.every(c => /^Bearer rpk_[A-Za-z0-9_-]{43}$/.test(c.auth || '')));

	const s1Reloaded = makeSession1();
	await s1Reloaded.inspect();
	assert.equal(s1Reloaded.status().authorized, true);
	const run3 = await s1Reloaded.plainSyncNow();
	assert.equal(run3.state, 'synced');
	assert.equal(cf.calls.api.length, 0);

	await s1Reloaded.plainForget();
	assert.equal(s1Reloaded.status().hasConnection, false);
	assert.equal(s1Reloaded.status().authorized, true);
	const run4 = await s1Reloaded.plainConnect({place: 'Rapier Notes'});
	assert.equal(run4.state, 'synced');
	assert.equal(cf.calls.api.length, 0);
	assert.equal(cf.calls.oauth.length, 0);
});

test('second device joins by signing in once, devices list & remove stops removed device at once, and signOut removes own key', async t => {
	const cf = await createCloudflareStack();
	t.after(() => cf.close());

	const memA = memoryNoteFolder('peerA'), memB = memoryNoteFolder('peerB');
	t.after(async () => { await memA.folder.close(); await memB.folder.close(); });

	await memA.folder.create('# Shared\nHello from A.\n', 'Shared.md');

	const sA = createProviderSession({
		folder: memA.folder, fetch: cf.fetch, pendingStorage: pendingStorage(),
		device: createRememberedDevice({storage: memoryDevice()}), config: CONFIG,
		environment: {url: 'https://rapier.website/notes', deviceName: 'Phone A'},
	});
	const cbA = cf.issueAuthCallback(await sA.beginSignIn());
	await sA.finishSignIn(new URL(cbA).search, cbA);
	await sA.plainConnect({place: 'Rapier Notes'});

	const sB = createProviderSession({
		folder: memB.folder, fetch: cf.fetch, pendingStorage: pendingStorage(),
		device: createRememberedDevice({storage: memoryDevice()}), config: CONFIG,
		environment: {url: 'https://rapier.website/notes', deviceName: 'Tablet B'},
	});
	const cbB = cf.issueAuthCallback(await sB.beginSignIn());
	await sB.finishSignIn(new URL(cbB).search, cbB);
	const runB = await sB.plainConnect({place: 'Rapier Notes'});
	assert.equal(runB.state, 'synced');
	assert.equal(cf.calls.deployments.length, 1, 'second device must reuse existing Worker without redeploying');
	assert.equal(cf.activeOAuthCount(), 0);
	assert.equal(td.decode(memB.data.get('Shared.md')), '# Shared\nHello from A.\n');

	cf.setControlPlaneReachable(false);
	cf.calls.api.length = 0;

	const devices = await sA.cloudflareDevices();
	assert.equal(devices.length, 2);
	const rowA = devices.find(d => d.name === 'Phone A');
	const rowB = devices.find(d => d.name === 'Tablet B');
	assert.equal(rowA?.current, true);
	assert.equal(rowB?.current, false);

	const removed = await sA.removeCloudflareDevice(rowB.id);
	assert.equal(removed.removed, true);

	await memB.folder.create('# Offline\nKept safe locally.\n', 'LocalSafe.md');
	await assert.rejects(sB.plainSyncNow(), err => err.code === 'auth');
	assert.equal(sB.status().authorized, false);
	assert.equal(td.decode(memB.data.get('LocalSafe.md')), '# Offline\nKept safe locally.\n');

	assert.equal((await sA.plainSyncNow()).state, 'synced');
	await sA.signOut();
	assert.equal((await cf.inspectDevicesTable()).length, 0, 'signOut deletes the device key from Worker SQLite DO');
	assert.equal(cf.calls.api.length, 0);
});

test('earlier v3 and v4 Workers upgrade in place to v5 on sign-in without migration errors or lockout', async t => {
	for (const oldVersion of ['3', '4']) {
		const cf = await createCloudflareStack({initialVersion: oldVersion});
		t.after(() => cf.close());

		const mem = memoryNoteFolder('upgrade-' + oldVersion);
		t.after(() => mem.folder.close());
		await mem.folder.create(`# From v${oldVersion}\nUpgraded cleanly.\n`, 'Upgrade.md');

		const s = createProviderSession({
			folder: mem.folder, fetch: cf.fetch, pendingStorage: pendingStorage(),
			device: createRememberedDevice({storage: memoryDevice()}), config: CONFIG,
			environment: {url: 'https://rapier.website/notes', deviceName: 'Upgraded browser'},
		});
		const cb = cf.issueAuthCallback(await s.beginSignIn());
		await s.finishSignIn(new URL(cb).search, cb);
		const run = await s.plainConnect({place: 'Rapier Notes'});
		assert.equal(run.state, 'synced');
		assert.equal(cf.installedVersion(), '5');
		assert.equal(cf.calls.deployments.length, 1);
		assert.deepEqual(cf.calls.deployments[0].metadata.migrations, {old_tag: 'v1', new_tag: 'v2', new_sqlite_classes: ['CloudflareSyncShard']});
		assert.equal(cf.activeOAuthCount(), 0);
	}
});

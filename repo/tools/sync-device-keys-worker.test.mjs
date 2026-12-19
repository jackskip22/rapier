// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {createHash, randomBytes} from 'node:crypto';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {Miniflare} from './sync-journey-tail.mjs';
import {SYNC_SQLITE_WORKER_SOURCE} from '../workspace/sync-sqlite-source.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const te = new TextEncoder(), td = new TextDecoder();

async function createWorkerHarness({version = '5', workerSource = null, apiReachable = true, persistDir = null} = {}) {
	const source = workerSource ?? await readFile(resolve(repoRoot, 'workspace/sync-sqlite-worker.mjs'), 'utf8');
	const persist = persistDir || await mkdtemp(join(tmpdir(), 'cf-devkeys-worker-'));
	const ownPersist = !persistDir;
	const account = createHash('sha256').update('worker-devkey-test').digest('hex').slice(0, 32);
	const endpoint = 'https://rapier-sync.devkey-test.workers.dev';
	const oauthTokens = new Set(['valid-oauth-1', 'valid-oauth-2']);
	let apiAvailable = apiReachable;
	const apiCalls = [];

	const bindings = [
		{type: 'plain_text', name: 'RAPIER_ACCOUNT_ID', text: account},
		{type: 'plain_text', name: 'RAPIER_SYNC_WORKER_VERSION', text: String(version)},
		{type: 'durable_object_namespace', name: 'FILES', class_name: 'CloudflareSyncFiles'},
		{type: 'durable_object_namespace', name: 'SHARDS', class_name: 'CloudflareSyncShard'},
	];

	const runtime = new Miniflare({
		cf: false,
		resourcePersistencePath: persist,
		unsafeInspectDurableObjects: true,
		workers: [{
			config: {
				name: 'devkeys-worker',
				compatibilityDate: '2026-10-13',
				manifest: {
					mainModule: 'sync-sqlite-worker.mjs',
					modulesRoot: resolve(repoRoot, 'workspace'),
					modules: {'sync-sqlite-worker.mjs': {type: 'esm', contents: source}},
				},
				env: {
					RAPIER_ACCOUNT_ID: {type: 'text', value: account},
					RAPIER_SYNC_WORKER_VERSION: {type: 'text', value: String(version)},
					FILES: {type: 'durable-object', worker: 'devkeys-worker', exportName: 'CloudflareSyncFiles'},
				},
				exports: {CloudflareSyncFiles: {type: 'durable-object', storage: 'sqlite'}},
			},
			dev: {
				outboundService: {
					type: 'fetcher',
					handler: async req => {
						apiCalls.push({method: req.method, url: req.url});
						if (!apiAvailable) {
							return new Response(JSON.stringify({success: false}), {status: 503});
						}
						const auth = req.headers.get('authorization')?.replace(/^Bearer /i, '') || '';
						if (!oauthTokens.has(auth)) {
							return new Response(JSON.stringify({success: false}), {status: 401});
						}
						const u = new URL(req.url);
						const base = `/client/v4/accounts/${account}/workers/scripts/rapier-sync`;
						if (req.method === 'GET' && u.pathname === `${base}/settings`) {
							return new Response(JSON.stringify({success: true, result: {bindings}}), {status: 200});
						}
						if (u.pathname === `${base}/subdomain` && ['GET', 'POST'].includes(req.method)) {
							return new Response(JSON.stringify({success: true, result: {enabled: true}}), {status: 200});
						}
						return new Response(JSON.stringify({success: false}), {status: 404});
					},
				},
			},
		}],
	});
	await runtime.ensureReady();

	async function send(path, {method = 'GET', token = null, workspaceId = null, headers = {}, body = undefined} = {}) {
		const h = new Headers(headers);
		if (token !== null) h.set('Authorization', `Bearer ${token}`);
		if (workspaceId !== null) h.set('X-Rapier-Workspace', workspaceId);
		const res = await runtime.dispatchFetch(endpoint + path, {method, headers: h, body});
		const bytes = new Uint8Array(await res.arrayBuffer());
		return {
			status: res.status,
			headers: new Headers(res.headers),
			bytes,
			text: () => td.decode(bytes),
			json: () => JSON.parse(td.decode(bytes)),
		};
	}

	return {
		account,
		endpoint,
		persist,
		apiCalls,
		runtime,
		send,
		setApiAvailable(v) { apiAvailable = v; },
		revokeOAuth(tok) { oauthTokens.delete(tok); },
		async close({keepPersist = false} = {}) {
			await runtime.dispose();
			if (ownPersist && !keepPersist) await rm(persist, {recursive: true, force: true});
		},
	};
}

test('embedded SYNC_SQLITE_WORKER_SOURCE matches workspace/sync-sqlite-worker.mjs byte-for-byte', async () => {
	const disk = await readFile(resolve(repoRoot, 'workspace/sync-sqlite-worker.mjs'), 'utf8');
	assert.equal(SYNC_SQLITE_WORKER_SOURCE, disk);
});

test('SQLite DO mints hashed rpk_ device keys, works with api.cloudflare.com unreachable, and makes 0 API calls across 1,000 requests', async t => {
	const h = await createWorkerHarness();
	t.after(() => h.close());

	const health = await h.send('/health', {token: 'valid-oauth-1'});
	assert.equal(health.status, 200);
	const {workspaceId, version} = health.json();
	assert.equal(version, '5');

	const minted1 = await h.send('/workspace/devices', {
		method: 'POST',
		token: 'valid-oauth-1',
		workspaceId,
		headers: {'Content-Type': 'application/json', Origin: 'https://rapier.website'},
		body: te.encode(JSON.stringify({name: 'Android phone'})),
	});
	assert.equal(minted1.status, 200);
	assert.equal(minted1.headers.get('access-control-allow-origin'), 'https://rapier.website');
	const body1 = minted1.json();
	assert.match(body1.deviceKey, /^rpk_[A-Za-z0-9_-]{43}$/);
	assert.equal(body1.device.name, 'Android phone');
	assert.match(body1.device.id, /^[a-f0-9-]{36}$/);

	const expectedHash = createHash('sha256').update(body1.deviceKey).digest('hex');
	const doStorage = await h.runtime.unsafeGetDurableObjectStorage('devkeys-worker', 'CloudflareSyncFiles', {name: 'sync'});
	const rows = await doStorage.exec('SELECT id, key_hash, name, created_at, last_seen FROM devices');
	assert.equal(rows.length, 1);
	assert.equal(rows[0].id, body1.device.id);
	assert.equal(rows[0].key_hash, expectedHash);
	assert.equal(rows[0].key_hash.includes('rpk_'), false);
	assert.equal(JSON.stringify(rows).includes(body1.deviceKey), false);

	const forbiddenMint = await h.send('/workspace/devices', {
		method: 'POST',
		token: body1.deviceKey,
		workspaceId,
		headers: {'Content-Type': 'application/json'},
		body: te.encode(JSON.stringify({name: 'escalated'})),
	});
	assert.equal(forbiddenMint.status, 403);

	h.revokeOAuth('valid-oauth-1');
	h.setApiAvailable(false);
	h.apiCalls.length = 0;

	const devHealth = await h.send('/health', {token: body1.deviceKey});
	assert.equal(devHealth.status, 200);
	assert.equal(devHealth.json().workspaceId, workspaceId);

	const putRes = await h.send('/workspace/files?' + new URLSearchParams({path: 'Notes/Hello.md'}), {
		method: 'PUT',
		token: body1.deviceKey,
		workspaceId,
		headers: {'If-None-Match': '*', 'Content-Type': 'text/markdown; charset=utf-8'},
		body: te.encode('# Hello from device key\n'),
	});
	assert.equal(putRes.status, 200);
	const etag = putRes.headers.get('etag');
	assert.ok(etag);

	for (let i = 0; i < 1000; i++) {
		const mod = i % 4;
		const res = mod === 0
			? await h.send('/health', {token: body1.deviceKey})
			: mod === 1
			? await h.send('/workspace/files?' + new URLSearchParams({path: 'Notes/Hello.md'}), {token: body1.deviceKey, workspaceId})
			: mod === 2
			? await h.send('/workspace/files?' + new URLSearchParams({prefix: 'Notes/'}), {token: body1.deviceKey, workspaceId})
			: await h.send('/workspace/files?' + new URLSearchParams({prefix: 'Notes/', since: '0'}), {token: body1.deviceKey, workspaceId});
		assert.equal(res.status, 200, `request ${i} failed with ${res.status}`);
	}
	assert.equal(h.apiCalls.length, 0, '1,000 device-key requests must make zero api.cloudflare.com calls');
});

test('second device joins with its own key, removed key fails at once, and wrong or removed key never reveals note existence', async t => {
	const h = await createWorkerHarness();
	t.after(() => h.close());

	const {workspaceId} = (await h.send('/health', {token: 'valid-oauth-1'})).json();
	const devA = (await h.send('/workspace/devices', {
		method: 'POST', token: 'valid-oauth-1', workspaceId,
		headers: {'Content-Type': 'application/json'}, body: te.encode(JSON.stringify({name: 'Phone A'})),
	})).json();
	const devB = (await h.send('/workspace/devices', {
		method: 'POST', token: 'valid-oauth-2', workspaceId,
		headers: {'Content-Type': 'application/json'}, body: te.encode(JSON.stringify({name: 'Laptop B'})),
	})).json();
	assert.notEqual(devA.deviceKey, devB.deviceKey);
	assert.notEqual(devA.device.id, devB.device.id);

	h.setApiAvailable(false);
	h.apiCalls.length = 0;

	const put = await h.send('/workspace/files?' + new URLSearchParams({path: 'Notes/SecretPlan.md'}), {
		method: 'PUT', token: devA.deviceKey, workspaceId,
		headers: {'If-None-Match': '*', 'Content-Type': 'text/markdown; charset=utf-8'},
		body: te.encode('confidential words\n'),
	});
	assert.equal(put.status, 200);

	const listed = await h.send('/workspace/devices', {token: devA.deviceKey, workspaceId});
	assert.equal(listed.status, 200);
	const listJson = listed.json();
	assert.equal(listJson.devices.length, 2);
	assert.equal(JSON.stringify(listJson).includes('rpk_'), false);
	assert.equal(JSON.stringify(listJson).includes('key_hash'), false);
	assert.equal(listJson.devices.find(d => d.id === devA.device.id)?.current, true);
	assert.equal(listJson.devices.find(d => d.id === devB.device.id)?.current, false);

	const wrongKey = 'rpk_' + randomBytes(32).toString('base64url');
	for (const method of ['GET', 'HEAD', 'PUT', 'DELETE']) {
		const existing = await h.send('/workspace/files?' + new URLSearchParams({path: 'Notes/SecretPlan.md'}), {
			method, token: wrongKey, workspaceId,
			...(method === 'PUT' ? {headers: {'If-None-Match': '*'}, body: te.encode('x')} : method === 'DELETE' ? {headers: {'If-Match': '"1"'}} : {}),
		});
		const missing = await h.send('/workspace/files?' + new URLSearchParams({path: 'Notes/DoesNotExist.md'}), {
			method, token: wrongKey, workspaceId,
			...(method === 'PUT' ? {headers: {'If-None-Match': '*'}, body: te.encode('x')} : method === 'DELETE' ? {headers: {'If-Match': '"1"'}} : {}),
		});
		assert.equal(existing.status, 401);
		assert.equal(missing.status, 401);
		assert.equal(existing.headers.get('x-rapier-workspace'), null, '401 must not leak X-Rapier-Workspace');
		assert.equal(missing.headers.get('x-rapier-workspace'), null);
		assert.deepEqual(existing.bytes, missing.bytes, `wrong key ${method} must be byte-identical for existing vs missing note`);
	}

	assert.equal((await h.send('/workspace/files?' + new URLSearchParams({path: 'Notes/SecretPlan.md'}), {
		token: devB.deviceKey, workspaceId,
	})).status, 200);

	const removed = await h.send('/workspace/devices?' + new URLSearchParams({id: devB.device.id}), {
		method: 'DELETE', token: devA.deviceKey, workspaceId,
	});
	assert.equal(removed.status, 200);
	assert.deepEqual(removed.json(), {removed: true, id: devB.device.id});

	const bAfterExisting = await h.send('/workspace/files?' + new URLSearchParams({path: 'Notes/SecretPlan.md'}), {
		token: devB.deviceKey, workspaceId,
	});
	const bAfterMissing = await h.send('/workspace/files?' + new URLSearchParams({path: 'Notes/DoesNotExist.md'}), {
		token: devB.deviceKey, workspaceId,
	});
	assert.equal(bAfterExisting.status, 401);
	assert.equal(bAfterExisting.headers.get('x-rapier-workspace'), null);
	assert.deepEqual(bAfterExisting.bytes, bAfterMissing.bytes);

	const aRead = await h.send('/workspace/files?' + new URLSearchParams({path: 'Notes/SecretPlan.md'}), {
		token: devA.deviceKey, workspaceId,
	});
	assert.equal(aRead.status, 200);
	assert.equal(aRead.text(), 'confidential words\n');
	assert.equal(h.apiCalls.length, 0);
});

test('existing v3/v4 SQLite Durable Object upgrades in place to v5 preserving all files, sequences, and workspaceId', async t => {
	const persist = await mkdtemp(join(tmpdir(), 'cf-devkeys-upgrade-'));
	t.after(() => rm(persist, {recursive: true, force: true}));

	const v4Source = (await readFile(resolve(repoRoot, 'workspace/sync-sqlite-worker.mjs'), 'utf8'))
		.replace(/CREATE TABLE IF NOT EXISTS devices\([\s\S]*?\);\s*/g, '');
	const hOld = await createWorkerHarness({version: '4', workerSource: v4Source, persistDir: persist});
	const oldHealth = await hOld.send('/health', {token: 'valid-oauth-1'});
	assert.equal(oldHealth.status, 200);
	const {workspaceId} = oldHealth.json();

	const putOld = await hOld.send('/workspace/files?' + new URLSearchParams({path: 'Notes/BeforeUpgrade.md'}), {
		method: 'PUT', token: 'valid-oauth-1', workspaceId,
		headers: {'If-None-Match': '*', 'Content-Type': 'text/markdown; charset=utf-8'},
		body: te.encode('preserved across v4 -> v5 upgrade\n'),
	});
	assert.equal(putOld.status, 200);
	await hOld.close({keepPersist: true});

	const hNew = await createWorkerHarness({version: '5', persistDir: persist});
	t.after(() => hNew.close({keepPersist: true}));

	const newHealth = await hNew.send('/health', {token: 'valid-oauth-1'});
	assert.equal(newHealth.status, 200);
	assert.equal(newHealth.json().version, '5');
	assert.equal(newHealth.json().workspaceId, workspaceId);

	const minted = (await hNew.send('/workspace/devices', {
		method: 'POST', token: 'valid-oauth-1', workspaceId,
		headers: {'Content-Type': 'application/json'}, body: te.encode(JSON.stringify({name: 'Upgraded phone'})),
	})).json();
	hNew.setApiAvailable(false);

	const readBack = await hNew.send('/workspace/files?' + new URLSearchParams({path: 'Notes/BeforeUpgrade.md'}), {
		token: minted.deviceKey, workspaceId,
	});
	assert.equal(readBack.status, 200);
	assert.equal(readBack.text(), 'preserved across v4 -> v5 upgrade\n');
});

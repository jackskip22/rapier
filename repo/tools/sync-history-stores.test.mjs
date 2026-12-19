// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

import {Miniflare} from './sync-journey-tail.mjs';
import {otherWorld, S3_FIXTURE, WEBDAV_FIXTURE} from './witnesses/_other-storage-fakes.mjs';
import {gitServer} from './witnesses/_sync-plain-github-server.mjs';
import {filesHarness} from './witnesses/workspace-storage.mjs';
import {RAPIER_SYNC_WORKER_VERSION as SERVER_WORKER_VERSION} from '../cloudflare-setup-server.mjs';
import {RAPIER_SYNC_WORKER_VERSION as CLIENT_WORKER_VERSION} from '../notes/cloudflare-setup.mjs';
import {hooks} from './witnesses/_worker-pitr.mjs';
import {createCloudflarePlainStore, cloudflareWorkspaceRecovery} from '../notes/plain-cloudflare.mjs';
import {createCompanionPlainStore} from '../notes/plain-companion.mjs';
import {createGitHubPlainStore} from '../notes/plain-github.mjs';
import {createS3PlainStore} from '../notes/plain-s3.mjs';
import {createWebDAVPlainStore} from '../notes/plain-webdav.mjs';
import {createWorkspacePlainStore} from '../notes/plain-workspace.mjs';
import {replica} from '../notes/sync-replica.mjs';
import {SYNC_SQLITE_WORKER_SOURCE} from '../workspace/sync-sqlite-source.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '..');
const te = new TextEncoder();
const td = new TextDecoder('utf-8', {fatal: true});
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

async function exerciseHiddenAreas(store, label) {
	for (const areaName of ['.rapier/history', '.rapier/removed']) {
		const area = store.area(areaName);
		assert.ok(area, `${label} must expose area(${areaName})`);
		const leaf = 'Note--0123456789ab--2026-12-07T08-00-00-000Z--abcdef012345.md';
		const body1 = te.encode(`<!-- rapier-history {"v":1,"file":"Note.md"} -->\n# Note\n\nFirst ${label} ${areaName}\n`);
		const body2 = te.encode(`<!-- rapier-history {"v":1,"file":"Note.md"} -->\n# Note\n\nSecond ${label} ${areaName}\n`);

		const created = await area.put(leaf, body1, {ifAbsent: true});
		assert.ok(typeof created?.rev === 'string' && created.rev.length > 0, `${label} ${areaName} put returns rev`);
		await assert.rejects(area.put(leaf, body2, {ifAbsent: true}), err => err?.code === 'conflict', `${label} ${areaName} enforces ifAbsent`);

		const read1 = await area.get(leaf);
		assert.ok(read1, `${label} ${areaName} reads back stored file`);
		assert.deepEqual(read1.bytes, body1);
		assert.equal(read1.rev, created.rev);

		await store.beginPoll?.();
		const listed = await area.list();
		const rootListed = await store.list();
		store.endPoll?.();

		assert.equal(listed.some(row => row.name === leaf && row.rev === created.rev), true, `${label} ${areaName} lists leaf`);
		assert.equal(rootListed.some(row => row.name === leaf), false, `${label} root list hides ${areaName} leaves`);

		await assert.rejects(area.remove(leaf, {ifRev: created.rev + '-stale'}).catch(err => {
			if (err?.code === 'conditional') throw Object.assign(new Error('stale'), {code: 'conflict'});
			throw err;
		}), err => err?.code === 'conflict', `${label} ${areaName} refuses stale remove`);

		const removed = await area.remove(leaf, {ifRev: created.rev});
		assert.equal(removed, true, `${label} ${areaName} removes at observed rev`);
		assert.equal(await area.get(leaf), null, `${label} ${areaName} confirms deletion`);
	}
}

function memoryDisk() {
	const map = new Map();
	return {
		async keys() { return [...map.keys()].sort(); },
		async get(k) { return map.has(k) ? map.get(k).slice() : null; },
		async put(k, v) { map.set(k, Uint8Array.from(v)); },
		async delete(k) { return map.delete(k); },
	};
}

test('Worker v5 source parity holds across sync-sqlite-worker.mjs, sync-sqlite-source.mjs, and Android CloudflareSetup.kt', async () => {
	assert.equal(SERVER_WORKER_VERSION, '5');
	assert.equal(CLIENT_WORKER_VERSION, '5');
	const workerSource = await readFile(join(repoRoot, 'workspace/sync-sqlite-worker.mjs'), 'utf8');
	assert.equal(SYNC_SQLITE_WORKER_SOURCE, workerSource);
	const kt = await readFile(join(repoRoot, 'android-sync/src/main/java/app/rapier/sync/CloudflareSetup.kt'), 'utf8');
	assert.match(kt, /const val WORKER_VERSION = "5"/);
	const line = kt.split('\n').find(row => row.includes('val WORKER_SOURCE: String = '));
	assert.ok(line, 'Android CloudflareSetup.kt must carry WORKER_SOURCE');
	const parsedKt = JSON.parse(line.split(' = ').slice(1).join(' = ').replaceAll('\\$', '$'));
	assert.equal(parsedKt, workerSource);
});

test('Cloudflare SQLite Worker v5 supports <folder>/.rapier/history, <folder>/.rapier/removed, server-retained .rapier/removed, and Durable Object 30-day PITR', async t => {
	const dir = await mkdtemp(join(tmpdir(), 'cf-v5-pitr-'));
	const account = 'a'.repeat(32);
	const endpoint = 'https://rapier-sync.test-sub.workers.dev';
	const workerSource = await readFile(join(repoRoot, 'workspace/sync-sqlite-worker.mjs'), 'utf8');
	const mf = new Miniflare({
		resourcePersistencePath: dir,
		workers: [{
			config: {
				manifest: {modules: {'sync-sqlite-worker.mjs': {contents: workerSource}}},
				env: {
					RAPIER_ACCOUNT_ID: {type: 'text', value: account},
					RAPIER_SYNC_WORKER_VERSION: {type: 'text', value: '5'},
				},
			},
			dev: {
				outboundService: {
					handler: async req => {
						const url = new URL(req.url);
						if (req.headers.get('authorization') !== 'Bearer owner-token') return Response.json({success: false}, {status: 401});
						if (url.pathname.endsWith('/settings')) {
							return Response.json({
								success: true,
								result: {
									bindings: [
										{type: 'durable_object_namespace', name: 'FILES', class_name: 'CloudflareSyncFiles'},
										{type: 'durable_object_namespace', name: 'SHARDS', class_name: 'CloudflareSyncShard'},
										{type: 'plain_text', name: 'RAPIER_ACCOUNT_ID', text: account},
										{type: 'plain_text', name: 'RAPIER_SYNC_WORKER_VERSION', text: '5'},
									],
								},
							});
						}
						if (url.pathname.endsWith('/subdomain')) return Response.json({success: true, result: {enabled: true}});
						return Response.json({success: false}, {status: 404});
					},
				},
			},
		}],
	});
	t.after(async () => {
		await mf.dispose();
		await rm(dir, {recursive: true, force: true});
	});

	const workerFetch = (url, init = {}) => {
		const headers = new Headers(init.headers);
		if (!headers.has('origin')) headers.set('Origin', 'https://rapier.website');
		return mf.dispatchFetch(String(url), {...init, headers});
	};

	const healthRes = await workerFetch(endpoint + '/health', {headers: {Authorization: 'Bearer owner-token'}});
	assert.equal(healthRes.status, 200);
	const health = await healthRes.json();
	assert.equal(health.version, '5');
	const workspaceId = health.workspaceId;

	const cfStore = createCloudflarePlainStore({
		fetch: workerFetch,
		token: 'owner-token',
		accountId: account,
		scriptName: 'rapier-sync',
		workspaceId,
		endpoint,
		folder: 'Rapier Notes',
	});
	await cfStore.destinationIdentity({create: true});
	await cfStore.connect();

	await exerciseHiddenAreas(cfStore, 'cloudflare');

	const putLive = await cfStore.put('DeletedExternally.md', te.encode('# External\n\nKept by Worker\n'), {ifAbsent: true});
	await cfStore.remove('DeletedExternally.md', {ifRev: putLive.rev});
	const retained = await cfStore.serverRemoved();
	assert.equal(retained.some(row => row.file === 'DeletedExternally.md'), true, 'serverRemoved lists Worker-retained note');
	const gotRetained = await cfStore.readServerRemoved(retained.find(row => row.file === 'DeletedExternally.md').retainedPath);
	assert.equal(td.decode(gotRetained.bytes), '# External\n\nKept by Worker\n');

	const unavail = await workerFetch(endpoint + '/workspace/recovery', {
		headers: {Authorization: 'Bearer owner-token', 'X-Rapier-Workspace': workspaceId},
	});
	assert.equal(unavail.status, 501);

	await cfStore.put('BeforeDisaster.md', te.encode('Safe before disaster\n'), {ifAbsent: true});
	const rig = await hooks({objects: async () => {
		const mod = await mf.ensureReady();
		const sync = await mf.getObject(mod, 'sync');
		const shards = [];
		for (let i = 0; i < 32; i++) shards.push(await mf.getShard(mod, 'shard-' + i));
		return {sync, shards, all: [sync, ...shards]};
	}});
	const goodTime = Date.now() - 60_000;
	rig.mark(goodTime);
	await cfStore.put('AfterDisaster.md', te.encode('Unwanted post-incident write\n'), {ifAbsent: true});

	assert.equal((await workerFetch(endpoint + '/workspace/recovery')).status, 401);
	assert.equal((await workerFetch(endpoint + '/workspace/recovery', {
		headers: {Authorization: 'Bearer owner-token', 'X-Rapier-Workspace': '00000000-0000-4000-8000-000000000000'},
	})).status, 409);

	const inspected = await cloudflareWorkspaceRecovery({fetch: workerFetch, token: 'owner-token', endpoint, workspaceId, at: goodTime});
	assert.equal(inspected.ok, true);
	assert.equal(typeof inspected.bookmark, 'string');
	assert.equal(inspected.windowDays, 30);
	assert.equal(inspected.objects, 33);
	const restored = await cloudflareWorkspaceRecovery({fetch: workerFetch, token: 'owner-token', endpoint, workspaceId, restore: true, bookmark: inspected.bookmark});
	assert.equal(restored.ok, true);
	assert.equal(restored.restoredObjects, 33);
	assert.ok(typeof restored.undoBookmark === 'string' && restored.undoBookmark.length > 0);
	for (let i = 0; i < 100 && rig.log.filter(row => row[0] === 'abort').length < 33; i++) await new Promise(r => setTimeout(r, 20));
	assert.equal(rig.log.filter(row => row[0] === 'abort').length, 33, 'every object restarted into the restored state');

	const checkStore = createCloudflarePlainStore({fetch: workerFetch, token: 'owner-token', accountId: account, scriptName: 'rapier-sync', workspaceId, endpoint, folder: 'Rapier Notes'});
	assert.equal(td.decode((await checkStore.get('BeforeDisaster.md')).bytes), 'Safe before disaster\n');
	assert.equal(await checkStore.get('AfterDisaster.md'), null);
});

test('GitHub, WebDAV, S3, Workspace, and Companion stores support .rapier/history and .rapier/removed while Core A ignores root .rapier', async t => {
	const srv = await gitServer();
	t.after(() => srv.close());
	const gh = createGitHubPlainStore({
		fetch: srv.fetch,
		token: {provider: 'github', tokenType: 'Bearer', accessToken: 'ghu_fixture'},
		place: 'owner/notes/Rapier Notes',
		branch: 'main',
	});
	await gh.destinationIdentity({create: true});
	await gh.connect();
	await exerciseHiddenAreas(gh, 'github');

	await gh.area('.rapier/history').put('Keep--0123456789ab--2026-12-07T08-00-00-000Z--abcdef012345.md', te.encode('# Keep\n'), {ifAbsent: true});
	const repGh = await replica({disk: memoryDisk(), store: gh, device: 'devA'});
	await repGh.save('Live.md', te.encode('# Live\n'));
	await repGh.sync();
	assert.equal(repGh.status().state, 'synced');
	assert.deepEqual(repGh.status().attention, []);

	const world = otherWorld();
	const dav = createWebDAVPlainStore({
		fetch: world.fetch,
		...WEBDAV_FIXTURE,
		endpoint: WEBDAV_FIXTURE.endpoint + 'RapierNotes/',
		authorizeEndpoint: async () => true,
	});
	await dav.destinationIdentity({create: true});
	await dav.connect();
	await exerciseHiddenAreas(dav, 'webdav');

	await dav.area('.rapier/removed').put('Old--0123456789ab--2026-12-07T08-00-00-000Z--abcdef012345.md', te.encode('# Old\n'), {ifAbsent: true});
	const repDav = await replica({disk: memoryDisk(), store: dav, device: 'devA'});
	await repDav.save('LiveDav.md', te.encode('# Live Dav\n'));
	await repDav.sync();
	assert.equal(repDav.status().state, 'synced');
	assert.deepEqual(repDav.status().attention, []);

	const s3 = createS3PlainStore({
		fetch: world.fetch,
		...S3_FIXTURE,
		addressingStyle: 'path',
		folder: 'RapierNotes',
	});
	await s3.destinationIdentity({create: true});
	await s3.connect();
	await exerciseHiddenAreas(s3, 's3');

	const wsOrigin = 'https://rapier-ws.example.workers.dev';
	const h = filesHarness();
	const wsFetch = async (url, init = {}) => {
		const target = new URL(url), headers = new Headers(init.headers);
		if (target.origin !== wsOrigin || target.pathname !== '/workspace/files') return new Response(null, {status: 404});
		if (headers.get('authorization') !== 'Bearer token-1') return new Response(null, {status: 401});
		headers.delete('authorization');
		headers.set('X-Rapier-Access', JSON.stringify({kind: 'agent', principalId: 'plain-sync', expiresAt: Date.now() + 3600000}));
		return h.fetch(new Request('https://workspace.internal/files' + target.search, {method: init.method || 'GET', headers, body: init.body}));
	};
	const ws = createWorkspacePlainStore({fetch: wsFetch, token: 'token-1', endpoint: wsOrigin});
	await ws.connect();
	await exerciseHiddenAreas(ws, 'workspace');

	const compAreas = new Map([['notes', new Map()], ['attachments', new Map()], ['audio', new Map()], ['.rapier/history', new Map()], ['.rapier/removed', new Map()]]);
	const transfers = new Map();
	let revCounter = 0;
	const comp = createCompanionPlainStore({
		destination: '1'.repeat(32),
		marker: '2'.repeat(32),
		service: 'cloudflare',
		call: async (op, args) => {
			if (op === 'resume') return {verifiedObjects: 0, keptObjects: 0};
			if (op === 'pause' || op === 'cancel' || op === 'plain.get.end') return {};
			const map = compAreas.get(args.area);
			assert.ok(map, 'unexpected area ' + args.area);
			if (op === 'plain.list') return {files: [...map.entries()].map(([name, r]) => ({name, rev: r.rev, size: r.bytes.length}))};
			if (op === 'plain.get.begin') {
				const r = map.get(args.name);
				if (!r) return {missing: true};
				const id = sha256(String(++revCounter)).slice(0, 32);
				transfers.set(id, {bytes: r.bytes});
				return {transfer: id, size: r.bytes.length, rev: r.rev, sha256: sha256(r.bytes)};
			}
			if (op === 'plain.get.chunk') {
				const tObj = transfers.get(args.transfer);
				return {offset: args.offset, bytes: tObj.bytes.subarray(args.offset, args.offset + args.size)};
			}
			if (op === 'plain.put.begin') {
				const cur = map.get(args.name);
				if (args.ifAbsent ? !!cur : !cur || cur.rev !== args.ifRev) throw Object.assign(new Error('conflict (CONFLICT)'), {refused: 'CONFLICT'});
				const id = sha256(String(++revCounter)).slice(0, 32);
				transfers.set(id, {area: args.area, name: args.name, bytes: new Uint8Array(args.size), sha256: args.sha256, ifAbsent: args.ifAbsent, ifRev: args.ifRev});
				return {transfer: id};
			}
			if (op === 'plain.put.chunk') {
				const tObj = transfers.get(args.transfer);
				tObj.bytes.set(args.bytes, args.offset);
				return {offset: args.offset + args.bytes.length};
			}
			if (op === 'plain.put.end') {
				const tObj = transfers.get(args.transfer);
				const target = compAreas.get(tObj.area);
				const rev = `"rev-${++revCounter}"`;
				target.set(tObj.name, {bytes: tObj.bytes, rev});
				return {rev, size: tObj.bytes.length, sha256: sha256(tObj.bytes)};
			}
			if (op === 'plain.remove') {
				const cur = map.get(args.name);
				if (!cur) return {removed: false};
				if (cur.rev !== args.ifRev) throw Object.assign(new Error('conflict (CONFLICT)'), {refused: 'CONFLICT'});
				map.delete(args.name);
				return {removed: true};
			}
			throw new Error('unexpected companion op ' + op);
		},
	});
	await exerciseHiddenAreas(comp, 'companion');
});

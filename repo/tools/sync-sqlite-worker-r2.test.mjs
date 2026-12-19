// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Miniflare} from './sync-journey-tail.mjs';
import {RAPIER_SYNC_WORKER_VERSION} from '../cloudflare-setup-server.mjs';
import {SYNC_SQLITE_WORKER_SOURCE} from '../workspace/sync-sqlite-source.mjs';

const account = 'ab'.repeat(16), MIB = 1024 * 1024;

function scaled(source, {total = 3, guard = 'bytes: 9_500_000_000, classA: 900_000, classB: 9_000_000'} = {}) {
	return source.replace(/DATABASE_BYTES = [^;,\n]+/, 'DATABASE_BYTES = 64 * 1024 * 1024')
		.replace(/totalBytes: [^,}\n]+/, `totalBytes: ${total} * 1024 * 1024`)
		.replace(/R2_GUARD = Object\.freeze\(\{[^}]*\}\)/, `R2_GUARD = Object.freeze({${guard}})`);
}

async function worker(options = {}) {
	const persist = await mkdtemp(join(tmpdir(), 'cf-r2-'));
	const r2 = options.r2 !== false;
	const bindings = options.bindings || [
		{type: 'plain_text', name: 'RAPIER_ACCOUNT_ID', text: account},
		{type: 'plain_text', name: 'RAPIER_SYNC_WORKER_VERSION', text: RAPIER_SYNC_WORKER_VERSION},
		{type: 'durable_object_namespace', name: 'FILES', class_name: 'CloudflareSyncFiles'},
		{type: 'durable_object_namespace', name: 'SHARDS', class_name: 'CloudflareSyncShard'},
		...(r2 ? [{type: 'r2_bucket', name: 'R2', bucket_name: 'rapier-sync-' + account.slice(0, 16)}] : []),
	];
	const management = async request => {
		const path = new URL(request.url).pathname;
		if (path.endsWith('/settings')) return Response.json({success: true, result: {bindings}});
		return Response.json({success: true, result: {enabled: true}});
	};
	const runtime = new Miniflare({resourcePersistencePath: persist, workers: [{
		config: {name: 'r2', manifest: {mainModule: 'sync-sqlite-worker.mjs', modules: {'sync-sqlite-worker.mjs': {type: 'esm', contents: scaled(SYNC_SQLITE_WORKER_SOURCE, options)}}},
			env: {RAPIER_ACCOUNT_ID: {type: 'text', value: account}, RAPIER_SYNC_WORKER_VERSION: {type: 'text', value: RAPIER_SYNC_WORKER_VERSION}, ...(r2 ? {R2: {type: 'r2'}} : {})}},
		dev: {outboundService: {handler: management}},
	}]});
	await runtime.ensureReady();
	const call = (path, init = {}) => runtime.dispatchFetch('https://rapier-sync.test.workers.dev' + path, {...init, headers: {Authorization: 'Bearer token', ...init.headers}});
	const health = await (await call('/health')).json();
	const headers = extra => ({'X-Rapier-Workspace': health.workspaceId, ...extra});
	return {
		runtime, health, call,
		get bucket() { return runtime.r2; },
		put: (path, bytes, match = '*') => call('/workspace/files?path=' + encodeURIComponent(path), {method: 'PUT', body: bytes,
			headers: headers(match === '*' ? {'If-None-Match': '*'} : {'If-Match': match})}),
		get: path => call('/workspace/files?path=' + encodeURIComponent(path), {headers: headers()}),
		remove: (path, etag) => call('/workspace/files?path=' + encodeURIComponent(path), {method: 'DELETE', headers: headers({'If-Match': etag})}),
		storage: async () => (await call('/workspace/storage', {headers: headers()})).json(),
		setGuard: guardOn => call('/workspace/storage', {method: 'PUT', body: new TextEncoder().encode(JSON.stringify({guardOn})), headers: headers({'Content-Type': 'application/json'})}),
		async settle() { await runtime.dispose(); },
		async close() { await runtime.dispose(); await rm(persist, {recursive: true, force: true}); },
	};
}
const megabyte = seed => Uint8Array.from({length: MIB}, (_, i) => (i * 31 + seed * 7) & 255);

test('the health answer says whether this Worker has R2', async t => {
	const on = await worker(); t.after(() => on.close());
	assert.equal(on.health.r2, true);
	assert.equal(on.health.version, RAPIER_SYNC_WORKER_VERSION, 'one Worker version, with or without R2');
	const off = await worker({r2: false}); t.after(() => off.close());
	assert.equal(off.health.r2, false);
});

test('a chunk spills to R2 only once the Durable Object allowance is full, and every file reads back whole', async t => {
	const w = await worker({total: 3}); t.after(() => w.close());
	for (let i = 0; i < 3; i++) assert.equal((await w.put('Notes/f' + i + '.bin', megabyte(i))).status, 200);
	assert.equal(w.bucket.puts, 0, 'nothing goes to R2 while the shards have room');
	for (let i = 3; i < 6; i++) assert.equal((await w.put('Notes/f' + i + '.bin', megabyte(i))).status, 200, 'file ' + i);
	assert.equal(w.bucket.puts, 12, 'the three files past the allowance went to R2, four chunks each');
	for (const i of [0, 2, 3, 5]) {
		const reply = await w.get('Notes/f' + i + '.bin');
		assert.equal(reply.status, 200);
		assert.deepEqual(new Uint8Array(await reply.arrayBuffer()), megabyte(i), 'file ' + i);
	}
	const state = await w.storage();
	assert.equal(state.r2Enabled, true);
	assert.equal(state.r2UsedBytes, 3 * MIB);
	assert.equal(state.r2ClassA, 12);
});

test('without R2 a full allowance is still refused as storage full', async t => {
	const w = await worker({total: 3, r2: false}); t.after(() => w.close());
	for (let i = 0; i < 3; i++) assert.equal((await w.put('Notes/f' + i + '.bin', megabyte(i))).status, 200);
	assert.equal((await w.put('Notes/over.bin', megabyte(9))).status, 507);
});

test('the guard is charged before the PutObject goes out, so a rejected or failed call still counts', async t => {
	const w = await worker({total: 1}); t.after(() => w.close());
	assert.equal((await w.put('Notes/a.bin', megabyte(1))).status, 200);
	w.bucket.failNextPut = true;
	const failed = await w.put('Notes/b.bin', megabyte(2));
	assert.ok(failed.status >= 500, 'a failed R2 put fails the write');
	const state = await w.storage();
	assert.equal(state.r2ClassA, w.bucket.puts, 'every call R2 saw was charged, the failed one included');
	assert.equal(state.r2ClassA, 1);
});

test('a write the free-tier guard would pass is refused before any call goes to R2', async t => {
	const w = await worker({total: 1, guard: 'bytes: 600 * 1024, classA: 900_000, classB: 9_000_000'}); t.after(() => w.close());
	assert.equal((await w.put('Notes/a.bin', megabyte(1))).status, 200, 'the first megabyte fits the shards');
	const over = await w.put('Notes/b.bin', megabyte(2));
	assert.equal(over.status, 507);
	assert.equal((await over.json()).error, 'r2_free_limit_reached');
	assert.equal(w.bucket.puts, 2, 'only the two chunks the byte guard let through reached R2, none past it');
	const kept = await w.get('Notes/a.bin');
	assert.equal(kept.status, 200, 'what was kept is still there');
	await kept.arrayBuffer();
	assert.equal((await w.storage()).files, 1, 'nothing half kept');
});

test('Class A has its own guard', async t => {
	const w = await worker({total: 1, guard: 'bytes: 9_500_000_000, classA: 3, classB: 9_000_000'}); t.after(() => w.close());
	assert.equal((await w.put('Notes/a.bin', megabyte(1))).status, 200);
	assert.equal((await w.put('Notes/b.bin', megabyte(2))).status, 507);
	assert.equal(w.bucket.puts, 3, 'the guard stops at its limit and never goes over it');
});

test('a read is charged Class B before it streams, and refused at the guard', async t => {
	const w = await worker({total: 1, guard: 'bytes: 9_500_000_000, classA: 900_000, classB: 6'}); t.after(() => w.close());
	assert.equal((await w.put('Notes/a.bin', megabyte(1))).status, 200);
	assert.equal((await w.put('Notes/b.bin', megabyte(2))).status, 200);
	const first = await w.get('Notes/b.bin');
	assert.equal(first.status, 200);
	assert.deepEqual(new Uint8Array(await first.arrayBuffer()), megabyte(2));
	assert.equal((await w.storage()).r2ClassB, 4);
	const again = await w.get('Notes/b.bin');
	assert.equal(again.status, 507, 'the second read would pass 6');
	assert.equal(w.bucket.gets, 4, 'and sent nothing to R2');
	const kept = await w.get('Notes/a.bin');
	assert.equal(kept.status, 200, 'a file on the shards still reads');
	await kept.arrayBuffer();
});

test('a replaced file keeps its old R2 objects for the restore window and they still count, because R2 cannot restore (the 30-day release is in sync-sqlite-worker-recovery.test.mjs)', async t => {
	const w = await worker({total: 1}); t.after(() => w.close());
	await w.put('Notes/a.bin', megabyte(1));
	const second = await w.put('Notes/b.bin', megabyte(2));
	assert.equal(w.bucket.objects.size, 4);
	const replaced = await w.put('Notes/b.bin', megabyte(3), second.headers.get('ETag'));
	assert.equal(replaced.status, 200);
	await w.call('/health');
	for (let i = 0; i < 20; i++) { await w.get('Notes/a.bin').then(r => r.arrayBuffer()); await new Promise(r => setTimeout(r, 15)); }
	assert.equal(w.bucket.objects.size, 8, 'the replaced version stays in R2');
	assert.equal((await w.storage()).r2UsedBytes, 2 * MIB, 'and counts against the free tier');
	const read = await w.get('Notes/b.bin');
	assert.deepEqual(new Uint8Array(await read.arrayBuffer()), megabyte(3), 'the new version reads back');
});

test('a Worker with R2 only answers when the account really holds the R2 binding', async t => {
	const w = await worker({bindings: [
		{type: 'plain_text', name: 'RAPIER_ACCOUNT_ID', text: account},
		{type: 'plain_text', name: 'RAPIER_SYNC_WORKER_VERSION', text: RAPIER_SYNC_WORKER_VERSION},
		{type: 'durable_object_namespace', name: 'FILES', class_name: 'CloudflareSyncFiles'},
		{type: 'durable_object_namespace', name: 'SHARDS', class_name: 'CloudflareSyncShard'},
	]});
	t.after(() => w.close());
	const reply = await w.call('/workspace/files?path=Notes%2Fa.md', {headers: {'X-Rapier-Workspace': w.health.workspaceId}});
	assert.equal(reply.status, 403, 'a bucket the account does not list is not an owned Worker');
});

test('the free-tier limit is on by default, a person can turn it off to store more, and turning it back on refuses again at once', async t => {
	const w = await worker({total: 1, guard: 'bytes: 600 * 1024, classA: 900_000, classB: 9_000_000'}); t.after(() => w.close());
	assert.equal((await w.storage()).r2GuardOn, true, 'on by default');
	assert.equal((await w.put('Notes/a.bin', megabyte(1))).status, 200);
	const refused = await w.put('Notes/b.bin', megabyte(2));
	assert.equal(refused.status, 507);
	assert.equal((await refused.json()).error, 'r2_free_limit_reached');

	const off = await w.setGuard(false);
	assert.equal(off.status, 200);
	assert.equal((await off.json()).r2GuardOn, false);
	const allowed = await w.put('Notes/b.bin', megabyte(2));
	assert.equal(allowed.status, 200, 'with the limit off the same write is kept');
	const read = await w.get('Notes/b.bin');
	assert.deepEqual(new Uint8Array(await read.arrayBuffer()), megabyte(2));

	const on = await w.setGuard(true);
	assert.equal((await on.json()).r2GuardOn, true);
	const again = await w.put('Notes/c.bin', megabyte(3));
	assert.equal(again.status, 507, 'back on, the guard refuses again at once');
	const stays = await w.get('Notes/b.bin');
	assert.equal(stays.status, 200, 'what was kept while it was off stays readable');
	await stays.arrayBuffer();
});

test('Class A and Class B limits follow the same switch', async t => {
	const w = await worker({total: 1, guard: 'bytes: 9_500_000_000, classA: 3, classB: 4'}); t.after(() => w.close());
	await w.put('Notes/a.bin', megabyte(1));
	assert.equal((await w.put('Notes/b.bin', megabyte(2))).status, 507);
	await w.setGuard(false);
	assert.equal((await w.put('Notes/b.bin', megabyte(2))).status, 200);
	const first = await w.get('Notes/b.bin'); await first.arrayBuffer();
	const second = await w.get('Notes/b.bin'); assert.equal(second.status, 200, 'reads pass the Class B limit while it is off'); await second.arrayBuffer();
	await w.setGuard(true);
	assert.equal((await w.get('Notes/b.bin')).status, 507, 'and are refused again once it is on');
});

test('the switch takes only a boolean and nothing else, and leaves the guard as it was otherwise', async t => {
	const w = await worker({}); t.after(() => w.close());
	for (const body of ['{"guardOn":"no"}', '{"guardOn":false,"x":1}', '{}', '[]', 'nope']) {
		const reply = await w.call('/workspace/storage', {method: 'PUT', body: new TextEncoder().encode(body), headers: {'X-Rapier-Workspace': w.health.workspaceId, 'Content-Type': 'application/json'}});
		assert.equal(reply.status, 400, body);
	}
	assert.equal((await w.storage()).r2GuardOn, true, 'a refused change leaves the guard on');
});

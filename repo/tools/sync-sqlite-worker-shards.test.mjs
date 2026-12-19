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
const sharded = SYNC_SQLITE_WORKER_SOURCE.includes('class CloudflareSyncShard');

function scaled(source, {object = 4, total = 12, account = 0} = {}) {
	const smaller = source.replace(/DATABASE_BYTES = [^;,\n]+/, `DATABASE_BYTES = ${object} * 1024 * 1024`)
		.replace(/totalBytes: [^,}\n]+/, `totalBytes: ${total} * 1024 * 1024`);
	return account ? smaller.replace(/ACCOUNT_BYTES = [^,;\n]+/, `ACCOUNT_BYTES = ${account}`) : smaller;
}

async function worker(options) {
	const persist = await mkdtemp(join(tmpdir(), 'cf-shards-'));
	const bindings = [
		{type: 'plain_text', name: 'RAPIER_ACCOUNT_ID', text: account},
		{type: 'plain_text', name: 'RAPIER_SYNC_WORKER_VERSION', text: RAPIER_SYNC_WORKER_VERSION},
		{type: 'durable_object_namespace', name: 'FILES', class_name: 'CloudflareSyncFiles'},
		...(sharded ? [{type: 'durable_object_namespace', name: 'SHARDS', class_name: 'CloudflareSyncShard'}] : []),
	];
	const management = async request => {
		const path = new URL(request.url).pathname;
		if (path.endsWith('/settings')) return Response.json({success: true, result: {bindings}});
		return Response.json({success: true, result: {enabled: true}});
	};
	const runtime = new Miniflare({resourcePersistencePath: persist, workers: [{
		config: {name: 'shards', manifest: {mainModule: 'sync-sqlite-worker.mjs', modules: {'sync-sqlite-worker.mjs': {type: 'esm', contents: scaled(SYNC_SQLITE_WORKER_SOURCE, options)}}},
			env: {RAPIER_ACCOUNT_ID: {type: 'text', value: account}, RAPIER_SYNC_WORKER_VERSION: {type: 'text', value: RAPIER_SYNC_WORKER_VERSION}}},
		dev: {outboundService: {handler: management}},
	}]});
	await runtime.ensureReady();
	const call = (path, init = {}) => runtime.dispatchFetch('https://rapier-sync.test.workers.dev' + path, {...init, headers: {Authorization: 'Bearer token', ...init.headers}});
	const health = await (await call('/health')).json();
	const headers = extra => ({'X-Rapier-Workspace': health.workspaceId, ...extra});
	return {
		runtime,
		async put(path, bytes, match = '*') {
			return call('/workspace/files?path=' + encodeURIComponent(path), {method: 'PUT', body: bytes,
				headers: headers(match === '*' ? {'If-None-Match': '*'} : {'If-Match': match})});
		},
		async get(path) { return call('/workspace/files?path=' + encodeURIComponent(path), {headers: headers()}); },
		async remove(path, etag) { return call('/workspace/files?path=' + encodeURIComponent(path), {method: 'DELETE', headers: headers({'If-Match': etag})}); },
		async close() { await runtime.dispose(); await rm(persist, {recursive: true, force: true}); },
	};
}

const megabyte = seed => Uint8Array.from({length: MIB}, (_, i) => (i * 31 + seed * 7) & 255);

test('files past what one object holds are kept, and read back whole', async t => {
	const w = await worker({object: 4, total: 12}); t.after(() => w.close());
	const tags = [];
	for (let i = 0; i < 10; i++) {
		const reply = await w.put('Notes/file-' + i + '.bin', megabyte(i));
		assert.equal(reply.status, 200, 'file ' + i + ' answered ' + reply.status);
		tags.push(reply.headers.get('ETag'));
	}
	for (const i of [0, 4, 9]) {
		const reply = await w.get('Notes/file-' + i + '.bin');
		assert.equal(reply.status, 200);
		assert.deepEqual(new Uint8Array(await reply.arrayBuffer()), megabyte(i), 'file ' + i);
	}
});

test('a write that would pass the allowance is refused as storage full, nothing is half kept, and room returns when a file is removed', async t => {
	const w = await worker({object: 4, total: 12}); t.after(() => w.close());
	const tags = [];
	for (let i = 0; i < 12; i++) { const reply = await w.put('Notes/f' + i + '.bin', megabyte(i)); assert.equal(reply.status, 200, 'file ' + i); tags.push(reply.headers.get('ETag')); }
	const over = await w.put('Notes/over.bin', megabyte(99));
	assert.equal(over.status, 507);
	assert.equal((await over.json()).error, 'workspace_allowance_reached');
	assert.equal((await w.get('Notes/over.bin')).status, 404);
	assert.equal((await w.remove('Notes/f0.bin', tags[0])).status, 204);
	assert.equal((await w.put('Notes/over.bin', megabyte(99))).status, 200, 'the removed file made room');
});

test('an overwrite and a removal give the old chunks back', async t => {
	const w = await worker({object: 4, total: 12}); t.after(() => w.close());
	const first = await w.put('Notes/one.bin', megabyte(1));
	const second = await w.put('Notes/one.bin', megabyte(2), first.headers.get('ETag'));
	assert.equal(second.status, 200);
	assert.deepEqual(new Uint8Array(await (await w.get('Notes/one.bin')).arrayBuffer()), megabyte(2));
	for (let i = 0; i < 11; i++) assert.equal((await w.put('Notes/more-' + i + '.bin', megabyte(i))).status, 200, 'room after the overwrite, file ' + i);
});

test('every chunk has a written location, and a replaced file leaves none behind', async t => {
	const w = await worker({object: 4, total: 12}); t.after(() => w.close());
	const index = w.runtime.getStorage('sync').sql;
	const first = await w.put('Notes/a.bin', megabyte(1));
	assert.equal(index.exec('SELECT count(*) AS n FROM parts WHERE location LIKE ?', 'shard:%').one().n, 4, 'a megabyte is four chunks, each with a shard location');
	const second = await w.put('Notes/a.bin', megabyte(2), first.headers.get('ETag'));
	assert.equal(second.status, 200);
	await Promise.allSettled([...w.runtime.waitPromises]);
	assert.equal(index.exec('SELECT count(*) AS n FROM parts').one().n, 4, 'the old chunks are gone once the new file is published');
	assert.equal(index.exec('SELECT count(*) AS n FROM drops').one().n, 0);
});

test('a read that started on the old file finishes on it while the file is replaced', async t => {
	const w = await worker({object: 4, total: 12}); t.after(() => w.close());
	const first = await w.put('Notes/a.bin', megabyte(1));
	const reading = await w.get('Notes/a.bin');
	const reader = reading.body.getReader();
	const head = await reader.read();
	assert.ok(head.value.byteLength > 0);
	const replaced = await w.put('Notes/a.bin', megabyte(2), first.headers.get('ETag'));
	assert.equal(replaced.status, 200, 'a slow reader does not block the writer');
	const parts = [head.value];
	for (;;) { const {done, value} = await reader.read(); if (done) break; parts.push(value); }
	const whole = new Uint8Array(parts.reduce((n, part) => n + part.byteLength, 0));
	let at = 0; for (const part of parts) { whole.set(part, at); at += part.byteLength; }
	assert.deepEqual(whole, megabyte(1), 'the read finished on the file it started on');
	await Promise.allSettled([...w.runtime.waitPromises]);
	assert.deepEqual(new Uint8Array(await (await w.get('Notes/a.bin')).arrayBuffer()), megabyte(2));
	assert.equal(w.runtime.getStorage('sync').sql.exec('SELECT count(*) AS n FROM parts').one().n, 4, 'once the read ended the old chunks were dropped');
});

test("the allowance counts the index's own rows, not only the file bytes", async t => {
	const w = await worker({object: 4, total: 12, account: 520 * 1024}); t.after(() => w.close());
	const big = await w.put('Notes/big.bin', new Uint8Array(480 * 1024).fill(7));
	assert.equal(big.status, 507);
	assert.equal((await big.json()).error, 'workspace_allowance_reached');
	assert.equal((await w.put('Notes/small.bin', new Uint8Array(400 * 1024).fill(7))).status, 200);
});

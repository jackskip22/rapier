// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Miniflare} from './sync-journey-tail.mjs';
import {RAPIER_SYNC_WORKER_VERSION} from '../cloudflare-setup-server.mjs';
import {SYNC_SQLITE_WORKER_SOURCE} from '../workspace/sync-sqlite-source.mjs';
import {hooks} from './witnesses/_worker-pitr.mjs';

const account = 'ab'.repeat(16), DAY = 86_400_000, te = new TextEncoder(), td = new TextDecoder();

function scaled(source, {total = 3} = {}) {
	return source.replace(/DATABASE_BYTES = [^;,\n]+/, 'DATABASE_BYTES = 64 * 1024 * 1024').replace(/totalBytes: [^,}\n]+/, `totalBytes: ${total} * 1024 * 1024`);
}

async function worker({r2 = false, total = 3} = {}) {
	const persist = await mkdtemp(join(tmpdir(), 'cf-recovery-'));
	const bindings = [
		{type: 'plain_text', name: 'RAPIER_ACCOUNT_ID', text: account},
		{type: 'plain_text', name: 'RAPIER_SYNC_WORKER_VERSION', text: RAPIER_SYNC_WORKER_VERSION},
		{type: 'durable_object_namespace', name: 'FILES', class_name: 'CloudflareSyncFiles'},
		{type: 'durable_object_namespace', name: 'SHARDS', class_name: 'CloudflareSyncShard'},
		...(r2 ? [{type: 'r2_bucket', name: 'R2', bucket_name: 'rapier-sync-' + account.slice(0, 16)}] : []),
	];
	const management = async request => Response.json({success: true, result: new URL(request.url).pathname.endsWith('/settings') ? {bindings} : {enabled: true}});
	const runtime = new Miniflare({resourcePersistencePath: persist, workers: [{
		config: {name: 'recovery', manifest: {mainModule: 'sync-sqlite-worker.mjs', modules: {'sync-sqlite-worker.mjs': {type: 'esm', contents: scaled(SYNC_SQLITE_WORKER_SOURCE, {total})}}},
			env: {RAPIER_ACCOUNT_ID: {type: 'text', value: account}, RAPIER_SYNC_WORKER_VERSION: {type: 'text', value: RAPIER_SYNC_WORKER_VERSION}, ...(r2 ? {R2: {type: 'r2'}} : {})}},
		dev: {outboundService: {handler: management}},
	}]});
	await runtime.ensureReady();
	const call = (path, init = {}) => runtime.dispatchFetch('https://rapier-sync.test.workers.dev' + path, {...init, headers: {Authorization: 'Bearer token', ...init.headers}});
	const health = await (await call('/health')).json();
	const headers = extra => ({'X-Rapier-Workspace': health.workspaceId, ...extra});
	const api = {
		runtime, call, health,
		put: (path, bytes, match = '*') => call('/workspace/files?path=' + encodeURIComponent(path), {method: 'PUT', body: typeof bytes === 'string' ? te.encode(bytes) : bytes,
			headers: headers(match === '*' ? {'If-None-Match': '*'} : {'If-Match': match})}),
		get: async path => { const reply = await call('/workspace/files?path=' + encodeURIComponent(path), {headers: headers()}); return {status: reply.status, bytes: new Uint8Array(await reply.arrayBuffer()), reply}; },
		remove: (path, etag) => call('/workspace/files?path=' + encodeURIComponent(path), {method: 'DELETE', headers: headers({'If-Match': etag})}),
		list: async prefix => (await call('/workspace/files?prefix=' + encodeURIComponent(prefix), {headers: headers()})).json(),
		recovery: (query = '') => call('/workspace/recovery' + query, {headers: headers()}),
		restore: body => call('/workspace/recovery', {method: 'POST', headers: headers({'Content-Type': 'application/json'}), body: te.encode(JSON.stringify(body))}),
		async objects() {
			const mod = await runtime.ensureReady();
			const sync = await runtime.getObject(mod, 'sync');
			const shards = [];
			for (let i = 0; i < 32; i++) shards.push(await runtime.getShard(mod, 'shard-' + i));
			return {sync, shards, all: [sync, ...shards]};
		},
		async close() { await runtime.dispose(); await rm(persist, {recursive: true, force: true}); },
	};
	return api;
}

test('the hidden history and removed folders take plain Markdown and media, are deleted for good, and nothing else hidden is admitted', async t => {
	const w = await worker(); t.after(() => w.close());
	const leaf = 'Note--0123456789ab--2026-12-07T08-00-00-000Z--abcdef012345.md';
	for (const area of ['history', 'removed']) {
		const path = `Notes/.rapier/${area}/${leaf}`;
		const made = await w.put(path, `<!-- rapier-${area} {"v":1} -->\n# Note\n\nWords.\n`);
		assert.equal(made.status, 200, area);
		assert.equal(td.decode((await w.get(path)).bytes).includes('Words.'), true);
		const listed = await w.list(`Notes/.rapier/${area}/`);
		assert.deepEqual(listed.files.map(row => row.path), [path]);
		const gone = await w.remove(path, made.headers.get('ETag'));
		assert.equal(gone.status, 204);
		assert.equal((await w.get(path)).status, 404);
		const kept = await w.list('.rapier/removed/');
		assert.equal(kept.files.length, 0, 'a hidden file is deleted for good: the server keeps no second copy of a copy');
	}
	const media = await w.put('Notes/.rapier/history/media--' + 'a'.repeat(64) + '--photo.png', new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 255, 254]));
	assert.equal(media.status, 200, 'history-bound media is bytes, not text');
	for (const bad of ['Notes/.rapier/other/x.md', 'Notes/.rapier/history/.hidden.md', 'Notes/.rapier/history/sub/x.md', '.rapier/history/x.md', 'Notes/.rapier/x.md']) {
		assert.equal((await w.put(bad, 'x')).status, 400, bad);
	}
});

test('a restore takes the sync object and all 32 shards to the same instant, and a file reads back whole afterwards', async t => {
	const w = await worker(); t.after(() => w.close());
	const big = Uint8Array.from({length: 1024 * 1024}, (_, i) => (i * 7) & 255);
	const first = await w.put('Notes/A.bin', big);
	const rig = await hooks(w);
	const good = Date.now() - 60_000; rig.mark(good);
	assert.equal(rig.log.length, 0);
	await w.put('Notes/B.md', 'after the incident\n');
	const changed = Uint8Array.from({length: 1024 * 1024}, (_, i) => (i * 11) & 255);
	await w.put('Notes/A.bin', changed, first.headers.get('ETag'));
	for (let i = 0; i < 40; i++) { await w.call('/health'); await new Promise(r => setTimeout(r, 10)); }

	const info = await (await w.recovery('?at=' + good)).json();
	assert.equal(info.ok, true);
	assert.equal(info.windowDays, 30);
	assert.equal(info.objects, 33);

	const done = await w.restore({at: good});
	assert.equal(done.status, 200);
	const result = await done.json();
	for (let i = 0; i < 100 && rig.log.filter(row => row[0] === 'abort').length < 33; i++) await new Promise(r => setTimeout(r, 20));
	assert.equal(result.ok, true);
	assert.equal(result.restoredObjects, 33);
	assert.equal(typeof result.undoBookmark, 'string');
	const restores = rig.log.filter(row => row[0] === 'restore'), aborts = rig.log.filter(row => row[0] === 'abort');
	assert.equal(restores.length, 33, 'every object was asked');
	assert.equal(new Set(restores.map(row => row[1])).size, 33);
	assert.equal(aborts.length, 33, 'and every object restarted');
	assert.equal(aborts.at(-1)[1], rig.sync, 'the index restarts last');

	const names = (await w.list('Notes/')).files.map(row => row.path).sort();
	assert.deepEqual(names, ['Notes/A.bin'], 'the file made after the instant is gone');
	const back = await w.get('Notes/A.bin');
	assert.equal(back.status, 200);
	assert.deepEqual(back.bytes, big, 'A reads back whole from the shards as it was');

	const undone = await w.restore({bookmark: result.undoBookmark});
	assert.equal(undone.status, 200);
	for (let i = 0; i < 100 && rig.log.filter(row => row[0] === 'abort').length < 66; i++) await new Promise(r => setTimeout(r, 20));
	assert.deepEqual((await w.list('Notes/')).files.map(row => row.path).sort(), ['Notes/A.bin', 'Notes/B.md']);
	assert.deepEqual((await w.get('Notes/A.bin')).bytes, changed);
});

test('a restore is refused while a file is open, and when one object cannot take it nothing is left half restored', async t => {
	const w = await worker(); t.after(() => w.close());
	await w.put('Notes/A.md', 'before\n');
	let rig = await hooks(w);
	const good = Date.now() - 60_000; rig.mark(good);
	await w.put('Notes/B.md', 'after\n');

	const open = await w.call('/workspace/files?path=' + encodeURIComponent('Notes/B.md'), {headers: {'X-Rapier-Workspace': w.health.workspaceId}});
	const busy = await w.restore({at: good});
	assert.equal(busy.status, 503);
	assert.equal((await busy.json()).error, 'workspace_busy');
	assert.equal(rig.log.length, 0, 'no object was asked');
	await open.arrayBuffer();
	for (let i = 0; i < 30; i++) { await w.call('/health'); await new Promise(r => setTimeout(r, 10)); }

	rig = await hooks(w, {failShard: 5}); rig.mark(good);
	const failed = await w.restore({at: good});
	assert.equal(failed.status, 503);
	assert.equal(rig.log.filter(row => row[0] === 'abort').length, 0, 'nothing restarted');
	assert.deepEqual((await w.list('Notes/')).files.map(row => row.path).sort(), ['Notes/A.md', 'Notes/B.md'], 'everything is as it was');
});

test('a time outside the 30 days, a body that is not exactly one choice, and a runtime without bookmarks are refused', async t => {
	const w = await worker(); t.after(() => w.close());
	const unavailable = await w.recovery();
	assert.equal(unavailable.status, 501);
	assert.equal((await unavailable.json()).error, 'recovery_unavailable');
	await hooks(w);
	assert.equal((await w.recovery('?at=' + (Date.now() - 31 * DAY))).status, 400);
	assert.equal((await w.recovery('?at=' + (Date.now() + 60_000))).status, 400);
	for (const body of [{}, {at: Date.now() - 1000, bookmark: 'x'}, {at: 'soon'}, {bookmark: 12}]) assert.equal((await w.restore(body)).status, 400, JSON.stringify(body));
	assert.equal((await w.call('/workspace/recovery')).status, 409, 'the workspace header is required');
});

test('replaced R2 objects are kept for the 30 days a restore can reach and counted against the free tier until they go, and a removed file keeps its objects in the bin', async t => {
	const w = await worker({r2: true, total: 1}); t.after(() => w.close());
	const real = Date.now; let skew = 0; Date.now = () => real() + skew; t.after(() => { Date.now = real; });
	const MIB = 1024 * 1024, bytes = seed => Uint8Array.from({length: MIB}, (_, i) => (i * seed) & 255);
	await w.put('Notes/Fill.bin', bytes(1));
	const spilled = await w.put('Notes/Spill.bin', bytes(3));
	assert.equal(w.runtime.r2.objects.size, 4);
	const used = async () => (await (await w.call('/workspace/storage', {headers: {'X-Rapier-Workspace': w.health.workspaceId}})).json()).r2UsedBytes;
	assert.equal(await used(), MIB);
	const replaced = await w.put('Notes/Spill.bin', bytes(5), spilled.headers.get('ETag'));
	assert.equal(replaced.status, 200);
	for (let i = 0; i < 30; i++) { await w.list('Notes/'); await new Promise(r => setTimeout(r, 10)); }
	assert.equal(w.runtime.r2.objects.size, 8, 'the replaced version is still in R2: a restore may need it');
	assert.equal(await used(), 2 * MIB, 'and it still counts against the free tier');
	skew = 31 * DAY;
	for (let i = 0; i < 40 && w.runtime.r2.objects.size > 4; i++) { await w.list('Notes/'); await new Promise(r => setTimeout(r, 10)); }
	assert.equal(w.runtime.r2.objects.size, 4, 'after 30 days it is deleted');
	assert.equal(await used(), MIB, 'and its bytes are given back');
	assert.equal((await w.remove('Notes/Spill.bin', replaced.headers.get('ETag'))).status, 204);
	for (let i = 0; i < 20; i++) { await w.list('Notes/'); await new Promise(r => setTimeout(r, 10)); }
	assert.equal(w.runtime.r2.objects.size, 4);
	assert.equal(await used(), MIB);
});

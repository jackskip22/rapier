import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import * as Personal from '../notes/personal.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VECTORS = JSON.parse(fs.readFileSync(path.join(__dirname, 'sync-vectors', 'settings-sync-vectors.json'), 'utf8'));
const sha256Hex = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const td = new TextDecoder('utf-8', {fatal: true});
const te = new TextEncoder();

function makeMemoryPersonal(writerHex, time = {now: 1759654800000}) {
	let data = {writer: writerHex, records: {}, blobs: {}, ledger: []};
	let failing = false;
	const owner = Personal.createPersonalOwner({
		now: () => time.now,
		storage: {
			async read() { return structuredClone(data); },
			async update(fn) {
				if (failing) throw new Error('interrupted personal write');
				data = structuredClone(fn(structuredClone(data)));
				return structuredClone(data);
			}
		}
	});
	return {owner, time, raw: () => structuredClone(data), fail: on => { failing = on; }};
}

test('shared vectors: hybrid logical clock n = max(seen + 1, now)', async () => {
	assert.equal(typeof Personal.personalTick, 'function', 'personalTick must be exported');
	for (const row of VECTORS.clockCases) {
		const maxSeen = Math.max(0, ...row.seen);
		assert.equal(Personal.personalTick(maxSeen, row.now), row.expectedN, row.id);
	}
});

test('shared vectors: canonical .rapier-settings.json codec, merge, ledger, restore, exclusions, wishes, single-side keys and assets', async () => {
	assert.equal(typeof Personal.mergePersonal, 'function', 'mergePersonal must be exported');
	assert.equal(typeof Personal.encodePersonalSettings, 'function', 'encodePersonalSettings must be exported');
	assert.equal(typeof Personal.decodePersonalSettings, 'function', 'decodePersonalSettings must be exported');

	for (const row of VECTORS.mergeAndCodecCases) {
		if (row.id === 'v02-later-choice-wins-over-higher-writer' || row.id === 'v03-tie-break-writer-order') {
			assert.deepEqual(
				Personal.mergePersonal(row.local.records, row.remote.records),
				Personal.mergePersonal(row.remote.records, row.local.records),
				row.id + ': merge must be commutative'
			);
			let saved = {writer: row.writerLocal, records: structuredClone(row.local.records), blobs: {}, ledger: []};
			const owner = Personal.createPersonalOwner({
				now: () => 1759914000000,
				storage: {
					async read() { return structuredClone(saved); },
					async update(fn) { saved = structuredClone(fn(structuredClone(saved))); return structuredClone(saved); }
				}
			});
			await owner.ready;
			const baseline = await owner.snapshot();
			await owner.commit(row.remote, baseline);
			const snap = await owner.snapshot();
			const bytes = await Personal.encodePersonalSettings(snap);
			assert.equal(td.decode(bytes), row.expectedJson, row.id + ': canonical JSON mismatch');
			assert.equal(sha256Hex(bytes), row.expectedSha256, row.id + ': SHA-256 mismatch');
			assert.ok(!td.decode(bytes).includes('"ledger"'), row.id + ': ledger must never enter .rapier-settings.json');
			const ledger = await owner.ledger();
			assert.equal(ledger.length, row.expectedLocalLedger.length, row.id + ': ledger length');
			for (let i = 0; i < row.expectedLocalLedger.length; i++) {
				const exp = row.expectedLocalLedger[i];
				assert.equal(ledger[i].key, exp.key);
				assert.deepEqual(ledger[i].value, exp.value);
				assert.equal(ledger[i].by, exp.by);
				assert.equal(ledger[i].n, exp.n);
				assert.deepEqual(ledger[i].over, exp.over);
			}
		} else if (row.id === 'v04-restore-wins-and-leaves-ledger') {
			let saved = {
				writer: row.writerLocal,
				records: structuredClone(row.beforeRestore.records),
				blobs: {},
				ledger: [structuredClone(row.restoreEntry)]
			};
			const owner = Personal.createPersonalOwner({
				now: () => row.nowAtRestore,
				storage: {
					async read() { return structuredClone(saved); },
					async update(fn) { saved = structuredClone(fn(structuredClone(saved))); return structuredClone(saved); }
				}
			});
			await owner.ready;
			await owner.restore(row.restoreEntry);
			assert.equal((await owner.ledger()).length, 0, 'restored choice must leave the ledger');
			const bytes = await Personal.encodePersonalSettings(await owner.snapshot());
			assert.equal(td.decode(bytes), row.expectedJson, row.id + ': canonical JSON mismatch');
			assert.equal(sha256Hex(bytes), row.expectedSha256, row.id + ': SHA-256 mismatch');
		} else if (row.id === 'v05-device-only-exclusions') {
			const bytes = await Personal.encodePersonalSettings(row.inputWithDeviceKeys);
			assert.equal(td.decode(bytes), row.expectedJson, row.id + ': device-only keys stripped on encode');
			assert.equal(sha256Hex(bytes), row.expectedSha256);
			const decoded = await Personal.decodePersonalSettings(te.encode(JSON.stringify(row.inputWithDeviceKeys)));
			assert.ok(!Object.hasOwn(decoded.records, 'preference/readOnly'));
			assert.ok(!Object.hasOwn(decoded.records, 'preference/fontSize'));
			const p = makeMemoryPersonal('a'.repeat(32));
			await p.owner.ready;
			await p.owner.set('preference/readOnly', true);
			await p.owner.set('preference/fontSize', 'xl');
			await p.owner.set('preference/theme', 'dark');
			const snapBytes = await Personal.encodePersonalSettings(await p.owner.snapshot());
			assert.equal(td.decode(snapBytes), row.expectedJson);
		} else if (row.id === 'v06-plugin-wish-and-local-decline') {
			const bytes = await Personal.encodePersonalSettings(row.doc);
			assert.equal(td.decode(bytes), row.expectedJson);
			assert.equal(sha256Hex(bytes), row.expectedSha256);
			const decoded = await Personal.decodePersonalSettings(bytes);
			const declined = new Set(row.declinedLocally);
			const wireWishes = Object.keys(decoded.records).filter(k => k.startsWith('plugin/') && decoded.records[k].value === true).map(k => k.slice(7)).sort();
			const activeWishes = wireWishes.filter(k => !declined.has(k));
			assert.deepEqual(wireWishes, row.expectedWireWishes);
			assert.deepEqual(activeWishes, row.expectedActiveWishes);
		} else if (row.id === 'v07-single-side-keys-preserved') {
			const mergedA = Personal.mergePersonal(row.webDoc.records, row.androidDoc.records);
			const mergedB = Personal.mergePersonal(row.androidDoc.records, row.webDoc.records);
			assert.deepEqual(mergedA, mergedB);
			const bytes = await Personal.encodePersonalSettings({records: mergedA, blobs: {}});
			assert.equal(td.decode(bytes), row.expectedJson, row.id + ': canonical JSON mismatch');
			assert.equal(sha256Hex(bytes), row.expectedSha256, row.id + ': SHA-256 mismatch');
			const roundTrip = await Personal.encodePersonalSettings(await Personal.decodePersonalSettings(bytes));
			assert.equal(td.decode(roundTrip), row.expectedJson);
		} else if (row.id === 'v08-asset-blob-digest-and-tombstone') {
			const p = makeMemoryPersonal('a'.repeat(32), {now: 1759654800000});
			await p.owner.ready;
			await p.owner.putAsset(row.assetKey, row.assetBody);
			const assetBytes = await Personal.encodePersonalSettings(await p.owner.snapshot());
			assert.equal(td.decode(assetBytes), row.expectedAssetJson);
			assert.equal(sha256Hex(assetBytes), row.expectedAssetSha256);
			const baseline = await p.owner.snapshot();
			await p.owner.commit(row.tombstoneRemote, baseline);
			const tombBytes = await Personal.encodePersonalSettings(await p.owner.snapshot());
			assert.equal(td.decode(tombBytes), row.expectedTombstoneJson);
			assert.equal(sha256Hex(tombBytes), row.expectedTombstoneSha256);
		}
	}

	for (const refusal of VECTORS.refusalCases) {
		await assert.rejects(
			() => Personal.decodePersonalSettings(te.encode(refusal.rawJson)),
			err => err && err.code === refusal.expectedCode,
			refusal.id
		);
	}
});

test('concurrent local edit during download wins over incoming remote snapshot and failed persistence preserves shelf', async () => {
	const MON = 1759654800000;
	const pa = makeMemoryPersonal('a'.repeat(32), {now: MON});
	const pb = makeMemoryPersonal('b'.repeat(32), {now: MON});
	await Promise.all([pa.owner.ready, pb.owner.ready]);
	await pa.owner.set('preference/accent', '#12A594');
	await pa.owner.set('drawing/nib', '8');
	await pa.owner.set('preference/theme', 'dark');
	const baseline = await pb.owner.snapshot();
	const remote = await pa.owner.snapshot();
	await pb.owner.set('preference/theme', 'light');
	await pb.owner.commit(remote, baseline);
	assert.equal(pb.owner.values('preference/').theme, 'light', 'an edit during download must not be replaced');
	assert.equal(pb.owner.values('preference/').accent, '#12A594');
	const after = await pb.owner.snapshot();
	assert.ok(after.records['preference/theme'].n > remote.records['preference/theme'].n, 'concurrent local edit advances clock past incoming revision');

	const beforeFail = await pb.owner.snapshot();
	pb.fail(true);
	await assert.rejects(() => pb.owner.commit(remote, baseline), /interrupted/);
	pb.fail(false);
	assert.deepEqual(await pb.owner.snapshot(), beforeFail, 'failed persistence must keep prior shelf');
});

import {plainName} from '../notes/plain-store.mjs';
import {SYNC_SQLITE_WORKER_SOURCE} from '../workspace/sync-sqlite-source.mjs';
import {RAPIER_SYNC_WORKER_VERSION as CLIENT_WORKER_VERSION} from '../notes/cloudflare-setup.mjs';
import {RAPIER_SYNC_WORKER_VERSION as SERVER_WORKER_VERSION} from '../cloudflare-setup-server.mjs';
import {DatabaseSync} from 'node:sqlite';
import vm from 'node:vm';

function loadSqliteWorkerClass(sourceText) {
	const transformed = sourceText
		.replace("import {DurableObject} from 'cloudflare:workers';", 'class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }')
		.replace(/^export class /gm, 'class ')
		.replace(/export default \{[\s\S]*\};\s*$/, 'globalThis.CloudflareSyncFiles = CloudflareSyncFiles; globalThis.CloudflareSyncShard = CloudflareSyncShard;');
	class FixedLengthStream extends TransformStream {
		constructor(expected) {
			let seen = 0;
			super({
				transform(chunk, controller) {
					seen += chunk.byteLength;
					if (seen > expected) controller.error(new TypeError('FixedLengthStream exceeded expected byte length'));
					else controller.enqueue(chunk);
				},
				flush(controller) {
					if (seen !== expected) controller.error(new TypeError('FixedLengthStream truncated'));
				}
			});
		}
	}
	if (!ReadableStream.prototype.__byobSettingsPatched) {
		const origGetReader = ReadableStream.prototype.getReader;
		ReadableStream.prototype.getReader = function getReader(options) {
			if (options?.mode === 'byob') {
				const base = origGetReader.call(this);
				let stash = new Uint8Array(0);
				return {
					async readAtLeast(minBytes, view) {
						const limit = view.byteLength, acc = new Uint8Array(limit);
						let offset = 0;
						if (stash.byteLength) {
							const take = Math.min(stash.byteLength, limit);
							acc.set(stash.subarray(0, take), 0);
							offset += take;
							stash = stash.subarray(take);
						}
						while (offset < minBytes) {
							const {done, value} = await base.read();
							if (value?.byteLength) {
								const room = limit - offset, take = Math.min(value.byteLength, room);
								acc.set(value.subarray(0, take), offset);
								offset += take;
								if (value.byteLength > take) stash = value.subarray(take);
							}
							if (done) return {done: true, value: offset ? acc.subarray(0, offset) : undefined};
						}
						return {done: false, value: acc.subarray(0, offset)};
					},
					cancel: reason => base.cancel(reason),
					releaseLock: () => base.releaseLock()
				};
			}
			return origGetReader.call(this, options);
		};
		ReadableStream.prototype.__byobSettingsPatched = true;
	}
	const context = {
		console, URL, Headers, Request, Response, ReadableStream, WritableStream, TransformStream, FixedLengthStream,
		TextEncoder, TextDecoder, AbortController, AbortSignal, crypto, setTimeout, clearTimeout,
		Uint8Array, ArrayBuffer, Math, Date, Number, String, Boolean, Object, Array, Map, Set, RegExp, JSON, Error, Promise
	};
	context.globalThis = context;
	vm.runInNewContext(transformed, context);
	return Object.assign(context.CloudflareSyncFiles, {Shard: context.CloudflareSyncShard});
}

function makeSqliteStorage() {
	const db = new DatabaseSync(':memory:');
	const sql = {
		databaseSize: 4096,
		exec(query, ...params) {
			if (!params.length) {
				const trimmed = query.trim();
				if (/^SELECT\b/i.test(trimmed)) {
					const rows = db.prepare(trimmed).all();
					return {toArray: () => rows, one: () => rows[0]};
				}
				db.exec(query);
				return {toArray: () => [], one: () => undefined};
			}
			const stmt = db.prepare(query);
			const normParams = params.map(p => p instanceof Uint8Array ? Buffer.from(p.buffer, p.byteOffset, p.byteLength) : p);
			if (/^SELECT\b/i.test(query.trim())) {
				const rows = stmt.all(...normParams).map(r => {
					const out = {...r};
					if (out.body instanceof Uint8Array) {
						out.body = out.body.buffer.slice(out.body.byteOffset, out.body.byteOffset + out.body.byteLength);
					}
					return out;
				});
				return {toArray: () => rows, one: () => rows[0]};
			}
			stmt.run(...normParams);
			return {toArray: () => [], one: () => undefined};
		}
	};
	return {
		sql,
		transactionSync(fn) {
			db.exec('SAVEPOINT sp');
			try { const res = fn(); db.exec('RELEASE sp'); return res; }
			catch (err) { db.exec('ROLLBACK TO sp'); db.exec('RELEASE sp'); throw err; }
		},
		async sync() {},
		close: () => db.close()
	};
}

test('plain transport and Cloudflare SQLite Worker v5 admit .rapier-settings.json and reject rogue dotfiles', async () => {
	assert.equal(plainName('.rapier-settings.json'), '.rapier-settings.json');
	assert.throws(() => plainName('.rapier-secret.json'));

	const sqliteSource = fs.readFileSync(path.join(__dirname, '..', 'workspace', 'sync-sqlite-worker.mjs'), 'utf8');
	assert.equal(SYNC_SQLITE_WORKER_SOURCE, sqliteSource, 'sync-sqlite-source.mjs must equal sync-sqlite-worker.mjs');
	assert.equal(CLIENT_WORKER_VERSION, '5');
	assert.equal(SERVER_WORKER_VERSION, '5');

	const ktSetup = fs.readFileSync(path.join(__dirname, '..', 'android-sync', 'src', 'main', 'java', 'app', 'rapier', 'sync', 'CloudflareSetup.kt'), 'utf8');
	assert.match(ktSetup, /const val WORKER_VERSION = "5"/);
	const ktSourceLine = ktSetup.split('\n').find(l => l.includes('val WORKER_SOURCE: String = '));
	assert.ok(ktSourceLine, 'CloudflareSetup.kt WORKER_SOURCE line present');
	assert.equal(JSON.parse(ktSourceLine.split(' = ').slice(1).join(' = ').replaceAll('\\$', '$')), sqliteSource);

	const ktPlainFiles = fs.readFileSync(path.join(__dirname, '..', 'android-sync', 'src', 'main', 'java', 'app', 'rapier', 'sync', 'PlainFiles.kt'), 'utf8');
	assert.ok(ktPlainFiles.includes('.rapier-settings.json'), 'PlainFiles.kt moveName must admit .rapier-settings.json');

	const CloudflareSyncFiles = loadSqliteWorkerClass(sqliteSource);
	const storage = makeSqliteStorage();
	const pending = [], shardStorages = [];
	try {
		const ctx = {storage, waitUntil(p) { pending.push(p); }};
		const shardObjects = new Map();
		const shards = {getByName: name => {
			if (!shardObjects.has(name)) {
				const own = makeSqliteStorage(); shardStorages.push(own);
				shardObjects.set(name, new CloudflareSyncFiles.Shard({storage: own, waitUntil() {}}, {}));
			}
			const shard = shardObjects.get(name);
			return {put: async (...args) => shard.put(...args), drop: async (...args) => shard.drop(...args),
				get: async (...args) => { const body = shard.get(...args); return body instanceof Uint8Array ? body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) : body; }};
		}};
		const worker = new CloudflareSyncFiles(ctx, {RAPIER_SYNC_WORKER_VERSION: '5', SHARDS: shards});
		const healthRes = await worker.fetch(new Request('https://sync.test/health'));
		assert.equal(healthRes.status, 200);
		const health = await healthRes.json();
		assert.equal(health.version, '5');
		const wsId = health.workspaceId;

		const bodyText = VECTORS.mergeAndCodecCases[0].expectedJson;
		const putRes = await worker.fetch(new Request('https://sync.test/workspace/files?path=notes%2F.rapier-settings.json', {
			method: 'PUT',
			headers: {
				'X-Rapier-Workspace': wsId,
				'If-None-Match': '*',
				'Content-Type': 'application/json; charset=utf-8'
			},
			body: bodyText
		}));
		assert.equal(putRes.status, 200, 'CloudflareSyncFiles PUT notes/.rapier-settings.json must succeed');
		const putBody = await putRes.json();
		assert.ok(putBody.etag);

		const getRes = await worker.fetch(new Request('https://sync.test/workspace/files?path=notes%2F.rapier-settings.json', {
			headers: {'X-Rapier-Workspace': wsId}
		}));
		assert.equal(getRes.status, 200);
		assert.equal(getRes.headers.get('Content-Type'), 'application/json; charset=utf-8');
		assert.equal(await getRes.text(), bodyText);
		await Promise.all(pending);

		const listRes = await worker.fetch(new Request('https://sync.test/workspace/files?prefix=notes%2F', {
			headers: {'X-Rapier-Workspace': wsId}
		}));
		const listJson = await listRes.json();
		assert.deepEqual(listJson.files.map(f => f.path), ['notes/.rapier-settings.json']);

		const badRes = await worker.fetch(new Request('https://sync.test/workspace/files?path=notes%2F.env', {
			method: 'PUT',
			headers: {'X-Rapier-Workspace': wsId, 'If-None-Match': '*'},
			body: '{}'
		}));
		assert.equal(badRes.status, 400, 'rogue dotfiles must remain refused (a root .rapier-<word>.json is admitted by design: tools/sync-sqlite-worker-paths.test.mjs)');
	} finally {
		storage.close();
		for (const own of shardStorages) own.close();
	}
});

import {owned} from './witnesses/_notes-rig.mjs';
import {createPlainSession} from '../notes/sync-plain-session.mjs';
import {createPlainCompanionSession} from '../notes/sync-plain-companion.mjs';

function createSharedPlainBackend({destination = '6'.repeat(32), marker = '8'.repeat(32), service = 'webdav'} = {}) {
	let paused = false, armed = false, serial = 0, revSeq = 0;
	const jobs = new Map(), bodies = new Map(), manifests = [], retirements = new Map();
	const remote = new Map(), transfers = new Map();
	const keyOf = (area, name) => `${area}/${name}`;
	const nextRev = () => `"etag-${++revSeq}"`;
	const refused = (code, msg = `Rapier Sync (${code})`) => Object.assign(new Error(msg), {refused: code});

	const writeRemote = (area, name, bytes) => {
		const buf = Uint8Array.from(typeof bytes === 'string' ? te.encode(bytes) : bytes);
		const row = {bytes: buf, sha256: sha256Hex(buf), rev: nextRev()};
		remote.set(keyOf(area, name), row);
		return row;
	};

	async function call(method, args = {}) {
		if (method === 'status') return {state: 'ready', listing: false, ready: true};
		if (method === 'plain.status') return {offered: true, outbox: true, destinations: [{id: destination, service, marker}]};
		if (method === 'pause') { paused = true; return {}; }
		if (method === 'cancel') { transfers.delete(args.transfer); return {}; }
		if (method === 'resume') { armed = true; paused = false; return {verifiedObjects: 0, keptObjects: 0}; }
		if (method === 'plain.put.begin' || method === 'plain.remove') throw refused('CAPABILITY');
		if (method === 'plain.list') {
			const prefix = `${args.area}/`;
			return {
				files: [...remote.entries()].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => ({
					name: k.slice(prefix.length), rev: v.rev, size: v.bytes.length
				}))
			};
		}
		if (method === 'plain.get.begin') {
			const found = remote.get(keyOf(args.area, args.name));
			if (!found) return {missing: true};
			const transfer = (++serial).toString(16).padStart(32, '0');
			transfers.set(transfer, {bytes: found.bytes});
			return {transfer, rev: found.rev, size: found.bytes.length, sha256: found.sha256};
		}
		if (method === 'plain.get.chunk') {
			const held = transfers.get(args.transfer);
			return {offset: args.offset, bytes: held.bytes.slice(args.offset, args.offset + args.size)};
		}
		if (method === 'plain.get.end') { transfers.delete(args.transfer); return {}; }
		const fenced = new Set([...retirements.values()].flatMap(r => r.operations.map(m => m.id)));
		const receipt = row => ({
			operationId: row.operationId, op: row.op, size: row.size, sha256: row.sha256,
			state: row.state, batchId: row.batchId, batchIndex: row.batchIndex, batchSize: row.batchSize,
			queued: row.state === 'queued',
			...(row.rev !== undefined ? {rev: row.rev} : {}),
			...(row.code ? {code: row.code} : {})
		});
		if (method === 'plain.outbox.list') {
			return {
				jobs: [...jobs.values()].filter(r => r.destination === args.destination && r.state !== 'acknowledged' && !fenced.has(r.operationId)).map(r => ({
					...receipt(r), area: r.area, name: r.name, ifAbsent: r.ifAbsent === true,
					...(r.ifRev ? {ifRev: r.ifRev} : {}), dependencies: structuredClone(r.dependencies)
				})),
				retirements: [...retirements.values()].filter(r => r.destination === args.destination && r.operations.some(m => !r.acknowledged.has(m.id)))
					.map(r => ({batchId: r.batchId, operations: structuredClone(r.operations), reason: 'never_dispatched'}))
			};
		}
		if (method === 'plain.enqueue.begin') {
			if (!armed || paused) throw refused('PAUSED');
			const transfer = (++serial).toString(16).padStart(32, '0');
			transfers.set(transfer, {binding: structuredClone(args), chunks: [], length: 0});
			return {transfer};
		}
		if (method === 'plain.put.chunk') {
			const held = transfers.get(args.transfer);
			held.chunks.push(Uint8Array.from(args.bytes));
			held.length += args.bytes.length;
			return {offset: held.length};
		}
		if (method === 'plain.enqueue.end') {
			const held = transfers.get(args.transfer);
			const bytes = new Uint8Array(Buffer.concat(held.chunks)), binding = held.binding;
			if (!jobs.has(binding.operationId)) {
				bodies.set(binding.operationId, bytes);
				jobs.set(binding.operationId, {...binding, state: 'staged'});
			}
			transfers.delete(args.transfer);
			return receipt(jobs.get(binding.operationId));
		}
		if (method === 'plain.batch.commit') {
			if (!manifests.some(m => m.batchId === args.batchId)) {
				args.operationIds.forEach(id => { jobs.get(id).state = 'queued'; });
				manifests.push({destination: args.destination, batchId: args.batchId, operationIds: [...args.operationIds]});
			}
			return {committed: true, batchId: args.batchId, count: args.operationIds.length};
		}
		if (method === 'plain.batch.retire') {
			const operations = args.operationIds.map((id, i) => ({id, sha256: args.sha256s[i]}));
			for (const m of operations) {
				const row = jobs.get(m.id);
				if (row && (row.attempted || !['staged', 'queued'].includes(row.state))) return {retired: false, batchId: args.batchId, count: operations.length};
			}
			retirements.set(args.batchId, {destination: args.destination, batchId: args.batchId, operations, acknowledged: new Set()});
			for (const m of operations) if (jobs.has(m.id)) jobs.get(m.id).state = 'retired';
			return {retired: true, batchId: args.batchId, count: operations.length};
		}
		if (method === 'plain.outbox.retire') {
			const row = jobs.get(args.operationId);
			if (row && row.state !== 'acknowledged') { row.state = 'retired'; delete row.code; }
			return {retired: true, operationId: args.operationId, sha256: args.sha256};
		}
		if (method === 'plain.outbox.ack') {
			for (const r of retirements.values()) {
				if (r.operations.some(m => m.id === args.operationId)) {
					r.acknowledged.add(args.operationId);
					if (jobs.has(args.operationId)) { jobs.get(args.operationId).state = 'acknowledged'; jobs.get(args.operationId).acknowledgedAs = 'kept'; }
					bodies.delete(args.operationId);
					return {acknowledged: true, operationId: args.operationId, sha256: args.sha256};
				}
			}
			const row = jobs.get(args.operationId);
			row.state = 'acknowledged'; row.acknowledgedAs = args.disposition; delete row.code; bodies.delete(args.operationId);
			return {acknowledged: true, operationId: args.operationId, sha256: args.sha256};
		}
		throw new Error(`Unexpected companion call: ${method}`);
	}

	function drain() {
		if (!armed || paused) return;
		for (;;) {
			let next = null;
			for (const batch of manifests) {
				if (retirements.has(batch.batchId)) continue;
				const ordered = batch.operationIds.map(id => jobs.get(id));
				if (ordered.every(r => r.state === 'acknowledged')) continue;
				const pending = ordered.find(r => r.state !== 'verified' && !(r.state === 'acknowledged' && r.acknowledgedAs === 'verified'));
				if (!pending) continue;
				if (pending.state === 'queued') next = pending;
				break;
			}
			if (!next) return;
			for (const dep of next.dependencies) {
				const got = remote.get(keyOf(dep.area, dep.name));
				if (!got || got.sha256 !== dep.sha256 || got.bytes.length !== dep.size) {
					next.state = 'held'; next.code = 'DEPENDENCY'; return;
				}
			}
			const k = keyOf(next.area, next.name), current = remote.get(k);
			if (next.op === 'put' && current && current.sha256 === next.sha256 && current.bytes.length === next.size) {
				next.rev = current.rev; next.state = 'verified'; continue;
			}
			if (next.op === 'remove' && !current) {
				next.rev = null; next.state = 'verified'; continue;
			}
			if (next.op === 'put' ? (next.ifAbsent ? !!current : !current || current.rev !== next.ifRev) : (!current || current.rev !== next.ifRev)) {
				next.state = 'held'; next.code = 'CONFLICT'; return;
			}
			next.attempted = true;
			if (next.op === 'put') {
				const put = writeRemote(next.area, next.name, bodies.get(next.operationId));
				next.rev = put.rev; next.state = 'verified';
			} else {
				remote.delete(k); next.rev = null; next.state = 'verified';
			}
		}
	}

	function webStore(area = 'notes') {
		const mapArea = sub => !sub ? area : `${area}/${sub}`;
		return {
			place: `https://files.example/${area}`,
			async list() {
				const prefix = `${area}/`;
				return [...remote.entries()].filter(([k, v]) => k.startsWith(prefix) && !k.slice(prefix.length).includes('/')).map(([k, v]) => ({
					name: k.slice(prefix.length), rev: v.rev, size: v.bytes.length
				}));
			},
			async get(name) {
				const row = remote.get(keyOf(area, name));
				return row ? {bytes: row.bytes.slice(), rev: row.rev, size: row.bytes.length} : null;
			},
			async put(name, bytes, {ifAbsent = false, ifMatch = null} = {}) {
				const k = keyOf(area, name), cur = remote.get(k);
				if (ifAbsent && cur) throw Object.assign(new Error('conflict'), {code: 'conflict'});
				if (ifMatch !== null && (!cur || cur.rev !== ifMatch)) throw Object.assign(new Error('conflict'), {code: 'conflict'});
				const saved = writeRemote(area, name, bytes);
				return {rev: saved.rev, size: saved.bytes.length};
			},
			async remove(name, {ifMatch = null} = {}) {
				const k = keyOf(area, name), cur = remote.get(k);
				if (!cur) return;
				if (ifMatch !== null && cur.rev !== ifMatch) throw Object.assign(new Error('conflict'), {code: 'conflict'});
				remote.delete(k);
			},
			substore(sub) { return webStore(mapArea(sub)); }
		};
	}

	return {destination, call, drain, remote, writeRemote, webStore};
}

async function syncCompanionSettled(session, backend, maxPasses = 5) {
	let last;
	for (let i = 0; i < maxPasses; i++) {
		last = await session.syncNow();
		backend.drain();
		if (last.state === 'synced') return last;
	}
	return last;
}

test('end-to-end Android companion <-> website plain-file .rapier-settings.json sync across all rules', async () => {
	const MON = 1759654800000, TUE = MON + 86400000, WED = TUE + 86400000;
	const laptopRig = owned('settings-laptop'), phoneRig = owned('settings-phone');
	const laptopPersonal = makeMemoryPersonal('e'.repeat(32), {now: MON});
	const phonePersonal = makeMemoryPersonal('f'.repeat(32), {now: MON});
	const backend = createSharedPlainBackend();

	try {
		await Promise.all([laptopPersonal.owner.ready, phonePersonal.owner.ready]);
		const laptopSession = createPlainSession({
			folder: laptopRig.folder,
			store: backend.webStore('notes'),
			provider: 'webdav',
			place: 'https://files.example/notes',
			device: 'laptop',
			personal: laptopPersonal.owner,
			now: () => laptopPersonal.time.now
		});
		const phoneCompanion = createPlainCompanionSession({
			folder: phoneRig.folder,
			call: backend.call,
			personal: phonePersonal.owner,
			now: () => phonePersonal.time.now
		});

		await laptopRig.folder.create('# Shared note\n', 'Shared.md');
		await laptopPersonal.owner.set('preference/accent', '#12A594');
		await laptopPersonal.owner.set('plugin/mermaid', true);
		await laptopPersonal.owner.set('preference/androidOfferShown', true);
		await laptopPersonal.owner.set('web/readerLayout', {columns: 2, label: 'café'});

		await laptopSession.connect();
		const r1 = await laptopSession.syncNow();
		assert.equal(r1.state, 'synced');
		assert.ok(backend.remote.has('notes/.rapier-settings.json'), 'website must publish .rapier-settings.json at top of synced folder');

		await phoneCompanion.connect(backend.destination);
		backend.drain();
		const r2 = await syncCompanionSettled(phoneCompanion, backend);
		assert.equal(r2.state, 'synced');
		assert.equal(phonePersonal.owner.values('preference/').accent, '#12A594');
		assert.equal(phonePersonal.owner.values('plugin/').mermaid, true, 'plug-in wish travels to Android');
		assert.equal(phonePersonal.owner.values('preference/').androidOfferShown, true, 'website-only preference kept on Android');
		assert.deepEqual(phonePersonal.owner.values('web/').readerLayout, {columns: 2, label: 'café'}, 'website-only namespace kept on Android');

		for (let i = 0; i < 5; i++) await phonePersonal.owner.set('drawing/nib', String(10 + i));
		await phonePersonal.owner.set('preference/focus', 'paragraph');
		await phonePersonal.owner.set('preference/typewriter', true);
		await phonePersonal.owner.set('android/waterPalettes', {version: 1, slots: [{name: 'ochre', pigments: [1, 4]}]});
		await phonePersonal.owner.set('preference/readOnly', true);
		await phonePersonal.owner.set('preference/fontSize', 'xl');
		await phonePersonal.owner.set('preference/theme', 'dark');

		laptopPersonal.time.now = TUE;
		await laptopPersonal.owner.set('preference/theme', 'light');
		assert.equal((await laptopSession.syncNow()).state, 'synced');

		phonePersonal.time.now = WED;
		assert.equal((await syncCompanionSettled(phoneCompanion, backend)).state, 'synced');
		assert.equal((await laptopSession.syncNow()).state, 'synced');

		assert.equal(phonePersonal.owner.values('preference/').theme, 'light', 'later Tuesday choice wins on Android despite higher writer and busy edits');
		assert.equal(laptopPersonal.owner.values('preference/').theme, 'light', 'Laptop keeps its Tuesday choice');
		assert.equal(laptopPersonal.owner.values('preference/').focus, 'paragraph', 'Android-only focus setting carried untouched to website');
		assert.equal(laptopPersonal.owner.values('preference/').typewriter, true, 'Android-only typewriter setting carried untouched to website');
		assert.deepEqual(laptopPersonal.owner.values('android/').waterPalettes, {version: 1, slots: [{name: 'ochre', pigments: [1, 4]}]});

		const wireText = td.decode(backend.remote.get('notes/.rapier-settings.json').bytes);
		assert.ok(!wireText.includes('readOnly') && !wireText.includes('fontSize'), 'Read only and text size must never travel');
		assert.ok(!wireText.includes('"ledger"'), 'local ledger must never enter .rapier-settings.json');

		const phoneKept = (await phonePersonal.owner.ledger()).find(row => row.key === 'preference/theme');
		assert.ok(phoneKept && phoneKept.value === 'dark' && phoneKept.by === 'f'.repeat(32) && phoneKept.over.by === 'e'.repeat(32), 'Android keeps replaced choice in local ledger');
		assert.ok(!(await laptopPersonal.owner.ledger()).some(row => row.key === 'preference/theme'), 'winning Laptop choice not recorded as replaced');

		await phonePersonal.owner.restore(phoneKept);
		assert.equal((await syncCompanionSettled(phoneCompanion, backend)).state, 'synced');
		assert.equal((await laptopSession.syncNow()).state, 'synced');
		assert.equal(laptopPersonal.owner.values('preference/').theme, 'dark', 'restored Android choice wins on Laptop');
		assert.ok(!(await phonePersonal.owner.ledger()).some(row => row.key === 'preference/theme'), 'restored choice leaves Android ledger');
		assert.ok((await laptopPersonal.owner.ledger()).some(row => row.key === 'preference/theme' && row.value === 'light'), 'Laptop keeps its replaced Tuesday choice in its own ledger');

		backend.writeRemote('notes', '.rapier-settings.json', '{"blobs":{},"records":{},"version":2}');
		await laptopRig.folder.create('# After newer settings\n', 'AfterNewer.md');
		const heldRun = await laptopSession.syncNow();
		assert.equal(heldRun.held.find(row => row.name === '.rapier-settings.json')?.why, 'newer');
		assert.ok(backend.remote.has('notes/AfterNewer.md'), 'notes continue syncing when .rapier-settings.json has a newer version');
	} finally {
		await laptopRig.folder.close();
		await phoneRig.folder.close();
	}
});

test('Kotlin SettingsSync, RapierSettingsSync and JVM unit tests match shared vectors and preserve Android on-screen words', async () => {
	const ktShared = fs.readFileSync(path.join(__dirname, '..', 'android', 'sync-contract', 'kotlin', 'app', 'rapier', 'sync', 'SettingsSync.kt'), 'utf8');
	const ktApp = fs.readFileSync(path.join(__dirname, '..', 'android', 'app', 'src', 'main', 'java', 'app', 'rapier', 'RapierSettingsSync.kt'), 'utf8');
	const ktSyncTest = fs.readFileSync(path.join(__dirname, '..', 'android-sync', 'src', 'test', 'java', 'app', 'rapier', 'sync', 'SettingsSyncTest.kt'), 'utf8');
	const ktAppTest = fs.readFileSync(path.join(__dirname, '..', 'android', 'app', 'src', 'test', 'java', 'app', 'rapier', 'AndroidSettingsSyncTest.kt'), 'utf8');

	assert.ok(ktShared.includes('const val FILE_NAME = ".rapier-settings.json"'));
	assert.ok(ktShared.includes('setOf("preference/readOnly", "preference/fontSize", "preference/lastMode")'));
	assert.ok(ktApp.includes('WATER_PALETTES_KEY = "android/waterPalettes"'));
	for (const pref of ['theme', 'accent', 'font', 'defaultDocumentFont', 'lineWidth', 'focus', 'typewriter', 'spellcheck', 'smartTypography', 'codeLineNumbers', 'showFrontmatter', 'soundEffects', 'voiceCommands', 'rememberSyncDevice', 'notesSort']) {
		assert.ok(ktApp.includes(`"${pref}"`), `RapierSettingsSync must map travelling preference ${pref}`);
	}
	assert.ok(ktSyncTest.includes('settings-sync-vectors.json'), 'android-sync test must read shared vector file');
	assert.ok(ktAppTest.includes('settings-sync-vectors.json'), 'android/app test must read shared vector file');
});

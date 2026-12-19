// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import vm from 'node:vm';
import {plainName} from '../notes/plain-store.mjs';
import {SYNC_SQLITE_WORKER_SOURCE} from '../workspace/sync-sqlite-source.mjs';
import {workspacePath} from '../workspace/files.mjs';
import {createCloudflarePlainStore} from '../notes/plain-cloudflare.mjs';
import {createWorkspacePlainStore} from '../notes/plain-workspace.mjs';
import {createGitHubPlainStore} from '../notes/plain-github.mjs';
import {createWebDAVPlainStore} from '../notes/plain-webdav.mjs';
import {createS3PlainStore} from '../notes/plain-s3.mjs';
import {createCompanionPlainStore} from '../notes/plain-companion.mjs';
import {createDrivePlainStore} from '../notes/plain-drive.mjs';
import {createDropboxPlainStore} from '../notes/plain-dropbox.mjs';
import {createOneDrivePlainStore} from '../notes/plain-onedrive.mjs';
import {createFolderPlainStore} from '../notes/plain-folder.mjs';
import {otherWorld, WEBDAV_FIXTURE, S3_FIXTURE} from './witnesses/_other-storage-fakes.mjs';
import {createPersonalOwner, decodePersonalSettings, personalDigest} from '../notes/personal.mjs';
import {createReplicaSession} from '../notes/sync-replica-session.mjs';
import {owned} from './witnesses/_notes-rig.mjs';

const SHA = '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08';

function loadWorkerClasses(sourceText) {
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
				},
			});
		}
	}
	if (!ReadableStream.prototype.__byobSettingsAssetPatched) {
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
					releaseLock: () => base.releaseLock(),
				};
			}
			return origGetReader.call(this, options);
		};
		ReadableStream.prototype.__byobSettingsAssetPatched = true;
	}
	const context = {
		console, URL, Headers, Request, Response, ReadableStream, WritableStream, TransformStream, FixedLengthStream,
		TextEncoder, TextDecoder, AbortController, AbortSignal, crypto, setTimeout, clearTimeout,
		Uint8Array, ArrayBuffer, Math, Date, Number, String, Boolean, Object, Array, Map, Set, RegExp, JSON, Error, Promise,
	};
	context.globalThis = context;
	vm.runInNewContext(transformed, context);
	return {Files: context.CloudflareSyncFiles, Shard: context.CloudflareSyncShard};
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
		},
	};
	return {
		sql,
		transactionSync(fn) {
			db.exec('SAVEPOINT sp');
			try { const res = fn(); db.exec('RELEASE sp'); return res; }
			catch (err) { db.exec('ROLLBACK TO sp'); db.exec('RELEASE sp'); throw err; }
		},
		async sync() {},
		close: () => db.close(),
	};
}

test('plainName admits .rapier-settings.json and .rapier-settings only at folder root', () => {
	assert.equal(plainName('.rapier-settings.json'), '.rapier-settings.json');
	assert.equal(plainName('.rapier-settings'), '.rapier-settings');
	assert.equal(plainName(SHA, {area: '.rapier-settings'}), SHA);
	assert.throws(() => plainName('.rapier-settings.json', {area: 'attachments'}), err => err?.code === 'authority');
	assert.throws(() => plainName('.rapier-settings.json', {area: '.rapier-settings'}), err => err?.code === 'authority');
	assert.throws(() => plainName('.rapier-settings', {area: '.rapier-settings'}), err => err?.code === 'authority');
	assert.throws(() => plainName('.secret.json'), err => err?.code === 'authority');
});

test('SQLite Sync Worker v5 admits binary .rapier-settings/<sha256> over 2 MiB and stays identical across web and Android', async () => {
	const workerPath = new URL('../workspace/sync-sqlite-worker.mjs', import.meta.url);
	const sqliteSource = readFileSync(workerPath, 'utf8');
	assert.equal(SYNC_SQLITE_WORKER_SOURCE, sqliteSource, 'sync-sqlite-source.mjs must match sync-sqlite-worker.mjs');

	const kotlin = readFileSync(new URL('../android-sync/src/main/java/app/rapier/sync/CloudflareSetup.kt', import.meta.url), 'utf8');
	const line = kotlin.split('\n').find(row => row.includes('val WORKER_SOURCE: String = '));
	assert.ok(line, 'CloudflareSetup.kt WORKER_SOURCE line must exist');
	assert.equal(JSON.parse(line.split(' = ').slice(1).join(' = ').replaceAll('\\$', '$')), sqliteSource,
		'CloudflareSetup.kt WORKER_SOURCE must match sync-sqlite-worker.mjs');

	const start = sqliteSource.indexOf('function pathParts(');
	const end = sqliteSource.indexOf('async function boundedBody(');
	assert.ok(start > 0 && end > start);
	const {filePath, listPrefix} = new Function(
		"const REMOVED_PREFIX = '.rapier/removed/';\n" +
		'const encode = new TextEncoder();\n' +
		'const fail = (code, status = 503) => Object.assign(new Error(code), {code, status});\n' +
		sqliteSource.slice(start, end) +
		'\nreturn {filePath, listPrefix};'
	)();

	assert.deepEqual(filePath('Rapier Notes/.rapier-settings.json'), {
		path: 'Rapier Notes/.rapier-settings.json',
		retained: false,
		hidden: false,
		text: true,
	});
	assert.deepEqual(filePath('Rapier Notes/.rapier-settings/' + SHA), {
		path: 'Rapier Notes/.rapier-settings/' + SHA,
		retained: false,
		hidden: false,
		text: false,
	});
	assert.deepEqual(filePath('.rapier/removed/2026-12-07/abcdef01/Rapier Notes/.rapier-settings/' + SHA), {
		path: '.rapier/removed/2026-12-07/abcdef01/Rapier Notes/.rapier-settings/' + SHA,
		retained: true,
		hidden: false,
		text: false,
	});
	assert.equal(listPrefix('Rapier Notes/.rapier-settings/'), 'Rapier Notes/.rapier-settings/');

	for (const bad of [
		'Rapier Notes/.secret.json',
		'Rapier Notes/.obsidian/workspace.json',
		'Rapier Notes/.rapier-settings/.rapier-settings.json',
		'Rapier Notes/.rapier-settings/not-a-sha256',
		'Rapier Notes/.rapier-settings/' + SHA.toUpperCase(),
		'Rapier Notes/.rapier-settings/sub/' + SHA,
	]) {
		assert.throws(() => filePath(bad), err => err?.code === 'invalid_path', 'must reject ' + bad);
	}
	assert.throws(() => listPrefix('Rapier Notes/.obsidian/'), err => err?.code === 'invalid_path');
	assert.throws(() => listPrefix('Rapier Notes/.rapier-settings/sub/'), err => err?.code === 'invalid_path');

	const {Files, Shard} = loadWorkerClasses(sqliteSource);
	const storage = makeSqliteStorage();
	const shardStorages = [];
	try {
		const shardObjects = new Map();
		const shards = {
			getByName: name => {
				if (!shardObjects.has(name)) {
					const own = makeSqliteStorage();
					shardStorages.push(own);
					shardObjects.set(name, new Shard({storage: own, waitUntil() {}}, {}));
				}
				const shard = shardObjects.get(name);
				return {
					put: async (...args) => shard.put(...args),
					drop: async (...args) => shard.drop(...args),
					get: async (...args) => {
						const body = shard.get(...args);
						return body instanceof Uint8Array ? body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) : body;
					},
				};
			},
		};
		const worker = new Files({storage, waitUntil() {}}, {RAPIER_SYNC_WORKER_VERSION: '5', SHARDS: shards});
		const health = await (await worker.fetch(new Request('https://sync.test/health'))).json();
		const wsId = health.workspaceId;

		const largeAsset = new Uint8Array(2 * 1024 * 1024 + 8192);
		largeAsset.fill(0x41);
		const putAsset = await worker.fetch(new Request(`https://sync.test/workspace/files?path=${encodeURIComponent('Rapier Notes/.rapier-settings/' + SHA)}`, {
			method: 'PUT',
			headers: {'X-Rapier-Workspace': wsId, 'If-None-Match': '*', 'Content-Type': 'application/octet-stream'},
			body: largeAsset,
		}));
		assert.equal(putAsset.status, 200, 'binary .rapier-settings/<sha256> over 2 MiB must succeed');
		const gotAsset = await worker.fetch(new Request(`https://sync.test/workspace/files?path=${encodeURIComponent('Rapier Notes/.rapier-settings/' + SHA)}`, {
			headers: {'X-Rapier-Workspace': wsId},
		}));
		assert.equal(gotAsset.status, 200);
		assert.equal((await gotAsset.arrayBuffer()).byteLength, largeAsset.byteLength);

		const listRes = await worker.fetch(new Request(`https://sync.test/workspace/files?prefix=${encodeURIComponent('Rapier Notes/.rapier-settings/')}`, {
			headers: {'X-Rapier-Workspace': wsId},
		}));
		assert.equal(listRes.status, 200);
		const listed = await listRes.json();
		assert.equal(listed.files.some(f => f.path === 'Rapier Notes/.rapier-settings/' + SHA), true);
	} finally {
		storage.close();
		for (const own of shardStorages) own.close();
	}
});

test('Cloudflare Workspace files.mjs admits notes/.rapier-settings.json and notes/.rapier-settings/<sha256>', () => {
	assert.equal(workspacePath('notes/.rapier-settings.json'), 'notes/.rapier-settings.json');
	assert.equal(workspacePath('notes/.rapier-settings/' + SHA), 'notes/.rapier-settings/' + SHA);
	assert.throws(() => workspacePath('notes/.secret.json'));
	assert.throws(() => workspacePath('notes/.rapier-settings/not-a-sha'));
	assert.throws(() => workspacePath('documents/.rapier-settings.json'));
});

test('all JS plain-store drivers open area(".rapier-settings") and round-trip .rapier-settings.json + asset blobs on WebDAV & S3', async () => {
	const world = otherWorld();
	const noopFetch = async () => new Response('{}', {status: 200});
	const bearer = provider => ({provider, tokenType: 'Bearer', accessToken: 'tok'});

	assert.ok(createCloudflarePlainStore({
		fetch: noopFetch, token: 'tok', accountId: 'a'.repeat(32), scriptName: 'rapier-sync',
		workspaceId: '00000000-0000-4000-8000-000000000001', endpoint: 'https://rapier-sync.example.workers.dev', folder: 'Rapier Notes',
	}).area('.rapier-settings'));
	assert.ok(createWorkspacePlainStore({fetch: noopFetch, token: 'tok', endpoint: 'https://workspace.example.workers.dev'}).area('.rapier-settings'));
	assert.ok(createGitHubPlainStore({fetch: noopFetch, token: bearer('github'), repository: 'person/notes', branch: 'main', folder: 'Rapier Notes'}).area('.rapier-settings'));
	assert.ok(createCompanionPlainStore({call: async () => ({files: []}), destination: 'b'.repeat(32), marker: 'c'.repeat(32), service: 'webdav'}).area('.rapier-settings'));
	assert.ok(createDrivePlainStore({fetch: noopFetch, token: bearer('drive'), folder: 'Rapier Notes'}).area('.rapier-settings'));
	assert.ok(createDropboxPlainStore({fetch: noopFetch, token: bearer('dropbox'), folder: '/Rapier Notes'}).area('.rapier-settings'));
	assert.ok(createOneDrivePlainStore({fetch: noopFetch, token: bearer('onedrive'), folder: 'Rapier Notes'}).area('.rapier-settings'));
	assert.ok(createFolderPlainStore({handle: {kind: 'directory', getFileHandle: async () => {}, getDirectoryHandle: async () => {}, values: async function* () {}}}).area('.rapier-settings'));

	const dav = createWebDAVPlainStore({
		fetch: world.fetch, ...WEBDAV_FIXTURE, endpoint: WEBDAV_FIXTURE.endpoint + 'SettingsAssetSeam/', authorizeEndpoint: async () => true,
	});
	await dav.destinationIdentity({create: true});
	await dav.connect();
	const settingsBytes = new TextEncoder().encode('{"blobs":{},"records":{},"version":1}');
	const assetBytes = new TextEncoder().encode('{"id":"own/b1","payload":"test"}');
	assert.ok((await dav.area('.rapier-settings').put(SHA, assetBytes, {ifAbsent: true})).rev);
	assert.ok((await dav.put('.rapier-settings.json', settingsBytes, {ifAbsent: true})).rev);
	assert.deepEqual((await dav.get('.rapier-settings.json')).bytes, settingsBytes);
	assert.deepEqual((await dav.area('.rapier-settings').get(SHA)).bytes, assetBytes);
	await dav.beginPoll();
	try {
		assert.equal((await dav.list()).some(r => r.name === '.rapier-settings.json'), true);
		assert.equal((await dav.area('.rapier-settings').list()).some(r => r.name === SHA), true);
	} finally { dav.endPoll(); }

	const s3 = createS3PlainStore({fetch: world.fetch, ...S3_FIXTURE, addressingStyle: 'path', folder: 'SettingsAssetS3'});
	await s3.destinationIdentity({create: true});
	await s3.connect();
	await s3.area('.rapier-settings').put(SHA, assetBytes, {ifAbsent: true});
	await s3.put('.rapier-settings.json', settingsBytes, {ifAbsent: true});
	await s3.beginPoll();
	try {
		assert.equal((await s3.list()).some(r => r.name === '.rapier-settings.json'), true);
		assert.equal((await s3.area('.rapier-settings').list()).some(r => r.name === SHA), true);
	} finally { s3.endPoll(); }
});

test('Android Kotlin plain-store seams admit .rapier-settings area', () => {
	const protocolKt = readFileSync(new URL('../android/sync-contract/kotlin/app/rapier/sync/SyncProtocol.kt', import.meta.url), 'utf8');
	assert.ok(protocolKt.includes('".rapier-settings"'), 'SyncProtocol.AREAS must include .rapier-settings');
	const cfKt = readFileSync(new URL('../android-sync/src/main/java/app/rapier/sync/CloudflareSetup.kt', import.meta.url), 'utf8');
	assert.ok(cfKt.includes('".rapier-settings" -> "${rootPrefix}.rapier-settings/"'), 'CloudflarePlainStore must map .rapier-settings');
	const accessKt = readFileSync(new URL('../android-sync/src/main/java/app/rapier/sync/AccessPlainStore.kt', import.meta.url), 'utf8');
	assert.ok(accessKt.includes('".rapier-settings" -> "notes/.rapier-settings/"'), 'AccessPlainStore must map .rapier-settings');
	const ghKt = readFileSync(new URL('../android-sync/src/main/java/app/rapier/sync/GitHubPlainStore.kt', import.meta.url), 'utf8');
	assert.ok(ghKt.includes('".rapier-settings"'), 'GitHubPlainStore must admit .rapier-settings');
	const storesKt = readFileSync(new URL('../android-sync/src/main/java/app/rapier/sync/PlainStores.kt', import.meta.url), 'utf8');
	assert.ok(storesKt.includes('".rapier-settings"'), 'PlainStores must admit .rapier-settings');
	const outboxKt = readFileSync(new URL('../android-sync/src/main/java/app/rapier/sync/PlainOutbox.kt', import.meta.url), 'utf8');
	assert.ok(outboxKt.includes('".rapier-settings"'), 'PlainOutbox must admit .rapier-settings dependency area');
});

function makeMemoryPersonal(writerHex, now = () => 1_765_000_000_000) {
	let held = {writer: writerHex, records: {}, blobs: {}, ledger: []};
	const applied = [];
	const owner = createPersonalOwner({
		storage: {
			async read() { return structuredClone(held); },
			async update(fn) { held = structuredClone(fn(structuredClone(held))); return structuredClone(held); },
		},
		apply: state => { applied.push(structuredClone(state)); },
		now,
	});
	return {owner, applied, state: () => structuredClone(held)};
}

function makeWorkerHost() {
	const sqliteSource = readFileSync(new URL('../workspace/sync-sqlite-worker.mjs', import.meta.url), 'utf8');
	const {Files, Shard} = loadWorkerClasses(sqliteSource);
	const storage = makeSqliteStorage();
	const shardStorages = [];
	const shardObjects = new Map();
	const shards = {
		getByName: name => {
			if (!shardObjects.has(name)) {
				const own = makeSqliteStorage();
				shardStorages.push(own);
				shardObjects.set(name, new Shard({storage: own, waitUntil() {}}, {}));
			}
			const shard = shardObjects.get(name);
			return {
				put: async (...args) => shard.put(...args),
				drop: async (...args) => shard.drop(...args),
				get: async (...args) => {
					const body = shard.get(...args);
					return body instanceof Uint8Array ? body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) : body;
				},
			};
		},
	};
	const worker = new Files({storage, waitUntil() {}}, {RAPIER_SYNC_WORKER_VERSION: '5', SHARDS: shards});
	const endpoint = 'https://rapier-sync.example.workers.dev';
	const fetch = async (input, init) => {
		const req = input instanceof Request ? input : new Request(input, init);
		return worker.fetch(req);
	};
	return {
		endpoint,
		fetch,
		async workspaceId() {
			const res = await worker.fetch(new Request(endpoint + '/health'));
			return (await res.json()).workspaceId;
		},
		close() {
			storage.close();
			for (const own of shardStorages) own.close();
		},
	};
}

async function makeDeviceSession({host, workspaceId, folderName, writerHex, deviceId, clock, inlineCap}) {
	const rig = owned('settings-asset-' + deviceId + '-' + Math.random().toString(16).slice(2, 8));
	const personal = makeMemoryPersonal(writerHex, clock);
	await personal.owner.ready;
	const store = createCloudflarePlainStore({
		fetch: host.fetch,
		token: 'rpk_' + 'a'.repeat(43),
		accountId: 'a'.repeat(32),
		scriptName: 'rapier-sync',
		workspaceId,
		endpoint: host.endpoint,
		folder: folderName,
	});
	const identity = await store.destinationIdentity({create: true});
	const record = {
		provider: 'cloudflare',
		place: identity.storePlace,
		destination: identity.marker,
		device: deviceId,
		binding: {accountId: 'a'.repeat(32), scriptName: 'rapier-sync', workspaceId, endpoint: host.endpoint, folder: folderName},
	};
	const session = createReplicaSession({
		folder: rig.folder,
		store,
		record,
		personal: personal.owner,
		now: clock,
		...(inlineCap !== undefined ? {settingsInlineCap: inlineCap} : {}),
	});
	await session.connect();
	return {folder: rig.folder, store, personal, session, close: () => rig.folder.close()};
}

test('small settings assets stay inline in .rapier-settings.json while >2 MiB font offloads to .rapier-settings/<sha256> on Worker v5', async () => {
	const host = makeWorkerHost();
	const wsId = await host.workspaceId();
	let now = 1_765_000_000_000;
	const clock = () => ++now;
	let devA, devB;
	try {
		devA = await makeDeviceSession({host, workspaceId: wsId, folderName: 'Rapier Notes', writerHex: 'a'.repeat(32), deviceId: 'dev-a', clock});
		devB = await makeDeviceSession({host, workspaceId: wsId, folderName: 'Rapier Notes', writerHex: 'b'.repeat(32), deviceId: 'dev-b', clock});

		const smallBrush = {id: 'own/small', name: 'Small Brush', tip: 'round', size: 12};
		await devA.personal.owner.putAsset('brush/own/small', smallBrush);
		await devA.personal.owner.set('preference/theme', 'dark');
		const r1 = await devA.session.syncNow();
		assert.equal(r1.state, 'synced', JSON.stringify(r1));
		const smallManifest = await devA.store.get('.rapier-settings.json');
		assert.ok(smallManifest?.bytes);
		const decodedSmall = await decodePersonalSettings(smallManifest.bytes);
		assert.equal(Object.keys(decodedSmall.blobs).length, 1);
		assert.deepEqual(await devA.store.area('.rapier-settings').list(), [], 'small shelf must not write .rapier-settings/<sha> files');

		const bigPayload = 'A'.repeat(2 * 1024 * 1024 + 16384);
		const bigFont = {id: 'f' + '1'.repeat(24), family: 'BigCustomFont', format: 'woff2', data: bigPayload};
		await devA.personal.owner.putAsset('font/' + bigFont.id, bigFont);
		const bigSnap = await devA.personal.owner.snapshot();
		const bigSha = bigSnap.records['font/' + bigFont.id].value.content;
		const r2 = await devA.session.syncNow();
		assert.equal(r2.state, 'synced', JSON.stringify(r2));

		const manifest2 = await devA.store.get('.rapier-settings.json');
		assert.ok(manifest2?.bytes && manifest2.bytes.byteLength < 2 * 1024 * 1024, 'offloaded .rapier-settings.json must fit under 2 MiB');
		const manifestJson = JSON.parse(new TextDecoder().decode(manifest2.bytes));
		assert.equal(Object.hasOwn(manifestJson.blobs, bigSha), false, 'large font must not be duplicated inline');
		assert.equal(Object.keys(manifestJson.blobs).length, 1, 'small brush must stay inline');
		const assetList = await devA.store.area('.rapier-settings').list();
		assert.deepEqual(assetList.map(r => r.name), [bigSha]);
		const remoteAsset = await devA.store.area('.rapier-settings').get(bigSha);
		assert.equal(await personalDigest(remoteAsset.bytes), bigSha);

		const rB = await devB.session.syncNow();
		assert.equal(rB.state, 'synced', JSON.stringify(rB));
		assert.deepEqual(devB.personal.owner.values('brush/own/').small, smallBrush);
		assert.equal(devB.personal.owner.values('font/')[bigFont.id]?.data?.length, bigPayload.length);
		assert.equal(devB.personal.owner.values('preference/').theme, 'dark');

		await devA.personal.owner.removeAsset('font/' + bigFont.id);
		const r3 = await devA.session.syncNow();
		assert.equal(r3.state, 'synced', JSON.stringify(r3));
		await devA.store.beginPoll();
		try {
			assert.deepEqual(await devA.store.area('.rapier-settings').list(), [], 'unreferenced offloaded asset must be removed');
		} finally { devA.store.endPoll(); }
		const rB2 = await devB.session.syncNow();
		assert.equal(rB2.state, 'synced', JSON.stringify(rB2));
		assert.equal(devB.personal.owner.values('font/')[bigFont.id], undefined);
	} finally {
		await devA?.close();
		await devB?.close();
		host.close();
	}
});

test('two devices merging inline assets that together exceed inlineCap offload cleanly and refuse missing/tampered asset objects', async () => {
	const host = makeWorkerHost();
	const wsId = await host.workspaceId();
	let now = 1_765_000_100_000;
	const clock = () => ++now;
	let devA, devB, devC;
	try {
		devA = await makeDeviceSession({host, workspaceId: wsId, folderName: 'Combine Notes', writerHex: '1'.repeat(32), deviceId: 'dev-1', clock, inlineCap: 2048});
		devB = await makeDeviceSession({host, workspaceId: wsId, folderName: 'Combine Notes', writerHex: '2'.repeat(32), deviceId: 'dev-2', clock, inlineCap: 2048});
		devC = await makeDeviceSession({host, workspaceId: wsId, folderName: 'Combine Notes', writerHex: '3'.repeat(32), deviceId: 'dev-3', clock, inlineCap: 2048});

		const fontA = {id: 'f' + 'a'.repeat(24), family: 'FontA', data: 'x'.repeat(1300)};
		const brushB = {id: 'own/brushB', name: 'BrushB', data: 'y'.repeat(1200)};
		await devA.personal.owner.putAsset('font/' + fontA.id, fontA);
		assert.equal((await devA.session.syncNow()).state, 'synced');
		assert.deepEqual(await devA.store.area('.rapier-settings').list(), [], 'single 1300-byte asset stays inline under 2048 cap');

		await devB.personal.owner.putAsset('brush/own/brushB', brushB);
		assert.equal((await devB.session.syncNow()).state, 'synced');
		const combinedManifest = await devB.store.get('.rapier-settings.json');
		assert.ok(combinedManifest.bytes.byteLength <= 2048, 'merged .rapier-settings.json must stay within inlineCap');
		await devB.store.beginPoll();
		let offloaded;
		try { offloaded = await devB.store.area('.rapier-settings').list(); } finally { devB.store.endPoll(); }
		assert.equal(offloaded.length, 1, 'largest asset must offload when combined shelf exceeds inlineCap');

		assert.equal((await devA.session.syncNow()).state, 'synced');
		assert.deepEqual(devA.personal.owner.values('font/')[fontA.id], fontA);
		assert.deepEqual(devA.personal.owner.values('brush/own/').brushB, brushB);
		assert.deepEqual(devB.personal.owner.values('font/')[fontA.id], fontA);
		assert.deepEqual(devB.personal.owner.values('brush/own/').brushB, brushB);

		const target = offloaded[0];
		await devB.store.area('.rapier-settings').put(target.name, new TextEncoder().encode('{"tampered":true}'), {ifRev: target.rev});
		const rC = await devC.session.syncNow();
		assert.notEqual(rC.state, 'synced', 'tampered settings asset must not pass sync');
		assert.equal(devC.personal.owner.values('font/')[fontA.id], undefined, 'tampered shelf must not commit');
	} finally {
		await devA?.close();
		await devB?.close();
		await devC?.close();
		host.close();
	}
});


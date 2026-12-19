// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import {SYNC_SQLITE_WORKER_SOURCE} from '../workspace/sync-sqlite-source.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = rel => readFileSync(resolve(repoRoot, rel), 'utf8');

test('Whole Cloudflare flagship design ships in 1.3.0: 5 GB sharded Worker SQLite, optional 10 GB R2, guard on by default, notice before R2, and identical web/Android Worker source', async () => {
	const workerSrc = read('workspace/sync-sqlite-worker.mjs');
	assert.equal(SYNC_SQLITE_WORKER_SOURCE, workerSrc, 'web SYNC_SQLITE_WORKER_SOURCE matches canonical sync-sqlite-worker.mjs');

	assert.ok(/const ACCOUNT_BYTES = 5_000_000_000\b/.test(workerSrc), 'free Worker storage uses full 5 GB account allowance');
	assert.ok(/const SHARDS = 32\b/.test(workerSrc), '32 Durable Object shards unlock the 5 GB account storage');
	assert.ok(/const R2_FREE = Object\.freeze\(\{bytes: 10_000_000_000, classA: 1_000_000, classB: 10_000_000\}\)/.test(workerSrc), 'optional R2 free tier is 10 GB');
	assert.ok(/const R2_GUARD = Object\.freeze\(\{bytes: 9_500_000_000, classA: 900_000, classB: 9_000_000\}\)/.test(workerSrc), 'R2 guard stops inside 10 GB free tier');
	assert.ok(/ADD COLUMN guard_on INTEGER NOT NULL DEFAULT 1/.test(workerSrc), 'storage guard is on by default');

	const cfSetupKt = read('android-sync/src/main/java/app/rapier/sync/CloudflareSetup.kt');
	assert.ok(cfSetupKt.includes('const val WORKER_VERSION = "5"'), 'Android deploys sharded v5 Worker');
	assert.ok(cfSetupKt.includes('const ACCOUNT_BYTES = 5_000_000_000') && cfSetupKt.includes('const R2_FREE = Object.freeze({bytes: 10_000_000_000'), 'Android embeds flagship 5 GB + 10 GB R2 Worker');

	const syncUi = read('notes/sync-ui.js');
	const screenKt = read('android-sync/src/main/java/app/rapier/sync/PlainSetupScreen.kt');
	assert.ok(syncUi.includes('of 5 GB free Cloudflare storage.') && syncUi.includes('of 10 GB free R2 storage.') && syncUi.includes('more storage with r2'));
	assert.ok(screenKt.includes('of 5 GB free Cloudflare storage.') && screenKt.includes('of 10 GB free R2 storage.') && screenKt.includes('More storage with R2'));

	const transformed = workerSrc
		.replace("import {DurableObject} from 'cloudflare:workers';", 'class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }')
		.replace(/^export class /gm, 'class ')
		.replace(/export default \{[\s\S]*\};\s*$/, 'globalThis.CloudflareSyncFiles = CloudflareSyncFiles;');
	const ctx = vm.createContext({crypto, TextEncoder, TextDecoder, URL, URLSearchParams, Headers, Request, Response, AbortController, setTimeout, clearTimeout, btoa, atob});
	vm.runInContext(transformed, ctx);

	const makeSqlStorage = () => {
		const db = new DatabaseSync(':memory:');
		return {
			db,
			transactionSync: fn => fn(),
			sync: async () => {},
			sql: {
				databaseSize: 4096,
				exec(query, ...params) {
					if (!params.length && query.includes(';') && query.trim().indexOf(';') < query.trim().length - 1) {
						db.exec(query);
						return {toArray: () => [], one: () => ({})};
					}
					const stmt = db.prepare(query);
					if (/^\s*(?:SELECT|PRAGMA)/i.test(query)) {
						const rows = stmt.all(...params);
						return {toArray: () => rows, one: () => rows[0]};
					}
					stmt.run(...params);
					return {toArray: () => [], one: () => ({})};
				},
			},
		};
	};

	const st1 = makeSqlStorage();
	const st2 = makeSqlStorage();
	try {
		const filesNoR2 = new ctx.CloudflareSyncFiles({storage: st1, waitUntil() {}}, {RAPIER_SYNC_WORKER_VERSION: '5', SHARDS: {getByName: () => ({})}});
		const statusNoR2 = filesNoR2.storageStatus();
		assert.equal(statusNoR2.r2Enabled, false, 'R2 is optional before R2 step is enabled');
		assert.equal(statusNoR2.r2GuardOn, true, 'storage guard defaults to on');
		assert.equal(statusNoR2.r2FreeBytes, 10_000_000_000);
		assert.equal(statusNoR2.r2GuardBytes, 9_500_000_000);

		const filesWithR2 = new ctx.CloudflareSyncFiles({storage: st2, waitUntil() {}}, {RAPIER_SYNC_WORKER_VERSION: '5', R2: {}, SHARDS: {getByName: () => ({})}});
		const statusWithR2 = filesWithR2.storageStatus();
		assert.equal(statusWithR2.r2Enabled, true);
		assert.equal(statusWithR2.r2GuardOn, true);
	} finally {
		st1.db.close();
		st2.db.close();
	}
});

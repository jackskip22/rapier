// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import {DatabaseSync} from 'node:sqlite';
import {SYNC_SQLITE_WORKER_SOURCE} from '../workspace/sync-sqlite-source.mjs';
import {RAPIER_SYNC_WORKER_VERSION as SERVER_VER} from '../cloudflare-setup-server.mjs';
import {RAPIER_SYNC_WORKER_VERSION as CLIENT_VER} from '../notes/cloudflare-setup.mjs';
import {syncAvailability} from '../notes/sync-config.mjs';
import {
	toBase64Url,
	sha256Hex,
	makePathwayTwoLinks,
	parseSignatureLinkFragment,
	encryptPathwayTwoDocument,
	decryptPathwayTwoDocument,
	encryptPathwayTwoSignedCopy,
	decryptPathwayTwoSignedCopy,
} from '../signature/links.mjs';
import {buildSignedMarkdownPdf, writeSignedPdf, readPdfInfoFields} from '../signature/pdf-writer.mjs';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const encoder = new TextEncoder();

export async function createLocalSyncWorkerHarness({accountId = 'a'.repeat(32), emailBinding = null, signaturePage = 'https://rapier.website/signature', allowedOrigin = 'https://rapier.website'} = {}) {
	const source = await readFile(join(repoRoot, 'workspace/sync-sqlite-worker.mjs'), 'utf8');
	const transformed = source
		.replace("import {DurableObject} from 'cloudflare:workers';", 'class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }')
		.replace(/export class /g, 'class ')
		.replace('export default {', 'globalThis.__syncWorkerDefault = {') +
		'\nglobalThis.__CloudflareSyncFiles = CloudflareSyncFiles; globalThis.__CloudflareSyncShard = CloudflareSyncShard;\n';

	const pending = [];
	function makeSqlStorage() {
		const db = new DatabaseSync(':memory:');
		const sql = {
			get databaseSize() {
				const pc = db.prepare('PRAGMA page_count').get().page_count || 0;
				const ps = db.prepare('PRAGMA page_size').get().page_size || 4096;
				return Number(pc) * Number(ps);
			},
			exec(query, ...params) {
				if (!params.length && query.includes(';') && query.trim().indexOf(';') < query.trim().length - 1) {
					db.exec(query);
					return {toArray: () => [], one: () => ({})};
				}
				const stmt = db.prepare(query);
				const normParams = params.map(p => p instanceof Uint8Array ? Buffer.from(p) : p);
				if (/^\s*(?:SELECT|PRAGMA)\b/i.test(query)) {
					const rows = stmt.all(...normParams).map(r => {
						const copy = {...r};
						for (const [k, v] of Object.entries(copy)) {
							if (v instanceof Uint8Array || Buffer.isBuffer(v)) {
								copy[k] = v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength);
							}
						}
						return copy;
					});
					return {
						toArray: () => rows,
						one: () => {
							if (!rows.length) throw new Error('Expected one row');
							return rows[0];
						},
					};
				}
				stmt.run(...normParams);
				return {toArray: () => [], one: () => ({})};
			},
		};
		return {
			db,
			sql,
			transactionSync(fn) {
				db.exec('SAVEPOINT do_tx');
				try {
					const out = fn();
					db.exec('RELEASE SAVEPOINT do_tx');
					return out;
				} catch (err) {
					db.exec('ROLLBACK TO SAVEPOINT do_tx');
					db.exec('RELEASE SAVEPOINT do_tx');
					throw err;
				}
			},
			async sync() {},
		};
	}

	const ctxObj = vm.createContext({
		console, Object, Array, Map, Set, Promise, String, Number, Boolean, Math, Date, JSON, RegExp, Error, TypeError, RangeError,
		Uint8Array, ArrayBuffer, DataView, TextEncoder, TextDecoder, URL, URLSearchParams, Headers, Request, Response, ReadableStream,
		AbortController, crypto, atob, btoa, setTimeout, clearTimeout,
		fetch: async url => {
			const u = new URL(String(url));
			if (u.pathname.endsWith('/settings')) {
				const bindings = [
					{type: 'durable_object_namespace', name: 'FILES', class_name: 'CloudflareSyncFiles'},
					{type: 'durable_object_namespace', name: 'SHARDS', class_name: 'CloudflareSyncShard'},
					{type: 'plain_text', name: 'RAPIER_ACCOUNT_ID', text: accountId},
					{type: 'plain_text', name: 'RAPIER_SYNC_WORKER_VERSION', text: '5'},
				];
				if (emailBinding) bindings.push({type: 'send_email', name: 'EMAIL'});
				return Response.json({success: true, result: {bindings}});
			}
			if (u.pathname.endsWith('/subdomain')) {
				return Response.json({success: true, result: {enabled: true}});
			}
			return Response.json({success: false}, {status: 404});
		},
	});
	ctxObj.globalThis = ctxObj;
	vm.runInContext(transformed, ctxObj, {filename: 'sync-sqlite-worker.mjs'});

	const shardInstances = new Map();
	let filesInstance = null;
	const env = {
		RAPIER_ACCOUNT_ID: accountId,
		RAPIER_SYNC_WORKER_VERSION: '5',
		RAPIER_SIGNATURE_PAGE: signaturePage,
		RAPIER_ALLOWED_ORIGIN: allowedOrigin,
		...(emailBinding ? {EMAIL: emailBinding} : {}),
		SHARDS: {
			getByName(name) {
				if (!shardInstances.has(name)) {
					const storage = makeSqlStorage();
					shardInstances.set(name, {
						storage,
						obj: new ctxObj.__CloudflareSyncShard({storage, waitUntil: p => pending.push(Promise.resolve(p))}, null),
					});
				}
				return shardInstances.get(name).obj;
			},
		},
		FILES: {
			idFromName: name => ({toString: () => 'id:' + name}),
			getByName() {
				if (!filesInstance) {
					const storage = makeSqlStorage();
					filesInstance = {
						storage,
						obj: new ctxObj.__CloudflareSyncFiles({storage, waitUntil: p => pending.push(Promise.resolve(p))}, env),
					};
				}
				return filesInstance.obj;
			},
		},
	};
	return {
		env,
		worker: ctxObj.__syncWorkerDefault,
		get filesDb() { return filesInstance?.storage.db; },
		get totalShardChunks() {
			let n = 0;
			for (const s of shardInstances.values()) {
				n += Number(s.storage.db.prepare('SELECT COUNT(*) AS n FROM chunks').get().n || 0);
			}
			return n;
		},
		async drain() { while (pending.length) await Promise.all(pending.splice(0)); },
		async dispatch(url, init = {}) {
			const res = await ctxObj.__syncWorkerDefault.fetch(new Request(url, init), env);
			await this.drain();
			return res;
		},
	};
}

test('3-way Worker v5 source parity holds across sync-sqlite-worker.mjs, sync-sqlite-source.mjs, and CloudflareSetup.kt, and syncAvailability admits /signature', async () => {
	assert.equal(SERVER_VER, '5');
	assert.equal(CLIENT_VER, '5');
	const workerSource = await readFile(join(repoRoot, 'workspace/sync-sqlite-worker.mjs'), 'utf8');
	assert.equal(SYNC_SQLITE_WORKER_SOURCE, workerSource);
	const kt = await readFile(join(repoRoot, 'android-sync/src/main/java/app/rapier/sync/CloudflareSetup.kt'), 'utf8');
	const line = kt.split('\n').find(row => row.includes('val WORKER_SOURCE: String = '));
	assert.ok(line);
	const parsedKt = JSON.parse(line.split(' = ').slice(1).join(' = ').replaceAll('\\$', '$'));
	assert.equal(parsedKt, workerSource);

	const readyCfg = {
		clientId: 'cf-client-123',
		redirectUri: 'https://rapier.website/notes',
		scopes: ['workers-scripts.write'],
		browserRoundTripVerified: true,
	};
	assert.equal(syncAvailability({url: 'https://rapier.website/signature'}, readyCfg).ready, true);
});

test('Pathway Two full round trip on person Sync Worker: device-key auth, sharded encrypted storage, /s/<id> redirect, write-once client signing, Email Service, and delete', async () => {
	const sentEmails = [];
	const harness = await createLocalSyncWorkerHarness({
		emailBinding: {
			async send(msg) { sentEmails.push(msg); },
		},
	});
	const workerOrigin = 'https://rapier-sync.alice.workers.dev';

	const healthRes = await harness.dispatch(`${workerOrigin}/health`, {
		headers: {Origin: 'https://rapier.website', Authorization: 'Bearer cf-oauth-token'},
	});
	assert.equal(healthRes.status, 200);
	const {workspaceId} = await healthRes.json();

	const mintRes = await harness.dispatch(`${workerOrigin}/workspace/devices`, {
		method: 'POST',
		headers: {
			Origin: 'https://rapier.website',
			Authorization: 'Bearer cf-oauth-token',
			'X-Rapier-Workspace': workspaceId,
			'Content-Type': 'application/json',
		},
		body: JSON.stringify({name: 'Android browser'}),
	});
	assert.equal(mintRes.status, 200);
	const {deviceKey} = await mintRes.json();
	assert.match(deviceKey, /^rpk_/);

	const emailCheck = await harness.dispatch(`${workerOrigin}/signature/s/email-status`, {
		headers: {Origin: 'https://rapier.website', Authorization: `Bearer ${deviceKey}`},
	});
	assert.equal(emailCheck.status, 200);
	assert.deepEqual(await emailCheck.json(), {emailBound: true, step: ''});

	const links = await makePathwayTwoLinks({workerOrigin, filename: 'contract.pdf'});
	const unsignedPdf = await buildSignedMarkdownPdf({
		markdown: '# Consulting Contract\n\nAgreed fee: $2,400.\n\n```rapier-signature id=sig-1 label="Client"\n```',
		boxes: [],
		signedAt: '',
		documentSha256: '',
	});
	const docSha = await sha256Hex(unsignedPdf);
	const encDoc = await encryptPathwayTwoDocument({
		key: links.key,
		id: links.id,
		kind: 'pdf',
		filename: 'contract.pdf',
		pdfBytes: unsignedPdf,
		boxes: [{id: 'sig-1', label: 'Client', pageIndex: 0, x: 54, y: 220, width: 260, height: 52}],
		documentSha256: docSha,
	});
	const metaHeader = toBase64Url(encoder.encode(JSON.stringify({
		senderHash: links.senderHash,
		ttlSeconds: 604800,
		notifyEmail: 'alice@alice-studio.com',
		emailFrom: 'rapier@alice-studio.com',
	})));
	const putDocRes = await harness.dispatch(`${workerOrigin}/signature/s/${links.id}`, {
		method: 'PUT',
		headers: {
			Origin: 'https://rapier.website',
			Authorization: `Bearer ${deviceKey}`,
			'Content-Type': 'application/octet-stream',
			'X-Rapier-Meta': metaHeader,
		},
		body: encDoc,
	});
	assert.equal(putDocRes.status, 201);
	const putDocJson = await putDocRes.json();
	assert.equal(putDocJson.emailBound, true);
	assert.equal(putDocJson.emailStep, '');
	assert.ok(harness.totalShardChunks >= 1, 'encrypted document stored in SQLite shards');

	const navUrl = new URL(links.clientLink);
	const navRes = await harness.dispatch(navUrl.origin + navUrl.pathname, {
		headers: {'Sec-Fetch-Mode': 'navigate'},
	});
	assert.equal(navRes.status, 302);
	assert.equal(navRes.headers.get('location'), 'https://rapier.website/signature');

	const blockedNav = await harness.dispatch(`${workerOrigin}/workspace/files`, {
		headers: {'Sec-Fetch-Mode': 'navigate'},
	});
	assert.equal(blockedNav.status, 403);

	const clientFrag = await parseSignatureLinkFragment(links.clientFragment);
	const fetchEncRes = await harness.dispatch(`${workerOrigin}/signature/s/${clientFrag.id}`, {
		headers: {Origin: 'https://rapier.website'},
	});
	assert.equal(fetchEncRes.status, 200);
	const fetchedEncBytes = new Uint8Array(await fetchEncRes.arrayBuffer());
	const decryptedDoc = await decryptPathwayTwoDocument({
		key: clientFrag.key,
		id: clientFrag.id,
		encryptedBytes: fetchedEncBytes,
	});
	assert.equal(decryptedDoc.filename, 'contract.pdf');
	assert.equal(decryptedDoc.documentSha256, docSha);

	const signedAt = '2026-12-08T16:20:00.000Z';
	const strokes = [[[15, 42], [48, 16], [86, 44], [128, 30]]];
	const clientSignedPdf = await writeSignedPdf(decryptedDoc.pdfBytes, [{
		pageIndex: 0, x: 54, y: 220, width: 260, height: 52, svgWidth: 320, svgHeight: 110, strokes,
	}], {signedAt, documentSha256: docSha});
	const encSignedCopy = await encryptPathwayTwoSignedCopy({
		key: clientFrag.key,
		id: clientFrag.id,
		filename: 'contract-signed.pdf',
		signedAt,
		documentSha256: docSha,
		boxes: [{id: 'sig-1', strokes}],
		signedPdfBytes: clientSignedPdf,
	});

	const clientPutRes = await harness.dispatch(`${workerOrigin}/signature/s/${clientFrag.id}`, {
		method: 'PUT',
		headers: {Origin: 'https://rapier.website', 'Content-Type': 'application/octet-stream'},
		body: encSignedCopy,
	});
	assert.equal(clientPutRes.status, 200);
	const clientPutJson = await clientPutRes.json();
	assert.equal(clientPutJson.status, 'Signed');
	assert.equal(clientPutJson.emailStatus, 'sent');

	assert.equal(sentEmails.length, 1);
	assert.equal(sentEmails[0].to, 'alice@alice-studio.com');
	assert.equal(sentEmails[0].from, 'rapier@alice-studio.com');
	assert.equal(sentEmails[0].subject, 'Document signed');
	assert.ok(sentEmails[0].text.includes(links.id));

	const secondPut = await harness.dispatch(`${workerOrigin}/signature/s/${clientFrag.id}`, {
		method: 'PUT',
		headers: {Origin: 'https://rapier.website', 'Content-Type': 'application/octet-stream'},
		body: encSignedCopy,
	});
	assert.equal(secondPut.status, 409);

	const statusFrag = await parseSignatureLinkFragment(links.statusFragment);
	const wrongSender = await harness.dispatch(`${workerOrigin}/signature/s/${statusFrag.id}`, {
		headers: {Origin: 'https://rapier.website', 'X-Rapier-Sender': 'wrong_token_value_1234567890'},
	});
	assert.equal(wrongSender.status, 403);

	const statusRes = await harness.dispatch(`${workerOrigin}/signature/s/${statusFrag.id}`, {
		headers: {Origin: 'https://rapier.website', 'X-Rapier-Sender': statusFrag.senderToken},
	});
	assert.equal(statusRes.status, 200);
	const statusJson = await statusRes.json();
	assert.equal(statusJson.status, 'Signed');
	assert.equal(statusJson.emailStatus, 'sent');

	const dlRes = await harness.dispatch(`${workerOrigin}/signature/s/${statusFrag.id}`, {
		headers: {
			Origin: 'https://rapier.website',
			'X-Rapier-Sender': statusFrag.senderToken,
			Accept: 'application/octet-stream',
		},
	});
	assert.equal(dlRes.status, 200);
	const senderDecrypted = await decryptPathwayTwoSignedCopy({
		key: statusFrag.key,
		id: statusFrag.id,
		encryptedBytes: new Uint8Array(await dlRes.arrayBuffer()),
	});
	assert.equal(Buffer.compare(Buffer.from(senderDecrypted.signedPdfBytes), Buffer.from(clientSignedPdf)), 0,
		'sender receives byte-identical signed PDF from their own Cloudflare Worker');
	const pdfInfo = await readPdfInfoFields(senderDecrypted.signedPdfBytes);
	assert.equal(pdfInfo.DocumentSHA256, docSha);
	assert.equal(pdfInfo.SigningDate, signedAt);

	const delRes = await harness.dispatch(`${workerOrigin}/signature/s/${statusFrag.id}`, {
		method: 'DELETE',
		headers: {Origin: 'https://rapier.website', 'X-Rapier-Sender': statusFrag.senderToken},
	});
	assert.equal(delRes.status, 200);
	assert.equal(harness.totalShardChunks, 0, 'all document and signature shard chunks freed after DELETE');

	const unboundHarness = await createLocalSyncWorkerHarness({emailBinding: null});
	const unboundCheck = await unboundHarness.dispatch(`${workerOrigin}/signature/s/email-status`, {
		headers: {Origin: 'https://rapier.website', Authorization: 'Bearer cf-oauth-token'},
	});
	const unboundJson = await unboundCheck.json();
	assert.equal(unboundJson.emailBound, false);
	assert.ok(unboundJson.step.includes('Email Service'));
	assert.equal(unboundJson.step.includes(';'), false);
});

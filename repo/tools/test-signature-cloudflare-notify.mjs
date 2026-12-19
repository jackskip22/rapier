// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {existsSync, statSync} from 'node:fs';
import {readFile, rm} from 'node:fs/promises';
import {dirname, extname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import {DatabaseSync} from 'node:sqlite';
import {launch, openPage} from './witness.mjs';
import {
	toBase64Url,
	sha256Hex,
	makePathwayTwoLinks,
	parseSignatureLinkFragment,
	encryptPathwayTwoDocument,
	decryptPathwayTwoDocument,
	encryptPathwayTwoSignedCopy,
} from '../signature/links.mjs';
import {checkPendingSigning} from '../signature/pending.mjs';
import {buildSignedMarkdownPdf, writeSignedPdf, readPdfInfoFields} from '../signature/pdf-writer.mjs';
import {
	CLOUDFLARE_SIGNING_INDEX_PATH,
	CLOUDFLARE_SIGNING_WORDS,
	recordCloudflareSentLink,
	syncCloudflareSignedCopies,
	markCloudflareSignedCopySeen,
	readCloudflareSignedCopy,
	deleteCloudflareSignedCopy,
} from '../signature/cloudflare.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const encoder = new TextEncoder();
const MIME = {
	'.html': 'text/html; charset=utf-8',
	'.js': 'text/javascript; charset=utf-8',
	'.mjs': 'text/javascript; charset=utf-8',
	'.css': 'text/css; charset=utf-8',
	'.json': 'application/json; charset=utf-8',
	'.woff2': 'font/woff2',
	'.ttf': 'font/ttf',
	'.svg': 'image/svg+xml',
};

function installWorkerStreamShims() {
	if (!ReadableStream.prototype.__byobCloudflareNotifyPatched) {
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
		ReadableStream.prototype.__byobCloudflareNotifyPatched = true;
	}
	return class FixedLengthStream extends TransformStream {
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
	};
}

async function createFullSyncWorkerHarness({
	accountId = 'a'.repeat(32),
	signaturePage = 'https://rapier.website/signature',
	allowedOrigin = 'https://rapier.website',
} = {}) {
	const FixedLengthStream = installWorkerStreamShims();
	const source = await readFile(join(ROOT, 'workspace/sync-sqlite-worker.mjs'), 'utf8');
	const transformed = source
		.replace("import {DurableObject} from 'cloudflare:workers';", 'class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }')
		.replace(/export class /g, 'class ')
		.replace('export default {', 'globalThis.__syncWorkerDefault = {') +
		'\nglobalThis.__CloudflareSyncFiles = CloudflareSyncFiles; globalThis.__CloudflareSyncShard = CloudflareSyncShard;\n';

	const pending = [];
	const outboundHosts = [];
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
		Uint8Array, ArrayBuffer, DataView, TextEncoder, TextDecoder, URL, URLSearchParams, Headers, Request, Response,
		ReadableStream, WritableStream, TransformStream, FixedLengthStream,
		AbortController, AbortSignal, crypto, atob, btoa, setTimeout, clearTimeout,
		fetch: async url => {
			const u = new URL(String(url));
			outboundHosts.push(u.origin);
			if (u.pathname.endsWith('/settings')) {
				return Response.json({
					success: true,
					result: {
						bindings: [
							{type: 'durable_object_namespace', name: 'FILES', class_name: 'CloudflareSyncFiles'},
							{type: 'durable_object_namespace', name: 'SHARDS', class_name: 'CloudflareSyncShard'},
							{type: 'plain_text', name: 'RAPIER_ACCOUNT_ID', text: accountId},
							{type: 'plain_text', name: 'RAPIER_SYNC_WORKER_VERSION', text: '5'},
						],
					},
				});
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
		outboundHosts,
		get filesDb() { return filesInstance?.storage.db; },
		async drain() { while (pending.length) await Promise.all(pending.splice(0)); },
		async dispatch(url, init = {}) {
			return await ctxObj.__syncWorkerDefault.fetch(new Request(url, init), env);
		},
	};
}

function makeMemoryStorage() {
	const map = new Map();
	return {
		getItem: k => (map.has(k) ? map.get(k) : null),
		setItem: (k, v) => { map.set(k, String(v)); },
		removeItem: k => { map.delete(k); },
	};
}

test('Cloudflare own-Worker signed copy pickup: records sent link, picks up client signature into sender Cloudflare storage, reads, marks seen, and deletes with zero external services', async () => {
	const harness = await createFullSyncWorkerHarness();
	const workerOrigin = 'https://rapier-sync.alice.workers.dev';
	const calledUrls = [];
	const workerFetch = async (input, init = {}) => {
		const url = typeof input === 'string' ? input : input.url;
		calledUrls.push(url);
		const headers = new Headers(init.headers || {});
		if (!headers.has('Origin')) headers.set('Origin', 'https://rapier.website');
		return harness.dispatch(url, {...init, headers});
	};

	const healthRes = await workerFetch(`${workerOrigin}/health`, {
		headers: {Authorization: 'Bearer cf-oauth-token'},
	});
	assert.equal(healthRes.status, 200);
	const {workspaceId} = await healthRes.json();
	const mintRes = await workerFetch(`${workerOrigin}/workspace/devices`, {
		method: 'POST',
		headers: {
			Authorization: 'Bearer cf-oauth-token',
			'X-Rapier-Workspace': workspaceId,
			'Content-Type': 'application/json',
		},
		body: JSON.stringify({name: 'Desktop browser'}),
	});
	assert.equal(mintRes.status, 200);
	const {deviceKey} = await mintRes.json();
	const target = {endpoint: workerOrigin, accessToken: deviceKey};
	const storage = makeMemoryStorage();

	const links = await makePathwayTwoLinks({workerOrigin, filename: 'engagement.pdf'});
	const unsignedPdf = await buildSignedMarkdownPdf({
		markdown: '# Engagement Letter\n\nFee: $1,800.\n\n```rapier-signature id=sig-1 label="Client"\n```',
		boxes: [],
		signedAt: '',
		documentSha256: '',
	});
	const docSha = await sha256Hex(unsignedPdf);
	const encDoc = await encryptPathwayTwoDocument({
		key: links.key,
		id: links.id,
		kind: 'pdf',
		filename: 'engagement.pdf',
		pdfBytes: unsignedPdf,
		boxes: [{id: 'sig-1', label: 'Client', pageIndex: 0, x: 54, y: 220, width: 260, height: 52}],
		documentSha256: docSha,
	});
	const ttlSeconds = 604800;
	const nowMs = 1765500000000;
	const putDocRes = await workerFetch(`${workerOrigin}/signature/s/${links.id}`, {
		method: 'PUT',
		headers: {
			Authorization: `Bearer ${deviceKey}`,
			'Content-Type': 'application/octet-stream',
			'X-Rapier-Meta': toBase64Url(encoder.encode(JSON.stringify({senderHash: links.senderHash, ttlSeconds}))),
		},
		body: encDoc,
	});
	assert.equal(putDocRes.status, 201);

	await recordCloudflareSentLink({
		target,
		id: links.id,
		key: links.key,
		senderToken: links.senderToken,
		workerOrigin,
		filename: 'engagement.pdf',
		expiresAt: nowMs + ttlSeconds * 1000,
		fetch: workerFetch,
		storage,
		now: () => nowMs,
	});

	const beforeSign = await syncCloudflareSignedCopies({
		target,
		fetch: workerFetch,
		storage,
		now: () => nowMs + 1000,
	});
	assert.equal(beforeSign.waitingCount, 0);
	assert.equal(beforeSign.unseenCount, 0);
	const pendingBefore = await checkPendingSigning({provider: 'cloudflare', target, fetch: workerFetch, storage, now: () => nowMs + 1000});
	assert.deepEqual(pendingBefore.map(r => [r.id, r.filename, r.status]), [[links.id, 'engagement.pdf', 'Waiting']]);

	const clientFrag = await parseSignatureLinkFragment(links.clientFragment);
	const getEncRes = await workerFetch(`${workerOrigin}/signature/s/${clientFrag.id}`);
	assert.equal(getEncRes.status, 200);
	const decDoc = await decryptPathwayTwoDocument({
		key: clientFrag.key,
		id: clientFrag.id,
		encryptedBytes: new Uint8Array(await getEncRes.arrayBuffer()),
	});
	const signedAt = '2026-12-15T04:15:00.000Z';
	const strokes = [[[18, 44], [54, 18], [92, 46], [140, 26]]];
	const clientSignedPdf = await writeSignedPdf(decDoc.pdfBytes, [{
		pageIndex: 0, x: 54, y: 220, width: 260, height: 52, svgWidth: 320, svgHeight: 110, strokes,
	}], {signedAt, documentSha256: docSha});
	const encSigned = await encryptPathwayTwoSignedCopy({
		key: clientFrag.key,
		id: clientFrag.id,
		filename: 'engagement-signed.pdf',
		signedAt,
		documentSha256: docSha,
		boxes: [{id: 'sig-1', strokes}],
		signedPdfBytes: clientSignedPdf,
	});
	const putSigRes = await workerFetch(`${workerOrigin}/signature/s/${clientFrag.id}`, {
		method: 'PUT',
		headers: {'Content-Type': 'application/octet-stream'},
		body: encSigned,
	});
	assert.equal(putSigRes.status, 200);
	const pendingAfter = await checkPendingSigning({provider: 'cloudflare', target, fetch: workerFetch, storage, now: () => nowMs + 2000});
	assert.deepEqual(pendingAfter.map(r => r.status), ['Signed']);

	const secondDeviceStorage = makeMemoryStorage();
	const afterSign = await syncCloudflareSignedCopies({
		target,
		fetch: workerFetch,
		storage: secondDeviceStorage,
		now: () => nowMs + 5000,
	});
	assert.equal(afterSign.waitingCount, 1);
	assert.equal(afterSign.unseenCount, 1);
	assert.equal(afterSign.waiting[0].id, links.id);
	assert.equal(afterSign.waiting[0].signedFilename, 'engagement-signed.pdf');
	assert.equal(afterSign.waiting[0].signedAt, signedAt);

	const dbPaths = harness.filesDb.prepare('SELECT path, bytes FROM files WHERE removed_at IS NULL ORDER BY path').all();
	assert.ok(dbPaths.some(r => r.path === CLOUDFLARE_SIGNING_INDEX_PATH), 'index stored in sender Worker');
	assert.ok(dbPaths.some(r => r.path === `signatures/${links.id}/engagement-signed.pdf` && r.bytes === clientSignedPdf.byteLength), 'unlocked signed PDF stored in sender Worker');
	const sigRows = harness.filesDb.prepare('SELECT COUNT(*) AS n FROM signature_links WHERE id = ?').get(links.id);
	assert.equal(Number(sigRows.n), 0, 'temporary encrypted link slot cleaned up after pickup');

	const seenState = await markCloudflareSignedCopySeen({
		target,
		id: links.id,
		fetch: workerFetch,
		storage: secondDeviceStorage,
		now: () => nowMs + 6000,
	});
	assert.equal(seenState.waitingCount, 1);
	assert.equal(seenState.unseenCount, 0);

	const loadedCopy = await readCloudflareSignedCopy({
		target,
		id: links.id,
		fetch: workerFetch,
		storage: secondDeviceStorage,
	});
	assert.ok(loadedCopy);
	assert.equal(loadedCopy.filename, 'engagement-signed.pdf');
	assert.equal(Buffer.compare(Buffer.from(loadedCopy.signedPdfBytes), Buffer.from(clientSignedPdf)), 0);
	const info = await readPdfInfoFields(loadedCopy.signedPdfBytes);
	assert.equal(info.SigningDate, signedAt);
	assert.equal(info.DocumentSHA256, docSha);

	const delOut = await deleteCloudflareSignedCopy({
		target,
		id: links.id,
		fetch: workerFetch,
		storage: secondDeviceStorage,
	});
	assert.equal(delOut.deleted, true);
	const afterDelete = await syncCloudflareSignedCopies({
		target,
		fetch: workerFetch,
		storage: secondDeviceStorage,
		now: () => nowMs + 7000,
	});
	assert.equal(afterDelete.waitingCount, 0);
	assert.equal(afterDelete.unseenCount, 0);

	assert.ok(calledUrls.every(u => u.startsWith(workerOrigin + '/')), 'every client/sender request stayed on sender own Worker');
	assert.ok(harness.outboundHosts.every(h => h === 'https://api.cloudflare.com'), 'Worker spoke only to Cloudflare own API');
	for (const s of Object.values(CLOUDFLARE_SIGNING_WORDS)) {
		assert.equal(s.includes(';'), false);
	}
});

function browserHarnessHtml({signedIn = false} = {}) {
	return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<link rel="stylesheet" href="/shell/fonts/fonts.css">
<link rel="stylesheet" href="/spec/markdown-style.css">
<link rel="stylesheet" href="/editor/styles/rapier-app.css">
<link rel="stylesheet" href="/editor/styles/rapier-editor.css">
<link rel="stylesheet" href="/editor/styles/rapier-source.css">
<link rel="stylesheet" href="/editor/styles/rapier-signature.css">
</head><body>
<div id="switch-theme" class="theme-switcher" style="display:none">
	<button type="button" class="theme-switcher__btn" data-val="auto" aria-label="Auto theme"></button>
	<button type="button" class="theme-switcher__btn" data-val="light" aria-label="Light theme"></button>
	<button type="button" class="theme-switcher__btn" data-val="dark" aria-label="Dark theme"></button>
</div>
<div id="rapier-document" data-view="signature"></div><div id="toast-root"></div><div id="sr-live"></div>
<script>
const origFetch = window.fetch.bind(window);
window.fetch = async (input, init = {}) => {
	const url = typeof input === 'string' ? input : (input && input.url) || String(input);
	if (url.startsWith('https://rapier-sync.alice.workers.dev/')) {
		let bodyB64 = '';
		if (init && init.body != null) {
			const bytes = typeof init.body === 'string'
				? new TextEncoder().encode(init.body)
				: (init.body instanceof Uint8Array ? init.body : new Uint8Array(init.body.buffer || init.body));
			let bin = '';
			for (let i = 0; i < bytes.length; i += 16384) bin += String.fromCharCode(...bytes.subarray(i, i + 16384));
			bodyB64 = btoa(bin);
		}
		const headers = {};
		if (init && init.headers) {
			for (const [k, v] of new Headers(init.headers).entries()) headers[k] = v;
		}
		const proxyRes = await origFetch('/__cf-worker-proxy', {
			method: 'POST',
			headers: {'content-type': 'application/json'},
			body: JSON.stringify({url, method: (init && init.method) || 'GET', headers, bodyB64}),
		});
		const out = await proxyRes.json();
		const raw = Uint8Array.from(atob(out.bodyB64 || ''), c => c.charCodeAt(0));
		return new Response(raw.byteLength || out.status !== 204 ? raw : null, {status: out.status, headers: out.headers || {}});
	}
	return origFetch(input, init);
};
${signedIn ? "globalThis.__rapierSignatureCloudflareTarget = {endpoint: 'https://rapier-sync.alice.workers.dev', accessToken: globalThis.__CF_DEVICE_KEY__ || ''};" : ''}
var _rapierSignaturePart = null, _rapierNotesSyncUi = null;
function _rapierPartAvailable() { return true; }
function _rapierPartWait() { return Promise.resolve(true); }
function _rapierPartReady() { return Promise.resolve(true); }
function showToast() {}
function _rapierErrorWords(e, f) { return (e && e.message) || f || 'Error'; }
function _rapierCreateModeSelector() {
	const row = document.createElement('div');
	row.className = 'settings-mode-row';
	const sw = document.createElement('div');
	sw.className = 'mode-switch';
	for (const label of ['DOCS', 'NOTES', 'DRAW', 'SIGN', 'JPEG XL']) {
		const b = document.createElement('button');
		b.type = 'button';
		b.className = 'mode-switch__btn';
		b.textContent = label;
		sw.append(b);
	}
	row.append(sw);
	return row;
}
var rapier = {document: {filename: 'welcome.md', text: ''}};
function _rapierSourceText() { return rapier.document.text; }
</script>
<script type="module">
import '/agent/markdown-server.mjs';
import * as rt from '/signature/runtime.mjs';
globalThis.RapierSignatureRuntime = rt;
for (const src of ['/signature/door.js', '/signature/view.js']) {
	await new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.append(s); });
}
globalThis.__READY__ = true;
</script></body></html>`;
}

test('Signature page UI in Chromium: Cloudflare sender sees no extra controls, gets flat-box mark on signature page when client signs, opens and downloads waiting signed copy', {timeout: 90_000}, async () => {
	const harness = await createFullSyncWorkerHarness();
	const workerOrigin = 'https://rapier-sync.alice.workers.dev';
	const healthRes = await harness.dispatch(`${workerOrigin}/health`, {
		headers: {Origin: 'https://rapier.website', Authorization: 'Bearer cf-oauth-token'},
	});
	const {workspaceId} = await healthRes.json();
	const mintRes = await harness.dispatch(`${workerOrigin}/workspace/devices`, {
		method: 'POST',
		headers: {
			Origin: 'https://rapier.website',
			Authorization: 'Bearer cf-oauth-token',
			'X-Rapier-Workspace': workspaceId,
			'Content-Type': 'application/json',
		},
		body: JSON.stringify({name: 'Phone browser'}),
	});
	const {deviceKey} = await mintRes.json();

	const server = createServer(async (req, res) => {
		const u = new URL(req.url, 'http://127.0.0.2');
		if (u.pathname === '/__cf-worker-proxy' && req.method === 'POST') {
			const chunks = [];
			for await (const c of req) chunks.push(c);
			const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
			const headers = new Headers(payload.headers || {});
			headers.set('Origin', 'https://rapier.website');
			const bodyBytes = payload.bodyB64 ? Uint8Array.from(Buffer.from(payload.bodyB64, 'base64')) : undefined;
			const wRes = await harness.dispatch(payload.url, {
				method: payload.method || 'GET',
				headers,
				...(bodyBytes && !['GET', 'HEAD'].includes(payload.method) ? {body: bodyBytes} : {}),
			});
			const outBuf = Buffer.from(await wRes.arrayBuffer());
			const outHeaders = {};
			for (const [k, v] of wRes.headers.entries()) outHeaders[k] = v;
			res.writeHead(200, {'content-type': 'application/json'});
			res.end(JSON.stringify({status: wRes.status, headers: outHeaders, bodyB64: outBuf.toString('base64')}));
			return;
		}
		if (u.pathname === '/signature') {
			const signedIn = u.searchParams.get('cf') === '1';
			const html = browserHarnessHtml({signedIn}).replace('globalThis.__CF_DEVICE_KEY__ || \'\'', JSON.stringify(deviceKey));
			res.writeHead(200, {'content-type': MIME['.html']});
			res.end(html);
			return;
		}
		const f = join(ROOT, u.pathname);
		if (!f.startsWith(ROOT) || !existsSync(f) || statSync(f).isDirectory()) {
			res.writeHead(404);
			res.end();
			return;
		}
		res.writeHead(200, {'content-type': MIME[extname(f)] || 'application/octet-stream'});
		res.end(await readFile(f));
	}).listen(0, '127.0.0.2');
	await new Promise(r => server.once('listening', r));
	const origin = `http://127.0.0.2:${server.address().port}`;
	const profile = `/tmp/test-sig-cf-notify-${process.pid}-${Date.now()}`;
	const browser = await launch(profile);
	try {
		const signedOutPage = await openPage(browser, null, null);
		try {
			await signedOutPage.send('Emulation.setDeviceMetricsOverride', {width: 390, height: 844, deviceScaleFactor: 2, mobile: true});
			const loaded = signedOutPage.once('Page.loadEventFired', 15_000);
			await signedOutPage.send('Page.navigate', {url: `${origin}/signature`});
			await loaded;
			await signedOutPage.waitFor('globalThis.__READY__ === true && _rapierSignaturePart?.isOpen()', {timeout: 10_000});
			const outCheck = await signedOutPage.evalFn(async () => {
				document.querySelector('[data-action="send-for-signing"]').click();
				await new Promise(r => setTimeout(r, 60));
				const mark = document.querySelector('[data-action="signature-signed-mark"]');
				const cfBtn = document.querySelector('[data-action="send-cloudflare-signin"]');
				return {
					markHidden: !mark || mark.hidden,
					cfDisabled: Boolean(cfBtn?.disabled),
					cfFaded: Boolean(cfBtn?.classList.contains('rapier-signature-faded')),
				};
			});
			assert.equal(outCheck.markHidden, true);
			assert.equal(outCheck.cfDisabled, true);
			assert.equal(outCheck.cfFaded, true);
		} finally {
			await signedOutPage.close();
		}

		const senderPage = await openPage(browser, null, null);
		try {
			await senderPage.send('Emulation.setDeviceMetricsOverride', {width: 390, height: 844, deviceScaleFactor: 2, mobile: true});
			const loaded = senderPage.once('Page.loadEventFired', 15_000);
			await senderPage.send('Page.navigate', {url: `${origin}/signature?cf=1`});
			await loaded;
			await senderPage.waitFor('globalThis.__READY__ === true && _rapierSignaturePart?.isOpen()', {timeout: 10_000});

			await senderPage.evalFn(async () => {
				document.querySelector('[data-action="send-for-signing"]').click();
				await new Promise(r => setTimeout(r, 60));
				document.querySelector('[data-action="pathway-one"]').click();
				await new Promise(r => setTimeout(r, 60));
				const ed = document.querySelector('.rapier-signature-editor');
				ed.value = '# Studio Retainer\n\nMonthly retainer: $3,200.\n\n~~~rapier-signature id=sig-1 label="Client"\n~~~\n';
				ed.dispatchEvent(new Event('input', {bubbles: true}));
				document.querySelector('[data-action="signature-preview"]').click();
			});
			await senderPage.waitFor('!document.querySelector(".rapier-signature-p2-dock")?.hidden && !document.querySelector(".rapier-signature-p2-dock .rapier-signature-controls")?.hidden', {timeout: 10_000});

			const dockState = await senderPage.evalFn(() => {
				const dock = document.querySelector('.rapier-signature-p2-dock');
				const notes = [...dock.querySelectorAll('.rapier-signature-note')].filter(n => !n.hidden);
				const switches = dock.querySelectorAll('input, [role="switch"], [role="checkbox"]');
				return {visibleNotes: notes.length, switches: switches.length};
			});
			assert.equal(dockState.visibleNotes, 0, 'no new text under controls');
			assert.equal(dockState.switches, 0, 'no switches or email fields in make-link dock');

			await senderPage.evalFn(() => document.querySelector('[data-action="make-pathway-two-link"]').click());
			await senderPage.waitFor("Boolean(document.querySelector('[data-role=signing-link-url]')?.textContent?.includes('#p2='))", {timeout: 15_000});
			const clientLink = await senderPage.evalFn(() => document.querySelector('[data-role=signing-link-url]').textContent.trim());
			const clientHash = new URL(clientLink).hash;

			await senderPage.evalFn(async () => {
				document.querySelector('[data-action="signature-back"]').click();
				await new Promise(r => setTimeout(r, 60));
				document.querySelector('[data-action="signature-back"]').click();
			});
			await senderPage.waitFor('_rapierSignaturePart.mode() === "empty"', {timeout: 10_000});
			const markBefore = await senderPage.evalFn(() => document.querySelector('[data-action="signature-signed-mark"]')?.hidden);
			assert.equal(markBefore, true, 'mark stays hidden before client signs');

			const clientPage = await openPage(browser, null, null);
			try {
				await clientPage.send('Emulation.setDeviceMetricsOverride', {width: 390, height: 844, deviceScaleFactor: 2, mobile: true});
				const clientLoaded = clientPage.once('Page.loadEventFired', 15_000);
				await clientPage.send('Page.navigate', {url: `${origin}/signature${clientHash}`});
				await clientLoaded;
				await clientPage.waitFor('_rapierSignaturePart?.flow() === "client-link" && _rapierSignaturePart?.boxes()?.length === 1', {timeout: 15_000});
				const signerHeadHidden = await clientPage.evalFn(() => document.querySelector('.rapier-signature-head')?.hidden);
				assert.equal(signerHeadHidden, true, 'signer never sees sender head or mark');

				await clientPage.evalFn(async () => {
					const boxId = _rapierSignaturePart.boxes()[0].id;
					_rapierSignaturePart.openPad(boxId);
					await new Promise(r => setTimeout(r, 40));
					const pad = document.querySelector('.rapier-signature-sheet-pad');
					const rect = pad.getBoundingClientRect();
					const fire = (type, x, y) => pad.dispatchEvent(new PointerEvent(type, {
						bubbles: true, pointerId: 1, pointerType: 'touch', isPrimary: true, buttons: type === 'pointerup' ? 0 : 1,
						clientX: rect.left + x, clientY: rect.top + y,
					}));
					fire('pointerdown', 40, 90);
					fire('pointermove', 95, 45);
					fire('pointermove', 155, 95);
					fire('pointermove', 220, 60);
					fire('pointerup', 220, 60);
					_rapierSignaturePart.placePad();
					await _rapierSignaturePart.done();
				});
				await clientPage.waitFor('document.querySelector(".rapier-signature-status-state")?.textContent === "Signed"', {timeout: 15_000});
			} finally {
				await clientPage.close();
			}

			await senderPage.evalFn(() => window.dispatchEvent(new Event('focus')));
			await senderPage.waitFor('!document.querySelector("[data-action=signature-signed-mark]")?.hidden', {timeout: 15_000});

			const markInspect = await senderPage.evalFn(() => {
				const btn = document.querySelector('[data-action="signature-signed-mark"]');
				const cs = getComputedStyle(btn);
				const rect = btn.getBoundingClientRect();
				return {
					text: btn.textContent.trim(),
					active: btn.dataset.active,
					borderRadius: cs.borderRadius,
					borderTopWidth: cs.borderTopWidth,
					boxShadow: cs.boxShadow,
					textDecorationLine: cs.textDecorationLine,
					backgroundColor: cs.backgroundColor,
					left: rect.left,
					right: rect.right,
					scrollWidth: btn.scrollWidth,
					width: rect.width,
				};
			});
			assert.equal(markInspect.text, '1 SIGNED');
			assert.equal(markInspect.active, 'true');
			assert.equal(markInspect.borderRadius, '0px');
			assert.equal(markInspect.borderTopWidth, '0px');
			assert.equal(markInspect.boxShadow, 'none');
			assert.equal(markInspect.textDecorationLine.includes('underline'), false);
			assert.notEqual(markInspect.backgroundColor, 'rgba(0, 0, 0, 0)');
			assert.ok(markInspect.left >= 0 && markInspect.right <= 390, 'mark fits inside 390px phone viewport');
			assert.ok(markInspect.scrollWidth <= Math.ceil(markInspect.width), 'mark label is unclipped');

			await senderPage.evalFn(() => {
				globalThis.__savedPdfs = [];
				window.addEventListener('rapier:signature-pdf-saved', e => {
					globalThis.__savedPdfs.push({name: e.detail.name, len: e.detail.bytes.byteLength, head: new TextDecoder().decode(e.detail.bytes.slice(0, 5))});
				});
				document.querySelector('[data-action="signature-signed-mark"]').click();
			});
			await senderPage.waitFor('_rapierSignaturePart.mode() === "status" && !document.querySelector("[data-action=status-download]")?.hidden', {timeout: 15_000});

			const inboxView = await senderPage.evalFn(() => ({
				state: document.querySelector('.rapier-signature-status-state')?.textContent,
				note: document.querySelector('.rapier-signature-status-note')?.textContent,
				timeHidden: document.querySelector('.rapier-signature-status-time')?.hidden,
				backVisible: !document.querySelector('.rapier-signature-topbar')?.hidden && !document.querySelector('[data-action="signature-back"]')?.hidden,
				markActiveAfterView: document.querySelector('[data-action="signature-signed-mark"]')?.dataset.active,
			}));
			assert.equal(inboxView.state, 'Signed');
			assert.equal(inboxView.note, 'Saved to your Cloudflare.');
			assert.equal(inboxView.timeHidden, false);
			assert.equal(inboxView.backVisible, true);
			assert.equal(inboxView.markActiveAfterView, 'false');

			await senderPage.evalFn(() => document.querySelector('[data-action="status-download"]').click());
			await senderPage.waitFor('globalThis.__savedPdfs?.length === 1', {timeout: 10_000});
			const saved = await senderPage.evalFn(() => globalThis.__savedPdfs[0]);
			assert.equal(saved.name, 'document-signed.md');
			assert.equal(saved.head, '# Stu');
			assert.ok(saved.len > 400);

			await senderPage.evalFn(() => document.querySelector('[data-action="status-delete"]').click());
			await senderPage.waitFor('document.querySelector("[data-action=signature-signed-mark]")?.hidden === true', {timeout: 10_000});
		} finally {
			await senderPage.close();
		}
	} finally {
		browser.proc.kill('SIGKILL');
		server.close();
		await rm(profile, {recursive: true, force: true}).catch(() => {});
	}
});

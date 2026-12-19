import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, existsSync, statSync} from 'node:fs';
import {rm} from 'node:fs/promises';
import {dirname, extname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {launch, openPage} from './witness.mjs';
import doorWorker from '../door-worker.js';
import {OTHER_SYNC} from '../notes/sync-config.mjs';
import {listProviders} from '../notes/cloud-providers.mjs';
import {createProviderSession} from '../notes/sync-provider-session.mjs';
import {createRememberedDevice} from '../notes/sync-device.mjs';
import {owned, memoryDevice, pendingStorage} from './witnesses/_notes-rig.mjs';
import {createICloudFake} from './witnesses/_icloud-cloudkit-fake.mjs';
import {CHUNK_BYTES, chunkCount, chunkName} from '../notes/plain-icloud.mjs';
import {APPLE_PUBLIC_CONFIG, APPLE_PRIVATE_FOLDER, publicRecordNameForId} from '../signature/apple.mjs';
import {parseSignatureLinkFragment, sha256Hex} from '../signature/links.mjs';
import {buildSignedMarkdownPdf, readPdfInfoFields} from '../signature/pdf-writer.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const LIBERATION_DIR = '/usr/share/fonts/truetype/liberation';
const MIME = {
	'.html': 'text/html; charset=utf-8',
	'.js': 'text/javascript; charset=utf-8',
	'.mjs': 'text/javascript; charset=utf-8',
	'.css': 'text/css; charset=utf-8',
	'.json': 'application/json; charset=utf-8',
	'.woff2': 'font/woff2',
	'.ttf': 'font/ttf',
	'.svg': 'image/svg+xml',
	'.png': 'image/png',
};

function createFakeD1() {
	const sqlite = new DatabaseSync(':memory:');
	return {
		sqlite,
		prepare(sql) {
			return {
				_params: [],
				bind(...params) { this._params = params; return this; },
				async first() {
					const row = sqlite.prepare(sql).get(...this._params);
					return row === undefined ? null : row;
				},
				async run() {
					const info = sqlite.prepare(sql).run(...this._params);
					return {success: true, meta: {changes: Number(info.changes || 0)}};
				},
			};
		},
	};
}

function platformReturnAtBirthJs() {
	const src = readFileSync(join(ROOT, 'shell/platform.js'), 'utf8');
	const end = src.indexOf('const _RAPIER_SHARE_MAX_AGE_MS');
	return end > 0 ? src.slice(0, end) : src;
}

function expandPdfToThreeMb(base) {
	const td = new TextDecoder('latin1');
	const te = new TextEncoder();
	const tail = td.decode(base.subarray(Math.max(0, base.byteLength - 512)));
	const sizeMatch = /\/Size\s+(\d+)/.exec(tail);
	const rootMatch = /\/Root\s+(\d+\s+\d+\s+R)/.exec(tail);
	const infoMatch = /\/Info\s+(\d+\s+\d+\s+R)/.exec(tail);
	const startMatch = /startxref\s+(\d+)\s+%%EOF\s*$/.exec(tail);
	if (!sizeMatch || !rootMatch || !startMatch) throw new Error('missing PDF trailer');
	const nextObj = Number(sizeMatch[1]);
	const rootRef = rootMatch[1];
	const infoPart = infoMatch ? ' /Info ' + infoMatch[1] : '';
	const prevXref = Number(startMatch[1]);
	const streamLen = 3 * 1024 * 1024 + 32768;
	const objHeader = te.encode('\n' + nextObj + ' 0 obj\n<< /Length ' + streamLen + ' >>\nstream\n');
	const objFooter = te.encode('\nendstream\nendobj\n');
	const payload = new Uint8Array(streamLen);
	let x = 0x9e3779b9;
	for (let i = 0; i < streamLen; i++) {
		x ^= x << 13;
		x ^= x >>> 17;
		x ^= x << 5;
		payload[i] = (x >>> 0) & 255;
	}
	const objOffset = base.byteLength + 1;
	const xrefOffset = base.byteLength + objHeader.byteLength + payload.byteLength + objFooter.byteLength;
	const xrefTail = te.encode(
		'xref\n' + nextObj + ' 1\n' +
		String(objOffset).padStart(10, '0') + ' 00000 n \n' +
		'trailer\n<< /Size ' + (nextObj + 1) + ' /Root ' + rootRef + ' /Prev ' + prevXref + infoPart + ' >>\n' +
		'startxref\n' + xrefOffset + '\n%%EOF\n'
	);
	const out = new Uint8Array(xrefOffset + xrefTail.byteLength);
	let at = 0;
	for (const part of [base, objHeader, payload, objFooter, xrefTail]) {
		out.set(part, at);
		at += part.byteLength;
	}
	return out;
}

async function makeThreeMbPdf() {
	const base = await buildSignedMarkdownPdf({
		markdown: '# Master Services Agreement\n\nBoth parties agree to the terms below.\n\nClient Signature: ________________________\n',
		boxes: [],
		signedAt: '',
		documentSha256: '',
	});
	return expandPdfToThreeMb(base);
}

function harnessHtml({syncTargetJson = 'null', dataView = 'signature'} = {}) {
	return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<script>${platformReturnAtBirthJs()}</script>
<link rel="stylesheet" href="/shell/fonts/fonts.css">
<link rel="stylesheet" href="/spec/markdown-style.css">
<link rel="stylesheet" href="/editor/styles/rapier-app.css">
<link rel="stylesheet" href="/editor/styles/rapier-editor.css">
<link rel="stylesheet" href="/editor/styles/rapier-source.css">
<link rel="stylesheet" href="/editor/styles/rapier-signature.css">
</head><body>
<div id="rapier-document"${dataView ? ` data-view="${dataView}"` : ''}></div><div id="toast-root"></div><div id="sr-live"></div>
<script>
var _rapierSignaturePart = null;
var __syncOpenCalls = 0;
var _rapierNotesSyncUi = {
	open() { __syncOpenCalls++; },
	async icloudSignatureTarget() { return ${syncTargetJson}; }
};
let __pdfApi = null;
globalThis.RapierPdfPlugin = {
	state: () => ({installed: true, loaded: !!__pdfApi, persistent: true, deletable: false, downloading: false, error: '', update: null}),
	checkInstalled: async () => true,
	install: async () => ({installed: true}),
	ensureLoaded: async () => {
		if (!__pdfApi) {
			globalThis.pdfjsWorker = await import('/dist/plugin-cache/rapier-pdf-build-pdf.worker.mjs');
			__pdfApi = await import('/dist/plugin-cache/rapier-pdf-build-pdf.mjs');
		}
		return __pdfApi;
	},
	createSession: async () => {
		const api = await globalThis.RapierPdfPlugin.ensureLoaded();
		return {
			api,
			worker: null,
			options: {isEvalSupported: false, standardFontDataUrl: 'https://rapier.website/__fonts/'},
			failure: new Promise(() => {}),
			close() {},
		};
	},
};
function _rapierPartAvailable() { return true; }
function _rapierPartWait() { return Promise.resolve(true); }
function _rapierPartReady() { return Promise.resolve(true); }
function showToast() {}
function _rapierErrorWords(e, f) { return (e && e.message) || f || 'Error'; }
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

function createNetworkInterceptor({cloudkit, doorEnv, userRecordName = '_apple_web_sender', getSyncTargetJson = () => 'null', dataView = 'signature'}) {
	const log = {
		appleSignIns: 0,
		notesLoads: 0,
		aborted: [],
		cloudkitUrls: [],
	};
	function attach(page) {
		page.listeners.push(ev => {
			if (ev.method !== 'Fetch.requestPaused') return;
			const {requestId, request, resourceType} = ev.params;
			let url;
			try { url = new URL(request.url); } catch {
				page.send('Fetch.failRequest', {requestId, errorReason: 'Aborted'}).catch(() => {});
				return;
			}
			(async () => {
				if (url.origin === 'https://rapier.website') {
					if (url.pathname.startsWith('/__fonts/')) {
						const fontFile = join(LIBERATION_DIR, decodeURIComponent(url.pathname.slice('/__fonts/'.length)));
						if (fontFile.startsWith(LIBERATION_DIR) && existsSync(fontFile)) {
							await page.send('Fetch.fulfillRequest', {
								requestId,
								responseCode: 200,
								responseHeaders: [{name: 'content-type', value: 'font/ttf'}],
								body: readFileSync(fontFile).toString('base64'),
							});
							return;
						}
						await page.send('Fetch.fulfillRequest', {requestId, responseCode: 404, body: ''});
						return;
					}
					if (url.pathname.startsWith('/signature/s/')) {
						let bodyBytes;
						if (!['GET', 'HEAD'].includes(request.method)) {
							if (request.hasPostData && request.postData === undefined) {
								const pd = await page.send('Fetch.getRequestPostData', {requestId});
								bodyBytes = Buffer.from(pd.postData, 'utf8');
							} else if (request.postData !== undefined) {
								bodyBytes = Buffer.from(request.postData, 'utf8');
							}
						}
						const doorReq = new Request(url.href, {
							method: request.method,
							headers: {...(request.headers || {}), 'cf-connecting-ip': '203.0.113.42'},
							...(bodyBytes && bodyBytes.length ? {body: bodyBytes} : {}),
						});
						const doorRes = await doorWorker.fetch(doorReq, doorEnv, null);
						const buf = Buffer.from(await doorRes.arrayBuffer());
						const responseHeaders = [];
						for (const [k, v] of doorRes.headers.entries()) responseHeaders.push({name: k, value: v});
						await page.send('Fetch.fulfillRequest', {
							requestId,
							responseCode: doorRes.status,
							responseHeaders,
							body: buf.toString('base64'),
						});
						return;
					}
					if (url.pathname === '/notes' || url.pathname === '/notes/') {
						log.notesLoads++;
						const notesHtml = `<!doctype html><html><head><meta charset="utf-8"><script>${platformReturnAtBirthJs()}</script></head><body><p>Notes</p></body></html>`;
						await page.send('Fetch.fulfillRequest', {
							requestId,
							responseCode: 200,
							responseHeaders: [{name: 'content-type', value: MIME['.html']}],
							body: Buffer.from(notesHtml).toString('base64'),
						});
						return;
					}
					if (url.pathname === '/signature' || url.pathname === '/signature/' || url.pathname === '/') {
						const html = harnessHtml({syncTargetJson: getSyncTargetJson(), dataView});
						await page.send('Fetch.fulfillRequest', {
							requestId,
							responseCode: 200,
							responseHeaders: [{name: 'content-type', value: MIME['.html']}],
							body: Buffer.from(html).toString('base64'),
						});
						return;
					}
					const file = join(ROOT, decodeURIComponent(url.pathname).slice(1));
					if (file.startsWith(ROOT) && existsSync(file) && !statSync(file).isDirectory()) {
						await page.send('Fetch.fulfillRequest', {
							requestId,
							responseCode: 200,
							responseHeaders: [{name: 'content-type', value: MIME[extname(file)] || 'application/octet-stream'}],
							body: readFileSync(file).toString('base64'),
						});
						return;
					}
					await page.send('Fetch.fulfillRequest', {requestId, responseCode: 404, body: ''});
					return;
				}
				if (url.origin === 'https://idmsa.apple.com' && resourceType === 'Document') {
					log.appleSignIns++;
					const back = cloudkit.consent(url.href, {userRecordName, param: 'ckWebAuthToken'});
					const redirectHtml = `<!doctype html><script>location.replace(${JSON.stringify(back)})</script>`;
					await page.send('Fetch.fulfillRequest', {
						requestId,
						responseCode: 200,
						responseHeaders: [{name: 'content-type', value: MIME['.html']}],
						body: Buffer.from(redirectHtml).toString('base64'),
					});
					return;
				}
				if (url.origin === 'https://api.apple-cloudkit.com') {
					log.cloudkitUrls.push(url.href);
					const cors = [
						{name: 'access-control-allow-origin', value: 'https://rapier.website'},
						{name: 'access-control-allow-headers', value: '*'},
						{name: 'access-control-allow-methods', value: 'GET, POST, PUT, DELETE, OPTIONS'},
						{name: 'access-control-expose-headers', value: 'X-Apple-CloudKit-Web-Auth-Token'},
					];
					if (request.method === 'OPTIONS') {
						await page.send('Fetch.fulfillRequest', {requestId, responseCode: 204, responseHeaders: cors, body: ''});
						return;
					}
					let bodyBytes;
					if (!['GET', 'HEAD'].includes(request.method)) {
						if (request.hasPostData && request.postData === undefined) {
							const pd = await page.send('Fetch.getRequestPostData', {requestId});
							bodyBytes = Buffer.from(pd.postData, 'utf8');
						} else if (request.postData !== undefined) {
							bodyBytes = Buffer.from(request.postData, 'utf8');
						}
					}
					const ckRes = await cloudkit.fetch(url.href, {
						method: request.method,
						headers: request.headers || {},
						...(bodyBytes ? {body: new Uint8Array(bodyBytes)} : {}),
					});
					const buf = Buffer.from(await ckRes.arrayBuffer());
					const responseHeaders = [...cors];
					for (const [k, v] of ckRes.headers.entries()) {
						if (!k.toLowerCase().startsWith('access-control-')) responseHeaders.push({name: k, value: v});
					}
					await page.send('Fetch.fulfillRequest', {
						requestId,
						responseCode: ckRes.status,
						responseHeaders,
						body: buf.toString('base64'),
					});
					return;
				}
				log.aborted.push(url.href);
				await page.send('Fetch.failRequest', {requestId, errorReason: 'Aborted'});
			})().catch(() => {
				page.send('Fetch.failRequest', {requestId, errorReason: 'Aborted'}).catch(() => {});
			});
		});
	}
	return {log, attach};
}

test('signing page Sign in with Apple, 3 MB PDF in CloudKit record fields, signer in new context with no account, and pickup cleanup', {timeout: 180_000}, async () => {
	const db = createFakeD1();
	const doorEnv = {
		SIGNATURE_DB: db,
		ASSETS: {fetch: async () => new Response('Not found', {status: 404})},
	};
	const cloudkit = createICloudFake({
		containerId: APPLE_PUBLIC_CONFIG.containerId,
		apiToken: APPLE_PUBLIC_CONFIG.apiToken,
		environment: APPLE_PUBLIC_CONFIG.environment,
	});
	const pdfBytes = await makeThreeMbPdf();
	assert.ok(pdfBytes.byteLength >= 3 * 1024 * 1024);
	const pdfSha = await sha256Hex(pdfBytes);

	const senderNet = createNetworkInterceptor({cloudkit, doorEnv, userRecordName: '_apple_web_sender'});
	const senderProfile = `/tmp/test-sig-apple-sender-${process.pid}-${Date.now()}`;
	const senderBrowser = await launch(senderProfile);
	try {
		const page = await openPage(senderBrowser, null, null);
		try {
			await page.send('Emulation.setDeviceMetricsOverride', {width: 390, height: 844, deviceScaleFactor: 2, mobile: true});
			await page.send('Fetch.enable', {patterns: [{urlPattern: '*'}]});
			senderNet.attach(page);

			await page.send('Page.navigate', {url: 'https://rapier.website/signature'});
			await page.waitFor('globalThis.__READY__ === true && _rapierSignaturePart?.isOpen()', {timeout: 45_000});

			await page.evalFn(() => { document.querySelector('[data-action="send-for-signing"]').click(); });
			await page.waitFor('Boolean(document.querySelector(".rapier-signature-send") && !document.querySelector(".rapier-signature-send").hidden)', {timeout: 5_000});

			await page.evalFn(() => { document.querySelector('[data-action="send-apple-signin"]').click(); });
			await page.waitFor(
				'location.origin === "https://rapier.website" && location.pathname === "/signature" && globalThis.__READY__ === true && Boolean(document.querySelector(".rapier-signature-send-source") && !document.querySelector(".rapier-signature-send-source").hidden)',
				{timeout: 45_000, label: 'returned from Apple to /signature signed in'},
			);

			assert.equal(senderNet.log.appleSignIns, 1);
			assert.equal(senderNet.log.notesLoads, 1);
			const afterSignInState = await page.evalFn(() => ({
				href: location.href,
				search: location.search,
				hash: location.hash,
				syncOpenCalls: globalThis.__syncOpenCalls,
				markLeft: sessionStorage.getItem('rapier:icloud-signature'),
			}));
			assert.equal(afterSignInState.href, 'https://rapier.website/signature');
			assert.equal(afterSignInState.search, '');
			assert.equal(afterSignInState.syncOpenCalls, 0);
			assert.equal(afterSignInState.markLeft, null);

			const basePdfB64 = Buffer.from(await buildSignedMarkdownPdf({
				markdown: '# Master Services Agreement\n\nBoth parties agree to the terms below.\n\nClient Signature: ________________________\n',
				boxes: [],
				signedAt: '',
				documentSha256: '',
			})).toString('base64');
			await page.evalFn(async baseB64 => {
				function expandPdfToThreeMb(base) {
	const td = new TextDecoder('latin1');
	const te = new TextEncoder();
	const tail = td.decode(base.subarray(Math.max(0, base.byteLength - 512)));
	const sizeMatch = /\/Size\s+(\d+)/.exec(tail);
	const rootMatch = /\/Root\s+(\d+\s+\d+\s+R)/.exec(tail);
	const infoMatch = /\/Info\s+(\d+\s+\d+\s+R)/.exec(tail);
	const startMatch = /startxref\s+(\d+)\s+%%EOF\s*$/.exec(tail);
	if (!sizeMatch || !rootMatch || !startMatch) throw new Error('missing PDF trailer');
	const nextObj = Number(sizeMatch[1]);
	const rootRef = rootMatch[1];
	const infoPart = infoMatch ? ' /Info ' + infoMatch[1] : '';
	const prevXref = Number(startMatch[1]);
	const streamLen = 3 * 1024 * 1024 + 32768;
	const objHeader = te.encode('\n' + nextObj + ' 0 obj\n<< /Length ' + streamLen + ' >>\nstream\n');
	const objFooter = te.encode('\nendstream\nendobj\n');
	const payload = new Uint8Array(streamLen);
	let x = 0x9e3779b9;
	for (let i = 0; i < streamLen; i++) {
		x ^= x << 13;
		x ^= x >>> 17;
		x ^= x << 5;
		payload[i] = (x >>> 0) & 255;
	}
	const objOffset = base.byteLength + 1;
	const xrefOffset = base.byteLength + objHeader.byteLength + payload.byteLength + objFooter.byteLength;
	const xrefTail = te.encode(
		'xref\n' + nextObj + ' 1\n' +
		String(objOffset).padStart(10, '0') + ' 00000 n \n' +
		'trailer\n<< /Size ' + (nextObj + 1) + ' /Root ' + rootRef + ' /Prev ' + prevXref + infoPart + ' >>\n' +
		'startxref\n' + xrefOffset + '\n%%EOF\n'
	);
	const out = new Uint8Array(xrefOffset + xrefTail.byteLength);
	let at = 0;
	for (const part of [base, objHeader, payload, objFooter, xrefTail]) {
		out.set(part, at);
		at += part.byteLength;
	}
	return out;
}
				const bin = atob(baseB64);
				const base = new Uint8Array(bin.length);
				for (let i = 0; i < bin.length; i++) base[i] = bin.charCodeAt(i);
				const bytes = expandPdfToThreeMb(base);
				const file = new File([bytes], 'agreement-3mb.pdf', {type: 'application/pdf'});
				const input = document.querySelector('[data-action="pathway-two"] input[type="file"]');
				const dt = new DataTransfer();
				dt.items.add(file);
				input.files = dt.files;
				input.dispatchEvent(new Event('change', {bubbles: true}));
			}, basePdfB64);

			await page.waitFor(
				'Boolean(document.querySelector(".rapier-signature-p2-dock") && !document.querySelector(".rapier-signature-p2-dock").hidden && document.querySelector(".rapier-signature-p2-dock .rapier-signature-controls") && !document.querySelector(".rapier-signature-p2-dock .rapier-signature-controls").hidden)',
				{timeout: 20_000, label: '3 MB PDF make-link controls visible'},
			);

			const ckReqStart = cloudkit.requests.length;
			await page.evalFn(() => { document.querySelector('[data-action="make-pathway-two-link"]').click(); });
			await page.waitFor('Boolean(document.querySelector("[data-role=signing-link-url]")?.textContent?.includes("#p2="))', {timeout: 60_000, label: 'MAKE LINK completed'});

			assert.deepEqual(senderNet.log.aborted, []);

			const {clientLink, statusLink} = await page.evalFn(() => ({
				clientLink: document.querySelector('[data-role=signing-link-url]').textContent.trim(),
				statusLink: document.querySelector('[data-role=status-link-url]').textContent.trim(),
			}));
			const parsedClient = await parseSignatureLinkFragment(new URL(clientLink).hash);
			assert.equal(parsedClient.provider, 'icloud');

			const privateZone = cloudkit.zoneState('RapierNotes', '_apple_web_sender');
			assert.ok(privateZone);
			for (const rec of privateZone.records.values()) {
				if (rec.deleted) continue;
				assert.equal(rec.fields?.asset, undefined);
				assert.equal(rec.fields?.data?.type, 'BYTES');
			}
			const privateStore = [...cloudkit.storeView('_apple_web_sender').values()];
			const savedOrig = privateStore.find(r => r.path === `${APPLE_PRIVATE_FOLDER}/${parsedClient.id}/agreement-3mb.pdf`);
			assert.ok(savedOrig);
			assert.equal(Buffer.compare(Buffer.from(savedOrig.bytes), Buffer.from(pdfBytes)), 0);
			assert.ok(privateStore.some(r => r.path === `${APPLE_PRIVATE_FOLDER}/${parsedClient.id}/meta.json`));

			const pubHeadName = publicRecordNameForId(parsedClient.id);
			const pubHead = cloudkit.publicRecords().get(pubHeadName);
			assert.ok(pubHead);
			assert.equal(pubHead.fields?.docAsset, undefined);
			assert.equal(pubHead.fields?.data?.type, 'BYTES');
			const docSize = Number(pubHead.fields?.docSize?.value || 0);
			const docHash = String(pubHead.fields?.docHash?.value || '');
			assert.ok(docSize > 3 * 1024 * 1024);
			const expectedPublicChunks = chunkCount(docSize) - 1;
			assert.ok(expectedPublicChunks >= 5);
			for (let i = 1; i <= expectedPublicChunks; i++) {
				const cRec = cloudkit.publicRecords().get(chunkName(pubHeadName, docHash, i));
				assert.ok(cRec);
				assert.equal(cRec.fields?.data?.type, 'BYTES');
			}
			assert.equal(cloudkit.publicRecords().size, 1 + expectedPublicChunks);

			const makeReqs = cloudkit.requests.slice(ckReqStart);
			assert.equal(makeReqs.some(r => r.pathname.endsWith('/assets/upload')), false);
			const publicModifyBodies = makeReqs
				.filter(r => r.pathname.endsWith('/public/records/modify'))
				.map(r => JSON.parse(new TextDecoder().decode(r.body)));
			const createdPublicNames = publicModifyBodies.flatMap(b => (b.operations || []).filter(op => op.operationType === 'create').map(op => op.record.recordName));
			const headCreateIdx = createdPublicNames.indexOf(pubHeadName);
			const firstChunkIdx = createdPublicNames.indexOf(chunkName(pubHeadName, docHash, 1));
			assert.ok(firstChunkIdx >= 0 && headCreateIdx > firstChunkIdx);

			const signerNet = createNetworkInterceptor({cloudkit, doorEnv, dataView: ''});
			const signerProfile = `/tmp/test-sig-apple-signer-${process.pid}-${Date.now()}`;
			const signerBrowser = await launch(signerProfile);
			try {
				const signerPage = await openPage(signerBrowser, null, null);
				try {
					await signerPage.send('Emulation.setDeviceMetricsOverride', {width: 390, height: 844, deviceScaleFactor: 2, mobile: true});
					await signerPage.send('Fetch.enable', {patterns: [{urlPattern: '*'}]});
					signerNet.attach(signerPage);

					const signerCkStart = cloudkit.requests.length;
					await signerPage.send('Page.navigate', {url: clientLink});
					await signerPage.waitFor('globalThis.__READY__ === true && document.querySelectorAll(".rapier-signature-box").length > 0', {timeout: 60_000, label: 'signer loaded 3 MB PDF'});

					await signerPage.evalFn(async () => {
						for (let guard = 0; guard < 10; guard++) {
							const doneBtn = document.querySelector('[data-action="signature-done"]');
							if (doneBtn?.dataset.state === 'done') break;
							if (!_rapierSignaturePart?.isPadOpen()) doneBtn.click();
							await new Promise(r => setTimeout(r, 30));
							const pad = document.querySelector('.rapier-signature-sheet-pad');
							pad.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', bubbles: true}));
							document.querySelector('[data-action="signature-place"]').click();
							await new Promise(r => setTimeout(r, 30));
						}
						document.querySelector('[data-action="signature-done"]').click();
					});
					await signerPage.waitFor('document.querySelector(".rapier-signature-status-state")?.textContent === "Signed"', {timeout: 45_000, label: 'signer completed signing'});

					assert.equal(signerNet.log.appleSignIns, 0);
					assert.deepEqual(signerNet.log.aborted, []);
					assert.ok(signerNet.log.cloudkitUrls.length >= 2);
					for (const u of signerNet.log.cloudkitUrls) {
						assert.equal(new URL(u).searchParams.has('ckWebAuthToken'), false);
					}
					for (const r of cloudkit.requests.slice(signerCkStart)) {
						assert.equal(new URL(r.url).searchParams.has('ckWebAuthToken'), false);
					}
				} finally {
					await signerPage.close();
				}
			} finally {
				signerBrowser.proc.kill('SIGKILL');
				await rm(signerProfile, {recursive: true, force: true}).catch(() => {});
			}

			await page.send('Page.navigate', {url: 'about:blank'});
			await new Promise(r => setTimeout(r, 150));
			await page.send('Page.navigate', {url: statusLink});
			await page.waitFor('document.querySelector(".rapier-signature-status-state")?.textContent === "Signed"', {timeout: 60_000, label: 'sender status reads Signed'});

			assert.deepEqual(senderNet.log.aborted, []);
			assert.equal(cloudkit.publicRecords().size, 0);

			const privateAfter = [...cloudkit.storeView('_apple_web_sender').values()];
			const savedSigned = privateAfter.find(r => r.path === `${APPLE_PRIVATE_FOLDER}/${parsedClient.id}/agreement-3mb-signed.pdf`);
			assert.ok(savedSigned);
			assert.ok(savedSigned.bytes.byteLength > pdfBytes.byteLength);
			assert.equal(Buffer.compare(Buffer.from(savedSigned.bytes.subarray(0, pdfBytes.byteLength)), Buffer.from(pdfBytes)), 0);
			const info = await readPdfInfoFields(savedSigned.bytes);
			assert.equal(info.DocumentSHA256, pdfSha);
			assert.ok(info.SigningDate);
			assert.ok(CHUNK_BYTES === 512 * 1024);
		} finally {
			await page.close();
		}
	} finally {
		senderBrowser.proc.kill('SIGKILL');
		await rm(senderProfile, {recursive: true, force: true}).catch(() => {});
	}
});

test('when Rapier Sync is already signed in with iCloud, signing uses that sign-in with no second Apple step', {timeout: 90_000}, async t => {
	const db = createFakeD1();
	const doorEnv = {
		SIGNATURE_DB: db,
		ASSETS: {fetch: async () => new Response('Not found', {status: 404})},
	};
	const cloudkit = createICloudFake({
		containerId: APPLE_PUBLIC_CONFIG.containerId,
		apiToken: APPLE_PUBLIC_CONFIG.apiToken,
		environment: APPLE_PUBLIC_CONFIG.environment,
	});
	const dev = owned('sig-apple-sync-reused');
	t.after(async () => { await dev.folder.close(); });
	const session = createProviderSession({
		folder: dev.folder,
		provider: 'icloud',
		fetch: cloudkit.fetch,
		pendingStorage: pendingStorage(),
		registrations: OTHER_SYNC,
		listed: listProviders(OTHER_SYNC),
		environment: {url: 'https://rapier.website/notes'},
		device: createRememberedDevice({storage: memoryDevice()}),
	});
	const signInUrl = await session.beginSignIn();
	const cb = new URL(cloudkit.consent(signInUrl, {userRecordName: '_sync_already_user'}));
	await session.finishSignIn(cb.search, cb.origin + cb.pathname);
	const syncTarget = await session.icloudSignatureTarget();
	const syncTargetJson = JSON.stringify({
		provider: 'icloud',
		containerId: syncTarget.containerId,
		apiToken: syncTarget.apiToken,
		environment: syncTarget.environment,
		webAuthToken: syncTarget.webAuthToken,
		userRecordName: syncTarget.userRecordName,
	});

	const net = createNetworkInterceptor({
		cloudkit,
		doorEnv,
		userRecordName: '_sync_already_user',
		getSyncTargetJson: () => syncTargetJson,
	});
	const profile = `/tmp/test-sig-apple-syncreuse-${process.pid}-${Date.now()}`;
	const browser = await launch(profile);
	try {
		const page = await openPage(browser, null, null);
		try {
			await page.send('Emulation.setDeviceMetricsOverride', {width: 390, height: 844, deviceScaleFactor: 2, mobile: true});
			await page.send('Fetch.enable', {patterns: [{urlPattern: '*'}]});
			net.attach(page);

			await page.send('Page.navigate', {url: 'https://rapier.website/signature'});
			await page.waitFor('globalThis.__READY__ === true && _rapierSignaturePart?.isOpen()', {timeout: 45_000});

			await page.evalFn(() => { document.querySelector('[data-action="send-for-signing"]').click(); });
			await page.waitFor('Boolean(document.querySelector(".rapier-signature-send-source") && !document.querySelector(".rapier-signature-send-source").hidden)', {timeout: 5_000, label: 'skips Apple sign-in step when Sync is already signed in'});

			assert.equal(net.log.appleSignIns, 0);
			assert.equal(net.log.notesLoads, 0);

			await page.evalFn(async () => {
				document.querySelector('[data-action="pathway-one"]').click();
				await new Promise(r => setTimeout(r, 60));
				const ed = document.querySelector('.rapier-signature-editor');
				ed.value = '# Consulting Scope\n\nApproved below.\n\n~~~rapier-signature id=sig-1 label="Client"\n~~~\n';
				ed.dispatchEvent(new Event('input', {bubbles: true}));
				document.querySelector('[data-action="signature-preview"]').click();
			});
			await page.waitFor(
				'Boolean(document.querySelector(".rapier-signature-p2-dock") && !document.querySelector(".rapier-signature-p2-dock").hidden && document.querySelector(".rapier-signature-p2-dock .rapier-signature-controls") && !document.querySelector(".rapier-signature-p2-dock .rapier-signature-controls").hidden)',
				{timeout: 10_000},
			);

			await page.evalFn(() => { document.querySelector('[data-action="make-pathway-two-link"]').click(); });
			await page.waitFor('Boolean(document.querySelector("[data-role=signing-link-url]")?.textContent?.includes("#p2="))', {timeout: 45_000, label: 'MAKE LINK succeeds using Sync iCloud sign-in'});

			assert.equal(net.log.appleSignIns, 0);
			assert.deepEqual(net.log.aborted, []);

			const clientLink = await page.evalFn(() => document.querySelector('[data-role=signing-link-url]').textContent.trim());
			const parsed = await parseSignatureLinkFragment(new URL(clientLink).hash);
			const privateFiles = [...cloudkit.storeView('_sync_already_user').values()].map(r => r.path);
			assert.ok(privateFiles.some(p => p.startsWith(`${APPLE_PRIVATE_FOLDER}/${parsed.id}/`) && p.endsWith('.md')));
			assert.ok(privateFiles.includes(`${APPLE_PRIVATE_FOLDER}/${parsed.id}/meta.json`));
			const pubHead = cloudkit.publicRecords().get(publicRecordNameForId(parsed.id));
			assert.ok(pubHead);
			assert.equal(pubHead.fields?.data?.type, 'BYTES');
			assert.equal(pubHead.fields?.docAsset, undefined);
		} finally {
			await page.close();
		}
	} finally {
		browser.proc.kill('SIGKILL');
		await rm(profile, {recursive: true, force: true}).catch(() => {});
	}
});

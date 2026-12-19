// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {existsSync, statSync} from 'node:fs';
import {readFile, rm} from 'node:fs/promises';
import {dirname, extname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {launch, openPage} from './witness.mjs';
import {makePathwayOneLinks} from '../signature/links.mjs';
import {OTHER_SYNC} from '../notes/sync-config.mjs';
import {listProviders} from '../notes/cloud-providers.mjs';
import {createProviderSession} from '../notes/sync-provider-session.mjs';
import {createRememberedDevice} from '../notes/sync-device.mjs';
import {owned, memoryDevice, pendingStorage} from './witnesses/_notes-rig.mjs';
import {createICloudFake} from './witnesses/_icloud-cloudkit-fake.mjs';
import {receiveSignatureLinks} from '../signature-links-server.mjs';
import {APPLE_PUBLIC_CONFIG, createAppleRateLimiter, sendAppleSigningLink} from '../signature/apple.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MIME = {'.html':'text/html; charset=utf-8','.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.json':'application/json','.woff2':'font/woff2','.ttf':'font/ttf','.svg':'image/svg+xml'};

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

function harnessHtml({dataView = ''}) {
	const viewAttr = dataView ? ` data-view="${dataView}"` : '';
	return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<link rel="stylesheet" href="/shell/fonts/fonts.css">
<link rel="stylesheet" href="/spec/markdown-style.css">
<link rel="stylesheet" href="/editor/styles/rapier-app.css">
<link rel="stylesheet" href="/editor/styles/rapier-editor.css">
<link rel="stylesheet" href="/editor/styles/rapier-source.css">
<link rel="stylesheet" href="/editor/styles/rapier-signature.css">
</head><body>
<div id="rapier-document"${viewAttr}></div><div id="toast-root"></div><div id="sr-live"></div>
<script>
const origFetch = window.fetch.bind(window);
window.fetch = async (input, init = {}) => {
	const url = typeof input === 'string' ? input : (input && input.url) || String(input);
	if (url.startsWith('https://api.apple-cloudkit.com/') || url.startsWith('https://cvws.icloud-content.com/') || url.includes('-contentws.icloud.com/')) {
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
		const proxyRes = await origFetch('/__ck-proxy', {
			method: 'POST',
			headers: {'content-type': 'application/json'},
			body: JSON.stringify({url, method: (init && init.method) || 'GET', headers, bodyB64}),
		});
		const out = await proxyRes.json();
		const raw = Uint8Array.from(atob(out.bodyB64 || ''), c => c.charCodeAt(0));
		return new Response(raw, {status: out.status, headers: out.headers || {}});
	}
	return origFetch(input, init);
};
globalThis.__modeSelectorCalls = 0;
var _rapierSignaturePart = null, _rapierNotesSyncUi = null;
function _rapierPartAvailable() { return true; }
function _rapierPartWait() { return Promise.resolve(true); }
function _rapierPartReady() { return Promise.resolve(true); }
function showToast() {}
function _rapierErrorWords(e, f) { return (e && e.message) || f || 'Error'; }
function _rapierCreateModeSelector() {
	globalThis.__modeSelectorCalls++;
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

test('signer opening #s= or #p2= sees the document and the pen with no mode selector, while sender still sees the mode selector', {timeout: 60_000}, async t => {
	const db = createFakeD1();
	const doorEnv = {SIGNATURE_DB: db};
	const cloudkit = createICloudFake({
		containerId: APPLE_PUBLIC_CONFIG.containerId,
		apiToken: APPLE_PUBLIC_CONFIG.apiToken,
		environment: APPLE_PUBLIC_CONFIG.environment,
	});
	const dev = owned('sig-signer-head');
	t.after(async () => { await dev.folder.close(); });
	const session = createProviderSession({
		folder: dev.folder,
		provider: 'icloud',
		fetch: cloudkit.fetch,
		pendingStorage: pendingStorage(),
		registrations: OTHER_SYNC,
		listed: listProviders(OTHER_SYNC),
		environment: {url: 'https://rapier.website/signature'},
		device: createRememberedDevice({storage: memoryDevice()}),
	});
	const signInUrl = await session.beginSignIn();
	const cb = new URL(cloudkit.consent(signInUrl, {userRecordName: '_sender_head'}));
	await session.finishSignIn(cb.search, cb.origin + cb.pathname);
	const target = await session.icloudSignatureTarget();

	const combinedFetch = async (input, init = {}) => {
		const raw = String(input);
		const url = raw.startsWith('/') ? new URL(raw, 'https://rapier.website') : new URL(raw);
		if (url.origin === 'https://api.apple-cloudkit.com' || url.origin === 'https://cvws.icloud-content.com' || /^p[0-9]+-contentws\.icloud\.com$/.test(url.hostname)) {
			return cloudkit.fetch(url.href, init);
		}
		if (url.pathname.startsWith('/signature/s/')) {
			const headers = new Headers(init.headers);
			headers.set('cf-connecting-ip', '203.0.113.11');
			return await receiveSignatureLinks(new Request(url.href, {...init, headers}), doorEnv, null);
		}
		throw new Error('Unexpected fetch: ' + url.href);
	};

	const server = createServer(async (req, res) => {
		const u = new URL(req.url, 'http://127.0.0.1');
		if (u.pathname === '/__signer.html') {
			res.writeHead(200, {'content-type': MIME['.html']});
			return res.end(harnessHtml({dataView: ''}));
		}
		if (u.pathname === '/__sender.html') {
			res.writeHead(200, {'content-type': MIME['.html']});
			return res.end(harnessHtml({dataView: 'signature'}));
		}
		if (u.pathname.startsWith('/signature/s/')) {
			const chunks = [];
			for await (const c of req) chunks.push(c);
			const bodyBuf = Buffer.concat(chunks);
			const doorReq = new Request(`https://rapier.website${u.pathname}${u.search}`, {
				method: req.method,
				headers: {'content-type': req.headers['content-type'] || 'application/json', 'cf-connecting-ip': '203.0.113.11'},
				...(bodyBuf.length ? {body: bodyBuf} : {}),
			});
			const doorRes = await receiveSignatureLinks(doorReq, doorEnv, null);
			const outBuf = Buffer.from(await doorRes.arrayBuffer());
			res.writeHead(doorRes.status, {'content-type': doorRes.headers.get('content-type') || 'application/json'});
			return res.end(outBuf);
		}
		if (u.pathname === '/__ck-proxy' && req.method === 'POST') {
			const chunks = [];
			for await (const c of req) chunks.push(c);
			const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
			const bodyBytes = payload.bodyB64 ? Buffer.from(payload.bodyB64, 'base64') : undefined;
			const ckRes = await cloudkit.fetch(payload.url, {
				method: payload.method,
				headers: payload.headers,
				...(bodyBytes && bodyBytes.length ? {body: new Uint8Array(bodyBytes)} : {}),
			});
			const ab = Buffer.from(await ckRes.arrayBuffer());
			const headers = {};
			for (const [k, v] of ckRes.headers.entries()) headers[k] = v;
			res.writeHead(200, {'content-type': 'application/json'});
			return res.end(JSON.stringify({status: ckRes.status, headers, bodyB64: ab.toString('base64')}));
		}
		const f = join(ROOT, u.pathname);
		if (!existsSync(f) || statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
		res.writeHead(200, {'content-type': MIME[extname(f)] || 'application/octet-stream'});
		res.end(await readFile(f));
	}).listen(0, '127.0.0.1');
	await new Promise(r => server.once('listening', r));
	const origin = `http://127.0.0.1:${server.address().port}`;

	const p1 = await makePathwayOneLinks({
		baseUrl: `${origin}/__signer.html`,
		markdown: '# Engagement Letter\n\nPlease sign below.\n\n~~~rapier-signature id=sig-1 label="Client signature"\n~~~\n',
	});
	const p2 = await sendAppleSigningLink({
		target,
		kind: 'markdown',
		filename: 'lease.md',
		markdown: '# Lease Addendum\n\nTenant signature:\n\n~~~rapier-signature id=sig-1 label="Tenant"\n~~~\n',
		boxes: [{id: 'sig-1', label: 'Tenant', viewW: 320, viewH: 110, widthPct: 60, offsetPct: 0}],
		baseUrl: `${origin}/__signer.html`,
		doorOrigin: 'https://rapier.website',
		fetch: combinedFetch,
		rateLimiter: createAppleRateLimiter({minIntervalMs: 0}),
	});

	const profile = `/tmp/test-sig-signer-head-${process.pid}-${Date.now()}`;
	const browser = await launch(profile);
	try {
		const page = await openPage(browser, null, null);
		try {
			await page.send('Emulation.setDeviceMetricsOverride', {width: 390, height: 844, deviceScaleFactor: 2, mobile: true});

			const navBlankThen = async url => {
				const b = page.once('Page.loadEventFired', 15_000);
				await page.send('Page.navigate', {url: 'about:blank'});
				await b;
				const l = page.once('Page.loadEventFired', 15_000);
				await page.send('Page.navigate', {url});
				await l;
				await page.waitFor('globalThis.__READY__ === true && _rapierSignaturePart?.isOpen()', {timeout: 15_000});
			};

			await navBlankThen(p1.clientLink);
			const s1 = await page.evalFn(() => {
				const root = document.querySelector('.rapier-signature-view');
				const doc = root.querySelector('.rapier-signature-doc');
				const box = root.querySelector('.rapier-signature-box');
				box.click();
				const padWrap = root.querySelector('.rapier-signature-sheet-wrap');
				return {
					calls: globalThis.__modeSelectorCalls,
					modeRowInDom: !!root.querySelector('.settings-mode-row, .mode-switch'),
					headHidden: root.querySelector('.rapier-signature-head').hidden,
					topBarHidden: root.querySelector('.rapier-signature-topbar').hidden,
					docText: doc?.textContent || '',
					docVisible: !!doc && doc.offsetParent !== null,
					padOpen: !!padWrap && !padWrap.hidden,
				};
			});
			assert.equal(s1.calls, 0, 'signer #s= never calls _rapierCreateModeSelector');
			assert.equal(s1.modeRowInDom, false, 'signer #s= mounts zero mode selector in DOM');
			assert.equal(s1.headHidden, true, 'signer #s= hides head');
			assert.equal(s1.topBarHidden, true, 'signer #s= hides sender topbar');
			assert.equal(s1.docVisible, true, 'signer #s= sees document');
			assert.match(s1.docText, /Engagement Letter/);
			assert.equal(s1.padOpen, true, 'signer #s= sees the pen pad when tapping the signature box');

			await navBlankThen(p2.clientLink);
			await page.waitFor("Boolean(document.querySelector('.rapier-signature-doc')?.textContent?.includes('Lease Addendum'))", {timeout: 15_000});
			const s2 = await page.evalFn(() => {
				const root = document.querySelector('.rapier-signature-view');
				root.querySelector('.rapier-signature-box').click();
				return {
					calls: globalThis.__modeSelectorCalls,
					modeRowInDom: !!root.querySelector('.settings-mode-row, .mode-switch'),
					headHidden: root.querySelector('.rapier-signature-head').hidden,
					padOpen: !root.querySelector('.rapier-signature-sheet-wrap').hidden,
				};
			});
			assert.equal(s2.calls, 0, 'signer #p2= never calls _rapierCreateModeSelector');
			assert.equal(s2.modeRowInDom, false, 'signer #p2= mounts zero mode selector in DOM');
			assert.equal(s2.headHidden, true, 'signer #p2= hides head');
			assert.equal(s2.padOpen, true, 'signer #p2= opens the pen pad');

			await navBlankThen(`${origin}/__signer.html#s=broken-fragment`);
			const sBroken = await page.evalFn(() => {
				const root = document.querySelector('.rapier-signature-view');
				return {
					calls: globalThis.__modeSelectorCalls,
					modeRowInDom: !!root.querySelector('.settings-mode-row, .mode-switch'),
					headHidden: root.querySelector('.rapier-signature-head').hidden,
				};
			});
			assert.equal(sBroken.calls, 0, 'invalid signer link never calls _rapierCreateModeSelector');
			assert.equal(sBroken.modeRowInDom, false, 'invalid signer link mounts zero mode selector');
			assert.equal(sBroken.headHidden, true, 'invalid signer link keeps head hidden');

			await navBlankThen(`${origin}/__sender.html`);
			const sender = await page.evalFn(() => {
				const root = document.querySelector('.rapier-signature-view');
				const modeRow = root.querySelector('.rapier-signature-head .settings-mode-row');
				const rect = modeRow?.getBoundingClientRect();
				return {
					calls: globalThis.__modeSelectorCalls,
					headHidden: root.querySelector('.rapier-signature-head').hidden,
					hasModeRow: !!modeRow,
					visible: !!modeRow && modeRow.offsetParent !== null && rect.width > 100 && rect.height > 20,
					labels: modeRow ? [...modeRow.querySelectorAll('.mode-switch__btn')].map(b => b.textContent) : [],
				};
			});
			assert.equal(sender.calls, 1, 'sender calls _rapierCreateModeSelector once');
			assert.equal(sender.headHidden, false, 'sender head is visible');
			assert.equal(sender.hasModeRow, true, 'sender has mode selector in head');
			assert.equal(sender.visible, true, 'sender mode selector is visible on screen');
			assert.deepEqual(sender.labels, ['DOCS', 'NOTES', 'DRAW', 'SIGN', 'JPEG XL']);
		} finally {
			await page.close();
		}
	} finally {
		browser.proc.kill('SIGKILL');
		server.close();
		await rm(profile, {recursive: true, force: true}).catch(() => {});
	}
});

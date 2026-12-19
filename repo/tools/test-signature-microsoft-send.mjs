// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFileSync, existsSync, statSync} from 'node:fs';
import {readFile, rm} from 'node:fs/promises';
import {dirname, extname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {launch, openPage} from './witness.mjs';
import {createOneDriveSigningFake} from './witnesses/_onedrive-signing-fake.mjs';
import doorWorker from '../door-worker.js';
import {MICROSOFT_SIGNING_FOLDER} from '../signature/microsoft.mjs';
import {parseSignatureLinkFragment} from '../signature/links.mjs';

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
				async first() { const row = sqlite.prepare(sql).get(...this._params); return row === undefined ? null : row; },
				async run() { const info = sqlite.prepare(sql).run(...this._params); return {success: true, meta: {changes: Number(info.changes || 0)}}; },
			};
		},
	};
}

function harnessHtml({as, targetJson, shareJson}) {
	const signedIn = as === 'status';
	return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<link rel="stylesheet" href="/shell/fonts/fonts.css">
<link rel="stylesheet" href="/spec/markdown-style.css">
<link rel="stylesheet" href="/editor/styles/rapier-app.css">
<link rel="stylesheet" href="/editor/styles/rapier-editor.css">
<link rel="stylesheet" href="/editor/styles/rapier-source.css">
<link rel="stylesheet" href="/editor/styles/rapier-signature.css">
</head><body>
<div id="rapier-document"${as === 'sender' ? ' data-view="signature"' : ''}></div><div id="toast-root"></div><div id="sr-live"></div>
<script>
const origFetch = window.fetch.bind(window);
const WHO = ${JSON.stringify(as || 'signer')};
window.fetch = async (input, init = {}) => {
	const url = typeof input === 'string' ? input : (input && input.url) || String(input);
	if (/^https:\\/\\/[^/]*(microsoft|onedrive|microsoftonline|live)\\.com\\//.test(url)) {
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
		if (init && init.headers) for (const [k, v] of new Headers(init.headers).entries()) headers[k] = v;
		const proxyRes = await origFetch('/__store-proxy', {
			method: 'POST',
			headers: {'content-type': 'application/json'},
			body: JSON.stringify({who: WHO, url, method: (init && init.method) || 'GET', headers, bodyB64}),
		});
		const out = await proxyRes.json();
		const raw = Uint8Array.from(atob(out.bodyB64 || ''), c => c.charCodeAt(0));
		return new Response(raw, {status: out.status, headers: out.headers || {}});
	}
	return origFetch(input, init);
};
${signedIn ? `globalThis.__rapierSignatureOneDriveTarget = ${targetJson};
globalThis.__rapierSignatureOneDriveShare = ${shareJson};` : ''}
var _rapierSignaturePart = null, _rapierNotesSyncUi = null;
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

test('Microsoft is the website\'s sender: send, the signer signs with no account, and the sender picks the signed PDF up', {timeout: 120_000}, async t => {
	const view = readFileSync(join(ROOT, 'signature/view.js'), 'utf8');
	assert.ok(view.includes('const MICROSOFT_SENDING = true'), 'Microsoft sending is on');

	const db = createFakeD1();
	const doorEnv = {SIGNATURE_DB: db, ASSETS: {fetch: async () => new Response('not found', {status: 404})}};
	const onedrive = createOneDriveSigningFake();
	const token = onedrive.signIn('sender');
	const targetJson = JSON.stringify({accessToken: token});
	const shareJson = JSON.stringify({accessToken: onedrive.widen(token)});
	const storeCalls = [], doorCalls = [];

	const server = createServer(async (req, res) => {
		const u = new URL(req.url, 'http://127.0.0.1');
		if (u.pathname === '/__sig.html') {
			res.writeHead(200, {'content-type': MIME['.html']});
			return res.end(harnessHtml({as: u.searchParams.get('as'), targetJson, shareJson}));
		}
		if (u.pathname.startsWith('/signature/s/')) {
			const chunks = [];
			for await (const c of req) chunks.push(c);
			const bodyBuf = Buffer.concat(chunks);
			doorCalls.push({method: req.method, path: u.pathname, auth: Boolean(req.headers.authorization), sender: Boolean(req.headers['x-rapier-sender'])});
			const doorReq = new Request(`https://rapier.website${u.pathname}${u.search}`, {
				method: req.method,
				headers: {'content-type': req.headers['content-type'] || 'application/json', 'cf-connecting-ip': '203.0.113.12',
					...(req.headers['x-rapier-sender'] ? {'x-rapier-sender': req.headers['x-rapier-sender']} : {})},
				...(bodyBuf.length ? {body: bodyBuf} : {}),
			});
			const doorRes = await doorWorker.fetch(doorReq, doorEnv, {waitUntil() {}, passThroughOnException() {}});
			const outBuf = Buffer.from(await doorRes.arrayBuffer());
			res.writeHead(doorRes.status, {'content-type': doorRes.headers.get('content-type') || 'application/json'});
			return res.end(outBuf);
		}
		if (u.pathname === '/__store-proxy' && req.method === 'POST') {
			const chunks = [];
			for await (const c of req) chunks.push(c);
			const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
			storeCalls.push({who: payload.who, origin: new URL(payload.url).origin, method: payload.method, auth: Object.keys(payload.headers || {}).some(k => k.toLowerCase() === 'authorization')});
			const bodyBytes = payload.bodyB64 ? Buffer.from(payload.bodyB64, 'base64') : undefined;
			let storeRes;
			try {
				storeRes = await onedrive.fetch(payload.url, {method: payload.method, headers: payload.headers, ...(bodyBytes && bodyBytes.length ? {body: new Uint8Array(bodyBytes)} : {})});
			} catch (err) {
				storeRes = new Response(JSON.stringify({error: String(err.message)}), {status: 599});
			}
			const ab = Buffer.from(await storeRes.arrayBuffer());
			const headers = {};
			for (const [k, v] of storeRes.headers.entries()) headers[k] = v;
			res.writeHead(200, {'content-type': 'application/json'});
			return res.end(JSON.stringify({status: storeRes.status, headers, bodyB64: ab.toString('base64')}));
		}
		const f = join(ROOT, u.pathname);
		if (!existsSync(f) || statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
		res.writeHead(200, {'content-type': MIME[extname(f)] || 'application/octet-stream'});
		res.end(await readFile(f));
	}).listen(0, '127.0.0.1');
	await new Promise(r => server.once('listening', r));
	const origin = `http://127.0.0.1:${server.address().port}`;
	const profile = `/tmp/test-sig-ms-send-${process.pid}-${Date.now()}`;
	const browser = await launch(profile);
	t.after(async () => {
		browser.proc.kill('SIGKILL');
		server.close();
		await rm(profile, {recursive: true, force: true}).catch(() => {});
	});
	const go = async (page, url) => {
		const blank = page.once('Page.loadEventFired', 15_000);
		await page.send('Page.navigate', {url: 'about:blank'});
		await blank;
		const loaded = page.once('Page.loadEventFired', 15_000);
		await page.send('Page.navigate', {url});
		await loaded;
		await page.waitFor('globalThis.__READY__ === true && _rapierSignaturePart?.isOpen()', {timeout: 15_000});
	};

	const sender = await openPage(browser, null, null);
	await sender.send('Emulation.setDeviceMetricsOverride', {width: 390, height: 844, deviceScaleFactor: 1, mobile: true});
	await go(sender, `${origin}/__sig.html?as=sender`);
	const step = await sender.evalFn(async () => {
		document.querySelector('[data-action="send-for-signing"]').click();
		await new Promise(r => setTimeout(r, 80));
		const ms = document.querySelector('[data-action="send-microsoft-signin"]');
		const panel = ms.closest('.rapier-signature-send');
		return {visible: !panel.hidden && ms.offsetParent !== null, disabled: ms.disabled, faded: ms.classList.contains('rapier-signature-faded'), text: ms.textContent.trim(), opacity: getComputedStyle(ms).opacity,
			apple: Boolean(document.querySelector('[data-action="send-apple-signin"]'))};
	});
	assert.deepEqual({...step, opacity: Number(step.opacity) > 0.9}, {visible: true, disabled: false, faded: false, text: 'SIGN IN WITH MICROSOFT', opacity: true, apple: true},
		'the send step offers Sign in with Microsoft, live');
	await sender.evalFn((target, share) => {
		globalThis.__rapierSignatureOneDriveTarget = target;
		globalThis.__rapierSignatureOneDriveShare = share;
		document.querySelector('[data-action="send-microsoft-signin"]').click();
	}, JSON.parse(targetJson), JSON.parse(shareJson));
	await sender.waitFor('!document.querySelector(".rapier-signature-send-source")?.hidden', {timeout: 10_000, label: 'what to send'});

	await sender.evalFn(async () => {
		document.querySelector('[data-action="pathway-one"]').click();
		await new Promise(r => setTimeout(r, 60));
		const ed = document.querySelector('.rapier-signature-editor');
		ed.value = '# Lease Addendum\n\nThe tenant keeps the garden.\n\n~~~rapier-signature id=sig-1 label="Tenant"\n~~~\n';
		ed.dispatchEvent(new Event('input', {bubbles: true}));
		document.querySelector('[data-action="signature-preview"]').click();
	});
	await sender.waitFor('!document.querySelector(".rapier-signature-p2-dock")?.hidden && !document.querySelector(".rapier-signature-p2-dock .rapier-signature-controls")?.hidden', {timeout: 10_000, label: 'make-link dock'});
	const privacy = await sender.evalFn(() => [...document.querySelectorAll('.rapier-signature-p2-dock .rapier-signature-note')].filter(n => !n.hidden).map(n => n.textContent).join(' '));
	assert.match(privacy, /OneDrive/, 'the dock says the file stays in the sender\'s OneDrive');
	await sender.evalFn(() => document.querySelector('[data-action="make-pathway-two-link"]').click());
	await sender.waitFor("Boolean(document.querySelector('.rapier-signature-p2-dock [data-role=signing-link-url]')?.textContent?.includes('#p2='))", {timeout: 20_000, label: 'signing link'});
	const clientLink = new URL(await sender.evalFn(() => document.querySelector('.rapier-signature-p2-dock [data-role=signing-link-url]').textContent.trim()));
	const parsed = await parseSignatureLinkFragment(clientLink.hash);
	assert.equal(parsed.provider, 'onedrive');
	assert.equal(parsed.role, 'sign');
	assert.equal(parsed.senderToken, null, 'the signing link carries no sender credential');
	assert.equal(clientLink.search, '', 'and opens a page with no sign-in');
	const sent = onedrive.files(token);
	assert.ok(sent.some(path => path.startsWith(MICROSOFT_SIGNING_FOLDER)), 'the document is in the sender\'s OneDrive: ' + JSON.stringify(sent));
	assert.ok(db.sqlite.prepare('SELECT id FROM signature_links WHERE id = ?').get(parsed.id), 'and the Door holds the link');
	const statusLink = await sender.evalFn(() => document.querySelector('.rapier-signature-p2-dock [data-role=status-link-url]')?.textContent.trim() || '');
	assert.ok(statusLink, 'the sender gets a status link too');
	await sender.close();

	storeCalls.length = 0; doorCalls.length = 0;
	const signer = await openPage(browser, null, null);
	await signer.send('Emulation.setDeviceMetricsOverride', {width: 390, height: 844, deviceScaleFactor: 1, mobile: true});
	await go(signer, clientLink.href);
	await signer.waitFor('_rapierSignaturePart?.flow() === "client-link" && _rapierSignaturePart?.boxes()?.length === 1', {timeout: 15_000, label: 'signer opens'});
	const seen = await signer.evalFn(() => ({
		doc: document.querySelector('.rapier-signature-doc')?.textContent || '',
		head: document.querySelector('.rapier-signature-head')?.hidden,
		signIns: [...document.querySelectorAll('.rapier-signature-microsoft, .rapier-cloudflare')].filter(el => !el.hidden && el.offsetParent !== null).length,
		files: [...document.querySelectorAll('input[type="file"]')].filter(el => !el.hidden && el.offsetParent !== null).length,
		account: Boolean(globalThis.__rapierSignatureOneDriveTarget || globalThis.__rapierSignatureOneDriveShare),
	}));
	assert.equal(seen.account, false, 'the signer\'s page holds no Microsoft account');
	assert.match(seen.doc, /Lease Addendum/, 'the signer reads the document');
	assert.equal(seen.head, true, 'with no sender header');
	assert.equal(seen.signIns, 0, 'no sign-in is offered');
	assert.equal(seen.files, 0, 'and nothing to pick or upload');
	await signer.evalFn(async () => {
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
	await signer.waitFor('document.querySelector(".rapier-signature-status-state")?.textContent === "Signed"', {timeout: 15_000, label: 'signed'});
	const signerNote = await signer.evalFn(() => ({
		note: [...document.querySelectorAll('.rapier-signature-status-note, .rapier-signature-note')].map(n => n.textContent).join(' '),
		alert: document.querySelector('.rapier-signature-alert:not([hidden])')?.textContent || '',
		download: !document.querySelector('[data-action="status-download"]')?.hidden,
	}));
	assert.match(signerNote.note, /Your signature was sent/, 'the signer is told the signature went: ' + JSON.stringify(signerNote));
	assert.equal(signerNote.download, false, 'and has nothing to download');
	assert.deepEqual(storeCalls.filter(c => c.who !== 'signer'), [], 'only the signer\'s page ran in this step');
	assert.ok(storeCalls.length > 0 && storeCalls.every(c => c.origin === 'https://api.onedrive.com' && c.method === 'GET' && !c.auth),
		'the signer only read the anonymous share, with no Authorization header: ' + JSON.stringify(storeCalls));
	const puts = doorCalls.filter(c => c.method === 'PUT');
	assert.equal(puts.length, 1, 'the signature goes to the Door once: ' + JSON.stringify(doorCalls));
	assert.equal(puts[0].path, '/signature/s/' + parsed.id);
	assert.equal(doorCalls.some(c => c.auth || c.sender), false, 'with no Authorization header and no sender credential');
	await signer.close();

	const before = new Set(onedrive.files(token));
	const status = await openPage(browser, null, null);
	await status.send('Emulation.setDeviceMetricsOverride', {width: 390, height: 844, deviceScaleFactor: 1, mobile: true});
	await go(status, `${origin}/__sig.html?as=status${new URL(statusLink).hash}`);
	await status.waitFor('document.querySelector(".rapier-signature-status-state")?.textContent === "Signed"', {timeout: 20_000, label: 'sender sees Signed'});
	const statusSeen = await status.evalFn(() => ({
		note: [...document.querySelectorAll('.rapier-signature-status-note, .rapier-signature-note')].map(n => n.textContent).join(' '),
		download: !document.querySelector('[data-action="status-download"]')?.hidden,
	}));
	assert.match(statusSeen.note, /Saved to your OneDrive/, 'the status says the signed copy is in OneDrive');
	assert.equal(statusSeen.download, true, 'and offers the signed PDF');
	const added = onedrive.files(token).filter(path => !before.has(path));
	const signedPdf = added.find(path => /-signed\.pdf$/.test(path)) || onedrive.files(token).find(path => /-signed\.pdf$/.test(path));
	assert.ok(signedPdf, 'the signed PDF is in the sender\'s OneDrive: ' + JSON.stringify(onedrive.files(token)));
	assert.equal(Buffer.from(onedrive.read(token, signedPdf).slice(0, 5)).toString('latin1'), '%PDF-', 'and it is a PDF');
	await status.close();
});

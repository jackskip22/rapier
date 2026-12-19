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
import {OTHER_SYNC} from '../notes/sync-config.mjs';
import {listProviders} from '../notes/cloud-providers.mjs';
import {createProviderSession} from '../notes/sync-provider-session.mjs';
import {createRememberedDevice} from '../notes/sync-device.mjs';
import {owned, memoryDevice, pendingStorage} from './witnesses/_notes-rig.mjs';
import {createICloudFake} from './witnesses/_icloud-cloudkit-fake.mjs';
import {receiveSignatureLinks} from '../signature-links-server.mjs';
import {APPLE_PUBLIC_CONFIG, MAX_APPLE_TTL_SECONDS, readAppleClientDocument} from '../signature/apple.mjs';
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

function harnessHtml(targetJson) {
	return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<link rel="stylesheet" href="/shell/fonts/fonts.css">
<link rel="stylesheet" href="/spec/markdown-style.css">
<link rel="stylesheet" href="/editor/styles/rapier-app.css">
<link rel="stylesheet" href="/editor/styles/rapier-editor.css">
<link rel="stylesheet" href="/editor/styles/rapier-source.css">
<link rel="stylesheet" href="/editor/styles/rapier-signature.css">
</head><body>
<div id="rapier-document" data-view="signature"></div><div id="toast-root"></div><div id="sr-live"></div>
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
globalThis.__rapierSignatureICloudTarget = ${targetJson};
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

test('make-link step has no expiry choices, no notify switch, and no email field, and its created link expires after seven days', {timeout: 60_000}, async t => {
	const db = createFakeD1();
	const doorEnv = {SIGNATURE_DB: db};
	const cloudkit = createICloudFake({
		containerId: APPLE_PUBLIC_CONFIG.containerId,
		apiToken: APPLE_PUBLIC_CONFIG.apiToken,
		environment: APPLE_PUBLIC_CONFIG.environment,
	});
	const dev = owned('sig-make-link-7d');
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
	const cb = new URL(cloudkit.consent(signInUrl, {userRecordName: '_sender_min'}));
	await session.finishSignIn(cb.search, cb.origin + cb.pathname);
	const target = await session.icloudSignatureTarget();

	const server = createServer(async (req, res) => {
		const u = new URL(req.url, 'http://127.0.0.1');
		if (u.pathname === '/__sig.html') {
			res.writeHead(200, {'content-type': MIME['.html']});
			return res.end(harnessHtml(JSON.stringify(target)));
		}
		if (u.pathname.startsWith('/signature/s/')) {
			const chunks = [];
			for await (const c of req) chunks.push(c);
			const bodyBuf = Buffer.concat(chunks);
			const doorReq = new Request(`https://rapier.website${u.pathname}${u.search}`, {
				method: req.method,
				headers: {'content-type': req.headers['content-type'] || 'application/json', 'cf-connecting-ip': '203.0.113.10'},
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
	const profile = `/tmp/test-sig-makelink-${process.pid}-${Date.now()}`;
	const browser = await launch(profile);
	try {
		const page = await openPage(browser, null, null);
		try {
			await page.send('Emulation.setDeviceMetricsOverride', {width: 390, height: 844, deviceScaleFactor: 2, mobile: true});
			const loaded = page.once('Page.loadEventFired', 15_000);
			await page.send('Page.navigate', {url: `${origin}/__sig.html`});
			await loaded;
			await page.waitFor('globalThis.__READY__ === true && _rapierSignaturePart?.isOpen()', {timeout: 10_000});

			await page.evalFn(async () => {
				document.querySelector('[data-action="send-for-signing"]').click();
				await new Promise(r => setTimeout(r, 60));
				document.querySelector('[data-action="pathway-one"]').click();
				await new Promise(r => setTimeout(r, 60));
				const ed = document.querySelector('.rapier-signature-editor');
				ed.value = '# Service Order\n\nScope: Backup verification.\n\n~~~rapier-signature id=sig-1 label="Client"\n~~~\n';
				ed.dispatchEvent(new Event('input', {bubbles: true}));
				document.querySelector('[data-action="signature-preview"]').click();
			});
			await page.waitFor('!document.querySelector(".rapier-signature-p2-dock")?.hidden && !document.querySelector(".rapier-signature-p2-dock .rapier-signature-controls")?.hidden', {timeout: 10_000});

			const uiInspect = await page.evalFn(() => {
				const root = document.querySelector('.rapier-signature-view');
				const dock = document.querySelector('.rapier-signature-p2-dock');
				return {
					expiryEls: root.querySelectorAll('.rapier-signature-expiry, .rapier-signature-expiry-btn, [data-expiry], [role="radiogroup"]').length,
					toggleEls: root.querySelectorAll('.rapier-signature-toggle, [data-action*="email"], [data-action*="push"]').length,
					emailInputs: root.querySelectorAll('input[type="email"], .rapier-signature-email-input').length,
					hasMakeBtn: !!dock.querySelector('[data-action="make-pathway-two-link"]:not([hidden])'),
					dockText: dock.textContent,
				};
			});

			assert.equal(uiInspect.expiryEls, 0, 'zero expiry controls in DOM');
			assert.equal(uiInspect.toggleEls, 0, 'zero notify switches in DOM');
			assert.equal(uiInspect.emailInputs, 0, 'zero email inputs in DOM');
			assert.equal(uiInspect.hasMakeBtn, true, 'MAKE LINK button is visible');
			for (const forbidden of ['1 DAY', '1 WEEK', '1 MONTH', 'EMAIL ME', 'TELL ME', 'Expires']) {
				assert.equal(uiInspect.dockText.includes(forbidden), false, `make-link dock says nothing about ${forbidden}`);
			}

			const viewJs = readFileSync(join(ROOT, 'signature/view.js'), 'utf8');
			for (const removed of [
				'buildExpiryControl',
				'EXPIRY_CHOICES',
				'1 DAY',
				'1 WEEK',
				'1 MONTH',
				'p2EmailEnabled',
				'p2EmailInput',
				'p2EmailToggle',
				'handleTogglePathwayTwoEmail',
				'checkPathwayTwoEmailStatus',
				'handleTogglePush',
				"EMAIL ME WHEN IT'S SIGNED",
				"TELL ME WHEN IT'S SIGNED",
			]) {
				assert.equal(viewJs.includes(removed), false, `signature/view.js must cut ${removed}`);
			}

			const lockNote = await page.evalFn(() => {
				const el = document.querySelector('.rapier-signature-p2-dock [data-role=link-lock-note]');
				return {text: el?.textContent, inCard: Boolean(el?.closest('.rapier-signature-links')), sendCard: Boolean(el?.parentElement.querySelector('[data-action=copy-signing-link]'))};
			});
			assert.deepEqual(lockNote, {text: 'Anyone with this link can open the document until it expires.', inCard: true, sendCard: true}, 'the signer card says the link is the only lock');

			const beforeClickMs = Date.now();
			await page.evalFn(() => {
				document.querySelector('[data-action="make-pathway-two-link"]').click();
			});
			await page.waitFor("Boolean(document.querySelector('[data-role=signing-link-url]')?.textContent?.includes('#p2='))", {timeout: 15_000});
			const afterClickMs = Date.now();

			const clientLink = await page.evalFn(() => document.querySelector('.rapier-signature-p2-dock [data-role=signing-link-url]').textContent.trim());
			const parsed = await parseSignatureLinkFragment(new URL(clientLink).hash);
			assert.equal(parsed.provider, 'icloud');
			assert.equal(MAX_APPLE_TTL_SECONDS, 7 * 86400, 'MAX_APPLE_TTL_SECONDS is 7 days');

			const slotRow = db.sqlite.prepare('SELECT created_at, expires_at FROM signature_links WHERE id = ?').get(parsed.id);
			assert.ok(slotRow, 'Door D1 signature_links row registered');
			const slotTtlSec = Number(slotRow.expires_at) - Number(slotRow.created_at);
			assert.ok(slotTtlSec === 7 * 86400 || slotTtlSec === 7 * 86400 * 1000, `Door slot expires in 7 days (got ${slotTtlSec})`);

			const sevenDaysMs = 7 * 86400 * 1000;
			const docBeforeExpiry = await readAppleClientDocument({
				id: parsed.id,
				key: parsed.key,
				fetch: cloudkit.fetch,
				now: () => beforeClickMs + sevenDaysMs - 2000,
			});
			assert.match(docBeforeExpiry.markdown, /Service Order/, 'link remains valid right up to 7 days');

			await assert.rejects(
				() => readAppleClientDocument({
					id: parsed.id,
					key: parsed.key,
					fetch: cloudkit.fetch,
					now: () => afterClickMs + sevenDaysMs + 2000,
				}),
				err => err?.code === 'expired',
				'link created by MAKE LINK expires after 7 days',
			);
		} finally {
			await page.close();
		}
	} finally {
		browser.proc.kill('SIGKILL');
		server.close();
		await rm(profile, {recursive: true, force: true}).catch(() => {});
	}
});

test('every provider path shows its link through the one link card that carries the lock note', () => {
	const view = readFileSync(join(ROOT, 'signature/view.js'), 'utf8');
	const callers = [...view.matchAll(/(\w+(?:\.\w+)*)\.setLinks\(/g)].map(m => m[1]);
	assert.deepEqual(callers, ['self.p2Links', 'self.p2Links'], 'Apple, Microsoft and Cloudflare all fill the same card');
	assert.equal((view.match(/setLinks\(/g) || []).length, 3, 'one definition and two callers');
	const card = view.slice(view.indexOf('function buildLinksOutputBox'), view.indexOf('function announce'));
	assert.ok(card.includes("'Anyone with this link can open the document until it expires.'"), 'the card carries the line');
	assert.ok(card.indexOf('link-lock-note') > 0 && card.includes('clientCard.append(clientTitle, clientUrl, clientActions, clientLock)'), 'the line sits in the signer card, shown whenever the card is');
	assert.equal(/p2Provider|pathway === 'cloudflare'/.test(card), false, 'the card never branches on provider');
});

// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile, rm} from 'node:fs/promises';
import {existsSync, statSync} from 'node:fs';
import {dirname, extname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {launch, openPage} from './witness.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MIME = {'.html':'text/html; charset=utf-8','.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.json':'application/json','.woff2':'font/woff2','.ttf':'font/ttf','.svg':'image/svg+xml'};

function harnessHtml() {
	return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<link rel="stylesheet" href="/shell/fonts/fonts.css">
<link rel="stylesheet" href="/spec/markdown-style.css">
<link rel="stylesheet" href="/editor/styles/rapier-app.css">
<link rel="stylesheet" href="/editor/styles/rapier-source.css">
<link rel="stylesheet" href="/editor/styles/rapier-editor.css">
<link rel="stylesheet" href="/editor/styles/rapier-signature.css">
</head><body><div id="rapier-document" data-view="signature"></div><div id="toast-root"></div><div id="sr-live"></div>
<script>
var _rapierSignaturePart = null;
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

test('CONTINUE in the send-for-signing top bar fits a 390 x 844 phone with nothing clipped in light and dark', {timeout: 60_000}, async () => {
	const server = createServer(async (req, res) => {
		const u = new URL(req.url, 'http://x');
		if (u.pathname === '/__sig.html') { res.writeHead(200, {'content-type': MIME['.html']}); return res.end(harnessHtml()); }
		const f = join(ROOT, u.pathname);
		if (!existsSync(f) || statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
		res.writeHead(200, {'content-type': MIME[extname(f)] || 'application/octet-stream'});
		res.end(await readFile(f));
	}).listen(0, '127.0.0.1');
	await new Promise(r => server.once('listening', r));
	const origin = `http://127.0.0.1:${server.address().port}`;
	const profile = `/tmp/test-sig-topbar-390-${process.pid}-${Date.now()}`;
	const browser = await launch(profile);
	try {
		const page = await openPage(browser, null, null);
		try {
			await page.send('Emulation.setDeviceMetricsOverride', {width: 390, height: 844, deviceScaleFactor: 3, mobile: true});
			for (const theme of ['light', 'dark']) {
				await page.send('Emulation.setEmulatedMedia', {features: [{name: 'prefers-color-scheme', value: theme}]});
				const loaded = page.once('Page.loadEventFired', 15_000);
				await page.send('Page.navigate', {url: `${origin}/__sig.html?theme=${theme}`});
				await loaded;
				await page.waitFor('globalThis.__READY__ === true && _rapierSignaturePart?.isOpen()', {timeout: 10_000, label: 'signing open'});

				const m = await page.evalFn(async t => {
					document.body.classList.toggle('light', t === 'light');
					document.documentElement.style.colorScheme = t;
					globalThis.__rapierSignatureICloudTarget = {apiToken: 'tok', webAuthToken: 'web'};
					document.querySelector('[data-action="send-for-signing"]').click();
					await new Promise(r => setTimeout(r, 60));
					document.querySelector('[data-action="pathway-one"]').click();
					await new Promise(r => setTimeout(r, 60));
					await document.fonts?.ready;
					const bar = document.querySelector('.rapier-signature-topbar');
					const groups = [...bar.querySelectorAll('.rapier-signature-topbar-group')];
					const btns = [...bar.querySelectorAll('button')].filter(b => !b.hidden);
					return {
						innerWidth: window.innerWidth,
						barClientWidth: bar.clientWidth,
						barScrollWidth: bar.scrollWidth,
						groups: groups.map(g => ({flexShrink: getComputedStyle(g).flexShrink})),
						buttons: btns.map(b => {
							const cs = getComputedStyle(b);
							return {
								text: b.textContent.trim(),
								rect: b.getBoundingClientRect().toJSON(),
								scrollWidth: b.scrollWidth,
								flexShrink: cs.flexShrink,
							};
						}),
					};
				}, theme);

				assert.equal(m.innerWidth, 390, `${theme}: viewport is 390 px wide`);
				assert.deepEqual(m.buttons.map(b => b.text), ['BACK', 'ADD SIGNATURE BOX', 'CONTINUE']);
				assert.ok(m.barScrollWidth <= m.barClientWidth, `${theme}: top bar does not overflow`);
				const [back, addBox, cont] = m.buttons;
				assert.ok(Math.abs(back.rect.top - cont.rect.top) <= 1 && Math.abs(addBox.rect.top - cont.rect.top) <= 1, `${theme}: single row`);
				assert.ok(back.rect.left >= 0 && cont.rect.right <= 390, `${theme}: CONTINUE fits inside 390 px (right=${cont.rect.right})`);
				assert.ok(addBox.rect.right <= cont.rect.left, `${theme}: buttons do not overlap`);
				for (const g of m.groups) assert.equal(g.flexShrink, '0', `${theme}: topbar group never flex-shrinks`);
				for (const b of m.buttons) {
					assert.equal(b.flexShrink, '0', `${theme}: ${b.text} refuses flex-shrink clipping`);
					assert.ok(b.scrollWidth <= Math.ceil(b.rect.width), `${theme}: ${b.text} label unclipped`);
				}
			}
		} finally {
			await page.close();
		}
	} finally {
		browser.proc.kill('SIGKILL');
		server.close();
		await rm(profile, {recursive: true, force: true}).catch(() => {});
	}
});

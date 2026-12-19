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
var _rapierSignaturePart = null;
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

test('every button across both signing pathways is a flat box and never computes an underline', {timeout: 60_000}, async () => {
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
	const profile = `/tmp/test-sig-buttons-${process.pid}-${Date.now()}`;
	const browser = await launch(profile);
	try {
		const page = await openPage(browser, null, null);
		try {
			await page.send('Emulation.setDeviceMetricsOverride', {width: 1280, height: 800, deviceScaleFactor: 2, mobile: false});

			const navFresh = async tag => {
				const loaded = page.once('Page.loadEventFired', 15_000);
				await page.send('Page.navigate', {url: `${origin}/__sig.html?s=${tag}`});
				await loaded;
				await page.waitFor('globalThis.__READY__ === true && _rapierSignaturePart?.isOpen()', {timeout: 10_000, label: 'signing open'});
				await page.key('Tab');
			};

			const checkAllSigningButtons = async stageName => {
				const violations = await page.evalFn(stage => {
					const root = document.querySelector('.rapier-signature-view');
					const els = [...root.querySelectorAll('button, [role="button"], .rapier-signature-pick')];
					const bad = [];
					const boxClasses = ['rapier-signature-choice', 'rapier-signature-pick', 'rapier-signature-nav-btn', 'rapier-signature-primary', 'rapier-signature-danger', 'rapier-signature-bar-btn', 'rapier-signature-bar-next', 'rapier-signature-sheet-btn'];
					for (const el of els) {
						const id = el.dataset.action || el.className || el.tagName;
						const rest = getComputedStyle(el);
						if (rest.textDecorationLine.includes('underline') || rest.textDecoration.includes('underline')) {
							bad.push(`${stage} [rest] ${id}: underlined (${rest.textDecorationLine})`);
						}
						if (rest.borderRadius !== '0px') bad.push(`${stage} [rest] ${id}: non-square radius ${rest.borderRadius}`);
						if (rest.borderTopWidth !== '0px' || rest.borderLeftWidth !== '0px') bad.push(`${stage} [rest] ${id}: border present`);
						if (rest.boxShadow !== 'none') bad.push(`${stage} [rest] ${id}: non-flat box-shadow ${rest.boxShadow}`);
						if (boxClasses.some(c => el.classList.contains(c)) && rest.backgroundColor === 'rgba(0, 0, 0, 0)') {
							bad.push(`${stage} [rest] ${id}: transparent background (not a flat box)`);
						}
						if (!el.disabled && el.offsetParent !== null) {
							el.focus();
							const foc = getComputedStyle(el);
							if (foc.textDecorationLine.includes('underline') || foc.textDecoration.includes('underline')) {
								bad.push(`${stage} [focus-visible] ${id}: underlined (${foc.textDecorationLine})`);
							}
							if (foc.boxShadow !== 'none') {
								bad.push(`${stage} [focus-visible] ${id}: box-shadow ${foc.boxShadow}`);
							}
						}
					}
					return {count: els.length, bad};
				}, stageName);
				assert.ok(violations.count > 0, `${stageName}: found buttons`);
				assert.deepEqual(violations.bad, [], `${stageName}: button style violations:\n${violations.bad.join('\n')}`);
			};

			await navFresh('choices');
			await checkAllSigningButtons('choices');

			await page.evalFn(() => {
				globalThis.__rapierSignatureICloudTarget = null;
				globalThis.__rapierSignatureOneDriveTarget = null;
				document.querySelector('[data-action="send-for-signing"]').click();
			});
			await page.key('Tab');
			await checkAllSigningButtons('send-signin');

			await navFresh('send-source');
			await page.evalFn(async () => {
				globalThis.__rapierSignatureICloudTarget = {apiToken: 'tok', webAuthToken: 'web'};
				document.querySelector('[data-action="send-for-signing"]').click();
				await new Promise(r => setTimeout(r, 60));
			});
			await page.key('Tab');
			await checkAllSigningButtons('send-source');

			await page.evalFn(async () => {
				document.querySelector('[data-action="pathway-one"]').click();
				await new Promise(r => setTimeout(r, 60));
				const ed = document.querySelector('.rapier-signature-editor');
				ed.value = '# Agreement\n\nSignature: __________\n';
				ed.dispatchEvent(new Event('input', {bubbles: true}));
			});
			await page.key('Tab');
			await checkAllSigningButtons('compose');

			await page.evalFn(async () => {
				document.querySelector('[data-action="signature-preview"]').click();
				await new Promise(r => setTimeout(r, 150));
			});
			await page.key('Tab');
			await checkAllSigningButtons('make-link');

			await navFresh('sign-own');
			await page.evalFn(async () => {
				const f = new File(['# Own Doc\n\n~~~rapier-signature id=sig-1 label="Sign"\n~~~\n'], 'own.md', {type: 'text/markdown'});
				const inp = document.querySelector('[data-action="sign-own"] input[type="file"]');
				const dt = new DataTransfer();
				dt.items.add(f);
				inp.files = dt.files;
				inp.dispatchEvent(new Event('change', {bubbles: true}));
				await new Promise(r => setTimeout(r, 150));
				document.querySelector('.rapier-signature-box')?.click();
				await new Promise(r => setTimeout(r, 60));
			});
			await page.key('Tab');
			await checkAllSigningButtons('sign-own-stage-and-pad');
		} finally {
			await page.close();
		}
	} finally {
		browser.proc.kill('SIGKILL');
		server.close();
		await rm(profile, {recursive: true, force: true}).catch(() => {});
	}
});

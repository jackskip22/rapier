// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import doorWorker, {SITE_PAGES, STANDALONE, doorMarkdown, llmsTxt, pageData} from '../door-worker.js';
import {focusRings} from './check-focus-rings.mjs';
import {seoSection} from './seo-page.mjs';
import {QUALITIES, STYLES, svgPage} from './svg-page.mjs';

const REPO = resolve(fileURLToPath(new URL('..', import.meta.url)));
const ORIGIN = 'https://rapier.website';

const FIXTURES_B64 = Object.freeze({
	ico: 'AAABAAEAICAAAAAAIACKAAAAFgAAAIlQTkcNChoKAAAADUlIRFIAAAAgAAAAIAgGAAAAc3p69AAAAFFJREFUeJxj/P//P8NAAqYBtX3UAQwMDCzoAjcddUlKFM46NSRZ+GRyOCMyf8BDYNQBow4YdcCoA0YdMOqAUQeMOmDUAaMOGHUA42jfcMQ7AAC2lws7oCFiMwAAAABJRU5ErkJggg==',
	gif: 'R0lGODdhIAAgAIEAAP///xtsqNhALAAAACwAAAAAIAAgAEAIhgABCBxIsKDBgwgFKFzIUGGAhxAjPkzYsKLEiwEoVmSIUaLGjQ47QvwIUuTIgyA5msyIsKXLlzBjkty4kqXBlAtrzrS4cmdDnShxCgB6UyhRmUiTKl3KVKDQoT2D4jxK8CnVgVajFp2qtWBWkz5VgpWa8qpTo12roh27tWxarGtFNp1Lt2BAADs=',
	avif: 'AAAAIGZ0eXBhdmlmAAAAAGF2aWZtaWYxbWlhZk1BMUEAAAD5bWV0YQAAAAAAAAAvaGRscgAAAAAAAAAAcGljdAAAAAAAAAAAAAAAAFBpY3R1cmVIYW5kbGVyAAAAAA5waXRtAAAAAAABAAAAHmlsb2MAAAAARAAAAQABAAAAAQAAASEAAAA1AAAAKGlpbmYAAAAAAAEAAAAaaW5mZQIAAAAAAQAAYXYwMUNvbG9yAAAAAGppcHJwAAAAS2lwY28AAAAUaXNwZQAAAAAAAAAgAAAAIAAAABBwaXhpAAAAAAMICAgAAAAMYXYxQ4EgAAAAAAATY29scm5jbHgAAgACAACAAAAAF2lwbWEAAAAAAAAAAQABBAECgwQAAAA9bWRhdAoIOBE/9tAQ0AIyKUYAAAAUAAAQ0YKCq+kxhkNQmgvMxJPZBRGfCJWjiZgNOjc9yKbdT5Ko',
	jxl: '/wpHwE4ATIAoAMwFtZ/gJYzN9lwoGCSUBADUyInBGAwUqJcLgAAQWRAAIB/tL6eJJLGh9WUA4C/sBF9mRikKBoU6neBMB7sWIoajxsj6DgbxCEeZlZrgCMQfZfC9ATuBZLBRdA/gJ263PIKE6CbDuuX+MADwqJACmYCrSiSPzOPxLk6cyWER+AAAG3gfnhKEwxunjwQVW28L/xb+2coV1Mk4Ao+/2Xx8GVb/oaIbgfvl1vEdrV5kJsRNKfq3wCSGdP9d6oKdiz/nrvRH1GY6Yhb6GLH0scoOtbUaHiKksPRKQHbQ2sQVTopesLq1FYNC72KK8fSFVIoQrDM5vBI15kG+0F1PYvbazH/XPqbbGr88zbv7g7Goj4998nH3mWvmKMdn7Z88jOQRCnV5+G/1dGZi2OjvOi9JlfK1tC40oo5QRnDpK0kHWZR3F+FXc/hiHAgfKsw8kxVjrl3z6IhIHaSnyxd7GV111wWpMfAxmjRa95vzNgf9dOFpx2sD3gQ=',
	heic: Buffer.from('\x00\x00\x00\x18ftypheic\x00\x00\x00\x00mif1heic\x00\x00\x00\x24meta\x00\x00\x00\x00\x00\x00\x00\x18hdlr\x00\x00\x00\x00\x00\x00\x00\x00pict\x00\x00\x00\x00', 'binary').toString('base64'),
	mp4: Buffer.from('\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom', 'binary').toString('base64'),
	brokenPng: Buffer.from('\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDRcorrupt-png-payload', 'binary').toString('base64'),
});

function findChromium() {
	let pinned = '';
	try {
		const tc = JSON.parse(readFileSync(join(REPO, 'tools/toolchain.json'), 'utf8'));
		pinned = String(tc?.chromium?.product || '').replace(/^Chrome\//, '');
	} catch {}
	const candidates = [
		process.env.RAPIER_CHROME,
		pinned && join(process.env.PLAYWRIGHT_BROWSERS_PATH || '/opt/pw-browsers', 'chrome-for-testing-' + pinned, 'chrome-linux64/chrome'),
		'/usr/bin/chromium',
		'/usr/bin/chromium-browser',
		'/usr/bin/google-chrome',
	];
	return candidates.find(path => path && existsSync(path)) || null;
}

async function openSvgBrowser({html, width = 390, height = 844, mobile = true, light = false}) {
	const executable = findChromium();
	if (!executable) throw new Error('No Chromium executable found');
	const profile = mkdtempSync(join(tmpdir(), 'rapier-svg-journey-'));
	const downloadDir = join(profile, 'downloads');
	const xdgConfig = join(profile, '.config');
	const xdgCache = join(profile, '.cache');
	mkdirSync(downloadDir, {recursive: true});
	mkdirSync(join(xdgConfig, 'chromium/Crash Reports'), {recursive: true});
	mkdirSync(xdgCache, {recursive: true});

	const proc = spawn(executable, [
		'--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
		'--no-first-run', '--no-default-browser-check', '--disable-crash-reporter',
		'--hide-scrollbars', '--remote-debugging-port=0',
		`--user-data-dir=${profile}`, `--crash-dumps-dir=${profile}`, 'about:blank',
	], {
		stdio: ['ignore', 'ignore', 'pipe'],
		detached: true,
		env: {...process.env, HOME: profile, XDG_CONFIG_HOME: xdgConfig, XDG_CACHE_HOME: xdgCache, CHROME_CONFIG_HOME: xdgConfig},
	});

	const browserWsUrl = await new Promise((res, rej) => {
		let err = '';
		const timer = setTimeout(() => rej(new Error('Chromium DevTools timeout: ' + err)), 10000);
		proc.stderr.on('data', chunk => {
			err += chunk.toString();
			const match = /DevTools listening on (ws:\/\/[^\s]+)/.exec(err);
			if (match) { clearTimeout(timer); res(match[1]); }
		});
		proc.once('exit', code => { clearTimeout(timer); rej(new Error('Chromium exited ' + code)); });
	});

	const baseHttp = browserWsUrl.replace(/^ws:/, 'http:').replace(/\/devtools\/browser\/.*$/, '');
	let pageTarget = null;
	for (let attempt = 0; attempt < 25 && !pageTarget; attempt++) {
		const list = await (await fetch(baseHttp + '/json/list')).json();
		pageTarget = list.find(t => t.type === 'page');
		if (!pageTarget) await new Promise(r => setTimeout(r, 50));
	}
	if (!pageTarget) pageTarget = await (await fetch(baseHttp + '/json/new?about:blank', {method: 'PUT'})).json();

	const browserWs = new WebSocket(browserWsUrl);
	const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
	await Promise.all([
		new Promise((res, rej) => { browserWs.onopen = res; browserWs.onerror = rej; }),
		new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; }),
	]);

	let nextId = 1;
	const pending = new Map();
	const browserPending = new Map();
	const requests = [];
	const downloads = new Map();
	let downloadWaiters = [];

	browserWs.onmessage = ev => {
		const msg = JSON.parse(String(ev.data));
		if (msg.id && browserPending.has(msg.id)) {
			const {res, rej} = browserPending.get(msg.id);
			browserPending.delete(msg.id);
			if (msg.error) rej(new Error(msg.error.message)); else res(msg.result);
			return;
		}
		if (msg.method === 'Browser.downloadWillBegin') {
			const {guid, suggestedFilename, url} = msg.params;
			downloads.set(guid, {guid, suggestedFilename, url, state: 'inProgress'});
		} else if (msg.method === 'Browser.downloadProgress') {
			const {guid, state, filePath} = msg.params;
			const entry = downloads.get(guid) || {guid};
			entry.state = state;
			if (filePath) entry.filePath = filePath;
			downloads.set(guid, entry);
			if (state === 'completed' || state === 'canceled') {
				const waiters = downloadWaiters;
				downloadWaiters = [];
				for (const w of waiters) w(entry);
			}
		}
	};

	const iconBytes = readFileSync(join(REPO, 'icon-192.png')).toString('base64');
	ws.onmessage = async ev => {
		const msg = JSON.parse(String(ev.data));
		if (msg.id && pending.has(msg.id)) {
			const {res, rej} = pending.get(msg.id);
			pending.delete(msg.id);
			if (msg.error) rej(new Error(msg.error.message)); else res(msg.result);
			return;
		}
		if (msg.method === 'Fetch.requestPaused') {
			const p = msg.params;
			requests.push(p.request.url);
			if (p.request.url === 'https://rapier.website/svg') {
				await send('Fetch.fulfillRequest', {
					requestId: p.requestId,
					responseCode: 200,
					responseHeaders: [{name: 'content-type', value: 'text/html; charset=utf-8'}],
					body: Buffer.from(html).toString('base64'),
				});
			} else if (p.request.url === 'https://rapier.website/icon-192.png') {
				await send('Fetch.fulfillRequest', {
					requestId: p.requestId,
					responseCode: 200,
					responseHeaders: [{name: 'content-type', value: 'image/png'}],
					body: iconBytes,
				});
			} else if (p.request.url === 'https://rapier.website/') {
				await send('Fetch.fulfillRequest', {
					requestId: p.requestId,
					responseCode: 200,
					responseHeaders: [{name: 'content-type', value: 'text/html; charset=utf-8'}],
					body: Buffer.from('<!doctype html><title>home</title><h1>rapier</h1>').toString('base64'),
				});
			} else {
				await send('Fetch.failRequest', {requestId: p.requestId, errorReason: 'BlockedByClient'});
			}
		}
	};

	function send(method, params = {}) {
		const id = nextId++;
		ws.send(JSON.stringify({id, method, params}));
		return new Promise((res, rej) => pending.set(id, {res, rej}));
	}
	function sendBrowser(method, params = {}) {
		const id = nextId++;
		browserWs.send(JSON.stringify({id, method, params}));
		return new Promise((res, rej) => browserPending.set(id, {res, rej}));
	}

	await send('Page.enable');
	await send('Runtime.enable');
	await send('DOM.enable');
	await send('Emulation.setDeviceMetricsOverride', {width, height, deviceScaleFactor: 2, mobile});
	await send('Emulation.setEmulatedMedia', {features: [{name: 'prefers-color-scheme', value: light ? 'light' : 'dark'}]});
	await send('Fetch.enable', {patterns: [{urlPattern: 'http*'}]});
	await sendBrowser('Browser.setDownloadBehavior', {behavior: 'allowAndName', downloadPath: downloadDir, eventsEnabled: true});

	async function evaluate(expression) {
		const out = await send('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true});
		if (out.exceptionDetails) throw new Error(out.exceptionDetails.exception?.description || out.exceptionDetails.text);
		return out.result?.value;
	}

	async function waitFor(expression, timeoutMs = 45000) {
		const deadline = Date.now() + timeoutMs;
		while (Date.now() < deadline) {
			const val = await evaluate(expression);
			if (val) return val;
			await new Promise(r => setTimeout(r, 30));
		}
		throw new Error('Timed out waiting for: ' + expression);
	}

	async function pressKey(key, code = key, keyCode = 0) {
		await send('Input.dispatchKeyEvent', {type: 'keyDown', key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode});
		await send('Input.dispatchKeyEvent', {type: 'keyUp', key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode});
	}

	async function clickAndCaptureDownload(selector = '#svg-save') {
		const nextDownload = new Promise((res, rej) => {
			const timer = setTimeout(() => rej(new Error('Download timed out')), 15000);
			downloadWaiters.push(entry => { clearTimeout(timer); res(entry); });
		});
		await evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
		const entry = await nextDownload;
		assert.equal(entry.state, 'completed', 'download completed cleanly');
		const savedPath = entry.filePath || join(downloadDir, entry.guid);
		const text = readFileSync(savedPath, 'utf8');
		return {suggestedFilename: entry.suggestedFilename, text};
	}

	async function close() {
		try { ws.close(); } catch {}
		try { browserWs.close(); } catch {}
		try { process.kill(-proc.pid, 'SIGKILL'); } catch { proc.kill('SIGKILL'); }
		await new Promise(r => proc.exitCode !== null || proc.signalCode !== null ? r() : proc.once('exit', r));
		rmSync(profile, {recursive: true, force: true, maxRetries: 10, retryDelay: 150});
	}

	return {send, evaluate, waitFor, pressKey, clickAndCaptureDownload, requests, close};
}

test('Step 4: /svg is found in search metadata, WebApplication schema, negotiated Markdown, sitemap.xml, llms.txt and home guide', async () => {
	const page = STANDALONE['/svg'];
	assert.ok(page && page.tool === true);
	assert.ok(page.title.length <= 60, `title <= 60 chars (${page.title.length}): ${page.title}`);
	assert.ok(page.description.length >= 90 && page.description.length <= 160, `description <= 160 chars (${page.description.length}): ${page.description}`);
	const combined = page.title + ' ' + page.description;
	for (const term of ['Image to SVG', 'PNG to SVG', 'JPG to SVG', 'convert to SVG free, no upload']) {
		assert.ok(combined.toLowerCase().includes(term.toLowerCase()), `metadata names "${term}": ${combined}`);
	}
	assert.ok(!/;/.test(page.title + page.description + page.h1 + page.lead + (page.features || []).join(' ')), 'zero semicolons in /svg copy');

	const graph = pageData('/svg')['@graph'];
	const webpage = graph.find(n => n['@type'] === 'WebPage');
	const crumb = graph.find(n => n['@type'] === 'BreadcrumbList');
	const image = graph.find(n => n['@type'] === 'ImageObject');
	const app = graph.find(n => n['@type'] === 'WebApplication');
	assert.ok(webpage && crumb && image && app, 'JSON-LD carries WebPage, BreadcrumbList, ImageObject and WebApplication');
	assert.equal(webpage.name, page.title);
	assert.equal(webpage.description, page.description);
	assert.equal(app.name, page.h1);
	assert.equal(app.applicationCategory, 'UtilitiesApplication');
	assert.equal(app.isAccessibleForFree, true);
	assert.equal(app.offers?.price, '0');
	assert.ok(Array.isArray(app.featureList) && app.featureList.length >= 4, 'WebApplication carries featureList');

	const md = doorMarkdown('/svg');
	assert.ok(md && md.includes('# Image to SVG') && md.includes('## Features') && md.includes('## Questions') && md.includes('## Related'), 'negotiated Markdown describes /svg completely');
	const mdResp = await doorWorker.fetch(new Request(ORIGIN + '/svg', {headers: {Accept: 'text/markdown'}}), {ASSETS: {fetch: async () => new Response('missing', {status: 404})}});
	assert.equal(mdResp.status, 200);
	assert.match(mdResp.headers.get('content-type') || '', /^text\/markdown/i);
	assert.match(mdResp.headers.get('vary') || '', /\bAccept\b/i);
	assert.equal(await mdResp.text(), md);

	const sitemap = await readFile(join(REPO, 'sitemap.xml'), 'utf8');
	assert.match(sitemap, /<loc>https:\/\/rapier\.website\/svg<\/loc>/);
	assert.doesNotMatch(sitemap, /<lastmod>/);

	const llms = await readFile(join(REPO, 'llms.txt'), 'utf8');
	assert.equal(llms, llmsTxt(), 'llms.txt matches door-worker.js llmsTxt()');
	assert.ok(llms.includes(`- [Image to SVG](${ORIGIN}/svg): ${page.description}`), 'llms.txt carries /svg line');

	const homeGuide = seoSection();
	assert.ok(homeGuide.includes('href="https://rapier.website/svg"'), 'home guide in tools/seo-page.mjs links to /svg');

	const titles = new Set(), descriptions = new Set();
	for (const [p, entry] of Object.entries(SITE_PAGES)) {
		assert.equal(titles.has(entry.title), false, `duplicate title on ${p}`);
		assert.equal(descriptions.has(entry.description), false, `duplicate description on ${p}`);
		titles.add(entry.title); descriptions.add(entry.description);
	}
});

test('Step 3: zero focus rings, visible Rapier 3px underline on keyboard focus, radiogroup keys, ARIA and Open Rapier X box', async t => {
	const html = await svgPage(REPO);
	const styleCss = /<style>\n([\s\S]*?)\n<\/style>/.exec(html)?.[1] || '';
	assert.deepEqual(focusRings(styleCss, 'svg.html'), [], 'svg.html draws zero focus rings or boxes');

	const browser = await openSvgBrowser({html, width: 390, height: 844, mobile: true, light: false});
	t.after(() => browser.close());

	await browser.send('Page.navigate', {url: ORIGIN + '/svg'});
	await browser.waitFor(`document.readyState === 'complete'`);

	const openBox = await browser.evaluate(`(() => {
		const btn = document.querySelector('.svg-page__open');
		const word = btn.querySelector('span');
		const x = btn.querySelector('svg');
		const b = btn.getBoundingClientRect(), w = word.getBoundingClientRect(), xr = x.getBoundingClientRect();
		const openCs = getComputedStyle(btn);
		const activeCs = getComputedStyle(document.querySelector('#svg-style button[data-active]'));
		const idleCs = getComputedStyle(document.querySelector('#svg-style button:not([data-active])'));
		return {
			href: btn.getAttribute('href'),
			countInBar: document.querySelectorAll('.svg-page__bar a').length,
			bw: b.width, bh: b.height,
			xRightOfWord: xr.left >= w.right - 1,
			insideBox: xr.right <= b.right + 1 && w.left >= b.left - 1,
			openHasBox: openCs.backgroundColor !== 'rgba(0, 0, 0, 0)' && openCs.textTransform === 'uppercase',
			activePillDistinct: activeCs.backgroundColor !== idleCs.backgroundColor,
		};
	})()`);
	assert.equal(openBox.href, '/');
	assert.equal(openBox.countInBar, 2);
	assert.ok(openBox.bw >= 48 && openBox.bh >= 44);
	assert.equal(openBox.xRightOfWord, true);
	assert.equal(openBox.insideBox, true);
	assert.equal(openBox.openHasBox, true, 'OPEN RAPIER keeps its settings-action-btn box');
	assert.equal(openBox.activePillDistinct, true, 'active Style/Quality pill keeps its house contrast fill');

	const aria = await browser.evaluate(`(() => ({
		styleDescribedBy: document.querySelector('#svg-style').getAttribute('aria-describedby'),
		qualityDescribedBy: document.querySelector('#svg-quality').getAttribute('aria-describedby'),
		resultAriaLive: document.querySelector('#svg-result').getAttribute('aria-live'),
		infoAriaLive: document.querySelector('#svg-info').getAttribute('aria-live'),
		msgRole: document.querySelector('#svg-message').getAttribute('role'),
	}))()`);
	assert.equal(aria.styleDescribedBy, 'svg-style-hint');
	assert.equal(aria.qualityDescribedBy, 'svg-quality-hint');
	assert.equal(aria.resultAriaLive, null, '#svg-result has no nested aria-live wrapper');
	assert.equal(aria.infoAriaLive, 'polite');
	assert.equal(aria.msgRole, 'status');

	await browser.pressKey('Tab', 'Tab', 9);
	await browser.pressKey('Tab', 'Tab', 9);
	await browser.pressKey('Tab', 'Tab', 9);
	const dropFocus = await browser.evaluate(`(() => {
		const active = document.activeElement?.id;
		const spanStyle = getComputedStyle(document.querySelector('#svg-drop span'));
		const dropStyle = getComputedStyle(document.querySelector('#svg-drop'));
		return {active, spanDeco: spanStyle.textDecorationLine, dropOutline: dropStyle.outlineStyle};
	})()`);
	assert.equal(dropFocus.active, 'svg-file');
	assert.equal(dropFocus.dropOutline, 'none');
	assert.match(dropFocus.spanDeco, /underline/);

	await browser.pressKey('Tab', 'Tab', 9);
	const tipFocus = await browser.evaluate(`(() => { const el = document.activeElement, cs = getComputedStyle(el); return {id: el.id, deco: cs.textDecorationLine, outline: cs.outlineStyle, bg: cs.backgroundImage}; })()`);
	assert.equal(tipFocus.id, 'svg-style-info');
	assert.equal(tipFocus.outline, 'none');
	assert.match(tipFocus.bg, /gradient/, 'the (i) shows the 3px line under it on keyboard focus');
	await browser.pressKey('Tab', 'Tab', 9);
	const styleFocus = await browser.evaluate(`(() => {
		const el = document.activeElement;
		const cs = getComputedStyle(el);
		return {style: el.dataset.style, deco: cs.textDecorationLine, outline: cs.outlineStyle};
	})()`);
	assert.equal(styleFocus.style, 'auto');
	assert.equal(styleFocus.outline, 'none');
	assert.match(styleFocus.deco, /underline/);

	await browser.pressKey('ArrowRight', 'ArrowRight', 39);
	assert.equal(await browser.evaluate(`document.activeElement.dataset.style`), 'photo');
	await browser.pressKey('End', 'End', 35);
	assert.equal(await browser.evaluate(`document.activeElement.dataset.style`), 'text');
	await browser.pressKey('Home', 'Home', 36);
	assert.equal(await browser.evaluate(`document.activeElement.dataset.style`), 'auto');

	await browser.pressKey('Tab', 'Tab', 9);
	assert.equal(await browser.evaluate(`document.activeElement.id`), 'svg-quality-info');
	await browser.pressKey('Tab', 'Tab', 9);
	await browser.pressKey('End', 'End', 35);
	assert.equal(await browser.evaluate(`document.activeElement.dataset.quality`), 'highest');
	assert.equal(await browser.evaluate(`document.querySelector('#svg-style').dataset.disabled`), 'true');
	await browser.evaluate(`document.querySelector('#svg-style button[tabindex="0"]').focus()`);
	await browser.pressKey('ArrowRight', 'ArrowRight', 39);
	assert.equal(await browser.evaluate(`document.activeElement.tabIndex`), 0, 'disabled style radiogroup never strands focus on tabIndex=-1');
});

test('Step 3: clipboard paste, drop anywhere, empty-MIME .jxl/.ico, plain error lines, keeping last picture, and saved filenames', async t => {
	const html = await svgPage(REPO);
	const browser = await openSvgBrowser({html, width: 1280, height: 900, mobile: false, light: true});
	t.after(() => browser.close());

	await browser.send('Page.navigate', {url: ORIGIN + '/svg'});
	await browser.waitFor(`document.readyState === 'complete'`);

	const pasteHandled = await browser.evaluate(`(async () => {
		const c = document.createElement('canvas'); c.width = c.height = 48;
		const g = c.getContext('2d'); g.fillStyle = '#0f172a'; g.fillRect(4, 4, 40, 40);
		const blob = await new Promise(r => c.toBlob(r, 'image/png'));
		const dt = new DataTransfer();
		dt.items.add(new File([blob], '', {type: 'image/png'}));
		const ev = new ClipboardEvent('paste', {clipboardData: dt, bubbles: true, cancelable: true});
		document.dispatchEvent(ev);
		return ev.defaultPrevented;
	})()`);
	assert.equal(pasteHandled, true, 'paste event handled');
	await browser.waitFor(`document.querySelector('#svg-result').dataset.state === 'done'`, 15000);
	const pastedSave = await browser.clickAndCaptureDownload('#svg-save');
	assert.equal(pastedSave.suggestedFilename, 'picture.svg');
	assert.match(pastedSave.text, /^<svg[\s>]/);

	await browser.evaluate(`(async () => {
		const c = document.createElement('canvas'); c.width = c.height = 56;
		const g = c.getContext('2d'); g.fillStyle = '#dc2626'; g.beginPath(); g.arc(28, 28, 22, 0, Math.PI * 2); g.fill();
		const blob = await new Promise(r => c.toBlob(r, 'image/png'));
		const dt = new DataTransfer();
		dt.items.add(new File([blob], 'my.logo.v2.png', {type: 'image/png'}));
		document.body.dispatchEvent(new DragEvent('drop', {dataTransfer: dt, bubbles: true, cancelable: true}));
	})()`);
	await browser.waitFor(`document.querySelector('#svg-result').dataset.state === 'done' && document.querySelector('#svg-info').textContent.includes('my.logo.v2.png')`);
	const bodyDropSave = await browser.clickAndCaptureDownload('#svg-save');
	assert.equal(bodyDropSave.suggestedFilename, 'my.logo.v2.svg');

	await browser.evaluate(`(async () => {
		const c = document.createElement('canvas'); c.width = c.height = 32;
		const g = c.getContext('2d'); g.fillStyle = '#2563eb'; g.fillRect(0, 0, 32, 32);
		const blob = await new Promise(r => c.toBlob(r, 'image/png'));
		const dt = new DataTransfer();
		dt.items.add(new File([blob], '.png', {type: 'image/png'}));
		document.querySelector('#svg-drop').dispatchEvent(new DragEvent('drop', {dataTransfer: dt, bubbles: true, cancelable: true}));
	})()`);
	await browser.waitFor(`document.querySelector('#svg-result').dataset.state === 'done' && document.querySelector('#svg-info').textContent.includes('.png')`);
	const dotPngSave = await browser.clickAndCaptureDownload('#svg-save');
	assert.equal(dotPngSave.suggestedFilename, 'picture.svg');

	for (const [b64, filename, expectedOut] of [[FIXTURES_B64.jxl, 'sample.jxl', 'sample.svg'], [FIXTURES_B64.ico, 'favicon.ico', 'favicon.svg']]) {
		await browser.evaluate(`(() => {
			const bytes = Uint8Array.from(atob(${JSON.stringify(b64)}), c => c.charCodeAt(0));
			const dt = new DataTransfer();
			dt.items.add(new File([bytes], ${JSON.stringify(filename)}, {type: ''}));
			document.querySelector('#svg-drop').dispatchEvent(new DragEvent('drop', {dataTransfer: dt, bubbles: true, cancelable: true}));
		})()`);
		await browser.waitFor(`document.querySelector('#svg-result').dataset.state === 'done' && document.querySelector('#svg-info').textContent.includes(${JSON.stringify(filename)})`);
		const dl = await browser.clickAndCaptureDownload('#svg-save');
		assert.equal(dl.suggestedFilename, expectedOut);
		assert.match(dl.text, /^<svg[\s>]/);
	}

	const errorCases = [
		[Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"></svg>').toString('base64'), 'already.svg', 'image/svg+xml', /already an SVG/i],
		[FIXTURES_B64.brokenPng, 'broken.png', 'image/png', /could not be read/i],
		[FIXTURES_B64.heic, 'photo.heic', 'image/heic', /HEIC/i],
		[FIXTURES_B64.mp4, 'clip.mp4', 'video/mp4', /still picture/i],
		[Buffer.from('plain text notes').toString('base64'), 'notes.txt', 'text/plain', /picture/i],
	];
	for (const [b64, fn, mime, pattern] of errorCases) {
		await browser.evaluate(`(() => {
			const bytes = Uint8Array.from(atob(${JSON.stringify(b64)}), c => c.charCodeAt(0));
			const dt = new DataTransfer();
			dt.items.add(new File([bytes], ${JSON.stringify(fn)}, {type: ${JSON.stringify(mime)}}));
			document.querySelector('#svg-drop').dispatchEvent(new DragEvent('drop', {dataTransfer: dt, bubbles: true, cancelable: true}));
		})()`);
		await browser.waitFor(`document.querySelector('#svg-result').dataset.state === 'error'`);
		const msg = await browser.evaluate(`document.querySelector('#svg-message').textContent`);
		assert.match(msg, pattern, `${fn} message "${msg}" matches ${pattern}`);
		assert.ok(!msg.includes(';'), `no semicolon in "${msg}"`);
	}

	await browser.evaluate(`document.querySelector('#svg-style [data-style="logo"]').click()`);
	await browser.waitFor(`document.querySelector('#svg-result').dataset.state === 'done'`);
	assert.match(await browser.evaluate(`document.querySelector('#svg-info').textContent`), /^favicon\.ico · /);
});

test('Step 3: 12 MP photo scales to 1536 with one plain line, keeps main thread responsive, shows progress, and supports Cancel & Escape', {timeout: 180000}, async t => {
	const html = await svgPage(REPO);
	const browser = await openSvgBrowser({html, width: 390, height: 844, mobile: true, light: false});
	t.after(() => browser.close());

	await browser.send('Page.navigate', {url: ORIGIN + '/svg'});
	await browser.waitFor(`document.readyState === 'complete'`);

	await browser.evaluate(`(async () => {
		const c = document.createElement('canvas'); c.width = 4000; c.height = 3000;
		const g = c.getContext('2d');
		const sky = g.createLinearGradient(0, 0, 0, 3000);
		sky.addColorStop(0, '#1e3a8a'); sky.addColorStop(0.55, '#93c5fd'); sky.addColorStop(1, '#14532d');
		g.fillStyle = sky; g.fillRect(0, 0, 4000, 3000);
		for (let i = 0; i < 45; i++) {
			g.fillStyle = 'rgba(' + ((i * 53) % 255) + ',' + ((i * 97) % 255) + ',' + ((i * 149) % 255) + ',0.65)';
			g.beginPath();
			g.arc(200 + (i * 347) % 3600, 200 + (i * 251) % 2600, 90 + (i % 7) * 40, 0, Math.PI * 2);
			g.fill();
		}
		const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.86));
		c.width = c.height = 0;
		globalThis.__photo12mp = new File([blob], 'phone-12mp.jpg', {type: 'image/jpeg'});
	})()`);

	await browser.evaluate(`(() => {
		document.querySelector('#svg-quality [data-quality="highest"]').click();
		const dt = new DataTransfer(); dt.items.add(globalThis.__photo12mp);
		document.querySelector('#svg-drop').dispatchEvent(new DragEvent('drop', {dataTransfer: dt, bubbles: true, cancelable: true}));
	})()`);
	await browser.waitFor(`document.querySelector('#svg-result').dataset.state === 'working' && Boolean(document.querySelector('#svg-cancel') && !document.querySelector('#svg-cancel').hidden)`);
	await browser.waitFor(`/%/.test(document.querySelector('#svg-message').textContent)`, 20000);
	await browser.evaluate(`document.querySelector('#svg-cancel').click()`);
	await browser.waitFor(`document.querySelector('#svg-result').dataset.state === 'idle'`);
	assert.match(await browser.evaluate(`document.querySelector('#svg-message').textContent`), /cancel/i);
	assert.equal(await browser.evaluate(`document.querySelector('#svg-cancel').hidden`), true);

	await browser.evaluate(`(() => {
		const dt = new DataTransfer(); dt.items.add(globalThis.__photo12mp);
		document.querySelector('#svg-drop').dispatchEvent(new DragEvent('drop', {dataTransfer: dt, bubbles: true, cancelable: true}));
	})()`);
	await browser.waitFor(`document.querySelector('#svg-result').dataset.state === 'working'`);
	await browser.pressKey('Escape', 'Escape', 27);
	await browser.waitFor(`document.querySelector('#svg-result').dataset.state === 'idle'`);
	assert.match(await browser.evaluate(`document.querySelector('#svg-message').textContent`), /cancel/i);

	const run12 = await browser.evaluate(`(async () => {
		document.querySelector('#svg-quality [data-quality="balanced"]').click();
		document.querySelector('#svg-style [data-style="photo"]').click();
		let maxGap = 0, last = performance.now(), running = true, sawProgress = false;
		const tick = () => {
			const now = performance.now();
			if (now - last > maxGap) maxGap = now - last;
			last = now;
			if (/%/.test(document.querySelector('#svg-message').textContent)) sawProgress = true;
			if (running) setTimeout(tick, 12);
		};
		setTimeout(tick, 12);
		const dt = new DataTransfer(); dt.items.add(globalThis.__photo12mp);
		document.querySelector('#svg-drop').dispatchEvent(new DragEvent('drop', {dataTransfer: dt, bubbles: true, cancelable: true}));
		const deadline = performance.now() + 90000;
		while (performance.now() < deadline) {
			const st = document.querySelector('#svg-result').dataset.state;
			if (st === 'done' || st === 'error') break;
			if (/%/.test(document.querySelector('#svg-message').textContent)) sawProgress = true;
			await new Promise(r => setTimeout(r, 25));
		}
		running = false;
		return {
			state: document.querySelector('#svg-result').dataset.state,
			info: document.querySelector('#svg-info').textContent,
			hasHugeDomAttr: document.querySelector('#svg-view').hasAttribute('data-svg'),
			datasetSvgStartsSvg: /^<svg[\\s>]/.test(document.querySelector('#svg-view').dataset.svg || ''),
			sawProgress,
			maxGap: Math.round(maxGap),
		};
	})()`);
	assert.equal(run12.state, 'done');
	assert.equal(run12.sawProgress, true, 'worker reported progress');
	assert.match(run12.info, /4000×3000 scaled to 1536×1152/, `plain one-line scaling notice in #svg-info: ${run12.info}`);
	assert.equal(run12.hasHugeDomAttr, false, 'does not copy multi-MB SVG string into a DOM data-svg attribute');
	assert.equal(run12.datasetSvgStartsSvg, true, 'view.dataset.svg getter still returns the traced SVG string');
	assert.ok(run12.maxGap < 600, `main thread stayed responsive during 12 MP trace (max timer gap ${run12.maxGap} ms)`);

	await browser.evaluate(`(() => {
		const dt = new DataTransfer(); dt.items.add(globalThis.__photo12mp);
		document.querySelector('#svg-drop').dispatchEvent(new DragEvent('drop', {dataTransfer: dt, bubbles: true, cancelable: true}));
		document.querySelector('#svg-quality [data-quality="small"]').click();
		document.querySelector('#svg-style [data-style="logo"]').click();
	})()`);
	await browser.waitFor(`document.querySelector('#svg-result').dataset.state === 'done'`, 60000);
});

test('Step 2 & 6 Journey: logo and photo across every style and quality, plus every picture format, saved and opened in Chromium with zero network requests', {timeout: 240000}, async t => {
	const html = await svgPage(REPO);
	const browser = await openSvgBrowser({html, width: 1280, height: 900, mobile: false, light: false});
	t.after(() => browser.close());

	await browser.send('Page.navigate', {url: ORIGIN + '/svg'});
	await browser.waitFor(`document.readyState === 'complete'`);

	await browser.evaluate(`(async () => {
		globalThis.__traces = [];
		const Real = globalThis.Worker;
		globalThis.Worker = class extends Real {
			postMessage(message, ...rest) { if (message && message.options) globalThis.__traces.push(message.options); return super.postMessage(message, ...rest); }
		};

		{
			const c = document.createElement('canvas'); c.width = c.height = 128;
			const g = c.getContext('2d');
			const gr = g.createLinearGradient(16, 16, 112, 112);
			gr.addColorStop(0, '#0ea5e9'); gr.addColorStop(1, '#2563eb');
			g.fillStyle = gr; g.beginPath(); g.arc(64, 64, 48, 0, Math.PI * 2); g.fill();
			g.fillStyle = '#f97316'; g.fillRect(42, 42, 44, 44);
			const blob = await new Promise(r => c.toBlob(r, 'image/png'));
			globalThis.__logoFile = new File([blob], 'brand-logo.png', {type: 'image/png'});
			const wb = await new Promise(r => c.toBlob(r, 'image/webp', 0.9));
			globalThis.__webpFile = new File([wb], 'sticker.webp', {type: 'image/webp'});
		}

		{
			const c = document.createElement('canvas'); c.width = 240; c.height = 180;
			const g = c.getContext('2d');
			const gr = g.createLinearGradient(0, 0, 0, 180);
			gr.addColorStop(0, '#1d4ed8'); gr.addColorStop(0.6, '#fde68a'); gr.addColorStop(1, '#166534');
			g.fillStyle = gr; g.fillRect(0, 0, 240, 180);
			g.fillStyle = '#f59e0b'; g.beginPath(); g.arc(176, 54, 24, 0, Math.PI * 2); g.fill();
			const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.9));
			globalThis.__photoFile = new File([blob], 'sunset-photo.jpg', {type: 'image/jpeg'});
		}

		{
			const c = document.createElement('canvas'); c.width = 320; c.height = 120;
			const g = c.getContext('2d');
			g.fillStyle = '#ffffff'; g.fillRect(0, 0, 320, 120);
			g.fillStyle = '#111827'; g.font = 'bold 26px sans-serif'; g.fillText('Image to SVG', 18, 48);
			g.fillStyle = '#374151'; g.font = '16px monospace'; g.fillText('rapier.website/svg', 18, 86);
			const blob = await new Promise(r => c.toBlob(r, 'image/png'));
			globalThis.__textFile = new File([blob], 'screenshot-text.png', {type: 'image/png'});
		}

		{
			const c = document.createElement('canvas'); c.width = 220; c.height = 160;
			const g = c.getContext('2d');
			g.fillStyle = '#f8f6f0'; g.fillRect(0, 0, 220, 160);
			g.strokeStyle = '#292524'; g.lineWidth = 2.2;
			g.strokeRect(26, 26, 168, 108);
			g.beginPath(); g.moveTo(26, 134); g.lineTo(110, 46); g.lineTo(194, 134); g.stroke();
			const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.9));
			globalThis.__sketchFile = new File([blob], 'pencil-sketch.jpg', {type: 'image/jpeg'});
		}
	})()`);

	async function verifySavedSvgInBrowser(svgText, expectedName) {
		assert.match(svgText, /^<svg[\s>]/, `${expectedName} starts with <svg`);
		assert.match(svgText, /<\/svg>\s*$/, `${expectedName} ends with </svg>`);
		const check = await browser.evaluate(`(async svg => {
			const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
			if (doc.querySelector('parsererror')) return {ok: false, reason: 'parsererror'};
			const root = doc.documentElement;
			if (!root || root.tagName.toLowerCase() !== 'svg') return {ok: false, reason: 'no svg root'};
			const shapes = root.querySelectorAll('path,rect,circle,ellipse,polygon,polyline,line').length;
			const url = URL.createObjectURL(new Blob([svg], {type: 'image/svg+xml'}));
			const img = new Image();
			try {
				img.src = url;
				await img.decode();
				return {ok: img.naturalWidth > 0 && img.naturalHeight > 0 && shapes > 0, w: img.naturalWidth, h: img.naturalHeight, shapes};
			} finally {
				URL.revokeObjectURL(url);
			}
		})(${JSON.stringify(svgText)})`);
		assert.equal(check.ok, true, `${expectedName} opens cleanly in browser (${JSON.stringify(check)})`);
	}

	for (const [globalVar, expectedDownload] of [['__logoFile', 'brand-logo.svg'], ['__photoFile', 'sunset-photo.svg']]) {
		await browser.evaluate(`(() => {
			document.querySelector('#svg-quality [data-quality="balanced"]').click();
			document.querySelector('#svg-style [data-style="auto"]').click();
			const dt = new DataTransfer();
			dt.items.add(globalThis.${globalVar});
			document.querySelector('#svg-drop').dispatchEvent(new DragEvent('drop', {dataTransfer: dt, bubbles: true, cancelable: true}));
		})()`);
		await browser.waitFor(`document.querySelector('#svg-result').dataset.state === 'done'`);

		for (const q of QUALITIES) {
			await browser.evaluate(`document.querySelector('#svg-quality [data-quality="${q.id}"]').click()`);
			await browser.waitFor(`document.querySelector('#svg-result').dataset.state === 'done'`);

			if (q.id === 'highest') {
				const lastOpts = await browser.evaluate(`globalThis.__traces.at(-1)`);
				assert.deepEqual(lastOpts, {detail: 'high', colors: 'auto'});
				const dl = await browser.clickAndCaptureDownload('#svg-save');
				assert.equal(dl.suggestedFilename, expectedDownload);
				await verifySavedSvgInBrowser(dl.text, `${expectedDownload}@${q.id}`);
				continue;
			}

			for (const s of STYLES) {
				await browser.evaluate(`document.querySelector('#svg-style [data-style="${s.id}"]').click()`);
				await browser.waitFor(`document.querySelector('#svg-result').dataset.state === 'done'`);
				const lastOpts = await browser.evaluate(`globalThis.__traces.at(-1)`);
				const expectedOpts = {mode: s.id, ...(q.id === 'small' ? {size: 'small'} : {}), colors: 'auto'};
				assert.deepEqual(lastOpts, expectedOpts);
				const dl = await browser.clickAndCaptureDownload('#svg-save');
				assert.equal(dl.suggestedFilename, expectedDownload);
				await verifySavedSvgInBrowser(dl.text, `${expectedDownload}@${s.id}-${q.id}`);
			}
		}
	}

	const extraVars = [
		['__textFile', 'screenshot-text.svg'],
		['__sketchFile', 'pencil-sketch.svg'],
		['__webpFile', 'sticker.svg'],
	];
	for (const [globalVar, expectedDownload] of extraVars) {
		await browser.evaluate(`(() => {
			const dt = new DataTransfer(); dt.items.add(globalThis.${globalVar});
			document.querySelector('#svg-drop').dispatchEvent(new DragEvent('drop', {dataTransfer: dt, bubbles: true, cancelable: true}));
		})()`);
		await browser.waitFor(`document.querySelector('#svg-result').dataset.state === 'done'`);
		const dl = await browser.clickAndCaptureDownload('#svg-save');
		assert.equal(dl.suggestedFilename, expectedDownload);
		await verifySavedSvgInBrowser(dl.text, expectedDownload);
	}

	for (const [b64, fn, mime, expectedDownload] of [
		[FIXTURES_B64.gif, 'badge.gif', 'image/gif', 'badge.svg'],
		[FIXTURES_B64.avif, 'scene.avif', 'image/avif', 'scene.svg'],
		[FIXTURES_B64.ico, 'app.ico', 'image/x-icon', 'app.svg'],
		[FIXTURES_B64.jxl, 'photo.jxl', 'image/jxl', 'photo.svg'],
	]) {
		await browser.evaluate(`(() => {
			const bytes = Uint8Array.from(atob(${JSON.stringify(b64)}), c => c.charCodeAt(0));
			const dt = new DataTransfer(); dt.items.add(new File([bytes], ${JSON.stringify(fn)}, {type: ${JSON.stringify(mime)}}));
			document.querySelector('#svg-drop').dispatchEvent(new DragEvent('drop', {dataTransfer: dt, bubbles: true, cancelable: true}));
		})()`);
		await browser.waitFor(`document.querySelector('#svg-result').dataset.state === 'done' && document.querySelector('#svg-info').textContent.includes(${JSON.stringify(fn)})`);
		const dl = await browser.clickAndCaptureDownload('#svg-save');
		assert.equal(dl.suggestedFilename, expectedDownload);
		await verifySavedSvgInBrowser(dl.text, expectedDownload);
	}

	const external = browser.requests.filter(u => u !== ORIGIN + '/svg' && u !== ORIGIN + '/icon-192.png');
	assert.deepEqual(external, [], 'zero network requests left the page');
});

test('Style and Quality explain themselves only behind a small (i) at the right of the label, each with its own words', async t => {
	const html = await svgPage(REPO);
	for (const light of [true, false]) for (const [width, height, mobile] of [[390, 844, true], [1280, 900, false]]) {
		const browser = await openSvgBrowser({html, width, height, mobile, light});
		t.after(() => browser.close());
		await browser.send('Page.navigate', {url: ORIGIN + '/svg'});
		await browser.waitFor(`document.readyState === 'complete'`);
		const read = () => browser.evaluate(`(() => {
			const shown = node => !!node && node.checkVisibility() && node.getBoundingClientRect().height > 0;
			const tip = id => {
				const button = document.getElementById(id + '-info'), label = document.getElementById(id + '-title'), words = document.getElementById(id + '-hint');
				const b = button?.getBoundingClientRect(), l = label?.getBoundingClientRect(), icon = button?.querySelector('svg')?.getBoundingClientRect();
				return {button: !!button, name: button?.getAttribute('aria-label'), popup: button?.getAttribute('aria-haspopup'),
					rightOfLabel: !!b && b.left >= l.right - 1 && b.top < l.bottom && b.bottom > l.top, icon: icon ? Math.max(icon.width, icon.height) : 0,
					grey: !!button && getComputedStyle(button).color !== getComputedStyle(label).color,
					describedBy: document.getElementById(id).getAttribute('aria-describedby'), words: words?.textContent, open: shown(words)};
			};
			return {style: tip('svg-style'), quality: tip('svg-quality'),
				textUnderControls: [...document.querySelectorAll('.svg-page__hint')].filter(shown).map(node => node.textContent)};
		})()`);
		let now = await read();
		assert.deepEqual(now.textUnderControls, [], 'no explanatory text under a control');
		for (const [key, name] of [['style', 'About Style'], ['quality', 'About Quality']]) {
			const tip = now[key];
			assert.equal(tip.button, true, name + ' has its (i)');
			assert.equal(tip.name, name); assert.equal(tip.popup, 'dialog');
			assert.equal(tip.rightOfLabel, true, name + ' (i) sits at the right of its label');
			assert.ok(tip.icon > 0 && tip.icon <= 16, name + ' (i) is very small: ' + tip.icon);
			assert.equal(tip.grey, true, name + ' (i) is grey');
			assert.equal(tip.describedBy, 'svg-' + key + '-hint', name + ' radiogroup stays described by its words');
			assert.equal(tip.open, false, name + ' words are closed until asked for');
		}
		assert.equal(now.style.words, 'Reads the picture and picks the best fit.');
		assert.equal(now.quality.words, 'The tracer’s usual detail for the style.');
		await browser.evaluate(`document.getElementById('svg-style-info').click()`);
		now = await read();
		assert.equal(now.style.open, true, 'the Style (i) opens its words');
		assert.equal(now.quality.open, false);
		await browser.evaluate(`document.querySelector('#svg-quality [data-quality="highest"]').click()`);
		now = await read();
		assert.equal(now.style.words, 'Reads the picture and picks the best fit.', 'the Style (i) says the style, never Highest');
		assert.match(now.quality.words, /^The most detail and the largest file/);
		await browser.close();
	}
});

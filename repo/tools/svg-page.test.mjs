// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {STANDALONE, SITE_PAGES} from '../door-worker.js';
import {svgPage} from './svg-page.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
let chromium;
try { ({chromium} = createRequire(import.meta.url)('playwright')); } catch { chromium = null; }

test('/svg is a standalone page of the site, served by its route', async () => {
	const page = STANDALONE['/svg'];
	assert.ok(page, 'door-worker.js STANDALONE names /svg');
	assert.equal(page.file, 'svg.html');
	assert.ok(SITE_PAGES['/svg'], 'the site data and links include it');
	assert.match(page.title, /SVG/);
	assert.ok(page.description.length > 40 && page.h1 && page.lead);
	assert.ok(!/;/.test(page.title + page.description + page.h1 + page.lead), 'public text has no semicolons');
	const redirects = await readFile(join(root, '_redirects'), 'utf8');
	assert.match(redirects, /^\/svg\/ \/svg 308$/m);
	assert.match(redirects, /^\/svg \/svg\.html 200$/m);
	assert.match(await readFile(join(root, '.assetsignore'), 'utf8'), /^!\/svg\.html$/m);
});

test('the page is one file, with no address a browser could fetch from', async () => {
	const html = await svgPage(root);
	assert.match(html, /<title>[^<]*SVG[^<]*<\/title>/);
	assert.match(html, /<link rel="canonical" href="https:\/\/rapier\.website\/svg">/);
	assert.match(html, /<h1>[^<]*<\/h1>/);
	assert.ok(!/\bfetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon/.test(html.replace(/<script type="application\/json" id="svg-trace-worker">[\s\S]*?<\/script>/, '')), 'the page script makes no network call');
	assert.ok(html.includes('traceKernel'), 'Rapier Tracer travels inside the page');
});

test('the top-right button is one box: OPEN RAPIER with an X at its right, one target, rapier.website', async () => {
	const html = await svgPage(root);
	const bar = html.slice(html.indexOf('<header class="svg-page__bar">'), html.indexOf('</header>'));
	assert.equal((bar.match(/<a /g) || []).length, 2, 'the bar holds the home word and the one button');
	const button = bar.match(/<a class="[^"]*svg-page__open[^"]*"[^>]*>([\s\S]*?)<\/a>/);
	assert.ok(button, 'the button is in the bar');
	assert.match(button[0], /href="\/"/, 'it goes to rapier.website');
	assert.match(button[1], /Open Rapier/);
	assert.match(button[1], /<svg[^>]*aria-hidden="true"[\s\S]*<line[\s\S]*<line/, 'the X sits inside the same box');
	assert.match(button[1], /Open Rapier[\s\S]*<svg/, 'and to the right of the words');
	assert.match(button[0], /aria-label="Open Rapier/i, 'one name for the one button: it opens Rapier and leaves this page');
	if (!chromium) return;
	const browser = await chromium.launch();
	try {
		const page = await browser.newPage({viewport: {width: 390, height: 844}});
		await page.route('**/*', route => route.request().url() === 'https://rapier.website/svg' ? route.fulfill({contentType: 'text/html', body: html}) : route.abort());
		await page.goto('https://rapier.website/svg');
		const box = await page.locator('.svg-page__open').boundingBox();
		const x = await page.locator('.svg-page__open svg').boundingBox();
		const word = await page.locator('.svg-page__open span').boundingBox();
		assert.ok(box.width >= 48 && box.height >= 44, 'a touch target of at least 44 by 48');
		assert.ok(x.x >= word.x + word.width - 1, 'the X is at the right of the word');
		assert.ok(x.x + x.width <= box.x + box.width + 1 && word.x >= box.x - 1, 'both are inside the one box');
		assert.equal(await page.locator('.svg-page__bar a').count(), 2);
		let target = null;
		await page.route('https://rapier.website/', route => { target = route.request().url(); return route.fulfill({contentType: 'text/html', body: '<title>home</title>'}); });
		await page.click('.svg-page__open');
		await page.waitForFunction(() => document.title === 'home');
		assert.equal(target, 'https://rapier.website/', 'one tap on the box goes to Rapier');
	} finally {
		await browser.close();
	}
});

test('a picture goes in, each style and quality reaches the tracer, the SVG is shown and saved, and nothing leaves the page', {skip: !chromium && 'playwright is not installed', timeout: 240000}, async () => {
	const html = await svgPage(root);
	const browser = await chromium.launch();
	try {
		const page = await browser.newPage({viewport: {width: 390, height: 844}});
		const requests = [];
		await page.route('**/*', route => {
			const url = route.request().url();
			requests.push(url);
			return /^(data|blob|about):/.test(url) || url === 'https://rapier.website/svg' ? route.fulfill({contentType: 'text/html', body: html}) : route.abort();
		});
		await page.addInitScript(() => {
			globalThis.__traces = [];
			const Real = globalThis.Worker;
			globalThis.Worker = class extends Real {
				postMessage(message, ...rest) { if (message && message.options) globalThis.__traces.push(message.options); return super.postMessage(message, ...rest); }
			};
		});
		await page.goto('https://rapier.website/svg');
		assert.equal(await page.locator('#svg-result').getAttribute('data-state'), 'idle');
		assert.equal(await page.locator('#svg-save').isDisabled(), true, 'nothing to save before a picture');
		const png = Buffer.from((await page.evaluate(() => {
			const canvas = document.createElement('canvas');
			canvas.width = canvas.height = 96;
			const g = canvas.getContext('2d');
			g.fillStyle = '#ffffff'; g.fillRect(0, 0, 96, 96);
			g.fillStyle = '#d8402c'; g.fillRect(10, 10, 50, 50);
			g.fillStyle = '#1b6ca8'; g.beginPath(); g.arc(62, 62, 26, 0, Math.PI * 2); g.fill();
			return canvas.toDataURL('image/png').split(',')[1];
		})), 'base64');
		const done = () => page.waitForFunction(() => document.querySelector('#svg-result')?.dataset.state === 'done', null, {timeout: 120000});
		const traced = () => page.evaluate(() => globalThis.__traces.at(-1));

		await page.setInputFiles('#svg-file', {name: 'logo-test.png', mimeType: 'image/png', buffer: png});
		await done();
		assert.deepEqual(await traced(), {mode: 'auto', colors: 'auto'}, 'style Auto at the middle quality');
		assert.ok(await page.locator('#svg-view img').getAttribute('src'), 'the SVG is shown');
		assert.match(await page.locator('#svg-info').textContent(), /\d/, 'its size is told');

		await page.click('#svg-style [data-style="logo"]');
		await page.click('#svg-quality [data-quality="small"]');
		await done();
		assert.deepEqual(await traced(), {mode: 'logo', size: 'small', colors: 'auto'});
		await page.click('#svg-style [data-style="photo"]');
		await done();
		assert.deepEqual(await traced(), {mode: 'photo', size: 'small', colors: 'auto'});
		await page.click('#svg-style [data-style="text"]');
		await done();
		assert.deepEqual(await traced(), {mode: 'text', size: 'small', colors: 'auto'});
		await page.click('#svg-quality [data-quality="highest"]');
		await done();
		assert.deepEqual(await traced(), {detail: 'high', colors: 'auto'}, 'the highest detail is the tracer without a mode');
		assert.equal(await page.locator('#svg-style').getAttribute('data-disabled'), 'true', 'the style does not apply to the highest detail, and the page says so');

		const [download] = await Promise.all([page.waitForEvent('download'), page.click('#svg-save')]);
		assert.equal(download.suggestedFilename(), 'logo-test.svg');
		const saved = (await readFile(await download.path(), 'utf8'));
		assert.match(saved, /^<svg[\s>]/);
		assert.equal(saved, await page.evaluate(() => document.querySelector('#svg-view').dataset.svg), 'the saved file is the SVG that is shown');

		await page.evaluate(async base64 => {
			const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
			const data = new DataTransfer();
			data.items.add(new File([bytes], 'dropped.png', {type: 'image/png'}));
			data.items.add(new File([bytes], 'second.png', {type: 'image/png'}));
			document.querySelector('#svg-drop').dispatchEvent(new DragEvent('drop', {dataTransfer: data, bubbles: true, cancelable: true}));
		}, png.toString('base64'));
		await page.waitForFunction(() => document.querySelector('#svg-info')?.textContent.includes('dropped.png'), null, {timeout: 120000});
		assert.ok(!(await page.locator('#svg-info').textContent()).includes('second.png'));

		assert.deepEqual(requests.filter(url => !/^(data|blob|about):/.test(url)), ['https://rapier.website/svg'], 'the page made no other request: the picture never leaves the device');
		await page.setInputFiles('#svg-file', {name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello')});
		await page.waitForFunction(() => document.querySelector('#svg-result')?.dataset.state === 'error', null, {timeout: 30000});
		assert.match(await page.locator('#svg-message').textContent(), /picture/i);
	} finally {
		await browser.close();
	}
});

// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';

const require = createRequire(import.meta.url);
const {chromium} = require('playwright');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const {DOORS, doorAssetPath} = await import(path.join(ROOT, 'door-worker.js'));
const {PLACES, placeManifest} = await import(path.join(ROOT, 'tools/place-manifests.mjs'));
const baseManifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));

const MIME = {
	'.html': 'text/html; charset=utf-8',
	'.js': 'text/javascript; charset=utf-8',
	'.mjs': 'text/javascript; charset=utf-8',
	'.txt': 'text/plain; charset=utf-8',
	'.json': 'application/json; charset=utf-8',
	'.webmanifest': 'application/manifest+json; charset=utf-8',
	'.css': 'text/css; charset=utf-8',
	'.png': 'image/png',
	'.jpg': 'image/jpeg',
	'.svg': 'image/svg+xml',
	'.wasm': 'application/wasm',
	'.woff2': 'font/woff2',
};

function resolveSiteAsset(urlPath) {
	let p = decodeURIComponent(urlPath);
	const mPlace = /^\/manifest-([a-z]+)\.json$/.exec(p);
	if (mPlace && PLACES[mPlace[1]]) {
		return {body: Buffer.from(JSON.stringify(placeManifest(baseManifest, mPlace[1]), null, 2)), type: MIME['.webmanifest']};
	}
	if (p === '/') p = '/index.html';
	else if (p !== '/' && p.endsWith('/') && DOORS[p.replace(/\/+$/, '')]) p = doorAssetPath(p.replace(/\/+$/, ''));
	else if (DOORS[p]) p = doorAssetPath(p);
	else if (/^\/sync\/(dropbox|github|onedrive|icloud|cloudflare|workspace)$/.test(p)) p = '/sync-return.html';
	else if (p === '/favicon.ico') p = '/icon-192.png';
	const candidates = [
		path.join(ROOT, p.slice(1)),
		p.startsWith('/plugins/') ? path.join(ROOT, 'dist', p.slice(1)) : null,
		p.startsWith('/plugins/') ? path.join(ROOT, 'dist/plugin-cache', path.basename(p)) : null,
	].filter(Boolean);
	for (const cand of candidates) {
		if (cand.startsWith(ROOT) && fs.existsSync(cand) && fs.statSync(cand).isFile()) {
			return {body: fs.readFileSync(cand), type: MIME[path.extname(cand)] || 'application/octet-stream'};
		}
	}
	return null;
}

const wait = ms => new Promise(r => setTimeout(r, ms));

async function withSiteContext(opts, fn) {
	const browser = await chromium.launch({headless: true});
	try {
		const context = await browser.newContext(opts);
		await context.route('https://**/*', async route => {
			const u = new URL(route.request().url());
			if (u.origin === 'https://rapier.website') {
				const hit = resolveSiteAsset(u.pathname);
				if (hit) return route.fulfill({status: 200, contentType: hit.type, body: hit.body});
				return route.fulfill({status: 404, contentType: 'text/plain', body: 'Not found'});
			}
			return route.abort();
		});
		try { return await fn(context); }
		finally { await context.close(); }
	} finally {
		await browser.close();
	}
}

test('1. Editor #restore-notice never leaks over /jxl or /draw and never shifts mid-screen to bottom on reload', {timeout: 120_000}, async () => {
	await withSiteContext({viewport: {width: 1280, height: 800}, colorScheme: 'light'}, async context => {
		await context.addInitScript(() => {
			window.__shifts = [];
			try {
				new PerformanceObserver(list => {
					for (const e of list.getEntries()) {
						if (!e.hadRecentInput) {
							const srcs = (e.sources || []).map(s => s.node?.id || s.node?.className || '');
							if (srcs.some(s => String(s).includes('toast-root') || String(s).includes('restore-notice'))) {
								window.__shifts.push(e.value);
							}
						}
					}
				}).observe({type: 'layout-shift', buffered: true});
			} catch {}
		});
		const page = await context.newPage();
		await page.goto('https://rapier.website/');
		await page.waitForFunction(() => document.body?.classList.contains('rapier-first-ready'), null, {timeout: 30000});
		await page.evaluate(() => { document.querySelector('#editor-blocks .block-read')?.click(); });
		await wait(150);
		await page.keyboard.type('Unsaved draft words ');
		await wait(700);

		await page.goto('https://rapier.website/jxl');
		await page.waitForSelector('.rapier-jxl-view', {state: 'visible', timeout: 20000});
		await wait(500);
		const onJxl = await page.evaluate(() => {
			const card = document.getElementById('restore-notice');
			return {hidden: !card || card.hidden, shifts: window.__shifts};
		});
		assert.equal(onJxl.hidden, true, '#restore-notice must not show over /jxl');
		assert.deepEqual(onJxl.shifts, [], '#toast-root must not cause layout shift on /jxl');

		await page.goto('https://rapier.website/draw');
		await page.waitForFunction(() => document.body?.classList.contains('rapier-draw-open'), null, {timeout: 20000});
		await wait(500);
		const onDraw = await page.evaluate(() => {
			const card = document.getElementById('restore-notice');
			return !card || card.hidden;
		});
		assert.equal(onDraw, true, '#restore-notice must not show over /draw');
	});
});

test('2. Door boot (/jxl and /notes) shows no duplicate part-loading progress popup flash', {timeout: 120_000}, async () => {
	for (const doorPath of ['/jxl', '/notes']) {
		await withSiteContext({viewport: {width: 390, height: 844}, isMobile: true, hasTouch: true, colorScheme: 'dark'}, async context => {
			await context.addInitScript(() => {
				window.__progressFlashes = [];
				let openAt = null, label = '';
				const check = () => {
					const el = document.querySelector('.rapier-progress');
					const vis = !!(el && el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden' && parseFloat(getComputedStyle(el.parentElement || el).opacity || '1') > 0.05);
					if (vis && openAt === null) {
						openAt = performance.now();
						label = el.textContent.trim();
					} else if (!vis && openAt !== null) {
						window.__progressFlashes.push({label, durationMs: Math.round(performance.now() - openAt)});
						openAt = null;
					}
					requestAnimationFrame(check);
				};
				requestAnimationFrame(check);
			});
			const page = await context.newPage();
			await page.goto('https://rapier.website' + doorPath);
			await page.waitForFunction(() => document.body?.classList.contains('rapier-first-ready'), null, {timeout: 30000});
			if (doorPath === '/jxl') await page.waitForSelector('.rapier-jxl-view', {state: 'visible', timeout: 20000});
			else await page.waitForSelector('.rapier-notes-surface:not([hidden])', {state: 'visible', timeout: 20000});
			await wait(400);
			const flashes = await page.evaluate(() => window.__progressFlashes);
			const bad = flashes.filter(f => f.durationMs < 300 || /jpeg xl|notes/i.test(f.label));
			assert.deepEqual(bad, [], `${doorPath}: no brief part-loading progress popup flash on load (saw ${JSON.stringify(flashes)})`);
		});
	}
});

test('3. Browser Back from JPEG XL and SIGN returns cleanly to DOCS without leaving rapier.website or trapping focus in inert DOM', {timeout: 120_000}, async () => {
	await withSiteContext({viewport: {width: 390, height: 844}, isMobile: true, hasTouch: true, colorScheme: 'light'}, async context => {
		const page = await context.newPage();
		await page.goto('https://rapier.website/');
		await page.waitForFunction(() => document.body?.classList.contains('rapier-first-ready'), null, {timeout: 30000});
		await wait(250);

		await page.evaluate(() => document.getElementById('btn-overflow')?.click());
		await page.waitForFunction(() => document.getElementById('settings-overlay')?.classList.contains('open'));
		await page.evaluate(() => document.querySelector('#settings-overlay .mode-switch__btn[data-mode="jxl"]')?.click());
		await page.waitForSelector('.rapier-jxl-view', {state: 'visible', timeout: 20000});
		await wait(200);
		await page.goBack();
		await wait(400);

		const afterJxlBack = await page.evaluate(() => ({
			originPath: location.origin + location.pathname,
			jxlOpen: !!document.querySelector('.rapier-jxl-view'),
			activeInert: !!document.activeElement?.closest('[inert]'),
		}));
		assert.equal(afterJxlBack.originPath, 'https://rapier.website/', 'Back from JPEG XL stays on https://rapier.website/');
		assert.equal(afterJxlBack.jxlOpen, false, 'Back from JPEG XL closes .rapier-jxl-view');
		assert.equal(afterJxlBack.activeInert, false, 'Focus is not trapped on an inert element');

		await page.evaluate(() => document.getElementById('btn-overflow')?.click());
		await page.waitForFunction(() => document.getElementById('settings-overlay')?.classList.contains('open'));
		await page.evaluate(() => document.querySelector('#settings-overlay .mode-switch__btn[data-mode="sign"]')?.click());
		await page.waitForFunction(() => { const el = document.querySelector('.rapier-signature-empty'); return !!el && !el.closest('[hidden]'); }, null, {timeout: 20000});
		await wait(200);
		await page.goBack();
		await wait(400);

		const afterSignBack = await page.evaluate(() => ({
			originPath: location.origin + location.pathname,
			sigOpen: (() => { const el = document.querySelector('.rapier-signature-empty'); return !!el && !el.closest('[hidden]'); })(),
			activeInert: !!document.activeElement?.closest('[inert]'),
		}));
		assert.equal(afterSignBack.originPath, 'https://rapier.website/', 'Back from SIGN stays on https://rapier.website/');
		assert.equal(afterSignBack.sigOpen, false, 'Back from SIGN closes Signing mode');
		assert.equal(afterSignBack.activeInert, false, 'Focus is not trapped on an inert element');

		await page.evaluate(() => document.getElementById('btn-overflow')?.click());
		await page.waitForFunction(() => document.getElementById('settings-overlay')?.classList.contains('open'));
		await page.evaluate(() => document.querySelector('#settings-overlay .mode-switch__btn[data-mode="notes"]')?.click());
		await page.waitForSelector('.rapier-notes-surface:not([hidden])', {state: 'visible', timeout: 20000});
		await wait(250);
		await page.evaluate(() => document.querySelector('button[aria-label="notes settings"]')?.click());
		await page.waitForFunction(() => document.getElementById('rapier-notes-settings-overlay')?.classList.contains('open'));
		await page.evaluate(() => document.querySelector('#rapier-notes-settings-overlay .mode-switch__btn[data-mode="jxl"]')?.click());
		await page.waitForSelector('.rapier-jxl-view', {state: 'visible', timeout: 20000});
		await wait(350);
		assert.equal(await page.evaluate(() => location.pathname), '/jxl', 'NOTES -> JPEG XL settles on /jxl');
		await page.goBack();
		await wait(400);
		const afterNotesJxlBack = await page.evaluate(() => ({
			originPath: location.origin + location.pathname,
			jxlOpen: !!document.querySelector('.rapier-jxl-view'),
			askOpen: !!document.getElementById('rapier-notes-ask-overlay')?.classList.contains('open'),
			activeInert: !!document.activeElement?.closest('[inert]'),
		}));
		assert.equal(afterNotesJxlBack.originPath, 'https://rapier.website/', 'Back from NOTES -> JPEG XL stays on https://rapier.website/');
		assert.equal(afterNotesJxlBack.jxlOpen, false, 'Back closes JPEG XL converter');
		assert.equal(afterNotesJxlBack.askOpen, false, 'Notes ask dialog does not open underneath JPEG XL');
		assert.equal(afterNotesJxlBack.activeInert, false, 'Focus is never trapped inside an inert panel');
	});
});

test('4. Pressing Quote card closes Settings so the progress popup is not hidden behind #settings-overlay', {timeout: 120_000}, async () => {
	await withSiteContext({viewport: {width: 390, height: 844}, isMobile: true, hasTouch: true, colorScheme: 'light'}, async context => {
		await context.addInitScript(() => {
			navigator.canShare = () => true;
			navigator.share = async () => {};
		});
		const page = await context.newPage();
		await page.goto('https://rapier.website/');
		await page.waitForFunction(() => document.body?.classList.contains('rapier-first-ready'), null, {timeout: 30000});
		await page.evaluate(() => {
			const p = [...document.querySelectorAll('#editor-blocks p')].find(n => n.textContent.length > 40);
			const w = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
			let t = w.nextNode();
			while (t && t.textContent.trim().length < 10) t = w.nextNode();
			const r = document.createRange();
			r.setStart(t, 0); r.setEnd(t, Math.min(t.length, 20));
			getSelection().removeAllRanges(); getSelection().addRange(r);
			document.dispatchEvent(new Event('selectionchange'));
			document.getElementById('btn-overflow')?.click();
		});
		await page.waitForFunction(() => document.getElementById('settings-overlay')?.classList.contains('open'));
		await page.evaluate(() => document.getElementById('settings-export-btn')?.click());
		await page.waitForFunction(() => document.getElementById('export-overlay')?.classList.contains('open'));
		await page.waitForFunction(() => document.getElementById('share-quote-card')?.getAttribute('aria-disabled') === 'false');
		await page.evaluate(() => document.getElementById('share-quote-card')?.click());
		await wait(150);
		const openState = await page.evaluate(() => ({
			settingsOpen: document.getElementById('settings-overlay')?.classList.contains('open'),
			exportOpen: document.getElementById('export-overlay')?.classList.contains('open'),
		}));
		assert.equal(openState.exportOpen, false, '#export-overlay closes on Quote card');
		assert.equal(openState.settingsOpen, false, '#settings-overlay closes on Quote card so progress/notices show');
	});
});

test('5. Opening Other sync options dismisses stale coming-soon info toasts instead of stacking them over #notes-sync-overlay', {timeout: 120_000}, async () => {
	await withSiteContext({viewport: {width: 390, height: 844}, isMobile: true, hasTouch: true, colorScheme: 'light'}, async context => {
		const page = await context.newPage();
		await page.goto('https://rapier.website/');
		await page.waitForFunction(() => document.body?.classList.contains('rapier-first-ready'), null, {timeout: 30000});
		await page.evaluate(() => document.getElementById('btn-overflow')?.click());
		await page.waitForFunction(() => document.getElementById('settings-overlay')?.classList.contains('open'));
		await page.evaluate(() => document.getElementById('notes-sync-btn')?.click());
		await wait(250);
		await page.evaluate(() => document.getElementById('notes-sync-other-btn')?.click());
		await page.waitForFunction(() => document.getElementById('notes-sync-overlay')?.classList.contains('open'), null, {timeout: 20000});
		await wait(250);
		const toasts = await page.evaluate(() =>
			[...document.querySelectorAll('#toast-root .toast:not([hidden])')].map(t => t.textContent.trim())
		);
		assert.deepEqual(toasts, [], 'No stale coming-soon toast stacked over #notes-sync-overlay');
	});
});

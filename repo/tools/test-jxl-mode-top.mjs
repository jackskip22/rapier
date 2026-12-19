// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFileSync, existsSync, statSync} from 'node:fs';
import {dirname, extname, join, resolve} from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import * as Convert from '../jxl/convert.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MIME = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.wasm': 'application/wasm'};

test('the converter\'s own note no longer tells people to press X', () => {
	assert.deepEqual([...Convert.LOCAL_NOTE], ['Runs locally on your device, no uploads.']);
});

test('JPEG XL mode: the title and its information circle, the kebab with the mode switch behind it, no theme switch, no X, tabs unchanged', async t => {
	const server = createServer((req, res) => {
		let p = decodeURIComponent(new URL(req.url, 'http://x').pathname); if (p === '/' || p === '/jxl') p = '/rapier.html';
		const f = join(repo, p);
		if (!f.startsWith(repo) || !existsSync(f) || statSync(f).isDirectory()) { res.writeHead(404); res.end(); return; }
		let body = readFileSync(f);
		if (p === '/rapier.html') body = Buffer.from(body.toString('utf8').replace(/<meta[^>]+http-equiv=["']Content-Security-Policy["'][^>]*>/i, ''));
		res.writeHead(200, {'content-type': MIME[extname(f)] || 'application/octet-stream'}); res.end(body);
	}).listen(0);
	const browser = await createRequire(import.meta.url)('playwright').chromium.launch(process.env.RAPIER_CHROMIUM ? {executablePath: process.env.RAPIER_CHROMIUM} : {});
	t.after(async () => { await browser.close(); server.close(); });
	const base = `http://127.0.0.1:${server.address().port}`;
	for (const [name, viewport] of [['phone', {width: 390, height: 844}], ['desktop', {width: 1280, height: 800}]]) {
		const ctx = await browser.newContext({viewport});
		await ctx.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
		const page = await ctx.newPage();
		await page.goto(base + '/jxl', {waitUntil: 'load'});
		await page.waitForSelector('.rapier-jxl-view', {state: 'visible', timeout: 30000});
		const facts = await page.evaluate(() => {
			const view = document.querySelector('.rapier-jxl-view'), shown = el => !!el && !el.closest('[hidden]') && getComputedStyle(el).display !== 'none' && el.getClientRects().length > 0;
			const strip = view.querySelector('.rapier-jxl-view__strip'), body = view.querySelector('.rapier-jxl-view__body'), rect = el => el.getBoundingClientRect();
			const title = strip.querySelector('.rapier-jxl-view__title'), info = strip.querySelector('.settings-info-btn'), kebab = strip.querySelector('.rapier-jxl-view__kebab');
			return {
				stripShown: shown(strip), inBody: body.contains(strip),
				title: title.textContent, titleStyle: (({fontFamily, textTransform}) => ({mono: /geist mono|mono/i.test(fontFamily), textTransform}))(getComputedStyle(title)),
				infoRightOfTitle: shown(info) && rect(info).left >= rect(title).right && Math.abs((rect(info).top + rect(info).bottom) / 2 - (rect(title).top + rect(title).bottom) / 2) <= 4,
				kebabRight: shown(kebab) && rect(kebab).right >= rect(strip).right - 1,
				kebabGlyph: kebab.querySelector('svg')?.outerHTML === document.getElementById('btn-overflow')?.querySelector('svg')?.outerHTML,
				switchHidden: !shown(view.querySelector('.mode-switch')),
				theme: [...view.querySelectorAll('.theme-switcher')].some(g => g.querySelector('[data-value="dark"], [data-theme], .theme-icon')) || !!view.querySelector('#switch-theme, .rapier-top-theme'),
				dark: getComputedStyle(view).colorScheme,
				closeShown: [...view.querySelectorAll('.navigator-close')].some(shown),
				text: view.innerText,
				tabs: [...view.querySelectorAll('[role="tab"]')].map(b => b.textContent.trim().toLowerCase()),
				noHorizontalScroll: document.documentElement.scrollWidth <= window.innerWidth,
			};
		});
		assert.ok(facts.stripShown && facts.inBody, name + ': one strip at the top, scrolling with the page');
		assert.equal(facts.title, 'JPEG XL converter', name);
		assert.deepEqual(facts.titleStyle, {mono: true, textTransform: 'uppercase'}, name + ': the title in all caps Geist Mono');
		assert.ok(facts.infoRightOfTitle, name + ': the information circle at the title\'s right');
		assert.ok(facts.kebabRight && facts.kebabGlyph, name + ': the editor\'s kebab at the top right');
		assert.ok(facts.switchHidden, name + ': the mode switch is hidden until the kebab is pressed');
		assert.equal(facts.theme, false, name + ': no theme switch');
		assert.equal(facts.dark, 'dark', name + ': the page is dark');
		assert.equal(facts.closeShown, false, name + ': no X');
		assert.equal(/press x/i.test(facts.text), false, name + ': no line about pressing X');
		assert.deepEqual(facts.tabs, ['still', 'animated', 'xr', 'glitch'], name + ': the tabs are unchanged');
		assert.ok(facts.noHorizontalScroll, name + ': no sideways scroll');
		const left = await page.evaluate(() => { const body = document.querySelector('.rapier-jxl-view__body'); body.scrollTop = 600; return document.querySelector('.rapier-jxl-view__strip').getBoundingClientRect().bottom; });
		assert.ok(left <= 0, name + ': the strip scrolls away (' + left + ')');
		await page.evaluate(() => { document.querySelector('.rapier-jxl-view__body').scrollTop = 0; });
		await page.click('.rapier-jxl-view__kebab');
		const menu = await page.evaluate(() => { const buttons = [...document.querySelectorAll('.rapier-jxl-view__menu .mode-switch__btn[data-mode]')]; return {modes: buttons.map(b => b.dataset.mode), active: buttons.filter(b => b.hasAttribute('data-active')).map(b => b.dataset.mode), expanded: document.querySelector('.rapier-jxl-view__kebab').getAttribute('aria-expanded')}; });
		assert.deepEqual(menu, {modes: ['docs', 'notes', 'draw', 'sign', 'jxl'], active: ['jxl'], expanded: 'true'}, name + ': the kebab shows the mode switch');
		await page.keyboard.press('Escape');
		assert.equal(await page.evaluate(() => document.querySelector('.rapier-jxl-view__menu').hidden), true, name + ': Escape hides it');
		await page.click('.rapier-jxl-view__kebab');
		await page.click('.rapier-jxl-view__menu .mode-switch__btn[data-mode="docs"]');
		await page.waitForSelector('.rapier-jxl-view', {state: 'detached', timeout: 10000});
		await ctx.close();
	}
});

// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFileSync, existsSync, statSync} from 'node:fs';
import {dirname, extname, join, resolve} from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MIME = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.wasm': 'application/wasm'};

test('Android keeps the Cloudflare box unfaded and a registered sign-in lights the website box up', () => {
	const notes = readFileSync(join(repo, 'notes/notes.js'), 'utf8');
	const line = notes.split('\n').find(row => row.includes('b.style.opacity ='));
	const webSync = notes.split('\n').find(row => row.includes('const webSync ='));
	assert.ok(webSync.includes("RapierPlatform?.environment?.native !== true") && webSync.includes("RapierPlatform?.environment?.network === true"), 'only the website and a network native host count as web Sync');
	assert.ok(line.includes('webSync') && line.includes('!_rapierNotesIsApp()'), 'native and the app never fade');
	assert.ok(line.includes('?.ready !== true'), 'an absent session is not ready on the website, only a ready sign-in lights it');
	const door = readFileSync(join(repo, 'notes/door.js'), 'utf8');
	assert.ok(door.includes("environment?.native !== true || globalThis.RapierPlatform?.environment?.network === true)) sync.style.opacity = '.45'"), 'a fresh page starts faded, Android never');
	assert.ok(readFileSync(join(repo, 'notes/sync-ui.js'), 'utf8').includes("if (typeof _rapierNotesSyncBoxWear === 'function') _rapierNotesSyncBoxWear();"), 'the box wears again when the session loads');
});

test('Docs settings panel: the Cloudflare box is faded on a fresh page and after Notes and Sync load', async t => {
	const server = createServer((req, res) => {
		let p = decodeURIComponent(new URL(req.url, 'http://x').pathname); if (p === '/') p = '/rapier.html';
		const f = join(repo, p);
		if (!f.startsWith(repo) || !existsSync(f) || statSync(f).isDirectory()) { res.writeHead(404); res.end(); return; }
		let body = readFileSync(f);
		if (p === '/rapier.html') body = Buffer.from(body.toString('utf8').replace(/<meta[^>]+http-equiv=["']Content-Security-Policy["'][^>]*>/i, ''));
		res.writeHead(200, {'content-type': MIME[extname(f)] || 'application/octet-stream'}); res.end(body);
	}).listen(0);
	const browser = await createRequire(import.meta.url)('playwright').chromium.launch(process.env.RAPIER_CHROMIUM ? {executablePath: process.env.RAPIER_CHROMIUM} : {});
	t.after(async () => { await browser.close(); server.close(); });
	const base = `http://127.0.0.1:${server.address().port}`;
	const ctx = await browser.newContext({viewport: {width: 390, height: 1500}, hasTouch: true, isMobile: true});
	await ctx.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
	const page = await ctx.newPage();
	await page.goto(base + '/', {waitUntil: 'load'});
	await page.waitForSelector('#btn-overflow', {timeout: 30000}); await page.waitForTimeout(4000);
	assert.equal(await page.evaluate(() => typeof RapierNotesSyncSession), 'undefined', 'a fresh page has no Sync session yet');
	await page.evaluate(() => document.getElementById('btn-overflow').click());
	await page.waitForFunction(() => document.getElementById('settings-overlay')?.classList.contains('open'), {timeout: 15000});
	await page.waitForTimeout(1000);
	const box = () => page.evaluate(() => { const b = document.querySelector('#settings-overlay [data-action="notes-sync"]'); return b ? {opacity: getComputedStyle(b).opacity, hidden: b.hidden, text: b.textContent.trim().toLowerCase()} : null; });
	const fresh = await box();
	assert.ok(fresh && !fresh.hidden && /cloudflare/.test(fresh.text), 'the Cloudflare box is there');
	assert.equal(fresh.opacity, '0.45', 'faded on a fresh page');
	await page.evaluate(() => document.querySelector('#settings-overlay [data-action="notes-sync"]').click());
	await page.waitForFunction(() => /sign in with cloudflare will be available soon/i.test(document.body.innerText), {timeout: 20000});
	await page.evaluate(() => _rapierPartReady('notes', 'Sync'));
	await page.waitForTimeout(1500);
	assert.equal(await page.evaluate(() => typeof RapierNotesSyncSession), 'object', 'the session has loaded');
	assert.equal((await box()).opacity, '0.45', 'still faded once the session says it is not ready');
	await ctx.close();
});

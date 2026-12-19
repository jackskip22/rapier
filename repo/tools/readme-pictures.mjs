#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {join, resolve, dirname, extname} from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const {chromium} = await import(process.env.RAPIER_PLAYWRIGHT_MODULE || '/opt/node-tools/node_modules/playwright-core/index.mjs');
const chrome = process.env.RAPIER_CHROME || '/opt/pw-browsers/chrome-for-testing-155.0.8059.39/chrome-linux64/chrome';
const TYPES = {'.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.css': 'text/css', '.png': 'image/png',
	'.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.wasm': 'application/wasm', '.txt': 'text/plain'};
const server = await new Promise(ok => { const s = createServer(async (req, res) => {
	let path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
	if (path === '/') path = '/rapier.html';
	try { const body = await readFile(join(ROOT, path)); res.writeHead(200, {'Content-Type': TYPES[extname(path)] || 'application/octet-stream'}); res.end(body); }
	catch { res.writeHead(404); res.end(); }
}); s.listen(0, '127.0.0.1', () => ok(s)); });
const older = '# Trip plan\n\nWe leave on Friday morning.\n\nEveryone packs one bag and a rain jacket.\n\nWe meet at the station at eight.\n';
const newer = '# Trip plan\n\nWe meet at the station at eight.\n\nWe leave on Saturday morning.\n\nEveryone packs one bag and a rain jacket.\n';
const browser = await chromium.launch({executablePath: chrome, args: ['--no-sandbox']});
try {
	for (const theme of ['light', 'dark']) {
		const page = await (await browser.newContext({viewport: {width: 390, height: 844}, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: theme})).newPage();
		await page.goto('http://127.0.0.1:' + server.address().port + '/');
		await page.waitForFunction(() => window.RapierAgentBrowser?.status?.().ready, null, {timeout: 60000});
		await page.setInputFiles('#file-input', {name: 'trip-plan.md', mimeType: 'text/markdown', buffer: Buffer.from(older)});
		await page.waitForFunction(() => window.RapierAgentBrowser.snapshot().then(s => s.filename === 'trip-plan.md'), null, {timeout: 20000});
		await page.locator('#btn-overflow').tap(); await page.waitForTimeout(600);
		await page.locator('#settings-compare-btn').tap(); await page.waitForTimeout(800);
		await page.setInputFiles('#compare-file-input', {name: 'trip-plan-2.md', mimeType: 'text/markdown', buffer: Buffer.from(newer)});
		await page.waitForFunction(() => document.getElementById('compare-mode')?.checkVisibility?.() === true, null, {timeout: 20000});
		await page.waitForTimeout(1500);
		const file = join(ROOT, 'tools/cursor-pictures/compare-390-' + theme + '.png');
		await page.screenshot({path: file});
		console.log('wrote ' + file);
		await page.context().close();
	}
} finally { await browser.close(); server.close(); }

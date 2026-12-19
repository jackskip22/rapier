#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
import {readFile, mkdir, writeFile} from 'node:fs/promises';
import {join, resolve, dirname, extname} from 'node:path';
import {createServer} from 'node:http';
import {fileURLToPath} from 'node:url';
import {welcomeMarkdown} from './seo-page.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = resolve(process.argv[2] || join(ROOT, 'examples'));
const TYPES = {'.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.css': 'text/css', '.png': 'image/png',
	'.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.wasm': 'application/wasm', '.txt': 'text/plain'};
const serve = dir => new Promise(ok => { const server = createServer(async (req, res) => {
	let path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
	if (path === '/') path = '/rapier.html';
	try { const body = await readFile(join(dir, path)); res.writeHead(200, {'Content-Type': TYPES[extname(path)] || 'application/octet-stream'}); res.end(body); }
	catch { res.writeHead(404); res.end(); }
}); server.listen(0, '127.0.0.1', () => ok(server)); });
const {chromium} = await import(process.env.RAPIER_PLAYWRIGHT_MODULE || '/opt/node-tools/node_modules/playwright-core/index.mjs');
const chrome = process.env.RAPIER_CHROME || '/opt/pw-browsers/chrome-for-testing-155.0.8059.39/chrome-linux64/chrome';
export const SHOWCASE = [
	{file: 'welcome.html', name: 'welcome.md', text: welcomeMarkdown(await readFile(join(ROOT, 'editor/engine.js'), 'utf8'))},
];

await mkdir(out, {recursive: true});
const server = await serve(ROOT), origin = 'http://127.0.0.1:' + server.address().port + '/';
const browser = await chromium.launch({executablePath: chrome, args: ['--no-sandbox']});
const ready = page => page.waitForFunction(() => window.RapierAgentBrowser?.status?.().ready, null, {timeout: 60000});
const opened = (page, name) => page.waitForFunction(name => window.RapierAgentBrowser.snapshot().then(s => s.filename === name), name, {timeout: 60000});
try {
	for (const doc of SHOWCASE) {
		const context = await browser.newContext({viewport: {width: 1280, height: 900}, acceptDownloads: true});
		const page = await context.newPage();
		await page.goto(origin); await ready(page);
		await page.setInputFiles('#file-input', {name: doc.name, mimeType: 'text/markdown', buffer: Buffer.from(doc.text)});
		await opened(page, doc.name);
		const install = page.getByRole('button', {name: /^install now$/i});
		if (await install.waitFor({timeout: 6000}).then(() => true, () => false)) { await install.click(); await page.waitForTimeout(30000); }
		await page.waitForTimeout(6000);
		if (process.env.RAPIER_SHOWCASE_DEBUG) await page.screenshot({path: join(out, doc.file + '.png')});
		await page.locator('#btn-overflow').click({force: true}); await page.waitForTimeout(500);
		await page.locator('#settings-export-btn').click(); await page.waitForTimeout(500);
		const download = page.waitForEvent('download', {timeout: 180000});
		await page.locator('#export-overlay [data-action="export-choice"][data-value="html-page"]').click();
		const html = await readFile(await (await download).path());
		await context.close();
		const check = await browser.newContext({viewport: {width: 390, height: 844}});
		const back = await check.newPage();
		await back.goto(origin); await ready(back);
		await back.setInputFiles('#file-input', {name: doc.file, mimeType: 'text/html', buffer: html});
		await back.waitForFunction(name => window.RapierAgentBrowser.snapshot().then(s => s.filename !== 'welcome.md' || name === 'welcome.md'), doc.name, {timeout: 60000});
		await back.waitForTimeout(1500);
		const text = await back.evaluate(() => window.RapierAgentBrowser.snapshot().then(s => s.text));
		await check.close();
		if (text !== doc.text) throw new Error(doc.file + ' does not open back as its exact Markdown (' + text.length + ' against ' + doc.text.length + ' characters)');
		await writeFile(join(out, doc.file), html);
		console.log('wrote ' + join(out, doc.file) + ' (' + html.length + ' bytes); opens back exactly');
	}
} finally { await browser.close(); server.close(); }

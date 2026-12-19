// SPDX-License-Identifier: AGPL-3.0-only
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {readFileSync, readdirSync, mkdtempSync, rmSync} from 'node:fs';
import {brotliCompressSync, constants} from 'node:zlib';
import {resolve, extname, dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {DOORS} from '../door-worker.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const chromeAt = args.indexOf('--chrome');
const built = resolve(args.find((arg, index) => !arg.startsWith('--') && (chromeAt < 0 || index !== chromeAt + 1)) || ROOT);
const chrome = chromeAt >= 0 ? args[chromeAt + 1] : process.env.RAPIER_CHROME || '/opt/pw-browsers/chromium';
const require = createRequire(import.meta.url);
const {chromium} = require(['playwright', 'playwright-core', '/opt/node22/lib/node_modules/playwright']
  .find(name => { try { require.resolve(name); return true; } catch (_) { return false; } }));
const {PARTS} = await import('./parts.mjs');
const BIG = new Set(['jxlmax', 'jxlcomplete', 'mediabunny']);
const BROTLI = {params: {[constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT, [constants.BROTLI_PARAM_LGWIN]: 22}};

const files = new Map(), packed = new Map();
for (const name of ['rapier.html', 'manifest.json', 'icon-192.png', 'icon-512.png', 'sw.js']) files.set(name, readFileSync(resolve(built, name)));
for (const name of readdirSync(resolve(built, 'parts'))) if (/^rapier-[a-z]+-[0-9a-f]{16}\.txt$/.test(name)) {
  const body = readFileSync(resolve(built, 'parts', name));
  files.set('parts/' + name, body); packed.set('parts/' + name, brotliCompressSync(body, BROTLI));
}
const {doorPage} = await import('../door-worker.js');
const html = files.get('rapier.html');
for (const path of Object.keys(DOORS)) files.set('door-' + path.slice(1) + '.html', Buffer.from(doorPage(html, path)));
const types = {'.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.txt': 'text/plain'};
const server = createServer((request, response) => {
  const path = new URL(request.url, 'http://localhost').pathname;
  if (path.length > 1 && path.endsWith('/') && DOORS[path.slice(0, -1)]) { response.writeHead(308, {Location: path.slice(0, -1)}); response.end(); return; }
  const name = path === '/' ? 'rapier.html' : DOORS[path] ? 'door-' + path.slice(1) + '.html' : path.slice(1);
  const body = files.get(name);
  if (!body) { response.writeHead(404); response.end(); return; }
  const br = packed.get(name) && /\bbr\b/.test(request.headers['accept-encoding'] || '');
  response.writeHead(200, {'Content-Type': types[extname(name)] || 'application/octet-stream', 'Cache-Control': 'no-cache', ...(br ? {'Content-Encoding': 'br'} : {})});
  response.end(br ? packed.get(name) : body);
});
await new Promise(ready => server.listen(0, '127.0.0.1', ready));
const origin = `http://localhost:${server.address().port}`;

const wait = ms => new Promise(done => setTimeout(done, ms));
const results = [];
const check = (name, ok, detail = '') => { results.push({name, ok}); console.log(`${ok ? 'pass' : 'FAIL'}  ${name}${detail ? '  (' + detail + ')' : ''}`); };
const profile = mkdtempSync(resolve(tmpdir(), 'rapier-offline-parts-'));
const context = await chromium.launchPersistentContext(profile, {executablePath: chrome, headless: true, viewport: {width: 390, height: 844}});
const stored = page => page.evaluate(() => new Promise((ok, no) => {
  const request = indexedDB.open('rapier:cache', 1);
  request.onupgradeneeded = () => request.result.createObjectStore('files');
  request.onsuccess = () => { const tx = request.result.transaction('files', 'readonly'), keys = tx.objectStore('files').getAllKeys();
    keys.onsuccess = () => { request.result.close(); ok(keys.result.map(String).filter(key => key.startsWith('parts/')).map(key => key.replace(/^parts\/rapier-|-[0-9a-f]{16}\.txt$/g, ''))); }; keys.onerror = () => no(keys.error); };
  request.onerror = () => no(request.error);
}));
const started = page => page.waitForFunction(() => document.body?.classList.contains('rapier-first-ready') && typeof rapier !== 'undefined' && !!navigator.serviceWorker.controller, null, {timeout: 60000});
try {
  const page = await context.newPage();
  if (process.env.RAPIER_DEBUG) page.on('console', message => console.log('page:', message.text().slice(0, 300)));
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  const urls = new Map(), transfer = new Map();
  cdp.on('Network.requestWillBeSent', event => urls.set(event.requestId, event.request.url));
  cdp.on('Network.loadingFinished', event => { const url = urls.get(event.requestId) || ''; if (/\/parts\/rapier-[a-z]+-/.test(url)) transfer.set(url, event.encodedDataLength); });
  await page.goto(origin + '/');
  await started(page);
  let last = '', still = 0;
  for (let i = 0; i < 60 && still < 8; i++) { await wait(1000); const now = (await stored(page)).sort().join(); still = now === last ? still + 1 : 0; last = now; }
  const kept = (await stored(page)).sort();
  const brotli = id => { const part = PARTS.find(row => row.id === id); const name = [...packed.keys()].find(key => key.startsWith('parts/rapier-' + id + '-')); return packed.get(name).length; };
  const bytes = [...transfer.values()].reduce((sum, n) => sum + n, 0);
  console.log('kept after the first visit: ' + kept.join(', '));
  console.log('part bytes transferred on the first visit: ' + bytes + ' (' + transfer.size + ' parts)');
  check('no big part is kept after a first visit', !kept.some(id => BIG.has(id)), kept.filter(id => BIG.has(id)).join(','));
  await context.setOffline(true);
  await page.reload();
  await started(page);
  await page.mouse.click(120, 300);
  await wait(800);
  if (process.env.RAPIER_DEBUG) console.log(await page.evaluate(() => JSON.stringify({mode: rapier.view.mode, ce: [...document.querySelectorAll('[contenteditable=true]')].map(n => n.tagName + '.' + n.className).slice(0, 4), active: document.activeElement?.tagName + '.' + document.activeElement?.className})));
  const attempt = async (name, body) => { try { check(name, await page.evaluate(body)); } catch (error) { check(name, false, String(error.message).slice(0, 160)); } };
  await attempt('A table works offline for the first time', async () => {
    for (let i = 0; i < 80 && !RapierParts.ready('tables'); i++) await new Promise(done => setTimeout(done, 100));
    return RapierParts.ready('tables') && !!document.querySelector('#editor-blocks table');
  });
  await attempt('Paste works offline for the first time', async () => {
    await RapierParts.need('paste');
    const target = document.activeElement && document.activeElement !== document.body ? document.activeElement : document.querySelector('#editor-blocks p');
    const data = new DataTransfer(); data.setData('text/html', '<p>pasted <b>bold words</b> here</p>'); data.setData('text/plain', 'pasted bold words here');
    target.dispatchEvent(new ClipboardEvent('paste', {clipboardData: data, bubbles: true, cancelable: true}));
    for (let i = 0; i < 40; i++) { if (RapierParts.ready('paste') && document.body.textContent.includes('pasted')) return true; await new Promise(done => setTimeout(done, 100)); }
    return false;
  });
  await page.keyboard.press('Escape');
  await page.click('button[aria-label="find in page"]');
  await page.waitForSelector('.find-bar input, input[aria-label*="ind"]', {timeout: 30000}).catch(() => {});
  await attempt('Find works offline for the first time', async () => {
    for (let i = 0; i < 80 && !(RapierParts.ready('find')); i++) await new Promise(done => setTimeout(done, 100));
    const input = document.querySelector('.find-bar input, input[aria-label*="ind"]');
    return RapierParts.ready('find') && !!input;
  });
  await page.keyboard.press('Escape');
  await page.click('button[aria-label="settings"]');
  await page.waitForSelector('.settings-panel', {state: 'visible', timeout: 30000});
  await page.evaluate(() => [...document.querySelectorAll('.settings-panel button')].find(button => button.textContent.trim().toLowerCase() === 'report')?.click());
  await attempt('Settings and its feedback sheet open offline for the first time', async () => {
    for (let i = 0; i < 80 && !RapierParts.ready('sheets'); i++) await new Promise(done => setTimeout(done, 100));
    const ok = RapierParts.ready('sheets');
    return ok;
  });
} finally {
  await context.close().catch(() => {}); server.close(); rmSync(profile, {recursive: true, force: true});
}
const failed = results.filter(row => !row.ok);
console.log(failed.length ? `${failed.length} of ${results.length} FAILED` : `${results.length} passed`);
process.exit(failed.length ? 1 : 0);

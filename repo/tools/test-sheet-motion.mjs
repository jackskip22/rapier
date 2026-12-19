// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {extname, join, normalize} from 'node:path';
import {fileURLToPath} from 'node:url';
const {chromium} = createRequire(import.meta.url)('playwright');

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const TYPES = {'.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.woff2': 'font/woff2'};

async function withPage(fn) {
  const server = createServer(async (req, res) => {
    const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^[/\\]+/, '') || 'rapier.html';
    try { const body = await readFile(join(ROOT, path)); res.setHeader('content-type', TYPES[extname(path)] || 'application/octet-stream'); res.end(body); }
    catch { res.statusCode = 404; res.end(); }
  }).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const browser = await chromium.launch({executablePath: process.env.CHROMIUM || undefined});
  try {
    const page = await browser.newPage({viewport: {width: 1280, height: 800}, reducedMotion: 'no-preference'});
    await page.goto(`http://127.0.0.1:${server.address().port}/rapier.html`);
    await page.waitForSelector('#settings-overlay', {state: 'attached'});
    await page.waitForSelector('[aria-label="settings"]', {state: 'visible'});
    await page.waitForTimeout(300);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Animation.enable');
    await cdp.send('Animation.setPlaybackRate', {playbackRate: 0.1});
    return await fn(page);
  } finally { await browser.close(); server.close(); }
}

const track = (page, label) => page.evaluate(async label => {
  const overlay = document.getElementById('settings-overlay'), panel = overlay.querySelector('.settings-panel');
  document.querySelector(`[aria-label="${label}"]`).click();
  const rows = [];
  for (let i = 0; i < 160; i++) {
    const style = getComputedStyle(overlay);
    rows.push({x: Math.round(panel.getBoundingClientRect().left), opacity: +style.opacity, display: style.display});
    const settled = rows.length > 3 && rows.slice(-3).every(row => JSON.stringify(row) === JSON.stringify(rows.at(-1)))
      && (rows.at(-1).display === 'none' || rows.at(-1).opacity === 1);
    if (settled) break;
    await new Promise(resolve => setTimeout(resolve, 30));
  }
  return {rows, width: innerWidth};
}, label);

test('Settings slides in and fades in as it opens, and slides out and fades out as it closes', async () => {
  await withPage(async page => {
    const open = await track(page, 'settings');
    const end = open.rows.at(-1);
    assert.equal(end.opacity, 1, 'Settings ends open');
    assert.ok(open.rows.some(row => row.x > end.x && row.x < open.width), `Settings never moved in: ${JSON.stringify(open.rows)}`);
    assert.ok(open.rows.some(row => row.opacity > 0 && row.opacity < 1), `Settings never faded in: ${JSON.stringify(open.rows)}`);
    await page.waitForTimeout(400);
    const close = await track(page, 'close settings');
    assert.equal(close.rows.at(-1).display, 'none', 'Settings ends closed');
    const leaving = close.rows.filter(row => row.display !== 'none' && row.opacity > 0 && row.opacity < 1);
    assert.ok(leaving.length, `Settings vanished without fading out: ${JSON.stringify(close.rows)}`);
    assert.ok(leaving.some(row => row.x > end.x), `Settings vanished without sliding out: ${JSON.stringify(close.rows)}`);
  });
});

test('every sheet stays drawn while it leaves and arrives from its closed look', async () => {
  await withPage(async page => {
    const sheets = await page.evaluate(() => [...document.querySelectorAll('dialog.settings-overlay')].map(dialog => ({
      id: dialog.id || dialog.className, transition: getComputedStyle(dialog).transitionProperty})));
    assert.ok(sheets.length >= 3, `found ${sheets.length} sheets`);
    for (const sheet of sheets) for (const property of ['opacity', 'display', 'overlay'])
      assert.ok(sheet.transition.split(/,\s*/).includes(property), `${sheet.id} does not transition ${property}: ${sheet.transition}`);
  });
});

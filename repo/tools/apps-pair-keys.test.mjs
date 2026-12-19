// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, existsSync} from 'node:fs';
import {join} from 'node:path';
import {createRequire} from 'node:module';

const dist = new URL('../dist/chatgpt/', import.meta.url).pathname;
const id = 'ws_' + 'A'.repeat(43), origin = 'https://door.test';

async function pairedPage() {
  assert.ok(existsSync(join(dist, 'paired-editor.html')), 'build the page first: node tools/build.mjs');
  const {chromium} = createRequire(import.meta.url)('playwright');
  const browser = await chromium.launch();
  const page = await browser.newPage({viewport: {width: 1280, height: 900}});
  const decisions = [], errors = [];
  page.on('pageerror', error => errors.push(String(error)));
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/d/' + id) return route.fulfill({contentType: 'text/html', body: readFileSync(join(dist, 'paired-editor.html'))});
    if (url.pathname.startsWith('/editor-assets/')) return route.fulfill({contentType: 'text/plain', body: readFileSync(join(dist, url.pathname))});
    if (url.pathname === '/editor/' + id + '/admit') return route.fulfill({contentType: 'application/json', body: '{}'});
    if (url.pathname === '/editor/' + id) {
      const body = JSON.parse(route.request().postData() || '{}'), decision = body.params?.arguments?.decision;
      if (decision) decisions.push(decision);
      const value = decision === 'cancel' ? {outcome: 'cancelled'} : {outcome: 'waiting', pairingCode: 'ABCD'};
      return route.fulfill({contentType: 'application/json', body: JSON.stringify({jsonrpc: '2.0', id: body.id, result: {structuredContent: value}})});
    }
    return route.fulfill({status: 404, body: ''});
  });
  await page.goto(origin + '/d/' + id);
  await page.waitForFunction(() => /^[A-Z]{4}$/.test(document.querySelector('.rapier-app-pair-code')?.textContent || ''), null, {timeout: 30000});
  return {browser, page, decisions, errors};
}

test('Escape cancels the pairing pop-up wherever the focus is', async () => {
  const {browser, page, decisions, errors} = await pairedPage();
  try {
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.rapier-app-pairing'), null, {timeout: 5000}).catch(() => {});
    assert.deepEqual({decisions, open: await page.evaluate(() => !!document.querySelector('.rapier-app-pairing')), errors},
      {decisions: ['cancel'], open: false, errors: []});
  } finally { await browser.close(); }
});

test('a house sheet over the unadmitted page keeps its keys without an error', async () => {
  const {browser, page, errors} = await pairedPage();
  try {
    await page.evaluate(() => window.RapierMcpApp.showHome());
    await page.waitForFunction(() => [...document.querySelectorAll('.settings-overlay')].some(o => o.getAttribute('aria-hidden') === 'false' && /Your documents/.test(o.textContent)), null, {timeout: 5000});
    await page.waitForTimeout(100);
    await page.keyboard.press('a');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
    const sheet = await page.evaluate(() => [...document.querySelectorAll('.settings-overlay')].some(o => o.isConnected && o.getAttribute('aria-hidden') === 'false' && /Your documents/.test(o.textContent)));
    assert.deepEqual({errors, sheet}, {errors: [], sheet: false}, 'no key throws, and Escape closes the sheet');
  } finally { await browser.close(); }
});

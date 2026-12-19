// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
const {chromium} = createRequire(import.meta.url)('playwright');

const script = readFileSync(fileURLToPath(new URL('../editor/feedback.js', import.meta.url)), 'utf8');
const html = `<!doctype html><meta name="rapier-version" content="0.0.0-test"><div id="feedback-overlay"><input type="radio" name="feedback-kind" value="bug" checked>
<textarea id="feedback-message"></textarea><p id="feedback-explain"></p><p id="feedback-android-support" hidden></p><p id="feedback-android-reinstall" hidden></p>
<p id="feedback-status"></p><button id="feedback-submit">send</button><button id="feedback-close">x</button></div>
<button id="feedback-report-open">report</button>`;

async function run({blockPopups = false, android = false} = {}) {
  const browser = await chromium.launch({executablePath: process.env.CHROMIUM || undefined}), context = await browser.newContext(), page = await context.newPage();
  try {
    await context.route('https://rapier.website/**', route => route.fulfill({contentType: 'text/html', body: '<!doctype html>'}));
    await page.route('https://editor.test/', route => route.fulfill({contentType: 'text/html', body: html}));
    if (android) await page.addInitScript(() => { globalThis.__RAPIER_ANDROID_UPDATED = false; });
    await page.goto('https://editor.test/');
    await page.evaluate(() => { window._rapierUi = {refs: {settingsOverlay: null}}; window.closeDialog = () => {}; window.openDialog = () => {}; });
    await page.addScriptTag({content: script});
    if (blockPopups) await page.evaluate(() => { window.open = () => null; });
    await page.click('#feedback-report-open');
    const lines = await page.evaluate(() => ['feedback-android-support', 'feedback-android-reinstall'].map(id => !document.getElementById(id).hidden));
    await page.fill('#feedback-message', 'Feedback test report.');
    const popup = blockPopups ? null : context.waitForEvent('page');
    await page.click('#feedback-submit');
    let source = null;
    if (popup) {
      const url = (await popup).url();
      assert.match(url, /^https:\/\/rapier\.website\/feedback#r=/);
      source = JSON.parse(Buffer.from(new URL(url).hash.slice(3), 'base64url').toString('utf8')).source;
    }
    await page.waitForFunction(() => document.getElementById('feedback-status').textContent !== '');
    return {status: await page.textContent('#feedback-status'), error: await page.getAttribute('#feedback-status', 'data-error'), source, lines};
  } finally { await browser.close(); }
}

test('a tab that opened is not reported as an error, and the report says browser', async () => {
  const got = await run();
  assert.equal(got.status, 'Browser opened. It will confirm when your report is received.');
  assert.notEqual(got.error, 'true');
  assert.equal(got.source, 'browser');
  assert.deepEqual(got.lines, [false, false]);
});

test('the Android app says android-rapier and shows its support lines', async () => {
  const got = await run({android: true});
  assert.equal(got.source, 'android-rapier');
  assert.deepEqual(got.lines, [true, true]);
});

test('a blocked pop-up still says so and keeps the report', async () => {
  const got = await run({blockPopups: true});
  assert.equal(got.status, 'Could not open your browser. Your report is still here.');
  assert.equal(got.error, 'true');
});

test('the mounted dialog asks to report a bug or request a feature with no placeholder', async () => {
  const browser = await chromium.launch({executablePath: process.env.CHROMIUM || undefined}), context = await browser.newContext(), page = await context.newPage();
  try {
    await page.route('https://editor.test/', route => route.fulfill({contentType: 'text/html', body: '<!doctype html><button id="feedback-report-open">report</button>'}));
    await page.goto('https://editor.test/');
    await page.evaluate(() => { window._rapierUi = {refs: {settingsOverlay: null}}; window.closeDialog = () => {}; window.openDialog = () => {}; });
    await page.addScriptTag({content: script});
    assert.equal(await page.textContent('label[for="feedback-message"]'), 'Report a bug or request a feature');
    assert.equal(await page.getAttribute('#feedback-message', 'placeholder'), null);
    assert.equal((await page.textContent('#feedback-note')).trim(), "All feedback is received and actioned, but I cannot reply to these anonymous reports. If you would like a response, or if you have a more serious bug or feature request, please open an issue or discussion on GitHub instead: github.com/jackskip22");
    assert.equal(await page.getAttribute('#feedback-note a', 'href'), 'https://github.com/jackskip22');
    assert.equal(await page.getAttribute('#feedback-note a', 'target'), '_blank');
  } finally { await browser.close(); }
});

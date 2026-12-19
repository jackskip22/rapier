import test from 'node:test';
import assert from 'node:assert/strict';
import {rm} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sleep = ms => new Promise(r => setTimeout(r, ms));

test('Quote card is enabled when selecting words in a newly typed block and opening Settings -> Export', {timeout: 120_000}, async () => {
  assert.ok(existsSync(join(ROOT, 'rapier.html')), 'rapier.html must be built first');
  const {launch, openPage, serve} = await import('./witness.mjs');
  const {server, origin} = await serve(ROOT);
  const profile = `/tmp/quote-after-typing-${process.pid}-${Date.now()}`;
  const browser = await launch(profile);
  try {
    const page = await openPage(browser, null, null);
    await page.send('Emulation.setDeviceMetricsOverride', {width: 390, height: 844, deviceScaleFactor: 1, mobile: true});
    await page.send('Emulation.setTouchEmulationEnabled', {enabled: true, maxTouchPoints: 5});
    const ld = page.once('Page.loadEventFired', 60_000);
    await page.send('Page.navigate', {url: origin + '/rapier.html'});
    await ld;
    await page.runtimeSettled();
    await page.waitFor(`window.RapierAgentBrowser?.status().ready === true`, {timeout: 20000, label: 'rapier booted'});

    await page.evalFn(() => document.getElementById('btn-overflow')?.click());
    await page.waitFor(`document.getElementById('settings-overlay')?.classList.contains('open') === true`, {timeout: 10000});
    await page.evalFn(() => document.querySelector('#settings-overlay [data-action="new-document"]')?.click());
    await sleep(300);
    await page.evalFn(() => { const c = document.getElementById('confirm-accept'); if (c?.getClientRects().length) c.click(); });
    await page.waitFor(`rapier.document.source.read() === ''`, {timeout: 10000});
    await sleep(250);

    await page.tap('#editor-blocks .block-wrapper');
    await page.waitFor(`!!document.querySelector('#editor-blocks .block-wrapper--editing .block-edit')`, {timeout: 5000});
    await page.send('Input.insertText', {text: '# Ridge Walk'});
    await page.send('Input.dispatchKeyEvent', {type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13});
    await page.send('Input.dispatchKeyEvent', {type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13});
    await sleep(80);
    await page.send('Input.insertText', {text: 'Trail supplies for the southern mountain ridge walk.'});
    await sleep(100);

    const selected = await page.evalFn(() => {
      const edit = document.querySelector('#editor-blocks .block-wrapper--editing .block-edit');
      const walker = document.createTreeWalker(edit, NodeFilter.SHOW_TEXT);
      let text = null;
      for (let n; (n = walker.nextNode());) if (n.data.includes('Trail supplies')) { text = n; break; }
      const range = document.createRange();
      const start = text.data.indexOf('Trail supplies');
      range.setStart(text, start);
      range.setEnd(text, start + 'Trail supplies'.length);
      const sel = getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
      return sel.toString();
    });
    assert.equal(selected, 'Trail supplies');

    await page.evalFn(() => document.getElementById('btn-overflow')?.click());
    await page.waitFor(`document.getElementById('settings-overlay')?.classList.contains('open') === true`, {timeout: 10000});
    await page.evalFn(() => document.getElementById('settings-export-btn')?.click());
    await page.waitFor(`document.getElementById('export-overlay')?.classList.contains('open') === true`, {timeout: 10000});

    const disabled = await page.evalFn(() => document.getElementById('share-quote-card')?.getAttribute('aria-disabled'));
    assert.equal(disabled, 'false', 'Quote card should be enabled for words selected in a newly typed block');
    await page.close().catch(() => {});
  } finally {
    try { browser.proc.kill(); } catch {}
    server.close();
    await rm(profile, {recursive: true, force: true}).catch(() => {});
  }
});

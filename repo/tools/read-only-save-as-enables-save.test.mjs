import test from 'node:test';
import assert from 'node:assert/strict';
import {rm} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sleep = ms => new Promise(r => setTimeout(r, ms));

test('SAVE in open Settings un-greys once SAVE AS creates a writable file from a read-only external file', {timeout: 120_000}, async () => {
  assert.ok(existsSync(join(ROOT, 'rapier.html')), 'rapier.html must be built first');
  const {launch, openPage, serve} = await import('./witness.mjs');
  const {createHost} = await import('./android-sim/host.mjs');
  const {DEVICES} = await import('./android-sim/devices.mjs');
  const phone = DEVICES.find(d => d.id === 'typical-phone');
  const host = createHost({insets: phone.insets, windowHeight: phone.height, packs: []});
  const {server, origin} = await serve(ROOT);
  const profile = `/tmp/ro-save-as-${process.pid}-${Date.now()}`;
  const browser = await launch(profile);
  try {
    const page = await openPage(browser, null, null);
    await page.send('Emulation.setDeviceMetricsOverride', {width: phone.width, height: phone.height, deviceScaleFactor: 1, mobile: true});
    let boundOnPost = null; const initScripts = [];
    await host.attach({exposeBinding: async (_n, fn) => { boundOnPost = fn; }, addInitScript: async s => initScripts.push(s)});
    await page.send('Runtime.addBinding', {name: '__androidSimPostCdp'});
    page.listeners.push(m => {
      if (m.method === 'Runtime.bindingCalled' && m.params.name === '__androidSimPostCdp' && boundOnPost) {
        const [t, r] = JSON.parse(m.params.payload); void boundOnPost(null, t, r);
      }
    });
    host.bind({evaluate: async (fn, arg) => typeof fn === 'string' ? page.eval(fn) : page.evalFn(fn, arg)});
    await page.send('Page.addScriptToEvaluateOnNewDocument', {source: `window.__androidSimPost = (n, r) => window.__androidSimPostCdp(JSON.stringify([n, r]));`});
    for (const s of initScripts) await page.send('Page.addScriptToEvaluateOnNewDocument', {source: s});

    const ld = page.once('Page.loadEventFired', 60_000);
    await page.send('Page.navigate', {url: origin + '/rapier.html'});
    await ld;
    await page.runtimeSettled();
    await page.waitFor(`typeof rapier !== 'undefined' && window.RapierPlatform?.environment?.id === 'android'`, {timeout: 20000});

    await host.intake({name: 'shared-note.md', text: '# From Mail\n\nRead-only attachment.\n', readOnly: true});
    await page.waitFor(`[...document.querySelectorAll('#toast-root > .toast')].some(t => t.textContent.includes('Rapier is open from another app'))`, {timeout: 10000});

    await page.evalFn(() => document.getElementById('btn-overflow')?.click());
    await page.waitFor(`document.getElementById('settings-overlay')?.classList.contains('open') === true`, {timeout: 10000});
    assert.equal(await page.evalFn(() => document.getElementById('settings-save-btn')?.getAttribute('aria-disabled')), 'true');

    await page.evalFn(() => document.querySelector('[data-action="save-as-document"]')?.click());
    await page.waitFor(`[...document.querySelectorAll('#toast-root > .toast')].some(t => /Saved shared-note\.md/.test(t.textContent))`, {timeout: 10000});
    await sleep(100);

    assert.notEqual(await page.evalFn(() => document.getElementById('settings-save-btn')?.getAttribute('aria-disabled')), 'true',
      'SAVE button in open Settings must un-grey immediately once SAVE AS confirms');
    await page.close().catch(() => {});
  } finally {
    host.dispose();
    try { browser.proc.kill(); } catch {}
    server.close();
    await rm(profile, {recursive: true, force: true}).catch(() => {});
  }
});

// JPEG XL for Obsidian in the real Obsidian, for his side by side of every screen (5 Dec 19:58: "give me thorough side by
// side for that one so I can check we won't upset existing 100 users roughly"): one run per build, the same steps and
// screenshots each time, so the before (the release people have) and the after line up file for file. Each screen is
// taken in the dark and the light theme, at desktop size and at phone size (Obsidian's own mobile layout).
// Writes result.json and screenshots to $OUT. A product failure is a result (result.json says so), exit 0.
import {chromium} from 'playwright-core';
import {spawn} from 'node:child_process';
import {mkdirSync, writeFileSync, copyFileSync, readdirSync} from 'node:fs';

const out = process.env.OUT;
const vault = `${process.env.RUNNER_TEMP}/vault`;
const plugin = `${vault}/.obsidian/plugins/jpeg-xl`;
mkdirSync(out, {recursive: true});
mkdirSync(plugin, {recursive: true});
mkdirSync(`${vault}/Pictures`, {recursive: true});
for (const f of ['main.js', 'manifest.json', 'styles.css']) copyFileSync(`ci-inputs/${f}`, `${plugin}/${f}`);
// A screenshot-like PNG and a phone-like JPEG made by obsidian-ci.sh with ffmpeg.
copyFileSync('ci-inputs/shot.png', `${vault}/Pictures/shot.png`);
copyFileSync('ci-inputs/photo.jpg', `${vault}/Pictures/photo.jpg`);
writeFileSync(`${vault}/Note.md`, '# Pictures\n\n![[Pictures/shot.png]]\n\n![[Pictures/photo.jpg]]\n');
const config = `${process.env.HOME}/.config/obsidian`;
mkdirSync(config, {recursive: true});
writeFileSync(`${config}/obsidian.json`, JSON.stringify({vaults: {c0ffee00c0ffee00: {path: vault, ts: Date.now(), open: true}}}));

const result = {obsidian: process.env.OBSIDIAN_VERSION, steps: [], shots: [], console: []};
const step = (name, value = true) => { result.steps.push({name, value}); console.log(name, JSON.stringify(value)); };
const app = spawn(process.env.OBSIDIAN, ['--no-sandbox', '--remote-debugging-port=9222', '--disable-gpu',
  '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling'], {stdio: 'inherit'});
const pause = ms => new Promise(r => setTimeout(r, ms));
let browser;
try {
  for (let i = 0; i < 60 && !browser; i++) {
    try { browser = await chromium.connectOverCDP('http://127.0.0.1:9222'); } catch { await pause(1000); }
  }
  if (!browser) throw new Error('Obsidian did not open its debugging port');
  let page;
  for (let i = 0; i < 60 && !page; i++) {
    page = browser.contexts().flatMap(c => c.pages()).find(p => p.url().startsWith('app://'));
    if (!page) await pause(1000);
  }
  if (!page) throw new Error('No Obsidian window');
  page.on('console', m => { if (m.type() === 'error') result.console.push(m.text().slice(0, 300)); });
  page.on('pageerror', e => result.console.push('pageerror: ' + String(e?.stack || e).slice(0, 500)));
  await page.waitForFunction(() => globalThis.app?.workspace?.layoutReady === true, null, {timeout: 60000});
  // Community plugins on through Obsidian's own plugin manager (see video-shrinker.mjs for why not the trust dialog).
  await page.evaluate(async () => { await app.plugins.setEnable(true); return await app.plugins.enablePluginAndSave('jpeg-xl'); });
  await page.waitForFunction(() => !!app.plugins?.plugins?.['jpeg-xl'], null, {timeout: 30000});
  step('plugin loaded', await page.evaluate(() => app.plugins.plugins['jpeg-xl'].manifest.version));
  const closeAll = async () => { for (let i = 0; i < 8 && await page.locator('.modal-container').count(); i++) { await page.keyboard.press('Escape'); await pause(300); } };
  await closeAll();
  await page.evaluate(() => app.workspace.getLeaf().openFile(app.vault.getAbstractFileByPath('Note.md')));
  await pause(1500);

  const sizes = [['desktop', {width: 1440, height: 1000}, false], ['phone', {width: 390, height: 844}, true]];
  const themes = [['dark', 'obsidian'], ['light', 'moonstone']];
  const shot = async (name, el) => {
    await pause(500);
    const path = `${out}/${name}.png`;
    if (el) await page.locator(el).first().screenshot({path}); else await page.screenshot({path});
    result.shots.push(name);
  };
  for (const [size, view, mobile] of sizes) {
    await page.setViewportSize(view);
    await page.evaluate(m => { app.emulateMobile?.(m); }, mobile);
    await pause(1500);
    for (const [theme, id] of themes) {
      await page.evaluate(t => { app.changeTheme?.(t); document.body.classList.toggle('theme-dark', t === 'obsidian'); document.body.classList.toggle('theme-light', t !== 'obsidian'); }, id);
      await pause(500);
      const tag = `${size}-${theme}`;
      await closeAll();
      // 1. The note with its pictures, as people see it every day.
      await shot(`1-note-${tag}`);
      // 2. Settings, the plugin's tab, top and bottom.
      await page.evaluate(() => { app.setting.open(); app.setting.openTabById('jpeg-xl'); });
      await page.locator('.vertical-tab-content').first().waitFor({timeout: 10000});
      await page.evaluate(() => { for (const el of document.querySelectorAll('.vertical-tab-content-container, .vertical-tab-content')) el.scrollTop = 0; });
      await shot(`2-settings-top-${tag}`);
      await page.evaluate(() => { for (const el of document.querySelectorAll('.vertical-tab-content-container, .vertical-tab-content')) el.scrollTop = el.scrollHeight; });
      await shot(`3-settings-bottom-${tag}`);
      if (size === 'desktop' && theme === 'dark') {
        step('settings text', await page.locator('.vertical-tab-content').first().innerText());
      }
      await closeAll();
      // 3. The convert dialog for this note: the plan, before anything changes.
      await page.evaluate(() => app.commands.executeCommandById('jpeg-xl:convert-note'));
      await page.locator('.modal-container .modal').first().waitFor({timeout: 15000});
      await page.waitForFunction(() => !document.querySelector('.modal-container .modal')?.innerText.includes('Checking'), null, {timeout: 60000}).catch(() => {});
      await shot(`4-convert-dialog-${tag}`);
      await closeAll();
    }
  }
  // 4. Converting, the progress notice with its Cancel, then the result notice, at desktop size in the dark theme.
  await page.setViewportSize({width: 1440, height: 1000});
  await page.evaluate(() => { app.emulateMobile?.(false); app.changeTheme?.('obsidian'); });
  await pause(1500);
  await page.evaluate(() => app.workspace.getLeaf().openFile(app.vault.getAbstractFileByPath('Note.md')));
  await page.evaluate(() => app.commands.executeCommandById('jpeg-xl:convert-note'));
  await page.waitForFunction(() => [...document.querySelectorAll('.modal-container button')].some(b => /convert/i.test(b.textContent) && !b.disabled), null, {timeout: 60000});
  await page.evaluate(() => [...document.querySelectorAll('.modal-container button')].find(b => /convert/i.test(b.textContent)).click());
  await page.locator('.notice').first().waitFor({timeout: 15000});
  await shot('5-converting-desktop-dark');
  await page.waitForFunction(() => [...document.querySelectorAll('.notice')].some(n => !/Converting/.test(n.textContent)), null, {timeout: 120000}).catch(() => {});
  await shot('6-converted-desktop-dark');
  step('notices', await page.evaluate(() => [...document.querySelectorAll('.notice')].map(n => n.textContent)));
  step('vault Pictures folder', readdirSync(`${vault}/Pictures`));
  result.pass = result.shots.length >= 18;
} catch (e) {
  result.error = String(e?.stack || e).slice(0, 2000);
  result.pass = false;
  try { const p = browser?.contexts().flatMap(c => c.pages()).find(x => x.url().startsWith('app://')); if (p) await p.screenshot({path: `${out}/error.png`}); } catch {}
} finally {
  writeFileSync(`${out}/result.json`, JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
  await browser?.close().catch(() => {});
  app.kill();
}

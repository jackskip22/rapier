// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import {chmod, mkdir, readFile, rm, writeFile} from 'node:fs/promises';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const root = resolve(process.argv[2]);
const elf = process.env.RAPIER_ELF || join(repo, 'dist/linux/rapier-linux');
const browserBin = process.env.RAPIER_CHROME || process.env.RAPIER_CHROMIUM || '/usr/bin/chromium';
const basePort = Number(process.env.RAPIER_CDP_PORT || '9340');
const shellQuote = s => "'" + s.replaceAll("'", "'\\''") + "'";

await rm(root, {recursive: true, force: true});
await mkdir(root, {recursive: true});

const waylandSocket = join(root, 'wayland-test');
const waylandServer = createServer(c => c.end());
await new Promise(done => waylandServer.listen(waylandSocket, done));
waylandServer.unref();

class CdpPage {
  constructor(target, ws) {
    this.id = target.id;
    this.url = target.url;
    this.ws = ws;
    this.seq = 0;
    this.pending = new Map();
    ws.addEventListener('message', ev => {
      const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8'));
      if (msg.id && this.pending.has(msg.id)) {
        const {resolve, reject} = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else resolve(msg.result || {});
      }
    });
    const rejectAll = () => {
      for (const {reject} of this.pending.values()) reject(new Error('CDP socket closed'));
      this.pending.clear();
    };
    ws.addEventListener('close', rejectAll);
    ws.addEventListener('error', rejectAll);
  }

  static async connect(target) {
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((res, rej) => {
      const t = setTimeout(() => { try { ws.close(); } catch {} rej(new Error('WS connect timeout')); }, 5000);
      ws.addEventListener('open', () => { clearTimeout(t); res(); }, {once: true});
      ws.addEventListener('error', e => { clearTimeout(t); rej(e); }, {once: true});
    });
    const page = new CdpPage(target, ws);
    await page.cdp('Runtime.enable');
    return page;
  }

  cdp(method, params = {}, timeoutMs = 10000) {
    return new Promise((resolve, reject) => {
      if (this.ws.readyState !== WebSocket.OPEN) return reject(new Error('CDP socket not open'));
      const id = ++this.seq;
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error('CDP timeout: ' + method));
        }
      }, timeoutMs);
      this.pending.set(id, {
        resolve: v => { clearTimeout(timer); resolve(v); },
        reject: e => { clearTimeout(timer); reject(e); },
      });
      this.ws.send(JSON.stringify({id, method, params}));
    });
  }

  async evaluate(expression) {
    const res = await this.cdp('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error('Page evaluation failed: ' + (res.exceptionDetails.text || JSON.stringify(res.exceptionDetails)));
    }
    return res.result?.value;
  }

  async waitFor(expression, timeoutMs = 12000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        const val = await this.evaluate(expression);
        if (val) return val;
      } catch {}
      await new Promise(r => setTimeout(r, 80));
    }
    throw new Error('Timed out waiting for: ' + expression);
  }

  async pressCtrl(key, code, vk) {
    await this.cdp('Page.bringToFront').catch(() => {});
    await this.cdp('Input.dispatchKeyEvent', {
      type: 'keyDown', modifiers: 2, key: 'Control', code: 'ControlLeft',
      windowsVirtualKeyCode: 17, nativeVirtualKeyCode: 17,
    });
    await this.cdp('Input.dispatchKeyEvent', {
      type: 'keyDown', modifiers: 2, key, code,
      windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk,
    });
    await this.cdp('Input.dispatchKeyEvent', {
      type: 'keyUp', modifiers: 2, key, code,
      windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk,
    });
    await this.cdp('Input.dispatchKeyEvent', {
      type: 'keyUp', modifiers: 0, key: 'Control', code: 'ControlLeft',
      windowsVirtualKeyCode: 17, nativeVirtualKeyCode: 17,
    });
  }

  async openSource() {
    const isSourceVisible = `(() => {
      const el = document.querySelector('#source-textarea');
      return Boolean(el && !el.hidden && el.offsetParent !== null && !el.readOnly);
    })()`;
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      if (await this.evaluate(isSourceVisible).catch(() => false)) return;
      await this.pressCtrl('/', 'Slash', 191);
      for (let i = 0; i < 8; i++) {
        await new Promise(r => setTimeout(r, 80));
        if (await this.evaluate(isSourceVisible).catch(() => false)) return;
      }
      await this.evaluate(`(() => {
        const btn = document.querySelector('#view-btn-source');
        if (!btn || btn.disabled) return false;
        const overlay = document.querySelector('#settings-overlay');
        const wasClosed = overlay?.getAttribute('aria-hidden') !== 'false';
        if (wasClosed) document.querySelector('#btn-overflow')?.click();
        btn.click();
        if (wasClosed && overlay?.getAttribute('aria-hidden') === 'false') {
          document.querySelector('#btn-overflow')?.click();
        }
        return true;
      })()`).catch(() => {});
      for (let i = 0; i < 8; i++) {
        await new Promise(r => setTimeout(r, 80));
        if (await this.evaluate(isSourceVisible).catch(() => false)) return;
      }
    }
    throw new Error('Timed out opening #source-textarea');
  }

  async fillSource(text) {
    await this.openSource();
    await this.cdp('Page.bringToFront').catch(() => {});
    const hadContent = await this.evaluate(`(() => {
      const el = document.querySelector('#source-textarea');
      el.focus();
      el.selectionStart = 0;
      el.selectionEnd = el.value.length;
      return el.value.length > 0;
    })()`);
    if (hadContent && text.length === 0) {
      await this.cdp('Input.dispatchKeyEvent', {type: 'keyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8, nativeVirtualKeyCode: 8});
      await this.cdp('Input.dispatchKeyEvent', {type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8, nativeVirtualKeyCode: 8});
    } else {
      await this.cdp('Input.insertText', {text});
    }
  }

  async typeAtEnd(text) {
    await this.cdp('Page.bringToFront').catch(() => {});
    await this.evaluate(`(() => {
      const el = document.querySelector('#source-textarea');
      el.focus();
      el.selectionStart = el.selectionEnd = el.value.length;
      return true;
    })()`);
    await this.cdp('Input.insertText', {text});
  }

  async sourceValue() {
    await this.openSource();
    return this.evaluate(`document.querySelector('#source-textarea').value`);
  }

  async filename() {
    return this.evaluate(`document.querySelector('#filename-btn')?.textContent || ''`);
  }

  async closeWindow() {
    await this.cdp('Page.close').catch(() => {});
    this.disconnect();
  }

  disconnect() {
    try { this.ws.close(); } catch {}
  }
}

const results = [];
let portCounter = 0;

async function makeHarness(name) {
  const dir = join(root, name);
  const xdgBase = process.env.RAPIER_XDG_ROOT ? join(resolve(process.env.RAPIER_XDG_ROOT), name) : dir;
  const port = String(basePort + (portCounter++));
  const endpoint = 'http://127.0.0.1:' + port;
  const pidFile = join(dir, 'browser.pid');
  await mkdir(dir, {recursive: true});
  await mkdir(xdgBase, {recursive: true});
  const wrapper = join(dir, 'browser');
  const headlessFlag = process.env.RAPIER_HEADED === '1' ? '--disable-gpu --disable-features=Vulkan ' : '--headless ';
  await writeFile(
    wrapper,
    '#!/bin/sh\n' +
    'case " $* " in *" --remote-debugging-pipe "*) printf "%s" "$$" > ' + shellQuote(pidFile) + ' ;; esac\n' +
    'exec ' + shellQuote(browserBin) + ' ' + headlessFlag + '--no-sandbox --disable-dev-shm-usage --remote-debugging-port=' + port + ' "$@"\n'
  );
  await chmod(wrapper, 0o755);
  const env = {
    ...process.env,
    WAYLAND_DISPLAY: process.env.RAPIER_HEADED === '1' ? '' : waylandSocket,
    RAPIER_BROWSER: wrapper,
    XDG_DATA_HOME: join(xdgBase, 'data'),
    XDG_CACHE_HOME: join(xdgBase, 'cache'),
    XDG_CONFIG_HOME: join(xdgBase, 'config'),
    RAPIER_CDP: endpoint,
  };
  let app = null;
  const openSockets = new Map();

  async function listTargets() {
    const res = await fetch(endpoint + '/json/list', {signal: AbortSignal.timeout(1500)});
    const list = await res.json();
    return list.filter(t => t.type === 'page' && String(t.url || '').startsWith('https://rapier.local/'));
  }

  async function getPages() {
    const targets = await listTargets();
    const aliveIds = new Set(targets.map(t => t.id));
    for (const [id, p] of openSockets.entries()) {
      if (!aliveIds.has(id) || p.ws.readyState !== WebSocket.OPEN) {
        p.disconnect();
        openSockets.delete(id);
      }
    }
    const pages = [];
    for (const t of targets) {
      let p = openSockets.get(t.id);
      if (!p) {
        p = await CdpPage.connect(t);
        openSockets.set(t.id, p);
      }
      pages.push(p);
    }
    return pages;
  }

  async function isReady(page) {
    return Boolean(await Promise.race([
      page.evaluate(`globalThis.RapierPlatform?.environment?.id === 'linux' && Boolean(globalThis.Rapier) && typeof _rapierBootstrapRuntime !== 'undefined' && _rapierBootstrapRuntime.complete === true && !document.querySelector('#view-btn-source')?.disabled`),
      new Promise(r => setTimeout(() => r(false), 1200)),
    ]).catch(() => false));
  }

  async function waitWindows(count, timeoutMs = 18000) {
    const deadline = Date.now() + timeoutMs;
    let lastLen = 0;
    let lastDetail = '';
    while (Date.now() < deadline) {
      try {
        const targets = await listTargets();
        lastLen = targets.length;
        lastDetail = targets.map(t => t.url).join(',');
        if (targets.length === count) {
          const pages = await getPages();
          if (pages.length === count) {
            let allOk = true;
            for (const p of pages) {
              if (!await isReady(p)) {
                allOk = false;
                break;
              }
            }
            if (allOk) return pages;
          }
        }
      } catch (e) {
        lastDetail = String(e.message || e);
      }
      if (app && (app.exitCode !== null || app.signalCode !== null)) {
        throw new Error(`Host exited while waiting for ${count} window(s) (code=${app.exitCode}, signal=${app.signalCode})`);
      }
      await new Promise(r => setTimeout(r, 120));
    }
    throw new Error(`Expected ${count} Rapier window(s), got ${lastLen} (${lastDetail})`);
  }

  async function start(args = [], expectedWindows = 1) {
    app = spawn(elf, args, {env, stdio: ['ignore', 'pipe', 'pipe']});
    let stderr = '';
    app.stderr.on('data', d => { stderr += d.toString('utf8'); });
    let connected = false;
    for (let i = 0; i < 150; i++) {
      try {
        await listTargets();
        connected = true;
        break;
      } catch {}
      if (app.exitCode !== null || app.signalCode !== null) {
        throw new Error(`Host exited early (code=${app.exitCode}, signal=${app.signalCode}): ${stderr}`);
      }
      await new Promise(r => setTimeout(r, 100));
    }
    assert(connected, 'Chromium CDP did not answer on ' + endpoint + ': ' + stderr);
    const pages = await waitWindows(expectedWindows);
    return {app, pages, getStderr: () => stderr};
  }

  function disconnectAll() {
    for (const p of openSockets.values()) p.disconnect();
    openSockets.clear();
  }

  async function waitHostExit(timeoutMs = 15000) {
    if (!app) return {code: 0, signal: null};
    if (app.exitCode !== null || app.signalCode !== null) {
      const res = {code: app.exitCode, signal: app.signalCode};
      disconnectAll();
      app = null;
      return res;
    }
    const res = await Promise.race([
      once(app, 'exit').then(([code, signal]) => ({code, signal})),
      new Promise((_, reject) => setTimeout(() => reject(new Error('Host did not exit within ' + timeoutMs + 'ms')), timeoutMs)),
    ]);
    disconnectAll();
    app = null;
    return res;
  }

  async function forceCleanup() {
    disconnectAll();
    try {
      const v = await (await fetch(endpoint + '/json/version', {signal: AbortSignal.timeout(1500)})).json();
      if (v.webSocketDebuggerUrl) {
        const bws = new WebSocket(v.webSocketDebuggerUrl);
        await new Promise((res, rej) => {
          bws.addEventListener('open', res, {once: true});
          bws.addEventListener('error', rej, {once: true});
        });
        bws.send(JSON.stringify({id: 1, method: 'Browser.close', params: {}}));
        await new Promise(r => setTimeout(r, 100));
        bws.close();
      }
    } catch {}
    try {
      const pid = Number((await readFile(pidFile, 'utf8')).trim());
      if (pid > 0) process.kill(pid, 'SIGKILL');
    } catch {}
    if (app && app.exitCode === null && app.signalCode === null) {
      try { app.kill('SIGKILL'); } catch {}
      await once(app, 'exit').catch(() => {});
    }
    app = null;
    if (xdgBase !== dir) {
      await rm(xdgBase, {recursive: true, force: true}).catch(() => {});
    }
  }

  return {dir, env, pidFile, listTargets, getPages, isReady, waitWindows, start, waitHostExit, forceCleanup};
}

async function runCase(name, fn) {
  const h = await makeHarness(name.replace(/[^a-z0-9]+/gi, '-').toLowerCase());
  try {
    const detail = await fn(h);
    results.push({name, status: 'PASS', detail});
    console.log('PASS', name, JSON.stringify(detail));
  } catch (err) {
    results.push({name, status: 'FAIL', error: String(err.stack || err)});
    console.error('FAIL', name, err.message || err);
  } finally {
    await h.forceCleanup();
  }
}

await runCase('new never-saved document keeps work across window close', async h => {
  const {pages} = await h.start(['--new'], 1);
  const page = pages[0];
  await page.waitFor(`typeof rapier !== 'undefined' && rapier.identity?.epoch >= 2 && (document.querySelector('#filename-btn')?.getAttribute('aria-label') || '').startsWith('rename untitled.md')`);
  const prefix = '# Never saved\n\nUnsaved Linux draft: café 🌿.';
  const tail = '\nTyped right before window close.';
  const expected = prefix + tail;
  await page.fillSource(prefix);
  await page.waitFor(`!document.querySelector('#filename-dirty').hidden`);
  await page.typeAtEnd(tail);
  await page.closeWindow();
  const exit = await h.waitHostExit();
  assert.equal(exit.code, 0, 'host exited cleanly on window close');

  const reopened = await h.start([], 1);
  const page2 = reopened.pages[0];
  await page2.waitFor(`(document.querySelector('#filename-btn')?.getAttribute('aria-label') || '').startsWith('rename untitled.md')`);
  await page2.waitFor(`!document.querySelector('#filename-dirty').hidden`);
  assert.equal(await page2.sourceValue(), expected);
  return {chars: expected.length};
});

await runCase('saved files edited without saving keep both windows across Ctrl+Q', async h => {
  const alphaPath = join(h.dir, 'alpha.md');
  const betaPath = join(h.dir, 'beta.md');
  const alphaSaved = '# Alpha\n\nSaved alpha baseline.\n';
  const betaSaved = '# Beta\n\nSaved beta baseline.\n';
  const alphaDraft = '# Alpha\n\nUnsaved alpha work 🌿.\nSecond line.';
  const betaDraft = '# Beta\n\nUnsaved beta work ☕.\nSecond line.';
  await writeFile(alphaPath, alphaSaved);
  await writeFile(betaPath, betaSaved);

  await h.start([alphaPath], 1);
  const second = spawnSync(elf, [betaPath], {env: h.env, encoding: 'utf8'});
  assert.equal(second.status, 0, second.stderr);
  const pages = await h.waitWindows(2);

  for (const p of pages) {
    await p.waitFor(`['alpha', 'beta'].includes(document.querySelector('#filename-btn')?.textContent || '')`);
  }
  const byName = async list => {
    const map = new Map();
    for (const p of list) map.set(await p.filename(), p);
    return map;
  };
  const openMap = await byName(pages);
  const alphaPage = openMap.get('alpha');
  const betaPage = openMap.get('beta');
  assert(alphaPage && betaPage, 'both alpha and beta windows opened');

  await alphaPage.openSource();
  await betaPage.openSource();

  await alphaPage.fillSource(alphaDraft.slice(0, -12));
  await alphaPage.waitFor(`!document.querySelector('#filename-dirty').hidden`);
  await alphaPage.typeAtEnd(alphaDraft.slice(-12));

  await betaPage.fillSource(betaDraft.slice(0, -12));
  await betaPage.waitFor(`!document.querySelector('#filename-dirty').hidden`);
  await betaPage.typeAtEnd(betaDraft.slice(-12));

  await betaPage.pressCtrl('q', 'KeyQ', 81);
  const exit = await h.waitHostExit();
  assert.equal(exit.code, 0, 'Ctrl+Q exited cleanly');
  assert.equal(await readFile(alphaPath, 'utf8'), alphaSaved, 'alpha disk file untouched before save');
  assert.equal(await readFile(betaPath, 'utf8'), betaSaved, 'beta disk file untouched before save');

  const reopened = await h.start([], 2);
  for (const p of reopened.pages) {
    await p.waitFor(`['alpha', 'beta'].includes(document.querySelector('#filename-btn')?.textContent || '')`);
  }
  const reopenedMap = await byName(reopened.pages);
  const alphaReopened = reopenedMap.get('alpha');
  const betaReopened = reopenedMap.get('beta');
  assert(alphaReopened && betaReopened, 'both alpha and beta windows reopened');

  for (const [p, expected] of [[alphaReopened, alphaDraft], [betaReopened, betaDraft]]) {
    await p.waitFor(`!document.querySelector('#filename-dirty').hidden`);
    assert.equal(await p.evaluate(`RapierPlatform.files.hasWritable(Rapier.document.authority())`), true);
    assert.equal(await p.sourceValue(), expected);
  }
  return {windowsReopened: 2, alphaChars: alphaDraft.length, betaChars: betaDraft.length};
});

await runCase('host SIGTERM logout keeps unsaved work', async h => {
  const filePath = join(h.dir, 'logout.md');
  const saved = '# Logout\n\nSaved baseline.\n';
  const prefix = '# Logout\n\nUnsaved words before logout';
  const tail = ' and final typed chars.';
  const expected = prefix + tail;
  await writeFile(filePath, saved);

  const {app, pages} = await h.start([filePath], 1);
  const page = pages[0];
  await page.waitFor(`document.querySelector('#filename-btn')?.textContent === 'logout'`);
  await page.fillSource(prefix);
  await page.waitFor(`!document.querySelector('#filename-dirty').hidden`);
  await page.typeAtEnd(tail);

  app.kill('SIGTERM');
  await h.waitHostExit();
  assert.equal(await readFile(filePath, 'utf8'), saved);

  const reopened = await h.start([], 1);
  const page2 = reopened.pages[0];
  await page2.waitFor(`document.querySelector('#filename-btn')?.textContent === 'logout'`);
  await page2.waitFor(`!document.querySelector('#filename-dirty').hidden`);
  assert.equal(await page2.evaluate(`RapierPlatform.files.hasWritable(Rapier.document.authority())`), true);
  assert.equal(await page2.sourceValue(), expected);
  return {chars: expected.length};
});

await runCase('browser killed under host keeps work backed up before death', async h => {
  const filePath = join(h.dir, 'killed.md');
  const saved = '# Browser kill\n\nSaved baseline.\n';
  const expected = '# Browser kill\n\nBacked up before browser SIGKILL 🌿.\n';
  await writeFile(filePath, saved);

  const {pages} = await h.start([filePath], 1);
  const page = pages[0];
  await page.waitFor(`document.querySelector('#filename-btn')?.textContent === 'killed'`);
  await page.fillSource(expected);
  await page.waitFor(`!document.querySelector('#filename-dirty').hidden`);
  await new Promise(r => setTimeout(r, 450));

  const browserPid = Number((await readFile(h.pidFile, 'utf8')).trim());
  assert(browserPid > 0, 'recorded browser pid');
  process.kill(browserPid, 'SIGKILL');
  await h.waitHostExit();

  const reopened = await h.start([], 1);
  const page2 = reopened.pages[0];
  await page2.waitFor(`document.querySelector('#filename-btn')?.textContent === 'killed'`);
  await page2.waitFor(`!document.querySelector('#filename-dirty').hidden`);
  assert.equal(await page2.sourceValue(), expected);
  return {browserPid, chars: expected.length};
});

await runCase('window with nothing unsaved closes and is not reopened', async h => {
  const clean1Path = join(h.dir, 'clean1.md');
  const dirty2Path = join(h.dir, 'dirty2.md');
  const clean3Path = join(h.dir, 'clean3.md');
  await writeFile(clean1Path, '# Clean 1\n\nUntouched window 1.\n');
  await writeFile(dirty2Path, '# Dirty 2\n\nSaved baseline.\n');
  await writeFile(clean3Path, '# Clean 3\n\nUntouched window 3.\n');

  await h.start([clean1Path], 1);
  assert.equal(spawnSync(elf, [dirty2Path], {env: h.env, encoding: 'utf8'}).status, 0);
  assert.equal(spawnSync(elf, [clean3Path], {env: h.env, encoding: 'utf8'}).status, 0);
  const pages = await h.waitWindows(3);
  for (const p of pages) {
    await p.waitFor(`['clean1', 'dirty2', 'clean3'].includes(document.querySelector('#filename-btn')?.textContent || '')`);
  }
  const map = new Map();
  for (const p of pages) map.set(await p.filename(), p);

  await map.get('clean3').closeWindow();
  await h.waitWindows(2);
  await map.get('clean1').closeWindow();
  await h.waitWindows(1);

  const dirtyDraft = '# Dirty 2\n\nOnly this window holds unsaved work.\n';
  const dirtyPage = map.get('dirty2');
  await dirtyPage.fillSource(dirtyDraft);
  await dirtyPage.waitFor(`!document.querySelector('#filename-dirty').hidden`);
  await dirtyPage.pressCtrl('q', 'KeyQ', 81);
  const exit = await h.waitHostExit();
  assert.equal(exit.code, 0);

  const reopened = await h.start([], 1);
  await new Promise(r => setTimeout(r, 1200));
  assert.equal((await h.listTargets()).length, 1, 'clean windows did not reopen');
  const onlyPage = reopened.pages[0];
  await onlyPage.waitFor(`document.querySelector('#filename-btn')?.textContent === 'dirty2'`);
  assert.equal(await onlyPage.sourceValue(), dirtyDraft);
  return {reopenedCount: 1, reopenedFile: 'dirty2'};
});

await runCase('closing a saved file straight after typing keeps the words and Restore brings them back', async h => {
  const path = join(h.dir, 'bound.md');
  await writeFile(path, '# Bound\n\nBase line.\n');
  const {pages} = await h.start([path], 1);
  const page = pages[0];
  await page.waitFor(`document.querySelector('#filename-btn')?.textContent === 'bound'`);
  await page.openSource();
  const tail = '\nTyped right before the close.';
  await page.typeAtEnd(tail);
  await page.closeWindow();
  const exit = await h.waitHostExit();
  assert.equal(exit.code, 0, 'host exited cleanly on window close');

  const reopened = await h.start([path], 1);
  const again = reopened.pages[0];
  await again.waitFor(`document.querySelector('#filename-btn')?.textContent === 'bound'`);
  const disk = await readFile(path, 'utf8');
  if (!disk.includes('Typed right before the close.')) {
    await again.waitFor(`[...document.querySelectorAll('#toast-root button')].some(b => /restore/i.test(b.textContent))`);
    await again.evaluate(`[...document.querySelectorAll('#toast-root button')].find(b => /restore/i.test(b.textContent)).click()`);
    await again.waitFor(`document.querySelector('#confirm-overlay')?.getAttribute('aria-hidden') === 'false'`);
    await again.evaluate(`document.querySelector('#confirm-accept').click()`);
    await again.waitFor(`document.querySelector('#editor-blocks')?.innerText.includes('Typed right before the close.')`, 20000);
  }
  return {onDisk: disk.includes('Typed right before the close.'), restored: !disk.includes('Typed right before the close.')};
});

await runCase('a file opened while Notes is open opens in its own window and Notes stays', async h => {
  const path = join(h.dir, 'while-notes.md');
  await writeFile(path, '# While notes\n\nOpened with Notes open.\n');
  const {pages} = await h.start(['--notes'], 1);
  await pages[0].waitFor(`document.body.classList.contains('rapier-notes-open') && !!document.querySelector('[data-notes-act="menu"]')`, 30000);
  await new Promise(r => setTimeout(r, 1000));
  const second = spawnSync(elf, [path], {env: h.env, encoding: 'utf8'});
  assert.equal(second.status, 0, second.stderr);
  const both = await h.waitWindows(2);
  const view = page => page.evaluate(`({name: document.querySelector('#filename-btn')?.textContent, notes: (() => { const d = document.querySelector('[role="dialog"][aria-label="Notes"]'); return !!d && d.getClientRects().length > 0; })(), words: (document.querySelector('#editor-blocks')?.innerText || '').includes('Opened with Notes open.')})`);
  const states = await Promise.all(both.map(view));
  const file = states.find(state => state.name === 'while-notes');
  assert(file, 'a window holds the file: ' + JSON.stringify(states));
  assert.equal(file.notes, false, 'the file window is not covered by Notes');
  assert.equal(file.words, true, 'the file window shows the file');
  assert(states.some(state => state.notes), 'the Notes window is still open');
  return states;
});

await writeFile(join(root, 'quit-unsaved.json'), JSON.stringify({results}, null, 2) + '\n');
waylandServer.close();
const failed = results.filter(r => r.status !== 'PASS');
if (failed.length > 0) {
  process.exit(1);
}

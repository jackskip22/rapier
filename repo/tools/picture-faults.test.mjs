import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {spawn, execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {browserCase} from './browser-case.mjs';
import {createMediaPlayback} from '../images/playback.mjs';
import {inspectGIF} from '../images/gif.mjs';
import {installImageInspectionWorker} from '../images/inspection.mjs';
import {readNativeJXL} from '../images/jxl-native.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const defaultRepoDir = path.resolve(here, '..');
const serveRoot = path.resolve(process.env.RAPIER_TEST_ROOT || defaultRepoDir);
const ANIMATED_JXL_B64 = '/woYAAYISgBATAgGAQBAAEs4aQjJDQjg/kQJ2AUI4gAIBrMEAAAEAEAASzhpCMkN9ycARAnYBQjiAA==';
const ANIMATED_GIF_URL = 'data:image/gif;base64,R0lGODlhBAAEAPAAAD/MAP9mACH/C05FVFNDQVBFMi4wAwEAAAAh+QQJCgAAACwAAAAABAAEAAACB4SPqcvtD4IAIfkECQoAAAAsAAAAAAQABAAAAgeEj6nL7Q+CADs=';
const ANIMATED_JXL_URL = 'data:image/jxl;base64,' + ANIMATED_JXL_B64;
const MIME = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.wasm': 'application/wasm', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2'};

function findBrowser(candidates, envName) {
  const fromEnv = process.env[envName];
  if (fromEnv && fs.existsSync(fromEnv)) return fromEnv;
  for (const item of candidates) {
    if (item.startsWith('/') && fs.existsSync(item)) return item;
    try {
      const found = execFileSync('which', [item], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']}).trim();
      if (found && fs.existsSync(found)) return found;
    } catch {}
  }
  return null;
}

const CHROMIUM_BIN = findBrowser(['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome', 'chromium', 'google-chrome'], 'RAPIER_CHROME');
const FIREFOX_BIN = findBrowser(['/home/box/.local/bin/firefox', '/home/box/tools/firefox-159.0.1/firefox/firefox', '/usr/bin/firefox', 'firefox'], 'RAPIER_FIREFOX');

async function startRepoServer(host) {
  const server = http.createServer(async (req, res) => {
    try {
      const pathname = decodeURIComponent(new URL(req.url, 'http://' + host).pathname);
      const rel = pathname === '/' ? 'rapier.html' : pathname.slice(1);
      let full = path.resolve(serveRoot, rel);
      if (!full.startsWith(serveRoot)) { res.writeHead(403); res.end(); return; }
      if (!fs.existsSync(full) && serveRoot !== defaultRepoDir) {
        const fallback = path.resolve(defaultRepoDir, rel);
        if (fallback.startsWith(defaultRepoDir) && fs.existsSync(fallback)) full = fallback;
      }
      const bytes = await fsp.readFile(full);
      res.writeHead(200, {'content-type': MIME[path.extname(full)] || 'application/octet-stream', 'cache-control': 'no-store'});
      res.end(bytes);
    } catch { res.writeHead(404); res.end('not found'); }
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, host, resolve); });
  return {server, port: server.address().port, host};
}

async function openChromiumSession() {
  for (const host of ['127.0.0.1', '127.0.0.2']) {
    let srv = null, proc = null, profileDir = null, ws = null;
    try {
      srv = await startRepoServer(host);
      profileDir = await fsp.mkdtemp(path.join(process.env.TMPDIR || '/tmp', 'rapier-pf-chrome-'));
      proc = spawn(CHROMIUM_BIN, ['--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--remote-debugging-address=' + host, '--remote-debugging-port=0', '--window-size=1080,1500', '--user-data-dir=' + profileDir, 'about:blank'], {stdio: ['ignore', 'pipe', 'pipe']});
      const debugAddr = await new Promise((resolve, reject) => {
        let err = '';
        const timer = setTimeout(() => reject(new Error('CDP start timeout: ' + err)), 12000);
        proc.stderr.on('data', chunk => {
          err += chunk.toString();
          const m = /DevTools listening on ws:\/\/([^/]+)\//.exec(err);
          if (m) { clearTimeout(timer); resolve(m[1]); }
        });
        proc.once('exit', code => { clearTimeout(timer); reject(new Error('Chromium exited ' + code)); });
      });
      let target = null;
      for (let i = 0; i < 40 && !target; i++) {
        const list = await (await fetch('http://' + debugAddr + '/json/list')).json().catch(() => []);
        target = list.find(entry => entry.type === 'page' && entry.url === 'about:blank') || list.find(entry => entry.type === 'page');
        if (!target) await new Promise(r => setTimeout(r, 75));
      }
      if (!target?.webSocketDebuggerUrl) throw new Error('No page target on ' + host);
      ws = new WebSocket(target.webSocketDebuggerUrl);
      await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
      let seq = 1;
      const pending = new Map(), exceptions = [];
      ws.onmessage = event => {
        const msg = JSON.parse(event.data);
        if (msg.id && pending.has(msg.id)) {
          const waiter = pending.get(msg.id); pending.delete(msg.id);
          if (msg.error) waiter.reject(new Error(JSON.stringify(msg.error))); else waiter.resolve(msg.result);
        } else if (msg.method === 'Runtime.exceptionThrown') exceptions.push(msg.params.exceptionDetails);
      };
      const send = (method, params = {}) => new Promise((resolve, reject) => { const id = seq++; pending.set(id, {resolve, reject}); ws.send(JSON.stringify({id, method, params})); });
      const evaluate = async expression => {
        const out = await send('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true});
        if (out.exceptionDetails) throw new Error(out.exceptionDetails.exception?.description || out.exceptionDetails.text);
        return out.result?.value;
      };
      await send('Page.enable');
      await send('Runtime.enable');
      await send('Page.bringToFront');
      await send('Page.navigate', {url: 'http://' + host + ':' + srv.port + '/rapier.html'});
      let booted = false;
      const href = await evaluate('location.href').catch(() => '');
      if (String(href).startsWith('chrome-error:')) throw new Error('Navigation blocked on ' + host);
      for (let i = 0; i < 80 && !booted; i++) {
        booted = await evaluate("typeof window.Rapier?.document?.openPayload === 'function' && !!document.querySelector('#editor-blocks .block-wrapper')").catch(() => false);
        if (!booted) await new Promise(r => setTimeout(r, 100));
      }
      if (!booted) throw new Error('Editor did not boot on ' + host);
      return {
        exceptions, send, evaluate,
        async close() {
          try { ws?.close(); } catch {}
          try { proc?.kill('SIGKILL'); } catch {}
          try { srv?.server.close(); } catch {}
          await new Promise(r => setTimeout(r, 120));
          if (profileDir) await fsp.rm(profileDir, {recursive: true, force: true}).catch(() => {});
        }
      };
    } catch (err) {
      try { ws?.close(); } catch {}
      try { proc?.kill('SIGKILL'); } catch {}
      try { srv?.server.close(); } catch {}
      await new Promise(r => setTimeout(r, 120));
      if (profileDir) await fsp.rm(profileDir, {recursive: true, force: true}).catch(() => {});
      if (host === '127.0.0.2') throw err;
    }
  }
}

async function openFirefoxBiDiSession() {
  const host = '127.0.0.1', srv = await startRepoServer(host);
  const profileDir = await fsp.mkdtemp(path.join(process.env.TMPDIR || '/tmp', 'rapier-pf-ff-'));
  await fsp.writeFile(path.join(profileDir, 'user.js'), 'user_pref("image.jxl.enabled", true);\n');
  const proc = spawn(FIREFOX_BIN, ['--headless', '--profile', profileDir, '--remote-debugging-port', '0', 'about:blank'], {stdio: ['ignore', 'pipe', 'pipe']});
  try {
    const wsUrl = await new Promise((resolve, reject) => {
      let out = '';
      const timer = setTimeout(() => reject(new Error('Firefox BiDi timeout: ' + out)), 15000);
      const onData = chunk => { out += chunk.toString(); const m = /WebDriver BiDi listening on (ws:\/\/[^\s]+)/.exec(out); if (m) { clearTimeout(timer); resolve(m[1]); } };
      proc.stderr.on('data', onData); proc.stdout.on('data', onData);
      proc.once('exit', code => { clearTimeout(timer); reject(new Error('Firefox exited ' + code)); });
    });
    const ws = new WebSocket(wsUrl + '/session');
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    let seq = 1;
    const pending = new Map(), exceptions = [];
    ws.onmessage = event => {
      const msg = JSON.parse(event.data);
      if (msg.id && pending.has(msg.id)) {
        const waiter = pending.get(msg.id); pending.delete(msg.id);
        if (msg.error) waiter.reject(new Error(JSON.stringify(msg))); else waiter.resolve(msg.result);
      } else if (msg.method === 'log.entryAdded' && msg.params?.level === 'error') exceptions.push(msg.params.text || '');
    };
    const bidi = (method, params = {}) => new Promise((resolve, reject) => { const id = seq++; pending.set(id, {resolve, reject}); ws.send(JSON.stringify({id, method, params})); });
    await bidi('session.new', {capabilities: {}});
    await bidi('session.subscribe', {events: ['log.entryAdded']});
    const context = (await bidi('browsingContext.getTree', {})).contexts[0].context;
    await bidi('browsingContext.navigate', {context, url: 'http://' + host + ':' + srv.port + '/rapier.html', wait: 'complete'});
    const evaluate = async expression => {
      const res = await bidi('script.evaluate', {expression, target: {context}, awaitPromise: true, resultOwnership: 'none'});
      if (res.type === 'exception') throw new Error(JSON.stringify(res.exceptionDetails));
      return res.result?.value;
    };
    for (let i = 0; i < 80; i++) {
      if (await evaluate("typeof window.Rapier?.document?.openPayload === 'function' && !!document.querySelector('#editor-blocks .block-wrapper')").catch(() => false)) break;
      await new Promise(r => setTimeout(r, 100));
    }
    return {
      exceptions, evaluate,
      async close() {
        try { ws.close(); } catch {}
        try { proc.kill('SIGKILL'); } catch {}
        try { srv.server.close(); } catch {}
        await new Promise(r => setTimeout(r, 120));
        await fsp.rm(profileDir, {recursive: true, force: true}).catch(() => {});
      }
    };
  } catch (err) {
    try { proc.kill('SIGKILL'); } catch {}
    try { srv.server.close(); } catch {}
    await new Promise(r => setTimeout(r, 120));
    await fsp.rm(profileDir, {recursive: true, force: true}).catch(() => {});
    throw err;
  }
}

function makeGeckoClosingDecoder() {
  const closedError = () => Object.assign(new Error('Closed decoder'), {name: 'AbortError'});
  return class GeckoImageDecoder {
    static async isTypeSupported(type) { return type === 'image/gif' || type === 'image/jxl'; }
    constructor() {
      this._closed = false;
      this.completed = new Promise((_, reject) => { this._rejectCompleted = reject; });
      let resolveReady;
      const readyPromise = new Promise((resolve, reject) => { resolveReady = resolve; this._rejectReady = reject; });
      setTimeout(() => { if (!this._closed) resolveReady(); }, 5);
      this.tracks = {ready: readyPromise, selectedTrack: {frameCount: 2, animated: true, repetitionCount: Infinity}};
    }
    decode() {
      if (this._closed) return Promise.reject(closedError());
      return Promise.resolve({complete: true, image: {displayWidth: 1, displayHeight: 1, format: 'RGBA', duration: 80000, async copyTo(dest) { dest.fill(255); }, close() {}}});
    }
    close() {
      if (this._closed) return;
      this._closed = true;
      this._rejectReady?.(closedError());
      this._rejectCompleted?.(closedError());
    }
  };
}

test('closing ImageDecoder on animated GIF and animated JPEG XL leaves no unhandled rejection', async () => {
  const unhandled = [];
  const onUnhandled = reason => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  const prevDecoder = globalThis.ImageDecoder, prevOffscreen = globalThis.OffscreenCanvas;
  try {
    const GeckoDecoder = makeGeckoClosingDecoder();
    globalThis.ImageDecoder = GeckoDecoder;
    globalThis.OffscreenCanvas = class {
      constructor(w, h) { this.width = w; this.height = h; }
      getContext() { return {drawImage() {}, clearRect() {}}; }
      async convertToBlob() { return new Blob([new Uint8Array([137, 80, 78, 71])], {type: 'image/png'}); }
    };
    const fakeWin = {ImageDecoder: GeckoDecoder, setTimeout, clearTimeout, performance: {now: () => Date.now()}};
    const fakeCanvas = {width: 0, height: 0, getContext: () => ({clearRect() {}, drawImage() {}}), toDataURL: () => 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII='};
    const media = createMediaPlayback(fakeWin, inspectGIF);
    const jxlPlayer = media.raster(ANIMATED_JXL_URL, fakeCanvas, () => {}, {width: 1, height: 1});
    await jxlPlayer.first();
    jxlPlayer.close();
    const gifBytes = Uint8Array.from(Buffer.from(ANIMATED_GIF_URL.split(',')[1], 'base64'));
    const gifInfo = inspectGIF(gifBytes);
    const FramedDecoder = class extends GeckoDecoder {
      decode() {
        if (this._closed) return Promise.reject(Object.assign(new Error('Closed decoder'), {name: 'AbortError'}));
        return Promise.resolve({complete: true, image: {displayWidth: gifInfo.width, displayHeight: gifInfo.height, duration: 80000, close() {}}});
      }
    };
    const gifMedia = createMediaPlayback({...fakeWin, ImageDecoder: FramedDecoder}, inspectGIF);
    const gifPlayer = gifMedia.raster(ANIMATED_GIF_URL, fakeCanvas, () => {});
    gifPlayer.play();
    await new Promise(r => setTimeout(r, 30));
    gifPlayer.close();
    const jxlBytes = Uint8Array.from(Buffer.from(ANIMATED_JXL_B64, 'base64'));
    await readNativeJXL(jxlBytes, 'decoder', {pixels: false});
    const workerMessages = [];
    const scope = {onmessage: null, postMessage(msg) { workerMessages.push(msg); }};
    installImageInspectionWorker(scope);
    scope.onmessage({data: {id: 1, operation: 'begin', options: {dark: false}}});
    scope.onmessage({data: {id: 1, operation: 'part', text: ANIMATED_JXL_URL}});
    scope.onmessage({data: {id: 1, operation: 'finish'}});
    for (let i = 0; i < 40 && !workerMessages.length; i++) await new Promise(r => setTimeout(r, 15));
    await new Promise(r => setTimeout(r, 60));
    assert.equal(unhandled.length, 0);
  } finally {
    process.off('unhandledRejection', onUnhandled);
    globalThis.ImageDecoder = prevDecoder;
    globalThis.OffscreenCanvas = prevOffscreen;
  }
});

test('Chromium inserts and removes an animated GIF and an animated JPEG XL with zero unhandled rejections', {skip: !CHROMIUM_BIN && 'Chromium binary unavailable'}, () => browserCase(async () => {
  const session = await openChromiumSession();
  try {
    const rejections = await session.evaluate(`(async () => {
      const seen = [];
      window.addEventListener('unhandledrejection', event => seen.push(String(event.reason?.name || '') + ': ' + String(event.reason?.message || event.reason)));
      const Native = window.ImageDecoder;
      if (typeof Native === 'function') {
        const Wrapped = class extends Native {
          constructor(init) {
            super(init);
            let resolveCompleted, rejectCompleted, rejectReady;
            const completed = new Promise((res, rej) => { resolveCompleted = res; rejectCompleted = rej; });
            const ready = new Promise((res, rej) => { rejectReady = rej; super.tracks.ready.then(res, rej); });
            this._resolveCompleted = resolveCompleted;
            this._rejectCompleted = rejectCompleted;
            this._rejectReady = rejectReady;
            this._done = false;
            this._readyDone = false;
            super.completed.catch(() => {});
            super.tracks.ready.then(() => { this._readyDone = true; }, () => { this._readyDone = true; });
            const tracks = new Proxy(super.tracks, {get: (t, p) => p === 'ready' ? ready : Reflect.get(t, p)});
            Object.defineProperty(this, 'completed', {get: () => completed});
            Object.defineProperty(this, 'tracks', {get: () => tracks});
          }
          close() {
            if (!this._readyDone) { this._readyDone = true; this._rejectReady?.(new DOMException('Closed decoder', 'AbortError')); }
            if (!this._done) { this._done = true; this._rejectCompleted?.(new DOMException('Closed decoder', 'AbortError')); }
            return super.close();
          }
        };
        Wrapped.isTypeSupported = Native.isTypeSupported.bind(Native);
        window.ImageDecoder = Wrapped;
      }
      const md = '# Animated\\n\\n![gif](' + ${JSON.stringify(ANIMATED_GIF_URL)} + ')\\n\\n![jxl](' + ${JSON.stringify(ANIMATED_JXL_URL)} + ')\\n';
      await window.Rapier.document.openPayload({name: 'animated.md', text: md, transient: true});
      await globalThis.RapierEmbeddedImages?.prepareView?.();
      await new Promise(r => setTimeout(r, 120));
      await window.Rapier.document.openPayload({name: 'cleared.md', text: '# Cleared\\n\\nPlain text.\\n', transient: true});
      await new Promise(r => setTimeout(r, 250));
      return seen;
    })()`);
    assert.deepEqual(rejections, []);
    assert.deepEqual(session.exceptions, []);
  } finally { await session.close(); }
}));

test('Firefox inserts and removes an animated GIF and an animated JPEG XL with zero unhandled rejections', {skip: !FIREFOX_BIN && 'Firefox binary unavailable'}, () => browserCase(async () => {
  const session = await openFirefoxBiDiSession();
  try {
    const rejections = await session.evaluate(`(async () => {
      const seen = [];
      window.addEventListener('unhandledrejection', event => seen.push(String(event.reason?.name || '') + ': ' + String(event.reason?.message || event.reason)));
      const md = '# Animated\\n\\n![gif](' + ${JSON.stringify(ANIMATED_GIF_URL)} + ')\\n\\n![jxl](' + ${JSON.stringify(ANIMATED_JXL_URL)} + ')\\n';
      await window.Rapier.document.openPayload({name: 'animated.md', text: md, transient: true});
      await globalThis.RapierEmbeddedImages?.prepareView?.();
      await new Promise(r => setTimeout(r, 500));
      await window.Rapier.document.openPayload({name: 'cleared.md', text: '# Cleared\\n\\nPlain text.\\n', transient: true});
      await new Promise(r => setTimeout(r, 300));
      return seen;
    })()`);
    assert.deepEqual(rejections, []);
    assert.deepEqual(session.exceptions.filter(t => /AbortError|Closed decoder/i.test(t)), []);
  } finally { await session.close(); }
}));

test('tapping into a list holding a chart and a picture, typing, and leaving keeps both showing pixel for pixel', {skip: !CHROMIUM_BIN && 'Chromium binary unavailable'}, () => browserCase(async () => {
  const session = await openChromiumSession();
  try {
    const pngPic = await session.evaluate(`(() => {
      const c = document.createElement('canvas'); c.width = 72; c.height = 48;
      const g = c.getContext('2d');
      g.fillStyle = '#e11d48'; g.fillRect(0, 0, 36, 48);
      g.fillStyle = '#2563eb'; g.fillRect(36, 0, 36, 48);
      g.fillStyle = '#facc15'; g.fillRect(18, 12, 36, 24);
      return c.toDataURL('image/png');
    })()`);
    const listDoc = [
      '# Anchor heading',
      '',
      '- Quarterly chart item',
      '',
      '  ```html {resize=scale viewport=200x90}',
      '  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 90" width="200" height="90"><rect width="200" height="90" fill="#1e3a8a"/><rect x="20" y="20" width="50" height="55" fill="#38bdf8"/><rect x="90" y="10" width="50" height="65" fill="#f59e0b"/></svg>',
      '  ```',
      '',
      '- Picture item ![badge][list-pic] and motion ![anim][list-jxl]',
      '',
      '[list-pic]: ' + pngPic,
      '[list-jxl]: ' + ANIMATED_JXL_URL,
      ''
    ].join('\n');
    await session.evaluate(`(async () => { await window.Rapier.document.openPayload({name: 'list.md', text: ${JSON.stringify(listDoc)}, transient: true}); await globalThis.RapierEmbeddedImages?.prepareView?.(); })()`);
    for (let i = 0; i < 60; i++) {
      const settled = await session.evaluate(`(() => {
        const htmlImg = document.querySelector('#editor-blocks img[data-rapier-html]');
        const picImg = document.querySelector('#editor-blocks img[alt="badge"]');
        const jxlImg = document.querySelector('#editor-blocks img[alt="anim"]');
        return !!(htmlImg?.hasAttribute('data-rapier-live-surface') && picImg?.dataset.rapierAssetState === 'ready' && picImg.naturalWidth === 72 && jxlImg?.hasAttribute('data-rapier-live-surface'));
      })()`);
      if (settled) break;
      await new Promise(r => setTimeout(r, 50));
    }
    await new Promise(r => setTimeout(r, 100));
    const capturePixels = async selector => {
      const rect = await session.evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; const r = el.getBoundingClientRect(); return {x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height)}; })()`);
      assert.ok(rect && rect.width > 0 && rect.height > 0, 'Expected visible box for ' + selector);
      const shot = await session.send('Page.captureScreenshot', {format: 'png', clip: {x: rect.x, y: rect.y, width: rect.width, height: rect.height, scale: 1}});
      return await session.evaluate(`(async () => {
        const im = new Image(); im.src = 'data:image/png;base64,' + ${JSON.stringify(shot.data)}; await im.decode();
        const c = document.createElement('canvas'); c.width = im.naturalWidth; c.height = im.naturalHeight;
        const g = c.getContext('2d'); g.drawImage(im, 0, 0);
        const rgba = g.getImageData(0, 0, c.width, c.height).data, colors = new Set();
        for (let i = 0; i < rgba.length; i += 4) colors.add(rgba[i] + ',' + rgba[i + 1] + ',' + rgba[i + 2]);
        return {width: c.width, height: c.height, uniqueColors: colors.size, rgbaHex: Array.from(rgba).map(v => v.toString(16).padStart(2, '0')).join('')};
      })()`);
    };
    const chartBefore = await capturePixels('#editor-blocks img[data-rapier-html]');
    const picBefore = await capturePixels('#editor-blocks img[alt="badge"]');
    assert.ok(chartBefore.uniqueColors >= 3);
    assert.ok(picBefore.uniqueColors >= 3);
    const tapPt = await session.evaluate(`(() => {
      const li = [...document.querySelectorAll('#editor-blocks li')].find(el => el.textContent.includes('Quarterly chart item'));
      const text = document.createTreeWalker(li, NodeFilter.SHOW_TEXT).nextNode();
      const range = document.createRange(); range.setStart(text, 4); range.setEnd(text, 5);
      const r = range.getBoundingClientRect(); return {x: Math.round(r.left + 1), y: Math.round(r.top + r.height / 2)};
    })()`);
    await session.send('Input.dispatchMouseEvent', {type: 'mouseMoved', x: tapPt.x, y: tapPt.y});
    await session.send('Input.dispatchMouseEvent', {type: 'mousePressed', x: tapPt.x, y: tapPt.y, button: 'left', buttons: 1, clickCount: 1});
    await new Promise(r => setTimeout(r, 20));
    await session.send('Input.dispatchMouseEvent', {type: 'mouseReleased', x: tapPt.x, y: tapPt.y, button: 'left', buttons: 0, clickCount: 1});
    await new Promise(r => setTimeout(r, 150));
    const editingRaw = await session.evaluate("!!document.querySelector('#editor-blocks .block-wrapper--editing.block-wrapper--source-edit')");
    assert.equal(editingRaw, false, 'Tapped list should edit as a formatted list rather than hiding its chart and picture');
    const leaked = await session.evaluate("!!document.querySelector('#editor-blocks .block-wrapper--editing > .block-edit [data-rapier-html-preview], #editor-blocks .block-wrapper--editing > .block-edit [data-rapier-object-preview], #editor-blocks .block-wrapper--editing > .block-edit [data-rapier-playback-control]')");
    assert.equal(leaked, false);
    const chartDuring = await capturePixels('#editor-blocks img[data-rapier-html]');
    const picDuring = await capturePixels('#editor-blocks img[alt="badge"]');
    assert.ok(chartDuring.uniqueColors >= 3);
    assert.ok(picDuring.uniqueColors >= 3);
    for (const ch of ' updated') {
      const kc = ch === ' ' ? 32 : ch.toUpperCase().charCodeAt(0);
      const code = ch === ' ' ? 'Space' : 'Key' + ch.toUpperCase();
      await session.send('Input.dispatchKeyEvent', {type: 'keyDown', key: ch, code, windowsVirtualKeyCode: kc, text: ch, unmodifiedText: ch});
      await session.send('Input.dispatchKeyEvent', {type: 'keyUp', key: ch, code, windowsVirtualKeyCode: kc});
    }
    await new Promise(r => setTimeout(r, 150));
    const leavePt = await session.evaluate("(() => { const r = document.querySelector('#editor-blocks h1').getBoundingClientRect(); return {x: Math.round(r.left + 20), y: Math.round(r.top + r.height / 2)}; })()");
    await session.send('Input.dispatchMouseEvent', {type: 'mouseMoved', x: leavePt.x, y: leavePt.y});
    await session.send('Input.dispatchMouseEvent', {type: 'mousePressed', x: leavePt.x, y: leavePt.y, button: 'left', buttons: 1, clickCount: 1});
    await new Promise(r => setTimeout(r, 20));
    await session.send('Input.dispatchMouseEvent', {type: 'mouseReleased', x: leavePt.x, y: leavePt.y, button: 'left', buttons: 0, clickCount: 1});
    for (let i = 0; i < 60; i++) {
      const settled = await session.evaluate(`(() => {
        const editing = document.querySelector('#editor-blocks .block-wrapper--editing');
        if (editing && editing.textContent.includes('Quarterly')) return false;
        const htmlImg = document.querySelector('#editor-blocks img[data-rapier-html]');
        const picImg = document.querySelector('#editor-blocks img[alt="badge"]');
        return !!(htmlImg?.hasAttribute('data-rapier-live-surface') && picImg?.dataset.rapierAssetState === 'ready' && picImg.complete && picImg.naturalWidth === 72);
      })()`);
      if (settled) break;
      await new Promise(r => setTimeout(r, 50));
    }
    await new Promise(r => setTimeout(r, 100));
    const blockRawAfter = await session.evaluate("document.querySelectorAll('#editor-blocks .block-wrapper')[1]?._rapierBlockRaw || ''");
    assert.ok(blockRawAfter.includes('Quar updatedterly chart item'));
    assert.ok(blockRawAfter.includes('```html {resize=scale viewport=200x90}'));
    assert.ok(blockRawAfter.includes('![badge][list-pic]'));
    assert.ok(blockRawAfter.includes('![anim][list-jxl]'));
    const chartAfter = await capturePixels('#editor-blocks img[data-rapier-html]');
    const picAfter = await capturePixels('#editor-blocks img[alt="badge"]');
    assert.equal(chartAfter.rgbaHex, chartBefore.rgbaHex);
    assert.equal(picAfter.rgbaHex, picBefore.rgbaHex);
  } finally { await session.close(); }
}));

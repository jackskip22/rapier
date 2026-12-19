import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import {declarations} from './check-satellite-support.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..');

function createWebKitBlobHarness() {
  const live = new Set();
  const revoked = [];
  let seq = 0;
  const URLMock = {
    createObjectURL() {
      const u = 'blob:rapier-test/' + (++seq);
      live.add(u);
      return u;
    },
    revokeObjectURL(u) {
      live.delete(u);
      revoked.push(u);
    },
  };
  class WebKitWorker {
    constructor(scriptUrl, options = {}) {
      this.url = scriptUrl;
      this.options = options;
      this.onmessage = null;
      this.onerror = null;
      this.onmessageerror = null;
      this.terminated = false;
      this.loaded = false;
      this.loadFailed = false;
      this.queued = [];
      queueMicrotask(() => {
        if (this.terminated) return;
        if (!live.has(this.url)) {
          this.loadFailed = true;
          this.onerror?.({message: 'WebKit blob script revoked before async fetch', preventDefault() {}});
          return;
        }
        this.loaded = true;
        for (const msg of this.queued.splice(0)) this._deliver(msg);
      });
    }
    postMessage(msg) {
      if (this.terminated) return;
      if (!this.loaded) { this.queued.push(msg); return; }
      this._deliver(msg);
    }
    _deliver(msg) {
      queueMicrotask(() => {
        if (this.terminated || this.loadFailed) return;
        if (msg && Object.hasOwn(msg, 'bitmap')) {
          this.onmessage?.({data: {id: msg.id, data: new Uint8ClampedArray(32 * 32 * 4)}});
        } else if (msg && Object.hasOwn(msg, 'd')) {
          this.onmessage?.({data: {id: msg.id, blob: new Blob(['png'])}});
        } else {
          this.onmessage?.({data: {id: msg?.id ?? 1, ok: true, svg: '<svg/>', lines: []}});
        }
      });
    }
    terminate() {
      this.terminated = true;
    }
  }
  return {URLMock, WebKitWorker, live, revoked};
}

test('composer ornament worker keeps bootstrap blob URL alive across WebKit async startup and revokes on first message', async () => {
  const {URLMock, WebKitWorker, live, revoked} = createWebKitBlobHarness();
  const src = readFileSync(resolve(REPO, 'editor/composer.js'), 'utf8');
  const extracted = declarations(src, ['_RAPIER_ORNAMENT_PAINT', '_rapierOrnamentPainter', '_rapierOrnamentSVG', '_rapierOrnamentPaint']);
  const ctx = vm.createContext({
    URL: URLMock, Blob, Worker: WebKitWorker, Map, Math, String,
    window: {devicePixelRatio: 1},
    btoa: s => Buffer.from(s, 'utf8').toString('base64'),
  });
  ctx.globalThis = ctx;
  vm.runInContext(extracted + '\nglobalThis.paint = _rapierOrnamentPaint; globalThis.painter = _rapierOrnamentPainter;', ctx);
  const img = {isConnected: true, clientWidth: 40, clientHeight: 20, _rapierPiece: {d: 'M0 0h5v5z', box: [0, 0, 10, 10], tiles: 1, ink: '#000', svg: () => '<svg/>'}};
  await new Promise(resolveDone => ctx.paint(img, {width: 40, height: 20}, resolveDone));
  assert.equal(ctx.painter.broken, false);
  assert.equal(revoked.length, 1);
  assert.equal(live.has(revoked[0]), false);
});

test('SVG trace worker keeps bootstrap blob URL alive across WebKit async startup and revokes once started', async () => {
  const {URLMock, WebKitWorker, live, revoked} = createWebKitBlobHarness();
  const src = readFileSync(resolve(REPO, 'images/svg-trace.js'), 'utf8');
  const ctx = vm.createContext({
    URL: URLMock, Blob, Worker: WebKitWorker, Map, Error, Uint8Array, Promise, Math, Object, setTimeout, clearTimeout,
    RapierSvgTrace: {svgTraceWorkerSource: () => 'self.onmessage = () => {};'},
  });
  ctx.globalThis = ctx;
  vm.runInContext(src, ctx);
  const res = await ctx.RapierSvgTracePart.traceRgba(new Uint8ClampedArray(16), 2, 2, {});
  assert.equal(res.svg, '<svg/>');
  assert.equal(live.size, 0);
  assert.equal(revoked.length, 1);
  ctx.RapierSvgTracePart.close();
});

test('OCR worker and paint-tool water ink worker keep bootstrap blob URL alive across WebKit async startup and revoke after reply', async () => {
  const {URLMock, WebKitWorker, live, revoked} = createWebKitBlobHarness();
  const ocrSrc = readFileSync(resolve(REPO, 'images/ocr.js'), 'utf8');
  const startIdx = ocrSrc.indexOf('function createWorker()');
  assert(startIdx >= 0);
  const endIdx = ocrSrc.indexOf('function collectUserWords()', startIdx);
  const createWorkerFn = ocrSrc.slice(startIdx, endIdx);
  const ocrCtx = vm.createContext({
    URL: URLMock, Blob, Worker: WebKitWorker, Map, Promise, Error, setTimeout, clearTimeout,
    moduleOf: () => ({ocrWorkerSource: () => 'self.onmessage = () => {};'}),
  });
  ocrCtx.globalThis = ocrCtx;
  vm.runInContext(createWorkerFn + '\nglobalThis.createWorker = createWorker;', ocrCtx);
  const client = ocrCtx.createWorker();
  const reply = await client.post({kind: 'ping'});
  assert.equal(reply.ok, true);
  assert.equal(live.size, 0);
  assert.equal(revoked.length, 1);

  const paintSrc = readFileSync(resolve(REPO, 'draw/paint-tool.js'), 'utf8');
  const inkExtract = declarations(paintSrc, ['_rapierWaterInkWaiting', '_rapierWaterInkAsync']);
  const paintCtx = vm.createContext({
    URL: URLMock, Blob, Worker: WebKitWorker, Map, Promise, Error,
    _rapierWaterInkWorker: null,
    _rapierWaterInkOf: () => 0.25,
  });
  paintCtx.globalThis = paintCtx;
  vm.runInContext('let _rapierWaterInkWorker = null;\n' + inkExtract + '\nglobalThis.inkAsync = _rapierWaterInkAsync;', paintCtx);
  const ink = await paintCtx.inkAsync({close() {}});
  assert.equal(ink, 0.25);
  assert.equal(live.size, 0);
  assert.equal(revoked.length, 2);
});

// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';

const source = await readFile(new URL('../images/browser.js', import.meta.url), 'utf8');
const bytes = Uint8Array.of(255, 10, 1, 2, 3), pixels = () => ({width: 2, height: 1, data: new Uint8Array(8)});
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return {promise, resolve, reject}; };
let serial = 0;

async function page(t, {native = false, animated = false, invoke, part} = {}) {
  const calls = [], handles = [], timers = new Map(), listeners = new Map();
  let timer = 0, paintReader, canvasCopies = 0;
  const key = Symbol.for('rapier-preview-bridge-test-' + ++serial);
  globalThis[key] = module => {
    const handle = {module, closed: 0, active: 0, configure(config) { this.config = config; }, async close() { this.closed++; }};
    for (const operation of ['encode', 'decode', 'recompress', 'restore']) handle[operation] = async (input, options) => {
      calls.push({operation, input, options, handle}); handle.active++;
      try { return invoke ? await invoke(operation, input, options, handle) : operation === 'decode' ? pixels() : {bytes: bytes.slice()}; }
      finally { handle.active--; }
    };
    handles.push(handle); return handle;
  };
  const client = module => 'const client = globalThis[Symbol.for(' + JSON.stringify(Symbol.keyFor(key)) + ')](' + JSON.stringify(module) + ');\n' +
    ['configure', 'close', 'encode', 'decode', 'recompress', 'restore'].map(name => 'export const ' + name + ' = (...args) => client.' + name + '(...args);').join('\n');
  const files = Object.fromEntries([['index', 'rapier-jxl'], ['jpeg', 'rapier-jxl/jpeg'], ['decode', 'rapier-jxl/decode'], ['animation', 'rapier-jxl/animation']]
    .flatMap(([name, module]) => [[name + '.browser.mjs', client(module)], [name + '.mjs', 'worker']]));
  class PageBlob extends Blob {
    constructor(parts = [], options) { super(parts, options); this.source = parts.every(part => typeof part === 'string') ? parts.join('') : ''; }
  }
  const host = {addEventListener() {}, querySelectorAll: () => [], hasAttribute: () => false};
  const scope = {
    Blob: PageBlob, Uint8Array, Uint8ClampedArray, AbortController, console, performance, queueMicrotask,
    setTimeout(fn, ms) { const id = ++timer; timers.set(id, {fn, ms}); return id; }, clearTimeout(id) { timers.delete(id); },
    requestAnimationFrame: () => 1, cancelAnimationFrame() {},
    addEventListener(type, listener) { listeners.set(type, [...listeners.get(type) || [], listener]); },
    document: {getElementById: () => host, createElement: () => ({width: 0, height: 0, getContext: () => ({putImageData() { canvasCopies++; }})})},
    MutationObserver: class { observe() {} }, IntersectionObserver: class { observe() {} unobserve() {} disconnect() {} }, Worker: class {},
    Image: class { naturalWidth = 1; naturalHeight = 1; set src(_) { queueMicrotask(() => native ? this.onload?.() : this.onerror?.()); } },
    ImageData: class { constructor(data, width, height) { Object.assign(this, {data, width, height}); } },
    URL: {createObjectURL: blob => 'data:text/javascript,' + encodeURIComponent(blob.source), revokeObjectURL() {}},
    RapierImageAssets: {inspectJPEGXL: () => ({animated, width: 2, height: 1}), imageDimensions: () => ({width: 2, height: 1}), validCarriedDimensions: () => true,
      IMAGE_LIMITS: {bytes: 16 * 1024 * 1024, dimension: 16384}},
    RapierImageInspection: {configurePaintRasterDecoder(fn) { paintReader = fn; }, close() {}},
    rapier: {identity: {authority: 'test'}}, RapierParts: {need: part || (async () => {})},
    _rapierWhenRuntime: async () => {}, _rapierInflateVendor: async () => ['index.browser.mjs', 'index.mjs', 'jpeg.browser.mjs', 'jpeg.mjs'].map(name => ({name, source: files[name]})),
    _rapierCanvasBlob: async () => new Blob(['png'], {type: 'image/png'}),
  };
  scope.location = {protocol: 'https:'}; scope.origin = 'https://rapier.test';
  scope.window = scope;
  const context = vm.createContext(scope);
  new vm.Script(source, {filename: 'images/browser.js', importModuleDynamically: vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER}).runInContext(context);
  const api = scope.RapierEmbeddedImages;
  api.provideModuleFiles(name => files[name] ?? null);
  t.after(() => { for (const listener of listeners.get('pagehide') || []) listener(); delete globalThis[key]; });
  await api.whenJxlDisplayKnown();
  return {api, calls, handles, timers, scope, paintReader, get canvasCopies() { return canvasCopies; }};
}

test('native previews keep the JPEG XL bytes and never start a decoder', async t => {
  const state = await page(t, {native: true});
  const blob = await state.api.previewBlob(bytes);
  assert.equal(blob.type, 'image/jxl');
  assert.deepEqual(new Uint8Array(await blob.arrayBuffer()), bytes);
  assert.equal(state.calls.length, 0); assert.equal(state.canvasCopies, 0);
});

test('a fallback final picture can finish while the encoder is still running', async t => {
  const entered = deferred(), finish = deferred();
  const state = await page(t, {invoke: async operation => {
    if (operation === 'encode') { entered.resolve(); await finish.promise; return {bytes: bytes.slice()}; }
    return pixels();
  }});
  const made = state.api.codec('encode', {});
  await entered.promise;
  assert.equal((await state.api.previewBlob(bytes)).type, 'image/png');
  assert.deepEqual(state.calls.map(call => call.operation), ['encode', 'decode']);
  finish.resolve(); await made;
});

test('fallback validates decoded geometry and honors cancellation', async t => {
  const wrong = await page(t, {invoke: async () => ({...pixels(), width: 3})});
  await assert.rejects(wrong.api.previewBlob(bytes), /different raster/);
  assert.equal(wrong.canvasCopies, 0);
  const stopped = new AbortController(); stopped.abort(new DOMException('stale', 'AbortError'));
  await assert.rejects(wrong.api.previewBlob(bytes, {signal: stopped.signal}), error => error === stopped.signal.reason);
  assert.equal(wrong.calls.length, 1);
});

test('an animation gets a first-frame fallback poster only for the converter', async t => {
  const state = await page(t, {animated: true});
  await assert.rejects(state.paintReader(bytes), error => error.cause?.code === 'JXL_UNSUPPORTED');
  assert.equal(state.calls.length, 0);
  assert.equal((await state.api.previewBlob(bytes)).type, 'image/png');
  assert.equal(state.calls.length, 1); assert.equal(state.canvasCopies, 1);
});

test('a display deadline ends a cold decoder wait and its unused late worker retires', {timeout: 1000}, async t => {
  const entered = deferred(), ready = deferred(), controller = new AbortController();
  const state = await page(t, {part: () => { entered.resolve(); return ready.promise; }});
  const shown = state.api.previewBlob(bytes, {signal: controller.signal});
  await entered.promise; controller.abort(new DOMException('stale', 'AbortError'));
  await assert.rejects(shown, error => error === controller.signal.reason);
  assert.equal(state.calls.length, 0);
  ready.resolve(); await new Promise(resolve => setImmediate(resolve));
  const idle = [...state.timers.values()].find(timer => timer.ms === 30000);
  assert.ok(idle); idle.fn();
  assert.equal(state.handles[0].closed, 1);
});

test('a cold burst of final displays does not overflow the codec admission limit', {timeout: 1000}, async t => {
  const partReady = deferred(), firstDecode = deferred(), decodeReady = deferred();
  const state = await page(t, {part: () => partReady.promise, invoke: async (operation, input, options, handle) => {
    if (handle.active > 32) throw Object.assign(new Error('The encoder queue is full (maxPendingJobs).'), {code: 'JXL_MEMORY'});
    firstDecode.resolve(); await decodeReady.promise;
    return pixels();
  }});
  const finished = Promise.allSettled(Array.from({length: 40}, () => state.api.previewBlob(bytes)));
  partReady.resolve(); await firstDecode.promise;
  await new Promise(resolve => setImmediate(resolve));
  decodeReady.resolve();
  const results = await finished;
  assert.equal(results.filter(result => result.status === 'fulfilled' && result.value.type === 'image/png').length, 40);
  assert.equal(state.calls.length, 40);
});

test('a canceled queued final releases its caller while later finals keep their place', {timeout: 1000}, async t => {
  const firstDecode = deferred(), firstPixels = deferred(), controller = new AbortController();
  let decodes = 0;
  const state = await page(t, {invoke: async () => {
    if (++decodes === 1) { firstDecode.resolve(); return firstPixels.promise; }
    return pixels();
  }});
  const first = state.api.previewBlob(bytes);
  await firstDecode.promise;
  const canceled = state.api.previewBlob(bytes, {signal: controller.signal});
  const next = state.api.previewBlob(bytes);
  controller.abort(new DOMException('Row removed', 'AbortError'));
  await assert.rejects(canceled, error => error === controller.signal.reason);
  assert.equal(decodes, 1, 'The canceled and waiting rows have not entered the codec');
  firstPixels.resolve(pixels());
  assert.equal((await first).type, 'image/png');
  assert.equal((await next).type, 'image/png');
  assert.equal(decodes, 2, 'The canceled row never reaches the decoder');
});

function conversionPage(t, {native = false, validate = async () => bitmap()} = {}) {
  const previous = Object.fromEntries(['RapierEmbeddedImages', 'RapierImageAssets', 'createImageBitmap', 'document'].map(key => [key, globalThis[key]]));
  const images = {whenJxlDisplayKnown: async () => native, nativeImage: async () => {}, previewBlob: async bytes => new Blob([bytes], {type: 'image/jxl'})};
  Object.assign(globalThis, {RapierEmbeddedImages: images, RapierImageAssets: {imageDimensions: () => ({width: 2, height: 1})},
    createImageBitmap: async input => input.type === 'image/jxl' ? validate(input) : bitmap(),
    document: {createElement: () => ({width: 0, height: 0, getContext: type => type === 'webgl' ? null : {drawImage() {}, getImageData: () => ({data: new Uint8ClampedArray(8)})}})}});
  t.after(() => { for (const [key, value] of Object.entries(previous)) value === undefined ? delete globalThis[key] : globalThis[key] = value; });
  return images;
}
const bitmap = () => ({width: 2, height: 1, close() {}});
const pixelFile = () => new File([Uint8Array.of(0, 1, 2)], 'picture.webp', {type: 'image/webp'});

test('convert keeps a chosen JPEG and its ZIP the same at every effort', async t => {
  const {convert, zipSeries} = await import('../jxl/convert.mjs');
  conversionPage(t);
  const jpeg = Uint8Array.of(255, 216, 255, 217), carried = Uint8Array.of(255, 10, 1), lossy = Uint8Array.of(255, 10, 2, 3);
  const file = new File([jpeg], 'source.jpg', {type: 'image/jpeg'}), calls = [];
  const codec = async (operation, input, options, work) => {
    calls.push({operation, options, work});
    if (operation === 'recompress') return carried.slice();
    if (operation === 'restore') return jpeg.slice();
    return lossy.slice();
  };
  const zip = async result => new Uint8Array(await zipSeries([{...result, name: 'source.jxl'}], {now: 0})[0].blob.arrayBuffer());
  for (const effort of [1, 2, 3, 4, 5, 6, 7, 8, 9]) {
    calls.length = 0;
    const first = await convert(file, {mode: 'high', effort, codec}), again = await convert(file, {mode: 'high', effort, codec});
    assert.deepEqual(calls.map(row => row.operation), ['recompress', 'restore', 'encode', 'recompress', 'restore', 'encode']);
    assert.equal(calls[2].options.effort, effort);
    for (const call of calls) assert.ok(Object.keys(call.work).every(key => key === 'signal' || key === 'progress'));
    assert.equal(first.exactKept, true);
    assert.deepEqual(new Uint8Array(await first.blob.arrayBuffer()), carried);
    assert.deepEqual(await zip(first), await zip(again));
  }
});

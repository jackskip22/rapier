import assert from 'node:assert/strict';
import { Buffer as NodeBuffer, File as BufferFile, resolveObjectURL } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { adaptOpusHtmlForScheme, OPUS_IOS_ORIGIN } from './stage-opus.mjs';

const FileCtor = globalThis.File || BufferFile;
const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..', '..');
const opusHtmlPath = path.join(repoRoot, 'apps', 'opus-converter', 'Opus.html');
const contextAudioDir = path.resolve(repoRoot, '..', 'context', 'audio');
const contextClipsDir = path.resolve(repoRoot, '..', 'context', 'clips');

function extractScriptBlock(htmlText, id) {
  const match = new RegExp(`<script\\b[^>]*\\bid="${id}"[^>]*>([\\s\\S]*?)<\\/script>`).exec(htmlText);
  assert.ok(match, `Missing <script id="${id}">`);
  return match[1];
}

function sha256Hex(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function createHeadlessEngine(htmlText, { forbidCodecs = false, deterministicWebCodecs = false } = {}) {
  let decodeCalls = 0;
  let encodeCalls = 0;
  let rngState = 0x12345678;
  const ctx = vm.createContext({
    console,
    require: createRequire(import.meta.url),
    process,
    Blob,
    File,
    File: FileCtor,
    Uint8Array,
    Int8Array,
    Uint16Array,
    Int16Array,
    Uint32Array,
    Int32Array,
    Float32Array,
    Float64Array,
    BigInt,
    ArrayBuffer,
    SharedArrayBuffer: globalThis.SharedArrayBuffer,
    DataView,
    TextEncoder,
    TextDecoder,
    ReadableStream,
    WritableStream,
    DecompressionStream: globalThis.DecompressionStream,
    Response: globalThis.Response,
    AbortController,
    DOMException: globalThis.DOMException,
    WebAssembly,
    URL,
    Date: Object.assign(function (...a) { return a.length ? new Date(...a) : new Date(1700000000000); }, {
      now: () => 1700000000000,
      UTC: Date.UTC,
      parse: Date.parse,
    }),
    Math: Object.create(Math, {
      random: { value: () => { rngState = (Math.imul(rngState, 1664525) + 1013904223) >>> 0; return rngState / 4294967296; } },
    }),
    Number,
    String,
    Boolean,
    Object,
    Array,
    Map,
    Set,
    WeakMap,
    WeakSet,
    Promise,
    Symbol,
    RegExp,
    Error,
    TypeError,
    RangeError,
    atob: s => NodeBuffer.from(s, 'base64').toString('binary'),
    btoa: s => NodeBuffer.from(s, 'binary').toString('base64'),
    performance,
    setTimeout,
    clearTimeout,
    queueMicrotask,
  });
  ctx.globalThis = ctx;
  ctx.self = ctx;

  if (forbidCodecs) {
    ctx.AudioDecoder = class {
      constructor() {
        decodeCalls++;
        throw new Error('AudioDecoder forbidden during packet copy');
      }
    };
    ctx.AudioEncoder = class {
      constructor() {
        encodeCalls++;
        throw new Error('AudioEncoder forbidden during packet copy');
      }
    };
  } else if (deterministicWebCodecs) {
    class DeterministicAudioData {
      constructor({ data, format = 'f32', sampleRate, numberOfFrames, numberOfChannels, timestamp }) {
        this._data = data instanceof Float32Array ? data : new Float32Array(data.buffer, data.byteOffset, data.byteLength / 4);
        this.format = format;
        this.sampleRate = sampleRate;
        this.numberOfFrames = numberOfFrames;
        this.numberOfChannels = numberOfChannels;
        this.timestamp = timestamp;
        this.duration = Math.round((numberOfFrames / sampleRate) * 1_000_000);
      }
      allocationSize() {
        return this._data.byteLength;
      }
      copyTo(dest) {
        const out = dest instanceof Float32Array
          ? dest
          : new Float32Array(dest.buffer ?? dest, dest.byteOffset ?? 0, (dest.byteLength ?? this._data.byteLength) / 4);
        out.set(this._data.subarray(0, out.length));
      }
      clone() {
        return new DeterministicAudioData({
          data: this._data.slice(),
          format: this.format,
          sampleRate: this.sampleRate,
          numberOfFrames: this.numberOfFrames,
          numberOfChannels: this.numberOfChannels,
          timestamp: this.timestamp,
        });
      }
      close() {}
    }
    ctx.AudioData = DeterministicAudioData;
    ctx.EncodedVideoChunk = class {};
    ctx.EncodedAudioChunk = class {
      constructor({ type = 'key', timestamp = 0, duration = 0, data }) {
        this.type = type;
        this.timestamp = timestamp;
        this.duration = duration;
        const src = ArrayBuffer.isView(data)
          ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
          : new Uint8Array(data);
        this._data = src.slice();
        this.byteLength = this._data.byteLength;
      }
      copyTo(dest) {
        const out = ArrayBuffer.isView(dest)
          ? new Uint8Array(dest.buffer, dest.byteOffset, dest.byteLength)
          : new Uint8Array(dest);
        out.set(this._data.subarray(0, out.length));
      }
    };

    ctx.AudioDecoder = class {
      static async isConfigSupported(cfg) {
        return { supported: true, config: cfg };
      }
      constructor({ output }) {
        this._output = output;
        this._cfg = null;
        this.state = 'unconfigured';
        this.decodeQueueSize = 0;
      }
      configure(cfg) {
        this._cfg = cfg;
        this.state = 'configured';
      }
      decode(chunk) {
        const sr = this._cfg?.sampleRate || 48000;
        const ch = this._cfg?.numberOfChannels || 2;
        const durUs = Math.max(1000, Number(chunk.duration) || 20000);
        const frames = Math.max(1, Math.round((durUs / 1_000_000) * sr));
        const raw = new Uint8Array(chunk.byteLength);
        chunk.copyTo(raw);
        const seed = crypto.createHash('sha256').update(raw).digest();
        const pcm = new Float32Array(frames * ch);
        for (let i = 0; i < pcm.length; i++) {
          pcm[i] = ((seed[i & 31] - 128) / 128) * 0.25;
        }
        this._output(new DeterministicAudioData({
          data: pcm,
          format: 'f32',
          sampleRate: sr,
          numberOfFrames: frames,
          numberOfChannels: ch,
          timestamp: Number(chunk.timestamp) || 0,
        }));
      }
      addEventListener() {}
      removeEventListener() {}
      async flush() {}
      close() { this.state = 'closed'; }
    };

    ctx.AudioEncoder = class {
      static async isConfigSupported(cfg) {
        return { supported: cfg?.codec === 'opus', config: cfg };
      }
      constructor({ output }) {
        this._output = output;
        this._cfg = null;
        this._pending = [];
        this._emittedPackets = 0;
        this.state = 'unconfigured';
      }
      configure(cfg) {
        this._cfg = cfg;
        this._pending = [];
        this._emittedPackets = 0;
        this.state = 'configured';
      }
      _emitFrame(samples, channels) {
        const digest = crypto.createHash('sha256').update(NodeBuffer.from(samples.buffer, samples.byteOffset, samples.byteLength)).digest();
        const pkt = new Uint8Array(24);
        pkt[0] = (0xf8) | (channels > 1 ? 0x04 : 0x00);
        pkt.set(digest.subarray(0, 23), 1);
        const ts = this._emittedPackets * 20_000;
        this._emittedPackets += 1;
        const opusHead = NodeBuffer.alloc(19);
        opusHead.write('OpusHead', 0, 'ascii');
        opusHead[8] = 1;
        opusHead[9] = channels;
        opusHead.writeUInt16LE(0, 10);
        opusHead.writeUInt32LE(48000, 12);
        opusHead.writeInt16LE(0, 16);
        opusHead[18] = 0;
        this._output(
          new ctx.EncodedAudioChunk({ type: 'key', timestamp: ts, duration: 20_000, data: pkt }),
          { decoderConfig: { codec: 'opus', sampleRate: 48000, numberOfChannels: channels, description: new Uint8Array(opusHead) } },
        );
      }
      encode(audioData) {
        const frames = audioData.numberOfFrames;
        const channels = audioData.numberOfChannels;
        const buf = new Float32Array(frames * channels);
        audioData.copyTo(buf, { planeIndex: 0, format: 'f32' });
        for (let i = 0; i < buf.length; i++) this._pending.push(buf[i]);
        const block = (this._cfg?.sampleRate || 48000) / 50 * channels;
        while (this._pending.length >= block) {
          const slice = Float32Array.from(this._pending.splice(0, block));
          this._emitFrame(slice, channels);
        }
      }
      addEventListener() {}
      removeEventListener() {}
      async flush() {
        const channels = this._cfg?.numberOfChannels || 2;
        const block = (this._cfg?.sampleRate || 48000) / 50 * channels;
        if (this._pending.length > 0) {
          const padded = new Float32Array(block);
          padded.set(this._pending);
          this._pending = [];
          this._emitFrame(padded, channels);
        }
      }
      close() { this.state = 'closed'; }
    };
  }

  ctx.importScripts = async url => {
    const source = await resolveObjectURL(url).text();
    vm.runInContext(source, ctx);
  };

  vm.runInContext(extractScriptBlock(htmlText, 'mediabunny-source'), ctx);
  if (forbidCodecs) {
    const rawM = ctx.Mediabunny;
    ctx.Mediabunny = new Proxy(rawM, {
      get(target, prop, receiver) {
        if (prop === 'AudioSampleSink') {
          return class {
            constructor() {
              decodeCalls++;
              throw new Error('AudioSampleSink forbidden during packet copy');
            }
          };
        }
        if (prop === 'AudioSampleSource') {
          return class {
            constructor() {
              encodeCalls++;
              throw new Error('AudioSampleSource forbidden during packet copy');
            }
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    });
  } else {
    vm.runInContext(extractScriptBlock(htmlText, 'codec-source'), ctx);
  }
  vm.runInContext(extractScriptBlock(htmlText, 'config-source'), ctx);
  vm.runInContext(extractScriptBlock(htmlText, 'engine-source'), ctx);

  return {
    ctx,
    engine: ctx.OpusEngine,
    config: ctx.OpusConfig,
    Mediabunny: ctx.Mediabunny,
    resetRng: () => { rngState = 0x12345678; },
    counts: () => ({ decodeCalls, encodeCalls }),
  };
}

function createRecordStore() {
  const values = new Map();
  const request = (result, then) => { const req = { result }; queueMicrotask(() => { req.onsuccess?.(); then?.(); }); return req; };
  const transaction = () => {
    const tx = { objectStore: () => ({
      put: (value, key) => { values.set(key, structuredClone(value)); },
      get: key => request(values.get(key), () => tx.oncomplete?.()),
      delete: key => { values.delete(key); },
    }) };
    setImmediate(() => tx.oncomplete?.());
    return tx;
  };
  return { values, indexedDB: { open: () => request({ transaction, close() {} }) } };
}

function createIosBridgePageHarness(rawHtmlText, { records = null, files = [], retained = null } = {}) {
  const htmlText = adaptOpusHtmlForScheme(rawHtmlText);
  const elements = new Map();
  const makeEl = id => {
    const listeners = new Map();
    const classes = new Set();
    const formatOpts = id === 'output-format'
      ? ['opus', 'mp3', 'wav', 'flac', 'm4a'].map(v => ({ value: v, textContent: v, disabled: false, dataset: {} }))
      : [];
    return {
      id,
      value: id === 'output-format' ? 'opus' : '',
      options: formatOpts,
      children: [],
      textContent: '',
      innerHTML: '',
      hidden: false,
      disabled: false,
      checked: false,
      dataset: {},
      style: { transform: '', setProperty() {}, removeProperty() {} },
      classList: {
        add: (...n) => n.forEach(x => classes.add(x)),
        remove: (...n) => n.forEach(x => classes.delete(x)),
        toggle: (n, force) => {
          const next = force === undefined ? !classes.has(n) : !!force;
          if (next) classes.add(n); else classes.delete(n);
          return next;
        },
        contains: n => classes.has(n),
      },
      attributes: new Map(),
      setAttribute(k, v) { this.attributes.set(k, String(v)); },
      getAttribute(k) { return this.attributes.get(k) ?? null; },
      removeAttribute(k) { this.attributes.delete(k); },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener() {},
      querySelector: () => makeEl('sub'),
      querySelectorAll: () => [],
      add(opt) { this.options.push(opt); },
      appendChild(c) { this.children.push(c); return c; },
      replaceChildren(...items) { this.options.length = 0; this.children = items; },
      remove() {},
      click() {},
      focus() {},
      blur() {},
      getClientRects: () => [{ width: 120, height: 40 }],
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 240, height: 40 }),
      setPointerCapture() {},
      releasePointerCapture() {},
    };
  };

  const docEl = makeEl('html');
  const headMeta = { content: '1.6.10', getAttribute: n => (n === 'content' ? '1.6.10' : null) };
  const document = {
    documentElement: docEl,
    body: makeEl('body'),
    activeElement: null,
    visibilityState: 'visible',
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, makeEl(id));
      return elements.get(id);
    },
    querySelector(sel) {
      if (sel === 'meta[name="opus-version"]') return headMeta;
      return makeEl(sel);
    },
    querySelectorAll: () => [],
    createElement: tag => makeEl(tag),
    addEventListener() {},
    removeEventListener() {},
  };

  const allowedOutputMimes = new Set([
    'audio/ogg', 'audio/mpeg', 'audio/wav', 'audio/flac', 'audio/mp4', 'audio/aac',
  ]);
  const capabilityToken = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
  const origin = OPUS_IOS_ORIGIN;
  const imports = new Map();
  const outputs = new Map();
  const artworks = new Map();
  const schemeRequests = [];
  const exportedFiles = [];
  const hostLog = [];
  let pricing = { pricingMode: 'allFormatsFree', allFormatsFree: true };
  let latestRegistry = null;
  let latestState = null;
  let hostHandler = null;
  let inspectStub = null;
  let convertStub = null;

  const rapierHost = {
    set onmessage(fn) { hostHandler = fn; },
    get onmessage() { return hostHandler; },
    postMessage(raw) {
      const msg = JSON.parse(raw);
      hostLog.push(msg);
      let ok = true;
      let result = { accepted: true };
      let error = undefined;
      try {
        if (msg.operation === 'platform.state') {
          result = {
            capabilityToken,
            pricing,
            background: { supported: true, active: false, restricted: false, message: '' },
            files,
          };
        } else if (msg.operation === 'files.retained') {
          result = retained ?? {};
        } else if (msg.operation === 'controls.describe') {
          latestRegistry = msg.arguments;
          result = { accepted: true, hash: msg.arguments.hash };
        } else if (msg.operation === 'controls.state') {
          latestState = msg.arguments;
          result = { accepted: true, revision: msg.arguments.revision };
        } else if (msg.operation === 'files.begin') {
          const { name, mime } = msg.arguments;
          if (!allowedOutputMimes.has(mime)) {
            throw new Error(`Disallowed output mime: ${mime}`);
          }
          const token = crypto.randomBytes(16).toString('hex');
          outputs.set(token, { name, mime, chunks: [], writtenEnd: 0, sealed: false, data: null });
          result = { token, chunkBytes: 262144, writeUrl: `${origin}/outputs/${token}/chunk` };
        } else if (msg.operation === 'files.chunk') {
          throw new Error('Base64 files.chunk is removed; chunks must stream raw over opus-app://localhost');
        } else if (msg.operation === 'files.seal') {
          const rec = outputs.get(msg.arguments.token);
          const expectedSize = Number(msg.arguments.size);
          assert.equal(rec.writtenEnd, expectedSize);
          const full = NodeBuffer.alloc(expectedSize);
          for (const c of rec.chunks) c.buf.copy(full, c.offset);
          rec.sealed = true;
          rec.data = full;
          result = {
            token: msg.arguments.token,
            size: expectedSize,
            sha256: sha256Hex(full),
            name: rec.name,
            mime: rec.mime,
          };
        } else if (msg.operation === 'files.export') {
          const rec = outputs.get(msg.arguments.token);
          exportedFiles.push({ ...msg.arguments, size: rec?.data?.length ?? 0 });
          result = { saved: true, name: msg.arguments.name };
        }
      } catch (err) {
        ok = false;
        error = err.message;
      }
      queueMicrotask(() => {
        hostHandler?.({ data: JSON.stringify({ type: 'response', id: msg.id, ok, result, error }) });
      });
    },
  };

  class BridgeWorker {
    constructor() {
      this.onmessage = null;
    }
    postMessage(msg) {
      queueMicrotask(async () => {
        if (msg?.type === 'capabilities') {
          this.onmessage?.({
            data: {
              type: 'response',
              id: msg.id,
              ok: true,
              value: { formats: { opus: true, mp3: true, wav: true, flac: true, m4a: true } },
            },
          });
        } else if (msg?.type === 'inspect') {
          const value = inspectStub
            ? await inspectStub(msg)
            : { name: msg.file.name, codec: 'aac', container: 'mp4', sampleRate: 48000, channels: 2, duration: 8.0, size: msg.file.size, tracks: [], tags: {} };
          this.onmessage?.({ data: { type: 'response', id: msg.id, ok: true, value } });
        } else if (msg?.type === 'convert') {
          try {
            const out = await convertStub(msg, progress => this.onmessage?.({ data: { type: 'progress', id: msg.id, ...progress } }));
            this.onmessage?.({ data: { type: 'response', id: msg.id, ok: true, value: out } });
          } catch (err) {
            this.onmessage?.({ data: { type: 'response', id: msg.id, ok: false, error: { name: err.name || 'Error', message: err.message } } });
          }
        } else if (msg?.type === 'release-source' || msg?.type === 'close-preview') {
          this.onmessage?.({ data: { type: 'response', id: msg.id, ok: true, value: true } });
        }
      });
    }
    terminate() {}
  }

  function FakeOption(text = '', value = '') {
    this.textContent = String(text);
    this.value = String(value);
    this.disabled = false;
    this.dataset = {};
  }

  const storage = new Map();
  const rafQueue = [];
  const ctx = vm.createContext({
    console,
    Object,
    Array,
    Number,
    String,
    Boolean,
    Math,
    JSON,
    Date,
    RegExp,
    Set,
    Map,
    WeakMap,
    WeakSet,
    Promise,
    Symbol,
    Error,
    TypeError,
    RangeError,
    Uint8Array,
    Int16Array,
    Int32Array,
    Float32Array,
    ArrayBuffer,
    DataView,
    Blob,
    File: FileCtor,
    DOMException: globalThis.DOMException,
    Option: FakeOption,
    createImageBitmap: async () => ({ width: 1, height: 1, close() {} }),
    TextEncoder,
    TextDecoder,
    URL: {
      createObjectURL: () => 'blob:ios-worker',
      revokeObjectURL: () => {},
    },
    atob: s => NodeBuffer.from(s, 'base64').toString('binary'),
    btoa: s => NodeBuffer.from(s, 'binary').toString('base64'),
    setTimeout,
    clearTimeout,
    queueMicrotask,
    performance: { now: () => 250 },
    requestAnimationFrame: fn => { rafQueue.push(fn); return rafQueue.length; },
    cancelAnimationFrame: () => {},
    localStorage: {
      getItem: k => storage.get(k) ?? null,
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: k => storage.delete(k),
    },
    fetch: async (rawUrl, init = {}) => {
      const urlStr = String(rawUrl);
      const method = String(init.method || 'GET').toUpperCase();
      schemeRequests.push({ url: urlStr, method, bodyType: init.body?.constructor?.name ?? null });
      const outMatch = /^opus-app:\/\/localhost\/outputs\/([0-9a-f]{32})\/chunk\?offset=(\d+)$/.exec(urlStr);
      if (outMatch && method === 'POST') {
        const [, token, offsetStr] = outMatch;
        const tokHeader = init.headers?.['X-Opus-Token'] || init.headers?.['x-opus-token'];
        if (tokHeader !== capabilityToken) {
          return { ok: false, status: 403, json: async () => ({ error: 'forbidden' }) };
        }
        const rec = outputs.get(token);
        if (!rec) {
          return { ok: false, status: 409, json: async () => ({ error: 'write_failed' }) };
        }
        const buf = NodeBuffer.from(ArrayBuffer.isView(init.body) ? new Uint8Array(init.body.buffer, init.body.byteOffset, init.body.byteLength) : new Uint8Array(init.body));
        const offset = Number(offsetStr);
        rec.chunks.push({ offset, buf });
        rec.writtenEnd = Math.max(rec.writtenEnd, offset + buf.length);
        return { ok: true, status: 200, json: async () => ({ offset: offset + buf.length }) };
      }
      const artMatch = /^opus-app:\/\/localhost\/artwork\/([0-9a-f]{32})$/.exec(urlStr);
      if (artMatch && method === 'GET') {
        const entry = artworks.get(artMatch[1]);
        artworks.delete(artMatch[1]);
        if (!entry) return { ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0) };
        const ab = entry.bytes.buffer.slice(entry.bytes.byteOffset, entry.bytes.byteOffset + entry.bytes.byteLength);
        return { ok: true, status: 200, arrayBuffer: async () => ab };
      }
      throw new Error(`Unexpected scheme fetch: ${method} ${urlStr}`);
    },
    navigator: { wakeLock: undefined, canShare: () => true },
    indexedDB: records?.indexedDB,
    Worker: BridgeWorker,
    location: { origin, protocol: 'opus-app:', hostname: 'localhost', pathname: '/Opus.html', href: `${origin}/Opus.html` },
    document,
    __RAPIER_NATIVE_CHROME: 'native',
    RapierHost: rapierHost,
  });
  ctx.window = ctx;
  ctx.self = ctx;
  ctx.globalThis = ctx;

  vm.runInContext(extractScriptBlock(htmlText, 'config-source'), ctx);
  vm.runInContext(extractScriptBlock(htmlText, 'platform-source'), ctx);
  vm.runInContext(extractScriptBlock(htmlText, 'app-source'), ctx);

  let reqSeq = 0;
  return {
    get registry() { return latestRegistry; },
    get state() { return latestState; },
    outputs,
    artworks,
    schemeRequests,
    exportedFiles,
    hostLog,
    createOutputInPage: (name, mime) => ctx.OpusPlatform.createOutput(name, mime),
    sendArtwork({ bytes, name = 'cover.png', mime = 'image/png' }) {
      const token = crypto.randomBytes(16).toString('hex');
      artworks.set(token, { bytes: bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), mime });
      hostHandler?.({
        data: JSON.stringify({
          type: 'event',
          event: 'artwork',
          detail: { artworkUrl: `${origin}/artwork/${token}`, name, mime },
        }),
      });
      return token;
    },
    setInspectStub(fn) { inspectStub = fn; },
    setConvertStub(fn) { convertStub = fn; },
    async settle(turns = 10) {
      for (let i = 0; i < turns; i++) {
        while (rafQueue.length) rafQueue.shift()();
        await new Promise(r => setImmediate(r));
      }
    },
    importFile({ name, mime, size = 65536, queueIfOpen = false, operationId = 1, ignored = 0 }) {
      const token = crypto.randomBytes(16).toString('hex');
      imports.set(token, { name, mime, size });
      hostHandler?.({
        data: JSON.stringify({
          type: 'event',
          event: 'files',
          detail: {
            files: [{
              token,
              name,
              mime,
              size,
              lastModified: 1700000000000,
              nativeUrl: `${origin}/imports/${token}/media`,
              operationId,
              ignored,
              ...(queueIfOpen ? { queueIfOpen: true } : {}),
            }],
          },
        }),
      });
    },
    setPricingMode(mode) {
      pricing = { pricingMode: mode, allFormatsFree: mode === 'allFormatsFree' };
      hostHandler?.({
        data: JSON.stringify({
          type: 'event',
          event: 'pricing.changed',
          detail: pricing,
        }),
      });
    },
    async invokeFromSwift(id, value) {
      reqSeq += 1;
      const requestId = `swift-${reqSeq}`;
      const startIndex = hostLog.length;
      hostHandler?.({
        data: JSON.stringify({
          type: 'event',
          event: 'controls.invoke',
          detail: value === undefined ? { requestId, id } : { requestId, id, value },
        }),
      });
      for (let i = 0; i < 40; i++) {
        const matchIdx = hostLog.findIndex((m, idx) => idx >= startIndex && m.operation === 'controls.result' && m.arguments?.requestId === requestId);
        if (matchIdx >= 0) {
          return {
            reply: hostLog[matchIdx].arguments,
            precedingOps: hostLog.slice(startIndex, matchIdx).map(m => m.operation),
          };
        }
        await new Promise(r => setImmediate(r));
      }
      throw new Error(`Timed out waiting for controls.result ${requestId}`);
    },
  };
}

function ffprobePackets(filePath, withRawData = false) {
  const args = [
    '-v', 'error', '-select_streams', 'a:0', '-show_packets', '-show_data_hash', 'sha256',
    ...(withRawData ? ['-show_data'] : []),
    '-print_format', 'json', filePath,
  ];
  const raw = execFileSync('ffprobe', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return JSON.parse(raw).packets;
}

function parseFfprobeHexDump(dumpText) {
  const bytes = [];
  for (const line of dumpText.trim().split('\n')) {
    const m = /^[0-9a-f]+:\s+((?:[0-9a-f]{2}\s?)+?)(?:\s{2,}|$)/i.exec(line);
    if (m) {
      const hex = m[1].replace(/\s+/g, '');
      for (let i = 0; i < hex.length; i += 2) {
        bytes.push(parseInt(hex.slice(i, i + 2), 16));
      }
    }
  }
  return NodeBuffer.from(bytes);
}

function flacHeaderLength(pkt) {
  const bsCode = (pkt[2] >> 4) & 0x0f;
  const srCode = pkt[2] & 0x0f;
  let pos = 4;
  const u0 = pkt[pos++];
  if (u0 >= 0x80) {
    for (let mask = 0x40; (u0 & mask) !== 0; mask >>= 1) pos++;
  }
  if (bsCode === 6) pos += 1;
  else if (bsCode === 7) pos += 2;
  if (srCode === 12) pos += 1;
  else if (srCode === 13 || srCode === 14) pos += 2;
  return pos + 1;
}

function isContiguousSubslice(needle, haystack) {
  if (needle.length === 0 || needle.length > haystack.length) return false;
  outer: for (let start = 0; start <= haystack.length - needle.length; start++) {
    for (let i = 0; i < needle.length; i++) {
      if (haystack[start + i] !== needle[i]) continue outer;
    }
    return true;
  }
  return false;
}

test('iOS loopback bridge: Convert switch state, grayed quality controls, Save label, ADTS audio/aac store admission, opusOnly gate, and unsupported copy fallback', async () => {
  const html = fs.readFileSync(opusHtmlPath, 'utf8');
  const app = createIosBridgePageHarness(html);
  await app.settle(12);

  assert.equal(app.state.phase, 'empty');
  assert.equal(app.registry.controls.find(c => c.id === 'output.convert').enabled, false);
  assert.equal(app.registry.controls.find(c => c.id === 'format').enabled, true);
  assert.equal(app.registry.controls.find(c => c.id === 'bitrate').enabled, true);
  assert.equal(app.registry.controls.find(c => c.id === 'channels').enabled, true);
  assert.equal(app.registry.controls.find(c => c.id === 'convert').label, 'Convert');

  const noFileToggle = await app.invokeFromSwift('output.convert', false);
  assert.equal(noFileToggle.reply.ok, false);
  assert.equal(noFileToggle.reply.reason, 'no_file');

  app.setInspectStub(async ({ file }) => ({
    name: file.name,
    codec: 'aac',
    container: 'adts',
    sampleRate: 48000,
    channels: 2,
    duration: 8.0,
    size: file.size,
    tracks: [],
    tags: { title: 'Original Clip' },
  }));
  app.setConvertStub(async payload => {
    const outBytes = NodeBuffer.from([0xff, 0xf1, 0x4c, 0x80, 0x01, 0x3f, 0xfc, 0xde, 0x04]);
    if (payload.nativeOutput) {
      const { token } = payload.nativeOutput;
      const rec = app.outputs.get(token);
      rec.chunks.push({ offset: 0, buf: outBytes });
      rec.writtenEnd = outBytes.length;
      rec.sealed = true;
      rec.data = outBytes;
      return { token, size: outBytes.length, sha256: sha256Hex(outBytes), name: 'Broadcast.aac', mime: 'audio/aac' };
    }
    return new Blob([outBytes], { type: 'audio/aac' });
  });

  app.importFile({ name: 'Broadcast.aac', mime: 'audio/aac' });
  await app.settle(12);

  assert.equal(app.state.phase, 'ready');
  assert.equal(app.state.values['output.convert'], true);
  assert.equal(app.registry.controls.find(c => c.id === 'output.convert').enabled, true);
  assert.equal(app.registry.controls.find(c => c.id === 'convert').label, 'Convert');
  assert.equal(app.state.document.outputName, 'Broadcast.opus');

  const offTurn = await app.invokeFromSwift('output.convert', false);
  assert.equal(offTurn.reply.ok, true);
  assert.equal(offTurn.reply.value, false);
  assert.equal(offTurn.precedingOps.includes('controls.describe'), true, 'controls.describe must flush before controls.result');
  assert.equal(offTurn.precedingOps.includes('controls.state'), true, 'controls.state must flush before controls.result');

  assert.equal(app.state.values['output.convert'], false);
  assert.equal(app.registry.controls.find(c => c.id === 'format').enabled, false);
  assert.equal(app.registry.controls.find(c => c.id === 'bitrate').enabled, false);
  assert.equal(app.registry.options.bitrates.length > 0, true);
  assert.equal(app.registry.controls.find(c => c.id === 'channels').enabled, false);
  assert.equal(app.registry.controls.find(c => c.id === 'convert').label, 'Save');
  assert.equal(app.registry.controls.find(c => c.id === 'convert').enabled, true);
  assert.equal(app.state.document.outputName, 'Broadcast.aac');

  for (const [id, val] of [['format', 'mp3'], ['bitrate', '128000'], ['channels', '1']]) {
    const blocked = await app.invokeFromSwift(id, val);
    assert.equal(blocked.reply.ok, false);
    assert.equal(blocked.reply.reason, 'copy_mode');
  }

  const trimRes = await app.invokeFromSwift('trim.start', 1.25);
  assert.equal(trimRes.reply.ok, true);
  assert.equal(app.state.values['trim.start'], 1.25);
  const metaRes = await app.invokeFromSwift('meta.title', 'Trimmed Broadcast');
  assert.equal(metaRes.reply.ok, true);
  assert.equal(app.state.values['meta.title'], 'Trimmed Broadcast');

  const saveCopy = await app.invokeFromSwift('convert');
  assert.equal(saveCopy.reply.ok, true);
  assert.equal(saveCopy.reply.value, 'Broadcast.aac');
  assert.equal(app.state.phase, 'done');
  assert.equal(app.state.canSave, true);

  const exportRes = await app.invokeFromSwift('save');
  assert.equal(exportRes.reply.ok, true);
  assert.equal(app.exportedFiles.length, 1);
  assert.equal(app.exportedFiles[0].mime, 'audio/aac');

  const backOn = await app.invokeFromSwift('output.convert', true);
  assert.equal(backOn.reply.ok, true);
  assert.equal(app.state.phase, 'ready');
  assert.equal(app.state.values['output.convert'], true);
  assert.equal(app.registry.controls.find(c => c.id === 'format').enabled, true);
  assert.equal(app.registry.controls.find(c => c.id === 'convert').label, 'Convert');
  assert.equal(app.state.document.outputName, 'Broadcast.opus');

  app.setPricingMode('opusOnly');
  await app.settle(6);
  await app.invokeFromSwift('output.convert', false);
  assert.equal(app.state.values['output.convert'], true);
  assert.equal(app.registry.controls.find(c => c.id === 'output.convert').locked, true);
  assert.equal(app.registry.controls.find(c => c.id === 'convert').label, 'Convert');

  app.setInspectStub(async ({ file }) => ({
    name: file.name,
    codec: 'opus',
    container: 'webm',
    sampleRate: 48000,
    channels: 1,
    duration: 12.0,
    size: file.size,
    tracks: [],
    tags: {},
  }));
  app.importFile({ name: 'webm-vp9.webm', mime: 'video/webm' });
  await app.settle(12);
  assert.equal(app.state.values['output.convert'], true, 'newly picked file starts with Convert on by default');
  await app.invokeFromSwift('output.convert', false);
  assert.equal(app.state.values['output.convert'], true, 'free keeps Convert on for an Opus file too');
  assert.equal(app.registry.controls.find(c => c.id === 'convert').label, 'Convert');
  assert.equal(app.state.document.outputName, 'webm-vp9.opus');

  app.setPricingMode('allFormatsFree');
  await app.settle(4);
  app.setInspectStub(async ({ file }) => ({
    name: file.name,
    codec: 'vorbis',
    container: 'ogg',
    sampleRate: 48000,
    channels: 2,
    duration: 4.0,
    size: file.size,
    tracks: [],
    tags: {},
  }));
  app.importFile({ name: 'legacy.ogg', mime: 'audio/ogg' });
  await app.settle(12);
  assert.equal(app.state.values['output.convert'], true, 'newly picked Vorbis file starts with Convert on by default');

  const vorbisOff = await app.invokeFromSwift('output.convert', false);
  assert.equal(vorbisOff.reply.ok, false);
  assert.equal(vorbisOff.reply.reason, 'Vorbis audio cannot be saved without converting.');
  assert.equal(app.state.values['output.convert'], true);
  assert.equal(app.state.statusText, 'Vorbis audio cannot be saved without converting.');
});

test('Switch ON parity with base commit and Switch OFF ffprobe packet equality across context/audio and context/clips', async () => {
  const currentHtml = fs.readFileSync(opusHtmlPath, 'utf8');
  let baseHtml = null;
  try {
    baseHtml = execFileSync('git', ['show', 'a4a28db:apps/opus-converter/Opus.html'], {
      cwd: repoRoot,
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    baseHtml = null;
  }

  if (baseHtml) {
    for (const blockId of ['mediabunny-source', 'codec-source', 'engine-source', 'worker-app-source']) {
      assert.equal(
        sha256Hex(NodeBuffer.from(extractScriptBlock(currentHtml, blockId))),
        sha256Hex(NodeBuffer.from(extractScriptBlock(baseHtml, blockId))),
        `${blockId} must stay identical to base commit`,
      );
    }
  }

  const dirs = [contextAudioDir, contextClipsDir].filter(d => fs.existsSync(d));
  if (dirs.length === 0) return;

  const currentConvertEngine = createHeadlessEngine(currentHtml, { deterministicWebCodecs: true });
  const baseConvertEngine = baseHtml ? createHeadlessEngine(baseHtml, { deterministicWebCodecs: true }) : null;
  const copyEngine = createHeadlessEngine(currentHtml, { forbidCodecs: true });

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ios-opus-ctx-verify-'));
  let verifiedCount = 0;
  try {
    for (const dir of dirs) {
      for (const entry of fs.readdirSync(dir).sort()) {
        const srcPath = path.join(dir, entry);
        if (!fs.statSync(srcPath).isFile()) continue;
        const srcBytes = fs.readFileSync(srcPath);
        const makeBlob = () => {
          const b = new Blob([srcBytes]);
          Object.defineProperty(b, 'name', { value: entry, configurable: true });
          return b;
        };

        if (baseConvertEngine) {
          const formatsToCheck = entry === 'tone.wav' ? ['opus', 'mp3', 'wav', 'flac', 'm4a'] : ['opus', 'wav'];
          for (const fmt of formatsToCheck) {
            currentConvertEngine.resetRng();
            const curOut = await currentConvertEngine.engine.convert({
              file: makeBlob(),
              format: fmt,
              trim: { start: 0.5, end: 2.0 },
            });
            baseConvertEngine.resetRng();
            const baseOut = await baseConvertEngine.engine.convert({
              file: makeBlob(),
              format: fmt,
              trim: { start: 0.5, end: 2.0 },
            });
            const curHash = sha256Hex(NodeBuffer.from(await curOut.arrayBuffer()));
            const baseHash = sha256Hex(NodeBuffer.from(await baseOut.arrayBuffer()));
            assert.equal(curHash, baseHash, `${entry} -> ${fmt}: Switch ON output must match base commit identically`);
          }
        }

        const untrimmedChunks = [];
        let untrimmedMaxEnd = 0;
        const untrimmedBlob = await copyEngine.engine.convert(
          { file: makeBlob(), copy: true },
          {
            createStore: () => ({
              write({ data, position }) {
                assert.ok(data.byteLength <= 262144, `${entry}: chunk ${data.byteLength} exceeds 256 KiB iOS store limit`);
                untrimmedChunks.push({ position, data: data.slice() });
                untrimmedMaxEnd = Math.max(untrimmedMaxEnd, position + data.byteLength);
              },
              finish(type) {
                const assembled = new Uint8Array(untrimmedMaxEnd);
                for (const c of untrimmedChunks) assembled.set(c.data, c.position);
                return new Blob([assembled], { type });
              },
              clear() {},
            }),
          },
        );
        const extMap = {
          'audio/ogg': 'opus',
          'audio/mp4': 'm4a',
          'audio/mpeg': 'mp3',
          'audio/flac': 'flac',
          'audio/wav': 'wav',
          'audio/aac': 'aac',
        };
        const outExt = extMap[untrimmedBlob.type];
        assert.ok(outExt, `Unexpected output MIME ${untrimmedBlob.type} for ${entry}`);

        const untrimmedPath = path.join(tmpDir, `untrimmed-${entry}.${outExt}`);
        fs.writeFileSync(untrimmedPath, NodeBuffer.from(await untrimmedBlob.arrayBuffer()));

        const trimmedBlob = await copyEngine.engine.convert({
          file: makeBlob(),
          copy: true,
          trim: { start: 1.92, end: 6.72 },
        });
        const trimmedPath = path.join(tmpDir, `trimmed-${entry}.${outExt}`);
        fs.writeFileSync(trimmedPath, NodeBuffer.from(await trimmedBlob.arrayBuffer()));

        const srcPackets = ffprobePackets(srcPath, outExt === 'flac');
        const untrimmedPackets = ffprobePackets(untrimmedPath, false);
        const trimmedPackets = ffprobePackets(trimmedPath, outExt === 'flac');

        const srcHashes = srcPackets.map(p => p.data_hash);
        const untrimmedHashes = untrimmedPackets.map(p => p.data_hash);
        const trimmedHashes = trimmedPackets.map(p => p.data_hash);

        if (entry === 'mkv-h264-gop10s.mkv') {
          assert.deepEqual(untrimmedHashes, srcHashes.slice(0, untrimmedHashes.length));
          assert.equal(untrimmedHashes.length, srcHashes.length - 1);
        } else {
          assert.deepEqual(untrimmedHashes, srcHashes, `${entry}: untrimmed packet hashes must equal source identically`);
        }

        if (outExt === 'flac') {
          const stripFlac = pkt => {
            const raw = parseFfprobeHexDump(pkt.data);
            return raw.subarray(flacHeaderLength(raw), raw.length - 2).toString('hex');
          };
          const srcSubframes = srcPackets.map(stripFlac);
          const trimmedSubframes = trimmedPackets.map(stripFlac);
          assert.equal(
            isContiguousSubslice(trimmedSubframes, srcSubframes),
            true,
            `${entry}: trimmed FLAC compressed subframes must equal contiguous source subframes`,
          );
        } else {
          assert.equal(
            isContiguousSubslice(trimmedHashes, srcHashes),
            true,
            `${entry}: trimmed audio packets must be an exact contiguous slice of source audio packets`,
          );
        }

        verifiedCount++;
      }
    }
    assert.equal(verifiedCount, 9, 'Must verify all 9 context/audio and context/clips files');
    assert.deepEqual(copyEngine.counts(), { decodeCalls: 0, encodeCalls: 0 });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('iOS loopback bridge: a setting changed on Done keeps the finished file until Convert, and Convert runs again from Done', async () => {
  const html = fs.readFileSync(opusHtmlPath, 'utf8');
  const app = createIosBridgePageHarness(html);
  await app.settle(12);
  app.setInspectStub(async ({ file }) => ({
    name: file.name,
    codec: 'pcm-s16',
    container: 'wav',
    sampleRate: 48000,
    channels: 1,
    duration: 2.0,
    size: file.size,
    tracks: [],
    tags: {},
  }));
  let converts = 0;
  app.setConvertStub(async payload => {
    converts += 1;
    const outBytes = NodeBuffer.from([0x4f, 0x67, 0x67, 0x53, converts]);
    if (payload.nativeOutput) {
      const { token } = payload.nativeOutput;
      const rec = app.outputs.get(token);
      rec.chunks.push({ offset: 0, buf: outBytes });
      rec.writtenEnd = outBytes.length;
      rec.sealed = true;
      rec.data = outBytes;
      const mp3 = payload.format === 'mp3' || converts > 1;
      return { token, size: outBytes.length, sha256: sha256Hex(outBytes), name: mp3 ? 'Again.mp3' : 'Again.opus', mime: mp3 ? 'audio/mpeg' : 'audio/ogg' };
    }
    return new Blob([outBytes]);
  });

  app.importFile({ name: 'Again.wav', mime: 'audio/wav' });
  await app.settle(12);
  assert.equal(app.state.phase, 'ready');

  const first = await app.invokeFromSwift('convert');
  assert.equal(first.reply.ok, true, `first convert: ${first.reply.reason} ${app.state.statusText}`);
  await app.settle(6);
  assert.equal(app.state.phase, 'done');
  const firstToken = app.state.document.outputToken;
  assert.ok(firstToken);

  const fmt = await app.invokeFromSwift('format', 'mp3');
  assert.equal(fmt.reply.ok, true);
  await app.settle(4);
  assert.equal(app.state.phase, 'done', 'the finished file stays on screen after a setting changes');
  assert.equal(app.state.document.outputToken, firstToken);

  const again = await app.invokeFromSwift('convert');
  assert.equal(again.reply.ok, true, `Convert from Done: ${again.reply.reason}`);
  await app.settle(6);
  assert.equal(app.state.phase, 'done');
  assert.equal(converts, 2);
  assert.notEqual(app.state.document.outputToken, firstToken);
});

test('iOS loopback bridge: a tap on Trim start plus moves the start by one step, and a long press is a hold', async () => {
  const html = fs.readFileSync(opusHtmlPath, 'utf8');
  const app = createIosBridgePageHarness(html);
  await app.settle(12);
  app.setInspectStub(async ({ file }) => ({
    name: file.name,
    codec: 'pcm-s16',
    container: 'wav',
    sampleRate: 48000,
    channels: 1,
    duration: 24.0,
    size: file.size,
    tracks: [],
    tags: {},
  }));
  app.importFile({ name: 'Walk.wav', mime: 'audio/wav' });
  await app.settle(12);
  assert.equal(app.state.phase, 'ready');
  assert.equal(app.state.values['trim.start'], 0);

  const down = await app.invokeFromSwift('trim.nudgeHold', 'down:start:1');
  assert.equal(down.reply.ok, true, `down: ${down.reply.reason}`);
  const up = await app.invokeFromSwift('trim.nudgeHold', 'up:start:1');
  assert.equal(up.reply.ok, true, `up: ${up.reply.reason}`);
  assert.equal(up.reply.value, 'tap');
  await app.settle(4);
  assert.equal(app.state.values['trim.start'], 1, 'a tap moves the start by the 1 s step');

  const nudge = await app.invokeFromSwift('trim.nudge', 'start:-1');
  assert.equal(nudge.reply.ok, true, `nudge: ${nudge.reply.reason}`);
  await app.settle(4);
  assert.equal(app.state.values['trim.start'], 0, 'the accessibility nudge moves it back by one step');

  await app.invokeFromSwift('trim.nudgeHold', 'down:start:1');
  await new Promise(r => setTimeout(r, 600));
  const held = await app.invokeFromSwift('trim.nudgeHold', 'up:start:1');
  assert.equal(held.reply.value, 'hold', 'a press past the hold delay is a hold, not a tap');
});

test('iOS loopback bridge: Done names the bitrate a narrow recording was really given', async () => {
  const html = fs.readFileSync(opusHtmlPath, 'utf8');
  const wav = rate => {
    const bytes = NodeBuffer.alloc(44 + rate * 2);
    bytes.write('RIFF', 0); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write('WAVEfmt ', 8); bytes.writeUInt32LE(16, 16);
    bytes.writeUInt16LE(1, 20); bytes.writeUInt16LE(1, 22); bytes.writeUInt32LE(rate, 24); bytes.writeUInt32LE(rate * 2, 28);
    bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34); bytes.write('data', 36); bytes.writeUInt32LE(rate * 2, 40);
    for (let i = 0; i < rate; i++) bytes.writeInt16LE(Math.round(Math.sin(i / 9) * 9000), 44 + i * 2);
    return new FileCtor([bytes], 'PhoneCall.wav', { type: 'audio/wav' });
  };
  const used = async (rate, extra = {}) => {
    let last = null;
    await createHeadlessEngine(html, { deterministicWebCodecs: true }).engine.convert({ file: wav(rate), format: 'opus', channels: 1, bitrate: 64000, bitrateExplicit: false, ...extra },
      { onProgress: value => { last = value; } });
    return last.usedBitrate;
  };
  assert.equal(await used(8000), 19200);
  assert.equal(await used(48000), undefined, 'nothing lowered it');
  assert.equal(await used(8000, { bitrateExplicit: true }), 64000, 'a chosen bitrate is kept');

  const records = createRecordStore();
  const app = createIosBridgePageHarness(html, { records });
  await app.settle(12);
  app.setInspectStub(async ({ file }) => ({ name: file.name, codec: 'pcm-s16', container: 'wav', sampleRate: 8000, channels: 1, duration: 8, size: file.size, tracks: [], tags: {} }));
  app.importFile({ name: 'PhoneCall.wav', mime: 'audio/wav' });
  await app.settle(12);
  app.setConvertStub(async (msg, progress) => {
    progress({ progress: 1, processedTime: 8, usedBitrate: 19200 });
    return { nativeToken: msg.nativeOutput.token, size: 4096, type: 'audio/ogg', name: 'PhoneCall.opus' };
  });
  await app.invokeFromSwift('convert');
  await app.settle(20);
  assert.equal(app.state.phase, 'done');
  assert.match(app.state.outputSummary, /19\.2 kb\/s/);
  assert.equal(records.values.get('active').payload.usedBitrate, 19200, 'a page that takes its place says the same');
});

test('iOS loopback bridge: a finished file is there again on a new page, with its source or without it', async () => {
  const html = fs.readFileSync(opusHtmlPath, 'utf8');
  const records = createRecordStore();
  const inspect = async ({ file }) => ({ name: file.name, codec: 'pcm-s16', container: 'wav', sampleRate: 48000, channels: 2, duration: 8, size: file.size, tracks: [], tags: {} });
  const first = createIosBridgePageHarness(html, { records });
  await first.settle(12);
  first.setInspectStub(inspect);
  first.importFile({ name: 'Interview.wav', mime: 'audio/wav' });
  await first.settle(12);
  await first.invokeFromSwift('trim.end', 5);
  let made = null;
  first.setConvertStub(async msg => {
    made = { token: msg.nativeOutput.token, size: 4096, name: 'Interview.opus', mime: 'audio/ogg' };
    return { nativeToken: made.token, size: made.size, type: made.mime, name: made.name };
  });
  await first.invokeFromSwift('convert');
  await first.settle(20);
  assert.equal(first.state.phase, 'done');
  const source = records.values.get('active').payload.file;

  const second = createIosBridgePageHarness(html, { records, retained: made,
    files: [{ token: source.nativeToken, name: source.name, mime: 'audio/wav', size: source.size, nativeUrl: source.nativeUrl }] });
  await second.settle(30);
  assert.equal(second.state.phase, 'done');
  assert.equal(second.state.document.outputToken, made.token);
  assert.equal(second.state.document.outputName, 'Interview.opus');
  assert.equal(second.state.document.sourceName, 'Interview.wav');
  assert.equal(second.state.values['trim.end'], 5);
  assert.equal(second.state.canSave, true);
  assert.equal(second.state.hasQueuedFile, false, 'the source is not offered as another file');

  const third = createIosBridgePageHarness(html, { records, retained: made });
  third.setInspectStub(inspect);
  third.importFile({ name: 'Shared Memo.wav', mime: 'audio/wav', queueIfOpen: true });
  await third.settle(30);
  assert.equal(third.state.phase, 'done');
  assert.equal(third.state.document.outputToken, made.token);
  assert.equal(third.state.hasQueuedFile, true);
  await third.invokeFromSwift('input.reset');
  await third.settle(20);
  assert.equal(third.state.document.sourceName, 'Shared Memo.wav');
  assert.ok(third.hostLog.some(m => m.operation === 'files.release' && m.arguments.token === made.token), 'closing it lets it go');
  assert.equal(records.values.size, 0);

  const fourth = createIosBridgePageHarness(html);
  fourth.setInspectStub(inspect);
  fourth.importFile({ name: 'Interview.wav', mime: 'audio/wav' });
  await fourth.settle(20);
  assert.equal(fourth.state.phase, 'ready');
});

test('iOS loopback bridge: a Share Extension batch arriving while a file is open in ready queues behind it and opens via input.reset', async () => {
  const html = fs.readFileSync(opusHtmlPath, 'utf8');
  const app = createIosBridgePageHarness(html);
  await app.settle(12);
  app.setInspectStub(async ({ file }) => ({
    name: file.name,
    codec: 'pcm-s16',
    container: 'wav',
    sampleRate: 48000,
    channels: 2,
    duration: file.name.startsWith('Shared') ? 4.0 : 8.0,
    size: file.size,
    tracks: [],
    tags: {},
  }));

  app.importFile({ name: 'Field Note.wav', mime: 'audio/wav', queueIfOpen: true });
  await app.settle(12);
  assert.equal(app.state.phase, 'ready');
  assert.equal(app.state.document.sourceName, 'Field Note.wav');
  assert.equal(app.state.hasQueuedFile, false);

  app.importFile({ name: 'Shared Voice Memo.wav', mime: 'audio/wav', queueIfOpen: true });
  await app.settle(8);
  assert.equal(app.state.phase, 'ready');
  assert.equal(app.state.document.sourceName, 'Field Note.wav', 'open file stays loaded while shared batch queues');
  assert.equal(app.state.hasQueuedFile, true, 'hasQueuedFile becomes true so overflow menu offers Open Shared File');
  assert.equal(app.registry.controls.find(c => c.id === 'input.reset')?.enabled, true);

  const promoted = await app.invokeFromSwift('input.reset');
  assert.equal(promoted.reply.ok, true);
  await app.settle(12);
  assert.equal(app.state.phase, 'ready');
  assert.equal(app.state.document.sourceName, 'Shared Voice Memo.wav');
  assert.equal(app.state.hasQueuedFile, false);

  app.importFile({ name: 'Shared Lecture.wav', mime: 'audio/wav', queueIfOpen: true, operationId: 2, ignored: 2 });
  await app.settle(8);
  assert.equal(app.state.document.sourceName, 'Shared Voice Memo.wav');
  assert.doesNotMatch(app.state.statusText, /not opened/);
  await app.invokeFromSwift('input.reset');
  await app.settle(12);
  assert.equal(app.state.document.sourceName, 'Shared Lecture.wav');
  assert.equal(app.state.statusText, 'Opened the first shared file. 2 additional files were not opened.');
  assert.equal(app.registry.controls.find(c => c.id === 'convert')?.enabled, true);
});

test('opus-app scheme handler bridge: positional output chunks and cover artwork flow as raw ArrayBuffers with zero bytesBase64 JSON', async () => {
  const html = fs.readFileSync(opusHtmlPath, 'utf8');
  const adapted = adaptOpusHtmlForScheme(html);
  assert.equal(adapted.includes('http://127.0.0.1'), false, 'Adapted Opus.html must contain zero loopback HTTP URLs');
  assert.equal(adapted.includes('bytesBase64'), false, 'Adapted Opus.html must contain zero bytesBase64 references');

  const app = createIosBridgePageHarness(html);
  await app.settle(12);

  const stream = await app.createOutputInPage('Podcast.opus', 'audio/ogg');
  const placeholderHeader = new Uint8Array(64);
  const payload = new Uint8Array(1024);
  for (let i = 0; i < payload.length; i++) payload[i] = (i * 29) & 0xff;
  const finalHeader = new Uint8Array(64);
  finalHeader.set([0x4f, 0x67, 0x67, 0x53], 0);
  finalHeader.fill(0xcd, 4);

  await stream.write(0, placeholderHeader.buffer);
  await stream.write(64, payload.buffer);
  await stream.write(0, finalHeader.buffer);
  const sealed = await stream.finish(64 + payload.length, 'audio/ogg');
  assert.equal(sealed.size, 64 + payload.length);
  await stream.abort(true);

  let capturedJob = null;
  app.setConvertStub(async job => {
    capturedJob = job;
    assert.match(job.file.nativeUrl, /^opus-app:\/\/localhost\/imports\/[0-9a-f]{32}\/media$/);
    const outBytes = NodeBuffer.from([0x4f, 0x67, 0x67, 0x53, 0x01, 0x02, 0x03, 0x04]);
    if (job.nativeOutput) {
      const { token } = job.nativeOutput;
      const rec = app.outputs.get(token);
      rec.chunks.push({ offset: 0, buf: outBytes });
      rec.writtenEnd = outBytes.length;
      rec.sealed = true;
      rec.data = outBytes;
      return { token, size: outBytes.length, sha256: sha256Hex(outBytes), name: 'Interview.opus', mime: 'audio/ogg' };
    }
    return new Blob([outBytes], { type: 'audio/ogg' });
  });

  app.importFile({ name: 'Interview.m4a', mime: 'audio/mp4', size: 131072 });
  await app.settle(12);
  assert.equal(app.state.phase, 'ready');

  const minimalPng = NodeBuffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64'
  );
  const artToken = app.sendArtwork({ bytes: minimalPng, name: 'Album.png', mime: 'image/png' });
  await app.settle(12);
  assert.equal(app.artworks.has(artToken), false, 'One-shot artwork slot must be consumed on first GET');
  assert.ok(app.schemeRequests.some(r => r.method === 'GET' && r.url === `opus-app://localhost/artwork/${artToken}`));

  const conv = await app.invokeFromSwift('convert');
  assert.equal(conv.reply.ok, true);
  await app.settle(12);
  assert.equal(app.state.phase, 'done');

  assert.equal(app.hostLog.some(m => m.operation === 'files.chunk'), false, 'Zero files.chunk IPC calls');
  assert.equal(JSON.stringify(app.hostLog).includes('bytesBase64'), false, 'Zero bytesBase64 in host IPC log');
  const chunkPosts = app.schemeRequests.filter(r => r.method === 'POST' && r.url.startsWith('opus-app://localhost/outputs/'));
  assert.equal(chunkPosts.length, 3, 'Expected 3 raw binary positional POST requests including header backpatch');
  const artBytes = capturedJob?.tags?.images?.[0]?.data;
  assert.ok(artBytes, 'Raw fetched artwork bytes must be attached to conversion job');
  assert.equal(NodeBuffer.compare(NodeBuffer.from(artBytes), minimalPng), 0, 'Cover artwork bytes must arrive bit-identical without base64');
  const firstRec = app.outputs.get(sealed.nativeToken);
  assert.equal(firstRec.sealed, true);
  assert.equal(firstRec.data.subarray(0, 4).toString('utf8'), 'OggS');
});

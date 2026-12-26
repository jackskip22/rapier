import assert from 'node:assert/strict';
import * as nodeBuffer from 'node:buffer';
import * as nodeCrypto from 'node:crypto';
import * as nodeFs from 'node:fs';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import * as nodeOs from 'node:os';
import { tmpdir } from 'node:os';
import * as nodePath from 'node:path';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import * as nodeUrl from 'node:url';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as nodeWorker from 'node:worker_threads';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');
const engineSwiftPath = join(here, 'JPEGXL', 'Engine', 'JXLEngine.swift');
const engineWebSrcDir = join(here, 'JPEGXL', 'EngineWeb');

if (typeof process.getBuiltinModule !== 'function') {
  const builtins = {
    fs: nodeFs, 'node:fs': nodeFs,
    path: nodePath, 'node:path': nodePath,
    url: nodeUrl, 'node:url': nodeUrl,
    buffer: nodeBuffer, 'node:buffer': nodeBuffer,
    worker_threads: nodeWorker, 'node:worker_threads': nodeWorker,
    os: nodeOs, 'node:os': nodeOs,
    crypto: nodeCrypto, 'node:crypto': nodeCrypto,
  };
  process.getBuiltinModule = (id) => builtins[id];
}
if (!globalThis.Deno) {
  globalThis.Deno = { version: { deno: '2.0.0' } };
}

function parseSwiftReplySchemas(swiftSource) {
  const structs = new Map();
  const structRe = /private struct (\w+)(?:<[^>]+>)?:\s*Codable,\s*Sendable\s*\{([\s\S]*?)\n\}/g;
  for (const match of swiftSource.matchAll(structRe)) {
    const name = match[1];
    const body = match[2];
    const fields = [];
    for (const line of body.split('\n')) {
      const prop = line.trim().match(/^let\s+(\w+):\s*([\w[\]]+)(\?)?$/);
      if (prop) {
        fields.push({
          name: prop[1],
          swiftType: prop[2],
          optional: Boolean(prop[3]),
        });
      }
    }
    structs.set(name, fields);
  }

  const opToReplyType = new Map();
  const execRe = /executeOnHost\(\s*srv:[\s\S]*?op:\s*"([^"]+)"[\s\S]*?replyType:\s*(\w+)\.self/g;
  for (const match of swiftSource.matchAll(execRe)) {
    opToReplyType.set(match[1], match[2]);
  }
  return { structs, opToReplyType };
}

function assertMatchesSwiftField(value, swiftType, context) {
  if (swiftType === 'String') {
    assert.equal(typeof value, 'string', `${context} must be String`);
    return;
  }
  if (swiftType === 'Bool') {
    assert.equal(typeof value, 'boolean', `${context} must be Bool`);
    return;
  }
  if (swiftType === 'Int') {
    assert.equal(typeof value, 'number', `${context} must be Int`);
    assert.equal(Number.isInteger(value), true, `${context} must be an integer (got ${value})`);
    return;
  }
  if (swiftType === 'Double') {
    assert.equal(typeof value, 'number', `${context} must be Double`);
    assert.equal(Number.isFinite(value), true, `${context} must be finite Double`);
    return;
  }
  if (swiftType === '[Int]') {
    assert.equal(Array.isArray(value), true, `${context} must be [Int]`);
    for (let i = 0; i < value.length; i++) {
      assert.equal(typeof value[i], 'number', `${context}[${i}] must be Int`);
      assert.equal(Number.isInteger(value[i]), true, `${context}[${i}] must be integer`);
    }
    return;
  }
  assert.fail(`Unhandled Swift field type ${swiftType} at ${context}`);
}

function assertMatchesSwiftStruct(obj, structName, structs, metaStructName = null) {
  assert.equal(typeof obj, 'object', `${structName} payload must be a JSON object`);
  assert.notEqual(obj, null, `${structName} payload must not be null`);
  const fields = structs.get(structName);
  assert.ok(fields && fields.length > 0, `Missing Swift struct ${structName}`);

  for (const field of fields) {
    const val = obj[field.name];
    if (val === undefined || val === null) {
      assert.equal(field.optional, true, `${structName}.${field.name} is non-optional in Swift but was ${val}`);
      continue;
    }
    if (field.swiftType === 'Meta') {
      assert.ok(metaStructName, `${structName}.meta requires metaStructName`);
      assertMatchesSwiftStruct(val, metaStructName, structs);
    } else {
      assertMatchesSwiftField(val, field.swiftType, `${structName}.${field.name}`);
    }
  }

  const declaredNames = new Set(fields.map((f) => f.name));
  for (const actualKey of Object.keys(obj)) {
    if (structName === 'JXLPageControlEnvelope' && actualKey === 'meta') continue;
    assert.equal(
      declaredNames.has(actualKey),
      true,
      `Reply emitted undeclared property ${actualKey} not modeled on Swift ${structName}`,
    );
  }
}

test('JXLEngine.swift uses one JSONDecoder and Codable reply structs with zero dictionary hand casts', () => {
  const swift = readFileSync(engineSwiftPath, 'utf8');
  assert.equal((swift.match(/JSONDecoder\(\)/g) || []).length, 1);
  assert.equal((swift.match(/JSONSerialization\.jsonObject/g) || []).length, 0);
  assert.doesNotMatch(swift, /as\?\s*\[String:\s*Any\]/);
  assert.doesNotMatch(swift, /as\?\s*NSNumber/);
  assert.doesNotMatch(swift, /as\?\s*\[NSNumber\]/);
  assert.doesNotMatch(swift, /\b(?:meta|retryMeta|dict)\["[^"]+"\]/);

  const { structs, opToReplyType } = parseSwiftReplySchemas(swift);
  assert.equal(structs.size, 20);
  const expectedOps = [
    'probe',
    'isBroken',
    'encodeAnimation',
    'recompress',
    'restore',
    'probeVideo',
    'readVideo',
    'decodeAnimation',
    'decodeHDR',
    'decode',
    'inspect',
    'verifyArchive',
    'verifyConversion',
    'cleanDNG',
    'encodeRawTile',
    'decodeRawTile',
    'encode',
    'rasterizeSvg',
    'readHDRToSRGB',
  ];
  for (const op of expectedOps) {
    assert.ok(opToReplyType.has(op), `Missing executeOnHost replyType mapping for op ${op}`);
    assert.ok(structs.has(opToReplyType.get(op)), `Missing Codable struct for op ${op}`);
  }
});

test('Real page.mjs and encoder.mjs replies across every operation decode cleanly against JXLEngine.swift Codable shapes', async () => {
  const swift = readFileSync(engineSwiftPath, 'utf8');
  const { structs, opToReplyType } = parseSwiftReplySchemas(swift);

  const stageDir = mkdtempSync(join(tmpdir(), 'ios-jpegxl-replies-'));
  const webDir = join(stageDir, 'EngineWeb');
  cpSync(engineWebSrcDir, webDir, { recursive: true });
  mkdirSync(join(webDir, 'jpegxl'), { recursive: true });
  mkdirSync(join(webDir, 'vendor'), { recursive: true });

  const vendorJxlDir = join(repoRoot, 'images', 'vendor', 'rapier-jxl');
  for (const modName of ['max', 'jpeg', 'decode', 'animation', 'hdr']) {
    const stagedMod = join(engineWebSrcDir, 'jpegxl', `${modName}.mjs`);
    cpSync(existsSync(stagedMod) ? stagedMod : join(vendorJxlDir, `${modName}.mjs`), join(webDir, 'jpegxl', `${modName}.mjs`));
  }
  for (const modName of ['metadata', 'verify']) {
    const stagedMod = join(engineWebSrcDir, 'jpegxl', `${modName}.mjs`);
    const repoMod = join(repoRoot, 'images', 'jxl', 'v7', `${modName}.mjs`);
    if (existsSync(stagedMod)) {
      cpSync(stagedMod, join(webDir, 'jpegxl', `${modName}.mjs`));
    } else {
      writeFileSync(
        join(webDir, 'jpegxl', `${modName}.mjs`),
        `export * from ${JSON.stringify(pathToFileURL(repoMod).href)};\n`,
      );
    }
  }

  cpSync(join(repoRoot, 'jxl', 'mediabunny-reader.mjs'), join(webDir, 'vendor', 'mediabunny-reader.mjs'));
  cpSync(join(repoRoot, 'images', 'whole-picture.mjs'), join(webDir, 'vendor', 'whole-picture.mjs'));
  cpSync(join(repoRoot, 'jxl', 'place.mjs'), join(webDir, 'vendor', 'place.mjs'));
  writeFileSync(join(webDir, 'vendor', 'mediabunny-1.66.5.min.js'), '');

  const inputs = new Map();
  const outputs = new Map();

  const server = createServer((req, res) => {
    const url = req.url || '/';
    if (req.method === 'HEAD' && url.startsWith('/in/')) {
      const key = decodeURIComponent(url.slice(4));
      const buf = inputs.get(key);
      if (!buf) {
        res.writeHead(404);
        res.end();
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(buf.byteLength),
        'Accept-Ranges': 'bytes',
      });
      res.end();
      return;
    }
    if (req.method === 'GET' && url.startsWith('/in/')) {
      const key = decodeURIComponent(url.slice(4));
      const buf = inputs.get(key);
      if (!buf) {
        res.writeHead(404);
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      res.end(buf);
      return;
    }
    if (req.method === 'POST' && url.startsWith('/out/')) {
      const parts = url.slice(5).split('/');
      const key = `${parts[0]}:${parts[1]}`;
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        outputs.set(key, Buffer.concat(chunks));
        res.writeHead(204);
        res.end();
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const baseHttp = `http://127.0.0.1:${server.address().port}/`;
  const encoderFileUrl = pathToFileURL(join(webDir, 'encoder.mjs')).href;
  const pageFileUrl = pathToFileURL(join(webDir, 'page.mjs')).href;

  const workerBootSrc = `
const { parentPort } = require('node:worker_threads');
if (typeof process.getBuiltinModule !== 'function') {
  const b = {
    fs: require('node:fs'), 'node:fs': require('node:fs'),
    path: require('node:path'), 'node:path': require('node:path'),
    url: require('node:url'), 'node:url': require('node:url'),
    buffer: require('node:buffer'), 'node:buffer': require('node:buffer'),
    worker_threads: require('node:worker_threads'), 'node:worker_threads': require('node:worker_threads'),
    os: require('node:os'), 'node:os': require('node:os'),
    crypto: require('node:crypto'), 'node:crypto': require('node:crypto'),
  };
  process.getBuiltinModule = (id) => b[id];
}
if (!globalThis.Deno) globalThis.Deno = { version: { deno: '2.0.0' } };
globalThis.isSecureContext = true;
const origFetch = globalThis.fetch;
globalThis.fetch = (u, init) => origFetch(new URL(String(u), ${JSON.stringify(baseHttp)}), init);
globalThis.postMessage = (msg) => parentPort.postMessage(msg);
const readyMod = import(${JSON.stringify(encoderFileUrl)});
parentPort.on('message', async (data) => { await readyMod; globalThis.onmessage?.({ data }); });
`;

  const savedGlobals = {
    Worker: globalThis.Worker,
    location: globalThis.location,
    webkit: globalThis.webkit,
    rapierJXL: globalThis.rapierJXL,
    Mediabunny: globalThis.Mediabunny,
    isSecureContext: globalThis.isSecureContext,
    fetch: globalThis.fetch,
  };

  const swiftEnvelopes = [];
  const waiters = new Set();
  const activeWorkers = [];

  class FakeMediabunnyBlobSource {
    constructor(file) {
      this.file = file;
    }
  }
  class FakeMediabunnyInput {
    constructor() {}
    async getPrimaryVideoTrack() {
      return {
        async canDecode() { return true; },
        async getDisplayWidth() { return 16; },
        async getDisplayHeight() { return 12; },
        async getFirstTimestamp() { return 0; },
        async getDurationFromMetadata() { return 0.2; },
        async computeDuration() { return 0.2; },
      };
    }
    async getPrimaryAudioTrack() {
      return { codec: 'opus' };
    }
    dispose() {}
  }
  class FakeMediabunnyCanvasSink {
    constructor(_track, { width, height }) {
      this.width = width;
      this.height = height;
    }
    async *canvases(first, last) {
      const w = this.width;
      const h = this.height;
      const pixels = new Uint8ClampedArray(w * h * 4);
      for (let i = 0; i < pixels.length; i += 4) {
        pixels[i] = 40;
        pixels[i + 1] = 120;
        pixels[i + 2] = 200;
        pixels[i + 3] = 255;
      }
      const makeCanvas = () => ({
        getContext() {
          return {
            getImageData() {
              return { data: pixels };
            },
          };
        },
      });
      yield { canvas: makeCanvas(), timestamp: first };
      if (last - first >= 0.1) {
        yield { canvas: makeCanvas(), timestamp: first + 0.08 };
      }
    }
  }

  class WebWorkerShim {
    constructor() {
      this._nw = new nodeWorker.Worker(workerBootSrc, { eval: true });
      activeWorkers.push(this._nw);
      this._nw.on('message', (data) => this.onmessage?.({ data }));
      this._nw.on('error', (err) => this.onerror?.({ message: err.message, preventDefault() {} }));
    }
    postMessage(msg) {
      this._nw.postMessage(msg);
    }
    terminate() {
      return this._nw.terminate();
    }
  }

  const waitEnvelope = (predicate) =>
    new Promise((res, rej) => {
      const existing = swiftEnvelopes.find(predicate);
      if (existing) {
        res(existing);
        return;
      }
      const timer = setTimeout(() => {
        waiters.delete(listener);
        rej(new Error('Timed out waiting for page reply envelope'));
      }, 30000);
      const listener = (env) => {
        if (predicate(env)) {
          clearTimeout(timer);
          waiters.delete(listener);
          res(env);
        }
      };
      waiters.add(listener);
    });

  const runJob = async (job, expectError = false) => {
    globalThis.rapierJXL.run(job);
    const terminal = await waitEnvelope(
      (m) => m.id === job.id && (m.type === 'done' || m.type === 'error'),
    );
    if (expectError) {
      assert.equal(terminal.type, 'error');
      assertMatchesSwiftStruct(terminal, 'JXLPageControlEnvelope', structs);
      return terminal;
    }
    assert.equal(terminal.type, 'done', `Job ${job.id} (${job.op}) failed: ${terminal.code} ${terminal.message}`);
    const replyStruct = opToReplyType.get(job.op);
    assert.ok(replyStruct, `No Swift reply struct mapped for ${job.op}`);
    assertMatchesSwiftStruct(terminal, 'JXLPageDoneEnvelope', structs, replyStruct);
    return terminal;
  };

  try {
    const origFetch = globalThis.fetch;
    globalThis.location = { href: `${pathToFileURL(join(webDir, 'encoder.html')).href}` };
    globalThis.isSecureContext = true;
    globalThis.Worker = WebWorkerShim;
    globalThis.Mediabunny = {
      ALL_FORMATS: [],
      BlobSource: FakeMediabunnyBlobSource,
      Input: FakeMediabunnyInput,
      CanvasSink: FakeMediabunnyCanvasSink,
    };
    globalThis.fetch = (u, init) => origFetch(new URL(String(u), baseHttp), init);
    globalThis.webkit = {
      messageHandlers: {
        rapierJXL: {
          postMessage(rawJson) {
            assert.equal(typeof rawJson, 'string');
            const parsed = JSON.parse(rawJson);
            assertMatchesSwiftStruct(parsed, 'JXLPageControlEnvelope', structs);
            swiftEnvelopes.push(parsed);
            for (const fn of [...waiters]) fn(parsed);
          },
        },
      },
    };

    await import(`${pageFileUrl}?t=${Date.now()}`);
    await waitEnvelope((m) => m.type === 'ready');

    await runJob({ id: 'job-probe', op: 'probe' });

    const sampleJpeg = readFileSync(join(here, 'JPEGXL', 'DemoLibrary', 'IMG_4623.JPG'));
    inputs.set('job-whole', sampleJpeg);
    assert.equal((await runJob({ id: 'job-whole', op: 'isBroken' })).meta.broken, false);
    const holed = Buffer.from(sampleJpeg);
    holed.fill(0, holed.length >> 1, (holed.length >> 1) + 20_000);
    inputs.set('job-holed', holed);
    assert.equal((await runJob({ id: 'job-holed', op: 'isBroken' })).meta.broken, true);

    inputs.set('job-recompress', sampleJpeg);
    await runJob({
      id: 'job-recompress',
      op: 'recompress',
      mime: 'image/jpeg',
      options: { effort: 3, gainMap: true },
    });
    const recompressedJxl = outputs.get('job-recompress:result');
    assert.ok(recompressedJxl && recompressedJxl.byteLength > 0);

    inputs.set('job-restore', recompressedJxl);
    await runJob({
      id: 'job-restore',
      op: 'restore',
      mime: 'image/jxl',
    });

    const w = 8;
    const h = 8;
    const rgba8 = Buffer.alloc(w * h * 4);
    for (let i = 0; i < rgba8.length; i += 4) {
      rgba8[i] = (i * 7) & 255;
      rgba8[i + 1] = (i * 13) & 255;
      rgba8[i + 2] = (i * 29) & 255;
      rgba8[i + 3] = 255;
    }

    inputs.set('job-encode-lossy', rgba8);
    await runJob({
      id: 'job-encode-lossy',
      op: 'encode',
      mime: 'application/x-rgba',
      pixelSpec: { width: w, height: h, bitDepth: 8, colorSpace: 'srgb' },
      options: { effort: 3, quality: 85, sourceWidth: w, sourceHeight: h },
    });
    const lossyJxl = outputs.get('job-encode-lossy:result');
    assert.ok(lossyJxl && lossyJxl.byteLength > 0);

    inputs.set('job-encode-exact', rgba8);
    await runJob({
      id: 'job-encode-exact',
      op: 'encode',
      mime: 'application/x-rgba',
      pixelSpec: { width: w, height: h, bitDepth: 8, colorSpace: 'srgb' },
      options: { effort: 3, fidelity: 'exact', sourceWidth: w, sourceHeight: h },
    });
    const exactJxl = outputs.get('job-encode-exact:result');
    assert.ok(exactJxl && exactJxl.byteLength > 0);

    inputs.set('job-encode-carried', sampleJpeg);
    await runJob({
      id: 'job-encode-carried',
      op: 'encode',
      mime: 'image/jpeg',
      options: {
        effort: 3,
        quality: 90,
        compareCarriedJPEG: true,
        preserveMetadata: true,
        gainMap: true,
      },
    });

    inputs.set('job-decode', exactJxl);
    await runJob({
      id: 'job-decode',
      op: 'decode',
      mime: 'image/jxl',
      options: { format: 'auto' },
    });

    const { encode } = await import(pathToFileURL(join(webDir, 'jpegxl', 'max.mjs')).href);
    const hdrPixels = new Uint16Array(16 * 16 * 4).map((_, i) => (i % 4 === 3 ? 65535 : (i * 997) % 65536));
    const hdrJxl = await encode(
      { width: 16, height: 16, data: hdrPixels, colorSpace: 'rec2020', transferFunction: 'pq' },
      { fidelity: 'exact', effort: 1 },
    );
    inputs.set('job-decode-hdr', hdrJxl.bytes);
    await runJob({
      id: 'job-decode-hdr',
      op: 'decodeHDR',
      mime: 'image/jxl',
    });

    inputs.set('job-inspect', recompressedJxl);
    await runJob({
      id: 'job-inspect',
      op: 'inspect',
      mime: 'image/jxl',
    });

    const animFrames = Buffer.concat([rgba8, rgba8]);
    inputs.set('job-enc-anim', animFrames);
    await runJob({
      id: 'job-enc-anim',
      op: 'encodeAnimation',
      mime: 'application/x-rgba-animation',
      animationSpec: {
        width: w,
        height: h,
        loops: 0,
        durations: [80, 120],
        colorSpace: 'srgb',
      },
      options: { effort: 3, fidelity: 'exact' },
    });
    const animJxl = outputs.get('job-enc-anim:result');
    assert.ok(animJxl && animJxl.byteLength > 0);

    inputs.set('job-dec-anim', animJxl);
    await runJob({
      id: 'job-dec-anim',
      op: 'decodeAnimation',
      mime: 'image/jxl',
    });

    inputs.set('job-clean-dng', Buffer.from([0x49, 0x49, 42, 0, 8, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
    await runJob({ id: 'job-clean-dng', op: 'cleanDNG', options: { removeLocation: true } });

    const rawTile = Buffer.alloc(w * h * 3 * 2);
    for (let i = 0; i < w * h * 3; i++) {
      rawTile.writeUInt16LE((i * 19) & 0x0fff, i * 2);
    }
    inputs.set('job-raw-enc', rawTile);
    await runJob({
      id: 'job-raw-enc',
      op: 'encodeRawTile',
      pixelSpec: { width: w, height: h, channels: 3, bitDepth: 12, sampleFormat: 'uint' },
      options: { fidelity: 'exact', effort: 3, webgpu: false },
    });
    const rawTileJxl = outputs.get('job-raw-enc:result');
    assert.ok(rawTileJxl && rawTileJxl.byteLength > 0);

    inputs.set('job-raw-dec', rawTileJxl);
    await runJob({
      id: 'job-raw-dec',
      op: 'decodeRawTile',
      mime: 'image/jxl',
      options: { expectedWidth: w, expectedHeight: h, expectedChannels: 3, bitDepth: 12, sampleFormat: 'uint' },
    });

    inputs.set('job-ver-arch-jpg', sampleJpeg);
    inputs.set('job-ver-arch-jpg.jxl', recompressedJxl);
    await runJob({ id: 'job-ver-arch-jpg', op: 'verifyArchive' });

    inputs.set('job-ver-arch-px', rgba8);
    inputs.set('job-ver-arch-px.jxl', exactJxl);
    await runJob({ id: 'job-ver-arch-px', op: 'verifyArchive' });

    inputs.set('job-ver-conv-anim', animFrames);
    inputs.set('job-ver-conv-anim.jxl', animJxl);
    await runJob({
      id: 'job-ver-conv-anim',
      op: 'verifyConversion',
      mime: 'application/x-rgba-animation',
      animationSpec: { width: w, height: h, loops: 0, durations: [80, 120], colorSpace: 'srgb' },
      options: { fidelity: 'exact', kept: 'pixels' },
    });

    inputs.set('job-ver-conv-jpg', sampleJpeg);
    inputs.set('job-ver-conv-jpg.jxl', recompressedJxl);
    await runJob({
      id: 'job-ver-conv-jpg',
      op: 'verifyConversion',
      mime: 'image/jpeg',
      options: { fidelity: 'exact', kept: 'jpeg-bytes' },
    });

    inputs.set('job-ver-conv-lossy', rgba8);
    inputs.set('job-ver-conv-lossy.jxl', lossyJxl);
    await runJob({
      id: 'job-ver-conv-lossy',
      op: 'verifyConversion',
      mime: 'application/x-rgba',
      pixelSpec: { width: w, height: h, bitDepth: 8, colorSpace: 'srgb' },
      options: { quality: 85, kept: 'lossy' },
    });

    inputs.set('job-video-probe', Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
    await runJob({
      id: 'job-video-probe',
      op: 'probeVideo',
      mime: 'video/webm',
      fileName: 'clip.webm',
      byteCount: 4,
      includePoster: true,
    });

    inputs.set('job-video-read', Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
    await runJob({
      id: 'job-video-read',
      op: 'readVideo',
      mime: 'video/webm',
      fileName: 'clip.webm',
      byteCount: 4,
      options: { start: 0, end: 0.2, fps: 12, longSide: 480, budget: 1_000_000 },
    });

    await runJob({ id: 'job-unknown-op', op: 'noSuchOperation' }, true);

    assert.ok(swiftEnvelopes.some((m) => m.type === 'started'), 'Expected started control envelopes');
    assert.ok(swiftEnvelopes.some((m) => m.type === 'progress'), 'Expected progress control envelopes');
  } finally {
    for (const nw of activeWorkers) {
      await nw.terminate();
    }
    globalThis.Worker = savedGlobals.Worker;
    globalThis.location = savedGlobals.location;
    globalThis.webkit = savedGlobals.webkit;
    globalThis.rapierJXL = savedGlobals.rapierJXL;
    globalThis.Mediabunny = savedGlobals.Mediabunny;
    globalThis.isSecureContext = savedGlobals.isSecureContext;
    globalThis.fetch = savedGlobals.fetch;
    server.close();
    rmSync(stageDir, { recursive: true, force: true });
  }
});

// SPDX-License-Identifier: MIT
// Unit and live rapier-jxl integration tests for the > 5 MP large-photo rule, 2,048 px proportional downsizing,
// byte-for-byte identity on <= 5 MP photos and Exact conversions against base d36a007, 12 MP camera-iphone16.jpg
// Display P3 + EXIF + location rule + ISO 21496-1 jhgm HDR gain map preservation, and > 5 MP PNG alpha preservation.
import assert from 'node:assert/strict';
import * as nodeBuffer from 'node:buffer';
import { execFileSync } from 'node:child_process';
import * as nodeCrypto from 'node:crypto';
import { createHash } from 'node:crypto';
import * as nodeFs from 'node:fs';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import * as nodeOs from 'node:os';
import { tmpdir } from 'node:os';
import * as nodePath from 'node:path';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import * as nodeUrl from 'node:url';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as nodeWorker from 'node:worker_threads';
import { deflateSync } from 'node:zlib';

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
  if (!globalThis.Deno) {
    globalThis.Deno = { version: { deno: '2.0.0' } };
  }
}

import {
  LARGE_PIXELS,
  RECOMMENDED_SIDE,
  appendIsoBoxToJxl,
  executeJob,
  extractIsoBox,
  isLargePhoto,
  jpegHasSecondaryStreamAfterPrimaryEOI,
  recommendedSize,
} from './JPEGXL/EngineWeb/encoder.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const packetRoot = resolve(here, '..', '..', '..');
const iphone16Path =
  [
    process.env.JXL_FIXTURES && resolve(process.env.JXL_FIXTURES, 'camera-iphone16.jpg'),
    resolve(packetRoot, 'context', 'photos', 'camera-iphone16.jpg'),
    resolve(packetRoot, 'context', 'fixtures', 'camera-iphone16.jpg'),
  ].filter(Boolean).find((p) => existsSync(p)) || resolve(packetRoot, 'context', 'photos', 'camera-iphone16.jpg');
const kodim01Path = resolve(here, 'JPEGXL', 'DemoLibrary', 'IMG_4601.JPG');
const defaultTgzPath =
  [
    resolve(packetRoot, 'context', 'rapier-jxl', 'PACKAGE.tgz'),
    resolve(packetRoot, 'context', 'package', 'rapier-jxl-8.6.0.tgz'),
    resolve(packetRoot, 'context', 'package', 'jpegxl-8.6.0.tgz'),
    resolve(packetRoot, 'context', 'package', 'jpegxl-8.6.0-candidate.tgz'),
  ].find((p) => existsSync(p)) || resolve(packetRoot, 'context', 'package', 'jpegxl-8.6.0-candidate.tgz');

const sha256Hex = (buf) => createHash('sha256').update(buf).digest('hex');

function crc32Bytes(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, (c ^ 0xffffffff) >>> 0, false);
  return out;
}

function pngChunk(type, data) {
  const typeBytes = new TextEncoder().encode(type);
  const out = new Uint8Array(12 + data.byteLength);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.byteLength, false);
  out.set(typeBytes, 4);
  out.set(data, 8);
  const crcInput = new Uint8Array(4 + data.byteLength);
  crcInput.set(typeBytes, 0);
  crcInput.set(data, 4);
  out.set(crc32Bytes(crcInput), 8 + data.byteLength);
  return out;
}

function makeLargeRgbaPng(width, height) {
  // Straight-alpha 8-bit RGBA PNG (> 5 MP) with three distinct alpha bands:
  // top third: alpha = 0 (transparent cutout), middle third: alpha = 128 (semi-transparent), bottom third: alpha = 255.
  const rowStride = 1 + width * 4;
  const raw = new Uint8Array(rowStride * height);
  for (let y = 0; y < height; y++) {
    const rowOff = y * rowStride;
    raw[rowOff] = 0; // filter None
    const alpha = y < height / 3 ? 0 : y < (2 * height) / 3 ? 128 : 255;
    const r = (40 + ((y * 173) >>> 8)) & 0xff;
    const b = (210 - ((y * 120) / height)) & 0xff;
    for (let x = 0; x < width; x++) {
      const p = rowOff + 1 + x * 4;
      raw[p] = alpha === 0 ? 0 : r;
      raw[p + 1] = alpha === 0 ? 0 : (30 + ((x * 200) / width)) & 0xff;
      raw[p + 2] = alpha === 0 ? 0 : b;
      raw[p + 3] = alpha;
    }
  }
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, width, false);
  dv.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  const compressed = deflateSync(raw, { level: 1 });
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const c1 = pngChunk('IHDR', ihdr);
  const c2 = pngChunk('IDAT', compressed);
  const c3 = pngChunk('IEND', new Uint8Array(0));
  const out = new Uint8Array(sig.length + c1.length + c2.length + c3.length);
  let pos = 0;
  for (const part of [sig, c1, c2, c3]) {
    out.set(part, pos);
    pos += part.length;
  }
  return out;
}

async function ensureStagedJxlModules() {
  const stagedMax = join(here, 'JPEGXL', 'EngineWeb', 'jpegxl', 'max.mjs');
  if (existsSync(stagedMax)) return true;
  const tgz = process.env.JXL_PACKAGE_TGZ || (existsSync(defaultTgzPath) ? defaultTgzPath : null);
  if (!tgz) return false;
  const tmpStage = mkdtempSync(join(tmpdir(), 'jxl-test-stage-'));
  try {
    execFileSync('tar', ['-xzf', tgz, '-C', tmpStage]);
    // Stage directly into EngineWeb/jpegxl if running from checkout
    const xcconfigPath = join(here, 'build-version.xcconfig');
    const savedXcconfig = existsSync(xcconfigPath) ? readFileSync(xcconfigPath) : null;
    const stageScript = join(here, 'stage-jxl.mjs');
    execFileSync(process.execPath, [stageScript, '--package-tgz', tgz], { cwd: resolve(here, '..') });
    if (savedXcconfig) writeFileSync(xcconfigPath, savedXcconfig);
    return existsSync(stagedMax);
  } finally {
    rmSync(tmpStage, { recursive: true, force: true });
  }
}

async function withWorkerLoopbackHarness(fn) {
  const inputs = new Map();
  const outputs = new Map();
  const messages = [];

  const origFetch = globalThis.fetch;
  const origPostMessage = globalThis.postMessage;

  globalThis.fetch = async (input, init) => {
    if (typeof input === 'string' && input.startsWith('./in/')) {
      const key = input.slice(5);
      const buf = inputs.get(key);
      if (!buf) return new Response(null, { status: 404 });
      return new Response(buf, { status: 200, headers: { 'Content-Type': 'application/octet-stream' } });
    }
    if (typeof input === 'string' && input.startsWith('./out/')) {
      const rest = input.slice(6);
      const body = init?.body;
      const view = body instanceof Uint8Array
        ? body.slice()
        : new Uint8Array(await new Response(body).arrayBuffer());
      outputs.set(rest, view);
      return new Response('ok', { status: 200 });
    }
    return origFetch(input, init);
  };
  globalThis.postMessage = (msg) => messages.push(msg);

  try {
    return await fn({
      setInput: (key, bytes) => inputs.set(key, bytes),
      getOutput: (jobId, kind = 'result') => outputs.get(`${jobId}/${kind}`),
      runJob: async (job) => {
        messages.length = 0;
        await executeJob(job);
        const done = messages.find((m) => m.type === 'done' && m.id === job.id);
        const err = messages.find((m) => m.type === 'error' && m.id === job.id);
        if (err) throw Object.assign(new Error(err.message), { code: err.code });
        assert.ok(done, `Expected done message for job ${job.id}`);
        return { meta: done.meta, bytes: outputs.get(`${job.id}/result`) };
      },
    });
  } finally {
    globalThis.fetch = origFetch;
    globalThis.postMessage = origPostMessage;
  }
}

test('large-photo threshold (5,000,000 px) and 2,048 px proportional recommendation match repo/jxl/large-photo.mjs', () => {
  assert.equal(LARGE_PIXELS, 5_000_000);
  assert.equal(RECOMMENDED_SIDE, 2048);

  // At or under 5 MP -> never flagged as large
  assert.equal(isLargePhoto(2500, 2000), false); // exactly 5,000,000 px
  assert.equal(isLargePhoto(1920, 1080), false);
  assert.equal(isLargePhoto(768, 512), false);

  // Strictly above 5 MP -> flagged as large
  assert.equal(isLargePhoto(2501, 2000), true); // 5,002,000 px
  assert.equal(isLargePhoto(3024, 4032), true); // 12,192,768 px

  // Never upscales smaller or equal images
  assert.deepEqual(recommendedSize(1600, 1200), { width: 1600, height: 1200 });
  assert.deepEqual(recommendedSize(2048, 1536), { width: 2048, height: 1536 });

  // Proportional scaling in both orientations
  assert.deepEqual(recommendedSize(3024, 4032), { width: 1536, height: 2048 });
  assert.deepEqual(recommendedSize(4032, 3024), { width: 2048, height: 1536 });
  assert.deepEqual(recommendedSize(3000, 2000), { width: 2048, height: 1365 });
});

test('extractIsoBox and appendIsoBoxToJxl round-trip naked codestreams and ISO BMFF containers', () => {
  const bare = new Uint8Array([0xff, 0x0a, 0x11, 0x22, 0x33]);
  assert.equal(extractIsoBox(bare, 'jhgm'), null);

  const fakeJhgm = new Uint8Array(12);
  new DataView(fakeJhgm.buffer).setUint32(0, 12, false);
  fakeJhgm.set([0x6a, 0x68, 0x67, 0x6d, 0xaa, 0xbb, 0xcc, 0xdd], 4);

  const wrapped = appendIsoBoxToJxl(bare, fakeJhgm);
  const foundJxlc = extractIsoBox(wrapped, 'jxlc');
  const foundJhgm = extractIsoBox(wrapped, 'jhgm');
  assert.deepEqual([...foundJxlc.payload], [...bare]);
  assert.deepEqual([...foundJhgm.payload], [0xaa, 0xbb, 0xcc, 0xdd]);
});

test('<= 5 MP photo and Exact conversions produce identical bytes to base, and 12 MP camera-iphone16.jpg + >5 MP alpha PNG keep all properties at 2,048 px', async (t) => {
  const ready = await ensureStagedJxlModules();
  if (!ready) {
    t.skip('rapier-jxl modules not staged');
    return;
  }

  const maxMod = await import(pathToFileURL(join(here, 'JPEGXL', 'EngineWeb', 'jpegxl', 'max.mjs')).href);
  const jpegMod = await import(pathToFileURL(join(here, 'JPEGXL', 'EngineWeb', 'jpegxl', 'jpeg.mjs')).href);
  const decodeMod = await import(pathToFileURL(join(here, 'JPEGXL', 'EngineWeb', 'jpegxl', 'decode.mjs')).href);
  const metadataMod = await import(pathToFileURL(join(here, 'JPEGXL', 'EngineWeb', 'jpegxl', 'metadata.mjs')).href);
  maxMod.configureDecoder(decodeMod.decode, jpegMod.restore, jpegMod.recompress);

  await withWorkerLoopbackHarness(async ({ setInput, runJob }) => {
    // 1. <= 5 MP photo (kodim01.jpg, 768x512): Exact & Smaller match base codec byte-for-byte
    const kodimBytes = new Uint8Array(readFileSync(kodim01Path));
    assert.equal(jpegHasSecondaryStreamAfterPrimaryEOI(kodimBytes), false);

    const baseExactKodim = (await jpegMod.recompress(kodimBytes, { effort: 2, gainMap: true })).bytes;
    setInput('kodim-exact', kodimBytes);
    const workerExactKodim = await runJob({
      id: 'kodim-exact',
      op: 'encode',
      mime: 'image/jpeg',
      options: {
        effort: 2,
        fidelity: 'exact',
        jpegPixels: false,
        gainMap: true,
        preserveMetadata: true,
        sourceWidth: 768,
        sourceHeight: 512,
      },
    });
    assert.equal(sha256Hex(workerExactKodim.bytes), sha256Hex(baseExactKodim), '<= 5 MP Exact must match base byte-for-byte');

    const baseLossyKodim = await metadataMod.edit(
      (await maxMod.encode(new Blob([kodimBytes], { type: 'image/jpeg' }), {
        effort: 2,
        fidelity: { quality: 90 },
        jpeg: 'pixels',
      })).bytes,
      await (async () => {
        const ext = await metadataMod.sourceMetadata(new Blob([kodimBytes], { type: 'image/jpeg' }));
        const changes = {};
        if (ext?.exif) changes.exif = new Uint8Array(ext.exif);
        if (ext?.xmp) changes.xmp = ext.xmp;
        return changes;
      })()
    ).catch(async () => (await maxMod.encode(new Blob([kodimBytes], { type: 'image/jpeg' }), {
      effort: 2,
      fidelity: { quality: 90 },
      jpeg: 'pixels',
    })).bytes);

    setInput('kodim-smaller', kodimBytes);
    const workerSmallerKodim = await runJob({
      id: 'kodim-smaller',
      op: 'encode',
      mime: 'image/jpeg',
      options: {
        effort: 2,
        quality: 90,
        jpegPixels: true,
        compareCarriedJPEG: true,
        gainMap: true,
        preserveMetadata: true,
        sourceWidth: 768,
        sourceHeight: 512,
      },
    });
    assert.equal(sha256Hex(workerSmallerKodim.bytes), sha256Hex(baseLossyKodim), '<= 5 MP Smaller must match base byte-for-byte');

    // 2. 12 MP photo (context/photos/camera-iphone16.jpg)
    if (existsSync(iphone16Path)) {
      const iphoneBytes = new Uint8Array(readFileSync(iphone16Path));
      assert.equal(jpegHasSecondaryStreamAfterPrimaryEOI(iphoneBytes), true);

      // 2a. Exact conversion makes identical bytes to base jpegMod.recompress and restores exact JPEG
      const baseIphoneExact = (await jpegMod.recompress(iphoneBytes, { effort: 2, gainMap: true })).bytes;
      setInput('iphone-exact', iphoneBytes);
      const workerIphoneExact = await runJob({
        id: 'iphone-exact',
        op: 'encode',
        mime: 'image/jpeg',
        options: {
          effort: 2,
          fidelity: 'exact',
          jpegPixels: false,
          gainMap: true,
          preserveMetadata: true,
          sourceWidth: 3024,
          sourceHeight: 4032,
        },
      });
      assert.equal(
        sha256Hex(workerIphoneExact.bytes),
        sha256Hex(baseIphoneExact),
        '12 MP Exact conversion must match base byte-for-byte'
      );

      // 2b. Smaller conversion with switch On (longerSide: 2048): 1,536 x 2,048 with Display P3, EXIF, GPS, and jhgm HDR gain map
      setInput('iphone-2048', iphoneBytes);
      const downsized = await runJob({
        id: 'iphone-2048',
        op: 'encode',
        mime: 'image/jpeg',
        options: {
          effort: 2,
          quality: 90,
          longerSide: 2048,
          jpegPixels: true,
          compareCarriedJPEG: true,
          gainMap: true,
          preserveMetadata: true,
          sourceWidth: 3024,
          sourceHeight: 4032,
        },
      });
      assert.equal(downsized.meta.width, 1536);
      assert.equal(downsized.meta.height, 2048);

      setInput('iphone-2048-inspect', downsized.bytes);
      const inspected = await runJob({ id: 'iphone-2048-inspect', op: 'inspect', mime: 'image/jxl' });
      assert.equal(inspected.meta.width, 1536);
      assert.equal(inspected.meta.height, 2048);
      assert.equal(inspected.meta.hasExif, true, 'EXIF date/camera metadata must be preserved');
      assert.equal(inspected.meta.hasGainMap, true, 'ISO 21496-1 jhgm HDR gain map box must be preserved');

      const decoded2048 = await decodeMod.decode(downsized.bytes, { format: 'uint8', colorSpace: 'original' });
      assert.equal(decoded2048.width, 1536);
      assert.equal(decoded2048.height, 2048);
      assert.equal(decoded2048.colorSpace, 'display-p3', 'Display P3 color profile must be preserved');

      const jhgmBox = extractIsoBox(downsized.bytes, 'jhgm');
      assert.ok(jhgmBox && jhgmBox.payload.byteLength > 70);
      const metaSize = (jhgmBox.payload[1] << 8) | jhgmBox.payload[2];
      const gmCodestreamOffset = 3 + metaSize + 1 + jhgmBox.payload[3 + metaSize] + 4;
      const gmHeader = metadataMod.header(jhgmBox.payload.subarray(gmCodestreamOffset));
      assert.equal(Math.max(gmHeader.width, gmHeader.height), 1024, 'Gain map scales proportionally with primary image');

      // 2c. Location rule preserved on downsized 12 MP photo when removeLocation is true
      setInput('iphone-2048-noloc', iphoneBytes);
      const downsizedNoLoc = await runJob({
        id: 'iphone-2048-noloc',
        op: 'encode',
        mime: 'image/jpeg',
        options: {
          effort: 2,
          quality: 90,
          longerSide: 2048,
          removeLocation: true,
          jpegPixels: true,
          compareCarriedJPEG: true,
          gainMap: true,
          preserveMetadata: true,
          sourceWidth: 3024,
          sourceHeight: 4032,
        },
      });
      assert.equal(downsizedNoLoc.meta.locationRemoved, true, 'GPS coordinates must be removed when removeLocation is true');
      assert.ok(extractIsoBox(downsizedNoLoc.bytes, 'Exif'), 'Camera/date EXIF box remains present after GPS removal');
    }

    // 3. Generated > 5 MP (3,000 x 2,000 = 6 MP) straight-alpha RGBA PNG downsized to 2,048 x 1,365 preserves alpha
    const alphaPng = makeLargeRgbaPng(3000, 2000);
    setInput('alpha-png-2048', alphaPng);
    const encodedAlpha = await runJob({
      id: 'alpha-png-2048',
      op: 'encode',
      mime: 'image/png',
      options: {
        effort: 2,
        quality: 90,
        longerSide: 2048,
        preserveMetadata: true,
        sourceWidth: 3000,
        sourceHeight: 2000,
      },
    });
    assert.equal(encodedAlpha.meta.width, 2048);
    assert.equal(encodedAlpha.meta.height, 1365);

    setInput('alpha-png-inspect', encodedAlpha.bytes);
    const alphaInspect = await runJob({ id: 'alpha-png-inspect', op: 'inspect', mime: 'image/jxl' });
    assert.equal(alphaInspect.meta.hasAlpha, true, 'Downsized > 5 MP PNG must preserve alpha channel');

    const decodedAlpha = await decodeMod.decode(encodedAlpha.bytes, { format: 'uint8' });
    assert.equal(decodedAlpha.width, 2048);
    assert.equal(decodedAlpha.height, 1365);
    const topAlpha = decodedAlpha.data[(100 * 2048 + 1024) * 4 + 3];
    const midAlpha = decodedAlpha.data[(680 * 2048 + 1024) * 4 + 3];
    const botAlpha = decodedAlpha.data[(1250 * 2048 + 1024) * 4 + 3];
    assert.equal(topAlpha, 0, 'Transparent band stays alpha 0');
    assert.ok(midAlpha >= 120 && midAlpha <= 136, `Semi-transparent band preserves straight alpha (~128, got ${midAlpha})`);
    assert.equal(botAlpha, 255, 'Opaque band stays alpha 255');
  });
});

test('effort 10 Exact JPEG conversion uses max.mjs lossless JPEG carry and restores exact bytes', async (t) => {
  const ready = await ensureStagedJxlModules();
  if (!ready) {
    t.skip('rapier-jxl modules not staged');
    return;
  }
  const jpegMod = await import(pathToFileURL(join(here, 'JPEGXL', 'EngineWeb', 'jpegxl', 'jpeg.mjs')).href);
  // Minimal valid 8x8 grayscale baseline JPEG (1x1 MCU) so effort-10 search completes in milliseconds
  const tinyJpeg = Uint8Array.from([
    0xff, 0xd8, 0xff, 0xdb, 0x00, 0x43, 0x00,
    16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55,
    14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62,
    18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92,
    49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99,
    0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x08, 0x00, 0x08, 0x01, 0x01, 0x11, 0x00,
    0xff, 0xc4, 0x00, 0x14, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    0xff, 0xc4, 0x00, 0x14, 0x10, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x3f, 0xff, 0xd9,
  ]);
  await withWorkerLoopbackHarness(async ({ setInput, runJob }) => {
    setInput('tiny-e10', tinyJpeg);
    const out = await runJob({
      id: 'tiny-e10',
      op: 'encode',
      mime: 'image/jpeg',
      options: {
        effort: 10,
        fidelity: 'exact',
        jpegPixels: false,
        gainMap: true,
        preserveMetadata: true,
        sourceWidth: 8,
        sourceHeight: 8,
        webgpu: false,
      },
    });
    assert.equal(out.meta.kept, 'jpeg-bytes');
    const restored = await jpegMod.restore(out.bytes);
    assert.equal(sha256Hex(restored.bytes), sha256Hex(tinyJpeg));

    setInput('tiny-e10-nogm', tinyJpeg);
    const outNoGm = await runJob({
      id: 'tiny-e10-nogm',
      op: 'encode',
      mime: 'image/jpeg',
      options: {
        effort: 10,
        fidelity: 'exact',
        jpegPixels: false,
        gainMap: false,
        preserveMetadata: false,
        sourceWidth: 8,
        sourceHeight: 8,
        webgpu: false,
      },
    });
    assert.equal(outNoGm.meta.kept, 'jpeg-bytes');
  });

  const maxMod = await import(pathToFileURL(join(here, 'JPEGXL', 'EngineWeb', 'jpegxl', 'max.mjs')).href);
  const kodimBytes = new Uint8Array(readFileSync(kodim01Path));
  const lossyRec = await maxMod.encode(new Blob([kodimBytes], { type: 'image/jpeg' }), {
    effort: 1,
    fidelity: { quality: 90 },
    jpeg: 'pixels',
    webgpu: false,
  });
  assert.equal(lossyRec.measurements?.[0]?.metric, 'unified-look');
  assert.match(String(lossyRec.measurements?.[0]?.scale || ''), /^fitted:/);
});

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
  replaceIsoBoxInJxl,
  stripJpegLocationInPlace,
} from './JPEGXL/EngineWeb/encoder.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const packetRoot = resolve(here, '..', '..', '..');
const iphone16Path = resolve(packetRoot, 'context', 'photos', 'camera-iphone16.jpg');
const kodim01Path = resolve(here, 'JPEGXL', 'DemoLibrary', 'IMG_4601.JPG');
const defaultTgzPath = existsSync(resolve(packetRoot, 'context', 'package', 'jpegxl-8.5.0.tgz'))
  ? resolve(packetRoot, 'context', 'package', 'jpegxl-8.5.0.tgz')
  : resolve(packetRoot, 'context', 'jpegxl-8.5.0.tgz');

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
  const rawTgz = process.env.JXL_PACKAGE_TGZ || (existsSync(defaultTgzPath) ? defaultTgzPath : null);
  if (!rawTgz || !existsSync(resolve(rawTgz))) return false;
  const tgz = resolve(rawTgz);
  const tmpStage = mkdtempSync(join(tmpdir(), 'jxl-test-stage-'));
  try {
    execFileSync('tar', ['-xzf', tgz, '-C', tmpStage]);
    // Stage directly into EngineWeb/jpegxl if running from checkout
    const xcconfigPath = join(here, 'build-version.xcconfig');
    const savedXcconfig = existsSync(xcconfigPath) ? readFileSync(xcconfigPath) : null;
    const stageScript = join(here, 'stage-jxl.mjs');
    execFileSync(process.execPath, [stageScript, '--package-tgz', tgz], { cwd: resolve(here, '..'), env: { ...process.env, JXL_PACKAGE_TGZ: tgz } });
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

const TINY_PRIMARY_JPEG = Uint8Array.from(
  Buffer.from(
    '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAQDAwQDAwQEBAQFBQQFBwsHBwYGBw4KCggLEA4RERAOEA8SFBoWEhMYEw8QFh8XGBsbHR0dERYgIh8cIhocHRz/2wBDAQUFBQcGBw0HBw0cEhASHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBz/wAARCAAQABgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD5y0vwb9393+ldppfg37v7v9K9P0vwb9393+ldppfg37v7v9K46FU4MhzvbU8w0vwb9393+lFfQel+Dfu/u/0or1oVdD9awOd/ulqf/9k=',
    'base64'
  )
);

const TINY_GAINMAP_JPEG = Uint8Array.from(
  Buffer.from(
    '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAUEBAQEAwUEBAQGBQUGCA0ICAcHCBALDAkNExAUExIQEhIUFx0ZFBYcFhISGiMaHB4fISEhFBkkJyQgJh0gISD/wAALCAAIAAwBAREA/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/9oACAEBAAA/AOa+GXgT/UfufTtXuOoeNvhX4DuE8PeKfE8VlqkcayyW8drPcGMMMqGMSMFJGDtJBwVOMEE//9k=',
    'base64'
  )
);

function concatUint8(...parts) {
  const out = new Uint8Array(parts.reduce((sum, p) => sum + p.byteLength, 0));
  let pos = 0;
  for (const part of parts) {
    out.set(part, pos);
    pos += part.byteLength;
  }
  return out;
}

function makeJpegAppSegment(marker, prefixAscii, payload) {
  const pre = new TextEncoder().encode(prefixAscii);
  const segLen = 2 + pre.byteLength + payload.byteLength;
  return Uint8Array.from([0xff, marker, (segLen >>> 8) & 0xff, segLen & 0xff, ...pre, ...payload]);
}

function makeExifTiffOrientationAndGps(orientation = 6) {
  const buf = new Uint8Array(96);
  const dv = new DataView(buf.buffer);
  buf[0] = 0x49;
  buf[1] = 0x49;
  dv.setUint16(2, 42, true);
  dv.setUint32(4, 8, true);
  dv.setUint16(8, 2, true);
  dv.setUint16(10, 0x0112, true);
  dv.setUint16(12, 3, true);
  dv.setUint32(14, 1, true);
  dv.setUint16(18, orientation, true);
  dv.setUint16(22, 0x8825, true);
  dv.setUint16(24, 4, true);
  dv.setUint32(26, 1, true);
  dv.setUint32(30, 40, true);
  dv.setUint16(40, 2, true);
  dv.setUint16(42, 0x0000, true);
  dv.setUint16(44, 1, true);
  dv.setUint32(46, 4, true);
  buf.set([2, 3, 0, 0], 50);
  dv.setUint16(54, 0x0002, true);
  dv.setUint16(56, 5, true);
  dv.setUint32(58, 3, true);
  dv.setUint32(62, 70, true);
  for (let i = 70; i < 94; i++) buf[i] = 0x2a;
  return buf;
}

function makeMpfApp2(tiffOffsetInPrimary, primarySize, secondarySize) {
  const buf = new Uint8Array(82);
  const dv = new DataView(buf.buffer);
  buf[0] = 0x4d;
  buf[1] = 0x4d;
  dv.setUint16(2, 42, false);
  dv.setUint32(4, 8, false);
  dv.setUint16(8, 3, false);
  dv.setUint16(10, 0xb000, false);
  dv.setUint16(12, 7, false);
  dv.setUint32(14, 4, false);
  buf.set([0x30, 0x31, 0x30, 0x30], 18);
  dv.setUint16(22, 0xb001, false);
  dv.setUint16(24, 4, false);
  dv.setUint32(26, 1, false);
  dv.setUint32(30, 2, false);
  dv.setUint16(34, 0xb002, false);
  dv.setUint16(36, 7, false);
  dv.setUint32(38, 32, false);
  dv.setUint32(42, 50, false);
  dv.setUint32(50, 0x030000, false);
  dv.setUint32(54, primarySize, false);
  dv.setUint32(70, secondarySize, false);
  dv.setUint32(74, primarySize - tiffOffsetInPrimary, false);
  return makeJpegAppSegment(0xe2, 'MPF\0', buf);
}

function makeUltraHdrGainMapJpeg() {
  const secXmp = new TextEncoder().encode(
    '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">' +
      '<rdf:Description xmlns:hdrgm="http://ns.adobe.com/hdr-gain-map/1.0/" hdrgm:Version="1.0" hdrgm:GainMapMin="0" hdrgm:GainMapMax="2.3" hdrgm:Gamma="1" hdrgm:HDRCapacityMin="0" hdrgm:HDRCapacityMax="2.3"/>' +
      '</rdf:RDF></x:xmpmeta>'
  );
  const secondary = concatUint8(
    TINY_GAINMAP_JPEG.subarray(0, 2),
    makeJpegAppSegment(0xe1, 'http://ns.adobe.com/xap/1.0/\0', secXmp),
    TINY_GAINMAP_JPEG.subarray(2)
  );
  const exifSeg = makeJpegAppSegment(0xe1, 'Exif\0\0', makeExifTiffOrientationAndGps(6));
  const priXmp = makeJpegAppSegment(
    0xe1,
    'http://ns.adobe.com/xap/1.0/\0',
    new TextEncoder().encode(
      '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">' +
        '<rdf:Description xmlns:hdrgm="http://ns.adobe.com/hdr-gain-map/1.0/" xmlns:Container="http://ns.google.com/photos/1.0/container/" xmlns:Item="http://ns.google.com/photos/1.0/container/item/" hdrgm:Version="1.0">' +
        '<Container:Directory><rdf:Seq>' +
        '<rdf:li rdf:parseType="Resource"><Container:Item Item:Semantic="Primary" Item:Mime="image/jpeg"/></rdf:li>' +
        `<rdf:li rdf:parseType="Resource"><Container:Item Item:Semantic="GainMap" Item:Mime="image/jpeg" Item:Length="${secondary.byteLength}"/></rdf:li>` +
        '</rdf:Seq></Container:Directory></rdf:Description></rdf:RDF></x:xmpmeta>'
    )
  );
  const dummyMpf = makeMpfApp2(0, 100, secondary.byteLength);
  const tiffOffset = 2 + exifSeg.byteLength + priXmp.byteLength + 8;
  const primarySize = TINY_PRIMARY_JPEG.byteLength + exifSeg.byteLength + priXmp.byteLength + dummyMpf.byteLength;
  const mpfSeg = makeMpfApp2(tiffOffset, primarySize, secondary.byteLength);
  const primary = concatUint8(TINY_PRIMARY_JPEG.subarray(0, 2), exifSeg, priXmp, mpfSeg, TINY_PRIMARY_JPEG.subarray(2));
  return concatUint8(primary, secondary);
}

test('effort 10 Exact JPEG conversion keeps the JPEG bytes', async (t) => {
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
    // 1. Ordinary JPEG (kodim01, 768x512) at effort 10 Exact keeps 'jpeg-bytes', matches max.encode byte-for-byte, and restores whole
    const kodimBytes = new Uint8Array(readFileSync(kodim01Path));
    const expectedKodim10 = await maxMod.encode(new Blob([kodimBytes], { type: 'image/jpeg' }), {
      effort: 10,
      fidelity: 'exact',
    });
    assert.equal(expectedKodim10.kept, 'jpeg-bytes');

    setInput('kodim-e10-exact', kodimBytes);
    const workerKodim10 = await runJob({
      id: 'kodim-e10-exact',
      op: 'encode',
      mime: 'image/jpeg',
      options: {
        effort: 10,
        fidelity: 'exact',
        jpegPixels: false,
        gainMap: true,
        preserveMetadata: true,
        sourceWidth: 768,
        sourceHeight: 512,
      },
    });
    assert.equal(workerKodim10.meta.kept, 'jpeg-bytes', 'effort 10 Exact JPEG conversion must keep jpeg-bytes, not pixels');
    assert.equal(
      sha256Hex(workerKodim10.bytes),
      sha256Hex(expectedKodim10.bytes),
      'effort 10 Exact ordinary JPEG must match max.encode byte-for-byte'
    );
    const restoredKodim10 = await jpegMod.restore(workerKodim10.bytes);
    assert.equal(sha256Hex(restoredKodim10.bytes), sha256Hex(kodimBytes), 'restored JPEG must match original byte-for-byte');

    // 2. Ultra HDR JPEG (EXIF Orientation 6 + GPS + ISO 21496-1 / hdrgm gain map) at effort 10 Exact carries JPEG + jhgm gain map
    const uhdrBytes = makeUltraHdrGainMapJpeg();
    assert.equal(jpegHasSecondaryStreamAfterPrimaryEOI(uhdrBytes), true);

    const directMaxUhdr10 = await maxMod.encode(new Blob([uhdrBytes], { type: 'image/jpeg' }), {
      effort: 10,
      fidelity: 'exact',
    });
    const directMaxJxlc = extractIsoBox(directMaxUhdr10.bytes, 'jxlc');
    assert.ok(directMaxJxlc, 'max.encode effort 10 output must hold a jxlc codestream box');

    setInput('uhdr-e10-exact', uhdrBytes);
    const workerUhdr10 = await runJob({
      id: 'uhdr-e10-exact',
      op: 'encode',
      mime: 'image/jpeg',
      options: {
        effort: 10,
        fidelity: 'exact',
        jpegPixels: false,
        gainMap: true,
        preserveMetadata: true,
        sourceWidth: 16,
        sourceHeight: 24,
      },
    });
    assert.equal(workerUhdr10.meta.kept, 'jpeg-bytes', 'effort 10 Exact Ultra HDR JPEG must keep jpeg-bytes');
    const jhgmBox = extractIsoBox(workerUhdr10.bytes, 'jhgm');
    assert.ok(jhgmBox && jhgmBox.payload.byteLength > 20, 'effort 10 Exact Ultra HDR JPEG must carry the jhgm gain-map box');
    const workerJxlc = extractIsoBox(workerUhdr10.bytes, 'jxlc');
    assert.ok(workerJxlc);
    assert.equal(
      sha256Hex(workerJxlc.box),
      sha256Hex(directMaxJxlc.box),
      'effort 10 Exact Ultra HDR primary jxlc must match max.encode effort 10 codestream byte-for-byte'
    );

    const metaSize = (jhgmBox.payload[1] << 8) | jhgmBox.payload[2];
    const gmCodestreamOffset = 3 + metaSize + 1 + jhgmBox.payload[3 + metaSize] + 4;
    const gmHeader = metadataMod.header(jhgmBox.payload.subarray(gmCodestreamOffset));
    assert.equal(gmHeader.orientation, 6, 'jhgm gain-map codestream must inherit primary EXIF orientation');

    setInput('uhdr-e10-inspect', workerUhdr10.bytes);
    const uhdrInspect = await runJob({ id: 'uhdr-e10-inspect', op: 'inspect', mime: 'image/jxl' });
    assert.equal(uhdrInspect.meta.hasJPEGReconstruction, true);
    assert.equal(uhdrInspect.meta.hasGainMap, true);

    const restoredUhdr10 = await jpegMod.restore(workerUhdr10.bytes);
    assert.equal(sha256Hex(restoredUhdr10.bytes), sha256Hex(uhdrBytes), 'effort 10 Ultra HDR JXL must restore exact original JPEG bytes');

    // Location stripping in place at effort 10 keeps 'jpeg-bytes' and jhgm while restoring stripped JPEG byte-for-byte
    setInput('uhdr-e10-noloc', uhdrBytes);
    const workerUhdrNoLoc10 = await runJob({
      id: 'uhdr-e10-noloc',
      op: 'encode',
      mime: 'image/jpeg',
      options: {
        effort: 10,
        fidelity: 'exact',
        jpegPixels: false,
        gainMap: true,
        removeLocation: true,
        preserveMetadata: true,
        sourceWidth: 16,
        sourceHeight: 24,
      },
    });
    assert.equal(workerUhdrNoLoc10.meta.kept, 'jpeg-bytes');
    assert.equal(workerUhdrNoLoc10.meta.locationRemoved, true);
    assert.ok(extractIsoBox(workerUhdrNoLoc10.bytes, 'jhgm'), 'jhgm preserved with removeLocation at effort 10');
    const restoredNoLoc10 = await jpegMod.restore(workerUhdrNoLoc10.bytes);
    assert.equal(
      sha256Hex(restoredNoLoc10.bytes),
      sha256Hex(stripJpegLocationInPlace(uhdrBytes).bytes),
      'restored location-stripped JPEG matches stripped source byte-for-byte'
    );

    // gainMap: false at effort 10 keeps gain map inline in jbrd without jhgm and restores exact original JPEG
    setInput('uhdr-e10-nogm', uhdrBytes);
    const workerUhdrNoGm10 = await runJob({
      id: 'uhdr-e10-nogm',
      op: 'encode',
      mime: 'image/jpeg',
      options: {
        effort: 10,
        fidelity: 'exact',
        jpegPixels: false,
        gainMap: false,
        preserveMetadata: true,
        sourceWidth: 16,
        sourceHeight: 24,
      },
    });
    assert.equal(workerUhdrNoGm10.meta.kept, 'jpeg-bytes');
    assert.equal(extractIsoBox(workerUhdrNoGm10.bytes, 'jhgm'), null, 'gainMap: false must not emit a jhgm box');
    const restoredNoGm10 = await jpegMod.restore(workerUhdrNoGm10.bytes);
    assert.equal(sha256Hex(restoredNoGm10.bytes), sha256Hex(uhdrBytes));

    // replaceIsoBoxInJxl helper round-trips box replacement cleanly
    const swappedCheck = replaceIsoBoxInJxl(workerUhdr10.bytes, 'jxlc', workerJxlc.box);
    assert.equal(sha256Hex(swappedCheck), sha256Hex(workerUhdr10.bytes));

    // 3. JXL_OPTIONS refusals surface instead of silently falling back to 'pixels'
    for (const badOptions of [
      { effort: 10, fidelity: 'exact', maxPixels: -1 },
      { effort: 10, fidelity: 'exact', webgpu: 'invalid' },
      { effort: 10, fidelity: 'exact', gainMap: 'yes' },
      { effort: 10, fidelity: 'exact', unknownOption: true },
    ]) {
      setInput('kodim-bad-opts', kodimBytes);
      await assert.rejects(
        runJob({
          id: 'kodim-bad-opts',
          op: 'encode',
          mime: 'image/jpeg',
          options: badOptions,
        }),
        (err) => err?.code === 'JXL_OPTIONS',
        `Expected JXL_OPTIONS refusal to surface for ${JSON.stringify(badOptions)}`
      );
    }
  });

  // 4. Isolated worker check: a JXL_OPTIONS refusal from max.encode during JPEG carry surfaces directly and never falls back to pixels
  const scratch = mkdtempSync(join(tmpdir(), 'jxl-carry-refusal-'));
  try {
    const webDir = join(scratch, 'EngineWeb');
    const jxlDir = join(webDir, 'jpegxl');
    nodeFs.mkdirSync(jxlDir, { recursive: true });
    writeFileSync(join(webDir, 'encoder.mjs'), readFileSync(join(here, 'JPEGXL', 'EngineWeb', 'encoder.mjs')));
    writeFileSync(
      join(jxlDir, 'max.mjs'),
      `export let calls = 0;
export function configureDecoder() {}
export async function supported() { return true; }
export async function encode(input, opts) {
  calls++;
  if (!opts.jpeg) throw Object.assign(new Error('unknown option: gainMap'), { code: 'JXL_OPTIONS' });
  return { bytes: Uint8Array.of(0xff, 0x0a, 0x00), width: 16, height: 16, kept: 'pixels', meetsTarget: true };
}
`
    );
    writeFileSync(join(jxlDir, 'jpeg.mjs'), `export async function restore() {} export async function recompress() {}
`);
    writeFileSync(join(jxlDir, 'decode.mjs'), `export async function decode() {}
`);
    writeFileSync(join(jxlDir, 'verify.mjs'), `export function configureDecoder() {}
`);
    writeFileSync(join(jxlDir, 'metadata.mjs'), `export function header() { return {}; }
`);
    writeFileSync(join(jxlDir, 'hdr.mjs'), `export function read() {}
`);
    writeFileSync(join(jxlDir, 'animation.mjs'), `export async function encode() {}
`);

    const origFetch = globalThis.fetch;
    const origPost = globalThis.postMessage;
    const origOnMsg = globalThis.onmessage;
    const msgs = [];
    globalThis.fetch = async (u) => {
      if (String(u).startsWith('./in/')) {
        return new Response(TINY_PRIMARY_JPEG, { status: 200 });
      }
      return new Response('ok', { status: 200 });
    };
    globalThis.postMessage = (m) => msgs.push(m);
    try {
      const isolatedWorker = await import(`${pathToFileURL(join(webDir, 'encoder.mjs')).href}?isolated=${Date.now()}`);
      const stubMax = await import(pathToFileURL(join(jxlDir, 'max.mjs')).href);
      msgs.length = 0;
      await isolatedWorker.executeJob({
        id: 'refusal-check',
        op: 'encode',
        mime: 'image/jpeg',
        options: { effort: 10, fidelity: 'exact', jpegPixels: false, gainMap: true },
      });
      const errMsg = msgs.find((m) => m.type === 'error' && m.id === 'refusal-check');
      assert.ok(errMsg, 'JXL_OPTIONS refusal from carry must emit an error message');
      assert.equal(errMsg.code, 'JXL_OPTIONS');
      assert.equal(stubMax.calls, 1, 'Worker must stop on JXL_OPTIONS without retrying asjpeg: pixels');
    } finally {
      globalThis.fetch = origFetch;
      globalThis.postMessage = origPost;
      globalThis.onmessage = origOnMsg;
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {
  buildVerificationRecord,
  executeJob,
  verifyLook,
} from './JPEGXL/EngineWeb/encoder.mjs';

function withMockWorkerEnv(inputs, fn) {
  const messages = [];
  const outputs = new Map();
  const prevPostMessage = globalThis.postMessage;
  const prevFetch = globalThis.fetch;

  globalThis.postMessage = (msg) => {
    messages.push(msg);
  };
  globalThis.fetch = async (url, init = {}) => {
    const str = String(url);
    if (str.startsWith('./in/')) {
      const key = str.slice('./in/'.length);
      const buf = inputs.get(key);
      if (!buf) {
        return new Response(null, { status: 404 });
      }
      return new Response(buf, { status: 200 });
    }
    if (str.startsWith('./out/')) {
      const rest = str.slice('./out/'.length);
      outputs.set(rest, new Uint8Array(await new Response(init.body).arrayBuffer()));
      return new Response(null, { status: 200 });
    }
    return new Response(null, { status: 404 });
  };

  return Promise.resolve()
    .then(() => fn({ messages, outputs }))
    .finally(() => {
      globalThis.postMessage = prevPostMessage;
      globalThis.fetch = prevFetch;
    });
}

function fixture(name) {
  const file = new URL(`./JPEGXLTests/Fixtures/${name}`, import.meta.url);
  if (!fs.existsSync(file)) throw new Error(`${name} is not staged. Run node repo/ios-jpegxl/check.mjs, or node repo/ios-jpegxl/stage-jxl.mjs first.`);
  return fs.readFileSync(file);
}

test('buildVerificationRecord marks resize transform only when dimensions changed', () => {
  const jxl = new Uint8Array([0xff, 0x0a]);
  const same = buildVerificationRecord({
    jxlBytes: jxl,
    width: 768,
    height: 512,
    srcWidth: 768,
    srcHeight: 512,
    fidelity: 'exact',
  });
  assert.equal(same.kept, 'pixels');
  assert.equal(same.transform, undefined);

  const resized = buildVerificationRecord({
    jxlBytes: jxl,
    width: 640,
    height: 427,
    srcWidth: 768,
    srcHeight: 512,
    fidelity: { quality: 90 },
  });
  assert.equal(resized.kept, 'lossy');
  assert.deepEqual(resized.transform, { width: 640, height: 427 });
});

test('verifyConversion confirms carried JPEG decodes and restores identical bytes, and rejects altered original', async () => {
  const jpgBytes = new Uint8Array(fixture('phone01-pixel9.jpg'));
  const jxlBytes = new Uint8Array(fixture('phone01-pixel9.recompress_e3.node.jxl'));

  await withMockWorkerEnv(
    new Map([
      ['job-jpg', jpgBytes],
      ['job-jpg.jxl', jxlBytes],
    ]),
    async ({ messages }) => {
      await executeJob({
        id: 'job-jpg',
        op: 'verifyConversion',
        mime: 'image/jpeg',
        options: { fidelity: 'exact', kept: 'jpeg-bytes' },
      });
      const done = messages.find((m) => m.type === 'done' && m.id === 'job-jpg');
      assert.ok(done, 'expected done message');
      assert.equal(done.meta.verified, true);
      assert.equal(done.meta.kind, 'jpeg-restore');
      assert.equal(done.meta.restoredBytes, jpgBytes.byteLength);
    }
  );

  const tamperedJpg = jpgBytes.slice();
  tamperedJpg[tamperedJpg.byteLength - 10] ^= 0xff;
  await withMockWorkerEnv(
    new Map([
      ['job-bad-jpg', tamperedJpg],
      ['job-bad-jpg.jxl', jxlBytes],
    ]),
    async ({ messages }) => {
      await executeJob({
        id: 'job-bad-jpg',
        op: 'verifyConversion',
        mime: 'image/jpeg',
        options: { fidelity: 'exact', kept: 'jpeg-bytes' },
      });
      const err = messages.find((m) => m.type === 'error' && m.id === 'job-bad-jpg');
      assert.ok(err, 'expected verification failure when restored bytes do not match original');
      assert.match(err.code, /^JXL_/);
    }
  );
});

test('verifyConversion confirms lossless PNG pixels and enforces lossy look target floor', async () => {
  const pngBytes = new Uint8Array(fixture('kodim03.png'));
  const exactJxl = new Uint8Array(fixture('kodim03.exact_e3.node.jxl'));
  const q80Jxl = new Uint8Array(fixture('kodim03.lossy_q80_e3.node.jxl'));
  const q90Jxl = new Uint8Array(fixture('kodim03.default_q90_e7.node.jxl'));

  await withMockWorkerEnv(
    new Map([
      ['job-png-exact', pngBytes],
      ['job-png-exact.jxl', exactJxl],
    ]),
    async ({ messages }) => {
      await executeJob({
        id: 'job-png-exact',
        op: 'verifyConversion',
        mime: 'image/png',
        options: { fidelity: 'exact', kept: 'pixels', sourceWidth: 768, sourceHeight: 512 },
      });
      const done = messages.find((m) => m.type === 'done' && m.id === 'job-png-exact');
      assert.ok(done);
      assert.equal(done.meta.verified, true);
      assert.equal(done.meta.kind, 'pixels');
    }
  );

  for (const [id, jxl, quality, effort] of [['job-png-q80', q80Jxl, 80, 3], ['job-png-q90', q90Jxl, 90, 7]]) {
    await withMockWorkerEnv(new Map([[id, pngBytes], [`${id}.jxl`, jxl]]), async ({ messages }) => {
      await executeJob({
        id,
        op: 'verifyConversion',
        mime: 'image/png',
        options: { quality, effort, kept: 'lossy', sourceWidth: 768, sourceHeight: 512 },
      });
      const done = messages.find((m) => m.type === 'done' && m.id === id);
      assert.ok(done);
      assert.equal(done.meta.verified, true);
      assert.equal(done.meta.kind, 'score');
      console.log(`${id}: score ${done.meta.score} floor ${done.meta.floor}`);
      assert.ok(done.meta.score > 70 && Number.isFinite(done.meta.floor));
      if (effort > 4) assert.ok(done.meta.floor > 70 && done.meta.score >= done.meta.floor);
    });
  }

  let measured = null;
  await withMockWorkerEnv(new Map([['job-png-q95', pngBytes]]), async ({ messages }) => {
    await executeJob({ id: 'job-png-q95', op: 'encode', mime: 'image/png', options: { quality: 95, effort: 7, webgpu: false } });
    measured = messages.find((m) => m.type === 'done')?.meta.measured;
    assert.ok(measured, JSON.stringify(messages));
  });
  await withMockWorkerEnv(
    new Map([
      ['job-png-miss', pngBytes],
      ['job-png-miss.jxl', q80Jxl],
    ]),
    async ({ messages }) => {
      await executeJob({
        id: 'job-png-miss',
        op: 'verifyConversion',
        mime: 'image/png',
        options: {
          quality: 95,
          effort: 7,
          kept: 'lossy',
          sourceWidth: 768,
          sourceHeight: 512,
          measured,
        },
      });
      const err = messages.find((m) => m.type === 'error' && m.id === 'job-png-miss');
      assert.ok(err, 'expected JXL_TARGET when lossy output misses quality 95 look target');
      assert.equal(err.code, 'JXL_TARGET');
    }
  );
});

test('encodeAnimation and verifyConversion preserve all frames and verify animation output', async () => {
  const width = 32;
  const height = 24;
  const frameLen = width * height * 4;
  const packed = new Uint8Array(frameLen * 2);
  packed.fill(210, 0, frameLen);
  packed.fill(75, frameLen, frameLen * 2);

  let animJxl = null;
  await withMockWorkerEnv(
    new Map([['job-anim-enc', packed]]),
    async ({ messages, outputs }) => {
      await executeJob({
        id: 'job-anim-enc',
        op: 'encodeAnimation',
        mime: 'application/x-rgba-animation',
        animationSpec: { width, height, loops: 0, durations: [120, 120], colorSpace: 'srgb' },
        options: { fidelity: 'exact', effort: 3, webgpu: false },
      });
      const done = messages.find((m) => m.type === 'done' && m.id === 'job-anim-enc');
      assert.ok(done);
      assert.equal(done.meta.frameCount, 2);
      assert.equal(done.meta.meetsTarget, true);
      animJxl = outputs.get('job-anim-enc/result');
      assert.ok(animJxl && animJxl.byteLength > 10);
    }
  );

  await withMockWorkerEnv(
    new Map([
      ['job-anim-ver', packed],
      ['job-anim-ver.jxl', animJxl],
    ]),
    async ({ messages }) => {
      await executeJob({
        id: 'job-anim-ver',
        op: 'verifyConversion',
        mime: 'application/x-rgba-animation',
        animationSpec: { width, height, loops: 0, durations: [120, 120], colorSpace: 'srgb' },
        options: { fidelity: 'exact', kept: 'pixels' },
      });
      const done = messages.find((m) => m.type === 'done' && m.id === 'job-anim-ver');
      assert.ok(done);
      assert.equal(done.meta.verified, true);
      assert.equal(done.meta.frameCount, 2);
    }
  );
});

test('encode and verifyConversion succeed on screenshot PNG with eXIf/iCCP and camera RGBA pixels with Exif/XMP boxes', async () => {
  const { deflateSync } = await import('node:zlib');
  const jpg = fixture('phone01-pixel9.jpg');
  let icc = null;
  for (let at = 2; at + 4 < jpg.length && jpg[at] === 0xff; ) {
    const m = jpg[at + 1];
    if (m === 0xda || m === 0xd9) break;
    const len = (jpg[at + 2] << 8) | jpg[at + 3];
    if (m === 0xe2 && jpg.subarray(at + 4, at + 16).toString('ascii') === 'ICC_PROFILE\0') {
      icc = new Uint8Array(jpg.subarray(at + 18, at + 2 + len));
      break;
    }
    at += 2 + len;
  }
  assert.ok(icc && icc.byteLength > 132);

  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
      c ^= buf[i];
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
    return (c ^ 0xffffffff) >>> 0;
  };
  const pngChunk = (type, data) => {
    const out = new Uint8Array(12 + data.length);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, data.length, false);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(data, 8);
    dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)), false);
    return out;
  };

  const w = 80;
  const h = 60;
  const ihdr = new Uint8Array(13);
  new DataView(ihdr.buffer).setUint32(0, w, false);
  new DataView(ihdr.buffer).setUint32(4, h, false);
  ihdr[8] = 8;
  ihdr[9] = 6;

  const profName = new TextEncoder().encode('sRGB\0\0');
  const zIcc = new Uint8Array(deflateSync(icc));
  const iccp = new Uint8Array(profName.length + zIcc.length);
  iccp.set(profName, 0);
  iccp.set(zIcc, profName.length);

  const exifTiff = new Uint8Array([
    0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00,
    0x01, 0x00,
    0x12, 0x01, 0x03, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00,
  ]);

  const rawRows = new Uint8Array(h * (1 + w * 4));
  for (let y = 0; y < h; y++) {
    const row = y * (1 + w * 4);
    for (let x = 0; x < w; x++) {
      rawRows[row + 1 + x * 4] = (x * 3) & 0xff;
      rawRows[row + 1 + x * 4 + 1] = (y * 4) & 0xff;
      rawRows[row + 1 + x * 4 + 2] = 190;
      rawRows[row + 1 + x * 4 + 3] = 255;
    }
  }
  const pngParts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('iCCP', iccp),
    pngChunk('eXIf', exifTiff),
    pngChunk('IDAT', new Uint8Array(deflateSync(rawRows))),
    pngChunk('IEND', new Uint8Array(0)),
  ];
  const screenshotPng = new Uint8Array(pngParts.reduce((s, p) => s + p.length, 0));
  let pos = 0;
  for (const p of pngParts) {
    screenshotPng.set(p, pos);
    pos += p.length;
  }

  let encodedPngJxl = null;
  let encodedPngMeta = null;
  await withMockWorkerEnv(
    new Map([['shot-enc', screenshotPng]]),
    async ({ messages, outputs }) => {
      await executeJob({
        id: 'shot-enc',
        op: 'encode',
        mime: 'image/png',
        options: {
          fidelity: 'exact',
          effort: 3,
          preserveMetadata: true,
          sourceWidth: w,
          sourceHeight: h,
          webgpu: false,
        },
      });
      const done = messages.find((m) => m.type === 'done' && m.id === 'shot-enc');
      assert.ok(done, 'expected screenshot PNG encode to complete');
      encodedPngMeta = done.meta;
      encodedPngJxl = outputs.get('shot-enc/result');
      assert.ok(encodedPngJxl && encodedPngJxl[0] === 0x00, 'expected ISO BMFF container wrapping Exif');
    }
  );

  await withMockWorkerEnv(
    new Map([
      ['shot-ver', screenshotPng],
      ['shot-ver.jxl', encodedPngJxl],
    ]),
    async ({ messages }) => {
      await executeJob({
        id: 'shot-ver',
        op: 'verifyConversion',
        mime: 'image/png',
        options: {
          fidelity: 'exact',
          kept: encodedPngMeta.kept,
          achievedQuality: encodedPngMeta.achievedQuality,
          sourceWidth: w,
          sourceHeight: h,
        },
      });
      const done = messages.find((m) => m.type === 'done' && m.id === 'shot-ver');
      assert.ok(done, `expected screenshot PNG with Exif box to verify: ${JSON.stringify(messages)}`);
      assert.equal(done.meta.verified, true);
    }
  );

  const hw = 96;
  const hh = 72;
  const heicRgba = new Uint8Array(hw * hh * 4);
  for (let i = 0; i < hw * hh; i++) {
    heicRgba[i * 4] = 46;
    heicRgba[i * 4 + 1] = 112;
    heicRgba[i * 4 + 2] = 199;
    heicRgba[i * 4 + 3] = 255;
  }
  const pixelSpec = {
    width: hw,
    height: hh,
    bitDepth: 8,
    sampleFormat: 'uint',
    colorSpace: 'srgb',
    hasICC: false,
    originalBytes: 8192,
  };

  let encodedHeicJxl = null;
  let encodedHeicMeta = null;
  await withMockWorkerEnv(
    new Map([
      ['heic-enc', heicRgba],
      ['heic-enc.exif', exifTiff],
    ]),
    async ({ messages, outputs }) => {
      await executeJob({
        id: 'heic-enc',
        op: 'encode',
        mime: 'application/x-rgba-pixels',
        pixelSpec,
        options: {
          quality: 90,
          effort: 3,
          preserveMetadata: true,
          hasSuppliedExif: true,
          suppliedXmp: '<x:xmpmeta/>',
          sourceWidth: hw,
          sourceHeight: hh,
          webgpu: false,
        },
      });
      const done = messages.find((m) => m.type === 'done' && m.id === 'heic-enc');
      assert.ok(done, 'expected camera HEIC pixels encode to complete');
      encodedHeicMeta = done.meta;
      encodedHeicJxl = outputs.get('heic-enc/result');
      assert.ok(encodedHeicJxl && encodedHeicJxl[0] === 0x00, 'expected ISO BMFF container wrapping Exif + XMP');
    }
  );

  await withMockWorkerEnv(
    new Map([
      ['heic-ver', heicRgba],
      ['heic-ver.jxl', encodedHeicJxl],
    ]),
    async ({ messages }) => {
      await executeJob({
        id: 'heic-ver',
        op: 'verifyConversion',
        mime: 'application/x-rgba-pixels',
        pixelSpec,
        options: {
          quality: 90,
          kept: encodedHeicMeta.kept,
          achievedQuality: encodedHeicMeta.achievedQuality,
          sourceWidth: hw,
          sourceHeight: hh,
        },
      });
      const done = messages.find((m) => m.type === 'done' && m.id === 'heic-ver');
      assert.ok(done, `expected camera HEIC with Exif+XMP boxes to verify: ${JSON.stringify(messages)}`);
      assert.equal(done.meta.verified, true);
    }
  );
});

test('a file under its floor is told apart by effort, and another picture never passes', async () => {
  const under = (score, floorClaimed = false) => ({ verify: async () => {
    throw Object.assign(new Error('under'), { code: 'JXL_TARGET', verification: { verified: false, score, floor: 81.458, floorClaimed } });
  } });
  const near = await verifyLook(under(79.02), null, null, { effort: 3 });
  assert.deepEqual([near.verified, near.score, near.floor], [true, 79.02, 81.458]);
  await assert.rejects(verifyLook(under(79.02), null, null, { effort: 7 }), { code: 'JXL_TARGET' });
  await assert.rejects(verifyLook(under(79.02, true), null, null, { effort: 3 }), { code: 'JXL_TARGET' });
  await assert.rejects(verifyLook(under(-49.5), null, null, { effort: 3 }), { code: 'JXL_TARGET' });
});

test('a JPEG photo taken upright passes the check, and its size is told as it is seen', async () => {
  const upright = new Uint8Array(fixture('phone01-pixel9.jpg'));
  const exif = Buffer.from(upright.buffer).indexOf('Exif\0\0') + 6;
  const view = new DataView(upright.buffer, upright.byteOffset);
  const little = view.getUint16(exif) === 0x4949;
  const first = exif + view.getUint32(exif + 4, little);
  let turned = false;
  for (let at = first + 2, left = view.getUint16(first, little); left > 0; left -= 1, at += 12) {
    if (view.getUint16(at, little) === 0x0112) {
      view.setUint16(at + 8, 6, little);
      turned = true;
    }
  }
  assert.ok(turned, 'the fixture has an orientation tag');

  let jxl = null;
  let encoded = null;
  await withMockWorkerEnv(new Map([['up', upright]]), async ({ messages, outputs }) => {
    await executeJob({ id: 'up', op: 'recompress', mime: 'image/jpeg', options: { effort: 3, gainMap: true } });
    encoded = messages.find((m) => m.type === 'done')?.meta;
    jxl = outputs.get('up/result');
  });
  await withMockWorkerEnv(new Map([['up', upright], ['up.jxl', jxl]]), async ({ messages }) => {
    await executeJob({ id: 'up', op: 'verifyConversion', mime: 'image/jpeg', options: { fidelity: 'exact', kept: 'jpeg-bytes' } });
    const done = messages.find((m) => m.type === 'done');
    assert.equal(done?.meta.verified, true, JSON.stringify(messages));
    assert.equal(done.meta.restoredBytes, upright.byteLength);
  });
  await withMockWorkerEnv(new Map([['up', jxl]]), async ({ messages }) => {
    await executeJob({ id: 'up', op: 'inspect' });
    const { width, height } = messages.find((m) => m.type === 'done').meta;
    assert.deepEqual([width, height], [encoded.width, encoded.height]);
  });
});

test('a lossy file is checked on what the engine measured when it made it', async () => {
  const kodim = await (await import('./JPEGXL/EngineWeb/jpegxl/decode.mjs')).decode(
    new Uint8Array(fixture('kodim03.exact_e3.node.jxl')), { format: 'uint8' });
  const pixels = new Uint8Array(kodim.data);
  const pixelSpec = { width: 768, height: 512, bitDepth: 8, sampleFormat: 'uint', colorSpace: 'display-p3', transferFunction: 'srgb', hasICC: false };
  let jxl = null;
  let meta = null;
  await withMockWorkerEnv(new Map([['p3', pixels]]), async ({ messages, outputs }) => {
    await executeJob({ id: 'p3', op: 'encode', mime: 'application/x-rgba-pixels', pixelSpec, options: { effort: 7, quality: 90, webgpu: false } });
    meta = messages.find((m) => m.type === 'done').meta;
    jxl = outputs.get('p3/result');
  });
  const [measured] = JSON.parse(meta.measured);
  assert.ok(measured.score >= measured.floor);
  await withMockWorkerEnv(new Map([['p3', pixels], ['p3.jxl', jxl]]), async ({ messages }) => {
    await executeJob({
      id: 'p3', op: 'verifyConversion', mime: 'application/x-rgba-pixels', pixelSpec,
      options: { quality: 90, effort: 7, kept: meta.kept, measured: meta.measured, sourceWidth: 768, sourceHeight: 512 },
    });
    const done = messages.find((m) => m.type === 'done');
    assert.equal(done?.meta.verified, true, JSON.stringify(messages));
    assert.ok(done.meta.score >= done.meta.floor);
  });
});

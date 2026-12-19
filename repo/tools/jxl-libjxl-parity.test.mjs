import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync, mkdtempSync, writeFileSync, rmSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {judgeJpegReconstruction, primaryJpegEnd} from './jxl-libjxl-parity.mjs';
import {JBRD_TAIL} from '../images/jxl/jpeg-reconstruction.mjs';
import {LIBJXL_VERSION} from '../../handover/tools/libjxl-pin.mjs';

const corpus = process.env.JXL_PARITY_CORPUS;
const skip = !corpus || !process.env.JXL_DJXL ? 'JXL_PARITY_CORPUS and pinned JXL_DJXL are required' : false;
test('JPEG pixel rounding preserves exact reconstruction and alpha', {skip, timeout: 180000}, () => {
  const path = join(corpus, 'jpeg/2-details.jpg');
  const expected = createHash('sha256').update(readFileSync(path)).digest('hex');
  for (const entry of ['jpeg', 'upload-jpeg']) {
    const job = {source: {kind: 'jpeg', name: 'jpeg/2-details.jpg', path, width: 1588, height: 2502},
      entry, mode: 'jpeg', options: {effort: 7}, label: 'jpeg/2-details.jpg:' + entry};
    const cfg = {maxPixels: 4000000, maxInputMiB: 32, timeoutMs: 120000};
    const child = spawnSync(process.execPath, [fileURLToPath(new URL('./jxl-libjxl-parity.mjs', import.meta.url)),
      '--case', Buffer.from(JSON.stringify({job, cfg})).toString('base64url')], {encoding: 'utf8', timeout: 120000, maxBuffer: 1 << 20});
    assert.ifError(child.error);
    const line = child.stdout.split('\n').find(line => line.startsWith('JXL_PARITY_ROW '));
    assert.ok(line, child.stderr);
    const row = JSON.parse(line.slice('JXL_PARITY_ROW '.length));
    assert.equal(row.ok, true, JSON.stringify(row));
    assert.equal(child.status, 0, child.stderr);
    assert.equal(row.reconstructedJpegSha256, expected);
    assert.equal(row.comparisons['rapier-jpeg-reconstruction'].mismatched, 0);
    assert.equal(row.comparisons['djxl-jpeg-reconstruction'].mismatched, 0);
    const pixels = row.comparisons['rapier-vs-djxl'];
    assert.equal(pixels.channels[3].mismatched, 0);
    assert.ok(pixels.maximum <= 1);
  }
});

test('JPEG ICC samples are compared in the original color space', {
  skip: !process.env.JXL_DJXL && 'Pinned JXL_DJXL is required', timeout: 120000,
}, t => {
  const temporary = mkdtempSync(join(tmpdir(), 'jxl-parity-p3-'));
  t.after(() => rmSync(temporary, {recursive: true, force: true}));
  const fixtures = new URL('../images/jxl/public/test/fixtures/', import.meta.url);
  const jpeg = readFileSync(new URL('small.jpg', fixtures));
  const icc = readFileSync(new URL('display-p3.icc', fixtures));
  const payload = Buffer.concat([Buffer.from('ICC_PROFILE\0', 'ascii'), Buffer.from([1, 1]), icc]);
  const marker = Buffer.from([255, 226, 0, 0]); marker.writeUInt16BE(payload.length + 2, 2);
  const profiled = Buffer.concat([jpeg.subarray(0, 2), marker, payload, jpeg.subarray(2)]);
  const path = join(temporary, 'display-p3.jpg'); writeFileSync(path, profiled);
  const expected = createHash('sha256').update(profiled).digest('hex');
  for (const entry of ['jpeg', 'upload-jpeg']) {
    const job = {source: {kind: 'jpeg', name: 'display-p3.jpg', path, width: 96, height: 64},
      entry, mode: 'jpeg', options: {effort: 7}, label: 'display-p3.jpg:' + entry};
    const cfg = {maxPixels: 4000000, maxInputMiB: 32, timeoutMs: 30000};
    const child = spawnSync(process.execPath, [fileURLToPath(new URL('./jxl-libjxl-parity.mjs', import.meta.url)),
      '--case', Buffer.from(JSON.stringify({job, cfg})).toString('base64url')], {encoding: 'utf8', timeout: 30000, maxBuffer: 1 << 20});
    assert.ifError(child.error);
    const line = child.stdout.split('\n').find(line => line.startsWith('JXL_PARITY_ROW '));
    assert.ok(line, child.stderr);
    const row = JSON.parse(line.slice('JXL_PARITY_ROW '.length));
    assert.equal(row.ok, true, JSON.stringify(row));
    assert.equal(child.status, 0, child.stderr);
    assert.equal(row.comparisonColorSpace, 'original');
    assert.equal(row.reconstructedJpegSha256, expected);
    assert.equal(row.comparisons['rapier-jpeg-reconstruction'].mismatched, 0);
    assert.equal(row.comparisons['djxl-jpeg-reconstruction'].mismatched, 0);
    assert.equal(row.comparisons['rapier-vs-djxl'].channels[3].mismatched, 0);
    assert.ok(row.comparisons['rapier-vs-djxl'].maximum <= 1);
  }
});

test('JPEG orientation compares the displayed dimensions and exact reconstruction', {
  skip: !process.env.JXL_DJXL && 'Pinned JXL_DJXL is required', timeout: 120000,
}, t => {
  const temporary = mkdtempSync(join(tmpdir(), 'jxl-parity-orientation-'));
  t.after(() => rmSync(temporary, {recursive: true, force: true}));
  const jpeg = readFileSync(new URL('../images/jxl/public/test/fixtures/small.jpg', import.meta.url));
  for (const orientation of [5, 6, 7, 8, 1, 2, 3, 4]) {
    const tiff = Buffer.from([73,73,42,0,8,0,0,0,1,0,18,1,3,0,1,0,0,0,orientation,0,0,0,0,0,0,0]);
    const payload = Buffer.concat([Buffer.from('Exif\0\0', 'ascii'), tiff]);
    const marker = Buffer.from([255,225,0,0]); marker.writeUInt16BE(payload.length + 2, 2);
    const oriented = Buffer.concat([jpeg.subarray(0, 2), marker, payload, jpeg.subarray(2)]);
    const path = join(temporary, 'oriented.jpg'); writeFileSync(path, oriented);
    const expected = createHash('sha256').update(oriented).digest('hex');
    for (const entry of ['jpeg', 'upload-jpeg']) {
      const job = {source: {kind: 'jpeg', name: 'oriented.jpg', path, width: 96, height: 64},
        entry, mode: 'jpeg', options: {effort: 7}, label: 'orientation-' + orientation + ':' + entry};
      const cfg = {maxPixels: 4000000, maxInputMiB: 32, timeoutMs: 30000};
      const child = spawnSync(process.execPath, [fileURLToPath(new URL('./jxl-libjxl-parity.mjs', import.meta.url)),
        '--case', Buffer.from(JSON.stringify({job, cfg})).toString('base64url')], {encoding: 'utf8', timeout: 30000, maxBuffer: 1 << 20});
      assert.ifError(child.error);
      const line = child.stdout.split('\n').find(line => line.startsWith('JXL_PARITY_ROW '));
      assert.ok(line, child.stderr);
      const row = JSON.parse(line.slice('JXL_PARITY_ROW '.length));
      assert.equal(row.ok, true, JSON.stringify(row));
      assert.equal(child.status, 0, child.stderr);
      assert.equal(row.orientation, orientation);
      assert.deepEqual([row.decodedWidth, row.decodedHeight], orientation >= 5 ? [64, 96] : [96, 64]);
      assert.equal(row.reconstructedJpegSha256, expected);
      assert.equal(row.comparisons['rapier-jpeg-reconstruction'].mismatched, 0);
      assert.equal(row.comparisons['djxl-jpeg-reconstruction'].mismatched, 0);
      assert.equal(row.comparisons['rapier-vs-djxl'].channels[3].mismatched, 0);
      assert.ok(row.comparisons['rapier-vs-djxl'].maximum <= 1);
    }
  }
});

test('a jbrd-sized trailer is an exact djxl prefix, and any other reconstruction gap fails', () => {
  const jpeg = readFileSync(new URL('../images/jxl/public/test/fixtures/small.jpg', import.meta.url));
  const primaryEnd = primaryJpegEnd(jpeg);
  assert.equal(primaryEnd, jpeg.length);
  const app = Buffer.from([255, 224, 0, 6, 255, 217, 0, 0]);
  const marked = Buffer.concat([jpeg.subarray(0, 2), app, jpeg.subarray(2)]);
  assert.equal(primaryJpegEnd(marked), primaryEnd + app.length);
  const trailer = new Uint8Array(JBRD_TAIL + 8);
  const over = Buffer.concat([jpeg, trailer]);
  const prefix = over.subarray(0, primaryEnd);
  const kept = judgeJpegReconstruction(over, prefix, over, JBRD_TAIL);
  assert.equal(kept.pass, true);
  assert.equal(kept.djxl.tailBytes, trailer.length);
  assert.equal(kept.djxl.primaryEnd, primaryEnd);
  assert.equal(kept.rapier.mismatched, 0);
  const flipped = Uint8Array.from(prefix); flipped[flipped.length - 3] ^= 1;
  const changed = judgeJpegReconstruction(over, flipped, over, JBRD_TAIL);
  assert.equal(changed.pass, false);
  assert.equal(changed.djxl.prefixExact, false);
  assert.equal(changed.djxl.byte >= 0, true);
  const fits = Buffer.concat([jpeg, trailer.subarray(0, 32)]);
  const dropped = judgeJpegReconstruction(fits, jpeg, fits, JBRD_TAIL);
  assert.equal(dropped.pass, false);
  assert.equal(dropped.djxl.prefixExact, true);
  assert.equal(dropped.djxl.tailBeyondJbrd, false);
  const exact = judgeJpegReconstruction(jpeg, jpeg, jpeg, JBRD_TAIL);
  assert.equal(exact.pass, true);
  assert.equal(exact.djxl.mismatched, 0);
  assert.equal(exact.djxl.criterion, undefined);
});

test('djxl timeout is distinct and a 4K frame is not capped at 30s', async t => {
  const {djxlBudgetMs, djxlDecoder} = await import('../images/jxl/public/test/djxl-decoder.mjs');
  const fourK = djxlBudgetMs(120000, {width: 3840, height: 2160});
  assert.ok(fourK > 30000 && fourK <= 120000 && fourK >= 80000, String(fourK));
  assert.equal(djxlBudgetMs(120000, {width: 64, height: 64}), 30000);
  assert.equal(djxlBudgetMs(5000, {width: 3840, height: 2160}), 5000);
  const temporary = mkdtempSync(join(tmpdir(), 'jxl-parity-timeout-'));
  t.after(() => rmSync(temporary, {recursive: true, force: true}));
  const stall = join(temporary, 'djxl-stall'), fail = join(temporary, 'djxl-fail');
  const version = 'if [ "$1" = "--version" ]; then printf "djxl v' + LIBJXL_VERSION + ' stub\\n"; exit 0; fi\n';
  writeFileSync(stall, '#!/bin/sh\n' + version + 'sleep 30\n', {mode: 0o755});
  writeFileSync(fail, '#!/bin/sh\n' + version + 'printf "not a jpeg xl\\n" >&2\nexit 1\n', {mode: 0o755});
  const stalled = await djxlDecoder({executable: stall, timeout: 300});
  t.after(() => stalled.close());
  await assert.rejects(stalled.decode(Uint8Array.of(255, 10), 1, 1), error => {
    assert.equal(error.timedOut, true);
    assert.equal(error.code, 'JXL_DJXL_TIMEOUT');
    assert.equal(error.signal, 'SIGKILL');
    assert.equal(error.killed, true);
    assert.ok(error.elapsedMs >= 200 && error.elapsedMs < 5000, String(error.elapsedMs));
    assert.match(error.message, /djxl timed out after 300 ms \(signal SIGKILL; ran \d+ ms\)/);
    return true;
  });
  const broken = await djxlDecoder({executable: fail, timeout: 5000});
  t.after(() => broken.close());
  await assert.rejects(broken.decode(Uint8Array.of(255, 10), 1, 1), error => {
    assert.equal(error.timedOut, undefined);
    assert.match(error.message, /Command failed/);
    assert.doesNotMatch(error.message, /timed out/);
    return true;
  });
});

test('the parity case names a djxl timeout instead of a bare command failure', async t => {
  const temporary = mkdtempSync(join(tmpdir(), 'jxl-parity-case-timeout-'));
  t.after(() => rmSync(temporary, {recursive: true, force: true}));
  const {writePng} = await import('../images/jxl/public/bench/image-io.mjs');
  const path = join(temporary, 'tiny.png');
  writeFileSync(path, writePng(8, 8, new Uint8Array(8 * 8 * 4).fill(255)));
  const stub = join(temporary, 'djxl');
  writeFileSync(stub, '#!/bin/sh\nif [ "$1" = "--version" ]; then printf "djxl v' + LIBJXL_VERSION + ' stub\\n"; exit 0; fi\nsleep 30\n', {mode: 0o755});
  const job = {source: {kind: 'png', name: 'tiny.png', path, width: 8, height: 8},
    entry: 'effort', mode: 'lossy', options: {quality: 82, effort: 3}, label: 'tiny.png:effort:lossy:e3:q82'};
  const cfg = {maxPixels: 4000000, maxInputMiB: 32, timeoutMs: 2500};
  const child = spawnSync(process.execPath, [fileURLToPath(new URL('./jxl-libjxl-parity.mjs', import.meta.url)),
    '--case', Buffer.from(JSON.stringify({job, cfg})).toString('base64url')],
    {encoding: 'utf8', timeout: 20000, maxBuffer: 1 << 20, env: {...process.env, JXL_DJXL: stub}});
  assert.ifError(child.error);
  const line = child.stdout.split('\n').find(row => row.startsWith('JXL_PARITY_ROW '));
  assert.ok(line, child.stderr + child.stdout);
  const row = JSON.parse(line.slice('JXL_PARITY_ROW '.length));
  assert.equal(row.timedOut, true, JSON.stringify(row));
  assert.equal(row.ok, false);
  assert.equal(row.djxlTimeoutMs, 2500);
  assert.equal(row.djxlProcess.signal, 'SIGKILL');
  assert.equal(row.djxlProcess.killed, true);
  assert.equal(row.djxlProcess.code, 'JXL_DJXL_TIMEOUT');
  assert.ok(row.djxlMs >= 2000 && row.djxlMs < 15000, String(row.djxlMs));
  assert.match(row.error, /djxl timed out after 2500 ms \(signal SIGKILL; ran \d+ ms\)/);
  assert.doesNotMatch(row.error, /Command failed/);
});

test('the 4K lossy effort-3 quality-82 capture decodes with djxl', {
  skip: !process.env.JXL_DJXL && 'Pinned JXL_DJXL is required', timeout: 120000,
}, async () => {
  const bytes = readFileSync(new URL('./fixtures/jxl-parity/images-4k-still-lossy-e3-q82.jxl', import.meta.url));
  assert.equal(bytes.length, 913648);
  assert.equal(createHash('sha256').update(bytes).digest('hex'),
    'a60d6a73c3e491d852bd642638f113c8761b7ed1c3ff354349a6a67b3c4a6160');
  const {decode} = await import('../images/jxl/v7/decode.mjs');
  const {djxlDecoder} = await import('../images/jxl/public/test/djxl-decoder.mjs');
  const own = await decode(new Uint8Array(bytes), {format: 'uint8', colorSpace: 'srgb', applyOrientation: true, unpremultiplyAlpha: false});
  assert.deepEqual([own.width, own.height, own.data.length], [3840, 2160, 3840 * 2160 * 4]);
  assert.equal(createHash('sha256').update(own.data).digest('hex'),
    'ca66cb5b3e16e2e17d384585e023710b468c32507cb9b44d814c5de6ec5c37c7');
  const oracle = await djxlDecoder({executable: process.env.JXL_DJXL, timeout: 120000});
  try {
    const native = await oracle.decode(new Uint8Array(bytes), 3840, 2160);
    assert.deepEqual([native.width, native.height], [3840, 2160]);
    const pixels = 3840 * 2160;
    let rgbMaximum = 0, alphaOff = 0;
    for (let p = 0; p < pixels; p++) {
      const from = p * native.channels, sample = index =>
        Math.round(Math.max(0, Math.min(1, native.data[from + index])) * 255);
      for (let c = 0; c < 3; c++)
        rgbMaximum = Math.max(rgbMaximum, Math.abs(sample(native.channels < 3 ? 0 : c) - own.data[p * 4 + c]));
      const alpha = native.channels === 4 ? sample(3) : 255;
      if (alpha !== own.data[p * 4 + 3]) alphaOff++;
    }
    assert.equal(alphaOff, 0);
    assert.ok(rgbMaximum <= 1, String(rgbMaximum));
  } finally {
    await oracle.close();
  }
});

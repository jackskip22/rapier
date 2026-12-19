// SPDX-License-Identifier: MIT

import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync, writeFileSync, mkdtempSync, rmSync, existsSync} from 'node:fs';
import {deflateSync, brotliCompressSync, constants as zlibConstants} from 'node:zlib';
import {join, dirname, resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {
  CVVDP_PARAMS,
  DISPLAY_MODELS,
  computeDisplayPpd,
  planCvvdpPyramid,
  scoreStill,
  decodePngBytes,
  decodeImageBytes,
} from './cvvdp-still.mjs';
import {PRIVATE_WORDS} from './check-jxl-public-words.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const TOOL_PATH = join(HERE, 'cvvdp-still.mjs');
const JXL_DIR = resolve(HERE, '../images/jxl');
const PACKET_ROOT = resolve(HERE, '../../..');

function makeSyntheticPair(w, h, c, seed) {
  let s = seed >>> 0;
  const nextU8 = () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s >>> 24;
  };
  const ref = new Uint8Array(w * h * c);
  const tst = new Uint8Array(w * h * c);
  for (let i = 0; i < ref.length; i++) {
    const rv = nextU8();
    const dv = (nextU8() % 31) - 15;
    ref[i] = rv;
    tst[i] = Math.max(0, Math.min(255, rv + dv));
  }
  return [
    {width: w, height: h, channels: c, data: ref},
    {width: w, height: h, channels: c, data: tst},
  ];
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, body) {
  const out = Buffer.alloc(12 + body.length);
  out.writeUInt32BE(body.length, 0);
  out.write(type, 4, 4, 'latin1');
  body.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + body.length)), 8 + body.length);
  return out;
}

function encodeFilteredPng(width, height, channels, rgbBytes, forceFilter = null) {
  const colorType = channels === 1 ? 0 : (channels === 4 ? 6 : 2);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = colorType;
  const stride = width * channels;
  const bpp = channels;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const flt = forceFilter != null ? forceFilter : (y % 5);
    const outOff = y * (stride + 1);
    raw[outOff] = flt;
    const cur = rgbBytes.subarray(y * stride, (y + 1) * stride);
    const prev = y > 0 ? rgbBytes.subarray((y - 1) * stride, y * stride) : null;
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0;
      const b = prev ? prev[i] : 0;
      const c = prev && i >= bpp ? prev[i - bpp] : 0;
      let pred = 0;
      if (flt === 1) pred = a;
      else if (flt === 2) pred = b;
      else if (flt === 3) pred = (a + b) >> 1;
      else if (flt === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        pred = pa <= pb && pa <= pc ? a : (pb <= pc ? b : c);
      }
      raw[outOff + 1 + i] = (cur[i] - pred) & 0xff;
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

test('cvvdp-still.mjs is isolated from shipped package modules and passes voice checks', () => {
  const stack = [JXL_DIR];
  while (stack.length) {
    const dir = stack.pop();
    for (const entry of readdirSync(dir, {withFileTypes: true})) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile() && /\.(?:mjs|js|wat|ts)$/.test(entry.name)) {
        const txt = readFileSync(full, 'utf8');
        assert.ok(!txt.includes('cvvdp-still'), `Shipped source ${full} must never reference cvvdp-still`);
      }
    }
  }
  for (const file of [TOOL_PATH, fileURLToPath(import.meta.url)]) {
    const text = readFileSync(file, 'utf8');
    text.split('\n').forEach((line, i) => {
      for (const [kind, pat] of PRIVATE_WORDS) {
        assert.equal(pat.exec(line), null, `${file}:${i + 1} matched ${kind}`);
      }
      if (line.trim().startsWith('//')) {
        assert.ok(!line.includes(';'), `${file}:${i + 1} comment contains a semicolon`);
      }
    });
  }
});

test('display geometry and pyramid band planning match pycvvdp 0.5.7 standard_fhd', () => {
  const ppd = computeDisplayPpd(DISPLAY_MODELS.standard_fhd);
  assert.ok(Math.abs(ppd - 37.842504) < 1e-5, `Expected ~37.842504 ppd, got ${ppd}`);
  const plan = planCvvdpPyramid(768, 512, ppd);
  assert.equal(plan.pyrHeight, 7);
  assert.equal(plan.bandCount, 8);
  assert.equal(plan.bandFreqs[7], 0.1);
  assert.deepEqual(plan.shapes[0], [512, 768]);
  assert.deepEqual(plan.shapes[7], [4, 6]);
});

test('identical, monotonic, asymmetric, odd-dimension, tiny, grayscale, and multi-display pairs match pycvvdp 0.5.7', () => {
  const [r0] = makeSyntheticPair(64, 48, 3, 7);
  const ident = scoreStill(r0, r0);
  assert.equal(ident.jod, 10.0);
  assert.equal(ident.q, 0);

  const dSmall = new Uint8Array(r0.data);
  const dLarge = new Uint8Array(r0.data);
  for (let i = 0; i < dSmall.length; i++) {
    dSmall[i] = Math.min(255, dSmall[i] + ((i * 7) % 5));
    dLarge[i] = Math.min(255, dLarge[i] + ((i * 7) % 35));
  }
  const jSmall = scoreStill(r0, {width: 64, height: 48, channels: 3, data: dSmall}).jod;
  const jLarge = scoreStill(r0, {width: 64, height: 48, channels: 3, data: dLarge}).jod;
  assert.ok(jSmall < 10.0 && jLarge < jSmall, `Expected 10 > ${jSmall} > ${jLarge}`);

  const [texDark] = makeSyntheticPair(32, 32, 3, 21);
  const texBright = {
    width: 32,
    height: 32,
    channels: 3,
    data: Uint8Array.from(texDark.data, v => Math.min(255, Math.round(v * 0.5 + 120))),
  };
  assert.notEqual(scoreStill(texDark, texBright).jod, scoreStill(texBright, texDark).jod);

  const cases = [
    [97, 65, 3, 101, 'standard_fhd', 9.881202],
    [96, 65, 3, 102, 'standard_fhd', 9.882098],
    [97, 64, 3, 103, 'standard_fhd', 9.869061],
    [7, 7, 3, 104, 'standard_fhd', 9.837561],
    [6, 6, 3, 105, 'standard_fhd', 9.873152],
    [3, 3, 3, 106, 'standard_fhd', 9.557056],
    [48, 36, 1, 107, 'standard_fhd', 9.746820],
    [64, 48, 3, 108, 'standard_4k', 9.816138],
    [64, 48, 3, 109, 'standard_hdr_pq', 9.649839],
    [64, 48, 3, 110, 'standard_hdr_hlg', 9.074668],
  ];
  for (const [w, h, c, seed, display, expected] of cases) {
    const [ref, tst] = makeSyntheticPair(w, h, c, seed);
    const got = scoreStill(ref, tst, {display}).jod;
    assert.ok(Math.abs(got - expected) < 1e-5, `Case ${w}x${h}x${c} ${display}: expected ${expected}, got ${got}`);
  }

  const [rgbRef, rgbTst] = makeSyntheticPair(33, 25, 3, 55);
  const rgbaRef = new Uint8Array(33 * 25 * 4);
  const rgbaTst = new Uint8Array(33 * 25 * 4);
  for (let i = 0; i < 33 * 25; i++) {
    rgbaRef.set(rgbRef.data.subarray(i * 3, i * 3 + 3), i * 4);
    rgbaRef[i * 4 + 3] = 17;
    rgbaTst.set(rgbTst.data.subarray(i * 3, i * 3 + 3), i * 4);
    rgbaTst[i * 4 + 3] = 240;
  }
  const jRgb = scoreStill(rgbRef, rgbTst).jod;
  const jRgba = scoreStill({width: 33, height: 25, channels: 4, data: rgbaRef}, {width: 33, height: 25, channels: 4, data: rgbaTst}).jod;
  assert.ok(Math.abs(jRgb - jRgba) < 1e-6);

  const u16Ref = Uint16Array.from(rgbRef.data, v => v * 257);
  const u16Tst = Uint16Array.from(rgbTst.data, v => v * 257);
  const j16 = scoreStill({width: 33, height: 25, depth: 16, channels: 3, data: u16Ref}, {width: 33, height: 25, depth: 16, channels: 3, data: u16Tst}).jod;
  assert.ok(Math.abs(jRgb - j16) < 1e-5);
});

test('PNG filter modes (0..4), PNM reader, CLI flags, and config overrides work end to end', () => {
  const [ref, tst] = makeSyntheticPair(45, 31, 3, 999);
  for (const flt of [0, 1, 2, 3, 4, null]) {
    const png = encodeFilteredPng(ref.width, ref.height, 3, ref.data, flt);
    const dec = decodePngBytes(png);
    assert.equal(dec.width, ref.width);
    assert.equal(dec.height, ref.height);
    assert.deepEqual(dec.data, ref.data);
  }

  const ppmHeader = Buffer.from(`P6\n# test comment\n${tst.width} ${tst.height}\n255\n`, 'ascii');
  const ppm = Buffer.concat([ppmHeader, Buffer.from(tst.data)]);
  const decPpm = decodeImageBytes(ppm);
  assert.deepEqual(decPpm.data, tst.data);

  const tmp = mkdtempSync(join(tmpdir(), 'cvvdp-test-'));
  try {
    const refFile = join(tmp, 'ref.png');
    const tstFile = join(tmp, 'tst.ppm');
    const cfgFile = join(tmp, 'display_models_custom.json');
    writeFileSync(refFile, encodeFilteredPng(ref.width, ref.height, 3, ref.data));
    writeFileSync(tstFile, ppm);
    writeFileSync(cfgFile, JSON.stringify({
      custom_test_fhd: DISPLAY_MODELS.standard_fhd,
    }));

    const expected = scoreStill(ref, tst).jod;
    const plain = execFileSync(process.execPath, [TOOL_PATH, refFile, tstFile], {encoding: 'utf8'}).trim();
    assert.equal(plain, expected.toFixed(4));

    const flagged = JSON.parse(execFileSync(
      process.execPath,
      [TOOL_PATH, '--test', tstFile, '--ref', refFile, '-c', cfgFile, '-d', 'custom_test_fhd', '--json'],
      {encoding: 'utf8'},
    ));
    assert.equal(flagged.version, CVVDP_PARAMS.version);
    assert.equal(flagged.display, 'custom_test_fhd');
    assert.ok(Math.abs(flagged.jod - expected) < 1e-5);
  } finally {
    rmSync(tmp, {recursive: true, force: true});
  }
});

const rowsTsvPath = join(PACKET_ROOT, 'context/next11/cvvdp/rows.tsv');
const cjxlPath = join(PACKET_ROOT, 'libjxl-0.13.0/tools/cjxl');
const djxlPath = join(PACKET_ROOT, 'libjxl-0.13.0/tools/djxl');
const hasPacketRows = existsSync(rowsTsvPath) && existsSync(cjxlPath) && existsSync(djxlPath);

test('matches every row of context/next11/cvvdp/rows.tsv well within 0.02 JOD', {skip: !hasPacketRows}, () => {
  const rows = readFileSync(rowsTsvPath, 'utf8').trim().split('\n').filter(Boolean);
  assert.equal(rows.length, 12);
  const tmp = mkdtempSync(join(tmpdir(), 'cvvdp-rows-'));
  try {
    for (const line of rows) {
      const [relSrc, spec, targetStr] = line.split('\t');
      const target = Number(targetStr);
      const distMatch = /-d\s+([0-9.]+)/.exec(spec);
      assert.ok(distMatch, `Unrecognized spec: ${spec}`);
      const dist = distMatch[1];
      const srcPath = join(PACKET_ROOT, relSrc);
      const jxlFile = join(tmp, 'enc.jxl');
      const decFile = join(tmp, 'dec.png');
      execFileSync(cjxlPath, [srcPath, jxlFile, '-e', '7', '-d', dist, '--quiet']);
      execFileSync(djxlPath, [jxlFile, decFile, '--quiet']);
      const res = scoreStill(srcPath, decFile);
      const err = Math.abs(res.jod - target);
      assert.ok(err <= 0.02, `${relSrc} (${spec}): expected ${target}, got ${res.jod.toFixed(6)} (err=${err.toFixed(6)})`);
      assert.equal(res.jod.toFixed(4), target.toFixed(4), `${relSrc} (${spec}) 4-decimal JOD mismatch`);
    }
  } finally {
    rmSync(tmp, {recursive: true, force: true});
  }
});

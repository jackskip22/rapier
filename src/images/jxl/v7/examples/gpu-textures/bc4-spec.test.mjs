// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {
  encodeBC4, decodeBC4, encodeBC5, decodeBC5, encodeBC7, decodeBC7,
  bc4Palette, bc4PaletteFloat, verifyBCHardwareDecode,
} from './bc.mjs';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function prng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) & 255;
  };
}

function makeScalarFixture(width, height, seed) {
  const rand = prng(seed), out = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const bx = x >> 2, by = y >> 2, kind = (bx * 7 + by * 13) & 7;
      let v = 0;
      if (kind === 0) v = (bx * 19 + by * 37) & 255;
      else if (kind === 1) v = (x === (bx << 2) && y === (by << 2)) ? 0 : ((x & 3) === 3 && (y & 3) === 3) ? 255 : 110 + ((x + y) * 5 & 31);
      else v = Math.max(0, Math.min(255, (((x * 3 + y * 5) & 255) * 3 + rand()) >> 2));
      out[y * width + x] = v;
    }
  }
  return out;
}

function makeNormalFixture(width, height, seed) {
  const rand = prng(seed), u = new Uint8Array(width * height), v = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const nx = Math.sin(x * 0.09) * Math.cos(y * 0.07) * 0.75 + ((rand() - 128) / 1024);
      const ny = Math.cos(x * 0.06) * Math.sin(y * 0.11) * 0.75 + ((rand() - 128) / 1024);
      u[i] = Math.max(0, Math.min(255, Math.round((nx * 0.5 + 0.5) * 255)));
      v[i] = Math.max(0, Math.min(255, Math.round((ny * 0.5 + 0.5) * 255)));
    }
  }
  return {u, v};
}

function makeRgbaFixture(width, height, seed) {
  const rand = prng(seed), out = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4, bx = x >> 2, by = y >> 2, mode = (bx * 11 + by * 5) & 7;
      if (mode === 0) {
        out[o] = (bx * 23) & 255;
        out[o + 1] = (by * 41 + 1) & 255;
        out[o + 2] = ((bx + by) * 17) & 255;
        out[o + 3] = 255;
      } else if (mode === 1) {
        const t = ((x & 3) * 4 + (y & 3)) * 15;
        out[o] = Math.min(255, 20 + t);
        out[o + 1] = Math.max(0, 235 - t);
        out[o + 2] = (80 + (t >> 1)) & 255;
        out[o + 3] = (x + y) & 1 ? 255 : 180;
      } else {
        out[o] = Math.max(0, Math.min(255, (((x * 5 + y * 2) & 255) * 3 + rand()) >> 2));
        out[o + 1] = Math.max(0, Math.min(255, (((255 - x * 3 + y * 4) & 255) * 3 + rand()) >> 2));
        out[o + 2] = Math.max(0, Math.min(255, (((x * 2 + 255 - y * 5) & 255) * 3 + rand()) >> 2));
        out[o + 3] = mode === 2 ? ((x * 17 + y * 31) & 255) : 255;
      }
    }
  }
  return out;
}

function specDecodeBC45Floats(blocks, width, height, channels, paletteFn) {
  const blocksX = Math.ceil(width / 4), blocksY = Math.ceil(height / 4);
  const blockBytes = channels * 8;
  const out = new Float32Array(width * height * channels);
  for (let by = 0; by < blocksY; by++) {
    for (let bx = 0; bx < blocksX; bx++) {
      const base = (by * blocksX + bx) * blockBytes;
      for (let ch = 0; ch < channels; ch++) {
        const o = base + ch * 8;
        const e0 = blocks[o], e1 = blocks[o + 1];
        const pal = paletteFn(e0, e1);
        let bits = 0n;
        for (let b = 0; b < 6; b++) bits |= BigInt(blocks[o + 2 + b]) << BigInt(b * 8);
        for (let y = 0; y < 4 && by * 4 + y < height; y++) {
          for (let x = 0; x < 4 && bx * 4 + x < width; x++) {
            const ti = y * 4 + x;
            const k = Number((bits >> BigInt(ti * 3)) & 7n);
            out[((by * 4 + y) * width + (bx * 4 + x)) * channels + ch] = pal[k];
          }
        }
      }
    }
  }
  return out;
}

function nvidiaPaletteFloat(a, b) {
  const ae = (a << 8) | a, be = (b << 8) | b, diff = b - a;
  const c16 = a > b
    ? [ae, be, ae + 36 * diff, ae + 36 * (diff << 1), be - 36 * (diff << 2), ae + 36 * (diff << 2), be - 36 * (diff << 1), be - 36 * diff]
    : [ae, be, ae + 48 * diff, ae + 48 * (diff << 1), be - 48 * (diff << 1), be - 48 * diff, 0, 65535];
  return c16.map(v => v / 65535);
}

test('exhaustive 524,288 BC4 (e0, e1, k) states: bc4Palette matches rounded spec and NVIDIA hardware fits D3D11 §19.5', () => {
  const pal8 = new Uint8Array(8);
  const palF = new Float64Array(8);
  let maxNvidiaRel = 0;
  for (let a = 0; a < 256; a++) {
    for (let b = 0; b < 256; b++) {
      bc4Palette(a, b, pal8);
      bc4PaletteFloat(a, b, palF);
      const nv = nvidiaPaletteFloat(a, b);
      const span = Math.abs(b - a) / 255;
      const limit = 1 / 65535 + 0.03 * span;
      for (let k = 0; k < 8; k++) {
        assert.equal(pal8[k], Math.round(palF[k] * 255), `bc4Palette(${a},${b})[${k}]`);
        const isExact = k === 0 || k === 1 || (a <= b && (k === 6 || k === 7));
        const err = Math.abs(nv[k] - palF[k]);
        if (isExact) assert.equal(err, 0, `exact index (${a},${b},${k})`);
        else {
          assert.ok(err <= limit, `NVIDIA (${a},${b},${k}) err=${err} > limit=${limit}`);
          if (span > 0) maxNvidiaRel = Math.max(maxNvidiaRel, err / span);
        }
      }
    }
  }
  assert.ok(maxNvidiaRel > 0.026 && maxNvidiaRel < 0.027, `expected NVIDIA 6-val 48/257 max rel ~0.02646, got ${maxNvidiaRel}`);
});

test('proof-5 fixtures: exact spec software decode passes with 0 diff and NVIDIA hardware model reproduces L4 diffs (5, 3, 2, 1) within D3D11 §19.5', () => {
  const cases = [
    {id: 'bc4-512x512', kind: 'bc4', w: 512, h: 512, sha: 'b24a54f7d6ded235138c53e0c1000aa512b37a890f22c1a32c1b7c20e9ee6597', l4Diff: 5, make: () => ({p0: makeScalarFixture(512, 512, 101)})},
    {id: 'bc4-100x62-padded', kind: 'bc4', w: 100, h: 62, sha: 'e079796c584051692fc609bfab1ac746900770b520a602e7f3784761dae0ddb7', l4Diff: 3, make: () => ({p0: makeScalarFixture(100, 62, 202)})},
    {id: 'bc5-512x512', kind: 'bc5', w: 512, h: 512, sha: 'eb58f7cc6bf43284092b29af202154ff46c521abf2dffc823ec98356671369d5', l4Diff: 2, make: () => { const n = makeNormalFixture(512, 512, 303); return {p0: n.u, p1: n.v}; }},
    {id: 'bc5-90x50-padded', kind: 'bc5', w: 90, h: 50, sha: '275b2ea181cfcef77bcdea233463e274d7ac467bb9f6ee9dc298f7aeabd46746', l4Diff: 1, make: () => { const n = makeNormalFixture(90, 50, 404); return {p0: n.u, p1: n.v}; }},
    {id: 'bc7-256x256', kind: 'bc7', w: 256, h: 256, sha: '05b441c1135f248c32bf70712a17805cea8e337c330524349ba398c00d960575', l4Diff: 0, make: () => ({p0: makeRgbaFixture(256, 256, 505)})},
    {id: 'bc7-99x61-padded', kind: 'bc7', w: 99, h: 61, sha: 'f4f22f1767da1910de69e6bd8cdaeadcbc9c9055ba6c46360e5e54e67cec0487', l4Diff: 0, make: () => ({p0: makeRgbaFixture(99, 61, 606)})},
  ];
  for (const c of cases) {
    const {p0, p1} = c.make();
    const tight = c.kind === 'bc4' ? encodeBC4(p0, c.w, c.h) : c.kind === 'bc5' ? encodeBC5(p0, p1, c.w, c.h) : encodeBC7(p0, c.w, c.h);
    assert.equal(sha256(tight), c.sha, `${c.id} tight block SHA-256 matches L4 proof-5`);
    const decoded = c.kind === 'bc4' ? decodeBC4(tight, c.w, c.h) : c.kind === 'bc5' ? decodeBC5(tight, c.w, c.h) : decodeBC7(tight, c.w, c.h);

    const exactFloats = c.kind === 'bc7'
      ? Float32Array.from(decoded, v => v / 255)
      : specDecodeBC45Floats(tight, c.w, c.h, c.kind === 'bc4' ? 1 : 2, (a, b) => bc4PaletteFloat(a, b));
    const exactCheck = verifyBCHardwareDecode(exactFloats, tight, c.w, c.h, c.kind, decoded);
    assert.equal(exactCheck.ok, true, `${c.id} exact spec decode ok`);
    assert.equal(exactCheck.maxHardwareDecodeDiff, 0, `${c.id} exact spec decode u8 diff 0`);
    assert.equal(exactCheck.maxExactDiff, 0, `${c.id} exact spec endpoint diff 0`);
    assert.equal(exactCheck.specViolations, 0, `${c.id} exact spec violations 0`);

    if (c.kind !== 'bc7') {
      const nvFloats = specDecodeBC45Floats(tight, c.w, c.h, c.kind === 'bc4' ? 1 : 2, nvidiaPaletteFloat);
      const nvCheck = verifyBCHardwareDecode(nvFloats, tight, c.w, c.h, c.kind, decoded);
      assert.equal(nvCheck.maxHardwareDecodeDiff, c.l4Diff, `${c.id} NVIDIA hardware diff reproduces L4 (${c.l4Diff})`);
      assert.equal(nvCheck.ok, true, `${c.id} NVIDIA hardware decode satisfies D3D11 §19.5`);
      assert.equal(nvCheck.maxExactDiff, 0, `${c.id} NVIDIA endpoints/literals exact`);
      assert.equal(nvCheck.specViolations, 0, `${c.id} NVIDIA zero spec violations`);
      assert.equal(nvCheck.maxSpecExcess, 0, `${c.id} NVIDIA zero spec excess`);
    }
  }
});

test('independent ffmpeg ATI1/BC4U decoder agrees with encoded BC4 proof blocks within 1-LSB truncation', (t) => {
  try { execFileSync('ffmpeg', ['-version'], {stdio: 'ignore'}); } catch { t.skip('ffmpeg unavailable'); return; }
  const dir = mkdtempSync(join(tmpdir(), 'bc4-ffmpeg-'));
  try {
    const makeDdsBC4 = (blocks, w, h) => {
      const hdr = new Uint8Array(128), dv = new DataView(hdr.buffer);
      hdr.set([0x44, 0x44, 0x53, 0x20], 0);
      dv.setUint32(4, 124, true);
      dv.setUint32(8, 0x1 | 0x2 | 0x4 | 0x1000 | 0x80000, true);
      dv.setUint32(12, h, true);
      dv.setUint32(16, w, true);
      dv.setUint32(20, blocks.length, true);
      dv.setUint32(76, 32, true);
      dv.setUint32(80, 0x4, true);
      hdr.set([0x41, 0x54, 0x49, 0x31], 84);
      dv.setUint32(108, 0x1000, true);
      const out = new Uint8Array(128 + blocks.length);
      out.set(hdr, 0); out.set(blocks, 128);
      return out;
    };
    for (const [name, w, h, seed] of [['bc4-512x512', 512, 512, 101], ['bc4-100x62', 100, 62, 202]]) {
      const blocks = encodeBC4(makeScalarFixture(w, h, seed), w, h);
      const dec = decodeBC4(blocks, w, h);
      const dds = join(dir, `${name}.dds`), raw = join(dir, `${name}.raw`);
      writeFileSync(dds, makeDdsBC4(blocks, w, h));
      execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', dds, '-f', 'rawvideo', '-pix_fmt', 'gray', raw]);
      const ff = readFileSync(raw);
      assert.equal(ff.length, w * h);
      let maxDiff = 0;
      for (let i = 0; i < ff.length; i++) maxDiff = Math.max(maxDiff, Math.abs(ff[i] - dec[i]));
      assert.ok(maxDiff <= 1, `${name} ffmpeg ATI1 diff ${maxDiff} <= 1 (floor vs round)`);
    }
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('verifyBCHardwareDecode catches real faults: endpoint error, small-span drift, >3% drift, BC7 1-LSB error, NaN', () => {
  const block = new Uint8Array(8);
  block[0] = 100; block[1] = 110;
  const lo24 = 0 | (1 << 3) | (2 << 6) | (6 << 9) | (7 << 12);
  block[2] = lo24 & 255; block[3] = (lo24 >>> 8) & 255; block[4] = (lo24 >>> 16) & 255;
  const dec = decodeBC4(block, 4, 4);
  const exact = specDecodeBC45Floats(block, 4, 4, 1, (a, b) => bc4PaletteFloat(a, b));
  assert.equal(verifyBCHardwareDecode(exact, block, 4, 4, 'bc4', dec).ok, true);

  const badEndpoint = exact.slice(); badEndpoint[0] = 101 / 255;
  const r1 = verifyBCHardwareDecode(badEndpoint, block, 4, 4, 'bc4', dec);
  assert.equal(r1.ok, false); assert.equal(r1.maxExactDiff, 1); assert.equal(r1.specViolations, 1);

  const badLiteral = exact.slice(); badLiteral[3] = 1 / 255;
  const r2 = verifyBCHardwareDecode(badLiteral, block, 4, 4, 'bc4', dec);
  assert.equal(r2.ok, false); assert.equal(r2.maxExactDiff, 1); assert.equal(r2.specViolations, 1);

  const badSmallSpan = exact.slice(); badSmallSpan[2] = 103 / 255;
  const r3 = verifyBCHardwareDecode(badSmallSpan, block, 4, 4, 'bc4', dec);
  assert.equal(r3.ok, false); assert.equal(r3.specViolations, 1); assert.ok(r3.maxSpecExcess > 0);

  const wide = new Uint8Array([0, 255, 2 << 6, 0, 0, 0, 0, 0]);
  const wideDec = decodeBC4(wide, 4, 4);
  const wideExact = specDecodeBC45Floats(wide, 4, 4, 1, (a, b) => bc4PaletteFloat(a, b));
  const wideBad = wideExact.slice(); wideBad[2] += 0.032;
  const r4 = verifyBCHardwareDecode(wideBad, wide, 4, 4, 'bc4', wideDec);
  assert.equal(r4.ok, false); assert.equal(r4.specViolations, 1);

  const badNaN = exact.slice(); badNaN[0] = NaN;
  assert.equal(verifyBCHardwareDecode(badNaN, block, 4, 4, 'bc4', dec).ok, false);

  const rgba = makeRgbaFixture(4, 4, 7);
  const bc7Blocks = encodeBC7(rgba, 4, 4);
  const bc7Dec = decodeBC7(bc7Blocks, 4, 4);
  const bc7Floats = Float32Array.from(bc7Dec, v => v / 255);
  assert.equal(verifyBCHardwareDecode(bc7Floats, bc7Blocks, 4, 4, 'bc7', bc7Dec).ok, true);
  bc7Floats[0] = Math.min(1, bc7Floats[0] + 1 / 255);
  const r5 = verifyBCHardwareDecode(bc7Floats, bc7Blocks, 4, 4, 'bc7', bc7Dec);
  assert.equal(r5.ok, false); assert.equal(r5.maxExactDiff, 1); assert.equal(r5.specViolations, 1);
});

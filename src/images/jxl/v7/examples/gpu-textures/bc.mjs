// SPDX-License-Identifier: MIT

export const BC4_BLOCK_BYTES = 8;
export const BC5_BLOCK_BYTES = 16;
export const BC7_BLOCK_BYTES = 16;

export const BC7_WEIGHTS_4 = new Int32Array([0, 4, 9, 13, 17, 21, 26, 30, 34, 38, 43, 47, 51, 55, 60, 64]);

const RAMP8_POS = new Int32Array([0, 7, 1, 2, 3, 4, 5, 6]);
const RAMP6_POS = new Int32Array([0, 5, 1, 2, 3, 4, -1, -1]);

const scratchPal = new Int32Array(8);
const scratchBlockA = new Uint8Array(16);
const scratchBlockB = new Uint8Array(16);
const scratchRgba64 = new Uint8Array(64);

const sSum = new Int32Array(4);
const sMin = new Int32Array(4);
const sMax = new Int32Array(4);
const sDev = new Int32Array(64);
const sAxis = new Int32Array(4);
const sNext = new Int32Array(4);
const sCov = new Int32Array(16);
const sC0 = new Int32Array(4);
const sC1 = new Int32Array(4);
const sWin0 = new Int32Array(4);
const sWin1 = new Int32Array(4);
const sPE0 = new Int32Array(4);
const sPE1 = new Int32Array(4);
const sBestE0 = new Int32Array(4);
const sBestE1 = new Int32Array(4);
const sRu = new Int32Array(4);
const sRw = new Int32Array(4);
const sIdx = new Uint8Array(16);
const sBaseIdx = new Uint8Array(16);
const sBestIdx = new Uint8Array(16);

function clamp8(v) {
  return v < 0 ? 0 : v > 255 ? 255 : v | 0;
}

function divRound(num, den) {
  const half = den >> 1;
  return num >= 0 ? ((num + half) / den) | 0 : -(((-num + half) / den) | 0);
}

function writeU32LE(out, offset, word) {
  out[offset] = word & 255;
  out[offset + 1] = (word >>> 8) & 255;
  out[offset + 2] = (word >>> 16) & 255;
  out[offset + 3] = (word >>> 24) & 255;
}

function readU32LE(src, offset) {
  return (src[offset] | (src[offset + 1] << 8) | (src[offset + 2] << 16) | (src[offset + 3] << 24)) >>> 0;
}

export function alignedBytesPerRow(blocksX, blockBytes, alignment = 256) {
  const raw = blocksX * blockBytes;
  return alignment > 1 ? Math.ceil(raw / alignment) * alignment : raw;
}

export function unorm16To8(plane16) {
  if (!(plane16 instanceof Uint16Array)) throw new TypeError('plane16: Uint16Array expected');
  const out = new Uint8Array(plane16.length);
  for (let i = 0; i < plane16.length; i++) out[i] = ((plane16[i] + 128) / 257) | 0;
  return out;
}

function checkDimensions(width, height) {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0)
    throw new RangeError('width and height must be positive integers');
}

function admitPlane8(plane, width, height, label) {
  if (plane instanceof Uint16Array) return unorm16To8(plane);
  if (!(plane instanceof Uint8Array || plane instanceof Uint8ClampedArray))
    throw new TypeError(`${label}: Uint8Array or Uint16Array expected`);
  if (plane.length !== width * height)
    throw new RangeError(`${label}: expected ${width * height} samples, got ${plane.length}`);
  return plane;
}

function admitRgba8(rgba, width, height) {
  if (!(rgba instanceof Uint8Array || rgba instanceof Uint8ClampedArray))
    throw new TypeError('rgba: Uint8Array or Uint8ClampedArray expected');
  if (rgba.length !== width * height * 4)
    throw new RangeError(`rgba: expected ${width * height * 4} bytes, got ${rgba.length}`);
  return rgba;
}

export function bc4Palette(e0, e1, out = new Uint8Array(8)) {
  out[0] = e0;
  out[1] = e1;
  if (e0 > e1) {
    out[2] = ((6 * e0 + e1 + 3) / 7) | 0;
    out[3] = ((5 * e0 + 2 * e1 + 3) / 7) | 0;
    out[4] = ((4 * e0 + 3 * e1 + 3) / 7) | 0;
    out[5] = ((3 * e0 + 4 * e1 + 3) / 7) | 0;
    out[6] = ((2 * e0 + 5 * e1 + 3) / 7) | 0;
    out[7] = ((e0 + 6 * e1 + 3) / 7) | 0;
  } else {
    out[2] = ((4 * e0 + e1 + 2) / 5) | 0;
    out[3] = ((3 * e0 + 2 * e1 + 2) / 5) | 0;
    out[4] = ((2 * e0 + 3 * e1 + 2) / 5) | 0;
    out[5] = ((e0 + 4 * e1 + 2) / 5) | 0;
    out[6] = 0;
    out[7] = 255;
  }
  return out;
}

export function bc4PaletteFloat(e0, e1, out = new Float64Array(8)) {
  out[0] = e0 / 255;
  out[1] = e1 / 255;
  if (e0 > e1) {
    out[2] = (6 * e0 + e1) / 1785;
    out[3] = (5 * e0 + 2 * e1) / 1785;
    out[4] = (4 * e0 + 3 * e1) / 1785;
    out[5] = (3 * e0 + 4 * e1) / 1785;
    out[6] = (2 * e0 + 5 * e1) / 1785;
    out[7] = (e0 + 6 * e1) / 1785;
  } else {
    out[2] = (4 * e0 + e1) / 1275;
    out[3] = (3 * e0 + 2 * e1) / 1275;
    out[4] = (2 * e0 + 3 * e1) / 1275;
    out[5] = (e0 + 4 * e1) / 1275;
    out[6] = 0;
    out[7] = 1;
  }
  return out;
}

function bc4EvalSse(tex, e0, e1) {
  bc4Palette(e0, e1, scratchPal);
  let sse = 0;
  for (let i = 0; i < 16; i++) {
    const x = tex[i];
    let best = 1073741824;
    for (let k = 0; k < 8; k++) {
      const d = x - scratchPal[k];
      const e = Math.imul(d, d);
      if (e < best) best = e;
    }
    sse = (sse + best) | 0;
  }
  return sse;
}

export function encodeBC4Block(texels, out = new Uint8Array(8), offset = 0) {
  let vmin = 255, vmax = 0;
  for (let i = 0; i < 16; i++) {
    const v = texels[i];
    if (v < vmin) vmin = v;
    if (v > vmax) vmax = v;
  }
  if (vmin === vmax) {
    writeU32LE(out, offset, (vmin | (vmin << 8)) >>> 0);
    writeU32LE(out, offset + 4, 0);
    return out;
  }

  let bestE0 = vmax, bestE1 = vmin;
  let bestSse = bc4EvalSse(texels, bestE0, bestE1);

  const tryPair = (e0, e1) => {
    const c0 = clamp8(e0), c1 = clamp8(e1);
    const sse = bc4EvalSse(texels, c0, c1);
    if (sse < bestSse) {
      bestSse = sse;
      bestE0 = c0;
      bestE1 = c1;
    }
  };

  const span = vmax - vmin;
  for (let s = 0; s < 2; s++) {
    const inset = s === 0 ? 0 : (span >> 3);
    let c0 = clamp8(vmax - inset), c1 = clamp8(vmin + inset);
    if (c0 <= c1) {
      if (c0 < 255) c0 = c1 + 1;
      else c1 = c0 - 1;
    }
    tryPair(c0, c1);
    for (let iter = 0; iter < 2; iter++) {
      bc4Palette(c0, c1, scratchPal);
      let saa = 0, sab = 0, sbb = 0, sax = 0, sbx = 0;
      for (let i = 0; i < 16; i++) {
        const x = texels[i];
        let bk = 0, be = 1073741824;
        for (let k = 0; k < 8; k++) {
          const d = x - scratchPal[k], e = Math.imul(d, d);
          if (e < be) { be = e; bk = k; }
        }
        const b = RAMP8_POS[bk], a = 7 - b;
        saa = (saa + Math.imul(a, a)) | 0;
        sab = (sab + Math.imul(a, b)) | 0;
        sbb = (sbb + Math.imul(b, b)) | 0;
        sax = (sax + Math.imul(a, x)) | 0;
        sbx = (sbx + Math.imul(b, x)) | 0;
      }
      const det = (Math.imul(saa, sbb) - Math.imul(sab, sab)) | 0;
      if (det <= 0) break;
      const rax = Math.imul(7, sax), rbx = Math.imul(7, sbx);
      let n0 = clamp8(divRound((Math.imul(sbb, rax) - Math.imul(sab, rbx)) | 0, det));
      let n1 = clamp8(divRound((Math.imul(saa, rbx) - Math.imul(sab, rax)) | 0, det));
      if (n0 < n1) { const t = n0; n0 = n1; n1 = t; }
      if (n0 === n1) { if (n0 < 255) n0++; else n1--; }
      tryPair(n0, n1);
      if (n0 === c0 && n1 === c1) break;
      c0 = n0;
      c1 = n1;
    }
  }

  if (vmin <= 36 || vmax >= 219) {
    for (let ti = 0; ti < 2; ti++) {
      const thr = ti === 0 ? 1 : 12;
      let imin = 256, imax = -1;
      for (let i = 0; i < 16; i++) {
        const v = texels[i];
        if (v >= thr && v <= 255 - thr) {
          if (v < imin) imin = v;
          if (v > imax) imax = v;
        }
      }
      if (imin <= imax) {
        const c0 = imin, c1 = imax;
        tryPair(c0, c1);
        bc4Palette(c0, c1, scratchPal);
        let saa = 0, sab = 0, sbb = 0, sax = 0, sbx = 0;
        for (let i = 0; i < 16; i++) {
          const x = texels[i];
          let bk = 0, be = 1073741824;
          for (let k = 0; k < 8; k++) {
            const d = x - scratchPal[k], e = Math.imul(d, d);
            if (e < be) { be = e; bk = k; }
          }
          const b = RAMP6_POS[bk];
          if (b < 0) continue;
          const a = 5 - b;
          saa = (saa + Math.imul(a, a)) | 0;
          sab = (sab + Math.imul(a, b)) | 0;
          sbb = (sbb + Math.imul(b, b)) | 0;
          sax = (sax + Math.imul(a, x)) | 0;
          sbx = (sbx + Math.imul(b, x)) | 0;
        }
        const det = (Math.imul(saa, sbb) - Math.imul(sab, sab)) | 0;
        if (det > 0) {
          const rax = Math.imul(5, sax), rbx = Math.imul(5, sbx);
          let n0 = clamp8(divRound((Math.imul(sbb, rax) - Math.imul(sab, rbx)) | 0, det));
          let n1 = clamp8(divRound((Math.imul(saa, rbx) - Math.imul(sab, rax)) | 0, det));
          if (n0 > n1) { const t = n0; n0 = n1; n1 = t; }
          tryPair(n0, n1);
        }
      }
    }
  }

  const center0 = bestE0, center1 = bestE1;
  for (let d0 = -2; d0 <= 2; d0++) {
    for (let d1 = -2; d1 <= 2; d1++) {
      if (d0 === 0 && d1 === 0) continue;
      tryPair(center0 + d0, center1 + d1);
    }
  }
  tryPair(center0 - 4, center1);
  tryPair(center0 + 4, center1);
  tryPair(center0, center1 - 4);
  tryPair(center0, center1 + 4);

  bc4Palette(bestE0, bestE1, scratchPal);
  let lo24 = 0, hi24 = 0;
  for (let i = 0; i < 16; i++) {
    const x = texels[i];
    let bk = 0, be = 1073741824;
    for (let k = 0; k < 8; k++) {
      const d = x - scratchPal[k], e = Math.imul(d, d);
      if (e < be) { be = e; bk = k; }
    }
    if (i < 8) lo24 |= bk << (i * 3);
    else hi24 |= bk << ((i - 8) * 3);
  }

  const w0 = (bestE0 | (bestE1 << 8) | ((lo24 & 0xffff) << 16)) >>> 0;
  const w1 = ((lo24 >>> 16) | (hi24 << 8)) >>> 0;
  writeU32LE(out, offset, w0);
  writeU32LE(out, offset + 4, w1);
  return out;
}

export function decodeBC4Block(block, offset = 0, out = new Uint8Array(16), outOffset = 0) {
  const e0 = block[offset], e1 = block[offset + 1];
  bc4Palette(e0, e1, scratchPal);
  const lo24 = block[offset + 2] | (block[offset + 3] << 8) | (block[offset + 4] << 16);
  const hi24 = block[offset + 5] | (block[offset + 6] << 8) | (block[offset + 7] << 16);
  for (let i = 0; i < 8; i++) out[outOffset + i] = scratchPal[(lo24 >>> (i * 3)) & 7];
  for (let i = 0; i < 8; i++) out[outOffset + 8 + i] = scratchPal[(hi24 >>> (i * 3)) & 7];
  return out;
}

export function encodeBC5Block(uTexels, vTexels, out = new Uint8Array(16), offset = 0) {
  encodeBC4Block(uTexels, out, offset);
  encodeBC4Block(vTexels, out, offset + 8);
  return out;
}

export function decodeBC5Block(block, offset = 0, outU = new Uint8Array(16), outV = new Uint8Array(16)) {
  decodeBC4Block(block, offset, outU, 0);
  decodeBC4Block(block, offset + 8, outV, 0);
  return {u: outU, v: outV};
}

function assignBC7Indices(rgba, e0, e1, outIdx) {
  const e00 = e0[0], e01 = e0[1], e02 = e0[2], e03 = e0[3];
  const e10 = e1[0], e11 = e1[1], e12 = e1[2], e13 = e1[3];
  let total = 0;
  for (let i = 0; i < 16; i++) {
    const o = i << 2;
    const r = rgba[o], g = rgba[o + 1], b = rgba[o + 2], a = rgba[o + 3];
    let bq = 0, be = 1073741824;
    for (let q = 0; q < 16; q++) {
      const w = BC7_WEIGHTS_4[q], u = 64 - w;
      const dr = r - ((u * e00 + w * e10 + 32) >> 6);
      const dg = g - ((u * e01 + w * e11 + 32) >> 6);
      const db = b - ((u * e02 + w * e12 + 32) >> 6);
      const da = a - ((u * e03 + w * e13 + 32) >> 6);
      const err = (Math.imul(dr, dr) + Math.imul(dg, dg) + Math.imul(db, db) + Math.imul(da, da)) | 0;
      if (err < be) { be = err; bq = q; }
    }
    outIdx[i] = bq;
    total = (total + be) | 0;
  }
  return total;
}

function packBC7Mode6Words(e0, p0, e1, p1, idx, out, offset) {
  let cE0 = e0, cE1 = e1, cP0 = p0, cP1 = p1;
  const flip = (idx[0] & 8) !== 0;
  if (flip) {
    cE0 = e1;
    cE1 = e0;
    cP0 = p1;
    cP1 = p0;
  }
  const r0 = cE0[0] >>> 1, r1 = cE1[0] >>> 1;
  const g0 = cE0[1] >>> 1, g1 = cE1[1] >>> 1;
  const b0 = cE0[2] >>> 1, b1 = cE1[2] >>> 1;
  const a0 = cE0[3] >>> 1, a1 = cE1[3] >>> 1;

  const q0 = flip ? (15 - idx[0]) : idx[0];
  let w2 = (cP1 | ((q0 & 7) << 1)) >>> 0;
  for (let i = 1; i < 8; i++) {
    const q = flip ? (15 - idx[i]) : idx[i];
    w2 = (w2 | ((q & 15) << (i * 4))) >>> 0;
  }
  let w3 = 0;
  for (let i = 8; i < 16; i++) {
    const q = flip ? (15 - idx[i]) : idx[i];
    w3 = (w3 | ((q & 15) << ((i - 8) * 4))) >>> 0;
  }
  const w0 = (0x40 | (r0 << 7) | (r1 << 14) | (g0 << 21) | ((g1 & 15) << 28)) >>> 0;
  const w1 = ((g1 >>> 4) | (b0 << 3) | (b1 << 10) | (a0 << 17) | (a1 << 24) | (cP0 << 31)) >>> 0;
  writeU32LE(out, offset, w0);
  writeU32LE(out, offset + 4, w1);
  writeU32LE(out, offset + 8, w2);
  writeU32LE(out, offset + 12, w3);
}

export function encodeBC7Block(rgba, out = new Uint8Array(16), offset = 0) {
  const r0 = rgba[0], g0 = rgba[1], b0 = rgba[2], a0 = rgba[3];
  let constant = true;
  for (let i = 4; i < 64; i += 4) {
    if (rgba[i] !== r0 || rgba[i + 1] !== g0 || rgba[i + 2] !== b0 || rgba[i + 3] !== a0) {
      constant = false;
      break;
    }
  }

  let bestSse = 1073741824, bestP0 = 0, bestP1 = 0;

  if (constant) {
    sMin[0] = r0; sMin[1] = g0; sMin[2] = b0; sMin[3] = a0;
    outer: for (let p0 = 0; p0 < 2; p0++) {
      for (let p1 = 0; p1 < 2; p1++) {
        for (let qi = 0; qi < 2; qi++) {
          const q = qi === 0 ? 0 : 7;
          const w = BC7_WEIGHTS_4[q], u = 64 - w;
          let sse = 0;
          for (let c = 0; c < 4; c++) {
            const v = sMin[c];
            const lo = clamp8((v & ~1) - 2), hi = clamp8((v & ~1) + 2);
            let bc = 1073741824, bx0 = p0, bx1 = p1;
            for (let x0 = lo | p0; x0 <= 255 && x0 <= hi + 1; x0 += 2) {
              for (let x1 = lo | p1; x1 <= 255 && x1 <= hi + 1; x1 += 2) {
                const df = v - ((u * x0 + w * x1 + 32) >> 6);
                const er = Math.imul(df, df);
                if (er < bc) { bc = er; bx0 = x0; bx1 = x1; }
              }
            }
            sPE0[c] = bx0;
            sPE1[c] = bx1;
            sse = (sse + (bc << 4)) | 0;
          }
          if (sse < bestSse) {
            bestSse = sse;
            bestP0 = p0;
            bestP1 = p1;
            for (let c = 0; c < 4; c++) { sBestE0[c] = sPE0[c]; sBestE1[c] = sPE1[c]; }
            for (let i = 0; i < 16; i++) sBestIdx[i] = q;
            if (sse === 0) break outer;
          }
        }
      }
    }
    packBC7Mode6Words(sBestE0, bestP0, sBestE1, bestP1, sBestIdx, out, offset);
    return out;
  }

  for (let c = 0; c < 4; c++) { sSum[c] = 0; sMin[c] = 255; sMax[c] = 0; }
  for (let i = 0; i < 16; i++) {
    const o = i << 2;
    for (let c = 0; c < 4; c++) {
      const v = rgba[o + c];
      sSum[c] = (sSum[c] + v) | 0;
      if (v < sMin[c]) sMin[c] = v;
      if (v > sMax[c]) sMax[c] = v;
    }
  }

  let maxSpanC = 0, maxSpan = -1;
  for (let c = 0; c < 4; c++) {
    const sp = sMax[c] - sMin[c];
    if (sp > maxSpan) { maxSpan = sp; maxSpanC = c; }
    const m4 = (sSum[c] + 2) >> 2;
    for (let i = 0; i < 16; i++) sDev[(i << 2) + c] = (rgba[(i << 2) + c] << 2) - m4;
  }

  for (let c = 0; c < 4; c++) sAxis[c] = 0;
  for (let i = 0; i < 16; i++) {
    const o = i << 2;
    const sgn = sDev[o + maxSpanC] >= 0 ? 1 : -1;
    for (let c = 0; c < 4; c++) sAxis[c] = (sAxis[c] + Math.imul(sgn, sDev[o + c])) | 0;
  }

  let maxCov = 0;
  for (let a = 0; a < 4; a++) {
    for (let b = a; b < 4; b++) {
      let s = 0;
      for (let i = 0; i < 16; i++) s = (s + Math.imul(sDev[(i << 2) + a], sDev[(i << 2) + b])) | 0;
      sCov[(a << 2) + b] = s;
      sCov[(b << 2) + a] = s;
      const av = s < 0 ? -s : s;
      if (av > maxCov) maxCov = av;
    }
  }
  while (maxCov > 4096) {
    for (let k = 0; k < 16; k++) sCov[k] >>= 1;
    maxCov >>= 1;
  }

  const normAxis = () => {
    let m = 0;
    for (let c = 0; c < 4; c++) {
      const av = sAxis[c] < 0 ? -sAxis[c] : sAxis[c];
      if (av > m) m = av;
    }
    while (m > 512) {
      for (let c = 0; c < 4; c++) sAxis[c] >>= 1;
      m >>= 1;
    }
  };
  normAxis();

  for (let iter = 0; iter < 4; iter++) {
    for (let a = 0; a < 4; a++) {
      let s = 0;
      for (let b = 0; b < 4; b++) s = (s + Math.imul(sCov[(a << 2) + b], sAxis[b])) | 0;
      sNext[a] = s;
    }
    if ((sNext[0] | sNext[1] | sNext[2] | sNext[3]) === 0) break;
    for (let c = 0; c < 4; c++) sAxis[c] = sNext[c];
    normAxis();
  }

  let minP = 1073741824, maxP = -1073741824, minI = 0, maxI = 0;
  for (let i = 0; i < 16; i++) {
    const o = i << 2;
    const p = (Math.imul(sAxis[0], rgba[o]) + Math.imul(sAxis[1], rgba[o + 1]) +
               Math.imul(sAxis[2], rgba[o + 2]) + Math.imul(sAxis[3], rgba[o + 3])) | 0;
    if (p < minP) { minP = p; minI = i; }
    if (p > maxP) { maxP = p; maxI = i; }
  }

  let winSse = 1073741824;
  for (let s = 0; s < 2; s++) {
    for (let c = 0; c < 4; c++) {
      if (s === 0) {
        const lo = sAxis[c] >= 0 ? sMin[c] : sMax[c];
        const hi = sAxis[c] >= 0 ? sMax[c] : sMin[c];
        const ins = Math.imul(sAxis[c] >= 0 ? 1 : -1, (sMax[c] - sMin[c]) >> 4);
        sC0[c] = clamp8(lo + ins);
        sC1[c] = clamp8(hi - ins);
      } else {
        sC0[c] = rgba[(minI << 2) + c];
        sC1[c] = rgba[(maxI << 2) + c];
      }
    }
    for (let iter = 0; iter < 2; iter++) {
      assignBC7Indices(rgba, sC0, sC1, sIdx);
      let suu = 0, suw = 0, sww = 0;
      for (let c = 0; c < 4; c++) { sRu[c] = 0; sRw[c] = 0; }
      for (let i = 0; i < 16; i++) {
        const w = BC7_WEIGHTS_4[sIdx[i]], u = 64 - w, o = i << 2;
        suu = (suu + Math.imul(u, u)) | 0;
        suw = (suw + Math.imul(u, w)) | 0;
        sww = (sww + Math.imul(w, w)) | 0;
        for (let c = 0; c < 4; c++) {
          const x = rgba[o + c];
          sRu[c] = (sRu[c] + (Math.imul(u, x) << 6)) | 0;
          sRw[c] = (sRw[c] + (Math.imul(w, x) << 6)) | 0;
        }
      }
      let maxR = 0;
      for (let c = 0; c < 4; c++) {
        if (sRu[c] > maxR) maxR = sRu[c];
        if (sRw[c] > maxR) maxR = sRw[c];
      }
      while ((suu | sww) > 4096 || maxR > 262144) {
        suu >>= 1;
        suw >>= 1;
        sww >>= 1;
        for (let c = 0; c < 4; c++) { sRu[c] >>= 1; sRw[c] >>= 1; }
        maxR >>= 1;
      }
      const det = (Math.imul(suu, sww) - Math.imul(suw, suw)) | 0;
      if (det <= 0) break;
      for (let c = 0; c < 4; c++) {
        sC0[c] = clamp8(divRound((Math.imul(sww, sRu[c]) - Math.imul(suw, sRw[c])) | 0, det));
        sC1[c] = clamp8(divRound((Math.imul(suu, sRw[c]) - Math.imul(suw, sRu[c])) | 0, det));
      }
    }
    const candSse = assignBC7Indices(rgba, sC0, sC1, sIdx);
    if (candSse < winSse) {
      winSse = candSse;
      for (let c = 0; c < 4; c++) { sWin0[c] = sC0[c]; sWin1[c] = sC1[c]; }
      for (let i = 0; i < 16; i++) sBaseIdx[i] = sIdx[i];
    }
  }

  for (let p0 = 0; p0 < 2; p0++) {
    for (let p1 = 0; p1 < 2; p1++) {
      for (let c = 0; c < 4; c++) {
        const b0_7 = sWin0[c] >> 1, b1_7 = sWin1[c] >> 1;
        let bestChErr = 1073741824, bestX0 = (b0_7 << 1) | p0, bestX1 = (b1_7 << 1) | p1;
        for (let d0 = -1; d0 <= 1; d0++) {
          const q0 = b0_7 + d0;
          if (q0 < 0 || q0 > 127) continue;
          const x0 = (q0 << 1) | p0;
          for (let d1 = -1; d1 <= 1; d1++) {
            const q1 = b1_7 + d1;
            if (q1 < 0 || q1 > 127) continue;
            const x1 = (q1 << 1) | p1;
            let chErr = 0;
            for (let i = 0; i < 16; i++) {
              const w = BC7_WEIGHTS_4[sBaseIdx[i]];
              const df = rgba[(i << 2) + c] - (((64 - w) * x0 + w * x1 + 32) >> 6);
              chErr = (chErr + Math.imul(df, df)) | 0;
            }
            if (chErr < bestChErr) { bestChErr = chErr; bestX0 = x0; bestX1 = x1; }
          }
        }
        sPE0[c] = bestX0;
        sPE1[c] = bestX1;
      }
      const sse = assignBC7Indices(rgba, sPE0, sPE1, sIdx);
      if (sse < bestSse) {
        bestSse = sse;
        bestP0 = p0;
        bestP1 = p1;
        for (let c = 0; c < 4; c++) { sBestE0[c] = sPE0[c]; sBestE1[c] = sPE1[c]; }
        for (let i = 0; i < 16; i++) sBestIdx[i] = sIdx[i];
      }
    }
  }

  packBC7Mode6Words(sBestE0, bestP0, sBestE1, bestP1, sBestIdx, out, offset);
  return out;
}

export function decodeBC7Block(block, offset = 0, out = new Uint8Array(64), outOffset = 0) {
  const w0 = readU32LE(block, offset);
  if ((w0 & 0x7f) !== 0x40) throw new RangeError('BC7 block is not mode 6');
  const w1 = readU32LE(block, offset + 4);
  const w2 = readU32LE(block, offset + 8);
  const w3 = readU32LE(block, offset + 12);

  const p0 = (w1 >>> 31) & 1;
  const p1 = w2 & 1;
  const r0 = (((w0 >>> 7) & 0x7f) << 1) | p0;
  const r1 = (((w0 >>> 14) & 0x7f) << 1) | p1;
  const g0 = (((w0 >>> 21) & 0x7f) << 1) | p0;
  const g1 = ((((w0 >>> 28) & 0x0f) | ((w1 & 0x07) << 4)) << 1) | p1;
  const b0 = (((w1 >>> 3) & 0x7f) << 1) | p0;
  const b1 = (((w1 >>> 10) & 0x7f) << 1) | p1;
  const a0 = (((w1 >>> 17) & 0x7f) << 1) | p0;
  const a1 = (((w1 >>> 24) & 0x7f) << 1) | p1;

  for (let i = 0; i < 16; i++) {
    const q = i === 0 ? ((w2 >>> 1) & 7) : i < 8 ? ((w2 >>> (i * 4)) & 15) : ((w3 >>> ((i - 8) * 4)) & 15);
    const w = BC7_WEIGHTS_4[q], u = 64 - w;
    const dst = outOffset + (i << 2);
    out[dst] = (u * r0 + w * r1 + 32) >> 6;
    out[dst + 1] = (u * g0 + w * g1 + 32) >> 6;
    out[dst + 2] = (u * b0 + w * b1 + 32) >> 6;
    out[dst + 3] = (u * a0 + w * a1 + 32) >> 6;
  }
  return out;
}

function gatherPlaneBlock(plane, width, height, bx, by, out16) {
  const x0 = bx * 4, y0 = by * 4;
  for (let y = 0; y < 4; y++) {
    const sy = y0 + y < height ? y0 + y : height - 1;
    const row = sy * width;
    for (let x = 0; x < 4; x++) {
      const sx = x0 + x < width ? x0 + x : width - 1;
      out16[y * 4 + x] = plane[row + sx];
    }
  }
}

function gatherRgbaBlock(rgba, width, height, bx, by, out64) {
  const x0 = bx * 4, y0 = by * 4;
  for (let y = 0; y < 4; y++) {
    const sy = y0 + y < height ? y0 + y : height - 1;
    const row = sy * width;
    for (let x = 0; x < 4; x++) {
      const sx = x0 + x < width ? x0 + x : width - 1;
      const src = (row + sx) * 4, dst = (y * 4 + x) * 4;
      out64[dst] = rgba[src];
      out64[dst + 1] = rgba[src + 1];
      out64[dst + 2] = rgba[src + 2];
      out64[dst + 3] = rgba[src + 3];
    }
  }
}

export function encodeBC4(plane, width, height, options = {}) {
  checkDimensions(width, height);
  const src = admitPlane8(plane, width, height, 'plane');
  const blocksX = Math.ceil(width / 4), blocksY = Math.ceil(height / 4);
  const rowBytes = options.bytesPerRow ?? alignedBytesPerRow(blocksX, BC4_BLOCK_BYTES, options.rowAlignment ?? 1);
  if (rowBytes < blocksX * BC4_BLOCK_BYTES) throw new RangeError('bytesPerRow smaller than packed row');
  const out = new Uint8Array(rowBytes * blocksY);
  for (let by = 0; by < blocksY; by++) {
    const rowOffset = by * rowBytes;
    for (let bx = 0; bx < blocksX; bx++) {
      gatherPlaneBlock(src, width, height, bx, by, scratchBlockA);
      encodeBC4Block(scratchBlockA, out, rowOffset + bx * BC4_BLOCK_BYTES);
    }
  }
  return out;
}

export function decodeBC4(blocks, width, height, options = {}) {
  checkDimensions(width, height);
  if (!(blocks instanceof Uint8Array)) throw new TypeError('blocks: Uint8Array expected');
  const blocksX = Math.ceil(width / 4), blocksY = Math.ceil(height / 4);
  const rowBytes = options.bytesPerRow ?? alignedBytesPerRow(blocksX, BC4_BLOCK_BYTES, options.rowAlignment ?? 1);
  if (blocks.length < rowBytes * blocksY) throw new RangeError('blocks buffer too small');
  const out = new Uint8Array(width * height);
  for (let by = 0; by < blocksY; by++) {
    const rowOffset = by * rowBytes, y0 = by * 4;
    for (let bx = 0; bx < blocksX; bx++) {
      decodeBC4Block(blocks, rowOffset + bx * BC4_BLOCK_BYTES, scratchBlockA, 0);
      const x0 = bx * 4;
      for (let y = 0; y < 4 && y0 + y < height; y++) {
        const dstRow = (y0 + y) * width;
        for (let x = 0; x < 4 && x0 + x < width; x++) out[dstRow + x0 + x] = scratchBlockA[y * 4 + x];
      }
    }
  }
  return out;
}

export function encodeBC5(uPlane, vPlane, width, height, options = {}) {
  checkDimensions(width, height);
  const uSrc = admitPlane8(uPlane, width, height, 'uPlane');
  const vSrc = admitPlane8(vPlane, width, height, 'vPlane');
  const blocksX = Math.ceil(width / 4), blocksY = Math.ceil(height / 4);
  const rowBytes = options.bytesPerRow ?? alignedBytesPerRow(blocksX, BC5_BLOCK_BYTES, options.rowAlignment ?? 1);
  if (rowBytes < blocksX * BC5_BLOCK_BYTES) throw new RangeError('bytesPerRow smaller than packed row');
  const out = new Uint8Array(rowBytes * blocksY);
  for (let by = 0; by < blocksY; by++) {
    const rowOffset = by * rowBytes;
    for (let bx = 0; bx < blocksX; bx++) {
      gatherPlaneBlock(uSrc, width, height, bx, by, scratchBlockA);
      gatherPlaneBlock(vSrc, width, height, bx, by, scratchBlockB);
      encodeBC5Block(scratchBlockA, scratchBlockB, out, rowOffset + bx * BC5_BLOCK_BYTES);
    }
  }
  return out;
}

export function decodeBC5(blocks, width, height, options = {}) {
  checkDimensions(width, height);
  if (!(blocks instanceof Uint8Array)) throw new TypeError('blocks: Uint8Array expected');
  const blocksX = Math.ceil(width / 4), blocksY = Math.ceil(height / 4);
  const rowBytes = options.bytesPerRow ?? alignedBytesPerRow(blocksX, BC5_BLOCK_BYTES, options.rowAlignment ?? 1);
  if (blocks.length < rowBytes * blocksY) throw new RangeError('blocks buffer too small');
  const u = new Uint8Array(width * height), v = new Uint8Array(width * height);
  for (let by = 0; by < blocksY; by++) {
    const rowOffset = by * rowBytes, y0 = by * 4;
    for (let bx = 0; bx < blocksX; bx++) {
      decodeBC5Block(blocks, rowOffset + bx * BC5_BLOCK_BYTES, scratchBlockA, scratchBlockB);
      const x0 = bx * 4;
      for (let y = 0; y < 4 && y0 + y < height; y++) {
        const dstRow = (y0 + y) * width;
        for (let x = 0; x < 4 && x0 + x < width; x++) {
          u[dstRow + x0 + x] = scratchBlockA[y * 4 + x];
          v[dstRow + x0 + x] = scratchBlockB[y * 4 + x];
        }
      }
    }
  }
  return {u, v};
}

export function encodeBC7(rgba, width, height, options = {}) {
  checkDimensions(width, height);
  const src = admitRgba8(rgba, width, height);
  const blocksX = Math.ceil(width / 4), blocksY = Math.ceil(height / 4);
  const rowBytes = options.bytesPerRow ?? alignedBytesPerRow(blocksX, BC7_BLOCK_BYTES, options.rowAlignment ?? 1);
  if (rowBytes < blocksX * BC7_BLOCK_BYTES) throw new RangeError('bytesPerRow smaller than packed row');
  const out = new Uint8Array(rowBytes * blocksY);
  for (let by = 0; by < blocksY; by++) {
    const rowOffset = by * rowBytes;
    for (let bx = 0; bx < blocksX; bx++) {
      gatherRgbaBlock(src, width, height, bx, by, scratchRgba64);
      encodeBC7Block(scratchRgba64, out, rowOffset + bx * BC7_BLOCK_BYTES);
    }
  }
  return out;
}

export function decodeBC7(blocks, width, height, options = {}) {
  checkDimensions(width, height);
  if (!(blocks instanceof Uint8Array)) throw new TypeError('blocks: Uint8Array expected');
  const blocksX = Math.ceil(width / 4), blocksY = Math.ceil(height / 4);
  const rowBytes = options.bytesPerRow ?? alignedBytesPerRow(blocksX, BC7_BLOCK_BYTES, options.rowAlignment ?? 1);
  if (blocks.length < rowBytes * blocksY) throw new RangeError('blocks buffer too small');
  const out = new Uint8Array(width * height * 4);
  for (let by = 0; by < blocksY; by++) {
    const rowOffset = by * rowBytes, y0 = by * 4;
    for (let bx = 0; bx < blocksX; bx++) {
      decodeBC7Block(blocks, rowOffset + bx * BC7_BLOCK_BYTES, scratchRgba64, 0);
      const x0 = bx * 4;
      for (let y = 0; y < 4 && y0 + y < height; y++) {
        const dstRow = (y0 + y) * width;
        for (let x = 0; x < 4 && x0 + x < width; x++) {
          const dst = (dstRow + x0 + x) * 4, src = (y * 4 + x) * 4;
          out[dst] = scratchRgba64[src];
          out[dst + 1] = scratchRgba64[src + 1];
          out[dst + 2] = scratchRgba64[src + 2];
          out[dst + 3] = scratchRgba64[src + 3];
        }
      }
    }
  }
  return out;
}

export function verifyBCHardwareDecode(sampledFloats, blocks, width, height, kind, decoded, options = {}) {
  checkDimensions(width, height);
  const channels = kind === 'bc4' ? 1 : kind === 'bc5' ? 2 : kind === 'bc7' ? 4 : 0;
  if (!channels) throw new RangeError(`Unknown BC format: ${kind}`);
  if (!(sampledFloats instanceof Float32Array || sampledFloats instanceof Float64Array))
    throw new TypeError('sampledFloats: Float32Array or Float64Array expected');
  if (sampledFloats.length !== width * height * channels)
    throw new RangeError(`sampledFloats: expected ${width * height * channels} values, got ${sampledFloats.length}`);

  const F32_EPS = 1e-6;
  const BC4_ABS_ERR = 1 / 65535;
  let maxHardwareDecodeDiff = 0;
  let maxExactDiff = 0;
  let maxFloatError = 0;
  let maxInterpolatedRelativeError = 0;
  let maxSpecExcess = 0;
  let specViolations = 0;

  if (kind === 'bc7') {
    for (let i = 0; i < width * height * 4; i++) {
      const f = sampledFloats[i];
      const refU8 = decoded[i];
      const refF = refU8 / 255;
      if (!Number.isFinite(f) || f < -F32_EPS || f > 1 + F32_EPS) {
        specViolations++;
        continue;
      }
      const hwU8 = Math.round(Math.max(0, Math.min(1, f)) * 255);
      const u8Diff = Math.abs(hwU8 - refU8);
      const fErr = Math.abs(f - refF);
      const bound = 1e-5;
      if (u8Diff > maxHardwareDecodeDiff) maxHardwareDecodeDiff = u8Diff;
      if (u8Diff > maxExactDiff) maxExactDiff = u8Diff;
      if (fErr > maxFloatError) maxFloatError = fErr;
      if (u8Diff > 0 || fErr > bound) {
        specViolations++;
        const excess = Math.max(0, fErr - bound);
        if (excess > maxSpecExcess) maxSpecExcess = excess;
      }
    }
  } else {
    const blockBytes = kind === 'bc4' ? BC4_BLOCK_BYTES : BC5_BLOCK_BYTES;
    const blocksX = Math.ceil(width / 4), blocksY = Math.ceil(height / 4);
    const rowBytes = options.bytesPerRow ?? alignedBytesPerRow(blocksX, blockBytes, options.rowAlignment ?? 1);
    if (!(blocks instanceof Uint8Array) || blocks.length < rowBytes * blocksY)
      throw new RangeError('blocks buffer too small');
    const palF = new Float64Array(8);
    const palU8 = new Uint8Array(8);
    for (let by = 0; by < blocksY; by++) {
      const rowOffset = by * rowBytes, y0 = by * 4;
      for (let bx = 0; bx < blocksX; bx++) {
        const blockBase = rowOffset + bx * blockBytes, x0 = bx * 4;
        for (let ch = 0; ch < channels; ch++) {
          const o = blockBase + ch * 8;
          const e0 = blocks[o], e1 = blocks[o + 1];
          const span = Math.abs(e0 - e1) / 255;
          const interpBound = BC4_ABS_ERR + 0.03 * span + F32_EPS;
          const exactBound = BC4_ABS_ERR + F32_EPS;
          bc4PaletteFloat(e0, e1, palF);
          bc4Palette(e0, e1, palU8);
          const lo24 = blocks[o + 2] | (blocks[o + 3] << 8) | (blocks[o + 4] << 16);
          const hi24 = blocks[o + 5] | (blocks[o + 6] << 8) | (blocks[o + 7] << 16);
          for (let y = 0; y < 4 && y0 + y < height; y++) {
            const pixRow = (y0 + y) * width;
            for (let x = 0; x < 4 && x0 + x < width; x++) {
              const ti = y * 4 + x;
              const k = ti < 8 ? ((lo24 >>> (ti * 3)) & 7) : ((hi24 >>> ((ti - 8) * 3)) & 7);
              const px = pixRow + x0 + x;
              const f = sampledFloats[px * channels + ch];
              if (!Number.isFinite(f) || f < -F32_EPS || f > 1 + F32_EPS) {
                specViolations++;
                continue;
              }
              const hwU8 = Math.round(Math.max(0, Math.min(1, f)) * 255);
              const refU8 = palU8[k];
              const refF = palF[k];
              const u8Diff = Math.abs(hwU8 - refU8);
              const fErr = Math.abs(f - refF);
              if (u8Diff > maxHardwareDecodeDiff) maxHardwareDecodeDiff = u8Diff;
              if (fErr > maxFloatError) maxFloatError = fErr;
              const isExact = k === 0 || k === 1 || (e0 <= e1 && (k === 6 || k === 7));
              if (isExact) {
                if (u8Diff > maxExactDiff) maxExactDiff = u8Diff;
                if (u8Diff > 0 || fErr > exactBound) {
                  specViolations++;
                  const excess = Math.max(0, fErr - exactBound);
                  if (excess > maxSpecExcess) maxSpecExcess = excess;
                }
              } else {
                if (span > 0) {
                  const rel = fErr / span;
                  if (rel > maxInterpolatedRelativeError) maxInterpolatedRelativeError = rel;
                }
                if (fErr > interpBound) {
                  specViolations++;
                  const excess = fErr - interpBound;
                  if (excess > maxSpecExcess) maxSpecExcess = excess;
                }
              }
            }
          }
        }
      }
    }
  }

  return {
    ok: specViolations === 0 && maxExactDiff === 0,
    maxHardwareDecodeDiff,
    maxExactDiff,
    maxFloatError: Number(maxFloatError.toFixed(6)),
    maxInterpolatedRelativeError: Number(maxInterpolatedRelativeError.toFixed(6)),
    maxSpecExcess: Number(maxSpecExcess.toFixed(6)),
    specViolations,
  };
}

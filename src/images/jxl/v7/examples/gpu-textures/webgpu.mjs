// SPDX-License-Identifier: MIT

import {BC4_BLOCK_BYTES, BC5_BLOCK_BYTES, BC7_BLOCK_BYTES, alignedBytesPerRow, unorm16To8} from './bc.mjs';

export const BC_FEATURE = 'texture-compression-bc';

export const BC_FORMATS = Object.freeze({
  bc4: {textureFormat: 'bc4-r-unorm', blockBytes: BC4_BLOCK_BYTES, entryPoint: 'pack_bc4'},
  bc5: {textureFormat: 'bc5-rg-unorm', blockBytes: BC5_BLOCK_BYTES, entryPoint: 'pack_bc5'},
  bc7: {textureFormat: 'bc7-rgba-unorm', srgbFormat: 'bc7-rgba-unorm-srgb', blockBytes: BC7_BLOCK_BYTES, entryPoint: 'pack_bc7'},
});

export const WGSL_SOURCE =   `struct Params {
  width: u32, height: u32, blocksX: u32, blocksY: u32,
  rowWords: u32, pad0: u32, pad1: u32, pad2: u32,
}
@group(0) @binding(0) var<uniform> p: Params;
@group(0) @binding(1) var<storage, read> src0: array<u32>;
@group(0) @binding(2) var<storage, read> src1: array<u32>;
@group(0) @binding(3) var<storage, read_write> dst: array<u32>;

const BIG = 1073741824;
const R8 = array<i32, 8>(0, 7, 1, 2, 3, 4, 5, 6);
const R6 = array<i32, 8>(0, 5, 1, 2, 3, 4, -1, -1);
const W4 = array<i32, 16>(0, 4, 9, 13, 17, 21, 26, 30, 34, 38, 43, 47, 51, 55, 60, 64);

var<private> gPal: array<i32, 8>;
var<private> gTex: array<i32, 16>;
var<private> gRgba: array<i32, 64>;
var<private> gSum: array<i32, 4>;
var<private> gMin: array<i32, 4>;
var<private> gMax: array<i32, 4>;
var<private> gDev: array<i32, 64>;
var<private> gAxis: array<i32, 4>;
var<private> gNext: array<i32, 4>;
var<private> gCov: array<i32, 16>;
var<private> gC0: array<i32, 4>;
var<private> gC1: array<i32, 4>;
var<private> gWin0: array<i32, 4>;
var<private> gWin1: array<i32, 4>;
var<private> gPE0: array<i32, 4>;
var<private> gPE1: array<i32, 4>;
var<private> gBest0: array<i32, 4>;
var<private> gBest1: array<i32, 4>;
var<private> gRu: array<i32, 4>;
var<private> gRw: array<i32, 4>;
var<private> gIdx: array<i32, 16>;
var<private> gBase: array<i32, 16>;
var<private> gBestI: array<i32, 16>;

fn clamp8(v: i32) -> i32 { return clamp(v, 0, 255); }
fn divRound(num: i32, den: i32) -> i32 {
  let h = den >> 1u;
  if (num >= 0) { return (num + h) / den; }
  return -((-num + h) / den);
}
fn readByte(plane: u32, idx: u32) -> i32 {
  let sh = (idx & 3u) * 8u;
  if (plane == 0u) { return i32((src0[idx >> 2u] >> sh) & 255u); }
  return i32((src1[idx >> 2u] >> sh) & 255u);
}
fn fillPal(e0: i32, e1: i32) {
  gPal[0] = e0; gPal[1] = e1;
  if (e0 > e1) {
    for (var j = 1; j <= 6; j++) { gPal[u32(j + 1)] = ((7 - j) * e0 + j * e1 + 3) / 7; }
  } else {
    for (var j = 1; j <= 4; j++) { gPal[u32(j + 1)] = ((5 - j) * e0 + j * e1 + 2) / 5; }
    gPal[6] = 0; gPal[7] = 255;
  }
}
fn bc4Near(x: i32) -> u32 {
  var bk = 0u; var be = BIG;
  for (var k = 0u; k < 8u; k++) {
    let d = x - gPal[k]; let e = d * d;
    if (e < be) { be = e; bk = k; }
  }
  return bk;
}
fn bc4Sse(e0: i32, e1: i32) -> i32 {
  fillPal(e0, e1);
  var sse = 0;
  for (var i = 0u; i < 16u; i++) { let x = gTex[i]; let d = x - gPal[bc4Near(x)]; sse += d * d; }
  return sse;
}
fn bc4Fit(c0: i32, c1: i32, steps: i32) -> vec2i {
  fillPal(c0, c1);
  var saa = 0; var sab = 0; var sbb = 0; var sax = 0; var sbx = 0;
  for (var i = 0u; i < 16u; i++) {
    let x = gTex[i]; let bk = bc4Near(x);
    let b = select(R6[bk], R8[bk], steps == 7);
    if (b < 0) { continue; }
    let a = steps - b;
    saa += a * a; sab += a * b; sbb += b * b; sax += a * x; sbx += b * x;
  }
  let det = saa * sbb - sab * sab;
  if (det <= 0) { return vec2i(-1, -1); }
  let rax = steps * sax; let rbx = steps * sbx;
  var n0 = clamp8(divRound(sbb * rax - sab * rbx, det));
  var n1 = clamp8(divRound(saa * rbx - sab * rax, det));
  if (steps == 7) {
    if (n0 < n1) { let t = n0; n0 = n1; n1 = t; }
    if (n0 == n1) { if (n0 < 255) { n0 += 1; } else { n1 -= 1; } }
  } else if (n0 > n1) { let t = n0; n0 = n1; n1 = t; }
  return vec2i(n0, n1);
}
fn encodeBC4Current() -> vec2u {
  var vmin = 255; var vmax = 0;
  for (var i = 0u; i < 16u; i++) {
    let v = gTex[i];
    if (v < vmin) { vmin = v; }
    if (v > vmax) { vmax = v; }
  }
  if (vmin == vmax) { let u = u32(vmin); return vec2u(u | (u << 8u), 0u); }
  var b0 = vmax; var b1 = vmin; var bSse = bc4Sse(b0, b1);
  let span = vmax - vmin;
  for (var s = 0u; s < 2u; s++) {
    let ins = select(0, span >> 3u, s == 1u);
    var c0 = clamp8(vmax - ins); var c1 = clamp8(vmin + ins);
    if (c0 <= c1) { if (c0 < 255) { c0 = c1 + 1; } else { c1 = c0 - 1; } }
    let e = bc4Sse(c0, c1);
    if (e < bSse) { bSse = e; b0 = c0; b1 = c1; }
    for (var it = 0u; it < 2u; it++) {
      let nx = bc4Fit(c0, c1, 7);
      if (nx.x < 0) { break; }
      let le = bc4Sse(nx.x, nx.y);
      if (le < bSse) { bSse = le; b0 = nx.x; b1 = nx.y; }
      if (nx.x == c0 && nx.y == c1) { break; }
      c0 = nx.x; c1 = nx.y;
    }
  }
  if (vmin <= 36 || vmax >= 219) {
    for (var ti = 0u; ti < 2u; ti++) {
      let thr = select(1, 12, ti == 1u);
      var imin = 256; var imax = -1;
      for (var i = 0u; i < 16u; i++) {
        let v = gTex[i];
        if (v >= thr && v <= 255 - thr) {
          if (v < imin) { imin = v; }
          if (v > imax) { imax = v; }
        }
      }
      if (imin <= imax) {
        let e6 = bc4Sse(imin, imax);
        if (e6 < bSse) { bSse = e6; b0 = imin; b1 = imax; }
        let nx = bc4Fit(imin, imax, 5);
        if (nx.x >= 0) {
          let le = bc4Sse(nx.x, nx.y);
          if (le < bSse) { bSse = le; b0 = nx.x; b1 = nx.y; }
        }
      }
    }
  }
  let m0 = b0; let m1 = b1;
  for (var d0 = -2; d0 <= 2; d0++) {
    for (var d1 = -2; d1 <= 2; d1++) {
      if (d0 == 0 && d1 == 0) { continue; }
      let c0 = clamp8(m0 + d0); let c1 = clamp8(m1 + d1);
      let pe = bc4Sse(c0, c1);
      if (pe < bSse) { bSse = pe; b0 = c0; b1 = c1; }
    }
  }
  let ax = array<vec2i, 4>(vec2i(-4, 0), vec2i(4, 0), vec2i(0, -4), vec2i(0, 4));
  for (var a = 0u; a < 4u; a++) {
    let c0 = clamp8(m0 + ax[a].x); let c1 = clamp8(m1 + ax[a].y);
    let ae = bc4Sse(c0, c1);
    if (ae < bSse) { bSse = ae; b0 = c0; b1 = c1; }
  }
  fillPal(b0, b1);
  var lo24 = 0u; var hi24 = 0u;
  for (var i = 0u; i < 16u; i++) {
    let bk = bc4Near(gTex[i]);
    if (i < 8u) { lo24 |= bk << (i * 3u); } else { hi24 |= bk << ((i - 8u) * 3u); }
  }
  return vec2u(u32(b0) | (u32(b1) << 8u) | ((lo24 & 65535u) << 16u), (lo24 >> 16u) | (hi24 << 8u));
}
fn loadPlane(plane: u32, bx: u32, by: u32) {
  let x0 = bx * 4u; let y0 = by * 4u;
  for (var y = 0u; y < 4u; y++) {
    let row = min(y0 + y, p.height - 1u) * p.width;
    for (var x = 0u; x < 4u; x++) { gTex[y * 4u + x] = readByte(plane, row + min(x0 + x, p.width - 1u)); }
  }
}
fn assignBC7(e00: i32, e01: i32, e02: i32, e03: i32, e10: i32, e11: i32, e12: i32, e13: i32) -> i32 {
  var total = 0;
  for (var i = 0u; i < 16u; i++) {
    let o = i * 4u;
    let r = gRgba[o]; let g = gRgba[o + 1u]; let b = gRgba[o + 2u]; let a = gRgba[o + 3u];
    var bq = 0; var be = BIG;
    for (var q = 0u; q < 16u; q++) {
      let w = W4[q]; let u = 64 - w;
      let dr = r - ((u * e00 + w * e10 + 32) >> 6u);
      let dg = g - ((u * e01 + w * e11 + 32) >> 6u);
      let db = b - ((u * e02 + w * e12 + 32) >> 6u);
      let da = a - ((u * e03 + w * e13 + 32) >> 6u);
      let err = dr * dr + dg * dg + db * db + da * da;
      if (err < be) { be = err; bq = i32(q); }
    }
    gIdx[i] = bq; total += be;
  }
  return total;
}
fn packBC7(p0: i32, p1: i32) -> vec4u {
  let flip = (gBestI[0] & 8) != 0;
  let cP0 = u32(select(p0, p1, flip)); let cP1 = u32(select(p1, p0, flip));
  let r0 = u32(select(gBest0[0], gBest1[0], flip)) >> 1u;
  let r1 = u32(select(gBest1[0], gBest0[0], flip)) >> 1u;
  let g0 = u32(select(gBest0[1], gBest1[1], flip)) >> 1u;
  let g1 = u32(select(gBest1[1], gBest0[1], flip)) >> 1u;
  let b0 = u32(select(gBest0[2], gBest1[2], flip)) >> 1u;
  let b1 = u32(select(gBest1[2], gBest0[2], flip)) >> 1u;
  let a0 = u32(select(gBest0[3], gBest1[3], flip)) >> 1u;
  let a1 = u32(select(gBest1[3], gBest0[3], flip)) >> 1u;
  let q0 = u32(select(gBestI[0], 15 - gBestI[0], flip));
  var w2 = cP1 | ((q0 & 7u) << 1u);
  for (var i = 1u; i < 8u; i++) { w2 |= (u32(select(gBestI[i], 15 - gBestI[i], flip)) & 15u) << (i * 4u); }
  var w3 = 0u;
  for (var i = 8u; i < 16u; i++) { w3 |= (u32(select(gBestI[i], 15 - gBestI[i], flip)) & 15u) << ((i - 8u) * 4u); }
  let w0 = 64u | (r0 << 7u) | (r1 << 14u) | (g0 << 21u) | ((g1 & 15u) << 28u);
  let w1 = (g1 >> 4u) | (b0 << 3u) | (b1 << 10u) | (a0 << 17u) | (a1 << 24u) | (cP0 << 31u);
  return vec4u(w0, w1, w2, w3);
}
fn normAxis() {
  var m = 0;
  for (var c = 0u; c < 4u; c++) { let av = abs(gAxis[c]); if (av > m) { m = av; } }
  loop {
    if (m <= 512) { break; }
    for (var c = 0u; c < 4u; c++) { gAxis[c] = gAxis[c] >> 1u; }
    m = m >> 1u;
  }
}
fn encodeBC7Current() -> vec4u {
  let r0 = gRgba[0]; let g0 = gRgba[1]; let b0 = gRgba[2]; let a0 = gRgba[3];
  var flat = true;
  for (var i = 4u; i < 64u; i += 4u) {
    if (gRgba[i] != r0 || gRgba[i + 1u] != g0 || gRgba[i + 2u] != b0 || gRgba[i + 3u] != a0) { flat = false; break; }
  }
  var bestSse = BIG; var bestP0 = 0; var bestP1 = 0;
  if (flat) {
    gMin[0] = r0; gMin[1] = g0; gMin[2] = b0; gMin[3] = a0;
    for (var p0 = 0; p0 < 2; p0++) {
      for (var p1 = 0; p1 < 2; p1++) {
        for (var qi = 0u; qi < 2u; qi++) {
          let q = select(0, 7, qi == 1u); let w = W4[u32(q)]; let u = 64 - w;
          var sse = 0;
          for (var c = 0u; c < 4u; c++) {
            let v = gMin[c]; let ev = (v >> 1u) << 1u;
            let lo = clamp8(ev - 2); let hi = clamp8(ev + 2);
            var bc = BIG; var bx0 = p0; var bx1 = p1;
            for (var x0 = lo | p0; x0 <= 255 && x0 <= hi + 1; x0 += 2) {
              for (var x1 = lo | p1; x1 <= 255 && x1 <= hi + 1; x1 += 2) {
                let df = v - ((u * x0 + w * x1 + 32) >> 6u); let er = df * df;
                if (er < bc) { bc = er; bx0 = x0; bx1 = x1; }
              }
            }
            gPE0[c] = bx0; gPE1[c] = bx1; sse += bc << 4u;
          }
          if (sse < bestSse) {
            bestSse = sse; bestP0 = p0; bestP1 = p1;
            for (var c = 0u; c < 4u; c++) { gBest0[c] = gPE0[c]; gBest1[c] = gPE1[c]; }
            for (var i = 0u; i < 16u; i++) { gBestI[i] = q; }
          }
        }
      }
    }
    return packBC7(bestP0, bestP1);
  }
  for (var c = 0u; c < 4u; c++) { gSum[c] = 0; gMin[c] = 255; gMax[c] = 0; }
  for (var i = 0u; i < 16u; i++) {
    let o = i * 4u;
    for (var c = 0u; c < 4u; c++) {
      let v = gRgba[o + c]; gSum[c] += v;
      if (v < gMin[c]) { gMin[c] = v; }
      if (v > gMax[c]) { gMax[c] = v; }
    }
  }
  var maxC = 0u; var maxSp = -1;
  for (var c = 0u; c < 4u; c++) {
    let sp = gMax[c] - gMin[c];
    if (sp > maxSp) { maxSp = sp; maxC = c; }
    let m4 = (gSum[c] + 2) >> 2u;
    for (var i = 0u; i < 16u; i++) { gDev[i * 4u + c] = (gRgba[i * 4u + c] << 2u) - m4; }
  }
  for (var c = 0u; c < 4u; c++) { gAxis[c] = 0; }
  for (var i = 0u; i < 16u; i++) {
    let o = i * 4u; let sgn = select(-1, 1, gDev[o + maxC] >= 0);
    for (var c = 0u; c < 4u; c++) { gAxis[c] += sgn * gDev[o + c]; }
  }
  var maxCov = 0;
  for (var a = 0u; a < 4u; a++) {
    for (var b = a; b < 4u; b++) {
      var s = 0;
      for (var i = 0u; i < 16u; i++) { s += gDev[i * 4u + a] * gDev[i * 4u + b]; }
      gCov[a * 4u + b] = s; gCov[b * 4u + a] = s;
      let av = abs(s); if (av > maxCov) { maxCov = av; }
    }
  }
  loop {
    if (maxCov <= 4096) { break; }
    for (var k = 0u; k < 16u; k++) { gCov[k] = gCov[k] >> 1u; }
    maxCov = maxCov >> 1u;
  }
  normAxis();
  for (var it = 0u; it < 4u; it++) {
    for (var a = 0u; a < 4u; a++) {
      var s = 0;
      for (var b = 0u; b < 4u; b++) { s += gCov[a * 4u + b] * gAxis[b]; }
      gNext[a] = s;
    }
    if ((gNext[0] | gNext[1] | gNext[2] | gNext[3]) == 0) { break; }
    for (var c = 0u; c < 4u; c++) { gAxis[c] = gNext[c]; }
    normAxis();
  }
  var minP = BIG; var maxP = -BIG; var minI = 0u; var maxI = 0u;
  for (var i = 0u; i < 16u; i++) {
    let o = i * 4u;
    let pr = gAxis[0] * gRgba[o] + gAxis[1] * gRgba[o + 1u] + gAxis[2] * gRgba[o + 2u] + gAxis[3] * gRgba[o + 3u];
    if (pr < minP) { minP = pr; minI = i; }
    if (pr > maxP) { maxP = pr; maxI = i; }
  }
  var winSse = BIG;
  for (var s = 0u; s < 2u; s++) {
    for (var c = 0u; c < 4u; c++) {
      if (s == 0u) {
        let pos = gAxis[c] >= 0;
        let lo = select(gMax[c], gMin[c], pos); let hi = select(gMin[c], gMax[c], pos);
        let ins = select(-1, 1, pos) * ((gMax[c] - gMin[c]) >> 4u);
        gC0[c] = clamp8(lo + ins); gC1[c] = clamp8(hi - ins);
      } else { gC0[c] = gRgba[minI * 4u + c]; gC1[c] = gRgba[maxI * 4u + c]; }
    }
    for (var it = 0u; it < 2u; it++) {
      let _u = assignBC7(gC0[0], gC0[1], gC0[2], gC0[3], gC1[0], gC1[1], gC1[2], gC1[3]);
      var suu = 0; var suw = 0; var sww = 0;
      for (var c = 0u; c < 4u; c++) { gRu[c] = 0; gRw[c] = 0; }
      for (var i = 0u; i < 16u; i++) {
        let w = W4[u32(gIdx[i])]; let u = 64 - w; let o = i * 4u;
        suu += u * u; suw += u * w; sww += w * w;
        for (var c = 0u; c < 4u; c++) { let x = gRgba[o + c]; gRu[c] += (u * x) << 6u; gRw[c] += (w * x) << 6u; }
      }
      var maxR = 0;
      for (var c = 0u; c < 4u; c++) { if (gRu[c] > maxR) { maxR = gRu[c]; } if (gRw[c] > maxR) { maxR = gRw[c]; } }
      loop {
        if ((suu | sww) <= 4096 && maxR <= 262144) { break; }
        suu = suu >> 1u; suw = suw >> 1u; sww = sww >> 1u;
        for (var c = 0u; c < 4u; c++) { gRu[c] = gRu[c] >> 1u; gRw[c] = gRw[c] >> 1u; }
        maxR = maxR >> 1u;
      }
      let det = suu * sww - suw * suw;
      if (det <= 0) { break; }
      for (var c = 0u; c < 4u; c++) {
        gC0[c] = clamp8(divRound(sww * gRu[c] - suw * gRw[c], det));
        gC1[c] = clamp8(divRound(suu * gRw[c] - suw * gRu[c], det));
      }
    }
    let cs = assignBC7(gC0[0], gC0[1], gC0[2], gC0[3], gC1[0], gC1[1], gC1[2], gC1[3]);
    if (cs < winSse) {
      winSse = cs;
      for (var c = 0u; c < 4u; c++) { gWin0[c] = gC0[c]; gWin1[c] = gC1[c]; }
      for (var i = 0u; i < 16u; i++) { gBase[i] = gIdx[i]; }
    }
  }
  for (var p0 = 0; p0 < 2; p0++) {
    for (var p1 = 0; p1 < 2; p1++) {
      for (var c = 0u; c < 4u; c++) {
        let b0 = gWin0[c] >> 1u; let b1 = gWin1[c] >> 1u;
        var bErr = BIG; var bx0 = (b0 << 1u) | p0; var bx1 = (b1 << 1u) | p1;
        for (var d0 = -1; d0 <= 1; d0++) {
          let q0 = b0 + d0; if (q0 < 0 || q0 > 127) { continue; }
          let x0 = (q0 << 1u) | p0;
          for (var d1 = -1; d1 <= 1; d1++) {
            let q1 = b1 + d1; if (q1 < 0 || q1 > 127) { continue; }
            let x1 = (q1 << 1u) | p1;
            var ce = 0;
            for (var i = 0u; i < 16u; i++) {
              let w = W4[u32(gBase[i])];
              let df = gRgba[i * 4u + c] - (((64 - w) * x0 + w * x1 + 32) >> 6u);
              ce += df * df;
            }
            if (ce < bErr) { bErr = ce; bx0 = x0; bx1 = x1; }
          }
        }
        gPE0[c] = bx0; gPE1[c] = bx1;
      }
      let sse = assignBC7(gPE0[0], gPE0[1], gPE0[2], gPE0[3], gPE1[0], gPE1[1], gPE1[2], gPE1[3]);
      if (sse < bestSse) {
        bestSse = sse; bestP0 = p0; bestP1 = p1;
        for (var c = 0u; c < 4u; c++) { gBest0[c] = gPE0[c]; gBest1[c] = gPE1[c]; }
        for (var i = 0u; i < 16u; i++) { gBestI[i] = gIdx[i]; }
      }
    }
  }
  return packBC7(bestP0, bestP1);
}
@compute @workgroup_size(8, 8, 1)
fn pack_bc4(@builtin(global_invocation_id) gid: vec3u) {
  let bx = gid.x; let by = gid.y;
  if (bx >= p.blocksX || by >= p.blocksY) { return; }
  loadPlane(0u, bx, by);
  let w = encodeBC4Current();
  let at = by * p.rowWords + bx * 2u;
  dst[at] = w.x; dst[at + 1u] = w.y;
}
@compute @workgroup_size(8, 8, 1)
fn pack_bc5(@builtin(global_invocation_id) gid: vec3u) {
  let bx = gid.x; let by = gid.y;
  if (bx >= p.blocksX || by >= p.blocksY) { return; }
  loadPlane(0u, bx, by); let uw = encodeBC4Current();
  loadPlane(1u, bx, by); let vw = encodeBC4Current();
  let at = by * p.rowWords + bx * 4u;
  dst[at] = uw.x; dst[at + 1u] = uw.y; dst[at + 2u] = vw.x; dst[at + 3u] = vw.y;
}
@compute @workgroup_size(8, 8, 1)
fn pack_bc7(@builtin(global_invocation_id) gid: vec3u) {
  let bx = gid.x; let by = gid.y;
  if (bx >= p.blocksX || by >= p.blocksY) { return; }
  let x0 = bx * 4u; let y0 = by * 4u;
  for (var y = 0u; y < 4u; y++) {
    let row = min(y0 + y, p.height - 1u) * p.width;
    for (var x = 0u; x < 4u; x++) {
      let px = src0[row + min(x0 + x, p.width - 1u)];
      let o = (y * 4u + x) * 4u;
      gRgba[o] = i32(px & 255u); gRgba[o + 1u] = i32((px >> 8u) & 255u);
      gRgba[o + 2u] = i32((px >> 16u) & 255u); gRgba[o + 3u] = i32((px >> 24u) & 255u);
    }
  }
  let w = encodeBC7Current();
  let at = by * p.rowWords + bx * 4u;
  dst[at] = w.x; dst[at + 1u] = w.y; dst[at + 2u] = w.z; dst[at + 3u] = w.w;
}
`;

export function supportsBC(target) {
  return Boolean(target?.features?.has?.(BC_FEATURE));
}

export function requireBC(target) {
  if (!supportsBC(target)) {
    throw Object.assign(new Error('WebGPU texture-compression-bc feature is required'), {code: 'BC_UNSUPPORTED'});
  }
}

export function packLayout(kind, width, height) {
  const spec = BC_FORMATS[kind];
  if (!spec) throw new RangeError(`Unknown BC format: ${kind}`);
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0)
    throw new RangeError('width and height must be positive integers');
  const blocksX = Math.ceil(width / 4);
  const blocksY = Math.ceil(height / 4);
  const physicalWidth = blocksX * 4;
  const physicalHeight = blocksY * 4;
  const tightBytesPerRow = blocksX * spec.blockBytes;
  const bytesPerRow = alignedBytesPerRow(blocksX, spec.blockBytes, 256);
  const bufferBytes = bytesPerRow * blocksY;
  return {
    kind,
    width,
    height,
    blocksX,
    blocksY,
    physicalWidth,
    physicalHeight,
    blockBytes: spec.blockBytes,
    tightBytesPerRow,
    bytesPerRow,
    rowWords: bytesPerRow >>> 2,
    bufferBytes,
    workgroupsX: Math.ceil(blocksX / 8),
    workgroupsY: Math.ceil(blocksY / 8),
  };
}

export function stripRowPadding(padded, layout) {
  if (layout.bytesPerRow === layout.tightBytesPerRow) return padded.slice(0, layout.tightBytesPerRow * layout.blocksY);
  const out = new Uint8Array(layout.tightBytesPerRow * layout.blocksY);
  for (let by = 0; by < layout.blocksY; by++) {
    const srcAt = by * layout.bytesPerRow;
    out.set(padded.subarray(srcAt, srcAt + layout.tightBytesPerRow), by * layout.tightBytesPerRow);
  }
  return out;
}

function uploadBytes(device, bytes) {
  const src = bytes instanceof Uint16Array ? unorm16To8(bytes) : bytes;
  const paddedLen = Math.max(4, Math.ceil(src.byteLength / 4) * 4);
  const buffer = device.createBuffer({
    size: paddedLen,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
  });
  if (src.byteLength === paddedLen) {
    device.queue.writeBuffer(buffer, 0, src);
  } else {
    const tmp = new Uint8Array(paddedLen);
    tmp.set(src);
    device.queue.writeBuffer(buffer, 0, tmp);
  }
  return buffer;
}

export function createBCPacker(device) {
  if (!device || typeof device.createShaderModule !== 'function')
    throw new TypeError('device: GPUDevice expected');

  const shaderModule = device.createShaderModule({code: WGSL_SOURCE});
  const bindGroupLayout = device.createBindGroupLayout({
    entries: [
      {binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: {type: 'uniform'}},
      {binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: {type: 'read-only-storage'}},
      {binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: {type: 'read-only-storage'}},
      {binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: {type: 'storage'}},
    ],
  });
  const pipelineLayout = device.createPipelineLayout({bindGroupLayouts: [bindGroupLayout]});
  const pipelines = new Map();
  const emptyBuffer = device.createBuffer({size: 4, usage: GPUBufferUsage.STORAGE});

  function getPipeline(kind) {
    let pipe = pipelines.get(kind);
    if (!pipe) {
      pipe = device.createComputePipeline({
        layout: pipelineLayout,
        compute: {module: shaderModule, entryPoint: BC_FORMATS[kind].entryPoint},
      });
      pipelines.set(kind, pipe);
    }
    return pipe;
  }

  function dispatchToBuffer(kind, plane0, plane1, width, height, extraUsage = 0) {
    const layout = packLayout(kind, width, height);
    if (layout.workgroupsX > 65535 || layout.workgroupsY > 65535)
      throw new RangeError('Dimensions exceed WebGPU compute dispatch limit');
    const uniformData = new Uint32Array([
      layout.width, layout.height, layout.blocksX, layout.blocksY, layout.rowWords, 0, 0, 0,
    ]);
    const uniformBuffer = device.createBuffer({
      size: 32,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(uniformBuffer, 0, uniformData);

    const srcBuf0 = uploadBytes(device, plane0);
    const srcBuf1 = plane1 ? uploadBytes(device, plane1) : null;
    const blockBuffer = device.createBuffer({
      size: layout.bufferBytes,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | extraUsage,
    });

    const bindGroup = device.createBindGroup({
      layout: bindGroupLayout,
      entries: [
        {binding: 0, resource: {buffer: uniformBuffer}},
        {binding: 1, resource: {buffer: srcBuf0}},
        {binding: 2, resource: {buffer: srcBuf1 ?? emptyBuffer}},
        {binding: 3, resource: {buffer: blockBuffer}},
      ],
    });

    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(getPipeline(kind));
    pass.setBindGroup(0, bindGroup);
    pass.dispatchWorkgroups(layout.workgroupsX, layout.workgroupsY, 1);
    pass.end();

    const releaseInputs = () => {
      uniformBuffer.destroy();
      srcBuf0.destroy();
      srcBuf1?.destroy();
    };
    return {encoder, blockBuffer, layout, releaseInputs};
  }

  async function readBufferBytes(kind, plane0, plane1, width, height) {
    const {encoder, blockBuffer, layout, releaseInputs} = dispatchToBuffer(kind, plane0, plane1, width, height);
    const readback = device.createBuffer({
      size: layout.bufferBytes,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
    encoder.copyBufferToBuffer(blockBuffer, 0, readback, 0, layout.bufferBytes);
    device.queue.submit([encoder.finish()]);
    releaseInputs();
    blockBuffer.destroy();
    try {
      await readback.mapAsync(GPUMapMode.READ);
      const padded = new Uint8Array(readback.getMappedRange()).slice();
      readback.unmap();
      return {padded, blocks: stripRowPadding(padded, layout), layout};
    } finally {
      readback.destroy();
    }
  }

  function packTexture(kind, plane0, plane1, width, height, options = {}) {
    requireBC(device);
    const spec = BC_FORMATS[kind];
    const format = kind === 'bc7' && options.srgb ? spec.srgbFormat : spec.textureFormat;
    const usage = options.usage ?? GPUTextureUsage.TEXTURE_BINDING;
    const {encoder, blockBuffer, layout, releaseInputs} = dispatchToBuffer(kind, plane0, plane1, width, height);
    const texture = device.createTexture({
      size: {width: layout.physicalWidth, height: layout.physicalHeight, depthOrArrayLayers: 1},
      format,
      usage: usage | GPUTextureUsage.COPY_DST,
    });
    encoder.copyBufferToTexture(
      {buffer: blockBuffer, offset: 0, bytesPerRow: layout.bytesPerRow, rowsPerImage: layout.blocksY},
      {texture},
      {width: layout.physicalWidth, height: layout.physicalHeight, depthOrArrayLayers: 1}
    );
    device.queue.submit([encoder.finish()]);
    releaseInputs();
    blockBuffer.destroy();
    return {texture, format, layout};
  }

  return {
    packBC4: (plane, width, height, options) => packTexture('bc4', plane, null, width, height, options),
    packBC5: (uPlane, vPlane, width, height, options) => packTexture('bc5', uPlane, vPlane, width, height, options),
    packBC7: (rgba, width, height, options) => packTexture('bc7', rgba, null, width, height, options),
    packBC4Buffer: (plane, width, height) => readBufferBytes('bc4', plane, null, width, height),
    packBC5Buffer: (uPlane, vPlane, width, height) => readBufferBytes('bc5', uPlane, vPlane, width, height),
    packBC7Buffer: (rgba, width, height) => readBufferBytes('bc7', rgba, null, width, height),
    destroy() {
      emptyBuffer.destroy();
    },
  };
}

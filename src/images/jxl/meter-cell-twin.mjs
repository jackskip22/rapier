// SPDX-License-Identifier: MIT
import {planPyramid25, bandCurvesOf, exactLog2, exactExp2} from './unified-meter.mjs';

const log2 = x => x > 0 && x < Infinity ? exactLog2(x) : Math.log2(x);
const pow = (x, q) => x > 0 && x < Infinity ? exactExp2(q * exactLog2(x)) : x ** q;

const RGB2DKL0 = [0.23320121074479758, 0.7288307890491413, 0.0889958693406463];
const RGB2DKL = [RGB2DKL0, [0.12762077123680748, -0.08706808759459367, -0.03677739061602718],
  [-0.21482250859101304, -0.6262536922063917, 0.8514033269512837]];
const PU_K = [0.01854402167877106, 0.03416694194322773, 0.05633176393657594, 0.08310853927786038,
  0.10971929421192511, 0.12961803070952713, 0.13702281648422548];
const MCS = 0.16014112700938743;
const PU_H = /* @__PURE__ */ Float64Array.from([...PU_K, ...PU_K.slice(0, 6).reverse()]);
const PU_H16 = /* @__PURE__ */ Float64Array.from(PU_H, v => v * (1 / 65536));
const PU_V = /* @__PURE__ */ Float64Array.from(PU_H, v => v * MCS);
const XCM = [0.8769089458834433, 0.01604034463545801, 0.05012429937984367, 5.919844938912757, 1.269329944731316,
  0.15181155885781344, 14.043563899807165, 0.49821121962186676, 0.697692072309742];
const MASK_P = 2.264355182647705, MASK_Q = [1.302622675895691, 2.8885908126831055, 3.6807713508605957];
const EPS_MASK_Q = [3.0682208759891406e-7, 3.6061678448558755e-15, 3.945874295190332e-19];
const D_MAX = 366.6447430102025, LMIN = -7.643856189774724, LINV = 1.4810165753861086, ASYM = 0.45;
const EPS = 1e-5, EPS_SQRT = 0.0031622776601683794, EPS_025 = 0.05623413251903491;
const BANDS = 4, GQ = 12, CQ = 16, CMAX = (1 << 23) - 1, INV65536 = 1 / 65536;
const lin = Array.from({length: 256}, (_, i) => { const v = i / 255; return v > 0.04045 ? pow((v + 0.055) / 1.055, 2.4) : v / 12.92; });
const lum = lin.map(l => (200 - 0.2) * l + 0.2 + (250 / Math.PI) * 0.005);

export const TWIN_TABLES = (() => {
  const dkl = [0, 1, 2].map(ch => {
    const t = new Int32Array(768), bias = ch ? [349526, 349525, 349525] : [0, 0, 0];
    for (let c = 0; c < 3; c++) for (let v = 0; v < 256; v++) t[c * 256 + v] = Math.round(RGB2DKL[ch][c] * lum[v] * (1 << GQ)) + bias[c];
    return t;
  });
  const logm = new Int32Array(256).map((_, m) => Math.round(256 * log2(1 + m / 256)));
  const expf = new Int32Array(256).map((_, f) => Math.round(32768 * exactExp2(f / 256)));
  const soft = new Int32Array(4097).map((_, x) => Math.round(256 * log2(1 + exactExp2(-x / 256))));
  const asym = new Int32Array(1025).map((_, r) => { const rt = r / 1024; return Math.round(256 * log2(1 - ASYM * (1 - rt * rt))); });
  return {dkl, logm, expf, soft, asym, p: Math.round(MASK_P * 4096), ldmax: Math.round(256 * log2(D_MAX))};
})();
const T = TWIN_TABLES;
const POW2 = Float64Array.from({length: 47}, (_, ei) => ei >= 15 ? 2 ** (ei - 15) : 0);
const LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

const INV2E = new Float64Array(256), INVC = new Float64Array(256);
for (let i = 0; i < 256; i++) { INV2E[i] = 2 ** -(i - 128); INVC[i] = 1 / (1 + (i + 0.5) / 256); }
const POW_TABS = MASK_Q.map(q => {
  const pow2q = new Float64Array(256), powCq = new Float64Array(256);
  for (let i = 0; i < 256; i++) { pow2q[i] = exactExp2((i - 128) * q); powCq[i] = pow(1 + (i + 0.5) / 256, q); }
  const t1 = q, t2 = t1 * (q - 1) * 0.5, t3 = t2 * (q - 2) / 3, t4 = t3 * (q - 3) * 0.25;
  return {pow2q, powCq, t1, t2, t3, t4};
});

const clz = Math.clz32;
const rflH = (x, w) => x < 0 ? -x - 1 : x >= w ? 2 * w - x - 1 : x;

function reduceInt(src, w, h, tmp) {
  const wo = (w + 1) >> 1, ho = (h + 1) >> 1, out = new Int32Array(wo * ho);
  const lx0 = rflH(-2, w), lx1 = rflH(-1, w), lx3 = rflH(1, w), lx4 = rflH(2, w);
  const lastX = (wo - 1) * 2;
  const rx0 = rflH(lastX - 2, w), rx1 = rflH(lastX - 1, w), rx3 = rflH(lastX + 1, w), rx4 = rflH(lastX + 2, w);
  const lim = wo - 1;
  for (let y = 0; y < h; y++) {
    const r = y * w, d = y * wo;
    tmp[d] = src[r + lx0] + 5 * (src[r + lx1] + src[r + lx3]) + 8 * src[r] + src[r + lx4];
    for (let xo = 1, p = r + 2; xo < lim; xo++, p += 2)
      tmp[d + xo] = src[p - 2] + 5 * (src[p - 1] + src[p + 1]) + 8 * src[p] + src[p + 2];
    if (wo > 1) tmp[d + lim] = src[r + rx0] + 5 * (src[r + rx1] + src[r + rx3]) + 8 * src[r + lastX] + src[r + rx4];
  }
  for (let yo = 0; yo < ho; yo++) {
    const y = yo * 2, o = yo * wo;
    const r0 = rflH(y - 2, h) * wo, r1 = rflH(y - 1, h) * wo, r2 = y * wo, r3 = rflH(y + 1, h) * wo, r4 = rflH(y + 2, h) * wo;
    for (let xo = 0; xo < wo; xo++) {
      const s = tmp[r0 + xo] + 5 * (tmp[r1 + xo] + tmp[r3 + xo]) + 8 * tmp[r2 + xo] + tmp[r4 + xo];
      out[o + xo] = ((s + 200) * 0.0025) | 0;
    }
  }
  return out;
}

function expandRow(src, wo, ho, w, y, rowTmp, out, outOff) {
  const ky = y >> 1, kym = ky > 0 ? ky - 1 : 0, kyp = ky + 1 < ho ? ky + 1 : ho - 1;
  if (y & 1) {
    const r0 = ky * wo, r1 = kyp * wo;
    for (let x = 0; x < wo; x++) rowTmp[x] = 5 * (src[r0 + x] + src[r1 + x]);
  } else {
    const rm = kym * wo, r0 = ky * wo, rp = kyp * wo;
    for (let x = 0; x < wo; x++) rowTmp[x] = src[rm + x] + 8 * src[r0 + x] + src[rp + x];
  }
  const t0 = rowTmp[0], t1 = wo > 1 ? rowTmp[1] : t0;
  out[outOff] = ((9 * t0 + t1 + 50) * 0.01) | 0;
  if (w > 1) out[outOff + 1] = ((5 * (t0 + t1) + 50) * 0.01) | 0;
  let x = 2;
  for (let k = 1, lim = wo - 1; k < lim; k++, x += 2) {
    const a = rowTmp[k - 1], b = rowTmp[k], c = rowTmp[k + 1];
    out[outOff + x] = ((a + 8 * b + c + 50) * 0.01) | 0;
    out[outOff + x + 1] = ((5 * (b + c) + 50) * 0.01) | 0;
  }
  for (; x < w; x++) {
    const k = x >> 1, km = k > 0 ? k - 1 : 0, kp = k + 1 < wo ? k + 1 : wo - 1;
    const s = x & 1 ? 5 * (rowTmp[k] + rowTmp[kp]) : rowTmp[km] + 8 * rowTmp[k] + rowTmp[kp];
    out[outOff + x] = ((s + 50) * 0.01) | 0;
  }
}

function expandAt(src, wo, ho, x, y) {
  const ky = y >> 1, kym = ky > 0 ? ky - 1 : 0, kyp = ky + 1 < ho ? ky + 1 : ho - 1;
  const kx = x >> 1, kxm = kx > 0 ? kx - 1 : 0, kxp = kx + 1 < wo ? kx + 1 : wo - 1;
  const hAt = r => { const b = r * wo; return x & 1 ? 5 * (src[b + kx] + src[b + kxp]) : src[b + kxm] + 8 * src[b + kx] + src[b + kxp]; };
  const s = y & 1 ? 5 * (hAt(ky) + hAt(kyp)) : hAt(kym) + 8 * hAt(ky) + hAt(kyp);
  return ((s + 50) * 0.01) | 0;
}

function dklInt3(rgba, n) {
  const g0 = new Int32Array(n), g1 = new Int32Array(n), g2 = new Int32Array(n);
  const d0 = T.dkl[0], d1 = T.dkl[1], d2 = T.dkl[2];
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const r = rgba[p], g = 256 + rgba[p + 1], b = 512 + rgba[p + 2];
    g0[i] = d0[r] + d0[g] + d0[b];
    g1[i] = d1[r] + d1[g] + d1[b];
    g2[i] = d2[r] + d2[g] + d2[b];
  }
  return [g0, g1, g2];
}

function dklInt0(rgba, n) {
  const g = new Int32Array(n), d = T.dkl[0];
  for (let i = 0, p = 0; i < n; i++, p += 4) g[i] = d[rgba[p]] + d[256 + rgba[p + 1]] + d[512 + rgba[p + 2]];
  return g;
}

function contrastOne(gv, ev, lv) {
  const num = gv - ev;
  if (!num) return 0;
  const den = lv > 41 ? lv : 41, a = num < 0 ? -num : num, a65 = a * 65536;
  const v = a65 >= CMAX * den ? CMAX : (a65 / den) | 0;
  return num < 0 ? -v : v;
}

function reflIdx(n) {
  const idx = new Int32Array(n + 12);
  for (let k = 0; k < n + 12; k++) {
    let i = k - 6;
    while (i < 0 || i >= n) i = i < 0 ? -i : 2 * n - 2 - i;
    idx[k] = i < 0 ? 0 : i;
  }
  return idx;
}

function expandContrast0(gb0, gc0, w, h, wo, ho, rowTmp, e0Buf, cr0) {
  for (let y = 0; y < h; y++) {
    const row = y * w;
    expandRow(gc0, wo, ho, w, y, rowTmp, e0Buf, row);
    for (let x = 0; x < w; x++) {
      const i = row + x, ev = e0Buf[i], num = gb0[i] - ev;
      if (!num) { cr0[i] = 0; continue; }
      const den = ev > 41 ? ev : 41, a = num < 0 ? -num : num, a65 = a * 65536;
      const v = a65 >= CMAX * den ? CMAX : (a65 / den) | 0;
      cr0[i] = num < 0 ? -v : v;
    }
  }
}

function buildCsfQuads(e0Buf, w, h, wq, hq, curvesB, csfTab, Sq0, Sq1, Sq2) {
  for (let ch = 0; ch < 3; ch++) {
    const curve = curvesB[ch], tab = csfTab[ch];
    for (let v = 0; v < 8192; v++) {
      const ind = Math.min(31, Math.max(0, (v / 256 - GQ - LMIN) * LINV)), k = Math.floor(ind), fr = ind - k;
      tab[v] = exactExp2(curve[k] + (curve[k + 1] - curve[k]) * fr);
    }
  }
  const t0 = csfTab[0], t1 = csfTab[1], t2 = csfTab[2], logm = T.logm;
  for (let qy = 0; qy < hq; qy++) {
    const y0 = qy * 2, y1 = y0 + 1 < h ? y0 + 1 : h - 1, r0 = y0 * w, r1 = y1 * w, qr = qy * wq;
    for (let qx = 0; qx < wq; qx++) {
      const x0 = qx * 2, x1 = x0 + 1 < w ? x0 + 1 : w - 1;
      const v00 = e0Buf[r0 + x0] > 41 ? e0Buf[r0 + x0] : 41;
      const v01 = e0Buf[r0 + x1] > 41 ? e0Buf[r0 + x1] : 41;
      const v10 = e0Buf[r1 + x0] > 41 ? e0Buf[r1 + x0] : 41;
      const v11 = e0Buf[r1 + x1] > 41 ? e0Buf[r1 + x1] : 41;
      let e = 31 - clz(v00); const lg00 = e * 256 + logm[e >= 8 ? (v00 >>> (e - 8)) & 255 : (v00 << (8 - e)) & 255];
      e = 31 - clz(v01); const lg01 = e * 256 + logm[e >= 8 ? (v01 >>> (e - 8)) & 255 : (v01 << (8 - e)) & 255];
      e = 31 - clz(v10); const lg10 = e * 256 + logm[e >= 8 ? (v10 >>> (e - 8)) & 255 : (v10 << (8 - e)) & 255];
      e = 31 - clz(v11); const lg11 = e * 256 + logm[e >= 8 ? (v11 >>> (e - 8)) & 255 : (v11 << (8 - e)) & 255];
      const qi = qr + qx;
      Sq0[qi] = 0.25 * (t0[lg00] + t0[lg01] + t0[lg10] + t0[lg11]);
      Sq1[qi] = 0.25 * (t1[lg00] + t1[lg01] + t1[lg10] + t1[lg11]);
      Sq2[qi] = 0.25 * (t2[lg00] + t2[lg01] + t2[lg10] + t2[lg11]);
    }
  }
}

function blurHoriz0(cr0, Sq0, w, h, wq, idxH, line, bufH) {
  const h0 = PU_H16[0], h1 = PU_H16[1], h2 = PU_H16[2], h3 = PU_H16[3], h4 = PU_H16[4], h5 = PU_H16[5], h6 = PU_H16[6];
  const h7 = PU_H16[7], h8 = PU_H16[8], h9 = PU_H16[9], h10 = PU_H16[10], h11 = PU_H16[11], h12 = PU_H16[12];
  const w2 = w & ~1;
  for (let y = 0; y < h; y++) {
    const row = y * w, qr = (y >> 1) * wq;
    for (let x = 0, qi = qr; x < w2; x += 2, qi++) {
      const s = Sq0[qi], c0 = cr0[row + x], c1 = cr0[row + x + 1];
      line[6 + x] = (c0 < 0 ? -c0 : c0) * s;
      line[7 + x] = (c1 < 0 ? -c1 : c1) * s;
    }
    if (w & 1) { const c0 = cr0[row + w2]; line[6 + w2] = (c0 < 0 ? -c0 : c0) * Sq0[qr + (w2 >> 1)]; }
    for (let k = 0; k < 6; k++) { line[k] = line[6 + idxH[k]]; line[w + 6 + k] = line[6 + idxH[w + 6 + k]]; }
    for (let x = 0; x < w; x++) {
      bufH[row + x] = ((((((((((((h0 * line[x] + h1 * line[x + 1]) + h2 * line[x + 2]) + h3 * line[x + 3]) +
        h4 * line[x + 4]) + h5 * line[x + 5]) + h6 * line[x + 6]) + h7 * line[x + 7]) +
        h8 * line[x + 8]) + h9 * line[x + 9]) + h10 * line[x + 10]) + h11 * line[x + 11]) + h12 * line[x + 12]);
    }
  }
}

function blurHorizC(gbc, gcc, e0Buf, Sqc, w, h, wo, ho, wq, idxH, rowTmp, ecRow, line, bufH) {
  const h0 = PU_H16[0], h1 = PU_H16[1], h2 = PU_H16[2], h3 = PU_H16[3], h4 = PU_H16[4], h5 = PU_H16[5], h6 = PU_H16[6];
  const h7 = PU_H16[7], h8 = PU_H16[8], h9 = PU_H16[9], h10 = PU_H16[10], h11 = PU_H16[11], h12 = PU_H16[12];
  for (let y = 0; y < h; y++) {
    const row = y * w, qr = (y >> 1) * wq;
    expandRow(gcc, wo, ho, w, y, rowTmp, ecRow, 0);
    for (let x = 0; x < w; x++) {
      const i = row + x, num = gbc[i] - ecRow[x];
      let a = 0;
      if (num) {
        const ev = e0Buf[i], den = ev > 41 ? ev : 41, an = num < 0 ? -num : num, a65 = an * 65536;
        a = a65 >= CMAX * den ? CMAX : (a65 / den) | 0;
      }
      line[6 + x] = a * Sqc[qr + (x >> 1)];
    }
    for (let k = 0; k < 6; k++) { line[k] = line[6 + idxH[k]]; line[w + 6 + k] = line[6 + idxH[w + 6 + k]]; }
    for (let x = 0; x < w; x++) {
      bufH[row + x] = ((((((((((((h0 * line[x] + h1 * line[x + 1]) + h2 * line[x + 2]) + h3 * line[x + 3]) +
        h4 * line[x + 4]) + h5 * line[x + 5]) + h6 * line[x + 6]) + h7 * line[x + 7]) +
        h8 * line[x + 8]) + h9 * line[x + 9]) + h10 * line[x + 10]) + h11 * line[x + 11]) + h12 * line[x + 12]);
    }
  }
}

function blurVertPow(bufH, mv, w, h, idxV, tileF64, tileI32, ch) {
  const v0 = PU_V[0], v1 = PU_V[1], v2 = PU_V[2], v3 = PU_V[3], v4 = PU_V[4], v5 = PU_V[5], v6 = PU_V[6];
  const v7 = PU_V[7], v8 = PU_V[8], v9 = PU_V[9], v10 = PU_V[10], v11 = PU_V[11], v12 = PU_V[12];
  const {pow2q, powCq, t1: p1, t2: p2, t3: p3, t4: p4} = POW_TABS[ch];
  const q = MASK_Q[ch], epsQ = EPS_MASK_Q[ch], xcm = XCM[ch * 3];
  const fast = LITTLE_ENDIAN;
  for (let y = 0; y < h; y++) {
    const r0 = idxV[y] * w, r1 = idxV[y + 1] * w, r2 = idxV[y + 2] * w, r3 = idxV[y + 3] * w;
    const r4 = idxV[y + 4] * w, r5 = idxV[y + 5] * w, r6 = idxV[y + 6] * w, r7 = idxV[y + 7] * w;
    const r8 = idxV[y + 8] * w, r9 = idxV[y + 9] * w, r10 = idxV[y + 10] * w, r11 = idxV[y + 11] * w, r12 = idxV[y + 12] * w;
    const dstRow = y * w;
    for (let x0 = 0; x0 < w; x0 += 256) {
      const len = x0 + 256 < w ? 256 : w - x0, dst = dstRow + x0;
      for (let k = 0; k < len; k++) {
        const x = x0 + k;
        tileF64[k] = ((((((((((((v0 * bufH[r0 + x] + v1 * bufH[r1 + x]) + v2 * bufH[r2 + x]) + v3 * bufH[r3 + x]) +
          v4 * bufH[r4 + x]) + v5 * bufH[r5 + x]) + v6 * bufH[r6 + x]) + v7 * bufH[r7 + x]) +
          v8 * bufH[r8 + x]) + v9 * bufH[r9 + x]) + v10 * bufH[r10 + x]) + v11 * bufH[r11 + x]) + v12 * bufH[r12 + x]) + 1e-5;
      }
      if (ch === 0) {
        for (let k = 0; k < len; k++) {
          const xv = tileF64[k];
          let mv1;
          if (fast && xv >= 1e-3 && xv < 1e15) {
            const hi = tileI32[2 * k + 1], eIdx = (hi >>> 20) - 895, idx = (hi >>> 12) & 255;
            const r = xv * INV2E[eIdx] * INVC[idx] - 1;
            mv1 = pow2q[eIdx] * powCq[idx] * (1 + r * (p1 + r * (p2 + r * (p3 + r * p4)))) - epsQ;
          } else mv1 = pow(xv, q) - epsQ;
          mv[dst + k] = mv1 > 0 ? xcm * mv1 : 0;
        }
      } else {
        for (let k = 0; k < len; k++) {
          const xv = tileF64[k];
          let mv1;
          if (fast && xv >= 1e-3 && xv < 1e15) {
            const hi = tileI32[2 * k + 1], eIdx = (hi >>> 20) - 895, idx = (hi >>> 12) & 255;
            const r = xv * INV2E[eIdx] * INVC[idx] - 1;
            mv1 = pow2q[eIdx] * powCq[idx] * (1 + r * (p1 + r * (p2 + r * (p3 + r * p4)))) - epsQ;
          } else mv1 = pow(xv, q) - epsQ;
          if (mv1 > 0) mv[dst + k] += xcm * mv1;
        }
      }
    }
  }
}

function exactQuadMv(qx, qy, w, h, wo, ho, wq, g, b, cr0, e0Buf, Sq, idxH, idxV) {
  const y0 = qy * 2, y1 = y0 + 1 < h ? y0 + 1 : h - 1, x0 = qx * 2, x1 = x0 + 1 < w ? x0 + 1 : w - 1;
  const pts = [[y0, x0], [y0, x1], [y1, x0], [y1, x1]];
  let total = 0;
  for (const [py, px] of pts) {
    let pmv = 0;
    for (let ch = 0; ch < 3; ch++) {
      const Sqc = Sq[ch], gbc = g[ch][b], gcc = g[ch][b + 1];
      let bl = 0;
      for (let tv = 0; tv < 13; tv++) {
        const ry = idxV[py + tv], qr = (ry >> 1) * wq;
        let hb = 0;
        for (let th = 0; th < 13; th++) {
          const rx = idxH[px + th], idx = ry * w + rx;
          const cv = ch === 0 ? cr0[idx] : contrastOne(gbc[idx], expandAt(gcc, wo, ho, rx, ry), e0Buf[idx]);
          hb += PU_H[th] * ((cv < 0 ? -cv : cv) * INV65536 * Sqc[qr + (rx >> 1)]);
        }
        bl += PU_V[tv] * hb;
      }
      const mqv = Math.max(0, pow(bl + 1e-5, MASK_Q[ch]) - EPS_MASK_Q[ch]);
      pmv += XCM[ch * 3] * mqv;
    }
    total += pmv;
  }
  return 0.25 * total;
}

function quantizeQuads(Sq0, mv, w, h, wq, hq, qp, sq, g, b, cr0, e0Buf, Sq, idxH, idxV, wo, ho) {
  for (let qy = 0; qy < hq; qy++) {
    const y0 = qy * 2, y1 = y0 + 1 < h ? y0 + 1 : h - 1, r0 = y0 * w, r1 = y1 * w, qr = qy * wq;
    for (let qx = 0; qx < wq; qx++) {
      const x0 = qx * 2, x1 = x0 + 1 < w ? x0 + 1 : w - 1, qi = qr + qx;
      const sv = Sq0[qi];
      let lsv = Math.round(256 * log2(sv));
      if (lsv < -32767) lsv = -32767; else if (lsv > 32767) lsv = 32767;
      const sqv = Math.round(sv * 256);
      sq[qi] = sqv > 1048576 ? 1048576 : sqv;
      const mvq = 0.25 * (mv[r0 + x0] + mv[r0 + x1] + mv[r1 + x0] + mv[r1 + x1]);
      let lmv = -32768;
      if (mvq > 0) {
        let lv = 256 * log2(mvq);
        const frac = lv - Math.floor(lv);
        if (frac > 0.4999999 && frac < 0.5000001) {
          const exact = exactQuadMv(qx, qy, w, h, wo, ho, wq, g, b, cr0, e0Buf, Sq, idxH, idxV);
          lv = exact > 0 ? 256 * log2(exact) : NaN;
        }
        if (lv === lv) {
          const r = Math.round(lv);
          lmv = r < -32767 ? -32767 : r > 32767 ? 32767 : r;
        }
      }
      qp[qi] = (lsv & 0xffff) | (lmv << 16);
    }
  }
}

const refs = new WeakMap();
export function twinReference(rgba, width, height) {
  const known = refs.get(rgba);
  if (known && known.width === width && known.height === height) return known;
  const made = buildReference(rgba, width, height);
  refs.set(rgba, made);
  return made;
}
function buildReference(rgba, width, height) {
  const {pyrHeight, numBands, freqSlots, shapes} = planPyramid25(width, height);
  const curves = bandCurvesOf(numBands, pyrHeight, freqSlots);
  const n = width * height;
  let bands = Math.min(BANDS, pyrHeight);
  while (bands > 0 && Math.min(...shapes[bands - 1]) < 3) bands--;
  const levels = [];
  if (!bands) return {width, height, shapes, bands, levels};
  const g0 = dklInt3(rgba, n), g = [[g0[0]], [g0[1]], [g0[2]]];
  const redTmp = new Int32Array(((width + 1) >> 1) * height);
  for (let ch = 0; ch < 3; ch++) for (let b = 0; b < bands; b++) g[ch].push(reduceInt(g[ch][b], shapes[b][1], shapes[b][0], redTmp));
  const e0Buf = new Int32Array(n), rowTmp = new Int32Array((width + 1) >> 1), ecRow = new Int32Array(width);
  const line = new Float64Array(width + 12), bufH = new Float64Array(n), mv = new Float64Array(n);
  const wq0 = (width + 1) >> 1, hq0 = (height + 1) >> 1;
  const Sq = [new Float64Array(wq0 * hq0), new Float64Array(wq0 * hq0), new Float64Array(wq0 * hq0)];
  const tileBuf = new ArrayBuffer(256 * 8), tileF64 = new Float64Array(tileBuf), tileI32 = new Int32Array(tileBuf);
  const csfTab = [new Float64Array(8192), new Float64Array(8192), new Float64Array(8192)];

  for (let b = 0; b < bands; b++) {
    const [h, w] = shapes[b], [ho, wo] = shapes[b + 1], m = w * h;
    const wq = (w + 1) >> 1, hq = (h + 1) >> 1, mq = wq * hq;
    const cr0 = new Int32Array(m);
    expandContrast0(g[0][b], g[0][b + 1], w, h, wo, ho, rowTmp, e0Buf, cr0);
    buildCsfQuads(e0Buf, w, h, wq, hq, curves[b], csfTab, Sq[0], Sq[1], Sq[2]);
    const idxH = reflIdx(w), idxV = reflIdx(h);
    blurHoriz0(cr0, Sq[0], w, h, wq, idxH, line, bufH);
    blurVertPow(bufH, mv, w, h, idxV, tileF64, tileI32, 0);
    for (let ch = 1; ch < 3; ch++) {
      blurHorizC(g[ch][b], g[ch][b + 1], e0Buf, Sq[ch], w, h, wo, ho, wq, idxH, rowTmp, ecRow, line, bufH);
      blurVertPow(bufH, mv, w, h, idxV, tileF64, tileI32, ch);
    }
    const qp = new Int32Array(mq), sq = new Int32Array(mq);
    quantizeQuads(Sq[0], mv, w, h, wq, hq, qp, sq, g, b, cr0, e0Buf, Sq, idxH, idxV, wo, ho);
    levels.push({w, h, wq, hq, chans: [{cr: cr0, qp, sq}]});
  }
  return {width, height, shapes, bands, levels};
}

function transduceBand(gb, gc, cr, qp, sq, w, h, wo, ho, wq, cw, chh, shift, rowTmp, rowE) {
  const cells = new Float64Array(cw * chh), step = 1 << shift;
  const logm = T.logm, soft = T.soft, asym = T.asym, expf = T.expf, tpP = T.p, ldmax = T.ldmax, pow2 = POW2;
  const cqOff = CQ * 256;
  for (let y = 0; y < h; y++) {
    expandRow(gc, wo, ho, w, y, rowTmp, rowE, 0);
    const rowOff = y * w, qRow = (y >> 1) * wq, cellRow = (y >> shift) * cw;
    for (let cx = 0, x0 = 0; x0 < w; cx++, x0 += step) {
      const x1 = x0 + step < w ? x0 + step : w;
      let cellSum = 0;
      for (let x = x0; x < x1; x++) {
        const i = rowOff + x, ev = rowE[x], num = gb[i] - ev;
        let ct = 0;
        if (num) {
          const den = ev > 41 ? ev : 41, a = num < 0 ? -num : num, a65 = a * 65536;
          ct = a65 >= CMAX * den ? CMAX : (a65 / den) | 0;
          if (num < 0) ct = -ct;
        }
        const crv = cr[i], d = ct - crv, ad = d < 0 ? -d : d;
        if (!ad) continue;
        const qi = qRow + (x >> 1), pk = qp[qi], lSv = (pk << 16) >> 16;
        let lm = pk >> 16, lB = 0;
        const e = 31 - clz(ad);
        const lda = lSv + e * 256 + logm[e >= 8 ? (ad >>> (e - 8)) & 255 : (ad << (8 - e)) & 255] - cqOff;
        const lA = (tpP * lda) >> 12;
        if (lm > -32768) {
          const act = ct < 0 ? -ct : ct, acr = crv < 0 ? -crv : crv;
          if (act < acr) {
            const sqv = sq[qi];
            let rv = ((sqv * (acr >>> 12)) >>> 4) + ((sqv * (acr & 4095)) >>> 16);
            let tp = ((sqv * (act >>> 12)) >>> 4) + ((sqv * (act & 4095)) >>> 16);
            if (rv >= 1048576) { const down = 12 - clz(rv); rv >>= down; tp >>= down; }
            const rt = (((tp + 256) * 1024) / (rv + 256)) | 0;
            lm += asym[rt > 1024 ? 1024 : rt];
          }
          const am = lm < 0 ? -lm : lm;
          lB = (lm > 0 ? lm : 0) + (am > 4096 ? 0 : soft[am]);
        }
        const u = lB - lA + ldmax, au = u < 0 ? -u : u;
        const lde = ldmax - ((u > 0 ? u : 0) + (au > 4096 ? 0 : soft[au]));
        let le = 2 * lde + 7168;
        if (le < 0) continue;
        if (le > 11776) le = 11776;
        const ei = le >> 8, f = le & 255;
        cellSum += ei >= 15 ? expf[f] * pow2[ei] : expf[f] >>> (15 - ei);
      }
      if (cellSum) cells[cellRow + cx] += cellSum;
    }
  }
  return cells;
}

export function twinCandidate(ref, rgba) {
  const {width, height, shapes, bands, levels} = ref, n = width * height;
  const cw = Math.ceil(width / 8), chh = Math.ceil(height / 8), out = [[], [], []];
  if (!bands) return out;
  const g = [dklInt0(rgba, n)];
  const redTmp = new Int32Array(((width + 1) >> 1) * height);
  for (let b = 0; b < bands; b++) g.push(reduceInt(g[b], shapes[b][1], shapes[b][0], redTmp));
  const rowTmp = new Int32Array((width + 1) >> 1), rowE = new Int32Array(width);
  for (let b = 0; b < bands; b++) {
    const {w, h, wq, chans} = levels[b], [ho, wo] = shapes[b + 1], {cr, qp, sq} = chans[0];
    out[0].push(transduceBand(g[b], g[b + 1], cr, qp, sq, w, h, wo, ho, wq, cw, chh, 3 - b, rowTmp, rowE));
  }
  return out;
}

export function twinField(ref, chCells, only = null) {
  const {shapes} = ref, q = chCells.map(bands => bands.map((c, b) => {
    let s = 0; for (const v of c) s += v;
    return Math.sqrt(s / 2 ** 28 / (shapes[b][0] * shapes[b][1]) + EPS) - EPS_SQRT;
  }));
  const qSc = q.map(qs => Math.sqrt(Math.sqrt(qs.reduce((a, v) => a + (v + EPS) ** 4 - 1e-20, 0) + EPS)) - EPS_025);
  const qTc = Math.sqrt(Math.sqrt(qSc.reduce((a, v) => a + (v + EPS) ** 4 - 1e-20, 0) + EPS)) - EPS_025;
  const tcDen = Math.max(qTc + EPS_025, 1e-6), n = chCells[0][0].length, field = new Float64Array(n);
  for (let cc = 0; cc < 3; cc++) {
    if (only !== null && cc !== only) continue;
    const chRatio = (qSc[cc] + EPS) / tcDen, scDen = Math.max(qSc[cc] + EPS_025, 1e-6);
    for (let b = 0; b < chCells[cc].length; b++) {
      const qb = q[cc][b], bRatio = (qb + EPS) / scDen;
      const weight = chRatio ** 3 * bRatio ** 3 / (2 * shapes[b][0] * shapes[b][1] * (qb + EPS_SQRT)) / 2 ** 28, c = chCells[cc][b];
      for (let i = 0; i < n; i++) field[i] += weight * c[i];
    }
  }
  return field;
}

export const TWIN_AT = /* @__PURE__ */ Object.freeze({dkl: 0, logm: 2304, expf: 2560, soft: 2816, asym: 6913, end: 7938});
export function twinTableWords() {
  const out = new Int32Array(TWIN_AT.end);
  T.dkl.forEach((t, ch) => out.set(t, ch * 768));
  out.set(T.logm, TWIN_AT.logm); out.set(T.expf, TWIN_AT.expf); out.set(T.soft, TWIN_AT.soft); out.set(T.asym, TWIN_AT.asym);
  return out;
}
export function twinUpload(ref) {
  const {levels} = ref, cr = [], qp = [], sq = [], at = [];
  let crAt = 0, qAt = 0;
  for (const {w, h, wq, hq, chans} of levels) {
    const m = w * h, mq = wq * hq, row = {cr: [], q: []};
    for (const {cr: c, qp: p, sq: s} of chans) {
      cr.push(c); row.cr.push(crAt); crAt += m;
      qp.push(p); sq.push(s); row.q.push(qAt); qAt += mq;
    }
    at.push(row);
  }
  const join = (list, size) => { const o = new Int32Array(size); let k = 0; for (const a of list) { o.set(a, k); k += a.length; } return o; };
  return {cr: join(cr, crAt), qp: join(qp, qAt), sq: join(sq, qAt), at};
}
export function twinFromWords(ref, words) {
  const cells = Math.ceil(ref.width / 8) * Math.ceil(ref.height / 8), out = [[], [], []];
  for (let b = 0; b < ref.bands; b++) for (let ch = 0; ch < 1; ch++) {
    const c = new Float64Array(cells), base = b * cells * 2;
    for (let k = 0; k < cells; k++) c[k] = words[base + 2 * k + 1] * 4294967296 + words[base + 2 * k];
    out[ch].push(c);
  }
  return out;
}

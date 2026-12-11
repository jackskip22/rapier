// SPDX-License-Identifier: MIT
import {float16Bits} from './bits.mjs';
import {fault} from './fault.mjs';

export function quantParamHalfValue(bits) {
  const sign = bits & 32768 ? -1 : 1, exponent = (bits >>> 10) & 31, mantissa = bits & 1023;
  let value = exponent ? 1024 + mantissa : mantissa, shift = exponent ? exponent - 25 : -24;
  while (shift < 0) { value /= 2; shift++; }
  while (shift > 0) { value *= 2; shift--; }
  return sign * value;
}

export function quantParamNumber(value, divisor, positive, library) {
  if (typeof value !== 'number' || !Number.isFinite(value) || positive && value <= 0)
    throw fault('JXL_INPUT', 'quantization params: finite positive');
  if (library) return value;
  if (Math.abs(value / divisor) >= 65520) throw fault('JXL_INPUT', 'quantization param: overflows float16');
  const decoded = quantParamHalfValue(float16Bits(value / divisor)) * divisor;
  if (positive && decoded <= 0) throw fault('JXL_INPUT', 'quantization param: underflows float16');
  return decoded;
}

export function quantParamInterpolate(bands, position) {
  if (bands.length === 1) return bands[0];
  const index = Math.min(bands.length - 2, Math.floor(position)), a = bands[index], b = bands[index + 1];
  return a * Math.pow(b / a, position - index);
}

export function quantParamVector(value, count, convert) {
  if ((!Array.isArray(value) && !ArrayBuffer.isView(value)) || value.length !== count)
    throw fault('JXL_INPUT', 'quantization vector length');
  return Array.from(value, convert);
}

export function quantParamTriplet(value, count, convert) {
  if (!Array.isArray(value) || value.length !== 3)
    throw fault('JXL_INPUT', 'quantization params: 3 vectors');
  return [0, 1, 2].map(i => quantParamVector(value[i], count, convert));
}

export function quantParamBands(value, library) {
  const count = value?.[0]?.length;
  if (!Number.isInteger(count) || count < 1 || count > 16)
    throw fault('JXL_INPUT', 'bands: 1-16 per channel');
  return quantParamTriplet(value, count, (v, i) => quantParamNumber(v, i ? 1 : 64, !i, library));
}

export function quantParamWeight(value) {
  if (!Number.isFinite(value) || value < 1e-8 || value >= 1e8)
    throw fault('JXL_INPUT', 'weights: 1e-8 to 1e8');
  return value;
}

export function quantParamExpandBands(parameters) {
  const bands = [quantParamWeight(parameters[0])];
  for (let i = 1; i < parameters.length; i++) {
    const delta = parameters[i];
    bands.push(quantParamWeight(bands.at(-1) * (delta > 0 ? 1 + delta : 1 / (1 - delta))));
  }
  return bands;
}

export const COEFF_LOOK_PACKET = ((typeof __RAPIER_JXL_SAMPLE__ !== 'undefined' && __RAPIER_JXL_SAMPLE__ === true) || (typeof __RAPIER_JXL_JPEG__ !== 'undefined' && __RAPIER_JXL_JPEG__ === true)) ? null : /* @__PURE__ */ Uint8Array.from(/* @__PURE__ */ atob("AUMpEAQAAAAGCBgfICInKS82ODlyc3R6e31/gIGCiJCbnJ2fo6msrbG0tba3uLm8wAAAAB4slj/Fm7VAjDs+QCIpKUKW1DlCc73bQTv1s0DwnDxBpV25P5F3HD9NBLo/TayaPzzQCz9SMEM/DZFYQdhkmUC0oG5AMVVeQERIYkLx9D5BjUGWQoEQLz5YUDxBgeYAPzzxxUJ7xC9B/f+OQ3r7HUM1j9dAWfvLQp3BHkK7xzdDp+1lRIh4pz7NaUZDIwSEQlLlnEOpwuBCTxIRPDetmj7xG4JANs2xtckIKTpUQrw6tV3/OiC/gTpu7Rk7Zif6tzloP7soj4w6UZ3IOjzmbroNsUe6M5lwuT2/BzuW0bA4SHPGumXGPzsu1Yo6nN+HO1i/NztZYYM7zQUQOodNNTviSBu67uqyucQ+2jn7lLM7L6aZOmBv3Tg393K5FcNaO5YyiDrbpws7aqkYO1uP/ro38eU63WeUOKar+bolY6c6MvR6OWY5fLkfYsi4090vOwr1NLkN3UG7kG9dO7pN9LqAhIi5ZRy3Ov3NfLsd07u6Ez8pO+5mNLk1XM65z3CjOA7t6roMxxk5/3a7umYcTbu0rcY66w/nuduf5TlmYMu5q8UvOzByArWN0Mw661bAOTLUHjkFEA05Et+dOk0EXbr9cek5rdLgvQ=="), c => c.charCodeAt(0));

let unpackedCoeffModel = null;
function coeffModel() {
  if (unpackedCoeffModel) return unpackedCoeffModel;
  const p = COEFF_LOOK_PACKET;
  if (p[0] !== 1 || p[1] !== 0x43) throw fault('JXL_INTERNAL', 'quantization-math:coeff-packet');
  const nnz = p[2], Dm = p[3], H = p[4];
  const idxEnd = 8 + ((nnz + 3) & ~3);
  const idx = p.subarray(8, 8 + nnz);
  const f32 = new Float32Array(p.buffer, p.byteOffset + idxEnd, nnz + Dm * H + 2 * H + 1);
  unpackedCoeffModel = {
    nnz, Dm, H, idx,
    wp: f32.subarray(0, nnz),
    W1: f32.subarray(nnz, nnz + Dm * H),
    b1: f32.subarray(nnz + Dm * H, nnz + Dm * H + H),
    W2: f32.subarray(nnz + Dm * H + H, nnz + Dm * H + 2 * H),
    b2: f32[nnz + Dm * H + 2 * H],
  };
  return unpackedCoeffModel;
}

const GRP5 = [[0, 1], [1, 3], [3, 5], [5, 7], [7, 10]];
const F32 = Math.fround;

function f32Log1pPos(x) {
  let v = F32(1 + x);
  if (!(v > 1)) return F32(0);
  const u = new Int32Array(Float32Array.of(v).buffer)[0];
  const e = ((u >>> 23) & 255) - 127;
  const m = new Float32Array(Int32Array.of((u & 0x7fffff) | 0x3f800000).buffer)[0];
  const t = F32(F32(m - 1) / F32(m + 1)), t2 = F32(t * t);
  const lg2 = F32(F32(e) + F32(F32(F32(2.88539004) * t) * F32(1 + F32(t2 * F32(F32(0.33333334) + F32(t2 * F32(F32(0.2) + F32(t2 * F32(0.1445)))))))));
  return F32(lg2 * F32(0.6931472));
}

function f32Log2Pos(x) {
  const u = new Int32Array(Float32Array.of(F32(x)).buffer)[0];
  const e = ((u >>> 23) & 255) - 127;
  const m = new Float32Array(Int32Array.of((u & 0x7fffff) | 0x3f800000).buffer)[0];
  const t = F32(F32(m - 1) / F32(m + 1)), t2 = F32(t * t);
  return F32(F32(e) + F32(F32(F32(2.88539004) * t) * F32(1 + F32(t2 * F32(F32(0.33333334) + F32(t2 * F32(F32(0.2) + F32(t2 * F32(0.1445)))))))));
}

export const evalCoeffLookFromAcc = ((typeof __RAPIER_JXL_SAMPLE__ !== 'undefined' && __RAPIER_JXL_SAMPLE__ === true) || (typeof __RAPIER_JXL_JPEG__ !== 'undefined' && __RAPIER_JXL_JPEG__ === true)) ? null : function evalCoeffLookFromAcc(acc64, width, height, flat, is90, epf, powFn) {
  const m = coeffModel();
  const nBlocks = acc64[390], n2x2 = acc64[391], n4x4 = acc64[392];
  if (!(nBlocks > 0 && n2x2 > 0 && n4x4 > 0)) return 100;
  const invB = 1 / nBlocks, inv2 = 1 / n2x2, inv4 = 1 / n4x4;
  const p4 = (sum, inv) => F32(Math.sqrt(Math.sqrt(sum * inv)));

  const rsig = new Float32Array(30);
  const bz1 = new Float32Array(30), bz4 = new Float32Array(30);
  const br1 = new Float32Array(30), br4 = new Float32Array(30);
  const bt1 = new Float32Array(30), bt4 = new Float32Array(30);
  const bn1 = new Float32Array(30), bn4 = new Float32Array(30);
  const ur4 = new Float32Array(30);
  for (let i = 0; i < 30; i++) {
    rsig[i] = F32(acc64[i] * invB);
    bz1[i]  = F32(acc64[30 + i] * invB);
    bz4[i]  = p4(acc64[60 + i], invB);
    br1[i]  = F32(acc64[90 + i] * invB);
    br4[i]  = p4(acc64[120 + i], invB);
    bt1[i]  = F32(acc64[150 + i] * invB);
    bt4[i]  = p4(acc64[180 + i], invB);
    bn1[i]  = F32(acc64[210 + i] * invB);
    bn4[i]  = p4(acc64[240 + i], invB);
    ur4[i]  = p4(acc64[270 + i], invB);
  }
  const blk = new Float32Array(54), c2 = new Float32Array(18), c4 = new Float32Array(18);
  for (let i = 0; i < 54; i += 2) { blk[i] = F32(acc64[300 + i] * invB); blk[i + 1] = p4(acc64[301 + i], invB); }
  for (let i = 0; i < 18; i += 2) { c2[i]  = F32(acc64[354 + i] * inv2); c2[i + 1]  = p4(acc64[355 + i], inv2); }
  for (let i = 0; i < 18; i += 2) { c4[i]  = F32(acc64[372 + i] * inv4); c4[i + 1]  = p4(acc64[373 + i], inv4); }

  const xl = new Float32Array(193);
  let o1 = 0, o2 = 15, o3 = 30, o4 = 45, o5 = 60, o6 = 75;
  for (let c = 0; c < 3; c++) {
    for (let g = 0; g < 5; g++) {
      const a = c * 10 + GRP5[g][0], b = c * 10 + GRP5[g][1], invN = F32(1 / (b - a));
      let sZ1 = F32(0), sZ4 = F32(0), sR1 = F32(0), sR4 = F32(0), sU4 = F32(0), sC1 = F32(0), sC4 = F32(0);
      for (let k = a; k < b; k++) {
        sZ1 = F32(sZ1 + bz1[k]); sZ4 = F32(sZ4 + bz4[k]);
        sR1 = F32(sR1 + br1[k]); sR4 = F32(sR4 + br4[k]);
        sU4 = F32(sU4 + ur4[k]);
        if (c !== 1) {
          const d1 = F32(bt1[k] - bn1[k]), d4 = F32(bt4[k] - bn4[k]);
          if (d1 > 0) sC1 = F32(sC1 + d1);
          if (d4 > 0) sC4 = F32(sC4 + d4);
        }
      }
      xl[o1++] = F32(sZ1 * invN); xl[o2++] = F32(sZ4 * invN);
      xl[o3++] = F32(sR1 * invN); xl[o4++] = F32(sR4 * invN);
      xl[o5++] = F32(sU4 * invN);
      if (c !== 1) { xl[o6++] = F32(sC1 * invN); xl[o6++] = F32(sC4 * invN); }
    }
  }
  xl.set(blk, 95); xl.set(c2, 149); xl.set(c4, 167);

  let yAc = F32(0), yHf = F32(0), yMid = F32(0), xAc = F32(0), bAc = F32(0);
  for (let k = 11; k < 20; k++) yAc = F32(yAc + rsig[k]);
  for (let k = 16; k < 20; k++) yHf = F32(yHf + rsig[k]);
  for (let k = 11; k < 16; k++) yMid = F32(yMid + rsig[k]);
  for (let k = 1; k < 10; k++) xAc = F32(xAc + rsig[k]);
  for (let k = 21; k < 30; k++) bAc = F32(bAc + rsig[k]);
  const acSqrt = F32(Math.sqrt(yAc)), denY = F32(F32(2040) + acSqrt);
  const hfY = F32(F32(Math.sqrt(yHf)) / denY);
  const midY = F32(F32(Math.sqrt(yMid)) / denY);
  const chS = F32(F32(F32(F32(Math.sqrt(xAc)) * F32(14)) + F32(Math.sqrt(bAc))) / denY);
  const fFlat = flat ? F32(1) : F32(0), f90 = is90 ? F32(1) : F32(0), fNot90 = F32(1 - f90);
  const fEpf = F32(epf);

  xl[185] = F32(1);
  xl[186] = fNot90;
  xl[187] = fFlat;
  xl[188] = hfY;
  xl[189] = F32(hfY * fNot90);
  xl[190] = F32(hfY * fFlat);
  xl[191] = F32(fEpf * F32(0.01));
  xl[192] = F32(F32(fEpf * hfY) * F32(0.01));

  let u = F32(0);
  for (let j = 0; j < m.nnz; j++) u = F32(u + F32(xl[m.idx[j]] * m.wp[j]));
  if (u < 0) u = F32(0);
  const s0 = F32(u * F32(0.95623826));
  const s02 = F32(s0 * s0);
  const s = F32(F32(F32(2.3267656) * s0) - F32(F32(0.020884521) * s02) + F32(F32(6.2484966e-5) * F32(s02 * s0)));
  const baseScore = s <= F32(1e-20) ? F32(100) : F32(F32(100) - F32(F32(10) * F32(powFn(s))));

  let urHi = F32(0);
  for (let k = 15; k < 20; k++) urHi = F32(urHi + ur4[k]);
  urHi = F32(urHi * F32(0.2));
  const logArea = F32(F32(0.5) * f32Log2Pos(F32((width * height) / 589824)));
  const xm = Float32Array.of(
    F32(blk[19] * F32(20)), F32(blk[21] * F32(50)),
    F32(blk[25] * F32(20)), F32(blk[31] * F32(20)),
    F32(c2[6] * F32(100)),  F32(c2[7] * F32(40)),
    F32(c4[7] * F32(40)),   F32(c4[17] * F32(100)),
    F32(urHi * F32(10)),
    hfY, midY, chS,
    F32(f32Log1pPos(fEpf) * F32(0.25)),
    f90, fFlat, logArea
  );

  let ds = m.b2;
  for (let h = 0; h < m.H; h++) {
    let pre = m.b1[h];
    for (let d = 0; d < m.Dm; d++) pre = F32(pre + F32(xm[d] * m.W1[d * m.H + h]));
    if (pre > 0) ds = F32(ds + F32(pre * m.W2[h]));
  }
  return F32(baseScore + ds);
}

// SPDX-License-Identifier: MIT
import {SMALL_SIDE, SIX_SCALE_SIDE, smallPicture, subSixScale, singleGroup, smallPictures, smallLanding} from './photo-quality-table.mjs';
import {inCall, onCallEnd} from './call-scope.mjs';
let grainMemo = /* @__PURE__ */ new WeakMap();
onCallEnd(() => { grainMemo = new WeakMap(); }, () => { grainMemo = new WeakMap(); });
export {SMALL_SIDE, SIX_SCALE_SIDE, smallPicture, subSixScale, singleGroup, smallPictures, smallLanding};
import {QUANT_SHAPE} from './photo-dct.mjs';
import {sharedFlatSamples} from './screen-samples.mjs';
import {readEach, journalFact, JOIN, FACTS} from './step-journal.mjs';

const DEFAULT_DCT8 = [[3150.0, 0.0, -0.4, -0.4, -0.4, -2.0], [560.0, 0.0, -0.3, -0.3, -0.3, -0.3], [512.0, -2.0, -1.0, 0.0, -1.0, -2.0]];
function defaultWeight(c, x, y) {
  const p = DEFAULT_DCT8[c], bands = [p[0]];
  for (let i = 1; i < p.length; i++) bands.push(bands[i - 1] * (p[i] > 0 ? 1 + p[i] : 1 / (1 - p[i])));
  const dx = x / 7, dy = y / 7, at = Math.sqrt(dx * dx + dy * dy) * (bands.length - 1) / 1.4142135623730951;
  const i = Math.min(bands.length - 2, Math.floor(at));
  return bands[i] * Math.pow(bands[i + 1] / bands[i], at - i);
}
const baseStep = (c, k) => [0.84, 7, 5.6][c] * QUANT_SHAPE[k] * (1 + [1, 0, 5][c] * Math.sqrt(((k & 7) * (k & 7) + (k >> 3) * (k >> 3)) / 98));
let chroma;
function chromaTable() {
  if (!chroma) {
    const luma = (1 / defaultWeight(1, 1, 0)) / baseStep(1, 1);
    chroma = Float64Array.from({length: 192}, (_, i) => {
      const c = i >> 6, k = i & 63; return k ? (1 / defaultWeight(c, k & 7, k >> 3)) / baseStep(c, k) / luma : 1;
    });
  }
  return chroma;
}

export const V6 = {
  tune: (c, k) => {
    const r = Math.sqrt(((k & 7) * (k & 7) + (k >> 3) * (k >> 3)) / 98);
    return chromaTable()[c * 64 + k] * [1.3, 1, 1.675][c] * (1 + [0.45, 0.45, 0][c] * r) * (1 + [-0.15, 0.05, 0][c] * r * r);
  },
  deadzone: [0.72, 0.76, 0.485, 0.575, 0.54, 0.6], epfScale: 3, dcScale: [1.675, 1.35, 1.675], cflScale: 0.7,
};
export const SMALL_V6 = {...V6, tune: (c, k) => c === 2 ? 0.5 * baseStep(1, k) * V6.tune(1, k) / baseStep(2, k) : V6.tune(c, k),
  dcScale: [1.675, 1.35, 0.4], deadzone: [0.72, 0.76, 0.485, 0.575, 0.485, 0.575], epfScale: 1.5, smallFloor: true};
export const SMALL_V6_FINE = {...SMALL_V6, dcScale: [1.05, 1.2, 0.4], smallDc: true, adaptiveLF: true, fineFrom: 70, fineTo: 99.7,
  coarse: Object.freeze({dcScale: SMALL_V6.dcScale, smallDc: false, adaptiveLF: undefined})};
export const SPLIT_SMALL_DC = 90;
const SINGLE_GROUP_V6 = {...V6, smallDc: true, adaptiveLF: true, fineFrom: SPLIT_SMALL_DC,
  coarse: Object.freeze({smallDc: false, adaptiveLF: undefined})};
export const v6For = (width, height) => smallPictures()
  ? (subSixScale(width, height) ? SMALL_V6_FINE : singleGroup(width, height) ? SINGLE_GROUP_V6 : V6)
  : (smallPicture(width, height) ? SMALL_V6 : V6);
export const GABORISH = {gaborish: {strength: 1, tilt: 1}, epfScale: 2};
export const profiledUploadPicture = (width, height, picture, color) =>
  ({...v6For(width, height), ...GABORISH, tune: picture.tune, calibrationRow: picture.calibrationRow, ...color});
const E7_GRAIN = Object.freeze({epfScale: 1.5});
export function grainRegime(data, width, height) {
  const {flatShare, curvature} = grainSample(data, width, height);
  return flatShare < 0.25 && curvature < 0.95 ? E7_GRAIN : null;
}
export const grainOf = grain => grain === 2 || grain === 4 ? grain : !!grain;
const grainy = grain => grain === true || grain === 2;
function grainLevel(data, width, height, effort) {
  const regime = !!grainRegime(data, width, height);
  if (!lumaLow) return regime;
  const keep = regime && grainSample(data, width, height).flatShare < BUSY_FLAT
    || effort !== undefined && effort !== 4 && effort !== 5 && width * height < SMALL_PIXELS;
  return keep ? (regime ? 2 : 4) : regime;
}
export const grainSteps = (width, height) => [Math.max(1, Math.floor((height - 2) / 64)), Math.max(1, Math.floor((width - 2) / 64))];
export function grainRow(sums, up, row, down, width, stepX) {
  const luma = (rgba, i) => 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2];
  for (let x = 1; x < width - 1; x += stepX) {
    const i = x * 4, c = luma(row, i), l = luma(row, i - 4), r = luma(row, i + 4), u = luma(up, i), d = luma(down, i);
    const g = Math.abs(r - l) + Math.abs(d - u);
    sums[0] += Math.abs(4 * c - l - r - u - d); sums[1] += g; sums[3]++;
    if (g < 2) sums[2]++;
  }
}
export const grainShares = ([curvature, gradient, flat, total]) => total > 0 ? {flatShare: flat / total, curvature: curvature / (gradient + 1e-9)} : {flatShare: 1, curvature: 0};
export function grainSample(data, width, height) {
  const known = journalFact(data, FACTS)?.grain;
  if (known) return known;
  if (inCall() && data && typeof data === 'object' && !journalFact(data, JOIN)) {
    const hit = grainMemo.get(data);
    if (hit && hit.width === width && hit.height === height) return hit.value;
  }
  const [stepY, stepX] = grainSteps(width, height), stride = width * 4, sums = [0, 0, 0, 0];
  if (journalFact(data, JOIN)) { const at = []; for (let y = 1; y < height - 1; y += stepY) at.push(y); readEach(at.map(y => () => data.subarray((y - 1) * stride, (y + 2) * stride)[JOIN])); }
  for (let y = 1; y < height - 1; y += stepY) {
    const rows = data.subarray((y - 1) * stride, (y + 2) * stride);
    grainRow(sums, rows.subarray(0, stride), rows.subarray(stride, 2 * stride), rows.subarray(2 * stride), width, stepX);
  }
  const res = grainShares(sums);
  if (inCall() && data && typeof data === 'object' && !journalFact(data, JOIN)) grainMemo.set(data, {width, height, value: res});
  return res;
}

export const UPLOAD_HIGH = 85;
const BUTTER_RAMP = 5;
const butterTables = /* @__PURE__ */ (() => (typeof __RAPIER_JXL_UNIFIED_METER__ === 'undefined' || __RAPIER_JXL_UNIFIED_METER__ === true)
  && globalThis.__RAPIER_JXL_BUTTER_TABLES !== false)();
const lumaLow = /* @__PURE__ */ (() => butterTables && globalThis.__RAPIER_JXL_LUMA_LOW !== false)();
const BUSY_FLAT = 0.06;
export const chromaScale = () => !((typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true)
  && globalThis.__RAPIER_JXL_CHROMA_SCALE === false);
const CX_RAD = 0.24, CB_RAD = 0.42;
const makeUploadTune = (LOW_Y, MID_Y, cs) => (c, k, q) => {
  const base = V6.tune(c, k);
  if (q <= 50) return base;
  const kx = k & 7, ky = k >> 3, is90 = q >= UPLOAD_HIGH, butter = is90 && butterTables ? Math.min(1, (q - UPLOAD_HIGH) / BUTTER_RAMP) : 0;
  const mix = (from, to) => from + (to - from) * butter;
  const [lx, ly, lb] = is90 ? [mix(0.64, 1), mix(0.60, LOW_Y), mix(0.60, 1)] : [0.58, 0.58, 0.54];
  const b2 = is90 ? mix(0.78, 1) : 0.68;
  const low = k && kx < 2 && ky < 2 ? [lx, ly, lb][c]
    : c === 2 && k && kx < 3 && ky < 3 ? b2 : 1;
  const scale = q < 70 ? 1 + (low - 1) * (q - 50) / 20 : low;
  const r = Math.sqrt((kx * kx + ky * ky) / 98);
  const hiSlope = c === 1 ? 0.04 : cs && (kx >= 3 || ky >= 3) ? mix(0.06, c === 2 ? CB_RAD : CX_RAD) : 0.06;
  const hi = is90 && k && (kx >= 2 || ky >= 2) ? 1 + hiSlope * r : 1;
  const luma = c === 1 && k && (kx >= 2 || ky >= 2) ? mix(1, 0.85) * (kx < 4 && ky < 4 ? mix(1, MID_Y) : 1) : 1;
  return base * scale * hi * luma;
};
const uploadTuneOn = lumaLow ? makeUploadTune(0.75, 0.9, true) : makeUploadTune(1, 1, true);
const uploadTuneOff = lumaLow ? makeUploadTune(0.75, 0.9, false) : makeUploadTune(1, 1, false);
const uploadTune = chromaScale() ? uploadTuneOn : uploadTuneOff;
const busyTuneOn = lumaLow ? Object.assign(makeUploadTune(1, 1, true), {busy: true}) : uploadTuneOn;
const busyTuneOff = lumaLow ? Object.assign(makeUploadTune(1, 1, false), {busy: true}) : uploadTuneOff;
export const UPLOAD_BUSY_TUNE = chromaScale() ? busyTuneOn : busyTuneOff;
export const uploadProfileTune = (kind, grain = true) => kind === 2 ? (chromaScale() && grainy(grain) ? busyTuneOn : busyTuneOff) : (chromaScale() && grainy(grain) ? uploadTuneOn : uploadTuneOff);
const makeLeanTune = cs => (c, k, q) => {
  const kx = k & 7, ky = k >> 3, is90 = q >= UPLOAD_HIGH;
  const butter = cs && is90 && butterTables ? Math.min(1, (q - UPLOAD_HIGH) / BUTTER_RAMP) : 0;
  const mix = (from, to) => from + (to - from) * butter;
  const [lx, ly, lb] = is90 ? [mix(0.64, 1), 0.60, mix(0.60, 1)] : [0.58, 0.58, 0.54];
  const low = k && kx < 2 && ky < 2 ? [lx, ly, lb][c] : c === 2 && k && kx < 3 && ky < 3 ? (is90 ? mix(0.78, 1) : 0.68) : 1;
  const r = Math.sqrt((kx * kx + ky * ky) / 98);
  const hiSlope = c === 1 ? 0.04 : (kx >= 3 || ky >= 3) ? mix(0.06, c === 2 ? CB_RAD : CX_RAD) : 0.06;
  const hi = is90 && k && (kx >= 2 || ky >= 2) ? 1 + hiSlope * r : 1;
  return V6.tune(c, k) * low * hi;
};
const leanTuneOn = makeLeanTune(true), leanTuneOff = makeLeanTune(false);
const measuredTuneOn = butterTables ? (c, k, q) => q >= UPLOAD_HIGH ? uploadTuneOn(c, k, q) : leanTuneOn(c, k, q) : leanTuneOn;
const measuredTuneOff = butterTables ? (c, k, q) => q >= UPLOAD_HIGH ? uploadTuneOff(c, k, q) : leanTuneOff(c, k, q) : leanTuneOff;
const keptMeasuredTuneOn = butterTables ? (c, k, q) => q >= UPLOAD_HIGH ? busyTuneOn(c, k, q) : leanTuneOn(c, k, q) : leanTuneOn;
const keptMeasuredTuneOff = butterTables ? (c, k, q) => q >= UPLOAD_HIGH ? busyTuneOff(c, k, q) : leanTuneOff(c, k, q) : leanTuneOff;
export const measuredUploadPicture = (picture, flat) => {
  const cs = chromaScale() && (picture.uploadGrain === undefined || grainy(picture.uploadGrain));
  return {...picture, dcRamp: [1.88, 1.50, 1.88],
    ...(!flat && {tune: picture.tune?.busy ? (cs ? keptMeasuredTuneOn : keptMeasuredTuneOff) : (cs ? measuredTuneOn : measuredTuneOff)})};
};
const leanTune = chromaScale() ? leanTuneOn : leanTuneOff;
export const quantWeightsOn = () => butterTables &&
  !((typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true) && globalThis.__RAPIER_JXL_QUANT_WEIGHTS === false);
const coarseHfTune = baseFn => (c, k, q) => {
  const v = q >= UPLOAD_HIGH ? baseFn(c, k, q) : leanTune(c, k, q);
  if (!k || c !== 1 || q < UPLOAD_HIGH) return v;
  const kx = k & 7, ky = k >> 3, r = Math.sqrt((kx * kx + ky * ky) / 98);
  return v * Math.exp(0.25 * (r - 0.32));
};
const isoBlendTune = (c, k, q) => {
  if (!k || q < 70) return leanTune(c, k, q);
  const kx = k & 7, ky = k >> 3, r = Math.sqrt((kx * kx + ky * ky) / 98);
  const v6Mod = [1.3, 1, 1.675][c] * (1 + [0.45, 0.45, 0][c] * r) * (1 + [-0.15, 0.05, 0][c] * r * r);
  return (V6.tune(c, k) / v6Mod) * [0.88, 0.92, 1.15][c] * (kx < 2 && ky < 2 && c === 1 ? 0.82 : 1);
};
const QW_TUNES = /* @__PURE__ */ Object.freeze([
  (c, k, q) => q >= UPLOAD_HIGH ? uploadTune(c, k, q) : leanTune(c, k, q),
  coarseHfTune(uploadTune),
  coarseHfTune(UPLOAD_BUSY_TUNE),
  isoBlendTune,
]);
export const quantWeightTune = (family, busy) => family === 0 ? QW_TUNES[0]
  : family === 1 ? (busy ? QW_TUNES[2] : QW_TUNES[1])
  : family === 2 ? QW_TUNES[3] : null;
export const quantWeightBlockExtras = family => family === 2
  ? {compactDct8: true, dct8Bands: 6, tableBands: 4, largeTilt: 0.30} : null;
const UPLOAD_DEADZONE = [0.68, 0.72, 0.455, 0.545, 0.50, 0.56];
const GAB_90 = butterTables ? [0.115169525, 0.061248592] : [0.075, 0.028];
export const UPLOAD_GAB_90 = {...GABORISH.gaborish, iterations: 2, boost: 1.4, weights: [GAB_90, GAB_90, GAB_90]};
export const UPLOAD_PICTURE = {...V6, ...GABORISH, deadzone: UPLOAD_DEADZONE, cflScale: 0.75, tune: uploadTune,
  calibrationRow: 'upload', gaborish: {...GABORISH.gaborish, iterations: 2, boost: 1.6}, fastGaborish: true};
export const UPLOAD_FLAT_PICTURE = {...UPLOAD_PICTURE, deadzone: V6.deadzone, cflScale: V6.cflScale, tune: V6.tune, calibrationRow: false};
export const uploadFlat = (data, width, height) => sharedFlatSamples(data, width, height) > 32;
export const HIGH_Q_PICTURE = /* @__PURE__ */ ({...V6, gaborish: UPLOAD_GAB_90, fastGaborish: true});
export const uploadBandPicture = (flat, grain, quality, highQ = false) => {
  if (flat) return UPLOAD_FLAT_PICTURE;
  if (highQ) return HIGH_Q_PICTURE;
  const cs = chromaScale();
  return {
    ...UPLOAD_PICTURE, uploadGrain: grainOf(grain),
    tune: (grain === 2 || grain === 4) ? (cs && grainy(grain) ? busyTuneOn : busyTuneOff) : (cs && grainy(grain) ? uploadTuneOn : uploadTuneOff),
    epfScale: quality >= UPLOAD_HIGH ? (grainy(grain) ? 1.0 : 1.5) : (grainy(grain) ? 1.5 : 2.0),
    gaborish: quality >= UPLOAD_HIGH ? UPLOAD_GAB_90 : UPLOAD_PICTURE.gaborish,
  };
};
export const uploadGrain = (data, width, height, effort) => !uploadFlat(data, width, height) && grainLevel(data, width, height, effort);
export const uploadPicture = (data, width, height, quality, highQ = false, effort) =>
  uploadBandPicture(uploadFlat(data, width, height), grainLevel(data, width, height, effort), quality, highQ);
export const SMALL_PIXELS = 2e6;
export const SMALL_CLUSTERS = {maxClusters: 64, newClusterCost: 100, seeds: 64, passes: 1, mapLz: false};
export const UPLOAD_CLUSTERS = {maxClusters: 64, newClusterCost: 85, seeds: 128, passes: 1, switchCost: 5, mapLz: true};
const wide32Blocks = () => (typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true) && globalThis.__RAPIER_JXL_WIDE32_BLOCKS === true;
export function smoothTileLayout(width, height) {
  const bw = Math.ceil(width / 8), bh = Math.ceil(height / 8), covered = new Uint8Array(bw * bh), out = [];
  const mark = (bx, by, w, h, id) => {
    for (let dy = 0; dy < h; dy++) for (let dx = 0; dx < w; dx++) covered[(by + dy) * bw + bx + dx] = 1;
    out.push({id, bx, by});
  };
  for (let by = 0; by + 4 <= bh; by += 4) for (let bx = 0; bx + 4 <= bw; bx += 4) mark(bx, by, 4, 4, 5);
  for (let by = 0; by + 2 <= bh; by += 2) for (let bx = 0; bx + 2 <= bw; bx += 2)
    if (!covered[by * bw + bx] && !covered[by * bw + bx + 1] && !covered[(by + 1) * bw + bx] && !covered[(by + 1) * bw + bx + 1]) mark(bx, by, 2, 2, 4);
  for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) if (!covered[by * bw + bx]) out.push({id: 0, bx, by});
  return out.sort((a, b) => (a.by - b.by) || (a.bx - b.bx));
}
export const blockSearchOptions = (data, width, height, deadzone = v6For(width, height).deadzone) => ({perceptual: true, deadzone,
  ids: [4, 5, 6, 7, 3, 12, 13, ...((typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true) && wide32Blocks() && width * height >= SMALL_PIXELS ? [10, 11] : [])], model: 'simple', rate: [1.0, 3, 2, 0.6], lambda: 0.28, sizeScale: 1});
export const chromaParity = () => !((typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true)
  && globalThis.__RAPIER_JXL_CHROMA_PARITY === false);
export const chromaDzMode = () => !((typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true)
  && globalThis.__RAPIER_JXL_CHROMA_DZ === false) ? 2 : true;
export const v6Trace = typeof __RAPIER_JXL_PROBES__ === 'undefined' ? label => { const t = globalThis.__jxlTrace; if (t) t.push([label, performance.now()]); } : () => {};

#!/usr/bin/env node
// SPDX-License-Identifier: MIT

import {fork, execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {availableParallelism, cpus, tmpdir} from 'node:os';
import {basename, dirname, join, relative, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {promisify} from 'node:util';
import {deflateSync} from 'node:zlib';

const execFileAsync = promisify(execFile);
const SELF = fileURLToPath(import.meta.url);
const HERE = dirname(SELF);
const REPO = resolve(HERE, '..');

export const FAMILIES = Object.freeze([
  'flat',
  'banded-noise',
  'gradients',
  'few-color',
  'text-like',
  'photo',
  'jpeg',
]);

export const FORMAT_SPECS = Object.freeze({
  gray8: {channels: 1, depth: 8},
  gray16: {channels: 1, depth: 16},
  ga8: {channels: 2, depth: 8},
  ga16: {channels: 2, depth: 16},
  rgb8: {channels: 3, depth: 8},
  rgb16: {channels: 3, depth: 16},
  rgba8: {channels: 4, depth: 8},
  rgba16: {channels: 4, depth: 16},
});

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

const ZIGZAG = new Uint8Array([
  0, 1, 8, 16, 9, 2, 3, 10,
  17, 24, 32, 25, 18, 11, 4, 5,
  12, 19, 26, 33, 40, 48, 41, 34,
  27, 20, 13, 6, 7, 14, 21, 28,
  35, 42, 49, 56, 57, 50, 43, 36,
  29, 22, 15, 23, 30, 37, 44, 51,
  58, 59, 52, 45, 38, 31, 39, 46,
  53, 60, 61, 54, 47, 55, 62, 63,
]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, payload) {
  const out = Buffer.alloc(12 + payload.length);
  out.writeUInt32BE(payload.length, 0);
  out.write(type, 4, 4, 'ascii');
  Buffer.from(payload).copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + payload.length)), 8 + payload.length);
  return out;
}

export function encodePng({width, height, channels, depth, samples}) {
  const colorType = {1: 0, 2: 4, 3: 2, 4: 6}[channels];
  if (colorType === undefined || (depth !== 8 && depth !== 16)) {
    throw new Error('Unsupported PNG layout: channels=' + channels + ' depth=' + depth);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = depth;
  ihdr[9] = colorType;
  const rowBytes = width * channels * (depth >> 3);
  const raw = Buffer.alloc(height * (1 + rowBytes));
  for (let y = 0; y < height; y++) {
    const off = y * (1 + rowBytes);
    raw[off] = 0;
    const base = y * width * channels;
    if (depth === 8) {
      for (let i = 0; i < width * channels; i++) raw[off + 1 + i] = samples[base + i];
    } else {
      for (let i = 0; i < width * channels; i++) raw.writeUInt16BE(samples[base + i], off + 1 + i * 2);
    }
  }
  const idat = deflateSync(raw, {level: raw.length > 524288 ? 1 : 6});
  return new Uint8Array(Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]));
}

function hashSeed(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h || 0x9e3779b9;
}

function makePrng(seed) {
  let s = (seed >>> 0) || 0x6d2b79f5;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
}

function scaleSample(v8, depth, fine = 0) {
  const clamped = Math.max(0, Math.min(255, Math.round(v8)));
  if (depth === 8) return clamped;
  return Math.max(0, Math.min(65535, clamped * 257 + (fine & 255) - 128));
}

export function makeSyntheticSamples(family, width, height, formatName, seedTag = '') {
  const spec = FORMAT_SPECS[formatName];
  if (!spec) throw new Error('Unknown sample format: ' + formatName);
  const {channels, depth} = spec;
  const rand = makePrng(hashSeed(`${family}:${width}x${height}:${formatName}:${seedTag}`));
  const out = depth === 16 ? new Uint16Array(width * height * channels) : new Uint8Array(width * height * channels);
  const full = depth === 16 ? 65535 : 255;

  const writePixel = (x, y, r8, g8, b8, a8, fineSeed) => {
    const idx = (y * width + x) * channels;
    const f0 = (fineSeed * 73 + x * 19 + y * 37) & 255;
    if (channels === 1) {
      const luma = 0.299 * r8 + 0.587 * g8 + 0.114 * b8;
      out[idx] = scaleSample(luma, depth, f0);
    } else if (channels === 2) {
      const luma = 0.299 * r8 + 0.587 * g8 + 0.114 * b8;
      out[idx] = scaleSample(luma, depth, f0);
      out[idx + 1] = a8 >= 255 ? full : scaleSample(a8, depth, f0 ^ 0x55);
    } else if (channels === 3) {
      out[idx] = scaleSample(r8, depth, f0);
      out[idx + 1] = scaleSample(g8, depth, f0 ^ 0x33);
      out[idx + 2] = scaleSample(b8, depth, f0 ^ 0xaa);
    } else {
      out[idx] = scaleSample(r8, depth, f0);
      out[idx + 1] = scaleSample(g8, depth, f0 ^ 0x33);
      out[idx + 2] = scaleSample(b8, depth, f0 ^ 0xaa);
      out[idx + 3] = a8 >= 255 ? full : scaleSample(a8, depth, f0 ^ 0x55);
    }
  };

  if (family === 'flat') {
    const r = Math.floor(rand() * 200) + 28;
    const g = Math.floor(rand() * 200) + 24;
    const b = Math.floor(rand() * 200) + 32;
    const a = (channels === 2 || channels === 4) && ((width + height) & 1) ? 196 : 255;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) writePixel(x, y, r, g, b, a, 128);
    }
    return {width, height, channels, depth, samples: out};
  }

  if (family === 'banded-noise') {
    const naturalScale = width >= 48 && height >= 48;
    for (let y = 0; y < height; y++) {
      const band = height <= 8 ? (y & 1) : ((y >> 4) & 1);
      for (let x = 0; x < width; x++) {
        let r, g, b, a = 255;
        if (naturalScale) {
          const bokeh = x < (width * 0.44) || y > (height * 0.65);
          const grain = (rand() - 0.5) * (bokeh ? 5.5 : 18);
          const wave = bokeh
            ? 18 * Math.sin(x * 0.045 + 1) + 14 * Math.cos(y * 0.05 - 1)
            : 48 * Math.sin(x * 0.31 + y * 0.17) + 34 * Math.cos(x * 0.19 - y * 0.43) + 22 * Math.sin((x * y) * 0.013);
          r = 118 + wave + grain + 24 * (x / Math.max(1, width));
          g = 112 + wave * 0.85 + (rand() - 0.5) * (bokeh ? 4.5 : 14) + 18 * (y / Math.max(1, height));
          b = 96 - wave * 0.55 + (rand() - 0.5) * (bokeh ? 6.5 : 20) + 20 * ((width - x) / Math.max(1, width));
        } else {
          const base = band ? 182 : 68;
          const amp = band ? 52 : 19;
          r = base + (rand() * 2 - 1) * amp + ((x * 13) & 15);
          g = base - 14 + (rand() * 2 - 1) * amp + ((y * 11) & 15);
          b = 235 - base + (rand() * 2 - 1) * amp;
        }
        if (channels === 2 || channels === 4) {
          a = ((x + y) % 7 === 0) ? 180 + Math.floor(rand() * 70) : 255;
        }
        writePixel(x, y, r, g, b, a, Math.floor(rand() * 256));
      }
    }
    return {width, height, channels, depth, samples: out};
  }

  if (family === 'gradients') {
    const denomX = Math.max(1, width - 1);
    const denomY = Math.max(1, height - 1);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const fx = x / denomX;
        const fy = y / denomY;
        const r = 16 + 224 * fx + 8 * Math.sin(fy * Math.PI * 2);
        const g = 20 + 216 * fy + 8 * Math.cos(fx * Math.PI * 2);
        const b = 28 + 200 * (0.55 * (1 - fx) + 0.45 * fy);
        const a = (channels === 2 || channels === 4) ? Math.round(64 + 191 * (0.5 * fx + 0.5 * fy)) : 255;
        writePixel(x, y, r, g, b, a, Math.round((fx * 127 + fy * 128)));
      }
    }
    return {width, height, channels, depth, samples: out};
  }

  if (family === 'few-color') {
    const palette = [
      [246, 244, 238, 255],
      [34, 49, 63, 255],
      [214, 69, 65, 255],
      [38, 166, 91, 255],
      [245, 171, 53, 255],
      [103, 65, 114, 204],
    ];
    const count = Math.min(palette.length, 2 + ((width + height) % 5));
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const cell = (((x >> 2) * 3 + (y >> 2) * 5 + ((x + y) >> 4)) >>> 0) % count;
        const [r, g, b, a] = palette[cell];
        writePixel(x, y, r, g, b, (channels === 2 || channels === 4) ? a : 255, cell * 41);
      }
    }
    return {width, height, channels, depth, samples: out};
  }

  if (family === 'text-like') {
    for (let y = 0; y < height; y++) {
      const lineRow = y % 12;
      const inLine = lineRow >= 2 && lineRow <= 9;
      const headerBand = y < Math.min(14, Math.floor(height / 4));
      for (let x = 0; x < width; x++) {
        let r = headerBand ? 228 - (x & 7) : 250;
        let g = headerBand ? 234 - (y & 3) : 250;
        let b = headerBand ? 244 : 248;
        let a = 255;
        const glyphCol = x % 7;
        const wordGap = (Math.floor(x / 7) + Math.floor(y / 12) * 3) % 6 === 4;
        if (inLine && !wordGap && glyphCol <= 4) {
          const code = (Math.floor(x / 7) * 13 + Math.floor(y / 12) * 7) & 15;
          const stem = glyphCol === 0 || (glyphCol === 4 && (code & 1));
          const bar = (lineRow === 2 && (code & 2)) || (lineRow === 5 && (code & 4)) || (lineRow === 9 && (code & 8));
          if (stem || bar) {
            r = (code === 3) ? 18 : 26;
            g = (code === 3) ? 74 : 30;
            b = (code === 3) ? 166 : 36;
          }
        }
        if ((channels === 2 || channels === 4) && x < 2) a = 128;
        writePixel(x, y, r, g, b, a, 128);
      }
    }
    return {width, height, channels, depth, samples: out};
  }

  throw new Error('Unsupported synthetic family: ' + family);
}

const DC_TABLE = [
  [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
];
const AC_BASE_COUNTS = [0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 0x7d];
const AC_BASE_SYMBOLS = [
  0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06, 0x13, 0x51, 0x61, 0x07,
  0x22, 0x71, 0x14, 0x32, 0x81, 0x91, 0xa1, 0x08, 0x23, 0x42, 0xb1, 0xc1, 0x15, 0x52, 0xd1, 0xf0,
  0x24, 0x33, 0x62, 0x72, 0x82, 0x09, 0x0a, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x25, 0x26, 0x27, 0x28,
  0x29, 0x2a, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49,
  0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69,
  0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89,
  0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7,
  0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5,
  0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe1, 0xe2,
  0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8,
  0xf9, 0xfa,
];

function fullProgAcTable() {
  const symbols = [];
  for (let r = 0; r < 16; r++) for (let s = 0; s < 16; s++) symbols.push((r << 4) | s);
  return [[0, 0, 0, 0, 0, 0, 0, 0, 255, 1, 0, 0, 0, 0, 0, 0], symbols];
}

function huffCodes([counts, symbols]) {
  const map = new Map();
  let code = 0;
  let k = 0;
  for (let len = 1; len <= 16; len++) {
    for (let i = 0; i < counts[len - 1]; i++) map.set(symbols[k++], [len, code++]);
    code <<= 1;
  }
  return map;
}

const bitMagnitude = v => {
  let a = Math.abs(v);
  let n = 0;
  while (a) { n++; a >>= 1; }
  return n;
};
const magBits = (v, n) => (v >= 0 ? v : v + (1 << n) - 1);
const jpegSegment = (marker, payload) => [0xff, marker, (payload.length + 2) >> 8, (payload.length + 2) & 255, ...payload];

export function encodeJpeg({width, height, variant = 'baseline', seed = 1}) {
  const gray = variant === 'baseline-gray';
  const sub420 = variant === '420' || variant === '420-progressive';
  const progressive = variant === 'progressive' || variant === '420-progressive';
  const rand = makePrng(hashSeed(`jpeg:${width}x${height}:${variant}:${seed}`));
  const quantLuma = Int32Array.from({length: 64}, (_, k) => k === 0 ? 12 : Math.min(64, 6 + ((k & 7) + (k >> 3)) * 3));
  const quantChroma = Int32Array.from({length: 64}, (_, k) => k === 0 ? 16 : Math.min(80, 10 + ((k & 7) + (k >> 3)) * 4));
  const hmax = sub420 ? 2 : 1;
  const vmax = sub420 ? 2 : 1;
  const mcusX = Math.ceil(width / (8 * hmax));
  const mcusY = Math.ceil(height / (8 * vmax));

  const makeComp = (h, v, quant, idx) => {
    const cw = h === hmax ? width : Math.ceil(width / 2);
    const ch = v === vmax ? height : Math.ceil(height / 2);
    const blocksW = Math.ceil(cw / 8);
    const blocksH = Math.ceil(ch / 8);
    const stride = mcusX * h;
    const rows = mcusY * v;
    const coeffs = new Int16Array(stride * rows * 64);
    for (let by = 0; by < rows; by++) {
      for (let bx = 0; bx < stride; bx++) {
        const at = (by * stride + bx) * 64;
        coeffs[at] = Math.round((bx * 9 - by * 7 + idx * 13) % 48) - 24;
        for (let k = 1; k < 64; k++) {
          const freq = (k & 7) + (k >> 3);
          if (freq > 8 && rand() < 0.78) continue;
          if (rand() < 0.45) continue;
          const span = Math.max(2, Math.floor(28 / (1 + freq)));
          coeffs[at + k] = Math.floor((rand() * 2 - 1) * span);
        }
      }
    }
    return {h, v, quant, blocksW, blocksH, coeffs, stride, rows, qId: idx === 0 ? 0 : 1};
  };

  const components = gray
    ? [makeComp(1, 1, quantLuma, 0)]
    : sub420
      ? [makeComp(2, 2, quantLuma, 0), makeComp(1, 1, quantChroma, 1), makeComp(1, 1, quantChroma, 2)]
      : [makeComp(1, 1, quantLuma, 0), makeComp(1, 1, quantChroma, 1), makeComp(1, 1, quantChroma, 2)];

  const out = [0xff, 0xd8];
  out.push(...jpegSegment(0xe0, [0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]));
  const qTables = gray ? [[0, quantLuma]] : [[0, quantLuma], [1, quantChroma]];
  for (const [id, qt] of qTables) {
    const q = [];
    for (let k = 0; k < 64; k++) q.push(qt[ZIGZAG[k]]);
    out.push(...jpegSegment(0xdb, [id, ...q]));
  }
  const sof = [8, height >> 8, height & 255, width >> 8, width & 255, components.length];
  components.forEach((c, i) => sof.push(i + 1, (c.h << 4) | c.v, c.qId));
  out.push(...jpegSegment(progressive ? 0xc2 : 0xc0, sof));
  const acSpec = progressive ? fullProgAcTable() : [AC_BASE_COUNTS, AC_BASE_SYMBOLS];
  out.push(...jpegSegment(0xc4, [0x00, ...DC_TABLE[0], ...DC_TABLE[1]]));
  out.push(...jpegSegment(0xc4, [0x10, ...acSpec[0], ...acSpec[1]]));
  const dcCodes = huffCodes(DC_TABLE);
  const acCodes = huffCodes(acSpec);

  const writeScan = (comps, ss, se, ah, al) => {
    const header = [comps.length];
    for (const c of comps) header.push(components.indexOf(c) + 1, 0x00);
    header.push(ss, se, (ah << 4) | al);
    out.push(...jpegSegment(0xda, header));
    const bytes = [];
    let acc = 0;
    let nBits = 0;
    const putBits = (len, val) => {
      for (let i = len - 1; i >= 0; i--) {
        acc = (acc << 1) | ((val >> i) & 1);
        if (++nBits === 8) {
          bytes.push(acc);
          if (acc === 0xff) bytes.push(0);
          acc = 0;
          nBits = 0;
        }
      }
    };
    const padByte = () => { while (nBits) putBits(1, 1); };
    let eobrun = 0;
    const pending = [];
    const preds = new Map(comps.map(c => [c, 0]));
    const flushEob = () => {
      if (!eobrun) return;
      let r = 0;
      while ((1 << (r + 1)) <= eobrun) r++;
      const [len, code] = acCodes.get(r << 4);
      putBits(len, code);
      if (r) putBits(r, eobrun - (1 << r));
      eobrun = 0;
      for (const b of pending) putBits(1, b);
      pending.length = 0;
    };
    const codeBlock = (c, at) => {
      const co = c.coeffs;
      if (ss === 0) {
        if (ah === 0) {
          const val = co[at] >> al;
          const diff = val - preds.get(c);
          preds.set(c, val);
          const n = bitMagnitude(diff);
          const [len, code] = dcCodes.get(n);
          putBits(len, code);
          if (n) putBits(n, magBits(diff, n));
        } else {
          putBits(1, (co[at] >> al) & 1);
        }
        if (progressive) return;
      }
      const first = progressive ? ss : 1;
      const last = progressive ? se : 63;
      if (!progressive || ah === 0) {
        let run = 0;
        for (let k = first; k <= last; k++) {
          const val = progressive ? Math.trunc(co[at + ZIGZAG[k]] / (1 << al)) : co[at + ZIGZAG[k]];
          if (val === 0) { run++; continue; }
          flushEob();
          while (run >= 16) {
            const [len, code] = acCodes.get(0xf0);
            putBits(len, code);
            run -= 16;
          }
          const n = bitMagnitude(val);
          const [len, code] = acCodes.get((run << 4) | n);
          putBits(len, code);
          putBits(n, magBits(val, n));
          run = 0;
        }
        if (run) {
          if (progressive) {
            eobrun++;
            if (eobrun === 0x7fff) flushEob();
          } else {
            const [len, code] = acCodes.get(0x00);
            putBits(len, code);
          }
        }
        return;
      }
      const p1 = 1 << al;
      let run = 0;
      let corr = [];
      let lastNew = -1;
      for (let k = ss; k <= se; k++) if (Math.abs(Math.trunc(co[at + ZIGZAG[k]] / p1)) === 1) lastNew = k;
      for (let k = ss; k <= se; k++) {
        const v = Math.trunc(co[at + ZIGZAG[k]] / p1);
        const a = Math.abs(v);
        if (a === 0) { run++; continue; }
        while (run > 15 && k <= lastNew) {
          flushEob();
          const [len, code] = acCodes.get(0xf0);
          putBits(len, code);
          run -= 16;
          for (const b of corr) putBits(1, b);
          corr = [];
        }
        if (a > 1) { corr.push(a & 1); continue; }
        flushEob();
        const [len, code] = acCodes.get((run << 4) | 1);
        putBits(len, code);
        putBits(1, v > 0 ? 1 : 0);
        for (const b of corr) putBits(1, b);
        corr = [];
        run = 0;
      }
      if (run > 0 || corr.length) {
        eobrun++;
        pending.push(...corr);
        if (eobrun === 0x7fff || pending.length > 900) flushEob();
      }
    };

    const single = comps.length === 1;
    const units = single ? comps[0].blocksW * comps[0].blocksH : mcusX * mcusY;
    for (let u = 0; u < units; u++) {
      if (single) {
        const c = comps[0];
        const by = Math.floor(u / c.blocksW);
        const bx = u % c.blocksW;
        codeBlock(c, (by * c.stride + bx) * 64);
      } else {
        const my = Math.floor(u / mcusX);
        const mx = u % mcusX;
        for (const c of comps) {
          for (let vy = 0; vy < c.v; vy++) {
            for (let hx = 0; hx < c.h; hx++) {
              codeBlock(c, ((my * c.v + vy) * c.stride + mx * c.h + hx) * 64);
            }
          }
        }
      }
    }
    flushEob();
    padByte();
    for (const byte of bytes) out.push(byte);
  };

  if (!progressive) {
    writeScan(components, 0, 63, 0, 0);
  } else {
    writeScan(components, 0, 0, 0, 1);
    for (const c of components) writeScan([c], 1, 5, 0, 1);
    for (const c of components) writeScan([c], 6, 63, 0, 1);
    writeScan(components, 0, 0, 1, 0);
    for (const c of components) writeScan([c], 1, 63, 1, 0);
  }
  out.push(0xff, 0xd9);
  return new Uint8Array(out);
}

function resolveV7Dir(dir) {
  const full = resolve(dir);
  const isV7 = d => existsSync(join(d, 'still.mjs')) && (existsSync(join(d, 'max.mjs')) || existsSync(join(d, 'index.mjs')));
  if (isV7(full)) return full;
  if (isV7(join(full, 'v7'))) return join(full, 'v7');
  throw new Error('Expected a rapier-jxl v7 source directory at ' + dir);
}

function discoverPhotosDir(explicit) {
  if (explicit) {
    const full = resolve(explicit);
    if (!existsSync(full)) throw new Error('Photos directory not found: ' + explicit);
    return full;
  }
  const candidates = [
    process.env.JXL_PHOTOS,
    resolve(REPO, '../../photos'),
    resolve(REPO, '../photos'),
    resolve(process.cwd(), 'photos'),
    resolve(REPO, 'images/jxl/photos'),
  ].filter(Boolean);
  for (const dir of candidates) {
    if (existsSync(join(dir, 'kodak/kodim03.png')) || existsSync(join(dir, 'kodim03.png'))) return dir;
  }
  return null;
}

const SRGB_LUT_BITS = 14;
const SRGB_LUT_MAX = 1 << SRGB_LUT_BITS;
const SRGB_LUT = (() => {
  const lut = new Uint8Array(SRGB_LUT_MAX + 1);
  for (let i = 0; i <= SRGB_LUT_MAX; i++) {
    const c = i / SRGB_LUT_MAX;
    const encoded = c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
    lut[i] = Math.max(0, Math.min(255, Math.round(encoded * 255)));
  }
  return lut;
})();

const linearToSrgbByte = v => {
  if (v <= 0) return 0;
  if (v >= 1) return 255;
  return SRGB_LUT[(v * SRGB_LUT_MAX + 0.5) | 0];
};

async function preparePhotoAssetsInProcess(photosDir, v7Dir, scratchDir) {
  if (!photosDir) return null;
  const kodakDir = existsSync(join(photosDir, 'kodak/kodim01.png')) ? join(photosDir, 'kodak') : photosDir;
  const kodak = {};
  for (const name of ['kodim01', 'kodim03', 'kodim08', 'kodim23']) {
    const p = join(kodakDir, name + '.png');
    if (!existsSync(p)) throw new Error('Missing Kodak fixture: ' + p);
    kodak[name] = p;
  }

  const largeStems = [
    'big-mac-hamburger-a479d502',
    'sri-lankan-beauty-05f2de5e',
    'amazon-kingfisher-27012341489-a5ccc173',
    'amboy-california-usa-2012-4-57960066',
  ];
  let largePng = null;
  let largeName = null;
  for (const stem of largeStems) {
    const existingPng = join(photosDir, stem + '.png');
    if (existsSync(existingPng)) {
      largePng = existingPng;
      largeName = stem.split('-').slice(0, 2).join('-');
      break;
    }
  }
  if (!largePng) {
    let chosenJpg = null;
    for (const stem of largeStems) {
      const jpgPath = join(photosDir, stem + '.jpg');
      if (existsSync(jpgPath)) {
        chosenJpg = jpgPath;
        largeName = stem.split('-').slice(0, 2).join('-');
        break;
      }
    }
    if (!chosenJpg) {
      const anyJpg = readdirSync(photosDir).find(n => /\.jpe?g$/i.test(n));
      if (anyJpg) {
        chosenJpg = join(photosDir, anyJpg);
        largeName = basename(anyJpg).replace(/\.jpe?g$/i, '');
      }
    }
    if (!chosenJpg) {
      const largeJxlDir = existsSync(join(photosDir, 'large')) ? join(photosDir, 'large') : photosDir;
      const jxlNames = ['big-mac', 'sri-lankan-beauty', 'kingfisher', 'amboy', 'film-scan-2048'];
      const chosenJxlName = jxlNames.find(n => existsSync(join(largeJxlDir, n + '.jxl')));
      if (chosenJxlName) {
        const decodeMod = await import(pathToFileURL(resolve(v7Dir, 'decode.mjs')).href);
        const decoded = await decodeMod.decode(readFileSync(join(largeJxlDir, chosenJxlName + '.jxl')));
        const {width, height, data} = decoded;
        const rgb = new Uint8Array(width * height * 3);
        for (let i = 0; i < width * height; i++) {
          rgb[i * 3] = data[i * 4];
          rgb[i * 3 + 1] = data[i * 4 + 1];
          rgb[i * 3 + 2] = data[i * 4 + 2];
        }
        await decodeMod.close?.();
        largeName = chosenJxlName;
        largePng = join(scratchDir, largeName + '-srgb8.png');
        writeFileSync(largePng, encodePng({width, height, channels: 3, depth: 8, samples: rgb}));
      }
    }
    if (!largePng && !chosenJpg) throw new Error('Missing large JPEG, PNG, or JXL original in ' + photosDir);
  }
  if (!largePng) {
    const chosenJpg = (() => {
      for (const stem of largeStems) {
        const jpgPath = join(photosDir, stem + '.jpg');
        if (existsSync(jpgPath)) return jpgPath;
      }
      const anyJpg = readdirSync(photosDir).find(n => /\.jpe?g$/i.test(n));
      return anyJpg ? join(photosDir, anyJpg) : null;
    })();
    const imp = rel => import(pathToFileURL(resolve(v7Dir, rel)).href);
    const [decodeMod, jpegMod, {setDecoder}, {jpegPixels}, {orientSamples}, {linearSrgbProfile}] = await Promise.all([
      imp('decode.mjs'),
      imp('jpeg.mjs'),
      imp('../decoder-setting.mjs'),
      imp('jpeg-pixels.mjs'),
      imp('../sample-transforms.mjs'),
      imp('../icc-transform.mjs'),
    ]);
    setDecoder(decodeMod.decode, jpegMod.restore, jpegMod.recompress);
    const rawJpeg = readFileSync(chosenJpg);
    const decoded = await orientSamples(await jpegPixels(rawJpeg, {maxPixels: 40_000_000}), {maxPixels: 40_000_000});
    const {width, height, data, icc} = decoded;
    const rgb = new Uint8Array(width * height * 3);
    const profile = icc ? linearSrgbProfile(icc) : null;
    if (profile && !profile.gray) {
      const [t0, t1, t2] = profile.tables;
      const m = profile.matrix;
      for (let i = 0; i < width * height; i++) {
        const rL = t0[data[i * 4]];
        const gL = t1[data[i * 4 + 1]];
        const bL = t2[data[i * 4 + 2]];
        rgb[i * 3] = linearToSrgbByte(m[0] * rL + m[1] * gL + m[2] * bL);
        rgb[i * 3 + 1] = linearToSrgbByte(m[3] * rL + m[4] * gL + m[5] * bL);
        rgb[i * 3 + 2] = linearToSrgbByte(m[6] * rL + m[7] * gL + m[8] * bL);
      }
    } else {
      for (let i = 0; i < width * height; i++) {
        rgb[i * 3] = data[i * 4];
        rgb[i * 3 + 1] = data[i * 4 + 1];
        rgb[i * 3 + 2] = data[i * 4 + 2];
      }
    }
    await jpegMod.close();
    largePng = join(scratchDir, largeName + '-srgb8.png');
    writeFileSync(largePng, encodePng({width, height, channels: 3, depth: 8, samples: rgb}));
  }

  const {readPNG16} = await import(pathToFileURL(resolve(v7Dir, '../source.mjs')).href);
  const k23 = await readPNG16(readFileSync(kodak.kodim23));
  const cw = 127;
  const ch = 129;
  const cropRgb = new Uint8Array(cw * ch * 3);
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      const src = ((y + 120) * k23.width + (x + 200)) * 4;
      const dst = (y * cw + x) * 3;
      cropRgb[dst] = k23.data[src];
      cropRgb[dst + 1] = k23.data[src + 1];
      cropRgb[dst + 2] = k23.data[src + 2];
    }
  }
  const kodakCropPng = join(scratchDir, 'kodim23-127x129.png');
  writeFileSync(kodakCropPng, encodePng({width: cw, height: ch, channels: 3, depth: 8, samples: cropRgb}));

  return {kodak, kodakCropPng, largePng, largeName};
}

function preparePhotoAssets(photosDir, v7Dir, scratchDir) {
  if (!photosDir) return Promise.resolve(null);
  return new Promise((resolvePrep, rejectPrep) => {
    const child = fork(SELF, ['--prep-photos', photosDir, v7Dir, scratchDir], {
      execArgv: workerExecArgv(),
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    });
    let stderr = '';
    let result = null;
    child.stderr.on('data', chunk => { stderr += String(chunk); });
    child.on('message', msg => {
      if (msg.error) rejectPrep(new Error(msg.error));
      else result = msg.assets;
    });
    child.on('error', rejectPrep);
    child.on('exit', code => {
      if (code === 0 && result) resolvePrep(result);
      else rejectPrep(new Error('Photo preparation failed (' + code + '): ' + stderr.slice(0, 400)));
    });
  });
}

export function buildPlan(mode = 'quick', assets = null) {
  const full = mode === 'full';
  const rows = [];
  const seen = new Set();

  const add = row => {
    const helpers = row.helpers ?? 0;
    const format = row.format ?? 'rgb8';
    const subkind = row.subkind ?? 'png';
    const sizeLabel = row.sizeLabel ?? `${row.width}x${row.height}`;
    const id = `${row.family}/${sizeLabel}/${format}/${row.entry}${subkind !== 'png' && subkind !== 'file' ? '-' + subkind : ''}/e${row.effort}/${row.fidelity}/h${helpers}`;
    if (seen.has(id)) return;
    seen.add(id);
    rows.push({...row, format, helpers, subkind, sizeLabel, id});
  };

  const quickSizes = [
    [1, 1], [2, 6], [3, 5], [7, 11], [8, 8], [13, 17], [16, 16],
    [29, 31], [33, 65], [64, 48], [89, 97], [127, 128], [127, 129], [128, 128], [129, 127], [130, 130],
  ];
  const fullExtraSizes = [
    [1, 7], [2, 3], [5, 13], [9, 15], [17, 23], [19, 29], [24, 16], [31, 37], [32, 32],
    [41, 43], [47, 53], [63, 65], [64, 64], [67, 71], [73, 79], [83, 89], [97, 101],
    [103, 107], [113, 127], [127, 127], [129, 129],
  ];
  const synthFamilies = ['flat', 'banded-noise', 'gradients', 'few-color', 'text-like'];
  const allFormats = Object.keys(FORMAT_SPECS);
  const fidelities = ['q90', 'q98', 'exact'];

  add({family: 'banded-noise', width: 2, height: 6, format: 'rgb8', entry: 'encode', effort: 8, fidelity: 'exact', helpers: 0});
  add({family: 'banded-noise', width: 127, height: 129, format: 'rgb8', entry: 'encode', effort: 8, fidelity: 'q90', helpers: 0});
  if (full) {
    add({family: 'banded-noise', width: 2, height: 6, format: 'rgba16', entry: 'still', effort: 8, fidelity: 'exact', helpers: 0});
    add({family: 'banded-noise', width: 127, height: 129, format: 'rgb8', entry: 'still', effort: 8, fidelity: 'q98', helpers: 0});
    add({family: 'gradients', width: 127, height: 129, format: 'rgb8', entry: 'encode', effort: 8, fidelity: 'q90', helpers: 0});
  }

  const quickEntryCycle = ['encode', 'still', 'upload', 'resumable', 'format', 'encode', 'still', 'format'];
  const sizes = full ? [...quickSizes, ...fullExtraSizes] : quickSizes;
  sizes.forEach(([w, h], idx) => {
    const fam = synthFamilies[idx % synthFamilies.length];
    const fmt = allFormats[idx % allFormats.length];
    const spec = FORMAT_SPECS[fmt];
    const fid = fidelities[idx % fidelities.length];
    const entryChoice = quickEntryCycle[idx % quickEntryCycle.length];
    const subkind = entryChoice === 'format' ? (fid === 'exact' ? 'channels' : 'photo') : 'png';
    const highLossyCost = fid !== 'exact' && (spec.depth === 16 || spec.channels === 2 || spec.channels === 4 || fam === 'text-like');
    const effort = entryChoice === 'upload' || highLossyCost ? 1 + (idx % 3) : 1 + (idx % 6);
    add({family: fam, width: w, height: h, format: fmt, entry: entryChoice, subkind, effort, fidelity: fid, helpers: 0});

    if (full) {
      for (const extraFam of synthFamilies) {
        const f2 = allFormats[(idx + extraFam.length) % allFormats.length];
        const s2 = FORMAT_SPECS[f2];
        const extraFid = fidelities[(idx + w) % fidelities.length];
        const eMax = extraFid !== 'exact' && (s2.depth === 16 || s2.channels === 2 || s2.channels === 4 || extraFam === 'text-like')
          ? 4
          : (w * h <= 1024 ? 9 : 7);
        const e2 = 1 + ((idx + w + h) % eMax);
        add({family: extraFam, width: w, height: h, format: f2, entry: 'encode', effort: e2, fidelity: extraFid, helpers: 0});
      }
    }
  });

  const effortFamilies = ['flat', 'banded-noise', 'gradients', 'few-color', 'gradients', 'flat', 'few-color', 'gradients', 'few-color'];
  for (let effort = 1; effort <= 9; effort++) {
    const fam = effortFamilies[effort - 1];
    const [w, h] = effort >= 7 ? [7, 11] : [13, 17];
    const fid = effort === 9 ? 'q98' : fidelities[(effort - 1) % fidelities.length];
    const fmt = fid === 'exact' || effort <= 3 ? allFormats[(effort - 1) % allFormats.length] : 'rgb8';
    add({family: fam, width: w, height: h, format: fmt, entry: effort % 2 ? 'encode' : 'still', effort, fidelity: fid, helpers: 0});
    if (full) {
      for (const extraFid of fidelities) {
        add({family: fam, width: effort >= 8 ? 16 : 64, height: effort >= 8 ? 16 : 48, format: 'rgb8', entry: 'format', subkind: 'photo', effort, fidelity: extraFid, helpers: 0});
        add({family: fam, width: effort >= 8 ? 13 : 33, height: effort >= 8 ? 17 : 65, format: 'rgb8', entry: 'resumable', effort: Math.min(effort, 7), fidelity: extraFid, helpers: 0});
      }
    }
  }
  add({family: 'gradients', width: 3, height: 5, format: 'rgb8', entry: 'encode', effort: 10, fidelity: 'q90', helpers: 0});
  if (full) {
    add({family: 'banded-noise', width: 7, height: 11, format: 'rgba8', entry: 'still', effort: 10, fidelity: 'exact', helpers: 0});
    add({family: 'few-color', width: 8, height: 8, format: 'rgb8', entry: 'encode', effort: 10, fidelity: 'q98', helpers: 0});
    add({family: 'gradients', width: 13, height: 17, format: 'rgb16', entry: 'encode', effort: 10, fidelity: 'exact', helpers: 0});
  }

  add({family: 'gradients', width: 64, height: 48, format: 'rgb8', entry: 'rapier', effort: 6, fidelity: 'q90', helpers: 0});
  add({family: 'few-color', width: 29, height: 31, format: 'rgba8', entry: 'rapier', effort: 2, fidelity: 'exact', helpers: 0});
  add({family: 'gradients', width: 64, height: 48, format: 'rgb8', entry: 'rapier', effort: 6, fidelity: 'q90', helpers: 3});
  add({family: 'gradients', width: 64, height: 48, format: 'rgb8', entry: 'encode', effort: 6, fidelity: 'q90', helpers: 3});
  add({family: 'few-color', width: 64, height: 48, format: 'rgb8', entry: 'encode', effort: 3, fidelity: 'q90', helpers: 7});
  add({family: 'gradients', width: 130, height: 130, format: 'rgb8', entry: 'upload', effort: 3, fidelity: 'q90', helpers: 7});
  add({family: 'few-color', width: 64, height: 48, format: 'rgba8', entry: 'format', subkind: 'photo', effort: 3, fidelity: 'q98', helpers: 3});
  add({family: 'few-color', width: 29, height: 31, format: 'rgba8', entry: 'format', subkind: 'graphics', effort: 4, fidelity: 'exact', helpers: 0});
  add({family: 'gradients', width: 16, height: 16, format: 'rgb8', entry: 'resumable', effort: 4, fidelity: 'q90', helpers: 0});
  add({family: 'gradients', width: 13, height: 17, format: 'ga16', entry: 'resumable', effort: 3, fidelity: 'exact', helpers: 0});
  add({family: 'flat', width: 16, height: 16, format: 'rgb8', entry: 'cli', effort: 2, fidelity: 'q90', helpers: 0});
  if (full) {
    for (const helpers of [0, 3, 7]) {
      add({family: 'banded-noise', width: 127, height: 129, format: 'rgb8', entry: 'encode', effort: 8, fidelity: 'q90', helpers});
      add({family: 'banded-noise', width: 127, height: 129, format: 'rgb8', entry: 'rapier', effort: 8, fidelity: 'q90', helpers});
      add({family: 'gradients', width: 130, height: 130, format: 'rgb8', entry: 'upload', effort: 3, fidelity: 'q98', helpers});
      add({family: 'few-color', width: 64, height: 48, format: 'rgb8', entry: 'format', subkind: 'photo', effort: 6, fidelity: 'q90', helpers});
      add({family: 'flat', width: 29, height: 31, format: 'rgb8', entry: 'cli', effort: 4, fidelity: 'q90', helpers});
    }
  }

  add({family: 'jpeg', width: 24, height: 16, sizeLabel: '24x16-baseline', format: 'rgb8', subkind: 'baseline', entry: 'encode', effort: 7, fidelity: 'exact', helpers: 0});
  add({family: 'jpeg', width: 19, height: 23, sizeLabel: '19x23-baseline-gray', format: 'gray8', subkind: 'baseline-gray', entry: 'upload', effort: 3, fidelity: 'exact', helpers: 0});
  add({family: 'jpeg', width: 24, height: 16, sizeLabel: '24x16-progressive', format: 'rgb8', subkind: 'progressive', entry: 'still', effort: 7, fidelity: 'exact', helpers: 0});
  add({family: 'jpeg', width: 24, height: 16, sizeLabel: '24x16-progressive', format: 'rgb8', subkind: 'progressive', entry: 'resumable', effort: 6, fidelity: 'exact', helpers: 0});
  add({family: 'jpeg', width: 27, height: 19, sizeLabel: '27x19-420', format: 'rgb8', subkind: '420', entry: 'format', effort: 8, fidelity: 'exact', helpers: 0});
  add({family: 'jpeg', width: 32, height: 24, sizeLabel: '32x24-420-progressive', format: 'rgb8', subkind: '420-progressive', entry: 'encode', effort: 9, fidelity: 'exact', helpers: 0});
  if (full) {
    const jpegSpecs = [
      {variant: 'baseline', width: 24, height: 16, format: 'rgb8'},
      {variant: 'baseline-gray', width: 19, height: 23, format: 'gray8'},
      {variant: 'progressive', width: 24, height: 16, format: 'rgb8'},
      {variant: '420', width: 27, height: 19, format: 'rgb8'},
      {variant: '420-progressive', width: 32, height: 24, format: 'rgb8'},
    ];
    for (const js of jpegSpecs) {
      for (let e = 1; e <= 9; e++) {
        add({family: 'jpeg', width: js.width, height: js.height, sizeLabel: `${js.width}x${js.height}-${js.variant}`, format: js.format, subkind: js.variant, entry: 'encode', effort: e, fidelity: 'exact', helpers: 0});
      }
      add({family: 'jpeg', width: js.width, height: js.height, sizeLabel: `${js.width}x${js.height}-${js.variant}`, format: js.format, subkind: js.variant, entry: 'upload', effort: 2, fidelity: 'exact', helpers: 0});
      add({family: 'jpeg', width: js.width, height: js.height, sizeLabel: `${js.width}x${js.height}-${js.variant}`, format: js.format, subkind: js.variant, entry: 'cli', effort: 7, fidelity: 'exact', helpers: 3});
    }
  }

  if (assets) {
    add({family: 'photo', width: 127, height: 129, sizeLabel: 'kodim23-127x129', format: 'rgb8', subkind: 'file', filePath: assets.kodakCropPng, entry: 'encode', effort: 8, fidelity: 'q90', helpers: 0});
    add({family: 'photo', width: 768, height: 512, sizeLabel: 'kodim01', format: 'rgb8', subkind: 'file', filePath: assets.kodak.kodim01, entry: 'encode', effort: 3, fidelity: 'q90', helpers: 0});
    add({family: 'photo', width: 768, height: 512, sizeLabel: 'kodim03', format: 'rgb8', subkind: 'file', filePath: assets.kodak.kodim03, entry: 'encode', effort: 4, fidelity: 'q90', helpers: 0});
    add({family: 'photo', width: 768, height: 512, sizeLabel: 'kodim08', format: 'rgb8', subkind: 'file', filePath: assets.kodak.kodim08, entry: 'upload', effort: 3, fidelity: 'q98', helpers: 0});
    add({family: 'photo', width: 768, height: 512, sizeLabel: 'kodim23', format: 'rgb8', subkind: 'file', filePath: assets.kodak.kodim23, entry: 'still', effort: 1, fidelity: 'exact', helpers: 0});
    add({family: 'photo', width: 0, height: 0, sizeLabel: assets.largeName, format: 'rgb8', subkind: 'file', filePath: assets.largePng, entry: 'encode', effort: 1, fidelity: 'q90', helpers: 0});

    if (full) {
      for (const [kName, kPath] of Object.entries(assets.kodak)) {
        for (const e of [1, 3, 6, 7]) {
          for (const fid of ['q90', 'q98', 'exact']) {
            add({family: 'photo', width: 768, height: 512, sizeLabel: kName, format: 'rgb8', subkind: 'file', filePath: kPath, entry: 'encode', effort: e, fidelity: fid, helpers: e === 7 && fid === 'q90' ? 7 : 0});
          }
        }
      }
      for (const helpers of [0, 3, 7]) {
        add({family: 'photo', width: 0, height: 0, sizeLabel: assets.largeName, format: 'rgb8', subkind: 'file', filePath: assets.largePng, entry: 'encode', effort: 4, fidelity: 'q90', helpers});
      }
    }
  }

  return rows;
}

function fidelityOption(fidelity) {
  if (fidelity === 'exact') return 'exact';
  if (fidelity === 'q90') return {quality: 90};
  if (fidelity === 'q98') return {quality: 98};
  throw new Error('Unknown fidelity: ' + fidelity);
}

function estimatedWeight(row) {
  if (row.entry === 'cli') return 140 + row.effort * 5;
  const px = row.width && row.height ? row.width * row.height : 6_000_000;
  if (px > 1_000_000) return 200 + row.effort * 20;
  if (row.effort >= 8 && row.fidelity !== 'exact') return 120 + Math.min(40, px / 500);
  if (row.effort >= 10) return 90;
  if (px > 100_000) return 45 + row.effort * 6;
  return row.effort;
}

async function runWorkerLoop(v7Dir) {
  const loaded = new Map();
  const load = name => {
    if (!loaded.has(name)) loaded.set(name, import(pathToFileURL(join(v7Dir, name)).href));
    return loaded.get(name);
  };
  const hasMax = existsSync(join(v7Dir, 'max.mjs'));
  const hasRapier = existsSync(join(v7Dir, 'rapier.mjs'));
  const maxEntryFile = effort => hasMax ? 'max.mjs' : (effort === 10 ? '10.mjs' : 'index.mjs');
  const rapierEntryFile = () => hasRapier ? 'rapier.mjs' : 'index.mjs';
  let configuredMod = null;
  let configuredHelpers = 0;
  let stillTenFn = null;
  const fileCache = new Map();
  const scratch = mkdtempSync(join(tmpdir(), 'jxl-same-worker-'));

  const setHelpers = async (mod, count) => {
    if (configuredMod && (configuredMod !== mod || configuredHelpers !== count)) {
      await configuredMod.close?.();
      configuredMod.configure?.({});
      configuredMod = null;
      configuredHelpers = 0;
    }
    if (count > 0 && mod?.configure && (configuredMod !== mod || configuredHelpers !== count)) {
      await mod.close?.();
      mod.configure({helpers: {count, memoryBytes: count * 256 * 1024 * 1024}});
      configuredMod = mod;
      configuredHelpers = count;
    }
  };

  const makeCaseInputBytes = row => {
    if (row.filePath) {
      if (!fileCache.has(row.filePath)) fileCache.set(row.filePath, new Uint8Array(readFileSync(row.filePath)));
      return {bytes: fileCache.get(row.filePath), mime: 'image/png', ext: '.png'};
    }
    if (row.family === 'jpeg') {
      return {bytes: encodeJpeg({width: row.width, height: row.height, variant: row.subkind, seed: 1}), mime: 'image/jpeg', ext: '.jpg'};
    }
    const made = makeSyntheticSamples(row.family, row.width, row.height, row.format, row.id);
    return {bytes: encodePng(made), mime: 'image/png', ext: '.png', raw: made};
  };

  const toRgbaPicture = raw => {
    const {width, height, channels, depth, samples} = raw;
    const Arr = depth === 16 ? Uint16Array : Uint8Array;
    const full = depth === 16 ? 65535 : 255;
    const data = new Arr(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      if (channels === 1) {
        const v = samples[i];
        data[i * 4] = v; data[i * 4 + 1] = v; data[i * 4 + 2] = v; data[i * 4 + 3] = full;
      } else if (channels === 2) {
        const v = samples[i * 2];
        data[i * 4] = v; data[i * 4 + 1] = v; data[i * 4 + 2] = v; data[i * 4 + 3] = samples[i * 2 + 1];
      } else if (channels === 3) {
        data[i * 4] = samples[i * 3]; data[i * 4 + 1] = samples[i * 3 + 1]; data[i * 4 + 2] = samples[i * 3 + 2]; data[i * 4 + 3] = full;
      } else {
        data[i * 4] = samples[i * 4]; data[i * 4 + 1] = samples[i * 4 + 1]; data[i * 4 + 2] = samples[i * 4 + 2]; data[i * 4 + 3] = samples[i * 4 + 3];
      }
    }
    const graySpace = channels <= 2 ? {colorEncoding: {space: 'gray', whitePoint: 'd65', transferFunction: 'srgb'}} : {};
    return {data, width, height, ...(depth === 16 && {bitDepth: 16}), ...graySpace};
  };

  let cliSeq = 0;
  const executeRow = async row => {
    const fidelity = fidelityOption(row.fidelity);
    const inputInfo = makeCaseInputBytes(row);
    const {bytes: srcBytes, mime, ext, raw} = inputInfo;

    if (row.entry === 'encode' || row.entry === 'max') {
      const mod = await load(maxEntryFile(row.effort));
      await setHelpers(mod, row.helpers);
      const res = await mod.encode(new Blob([srcBytes], {type: mime}), {effort: row.effort, fidelity, webgpu: false});
      return res.bytes;
    }

    if (row.entry === 'rapier') {
      const mod = await load(rapierEntryFile());
      await setHelpers(mod, row.helpers);
      const res = await mod.encode(new Blob([srcBytes], {type: mime}), {effort: row.effort, fidelity, webgpu: false});
      return res.bytes;
    }

    if (row.entry === 'upload') {
      const mod = await load('upload.mjs');
      await setHelpers(mod, row.helpers);
      const res = await mod.encode(new Blob([srcBytes], {type: mime}), {effort: row.effort, fidelity});
      return res.bytes;
    }

    if (row.entry === 'still') {
      const mod = await load('still.mjs');
      await setHelpers(null, 0);
      const fn = row.effort === 10 ? (stillTenFn ??= mod.stillEncoder(true)) : mod.encode;
      const res = await fn(new Blob([srcBytes], {type: mime}), {effort: row.effort, fidelity, webgpu: false});
      return res.bytes;
    }

    if (row.entry === 'resumable') {
      const [driver, targetMod] = await Promise.all([
        load('resumable.mjs'),
        load(maxEntryFile(row.effort)),
      ]);
      await setHelpers(null, 0);
      const digest = sha256(srcBytes);
      const input = {generation: 'same-' + digest, sha256: digest, byteLength: srcBytes.byteLength, kind: 'file'};
      const parts = new Map();
      const store = () => ({
        readSource: (offset, length) => srcBytes.slice(offset, offset + length),
        read: ref => parts.get(ref.hash).slice(),
        write: (ref, partBytes) => parts.set(ref.hash, new Uint8Array(partBytes)),
      });
      const options = {effort: row.effort, fidelity, webgpu: false};
      let checkpoint = JSON.parse(JSON.stringify(await driver.start({operation: targetMod.encode, input, options, store: store()})));
      let done = false;
      while (!done) {
        const step = await driver.advance(checkpoint, {operation: targetMod.encode, input, store: store(), budget: {ms: 350}});
        checkpoint = JSON.parse(JSON.stringify(step.checkpoint));
        done = step.done;
        for (const rel of step.released ?? []) parts.delete(rel.hash);
      }
      const res = await driver.finish(checkpoint, {operation: targetMod.encode, input, store: store()});
      return res.bytes;
    }

    if (row.entry === 'format') {
      const mod = await load('format.mjs');
      await setHelpers(mod, row.helpers);
      if (row.family === 'jpeg' || row.subkind === 'file') {
        const res = await mod.encode(new Blob([srcBytes], {type: mime}), {effort: row.effort, fidelity, webgpu: false});
        return res.bytes;
      }
      if (row.subkind === 'channels') {
        const {width, height, channels, depth, samples} = raw;
        const Arr = depth === 16 ? Uint16Array : Uint8Array;
        const colorCount = channels <= 2 ? 1 : 3;
        const color = Array.from({length: colorCount}, (_, c) => {
          const plane = new Arr(width * height);
          for (let i = 0; i < width * height; i++) plane[i] = samples[i * channels + c];
          return plane;
        });
        const extraChannels = (channels === 2 || channels === 4)
          ? [{type: 'alpha', data: (() => {
            const alpha = new Arr(width * height);
            for (let i = 0; i < width * height; i++) alpha[i] = samples[i * channels + (channels - 1)];
            return alpha;
          })()}]
          : [];
        const res = await mod.format(
          {kind: 'channels', width, height, color, extraChannels},
          {
            effort: row.effort,
            fidelity: 'exact',
            bitDepth: depth,
            ...(colorCount === 1 && {colorEncoding: {space: 'gray', whitePoint: 'd65', transferFunction: 'srgb'}}),
          }
        );
        return res.bytes;
      }
      const pic = toRgbaPicture(raw);
      const kind = row.subkind === 'graphics' || row.subkind === 'palette' ? row.subkind : 'photo';
      const res = await mod.format({kind, ...pic}, {effort: row.effort, fidelity});
      return res.bytes;
    }

    if (row.entry === 'cli') {
      await setHelpers(null, 0);
      const n = ++cliSeq;
      const inPath = row.filePath || join(scratch, `in-${n}${ext}`);
      const outPath = join(scratch, `out-${n}.jxl`);
      if (!row.filePath) writeFileSync(inPath, srcBytes);
      const cliArgs = [
        join(v7Dir, 'cli.mjs'),
        inPath,
        '-e', String(row.effort),
        ...(row.fidelity === 'exact' ? ['--exact'] : ['-q', row.fidelity === 'q90' ? '90' : '98']),
        '-j', String(row.helpers),
        '-o', outPath,
        '--json',
      ];
      try {
        await execFileAsync(process.execPath, [...workerExecArgv(), ...cliArgs], {timeout: 120_000, maxBuffer: 4 * 1024 * 1024});
        return new Uint8Array(readFileSync(outPath));
      } finally {
        if (!row.filePath) rmSync(inPath, {force: true});
        rmSync(outPath, {force: true});
      }
    }

    throw new Error('Unknown entry: ' + row.entry);
  };

  const shutdown = async () => {
    try { await setHelpers(null, 0); } catch {}
    for (const modPromise of loaded.values()) {
      const m = await modPromise.catch(() => null);
      try { await m?.close?.(); } catch {}
    }
    rmSync(scratch, {recursive: true, force: true});
  };

  process.on('message', async msg => {
    if (msg.stop) {
      await Promise.race([shutdown(), new Promise(r => setTimeout(r, 1500))]);
      process.exit(0);
    }
    const row = msg.row;
    try {
      const outBytes = await executeRow(row);
      if (!(outBytes instanceof Uint8Array) || outBytes.length === 0) {
        process.send({id: row.id, error: 'Encoder returned empty output'});
        return;
      }
      process.send({id: row.id, bytes: outBytes.length, sha256: sha256(outBytes)});
    } catch (err) {
      process.send({id: row.id, error: (err?.code ? err.code + ': ' : '') + String(err?.message ?? err)});
    }
  });

  process.send({ready: true});
}

function workerExecArgv() {
  const args = [];
  for (let i = 0; i < process.execArgv.length; i++) {
    const a = process.execArgv[i];
    if (a.startsWith('--input-type')) {
      if (a === '--input-type') i++;
      continue;
    }
    if (a === '-e' || a === '--eval' || a === '-p' || a === '--print') {
      i++;
      continue;
    }
    args.push(a);
  }
  if (!args.some(a => a.startsWith('--max-old-space-size=')) && !(process.env.NODE_OPTIONS || '').includes('--max-old-space-size=')) {
    args.push('--max-old-space-size=1024');
  }
  return args;
}

async function evaluateTree(v7Dir, plan, maxJobs) {
  const results = new Map();
  const directRows = plan
    .filter(r => r.helpers === 0)
    .sort((a, b) => estimatedWeight(b) - estimatedWeight(a) || a.entry.localeCompare(b.entry));
  const helperRows = plan
    .filter(r => r.helpers > 0)
    .sort((a, b) => a.entry.localeCompare(b.entry) || a.helpers - b.helpers);

  const runPool = async (rows, concurrency) => {
    if (!rows.length) return;
    const count = Math.max(1, Math.min(concurrency, rows.length));
    let cursor = 0;
    await Promise.all(Array.from({length: count}, () => new Promise((resolveWorker, rejectWorker) => {
      const child = fork(SELF, ['--worker', v7Dir], {execArgv: workerExecArgv(), stdio: ['ignore', 'pipe', 'pipe', 'ipc']});
      let stderr = '';
      child.stderr.on('data', chunk => { stderr += String(chunk); });
      let finished = false;
      const sendNext = () => {
        if (cursor >= rows.length) {
          finished = true;
          child.send({stop: true});
          return;
        }
        child.send({row: rows[cursor++]});
      };
      child.on('message', msg => {
        if (msg.ready) {
          sendNext();
          return;
        }
        results.set(msg.id, msg);
        sendNext();
      });
      child.on('error', rejectWorker);
      child.on('exit', code => {
        if (finished || code === 0) resolveWorker();
        else rejectWorker(new Error(`Worker exited with code ${code}: ${stderr.slice(0, 400)}`));
      });
    })));
  };

  await runPool(directRows, maxJobs);
  if (helperRows.length) {
    const helperConcurrency = Math.max(1, Math.floor(maxJobs / 3));
    await runPool(helperRows, helperConcurrency);
  }
  return results;
}

const displayArg = pathValue => {
  const rel = relative(process.cwd(), pathValue);
  const chosen = rel && !rel.startsWith('..') ? rel : pathValue;
  return /[^A-Za-z0-9_./:-]/.test(chosen) ? JSON.stringify(chosen) : chosen;
};

export function formatReport({diffs, errors, baseArg, headArg, toolDisplay}) {
  if (!diffs.length && !errors.length) return '';
  const lines = [];
  for (const d of diffs) {
    lines.push(`DIFF ${d.id}  base ${d.base.bytes} B ${d.base.sha256}  head ${d.head.bytes} B ${d.head.sha256}`);
  }
  for (const e of errors) {
    lines.push(`ERROR ${e.id} (${e.side}): ${e.error}`);
  }

  if (diffs.length) {
    const firstByFamily = [];
    const seenFam = new Set();
    for (const fam of FAMILIES) {
      const hit = diffs.find(d => d.row.family === fam);
      if (hit) {
        firstByFamily.push(hit);
        seenFam.add(fam);
      }
    }
    for (const d of diffs) {
      if (!seenFam.has(d.row.family)) {
        firstByFamily.push(d);
        seenFam.add(d.row.family);
      }
    }

    lines.push('');
    const rows = [
      ['Family', 'First differing input', 'Base', 'Head'],
      ...firstByFamily.map(d => [
        d.row.family,
        d.id,
        `${d.base.bytes} B (${d.base.sha256.slice(0, 12)})`,
        `${d.head.bytes} B (${d.head.sha256.slice(0, 12)})`,
      ]),
    ];
    const widths = [0, 1, 2, 3].map(col => Math.max(...rows.map(r => r[col].length)));
    lines.push('| ' + rows[0].map((c, i) => c.padEnd(widths[i])).join(' | ') + ' |');
    lines.push('| ' + widths.map(w => '-'.repeat(w)).join(' | ') + ' |');
    for (const r of rows.slice(1)) {
      lines.push('| ' + r.map((c, i) => c.padEnd(widths[i])).join(' | ') + ' |');
    }

    lines.push('');
    for (const d of firstByFamily) {
      lines.push(`Reproduce (${d.row.family}): node ${toolDisplay} --base ${displayArg(baseArg)} --head ${displayArg(headArg)} --only ${d.id}`);
    }
  }

  return lines.join('\n') + '\n';
}

export function parseArgs(argv) {
  const defaultJobs = Math.max(1, typeof availableParallelism === 'function' ? availableParallelism() : cpus().length);
  const out = {
    mode: 'quick',
    base: null,
    head: null,
    jobs: defaultJobs,
    photos: null,
    syntheticOnly: false,
    only: null,
    family: null,
    entry: null,
    maxCases: 0,
    json: false,
    help: false,
    worker: null,
    prepPhotos: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--quick') out.mode = 'quick';
    else if (a === '--full') out.mode = 'full';
    else if (a === '--base') out.base = argv[++i];
    else if (a === '--head') out.head = argv[++i];
    else if (a === '--jobs' || a === '-j') out.jobs = Number(argv[++i]);
    else if (a === '--photos') out.photos = argv[++i];
    else if (a === '--synthetic-only') out.syntheticOnly = true;
    else if (a === '--only') out.only = argv[++i];
    else if (a === '--family') out.family = argv[++i];
    else if (a === '--entry') out.entry = argv[++i];
    else if (a === '--max-cases') out.maxCases = Number(argv[++i]);
    else if (a === '--json') out.json = true;
    else if (a === '--help' || a === '-h') out.help = true;
    else if (a === '--worker') out.worker = argv[++i];
    else if (a === '--prep-photos') { out.prepPhotos = [argv[++i], argv[++i], argv[++i]]; }
    else throw new Error('Unknown argument: ' + a);
  }
  if (!out.help && !out.worker && !out.prepPhotos) {
    if (!out.base || !out.head) throw new Error('Pass both --base <v7 dir> and --head <v7 dir>.');
    if (!Number.isInteger(out.jobs) || out.jobs < 1 || out.jobs > 128) throw new Error('--jobs must be an integer from 1 to 128.');
  }
  return out;
}

export async function runComparison(opts) {
  const baseDir = resolveV7Dir(opts.base);
  const headDir = resolveV7Dir(opts.head);
  const scratchDir = mkdtempSync(join(tmpdir(), 'jxl-same-files-'));
  try {
    const needPhotos = !opts.syntheticOnly && (!opts.only || opts.only.startsWith('photo/')) && (!opts.family || opts.family === 'photo');
    let assets = null;
    if (needPhotos) {
      const photosDir = discoverPhotosDir(opts.photos);
      if (!photosDir) throw new Error('Could not locate photos directory. Pass --photos <dir> or --synthetic-only.');
      assets = await preparePhotoAssets(photosDir, headDir, scratchDir);
    }

    let plan = buildPlan(opts.only ? 'full' : opts.mode, assets);
    if (opts.only) {
      let match = plan.filter(r => r.id === opts.only);
      if (!match.length) match = buildPlan('quick', assets).filter(r => r.id === opts.only);
      if (!match.length) throw new Error('Case not found in plan: ' + opts.only);
      plan = match;
    }
    if (opts.family) plan = plan.filter(r => r.row?.family === opts.family || r.family === opts.family);
    if (opts.entry) plan = plan.filter(r => r.entry === opts.entry);
    if (opts.maxCases > 0) plan = plan.slice(0, opts.maxCases);
    if (!plan.length) throw new Error('No cases matched the requested filters.');

    const baseMap = await evaluateTree(baseDir, plan, opts.jobs);
    const headMap = await evaluateTree(headDir, plan, opts.jobs);

    const diffs = [];
    const errors = [];
    for (const row of plan) {
      const b = baseMap.get(row.id);
      const h = headMap.get(row.id);
      if (!b || b.error) errors.push({id: row.id, side: 'base', error: b?.error ?? 'missing result'});
      if (!h || h.error) errors.push({id: row.id, side: 'head', error: h?.error ?? 'missing result'});
      if (b && !b.error && h && !h.error && b.sha256 !== h.sha256) {
        diffs.push({id: row.id, row, base: b, head: h});
      }
    }

    const toolDisplay = displayArg(SELF);
    const report = formatReport({diffs, errors, baseArg: opts.base, headArg: opts.head, toolDisplay});
    return {cases: plan.length, diffs, errors, report};
  } finally {
    rmSync(scratchDir, {recursive: true, force: true});
  }
}

export const USAGE = `Usage: node repo/tools/jxl-same-files.mjs --base <v7 dir> --head <v7 dir> [--quick | --full] [options]

Options:
  --base <v7 dir>       Base v7 source directory
  --head <v7 dir>       Head v7 source directory
  --quick               Fast verification matrix across all families, entries, and helpers (default)
  --full                Expanded matrix across dense sizes, efforts, entries, and photos
  -j, --jobs <count>    Parallel worker processes (default: all CPU cores)
  --photos <dir>        Directory holding Kodak PNGs and large JPEG or PNG originals
  --only <case-id>      Run one specific case and compare its SHA-256
  --family <name>       Run only one family (flat, banded-noise, gradients, few-color, text-like, photo, jpeg)
  --entry <name>        Run only one entry (encode, rapier, upload, still, resumable, cli, format)
  --synthetic-only      Skip external photo files
  --json                Emit structured JSON summary
  -h, --help            Show this help`;

if (process.argv[1] && resolve(process.argv[1]) === SELF) {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error('jxl-same-files: ' + err.message);
    process.exit(2);
  }
  if (opts.help) {
    console.log(USAGE);
    process.exit(0);
  }
  if (opts.prepPhotos) {
    try {
      const assets = await preparePhotoAssetsInProcess(opts.prepPhotos[0], opts.prepPhotos[1], opts.prepPhotos[2]);
      process.send({assets});
      process.exit(0);
    } catch (err) {
      process.send({error: String(err?.message ?? err)});
      process.exit(1);
    }
  } else if (opts.worker) {
    await runWorkerLoop(resolveV7Dir(opts.worker));
  } else {
    try {
      const outcome = await runComparison(opts);
      if (opts.json) {
        console.log(JSON.stringify({
          cases: outcome.cases,
          differences: outcome.diffs.map(d => ({
            id: d.id,
            family: d.row.family,
            entry: d.row.entry,
            effort: d.row.effort,
            fidelity: d.row.fidelity,
            helpers: d.row.helpers,
            baseBytes: d.base.bytes,
            baseSha256: d.base.sha256,
            headBytes: d.head.bytes,
            headSha256: d.head.sha256,
          })),
          errors: outcome.errors,
        }, null, 2));
      } else if (outcome.report) {
        process.stdout.write(outcome.report);
      }
      process.exitCode = outcome.diffs.length || outcome.errors.length ? 1 : 0;
    } catch (err) {
      console.error('jxl-same-files: ' + (err?.message ?? err));
      process.exit(1);
    }
  }
}

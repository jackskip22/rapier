#!/usr/bin/env node
// SPDX-License-Identifier: MIT
import {execFileSync, fork} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {cpus, tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {brotliCompressSync, constants} from 'node:zlib';
import {decodePng, encodePng, pngToRgba} from './jxl-gate/png.mjs';
import {builtPackage} from './jxl-gate/built-package.mjs';
import {MODULES as SIZE_MODULES} from './jxl-sizes.mjs';

const SELF = fileURLToPath(import.meta.url), HERE = dirname(SELF), REPO = resolve(HERE, '..'), CODEC = join(REPO, 'images/jxl');
const SOURCE = join(CODEC, 'v7'), KODAK = join(CODEC, 'photos/kodak'), JOBS = join(SOURCE, 'jobs/pictures');
const FIXTURES = join(CODEC, 'public/test/fixtures'), JPEGS = join(HERE, 'jxl-gate/assets/jpegs');
export const TABLE = join(HERE, 'jxl-bytes.tsv');
export const KNOWN = join(HERE, 'jxl-bytes-known.tsv');
const ROW_TIMEOUT = 10 * 60 * 1000;
const SHARE = 6;
const sha = bytes => createHash('sha256').update(bytes).digest('hex');


const crop = (src, x0, y0, width, height) => {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) data.set(src.data.subarray(((y0 + y) * src.width + x0) * 4, ((y0 + y) * src.width + x0 + width) * 4), y * width * 4);
  return {width, height, data};
};
const center = (src, width, height) => crop(src, (src.width - width) >> 1, (src.height - height) >> 1, width, height);
function scaleTo(src, width, height) {
  const out = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    const y0 = Math.floor(y * src.height / height), y1 = Math.max(y0 + 1, Math.ceil((y + 1) * src.height / height));
    for (let x = 0; x < width; x++) {
      const x0 = Math.floor(x * src.width / width), x1 = Math.max(x0 + 1, Math.ceil((x + 1) * src.width / width));
      const sum = [0, 0, 0, 0];
      for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) { const i = (yy * src.width + xx) * 4; for (let c = 0; c < 4; c++) sum[c] += src.data[i + c]; }
      const n = (y1 - y0) * (x1 - x0), o = (y * width + x) * 4;
      for (let c = 0; c < 4; c++) out[o + c] = Math.floor((2 * sum[c] + n) / (2 * n));
    }
  }
  return {width, height, data: out};
}
const png = file => { const p = decodePng(readFileSync(file)); if (p.depth !== 8) throw new Error(file + ': 8-bit PNG only'); return {width: p.width, height: p.height, data: new Uint8ClampedArray(pngToRgba(p))}; };

export async function makePictures(dir) {
  const k05 = png(join(KODAK, 'kodim05.png')), k13 = png(join(KODAK, 'kodim13.png')), k23 = png(join(KODAK, 'kodim23.png'));
  const mdn = png(join(JOBS, 'screenshot-mdn.png'));
  const jpeg = await import(pathToFileURL(join(SOURCE, 'jpeg.mjs')).href), decode = await import(pathToFileURL(join(SOURCE, 'decode.mjs')).href);
  const camera = await decode.decode((await jpeg.recompress(readFileSync(join(JOBS, 'camera-iphone16.jpg')), {effort: 1})).bytes);
  await jpeg.close?.(); await decode.close?.();
  if (camera.width !== 3024 || camera.height !== 4032) throw new Error('the iPhone picture decoded at ' + camera.width + ' x ' + camera.height);
  const pictures = {
    'kodim05-256': center(k05, 256, 192), 'kodim13-64': center(k13, 64, 48), 'kodim13-32': center(k13, 32, 24), kodim23: k23,
    'phone-1680': scaleTo({width: camera.width, height: camera.height, data: camera.data}, 1260, 1680),
    'phone-768': scaleTo({width: camera.width, height: camera.height, data: camera.data}, 768, 1024),
    'mdn-480': crop(mdn, 0, 0, 480, 270)
  };
  const mask = center(k23, 128, 96), alpha = center(k05, 128, 96);
  for (let i = 3; i < alpha.data.length; i += 4) alpha.data[i] = mask.data[i - 2];
  pictures['kodim05-alpha'] = alpha;
  mkdirSync(dir, {recursive: true});
  const list = {};
  for (const [name, pic] of Object.entries(pictures)) {
    const bytes = new Uint8Array(pic.data.buffer, pic.data.byteOffset, pic.data.byteLength);
    writeFileSync(join(dir, name + '.rgba'), bytes);
    list[name] = {width: pic.width, height: pic.height, sha256: sha(bytes)};
  }
  writeFileSync(join(dir, 'pictures.json'), JSON.stringify(list));
  return list;
}
function pictureReader(dir) {
  const list = JSON.parse(readFileSync(join(dir, 'pictures.json'), 'utf8')), cache = new Map();
  return name => {
    if (!cache.has(name)) {
      if (!list[name]) throw new Error('no picture ' + name);
      cache.set(name, {width: list[name].width, height: list[name].height, data: new Uint8ClampedArray(readFileSync(join(dir, name + '.rgba')))});
    }
    const p = cache.get(name);
    return {data: p.data.slice(), width: p.width, height: p.height};
  };
}
const deep16 = p => { const data = new Uint16Array(p.data.length); for (let i = 0; i < data.length; i++) data[i] = p.data[i] * 257; return {data, width: p.width, height: p.height, bitDepth: 16}; };
const floats = p => { const data = new Float32Array(p.data.length); for (let i = 0; i < data.length; i++) data[i] = p.data[i] / 255; return {data, width: p.width, height: p.height, bitDepth: 32, sampleFormat: 'float32'}; };
function gifOf(p) {
  const out = [...Buffer.from('GIF89a'), p.width & 255, p.width >> 8, p.height & 255, p.height >> 8, 0xf7, 0, 0];
  for (let i = 0; i < 256; i++) out.push(Math.round((i >> 5) * 255 / 7), Math.round(((i >> 2) & 7) * 255 / 7), Math.round((i & 3) * 255 / 3));
  out.push(0x2c, 0, 0, 0, 0, p.width & 255, p.width >> 8, p.height & 255, p.height >> 8, 0, 8);
  const codes = [];
  for (let i = 0, n = 0; i < p.width * p.height; i++, n++) {
    if (n % 250 === 0) codes.push(256);
    const o = i * 4; codes.push((p.data[o] >> 5) << 5 | (p.data[o + 1] >> 5) << 2 | p.data[o + 2] >> 6);
  }
  codes.push(257);
  const bytes = []; let acc = 0, bits = 0;
  for (const c of codes) { acc |= c << bits; bits += 9; while (bits >= 8) { bytes.push(acc & 255); acc >>= 8; bits -= 8; } }
  if (bits) bytes.push(acc & 255);
  for (let i = 0; i < bytes.length; i += 255) { const block = bytes.slice(i, i + 255); out.push(block.length, ...block); }
  out.push(0, 0x3b);
  return Uint8Array.from(out);
}


const fid = f => f === 'exact' ? 'exact' : typeof f === 'number' ? {quality: f} : f;
const fname = f => f === 'exact' ? 'exact' : typeof f === 'number' ? 'q' + f : Object.entries(f).map(([k, v]) => k + ' ' + v).join(' ');

export function rows() {
  const list = [];
  const add = (module, call, effort, fidelity, picture, helpers, run, entry = module) => {
    const row = {module, call, effort: effort ?? '-', fidelity: fidelity ?? '-', picture: picture ?? '-', helpers, entry, run};
    row.id = [module, call, row.effort === '-' ? '-' : 'e' + row.effort, row.fidelity, row.picture, 'h' + helpers].join(' ');
    list.push(row);
  };
  const shares = new Map();
  const done = () => { for (const row of list) { const g = row.entry + '|' + row.helpers, n = shares.get(g) ?? 0; shares.set(g, n + 1); row.group = g + '|' + Math.floor(n / SHARE); } return list; };
  const encode = (module, e, f, pic, h = 0, extra = {}) => add(module, 'encode', e, fname(f), pic, h,
    async c => (await c.load(module)).encode(c.picture(pic), {effort: e, fidelity: fid(f), ...(module === 'upload' ? {} : {webgpu: false}), ...extra}));
  const capture = (module, e, f, pic, h = 0, extra = {}) => add(module, 'capture', e, fname(f), pic, h, async c => {
    const m = await c.load(module);
    m.configureDecoder?.((await c.load('decode')).decode);
    return m.capture(c.picture(pic), {effort: e, fidelity: fid(f), ...extra});
  });

  for (const name of ['kodim05-256', 'kodim13-64', 'kodim13-32', 'kodim23', 'phone-1680', 'phone-768', 'mdn-480', 'kodim05-alpha'])
    add('picture', 'rgba', null, null, name, 0, c => c.picture(name).data);

  for (const e of [6, 7, 8]) encode('rapier', e, 80, 'kodim05-256');
  encode('rapier', 9, 80, 'kodim13-64');
  encode('rapier', 7, 90, 'kodim23');
  encode('rapier', 7, 60, 'kodim05-256');
  for (const e of [2, 3, 5, 7]) encode('rapier', e, 'exact', 'kodim05-256');
  for (const e of [8, 9]) encode('rapier', e, 'exact', 'kodim13-64');
  encode('rapier', 7, 'exact', 'mdn-480');
  encode('rapier', 7, 90, 'mdn-480');
  for (const h of [0, 3]) { encode('rapier', 7, 80, 'phone-768', h); encode('rapier', 7, 'exact', 'phone-768', h); }
  for (const h of [0, 3]) { encode('rapier', 7, 80, 'phone-1680', h); encode('max', 3, 80, 'phone-1680', h); encode('rapier', 7, 'exact', 'phone-1680', h); }
  encode('rapier', 5, 'exact', 'kodim05-alpha');
  encode('rapier', 6, 90, 'kodim05-alpha');
  add('rapier', 'encode', 3, 'exact', 'kodim05-256 16-bit', 0, async c => (await c.load('rapier')).encode(deep16(c.picture('kodim05-256')), {effort: 3, fidelity: 'exact', webgpu: false}));
  add('rapier', 'encode', 6, 'q90', 'kodim05-256 16-bit', 0, async c => (await c.load('rapier')).encode(deep16(c.picture('kodim05-256')), {effort: 6, fidelity: {quality: 90}, webgpu: false}));
  add('rapier', 'encode', 6, 'q90', 'kodim05-256 float', 0, async c => (await c.load('rapier')).encode(floats(c.picture('kodim05-256')), {effort: 6, fidelity: {quality: 90}, webgpu: false}));
  add('rapier', 'encode', 6, 'q82', 'kodim05-256 display-p3', 0, async c => (await c.load('rapier')).encode({...c.picture('kodim05-256'), colorSpace: 'display-p3'}, {effort: 6, fidelity: {quality: 82}, webgpu: false}));
  add('max', 'fit', 6, 'maxBytes 8000', 'kodim05-256', 0, async c => (await c.load('max')).fit(c.picture('kodim05-256'), {maxBytes: 8000, effort: 6}));
  add('max', 'variants', 6, 'q80', 'kodim23', 0, async c => (await c.load('max')).variants(c.picture('kodim23'), {effort: 6, fidelity: {quality: 80}, outputs: [{width: 384}, {width: 128}]}));

  for (const f of ['exact', 90]) encode('max', 10, f, 'kodim13-32');
  add('max', 'encode', 'default', 'q90', 'kodim13-32', 0, async c => (await c.load('max')).encode(c.picture('kodim13-32'), {fidelity: {quality: 90}}));
  for (const e of [1, 2, 3, 4, 5, 7]) encode('max', e, 80, 'kodim05-256');
  for (const e of [1, 3, 5]) encode('max', e, 90, 'kodim23');
  encode('max', 3, 60, 'kodim05-256');
  encode('max', 1, 'exact', 'kodim05-256');
  encode('max', 1, 'exact', 'mdn-480');
  for (const h of [0, 3]) encode('max', 3, 80, 'phone-768', h);
  for (const e of [1, 5]) encode('max', e, 90, 'kodim05-alpha');
  encode('max', 1, 'exact', 'kodim05-alpha');
  add('max', 'encode', 3, 'q90', 'kodim05-256 16-bit', 0, async c => (await c.load('max')).encode(deep16(c.picture('kodim05-256')), {effort: 3, fidelity: {quality: 90}, webgpu: false}));
  add('max', 'encode', 3, 'q90', 'kodim05-256 float', 0, async c => (await c.load('max')).encode(floats(c.picture('kodim05-256')), {effort: 3, fidelity: {quality: 90}, webgpu: false}));
  add('max', 'encode', 3, 'q82', 'kodim05-256 display-p3', 0, async c => (await c.load('max')).encode({...c.picture('kodim05-256'), colorSpace: 'display-p3'}, {effort: 3, fidelity: {quality: 82}, webgpu: false}));

  for (const e of [1, 2, 3]) { encode('upload', e, 80, 'kodim05-256'); encode('upload', e, 'exact', 'kodim05-256'); }
  encode('upload', 3, 90, 'kodim23');
  for (const e of [1, 2, 3]) add('upload', 'encode', e, 'q82', 'kodim05-256 display-p3', 0, async c => (await c.load('upload')).encode({...c.picture('kodim05-256'), colorSpace: 'display-p3'}, {effort: e, fidelity: {quality: 82}}));
  for (const h of [0, 3]) encode('upload', 3, 80, 'phone-1680', h);
  for (const h of [0, 3]) add('upload', 'refuses webgpu', 3, 'q80', 'phone-1680', h, async c => (await c.load('upload')).encode(c.picture('phone-1680'), {effort: 3, fidelity: {quality: 80}, webgpu: false}));
  for (const e of [1, 3]) capture('upload', e, 'exact', 'mdn-480');
  add('upload', 'fit', 2, 'maxBytes 8000', 'kodim05-256', 0, async c => (await c.load('upload')).fit(c.picture('kodim05-256'), {maxBytes: 8000, effort: 2}));
  add('upload', 'variants', 2, 'q82', 'kodim23', 0, async c => (await c.load('upload')).variants(c.picture('kodim23'), {fidelity: {quality: 82}, outputs: [{width: 384, height: 256}, {width: 192, height: 128}]}));

  for (const e of [1, 2, 3, 4, 5]) capture('capture', e, 'exact', 'mdn-480');
  capture('capture', 3, 'exact', 'kodim05-256');
  for (const m of [2, 8]) capture('capture', 3, {maxError: m}, 'mdn-480');
  add('capture', 'capture', 'default', 'exact', 'mdn-480', 0, async c => (await c.load('capture')).capture(c.picture('mdn-480')));

  for (const e of [1, 3, 5, 6, 7, 8, 9]) capture('capture-complete', e, 'exact', 'mdn-480');
  for (const e of [1, 5, 7]) capture('capture-complete', e, 80, 'kodim05-256');
  for (const e of [8, 9]) capture('capture-complete', e, 80, 'kodim13-64');
  for (const q of [93, 99]) capture('capture-complete', 7, q, 'kodim23');
  capture('capture-complete', 5, {maxError: 4}, 'kodim05-256');
  capture('capture-complete', 5, 95, 'mdn-480', 0, {photoRects: [{x: 240, y: 64, width: 224, height: 192}], exactRects: [{x: 0, y: 0, width: 240, height: 270, solidText: false}]});
  for (const h of [0, 3]) { capture('capture-complete', 7, 'exact', 'phone-1680', h); capture('capture-complete', 7, 90, 'phone-1680', h); }

  const frames = (c, n) => { const k = c.picture('kodim23'); return {width: 192, height: 128, frames: Array.from({length: n}, (_, i) => ({...crop(k, 40 + i * 70, 60 + (i % 3) * 20, 192, 128), duration: 40 + 10 * i}))}; };
  for (const [e, f] of [[1, 92], [5, 92], [7, 80], [3, 'exact']]) add('animation', 'encode', e, fname(f), 'kodim23 4 frames', 0, async c => (await c.load('animation')).encode(frames(c, 4), {effort: e, fidelity: fid(f), webgpu: false}));

  for (const [kind, pic] of [['photo', 'kodim05-256'], ['graphics', 'mdn-480'], ['palette', 'mdn-480'], ['hybrid', 'mdn-480'], ['patches', 'mdn-480'], ['profile', 'kodim05-256']])
    add('format', 'format ' + kind, 3, '-', pic, 0, async c => (await c.load('format')).format({kind, ...c.picture(pic)}, {effort: 3}));

  const camera = () => readFileSync(join(FIXTURES, 'kodim01-q85-420.jpg'));
  for (const e of [1, 3, 7, 9]) add('jpeg', 'recompress', e, '-', 'kodim01 jpeg', 0, async c => (await c.load('jpeg')).recompress(camera(), {effort: e}));
  add('jpeg', 'restore', 3, '-', 'kodim01 jpeg', 0, async c => { const m = await c.load('jpeg'); return m.restore((await m.recompress(camera(), {effort: 3})).bytes); });
  add('jpeg', 'recompress', 3, '-', 'iphone16 jpeg', 0, async c => (await c.load('jpeg')).recompress(readFileSync(join(JOBS, 'camera-iphone16.jpg')), {effort: 3}));
  for (const name of ['cmyk.jpg', 'gray.jpg']) add('jpeg', 'recompress', 3, '-', name, 0, async c => (await c.load('jpeg')).recompress(readFileSync(join(JPEGS, name)), {effort: 3}));

  for (const name of ['small-libjxl.jxl', 'outer-brob.jxl']) {
    add('decode', 'decode', null, null, name, 0, async c => (await c.load('decode')).decode(readFileSync(join(FIXTURES, name))));
    add('metadata', 'header', null, null, name, 0, async c => (await c.load('metadata')).header(readFileSync(join(FIXTURES, name))));
    add('metadata', 'inspect', null, null, name, 0, async c => (await c.load('metadata')).inspect(readFileSync(join(FIXTURES, name)), {details: ['metadata', 'layout']}));
    add('hdr', 'read', null, null, name, 0, async c => (await c.load('hdr')).read(readFileSync(join(FIXTURES, name))));
  }
  add('metadata', 'edit', null, null, 'small-libjxl.jxl', 0, async c => (await c.load('metadata')).edit(readFileSync(join(FIXTURES, 'small-libjxl.jxl')), {exif: new Uint8Array([0, 0, 0, 0, 77, 77, 0, 42, 0, 0, 0, 8, 0, 0, 0, 0, 0, 0])}));
  add('decode', 'decode', 3, 'exact', 'kodim13-64 round trip', 0, async c => (await c.load('decode')).decode((await (await c.load('rapier')).encode(c.picture('kodim13-64'), {effort: 3, fidelity: 'exact'})).bytes), 'rapier');
  add('verify', 'verify', null, null, 'small-libjxl.jxl', 0, async c => { const v = await c.load('verify'), {decode} = await c.load('decode'); v.configureDecoder(decode); const bytes = readFileSync(join(FIXTURES, 'small-libjxl.jxl')); const r = await v.verify(await decode(bytes), {bytes}); return {ok: r.ok ?? null, status: r.status ?? null, keys: Object.keys(r).sort()}; });
  add('serve', 'acceptsJxl', null, null, '-', 0, async c => { const {acceptsJxl} = await c.load('serve'); return ['image/jxl,image/webp', 'image/webp', '', null, undefined, '*/*'].map(a => acceptsJxl(a)); });
  add('resumable', 'encode', 3, 'exact', 'kodim13-64', 0, c => resumable(c), 'max');
  add('rapier', 'supported', null, null, '-', 0, async c => (await c.load('rapier')).supported());
  add('rapier', 'prepare', null, null, '-', 0, async c => { await (await c.load('rapier')).prepare('encode'); return 'ready'; });
  add('cli', 'png', 3, 'q90', 'kodim13-64', 0, c => cli(c, 'in.png', encodePng(c.picture('kodim13-64')), ['--quality', '90', '--effort', '3']));
  add('cli', 'png', 2, 'exact', 'kodim13-64', 0, c => cli(c, 'in.png', encodePng(c.picture('kodim13-64')), ['--exact', '--effort', '2']));
  add('cli', 'gif', 3, '-', 'kodim13-64 gif', 0, c => cli(c, 'in.gif', gifOf(c.picture('kodim13-64')), ['--effort', '3']));
  add('cli', 'jpeg', null, null, 'kodim01 jpeg', 0, c => cli(c, 'in.jpg', readFileSync(join(FIXTURES, 'kodim01-q85-420.jpg')), []));

  const detached = () => { const buffer = new ArrayBuffer(32 * 32 * 4), data = new Uint8Array(buffer); structuredClone(buffer, {transfer: [buffer]}); return {data, width: 32, height: 32}; };
  const calls = {rapier: 'encode', max: 'encode', upload: 'encode', capture: 'capture', 'capture-complete': 'capture', animation: 'encode', format: 'encode'};
  for (const [entry, fn] of Object.entries(calls)) {
    const call = (why, args) => add(entry, 'refuses ' + why, null, null, '-', 0, async c => { const m = await c.load(entry); if (entry === 'capture-complete') m.configureDecoder((await c.load('decode')).decode); return m[fn](...args(c)); });
    call('a detached buffer', () => [detached()]);
    call('a detached view with options', () => [detached(), {effort: entry === 'rapier' ? 2 : 1, fidelity: 'exact'}]);
    call('null', () => [null]);
    call('nothing', () => []);
    call('effort 0', c => [c.picture('kodim13-64'), {effort: 0}]);
    call(entry === 'max' ? 'effort 11' : 'effort 10', c => [c.picture('kodim13-64'), {effort: entry === 'max' ? 11 : 10}]);
    call('a bad fidelity', c => [c.picture('kodim13-64'), {fidelity: 'bogus'}]);
    call('a bad width', () => [{data: new Uint8Array(16), width: 0, height: 4}]);
    call('an unknown option', c => [c.picture('kodim13-64'), {bogus: 1}]);
  }
  const refuse = (entry, why, run) => add(entry, 'refuses ' + why, null, null, '-', 0, run);
  refuse('rapier', 'lossy effort 5', async c => (await c.load('rapier')).encode(c.picture('kodim13-64'), {effort: 5, fidelity: {quality: 80}}));
  refuse('rapier', 'jpeg option', async c => (await c.load('rapier')).encode(c.picture('kodim13-64'), {jpeg: 'pixels'}));
  refuse('rapier', 'gainMap option', async c => (await c.load('rapier')).encode(c.picture('kodim13-64'), {gainMap: true}));
  refuse('rapier', 'progressive option', async c => (await c.load('rapier')).encode(c.picture('kodim13-64'), {effort: 6, fidelity: {quality: 85}, progressive: true}));
  refuse('rapier', 'a JPEG Blob', async c => (await c.load('rapier')).encode(new Blob([readFileSync(join(FIXTURES, 'small.jpg'))], {type: 'image/jpeg'})));
  refuse('rapier', 'fit with a detached buffer', async c => (await c.load('rapier')).fit(detached(), {maxBytes: 1000}));
  refuse('rapier', 'variants with a detached buffer', async c => (await c.load('rapier')).variants(detached(), {outputs: [{width: 8}]}));
  refuse('jpeg', 'a PNG', async c => (await c.load('jpeg')).recompress(encodePng(c.picture('kodim13-64'))));
  refuse('jpeg', 'null', async c => (await c.load('jpeg')).recompress(null));
  refuse('jpeg', 'a JPEG to restore', async c => (await c.load('jpeg')).restore(readFileSync(join(FIXTURES, 'kodim01-q85-420.jpg'))));
  refuse('decode', 'null', async c => (await c.load('decode')).decode(null));
  refuse('decode', 'four bytes', async c => (await c.load('decode')).decode(new Uint8Array([1, 2, 3, 4])));
  refuse('metadata', 'three bytes', async c => (await c.load('metadata')).header(new Uint8Array([1, 2, 3])));
  refuse('resumable', 'null', async c => (await c.load('resumable')).start(null));
  return done();
}

async function cli(c, name, bytes, args) {
  const dir = mkdtempSync(join(tmpdir(), 'jxl-bytes-cli-'));
  try {
    writeFileSync(join(dir, name), bytes);
    try { execFileSync(process.execPath, [c.load.file('cli'), join(dir, name), ...args], {timeout: 300000, stdio: ['ignore', 'pipe', 'pipe']}); }
    catch (error) { return {exit: error.status ?? 'killed', stderr: String(error.stderr ?? '').split('\n').filter(line => !/^\s+at /.test(line)).join('\n').replace(/\/[^\s:]+\//g, '')}; }
    return new Uint8Array(readFileSync(join(dir, name.replace(/\.\w+$/, '.jxl'))));
  } finally { rmSync(dir, {recursive: true, force: true}); }
}
async function resumable(c) {
  const {start, advance, finish} = await c.load('resumable'), {encode} = await c.load('max'), pic = c.picture('kodim13-64');
  const original = new Uint8Array(pic.data.buffer, pic.data.byteOffset, pic.data.byteLength), parts = new Map();
  const job = {operation: encode, store: {readSource: (o, l) => original.subarray(o, o + l), read: ref => parts.get(ref.hash), write: (ref, bytes) => { parts.set(ref.hash, new Uint8Array(bytes)); }},
    input: {generation: 'bytes', sha256: sha(original), byteLength: original.length, kind: 'pixels', width: pic.width, height: pic.height}};
  let checkpoint = await start({...job, options: {effort: 3, fidelity: 'exact'}});
  for (let n = 0; n < 100000; n++) { const step = await advance(checkpoint, job); checkpoint = step.checkpoint; if (step.done) return finish(checkpoint, job); }
  throw new Error('resumable did not finish');
}


function plain(value, depth = 0) {
  if (ArrayBuffer.isView(value)) return {bytes: sha(new Uint8Array(value.buffer, value.byteOffset, value.byteLength)), length: value.byteLength, type: value.constructor.name};
  if (value instanceof ArrayBuffer) return plain(new Uint8Array(value), depth);
  if (typeof value === 'function') return 'function';
  if (typeof value === 'bigint') return String(value);
  if (!value || typeof value !== 'object') return value === undefined ? '(undefined)' : value;
  if (depth > 6) return '(deep)';
  if (Array.isArray(value)) return value.map(item => plain(item, depth + 1));
  const out = {};
  for (const key of Object.keys(value).sort()) if (!/^(ms|elapsed|duration|durations|time|timings?)$/i.test(key)) out[key] = plain(value[key], depth + 1);
  return out;
}
async function answer(run) {
  let timer;
  try {
    const value = await Promise.race([run(), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('row timed out')), ROW_TIMEOUT); })]);
    const bytes = value instanceof Uint8Array ? value : value?.bytes instanceof Uint8Array ? value.bytes : null;
    if (bytes) return {bytes: String(bytes.length), sha256: sha(bytes)};
    return {bytes: '-', sha256: sha(JSON.stringify(plain(value)))};
  } catch (error) {
    const threw = {name: error?.name ?? typeof error, code: error?.code ?? null, message: String(error?.message ?? error)};
    const kept = threw.code ? threw : {name: threw.name, code: null};
    return {bytes: 'threw ' + (threw.code ?? threw.name), sha256: sha(JSON.stringify(kept)), message: threw.message};
  } finally { clearTimeout(timer); }
}

function loader(dir) {
  const cache = new Map();
  const file = name => {
    if (!dir) return join(SOURCE, name + '.mjs');
    const exp = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).exports['./' + name];
    return join(dir, !exp ? `dist/${name}.mjs` : typeof exp === 'string' ? exp : exp.node || exp.import);
  };
  const load = name => { if (!cache.has(name)) cache.set(name, import(pathToFileURL(file(name)).href)); return cache.get(name); };
  load.file = file;
  return load;
}

async function work() {
  const [, , , side, pictures, group, out] = process.argv, source = side === '-';
  if (source) globalThis.__RAPIER_JXL_PROBES__ = false;
  const [entry, helpers] = group.split('|'), load = loader(source ? null : side), picture = pictureReader(pictures);
  if (+helpers) (await load(entry)).configure({helpers: {count: +helpers, memoryBytes: 1 << 30}});
  const result = [];
  for (const row of rows().filter(row => row.group === group && row.id.startsWith(process.env.JXL_BYTES_ONLY || ''))) {
    const t = Date.now();
    result.push({id: row.id, ...await answer(() => row.run({load, picture})), ms: Date.now() - t});
    writeFileSync(out, JSON.stringify(result));
  }
  writeFileSync(out, JSON.stringify(result));
  for (const name of ['rapier', 'max', 'upload', 'capture', 'capture-complete', 'animation', 'format', 'jpeg', 'decode']) {
    try { await (await load(name)).close?.(); } catch {}
  }
  process.exit(0);
}


const COLUMNS = ['module', 'call', 'effort', 'fidelity', 'picture', 'helpers', 'bytes', 'sha256'];
const key = row => row.id;
export function readTable(file = TABLE) {
  const files = new Map(), sizes = new Map();
  if (!existsSync(file)) return {files, sizes};
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line || line.startsWith('#') || line.startsWith('module\t')) continue;
    const [module, call, effort, fidelity, picture, helpers, bytes, sha256] = line.split('\t');
    if (call === 'brotli') sizes.set(module, Number(bytes));
    else files.set([module, call, effort, fidelity, picture, helpers].join(' '), {bytes, sha256});
  }
  return {files, sizes};
}
function writeTable(file, list, results, sizes, note) {
  const lines = ['# rapier-jxl\'s byte table (repo/tools/jxl-bytes.mjs): each row\'s file length and SHA-256, the same from the source',
    '# and the built package, and each module\'s Brotli 11 size (call brotli, may only fall). Written by --write; never by hand.' + (note ? '\n# Last growth: ' + note : ''),
    COLUMNS.join('\t')];
  for (const [module, file] of SIZE_MODULES) if (sizes.has(module)) lines.push([module, 'brotli', '-', '-', file, '-', sizes.get(module), '-'].join('\t'));
  for (const row of list) { const r = results.get(row.id); lines.push([row.module, row.call, row.effort === '-' ? '-' : 'e' + row.effort, row.fidelity, row.picture, 'h' + row.helpers, r.bytes, r.sha256].join('\t')); }
  writeFileSync(file, lines.join('\n') + '\n');
}
export function packageSizes(dir) {
  const sizes = new Map();
  for (const [module, file] of SIZE_MODULES) {
    const path = join(dir, 'dist', file);
    if (existsSync(path)) sizes.set(module, brotliCompressSync(readFileSync(path), {params: {[constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT}}).length);
  }
  return sizes;
}


async function main() {
  const args = process.argv.slice(2), flag = name => args.includes(name), value = name => args[args.indexOf(name) + 1];
  const valued = ['--jobs', '--only', '--table', '--receipt', '--build-cache', '--tarball', '--grow', '--slowest', '--pictures'];
  const only = flag('--only') ? value('--only') : '', table = flag('--table') ? resolve(value('--table')) : TABLE;
  const all = rows().filter(row => row.id.startsWith(only));
  if (new Set(rows().map(key)).size !== rows().length) throw new Error('two rows share an id');
  if (flag('--list')) { for (const row of all) console.log(row.id); return 0; }
  if (flag('--pictures')) { const out = resolve(value('--pictures')); console.log(JSON.stringify(await makePictures(out))); return 0; }
  if (flag('--write') && only) throw new Error('--write records the whole table: drop --only');
  const sourceOnly = flag('--source-only');
  const named = args.find((a, i) => !a.startsWith('--') && !valued.includes(args[i - 1]));
  const supplied = named || (!flag('--build-cache') && process.env.JXL_PACKAGE);
  let dir = !sourceOnly && supplied ? resolve(supplied) : undefined, extracted = null;
  if (!sourceOnly) {
    if (flag('--tarball')) { extracted = mkdtempSync(join(tmpdir(), 'jxl-bytes-package-')); execFileSync('tar', ['xzf', resolve(value('--tarball')), '-C', extracted]); dir = join(extracted, 'package'); }
    dir ??= builtPackage(REPO, flag('--build-cache') ? value('--build-cache') : undefined).dir;
  } else if (flag('--write')) throw new Error('--write needs the package as well: drop --source-only');
  const scratch = mkdtempSync(join(tmpdir(), 'jxl-bytes-')), started = Date.now();
  try {
    await makePictures(join(scratch, 'pictures'));
    const jobs = Math.max(1, +(flag('--jobs') ? value('--jobs') : cpus().length) || 1);
    const sides = sourceOnly ? {source: '-'} : {source: '-', package: dir};
    const groups = [...new Set(all.map(row => row.group))];
    const cost = group => all.filter(row => row.group === group).reduce((n, row) => n + (row.effort === 'default' || +row.effort >= 7 ? 4 : 1), 0) * (1 + +group.split('|')[1]);
    const tasks = [];
    for (const group of groups.sort((a, b) => cost(b) - cost(a))) for (const [side, target] of Object.entries(sides)) {
      const out = join(scratch, `${side}-${group.replace(/\W/g, '_')}.json`);
      tasks.push({side, out, weight: 1 + +group.split('|')[1], start: () => new Promise(done => fork(SELF, ['--worker', target, join(scratch, 'pictures'), group, out],
        {stdio: ['ignore', 'ignore', 'inherit', 'ipc'], env: {...process.env, JXL_BYTES_ONLY: only}}).on('exit', done))});
    }
    let busy = 0;
    await new Promise(finish => {
      const next = () => {
        if (!tasks.length && !busy) return finish();
        while (tasks.length && (busy === 0 || busy + tasks[0].weight <= jobs)) {
          const task = tasks.shift(); busy += task.weight;
          task.start().then(() => { busy -= task.weight; next(); });
        }
      };
      next();
    });
    const read = side => new Map(readdirSync(scratch).filter(f => f.startsWith(side + '-') && f.endsWith('.json'))
      .flatMap(f => { try { return JSON.parse(readFileSync(join(scratch, f), 'utf8')); } catch { return []; } }).map(r => [r.id, r]));
    const source = read('source'), built = sourceOnly ? null : read('package');
    const {files: recorded, sizes: recordedSizes} = readTable(table);
    const failures = [];
    const knownFile = flag('--table') ? resolve(dirname(table), 'jxl-bytes-known.tsv') : KNOWN;
    const known = new Map(existsSync(knownFile) ? readFileSync(knownFile, 'utf8').split('\n').filter(line => line && !line.startsWith('#')).map(line => line.split('\t')) : []);
    const seen = new Set();
    for (const row of all) {
      const a = source.get(row.id), b = built?.get(row.id);
      if (!a) failures.push(`NO ANSWER (source) ${row.id}`);
      if (built && !b) failures.push(`NO ANSWER (package) ${row.id}`);
      if (a && b && (a.sha256 !== b.sha256 || a.bytes !== b.bytes)) {
        const fault = 'PACKAGE DIFFERS ' + row.id;
        if (known.has(fault)) seen.add(fault);
        if (flag('--strict-package') || !known.has(fault))
          failures.push(`${fault}\n  source:  ${a.bytes} ${a.sha256.slice(0, 16)}${a.message ? ' ' + a.message.slice(0, 120) : ''}\n  package: ${b.bytes} ${b.sha256.slice(0, 16)}${b.message ? ' ' + b.message.slice(0, 120) : ''}`);
      }
    }
    const byHelpers = new Map();
    for (const row of all) { const r = source.get(row.id); if (!r) continue; const k = row.id.replace(/ h\d+$/, ''); if (!byHelpers.has(k)) byHelpers.set(k, []); byHelpers.get(k).push([row.helpers, r]); }
    for (const [k, list] of byHelpers) if (list.length > 1 && new Set(list.map(([, r]) => r.sha256)).size > 1)
      (known.has('HELPERS DIFFER ' + k) ? seen.add('HELPERS DIFFER ' + k) && [] : failures).push(`HELPERS DIFFER ${k}: ${list.map(([h, r]) => `h${h} ${r.bytes} ${r.sha256.slice(0, 16)}`).join(' | ')}`);
    const changed = [];
    if (!flag('--write')) {
      for (const row of all) {
        const now = source.get(row.id), was = recorded.get(row.id);
        if (!now) continue;
        if (!was) changed.push(`NOT IN THE TABLE ${row.id}: ${now.bytes} ${now.sha256.slice(0, 16)}`);
        else if (was.sha256 !== now.sha256 || was.bytes !== now.bytes) changed.push(`CHANGED ${row.id}: ${was.bytes} ${was.sha256.slice(0, 16)} -> ${now.bytes} ${now.sha256.slice(0, 16)}${now.message ? ' (' + now.message.slice(0, 120) + ')' : ''}`);
      }
      if (!only) for (const id of recorded.keys()) if (!all.some(row => row.id === id)) changed.push(`NO LONGER A ROW ${id}`);
    }
    const sizes = sourceOnly ? new Map() : packageSizes(dir), grew = [];
    for (const [module, now] of sizes) {
      const was = recordedSizes.get(module);
      const line = `${module.padEnd(17)} ${String(now).padStart(8)} B${was === undefined ? '  (new)' : now === was ? '' : `  ${now > was ? '+' : ''}${now - was} B`}`;
      console.log('brotli ' + line);
      if (was !== undefined && now > was) grew.push(line.trim());
    }
    const warnSizes = args.includes('--sizes=warn');
    if (grew.length && !(flag('--write') && flag('--grow'))) {
      const line = 'LARGER THAN THE TABLE (a step that buys bytes on purpose writes with --grow \'<why>\'):\n  ' + grew.join('\n  ');
      if (warnSizes) console.error(line); else failures.push(line);
    }
    for (const [fault, why] of known) {
      const id = fault.replace(/^(PACKAGE|HELPERS) DIFFER(S)? /, ''), ran = all.some(row => row.id === id || row.id.replace(/ h\d+$/, '') === id);
      if (seen.has(fault)) console.log(`KNOWN ${fault} (${why})`);
      else if (ran && (!sourceOnly || fault.startsWith('HELPERS'))) failures.push(`KNOWN FAULT GONE ${fault}: delete its line from ${knownFile}`);
    }
    for (const line of [...failures, ...changed]) console.log(line);
    const seconds = Math.round((Date.now() - started) / 1000);
    if (flag('--slowest')) for (const r of [...source.values()].sort((x, y) => y.ms - x.ms).slice(0, +value('--slowest'))) console.log(`${String(r.ms).padStart(8)} ms  ${r.id}`);
    const ok = !failures.length && (flag('--write') || !changed.length);
    if (flag('--write') && !failures.length) writeTable(table, all, source, sizes, flag('--grow') && grew.length ? value('--grow') : (existsSync(table) ? readFileSync(table, 'utf8').match(/^# Last growth: (.*)$/m)?.[1] : undefined));
    if (flag('--receipt')) writeFileSync(value('--receipt'), JSON.stringify({gate: 'jxl-bytes', rows: all.length, complete: !only, sourceOnly, package: dir ?? null,
      tableSha256: existsSync(table) ? sha(readFileSync(table)) : null, failures: failures.length, changed: changed.length, sizes: Object.fromEntries(sizes), ok, seconds}, null, 1) + '\n');
    console.log(`${ok ? 'ok' : 'FAILED'}: ${all.length} rows${sourceOnly ? ' from the source' : ' from the source and the package'}, ${failures.length} failures, ` +
      `${changed.length} rows unlike the table${flag('--write') && ok ? ' (table written)' : ''}, ${seconds} s`);
    return ok ? 0 : 1;
  } finally {
    rmSync(scratch, {recursive: true, force: true});
    if (extracted) rmSync(extracted, {recursive: true, force: true});
  }
}

if (process.argv[1] && resolve(process.argv[1]) === SELF) {
  if (process.argv[2] === '--worker') await work();
  else process.exitCode = await main();
}

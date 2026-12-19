#!/usr/bin/env node
// SPDX-License-Identifier: MIT
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFile, writeFile, readdir, lstat, realpath, mkdir, rename} from 'node:fs/promises';
import {basename, dirname, extname, isAbsolute, join, relative, resolve, sep} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {LIBJXL_VERSION} from '../../handover/tools/libjxl-pin.mjs';
import {decode} from '../images/jxl/v7/decode.mjs';

const SELF = fileURLToPath(import.meta.url);
const FIXTURE_JPEG = fileURLToPath(new URL('../images/jxl/public/test/fixtures/small.jpg', import.meta.url));
const ROW_PREFIX = 'JXL_PARITY_ROW ';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const EFFORTS = [1, 3, 7], QUALITIES = [50, 82, 95];
const MAX_ITEMS = 4096;
const POSITIVE = (value, label, max) => {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 1 || n > max) throw new Error(label + ' must be an integer from 1 through ' + max);
  return n;
};
const assert = (condition, message) => { if (!condition) throw new Error(message); };

function options(argv) {
  const out = {timeoutMs: 120000, memoryMiB: 2048, maxPixels: 4000000, maxFiles: 128, maxInputMiB: 32};
  const seen = Object.create(null);
  if (argv.length % 2) throw new Error('Flags require values.');
  const keys = {'--corpus': 'corpus', '--receipt': 'receipt', '--timeout-ms': 'timeoutMs',
    '--memory-mib': 'memoryMiB', '--max-pixels': 'maxPixels', '--max-files': 'maxFiles', '--max-input-mib': 'maxInputMiB'};
  for (let i = 0; i < argv.length; i += 2) {
    const key = keys[argv[i]];
    if (!key || Object.hasOwn(seen, argv[i])) throw new Error('Unknown or duplicate flag: ' + argv[i]);
    seen[argv[i]] = true;
    out[key] = argv[i + 1];
  }
  if (!out.corpus || !out.receipt) throw new Error('Usage: JXL_DJXL=/path/to/djxl node repo/tools/jxl-libjxl-parity.mjs --corpus /home/user/jxl-bench-corpus --receipt /tmp/jxl-libjxl-parity.json');
  out.timeoutMs = POSITIVE(out.timeoutMs, 'timeout-ms', 900000);
  out.memoryMiB = POSITIVE(out.memoryMiB, 'memory-mib', 16384);
  out.maxPixels = POSITIVE(out.maxPixels, 'max-pixels', 24000000);
  out.maxFiles = POSITIVE(out.maxFiles, 'max-files', 4096);
  out.maxInputMiB = POSITIVE(out.maxInputMiB, 'max-input-mib', 256);
  assert(out.memoryMiB >= 512, 'memory-mib must be at least 512');
  return out;
}

function admittedDimensions(width, height, maxPixels) {
  assert(Number.isSafeInteger(width) && Number.isSafeInteger(height) && width > 0 && height > 0,
    'Invalid image dimensions');
  assert(width <= 16384 && height <= 16384 && width * height <= maxPixels,
    'Image exceeds maximum dimensions/pixels: ' + width + 'x' + height);
}

function within(root, name) {
  assert(typeof name === 'string' && name.length && !isAbsolute(name), 'A corpus path must be relative.');
  const path = resolve(root, name);
  assert(path.startsWith(root + sep), 'Corpus path escapes the corpus: ' + name);
  return path;
}

async function admittedFile(path, root, maxBytes) {
  const real = await realpath(path);
  if (root) assert(real === path && (real.startsWith(root + sep) || real === root), 'Symlink or escaped source: ' + path);
  const info = await lstat(path);
  assert(info.isFile() && info.size > 0 && info.size <= maxBytes, 'Invalid/oversized source: ' + path);
  return info;
}

function jpegDimensions(bytes) {
  assert(bytes.length >= 4 && bytes[0] === 255 && bytes[1] === 216, 'Not JPEG SOI');
  for (let i = 2; i < bytes.length;) {
    assert(bytes[i++] === 255, 'Invalid JPEG marker');
    while (bytes[i] === 255) i++;
    const marker = bytes[i++];
    if (marker === 216 || marker === 1 || marker >= 208 && marker <= 215) continue;
    assert(marker !== 217 && marker !== 218 && i + 2 <= bytes.length, 'JPEG has no frame dimensions');
    const length = (bytes[i] << 8) | bytes[i + 1];
    assert(length >= 2 && i + length <= bytes.length, 'Invalid JPEG segment length');
    if (marker >= 192 && marker <= 207 && ![196, 200, 204].includes(marker)) {
      assert(length >= 7, 'Invalid JPEG SOF');
      return {width: (bytes[i + 5] << 8) | bytes[i + 6], height: (bytes[i + 3] << 8) | bytes[i + 4]};
    }
    i += length;
  }
  throw new Error('JPEG has no supported SOF marker');
}

async function collect(corpus, limits) {
  const root = await realpath(resolve(corpus));
  assert((await lstat(root)).isDirectory(), 'Corpus is not a directory');
  let visited = 0;
  const files = [];
  async function walk(dir) {
    for (const item of (await readdir(dir, {withFileTypes: true})).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
      if (++visited > MAX_ITEMS) throw new Error('Corpus exceeds directory entry budget');
      const path = join(dir, item.name);
      assert(!item.isSymbolicLink(), 'Symlink in corpus: ' + path);
      if (item.isDirectory()) await walk(path);
      else if (item.isFile()) files.push(path);
      else throw new Error('Unsupported filesystem entry: ' + path);
    }
  }
  await walk(root);
  const manifestPath = join(root, 'manifest.json');
  let manifest = null;
  if (files.includes(manifestPath)) {
    await admittedFile(manifestPath, root, 2 << 20);
    manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    assert(Array.isArray(manifest) && manifest.length > 0, 'Corpus manifest must be a nonempty array');
  }
  const pixels = [], jpeg = [];
  if (manifest) {
    for (const row of manifest) {
      assert(row && typeof row === 'object' && typeof row.id === 'string' &&
        typeof row.pixels === 'string' && /^[a-f0-9]{64}$/i.test(row.rgbaHash ?? ''), 'Invalid manifest row');
      admittedDimensions(row.width, row.height, limits.maxPixels);
      const path = within(root, row.pixels);
      await admittedFile(path, root, limits.maxInputMiB * 1048576);
      assert(files.includes(path), 'Manifest refers to absent corpus file: ' + row.pixels);
      pixels.push({kind: 'rgba', name: row.id, path, width: row.width, height: row.height, expectedHash: row.rgbaHash.toLowerCase()});
    }
  } else {
    for (const path of files) {
      const ext = extname(path).toLowerCase();
      if (ext !== '.png' && ext !== '.rgba') continue;
      const name = relative(root, path);
      await admittedFile(path, root, limits.maxInputMiB * 1048576);
      let dimensions;
      if (ext === '.png') {
        const file = await readFile(path);
        assert(file.length >= 24 && file.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])) &&
          file.toString('ascii', 12, 16) === 'IHDR', 'Invalid PNG header: ' + name);
        dimensions = {width: file.readUInt32BE(16), height: file.readUInt32BE(20)};
      } else {
        const found = basename(path).match(/(?:^|[-_])(\d+)x(\d+)\.rgba$/i);
        assert(found, 'Raw RGBA requires dimensions in filename (image-640x480.rgba) or manifest.json: ' + name);
        dimensions = {width: Number(found[1]), height: Number(found[2])};
      }
      admittedDimensions(dimensions.width, dimensions.height, limits.maxPixels);
      pixels.push({kind: ext === '.png' ? 'png' : 'rgba', name, path, ...dimensions});
    }
  }
  for (const path of files) if (['.jpg', '.jpeg'].includes(extname(path).toLowerCase())) {
    await admittedFile(path, root, limits.maxInputMiB * 1048576);
    const dimensions = jpegDimensions(await readFile(path));
    admittedDimensions(dimensions.width, dimensions.height, limits.maxPixels);
    jpeg.push({kind: 'jpeg', name: relative(root, path), path, ...dimensions});
  }
  const bundled = await admittedFile(FIXTURE_JPEG, null, limits.maxInputMiB * 1048576);
  assert(bundled.size > 0, 'Missing mandatory JPEG fixture');
  const dims = jpegDimensions(await readFile(FIXTURE_JPEG));
  admittedDimensions(dims.width, dims.height, limits.maxPixels);
  jpeg.push({kind: 'jpeg', name: 'bundled/small.jpg', path: FIXTURE_JPEG, ...dims});
  assert(pixels.length > 0, 'Corpus must contain at least one PNG or RGBA image');
  assert(pixels.length + jpeg.length <= limits.maxFiles, 'Corpus exceeds max-files; no sources are silently excluded');
  const names = new Set();
  for (const source of [...pixels, ...jpeg]) {
    assert(!names.has(source.kind + ':' + source.name), 'Duplicate corpus identifier: ' + source.name);
    names.add(source.kind + ':' + source.name);
  }
  return {root, manifest: Boolean(manifest), pixels, jpeg};
}

function matrix(corpus) {
  const cases = [], add = (source, entry, mode, options = {}) =>
    cases.push({source, entry, mode, options, label: source.name + ':' + entry + ':' + mode +
      (options.effort === undefined ? '' : ':e' + options.effort) +
      (options.quality === undefined ? '' : ':q' + options.quality)});
  for (const source of corpus.pixels) {
    add(source, 'core', 'lossless', {quality: 100});
    for (const effort of EFFORTS) add(source, 'effort', 'lossless', {quality: 100, effort});
    for (const quality of QUALITIES) for (const effort of EFFORTS)
      add(source, 'effort', 'lossy', {quality, effort});
  }
  for (const source of corpus.jpeg) for (const entry of ['jpeg', 'upload-jpeg'])
    add(source, entry, 'jpeg', {effort: 7});
  const small = corpus.pixels.filter(s => s.width >= 32 && s.height >= 32)
    .sort((a, b) => a.width * a.height - b.width * b.height)[0];
  assert(small, 'Specialized encoders require one corpus image at least 32x32');
  for (const [entry, mode, opts] of [
    ['core', 'lossy', {quality: 82}],
    ['photo', 'lossy', {quality: 82, effort: 3}],
    ['photo-ans', 'lossy', {quality: 82, effort: 3}],
    ['photo-advanced', 'lossy', {quality: 95, effort: 7, transforms: 'auto'}],
    ['noise', 'lossy', {quality: 82, effort: 3, noise: 'photon'}],
    ['hybrid', 'lossy', {quality: 82, effort: 3}],
    ['graphics', 'lossless', {maxColorError: 0}],
    ['graphics', 'lossy', {maxColorError: 2}],
    ['delta-palette', 'lossless', {}],
    ['channels', 'lossless', {}],
    ['layers', 'lossless', {}],
    ['photo-plan', 'lossy', {quality: 82, effort: 3}],
    ['score', 'lossy', {effort: 3}],
    ['metadata', 'lossless', {}],
  ]) add(small, entry, mode, opts);
  for (const entry of ['animation', 'animation-atlas', 'patches', 'patch-composition', 'splines'])
    add({kind: 'synthetic', name: 'builtin/' + entry}, entry, entry.startsWith('animation') ? 'animation' :
      entry === 'splines' ? 'lossy' : 'lossless');
  return cases;
}

async function sourceBytes(source, cfg) {
  if (source.kind === 'synthetic') return null;
  await admittedFile(source.path, null, cfg.maxInputMiB * 1048576);
  const bytes = await readFile(source.path);
  if (source.kind === 'jpeg') {
    const dims = jpegDimensions(bytes);
    assert(dims.width === source.width && dims.height === source.height, 'JPEG geometry changed');
    return {bytes: new Uint8Array(bytes), width: dims.width, height: dims.height, sourceHash: hash(bytes)};
  }
  let data;
  if (source.kind === 'png') {
    assert(bytes.length >= 33 && bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])) &&
      bytes.toString('ascii', 12, 16) === 'IHDR', 'Invalid PNG header');
    const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20);
    admittedDimensions(width, height, cfg.maxPixels);
    assert(width === source.width && height === source.height, 'PNG geometry changed');
    assert([1, 2, 4, 8].includes(bytes[24]), 'PNG parity inputs use at most 8 bits per sample');
    const {readPNG16} = await import('../images/jxl/source.mjs');
    const picture = await readPNG16(bytes);
    assert(picture.width === source.width && picture.height === source.height, 'PNG geometry changed');
    assert(picture.bitDepth === 8 && (picture.data instanceof Uint8Array || picture.data instanceof Uint8ClampedArray),
      'PNG parity inputs must produce 8-bit samples');
    data = new Uint8Array(picture.data.buffer, picture.data.byteOffset, picture.data.byteLength);
  } else data = new Uint8Array(bytes);
  admittedDimensions(source.width, source.height, cfg.maxPixels);
  assert(data.length === source.width * source.height * 4, 'Raw RGBA byte count differs from dimensions');
  const sourceHash = hash(data);
  if (source.expectedHash) assert(sourceHash === source.expectedHash, 'Manifest RGBA SHA-256 mismatch: ' + source.name);
  return {data, width: source.width, height: source.height, sourceHash};
}

function planar(source) {
  const n = source.width * source.height, color = Array.from({length: 3}, () => new Uint8Array(n)), alpha = new Uint8Array(n);
  for (let p = 0; p < n; p++) {
    for (let c = 0; c < 3; c++) color[c][p] = source.data[p * 4 + c];
    alpha[p] = source.data[p * 4 + 3];
  }
  return {width: source.width, height: source.height, color, extraChannels: [{type: 'alpha', data: alpha}]};
}

async function encoded(job, source) {
  const {entry, options: opts} = job;
  const at = name => import('../images/jxl/' + name + '.mjs');
  const INTERNAL = {
    index: async () => ({encode: (await at('core-steps')).encode}),
    effort: async () => {
      const [{effortJob}, {searchV6}, {photoAnsSteps}, {job}, {SCREEN_LADDER}, {complete}] = await Promise.all(['effort-job', 'photo-v6-search', 'photo-v6-blocks', 'admit', 'screen-ladder', 'bits'].map(at));
      return {encode: (data, width, height, options) => complete(job(effortJob(data, width, height, options, false, undefined, searchV6, photoAnsSteps, SCREEN_LADDER)))};
    },
    'photo-ans': async () => {
      const [{photoJob}, {searchV6}, {photoAnsSteps}, {complete}] = await Promise.all(['photo-job', 'photo-v6-search', 'photo-v6-blocks', 'bits'].map(at));
      return {encodePhoto: (data, width, height, options) => complete(photoJob(data, width, height, options, photoAnsSteps, searchV6))};
    },
  };
  const call = async module => INTERNAL[module] ? INTERNAL[module]() : at(module);
  if (entry === 'animation' || entry === 'animation-atlas') {
    const {alphaCase, shownFrames} = await import('../images/jxl/public/test/animation-cases.mjs');
    const atlasFixture = entry === 'animation-atlas'
      ? (await import('../images/jxl/public/test/atlas-cases.mjs')).spriteAnimation({count: 4}) : null;
    const animation = atlasFixture?.animation ?? alphaCase(72, 40, 3);
    const mod = await call(entry);
    const bytes = entry === 'animation' ? mod.encodeAnimation(animation, {quality: 100, effort: 3})
      : mod.encodeAnimationAtlas(animation, {quality: 100, effort: 3,
        atlas: atlasFixture.atlas, atlasMode: 'force'});
    const frames = shownFrames(animation);
    return {bytes, width: animation.width, height: animation.height, animation, frames,
      sourceHash: hash(Buffer.concat(frames.map(frame => Buffer.from(frame.data))))};
  }
  if (entry === 'patches') {
    const {authoredPatchCases, patchExpected} = await import('../images/jxl/public/test/patch-cases.mjs');
    const selected = authoredPatchCases().find(row => row.name === 'replace');
    assert(selected, 'Missing authored patches fixture');
    const {encodePatches} = await call('patches');
    return {bytes: encodePatches(selected.data, selected.width, selected.height, selected.options),
      width: selected.width, height: selected.height,
      expected: patchExpected(selected.data, selected.width, selected.height, selected.options),
      sourceHash: hash(selected.data)};
  }
  if (entry === 'patch-composition') {
    const {patchPlanes} = await import('../images/jxl/public/test/patch-composition-cases.mjs');
    const base = patchPlanes(17, 13, {extras: false}), reference = patchPlanes(8, 7, {extras: false, seed: 7});
    const input = {base: {image: base}, references: [{slot: 0, image: reference}],
      patches: [{reference: 0, sourceX: 1, sourceY: 1, width: 5, height: 4, positions: [{x: 4, y: 3}]}]};
    const expected = new Uint8Array(base.width * base.height * 4);
    for (let p = 0; p < base.width * base.height; p++) {
      for (let c = 0; c < 3; c++) expected[p * 4 + c] = base.color[c][p];
      expected[p * 4 + 3] = 255;
    }
    for (let y = 0; y < 4; y++) for (let x = 0; x < 5; x++) {
      const dest = ((y + 3) * base.width + x + 4) * 4, src = (y + 1) * reference.width + x + 1;
      for (let c = 0; c < 3; c++) expected[dest + c] = reference.color[c][src];
    }
    const {encodePatchComposition} = await call('patches');
    return {bytes: encodePatchComposition(input), width: base.width, height: base.height,
      expected, sourceHash: hash(Buffer.concat(base.color.map(channel => Buffer.from(channel))))};
  }
  if (entry === 'splines') {
    const {splineCases} = await import('../images/jxl/public/test/spline-cases.mjs');
    const selected = splineCases()[0];
    const {encodeSplines} = await call('splines');
    return {bytes: encodeSplines(selected.data, selected.width, selected.height, selected.options),
      width: selected.width, height: selected.height, sourceHash: hash(selected.data)};
  }
  assert(source, 'An image source is required for ' + entry);
  const {data, width, height, sourceHash} = source;
  let bytes, expected = job.mode === 'lossless' ? data : null;
  switch (entry) {
    case 'core': bytes = (await call('index')).encode(data, width, height, opts); break;
    case 'effort': bytes = (await call('effort')).encode(data, width, height, opts); break;
    case 'photo': bytes = (await call('photo')).encodePhoto(data, width, height, opts); break;
    case 'photo-ans': bytes = (await call('photo-ans')).encodePhoto(data, width, height, opts); break;
    case 'photo-advanced': bytes = (await call('photo-advanced')).encodePhoto(data, width, height, opts); break;
    case 'noise': bytes = (await call('photo-noise')).encodePhoto(data, width, height, opts); break;
    case 'hybrid': bytes = (await call('hybrid')).encodeHybrid(data, width, height, opts); break;
    case 'graphics': bytes = (await call('graphics')).encodeGraphics(data, width, height, opts); break;
    case 'delta-palette': bytes = (await call('delta-palette')).encodeDeltaPalette(data, width, height, opts); break;
    case 'channels': bytes = (await call('channels')).encodeChannels(planar(source)); break;
    case 'layers': bytes = (await call('layers')).encodeLayers({width, height, layers: [{image: planar(source)}]}); break;
    case 'photo-plan': {
      const plan = (await call('photo-plan')).createPhotoPlan(data, width, height, opts);
      try { bytes = plan.encode(opts.quality); } finally { plan.dispose(); }
      break;
    }
    case 'score': {
      const result = await (await call('gpu-search/legacy/score')).encodeToScore(data, width, height,
        {target: {ssimulacra2: 0}, effort: opts.effort});
      bytes = result.bytes; break;
    }
    case 'metadata': {
      const {encode} = await call('index');
      const {withMetadata} = await call('metadata');
      bytes = withMetadata(encode(data, width, height, {quality: 100}), {xmp: new TextEncoder().encode('<x:xmpmeta>Parity</x:xmpmeta>')});
      break;
    }
    case 'jpeg': bytes = (await (await call('v7/jpeg')).recompress(source.bytes, {effort: opts.effort})).bytes; expected = null; break;
    case 'upload-jpeg': bytes = (await (await call('v7/upload')).encode(new Blob([source.bytes]), {fidelity: 'exact', effort: Math.min(3, opts.effort)})).bytes; expected = null; break;
    default: throw new Error('Missing public entry adapter: ' + entry);
  }
  return {bytes, width, height, expected, sourceHash, jpegOriginal: source.bytes};
}

function bytesOfFloats(decoded, frame) {
  const {width, height, channels, data} = decoded, n = width * height, out = new Uint8Array(n * 4);
  assert(Number.isInteger(channels) && channels >= 1 && channels <= 4, 'Invalid djxl channel count');
  assert(data.length >= (frame + 1) * n * channels, 'Truncated djxl frame');
  const channel = (v) => {
    assert(Number.isFinite(v), 'Nonfinite native sample');
    return Math.round(Math.max(0, Math.min(1, v)) * 255);
  };
  for (let p = 0; p < n; p++) {
    const from = (frame * n + p) * channels, to = p * 4, gray = channels < 3;
    out[to] = channel(data[from]);
    out[to + 1] = channel(data[from + (gray ? 0 : 1)]);
    out[to + 2] = channel(data[from + (gray ? 0 : 2)]);
    out[to + 3] = channels === 2 ? channel(data[from + 1]) : channels === 4 ? channel(data[from + 3]) : 255;
  }
  return out;
}

function diff(a, b) {
  assert(a && b && a.length === b.length, 'RGBA lengths differ: ' + (a?.length ?? 'null') + ' / ' + (b?.length ?? 'null'));
  let mismatched = 0, maximum = 0, first = null;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) {
    mismatched++; maximum = Math.max(maximum, Math.abs(a[i] - b[i]));
    first ??= {sample: i, pixel: Math.floor(i / 4), channel: i % 4, actual: a[i], expected: b[i]};
  }
  return {mismatched, maximum, first};
}
function note(comparisons, label, actual, expected) {
  const checked = diff(actual, expected);
  comparisons[label] = checked;
  return checked.mismatched === 0;
}
const LOSSY_RGB_LEVELS = 1;
function noteLossyDecoders(comparisons, label, actual, expected) {
  assert(actual && expected && actual.length === expected.length, 'RGBA lengths differ');
  const channels = [0, 1, 2, 3].map(() => ({mismatched: 0, maximum: 0, signed: 0}));
  let first = null;
  for (let i = 0; i < actual.length; i++) if (actual[i] !== expected[i]) {
    const c = channels[i % 4], d = actual[i] - expected[i];
    c.mismatched++; c.maximum = Math.max(c.maximum, Math.abs(d)); c.signed += d;
    first ??= {sample: i, pixel: Math.floor(i / 4), channel: i % 4, actual: actual[i], expected: expected[i]};
  }
  const rgbMaximum = Math.max(channels[0].maximum, channels[1].maximum, channels[2].maximum);
  comparisons[label] = {criterion: 'alpha exact, RGB within ' + LOSSY_RGB_LEVELS + ' code value', channels, first,
    mismatched: channels.reduce((n, c) => n + c.mismatched, 0), maximum: Math.max(rgbMaximum, channels[3].maximum)};
  return channels[3].mismatched === 0 && rgbMaximum <= LOSSY_RGB_LEVELS;
}

export function primaryJpegEnd(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 4 || bytes[0] !== 255 || bytes[1] !== 216) return null;
  let i = 2, scan = false;
  const fits = n => i + n <= bytes.length;
  while (i < bytes.length) {
    if (scan) {
      if (bytes[i] !== 255) { i++; continue; }
      let j = i + 1;
      while (j < bytes.length && bytes[j] === 255) j++;
      if (j >= bytes.length) return null;
      const marker = bytes[j];
      if (marker === 0) { i = j + 1; continue; }
      i = j + 1;
      if (marker === 217) return i;
      if (marker === 1 || (marker >= 208 && marker <= 215)) continue;
      scan = false;
      if (marker === 216) continue;
      if (!fits(2)) return null;
      const length = (bytes[i] << 8) | bytes[i + 1];
      if (length < 2 || !fits(length)) return null;
      i += length;
      if (marker === 218) scan = true;
      continue;
    }
    if (bytes[i] !== 255) return null;
    while (i < bytes.length && bytes[i] === 255) i++;
    if (i >= bytes.length) return null;
    const marker = bytes[i++];
    if (marker === 217) return i;
    if (marker === 216 || marker === 1 || (marker >= 208 && marker <= 215)) continue;
    if (!fits(2)) return null;
    const length = (bytes[i] << 8) | bytes[i + 1];
    if (length < 2 || !fits(length)) return null;
    i += length;
    if (marker === 218) scan = true;
  }
  return null;
}

function sameBytes(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
function firstMismatch(actual, expected) {
  const n = Math.min(actual?.length ?? 0, expected?.length ?? 0);
  for (let i = 0; i < n; i++) if (actual[i] !== expected[i])
    return {byte: i, actual: actual[i], expected: expected[i]};
  if ((actual?.length ?? 0) !== (expected?.length ?? 0))
    return {byte: n, actualLength: actual?.length ?? 0, expectedLength: expected?.length ?? 0};
  return null;
}

export function judgeJpegReconstruction(own, foreign, original, jbrdTail) {
  if (!(own instanceof Uint8Array) || !(foreign instanceof Uint8Array) || !(original instanceof Uint8Array) ||
      !Number.isSafeInteger(jbrdTail) || jbrdTail < 1)
    return {pass: false, rapier: {mismatched: 1}, djxl: {mismatched: 1, reason: 'reconstruction bytes missing'}};
  const ownExact = sameBytes(own, original), foreignExact = sameBytes(foreign, original);
  if (ownExact && foreignExact) return {pass: true, rapier: {mismatched: 0}, djxl: {mismatched: 0}};
  const primaryEnd = primaryJpegEnd(original);
  const tailBytes = primaryEnd == null ? null : original.length - primaryEnd;
  const prefixExact = primaryEnd != null && sameBytes(foreign, original.subarray(0, primaryEnd));
  const tailBeyondJbrd = tailBytes != null && tailBytes > jbrdTail;
  if (ownExact && prefixExact && tailBeyondJbrd) return {pass: true, rapier: {mismatched: 0}, djxl: {
    mismatched: 0,
    criterion: 'djxl rebuilds the primary JPEG; a trailer longer than the jbrd tail field (' + jbrdTail +
      ' bytes) is not representable',
    sourceBytes: original.length, djxlBytes: foreign.length, primaryEnd, tailBytes,
  }};
  return {pass: false,
    rapier: ownExact ? {mismatched: 0} : {mismatched: 1, ownBytes: own.length, sourceBytes: original.length,
      ...firstMismatch(own, original)},
    djxl: {mismatched: foreignExact ? 0 : 1, djxlBytes: foreign.length, sourceBytes: original.length, primaryEnd,
      tailBytes, prefixExact, tailBeyondJbrd, ...(foreignExact ? {} : firstMismatch(foreign, original))}};
}

async function runChild(job, cfg) {
  const started = Date.now(), result = {label: job.label, entry: job.entry, mode: job.mode,
    source: job.source.name, options: job.options, ok: false};
  let oracle;
  try {
    assert(process.env.JXL_DJXL, 'JXL_DJXL must name the pinned djxl executable');
    const {djxlDecoder, djxlBudgetMs} = await import('../images/jxl/public/test/djxl-decoder.mjs');
    const djxlTimeoutMs = djxlBudgetMs(cfg.timeoutMs, job.source);
    result.djxlTimeoutMs = djxlTimeoutMs;
    oracle = await djxlDecoder({executable: process.env.JXL_DJXL, timeout: djxlTimeoutMs});
    assert(oracle && oracle.version === LIBJXL_VERSION, 'the pinned djxl is required');
    result.djxl = oracle.description;
    const input = await sourceBytes(job.source, cfg);
    const made = await encoded(job, input);
    const {bytes, width, height} = made;
    assert(bytes instanceof Uint8Array && bytes.length > 0 && bytes.length <= cfg.maxInputMiB * 1048576 * 2,
      'Encoder did not return admitted JPEG XL bytes');
    admittedDimensions(width, height, cfg.maxPixels);
    result.sourceSha256 = made.sourceHash;
    result.width = width; result.height = height;
    result.jxlBytes = bytes.length; result.jxlSha256 = hash(bytes);
    const colorSpace = job.mode === 'jpeg' ? 'original' : 'srgb';
    const actual = await decode(bytes, {format: 'uint8', colorSpace, applyOrientation: true, unpremultiplyAlpha: false});
    result.comparisonColorSpace = colorSpace;
    const decodedWidth = actual.orientation >= 5 ? height : width, decodedHeight = actual.orientation >= 5 ? width : height;
    result.orientation = actual.orientation;
    result.decodedWidth = decodedWidth; result.decodedHeight = decodedHeight;
    assert(actual.width === decodedWidth && actual.height === decodedHeight, 'Rapier decode returned different displayed dimensions');
    const comparisons = {};
    result.comparisons = comparisons;
    let pass = true;
    if (made.animation) {
      const {djxlAnimation} = await import('../images/jxl/public/test/animation-oracles.mjs');
      const native = await (await djxlAnimation(process.env.JXL_DJXL))(bytes);
      assert(actual.frames?.length === made.frames.length && native.frames.length === made.frames.length,
        'Animation frame count differs from shown frames');
      assert(native.loops === made.animation.loops, 'Native animation loop count differs');
      for (let f = 0; f < made.frames.length; f++) {
        const wanted = made.frames[f], rapier = actual.frames[f], lib = native.frames[f];
        assert(rapier.width === width && rapier.height === height &&
          rapier.data.length === width * height * 4 && lib.data.length === width * height * 4,
          'Animation frame dimensions differ');
        assert(Math.abs(lib.duration - wanted.duration) < 1, 'Native frame duration differs at frame ' + f);
        pass = note(comparisons, 'frame' + f + '.rapier-vs-djxl', rapier.data, lib.data) && pass;
        pass = note(comparisons, 'frame' + f + '.rapier-vs-source', rapier.data, wanted.data) && pass;
        pass = note(comparisons, 'frame' + f + '.djxl-vs-source', lib.data, wanted.data) && pass;
      }
      result.frames = made.frames.length;
    } else {
      const native = await oracle.decode(bytes, decodedWidth, decodedHeight);
      const nativeRGBA = bytesOfFloats(native, 0);
      assert((actual.data instanceof Uint8Array || actual.data instanceof Uint8ClampedArray) && actual.data.length === width * height * 4, 'Invalid Rapier RGBA8 output');
      result.rapierRgbaSha256 = hash(actual.data);
      result.djxlRgbaSha256 = hash(nativeRGBA);
      pass = (job.mode === 'lossy' || job.mode === 'jpeg' ? noteLossyDecoders : note)(comparisons, 'rapier-vs-djxl', actual.data, nativeRGBA) && pass;
      if (made.expected) {
        pass = note(comparisons, 'rapier-vs-source', actual.data, made.expected) && pass;
        pass = note(comparisons, 'djxl-vs-source', nativeRGBA, made.expected) && pass;
      }
      if (made.jpegOriginal) {
        const {reconstructJPEG} = await import('../images/jxl/jpeg.mjs');
        const {JBRD_TAIL} = await import('../images/jxl/jpeg-reconstruction.mjs');
        const own = reconstructJPEG(bytes), foreign = await oracle.reconstructJPEG(bytes);
        assert(own instanceof Uint8Array && foreign instanceof Uint8Array, 'JPEG reconstruction unavailable');
        const judged = judgeJpegReconstruction(own, foreign, made.jpegOriginal, JBRD_TAIL);
        comparisons['rapier-jpeg-reconstruction'] = judged.rapier;
        comparisons['djxl-jpeg-reconstruction'] = judged.djxl;
        if (!judged.pass) pass = false;
        result.reconstructedJpegSha256 = hash(own);
      }
      if (input?.data && job.mode === 'lossy' &&
        !['splines', 'patch-composition'].includes(job.entry) && !job.entry.startsWith('jpeg')) {
        for (const [label, rgba] of [['rapier', actual.data], ['djxl', nativeRGBA]]) {
          let changed = 0, first = null;
          for (let p = 0; p < width * height; p++) if (rgba[p * 4 + 3] !== input.data[p * 4 + 3]) {
            changed++; first ??= p;
          }
          comparisons[label + '.alpha-vs-source'] = {mismatched: changed, firstPixel: first};
          if (changed) pass = false;
        }
      }
    }
    result.ok = pass;
    if (!pass) result.error = 'Parity mismatch; see comparisons';
  } catch (error) {
    result.error = String(error?.stack || error).slice(0, 3000);
    if (error?.timedOut) result.timedOut = true;
    if (Number.isFinite(error?.elapsedMs)) {
      result.djxlMs = error.elapsedMs;
      result.djxlProcess = {code: error.code ?? null, signal: error.signal ?? null,
        killed: Boolean(error.killed), timedOut: Boolean(error.timedOut)};
    }
  } finally {
    try { await oracle?.close(); }
    catch (error) { result.ok = false; result.error = (result.error ?? '') + ' oracle close: ' + String(error); }
  }
  result.durationMs = Date.now() - started;
  return result;
}

async function rssKiBTree(pid) {
  const pending = [pid], seen = new Set();
  let sum = 0;
  while (pending.length) {
    const current = pending.pop();
    if (seen.has(current)) continue;
    seen.add(current);
    if (seen.size > 256) throw new Error('Case exceeded process count budget');
    let status, children;
    try {
      [status, children] = await Promise.all([
        readFile('/proc/' + current + '/status', 'utf8'),
        readFile('/proc/' + current + '/task/' + current + '/children', 'utf8'),
      ]);
    } catch (error) {
      if (error?.code === 'ENOENT' || error?.code === 'ESRCH') continue;
      throw error;
    }
    const match = /^VmRSS:\s*(\d+)\s*kB/m.exec(status);
    if (match) sum += Number(match[1]);
    for (const child of children.trim().split(/\s+/)) if (/^\d+$/.test(child)) pending.push(Number(child));
  }
  return sum;
}

async function supervised(job, cfg) {
  const payload = Buffer.from(JSON.stringify({job, cfg})).toString('base64url');
  const heapMiB = Math.min(768, Math.floor(cfg.memoryMiB / 2));
  const child = spawn(process.execPath, ['--max-old-space-size=' + heapMiB, SELF, '--case', payload],
    {detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: process.env});
  let stdout = '', stderr = '', failure = null, peakRssMiB = 0, monitoring = false;
  const kill = reason => {
    if (failure) return;
    failure = reason;
    try { process.kill(-child.pid, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch {} }
  };
  const timer = setTimeout(() => kill('Exceeded ' + cfg.timeoutMs + ' ms wall-clock deadline'), cfg.timeoutMs);
  const monitor = setInterval(async () => {
    if (monitoring || !child.pid || failure) return;
    monitoring = true;
    try {
      const value = await rssKiBTree(child.pid);
      peakRssMiB = Math.max(peakRssMiB, Math.ceil(value / 1024));
      if (value > cfg.memoryMiB * 1024) kill('Exceeded ' + cfg.memoryMiB + ' MiB RSS budget');
    } catch (error) { kill('Memory monitor failed: ' + String(error)); }
    finally { monitoring = false; }
  }, 200);
  child.stdout.on('data', chunk => {
    stdout += chunk.toString('utf8');
    if (stdout.length > 65536) kill('Exceeded stdout budget');
  });
  child.stderr.on('data', chunk => {
    stderr += chunk.toString('utf8');
    if (stderr.length > 16384) kill('Exceeded stderr budget');
  });
  const outcome = await new Promise(done => {
    child.on('error', error => { failure ||= 'Could not spawn case: ' + String(error); done({code: -1}); });
    child.on('close', (code, signal) => done({code, signal}));
  });
  clearTimeout(timer); clearInterval(monitor);
  const lines = stdout.trim().split('\n').filter(line => line.startsWith(ROW_PREFIX));
  let row;
  if (lines.length === 1) {
    try { row = JSON.parse(lines[0].slice(ROW_PREFIX.length)); }
    catch { failure ||= 'Malformed child receipt'; }
  } else failure ||= 'Case returned ' + lines.length + ' receipt rows';
  row ||= {label: job.label, source: job.source.name, entry: job.entry, mode: job.mode, ok: false};
  row.peakRssMiB = peakRssMiB;
  if (failure || outcome.code !== 0 || !row.ok) {
    row.ok = false;
    row.error = [row.error, failure, outcome.code !== 0 ? 'Exit code ' + outcome.code + ' / signal ' + outcome.signal : null,
      stderr.trim() ? stderr.slice(-1024) : null].filter(Boolean).join(' | ');
  }
  return row;
}

async function main() {
  const cfg = options(process.argv.slice(2));
  const receiptPath = resolve(cfg.receipt);
  const receipt = {schema: 1, suite: 'rapier-jxl/libjxl-parity', createdAt: new Date().toISOString(),
    host: {node: process.version, platform: process.platform, arch: process.arch},
    requirements: {djxlVersion: LIBJXL_VERSION, strictLossless: true, lossyDecoders: 'alpha exact, RGB within ' + LOSSY_RGB_LEVELS + ' code value',
      jpegDecoders: 'alpha exact, RGB within ' + LOSSY_RGB_LEVELS + ' code value', jpegReconstruction: true,
      animationFrames: true, noSkippedCases: true}, limits: cfg, ok: false, cases: []};
  try {
    assert(process.platform === 'linux', 'RSS supervision requires Linux /proc');
    assert(process.env.JXL_DJXL, 'Set JXL_DJXL to pinned djxl');
    const {djxlDecoder} = await import('../images/jxl/public/test/djxl-decoder.mjs');
    const preflight = await djxlDecoder({executable: process.env.JXL_DJXL, timeout: 5000});
    assert(preflight?.version === LIBJXL_VERSION, 'the pinned djxl is required');
    receipt.djxl = preflight.description;
    await preflight.close();
    const corpus = await collect(cfg.corpus, cfg);
    receipt.corpus = {path: corpus.root, manifest: corpus.manifest, pixelFiles: corpus.pixels.length, jpegFiles: corpus.jpeg.length};
    const tasks = matrix(corpus);
    receipt.expectedCases = tasks.length;
    for (const job of tasks) {
      const row = await supervised(job, cfg);
      receipt.cases.push(row);
      process.stderr.write((row.ok ? 'PASS ' : 'FAIL ') + row.label + '\n');
    }
    receipt.ok = receipt.cases.length === tasks.length && receipt.cases.every(row => row.ok);
  } catch (error) {
    receipt.error = String(error?.stack || error).slice(0, 3000);
  } finally {
    receipt.completedAt = new Date().toISOString();
    receipt.failedCases = receipt.cases.filter(row => !row.ok).length;
    receipt.passedCases = receipt.cases.filter(row => row.ok).length;
    try {
      await mkdir(dirname(receiptPath), {recursive: true});
      const pending = receiptPath + '.tmp-' + process.pid;
      await writeFile(pending, JSON.stringify(receipt, null, 2) + '\n', {flag: 'wx'});
      await rename(pending, receiptPath);
      process.stderr.write('Receipt: ' + receiptPath + ' (' + (receipt.ok ? 'PASS' : 'FAIL') + ')\n');
    } catch (error) {
      receipt.ok = false;
      process.stderr.write('Cannot write parity receipt: ' + String(error) + '\n');
    }
  }
  if (!receipt.ok) process.exitCode = 1;
}

const invoked = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (invoked && process.argv[2] === '--case') {
  (async () => {
    let row;
    try {
      const parsed = JSON.parse(Buffer.from(process.argv[3] ?? '', 'base64url').toString('utf8'));
      row = await runChild(parsed.job, parsed.cfg);
    } catch (error) { row = {ok: false, error: String(error?.stack || error).slice(0, 3000)}; }
    process.stdout.write(ROW_PREFIX + JSON.stringify(row) + '\n');
    process.exitCode = row.ok ? 0 : 1;
  })();
} else if (invoked) {
  main().catch(error => { process.stderr.write(String(error?.stack || error) + '\n'); process.exitCode = 1; });
}

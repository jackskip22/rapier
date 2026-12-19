// SPDX-License-Identifier: AGPL-3.0-only
import {deflateRawSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {sourceForCopies, restoreModuleSource, readAndroidWorkerSources, ANDROID_WORKER_MARKER} from './android-worker-source.mjs';
import acorn from '../agent/vendor/acorn.mjs';

const stillOf = names => [...names].includes('rapier.mjs') ? 'rapier' : 'index';
const baseFilesOf = names => { const still = stillOf(names); return new Map([['max.mjs', still + '.mjs'], ['max.browser.mjs', still + '.browser.mjs']]); };

const WIDTH = 16;
const PRIME = 16777619;

function windowHash(text, at) {
  let hash = 0;
  for (let i = at; i < at + WIDTH; i++) hash = (Math.imul(hash, PRIME) + text.charCodeAt(i)) | 0;
  return hash;
}

function indexSource(base) {
  const count = Math.max(0, base.length - WIDTH + 1);
  let slots = 1, power = 1;
  while (slots < count) slots *= 2;
  for (let i = 1; i < WIDTH; i++) power = Math.imul(power, PRIME);
  const head = new Int32Array(slots).fill(-1), next = new Int32Array(count);
  const bucket = hash => (hash ^ (hash >>> 16)) & (slots - 1);
  let hash = count ? windowHash(base, 0) : 0;
  for (let pos = 0; pos < count; pos++) {
    const key = bucket(hash);
    next[pos] = head[key];
    head[key] = pos;
    if (pos + 1 < count) {
      const tail = hash - Math.imul(base.charCodeAt(pos), power);
      hash = (Math.imul(tail, PRIME) + base.charCodeAt(pos + WIDTH)) | 0;
    }
  }
  return {head, next, bucket};
}

function makePatch(base, target) {
  const {head, next, bucket} = indexSource(base);
  const operations = [], added = [];
  const put = number => {
    while (number >= 128) {
      operations.push(128 + number % 128);
      number = Math.floor(number / 128);
    }
    operations.push(number);
  };
  let at = 0, literal = 0, previous = 0;
  while (at + WIDTH <= target.length) {
    let start = 0, length = 0;
    const needle = target.slice(at, at + WIDTH);
    const key = bucket(windowHash(target, at));
    for (let pos = head[key], probes = 0; pos >= 0 && probes < 32; pos = next[pos], probes++) {
      if (!base.startsWith(needle, pos)) continue;
      let run = WIDTH;
      while (pos + run < base.length && at + run < target.length &&
             base.charCodeAt(pos + run) === target.charCodeAt(at + run)) run++;
      if (run > length) { start = pos; length = run; }
    }
    if (!length) { at++; continue; }
    while (at > literal && start > 0 && target.charCodeAt(at - 1) === base.charCodeAt(start - 1)) {
      at--; start--; length++;
    }
    added.push(target.slice(literal, at));
    put(at - literal);
    const skip = start - previous;
    put(skip < 0 ? -2 * skip - 1 : 2 * skip);
    put(length);
    previous = start + length;
    at += length;
    literal = at;
  }
  added.push(target.slice(literal));
  return {base: base.length, length: target.length, added: added.join(''), copies: Buffer.from(operations).toString('base64')};
}

function functionNames(source) {
  const shapes = new Map();
  let braces = 0, fn = null;
  try {
    for (const token of acorn.tokenizer(source, {ecmaVersion: 'latest', sourceType: 'module'})) {
      const kind = token.type.label;
      if (!braces && !fn && kind === 'function') {
        fn = {start: token.start, end: token.start, parameters: 0, body: false, names: [], pieces: []};
      }
      if (fn) {
        if (kind === 'name') {
          fn.pieces.push(source.slice(fn.end, token.start), '\0');
          fn.names.push(source.slice(token.start, token.end));
          fn.end = token.end;
        }
        if (!fn.body) {
          if (kind === '(') fn.parameters++;
          if (kind === ')') fn.parameters--;
          if (kind === '{' && !braces && !fn.parameters) fn.body = true;
        }
      }
      if (kind === '{' || kind === '${') braces++;
      else if (kind === '}') braces--;
      if (kind !== '}' || braces !== 0 || !fn?.body) continue;
      if (token.end - fn.start >= 64) {
        fn.pieces.push(source.slice(fn.end, token.end));
        const key = createHash('sha256').update(fn.pieces.join('')).digest('hex');
        shapes.set(key, shapes.has(key) ? null : fn.names);
      }
      fn = null;
    }
  } catch (error) {
    if (error instanceof SyntaxError) return new Map();
    throw error;
  }
  return shapes;
}

function commonRenames(base, target) {
  const original = functionNames(base), votes = new Map();
  for (const [shape, names] of functionNames(target)) {
    const from = original.get(shape);
    if (!names || from?.length !== names.length) continue;
    for (let i = 0; i < names.length; i++) {
      let counts = votes.get(from[i]);
      if (!counts) votes.set(from[i], counts = new Map());
      counts.set(names[i], (counts.get(names[i]) || 0) + 1);
    }
  }
  const renames = [];
  for (const [name, counts] of votes) {
    let total = 0, top = 0, winner = name;
    for (const [to, count] of counts) {
      total += count;
      if (count > top) { top = count; winner = to; }
    }
    if (name !== winner && top >= 3 && top * 2 > total) renames.push([name, winner]);
  }
  return renames;
}

function smallestPatch(base, target) {
  const plain = makePatch(base, target);
  if (plain.added.length < 4096) return plain;
  const renames = commonRenames(base, target);
  if (!renames.length) return plain;
  const other = makePatch(sourceForCopies(base, renames), target);
  other.renames = renames;
  other.original = base.length;
  const size = patch => deflateRawSync(JSON.stringify(patch)).length;
  return size(other) < size(plain) ? other : plain;
}

export {smallestPatch as makeAndroidVendorPatch};

export function shareAndroidJpegSources(files) {
  const shared = new Map();
  let saved = 0;
  const still = stillOf(files.keys());
  for (const [name, baseName] of [['jpeg.mjs', still + '.mjs'], ['jpeg.browser.mjs', still + '.browser.mjs']]) {
    const base = files.get(baseName), target = files.get(name);
    if (!base || !target || target.startsWith(ANDROID_WORKER_MARKER)) continue;
    const patch = smallestPatch(base, target);
    if (restoreModuleSource(base, patch) !== target) throw new Error('Android JPEG source did not round-trip: ' + name);
    const sha256 = createHash('sha256').update(target).digest('hex');
    const record = ANDROID_WORKER_MARKER + JSON.stringify({sha256, patch});
    const gain = deflateRawSync(target).length - deflateRawSync(record).length;
    if (gain > 0) { shared.set(name, record); saved += gain; }
  }
  const reader = '\n;(() => {\n' + sourceForCopies.toString() + '\n' + restoreModuleSource.toString() + '\n' +
    readAndroidWorkerSources.toString() + '\nglobalThis.RapierAndroidWorkerSources = spans => ' +
    'readAndroidWorkerSources(spans,' + JSON.stringify(ANDROID_WORKER_MARKER) +
    ', text => globalThis.RapierLedger.sha256(text));\n})();\n';
  return saved > deflateRawSync(reader).length ? {shared, reader} : null;
}

export function shareAndroidMaxSource(source, baseFiles) {
  const tree = acorn.parse(source, {ecmaVersion: 'latest'}), pending = [tree], edits = [], BASE_FILES = baseFilesOf(baseFiles.keys());
  while (pending.length) {
    const node = pending.pop();
    if (node.type === 'Property' && BASE_FILES.has(node.key.value) && typeof node.value.value === 'string') {
      const baseName = BASE_FILES.get(node.key.value), base = baseFiles.get(baseName), target = node.value.value;
      if (base) {
        const patch = smallestPatch(base, target);
        if (restoreModuleSource(base, patch) !== target) throw new Error('Android Max source did not round-trip');
        const pin = createHash('sha256').update(target).digest('hex');
        edits.push({start: node.value.start, end: node.value.end,
          body: 'read=>read(' + JSON.stringify(baseName) + ').then(base=>{const file=restoreAndroidModule(base,' +
            JSON.stringify(patch) + ');if(RapierLedger.sha256(file)!==' + JSON.stringify(pin) +
            ')throw new Error("The bundled Max encoder differs");return file;})'});
      }
      continue;
    }
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) pending.push(...value.filter(child => child?.type));
      else if (value?.type) pending.push(value);
    }
  }
  if (!edits.length) return source;
  let shared = source;
  for (const edit of edits.sort((a, b) => b.start - a.start)) shared = shared.slice(0, edit.start) + edit.body + shared.slice(edit.end);
  shared = '(function(sourceForCopies){\nconst restoreAndroidModule=' + restoreModuleSource.toString() +
    ';\n' + shared + '\n})(' + sourceForCopies.toString() + ');';
  return deflateRawSync(shared).length < deflateRawSync(source).length ? shared : source;
}

async function readGlitchWorker(patch, sha256) {
  await _rapierWhenRuntime('rapier-jxl-worker');
  const spans = await _rapierInflateVendor('rapier-jxl-worker');
  const base = (spans.find(span => span.name === 'rapier.mjs') || spans.find(span => span.name === 'index.mjs'))?.source;
  const file = restoreModuleSource(base, patch);
  if (globalThis.RapierLedger.sha256(file) !== sha256) throw new Error('The bundled Glitch engine differs');
  return file;
}

export function shareAndroidGlitchSource(source, baseFiles) {
  const base = baseFiles.get('rapier.mjs') ?? baseFiles.get('index.mjs');
  if (!base) return source;
  const pinSha = "2e3bad9aabc5762bdb39f14145f0e741655d60eba3e7c789334a0b80f9926ec8";
  let engine;
  for (const token of acorn.tokenizer(source, {ecmaVersion: 'latest'})) {
    if (token.type.label !== 'string' || token.value.length < 100000 || createHash('sha256').update(token.value).digest('hex') !== pinSha) continue;
    if (engine) return source;
    engine = token;
  }
  if (!engine) return source;
  const patch = smallestPatch(base, engine.value);
  if (restoreModuleSource(base, patch) !== engine.value) throw new Error('Android Glitch source did not round-trip');
  const pin = createHash('sha256').update(engine.value).digest('hex');
  const reader = '({readGlitchSource(){\n' + sourceForCopies.toString() + '\n' + restoreModuleSource.toString() +
    '\nreturn (' + readGlitchWorker.toString() + ')(' + JSON.stringify(patch) + ',' + JSON.stringify(pin) + ');\n}})';
  const shared = source.slice(0, engine.start) + reader + source.slice(engine.end);
  return deflateRawSync(shared).length < deflateRawSync(source).length ? shared : source;
}

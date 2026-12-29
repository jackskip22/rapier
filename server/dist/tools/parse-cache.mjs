// SPDX-License-Identifier: AGPL-3.0-only
import {isMainThread} from 'node:worker_threads';
import acorn from '../agent/vendor/acorn.mjs';

const MAX_OBJECTS = isMainThread ? 2_500_000 : 100_000;
const BASE_OPTIONS = {ecmaVersion: 'latest', locations: false, allowHashBang: true};
const RELAXED_OPTIONS = {
  ...BASE_OPTIONS,
  allowReturnOutsideFunction: true,
  allowAwaitOutsideFunction: true,
  allowSuperOutsideMethod: true,
  allowImportExportEverywhere: true,
};

const entries = new Map();
let totalObjects = 0;
let hits = 0, misses = 0;

function freezeTree(root) {
  let count = 0;
  const stack = [root];
  while (stack.length) {
    const node = stack.pop();
    if (!node || typeof node !== 'object' || Object.isFrozen(node)) continue;
    Object.freeze(node);
    count++;
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) {
        const item = node[i];
        if (item && typeof item === 'object') stack.push(item);
      }
    } else {
      for (const key in node) {
        const value = node[key];
        if (value && typeof value === 'object') stack.push(value);
      }
    }
  }
  return count;
}

function touch(source, record) {
  entries.delete(source);
  entries.set(source, record);
}

function evictIfNeeded() {
  while (totalObjects > MAX_OBJECTS && entries.size > 1) {
    const oldest = entries.keys().next().value;
    const record = entries.get(oldest);
    entries.delete(oldest);
    totalObjects -= record.objects;
  }
}

function parseRaw(source, sourceType, relaxed) {
  const comments = [];
  const options = relaxed
    ? {...RELAXED_OPTIONS, sourceType, onComment: comments}
    : {...BASE_OPTIONS, sourceType, onComment: comments};
  const tree = acorn.parse(source, options);
  return {tree, comments};
}

function store(source, key, parsed) {
  const objects = freezeTree(parsed.tree) + freezeTree(parsed.comments);
  const frozen = Object.freeze({tree: parsed.tree, comments: parsed.comments});
  let record = entries.get(source);
  if (!record) {
    record = {objects: 0};
    entries.set(source, record);
  } else {
    touch(source, record);
  }
  record[key] = frozen;
  record.objects += objects;
  totalObjects += objects;
  evictIfNeeded();
  return frozen;
}

export function parseWithComments(source, options = {}) {
  const sourceType = typeof options === 'string' ? options : (options.sourceType || 'script');
  const relaxed = typeof options === 'object' && options.relaxed === true;
  const cache = typeof options === 'object' ? options.cache !== false : true;
  if (!cache) {
    misses++;
    if (!relaxed) return parseRaw(source, sourceType, false);
    try { return parseRaw(source, sourceType, false); }
    catch { return parseRaw(source, sourceType, true); }
  }
  const record = entries.get(source);
  if (record) {
    if (record[sourceType]) { hits++; touch(source, record); return record[sourceType]; }
    if (relaxed && record[sourceType + ':relaxed']) { hits++; touch(source, record); return record[sourceType + ':relaxed']; }
  }
  misses++;
  if (!relaxed) return store(source, sourceType, parseRaw(source, sourceType, false));
  try { return store(source, sourceType, parseRaw(source, sourceType, false)); }
  catch { return store(source, sourceType + ':relaxed', parseRaw(source, sourceType, true)); }
}

export function parseTree(source, options = {}) {
  return parseWithComments(source, options).tree;
}

export function parseAuto(source, preferred = 'module', options = {}) {
  const other = preferred === 'module' ? 'script' : 'module';
  const relaxed = options.relaxed === true;
  const cache = options.cache !== false;
  if (cache) {
    const record = entries.get(source);
    if (record) {
      for (const key of relaxed ? [preferred, other, preferred + ':relaxed', other + ':relaxed'] : [preferred, other]) {
        if (record[key]) { hits++; touch(source, record); return record[key]; }
      }
    }
  }
  try { return parseWithComments(source, {sourceType: preferred, relaxed: false, cache}); }
  catch (firstError) {
    try { return parseWithComments(source, {sourceType: other, relaxed: false, cache}); }
    catch (secondError) {
      if (!relaxed) throw firstError;
      try { return parseWithComments(source, {sourceType: preferred, relaxed: true, cache}); }
      catch { return parseWithComments(source, {sourceType: other, relaxed: true, cache}); }
    }
  }
}

const lineCache = new Map();
function lineStartsOf(source) {
  let starts = lineCache.get(source);
  if (starts) return starts;
  const list = [0];
  for (const m of source.matchAll(/\r\n|[\n\r\u2028\u2029]/g)) list.push(m.index + m[0].length);
  starts = Int32Array.from(list);
  if (lineCache.size >= 4) lineCache.delete(lineCache.keys().next().value);
  lineCache.set(source, starts);
  return starts;
}

export function locationAt(source, offset) {
  const starts = lineStartsOf(source);
  let lo = 0, hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1;
    if (starts[mid] <= offset) lo = mid; else hi = mid - 1;
  }
  return {line: lo + 1, column: offset - starts[lo]};
}

export function parseCacheStats() {
  return {entries: entries.size, totalObjects, hits, misses};
}

export function clearParseCache() {
  entries.clear();
  lineCache.clear();
  totalObjects = 0;
  hits = 0;
  misses = 0;
}

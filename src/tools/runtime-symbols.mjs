// SPDX-License-Identifier: AGPL-3.0-only
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {cachedStep, keepStep, sha256, stepKey} from './build-cache.mjs';
const hash = value => createHash('sha256').update(value).digest('hex');

function hookedPrint(ast, format) {
  const changes = [], hooks = [], seen = new WeakSet();
  ast.walk({_visit(node, descend) {
    if (typeof node._do_print === 'function' && typeof node.name === 'string' && !seen.has(node)) {
      seen.add(node);
      const print = node._do_print, original = node.definition()?.name || node.name;
      hooks.push([node, print]);
      node._do_print = function (output) {
        const def = this.definition(), name = def?.mangled_name || def?.name || this.name;
        print.call(this, output);
        if (name !== original) changes.push([output.pos() - name.length, name, original]);
      };
    }
    if (descend) descend.call(node);
  }});
  const emitted = ast.print_to_string(format);
  for (const [node, print] of hooks) node._do_print = print;
  return {emitted, changes};
}

function buildMapFromChanges(code, changes) {
  const names = [], ids = new Map(), offsets = [];
  let at = 0;
  for (const [start, printed, original] of changes.sort((a, b) => a[0] - b[0])) {
    assert.equal(code.slice(start, start + printed.length), printed, 'symbol position is not its emitted token');
    if (!ids.has(original)) { ids.set(original, names.length); names.push(original); }
    offsets.push(start - at, printed.length, ids.get(original)); at = start;
  }
  return {sha256: hash(code), names, offsets};
}

function clearMangled(ast) {
  ast.walk({_visit(node, descend) {
    const def = typeof node.definition === 'function' ? node.definition() : null;
    if (def) def.mangled_name = null;
    if (descend) descend.call(node);
  }});
}

export function symbolMap(ast, code, format) {
  const {emitted, changes} = hookedPrint(ast, format);
  assert.equal(emitted, code, 'symbol positions must describe the exact emitted bytes');
  const map = buildMapFromChanges(code, changes);
  clearMangled(ast);
  assert(restoreSymbols(code, map) === ast.print_to_string(format), 'symbol restoration must preserve the exact compiled program');
  return map;
}

export function symbolMapFromAst(ast, format) {
  const {emitted: code, changes} = hookedPrint(ast, format);
  const map = buildMapFromChanges(code, changes);
  clearMangled(ast);
  assert(restoreSymbols(code, map) === ast.print_to_string(format), 'symbol restoration must preserve the exact compiled program');
  return {code, map};
}

function sliceMangledSig(wrapper) {
  const parts = [], seen = new WeakSet();
  wrapper.walk({_visit(node, descend) {
    if (typeof node._do_print === 'function' && typeof node.name === 'string' && !seen.has(node)) {
      seen.add(node);
      const def = node.definition();
      parts.push(def?.mangled_name || '');
    }
    if (descend) descend.call(node);
  }});
  return sha256(parts.join('\u0000'));
}

export async function symbolMapSlices(ast, slices, format, {tool, runtime, commentsRule}) {
  const wrappers = slices.map(s => {
    const body = ast.body.slice(s.startIdx, s.endIdx);
    const wrapper = Object.create(ast.CTOR.prototype);
    wrapper.body = s.trailMark ? [...body, s.trailMark] : body;
    return {s, wrapper, mangledSig: sliceMangledSig(wrapper)};
  });
  const printed = await Promise.all(wrappers.map(async ({s, wrapper, mangledSig}) => {
    const key = stepKey('slice-print-v2', {tool, runtime, sliceKey: s.sliceKey, trail: s.trailId, comments: commentsRule, mangled: mangledSig});
    const hit = await cachedStep(key, v => v && typeof v.emitted === 'string' && Array.isArray(v.changes));
    if (hit) return hit;
    const {emitted, changes} = hookedPrint(wrapper, format);
    const sorted = changes.sort((a, b) => a[0] - b[0]);
    for (const [start, tok] of sorted) assert.equal(emitted.slice(start, start + tok.length), tok, 'symbol position is not its emitted token');
    const entry = {emitted, changes: sorted};
    await keepStep(key, entry);
    return entry;
  }));
  const unmangledHits = await Promise.all(wrappers.map(async ({s}) => {
    const key = stepKey('slice-unmangled-v2', {tool, runtime, sliceKey: s.sliceKey, trail: s.trailId, comments: commentsRule});
    return {key, value: await cachedStep(key, v => typeof v === 'string')};
  }));
  const needsClear = unmangledHits.some(row => row.value === null);
  if (needsClear) clearMangled(ast);
  const unmangledParts = [];
  for (let i = 0; i < wrappers.length; i++) {
    if (unmangledHits[i].value !== null) {
      unmangledParts.push(unmangledHits[i].value);
    } else {
      const text = wrappers[i].wrapper.print_to_string(format);
      await keepStep(unmangledHits[i].key, text);
      unmangledParts.push(text);
    }
  }
  const code = printed.map(row => row.emitted).join('');
  const names = [], ids = new Map(), offsets = [];
  let base = 0, at = 0;
  for (const row of printed) {
    for (const [relStart, tok, original] of row.changes) {
      const start = base + relStart;
      if (!ids.has(original)) { ids.set(original, names.length); names.push(original); }
      offsets.push(start - at, tok.length, ids.get(original)); at = start;
    }
    base += row.emitted.length;
  }
  const map = {sha256: hash(code), names, offsets};
  assert(restoreSymbols(code, map) === unmangledParts.join(''), 'symbol restoration must preserve the exact compiled program');
  return {code, map};
}

export function restoreSymbols(code, map) {
  assert.equal(hash(code), map.sha256, 'symbol metadata belongs to different compiled bytes');
  assert.equal(map.offsets.length % 3, 0, 'invalid symbol metadata');
  const parts = [];
  let start = 0, end = 0;
  for (let i = 0; i < map.offsets.length; i += 3) {
    start += map.offsets[i];
    const length = map.offsets[i + 1], name = map.names[map.offsets[i + 2]];
    assert(Number.isInteger(start) && Number.isInteger(length) && length > 0 && start >= end && start + length <= code.length && typeof name === 'string', 'invalid symbol metadata');
    parts.push(code.slice(end, start), name); end = start + length;
  }
  return parts.join('') + code.slice(end);
}

export function sliceSymbols(code, map, from, text, lead) {
  const offsets = [];
  for (let i = 0, start = 0, last = 0; i < map.offsets.length; i += 3) {
    start += map.offsets[i];
    const at = start - from + lead;
    if (start < from) continue;
    if (at + map.offsets[i + 1] > text.length) break;
    offsets.push(at - last, map.offsets[i + 1], map.offsets[i + 2]);
    last = at;
  }
  return {sha256: hash(text), names: map.names, offsets};
}

export function joinSymbols(pieces) {
  const offsets = [], names = pieces.find(([, map]) => map).at(1).names;
  let from = 0, last = 0;
  for (const [text, map] of pieces) {
    if (map) assert(map.names === names && map.sha256 === hash(text), 'a joined text needs its own map');
    for (let i = 0, start = 0; i < (map?.offsets.length || 0); i += 3) {
      start += map.offsets[i];
      offsets.push(from + start - last, map.offsets[i + 1], map.offsets[i + 2]); last = from + start;
    }
    from += text.length;
  }
  return {sha256: hash(pieces.map(([text]) => text).join('')), names, offsets};
}

export function filledSymbols(map, before, after) {
  if (before === after) return map;
  assert.equal(hash(before), map.sha256, 'symbol metadata belongs to different compiled bytes');
  let head = 0, tail = 0;
  while (before[head] === after[head] && head < before.length) head++;
  while (tail < Math.min(before.length, after.length) - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++;
  const offsets = [], moved = after.length - before.length;
  for (let i = 0, start = 0, last = 0; i < map.offsets.length; i += 3) {
    start += map.offsets[i];
    const length = map.offsets[i + 1], behind = start >= before.length - tail;
    if (!behind && start + length > head) continue;
    const at = behind ? start + moved : start;
    offsets.push(at - last, length, map.offsets[i + 2]); last = at;
  }
  return {sha256: hash(after), names: map.names, offsets};
}

export function prefixSymbols(code, map, slice) {
  assert.equal(hash(code), map.sha256, 'symbol metadata belongs to different compiled bytes');
  assert(code.startsWith(slice.replace(/;$/, '')), 'a slice map needs a leading slice');
  const offsets = [];
  for (let i = 0, start = 0; i < map.offsets.length; i += 3) {
    start += map.offsets[i];
    if (start + map.offsets[i + 1] > slice.length) break;
    offsets.push(map.offsets[i], map.offsets[i + 1], map.offsets[i + 2]);
  }
  return {sha256: hash(slice), names: map.names, offsets};
}

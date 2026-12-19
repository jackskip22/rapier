// SPDX-License-Identifier: MIT
import {readFileSync, writeFileSync, existsSync} from 'node:fs';
import {join, dirname, relative, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import acorn from '../agent/vendor/acorn.mjs';
import {parseModuleAst} from './jxl-parse-cache.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const SHORT_NAMES = join(HERE, 'jxl-short-names.json');
const LEADING = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ$_', DIGITS = '0123456789';
const MARK = 'ǂ';
const RETIRED_PREFIX = '\0retired:';

export function readShortNames(path = SHORT_NAMES) {
  if (!existsSync(path)) return {version: 1, files: {}};
  const names = JSON.parse(readFileSync(path, 'utf8'));
  if (names.version !== 1 || typeof names.files !== 'object') throw new Error(path + ': not a version 1 short-name file');
  return names;
}
export function writeShortNames(names, path = SHORT_NAMES) {
  const sorted = o => Object.fromEntries(Object.keys(o).sort().map(k => [k, o[k]]));
  const lines = Object.keys(names.files).sort().map(file => {
    const {alphabet, vars, props} = names.files[file];
    return `${JSON.stringify(file)}: ${JSON.stringify({alphabet, vars: sorted(vars), props: sorted(props)})}`;
  });
  writeFileSync(path, `{"version": 1, "files": {\n${lines.join(',\n')}\n}}\n`);
}

export function alphabet(fixed = null) {
  if (fixed != null && (fixed.length !== 64 || [...fixed].sort().join('') !== [...LEADING + DIGITS].sort().join('')
    || [...fixed.slice(0, 54)].sort().join('') !== [...LEADING].sort().join(''))) throw new Error('not an alphabet: ' + fixed);
  let chars = fixed ?? LEADING + DIGITS, frequency;
  const get = num => {
    let ret = '', base = 54;
    num++;
    do { num--; ret += chars[num % base]; num = Math.floor(num / base); base = 64; } while (num > 0);
    return ret;
  };
  if (fixed != null) return {get, order: () => chars};
  const reset = () => { frequency = new Map([...LEADING + DIGITS].map(ch => [ch, 0])); };
  const consider = (str, delta) => { for (let i = str.length; --i >= 0;) frequency.set(str[i], frequency.get(str[i]) + delta); };
  const rank = new Map([...LEADING + DIGITS].map((ch, i) => [ch, i]));
  const sort = () => { const by = (a, b) => (frequency.get(b) - frequency.get(a)) || (rank.get(a) - rank.get(b)); chars = [...LEADING].sort(by).join('') + [...DIGITS].sort(by).join(''); };
  reset();
  return {get, consider, reset, sort, order: () => chars};
}

export function moduleAlphabet(sources, written = new Set()) {
  const freq = new Map([...LEADING + DIGITS].map(ch => [ch, 0]));
  const add = text => {
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (freq.has(ch)) freq.set(ch, freq.get(ch) + 1);
    }
  };
  for (const key of [...sources.values()].sort()) {
    const nul = key.indexOf('\0');
    add(nul >= 0 ? key.slice(nul + 1) : key);
  }
  for (const prop of [...written].sort()) add(prop);
  const by = (a, b) => freq.get(b) - freq.get(a);
  return alphabet([...LEADING].sort(by).join('') + [...DIGITS].sort(by).join(''));
}

const words = new Set(['await', 'arguments', 'eval', 'enum', 'implements', 'interface', 'package', 'private', 'protected', 'public', 'static', 'let', 'yield']);
const usable = name => /^[A-Za-z_$][\w$]*$/.test(name) && !words.has(name) && (() => { try { new Function(`"use strict"; var ${name};`); return true; } catch { return false; } })();
const usableProp = name => /^[A-Za-z_$][\w$]*$/.test(name);

export async function keptNames(terser, code, module) {
  const marked = await terser.minify(code, {module, ecma: 2020, compress: false, mangle: {nth_identifier: {get: n => MARK + n.toString(36)}}, format: {comments: false}});
  const out = new Set();
  const skip = new Set(['loc', 'start', 'end', 'range']);
  const walk = (node, parent, key) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const item of node) walk(item, parent, key); return; }
    if (node.type === 'Identifier') {
      const property = (parent?.type === 'MemberExpression' && key === 'property' && !parent.computed)
        || ((parent?.type === 'Property' || parent?.type === 'MethodDefinition' || parent?.type === 'PropertyDefinition') && key === 'key' && !parent.computed && !parent.shorthand)
        || ((parent?.type === 'LabeledStatement' || parent?.type === 'BreakStatement' || parent?.type === 'ContinueStatement') && key === 'label')
        || (parent?.type === 'MetaProperty')
        || (parent?.type === 'ExportSpecifier' && key === 'exported' && parent.exported !== parent.local)
        || (parent?.type === 'ImportSpecifier' && key === 'imported' && parent.imported !== parent.local)
        || (parent?.type === 'ExportAllDeclaration' && key === 'exported');
      if (!property && !node.name.startsWith(MARK)) out.add(node.name);
      return;
    }
    for (const k of Object.keys(node)) if (!skip.has(k)) { const v = node[k]; if (v && typeof v === 'object') walk(v, node, k); }
  };
  walk(acorn.parse(marked.code, {ecmaVersion: 'latest', sourceType: module ? 'module' : 'script'}), null, null);
  for (const name of Object.getOwnPropertyNames(globalThis)) if (name !== 'gc') out.add(name);
  for (const name of ['self', 'window', 'document', 'navigator', 'location', 'Deno', 'Bun', 'importScripts', 'postMessage', 'onmessage', 'close', 'caches', 'WorkerGlobalScope', 'GPUBufferUsage', 'GPUShaderStage', 'GPUMapMode', 'OffscreenCanvas', 'createImageBitmap', 'ImageData', 'Image', 'HTMLCanvasElement', 'HTMLImageElement', 'ImageDecoder', 'VideoFrame', 'Worker', 'Blob', 'File', 'FileReader', 'require', 'module', 'exports', '__dirname', '__filename']) out.add(name);
  return out;
}

export function propertyNames(code, module) {
  const out = new Set();
  const walk = node => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const item of node) walk(item); return; }
    if (node.type === 'MemberExpression' && node.property?.type === 'Identifier' && !node.computed) out.add(node.property.name);
    if (node.type === 'MemberExpression' && node.computed && node.property?.type === 'Literal' && typeof node.property.value === 'string') out.add(node.property.value);
    if ((node.type === 'Property' || node.type === 'MethodDefinition' || node.type === 'PropertyDefinition') && !node.computed && node.key)
      out.add(node.key.type === 'Identifier' ? node.key.name : String(node.key.value));
    for (const k of Object.keys(node)) if (k !== 'loc' && k !== 'start' && k !== 'end') { const v = node[k]; if (v && typeof v === 'object') walk(v); }
  };
  const stripped = code.replace(/^#![^\n]*\n/, '');
  walk(module ? parseModuleAst(stripped) : acorn.parse(stripped, {ecmaVersion: 'latest', sourceType: 'script'}));
  return out;
}

export async function builtinNames(terserRoot) {
  const {domprops} = await import(join(terserRoot, 'tools/domprops.js'));
  const out = new Set([...domprops, 'null', 'true', 'false', 'NaN', 'Infinity', '-Infinity', 'undefined']);
  for (const ctor of [Object, Array, Function, Number, String, Boolean, Error, Math, Date, RegExp, Symbol, ArrayBuffer, DataView,
    decodeURI, decodeURIComponent, encodeURI, encodeURIComponent, eval, EvalError, Float32Array, Float64Array, Int8Array, Int16Array,
    Int32Array, isFinite, isNaN, JSON, Map, parseFloat, parseInt, Promise, Proxy, RangeError, ReferenceError, Reflect, Set,
    SyntaxError, TypeError, Uint8Array, Uint8ClampedArray, Uint16Array, Uint32Array, URIError, WeakMap, WeakSet]) {
    for (const name of Object.getOwnPropertyNames(ctor)) out.add(name);
    if (ctor.prototype) for (const name of Object.getOwnPropertyNames(ctor.prototype)) out.add(name);
  }
  return out;
}

function splitSourceKey(key) {
  const at = key.indexOf('\0');
  if (at < 0) return ['', key];
  return [key.slice(0, at), key.slice(at + 1)];
}

function sameFamily(pathA, pathB) {
  const dirA = pathA.slice(0, pathA.lastIndexOf('/') + 1), dirB = pathB.slice(0, pathB.lastIndexOf('/') + 1);
  const stemA = pathA.slice(dirA.length).replace(/\.m?js$/, ''), stemB = pathB.slice(dirB.length).replace(/\.m?js$/, '');
  const rootA = stemA.split('-')[0], rootB = stemB.split('-')[0];
  return dirA === dirB && (stemA.startsWith(stemB) || stemB.startsWith(stemA) || rootA === rootB);
}

export function stripRetired(map) {
  if (!map) return map;
  for (const key of [...map.keys()]) if (key.startsWith('\0')) map.delete(key);
  return map;
}

export function cachesFor(entry, {seeds, sources, kept, reserved, builtins, written, nth = null, reserveRetired = false}) {
  const vars = new Map(), dropped = {vars: [], props: []}, used = new Set();
  const presentKeys = new Set(sources.values());
  const retiredByIdent = new Map();
  for (const [oldKey, oldShort] of Object.entries(entry?.vars ?? {})) {
    if (presentKeys.has(oldKey)) continue;
    const [oldPath, ident] = splitSourceKey(oldKey);
    if (!retiredByIdent.has(ident)) retiredByIdent.set(ident, []);
    retiredByIdent.get(ident).push([oldPath, oldShort]);
  }
  const uncachedVars = [];
  for (const [name, key] of sources) {
    const short = entry?.vars?.[key];
    if (short === undefined) { uncachedVars.push([name, key]); continue; }
    if (kept.has(name) || !usable(short) || kept.has(short) || used.has(short)) { dropped.vars.push(key.replace('\0', ' ')); continue; }
    vars.set(name, short); used.add(short);
  }
  const stillUncached = [];
  for (const [name, key] of uncachedVars) {
    const [newPath, ident] = splitSourceKey(key);
    const retired = retiredByIdent.get(ident);
    let inherited;
    if (retired?.length) {
      const family = retired.filter(([oldPath]) => sameFamily(oldPath, newPath));
      const shorts = [...new Set(family.map(([, s]) => s))].filter(s => usable(s) && !kept.has(s) && !used.has(s));
      if (shorts.length === 1) inherited = shorts[0];
    }
    if (inherited !== undefined) {
      if (kept.has(name)) { dropped.vars.push(key.replace('\0', ' ')); continue; }
      vars.set(name, inherited); used.add(inherited);
    } else if (!kept.has(name) && !(entry && key.startsWith('<runtime>\0'))) {
      stillUncached.push([name, key]);
    }
  }
  const retiredVarShorts = new Set(Object.values(entry?.vars ?? {}));
  if (nth && !entry && stillUncached.length) {
    stillUncached.sort((a, b) => (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
    let cursor = 0;
    for (const [name] of stillUncached) {
      let cand;
      do { cand = nth.get(cursor++); } while (!usable(cand) || kept.has(cand) || used.has(cand) || (reserveRetired && retiredVarShorts.has(cand)));
      vars.set(name, cand); used.add(cand);
    }
  }
  if (reserveRetired && entry?.vars) {
    for (const [oldKey, short] of Object.entries(entry.vars)) {
      if (!presentKeys.has(oldKey) && !used.has(short) && usable(short)) { vars.set(RETIRED_PREFIX + short, short); used.add(short); }
    }
  }
  const seedNames = new Set(seeds.map(([name]) => name)), seedShorts = new Set(seeds.map(([, short]) => short));
  const props = new Map();
  for (const [name, short] of Object.entries(entry?.props ?? {})) {
    if (seedNames.has(name) || !written.has(name)) continue;
    if (reserved.has(name) || !usableProp(short) || reserved.has(short) || builtins.has(short) || seedShorts.has(short) || [...props.values()].includes(short)) { dropped.props.push(name); continue; }
    props.set(name, short);
  }
  for (let changed = true; changed;) {
    changed = false;
    const shortened = new Set([...props.keys(), ...seedNames]);
    for (const [name, short] of props) if (written.has(short) && !shortened.has(short)) { props.delete(name); dropped.props.push(name); changed = true; }
  }
  const fullProps = new Map([...seeds, ...props]);
  if (reserveRetired && entry?.props) {
    const usedPropShorts = new Set(fullProps.values());
    for (const [name, short] of Object.entries(entry.props)) {
      if (!written.has(name) && !usedPropShorts.has(short) && usableProp(short)) { fullProps.set(RETIRED_PREFIX + short, short); usedPropShorts.add(short); }
    }
  }
  return {vars, props: fullProps, dropped};
}

export function entryOf(order, vars, props, seeds, sources) {
  const seedNames = new Set(seeds.map(([name]) => name));
  return {alphabet: order, vars: Object.fromEntries([...vars].filter(([name]) => !name.startsWith('\0') && sources.has(name)).map(([name, short]) => [sources.get(name), short])),
    props: Object.fromEntries([...props].filter(([name]) => !name.startsWith('\0') && !seedNames.has(name)))};
}

export const fromRepo = (repo, dist) => path => relative(repo, resolve(dist, path)).split(sep).join('/');

function canonicalHelperShape(node, topBound) {
  const locals = new Map();
  let nextId = 0;
  const norm = n => {
    if (!n || typeof n !== 'object') return String(n);
    if (Array.isArray(n)) return '[' + n.map(norm).join(',') + ']';
    if (n.type === 'Identifier') {
      if (locals.has(n.name)) return locals.get(n.name);
      if (topBound.has(n.name)) return '@top';
      return n.name;
    }
    if (n.type === 'Literal') return JSON.stringify(n.value);
    if (n.type === 'ArrowFunctionExpression' || n.type === 'FunctionExpression' || n.type === 'FunctionDeclaration') {
      for (const p of n.params) if (p.type === 'Identifier' && !locals.has(p.name)) locals.set(p.name, '$' + (nextId++));
    }
    if (n.type === 'VariableDeclarator' && n.id.type === 'Identifier' && !locals.has(n.id.name)) {
      locals.set(n.id.name, '$' + (nextId++));
    }
    const parts = [n.type];
    const rank = k => (k === 'id' || k === 'params' || k === 'left' ? 0 : 1);
    for (const k of Object.keys(n).sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0))) {
      if (k === 'type' || k === 'start' || k === 'end' || k === 'loc' || k === 'range') continue;
      const v = n[k];
      if (v && typeof v === 'object') parts.push(k + ':' + norm(v));
      else if (v !== undefined) parts.push(k + ':' + String(v));
    }
    return '{' + parts.join(';') + '}';
  };
  return norm(node);
}

export function topLevelSources(code, map, source = path => path, {helpers = false} = {}) {
  const lineStart = [0];
  for (let i = code.indexOf('\n'); i >= 0; i = code.indexOf('\n', i + 1)) lineStart.push(i + 1);
  const keys = map.sources.map(source), at = new Map(), srcAt = new Map(), B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let src = 0, name = 0;
  map.mappings.split(';').forEach((line, row) => {
    let col = 0;
    for (const segment of line ? line.split(',') : []) {
      const v = [];
      for (let i = 0, value = 0, shift = 0; i < segment.length; i++) {
        const d = B64.indexOf(segment[i]);
        value += (d & 31) << shift;
        if (d & 32) shift += 5; else { v.push(value & 1 ? -(value >>> 1) : value >>> 1); value = 0; shift = 0; }
      }
      col += v[0];
      if (v.length >= 4) {
        src += v[1];
        const pos = lineStart[row] + col;
        if (v.length >= 5) { name += v[4]; at.set(pos, keys[src] + '\0' + map.names[name]); }
        else srcAt.set(pos, keys[src]);
      }
    }
  });
  const ast = acorn.parse(code.replace(/^#![^\n]*\n/, m => ' '.repeat(m.length - 1) + '\n'), {ecmaVersion: 'latest', sourceType: 'module'});
  const topBound = new Set();
  const collectBound = node => {
    if (!node) return;
    if (node.type === 'Identifier') topBound.add(node.name);
    else if (node.type === 'ObjectPattern') for (const p of node.properties) collectBound(p.type === 'RestElement' ? p.argument : p.value);
    else if (node.type === 'ArrayPattern') for (const e of node.elements) collectBound(e);
    else if (node.type === 'AssignmentPattern') collectBound(node.left);
    else if (node.type === 'RestElement') collectBound(node.argument);
  };
  for (const node of ast.body) {
    const d = node.type === 'ExportNamedDeclaration' || node.type === 'ExportDefaultDeclaration' ? node.declaration : node;
    if (!d) continue;
    if (d.type === 'ImportDeclaration') for (const s of d.specifiers) collectBound(s.local);
    else if (d.type === 'FunctionDeclaration' || d.type === 'ClassDeclaration') collectBound(d.id);
    else if (d.type === 'VariableDeclaration') for (const decl of d.declarations) collectBound(decl.id);
  }
  const out = new Map(), seen = new Map();
  const record = (identName, key) => {
    seen.set(key, (seen.get(key) ?? 0) + 1);
    out.set(identName, key);
  };
  const bind = (node, helperNode = null) => {
    if (!node) return;
    if (node.type === 'Identifier') {
      const key = at.get(node.start) ?? (srcAt.has(node.start) ? srcAt.get(node.start) + '\0' + node.name : (helpers && helperNode ? '<runtime>\0' + canonicalHelperShape(helperNode, topBound) : null));
      if (key) record(node.name, key);
    }
    else if (node.type === 'ObjectPattern') for (const p of node.properties) bind(p.type === 'RestElement' ? p.argument : p.value);
    else if (node.type === 'ArrayPattern') for (const e of node.elements) bind(e);
    else if (node.type === 'AssignmentPattern') bind(node.left);
    else if (node.type === 'RestElement') bind(node.argument);
  };
  const declaration = node => {
    if (!node) return;
    if (node.type === 'FunctionDeclaration' || node.type === 'ClassDeclaration') bind(node.id, node);
    else if (node.type === 'VariableDeclaration') for (const d of node.declarations) bind(d.id, d.init ?? d);
  };
  for (const node of ast.body) {
    if (node.type === 'ImportDeclaration') for (const s of node.specifiers) bind(s.local);
    else if (node.type === 'ExportNamedDeclaration' || node.type === 'ExportDefaultDeclaration') declaration(node.declaration);
    else declaration(node);
  }
  for (const [identName, key] of out) if (seen.get(key) > 1) out.delete(identName);
  return out;
}

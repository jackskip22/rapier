import {readdirSync, readFileSync} from 'node:fs';
import {join, relative} from 'node:path';
// SPDX-License-Identifier: AGPL-3.0-only
import {parseModuleAst as parseFast} from './jxl-parse-cache.mjs';
const parse = parseFast;
const lineOf = (text, pos) => {
  let line = 1;
  for (let i = text.indexOf('\n'); i >= 0 && i < pos; i = text.indexOf('\n', i + 1)) line++;
  return line;
};
const FUNCTION = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);
const eachChild = (node, fn) => {
  for (const key in node) {
    if (key === 'type' || key === 'start' || key === 'end' || key === 'loc' || key === 'range') continue;
    const v = node[key];
    if (!v || typeof v !== 'object') continue;
    if (Array.isArray(v)) { for (let i = 0; i < v.length; i++) { const c = v[i]; if (c && typeof c.type === 'string') fn(c); } }
    else if (typeof v.type === 'string') fn(v);
  }
};
const children = node => { const out = []; eachChild(node, c => out.push(c)); return out; };
const isNothing = n => !!n && (n.type === 'Literal' && n.value === null && !n.regex || n.type === 'Identifier' && n.name === 'undefined' || n.type === 'UnaryExpression' && n.operator === 'void' && n.argument.type === 'Literal');
const isEmptyFunction = n => !!n && (n.type === 'FunctionExpression' || n.type === 'ArrowFunctionExpression') && !n.async && !n.generator && n.body.type === 'BlockStatement' && n.body.body.length === 0;
const isDead = n => isNothing(n) || isEmptyFunction(n);
const mentions = (node, name) => { let yes = false; (function walk(n) { if (yes) return; if (n.type === 'Identifier' && n.name === name) { yes = true; return; } eachChild(n, walk); })(node); return yes; };

export function declarationLayouts(text) {
  const nodes = parseFast(text).body, layouts = [text], functions = [], statements = [];
  for (let i = 0; i < nodes.length; i++) {
    if (i && text.slice(nodes[i - 1].end, nodes[i].start).trim()) return layouts;
    const node = nodes[i], part = {node, text: text.slice(node.start, node.end)};
    (node.type === 'FunctionDeclaration' ? functions : statements).push(part);
  }
  if (functions.length < 2) return layouts;
  let count = 0; while (nodes[count]?.directive) count++;
  const directives = statements.slice(0, count), prefix = text.slice(0, nodes[0].start), suffix = text.slice(nodes.at(-1).end);
  for (const order of [[...statements, ...functions], [...directives, ...functions, ...statements.slice(count)]]) {
    const packed = prefix + order.map(part => part.text).join('') + suffix;
    if (layouts.includes(packed)) continue;
    let body;
    try { body = parseFast(packed).body; } catch (error) { if (error instanceof SyntaxError) continue; throw error; }
    if (body.length === order.length && body.every((node, i) => node.type === order[i].node.type &&
      node.directive === order[i].node.directive && packed.slice(node.start, node.end) === order[i].text)) layouts.push(packed);
  }
  return layouts;
}

export function deadBindings(text, only = null, preParsed = null) {
  const ast = preParsed ?? parse(text), dead = new Map(), declared = new Map(), roots = [];
  const idsOf = p => p.type === 'Identifier' ? [p.name] : p.type === 'ObjectPattern' ? p.properties.flatMap(q => idsOf(q.value ?? q.argument)) : p.type === 'ArrayPattern' ? p.elements.filter(Boolean).flatMap(idsOf) : p.type === 'AssignmentPattern' ? idsOf(p.left) : p.type === 'RestElement' ? idsOf(p.argument) : [];
  for (const statement of ast.body) {
    const declaration = statement.type === 'ExportNamedDeclaration' || statement.type === 'ExportDefaultDeclaration' ? statement.declaration : statement;
    const exported = statement !== declaration;
    if (declaration?.type === 'FunctionDeclaration' || declaration?.type === 'ClassDeclaration') { declared.set(declaration.id.name, [declaration]); if (exported) roots.push(declaration.id.name); }
    else if (declaration?.type === 'VariableDeclaration') {
      for (const d of declaration.declarations) {
        for (const name of idsOf(d.id)) { declared.set(name, [d]); if (exported) roots.push(name); }
        if (d.id.type === 'Identifier' && isDead(d.init) && (!only || only.has(d.id.name)) && !dead.has(d.id.name)) dead.set(d.id.name, {line: lineOf(text, d.start), init: d.init});
      }
    } else roots.push(statement);
  }
  if (!dead.size) return [];
  const assigned = new Set(), calls = new Map(), refs = new Map(), statements = new Set(), unused = new Set();
  const discard = e => {
    statements.add(e);
    if (e.type === 'SequenceExpression') e.expressions.forEach(discard);
    else if (e.type === 'LogicalExpression') discard(e.right);
    else if (e.type === 'ConditionalExpression') { discard(e.consequent); discard(e.alternate); }
  };
  (function walk(n) {
    if (n.type === 'ExpressionStatement') discard(n.expression);
    else if (n.type === 'SequenceExpression') n.expressions.slice(0, -1).forEach(discard);
    eachChild(n, walk);
  })(ast);
  {
    const fnCounts = new Map(), nestedDecls = [];
    const stack = [];
    (function tally(n) {
      const isFn = FUNCTION.has(n.type);
      const inside = stack.length ? stack[stack.length - 1] : null;
      if (n.type === 'FunctionDeclaration' && inside) nestedDecls.push([n, inside]);
      if (isFn) { fnCounts.set(n, new Map()); stack.push(n); }
      if (n.type === 'Identifier' && stack.length) {
        const name = n.name;
        for (let i = 0; i < stack.length; i++) {
          const m = fnCounts.get(stack[i]);
          m.set(name, (m.get(name) ?? 0) + 1);
        }
      }
      eachChild(n, tally);
      if (isFn) stack.pop();
    })(ast);
    for (const [fn, inside] of nestedDecls) {
      const name = fn.id.name;
      const total = fnCounts.get(inside).get(name) ?? 0;
      const own = fnCounts.get(fn).get(name) ?? 0;
      if (total - own === 0) unused.add(fn);
    }
  }
  const scan = (owner, node) => {
    const mine = refs.get(owner) ?? refs.set(owner, new Set()).get(owner);
    (function walk(n, guards) {
      if (unused.has(n)) return;
      if (n.type === 'Identifier') mine.add(n.name);
      if (n.type === 'AssignmentExpression' && n.left.type === 'Identifier') assigned.add(n.left.name);
      if (n.type === 'UpdateExpression' && n.argument.type === 'Identifier') assigned.add(n.argument.name);
      const nothingLeft = n.callee?.type === 'Identifier' && dead.has(n.callee.name) && isEmptyFunction(dead.get(n.callee.name).init) && n.type === 'CallExpression' && statements.has(n);
      if ((n.type === 'CallExpression' || n.type === 'NewExpression') && n.callee.type === 'Identifier' && dead.has(n.callee.name) && !nothingLeft && !n.optional && !guards.some(test => mentions(test, n.callee.name))) {
        const list = calls.get(owner) ?? calls.set(owner, new Map()).get(owner);
        if (!list.has(n.callee.name)) list.set(n.callee.name, lineOf(text, n.start));
      }
      const tests = n.type === 'IfStatement' || n.type === 'ConditionalExpression' ? [n.test] : n.type === 'LogicalExpression' ? [n.left] : [];
      const nextGuards = tests.length ? [...guards, ...tests] : guards; eachChild(n, c => walk(c, nextGuards));
    })(node, []);
  };
  for (const [name, [node]] of declared) scan(name, node);
  roots.forEach((root, i) => { if (typeof root !== 'string') { const key = {root: i}; roots[i] = key; scan(key, root); } });
  const reached = new Set(), queue = [...roots];
  while (queue.length) {
    const owner = queue.pop();
    if (reached.has(owner)) continue;
    reached.add(owner);
    for (const name of refs.get(owner) ?? []) if (declared.has(name) && !reached.has(name)) queue.push(name);
  }
  const found = new Map();
  for (const owner of reached) for (const [name, line] of calls.get(owner) ?? []) if (!assigned.has(name) && !found.has(name)) found.set(name, {name, line, defined: dead.get(name).line, from: typeof owner === 'string' ? owner : 'a statement that runs at load'});
  return [...found.values()];
}

let lastCodedText = null, lastCodedMap = null;
export function codedMessages(text) {
  if (text === lastCodedText) return lastCodedMap;
  const found = new Map();
  (function walk(n) {
    if (n.type === 'CallExpression' || n.type === 'NewExpression') {
      const args = n.arguments, at = args.findIndex(a => a.type === 'Literal' && typeof a.value === 'string' && /^JXL_[A-Z_]+$/.test(a.value));
      if (at >= 0) for (const a of args.slice(at + 1)) if (a.type === 'Literal' && typeof a.value === 'string') found.set(a.value, lineOf(text, a.start));
        else if (a.type === 'BinaryExpression') { let left = a; while (left.type === 'BinaryExpression') left = left.left; if (left.type === 'Literal' && typeof left.value === 'string') found.set(left.value, lineOf(text, left.start)); }
    }
    eachChild(n, walk);
  })(parse(text));
  lastCodedText = text; lastCodedMap = found;
  return found;
}
export function lostThrows(before, after) {
  const messages = codedMessages(before);
  if (!messages.size) return [];
  const kept = new Set();
  (function walk(n) { if (n.type === 'Literal' && typeof n.value === 'string') kept.add(n.value); else if (n.type === 'TemplateElement') kept.add(n.value.cooked); eachChild(n, walk); })(parseFast(after));
  return [...codedMessages(before)].filter(([message]) => ![...kept].some(s => s === message || s.startsWith(message))).map(([message, line]) => ({message, line}));
}

function deadNamesAst(ast) {
  const names = new Set();
  for (const statement of ast.body) {
    const declaration = statement.type === 'ExportNamedDeclaration' ? statement.declaration : statement;
    if (declaration?.type === 'VariableDeclaration') for (const d of declaration.declarations) if (d.id.type === 'Identifier' && isDead(d.init)) names.add(d.id.name);
  }
  return names;
}
export function deadNames(text) { return deadNamesAst(parse(text)); }
export function foldedButCalled(folded, unfolded) {
  if (folded === unfolded) return [];
  const foldedAst = parse(folded);
  const fNames = deadNamesAst(foldedAst);
  if (!fNames.size) return [];
  const before = deadNamesAst(parseFast(unfolded)), cut = new Set([...fNames].filter(name => !before.has(name)));
  return cut.size ? deadBindings(folded, cut, foldedAst) : [];
}

const HELPER_ONLY = new Set(['merge', 'post', 'execute']);
const BUILT_IN_NAMES = /* @__PURE__ */ (() => {
  const names = new Set();
  for (const key of Object.getOwnPropertyNames(globalThis)) {
    const value = globalThis[key];
    if (value === null || (typeof value !== 'object' && typeof value !== 'function')) continue;
    for (const of of [value, value.prototype]) if (of) for (const name of Object.getOwnPropertyNames(of)) names.add(name);
  }
  for (const of of [Object.getPrototypeOf(Uint8Array.prototype), Object.getPrototypeOf(function* () {}).prototype, Object.getPrototypeOf(async function () {}), WebAssembly.Memory.prototype, WebAssembly.Module, WebAssembly.Instance.prototype])
    for (const name of Object.getOwnPropertyNames(of)) names.add(name);
  return names;
})();
export function foldedMethodsCalled(folded, unfolded) {
  if (folded === unfolded) return [];
  const keysOf = ast => {
    const keys = new Set();
    (function walk(n) {
      if ((n.type === 'Property' || n.type === 'MethodDefinition' || n.type === 'PropertyDefinition') && !n.computed) {
        if (n.key.type === 'Identifier') keys.add(n.key.name);
        else if (n.key.type === 'Literal' && typeof n.key.value === 'string') keys.add(n.key.value);
      }
      if (n.type === 'AssignmentExpression' && n.left.type === 'MemberExpression' && !n.left.computed && n.left.property.type === 'Identifier') keys.add(n.left.property.name);
      eachChild(n, walk);
    })(ast);
    return keys;
  };
  const foldedAst = parse(folded), before = keysOf(parseFast(unfolded)), after = keysOf(foldedAst);
  const cut = new Set([...before].filter(name => !after.has(name) && !BUILT_IN_NAMES.has(name) && !HELPER_ONLY.has(name)));
  if (!cut.size) return [];
  const seen = new Set(), named = [], scopes = [{calls: [], read: new Set()}];
  const member = n => n.type === 'MemberExpression' && !n.computed && n.property.type === 'Identifier' && cut.has(n.property.name);
  (function walk(n, callee = false) {
    const fn = FUNCTION.has(n.type), name = n.type === 'FunctionDeclaration' && n.id ? n.id.name : null;
    if (fn) scopes.push({calls: [], read: new Set()});
    if (name) named.push(name);
    const scope = scopes[scopes.length - 1];
    if (n.type === 'CallExpression' && !n.optional && member(n.callee) && !n.callee.optional)
      scope.calls.push({name: n.callee.property.name, from: named[named.length - 1] ?? '(module)', line: lineOf(folded, n.start)});
    else if (!callee && member(n)) scope.read.add(n.property.name);
    eachChild(n, c => walk(c, n.type === 'CallExpression' && c === n.callee));
    if (name) named.pop();
    if (fn) {
      const done = scopes.pop();
      scopes[scopes.length - 1].calls.push(...done.calls.filter(call => !done.read.has(call.name)));
    }
  })(foldedAst);
  const [module] = scopes;
  return module.calls.filter(call => !module.read.has(call.name) && !seen.has(call.name + ':' + call.from) && seen.add(call.name + ':' + call.from));
}

export const ASSUMING_OPTIONS = ['pure_new', 'pure_getters', 'pure_funcs', 'unsafe', 'unsafe_arrows', 'unsafe_comps', 'unsafe_Function', 'unsafe_math', 'unsafe_symbols', 'unsafe_methods', 'unsafe_proto', 'unsafe_regexp', 'unsafe_undefined', 'ie8'];
export function refuseAssumingOptions(name, set) {
  const held = [...ASSUMING_OPTIONS.filter(key => set[key] !== undefined && set[key] !== false), ...(set.keep_fargs === false ? ['keep_fargs: false'] : [])];
  if (held.length) throw new Error(`The ${name} terser set assumes what the source does not keep: ${held.join(', ')}.`);
}

const PROVEN_DEAD = [
  ['cli.mjs', 'level 5 icc: max 4 MiB', 'source.mjs inspectICC(icc, undefined, space): level is undefined, so level === 5 is false'],
  ['cli.mjs', 'CMYK: needs level 10', 'the same call: level === 5 is false'],
  ['codec.mjs', 'JPEG dimensions', 'preparation-jpeg.mjs registers a display-size reader that codec.mjs never reads; nothing calls its scanner'],
  ['codec.mjs', 'JPEG signature', 'the same scanner'],
  ['codec.mjs', 'JPEG marker', 'the same scanner'],
  ['codec.mjs', 'JPEG segment', 'the same scanner'],
  ['codec.mjs', 'JPEG deferred height: use host pixels', 'the same scanner (preparation-jpeg.mjs geometryWindow); input-native.mjs carries the same words in its own scanner, which codec.mjs does not hold'],
  ['animation.mjs', 'maxMetadataBytes: increase or smaller input', 'source.mjs inflate([statement.packed]) is the bundle\'s one inflate call (its pixels go through inflateRows): maxBytes is undefined, so the branch never runs; v7/source-header.mjs, the call that passes maxMetadataBytes, is only in metadata.mjs'],
  ['cli.mjs', 'maxMetadataBytes: increase or smaller input', 'source.mjs inflate([statement.packed]) is the bundle\'s one inflate call (its pixels go through inflateRows): maxBytes is undefined, so the branch never runs; v7/source-header.mjs, the call that passes maxMetadataBytes, is only in metadata.mjs'],
  ['format.mjs', 'maxMetadataBytes: increase or smaller input', 'source.mjs inflate([statement.packed]) is the bundle\'s one inflate call (its pixels go through inflateRows): maxBytes is undefined, so the branch never runs; v7/source-header.mjs, the call that passes maxMetadataBytes, is only in metadata.mjs'],
  ['rapier.mjs', 'maxMetadataBytes: increase or smaller input', 'source.mjs inflate([statement.packed]) is the bundle\'s one inflate call (its pixels go through inflateRows): maxBytes is undefined, so the branch never runs; v7/source-header.mjs, the call that passes maxMetadataBytes, is only in metadata.mjs'],
  ['max.mjs', 'maxMetadataBytes: increase or smaller input', 'source.mjs inflate([statement.packed]) is the bundle\'s one inflate call (its pixels go through inflateRows): maxBytes is undefined, so the branch never runs; v7/source-header.mjs, the call that passes maxMetadataBytes, is only in metadata.mjs'],
  ['upload.mjs', 'maxMetadataBytes: increase or smaller input', 'source.mjs inflate([statement.packed]) is the bundle\'s one inflate call (its pixels go through inflateRows): maxBytes is undefined, so the branch never runs; v7/source-header.mjs, the call that passes maxMetadataBytes, is only in metadata.mjs'],
  ['verify.mjs', 'maxMetadataBytes: increase or smaller input', 'source.mjs inflate([statement.packed]) is the bundle\'s one inflate call (its pixels go through inflateRows): maxBytes is undefined, so the branch never runs; v7/source-header.mjs, the call that passes maxMetadataBytes, is only in metadata.mjs'],
  ['verify.node.mjs', 'maxMetadataBytes: increase or smaller input', 'source.mjs inflate([statement.packed]) is the bundle\'s one inflate call (its pixels go through inflateRows): maxBytes is undefined, so the branch never runs; v7/source-header.mjs, the call that passes maxMetadataBytes, is only in metadata.mjs'],
  ['jpeg.mjs', 'vardct:modular-plan', 'vardct.mjs planModularChannel: the bundle\'s calls of writeModularStream (vardct.mjs varDCTSteps plainDc and plain) pass GRADIENT_PREDICTOR, so predictor !== GRADIENT_PREDICTOR is false and the second pass drops the branch (THIN-BYTES, 1 Dec)'],
  ['jpeg.node.mjs', 'vardct:modular-plan', 'vardct.mjs planModularChannel: the bundle\'s calls of writeModularStream (vardct.mjs varDCTSteps plainDc and plain) pass GRADIENT_PREDICTOR, so predictor !== GRADIENT_PREDICTOR is false and the second pass drops the branch (THIN-BYTES, 1 Dec)'],
];
export const provenDead = (file, message) => PROVEN_DEAD.some(([name, prefix]) => name === file && message.startsWith(prefix));

export function importCalls(text) {
  if (!/\bimport\s*\(/.test(text)) return [];
  const found = [];
  (function walk(node) {
    if (node.type === 'ImportExpression') found.push({line: lineOf(text, node.start), source: text.slice(node.source.start, node.source.end)});
    eachChild(node, walk);
  })(parse(text));
  return found;
}

export const HOST_GLOBALS = /* @__PURE__ */ Object.freeze(new Set([
  'Array', 'ArrayBuffer', 'Atomics', 'BigInt', 'BigInt64Array', 'BigUint64Array', 'Boolean', 'DataView', 'Date',
  'Error', 'FinalizationRegistry', 'Float16Array', 'Float32Array', 'Float64Array', 'Function',
  'Infinity', 'Int8Array', 'Int16Array', 'Int32Array', 'JSON', 'Map', 'Math', 'NaN', 'Number',
  'Object', 'Promise', 'Proxy', 'RangeError', 'Reflect', 'RegExp', 'Set', 'SharedArrayBuffer',
  'String', 'Symbol', 'TypeError', 'Uint8Array', 'Uint8ClampedArray', 'Uint16Array', 'Uint32Array',
  'WeakMap', 'WeakRef', 'WeakSet', 'WebAssembly', 'decodeURIComponent', 'encodeURIComponent',
  'globalThis', 'parseInt', 'undefined',
  'AbortController', 'AbortSignal', 'Blob', 'CompressionStream', 'DOMException', 'DecompressionStream',
  'Event', 'EventTarget', 'GPUBufferUsage', 'GPUMapMode', 'HTMLCanvasElement', 'HTMLVideoElement',
  'Headers', 'Image', 'ImageBitmap', 'ImageData', 'ImageDecoder', 'MessageChannel', 'MessageEvent',
  'MessagePort', 'OffscreenCanvas', 'ReadableStream', 'Request', 'Response', 'TextDecoder',
  'TextEncoder', 'URL', 'VideoFrame', 'WebGL2RenderingContext', 'Worker', 'WorkerGlobalScope',
  'atob', 'btoa', 'clearTimeout', 'console', 'createImageBitmap', 'crypto', 'document', 'fetch',
  'location', 'navigator', 'performance', 'queueMicrotask', 'self', 'setTimeout', 'structuredClone',
  'Buffer', 'EdgeRuntime', 'process', 'setImmediate',
  '__RAPIER_JXL_CAPTURE_LEAN__', '__RAPIER_JXL_CAPTURE_PHOTO__', '__RAPIER_JXL_CLI__',
  '__RAPIER_JXL_EFFORT_TEN__', '__RAPIER_JXL_ENTROPY_LEAN__', '__RAPIER_JXL_FORMAT__',
  '__RAPIER_JXL_JPEG__', '__RAPIER_JXL_JPEG_PIXELS__', '__RAPIER_JXL_LIBJXL_S2__',
  '__RAPIER_JXL_METADATA__', '__RAPIER_JXL_NO_GPU__', '__RAPIER_JXL_NO_HELPERS__', '__RAPIER_JXL_PAGE_RECTS__',
  '__RAPIER_JXL_PROBES__', '__RAPIER_JXL_PROGRESSIVE__', '__RAPIER_JXL_RAPIER__', '__RAPIER_JXL_RECOMPRESS__',
  '__RAPIER_JXL_S2_LOOK__', '__RAPIER_JXL_SAMPLE__', '__RAPIER_JXL_SMALL_HOST__', '__RAPIER_JXL_STAGES__',
  '__RAPIER_JXL_STILL__', '__RAPIER_JXL_TEACH__', '__RAPIER_JXL_TEN_DEVICE__',
  '__RAPIER_JXL_UNIFIED_LOOK__', '__RAPIER_JXL_UNIFIED_METER__', '__RAPIER_JXL_UNSTEPPED__',
  '__RAPIER_JXL_UPLOAD__', '__RAPIER_JXL_VERSION__',
]));

function collectPatternBindings(pat, set) {
  if (!pat) return;
  if (pat.type === 'Identifier') set.add(pat.name);
  else if (pat.type === 'AssignmentPattern') collectPatternBindings(pat.left, set);
  else if (pat.type === 'RestElement') collectPatternBindings(pat.argument, set);
  else if (pat.type === 'ArrayPattern') { for (const el of pat.elements) if (el) collectPatternBindings(el, set); }
  else if (pat.type === 'ObjectPattern') {
    for (const p of pat.properties) collectPatternBindings(p.type === 'RestElement' ? p.argument : p.value, set);
  }
}

export function freeGlobalsInSource(text, allowed = HOST_GLOBALS) {
  const ast = parse(text);
  const hits = [];
  function hoisted(n, s) {
    if (!n || typeof n.type !== 'string') return;
    if (n.type === 'FunctionDeclaration' || n.type === 'FunctionExpression' || n.type === 'ArrowFunctionExpression') {
      if (n.type === 'FunctionDeclaration' && n.id) s.add(n.id.name);
      return;
    }
    if (n.type === 'VariableDeclaration' && n.kind === 'var') {
      for (const d of n.declarations) collectPatternBindings(d.id, s);
    }
    eachChild(n, c => hoisted(c, s));
  }
  function lexical(stmts, s) {
    for (let st of stmts) {
      if (!st) continue;
      if ((st.type === 'ExportNamedDeclaration' || st.type === 'ExportDefaultDeclaration') && st.declaration) st = st.declaration;
      if (st.type === 'VariableDeclaration' && st.kind !== 'var') {
        for (const d of st.declarations) collectPatternBindings(d.id, s);
      } else if ((st.type === 'FunctionDeclaration' || st.type === 'ClassDeclaration') && st.id) {
        s.add(st.id.name);
      } else if (st.type === 'ImportDeclaration') {
        for (const sp of st.specifiers) if (sp.local) s.add(sp.local.name);
      }
    }
  }
  function patRefs(pat, s) {
    if (!pat) return;
    if (pat.type === 'MemberExpression') walk(pat, s);
    else if (pat.type === 'AssignmentPattern') { patRefs(pat.left, s); walk(pat.right, s); }
    else if (pat.type === 'RestElement') patRefs(pat.argument, s);
    else if (pat.type === 'ArrayPattern') { for (const el of pat.elements) if (el) patRefs(el, s); }
    else if (pat.type === 'ObjectPattern') {
      for (const p of pat.properties) {
        if (p.type === 'RestElement') patRefs(p.argument, s);
        else { if (p.computed) walk(p.key, s); patRefs(p.value, s); }
      }
    }
  }
  const report = (name, pos) => {
    if (!allowed.has(name)) hits.push({name, line: lineOf(text, pos)});
  };
  function walk(n, s) {
    if (!n || typeof n.type !== 'string') return;
    switch (n.type) {
      case 'Program': { const ns = new Set(s); hoisted(n, ns); lexical(n.body, ns); for (const st of n.body) walk(st, ns); return; }
      case 'BlockStatement': { const ns = new Set(s); lexical(n.body, ns); for (const st of n.body) walk(st, ns); return; }
      case 'SwitchStatement': {
        walk(n.discriminant, s);
        const ns = new Set(s);
        for (const c of n.cases) lexical(c.consequent, ns);
        for (const c of n.cases) { if (c.test) walk(c.test, ns); for (const st of c.consequent) walk(st, ns); }
        return;
      }
      case 'ForStatement': {
        const ns = new Set(s);
        if (n.init?.type === 'VariableDeclaration' && n.init.kind !== 'var')
          for (const d of n.init.declarations) collectPatternBindings(d.id, ns);
        if (n.init) walk(n.init, ns);
        if (n.test) walk(n.test, ns);
        if (n.update) walk(n.update, ns);
        walk(n.body, ns);
        return;
      }
      case 'ForInStatement':
      case 'ForOfStatement': {
        const ns = new Set(s);
        if (n.left.type === 'VariableDeclaration') {
          if (n.left.kind !== 'var') for (const d of n.left.declarations) collectPatternBindings(d.id, ns);
          walk(n.left, ns);
        } else if (n.left.type === 'Identifier') {
          if (!ns.has(n.left.name)) report(n.left.name, n.left.start);
        } else patRefs(n.left, ns);
        walk(n.right, ns);
        walk(n.body, ns);
        return;
      }
      case 'CatchClause': {
        const ns = new Set(s);
        if (n.param) { collectPatternBindings(n.param, ns); patRefs(n.param, ns); }
        walk(n.body, ns);
        return;
      }
      case 'FunctionDeclaration':
      case 'FunctionExpression':
      case 'ArrowFunctionExpression': {
        const ns = new Set(s);
        if (n.type !== 'ArrowFunctionExpression') ns.add('arguments');
        if (n.id?.type === 'Identifier') ns.add(n.id.name);
        for (const p of n.params) collectPatternBindings(p, ns);
        hoisted(n.body, ns);
        for (const p of n.params) patRefs(p, ns);
        if (n.body.type === 'BlockStatement') {
          lexical(n.body.body, ns);
          for (const st of n.body.body) walk(st, ns);
        } else walk(n.body, ns);
        return;
      }
      case 'ClassDeclaration':
      case 'ClassExpression': {
        const ns = new Set(s);
        if (n.id?.type === 'Identifier') ns.add(n.id.name);
        if (n.superClass) walk(n.superClass, s);
        for (const it of n.body.body) {
          if (it.computed) walk(it.key, ns);
          if (it.value) walk(it.value, ns);
          if (it.type === 'StaticBlock') {
            const sb = new Set(ns);
            hoisted(it, sb);
            lexical(it.body, sb);
            for (const st of it.body) walk(st, sb);
          }
        }
        return;
      }
      case 'VariableDeclarator': patRefs(n.id, s); if (n.init) walk(n.init, s); return;
      case 'AssignmentExpression':
        if (n.left.type === 'Identifier') { if (!s.has(n.left.name)) report(n.left.name, n.left.start); }
        else if (n.left.type === 'MemberExpression') walk(n.left, s);
        else patRefs(n.left, s);
        walk(n.right, s);
        return;
      case 'UpdateExpression':
        if (n.argument.type === 'Identifier') { if (!s.has(n.argument.name)) report(n.argument.name, n.argument.start); }
        else walk(n.argument, s);
        return;
      case 'MemberExpression': walk(n.object, s); if (n.computed) walk(n.property, s); return;
      case 'Property':
      case 'PropertyDefinition':
      case 'MethodDefinition':
        if (n.computed) walk(n.key, s);
        if (n.value) walk(n.value, s);
        return;
      case 'ImportDeclaration':
      case 'ExportAllDeclaration':
      case 'BreakStatement':
      case 'ContinueStatement':
      case 'MetaProperty':
      case 'PrivateIdentifier':
        return;
      case 'ExportNamedDeclaration':
        if (n.declaration) walk(n.declaration, s);
        else if (!n.source) {
          for (const sp of n.specifiers)
            if (sp.local?.type === 'Identifier' && !s.has(sp.local.name)) report(sp.local.name, sp.local.start);
        }
        return;
      case 'LabeledStatement': walk(n.body, s); return;
      case 'Identifier': if (!s.has(n.name)) report(n.name, n.start); return;
    }
    eachChild(n, c => walk(c, s));
  }
  walk(ast, new Set());
  return hits;
}

const SKIP_DIRS = /^(?:test|bench|examples|fixtures|public|github|node_modules)$/;
export function scanFreeGlobals(codecDir, allowed = HOST_GLOBALS) {
  const problems = [];
  const walkDir = dir => {
    for (const entry of readdirSync(dir, {withFileTypes: true})) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.test(entry.name)) walkDir(full);
      } else if (/\.(?:mjs|js)$/.test(entry.name)) {
        const rel = relative(codecDir, full).replace(/\\/g, '/');
        for (const hit of freeGlobalsInSource(readFileSync(full, 'utf8'), allowed))
          problems.push({file: rel, line: hit.line, name: hit.name});
      }
    }
  };
  walkDir(codecDir);
  return problems.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.name.localeCompare(b.name));
}

export function assertNoFreeGlobals(codecDir, allowed = HOST_GLOBALS) {
  const problems = scanFreeGlobals(codecDir, allowed);
  if (problems.length) {
    throw new Error('Unimported free globals in repo/images/jxl: ' +
      problems.map(p => `${p.file}:${p.line} (${p.name})`).join(', '));
  }
}

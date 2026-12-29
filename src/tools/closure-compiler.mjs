// SPDX-License-Identifier: AGPL-3.0-only
import {createRequire} from 'node:module';
import {gzipSync, gunzipSync} from 'node:zlib';
import {parseTree} from './parse-cache.mjs';
import {lexicalBindings} from './engine-census.mjs';
import {cachedCodeIdentity, cachedStep, keepStep, runtimeIdentity, sha256, stepKey} from './build-cache.mjs';
import {runWorkerPool, runWorkerTask} from './build-worker.mjs';
import {symbolMapFromAst} from './runtime-symbols.mjs';
const {minify} = createRequire(import.meta.url)('./vendor/terser/bundle.min.js');

export const localCompression = {
  reduce_vars: false, reduce_funcs: false, collapse_vars: false, inline: false,
  hoist_funs: false, hoist_vars: false, unused: false,
  keep_fnames: true, keep_classnames: true,
};
const optimizing = {keep_fargs: true, keep_fnames: true, keep_classnames: true, passes: 2};
const factoryOwners = new Set(['artifactFactories', 'workerFactories']);
const rootMarker = '__RAPIER_COMPILE_ROOTS__';
const functionTypes = new Set(['Function', 'Arrow', 'Defun']);

function walk(ast, visit) {
  ast.walk({_visit(node, descend) {
    visit(node);
    if (descend) descend.call(node);
  }});
}
function relocatedFunctions(ast, names) {
  const nodes = new Set();
  walk(ast, node => {
    if (node.TYPE === 'Defun' && names.has(node.name?.name)) nodes.add(node);
    if (node.TYPE === 'VarDef' && names.has(node.name?.name) && functionTypes.has(node.value?.TYPE)) nodes.add(node.value);
    if (node.TYPE === 'Assign' && factoryOwners.has(node.left.expression?.name) && functionTypes.has(node.right.TYPE)) nodes.add(node.right);
  });
  return nodes;
}

function retainDisconnected(source, names) {
  const tree = parseTree(source, {sourceType: 'script', cache: false});
  const lexical = lexicalBindings(tree), references = new Map(), edits = [];
  if (lexical.nodes.some(node => node.type === 'Identifier' && node.name === rootMarker))
    throw new Error('Source collides with the compiler liveness marker');
  const ids = pattern => pattern.type === 'Identifier' ? [pattern.name]
    : pattern.type === 'ObjectPattern' ? pattern.properties.flatMap(row => ids(row.value || row.argument))
    : pattern.type === 'ArrayPattern' ? pattern.elements.filter(Boolean).flatMap(ids)
    : pattern.type === 'AssignmentPattern' ? ids(pattern.left)
    : pattern.type === 'RestElement' ? ids(pattern.argument) : [];
  for (const node of lexical.nodes) if (lexical.isReference(node)) {
    const binding = lexical.bindingAt(node.name, node);
    if (binding) {
      if (!references.has(binding)) references.set(binding, []);
      references.get(binding).push(node);
    }
  }
  const assemblyScope = node => {
    if (node.type === 'Program') return true;
    if (!/Function(?:Declaration|Expression)$/.test(node.type) || node.body.type !== 'BlockStatement') return false;
    const parent = lexical.parents.get(node);
    return node.type === 'FunctionDeclaration' && names.has(node.id?.name)
      || parent?.type === 'CallExpression' && parent.callee === node
      || parent?.type === 'AssignmentExpression'
      || parent?.type === 'VariableDeclarator' && names.has(parent.id?.name);
  };
  for (const scope of lexical.nodes.filter(assemblyScope)) {
    const body = scope.type === 'Program' ? scope.body : scope.body.body;
    const rows = [], byBinding = new Map(), byNode = new Map();
    const add = (node, names) => {
      const row = {node, names, edges: new Set()};
      rows.push(row); byNode.set(node, row);
      for (const name of names) {
        const binding = lexical.bindingAt(name, node);
        if (binding) byBinding.set(binding, row);
      }
    };
    for (const node of body) {
      if (['FunctionDeclaration', 'ClassDeclaration'].includes(node.type)) add(node, [node.id.name]);
      else if (node.type === 'VariableDeclaration') for (const declaration of node.declarations) add(declaration, ids(declaration.id));
      else add(node, []);
    }
    for (const [binding, target] of byBinding) for (const node of references.get(binding) || []) {
      let owner = node;
      while (owner && !byNode.has(owner)) owner = lexical.parents.get(owner);
      if (owner) byNode.get(owner).edges.add(target);
    }
    const live = new Set(rows.filter(row => !row.names.length));
    for (const row of live) for (const next of row.edges) live.add(next);
    const retained = rows.filter(row => !live.has(row)).flatMap(row => row.names);
    for (const binding of byBinding.keys()) if (factoryOwners.has(binding.name) || binding.name === 'modules') retained.push(binding.name);
    if (!retained.length) continue;
    let position = scope.type === 'Program' ? 0 : scope.body.start + 1;
    for (const node of body) { if (node.directive) position = node.end; else break; }
    edits.push([position, rootMarker + '(()=>[' + retained.join(',') + ']);']);
  }
  for (const [position, text] of edits.sort((a, b) => b[0] - a[0])) source = source.slice(0, position) + text + source.slice(position);
  return source;
}

const syntax = {ast: true, code: false};
async function parse(source) {
  return (await minify(source, {compress: false, mangle: false, format: syntax})).ast;
}

function sealUnit(node) {
  node.transform = function () { return this; };
  node.pinned = () => true;
}
function unsealUnit(node) { delete node.transform; delete node.pinned; }

async function compileUnit(node, format) {
  let program, result;
  if (node.TYPE === 'Defun') {
    program = await parse('function unit() {}');
    program.body[0] = node;
    result = (await minify(program, {compress: optimizing, mangle: false, rename: false, format: {...format, ...syntax}})).ast.body
      .find(row => row.TYPE === 'Defun' && row.name.name === node.name.name);
  } else {
    program = await parse('__RAPIER_COMPILE_VALUE__ = () => {};');
    program.body[0].body.right = node;
    const compiled = await minify(program, {compress: optimizing, mangle: false, rename: false, format: {...format, ...syntax}});
    result = compiled.ast.body[0].body.right;
  }
  if (!result || !functionTypes.has(result.TYPE)) throw new Error('A relocated compilation unit must remain a function');
  node.body = result.body;
  node.argnames = result.argnames;
}

let astSchema = null;
async function getAstSchema() {
  if (astSchema) return astSchema;
  const seed = await parse('0;');
  let NodeBase = seed.CTOR;
  while (NodeBase.BASE) NodeBase = NodeBase.BASE;
  const TokenCtor = seed.start.constructor;
  const types = new Map();
  const register = C => { types.set(C.TYPE, C); for (const sub of C.SUBCLASSES || []) register(sub); };
  register(NodeBase);
  astSchema = {NodeBase, TokenCtor, types, zero: seed.body[0].body};
  return astSchema;
}
const AST_SKIP_KEYS = new Set(['globals', 'variables', 'parent_scope', 'enclosed', 'block_scope', 'thedef', 'scope',
  'transform', 'pinned', 'orig', 'mangled_name', 'references', 'undeclared', 'global', 'fixed', 'redefined']);

export async function packTerserAst(root) {
  const {NodeBase, TokenCtor} = await getAstSchema();
  const tokens = [], tokenIds = new Map(), bareTypes = new Map();
  const pack = val => {
    if (val === null || typeof val === 'string' || typeof val === 'boolean') return val;
    if (typeof val === 'number') {
      if (Object.is(val, -0)) return {$n: '-0'};
      if (!Number.isFinite(val)) return {$n: String(val)};
      return val;
    }
    if (val === undefined) return {$u: 1};
    if (typeof val === 'bigint') return {$bi: val.toString()};
    if (val instanceof RegExp) return {$re: [val.source, val.flags]};
    if (Array.isArray(val)) return val.map(pack);
    if (val instanceof TokenCtor) {
      const isComment = typeof val.type === 'string' && val.type.startsWith('comment');
      const hasComments = isComment || (val.comments_before && val.comments_before.length > 0) || (val.comments_after && val.comments_after.length > 0);
      if (!hasComments) {
        const t = val.type || '';
        let id = bareTypes.get(t);
        if (id === undefined) {
          id = tokens.length;
          bareTypes.set(t, id);
          tokens.push({type: t, nlb: false});
        }
        return {$k: id};
      }
      let id = tokenIds.get(val);
      if (id === undefined) {
        id = tokens.length;
        tokenIds.set(val, id);
        const rec = {type: val.type, nlb: !!val.nlb};
        tokens.push(rec);
        rec.value = pack(val.value);
        if (val.comments_before?.length) rec.comments_before = pack(val.comments_before);
        if (val.comments_after?.length) rec.comments_after = pack(val.comments_after);
      }
      return {$k: id};
    }
    if (val instanceof NodeBase) {
      const out = {$t: val.TYPE};
      if (Object.hasOwn(val, 'transform')) out.$tr = 1;
      for (const k of Object.keys(val)) {
        if (AST_SKIP_KEYS.has(k)) continue;
        const v = val[k];
        if (v === undefined) continue;
        out[k] = pack(v);
      }
      return out;
    }
    if (typeof val === 'object') {
      const out = {};
      for (const k of Object.keys(val)) if (val[k] !== undefined) out[k] = pack(val[k]);
      return out;
    }
    throw new Error('Unexpected Terser AST value: ' + typeof val);
  };
  return gzipSync(Buffer.from(JSON.stringify({root: pack(root), tokens})), {level: 1}).toString('base64');
}

export async function unpackTerserAst(encoded) {
  const {TokenCtor, types, zero} = await getAstSchema();
  const {root, tokens} = JSON.parse(gunzipSync(Buffer.from(encoded, 'base64')).toString('utf8'));
  const builtTokens = tokens.map(() => {
    const tok = Object.create(TokenCtor.prototype);
    tok.comments_before = [];
    tok.comments_after = [];
    return tok;
  });
  const unpack = val => {
    if (val === null || typeof val !== 'object') return val;
    if (Array.isArray(val)) return val.map(unpack);
    if (val.$u) return undefined;
    if (val.$n !== undefined) return val.$n === '-0' ? -0 : Number(val.$n);
    if (val.$bi !== undefined) return BigInt(val.$bi);
    if (val.$re !== undefined) return new RegExp(val.$re[0], val.$re[1]);
    if (val.$k !== undefined) return builtTokens[val.$k];
    if (val.$t) {
      const Ctor = types.get(val.$t);
      if (!Ctor) throw new Error('Unknown Terser AST type: ' + val.$t);
      const node = Object.create(Ctor.prototype);
      for (const k of Object.keys(val)) {
        if (k === '$t' || k === '$tr') continue;
        node[k] = unpack(val[k]);
      }
      if (val.$tr) node.transform = () => zero.clone();
      return node;
    }
    const out = {};
    for (const k of Object.keys(val)) out[k] = unpack(val[k]);
    return out;
  };
  for (let i = 0; i < tokens.length; i++) {
    const src = tokens[i], dst = builtTokens[i];
    for (const k of Object.keys(src)) dst[k] = unpack(src[k]);
  }
  return unpack(root);
}

const partMark = /\n__RAPIER_PART__\("([a-z]+)"\);\n/;
const HEX64_LITERAL = /(["'])([0-9a-f]{64})\1/g;

function normalizeHex64Digests(source) {
  const seen = new Map(), list = [], quotedCounts = new Map();
  for (const m of source.matchAll(HEX64_LITERAL)) {
    const hex = m[2];
    if (!/[a-f]/.test(hex) || !/[0-9]/.test(hex)) continue;
    quotedCounts.set(hex, (quotedCounts.get(hex) || 0) + 1);
  }
  for (const [hex, qCount] of quotedCounts) {
    if (source.split(hex).length - 1 !== qCount) continue;
    const placeholder = 'deadbeefcafebabe' + list.length.toString(16).padStart(48, '0');
    if (source.includes(placeholder)) return null;
    seen.set(hex, placeholder);
    list.push([hex, placeholder]);
  }
  if (!list.length) return null;
  const norm = source.replace(HEX64_LITERAL, (whole, q, hex) => seen.has(hex) ? q + seen.get(hex) + q : whole);
  return {norm, list};
}

function restoreHex64InAst(ast, list) {
  const counts = new Array(list.length).fill(0);
  let leaked = false;
  walk(ast, node => {
    if (node.TYPE === 'String' && typeof node.value === 'string') {
      for (let i = 0; i < list.length; i++) {
        const [actual, placeholder] = list[i];
        if (node.value.includes(placeholder)) {
          node.value = node.value.replaceAll(placeholder, actual);
          if (typeof node.raw === 'string' && node.raw.includes(placeholder)) node.raw = node.raw.replaceAll(placeholder, actual);
          counts[i]++;
        }
      }
      return;
    }
    if (node.TYPE === 'TemplateSegment' && typeof node.value === 'string') {
      for (let i = 0; i < list.length; i++) if (node.value.includes(list[i][1])) leaked = true;
    }
  });
  return !leaked && counts.every(c => c > 0);
}

export async function optimizeAndPackSlice(source, names, format) {
  const sliceAst = await optimize(source, names, format);
  return await packTerserAst(sliceAst);
}

export async function prewarmSlices(source, names, format) {
  const [first, ...rest] = source.split(partMark);
  if (!rest.length) return;
  const [tool, runtime] = await Promise.all([cachedCodeIdentity([import.meta.url]), runtimeIdentity()]);
  const namesList = [...names].sort(), commentsRule = String(format?.comments || '');
  const rawSlices = [first];
  for (let at = 0; at < rest.length; at += 2) rawSlices.push("'use strict';\n" + rest[at + 1]);
  const checks = await Promise.all(rawSlices.map(async sliceSource => {
    const key = stepKey('compile-slice-ast-v4', {tool, runtime, names: namesList, comments: commentsRule, source: sha256(sliceSource)});
    const hit = await cachedStep(key, v => typeof v === 'string');
    return {sliceSource, key, hit};
  }));
  const misses = checks.filter(r => r.hit === null);
  if (!misses.length) return;
  const packed = await runWorkerPool('compile-slice', misses, r => ({source: r.sliceSource, names: namesList}));
  await Promise.all(misses.map((r, i) => keepStep(r.key, packed[i])));
}

export async function compileSingleForWorker({source, normSource, normList, packedAst, names, options}, format) {
  const nameSet = new Set(names);
  let ast = null, newPackedAst = null;
  if (packedAst && normList) {
    try {
      const candidate = await unpackTerserAst(packedAst);
      if (restoreHex64InAst(candidate, normList)) ast = candidate;
    } catch (_) {}
  }
  if (!ast && normSource && normList) {
    const normAst = await optimize(normSource, nameSet, format);
    newPackedAst = await packTerserAst(normAst);
    if (restoreHex64InAst(normAst, normList)) ast = normAst;
  }
  if (!ast) ast = await optimize(source, nameSet, format);
  const named = await nameProgram(ast, nameSet, format, {...options, skipPrint: true});
  const {code, map} = symbolMapFromAst(named.ast, format);
  return {code, map, newPackedAst};
}

export async function compileProgram(source, names, format, {toplevel = false, reserved = [], skipPrint = false, useWorkers = false, optionsPromise = null} = {}) {
  const [first, ...rest] = source.split(partMark);
  const [tool, runtime] = await Promise.all([cachedCodeIdentity([import.meta.url]), runtimeIdentity()]);
  const namesList = [...names].sort(), commentsRule = String(format?.comments || '');
  if (!rest.length) {
    const normInfo = first.length >= 65536 ? normalizeHex64Digests(first) : null;
    const singleKey = normInfo ? stepKey('compile-single-ast-v3', {tool, runtime, names: namesList, comments: commentsRule, source: sha256(normInfo.norm)}) : null;
    const hit = singleKey ? await cachedStep(singleKey, v => typeof v === 'string') : null;
    if (useWorkers && skipPrint && first.length >= 32768) {
      const result = await runWorkerTask('compile-single', {
        source: first, normSource: normInfo?.norm ?? null, normList: normInfo?.list ?? null,
        packedAst: hit, names: namesList, options: {toplevel, reserved},
      });
      if (result.newPackedAst && singleKey) await keepStep(singleKey, result.newPackedAst);
      return {code: result.code, map: result.map};
    }
    let ast = null;
    if (normInfo) {
      if (hit !== null) {
        try {
          const candidate = await unpackTerserAst(hit);
          if (restoreHex64InAst(candidate, normInfo.list)) ast = candidate;
        } catch (_) {}
      }
      if (!ast) {
        const normAst = await optimize(normInfo.norm, names, format);
        await keepStep(singleKey, await packTerserAst(normAst));
        if (restoreHex64InAst(normAst, normInfo.list)) ast = normAst;
      }
    }
    if (!ast) ast = await optimize(first, names, format);
    return nameProgram(ast, names, format, {toplevel, reserved, skipPrint});
  }
  const rawSlices = [{sliceSource: first, trailId: null}];
  for (let at = 0; at < rest.length; at += 2) {
    rawSlices[rawSlices.length - 1].trailId = rest[at];
    rawSlices.push({sliceSource: "'use strict';\n" + rest[at + 1], trailId: null});
  }
  const sliceEntries = await Promise.all(rawSlices.map(async row => {
    const key = stepKey('compile-slice-ast-v4', {tool, runtime, names: namesList, comments: commentsRule, source: sha256(row.sliceSource)});
    const packed = await cachedStep(key, value => typeof value === 'string');
    return {...row, sliceKey: key, packed, ast: null};
  }));
  const misses = sliceEntries.filter(row => row.packed === null);
  const runMissesInWorkers = useWorkers && misses.length > 0 && (misses.length >= 2 || misses.some(row => row.sliceSource.length >= 65536));
  const workerMissesPromise = runMissesInWorkers
    ? runWorkerPool('compile-slice', misses, row => ({source: row.sliceSource, names: namesList}))
    : null;
  for (const row of sliceEntries) {
    if (row.packed !== null) {
      try { row.ast = await unpackTerserAst(row.packed); }
      catch (_) { row.packed = null; }
    }
  }
  if (workerMissesPromise) {
    const packedResults = await workerMissesPromise;
    await Promise.all(misses.map(async (row, i) => {
      row.packed = packedResults[i];
      await keepStep(row.sliceKey, row.packed);
    }));
    for (const row of misses) row.ast = await unpackTerserAst(row.packed);
  }
  for (const row of sliceEntries) {
    if (!row.ast) {
      row.ast = await optimize(row.sliceSource, names, format);
      await keepStep(row.sliceKey, await packTerserAst(row.ast));
    }
  }
  const ast = sliceEntries[0].ast;
  const slices = [];
  for (let i = 0; i < sliceEntries.length; i++) {
    const row = sliceEntries[i];
    const startIdx = i === 0 ? 0 : ast.body.length;
    if (i > 0) ast.body.push(...row.ast.body);
    const endIdx = ast.body.length;
    let markNode = null;
    if (row.trailId !== null) {
      markNode = (await parse('__RAPIER_PART__(' + JSON.stringify(row.trailId) + ');')).body[0];
      ast.body.push(markNode);
    }
    slices.push({sliceKey: row.sliceKey, startIdx, endIdx, trailMark: markNode, trailId: row.trailId});
  }
  const resolved = optionsPromise ? await optionsPromise : {toplevel, reserved};
  const named = await nameProgram(ast, names, format, {toplevel: resolved.toplevel ?? toplevel, reserved: resolved.reserved ?? reserved, skipPrint});
  return skipPrint ? {...named, slices, sliceMeta: {tool, runtime, commentsRule}} : named;
}

async function optimize(source, names, format) {
  source = retainDisconnected(source, names);
  let {ast} = await minify(source, {compress: localCompression, mangle: false, format: {...format, ...syntax}});
  const units = relocatedFunctions(ast, names);
  for (const node of [...units].reverse()) { await compileUnit(node, format); sealUnit(node); }
  ({ast} = await minify(ast, {compress: optimizing, mangle: false, rename: false, format: {...format, ...syntax}}));
  const present = new Set(); walk(ast, node => present.add(node));
  for (const node of units) {
    if (!present.has(node)) throw new Error('A relocated compilation unit was duplicated or removed');
    unsealUnit(node);
  }

  const zero = (await parse('0;')).body[0].body;
  walk(ast, node => {
    if (node.TYPE === 'Call' && node.expression.name === rootMarker) node.transform = () => zero.clone();
  });
  ({ast} = await minify(ast, {compress: localCompression, mangle: false, rename: false, format: {...format, ...syntax}}));
  return ast;
}

async function nameProgram(ast, names, format, {toplevel, reserved, skipPrint = false}) {
  ast.figure_out_scope();
  const retained = new Set();
  walk(ast, node => {
    if (node.TYPE === 'Assign' && (factoryOwners.has(node.left.expression?.name) || node.left.expression?.name === 'modules'))
      retained.add(node.left.expression.definition());
    if (node.TYPE === 'VarDef' && names.has(node.name?.name) && functionTypes.has(node.value?.TYPE))
      retained.add(node.name.definition());
  });
  for (const unit of relocatedFunctions(ast, names)) {
    if (unit.name) retained.add(unit.name.definition());
    walk(unit, node => {
      if (node.TYPE !== 'SymbolRef') return;
      const binding = node.definition();
      let scope = binding.scope;
      while (scope && scope !== unit) scope = scope.parent_scope;
      if (!scope) retained.add(binding);
    });
  }
  for (const binding of retained) binding.export |= 1;
  ast.figure_out_scope = () => {};
  try {
    return await minify(ast, {compress: false, mangle: {keep_classnames: true, toplevel, reserved}, rename: false, format: {...format, ast: true, ...(skipPrint ? {code: false} : {})}});
  } finally { delete ast.figure_out_scope; }
}

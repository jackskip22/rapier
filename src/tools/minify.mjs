// SPDX-License-Identifier: AGPL-3.0-only
import {stripJs} from './strip-comments.mjs';
import {createRequire} from 'node:module';
import vm from 'node:vm';
import {symbolMapFromAst, symbolMapSlices} from './runtime-symbols.mjs';
import {compileProgram} from './closure-compiler.mjs';
import {parseTree} from './parse-cache.mjs';
import {cachedCodeIdentity, cachedCodeIdentitySync, cachedRecord, cachedStep, cachedStepSync, codeIdentity, keepRecord, keepStep, keepStepSync, runtimeIdentity, runtimeIdentitySync, sha256, stepKey} from './build-cache.mjs';
const {minify} = createRequire(import.meta.url)('./vendor/terser/bundle.min.js');
const parseCSS = createRequire(import.meta.url)('./vendor/postcss-parse.cjs');
const parse = source => parseTree(source, 'script');
const factoryOwners = new Set(['artifactFactories', 'workerFactories']);
function walk(node, visit) {
  if (!node || typeof node.type !== 'string') return;
  visit(node);
  for (const key in node) {
    if (key === 'loc' || key === 'start' || key === 'end' || key === 'type') continue;
    const value = node[key];
    if (Array.isArray(value)) value.forEach(child => walk(child, visit));
    else if (value && typeof value === 'object') walk(value, visit);
  }
}
const PART_MARK_SPLIT = /(?<=\n)(__RAPIER_PART__\("[a-z]+"\);\n)/;

function reflectedScan(tree) {
  const names = new Set(), aliases = [];
  const add = target => {
    if (target?.type === 'Identifier') names.add(target.name);
    else if (target?.type === 'MemberExpression' && !target.computed) names.add(target.property.name);
  };
  walk(tree, node => {
    if (node.type === 'CallExpression' && !node.arguments.length && node.callee.type === 'MemberExpression' && node.callee.property.name === 'toString') add(node.callee.object);
    if (node.type === 'CallExpression' && node.arguments.length === 1 && node.callee.type === 'MemberExpression' && node.callee.property.name === 'call') {
      const owner = node.callee.object;
      if (owner.type === 'MemberExpression' && owner.property.name === 'toString' && owner.object.type === 'MemberExpression' && owner.object.property.name === 'prototype' && owner.object.object.name === 'Function') add(node.arguments[0]);
    }
    if (node.type === 'VariableDeclarator' && node.id.type === 'ObjectPattern')
      for (const row of node.id.properties) if (row.type === 'Property' && row.key.type === 'Identifier' && row.value.type === 'Identifier') aliases.push([row.value.name, row.key.name]);
  });
  return {names: [...names], aliases};
}

export function reflectedNames(trees) {
  const names = new Set(), aliases = [];
  for (const tree of trees) {
    const found = reflectedScan(tree);
    for (const n of found.names) names.add(n);
    for (const a of found.aliases) aliases.push(a);
  }
  for (let changed = true; changed;) {
    changed = false;
    for (const [local, exported] of aliases) if (names.has(local) && !names.has(exported)) { names.add(exported); changed = true; }
  }
  return names;
}
function reflectedFunctions(tree, names) {
  const out = new Map();
  const add = (name, node) => { let key = name; while (out.has(key)) key += '#'; out.set(key, {start: node.start, end: node.end}); };
  walk(tree, node => {
    if (node.type === 'FunctionDeclaration' && names.has(node.id.name)) add(node.id.name, node);
    if (node.type === 'VariableDeclarator' && node.id.type === 'Identifier' && names.has(node.id.name) && /^(?:Arrow)?FunctionExpression$/.test(node.init?.type)) add(node.id.name, node.init);
    if (node.type === 'AssignmentExpression' && node.left.type === 'MemberExpression' && factoryOwners.has(node.left.object.name) && /^(?:Arrow)?FunctionExpression$/.test(node.right.type)) add(node.left.object.name + ':' + node.left.property.value, node.right);
  });
  return out;
}
function cssRules(literal) {
  let root;
  try { root = parseCSS(literal.quasis.map(quasi => quasi.value.cooked).join('/**/'), {from: 'rapier-build.css'}); } catch (_) { return null; }
  if (!root.nodes.some(node => node.type === 'rule' || node.type === 'atrule')) return null;
  const rows = [];
  root.walk(node => { if (node.type !== 'comment') rows.push([node.type, node.selector, node.prop, node.value, node.important, node.name, node.params].join('\u0001')); });
  return rows.join('\u0002');
}
function dropTemplateCssComments(source, keepsComment, filename) {
  const literals = tree => { const found = []; walk(tree, node => { if (node.type === 'TemplateLiteral') found.push(node); }); return found; };
  const before = literals(parse(source)), cuts = [], changed = new Map();
  before.forEach((literal, index) => {
    if (!literal.quasis.some(quasi => quasi.value.raw.includes('/*'))) return;
    const rules = cssRules(literal);
    if (rules === null) return;
    for (const quasi of literal.quasis) for (const m of quasi.value.raw.matchAll(/(\n[ \t]*)?\/\*([\s\S]*?)\*\//g))
      if (!keepsComment(m[2])) { cuts.push([quasi.start + m.index, quasi.start + m.index + m[0].length]); changed.set(index, rules); }
  });
  if (!cuts.length) return source;
  for (const [start, end] of cuts.sort((a, b) => b[0] - a[0])) source = source.slice(0, start) + source.slice(end);
  const after = literals(parse(source));
  for (const [index, rules] of changed) if (cssRules(after[index]) !== rules)
    throw new Error(filename + ': CSS in a template literal changed beyond its comments (at offset ' + before[index].start + ')');
  return source;
}

function packWelcomePictures(source) {
  const cuts = [];
  walk(parse(source), owner => {
    if (owner.type !== 'FunctionDeclaration' || owner.id?.name !== 'rapierWelcomeMarkdown') return;
    walk(owner.body, node => {
      if (node.type !== 'Literal' || typeof node.value !== 'string') return;
      const match = /^(\[[^\]\r\n]+\]: data:image\/svg\+xml;base64,)([A-Za-z0-9+/]+={0,2})([\s\S]*)$/.exec(node.value);
      if (!match) return;
      const [, prefix, encoded, suffix] = match, bytes = Buffer.from(encoded, 'base64');
      if (bytes.toString('base64') !== encoded) throw new Error('The welcome SVG has a noncanonical base64 spelling');
      cuts.push([node.start, node.end, '(' + JSON.stringify(prefix) + '+globalThis.btoa(' + JSON.stringify(bytes.toString('latin1')) + ')' +
        (suffix ? '+' + JSON.stringify(suffix) : '') + ')']);
    });
  });
  for (const [start, end, text] of cuts.sort((a, b) => b[0] - a[0])) source = source.slice(0, start) + text + source.slice(end);
  return source;
}
async function freeNames(source) {
  const {ast} = await minify('(' + source + ')', {compress: false, mangle: false, format: {ast: true, code: false}});
  ast.figure_out_scope();
  return [...ast.globals.keys()];
}
export async function reflectedReserved(source) {
  const tree = parse(source), localNames = reflectedNames([tree]), reserved = new Set(localNames);
  for (const [, fn] of reflectedFunctions(tree, localNames))
    for (const ref of await freeNames(source.slice(fn.start, fn.end))) reserved.add(ref);
  return [...reserved];
}

export function scriptMinifier(sources, keepsComment) {
  const toolSync = cachedCodeIdentitySync([import.meta.url]), runtimeSync = runtimeIdentitySync();
  const sourceHashes = sources.map(sha256);
  const allNamesKey = stepKey('reflected-names-all', {tool: toolSync, runtime: runtimeSync, sources: sourceHashes});
  let cachedAll = cachedStepSync(allNamesKey, Array.isArray);
  let names;
  if (cachedAll) {
    names = new Set(cachedAll);
  } else {
    names = new Set();
    const allAliases = [];
    for (let i = 0; i < sources.length; i++) {
      const itemKey = stepKey('reflected-scan-one', {tool: toolSync, runtime: runtimeSync, source: sourceHashes[i]});
      let item = cachedStepSync(itemKey, v => v && Array.isArray(v.names) && Array.isArray(v.aliases));
      if (!item) {
        item = reflectedScan(parse(sources[i]));
        keepStepSync(itemKey, item);
      }
      for (const name of item.names) names.add(name);
      for (const alias of item.aliases) allAliases.push(alias);
    }
    for (let changed = true; changed;) {
      changed = false;
      for (const [local, exported] of allAliases) if (names.has(local) && !names.has(exported)) { names.add(exported); changed = true; }
    }
    keepStepSync(allNamesKey, [...names].sort());
  }
  const maps = {};
  const format = {comments: (_, row) => keepsComment(row.value)};
  const useWorkers = keepsComment?.[Symbol.for('rapier.defaultKeepsComment')] === true;
  let compiler = null, stripId = null, ownToolId = null;
  const latest = new Map();
  const stripOne = async (text, stripTool, rt) => {
    if (text.length < 4096) return stripJs(text, {module: false, cache: false});
    const k = stepKey('strip-js', {tool: stripTool, runtime: rt, module: false, source: sha256(text)});
    const hit = await cachedStep(k, v => typeof v === 'string');
    if (hit !== null) return hit;
    const out = stripJs(text, {module: false, cache: false});
    await keepStep(k, out);
    return out;
  };
  const namesSorted = [...names].sort(), keepsStr = String(keepsComment);
  const lean = async function lean(source, filename, options = {}) {
    if (!Object.hasOwn(maps, filename)) maps[filename] = null;
    const call = Symbol(filename);
    latest.set(filename, call);
    compiler ||= Promise.all([codeIdentity([import.meta.url], {stripComments: true}), runtimeIdentity()]);
    const compilerId = await compiler;
    const isDeferredOpts = typeof options?.then === 'function';
    const rawHash = source.length >= 4096 ? sha256(source) : null;
    let rawKey = null, key = null, hit = null;
    if (source.length >= 4096) {
      stripId ||= Promise.all([cachedCodeIdentity([new URL('./strip-comments.mjs', import.meta.url)]), runtimeIdentity()]);
      const [stripTool, rt] = await stripId;
      if (!isDeferredOpts) {
        rawKey = stepKey('lean-raw-key', {compiler: compilerId, stripTool, runtime: rt, keepsComment: keepsStr, names: namesSorted, filename, options, raw: rawHash});
        const mapped = await cachedStep(rawKey, v => typeof v === 'string');
        if (mapped !== null) {
          hit = await cachedRecord(mapped, record => typeof record.code === 'string' && record.map?.sha256 === sha256(record.code));
          if (hit) {
            if (latest.get(filename) === call) maps[filename] = hit.map;
            return hit.code;
          }
        }
      }
      if (source.includes('__RAPIER_PART__("')) {
        const segs = source.split(PART_MARK_SPLIT);
        await Promise.all(segs.map(async (seg, i) => { if (i % 2 === 0) segs[i] = await stripOne(seg, stripTool, rt); }));
        source = segs.join('');
      } else {
        source = await stripOne(source, stripTool, rt);
      }
    } else {
      source = stripJs(source, {module: false, cache: false});
    }
    if (isDeferredOpts) {
      const {code, map} = await compile(source, filename, options);
      const resolvedOpts = await options;
      key = sha256(JSON.stringify({compiler: compilerId, keepsComment: keepsStr, names: namesSorted, filename, options: resolvedOpts, source: sha256(source)}));
      await keepRecord(key, {code, map});
      if (rawHash !== null) {
        const [stripTool, rt] = await stripId;
        await keepStep(stepKey('lean-raw-key', {compiler: compilerId, stripTool, runtime: rt, keepsComment: keepsStr, names: namesSorted, filename, options: resolvedOpts, raw: rawHash}), key);
      }
      if (latest.get(filename) === call) maps[filename] = map;
      return code;
    }
    key = sha256(JSON.stringify({compiler: compilerId, keepsComment: keepsStr, names: namesSorted, filename, options, source: sha256(source)}));
    hit = await cachedRecord(key, record => typeof record.code === 'string' && record.map?.sha256 === sha256(record.code));
    const {code, map} = hit || await compile(source, filename, options);
    if (!hit) await keepRecord(key, {code, map});
    if (rawKey) await keepStep(rawKey, key);
    if (latest.get(filename) === call) maps[filename] = map;
    return code;
  };
  const compile = async (source, filename, options) => {
    ownToolId ||= Promise.all([cachedCodeIdentity([import.meta.url]), runtimeIdentity()]);
    const [mTool, rt] = await ownToolId;
    const keepsStr = String(keepsComment);
    let localNames, free, reserved;
    if (source.includes('__RAPIER_PART__("')) {
      const segs = source.split(PART_MARK_SPLIT);
      const mergedNames = new Set(names), mergedAliases = [];
      for (let i = 0; i < segs.length; i += 2) {
        let seg = segs[i];
        const prepKey = stepKey('minify-prep', {tool: mTool, runtime: rt, filename, keeps: keepsStr, packWelcome: filename === 'rapier-editor.js' && seg.includes('rapierWelcomeMarkdown'), source: sha256(seg)});
        let prep = await cachedStep(prepKey, v => v && typeof v.code === 'string' && v.scan && Array.isArray(v.scan.names) && Array.isArray(v.scan.aliases));
        if (!prep) {
          seg = dropTemplateCssComments(seg, keepsComment, filename);
          if (filename === 'rapier-editor.js' && seg.includes('rapierWelcomeMarkdown')) seg = packWelcomePictures(seg);
          const segTree = parseTree(seg, {sourceType: 'script', cache: false});
          prep = {code: seg, scan: reflectedScan(segTree)};
          await keepStep(prepKey, prep);
        }
        segs[i] = prep.code;
        for (const n of prep.scan.names) mergedNames.add(n);
        for (const a of prep.scan.aliases) mergedAliases.push(a);
      }
      source = segs.join('');
      for (let changed = true; changed;) {
        changed = false;
        for (const [local, exported] of mergedAliases) if (mergedNames.has(local) && !mergedNames.has(exported)) { mergedNames.add(exported); changed = true; }
      }
      localNames = mergedNames;
      reserved = new Set([...localNames, ...factoryOwners, 'modules']);
      free = new Map();
      const localNamesSorted = [...localNames].sort();
      const usedKeys = new Set();
      for (let i = 0; i < segs.length; i += 2) {
        const seg = segs[i];
        const freeKey = stepKey('minify-free', {tool: mTool, runtime: rt, localNames: localNamesSorted, source: sha256(seg)});
        let segFree = await cachedStep(freeKey, Array.isArray);
        if (!segFree) {
          const found = reflectedFunctions(parseTree(seg, {sourceType: 'script', cache: false}), localNames);
          segFree = [];
          for (const [name, fn] of found) {
            segFree.push([name.replace(/#+$/, ''), await freeNames(seg.slice(fn.start, fn.end))]);
          }
          await keepStep(freeKey, segFree);
        }
        for (const [baseName, refs] of segFree) {
          let k = baseName; while (usedKeys.has(k)) k += '#';
          usedKeys.add(k);
          free.set(k, new Set(refs));
          for (const ref of refs) reserved.add(ref);
        }
      }
    } else {
      source = dropTemplateCssComments(source, keepsComment, filename);
      if (filename === 'rapier-editor.js') source = packWelcomePictures(source);
      let tree = parseTree(source, {sourceType: 'script', cache: false});
      localNames = new Set([...names, ...reflectedNames([tree])]);
      const before = reflectedFunctions(tree, localNames);
      reserved = new Set([...localNames, ...factoryOwners, 'modules']);
      free = new Map();
      tree = null;
      for (const [name, fn] of before) {
        const refs = await freeNames(source.slice(fn.start, fn.end));
        free.set(name, new Set(refs));
        for (const ref of refs) reserved.add(ref);
      }
      before.clear();
    }
    const isClosure = ['rapier-shared.js', 'rapier-editor.js', 'rapier-loader.js'].includes(filename) || /^rapier-part-[a-z]+-shared\.js$/.test(filename);
    const optsPromise = typeof options?.then === 'function' ? options : null;
    const compiled = isClosure
      ? await compileProgram(source, localNames, format, {...(optsPromise ? {} : options), skipPrint: true, useWorkers, optionsPromise: optsPromise})
      : await minify(source, {
      compress: {reduce_vars: false, reduce_funcs: false, collapse_vars: false, inline: false, hoist_funs: false, hoist_vars: false, unused: false, keep_fnames: true, keep_classnames: true},
      mangle: {keep_classnames: true, reserved: [...reserved]},
      format: {...format, ast: true, code: false},
    });
    compiled.ast?.walk({_visit(node, descend) {
      const made = node.TYPE === 'Call' && node.expression.TYPE === 'Assign' && node.expression.right;
      if (made && ['Arrow', 'Function'].includes(made.TYPE)) made.needs_parens = () => true;
      if (descend) descend.call(node);
    }});
    const {code, map} = compiled.code !== undefined && compiled.map !== undefined
      ? compiled
      : compiled.slices
        ? await symbolMapSlices(compiled.ast, compiled.slices, format, compiled.sliceMeta)
        : symbolMapFromAst(compiled.ast, format);
    new vm.Script(code, {filename});
    if (free.size) {
      let checkedPerSlice = false;
      if (code.includes('__RAPIER_PART__("')) {
        try {
          const localNamesSorted = [...localNames].sort();
          const afterMap = new Map(), usedKeys = new Set();
          const codeSegs = code.split(/__RAPIER_PART__\("[a-z]+"\);?/);
          for (const rawSeg of codeSegs) {
            const seg = rawSeg.replace(/^[;,\s]+/, '');
            if (!seg) continue;
            const aKey = stepKey('minify-after-v1', {tool: mTool, runtime: rt, localNames: localNamesSorted, source: sha256(seg)});
            let segAfter = await cachedStep(aKey, Array.isArray);
            if (!segAfter) {
              const found = reflectedFunctions(parseTree(seg, {sourceType: 'script', cache: false}), localNames);
              segAfter = [];
              for (const [name, fn] of found) segAfter.push([name.replace(/#+$/, ''), await freeNames(seg.slice(fn.start, fn.end))]);
              await keepStep(aKey, segAfter);
            }
            for (const [baseName, refs] of segAfter) {
              let k = baseName; while (usedKeys.has(k)) k += '#';
              usedKeys.add(k);
              afterMap.set(k, refs);
            }
          }
          checkedPerSlice = true;
          for (const [name, refs] of free) {
            const got = afterMap.get(name);
            if (!got) throw new Error(filename + ': serialized function disappeared: ' + name);
            for (const ref of got) if (!refs.has(ref))
              throw new Error(filename + ': serialized function acquired a free binding: ' + name + ' -> ' + ref);
          }
        } catch (err) {
          if (checkedPerSlice) throw err;
        }
      }
      if (!checkedPerSlice) {
        const after = reflectedFunctions(parseTree(code, {sourceType: 'script', cache: false}), localNames);
        for (const [name, refs] of free) {
          const fn = after.get(name);
          if (!fn) throw new Error(filename + ': serialized function disappeared: ' + name);
          for (const ref of await freeNames(code.slice(fn.start, fn.end))) if (!refs.has(ref))
            throw new Error(filename + ': serialized function acquired a free binding: ' + name + ' -> ' + ref);
        }
      }
    }
    return {code, map};
  };
  lean.prewarm = async function prewarm(source, filename) {
    if (!useWorkers || !source.includes('__RAPIER_PART__("')) return;
    stripId ||= Promise.all([cachedCodeIdentity([new URL('./strip-comments.mjs', import.meta.url)]), runtimeIdentity()]);
    ownToolId ||= Promise.all([cachedCodeIdentity([import.meta.url]), runtimeIdentity()]);
    const [[stripTool, rt], [mTool]] = await Promise.all([stripId, ownToolId]);
    const segs = source.split(PART_MARK_SPLIT);
    await Promise.all(segs.map(async (seg, i) => { if (i % 2 === 0) segs[i] = await stripOne(seg, stripTool, rt); }));
    const mergedNames = new Set(names), mergedAliases = [];
    for (let i = 0; i < segs.length; i += 2) {
      let seg = segs[i];
      const prepKey = stepKey('minify-prep', {tool: mTool, runtime: rt, filename, keeps: keepsStr, packWelcome: filename === 'rapier-editor.js' && seg.includes('rapierWelcomeMarkdown'), source: sha256(seg)});
      let prep = await cachedStep(prepKey, v => v && typeof v.code === 'string' && v.scan && Array.isArray(v.scan.names) && Array.isArray(v.scan.aliases));
      if (!prep) {
        seg = dropTemplateCssComments(seg, keepsComment, filename);
        if (filename === 'rapier-editor.js' && seg.includes('rapierWelcomeMarkdown')) seg = packWelcomePictures(seg);
        const segTree = parseTree(seg, {sourceType: 'script', cache: false});
        prep = {code: seg, scan: reflectedScan(segTree)};
        await keepStep(prepKey, prep);
      }
      segs[i] = prep.code;
      for (const n of prep.scan.names) mergedNames.add(n);
      for (const a of prep.scan.aliases) mergedAliases.push(a);
    }
    for (let changed = true; changed;) {
      changed = false;
      for (const [local, exported] of mergedAliases) if (mergedNames.has(local) && !mergedNames.has(exported)) { mergedNames.add(exported); changed = true; }
    }
    const {prewarmSlices} = await import('./closure-compiler.mjs');
    await prewarmSlices(segs.join(''), mergedNames, format);
  };
  lean.symbols = maps;
  return lean;
}

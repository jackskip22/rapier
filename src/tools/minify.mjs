// SPDX-License-Identifier: AGPL-3.0-only
import {stripJs} from './strip-comments.mjs';
import {createRequire} from 'node:module';
import vm from 'node:vm';
import {symbolMap} from './runtime-symbols.mjs';
import {compileProgram} from './closure-compiler.mjs';
import acorn from '../agent/vendor/acorn.mjs';
import {cachedRecord, keepRecord, codeIdentity, runtimeIdentity, sha256} from './build-cache.mjs';
const {minify} = createRequire(import.meta.url)('./vendor/terser/bundle.min.js');
const parseCSS = createRequire(import.meta.url)('./vendor/postcss-parse.cjs');
const parse = source => acorn.parse(source, {ecmaVersion: 'latest'});
const factoryOwners = new Set(['artifactFactories', 'workerFactories']);
function walk(node, visit) {
  if (!node || typeof node.type !== 'string') return;
  visit(node);
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) value.forEach(child => walk(child, visit));
    else if (value && typeof value === 'object') walk(value, visit);
  }
}
export function reflectedNames(trees) {
  const names = new Set(), aliases = [];
  const add = target => {
    if (target?.type === 'Identifier') names.add(target.name);
    else if (target?.type === 'MemberExpression' && !target.computed) names.add(target.property.name);
  };
  for (const tree of trees) walk(tree, node => {
    if (node.type === 'CallExpression' && !node.arguments.length && node.callee.type === 'MemberExpression' && node.callee.property.name === 'toString') add(node.callee.object);
    if (node.type === 'CallExpression' && node.arguments.length === 1 && node.callee.type === 'MemberExpression' && node.callee.property.name === 'call') {
      const owner = node.callee.object;
      if (owner.type === 'MemberExpression' && owner.property.name === 'toString' && owner.object.type === 'MemberExpression' && owner.object.property.name === 'prototype' && owner.object.object.name === 'Function') add(node.arguments[0]);
    }
    if (node.type === 'VariableDeclarator' && node.id.type === 'ObjectPattern')
      for (const row of node.id.properties) if (row.type === 'Property' && row.key.type === 'Identifier' && row.value.type === 'Identifier') aliases.push([row.value.name, row.key.name]);
  });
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

export function scriptMinifier(sources, keepsComment) {
  const trees = function* (inputs) { for (const source of inputs) yield parse(source); };
  const names = reflectedNames(trees(sources)), maps = {};
  const format = {comments: (_, row) => keepsComment(row.value)};
  let compiler = null;
  const latest = new Map();
  const lean = async function lean(source, filename, options = {}) {
    const call = Symbol(filename);
    latest.set(filename, call);
    compiler ||= Promise.all([codeIdentity([import.meta.url], {stripComments: true}), runtimeIdentity()]);
    source = stripJs(source, {module: false});
    const key = sha256(JSON.stringify({compiler: await compiler, keepsComment: String(keepsComment), names: [...names].sort(), filename, options, source: sha256(source)}));
    const hit = await cachedRecord(key, record => typeof record.code === 'string' && record.map?.sha256 === sha256(record.code));
    const {code, map} = hit || await compile(source, filename, options);
    if (!hit) await keepRecord(key, {code, map});
    if (latest.get(filename) === call) maps[filename] = map;
    return code;
  };
  const compile = async (source, filename, options) => {
    source = dropTemplateCssComments(source, keepsComment, filename);
    if (filename === 'rapier-editor.js') source = packWelcomePictures(source);
    let tree = parse(source);
    const localNames = new Set([...names, ...reflectedNames([tree])]);
    const before = reflectedFunctions(tree, localNames), reserved = new Set([...localNames, ...factoryOwners, 'modules']), free = new Map();
    tree = null;
    for (const [name, fn] of before) {
      const refs = await freeNames(source.slice(fn.start, fn.end));
      free.set(name, new Set(refs));
      for (const ref of refs) reserved.add(ref);
    }
    tree = null;
    before.clear();
    let {code, ast} = ['rapier-shared.js', 'rapier-editor.js', 'rapier-loader.js'].includes(filename) || /^rapier-part-[a-z]+-shared\.js$/.test(filename)
      ? await compileProgram(source, localNames, format, options)
      : await minify(source, {
      compress: {reduce_vars: false, reduce_funcs: false, collapse_vars: false, inline: false, hoist_funs: false, hoist_vars: false, unused: false, keep_fnames: true, keep_classnames: true},
      mangle: {keep_classnames: true, reserved: [...reserved]},
      format: {...format, ast: true},
    });
    let kept = 0;
    ast.walk({_visit(node, descend) {
      const made = node.TYPE === 'Call' && node.expression.TYPE === 'Assign' && node.expression.right;
      if (made && ['Arrow', 'Function'].includes(made.TYPE)) { made.needs_parens = () => true; kept++; }
      if (descend) descend.call(node);
    }});
    if (kept) code = ast.print_to_string(format);
    new vm.Script(code, {filename});
    const after = reflectedFunctions(parse(code), localNames);
    for (const [name, refs] of free) {
      const fn = after.get(name);
      if (!fn) throw new Error(filename + ': serialized function disappeared: ' + name);
      for (const ref of await freeNames(code.slice(fn.start, fn.end))) if (!refs.has(ref))
        throw new Error(filename + ': serialized function acquired a free binding: ' + name + ' -> ' + ref);
    }
    return {code, map: symbolMap(ast, code, format)};
  };
  lean.symbols = maps;
  return lean;
}

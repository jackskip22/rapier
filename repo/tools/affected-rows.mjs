// SPDX-License-Identifier: AGPL-3.0-only
import {execFileSync} from 'node:child_process';
import {builtinModules} from 'node:module';
import {createHash} from 'node:crypto';
import {dirname, isAbsolute, relative, resolve, join, basename, extname} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import acorn from '../agent/vendor/acorn.mjs';

export const ALWAYS_ROWS = Object.freeze({
  'undo-record-admission': 'Admit exact source and history records before publication.',
  'security-invocation-finalizer': 'Close invocation authority after success, refusal and cancellation.',
  'worker-envelopes': 'Keep the worker protocol and retained document boundaries intact.',
});
const HERE = dirname(fileURLToPath(import.meta.url));
const VIRTUAL = '/__rapier_affected_snapshot__';
const UNKNOWN = Symbol('unknown');
const BUILTINS = new Set(builtinModules.map(name => name.replace(/^node:/, '')));
const CODE = /\.(?:mjs|cjs|js)$/;
const PURE_BUILTINS = new Set(['assert', 'assert/strict', 'events', 'path', 'path/posix', 'path/win32', 'querystring', 'url']);
const PURE_GLOBALS = new Set(['undefined', 'NaN', 'Infinity', 'Boolean', 'Number', 'String', 'BigInt', 'Symbol', 'JSON', 'RegExp',
  'Map', 'Set', 'WeakMap', 'WeakSet', 'ArrayBuffer', 'DataView', 'Int8Array', 'Uint8Array', 'Uint8ClampedArray',
  'Int16Array', 'Uint16Array', 'Int32Array', 'Uint32Array', 'Float32Array', 'Float64Array', 'BigInt64Array', 'BigUint64Array',
  'Promise', 'Error', 'TypeError', 'RangeError', 'ReferenceError', 'SyntaxError', 'URIError', 'EvalError', 'AggregateError',
  'parseInt', 'parseFloat', 'isNaN', 'isFinite', 'decodeURI', 'decodeURIComponent', 'encodeURI', 'encodeURIComponent', 'escape', 'unescape']);
const FS = new Set(['fs', 'fs/promises']);
const BYTE_READS = new Set(['readFile', 'readFileSync']);
const HOST_ENVIRONMENT = new Set(['RAPIER_WITNESS_LOCKED', 'RAPIER_WITNESS_LOCK', 'TMPDIR', 'TMP', 'TEMP']);
const INTRINSICS = new Set(['Object', 'Array', 'Reflect', 'URL', 'Date', 'Math']);
const GLOBAL_CAPABILITIES = new Set([...INTRINSICS, 'eval', 'Function', 'require', 'process', 'globalThis', 'global', 'window', 'self', 'fetch', 'performance', 'crypto', 'WebSocket', 'EventSource', 'XMLHttpRequest', 'localStorage', 'sessionStorage', 'indexedDB', 'caches', 'navigator', 'location', 'document', 'setTimeout', 'setInterval', 'setImmediate', 'requestAnimationFrame', 'WeakRef', 'FinalizationRegistry']);
const RUNTIME_GLOBALS = new Set([...Object.getOwnPropertyNames(globalThis), ...GLOBAL_CAPABILITIES]);
const CLOSED_SYNTAX = new Set(['Program', 'ImportDeclaration', 'ImportSpecifier', 'ImportDefaultSpecifier', 'ImportNamespaceSpecifier',
  'ExportNamedDeclaration', 'ExportDefaultDeclaration', 'ExportAllDeclaration', 'ExportSpecifier', 'VariableDeclaration', 'VariableDeclarator',
  'Identifier', 'Literal', 'ArrowFunctionExpression', 'BlockStatement', 'ReturnStatement', 'EmptyStatement',
  'BinaryExpression', 'LogicalExpression', 'ConditionalExpression', 'UnaryExpression']);
const CLOSED_GLOBALS = new Set(['undefined', 'NaN', 'Infinity']);
const MINT_HOST_SHA256 = '51e5aa8a5b072f84f66ed223cae5a5206c4500a0804a7f8ec3bdd2ab38425f16';
const MINT_METHODS = new Set(['pass', 'fail', 'inapplicable']);
function mintGrammar(module) {
  const declaration = module.tree.body.find(node => node.type === 'ExportDefaultDeclaration')?.declaration;
  if (declaration?.type !== 'ArrowFunctionExpression' || declaration.async || declaration.body.type === 'BlockStatement'
    || declaration.params.length !== 2 || declaration.params.some(node => node.type !== 'Identifier')) return null;
  const [page, mint] = declaration.params;
  if (page.name === mint.name || [page, mint].some(node => module.declarations.get(node.name) !== 1)) return null;
  const parents = new WeakMap(), admitted = new WeakSet();
  let closed = true;
  walk(declaration.body, (node, parent) => {
    if (parent) parents.set(node, parent);
    if (node.type !== 'Identifier' || !reference(node, parent)) return;
    if (node.name === page.name) closed = false;
    if (node.name !== mint.name) return;
    const call = parents.get(parent);
    if (parent?.type !== 'MemberExpression' || parent.object !== node || parent.computed || parent.optional
      || !MINT_METHODS.has(property(parent)) || call?.type !== 'CallExpression' || call.callee !== parent || call.optional
      || call.arguments.some(argument => argument.type !== 'Literal'
        || argument.value !== null && !['string', 'number', 'boolean'].includes(typeof argument.value))) closed = false;
    else { admitted.add(parent); admitted.add(call); }
  });
  return closed ? {declaration, admitted} : null;
}
const PROFILE_NAMES = ['reader', 'full'];
const unique = values => [...new Set(values)].sort();
const slash = path => path.split('\\').join('/');
const property = node => !node.computed ? node.property?.name : node.property?.type === 'Literal' ? node.property.value : null;
const builtin = (module, name = '*') => ({kind: 'builtin', module, name});
const equal = (a, b) => Object.is(a, b) || a !== null && b !== null && typeof a === 'object' && typeof b === 'object'
  && Object.keys(a).length === Object.keys(b).length && Object.keys(a).every(key => Object.hasOwn(b, key) && equal(a[key], b[key]));
function reference(node, parent) {
  if (!parent) return true;
  if (parent.type === 'MemberExpression' && parent.property === node && !parent.computed) return false;
  if (['Property', 'MethodDefinition', 'PropertyDefinition'].includes(parent.type) && parent.key === node && !parent.computed && !parent.shorthand) return false;
  return !parent.type.startsWith('Import') && !['MetaProperty', 'ExportSpecifier', 'LabeledStatement', 'BreakStatement', 'ContinueStatement'].includes(parent.type);
}

function git(root, args, options = {}) {
  return execFileSync('git', ['-C', root, ...args], {encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024, ...options});
}

function walk(node, visit, parent = null) {
  if (!node || typeof node.type !== 'string') return;
  visit(node, parent);
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) for (const child of value) walk(child, visit, node);
    else if (value && typeof value.type === 'string') walk(value, visit, node);
  }
}

function bindings(pattern, take) {
  if (!pattern) return;
  if (pattern.type === 'Identifier') take(pattern.name);
  else if (pattern.type === 'RestElement') bindings(pattern.argument, take);
  else if (pattern.type === 'AssignmentPattern') bindings(pattern.left, take);
  else if (pattern.type === 'ArrayPattern') for (const item of pattern.elements) bindings(item, take);
  else if (pattern.type === 'ObjectPattern') for (const item of pattern.properties) bindings(item.value || item.argument, take);
}

class Snapshot {
  constructor(repoRoot, revision, shared = {blobs: new Map(), asts: new Map()}) {
    this.repoRoot = resolve(repoRoot);
    this.worktree = git(this.repoRoot, ['rev-parse', '--show-toplevel']).trim();
    this.prefix = slash(relative(this.worktree, this.repoRoot));
    this.revision = git(this.repoRoot, ['rev-parse', '--verify', '--end-of-options', revision + '^{commit}']).trim();
    this.files = new Map(); this.sources = new Map(); this.modules = new Map(); this.errors = [];
    this.shared = shared;
    this.environment = new Set();
    for (const entry of git(this.repoRoot, ['ls-tree', '-rz', '--full-tree', this.revision]).split('\0')) {
      if (!entry) continue;
      const tab = entry.indexOf('\t'), [mode, type, hash] = entry.slice(0, tab).split(' ');
      this.files.set(entry.slice(tab + 1), {mode, type, hash});
    }
  }
  product(path) { return this.prefix ? this.prefix + '/' + path : path; }
  absolute(path) { return resolve(VIRTUAL, path); }
  relative(path) {
    const rel = slash(relative(VIRTUAL, path));
    if (!rel.startsWith('../') && rel !== '..' && !isAbsolute(rel)) return rel;
    const physical = slash(relative(this.worktree, path));
    return !physical.startsWith('../') && physical !== '..' && !isAbsolute(physical) ? physical : null;
  }
  prefetch(paths) {
    const candidates = unique(paths).filter(path => this.files.get(path)?.type === 'blob' && !this.sources.has(path));
    const wanted = [];
    for (const path of candidates) {
      const hash = this.files.get(path).hash;
      if (this.shared.blobs.has(hash)) this.sources.set(path, this.shared.blobs.get(hash));
      else wanted.push(path);
    }
    if (!wanted.length) return;
    const bytes = git(this.repoRoot, ['cat-file', '--batch'], {encoding: null, input: wanted.map(path => this.files.get(path).hash).join('\n') + '\n'});
    let at = 0;
    for (const path of wanted) {
      const end = bytes.indexOf(10, at), header = bytes.subarray(at, end).toString();
      if (header === this.files.get(path).hash + ' missing') { at = end + 1; continue; }
      const match = /^([a-f0-9]+) blob (\d+)$/.exec(header);
      if (!match || match[1] !== this.files.get(path).hash) throw new Error('Cannot read committed blob: ' + path);
      const length = Number(match[2]); at = end + 1;
      if (at + length >= bytes.length || bytes[at + length] !== 10) throw new Error('Incomplete committed blob: ' + path);
      const source = bytes.subarray(at, at + length).toString('utf8');
      this.sources.set(path, source); this.shared.blobs.set(match[1], source); at += length + 1;
    }
  }
  read(path) { this.prefetch([path]); return this.sources.get(path); }
  module(path) {
    if (this.modules.has(path)) return this.modules.get(path);
    const result = {path, dependencies: new Set([path]), imports: new Set(), opaque: new Set(), profiles: new Set(), bindings: new Map(), declarations: new Map(), mutated: new Set(), exports: new Map(), sensitive: new Set(), values: new WeakMap(), functions: [], iterators: new Map(), tree: null};
    this.modules.set(path, result);
    const file = this.files.get(path);
    if (!file || file.type !== 'blob' || file.mode === '120000') {
      this.errors.push('Unresolved module: ' + path); return result;
    }
    const sourceType = path.endsWith('.cjs') ? 'script' : 'module', parseKey = file.hash + ':' + sourceType;
    try {
      if (typeof this.read(path) !== 'string') throw new Error('Committed source blob is unavailable');
      if (this.shared.asts.has(parseKey)) result.tree = this.shared.asts.get(parseKey);
      else { result.tree = acorn.parse(this.read(path), {ecmaVersion: 'latest', sourceType, allowHashBang: true, locations: true}); this.shared.asts.set(parseKey, result.tree); }
    }
    catch (error) { this.errors.push('Unparseable module: ' + path + ': ' + error.message); return result; }
    const put = (name, value) => {
      result.declarations.set(name, (result.declarations.get(name) || 0) + 1);
      result.bindings.set(name, result.bindings.has(name) ? UNKNOWN : value);
    };
    const mutated = result.mutated;
    walk(result.tree, node => {
      if (node.type === 'ImportDeclaration') {
        const from = String(node.source.value), normalized = from.replace(/^node:/, '');
        for (const item of node.specifiers) put(item.local.name, {kind: 'import', from, name: item.type === 'ImportNamespaceSpecifier' ? '*' : item.type === 'ImportDefaultSpecifier' ? 'default' : item.imported.name || item.imported.value});
        if (FS.has(normalized)) for (const item of node.specifiers) result.sensitive.add(item.local.name);
        if (BUILTINS.has(normalized)) {
          if (!PURE_BUILTINS.has(normalized) && !FS.has(normalized)) result.opaque.add('Runtime capability: node:' + normalized);
          if (FS.has(normalized) && node.specifiers.some(item => item.type !== 'ImportSpecifier')) result.opaque.add('Filesystem namespace can escape static calls');
        } else this.import(result, from);
      } else if ((node.type === 'ExportNamedDeclaration' || node.type === 'ExportAllDeclaration') && node.source) {
        this.import(result, String(node.source.value));
        if (node.type === 'ExportAllDeclaration') result.exports.set('*', {from: node.source.value});
        for (const item of node.specifiers || []) result.exports.set(item.exported.name || item.exported.value, {from: node.source.value, name: item.local.name || item.local.value});
      } else if (node.type === 'VariableDeclaration') {
        for (const item of node.declarations) {
          if (item.id.type === 'Identifier') put(item.id.name, node.kind === 'const' ? item.init : UNKNOWN);
          else bindings(item.id, name => put(name, UNKNOWN));
        }
      } else if (/^(Function|ArrowFunction)/.test(node.type)) {
        result.functions.push(node);
        if (node.id) put(node.id.name, UNKNOWN);
        for (const parameter of node.params) bindings(parameter, name => put(name, UNKNOWN));
      } else if (node.type === 'CatchClause') bindings(node.param, name => put(name, UNKNOWN));
      else if (['ClassDeclaration', 'ClassExpression'].includes(node.type) && node.id) put(node.id.name, UNKNOWN);
      if (node.type === 'AssignmentExpression' || node.type === 'UpdateExpression') {
        let target = node.left || node.argument;
        while (target?.type === 'MemberExpression') target = target.object;
        bindings(target, name => mutated.add(name));
      }
      if (node.type === 'ExportNamedDeclaration' && !node.source) {
        for (const item of node.specifiers || []) result.exports.set(item.exported.name || item.exported.value, {name: item.local.name || item.local.value});
        for (const item of node.declaration?.declarations || []) bindings(item.id, name => result.exports.set(name, {name}));
      }
      if (node.type === 'ImportExpression' && node.source.type === 'Literal' && typeof node.source.value === 'string') this.import(result, node.source.value);
      if (node.type === 'CallExpression' && node.callee.type === 'MemberExpression' && ['map', 'forEach', 'flatMap', 'filter', 'find', 'some', 'every'].includes(property(node.callee))) {
        const callback = node.arguments[0];
        if (callback?.type === 'ArrowFunctionExpression' && callback.params[0]?.type === 'Identifier' && callback.params.length < 3)
          result.iterators.set(callback, {array: node.callee.object, parameter: callback.params[0].name});
      }
    });
    for (const name of mutated) if (result.bindings.has(name)) result.bindings.set(name, UNKNOWN);
    for (const name of result.declarations.keys()) if (RUNTIME_GLOBALS.has(name)) result.opaque.add('Lexical binding may hide an ambient global: ' + name);
    for (const name of result.sensitive) if (result.bindings.get(name) === UNKNOWN) result.opaque.add('Filesystem binding is shadowed or reassigned: ' + name);
    let directory = dirname(path);
    while (directory !== '.' && directory !== '/') { result.dependencies.add(slash(join(directory, 'package.json'))); directory = dirname(directory); }
    result.dependencies.add('package.json');
    return result;
  }
  import(module, specifier) {
    const name = specifier.replace(/^node:/, '');
    if (BUILTINS.has(name)) return null;
    if (!specifier.startsWith('./') && !specifier.startsWith('../') && !specifier.startsWith('file:')) {
      module.opaque.add('External or generated import'); return null;
    }
    let path;
    try { path = specifier.startsWith('file:') ? this.relative(fileURLToPath(specifier)) : this.relative(resolve(dirname(this.absolute(module.path)), specifier)); }
    catch { path = null; }
    if (!path) { module.opaque.add('Import escapes the checkout'); return null; }
    module.dependencies.add(path);
    if (path.split('/').includes('node_modules')) { module.opaque.add('Installed runtime dependency: ' + path); return null; }
    if (!this.files.has(path) || CODE.test(path)) module.imports.add(path);
    else if (!path.endsWith('.json')) module.opaque.add('Local module format has unresolved runtime effects: ' + path);
    return path;
  }
  value(module, node, active = new Set()) {
    if (!node || node === UNKNOWN) return UNKNOWN;
    if (module.values.has(node)) return module.values.get(node);
    module.values.set(node, UNKNOWN);
    const value = this.evaluate(module, node, active);
    module.values.set(node, value);
    return value;
  }
  evaluate(module, node, active) {
    if (node.kind === 'constant') return node.value;
    if (node.kind === 'import') {
      const name = node.from.replace(/^node:/, '');
      if (BUILTINS.has(name)) return builtin(name, node.name);
      if (node.name === '*') return UNKNOWN;
      const path = this.import(module, node.from);
      if (!path) return UNKNOWN;
      const imported = this.module(path), entry = imported.exports.get(node.name);
      if (!entry || entry.from) return UNKNOWN;
      return this.value(imported, {type: 'Identifier', name: entry.name}, active);
    }
    if (node.type === 'Literal') return typeof node.value === 'string' || typeof node.value === 'number' || typeof node.value === 'boolean' || node.value === null ? node.value : UNKNOWN;
    if (node.type === 'Identifier') {
      if (!module.bindings.has(node.name)) {
        if (node.name === 'undefined') return undefined;
        if (node.name === 'process') return builtin('process');
        if (node.name === '__dirname' && module.path.endsWith('.cjs')) return dirname(this.absolute(module.path));
        if (node.name === '__filename' && module.path.endsWith('.cjs')) return this.absolute(module.path);
      }
      const key = module.path + ':' + node.name;
      if (active.has(key)) return UNKNOWN;
      const next = new Set(active); next.add(key);
      return this.value(module, module.bindings.get(node.name), next);
    }
    if (node.type === 'AwaitExpression' || node.type === 'ChainExpression') return this.value(module, node.argument || node.expression, active);
    if (node.type === 'MemberExpression') {
      const key = property(node);
      if (node.object.type === 'MetaProperty' && node.object.meta.name === 'import' && key === 'url') return pathToFileURL(this.absolute(module.path)).href;
      const object = this.value(module, node.object, active);
      if (object?.kind === 'record' && Object.hasOwn(object.properties, key)) return object.properties[key];
      if (object?.kind === 'builtin' && object.module === 'process' && key === 'env') return builtin('environment');
      if (object?.kind === 'builtin' && object.module === 'environment' && typeof key === 'string') {
        this.environment.add(key); return HOST_ENVIRONMENT.has(key) ? UNKNOWN : process.env[key];
      }
      if (object?.kind === 'builtin') return builtin(object.module === 'fs' && key === 'promises' ? 'fs/promises' : object.module, key);
      if (object?.kind === 'url' && (key === 'href' || key === 'pathname')) return new URL(object.value)[key];
      return UNKNOWN;
    }
    if (node.type === 'BinaryExpression' && node.operator === '+') {
      const a = this.value(module, node.left, active), b = this.value(module, node.right, active);
      return a !== UNKNOWN && b !== UNKNOWN && ['string', 'number'].includes(typeof a) && ['string', 'number'].includes(typeof b) ? a + b : UNKNOWN;
    }
    if (node.type === 'TemplateLiteral') {
      let value = node.quasis[0].value.cooked;
      for (let index = 0; index < node.expressions.length; index++) {
        const expression = this.value(module, node.expressions[index], active);
        if (!['string', 'number', 'boolean'].includes(typeof expression)) return UNKNOWN;
        value += expression + node.quasis[index + 1].value.cooked;
      }
      return value;
    }
    if (node.type === 'ConditionalExpression') {
      const test = this.value(module, node.test, active);
      if (test !== UNKNOWN) return this.value(module, test ? node.consequent : node.alternate, active);
      const a = this.value(module, node.consequent, active), b = this.value(module, node.alternate, active);
      return equal(a, b) ? a : UNKNOWN;
    }
    if (node.type === 'LogicalExpression') {
      const left = this.value(module, node.left, active);
      if (left === UNKNOWN) return UNKNOWN;
      const right = node.operator === '??' ? left == null : node.operator === '||' ? !left : !!left;
      return right ? this.value(module, node.right, active) : left;
    }
    if (node.type === 'UnaryExpression' && node.operator === '!') {
      const argument = this.value(module, node.argument, active); return argument === UNKNOWN ? UNKNOWN : !argument;
    }
    if (node.type === 'NewExpression' && node.callee.type === 'Identifier' && node.callee.name === 'URL' && !module.bindings.has('URL')) {
      const args = node.arguments.map(arg => this.value(module, arg, active));
      if (args.some(arg => arg === UNKNOWN)) return UNKNOWN;
      try { return {kind: 'url', value: new URL(...args.map(arg => arg?.kind === 'url' ? arg.value : arg)).href}; } catch { return UNKNOWN; }
    }
    if (node.type === 'CallExpression') {
      const callee = this.value(module, node.callee, active), args = node.arguments.map(arg => this.value(module, arg, active));
      if (args.some(arg => arg === UNKNOWN)) return UNKNOWN;
      try {
        if (callee?.kind === 'builtin' && callee.module === 'process' && callee.name === 'cwd') return this.absolute(this.prefix);
        if (callee?.kind === 'builtin' && callee.module === 'path') {
          if (callee.name === 'resolve') return resolve(this.absolute(this.prefix), ...args);
          if (callee.name === 'join') return join(...args);
          if (callee.name === 'dirname') return dirname(...args);
          if (callee.name === 'basename') return basename(...args);
          if (callee.name === 'extname') return extname(...args);
        }
        if (callee?.kind === 'builtin' && callee.module === 'url' && callee.name === 'fileURLToPath') return fileURLToPath(args[0]?.kind === 'url' ? args[0].value : args[0]);
        if (callee?.kind === 'builtin' && callee.module === 'url' && callee.name === 'pathToFileURL') return {kind: 'url', value: pathToFileURL(args[0]).href};
      } catch { return UNKNOWN; }
    }
    return UNKNOWN;
  }
  runtimePath(module, value) {
    if (value?.kind === 'url') { try { value = fileURLToPath(value.value); } catch { return null; } }
    if (typeof value !== 'string') return null;
    return this.relative(resolve(this.absolute(this.prefix), value));
  }
  frozenValue(module, node, active = new Set()) {
    if (!node || active.has(node)) return UNKNOWN;
    const next = new Set(active); next.add(node);
    if (node.type === 'Identifier') return this.frozenValue(module, module.bindings.get(node.name), next);
    if (node.type === 'Literal') return this.value(module, node);
    if (node.type !== 'CallExpression' || node.callee.type !== 'MemberExpression' || property(node.callee) !== 'freeze'
      || node.callee.object.type !== 'Identifier' || node.callee.object.name !== 'Object' || module.bindings.has('Object') || node.arguments.length !== 1) return UNKNOWN;
    const value = node.arguments[0];
    if (value.type === 'ArrayExpression') {
      const items = value.elements.map(item => this.frozenValue(module, item, next));
      return items.includes(UNKNOWN) ? UNKNOWN : {kind: 'array', items};
    }
    if (value.type === 'ObjectExpression') {
      const properties = Object.create(null);
      for (const item of value.properties) {
        if (item.type !== 'Property' || item.computed || item.kind !== 'init' || item.method) return UNKNOWN;
        const data = this.frozenValue(module, item.value, next); if (data === UNKNOWN) return UNKNOWN;
        const key = item.key.name || item.key.value;
        if (key === '__proto__') return UNKNOWN;
        properties[key] = data;
      }
      return {kind: 'record', properties};
    }
    return UNKNOWN;
  }
  iterationPaths(module, expression) {
    if (!expression) return null;
    const owner = module.functions.filter(node => node.start <= expression.start && node.end >= expression.end).sort((a, b) => a.end - a.start - (b.end - b.start))[0];
    const iterator = module.iterators.get(owner); if (!iterator) return null;
    if (module.mutated.has(iterator.parameter) || module.declarations.get(iterator.parameter) !== 1) return null;
    const array = this.frozenValue(module, iterator.array); if (array?.kind !== 'array') return null;
    const paths = [];
    for (const item of array.items) {
      const copy = (node, parent = null) => {
        if (!node || typeof node !== 'object') return node;
        if (node.type === 'Identifier' && node.name === iterator.parameter && reference(node, parent)) return {kind: 'constant', value: item};
        if (Array.isArray(node)) return node.map(child => copy(child, parent));
        return Object.fromEntries(Object.entries(node).map(([key, value]) => [key, value && typeof value === 'object' ? copy(value, node) : value]));
      };
      const path = this.runtimePath(module, this.value(module, copy(expression)));
      if (path === null) return null;
      paths.push(path);
    }
    return unique(paths);
  }
  inspect(module) {
    if (module.inspected || !module.tree) return;
    module.inspected = true;
    const opaque = text => module.opaque.add(text);
    const intrinsicTarget = node => {
      let root = node;
      while (root?.type === 'MemberExpression') root = root.object;
      return root?.type === 'Identifier' && !module.bindings.has(root.name)
        || this.value(module, node)?.kind === 'builtin' || this.value(module, root)?.kind === 'builtin';
    };
    if (this.mintHostKnown === undefined) {
      const host = this.read(this.product('tools/witness-node.mjs'));
      this.mintHostKnown = typeof host === 'string' && createHash('sha256').update(host).digest('hex') === MINT_HOST_SHA256;
    }
    const mint = this.mintHostKnown && this.witnessEntries?.has(module.path) ? mintGrammar(module) : null;
    walk(module.tree, (node, parent) => {
      if (!CLOSED_SYNTAX.has(node.type) && !mint?.admitted.has(node)) opaque('Syntax outside closed execution subset');
      if (node.type === 'VariableDeclaration' && node.kind !== 'const') opaque('Mutable declaration outside closed execution subset');
      if (node.type === 'ArrowFunctionExpression' && node !== mint?.declaration && (node.async || node.params.length)) opaque('Function inputs outside closed execution subset');
      if (node.type === 'BinaryExpression' && !['===', '!=='].includes(node.operator)) opaque('Operator outside closed execution subset');
      if (node.type === 'UnaryExpression' && !['!', 'typeof', 'void'].includes(node.operator)) opaque('Operator outside closed execution subset');
      if (node.type === 'Identifier' && !module.bindings.has(node.name) && reference(node, parent) && !CLOSED_GLOBALS.has(node.name))
        opaque('Ambient name outside closed execution subset');
      if (node.type === 'ImportDeclaration' && BUILTINS.has(String(node.source.value).replace(/^node:/, '')))
        opaque('Native import outside closed execution subset');
      if ((node.type === 'AssignmentExpression' || node.type === 'UpdateExpression' || node.type === 'UnaryExpression' && node.operator === 'delete')
        && intrinsicTarget(node.left || node.argument)) opaque('Runtime intrinsic is modified at line ' + this.line(module, node));
      if (node.type === 'ImportExpression') {
        const value = this.value(module, node.source), path = value?.kind === 'url' ? value.value : value;
        if (typeof path === 'string') {
          this.import(module, path);
          const normalized = path.replace(/^node:/, '');
          if (BUILTINS.has(normalized) && !PURE_BUILTINS.has(normalized)) opaque('Dynamically imported runtime capability: ' + path);
        } else opaque('Computed import at line ' + this.line(module, node));
      }
      if (node.type === 'CallExpression' || node.type === 'NewExpression') {
        const callee = this.value(module, node.callee);
        if (callee?.kind === 'builtin' && (callee.module === 'crypto' && ['randomBytes', 'randomUUID', 'randomFill', 'randomFillSync', 'getRandomValues', 'generateKey', 'generateKeySync', 'generateKeyPair', 'generateKeyPairSync'].includes(callee.name)
          || callee.module === 'perf_hooks' && callee.name === 'now' || callee.module === 'process' && callee.name === 'hrtime')) opaque('Ambient clock or random input at line ' + this.line(module, node));
        if (node.callee.type === 'Identifier' && !module.bindings.has(node.callee.name) && (node.callee.name === 'fetch'
          || node.callee.name === 'Date' && (node.type === 'CallExpression' || !node.arguments.length))) opaque('Ambient network or clock input at line ' + this.line(module, node));
        if (node.callee.type === 'MemberExpression') {
          const object = node.callee.object, method = property(node.callee);
          if (['getRandomValues', 'randomUUID', 'generateKey'].includes(method)
            || object.type === 'Identifier' && !module.bindings.has(object.name) && (object.name === 'Math' && method === 'random'
              || ['Date', 'performance'].includes(object.name) && method === 'now')) opaque('Ambient clock or random input at line ' + this.line(module, node));
        }
        if (callee?.kind === 'builtin' && FS.has(callee.module)) {
          if (!BYTE_READS.has(callee.name)) opaque('Filesystem API observes metadata, directories or mutation effects: ' + callee.name);
          const path = this.runtimePath(module, this.value(module, node.arguments[0]));
          const paths = path === null ? this.iterationPaths(module, node.arguments[0]) : [path];
          if (paths === null) opaque('Computed filesystem input at line ' + this.line(module, node));
          else for (const path of paths) {
            module.dependencies.add(path);
            if (!this.files.has(path) || this.files.get(path)?.mode === '120000') opaque('Runtime input is generated, absent or a symbolic link: ' + path);
            if (['readdir', 'readdirSync', 'glob', 'globSync', 'opendir', 'opendirSync', 'watch', 'watchFile'].includes(callee.name)) opaque('Directory enumeration at line ' + this.line(module, node));
            if (CODE.test(path) && this.files.has(path)) module.imports.add(path);
            this.pages(module, path);
          }
        }
        if (node.callee.type === 'Identifier' && ['eval', 'Function', 'require'].includes(node.callee.name)) opaque('Dynamic code execution at line ' + this.line(module, node));
        if (node.callee.type === 'MemberExpression' && node.callee.object.type === 'Identifier' && node.callee.object.name === 'process' && ['chdir', 'getBuiltinModule', 'binding', 'dlopen'].includes(property(node.callee))) opaque('Process runtime capability at line ' + this.line(module, node));
        if (node.callee.type === 'MemberExpression' && ['assign', 'defineProperty', 'defineProperties', 'setPrototypeOf', 'set', 'deleteProperty'].includes(property(node.callee))
          && intrinsicTarget(node.arguments[0])) opaque('Runtime intrinsic mutation may escape at line ' + this.line(module, node));
      }
      if (node.type === 'Identifier') {
        if (!module.bindings.has(node.name) && reference(node, parent) && !GLOBAL_CAPABILITIES.has(node.name) && !PURE_GLOBALS.has(node.name)) {
          opaque('Unsupported unbound runtime name: ' + node.name + ' at line ' + this.line(module, node));
        }
        if (GLOBAL_CAPABILITIES.has(node.name) && !module.bindings.has(node.name) && reference(node, parent)) {
          const member = parent?.type === 'MemberExpression' && parent.object === node, key = member ? property(parent) : null;
          const queried = parent?.type === 'UnaryExpression' && parent.operator === 'typeof';
          const direct = ['CallExpression', 'NewExpression'].includes(parent?.type) && parent.callee === node;
          const safe = queried || node.name === 'process' && member && ['env', 'cwd'].includes(key)
            || ['Object', 'Array', 'URL', 'Math'].includes(node.name) && (member && key !== null && !['prototype', '__proto__'].includes(key) && !(node.name === 'Math' && key === 'random')
              || direct && ['Object', 'Array', 'URL'].includes(node.name))
            || node.name === 'Date' && (direct && parent.type === 'NewExpression' && parent.arguments.length > 0 && parent.arguments[0].type !== 'SpreadElement' || member && ['parse', 'UTC'].includes(key));
          if (!safe) opaque('Ambient or escaped global capability: ' + node.name + ' at line ' + this.line(module, node));
        }
        if (['eval', 'Function'].includes(node.name) && !module.bindings.has(node.name) && reference(node, parent)) opaque('Dynamic code capability at line ' + this.line(module, node));
        const binding = module.bindings.get(node.name);
        if (binding?.kind === 'import' && FS.has(binding.from.replace(/^node:/, ''))) {
          const imported = parent?.type?.startsWith('Import');
          const called = parent?.type === 'CallExpression' && parent.callee === node;
          if (!imported && !called) opaque('Filesystem binding escapes a direct call: ' + node.name);
        }
      }
      if (node.type === 'MemberExpression') {
        const key = property(node) ?? (node.computed ? this.value(module, node.property) : null);
        if (node.computed && key === UNKNOWN) opaque('Unresolved computed member lookup at line ' + this.line(module, node));
        const object = this.value(module, node.object);
        if (object?.kind === 'builtin' && object.module === 'environment') {
          if (typeof key === 'string') this.environment.add(key);
          if (typeof key !== 'string' || HOST_ENVIRONMENT.has(key)) opaque('Host-managed or computed environment input at line ' + this.line(module, node));
        }
        if (object?.kind === 'builtin' && object.module === 'process' && key === 'env'
          && !(parent?.type === 'MemberExpression' && parent.object === node)) opaque('Environment object escapes a direct lookup at line ' + this.line(module, node));
        if (['htmlPath', 'buildRoot', 'staticDir', 'staticRel', 'open', 'sibling'].includes(key)) for (const profile of PROFILE_NAMES) module.profiles.add(profile);
        if (['getPrototypeOf', 'getOwnPropertyDescriptor', 'getOwnPropertyDescriptors'].includes(key)) opaque('Runtime reflection can recover ambient capabilities at line ' + this.line(module, node));
        if (key === 'constructor' && !(parent?.type === 'MemberExpression' && parent.object === node && ['name', 'length'].includes(property(parent)))) opaque('Indirect code capability at line ' + this.line(module, node));
        if (key === '__proto__' || ['allocUnsafe', 'allocUnsafeSlow', 'createObjectURL'].includes(key)) opaque('Prototype, random identifier or uninitialized-memory capability at line ' + this.line(module, node));
        if (node.object.type === 'Identifier' && node.object.name === 'globalThis' && (['eval', 'Function', 'process'].includes(key) || node.computed && key === null)) opaque('Global runtime capability at line ' + this.line(module, node));
        if (node.object.type === 'Identifier' && node.object.name === 'process' && node.computed && key === null) opaque('Computed process capability at line ' + this.line(module, node));
      }
    });
  }
  line(module, node) { return node.loc?.start.line || 0; }
  pages(module, path) {
    const local = path.startsWith(this.prefix + '/') ? path.slice(this.prefix.length + 1) : path;
    if (local === 'rapier-reader.html') module.profiles.add('reader');
    else if (local === 'rapier.html' || local === 'dist/chatgpt/rapier-app.html') module.profiles.add('full');
    else if (local.startsWith('dist/')) for (const profile of PROFILE_NAMES) module.profiles.add(profile);
  }
  closure(path) {
    const seen = new Set(), dependencies = new Set(), opaque = new Set(), profiles = new Set(), queue = [path];
    while (queue.length) {
      this.prefetch(queue);
      const next = queue.pop();
      if (seen.has(next)) continue;
      seen.add(next);
      const module = this.module(next); this.inspect(module);
      for (const dependency of module.dependencies) dependencies.add(dependency);
      for (const detail of module.opaque) opaque.add(module.path + ': ' + detail);
      for (const profile of module.profiles) profiles.add(profile);
      queue.push(...module.imports);
    }
    return {dependencies, opaque, profiles};
  }
  registry() {
    const path = this.product('tools/verification.mjs'), module = this.module(path);
    const names = [];
    try {
      if (!module.tree) throw new Error('Cannot parse the retained registry');
      const declaration = module.tree.body.flatMap(node => node.declaration?.declarations || []).find(node => node.id?.name === 'VERIFICATION');
      if (declaration?.init?.type !== 'ObjectExpression') throw new Error('Registry is not a literal group object');
      for (const group of declaration.init.properties) {
        if (group.type !== 'Property' || group.computed || group.value.type !== 'ArrayExpression') throw new Error('Registry contains computed groups');
        for (const entry of group.value.elements) {
          if (entry?.type !== 'Literal' || typeof entry.value !== 'string' || !/^[a-z0-9-]+$/.test(entry.value)) throw new Error('Registry contains a computed row');
          names.push(entry.value);
        }
      }
      if (!names.length || new Set(names).size !== names.length) throw new Error('Registry is empty or repeats a row');
    } catch (error) {
      this.errors.push('Unknown registry: ' + error.message);
      const prefix = this.product('tools/witnesses/');
      for (const file of this.files.keys()) if (file.startsWith(prefix) && /^[a-z0-9-]+\.mjs$/.test(file.slice(prefix.length))) names.push(file.slice(prefix.length, -4));
    }
    const retained = unique(names);
    this.witnessEntries = new Set(retained.map(name => this.product('tools/witnesses/' + name + '.mjs')));
    return retained;
  }
}

export async function affectedRows({repoRoot = resolve(HERE, '..'), base, head, knownFailures = []} = {}) {
  if (typeof base !== 'string' || !base || typeof head !== 'string' || !head) throw new TypeError('affectedRows requires base and head revisions');
  const shared = {blobs: new Map(), asts: new Map()};
  let after = new Snapshot(repoRoot, head, shared), before, baseError = null;
  try { before = new Snapshot(repoRoot, base, shared); }
  catch (error) { before = after; baseError = 'Unknown base revision: ' + String(error.message).split('\n')[0]; }
  if (before.revision === after.revision) after = before;
  before.prefetch([...before.files.keys()].filter(path => path.startsWith(before.product('')) && CODE.test(path)));
  if (after !== before) after.prefetch([...after.files.keys()].filter(path => path.startsWith(after.product('')) && CODE.test(path)));
  const changedFiles = unique([...before.files.keys(), ...after.files.keys()].filter(path => {
    const a = before.files.get(path), b = after.files.get(path);
    return a?.hash !== b?.hash || a?.mode !== b?.mode;
  }));
  const names = after.registry(), prior = new Set(before.registry()), rows = [], covered = new Set();
  const registry = after.product('tools/verification.mjs');
  const common = ['tools/witness-node.mjs', 'tools/witness-node-meta.mjs', 'tools/affected-rows.mjs', 'agent/vendor/acorn.mjs', 'tools/toolchain.json'].map(path => after.product(path));
  const globalReasons = [];
  if (baseError) globalReasons.push(baseError);
  if (changedFiles.includes(registry)) globalReasons.push('Retained registry changed');
  for (const path of changedFiles) if (common.includes(path) || /(?:^|\/)(?:package(?:-lock)?\.json|npm-shrinkwrap\.json|\.npmrc|\.gitattributes)$/.test(path)) globalReasons.push('Shared verification or module-resolution input changed: ' + path);
  for (const name of names) {
    const entry = after.product('tools/witnesses/' + name + '.mjs');
    const current = after.closure(entry), previous = prior.has(name) ? before.closure(entry) : null;
    const dependencies = unique([...current.dependencies, ...previous?.dependencies || [], registry, ...common]);
    for (const path of dependencies) covered.add(path);
    const uncertainty = unique([...current.opaque, ...previous?.opaque || []]);
    const profiles = unique([...current.profiles, ...previous?.profiles || [], ...uncertainty.length ? PROFILE_NAMES : []]);
    const reasons = [];
    if (ALWAYS_ROWS[name]) reasons.push('Always: ' + ALWAYS_ROWS[name]);
    if (!prior.has(name)) reasons.push('New retained row');
    if (knownFailures.includes(name)) reasons.push('Previous full verification did not pass this row');
    const changed = changedFiles.filter(path => dependencies.includes(path));
    for (const path of changed) reasons.push('Observed input changed: ' + path);
    if (uncertainty.length) reasons.push('Open runtime input: ' + uncertainty[0]);
    if (changedFiles.length && profiles.length) reasons.push('Built-page inputs require current build receipts');
    rows.push({name, selected: reasons.length > 0, reasons, dependencies, profiles, uncertainty});
  }
  for (const path of changedFiles) if (!covered.has(path)) globalReasons.push('Unknown changed input: ' + path);
  globalReasons.push(...before.errors.map(error => 'Base: ' + error), ...after.errors.map(error => 'Head: ' + error));
  if (globalReasons.length) for (const row of rows) { row.selected = true; row.reasons.push('Full registry: ' + globalReasons[0]); }
  for (const row of rows) if (!row.selected) row.reasons.push('Both committed dependency graphs are unchanged');
  return {
    schema: 'rapier-affected-rows/1', base: baseError ? null : before.revision, head: after.revision, changedFiles,
    selected: rows.filter(row => row.selected).map(row => row.name), skipped: rows.filter(row => !row.selected).map(row => row.name),
    always: Object.fromEntries(Object.entries(ALWAYS_ROWS).filter(([name]) => names.includes(name))),
    conservative: globalReasons.length > 0, uncertainties: unique(globalReasons), rows,
    environment: Object.fromEntries(unique([...before.environment, ...after.environment]).map(name => [name,
      process.env[name] === undefined ? null : createHash('sha256').update(process.env[name]).digest('hex')])),
  };
}

async function main() {
  const args = process.argv.slice(2), json = args.includes('--json'), positional = args.filter(arg => arg !== '--json');
  if (positional.length !== 2 || positional.some(arg => arg.startsWith('--'))) throw new Error('Usage: node tools/affected-rows.mjs <base> <head> [--json]');
  const result = await affectedRows({base: positional[0], head: positional[1]});
  console.log(json ? JSON.stringify(result, null, 2) : result.selected.join('\n'));
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) main().catch(error => { console.error('ERROR', error.stack || error); process.exitCode = 1; });

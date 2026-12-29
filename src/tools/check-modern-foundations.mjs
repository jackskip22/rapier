// SPDX-License-Identifier: AGPL-3.0-only
import {existsSync} from 'node:fs';
import {readFile, readdir} from 'node:fs/promises';
import {resolve, dirname, join, relative, isAbsolute} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {locationAt, parseAuto} from './parse-cache.mjs';
import {cachedCodeIdentity, cachedStep, keepStep, readGateText, runtimeIdentity, sha256, stepKey} from './build-cache.mjs';
import {runWorkerPool} from './build-worker.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const NAMED_HELPERS = /^(?:_classCallCheck|_createClass|_defineProperty|_inherits(?:Loose)?|_asyncToGenerator|_createForOfIteratorHelper(?:Loose)?|_toConsumableArray|_slicedToArray|_objectSpread\d*|_objectWithoutProperties(?:Loose)?|_classPrivateField(?:Get|Set|InitSpec)\d*|_classPrivateMethodInitSpec|_assertClassBrand|_checkPrivateRedeclaration|__assign|__awaiter|__generator|__extends|__read|__values|__spread(?:Array|Arrays|Values|Props)?|__classPrivateField(?:Get|Set|In)|__private(?:Add|Get|Set|Method)|__publicField|__defNormalProp|__accessCheck|__async(?:Generator)?|__forAwait|regeneratorRuntime)$/;
const BUILT_INS = new Set(['Object', 'Array', 'String', 'Number', 'Boolean', 'Function', 'Symbol', 'Promise', 'Map', 'Set', 'WeakMap', 'WeakSet', 'Reflect', 'Math', 'JSON', 'RegExp', 'Date']);
const STANDARD_METHODS = new Set(['assign', 'hasOwn', 'entries', 'values', 'keys', 'fromEntries', 'getOwnPropertyDescriptors', 'isArray', 'from', 'of', 'forEach', 'map', 'filter', 'every', 'some', 'reduce', 'reduceRight', 'indexOf', 'lastIndexOf', 'includes', 'find', 'findIndex', 'findLast', 'findLastIndex', 'flat', 'flatMap', 'at', 'toSorted', 'toReversed', 'toSpliced', 'with', 'codePointAt', 'fromCodePoint', 'startsWith', 'endsWith', 'repeat', 'padStart', 'padEnd', 'trim', 'trimStart', 'trimEnd', 'replaceAll', 'bind', 'finally', 'allSettled', 'any', 'withResolvers', 'isFinite', 'isNaN', 'isInteger', 'isSafeInteger', 'sign', 'trunc', 'imul', 'fround', 'clz32', 'matchAll']);
const RUNTIME_IMPORTS = /^(?:core-js(?:-pure)?|regenerator-runtime|tslib)(?:\/|$)|^@babel\/runtime(?:-corejs[23])?\/(?:helpers|regenerator)(?:\/|$)/;
const NATIVE_GLOBALS = new Set([...BUILT_INS, 'ImageData', 'TextEncoder', 'TextDecoder', 'URL', 'URLSearchParams', 'AbortController', 'AbortSignal', 'queueMicrotask', 'structuredClone']);
const RUNTIME_DIRECTORIES = ['agent', 'bench', 'draw', 'editor', 'images', 'interchange', 'jxl', 'kernel', 'kit', 'layout', 'math', 'notes', 'presets', 'reader', 'security', 'shell', 'spec', 'workspace'];
const RUNTIME_ENTRY_POINTS = ['tools/startup-release.js', 'tools/startup-rescue.js', 'tools/runtime-loader.js',
  'tools/text-pack.mjs', 'tools/packed-header.mjs', 'tools/base124.mjs',
  'packages/rapier-embed/contract.mjs', 'skills/rapier-html/wrap.mjs', 'skills/rapier-html/return-address.mjs'];
const SKIP_DIRECTORIES = new Set(['node_modules', 'test', 'tests', 'examples']);
const FUNCTION_TYPES = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);
const property = node => node?.type === 'MemberExpression' ? node.computed ? node.property.value : node.property.name : null;
const identifier = (node, name) => node?.type === 'Identifier' && node.name === name;
const member = (node, owner, name) => property(node) === name && identifier(node.object, owner);
const staticText = node => node?.type === 'Literal' && typeof node.value === 'string' ? node.value
  : node?.type === 'TemplateLiteral' && node.expressions.length === 0 ? node.quasis[0].value.cooked : null;
const descend = (node, visit) => {
  const pending = [node];
  while (pending.length) {
    const current = pending.pop();
    visit(current);
    for (const key in current) {
      if (key === 'loc' || key === 'range' || key === 'start' || key === 'end' || key === 'type') continue;
      const value = current[key];
      if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i++) {
          const child = value[i];
          if (child && typeof child.type === 'string') pending.push(child);
        }
      } else if (value && typeof value.type === 'string') pending.push(value);
    }
  }
};

export function scanModernSource(source, path = '<source>') {
  let tree;
  const preferred = path.endsWith('.mjs') ? 'module' : 'script';
  const cache = !path.startsWith('plugin:');
  try { tree = parseAuto(source, preferred, {cache}).tree; }
  catch (parseError) {
    return {path, bytes: Buffer.byteLength(source), classes: 0, fields: 0, findings: [{path, line: parseError.loc?.line || 1, kind: 'syntax', detail: parseError.message}]};
  }
  const nodes = [], strings = new Map(), aliases = new Map([['defineProperty', new Set()], ['defineProperties', new Set()]]);
  descend(tree, node => nodes.push(node));
  for (const node of nodes) if (node.type === 'VariableDeclarator' && node.id.type === 'Identifier') {
    if (staticText(node.init) !== null) strings.set(node.id.name, staticText(node.init));
    for (const [name, names] of aliases) if (member(node.init, 'Object', name)) names.add(node.id.name);
  }
  const calls = (node, name) => node.type === 'CallExpression' &&
    (member(node.callee, 'Object', name) || node.callee.type === 'Identifier' && aliases.get(name).has(node.callee.name));
  const findings = [], seen = new Set();
  const report = (node, kind, detail) => {
    const key = kind + ':' + node.start;
    if (!seen.has(key)) { seen.add(key); const loc = locationAt(source, node.start); findings.push({path, line: loc.line, column: loc.column + 1, kind, detail}); }
  };
  for (const node of nodes) {
    const imported = ['ImportDeclaration', 'ExportNamedDeclaration', 'ExportAllDeclaration', 'ImportExpression'].includes(node.type) ? staticText(node.source)
      : node.type === 'CallExpression' && identifier(node.callee, 'require') ? staticText(node.arguments[0]) : null;
    if (imported && RUNTIME_IMPORTS.test(imported)) report(node, 'compatibility-import', imported);
    if ((node.type === 'FunctionDeclaration' || node.type === 'VariableDeclarator') && NAMED_HELPERS.test(node.id?.name || ''))
      report(node, 'transpiler-helper', node.id.name);
    if (node.type === 'Identifier' && node.name === 'regeneratorRuntime') report(node, 'generator-runtime', 'regeneratorRuntime');
    if (node.type === 'ThrowStatement') {
      const message = staticText(node.argument?.arguments?.[0]);
      if (message && /^(?:Generator is already running\.?$|Cannot call a class as a function$|Invalid attempt to (?:destructure|iterate|spread)\b)/.test(message))
        report(node, 'transpiler-runtime', message.split('\n')[0]);
    }
    if (node.type === 'MemberExpression' && node.computed &&
        (staticText(node.property) ?? strings.get(node.property.name)) === '__core-js_shared__')
      report(node, 'polyfill-runtime', '__core-js_shared__');
    if (node.type === 'LogicalExpression' && node.operator === '||' && node.left.type === 'MemberExpression' &&
        BUILT_INS.has(node.left.object?.name) &&
        (FUNCTION_TYPES.has(node.right.type) || node.right.type === 'AssignmentExpression'))
      report(node, 'intrinsic-fallback', node.left.object.name + '.' + property(node.left));
    if (node.type === 'AssignmentExpression' && node.left.type === 'MemberExpression') {
      let target = node.left;
      while (target.object?.type === 'MemberExpression') target = target.object;
      if (BUILT_INS.has(target.object?.name) && STANDARD_METHODS.has(property(node.left)))
        report(node, 'intrinsic-patch', 'assignment to ' + target.object.name + '.' + property(node.left));
      if (['globalThis', 'window', 'self'].includes(node.left.object?.name) && NATIVE_GLOBALS.has(property(node.left)))
        report(node, 'native-global-patch', 'assignment to ' + node.left.object.name + '.' + property(node.left));
    }
    if (calls(node, 'defineProperty') && STANDARD_METHODS.has(staticText(node.arguments[1]))) {
      const target = node.arguments[0], owner = property(target) === 'prototype' ? target.object?.name : target?.name;
      if (BUILT_INS.has(owner)) report(node, 'intrinsic-patch', 'defineProperty on ' + owner + '.' + staticText(node.arguments[1]));
    }
    if (calls(node, 'defineProperties') && property(node.arguments[0]) === 'prototype' && node.arguments[1]?.type === 'Identifier') {
      const descriptors = node.arguments[1].name;
      const writesGetter = nodes.some(item => item.type === 'AssignmentExpression' && ['get', 'set'].includes(property(item.left)) &&
        item.left.object?.type === 'MemberExpression' && identifier(item.left.object.object, descriptors) && FUNCTION_TYPES.has(item.right.type));
      if (writesGetter) report(node, 'downlevel-accessors', 'getter/setter descriptors installed on a constructor prototype');
    }
    if (!FUNCTION_TYPES.has(node.type) || node.params.length < 2 || node.end - node.start > 4000) continue;
    const ids = new Set(node.params.filter(param => param.type === 'Identifier').map(param => param.name));
    const inside = [];
    descend(node.body, item => inside.push(item));
    const promiseFallback = inside.some(item => item.type === 'LogicalExpression' && item.operator === '||' &&
      item.right.type === 'AssignmentExpression' && identifier(item.right.right, 'Promise'));
    if (promiseFallback && ['next', 'throw', 'done', 'value'].every(name => inside.some(item => property(item) === name)))
      report(node, 'downlevel-async', 'Promise-driven generator async helper');
    if (node.end - node.start > 1600) continue;
    for (const test of inside.filter(item => item.type === 'BinaryExpression' && item.operator === 'in' &&
      ids.has(item.left.type === 'AssignmentExpression' ? item.left.left.name : item.left.name) && ids.has(item.right.name))) {
      const key = test.left.type === 'AssignmentExpression' ? test.left.left.name : test.left.name, receiver = test.right.name;
      const assignment = inside.some(item => item.type === 'AssignmentExpression' && item.left.type === 'MemberExpression' && item.left.computed &&
        identifier(item.left.object, receiver) && identifier(item.left.property, key));
      const descriptor = inside.some(item => calls(item, 'defineProperty') && identifier(item.arguments[0], receiver) &&
        identifier(item.arguments[1], key) && item.arguments[2]?.type === 'ObjectExpression' &&
        ['enumerable', 'configurable', 'writable', 'value'].every(name => item.arguments[2].properties.some(row => (row.key?.name ?? row.key?.value) === name)));
      if (assignment && descriptor) report(node, 'downlevel-fields', 'per-field defineProperty helper');
    }
  }
  return {path, bytes: Buffer.byteLength(source), sha256: createHash('sha256').update(source).digest('hex'),
    classes: nodes.filter(node => node.type === 'ClassDeclaration' || node.type === 'ClassExpression').length,
    fields: nodes.filter(node => node.type === 'PropertyDefinition').length,
    findings: findings.sort((a, b) => a.line - b.line || a.column - b.column || a.kind.localeCompare(b.kind))};
}

export function assertModernSources(sources) {
  const files = sources.map(({path, source}) => scanModernSource(source, path));
  const findings = files.flatMap(file => file.findings);
  if (findings.length) throw new Error('Modern JavaScript foundations: ' + findings.map(row => row.path + ':' + row.line + ' ' + row.kind + ' (' + row.detail + ')').join('; '));
  return files;
}

export async function checkModernFoundations({root = ROOT} = {}) {
  const [tool, runtime] = await Promise.all([cachedCodeIdentity([import.meta.url]), runtimeIdentity()]);
  const paths = [];
  async function visit(directory) {
    for (const entry of await readdir(resolve(root, directory), {withFileTypes: true})) {
      if (entry.isDirectory()) { if (!SKIP_DIRECTORIES.has(entry.name) && directory + '/' + entry.name !== 'shell/vendor/source') await visit(directory + '/' + entry.name); }
      else if (/\.(?:mjs|cjs|js)$/.test(entry.name) && !/\.(?:test|spec)\.[cm]?js$/.test(entry.name)) paths.push(directory + '/' + entry.name);
    }
  }
  for (const directory of RUNTIME_DIRECTORIES) if (existsSync(resolve(root, directory))) await visit(directory);
  const runtimeEntries = new Set(), pending = [...RUNTIME_ENTRY_POINTS];
  const entrySources = new Map();
  while (pending.length) {
    const path = pending.pop();
    if (runtimeEntries.has(path)) continue;
    runtimeEntries.add(path);
    const {text: source, hash: sourceHash} = await readGateText(resolve(root, path));
    entrySources.set(path, {source, hash: sourceHash});
    const impKey = stepKey('modern-imports', {tool, runtime, path, source: sourceHash});
    let deps = await cachedStep(impKey, Array.isArray);
    if (!deps) {
      const found = [];
      const tree = parseAuto(source, path.endsWith('.mjs') ? 'module' : 'script').tree;
      descend(tree, node => {
        if (!['ImportDeclaration', 'ExportNamedDeclaration', 'ExportAllDeclaration', 'ImportExpression'].includes(node.type)) return;
        const specifier = staticText(node.source);
        if (!specifier?.startsWith('.')) return;
        const dependency = relative(root, resolve(root, dirname(path), specifier));
        if (dependency.startsWith('../') || isAbsolute(dependency)) throw new Error('A runtime import leaves the repository: ' + path + ' -> ' + specifier);
        found.push(dependency);
      });
      deps = found;
      await keepStep(impKey, deps);
    }
    for (const dependency of deps) pending.push(dependency);
  }
  paths.push(...runtimeEntries);
  const sortedPaths = [...new Set(paths)].sort();
  const sourceRows = await Promise.all(sortedPaths.map(async path => {
    const cached = entrySources.get(path);
    if (cached) return {path, source: cached.source, hash: cached.hash};
    const {text: source, hash} = await readGateText(resolve(root, path));
    return {path, source, hash};
  }));
  const {pluginPackFiles, readPluginFile} = await import('./stage-plugin-pack.mjs');
  const inventory = await pluginPackFiles({root});
  const executable = inventory.filter(file => /\.[cm]?js$/.test(new URL(file.url).pathname));
  const pluginRows = [];
  for (const resource of executable) {
    let bytes, remote = false;
    try { ({bytes} = await readPluginFile(resource, resource.path ? null : join(root, 'dist/plugin-cache', resource.id))); }
    catch (cause) {
      if (!resource.path || !/local source is not the pinned file/.test(cause?.message)) throw new Error('Modern foundation resource could not be verified: ' + resource.id + ' (' + resource.url + ')', {cause});
      try { ({bytes} = await readPluginFile({...resource, path: null}, join(root, 'dist/plugin-cache', resource.id))); remote = true; }
      catch (again) { throw new Error('Modern foundation resource could not be verified: ' + resource.id + ' (' + resource.url + ')', {cause: again}); }
    }
    const source = new TextDecoder('utf-8', {fatal: true}).decode(bytes);
    if (!Buffer.from(source).equals(bytes)) throw new Error('An executable plug-in is not exact UTF-8: ' + resource.id);
    const localRel = !remote && resource.path ? relative(root, resolve(resource.path)).replaceAll('\\', '/') : null;
    pluginRows.push({resource, remote, localRel, source, bytesLength: bytes.length, hash: sha256(bytes)});
  }
  const runtimeEntryClosure = [...runtimeEntries].sort();
  const resourceInventory = {total: inventory.length, javascript: executable.length, nonJavaScript: inventory.length - executable.length};
  const wholeKey = stepKey('modern-foundations', {
    tool, runtime, runtimeEntryClosure, resourceInventory,
    files: sourceRows.map(row => [row.path, row.hash]),
    plugins: pluginRows.map(row => [row.resource.id, row.resource.url, row.resource.sri, row.bytesLength, row.hash, row.remote, row.localRel]),
  });
  const wholeHit = await cachedStep(wholeKey, value => value && typeof value.ok === 'boolean' && Array.isArray(value.files) && Array.isArray(value.findings));
  if (wholeHit) return wholeHit;

  const fileLookups = await Promise.all(sourceRows.map(async ({path, source, hash}) => {
    const fileKey = stepKey('modern-file', {tool, runtime, path, source: hash});
    const scanned = await cachedStep(fileKey, value => value && value.path === path && Array.isArray(value.findings));
    return {path, source, fileKey, scanned};
  }));
  const fileMisses = fileLookups.filter(row => !row.scanned);
  if (fileMisses.length >= 2) {
    const results = await runWorkerPool('modern-scan', fileMisses.map(row => ({source: row.source, path: row.path})));
    await Promise.all(fileMisses.map(async (row, i) => {
      row.scanned = results[i];
      await keepStep(row.fileKey, row.scanned);
    }));
  } else {
    for (const row of fileMisses) {
      row.scanned = scanModernSource(row.source, row.path);
      await keepStep(row.fileKey, row.scanned);
    }
  }
  const files = fileLookups.map(row => row.scanned);
  const byPath = new Map(files.map(file => [resolve(root, file.path), file]));
  const pluginLookups = await Promise.all(pluginRows.map(async row => {
    const {resource, remote, source, bytesLength, hash} = row;
    let scanned = !remote && resource.path && byPath.get(resolve(resource.path));
    if (scanned) {
      if (scanned.sha256 !== hash)
        throw new Error('A foundation changed during the scan: ' + resource.path);
      return {resource, bytesLength, scanned, fromLocal: true, pluginKey: null, pluginPath: null, source};
    }
    const pluginPath = 'plugin:' + resource.id;
    const pluginKey = stepKey('modern-file', {tool, runtime, path: pluginPath, source: hash});
    scanned = await cachedStep(pluginKey, value => value && value.path === pluginPath && Array.isArray(value.findings));
    return {resource, bytesLength, scanned, fromLocal: false, pluginKey, pluginPath, source};
  }));
  const pluginMisses = pluginLookups.filter(row => !row.scanned);
  if (pluginMisses.length >= 2) {
    const results = await runWorkerPool('modern-scan', pluginMisses.map(row => ({source: row.source, path: row.pluginPath})));
    await Promise.all(pluginMisses.map(async (row, i) => {
      row.scanned = results[i];
      await keepStep(row.pluginKey, row.scanned);
    }));
  } else {
    for (const row of pluginMisses) {
      row.scanned = scanModernSource(row.source, row.pluginPath);
      await keepStep(row.pluginKey, row.scanned);
    }
  }
  const plugins = [];
  for (const row of pluginLookups) {
    if (!row.fromLocal) files.push(row.scanned);
    plugins.push({id: row.resource.id, url: row.resource.url, bytes: row.bytesLength, sri: row.resource.sri,
      sha256: row.scanned.sha256, scannedPath: row.scanned.path});
  }
  const findings = files.flatMap(file => file.findings);
  const report = {ok: findings.length === 0, files, plugins, runtimeEntryClosure, resourceInventory, findings};
  await keepStep(wholeKey, report);
  return report;
}

export async function assertModernFoundations(root = ROOT) {
  const report = await checkModernFoundations({root});
  if (!report.ok) throw new Error('Modern JavaScript foundations: ' + report.findings.map(row =>
    row.path + ':' + row.line + ' ' + row.kind + ' (' + row.detail + ')').join('; '));
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2), json = args.includes('--json'), named = args.filter(arg => arg !== '--json');
  const report = named.length ? {files: await Promise.all(named.map(async path => scanModernSource(await readFile(path, 'utf8'), path)))}
    : await checkModernFoundations();
  if (named.length) { report.findings = report.files.flatMap(file => file.findings); report.ok = report.findings.length === 0; }
  if (json) console.log(JSON.stringify(report, null, 2));
  else {
    for (const row of report.findings) console.error(row.path + ':' + row.line + ' ' + row.kind + ': ' + row.detail);
    console.log('Modern foundations: ' + report.files.length + ' files, ' + report.findings.length + ' refusals');
  }
  process.exitCode = report.ok ? 0 : 1;
}

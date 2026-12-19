// SPDX-License-Identifier: AGPL-3.0-only
import {parseModuleAst} from './jxl-parse-cache.mjs';
import {lexicalBindings} from './jxl-kernel-bindings.mjs';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

function walk(node, visit, parent = null) {
  if (!node || typeof node.type !== 'string') return;
  if (visit(node, parent) === false) return;
  for (const key in node) {
    if (key === 'type' || key === 'start' || key === 'end' || key === 'loc' || key === 'range' || key === 'parent') continue;
    const value = node[key];
    if (!value || typeof value !== 'object') continue;
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) {
        const child = value[i];
        if (child && typeof child.type === 'string') walk(child, visit, node);
      }
    } else if (typeof value.type === 'string') walk(value, visit, node);
  }
}
const SKIP_ID_PARENT = new Set(['ImportSpecifier', 'ImportDefaultSpecifier', 'ImportNamespaceSpecifier', 'LabeledStatement', 'BreakStatement', 'ContinueStatement']);
const INSTANCE = /^(simd|engine|kernel|k|backend|exports)\d*$/;
const onInstance = (n, names, instance = instanceLike) => n.type === 'MemberExpression' && !n.computed && n.property.type === 'Identifier' && names.has(n.property.name) &&
  instance(n.object);
const instanceLike = (n) => n?.type === 'Identifier' && INSTANCE.test(n.name) ||
  n?.type === 'MemberExpression' && !n.computed && /^(simd|exports|k)$/.test(n.property.name);
const accessed = (n, names, instance = instanceLike) => onInstance(n, names, instance) ? [n.property.name]
  : n.type === 'VariableDeclarator' && n.id.type === 'ObjectPattern' && instance(n.init)
    ? n.id.properties.filter(p => p.type === 'Property' && !p.computed && names.has(p.key.name)).map(p => p.key.name) : [];
const isHooks = node => node?.type === 'Identifier' && /^kernelHooks\d*$/.test(node.name);
const hookAssignment = n => n?.type === 'AssignmentExpression' && n.left.type === 'MemberExpression' && isHooks(n.left.object);

function moduleOrigins(ast) {
  const {binding} = lexicalBindings(ast);
  const loader = b => b && !b.written && !b.values.length && b.declarations.some(node =>
    node.type === 'ImportSpecifier' && (node.imported.name ?? node.imported.value) === 'wasmModule' ||
    node.type === 'FunctionDeclaration' && b.scope.kind === 'program' && /^wasmModule\d*$/.test(node.id.name));
  const cache = new Map();
  const origin = (node, seen = new Set()) => {
    if (!node) return null;
    if (node.type === 'Identifier') {
      const b = binding(node);
      if (!b || b.unknown || b.values.length !== 1 || seen.has(b)) return null;
      if (cache.has(b)) return cache.get(b);
      const next = new Set(seen); next.add(b);
      const held = b.values[0]; let value = origin(held.value, next);
      for (const part of held.path) value = part === 'exports' && value?.kind === 'instance' ? {kind: 'exports', family: value.family} : null;
      if (b.written && value) value = {...value, family: null};
      cache.set(b, value); return value;
    }
    if (node.type === 'CallExpression' && node.callee.type === 'Identifier') {
      const b = binding(node.callee), name = node.arguments[0];
      if ((b ? loader(b) : /^wasmModule\d*$/.test(node.callee.name)) && name?.type === 'Literal' && typeof name.value === 'string')
        return {kind: 'module', family: name.value};
    }
    if (node.type === 'NewExpression' && node.callee.type === 'MemberExpression' && !node.callee.computed &&
        node.callee.object.type === 'Identifier' && node.callee.object.name === 'WebAssembly' && !binding(node.callee.object) && node.callee.property.name === 'Instance') {
      const value = origin(node.arguments[0], seen);
      return {kind: 'instance', family: value?.kind === 'module' ? value.family : null};
    }
    if (node.type === 'MemberExpression' && !node.computed && node.property.name === 'exports') {
      const value = origin(node.object, seen);
      if (value?.kind === 'instance') return {kind: 'exports', family: value.family};
    }
    return null;
  };
  return origin;
}

const isFunction = node => /Function/.test(node?.type ?? '') || node?.type === 'ConditionalExpression' &&
  [node.consequent, node.alternate].every(branch => isFunction(branch) || branch.type === 'Literal' || branch.type === 'Identifier' && branch.name === 'undefined');

let cachedText = null, cachedParsed = null;
function parseBundle(text, needOrigin) {
  if (text !== cachedText) {
    const ast = parseModuleAst(text);
    let factory = null;
    walk(ast, n => {
      if (factory) return false;
      if (!(n.type === 'ArrowFunctionExpression' || n.type === 'FunctionExpression') || n.body.type !== 'BlockStatement' || n.body.body.length < 3) return;
      let fills = 0;
      walk(n.body, m => { if (hookAssignment(m) && m.right.type === 'Identifier') fills++; });
      if (fills >= 10) { factory = n; return false; }
    });
    const inside = new Map(), hooks = new Map(), exported = new Map(), ran = [], baseRoots = new Set();
    if (factory) {
      for (const statement of factory.body.body) {
        if (statement.type === 'FunctionDeclaration') inside.set(statement.id.name, statement);
        else if (statement.type === 'VariableDeclaration') {
          for (const d of statement.declarations) {
            if (d.id.type === 'Identifier') inside.set(d.id.name, d);
            if (d.init && !isFunction(d.init)) ran.push(d.init);
          }
        } else if (statement.type === 'ReturnStatement' && statement.argument) {
          const parts = statement.argument.type === 'SequenceExpression' ? statement.argument.expressions : [statement.argument], last = parts.at(-1);
          if (last.type === 'ObjectExpression') for (const p of last.properties) if (p.value?.type === 'Identifier') exported.set(p.key.name ?? p.key.value, p.value.name);
          ran.push(...(last.type === 'ObjectExpression' ? parts.slice(0, -1) : parts));
        } else ran.push(statement);
      }
      walk(factory.body, n => { if (hookAssignment(n) && n.right.type === 'Identifier') hooks.set(n.left.property.name, [...(hooks.get(n.left.property.name) || []), n.right.name]); });
      const bindings = new Map(), uses = new Set();
      let simpleReceiver = false;
      const count = (n, parent) => {
        if (n === factory) return false;
        if (n.type === 'MemberExpression' && isHooks(n.object) && !n.computed && !(hookAssignment(parent) && parent.left === n))
          for (const bridge of hooks.get(n.property.name) || []) baseRoots.add(bridge);
        if (n.type === 'VariableDeclarator') {
          if (n.id.type === 'ObjectPattern' && n.init?.type === 'CallExpression' && n.init.callee === factory) {
            simpleReceiver = n.id.properties.every(p => p.type === 'Property' && !p.computed && p.value.type === 'Identifier');
            for (const p of n.id.properties) {
              const value = p.value?.type === 'AssignmentPattern' ? p.value.left : p.value;
              if (p.type === 'Property' && !p.computed && value?.type === 'Identifier') bindings.set(p.key.name ?? p.key.value, value.name);
            }
          }
          walk(n.init, count, n);
          return false;
        }
        if (n.type !== 'Identifier') return;
        if (parent?.type === 'MemberExpression' && parent.property === n && !parent.computed ||
            (parent?.type === 'Property' || parent?.type === 'MethodDefinition' || parent?.type === 'PropertyDefinition') && parent.key === n && !parent.computed && !(parent.shorthand && parent.value === n) ||
            (parent?.type === 'FunctionDeclaration' || parent?.type === 'FunctionExpression' || parent?.type === 'ArrowFunctionExpression') && (parent.id === n || parent.params.includes(n)) ||
            parent?.type === 'AssignmentPattern' && parent.left === n ||
            parent?.type === 'ExportSpecifier' && parent.exported === n && parent.local !== n ||
            SKIP_ID_PARENT.has(parent?.type)) return;
        uses.add(n.name);
      };
      walk(ast, count);
      if (!simpleReceiver) for (const local of exported.values()) baseRoots.add(local);
      for (const [name, local] of exported) if (uses.has(bindings.get(name) ?? name)) baseRoots.add(local);
    }
    const seen = new Set(), reachedNodes = [...ran];
    if (factory) {
      const queue = [...baseRoots];
      const follow = (node, self) => walk(node, (n, parent) => {
        if (hookAssignment(parent) && parent.right === n && n.type === 'Identifier') return false;
        if (n.type === 'Identifier' && n.name !== self && inside.has(n.name) && !(parent?.type === 'MemberExpression' && parent.property === n && !parent.computed) &&
            !(parent?.type === 'Property' && parent.key === n && !parent.shorthand)) queue.push(n.name);
      });
      for (const node of ran) follow(node);
      while (queue.length) {
        const name = queue.pop();
        if (seen.has(name) || !inside.has(name)) continue;
        seen.add(name);
        const node = inside.get(name);
        reachedNodes.push(node);
        follow(node, name);
      }
    }
    const unreached = [...inside].filter(([name, node]) => !seen.has(name) &&
      (node.type === 'FunctionDeclaration' || isFunction(node.init))).map(([name]) => name);
    cachedText = text;
    cachedParsed = {ast, factory, reachedNodes, unreached, origin: null};
  }
  if (needOrigin && !cachedParsed.origin) cachedParsed.origin = moduleOrigins(cachedParsed.ast);
  return cachedParsed;
}

export function bundleKernelNeeds(text, exportNames, family = null) {
  const names = exportNames instanceof Set ? exportNames : new Set(exportNames);
  const {ast, factory, reachedNodes, unreached, origin: cachedOrigin} = parseBundle(text, Boolean(family));
  if (!names.size) return {needs: new Set(), optional: new Set(), unreached};
  const origin = family ? cachedOrigin : () => null;
  const auxiliary = family === 'decode' || family === 'rebuild';
  const instance = node => {
    const known = origin(node);
    const auxiliaryInstance = auxiliary && (node?.type === 'Identifier' && /^kernels\d*$/.test(node.name) ||
      node?.type === 'MemberExpression' && !node.computed && node.property.name === 'kernels');
    return (instanceLike(node) || auxiliaryInstance || known?.kind === 'exports') && (!known?.family || known.family === family);
  };
  const needs = new Set(), optional = new Set(), held = new Map(), typeofIds = new Set();
  walk(ast, (n, parent) => {
    if (n.type === 'UnaryExpression' && n.operator === 'typeof' && n.argument.type === 'Identifier') typeofIds.add(n.argument.name);
    if (onInstance(n, names, instance) && !(parent?.type === 'CallExpression' && parent.callee === n)) {
      if (parent?.type === 'UnaryExpression' || parent?.type === 'LogicalExpression' && parent.left === n ||
          parent?.type === 'ConditionalExpression' && parent.test === n || parent?.type === 'IfStatement' && parent.test === n) optional.add(n.property.name);
      if (parent?.type === 'AssignmentExpression' && parent.right === n && parent.left.type === 'Identifier') held.set(parent.left.name, n.property.name);
      if (parent?.type === 'VariableDeclarator' && parent.init === n && parent.id.type === 'Identifier') held.set(parent.id.name, n.property.name);
    }
    if (n !== factory) for (const name of accessed(n, names, instance)) needs.add(name);
    else {
      walk(factory.body, (m, mp) => {
        if (m.type === 'UnaryExpression' && m.operator === 'typeof' && m.argument.type === 'Identifier') typeofIds.add(m.argument.name);
        if (onInstance(m, names, instance) && !(mp?.type === 'CallExpression' && mp.callee === m)) {
          if (mp?.type === 'UnaryExpression' || mp?.type === 'LogicalExpression' && mp.left === m ||
              mp?.type === 'ConditionalExpression' && mp.test === m || mp?.type === 'IfStatement' && mp.test === m) optional.add(m.property.name);
          if (mp?.type === 'AssignmentExpression' && mp.right === m && mp.left.type === 'Identifier') held.set(mp.left.name, m.property.name);
          if (mp?.type === 'VariableDeclarator' && mp.init === m && mp.id.type === 'Identifier') held.set(mp.id.name, m.property.name);
        }
      }, factory);
      return false;
    }
  });
  for (const [id, prop] of held) if (typeofIds.has(id)) optional.add(prop);
  for (const node of reachedNodes) walk(node, n => { for (const name of accessed(n, names, instance)) needs.add(name); });
  return {needs, optional, unreached};
}

export function profileGaps(needs, optional, kept) {
  const keep = new Set(kept);
  return [...needs].filter(name => !keep.has(name) && !optional.has(name)).sort();
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2), at = args.indexOf('--package');
    const directory = at < 0 ? process.env.JXL_PACKAGE : args.splice(at, 2)[1];
    const json = args.includes('--json'), selected = args.filter(a => a !== '--json');
    if (!directory || directory.startsWith('-') || selected.some(a => a.startsWith('-'))) throw new Error('Usage: jxl-kernel-reach.mjs --package <dir> [--json] [module ...]');
    const [{readFile}, {createHash}, {KERNEL_EXPORTS}, {kernelProfile}] = await Promise.all([
      import('node:fs/promises'), import('node:crypto'), import('../images/jxl/kernel-sets.mjs'), import('./jxl-kernel-strip.mjs')]);
    const dir = resolve(directory), metaBytes = await readFile(join(dir, 'metafile.json')), meta = JSON.parse(metaBytes);
    const sizes = JSON.parse(await readFile(join(dir, 'sizes.json'), 'utf8'));
    if (!meta.kernelExports || !Object.keys(meta.kernelExports).length) throw new Error('The package has no canonical kernel reach record.');
    if (!sizes.distribution?.files || createHash('sha256').update(JSON.stringify(sizes.distribution.files)).digest('hex') !== sizes.distribution.sha256)
      throw new Error('The package distribution fingerprint is invalid.');
    if (meta.distributionSha256 !== sizes.distribution.sha256) throw new Error('The kernel reach record is not bound to this distribution.');
    const rows = [], union = new Map();
    for (const [module, exports] of Object.entries(meta.kernelExports)) {
      if (!/^[a-z0-9.-]+$/.test(module)) throw new Error('Invalid module name in kernel reach record: ' + module);
      const file = 'dist/' + module + '.mjs', sha256 = createHash('sha256').update(await readFile(join(dir, file))).digest('hex');
      if (sha256 !== sizes.distribution?.files?.[file]) throw new Error(file + ' differs from the build record.');
      const profile = kernelProfile(module), kept = exports ?? [];
      if (profile) {
        const gaps = profileGaps(new Set(kept), new Set(), KERNEL_EXPORTS[profile]);
        if (gaps.length) throw new Error(module + ' retains exports outside its current profile: ' + gaps.join(', '));
        const names = union.get(profile) ?? new Set();
        for (const name of kept) names.add(name);
        union.set(profile, names);
      }
      rows.push({module, sha256, brotli: sizes.files?.[module + '.mjs']?.brotli, profile, pixelExports: kept,
        jpegExports: meta.jpegKernelExports?.[module] ?? [],
        rebuildExports: meta.rebuildKernelExports?.[module] ?? null, decodeExports: meta.decodeKernelExports?.[module] ?? null,
        unreadProfile: profile ? KERNEL_EXPORTS[profile].filter(name => !kept.includes(name)) : [],
        bridgesCut: meta.kernelBridgesCut?.[module] ?? [], hooksCut: meta.kernelHooksCut?.[module] ?? [], methodsCut: meta.kernelMethodsCut?.[module] ?? {}});
    }
    for (const name of selected) if (!rows.some(r => r.module === name)) throw new Error('No kernel reach record for module ' + name);
    const profileUnused = Object.fromEntries([...union].map(([profile, names]) => [profile, KERNEL_EXPORTS[profile].filter(name => !names.has(name))]));
    const modules = selected.length ? rows.filter(r => selected.includes(r.module)) : rows;
    if (json) console.log(JSON.stringify({distribution: sizes.distribution.sha256, metafileSha256: createHash('sha256').update(metaBytes).digest('hex'),
      basis: 'canonical static call reach', modules, profileUnused}, null, 2));
    else {
      console.log('rapier-jxl kernel reach (canonical build ' + sizes.distribution.sha256 + ')');
      for (const row of modules) console.log(row.module.padEnd(24) + row.pixelExports.length + ' pixel, ' + row.jpegExports.length + ' JPEG, ' +
        (row.rebuildExports?.length ?? 'unrecorded') + ' rebuild, ' + (row.decodeExports?.length ?? 'unrecorded') + ' decode exports; unread profile: ' + (row.unreadProfile.join(', ') || 'none'));
      for (const [profile, names] of Object.entries(profileUnused)) console.log(profile + ' profile unused across recorded entries: ' + (names.join(', ') || 'none'));
    }
  } catch (error) { console.error('rapier-jxl kernel reach: ' + error.message); process.exitCode = 1; }
}

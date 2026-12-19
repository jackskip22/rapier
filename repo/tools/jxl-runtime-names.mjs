// SPDX-License-Identifier: MIT
import acorn from '../agent/vendor/acorn.mjs';
import {readFileSync, readdirSync, statSync, existsSync} from 'node:fs';
import {join, dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const HOSTS = new Set(['globalThis', 'self', 'window', 'navigator', 'host', 'process', 'Deno', 'Bun', 'nav', 'global']);
const SKIP = /^(test|.*-test|public|examples|bench|gpu-search|photos|node_modules|types)$/;
const sources = dir => readdirSync(dir).flatMap(name => {
  const path = join(dir, name);
  return statSync(path).isDirectory() ? (SKIP.test(name) ? [] : sources(path)) : name.endsWith('.mjs') ? [resolve(path)] : [];
});
const FUNCTION = /^(FunctionDeclaration|FunctionExpression|ArrowFunctionExpression)$/;
function walk(node, visit, scopes) {
  if (!node || typeof node.type !== 'string') return;
  const inner = FUNCTION.test(node.type) ? [...scopes, node] : scopes;
  visit(node, inner);
  for (const [key, value] of Object.entries(node)) if (key !== 'type') for (const child of Array.isArray(value) ? value : [value]) if (child && typeof child === 'object') walk(child, visit, inner);
}
const literal = node => {
  if (!node) return null;
  if (node.type === 'ObjectExpression') return node;
  if (node.type === 'CallExpression' && node.callee.type === 'MemberExpression' && node.callee.property.name === 'freeze') return literal(node.arguments[0]);
  return null;
};
const keyName = p => p.type === 'Property' && !p.computed && p.key.type === 'Identifier' ? p.key.name : null;
const ENUMERATE = new Set(['keys', 'entries', 'hasOwn', 'getOwnPropertyNames']);
const bound = (pattern, into) => {
  if (!pattern) return;
  if (pattern.type === 'Identifier') into.add(pattern.name);
  else if (pattern.type === 'ObjectPattern') for (const p of pattern.properties) bound(p.type === 'RestElement' ? p.argument : p.value, into);
  else if (pattern.type === 'ArrayPattern') for (const e of pattern.elements) bound(e, into);
  else if (pattern.type === 'AssignmentPattern') bound(pattern.left, into);
  else if (pattern.type === 'RestElement') bound(pattern.argument, into);
};

const parsedCache = new Map();
function parseModule(file) {
  const full = resolve(file);
  if (!existsSync(full)) return null;
  const st = statSync(full), tag = `${st.mtimeMs}:${st.size}`;
  const hit = parsedCache.get(full);
  if (hit && hit.tag === tag) return hit.mod;
  let ast;
  try { ast = acorn.parse(readFileSync(full, 'utf8'), {ecmaVersion: 'latest', sourceType: 'module'}); } catch { return null; }
  const declared = new Map([[ast, new Set()]]), tables = new Map(), uses = [], imports = new Map(), reexports = new Map(), starExports = [];
  const hostProps = new Set();
  const scopeOf = scopes => scopes.at(-1) ?? ast;
  const declare = (scope, name) => { if (!declared.has(scope)) declared.set(scope).add?.(name); };
  for (const statement of ast.body) {
    if (statement.type === 'ImportDeclaration') {
      for (const spec of statement.specifiers) {
        declared.get(ast).add(spec.local.name);
        if (spec.type === 'ImportSpecifier') imports.set(spec.local.name, [resolve(dirname(full), statement.source.value), spec.imported.name]);
      }
    } else if (statement.type === 'ExportNamedDeclaration' && statement.source) {
      const target = resolve(dirname(full), statement.source.value);
      for (const spec of statement.specifiers) reexports.set(spec.exported.name, [target, spec.local.name]);
    } else if (statement.type === 'ExportAllDeclaration' && !statement.exported) {
      starExports.push(resolve(dirname(full), statement.source.value));
    }
  }
  const declIn = (scope, name) => { if (!declared.has(scope)) declared.set(scope, new Set()); declared.get(scope).add(name); };
  walk(ast, (n, scopes) => {
    if (FUNCTION.test(n.type)) { for (const p of n.params) { const into = new Set(); bound(p, into); for (const name of into) declIn(n, name); } if (n.id && n.type === 'FunctionExpression') declIn(n, n.id.name); }
    const scope = scopeOf(FUNCTION.test(n.type) ? scopes.slice(0, -1) : scopes);
    if (n.type === 'FunctionDeclaration' && n.id) declIn(scope, n.id.name);
    if (n.type === 'VariableDeclarator') {
      const into = new Set(); bound(n.id, into); for (const name of into) declIn(scope, name);
      if (n.id.type === 'Identifier' && literal(n.init)) tables.set(scope, new Map([...(tables.get(scope) || []), [n.id.name, literal(n.init).properties.map(keyName).filter(Boolean)]]));
    }
    const used = name => uses.push([name, [ast, ...scopes]]);
    if (n.type === 'MemberExpression' && n.computed && n.object.type === 'Identifier' && n.property.type !== 'Literal') used(n.object.name);
    if (n.type === 'BinaryExpression' && n.operator === 'in' && n.right.type === 'Identifier') used(n.right.name);
    if (n.type === 'CallExpression' && n.callee.type === 'MemberExpression' && n.callee.object.name === 'Object' && ENUMERATE.has(n.callee.property.name))
      for (const arg of n.arguments) if (arg.type === 'Identifier') used(arg.name);
    if (n.type === 'MemberExpression' && !n.computed && n.property.type === 'Identifier' &&
        (n.object.type === 'Identifier' && HOSTS.has(n.object.name) || n.object.type === 'MemberExpression' && !n.object.computed && n.object.property.name === 'navigator')) hostProps.add(n.property.name);
  }, []);
  const mod = {declared, tables, uses, imports, reexports, starExports, hostProps, ast};
  parsedCache.set(full, {tag, mod});
  return mod;
}

function exportedTable(file, exportedName, seen = new Set()) {
  const full = resolve(file), visitKey = `${full}\0${exportedName}`;
  if (seen.has(visitKey)) return null;
  seen.add(visitKey);
  const mod = parseModule(full);
  if (!mod) return null;
  const own = mod.tables.get(mod.ast)?.get(exportedName);
  if (own) return own;
  if (mod.imports.has(exportedName)) {
    const [target, orig] = mod.imports.get(exportedName);
    return exportedTable(target, orig, seen);
  }
  if (mod.reexports.has(exportedName)) {
    const [target, orig] = mod.reexports.get(exportedName);
    return exportedTable(target, orig, seen);
  }
  for (const star of mod.starExports) {
    const found = exportedTable(star, exportedName, seen);
    if (found) return found;
  }
  return null;
}

export function runtimeNames(codec, onlyFiles = null) {
  const scoped = onlyFiles ? [...onlyFiles].map(f => resolve(f)).filter(f => f.endsWith('.mjs')) : sources(codec);
  const names = new Set();
  for (const file of scoped) {
    const mod = parseModule(file);
    if (!mod) continue;
    for (const prop of mod.hostProps) names.add(prop);
    for (const [name, chain] of mod.uses) {
      const scope = [...chain].reverse().find(s => mod.declared.get(s)?.has(name));
      if (!scope) continue;
      const from = scope === mod.ast && mod.imports.get(name);
      const keys = from ? exportedTable(from[0], from[1]) : mod.tables.get(scope)?.get(name);
      for (const key of keys || []) names.add(key);
    }
  }
  return [...names].sort();
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  console.log(runtimeNames(process.argv[2] || join(dirname(fileURLToPath(import.meta.url)), '../images/jxl')).join('\n'));

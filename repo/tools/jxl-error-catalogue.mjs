// SPDX-License-Identifier: AGPL-3.0-only
import {readFileSync, writeFileSync, readdirSync, existsSync, mkdirSync} from 'node:fs';
import {resolve, dirname, join, relative, extname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import acorn from '../agent/vendor/acorn.mjs';

const here = dirname(fileURLToPath(import.meta.url)), args = process.argv.slice(2);
const option = (name, fallback) => { const at = args.indexOf(name); return at < 0 ? fallback : args[at + 1]; };
const source = resolve(option('--source', join(here, '../images/jxl/v7'))), repo = resolve(source, '../../..'), work = dirname(repo);
const output = resolve(option('--out', join(work, 'handover/returns/jobs/as95/codes.tsv')));
const docsOutput = resolve(option('--docs', join(dirname(output), 'documentation-differences.md')));
const manifestOutput = resolve(option('--manifest', join(dirname(output), 'source-manifest.json')));
const foreignOutput = resolve(option('--non-jxl', join(dirname(output), 'non-jxl-codes.tsv')));
const sourceLabel = option('--ref', 'working tree');
const modules = new Map(), symbols = new Map(), rows = [], foreignRows = [];
const key = (file, name) => `${file}#${name}`, shown = file => relative(work, file).split('\\').join('/');
const codeName = value => typeof value === 'string' && /^JXL_[A-Z0-9_]+$/.test(value);
const property = node => node?.type === 'Identifier' ? node.name : node?.value;
function walk(node, visit, parent = null) {
  if (!node || typeof node.type !== 'string') return;
  visit(node, parent);
  for (const [name, value] of Object.entries(node)) if (!['loc', 'start', 'end'].includes(name))
    for (const child of Array.isArray(value) ? value : [value]) if (child && typeof child === 'object') walk(child, visit, node);
}
function names(node) {
  if (!node) return [];
  if (node.type === 'Identifier') return [node.name];
  if (node.type === 'ObjectPattern') return node.properties.flatMap(p => names(p.type === 'RestElement' ? p.argument : p.value));
  if (node.type === 'ArrayPattern') return node.elements.flatMap(names);
  if (node.type === 'AssignmentPattern') return names(node.left);
  if (node.type === 'RestElement') return names(node.argument);
  return [];
}
function scripts(directory) {
  return readdirSync(directory, {withFileTypes: true}).flatMap(e => {
    const path = join(directory, e.name);
    if (e.isDirectory()) return ['test', 'tests', 'jobs', 'bench', 'registry', 'node_modules'].includes(e.name) ? [] : scripts(path);
    return /\.(mjs|js)$/.test(e.name) ? [path] : [];
  });
}
function load(file) {
  if (modules.has(file)) return modules.get(file);
  const text = readFileSync(file, 'utf8'), ast = acorn.parse(text, {ecmaVersion: 'latest', sourceType: 'module', locations: true});
  const m = {file, text, ast, local: new Map(), scoped: [], bindings: [], imports: new Map(), exports: new Map(), stars: [], dependencies: []};
  modules.set(file, m);
  const bind = (name, node, declaration, scope) => {
    const id = key(file, name + (scope ? '@' + declaration.start : '')), s = {id, name, file, node, declaration, scope, edges: new Set()};
    symbols.set(id, s); m.bindings.push(id); if (scope) m.scoped.push(s); else m.local.set(name, id); return id;
  };
  bind('$module', ast);
  for (const statement of ast.body) {
    const d = statement.declaration ?? statement;
    if (['FunctionDeclaration', 'ClassDeclaration'].includes(d.type) && d.id) bind(d.id.name, d, d);
    if (d.type === 'VariableDeclaration') for (const v of d.declarations) for (const name of names(v.id)) bind(name, v.init ?? v, v);
    if (statement.type === 'ImportDeclaration') {
      const path = localPath(file, statement.source.value); if (path) m.dependencies.push(path);
      for (const s of statement.specifiers) m.imports.set(s.local.name, {path, specifier: statement.source.value, name: s.type === 'ImportSpecifier' ? property(s.imported) : s.type === 'ImportDefaultSpecifier' ? 'default' : '*'});
    }
    if (statement.type === 'ExportAllDeclaration') { const path = localPath(file, statement.source.value); if (path) { m.stars.push(path); m.dependencies.push(path); } }
    if (statement.type === 'ExportNamedDeclaration') {
      if (statement.declaration) for (const name of d.id ? [d.id.name] : d.declarations.flatMap(v => names(v.id))) m.exports.set(name, {local: name});
      for (const s of statement.specifiers) {
        const path = statement.source ? localPath(file, statement.source.value) : null;
        if (path) m.dependencies.push(path);
        m.exports.set(property(s.exported), path ? {path, name: property(s.local)} : {local: property(s.local)});
      }
    }
    if (statement.type === 'ExportDefaultDeclaration') {
      const name = d.id?.name ?? '$default'; if (!m.local.has(name)) bind(name, d, d);
      m.exports.set('default', {local: name});
    }
  }
  if (file.startsWith(source + '/')) {
    const scopes = [ast], bound = new Set(m.bindings.map(id => symbols.get(id).node));
    walk(ast, node => { if (node.type === 'BlockStatement') scopes.push(node); });
    walk(ast, node => {
      const name = node.type === 'FunctionDeclaration' ? node.id?.name : node.type === 'VariableDeclarator' && node.id.type === 'Identifier' ? node.id.name : null;
      const value = node.type === 'FunctionDeclaration' ? node : node.type === 'VariableDeclarator' ? node.init : null;
      if (!name || !value || bound.has(value) || !['FunctionDeclaration', 'ArrowFunctionExpression', 'FunctionExpression', 'Literal', 'TemplateLiteral'].includes(value.type)) return;
      const scope = scopes.filter(s => s.start <= node.start && s.end >= node.end).sort((a, b) => a.end - a.start - (b.end - b.start))[0];
      if (scope !== ast) bind(name, value, node, scope);
    });
  }
  walk(ast, node => {
    if (node.type === 'Literal' && typeof node.value === 'string' && /^\.{1,2}\/[^\s]+\.m?js$/.test(node.value)) {
      const path = localPath(file, node.value); if (path) m.dependencies.push(path);
    }
    if (node.type === 'ImportExpression' && node.source.type === 'Literal') {
      const path = localPath(file, node.source.value); if (path) m.dependencies.push(path);
    }
    if (node.type === 'NewExpression' && node.callee.name === 'URL' && node.arguments[0]?.type === 'Literal') {
      const path = localPath(file, node.arguments[0].value); if (path) m.dependencies.push(path);
    }
  });
  for (const path of m.dependencies) load(path);
  return m;
}
function localPath(file, specifier) {
  const own = /^(?:rapier-jxl|jpegxl)(?:\/(.*))?$/.exec(specifier ?? '');
  if (own) {
    const entry = own[1] ?? 'rapier', name = entry.replace(/^codec\//, 'codec-');
    return [join(source, name + '.mjs'), join(source, 'examples', name + '.js'), join(source, 'examples', name, 'index.mjs')].find(existsSync) ?? null;
  }
  if (!specifier?.startsWith('.')) return null;
  const path = resolve(dirname(file), specifier); return /\.(mjs|js)$/.test(path) && existsSync(path) ? path : null;
}
function exported(file, name, seen = new Set()) {
  const id = key(file, name); if (seen.has(id)) return []; seen.add(id);
  const m = modules.get(file); if (!m) return [];
  if (name === '*') return [...m.exports.keys()].flatMap(n => exported(file, n, new Set(seen))).concat(m.stars.flatMap(p => exported(p, '*', new Set(seen))));
  const e = m.exports.get(name);
  if (e?.path) return exported(e.path, e.name, seen);
  if (e?.local) return resolveName(m, e.local, seen);
  return m.stars.flatMap(p => exported(p, name, new Set(seen)));
}
function resolveName(m, name, seen = new Set(), at) {
  if (at !== undefined) {
    const local = m.scoped.filter(s => s.name === name && s.scope.start <= at && s.scope.end >= at)
      .sort((a, b) => a.scope.end - a.scope.start - (b.scope.end - b.scope.start))[0];
    if (local) return [local.id];
  }
  if (m.local.has(name)) return [m.local.get(name)];
  const imp = m.imports.get(name); return imp?.path ? exported(imp.path, imp.name, seen) : [];
}
function stringExpression(m, node, seen = new Set(), substitutions = new Map()) {
  if (node?.type === 'Identifier' && substitutions.has(node.name)) return false;
  if (node?.type === 'TemplateLiteral' || node?.type === 'Literal' && typeof node.value === 'string') return true;
  if (node?.type === 'BinaryExpression' && node.operator === '+')
    return stringExpression(m, node.left, new Set(seen), substitutions) || stringExpression(m, node.right, new Set(seen), substitutions);
  if (node?.type === 'ConditionalExpression')
    return stringExpression(m, node.consequent, new Set(seen), substitutions) && stringExpression(m, node.alternate, new Set(seen), substitutions);
  if (node?.type === 'Identifier') for (const id of resolveName(m, node.name, new Set(), node.start)) {
    if (seen.has(id)) continue;
    const s = symbols.get(id); if (s?.node && stringExpression(modules.get(s.file), s.node, new Set([...seen, id]), substitutions)) return true;
  }
  return false;
}
function textOf(m, node, seen = new Set(), substitutions = new Map()) {
  if (!node) return '';
  if (node.type === 'Identifier' && substitutions.has(node.name)) return substitutions.get(node.name);
  if (node.type === 'Literal') return typeof node.value === 'string' ? node.value : String(node.value);
  if (node.type === 'TemplateLiteral') return node.quasis.map((q, i) => q.value.cooked + (i < node.expressions.length ? textOf(m, node.expressions[i], new Set(seen), substitutions) : '')).join('');
  if (node.type === 'BinaryExpression' && node.operator === '+' && stringExpression(m, node, new Set(), substitutions))
    return textOf(m, node.left, new Set(seen), substitutions) + textOf(m, node.right, new Set(seen), substitutions);
  if (node.type === 'ConditionalExpression') {
    const answer = literalValue(node.test, substitutions);
    if (typeof answer === 'boolean') return textOf(m, answer ? node.consequent : node.alternate, seen, substitutions);
  }
  if (node.type === 'CallExpression' && node.callee.type === 'MemberExpression' && property(node.callee.property) === 'replace'
      && node.arguments[0]?.regex && node.arguments[1]?.type === 'Literal')
    return textOf(m, node.callee.object, seen, substitutions).replace(node.arguments[0].value, node.arguments[1].value);
  if (node.type === 'Identifier') {
    for (const id of resolveName(m, node.name, new Set(), node.start)) if (!seen.has(id)) {
      const s = symbols.get(id);
      if (s?.node && ['Literal', 'TemplateLiteral', 'BinaryExpression', 'MemberExpression'].includes(s.node.type))
        return textOf(modules.get(s.file), s.node, new Set([...seen, id]), substitutions);
    }
  }
  if (node.type === 'MemberExpression' && node.object.type === 'Identifier') {
    const name = node.computed ? node.property.value : property(node.property);
    for (const id of resolveName(m, node.object.name, new Set(), node.start)) if (!seen.has(id)) {
      const s = symbols.get(id), field = s?.node?.type === 'ObjectExpression' && s.node.properties.find(p => property(p.key) === name);
      if (field) return textOf(modules.get(s.file), field.value, new Set([...seen, id]), substitutions);
    }
  }
  if (node.type === 'CallExpression' && node.callee.name === 'text' && node.arguments[0]?.type === 'Literal' && m.file.endsWith('/cli-emdash.mjs')) {
    const table = {type: 'MemberExpression', object: {type: 'Identifier', name: 'CLI_WORDS'}, property: node.arguments[0], computed: true};
    let message = textOf(m, table, new Set(seen), substitutions);
    if (node.arguments[1]?.type === 'ObjectExpression') for (const p of node.arguments[1].properties)
      if (p.type === 'Property') message = message.replaceAll('{' + property(p.key) + '}', textOf(m, p.value, new Set(seen), substitutions));
    return message;
  }
  return '${' + (Number.isInteger(node.start) ? m.text.slice(node.start, node.end) : property(node.property) ?? node.name ?? 'value') + '}';
}
function codesOf(m, node, seen = new Set()) {
  if (!node) return [];
  if (node.type === 'Literal') return codeName(node.value) ? [node.value] : [];
  if (node.type === 'Identifier' && !seen.has(node.name)) {
    seen.add(node.name); return resolveName(m, node.name, new Set(), node.start).flatMap(id => {
      const s = symbols.get(id); return s ? codesOf(modules.get(s.file), s.node, new Set(seen)) : [];
    });
  }
  if (node.type === 'ConditionalExpression') return [...codesOf(m, node.consequent, new Set(seen)), ...codesOf(m, node.alternate, new Set(seen))];
  if (node.type === 'LogicalExpression') return [...codesOf(m, node.left, new Set(seen)), ...codesOf(m, node.right, new Set(seen))];
  return [];
}
function owner(m, node) {
  return m.bindings.map(id => symbols.get(id)).filter(s => s.name !== '$module' && s.node.start <= node.start && s.node.end >= node.end)
    .sort((a, b) => a.node.end - a.node.start - (b.node.end - b.node.start))[0] ?? symbols.get(m.local.get('$module'));
}
function add(m, node, codeNode, messageNode, kind, creation = node, suffix = '') {
  const codes = [...new Set(codesOf(m, codeNode))], message = textOf(m, messageNode) + suffix;
  if (!codes.length && kind !== 'call' && codeNode?.type === 'Literal' && typeof codeNode.value === 'string') {
    foreignRows.push({code: codeNode.value, message, file: m.file, line: node.loc.start.line, at: node.start, owner: owner(m, node).id,
      kind, creation: `${shown(m.file)}:${creation.loc.start.line}`, dynamic: false});
    return;
  }
  if (!codes.length && !/\b(code|named)\b|\.code/.test(m.text.slice(codeNode?.start, codeNode?.end))) return;
  for (const code of codes.length ? codes : ['JXL_*']) rows.push({code, message, file: m.file, line: node.loc.start.line, at: node.start,
    owner: owner(m, node).id, kind, creation: `${shown(m.file)}:${creation.loc.start.line}`, dynamic: !codes.length,
    node, codeNode, messageNode});
}
for (const file of scripts(source)) load(file);
for (const m of modules.values()) for (const id of m.bindings) {
  const s = symbols.get(id);
  walk(s.node, (node, parent) => {
    let path;
    if (node.type === 'Literal' && typeof node.value === 'string' && /^\.{1,2}\/[^\s]+\.m?js$/.test(node.value)) path = localPath(m.file, node.value);
    if (node.type === 'ImportExpression' && node.source.type === 'Literal') path = localPath(m.file, node.source.value);
    if (node.type === 'NewExpression' && node.callee.name === 'URL' && node.arguments[0]?.type === 'Literal') path = localPath(m.file, node.arguments[0].value);
    if (path) for (const target of exported(path, '*')) s.edges.add(target);
    if (node.type !== 'Identifier' || (parent?.type === 'MemberExpression' && parent.property === node && !parent.computed)
      || (parent?.type === 'Property' && parent.key === node && !parent.computed && !parent.shorthand)) return;
    for (const target of resolveName(m, node.name, new Set(), node.start)) if (target !== id) s.edges.add(target);
  });
}
const constructors = new Map();
const routeError = (m, node) => node?.type === 'NewExpression' && node.callee.type === 'Identifier'
  && m.imports.get(node.callee.name)?.specifier === 'emdash' && m.imports.get(node.callee.name)?.name === 'PluginRouteError';
for (const s of symbols.values()) {
  const fn = s.node;
  if (!['FunctionDeclaration', 'ArrowFunctionExpression', 'FunctionExpression'].includes(fn?.type)) continue;
  const body = fn.body.type === 'BlockStatement' && fn.body.body.length === 1 && fn.body.body[0].type === 'ReturnStatement'
    ? fn.body.body[0].argument : fn.body.type !== 'BlockStatement' ? fn.body : null;
  if (routeError(modules.get(s.file), body)) {
    constructors.set(s.id, {fn, code: body.arguments[0], message: body.arguments[1], creation: `${shown(s.file)}:${body.loc.start.line}`});
    continue;
  }
  if (!body || body.type !== 'CallExpression' || body.callee.type !== 'MemberExpression' || body.callee.object.name !== 'Object'
    || property(body.callee.property) !== 'assign' || body.arguments[0]?.type !== 'NewExpression') continue;
  if (!/Error$/.test(property(body.arguments[0].callee))) continue;
  const code = body.arguments.slice(1).flatMap(arg => arg.type === 'ObjectExpression' ? arg.properties : []).find(p => property(p.key) === 'code')?.value;
  if (code) constructors.set(s.id, {fn, code, message: body.arguments[0].arguments[0], creation: `${shown(s.file)}:${body.loc.start.line}`});
}
function literalValue(node, values) {
  if (node?.type === 'Literal') return node.value;
  if (node?.type === 'Identifier') return values.get(node.name);
  if (node?.type === 'ConditionalExpression') {
    const test = literalValue(node.test, values);
    return typeof test === 'boolean' ? literalValue(test ? node.consequent : node.alternate, values) : undefined;
  }
  if (node?.type === 'BinaryExpression' && ['===', '!=='].includes(node.operator)) {
    const left = literalValue(node.left, values), right = literalValue(node.right, values);
    if (left !== undefined && right !== undefined) return node.operator === '===' ? left === right : left !== right;
  }
  if (node?.type === 'CallExpression' && node.callee.type === 'MemberExpression' && property(node.callee.property) === 'test') {
    const regex = literalValue(node.callee.object, values), value = literalValue(node.arguments[0], values);
    if (regex instanceof RegExp && typeof value === 'string') return regex.test(value);
  }
  return undefined;
}
function functionBody(fn) {
  if (!['FunctionDeclaration', 'ArrowFunctionExpression', 'FunctionExpression'].includes(fn?.type)) return null;
  if (fn.body.type !== 'BlockStatement') return fn.body;
  return fn.body.body.length === 1 && ['ReturnStatement', 'ThrowStatement'].includes(fn.body.body[0].type) ? fn.body.body[0].argument : null;
}
function factoryResult(m, name, arguments_, depth = 0, at) {
  if (depth > 8) return null;
  for (const id of resolveName(m, name, new Set(), at)) {
    const s = symbols.get(id), fn = s?.node, body = functionBody(fn); if (!body) continue;
    const definition = modules.get(s.file), values = new Map(), substitutions = new Map();
    fn.params.forEach((p, i) => {
      const parameter = p.type === 'Identifier' ? p.name : p.type === 'AssignmentPattern' ? p.left.name : null;
      if (!parameter) return;
      const supplied = arguments_[i], fallback = p.type === 'AssignmentPattern' ? p.right : null;
      values.set(parameter, supplied ? supplied.value : literalValue(fallback, values));
      substitutions.set(parameter, supplied ? supplied.text : fallback ? textOf(definition, fallback, new Set(), substitutions) : '${' + parameter + '}');
    });
    const constructor = constructors.get(id);
    if (constructor) {
      const code = literalValue(constructor.code, values);
      if (typeof code === 'string' && code) return {code, message: textOf(definition, constructor.message, new Set(), substitutions), creation: constructor.creation};
    } else if (body.type === 'ObjectExpression') {
      const codeNode = body.properties.find(p => property(p.key) === 'code')?.value;
      const messageNode = body.properties.find(p => property(p.key) === 'message')?.value;
      const code = literalValue(codeNode, values);
      if (typeof code === 'string' && code && messageNode) return {code, message: textOf(definition, messageNode, new Set(), substitutions), creation: `${shown(s.file)}:${body.loc.start.line}`};
    } else if (body.type === 'CallExpression' && body.callee.type === 'Identifier') {
      const result = factoryResult(definition, body.callee.name, body.arguments.map(node => ({value: literalValue(node, values), text: textOf(definition, node, new Set(), substitutions)})), depth + 1, body.start);
      if (result) return result;
    }
  }
  return null;
}
for (const m of modules.values()) if (m.file.startsWith(source + '/')) walk(m.ast, (node, parent) => {
  if (node.type === 'CallExpression') {
    const first = node.arguments[0], callName = property(node.callee);
    if (first && node.arguments.length >= 2 && (codesOf(m, first).length || ['fail', 'fault', 'refused', 'cliError'].includes(callName)
      || resolveName(m, callName, new Set(), node.start).some(id => constructors.has(id)))) {
      const before = rows.length;
      add(m, node, first, node.arguments[1], 'call');
      for (const id of resolveName(m, callName, new Set(), node.start)) {
        const constructor = constructors.get(id); if (!constructor) continue;
        const definition = modules.get(symbols.get(id).file), substitutions = new Map(constructor.fn.params.map((p, i) => [p.name, textOf(m, node.arguments[i])]));
        const message = textOf(definition, constructor.message, new Set(), substitutions);
        for (const row of rows.slice(before)) { row.message = message; row.creation = constructor.creation; }
      }
    }
    if (node.callee.type === 'MemberExpression' && node.callee.object.name === 'Object' && property(node.callee.property) === 'assign'
      && node.arguments[0]?.type === 'NewExpression' && /Error$/.test(property(node.arguments[0].callee))) {
      for (const arg of node.arguments.slice(1)) if (arg.type === 'ObjectExpression') {
        const code = arg.properties.find(p => property(p.key) === 'code');
        if (code) add(m, node, code.value, node.arguments[0].arguments[0], 'error');
      }
    }
  }
  if (routeError(m, node)) add(m, node, node.arguments[0], node.arguments[1], 'route error');
  if (node.type === 'ObjectExpression') {
    const code = node.properties.find(p => property(p.key) === 'code'), message = node.properties.find(p => property(p.key) === 'message');
    if (code && message) add(m, node, code.value, message.value, 'reason');
  }
  if (node.type === 'AssignmentExpression' && node.left.type === 'MemberExpression' && property(node.left.property) === 'code')
    add(m, node, node.right, null, 'code assignment');
});
for (const m of modules.values()) if (m.file.startsWith(source + '/')) walk(m.ast, node => {
  if (node.type !== 'CallExpression') return;
  if (node.callee.type === 'Identifier') {
    const result = factoryResult(m, node.callee.name, node.arguments.map(n => ({value: literalValue(n, new Map()), text: textOf(m, n)})), 0, node.start);
    if (result) (codeName(result.code) ? rows : foreignRows).push({...result, file: m.file, line: node.loc.start.line, at: node.start, owner: owner(m, node).id, kind: 'factory call', dynamic: false});
  } else if (node.callee.type === 'MemberExpression' && node.callee.object.name === 'Object' && property(node.callee.property) === 'assign') {
    const call = node.arguments[0], code = node.arguments.slice(1).flatMap(a => a.type === 'ObjectExpression' ? a.properties : []).find(p => property(p.key) === 'code')?.value;
    if (call?.type !== 'CallExpression' || call.callee.type !== 'Identifier' || !code) return;
    const result = factoryResult(m, call.callee.name, call.arguments.map(n => ({value: literalValue(n, new Map()), text: textOf(m, n)})), 0, call.start);
    if (result) for (const assigned of codesOf(m, code)) rows.push({...result, code: assigned, file: m.file, line: node.loc.start.line, at: node.start,
      owner: owner(m, node).id, kind: 'code override', dynamic: false});
  }
});
const invocations = new Map();
const parameterOwners = new Set(rows.filter(row => row.dynamic && row.codeNode?.type === 'Identifier').map(row => row.owner));
for (const m of modules.values()) walk(m.ast, node => {
  if (node.type !== 'CallExpression' || node.callee.type !== 'Identifier') return;
  for (const id of resolveName(m, node.callee.name, new Set(), node.start)) if (parameterOwners.has(id))
    (invocations.get(id) ?? invocations.set(id, []).get(id)).push({m, node});
});
const UNKNOWN = Symbol('unresolved');
function boundValue(node, values) {
  if (!node) return undefined;
  if (node.type === 'Literal') return node.value;
  if (node.type === 'Identifier') return node.name === 'undefined' ? undefined : values.has(node.name) ? values.get(node.name) : UNKNOWN;
  if (node.type === 'UnaryExpression' && node.operator === '!') {
    const value = boundValue(node.argument, values); return value === UNKNOWN ? UNKNOWN : !value;
  }
  if (node.type === 'LogicalExpression') {
    const left = boundValue(node.left, values);
    if (left !== UNKNOWN) {
      if (node.operator === '&&') return left ? boundValue(node.right, values) : left;
      if (node.operator === '||') return left ? left : boundValue(node.right, values);
      if (node.operator === '??') return left == null ? boundValue(node.right, values) : left;
    }
    return UNKNOWN;
  }
  if (node.type === 'BinaryExpression' && ['===', '!==', '<', '<=', '>', '>='].includes(node.operator)) {
    const a = boundValue(node.left, values), b = boundValue(node.right, values);
    if (a === UNKNOWN || b === UNKNOWN) return UNKNOWN;
    return node.operator === '===' ? a === b : node.operator === '!==' ? a !== b : node.operator === '<' ? a < b
      : node.operator === '<=' ? a <= b : node.operator === '>' ? a > b : a >= b;
  }
  return UNKNOWN;
}
function branchPossible(parents, node, fn, values) {
  for (let at = node, parent; at !== fn && (parent = parents.get(at)); at = parent) {
    if (parent.type === 'IfStatement' || parent.type === 'ConditionalExpression') {
      const value = boundValue(parent.test, values);
      if (value !== UNKNOWN && (at === parent.consequent && !value || at === parent.alternate && value)) return false;
    }
    if (parent.type === 'LogicalExpression' && at === parent.right) {
      const value = boundValue(parent.left, values);
      if (value !== UNKNOWN && (parent.operator === '&&' && !value || parent.operator === '||' && value)) return false;
    }
  }
  return true;
}
for (const row of rows.slice()) {
  if (!row.dynamic || row.codeNode?.type !== 'Identifier') continue;
  const s = symbols.get(row.owner), fn = s?.node;
  if (!['FunctionDeclaration', 'ArrowFunctionExpression', 'FunctionExpression'].includes(fn?.type) || functionBody(fn)) continue;
  const parameters = fn.params.map(p => p.type === 'Identifier' ? p.name : p.type === 'AssignmentPattern' && p.left.type === 'Identifier' ? p.left.name : null);
  if (!parameters.includes(row.codeNode.name) || row.messageNode?.type === 'Identifier' && parameters.includes(row.messageNode.name)) continue;
  const definition = modules.get(s.file);
  const parents = new WeakMap(); walk(fn, (node, parent) => { if (parent) parents.set(node, parent); });
  for (const call of invocations.get(s.id) ?? []) {
    const values = new Map(), substitutions = new Map();
    fn.params.forEach((p, i) => {
      const parameter = parameters[i]; if (!parameter) return;
      let supplied = call.node.arguments[i], value = boundValue(supplied, new Map()), origin = call.m;
      if (value === undefined && p.type === 'AssignmentPattern') { supplied = p.right; origin = definition; value = boundValue(supplied, values); }
      values.set(parameter, value);
      substitutions.set(parameter, supplied ? textOf(origin, supplied, new Set(), substitutions) : 'undefined');
    });
    const code = values.get(row.codeNode.name);
    if (!codeName(code) || !branchPossible(parents, row.node, fn, values)) continue;
    rows.push({...row, code, message: textOf(definition, row.messageNode, new Set(), substitutions), owner: owner(call.m, call.node).id,
      dynamic: false, kind: 'code-parameter call', specialized: [`${shown(call.m.file)}:${call.node.loc.start.line}`]});
  }
}
const build = acorn.parse(readFileSync(join(repo, 'tools/jxl7-build.mjs'), 'utf8'), {ecmaVersion: 'latest', sourceType: 'module'});
let entries;
walk(build, node => { if (node.type === 'VariableDeclarator' && node.id.name === 'ONE_FILE') entries = node.init.elements.map(n => n.value); });
if (!entries) throw new Error('The build does not declare ONE_FILE.');
const roots = entries.map(name => ({entry: 'rapier-jxl/' + name, file: join(source, name + '.mjs')}));
for (const [entry, file] of [['page-rects', 'examples/page-rects.js'], ['svg-jxl', 'examples/svg-jxl.js'], ['emdash', 'examples/emdash/index.mjs'], ['CLI', 'cli.mjs']])
  roots.push({entry: entry === 'CLI' ? 'CLI' : 'rapier-jxl/' + entry, file: join(source, file)});
const calls = new Map();
function exportNames(file, seen = new Set()) {
  if (seen.has(file)) return []; seen.add(file); const m = modules.get(file);
  return m ? [...new Set([...m.exports.keys(), ...m.stars.flatMap(p => exportNames(p, seen))])] : [];
}
for (const root of roots) {
  for (const file of [root.file, root.file.replace(/\.mjs$/, '.browser.mjs')].filter(existsSync)) {
    for (const name of exportNames(file)) {
      const label = `${root.entry}#${name}`, seen = new Set(), stack = exported(file, name);
      while (stack.length) { const id = stack.pop(); if (seen.has(id)) continue; seen.add(id); const s = symbols.get(id); if (s) stack.push(...s.edges); }
      for (const id of seen) (calls.get(id) ?? calls.set(id, new Set()).get(id)).add(label);
    }
  }
}
const distinct = new Map();
for (const row of rows) {
  const id = `${row.file}:${row.at}:${row.code}:${row.message}`, prior = distinct.get(id);
  if (prior) { prior.owners.add(row.owner); for (const at of row.specialized ?? []) prior.specialized.add(at); }
  else distinct.set(id, {...row, owners: new Set([row.owner]), specialized: new Set(row.specialized ?? [])});
}
const unique = [...distinct.values()]
  .sort((a, b) => a.code.localeCompare(b.code) || a.file.localeCompare(b.file) || a.at - b.at || a.kind.localeCompare(b.kind));
const possibleCalls = row => [...new Set([...row.owners].flatMap(id => [...(calls.get(id) ?? [])]))].sort();
const foreign = [...new Map(foreignRows.map(r => [`${r.file}:${r.at}:${r.code}:${r.message}`, {...r, owners: new Set([r.owner])}])).values()]
  .sort((a, b) => a.code.localeCompare(b.code) || a.file.localeCompare(b.file) || a.at - b.at);
const scoped = [...modules.values()].filter(m => m.file.startsWith(source + '/')).sort((a, b) => a.file.localeCompare(b.file));
const digest = createHash('sha256'); for (const m of scoped) digest.update(shown(m.file) + '\0' + m.text + '\0');
const sourceHash = digest.digest('hex');
const dependencies = [...modules.values()].filter(m => !m.file.startsWith(source + '/')).sort((a, b) => a.file.localeCompare(b.file));
const dependencyDigest = createHash('sha256');
for (const m of dependencies) dependencyDigest.update(shown(m.file) + '\0' + m.text + '\0');
const dependencyHash = dependencyDigest.digest('hex');
const analysisInputs = [join(repo, 'tools/jxl7-build.mjs'), ...['README.md', 'API.md', 'types.d.mts'].map(n => join(source, n))].filter(existsSync);
const moduleHash = m => ({file: shown(m.file), sha256: createHash('sha256').update(m.text).digest('hex')});
mkdirSync(dirname(manifestOutput), {recursive: true});
writeFileSync(manifestOutput, JSON.stringify({source: sourceLabel, sourceHash,
  files: scoped.map(moduleHash), dependencyHash, dependencies: dependencies.map(moduleHash),
  analysis_inputs: analysisInputs.map(file => ({file: shown(file), sha256: createHash('sha256').update(readFileSync(file)).digest('hex')}))}, null, 2) + '\n');
const cell = value => String(value).replace(/\t/g, '\\t').replace(/\r?\n/g, '\\n');
mkdirSync(dirname(output), {recursive: true});
writeFileSync(output, ['code\tmessage\tfile\tline\tpublic_calls\treach\tconstruction_site\tcreation_kind\tcode_resolution', ...unique.map(r => [r.code, r.message,
  shown(r.file), r.line, possibleCalls(r).join(';'), possibleCalls(r).length ? 'possible: static identifier graph' : 'no public static path', r.creation, r.kind,
  r.dynamic ? 'dynamic factory or forwarding; originating code unresolved' : r.specialized.size ? 'code parameter at ' + [...r.specialized].sort().join(';') : 'literal or static factory'].map(cell).join('\t'))].join('\n') + '\n');
mkdirSync(dirname(foreignOutput), {recursive: true});
writeFileSync(foreignOutput, ['code\tmessage\tfile\tline\tpublic_calls\treach\tconstruction_site\tcreation_kind', ...foreign.map(r => [r.code, r.message,
  shown(r.file), r.line, possibleCalls(r).join(';'), possibleCalls(r).length ? 'possible: static identifier graph' : 'no public static path', r.creation, r.kind].map(cell).join('\t'))].join('\n') + '\n');
const docs = ['README.md', 'API.md'].map(n => join(source, n)).filter(existsSync);
const documented = new Map();
for (const file of docs) for (const [i, line] of readFileSync(file, 'utf8').split('\n').entries())
  for (const match of line.matchAll(/\bJXL_[A-Z0-9_]+\b/g)) (documented.get(match[0]) ?? documented.set(match[0], []).get(match[0])).push(`${shown(file)}:${i + 1}`);
const emitted = [...new Set(unique.map(r => r.code).filter(codeName))].sort(), absent = emitted.filter(code => !documented.has(code));
const stale = [...documented.keys()].filter(code => !emitted.includes(code));
const counts = new Map(); for (const r of unique) if (codeName(r.code)) counts.set(r.code, (counts.get(r.code) ?? 0) + 1);
const meanings = {
  JXL_ARCHIVE_STAGE_UNRESOLVED: 'An originals archive write has no definitive acknowledgement; reconcile its staging record before removing the integration or its data.',
  JXL_ARCHIVE_UNRESOLVED: 'An originals replacement, restoration, or removal has not acknowledged completion; keep the integration installed and reconcile that operation.',
  JXL_BUSY: 'An image job, originals operation, or removal is still active or changed concurrently; finish it or retry the operation against current state.',
  JXL_CLOSED: 'A queue is closed or closing, or a configured module is closing; create a new queue for queue work, or wait for the module’s close() before calling it again.',
  JXL_DECODE: 'A JPEG XL decoding result or structure is invalid; check the input file and the configured decoder.',
  JXL_DIMENSIONS: 'Image geometry is invalid, inconsistent, or over the selected pixel bound; supply matching whole-pixel dimensions or change maxPixels.',
  JXL_INPUT: 'Image bytes, samples, source records, or integration data cannot be admitted; supply the input shape named by the message.',
  JXL_INTERNAL: 'The package or an integration encountered an inconsistent internal result; report the operation and a reproducing input.',
  JXL_IO: 'A file or storage read, write, listing, or acknowledgement failed; restore access or reconcile the named operation before retrying.',
  JXL_JPEG: 'JPEG bytes or markers are invalid or incomplete; supply a complete valid JPEG.',
  JXL_LIMIT: 'An input, container, or request exceeds an admission budget; reduce that work or raise the named configurable bound.',
  JXL_MEMORY: 'The host, queue, or configured retained-memory budget cannot admit the work; reduce concurrent work or raise the named configured budget.',
  JXL_OPERATION: 'An internal dispatch operation is unknown; this source site has no public static path and declared() maps this code to JXL_INTERNAL.',
  JXL_OPTIONS: 'An option, callback, or configuration value is invalid; use the names and values identified by the message.',
  JXL_PLATFORM: 'The host lacks a required canvas, decoder, worker, or other capability; perform the setup named by the message or use a capable host.',
  JXL_POLICY_CHANGED: 'The EmDash originals setting changed during the operation; read its current progress.',
  JXL_RECONSTRUCTION: 'JPEG reconstruction is absent or does not reproduce the original; restore a result made by recompress(), or decode its pixels.',
  JXL_SETUP: 'The command line cannot find or safely update the integration configuration or package files; repair the named setup and rerun the command.',
  JXL_TARGET: 'The encoded or supplied result does not meet its requested size, fidelity, or preservation claim; use the matching original or revise the target named in the message.',
  JXL_UNSUPPORTED: 'The requested input or feature combination is not supported by this operation; use the module, input, or settings named in the message.',
  JXL_WASM: 'The host lacks WebAssembly SIMD or refuses WebAssembly execution; enable the required capability or use the permitted deployment condition.',
  JXL_WEBGPU: 'Required WebGPU is unavailable or cannot perform the job; use a supported device or leave webgpu out.',
  JXL_WORKER: 'A worker could not start, finish, or exchange a valid request; allow the required worker source or repair the host worker setup.',
};
const report = [`# AS95 documentation differences`, '', `Source: ${sourceLabel}.`, `Source content SHA-256: \`${sourceHash}\` (${scoped.length} source modules, sorted path + NUL + content + NUL).`, '',
  `Factory expansion and reach also read ${dependencies.length} imported modules outside the creation-site scope; their content SHA-256 is \`${dependencyHash}\`. The manifest records those modules and the build, documentation, and declaration inputs separately.`, '',
  'Regenerate: `node repo/tools/jxl-error-catalogue.mjs --source repo/images/jxl/v7 --out handover/returns/jobs/as95/codes.tsv --ref <source-ref>`.', '',
  `The catalogue records ${unique.length} creation/factory-call rows and ${emitted.length} concrete codes; ${unique.filter(r => r.dynamic).length} rows have a dynamic or unresolved code (\`JXL_*\`).`, '',
  'Reach is a conservative graph of function and value references, including lexical bindings for nested factories, imported aliases, re-exports, package self-imports, literal dynamic imports, browser entries, and literal module descriptors; it lists possible callers, not an exercised path.',
  `The public roots are the ${roots.length - 1} build-declared package entries plus the CLI; methods and callbacks returned by a factory share the factory’s possible callers. ${unique.filter(r => !possibleCalls(r).length).length} rows have no public static path, which is an analysis result, not proof that code is unused.`,
  'Creation coverage includes literal code calls, Error/TypeError constructors with code assignments, code/message reasons, direct code assignments, single-expression error/reason factories (including nested lexical factories, imported aliases, defaults, code remapping, prefix/action templates), EmDash PluginRouteError constructors, and explicit code overrides. Factory calls retain the actual construction site.',
  `Known literal/default code arguments are specialized at ${unique.filter(r => r.specialized.size).length} helper rows; code_resolution identifies their call sites. A literal parameter guard can exclude an impossible branch, such as snapshotArray’s exact-length refusal when no length is requested; other control flow remains conservative.`,
  'Messages are authored templates: runtime values remain as ${expressions}. The static CLI word table is expanded; arbitrary callbacks, computed imports, general control flow, value flow through object properties, nonliteral code construction, and reflective dispatch are unresolved. Dynamic factory/forwarding rows retain unresolved templates or the originating message and code; a caller’s forwarded code is not asserted to be authored by this package. Tests, fixtures under jobs/bench, and the registry are excluded from production-source enumeration.', '',
  `Non-JXL coded errors are recorded separately in non-jxl-codes.tsv: ${foreign.length} rows and ${new Set(foreign.map(r => r.code)).size} concrete codes. These application/framework/storage codes are not included in the JXL code list or its documentation comparison; the JXL list is not asserted to be the complete public error-code set. Renaming a code used by storage or route consumers changes behavior and requires their owning contract to be reviewed.`, '',
  `Read: ${docs.map(shown).map(p => '\`' + p + '\`').join(', ') || 'no README.md or API.md'}; ${existsSync(join(source, 'API.md')) ? 'API.md exists.' : 'API.md does not exist in this source.'}`, '',
  'No README words were edited.', '', '| Code | Meaning and action found in source | Static scope | Documentation |', '|---|---|---|---|',
  ...emitted.map(code => {
    const sites = unique.filter(r => r.code === code), callers = new Set(sites.flatMap(possibleCalls));
    const scope = !callers.size ? 'No public static path' : [...callers].every(c => c.startsWith('rapier-jxl/emdash#')) ? 'EmDash integration' : [...callers].every(c => c.startsWith('CLI#')) ? 'Command line' : 'Package calls';
    return `| \`${code}\` | ${meanings[code] ?? 'Read the creation messages in codes.tsv.'} | ${scope}; ${counts.get(code)} rows | ${documented.has(code) ? [...new Set(documented.get(code))].map(s => '\`' + s + '\`').join(', ') : 'Absent from README and API.md.'} |`;
  }), '',
  `Undocumented concrete codes: ${absent.length}. Documented codes without a concrete creation in the scoped source: ${stale.length ? stale.map(c => '\`' + c + '\`').join(', ') : 'none'}.`, '',
  'The README mentions example codes rather than providing a complete list; those examples are present in the source and are not themselves incorrect.',
  'README line 293 says errors carry a code and gives JXL_INPUT, JXL_OPTIONS, JXL_WASM, and JXL_WEBGPU as examples; the resolved concrete source codes and their meanings are in the table above.',
  'README line 180 describes JXL_MEMORY only for per-call memory admission; the source also uses it for host allocation refusals, full queues, and retained-output budgets.',
  'README line 313 associates JXL_WASM with unavailable WebAssembly SIMD; this is correct, and source also uses the code when host policy refuses WebAssembly execution.',
  'The core declared() boundary preserves its declared codes, maps JXL_BUSY and JXL_OPERATION to JXL_INTERNAL, and maps other undeclared codes to JXL_INTERNAL; EmDash and CLI also return their own codes directly.',
  'The table above summarizes each code’s meaning and caller action; codes.tsv retains the authored message templates. Dynamic forwarding sites require the originating code’s meaning; they do not define an additional code.', ''];
const types = join(source, 'types.d.mts');
if (existsSync(types) && readFileSync(types, 'utf8').includes('delivered observers settle before')) report.push(
  '## Callback declaration correction', '',
  '`types.d.mts` originally described preview observer failures as ignored and promises as delaying only the next preview. The corrected contract preserves thrown/rejected caller values and waits for delivered observers before success, while aborting remains prompt; `JobOptions.onProgress` now permits `PromiseLike<void>`. The source declarations were corrected with the behavior; the README has no corresponding promise to ignore observer failures.', '');
mkdirSync(dirname(docsOutput), {recursive: true});
writeFileSync(docsOutput, report.join('\n'));
console.log(JSON.stringify({source: sourceLabel, sourceHash, files: scoped.length, dependencyHash, dependencyFiles: dependencies.length,
  rows: unique.length, concreteCodes: emitted, dynamicRows: unique.filter(r => r.dynamic).length,
  noPublicPath: unique.filter(r => !possibleCalls(r).length).length, specializedRows: unique.filter(r => r.specialized.size).length,
  nonJxlRows: foreign.length, nonJxlCodes: [...new Set(foreign.map(r => r.code))].sort(),
  undocumented: absent, documentedWithoutCreation: stale, output, documentation: docsOutput, manifest: manifestOutput, nonJxl: foreignOutput}, null, 2));

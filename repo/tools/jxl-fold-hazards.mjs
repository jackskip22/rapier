// SPDX-License-Identifier: MIT
import {readFileSync, readdirSync, statSync} from 'node:fs';
import {join, dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import acorn from '../agent/vendor/acorn.mjs';

const constant = n => n && (n.type === 'Literal' && !n.regex || n.type === 'Identifier' && n.name === 'undefined' ||
  n.type === 'UnaryExpression' && n.operator === 'void' && n.argument.type === 'Literal' || n.type === 'ArrayExpression' && !n.elements.length ||
  n.type === 'AssignmentExpression' && n.operator === '=' && constant(n.right));
function hasChainAfter(fn, end) {
  let yes = false;
  const visit = n => {
    if (yes || !n || typeof n.type !== 'string') return;
    if ((n.type === 'ChainExpression' || n.optional) && n.start >= end) { yes = true; return; }
    for (const k in n) { if (k === 'loc') continue; const c = n[k]; if (Array.isArray(c)) c.forEach(visit); else if (c && typeof c.type === 'string') visit(c); }
  };
  visit(fn.body);
  return yes;
}
const FUNCTION = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);

export function hazards(source) {
  const ast = acorn.parse(source, {ecmaVersion: 'latest', sourceType: 'module', locations: true});
  const found = [];
  const functions = [];
  const lineOf = n => n.loc.start.line;
  const declare = (scope, name, init) => scope.vars.set(name, {fn: scope.fn, init, closureAssigns: [], ownAssigned: false, reads: []});
  const patternNames = (p, out = []) => {
    if (!p) return out;
    if (p.type === 'Identifier') out.push(p.name);
    else if (p.type === 'ObjectPattern') p.properties.forEach(q => patternNames(q.value ?? q.argument, out));
    else if (p.type === 'ArrayPattern') p.elements.forEach(q => patternNames(q, out));
    else if (p.type === 'AssignmentPattern') patternNames(p.left, out);
    else if (p.type === 'RestElement') patternNames(p.argument, out);
    return out;
  };
  const lookup = (scope, name) => { for (let s = scope; s; s = s.parent) if (s.vars.has(name)) return s.vars.get(name); return null; };
  const all = [];
  function walk(n, scope, parent, key) {
    if (!n || typeof n.type !== 'string') return;
    let inner = scope;
    if (FUNCTION.has(n.type)) {
      inner = {fn: n, parent: scope, vars: new Map()};
      if (n.type !== 'ArrowFunctionExpression' && n.id && n.type === 'FunctionExpression') declare(inner, n.id.name, null);
      for (const p of n.params) for (const name of patternNames(p)) { declare(inner, name, undefined); inner.vars.get(name).param = true; }
      if (n.type === 'FunctionDeclaration' && n.id) scope.vars.set(n.id.name, scope.vars.get(n.id.name) ?? {fn: scope.fn, init: null, closureAssigns: [], ownAssigned: false, reads: [], declaration: true});
    } else if (n.type === 'BlockStatement' || n.type === 'ForStatement' || n.type === 'ForOfStatement' || n.type === 'ForInStatement' || n.type === 'Program' || n.type === 'CatchClause') {
      inner = {fn: scope.fn, parent: scope, vars: new Map(), block: true};
      if (n.type === 'CatchClause') for (const name of patternNames(n.param)) declare(inner, name, null);
    }
    if (n.type === 'VariableDeclaration') {
      let target = scope; if (n.kind === 'var') while (target.block && target.parent) target = target.parent;
      for (const d of n.declarations) for (const name of patternNames(d.id)) { declare(target, name, d.init); const v = target.vars.get(name); v.declared = n.kind; v.constInit = d.init ? constant(d.init) : false; }
    }
    if (n.type === 'AssignmentExpression' && n.left.type === 'Identifier') {
      const v = lookup(scope, n.left.name);
      if (v) { if (n.operator === '=' && constant(n.right) || n.operator === '=' && n.right.type === 'AssignmentExpression') { if (scope.fn !== v.fn) v.closureAssigns.push({fn: scope.fn, node: n}); else v.ownAssigned = true; } else v.ownAssigned = true; }
    }
    if (n.type === 'Identifier' && parent && !(parent.type === 'MemberExpression' && key === 'property' && !parent.computed) &&
        !(parent.type === 'Property' && key === 'key' && !parent.computed) && !(parent.type === 'AssignmentExpression' && key === 'left') &&
        !(parent.type === 'VariableDeclarator' && key === 'id') && !FUNCTION.has(parent.type) && parent.type !== 'MethodDefinition') {
      const v = lookup(scope, n.name); if (v) v.reads.push({fn: scope.fn, node: n});
    }
    for (const k in n) {
      if (k === 'loc') continue;
      const c = n[k];
      if (Array.isArray(c)) c.forEach(x => walk(x, inner, n, k)); else if (c && typeof c.type === 'string') walk(c, inner, n, k);
    }
    if (inner !== scope) all.push(inner);
  }
  const root = {fn: null, parent: null, vars: new Map()};
  walk(ast, root, null, null);
  for (const scope of all) for (const [name, v] of scope.vars) {
    if (v.ownAssigned || !v.closureAssigns.length) continue;
    const assigning = new Set(v.closureAssigns.map(a => a.fn));
    const outside = v.reads.filter(r => !assigning.has(r.fn));
    if (!outside.length) continue;
    const chained = v.closureAssigns.some(a => hasChainAfter(a.fn, a.node.end));
    found.push({name, line: lineOf(v.closureAssigns[0].node), reads: outside.map(r => lineOf(r.node)), param: !!v.param, chained});
  }
  return found;
}

function walkFolder(dir, out = []) {
  for (const f of readdirSync(dir)) {
    if (f === 'node_modules' || f === 'test' || f.startsWith('.')) continue;
    const p = join(dir, f), s = statSync(p);
    if (s.isDirectory()) walkFolder(p, out); else if (f.endsWith('.mjs')) out.push(p);
  }
  return out;
}
export function allHazards(folders) {
  const out = [];
  for (const file of folders.flatMap(f => walkFolder(f))) {
    let list; try { list = hazards(readFileSync(file, 'utf8').replace(/^#![^\n]*\n/, '')); } catch (error) { throw new Error(`${file}: the fold scan could not read it: ${error.message}`, {cause: error}); }
    for (const h of list) out.push({file, ...h});
  }
  return out;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const here = dirname(fileURLToPath(import.meta.url));
  const found = allHazards(process.argv.length > 2 ? process.argv.slice(2).map(p => resolve(p)) : [resolve(here, '../images/jxl')]);
  for (const h of found) console.log(`${h.file.replace(resolve(here, '..') + '/', '')}:${h.line}  ${h.param ? 'param' : 'let'}${h.chained ? '+chain' : ''} ${h.name}  read outside at ${h.reads.join(',')}`);
  console.log(found.length + ' site(s)');
  process.exitCode = found.length ? 1 : 0;
}

export function deadCallSites(code) {
  const dead = n => n.type === 'Literal' && n.value === null && !n.regex || n.type === 'Identifier' && n.name === 'undefined' ||
    n.type === 'UnaryExpression' && n.operator === 'void' && n.argument.type === 'Literal';
  const sites = [];
  const walk = n => {
    if (!n || typeof n.type !== 'string') return;
    if (n.type === 'CallExpression' && !n.optional && dead(n.callee))
      sites.push(code.slice(n.callee.start, n.callee.end) + '(' + n.arguments.map(a => code.slice(a.start, a.end)).join(',') + ')');
    for (const key in n) { const v = n[key]; if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === 'object') walk(v); }
  };
  walk(acorn.parse(code, {ecmaVersion: 'latest', sourceType: 'module'}));
  return sites;
}
export function newDeadCalls(base, code) {
  const held = new Map();
  for (const site of deadCallSites(base)) held.set(site, (held.get(site) ?? 0) + 1);
  const added = [];
  for (const site of deadCallSites(code)) { const n = held.get(site) ?? 0; if (n) held.set(site, n - 1); else added.push(site); }
  return added;
}

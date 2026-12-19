// SPDX-License-Identifier: MIT
import {dirname, resolve} from 'node:path';
import acorn from '../agent/vendor/acorn.mjs';

const FOLDED = ['unit', 'carried', 'stage'];
const quiet = node => !node || node.type === 'Literal' || node.type === 'Identifier' || node.type === 'ThisExpression' ||
  node.type === 'ArrowFunctionExpression' || node.type === 'FunctionExpression' ||
  node.type === 'TemplateLiteral' && node.expressions.every(quiet) ||
  node.type === 'UnaryExpression' && node.operator !== 'delete' && quiet(node.argument) ||
  (node.type === 'BinaryExpression' || node.type === 'LogicalExpression') && quiet(node.left) && quiet(node.right) ||
  node.type === 'ConditionalExpression' && quiet(node.test) && quiet(node.consequent) && quiet(node.alternate) ||
  node.type === 'ObjectExpression' && node.properties.every(p => p.type === 'Property' && !p.computed && quiet(p.value));

export function journalImports(text, {file, journal}) {
  const names = new Map();
  for (const node of acorn.parse(text, {ecmaVersion: 'latest', sourceType: 'module'}).body) {
    if (node.type !== 'ImportDeclaration' || !/^\.\.?\//.test(node.source.value) || resolve(dirname(file), node.source.value) !== resolve(journal)) continue;
    for (const spec of node.specifiers) if (spec.type === 'ImportSpecifier') names.set(spec.local.name, spec.imported.name ?? spec.imported.value);
  }
  return names;
}

export function unsteppedSource(text, {file, journal}) {
  const names = journalImports(text, {file, journal}), imported = new Map([...names].filter(([, name]) => FOLDED.includes(name)));
  for (const [local, name] of names) if (name === 'journaling') text = text.replace(new RegExp('(?<![\\w$.])' + local.replace(/\$/g, '\\$') + '\\(\\)', 'g'), 'false');
  if (!imported.size) return text;
  for (;;) {
    const calls = [];
    (function walk(node) {
      if (!node || typeof node.type !== 'string') return;
      const call = node.type === 'YieldExpression' && node.delegate ? node.argument : null;
      if (call?.type === 'CallExpression' && call.callee.type === 'Identifier' && imported.has(call.callee.name) && call.arguments.length >= 2 &&
        call.arguments[1].type !== 'SpreadElement' && [call.arguments[0], ...call.arguments.slice(2)].every(quiet)) calls.push(node);
      for (const value of Object.values(node)) for (const child of Array.isArray(value) ? value : [value]) if (child && typeof child === 'object') walk(child);
    })(acorn.parse(text, {ecmaVersion: 'latest', sourceType: 'module'}));
    const inners = calls.filter(outer => !calls.some(inner => inner !== outer && inner.start >= outer.start && inner.end <= outer.end)).sort((a, b) => b.start - a.start);
    if (!inners.length) return text;
    for (const y of inners) {
      const work = y.argument.arguments[1], arrow = work.type === 'ArrowFunctionExpression' && !work.params.length && !work.async && work.body.type !== 'BlockStatement';
      const run = arrow ? '(' + text.slice(work.body.start, work.body.end) + ')' : '(' + text.slice(work.start, work.end) + ')()';
      text = text.slice(0, y.start) + (imported.get(y.argument.callee.name) === 'stage' ? '(yield* ' + run + ')' : '(' + run + ')') + text.slice(y.end);
    }
  }
}

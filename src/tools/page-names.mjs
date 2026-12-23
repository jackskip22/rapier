// SPDX-License-Identifier: AGPL-3.0-only
import acorn from '../agent/vendor/acorn.mjs';
import {lexicalBindings} from './engine-census.mjs';

const root = pattern => pattern.type === 'Identifier' ? [pattern.name]
  : pattern.type === 'ObjectPattern' ? pattern.properties.flatMap(row => root(row.value || row.argument))
  : pattern.type === 'ArrayPattern' ? pattern.elements.filter(Boolean).flatMap(root)
  : pattern.type === 'AssignmentPattern' ? root(pattern.left) : pattern.type === 'RestElement' ? root(pattern.argument) : [];

export const exportedNames = text => acorn.parse(text, {ecmaVersion: 'latest', sourceType: 'module'}).body
  .filter(node => node.type === 'ExportNamedDeclaration')
  .flatMap(({declaration, specifiers}) => declaration
    ? declaration.declarations ? declaration.declarations.flatMap(row => root(row.id)) : [declaration.id.name]
    : specifiers.map(row => row.exported.name));

export function unboundNames(program, exported) {
  const lexical = lexicalBindings(acorn.parse(program, {ecmaVersion: 'latest', locations: true})), missing = new Set();
  for (const node of lexical.nodes) if (node.type === 'Identifier' && exported.has(node.name) && lexical.isReference(node) &&
      lexical.parents.get(node)?.operator !== 'typeof' && !lexical.bindingAt(node.name, node)) missing.add(node.name);
  return [...missing].sort();
}

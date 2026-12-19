// SPDX-License-Identifier: AGPL-3.0-only
import acorn from '../agent/vendor/acorn.mjs';

const sources = new Map();
export function topLevelDeclarations(source) {
  if (sources.has(source)) {
    const found = sources.get(source);
    sources.delete(source); sources.set(source, found);
    return found;
  }
  const declarations = Object.freeze(acorn.parse(source, {ecmaVersion: 'latest', sourceType: 'script'}).body
    .filter(node => node.type === 'FunctionDeclaration' || node.type === 'VariableDeclaration')
    .map(node => Object.freeze({type: node.type, start: node.start, end: node.end,
      ...(node.type === 'FunctionDeclaration' ? {id: Object.freeze({name: node.id.name})}
        : {declarations: Object.freeze(node.declarations.map(value => Object.freeze({id: Object.freeze({name: value.id.name})})))})})));
  if (sources.size === 8) sources.delete(sources.keys().next().value);
  sources.set(source, declarations);
  return declarations;
}

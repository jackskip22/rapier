// SPDX-License-Identifier: AGPL-3.0-only
import {readFileSync} from 'node:fs';
import acorn from '../agent/vendor/acorn.mjs';

export function serialWitness(path) {
  let tree;
  try { tree = acorn.parse(readFileSync(path, 'utf8'), {ecmaVersion: 'latest', sourceType: 'module'}); }
  catch { return true; }
  for (const node of tree.body) {
    if (node.type === 'ExportAllDeclaration') return true;
    if (node.type !== 'ExportNamedDeclaration') continue;
    if (node.specifiers.some(item => item.exported?.name === 'serial' || item.exported?.value === 'serial')) return true;
    const declaration = node.declaration;
    if (declaration?.id?.name === 'serial') return true;
    for (const item of declaration?.declarations || []) if (item.id.name === 'serial') {
      return !(declaration.kind === 'const' && item.init?.type === 'Literal' && item.init.value === false);
    }
  }
  return false;
}

// SPDX-License-Identifier: AGPL-3.0-only
import {parseTree} from './parse-cache.mjs';
import {lexicalBindings} from './engine-census.mjs';
import {cachedCodeIdentitySync, cachedStepSync, keepStepSync, runtimeIdentitySync, sha256, stepKey} from './build-cache.mjs';

const root = pattern => pattern.type === 'Identifier' ? [pattern.name]
  : pattern.type === 'ObjectPattern' ? pattern.properties.flatMap(row => root(row.value || row.argument))
  : pattern.type === 'ArrayPattern' ? pattern.elements.filter(Boolean).flatMap(root)
  : pattern.type === 'AssignmentPattern' ? root(pattern.left) : pattern.type === 'RestElement' ? root(pattern.argument) : [];

export const exportedNames = text => parseTree(text, 'module').body
  .filter(node => node.type === 'ExportNamedDeclaration')
  .flatMap(({declaration, specifiers}) => declaration
    ? declaration.declarations ? declaration.declarations.flatMap(row => root(row.id)) : [declaration.id.name]
    : specifiers.map(row => row.exported.name));

function sliceScopeSummary(slice, tool, runtime) {
  const key = stepKey('unbound-slice', {tool, runtime, slice: sha256(slice)});
  const hit = cachedStepSync(key, v => v && Array.isArray(v.declared) && Array.isArray(v.free));
  if (hit) return hit;
  const lexical = lexicalBindings(parseTree(slice, {sourceType: 'script', cache: false}));
  const declared = new Set(), free = new Set();
  for (const binding of lexical.bindings) if (binding.scope.kind === 'program') declared.add(binding.name);
  for (const node of lexical.nodes) if (node.type === 'Identifier' && lexical.isReference(node) &&
      lexical.parents.get(node)?.operator !== 'typeof' && !lexical.bindingAt(node.name, node)) free.add(node.name);
  const summary = {declared: [...declared], free: [...free]};
  keepStepSync(key, summary);
  return summary;
}

export function unboundNames(program, exported) {
  const tool = cachedCodeIdentitySync([import.meta.url]), runtime = runtimeIdentitySync();
  const key = stepKey('unbound-names', {
    tool, runtime,
    program: sha256(program),
    exported: [...exported].sort(),
  });
  const hit = cachedStepSync(key, Array.isArray);
  if (hit) return hit;
  const {free} = sliceScopeSummary(program, tool, runtime);
  const result = free.filter(name => exported.has(name)).sort();
  keepStepSync(key, result);
  return result;
}

export function unboundNamesMany(slices, exported) {
  const tool = cachedCodeIdentitySync([import.meta.url]), runtime = runtimeIdentitySync();
  const nonEmpty = slices.filter(Boolean);
  const wholeKey = stepKey('unbound-many', {
    tool, runtime,
    slices: nonEmpty.map(sha256),
    exported: [...exported].sort(),
  });
  const hit = cachedStepSync(wholeKey, Array.isArray);
  if (hit) return hit;
  const declared = new Set(), free = new Set();
  for (const slice of nonEmpty) {
    const summary = sliceScopeSummary(slice, tool, runtime);
    for (const name of summary.declared) declared.add(name);
    for (const name of summary.free) if (exported.has(name)) free.add(name);
  }
  const result = [...free].filter(name => !declared.has(name)).sort();
  keepStepSync(wholeKey, result);
  return result;
}

// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
import acorn from '../agent/vendor/acorn.mjs';
import {PARTS, PART_IDS, partition} from './parts.mjs';
import * as flowchartCore from '../draw/flowchart-core.mjs';
import * as flowchartEdit from '../draw/flowchart-edit.mjs';
import * as flowchartFacade from '../draw/flowchart.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function collectDeps(entryPaths) {
  const deps = new Map();
  const order = [];
  const seen = new Set();
  function visit(rel) {
    if (seen.has(rel)) return;
    seen.add(rel);
    const full = path.join(ROOT, rel);
    if (!fs.existsSync(full)) return;
    const src = fs.readFileSync(full, 'utf8');
    const tree = acorn.parse(src, {ecmaVersion: 'latest', sourceType: 'module'});
    const list = [];
    for (const node of tree.body) {
      if ((node.type === 'ImportDeclaration' || node.type === 'ExportNamedDeclaration' || node.type === 'ExportAllDeclaration') && node.source?.value) {
        const spec = node.source.value;
        if (!spec.startsWith('.')) continue;
        const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(rel), spec));
        list.push(resolved);
        visit(resolved);
      }
    }
    deps.set(rel, list);
    order.push(rel);
  }
  for (const entry of entryPaths) visit(entry);
  return {deps, order};
}

function readCoreRootsFromBuild(buildSrc) {
  const roots = new Set([
    'draw/font-brotli.mjs',
    'images/crc32.mjs',
    'shell/worker-execution.mjs',
    'shell/fonts/docx-fonts.mjs',
  ]);
  for (const m of buildSrc.matchAll(/^await bundle\('([^']+)'\);/gm)) roots.add(m[1]);
  const globalsBlock = /const globals = \{([^}]+)\};/.exec(buildSrc)?.[1] || '';
  for (const m of globalsBlock.matchAll(/:\s*'([^']+)'/g)) roots.add(m[1]);
  for (const m of buildSrc.matchAll(/^globals\.[A-Za-z0-9_]+\s*=\s*'([^']+)';/gm)) roots.add(m[1]);
  const slicesBlock = /const coreGlobalSlices = \{([^}]+)\};/.exec(buildSrc)?.[1] || '';
  for (const m of slicesBlock.matchAll(/:\s*'([^']+)'/g)) roots.add(m[1]);
  const partPaths = new Set(PARTS.flatMap(p => [...Object.values(p.globals), ...(p.roots || [])]));
  return [...roots].filter(r => !partPaths.has(r));
}

test('Rank 12 manifest and module partition: draw/flowchart-raise.mjs and raiseFlowchart move out of core into drawing', () => {
  assert.ok(PART_IDS.includes('drawing'));
  const drawing = PARTS.find(row => row.id === 'drawing');
  assert.ok(drawing);
  assert.equal(drawing.fetched, undefined, 'drawing stays carried for saved copies');
  assert.equal(drawing.globals.RapierFlowchartEdit, 'draw/flowchart-edit.mjs');

  const coreSrc = fs.readFileSync(path.join(ROOT, 'draw/flowchart-core.mjs'), 'utf8');
  assert.equal(coreSrc.includes('flowchart-raise.mjs'), false, 'flowchart-core.mjs does not import flowchart-raise.mjs');
  assert.equal(flowchartCore.raiseFlowchart, undefined, 'flowchart-core.mjs drops raiseFlowchart');
  assert.equal(typeof flowchartEdit.raiseFlowchart, 'function', 'flowchart-edit.mjs exports raiseFlowchart');
  assert.equal(flowchartFacade.raiseFlowchart, flowchartEdit.raiseFlowchart, 'flowchart.mjs re-exports raiseFlowchart from flowchart-edit.mjs');

  const buildSrc = fs.readFileSync(path.join(ROOT, 'tools/build.mjs'), 'utf8');
  const coreRoots = readCoreRootsFromBuild(buildSrc);
  const partRoots = PARTS.map(part => [part.id, [...Object.values(part.globals), ...(part.roots || [])]]);
  const allEntries = [...coreRoots, ...partRoots.flatMap(([, roots]) => roots)];
  const {deps, order} = collectDeps(allEntries);
  const partNeeds = new Map(PARTS.filter(part => part.needs).map(part => [part.id, part.needs]));
  const {core, owner} = partition({roots: coreRoots, partRoots, deps, order, partNeeds});

  assert.equal(core.has('draw/flowchart-core.mjs'), true, 'flowchart-core.mjs stays in core for first-open rendering');
  assert.equal(core.has('draw/flowchart-raise.mjs'), false, 'flowchart-raise.mjs is out of core');
  assert.equal(owner.get('draw/flowchart-raise.mjs'), 'drawing', 'flowchart-raise.mjs is owned by drawing part');
  assert.equal(core.has('draw/flowchart-edit.mjs'), false, 'flowchart-edit.mjs is out of core');
  assert.equal(owner.get('draw/flowchart-edit.mjs'), 'drawing', 'flowchart-edit.mjs is owned by drawing part');
});

test('Rank 12 runtime behavior: passive renderFlowchart works in core, drawing attaches raiseFlowchart on load, and carried copies include drawing', () => {
  const rendered = flowchartCore.renderFlowchart('flowchart LR\nA[Write] --> B{Ship?}\nB -->|Yes| C([Done])');
  assert.equal(rendered.ok, true, 'passive flowchart rendering works from core without drawing');
  assert.ok(rendered.svg.includes('<svg'), 'rendered SVG present on first open');

  const raised = flowchartEdit.raiseFlowchart(rendered.recipe);
  assert.equal(raised.ok, true, 'raiseFlowchart reconstructs Mermaid source from recipe');
  assert.equal(raised.graph.direction, 'LR');
  assert.equal(raised.positionsKept, true);

  const editorSrc = fs.readFileSync(path.join(ROOT, 'draw/flowchart-editor.js'), 'utf8');
  const ctx = vm.createContext({
    RapierFlowchart: Object.freeze({...flowchartCore}),
    RapierFlowchartEdit: Object.freeze({...flowchartEdit}),
    RapierDrawCore: {_rapierDrawTextLayout: () => ({lines: ['']})},
    document: {addEventListener: () => {}},
    window: {addEventListener: () => {}},
    AbortController,
  });
  ctx.globalThis = ctx;
  assert.equal(ctx.RapierFlowchart.raiseFlowchart, undefined, 'core RapierFlowchart starts without raiseFlowchart');
  vm.runInContext(editorSrc, ctx);
  assert.equal(ctx.RapierFlowchart.raiseFlowchart, flowchartEdit.raiseFlowchart, 'loading drawing merges raiseFlowchart onto RapierFlowchart');

  const shareSrc = fs.readFileSync(path.join(ROOT, 'editor/share.js'), 'utf8');
  assert.ok(shareSrc.includes("RapierParts.element('drawing')") || shareSrc.includes("readPart('drawing')"), 'editor/share.js carries drawing part');
  const wrapSrc = fs.readFileSync(path.join(ROOT, 'skills/rapier-html/wrap.mjs'), 'utf8');
  assert.ok(wrapSrc.includes("'rapier-part-drawing'"), 'wrap.mjs carries rapier-part-drawing');
  const gradleSrc = fs.readFileSync(path.join(ROOT, 'android/app/build.gradle.kts'), 'utf8');
  assert.ok(gradleSrc.includes('"rapier-drawing-*.txt"'), 'Android stages rapier-drawing-*.txt');
});

// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
import acorn from '../agent/vendor/acorn.mjs';
import {PARTS, PART_IDS, partition} from './parts.mjs';
import * as kernel from '../agent/kernel.mjs';
import * as kernelCore from '../agent/kernel-core.mjs';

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

test('Rank 6 manifest and module partition: agent/markdown.mjs, agent/visual.mjs, and agent/paint-undo.mjs move out of core into agent', () => {
  assert.ok(PART_IDS.includes('agent'));
  const agent = PARTS.find(row => row.id === 'agent');
  assert.ok(agent);
  assert.equal(agent.fetched, undefined, 'agent stays carried for saved copies with agent history');
  assert.equal(agent.globals.RapierAgentMarkdown, 'agent/markdown.mjs');
  assert.equal(agent.globals.RapierAgentVisual, 'agent/visual.mjs');
  assert.equal(agent.globals.RapierPageRules, 'editor/page-rules.mjs');

  const headingsPath = path.join(ROOT, 'agent/markdown-headings.mjs');
  assert.equal(fs.existsSync(headingsPath), true, 'agent/markdown-headings.mjs exists for core heading level and source worker scan');

  const sourceWorkerSrc = fs.readFileSync(path.join(ROOT, 'editor/source-worker.mjs'), 'utf8');
  assert.equal(sourceWorkerSrc.includes("from '../agent/markdown.mjs'"), false, 'source-worker.mjs does not pull full agent/markdown.mjs into core');
  assert.equal(sourceWorkerSrc.includes("from '../agent/markdown-headings.mjs'"), true, 'source-worker.mjs imports heading scan from agent/markdown-headings.mjs');

  const buildSrc = fs.readFileSync(path.join(ROOT, 'tools/build.mjs'), 'utf8');
  assert.ok(buildSrc.includes("RapierAgentMarkdown: 'agent/markdown-headings.mjs'"), 'coreGlobalSlices binds RapierAgentMarkdown to agent/markdown-headings.mjs');
  assert.equal(/'RapierAgentVisual'\s*:\s*'agent\/visual\.mjs'/.test(buildSrc), false, 'core globals drops RapierAgentVisual');

  const coreRoots = readCoreRootsFromBuild(buildSrc);
  const partRoots = PARTS.map(part => [part.id, [...Object.values(part.globals), ...(part.roots || [])]]);
  const allEntries = [...coreRoots, ...partRoots.flatMap(([, roots]) => roots)];
  const {deps, order} = collectDeps(allEntries);
  const partNeeds = new Map(PARTS.filter(part => part.needs).map(part => [part.id, part.needs]));
  const {core, owner} = partition({roots: coreRoots, partRoots, deps, order, partNeeds});

  assert.equal(core.has('agent/markdown-headings.mjs'), true, 'markdown-headings.mjs stays in core');
  for (const moved of ['agent/markdown.mjs', 'agent/visual.mjs', 'agent/paint-undo.mjs', 'editor/page-rules.mjs']) {
    assert.equal(core.has(moved), false, `${moved} is out of core`);
    assert.equal(owner.get(moved), 'agent', `${moved} is owned by agent part`);
  }

  assert.equal(kernelCore.paintUndoChanges, undefined, 'kernel-core.mjs drops paintUndoChanges');
  assert.equal(typeof kernel.paintUndoChanges, 'function', 'kernel.mjs still exports paintUndoChanges');
});

test('Rank 6 runtime behavior: silent on first open for headings, loads agent on first selective paint undo or Door custody rules', async () => {
  const headings = await import('../agent/markdown-headings.mjs');
  const fullMarkdown = await import('../agent/markdown.mjs');
  assert.equal(headings._rapierOutlineHeadingLevel('## Section Two'), 2);
  assert.equal(headings._rapierOutlineHeadingLevel('Title\n==='), 1);
  assert.equal(headings._rapierOutlineHeadingLevel('Plain text'), 0);
  assert.equal(fullMarkdown._rapierOutlineHeadingLevel, headings._rapierOutlineHeadingLevel);

  const scanned = headings._rapierScanSourceHeadings('# One\n\n```md\n# Ignored\n```\n\n### Three\n', 10);
  assert.equal(scanned.total, 2);
  assert.deepEqual([...new Int32Array(scanned.buffer)], [0, 5, 1, 28, 37, 3]);

  const drawSrc = fs.readFileSync(path.join(ROOT, 'draw/draw.js'), 'utf8');
  const fnStart = drawSrc.indexOf('async function _rapierDrawUndoAct(');
  const fnEnd = drawSrc.indexOf('\nfunction ', fnStart + 1) > 0 ? drawSrc.indexOf('\nfunction ', fnStart + 1) : drawSrc.indexOf('\nasync function ', fnStart + 1);
  assert.ok(fnStart >= 0 && fnEnd > fnStart);
  const undoActSrc = drawSrc.slice(fnStart, fnEnd);

  const partLoads = [];
  const entry = {act: {id: 'act_1'}};
  const makeCtx = shapes => {
    const state = {
      open: true,
      session: 1,
      finishing: false,
      undoStack: [entry],
      recipe: {shapes},
    };
    const ctx = vm.createContext({
      Map,
      Set,
      _rapierDrawState: state,
      _rapierPaintCloseLayer: async () => true,
      _rapierDrawBusy: () => ({human: false}),
      _rapierDrawHistoryProject: () => ({ok: true, before: {shapes: []}, after: {shapes}, later: []}),
      _rapierDrawHistoryCopy: value => structuredClone(value),
      _rapierDrawHistoryEqual: (a, b) => JSON.stringify(a) === JSON.stringify(b),
      _rapierDrawPaintReplay: async shape => ({...shape, paint: {...shape.paint, replay: {...shape.paint.replay, entries: shape.paint.replay.entries.map(r => ({...r, removed: true}))}}}),
      _rapierDrawSelection: () => [],
      _rapierDrawSetSelection: () => {},
      _rapierDrawCommand: fn => { fn(); return true; },
      _rapierPartReady: async id => {
        partLoads.push(id);
        ctx.globalThis.RapierKernel = {paintUndoChanges: kernel.paintUndoChanges};
        return true;
      },
      RapierDrawCore: {_rapierDrawUndoRecipe: (_orig, before) => before},
      RapierLedger: {drawingUndoEntries: current => current.undoStack, drawingHeadEntry: current => current.undoStack.at(-1)},
    });
    ctx.globalThis = ctx;
    ctx.RapierKernel = {};
    vm.runInContext(undoActSrc, ctx);
    return ctx;
  };

  const vectorCtx = makeCtx([{id: 's1', recognized: 'rect'}]);
  const vecRes = await vectorCtx._rapierDrawUndoAct({entry, session: 1});
  assert.deepEqual(partLoads, [], 'selective undo of non-paint shape never loads agent');
  assert.deepEqual({...vecRes}, {outcome: 'applied', unchanged: false, actId: 'act_1'});

  const paintShape = {
    id: 'p1',
    recognized: 'paint',
    geom: {x: 0, y: 0, w: 10, h: 10},
    raster: 'r1',
    paint: {
      px: [10, 10],
      scale: 1,
      replay: {
        px: [10, 10],
        scale: 1,
        entries: [{id: 'e1', actor: 'human', commands: [[1, 2]]}],
      },
    },
  };
  const paintCtx = makeCtx([paintShape]);
  const paintRes = await paintCtx._rapierDrawUndoAct({entry, session: 1});
  assert.deepEqual(partLoads, ['agent'], 'selective undo of paint shape loads agent on first use');
  assert.deepEqual({...paintRes}, {outcome: 'applied', unchanged: false, actId: 'act_1'});

  const shareSrc = fs.readFileSync(path.join(ROOT, 'editor/share.js'), 'utf8');
  assert.ok(shareSrc.includes("RapierParts.element('agent')") || shareSrc.includes("readPart('agent')"), 'Share carries agent when agentHistory is present');
  const gradleSrc = fs.readFileSync(path.join(ROOT, 'android/app/build.gradle.kts'), 'utf8');
  assert.ok(gradleSrc.includes('"rapier-agent-*.txt"'), 'Android stages rapier-agent-*.txt');
});

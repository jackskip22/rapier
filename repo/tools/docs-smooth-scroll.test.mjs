// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import acorn from '../agent/vendor/acorn.mjs';

const ENGINE_RAW = readFileSync(new URL('../editor/engine.js', import.meta.url), 'utf8');

function unwrapEngineBody(source) {
  const open = "const _rapierShellPort = (function () {\n'use strict';\n";
  const close = "\nreturn shellPort;\n\n})();\n";
  const from = source.indexOf(open);
  const to = source.lastIndexOf(close);
  assert.ok(from >= 0 && to > from);
  return source.slice(from + open.length, to);
}

const ENGINE_BODY = unwrapEngineBody(ENGINE_RAW);
const ENGINE_AST = acorn.parse(ENGINE_BODY, {ecmaVersion: 'latest', sourceType: 'script'});

function extractDecls(names) {
  const wanted = new Set(names);
  const chunks = [];
  for (const node of ENGINE_AST.body) {
    if (node.type === 'FunctionDeclaration' && wanted.has(node.id?.name)) {
      chunks.push(ENGINE_BODY.slice(node.start, node.end));
    } else if (node.type === 'VariableDeclaration') {
      for (const d of node.declarations) {
        if (d.id?.type === 'Identifier' && wanted.has(d.id.name)) {
          chunks.push(ENGINE_BODY.slice(node.start, node.end));
          break;
        }
      }
    }
  }
  assert.equal(chunks.length, names.length, `Expected all declarations: ${names.join(', ')}`);
  return chunks.join('\n\n');
}

test('_rapierWysiwygWrapperAtLine resolves >64-block height drift on 3,500 blocks in O(log N) rect reads without returning null', () => {
  const code = extractDecls(['_rapierWysiwygWrapperAtLine']);
  const count = 3500;
  const host = {id: 'editor-blocks', scrollTop: 122600};
  const order = [];
  const entries = new Map();
  let rectCalls = 0;
  for (let i = 0; i < count; i++) {
    const id = String(i + 1);
    order.push(id);
    const wrapper = {
      id,
      isConnected: true,
      hidden: false,
      parentElement: host,
      getBoundingClientRect() {
        rectCalls++;
        const top = i * 64 - host.scrollTop;
        return {top, bottom: top + 64, height: 64};
      },
    };
    entries.set(id, {wrapper});
  }
  const ctx = vm.createContext({
    _rapierWysiwygLedger: {order, entries},
    _rapierWysiwygLedgerIndexAtOffset: offset => Math.min(count - 1, Math.max(0, Math.floor(offset / 80))),
    getComputedStyle: () => ({paddingTop: '0px'}),
    parseFloat,
  });
  vm.runInContext(code, ctx);
  const y = 280;
  const found = ctx._rapierWysiwygWrapperAtLine(host, {top: 0}, y);
  assert.ok(found, 'must locate wrapper even when cumulative drift exceeds 64 blocks');
  assert.equal(found.id, '1921');
  assert.ok(rectCalls <= 24, `expected logarithmic rect probes, got ${rectCalls}`);
});

test('_rapierRefreshOverflowAffordances tracks registered .rapier-hscroll shells without full-document querySelectorAll on scroll sweeps', () => {
  const names = ['_rapierOverflowRuntime', '_rapierRegisterOverflowShell', '_rapierRefreshOverflowAffordances'];
  const code = extractDecls(names);

  let docQsaCalls = 0;
  let updated = [];
  const makeShell = (connected = true) => ({
    isConnected: connected,
    classList: {contains: c => c === 'rapier-hscroll'},
    closest: () => null,
  });
  const liveShell = makeShell(true);
  const deadShell = makeShell(true);

  const ctx = vm.createContext({
    Set, Object,
    document: {
      querySelectorAll() {
        docQsaCalls++;
        return [liveShell];
      },
    },
    requestAnimationFrame: () => 1,
    _rapierOverflowSurface: () => ({dataset: {}, addEventListener() {}}),
    _rapierEnsureOverflowObserver: () => {},
    _rapierOverflowShellNearViewport: () => true,
    _rapierUpdateOverflowShell: sh => updated.push(sh),
  });
  vm.runInContext(code, ctx);
  ctx._rapierRegisterOverflowShell(liveShell);
  ctx._rapierRegisterOverflowShell(deadShell);
  deadShell.isConnected = false;

  ctx._rapierRefreshOverflowAffordances();
  assert.equal(docQsaCalls, 0, 'scroll sweep must not call document.querySelectorAll(".rapier-hscroll")');
  assert.deepEqual(updated, [liveShell], 'live registered overflow shell must still update while disconnected shell is pruned');
});

test('_rapierWysiwygRenderWindowNow wakes the reading-line viewport block in the first render batch', () => {
  const code = extractDecls(['_rapierWysiwygRenderWindowNow']);
  const count = 200;
  const host = {
    id: 'editor-blocks',
    clientHeight: 800,
    scrollTop: 4000,
    dataset: {},
    classList: {contains: c => c === 'editor-area--virtualized'},
    getBoundingClientRect: () => ({top: 0, bottom: 800}),
  };
  const order = [];
  const entries = new Map();
  const indexById = new Map();
  const cumulative = [0];
  const hydratedOrder = [];
  for (let i = 0; i < count; i++) {
    const id = String(i + 1);
    order.push(id);
    indexById.set(id, i);
    cumulative.push((i + 1) * 80);
    const wrapper = {
      dataset: {blockId: id},
      hidden: false,
      isConnected: true,
      _rapierUnrendered: true,
      classList: {add() {}, remove() {}, contains: () => false},
      getBoundingClientRect() {
        const top = i * 80 - host.scrollTop;
        return {top, bottom: top + 80, height: 80};
      },
    };
    entries.set(id, {wrapper, measured: true});
  }
  let clock = 0;
  const ctx = vm.createContext({
    Number, Math, Set, Array, Infinity, String,
    globalThis: {},
    rapier: {
      view: {mode: 'edit', restoreToken: 1, editorViewport: {blockId: 54, token: 1, authority: 1, source: false, scrollTop: 4000, scrollLeft: 0}},
      identity: {authority: 1},
      document: {docKind: 'markdown'},
    },
    document: {getElementById: () => host},
    window: {getSelection: () => ({anchorNode: null, isCollapsed: true})},
    getComputedStyle: () => ({paddingTop: '0px'}),
    parseFloat,
    _RAPIER_RENDER_BATCH: 4,
    _rapierWysiwygLedger: {
      order, entries, indexById, cumulative,
      materialized: new Set(),
      window: null,
      selectionOutside: true,
      dragging: false,
    },
    _rapierWysiwygHeldWrappers: () => new Set(),
    _rapierWysiwygWake: w => w,
    _rapierEditorReadingPoint: () => ({blockId: 54, token: 1, authority: 1, source: false, scrollTop: 4000, scrollLeft: 0}),
    _rapierBlockOffsetTop: () => 0,
    _rapierWysiwygLedgerIndexAtOffset: off => Math.max(0, Math.min(count - 1, Math.floor(Math.max(0, off) / 80))),
    _rapierWysiwygWrapsAround: () => false,
    _rapierWysiwygLedgerEntryHeight: () => 80,
    _rapierWysiwygSleep: () => {},
    _rapierNow: () => { const v = clock; clock += 10; return v; },
    _rapierScheduleRenderWindow: () => {},
    _rapierSleptProjection: () => ({html: '<p>cached</p>'}),
    _rapierRenderBlocksBatched: () => [],
    _rapierBoundBlock: () => ({}),
    _rapierHydrateBlockEl: w => { w._rapierUnrendered = false; hydratedOrder.push(Number(w.dataset.blockId)); },
    _rapierGroupSleepingBlocks: () => {},
    _rapierRestoreEditorViewport: () => {},
    _rapierScheduleEditorViewport: () => {},
  });
  vm.runInContext(code, ctx);
  ctx._rapierWysiwygRenderWindowNow(undefined, 2);
  assert.equal(hydratedOrder.length, 4, '8ms frame budget wakes one 4-block batch');
  assert.equal(hydratedOrder[0], 54, 'reading-line anchor block must wake first in the batch');
});

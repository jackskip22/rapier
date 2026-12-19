// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
import {PARTS, PART_IDS, inlineParts, partElement} from './parts.mjs';
import {scanSinksAST} from './check-sinks-ast.mjs';
import {declarations} from './check-satellite-support.mjs';
import {inspect} from './size-ledger.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('PARTS registers sourceview without fetched so saved copies, Share, wrap.mjs and Android carry it', () => {
  assert.ok(PART_IDS.includes('sourceview'), 'sourceview is in PART_IDS');
  const part = PARTS.find(row => row.id === 'sourceview');
  assert.ok(part);
  assert.equal(part.label, 'Source view');
  assert.equal(part.fetched, undefined);
  assert.deepEqual(part.scripts, ['editor/heavy-window.js', 'editor/source-assets.js']);
  assert.deepEqual(part.styles, []);
  assert.deepEqual(part.globals, {});

  const shareJs = fs.readFileSync(path.join(ROOT, 'editor/share.js'), 'utf8');
  assert.ok(shareJs.includes("'sourceview'"), 'editor/share.js portable parts loop carries sourceview');

  const wrapMjs = fs.readFileSync(path.join(ROOT, 'skills/rapier-html/wrap.mjs'), 'utf8');
  assert.ok(wrapMjs.includes("'rapier-part-sourceview'"), 'wrap.mjs carry() carries rapier-part-sourceview');

  const gradle = fs.readFileSync(path.join(ROOT, 'android/app/build.gradle.kts'), 'utf8');
  assert.ok(gradle.includes('"rapier-sourceview-*.txt"'), 'Android build.gradle.kts stages rapier-sourceview-*.txt');

  const baseHtml = '<!doctype html><script type="application/rapier-runtime" id="rapier-editor-runtime">core</script>\n';
  const dummyParts = PART_IDS.map(id => ({id, body: id + '_body', element: partElement(id, id + '_body')}));
  const carried = inlineParts(baseHtml, dummyParts);
  assert.ok(carried.includes('id="rapier-part-sourceview"'));

  for (const rel of ['editor/parts.js', 'editor/heavy-window.js', 'editor/source-assets.js']) {
    const scan = scanSinksAST(fs.readFileSync(path.join(ROOT, rel), 'utf8'), 'script');
    assert.deepEqual(scan.sinks, [], `${rel} introduces zero HTML sinks`);
  }
});

test('Core keeps whole-textarea selection passthrough and attaches heavy window when sourceview runs', () => {
  const partsSrc = fs.readFileSync(path.join(ROOT, 'editor/parts.js'), 'utf8');
  assert.ok(partsSrc.includes('_rapierHeavyRuntime'), 'editor/parts.js owns core _rapierHeavyRuntime');
  assert.ok(partsSrc.includes('function _rapierEnsureSourceView'), 'editor/parts.js defines _rapierEnsureSourceView');

  const engineSrc = fs.readFileSync(path.join(ROOT, 'editor/engine.js'), 'utf8');
  const prog = declarations(engineSrc, [
    '_rapierHeavyRuntime', '_rapierHeavyWindowed', '_rapierHeavyWindowTotalLines', '_rapierHeavyWindowReset',
    '_RAPIER_HEAVY_TYPING_LINES', '_RAPIER_HW_SIDE_CHARS', '_RAPIER_HW_EDGE_GUARD_CHARS', '_RAPIER_HW_WHOLE_CHARS', '_RAPIER_HW_MOUNT_CHARS',
  ]);
  const ta = {value: 'alpha\nbeta\ngamma', selectionStart: 2, selectionEnd: 7, selectionDirection: 'backward'};
  const ctx = vm.createContext({
    rapier: {
      document: {source: {
        length: 16, cacheKey: 'k1',
        sourceOffsetFromProjection: pos => pos,
        projectionOffsetFromSource: pos => pos,
        readSlice: (a, b) => 'alpha\nbeta\ngamma'.slice(a, b),
        lineAt: () => 0, lineStart: () => 0, lineEnd: () => 5,
      }},
      identity: {authority: 'auth-1'},
      selection: {scope: 'window', epoch: 0},
    },
    _rapierSelectionOwnsDocument: () => false,
    _rapierAbsPos: pos => pos,
    _rapierTaPos: pos => pos,
    _rapierLineCount: text => text.split('\n').length,
    _rapierStatsCurrent: () => ({lines: 3}),
    _rapierPendingSource: () => false,
    clearTimeout,
    Object, Math, Number, String,
  });
  ctx.globalThis = ctx;
  vm.runInContext(prog + '\nglobalThis.rt = _rapierHeavyRuntime; globalThis.windowed = _rapierHeavyWindowed; globalThis.totalLines = _rapierHeavyWindowTotalLines;', ctx);

  assert.equal(ctx.windowed(), false);
  assert.equal(ctx.totalLines(ta), 3);
  assert.deepEqual({...ctx.rt.selection(ta)}, {start: 2, end: 7, direction: 'backward'});
  assert.equal(typeof ctx.rt.facts, 'function');
  assert.equal(typeof ctx.rt.deleteCommand, 'function');
  assert.equal(typeof ctx.rt.indentCommand, 'function');
});

test('First open stays silent and first Source view switch or >=262144-char document loads sourceview without dropping input', async () => {
  const engineSrc = fs.readFileSync(path.join(ROOT, 'editor/engine.js'), 'utf8');
  const slice = declarations(engineSrc, [
    '_RAPIER_TWO_PHASE_SPLIT_CHARS', '_RAPIER_HW_WHOLE_CHARS',
    'splitMarkdownBlocksAsync', '_rapierUiRequestSourceView', '_rapierUiViewTransition',
    '_rapierEnsureSourceView',
  ]);

  let sourceviewLoads = 0;
  let ready = false;
  let resolveLoad = null;
  let anchored = 0;
  let modeSwitches = [];

  const ctx = vm.createContext({
    DOMException, Promise, Object, String, Number, Array, console,
    performance: {mark() {}},
    rapier: {
      document: {docKind: 'markdown', source: {length: 1200}},
      view: {mode: 'read'},
    },
    RapierParts: {
      has: id => id === 'sourceview',
      ready: id => id === 'sourceview' && ready,
      need: async id => {
        if (id === 'sourceview') {
          sourceviewLoads++;
          await new Promise(r => { resolveLoad = r; });
          ready = true;
          ctx.RapierSourceAssets = {
            imageIndex: () => null,
            blockHash: () => null,
            prepare: async () => { ctx.preparedCalls = (ctx.preparedCalls || 0) + 1; },
          };
        }
      },
    },
    _rapierPartAvailable: id => id === 'sourceview',
    _rapierPartReady: async id => {
      await ctx.RapierParts.need(id);
      return true;
    },
    RapierImageAssets: {parseAssets: () => ({references: new Map()})},
    RapierRenderMarkdown: {mergeHtmlObjectBlocks() {}},
    _rapierProjectImageDefinitions: source => ({source, references: new Map()}),
    _rapierLoadMark() {},
    _splitMarkdownBlocksViaWorker: async source => ({blocks: [{raw: source}], source}),
    _rapierRestoreImageDefinitionParse: split => split,
    _rapierAnnotateDefinitionFacts: blocks => blocks,
    _rapierRecoverSplitBlocks: blocks => blocks,
    _rapierFinalizeParsedBlocks: blocks => blocks,
    _rapierBomBeforeFirstBlock: blocks => blocks,
    rapierCaptureWysiwygScrollAnchor: () => { anchored++; },
    rapierSetMode: mode => { ctx.rapier.view.mode = mode; modeSwitches.push(mode); return true; },
    renderViewToggle() {},
    showToast() {},
  });
  ctx.globalThis = ctx;
  vm.runInContext(slice + '\nglobalThis.splitAsync = splitMarkdownBlocksAsync; globalThis.reqSource = _rapierUiRequestSourceView; globalThis.vt = _rapierUiViewTransition;', ctx);

  const small = '# Welcome\n\n![pic][p]\n\n[p]: data:image/png;base64,AA==\n';
  const blocks = await ctx.splitAsync(small);
  assert.equal(blocks.length, 1);
  assert.equal(sourceviewLoads, 0, 'normal first open must not load sourceview');

  const pendingSwitch = ctx.reqSource();
  assert.equal(ctx.vt.busy, true, 'transition stays busy while sourceview loads');
  assert.equal(sourceviewLoads, 1);
  resolveLoad();
  const switched = await pendingSwitch;
  assert.equal(switched, true);
  assert.equal(ctx.vt.busy, false);
  assert.equal(anchored, 1);
  assert.deepEqual(modeSwitches, ['source']);

  ready = false;
  delete ctx.RapierSourceAssets;
  const large = '# Big\n\n' + 'x'.repeat(262200) + '\n[p]: data:image/png;base64,AA==\n';
  const bigPromise = ctx.splitAsync(large);
  await new Promise(r => setTimeout(r, 0));
  assert.equal(sourceviewLoads, 2, 'document >= 262144 chars with reference definitions loads sourceview');
  resolveLoad();
  await bigPromise;
  assert.equal(ctx.preparedCalls, 1);
});

test('Built artifacts omit sourceview from rapier.html and carry it in parts/', () => {
  const partsDir = path.join(ROOT, 'parts');
  if (!fs.existsSync(partsDir)) return;
  const files = fs.readdirSync(partsDir).filter(f => f.startsWith('rapier-sourceview-') && f.endsWith('.txt'));
  if (!files.length) return;

  const page = fs.readFileSync(path.join(ROOT, 'rapier.html'), 'utf8');
  const codec = inspect(page).elements.find(element => element.id === 'rapier-jxl-worker');
  assert.ok(codec, 'rapier.html carries the codec element');
  assert.ok(Buffer.byteLength(page) - (codec.end - codec.start) < 1468194, 'rapier.html without its codec stays below 1,468,194 bytes');
  assert.deepEqual(page.match(/id="rapier-part-[a-z0-9-]*"/g) || [], []);
  const artifact = inspect(page);
  assert.equal(artifact.text('rapier-editor.js').includes('RapierSourceAssets='), false, 'RapierSourceAssets definition left core editor runtime');
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';
import {editorAcceptanceParser} from './witnesses/_exactness-browser-parser.mjs';
import {declarations} from './check-satellite-support.mjs';
import {_rapierKeepSourceTildes} from '../editor/typed-blocks.mjs';
import * as Spec from '../spec/md-marks.mjs';
import {minimalHistorySplice} from '../kit/ledger/inverse-source.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..');
const engineSource = readFileSync(resolve(REPO, 'editor/engine.js'), 'utf8');

function createReconciler(sourceCode = engineSource) {
  const dom = new JSDOM('<!doctype html><html><body></body></html>');
  const md = editorAcceptanceParser({
    _rapierHighlightAdmitted: () => true,
    _rapierImageAltSize: () => null,
    _rapierImageSizeAttributes: () => '',
    _rapierRemoteContent: {allowed: true},
  });
  let sharedRunInputChars = 0, sharedRunCalls = 0;
  const context = vm.createContext({
    rapier: {document: {docKind: 'markdown', sourceNewline: '\n'}},
    md,
    Object, Array, Map, Set, Number, String, Boolean, RegExp, Math, Int32Array,
    RAPIER_CALLOUT_TYPES: new Set(['NOTE', 'TIP', 'IMPORTANT', 'WARNING', 'CAUTION']),
    RapierMarkdownSpec: Spec,
    RapierLedger: {minimalHistorySplice},
    _rapierKeepSourceTildes,
    _rapierMarkdownEnvironment: () => ({references: Object.create(null)}),
    _rapierInkSourceMarkers: raw => Spec.scanInkMarkers ? Spec.scanInkMarkers(raw) : [],
    renderBlock: raw => md.render(raw, {references: Object.create(null)}),
    _rapierFinishSanitizedBlock: html => {
      const root = dom.window.document.createElement('div');
      root.innerHTML = html;
      return {html, root};
    },
  });
  context.globalThis = context;
  const needed = declarations(sourceCode, [
    '_rapierNormalizeSourceNewlines', '_rapierPrefixSuffixDiff', '_rapierFromLfProjection',
    '_rapierSharedRuns', '_rapierInkStrays', '_rapierSpanStrays',
    '_rapierReconcileMarkdownEditRaw',
  ]);
  vm.runInContext(needed, context);
  const origShared = context._rapierSharedRuns;
  context._rapierSharedRuns = function (a, b, limit) {
    sharedRunCalls++;
    sharedRunInputChars += a.length + b.length;
    return origShared.call(this, a, b, limit);
  };
  return {
    reconcile(prev, edited, tildeSource = prev) {
      sharedRunCalls = 0;
      sharedRunInputChars = 0;
      return context._rapierReconcileMarkdownEditRaw(prev, edited, tildeSource);
    },
    stats: () => ({sharedRunCalls, sharedRunInputChars}),
  };
}

test('Place 2: escape-spelling pass stays required on entity/multi-edit fixtures and windows work to the edit', () => {
  const cur = createReconciler();

  assert.equal(
    cur.reconcile('Tags &lt;body> and &lt;html> here.', 'ZTags \\<body> and \\<html> here.'),
    'ZTags &lt;body> and &lt;html> here.'
  );
  assert.equal(
    cur.reconcile('Start R&amp;D middle 5 \\* 3 end.', 'ZStart R&D middle 5 \\* 3 end!'),
    'ZStart R&amp;D middle 5 \\* 3 end!'
  );

  const unit = 'Clause R&amp;D with 5 * 3 and C:\\temp\\file and &lt;tag> in *italic* prose. ';
  const repeated = unit.repeat(400);
  const writerForm = unit
    .replace(/R&amp;D/g, 'R&D')
    .replace(/5 \* 3/g, '5 \\* 3')
    .replace(/&lt;tag>/g, '\\<tag>');
  const midSource = repeated + 'Target word here. ' + repeated;
  const midEdited = writerForm.repeat(400) + 'Target changed word here. ' + writerForm.repeat(400);

  const result = cur.reconcile(midSource, midEdited);
  const {sharedRunInputChars} = cur.stats();
  assert.equal(result, repeated + 'Target changed word here. ' + repeated);
  assert.ok(sharedRunInputChars < 200, 'expected windowed escape pass (< 200 chars in _rapierSharedRuns), got ' + sharedRunInputChars);

  const plainMultiLine = Array.from({length: 500}, (_, i) => '- Item ' + i + ' with *bold* and [link](https://example.com/' + i + ')').join('\n');
  const editedList = plainMultiLine.replace('Item 250 with', 'Item 250 updated with');
  const listOut = cur.reconcile(plainMultiLine, editedList);
  const listStats = cur.stats();
  assert.equal(listOut, editedList);
  assert.equal(listStats.sharedRunCalls, 0, 'expected 0 _rapierSharedRuns calls when changed raw window has no escapes or entities, got ' + listStats.sharedRunCalls);
});

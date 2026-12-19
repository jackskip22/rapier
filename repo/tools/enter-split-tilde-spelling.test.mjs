import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';
import * as RapierLedger from '../kit/rapier-ledger.mjs';
import { declarations } from './check-satellite-support.mjs';
import { editorAcceptanceParser } from './witnesses/_exactness-browser-parser.mjs';
import { _rapierEmptyTaskSpace, _rapierKeepSourceTildes } from '../editor/typed-blocks.mjs';

function makeSplitRig(sourceNewline = '\n') {
  const dom = new JSDOM('<!doctype html><html><body></body></html>');
  const md = editorAcceptanceParser({
    _rapierHighlightAdmitted: () => true,
    _rapierImageAltSize: () => null,
    _rapierImageSizeAttributes: () => '',
    _rapierRemoteContent: { allowed: true },
  });
  let installed = null;
  const ctx = vm.createContext({
    document: dom.window.document,
    window: dom.window,
    RapierLedger,
    Number,
    String,
    Array,
    Object,
    Set,
    Map,
    Math,
    RegExp,
    md,
    turndown: { escape: text => String(text) },
    RAPIER_CALLOUT_TYPES: new Set(['NOTE', 'TIP', 'IMPORTANT', 'WARNING', 'CAUTION']),
    rapier: {
      document: {
        docKind: 'markdown',
        sourceNewline,
        markdownTail: '',
        blocks: [],
      },
      identity: { nextBlockId: 10 },
    },
    _rapierMarkdownEnvironment: () => ({}),
    _rapierEmptyTaskSpace,
    _rapierKeepSourceTildes,
    _rapierHistoryBlock: block => ({ ...block }),
    _rapierBlockIdCeiling: blocks => Math.max(0, ...blocks.map(b => b.id)) + 1,
    _rapierBlockSeparator: () => sourceNewline + sourceNewline,
    _rapierCommitBlockRange: () => true,
    _rapierInstallBlockRange: (_at, _count, next) => {
      installed = next;
    },
    _rapierSyncMarkdownSourceFromBlocks: () => {},
    renderBlock: raw => md.render(raw),
    _rapierFinishSanitizedBlock: html => { const root = dom.window.document.createElement('div'); root.innerHTML = html; return { html, root }; },
    _rapierInkStrays: () => 0,
    _rapierSpanStrays: () => 0,
    _rapierInkSourceMarkers: () => '',
    hideFormatToolbar: () => {},
  });
  ctx.globalThis = ctx;
  const engineSrc = readFileSync(new URL('../editor/engine.js', import.meta.url), 'utf8');
  const names = [
    '_rapierPrefixSuffixDiff',
    '_rapierNormalizeSourceNewlines',
    '_rapierFromLfProjection',
    '_rapierSharedRuns',
    '_rapierReconcileMarkdownEditRaw',
    '_replaceOneBlockWithRawSet',
  ];
  vm.runInContext(declarations(engineSrc, names), ctx, { timeout: 5000 });
  return {
    ctx,
    getInstalled: () => installed,
    close: () => dom.window.close(),
  };
}

test('Enter-split second half preserves single-tilde strike and unescaped tilde spelling', () => {
  const { ctx, getInstalled, close } = makeSplitRig('\n');
  try {
    const block = {
      id: 1,
      raw: 'First half ~old~ and Second half ~gone~ in ~10ms',
      order: 1,
      leading: null,
    };
    ctx.rapier.document.blocks = [block];
    const ok = ctx._replaceOneBlockWithRawSet(
      block,
      ['First half ~~old~~ and', 'Second half ~~gone~~ in \\~10ms'],
      1,
      0,
      { edit: false }
    );
    assert.equal(ok, true);
    const next = getInstalled();
    assert.equal(next.length, 2);
    assert.equal(next[0].raw, 'First half ~old~ and');
    assert.equal(next[1].raw, 'Second half ~gone~ in ~10ms');
  } finally {
    close();
  }
});

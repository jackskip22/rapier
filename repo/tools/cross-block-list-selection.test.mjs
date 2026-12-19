import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';
import { declarations } from './check-satellite-support.mjs';
import { editorAcceptanceParser } from './witnesses/_exactness-browser-parser.mjs';
import * as RapierMarkdownSpec from '../agent/markdown-spec.mjs';

function makeCrossListRig() {
  const dom = new JSDOM('<!doctype html><html><body><div id="editor-blocks"></div></body></html>');
  const { window } = dom;
  const { document } = window;
  const md = editorAcceptanceParser({
    _rapierHighlightAdmitted: () => true,
    _rapierImageAltSize: () => null,
    _rapierImageSizeAttributes: () => '',
    _rapierRemoteContent: { allowed: true },
  });
  let toolbarHidden = 0;
  let toolbarRefreshed = 0;
  let rememberedSelection = null;
  const toasts = [];
  const host = document.getElementById('editor-blocks');

  const writeWrapperDom = (wrapper, block) => {
    let read = wrapper.querySelector(':scope > .block-read');
    if (!read) {
      read = document.createElement('div');
      read.className = 'block-read md-render';
      wrapper.appendChild(read);
    }
    read.innerHTML = block.rendered;
    wrapper.dataset.blockId = String(block.id);
    wrapper._block = block;
  };

  const ctx = vm.createContext({
    document,
    window,
    Node: window.Node,
    NodeFilter: window.NodeFilter,
    Range: window.Range,
    Number,
    String,
    Array,
    Object,
    Set,
    Map,
    Math,
    RegExp,
    JSON,
    md,
    RapierMarkdownSpec,
    RAPIER_PORTABLE_HIGHLIGHT_HEX: {},
    _rapierTransactionRuntime: { formatting: false },
    _rapierEditingRuntime: { lastHighlightColor: 'default' },
    rapier: {
      document: {
        docKind: 'markdown',
        sourceNewline: '\n',
        blocks: [],
        bodySpans: null,
      },
      autosave: { dirty: new Set() },
      view: { activeBlockId: null, activeWrapper: null },
    },
    _rapierUserMutationBlocked: () => false,
    _rapierCaptureEditorViewport: () => null,
    _rapierRestoreEditorViewport: () => {},
    _rapierRestoreToolbarSelection: () => {
      const sel = window.getSelection();
      if ((!sel.rangeCount || sel.isCollapsed) && rememberedSelection) {
        sel.removeAllRanges();
        sel.addRange(rememberedSelection.cloneRange());
      }
    },
    _rapierRememberToolbarSelection: sel => {
      rememberedSelection = sel && sel.rangeCount ? sel.getRangeAt(0).cloneRange() : null;
    },
    _rapierActiveEditDiv: () => null,
    _activeBlockEditContext: () => null,
    _rapierCheckpointEdit: () => {},
    _rapierSelectionContext: sel => {
      if (!sel || !sel.rangeCount) return null;
      const r = sel.getRangeAt(0);
      const wrappers = Array.from(host.querySelectorAll('.block-wrapper')).filter(w => {
        const box = document.createRange();
        box.selectNodeContents(w);
        return r.compareBoundaryPoints(window.Range.START_TO_END, box) > 0 &&
          r.compareBoundaryPoints(window.Range.END_TO_START, box) < 0;
      });
      return wrappers.length ? { wrappers } : null;
    },
    _rapierSelectionActionableForFormat: context => !!(context && context.wrappers && context.wrappers.length),
    _rapierFormatRefusal: () => '',
    _rapierFormatSelectionState: () => {
      const sel = window.getSelection();
      if (!sel || !sel.rangeCount || sel.isCollapsed) return null;
      const range = sel.getRangeAt(0).cloneRange();
      const wrappers = Array.from(host.querySelectorAll('.block-wrapper')).filter(w => {
        const box = document.createRange();
        box.selectNodeContents(w);
        return range.compareBoundaryPoints(window.Range.START_TO_END, box) > 0 &&
          range.compareBoundaryPoints(window.Range.END_TO_START, box) < 0;
      });
      return wrappers.length
        ? {
            selection: sel,
            range,
            wrappers,
            blocksBefore: wrappers.map(w => ({ ...w._block })),
          }
        : null;
    },
    _rapierFormatSnapshot: (sel, wrappers) => ({
      selection: sel,
      range: sel.getRangeAt(0).cloneRange(),
      wrappers,
      blocksBefore: wrappers.map(w => ({ ...w._block })),
    }),
    _rapierInlineFormatSafe: () => true,
    _rapierBlankLineRaw: () => false,
    _rapierEmptyParagraphRaw: () => '',
    _rapierOutermostListItemIndexForRange: () => 0,
    _rapierListLeafIndexForRange: () => 0,
    _blockWrapperOf: node => (node?.nodeType === 1 ? node : node?.parentElement)?.closest?.('.block-wrapper') || null,
    _rapierBoundBlock: w => w?._block || null,
    _liveBlockEl: w => w?.querySelector(':scope > .block-read') || null,
    _nodeInside: (root, node) => !!(root && node && (root === node || root.contains(node))),
    _rapierRevealSectionForWrapper: () => {},
    _rapierHistoryBlock: b => ({ ...b }),
    _rapierCommitBlockRange: () => true,
    _reassignOrderForRange: () => {},
    rebuildReferenceIndex: () => false,
    _bumpDocGeneration: () => {},
    _rapierArmAutosave: () => {},
    _spliceBlockDOM: (startIndex, removeCount, rows) => {
      const existing = Array.from(host.querySelectorAll('.block-wrapper'));
      const anchor = existing[startIndex + removeCount] || null;
      for (let i = 0; i < removeCount; i++) existing[startIndex + i]?.remove();
      for (const row of rows) {
        const w = document.createElement('div');
        w.className = 'block-wrapper';
        writeWrapperDom(w, row);
        host.insertBefore(w, anchor);
      }
      return true;
    },
    _writeBlockDOM: (w, b) => writeWrapperDom(w, b),
    _blockUsesRawEditor: () => false,
    _rapierSyncDocumentEditHost: () => {},
    _rapierRefreshReferenceConsumers: () => {},
    _rapierAdjacentBlockWrapper: () => null,
    assignHeadingSlugs: () => {},
    _notifyHistoryState: () => {},
    updateStats: () => {},
    _clearActiveBlock: () => {},
    renderBlock: raw => md.render(raw),
    hideFormatToolbar: () => {
      toolbarHidden++;
    },
    refreshFormatToolbar: () => {
      toolbarRefreshed++;
    },
    requestAnimationFrame: fn => fn(),
    showToast: (msg, kind) => toasts.push({ msg, kind }),
    _rapierFormatCantGoHere: () => {
      toasts.push({ msg: 'cant', kind: 'error' });
      return false;
    },
  });
  ctx.globalThis = ctx;
  const engineSrc = readFileSync(new URL('../editor/engine.js', import.meta.url), 'utf8');
  const names = [
    'RAPIER_EXACT_MARKS',
    '_rapierPrefixSuffixDiff',
    '_rapierNormalizeSourceNewlines',
    '_rapierFromLfProjection',
    '_rapierSelectionIsBackward',
    '_rapierInstallSelectionRange',
    '_charOffsetForRangePoint',
    '_rapierPointForTextOffset',
    '_rapierBreakNewlineLength',
    '_rapierStableLiveText',
    '_rapierStableLiveOffset',
    '_rapierTextOffsetForStable',
    '_rapierSelectionBookmark',
    '_rapierRestoreSelectionBookmark',
    '_rapierApplyRawRange',
    '_rapierInstallBlockRange',
    '_rapierListItemSpans',
    '_rapierReindentListLine',
    '_rapierRenderListItem',
    '_rapierApplyCrossBlockList',
    '_rapierReplaceSelectedBlocks',
    '_rapierSingleBlockFormatState',
    '_rapierTurnEmptyListItem',
    '_rapierHeadingShape',
    '_tableLf',
    '_tableSplitRow',
    '_tableIsSeparator',
    '_isTableBlock',
    '_rapierSimpleBlockBody',
    '_rapierApplyExactBlock',
    'rapierFmt',
  ];
  vm.runInContext(declarations(engineSrc, names), ctx, { timeout: 5000 });

  const b1 = { id: 1, raw: 'First paragraph', rendered: md.render('First paragraph'), order: 1, leading: null };
  const b2 = { id: 2, raw: 'Second paragraph', rendered: md.render('Second paragraph'), order: 2, leading: '\n\n' };
  ctx.rapier.document.blocks = [b1, b2];
  for (const b of [b1, b2]) {
    const w = document.createElement('div');
    w.className = 'block-wrapper';
    writeWrapperDom(w, b);
    host.appendChild(w);
  }
  return {
    ctx,
    window,
    document,
    host,
    toasts,
    stats: () => ({ toolbarHidden, toolbarRefreshed }),
    close: () => dom.window.close(),
  };
}

test('Bullets and Numbered across multiple blocks preserve selection and toolbar for immediate switching', () => {
  const { ctx, window, document, host, toasts, stats, close } = makeCrossListRig();
  try {
    const wrappers = host.querySelectorAll('.block-wrapper');
    const range = document.createRange();
    range.setStart(wrappers[0].querySelector('p').firstChild, 0);
    range.setEnd(wrappers[1].querySelector('p').firstChild, 'Second paragraph'.length);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);

    assert.equal(ctx.rapierFmt('ul'), true);
    assert.equal(ctx.rapier.document.blocks.length, 1);
    assert.equal(ctx.rapier.document.blocks[0].raw, '- First paragraph\n- Second paragraph');
    assert.equal(sel.isCollapsed, false);
    assert.equal(stats().toolbarHidden, 0);
    assert.ok(stats().toolbarRefreshed >= 1);

    assert.equal(ctx.rapierFmt('ol'), true);
    assert.equal(toasts.length, 0);
    assert.equal(ctx.rapier.document.blocks[0].raw, '1. First paragraph\n2. Second paragraph');
    assert.equal(sel.isCollapsed, false);

    assert.equal(ctx.rapierFmt('ul'), true);
    assert.equal(toasts.length, 0);
    assert.equal(ctx.rapier.document.blocks[0].raw, '- First paragraph\n- Second paragraph');
    assert.equal(sel.isCollapsed, false);
  } finally {
    close();
  }
});

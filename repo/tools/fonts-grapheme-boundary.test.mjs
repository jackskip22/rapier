import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';
import { declarations } from './check-satellite-support.mjs';
import { editorAcceptanceParser } from './witnesses/_exactness-browser-parser.mjs';
import * as RapierMarkdownSpec from '../agent/markdown-spec.mjs';

function makeFontPlanner() {
  const dom = new JSDOM('<!doctype html><html><body></body></html>');
  const md = editorAcceptanceParser({
    _rapierHighlightAdmitted: () => false,
    _rapierImageAltSize: () => null,
    _rapierImageSizeAttributes: () => '',
    _rapierRemoteContent: { allowed: true },
  });
  const context = vm.createContext({
    document: dom.window.document,
    window: dom.window,
    Node: dom.window.Node,
    NodeFilter: dom.window.NodeFilter,
    md,
    RapierMarkdownSpec,
    rapier: { semantic: { references: { footnoteDefs: new Map() } } },
    _rapierMarkdownEnvironment: () => ({}),
    renderBlock: raw => md.render(raw),
    RAPIER_HIGHLIGHT_COLORS: RapierMarkdownSpec.RAPIER_HIGHLIGHT_COLORS,
    _rapierHighlightColor: value => value || '',
    _rapierSourceCharEscaped: RapierMarkdownSpec.sourceCharEscaped,
    _rapierParsePasteCssColor: RapierMarkdownSpec.parseCssColor,
  });
  context.globalThis = context;
  const source = ['engine.js', 'tables.js', 'plan-exact.js']
    .map(file => readFileSync(new URL('../editor/' + file, import.meta.url), 'utf8'))
    .join('\n');
  const names = [
    'RAPIER_EXACT_MARKS',
    'RAPIER_HTML_MARK_TAG',
    'RAPIER_ZERO_WIDTH_MARK_TOKENS',
    '_rapierRenderedMarkProbe',
    '_rapierMarkRuns',
    '_rapierTextBefore',
    '_rapierTrimProjectionEdgeWhitespace',
    '_charOffsetForRangePoint',
    '_rapierOtherSemanticsFingerprint',
    '_rapierHighlightRuns',
    '_rapierColorRuns',
    '_rapierCutSemantics',
    '_rapierCutSourceMap',
    '_rapierZeroWidthTokenAt',
    '_rapierRawOffsetsForTextOffset',
    '_rapierSourceTokenValue',
  ];
  vm.runInContext(declarations(source, names), context, { timeout: 5000 });
  vm.runInContext(
    declarations(readFileSync(new URL('../editor/fonts.js', import.meta.url), 'utf8'), [
      '_rapierTypographyRuns',
      '_rapierPlanTypography',
      '_rapierFontRuns',
      '_rapierPlanFont',
    ]),
    context,
    { timeout: 5000 }
  );
  return { context, close: () => dom.window.close() };
}

test('_rapierPlanTypography refuses boundaries that split combining marks or ZWJ clusters and wraps whole clusters cleanly', () => {
  const { context: c, close } = makeFontPlanner();
  try {
    const combining = 'Cafe\u0301 society';
    assert.equal(c._rapierPlanTypography(combining, { color: '#ff0000' }, 0, 4), null);
    assert.equal(c._rapierPlanTypography(combining, { size: '18pt' }, 4, 5), null);
    assert.equal(
      c._rapierPlanTypography(combining, { color: '#ff0000' }, 0, 5),
      '<span style="color:#ff0000">Cafe\u0301</span> society'
    );

    const zwj = 'Hi \ud83d\udc69\u200d\ud83d\udd2c end';
    assert.equal(c._rapierPlanTypography(zwj, { color: '#0055ff' }, 3, 5), null);
    assert.equal(c._rapierPlanTypography(zwj, { color: '#0055ff' }, 3, 6), null);
    assert.equal(c._rapierPlanTypography(zwj, { color: '#0055ff' }, 6, 8), null);
    assert.equal(
      c._rapierPlanTypography(zwj, { color: '#0055ff' }, 3, 8),
      'Hi <span style="color:#0055ff">\ud83d\udc69\u200d\ud83d\udd2c</span> end'
    );
  } finally {
    close();
  }
});

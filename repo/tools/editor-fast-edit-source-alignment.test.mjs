import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import {productionParser} from './witnesses/_markdown-standard-lib.mjs';
import * as LayoutMarkdown from '../layout/markdown.mjs';
import * as Assets from '../images/assets.mjs';
import '../editor/source-store.js';

const mdInstance = productionParser();
const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..');
const alignmentCode = readFileSync(resolve(REPO, 'layout/alignment.js'), 'utf8');

function createSourceAlignmentHarness(initialText) {
  const md = mdInstance;
  const store = globalThis.RapierSourceStore.create(initialText);
  const counts = {layoutWindowChars: 0, imageEnvChars: 0, layoutWindowCalls: 0, imageEnvCalls: 0};
  const textarea = {selectionStart: 0, selectionEnd: 0};
  const wrappedLayout = {
    ...LayoutMarkdown,
    layoutWindow(source, start, end) {
      counts.layoutWindowCalls++;
      counts.layoutWindowChars += source.length;
      return LayoutMarkdown.layoutWindow(source, start, end);
    },
  };
  const wrappedAssets = {
    ...Assets,
    imageEnvironment(source, factory) {
      counts.imageEnvCalls++;
      counts.imageEnvChars += String(source || '').length;
      return Assets.imageEnvironment(source, factory);
    },
  };
  const context = vm.createContext({
    rapier: {view: {mode: 'source'}, document: {docKind: 'markdown', source: store}},
    md,
    Object, Array, Map, Set, Number, String, Boolean, RegExp, Math,
    document: {getElementById: id => id === 'source-textarea' ? textarea : null},
    window: {getSelection: () => null},
    RapierMarkdownLayout: wrappedLayout,
    RapierImageAssets: wrappedAssets,
    _rapierSourceText: () => store.read(),
    _rapierSplitOpeningFrontmatter: src => ({frontmatter: '', body: src, bodyOffset: 0}),
    _rapierAbsPos: pos => pos,
    _rapierSourceLayoutWindow(body, start, end) {
      const found = wrappedLayout.layoutWindow(body, start, end);
      return found ? {start: found.start, text: body.slice(found.start, found.end)} : {start: 0, text: body};
    },
  });
  context.globalThis = context;
  vm.runInContext(alignmentCode, context);
  return {
    store,
    counts,
    resetCounts() { counts.layoutWindowChars = 0; counts.imageEnvChars = 0; counts.layoutWindowCalls = 0; counts.imageEnvCalls = 0; },
    alignAt(start, end = start) {
      textarea.selectionStart = start;
      textarea.selectionEnd = end;
      return context._rapierSelectionAlignment();
    },
  };
}

test('Place 3: Source alignment skips layoutHazards and imageEnvironment without md-layout and windows both with md-layout', () => {
  const para = 'Plain paragraph with ordinary text for testing Source mode toolbar refresh speed across megabytes.';
  const blocks = Array.from({length: 10500}, (_, i) => para + ' #' + i);
  const plainDoc = blocks.join('\n\n');
  assert.ok(plainDoc.length > 1000000);

  const hPlain = createSourceAlignmentHarness(plainDoc);
  const midOffset = Math.floor(plainDoc.length / 2);
  assert.equal(hPlain.alignAt(midOffset), 'left');
  assert.equal(hPlain.counts.layoutWindowCalls, 0, 'expected 0 layoutWindow calls without <!--md-layout:');
  assert.equal(hPlain.counts.imageEnvCalls, 0, 'expected 0 imageEnvironment calls without <!--md-layout:');

  const withMarkersBlocks = blocks.slice();
  withMarkersBlocks[10] = 'Centered early paragraph. <!--md-layout:v1 align=center-->';
  withMarkersBlocks[5250] = '![Diagram][hero-pic] <!--md-layout:v1 align=right-->';
  withMarkersBlocks[5251] = 'Justified prose paragraph. <!--md-layout:v1 align=justify-->';
  withMarkersBlocks.push('[hero-pic]: https://example.com/diagram.png "Diagram"');
  const markedDoc = withMarkersBlocks.join('\n\n');

  const hMarked = createSourceAlignmentHarness(markedDoc);
  const farPlainPos = markedDoc.indexOf('#' + 8000);
  hMarked.resetCounts();
  assert.equal(hMarked.alignAt(farPlainPos), 'left');
  assert.equal(hMarked.counts.imageEnvCalls, 0);

  const imgPos = markedDoc.indexOf('![Diagram][hero-pic]') + 4;
  hMarked.resetCounts();
  assert.equal(hMarked.alignAt(imgPos), 'right');
  assert.ok(hMarked.counts.imageEnvChars < 4096, 'expected windowed imageEnvironment (< 4096 chars), got ' + hMarked.counts.imageEnvChars);

  const justPos = markedDoc.indexOf('Justified prose paragraph.') + 5;
  hMarked.resetCounts();
  assert.equal(hMarked.alignAt(justPos), 'justify');
  assert.equal(hMarked.counts.imageEnvCalls, 0);

  const origExec = RegExp.prototype.exec;
  let hazardScannedChars = 0;
  RegExp.prototype.exec = function (str) {
    if (this.flags.includes('m') && this.source.includes('CDATA') && this.lastIndex === 0) {
      hazardScannedChars += String(str || '').length;
    }
    return origExec.call(this, str);
  };
  try {
    const win = LayoutMarkdown.layoutWindow(markedDoc, justPos, justPos);
    assert.ok(win && win.start > 0 && win.end < markedDoc.length);
  } finally {
    RegExp.prototype.exec = origExec;
  }
  assert.ok(hazardScannedChars < 200000, 'expected windowed layoutHazards (< 200000 chars), got ' + hazardScannedChars);
});

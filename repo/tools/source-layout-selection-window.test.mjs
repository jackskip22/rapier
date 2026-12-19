import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import {productionParser} from './witnesses/_markdown-standard-lib.mjs';
import {splitOpeningFrontmatter} from '../spec/frontmatter.mjs';
import * as MarkdownLayout from '../layout/markdown.mjs';
import * as Assets from '../images/assets.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..');

function makeLargeSource() {
  const chunk = 'Paragraph of ordinary prose without any layout directive on this line for mobile speed verification.\n\n';
  const body = chunk.repeat(20000);
  const tail = '\n\nCentered closing paragraph. <!--md-layout:v1 align=center-->\n\n[hero]: https://example.com/hero.png\n';
  return body + tail;
}

function buildSourceLayoutRig(docText) {
  const baseMd = productionParser();
  let parseChars = 0;
  let parseCalls = 0;
  let assetEnvCalls = 0;
  const md = Object.create(baseMd);
  md.parse = function (src, env) {
    parseCalls++;
    parseChars += String(src || '').length;
    return baseMd.parse(src, env);
  };
  const actionsSrc = readFileSync(resolve(REPO, 'layout/actions.js'), 'utf8');
  const alignSrc = readFileSync(resolve(REPO, 'layout/alignment.js'), 'utf8');

  const textarea = {selectionStart: 0, selectionEnd: 0, selectionDirection: 'none', setSelectionRange() {}, focus() {}};
  let committedSplices = null;
  const ctx = vm.createContext({
    md,
    RapierMarkdownLayout: MarkdownLayout,
    RapierImageAssets: {
      ...Assets,
      imageEnvironment(src) {
        assetEnvCalls++;
        return Assets.imageEnvironment(src);
      },
    },
    RapierKernel: {imageDeletionSplices: () => [], inkDeletionSplices: () => []},
    rapier: {
      view: {mode: 'source', restoreToken: 0},
      identity: {loadToken: 1},
      document: {
        docKind: 'markdown',
        filename: 'huge.md',
        source: {
          length: docText.length,
          read: () => docText,
          readSlice: (a, b) => docText.slice(a, b),
          capture: () => ({read: () => docText, splice() {}}),
          preview: () => {
            let cur = docText;
            return {
              splice(pos, rem, ins) { cur = cur.slice(0, pos) + ins + cur.slice(pos + rem.length); },
              read: () => cur,
            };
          },
        },
      },
      semantic: {
        references: {linkReferences: {HERO: {href: 'https://example.com/hero.png', title: ''}}},
      },
      access: {readOnly: false},
      sourceTransition: {},
    },
    document: {getElementById: id => id === 'source-textarea' ? textarea : null},
    window: {getSelection: () => null},
    _rapierSourceText: () => docText,
    _rapierSplitOpeningFrontmatter: splitOpeningFrontmatter,
    _rapierAbsPos: n => n,
    _rapierTaPos: n => n,
    _rapierUserMutationBlocked: () => false,
    _rapierRestoreToolbarSelection() {},
    _rapierCheckpointPendingTyping() {},
    rapierCheckpointMarkdownSource: () => true,
    _rapierCaptureEditorViewport: () => null,
    _rapierRestoreEditorViewport() {},
    _rapierSettlePendingDocumentChange: () => true,
    _rapierMarkdownEnvironment: () => ({references: {HERO: {href: 'https://example.com/hero.png', title: ''}}}),
    _rapierMutationStamp: () => ({loadToken: 1}),
    _rapierMutationStampIsCurrent: () => true,
    _rapierMutationStampSharesDocument: () => true,
    _rapierBeginSourceTransitionBusy: () => 1,
    _rapierEndSourceTransitionBusy() {},
    _bumpDocGeneration() {},
    _rapierArmAutosave() {},
    _notifyHistoryState() {},
    _rapierFlatSelectAndReveal() {},
    _loadMarkdownDoc: async (_cand, _fn, _tok, opts) => {
      opts.sourceProjectionCommit?.(_cand);
      return true;
    },
    _rapierCommitSplices: splices => { committedSplices = splices; return true; },
    _rapierNormalizeTransactionContext: () => ({actor: {kind: 'human'}}),
    _rapierTransactionRuntime: {context: null},
    showToast() {},
    console,
    Map, Set, WeakMap, Object, Array, String, Number, RegExp, Math, Promise,
  });
  ctx.globalThis = ctx;
  vm.runInContext(
    actionsSrc + '\n' +
    alignSrc + '\n' +
    'Object.assign(globalThis, {_rapierSelectionAlignment, _rapierEditLayout, _rapierCommitSourceProjection});',
    ctx
  );
  return {
    ctx,
    textarea,
    stats: () => ({parseCalls, parseChars, assetEnvCalls, committedSplices}),
    reset: () => { parseCalls = 0; parseChars = 0; assetEnvCalls = 0; committedSplices = null; },
  };
}

test('2 MB Source mode selection refresh, Select All, layout edit, and splice validation avoid full-document md.parse and parseAssets', async () => {
  const docText = makeLargeSource();
  assert(docText.length > 2_000_000);
  const rig = buildSourceLayoutRig(docText);

  rig.textarea.selectionStart = 500;
  rig.textarea.selectionEnd = 520;
  rig.reset();
  assert.equal(rig.ctx._rapierSelectionAlignment(), 'left');
  assert.equal(rig.stats().parseCalls, 0);
  assert.equal(rig.stats().assetEnvCalls, 0);

  const plainOnly = docText.slice(0, docText.indexOf('Centered closing paragraph.'));
  const plainRig = buildSourceLayoutRig(plainOnly);
  plainRig.textarea.selectionStart = 0;
  plainRig.textarea.selectionEnd = plainOnly.length;
  plainRig.reset();
  assert.equal(plainRig.ctx._rapierSelectionAlignment(), 'left');
  assert.equal(plainRig.stats().parseCalls, 0);
  assert.equal(plainRig.stats().assetEnvCalls, 0);

  const markerIdx = docText.indexOf('Centered closing paragraph.');
  rig.textarea.selectionStart = markerIdx + 2;
  rig.textarea.selectionEnd = markerIdx + 10;
  rig.reset();
  assert.equal(rig.ctx._rapierSelectionAlignment(), 'center');
  assert.equal(rig.stats().assetEnvCalls, 0);
  assert(rig.stats().parseChars < 4096, 'expected windowed parse under 4 KB, got ' + rig.stats().parseChars);

  rig.reset();
  let afterRan = false;
  const ok = await rig.ctx._rapierEditLayout({align: 'right'}, 'format.align', null, () => { afterRan = true; });
  assert.equal(ok, true);
  assert.equal(afterRan, true);
  assert.equal(rig.stats().assetEnvCalls, 0);
  assert(rig.stats().parseChars < 16384, 'expected edit + commit validation to parse under 16 KB, got ' + rig.stats().parseChars);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import {productionParser} from './witnesses/_markdown-standard-lib.mjs';
import {declarations, plain} from './check-satellite-support.mjs';
import * as SourceFacts from '../editor/source-facts.mjs';
import * as DocChecks from '../editor/document-checks.mjs';
import * as Assets from '../images/assets.mjs';
import '../editor/source-store.js';

const mdInstance = productionParser();
const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..');
const engineSource = readFileSync(resolve(REPO, 'editor/engine.js'), 'utf8');

function buildHarness(initialMarkdown) {
  const md = mdInstance;
  const parseLog = [];
  const timers = [];
  const store = globalThis.RapierSourceStore.create(initialMarkdown);
  const splitFrontmatter = text => {
    const src = String(text || '');
    const m = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.exec(src);
    if (!m) return {frontmatter: '', body: src, bodyOffset: 0};
    return {frontmatter: m[0], body: src.slice(m[0].length), bodyOffset: m[0].length};
  };
  const parseMarkdownSync = (markdown, options = null) => {
    const src = String(markdown || '');
    parseLog.push(src.length);
    const assetIdx = Assets.parseAssets(src);
    const refs = Object.assign(Object.create(null), options?.references || null, assetIdx.references);
    const env = {references: refs};
    const tokens = md.parse(src, env);
    const rawBlocks = SourceFacts._splitByTokenStream(src, md, env, tokens);
    const finalized = SourceFacts._rapierFinalizeParsedBlocks(rawBlocks, src);
    finalized._rapierLinkReferences = assetIdx.references;
    return finalized;
  };
  const opening = splitFrontmatter(initialMarkdown);
  const initialParsed = parseMarkdownSync(opening.body);
  parseLog.length = 0;
  const liveBlocks = initialParsed.map((b, i) => ({
    id: i + 1,
    type: b.type,
    raw: b.raw,
    leading: i === 0 ? '' : (b.leading || '\n\n'),
    order: i,
  }));
  const rapier = {
    identity: {authority: 'doc-1', loadToken: 1, epoch: 1},
    revision: {settled: 1, generation: 1, liveSourceDirty: false},
    view: {mode: 'wysiwyg'},
    composition: {block: false, source: false},
    document: {
      docKind: 'markdown',
      frontmatter: opening.frontmatter,
      markdownPrefix: String(initialParsed._rapierPrefix || ''),
      markdownTail: String(initialParsed._rapierTail || ''),
      blocks: liveBlocks,
      bodySpans: null,
      source: store,
    },
    semantic: {
      facts: [],
      index: null,
      issues: Object.freeze([]),
      checkState: 'inactive',
      factState: 'inactive',
      factAuthority: '',
      factRevision: -1,
      factGeneration: -1,
      references: null,
      referenceDelta: null,
      referenceRevision: 0,
      referenceCache: null,
    },
  };
  const context = vm.createContext({
    rapier,
    md,
    Object, Array, Map, Set, WeakMap, Number, String, Boolean, RegExp, Math, Error, Promise, Uint32Array, Int32Array,
    RapierImageAssets: Assets,
    RapierSourceStore: globalThis.RapierSourceStore,
    document: {getElementById: () => null},
    setTimeout(fn) { timers.push(fn); return timers.length; },
    clearTimeout() {},
    requestAnimationFrame() {},
    renderScrollFabChecks() {},
    refreshFormatToolbar() {},
    assignHeadingSlugs() {},
    _rapierRefreshReferenceConsumers() {},
    _rapierClearCheckEmphasis() {},
    _rapierMutationBarrierActive: () => false,
    _rapierMutationStamp: () => ({authority: rapier.identity.authority, loadToken: 1}),
    _rapierMutationStampIsCurrent: s => s.authority === rapier.identity.authority,
    _rapierWithSettledExternalDocument: async fn => ({settled: true, value: fn()}),
    _rapierSettlePendingDocumentChange() {},
    _rapierGetCanonicalText: () => rapier.document.source.read(),
    _rapierSourceText: () => rapier.document.source.read(),
    _rapierSplitOpeningFrontmatter: splitFrontmatter,
    _rapierEmptyReferenceIndex: () => ({footnoteDefs: new Map(), linkReferences: Object.create(null), abbreviationDefs: ''}),
    _rapierMarkdownBodyFromRows: (rows, prefix = '', tail = '') => {
      let out = prefix;
      rows.forEach((r, idx) => { if (idx > 0) out += typeof r.leading === 'string' ? r.leading : '\n\n'; out += String(r.raw || ''); });
      return out + tail;
    },
    ABBR_DEF_RE: /^[ ]{0,3}\*\[([^\]\n]+)\]:[ \t]*(.+)$/gm,
    splitMarkdownBlocksAsync: async (markdown, options) => parseMarkdownSync(markdown, options),
    ...SourceFacts,
    ...DocChecks,
  });
  context.globalThis = context;
  const extracted = declarations(engineSource, [
    '_rapierSemanticRuntime', '_RAPIER_SEMANTIC_SETTLE_MS',
    '_rapierRefreshDocumentCheckUI', '_rapierResetDocumentChecks', '_rapierMarkDocumentChecksStale',
    '_rapierPublishDocumentChecks', '_rapierResetSemanticFacts', '_rapierMarkSemanticFactsStale',
    '_rapierCurrentBodyBlockSpans', '_rapierPublishSemanticFacts', '_rapierBodyMayProduceSemanticFacts',
    '_rapierBuildReferenceIndex', '_rapierChangedMapKeys', '_rapierAbbreviationMap',
    '_rapierReferenceIndexDelta', '_rapierApplyReferenceIndex', '_rapierScheduleSemanticFactRefresh',
  ]);
  vm.runInContext(extracted, context);
  const initRefs = context._rapierBuildReferenceIndex(initialParsed, opening.body);
  context._rapierApplyReferenceIndex(initRefs);
  context._rapierPublishSemanticFacts(initialParsed._rapierFacts, opening.bodyOffset, true, initialMarkdown, true);

  const editBlock = async (index, nextRaw) => {
    const spans = context._rapierCurrentBodyBlockSpans();
    const span = spans[index];
    const oldRaw = liveBlocks[index].raw;
    const canonicalAt = rapier.document.frontmatter.length + span.start;
    store.splice(canonicalAt, oldRaw, nextRaw);
    liveBlocks[index].raw = nextRaw;
    rapier.document.bodySpans?.invalidateBlock(liveBlocks[index].id);
    rapier.revision.settled++;
    rapier.revision.generation++;
    context._rapierMarkSemanticFactsStale();
    parseLog.length = 0;
    context._rapierScheduleSemanticFactRefresh();
    const fn = timers.pop();
    await fn();
  };

  return {rapier, context, parseLog, editBlock, liveBlocks};
}

function makeBigDoc(blockCount = 900) {
  const parts = ['---\ntitle: Speed Test\n---\n\n# Main Title'];
  for (let i = 1; i <= blockCount; i++) {
    if (i % 60 === 0) parts.push('## Section ' + i + '\n\nIntro for section ' + i + ' seeing [guide][ref-guide] and [Main](#main-title).');
    else if (i % 45 === 0) parts.push('```js\nconst value' + i + ' = ' + i + ';\n```');
    else parts.push('Paragraph number ' + i + ' carries plain steady prose across a long chapter so the document exceeds a hundred kilobytes easily without extra noise.');
  }
  parts.push('[ref-guide]: https://example.com/guide "Guide"');
  return parts.join('\n\n');
}

test('Place 1: one-block prose and inline-reference edits reparse only the edited window with identical facts and issues', async () => {
  const doc = makeBigDoc(900);
  assert.ok(doc.length > 120000);
  const h = buildHarness(doc);
  const mid = 450;

  await h.editBlock(mid, h.liveBlocks[mid].raw + ' Added words.');
  const parsedProseChars = h.parseLog.reduce((a, b) => a + b, 0);
  assert.ok(parsedProseChars < 4096, 'expected local reparse < 4096 chars on prose edit, got ' + parsedProseChars);

  const oracle1 = buildHarness(h.rapier.document.source.read());
  assert.deepEqual(plain(h.rapier.semantic.facts), plain(oracle1.rapier.semantic.facts));
  assert.deepEqual(plain(h.rapier.semantic.issues), plain(oracle1.rapier.semantic.issues));

  await h.editBlock(mid, 'Paragraph with [guide][ref-guide] and missing [ghost][no-such-ref] and [bad](#missing-heading).');
  const parsedInlineChars = h.parseLog.reduce((a, b) => a + b, 0);
  assert.ok(parsedInlineChars < 4096, 'expected local reparse < 4096 chars on inline use edit, got ' + parsedInlineChars);

  const oracle2 = buildHarness(h.rapier.document.source.read());
  assert.deepEqual(plain(h.rapier.semantic.facts), plain(oracle2.rapier.semantic.facts));
  assert.deepEqual(
    h.rapier.semantic.issues.map(x => ({id: x.id, kind: x.kind, location: x.location, targetStart: x.targetStart, expectedText: x.expectedText})),
    oracle2.rapier.semantic.issues.map(x => ({id: x.id, kind: x.kind, location: x.location, targetStart: x.targetStart, expectedText: x.expectedText}))
  );

  const defIdx = h.liveBlocks.length - 1;
  await h.editBlock(defIdx, '[no-such-ref]: https://example.com/found "Found"');
  const parsedDefChars = h.parseLog.reduce((a, b) => a + b, 0);
  assert.ok(parsedDefChars > 100000, 'expected whole-body fallback on definition change, got ' + parsedDefChars);

  const oracle3 = buildHarness(h.rapier.document.source.read());
  assert.deepEqual(plain(h.rapier.semantic.facts), plain(oracle3.rapier.semantic.facts));
  assert.deepEqual(h.rapier.semantic.issues.map(x => x.id), oracle3.rapier.semantic.issues.map(x => x.id));
});

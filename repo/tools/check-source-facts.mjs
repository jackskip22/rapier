import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInContext, runInNewContext} from 'node:vm';
import {pathToFileURL} from 'node:url';
import acorn from '../agent/vendor/acorn.mjs';
import {editorAcceptanceParser, acceptanceFingerprint} from './witnesses/_exactness-browser-parser.mjs';
import {productionParser} from './witnesses/_markdown-standard-lib.mjs';
import {rng, stableJSON, minimizeSequence, minimizeString} from './witnesses/_proving-ground.mjs';
import {MARKDOWN_SEEDS, markdownProfileCases, generateMarkdown} from './corpus/markdown-gen.mjs';
import {readRealMarkdown} from './corpus/real-markdown.mjs';
import {declarations} from './check-satellite-support.mjs';
import {_rapierBodySegmentSpans} from '../editor/segment-matches.mjs';
import {parseAssets, blockwiseAssets, packAssetIndex, restoreAssetIndex} from '../spec/md-assets.mjs';
import {splitOpeningFrontmatter} from '../agent/markdown-spec.mjs';
import {headingAnchors} from '../notes/links.mjs';
import {createMarkdownRenderEngine} from './witnesses/_markdown-render-engine.mjs';
import {createMarkdownRenderer} from '../kit/render-markdown.mjs';
import {historyPlaces, textRoot, rootAfter} from '../kit/rapier-ledger.mjs';
import {installSourceWorker} from '../editor/source-worker.mjs';
import {_splitByTokenStream} from '../editor/source-facts.mjs';
import {mergeHtmlObjectBlocks} from '../spec/html-blocks.mjs';
import {_rapierNormalizePlainTextPaste} from '../editor/plain-paste.mjs';
import {_rapierScanSourceHeadings} from '../agent/markdown.mjs';
import markdownit from '../agent/vendor/markdownit.mjs';
import {markdownPlugins} from '../agent/markdown-plugins.mjs';
import {sourcePrepareCells} from './witnesses/_source-prepare-cells.mjs';
import {sourceAssetRetirementCells} from './witnesses/_source-assets-retirement-cells.mjs';
import {frontmatterEngine} from './witnesses/_frontmatter-engine.mjs';

const names = ['_rapierLineStartOffsets', '_rapierSourceLineSpan', '_rapierHeadingSlugBase', '_rapierNextHeadingSlug',
  '_rapierCollectTokenFacts', '_rapierFinalizeParsedBlocks'];
const vectors = JSON.parse(readFileSync(new URL('./vectors/source-facts-a2.json', import.meta.url), 'utf8'));
const rawLineVectors = JSON.parse(readFileSync(new URL('./vectors/source-facts-a3.json', import.meta.url), 'utf8'));
const plain = value => JSON.parse(JSON.stringify(value));
const same = (actual, expected, message) => assert.equal(stableJSON(actual), stableJSON(expected), message);
function freeze(value, seen = new Set()) {
  if (!value || typeof value !== 'object' || seen.has(value)) return value;
  seen.add(value);
  for (const key of Reflect.ownKeys(value)) freeze(value[key], seen);
  return Object.freeze(value);
}

async function ownerFrom(engine) {
  if (!engine) return import('../editor/source-facts.mjs');
  const source = readFileSync(new URL('../editor/engine.js', import.meta.url), 'utf8');
  const found = new Map();
  const visit = node => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'FunctionDeclaration' && names.includes(node.id?.name)) {
      assert(!found.has(node.id.name), 'ambiguous original declaration: ' + node.id.name);
      found.set(node.id.name, source.slice(node.start, node.end));
    }
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) value.forEach(visit);
      else if (value && typeof value === 'object') visit(value);
    }
  };
  visit(acorn.parse(source, {ecmaVersion: 'latest', sourceType: 'script'}));
  names.forEach(name => assert(found.has(name), 'missing original declaration: ' + name));
  return runInNewContext([...found.values()].join('\n') + '\n({' + names.join(',') + '})', {}, {timeout: 2000});
}

function rawLines(source) {
  const records = [];
  let start = 0;
  for (const match of source.matchAll(/\r\n|\r|\n/g)) {
    records.push({start, end: match.index, next: match.index + match[0].length});
    start = match.index + match[0].length;
  }
  records.push({start, end: source.length, next: source.length});
  return records;
}
function oracleSpan(source, lines, start, end) {
  const first = lines[start]?.start ?? source.length;
  const boundary = lines[end]?.start ?? source.length;
  const last = lines.find(line => line.next === boundary && line.start < boundary);
  return {start: first, end: Math.max(first, last?.end ?? boundary)};
}
const reconstruct = blocks => blocks._rapierPrefix + blocks.map(block => block.leading + block.raw).join('') + blocks._rapierTail;
const compactFact = fact => ({kind: fact.kind, normalizedKey: fact.normalizedKey,
  sourceStart: fact.sourceStart, sourceEnd: fact.sourceEnd, label: fact.label});
function expectedFacts(source, rows) {
  return rows.map(({raw, occurrence = 0, closed, ...fact}) => {
    let start = -1;
    for (let index = 0; index <= occurrence; index++) start = source.indexOf(raw, start + 1);
    assert(start >= 0, 'fixture raw span missing: ' + raw);
    return {...fact, sourceStart: start, sourceEnd: start + raw.length};
  });
}

function documentFor(parts, eol) {
  let source = eol, headings = new Map();
  const blockFacts = [], definitions = [], inlineFacts = [];
  const add = (kind, key, start, raw, label) => ({kind, normalizedKey: key, sourceStart: start,
    sourceEnd: start + raw.length, label});
  for (const part of parts) {
    const raw = part.raw.replaceAll('\n', eol), start = source.length;
    source += raw + eol + eol;
    if (part.kind === 'heading') {
      const count = (headings.get(part.slug) || 0) + 1;
      headings.set(part.slug, count);
      blockFacts.push(add('heading', part.slug + (count > 1 ? '-' + (count - 1) : ''), start, raw, part.label));
    } else if (part.kind === 'reference') {
      blockFacts.push(add('link-definition', 'WHITE PAPER', start, raw, 'WHITE PAPER'));
    } else if (part.kind === 'footnote') {
      definitions.push(add('footnote-definition', 'n', start, raw, 'n'));
    } else if (part.kind === 'uses') {
      for (const [kind, key, text, label] of [
        ['link-reference-use', 'WHITE PAPER', '[manual][ White  Paper ]', ' White  Paper '],
        ['footnote-use', 'n', '[^n]', 'n'], ['local-link-use', 'caf', '#caf', '#caf'],
      ]) inlineFacts.push(add(kind, key, start + raw.indexOf(text), text, label));
    } else if (part.kind === 'fence') {
      blockFacts.push(add('fence', null, start, raw, part.marker));
    }
  }
  return {source, facts: [...blockFacts, ...definitions, ...inlineFacts]};
}
function* semanticCases(seed) {
  const random = rng(seed);
  const labels = [
    {raw: '# Café 世界 😀', label: 'Café 世界 😀', slug: 'caf'},
    {raw: '世界\n----', label: '世界', slug: 'heading'},
    {raw: '### Hello **blade** ###', label: 'Hello blade', slug: 'hello-blade'},
    {raw: '# é under_score', label: 'é under_score', slug: 'e-under_score'},
  ];
  for (let index = 0; index < 36; index++) {
    const parts = Array.from({length: random.int(1, 6)}, () => ({kind: 'heading', ...random.pick(labels)}));
    if (random.bool()) parts.push({kind: 'uses', raw: 'See [manual][ White  Paper ] and [^n] and [go](#caf).'});
    parts.push({kind: 'reference', raw: '[ White  Paper ]: https://example.test/guide "Guide"'});
    parts.push({kind: 'footnote', raw: '[^n]: Note.'});
    const marker = random.pick(['```', '~~~~', '`````']), indent = ' '.repeat(random.int(0, 3));
    parts.push({kind: 'fence', marker, raw: indent + marker + ' text\n# hidden\n' + indent + marker});
    yield {name: seed.toString(16) + '-' + index, parts, eol: random.pick(['\n', '\r\n', '\r'])};
  }
}

export async function bodyBlockSpanCells(source = readFileSync(new URL('../editor/engine.js', import.meta.url), 'utf8')) {
  const app = frontmatterEngine(), {context: api, rapier} = app;
  const header = '\uFEFF---\r\ntitle: "Places 🌱"\r\n---\r\n', prefix = '\r\n', tail = '\r\n\r\n';
  const original = header + prefix + Array.from({length: 64}, (_, index) => 'Paragraph ' + index + ' keeps café and 😀.').join('\r\n\r\n') + tail;
  app.open(original);
  rapier.view.mode = 'read';
  rapier.document.blocks.forEach((block, index) => { block.id = index + 1; block.order = index; });
  const wrappers = new Map();
  Object.assign(api, {_rapierEditingRuntime: {pasteJob: null}, _editorHostEl: () => null,
    window: {getSelection: () => null}, _rapierUserMutationBlocked: () => false,
    _rapierSettlePendingDocumentChange: () => true, _rapierAdjacentBlockWrapper: () => null,
    _rapierRevealSectionForWrapper() {}, _rapierProjectBlockRangesInPlace: () => false, _rapierProjectSplicesInPlace: () => false,
    updateStats() {}, assignHeadingSlugs() {}, rebuildReferenceIndex: () => false,
    _writeBlockDOM(wrapper, block) { wrapper._rapierBlockRaw = block.raw; },
    document: {...api.document, querySelector(selector) {
      const id = Number(/data-block-id="(\d+)"/.exec(selector)?.[1]);
      const block = rapier.document.blocks.find(row => row.id === id);
      if (!block) return null;
      if (!wrappers.has(id)) wrappers.set(id, {_rapierBlockRaw: block.raw});
      return wrappers.get(id);
    }}});
  runInContext(declarations(source, ['_rapierCurrentBodyBlockSpans', '_rapierCanonicalOffsetOfBody',
    '_rapierJournalWindowOffset', '_rapierJournalRowsText', '_rapierJournalBlockRangeSplice',
    '_rapierCommitBlockEdit', '_rapierEmptyBlockFillGap', '_rapierCommitBlockRange', '_rapierCommitBlockRangeReceipt', '_rapierHistoryBlock',
    '_rapierInstallBlockRange', '_reassignOrderForRange', '_rapierBlockSeparator', 'rapierDirty',
    '_rapierProjectBlockEditInPlace', '_rapierProjectBlockRangeInPlace', '_rapierRefreshEditedBlock',
    '_rapierProjectHistoryCommit']), api);
  const rows = () => rapier.document.blocks;
  const spans = () => api._rapierCurrentBodyBlockSpans();
  const ids = () => Array.from(rows(), row => row.id);
  const exact = () => {
    const result = spans(), expected = _rapierBodySegmentSpans(rows(), rapier.document.markdownPrefix);
    same(result, expected, 'every cached interval agrees with the complete body source');
    assert.equal(app.saveProjection(), app.read(), 'frontmatter, prefix, separators and tail reconstruct exactly');
    result.forEach((span, index) => assert.equal(app.read().slice(header.length + span.start, header.length + span.end), rows()[index].raw));
    return result;
  };
  const firstIds = ids(), held = exact(), heldValue = plain(held), target = rows()[41];
  const before = target.raw, after = before + ' Added 🌱';
  const custody = () => plain({source: app.read(), root: rapier.document.source.rootId,
    ids: ids(), spans: spans(), ledger: rapier.undo.ledger, cursor: rapier.undo.cursor});
  const refused = custody();
  assert.equal(api._rapierCommitBlockEdit(target.id, before + ' stale', after), null);
  same(custody(), refused, 'a refused commit preserves exact source, root, IDs, intervals and history');
  const descriptors = rows().map(block => Object.getOwnPropertyDescriptor(block, 'raw'));
  let unrelatedReads = 0;
  rows().forEach((block, index) => Object.defineProperty(block, 'raw', {
    configurable: descriptors[index].configurable, enumerable: descriptors[index].enumerable,
    get() { if (block !== target) unrelatedReads++; return descriptors[index].value; }}));
  try {
    api._rapierCommitBlockEdit(target.id, before, after);
    assert.equal(unrelatedReads, 0, 'a warm local commit reads no unrelated block raw');
  } finally { rows().forEach((block, index) => Object.defineProperty(block, 'raw', descriptors[index])); }
  target.raw = after; api.rapierDirty(target.id);
  const edit = rapier.undo.branch.at(-1), written = original.replace(before, after);
  assert.equal(app.read(), written); exact();
  same(held, heldValue, 'later offset repairs do not mutate held spans');
  assert.throws(() => { held[0].start = 99; }, {name: 'TypeError'});
  assert.throws(() => { held.pop(); }, {name: 'TypeError'});
  await app.replay(edit, true); assert.equal(app.read(), original); same(ids(), firstIds); exact();
  await app.replay(edit, false); assert.equal(app.read(), written); same(ids(), firstIds); exact();

  const start = rows().length - 1, old = api._rapierHistoryBlock(rows()[start]);
  const added = [{...old, raw: old.raw + ' First'}, {id: 1001, raw: 'Second tail 😀', type: 'paragraph', order: 1001, leading: '\r\n\r\n'}];
  assert.ok(api._rapierCommitBlockRange(start, [old], added));
  const insert = rapier.undo.branch.at(-1);
  api._rapierInstallBlockRange(start, 1, added);
  const inserted = written.replace(old.raw, added[0].raw + added[1].leading + added[1].raw);
  assert.equal(app.read(), inserted); exact();
  await app.replay(insert, true); assert.equal(app.read(), written); same(ids(), firstIds); exact();
  assert.equal(api._rapierCurrentBodyBlockSpans([1001]).length, 0, 'a removed tail cannot retain its old cached ID');
  await app.replay(insert, false); assert.equal(app.read(), inserted); exact();
  const last = api._rapierHistoryBlock(rows().at(-1));
  assert.ok(api._rapierCommitBlockRange(rows().length - 1, [last], []));
  api._rapierInstallBlockRange(rows().length - 1, 1, []);
  assert.equal(api._rapierCurrentBodyBlockSpans([last.id]).length, 0, 'deleting the last row retires its cached ID');
  exact();

  const current = rows(), oldPrefix = rapier.document.markdownPrefix;
  rapier.document.markdownPrefix = oldPrefix + '\n';
  same(spans(), _rapierBodySegmentSpans(current, rapier.document.markdownPrefix), 'prefix changes shift every offset');
  rapier.document.markdownPrefix = oldPrefix;
  const changed = current.slice(); changed[0] = {...changed[0], id: 2001, raw: 'Replacement document'};
  rapier.document.blocks = changed;
  same(spans(), _rapierBodySegmentSpans(changed, oldPrefix), 'a replacement block array cannot reuse the old intervals');
  assert.equal(api._rapierCurrentBodyBlockSpans([firstIds[0]]).length, 0);
  rapier.document.blocks = current;
  exact();
  return {ok: true, unrelatedReads, blocks: firstIds.length};
}

export async function checkSourceFacts({engine = false, strict = !engine} = {}) {
  const owner = await ownerFrom(engine), parser = editorAcceptanceParser();
  names.forEach(name => assert.equal(typeof owner[name], 'function', 'missing export: ' + name));
  const { _rapierLineStartOffsets: offsets, _rapierSourceLineSpan: span, _rapierHeadingSlugBase: slug,
    _rapierCollectTokenFacts: collect, _rapierFinalizeParsedBlocks: finalize } = owner;
  const engineSource = readFileSync(new URL('../editor/engine.js', import.meta.url), 'utf8');
  const auxiliaryNames = ['_rapierProtectedCodeMask', '_rapierMarkdownDelimiterEscaped', '_rapierNextReferenceId',
    '_rapierNextNumericFootnoteLabel', '_rapierNormalizeReferenceLabel'];
  const auxiliary = runInNewContext(declarations(engineSource, auxiliaryNames) + '\n({' + auxiliaryNames.join(',') + '})',
    {...owner, md: parser});
  auxiliary._rapierBuildDocumentIssues = (await import('../editor/document-checks.mjs'))._rapierBuildDocumentIssues;
  let passed = 0, sourceCases = 0, semanticCount = 0, spanChecks = 0;
  const failures = [], gaps = new Map();
  async function check(name, fn, gap = null, shrink = null) {
    try { await fn(); passed++; }
    catch (error) {
      const row = {name, message: error.message};
      if (gap) {
        const prior = gaps.get(gap);
        if (prior) prior.observed++;
        else gaps.set(gap, {...row, id: gap, observed: 1});
      } else {
        if (shrink) row.minimized = await shrink();
        failures.push(row);
      }
    }
  }
  function parsed(source) {
    const env = {}, tokens = parser.parse(source, env);
    freeze(tokens); freeze(env);
    const before = stableJSON({tokens, env});
    const facts = collect(source, tokens, slug, parser.utils.normalizeReference, env);
    assert.equal(stableJSON({tokens, env}), before, 'collector mutated parser input');
    const answer = plain(facts);
    if (facts[0]) {
      facts[0].label = 'changed derived output';
      facts[0].evidence.token = 'changed derived evidence';
      same(collect(source, tokens, slug, parser.utils.normalizeReference, env), answer, 'collector output aliases input');
    }
    return {tokens, env, facts: answer};
  }
  function sourceLaws(source) {
    const lines = rawLines(source), expected = lines.map(line => line.start);
    same(offsets(source), expected, 'raw line offsets');
    const starts = freeze(expected.slice());
    for (let start = 0; start <= lines.length + 1; start++) {
      for (const end of new Set([start, start + 1, Math.max(start, lines.length), lines.length + 2].filter(end => end >= start))) {
        same(span(source, starts, start, end), oracleSpan(source, lines, start, end), 'raw line span');
        spanChecks++;
      }
    }
    const blocks = lines.filter(line => line.end > line.start).map((line, index) => ({
      id: index, type: 'paragraph', raw: 'untrusted cache', _sourceStart: line.start, _sourceEnd: line.next,
      rendered: {derived: true}, dirty: true,
    }));
    freeze(blocks);
    const result = finalize(blocks, source);
    assert.equal(reconstruct(result), source, 'prefix/leading/raw/tail exact reconstruction');
    result.forEach((block, index) => {
      assert.notEqual(block, blocks[index], 'fresh block record');
      assert.equal(block.id, null); assert.equal(block.rendered, null); assert.equal(block.dirty, false);
      assert(!Object.hasOwn(block, '_sourceStart') && !Object.hasOwn(block, '_sourceEnd'));
    });
    if (result[0]) result[0].raw = 'changed';
    assert.equal(reconstruct(finalize(blocks, source)), source, 'finalizer returned aliases');
  }

  const headingCases = [
    {labels: ['A', 'A', 'A-2', 'A'], ids: ['a', 'a-1', 'a-2', 'a-3']},
    {labels: ['A', 'A', 'A-1', 'A-1', 'A'], ids: ['a', 'a-1', 'a-1-1', 'a-1-2', 'a-2']},
    {labels: ['A-1', 'A', 'A', 'A-2', 'A'], ids: ['a-1', 'a', 'a-2', 'a-2-1', 'a-3']},
  ];
  const render = createMarkdownRenderEngine({markdownFactory(runtime) {
    const bindings = {...runtime, md: null, RapierRenderMarkdown: {createMarkdownRenderer}, RapierRenderSanitizer: {createRenderSanitizer: () => runtime}, RapierRender: {createRenderer: () => runtime}};
    bindings.globalThis = bindings;
    return runInNewContext(readFileSync(new URL('../editor/render-host.js', import.meta.url), 'utf8') +
      '\n_rapierRenderModule("render-markdown")', bindings);
  }});
  try {
    for (const {labels, ids} of headingCases) {
      const source = labels.map(label => '# ' + label).join('\n\n');
      await check('source and worker heading addresses ' + labels.join(', '), () =>
        same(parsed(source).facts.filter(fact => fact.kind === 'heading').map(fact => fact.normalizedKey), ids));
      await check('Notes heading addresses ' + labels.join(', '), () =>
        same(headingAnchors(source).map(heading => heading.slug), ids));
      await check('rendered heading addresses ' + labels.join(', '), () => {
        const root = render.document.createElement('div');
        root.innerHTML = render.semantic(source);
        same(Array.from(root.querySelectorAll('h1'), heading => heading.id), ids);
      });
    }
    await check('heading addresses reserve existing non-heading targets', () => {
      const root = render.document.createElement('div');
      root.innerHTML = '<a id="a"></a><h1>A</h1><h1>A</h1><h1>A-1</h1>';
      render.markdown._rapierAssignHeadingSlugs(root);
      same(Array.from(root.querySelectorAll('[id]'), element => element.id), ['a', 'a-1', 'a-2', 'a-1-1']);
    });
  } finally { render.close(); }

  await check('source preparation preserves canonical window bytes and carets', sourcePrepareCells);
  await check('poster retirement preserves exact companions without whole-source prose reads', sourceAssetRetirementCells);
  await check('local block spans preserve source and history without revisiting unrelated blocks', bodyBlockSpanCells);

  for (const row of vectors.offsets) await check('retained offsets ' + JSON.stringify(row.source), () => {
    same(offsets(row.source), row.expected);
  });
  for (const row of vectors.spans) await check('retained span ' + row.lines, () => same(span(row.source, freeze(rawLines(row.source).map(line => line.start)), ...row.lines), row.expected));
  for (const row of vectors.slugs) await check('retained slug ' + JSON.stringify(row.value), () => {
    assert.equal(slug(row.value), row.expected);
  });
  await check('empty collector and finalizer', () => {
    same(collect('', freeze([]), slug, null, freeze({})), []);
    const result = finalize(freeze([]), '\r\n');
    same([...result], []); assert.equal(result._rapierPrefix, '\r\n'); assert.equal(result._rapierTail, '');
  });
  await check('exact synthetic collector output, explicit callbacks, frozen input', () => {
    const source = '# A\n\n[a][ r ]\n\n[r]: /one\n[r]: /two\n\n[^n]: body',
      children = [{type: 'text', content: 'A'}], inlineChildren = [{type: 'text', content: '[a][ r ]', _rapierInlineProbeId: 1}],
      tokens = freeze([{type: 'heading_open', tag: 'h1', markup: '#', map: [0, 1], level: 0},
        {type: 'inline', content: 'A', children},
        {type: 'inline', content: '[a][ r ]', map: [2, 3], children: inlineChildren},
        {type: 'reference_definition', map: [4, 5], meta: {label: 'R', mdImageDefinition: {href: '/one', title: 'First'}}},
        {type: 'reference_definition', map: [5, 6], meta: {label: 'R'}}]),
      env = freeze({__rapierInlineCandidates: [{inlineId: 1, kind: 'link-reference-use', rawKey: ' r ', localStart: 0, localEnd: 8,
        evidence: {syntax: 'full-reference'}}], __rapierFootnoteDefinitions: [{label: 'n', startLine: 7, endLine: 8, signature: 'supplied-signature'}]}),
      calls = [], result = collect(source, tokens, value => {calls.push(['slug', value]); return 'own-slug';},
        value => {calls.push(['reference', value]); return 'OWN-REFERENCE';}, env);
    const at = raw => ({sourceStart: source.indexOf(raw), sourceEnd: source.indexOf(raw) + raw.length});
    same(result, [
      {kind: 'heading', normalizedKey: 'own-slug', ...at('# A'), label: 'A', evidence: {token: 'heading_open', markup: '#', level: 1, blockLevel: 0}},
      {kind: 'link-definition', normalizedKey: 'R', ...at('[r]: /one'), label: 'R', evidence: {token: 'reference_definition', mapped: true, occurrence: 0, href: '/one', title: 'First'}},
      {kind: 'link-definition', normalizedKey: 'R', ...at('[r]: /two'), label: 'R', evidence: {token: 'reference_definition', mapped: true, occurrence: 1, href: null, title: null}},
      {kind: 'footnote-definition', normalizedKey: 'n', ...at('[^n]: body'), label: 'n', evidence: {token: 'footnote_reference_open', occurrence: 0, signature: 'supplied-signature'}},
      {kind: 'link-reference-use', normalizedKey: 'OWN-REFERENCE', ...at('[a][ r ]'), label: ' r ', evidence: {syntax: 'full-reference', token: 'inline'}},
    ]);
    same(calls, [['slug', 'A'], ['reference', ' r ']]);
  });
  await check('heading text uses semantic children and fallback slug callback', () => {
    const source = '# ignored', tokens = freeze([{type: 'heading_open', tag: 'h3', markup: '#', map: [0, 1], level: 2},
      {type: 'inline', children: [{type: 'text', content: 'A'}, {type: 'softbreak'}, {type: 'code_inline', content: 'B'},
        {type: 'hardbreak'}, {type: 'html_inline', content: '<span>C</span>'}, {type: 'image', content: 'D'},
        {type: 'emoji', content: '😊'}, {type: 'math_inline', content: 'x'}, {type: 'strong_close', content: 'ignored'}]}]);
    same(collect(source, tokens, null, null, freeze({})), [{kind: 'heading', normalizedKey: 'a-b-cdx',
      sourceStart: 0, sourceEnd: 9, label: 'A B CD😊x', evidence: {token: 'heading_open', markup: '#', level: 3, blockLevel: 2}}]);
    const long = 'L'.repeat(350), longTokens = freeze([{type: 'heading_open', tag: 'h1', markup: '#', map: [0, 1]},
      {type: 'inline', content: long, children: []}]);
    const fact = collect('# ' + long, longTokens, slug, null, freeze({}))[0];
    assert.equal(fact.label, 'L'.repeat(240)); assert.equal(fact.normalizedKey, 'l'.repeat(350));
    assert.equal(fact.sourceEnd, 352);
  });
  await check('inline observation rejects ambiguous or invalid raw ranges', () => {
    const child = {type: 'text', _rapierInlineProbeId: 1}, tokens = source => freeze([{type: 'inline',
      content: source, map: [0, 1], children: [child]}]);
    const candidate = {inlineId: 1, kind: 'link-reference-use', rawKey: ' r ', localStart: 0, localEnd: 2};
    same(collect('ab ab', tokens('ab'), slug, null, freeze({__rapierInlineCandidates: [candidate]})), []);
    for (const change of [{inlineId: 0}, {localStart: -1}, {localEnd: 3}, {localStart: 2, localEnd: 1}, {localStart: Infinity}]) {
      same(collect('ab', tokens('ab'), slug, null, freeze({__rapierInlineCandidates: [{...candidate, ...change}]})), []);
    }
    same(collect('ab', tokens('ab'), slug, null, freeze({__rapierInlineCandidates: [candidate]})), [
      {kind: 'link-reference-use', normalizedKey: 'R', sourceStart: 0, sourceEnd: 2, label: ' r ', evidence: {token: 'inline'}},
    ]);
  });
  await check('exact finalizer ordering, de-duplication, tails and fact binding', () => {
    const source = '\n# A\n\nBody\r\n\r\n', fact = {kind: 'heading', normalizedKey: 'a', sourceStart: 1, sourceEnd: 4, label: 'A', evidence: {token: 'heading_open'}},
      blocks = [{id: 10, type: 'paragraph', raw: 'cached', _sourceStart: 6, _sourceEnd: source.length},
        {id: 9, type: 'heading', raw: 'cached', _sourceStart: 1, _sourceEnd: 4},
        {id: 11, type: 'heading', raw: 'duplicate', _sourceStart: 1, _sourceEnd: 4}];
    blocks._rapierFacts = [fact, {...fact}]; freeze(blocks);
    const result = finalize(blocks, source);
    same([...result], [{id: null, type: 'heading', raw: '# A', leading: '', rendered: null, dirty: false},
      {id: null, type: 'paragraph', raw: 'Body', leading: '\n\n', rendered: null, dirty: false}]);
    assert.equal(result._rapierPrefix, '\n'); assert.equal(result._rapierTail, '\r\n\r\n');
    same(result._rapierFacts, [{...fact, blockId: null, spanIndex: 0}]);
    assert.notEqual(result._rapierFacts[0], fact); assert.equal(reconstruct(result), source);
  });
  await check('finalizer fallback raw lookup and clipped overlapping spans', () => {
    const source = 'a a xyz', input = freeze([{type: 'paragraph', raw: 'a'}, {type: 'paragraph', raw: 'a'},
      {type: 'paragraph', raw: 'wrong', _sourceStart: 3, _sourceEnd: 100}]);
    const result = finalize(input, source);
    same(result.map(block => ({raw: block.raw, leading: block.leading})), [{raw: 'a', leading: ''},
      {raw: 'a', leading: ' '}, {raw: ' xyz', leading: ''}]);
    assert.equal(reconstruct(result), source);
  });

  const placeNames = ['_rapierCurrentBodyBlockSpans', '_rapierCanonicalOffsetOfBody',
    '_rapierExcerptCanonicalBlockSpans', '_rapierMarkdownBodyFromRows', '_rapierMarkdownBodyFromBlocks',
    '_rapierComposeMarkdownDocument', '_rapierProjectionCanonicalText'];
  const placeProgram = declarations(engineSource, placeNames);
  for (const eol of ['\n', '\r\n', '\r']) for (const withHeader of [false, true]) for (const run of [1, 2]) {
    await check('trailing transfer preserves exact change places ' + JSON.stringify({eol, withHeader, run}), () => {
      const prefix = eol, suffix = eol.repeat(run), header = withHeader ? '---' + eol + 'title: Places' + eol + '---' + eol : '';
      let source = prefix;
      const rawRows = ['😀 alpha', 'second beta', 'omega tail'], inputs = [], expected = [];
      for (const [index, raw] of rawRows.entries()) {
        const start = source.length;
        source += raw + suffix;
        inputs.push({type: 'paragraph', raw: 'old cached projection', _sourceStart: start, _sourceEnd: source.length});
        expected.push({id: index + 1, start: header.length + start, end: header.length + start + raw.length, raw});
      }
      const result = finalize(freeze(inputs), source);
      const blocks = result.map((block, index) => ({...block, id: index + 1}));
      const context = {
        rapier: {document: {blocks, markdownPrefix: result._rapierPrefix, markdownTail: result._rapierTail, frontmatter: header}},
        _rapierBodySegmentSpans,
      };
      const api = runInNewContext(placeProgram + '\n({_rapierExcerptCanonicalBlockSpans,_rapierProjectionCanonicalText})', context);
      assert.equal(api._rapierProjectionCanonicalText(), header + source, 'transferred bytes still reconstruct the exact canonical document');
      const spans = api._rapierExcerptCanonicalBlockSpans();
      for (const row of expected) {
        same(spans.get(row.id), {start: row.start, end: row.end}, 'canonical spans are recalculated from raw/leading/prefix');
        assert.equal(spans.get(row.id).end - spans.get(row.id).start, row.raw.length, 'history raw-length boundary');
        assert.equal((header + source).slice(row.start, row.end), row.raw);
      }
      const splices = expected.map(row => ({pos: row.start + row.raw.indexOf(' ') + 1,
        removed: row.raw.slice(row.raw.indexOf(' ') + 1).toUpperCase(), inserted: row.raw.slice(row.raw.indexOf(' ') + 1)})).reverse();
      let initial = header + source;
      for (const row of splices) initial = initial.slice(0, row.pos) + row.removed + initial.slice(row.pos + row.inserted.length);
      const beforeHash = textRoot(initial);
      let afterHash = beforeHash; for (const row of splices) afterHash = rootAfter(afterHash, row);
      const history = freeze({source: header + source, metadata: {filename: 'places.md', docKind: 'markdown'}, revision: 1, earliestRevision: 0, records: [{beforeHash, afterHash, splices,
        transaction: {id: 'raw-transfer:1', documentAuthority: 'raw-transfer', baseRevision: 0, revision: 1,
          actor: {kind: 'agent', id: 'source-facts'}, createdAt: 1, operation: 'document.apply_edits'}}]});
      const places = historyPlaces(history, blocks.map(block => ({id: block.id, from: spans.get(block.id).start, to: spans.get(block.id).end})));
      assert.equal(places.ok, true); assert.equal(places.initialSource, initial);
      same(places.blocks.map(block => ({id: block.id, source: block.source, acts: block.acts.map(act => ({
        before: act.before, after: act.after}))})), expected.map(row => ({id: row.id, source: row.raw, acts: [{
        before: {from: row.start, to: row.end, source: row.raw.slice(0, row.raw.indexOf(' ') + 1) + row.raw.slice(row.raw.indexOf(' ') + 1).toUpperCase()},
        after: {from: row.start, to: row.end, source: row.raw}}]})),
      'each retained act uses the exact canonical UTF-16 block interval after parser trailing-byte transfer');
    });
  }

  for (const row of vectors.parser) for (const eol of ['\n', '\r\n', '\r']) {
    const source = row.source.replaceAll('\n', eol), expected = row.facts.map(fact => ({...fact, raw: fact.raw.replaceAll('\n', eol)}));
    await check(row.name + ' ' + JSON.stringify(eol), () => {
      same(parsed(source).facts.map(compactFact), expectedFacts(source, expected), 'independent retained semantic spans');
    }, row.gap === 'multiline-inline' && eol !== '\n' ? (eol === '\r' ? 'SF-CR-INLINE' : 'SF-CRLF-INLINE') : null);
    if (expected.some(fact => 'closed' in fact)) await check(row.name + ' closure ' + JSON.stringify(eol), () => {
      same(parsed(source).facts.filter(fact => fact.kind === 'fence').map(fact => fact.evidence.closed), expected.filter(fact => 'closed' in fact).map(fact => fact.closed));
    }, eol === '\r' ? 'SF-CR-FENCE' : null);
  }

  for (const [raw, closed, body] of [
    ['```mermaid\nflowchart TD\n A --> B', false, 'flowchart TD\n A --> B'],
    ['```mermaid\nflowchart TD\n A --> B\n', false, 'flowchart TD\n A --> B\n'],
    ['```mermaid', false, ''],
    ['```mermaid\n```', true, ''],
    ['```mermaid\nflowchart TD\n A --> B\n```\t', true, 'flowchart TD\n A --> B\n'],
    ['~~~~mermaid\nflowchart TD\n A --> B\n~~~', false, 'flowchart TD\n A --> B\n~~~'],
    ['~~~~mermaid\nflowchart TD\n A --> B\n````', false, 'flowchart TD\n A --> B\n````'],
    ['~~~~mermaid\nflowchart TD\n A --> B\n~~~~~', true, 'flowchart TD\n A --> B\n'],
    ['> ```mermaid\n> flowchart TD\n> A --> B\n> ```', true, 'flowchart TD\nA --> B\n'],
    ['> ```mermaid\n> flowchart TD\n> A --> B\n\nOutside', false, 'flowchart TD\nA --> B\n'],
    ['100. ```mermaid\n     flowchart TD\n     A --> B\n     ```', true, 'flowchart TD\nA --> B\n'],
    ['> - ```mermaid\n>   flowchart TD\n>   A --> B\n>   ```', true, 'flowchart TD\nA --> B\n'],
    ['```mermaid\nflowchart TD\n A --> B\n\n# Kept heading\n\n<script>kept text</script>', false,
      'flowchart TD\n A --> B\n\n# Kept heading\n\n<script>kept text</script>'],
  ]) for (const eol of ['\n', '\r\n', '\r']) await check('fence boundary ' + JSON.stringify({raw, eol}), () => {
    const source = raw.replaceAll('\n', eol), result = parsed(source);
    const token = result.tokens.find(token => token.type === 'fence');
    assert.equal(token.content, body, 'the parser keeps every body line, including apparent trailing prose');
    assert.equal(token.meta.rapierFenceClosed, closed);
    const fact = result.facts.find(fact => fact.kind === 'fence');
    assert.equal(fact.evidence.closed, closed);
    assert.equal(fact.evidence.language, 'mermaid');
    const issues = auxiliary._rapierBuildDocumentIssues(result.facts, source, offsets(source));
    assert.equal(issues.some(issue => issue.kind === 'unclosed-fence'), !closed);
    if (!closed) assert.equal(issues.find(issue => issue.kind === 'unclosed-fence').expectedText, token.markup);
  });

  const realMarkdown = readRealMarkdown(), agentParser = productionParser();
  for (const row of realMarkdown) await check('real Markdown source facts ' + row.file, () => {
    const {body} = splitOpeningFrontmatter(row.text), {tokens, facts} = parsed(body);
    same(acceptanceFingerprint(tokens), acceptanceFingerprint(agentParser.parse(body, {})),
      row.file + ': editor and agent Markdown grammars disagree');
    for (const fact of facts) {
      assert(Number.isInteger(fact.sourceStart) && Number.isInteger(fact.sourceEnd)
        && fact.sourceStart >= 0 && fact.sourceEnd >= fact.sourceStart && fact.sourceEnd <= body.length,
      row.file + ': a source fact escaped the authored body');
    }
    for (const expected of row.facts) {
      const start = body.indexOf(expected.raw);
      assert(start >= 0 && facts.some(fact => fact.kind === expected.kind && fact.sourceStart === start
        && fact.sourceEnd === start + expected.raw.length), row.file + ': missing exact source fact ' + expected.raw);
    }
  });
  const sourceRows = [...realMarkdown, ...markdownProfileCases(), ...MARKDOWN_SEEDS.flatMap(seed => [...generateMarkdown(seed, {count: 32, maxBytes: 4096})])];
  for (const row of sourceRows) {
    sourceCases++;
    await check('source grammar ' + row.name, () => sourceLaws(row.text), null,
      () => minimizeString(row.text, text => {try {sourceLaws(text); return false;} catch {return true;}}, 80));
  }
  await check('parse worker replies equal the main-thread split', async () => {
    const replies = [], scope = {markdownit, ...markdownPlugins, postMessage: value => replies.push(structuredClone(value))};
    installSourceWorker(scope);
    const page = editorAcceptanceParser(), shape = blocks => blocks.map(block => [block.type, block._sourceStart, block._sourceEnd]);
    const ask = async data => { replies.length = 0; await scope.onmessage({data: {reqId: 1, ...data}}); return replies.slice(); };
    const reply = head => { const spans = new Int32Array(head.blockSpans), rows = [];
      for (let at = 0; at < spans.length; at += 3) rows.push([head.blockTypes[spans[at]], spans[at + 1], spans[at + 2]]);
      return rows; };
    for (const row of [...sourceRows, {name: 'html fence with layout', text: '```html\n<p>x</p>\n```\n<!--md-layout:v1 width=50%-->\n\nAfter'}]) {
      const split = _splitByTokenStream(row.text, page);
      const [single] = await ask({markdown: row.text}), [head, late] = await ask({markdown: row.text, twoPhase: true});
      same(reply(single), shape(split), row.name + ': worker blocks');
      same(single.facts, split._rapierFacts, row.name + ': worker facts');
      const merged = rows => shape(mergeHtmlObjectBlocks(rows.map(([type, _sourceStart, _sourceEnd]) => ({type, _sourceStart, _sourceEnd})), row.text));
      same(merged(reply(head)), shape(split), row.name + ': phase-one blocks');
      same(late.facts, split._rapierFacts, row.name + ': phase-two facts');
      const pasted = _rapierNormalizePlainTextPaste(row.text), [paste] = await ask({markdown: row.text, plainText: true});
      assert.equal(paste.source, pasted, row.name + ': plain paste');
      same(reply(paste), shape(_splitByTokenStream(pasted, page)), row.name + ': plain paste blocks');
      const [outline] = await ask({markdown: row.text, headingsOnly: true, limit: 64}), scanned = _rapierScanSourceHeadings(row.text, 64);
      same([[...new Int32Array(outline.headings)], outline.headingsTotal], [[...new Int32Array(scanned.buffer)], scanned.total], row.name + ': outline');
    }
    const [many] = await ask({markdown: 'a\n\n'.repeat(20000)});
    assert.equal(many.refusal, undefined, 'a long document is never refused');
    assert.equal(reply(many).length, 20000, 'a long document parses every block');
  });
  for (const seed of MARKDOWN_SEEDS) for (const row of semanticCases(seed)) {
    semanticCount++;
    const verify = parts => {
      const {source, facts} = documentFor(parts, row.eol);
      same(parsed(source).facts.map(compactFact), facts, 'generated grammar semantic spans');
    };
    await check('semantic grammar ' + row.name, () => verify(row.parts), null,
      () => minimizeSequence(row.parts, parts => {try {verify(parts); return false;} catch {return true;}}, 80));
  }
  for (const row of vectors.gaps) await check(row.law, () => {
    if ('expectedClosed' in row) assert.equal(parsed(row.source).facts[0].evidence.closed, row.expectedClosed);
    else if ('expectedRaw' in row) {
      const result = finalize(freeze([{type: 'paragraph', raw: row.source, _sourceStart: 0, _sourceEnd: row.source.length}]), row.source);
      assert.equal(result[0].raw, row.expectedRaw); assert.equal(result._rapierTail, row.expectedTail);
      assert.equal(reconstruct(result), row.source);
    } else if (row.expected) same(parsed(row.source).facts.map(compactFact), [row.expected]);
    else {
      const fact = {kind: 'heading', sourceStart: 0, sourceEnd: 1, evidence: {token: 'heading_open', detail: {kind: 'kept'}}},
        blocks = [{type: 'paragraph', raw: row.source, _sourceStart: 0, _sourceEnd: 1}];
      blocks._rapierFacts = [fact]; freeze(blocks);
      const result = finalize(blocks, row.source);
      assert.notEqual(result._rapierFacts[0].evidence, fact.evidence, 'finalized fact evidence still aliases input');
      assert.equal(result._rapierFacts[0].evidence.detail, fact.evidence.detail, 'evidence copy remains shallow');
      result._rapierFacts[0].evidence.token = 'derived';
      assert.equal(fact.evidence.token, 'heading_open');
    }
  }, row.id);
  for (const eol of ['\n', '\r\n', '\r']) {
    await check('real parser fourth-line diagnostic ' + JSON.stringify(eol), () => {
      const raw = '[missing][destination]', source = ['```', 'code', '```', raw].join(eol);
      const facts = parsed(source).facts;
      const issues = auxiliary._rapierBuildDocumentIssues(facts, source, offsets(source));
      assert.equal(issues.length, 1, 'single-line fourth paragraph reaches diagnostics through the real collector');
      assert.equal(issues[0].kind, 'missing-link-definition');
      assert.equal(issues[0].location, 'line 4'); assert.equal(issues[0].expectedText, raw);
    });
    for (const row of rawLineVectors.reservation) await check(row.name + ' ' + JSON.stringify(eol), () => {
      const source = row.source.replaceAll('\n', eol);
      if (row.reference) assert.equal(auxiliary._rapierNextReferenceId(source), row.reference);
      if (row.footnote) assert.equal(auxiliary._rapierNextNumericFootnoteLabel(source), row.footnote);
    });
    for (const row of rawLineVectors.diagnostics) await check(row.name + ' ' + JSON.stringify(eol), () => {
      const source = row.source.replaceAll('\n', eol), raw = '[' + row.label + ']', start = source.indexOf(raw);
      const facts = freeze([{kind: 'link-reference-use', normalizedKey: row.label.toUpperCase(), label: row.label,
        sourceStart: start, sourceEnd: start + raw.length, evidence: {token: 'inline'}}]);
      const issues = auxiliary._rapierBuildDocumentIssues(facts, source, offsets(source));
      assert.equal(issues.length, 1);
      assert.equal(issues[0].location, 'line ' + row.line);
      assert.equal(issues[0].expectedText, raw);
    });
  }
  await check('picture index folded from blocks equals the whole parse', () => {
    const independent = editorAcceptanceParser();
    const cut = source => {
      const bodyOffset = splitOpeningFrontmatter(source).bodyOffset, markdown = source.slice(bodyOffset);
      const tokens = parser.parse(markdown, {}), starts = offsets(markdown), rows = [];
      for (let i = 0; i < tokens.length; i++) {
        const tok = tokens[i];
        if (tok.level !== 0 || tok.nesting === -1 || !tok.map) continue;
        const at = span(markdown, starts, tok.map[0], tok.map[1]), raw = markdown.slice(at.start, at.end);
        if (raw) rows.push({start: bodyOffset + at.start, raw});
        if (tok.nesting === 1) { let depth = 1; while (++i < tokens.length) { if (tokens[i].level === 0 && tokens[i].nesting === 1) depth++; if (tokens[i].level === 0 && tokens[i].nesting === -1) depth--; if (depth === 0) break; } }
      }
      return {rows, bodyOffset};
    };
    const shape = index => stableJSON({assets: [...index.assets.entries()], blocks: index.blocks, duplicateLabels: [...index.duplicateLabels], appendixStart: index.appendixStart, references: index.references});
    const random = rng(0x5ab10c4e), pick = list => list[Math.floor(random() * list.length)];
    const svg = k => 'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><rect width="' + k + '"/></svg>').toString('base64');
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
    for (const [url, expected] of [
      [png, png], [svg(1), svg(1)], ['DaTa:IMAGE/PNG;BASE64,AA==', 'DaTa:IMAGE/PNG;BASE64,AA=='],
      ['data:image/png;base64,AA%3D%3D', 'data:image/png;base64,AA%3D%3D'],
      ['data:image/png;base64,A A==', 'data:image/png;base64,A%20A=='],
      ['https://例子.test/雪 path', 'https://xn--fsqu00a.test/%E9%9B%AA%20path'],
    ]) assert.equal(parser.normalizeLink(url), expected, 'picture handling must preserve the destination\'s exact normalized meaning');
    const labels = ['pic', 'Pic', 'p i c', 'two', 'x y', 'ünï', '7'];
    const pieces = [() => 'A paragraph of prose, with some words.', () => '# A heading',
      () => `[${pick(labels)}]: ${pick([svg(random() * 100 | 0), png, 'https://example.com/a.png', 'data:image/svg+xml;base64,notbase64!'])}${random() < 0.3 ? ' "a title"' : ''}`,
      () => `> quoted\n> [${pick(labels)}]: ${svg(1)}`, () => `- item\n\n  [${pick(labels)}]: ${svg(2)}`, () => `\`\`\`\n[${pick(labels)}]: ${svg(3)}\n\`\`\``,
      () => `<div>\n[${pick(labels)}]: ${svg(4)}\n</div>`, () => `    [${pick(labels)}]: ${svg(5)}`, () => `A paragraph line\n[${pick(labels)}]: ${svg(6)}`,
      () => `![shown][${pick(labels)}]`, () => 'Setext\n===', () => `[${pick(labels)}]:\n${svg(7)}`, () => '*[HTML]: Hyper Text',
      () => `Footnoted[^n]\n\n[^n]: the note\n\n    [${pick(labels)}]: ${svg(8)}`, () => 'text with a NUL \0 inside'];
    const documents = [
      '[same]: https://example.test/first.png "remote first"\n[same]: ' + png + '\n',
      '[same]: ' + png + '\n[same]: https://example.test/later.png\n[same]: ' + svg(2) + '\n',
      '[repeated]: ' + png + ' "' + png + '"\n',
      '[' + png + ']: ' + png + '\n',
      '[escaped]: <data:image/png;base64,AA&#x3D;&#x3D;> "snow &amp; 雪"\n',
      '[multiline]:\n  <' + png + '>\n  "one\n  two"\n',
      '> [quoted]: ' + png + '\n\n- item\n\n  [listed]: ' + svg(3) + '\n',
      '[malformed]: data:image/png;base64,notbase64!\n\n[valid]: ' + png + '\n',
      '\uFEFF---\r\ntitle: "[front]: ' + png + '"\r\n---\r\nWords 😀\r\n\r\n[pic]: ' + png + ' "snow 雪"\r\n',
    ];
    for (let n = 0; n < 500; n++) {
      let body = Array.from({length: 1 + (random() * 8 | 0)}, () => pick(pieces)()).join(pick(['\n\n', '\n\n\n', '\n'])) + pick(['', '\n', '\n\n  \n']);
      if (random() < 0.3) body = '---\ntitle: x\n---\n' + body;
      if (random() < 0.2) body = '﻿' + body;
      if (random() < 0.3) body = body.replace(/\n/g, '\r\n');
      documents.push(body);
      for (let e = 0; e < 4; e++) {
        const at = random() * (body.length + 1) | 0;
        body = random() < 0.5 ? body.slice(0, at) + pick(['a', ' ', '\n', ']', ':', '[', '>', '`', '-', '\r\n', '\n\n']) + body.slice(at) : body.slice(0, at) + body.slice(at + 1);
        documents.push(body);
      }
    }
    documents.push(Array.from({length: 1030}, (_, k) => `[a${k}]: ${png}`).join('\n'));
    for (const row of markdownProfileCases()) documents.push(row.text);
    let folded = 0, definitions = 0;
    for (const source of documents) {
      const {rows, bodyOffset} = cut(source), whole = parseAssets(source, independent, bodyOffset);
      const packet = structuredClone(packAssetIndex(whole, bodyOffset));
      const restored = restoreAssetIndex(source, packet, {offset: bodyOffset, bodyOffset, factory: parser});
      assert.equal(shape(restored), shape(whole), 'asset packet changed exact source spans, references or precedence: ' + JSON.stringify(source).slice(0, 200));
      if (bodyOffset) {
        const body = source.slice(bodyOffset), expected = parseAssets(body, independent);
        const restoredBody = restoreAssetIndex(body, packet, {factory: parser});
        assert.equal(shape(restoredBody), shape(expected), 'a body-relative asset packet changed source spans after opening frontmatter');
      }
      for (const row of rows) if (row.raw.includes(']:')) {
        assert.equal(shape(parseAssets(row.raw, parser)), shape(parseAssets(row.raw, independent)),
          'a prepared definition changes its own independent Markdown meaning: ' + JSON.stringify(row.raw).slice(0, 200));
      }
      const index = blockwiseAssets(source, rows, raw => parseAssets(raw, parser), bodyOffset);
      definitions += whole.blocks.length;
      if (index === null) continue;
      folded++;
      assert.equal(shape(index), shape(whole), 'folded picture index differs from the whole parse: ' + JSON.stringify(source).slice(0, 200));
    }
    assert.ok(folded > 0 && definitions > 0, 'the corpus folded nothing');
    sourceCases += documents.length;
  });
  await check('prepared picture identities keep exact source-store block hashes', async () => {
    const store = runInNewContext(readFileSync(new URL('../editor/source-store.js', import.meta.url), 'utf8') +
      '\nRapierSourceStore', {TextEncoder, TextDecoder});
    let response;
    const scope = {markdownit, ...markdownPlugins, postMessage: value => { if (value.result || value.error) response = structuredClone(value); }};
    installSourceWorker(scope);
    const parser = editorAcceptanceParser();
    const svg = 'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><text>雪😀</text></svg>').toString('base64');
    const sources = [
      `Words\n\n[picture]: ${svg} "雪😀"\n`,
      `\uFEFF---\r\ntitle: "雪😀"\r\n---\r\nWords\r\n\r\n[picture]: ${svg}\r\n`,
      `> [nested]: ${svg}\n\n[picture]: ${svg}\n[picture]: ${svg} "duplicate"\n`,
      `${'a'.repeat(1020)}😀\n\n[picture]: ${svg}\n\n[remote]: https://example.test/雪\n`,
      `Words\n\n[picture]: data:image/png;base64,${'AAAA'.repeat(65536)}\n`,
      `Words\n\n[picture]: ${svg}\n[font:Carried]: data:font/woff2;base64,d09GMgAAAAAAAAAA\n`,
    ];
    for (const source of sources) {
      response = null;
      await scope.onmessage({data: {operation: 'begin', kind: 'prepare'}});
      for (let at = 0; at < source.length; at += 1021) await scope.onmessage({data: {operation: 'part', text: source.slice(at, at + 1021)}});
      await scope.onmessage({data: {operation: 'finish'}});
      assert.ok(response?.result, response?.error || 'the source owner returned no reading');
      const rows = parseAssets(source, parser, splitOpeningFrontmatter(source).bodyOffset).blocks.filter(row => row.topLevel);
      assert.equal(response.result.imageHashes.length, rows.length);
      if (source.includes('[font:Carried]')) {
        assert.equal(response.result.summary.records, 2, 'prepared footer retains the image and font definitions');
        assert.equal(response.result.summary.count, 2, 'font definitions do not reuse image identities');
        assert.equal(source.slice(response.result.summary.recordStart), source.slice(source.indexOf('[picture]:')),
          'the combined asset footer keeps every original definition byte');
      }
      response.result.imageHashes.forEach((fact, at) => {
        const row = rows[at];
        assert.equal(source.slice(fact.start, fact.end), row.source, 'prepared identity changed the definition code units');
        assert.equal(fact.hash, store.fnv1a32(row.source), 'the worker changed the source-store identity algorithm');
        assert.notEqual(fact.hash, store.fnv1a32(row.source + 'x'), 'a changed definition cannot reuse the prepared identity');
      });
    }
    sourceCases += sources.length;
  });
  const isStrict = !engine || strict;
  const result = {owner: engine ? 'editor/engine.js (original declarations)' : 'editor/source-facts.mjs',
    node: process.version, passed, failed: failures.length + (isStrict ? [...gaps.values()].reduce((sum, gap) => sum + gap.observed, 0) : 0),
    unexpectedFailures: failures.length, sourceCases, semanticCases: semanticCount, realMarkdownDocuments: realMarkdown.length,
    spanChecks, seeds: MARKDOWN_SEEDS, gaps: [...gaps.values()], failures,
    strict: isStrict, scope: 'Node raw spans, immutable observation, exact reconstruction, real parser and source-worker handler facts, canonical history places and exact before/after UTF-16 intervals; in-process PREPARE handler with chunked input; no native worker transfer, browser or rendered geometry'};
  result.ok = !failures.length && (!result.strict || !gaps.size);
  return result;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const args = process.argv.slice(2);
  if (args.some(arg => !['--engine', '--strict'].includes(arg))) throw new Error('Usage: node tools/check-source-facts.mjs [--engine] [--strict]');
  const result = await checkSourceFacts({engine: args.includes('--engine'), strict: args.includes('--strict') || !args.includes('--engine')});
  console.log(JSON.stringify(result, null, 2));
  console.log(`source-facts: ${result.passed} passed, ${result.failed} failed; ${result.gaps.length} named ${result.strict ? 'blocking' : 'baseline'} gaps`);
  process.exitCode = result.ok ? 0 : 1;
}

import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import {mixedDocument} from './probes/editor-speed.mjs';
import {productionParser} from './witnesses/_markdown-standard-lib.mjs';
import {declarations} from './check-satellite-support.mjs';
import * as Assets from '../images/assets.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..');

productionParser();

function createHarness() {
  const engineSource = readFileSync(resolve(REPO, 'editor/engine.js'), 'utf8');
  const names = [
    'FOOTNOTE_REF_RE', 'FOOTNOTE_DEF_RE', 'ABBR_DEF_RE',
    '_rapierEmptyReferenceIndex', '_rapierBuildReferenceIndex',
    '_rapierChangedMapKeys', '_rapierAbbreviationMap',
    '_rapierReferenceIndexDelta', '_rapierApplyReferenceIndex',
    '_rapierReferenceNeutralRows', 'rebuildReferenceIndex',
    '_rapierMarkdownBodyFromRows', '_rapierMarkdownBodyFromBlocks',
  ];
  const extracted = declarations(engineSource, names);
  let fullBodyJoins = 0;
  const ctx = vm.createContext({
    RapierImageAssets: Assets,
    RapierRenderMarkdown: {tableCaptionPrefix: /^Table:/},
    rapier: {
      document: {markdownPrefix: '', markdownTail: '', frontmatter: '', blocks: []},
      semantic: {
        referenceCache: null,
        references: null,
        referenceRevision: 0,
        referenceDelta: null,
      },
    },
    Map, Set, WeakMap, Object, Array, String, Number, RegExp, Math,
  });
  ctx.globalThis = ctx;
  vm.runInContext(extracted + '\nObject.assign(globalThis, {' + names.join(',') + '});', ctx);
  ctx.rapier.semantic.references = Object.seal(ctx._rapierEmptyReferenceIndex());
  ctx.rapier.semantic.referenceDelta = ctx._rapierReferenceIndexDelta(null, null);
  const rawBodyFromBlocks = ctx._rapierMarkdownBodyFromBlocks;
  ctx._rapierMarkdownBodyFromBlocks = function (blocks, rawById) {
    fullBodyJoins++;
    return rawBodyFromBlocks(blocks, rawById);
  };
  return {
    ctx,
    getJoins: () => fullBodyJoins,
    resetJoins: () => { fullBodyJoins = 0; },
    oracleIndex(blocks) {
      const joined = rawBodyFromBlocks(blocks);
      return ctx._rapierBuildReferenceIndex(blocks.map(b => ({...b})), joined);
    },
  };
}

function normalizeIndex(idx) {
  return {
    links: Object.fromEntries(
      Object.keys(idx.linkReferences).sort().map(k => [k, {href: idx.linkReferences[k].href, title: idx.linkReferences[k].title || ''}])
    ),
    footnotes: [...idx.footnoteDefs.entries()].sort((a, b) => a[0].localeCompare(b[0])),
    abbreviations: idx.abbreviationDefs,
  };
}

test('no one-argument rebuildReferenceIndex call sites remain in engine.js or imagetools.js', () => {
  for (const rel of ['editor/engine.js', 'editor/imagetools.js']) {
    const src = readFileSync(resolve(REPO, rel), 'utf8');
    const oneArgMatches = src.match(/rebuildReferenceIndex\(\s*rapier\.document\.blocks\s*\)/g) || [];
    assert.equal(oneArgMatches.length, 0, rel + ' still has one-argument rebuildReferenceIndex call');
  }
});

test('1 MB non-neutral edits and former 1-arg caller mutations perform zero full-body joins and match full-parse oracle', () => {
  const {ctx, getJoins, resetJoins, oracleIndex} = createHarness();
  const base = mixedDocument(3950);
  const docText = base.text.trimEnd() + '\n\n' + [
    '[ref-one]: https://example.com/one "One"',
    '[ref-two]: https://example.com/two "Two"',
    '[^note-a]: First note\n    continued',
    '*[MD]: Markdown',
  ].join('\n\n');
  assert(Buffer.byteLength(docText, 'utf8') >= 1048576);

  const blocks = docText.split('\n\n').map((raw, i) => ({
    id: i + 1,
    type: 'paragraph',
    raw,
    leading: i === 0 ? null : '\n\n',
  }));
  ctx.rapier.document.blocks = blocks;

  resetJoins();
  assert.equal(ctx.rebuildReferenceIndex(blocks), true);
  assert.equal(getJoins(), 0);
  assert.deepEqual(normalizeIndex(ctx.rapier.semantic.references), normalizeIndex(oracleIndex(blocks)));

  const mutations = [
    () => {
      const i = 12, before = {...blocks[i]};
      blocks[i] = {...before, raw: before.raw + ' [ref-one] and [^note-a]'};
      ctx.rebuildReferenceIndex(blocks, [before], [blocks[i]]);
    },
    () => {
      const i = blocks.length - 4, before = {...blocks[i]};
      blocks[i] = {...before, raw: '[ref-one]: https://example.com/one-updated "One V2"'};
      ctx.rebuildReferenceIndex(blocks, [before], [blocks[i]]);
    },
    () => {
      const i = 30, before = {...blocks[i]};
      blocks[i] = {...before, raw: '[ref-two]: https://example.com/early-wins "Early"'};
      ctx.rebuildReferenceIndex(blocks, [before], [blocks[i]]);
    },
    () => {
      const i = 30, before = {...blocks[i]};
      blocks[i] = {...before, raw: 'ordinary words restoring later ref-two'};
      ctx.rebuildReferenceIndex(blocks, [before], [blocks[i]]);
    },
    () => {
      const ins = {id: 50001, type: 'paragraph', raw: '[inserted-ref]: /inserted', leading: '\n\n'};
      blocks.splice(50, 0, ins);
      ctx.rebuildReferenceIndex(blocks, [], [ins]);
    },
    () => {
      const [removed] = blocks.splice(50, 1);
      ctx.rebuildReferenceIndex(blocks, [removed], []);
    },
    () => {
      const i = 75, before = blocks[i].raw;
      blocks[i].raw = before + '\n[img-edit-ref]: https://example.com/pic.png';
      ctx.rebuildReferenceIndex(blocks, [{...blocks[i], raw: before}], [blocks[i]]);
    },
    () => {
      const i = blocks.length - 2, before = {...blocks[i]};
      blocks[i] = {...before, raw: '[^note-a]: Updated note\n    line two'};
      ctx.rebuildReferenceIndex(blocks, [before], [blocks[i]]);
    },
    () => {
      const i = blocks.length - 1, before = {...blocks[i]};
      blocks[i] = {...before, raw: '*[MD]: Markdown Spec'};
      ctx.rebuildReferenceIndex(blocks, [before], [blocks[i]]);
    },
    () => {
      ctx._rapierBuildReferenceIndex(blocks);
    },
  ];

  for (const step of mutations) {
    step();
    assert.equal(getJoins(), 0);
    assert.deepEqual(normalizeIndex(ctx.rapier.semantic.references), normalizeIndex(oracleIndex(blocks)));
  }
});

test('coupled blocks, unclosed fences, math, HTML comments, loose lists, and BOM match full-parse oracle with zero full-body joins', () => {
  const {ctx, getJoins, oracleIndex} = createHarness();
  ctx.rapier.document.markdownPrefix = '\uFEFF';
  const blocks = [
    {id: 1, raw: '[bom-ref]: /bom "BOM Title"', leading: null},
    {id: 2, raw: '1. ordered list item', leading: '\n\n'},
    {id: 3, raw: '    [list-ref]: /inside-ordered-list', leading: '\n\n'},
    {id: 4, raw: '```md\nunclosed fence start', leading: '\n\n'},
    {id: 5, raw: '[swallowed-by-fence]: /nope', leading: '\n\n'},
    {id: 6, raw: '```', leading: '\n\n'},
    {id: 7, raw: '[split-title]: /split', leading: '\n\n'},
    {id: 8, raw: '"Title Across Single Newline"', leading: '\n'},
    {id: 9, raw: '<!-- unclosed comment', leading: '\n\n'},
    {id: 10, raw: '[swallowed-by-html]: /html-nope\n-->', leading: '\n\n'},
    {id: 11, raw: '$$\nunclosed math', leading: '\n\n'},
    {id: 12, raw: '[swallowed-by-math]: /math-nope\n$$', leading: '\n\n'},
    {id: 13, raw: '[^dup]: first footnote', leading: '\n\n'},
    {id: 14, raw: '[^dup]: second footnote wins\n*[AB]: first abbr', leading: '\n\n'},
    {id: 15, raw: '*[AB]: second abbr loses', leading: '\n\n'},
  ];
  ctx.rapier.document.blocks = blocks;

  ctx.rebuildReferenceIndex(blocks);
  assert.equal(getJoins(), 0);
  assert.deepEqual(normalizeIndex(ctx.rapier.semantic.references), normalizeIndex(oracleIndex(blocks)));
  assert.equal(ctx.rapier.semantic.references.linkReferences['SWALLOWED-BY-FENCE'], undefined);
  assert.equal(ctx.rapier.semantic.references.linkReferences['LIST-REF']?.href, '/inside-ordered-list');
  assert.equal(ctx.rapier.semantic.references.linkReferences['SPLIT-TITLE']?.title, 'Title Across Single Newline');

  const beforeFence = {...blocks[4]};
  blocks[4] = {...beforeFence, raw: 'closed early\n```'};
  const beforeClose = {...blocks[5]};
  blocks[5] = {...beforeClose, raw: '[now-live]: /live-after-close'};
  ctx.rebuildReferenceIndex(blocks, [beforeFence, beforeClose], [blocks[4], blocks[5]]);
  assert.equal(getJoins(), 0);
  assert.deepEqual(normalizeIndex(ctx.rapier.semantic.references), normalizeIndex(oracleIndex(blocks)));
  assert.equal(ctx.rapier.semantic.references.linkReferences['NOW-LIVE']?.href, '/live-after-close');
});

test('a block whose brackets are only links inside its lines is neutral: no whole-document index pass, same index', () => {
  const {ctx, oracleIndex} = createHarness();
  const paragraphs = Array.from({length: 400}, (_, i) => 'Paragraph ' + i + ' has [a link](https://example.com/' + i + ') and [a reference][ref-one] in it.');
  const blocks = [...paragraphs, '[ref-one]: https://example.com/one "One"', '[^note]: A note', '*[MD]: Markdown']
    .map((raw, i) => ({id: i + 1, type: 'paragraph', raw, leading: i === 0 ? null : '\n\n'}));
  ctx.rapier.document.blocks = blocks;
  ctx.rebuildReferenceIndex(blocks);
  const build = ctx._rapierBuildReferenceIndex;
  let builds = 0;
  ctx._rapierBuildReferenceIndex = (...args) => { builds++; return build(...args); };
  const edit = (i, raw) => {
    const before = {...blocks[i]};
    blocks[i] = {...before, raw};
    return ctx.rebuildReferenceIndex(blocks, [before], [blocks[i]]);
  };
  assert.equal(edit(10, blocks[10].raw + ' More words with [another](https://example.com/x).'), false);
  const [first, second] = ['Paragraph 20 has [a link](https://example.com/20)', 'and [a reference][ref-one] in it.'];
  const before = {...blocks[20]};
  blocks.splice(20, 1, {...before, raw: first}, {id: 9001, type: 'paragraph', raw: second, leading: '\n\n'});
  assert.equal(ctx.rebuildReferenceIndex(blocks, [before], [blocks[20], blocks[21]]), false);
  const joined = blocks.splice(20, 2, {...before});
  assert.equal(ctx.rebuildReferenceIndex(blocks, joined, [blocks[20]]), false);
  assert.equal(builds, 0);
  assert.deepEqual(normalizeIndex(ctx.rapier.semantic.references), normalizeIndex(oracleIndex(blocks)));
  builds = 0;
  edit(30, 'Words first\n[ref-two]: https://example.com/two');
  edit(31, '[ref-three]: https://example.com/three');
  edit(32, '*[HTML]: Hypertext');
  assert.equal(builds, 3);
  assert.deepEqual(normalizeIndex(ctx.rapier.semantic.references), normalizeIndex(oracleIndex(blocks)));
});

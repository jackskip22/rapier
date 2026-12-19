// SPDX-License-Identifier: MIT

import assert from 'node:assert/strict';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const { ensureMarkdownParser } = await import(path.join(REPO_ROOT, 'spec/md-parser-runtime.mjs'));
const { markdownSourcePositions } = await import(path.join(REPO_ROOT, 'spec/md-source.mjs'));
const { typographySourceRanges } = await import(path.join(REPO_ROOT, 'spec/md-marks.mjs'));
const { htmlRemoved } = await import(path.join(REPO_ROOT, 'spec/html-blocks.mjs'));
const { parseFlowchart } = await import(path.join(REPO_ROOT, 'spec/flowchart.mjs'));
const { readDocumentSettings, updateDocumentSettings } = await import(path.join(REPO_ROOT, 'spec/document-settings.mjs'));
const { unionBox, anchorStroke } = await import(path.join(REPO_ROOT, 'spec/ink.mjs'));
const { createPandocDialect } = await import(path.join(REPO_ROOT, 'editor/export-dialect.mjs'));
const { createClassicEditorBridge } = await import('./hostile-fuzz/classic-bridge.mjs');
const { ChromiumHarness } = await import('./hostile-fuzz/chromium-harness.mjs');

const md = ensureMarkdownParser();
const bridge = await createClassicEditorBridge(REPO_ROOT);

const WITNESSES = [
  {
    id: 'F1',
    owner: 'spec/md-source.mjs :: markdownSourcePositions',
    summary: 'Partial tab consumption followed by literal space(s) on list/blockquote continuation lines must map inline source offsets without throwing untyped Error',
    async run() {
      const sample = '1. t\n\t `n`';
      const pos = markdownSourcePositions(sample, md);
      const codeTickStart = sample.indexOf('`');
      assert.equal(pos.isText(codeTickStart + 1), true, 'inline code inside tab+space continuation must be marked literal');
      const typoSample = '1. t\n\t <span style="color:#175dc4">blue</span>';
      const ranges = typographySourceRanges(typoSample, md);
      assert.equal(ranges.length, 1);
      assert.equal(typoSample.slice(ranges[0].innerStart, ranges[0].innerEnd), 'blue');
      const tableSample = '| a\\\\| `x` |\n| --- | --- |\n';
      const tablePos = markdownSourcePositions(tableSample, md);
      assert.equal(tablePos.isText(tableSample.indexOf('`') + 1), true, 'inline code after even backslash + pipe must map cleanly');
    },
  },
  {
    id: 'F2',
    owner: 'spec/md-parser-config.mjs :: linkify.match',
    summary: 'Mixed-case schemes (`httP://e`) and custom `xmpp:` links without `.normalize` must linkify cleanly without TypeError',
    async run() {
      const mixed = md.linkify.match('httP://example.com)');
      assert.ok(Array.isArray(mixed) && mixed.length === 1, 'mixed-case http scheme should match');
      assert.equal(mixed[0].url, 'httP://example.com', 'trailing unmatched paren must be stripped by refineLink');
      const xmpp = md.linkify.match('Contact xmpp:alice@example.invalid/chat');
      assert.ok(Array.isArray(xmpp) && xmpp.length === 1, 'xmpp scheme should match without TypeError');
      assert.equal(xmpp[0].url, 'xmpp:alice@example.invalid/chat');
      const rendered = md.render('Visit httP://e and xmpp:alice@example.invalid');
      assert.ok(rendered.includes('href="xmpp:alice@example.invalid"'));
    },
  },
  {
    id: 'F3a',
    owner: 'spec/html-blocks.mjs :: htmlRemoved',
    summary: 'htmlRemoved must track custom hyphen/colon tags, self-closing nested tags, quoted `>`, comments, and unclosed tags without missing trailing `<script>`',
    async run() {
      assert.deepEqual(htmlRemoved('<x->txt</x-><script>alert(1)</script>'), ['x-', 'script']);
      assert.deepEqual(htmlRemoved('<a:b->txt</a:b-><script>alert(1)</script>'), ['a:b-', 'script']);
      assert.deepEqual(htmlRemoved('<custom-tag><custom-tag/></custom-tag><script>alert(1)</script>'), ['custom-tag', 'script']);
      assert.deepEqual(htmlRemoved('<unclosed><script>alert(1)</script>'), ['unclosed', 'script']);
      assert.deepEqual(htmlRemoved('<div title="a>b">ok</div><!-- <fake> --><script>alert(1)</script>'), ['script']);
    },
  },
  {
    id: 'F3b',
    owner: 'spec/html-blocks.mjs :: mountHtmlBlocks sanitize (Chromium 156)',
    summary: 'SVG `<set>` / `<animate>` with whitespace after namespace colon (`attributeName="xlink: href"`, `"svg: onload"`) must be stripped inside real Blink srcdoc preview',
    async run() {
      const chr = new ChromiumHarness(REPO_ROOT);
      try {
        await chr.start();
        const res = await chr.checkHtmlBatch([
          '<svg><set attributeName="xlink: href" to="javascript:window.__xss(1)"/><a xlink:href="#ok"><rect width="10" height="10"/></a></svg>',
          '<svg><animate attributeName="svg: onload" values="window.__xss(2)" begin="0s"/></svg>',
        ]);
        assert.equal(res.ok, true, 'Findings: ' + JSON.stringify(res.findings));
        assert.equal(res.xssCount, 0);
      } finally {
        await chr.close();
      }
    },
  },
  {
    id: 'F4',
    owner: 'editor/compare-block.js :: _rapierCompareHoldsSentinel & _rapierCompareFrontmatterAsCode',
    summary: 'Percent-encoded U+FDD0/U+FDD1 in autolinks must not forge `<span class="compare-mark">` on unchanged text, and 135k backtick runs in frontmatter must not overflow stack',
    async run() {
      const text = '<https://example.com/%EF%B7%90spoof%EF%B7%91>\nwordB';
      bridge.rapierState.compare.currentText = text;
      bridge.rapierState.compare.incomingText = text;
      const wordBPos = text.indexOf('wordB');
      const box = bridge.ctx._rapierCompareBlockBody('after', { kind: 'text', from: 0, to: text.length }, [[wordBPos, text.length]]);
      const markedTexts = box.querySelectorAll('.compare-mark').map(el => el.textContent);
      assert.equal(markedTexts.includes('spoof'), false, 'unchanged percent-encoded autolink text must never be highlighted as a diff mark');
      const hugeTicks = Array.from({ length: 135000 }, () => '`').join(' ');
      const fenced = bridge.ctx._rapierCompareFrontmatterAsCode(hugeTicks);
      assert.ok(fenced.startsWith('```text\n'));
    },
  },
  {
    id: 'F5',
    owner: 'editor/export-dialect.mjs :: createPandocDialect',
    summary: 'Literal NUL-framed tokens (`\\u00000\\u0000`) in authored Markdown must not collide with internal code/link mask placeholders or duplicate code spans',
    async run() {
      const dialect = createPandocDialect(md);
      const input = '==hi== \u00000\u0000 `SAFE_CODE`\n';
      const out = dialect.exportText(input);
      assert.equal(out, '[hi]{.mark} \u00000\u0000 `SAFE_CODE`\n');
    },
  },
  {
    id: 'F6',
    owner: 'spec/flowchart.mjs :: flowchartStatements',
    summary: 'Mermaid `accTitle` / `accDescr` with >= 16 spaces before `:` or `{` must be parsed whole without splitting semicolons into phantom graph nodes',
    async run() {
      const src = 'flowchart TD\n  accTitle                  : Title with ; semicolon\n  A[Box] --> B[Box2]\n';
      const parsed = parseFlowchart(src);
      assert.equal(parsed.ok, true);
      assert.equal(parsed.graph.title, 'Title with ; semicolon');
      assert.deepEqual(parsed.graph.nodes.map(n => n.id), ['A', 'B']);
    },
  },
  {
    id: 'F7',
    owner: 'editor/tables.js :: _tableInfo & table max-column helpers',
    summary: '135,000-row Markdown pipe table must run in linear time (< 2s) without O(N^2) concat stall or spread Math.max RangeError',
    async run() {
      const raw = '| h1 | h2 |\n| --- | --- |\n' + '| a | b |\n'.repeat(135000);
      const t0 = performance.now();
      const info = bridge.toPlain(bridge.ctx._tableInfo(raw));
      const elapsed = performance.now() - t0;
      assert.equal(info.cols, 2);
      assert.equal(info.rows, 135000);
      assert.ok(elapsed < 2000, `_tableInfo took ${elapsed.toFixed(1)}ms (expected < 2000ms)`);
    },
  },
  {
    id: 'F8',
    owner: 'editor/frontmatter.js :: _rapierFrontmatterEntries & spec/document-settings.mjs :: structureIsClosed',
    summary: 'Lone-CR (`\\r`) frontmatter must preserve all metadata entries, and `-\u00a0` in YAML list items must fail closed cleanly instead of hanging infinitely',
    async run() {
      const crHeader = '---\rtitle: Hello\rtemplate: page\r---\r';
      const parsed = bridge.toPlain(bridge.ctx._rapierFrontmatterEntries(crHeader));
      assert.deepEqual(
        parsed.entries.filter(e => e.key).map(e => [e.key, e.inline]),
        [['title', 'Hello'], ['template', 'page']],
      );
      const crDoc = '---\rtitle: Hello\rtemplate: page\r---\rBody\r';
      const updated = updateDocumentSettings(crDoc, { papersize: 'a4' });
      assert.equal(updated, '---\rtitle: Hello\rtemplate: page\rpapersize: a4\r---\rBody\r');
      const updatedEntries = bridge.toPlain(bridge.ctx._rapierFrontmatterEntries(updated.slice(0, updated.indexOf('Body'))));
      assert.deepEqual(
        updatedEntries.entries.filter(e => e.key).map(e => [e.key, e.inline]),
        [['title', 'Hello'], ['template', 'page'], ['papersize', 'a4']],
      );
      const unclosedYaml = '---\nlist:\n  - [1, 2\n---\nBody\n';
      assert.throws(() => updateDocumentSettings(unclosedYaml, { mainfont: 'Georgia' }), RangeError);
    },
  },
  {
    id: 'F9',
    owner: 'editor/share.js :: _rapierPngWithText & _rapierAgentMessage; spec/ink.mjs :: unionBox & anchorStroke',
    summary: 'Malformed 8-byte `IEND\\0\\0\\0\\0` buffer must not corrupt bytes in `_rapierPngWithText`, and 135k items in `_rapierAgentMessage`, `unionBox`, and `anchorStroke` must not throw RangeError',
    async run() {
      const fake = new Uint8Array([0x49, 0x45, 0x4e, 0x44, 0, 0, 0, 0]);
      const inBlob = new Blob([fake], { type: 'image/png' });
      const outBlob = await bridge.ctx._rapierPngWithText(inBlob, 'secret');
      const outBytes = new Uint8Array(await outBlob.arrayBuffer());
      assert.deepEqual([...outBytes], [...fake], 'non-PNG 8-byte buffer must be returned untouched');

      const manyTicks = Array.from({ length: 135000 }, () => '`').join(' ');
      const msg = bridge.ctx._rapierAgentMessage(manyTicks, '');
      assert.ok(msg.includes('```markdown\n'));

      const boxes = Array.from({ length: 135000 }, (_, i) => ({ x: i, y: 0, width: 10, height: 12 }));
      const u = unionBox(boxes);
      assert.deepEqual(u, { x: 0, y: 0, width: 135009, height: 12 });

      const words = Array.from({ length: 135000 }, (_, i) => ({
        start: i * 2,
        end: i * 2 + 1,
        box: { x: 0, y: i * 0.001, width: 10, height: 200 },
      }));
      const anchored = anchorStroke([{ x: -5, y: 0 }, { x: -5, y: 150 }], 'bracket', words, 16);
      assert.equal(anchored.start, 0);
      assert.equal(anchored.end, 134999 * 2 + 1);
    },
  },
];

let passed = 0, failed = 0;
const filter = process.argv[2] || '';
for (const w of WITNESSES) {
  if (filter && w.id !== filter) continue;
  const t0 = performance.now();
  try {
    await w.run();
    const dt = (performance.now() - t0).toFixed(1);
    console.log(`PASS ${w.id} [${dt}ms] ${w.owner}`);
    passed++;
  } catch (err) {
    const dt = (performance.now() - t0).toFixed(1);
    console.log(`FAIL ${w.id} [${dt}ms] ${w.owner}: ${err?.stack?.split('\n')[0] || err}`);
    failed++;
  }
}
console.log(`Summary: ${passed} passed, ${failed} failed (total ${passed + failed})`);
process.exit(failed ? 1 : 0);

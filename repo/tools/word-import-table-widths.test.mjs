import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import {JSDOM} from './node_modules/jsdom/lib/api.js';
import {docxBlocksFromDom, writeDocx, finishDocxMarkdown, wordReview} from '../interchange/docx.mjs';
import * as documentSettings from '../spec/document-settings.mjs';
import * as mdLayout from '../layout/markdown.mjs';
import {importOne, nativeDocxBytes} from './probes/docx-roundtrips-lib.mjs';
import {importMarkdown, markdownDom} from './probes/docx-roundtrip-dom.mjs';
import {buildDocx, SHARED_STYLES, run} from './witnesses/fixtures/make-docx.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoDir = resolve(here, '..');

function makeAsymmetricTableFixture() {
  const cell = (text, w) => '<w:tc><w:tcPr><w:tcW w:w="' + w + '" w:type="dxa"/></w:tcPr><w:p>' + run(text) + '</w:p></w:tc>';
  const body =
    '<w:tbl><w:tblPr><w:tblW w:w="9000" w:type="dxa"/></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="2250"/><w:gridCol w:w="6750"/></w:tblGrid>' +
    '<w:tr><w:trPr><w:tblHeader/></w:trPr>' + cell('Code', 2250) + cell('Description', 6750) + '</w:tr>' +
    '<w:tr>' + cell('A-01', 2250) + cell('Wide detail column', 6750) + '</w:tr>' +
    '</w:tbl>';
  return buildDocx({styles: SHARED_STYLES, body});
}

async function importFixture(bytes) {
  const {result} = await importOne(bytes);
  const source = finishDocxMarkdown(importMarkdown(result.html) + '\n', result, {convertHtml: importMarkdown});
  return {result, source};
}

function mountDocxView(source) {
  const cleanBody = wordReview(source).body;
  const renderedHtml = markdownDom(cleanBody).innerHTML;
  const css = readFileSync(resolve(repoDir, 'editor/styles/rapier-document.css'), 'utf8');
  const dom = new JSDOM(
    '<!doctype html><html data-layout="docx"><head><style>' + css + '</style></head>' +
    '<body><div id="document-main"><div id="editor-blocks"><div class="block-wrapper"><div class="md-render">' +
    renderedHtml + '</div></div></div></div></body></html>',
    {pretendToBeVisual: true, runScripts: 'outside-only'}
  );
  const {window} = dom;
  window.RapierMarkdownSpec = documentSettings;
  window.RapierMarkdownLayout = mdLayout;
  window.rapier = {
    document: {frontmatter: source.startsWith('---\n') ? source.slice(0, source.indexOf('\n---\n') + 5) : '', blocks: [{raw: source}], docKind: 'markdown'},
    view: {mode: 'read'},
    access: {readOnly: false},
    compare: {active: false},
    composition: {block: false, source: false},
  };
  window._rapierWordPage = () => window.document.documentElement.getAttribute('data-layout') === 'docx';
  window._rapierTemplatePage = () => false;
  window._rapierSourceText = () => source;
  window._blockWrapperChildren = root => Array.from(root.querySelectorAll(':scope > .block-wrapper'));
  window._rapierBoundBlock = () => ({raw: ''});
  window._rapierIsPageBreakBlock = () => false;
  window.requestAnimationFrame = fn => { fn(); return 1; };
  const layoutScript = readFileSync(resolve(repoDir, 'editor/document-layout.js'), 'utf8');
  vm.runInContext(layoutScript + '\n_rapierWordView.sync();', dom.getInternalVMContext());
  return {dom, window, root: window.document.getElementById('editor-blocks'), css};
}

test('Word table column widths import, show in DOCX view, round-trip through DOCX export, and leave non-Word tables untouched', async () => {
  const first = await importFixture(makeAsymmetricTableFixture());
  assert.deepEqual(first.result.wordStyle?.tables, [{cols: [2250, 6750]}]);

  const {root, window, css} = mountDocxView(first.source);
  const table = root.querySelector('.md-render table');
  assert.ok(table.hasAttribute('data-docx-table-widths'));
  assert.equal(table.style.getPropertyValue('--docx-table-width'), '600px');
  const colWidths = Array.from(table.querySelectorAll('colgroup[data-docx-cols] > col')).map(col => col.style.width);
  assert.deepEqual(colWidths, ['150px', '450px']);
  assert.match(css, /table\[data-docx-table-widths\]\{table-layout:fixed/);

  const priorParser = globalThis.DOMParser;
  globalThis.DOMParser = window.DOMParser;
  let exported;
  try {
    exported = await writeDocx(docxBlocksFromDom(markdownDom(first.source)), {canonical: first.source});
  } finally {
    globalThis.DOMParser = priorParser;
  }
  const second = await importFixture(exported);
  assert.equal(second.source, first.source);
  const nativeReopen = await importFixture(nativeDocxBytes(exported));
  assert.deepEqual(nativeReopen.result.wordStyle?.tables, [{cols: [2250, 6750]}]);

  const plain = mountDocxView('| A | B |\n| --- | --- |\n| 1 | 2 |\n');
  const plainTable = plain.root.querySelector('.md-render table');
  assert.equal(plainTable.hasAttribute('data-docx-table-widths'), false);
  assert.equal(plainTable.querySelector('colgroup[data-docx-cols]'), null);
});

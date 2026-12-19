import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import {JSDOM} from './node_modules/jsdom/lib/api.js';
import {finishDocxMarkdown, wordReview} from '../interchange/docx.mjs';
import * as documentSettings from '../spec/document-settings.mjs';
import * as mdLayout from '../layout/markdown.mjs';
import {importOne} from './probes/docx-roundtrips-lib.mjs';
import {importMarkdown, markdownDom} from './probes/docx-roundtrip-dom.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoDir = resolve(here, '..');
const cascadePath = resolve(here, 'witnesses/fixtures/interchange/docx-cascade/cascade.docx');
const listsPath = resolve(here, 'witnesses/fixtures/interchange/word-review/word-lists.docx');
const libreListsPath = resolve(here, 'witnesses/fixtures/interchange/word-review/libreoffice-lists.docx');

async function importFixture(bytes) {
  const {result} = await importOne(bytes);
  return finishDocxMarkdown(importMarkdown(result.html) + '\n', result, {convertHtml: importMarkdown});
}

function mountDocxView(source, {docxLayout = true} = {}) {
  const cleanBody = wordReview(source).body;
  const renderedHtml = markdownDom(cleanBody).innerHTML;
  const css = readFileSync(resolve(repoDir, 'editor/styles/rapier-document.css'), 'utf8');
  const dom = new JSDOM(
    '<!doctype html><html' + (docxLayout ? ' data-layout="docx"' : '') + '><head><style>' + css + '</style></head>' +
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

test('cascade.docx shows carried Word lowerLetter (%1) list numbering string (a) in DOCX view', async () => {
  const source = await importFixture(readFileSync(cascadePath));
  const {root, css} = mountDocxView(source);
  const items = Array.from(root.querySelectorAll('.md-render ol > li'));
  assert.equal(items.length, 1);
  assert.equal(items[0].getAttribute('data-docx-marker'), '(a)');
  assert.match(css, /li\[data-docx-marker\]::before\{[^}]*content:attr\(data-docx-marker\)/);
});

test('word-lists.docx and libreoffice-lists.docx show 1., 2., 3. and continued 4. in DOCX view and leave non-Word docs untouched', async () => {
  for (const path of [listsPath, libreListsPath]) {
    const source = await importFixture(readFileSync(path));
    const {root} = mountDocxView(source);
    const markers = Array.from(root.querySelectorAll('.md-render ol > li')).map(li => li.getAttribute('data-docx-marker'));
    assert.deepEqual(markers, ['1.', '2.', '3.', '4.']);
  }
  const plain = mountDocxView('1. First\n2. Second\n');
  const plainMarkers = Array.from(plain.root.querySelectorAll('.md-render ol > li')).map(li => li.getAttribute('data-docx-marker'));
  assert.deepEqual(plainMarkers, [null, null]);
});

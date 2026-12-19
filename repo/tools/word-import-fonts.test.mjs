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
const reviewFixtures = resolve(here, 'witnesses/fixtures/interchange/word-review');

async function importFixture(file) {
  const {result} = await importOne(readFileSync(resolve(reviewFixtures, file)));
  const source = finishDocxMarkdown(importMarkdown(result.html) + '\n', result, {convertHtml: importMarkdown});
  return {result, source, body: wordReview(source).body};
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

test('word-character-styles.docx preserves Cambria serif font and shows Cambria 12pt in DOCX view', async () => {
  const imported = await importFixture('word-character-styles.docx');
  assert.equal(documentSettings.readDocumentSettings(imported.body).mainfont?.stack, 'serif');
  const {root} = mountDocxView(imported.source);
  assert.ok(root.hasAttribute('data-docx-template-fonts'));
  assert.match(root.style.getPropertyValue('--docx-body-font'), /^Cambria,/);
  assert.equal(root.style.getPropertyValue('--docx-body-size'), 'calc(1 * var(--md-unit))');
});

test('word-styles.docx and libreoffice-styles.docx keep Calibri body and show Cambria heading fonts and sizes in DOCX view', async () => {
  for (const file of ['word-styles.docx', 'libreoffice-styles.docx']) {
    const imported = await importFixture(file);
    assert.equal(documentSettings.readDocumentSettings(imported.body).mainfont, null, file);
    assert.ok(!imported.body.includes('<span style="font-family:'), file);
    const {root} = mountDocxView(imported.source);
    assert.ok(root.hasAttribute('data-docx-template-fonts'), file);
    assert.match(root.style.getPropertyValue('--docx-body-font'), /^Calibri,/);
    assert.match(root.style.getPropertyValue('--docx-h1-font'), /^Cambria,/);
    assert.match(root.style.getPropertyValue('--docx-h2-font'), /^Cambria,/);
    assert.match(root.style.getPropertyValue('--docx-h3-font'), /^Cambria,/);
    assert.equal(root.style.getPropertyValue('--docx-h1-size'), 'calc(1.166667 * var(--md-unit))');
    assert.equal(root.style.getPropertyValue('--docx-h2-size'), 'calc(1.083333 * var(--md-unit))');
    assert.equal(root.style.getPropertyValue('--docx-h3-size'), 'calc(0.916667 * var(--md-unit))');
  }
  const plain = mountDocxView('# Heading\n\nBody\n');
  assert.equal(plain.root.hasAttribute('data-docx-template-fonts'), false);
});

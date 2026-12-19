// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
import acorn from '../agent/vendor/acorn.mjs';
import {PARTS} from './parts.mjs';
import {portableNeeds} from '../skills/rapier-html/wrap.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function topDeclaredNames(filePath) {
  const src = fs.readFileSync(filePath, 'utf8');
  const tree = acorn.parse(src, {ecmaVersion: 'latest', sourceType: 'script'});
  const out = [];
  for (const node of tree.body) {
    if (node.type === 'FunctionDeclaration' || node.type === 'ClassDeclaration') {
      if (node.id) out.push(node.id.name);
    } else if (node.type === 'VariableDeclaration') {
      for (const row of node.declarations) {
        if (row.id.type === 'Identifier') out.push(row.id.name);
      }
    }
  }
  return out;
}

test('YAML frontmatter parser, METADATA dialog, and border margin scaler move into editor/document-layout.js in document part', () => {
  const docPart = PARTS.find(row => row.id === 'document');
  assert.ok(docPart, 'document part exists');
  assert.ok(docPart.scripts.includes('editor/document-layout.js'));

  const coreNames = new Set(topDeclaredNames(path.join(ROOT, 'editor/frontmatter.js')));
  const docNames = new Set(topDeclaredNames(path.join(ROOT, 'editor/document-layout.js')));

  for (const moved of [
    '_rapierFrontmatterEntries',
    '_rapierYamlPlain',
    '_rapierYamlRead',
    '_rapierYamlWrite',
    '_rapierFrontmatterOpen',
    '_rapierFrontmatterBorderMargins',
  ]) {
    assert.ok(docNames.has(moved), `${moved} moved into editor/document-layout.js`);
    assert.equal(coreNames.has(moved), false, `${moved} left editor/frontmatter.js`);
  }

  for (const kept of [
    '_rapierFrontmatterRegion',
    '_rapierRenderFrontmatter',
    '_rapierFrontmatterSource',
    '_rapierFrontmatterBodySource',
  ]) {
    assert.ok(coreNames.has(kept), `${kept} stays in editor/frontmatter.js`);
    assert.equal(docNames.has(kept), false, `${kept} is not duplicated in editor/document-layout.js`);
  }

  const needs = portableNeeds('---\ntemplate: page\nauthor: Ada\n---\n\n# Hello\n');
  assert.ok(needs.includes('layout'), 'template: page documents carry layout (rapier-part-document)');
});

test('opening a template page shows METADATA without loading document, and tapping METADATA loads document and edits YAML frontmatter', async () => {
  const clicks = [];
  const openBtn = {addEventListener: (type, fn) => { if (type === 'click') clicks.push(fn); }};
  let regionHidden = true;
  const region = {
    toggleAttribute(name, force) { if (name === 'hidden') regionHidden = !!force; },
    querySelector: sel => sel === '#frontmatter-open' ? openBtn : null,
  };
  const host = {
    lastElementChild: null,
    appendChild(el) { this.lastElementChild = el; },
  };

  let sourceText = '---\ntemplate: page\nauthor: Ada\npapersize: a4\n---\n\n# Page\n';
  let partRequested = 0;
  let resolvePart;
  const partPromise = new Promise(resolve => { resolvePart = resolve; });
  let dialogConfig = null;
  let committed = null;

  const ctx = vm.createContext({
    MutationObserver: class { observe() {} },
    rapier: {
      document: {docKind: 'markdown', frontmatter: '---\ntemplate: page\nauthor: Ada\npapersize: a4\n---\n', blocks: []},
      view: {mode: 'read'},
      compare: {active: false},
      access: {readOnly: false},
    },
    _rapierDocumentPart: null,
    _rapierTemplatePage: () => true,
    _rapierUserMutationBlocked: () => false,
    _rapierSourceText: () => sourceText,
    _rapierPartAvailable: () => false,
    _rapierPageBorderBlock: () => false,
    _rapierPrefixSuffixDiff: (before, next) => ({pos: 0, removed: before, inserted: next}),
    _rapierCaptureEditorViewport: () => null,
    _rapierCommitSourceProjection: async splices => { committed = splices[0].inserted; sourceText = committed; return true; },
    showToast() {},
    _openFieldDialog: cfg => {
      dialogConfig = cfg;
      const inputs = cfg.fields.map(f => ({value: f.value, tagName: f.type === 'select' ? 'SELECT' : 'INPUT', style: {}}));
      return {inputs};
    },
    _rapierPartReady: id => {
      assert.equal(id, 'document');
      partRequested++;
      return partPromise;
    },
    document: {
      documentElement: {dataset: {layout: 'plain'}},
      getElementById: id => id === 'frontmatter-region' ? region : id === 'editor-blocks' ? host : null,
    },
    RapierMarkdownSpec: {
      isTemplatePage: header => /template:\s*page/.test(header),
      PAGE_SIZES: ['letter', 'legal', 'tabloid', 'a3', 'a4', 'a5'],
      readDocumentSettings: () => ({}),
      updateDocumentSettings: text => text,
    },
  });
  ctx.globalThis = ctx;

  vm.runInContext(fs.readFileSync(path.join(ROOT, 'editor/frontmatter.js'), 'utf8'), ctx);
  ctx._rapierRenderFrontmatter();
  assert.equal(regionHidden, false, 'METADATA button shown on template page open');
  assert.equal(partRequested, 0, 'document part stays cold in plain layout');

  assert.equal(clicks.length, 1);
  clicks[0]();
  assert.equal(partRequested, 1, 'tapping METADATA requests document part');

  const docSrc = fs.readFileSync(path.join(ROOT, 'editor/document-layout.js'), 'utf8');
  const fmStart = docSrc.indexOf('function _rapierFrontmatterEntries(');
  assert.ok(fmStart >= 0, '_rapierFrontmatterEntries present in document-layout.js');
  vm.runInContext(docSrc.slice(fmStart, docSrc.lastIndexOf('_rapierDocumentPart =')), ctx);
  ctx._rapierDocumentPart = {metadata: ctx._rapierFrontmatterOpen};
  resolvePart(true);
  await partPromise;
  await new Promise(resolve => setImmediate(resolve));

  assert.ok(dialogConfig, 'Metadata dialog opened on first tap');
  assert.equal(dialogConfig.title, 'Metadata');
  const authorIdx = dialogConfig.fields.findIndex(f => f.label === 'author');
  assert.ok(authorIdx >= 0);

  const reopened = ctx._rapierFrontmatterOpen();
  assert.equal(reopened, true);
  let capturedDialog;
  ctx._openFieldDialog = cfg => {
    const inputs = cfg.fields.map(f => ({value: f.value, tagName: f.type === 'select' ? 'SELECT' : 'INPUT', style: {}}));
    capturedDialog = {cfg, inputs};
    return {inputs};
  };
  ctx._rapierFrontmatterOpen();
  capturedDialog.inputs[authorIdx].value = 'Grace';
  const next = capturedDialog.cfg.prepare();
  await capturedDialog.cfg.onOk(null, next);
  assert.match(committed, /author: Grace/);
});


// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import acorn from '../agent/vendor/acorn.mjs';
import {PARTS} from './parts.mjs';
import {inspect, modules} from './size-ledger.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function topDeclaredNames(filePath) {
  const src = fs.readFileSync(filePath, 'utf8');
  const tree = acorn.parse(src, {ecmaVersion: 'latest', sourceType: 'module'});
  const out = [];
  for (const node of tree.body) {
    const decl = node.type === 'ExportNamedDeclaration' ? node.declaration : node;
    if (!decl) continue;
    if (decl.type === 'FunctionDeclaration' || decl.type === 'ClassDeclaration') {
      if (decl.id) out.push(decl.id.name);
    } else if (decl.type === 'VariableDeclaration') {
      for (const row of decl.declarations) if (row.id.type === 'Identifier') out.push(row.id.name);
    }
  }
  return out;
}

test('share part owns RapierExportFonts and stays carried in saved copies, Share, wrap, and Android', () => {
  const share = PARTS.find(part => part.id === 'share');
  assert.ok(share);
  assert.equal(share.fetched, undefined);
  assert.equal(share.globals.RapierExportFonts, 'editor/export-fonts.mjs');

  const shareSrc = fs.readFileSync(path.join(ROOT, 'editor/share.js'), 'utf8');
  assert.match(shareSrc, /for \(const id of \[[^\]]*'share'[^\]]*\]\)/);
  const wrapSrc = fs.readFileSync(path.join(ROOT, 'skills/rapier-html/wrap.mjs'), 'utf8');
  assert.ok(wrapSrc.includes("'rapier-part-share'"));
  const gradleSrc = fs.readFileSync(path.join(ROOT, 'android/app/build.gradle.kts'), 'utf8');
  assert.ok(gradleSrc.includes('"rapier-share-*.txt"'));
});

test('fontCharacterMap lives in draw/font-format.mjs with zero duplicate declarations across font-subset.mjs', async () => {
  const fmtNames = new Set(topDeclaredNames(path.join(ROOT, 'draw/font-format.mjs')));
  const subNames = topDeclaredNames(path.join(ROOT, 'draw/font-subset.mjs'));
  assert.ok(fmtNames.has('fontCharacterMap'), 'fontCharacterMap declared in draw/font-format.mjs');
  assert.deepEqual(subNames.filter(n => fmtNames.has(n)), [], 'zero duplicate declarations');

  const fmtMod = await import(pathToFileURL(path.join(ROOT, 'draw/font-format.mjs')).href);
  const subMod = await import(pathToFileURL(path.join(ROOT, 'draw/font-subset.mjs')).href);
  assert.equal(subMod.fontCharacterMap, fmtMod.fontCharacterMap);
});

test('built rapier.html drops export-fonts.mjs, font-subset.mjs, and pdf-glyphs.mjs from core while keeping font-format.mjs and font.mjs', () => {
  const page = fs.readFileSync(path.join(ROOT, 'rapier.html'), 'utf8');
  const coreMods = modules(inspect(page));
  for (const moved of ['editor/export-fonts.mjs', 'draw/font-subset.mjs', 'kit/pdf-glyphs.mjs']) {
    assert.equal(coreMods.has(moved), false, `${moved} must leave core rapier.html`);
  }
  for (const kept of ['draw/font-format.mjs', 'draw/font.mjs']) {
    assert.equal(coreMods.has(kept), true, `${kept} must stay in core rapier.html`);
  }
});

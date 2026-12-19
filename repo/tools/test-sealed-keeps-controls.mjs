// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');

test('the saved page hides no control by what its parts carry: no sealed control sync, no carries-based hide rules', () => {
  assert.equal(read('editor/parts.js').includes('_rapierSyncSealedControls'), false, 'editor/parts.js has no _rapierSyncSealedControls');
  const css = read('editor/styles/rapier-source.css');
  const rules = css.split(/\}\s*/).filter(rule => rule.includes('html[data-rapier-sealed]')).join('\n');
  for (const id of ['#fmt-btn-font', '#settings-default-document-font', '#settings-draw-btn', '#settings-jxl-btn', '#settings-notes-section', '#settings-export-btn',
    '#btn-find', '#settings-compare-btn', '#document-comments', '#settings-share-btn', '#btn-read-aloud', '#share-live-document', '#fmt-btn-elements', '#frontmatter-region'])
    assert.equal(rules.includes(id), false, id + ' is not hidden by html[data-rapier-sealed]');
  assert.equal(/data-rapier-carries~="(?:fonts|find|compare|tables|pen|review|sheets|share|speech|imagetools|document|word|jxl|presets|notes)"/.test(rules), false,
    'no sealed rule hides by a carried part');
});

test('the font controls stay on a saved page whether or not the fonts part is carried', () => {
  const frontmatter = read('editor/frontmatter.js');
  assert.equal(/RapierParts[^\n]*sealed/.test(frontmatter), false, 'the frontmatter region is not hidden by a sealed page');
  const parts = read('editor/parts.js');
  assert.equal(/_rapierPartAvailable\('fonts'\) && !RapierParts\.sealed/.test(parts), false, 'the font library row follows the fonts part, not the sealed page');
});

test('a saved page never asks for a document part it was written without, and the part check stays the plain one', () => {
  const parts = read('editor/parts.js');
  assert.match(parts, /_rapierWordPage\(\) && !\(RapierParts\.sealed\?\.\(\) && !document\.getElementById\('rapier-part-document'\)\)/,
    '_rapierSyncDocumentMode skips an uncarried document part on a sealed page');
  assert.match(parts, /function _rapierPartAvailable\(id\) \{ return typeof RapierParts !== 'undefined' && RapierParts\.has\(id\); \}/,
    '_rapierPartAvailable stays the one-liner: a part check that reads the sealed page would hide Draw, JPEG XL and Notes controls');
});

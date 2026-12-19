// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('Group 6 Find and Replace boundary keeps core editing, selection, marks, and Notes OCR independent', () => {
  const findController = read('editor/find-controller.js');
  const pictureFind = read('images/picture-find.js');
  const pictureMarks = read('images/picture-marks.mjs');
  const notesOcr = read('notes/ocr.js');
  const readerPictureFind = read('reader/picture-find.js');
  const readerBuild = read('tools/reader-build.mjs');
  const uiHtml = read('editor/ui.html');

  assert.equal(/\bimport\b/.test(pictureMarks), false);
  assert.ok(pictureFind.includes('RapierPictureMarks.geometry'));
  assert.ok(pictureFind.includes('RapierPictureMarks.reveal'));
  assert.ok(pictureFind.includes('RapierPictureMarks.paint'));
  assert.ok(readerPictureFind.includes('RapierPictureMarks.paint'));
  assert.ok(readerBuild.includes("RapierPictureMarks: 'images/picture-marks.mjs'"));

  assert.ok(notesOcr.includes('_rapierOcrModule()'));
  assert.ok(notesOcr.includes('M.pictureMarks('));
  assert.equal(notesOcr.includes('RapierPictureMarks'), false);
  assert.equal(notesOcr.includes('_rapierPictureFind'), false);

  assert.ok(findController.includes('_rapierPictureFind.merge'));
  assert.ok(findController.includes('_rapierPictureFind.paint'));
  assert.ok(findController.includes('_rapierPictureFind.reveal'));
  assert.ok(findController.includes('_rapierPictureFind.range'));

  assert.ok(uiHtml.includes('id="btn-find"'));
  assert.ok(uiHtml.includes('id="find-bar"'));
  assert.ok(uiHtml.includes('id="replace-bar"'));

  const buildSrc = read('tools/build.mjs');
  const partsSrc = read('tools/parts.mjs');
  assert.ok(buildSrc.includes("'RapierVisibleSource': 'editor/visible-source.mjs'"));
  assert.ok(partsSrc.includes("RapierOcr: 'images/ocr.mjs'"));
});

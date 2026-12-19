// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {PARTS, PART_IDS, partition, inlineParts, partElement} from './parts.mjs';
import {APP_SETS, appSet} from './app-sets.mjs';
import * as agentDiff from '../agent/diff.mjs';
import * as diffHtml from '../packages/rapier-diff/html.mjs';
import {importFonts} from '../draw/font.mjs';
import {zipStored} from '../notes/zip-records.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('PARTS registers compare and archive as carried on-demand parts', () => {
  assert.ok(PART_IDS.includes('compare'));
  assert.ok(PART_IDS.includes('archive'));
  const compare = PARTS.find(part => part.id === 'compare');
  const archive = PARTS.find(part => part.id === 'archive');
  assert.ok(compare);
  assert.ok(archive);
  assert.equal(compare.fetched, undefined);
  assert.equal(archive.fetched, undefined);
  assert.deepEqual(compare.scripts, ['editor/compare-block.js']);
  assert.deepEqual(compare.styles, ['rapier-compare-style']);
  assert.deepEqual(compare.globals, {RapierDiffHtml: 'packages/rapier-diff/html.mjs'});
  assert.deepEqual(archive.scripts, []);
  assert.deepEqual(archive.styles, []);
  assert.deepEqual(archive.globals, {
    RapierImageArchive: 'images/archive.mjs',
    RapierZipRecords: 'notes/zip-records.mjs',
    RapierZipReader: 'notes/zip-reader.mjs',
  });

  const archiveIndex = PART_IDS.indexOf('archive');
  for (const dependent of ['jxl', 'word', 'notes']) {
    const part = PARTS.find(row => row.id === dependent);
    assert.ok(part?.needs?.includes('archive'), dependent + ' declares archive prerequisite');
    assert.ok(archiveIndex < PART_IDS.indexOf(dependent), 'archive precedes ' + dependent + ' in PARTS');
  }

  assert.ok(APP_SETS.watercolor.parts.includes('archive'));
  assert.ok(APP_SETS.converter.parts.includes('archive'));
  assert.ok(appSet('rapier').parts.includes('compare'));
  assert.ok(appSet('rapier').parts.includes('archive'));

  const gradle = fs.readFileSync(path.join(ROOT, 'android/app/build.gradle.kts'), 'utf8');
  assert.ok(gradle.includes('"rapier-compare-*.txt"'));
  assert.ok(gradle.includes('"rapier-archive-*.txt"'));
});

test('agent/diff.mjs keeps typing and passive-mark diff exports in core while html.mjs belongs to compare', () => {
  assert.equal(typeof agentDiff.diff, 'function');
  assert.equal(typeof agentDiff.compare, 'function');
  assert.equal(typeof agentDiff.review, 'function');
  assert.equal(typeof agentDiff.marked, 'function');
  assert.equal(typeof agentDiff.restore, 'function');
  assert.equal(agentDiff.toHTML, undefined);
  assert.equal(typeof diffHtml.toHTML, 'function');
});

test('partition assigns archive modules to archive and lets declared dependent parts share them', () => {
  const deps = new Map([
    ['core/app.mjs', []],
    ['images/archive.mjs', ['images/openraster.mjs', 'notes/zip-reader.mjs']],
    ['images/openraster.mjs', []],
    ['notes/zip-reader.mjs', []],
    ['notes/zip-records.mjs', []],
    ['interchange/docx.mjs', ['images/archive.mjs', 'notes/zip-records.mjs']],
    ['packages/rapier-diff/html.mjs', []],
  ]);
  const order = [...deps.keys()];
  const result = partition({
    roots: ['core/app.mjs'],
    partRoots: [
      ['archive', ['images/archive.mjs', 'notes/zip-records.mjs', 'notes/zip-reader.mjs']],
      ['word', ['interchange/docx.mjs']],
      ['compare', ['packages/rapier-diff/html.mjs']],
    ],
    deps,
    order,
    partNeeds: new Map([['word', ['archive']]]),
  });
  assert.equal(result.owner.get('images/archive.mjs'), 'archive');
  assert.equal(result.owner.get('images/openraster.mjs'), 'archive');
  assert.equal(result.owner.get('notes/zip-reader.mjs'), 'archive');
  assert.equal(result.owner.get('notes/zip-records.mjs'), 'archive');
  assert.equal(result.owner.get('interchange/docx.mjs'), 'word');
  assert.equal(result.owner.get('packages/rapier-diff/html.mjs'), 'compare');

  assert.throws(() => partition({
    roots: ['core/app.mjs'],
    partRoots: [
      ['archive', ['notes/zip-records.mjs']],
      ['word', ['interchange/docx.mjs']],
    ],
    deps: new Map([
      ['core/app.mjs', []],
      ['notes/zip-records.mjs', []],
      ['interchange/docx.mjs', ['notes/zip-records.mjs']],
    ]),
    order: ['core/app.mjs', 'notes/zip-records.mjs', 'interchange/docx.mjs'],
  }), /A module two parts reach must be in core or one part/);
});

test('draw/font.mjs requests the archive part only when importing a ZIP container', async () => {
  const calls = [];
  const prevParts = globalThis.RapierParts;
  const prevReader = globalThis.RapierZipReader;
  try {
    delete globalThis.RapierZipReader;
    globalThis.RapierParts = {
      has: id => id === 'archive',
      async need(id) {
        calls.push(id);
        globalThis.RapierZipReader = await import('../notes/zip-reader.mjs');
      },
    };
    const nonZip = await importFonts([{name: 'bad.ttf', bytes: new Uint8Array(32)}]);
    assert.equal(calls.length, 0, 'non-ZIP font input never requests archive part');
    assert.equal(nonZip.refused.length, 1);

    const emptyFontZip = zipStored([{name: 'readme.txt', bytes: 'hello'}]);
    const zipRes = await importFonts([{name: 'fonts.zip', bytes: emptyFontZip}]);
    assert.deepEqual(calls, ['archive'], 'ZIP font input loads archive part on demand');
    assert.equal(zipRes.refused.length, 1);
    assert.match(zipRes.refused[0].reason, /contains no TTF, OTF/);
  } finally {
    globalThis.RapierParts = prevParts;
    globalThis.RapierZipReader = prevReader;
  }
});

test('inlineParts carries compare and archive in saved copies while built rapier.html keeps inline parts empty', () => {
  const shell = '<!doctype html><html><body><script type="application/rapier-runtime" id="rapier-editor-runtime">core</script>\n</body></html>';
  const fakeParts = PART_IDS.map(id => ({id, body: 'body_' + id, element: partElement(id, 'body_' + id)}));
  const carried = inlineParts(shell, fakeParts);
  assert.ok(carried.includes('id="rapier-part-compare"'));
  assert.ok(carried.includes('id="rapier-part-archive"'));

  const pagePath = path.join(ROOT, 'rapier.html');
  if (fs.existsSync(pagePath)) {
    const page = fs.readFileSync(pagePath, 'utf8');
    assert.deepEqual(page.match(/id="rapier-part-[a-z0-9-]*"/g) || [], []);
    assert.ok(page.includes('id="rapier-boot-rescue"'), 'boot recovery stays inline in rapier.html');
  }
});

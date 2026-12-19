// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {refuseOverBudget, CDN_LIMIT_BYTES, CDN_WARN_BYTES} from './cdn-paths.mjs';

const budget = bytes => ({bytes, folders: {elements: bytes}});
const warnings = run => { const seen = [], warn = console.warn; console.warn = m => seen.push(m); try { run(); } finally { console.warn = warn; } return seen; };

test('the refusal is at jsDelivr\'s limit, a warning past 45 MiB, silence below', () => {
  assert.equal(CDN_LIMIT_BYTES, 50_000_000);
  assert.equal(CDN_WARN_BYTES, 45 * 1024 * 1024);
  assert.deepEqual(warnings(() => refuseOverBudget(budget(CDN_WARN_BYTES))), []);
  const seen = warnings(() => refuseOverBudget(budget(Math.round(45.19 * 1048576))));
  assert.equal(seen.length, 1);
  assert.match(seen[0], /plan another tag/);
  assert.throws(() => refuseOverBudget(budget(CDN_LIMIT_BYTES + 1)), /refused: the CDN tag would hold 50000001 bytes/);
});

import {CDN_TAGS, GALLERY_PATHS, tagOf, cdnBudget} from './cdn-paths.mjs';
import {mkdtemp, mkdir, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

test('two tags: the Gallery folders in cdn-g-v, every other page file in cdn-v, no prefix in both', () => {
  assert.deepEqual(CDN_TAGS.map(tag => [tag.prefix, tag.file]), [['cdn-', 'cdn-paths.txt'], ['cdn-g-', 'cdn-gallery-paths.txt']]);
  assert.deepEqual(GALLERY_PATHS, ['elements/', 'templates/', 'lettersets/', 'letters/']);
  const [main, gallery] = CDN_TAGS;
  for (const prefix of gallery.paths) assert.ok(!main.paths.includes(prefix), prefix + ' is in both tags');
  assert.equal(tagOf('elements/frames.json.gz'), gallery);
  assert.equal(tagOf('letters/serif.json'), gallery);
  assert.equal(tagOf('lettersets/a.json.gz'), gallery);
  assert.equal(tagOf('templates/b.json.gz'), gallery);
  assert.equal(tagOf('parts/rapier-x.txt'), main);
  assert.equal(tagOf('embed/rapier.html'), main);
  assert.equal(tagOf('pdfjs-dist-6.3.289/x.mjs'), main);
  assert.equal(tagOf('README.md'), null);
  assert.equal(gallery.text(), 'elements/\ntemplates/\nlettersets/\nletters/\n');
});

test('each tag\'s budget counts only its own folders', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cdn-budget-'));
  for (const [path, bytes] of [['elements/a', 30], ['letters/b', 5], ['parts/c', 20], ['skills/d', 99]]) {
    await mkdir(join(dir, path, '..'), {recursive: true}); await writeFile(join(dir, path), Buffer.alloc(bytes));
  }
  const [main, gallery] = CDN_TAGS;
  assert.deepEqual(await cdnBudget(dir, main.paths).then(b => [b.bytes, b.folders]), [20, {parts: 20}]);
  assert.deepEqual(await cdnBudget(dir, gallery.paths).then(b => [b.bytes, b.folders]), [35, {elements: 30, letters: 5}]);
});

test('a refusal names its tag', () => {
  assert.throws(() => refuseOverBudget({bytes: CDN_LIMIT_BYTES + 1, folders: {elements: CDN_LIMIT_BYTES + 1}}, 'cdn-g-v1.3.1'), /refused: the CDN tag cdn-g-v1\.3\.1 would hold 50000001 bytes/);
});

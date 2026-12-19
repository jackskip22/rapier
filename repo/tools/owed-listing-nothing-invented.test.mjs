// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const defaultRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const ROOT = resolve(process.env.RAPIER_TEST_SOURCE_ROOT || defaultRoot);

test('listing-and-store-pictures-carry-nothing-invented-no-captions-st: Obsidian picture vault uses plain picture names, one note titled My photos, and zero captions or stories', () => {
  const standinDir = join(ROOT, 'repo/jxl-obsidian/test/standin');
  const pageTs = readFileSync(join(standinDir, 'page.ts'), 'utf8');
  const added = [...pageTs.matchAll(/vault\.add\(['"]([^'"]+)['"]/g)].map(m => m[1]);
  assert.deepEqual(added, [
    'Attachments/photo 1.png',
    'Attachments/photo 2.jpg',
    'Attachments/photo 3.png',
    'Attachments/photo 4.gif',
  ]);

  for (const fn of readdirSync(standinDir)) {
    if (!/\.(ts|mjs)$/.test(fn)) continue;
    const txt = readFileSync(join(standinDir, fn), 'utf8');
    assert.doesNotMatch(
      txt,
      /Field notes|Saw this on the walk|frame by frame|More below|IMG_4021|Pasted image|loading\.gif/i,
      `standin/${fn} carries invented note/caption/file names`,
    );
    for (const m of txt.matchAll(/stage\.innerHTML\s*=\s*[`'"]([^`'"]+)[`'"]/g)) {
      assert.doesNotMatch(m[1], /<p\b/i, `standin/${fn} renders a caption paragraph in note HTML: ${m[1]}`);
    }
  }

  assert.match(readFileSync(join(standinDir, 'run.mjs'), 'utf8'), /<h2>My photos<\/h2>/);
  assert.match(readFileSync(join(standinDir, 'run.mjs'), 'utf8'), /My photos\.md/);
});

test('listing-and-store-pictures-carry-nothing-invented-no-captions-st: app and store picture scripts carry plain filenames and ship no unapproved invented scenes', () => {
  const vsShots = readFileSync(join(ROOT, 'apps/video-shrinker/tests/screenshots.py'), 'utf8');
  assert.doesNotMatch(vsShots, /harbor-walk|field-notes|sunset-walk/i);
  assert.match(vsShots, /"video\.mp4"/);
});

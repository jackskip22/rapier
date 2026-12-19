// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const VS_LINE = 'This Video Shrinker Obsidian plugin lets you automatically shrink the videos in your vault and convert them to AV1, H.265 or VP9, including animated JPEG XL, to make the smallest possible files';

test('both Obsidian plugin READMEs cross-link near top, carry the exact Video Shrinker codecs line, state everything is free, and use zero semicolons', () => {
  const jxl = fs.readFileSync(path.join(ROOT, 'repo/jxl-obsidian/README.md'), 'utf8');
  const vs = fs.readFileSync(path.join(ROOT, 'apps/video-shrinker/obsidian/README.md'), 'utf8');

  assert.equal(jxl.includes(';'), false, 'jxl README has zero semicolons');
  assert.equal(vs.includes(';'), false, 'video-shrinker README has zero semicolons');

  assert.ok(jxl.slice(0, 400).includes('https://obsidian.md/plugins?id=video-shrinker'), 'jxl README links video-shrinker near top');
  assert.ok(vs.slice(0, 650).includes('https://obsidian.md/plugins?id=jpeg-xl'), 'video-shrinker README links jpeg-xl near top');

  assert.ok(vs.includes(VS_LINE), 'video-shrinker README carries exact required codecs sentence');

  const jxlOwnIntro = jxl.split('\n').filter(l => !l.includes('video-shrinker')).slice(0, 6).join('\n');
  assert.match(jxlOwnIntro, /Every feature is free|everything is free|Offline, free, open source/i, 'jxl README states JPEG XL plugin itself has every feature free');
  assert.match(vs, /Every feature .* is free in Obsidian/i, 'video-shrinker README states every feature is free');
});

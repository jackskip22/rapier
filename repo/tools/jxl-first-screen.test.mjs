// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('first-screen.json carries no dead blob: media URLs and first-screen.mjs strips blob: sources on capture', () => {
  const firstScreenJson = fs.readFileSync(new URL('../editor/first-screen.json', import.meta.url), 'utf8');
  assert.equal(/src=\\"blob:|blob:http/i.test(firstScreenJson), false, 'editor/first-screen.json must not embed dead blob: URLs');
  const generator = fs.readFileSync(new URL('./first-screen.mjs', import.meta.url), 'utf8');
  assert.match(generator, /\[src\^="blob:"\]/, 'tools/first-screen.mjs strips blob: src attributes in capturePart');
});

test('rapier-jxl.css fits the 28px disclosure glyph inside .rapier-jxl-view__advanced-title without .72em overflow', () => {
  const css = fs.readFileSync(new URL('../editor/styles/rapier-jxl.css', import.meta.url), 'utf8');
  assert.match(css, /\.rapier-jxl-view__advanced-title\{[^}]*grid-template-columns:minmax\(0,1fr\) auto/);
});

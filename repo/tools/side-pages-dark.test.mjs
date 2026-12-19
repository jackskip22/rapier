// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('licensing.html supports dark color scheme via prefers-color-scheme: dark', () => {
  const html = fs.readFileSync(new URL('../licensing.html', import.meta.url), 'utf8');
  assert.match(html, /color-scheme:\s*light dark/);
  assert.match(html, /@media\s*\(prefers-color-scheme:\s*dark\)/);
});

test('plain-storage.html declares viewport and light dark color-scheme meta without adding inline styles under default-src none CSP', () => {
  const html = fs.readFileSync(new URL('../plain-storage.html', import.meta.url), 'utf8');
  assert.match(html, /<meta name="color-scheme" content="light dark">/);
  assert.match(html, /<meta name="viewport" content="width=device-width,initial-scale=1">/);
  assert.equal(/<style\b|\bstyle=/i.test(html), false, 'plain-storage.html must carry no inline CSS under its strict CSP');
});

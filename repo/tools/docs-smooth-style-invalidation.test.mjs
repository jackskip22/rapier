// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {readdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const REPO = fileURLToPath(new URL('../', import.meta.url));

function stripComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function findUniversalSiblingSelectors(css) {
  const clean = stripComments(css);
  const hits = [];
  for (const m of clean.matchAll(/([^{};]+)\{/g)) {
    const raw = m[1].trim();
    if (!raw || raw.startsWith('@')) continue;
    for (const part of raw.split(',')) {
      const sel = part.trim();
      if (/[~+]\s*(?:\*|:not\s*\()/.test(sel)) hits.push(sel);
    }
  }
  return hits;
}

test('shipped stylesheets contain no universal sibling combinators (~ *, + *, ~ :not(...)) that restyle the document on scroll', () => {
  const styleDir = join(REPO, 'editor/styles');
  const files = [
    'spec/markdown-style.css',
    ...readdirSync(styleDir).filter(f => f.endsWith('.css')).map(f => 'editor/styles/' + f),
  ];
  const offenders = [];
  for (const rel of files) {
    const hits = findUniversalSiblingSelectors(readFileSync(join(REPO, rel), 'utf8'));
    for (const sel of hits) offenders.push(`${rel}: ${sel}`);
  }
  assert.deepEqual(offenders, [], 'universal sibling selectors cause O(N) whole-document style invalidation on DOM mutations');
});

test('format-toolbar-stack ink-strip hiding rule covers every non-ink child class in editor/ui.html and dynamic strips', () => {
  const ui = readFileSync(join(REPO, 'editor/ui.html'), 'utf8');
  const start = ui.indexOf('<div class="format-toolbar-stack"');
  const end = ui.indexOf('<!-- RAPIER_EDITOR_ONLY_END -->', start);
  assert.ok(start >= 0 && end > start);
  const block = ui.slice(start, end);
  const expectedClasses = [
    'format-toolbar__tip',
    'format-toolbar',
    'font-picker',
    'heading-picker',
    'color-picker',
    'highlight-picker',
    'hr-style-picker',
    'math-strip',
  ];
  const editorCss = stripComments(readFileSync(join(REPO, 'editor/styles/rapier-editor.css'), 'utf8'));
  for (const cls of expectedClasses) {
    assert.equal(block.includes(cls) || cls === 'math-strip', true);
    assert.match(editorCss, new RegExp(`\\.format-toolbar-stack[^{]*\\.${cls}`),
      `rapier-editor.css ink-strip sibling rule must explicitly cover .${cls}`);
  }
});

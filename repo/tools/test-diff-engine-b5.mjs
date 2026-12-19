// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {PARTS, PART_IDS} from './parts.mjs';
import {inspect, modules} from './size-ledger.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('PARTS registers diff with RapierDiff and RapierDiffStructure before word, compare, and review', () => {
  const diffPart = PARTS.find(part => part.id === 'diff');
  assert.ok(diffPart);
  assert.equal(diffPart.fetched, undefined);
  assert.deepEqual(diffPart.globals, {
    RapierDiff: 'agent/diff.mjs',
    RapierDiffStructure: 'agent/diff-structure.mjs',
  });
  const diffIdx = PART_IDS.indexOf('diff');
  for (const dep of ['word', 'compare', 'review']) {
    const row = PARTS.find(part => part.id === dep);
    assert.ok(row?.needs?.includes('diff'), `${dep} must declare diff in needs`);
    assert.ok(diffIdx < PART_IDS.indexOf(dep), `diff must precede ${dep} in PARTS`);
  }

  const shareSrc = fs.readFileSync(path.join(ROOT, 'editor/share.js'), 'utf8');
  assert.match(shareSrc, /for \(const id of \[[^\]]*'diff'[^\]]*\]\)/);
  const wrapSrc = fs.readFileSync(path.join(ROOT, 'skills/rapier-html/wrap.mjs'), 'utf8');
  assert.ok(wrapSrc.includes("'rapier-part-diff'"));
  const gradleSrc = fs.readFileSync(path.join(ROOT, 'android/app/build.gradle.kts'), 'utf8');
  assert.ok(gradleSrc.includes('"rapier-diff-*.txt"'));
});

test('built rapier.html drops agent/diff.mjs, agent/diff-structure.mjs, and review/restore/markdown/js diff modules while keeping typing diff', () => {
  const page = fs.readFileSync(path.join(ROOT, 'rapier.html'), 'utf8');
  const coreMods = modules(inspect(page));
  for (const moved of [
    'agent/diff.mjs',
    'agent/diff-structure.mjs',
    'packages/rapier-diff/restore.mjs',
    'packages/rapier-diff/review.mjs',
    'packages/rapier-diff/markdown.mjs',
    'packages/rapier-diff/js.mjs',
  ]) {
    assert.equal(coreMods.has(moved), false, `${moved} must leave core rapier.html`);
  }
  assert.equal(coreMods.has('packages/rapier-diff/diff.mjs'), true, 'minimal typing/ledger diff stays in core');
});

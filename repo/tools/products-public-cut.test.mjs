// SPDX-License-Identifier: AGPL-3.0-only
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {checkProducts, absentGenerated} from './check-products.mjs';

test('a tree without the native folders leaves the generated files unchecked', () => {
  const repo = mkdtempSync(join(tmpdir(), 'rapier-products-cut-'));
  try {
    assert.deepEqual(checkProducts({repo, absent: 'skip'}), []);
    assert.equal(absentGenerated(repo).length, 4);
    assert.ok(checkProducts({repo}).filter(message => / differs from family\/products\.mjs/.test(message)).length >= 4,
      'without absent: skip a missing generated file still refuses');
  } finally { rmSync(repo, {recursive: true, force: true}); }
});

test('the build checks products with absent: skip and names what it skipped', () => {
  const build = readFileSync(new URL('./build.mjs', import.meta.url), 'utf8');
  assert.match(build, /checkProducts\(\{repo: root, absent: 'skip'\}\)/);
  assert.match(build, /absentGenerated\(root\)/);
});

test('absentFromTree checks actual native host files rather than directory roots when open-build subtrees exist', () => {
  const build = readFileSync(new URL('./build.mjs', import.meta.url), 'utf8');
  assert.match(build, /checkToolchain\(\{root, absent: 'skip'\}\)/);
  assert.match(build, /absentFromTree\('windows\/rapier\.cpp', 'windows\/notes-port\.h', 'windows\/sync-native\.h', 'windows\/folder-broker\.h', 'windows\/locked-notes\.h', 'android\/app\/src\/main\/java\/app\/rapier\/RapierBridge\.kt'\)/);
  assert.match(build, /absentFromTree\('android\/app\/src\/main\/java\/app\/rapier\/MainActivity\.kt'\)/);
  assert.match(build, /absentFromTree\('windows\/rapier\.cpp'\)/);
  assert.match(build, /absentFromTree\('ios\/Watercolor\/LocalAssetServer\.swift'\)/);
  assert.match(build, /absentFromTree\('tools\/probes\/scan-assembled-collisions\.mjs'\)/);
});

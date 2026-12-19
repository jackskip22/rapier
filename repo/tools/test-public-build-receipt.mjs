// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {publicBuildReceipt} from './public-build-receipt.mjs';

test('public receipt keeps artifact identity without local reuse certificates', () => {
  const identity = {path: 'rapier.html', bytes: 123, sha256: 'a'.repeat(64), canonical: true, packing: 'zopfli', spans: [{name: 'owned.js', sha256: 'b'.repeat(64)}]};
  const receipt = {release: '1.1.102', profile: 'full', toolchain: {canonical: true}, editor: identity,
    profiles: {full: {...identity, reuse: {configuration: {cwd: '/workspace/private'}, unknown: ['cache /tmp/private-cache']}}, reader: {path: 'rapier-reader.html', sha256: 'c'.repeat(64)}}};
  const before = structuredClone(receipt);
  const projected = publicBuildReceipt(receipt);
  assert.deepEqual(projected, {...before, profiles: {full: identity, reader: before.profiles.reader}});
  assert.deepEqual(receipt, before);
  assert.equal(Object.hasOwn(projected.profiles.full, 'reuse'), false);
  assert.doesNotMatch(JSON.stringify(projected), /\/workspace\/|\/tmp\/|private-cache/);
});

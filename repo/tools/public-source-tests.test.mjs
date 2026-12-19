// SPDX-License-Identifier: AGPL-3.0-only
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {publicSourceSelection} from './public-source.mjs';
import {PUBLIC_TEST_FILES} from './public-tests.mjs';

const repo = fileURLToPath(new URL('..', import.meta.url));

test('product tests stay private unless the build or the public tests need them', async () => {
  const {reasons, imported} = await publicSourceSelection(repo);
  const needed = new Set([...imported.files, ...PUBLIC_TEST_FILES]);
  const stray = [...reasons.keys()].filter(rel => /\.test\.(?:mjs|js)$/.test(rel) && !needed.has(rel));
  assert.deepEqual(stray.filter(rel => reasons.get(rel) === 'product'), []);
  for (const rel of PUBLIC_TEST_FILES) if (existsSync(repo + rel)) assert.ok(reasons.has(rel), rel + ' is selected');
  for (const rel of imported.files) assert.ok(reasons.has(rel), rel + ' is selected');
});

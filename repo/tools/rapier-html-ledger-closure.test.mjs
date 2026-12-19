// SPDX-License-Identifier: AGPL-3.0-only
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {stageWrapperLedger} from '../skills/rapier-html/package-files.mjs';

test('the rapier-html helper stages its whole ledger closure', async () => {
  const out = await mkdtemp(join(tmpdir(), 'rapier-html-ledger-'));
  try {
    stageWrapperLedger(out);
    for (const file of ['transport.mjs', 'transport-core.mjs']) assert.ok(existsSync(join(out, 'ledger', file)), file + ' is not staged');
  } finally { await rm(out, {recursive: true, force: true}); }
});

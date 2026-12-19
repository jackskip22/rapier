// SPDX-License-Identifier: AGPL-3.0-only
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {syncManifest} from '../vscode/build.mjs';

test('the VS Code manifest names the tools exactly as the catalog does', async () => {
  await assert.doesNotReject(syncManifest({write: false}));
});

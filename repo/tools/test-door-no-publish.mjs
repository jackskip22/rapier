// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';
import {handleMcp} from '../mcp/worker.mjs';
import {stubRuntime} from './witnesses/_hosted-lib.mjs';

const at = path => new URL('../' + path, import.meta.url);

test('the Door carries no published-page module, object or Worker-first route', () => {
  for (const path of ['mcp/publish.mjs', 'mcp/publish-android.mjs', 'spec/publish.mjs']) assert.equal(existsSync(at(path)), false, path);
  assert.doesNotMatch(readFileSync(at('mcp/cloudflare.mjs'), 'utf8'), /RapierPublishedPage|publish\.mjs/);
  assert.doesNotMatch(readFileSync(at('mcp/worker.mjs'), 'utf8'), /handlePublishedPages|publish\.mjs/);
  assert.doesNotMatch(readFileSync(at('mcp/wrangler.jsonc'), 'utf8'), /assetlinks/);
});

test('the Door answers /.well-known/assetlinks.json as an unknown path, not through a publish handler', async () => {
  const response = await handleMcp(new Request('https://rapier.example/.well-known/assetlinks.json'), stubRuntime());
  assert.equal(response.status, 404);
  assert.doesNotMatch(await response.text(), /publication_not_found/);
});

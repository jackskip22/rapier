// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {verifyEditorKey, EDITOR_KEY_LIFETIME_MS} from '../mcp/editor-keys.mjs';
import {stubRuntime, appsRpc, toolValue} from './witnesses/_hosted-lib.mjs';

const open = async (env, args) => {
  const body = await appsRpc(env, 'tools/call', {name: 'open', arguments: args});
  assert.equal(body.result?.isError, undefined, JSON.stringify(body.result?.structuredContent || body.error));
  return {value: toolValue(body.result), key: body.result._meta?.rapier?.editorKey};
};

test('open {document} a day after the editor last reported gives a key that verifies now', async t => {
  const env = stubRuntime(), realNow = Date.now;
  t.after(() => { Date.now = realNow; });
  const created = await open(env, {text: '# Quiet\n', filename: 'quiet.md'});
  assert.equal(typeof created.key, 'string');
  const later = realNow() + EDITOR_KEY_LIFETIME_MS + 60 * 60 * 1000;
  Date.now = () => later;
  const reopened = await open(env, {document: created.value.document});
  assert.equal(reopened.value.outcome, 'resumed');
  assert.equal(typeof reopened.key, 'string');
  assert.ok(Number(reopened.key.split('.')[2]) >= later - 1000, 'the reopened key is issued at the reopen');
  assert.notEqual((await verifyEditorKey(env.EDITOR_KEY_SECRET, reopened.key, later)).reason, 'expired');
});

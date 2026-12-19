// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {stubRuntime, appsRpc} from './witnesses/_hosted-lib.mjs';

const unknown = 'rpr_' + 'x'.repeat(43);
const answer = result => JSON.parse(result.content[0].text);

test('by default, ChatGPT\'s view is told to save to the library, and an unknown value is gone with open {file} as the way back', async () => {
  const env = stubRuntime();
  const opened = (await appsRpc(env, 'tools/call', {name: 'open', arguments: {text: '# Plan\n', filename: 'plan.md'}})).result;
  assert.equal(opened._meta.rapier.librarySave, true);
  const hint = answer((await appsRpc(env, 'tools/call', {name: 'read', arguments: {document: unknown}})).result).hint;
  assert.match(hint, /^This document is no longer on Rapier, which keeps no copy, so if this chat names a ChatGPT file for it, call open \{file:\{file_id\}\} and use the document value it returns\./);
  assert.doesNotMatch(hint, /;/);
});

test('with DOOR_CHATGPT_LIBRARY "0", nothing changes', async () => {
  const env = stubRuntime({DOOR_CHATGPT_LIBRARY: '0'});
  const opened = (await appsRpc(env, 'tools/call', {name: 'open', arguments: {text: '# Plan\n', filename: 'plan.md'}})).result;
  assert.equal(opened._meta.rapier.librarySave, undefined);
  const hint = answer((await appsRpc(env, 'tools/call', {name: 'read', arguments: {document: unknown}})).result).hint;
  assert.equal(hint.split(' If Rapier failed')[0], 'This document is no longer on Rapier, which keeps no copy.');
});

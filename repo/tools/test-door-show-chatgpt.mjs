// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {stubRuntime, appsRpc, rpc, toolValue, realBudgetBinding} from './witnesses/_hosted-lib.mjs';

const admit = {limit: async () => ({success: true})};
const door = () => stubRuntime({BUDGET: realBudgetBinding(), ALLOW_UNMETERED_CREATE: 'false', MODEL_CALLS: admit, EDITOR_CALLS: admit});

test('in ChatGPT, show with no view and a code that matched nothing both answer with open {document}', async () => {
  const env = door();
  const made = toolValue((await appsRpc(env, 'tools/call', {name: 'open', arguments: {text: '# Plan\n\nA line.\n', filename: 'plan.md'}})).result);
  const shown = toolValue((await appsRpc(env, 'tools/call', {name: 'show', arguments: {document: made.document, target: 'view', view: 'formatted'}})).result);
  assert.match(shown.hint || shown.message || '', /call open \{document\}/, JSON.stringify(shown).slice(0, 300));
  const paired = toolValue((await appsRpc(env, 'tools/call', {name: 'show', arguments: {document: made.document, target: 'pair', code: 'ABCD'}})).result);
  assert.equal(paired.reason, 'pairing_code_unknown');
  assert.match(paired.message, /^No browser was waiting with that code, and this chat needs none: call open \{document\} to show the document here\./);
  assert.doesNotMatch(JSON.stringify(paired), /ask for the code/);
});

test('another host keeps the pairing answer', async () => {
  const env = door();
  const made = toolValue((await rpc(env, 'tools/call', {name: 'open', arguments: {text: '# Plan\n', filename: 'plan.md'}})).result);
  const paired = toolValue((await rpc(env, 'tools/call', {name: 'show', arguments: {document: made.document, target: 'pair', code: 'ABCD'}})).result);
  assert.equal(paired.reason, 'pairing_code_unknown');
  assert.match(paired.message, /ask for the code the page shows now/);
});

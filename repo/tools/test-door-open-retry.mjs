// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {stubRuntime, appsRpc, toolValue, realBudgetBinding} from './witnesses/_hosted-lib.mjs';

const admit = {limit: async () => ({success: true})};
const reset = () => Object.assign(new Error('Durable Object reset because its code was updated.'), {retryable: true});
function flaky(env, times, make = reset) {
  const real = env.DOCUMENTS.get.bind(env.DOCUMENTS);
  let left = times, sent = 0;
  env.DOCUMENTS.get = id => {
    const stub = real(id);
    return {...stub, fetch: async request => {
      if (new URL(request.url).pathname === '/operation') { sent++; if (left > 0) { left--; throw make(); } }
      return stub.fetch(request);
    }};
  };
  return () => sent;
}

test('a new document opens through one reset', async () => {
  const env = stubRuntime(), sent = flaky(env, 1);
  const opened = toolValue((await appsRpc(env, 'tools/call', {name: 'open', arguments: {text: '# Plan\n', filename: 'plan.md'}})).result);
  assert.equal(opened.outcome, 'created');
  assert.equal(sent(), 2, 'sent once more after the reset');
});

test('a document reopens through two resets, and a third gives up uncertain', async () => {
  const env = stubRuntime();
  const made = toolValue((await appsRpc(env, 'tools/call', {name: 'open', arguments: {text: '# Plan\n', filename: 'plan.md'}})).result);
  flaky(env, 2);
  assert.equal(toolValue((await appsRpc(env, 'tools/call', {name: 'open', arguments: {document: made.document}})).result).outcome, 'resumed');
  flaky(env, 3);
  assert.equal(toolValue((await appsRpc(env, 'tools/call', {name: 'open', arguments: {document: made.document}})).result).outcome, 'uncertain');
});

test('an error that is not retryable is not sent again, and an edit without a retry identity is not either', async () => {
  const env = stubRuntime();
  const made = toolValue((await appsRpc(env, 'tools/call', {name: 'open', arguments: {text: '# Plan\n', filename: 'plan.md'}})).result);
  let sent = flaky(env, 1, () => new Error('something else'));
  assert.equal(toolValue((await appsRpc(env, 'tools/call', {name: 'open', arguments: {document: made.document}})).result).outcome, 'uncertain');
  assert.equal(sent(), 1);
  sent = flaky(env, 1);
  const edited = toolValue((await appsRpc(env, 'tools/call', {name: 'edit', arguments: {document: made.document, revision: 0, changes: [{after: '# Plan\n', insert: 'More.\n'}]}})).result);
  assert.equal(edited.outcome, 'uncertain');
  assert.equal(sent(), 1, 'an edit with no operation_id is not sent twice');
});

test('the creation budget is asked again through a reset', async () => {
  const env = stubRuntime({BUDGET: realBudgetBinding(), ALLOW_UNMETERED_CREATE: 'false', MODEL_CALLS: admit, EDITOR_CALLS: admit}), real = env.BUDGET.get.bind(env.BUDGET);
  await appsRpc(env, 'tools/list', {});
  let left = 1;
  env.BUDGET.get = id => { const stub = real(id); return {...stub, fetch: async request => { if (left > 0) { left--; throw reset(); } return stub.fetch(request); }}; };
  const opened = toolValue((await appsRpc(env, 'tools/call', {name: 'open', arguments: {text: '# Plan\n', filename: 'plan.md'}})).result);
  assert.equal(opened.outcome, 'created');
});

test('without the retry the budget answers uncertain', async () => {
  const env = stubRuntime({BUDGET: realBudgetBinding(), ALLOW_UNMETERED_CREATE: 'false', MODEL_CALLS: admit, EDITOR_CALLS: admit}), real = env.BUDGET.get.bind(env.BUDGET);
  await appsRpc(env, 'tools/list', {});
  env.BUDGET.get = id => { const stub = real(id); return {...stub, fetch: async () => { throw new Error('not retryable'); }}; };
  assert.equal(toolValue((await appsRpc(env, 'tools/call', {name: 'open', arguments: {text: '# Plan\n', filename: 'plan.md'}})).result).outcome, 'uncertain');
});

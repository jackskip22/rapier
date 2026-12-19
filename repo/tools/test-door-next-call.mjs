// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {stubRuntime, rpc, modernAppsRpc, toolValue} from './witnesses/_hosted-lib.mjs';
import {oauthGrant} from './witnesses/_oauth-fixture.mjs';
import {handleMcp} from '../mcp/worker.mjs';
import {createKernel, createState} from '../agent/kernel.mjs';
import {inputGuide, validateInput} from '../agent/catalog.mjs';

const source = '# AQ4 original\n\nKeep these exact words.\n';
const recoveryKinds = new Set(['document_required', 'document_unavailable', 'cursor_invalid', 'editor_not_ready']);
const sendTool = (send, env, name, args, headers = {}) =>
  send(env, 'tools/call', {name, arguments: args}, headers);
const heads = env => [...env.__instances.values()].map(doc => doc.ctx.storage.kv.get('head')).filter(Boolean);
const stored = env => [...env.__instances.entries()].filter(([, doc]) => doc.ctx.storage.kv.get('head'))
  .map(([address, doc]) => [address, doc.ctx.storage.dump()]);
const contents = env => [...env.__instances.values()].flatMap(doc => {
  const head = doc.ctx.storage.kv.get('head');
  return head ? [{documentId: head.documentId, revision: head.revision, filename: head.filename, text: doc.readState(head).text}] : [];
});

function countDispatches(env) {
  const rows = [], get = env.DOCUMENTS.get.bind(env.DOCUMENTS);
  env.DOCUMENTS.get = address => {
    const owner = get(address);
    return {async fetch(request) {
      if (new URL(request.url).pathname === '/operation') {
        const value = await request.clone().json();
        rows.push({operation: value.operation, create: value.create});
      }
      return owner.fetch(request);
    }};
  };
  return rows;
}

function refused(body, {code, recovery, secrets = []} = {}) {
  assert.equal(body.error, undefined, 'a valid tools/call gets a tool refusal, not an RPC error');
  assert.equal(body.result?.isError, true);
  const value = toolValue(body.result);
  assert.equal(value.outcome, 'refused');
  assert.equal(value.code, code);
  assert.equal(value.recovery, recovery);
  assert.ok(recoveryKinds.has(value.recovery));
  assert.equal(typeof value.hint, 'string');
  assert.ok(value.hint.length > 0);
  assert.doesNotMatch(value.hint, /_meta|toolResponseMetadata|fetch[^.]*widget/i);
  assert.doesNotMatch(value.hint, /open a new workspace from an exported copy/i);
  for (const key of ['text', 'document', 'documentId', 'editor_url', 'revision', 'filename', 'created', 'resumed'])
    assert.equal(Object.hasOwn(value, key), false, key + ' is not disclosed on refusal');
  assert.equal(body.result._meta?.rapier?.snapshot, undefined);
  assert.equal(body.result._meta?.rapier?.editorKey, undefined);
  const encoded = JSON.stringify(body.result);
  for (const secret of secrets) assert.equal(encoded.includes(secret), false, 'rejected authority or private source was echoed');
  return value;
}

for (const [label, send] of [['plain MCP', rpc], ['Apps MCP', modernAppsRpc]]) {
  test(label + ': absent, empty and null read selectors never guess a workspace', async t => {
    const shapes = [{}, {document: ''}, {document: null}, {cursor: ''}, {cursor: null}, {guide: null},
      {document: null, cursor: null, guide: null}, {as: 'text'}, {agent: 'aq4'}];
    for (const args of shapes) await t.test(JSON.stringify(args), async () => {
      const env = stubRuntime({FIXTURE_KIND: 'anonymous'}), dispatched = countDispatches(env);
      const value = refused(await sendTool(send, env, 'read', args), {code: 'INVALID_DOCUMENT', recovery: 'document_required'});
      assert.match(value.hint, /read[^.]*did not|did not[^.]*read|not read/i, 'the attempted read did not happen');
      assert.doesNotMatch(value.hint, /disconnected/i, 'missing context is not evidence of disconnection');
      assert.deepEqual(heads(env), []);
      assert.deepEqual(dispatched, []);
    });
  });

  test(label + ': one available document fixes the refusal with exactly one read', async () => {
    const env = stubRuntime({FIXTURE_KIND: 'anonymous'});
    const opened = toolValue((await sendTool(send, env, 'open', {text: source, filename: 'aq4.md'})).result);
    assert.ok(opened.document);
    const before = contents(env), unchanged = stored(env), dispatched = countDispatches(env);
    refused(await sendTool(send, env, 'read', {}), {code: 'INVALID_DOCUMENT', recovery: 'document_required', secrets: [source, opened.document]});
    assert.deepEqual(stored(env), unchanged);
    const read = await sendTool(send, env, 'read', {document: opened.document});
    assert.equal(read.result.isError, undefined);
    const value = toolValue(read.result);
    assert.equal(value.text, source);
    assert.equal(value.revision, opened.revision);
    assert.deepEqual(dispatched, [{operation: 'read', create: false}]);
    assert.deepEqual(contents(env), before);
    assert.equal(heads(env).length, 1);
  });
}

test('a missing edit preserves invalid_arguments, names recovery, and performs no edit', async () => {
  const env = stubRuntime({FIXTURE_KIND: 'anonymous'});
  const opened = toolValue((await sendTool(rpc, env, 'open', {text: source})).result);
  const before = stored(env), dispatched = countDispatches(env);
  for (const selector of [{}, {document: null}]) {
    const value = refused(await sendTool(rpc, env, 'edit', {...selector, revision: opened.revision,
      changes: [{old: 'Keep these exact words.', new: 'This must not land.'}]}),
    {code: 'invalid_arguments', recovery: 'document_required', secrets: [source, opened.document]});
    assert.match(value.hint, /edit[^.]*did not|did not[^.]*edit|not edit/i);
  }
  assert.deepEqual(stored(env), before);
  assert.deepEqual(dispatched, []);
});

test('a malformed document is not echoed and cannot create or select a workspace', async () => {
  const env = stubRuntime({FIXTURE_KIND: 'anonymous'}), dispatched = countDispatches(env);
  for (const document of ['aq4-rejected-secret', 'https://rapier.example/d/aq4-untrusted', 'rapier://guide']) {
    refused(await sendTool(rpc, env, 'read', {document}),
      {code: 'INVALID_DOCUMENT', recovery: 'document_required', secrets: [document]});
  }
  assert.deepEqual(heads(env), []);
  assert.deepEqual(dispatched, []);
  for (const args of [{document: 42}, {cursor: []}, {guide: ''}]) {
    const answer = await sendTool(rpc, env, 'read', args);
    assert.equal(answer.result?.isError, true, 'invalid selector types remain refused');
    assert.equal(toolValue(answer.result).code, 'invalid_arguments');
  }
});

test('a next-page cursor continues alone and cannot cross to another document', async () => {
  const env = stubRuntime({FIXTURE_KIND: 'anonymous'});
  const long = '# AQ4 cursor\n\n' + 'The next page is still this same draft.\n'.repeat(4);
  const first = toolValue((await sendTool(rpc, env, 'open', {text: long})).result);
  const other = toolValue((await sendTool(rpc, env, 'open', {text: '# AQ4 other private draft\n'})).result);
  const start = toolValue((await sendTool(rpc, env, 'read', {document: first.document, limit: 32})).result);
  assert.equal(start.complete, false);
  assert.match(start.next_cursor, /^rpcur_/);
  const before = stored(env), dispatched = countDispatches(env);
  refused(await sendTool(rpc, env, 'read', {document: other.document, cursor: start.next_cursor}),
    {code: 'INVALID_DOCUMENT', recovery: 'cursor_invalid', secrets: [first.document, other.document, long, '# AQ4 other private draft']});
  assert.deepEqual(stored(env), before);
  assert.deepEqual(dispatched, []);
  const continuation = await sendTool(rpc, env, 'read', {cursor: start.next_cursor});
  assert.equal(continuation.result.isError, undefined);
  const rest = toolValue(continuation.result);
  assert.equal(rest.revision, first.revision);
  assert.equal(start.text + rest.text, long);
  assert.deepEqual(dispatched, [{operation: 'read', create: false}]);
  assert.equal(heads(env).length, 2);
});

test('an invalid sealed cursor preserves INVALID_DOCUMENT_INPUT and never dispatches', async () => {
  const env = stubRuntime({FIXTURE_KIND: 'anonymous'}), dispatched = countDispatches(env);
  refused(await sendTool(rpc, env, 'read', {cursor: 'rpcur_aq4_invalid_cursor'}),
    {code: 'INVALID_DOCUMENT_INPUT', recovery: 'cursor_invalid', secrets: ['rpcur_aq4_invalid_cursor']});
  assert.deepEqual(heads(env), []);
  assert.deepEqual(dispatched, []);
});

test('guide alone needs no document and guide plus document remains invalid', async () => {
  const env = stubRuntime({FIXTURE_KIND: 'anonymous'}), dispatched = countDispatches(env);
  const guide = await sendTool(rpc, env, 'read', {guide: 'overview'});
  assert.equal(guide.result.isError, undefined);
  assert.equal(toolValue(guide.result).guide, 'overview');
  assert.ok(toolValue(guide.result).instructions.length > 0);
  assert.doesNotMatch(toolValue(guide.result).instructions, /When that is null the person disconnected agents/);
  assert.deepEqual(heads(env), []);
  assert.deepEqual(dispatched, []);
  const opened = toolValue((await sendTool(rpc, env, 'open', {text: source})).result), before = stored(env);
  dispatched.length = 0;
  const conflict = await sendTool(rpc, env, 'read', {guide: 'overview', document: opened.document});
  assert.equal(conflict.result.isError, true);
  assert.equal(toolValue(conflict.result).code, 'invalid_arguments');
  assert.deepEqual(stored(env), before);
  assert.deepEqual(dispatched, []);
});

test('Notes search obeys its hosted document contract and never falls through to a source read', async () => {
  const env = stubRuntime({FIXTURE_KIND: 'anonymous'});
  refused(await sendTool(rpc, env, 'read', {search: ''}), {code: 'INVALID_DOCUMENT', recovery: 'document_required'});
  const opened = toolValue((await sendTool(rpc, env, 'open', {text: source})).result), before = contents(env);
  const result = await sendTool(rpc, env, 'read', {document: opened.document, search: ''});
  assert.equal(result.result.isError, undefined);
  const value = toolValue(result.result);
  assert.equal(value.reason, 'notes_not_configured');
  assert.deepEqual(value.notes, []);
  assert.equal(value.text, undefined);
  assert.deepEqual(contents(env), before);
  const conflict = await sendTool(rpc, env, 'read', {document: opened.document, search: '', after_revision: 0, wait_ms: 0});
  assert.equal(toolValue(conflict.result).code, 'READ_WAIT_SELECTOR_CONFLICT');
  const read = await sendTool(rpc, env, 'read', {document: opened.document, after_revision: 0, wait_ms: 0});
  assert.equal(read.result.isError, undefined);
  assert.equal(toolValue(read.result).revision, opened.revision);
});

test('the page route reads its bound page without a hosted document or a looser schema', async () => {
  let id = 0;
  const kernel = createKernel({state: createState({documentId: 'aq4-page', filename: 'page.md', text: source}),
    host: {}, clock: () => 1700000000000, mintId: prefix => prefix + ++id});
  const who = {actor: 'agent', principal: 'platform', transport: 'platform'};
  const read = await kernel.invoke('read', {}, who);
  assert.equal(read.outcome, 'ok');
  assert.equal(read.text, source);
  assert.equal(inputGuide('read').properties.document, undefined);
  const hosted = inputGuide('read', {mcp: true});
  assert.throws(() => validateInput(hosted, {}, 'arguments', true));
  assert.throws(() => validateInput(hosted, {guide: 'overview', document: 'rpr_' + 'A'.repeat(43)}, 'arguments', true));
  assert.doesNotThrow(() => validateInput(hosted, {guide: 'overview'}, 'arguments', true));
});

test('a different connected owner gets no document state and no automatic replacement', async () => {
  const env = stubRuntime({FIXTURE_KIND: 'anonymous'});
  const owner = await oauthGrant(env), stranger = await oauthGrant(env);
  const firstHeaders = {Authorization: owner.authorization}, otherHeaders = {Authorization: stranger.authorization};
  const opened = toolValue((await sendTool(rpc, env, 'open', {text: source, filename: 'aq4-private.md'}, firstHeaders)).result);
  const before = stored(env), dispatched = countDispatches(env);
  const foreign = refused(await sendTool(rpc, env, 'read', {document: opened.document}, otherHeaders),
    {code: 'DOCUMENT_UNAVAILABLE', recovery: 'document_unavailable', secrets: [source, opened.document, 'aq4-private.md']});
  refused(await sendTool(rpc, env, 'edit', {document: opened.document, revision: opened.revision,
    changes: [{old: 'Keep these exact words.', new: 'A foreign edit must not land.'}]}, otherHeaders),
  {code: 'DOCUMENT_UNAVAILABLE', recovery: 'document_unavailable', secrets: [source, opened.document]});
  const absent = refused(await sendTool(rpc, env, 'read', {document: 'rpr_' + 'A'.repeat(43)}, otherHeaders),
    {code: 'DOCUMENT_UNAVAILABLE', recovery: 'document_unavailable'});
  assert.deepEqual(foreign, absent, 'the refusal does not distinguish absent from forbidden');
  assert.deepEqual(stored(env), before);
  assert.equal(heads(env).length, 1);
  assert.ok(dispatched.every(row => row.create === false));
  dispatched.length = 0;
  const own = await sendTool(rpc, env, 'read', {document: opened.document}, firstHeaders);
  assert.equal(own.result.isError, undefined);
  assert.equal(toolValue(own.result).text, source);
  assert.deepEqual(dispatched, [{operation: 'read', create: false}]);
});

test('a revoked grant cannot recover through a remembered document or cursor', async () => {
  const env = stubRuntime({FIXTURE_KIND: 'anonymous'}), grant = await oauthGrant(env);
  const headers = {Authorization: grant.authorization};
  const opened = toolValue((await sendTool(rpc, env, 'open', {text: source}, headers)).result);
  const page = toolValue((await sendTool(rpc, env, 'read', {document: opened.document, limit: 8}, headers)).result);
  assert.ok(page.next_cursor);
  const revoke = await handleMcp(new Request(env.OAUTH_ORIGIN + '/oauth/token', {method: 'POST',
    headers: {'Content-Type': 'application/x-www-form-urlencoded'},
    body: new URLSearchParams({client_id: grant.clientId, token: grant.tokens.refresh_token, token_type_hint: 'refresh_token'})}), env);
  assert.equal(revoke.status, 200);
  const before = stored(env), dispatched = countDispatches(env);
  for (const args of [{document: opened.document}, {cursor: page.next_cursor}]) {
    const refused = await sendTool(rpc, env, 'read', args, headers);
    assert.equal(refused.__status, 401, 'grant rejection stays at transport admission');
    const value = JSON.stringify(refused);
    assert.equal(value.includes(source), false);
    assert.equal(value.includes(opened.document), false);
    assert.equal(value.includes(page.next_cursor), false);
  }
  assert.deepEqual(stored(env), before);
  assert.deepEqual(dispatched, []);
});

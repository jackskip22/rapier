// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {handleMcp, PROTOCOL_VERSION, RapierDocument} from '../mcp/worker.mjs';
import {stubRuntime, operationId, realBudgetBinding, toolValue, createStorage, SECRET} from './witnesses/_hosted-lib.mjs';

const ORIGIN = 'https://rapier.example';
async function tool(env, name, args) {
  const response = await handleMcp(new Request(ORIGIN + '/mcp', {method: 'POST', headers: {'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': PROTOCOL_VERSION},
    body: JSON.stringify({jsonrpc: '2.0', id: operationId('away'), method: 'tools/call', params: {name, arguments: args}})}), env);
  return (await response.json()).result;
}
function pageSocket(answer = null) {
  const sent = [];
  return {sent, readyState: 1, send(value) { sent.push(JSON.parse(value)); answer?.(JSON.parse(value)); }, close() {},
    deserializeAttachment: () => ({capabilityHash: 'a'.repeat(64), root: createHash('sha256').update(SECRET).digest('hex'),
      expiresAt: Date.now() + 3600000, helloBy: 0, client: 'peer_' + '0'.repeat(32), sentGen: 0})};
}
function forget(env, sockets) {
  const get = env.DOCUMENTS.get.bind(env.DOCUMENTS);
  for (const [key, doc] of env.__instances) if (doc.ctx.storage.kv.get('head')) env.__instances.delete(key);
  env.DOCUMENTS.get = id => {
    if (!env.__instances.has(id) && !/^(request|task):/.test(id))
      env.__instances.set(id, new RapierDocument({storage: createStorage(), getWebSockets: () => sockets}, env));
    return get(id);
  };
}

test('an agent call to a forgotten workspace whose page hands nothing back hears plainly that the page is away', async () => {
  const env = stubRuntime({DOOR_KEEPS_NOTHING: '1', BUDGET: realBudgetBinding()});
  const opened = toolValue(await tool(env, 'open', {text: '# Kept\n\nOnly on the page.\n', filename: 'kept.md'}));
  const socket = pageSocket();
  forget(env, [socket]);
  const started = Date.now();
  const result = await tool(env, 'read', {document: opened.document});
  const waited = Date.now() - started, value = toolValue(result);
  assert.equal(result.isError, true, 'never an empty document: ' + JSON.stringify(value).slice(0, 300));
  assert.equal(value.code, 'DOCUMENT_UNAVAILABLE');
  assert.match(JSON.stringify(result), /page is away/, 'the agent hears the page is away');
  assert.doesNotMatch(JSON.stringify(result), /ask the person|bring that page/i, 'the agent is told what Rapier offers, never to ask the person');
  assert.doesNotMatch(JSON.stringify(result), /Only on the page/, 'no document text comes from anywhere but the page');
  assert.ok(waited >= 7500 && waited < 12000, 'the wait is bounded: ' + waited + ' ms');
  assert.deepEqual(socket.sent, [{type: 'changed', forgotten: true, wanted: true}], 'the page was asked for its copy');
});

test('with no page attached, an agent call to a forgotten workspace answers at once that the document is gone', async () => {
  const env = stubRuntime({DOOR_KEEPS_NOTHING: '1', BUDGET: realBudgetBinding()});
  const opened = toolValue(await tool(env, 'open', {text: '# Gone\n', filename: 'gone.md'}));
  forget(env, []);
  const started = Date.now(), result = await tool(env, 'read', {document: opened.document});
  assert.equal(result.isError, true);
  assert.doesNotMatch(JSON.stringify(result), /page is away/);
  assert.ok(Date.now() - started < 2000, 'no wait without a page');
});

test('a page joined from the link hands its copy back over its socket, and the agent reads the person\'s words', async () => {
  const env = stubRuntime({DOOR_KEEPS_NOTHING: '1', BUDGET: realBudgetBinding()});
  const opened = toolValue(await tool(env, 'open', {text: '# Joined\n\nThe agent wrote this.\n', filename: 'joined.md'}));
  const [, held] = [...env.__instances].find(([, doc]) => doc.ctx.storage.kv.get('head'));
  const head = held.ctx.storage.kv.get('head'), state = held.readState(head);
  const words = '# Joined\n\nThe agent wrote this. Typed on the joined page.\n';
  let object = null, closed = null;
  const socket = pageSocket(message => {
    if (message.wanted) queueMicrotask(() => object.webSocketMessage(socket, JSON.stringify({type: 'restore', documentId: state.documentId,
      revision: state.revision + 1, filename: 'joined.md', text: words})));
  });
  const attachment = socket.deserializeAttachment();
  const grant = {kind: 'test-grant'}, grantRow = {connection: 'c'.repeat(64), at: Date.now() - 1000};
  socket.deserializeAttachment = () => ({...attachment, capabilityHash: head.capabilityHash, ownerKey: head.ownerKey, prefix: head.prefix, grant, grantRow});
  socket.close = (code, reason) => { closed = {code, reason}; };
  socket.serializeAttachment = () => {};
  forget(env, [socket]);
  const get = env.DOCUMENTS.get;
  env.DOCUMENTS.get = id => { const stub = get(id); object ??= env.__instances.get(id); return stub; };
  const result = await tool(env, 'read', {document: opened.document});
  assert.notEqual(result.isError, true, JSON.stringify(result).slice(0, 300));
  assert.match(JSON.stringify(result), /Typed on the joined page/);
  assert.deepEqual(closed, {code: 1012, reason: 'document_restored'}, 'the page reconnects to the workspace it handed back');
  assert.deepEqual(object.ctx.storage.kv.get('head').liveGrants, {[grantRow.connection]: {grant, at: grantRow.at}}, 'the page\'s own key admits it again');
});

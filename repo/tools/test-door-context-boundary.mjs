// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {handleMcp, PROTOCOL_VERSION, MODERN_PROTOCOL_VERSION} from '../mcp/worker.mjs';
import {stubRuntime, rpc, appsRpc, modernRpc, modernAppsRpc, toolValue} from './witnesses/_hosted-lib.mjs';

const runtime = () => stubRuntime({FIXTURE_KIND: 'anonymous'});
const stored = env => [...env.__instances.entries()].map(([address, doc]) => [address, doc.ctx.storage.dump()]);
const source = '# AQ4 boundary private source\n\nKeep this draft exactly.\n';
const filename = 'aq4-boundary-private.md';

async function raw(env, body, headers = {}) {
  const response = await handleMcp(new Request('https://rapier.example/mcp', {method: 'POST',
    headers: {'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': PROTOCOL_VERSION, ...headers}, body}), env);
  return response.json();
}

function protocolError(body, code) {
  assert.equal(body.error?.code, code);
  assert.equal(body.result, undefined, 'malformed RPC is not a tool result');
}

test('malformed JSON and envelopes retain parse and invalid-request errors', async t => {
  for (const [label, body, code] of [
    ['truncated JSON', '{', -32700],
    ['non-JSON text', 'not JSON', -32700],
    ['null envelope', 'null', -32600],
    ['batch envelope', '[]', -32600],
    ['missing version', JSON.stringify({id: 1, method: 'tools/call'}), -32600],
    ['wrong version', JSON.stringify({jsonrpc: '1.0', id: 1, method: 'tools/call'}), -32600],
    ['nonstring method', JSON.stringify({jsonrpc: '2.0', id: 1, method: null}), -32600],
    ['invalid id', JSON.stringify({jsonrpc: '2.0', id: null, method: 'tools/call'}), -32600],
    ['null params', JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: null}), -32600],
    ['array params', JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: []}), -32600],
    ['extra envelope key', JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', extra: true}), -32600],
  ]) await t.test(label, async () => {
    const env = runtime();
    protocolError(await raw(env, body), code);
    assert.equal(env.__instances.size, 0, 'invalid requests do not enter a workspace');
  });
});

for (const [label, send] of [['plain MCP', rpc], ['Apps MCP', appsRpc]]) {
  test(label + ': malformed arguments, names and metadata stay -32602', async t => {
    const rows = [
      ...[null, [], 7, true, 'document'].map(argumentsValue => [
        'arguments ' + JSON.stringify(argumentsValue), {name: 'read', arguments: argumentsValue}]),
      ['missing name', {arguments: {}}],
      ...[null, 7, true, [], {}].map(name => ['name ' + JSON.stringify(name), {name, arguments: {}}]),
      ['empty name', {name: '', arguments: {}}],
      ['unknown name', {name: 'aq4.unknown', arguments: {}}],
      ['editor-only name', {name: 'document.human_context', arguments: {}}],
      ...[null, [], 7, true, 'metadata'].map(meta => [
        'metadata ' + JSON.stringify(meta), {name: 'read', arguments: {}, _meta: meta}]),
    ];
    for (const [row, params] of rows) await t.test(row, async () => {
      const env = runtime();
      protocolError(await send(env, 'tools/call', params), -32602);
      assert.equal(env.__instances.size, 0, 'a protocol failure does not select or create a workspace');
    });
  });
}

test('invalid declared modern metadata retains -32602 before tool dispatch', async t => {
  const versionKey = 'io.modelcontextprotocol/protocolVersion';
  const capabilitiesKey = 'io.modelcontextprotocol/clientCapabilities';
  const clientKey = 'io.modelcontextprotocol/clientInfo';
  const valid = {[versionKey]: MODERN_PROTOCOL_VERSION, [capabilitiesKey]: {}};
  for (const [label, meta] of [
    ['nonstring version', {...valid, [versionKey]: 7}],
    ['null capabilities', {...valid, [capabilitiesKey]: null}],
    ['array capabilities', {...valid, [capabilitiesKey]: []}],
    ['null client identity', {...valid, [clientKey]: null}],
    ['malformed client identity', {...valid, [clientKey]: {name: 7, version: '1'}}],
  ]) await t.test(label, async () => {
    const env = runtime();
    const body = JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call',
      params: {name: 'read', arguments: {}, _meta: meta}});
    protocolError(await raw(env, body, {'MCP-Protocol-Version': MODERN_PROTOCOL_VERSION,
      'Mcp-Method': 'tools/call', 'Mcp-Name': 'read'}), -32602);
    assert.equal(env.__instances.size, 0);
  });
});

for (const [label, send] of [['plain legacy MCP', rpc], ['Apps legacy MCP', appsRpc],
  ['plain modern MCP', modernRpc], ['Apps modern MCP', modernAppsRpc]]) {
  test(label + ': known tools with no usable document stay tool refusals and disclose nothing', async t => {
    const env = runtime();
    const openedBody = await send(env, 'tools/call', {name: 'open', arguments: {text: source, filename}});
    assert.equal(openedBody.error, undefined);
    assert.equal(openedBody.result?.isError, undefined);
    const opened = toolValue(openedBody.result);
    assert.equal(typeof opened.document, 'string');
    assert.equal(env.__instances.size, 1);
    const before = stored(env);
    for (const [name, argumentsValue] of [
      ['read', {}],
      ['edit', {revision: opened.revision, changes: [{old: 'Keep this draft exactly.', new: 'Must not land.'}]}],
      ['export', {format: 'markdown'}],
    ]) for (const [selector, fields] of [['missing', {}], ['null', {document: null}], ['empty', {document: ''}]]) {
      await t.test(name + ' / ' + selector, async () => {
        const body = await send(env, 'tools/call', {name, arguments: {...argumentsValue, ...fields}});
        assert.equal(body.error, undefined, 'a known valid call shape is a tool refusal');
        assert.equal(body.result?.isError, true);
        const value = toolValue(body.result);
        assert.equal(value.code, name === 'read' || selector === 'empty' ? 'INVALID_DOCUMENT' : 'invalid_arguments');
        assert.equal(value.outcome, 'refused');
        assert.equal(value.recovery, 'document_required');
        for (const field of ['document', 'documentId', 'editor_url', 'revision', 'filename', 'text', 'created', 'resumed'])
          assert.equal(Object.hasOwn(value, field), false, field + ' is not disclosed');
        for (const field of ['open', 'snapshot', 'currentSnapshot', 'editorKey', 'editorDocument', 'editorTransport'])
          assert.equal(body.result._meta?.rapier?.[field], undefined, 'no private ' + field);
        const encoded = JSON.stringify(body.result);
        for (const secret of [opened.document, source, filename]) assert.equal(encoded.includes(secret), false);
        assert.equal(env.__instances.size, 1, 'refusal does not open another workspace');
        assert.deepEqual(stored(env), before, 'refusal does not mutate the existing draft');
      });
    }
  });
}

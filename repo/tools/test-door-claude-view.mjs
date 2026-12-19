// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {handleMcp} from '../mcp/worker.mjs';
import {stubRuntime, authHeaders, toolValue, modernRpc} from './witnesses/_hosted-lib.mjs';

async function post(env, body, headers = {}) {
  const response = await handleMcp(new Request('https://rapier.example/mcp', {method: 'POST', body: JSON.stringify(body),
    headers: {'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...await authHeaders(env), ...headers}}), env);
  return {response, body: response.status === 202 ? null : await response.json()};
}

async function openAs(kind, name) {
  const env = stubRuntime({FIXTURE_KIND: kind});
  const {response} = await post(env, {jsonrpc: '2.0', id: 1, method: 'initialize',
    params: {protocolVersion: '2025-11-25', capabilities: {}, clientInfo: {name, version: '0.1.0'}}});
  const session = response.headers.get('Mcp-Session-Id');
  const headers = {'MCP-Protocol-Version': '2025-11-25', ...(session ? {'Mcp-Session-Id': session} : {})};
  await post(env, {jsonrpc: '2.0', method: 'notifications/initialized'}, headers);
  const listed = await post(env, {jsonrpc: '2.0', id: 2, method: 'tools/list', params: {}}, headers);
  const opened = await post(env, {jsonrpc: '2.0', id: 3, method: 'tools/call', params: {name: 'open', arguments: {text: '# Tap\n\nA line.\n', filename: 'tap.md'}}}, headers);
  return {session, listed: listed.body.result, result: opened.body.result};
}

test('every client gets the view and the document it shows, whatever it names itself or declares, signed in or out', async () => {
  for (const kind of ['oauth', 'anonymous']) {
    for (const name of ['claude-ai', 'claude-code', 'codex', 'a-host-from-next-year']) {
      const {listed, result} = await openAs(kind, name);
      assert.ok(listed.tools.find(tool => tool.name === 'open')._meta?.ui?.resourceUri, kind + ' ' + name + ': the view is listed');
      assert.equal(toolValue(result).outcome, 'created');
      assert.equal(result._meta?.rapier?.snapshot?.text, '# Tap\n\nA line.\n', kind + ' ' + name + ': open carries the document the view shows');
      assert.equal(typeof result._meta.rapier.editorKey, 'string', kind + ' ' + name + ': and the key the view edits with');
    }
  }
});

test('the modern era carries the view\'s document to a client that declares no view', async () => {
  const capabilities = {elicitation: {}, roots: {}};
  for (const name of ['claude-code', 'a-host-from-next-year']) {
    const env = stubRuntime({FIXTURE_KIND: 'oauth'});
    const opened = await modernRpc(env, 'tools/call', {name: 'open', arguments: {text: '# Tap\n', filename: 'tap.md'}}, {capabilities, clientInfo: {name, version: '2.1.0'}});
    assert.equal(toolValue(opened.result).outcome, 'created');
    assert.equal(typeof opened.result._meta?.rapier?.editorKey, 'string', name + ': open carries the view\'s document and key');
  }
});

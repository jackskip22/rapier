// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {handleMcp} from '../mcp/worker.mjs';
import {stubRuntime, authHeaders, APPS_CAPABILITIES, toolValue} from './witnesses/_hosted-lib.mjs';

async function post(env, body, headers = {}) {
  const response = await handleMcp(new Request('https://rapier.example/mcp', {method: 'POST', body: JSON.stringify(body),
    headers: {'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...await authHeaders(env), ...headers}}), env);
  return {response, body: response.status === 202 ? null : await response.json()};
}
const initialize = (env, capabilities = {}) => post(env, {jsonrpc: '2.0', id: 1, method: 'initialize',
  params: {protocolVersion: '2025-06-18', capabilities, clientInfo: {name: 'some-agent', version: '1'}}});

test('a signed-in client that declares no view gets no session, and lists and calls tools without one', async () => {
  const env = stubRuntime({FIXTURE_KIND: 'oauth'});
  const {response} = await initialize(env);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Mcp-Session-Id'), null, 'no session, so no DELETE when the client closes');
  const headers = {'MCP-Protocol-Version': '2025-06-18'};
  assert.equal((await post(env, {jsonrpc: '2.0', method: 'notifications/initialized'}, headers)).response.status, 202);
  const listed = await post(env, {jsonrpc: '2.0', id: 2, method: 'tools/list', params: {}}, headers);
  assert.equal(listed.body.result.tools.length, 8);
  const called = await post(env, {jsonrpc: '2.0', id: 3, method: 'tools/call', params: {name: 'open', arguments: {text: '# One\n', filename: 'one.md'}}}, headers);
  assert.equal(toolValue(called.body.result).outcome, 'created');
});

test('an Apps host keeps its session, signed in or out, and it still carries the view listing', async () => {
  for (const kind of ['oauth', 'anonymous']) {
    const env = stubRuntime({FIXTURE_KIND: kind});
    const {response} = await initialize(env, APPS_CAPABILITIES);
    const session = response.headers.get('Mcp-Session-Id');
    assert.match(session || '', /^rps_[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/, kind + ': a signed Apps session');
    const listed = await post(env, {jsonrpc: '2.0', id: 2, method: 'tools/list', params: {}}, {'MCP-Protocol-Version': '2025-06-18', 'Mcp-Session-Id': session});
    assert.ok(listed.body.result.tools.find(tool => tool.name === 'open')._meta?.ui?.resourceUri, kind + ': the view is listed');
  }
});

test('a signed-out client that declares no view keeps a session, its only namespace for cancelling its own calls', async () => {
  const env = stubRuntime({FIXTURE_KIND: 'anonymous'});
  const {response} = await initialize(env);
  assert.match(response.headers.get('Mcp-Session-Id') || '', /^rps_[A-Za-z0-9_-]{43}$/);
});

test('the log line names the sign-in, and the method of a request without its own family', async () => {
  const {createUseObservation} = await import('../mcp/use-observation.mjs');
  const env = stubRuntime({FIXTURE_KIND: 'oauth'});
  const send = async (init, body) => {
    let line = null, kept = null;
    const observation = createUseObservation('mcp', {sink: (text, row) => { line = JSON.parse(text); kept = row; }});
    const response = await handleMcp(new Request('https://rapier.example/mcp', {method: init.method || 'POST', ...(body ? {body: JSON.stringify(body)} : {}),
      headers: {'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...await authHeaders(env), ...init.headers}}), env, undefined, observation);
    observation.finish(response.status);
    return {line, kept};
  };
  const notified = await send({headers: {'MCP-Protocol-Version': '2025-06-18'}}, {jsonrpc: '2.0', method: 'notifications/initialized'});
  assert.equal(notified.line.rpc_family, 'other');
  assert.equal(notified.line.rpc_method, 'notifications/initialized');
  assert.equal(notified.line.auth, 'signed_in');
  assert.equal(Object.hasOwn(notified.kept, 'auth') || Object.hasOwn(notified.kept, 'rpc_method'), false, 'the counted row is unchanged');
  const listed = await send({headers: {'MCP-Protocol-Version': '2025-06-18'}}, {jsonrpc: '2.0', id: 2, method: 'tools/list', params: {}});
  assert.equal(listed.line.rpc_method, undefined, 'a method with its own family is not repeated');
  const apps = await send({}, {jsonrpc: '2.0', id: 1, method: 'initialize', params: {protocolVersion: '2025-06-18', capabilities: APPS_CAPABILITIES, clientInfo: {name: 'openai-mcp', version: '1'}}});
  assert.equal(apps.line.auth, 'apps');
  const closed = await send({method: 'DELETE'});
  assert.equal(closed.line.auth, 'signed_in');
  const anonymous = stubRuntime({FIXTURE_KIND: 'anonymous'});
  let line = null;
  const observation = createUseObservation('mcp', {sink: text => { line = JSON.parse(text); }});
  observation.finish((await handleMcp(new Request('https://rapier.example/mcp', {method: 'DELETE'}), anonymous, undefined, observation)).status);
  assert.equal(line.auth, 'signed_out');
});

test('the log line names no client product token', async () => {
  const {createUseObservation} = await import('../mcp/use-observation.mjs');
  let line = null;
  const observation = createUseObservation('mcp', {sink: text => { line = JSON.parse(text); }});
  observation.finish(200);
  assert.equal(Object.hasOwn(line, 'ua_product'), false);
  assert.equal(typeof observation.uaProduct, 'undefined');
});

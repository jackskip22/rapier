// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {stubRuntime} from './witnesses/_hosted-lib.mjs';
import {handleMcp, PROTOCOL_VERSION, MODERN_PROTOCOL_VERSION, UI_RESOURCE} from '../mcp/worker.mjs';
import {jsonResponse, preparedJson, preparedJsonResponse} from '../mcp/json-transport.mjs';

const bytes = async response => new Uint8Array(await response.arrayBuffer());
const headers = response => [...response.headers].sort();
async function same(prepared, value) {
  const expected = jsonResponse(value, 200, {'X-Extra': 'kept'});
  assert.deepEqual(headers(prepared), headers(expected));
  assert.deepEqual(await bytes(prepared), await bytes(expected));
}

test('a prepared reply has jsonResponse bytes and headers for every envelope', async () => {
  const contents = preparedJson([{uri: 'ui://x', text: '<p>😀 β "q" \\   \u0000 \ud800 lone</p>'.repeat(3000), _meta: {a: [1, null, 'z']}}]);
  for (const id of [7, 0, 'a"b\u0000😀', null, undefined, {nested: true}]) {
    for (const result of [{contents}, {contents, ttlMs: 0, cacheScope: 'private', skip: undefined, fn: () => 1, resultType: 'complete', _meta: {s: {name: 'rapier', v: '1 😀'}}}]) {
      const envelope = {jsonrpc: '2.0', id, result};
      const prepared = preparedJsonResponse(envelope, ['result', 'contents'], 200, {'X-Extra': 'kept'});
      assert.ok(prepared, 'the prepared value is used');
      await same(prepared, envelope);
    }
  }
  assert.equal(preparedJsonResponse({jsonrpc: '2.0', id: 1, result: {contents: [{uri: 'ui://x'}]}}, ['result', 'contents']), null, 'an unprepared value takes the ordinary reply');
});

test('overlapping replies each own their bytes: one detached or rewritten leaves the others exact', async () => {
  const contents = preparedJson([{uri: 'ui://x', text: 'é😀'.repeat(50000)}]), envelope = {jsonrpc: '2.0', id: 1, result: {contents}};
  const reply = () => preparedJsonResponse(envelope, ['result', 'contents'], 200, {'X-Extra': 'kept'});
  const content = async response => { const reader = response.body.getReader(); await reader.read(); return (await reader.read()).value; };
  const a = reply(), b = reply(), c = reply();
  const held = await content(a);
  structuredClone(held, {transfer: [held.buffer]});
  assert.equal(held.byteLength, 0, "reply A's content is detached");
  await same(b, envelope);
  const d = reply(), e = reply();
  (await content(d)).fill(32);
  await same(c, envelope); await same(e, envelope); await same(reply(), envelope);
});

test('warm editor reads send the prepared contents with the ordinary reply bytes', async () => {
  let reads = 0;
  const env = stubRuntime(), assets = env.ASSETS;
  env.ASSETS = {fetch: request => { reads++; return assets.fetch(request); }};
  const read = async (id, modern) => {
    const meta = modern ? {'io.modelcontextprotocol/protocolVersion': MODERN_PROTOCOL_VERSION, 'io.modelcontextprotocol/clientInfo': {name: 'w', version: '1'}, 'io.modelcontextprotocol/clientCapabilities': {}} : undefined;
    const response = await handleMcp(new Request('https://rapier.example/mcp', {method: 'POST', headers: {'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
      ...(modern ? {'MCP-Protocol-Version': MODERN_PROTOCOL_VERSION, 'Mcp-Method': 'resources/read', 'Mcp-Name': UI_RESOURCE} : {'MCP-Protocol-Version': PROTOCOL_VERSION})},
      body: JSON.stringify({jsonrpc: '2.0', id, method: 'resources/read', params: {uri: UI_RESOURCE, ...(meta ? {_meta: meta} : {})}})}), env);
    assert.equal(response.status, 200);
    const body = await bytes(response.clone()), value = JSON.parse(new TextDecoder().decode(body));
    assert.equal(value.result?.contents?.[0]?.uri, UI_RESOURCE, JSON.stringify(value).slice(0, 300));
    assert.deepEqual(headers(response), headers(jsonResponse(value)));
    assert.deepEqual(body, await bytes(jsonResponse(value)));
    return body;
  };
  const first = await read(1, false);
  for (const id of [1, 'two "😀"', 3]) assert.ok((await read(id, false)).length > 0);
  assert.deepEqual(await read(1, false), first, 'a warm read repeats the first read exactly');
  await read(9, true); await read(10, true);
  assert.equal(reads, 1, 'the page is read and prepared once');
});

test('the prepared contents are kept apart for each widget domain', async () => {
  const env = stubRuntime();
  const domain = async () => {
    const response = await handleMcp(new Request('https://rapier.example/mcp', {method: 'POST', headers: {'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': PROTOCOL_VERSION},
      body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'resources/read', params: {uri: UI_RESOURCE}})}), env);
    return (await response.json()).result.contents[0]._meta['openai/widgetDomain'];
  };
  env.UI_ORIGIN = 'https://a.example'; assert.equal(await domain(), 'https://a.example');
  env.UI_ORIGIN = 'https://b.example'; assert.equal(await domain(), 'https://b.example');
  env.UI_ORIGIN = 'https://a.example'; assert.equal(await domain(), 'https://a.example');
});

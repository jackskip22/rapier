// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {handleMcp} from '../mcp/worker.mjs';
import {createKernel, createState} from '../agent/kernel.mjs';

const ORIGIN = 'https://mcp.rapier.website';
const caller = {actor: 'agent', principal: 'platform', transport: 'platform'};
function kernel(text) {
  let id = 0;
  return createKernel({state: createState({documentId: 'w', filename: 'a.md', text}), host: {}, clock: () => 1700000000000, mintId: p => p + ++id});
}

test('/door/mcp has its own protected-resource document, and it takes no bearer', async () => {
  for (const method of ['GET', 'HEAD']) {
    const response = await handleMcp(new Request(ORIGIN + '/.well-known/oauth-protected-resource/door/mcp', {method}), {}, {});
    assert.equal(response.status, 200);
    if (method === 'HEAD') { assert.equal(await response.text(), ''); continue; }
    assert.deepEqual(await response.json(), {resource: ORIGIN + '/door/mcp', bearer_methods_supported: [], resource_name: 'Rapier'});
  }
  assert.equal((await handleMcp(new Request(ORIGIN + '/.well-known/oauth-protected-resource/door/mcp', {method: 'POST'}), {}, {})).status, 405);
});

test('read past the end returns the text up to the end and where the end is', async () => {
  const k = kernel('one\ntwo\nthree\n');
  const read = lines => k.invoke('read', {lines}, caller);
  for (const [lines, text] of [[[2, 99], 'two\nthree\n'], [[9, 10], ''], [[4, 4], ''], [[3, 3], 'three\n']]) {
    const value = await read(lines);
    assert.equal(value.outcome, 'ok', JSON.stringify(lines)); assert.equal(value.text, text); assert.equal(value.last_line, 4);
  }
  assert.equal((await read([3, 2])).reason, 'lines_invalid');
  const offsets = await k.invoke('document.read', {target: {kind: 'source', start: 4, end: 999}}, caller);
  assert.equal(offsets.outcome, 'ok'); assert.equal(offsets.text, 'two\nthree\n'); assert.equal(offsets.length, 14);
  assert.equal(k.snapshot().text, 'one\ntwo\nthree\n');
});

test('/mcp is the current Door for every client; /door/mcp is it without a connection', async () => {
  const {createDoorIngress} = await import('../mcp/door-ingress.mjs');
  const seen = [];
  const ingress = createDoorIngress({origin: ORIGIN, currentFetch: async request => { seen.push(new URL(request.url).pathname); return new Response('current'); }});
  const status = async (path, headers = {}) => (await ingress(new Request(ORIGIN + path, {headers}))).status;
  for (const ua of ['codex-mcp-client/0.50.0', 'claude-code/2.1.0', 'Claude-User', 'Cursor/1.7', 'openai-mcp/1.0.0'])
    assert.equal(await status('/mcp', {'User-Agent': ua}), 200);
  assert.equal(await status('/mcp', {Authorization: 'Bearer token'}), 200);
  assert.equal(await status('/door/mcp'), 200);
  assert.equal(await status('/door/mcp', {Authorization: 'Bearer token'}), 400);
  assert.equal(await status('/door/mcp?x=1'), 400);
  assert.equal((await ingress(new Request('https://elsewhere.example/door/mcp'))).status, 421);
  assert.deepEqual(seen, [...Array(6).fill('/mcp'), '/mcp']);
});

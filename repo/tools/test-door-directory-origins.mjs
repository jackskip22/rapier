import test from 'node:test';
import assert from 'node:assert/strict';
import {meteredDoor} from './witnesses/_door-meter.mjs';

const initialize = (door, origin, path = '/mcp') => door.fetch(new Request('https://rapier.example' + path, {method: 'POST',
  headers: {'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-11-25', Origin: origin},
  body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'initialize', params: {protocolVersion: '2025-11-25', capabilities: {}, clientInfo: {name: 'directory', version: '1'}}})}));

for (const origin of ['https://smithery.ai', 'https://glama.ai']) test(origin + ' is answered on /mcp, with its own Origin reflected and no credentials', async () => {
  const response = await initialize(meteredDoor(), origin);
  assert.equal(response.status, 200, await response.clone().text());
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), origin);
  assert.equal(response.headers.get('Access-Control-Allow-Credentials'), null);
});

test('an unnamed origin still gets 403 on /mcp, and a named one gets 403 on /muse', async () => {
  for (const origin of ['https://evil.example', 'https://smithery.ai.evil.example', 'http://smithery.ai', 'https://www.glama.ai']) {
    const response = await initialize(meteredDoor(), origin);
    assert.equal(response.status, 403, origin);
  }
  const muse = await initialize(meteredDoor(), 'https://smithery.ai', '/muse');
  assert.equal(muse.status, 403, 'the OAuth door stays closed to directory pages');
});

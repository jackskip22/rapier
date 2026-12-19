import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {handleMcp, PROTOCOL_VERSION} from '../mcp/worker.mjs';
import {stubRuntime, operationId, realBudgetBinding} from './witnesses/_hosted-lib.mjs';

test('a page id of a document opened by its object, wu_, is a page id everywhere a ws_ one is', async () => {
  const env = stubRuntime({BUDGET: realBudgetBinding()});
  for (const id of ['ws_', 'wu_'].map(prefix => prefix + 'a'.repeat(43))) {
    const response = await handleMcp(new Request('https://rapier.example/mcp', {method: 'POST', headers: {'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': PROTOCOL_VERSION},
      body: JSON.stringify({jsonrpc: '2.0', id: operationId('id'), method: 'tools/call', params: {name: 'read', arguments: {document: id}}})}), env);
    assert.match(JSON.stringify(await response.json()), /a browser link or page id is not a document id/, id);
  }
  const apps = readFileSync(new URL('../agent/apps.js', import.meta.url), 'utf8');
  const paired = /const pairedId = [^;]+;/.exec(apps)[0];
  assert.match(paired, /\^w\[su\]_/, 'the paired page recognizes both prefixes');
});

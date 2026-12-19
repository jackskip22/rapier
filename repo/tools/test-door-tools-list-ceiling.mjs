// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import worker, {PROTOCOL_VERSION} from '../mcp/worker.mjs';
import {mcpDescriptors, publishedSchema, UI_RESOURCE} from '../agent/catalog.mjs';
import {stubRuntime} from './witnesses/_hosted-lib.mjs';

export const TOOLS_LIST_CEILING_BYTES = 14485;

export function assertToolsListWithinCeiling(bytes, label = 'hosted tools/list') {
  assert.ok(
    bytes <= TOOLS_LIST_CEILING_BYTES,
    `${label} grew to ${bytes} B, over the ${TOOLS_LIST_CEILING_BYTES} B ceiling`,
  );
}

test('hosted Door POST /mcp tools/list wire response and result stay within 14,485 B', async () => {
  const res = await worker.fetch(new Request('https://mcp.rapier.website/mcp', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': PROTOCOL_VERSION,
    },
    body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/list', params: {}}),
  }), stubRuntime());
  assert.equal(res.status, 200);
  const wireText = await res.text();
  const wireBytes = Buffer.byteLength(wireText, 'utf8');
  const parsed = JSON.parse(wireText);
  const resultBytes = Buffer.byteLength(JSON.stringify(parsed.result), 'utf8');
  const published = mcpDescriptors({uiResource: UI_RESOURCE}).map(t => ({...t, inputSchema: publishedSchema(t.inputSchema)}));
  const catalogBytes = Buffer.byteLength(JSON.stringify({tools: published}), 'utf8');

  assert.equal(resultBytes, catalogBytes, 'hosted /mcp tools/list result matches published catalog projection');
  assertToolsListWithinCeiling(resultBytes, 'hosted tools/list result');
  assertToolsListWithinCeiling(wireBytes, 'hosted POST /mcp tools/list wire response');
  assert.throws(() => assertToolsListWithinCeiling(TOOLS_LIST_CEILING_BYTES + 1, 'overflow'), /over the 14485 B ceiling/);
});

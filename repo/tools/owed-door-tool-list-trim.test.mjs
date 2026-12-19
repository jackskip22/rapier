// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../mcp/worker.mjs';
import {UI_RESOURCE, mcpDescriptors} from '../agent/catalog.mjs';

const TRIMMED_TOOLS_LIST_CEILING = 14485;

function makeBudgetEnv() {
	return {
		MODEL_CALLS: {limit: async () => ({success: true})},
		EDITOR_CALLS: {limit: async () => ({success: true})},
	};
}

async function rpcCall(method, params = {}, env = makeBudgetEnv()) {
	const req = new Request('https://mcp.rapier.website/mcp', {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json',
			'Accept': 'application/json, text/event-stream',
		},
		body: JSON.stringify({jsonrpc: '2.0', id: 1, method, params}),
	});
	const res = await worker.fetch(req, env);
	const raw = await res.text();
	return {status: res.status, raw, bytes: Buffer.byteLength(raw, 'utf8'), body: JSON.parse(raw)};
}

function assertTrimmedToolListAndEmptyRead({listBytes, tools, readText}) {
	assert.ok(
		listBytes <= TRIMMED_TOOLS_LIST_CEILING,
		`hosted tools/list (${listBytes} B) exceeded the 2 Dec trim ceiling (${TRIMMED_TOOLS_LIST_CEILING} B)`,
	);
	assert.deepEqual(
		tools.map(t => t.name),
		['open', 'read', 'edit', 'undo', 'show', 'export', 'convert', 'feedback'],
	);
	const convertTo = tools.find(t => t.name === 'convert')?.inputSchema?.properties?.to?.enum || [];
	assert.ok(convertTo.includes('svg'), 'convert tool retains SVG tracing target');
	for (const tool of tools) {
		assert.doesNotMatch(
			tool.description || '',
			/\b(?:best free|online converter|SEO|directory|people search for)\b/i,
			`tool ${tool.name} description carries discovery bloat`,
		);
	}
	assert.match(readText, /did not happen|document/i, 'read {} names that no document was sent');
	assert.match(readText, /open|document|note/i, 'read {} says what to send');
}

test('hosted Door tools/list stays trimmed (<= 14,485 B) and read with no document says what to send', async () => {
	const list = await rpcCall('tools/list', {});
	assert.equal(list.status, 200);
	const tools = list.body?.result?.tools || [];

	const readEmpty = await rpcCall('tools/call', {name: 'read', arguments: {}});
	assert.equal(readEmpty.status, 200);
	assert.equal(readEmpty.body?.result?.isError, true);
	const readText = readEmpty.body?.result?.content?.[0]?.text || '';

	assertTrimmedToolListAndEmptyRead({listBytes: list.bytes, tools, readText});

	const descriptors = mcpDescriptors({uiResource: UI_RESOURCE});
	assert.equal(descriptors.length, 8);
});

test('negative control: bloating tools/list past 14,485 B or dropping empty-read guidance fails', () => {
	const descriptors = mcpDescriptors({uiResource: UI_RESOURCE});
	assert.throws(
		() => assertTrimmedToolListAndEmptyRead({
			listBytes: TRIMMED_TOOLS_LIST_CEILING + 1,
			tools: descriptors,
			readText: 'The read did not happen. Pass document from open.',
		}),
		/exceeded the 2 Dec trim ceiling/,
	);
	assert.throws(
		() => assertTrimmedToolListAndEmptyRead({
			listBytes: 14411,
			tools: descriptors,
			readText: 'Error.',
		}),
		/read \{\} names that no document was sent/,
	);
});

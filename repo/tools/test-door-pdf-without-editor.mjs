// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {handleMcp, PROTOCOL_VERSION} from '../mcp/worker.mjs';
import {configureHostedExportRenderer} from '../mcp/render-export.mjs';
import {readPdf as importPdf} from '../interchange/pdf.mjs';
import {stubRuntime, realBudgetBinding, authHeaders, APPS_CAPABILITIES} from './witnesses/_hosted-lib.mjs';

configureHostedExportRenderer();

function client(env, capabilities, name) {
  let session = null, serial = 0;
  const send = async (method, params, notify = false) => {
    const response = await handleMcp(new Request('https://rapier.example/mcp', {method: 'POST', headers: {'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': PROTOCOL_VERSION, ...await authHeaders(env), ...(session ? {'Mcp-Session-Id': session} : {})},
      body: JSON.stringify(notify ? {jsonrpc: '2.0', method, params} : {jsonrpc: '2.0', id: ++serial, method, params})}), env);
    session = response.headers.get('Mcp-Session-Id') || session;
    return response.status === 202 ? null : response.json();
  };
  return {send, async start() { if (capabilities) { await send('initialize', {protocolVersion: PROTOCOL_VERSION, capabilities, clientInfo: {name, version: '1'}}); await send('notifications/initialized', {}, true); } }};
}
const value = result => result.structuredContent || JSON.parse(result.content.find(part => part.type === 'text').text.split('\n')[0]);

for (const [host, capabilities, name] of [['ChatGPT', APPS_CAPABILITIES, 'openai-mcp'], ['Claude', {}, 'claude-ai'], ['a client with no view', null, null]])
  for (const keepsNothing of [true, false]) test('with no editor, export pdf returns the Door\'s own PDF in ' + host + (keepsNothing ? ' (the Door keeps nothing)' : ''), async () => {
    const env = stubRuntime({...(keepsNothing ? {DOOR_KEEPS_NOTHING: '1'} : {}), BUDGET: realBudgetBinding()});
    const agent = client(env, capabilities, name); await agent.start();
    const document = value((await agent.send('tools/call', {name: 'open', arguments: {text: '# Plan\n\nA line for the PDF.\n', filename: 'plan.md'}})).result).document;
    const result = (await agent.send('tools/call', {name: 'export', arguments: {document, format: 'pdf', to: 'file'}})).result;
    assert.equal(value(result).outcome, 'ok', JSON.stringify(value(result)).slice(0, 300));
    const link = result.content.find(part => part.type === 'resource_link');
    assert.match(link?.name || '', /\.pdf$/, 'a PDF file comes back');
    const read = (await agent.send('resources/read', {uri: link.uri})).result.contents[0];
    const bytes = Buffer.from(read.blob, 'base64');
    assert.equal(bytes.subarray(0, 5).toString(), '%PDF-');
    assert.equal(read.mimeType, 'application/pdf');
    const back = await importPdf(new Blob([bytes], {type: 'application/pdf'}));
    assert.equal(back.canonical, '# Plan\n\nA line for the PDF.\n');
    assert.equal(back.stats.exactSource, true);
  });

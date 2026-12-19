// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {handleMcp, MODERN_PROTOCOL_VERSION, PROTOCOL_VERSIONS} from '../mcp/worker.mjs';
import {createUseObservation} from '../mcp/use-observation.mjs';
import {stubRuntime, modernRpc, modernAppsRpc, rpc, toolValue} from './witnesses/_hosted-lib.mjs';

const META_VERSION = 'io.modelcontextprotocol/protocolVersion';
async function declared(env, version, method, params = {}, {header = version, id = 1} = {}) {
  const headers = {'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'Mcp-Method': method,
    ...(header ? {'MCP-Protocol-Version': header} : {})};
  const body = {jsonrpc: '2.0', ...(id === null ? {} : {id}), method,
    params: {...params, _meta: {[META_VERSION]: version, 'io.modelcontextprotocol/clientCapabilities': {}}}};
  const response = await handleMcp(new Request('https://rapier.example/mcp', {method: 'POST', headers, body: JSON.stringify(body)}), env);
  const text = await response.text();
  return {status: response.status, body: text ? JSON.parse(text) : null};
}

test('a request that declares a legacy revision the Door serves is served under it, not refused -32022', async () => {
  const env = stubRuntime();
  const init = await declared(env, '2025-06-18', 'initialize', {protocolVersion: '2025-06-18', capabilities: {}, clientInfo: {name: 'checker', version: '1'}});
  assert.equal(init.status, 200);
  assert.equal(init.body.result?.protocolVersion, '2025-06-18');
  const note = await declared(env, '2025-06-18', 'notifications/initialized', {}, {id: null});
  assert.equal(note.status, 202);
  const list = await declared(env, '2025-06-18', 'tools/list');
  assert.equal(list.status, 200);
  assert.ok(list.body.result?.tools?.some(tool => tool.name === 'read'));
  assert.equal((await declared(env, '2025-11-25', 'tools/list', {}, {header: null})).body.result?.tools?.length > 0, true);
});

test('the modern-only methods, unknown versions and mismatched headers keep their modern answers', async () => {
  const env = stubRuntime();
  const discover = await declared(env, '2025-06-18', 'server/discover');
  assert.equal(discover.status, 400);
  assert.equal(discover.body.error.code, -32022);
  assert.deepEqual(discover.body.error.data.supported, PROTOCOL_VERSIONS);
  const unknown = await declared(env, '1900-01-01', 'tools/list');
  assert.equal(unknown.body.error.code, -32022);
  const mismatch = await declared(env, '2025-06-18', 'tools/list', {}, {header: MODERN_PROTOCOL_VERSION});
  assert.equal(mismatch.body.error.code, -32020);
});

test('initialize selects legacy semantics at any version: it negotiates, never -32601', async () => {
  const env = stubRuntime();
  const full = await modernRpc(env, 'initialize', {protocolVersion: MODERN_PROTOCOL_VERSION, capabilities: {}, clientInfo: {name: 'x', version: '1'}});
  assert.equal(full.error, undefined);
  assert.equal(full.result.protocolVersion, '2025-11-25');
  const bare = await modernRpc(env, 'initialize', {});
  assert.equal(bare.error, undefined);
  assert.equal(bare.result.protocolVersion, '2025-11-25');
  assert.equal((await declared(env, '2025-06-18', 'initialize', {clientInfo: {name: 'checker', version: '1'}})).body.result?.protocolVersion, '2025-06-18');
  assert.equal((await modernRpc(env, 'tools/nothing')).error?.code, -32601);
});

test('GET and DELETE still answer 405, and are not counted as protocol errors', async () => {
  for (const [method, counted] of [['GET', 'unknown'], ['DELETE', 'unknown'], ['PUT', 'protocol_error']]) {
    let row;
    const observation = createUseObservation('mcp', {sink: (line, value) => { row = value; }, now: () => 0});
    const response = await handleMcp(new Request('https://rapier.example/mcp', {method, headers: {Accept: 'text/event-stream'}}), stubRuntime(), {}, observation);
    observation.finish(response.status);
    assert.equal(response.status, 405, method);
    assert.equal(response.headers.get('Allow'), 'POST');
    assert.equal(row.outcome, counted, method);
  }
});

const RECOVERY = /document.*successful open in this chat/;
test('a call with no document says where the value already is, and offers no copy or link', async () => {
  const env = stubRuntime();
  await modernAppsRpc(env, 'tools/call', {name: 'open', arguments: {text: '# T\n\nHello.\n', filename: 'a.md'}});
  for (const [name, args] of [['read', {}], ['read', {as: 'image', block: 'd1'}], ['read', {limit: 50}], ['edit', {changes: [{old: 'Hello.', new: 'Hi.'}]}],
    ['show', {target: 'passage', text: 'Hello.'}], ['export', {format: 'markdown'}], ['undo', {act: 'a1'}]]) {
    for (const send of [modernAppsRpc, (e, m, p) => rpc(e, m, p)]) {
      const value = toolValue((await send(env, 'tools/call', {name, arguments: args})).result);
      assert.equal(value.reason ?? value.code?.toLowerCase(), name === 'read' ? 'invalid_document' : 'invalid_arguments', name);
      const words = value.hint ?? value.message;
      assert.equal(value.recovery, 'document_required');
      assert.match(words, new RegExp('The ' + name + ' did not happen'));
      assert.match(words, RECOVERY);
      assert.doesNotMatch(words, /disconnected|SHARE WITH AN AGENT|_meta|https?:|editor_url|;/, 'missing context is not a revocation or a link');
    }
  }
  const wrong = toolValue((await modernAppsRpc(env, 'tools/call', {name: 'read', arguments: {document: 'doc_1'}})).result);
  assert.equal(wrong.recovery, 'document_required');
  assert.match(wrong.hint ?? wrong.message, /The read did not happen.*private document value.*successful open in this chat/);
  assert.doesNotMatch(wrong.hint ?? wrong.message, /doc_1/);
});

test('in a host that shows Rapier\'s view, editor_unavailable says open {document} shows it again', async () => {
  const env = stubRuntime();
  const opened = await modernAppsRpc(env, 'tools/call', {name: 'open', arguments: {text: '# T\n\nHello.\n', filename: 'a.md'}});
  const document = toolValue(opened.result).document;
  assert.equal(toolValue(opened.result).presentation.acknowledged, false, 'open is not a presented view');
  for (const [name, args, delivery] of [['read', {document, as: 'image'}, /No picture was delivered/],
    ['export', {document, format: 'pdf'}, /No file was delivered/]]) {
    const result = (await modernAppsRpc(env, 'tools/call', {name, arguments: args})).result;
    const value = toolValue(result);
    assert.equal(value.reason, 'editor_unavailable', name);
    assert.equal(value.recovery, 'editor_not_ready');
    assert.match(value.hint, delivery);
    assert.match(value.hint, /open \{document\} once with the same value/);
    assert.match(value.hint, /ready report.*retry.*once/);
    assert.doesNotMatch(value.hint, /read the text|export markdown|fullscreen|;/);
    assert.equal(result.content.some(item => item.type === 'image'), false);
    assert.equal(typeof value.editor_url, 'string', 'the link stays for a person who asks for a browser');
  }
  const plain = toolValue((await modernRpc(env, 'tools/call', {name: 'read', arguments: {document, as: 'image'}})).result);
  assert.match(plain.hint, /^No editor is open for this document\. In a host that shows Rapier's view, call open \{document\}/);
});

test('the feedback tool is counted by name', () => {
  let row;
  const observation = createUseObservation('mcp', {sink: (line, value) => { row = value; }, now: () => 0});
  observation.parsed('tools/call');
  observation.attempted('feedback');
  observation.finish(200);
  assert.equal(row.tool, 'feedback');
});

test('a Word or PDF the view could not write names the formats that need no editor, and the writer\'s error class', async () => {
  const {admitExportArtifact} = await import('../agent/kernel.mjs');
  const {HOST_TOOLS} = await import('../agent/operation-contracts.mjs');
  const {validateInput} = await import('../agent/validate-input.mjs');
  const request = {documentId: 'w', revision: 3, format: 'docx'};
  const fact = {documentId: 'w', revision: 3, format: 'docx', outcome: 'refused', reason: 'export_unavailable', cause: 'SecurityError'};
  assert.deepEqual(admitExportArtifact(request, fact), {reason: 'export_unavailable', cause: 'SecurityError'});
  assert.deepEqual(admitExportArtifact(request, {...fact, cause: 'a message: with words'}), {reason: 'export_unavailable'});
  assert.deepEqual(admitExportArtifact(request, {...fact, reason: 'export_busy'}), {reason: 'export_busy'});
  const ack = HOST_TOOLS.find(tool => tool.name === 'document.export_ack').inputSchema;
  const args = factValue => ({document: 'rpr_' + 'a'.repeat(43), editorKey: 'k', expectedRevision: 3, exportId: 'x1', fact: factValue});
  assert.doesNotThrow(() => validateInput(ack, args(fact)));
  assert.throws(() => validateInput(ack, args({documentId: 'w', revision: 3, format: 'docx', outcome: 'pending', expiresAt: 1, leaseSequence: 1, cause: 'TypeError'})));
  const source = (await import('node:fs')).readFileSync(new URL('../agent/kernel.mjs', import.meta.url), 'utf8');
  assert.match(source, /export_unavailable: 'The open editor could not write this file\. Export markdown, html or txt, which need no editor\.'/);
});

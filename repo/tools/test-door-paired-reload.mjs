// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {handleMcp, PROTOCOL_VERSION} from '../mcp/worker.mjs';
import {stubRuntime, operationId, realBudgetBinding, toolValue} from './witnesses/_hosted-lib.mjs';

const ORIGIN = 'https://rapier.example';
async function wire(env, path, method, params, headers = {}) {
  const response = await handleMcp(new Request(ORIGIN + path, {method: 'POST', headers: {'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
    'MCP-Protocol-Version': PROTOCOL_VERSION, ...headers}, body: JSON.stringify({jsonrpc: '2.0', id: operationId('reload'), method, params})}), env);
  const text = await response.text();
  return {status: response.status, headers: response.headers, body: text ? JSON.parse(text) : null};
}
const tool = async (env, name, args) => toolValue((await wire(env, '/mcp', 'tools/call', {name, arguments: args})).body.result);
const page = (env, id, name, args, cookie = '') => wire(env, '/editor/' + id, 'tools/call', {name, arguments: args},
  {Origin: ORIGIN, 'Sec-Fetch-Site': 'same-origin', 'CF-Connecting-IP': '192.0.2.1', ...(cookie ? {Cookie: cookie} : {})});
const cookieOf = (response, prefix) => response.headers.getSetCookie().map(value => value.split(';')[0]).find(value => value.startsWith(prefix) && !value.endsWith('=')) || '';
const idOf = editorUrl => new URL(editorUrl).pathname.slice('/d/'.length);
const admit = async (env, id, cookie) => (await handleMcp(new Request(ORIGIN + '/editor/' + id + '/admit', {method: 'POST', body: '{}',
  headers: {'Content-Type': 'application/json', Origin: ORIGIN, 'Sec-Fetch-Site': 'same-origin', ...(cookie ? {Cookie: cookie} : {})}}), env)).json();
async function paired(env) {
  const opened = await tool(env, 'open', {text: '# Plan\n\nKept on the device.\n', filename: 'plan.md'}), id = idOf(opened.editor_url);
  const asked = await page(env, id, 'document.pair_status', {document: id}), pending = cookieOf(asked, 'rapier_pairing_' + id);
  const confirmed = await tool(env, 'show', {target: 'pair', document: opened.document, code: toolValue(asked.body.result).pairingCode});
  assert.equal(confirmed.outcome, 'confirmation_required');
  const cookie = cookieOf(await page(env, id, 'document.pair_status', {document: id, decision: 'allow'}, pending), 'rapier_pair_' + id);
  assert.ok(cookie, 'the browser is paired');
  return {opened, id, cookie};
}
const forget = env => { for (const [key, doc] of env.__instances) if (doc.ctx.storage.kv.get('head')) env.__instances.delete(key); };

test('a paired browser hands its kept copy back after the Door forgets, and the agent reads with its own value', async () => {
  const env = stubRuntime({DOOR_KEEPS_NOTHING: '1', BUDGET: realBudgetBinding()});
  const {opened, id, cookie} = await paired(env);
  const first = await admit(env, id, cookie);
  assert.equal(first.admitted, true);
  assert.match(first.identity.capabilityHash, /^[a-f0-9]{64}$/, 'the page keeps the workspace digests with its copy');
  assert.match(first.identity.prefix, /^rpr_[A-Za-z0-9_-]{22}$/);
  assert.ok(!JSON.stringify(first.identity).includes(opened.document), 'never the document value');
  const copy = (await page(env, id, 'document.sync', {document: id, editorKey: first.editorKey}, cookie)).body.result._meta.rapier.snapshot;
  forget(env);
  const again = await admit(env, id, cookie);
  assert.equal(again.admitted, true, 'the proved browser is let in to an empty workspace');
  assert.equal(again.identity.empty, true);
  const gone = toolValue((await page(env, id, 'document.sync', {document: id, editorKey: again.editorKey}, cookie)).body.result);
  assert.equal(gone.code, 'DOCUMENT_UNAVAILABLE', 'the page hears the document is gone, not that it must pair again');
  const {prefix, ownerKey, capabilityHash, bearer} = first.identity;
  const restored = toolValue((await page(env, id, 'document.restore', {document: id, editorKey: again.editorKey, documentId: copy.documentId,
    revision: copy.revision, filename: copy.filename, docKind: copy.docKind, text: copy.text,
    identity: {prefix, ownerKey, capabilityHash, ...(bearer ? {bearer: true} : {})}}, cookie)).body.result);
  assert.equal(restored.outcome, 'restored', JSON.stringify(restored).slice(0, 300));
  const read = await tool(env, 'read', {document: opened.document, operation_id: operationId('agent')});
  assert.equal(read.outcome, 'ok'); assert.match(read.text, /Kept on the device/, 'the agent reads the browser copy with the value it holds');
  assert.equal(toolValue((await page(env, id, 'document.sync', {document: id, editorKey: again.editorKey}, cookie)).body.result).outcome, 'current', 'the page carries on');
});

test('a forged, expired or missing pairing cookie is still refused at an empty workspace', async () => {
  const env = stubRuntime({DOOR_KEEPS_NOTHING: '1', BUDGET: realBudgetBinding()});
  const {id, cookie} = await paired(env);
  forget(env);
  const [name, value] = cookie.split('=');
  const forged = name + '=' + value.slice(0, -2) + (value.endsWith('A') ? 'BB' : 'AA');
  assert.equal((await admit(env, id, forged)).admitted, false, 'a forged cookie');
  assert.equal((await admit(env, id, '')).admitted, false, 'no cookie');
  const other = await paired(env);
  assert.equal((await admit(env, id, name + '=' + other.cookie.split('=')[1])).admitted, false, 'another workspace\'s cookie');
  const restore = toolValue((await page(env, id, 'document.restore', {document: id, editorKey: 'ek1.x.1.y', documentId: 'doc_x', revision: 0,
    filename: 'x.md', text: 'Mine.', identity: {prefix: 'rpr_' + 'a'.repeat(22), ownerKey: 'a'.repeat(64), capabilityHash: 'b'.repeat(64)}}, forged)).body.result);
  assert.notEqual(restore.outcome, 'restored', 'a forged cookie restores nothing');
  const now = Date.now, later = now() + 8 * 24 * 60 * 60 * 1000;
  Date.now = () => later;
  try { assert.equal((await admit(env, id, cookie)).admitted, false, 'an expired cookie'); }
  finally { Date.now = now; }
});

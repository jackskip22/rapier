// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {RapierDocument} from '../mcp/worker.mjs';
import {stubRuntime, appsRpc, rpc, toolValue, editorKeyFromPage} from './witnesses/_hosted-lib.mjs';

test('a document is held in memory only: no object of the document touches storage', async () => {
  const env = stubRuntime({DOOR_KEEPS_NOTHING: '1'});
  const opened = await appsRpc(env, 'tools/call', {name: 'open', arguments: {text: '# Plan\n\nAlpha.\n', filename: 'plan.md'}});
  const document = toolValue(opened.result).document;
  assert.equal(toolValue(opened.result).outcome, 'created');
  const doc = [...env.__instances.values()].find(row => row.ctx.keepsNothing === true);
  assert.ok(doc, 'the document object keeps nothing');
  const read = await appsRpc(env, 'tools/call', {name: 'read', arguments: {document}});
  assert.match(toolValue(read.result).text, /Alpha/);
  const edit = await appsRpc(env, 'tools/call', {name: 'edit', arguments: {document, revision: toolValue(read.result).revision, changes: [{old: 'Alpha.', new: 'Beta.'}]}});
  assert.equal(toolValue(edit.result).outcome, 'applied');
  for (const row of [...env.__instances.values(), ...env.__protocolInstances.values()]) {
    assert.equal(row.ctx.keepsNothing, true, 'every object keeps nothing');
    assert.equal(row.ctx.storage.constructor.name, 'MemoryStorage');
  }
});

test('when the object leaves memory, the agent hears it, and the open editor hands its copy back under the same value', async () => {
  const env = stubRuntime({DOOR_KEEPS_NOTHING: '1'});
  const opened = await appsRpc(env, 'tools/call', {name: 'open', arguments: {text: '# Plan\n\nAlpha.\n', filename: 'plan.md'}});
  const {document} = toolValue(opened.result);
  const editorKey = await editorKeyFromPage(env, document);
  const edit = await appsRpc(env, 'tools/call', {name: 'edit', arguments: {document, revision: 0, changes: [{old: 'Alpha.', new: 'Beta.'}]}});
  assert.equal(toolValue(edit.result).outcome, 'applied');
  const view = (await rpc(env, 'tools/call', {name: 'document.sync', arguments: {document, editorKey}})).result._meta.rapier.snapshot;
  for (const id of env.__instances.keys()) env.__instances.delete(id);
  const gone = await appsRpc(env, 'tools/call', {name: 'read', arguments: {document}});
  assert.equal(gone.result.isError, true);
  assert.equal(toolValue(gone.result).reason, 'document_unavailable');
  const restored = await rpc(env, 'tools/call', {name: 'document.restore', arguments: {document, editorKey, documentId: view.documentId,
    revision: view.revision, filename: view.filename, docKind: view.docKind, text: view.text}});
  assert.equal(restored.result.isError, undefined, JSON.stringify(restored.result).slice(0, 300));
  assert.equal(toolValue(restored.result).outcome, 'restored');
  const back = restored.result._meta.rapier.snapshot;
  assert.equal(back.documentId, view.documentId, 'the same document');
  assert.equal(back.revision, view.revision, 'at the editor revision');
  const read = await appsRpc(env, 'tools/call', {name: 'read', arguments: {document}});
  assert.match(toolValue(read.result).text, /Beta\./, 'the agent reads the editor copy with the value it holds');
  const again = await rpc(env, 'tools/call', {name: 'document.restore', arguments: {document, editorKey, documentId: view.documentId,
    revision: view.revision, filename: view.filename, docKind: view.docKind, text: 'Other.'}});
  assert.equal(toolValue(again.result).outcome, 'held');
});

test('only the editor hands a copy back', async () => {
  const env = stubRuntime({DOOR_KEEPS_NOTHING: '1'});
  const opened = await appsRpc(env, 'tools/call', {name: 'open', arguments: {text: '# Plan\n', filename: 'plan.md'}});
  const {document} = toolValue(opened.result);
  for (const id of env.__instances.keys()) env.__instances.delete(id);
  const forged = await rpc(env, 'tools/call', {name: 'document.restore', arguments: {document, editorKey: 'ek1.forged.1.x', documentId: 'doc_x',
    revision: 0, filename: 'plan.md', text: 'Mine.'}});
  assert.ok(forged.error || forged.result?.isError === true, 'refused: ' + JSON.stringify(forged).slice(0, 200));
  const read = await appsRpc(env, 'tools/call', {name: 'read', arguments: {document}});
  assert.equal(toolValue(read.result).reason, 'document_unavailable');
});

test('a document stored before keeps its storage', async () => {
  const before = stubRuntime();
  const opened = await appsRpc(before, 'tools/call', {name: 'open', arguments: {text: '# Old\n', filename: 'old.md'}});
  const {document} = toolValue(opened.result);
  before.DOOR_KEEPS_NOTHING = '1';
  for (const [id, doc] of before.__instances) before.__instances.set(id, new RapierDocument({storage: doc.ctx.storage}, before));
  const read = await appsRpc(before, 'tools/call', {name: 'read', arguments: {document}});
  assert.match(toolValue(read.result).text, /Old/);
  assert.ok([...before.__instances.values()].some(doc => doc.ctx.keepsNothing !== true && doc.ctx.storage.kv.get('head')), 'stored, as promised');
});

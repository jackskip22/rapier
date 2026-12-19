// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {handleMcp, RapierDocument} from '../mcp/worker.mjs';
import {stubRuntime, appsRpc, rpc, toolValue, editorKeyFromPage, workspaceAddress, realBudgetBinding} from './witnesses/_hosted-lib.mjs';

const UNIQUE = /^rpr_[A-Za-z0-9_-]{86}$/, OLD = /^rpr_[A-Za-z0-9_-]{43}$/;
const call = async (env, name, args, send = appsRpc) => {
  const result = (await send(env, 'tools/call', {name, arguments: args})).result;
  return {isError: result.isError === true, ...toolValue(result), meta: result._meta};
};
function counted(env) {
  const seen = {names: [], unique: 0, byId: 0};
  const {idFromName, newUniqueId, idFromString} = env.DOCUMENTS;
  Object.assign(env.DOCUMENTS, {
    idFromName: name => { seen.names.push(name); return idFromName(name); },
    newUniqueId: () => { seen.unique++; return newUniqueId(); },
    idFromString: hex => { seen.byId++; return idFromString(hex); },
  });
  return seen;
}

test('a new document is made with newUniqueId and opened by its id, never by name', async () => {
  const env = stubRuntime({FIXTURE_KIND: 'anonymous', DOOR_KEEPS_NOTHING: '1'}), seen = counted(env);
  const made = await call(env, 'open', {text: '# Plan\n\nFirst.\n', filename: 'plan.md'});
  assert.equal(made.outcome, 'created');
  assert.match(made.document, UNIQUE);
  assert.equal(seen.unique, 1);
  assert.equal(seen.names.filter(name => !/^(request|task):/.test(name)).length, 0, 'no document object is named: ' + seen.names);
  const address = workspaceAddress(env, made.document);
  assert.match(address, /^u[a-f0-9]{64}$/);
  assert.ok(env.__instances.has(address));
  const resumed = await call(env, 'open', {document: made.document});
  assert.equal(resumed.outcome, 'resumed');
  const read = await call(env, 'read', {document: made.document});
  const edited = await call(env, 'edit', {document: made.document, revision: read.revision, changes: [{old: 'First.', new: 'Second.'}]});
  assert.equal(edited.outcome, 'applied');
  assert.match((await call(env, 'read', {document: made.document})).text, /Second\./);
  assert.equal(env.__instances.size, 1, 'every call reaches the one object');
});

test('the id alone grants nothing: another secret or another owner with the same id is refused', async () => {
  const env = stubRuntime({FIXTURE_KIND: 'anonymous'});
  const made = await call(env, 'open', {text: '# Private\n\nMine.\n', filename: 'private.md'});
  const id = made.document.slice(47);
  const forged = 'rpr_' + 'A'.repeat(43) + id;
  const flipped = made.document.slice(0, 30) + (made.document[30] === 'A' ? 'B' : 'A') + made.document.slice(31);
  for (const document of [forged, flipped]) {
    const answer = await call(env, 'read', {document});
    assert.equal(answer.isError, true, document);
    assert.doesNotMatch(JSON.stringify(answer), /Mine\./);
  }
});

test('an editor link names the object by id (wu_), and its page and live routes reach it', async () => {
  const env = stubRuntime({FIXTURE_KIND: 'anonymous'});
  const made = await call(env, 'open', {text: '# Plan\n', filename: 'plan.md'});
  const id = new URL(made.editor_url).pathname.slice('/d/'.length);
  assert.match(id, /^wu_[A-Za-z0-9_-]{43}$/);
  assert.equal(Buffer.from(id.slice(3), 'base64url').toString('hex'), workspaceAddress(env, made.document).slice(1));
  const page = await handleMcp(new Request(made.editor_url), env);
  assert.equal(page.status, 200, 'the editor page answers at its wu_ link');
  const live = await handleMcp(new Request(new URL('/live/' + id, made.editor_url)), env);
  assert.notEqual(live.status, 404, 'the live route takes a wu_ link');
  const editorKey = await editorKeyFromPage(env, made.document);
  assert.ok(editorKey, 'the page reaches its object and is given an editor key');
});

test('the page relay: when the object leaves memory, the open editor hands its copy back under the same value', async () => {
  const env = stubRuntime({DOOR_KEEPS_NOTHING: '1'});
  const made = await call(env, 'open', {text: '# Plan\n\nAlpha.\n', filename: 'plan.md'});
  assert.match(made.document, UNIQUE);
  const editorKey = await editorKeyFromPage(env, made.document);
  const view = (await rpc(env, 'tools/call', {name: 'document.sync', arguments: {document: made.document, editorKey}})).result._meta.rapier.snapshot;
  for (const key of env.__instances.keys()) env.__instances.delete(key);
  assert.equal((await call(env, 'read', {document: made.document})).reason, 'document_unavailable');
  const restored = await rpc(env, 'tools/call', {name: 'document.restore', arguments: {document: made.document, editorKey, documentId: view.documentId,
    revision: view.revision, filename: view.filename, docKind: view.docKind, text: view.text}});
  assert.equal(toolValue(restored.result).outcome, 'restored', JSON.stringify(restored.result).slice(0, 300));
  assert.match((await call(env, 'read', {document: made.document})).text, /Alpha\./);
  assert.ok(env.__instances.has(workspaceAddress(env, made.document)), 'the copy is back in the object its id names');
});

test('the owner list: a signed-in owner reopens a new document by name, by its id', async () => {
  const env = stubRuntime({FIXTURE_KIND: 'oauth', BUDGET: realBudgetBinding()});
  const made = await call(env, 'open', {text: '# Roadmap\n\nShip it.\n', filename: 'Roadmap.md'}, rpc);
  assert.equal(made.outcome, 'created');
  assert.match(made.document, UNIQUE);
  const named = await call(env, 'open', {name: 'Roadmap'}, rpc);
  assert.equal(named.outcome, 'resumed', JSON.stringify(named).slice(0, 300));
  assert.match(named.document, UNIQUE);
  assert.equal(workspaceAddress(env, named.document), workspaceAddress(env, made.document), 'the same object');
  assert.match((await call(env, 'read', {document: named.document}, rpc)).text, /Ship it\./);
});

test('a document made before keeps resolving by name: opened, edited and resumed after the change', async () => {
  const env = stubRuntime({FIXTURE_KIND: 'anonymous'});
  const mint = env.DOCUMENTS.newUniqueId;
  delete env.DOCUMENTS.newUniqueId;
  const before = await call(env, 'open', {text: '# Old\n\nBefore.\n', filename: 'old.md'});
  assert.match(before.document, OLD);
  env.DOCUMENTS.newUniqueId = mint;
  const seen = counted(env);
  const resumed = await call(env, 'open', {document: before.document});
  assert.equal(resumed.outcome, 'resumed');
  const edited = await call(env, 'edit', {document: before.document, revision: resumed.revision, changes: [{old: 'Before.', new: 'After.'}]});
  assert.equal(edited.outcome, 'applied');
  assert.match((await call(env, 'read', {document: before.document})).text, /After\./);
  assert.equal(seen.byId, 0, 'an old value is never opened by id');
  assert.ok(seen.names.includes(workspaceAddress(env, before.document)), 'it is opened by its name');
  const fresh = await call(env, 'open', {text: '# New\n', filename: 'new.md'});
  assert.match(fresh.document, UNIQUE, 'a create after the change gets an id');
});

test('a retried create with the same createToken still reaches one object by name', async () => {
  const env = stubRuntime({FIXTURE_KIND: 'anonymous'});
  const args = {text: '# Once\n', filename: 'once.md', createToken: 'Qw3rTy-uIoP_aSdFgHjKl1234567890'};
  const first = await call(env, 'open', args), second = await call(env, 'open', args);
  assert.match(first.document, OLD);
  assert.equal(second.document, first.document);
  assert.equal(env.__instances.size, 1);
});

test('the old account holds no new values, so a new document never asks it', async () => {
  let asked = 0;
  const env = stubRuntime({FIXTURE_KIND: 'anonymous', DOOR_FORWARD_SECRET: 'x'.repeat(40), DOOR_LEGACY_ORIGIN: 'https://mcp.rapier.example'});
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => { asked++; return new Response(null, {status: 404}); };
  try {
    const made = await call(env, 'open', {text: '# New\n', filename: 'new.md'});
    for (const key of env.__instances.keys()) env.__instances.delete(key);
    const gone = await call(env, 'read', {document: made.document});
    assert.equal(gone.isError, true);
    assert.equal(asked, 0, 'no legacy export is asked for an id-addressed document');
  } finally { globalThis.fetch = realFetch; }
});

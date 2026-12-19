// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {stubRuntime, rpc, toolValue, createStorage, call} from './witnesses/_hosted-lib.mjs';
import {handleMcp, RapierBudget} from '../mcp/worker.mjs';
import {consistentGrants} from '../mcp/oauth.mjs';
import {oauthGrant} from './witnesses/_oauth-fixture.mjs';
import {createKernel} from '../agent/kernel.mjs';
import {LiveSessions} from '../mcp/live-session.mjs';

test('a revocation recorded during sync is not returned as the private edit', async () => {
  const env = stubRuntime();
  const budgets = new Map();
  env.BUDGET = {idFromName: name => name, get(id) {
    if (!budgets.has(id)) budgets.set(id, new RapierBudget({storage: createStorage()}, env));
    return budgets.get(id);
  }};
  const grant = await oauthGrant(env);
  const headers = {Authorization: grant.authorization};
  const open = await rpc(env, 'tools/call', {name: 'open', arguments: {filename: 'authority.md', text: 'Private source.\n', operation_id: 'revoke-open'}}, headers, 'revoke-open');
  assert.equal(open.__status, 200);
  const value = toolValue(open.result);
  assert.equal(value.outcome, 'created');
  const doc = [...env.__instances.values()][0];
  const before = doc.ctx.storage.kv.get('head').revision;
  const sync = doc.ctx.storage.sync.bind(doc.ctx.storage);
  let revoked = false, deleted = 0, revocationStatus = null;
  doc.ctx.storage.sync = async () => {
    await sync();
    if (!revoked && doc.ctx.storage.kv.get('head')?.revision > before) {
      const rows = await consistentGrants(env).OAUTH_KV.list({prefix: 'grant:' + grant.ownerId + ':'});
      assert.ok(rows.keys.length);
      const response = await handleMcp(new Request(env.OAUTH_ORIGIN + '/oauth/token', {method: 'POST', headers: {'Content-Type': 'application/x-www-form-urlencoded'}, body: new URLSearchParams({client_id: grant.clientId, token: grant.tokens.refresh_token, token_type_hint: 'refresh_token'})}), env);
      revocationStatus = response.status;
      const remaining = await consistentGrants(env).OAUTH_KV.list({prefix: 'grant:' + grant.ownerId + ':'});
      deleted = rows.keys.filter(row => !remaining.keys.some(item => item.name === row.name)).length;
      revoked = true;
    }
  };
  const edit = await rpc(env, 'tools/call', {name: 'edit', arguments: {document: value.document, revision: value.revision, operation_id: 'revoke-edit', changes: [{old: 'Private source.', new: 'Private updated source.'}]}}, headers, 'revoke-edit');
  const next = await rpc(env, 'tools/call', {name: 'read', arguments: {document: value.document}}, headers, 'after-revoke');
  assert.equal(revoked, true);
  assert.equal(deleted, 1);
  assert.equal(revocationStatus, 200);
  assert.equal([...doc.grantVerdicts.verdicts.values()].some(row => row.revoked), true);
  assert.equal(JSON.stringify(edit).includes('Private updated source.'), false);
  assert.equal(edit.result?.isError, true);
  assert.notEqual(toolValue(edit.result)?.outcome, 'applied');
  assert.equal(next.__status, 401);
  assert.equal(doc.ctx.storage.kv.get('head')?.revision, 1);
});

test('a socketless page hand-back of a prepared newer journal is adopted', async () => {
  const env = stubRuntime();
  const open = await call(env, 'open', {filename: 'custody.md', text: 'Hello.\n'});
  assert.equal(open.outcome, 'created');
  const doc = [...env.__instances.values()][0];
  const head = doc.ctx.storage.kv.get('head');
  const previous = doc.readState(head);
  let id = 0;
  const kernel = createKernel({state: previous, host: {retainHistory: true, liveSession: true}, clock: Date.now, mintId: prefix => prefix + (++id), invocationJournal: doc.readJournal()});
  const who = {actor: 'agent', principal: 'platform', transport: 'platform'};
  const read = await kernel.invoke('read', {}, {...who, invocationKey: 'read-custody'});
  const edit = await kernel.invoke('edit', {revision: read.revision, changes: [{old: 'Hello.', new: 'Hello from page.'}]}, {...who, invocationKey: 'edit-custody'});
  assert.equal(edit.outcome, 'applied');
  const after = kernel.snapshot();
  new LiveSessions({ctx: {getWebSockets: () => [{readyState: 1}], storage: {kv: {get() { return null; }}}}, env: {LOCAL_PAGE: true}, readJournal: () => []}).prepare(after, previous);
  assert.equal(after.journal.every(row => row.live?.request), true);
  doc.ctx.storage.kv.put('head', {...head, custody: {since: previous.revision}});
  const custody = JSON.parse(JSON.stringify({state: after, journal: kernel.invocationJournal(), head: {documentId: head.documentId, capabilityHash: head.capabilityHash, version: head.version + 1}}));
  assert.equal(doc.live.sockets().length, 0);
  const accepted = await doc.relay.adopt(custody, null);
  const storedHead = doc.ctx.storage.kv.get('head');
  doc.cachedState = null;
  const stored = doc.readState(storedHead);
  assert.equal(accepted, true);
  assert.equal(stored.revision, 1);
  assert.equal(stored.text, 'Hello from page.\n');
  assert.equal(storedHead.custody, undefined);
});

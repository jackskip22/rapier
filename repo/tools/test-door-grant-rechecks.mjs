// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {RapierDocument} from '../mcp/worker.mjs';
import {GrantVerdicts} from '../mcp/grant-watch.mjs';
import {sha256} from '../kit/ledger/hash.mjs';

const origin = 'https://mcp.rapier.website';
const reference = Object.freeze({
  ownerId: 'owner_' + 'A'.repeat(43),
  connectionId: 'connection_' + 'B'.repeat(43),
  grantId: 'grant-recheck',
  clientId: 'client-recheck',
  audience: origin + '/mcp',
  scopes: ['rapier:read'],
});
const grant = () => ({
  id: reference.grantId, userId: reference.ownerId, clientId: reference.clientId,
  metadata: {connectionId: reference.connectionId}, resource: reference.audience,
  scope: [...reference.scopes], expiresAt: Math.floor(Date.now() / 1000) + 300,
});
const call = () => ({
  oauthGrant: reference,
  ownerKey: sha256(reference.ownerId),
  connectionKey: sha256(reference.connectionId),
  operation: 'read',
});
function document(env) {
  const doc = Object.create(RapierDocument.prototype);
  doc.startChecks = new WeakSet();
  doc.env = env;
  doc.grantVerdicts = new GrantVerdicts(env);
  doc.grantVerdicts.learn('e'.repeat(64));
  return doc;
}
test('repeated checks without a notification lease must consult the grant owner again', async () => {
  let queries = 0;
  const env = {OAUTH_ORIGIN: origin, BUDGET: {
    idFromName: key => key,
    get: () => ({fetch: async () => Response.json(++queries === 1
      ? {state: 'value', value: JSON.stringify(grant()), watchUntil: 0}
      : {state: 'gone'})}),
  }};
  const owner = document(env), input = call();
  await owner.assertAuthority(input, {remembered: true});
  await assert.rejects(owner.assertAuthority(input, {remembered: true}),
    error => error.code === 'OAUTH_AUTHORITY_REVOKED');
  assert.equal(queries, 2, 'a missing watcher must not authorize a second operation step');
});
test('a valid watch lease remains a zero-request fast path until notified of revocation', async () => {
  let queries = 0;
  const env = {OAUTH_ORIGIN: origin, BUDGET: {
    idFromName: key => key,
    get: () => ({fetch: async () => {
      queries++;
      return Response.json({state: 'value', value: JSON.stringify(grant()), watchUntil: Date.now() + 60000});
    }}),
  }};
  const owner = document(env), input = call();
  await owner.assertAuthority(input, {remembered: true});
  await owner.assertAuthority(input, {remembered: true});
  assert.equal(queries, 1);
  owner.grantVerdicts.revoked('grant:' + reference.ownerId + ':' + reference.grantId);
  await assert.rejects(owner.assertAuthority(input, {remembered: true}),
    error => error.code === 'OAUTH_AUTHORITY_REVOKED');
  assert.equal(queries, 1);
});
test('without a notifier store, a repeated read checks the current grant record', async () => {
  let reads = 0;
  const env = {OAUTH_ORIGIN: origin, OAUTH_KV: {
    get: async () => ++reads === 1 ? grant() : null,
  }};
  const owner = document(env), input = call();
  await owner.assertAuthority(input, {remembered: true});
  await assert.rejects(owner.assertAuthority(input, {remembered: true}),
    error => error.code === 'OAUTH_AUTHORITY_REVOKED');
  assert.equal(reads, 2);
});


test('an expired lease rechecks the same operation object and refuses a disappeared grant', async () => {
  let queries = 0;
  const env = {OAUTH_ORIGIN: origin, BUDGET: {
    idFromName: key => key,
    get: () => ({fetch: async () => Response.json(++queries === 1
      ? {state: 'value', value: JSON.stringify(grant()), watchUntil: Date.now() + 60000}
      : {state: 'gone'})}),
  }};
  const owner = document(env), input = call();
  await owner.assertAuthority(input, {remembered: true});
  owner.grantVerdicts.verdicts.get('grant:' + reference.ownerId + ':' + reference.grantId).until = Date.now() - 1;
  await assert.rejects(owner.assertAuthority(input, {remembered: true}), e => e.code === 'OAUTH_AUTHORITY_REVOKED');
  assert.equal(queries, 2);
});

test('a commit check bypasses a still-valid positive lease', async () => {
  let queries = 0;
  const env = {OAUTH_ORIGIN: origin, BUDGET: {
    idFromName: key => key,
    get: () => ({fetch: async () => Response.json(++queries === 1
      ? {state: 'value', value: JSON.stringify(grant()), watchUntil: Date.now() + 60000}
      : {state: 'gone'})}),
  }};
  const owner = document(env), input = call();
  await owner.assertAuthority(input, {remembered: true});
  await assert.rejects(owner.assertAuthority(input), e => e.code === 'OAUTH_AUTHORITY_REVOKED');
  assert.equal(queries, 2);
});

test('a failing owner lookup fails closed on the repeated operation', async () => {
  let queries = 0;
  const unavailable = new Error('synthetic owner unavailable');
  const owner = document({OAUTH_ORIGIN: origin, OAUTH_KV: {
    get: async () => { if (++queries === 1) return grant(); throw unavailable; },
  }}), input = call();
  await owner.assertAuthority(input, {remembered: true});
  await assert.rejects(owner.assertAuthority(input, {remembered: true}), e => e === unavailable);
  assert.equal(queries, 2);
});

test('aborted calls retain their reason and never ask the authority store', async () => {
  let queries = 0;
  const owner = document({OAUTH_ORIGIN: origin, OAUTH_KV: {get: async () => { queries++; return grant(); }}});
  const input = call(), reason = {reason: 'caller-owned'};
  input.signal = AbortSignal.abort(reason);
  await assert.rejects(owner.assertAuthority(input, {remembered: true}), e => e === reason);
  assert.equal(queries, 0);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {bootstrapOAuth} from './probes/door-oauth.mjs';
import {handleMcp} from '../mcp/worker.mjs';
import {copyKvRecords, objectStore} from '../mcp/oauth-store.mjs';
import {stubRuntime, realBudgetBinding} from './witnesses/_hosted-lib.mjs';
import {oauthLibrary} from './witnesses/_oauth-fixture.mjs';

const withOAuth = async env => {
  const {OAuthAuthorizationServer, OAuthError, authorizationErrorRedirect} = await oauthLibrary();
  return Object.assign(env, {OAUTH_AUTHORIZATION_SERVER: OAuthAuthorizationServer, OAUTH_ERROR: OAuthError, OAUTH_AUTHORIZATION_ERROR_REDIRECT: authorizationErrorRedirect});
};
const initialize = (env, headers) => handleMcp(new Request(env.OAUTH_ORIGIN + '/mcp', {method: 'POST', headers: {'Content-Type': 'application/json',
  Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-11-25', ...headers},
  body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'initialize', params: {protocolVersion: '2025-11-25', capabilities: {}, clientInfo: {name: 'copy', version: '1'}}})}), env);

test('the records in B\'s KV come into the object store once: its clients and grants work after, and nothing the store holds is replaced', async () => {
  const before = await withOAuth(stubRuntime());
  delete before.BUDGET;
  const kv = before.OAUTH_KV, fetcher = (url, init) => handleMcp(new Request(url, init), before);
  const signedIn = await bootstrapOAuth(before.OAUTH_ORIGIN + '/mcp', {fetcher, prove: false});
  const keys = (await kv.list()).keys.map(row => row.name);
  assert.ok(keys.some(name => name.startsWith('client:')) && keys.some(name => name.startsWith('grant:')), keys.join());

  const after = await withOAuth(stubRuntime({BUDGET: realBudgetBinding()}));
  after.OAUTH_KV = kv;
  assert.equal((await initialize(after, signedIn.requestHeaders)).status, 401, 'before the copy the store knows no grant');
  const revoked = keys.find(name => name.startsWith('grant:'));
  const store = objectStore(after);
  const counts = await copyKvRecords(kv, after.BUDGET);
  assert.equal(counts.listed, keys.length);
  assert.equal(counts.imported, keys.length);
  assert.equal((await initialize(after, signedIn.requestHeaders)).status, 200, 'the grant from KV signs the person in');
  const again = await bootstrapOAuth(after.OAUTH_ORIGIN + '/mcp', {fetcher: (url, init) => handleMcp(new Request(url, init), after), prove: false, client: signedIn.client});
  assert.ok(again.requestHeaders.Authorization, 'the client registered in KV signs in with no new registration');

  await store.delete(revoked);
  const second = await copyKvRecords(kv, after.BUDGET);
  assert.equal(second.imported, 0, 'a second copy writes nothing');
  assert.equal(await store.get(revoked), null, 'a record revoked in the store is not brought back');
});

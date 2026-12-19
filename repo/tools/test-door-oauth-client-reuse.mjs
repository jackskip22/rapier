import test from 'node:test';
import assert from 'node:assert/strict';
import {bootstrapOAuth} from './probes/door-oauth.mjs';
import {handleMcp} from '../mcp/worker.mjs';
import {stubRuntime, realBudgetBinding} from './witnesses/_hosted-lib.mjs';
import {oauthLibrary} from './witnesses/_oauth-fixture.mjs';
test('a second sign-in with the kept client registers no new client', async () => {
  const env = stubRuntime({BUDGET: realBudgetBinding()});
  const {OAuthAuthorizationServer, OAuthError, authorizationErrorRedirect} = await oauthLibrary();
  Object.assign(env, {OAUTH_AUTHORIZATION_SERVER: OAuthAuthorizationServer, OAUTH_ERROR: OAuthError, OAUTH_AUTHORIZATION_ERROR_REDIRECT: authorizationErrorRedirect});
  let registrations = 0;
  const fetcher = async (url, init) => { if (String(url).endsWith('/oauth/register')) registrations++; return handleMcp(new Request(url, init), env); };
  const first = await bootstrapOAuth(env.OAUTH_ORIGIN + '/mcp', {fetcher, prove: false});
  assert.equal(registrations, 1);
  const second = await bootstrapOAuth(env.OAUTH_ORIGIN + '/mcp', {fetcher, prove: false, client: first.client});
  assert.equal(registrations, 1);
  assert.ok(second.requestHeaders.Authorization);
});

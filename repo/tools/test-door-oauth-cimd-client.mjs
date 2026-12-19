import test from 'node:test';
import assert from 'node:assert/strict';
import {oauthLibrary} from './witnesses/_oauth-fixture.mjs';
import {stubRuntime} from './witnesses/_hosted-lib.mjs';
import {handleMcp} from '../mcp/worker.mjs';

const {OAuthAuthorizationServer, OAuthError} = await oauthLibrary();
const runtime = () => stubRuntime({OAUTH_AUTHORIZATION_SERVER: OAuthAuthorizationServer, OAUTH_ERROR: OAuthError});
const good = 'https://client.example/good.json', missing = 'https://client.example/missing.json';
const broken = 'https://client.example/broken.json', down = 'https://unreachable.example/client.json';
const callback = 'https://client.example/callback';
const original = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new Request(input, init).url;
  if (url === good) return new Response(JSON.stringify({client_id: good, client_name: 'Fixture', redirect_uris: [callback],
    token_endpoint_auth_method: 'none', grant_types: ['authorization_code'], response_types: ['code']}), {headers: {'Content-Type': 'application/json'}});
  if (url === missing) return new Response('not found', {status: 404});
  if (url === broken) return new Response('{not json', {headers: {'Content-Type': 'application/json'}});
  if (url === down) throw new TypeError('fetch failed');
  return original(input, init);
};
test.after(() => { globalThis.fetch = original; });

const authorize = (env, clientId) => handleMcp(new Request(env.OAUTH_ORIGIN + '/authorize?' + new URLSearchParams({
  response_type: 'code', client_id: clientId, state: 'x', code_challenge: 'UUSMDmtZXLuijchrz5ME9Wb8wdSnaXevoJz0wUba6hg',
  code_challenge_method: 'S256', redirect_uri: callback, scope: 'rapier:read', resource: env.OAUTH_ORIGIN + '/mcp'})), env);

test('a client whose document cannot be fetched or read is invalid_client, never 503', async () => {
  const env = runtime();
  for (const id of [missing, broken, down]) {
    const response = await authorize(env, id);
    assert.equal(response.status, 400, id);
    assert.equal((await response.json()).error, 'invalid_client', id);
  }
});

test('a client with a valid document reaches consent', async () => {
  const env = runtime(), response = await authorize(env, good);
  assert.equal(response.status, 200);
  assert.match(await response.text(), /<title>Connect Rapier/);
});

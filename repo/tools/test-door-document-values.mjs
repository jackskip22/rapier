// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {handleMcp, PROTOCOL_VERSION} from '../mcp/worker.mjs';
import {consistentGrants} from '../mcp/oauth.mjs';
import {mintAccessToken} from '../mcp/oauth-access.mjs';
import {parseReply} from '../agent/page-result.mjs';
import {stubRuntime, realBudgetBinding, APPS_CAPABILITIES, appsRpc, toolValue} from './witnesses/_hosted-lib.mjs';

const ORIGIN = 'https://rapier.example';

function makeDoor() {
  const env = stubRuntime({
    BUDGET: realBudgetBinding(),
    OAUTH_ORIGIN: ORIGIN,
    RETURN_ORIGIN: ORIGIN,
    ALLOWED_ORIGINS: ORIGIN,
    OAUTH_AUTHORIZATION_SERVER: class {},
    OAUTH_ERROR: class extends Error {},
  });
  return env;
}

const randomHandle = prefix => prefix + '_' + randomBytes(32).toString('base64url').slice(0, 43);

async function issueChatConnection(env, {ownerId = randomHandle('owner'), scopes = ['rapier:read', 'rapier:write']} = {}) {
  const connectionId = randomHandle('connection');
  const grantId = 'grant_' + randomBytes(16).toString('base64url');
  const clientId = 'https://chatgpt.example/client';
  const audience = ORIGIN + '/mcp';
  const now = Date.now();
  await consistentGrants(env).OAUTH_KV.put(
    'grant:' + ownerId + ':' + grantId,
    JSON.stringify({
      id: grantId,
      userId: ownerId,
      clientId,
      metadata: {connectionId},
      resource: audience,
      scope: scopes,
      expiresAt: Math.floor(now / 1000) + 90 * 86400,
    })
  );
  const token = await mintAccessToken(
    env.EDITOR_KEY_SECRET,
    {ownerId, connectionId, grantId, clientId, audience, scopes},
    {now}
  );
  const initResp = await handleMcp(
    new Request(ORIGIN + '/mcp', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: 'Bearer ' + token,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 'init',
        method: 'initialize',
        params: {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: APPS_CAPABILITIES,
          clientInfo: {name: 'chatgpt', version: '1.0'},
        },
      }),
    }),
    env
  );
  assert.equal(initResp.status, 200);
  const session = initResp.headers.get('Mcp-Session-Id');
  let seq = 0;
  const callTool = async (name, args, meta = undefined) => {
    const resp = await handleMcp(
      new Request(ORIGIN + '/mcp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          'MCP-Protocol-Version': PROTOCOL_VERSION,
          Authorization: 'Bearer ' + token,
          ...(session ? {'Mcp-Session-Id': session} : {}),
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 'c' + (++seq),
          method: 'tools/call',
          params: {
            name,
            arguments: args,
            ...(meta ? {_meta: meta} : {}),
          },
        }),
      }),
      env
    );
    assert.equal(resp.status, 200);
    const body = await resp.json();
    const rawText = body.result?.content?.[0]?.text || '{}';
    return {
      isError: body.result?.isError === true,
      parsed: parseReply(rawText),
      rawText,
      meta: body.result?._meta,
    };
  };
  return {ownerId, connectionId, token, session, callTool};
}


test('a value inside a sentence, the editor link, its page id and the filename all reach the document', async () => {
  const env = makeDoor(), chat = await issueChatConnection(env);
  const made = (await chat.callTool('open', {text: '# Plan\n\nFirst line.\n', filename: 'plan.md'})).parsed;
  assert.equal(made.outcome, 'created');
  const page = /\/d\/(w[su]_[A-Za-z0-9_-]{43})/.exec(made.editor_url)[1];
  for (const value of ['Here it is: ' + made.document + '.', '`' + made.document + '`', made.editor_url, page, 'plan.md']) {
    const read = await chat.callTool('read', {document: value});
    assert.equal(read.isError, false, value + ': ' + read.rawText.slice(0, 200));
    assert.match(read.parsed.text, /First line\./, value);
    const opened = await chat.callTool('open', {document: value});
    assert.equal(opened.isError, false, 'open ' + value + ': ' + opened.rawText.slice(0, 200));
    assert.equal(opened.parsed.outcome, 'resumed', 'open ' + value);
  }
  const edited = await chat.callTool('edit', {document: 'plan.md', revision: 0, changes: [{after: 'First line.\n', insert: 'Second line.\n'}]});
  assert.equal(edited.isError, false, edited.rawText.slice(0, 200));
});

test('another person\'s link or filename reaches nothing', async () => {
  const env = makeDoor(), mine = await issueChatConnection(env), theirs = await issueChatConnection(env);
  const made = (await mine.callTool('open', {text: '# Secret\n', filename: 'secret.md'})).parsed;
  for (const value of [made.editor_url, 'secret.md']) {
    const read = await theirs.callTool('read', {document: value});
    assert.equal(read.isError, true, value);
    assert.doesNotMatch(read.rawText, /Secret/, value);
  }
});

test('two values in one sentence are not guessed between', async () => {
  const env = stubRuntime();
  const a = toolValue((await appsRpc(env, 'tools/call', {name: 'open', arguments: {text: '# A\n', filename: 'a.md'}})).result);
  const b = toolValue((await appsRpc(env, 'tools/call', {name: 'open', arguments: {text: '# B\n', filename: 'b.md'}})).result);
  const read = toolValue((await appsRpc(env, 'tools/call', {name: 'read', arguments: {document: a.document + ' or ' + b.document}})).result);
  assert.equal(read.reason, 'invalid_document');
});

test('a document unavailable to this connection gives the call that carries on from the chat', async () => {
  const env = makeDoor(), mine = await issueChatConnection(env), theirs = await issueChatConnection(env);
  const made = (await mine.callTool('open', {text: '# Plan\n', filename: 'plan.md'})).parsed;
  const refused = await theirs.callTool('open', {url: made.editor_url});
  assert.equal(refused.isError, true);
  assert.match(refused.rawText, /This document is no longer on Rapier, which keeps no copy\./);
  assert.doesNotMatch(refused.rawText, /latest text you have/);
  assert.doesNotMatch(refused.rawText, /return to the chat/);
});

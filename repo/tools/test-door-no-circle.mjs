// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {handleMcp, PROTOCOL_VERSION} from '../mcp/worker.mjs';
import {consistentGrants} from '../mcp/oauth.mjs';
import {mintAccessToken} from '../mcp/oauth-access.mjs';
import {parseReply} from '../agent/page-result.mjs';
import {stubRuntime, realBudgetBinding, APPS_CAPABILITIES, editorKeyFromPage} from './witnesses/_hosted-lib.mjs';

const ORIGIN = 'https://rapier.example';

function makeDoor() {
  const env = stubRuntime({
    DOOR_KEEPS_NOTHING: '1',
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
            ...(meta && meta.anyStatus !== true ? {_meta: meta} : {}),
          },
        }),
      }),
      env
    );
    if (meta?.anyStatus !== true) assert.equal(resp.status, 200);
    const body = await resp.json().catch(() => ({}));
    const rawText = body.result?.content?.[0]?.text || '{}';
    return {
      status: resp.status,
      isError: body.result?.isError === true,
      parsed: resp.status === 200 ? parseReply(rawText) : null,
      rawText,
      meta: body.result?._meta,
    };
  };
  return {ownerId, connectionId, token, session, callTool};
}

async function issueAnonymousChat(env) {
  const initResp = await handleMcp(
    new Request(ORIGIN + '/mcp', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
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
          ...(session ? {'Mcp-Session-Id': session} : {}),
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 'a' + (++seq),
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
  return {session, callTool};
}

const make = async chat => {
  const opened = await chat.callTool('open', {text: '# Trip plan\n\nPack light.\n', filename: 'Trip plan.md'});
  assert.equal(opened.isError, false, opened.rawText);
  return opened.parsed.document;
};
const forget = env => { for (const id of env.__instances.keys()) env.__instances.delete(id); };
const POINTS_TO_READ = /read it/i, POINTS_TO_HAND_BACK = /hands it back|open \{document, text/i;

test('nothing held: read says to hand the copy back, and the hand-back works', async () => {
  const env = makeDoor();
  const chat = await issueAnonymousChat(env);
  const document = await make(chat);
  forget(env);
  const read = await chat.callTool('read', {document});
  assert.equal(read.isError, true);
  assert.equal(read.parsed.reason, 'document_unavailable');
  assert.match(read.rawText, POINTS_TO_HAND_BACK);
  const back = await chat.callTool('open', {document, text: '# Trip plan\n\nPack light.\n', filename: 'Trip plan.md'});
  assert.equal(back.isError, false, back.rawText);
  assert.match((await chat.callTool('read', {document})).parsed.text, /Pack light/);
});

test('held and this caller can read it: open with text says read then edit, and read answers', async () => {
  const env = makeDoor();
  const chat = await issueAnonymousChat(env);
  const document = await make(chat);
  const again = await chat.callTool('open', {document, text: 'Mine.\n', filename: 'Trip plan.md'});
  assert.equal(again.isError, true);
  assert.match(again.rawText, POINTS_TO_READ);
  const read = await chat.callTool('read', {document});
  assert.equal(read.isError, false, read.rawText);
  assert.match(read.parsed.text, /Pack light/);
});

test('held for another sign-in: read answers exactly as for a document that is not there, and open with text never says the document exists', async () => {
  const env = makeDoor();
  const owner = await issueChatConnection(env);
  const document = await make(owner);
  const other = await issueChatConnection(env);
  const absent = 'rpr_' + 'A'.repeat(43);
  for (const call of [['read', {}], ['open', {text: 'Mine.\n', filename: 'Trip plan.md'}]]) {
    const foreign = await other.callTool(call[0], {document, ...call[1]});
    const none = await other.callTool(call[0], {document: absent + (call[0] === 'open' ? 'x' : ''), ...call[1]});
    assert.equal(foreign.isError, true, foreign.rawText);
    assert.equal(foreign.parsed.reason, 'document_unavailable');
    assert.doesNotMatch(foreign.rawText, /another sign-in|held for/i, 'the answer never says the document exists');
    if (call[0] === 'read') assert.equal(foreign.parsed.hint, none.parsed.hint, 'read: the same words as for a document that is not there');
  }
});

test('page away: read says the page is away and open with text says the same, neither sends the agent to the other', async () => {
  const {createHash} = await import('node:crypto');
  const {RapierDocument} = await import('../mcp/worker.mjs');
  const {createStorage, SECRET} = await import('./witnesses/_hosted-lib.mjs');
  const env = makeDoor();
  const chat = await issueAnonymousChat(env);
  const document = await make(chat);
  const socket = {sent: [], readyState: 1, send(value) { this.sent.push(JSON.parse(value)); }, close() {},
    deserializeAttachment: () => ({capabilityHash: 'a'.repeat(64), root: createHash('sha256').update(SECRET).digest('hex'),
      expiresAt: Date.now() + 3600000, helloBy: 0, client: 'peer_' + '0'.repeat(32), sentGen: 0})};
  for (const [key, doc] of env.__instances) if (doc.ctx.storage.kv.get('head')) env.__instances.delete(key);
  const get = env.DOCUMENTS.get.bind(env.DOCUMENTS);
  env.DOCUMENTS.get = id => {
    if (!env.__instances.has(id) && !/^(request|task):/.test(id))
      env.__instances.set(id, new RapierDocument({storage: createStorage(), getWebSockets: () => [socket]}, env));
    return get(id);
  };
  const read = await chat.callTool('read', {document});
  const open = await chat.callTool('open', {document, text: 'Mine.\n', filename: 'Trip plan.md'});
  for (const answer of [read, open]) {
    assert.equal(answer.isError, true, answer.rawText);
    assert.match(answer.rawText, /page is away/);
    assert.doesNotMatch(answer.rawText, POINTS_TO_HAND_BACK);
    assert.doesNotMatch(answer.rawText, POINTS_TO_READ);
  }
});

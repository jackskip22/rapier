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


const make = async (chat, filename = 'Trip plan.md', text = '# Trip plan\n\nBook the ferry.\n') => {
  const made = await chat.callTool('open', {filename, text});
  assert.equal(made.isError, false, made.rawText);
  assert.equal(made.parsed.outcome, 'created');
  return made.parsed;
};

test('1. an anonymous open {name} or open {url} keeps its sentence and names the Connect challenge', async () => {
  const env = makeDoor();
  const anon = await issueAnonymousChat(env);
  const made = await make(anon);
  for (const args of [{name: 'Trip plan.md'}, {url: made.editor_url}]) {
    const refused = await anon.callTool('open', args);
    assert.equal(refused.isError, true);
    assert.equal(refused.parsed.reason, 'document_unavailable');
    const challenge = refused.meta?.['mcp/www_authenticate'];
    assert.ok(Array.isArray(challenge) && challenge.length === 1, JSON.stringify(refused.meta));
    assert.match(challenge[0], /^Bearer resource_metadata="https:\/\/rapier\.example\/\.well-known\/oauth-protected-resource\/mcp"/);
    assert.match(challenge[0], /error="invalid_token", error_description="Connect Rapier to reopen your documents in any chat\."$/);
  }
  const stray = await anon.callTool('open', {url: 'https://example.org/d/ws_x'});
  assert.equal(stray.isError, true);
  assert.equal(stray.meta?.['mcp/www_authenticate'], undefined);
  const read = await anon.callTool('read', {document: made.document});
  assert.equal(read.isError, false, read.rawText);
  assert.equal(read.meta?.['mcp/www_authenticate'], undefined);
});

test('2. after connecting, the old chat keeps working on its document and a new chat opens it by name and by link', async () => {
  const env = makeDoor();
  const anon = await issueAnonymousChat(env);
  const made = await make(anon);

  const chat1 = await issueChatConnection(env);
  const read = await chat1.callTool('read', {document: made.document});
  assert.equal(read.isError, false, read.rawText);
  assert.equal(read.parsed.text, '# Trip plan\n\nBook the ferry.\n');
  const edited = await chat1.callTool('edit', {document: made.document, revision: read.parsed.revision, changes: [{old: 'Book the ferry.', new: 'Book the ferry and the hut.'}]});
  assert.equal(edited.isError, false, edited.rawText);

  const chat2 = await issueChatConnection(env, {ownerId: chat1.ownerId});
  const byName = await chat2.callTool('open', {name: 'trip plan'});
  assert.equal(byName.isError, false, byName.rawText);
  assert.equal(byName.parsed.outcome, 'resumed');
  assert.equal(byName.parsed.document, made.document);
  assert.equal(byName.parsed.editor_url, made.editor_url);
  assert.equal(byName.parsed.text, '# Trip plan\n\nBook the ferry and the hut.\n');
  assert.ok(byName.meta?.rapier?.snapshot, 'the view receives the document on open {name}');
  const more = await chat2.callTool('edit', {document: byName.parsed.document, revision: byName.parsed.revision, changes: [{after: 'Book the ferry and the hut.', insert: '\nPack light.'}]});
  assert.equal(more.isError, false, more.rawText);

  const chat3 = await issueChatConnection(env, {ownerId: chat1.ownerId});
  const byUrl = await chat3.callTool('open', {url: made.editor_url});
  assert.equal(byUrl.isError, false, byUrl.rawText);
  assert.equal(byUrl.parsed.document, made.document);
  assert.match(byUrl.parsed.text, /Pack light\./);

  const still = await anon.callTool('read', {document: made.document});
  assert.equal(still.isError, false, still.rawText);
  assert.match(still.parsed.text, /Pack light\./);
});

test('3. another person never gets it by name or by link, and holding the link alone keeps nothing', async () => {
  const env = makeDoor();
  const anon = await issueAnonymousChat(env);
  const made = await make(anon);
  const owner = await issueChatConnection(env);
  assert.equal((await owner.callTool('open', {document: made.document})).isError, false);

  const other = await issueChatConnection(env);
  const byName = await other.callTool('open', {name: 'Trip plan.md'});
  assert.equal(byName.isError, true);
  assert.equal(byName.parsed.reason, 'document_not_found');
  const byUrl = await other.callTool('open', {url: made.editor_url});
  assert.equal(byUrl.isError, true);
  assert.equal(byUrl.parsed.reason, 'document_unavailable');
  assert.equal((await other.callTool('open', {name: 'Trip plan.md'})).parsed.reason, 'document_not_found');
});

test('4. a document the person made while connected is theirs as before, beside a kept one of the same name', async () => {
  const env = makeDoor();
  const anon = await issueAnonymousChat(env);
  const before = await make(anon, 'Notes.md', 'made before connecting\n');
  const chat1 = await issueChatConnection(env);
  assert.equal((await chat1.callTool('open', {document: before.document})).isError, false);
  const after = await make(chat1, 'Notes.md', 'made after connecting\n');
  assert.notEqual(after.document, before.document);

  const chat2 = await issueChatConnection(env, {ownerId: chat1.ownerId});
  const pick = await chat2.callTool('open', {name: 'Notes.md'});
  assert.equal(pick.isError, false, pick.rawText);
  assert.equal(pick.parsed.outcome, 'multiple_matches');
  assert.equal(pick.parsed.count, 2);
  const texts = [];
  for (const row of pick.parsed.documents) {
    const opened = await chat2.callTool('open', {document: row.document});
    assert.equal(opened.isError, false, opened.rawText);
    texts.push(opened.parsed.text);
  }
  assert.deepEqual(texts.sort(), ['made after connecting\n', 'made before connecting\n']);
  assert.equal((await anon.callTool('read', {document: after.document})).isError, true);
});

test('5. a value that was never a document, and a read-only connection', async () => {
  const env = makeDoor();
  const chat = await issueChatConnection(env);
  const absent = await chat.callTool('read', {document: 'rpr_' + 'A'.repeat(43)});
  assert.equal(absent.isError, true);
  assert.equal(absent.parsed.reason, 'document_unavailable');

  const anon = await issueAnonymousChat(env);
  const made = await make(anon);
  const reader = await issueChatConnection(env, {scopes: ['rapier:read']});
  const read = await reader.callTool('read', {document: made.document});
  assert.equal(read.isError, false, read.rawText);
  const edit = await reader.callTool('edit', {document: made.document, revision: read.parsed.revision, changes: [{old: 'Book', new: 'Skip'}]}, {anyStatus: true});
  assert.equal(edit.status, 403);
  assert.match((await anon.callTool('read', {document: made.document})).parsed.text, /Book the ferry\./);
});

test('6. a kept document renamed where no list is written is found by its new name, and a long read pages', async () => {
  const env = makeDoor();
  const anon = await issueAnonymousChat(env);
  const made = await make(anon, 'Draft.md', '# Draft\n\n' + 'A long line of the draft that fills the page.\n'.repeat(4000));
  const chat1 = await issueChatConnection(env);
  const first = await chat1.callTool('read', {document: made.document});
  assert.equal(first.isError, false, first.rawText);
  assert.equal(typeof first.parsed.next_cursor, 'string', 'a long document pages');
  const next = await chat1.callTool('read', {cursor: first.parsed.next_cursor});
  assert.equal(next.isError, false, next.rawText);
  assert.equal(next.parsed.line, first.parsed.end_line);
  const renamed = await anon.callTool('edit', {document: made.document, revision: first.parsed.revision, filename: 'Final.md'});
  assert.equal(renamed.isError, false, renamed.rawText);

  const chat2 = await issueChatConnection(env, {ownerId: chat1.ownerId});
  const byNew = await chat2.callTool('open', {name: 'Final.md'});
  assert.equal(byNew.isError, false, byNew.rawText);
  assert.equal(byNew.parsed.document, made.document);
  assert.equal(byNew.parsed.filename, 'Final.md');
  const byOld = await chat2.callTool('open', {name: 'Draft.md'});
  assert.equal(byOld.isError, true);
  assert.equal(byOld.parsed.reason, 'document_not_found');
});

test('7. a document never used since its person connected is not on their list, and the answer says how it gets there', async () => {
  const env = makeDoor();
  const anon = await issueAnonymousChat(env);
  const made = await make(anon);
  const fresh = await issueChatConnection(env);
  const byName = await fresh.callTool('open', {name: 'Trip plan.md'});
  assert.equal(byName.isError, true);
  assert.equal(byName.parsed.reason, 'document_not_found');
  assert.match(byName.rawText, /made before Rapier was connected once in its own chat/);
  assert.doesNotMatch(byName.rawText, /rpr_[A-Za-z0-9_-]{20,}/);
  const byUrl = await fresh.callTool('open', {url: made.editor_url});
  assert.equal(byUrl.isError, true);
  assert.equal(byUrl.parsed.reason, 'document_unavailable');
  const own = await issueChatConnection(env, {ownerId: fresh.ownerId});
  assert.equal((await own.callTool('read', {document: made.document})).isError, false);
  assert.equal((await fresh.callTool('open', {name: 'Trip plan.md'})).parsed.document, made.document);
  assert.equal((await fresh.callTool('open', {url: made.editor_url})).parsed.document, made.document);
});

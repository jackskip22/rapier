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

test('1. same owner in a new chat opens by name (exact and stem without .md) and edits', async () => {
  const env = makeDoor();
  const chat1 = await issueChatConnection(env);
  const created = await chat1.callTool('open', {
    filename: 'Quarterly Roadmap.md',
    text: '# Quarterly Roadmap\n\nShip open by name.\n',
  });
  assert.equal(created.isError, false);
  assert.equal(created.parsed.outcome, 'created');

  const chat2 = await issueChatConnection(env, {ownerId: chat1.ownerId});
  assert.notEqual(chat2.connectionId, chat1.connectionId);
  assert.notEqual(chat2.session, chat1.session);

  const byExact = await chat2.callTool('open', {name: 'Quarterly Roadmap.md'});
  assert.equal(byExact.isError, false, byExact.rawText);
  assert.equal(byExact.parsed.outcome, 'resumed');
  assert.equal(byExact.parsed.filename, 'Quarterly Roadmap.md');
  assert.equal(byExact.parsed.text, '# Quarterly Roadmap\n\nShip open by name.\n');
  assert.match(byExact.parsed.document, /^rpr_[A-Za-z0-9_-]{43}(?:[A-Za-z0-9_-]{43})?$/);
  assert.ok(byExact.meta?.rapier?.snapshot, 'Apps view receives workspace snapshot on open {name}');

  const chat3 = await issueChatConnection(env, {ownerId: chat1.ownerId});
  const byStem = await chat3.callTool('open', {name: 'quarterly roadmap'});
  assert.equal(byStem.isError, false, byStem.rawText);
  assert.equal(byStem.parsed.outcome, 'resumed');
  assert.equal(byStem.parsed.filename, 'Quarterly Roadmap.md');

  const edited = await chat3.callTool('edit', {
    document: byStem.parsed.document,
    revision: byStem.parsed.revision,
    changes: [{old: 'Ship open by name.', new: 'Open by name shipped.'}],
  });
  assert.equal(edited.isError, false, edited.rawText);
  assert.equal(edited.parsed.outcome, 'applied');
});

test('2. another signed-in owner is refused and sees no handle, text or existence leak', async () => {
  const env = makeDoor();
  const alice = await issueChatConnection(env);
  const bob = await issueChatConnection(env);
  assert.notEqual(alice.ownerId, bob.ownerId);

  const secretText = '# Private Merger Notes\n\nConfidential term sheet.\n';
  const created = await alice.callTool('open', {
    filename: 'Merger Notes.md',
    text: secretText,
  });
  assert.equal(created.parsed.outcome, 'created');

  const attempt = await bob.callTool('open', {name: 'Merger Notes.md'});
  assert.equal(attempt.isError, true);
  assert.equal(attempt.parsed.outcome, 'refused');
  assert.equal(attempt.parsed.reason, 'document_not_found');
  assert.doesNotMatch(attempt.rawText, /Confidential term sheet/);
  assert.doesNotMatch(attempt.rawText, /rpr_[A-Za-z0-9_-]{20,}/);
  assert.doesNotMatch(attempt.rawText, /\/d\/w[su]_/);
  assert.equal(attempt.meta?.rapier?.snapshot, undefined);
});

test('3. two documents with one name return a short list to pick from, and picking either opens it', async () => {
  const realNow = Date.now;
  let now = Date.UTC(2026, 11, 12, 10, 0, 0);
  Date.now = () => now;
  try {
    const env = makeDoor();
    const chat1 = await issueChatConnection(env);
    const first = await chat1.callTool('open', {
      filename: 'Packing List.md',
      text: '# Packing List\n\nWinter trip.\n',
    });
    assert.equal(first.parsed.outcome, 'created');

    now += 60_000;
    const second = await chat1.callTool('open', {
      filename: 'Packing List.md',
      text: '# Packing List\n\nSummer beach.\n',
    });
    assert.equal(second.parsed.outcome, 'created');

    const chat2 = await issueChatConnection(env, {ownerId: chat1.ownerId});
    const listed = await chat2.callTool('open', {name: 'Packing List.md'});
    assert.equal(listed.isError, false, listed.rawText);
    assert.equal(listed.parsed.outcome, 'multiple_matches');
    assert.equal(listed.parsed.count, 2);
    assert.ok(Array.isArray(listed.parsed.documents));
    assert.equal(listed.parsed.documents.length, 2);
    assert.ok(Date.parse(listed.parsed.documents[0].last_used) > Date.parse(listed.parsed.documents[1].last_used));

    const pickNewest = await chat2.callTool('open', {document: listed.parsed.documents[0].document});
    assert.equal(pickNewest.isError, false);
    assert.equal(pickNewest.parsed.outcome, 'resumed');
    assert.match(pickNewest.parsed.text, /Summer beach/);

    const pickOlder = await chat2.callTool('open', {document: listed.parsed.documents[1].document});
    assert.equal(pickOlder.isError, false);
    assert.equal(pickOlder.parsed.outcome, 'resumed');
    assert.match(pickOlder.parsed.text, /Winter trip/);
  } finally {
    Date.now = realNow;
  }
});

test('4. an expired document says so plainly (both before and after workspace alarm wipes storage), distinct from no match', async () => {
  const realNow = Date.now;
  let now = Date.UTC(2026, 11, 12, 12, 0, 0);
  Date.now = () => now;
  try {
    const env = makeDoor();
    const chat1 = await issueChatConnection(env);
    const created = await chat1.callTool('open', {
      filename: 'Sprint Retro.md',
      text: '# Sprint Retro\n\nNotes.\n',
    });
    assert.equal(created.parsed.outcome, 'created');

    const chat2 = await issueChatConnection(env, {ownerId: chat1.ownerId});
    const missing = await chat2.callTool('open', {name: 'Never Made.md'});
    assert.equal(missing.isError, true);
    assert.equal(missing.parsed.reason, 'document_not_found');
    assert.match(missing.parsed.hint, /no document named "Never Made\.md"/i);

    now += 31 * 24 * 60 * 60 * 1000;
    const chat3 = await issueChatConnection(env, {ownerId: chat1.ownerId});
    const beforeAlarm = await chat3.callTool('open', {name: 'Sprint Retro.md'});
    assert.equal(beforeAlarm.isError, true);
    assert.equal(beforeAlarm.parsed.reason, 'document_expired');
    assert.match(beforeAlarm.parsed.hint, /Sprint Retro\.md" was last used .*Rapier keeps no copy of it/);

    for (const workspace of env.__instances.values()) await workspace.alarm();
    const afterAlarm = await chat3.callTool('open', {name: 'Sprint Retro.md'});
    assert.equal(afterAlarm.isError, true);
    assert.equal(afterAlarm.parsed.reason, 'document_expired');
    assert.match(afterAlarm.parsed.hint, /Sprint Retro\.md" was last used .*Rapier keeps no copy of it/);
  } finally {
    Date.now = realNow;
  }
});

test('5. a renamed document (agent edit and editor commit) is found by its new name and not its old name', async () => {
  const env = makeDoor();
  const chat1 = await issueChatConnection(env);
  const created = await chat1.callTool('open', {
    filename: 'Draft Proposal.md',
    text: '# Proposal\n\nInitial copy.\n',
  });
  assert.equal(created.parsed.outcome, 'created');

  const renamed = await chat1.callTool('edit', {
    document: created.parsed.document,
    revision: created.parsed.revision,
    filename: 'Approved Proposal.md',
  });
  assert.equal(renamed.isError, false, renamed.rawText);
  assert.equal(renamed.parsed.outcome, 'applied');

  const chat2 = await issueChatConnection(env, {ownerId: chat1.ownerId});
  const oldLookup = await chat2.callTool('open', {name: 'Draft Proposal.md'});
  assert.equal(oldLookup.isError, true);
  assert.equal(oldLookup.parsed.reason, 'document_not_found');

  const newLookup = await chat2.callTool('open', {name: 'Approved Proposal.md'});
  assert.equal(newLookup.isError, false, newLookup.rawText);
  assert.equal(newLookup.parsed.outcome, 'resumed');
  assert.equal(newLookup.parsed.filename, 'Approved Proposal.md');
  assert.equal(newLookup.parsed.text, '# Proposal\n\nInitial copy.\n');

  const editorKey = newLookup.meta?.rapier?.editorKey;
  const editorTransport = newLookup.meta?.rapier?.editorTransport;
  assert.equal(typeof editorKey, 'string');
  assert.equal(typeof editorTransport?.url, 'string');
  const commitResp = await handleMcp(
    new Request(editorTransport.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'MCP-Protocol-Version': PROTOCOL_VERSION,
        Authorization: 'Bearer ' + editorTransport.ticket,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 'editor-commit-1',
        method: 'tools/call',
        params: {
          name: 'document.commit',
          arguments: {
            document: newLookup.parsed.document,
            editorKey,
            commitId: 'commit_rename_1',
            expectedRevision: newLookup.parsed.revision,
            text: '# Proposal\n\nFinal signed copy.\n',
            filename: 'Signed Proposal.md',
          },
          _meta: {'rapier/editorKey': editorKey},
        },
      }),
    }),
    env
  );
  assert.equal(commitResp.status, 200);
  const commitBody = await commitResp.json();
  assert.equal(commitBody.result?.isError, undefined, JSON.stringify(commitBody));
  assert.equal(commitBody.result?.structuredContent?.outcome, 'committed');

  const chat3 = await issueChatConnection(env, {ownerId: chat1.ownerId});
  const priorLookup = await chat3.callTool('open', {name: 'Approved Proposal.md'});
  assert.equal(priorLookup.isError, true);
  assert.equal(priorLookup.parsed.reason, 'document_not_found');

  const signedLookup = await chat3.callTool('open', {name: 'Signed Proposal.md'});
  assert.equal(signedLookup.isError, false, signedLookup.rawText);
  assert.equal(signedLookup.parsed.outcome, 'resumed');
  assert.equal(signedLookup.parsed.filename, 'Signed Proposal.md');
  assert.equal(signedLookup.parsed.text, '# Proposal\n\nFinal signed copy.\n');
});

test('6. anonymous connections work as today and never key on openai/subject or open by name', async () => {
  const env = makeDoor();
  const anon1 = await issueAnonymousChat(env);
  const spoofMeta = {'openai/subject': 'subj_shared_caller_controlled', 'openai/session': 'sess_1'};

  const created = await anon1.callTool(
    'open',
    {filename: 'Anon Secret.md', text: '# Anon Secret\n\nPrivate bearer draft.\n'},
    spoofMeta
  );
  assert.equal(created.isError, false);
  assert.equal(created.parsed.outcome, 'created');

  const byHandle = await anon1.callTool('open', {document: created.parsed.document}, spoofMeta);
  assert.equal(byHandle.isError, false);
  assert.equal(byHandle.parsed.outcome, 'resumed');

  const anon2 = await issueAnonymousChat(env);
  const byName = await anon2.callTool('open', {name: 'Anon Secret.md'}, spoofMeta);
  assert.equal(byName.isError, true);
  assert.equal(byName.parsed.outcome, 'refused');
  assert.equal(byName.parsed.reason, 'document_unavailable');
  assert.doesNotMatch(byName.rawText, /Private bearer draft/);
  assert.equal(
    [...env.BUDGET.__budgets.keys()].some(key => String(key).startsWith('owner-documents:')),
    false,
    'anonymous creates and calls never touch any owner-documents object'
  );
});

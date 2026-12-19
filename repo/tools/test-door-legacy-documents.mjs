// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {stubRuntime, appsRpc, toolValue, sameOwner} from './witnesses/_hosted-lib.mjs';
import {forward, LEGACY_EXPORT} from '../../handover/deploy/door/forward.mjs';

const SECRET = 'x'.repeat(40);
const oldAccount = env => { delete env.DOCUMENTS.newUniqueId; return env; };
function accounts() {
  const a = oldAccount(stubRuntime({DOOR_FORWARD_SECRET: SECRET}));
  const shared = Object.fromEntries(Object.entries(a).filter(([, value]) => typeof value === 'string'));
  const b = stubRuntime({...shared, DOOR_FORWARD_SECRET: SECRET, DOOR_LEGACY_ORIGIN: 'https://mcp.rapier.example'});
  sameOwner(a, b);
  const realFetch = globalThis.fetch;
  let asked = 0;
  globalThis.fetch = async (input, init) => {
    const request = input instanceof Request ? input : new Request(input, init);
    if (new URL(request.url).pathname === LEGACY_EXPORT) { asked++; return forward(request, a, () => { throw new Error('A forwards nothing here'); }); }
    return realFetch(input, init);
  };
  return {a, b, asked: () => asked, restore: () => { globalThis.fetch = realFetch; }};
}
const call = async (env, name, args) => toolValue((await appsRpc(env, 'tools/call', {name, arguments: args})).result);

test('a document made on the old account opens, reads and edits on the new one, and is adopted once', async () => {
  const {a, b, asked, restore} = accounts();
  try {
    const made = await call(a, 'open', {text: '# Plan\n\nMade before the move.\n', filename: 'plan.md'});
    assert.equal(made.outcome, 'created');
    const opened = await call(b, 'open', {document: made.document});
    assert.equal(opened.outcome, 'resumed', JSON.stringify(opened).slice(0, 300));
    assert.match((await call(b, 'read', {document: made.document})).text, /Made before the move\./);
    const edited = await call(b, 'edit', {document: made.document, revision: opened.revision, changes: [{after: 'Made before the move.\n', insert: 'Kept after it.\n'}]});
    assert.equal(edited.outcome, 'applied');
    assert.equal(asked(), 1, 'adopted on first touch only');
    assert.match((await call(a, 'read', {document: made.document})).text, /^# Plan\n\nMade before the move\.\n$/, 'A is unchanged');
  } finally { restore(); }
});

test('a value neither account holds is asked of A once in ten minutes and stays unavailable', async () => {
  const {b, asked, restore} = accounts();
  try {
    const value = 'rpr_' + 'Q'.repeat(43);
    for (let n = 0; n < 3; n++) assert.equal((await call(b, 'read', {document: value})).reason, 'document_unavailable');
    assert.equal(asked(), 1);
  } finally { restore(); }
});

test('A answers nothing without the secret, and a document past its window is not adopted', async () => {
  const {a, b, restore} = accounts();
  try {
    const refused = await forward(new Request('https://mcp.rapier.example' + LEGACY_EXPORT, {method: 'POST', body: JSON.stringify({address: 'a'.repeat(64)})}), a);
    assert.equal(refused.status, 404);
    const made = await call(a, 'open', {text: '# Old\n', filename: 'old.md'});
    const realNow = Date.now;
    Date.now = () => realNow() + 31 * 24 * 60 * 60 * 1000;
    try { assert.equal((await call(b, 'read', {document: made.document})).reason, 'document_unavailable'); }
    finally { Date.now = realNow; }
  } finally { restore(); }
});

test('B proves its EDITOR_KEY_SECRET equals A\'s without either leaving, and says so when it does not', async () => {
  const {guarded, SECRET_MATCH} = await import('../../handover/deploy/door/forward.mjs');
  for (const [bSecret, verdict] of [['k'.repeat(48), 'match'], ['z'.repeat(48), 'no match']]) {
    const a = {DOOR_FORWARD_SECRET: SECRET, EDITOR_KEY_SECRET: 'k'.repeat(48)};
    const b = {DOOR_FORWARD_SECRET: SECRET, EDITOR_KEY_SECRET: bSecret, DOOR_LEGACY_ORIGIN: 'https://mcp.rapier.example'};
    const realFetch = globalThis.fetch;
    let seen = '';
    globalThis.fetch = async request => { const answered = await forward(request, a, () => { throw new Error('nothing forwards'); }); seen = await answered.clone().text(); return answered; };
    try {
      const door = guarded({fetch: () => new Response('the Door')});
      const asked = new Request('https://rapier-door.example' + SECRET_MATCH, {headers: {'X-Rapier-Forward-Secret': SECRET, 'X-Rapier-Original-URL': 'https://mcp.rapier.example' + SECRET_MATCH}});
      assert.deepEqual(await (await door.fetch(asked, b)).json(), {editorKeySecret: verdict});
      assert.doesNotMatch(seen, /kkkk|zzzz/, 'neither secret is in any answer');
    } finally { globalThis.fetch = realFetch; }
  }
});

test('with different EDITOR_KEY_SECRETs, signed-out and signed-in documents made on A both come back on B', async () => {
  const {browserOwnerHeaders} = await import('./witnesses/_hosted-lib.mjs');
  const {oauthGrant, oauthLibrary} = await import('./witnesses/_oauth-fixture.mjs');
  const {bootstrapOAuth} = await import('./probes/door-oauth.mjs');
  const {handleMcp} = await import('../mcp/worker.mjs');
  const {browserOwner} = await import('../mcp/oauth.mjs');
  const {legacyOwner, OWNER_CHECK} = await import('../../handover/deploy/door/forward.mjs');
  const key = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url');
  const a = oldAccount(stubRuntime({DOOR_FORWARD_SECRET: SECRET, EDITOR_KEY_SECRET: key(), FIXTURE_KIND: 'oauth'}));
  const shared = Object.fromEntries(Object.entries(a).filter(([, value]) => typeof value === 'string'));
  const b = stubRuntime({...shared, DOOR_FORWARD_SECRET: SECRET, EDITOR_KEY_SECRET: key(), DOOR_LEGACY_ORIGIN: 'https://mcp.rapier.example', FIXTURE_KIND: 'oauth'});
  assert.notEqual(a.EDITOR_KEY_SECRET, b.EDITOR_KEY_SECRET);
  const toA = request => forward(request, a, () => { throw new Error('A forwards nothing here'); });
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const request = input instanceof Request ? input : new Request(input, init);
    return [LEGACY_EXPORT, OWNER_CHECK].includes(new URL(request.url).pathname) ? toA(request) : realFetch(input, init);
  };
  try {
    const bearer = stubRuntime({...shared, DOOR_FORWARD_SECRET: SECRET, EDITOR_KEY_SECRET: a.EDITOR_KEY_SECRET, FIXTURE_KIND: 'anonymous'});
    bearer.DOCUMENTS = a.DOCUMENTS;
    const loose = await call(bearer, 'open', {text: '# Loose\n\nSigned out on A.\n', filename: 'loose.md'});
    b.FIXTURE_KIND = 'anonymous';
    assert.match((await call(b, 'read', {document: loose.document})).text, /Signed out on A\./);
    b.FIXTURE_KIND = 'oauth';

    const cookieA = (await browserOwnerHeaders(a)).Cookie;
    const ownerA = /ro1\.(owner_[A-Za-z0-9_-]{43})\./.exec(cookieA)[1];
    const made = await call(a, 'open', {text: '# Signed\n\nSigned in on A.\n', filename: 'signed.md'});
    assert.equal(made.outcome, 'created');
    const asked = cookie => new Request('https://mcp.rapier.example/mcp', {headers: {Cookie: cookie}});
    assert.equal(await browserOwner(asked(cookieA), b), null, 'B cannot verify A\'s cookie by itself');

    b.DOOR_LEGACY_OWNER = cookie => legacyOwner(b, cookie, toA);
    const {OAuthAuthorizationServer, OAuthError, authorizationErrorRedirect} = await oauthLibrary();
    Object.assign(b, {OAUTH_AUTHORIZATION_SERVER: OAuthAuthorizationServer, OAUTH_ERROR: OAuthError, OAUTH_AUTHORIZATION_ERROR_REDIRECT: authorizationErrorRedirect});
    const browser = await bootstrapOAuth(b.OAUTH_ORIGIN + '/mcp', {prove: false, fetcher: (url, init = {}) => {
      const headers = new Headers(init.headers);
      if (!/__Host-rapier-owner=/.test(headers.get('Cookie') || '')) headers.set('Cookie', [headers.get('Cookie'), cookieA].filter(Boolean).join('; '));
      return handleMcp(new Request(url, {...init, headers}), b);
    }});
    const cookieB = browser.browserHeaders.Cookie;
    delete b.DOOR_LEGACY_OWNER;
    assert.equal(await browserOwner(asked(cookieB), b), ownerA, 'B signed the same owner id');

    const grant = await oauthGrant(b, {ownerId: ownerA});
    const signedIn = async (name, args) => toolValue((await appsRpc(b, 'tools/call', {name, arguments: args}, {Authorization: grant.authorization})).result);
    assert.match((await signedIn('read', {document: made.document})).text, /Signed in on A\./);
    const opened = await signedIn('open', {document: made.document});
    assert.equal(opened.outcome, 'resumed', JSON.stringify(opened).slice(0, 300));

    const valueA = /__Host-rapier-owner=(ro1\.[^;]+)/.exec(cookieA)[1];
    assert.equal(await legacyOwner(b, valueA, toA), ownerA, 'A verifies its own cookie');
    const forged = valueA.slice(0, -2) + (valueA.endsWith('AA') ? 'BB' : 'AA');
    assert.equal(await legacyOwner(b, forged, toA), null, 'A refuses a cookie it did not sign');
    assert.equal((await forward(new Request('https://mcp.rapier.example' + OWNER_CHECK, {method: 'POST', body: JSON.stringify({cookie: 'x'})}), a)).status, 404);
  } finally { globalThis.fetch = realFetch; }
});

test('a pre-move document edited in ChatGPT keeps its edit when B forgets it and adopts the old copy again', async () => {
  const {rpc, editorKeyFromPage} = await import('./witnesses/_hosted-lib.mjs');
  const UA = {'User-Agent': 'openai-mcp/1.0.0'};
  const a = oldAccount(stubRuntime({DOOR_FORWARD_SECRET: SECRET}));
  const shared = Object.fromEntries(Object.entries(a).filter(([, value]) => typeof value === 'string'));
  const b = stubRuntime({...shared, DOOR_FORWARD_SECRET: SECRET, DOOR_LEGACY_ORIGIN: 'https://mcp.rapier.example', DOOR_KEEPS_NOTHING: '1', HOST_TOOLS_LISTING: 'all', DOOR_PAGE_CUSTODY: '0'});
  sameOwner(a, b);
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const request = input instanceof Request ? input : new Request(input, init);
    return new URL(request.url).pathname === LEGACY_EXPORT ? forward(request, a, () => { throw new Error('A forwards nothing here'); }) : realFetch(input, init);
  };
  const chat = async (name, args) => (await appsRpc(b, 'tools/call', {name, arguments: args}, UA)).result;
  try {
    const name = 'ARKA & ALENA — DOKUMEN UTAMA UNTUK REVISI.MD';
    const made = await call(a, 'open', {text: '# ARKA & ALENA\n\nBab satu.\n', filename: name});
    const opened = await chat('open', {document: made.document});
    assert.equal(toolValue(opened).outcome, 'resumed', 'the pre-move document opens in ChatGPT on B');
    assert.equal(toolValue(opened).filename, name);
    const key = await editorKeyFromPage(b, made.document);
    const read = toolValue(await chat('read', {document: made.document}));
    const edited = toolValue(await chat('edit', {document: made.document, revision: read.revision, changes: [{after: 'Bab satu.\n', insert: 'Bab dua.\n'}]}));
    assert.equal(edited.outcome, 'applied');
    const view = (await rpc(b, 'tools/call', {name: 'document.sync', arguments: {document: made.document, editorKey: key}})).result._meta.rapier.snapshot;
    assert.match(view.text, /Bab dua\./);
    for (const id of b.__instances.keys()) b.__instances.delete(id);
    const stale = toolValue(await chat('read', {document: made.document}));
    assert.doesNotMatch(stale.text || '', /Bab dua/, 'the old account holds only the pre-move copy');
    const back = await rpc(b, 'tools/call', {name: 'document.restore', arguments: {document: made.document, editorKey: key, documentId: view.documentId,
      revision: view.revision, filename: view.filename, docKind: view.docKind, text: view.text}});
    assert.equal(toolValue(back.result).outcome, 'restored', JSON.stringify(back.result).slice(0, 300));
    assert.match(toolValue(await chat('read', {document: made.document})).text, /Bab satu\.\nBab dua\./, 'the person\'s edit is back');
    const older = await rpc(b, 'tools/call', {name: 'document.restore', arguments: {document: made.document, editorKey: key, documentId: view.documentId,
      revision: 0, filename: view.filename, docKind: view.docKind, text: '# ARKA & ALENA\n\nOld.\n'}});
    assert.equal(toolValue(older.result).outcome, 'held');
  } finally { globalThis.fetch = realFetch; }
});

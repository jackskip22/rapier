// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {handleMcp, RapierDocument} from '../mcp/worker.mjs';
import {stubRuntime, modernAppsRpc, modernRpc, appsRpc, rpc, editorRpc, toolValue, operationId,
  workspaceAddress} from './witnesses/_hosted-lib.mjs';
import {oauthGrant} from './witnesses/_oauth-fixture.mjs';

const nowAtStart = 1800000000000;
const ownerKey = 'a'.repeat(64), capabilityHash = 'b'.repeat(64);

function clockedReport(t, {head: headFields = {}, input: inputFields = {}, onWait} = {}) {
  let now = nowAtStart;
  const head = {appsOpen: true, ownerKey, capabilityHash, createdAt: now, expiresAt: now + 60000,
    collaboration: {}, ...headFields};
  const input = {appsCall: true, ownerKey, capabilityHash, ...inputFields}, waits = [];
  t.mock.method(Date, 'now', () => now);
  const state = {head, input, waits, advance: ms => {now += ms;}};
  const object = {ctx: {storage: {kv: {get: key => {
    assert.equal(key, 'head');
    return structuredClone(head);
  }}}}, changes: {next: async (ms, signal) => {
    waits.push(ms);
    if (onWait) await onWait({...state, signal});
    else now += ms;
  }}};
  return {...state, run: signal => RapierDocument.prototype.firstReport.call(object, input, signal)};
}

test('an Apps open waits at most 2.5 seconds and never beyond its first 12 seconds', async t => {
  for (const [age, expected] of [[0, [2500]], [11500, [500]], [12000, []], [13000, []]]) {
    await t.test('age ' + age, async t => {
      const h = clockedReport(t, {head: {createdAt: nowAtStart - age}});
      await h.run();
      assert.deepEqual(h.waits, expected);
    });
  }
});

test('an Apps open {document} gives the next call the same first-report wait as a create', async t => {
  for (const [label, head, expected] of [
    ['reopened now, created long ago', {appsOpen: true, createdAt: nowAtStart - 86400000, appsShownAt: nowAtStart}, [2500]],
    ['reopened 11.5 s ago', {appsOpen: false, appsShownAt: nowAtStart - 11500}, [500]],
    ['reopened 12 s ago', {appsOpen: false, appsShownAt: nowAtStart - 12000}, []],
    ['reopened, and paired long ago', {appsOpen: false, pairedAt: nowAtStart - 86400000, appsShownAt: nowAtStart}, [2500]],
  ]) await t.test(label, async t => {
    const h = clockedReport(t, {head});
    await h.run();
    assert.deepEqual(h.waits, expected);
  });
});

test('request and task deadlines cap startup; the existing paired-page caps remain', async t => {
  for (const [label, head, input, expected] of [
    ['request', {}, {requestExpiresAt: nowAtStart + 125}, [125]],
    ['task', {}, {task: {deadline: nowAtStart + 75}}, [75]],
    ['expired request', {}, {requestExpiresAt: nowAtStart}, []],
    ['paired page', {appsOpen: false, pairedAt: nowAtStart}, {appsCall: false}, [8000]],
    ['paired window ends', {pairedAt: nowAtStart - 29500}, {appsCall: false}, [500]],
    ['paired window ended', {appsOpen: false, pairedAt: nowAtStart - 30000}, {}, []],
    ['paired window ended, Apps create fresh', {pairedAt: nowAtStart - 30000}, {}, [2500]],
  ]) await t.test(label, async t => {
    const h = clockedReport(t, {head, input});
    await h.run();
    assert.deepEqual(h.waits, expected);
  });
});

test('the Apps grace does not borrow another authority, a headless call, or disconnected access', async t => {
  for (const [label, head, input] of [
    ['another owner', {}, {ownerKey: 'c'.repeat(64)}],
    ['another capability', {}, {capabilityHash: 'd'.repeat(64)}],
    ['disconnected', {agentAccess: false}, {}],
    ['expired document', {expiresAt: nowAtStart}, {}],
    ['future creation', {createdAt: nowAtStart + 1}, {}],
    ['headless open', {appsOpen: false}, {}],
    ['headless call on Apps document', {}, {appsCall: false}],
    ['no Apps call marker', {}, {appsCall: undefined}],
    ['bound page', {}, {page: {}}],
    ['editor call', {}, {editorAuthorized: true}],
  ]) await t.test(label, async t => {
    const h = clockedReport(t, {head, input});
    await h.run();
    assert.deepEqual(h.waits, []);
  });
});

test('the first ready report ends the wait; disconnect while waiting does not start another wait', async t => {
  for (const ready of [true, false]) await t.test(ready ? 'ready' : 'disconnected', async t => {
    const h = clockedReport(t, {onWait: ({head, advance}) => {
      advance(5);
      if (ready) head.collaboration.presence = {active: true, expiresAt: nowAtStart + 10000};
      else head.agentAccess = false;
    }});
    await h.run();
    assert.deepEqual(h.waits, [2500]);
  });
});

test('cancellation before and during the first report releases the waiter', async t => {
  await t.test('already canceled', async t => {
    const controller = new AbortController();
    controller.abort();
    const h = clockedReport(t);
    await h.run(controller.signal);
    assert.deepEqual(h.waits, []);
  });
  await t.test('canceled during wait', async t => {
    const controller = new AbortController();
    const h = clockedReport(t, {onWait: ({signal}) => {
      assert.equal(signal, controller.signal);
      controller.abort();
      signal.throwIfAborted();
    }});
    await h.run(controller.signal);
    assert.deepEqual(h.waits, [2500]);
  });
});

const call = (send, env, name, args) => send(env, 'tools/call', {name, arguments: args});
const text = '# Same draft\n\nKeep this paragraph.\n';
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
async function opened(send = modernAppsRpc) {
  const env = stubRuntime({FIXTURE_KIND: 'anonymous'});
  const body = await call(send, env, 'open', {text, filename: 'aq4-startup.md'});
  assert.equal(body.result?.isError, undefined);
  const value = toolValue(body.result), document = value.document;
  const doc = env.__instances.get(workspaceAddress(env, document));
  assert.ok(doc);
  return {env, doc, document, revision: value.revision, key: body.result._meta?.rapier?.editorKey};
}
const editBridge = (fixture, name, args = {}) => editorRpc(fixture.env, 'tools/call', {
  name, arguments: {document: fixture.document, editorKey: fixture.key, ...args},
  _meta: {'rapier/editorKey': fixture.key},
});
async function until(read, message) {
  const deadline = Date.now() + 1200;
  while (Date.now() < deadline) {
    const value = await read();
    if (value) return value;
    await delay(5);
  }
  assert.fail(message);
}

test('OAuth revocation during the Apps first-report wait discloses and publishes nothing', async () => {
  const env = stubRuntime({FIXTURE_KIND: 'anonymous'}), grant = await oauthGrant(env);
  const headers = {Authorization: grant.authorization};
  const send = (name, args) => modernAppsRpc(env, 'tools/call', {name, arguments: args}, {headers});
  const opened = await send('open', {text, filename: 'aq4-revoked-startup.md'});
  assert.equal(opened.__status, 200);
  assert.equal(opened.result?.isError, undefined);
  const {document, revision} = toolValue(opened.result);
  assert.equal(typeof document, 'string');
  assert.equal(env.__instances.size, 1);
  const doc = [...env.__instances.values()][0], original = doc.readState(doc.ctx.storage.kv.get('head'));
  assert.equal(original.text, text);
  assert.equal(original.revision, revision);
  const pending = send('read', {document, as: 'image', operation_id: operationId('aq4-revoked-startup')});
  try {
    await until(() => doc.changes.size, 'image read did not wait for the first editor report');
    assert.equal(doc.visualWaiter, null, 'startup waiting has not published a visual request');
    assert.equal(doc.ctx.storage.kv.get('head').visualIntent == null, true);
    const revoke = await handleMcp(new Request(env.OAUTH_ORIGIN + '/oauth/token', {method: 'POST',
      headers: {'Content-Type': 'application/x-www-form-urlencoded'},
      body: new URLSearchParams({client_id: grant.clientId, token: grant.tokens.refresh_token,
        token_type_hint: 'refresh_token'})}), env);
    assert.equal(revoke.status, 200);
    const refused = await pending;
    assert.equal(refused.__status, 200);
    assert.equal(refused.result?.isError, true);
    assert.equal(refused.result?.resultType, 'complete');
    assert.match(refused.result?._meta?.['mcp/www_authenticate']?.[0] || '', /error="invalid_token"/);
    assert.equal(refused.result?.content?.some(item => item.type === 'image') ?? false, false);
    const encoded = JSON.stringify(refused);
    for (const secret of [document, text, png, 'aq4-revoked-startup.md'])
      assert.equal(encoded.includes(secret), false, 'a revoked pending call disclosed private data');
    const head = doc.ctx.storage.kv.get('head'), current = doc.readState(head);
    assert.equal(current.documentId, original.documentId);
    assert.equal(current.text, text);
    assert.equal(current.revision, revision);
    assert.equal(head.revision, revision);
    assert.equal(head.visualIntent == null, true);
    assert.equal(doc.visualWaiter, null);
    assert.equal([...env.__instances.values()].filter(owner => owner.ctx.storage.kv.get('head')).length, 1,
      'revocation did not create a substitute workspace');
    const next = await send('read', {document});
    assert.equal(next.__status, 401, 'a fresh call is refused before response streaming');
    for (const secret of [document, text, png, 'aq4-revoked-startup.md'])
      assert.equal(JSON.stringify(next).includes(secret), false);
  } finally {
    if (doc.visualWaiter) doc.visualWaiter.wait.finish({...doc.visualWaiter.request, outcome: 'refused', reason: 'cancelled'});
    await pending;
  }
});

test('text and a plain MCP visual call bypass a fresh Apps document wait', async () => {
  for (const create of [modernAppsRpc, modernRpc]) {
    const f = await opened(create), {env, doc, document} = f;
    let waits = 0;
    doc.changes.next = async () => {waits++; throw new Error('unexpected first-report wait');};
    for (const send of [modernAppsRpc, modernRpc, rpc]) {
      const read = await call(send, env, 'read', {document});
      assert.equal(read.result.isError, undefined);
      assert.equal(toolValue(read.result).text, text);
    }
    const refused = await call(modernRpc, env, 'read', {document, as: 'image'});
    assert.equal(toolValue(refused.result).reason, 'editor_unavailable');
    assert.equal(refused.result.content.some(item => item.type === 'image'), false);
    if (create === modernRpc) {
      const apps = await call(modernAppsRpc, env, 'read', {document, as: 'image'});
      assert.equal(toolValue(apps.result).reason, 'editor_unavailable');
    }
    assert.equal(waits, 0);
    assert.equal(env.__instances.size, 1);
    assert.equal(doc.readState(doc.ctx.storage.kv.get('head')).text, text);
  }
});

test('an immediate show waits for a report, then presentation and image receipts name the same revision', async () => {
  const f = await opened(), {env, doc, document, revision} = f;
  assert.ok(f.key, 'the synthetic editor receives private authority from open');
  const before = doc.ctx.storage.dump();
  const pending = call(modernAppsRpc, env, 'show', {document, target: 'view', view: 'source',
    operation_id: operationId('aq4-first-show')});
  try {
    await until(() => doc.changes.size, 'show refused before the first editor report');
    assert.deepEqual(doc.ctx.storage.dump(), before, 'waiting itself does not publish or write');
    const report = await editBridge(f, 'document.human_context', {expectedRevision: revision,
      contextId: 'aq4-first-show', sequence: 1, visible: true, editing: false, view: 'formatted'});
    assert.equal(report.result.isError, undefined);
    const shown = toolValue((await pending).result);
    assert.equal(shown.outcome, 'pending', 'a request is not an observed presentation');
    assert.equal(shown.view.status, 'pending');
    const snapshot = (await editBridge(f, 'document.sync')).result._meta.rapier.snapshot;
    assert.equal(snapshot.revision, revision);
    assert.equal(snapshot.text, text);
    assert.equal(snapshot.viewIntent.revision, revision);
    const acknowledged = await editBridge(f, 'document.view_ack', {expectedRevision: revision,
      viewId: snapshot.viewIntent.id, status: 'presented'});
    assert.equal(toolValue(acknowledged.result).presented, true);
    assert.equal(doc.ctx.storage.kv.get('head').viewIntent.status, 'presented');

    const picture = call(modernAppsRpc, env, 'read', {document, as: 'image', operation_id: operationId('aq4-ready-image')});
    try {
      const intent = await until(async () => (await editBridge(f, 'document.sync')).result?._meta?.rapier?.snapshot?.visualIntent,
        'ready editor received no visual request');
      assert.equal(intent.documentId, snapshot.documentId);
      assert.equal(intent.revision, revision);
      const ack = await editBridge(f, 'document.visual_ack', {expectedRevision: revision, visualId: intent.id,
        fact: {documentId: intent.documentId, revision, scope: intent.scope, outcome: 'ok',
          image: {mimeType: 'image/png', width: 1, height: 1, data: png}}});
      assert.equal(ack.result.isError, undefined);
      const result = (await picture).result;
      assert.equal(toolValue(result).outcome, 'ok');
      assert.equal(toolValue(result).revision, revision);
      assert.equal(result.content.find(item => item.type === 'image')?.data, png);
    } finally {
      if (doc.visualWaiter) doc.visualWaiter.wait.finish({...doc.visualWaiter.request, outcome: 'refused', reason: 'cancelled'});
      await picture;
    }
    assert.equal(env.__instances.size, 1, 'readiness never opens a substitute');
    assert.equal(doc.readState(doc.ctx.storage.kv.get('head')).text, text);
    assert.equal(doc.ctx.storage.kv.get('head').revision, revision);
  } finally {
    await pending;
  }
});

for (const [era, send] of [['modern', modernAppsRpc], ['legacy', appsRpc]]) {
  test(era + ' Apps passage and image calls started together wait for presence and receive separate acknowledgments', async () => {
    const f = await opened(send), {env, doc, document, revision} = f;
    assert.ok(f.key, 'the negotiated Apps client receives the fixture editor authority');
    const before = doc.ctx.storage.dump();
    const shown = call(send, env, 'show', {document, target: 'passage', text: 'Keep this paragraph.',
      operation_id: operationId('aq4-first-passage')});
    const picture = call(send, env, 'read', {document, as: 'image', operation_id: operationId('aq4-concurrent-image')});
    shown.catch(() => {}); picture.catch(() => {});
    try {
      await until(() => doc.changes.size === 2, 'both the passage and image calls must wait before the first editor report');
      assert.deepEqual(doc.ctx.storage.dump(), before, 'neither pending call writes document state or an intent before presence');
      assert.equal(doc.visualWaiter, null);
      assert.equal(doc.ctx.storage.kv.get('head').viewIntent, null);
      assert.equal(doc.ctx.storage.kv.get('head').visualIntent == null, true);

      const report = await editBridge(f, 'document.human_context', {expectedRevision: revision,
        contextId: 'aq4-concurrent-startup', sequence: 1, visible: true, editing: false, view: 'formatted'});
      assert.equal(report.result.isError, undefined);
      const snapshot = await until(async () => {
        const value = (await editBridge(f, 'document.sync')).result?._meta?.rapier?.snapshot;
        return value?.viewIntent && value.visualIntent ? value : null;
      }, 'the same first report must let both requests reach the editor');
      const view = snapshot.viewIntent, visual = snapshot.visualIntent;
      assert.equal(snapshot.text, text); assert.equal(snapshot.revision, revision);
      assert.equal(view.kind, 'document'); assert.equal(view.revision, revision); assert.equal(view.status, 'pending');
      assert.equal(visual.documentId, snapshot.documentId); assert.equal(visual.revision, revision);
      const requested = toolValue((await shown).result);
      assert.equal(requested.outcome, 'pending', 'requesting a passage does not claim that it was shown');
      assert.equal(requested.revision, revision); assert.equal(requested.view.id, view.id); assert.equal(requested.view.status, 'pending');

      const presented = await editBridge(f, 'document.view_ack', {expectedRevision: revision, viewId: view.id, status: 'presented'});
      assert.equal(presented.result.isError, undefined);
      const viewReceipt = toolValue(presented.result);
      assert.equal(viewReceipt.presented, true); assert.equal(viewReceipt.viewId, view.id);
      assert.equal(viewReceipt.documentId, snapshot.documentId); assert.equal(viewReceipt.revision, revision);
      assert.equal(doc.visualWaiter?.id, visual.id, 'the passage acknowledgment cannot complete the independent image request');
      const acknowledged = await editBridge(f, 'document.visual_ack', {expectedRevision: revision, visualId: visual.id,
        fact: {documentId: snapshot.documentId, revision, scope: visual.scope, outcome: 'ok',
          image: {mimeType: 'image/png', width: 1, height: 1, data: png}}});
      assert.equal(acknowledged.result.isError, undefined);
      const imageReceipt = toolValue(acknowledged.result);
      assert.equal(imageReceipt.visualId, visual.id); assert.equal(imageReceipt.documentId, snapshot.documentId);
      assert.equal(imageReceipt.revision, revision);
      const result = (await picture).result;
      assert.equal(result.isError, undefined); assert.equal(toolValue(result).outcome, 'ok');
      assert.equal(toolValue(result).revision, revision);
      assert.deepEqual(result.content.filter(item => item.type === 'image').map(item => item.data), [png]);

      const after = (await editBridge(f, 'document.sync')).result._meta.rapier.snapshot;
      assert.equal(after.documentId, snapshot.documentId); assert.equal(after.revision, revision); assert.equal(after.text, text);
      assert.equal(after.viewIntent.id, view.id); assert.equal(after.viewIntent.status, 'presented');
      assert.equal(after.visualIntent == null, true); assert.equal(doc.visualWaiter, null);
      assert.equal(env.__instances.size, 1, 'startup requests keep the original draft');
    } finally {
      if (doc.visualWaiter) doc.visualWaiter.wait.finish({...doc.visualWaiter.request, outcome: 'refused', reason: 'cancelled'});
      await Promise.allSettled([shown, picture]);
    }
  });
}

test('headless passage calls on a fresh Apps draft never wait for first presence', async t => {
  const f = await opened(), {env, doc, document, revision} = f, next = doc.changes.next.bind(doc.changes);
  let waits = 0;
  t.mock.method(doc.changes, 'next', (...args) => {waits++; return next(...args);});
  for (const send of [modernRpc, rpc]) {
    const body = await call(send, env, 'show', {document, target: 'passage', text: 'Keep this paragraph.',
      operation_id: operationId('aq4-headless-passage')});
    assert.equal(body.result.isError, true); assert.equal(toolValue(body.result).reason, 'editor_unavailable');
  }
  assert.equal(waits, 0, 'an earlier Apps open cannot lend its startup grace to a headless call');
  const head = doc.ctx.storage.kv.get('head'), state = doc.readState(head);
  assert.equal(head.viewIntent, null); assert.equal(head.visualIntent == null, true);
  assert.equal(state.text, text); assert.equal(state.revision, revision); assert.equal(env.__instances.size, 1);
});

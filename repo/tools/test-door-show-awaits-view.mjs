// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {appsRpc, rpc, stubRuntime, editorRpc, toolValue, workspaceAddress} from './witnesses/_hosted-lib.mjs';

const text = '# Plan\n\nFirst line.\n\nSecond line.\n';
const HOSTS = {chatgpt: {'user-agent': 'openai-mcp/1.0.0'}, claude: {'user-agent': 'Claude-User/1.0'}};
let host = HOSTS.chatgpt;
const call = (send, env, name, args) => send(env, 'tools/call', {name, arguments: args}, host);

async function opened(send) {
  const env = stubRuntime({FIXTURE_KIND: 'anonymous'});
  const body = await call(send, env, 'open', {text, filename: 'show-awaits.md'});
  assert.equal(body.result?.isError, undefined);
  const value = toolValue(body.result);
  return {env, document: value.document, revision: value.revision, key: body.result._meta?.rapier?.editorKey,
    doc: env.__instances.get(workspaceAddress(env, value.document))};
}
const editBridge = (f, name, args = {}) => editorRpc(f.env, 'tools/call', {
  name, arguments: {document: f.document, editorKey: f.key, ...args}, _meta: {'rapier/editorKey': f.key}});

for (const [label, headers] of Object.entries(HOSTS)) {
  for (const [target, args, place] of [
    ['document', {}, 'whole'],
    ['passage', {target: 'passage', text: 'Second line.'}, 'Second line.'],
    ['block', {target: 'block', heading: 'Plan'}, null],
  ]) test(label + ': show ' + target + ' with no view holds the reveal, and the view open shows takes it', async () => {
    host = headers;
    const f = await opened(appsRpc);
    const shown = await call(appsRpc, f.env, 'show', {document: f.document, ...args});
    assert.equal(shown.result.isError, undefined, JSON.stringify(toolValue(shown.result)));
    const value = toolValue(shown.result);
    assert.equal(value.outcome, 'pending');
    assert.equal(value.view.status, 'pending');
    assert.equal(value.view.awaiting, 'view');
    assert.match(value.hint, /open \{document\}/);

    const reopened = await call(appsRpc, f.env, 'open', {document: f.document});
    assert.equal(reopened.result.isError, undefined);

    const snapshot = (await editBridge(f, 'document.sync')).result._meta.rapier.snapshot;
    assert.equal(snapshot.viewIntent.status, 'pending');
    assert.equal(snapshot.viewIntent.id, value.view.id);
    assert.equal(snapshot.viewIntent.kind, 'document');
    if (place === 'whole') assert.deepEqual([snapshot.viewIntent.start, snapshot.viewIntent.end], [0, snapshot.text.length]);
    else if (place) assert.equal(snapshot.text.slice(snapshot.viewIntent.start, snapshot.viewIntent.end), place);
    else assert.ok(snapshot.viewIntent.end > snapshot.viewIntent.start);
    const acknowledged = await editBridge(f, 'document.view_ack', {expectedRevision: f.revision, viewId: snapshot.viewIntent.id, status: 'presented'});
    assert.equal(toolValue(acknowledged.result).presented, true);
    assert.equal(f.doc.ctx.storage.kv.get('head').viewIntent.status, 'presented');
  });

  test(label + ': show view with no view holds the switch, and the attached view presents it', async () => {
    host = headers;
    const f = await opened(appsRpc);
    const shown = await call(appsRpc, f.env, 'show', {document: f.document, target: 'view', view: 'source'});
    assert.equal(shown.result.isError, undefined, JSON.stringify(toolValue(shown.result)));
    const value = toolValue(shown.result);
    assert.equal(value.outcome, 'pending');
    assert.equal(value.view.awaiting, 'view');
    assert.match(value.hint, /open \{document\}/);
    await call(appsRpc, f.env, 'open', {document: f.document});
    const snapshot = (await editBridge(f, 'document.sync')).result._meta.rapier.snapshot;
    assert.equal(snapshot.viewIntent.kind, 'mode');
    assert.equal(snapshot.viewIntent.view, 'source');
    const report = (sequence, view) => editBridge(f, 'document.human_context', {expectedRevision: f.revision,
      contextId: 'held-view', sequence, visible: true, editing: false, view});
    await report(1, 'formatted');
    assert.equal(f.doc.ctx.storage.kv.get('head').viewIntent.status, 'pending');
    await report(2, 'source');
    assert.equal(f.doc.ctx.storage.kv.get('head').viewIntent.status, 'presented');
  });
}

test('a second held show replaces the first', async () => {
  host = HOSTS.chatgpt;
  const f = await opened(appsRpc);
  const first = toolValue((await call(appsRpc, f.env, 'show', {document: f.document, target: 'passage', text: 'First line.'})).result);
  const second = await call(appsRpc, f.env, 'show', {document: f.document, target: 'passage', text: 'Second line.'});
  assert.equal(second.result.isError, undefined);
  assert.notEqual(toolValue(second.result).view.id, first.view.id);
  assert.equal(f.doc.ctx.storage.kv.get('head').viewIntent.id, toolValue(second.result).view.id);
});

test('a host without Rapier\'s view still hears that no editor is open', async () => {
  host = HOSTS.claude;
  const f = await opened(rpc);
  const shown = await call(rpc, f.env, 'show', {document: f.document, target: 'passage', text: 'Second line.'});
  assert.equal(shown.result.isError, true);
  assert.equal(toolValue(shown.result).reason, 'editor_unavailable');
});

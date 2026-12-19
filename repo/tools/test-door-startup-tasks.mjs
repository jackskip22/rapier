// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {RapierDocument} from '../mcp/worker.mjs';
import {stubRuntime, modernAppsRpc, modernRpc, editorRpc, toolValue, operationId,
  workspaceAddress, FAULT_BEFORE} from './witnesses/_hosted-lib.mjs';

const taskOptions = {capabilities: {extensions: {'io.modelcontextprotocol/tasks': {}}}};
const source = '# AQ4 task draft\n\nKeep this exact paragraph.\n';
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const call = (send, env, name, args, options) => send(env, 'tools/call', {name, arguments: args}, options);

async function until(read, label, timeout = 1200) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = await read();
    if (value) return value;
    await delay(10);
  }
  assert.fail(label);
}

async function opened(send = modernAppsRpc) {
  const env = stubRuntime({FIXTURE_KIND: 'anonymous'});
  const body = await call(send, env, 'open', {text: source, filename: 'aq4-task.md'});
  assert.equal(body.error, undefined);
  assert.equal(body.result?.isError, undefined);
  const {document, revision} = toolValue(body.result);
  const doc = env.__instances.get(workspaceAddress(env, document));
  assert.ok(doc);
  return {env, doc, document, revision, key: body.result._meta?.rapier?.editorKey};
}

const editor = (f, name, args = {}) => editorRpc(f.env, 'tools/call', {
  name, arguments: {document: f.document, editorKey: f.key, ...args},
  _meta: {'rapier/editorKey': f.key},
});

async function imageTask(t, f, send = modernAppsRpc) {
  const body = await call(send, f.env, 'read', {document: f.document, as: 'image',
    operation_id: operationId('aq4-startup-task')}, taskOptions);
  assert.equal(body.error, undefined);
  assert.equal(body.result?.resultType, 'task', 'the request uses the actual Tasks transport');
  const taskId = body.result.taskId;
  t.after(async () => {
    const canceled = await send(f.env, 'tasks/cancel', {taskId}, taskOptions);
    assert.equal(canceled.error, undefined, 'cleanup cancels any remaining task through HTTP');
  });
  return {taskId, send};
}

async function completed(f, task) {
  const row = await until(async () => {
    const body = await task.send(f.env, 'tasks/get', {taskId: task.taskId}, taskOptions);
    assert.equal(body.error, undefined);
    assert.equal(body.result?.resultType, 'complete');
    return body.result.status === 'working' ? null : body.result;
  }, 'the image task never settled', 4500);
  assert.equal(row.status, 'completed', 'tool refusals remain completed tasks with a tool receipt');
  assert.equal(row.error, undefined);
  assert.ok(row.result);
  return row.result;
}

function unchanged(f) {
  const head = f.doc.ctx.storage.kv.get('head'), state = f.doc.readState(head);
  assert.equal(state.text, source);
  assert.equal(state.revision, f.revision);
  assert.equal(head.revision, f.revision);
  assert.equal(f.env.__instances.size, 1, 'a task neither opens nor writes a replacement draft');
}

test('an Apps image task waits for first presence and delivers the original draft PNG and revision', async t => {
  const f = await opened();
  assert.ok(f.key, 'open grants the private editor transport to the simulated host');
  const before = f.doc.ctx.storage.dump(), task = await imageTask(t, f);
  await until(() => f.doc.changes.size, 'the Apps task refused before the first editor report');
  assert.equal(f.doc.visualWaiter, null);
  assert.deepEqual(f.doc.ctx.storage.dump(), before, 'waiting has not published an intent or edited the draft');
  const working = await modernAppsRpc(f.env, 'tasks/get', {taskId: task.taskId}, taskOptions);
  assert.equal(working.result?.status, 'working');
  assert.equal(working.result?.result, undefined, 'a pending task has delivered no image');

  const report = await editor(f, 'document.human_context', {expectedRevision: f.revision,
    contextId: 'aq4-task-widget', sequence: 1, visible: true, editing: false});
  assert.equal(report.result?.isError, undefined);
  const intent = await until(async () => (await editor(f, 'document.sync')).result?._meta?.rapier?.snapshot?.visualIntent,
    'the reporting editor received no visual request');
  assert.equal(intent.revision, f.revision);
  assert.equal(intent.documentId, f.doc.ctx.storage.kv.get('head').documentId);
  const acknowledged = await editor(f, 'document.visual_ack', {expectedRevision: f.revision, visualId: intent.id,
    fact: {documentId: intent.documentId, revision: f.revision, scope: intent.scope, outcome: 'ok',
      image: {mimeType: 'image/png', width: 1, height: 1, data: png}}});
  assert.equal(acknowledged.result?.isError, undefined);

  const result = await completed(f, task), receipt = toolValue(result);
  assert.equal(result.isError, undefined);
  assert.equal(receipt.outcome, 'ok');
  assert.equal(receipt.revision, f.revision);
  assert.equal(result.content.find(item => item.type === 'image')?.data, png);
  assert.equal(f.doc.visualWaiter, null);
  unchanged(f);
});

test('a headless task on a fresh Apps document bypasses the startup grace', async t => {
  const f = await opened(), next = f.doc.changes.next.bind(f.doc.changes);
  let waits = 0;
  t.mock.method(f.doc.changes, 'next', (...args) => {waits++; return next(...args);});
  const result = await completed(f, await imageTask(t, f, modernRpc));
  assert.equal(result.isError, true);
  assert.equal(toolValue(result).reason, 'editor_unavailable');
  assert.equal(result.content.some(item => item.type === 'image'), false);
  assert.equal(waits, 0, 'the task cannot borrow a previous call\'s Apps declaration');
  unchanged(f);
});

test('an Apps task with no surface keeps the same-draft recovery of a direct Apps call', async t => {
  const direct = await opened(modernRpc);
  const directBody = await call(modernAppsRpc, direct.env, 'read', {document: direct.document, as: 'image'});
  const directReceipt = toolValue(directBody.result);
  assert.equal(directBody.result?.isError, true);
  assert.equal(directReceipt.recovery, 'editor_not_ready');

  const f = await opened(), result = await completed(f, await imageTask(t, f)), receipt = toolValue(result);
  assert.equal(result.isError, true);
  assert.equal(receipt.reason, 'editor_unavailable');
  assert.equal(receipt.recovery, 'editor_not_ready');
  assert.equal(receipt.hint, directReceipt.hint, 'stored task completion retains the same actionable recovery as Apps');
  assert.equal(result.content.some(item => item.type === 'image' || item.type === 'resource_link'), false);
  assert.equal(result._meta?.rapier?.editorKey, undefined);
  assert.equal(result._meta?.rapier?.snapshot, undefined);
  assert.equal(f.doc.visualWaiter, null);
  unchanged(f);
  unchanged(direct);
});

test('a restarted Apps task recovers a committed no-surface refusal without another document operation', async t => {
  const f = await opened(), task = await imageTask(t, f);
  await until(() => f.doc.changes.size, 'the Apps task never entered its first-report wait');
  const [address, oldTask] = [...f.env.__protocolInstances].find(([, owner]) => owner.ctx.storage.kv.get('task'));
  const running = oldTask.taskLifetime.running.promise;
  Object.assign(oldTask.ctx.storage.fault, {failAt: FAULT_BEFORE, once: true});
  await assert.rejects(running, error => error?.code === 'WORKSPACE_UNAVAILABLE');
  assert.equal(oldTask.ctx.storage.fault.fired, true);
  const record = oldTask.ctx.storage.kv.get('task');
  assert.equal(record.status, 'working');
  assert.equal(record.resultParts, undefined, 'the task did not checkpoint a terminal receipt');
  const head = f.doc.ctx.storage.kv.get('head');
  const retained = f.doc.readTaskResult({task: record.input.task, capabilityHash: head.capabilityHash}, head);
  assert.equal(retained?.isError, true, 'the document retained an actual refusal before the task checkpoint failed');
  assert.ok(['editor_not_present', 'editor_unavailable'].includes(retained.structuredContent.reason));
  assert.equal(retained.content.some(item => item.type === 'image'), false);
  assert.equal(head.visualIntent == null, true);
  assert.equal(f.doc.visualWaiter, null);

  const before = f.doc.ctx.storage.dump(), operations = [], operate = f.doc.operate.bind(f.doc);
  t.mock.method(f.doc, 'operate', (...args) => {operations.push(args[0].operation); return operate(...args);});
  f.env.__protocolInstances.set(address, new RapierDocument(oldTask.ctx, f.env));
  const result = await completed(f, task), receipt = toolValue(result);
  assert.equal(result.isError, true);
  assert.equal(receipt.reason, retained.structuredContent.reason, 'recovery preserves the retained public refusal');
  assert.equal(receipt.recovery, 'editor_not_ready');
  assert.ok(receipt.hint.includes('open {document}'), 'the next call resumes the existing draft through its document selector');
  assert.doesNotMatch(receipt.hint, /_meta|toolResponseMetadata|open a new workspace from an exported copy/i);
  assert.equal(receipt.editor_url, undefined, 'recovery does not invent a browser link');
  assert.equal(result.content.some(item => item.type === 'image' || item.type === 'resource_link'), false);
  assert.deepEqual(operations, [], 'task recovery does not repeat a document read, write or open');
  assert.deepEqual(f.doc.ctx.storage.dump(), before, 'collecting the retained refusal writes no document state or intent');
  assert.equal(f.doc.visualWaiter, null);
  unchanged(f);
});

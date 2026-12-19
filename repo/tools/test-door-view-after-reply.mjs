// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {stubRuntime, appsRpc, editorRpc, toolValue} from './witnesses/_hosted-lib.mjs';

const CHATGPT = {'User-Agent': 'openai-mcp/1.0.0'};
const call = async (env, name, args, headers = CHATGPT) => {
  const body = await appsRpc(env, 'tools/call', {name, arguments: args}, headers);
  return {value: toolValue(body.result), text: body.result.content.map(part => part.text || '').join('\n'), result: body.result};
};
const live = () => stubRuntime({DOOR_KEEPS_NOTHING: '1', HOST_TOOLS_LISTING: 'all', DOOR_PAGE_CUSTODY: '0', DOOR_GOVERNOR: 'off'});

test('in ChatGPT, before the view has reported, open, a state read and a reopen say the view shows when the reply ends', async () => {
  const env = live();
  const opened = await call(env, 'open', {text: '# Smoke\n\nAlpha.\n', filename: 'smoke.md'});
  assert.equal(opened.value.outcome, 'created');
  assert.deepEqual(opened.value.presentation, {status: 'after_reply'});
  assert.match(opened.value.message, /In ChatGPT, Rapier's view shows it in the chat when this reply ends/);
  for (const answer of [opened.text, JSON.stringify(opened.value)]) {
    assert.doesNotMatch(answer, /editor_open|acknowledged|unavailable|not confirmed|failed/, 'nothing reads as a failure');
  }
  const {document} = opened.value;
  const state = await call(env, 'read', {document, state: true});
  assert.equal(state.value.capabilities.editor, 'after_reply');
  assert.match(state.value.view_note, /when this reply ends/);
  const edited = await call(env, 'edit', {document, revision: 0, changes: [{old: 'Alpha.', new: 'Beta.'}]});
  assert.equal(edited.value.outcome, 'applied', 'edit works before the view exists');
  assert.match((await call(env, 'read', {document})).value.text, /Beta\./, 'read works before the view exists');
  const reopened = await call(env, 'open', {document});
  assert.equal(reopened.value.outcome, 'resumed');
  assert.deepEqual(reopened.value.presentation, {status: 'after_reply'});
  assert.doesNotMatch(reopened.text, /editor_open|acknowledged/);
  const md = await call(env, 'export', {document, format: 'markdown'});
  assert.notEqual(md.value.outcome, 'refused', 'a Markdown export needs no view: ' + JSON.stringify(md.value).slice(0, 200));
});

test('once the view reports, ChatGPT hears an attached editor, and PDF still needs it as before', async () => {
  const env = live();
  const opened = await call(env, 'open', {text: '# Smoke\n\nAlpha.\n', filename: 'smoke.md'});
  const {document} = opened.value, key = opened.result._meta.rapier.editorKey;
  const pdfBefore = await call(env, 'export', {document, format: 'pdf'});
  assert.equal(pdfBefore.value.reason, 'editor_unavailable', 'PDF answers as it did: ' + JSON.stringify(pdfBefore.value).slice(0, 200));
  const report = await editorRpc(env, 'tools/call', {name: 'document.human_context', arguments: {document, editorKey: key, expectedRevision: 0,
    contextId: 'view-1', sequence: 1, visible: true, editing: false, view: 'formatted'}, _meta: {'rapier/editorKey': key}});
  assert.equal(report.result.isError, undefined);
  assert.equal((await call(env, 'read', {document, state: true})).value.capabilities.editor, 'attached');
  const reopened = await call(env, 'open', {document});
  assert.equal(reopened.value.editor_open, true);
  assert.deepEqual(reopened.value.presentation, {status: 'requested', acknowledged: false});
});

test('other hosts hear what they did before', async () => {
  const env = live();
  const opened = await call(env, 'open', {text: '# Smoke\n', filename: 'smoke.md'}, {});
  assert.equal(opened.value.editor_open, false);
  assert.deepEqual(opened.value.presentation, {status: 'requested', acknowledged: false});
  assert.equal((await call(env, 'read', {document: opened.value.document, state: true}, {})).value.capabilities.editor, 'unavailable');
});

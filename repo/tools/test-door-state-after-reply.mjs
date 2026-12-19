import test from 'node:test';
import assert from 'node:assert/strict';
import {stubRuntime, appsRpc, editorRpc, toolValue} from './witnesses/_hosted-lib.mjs';

const CHATGPT = {'User-Agent': 'openai-mcp/1.0.0'};
const call = async (env, name, args, headers = CHATGPT) => {
  const body = await appsRpc(env, 'tools/call', {name, arguments: args}, headers);
  return {value: toolValue(body.result), text: body.result.content.map(part => part.text || '').join('\n'), result: body.result};
};
const live = () => stubRuntime({DOOR_KEEPS_NOTHING: '1', HOST_TOOLS_LISTING: 'all', DOOR_PAGE_CUSTODY: '0', DOOR_GOVERNOR: 'off'});

test('in ChatGPT, before any view report, a state read has no unavailable in paint and names the paint renderer after_reply', async () => {
  for (const env of [live(), stubRuntime()]) {
    const opened = await call(env, 'open', {text: '# Smoke\n\nAlpha.\n', filename: 'smoke.md'});
    const state = await call(env, 'read', {document: opened.value.document, state: true});
    assert.equal(state.value.capabilities.editor, 'after_reply');
    assert.equal(state.value.paint.renderer.status, 'after_reply');
    assert.equal(state.value.paint.renderer.water, 'unprobed');
    assert.doesNotMatch(JSON.stringify(state.value.paint), /unavailable/);
    const serialized = JSON.parse(state.result.content[0].text);
    assert.equal(serialized.paint.renderer.status, 'after_reply');
    assert.doesNotMatch(JSON.stringify(serialized.paint), /unavailable/);
  }
});

test('once the view reports, the paint part in ChatGPT answers as today', async () => {
  const chatgptEnv = live(), otherEnv = live();
  const chatgptOpened = await call(chatgptEnv, 'open', {text: '# Smoke\n\nAlpha.\n', filename: 'smoke.md'});
  const otherOpened = await call(otherEnv, 'open', {text: '# Smoke\n\nAlpha.\n', filename: 'smoke.md'}, {});
  for (const [env, opened] of [[chatgptEnv, chatgptOpened], [otherEnv, otherOpened]]) {
    const key = opened.result._meta.rapier.editorKey;
    const report = await editorRpc(env, 'tools/call', {name: 'document.human_context', arguments: {document: opened.value.document,
      editorKey: key, expectedRevision: 0, contextId: 'view-1', sequence: 1, visible: true, editing: false, view: 'formatted'},
      _meta: {'rapier/editorKey': key}});
    assert.equal(report.result.isError, undefined);
  }
  const chatgptState = await call(chatgptEnv, 'read', {document: chatgptOpened.value.document, state: true});
  const otherState = await call(otherEnv, 'read', {document: otherOpened.value.document, state: true}, {});
  assert.equal(chatgptState.value.capabilities.editor, 'attached');
  assert.deepEqual(chatgptState.value.paint.renderer, {status: 'attached', water: 'unprobed'});
  assert.deepEqual(chatgptState.value.paint, otherState.value.paint);
});

test('other hosts answer a state read as today', async () => {
  for (const headers of [{}, {'User-Agent': 'Claude-User'}]) {
    const env = live();
    const opened = await call(env, 'open', {text: '# Smoke\n\nAlpha.\n', filename: 'smoke.md'}, headers);
    const state = await call(env, 'read', {document: opened.value.document, state: true}, headers);
    assert.equal(state.value.capabilities.editor, 'unavailable');
    assert.deepEqual(state.value.paint.renderer, {status: 'unavailable', water: 'unprobed'});
  }
});

// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {stubRuntime, appsRpc, rpc, toolValue} from './witnesses/_hosted-lib.mjs';
import {mcpDescriptors, publishedSchema, UI_RESOURCE} from '../agent/catalog.mjs';

test('open is listed to ChatGPT with fileParams ["file"], and its file takes ChatGPT\'s file object', () => {
  const open = mcpDescriptors({uiResource: UI_RESOURCE}).find(tool => tool.name === 'open');
  assert.deepEqual(open._meta['openai/fileParams'], ['file']);
  const file = publishedSchema(open.inputSchema).properties.file;
  for (const key of ['file_id', 'name', 'resourceUri']) assert.ok(file.properties[key], key);
});

test('a ChatGPT file opens as a host file the view reads, and nothing is fetched by the Door', async () => {
  const env = stubRuntime();
  let fetched = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (...args) => { fetched++; return realFetch(...args); };
  try {
    const file = {file_id: 'file_abc123', download_url: 'https://files.oaiusercontent.com/file_abc123', mime_type: 'text/markdown', file_name: 'Plan.md'};
    const body = await appsRpc(env, 'tools/call', {name: 'open', arguments: {file, operation_id: 'chat-file-1'}});
    const value = toolValue(body.result);
    assert.equal(value.outcome, 'created', JSON.stringify(value).slice(0, 300));
    assert.deepEqual(body.result._meta.rapier.hostFile, {name: 'Plan.md', resourceUri: 'openai-file:file_abc123'});
    assert.equal(body.result._meta.rapier.fileHydration.status, 'pending');
    assert.equal(fetched, 0, 'the Door reads no file');
  } finally { globalThis.fetch = realFetch; }
  const bad = toolValue((await rpc(env, 'tools/call', {name: 'open', arguments: {file: {file_id: '../x', file_name: 'a.md'}, operation_id: 'chat-file-2'}})).result);
  assert.notEqual(bad.outcome, 'created');
});

test('a file with neither a resource nor a file_id is refused with what open takes', async () => {
  const env = stubRuntime();
  for (const file of [{name: 'a.md'}, {file_name: 'a.md'}, {}]) {
    const refused = toolValue((await appsRpc(env, 'tools/call', {name: 'open', arguments: {file, operation_id: 'bad-' + Object.keys(file).join('')}})).result);
    assert.notEqual(refused.outcome, 'created', JSON.stringify(file));
  }
});

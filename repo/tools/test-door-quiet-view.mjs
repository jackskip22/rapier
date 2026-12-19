import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {RapierDocument} from '../mcp/worker.mjs';
import {stubRuntime} from './witnesses/_hosted-lib.mjs';

const source = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8');

test('the edge answers a quiet view\'s minute check without waking its document, and the view hears the answer', () => {
  const pairs = [];
  globalThis.WebSocketRequestResponsePair = class { constructor(request, response) { this.request = request; this.response = response; } };
  try {
    const ctx = {storage: {kv: {get() {}, put() {}, delete() {}}}, setWebSocketAutoResponse: pair => pairs.push(pair)};
    new RapierDocument(ctx, stubRuntime());
  } finally { delete globalThis.WebSocketRequestResponsePair; }
  assert.equal(pairs.length, 1);
  assert.equal(pairs[0].request, JSON.stringify({type: 'check'}));
  assert.equal(JSON.parse(pairs[0].response).type, 'alive');
  assert.match(source('editor/live-session.mjs'), /packet\(\{type: 'check'\}\)/);
  assert.match(source('editor/live-session.mjs'), /message\.type === 'alive'\) \{ emit\(\{type: 'alive'\}\)/);
  assert.match(source('editor/live.js'), /value\.type === 'alive'\) \{ document\.dispatchEvent\(new CustomEvent\('rapier:live-alive'\)\)/);
  assert.match(source('agent/apps.js'), /addEventListener\('rapier:live-alive', \(\) => \{ checkSentAt = 0; \}/);
});

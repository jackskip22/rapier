// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {stubRuntime, appsCall, appsRpc, toolValue} from './witnesses/_hosted-lib.mjs';

const FEEDBACK_LINE = / If Rapier failed the request, tell us with feedback\.$/;
const sentences = hint => hint.replace(FEEDBACK_LINE, '').replace(/"[^"]*"/g, '""').split(/\.(?:\s|$)/).filter(Boolean).length;

test('an editor_url passed as document reopens the person\'s document on a signed-in connection', async () => {
  const env = stubRuntime({FIXTURE_KIND: 'oauth'});
  const made = await appsCall(env, 'open', {text: '# Kept\n\nThe person\'s words.\n', filename: 'kept.md'});
  const reopened = await appsCall(env, 'open', {document: made.editor_url});
  assert.equal(reopened.outcome, 'resumed', JSON.stringify(reopened).slice(0, 300));
  assert.equal(reopened.document.slice(0, 26), made.document.slice(0, 26));
});

test('signed out, an editor link says in one sentence to connect Rapier here, with the sign-in offered', async () => {
  const env = stubRuntime();
  const made = await appsCall(env, 'open', {text: '# Mine\n', filename: 'mine.md'});
  for (const args of [{document: made.editor_url}, {url: made.editor_url}]) {
    const body = await appsRpc(env, 'tools/call', {name: 'open', arguments: {...args, operation_id: 'link-' + Object.keys(args)[0]}});
    const value = toolValue(body.result);
    assert.equal(value.reason, 'document_unavailable');
    assert.match(value.hint, /a browser editor link gives this chat no access to its document, while open \{document\} with the private value from open does, and so does pairing that editor with show \{target:"pair", code\}\./);
    assert.equal(sentences(value.hint), 1, value.hint);
    assert.ok(body.result._meta?.['mcp/www_authenticate']?.length, 'the host is offered the sign-in');
  }
});

test('a document this chat cannot reach names the next call in one sentence, never "the chat that opened it"', async () => {
  const env = stubRuntime({FIXTURE_KIND: 'oauth'});
  const made = await appsCall(env, 'open', {text: '# Ours\n', filename: 'ours.md'});
  env.FIXTURE_KIND = 'anonymous';
  for (const name of ['open', 'read']) {
    const body = await appsRpc(env, 'tools/call', {name, arguments: {document: made.document, operation_id: 'gone-' + name}});
    const value = toolValue(body.result);
    assert.equal(value.reason, 'document_unavailable', name);
    assert.doesNotMatch(value.hint, /return to the chat/);
    assert.match(value.hint, /This document is no longer on Rapier\b|gives this chat no access|opening by name needs this host's Rapier connection/);
    assert.doesNotMatch(value.hint, /latest text you have/);
    assert.equal(sentences(value.hint), 1, value.hint);
    assert.ok(body.result._meta?.['mcp/www_authenticate']?.length, name + ': the sign-in is offered');
  }
});

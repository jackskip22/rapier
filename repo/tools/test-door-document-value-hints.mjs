import test from 'node:test';
import assert from 'node:assert/strict';
import {stubRuntime, appsRpc, toolValue} from './witnesses/_hosted-lib.mjs';

async function door() {
  const env = stubRuntime({});
  const call = async (name, args) => toolValue((await appsRpc(env, 'tools/call', {name, arguments: args})).result);
  const opened = await call('open', {filename: 'probe.md', text: '# Probe\n'});
  return {call, document: opened.document, link: opened.editor_url};
}

test('editor_url inside a Markdown link is named as a browser link', async () => {
  const {call, link} = await door();
  assert.ok(link, 'open returns editor_url');
  const refused = await call('read', {document: '[probe](' + link + ')'});
  assert.equal(refused.code, 'INVALID_DOCUMENT');
  assert.match(refused.hint, /browser link or page id is not a document id/, refused.hint);
});

test('a value changed in case is named as changed', async () => {
  const {call, document} = await door();
  const refused = await call('read', {document: document.toUpperCase()});
  assert.equal(refused.code, 'INVALID_DOCUMENT');
  assert.match(refused.hint, /cut or changed/, refused.hint);
});

test('a cut value is told to pass all of it, with no length a longer value would contradict', async () => {
  const {call, document} = await door();
  const refused = await call('read', {document: document.slice(0, -3)});
  assert.equal(refused.code, 'INVALID_DOCUMENT');
  assert.match(refused.hint, /cut or changed/);
  assert.doesNotMatch(refused.hint, /\b43\b/, refused.hint);
  assert.match(refused.hint, /all of it/, refused.hint);
});

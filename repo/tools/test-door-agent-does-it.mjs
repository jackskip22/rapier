// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {shims, workspace, attachPage, reattach, TEXT} from './witnesses/door-custody.mjs';
import {stubRuntime, appsCall, call} from './witnesses/_hosted-lib.mjs';

const ERRAND = /\b(?:ask|tell) (?:the person|them)\b|\bbring (?:it|the page) to the front\b|\bkeep it on screen\b|\bopen it fullscreen\b|\b(?:otherwise|then) share editor_url\b|\bask the person to open\b/i;
const noErrand = (value, label) => assert.doesNotMatch(String(value?.hint ?? value?.next ?? ''), ERRAND, label + ': ' + (value?.hint ?? value?.next));

let restore;
test.before(() => { restore = shims(); });
test.after(() => restore());

test('ChatGPT, a new message after the view closed: the answer names open {document}, the agent opens it, the edit lands', async () => {
  const w = await workspace({custody: true, text: TEXT});
  let page = await attachPage(w);
  page.socket.client.close(1006, 'gone'); await w.owner.webSocketClose(page.socket.server);
  const closed = await w.agent('read', {document: w.document});
  assert.equal(closed.reason, 'page_closed');
  noErrand(closed, 'closed read');
  assert.match(closed.hint, /call open \{document\}/);
  const reopened = await w.agent('open', {document: w.document});
  assert.ok(['resumed', 'ok'].includes(reopened.outcome), JSON.stringify(reopened).slice(0, 200));
  await reattach(w, page);
  const edited = await w.agent('edit', {document: w.document, revision: page.door.state.revision, changes: [{old: 'The opening line.', new: 'The opening line, edited by the agent alone.'}]});
  assert.equal(edited.outcome, 'applied', JSON.stringify(edited).slice(0, 200));
  assert.match(page.door.state.text, /edited by the agent alone/);
});

test('with no editor, show, a paint and the editor answers name the agent\'s own call, in hosts with and without a view', async () => {
  const env = stubRuntime();
  for (const send of [appsCall, call]) {
    const made = await send(env, 'open', {text: '# Plan\n\nAlpha.\n', filename: 'plan.md'});
    noErrand(await send(env, 'show', {document: made.document, target: 'passage', text: 'Alpha.'}), send.name + ' show');
    noErrand(await send(env, 'read', {document: made.document, as: 'image'}), send.name + ' read image');
    noErrand(await send(env, 'export', {document: made.document, format: 'pdf'}), send.name + ' export pdf');
  }
});

test('agent access turned off says what cannot happen, and a drawing open in Draw is waited for, with no errand', async () => {
  const {stubRuntime, appsCall} = await import('./witnesses/_hosted-lib.mjs');
  const {HINTS} = await import('../agent/kernel.mjs');
  const env = stubRuntime();
  const made = await appsCall(env, 'open', {text: '# Mine\n', filename: 'mine.md'});
  for (const owner of env.__instances.values()) {
    const head = owner.ctx.storage.kv.get('head');
    if (head?.capabilityHash) owner.ctx.storage.kv.put('head', {...head, agentAccess: false});
  }
  for (const tool of ['read', 'open']) {
    const refused = await appsCall(env, tool, {document: made.document});
    assert.equal(refused.reason, 'document_unavailable', tool);
    noErrand(refused, tool + ' with agent access off');
    assert.match(refused.hint, /turned off agent access to it, so it cannot be read or changed from this chat/);
  }
  assert.doesNotMatch(HINTS.draw_session_open, ERRAND);
  assert.match(HINTS.draw_session_open, /read \{document, after_revision, wait_ms\}/);
});

test('signed out, a link, a name or a document this chat cannot reach says what Rapier offers, never a sign-in errand or a remake', async () => {
  const {stubRuntime, appsCall, appsRpc, toolValue} = await import('./witnesses/_hosted-lib.mjs');
  const env = stubRuntime();
  const made = await appsCall(env, 'open', {text: '# Mine\n', filename: 'mine.md'});
  const signedIn = stubRuntime({FIXTURE_KIND: 'oauth'});
  const theirs = await appsCall(signedIn, 'open', {text: '# Theirs\n', filename: 'theirs.md'});
  signedIn.FIXTURE_KIND = 'anonymous';
  for (const [target, args] of [[env, {url: made.editor_url}], [env, {name: 'mine.md'}], [signedIn, {document: theirs.document}]]) {
    const body = await appsRpc(target, 'tools/call', {name: 'open', arguments: {...args, operation_id: 'signin-' + Object.keys(args)[0]}});
    const value = toolValue(body.result);
    assert.equal(value.reason, 'document_unavailable', JSON.stringify(args));
    assert.doesNotMatch(value.hint, /\bsign in\b|connect Rapier|ask the person/i, value.hint);
    assert.match(value.hint, /This document is no longer on Rapier\b|gives this chat no access|opening by name needs this host's Rapier connection/);
    assert.doesNotMatch(value.hint, /latest text you have/);
    assert.ok(body.result._meta?.['mcp/www_authenticate']?.length, 'ChatGPT still offers its own connect');
  }
});

test('another device, a new message: the agent continues from the words in its context and the edit lands', async () => {
  const w = await workspace({custody: true, text: TEXT});
  const page = await attachPage(w);
  const typed = await w.agent('edit', {document: w.document, revision: 0, changes: [{old: 'The opening line.', new: 'The opening line, typed on the phone.'}]});
  assert.equal(typed.outcome, 'applied');
  const words = page.door.state.text, filename = page.door.state.filename;
  page.socket.client.close(1006, 'gone'); await w.owner.webSocketClose(page.socket.server);
  const closed = await w.agent('read', {document: w.document});
  assert.equal(closed.reason, 'page_closed');
  noErrand(closed, 'closed read on device 2');
  assert.match(closed.hint, /call open \{document\}/);
  assert.doesNotMatch(closed.hint, /latest text you have/);
  const continued = await w.agent('open', {text: words, filename});
  assert.equal(continued.outcome, 'created', JSON.stringify(continued).slice(0, 200));
  const edited = await w.agent('edit', {document: continued.document, revision: continued.revision, changes: [{old: 'typed on the phone', new: 'typed on the phone, finished on the laptop'}]});
  assert.equal(edited.outcome, 'applied', JSON.stringify(edited).slice(0, 200));
  assert.match((await w.agent('read', {document: continued.document})).text, /finished on the laptop/);
});

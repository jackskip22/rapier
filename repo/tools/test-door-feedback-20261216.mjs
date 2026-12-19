// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {handleMcp} from '../mcp/worker.mjs';
import {configureHostedExportRenderer} from '../mcp/render-export.mjs';
import {openArchive} from '../images/archive.mjs';
import {stubRuntime, appsCall, call} from './witnesses/_hosted-lib.mjs';

configureHostedExportRenderer();
const FEEDBACK_LINE = / If Rapier failed the request, tell us with feedback\.$/;
const sentences = hint => hint.replace(FEEDBACK_LINE, '').replace(/"[^"]*"/g, '""').split(/\.(?:\s|$)/).filter(Boolean).length;

test('15 Dec: a Word file exported through the Door from text holding U+FFFE or U+FFFF is a package Word opens', async () => {
  const env = stubRuntime();
  const opened = await appsCall(env, 'open', {text: '# Plan\uFFFE\n\nStep one \uFFFF done.\n\n| a\uFFFE | b |\n|---|---|\n| c | d |\n', filename: 'plan.md'});
  assert.equal(opened.outcome, 'created');
  const exported = await appsCall(env, 'export', {document: opened.document, format: 'docx'});
  assert.equal(exported.outcome, 'ok', JSON.stringify(exported));
  const response = await handleMcp(new Request(exported.downloadUrl), env);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Content-Type'), 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  const archive = await openArchive(new Blob([await response.arrayBuffer()]));
  try {
    await archive.verify();
    for (const entry of archive.entries.filter(entry => /\.(xml|rels)$/.test(entry.name))) {
      const xml = new TextDecoder('utf-8', {fatal: true}).decode(await archive.read(entry.name));
      assert.doesNotMatch(xml, /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/, entry.name + ' holds a character XML forbids');
    }
  } finally {archive.close();}
});

test('OPEN_ARGUMENTS_CONFLICT after a create: open with document and text says edit {text}, and that edit replaces the text', async () => {
  const env = stubRuntime();
  const made = await call(env, 'open', {text: '# First\n', filename: 'first.md'});
  const conflict = await call(env, 'open', {document: made.document, text: '# Second\n', filename: 'first.md'});
  assert.equal(conflict.reason, 'open_arguments_conflict');
  assert.match(conflict.hint, /^Call edit \{document, revision, changes:\[\{text\}\]\}/);
  assert.equal(sentences(conflict.hint), 1, conflict.hint);
  const edited = await call(env, 'edit', {document: made.document, revision: made.revision, changes: [{text: '# Second\n'}]});
  assert.equal(edited.outcome, 'applied', JSON.stringify(edited));
  assert.equal((await call(env, 'read', {document: made.document})).text, '# Second\n');
});

test('cursor_options_conflict: the next page asked with the same heading continues, a different heading is told what to call', async () => {
  const env = stubRuntime();
  const body = Array.from({length: 3000}, (_, i) => `Line ${i} with enough words to fill several pages of a read.`).join('\n\n');
  const made = await call(env, 'open', {text: '# Big\n\n' + body + '\n\n## Tail\n\nEnd.\n', filename: 'big.md'});
  const first = await call(env, 'read', {document: made.document, heading: 'Big'});
  assert.ok(first.next_cursor);
  const second = await call(env, 'read', {document: made.document, cursor: first.next_cursor, heading: 'Big'});
  assert.equal(second.outcome, 'ok', JSON.stringify(second));
  assert.ok(second.next_cursor);
  const third = await call(env, 'read', {cursor: second.next_cursor, heading: 'Big'});
  assert.equal(third.outcome, 'ok', 'the selector carries to every page');
  const other = await call(env, 'read', {cursor: first.next_cursor, heading: 'Tail'});
  assert.equal(other.reason, 'cursor_options_conflict');
  assert.match(other.hint, /^Pass cursor alone to continue these pages/);
  assert.equal(sentences(other.hint), 1, other.hint);
});

test('INVALID_DOCUMENT_INPUT for a control character says which characters to remove, in one sentence', async () => {
  const env = stubRuntime();
  for (const name of ['open', 'edit']) {
    const made = name === 'edit' ? await call(env, 'open', {text: '# A\n', filename: 'a.md'}) : null;
    const refused = name === 'open' ? await call(env, 'open', {text: '# A\u000c\n', filename: 'a.md'})
      : await call(env, 'edit', {document: made.document, revision: made.revision, changes: [{text: '# A\u001b\n'}]});
    assert.match(refused.hint, /^Remove the control characters from text/, name + ': ' + refused.hint);
    assert.equal(sentences(refused.hint), 1, refused.hint);
  }
});

test('text_missing after a read names Markdown marks or line breaks the agent dropped', async () => {
  const env = stubRuntime();
  const made = await call(env, 'open', {text: '# Notes\n\nThe **launch** is on\nFriday.\n', filename: 'notes.md'});
  const marks = await call(env, 'edit', {document: made.document, revision: made.revision, changes: [{old: 'The launch is', new: 'The **launch** was'}]});
  assert.equal(marks.outcome, 'applied');
  assert.deepEqual(marks.matched, [{index: 0, found: 'The **launch** is'}]);
  const dropped = await call(env, 'edit', {document: made.document, revision: marks.revision, changes: [{old: 'The launch was', new: 'The launch is'}]});
  assert.equal(dropped.reason, 'text_missing');
  assert.match(dropped.hint, /Markdown marks that new leaves out/);
  const twice = await call(env, 'open', {text: '# Notes\n\nThe **launch** is on\nFriday.\n\nThe launch  is on\nFriday.\n', filename: 'twice.md'});
  const breaks = await call(env, 'edit', {document: twice.document, revision: twice.revision, changes: [{old: 'is on  Friday', new: 'is on Monday'}]});
  assert.equal(breaks.reason, 'text_missing');
  assert.match(breaks.hint, /matches 2 places once spacing, quotes and Markdown marks are set aside/);
});

test('show with no page open says in one sentence how to put the document before the person, and ChatGPT holds it for the view', async () => {
  const env = stubRuntime();
  const made = await appsCall(env, 'open', {text: '# Plan\n\nAlpha.\n', filename: 'plan.md'});
  const inChat = await appsCall(env, 'show', {document: made.document, target: 'passage', text: 'Alpha.'});
  assert.equal(inChat.outcome, 'pending');
  assert.match(inChat.hint, /^Rapier holds this place for the view, so call open \{document\} now/);
  assert.equal(sentences(inChat.hint), 1, inChat.hint);
  const elsewhere = await call(env, 'show', {document: made.document, target: 'passage', text: 'Alpha.'});
  assert.equal(elsewhere.reason, 'editor_unavailable');
  assert.match(elsewhere.hint, /^Nothing was shown because no Rapier view is open in this chat, and open \{document\} shows it\./);
  assert.equal(sentences(elsewhere.hint), 1, elsewhere.hint);
  assert.equal(typeof elsewhere.editor_url, 'string');
});

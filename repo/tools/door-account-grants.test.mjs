// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {createNoViewClient, connectAccount, openAccount} from './door-no-view.mjs';

const callable = async t => {
  const anonymous = await createNoViewClient();
  const account = await openAccount(anonymous.env);
  t.after(async () => { await account.close(); account.client.close(); anonymous.close(); });
  return {env: anonymous.env, anonymous, account};
};

test('a connected account reaches its granted Notes library with no pairing code, and no other chat does', async t => {
  const {env, anonymous, account} = await callable(t);
  const read = await account.client.callTool('read', {document: account.doc, note: account.noteRef});
  assert.equal(read.result, 'works');
  assert.match(read.value.text ?? '', /Fuel check/);
  const edited = await account.client.callTool('edit', {document: account.doc, note: account.noteRef, revision: read.value.revision,
    changes: [{old: 'Fuel check', new: 'Fuel checked'}]});
  assert.equal(edited.value.applied, true);
  const synced = await account.client.callTool('export', {document: account.doc, to: 'sync'});
  assert.equal(synced.value.synced, true);

  const other = await connectAccount(env);
  t.after(() => other.close());
  const otherDoc = (await other.callTool('open', {text: '# Other\n'})).value.document;
  const otherRead = await other.callTool('read', {document: otherDoc, search: ''});
  assert.equal(otherRead.reason, 'notes_not_configured');
  assert.deepEqual(otherRead.value.notes, []);

  const anonDoc = (await anonymous.callTool('open', {text: '# Anonymous\n'})).value.document;
  const anonRead = await anonymous.callTool('read', {document: anonDoc, search: ''});
  assert.equal(anonRead.reason, 'notes_not_configured');
  assert.match(anonRead.value.hint, /Agent access/);
});

test('open {url}: the account opens its own editor link with no cookie, and the link opens nothing elsewhere', async t => {
  const {env, anonymous, account} = await callable(t);
  assert.match(account.editorUrl ?? '', /^https:\/\/rapier\.example\/d\//);
  const opened = await account.client.callTool('open', {url: account.editorUrl});
  assert.equal(opened.result, 'works');
  assert.equal(opened.value.filename, 'account.md');

  const other = await connectAccount(env);
  t.after(() => other.close());
  const otherOpen = await other.callTool('open', {url: account.editorUrl});
  assert.equal(otherOpen.result, 'refuses');
  assert.equal(otherOpen.reason, 'document_unavailable');

  const anonOpen = await anonymous.callTool('open', {url: account.editorUrl});
  assert.equal(anonOpen.result, 'refuses');
  assert.equal(anonOpen.reason, 'document_unavailable');
});

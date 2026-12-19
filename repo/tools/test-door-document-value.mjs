// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {stubRuntime, appsCall} from './witnesses/_hosted-lib.mjs';

const FEEDBACK_LINE = / If Rapier failed the request, tell us with feedback\.$/;
const sentences = hint => hint.replace(FEEDBACK_LINE, '').replace(/"[^"]*"/g, '""').split(/\.(?:\s|$)/).filter(Boolean).length;

test('a document value in quotes or spaces opens and reads as itself', async () => {
  const env = stubRuntime();
  const made = await appsCall(env, 'open', {text: '# A\n', filename: 'a.md'});
  for (const value of ['"' + made.document + '"', '`' + made.document + '`', ' ' + made.document + '\n']) {
    assert.equal((await appsCall(env, 'open', {document: value})).outcome, 'resumed', JSON.stringify(value));
    assert.equal((await appsCall(env, 'read', {document: value})).outcome, 'ok', JSON.stringify(value));
  }
});

test('a cut value, the documentId or a filename is named, with the call that works', async () => {
  const env = stubRuntime();
  const made = await appsCall(env, 'open', {text: '# A\n', filename: 'a.md'});
  for (const [value, pattern] of [[made.document.slice(0, 40), /was cut or changed, so pass it exactly as open returned it/],
    ['4f62df09-4a14-4eab-8252-8a1ce9f11a67', /documentId is not the document value/],
    ['a.md', /a filename is not the private document value, so pass document exactly as open returned it, call open \{name\}/]]) {
    for (const tool of value === 'a.md' ? ['read'] : ['open', 'read']) {
      const refused = await appsCall(env, tool, {document: value});
      assert.equal(refused.reason, 'invalid_document', tool + ' ' + value);
      assert.match(refused.hint, pattern, tool + ' ' + value);
      assert.equal(sentences(refused.hint), 1, refused.hint);
    }
  }
});

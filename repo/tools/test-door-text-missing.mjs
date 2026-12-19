// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {stubRuntime, appsCall} from './witnesses/_hosted-lib.mjs';

test('old text copied with an edit receipt\'s line numbers is named as such', async () => {
  const env = stubRuntime();
  const made = await appsCall(env, 'open', {text: '# Plan\n\nAlpha line.\nBeta line.\n', filename: 'plan.md'});
  const edited = await appsCall(env, 'edit', {document: made.document, revision: made.revision, changes: [{old: 'Alpha line.', new: 'Alpha line!'}]});
  assert.match(edited.text, /^3: Alpha line!$/m, 'the receipt numbers its lines');
  const numbered = await appsCall(env, 'edit', {document: made.document, revision: edited.revision, changes: [{old: '3: Alpha line!\n4: Beta line.', new: 'Both lines.'}]});
  assert.equal(numbered.outcome, 'applied');
  assert.deepEqual(numbered.matched, [{index: 0, found: 'Alpha line!\nBeta line.'}]);
  const twice = await appsCall(env, 'open', {text: '# Plan\n\nBeta line.\n\nBeta line.\n', filename: 'twice.md'});
  const refused = await appsCall(env, 'edit', {document: twice.document, revision: twice.revision, changes: [{old: '3: Beta line.', new: 'x'}]});
  assert.equal(refused.reason, 'text_missing');
  assert.match(refused.hint, /matches 2 places once spacing, quotes and Markdown marks are set aside/);
  const plain = await appsCall(env, 'edit', {document: made.document, revision: numbered.revision, changes: [{old: 'Gamma line.', new: 'x'}]});
  assert.doesNotMatch(plain.hint, /line numbers/, 'text that is simply absent is not blamed on numbers');
});

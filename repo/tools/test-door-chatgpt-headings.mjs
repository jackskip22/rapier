// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {stubRuntime, appsCall, realBudgetBinding} from './witnesses/_hosted-lib.mjs';

const TEXT = '# Plan\n\n## Goals\n\nAlpha.\n\n## Goals for 2027\n\nBeta.\n\n## Notes\n\nGamma.\n';

test('a heading in other capitals or spacing, or a path in one string, reads its section', async () => {
  const env = stubRuntime();
  const made = await appsCall(env, 'open', {text: TEXT, filename: 'plan.md'});
  for (const heading of ['goals', '  GOALS ', 'Plan > Notes']) {
    const read = await appsCall(env, 'read', {document: made.document, heading});
    assert.equal(read.outcome, 'ok', heading + ': ' + JSON.stringify(read).slice(0, 200));
  }
  assert.match((await appsCall(env, 'read', {document: made.document, heading: 'goals'})).text, /Alpha/);
  assert.match((await appsCall(env, 'read', {document: made.document, heading: 'Plan > Notes'})).text, /Gamma/);
  const edited = await appsCall(env, 'edit', {document: made.document, revision: made.revision, changes: [{old: 'Gamma.', new: 'Delta.', heading: 'notes'}]});
  assert.equal(edited.outcome, 'applied', 'an edit scoped by such a heading lands');
});

test('a missing heading names the one close title, or the call that lists them all', async () => {
  const env = stubRuntime();
  const made = await appsCall(env, 'open', {text: TEXT, filename: 'plan.md'});
  const close = await appsCall(env, 'read', {document: made.document, heading: 'Note'});
  assert.equal(close.reason, 'heading_missing');
  assert.match(close.hint, /^No heading has this title, so pass heading "Notes", the one close match/);
  const none = await appsCall(env, 'read', {document: made.document, heading: 'Budget'});
  assert.match(none.hint, /^No heading has this title, so call read \{as:"outline"\}/);
});

test('a pairing code read out with a space or a hyphen reaches the code check', async () => {
  const env = stubRuntime({BUDGET: realBudgetBinding()});
  const made = await appsCall(env, 'open', {text: '# A\n', filename: 'a.md'});
  for (const code of ['AB CD', 'ab-cd']) {
    const shown = await appsCall(env, 'show', {document: made.document, target: 'pair', code});
    assert.equal(shown.reason, 'pairing_code_unknown', code + ': ' + JSON.stringify(shown).slice(0, 200));
  }
});

test('a heading path in other capitals reads its section, and a twice-used title stays ambiguous', async () => {
  const env = stubRuntime();
  const made = await appsCall(env, 'open', {text: '# Plan\n\n## Goals\n\nA.\n\n## Notes\n\nG.\n\n# Other\n\n## Notes\n\nH.\n', filename: 'p.md'});
  for (const [heading, words] of [['Plan > notes', /G\./], ['plan > NOTES', /G\./], ['Plan &gt; notes', /G\./], [['plan', 'notes'], /G\./], ['Other > notes', /H\./]]) {
    const read = await appsCall(env, 'read', {document: made.document, heading});
    assert.equal(read.outcome, 'ok', JSON.stringify(heading) + ': ' + JSON.stringify(read).slice(0, 200));
    assert.match(read.text, words);
  }
  assert.equal((await appsCall(env, 'read', {document: made.document, heading: 'notes'})).reason, 'heading_ambiguous');
  assert.equal((await appsCall(env, 'read', {document: made.document, heading: '### Notes'})).reason, 'heading_missing');
});

// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {stubRuntime, appsRpc, toolValue} from './witnesses/_hosted-lib.mjs';
import {looseMatches} from '../agent/text-surface.mjs';

const SOURCE = '# Plan\n\nThe **quick** brown fox\njumps over the "lazy" dog.\n\n## Notes\n\nKeep it short.\n';
const call = async (env, name, args) => toolValue((await appsRpc(env, 'tools/call', {name, arguments: args})).result);
async function edited(changes) {
  const env = stubRuntime(), made = await call(env, 'open', {text: SOURCE, filename: 'plan.md'});
  const result = await call(env, 'edit', {document: made.document, revision: 0, changes});
  return {result, text: (await call(env, 'read', {document: made.document})).text};
}

test('spacing, line breaks, curly quotes, marks, escapes and receipt line numbers each find their one place', async () => {
  for (const [old, written, replacement = 'CHANGED'] of [
    ['The quick brown fox jumps', 'The **quick** brown fox\njumps', 'The **fast** fox jumps'],
    ['jumps over the “lazy” dog.', 'jumps over the "lazy" dog.'],
    ['3: The **quick**  brown fox', 'The **quick** brown fox', 'The **fast** fox'],
    ['The \\*\\*quick\\*\\* brown', 'The **quick** brown', 'The **fast**'],
    ['Keep  it\nshort.', 'Keep it short.'],
  ]) {
    const {result, text} = await edited([{old, new: replacement}]);
    assert.equal(result.outcome, 'applied', old + ': ' + JSON.stringify(result).slice(0, 200));
    assert.deepEqual(result.matched, [{index: 0, found: written}], old);
    assert.equal(text, SOURCE.replace(written, replacement), old);
  }
});

test('an insertion after loosely quoted text lands after the document\'s own text', async () => {
  const {result, text} = await edited([{after: 'jumps over the “lazy” dog.', insert: ' Then it ran.'}]);
  assert.equal(result.outcome, 'applied');
  assert.match(text, /jumps over the "lazy" dog\. Then it ran\.\n/);
});

test('an exact quote is unchanged and has no matched field, and text that is not there is still refused', async () => {
  const exact = await edited([{old: 'Keep it short.', new: 'Short.'}]);
  assert.equal(exact.result.outcome, 'applied');
  assert.equal(exact.result.matched, undefined);
  const missing = await edited([{old: 'The slow green turtle', new: 'x'}]);
  assert.equal(missing.result.reason, 'text_missing');
});

test('two loose places are not guessed between', () => {
  const text = 'a **big** cat\n\na big  cat\n';
  assert.equal(looseMatches(text, 'a big cat').length, 2);
});

test('two loose places are both quoted, with their lines, however far apart', async () => {
  const env = stubRuntime();
  const made = await call(env, 'open', {text: '# N\n\nThe **launch** is on\nFriday.\n\n' + 'Filler line.\n'.repeat(300) + '\nThe launch  is on\nFriday.\n', filename: 't.md'});
  const result = (await appsRpc(env, 'tools/call', {name: 'edit', arguments: {document: made.document, revision: 0, changes: [{old: 'launch is on Friday', new: 'x'}]}})).result;
  const value = toolValue(result), text = result.content.map(part => part.text).join('\n');
  assert.equal(value.reason, 'text_missing');
  assert.match(value.hint, /matches 2 places once spacing, quotes and Markdown marks are set aside/);
  assert.match(text, /^3: The \*\*launch\*\* is on$/m);
  assert.match(text, /^307: The launch {2}is on$/m);
});

test('a loose match whose new leaves out the span\'s marks changes nothing and quotes the span', async () => {
  for (const changed of ['The slow brown fox', 'The quick brown fox, jumping']) {
    const env = stubRuntime(), made = await call(env, 'open', {text: SOURCE, filename: 'plan.md'});
    const result = (await appsRpc(env, 'tools/call', {name: 'edit', arguments: {document: made.document, revision: 0, changes: [{old: 'The quick brown fox', new: changed}]}})).result;
    const value = toolValue(result), shown = result.content.map(part => part.text).join('\n');
    assert.equal(value.reason, 'text_missing', changed);
    assert.match(value.hint, /^The text is at line 3 with Markdown marks that new leaves out \(see matches\), so nothing was changed\./);
    assert.match(shown, /^3: The \*\*quick\*\* brown fox$/m);
    assert.equal((await call(env, 'read', {document: made.document})).text, SOURCE, 'the document is unchanged');
  }
});

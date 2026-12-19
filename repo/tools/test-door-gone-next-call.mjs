// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {stubRuntime, rpc, appsRpc, toolValue} from './witnesses/_hosted-lib.mjs';

const unknown = 'rpr_' + 'x'.repeat(43);
const calls = {
  read: {document: unknown},
  open: {document: unknown},
  export: {document: unknown, format: 'markdown', to: 'file'},
  show: {document: unknown, target: 'view'},
  edit: {document: unknown, revision: 0, changes: [{old: 'a', new: 'b'}]},
  undo: {document: unknown, act: 'x'},
};
const gone = 'This document is no longer on Rapier, which keeps no copy';
const handBack = 'call open {document, text, filename} with your own copy of the text, which brings it back under the same document value, then ';

for (const [host, send] of [['ChatGPT', appsRpc], ['Claude', rpc]]) {
  for (const [tool, args] of Object.entries(calls)) {
    test(`${host} ${tool}: a document Rapier let go gets the calls that carry on, in order`, async () => {
      const env = stubRuntime({DOOR_KEEPS_NOTHING: '1'});
      const value = toolValue((await send(env, 'tools/call', {name: tool, arguments: args})).result);
      assert.equal(value.reason, 'document_unavailable', tool + ' ' + JSON.stringify(value).slice(0, 200));
      const hint = value.hint;
      assert.ok(hint.startsWith(gone), hint);
      assert.ok(hint.toLowerCase().includes(handBack), hint);
      assert.ok(hint.includes(tool === 'edit' || tool === 'undo' ? 'read {document} and make the change again. With no copy, it cannot be reopened here.' : 'repeat this call. With no copy, it cannot be reopened here.'), hint);
      if (host === 'ChatGPT') assert.ok(hint.indexOf('open {file:{file_id}}') > 0 && hint.indexOf('open {file:{file_id}}') < hint.indexOf('open {document, text, filename}'), 'the ChatGPT file comes first: ' + hint);
      else assert.equal(hint.includes('file_id'), false, hint);
      assert.equal(hint.includes(';'), false, 'no semicolons');
      assert.equal(/\b(colour|honour|organise|licence|centre)\b/i.test(hint), false, 'American spelling');
    });
  }
}

test('a tool name with Rapier\'s prefix runs as the tool it names, and a name that names no tool still gets the call that works', async () => {
  for (const [host, send] of [['ChatGPT', appsRpc], ['Claude', rpc]]) {
    const env = stubRuntime();
    const made = toolValue((await send(env, 'tools/call', {name: 'open', arguments: {text: '# Plan\n\nFirst.\n', filename: 'plan.md'}})).result);
    for (const name of ['rapier_read', 'rapier.read', 'Rapier-Read', 'mcp__rapier__read', 'tools.read', 'document.read']) {
      const read = toolValue((await send(env, 'tools/call', {name, arguments: {document: made.document}})).result);
      assert.match(read.text, /First\./, host + ' ' + name);
    }
    const lost = await send(env, 'tools/call', {name: 'rapier_frobnicate', arguments: {}});
    assert.match(lost.error.message, /tools\/list/, host);
  }
});

test('open {document, text, filename} on a document Rapier still holds resumes it when the text is the same, and refuses with the call that works when it is not', async () => {
  for (const [host, send] of [['ChatGPT', appsRpc], ['Claude', rpc]]) {
    const env = stubRuntime({DOOR_KEEPS_NOTHING: '1'});
    const text = '# Plan\n\nFirst.\n';
    const made = toolValue((await send(env, 'tools/call', {name: 'open', arguments: {text, filename: 'plan.md'}})).result);
    const same = toolValue((await send(env, 'tools/call', {name: 'open', arguments: {document: made.document, text, filename: 'plan.md'}})).result);
    assert.equal(same.outcome, 'resumed', host + ' ' + JSON.stringify(same).slice(0, 240));
    assert.equal(same.document ?? made.document, made.document, host);
    const read = toolValue((await send(env, 'tools/call', {name: 'read', arguments: {document: made.document}})).result);
    assert.match(read.text, /First\./, host);
    const other = toolValue((await send(env, 'tools/call', {name: 'open', arguments: {document: made.document, text: '# Plan\n\nOther.\n', filename: 'plan.md'}})).result);
    assert.equal(other.reason, 'open_arguments_conflict', host);
    assert.match(other.hint, /read it, then edit \{document, revision, changes\}/, host);
    const kept = toolValue((await send(env, 'tools/call', {name: 'read', arguments: {document: made.document}})).result);
    assert.match(kept.text, /First\./, host + ': the held text is untouched');
  }
});

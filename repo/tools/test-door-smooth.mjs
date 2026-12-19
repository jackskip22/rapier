// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {TOOLS, mcpDescriptors, UI_RESOURCE, validateInput} from '../agent/catalog.mjs';
import {HINTS, createKernel, createState} from '../agent/kernel.mjs';
import {INSTRUCTIONS, guideResult} from '../agent/guide.mjs';
import {agentStrokesFault} from '../draw/agent-paint.mjs';
import '../agent/markdown-server.mjs';
import {stubRuntime, realBudgetBinding, rpc, doorReceipt} from './witnesses/_hosted-lib.mjs';

test('public tool descriptions, validation errors, guides, and HINTS contain no semicolons or British spellings', () => {
  const british = /\b(catalogues?|behaviours?|centres?|licences?|watercolours?|normalis(?:e|ed|ing)|recognis(?:e|ed|ing)|authoris(?:e|ed|ing))\b/i;
  for (const list of [TOOLS, mcpDescriptors(), mcpDescriptors({uiResource: UI_RESOURCE})]) {
    for (const tool of list) {
      assert.equal(tool.description.includes(';'), false, tool.name);
      assert.doesNotMatch(tool.description, british, tool.name);
    }
  }
  assert.equal(INSTRUCTIONS.includes(';'), false);
  assert.doesNotMatch(INSTRUCTIONS, british);
  for (const topic of ['overview', 'draw', 'water', 'blocks']) {
    const text = guideResult({topic}).instructions;
    assert.doesNotMatch(text, british, topic);
  }
  for (const [reason, hint] of Object.entries(HINTS)) {
    assert.equal(hint.includes(';'), false, `HINTS.${reason} has semicolon: ${hint}`);
    assert.doesNotMatch(hint, british, `HINTS.${reason} has British word: ${hint}`);
  }

  const convertSchema = TOOLS.find(t => t.name === 'convert').inputSchema;
  assert.throws(
    () => validateInput(convertSchema, {files: [], effort: 99, bogus: 1}, 'arguments', true),
    err => {
      assert.equal(err.message.includes(';'), false, err.message);
      assert.match(err.message, /1 to 10/, err.message);
      assert.match(err.message, /Accepted:/, err.message);
      return true;
    },
  );
});

test('ambiguous edits, stale revisions, cursor conflicts, and paint stroke faults give actionable next-step hints', async () => {
  const kernel = createKernel({
    state: createState({documentId: 'sm1', filename: 'doc.md', text: '# Title\n\nRepeat line.\n\n## Sub\n\nRepeat line.\n'}),
    clock: () => 1700000000000,
    mintId: (p => { let i = 0; return x => x + (++i); })(),
  });
  const who = {actor: 'agent', principal: 'test', transport: 'test'};
  const r0 = await kernel.invoke('read', {}, who);

  const amb = await kernel.invoke('edit', {revision: r0.revision, changes: [{old: 'Repeat line.', new: 'Changed.'}]}, who);
  assert.equal(amb.reason, 'text_ambiguous');
  assert.match(amb.hint, /heading|block|surrounding/i);

  const scopeConf = await kernel.invoke('read', {heading: 'Sub', block: 'b1'}, who);
  assert.equal(scopeConf.reason, 'scope_conflict');
  assert.match(scopeConf.hint, /block or heading, not both/i);

  const curConf = await kernel.invoke('read', {cursor: 'read_1', heading: 'Sub'}, who);
  assert.equal(curConf.reason, 'cursor_options_conflict');
  assert.match(curConf.hint, /cursor alone/i);

  const fault = agentStrokesFault([{brush: 'dieterle/round-1', colour: '#2b5b84', angle: 999, points: [[0, 0], [5, 5]]}]);
  assert.ok(fault);
  assert.doesNotMatch(fault.hint, /paint guide/i);
  assert.match(fault.hint, /0 to 179|guide:"water"/);

  const env = stubRuntime({FIXTURE_KIND: 'anonymous', BUDGET: realBudgetBinding()});
  const opened = doorReceipt((await rpc(env, 'tools/call', {name: 'open', arguments: {text: '# A\n'}})).result);
  const badGuide = doorReceipt((await rpc(env, 'tools/call', {name: 'read', arguments: {document: opened.document, guide: 'draw'}})).result);
  assert.equal(badGuide.reason, 'invalid_arguments');
  assert.equal(badGuide.hint.includes(';'), false);
  assert.match(badGuide.hint, /guide/);
});

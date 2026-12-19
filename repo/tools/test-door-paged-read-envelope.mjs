import test from 'node:test';
import assert from 'node:assert/strict';
import {createKernel, createState, modelReply, boundedResult, resultBytes} from '../agent/kernel.mjs';

test('paged read {cursor} omits the full observe envelope and fits full continuation text inside a 4 KB WebMCP page', async () => {
  let seq = 0;
  const mintId = prefix => `${prefix}${++seq}`;
  const clock = () => 1700000000000;
  const body = Array.from({length: 140}, (_, i) => `Line ${i + 1}: clear portable prose for paged WebMCP reading without envelope repetition.`).join('\n') + '\n';
  const doc = '<!-- will:keep -->\nProtected header.\n<!-- /will:keep -->\n\n# Chapter\n\n' + body;
  const state = createState({documentId: 'doc_paged', text: doc, filename: 'Paged.md', docKind: 'markdown', revision: 3, mintId});
  const kernel = createKernel({state, clock, mintId});
  const caller = {actor: 'agent', principal: 'webmcp', transport: 'webmcp', requestId: 'r1'};
  const envelopeBytes = reply => resultBytes(reply) - Buffer.byteLength(reply.text || '', 'utf8');

  const firstRaw = await kernel.invoke('read', {limit: 3800}, caller);
  const first = boundedResult(modelReply('read', firstRaw), {readOnly: true});
  assert.equal(first.outcome, 'ok');
  assert.equal(first.complete, false);
  assert.ok(first.next_cursor);
  assert.ok(first.will !== undefined);
  assert.ok(first.collaboration !== undefined);
  assert.ok(envelopeBytes(first) > 400);
  assert.equal(boundedResult(modelReply('read', firstRaw), {limit: 4096, readOnly: true}).reason, 'result_over_budget');

  const secondRaw = await kernel.invoke('read', {cursor: first.next_cursor, limit: 3800}, {...caller, requestId: 'r2'});
  assert.equal(secondRaw.filename, 'Paged.md');
  const second = boundedResult(modelReply('read', secondRaw), {limit: 4096, readOnly: true});
  assert.equal(second.outcome, 'ok');
  assert.equal(second.revision, first.revision);
  assert.equal(second.selection, undefined);
  assert.equal(second.focus, undefined);
  assert.equal(second.collaboration, undefined);
  assert.equal(second.will, undefined);
  assert.equal(second.surface, undefined);
  assert.equal(second.brief, undefined);
  assert.equal(second.continuation, undefined);
  assert.ok(envelopeBytes(second) < 190);
  assert.ok(second.text.length >= 3700);
});

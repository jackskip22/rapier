// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {stubRuntime, call} from './witnesses/_hosted-lib.mjs';
import {forwardFeedback, FEEDBACK_DOOR} from '../agent/feedback-forward.mjs';
import {FEEDBACK_REPLY} from '../mcp/feedback-door.mjs';

const door = (reply, seen = []) => async (url, init) => { seen.push({url, init, body: JSON.parse(init.body)}); return reply; };
const ok = body => ({ok: true, json: async () => body});

test('the call goes to the hosted Door as tools/call feedback with only text, tool and host', async () => {
  const seen = [];
  const out = await forwardFeedback({text: 'Export failed.', tool: 'export', host: 'My assistant', document: 'secret.md', path: '/home/me', agent: 'x'},
    {fetch: door(ok({result: {content: [{type: 'text', text: '{}'}]}}), seen)});
  assert.equal(out, 'stored');
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, FEEDBACK_DOOR);
  assert.equal(seen[0].init.method, 'POST');
  assert.equal(seen[0].init.credentials, 'omit');
  assert.deepEqual(seen[0].body, {jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name: 'feedback', arguments: {text: 'Export failed.', tool: 'export', host: 'My assistant'}}});
});

test('the answers: limit, refusal, server error and no network', async () => {
  const limited = ok({result: {isError: true, content: [{type: 'text', text: '{"reason":"feedback_limit","hint":"Many reports just arrived."}'}]}});
  assert.equal(await forwardFeedback({text: 'a'}, {fetch: door(limited)}), 'rate_limited');
  assert.equal(await forwardFeedback({text: 'a'}, {fetch: door(ok({result: {isError: true, content: [{type: 'text', text: 'refused'}]}}))}), 'unavailable');
  assert.equal(await forwardFeedback({text: 'a'}, {fetch: door({ok: false})}), 'unavailable');
  assert.equal(await forwardFeedback({text: 'a'}, {fetch: async () => { throw new Error('offline'); }}), 'unavailable');
  assert.equal(await forwardFeedback({text: ''}, {fetch: async () => assert.fail('nothing to send')}), 'unavailable');
});

test('through the Door code: with env.FEEDBACK_FORWARD the line is forwarded, the same reply comes back, nothing is stored locally', async () => {
  const sent = [];
  const env = stubRuntime({FEEDBACK_FORWARD: async fields => { sent.push(fields); return 'stored'; }});
  const reply = await call(env, 'feedback', {text: 'Could not paste a table.', tool: 'edit', host: 'Witness'});
  assert.ok(!reply.isError, JSON.stringify(reply));
  assert.match(JSON.stringify(reply), new RegExp(FEEDBACK_REPLY.replace(/\./g, '\\.')));
  assert.deepEqual(sent, [{text: 'Could not paste a table.', tool: 'edit', host: 'Witness'}]);
  const refused = await call(env, 'feedback', {text: 'x', surprise: true});
  assert.ok(refused.isError);
  assert.equal(sent.length, 1, 'a refused call sends nothing');
  const limited = await call(stubRuntime({FEEDBACK_FORWARD: async () => 'rate_limited'}), 'feedback', {text: 'again'});
  assert.ok(limited.isError);
  assert.match(JSON.stringify(limited), /Many reports/);
});

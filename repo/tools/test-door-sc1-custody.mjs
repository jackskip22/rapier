// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {recoveryFrame, recoverFrame, RECOVERY_LIMIT} from '../mcp/custody-recovery.mjs';
import {validAck, relayable} from '../mcp/custody-wire.mjs';
import {sha256} from '../kit/ledger/hash.mjs';

const value = text => ({state: {text, humanContexts: {x: 1}, contextSequences: {x: 1}, clock: 9}, journal: []});

test('a recovery frame is exact: a changed chunk, a foreign base, a missing chunk or a wrong hash is refused', () => {
  const {frame, next} = recoveryFrame(value('A'.repeat(300000)));
  assert.deepEqual(recoverFrame(frame).value.state.text, 'A'.repeat(300000));
  const changed = structuredClone(frame); changed.chunks[0].text = changed.chunks[0].text.replace('A', 'B');
  assert.throws(() => recoverFrame(changed), /custody_recovery_invalid/);
  const rehashed = structuredClone(changed); rehashed.chunks[0].id = sha256(rehashed.chunks[0].text);
  assert.throws(() => recoverFrame(rehashed), /custody_recovery/, 'a self-consistent chunk that is not in ids');
  assert.throws(() => recoverFrame({...frame, base: 'f'.repeat(64)}), /custody_recovery_invalid/);
  assert.throws(() => recoverFrame({...frame, chunks: frame.chunks.slice(1)}), /custody_recovery_missing/);
  assert.throws(() => recoverFrame({...frame, hash: 'f'.repeat(64)}), /custody_recovery_invalid/);
  const {frame: delta} = recoveryFrame(value('A'.repeat(300000) + 'tail'), next);
  assert.equal(recoverFrame(delta, next).value.state.text.endsWith('tail'), true);
  assert.throws(() => recoverFrame(delta), /custody_recovery/);
});

test('a frame cannot reassemble past the recovery limit by repeating one chunk id', () => {
  const text = 'x'.repeat(128 * 1024);
  const id = sha256(text), count = Math.ceil(RECOVERY_LIMIT / text.length) + 1;
  assert.ok(count <= 1024);
  assert.throws(() => recoverFrame({type: 'durable', base: null, hash: 'a'.repeat(64), ids: Array(count).fill(id), chunks: [{id, text}]}), RangeError);
});

test('a replacement device restores no presence or selection from the lost one', () => {
  const {frame} = recoveryFrame(value('Hello.'));
  const {state} = recoverFrame(frame).value;
  assert.deepEqual([state.humanContexts, state.contextSequences, state.clock], [{}, {}, 0]);
});

test('a page ack is refused unless every field has its form, and a material or editor call never relays', () => {
  const head = {revision: 3, version: 1, chars: 6, documentId: 'd', filename: 'a.md', docKind: 'markdown'};
  const good = {type: 'ack', turn: 'turn_' + 'a'.repeat(32), value: {}, outcome: 'ok', rev: 3, hash: 'a'.repeat(64), act_id: null, diff: null, collaboration: {}, head};
  assert.equal(validAck(good), true);
  for (const bad of [{...good, turn: 'turn_x'}, {...good, rev: 4}, {...good, hash: 'z'}, {...good, outcome: 'applied'}, {...good, refused: 'Not_A_Reason!'},
    {...good, diff: [{rev: 1, splices: [{pos: 0, removed: 0, inserted: 'x'.repeat(5000)}]}]}, {...good, head: {...head, filename: 7}}])
    assert.equal(validAck(bad), false, JSON.stringify(bad).slice(0, 80));
  for (const input of [{operation: 'edit', args: {strokes: []}}, {operation: 'edit', args: {target: {kind: 'paint'}}}, {operation: 'read', args: {}, editorAuthorized: true},
    {operation: 'read', args: {}, humanTool: true}, {operation: 'open', args: {text: 'x'}}, {operation: 'show', args: {}}, {operation: 'read', args: {as: 'image'}}])
    assert.equal(relayable(input, {}), false, JSON.stringify(input));
  assert.equal(relayable({operation: 'read', args: {}}, {}), true);
});

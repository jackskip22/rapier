// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {preflightLiveEditAck, LIVE_LIMITS} from '../mcp/live-session.mjs';

function fixture(insert) {
  const author = {id: 'peer_' + 'a'.repeat(32), name: 'Editor', kind: 'human'};
  const entry = {client: author.id, seq: 1, gen: 1, splices: [{at: 0, remove: 0, insert}],
    undoes: [], actId: 'live-act-1'};
  const stored = {id: 'live-act-1', actor: 'human', author, baseRevision: 0,
    revision: 1, operation: 'document.human_edit', createdAt: 1700000000000,
    splices: [{pos: 0, removed: '', inserted: insert}], live: {author}};
  return {entry, stored};
}
const bytes = value => new TextEncoder().encode(JSON.stringify(value)).byteLength;

test('preflight returns the exact applied ACK record with Unicode, CRLF and Undo fields intact', () => {
  const f = fixture('CRLF\r\n🐈\"\\tail');
  const value = preflightLiveEditAck(f.entry, f.stored, 1, 1);
  assert.equal(value.type, 'ack');
  assert.equal(value.status, 'applied');
  assert.equal(value.seq, 1);
  assert.equal(value.gen, 1);
  assert.deepEqual(value.record.splices, f.entry.splices);
  assert.deepEqual(value.record.act.splices, f.stored.splices);
  assert.deepEqual(value.record.undoes, []);
  const size = bytes(value);
  assert.ok(size < LIVE_LIMITS.frameBytes);
  const duplicate = {...value, status: 'duplicate'};
  assert.equal(bytes(duplicate), size + 2, 'retry status adds two UTF-8 bytes');
  assert.deepEqual(preflightLiveEditAck(f.entry, f.stored, 1, 1, bytes(duplicate)), value);
  assert.throws(() => preflightLiveEditAck(f.entry, f.stored, 1, 1, bytes(duplicate) - 1),
    error => error.liveReason === 'message_too_large');
});

test('an individually legal large splice can create an undeliverable duplicate-data ACK', () => {
  const insert = 'a'.repeat(1100), f = fixture(insert), limit = 2048;
  const inbound = {type: 'edit', seq: 1, gen: 0,
    splices: [{at: 0, remove: 0, insert}], act: {id: f.stored.id, author: f.stored.author,
      createdAt: f.stored.createdAt, operation: f.stored.operation}};
  assert.ok(bytes(inbound) < limit, 'input fits its frame budget');
  assert.throws(() => preflightLiveEditAck(f.entry, f.stored, 1, 1, limit),
    error => error.liveReason === 'message_too_large');
});

test('refusal before persistence does not depend on building a full serialized frame', () => {
  const f = fixture('b'.repeat(3000));
  assert.throws(() => preflightLiveEditAck(f.entry, f.stored, 1, 1, 4096),
    error => error.liveReason === 'message_too_large');
  assert.equal(f.entry.splices[0].insert.length, 3000, 'preflight must not mutate exact source');
  assert.equal(f.stored.splices[0].inserted, f.entry.splices[0].insert);
});

test('an applied ACK on the frame edge must leave room for its idempotent duplicate retry', () => {
  const f = fixture('r'.repeat(512));
  const applied = preflightLiveEditAck(f.entry, f.stored, 1, 1);
  const appliedBytes = bytes(applied);
  const duplicateBytes = bytes({...applied, status: 'duplicate'});
  assert.equal(duplicateBytes, appliedBytes + 2);
  assert.throws(() => preflightLiveEditAck(f.entry, f.stored, 1, 1, appliedBytes),
    error => error.liveReason === 'message_too_large', 'applied-only fit must refuse before storage');
  assert.throws(() => preflightLiveEditAck(f.entry, f.stored, 1, 1, duplicateBytes - 1),
    error => error.liveReason === 'message_too_large');
  assert.deepEqual(preflightLiveEditAck(f.entry, f.stored, 1, 1, duplicateBytes), applied);
  assert.equal(f.stored.splices[0].inserted, 'r'.repeat(512), 'source is unchanged');
});

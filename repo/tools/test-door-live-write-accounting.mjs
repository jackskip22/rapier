// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {storageKeyClass, logicalValueBytes, countStorage, storageDelta, sumStorageDeltas}
  from './probes/door-live-write-accounting.mjs';

function fixture() {
  const map = new Map();
  const storage = {
    kv: {get: key => map.get(key), put: (key, value) => map.set(key, value),
      delete: key => map.delete(key)},
    setAlarm: async () => {},
    sync: async () => {},
  };
  return {storage, snapshot: countStorage(storage)};
}

test('key classes do not expose dynamic suffixes', () => {
  assert.equal(storageKeyClass('state:0'), 'state:');
  assert.equal(storageKeyClass('journal:27'), 'journal:');
  assert.equal(storageKeyClass('head'), 'head');
  assert.equal(storageKeyClass('export:abc:0'), 'export:');
  assert.equal(storageKeyClass('unknown-field'), 'other');
});

test('writes, syncs, existing deletions and payload bytes are distinct counters', async () => {
  const {storage, snapshot} = fixture(), before = snapshot();
  storage.kv.put('state:0', 'α🐈');
  storage.kv.put('head', {revision: 1});
  storage.kv.delete('state:0');
  storage.kv.delete('state:0');
  await storage.setAlarm(100);
  await storage.sync();
  const delta = storageDelta(before, snapshot());
  assert.equal(delta.writes, 4);
  assert.equal(delta.syncs, 1);
  assert.equal(delta.valueBytes, Buffer.byteLength('α🐈') +
    Buffer.byteLength(JSON.stringify({revision: 1})));
  assert.equal(delta.byPrefix['state:'].existingDeletes, 1);
  assert.equal(delta.byPrefix.alarm.alarmCalls, 1);
  assert.equal(delta.byPrefix.head.putCalls, 1);
  assert.equal(before.writes, 0);
});

test('unmeasurable values remain explicit and aggregate counts are exact', () => {
  const cyclic = {}; cyclic.self = cyclic;
  assert.equal(logicalValueBytes(cyclic), null);
  assert.equal(logicalValueBytes(new Uint8Array([1, 2, 3])), 3);
  const {storage, snapshot} = fixture(), before = snapshot();
  storage.kv.put('journal:0', 'a');
  const mid = snapshot(), first = storageDelta(before, mid);
  storage.kv.put('journal:0', 'bb');
  storage.kv.put('unclassified', cyclic);
  const second = storageDelta(mid, snapshot());
  const total = sumStorageDeltas([first, second]);
  assert.equal(total.writes, 3);
  assert.equal(total.valueBytes, 3);
  assert.equal(total.unmeasuredPuts, 1);
  assert.equal(total.byPrefix['journal:'].putCalls, 2);
  assert.equal(total.byPrefix.other.unmeasuredPuts, 1);
  assert.equal(first.valueBytes, 1);
});

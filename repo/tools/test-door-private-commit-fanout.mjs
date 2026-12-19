// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {RapierLiveRelay} from '../mcp/live-relay.mjs';
import {PRIVATE_LIVE_LIMITS, privateJsonBytes} from '../kernel/live-private-wire.mjs';
import {sha256} from '../kit/ledger/hash.mjs';

function fixture() {
  const id = 'd'.repeat(32), accessHash = 'a'.repeat(64);
  const client = letter => 'peer_' + letter.repeat(32);
  const head = {version: 1, id, accessHash, ownerHash: 'b'.repeat(64),
    transcript: '0'.repeat(64), gen: 0, bytes: 1024, stopped: false, initial: {}};
  const values = new Map([['private:head', head],
    ['private:session:' + client('a'), {client: client('a'), seq: 0, gen: 0}]]);
  let writes = 0, syncs = 0, reads = 0;
  const events = [], sockets = [];
  const storage = {
    kv: {
      get: key => values.get(key),
      put: (key, value) => { writes++; values.set(key, structuredClone(value)); },
    },
    transactionSync: fn => fn(),
    sync: async () => { syncs++; events.push({type: 'sync'}); },
  };
  const socket = (letter, gen = 0) => {
    const attached = {id, accessHash, client: client(letter), sentGen: gen};
    const peer = {
      readyState: 1, sent: [], attached,
      serializeAttachment(value) { this.attached = structuredClone(value); },
      deserializeAttachment() { return structuredClone(this.attached); },
      send(raw) {
        const value = JSON.parse(raw);
        this.sent.push(value);
        events.push({type: 'send', peer: letter, message: value});
      },
      close(code, reason) { this.readyState = 3; this.closed = {code, reason}; },
    };
    sockets.push(peer);
    return peer;
  };
  const relay = new RapierLiveRelay({storage, getWebSockets: () => sockets}, {});
  const originalRecord = relay.record.bind(relay);
  relay.record = gen => { reads++; return originalRecord(gen); };
  return {relay, socket, storage, values, events,
    head: () => values.get('private:head'),
    metrics: () => ({writes, syncs, reads})};
}

test('private edit checks the durable ciphertext once before fanout and ACK', async () => {
  const f = fixture(), alice = f.socket('a'), bob = f.socket('b'), carol = f.socket('c');
  const cipher = 'A'.repeat(43), packet = {type: 'private-edit', seq: 1, ciphertext: cipher};
  await f.relay.edit(alice, packet, f.head(), alice.attached);

  assert.equal(f.metrics().syncs, 1, 'the accepted edit must cross durable sync');
  assert.equal(f.metrics().reads, 1, '32 peers must not re-read and re-hash the same just-committed ciphertext');
  assert.equal(f.events[0]?.type, 'sync', 'no published edit or ACK before persistence');
  for (const peer of [alice, bob, carol]) {
    assert.deepEqual(peer.sent.map(row => row.type), peer === alice
      ? ['private-edit', 'private-ack'] : ['private-edit']);
    assert.equal(peer.sent[0].ciphertext, cipher);
    assert.equal(peer.sent[0].gen, 1);
    assert.equal(peer.attached.sentGen, 1);
  }
  assert.deepEqual(alice.sent[1].record, alice.sent[0], 'ACK must include the exact committed record');
  assert.equal(alice.sent[0].digest, sha256(JSON.stringify([
    'rapier-private-v1', '0'.repeat(64), 1, alice.attached.client, 1, cipher,
  ])));

  const before = f.metrics();
  await f.relay.edit(alice, packet, f.head(), alice.attached);
  assert.equal(f.metrics().writes, before.writes, 'idempotent retry performs no storage writes');
  assert.equal(alice.sent.at(-1).type, 'private-ack');
  assert.deepEqual(alice.sent.at(-1).record, alice.sent[0]);
});

test('a genuinely lagging peer still verifies older records from storage', async () => {
  const f = fixture(), alice = f.socket('a'), bob = f.socket('b');
  await f.relay.edit(alice, {type: 'private-edit', seq: 1, ciphertext: 'A'.repeat(43)},
    f.head(), alice.attached);
  const earlier = alice.sent[0];
  const behind = f.socket('c', 0), before = f.metrics();
  await f.relay.edit(alice, {type: 'private-edit', seq: 2, ciphertext: 'B'.repeat(43)},
    f.head(), alice.attached);
  const later = alice.sent.findLast(row => row.type === 'private-edit');
  assert.equal(f.metrics().reads - before.reads, 2,
    'one validation of the new commit plus one independent read of the missing old generation');
  assert.deepEqual(behind.sent, [{type: 'private-replay', records: [earlier, later]}]);
  assert.equal(behind.attached.sentGen, 2);
  assert.equal(alice.sent.at(-1).type, 'private-ack');
  assert.deepEqual(alice.sent.at(-1).record, later);
  assert.equal(bob.sent.at(-1).gen, 2);
});

test('near-limit valid inbound ciphertext is refused before an undeliverable hello or durable ACK', async () => {
  const ciphertext = 'A'.repeat(PRIVATE_LIVE_LIMITS.frameBytes - 260);
  const f = fixture(), alice = f.socket('a'), head = f.head();
  const packet = {type: 'private-edit', seq: 1, ciphertext};
  const incomingEditBytes = JSON.stringify({...packet, ciphertext: ''}).length + ciphertext.length;
  const outgoingAckBytes = JSON.stringify({type: 'private-ack', seq: 1,
    record: {type: 'private-edit', gen: 1, client: alice.attached.client, seq: 1,
      previous: head.transcript, digest: head.transcript, ciphertext: ''}}).length + ciphertext.length;
  assert.ok(incomingEditBytes <= PRIVATE_LIVE_LIMITS.frameBytes, 'incoming edit is legal at the wire limit');
  assert.ok(outgoingAckBytes > PRIVATE_LIVE_LIMITS.frameBytes, 'the corresponding ACK would exceed that limit');
  await assert.rejects(async () => f.relay.edit(alice, packet, head, alice.attached), /message_too_large/);
  assert.deepEqual(f.metrics(), {writes: 0, syncs: 0, reads: 0},
    'a refused edit cannot persist without a deliverable ACK');
  assert.equal(f.head().gen, 0);
  assert.deepEqual(alice.sent, []);

  const initial = {version: 1, id: 'd'.repeat(32), accessHash: 'a'.repeat(64),
    ownerHash: 'b'.repeat(64), ciphertext};
  const incomingCreateBytes = JSON.stringify({...initial, ciphertext: ''}).length + ciphertext.length;
  const outboundHelloBytes = JSON.stringify({type: 'private-hello',
    client: 'peer_' + '0'.repeat(32), token: '0'.repeat(43), id: initial.id, ciphertext: '',
    gen: Number.MAX_SAFE_INTEGER, transcript: '0'.repeat(64),
    nextSeq: Number.MAX_SAFE_INTEGER}).length + ciphertext.length;
  assert.ok(incomingCreateBytes <= PRIVATE_LIVE_LIMITS.frameBytes, 'initial create is legal at the wire limit');
  assert.ok(outboundHelloBytes > PRIVATE_LIVE_LIMITS.frameBytes, 'the eventual first hello would be undeliverable');
  f.values.delete('private:head');
  await assert.rejects(async () => f.relay.initialize(initial), /message_too_large/);
  assert.deepEqual(f.metrics(), {writes: 0, syncs: 0, reads: 0},
    'the object must not durably store an initial ciphertext that no participant can receive');
});


test('private catch-up budgets complete JSON replay frames, not only summed record sizes', () => {
  const f = fixture(), bob = f.socket('b');
  const row = (gen, ciphertext) => ({type: 'private-edit', gen,
    client: 'peer_' + 'a'.repeat(32), seq: gen,
    previous: '0'.repeat(64), digest: 'a'.repeat(64), ciphertext});
  const first = row(1, 'A'.repeat(600_000));
  const baselineSecond = row(2, '');
  const remaining = PRIVATE_LIVE_LIMITS.replayBytes -
    privateJsonBytes(first) - privateJsonBytes(baselineSecond) - 8;
  assert.ok(remaining > 0 && remaining < 500_000);
  const second = row(2, 'B'.repeat(remaining - remaining % 4));
  const historical = [first, second];
  assert.ok(historical.reduce((total, entry) => total + privateJsonBytes(entry), 0) <=
    PRIVATE_LIVE_LIMITS.replayBytes, 'old sum-of-records batch would be accepted');
  assert.ok(privateJsonBytes({type: 'private-replay', records: historical}) >
    PRIVATE_LIVE_LIMITS.replayBytes, 'old batch would exceed the true wire target');
  f.relay.record = gen => historical[gen - 1];
  const head = {...f.head(), gen: historical.length};
  assert.equal(f.relay.catchUp(bob, head), true);
  assert.deepEqual(bob.sent, historical, 'large-enough pair is sent as two intact canonical edits');
  assert.equal(bob.attached.sentGen, 2);
  for (const frame of bob.sent)
    assert.ok(privateJsonBytes(frame) <= PRIVATE_LIVE_LIMITS.replayBytes,
      'an individual under-target record must never be sent above the target');

  const large = row(3, 'C'.repeat(PRIVATE_LIVE_LIMITS.replayBytes + 1024));
  assert.ok(privateJsonBytes(large) < PRIVATE_LIVE_LIMITS.frameBytes);
  f.relay.record = gen => gen === 3 ? large : historical[gen - 1];
  assert.equal(f.relay.catchUp(bob, {...head, gen: 3}), true);
  assert.deepEqual(bob.sent.at(-1), large, 'one legal large act remains indivisible');
  assert.equal(bob.attached.sentGen, 3);
});

test('a frame past the document\'s room is refused before it is hashed, with the same reason', async () => {
  const f = fixture(), alice = f.socket('a');
  f.values.get('private:head').bytes = PRIVATE_LIVE_LIMITS.storageBytes - 1000;
  let hashed = 0;
  const original = f.relay.cipherMetadata.bind(f.relay);
  f.relay.cipherMetadata = value => { hashed++; return original(value); };
  for (const length of [1004, 1000 + 4096]) {
    await assert.rejects(f.relay.edit(alice, {type: 'private-edit', seq: 1, ciphertext: 'A'.repeat(length)}, f.head(), alice.attached),
      error => /workspace_state_limit/.test(String(error.message ?? error.reason ?? error)) || error?.reason === 'workspace_state_limit');
  }
  assert.equal(hashed, 0, 'a refused frame is not hashed under the document lock');
  assert.equal(f.metrics().writes, 0);
  await f.relay.edit(alice, {type: 'private-edit', seq: 1, ciphertext: 'A'.repeat(40)}, f.head(), alice.attached);
  assert.equal(hashed, 1);
  assert.equal(alice.sent.at(-1)?.type, 'private-ack');
});

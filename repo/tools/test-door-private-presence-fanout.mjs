// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {RapierLiveRelay, PRIVATE_PRESENCE_FANOUT_MS} from '../mcp/live-relay.mjs';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, label) {
  const end = Date.now() + 4000;
  while (!check()) {
    if (Date.now() >= end) assert.fail(label);
    await sleep(10);
  }
}
function fixture() {
  const relay = new RapierLiveRelay({}, {});
  const peer = id => ({
    readyState: 1, sent: [], attached: {client: id},
    serializeAttachment(value) { this.attached = structuredClone(value); },
    deserializeAttachment() { return structuredClone(this.attached); },
  });
  const alice = peer('peer_' + 'a'.repeat(32)), bob = peer('peer_' + 'b'.repeat(32));
  const catches = [];
  relay.head = () => ({id: 'd'.repeat(32), stopped: false});
  relay.sockets = () => [alice, bob];
  relay.valid = socket => socket.attached;
  relay.catchUp = socket => { catches.push(socket.attached.client); return true; };
  relay.send = (socket, message) => { socket.sent.push(structuredClone(message)); return true; };
  return {relay, alice, bob, catches};
}

test('the first encrypted caret is immediate; the newest burst frame wins', async () => {
  const {relay, alice, bob, catches} = fixture();
  const first = 'A'.repeat(43);
  await relay.presence(alice, {type: 'private-presence', ciphertext: first}, {}, alice.attached);
  assert.deepEqual(bob.sent, [{type: 'private-presence', client: alice.attached.client, ciphertext: first}]);
  assert.equal(alice.sent.length, 0, 'author does not receive her own encrypted presence');
  for (let i = 0; i < 50; i++) {
    const ciphertext = String.fromCharCode(66 + i % 24).repeat(43);
    await relay.presence(alice, {type: 'private-presence', ciphertext}, {}, alice.attached);
  }
  assert.equal(bob.sent.length, 1, '50 rapid updates queue one deferred fanout');
  await until(() => bob.sent.length >= 2, 'encrypted trailing presence never arrived');
  assert.equal(bob.sent.length, 2);
  assert.equal(bob.sent.at(-1).ciphertext, String.fromCharCode(66 + 49 % 24).repeat(43));
  assert.equal(catches.length, 4, 'two joined peers catch up once per fanout rather than per update');
  await sleep(PRIVATE_PRESENCE_FANOUT_MS + 20);
  assert.equal(bob.sent.length, 2, 'no periodic fanout while idle');
});

test('multiple peers each publish one latest ciphertext without plaintext handling', async () => {
  const {relay, alice, bob} = fixture();
  await relay.presence(alice, {type: 'private-presence', ciphertext: 'A'.repeat(43)}, {}, alice.attached);
  await relay.presence(alice, {type: 'private-presence', ciphertext: 'B'.repeat(43)}, {}, alice.attached);
  await relay.presence(bob, {type: 'private-presence', ciphertext: 'C'.repeat(43)}, {}, bob.attached);
  assert.equal(bob.sent.length, 1);
  await until(() => bob.sent.length >= 2 && alice.sent.length >= 1, 'coalesced peer updates not delivered');
  assert.equal(bob.sent.at(-1).ciphertext, 'B'.repeat(43));
  assert.equal(alice.sent.at(-1).ciphertext, 'C'.repeat(43));
  assert.equal(relay.presencePending.size, 0);
});

test('timer fanout remains behind an outstanding edit transaction', async () => {
  const {relay, alice, bob} = fixture();
  await relay.presence(alice, {type: 'private-presence', ciphertext: 'A'.repeat(43)}, {}, alice.attached);
  let unblock;
  relay.pending = new Promise(resolve => {unblock = resolve;});
  await relay.presence(alice, {type: 'private-presence', ciphertext: 'B'.repeat(43)}, {}, alice.attached);
  assert.notEqual(relay.presenceTimer, null, 'a trailing fanout should be scheduled');
  await until(() => relay.presenceTimer === null, 'trailing fanout was not queued');
  assert.equal(bob.sent.length, 1, 'a delayed fanout cannot leapfrog the transaction queue');
  unblock();
  await relay.pending;
  assert.equal(bob.sent.at(-1).ciphertext, 'B'.repeat(43));
  assert.equal(bob.sent.length, 2);
});

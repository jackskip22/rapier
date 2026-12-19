// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {LiveFrameAdmission, LIVE_FRAME_BUDGET, admitLiveMessage, admittedUtf8Frame} from '../mcp/live-admission.mjs';

const peer = () => ({close() {}});
test('one full-size message can run, but no second frame queues behind its retained bytes', () => {
  const gate = new LiveFrameAdmission();
  const release = gate.take(peer(), 'x'.repeat(4 * 1024 * 1024), 100000);
  assert.equal(typeof release, 'function');
  assert.equal(gate.take(peer(), 'tiny', 100000), null);
  release();
  assert.equal(gate.pending, 0);
  assert.equal(gate.chars, 0);
  assert.equal(typeof gate.take(peer(), 'tiny', 100001), 'function');
});
test('aggregate backlog and one participant are both bounded', () => {
  const gate = new LiveFrameAdmission(), holders = [], socket = peer();
  for (let i = 0; i < LIVE_FRAME_BUDGET.pendingPerDocument; i++) {
    const release = gate.take(peer(), 'x', 100000);
    assert.equal(typeof release, 'function');
    holders.push(release);
  }
  assert.equal(gate.take(socket, 'x', 100001), null);
  holders.shift()();
  assert.equal(typeof gate.take(socket, 'x', 100001), 'function');
  const single = new LiveFrameAdmission(), one = peer(), releases = [];
  for (let i = 0; i < LIVE_FRAME_BUDGET.pendingPerSocket; i++)
    releases.push(single.take(one, 'a', 100000));
  assert.equal(single.take(one, 'a', 100000), null);
  releases.forEach(release => release());
  assert.equal(single.pending, 0);
  holders.forEach(release => release());
});
test('rate limit is per socket and expires without a database operation', () => {
  const gate = new LiveFrameAdmission(), one = peer(), another = peer();
  for (let i = 0; i < LIVE_FRAME_BUDGET.framesPerSocketPerSecond; i++) {
    const release = gate.take(one, 'x', 100000);
    assert.equal(typeof release, 'function');
    release();
  }
  assert.equal(gate.take(one, 'x', 100001), null);
  const release = gate.take(another, 'x', 100001);
  assert.equal(typeof release, 'function');
  release();
  assert.equal(typeof gate.take(one, 'x', 101000), 'function');
});
test('busy peers and queued frames are refused before a large UTF-8 byte scan', () => {
  const large = 'x'.repeat(Math.floor(LIVE_FRAME_BUDGET.frameBytes / 3) + 1);
  const original = String.prototype.charCodeAt;
  let scanned = 0;
  String.prototype.charCodeAt = function (offset) { scanned++; return original.call(this, offset); };
  try {
    const busy = new LiveFrameAdmission();
    const release = busy.take(peer(), 'x'.repeat(LIVE_FRAME_BUDGET.queuedChars), 100000);
    assert.equal(typeof release, 'function');
    assert.equal(busy.take(peer(), large, 100001), null);
    assert.equal(scanned, 0, 'queue refusal must not scan a doomed large frame');
    release();
    assert.equal(busy.pending, 0);
    assert.equal(busy.chars, 0);

    const gate = new LiveFrameAdmission(), socket = peer();
    for (let i = 0; i < LIVE_FRAME_BUDGET.framesPerSocketPerSecond; i++) {
      const accepted = gate.take(socket, 'x', 100000);
      assert.equal(typeof accepted, 'function');
      accepted();
    }
    assert.equal(gate.take(socket, large, 100001), null);
    assert.equal(scanned, 0, 'per-socket rate refusal must not scan a doomed large frame');
    const afterWindow = gate.take(socket, large, 101000);
    assert.equal(typeof afterWindow, 'function', 'legitimate large frame remains supported after window expiry');
    assert.ok(scanned >= large.length, 'admitted large frame is still fully byte-checked');
    afterWindow();
    assert.equal(gate.pending, 0);
    assert.equal(gate.chars, 0);
  } finally {
    String.prototype.charCodeAt = original;
  }
});

test('refusals never invoke the document operation', async () => {
  const gate = new LiveFrameAdmission(), held = [], socket = {
    closed: [], close(code, reason) { this.closed.push([code, reason]); },
  };
  for (let i = 0; i < LIVE_FRAME_BUDGET.pendingPerDocument; i++)
    held.push(gate.take(peer(), 'x', 100000));
  let invoked = false;
  await admitLiveMessage(gate, socket, 'edit', () => {invoked = true;});
  assert.equal(invoked, false);
  assert.deepEqual(socket.closed, [[1013, 'session_busy']]);
  held.forEach(release => release());
  assert.equal(gate.pending, 0);
});
test('a rejected or throwing asynchronous operation cannot strand a reservation', async () => {
  const gate = new LiveFrameAdmission(), socket = peer();
  await assert.rejects(admitLiveMessage(gate, socket, 'edit', async () => {throw Error('failed');}), /failed/);
  assert.equal(gate.pending, 0);
  assert.equal(gate.chars, 0);
  const result = await admitLiveMessage(gate, socket, 'edit', () => 'ok');
  assert.equal(result, 'ok');
  assert.equal(gate.pending, 0);
});
test('invalid binary or outsized input is never admitted', () => {
  const gate = new LiveFrameAdmission(), socket = peer();
  assert.equal(gate.take(socket, new Uint8Array([1, 2])), null);
  assert.equal(gate.take(socket, 'x'.repeat(LIVE_FRAME_BUDGET.frameBytes + 1)), null);
  assert.equal(gate.pending, 0);
});

test('UTF-8 byte admission counts non-ASCII, surrogate pairs and replacements exactly', () => {
  assert.equal(admittedUtf8Frame('ASCII', 5), true);
  assert.equal(admittedUtf8Frame('ASCII', 4), false);
  assert.equal(admittedUtf8Frame('é', 2), true);
  assert.equal(admittedUtf8Frame('é', 1), false);
  assert.equal(admittedUtf8Frame('😀', 4), true);
  assert.equal(admittedUtf8Frame('😀', 3), false);
  assert.equal(admittedUtf8Frame('\ud800', 3), true);
  assert.equal(admittedUtf8Frame('\ud800', 2), false);
  assert.equal(admittedUtf8Frame('aé😀', 7), true);
  assert.equal(admittedUtf8Frame('aé😀', 6), false);
});

test('frame byte admission matches TextEncoder for mixed text and malformed surrogate input', () => {
  const samples = [
    '', 'hello world', 'A'.repeat(21), '\u0000\n\r\\"',
    'é'.repeat(9), 'अ'.repeat(9), '😀'.repeat(9),
    'aé😀\r\n𐀀z', '\ud800', '\udc00', '\ud800x', 'x\udc00', '\ud800\udc00', '\ud800\ud800\udc00',
  ];
  for (const frame of samples) {
    const bytes = new TextEncoder().encode(frame).byteLength;
    assert.equal(admittedUtf8Frame(frame, bytes), true, 'admit exact frame: ' + JSON.stringify(frame));
    if (bytes) assert.equal(admittedUtf8Frame(frame, bytes - 1), false,
      'reject one byte beyond limit: ' + JSON.stringify(frame));
  }
});

// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {privateJsonBytes} from '../kernel/live-private-wire.mjs';
import {jsonUtf8Bytes} from '../kit/json-utf8-bytes.mjs';
import {jsonBytes, LIVE_LIMITS} from '../mcp/live-session.mjs';

const encoded = value => Buffer.byteLength(JSON.stringify(value), 'utf8');

test('shared JSON meter exactly matches native escaped UTF-8 on private and plaintext shapes', () => {
  const sparse = [, undefined, null, 0, '\\', ''];
  const cases = [
    null, true, false, 0, -0, 1.25, 1e21, NaN, Infinity,
    '', '\u0000\b\t\n\f\r\"\\', 'é日😀', '\ud800', '\udc00', '\ud800Z', '😀\udc00',
    sparse,
    {type: 'private-replay', records: [
      {type: 'private-edit', client: 'peer_' + 'a'.repeat(32),
        seq: 1, ciphertext: 'A'.repeat(43), gen: 1, digest: 'b'.repeat(64)},
      {type: 'private-edit', client: 'peer_' + 'c'.repeat(32),
        seq: 2, ciphertext: 'B'.repeat(400), gen: 2, previous: 'd'.repeat(64)},
    ]},
    {empty: [], omitted: undefined, keys: {'é': '\u0007\ud800', '😀': 'line\nnext'},
      large: ['🍄', 1, null, false, {child: '\udc00'}]},
  ];
  for (const value of cases) {
    const expected = encoded(value);
    assert.equal(privateJsonBytes(value), expected, 'private meter exact for ' + String(typeof value));
    assert.equal(jsonUtf8Bytes(value), expected, 'unbounded meter exact');
    assert.equal(jsonBytes(value), expected, 'plaintext frame meter unchanged inside its bound');
    assert.equal(jsonUtf8Bytes(value, expected), expected, 'exact boundary admitted');
    assert.ok(jsonUtf8Bytes(value, Math.max(0, expected - 1)) > expected - 1, 'one-byte-short limit refuses');
  }
});

test('multi-megabyte private record counts exactly without calling TextEncoder.encode', () => {
  const row = {type: 'private-edit', gen: 1042, client: 'peer_' + 'a'.repeat(32),
    seq: 42, previous: 'b'.repeat(64), digest: 'c'.repeat(64),
    ciphertext: 'A'.repeat(2 * 1024 * 1024)};
  const expected = encoded(row);
  assert.ok(expected < LIVE_LIMITS.frameBytes);
  const original = TextEncoder.prototype.encode;
  TextEncoder.prototype.encode = () => {throw new Error('a second full-size UTF-8 allocation is forbidden');};
  try {
    assert.equal(privateJsonBytes(row), expected);
    assert.equal(jsonUtf8Bytes(row), expected);
    assert.ok(jsonUtf8Bytes(row, expected - 1) > expected - 1);
  } finally {
    TextEncoder.prototype.encode = original;
  }
});

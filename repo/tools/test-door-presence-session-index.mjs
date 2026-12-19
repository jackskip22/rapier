// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {LiveSessions} from '../mcp/live-session.mjs';

function fixture(sockets) {
  const live = new LiveSessions({
    ctx: {getWebSockets: () => sockets},
    readJournal: () => [],
    env: {},
  });
  live.valid = socket => socket.attachment;
  return live;
}
const socket = client => ({readyState: 1, attachment: {client}});
const author = (client, name) => ({client, author: {id: client, kind: 'human', name}});

test('presence across 32 peers reads a large retained identity history only once', () => {
  const sockets = Array.from({length: 32}, (_, i) => socket('peer_active_' + i));
  const archived = Array.from({length: 4096}, (_, i) => author('peer_archived_' + i, 'Archived ' + i));
  const current = sockets.map((entry, i) => author(entry.attachment.client, 'Active ' + i));
  const rows = [...archived, ...current];
  let reads = 0;
  const sessions = new Proxy(rows, {get(target, key, receiver) {
    if (typeof key === 'string' && /^(0|[1-9][0-9]*)$/.test(key)) reads++;
    return Reflect.get(target, key, receiver);
  }});
  const live = fixture(sockets);
  const peers = live.presences({live: {sessions}}, {}, {gen: 15});
  assert.equal(peers.length, 32);
  assert.deepEqual(peers.map(p => p.author.name), current.map(p => p.author.name));
  assert.ok(peers.every(p => p.gen === 15 && p.anchor === 0 && p.head === 0 && p.composing === false));
  assert.equal(reads, rows.length, 'presence may index historical identities once, never per socket');
});

test('joined replacement excludes old socket and keeps first matching historical session', () => {
  const client = 'peer_active';
  const old = socket(client), resumed = socket(client), other = socket('peer_other');
  const live = fixture([old, resumed, other]);
  const first = author(client, 'Original'), duplicate = author(client, 'Wrong duplicate');
  const peers = live.presences({live: {sessions: [first, duplicate, author('peer_other', 'Other')]}},
    {}, {gen: 4}, {socket: resumed, attached: resumed.attachment});
  assert.deepEqual(peers.map(p => [p.client, p.author.name]), [
    [client, 'Original'], ['peer_other', 'Other'],
  ]);
});

test('no historical identities are touched when no authenticated peer is present', () => {
  const idle = {readyState: 1, attachment: null};
  const live = fixture([idle]);
  const sessions = new Proxy([], {get() {throw new Error('session-history-read-without-peers');}});
  assert.deepEqual(live.presences({live: {sessions}}, {}, {gen: 9}), []);
});

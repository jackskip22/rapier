// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {LiveSessions} from '../mcp/live-session.mjs';

function row(revision, client, seq = null) {
  const author = {id: client, name: 'Person', kind: 'human'};
  return {id: 'act_' + revision, actor: 'human', author, baseRevision: revision - 1,
    revision, splices: [],
    ...(seq === null ? {} : {live: {client, seq, author, request: {splices: []}}})};
}
const live = () => new LiveSessions({ctx: {}, env: {}});

test('many distinct headless authors require linear journal reads, not reverse scans per act', () => {
  const count = 4096;
  const rows = Array.from({length: count}, (_, index) => row(index + 1, 'author_' + index));
  let indexReads = 0;
  const journal = new Proxy(rows, {get(target, key, receiver) {
    if (typeof key === 'string' && /^(0|[1-9][0-9]*)$/.test(key)) indexReads++;
    return Reflect.get(target, key, receiver);
  }});
  live().fillLive({journal, revision: count, text: ''}, 0, '', 0);
  assert.ok(indexReads <= count * 3, `headless reconstruction read ${indexReads} journal entries for ${count} acts`);
  assert.equal(rows[0].live.seq, 1);
  assert.equal(rows[2048].live.seq, 1);
  assert.equal(rows[count - 1].live.seq, 1);
  assert.equal(rows[count - 1].live.client, 'author_' + (count - 1));
  assert.deepEqual(rows[count - 1].live.request.splices, []);
});

test('a partially prepared history seeds exact per-author sequence numbers from its prefix', () => {
  const rows = [
    row(1, 'author_a', 5), row(2, 'author_b', 9),
    row(3, 'author_a', 6), row(4, 'author_b', 10),
    row(5, 'author_a'), row(6, 'author_b'), row(7, 'author_a'), row(8, 'author_c'),
  ];
  const originalPrefix = rows.slice(0, 4).map(item => item.live);
  live().fillLive({journal: rows, revision: 8, text: ''}, 4, '', 4);
  assert.deepEqual(rows.map(item => item.live.seq), [5, 9, 6, 10, 7, 11, 8, 1]);
  assert.deepEqual(rows.slice(0, 4).map(item => item.live), originalPrefix,
    'already-prepared rows, replay identity and retained Undo references stay untouched');
  assert.equal(rows[4].live.author.id, 'author_a');
  assert.equal(rows[5].live.author.id, 'author_b');
});

test('headless preparation still rejects an inconsistent source revision without inventing a receipt', () => {
  const rows = [row(1, 'author_a'), row(2, 'author_b')];
  rows[1].baseRevision = 7;
  assert.throws(() => live().fillLive({journal: rows, revision: 2, text: ''}, 0, '', 0),
    /journal_source_mismatch/);
  assert.equal(rows[1].live, undefined);
});

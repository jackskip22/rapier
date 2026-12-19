// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import {declarations} from './check-satellite-support.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function harness(blocks) {
  const names = ['_rapierCurrentBodyBlockSpans', '_rapierBlockSourceStart'];
  const ctx = vm.createContext({rapier: {document: {blocks, markdownPrefix: 'P\n', bodySpans: null}}, Map, Set, Object, Array, String, Number, Math});
  vm.runInContext(declarations(readFileSync(resolve(REPO, 'editor/engine.js'), 'utf8'), names) + '\nObject.assign(globalThis, {' + names.join(',') + '});', ctx);
  return ctx;
}
const oracle = (blocks, index) => {
  let at = 2;
  for (let i = 0; i < index; i++) at += blocks[i].raw.length + (i + 1 < blocks.length ? String(blocks[i + 1].leading ?? '\n\n').length : 0);
  return at;
};

test('a block\'s source start reads only the blocks before it', () => {
  let reads = 0;
  const blocks = Array.from({length: 50000}, (_, i) => {
    const raw = 'Block ' + i + ' words.';
    return {id: i + 1, leading: i ? '\n\n' : null, get raw() { reads++; return raw; }};
  });
  const ctx = harness(blocks);
  assert.equal(ctx._rapierBlockSourceStart(5), oracle(blocks, 5));
  const expected = oracle(blocks, 7);
  reads = 0;
  ctx.rapier.document.bodySpans.invalidateFrom(0);
  assert.equal(ctx._rapierBlockSourceStart(7), expected);
  assert(reads <= 8, 'read ' + reads + ' blocks for the eighth one');
});

test('starts agree with spans counted from nothing across splices and edits', () => {
  const blocks = Array.from({length: 300}, (_, i) => ({id: i + 1, leading: i ? (i % 7 ? '\n\n' : '\n\n\n') : null, raw: 'B' + i + ' ' + 'x'.repeat(i % 13)}));
  const ctx = harness(blocks);
  let next = 1000, seed = 7;
  const random = n => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  for (let step = 0; step < 400; step++) {
    const kind = random(4), at = random(blocks.length);
    if (kind === 0) { blocks.splice(at, 0, {id: next++, leading: '\n\n', raw: 'new ' + step}); ctx.rapier.document.bodySpans?.invalidateFrom(at); }
    else if (kind === 1 && blocks.length > 2) { blocks.splice(at, 1); ctx.rapier.document.bodySpans?.invalidateFrom(at); }
    else if (kind === 2) { blocks[at].raw += ' typed'; ctx.rapier.document.bodySpans?.invalidateBlock(blocks[at].id); }
    const probe = random(blocks.length);
    assert.equal(ctx._rapierBlockSourceStart(probe), oracle(blocks, probe), 'step ' + step);
    if (step % 5 === 0) {
      const spans = ctx._rapierCurrentBodyBlockSpans();
      assert.equal(spans.length, blocks.length);
      for (const index of [0, random(blocks.length), blocks.length - 1]) assert.equal(spans[index].start, oracle(blocks, index));
    }
    if (step % 3 === 0) {
      const id = blocks[random(blocks.length)].id, index = blocks.findIndex(block => block.id === id);
      assert.equal(ctx._rapierCurrentBodyBlockSpans([id])[0].start, oracle(blocks, index));
    }
  }
});

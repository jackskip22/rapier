import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import {declarations} from './check-satellite-support.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function makeHarness(blocks, markdownPrefix = 'P\n') {
  const engine = readFileSync(resolve(REPO, 'editor/engine.js'), 'utf8');
  const names = [
    '_rapierCurrentBodyBlockSpans',
    '_rapierBlockSourceStart',
    '_rapierBlockAtSourceOffset',
    '_rapierCanonicalBlocksTouching',
    '_reassignOrderForRange',
    '_rapierBlockSeparator',
  ];
  const ctx = vm.createContext({
    rapier: {
      document: {
        blocks,
        markdownPrefix,
        sourceNewline: '\n',
        bodySpans: null,
      },
    },
    _rapierClamp: (v, lo, hi) => Math.max(lo, Math.min(hi, v)),
    _rapierCanonicalOffsetOfBody: offset => offset + 10,
    Map,
    Set,
    Object,
    Array,
    String,
    Number,
    Math,
    Int32Array,
    Uint32Array,
    Float64Array,
  });
  vm.runInContext(
    declarations(engine, names) + '\nObject.assign(globalThis, {' + names.join(',') + '});',
    ctx
  );
  return ctx;
}

function referenceSpans(blocks, prefixLen) {
  const out = [];
  let cursor = prefixLen;
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (i > 0) cursor += String(b.leading ?? '\n\n').length;
    const start = cursor;
    cursor += String(b.raw || '').length;
    out.push({id: b.id, start, end: cursor});
  }
  return out;
}

test('Fenwick bodySpans serves interleaved head and tail edits and offset queries in O(log N) without rescanning untouched blocks', () => {
  let rawReads = 0;
  const backing = Array.from({length: 20000}, (_, i) => `Section ${i}: station observation text.`);
  const blocks = backing.map((_, i) => ({
    id: i + 1,
    leading: i === 0 ? '' : '\n\n',
    order: i + 1,
    get raw() {
      rawReads++;
      return backing[i];
    },
    set raw(v) {
      backing[i] = v;
    },
  }));
  const ctx = makeHarness(blocks, 'P\n');
  ctx._rapierBlockSourceStart(blocks.length - 1);

  rawReads = 0;
  for (let step = 0; step < 20; step++) {
    const headIdx = 1 + (step % 3);
    backing[headIdx] = `Section ${headIdx}: updated head ${step}.`;
    ctx.rapier.document.bodySpans.invalidateBlock(blocks[headIdx].id);

    const tailIdx = blocks.length - 2 - (step % 3);
    const tailSpan = ctx._rapierCurrentBodyBlockSpans([blocks[tailIdx].id])[0];
    assert.equal(ctx._rapierBlockSourceStart(tailIdx), tailSpan.start);

    const loc = ctx._rapierBlockAtSourceOffset(tailSpan.start + 4);
    assert.equal(loc.index, tailIdx);
    assert.equal(loc.offset, 4);

    const touched = ctx._rapierCanonicalBlocksTouching(tailSpan.start + 10 + 1, tailSpan.end + 10 - 1);
    assert.deepEqual(Array.from(touched), [blocks[tailIdx].id]);

    backing[tailIdx] = `Section ${tailIdx}: updated tail ${step}.`;
    ctx._reassignOrderForRange(tailIdx, 1);
  }

  assert(
    rawReads <= 120,
    `expected O(log N) local updates without rescanning 20,000 blocks (<= 120 raw reads), got ${rawReads}`
  );
  const lastIdx = blocks.length - 1;
  const expected = referenceSpans(blocks, 2);
  assert.equal(ctx._rapierBlockSourceStart(lastIdx), expected[lastIdx].start);
});

test('Fenwick bodySpans matches reference spans across random splices, range reassignments, offset lookups and canonical touching queries', () => {
  const blocks = Array.from({length: 260}, (_, i) => ({
    id: i + 1,
    leading: i ? (i % 5 === 0 ? '\n\n\n' : '\n\n') : '',
    order: i + 1,
    raw: 'Block ' + i + ' ' + 'w'.repeat(i % 17),
  }));
  const ctx = makeHarness(blocks, 'PRE\n');
  let nextId = 5000;
  let seed = 424242;
  const rand = n => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed % Math.max(1, n);
  };

  for (let step = 0; step < 320; step++) {
    const op = rand(6);
    const at = rand(blocks.length);
    if (op === 0) {
      blocks[at].raw = 'Edited ' + step + ' ' + 'z'.repeat(rand(25));
      ctx.rapier.document.bodySpans?.invalidateBlock(blocks[at].id);
    } else if (op === 1) {
      const ins = [
        {id: nextId++, leading: '\n\n', raw: 'Inserted A ' + step},
        ...(rand(2) ? [{id: nextId++, leading: '\n\n\n', raw: 'Inserted B ' + step}] : []),
      ];
      blocks.splice(at, 0, ...ins);
      ctx._reassignOrderForRange(at, ins.length);
    } else if (op === 2 && blocks.length > 3) {
      const delCount = 1 + (rand(2) && at + 2 <= blocks.length ? 1 : 0);
      const removed = blocks.splice(at, delCount);
      ctx._reassignOrderForRange(at, 0);
      for (const r of removed) {
        assert.equal(ctx._rapierCurrentBodyBlockSpans([r.id]).length, 0);
      }
    } else if (op === 3 && blocks.length > 2) {
      const rep = {id: nextId++, leading: at ? '\n\n' : '', raw: 'Replaced ' + step};
      const old = blocks.splice(at, 1, rep)[0];
      ctx._reassignOrderForRange(at, 1);
      assert.equal(ctx._rapierCurrentBodyBlockSpans([old.id]).length, 0);
    } else if (op === 4) {
      blocks.splice(at, 0, {id: nextId++, leading: at ? '\n\n' : '', raw: 'RawSplice ' + step});
      ctx.rapier.document.bodySpans?.invalidateFrom(at);
    } else if (op === 5 && blocks.length > 3) {
      const old = blocks.splice(at, 1)[0];
      ctx.rapier.document.bodySpans?.invalidateFrom(at);
      assert.equal(ctx._rapierCurrentBodyBlockSpans([old.id]).length, 0);
    }

    const ref = referenceSpans(blocks, 4);
    const probeIdx = rand(blocks.length);
    assert.equal(ctx._rapierBlockSourceStart(probeIdx), ref[probeIdx].start);
    const byId = ctx._rapierCurrentBodyBlockSpans([blocks[probeIdx].id]);
    assert.deepEqual(Array.from(byId, s => ({...s})), [ref[probeIdx]]);

    const totalEnd = ref.at(-1).end;
    const probeOffset = rand(totalEnd + 8);
    const loc = ctx._rapierBlockAtSourceOffset(probeOffset);
    let expIdx = ref.findIndex(s => probeOffset <= s.end);
    if (expIdx < 0) expIdx = ref.length - 1;
    assert.equal(loc.index, expIdx);
    assert.equal(loc.block, blocks[expIdx]);

    const cStart = rand(totalEnd + 16);
    const cEnd = rand(3) === 0 ? cStart : cStart + rand(45);
    const expectedTouching = ref
      .filter(s => {
        const first = s.start + 10;
        const last = s.end + 10;
        return cStart === cEnd ? first <= cStart && last >= cStart : first < cEnd && last > cStart;
      })
      .map(s => s.id);
    assert.deepEqual(Array.from(ctx._rapierCanonicalBlocksTouching(cStart, cEnd)), expectedTouching);

    if (step % 20 === 0) {
      assert.deepEqual(Array.from(ctx._rapierCurrentBodyBlockSpans(), s => ({...s})), ref);
    }
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';

function extractFunction(source, name) {
  const idx = source.indexOf('function ' + name + '(');
  if (idx < 0) return '';
  let depth = 0;
  let end = source.indexOf('{', idx);
  for (; end < source.length; end++) {
    if (source[end] === '{') depth++;
    else if (source[end] === '}' && --depth === 0) return source.slice(idx, end + 1);
  }
  throw new Error('Unclosed function ' + name);
}

function makeLayoutSpliceRig() {
  const dom = new JSDOM('<!doctype html><html><body></body></html>');
  const { window } = dom;
  const { document } = window;
  const src = readFileSync(new URL('../layout/browser.js', import.meta.url), 'utf8');
  const pieces = [
    extractFunction(src, '_graphemeUnsafeBreak'),
    extractFunction(src, '_safeGraphemePrefix'),
    extractFunction(src, '_safeGraphemeSuffix'),
    extractFunction(src, 'spliceComposedRun'),
    extractFunction(src, 'reconcileProjected'),
  ].filter(Boolean);

  const replaceCalls = [];
  const origReplaceData = window.Text.prototype.replaceData;
  window.Text.prototype.replaceData = function (offset, count, data) {
    replaceCalls.push({ before: this.data, offset, count, data });
    return origReplaceData.call(this, offset, count, data);
  };

  const ctx = vm.createContext({
    window,
    document,
    Node: window.Node,
    NodeFilter: window.NodeFilter,
    Map,
    Set,
    WeakMap,
    Math,
    String,
    Number,
    Array,
    Object,
    RegExp,
    clamp: (v, lo, hi) => Math.max(lo, Math.min(hi, v)),
    endpoints: new WeakMap(),
  });
  ctx.globalThis = ctx;
  vm.runInContext(
    pieces.join('\n') + '\nglobalThis.spliceComposedRun = spliceComposedRun;\nglobalThis.reconcileProjected = reconcileProjected;',
    ctx
  );
  return { ctx, document, replaceCalls, close: () => dom.window.close() };
}

test('spliceComposedRun never corrupts clusters sharing high surrogates, combining marks, or ZWJ', () => {
  const { ctx, document, close } = makeLayoutSpliceRig();
  try {
    const p1 = document.createElement('p');
    const t1 = document.createTextNode('A \ud83d\ude42 B');
    p1.appendChild(t1);
    const record1 = { paragraph: p1, runs: [{ node: t1, parents: [p1] }] };
    const mapping1 = {
      text: 'A \ud83d\ude42 B',
      record: record1,
      points: [0, 1, 2, 2, 4, 5, 6].map(offset => ({ node: t1, offset, parents: [p1] })),
    };
    assert.equal(ctx.spliceComposedRun(mapping1, 'A \ud83d\ude43 B'), true);
    assert.equal(t1.data, 'A \ud83d\ude43 B');

    const p2 = document.createElement('p');
    const t2 = document.createTextNode('a\u0301');
    p2.appendChild(t2);
    const record2 = { paragraph: p2, runs: [{ node: t2, parents: [p2] }] };
    const mapping2 = {
      text: 'a\u0301',
      record: record2,
      points: [0, 0, 2].map(offset => ({ node: t2, offset, parents: [p2] })),
    };
    assert.equal(ctx.spliceComposedRun(mapping2, 'o\u0301'), true);
    assert.equal(t2.data, 'o\u0301');

    const p3 = document.createElement('p');
    const t3 = document.createTextNode('\ud83d\udc68\u200d\ud83d\udcbb');
    p3.appendChild(t3);
    const record3 = { paragraph: p3, runs: [{ node: t3, parents: [p3] }] };
    const mapping3 = {
      text: '\ud83d\udc68\u200d\ud83d\udcbb',
      record: record3,
      points: [0, 0, 0, 0, 0, 5].map(offset => ({ node: t3, offset, parents: [p3] })),
    };
    assert.equal(ctx.spliceComposedRun(mapping3, '\ud83d\udc69\u200d\ud83d\udcbb'), true);
    assert.equal(t3.data, '\ud83d\udc69\u200d\ud83d\udcbb');
  } finally {
    close();
  }
});

test('reconcileProjected never passes lone surrogates or orphaned combining marks to replaceData', () => {
  const { ctx, document, replaceCalls, close } = makeLayoutSpliceRig();
  try {
    for (const [before, after] of [
      ['A \ud83d\ude42 B', 'A \ud83d\ude43 B'],
      ['Cafe\u0301', 'Cafe\u0300'],
      ['a\u0301', 'o\u0301'],
      ['\ud83d\udc68\u200d\ud83d\udcbb', '\ud83d\udc69\u200d\ud83d\udcbb'],
    ]) {
      replaceCalls.length = 0;
      const live = document.createElement('p');
      live.appendChild(document.createTextNode(before));
      const next = document.createElement('p');
      next.appendChild(document.createTextNode(after));
      ctx.reconcileProjected(live, next);
      assert.equal(live.textContent, after);
      assert.equal(replaceCalls.length, 1);
      const { data } = replaceCalls[0];
      assert.equal(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(data), false);
      assert.equal(/^(?:\p{M}|\u200d)/u.test(data), false);
    }
  } finally {
    close();
  }
});

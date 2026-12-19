import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const sourcePath = new URL('../editor/source-store.js', import.meta.url);

function loadInstrumentedStore() {
  const code = readFileSync(sourcePath, 'utf8').replace(
    'function contentProduct(a, b, prime) {',
    'function contentProduct(a, b, prime) { globalThis.__contentProducts = (globalThis.__contentProducts || 0) + 1;'
  );
  const context = vm.createContext({
    TextEncoder,
    Uint8Array,
    Uint32Array,
    Int32Array,
    Float64Array,
    Array,
    Object,
    Map,
    Set,
    RegExp,
    String,
    Number,
    Math,
    Error,
    Intl,
    Promise,
    Symbol,
    __contentProducts: 0,
  });
  context.globalThis = context;
  vm.runInContext(code, context);
  return context;
}

test('fragmented RapierSourceStore updates prefix and content indices locally in O(log P) and preserves exact coordinates', () => {
  const ctx = loadInstrumentedStore();
  const Store = ctx.RapierSourceStore;
  const seedChunk = 'Line alpha\r\nLine beta 東京 😀\n' + 'x'.repeat(4600) + '\r\n';
  const store = Store.create(seedChunk.repeat(1350));
  for (let i = 0; i < 1350; i++) {
    const at = i * 4620 + 2300;
    if (at + 2 >= store.length) break;
    store.splice(at, store.readSlice(at, at + 1), i % 2 === 0 ? 'Q\r\nR' : 'W');
  }
  const pieceCount = store.view().spans.length;
  assert(pieceCount >= 1200, `expected fragmented store >= 1200 pieces, got ${pieceCount}`);

  ctx.__contentProducts = 0;
  const mid = Math.floor(store.length / 2);
  store.splice(mid, store.readSlice(mid, mid + 1), 'Z');
  const calls = ctx.__contentProducts;
  assert(
    calls < 260,
    `expected O(log P) content/prefix update (< 260 field multiplies for ${pieceCount} pieces), got ${calls}`
  );
});

test('Fenwick prefix index matches reference string oracle across mixed CRLF, Unicode, capture, restore and fork', () => {
  const ctx = loadInstrumentedStore();
  const Store = ctx.RapierSourceStore;
  let ref = 'Start\r\nMiddle café 😀\nEnd\r\n'.repeat(120);
  const store = Store.create(ref);
  let rng = 987654321;
  const rand = n => {
    rng ^= rng << 13;
    rng ^= rng >>> 17;
    rng ^= rng << 5;
    return ((rng >>> 0) % Math.max(1, n));
  };
  const inserts = ['', 'a', '\r', '\n', '\r\n', '漢字😀', 'line1\r\nline2\nline3', 'x'.repeat(5000)];
  const snapshots = [];

  for (let step = 0; step < 220; step++) {
    if (step % 25 === 0) {
      snapshots.push({snap: store.capture(), text: ref, root: store.rootId, cid: store.contentId});
    }
    if (step === 140 && snapshots.length >= 3) {
      const target = snapshots[2];
      target.snap.restore();
      ref = target.text;
      assert.equal(store.read(), ref);
      assert.equal(store.rootId, target.root);
      assert.equal(store.contentId, target.cid);
    }
    const start = rand(ref.length + 1);
    const maxRem = Math.min(24, ref.length - start);
    const remLen = rand(maxRem + 1);
    const oldText = ref.slice(start, start + remLen);
    const newText = inserts[rand(inserts.length)];
    store.splice(start, oldText, newText);
    ref = ref.slice(0, start) + newText + ref.slice(start + remLen);

    if (step % 15 === 0 || step === 219) {
      assert.equal(store.length, ref.length);
      assert.equal(store.read(), ref);
      assert.equal(store.contentId, Store.contentIdOf(ref));
      assert.equal(store.utf8Bytes, Buffer.byteLength(ref, 'utf8'));
      const expectedStarts = [0];
      for (const m of ref.matchAll(/\r\n|\r|\n/g)) expectedStarts.push(m.index + m[0].length);
      assert.equal(store.lineCount, expectedStarts.length);
      assert.deepEqual(Array.from(store.lineStarts()), expectedStarts);
      for (let q = 0; q < 12; q++) {
        const pos = rand(ref.length + 1);
        const line = store.lineAt(pos);
        assert(expectedStarts[line] <= pos);
        if (line + 1 < expectedStarts.length) assert(pos < expectedStarts[line + 1]);
        assert.equal(store.lineStart(line), expectedStarts[line]);
        const proj = store.projectionOffsetFromSource(pos);
        const expectedProj = ref.slice(0, pos).replace(/\r\n/g, '\n').length;
        assert.equal(proj, expectedProj);
        const back = store.sourceOffsetFromProjection(proj);
        assert(back === pos || (pos > 0 && ref[pos - 1] === '\r' && ref[pos] === '\n' && back === pos + 1));
      }
      const forked = store.fork('fork-root-' + step);
      assert.equal(forked.read(), ref);
      assert.equal(forked.contentId, store.contentId);
      assert.equal(forked.rootId, 'fork-root-' + step);
    }
  }
});

import assert from 'node:assert/strict';
import test from 'node:test';
import '../editor/source-store.js';

const Store = globalThis.RapierSourceStore;
const text = ('first 😀 line\r\nsecond line\n' + 'word '.repeat(300)).repeat(800);
const facts = source => ({text: source.read(), length: source.length, bytes: source.utf8Bytes,
  lines: source.lineCount, words: source.wordCount, root: source.rootId, initial: source.initialRootId,
  content: source.contentId, integrity: source.integrity(), starts: [...source.lineStarts()]});
const tick = async () => { for (let n = 0; n < 6; n++) await Promise.resolve(); };
function begin(value = text, options = {}) {
  const waits = [];
  const source = Store.createPending(value, {...options, yield: () => new Promise(resolve => waits.push(resolve))});
  let complete = false;
  source.complete.then(() => { complete = true; }, () => {});
  return {source, waits, completed: () => complete, async release() { waits.shift()?.(); await tick(); }};
}

test('the first prefix and full immutable text are exact without completing all indices', async () => {
  const run = begin(); await tick();
  assert.equal(run.source.read(), text);
  assert.equal(run.source.length, text.length);
  assert.equal(run.source.readSlice(0, 40), text.slice(0, 40));
  assert.equal(run.source.lineAt(25), Store.create(text.slice(0, 100)).lineAt(25));
  assert.equal(run.source.lineStart(1), text.indexOf('\n') + 1);
  assert.equal(run.source.lineEnd(0), text.indexOf('\r'));
  assert.equal(run.completed(), false);
  while (!run.completed()) await run.release();
  assert.deepEqual(facts(run.source), facts(Store.create(text)));
});

test('every source member outside the written prefix allowlist completes before answering', async () => {
  const actions = {
    integrity: s => s.integrity(), integrityAsync: s => s.integrityAsync(),
    contains: s => s.contains('second'), splice: s => s.splice(1, '', 'X'),
    capture: s => s.capture(), view: s => s.view(), fork: s => s.fork(), preview: s => s.preview(),
    lineStarts: s => s.lineStarts(), sourceOffsetFromProjection: s => s.sourceOffsetFromProjection(2),
    projectionOffsetFromSource: s => s.projectionOffsetFromSource(2), warm: s => s.warm(), warmAsync: s => s.warmAsync(),
  };
  const prefix = new Set(['read', 'length', 'readSlice', 'lineAt', 'lineStart', 'lineEnd']);
  const shape = Object.getOwnPropertyDescriptors(Store.create('shape'));
  for (const [name, descriptor] of Object.entries(shape)) {
    if (prefix.has(name)) continue;
    const run = begin(); await tick(); assert.equal(run.completed(), false, name);
    if (descriptor.get) void run.source[name];
    else { assert.equal(typeof actions[name], 'function', 'new member needs a completion oracle: ' + name); await actions[name](run.source); }
    await tick(); assert.equal(run.completed(), true, name + ' exposed a partial fact');
    const expected = Store.create(text); if (name === 'splice') expected.splice(1, '', 'X');
    await run.release();
    assert.deepEqual(facts(run.source), facts(expected), name);
  }
  for (const read of [s => s.readSlice(text.length - 30), s => s.lineAt(text.length - 10),
    s => s.lineStart(1000000), s => s.lineEnd(1000000)]) {
    const run = begin(); await tick(); read(run.source); await tick(); assert.equal(run.completed(), true);
    await run.release(); assert.deepEqual(facts(run.source), facts(Store.create(text)));
  }
});

test('a key at every cooperative boundary finishes once and survives all old build turns and Undo', async () => {
  for (const newline of ['\n', '\r\n']) {
    const value = ('Words 😀 and more.' + newline).repeat(40000);
    for (let boundary = 0; boundary < Math.ceil(value.length / (4 * Store.PIECE_CHARS)); boundary++) {
      const run = begin(value); await tick();
      for (let n = 0; n < boundary; n++) await run.release();
      const expected = Store.create(value);
      const at = Math.min(value.length, boundary * 4 * Store.PIECE_CHARS + 13);
      run.source.splice(at, '', 'typed 😀\r\n'); expected.splice(at, '', 'typed 😀\r\n');
      await run.source.complete; await run.release();
      assert.deepEqual(facts(run.source), facts(expected), newline + ':' + boundary);
      run.source.splice(at, 'typed 😀\r\n', ''); expected.splice(at, 'typed 😀\r\n', '');
      assert.deepEqual(facts(run.source), facts(expected), 'inverse edit exact');
      const saved = run.source.capture(); run.source.splice(0, '', 'next'); saved.restore();
      assert.deepEqual(facts(run.source), facts(expected), 'captured Undo exact');
    }
  }
});

test('abandonment rejects completion even while its scheduled turn never returns', async () => {
  const control = new AbortController(), run = begin(text, {signal: control.signal});
  await tick(); control.abort();
  await assert.rejects(run.source.complete, {name: 'AbortError'});
  assert.throws(() => run.source.read(), {name: 'AbortError'});
  await run.release();
  await assert.rejects(run.source.complete, {name: 'AbortError'});
});

test('the initial history baseline is installed synchronously before a key finishes preparation', async () => {
  let baseline = null, calls = 0;
  const run = begin(text, {onReady: store => { calls++; baseline = facts(store); }});
  await tick(); assert.equal(baseline, null);
  run.source.splice(0, '', 'first key 😀\r\n');
  assert.ok(baseline, 'the first edit needs its original history baseline');
  assert.deepEqual(baseline, facts(Store.create(text)));
  assert.equal(calls, 1);
  await run.source.complete; await run.release();
  assert.equal(calls, 1);
  assert.equal(run.source.read(), 'first key 😀\r\n' + text);
});

test('a refused initial baseline rejects completion and prevents the triggering edit', async () => {
  let original;
  const failure = new Error('opening superseded');
  const run = begin(text, {onReady: store => { original = store; throw failure; }});
  await tick();
  assert.throws(() => run.source.splice(0, '', 'must not land'), error => error === failure);
  await assert.rejects(run.source.complete, error => error === failure);
  assert.equal(original.read(), text);
  assert.throws(() => run.source.read(), error => error === failure);
  await run.release(); assert.equal(original.read(), text);
});

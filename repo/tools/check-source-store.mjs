import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { rejects } from 'node:assert/strict';
import { sourceStoreCostCells } from './witnesses/_source-store-cost-cells.mjs';
import { sourceStoreBurstCells } from './witnesses/_source-store-burst-cells.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
await import(pathToFileURL(resolve(root, 'editor/source-store.js')).href);
const Store = globalThis.RapierSourceStore;
if (!Store) throw new Error('editor/source-store.js did not set globalThis.RapierSourceStore');

const results = [];
function check(name, fn) {
  try {
    fn();
    results.push({ name, ok: true });
  } catch (error) {
    results.push({ name, ok: false, problem: (error && error.stack) || String(error) });
  }
}
async function checkAsync(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
  } catch (error) {
    results.push({ name, ok: false, problem: (error && error.stack) || String(error) });
  }
}
function assert(cond, message) { if (!cond) throw new Error(message || 'assertion failed'); }
function assertEqual(actual, expected, message) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a !== e) throw new Error((message ? message + ': ' : '') + `expected ${e}, got ${a}`);
}
function assertThrowsCode(fn, code, message) {
  try {
    fn();
  } catch (error) {
    if (error && error.code === code) return;
    throw new Error((message ? message + ': ' : '') + `expected code ${code}, got ${error && error.code}`);
  }
  throw new Error((message ? message + ': ' : '') + `expected a throw with code ${code}, nothing thrown`);
}

check('create: empty store', () => {
  const store = Store.create('');
  assertEqual(store.length, 0);
  assertEqual(store.read(), '');
  assertEqual(store.readSlice(0, 0), '');
});

check('create/read: plain ascii', () => {
  const text = 'hello world';
  const store = Store.create(text);
  assertEqual(store.read(), text);
  assertEqual(store.length, text.length);
  assertEqual(store.utf8Bytes, text.length);
});

check('readSlice: interior, boundary and out-of-range clamping', () => {
  const text = 'abcdefgh';
  const store = Store.create(text);
  assertEqual(store.readSlice(2, 5), 'cde');
  assertEqual(store.readSlice(0, text.length), text);
  assertEqual(store.readSlice(0, 0), '');
  assertEqual(store.readSlice(text.length, text.length), '');
  assertEqual(store.readSlice(-5, 3), 'abc', 'negative start clamps to 0');
  assertEqual(store.readSlice(3, 999), 'defgh', 'end beyond length clamps to length');
  assertEqual(store.readSlice(6, 2), '', 'end before start clamps to start, not negative');
});

check('CRLF: stored verbatim, read/readSlice see both bytes', () => {
  const text = 'a\r\nb\r\nc';
  const store = Store.create(text);
  assertEqual(store.read(), text);
  assertEqual(store.length, text.length);
  assertEqual(store.readSlice(1, 3), '\r\n');
});

check('astral characters: length counts UTF-16 units, utf8Bytes counts bytes', () => {
  const text = 'a\u{1F600}b';
  const store = Store.create(text);
  assertEqual(store.length, 4);
  assertEqual(store.utf8Bytes, 1 + 4 + 1);
  assertEqual(store.read(), text);
});

check('source line and word facts preserve exact coordinates through edits and rollback', () => {
  let text = 'one\r\ntwo\rthree\n\n' + 'word '.repeat(14000) + '\r\nlast\u00a0word\u2028end';
  const store = Store.create(text);
  const verify = current => {
    const value = current.read(), starts = [0];
    assertEqual(current.contentId, Store.contentIdOf(value), 'fragment content equals whole text');
    for (const match of value.matchAll(/\r\n?|\n/g)) starts.push(match.index + match[0].length);
    assertEqual(current.lineCount, starts.length);
    assertEqual(current.wordCount, value.trim() ? value.trim().split(/\s+/).length : 0);
    for (let line = 0; line < starts.length; line++) {
      assertEqual(current.lineStart(line), starts[line]);
      assertEqual(current.lineAt(starts[line]), line);
      if (line) assertEqual(current.lineAt(starts[line] - 1), line - 1);
    }
    assertEqual(current.lineStart(starts.length), value.length);
  };
  verify(store);
  const saved = store.capture(), fork = store.fork();
  for (const [at, count, inserted] of [[3, 2, '\r'], [4, 0, '\n'], [65535, 1, '\r\n'],
    [65536, 0, 'x'], [0, 3, ''], [1, 0, '\n'], [5, 6, 'words together'], [2, 1, '\u2003']]) {
    const removed = text.slice(at, at + count);
    store.splice(at, removed, inserted);
    text = text.slice(0, at) + inserted + text.slice(at + count);
    assertEqual(store.read(), text);
    verify(store);
  }
  verify(fork);
  saved.restore();
  assertEqual(store.read(), fork.read());
  verify(store);
  for (const at of [1023, 1024, 1025, 2047, 2048, 2049, 65535, 65536]) {
    for (const inserted of ['\u2003', 'word', '\r\n']) {
      store.splice(at, store.readSlice(at, at + 1), inserted);
      verify(store);
    }
  }
  saved.restore();
  assertEqual(store.read(), fork.read());
  verify(store);
});

check('contains: literal marker presence survives edits, piece joins and case folding', () => {
  let queries = ['data:image/', '<!-- md-comments:v1 ', '<!--'];
  let text = 'x'.repeat(Store.PIECE_CHARS - 5) + 'DATA:IMAGE/ <!-- md-comments:v1 record --> İi Σς KK [A.*] aaaa' +
    'x'.repeat(Store.PIECE_CHARS + 2);
  const store = Store.create(text);
  const verify = () => {
    for (const needle of queries) {
      assertEqual(store.contains(needle), text.includes(needle), 'exact ' + needle);
      const pattern = new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      assertEqual(store.contains(needle, true), pattern.test(text), 'folded ' + needle);
    }
  };
  const edit = (at, count, inserted) => {
    store.splice(at, text.slice(at, at + count), inserted);
    text = text.slice(0, at) + inserted + text.slice(at + count);
    verify();
  };
  verify();
  edit(0, 0, 'prefix');
  assert(store.fork().contains('data:image/', true), 'a fresh fork finds a marker across piece boundaries');
  edit(text.indexOf('DATA:IMAGE/'), 11, 'data:imXage/');
  edit(text.indexOf('data:imXage/') + 7, 1, '');
  edit(text.indexOf('<!-- md-comments:v1 '), 4, '<!-');
  edit(text.indexOf('<!-') + 3, 0, '-');
  edit(text.indexOf('aaaa') + 1, 2, '');
  edit(Store.PIECE_CHARS - 1, 3, '\r\n');
  let seed = 31;
  const random = max => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % max; };
  const fragments = ['DATA:IMAGE/', '<!--', ' md-comments:v1 ', 'aaa', 'İi', 'Σς', '[A.*]', ''];
  for (let index = 0; index < 80; index++) {
    const at = random(text.length + 1);
    edit(at, Math.min(random(12), text.length - at), fragments[random(fragments.length)]);
  }
  queries = ['', 'aaa', '[A.*]', 'i', 'İ', 'Σ', 'ς', 'K', 'K', 'x'.repeat(300)];
  verify();
  edit(0, 0, 'İi Σς KK [A.*] aaaa ');
  assertEqual(store.read(), text, 'presence never changes source');
});

check('contains: captures, rollback and forks keep independent marker facts', () => {
  const store = Store.create('before <!-- after DATA:IMAGE/');
  assert(store.contains('<!--'));
  assert(store.contains('data:image/', true));
  assert(!store.contains('<!-- md-comments:v1 '));
  const saved = store.capture(), fork = store.fork();
  store.splice(7, '<!--', 'none');
  assert(!store.contains('<!--'));
  assert(fork.contains('<!--'));
  fork.splice(0, '', '<!-- md-comments:v1 ');
  assert(fork.contains('<!-- md-comments:v1 '));
  assert(!store.contains('<!-- md-comments:v1 '));
  saved.restore();
  assert(store.contains('<!--'));
  assert(!store.contains('<!-- md-comments:v1 '));
  const original = store.read();
  store.splice(7, '', 'new ');
  store.splice(7, 'new ', '');
  assert(store.contains('<!--'));
  assertEqual(store.read(), original, 'forward/inverse source bytes');
  assertEqual(saved.read(), original, 'captured source bytes');
});

check('splice: insert in the middle', () => {
  const store = Store.create('helloworld');
  const row = store.splice(5, '', ' ');
  assertEqual(row, { pos: 5, removed: '', inserted: ' ' });
  assertEqual(store.read(), 'hello world');
  assertEqual(store.length, 11);
  assertEqual(store.utf8Bytes, 11);
});

check('splice: delete a range', () => {
  const store = Store.create('hello cruel world');
  store.splice(5, ' cruel', '');
  assertEqual(store.read(), 'hello world');
});

check('splice: replace a range', () => {
  const store = Store.create('hello world');
  store.splice(6, 'world', 'there');
  assertEqual(store.read(), 'hello there');
});

check('splice: insert at position 0 and at end', () => {
  const store = Store.create('bcd');
  store.splice(0, '', 'a');
  assertEqual(store.read(), 'abcd');
  store.splice(store.length, '', 'e');
  assertEqual(store.read(), 'abcde');
});

check('splice: delete the whole document', () => {
  const store = Store.create('abc');
  store.splice(0, 'abc', '');
  assertEqual(store.read(), '');
  assertEqual(store.length, 0);
});

check('splice: mismatched removed text throws target_changed', () => {
  const store = Store.create('hello world');
  assertThrowsCode(() => store.splice(0, 'goodbye', 'hi'), 'target_changed');
});

check('splice: astral character deleted whole, byte accounting correct', () => {
  const store = Store.create('a\u{1F600}b');
  assertEqual(store.utf8Bytes, 6);
  store.splice(1, '\u{1F600}', 'Z');
  assertEqual(store.read(), 'aZb');
  assertEqual(store.utf8Bytes, 3);
});

check('splice: editing right next to an astral character does not corrupt it', () => {
  const store = Store.create('x\u{1F600}y\u{1F601}z');
  store.splice(0, 'x', 'XX');
  assertEqual(store.read(), 'XX\u{1F600}y\u{1F601}z');
  const beforeLen = store.length;
  store.splice(store.length - 1, 'z', 'ZZ');
  assertEqual(store.read(), 'XX\u{1F600}y\u{1F601}ZZ');
  assertEqual(store.length, beforeLen + 1);
});

check('splice: many small edits keep read() and length consistent', () => {
  const store = Store.create('0123456789');
  let expected = '0123456789';
  const ops = [[3, '3', 'X'], [0, '0', ''], [5, '', 'YY'], [store.length, '', 'end']];
  for (const [pos, removed, inserted] of ops) {
    store.splice(pos, removed, inserted);
    expected = expected.slice(0, pos) + inserted + expected.slice(pos + removed.length);
  }
  assertEqual(store.read(), expected);
  assertEqual(store.length, expected.length);
});

check('integrity: same text yields the same fact from two independent stores', () => {
  const a = Store.create('the quick brown fox');
  const b = Store.create('the quick brown fox');
  assertEqual(a.integrity(), b.integrity());
});

check('integrity: different text yields a different fact', () => {
  const a = Store.create('abc');
  const b = Store.create('abd');
  assert(JSON.stringify(a.integrity()) !== JSON.stringify(b.integrity()), 'facts should differ');
});

check('rootId: same text (no restored root) yields the same rootId', () => {
  const a = Store.create('same text here');
  const b = Store.create('same text here');
  assertEqual(a.rootId, b.rootId);
});

check('rootId: a restored root id is honored verbatim until the first splice', () => {
  const store = Store.create('abc', 'restored-root-123');
  assertEqual(store.rootId, 'restored-root-123');
  assertEqual(store.initialRootId, 'restored-root-123');
});

check('rootId: splice moves rootId deterministically via rootAfter', () => {
  const a = Store.create('hello');
  const b = Store.create('hello');
  const priorRoot = a.rootId;
  assertEqual(priorRoot, b.rootId);
  a.splice(0, 'hello', 'world');
  b.splice(0, 'hello', 'world');
  assertEqual(a.rootId, b.rootId, 'same edit from the same root gives the same new root');
  assertEqual(a.rootId, Store.rootAfter(priorRoot, { pos: 0, removed: 'hello', inserted: 'world' }),
    'rootAfter(priorRoot, row) reproduces the store\'s own new root');
  assert(a.rootId !== priorRoot, 'rootId must actually move after a splice');
});

check('rootId: two different edits from the same root give different new roots', () => {
  const a = Store.create('hello');
  const b = Store.create('hello');
  a.splice(0, 'hello', 'world');
  b.splice(0, 'hello', 'there');
  assert(a.rootId !== b.rootId, 'different edits must not collide');
});

check('initialRootId: constant across splices while rootId moves', () => {
  const store = Store.create('one two three');
  const initial = store.initialRootId;
  store.splice(0, 'one', 'ONE');
  assertEqual(store.initialRootId, initial, 'initialRootId must not move');
  assert(store.rootId !== initial, 'rootId must have moved');
  store.splice(0, 'ONE', 'one');
  assertEqual(store.initialRootId, initial, 'initialRootId still constant after a second splice');
});

check('saved content: source fingerprints retain the independent two-prime remainder contract', () => {
  const oracle = text => {
    let a = 0, b = 0;
    for (let at = 0; at < text.length; at++) {
      const unit = text.charCodeAt(at) + 1;
      a = (a * 65537 + unit) % 2147483647;
      b = (b * 65539 + unit) % 2147483629;
    }
    return text.length + ':' + a.toString(36) + ':' + b.toString(36);
  };
  const units = Array.from({length: 65536}, (_, code) => String.fromCharCode(code));
  const text = '\ufeff' + units.join('') + '\r\n' + units.reverse().join('') + '😀\r\n';
  const store = Store.create(text), expected = oracle(text), saved = store.capture();
  assertEqual(Store.contentIdOf(text), expected);
  assertEqual(store.contentId, expected);
  for (const at of [0, 255, 256, 1023, 65535, 65536, text.length - 1]) {
    const removed = store.readSlice(at, at + 1);
    store.splice(at, removed, '\ud800\udc00\uffff\u0000');
    assertEqual(store.contentId, oracle(store.read()));
    store.splice(at, '\ud800\udc00\uffff\u0000', removed);
    assertEqual(store.contentId, expected);
  }
  store.splice(256, '', '\r\n');
  assertEqual(store.fork().contentId, oracle(store.read()));
  saved.restore();
  assertEqual(store.read(), text);
  assertEqual(store.contentId, expected);
});

check('saved content: inverse edits, fragments and restored stores keep content identity independent of history', () => {
  for (const boundary of ['\r\n', '😀', '\ud800', '\udc00', '\u0000']) {
    const text = 'a'.repeat(65535) + boundary + 'b'.repeat(70000);
    const store = Store.create(text), saved = store.capture(), fork = store.fork();
    assert(typeof store.contentId === 'string', 'content identity is available');
    for (const at of [0, 255, 256, 1023, 4095, 65535, 65536, text.length - 1]) {
      const removed = text.slice(at, at + 1);
      store.splice(at, removed, '界');
      assert(store.contentId !== saved.contentId, 'changed bytes differ from the saved content');
      assertEqual(store.contentId, Store.contentIdOf(store.read()));
      store.splice(at, '界', removed);
      assertEqual(store.read(), text);
      assert(store.rootId !== saved.rootId, 'restoring text must not rewind authored history');
      assertEqual(store.contentId, saved.contentId, 'the inverse returns to saved content');
    }
    store.splice(17, '', 'extra');
    assertEqual(fork.contentId, saved.contentId, 'fork retains its own content');
    saved.restore();
    assertEqual(store.contentId, saved.contentId, 'capture restores content identity');
    assertEqual(Store.create(text, 'a-different-history').contentId, saved.contentId);
  }
});

check('saved content: distant Unicode swaps cannot hide behind periodic binary hashes', () => {
  for (const distance of [256, 4096, 65536, 1048576]) {
    const text = 'A' + 'x'.repeat(distance - 1) + '\u2041';
    const store = Store.create(text), saved = store.contentId;
    store.splice(0, 'A', '\u2041');
    store.splice(distance, '\u2041', 'A');
    assert(store.contentId !== saved, 'a distant swap must remain a changed document');
    assertEqual(store.contentId, Store.contentIdOf(store.read()));
    store.splice(0, '\u2041', 'A');
    store.splice(distance, 'A', '\u2041');
    assertEqual(store.contentId, saved, 'the inverse restores the saved content');
  }
});

check('capture/restore: round trip restores text, length, rootId', () => {
  const store = Store.create('abcdef');
  const rootBefore = store.rootId;
  const snapshot = store.capture();
  store.splice(0, 'abcdef', 'xyz');
  assert(store.read() !== 'abcdef', 'sanity: the edit actually happened');
  assertEqual(snapshot.read(), 'abcdef', 'the captured snapshot is unaffected by later edits');
  assertEqual(snapshot.rootId, rootBefore);
  snapshot.restore();
  assertEqual(store.read(), 'abcdef');
  assertEqual(store.length, 6);
  assertEqual(store.rootId, rootBefore);
  assertEqual(store.integrity(), snapshot.integrity());
});

check('capture/restore: later edits after a restore do not affect the snapshot', () => {
  const original = '\ufeff' + 'a'.repeat(Store.PIECE_CHARS - 2) + '😀\r\nmixed\rlf\n\ud800end\udc00';
  const expected = '\ufeffb' + original.slice(2), fact = Store.textIntegrity(expected);
  for (const cache of ['cold', 'read', 'warm']) {
    const store = Store.create(original, 'admitted-history');
    store.integrity();
    store.splice(1, 'a', 'b');
    if (cache === 'read') store.read();
    if (cache === 'warm') store.integrity();
    const key = store.cacheKey, root = store.rootId;
    const snapshot = store.capture(), fork = store.fork();
    assert(fork.cacheKey === key, 'fork inherits the exact revision');
    assertThrowsCode(() => store.splice(1, 'wrong', 'x'), 'target_changed');
    assert(store.cacheKey === key, 'refusal keeps the source revision');
    assertEqual(store.rootId, root, 'refusal keeps the history root');
    store.splice(1, 'b', 'c');
    store.splice(1, 'c', 'b');
    assert(store.cacheKey !== key, 'equal text from inverses is a different revision');
    assert(store.rootId !== root, 'equal text does not rewind history');
    const inverse = store.capture();
    store.splice(1, 'b', 'd');
    assertEqual(store.integrity(), Store.textIntegrity('\ufeffd' + original.slice(2)));
    assertEqual(inverse.read(), expected, 'equal-text capture keeps its own exact source');
    assertEqual(inverse.integrity(), fact, 'equal-text capture verifies its own checksum');
    assertEqual(snapshot.read(), expected, 'later edits leave captured source exact');
    assertEqual(snapshot.integrity(), fact);
    assertEqual(fork.integrity(), fact);
    snapshot.restore();
    assert(store.cacheKey === key, 'restoration reactivates the captured revision');
    assertEqual(store.rootId, root);
    assertEqual(store.integrity(), fact);
    store.splice(Store.PIECE_CHARS - 1, '', '界');
    const edited = expected.slice(0, Store.PIECE_CHARS - 1) + '界' + expected.slice(Store.PIECE_CHARS - 1);
    assertEqual(store.read(), edited);
    assertEqual(store.integrity(), Store.textIntegrity(edited));
    assertEqual(store.utf8Bytes, new TextEncoder().encode(edited).length);
    fork.splice(1, 'b', 'f');
    assertEqual(fork.read(), '\ufefff' + original.slice(2));
    assertEqual(snapshot.read(), expected, 'snapshot stays exact after both owners edit');
    assertEqual(snapshot.integrity(), fact);
  }
});

check('capture/reuseText: exact replay reuses bytes and integrity without rewinding revision or history', () => {
  const original = '\ufeff' + 'a'.repeat(Store.PIECE_CHARS - 2) + '😀\r\nmixed\rlf\n\ud800end\udc00';
  for (const cache of ['cold', 'read', 'warm']) {
    const store = Store.create(original), opening = store.capture();
    store.splice(1, '', 'H'); store.splice(2, '', 'i');
    const expected = original.slice(0, 1) + 'Hi' + original.slice(1);
    if (cache === 'read') store.read();
    if (cache === 'warm') store.integrity();
    const typed = store.capture(), typedKey = store.cacheKey;
    opening.restore(); store.splice(1, '', 'Hi');
    const replayKey = store.cacheKey, replayRoot = store.rootId;
    assert(replayKey !== typedKey, 'The coalesced replay has its own source revision.');
    assert(replayRoot !== typed.rootId, 'Two keystrokes and their one-splice publication have distinct path roots.');
    assertEqual(typed.reuseText(), true);
    assert(store.cacheKey === replayKey, 'Reuse cannot rewind the revision.');
    assertEqual(store.rootId, replayRoot, 'Reuse cannot replace the history root.');
    assertEqual(store.read(), expected); assertEqual(store.integrity(), Store.textIntegrity(expected));
    store.splice(1, 'H', 'h');
    const changedKey = store.cacheKey, changedRoot = store.rootId;
    assertEqual(typed.reuseText(), false, 'Equal length is not evidence of equal authored bytes.');
    assert(store.cacheKey === changedKey); assertEqual(store.rootId, changedRoot);
    assertEqual(store.read(), original.slice(0, 1) + 'hi' + original.slice(1));
    store.splice(1, 'h', 'H');
    assertEqual(typed.reuseText(), true, 'Exact equal-text inverses may reuse text, while keeping their own root.');
    assertEqual(store.integrity(), Store.textIntegrity(expected));
    store.splice(1, '', 'longer'); assertEqual(typed.reuseText(), false);
    assertEqual(typed.read(), expected, 'Later edits cannot alter the captured source.');
  }
});

check('source cost: indexed splits and restored forks retain exact bytes and history', sourceStoreCostCells);
check('source bursts: only successful owned rows can seal the history root', sourceStoreBurstCells);

check('fork: starts with the same content and rootId, then diverges independently', () => {
  const store = Store.create('shared text');
  const forked = store.fork();
  assertEqual(forked.read(), store.read());
  assertEqual(forked.rootId, store.rootId);
  store.splice(0, 'shared', 'SHARED');
  assertEqual(forked.read(), 'shared text', 'editing the original must not affect the fork');
  forked.splice(0, 'shared', 'diverged');
  assertEqual(store.read(), 'SHARED text', 'editing the fork must not affect the original');
});

check('projectionOffsetFromSource / sourceOffsetFromProjection: LF-only text is the identity', () => {
  const store = Store.create('ab\ncd\nef');
  for (let source = 0; source <= store.length; source++) {
    const projection = store.projectionOffsetFromSource(source);
    assertEqual(projection, source, `LF-only text should not collapse anything at ${source}`);
    assertEqual(store.sourceOffsetFromProjection(projection), source);
  }
});

check('projectionOffsetFromSource: a CRLF pair collapses to one projected position', () => {
  const store = Store.create('ab\r\ncd\r\nef');
  assertEqual(store.projectionOffsetFromSource(0), 0);
  assertEqual(store.projectionOffsetFromSource(2), 2);
  assertEqual(store.projectionOffsetFromSource(4), 3);
  assertEqual(store.projectionOffsetFromSource(store.length), 8);
});

check('sourceOffsetFromProjection: round-trips back across a CRLF pair', () => {
  const store = Store.create('ab\r\ncd\r\nef');
  for (let projected = 0; projected <= 8; projected++) {
    const source = store.sourceOffsetFromProjection(projected);
    assertEqual(store.projectionOffsetFromSource(source), projected,
      `projection ${projected} -> source ${source} must project back to ${projected}`);
  }
});

check('splice: refuses to push the document over MAX_BYTES, with code document_too_large', () => {
  const big = 'a'.repeat(Store.MAX_BYTES - 10);
  const store = Store.create(big);
  const key = store.cacheKey, root = store.rootId;
  assertEqual(store.utf8Bytes, Store.MAX_BYTES - 10);
  const preview = store.preview();
  assertThrowsCode(() => preview.splice(0, '', 'x'.repeat(20)), 'document_too_large');
  assertEqual(preview.read(), big, 'refused preview is atomic');
  assertThrowsCode(() => store.splice(0, '', 'x'.repeat(20)), 'document_too_large');
  assertEqual(store.length, big.length);
  assertEqual(store.utf8Bytes, Store.MAX_BYTES - 10);
  assertEqual(store.read(), big);
  assertEqual(store.rootId, root, 'refusal preserves the history root');
  assert(store.cacheKey === key, 'refusal preserves the exact revision');
});

check('splice: an insert that lands exactly at MAX_BYTES is not refused', () => {
  const big = 'a'.repeat(Store.MAX_BYTES - 10);
  const store = Store.create(big);
  const preview = store.preview();
  preview.splice(0, '', 'x'.repeat(10));
  assertThrowsCode(() => preview.splice(0, '', '\ud800'), 'document_too_large');
  assertEqual(preview.read(), 'x'.repeat(10) + big, 'preview accounts for the prior insertion at the byte ceiling');
  store.splice(0, '', 'x'.repeat(10));
  assertEqual(preview.read(), store.read());
  assertEqual(store.utf8Bytes, Store.MAX_BYTES);
});

check('warm(): computing rootId/utf8Bytes eagerly does not change their value', () => {
  const a = Store.create('lazy semantics matter');
  const b = Store.create('lazy semantics matter');
  b.warm();
  assertEqual(a.rootId, b.rootId);
  assertEqual(a.utf8Bytes, b.utf8Bytes);
});

const sourceFacts = store => [store.rootId, store.initialRootId, store.contentId, store.integrity(), store.utf8Bytes, store.read()];
const nextTask = () => new Promise(resolve => setImmediate(resolve));
await checkAsync('warmAsync(): exact source identity across Unicode and newline boundaries', async () => {
  const texts = ['', ...['\r\n', '😀', '\ud800', '\udc00'].map(boundary =>
    'a'.repeat(65535) + boundary + 'tail')];
  for (const text of texts) {
    const expected = Store.create(text), actual = Store.create(text);
    assertEqual(await actual.warmAsync({yield: nextTask}), true);
    assertEqual(sourceFacts(actual), sourceFacts(expected));
  }
});

await checkAsync('warmAsync(): cancellation retains exact source and identity', async () => {
  const text = 'a'.repeat(65535) + '😀tail';
  const store = Store.create(text), controller = new AbortController();
  await rejects(store.warmAsync({signal: controller.signal, yield: async () => {
    controller.abort(); await nextTask();
  }}), {name: 'AbortError'});
  assertEqual(sourceFacts(store), sourceFacts(Store.create(text)));
});

await checkAsync('warmAsync(): a concurrent edit cannot install stale source facts', async () => {
  const text = '\ufeff' + 'a'.repeat(65534) + '😀\r\ntail\rend\n';
  for (const inverse of [false, true]) {
    const actual = Store.create(text), expected = Store.create(text);
    let changed = false;
    assertEqual(await actual.warmAsync({yield: async () => {
      if (!changed) {
        changed = true;
        actual.splice(1, 'a', 'b'); expected.splice(1, 'a', 'b');
        if (inverse) { actual.splice(1, 'b', 'a'); expected.splice(1, 'b', 'a'); }
      }
      await nextTask();
    }}), false, 'a changed revision invalidates preparation even if its text is equal');
    assertEqual(sourceFacts(actual), sourceFacts(expected));
  }
});

await checkAsync('integrityAsync(): exact content facts survive piece edits, capture, fork and restore', async () => {
  for (const text of ['', ...['\r\n', '😀', '\ud800', '\udc00'].map(boundary =>
    'a'.repeat(65535) + boundary + 'tail')]) {
    const store = Store.create(text);
    store.splice(0, '', '界\r\n');
    const expected = '界\r\n' + text, fact = Store.textIntegrity(expected);
    assertEqual(await store.integrityAsync({yield: nextTask}), fact);
    assertEqual(store.integrity(), fact);
    const saved = store.capture(), fork = store.fork();
    store.splice(0, '界', '😀');
    assertEqual(await store.integrityAsync({yield: nextTask}), Store.textIntegrity('😀\r\n' + text));
    assertEqual(saved.integrity(), fact);
    assertEqual(await fork.integrityAsync({yield: nextTask}), fact);
    saved.restore();
    assertEqual(await store.integrityAsync({yield: nextTask}), fact);
    assertEqual(store.read(), expected);
  }
});

await checkAsync('integrityAsync(): cancellation and replacement cannot publish stale content facts', async () => {
  const text = 'a'.repeat(65535) + '😀tail';
  const cancelled = Store.create(text), controller = new AbortController();
  await rejects(cancelled.integrityAsync({signal: controller.signal, yield: async () => {
    controller.abort(); await nextTask();
  }}), {name: 'AbortError'});
  assertEqual(sourceFacts(cancelled), sourceFacts(Store.create(text)));
  const actual = Store.create(text), expected = Store.create(text);
  assertEqual(await actual.integrityAsync({yield: async () => {
    actual.splice(0, 'a', '界'); await nextTask();
  }}), null);
  expected.splice(0, 'a', '界');
  assertEqual(sourceFacts(actual), sourceFacts(expected));
  actual.splice(0, '界', 'b');
  expected.splice(0, '界', 'b');
  const saved = actual.capture();
  assertEqual(await actual.integrityAsync({yield: async () => {
    saved.restore(); await nextTask();
  }}), null);
  assertEqual(sourceFacts(actual), sourceFacts(expected));
});

await checkAsync('utf8Bytes: exact UTF-8 count across piece and chunk boundaries, sync and prepared', async () => {
  for (const text of ['', ...['\r\n', '😀', '\ud800', '\udc00'].map(boundary =>
    'a'.repeat(65535) + boundary + 'tail'), 'a'.repeat(4095) + '😀' + 'é'.repeat(5000)]) {
    const bytes = new TextEncoder().encode(text).length;
    assertEqual(Store.create(text).utf8Bytes, bytes);
    assertEqual((await Store.createAsync(text, {yield: nextTask})).utf8Bytes, bytes);
    assertEqual(sourceFacts(Store.create(text)), sourceFacts(await Store.createAsync(text, {yield: nextTask})));
  }
});

check('textIntegrity/fnv1a32: deterministic and consistent with each other', () => {
  const text = 'consistency check';
  const fact = Store.textIntegrity(text);
  assertEqual(fact.chars, text.length);
  assertEqual(fact.fnv, Store.fnv1a32(text));
  assertEqual(Store.textIntegrity(text), fact, 'calling it again must give the same fact');
});

await checkAsync('lineStarts: every line start, across pieces, CR, CRLF and splices', async () => {
  const lines = [];
  for (let i = 0; i < 40000; i++) lines.push('line ' + i + ' ' + 'x'.repeat(i % 37));
  const naive = text => { const out = [0]; for (let at = 0; at < text.length; at++) { const c = text.charCodeAt(at); if (c === 13 && text.charCodeAt(at + 1) === 10) { at++; out.push(at + 1); } else if (c === 10 || c === 13) out.push(at + 1); } return out; };
  for (const text of [lines.join('\n'), lines.join('\r\n') + '\r\n', lines.join('\r'), '', 'one line']) {
    const store = await Store.createAsync(text);
    assertEqual(Array.from(store.lineStarts()), naive(text), 'created');
    for (let n = 1; n < store.lineCount; n++) assert(store.lineStart(n) === store.lineStarts()[n] || n > 50, 'lineStart agrees');
    if (text.length > 1000) {
      store.splice(70000, store.readSlice(70000, 70005), 'new\nlines\nhere');
      store.splice(10, '', '\n');
      assertEqual(Array.from(store.lineStarts()), naive(store.read()), 'spliced');
    }
  }
});
check('purity: source-store.js never reads the wall clock', () => {
  const text = readFileSync(resolve(root, 'editor/source-store.js'), 'utf8');
  const withoutComments = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  const clockPattern = /\bDate\s*\.\s*now\b|\bnew\s+Date\s*\(|\bperformance\s*\.\s*now\b|\bsetTimeout\b|\bsetInterval\b|\brequestAnimationFrame\b|\bDate\s*\(\s*\)/;
  const match = clockPattern.exec(withoutComments);
  assert(!match, 'found a clock read: ' + (match && match[0]));
});
check('purity: RapierSourceStore itself exposes no clock-shaped member', () => {
  for (const key of Object.keys(Store)) {
    assert(typeof Store[key] !== 'function' || !/now|time|clock/i.test(key), `suspicious member name: ${key}`);
  }
});

const workerSource = readFileSync(resolve(root, 'editor/recovery-worker.mjs'), 'utf8');
const textChangeSource = workerSource.slice(workerSource.indexOf('function textChange(before, after) {'));
const textChange = new Function(textChangeSource.slice(0, textChangeSource.indexOf('\n}\n') + 2) + '\nreturn textChange;')();
function viewCorpora() {
  const astral = '\u{1F600}', edge = 'x'.repeat(65535) + astral + 'y'.repeat(65534) + astral + 'z';
  return {
    lf: '# Title\n\nWords and more words.\n'.repeat(9000),
    crlf: '# Title\r\n\r\nWords and more words.\r\n'.repeat(9000),
    loneCr: 'line\rline\r\rline\n'.repeat(12000),
    bom: '﻿---\ntitle: x\n---\n' + 'body\n'.repeat(30000),
    astralEdges: edge + edge,
    frontmatterOnly: '---\ntitle: only\n---\n',
    empty: '',
    repeated: 'a'.repeat(200000),
  };
}
check('view: changeFrom equals the worker textChange over random splices, adjacent and distant', () => {
  let seed = 7;
  const random = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % Math.max(1, n); };
  const inserts = ['', 'a', '\r\n', '\n', '\r', '\u{1F600}', '\ud83d', 'aa', 'x\r\ny', 'é', 'Words '];
  for (const [name, text] of Object.entries(viewCorpora())) {
    const store = Store.create(text);
    const first = store.view();
    let previous = first;
    for (let step = 0; step < 120; step++) {
      const value = store.read(), at = random(value.length + 1), removed = value.slice(at, at + random(24));
      store.splice(at, removed, inserts[random(inserts.length)]);
      const now = store.view();
      assertEqual(now.read(), store.read(), name + ' view reads the store');
      assertEqual(now.changeFrom(previous), textChange(previous.read(), now.read()), name + ' adjacent step ' + step);
      if (step % 15 === 0) assertEqual(now.changeFrom(first), textChange(first.read(), now.read()), name + ' distant step ' + step);
      previous = now;
    }
    assertEqual(first.read(), text, name + ': an earlier view keeps its own text through later splices');
    assertEqual(first.changeFrom(first), {start: text.length, removed: 0, inserted: ''}, name + ' unchanged');
  }
});
check('view: one view per revision; a splice or a restore gives another', () => {
  const store = Store.create('one two three');
  const first = store.view();
  assert(store.view() === first, 'an unchanged store gives the same view');
  const saved = store.capture();
  store.splice(3, '', '!');
  const second = store.view();
  assert(second !== first && second.read() === 'one! two three' && first.read() === 'one two three', 'a splice gives a new view');
  saved.restore();
  const third = store.view();
  assert(third !== second && third.read() === 'one two three', 'a restore gives a view of the restored text');
});
check('view: parts never end on a high surrogate before its low, join to read(), and the view offers no restore', () => {
  for (const [name, text] of Object.entries(viewCorpora())) {
    const store = Store.create(text);
    store.splice(Math.min(3, text.length), '', '\u{1F600}');
    const view = store.view(), parts = [...view.parts()];
    assertEqual(parts.join(''), view.read(), name + ' parts join to the text');
    parts.forEach((part, index) => assert(index === parts.length - 1 || (part.charCodeAt(part.length - 1) & 0xfc00) !== 0xd800,
      name + ': part ' + index + ' ends on a high surrogate'));
    assert(!('restore' in view) && Object.isFrozen(view), name + ': the view is frozen and has no restore');
  }
});
await checkAsync('view: integrityAsync over the view\'s own spans equals textIntegrity of its text, after later splices too', async () => {
  for (const [name, text] of Object.entries(viewCorpora())) {
    const store = Store.create(text);
    store.splice(0, '', 'head ');
    const view = store.view(), expected = Store.textIntegrity(view.read());
    store.splice(0, 'head ', '');
    assertEqual(await view.integrityAsync({yield: () => Promise.resolve()}), expected, name);
  }
});

let passed = 0, failed = 0;
for (const row of results) {
  if (row.ok) { console.log('PASS ' + row.name); passed++; }
  else { console.log('FAIL ' + row.name); console.log('     ' + row.problem); failed++; }
}
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);

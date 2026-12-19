import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {resolve, dirname} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {mixedDocument} from './probes/editor-speed.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..');

const docText = mixedDocument(3950).text;
const docBytes = new TextEncoder().encode(docText);
assert(docBytes.byteLength >= 1048576);
const expectedDocHex = createHash('sha256').update(docBytes).digest('hex');

test('sha256State, createSHA256, sha256Parts, and sha256 allocate zero per-call buffers and match node:crypto on 1 MB input', async () => {
  const OrigU32 = globalThis.Uint32Array;
  const OrigU8 = globalThis.Uint8Array;
  const OrigDV = globalThis.DataView;
  const OrigTE = globalThis.TextEncoder;

  let counting = false;
  const counts = {Uint32Array: 0, Uint8Array: 0, DataView: 0, TextEncoder: 0};

  class TrackedU32 extends OrigU32 {
    constructor(...a) { super(...a); if (counting) counts.Uint32Array++; }
  }
  class TrackedU8 extends OrigU8 {
    constructor(...a) { super(...a); if (counting) counts.Uint8Array++; }
  }
  class TrackedDV extends OrigDV {
    constructor(...a) { super(...a); if (counting) counts.DataView++; }
  }
  class TrackedTE extends OrigTE {
    constructor(...a) { super(...a); if (counting) counts.TextEncoder++; }
  }

  globalThis.Uint32Array = TrackedU32;
  globalThis.Uint8Array = TrackedU8;
  globalThis.DataView = TrackedDV;
  globalThis.TextEncoder = TrackedTE;

  try {
    const mod = await import(pathToFileURL(resolve(REPO, 'kit/ledger/hash.mjs')).href + '?t=' + Date.now());
    const slices = [];
    for (let i = 0; i < docBytes.byteLength; i += 16384) {
      slices.push(new TrackedU8(docBytes.buffer, docBytes.byteOffset + i, Math.min(16384, docBytes.byteLength - i)));
    }
    const parts = [];
    const step = Math.ceil(docText.length / 32);
    for (let i = 0; i < docText.length; i += step) parts.push(docText.slice(i, i + step));

    mod.createSHA256().update('warm').digest();

    counting = true;
    for (let i = 0; i < 5; i++) {
      assert.equal(mod.createSHA256().update(docText).digest(), expectedDocHex);
      assert.equal(mod.sha256(docText), expectedDocHex);
      assert.equal(mod.sha256Parts(parts), expectedDocHex);
      const st = mod.sha256State();
      for (const chunk of slices) st.update(chunk);
      assert.equal(st.finish(), expectedDocHex);
    }
    counting = false;

    assert.deepEqual(counts, {Uint32Array: 0, Uint8Array: 0, DataView: 0, TextEncoder: 0});
  } finally {
    counting = false;
    globalThis.Uint32Array = OrigU32;
    globalThis.Uint8Array = OrigU8;
    globalThis.DataView = OrigDV;
    globalThis.TextEncoder = OrigTE;
  }
});

test('concurrent interleaved hashers, surrogate splits, padding boundaries, and abandoned states preserve exact SHA-256 digests', async () => {
  const mod = await import(pathToFileURL(resolve(REPO, 'kit/ledger/hash.mjs')).href);

  for (const len of [0, 1, 54, 55, 56, 57, 63, 64, 65, 119, 120, 127, 128, 129, 32767, 32768, 32769, 65536]) {
    const buf = new Uint8Array(len);
    for (let i = 0; i < len; i++) buf[i] = (i * 131 + 17) & 0xff;
    const st = mod.sha256State();
    st.update(buf.subarray(0, Math.floor(len / 3)));
    st.update(buf.subarray(Math.floor(len / 3)));
    assert.equal(st.finish(), createHash('sha256').update(buf).digest('hex'), 'byte boundary len=' + len);
  }

  const emoji = 'prefix-' + '👩🏽‍💻🌱🚀'.repeat(6000) + '-suffix';
  const expectedEmoji = createHash('sha256').update(Buffer.from(emoji, 'utf8')).digest('hex');
  const hSplit = mod.createSHA256();
  for (let i = 0; i < emoji.length; i += 7) hSplit.update(emoji.slice(i, i + 7));
  assert.equal(hSplit.digest(), expectedEmoji);

  const hA = mod.createSHA256();
  const hB = mod.createSHA256();
  const hC = mod.sha256State();
  hA.update('alpha-');
  hB.update('beta-');
  hC.update(new TextEncoder().encode('gamma-'));
  hA.update('one');
  hC.update(new TextEncoder().encode('three'));
  hB.update('two');
  assert.equal(hA.digest(), createHash('sha256').update('alpha-one').digest('hex'));
  assert.equal(hB.digest(), createHash('sha256').update('beta-two').digest('hex'));
  assert.equal(hC.finish(), createHash('sha256').update('gamma-three').digest('hex'));

  const abandoned = mod.sha256State();
  abandoned.update(new Uint8Array([1, 2, 3, 4, 5]));
  assert.throws(() => abandoned.update('invalid'));
  assert.equal(mod.sha256('after-abandoned'), createHash('sha256').update('after-abandoned').digest('hex'));
});

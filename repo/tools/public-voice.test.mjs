import test from 'node:test';
import assert from 'node:assert/strict';
import {gzipSync} from 'node:zlib';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {checkPublicVoice, createVoiceReader, exactWordHits, proseVoiceHits, publicVoiceFileHits, voiceHits} from './public-voice.mjs';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {encodeBase124} from './base124.mjs';
import {publicVoiceCells} from './witnesses/_public-source-cells.mjs';

const group = text => '/* RAPIER_VENDOR_GROUP bytes=' + Buffer.byteLength(text) + ' stored=gzip+base124 */\n'
  + encodeBase124(gzipSync(Buffer.from(text))) + '\n/* RAPIER_VENDOR_GROUP_END */';

test('packed spans cover every decoded byte exactly once before clean-text reuse', () => {
  const safe = 'const ready=true;'.padEnd(32, ' '), hostile = 'const message="founder";'.padEnd(32, ' ');
  const text = safe + hostile, read = createVoiceReader();
  const withSpans = rows => group(text) + rows.map(([offset, bytes], index) =>
    '\n/* RAPIER_VENDOR_SPAN source' + index + ' offset=' + offset + ' bytes=' + bytes + ' */').join('')
    + '\n/* RAPIER_VENDOR_SPANS_END */';
  const valid = withSpans([[0, 32], [32, 32]]);
  assert.equal(voiceHits(valid).filter(hit => hit.kind === 'founder').length, 1);
  for (const path of ['first.mjs', 'second.mjs']) assert.deepEqual(read(valid, path), voiceHits(valid, path));
  assert.deepEqual(voiceHits(withSpans([[0, 0], [0, 32], [32, 0], [32, 32], [64, 0]])), voiceHits(valid),
    'empty source files preserve the same complete partition');
  for (const [name, rows] of [
    ['duplicate', [[0, 32], [0, 32]]],
    ['gap', [[0, 32], [33, 32]]],
    ['overlap', [[0, 32], [31, 32]]],
    ['outside', [[0, 32], [99999, 32]]],
    ['first gap', [[1, 32], [32, 32]]],
    ['unsafe offset', [[0, 32], [9007199254740992, 32]]],
    ['unsafe length', [[0, 9007199254740992]]],
    ['incomplete', [[0, 32]]],
    ['too long', [[0, 65]]],
  ]) {
    const invalid = withSpans(rows);
    assert.throws(() => voiceHits(invalid), /Packed voice spans differ/, name);
    for (const path of ['first.mjs', 'second.mjs']) assert.throws(() => read(invalid, path), /Packed voice spans differ/, name);
  }
});

test('exact clean-text reuse keeps hostile source, prose, span and malformed-payload refusals', async () => {
  const read = createVoiceReader(), safe = 'function ratio(I,u){return I/4+I/4**u;}';
  for (const path of ['first.mjs', 'second.mjs']) {
    for (const text of [safe, group(safe), group(safe) + '\nconst message="founder";',
      'const message="S/2";', 'const x=1; // handover/private.md', group('docs/private-probe.md'),
      '<p>S/2</p><script>' + safe + '</script>', group(safe) + '\n/* RAPIER_VENDOR_SPAN source offset=0 bytes=1 */']) {
      let expected;
      try { expected = voiceHits(text, path); }
      catch (error) { assert.throws(() => read(text, path), {message: error.message}); continue; }
      assert.deepEqual(read(text, path), expected);
      assert.deepEqual(read(text, path), expected, 'a repeated refusal still reports its current path');
    }
  }
  assert.deepEqual(read(group(safe)), []);
  assert.throws(() => read(group(safe).replace('bytes=' + Buffer.byteLength(safe), 'bytes=1')));
  assert.equal(await publicVoiceCells(fileURLToPath(new URL('../', import.meta.url))), 33);
});

test('a power of a literal divides like the literal, and a sentence still refuses', () => {
  assert.deepEqual(voiceHits('function f(O,u){return O/4**u;}', 'w.mjs'), []);
  assert.equal(voiceHits('const note = "see O/4 for why";', 'w.mjs').length, 1);
});

test('a clean result never bypasses UTF-8 admission', () => {
  const read = createVoiceReader(), bytes = Buffer.from('const ready=true;');
  assert.deepEqual(publicVoiceFileHits(bytes, 'ordinary.mjs', read), []);
  assert.throws(() => publicVoiceFileHits(Buffer.from([0xff]), 'invalid.txt', read), /refused: invalid.txt/);
});

test('the EmDash listing\'s own ./docs paths pass; private records beside or inside them still refuse', () => {
  const kinds = text => voiceHits(text, 'repo/images/jxl/v7/examples/emdash/registry/emdash-plugin.jsonc').map(hit => hit.kind);
  assert.deepEqual(kinds('"description": { "file": "./docs/description.md" },'), []);
  assert.ok(kinds('"file": "./docs/intent.md"').includes('private record'));
  assert.ok(kinds('see ./docs/faq.md handover/secret.md').includes('private record'));
  assert.ok(kinds('docs/faq.md').includes('private record'));
  assert.ok(voiceHits('"file": "./docs/faq.md"', 'repo/unrelated/notice.md').some(hit => hit.kind === 'private record'));
});

test('one cached reader keeps the listing exception to its own path, in either order and staging-relative', () => {
  const text = '"description": { "file": "./docs/description.md" },', listing = 'examples/emdash/registry/emdash-plugin.jsonc';
  const refused = hits => hits.some(hit => hit.kind === 'private record');
  const first = createVoiceReader();
  assert.equal(refused(first(text, listing)), false);
  assert.equal(refused(first(text, 'repo/unrelated/notice.md')), true);
  const second = createVoiceReader();
  assert.equal(refused(second(text, 'repo/unrelated/notice.md')), true);
  assert.equal(refused(second(text, 'repo/images/jxl/v7/' + listing)), false);
});

test('the prose check reads Markdown and type declarations, not minified code', t => {
  const root = mkdtempSync(join(tmpdir(), 'voice-prose-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  mkdirSync(join(root, 'dist')); mkdirSync(join(root, 'integrations/vscode'), {recursive: true}); mkdirSync(join(root, 'types'));
  writeFileSync(join(root, 'dist/upload.worker.mjs'), 'function bf(e,t,r){return wf(2,e,t,r+(NB-1)*t)}\n');
  writeFileSync(join(root, 'types/index.d.mts'), '/** Returns the file. */\nexport function encode(): void;\n');
  writeFileSync(join(root, 'integrations/vscode/README.md'), '- **JPEGs, lossless.** The original JPEG comes back byte for byte.\n');
  assert.deepEqual(proseVoiceHits(root).map(hit => [hit.path, hit.line, hit.kind]), [['integrations/vscode/README.md', 1, 'byte flourish']]);
  { const log = console.log; console.log = () => {}; try { assert.equal(checkPublicVoice(root, {prose: true}).length, 1, 'wording is a notice, never a stop'); } finally { console.log = log; } }
  writeFileSync(join(root, 'integrations/vscode/README.md'), '- **JPEGs, lossless.** The original JPEG comes back exactly.\n');
  assert.doesNotThrow(() => checkPublicVoice(root, {prose: true}));
});

test('no staged file says "bit for bit" or "byte for byte", code included', () => {
  const root = mkdtempSync(join(tmpdir(), 'exact-words-'));
  try {
    mkdirSync(join(root, 'dist'));
    writeFileSync(join(root, 'README.md'), 'A JPEG restores exactly.\n');
    writeFileSync(join(root, 'dist', 'a.mjs'), '// the same picture\n// restores the JPEG bit for bit\n');
    writeFileSync(join(root, 'notes.txt'), 'Byte-for-byte equal.\n');
    writeFileSync(join(root, 'pic.png'), 'byte for byte');
    assert.deepEqual(exactWordHits(root).map(hit => [hit.path, hit.line]).sort(), [['dist/a.mjs', 2], ['notes.txt', 1]]);
  } finally { rmSync(root, {recursive: true, force: true}); }
});

test('a division by a decimal and a long base64 string literal are code and data, never process references', () => {
  assert.deepEqual(voiceHits('function f(M){return M<=.04045?M/12.92:((M+.055)/1.055)**2.4;}', 'p.js'), []);
  const table = 'BhGABNL/zf/F/77/sf+k/5j/j/+P/5X/p/+4/8v/rhksA9T/0//P/8r/xP++/7j/tv+2/73/xv/T/97/NwZbAtb/1//U/' + 'A'.repeat(600) + 'P/0T/7F/77==';
  assert.deepEqual(voiceHits('export const CSF = "' + table + '";', 'm.mjs'), []);
  assert.equal(voiceHits('// see M/12 for why\nconst a = 1;', 'p.js').length, 1);
  assert.equal(voiceHits('const note = "see P/0 and T/7";', 'm.mjs').length, 2);
  assert.equal(voiceHits('const s = "' + 'A'.repeat(300) + ' see P/0";', 'm.mjs').length, 1);
});

test('BYTE_FLOURISH matches bit-exact and bit identical without matching bit-depth phrases like 8-bit exact', t => {
  const root = mkdtempSync(join(tmpdir(), 'voice-bit-depth-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  for (const flourish of ['Writes a bit-exact output.\n', 'Keeps a bit identical stream.\n', 'A (bit-exact) frame.\n']) {
    writeFileSync(join(root, 'README.md'), flourish);
    assert.deepEqual(proseVoiceHits(root).map(hit => [hit.path, hit.line, hit.kind]), [['README.md', 1, 'byte flourish']], flourish);
    { const log = console.log; console.log = () => {}; try { assert.equal(checkPublicVoice(root, {prose: true}).length, 1, 'wording is a notice, never a stop'); } finally { console.log = log; } }
  }
  for (const depth of ['Exact 8-bit page screenshots.\n', 'An 8-bit exact alpha mask.\n', '16-bit identical channels and 10-bit exact samples.\n']) {
    writeFileSync(join(root, 'README.md'), depth);
    assert.deepEqual(proseVoiceHits(root), [], depth);
    assert.doesNotThrow(() => checkPublicVoice(root, {prose: true}));
  }
});

test('canonical binary base64 table literals do not trigger short process-ref false positives', () => {
  const bytes = readFileSync(new URL('../images/jxl/unified-meter-bytes.mjs', import.meta.url));
  assert.deepEqual(publicVoiceFileHits(bytes, 'images/jxl/unified-meter-bytes.mjs'), []);
  assert.equal(voiceHits('export const BAD = "F/77";', 'table.mjs').length, 1);
  const asciiB64 = 'F/77/' + Buffer.from('A'.repeat(120)).toString('base64').slice(5);
  assert.equal(voiceHits(`export const TEXT = "${asciiB64}";`, 'table.mjs').some(hit => hit.kind === 'process ref'), true);
});

// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {gzipSync} from 'node:zlib';
import {encodeBase124, decodeBase124} from './base124.mjs';
import {packedHeader, packedPlainText} from './packed-header.mjs';

function loadPackedReader() {
  const loader = readFileSync(new URL('./runtime-loader.js', import.meta.url), 'utf8');
  const start = loader.indexOf('function _rapierPackedReader()');
  const end = loader.indexOf('const _rapierPacked = _rapierPackedReader();');
  assert.ok(start >= 0 && end > start);
  const ctx = vm.createContext({
    TextEncoder, TextDecoder, Uint8Array, Blob, ReadableStream, DecompressionStream, Set, Error, Number,
    encodeBase124, decodeBase124, packedHeader, packedPlainText,
    decodeTextPack: b => b,
  });
  return vm.runInContext(loader.slice(start, end) + '\n_rapierPackedReader()', ctx);
}

function escapePlain(text) {
  return text
    .replace(/\x01/g, '\x01\x01')
    .replace(/</g, '\x01l')
    .replace(/\r/g, '\x01r')
    .replace(/\0/g, '\x01z');
}

function makePlainEnvelope(spans) {
  const enc = new TextEncoder();
  let offset = 0;
  const markers = [];
  const texts = [];
  for (const s of spans) {
    const bytes = enc.encode(s.text);
    markers.push(`/* RAPIER_VENDOR_SPAN ${s.name} offset=${offset} bytes=${bytes.byteLength} */`);
    offset += bytes.byteLength;
    texts.push(s.text);
  }
  const escaped = escapePlain(texts.join(''));
  return `/* RAPIER_VENDOR_GROUP bytes=${offset} stored=plain */\n${escaped}\n/* RAPIER_VENDOR_GROUP_END */\n` +
    markers.join('\n') + `\n/* RAPIER_VENDOR_SPANS_END */\n`;
}

test('inflate with bytesOnly=true omits UTF-16 .source string for .js spans while keeping .html .source', async () => {
  const reader = loadPackedReader();
  const env = makePlainEnvelope([
    {name: 'rapier-ui.html', text: '<div>hello</div>'},
    {name: 'rapier-editor.js', text: 'const x = 42;\n'.repeat(6000)},
  ]);
  const spans = await reader.inflate('rapier-editor-runtime', env, null, true);
  assert.equal(spans.length, 2);
  assert.equal(spans[0].name, 'rapier-ui.html');
  assert.equal(spans[0].source, '<div>hello</div>');
  assert.equal(spans[1].name, 'rapier-editor.js');
  assert.equal('source' in spans[1], false, 'bytesOnly .js span must not allocate or retain .source string');
  assert.equal(spans[1].bytes.byteLength, 'const x = 42;\n'.length * 6000);
});

test('inflate with bytesOnly=true still rejects invalid UTF-8 across 64 KiB chunk boundaries', async () => {
  const reader = loadPackedReader();
  const bad = new Uint8Array(70000);
  bad.fill(0x61);
  bad[65535] = 0xc2;
  bad[65536] = 0x20;
  const encoded = encodeBase124(gzipSync(bad));
  const text = `/* RAPIER_VENDOR_GROUP bytes=${bad.byteLength} stored=gzip+base124 */\n${encoded}\n/* RAPIER_VENDOR_GROUP_END */\n` +
    `/* RAPIER_VENDOR_SPAN rapier-editor.js offset=0 bytes=${bad.byteLength} */\n/* RAPIER_VENDOR_SPANS_END */\n`;
  await assert.rejects(() => reader.inflate('rapier-editor-runtime', text, null, true), /rapier-editor\.js/);
});

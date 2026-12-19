// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {gzipSync} from 'node:zlib';
import {fileURLToPath} from 'node:url';
import {dirname, resolve} from 'node:path';
import vm from 'node:vm';
import {encodeBase124} from './base124.mjs';
import {createPaintPNGCodec} from '../draw/paint-png.mjs';

const toolsDir = dirname(fileURLToPath(import.meta.url));
const repoDir = resolve(toolsDir, '..');

function buildPackedReaderContext(BrokenBlob) {
  const base124Src = readFileSync(resolve(toolsDir, 'base124.mjs'), 'utf8').replace(/^export /gm, '');
  const textPackSrc = readFileSync(resolve(toolsDir, 'text-pack.mjs'), 'utf8').replace(/^export /gm, '');
  const headerSrc = readFileSync(resolve(toolsDir, 'packed-header.mjs'), 'utf8').replace(/^export /gm, '');
  const loaderSrc = readFileSync(resolve(toolsDir, 'runtime-loader.js'), 'utf8');
  const fnStart = loaderSrc.indexOf('function _rapierPackedReader()');
  const fnEnd = loaderSrc.indexOf('\nconst _rapierPacked = _rapierPackedReader();');
  assert.ok(fnStart >= 0 && fnEnd > fnStart, 'locate _rapierPackedReader in runtime-loader.js');
  const readerFnSrc = loaderSrc.slice(fnStart, fnEnd).replace(
    '/* RAPIER_PACKED_READER */',
    `${base124Src}\n${textPackSrc}\n${headerSrc}`,
  );
  const ctx = vm.createContext({
    Blob: BrokenBlob,
    ReadableStream,
    DecompressionStream,
    CompressionStream,
    Response,
    TextEncoder,
    TextDecoder,
    Uint8Array,
    Uint16Array,
    Int16Array,
    ArrayBuffer,
    DataView,
    Error,
    Number,
    Math,
    String,
    Set,
  });
  vm.runInContext(`${readerFnSrc}\nglobalThis.reader = _rapierPackedReader();`, ctx);
  return ctx.reader;
}

function makeOpaqueOriginBlobClass() {
  return class OpaqueWorkerBlob extends Blob {
    stream() {
      return new ReadableStream({
        start(controller) {
          controller.error(new Error('The I/O read operation failed.'));
        },
      });
    }
  };
}

test('runtime-loader _rapierPackedReader inflates gzip+base124 groups without Blob.prototype.stream in file:// workers', async () => {
  const reader = buildPackedReaderContext(makeOpaqueOriginBlobClass());
  const spanSource = 'globalThis.markdownit = function () { return "ok"; };\n';
  const raw = Buffer.from(spanSource, 'utf8');
  const gz = gzipSync(raw);
  const b124 = encodeBase124(new Uint8Array(gz));
  const envelope =
    `/* RAPIER_VENDOR_GROUP bytes=${raw.length} stored=gzip+base124 */\n` +
    `${b124}\n` +
    `/* RAPIER_VENDOR_GROUP_END */\n` +
    `/* RAPIER_VENDOR_SPAN markdown-it.min.js offset=0 bytes=${raw.length} */\n`;

  const spans = await reader.inflate('lib-markdownit', envelope, null);
  assert.equal(spans.length, 1);
  assert.equal(spans[0].name, 'markdown-it.min.js');
  assert.equal(spans[0].source, spanSource);
});

test('paint-png verifiedBytes and paint-raster worker deflate avoid Blob.prototype.stream in file:// workers', async () => {
  const origStream = Blob.prototype.stream;
  Blob.prototype.stream = function () {
    return new ReadableStream({
      start(controller) {
        controller.error(new Error('The I/O read operation failed.'));
      },
    });
  };
  try {
    const codec = createPaintPNGCodec();
    const px = {
      width: 2,
      height: 1,
      data: Uint8ClampedArray.of(77, 99, 211, 0, 251, 13, 99, 1),
    };
    const pngBytes = await codec.verifiedBytes(px);
    const decoded = await codec.decode(pngBytes);
    assert.deepEqual([...decoded.data], [...px.data]);

    const paintRasterSrc = readFileSync(resolve(repoDir, 'images/paint-raster.mjs'), 'utf8');
    const workMatch = /function paintPNGWork\(makePNG\)\s*\{[\s\S]*?\n\}/.exec(paintRasterSrc);
    assert.ok(workMatch, 'locate paintPNGWork in images/paint-raster.mjs');

    let posted = null;
    const workerScope = {
      Blob,
      ReadableStream,
      CompressionStream,
      DecompressionStream,
      Response,
      Uint8Array,
      Uint32Array,
      Uint8ClampedArray,
      Float64Array,
      DataView,
      Error,
      Number,
      Math,
      String,
      Array,
      atob,
      btoa,
      postMessage(msg) {
        posted = msg;
      },
    };
    workerScope.globalThis = workerScope;
    vm.runInNewContext(`(${workMatch[0]})(${createPaintPNGCodec.toString()});`, workerScope);

    const sample = Uint8Array.from({length: 256}, (_, i) => (i * 19) & 255);
    await workerScope.onmessage({data: {operation: 'deflate', value: sample}});
    assert.equal(posted?.error, undefined);
    assert.ok(posted?.result instanceof Uint8Array && posted.result.byteLength > 0);
  } finally {
    Blob.prototype.stream = origStream;
  }
});

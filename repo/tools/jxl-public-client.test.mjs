// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readdirSync, readFileSync} from 'node:fs';
import {join, relative, resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {deflateSync} from 'node:zlib';
import {inspectJPEGXL} from '../images/header.mjs';
import {inspectRaster, inspectHEIF} from '../images/raster.mjs';
import {admitRefractionRenditions} from '../draw/refraction-rendition.mjs';

const repo = fileURLToPath(new URL('..', import.meta.url)), codec = join(repo, 'images/jxl');
export const PUBLIC_ENTRIES = Object.freeze(['rapier', 'max', 'still', 'capture', 'upload', 'offline', 'codec', 'decode', 'jpeg', 'metadata', 'animation',
  'format', 'polyfill', 'wasm'].map(name => `images/jxl/v7/${name}.mjs`));
const SKIP = new Set(['node_modules', 'dist', 'images/jxl', 'tools', 'android/app/build', 'vendor',
  'windows/converter/folder-speed.test.mjs',
  'draw/paint-layer-encoder.mjs',
  'mcp/svg-export.mjs']);
function* sources(dir) {
  for (const entry of readdirSync(dir, {withFileTypes: true})) {
    const path = join(dir, entry.name), name = relative(repo, path);
    if (entry.name.startsWith('.') || SKIP.has(name) || SKIP.has(entry.name)) continue;
    if (entry.isDirectory()) yield* sources(path);
    else if (/\.(?:mjs|js|cjs)$/.test(entry.name)) yield name;
  }
}
const SPECIFIER = /(?:\bimport\s*(?:[\w*{},\s]+\s*from\s*)?|\bimport\s*\(\s*|\bexport\s*[\w*{},\s]+\s*from\s*)['"]([^'"]+)['"]/g;
export function privateImports(file, text) {
  const out = [];
  for (const [, specifier] of text.matchAll(SPECIFIER)) {
    if (!specifier.startsWith('.')) continue;
    const target = relative(repo, resolve(dirname(join(repo, file)), specifier));
    if (target.startsWith('images/jxl/') && !PUBLIC_ENTRIES.includes(target)) out.push(target);
  }
  return out;
}

test('no file outside images/jxl/ imports the encoder\'s internals', () => {
  const found = {};
  for (const file of sources(repo)) {
    const hits = privateImports(file, readFileSync(join(repo, file), 'utf8'));
    if (hits.length) found[file] = hits;
  }
  assert.deepEqual(Object.entries(found), [], 'imports of rapier-jxl internals: ' + Object.entries(found).map(([file, hits]) => `${file} -> ${hits.join(', ')}`).join('; '));
});

test('the gate sees each import form', () => {
  const at = 'draw/x.mjs';
  assert.deepEqual(privateImports(at, "import {a} from '../images/jxl/painting.mjs';\nconst b = await import('../images/jxl/v7/run-codec.mjs');\nexport {c} from '../images/jxl/limits.mjs';\nimport '../images/jxl/kernels.mjs';"),
    ['images/jxl/painting.mjs', 'images/jxl/v7/run-codec.mjs', 'images/jxl/limits.mjs', 'images/jxl/kernels.mjs']);
  assert.deepEqual(privateImports(at, "import {decode} from '../images/jxl/v7/decode.mjs';\nimport {encode} from '../images/jxl/v7/max.mjs';\nimport {x} from './jxl-native.mjs';"), []);
});

const fixture = name => new Uint8Array(readFileSync(join(codec, 'public/test/fixtures/foreign', name)));
test('Rapier reads a JPEG XL header through rapier-jxl/metadata, held to its own limits', () => {
  const restart = fixture('restart.jxl');
  assert.deepEqual(inspectJPEGXL(restart), {width: 96, height: 64, orientation: 1, animated: false, alpha: false, reconstruction: true});
  assert.equal(inspectJPEGXL(new Uint8Array(readFileSync(join(codec, 'v7/test/fixtures/features/anim-noise.jxl')))).animated, true);
  assert.deepEqual(inspectJPEGXL(restart.subarray(0, 64), true), {width: 96, height: 64, orientation: 1, animated: false, alpha: false, reconstruction: true});
  assert.throws(() => inspectJPEGXL(restart.subarray(0, 64)), {code: 'JXL_CONTAINER'});
  assert.throws(() => inspectJPEGXL(Uint8Array.of(255, 10, 0)), error => ['JXL_INPUT', 'JXL_DECODE'].includes(error.code));
  assert.throws(() => inspectJPEGXL(Uint8Array.of(1, 2)), {code: 'JXL_SIZE'});
  const bits = [], put = (value, count) => { for (let i = 0; i < count; i++) bits.push(value >>> i & 1); };
  put(0, 1); put(3, 2); put(8999, 30); put(1, 3); put(1, 1); put(1, 1);
  const big = Uint8Array.from([255, 10, ...Array.from({length: Math.ceil(bits.length / 8) + 8}, (_, at) => bits.slice(at * 8, at * 8 + 8).reduce((byte, bit, i) => byte | bit << i, 0))]);
  assert.throws(() => inspectJPEGXL(big, true), {code: 'JXL_DIMENSIONS'});
});

const crcTable = Array.from({length: 256}, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ n >>> 1 : n >>> 1; return n >>> 0; });
const crc = bytes => { let c = ~0; for (const b of bytes) c = crcTable[(c ^ b) & 255] ^ c >>> 8; return ~c >>> 0; };
const chunk = (type, data) => { const out = Buffer.alloc(12 + data.length); out.writeUInt32BE(data.length); out.write(type, 4, 'latin1');
  Buffer.from(data).copy(out, 8); out.writeUInt32BE(crc(out.subarray(4, 8 + data.length)), 8 + data.length); return out; };
function png(width, height, padding = 0) {
  const head = Buffer.alloc(13); head.writeUInt32BE(width); head.writeUInt32BE(height, 4); head.set([8, 6, 0, 0, 0], 8);
  const rows = Buffer.alloc((width * 4 + 1) * height);
  return new Uint8Array(Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(rows)),
    ...(padding ? [chunk('tEXt', Buffer.alloc(padding, 65))] : []), chunk('IEND', Buffer.alloc(0))]));
}
const padded = (jxl, size) => { const extra = size - jxl.length, out = new Uint8Array(size); out.set(jxl);
  new DataView(out.buffer).setUint32(jxl.length, extra); out.set([120, 120, 120, 120], jxl.length + 4); return out; };
const url = (type, bytes) => `data:image/${type};base64,` + Buffer.from(bytes).toString('base64');
test('a picture over 16 MiB is refused before it is read', () => {
  const limit = 16 * 1024 * 1024, jxl = fixture('restart.jxl');
  assert.equal(inspectRaster(png(96, 64)).width, 96);
  assert.throws(() => inspectRaster(png(96, 64, limit)), {code: 'RASTER_SIZE'});
  assert.throws(() => inspectHEIF(new Uint8Array(limit + 1)), {code: 'RASTER_SIZE'});
  assert.equal(inspectJPEGXL(padded(jxl, limit)).width, 96);
  assert.throws(() => inspectJPEGXL(padded(jxl, limit + 1)), {code: 'JXL_SIZE'});
  const row = jxlBytes => [{scope: 'canvas', key: 'a'.repeat(64), width: 96, height: 64, view: {x: 0, y: 0, w: 96, h: 64}, png: url('png', png(96, 64)), jxl: url('jxl', jxlBytes)}];
  assert.equal(admitRefractionRenditions(row(jxl))?.length, 1);
  assert.equal(admitRefractionRenditions(row(padded(jxl, limit + 1))), null);
});

// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {mkdtemp, writeFile, readFile, rm, mkdir, readdir, copyFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {verifyWasmAssets} from './jxl-wasm-assets.mjs';
import {photoKernelInventory} from './jxl-photo-owners.mjs';
import {rebuildKernelSources, checkRGB8Thresholds} from './jxl-rebuild-kernels.mjs';

const codec = fileURLToPath(new URL('../images/jxl', import.meta.url));

test('the bundle inventory finds the same physical Wasm in every supported string format', async () => {
  const {JPEG_KERNELS} = await import('../images/jxl/jpeg-kernels-bytes.mjs');
  const {KEY, storedWasmByte, storedWasmText, wasmBytes} = await import('../images/jxl/wasm-text.mjs');
  const bytes = Buffer.from(wasmBytes(JPEG_KERNELS));
  const digest = createHash('sha256').update(bytes).digest('hex');
  const exports = WebAssembly.Module.exports(new WebAssembly.Module(bytes)).filter(e => e.kind === 'function').map(e => e.name).sort();
  const legacy = bytes.map(b => storedWasmByte(b) ^ KEY).toString('latin1');
  for (const text of [legacy, storedWasmText(bytes), bytes.toString('latin1'), bytes.toString('base64')]) {
    const found = photoKernelInventory('const program = ' + JSON.stringify(text) + ';');
    assert.equal(found.length, 1);
    assert.equal(found[0].sha256, digest);
    assert.deepEqual(found[0].exports, exports);
  }
});

test('kernel text restores every byte, including adjacent local operands and an unpaired final byte', async () => {
  const {KEY, storedWasmByte, storedWasmText, wasmBytes} = await import('../images/jxl/wasm-text.mjs');
  for (const tail of [[32], [33, 34], [32, 33, 34], [32, 32, 33, 33, 34, 34], Array.from({length: 256}, (_, i) => i)]) {
    const bytes = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0, ...tail);
    const stored = storedWasmText(bytes);
    assert.doesNotMatch(stored, /\0[0-9]/);
    assert.deepEqual(wasmBytes(stored), bytes);
    const legacy = Buffer.from(bytes.map(b => storedWasmByte(b) ^ KEY)).toString('latin1');
    assert.deepEqual(wasmBytes(legacy), bytes);
  }
});

test('precompiled assets retain canonical bytes and reject even a valid-byte drift', async () => {
  const dist = await mkdtemp(join(tmpdir(), 'jxl-wasm-assets-'));
  try {
    const load = file => import(pathToFileURL(join(codec, file)).href);
    const {wasmBytes} = await load('wasm-text.mjs');
    for (const [name, file, binding] of [
      ['kernels', 'kernels-bytes.mjs', 'KERNELS'], ['jpeg', 'jpeg-kernels-bytes.mjs', 'JPEG_KERNELS'],
      ['decode', 'decode-kernels-bytes.mjs', 'DECODE_KERNELS'], ['rebuild', 'rebuild-kernels-bytes.mjs', 'REBUILD_KERNELS'],
      ['general', 'jpeg-general-rows-bytes.mjs', 'JPEG_GENERAL_ROWS'],
    ]) {
      const text = (await load(file))[binding];
      await writeFile(join(dist, name + '.wasm'), name === 'general' ? Buffer.from(text, 'base64') : wasmBytes(text));
    }
    const manifest = await verifyWasmAssets({dist, codec});
    assert.equal(manifest.scope, 'canonical-source-byte-stores');
    assert.equal(manifest.embeddedEntryBytesCompared, false);
    assert.equal(manifest.modules.length, 5);
    assert.ok(manifest.modules.every(module => module.canonicalBytesEqual && /^[0-9a-f]{64}$/.test(module.sha256)));
    const file = join(dist, 'kernels.wasm'), original = await readFile(file);
    const changed = Buffer.concat([original, Buffer.from([0, 2, 1, 120])]);
    assert.ok(WebAssembly.validate(changed));
    await writeFile(file, changed);
    await assert.rejects(verifyWasmAssets({dist, codec}), {code: 'JXL_WASM', message: /kernels\.wasm: bytes differ/});
  } finally { await rm(dist, {recursive: true, force: true}); }
});

test('the emitted RGB8 recipe equals the decoder table and refuses a one-word drift', async () => {
  const {DECODE_KERNELS} = await import('../images/jxl/decode-kernels-bytes.mjs');
  const {REBUILD_KERNELS} = await import('../images/jxl/rebuild-kernels-bytes.mjs');
  const {wasmBytes, storedWasmText} = await import('../images/jxl/wasm-text.mjs');
  const full = wasmBytes(DECODE_KERNELS), cut = wasmBytes(REBUILD_KERNELS);
  const {rebuild, thresholds} = rebuildKernelSources(full, cut, storedWasmText);
  assert.equal(rebuild, await readFile(join(codec, 'rebuild-kernels-bytes.mjs'), 'utf8'));
  assert.equal(thresholds, await readFile(join(codec, 'rgb8-thresholds.mjs'), 'utf8'));
  await checkRGB8Thresholds(full, thresholds);
  await assert.rejects(checkRGB8Thresholds(full, thresholds.replace('return f;', 'u[1] ^= 1; return f;')),
    /differs from decode-kernels\.wat at level 1/);
});

test('the canonical check refuses stale derived files and reads the flat source layout', {
  skip: !process.env.WABT_MODULE && 'set WABT_MODULE to wabt@1.0.39\'s index.js', timeout: 120000,
}, async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'jxl-kernel-build-'));
  try {
    const images = join(scratch, 'images'), source = join(images, 'jxl'), tools = join(scratch, 'tools');
    await mkdir(source, {recursive: true}); await mkdir(tools);
    for (const entry of await readdir(codec, {withFileTypes: true}))
      if (entry.isFile() && /\.(mjs|wat|h)$/.test(entry.name)) await copyFile(join(codec, entry.name), join(source, entry.name));
    const builder = fileURLToPath(new URL('../images/build-jxl-kernels.mjs', import.meta.url));
    const helpers = ['jxl-rebuild-kernels.mjs', 'jxl-unified-kernel.mjs', 'jxl-wat-compile.mjs'];
    const script = join(images, 'build-jxl-kernels.mjs');
    await copyFile(builder, script);
    for (const h of helpers) await copyFile(fileURLToPath(new URL(h, import.meta.url)), join(tools, h));
    const check = script => {
      const result = spawnSync(process.execPath, ['--max-old-space-size=512', script, '--check'], {
        env: {...process.env, BINARYEN_MODULE: join(scratch, 'no-binaryen.mjs')}, encoding: 'utf8', maxBuffer: 1 << 20, timeout: 30000,
      });
      if (result.error) throw result.error;
      return {status: result.status, text: result.stdout + result.stderr};
    };
    const before = check(script);
    assert.equal(before.status, 0, before.text);
    assert.match(before.text, /provenance and RGB8 words checked; full derivation replay needs binaryen/);
    const {REBUILD_KERNELS} = await import('../images/jxl/rebuild-kernels-bytes.mjs');
    const {wasmBytes, storedWasmText} = await import('../images/jxl/wasm-text.mjs');
    const changed = Buffer.concat([wasmBytes(REBUILD_KERNELS), Buffer.from([0, 2, 1, 120])]);
    assert.ok(WebAssembly.validate(changed));
    for (const file of ['rebuild-kernels-bytes.mjs', 'rgb8-thresholds.mjs']) {
      const path = join(source, file), original = await readFile(path, 'utf8');
      const stale = file.startsWith('rebuild')
        ? original.replace(/^export const REBUILD_KERNELS = .*;$/m, 'export const REBUILD_KERNELS = ' + JSON.stringify(storedWasmText(changed)) + ';')
        : original.replace('return f;', 'u[1] ^= 1; return f;');
      assert.notEqual(stale, original);
      await writeFile(path, stale);
      const result = check(script);
      assert.notEqual(result.status, 0, file + ' was accepted');
      assert.ok(result.text.includes(file + ' differs from the decoder build'), result.text);
      await writeFile(path, original);
    }
    const flat = join(scratch, 'wasm'), generated = join(scratch, 'src');
    await mkdir(flat); await mkdir(generated);
    for (const entry of await readdir(source)) {
      await copyFile(join(source, entry), join(flat, entry));
      if (entry.endsWith('.mjs')) await copyFile(join(source, entry), join(generated, entry));
    }
    await copyFile(builder, join(flat, 'build-jxl-kernels.mjs'));
    for (const h of helpers) await copyFile(fileURLToPath(new URL(h, import.meta.url)), join(flat, h));
    const result = check(join(flat, 'build-jxl-kernels.mjs'));
    assert.equal(result.status, 0, result.text);
  } finally { await rm(scratch, {recursive: true, force: true}); }
});

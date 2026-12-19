// SPDX-License-Identifier: MIT
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';

const STORES = [
  ['kernels', 'kernels-bytes.mjs', 'KERNELS'],
  ['jpeg', 'jpeg-kernels-bytes.mjs', 'JPEG_KERNELS'],
  ['decode', 'decode-kernels-bytes.mjs', 'DECODE_KERNELS'],
  ['rebuild', 'rebuild-kernels-bytes.mjs', 'REBUILD_KERNELS'],
  ['general', 'jpeg-general-rows-bytes.mjs', 'JPEG_GENERAL_ROWS'],
  ['unified', 'unified-meter-bytes.mjs', 'BESPOKE_METER'],
];
const fail = message => Object.assign(new Error(message), {code: 'JXL_WASM'});
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

export async function verifyWasmAssets({dist, codec, unified = false}) {
  const load = file => import(pathToFileURL(join(codec, file)).href);
  const {wasmBytes, interfaceOf} = await load('wasm-text.mjs');
  const {INTERFACES} = await load('wasm-interfaces.mjs');
  const modules = [];
  for (const [name, source, binding] of STORES) {
    if (name === 'unified' && !unified) continue;
    const text = (await load(source))[binding];
    const canonical = name === 'general' ? Buffer.from(text, 'base64') : Buffer.from(wasmBytes(text));
    const file = name + '.wasm';
    let bytes;
    try { bytes = await readFile(join(dist, file)); }
    catch (cause) { throw Object.assign(fail(file + ': missing precompiled asset'), {cause}); }
    if (!bytes.equals(canonical)) throw fail(file + ': bytes differ from ' + source + '#' + binding);
    let module;
    try { module = new WebAssembly.Module(bytes); }
    catch (cause) { throw Object.assign(fail(file + ': invalid WebAssembly'), {cause}); }
    const exports = WebAssembly.Module.exports(module), imports = WebAssembly.Module.imports(module);
    const word = interfaceOf(exports);
    if (word !== INTERFACES[name] || imports.length !== 1 || imports[0].module !== 'env' || imports[0].name !== 'memory' || imports[0].kind !== 'memory')
      throw fail(file + ': interface differs from wasm-interfaces.mjs');
    modules.push({name, file, source: source + '#' + binding, bytes: bytes.length, sha256: sha256(bytes),
      canonicalBytesEqual: true, interface: word, exports, imports});
  }
  return {scope: 'canonical-source-byte-stores', embeddedEntryBytesCompared: false,
    totalBytes: modules.reduce((sum, module) => sum + module.bytes, 0), modules};
}

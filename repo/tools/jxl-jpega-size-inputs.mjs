// SPDX-License-Identifier: AGPL-3.0-only
import {readFile, readdir} from 'node:fs/promises';
import {brotliCompressSync, constants} from 'node:zlib';
import {createHash} from 'node:crypto';
import {join} from 'node:path';

export const REQUIRED_JPEGA_MODULES = Object.freeze([
  'index.mjs', 'decode.mjs', 'capture-complete.mjs', 'format.mjs',
  'animation.mjs', 'verify.node.mjs', 'serve.mjs', 'jpeg.mjs',
]);

export async function readJpegaModuleSizes(dir) {
  const manifest = JSON.parse(await readFile(join(dir, 'sizes.json'), 'utf8'));
  if (manifest.esbuild !== '0.25.10' || manifest.terser !== '5.51.2')
    throw new Error('jpega canonical toolchain mismatch: esbuild=' + manifest.esbuild + ', terser=' + manifest.terser);
  if (!manifest.files || typeof manifest.files !== 'object' || Array.isArray(manifest.files))
    throw new Error('jpega canonical sizes.json lacks files inventory');
  const declared = Object.keys(manifest.files).sort();
  if (!declared.length || declared.some(name => !/^[a-zA-Z0-9][a-zA-Z0-9._-]*\.mjs$/.test(name)))
    throw new Error('jpega canonical sizes.json contains no modules or an invalid module name');
  const onDisk = (await readdir(join(dir, 'dist'))).filter(file => file.endsWith('.mjs')).sort();
  if (JSON.stringify(onDisk) !== JSON.stringify(declared))
    throw new Error('jpega canonical module inventory mismatch: sizes.json=' + JSON.stringify(declared) + '; dist=' + JSON.stringify(onDisk));
  for (const name of REQUIRED_JPEGA_MODULES)
    if (!declared.includes(name)) throw new Error('missing canonical ' + name + ' in ' + dir);
  const rows = {};
  for (const file of declared) {
    const bytes = await readFile(join(dir, 'dist', file));
    const raw = bytes.length;
    const brotli11 = brotliCompressSync(bytes, {params: {
      [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT,
    }}).length;
    const expected = manifest.files[file];
    if (expected?.min !== raw || expected?.brotli !== brotli11)
      throw new Error('jpega canonical sizes.json disagrees with built ' + file + ': recorded raw=' +
        expected?.min + ', Brotli11=' + expected?.brotli + '; measured raw=' + raw + ', Brotli11=' + brotli11);
    rows[file] = {raw, brotli11, sha256: createHash('sha256').update(bytes).digest('hex')};
  }
  return rows;
}


export function compareJpegaSuppliedReference(on, supplied) {
  const names=Object.keys(on), refNames=Object.keys(supplied);
  if (JSON.stringify(refNames)!==JSON.stringify(names))
    throw new Error('pre-toggle default reference module set differs');
  const changed=names.filter(name=>supplied[name]?.sha256!==on[name].sha256);
  if (changed.length)
    throw new Error('default build differs from supplied reference: '+changed.join(','));
  return {changed:[], bytesEqual:true, provenance:'UNVERIFIED', status:'NOT_PROVEN',
    reason:'Equal hashes do not establish that the supplied directory was independently built with the pre-toggle builder.'};
}

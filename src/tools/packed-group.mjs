// SPDX-License-Identifier: AGPL-3.0-only
import {gzipSync, constants as brotliOptions} from 'node:zlib';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {BROTLI_SETTINGS, FAST_PACK, zopfliGzip, brotliPack} from './zopfli.mjs';
import {encodeTextPack} from './text-pack-build.mjs';
import {decodeBrotli} from '../draw/font-brotli.mjs';
import {encodeBase124} from './base124.mjs';
import {decodeTextPack} from './text-pack.mjs';
import {packedHeader} from './packed-header.mjs';
import {crc32} from '../images/crc32.mjs';
import {treeDigest} from './release-digest.mjs';
import {cachedStep, cachedCodeIdentity, keepStep, runtimeIdentity, stepKey} from './build-cache.mjs';
import {runWorkerTask} from './build-worker.mjs';

import {rememberUnpacked, unpackGroup} from './unpack-group.mjs';
export {unpackGroup};

export function createGroupPacker(packedRecord = []) {
  const packings = new Map();
  const checksum = value => createHash('sha256').update(value).digest('hex');
  let identityPromise = null;
  const packerIdentity = () => identityPromise ||= Promise.all([
    cachedCodeIdentity([import.meta.url]),
    FAST_PACK ? Promise.resolve(null) : treeDigest(fileURLToPath(new URL('./vendor/zopfli/', import.meta.url))),
    runtimeIdentity(),
  ]);
  function selectedPacking(id, combined) {
    const digest = checksum(combined), key = id + '\0' + digest;
    if (!packings.has(key)) {
      packings.set(key, (async () => {
        const [tool, zopfliVendor, runtime] = await packerIdentity();
        const cacheKey = stepKey('packed-group', {
          tool, zopfliVendor, runtime, fast: FAST_PACK, brotli: BROTLI_SETTINGS, id, bytes: combined.length, input: digest,
        });
        const prefix = `/* RAPIER_VENDOR_GROUP bytes=${combined.length} stored=`;
        const hit = await cachedStep(cacheKey, value => value && typeof value.body === 'string' && typeof value.packedBytes === 'number' && value.body.startsWith(prefix) && value.body.endsWith('/* RAPIER_VENDOR_GROUP_END */\n'));
        if (hit !== null) return hit;
        if (FAST_PACK) {
          const entry = await runWorkerTask('pack-group-fast', {
            id, combined,
            brotliOpts: {quality: BROTLI_SETTINGS.quality, mode: brotliOptions.BROTLI_MODE_TEXT, lgwin: BROTLI_SETTINGS.lgwin},
          });
          await keepStep(cacheKey, entry);
          return entry;
        }
        const words = encodeTextPack(combined);
        if (words && !Buffer.from(decodeTextPack(words, combined.length)).equals(combined)) throw new Error('Word packing changed ' + id);
        const bootstrap = id === 'rapier-codec-runtime' || id === 'rapier-phone-bench-runtime';
        const inputs = [[combined, ''], ...(words ? [[words, ' prefilter=words2']] : [])];
        const computed = await Promise.all(inputs.map(async ([input, prefilter]) => {
          const brotli = bootstrap ? null : await brotliPack(input);
          const gzip = brotli && brotli.length < 0.85 * gzipSync(input, {level: 9}).length ? null : await zopfliGzip(input);
          return {input, prefilter, gzip, brotli};
        }));
        let selected = null, selectedPackedBytes = 0;
        for (const {input, prefilter, gzip, brotli} of computed) {
          const candidates = gzip ? [['gzip', gzip]] : [];
          if (brotli) {
            if (!Buffer.from(decodeBrotli(brotli, input.length, {dictionary: false})).equals(input)) throw new Error('Brotli packing changed ' + id);
            candidates.push(['brotli', brotli]);
          }
          for (const [compression, packed] of candidates) {
            const metadata = compression === 'brotli' ? ' inflated=' + input.length + ' crc32=' + crc32(combined).toString(16).padStart(8, '0') : '';
            const stored = encodeBase124(packed);
            const body = `/* RAPIER_VENDOR_GROUP bytes=${combined.length} stored=${compression}+base124${metadata}${prefilter} */\n` + stored + `\n/* RAPIER_VENDOR_GROUP_END */\n`;
            if (selected === null || Buffer.byteLength(body) < Buffer.byteLength(selected)) { selected = body; selectedPackedBytes = packed.length; }
          }
        }
        const entry = {body: selected, packedBytes: selectedPackedBytes};
        await keepStep(cacheKey, entry);
        return entry;
      })());
    }
    return packings.get(key);
  }
  function prepack(id, type, spans) {
    try { selectedPacking(id, Buffer.concat(spans.map(({source}) => Buffer.from(source)))).catch(() => {}); } catch (_) {}
    return '';
  }
  async function packedSpans(id, type, spans) {
    let out = `<script type="${type}" id="${id}">\n`;
    const buffers = spans.map(({source}) => Buffer.from(source));
    for (const [i, bytes] of buffers.entries()) packedRecord.push({element: id, name: spans[i].name, bytes: bytes.length, sha256: checksum(bytes)});
    const combined = Buffer.concat(buffers);
    const {body, packedBytes} = await selectedPacking(id, combined);
    let inner = body;
    let offset = 0;
    for (let i = 0; i < spans.length; i++) {
      inner += `/* RAPIER_VENDOR_SPAN ${spans[i].name} offset=${offset} bytes=${buffers[i].length} */\n`;
      offset += buffers[i].length;
    }
    inner += '/* RAPIER_VENDOR_SPANS_END */\n';
    const memo = {...packedHeader(body), bytes: combined, packedBytes};
    rememberUnpacked(inner, memo);
    rememberUnpacked('\n' + inner, memo);
    return out + inner + '</script>\n';
  }
  return {pack: packedSpans, prepack};
}

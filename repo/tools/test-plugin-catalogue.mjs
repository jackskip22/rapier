// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {cp, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {gzipSync} from 'node:zlib';
import {stagePluginPack} from './stage-plugin-pack.mjs';
import {androidPluginFiles} from './android-plugin-packs.mjs';
import {readPluginCatalogue, stagePluginCatalogue} from './stage-plugin-catalogue.mjs';
import {unpackGroup} from './packed-group.mjs';
import {encodeBase124} from './base124.mjs';
import {PDF_JS_RESOURCE_ROOT, PDF_JS_RESOURCE_MANIFEST} from '../interchange/pdf-resources.mjs';

const [input, page] = process.argv.slice(2);
if (!input || !page) throw new Error('usage: node tools/test-plugin-catalogue.mjs verified-staged-assets staged-rapier.html');
const temp = await mkdtemp(join(tmpdir(), 'rapier-catalogue-test-'));
const assets = join(temp, 'plugins');
const originalFetch = globalThis.fetch;
let network = 0, tests = 0;
globalThis.fetch = () => { network++; throw new Error('network forbidden in offline cache test'); };
try {
  await cp(resolve(input), assets, {recursive: true});
  await cp(join(dirname(resolve(page)), 'parts'), join(temp, 'parts'), {recursive: true});
  const files = await androidPluginFiles();
  const staged = await stagePluginPack(assets);
  assert.equal(staged.fetched, 0);
  assert.equal(network, 0);
  console.log('PASS exact cached pack stages offline without fetching'); tests++;
  const output = join(temp, 'valid');
  const catalogue = await stagePluginCatalogue(assets, output, page);
  const java = await readFile(join(output, 'app/rapier/RapierPluginFiles.java'), 'utf8');
  const rows = readPluginCatalogue(java).map(row => [row.id, row.bytes, row.pack]);
  assert.deepEqual(rows, files.map(file => [file.id, file.bytes ?? rows.find(row => row[0] === file.id)?.[1], file.pack]));
  assert.ok(rows.every(row => Number.isSafeInteger(row[1]) && row[1] > 0));
  assert.equal(catalogue.files, files.length);
  assert.equal(catalogue.bytes, rows.reduce((sum, row) => sum + row[1], 0));
  console.log('PASS generated native catalogue exactly matches all canonical resource keys, lengths and packs'); tests++;
  const target = join(assets, files[0].id), original = await readFile(target);
  async function refused(name, change, restore) {
    const out = join(temp, name);
    await change();
    await assert.rejects(stagePluginCatalogue(assets, out, page), /Android plugin catalogue:/);
    await assert.rejects(readFile(join(out, 'app/rapier/RapierPluginFiles.java')), {code: 'ENOENT'});
    await restore();
    console.log('PASS refuses ' + name + ' before generating compilable catalogue'); tests++;
  }
  await refused('removed-file', () => rm(target), () => writeFile(target, original));
  await refused('extra-file', () => writeFile(join(assets, 'unlisted'), 'x'), () => rm(join(assets, 'unlisted')));
  await refused('short-file', () => writeFile(target, original.subarray(1)), () => writeFile(target, original));
  const corrupt = Buffer.from(original); corrupt[0] ^= 1;
  await refused('same-length-corruption', () => writeFile(target, corrupt), () => writeFile(target, original));
  await refused('directory', async () => { await rm(target); await mkdir(target); },
    async () => { await rm(target, {recursive: true}); await writeFile(target, original); });
  await refused('symlink', async () => { await rm(target); await symlink(join(resolve(input), files[0].id), target); },
    async () => { await rm(target); await writeFile(target, original); });
  const html = await readFile(page, 'utf8');
  async function refusedPage(name, before, after) {
    assert.equal(Buffer.byteLength(before), Buffer.byteLength(after));
    let changed = 0;
    const faulty = html.replace(/(<script\b[^>]*\bid="rapier-[^"]+-runtime"[^>]*>)([\s\S]*?)(<\/script>)/gi,
      (whole, open, body, close) => {
        const unpacked = unpackGroup(body), source = new TextDecoder('utf-8', {fatal: true}).decode(unpacked.bytes);
        if (!source.includes(before)) return whole;
        assert.equal(source.split(before).length, 2, name + ': ambiguous fixture target');
        changed++;
        const bytes = Buffer.from(source.replace(before, after));
        assert.equal(bytes.length, unpacked.bytes.length);
        const marker = body.indexOf('/* RAPIER_VENDOR_GROUP ');
        return open + body.slice(0, marker) + '/* RAPIER_VENDOR_GROUP bytes=' + bytes.length + ' stored=gzip+base124 */\n' +
          encodeBase124(gzipSync(bytes)) + body.slice(unpacked.to) + close;
      });
    assert.equal(changed, 1, name + ': fixture must change exactly one packed group');
    const faultyPage = join(temp, name + '.html'), out = join(temp, name);
    await writeFile(faultyPage, faulty);
    await assert.rejects(stagePluginCatalogue(assets, out, faultyPage), /Android plugin catalogue:/);
    await assert.rejects(readFile(join(out, 'app/rapier/RapierPluginFiles.java')), {code: 'ENOENT'});
    console.log('PASS refuses ' + name + ' before generating compilable catalogue'); tests++;
  }
  const math = files.find(file => file.id === 'rapier-math');
  await refusedPage('same-length-packed-digest', math.sri, (math.sri[0] === 'A' ? 'B' : 'A') + math.sri.slice(1));
  const mermaid = files.find(file => file.id === 'rapier-mermaid-core');
  const descriptor = name => 'name:' + JSON.stringify(name) + ',version:' + JSON.stringify(mermaid.version);
  await refusedPage('packed-resource-name', descriptor(mermaid.name), descriptor('x' + mermaid.name.slice(1)));
  await refusedPage('packed-pdf-root', PDF_JS_RESOURCE_ROOT, (PDF_JS_RESOURCE_ROOT[0] === 'A' ? 'B' : 'A') + PDF_JS_RESOURCE_ROOT.slice(1));
  const pdfEntry = PDF_JS_RESOURCE_MANIFEST.find(([path]) => path.startsWith('cmaps/'));
  await refusedPage('packed-pdf-filename', JSON.stringify(pdfEntry), JSON.stringify(['x' + pdfEntry[0].slice(1), pdfEntry[1]]));
  await assert.rejects(stagePluginCatalogue(assets, join(temp, 'absent-page')), /staged HTML is required/);
  console.log('PASS refuses a missing staged HTML argument'); tests++;
  assert.deepEqual(await stagePluginCatalogue(assets, output, page), catalogue);
  assert.equal(await readFile(join(output, 'app/rapier/RapierPluginFiles.java'), 'utf8'), java);
  assert.equal(network, 0);
  console.log(JSON.stringify({tests, files: catalogue.files, bytes: catalogue.bytes, networkCalls: network}));
} finally {
  globalThis.fetch = originalFetch;
  await rm(temp, {recursive: true, force: true});
}

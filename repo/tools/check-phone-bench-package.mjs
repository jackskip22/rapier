// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import {decodeBase124} from './base124.mjs';
import {decodeTextPack} from './text-pack.mjs';
import {gunzipSync} from 'node:zlib';
import {inspect} from './size-ledger.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sha = value => createHash('sha256').update(value).digest('hex');
export async function checkPhoneBenchPackage(root = ROOT) {
 const read = path => readFile(resolve(root, path), 'utf8');
 const [editor, benchmark, receiptText, redirects, ignore] = await Promise.all(['rapier.html','rapier-bench.html','dist/BUILD.json','_redirects','.assetsignore'].map(read));
 const receipt = JSON.parse(receiptText), descriptor = receipt.phoneBench;
 assert(descriptor && descriptor.path === 'rapier-bench.html', 'Full build names the benchmark');
 assert.equal(descriptor.sha256, sha(benchmark));
 assert.equal(descriptor.bytes, Buffer.byteLength(benchmark));
 assert.equal(descriptor.editorPageSha256, sha(editor));
 assert.equal(receipt.editor.sha256, sha(editor));
 const marker = '<meta name="rapier-phone-bench" content="1">';
 assert.equal(benchmark.split(marker).length, 2, 'One inert benchmark marker');
 assert(!editor.includes(marker), 'Ordinary editor is not a benchmark');
 const packed = /<script type="application\/rapier-runtime" id="rapier-phone-bench-runtime">([\s\S]*?)<\/script>\n/g;
 const matches = [...benchmark.matchAll(packed)];
 assert.equal(matches.length, 1, 'One bundled benchmark payload');
 assert(!editor.includes('id="rapier-phone-bench-runtime"'), 'Ordinary editor carries no painting test corpus');
 assert.equal(benchmark.replace(marker, '').replace(packed, ''), editor, 'Removing only fixed benchmark additions leaves exact ordinary editor bytes');
 assert(redirects.split('\n').some(line => /^\/bench\s+\/rapier-bench\.html\s+200\s*$/.test(line)), 'Public route names the measured artifact');
 assert(ignore.split('\n').includes('!/rapier-bench.html'), 'Asset upload admits the benchmark');
 const group = matches[0][1], header = /\/\* RAPIER_VENDOR_GROUP bytes=(\d+) stored=gzip\+base124(?: prefilter=(\w+))? \*\//.exec(group);
 assert(header, 'Standard packed group header');
 const start = group.indexOf('*/', header.index) + 3, end = group.indexOf('/* RAPIER_VENDOR_GROUP_END */', start);
 let decoded = gunzipSync(decodeBase124(group.slice(start,end)));
 if (header[2]) { assert.equal(header[2],'words2'); decoded = decodeTextPack(decoded, Number(header[1])); }
 assert.equal(decoded.length, Number(header[1]));
 const source = new TextDecoder('utf-8',{fatal:true}).decode(decoded);
 assert.equal(descriptor.spans.length, 1);
 assert.equal(sha(source), descriptor.spans[0].sha256);
 const context = vm.createContext({TextEncoder, TextDecoder, Uint8Array, Blob, Response, DecompressionStream, atob});
 new vm.Script(source, {filename:'built-phone-bench.js'}).runInContext(context);
 assert.equal(typeof context.RapierPhoneBenchController.startPage, 'function');
 assert.equal(typeof context.RapierPhoneBenchCore.measureExecution, 'function');
 assert.equal(typeof context.RapierPhoneBenchGraphicsFixtures.getGraphicsFixture, 'function');
 assert(/^[0-9a-f]{64}$/.test(context.RapierPhoneBenchBuild.build));
 assert(!inspect(editor).text('rapier-editor.js').includes('RapierPhoneBenchAdapters'), 'Ordinary editor carries no benchmark operation adapters');
 assert.equal(context.RapierPhoneBenchAdapters, undefined, 'No active benchmark session means no operation authority');
 const listeners = [];
 const active = vm.createContext({TextEncoder, TextDecoder, Uint8Array, Blob, Response, DecompressionStream, atob,
   RapierBenchSession: {active:true, nonce:'package-session'}, addEventListener: (type, listener) => listeners.push({type, listener})});
 new vm.Script(source, {filename:'built-phone-bench.js'}).runInContext(active);
 for (const kind of ['document', 'graphics']) for (const operation of ['prepare', 'execute', 'verify', 'cleanup'])
   assert.equal(typeof active.RapierPhoneBenchAdapters?.[kind]?.[operation], 'function', kind + ' benchmark owner installs');
 assert.deepEqual(listeners.map(row => row.type), ['message'], 'One fixed dispatcher installs');
 return {editorBytes:Buffer.byteLength(editor), benchBytes:Buffer.byteLength(benchmark), editorSha256:sha(editor), benchSha256:sha(benchmark), exactEditorBytes:true, packedBenchmarkInstalls:true, benchmarkAdaptersOnlyInBenchmark:true};
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) console.log(JSON.stringify(await checkPhoneBenchPackage(process.argv[2]),null,2));

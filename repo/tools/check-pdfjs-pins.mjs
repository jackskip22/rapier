#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
import {readFileSync, writeFileSync} from 'node:fs';
import {createHash, webcrypto, randomBytes} from 'node:crypto';
import {resolve, dirname} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import vm from 'node:vm';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PINS = resolve(root, 'interchange/pdf-pins.json');
const MODULE = resolve(root, 'interchange/pdf-resources.mjs');
const write = process.argv.includes('--write');
const sha384 = bytes => createHash('sha384').update(bytes).digest('base64');
const failures = [];
const check = (ok, what) => { if (!ok) failures.push(what); return ok; };

const pins = JSON.parse(readFileSync(PINS, 'utf8'));
const readerBytes = readFileSync(resolve(root, 'interchange/pdf-reader.mjs'));
const readerName = 'rapier-pdf-reader-' + createHash('sha256').update(readerBytes).digest('hex').slice(0, 16) + '.mjs';
if (write) {
  pins.files = pins.files.filter(([path]) => path !== pins.reader);
  pins.reader = readerName;
  pins.files.push([readerName, readerBytes.length, sha384(readerBytes)]);
  pins.downloadBytes = pins.files.reduce((sum, [, length]) => sum + length, 0);
  pins.root = sha384(pins.files.map(([path, length, digest]) => path + '\n' + length + '\n' + digest + '\n').join(''));
  const {files, ...metadata} = pins;
  writeFileSync(PINS, JSON.stringify(metadata).slice(0, -1) + ',"files":[\n' + files.map(JSON.stringify).join(',\n') + '\n]}\n');
}
check(pins.reader === readerName && pins.files.some(([path, length, digest]) => path === readerName && length === readerBytes.length && digest === sha384(readerBytes)), 'the structure reader source is pinned exactly (run --write)');

function projection() {
  const rows = pins.files.map(([path, length]) => '  [' + JSON.stringify(path) + ',' + length + '],').join('\n');
  return `// SPDX-License-Identifier: AGPL-3.0-only
// The PDF reader: ${pins.files.length - 1} exact npm files of pdfjs-dist ${pins.version} and the pinned structure module, downloaded on
export const PDF_JS_VERSION = ${JSON.stringify(pins.version)};
export const PDF_READER_FILE = ${JSON.stringify(pins.reader)};
export const PDF_JS_DOWNLOAD_BYTES = ${pins.downloadBytes};
export const PDF_JS_RESOURCE_ROOT = ${JSON.stringify(pins.root)};
export const pdfResourceRootText = entries => entries.map(([path, length, digest]) => path + '\\n' + length + '\\n' + digest + '\\n').join('');
export const PDF_JS_RESOURCE_MANIFEST = Object.freeze([
${rows}
].map(Object.freeze));
`;
}

check(typeof pins.version === 'string' && /^\d+\.\d+\.\d+$/.test(pins.version), 'pins.version is a release');
check(Array.isArray(pins.files) && pins.files.length > 0, 'pins.files is a non-empty list');
const paths = new Set();
let sum = 0;
for (const row of pins.files) {
  const [path, length, digest] = row;
  check(Array.isArray(row) && row.length === 3, 'a pin is [path, length, digest]: ' + JSON.stringify(row));
  check(typeof path === 'string' && /^[A-Za-z0-9_.+\/-]+$/.test(path) && !path.split('/').some(part => part === '' || part === '.' || part === '..'), 'a plain relative path: ' + path);
  check(!paths.has(path), 'a path pinned once: ' + path); paths.add(path);
  check(Number.isInteger(length) && length >= 0, 'an integer length: ' + path);
  check(typeof digest === 'string' && /^[A-Za-z0-9+/]{64}$/.test(digest), 'a SHA-384 in base64 (48 bytes, 64 characters): ' + path);
  sum += length;
}
check(sum === pins.downloadBytes, 'the lengths sum to the declared download: ' + sum + ' vs ' + pins.downloadBytes);

const expected = projection();
if (write) writeFileSync(MODULE, expected);
check(readFileSync(MODULE, 'utf8') === expected, 'interchange/pdf-resources.mjs is byte for byte the projection of the pins (run --write)');

const shipped = await import(pathToFileURL(MODULE).href + '?t=' + Date.now());
check(shipped.PDF_JS_VERSION === pins.version && shipped.PDF_JS_DOWNLOAD_BYTES === pins.downloadBytes, 'version and download bytes as pinned');
check(shipped.PDF_JS_RESOURCE_ROOT === pins.root, 'the shipped root is the pinned root');
check(sha384(shipped.pdfResourceRootText(pins.files)) === pins.root, 'the pinned root is the SHA-384 of the canonical pin text over every file');
check(shipped.PDF_JS_RESOURCE_MANIFEST.length === pins.files.length && shipped.PDF_JS_RESOURCE_MANIFEST.every((row, i) => row.length === 2 && row[0] === pins.files[i][0] && row[1] === pins.files[i][1]), 'the manifest rows are the pins\' paths and lengths in order, nothing more');
check(Object.isFrozen(shipped.PDF_JS_RESOURCE_MANIFEST) && shipped.PDF_JS_RESOURCE_MANIFEST.every(Object.isFrozen), 'the manifest and its rows are frozen');

const bundleIo = readFileSync(resolve(root, 'shell/bundle-io.js'), 'utf8');
const loaderSource = readFileSync(resolve(root, 'shell/plugin-loader.js'), 'utf8');
const pluginSource = readFileSync(resolve(root, 'interchange/pdf-plugin.js'), 'utf8');
const trueFiles = {'build/pdf.mjs': randomBytes(70000), 'cmaps/A.bcmap': randomBytes(1000), 'wasm/LICENSE_X': randomBytes(5)};
const rows = Object.entries(trueFiles).map(([path, bytes]) => [path, bytes.length, sha384(bytes)]);
const synthetic = {
  PDF_JS_VERSION: 'test', PDF_JS_DOWNLOAD_BYTES: rows.reduce((a, r) => a + r[1], 0),
  PDF_JS_RESOURCE_MANIFEST: Object.freeze(rows.map(([path, length]) => Object.freeze([path, length]))),
  PDF_JS_RESOURCE_ROOT: sha384(shipped.pdfResourceRootText(rows)), pdfResourceRootText: shipped.pdfResourceRootText,
};
function plugin({served = trueFiles, cached = null, hosted = null} = {}) {
  const store = {record: cached, puts: 0,
    get: async () => store.record, put: async (_key, value) => { store.record = value; store.puts++; return true; },
    remove: async () => { store.record = null; return true; }, keys: async () => store.record ? ['pdfjs-test'] : []};
  const fetched = [];
  const fetch = async (url, {signal} = {}) => {
    if (String(url).endsWith('/rapier-plugins.json')) return {ok: false, status: 404, headers: {get: () => null}};
    const path = String(url).split('/pdfjs-dist-test/')[1];
    fetched.push(path);
    const body = served[path];
    if (!body) return {ok: false, status: 404, headers: {get: () => null}};
    const chunks = []; for (let at = 0; at < body.length; at += 4096) chunks.push(new Uint8Array(body.subarray(at, at + 4096)));
    return {ok: true, status: 200, headers: {get: name => name === 'Content-Length' ? String(body.length) : null},
      body: {getReader: () => ({read: async () => { if (signal.aborted) throw new DOMException('aborted', 'AbortError'); const value = chunks.shift(); return value ? {done: false, value} : {done: true}; }, cancel: async () => {}})}};
  };
  const context = {crypto: webcrypto, TextEncoder, TextDecoder, btoa, atob, Blob, AbortController, AbortSignal, DOMException, setTimeout, clearTimeout, URL, URLSearchParams, CustomEvent, Event, Uint8Array, ArrayBuffer, console, fetch,
    document: {querySelector: () => null, getElementById: () => null},
    addEventListener() {}, dispatchEvent() { return true; },
    _rapierProviders: Object.seal({math: null, mermaid: null, 'mermaid-zenuml': null, fontSubset: null, ocr: null, pdfjs: null}),
    location: {origin: 'https://example.test', href: 'https://example.test/', search: ''}};
  context.window = context; context.globalThis = context;
  vm.createContext(context);
  const real = vm.runInContext('(function(){' + bundleIo + '\nreturn RapierBundleIO;})()', context, {filename: 'shell/bundle-io.js'});
  context.RapierBundleIO = Object.freeze({...real, store: () => store});
  vm.runInContext(loaderSource, context, {filename: 'shell/plugin-loader.js'});
  context.RapierPdf = synthetic;
  if (hosted) context.RapierPlatform = {resources: {
    status: async () => ({status: 'ready'}),
    read: async id => {
      const path = rows.find(([path]) => 'rapier-pdf-' + path.replaceAll('/', '-').replace(/-[0-9a-f]{16}(?=\.mjs$)/, '') === id)?.[0];
      return {content: hosted[path] || null};
    },
  }};
  vm.runInContext(pluginSource, context, {filename: 'interchange/pdf-plugin.js'});
  return {api: context.RapierPdfPlugin, store, fetched};
}
async function refusal(promise) { try { await promise; return ''; } catch (error) { return String(error.message || error); } }
const flipped = bytes => { const copy = new Uint8Array(bytes); copy[copy.length >> 1] ^= 1; return copy; };

{
  const {api, store, fetched} = plugin();
  const state = await api.install();
  check(state.installed === true && state.error === '' && store.puts === 1, 'the true set is admitted and stored once (saw ' + JSON.stringify(state) + ', puts ' + store.puts + ')');
  check(fetched.length === 3 && Object.keys(store.record.files).length === 3 && store.record.version === 'test', 'every file was fetched once and the record holds all three');
  const again = plugin({cached: store.record});
  check(await again.api.checkInstalled() === true && again.fetched.length === 0, 'a stored set is admitted on a cold check without a download');
}
{
  const {api, store} = plugin({served: {...trueFiles, 'cmaps/A.bcmap': flipped(trueFiles['cmaps/A.bcmap'])}});
  const said = await refusal(api.install());
  check(/do not match their pinned set/.test(said) && store.puts === 0 && api.state().installed === false, 'a flipped byte refuses the download whole and stores nothing (said ' + JSON.stringify(said) + ')');
  check(/do not match their pinned set/.test(api.state().error), 'the refusal is the plug-in\'s stated error');
}
{
  const record = files => ({version: 'test', files});
  const changed = plugin({cached: record({...trueFiles, 'build/pdf.mjs': flipped(trueFiles['build/pdf.mjs'])})});
  check(await changed.api.checkInstalled() === false && /do not match their pinned set/.test(changed.api.state().error), 'a changed cached file is refused at the check (said ' + JSON.stringify(changed.api.state().error) + ')');
  const resized = plugin({cached: record({...trueFiles, 'wasm/LICENSE_X': randomBytes(6)})});
  check(await resized.api.checkInstalled() === false && /wasm\/LICENSE_X has an unexpected size/.test(resized.api.state().error), 'a resized cached file is refused by name (said ' + JSON.stringify(resized.api.state().error) + ')');
  const missing = plugin({cached: record({'build/pdf.mjs': trueFiles['build/pdf.mjs'], 'cmaps/A.bcmap': trueFiles['cmaps/A.bcmap']})});
  check(await missing.api.checkInstalled() === false && /wasm\/LICENSE_X has an unexpected size/.test(missing.api.state().error), 'a missing cached file is refused by name');
}
{
  const longer = plugin({served: {...trueFiles, 'cmaps/A.bcmap': randomBytes(1001)}});
  const saidLonger = await refusal(longer.api.install());
  check(/unexpected size|exceeds its pinned size/.test(saidLonger) && longer.store.puts === 0, 'a longer body is refused at its bound (said ' + JSON.stringify(saidLonger) + ')');
  const shorter = plugin({served: {...trueFiles, 'build/pdf.mjs': randomBytes(69999)}});
  const saidShorter = await refusal(shorter.api.install());
  check(/incomplete/.test(saidShorter) && shorter.store.puts === 0, 'a shorter body is refused as incomplete (said ' + JSON.stringify(saidShorter) + ')');
}

{
  const native = plugin({hosted: trueFiles});
  check(await native.api.checkInstalled(), 'the bundled set passes whole-set admission');
  check(native.fetched.length === 0 && native.store.puts === 0, 'bundled bytes use no network or duplicate cache');
  check(!!await refusal(native.api.forget()) && native.api.state().installed, 'forget cannot remove executable-owned resources');
  for (const files of [{...trueFiles, 'cmaps/A.bcmap': flipped(trueFiles['cmaps/A.bcmap'])},
      {...trueFiles, 'cmaps/A.bcmap': null}]) {
    const broken = plugin({hosted: files});
    check(!await broken.api.checkInstalled() && !broken.api.state().installed, 'a corrupt or missing native resource refuses the whole set');
    check(broken.store.puts === 0 && broken.fetched.length === 0, 'refusal neither stores nor downloads replacement bytes silently');
  }
}

if (failures.length) {
  console.error('check-pdfjs-pins: FAIL');
  for (const what of failures) console.error('  - ' + what);
  process.exit(1);
}
console.log('check-pdfjs-pins: ' + pins.files.length + ' pins, ' + pins.downloadBytes + ' bytes, root ' + pins.root.slice(0, 12) + '…; the projection is exact; the plug-in admits the true set and refuses a flipped byte, a changed, resized or missing cached file, a longer and a shorter body');

// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {readFile} from 'node:fs/promises';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import vm from 'node:vm';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = path => readFile(join(root, path), 'utf8');
const {PARTS} = await import(pathToFileURL(join(root, 'tools/parts.mjs')).href);

const part = PARTS.find(row => row.id === 'pdf');
assert(part, 'tools/parts.mjs declares the pdf part');
assert(!part.fetched, 'the pdf part is carried in saved copies, not fetched');
assert.deepEqual(part.scripts, ['interchange/pdf-plugin.js', 'interchange/pdf-part.js']);
assert.deepEqual(part.globals, {RapierPdf: 'interchange/pdf.mjs'});

const scripts = JSON.parse(await read('editor/scripts.json'));
assert(scripts.indexOf('interchange/pdf-part.js') === scripts.indexOf('interchange/pdf-plugin.js') + 1, 'editor/scripts.json lists pdf-part.js after pdf-plugin.js');
assert((await read('android/app/build.gradle.kts')).includes('"rapier-pdf-*.txt"'), 'Android stages the pdf part');
const share = (await read('editor/share.js')).match(/for \(const id of \[([^\]]*'structure'[^\]]*)\]\)/);
assert(share && /'pdf'/.test(share[1]), 'Share carries the pdf part');
assert((await read('skills/rapier-html/wrap.mjs')).includes("'rapier-part-pdf'"), 'a saved page keeps the pdf part');
const build = await read('tools/build.mjs');
assert(!build.includes("bundle('interchange/pdf.mjs')") && !build.includes("'RapierPdf': 'interchange/pdf.mjs'"), 'core no longer bundles the PDF module');

const browser = await read('interchange/browser.js'), convertImport = await read('interchange/convert-import.js'), owners = await read('interchange/pdf-part.js');
assert(!browser.includes('RapierPdf.'), 'core interchange/browser.js holds no RapierPdf calls');
const gate = convertImport.indexOf("if (kind === 'pdf' && !await _rapierPdfPart('PDF import')) return null;");
assert(gate > 0 && gate < convertImport.indexOf('RapierPdf.readAttachedSource') && gate < convertImport.indexOf('RapierPdf.readPdf'), 'a PDF import loads the part before its first PDF call');
for (const name of ['_rapierEnsurePdfImportPlugin', '_rapierInstallPdfImportPlugin']) {
  assert(!browser.includes('function ' + name + '('), name + ' left core');
  assert(owners.includes('async function ' + name + '('), name + ' is in the pdf part');
}

if (existsSync(join(root, 'rapier.html'))) {
  const {inspect} = await import(pathToFileURL(join(root, 'tools/size-ledger.mjs')).href);
  const page = inspect(await read('rapier.html'));
  if (/rapier-pdf-[0-9a-f]{16}\.txt/.test(page.text('rapier-parts.js') || '')) {
    assert(!page.text('rapier-shared.js').includes("'interchange/pdf-resources.mjs'"), 'the PDF module left core rapier-shared.js');
    assert(!page.text('rapier-editor.js').includes('Download PDF import?'), 'the PDF prompts left core rapier-editor.js');
    if (existsSync(join(root, 'dist/chatgpt/rapier.html')))
      assert((await read('dist/chatgpt/rapier.html')).includes('id="rapier-part-pdf"'), 'the all-parts copy carries the pdf part inline');
  }
}

function harness({stored = false, android = false} = {}) {
  const calls = {need: 0, ready: 0, install: 0, check: 0, refresh: 0};
  let boot;
  const listeners = new Map();
  const element = () => ({hidden: false, disabled: false, textContent: '', querySelector: () => null});
  const ctx = vm.createContext({
    console, Promise, AbortController, DOMException,
    document: {getElementById: id => (calls.refresh += id === 'pdf-plugin-action', element())},
    addEventListener: (type, fn) => listeners.set(type, fn),
    RapierBundleIO: {store: name => ({keys: async () => name === 'pdfjs' && stored && !android ? ['pdfjs-5.4.296'] : []})},
    RapierPlatform: {resources: {status: async id => id === 'rapier-pdf' && stored && android ? {status: 'ready'} : {status: 'absent'}}},
    RapierParts: {
      has: id => id === 'pdf',
      ready: () => !!ctx.RapierPdfPlugin,
      need: async id => {
        assert.equal(id, 'pdf');
        calls.need++;
        ctx.RapierPdfPlugin = {state: () => ({installed: stored, persistent: stored}), checkInstalled: async () => (calls.check++, stored)};
        ctx._rapierInstallPdfImportPlugin = async () => (calls.install++, true);
      },
    },
    _rapierPartReady: async id => (calls.ready++, await ctx.RapierParts.need(id), true),
    _rapierPluginSize: () => '',
  });
  ctx.globalThis = ctx;
  ctx.__boot = new Promise(done => { boot = done; });
  vm.runInContext('const _rapierBootFactsPublished = __boot;', ctx);
  vm.runInContext(browser, ctx);
  return {ctx, calls, boot, listeners};
}
const settle = () => new Promise(done => setTimeout(done, 20));

{
  const h = harness();
  h.boot();
  await settle();
  assert.equal(h.calls.need, 0, 'nothing stored: the part stays out at start');
  assert.equal(await h.ctx._rapierPdfOpenInstall(), true);
  assert.equal(h.calls.ready, 1, 'installing loads the part through the part prompt');
  assert.equal(h.calls.install, 1, 'then installs');
}
{
  const h = harness({stored: true});
  await settle();
  assert.equal(h.calls.need, 0, 'nothing loads before the boot facts');
  h.boot();
  await settle();
  assert.equal(h.calls.need, 1, 'a stored plug-in loads the part at start');
  assert.equal(h.calls.check, 1, 'and checks what is installed');
  assert(h.calls.refresh >= 1, 'and paints Settings');
}
{
  const h = harness({stored: true, android: true});
  h.boot();
  await settle();
  assert.equal(h.calls.need, 1, "Android's plug-ins pack loads the part at start");
}
{
  const h = harness();
  h.listeners.get('rapier:platform-resources')?.({detail: {plugins: ['math']}});
  await settle();
  assert.equal(h.calls.need, 0, 'a pack without PDF import leaves the part out');
  h.listeners.get('rapier:platform-resources')?.({detail: {plugins: ['pdf']}});
  await settle();
  assert.equal(h.calls.need, 1, 'a pack with PDF import loads the part');
}
console.log('pdf part check passed: out of core, carried, quiet at start unless stored, loaded before install and import');

// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { PARTS } = await import(pathToFileURL(join(root, 'tools/parts.mjs')).href);
const { inspect } = await import(pathToFileURL(join(root, 'tools/size-ledger.mjs')).href);

const ocrPart = PARTS.find(part => part.id === 'ocr');
assert(ocrPart, 'tools/parts.mjs must declare the ocr part');
assert(!ocrPart.fetched, 'the ocr part must be carried in saved copies, not marked fetched');
assert.deepEqual(ocrPart.scripts, ['images/ocr.js'], 'ocr part owns images/ocr.js');
assert.deepEqual(ocrPart.styles, [], 'ocr part owns no style rows');
assert.deepEqual(ocrPart.globals, { RapierOcr: 'images/ocr.mjs' }, 'ocr part publishes RapierOcr');

const gradleSrc = await readFile(join(root, 'android/app/build.gradle.kts'), 'utf8');
assert(gradleSrc.includes('"rapier-ocr-*.txt"'), 'android/app/build.gradle.kts must stage rapier-ocr-*.txt');

const shareSrc = await readFile(join(root, 'editor/share.js'), 'utf8');
const shareLoop = shareSrc.match(/for \(const id of \[([^\]]*'structure'[^\]]*)\]\)/);
assert(shareLoop && /'ocr'/.test(shareLoop[1]), 'editor/share.js must carry ocr part in Share');

const wrapSrc = await readFile(join(root, 'skills/rapier-html/wrap.mjs'), 'utf8');
assert(wrapSrc.includes("'rapier-part-ocr'"), 'skills/rapier-html/wrap.mjs carry() must keep the ocr part in a saved page');

const builtHtmlPath = join(root, 'rapier.html');
if (fs.existsSync(builtHtmlPath)) {
 const builtHtml = await readFile(builtHtmlPath, 'utf8');
 const art = inspect(builtHtml);
 const coreShared = art.text('rapier-shared.js');
 const coreEditor = art.text('rapier-editor.js');
 assert(!coreShared.includes('images/ocr.mjs'), 'images/ocr.mjs must not remain in core rapier-shared.js');
 assert(!coreEditor.includes('rapier-text-in-pictures'), 'images/ocr.js worker setup must not remain in core rapier-editor.js');
 assert(!coreEditor.includes('DOWNLOADING TEXT IN PICTURES'), 'images/ocr.js prompt painter must not remain in core rapier-editor.js');
}

const portablePath = join(root, 'dist/chatgpt/rapier.html');
if (fs.existsSync(portablePath)) {
 const portableHtml = await readFile(portablePath, 'utf8');
 assert(portableHtml.includes('id="rapier-part-ocr"'), 'saved all-parts copy must carry id="rapier-part-ocr" inline');
}

const doorPath = join(root, 'images/ocr-door.js');
assert(fs.existsSync(doorPath), 'images/ocr-door.js must exist in core');
const doorSrc = await readFile(doorPath, 'utf8');
const ocrSrc = await readFile(join(root, 'images/ocr.js'), 'utf8');

class FakeElement {
 constructor(action) { this.dataset = { action }; }
 closest(sel) { return sel === '[data-action]' && this.dataset.action ? this : null; }
}

function makeHarness(storedOcrKeys = []) {
 const elements = {
   'ocr-plugin-action': { hidden: false, disabled: false, textContent: 'INSTALL TEXT IN PICTURES' },
   'ocr-plugin-installed': { hidden: true, textContent: '' },
   'ocr-plugin-title': { textContent: '' },
   'ocr-plugin-body': { textContent: '', style: {} },
   'ocr-plugin-progress': { hidden: true, textContent: '' },
   'ocr-plugin-error': { hidden: true, textContent: '' },
   'ocr-plugin-install': { disabled: false, textContent: '' },
   'ocr-plugin-overlay': { addEventListener() {} },
 };
 const clickListeners = [];
 let needCalls = 0;
 let partLoaded = false;
 let dialogOpened = 0;
 let bootResolve;
 const bootFacts = new Promise(r => { bootResolve = r; });

 const ctx = vm.createContext({
   console, Date, Set, Map, Promise, Uint8Array, TextEncoder, URL, Blob, AbortSignal,
   CustomEvent: class CustomEvent { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
   Element: FakeElement,
   setTimeout: fn => { fn(); return 1; },
   clearTimeout() {},
   document: {
     hidden: false,
     getElementById: id => elements[id] || null,
     addEventListener: (type, fn) => { if (type === 'click') clickListeners.push(fn); },
   },
   window: { addEventListener() {}, dispatchEvent() {} },
   openDialog: () => { dialogOpened++; },
   closeDialog: () => {},
   showToast: () => {},
   _rapierPluginSize: b => Math.round(b / 1e6) + ' MB',
   _rapierPluginProgress: () => () => {},
   _rapierProviders: { ocr: null },
   RapierBundleIO: {
     store: name => ({
       keys: async () => name === 'ocr' ? storedOcrKeys : [],
       get: async () => null, put: async () => {}, remove: async () => {},
     }),
     bytes: v => v,
     fromBase64: () => new Uint8Array(0),
   },
   RapierPluginLoader: {
     files: opts => {
       const prov = { status: storedOcrKeys.length ? 'ready' : 'absent', check: async () => {}, install: async () => {}, reinstall: async () => {}, forget: async () => true };
       ctx._rapierProviders[opts.key] = prov;
       return prov;
     },
   },
   RapierParts: {
     has: id => id === 'ocr',
     ready: id => id === 'ocr' && partLoaded,
     need: async id => {
       assert.equal(id, 'ocr');
       needCalls++;
       if (!partLoaded) {
         partLoaded = true;
         ctx.globalThis.RapierOcr = {
           OCR_VERSION: 'ppocrv6-tiny-0.1.0+ort-1.30.0',
           OCR_FILES: [{ name: 'runtime', bytes: 1024 }],
           OCR_TRANSFER_BYTES: 21000000,
           createOcrReader: () => ({ read: async () => ({ width: 1, height: 1, lines: [] }), close() {} }),
           createPictureReadings: () => ({ readings: new Map(), reading: async () => null, cached: async () => null, forget: async () => {}, pause() {} }),
           ocrWorkerSource: () => '',
         };
         vm.runInContext(ocrSrc, ctx);
       }
     },
   },
 });
 ctx.globalThis = ctx;
 ctx.window.RapierPlatform = { environment: { native: false }, resources: {} };
 ctx._rapierPartReady = async id => { await ctx.RapierParts.need(id); return true; };
 ctx.__bootFacts = bootFacts;
 vm.runInContext('const _rapierBootFactsPublished = __bootFacts;', ctx);
 vm.runInContext(doorSrc, ctx);
 return { ctx, clickListeners, bootResolve, getNeedCalls: () => needCalls, getDialogOpened: () => dialogOpened };
}

{
 const h = makeHarness([]);
 h.bootResolve();
 await new Promise(r => setImmediate(r));
 await new Promise(r => setImmediate(r));
 assert.equal(h.getNeedCalls(), 0, 'fresh first open must never load ocr part');
 assert.equal(vm.runInContext('_rapierOcr.provider.status', h.ctx), 'absent');
 for (const fn of [...h.clickListeners]) fn({ target: new FakeElement('ocr-install') });
 await new Promise(r => setImmediate(r));
 await new Promise(r => setImmediate(r));
 assert.equal(h.getNeedCalls(), 1, 'tapping INSTALL TEXT IN PICTURES loads ocr part on first use');
 assert.equal(h.getDialogOpened(), 1, 'first tap opens #ocr-plugin-overlay once ocr part arrives');
}
{
 const h = makeHarness(['runtime']);
 h.bootResolve();
 await new Promise(r => setImmediate(r));
 await new Promise(r => setImmediate(r));
 assert.equal(h.getNeedCalls(), 1, 'stored ocr plug-in state loads ocr part after boot');
 assert.equal(h.getDialogOpened(), 0, 'stored ocr boot load stays quiet');
}
console.log('ocr part check passed: out of core page, silent on first open, loads on first use, carried in saved copies and Share');

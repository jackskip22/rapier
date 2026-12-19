// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {PARTS, PART_IDS, inlineParts, partElement} from './parts.mjs';
import {appSet} from './app-sets.mjs';
import {unpackGroup} from './packed-group.mjs';
import {carry} from '../skills/rapier-html/wrap.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('PARTS and carried manifests register acorn without fetched', () => {
  assert.ok(PART_IDS.includes('acorn'), 'PART_IDS includes acorn');
  const part = PARTS.find(row => row.id === 'acorn');
  assert.ok(part, 'PARTS has acorn entry');
  assert.equal(part.fetched, undefined, 'acorn is carried in saved copies');
  assert.deepEqual(part.scripts, ['editor/acorn-part.js']);
  assert.deepEqual(part.styles, []);
  assert.deepEqual(part.globals, {});

  const scripts = JSON.parse(fs.readFileSync(path.join(ROOT, 'editor/scripts.json'), 'utf8'));
  assert.ok(scripts.includes('editor/acorn-part.js'), 'editor/scripts.json includes editor/acorn-part.js');

  const gradle = fs.readFileSync(path.join(ROOT, 'android/app/build.gradle.kts'), 'utf8');
  assert.ok(gradle.includes('"rapier-acorn-*.txt"'), 'Android asset staging includes rapier-acorn-*.txt');
  assert.ok(appSet('rapier').parts.includes('acorn'), 'rapier app set carries acorn');

  const shell = '<!doctype html><html><body><script type="application/rapier-runtime" id="rapier-editor-runtime">core</script>\n</body></html>';
  const fakeParts = PART_IDS.map(id => ({id, body: 'body_' + id, element: partElement(id, 'body_' + id)}));
  const inlined = inlineParts(shell, fakeParts);
  assert.ok(inlined.includes('id="rapier-part-acorn"'), 'inlineParts embeds rapier-part-acorn');
  const carried = carry(inlined, []);
  assert.ok(carried.includes('id="rapier-part-acorn"'), 'wrap.mjs carry() retains rapier-part-acorn in base saved copies');
});

test('rapier.html omits lib-acorn and inline parts while parts/rapier-acorn-*.txt carries the pinned Acorn bundle', () => {
  const page = fs.readFileSync(path.join(ROOT, 'rapier.html'), 'utf8');
  assert.equal(page.includes('id="lib-acorn"'), false, 'lib-acorn element is out of rapier.html');
  assert.equal(page.includes('acorn-8.19.0.modern.js'), false, 'acorn vendor span is out of rapier.html');
  assert.deepEqual(page.match(/id="rapier-part-[a-z0-9-]*"/g) || [], [], 'rapier.html carries no inline parts');

  const provenance = JSON.parse(fs.readFileSync(path.join(ROOT, 'shell/vendor/PROVENANCE.json'), 'utf8'));
  const pin = provenance.files['acorn-8.19.0.modern.js'];
  assert.ok(pin, 'PROVENANCE.json pins acorn-8.19.0.modern.js');

  const partsDir = path.join(ROOT, 'parts');
  assert.ok(fs.existsSync(partsDir), 'parts directory exists');
  const acornFile = fs.readdirSync(partsDir).find(name => /^rapier-acorn-[0-9a-f]{16}\.txt$/.test(name));
  assert.ok(acornFile, 'built rapier-acorn part file exists in parts/');

  const rawPart = fs.readFileSync(path.join(partsDir, acornFile), 'utf8');
  const {bytes} = unpackGroup(rawPart);
  const spans = [...rawPart.matchAll(/\/\* RAPIER_VENDOR_SPAN (\S+) offset=(\d+) bytes=(\d+) \*\//g)];
  const scriptSpan = spans.find(row => row[1] === 'rapier-part-acorn.js');
  assert.ok(scriptSpan, 'rapier-part-acorn.js span is present');
  const scriptSource = bytes.subarray(Number(scriptSpan[2]), Number(scriptSpan[2]) + Number(scriptSpan[3])).toString('utf8');

  const realm = {};
  realm.globalThis = realm;
  vm.runInNewContext(scriptSource, realm);
  assert.equal(typeof realm._rapierAcornSource, 'string', 'running rapier-part-acorn.js installs _rapierAcornSource');
  assert.equal(Buffer.byteLength(realm._rapierAcornSource), pin.bytes, 'pinned Acorn byte length matches');
  assert.equal(createHash('sha256').update(realm._rapierAcornSource).digest('hex'), pin.sha256, 'pinned Acorn SHA-256 matches');
});

test('structure and compare workers load acorn on first use and Share carries acorn like fonts without failing offline', async () => {
  const vendorAcorn = fs.readFileSync(path.join(ROOT, 'shell/vendor/acorn-8.19.0.modern.js'), 'utf8');
  const structureSrc = fs.readFileSync(path.join(ROOT, 'editor/structure-worker.js'), 'utf8');
  const engineSrc = fs.readFileSync(path.join(ROOT, 'editor/engine.js'), 'utf8');
  const shareSrc = fs.readFileSync(path.join(ROOT, 'editor/share.js'), 'utf8');

  assert.equal(shareSrc.includes("_rapierWhenRuntime('lib-acorn')"), false, 'share.js no longer awaits lib-acorn runtime element');

  let needCalls = [];
  const structStart = structureSrc.indexOf('async function _buildStructureWorkerSource()');
  const structEnd = structureSrc.indexOf('\nconst _RAPIER_STRUCTURE_BOOT_MS', structStart);
  assert.ok(structStart >= 0 && structEnd > structStart);
  const structCtx = {
    RapierParts: {
      async need(id) {
        needCalls.push(id);
        structCtx._rapierAcornSource = vendorAcorn;
      },
    },
    _rapierStructureAnalyze: function analyzeStub(req) { return {ok: true, tokens: Boolean(self.acorn), req}; },
    _rapierStructureWorkerBody: function bodyStub() {},
  };
  structCtx.globalThis = structCtx;
  vm.runInNewContext(structureSrc.slice(structStart, structEnd), structCtx);
  assert.deepEqual(needCalls, [], 'cold page has not requested acorn');
  const builtWorkerSrc = await structCtx._buildStructureWorkerSource();
  assert.deepEqual(needCalls, ['acorn'], 'first structure worker build loads acorn');
  assert.ok(builtWorkerSrc.startsWith(vendorAcorn), 'structure worker starts with pinned Acorn source');
  const workerRealm = {TextEncoder, TextDecoder};
  workerRealm.self = workerRealm;
  workerRealm.globalThis = workerRealm;
  vm.runInNewContext(builtWorkerSrc, workerRealm);
  const parsed = workerRealm.acorn.parse('export const answer = /[[a-z]--[aeiou]]/v;', {ecmaVersion: 'latest', sourceType: 'module'});
  assert.equal(parsed.body.length, 1);

  const compareSrc = fs.readFileSync(path.join(ROOT, 'editor/compare-block.js'), 'utf8');
  const cmpStart = compareSrc.indexOf('async function _rapierCompareMakeWorker()');
  const cmpEnd = compareSrc.indexOf('\nfunction _rapierCompareTakeWorkerLoaded()', cmpStart);
  assert.ok(cmpStart >= 0 && cmpEnd > cmpStart);
  let cmpNeedCalls = [];
  let createdWorkerSource = '';
  const cmpCtx = {
    RapierParts: {
      async need(id) {
        cmpNeedCalls.push(id);
        cmpCtx._rapierAcornSource = vendorAcorn;
      },
    },
    RapierDiffStructure: {workerSource: () => 'globalThis.__diffStructLoaded = Boolean(globalThis.acorn);'},
    RapierDiff: {workerSource: () => 'globalThis.__diffLoaded = true;'},
    RapierWorkerExecution: {
      createWorkerExecution({source}) {
        createdWorkerSource = source;
        return {ready: Promise.resolve(), terminate() {}};
      },
    },
    _rapierCompareWorkerMain: function mainStub() {},
  };
  cmpCtx.globalThis = cmpCtx;
  vm.runInNewContext(compareSrc.slice(cmpStart, cmpEnd), cmpCtx);
  assert.deepEqual(cmpNeedCalls, [], 'cold compare runtime has not requested acorn');
  await cmpCtx._rapierCompareMakeWorker();
  assert.deepEqual(cmpNeedCalls, ['acorn'], 'first compare worker creation loads acorn');
  const cmpWorkerRealm = {};
  cmpWorkerRealm.self = cmpWorkerRealm;
  cmpWorkerRealm.globalThis = cmpWorkerRealm;
  vm.runInNewContext(createdWorkerSource, cmpWorkerRealm);
  assert.equal(cmpWorkerRealm.__diffStructLoaded, true, 'compare worker executes with globalThis.acorn present');

  const choicesStart = shareSrc.indexOf('async function _rapierPortableChoices(');
  const choicesEnd = shareSrc.indexOf('\nfunction _rapierPortableRequiredPlugins(', choicesStart);
  const shareBlock = choicesEnd > choicesStart ? shareSrc.slice(choicesStart, choicesEnd) : shareSrc.slice(choicesStart);
  assert.ok(shareBlock.includes("'acorn'"), 'share.js carried-parts loop includes acorn');
});

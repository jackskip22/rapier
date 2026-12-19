#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import {resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
const source = await readFile(process.argv[2] || resolve(dirname(fileURLToPath(import.meta.url)), '../shell/parts.js'), 'utf8');
const pin = {id: 'drawing', label: 'Drawing', file: 'rapier-drawing-0000000000000000.txt', bytes: 12, sri: 'x'};
const calls = {verify: 0, inflated: [], executed: []};
const element = {tagName: 'SCRIPT', type: 'application/rapier-runtime', textContent: 'packed é body'};
const document = {readyState: 'complete', getElementById: id => id === 'rapier-part-drawing' ? element : null,
  querySelector: () => null, querySelectorAll: () => [], addEventListener() {}};
const window = {dispatchEvent() {}, addEventListener() {}, RapierPlatform: {environment: {id: 'web'}}};
const names = ['rapier-part-drawing-shared.js', 'rapier-part-drawing-styles.json', 'rapier-part-drawing.js'];
const context = vm.createContext({window, document, TextDecoder, TextEncoder, CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
  dispatchEvent() {}, console,
  RapierBundleIO: {verifySha384: async () => { calls.verify++; throw new Error('secure hash API unavailable'); }, store: () => ({})},
  RapierBundledPlugins: {need: async () => {}},
  _rapierInflateVendor: async (id, text) => { calls.inflated.push([id, text]); return names.map(name => ({name, source: ''})); },
  _rapierExecuteBootSource: async span => { calls.executed.push(span.name); },
  _rapierStyleElements: () => []});
const parts = vm.runInContext(source.replace('/* RAPIER_PARTS */ null', JSON.stringify([pin])) + '\nRapierParts;', context);
await parts.need('drawing');
assert.equal(calls.verify, 0, 'a carried part is not hashed against a pin the same file wrote');
assert.deepEqual(calls.inflated, [['rapier-part-drawing', element.textContent]], 'the element text goes to the envelope as it lies');
assert.deepEqual(calls.executed, [names[0], names[2]], 'the part runs');
assert.equal(parts.ready('drawing'), true);
assert.equal(await parts.element('drawing'), '<script type="application/rapier-runtime" id="rapier-part-drawing">' + element.textContent + '</script>\n');
assert.equal(calls.verify, 0);
console.log('carried part: no hash call, text read in place, runs and re-emits');

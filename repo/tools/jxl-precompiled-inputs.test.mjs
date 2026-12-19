// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {basename, join, relative} from 'node:path';
import vm from 'node:vm';
import acorn from '../agent/vendor/acorn.mjs';

test('precompiled attribution keeps only imports that contributed bytes', async () => {
  const source = readFileSync(new URL('./jxl7-build.mjs', import.meta.url), 'utf8');
  const parsed = acorn.parse(source, {ecmaVersion: 'latest', sourceType: 'module'});
  const declaration = parsed.body.find(node => node.type === 'FunctionDeclaration' && node.id.name === 'precompiledEntry');
  assert.ok(declaration, 'the build owns precompiledEntry');
  const original = {bytes: 23, imports: [], exports: ['encode'], entryPoint: 'images/jxl/v7/index.mjs', inputs: {
    'images/jxl/photo-rebuild.mjs': {bytesInOutput: 12},
    'images/jxl/ssimulacra2.mjs': {bytesInOutput: 11},
    'images/jxl/decode-frame.mjs': {bytesInOutput: 0},
  }};
  const built = {metafile: {outputs: {'dist/index.mjs': original}, precompiled: {}}};
  const writes = new Map();
  const context = vm.createContext({
    Buffer, built, basename, join, relative, repo: '/build', dist: '/build/dist', finalMaps: false,
    precompiledEntries: new Map(), embeddedStores: new Map(), contents: {index: []},
    readFile: async () => 'export const encode=0;',
    writeFile: async (path, value) => { writes.set(path, value); },
    precompiledWriter: async () => ({code: 'export const encode=1;', edits: [{}], provenance: {}}),
  });
  vm.runInContext(source.slice(declaration.start, declaration.end), context);
  assert.equal(await vm.runInContext("precompiledEntry('index', [])", context), 'index.precompiled');
  const derived = JSON.parse(JSON.stringify(built.metafile.outputs['dist/index.precompiled.mjs']));
  assert.deepEqual(derived.inputs, {
    'images/jxl/photo-rebuild.mjs': {},
    'images/jxl/ssimulacra2.mjs': {},
  });
  assert.equal(derived.derivedFrom, 'dist/index.mjs');
  assert.equal(derived.inputByteCounts, 'not measured after byte-store removal');
  assert.equal(writes.get('/build/dist/index.precompiled.mjs'), 'export const encode=1;');
  assert.equal(original.inputs['images/jxl/decode-frame.mjs'].bytesInOutput, 0, 'the original evidence is unchanged');
});

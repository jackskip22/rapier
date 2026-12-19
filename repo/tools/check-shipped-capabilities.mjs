#!/usr/bin/env node
// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {packedArtifact} from './artifact-runtime.mjs';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {restoreSymbols} from './runtime-symbols.mjs';
import vm from 'node:vm';
import {declarations as runtimeDeclarations} from './check-satellite-support.mjs';

const root = resolve(process.argv[2] || 'repo');
const artifact = resolve(root, process.argv[3] || 'rapier.html');
try {
  const {default: acorn} = await import(pathToFileURL(resolve(root, 'agent/vendor/acorn.mjs')));
  const {parse} = acorn;
  const {html, outside, spans, groups, reader: readerPack} = await packedArtifact(root, artifact);
  const core = spans.get(readerPack ? 'reader.js' : 'rapier-shared.js');
  assert(core, readerPack ? 'the reader pack has no reader.js span' : 'verified rapier-shared.js span is absent');
  const partSources = [...spans].filter(([name]) => /^rapier-part-[a-z]+-shared\.js$/.test(name));
  const source = [core, ...partSources.map(([, code]) => code)].join('\n');
  const modules = new Set(), declarations = [];
  const table = name => readerPack ? typeof name === 'string' : name === 'modules';
  const walk = node => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'AssignmentExpression' && node.left.type === 'MemberExpression') {
      const l = node.left, r = node.right;
      if (l.object.type === 'Identifier' && table(l.object.name) && l.computed && l.property.type === 'Literal') modules.add(l.property.value);
      if (l.object.type === 'Identifier' && l.object.name === 'globalThis' && r.type === 'CallExpression' && r.callee.type === 'MemberExpression' && r.callee.object.name === 'Object' && r.callee.property.name === 'freeze') {
        const a = r.arguments[0];
        if (a?.type === 'MemberExpression' && a.object.type === 'Identifier' && table(a.object.name) && a.computed && a.property.type === 'Literal') declarations.push({global:l.computed ? l.property.value : l.property.name, module:a.property.value});
      }
    }
    for (const v of Object.values(node)) if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === 'object') walk(v);
  };
  const codecs = readerPack ? '' : spans.get('rapier-codecs.js') || '';
  if (codecs) walk(parse(codecs, {ecmaVersion:'latest'}));
  walk(parse(source, {ecmaVersion:'latest'}));
  assert(declarations.length > 0, 'no module globals found; update this test for a changed artifact grammar');
  const missing = declarations.filter(d => !modules.has(d.module));
  assert.equal(missing.length, 0, 'published globals must resolve to assembled modules, not Object.freeze(undefined)');
  if (readerPack) {
    for (const name of ['rapier-reader-style', 'markup', 'markdown-it.js', 'dompurify.js', 'reader.js']) assert(spans.get(name)?.length > 0, 'the reader pack has no ' + name);
    const {READER_CAPABILITIES} = await import(pathToFileURL(resolve(root, 'tools/reader-build.mjs')));
    const carried = new Set(declarations.map(d => d.global)), absent = READER_CAPABILITIES.filter(name => !carried.has(name));
    assert.equal(absent.length, 0, 'the reader does not carry: ' + absent.join(', '));
    assert(/\bmarkdownit\b/.test(spans.get('reader.js')) && /\bDOMPurify\b/.test(spans.get('reader.js')), 'the reader script no longer reads its libraries');
    assert(/\bRapierUnpack\b/.test(outside), 'the reader loader no longer publishes RapierUnpack');
  }
  const host = () => ({TextEncoder,TextDecoder,Uint8Array,ArrayBuffer,DataView,Blob,File,URL,DOMException,
    crypto:globalThis.crypto,ReadableStream,TransformStream,CompressionStream,DecompressionStream,AbortController,performance,setTimeout,btoa,atob,structuredClone});
  const workers = [];
  const box = host(); box.window = box;
  if (!readerPack) {
    const inlineLoader = [...outside.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)]
      .map(tag => tag[1]).find(script => script.includes('function _rapierInflateVendor('));
    assert(inlineLoader, 'the packed page has no runtime loader');
    const symbols = JSON.parse(await readFile(resolve(root, 'dist/runtime-symbols-full.json'), 'utf8'));
    const loader = restoreSymbols(inlineLoader.trim(), symbols['rapier-loader.js']);
    const context = vm.createContext(box);
    Object.assign(box, {
      _rapierCodecsReady: null,
      _rapierPacked: {inflate: async id => {
        assert(groups.has(id), 'packed runtime is absent: ' + id);
        return groups.get(id);
      }},
      _rapierWhenRuntime: async id => assert(groups.has(id), 'packed runtime is absent: ' + id),
      _rapierInflateVendor: async id => {
        assert(groups.has(id), 'packed runtime is absent: ' + id);
        const spans = groups.get(id);
        if (id === 'rapier-styles-runtime') spans[0].fonts = box.RapierCodecs.modules['shell/fonts/docx-fonts.mjs'].DOCX_FONTS.map(font => font.read());
        return spans;
      },
      _rapierExecuteVendorSource: (name, source) => vm.runInContext(source, context, {timeout:20000, filename:name}),
      _rapierStyleElements: () => [{}],
      document: {fonts: {add() {}}, getElementById: id => ({textContent: id})},
      FontFace: class {load() {return Promise.resolve(this);}},
    });
    const {fonts} = await vm.runInContext(runtimeDeclarations(loader, ['_rapierLoadCodecs']) +
      '\n_rapierLoadCodecs().then(() => { _rapierStyleElements = () => [{}]; return _rapierLoadPaintStyles(false); });', context, {timeout:20000, filename:'packed-paint-loader.js'});
    const nativeFaces = await fonts;
    assert.equal(nativeFaces.length, 4, 'the editor carries the regular and bold faces of Geist and Geist Mono');
    assert(nativeFaces.every(result => result.status === 'fulfilled'), 'the packed font owner supplies every native face');
    vm.runInContext(source, context, {timeout:20000, filename:'packed-rapier-shared.js'});
  }
  if (readerPack) assert(!declarations.some(d => /Worker$/.test(d.global)), 'the reader carries a worker factory');
  else for (const global of ['RapierNotesBackupWorker','RapierNotesOPFSWorker','RapierImageInspection','RapierRecoveryWorker']) {
    if (!declarations.some(d => d.global === global)) continue;
    assert.equal(typeof box[global]?.workerSource,'function',global+' retains its source factory');
    const workerSource=box[global].workerSource(), worker=host();worker.self=worker;worker.postMessage=()=>{};
    new vm.Script(workerSource,{filename:global+'.js'}).runInNewContext(worker,{timeout:20000});
    assert.equal(typeof worker.onmessage,'function',global+' installs its message receiver');
    workers.push({global,bytes:Buffer.byteLength(workerSource),sha256:createHash('sha256').update(workerSource).digest('hex')});
  }
  const shell = [...spans].filter(([name]) => name !== (readerPack ? 'reader.js' : 'rapier-shared.js')).map(([, text]) => text).join('\n') + '\n' + outside;
  const unnamed = declarations
    .filter(d => readerPack ? (source.match(new RegExp('\\b' + d.global + '\\b', 'g')) || []).length < 2 : !new RegExp('\\b' + d.global + '\\b').test(shell))
    .map(d => d.global);
  console.log(JSON.stringify({artifact, sha256:createHash('sha256').update(html).digest('hex'), modules:modules.size, moduleIds:[...modules].sort(), globals:declarations.length, missing, unnamed, declarations, workers}, null, 2));
  if (unnamed.length) console.error('note: ' + unnamed.length + ' published capability/capabilities are not named by any shipped shell file yet (' + unnamed.join(', ') + '). That is information, not a fault: unfinished work is written this way. Nothing is removed for appearing here.');
} catch (error) {
  console.error(error.stack || String(error));
  process.exitCode = 1;
}

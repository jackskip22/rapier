#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import {VERSION} from '../version.mjs';
import {runtime} from './artifact-runtime.mjs';
import {checkReleaseGate} from './release-gate.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const docs = resolve(root, '../docs');
const json = name => JSON.parse(readFileSync(resolve(docs, name), 'utf8'));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const file = name => { const bytes = readFileSync(resolve(root, name)); return {path: name, bytes: bytes.length, sha256: hash(bytes)}; };
const pages = ['rapier.html'].map(file);
const build = json('build.json'), witness = json('witness.json'), candidate = json('candidate.json');
const qualify = json('qualify.json'), artifactChecks = json('artifact-checks.json');
assert.equal(VERSION, build.release, 'source version differs from the supplied build receipt');

const bindings = [
  ['build.editor', build.editor, pages[0]],
  ['build.profiles.full', build.profiles.full, pages[0]],
  ['witness.html', witness.html, pages[0]],
  ['candidate.htmlDigestAtBuild', {sha256: candidate.htmlDigestAtBuild}, pages[0]],
  ['qualify.build', qualify.build, pages[0]],
  ['artifact-checks', artifactChecks, pages[0]],
];
for (const [name, receipt, actual] of bindings) {
  assert.equal(receipt?.sha256, actual.sha256, name + ' SHA-256 does not match ' + actual.path);
  if (receipt.bytes !== undefined) assert.equal(receipt.bytes, actual.bytes, name + ' byte count');
}
const gate = checkReleaseGate(docs);
assert(gate.ok, 'supplied release receipts are not admitted: ' + gate.problems.join('; '));

const graphs = pages.map(page => {
  const args = ['tools/check-shipped-capabilities.mjs', '.', ...(page.path === 'rapier.html' ? [] : [page.path])];
  const run = spawnSync(process.execPath, args, {cwd: root, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024});
  if (run.error) throw run.error;
  assert.equal(run.status, 0, args.join(' ') + '\n' + run.stderr);
  const graph = JSON.parse(run.stdout);
  assert.equal(graph.sha256, page.sha256, page.path + ' changed while measuring');
  return {...page, command: 'node ' + args.join(' '), modules: graph.modules,
    publishedCapabilities: graph.globals, missing: graph.missing, unnamed: graph.unnamed};
});

const families = [
  ['Editor, source and recovery', 'a27 b07 bear compat copy editor exactness fixo formatting frontmatter hydration markdown mermaid persistence point reopen save select source undo worker'],
  ['Pictures and wrapping', 'image jxl linked picture'],
  ['Draw', 'draw ink'], ['Paint', 'paint'], ['Notes', 'notes'],
  ['Import, export and carried pages', 'backup docx export html page pdf share'],
  ['Agent door and review', 'agent apps comments generic mcp review will'],
  ['Security', 'raw sanitizer security'], ['Android boundaries', 'android d03'],
  ['Sync transports and session', 'cloud cloudflare sync'],
  ['Build, profiles and harness', 'candidate engine profile release runtime styles'],
].map(([name, prefixes]) => ({name, prefixes: prefixes.split(' '), rows: []}));
const names = witness.results.map(row => row.name);
assert(names.length > 0, 'empty witness receipt');
assert.equal(new Set(names).size, names.length, 'duplicate witness receipt rows');
const manifest = readdirSync(resolve(root, 'tools/witnesses')).filter(n => n.endsWith('.mjs') && !n.startsWith('_')).map(n => n.slice(0, -4)).sort();
assert.deepEqual([...names].sort(), manifest, 'receipt does not cover the actual witness manifest');
for (const row of witness.results) {
  const matches = families.filter(f => f.prefixes.includes(row.name.split('-')[0]));
  assert.equal(matches.length, 1, 'unclassified or multiply counted witness: ' + row.name);
  matches[0].rows.push({name: row.name, verdict: row.verdict});
}
for (const f of families) { f.count = f.rows.length; f.passed = f.rows.filter(r => r.verdict === 'pass').length; }

const packed = await runtime(root, 'rapier.html');
const ui = packed.spans.get('rapier-ui.html');
assert(ui, 'packed UI is absent');
const box = {TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, DataView, Blob, URL, DOMException, btoa, atob,
  crypto: globalThis.crypto, ReadableStream, TransformStream, CompressionStream, DecompressionStream, AbortController};
box.window = box;
vm.runInNewContext((packed.spans.get('rapier-codecs.js') || '') + '\n' + packed.spans.get('rapier-shared.js') + '\n' +
  packed.spans.get('rapier-part-notes-shared.js'), box, {timeout: 20000});
const choices = (box.RapierModuleRegistry.modules['notes/import.mjs']?.NOTES_IMPORT_CHOICES || []).map(([id, label]) => ({id, label}));
assert(choices.length && choices.every(c => c.id && c.label), 'import menu cannot be measured');
assert.equal(new Set(choices.map(c => c.id)).size, choices.length, 'duplicate import choices');
const nonExternal = new Set(['rapier', 'restore', 'any']);
const externalApps = choices.filter(c => !nonExternal.has(c.id));
const providers = JSON.parse(JSON.stringify(box.RapierModuleRegistry.modules['notes/cloud-providers.mjs']?.availability));
assert(Array.isArray(providers) && providers.length > 0, 'shipped provider catalogue is absent');
assert.equal(new Set(providers.map(p => p.id)).size, providers.length, 'duplicate provider IDs');
for (const page of pages) assert.deepEqual(file(page.path), page, page.path + ' changed during measurement');
console.log(JSON.stringify({
  scope: 'Artifact bytes and retained release receipts; no new browser/device/provider execution',
  measuredWithNode: process.version, version: VERSION,
  artifacts: [...graphs, file('sw.js')],
  receiptBindings: bindings.map(([name, , actual]) => ({name, artifact: actual.path, matches: true})),
  releaseGate: gate,
  witness: {file: '../docs/witness.json', sha256: hash(readFileSync(resolve(docs, 'witness.json'))),
    ranAt: witness.ranAt, node: witness.node, browser: witness.browser, viewport: witness.viewport,
    count: names.length, verdicts: Object.fromEntries([...new Set(witness.results.map(r => r.verdict))].map(v => [v, witness.results.filter(r => r.verdict === v).length])), families},
  headlessReceipt: {file: '../docs/qualify.json', count: qualify.suites.length, passed: qualify.suites.filter(s => s.ok === true).length, node: qualify.node, ranAt: qualify.ranAt},
  candidate: {sourceCommit: candidate.sourceCommit, sourceDigest: candidate.sourceDigest, sourceFiles: candidate.sourceFiles, builtAt: candidate.builtAt},
  imports: {choices, externalApps, externalAppCount: externalApps.length, namedAppsIncludingRapier: externalApps.length + Number(choices.some(c => c.id === 'rapier'))},
  providers: {count: providers.length, ready: providers.filter(p => p.ready === true).length, entries: providers},
}, null, 2));

// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {dirname, join} from 'node:path';
import {alphabet, moduleAlphabet, topLevelSources, cachesFor, stripRetired, entryOf, keptNames, propertyNames, fromRepo} from './jxl-short-names.mjs';
import {runtimeNames} from './jxl-runtime-names.mjs';
import {mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';

const terserRoot = process.env.TERSER ?? dirname(createRequire(import.meta.url).resolve('terser/package.json'));
const terser = createRequire(import.meta.url)(terserRoot);
const none = {seeds: [], sources: new Map(), kept: new Set(), reserved: new Set(), builtins: new Set(), written: new Set()};

test('a fixed alphabet spells as terser does, and refuses one that is not an alphabet', () => {
  const counted = alphabet();
  counted.reset(); counted.consider('zzzzyyyx', 1); counted.sort();
  const order = counted.order();
  assert.equal(order.slice(0, 3), 'zyx');
  const fixed = alphabet(order);
  for (const n of [0, 1, 53, 54, 55, 117, 3455, 3456]) assert.equal(fixed.get(n), counted.get(n));
  assert.equal(fixed.get(54), 'zz');
  assert.equal(fixed.consider, undefined, 'a fixed alphabet does not count characters');
  assert.throws(() => alphabet(order.slice(1) + 'a'));
  assert.throws(() => alphabet('0' + order.replace('0', '').slice(0, 63)));
});

test('esbuild\'s top-level names are keyed by source file and source name from its map', async () => {
  const {default: esbuild} = await import(join(process.env.ESBUILD ?? dirname(createRequire(import.meta.url).resolve('esbuild/package.json')), 'lib/main.js'));
  const result = await esbuild.build({stdin: {contents: 'import {helper, table} from "./a.mjs"; export function main(v) { return helper(v) + table[0]; }', resolveDir: '/', sourcefile: 'b.mjs'},
    bundle: true, minify: true, format: 'esm', sourcemap: 'external', write: false, outfile: '/out.mjs', logLevel: 'silent',
    plugins: [{name: 'a', setup(b) { b.onResolve({filter: /a\.mjs$/}, () => ({path: 'a.mjs', namespace: 'a'})); b.onLoad({filter: /.*/, namespace: 'a'}, () => ({contents: 'export function helper(x) { return x * 2; } export const table = [1, 2, 3];', loader: 'js'})); }}]});
  const code = result.outputFiles.find(f => f.path.endsWith('.mjs')).text, map = JSON.parse(result.outputFiles.find(f => f.path.endsWith('.map')).text);
  const keys = new Set(topLevelSources(code, map).values());
  assert.deepEqual([...keys].map(k => k.split('\0')[1]).sort(), ['helper', 'main', 'table']);
  const moved = new Set(topLevelSources(code, map, path => 'from-repo/' + path.split('/').pop()).values());
  assert.ok([...moved].every(k => k.startsWith('from-repo/')), [...moved].join());
});

test('a cached top-level name is never a name the script keeps, nor cached for a kept name', () => {
  const sources = new Map([['a', 'x.mjs\0one'], ['b', 'x.mjs\0two'], ['URL', 'x.mjs\0URL'], ['c', 'x.mjs\0three'], ['d', 'x.mjs\0four']]);
  const entry = {vars: {'x.mjs\0one': 'e', 'x.mjs\0two': 'URL', 'x.mjs\0URL': 't', 'x.mjs\0three': 'e', 'x.mjs\0four': 'do'}};
  const {vars, dropped} = cachesFor(entry, {...none, sources, kept: new Set(['URL'])});
  assert.deepEqual([...vars], [['a', 'e']]);
  assert.deepEqual(dropped.vars.sort(), ['x.mjs one', 'x.mjs two', 'x.mjs URL', 'x.mjs three', 'x.mjs four'].filter(k => k !== 'x.mjs one').sort());
});

test('a cached property name is never reserved, builtin, a seed\'s or one the script keeps as itself', () => {
  const seeds = [['crossing', 'Aa']];
  const entry = {props: {width: 'w', height: 'Aa', color: 'at', depth: 'k', kind: 'q', shade: 'r', gone: 'z'}};
  const written = new Set(['crossing', 'width', 'height', 'color', 'depth', 'kind', 'shade', 'k', 'q']);
  const {props, dropped} = cachesFor(entry, {...none, seeds, written, reserved: new Set(['r']), builtins: new Set(['at'])});
  assert.deepEqual([...props], [['crossing', 'Aa'], ['width', 'w']]);
  assert.deepEqual(dropped.props.sort(), ['color', 'depth', 'height', 'kind', 'shade'].sort());
});

test('the names a script keeps are its globals and direct exports, from terser\'s own scope analysis', async () => {
  const kept = await keptNames(terser, 'const local = 1; function f(a) { return a + local + someGlobal; } export function api() { return f(2); } export {f as g};', true);
  assert.ok(kept.has('someGlobal') && kept.has('api'));
  assert.ok(!kept.has('local') && !kept.has('f') && !kept.has('a') && !kept.has('g'));
});

test('a script\'s property names are its member names, keys and string keys', () => {
  assert.deepEqual([...propertyNames('a.b; a["c"]; ({d: 1, "e": 2, [f]: 3}); class K { g() {} h = 1 }', true)].sort(), ['b', 'c', 'd', 'e', 'g', 'h']);
});

test('the entry written back names top-level names by their source keys and leaves the seeds out', () => {
  const entry = entryOf('order', new Map([['a', 'e'], ['helper', 't']]), new Map([['crossing', 'Aa'], ['width', 'w']]), [['crossing', 'Aa']], new Map([['a', 'x.mjs\0one']]));
  assert.deepEqual(entry, {alphabet: 'order', vars: {'x.mjs\0one': 'e'}, props: {width: 'w'}});
});

test('the keys are the same from two checkouts and two output folders (the lead, 30 Nov: so it cannot come back)', async () => {
  const {default: esbuild} = await import(join(process.env.ESBUILD ?? dirname(createRequire(import.meta.url).resolve('esbuild/package.json')), 'lib/main.js'));
  const base = mkdtempSync(join(tmpdir(), 'short-names-'));
  try {
    const keysFrom = async (checkout, out) => {
      const repo = join(base, checkout, 'repo'), dist = join(base, out, 'dist');
      mkdirSync(join(repo, 'images/jxl'), {recursive: true});
      writeFileSync(join(repo, 'images/jxl/a.mjs'), 'export function helper(x) { return x * 2; } export const table = [1, 2, 3];');
      writeFileSync(join(repo, 'images/jxl/b.mjs'), 'import {helper, table} from "./a.mjs"; export function main(v) { return helper(v) + table[0]; }');
      await esbuild.build({entryPoints: [join(repo, 'images/jxl/b.mjs')], bundle: true, minify: true, format: 'esm', sourcemap: 'external',
        outfile: join(dist, 'b.mjs'), logLevel: 'silent'});
      const map = JSON.parse(readFileSync(join(dist, 'b.mjs.map'), 'utf8'));
      return [...topLevelSources(readFileSync(join(dist, 'b.mjs'), 'utf8'), map, fromRepo(repo, dist)).values()].sort();
    };
    const one = await keysFrom('one', 'out-one'), two = await keysFrom('deeper/checkout/two', 'elsewhere/out');
    assert.deepEqual(one, ['images/jxl/a.mjs\0helper', 'images/jxl/a.mjs\0table', 'images/jxl/b.mjs\0main']);
    assert.deepEqual(two, one);
  } finally { rmSync(base, {recursive: true, force: true}); }
});

test('splitting a file into layers by import inherits cached short names and moves zero bytes', async () => {
  const {default: esbuild} = await import(join(process.env.ESBUILD ?? dirname(createRequire(import.meta.url).resolve('esbuild/package.json')), 'lib/main.js'));
  const base = mkdtempSync(join(tmpdir(), 'short-layer-'));
  try {
    const buildWith = async (files, prevEntry) => {
      const repo = join(base, 'repo'), dist = join(base, 'dist');
      rmSync(repo, {recursive: true, force: true}); rmSync(dist, {recursive: true, force: true});
      mkdirSync(join(repo, 'images/jxl'), {recursive: true});
      for (const [name, text] of Object.entries(files)) writeFileSync(join(repo, 'images/jxl', name), text);
      await esbuild.build({entryPoints: [join(repo, 'images/jxl/entry.mjs')], bundle: true, minify: true, format: 'esm',
        sourcemap: 'external', outfile: join(dist, 'entry.mjs'), logLevel: 'silent'});
      const raw = readFileSync(join(dist, 'entry.mjs'), 'utf8');
      const map = JSON.parse(readFileSync(join(dist, 'entry.mjs.map'), 'utf8'));
      const sources = topLevelSources(raw, map, fromRepo(repo, dist), {helpers: true});
      const written = propertyNames(raw, true);
      const nth = prevEntry?.alphabet ? alphabet(prevEntry.alphabet) : moduleAlphabet(sources, written);
      const {vars, props} = cachesFor(prevEntry, {...none, sources, kept: await keptNames(terser, raw, true), written, nth, reserveRetired: Boolean(prevEntry)});
      const propCache = {props};
      const out = await terser.minify(raw, {module: true, ecma: 2020, compress: {defaults: false, unused: true, dead_code: true},
        mangle: {properties: {reserved: [], keep_quoted: 'strict', cache: propCache, nth_identifier: nth}, cache: {props: vars}, nth_identifier: nth}});
      stripRetired(vars); stripRetired(propCache.props);
      return {code: out.code, entry: entryOf(nth.order(), vars, propCache.props, [], sources)};
    };
    const monolithic = await buildWith({
      'shared.mjs': 'export function cost(v) { return {bytes: v * 4}; } export function heavy(v) { return [v, v + 1, v + 2, v + 3].reduce((a, b) => a + b, 0); }',
      'entry.mjs': 'import {cost, heavy} from "./shared.mjs"; export function run(x) { return cost(x).bytes + heavy(x); }',
    }, null);
    const layered = await buildWith({
      'shared-cost.mjs': 'export function cost(v) { return {bytes: v * 4}; }',
      'shared.mjs': 'export {cost} from "./shared-cost.mjs"; export function heavy(v) { return [v, v + 1, v + 2, v + 3].reduce((a, b) => a + b, 0); }',
      'entry.mjs': 'import {cost, heavy} from "./shared.mjs"; export function run(x) { return cost(x).bytes + heavy(x); }',
    }, monolithic.entry);
    assert.equal(layered.code, monolithic.code);
  } finally { rmSync(base, {recursive: true, force: true}); }
});

test('cutting a symbol reserves its retired short name so surviving and new symbols never shift', async () => {
  const entry = {alphabet: alphabet().order(), vars: {'m.mjs\0earlyCut': 'a', 'm.mjs\0keptFn': 'b'}, props: {oldProp: 'a', keptProp: 'b'}};
  const nth = alphabet(entry.alphabet);
  const sourcesAfter = new Map([['b', 'm.mjs\0keptFn'], ['c', 'm.mjs\0brandNew']]);
  const {vars, props} = cachesFor(entry, {...none, sources: sourcesAfter, written: new Set(['keptProp', 'newProp']), nth, reserveRetired: true});
  assert.equal(vars.get('b'), 'b');
  assert.notEqual(vars.get('c'), 'a', 'new symbol must not steal retired short name a');
  assert.ok(props.has('\0retired:a'), 'retired property short name stays reserved during minify');
  stripRetired(vars); stripRetired(props);
  assert.ok(![...vars.keys()].some(k => k.startsWith('\0')));
  assert.ok(![...props.keys()].some(k => k.startsWith('\0')));
});

test('per-module runtimeNames scopes reservations strictly to a module\'s own files and follows layer re-exports', async () => {
  const {runtimeNames} = await import('./jxl-runtime-names.mjs');
  const base = mkdtempSync(join(tmpdir(), 'runtime-scope-'));
  try {
    writeFileSync(join(base, 'table-base.mjs'), 'export const TABLE = {alphaKey: 1, betaKey: 2};');
    writeFileSync(join(base, 'table.mjs'), 'export {TABLE} from "./table-base.mjs";');
    writeFileSync(join(base, 'mod-a.mjs'), 'import {TABLE} from "./table.mjs"; export const pick = k => TABLE[k];');
    writeFileSync(join(base, 'mod-b.mjs'), 'const OTHER = {onlyInB: 9}; export const readB = k => OTHER[k] + globalThis.onlyHostB;');
    const namesA = runtimeNames(base, new Set([join(base, 'mod-a.mjs')]));
    assert.deepEqual(namesA, ['alphaKey', 'betaKey']);
  } finally { rmSync(base, {recursive: true, force: true}); }
});

test('per-module runtimeNames depends only on the files bundled into that module', () => {
  const dir = mkdtempSync(join(tmpdir(), 'runtime-names-'));
  try {
    writeFileSync(join(dir, 'own.mjs'), 'const TABLE = {alphaKey: 1, betaKey: 2}; export const pick = k => TABLE[k] ?? globalThis.ownHostField;');
    writeFileSync(join(dir, 'sibling.mjs'), 'const OTHER = {siblingSecret: 9}; export const other = k => OTHER[k] ?? navigator.siblingHostField;');
    const ownOnly = runtimeNames(dir, new Set([join(dir, 'own.mjs')]));
    assert.deepEqual(ownOnly, ['alphaKey', 'betaKey', 'ownHostField']);
    writeFileSync(join(dir, 'sibling.mjs'), 'const OTHER = {changedSiblingKey: 9, extraKey: 4}; export const other = k => OTHER[k] ?? window.anotherHostField;');
    const afterSiblingEdit = runtimeNames(dir, new Set([join(dir, 'own.mjs')]));
    assert.deepEqual(afterSiblingEdit, ownOnly);
  } finally { rmSync(dir, {recursive: true, force: true}); }
});

// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import vm from 'node:vm';
import {bundleModules, readNames} from './reader-modules.mjs';

test('module reads include aliased realms and literal global keys', () => {
  for (const source of [
    'const realm = globalThis; const {save, undo: reverse} = realm.RapierOwner;',
    'const owner = window.RapierOwner; owner.save(); owner.undo();',
    'const owner = globalThis["RapierOwner"]; owner.save(); owner.undo();',
    'globalThis.RapierOwner?.save(); globalThis.RapierOwner?.undo();',
  ]) assert.deepEqual([...readNames(source, 'RapierOwner')].sort(), ['save', 'undo']);
});

test('dynamic reads and escaped module objects retain the whole API', () => {
  for (const source of [
    'const owner = g.RapierOwner; owner[action]();',
    'const owner = globalThis.RapierOwner; install(owner);',
    'const owner = globalThis.RapierOwner; const alias = owner; alias.save();',
    'const {...rest} = globalThis.RapierOwner;',
  ]) assert.equal(readNames(source, 'RapierOwner'), null, source);
});


test('presence checks and shadowed aliases do not expose module fields', () => {
  assert.deepEqual([...readNames(`
    if (typeof globalThis.RapierOwner !== 'undefined') globalThis.RapierOwner.save();
    const owner = globalThis.RapierOwner;
    if (owner) owner.undo();
    function unrelated(owner) { install(owner); }
  `, 'RapierOwner')].sort(), ['save', 'undo']);
  assert.equal(readNames('let owner = globalThis.RapierOwner; owner.save();', 'RapierOwner'), null);
  assert.equal(readNames('const owner = globalThis.RapierOwner; function escape() { return owner; }', 'RapierOwner'), null);
});

async function fixture(files, use) {
  const root = await mkdtemp(join(tmpdir(), 'reader-module-graph-'));
  const put = async (path, source) => {
    await mkdir(dirname(join(root, path)), {recursive: true});
    await writeFile(join(root, path), source);
  };
  try {
    for (const [path, source] of Object.entries(files)) await put(path, source);
    const build = used => bundleModules({root, entries: {Owner: 'main.mjs'},
      used: new Map([['Owner', used ?? null]])});
    const execute = built => {
      const context = {order: []};
      vm.runInNewContext(built.text, context);
      return JSON.parse(JSON.stringify({value: context.Owner, order: context.order}));
    };
    await use({build, execute, put});
  } finally { await rm(root, {recursive: true, force: true}); }
}

test('namespace reads, sourced aliases and transitive edits use one dependency instance', async () => {
  await fixture({
    'leaf.mjs': 'globalThis.order.push("leaf"); export const word="水"; export const unused=7;',
    'forward.mjs': 'export {word as text, unused} from "./leaf.mjs";',
    'main.mjs': 'import * as first from "./forward.mjs"; import * as second from "./forward.mjs"; export const result=[first.text,first===second,Object.isFrozen(first)];',
  }, async ({build, execute, put}) => {
    const built = await build();
    assert.deepEqual(execute(built), {value: {result: ['水', true, true]}, order: ['leaf']});
    assert.equal(Object.keys(built.blocks).length, 3);
    await put('leaf.mjs', 'globalThis.order.push("leaf"); export const word="字"; export const unused=7;');
    assert.deepEqual(execute(await build()).value.result, ['字', true, true]);
  });
});

test('partial sourced exports retain their owner and a named unused import retains effects', async () => {
  await fixture({
    'leaf.mjs': 'export const word="💧"; export const unused=7;',
    'forward.mjs': 'export {word as text, unused} from "./leaf.mjs";',
    'effect.mjs': 'globalThis.order.push("effect"); export const unused=2;',
    'main.mjs': 'import "./effect.mjs"; import {unused} from "./effect.mjs"; import {text as value} from "./forward.mjs"; export const result=value;',
  }, async ({build, execute}) => {
    const built = await build(new Set(['result']));
    assert.deepEqual(execute(built), {value: {result: '💧'}, order: ['effect']});
  });
  await fixture({
    'effect.mjs': 'globalThis.order.push("effect"); export const unused=2;',
    'main.mjs': 'import {unused} from "./effect.mjs"; export const result=3;',
  }, async ({build, execute}) => {
    assert.deepEqual(execute(await build()), {value: {result: 3}, order: ['effect']});
  });
});

test('cycles and missing dependencies or exports refuse before emitting a registry', async () => {
  for (const [files, reason] of [
    [{'main.mjs': 'import "./other.mjs"; export const value=1;', 'other.mjs': 'import "./main.mjs";'}, /cycle/i],
    [{'main.mjs': 'export {value} from "./other.mjs";', 'other.mjs': 'export {value} from "./main.mjs";'}, /cycle/i],
    [{'main.mjs': 'import "./missing.mjs"; export const value=1;'}, /ENOENT|unresolved/i],
    [{'main.mjs': 'export {value} from "./missing.mjs";'}, /ENOENT|unresolved/i],
    [{'main.mjs': 'import {absent} from "./other.mjs"; export const value=absent;', 'other.mjs': 'export const actual=1;'}, /export/i],
    [{'main.mjs': 'export {absent} from "./other.mjs";', 'other.mjs': 'export const actual=1;'}, /export/i],
  ]) await fixture(files, async ({build}) => { await assert.rejects(build(), reason); });
});

test('unsupported module forms refuse instead of being dropped or resolved as local files', async () => {
  for (const source of [
    'import value from "./other.mjs"; export const result=value;',
    'export default 1;',
    'export * from "./other.mjs";',
    'export * as other from "./other.mjs";',
    'import "package-name"; export const result=1;',
    'import "../outside.mjs"; export const result=1;',
  ]) await fixture({'main.mjs': source, 'other.mjs': 'export const value=1;'}, async ({build}) => {
    await assert.rejects(build(), /unsupported|relative|outside|escape/i);
  });
});

test('a module the caller names to drop goes whole when nothing reads it, and stays when something does', async () => {
  const files = {
    'engine.mjs': 'globalThis.order.push("engine"); export const big = "x".repeat(10);',
    'kernels.mjs': 'import {big} from "./engine.mjs"; globalThis.order.push("kernels"); export function k() { return big; }',
    'unread.mjs': 'import {k} from "./kernels.mjs"; export const result = 1;',
    'read.mjs': 'import {k} from "./kernels.mjs"; export const result = k();',
  };
  const root = await mkdtemp(join(tmpdir(), 'reader-module-drop-'));
  try {
    for (const [path, source] of Object.entries(files)) await writeFile(join(root, path), source);
    const run = async (entry, drop) => {
      const built = await bundleModules({root, entries: {Owner: entry}, used: new Map([['Owner', null]]), ...(drop ? {drop} : {})});
      const context = {order: []};
      vm.runInNewContext(built.text, context);
      return {order: context.order, result: context.Owner.result, kept: Object.keys(built.blocks).sort()};
    };
    const dropKernels = path => path === 'kernels.mjs';
    assert.deepEqual((await run('unread.mjs')).order, ['engine', 'kernels'], 'without the caller naming it, an unread import keeps its effects');
    const dropped = await run('unread.mjs', dropKernels);
    assert.deepEqual(dropped.order, [], 'named and unread: neither it nor what only it reaches runs');
    assert.equal(dropped.kept.includes('engine.mjs'), false);
    const read = await run('read.mjs', dropKernels);
    assert.deepEqual([read.order, read.result], [['engine', 'kernels'], 'xxxxxxxxxx'], 'a read export keeps the named module whole');
  } finally { await rm(root, {recursive: true, force: true}); }
});

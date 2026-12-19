// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fillReadmeSizes, moduleInventory} from './jxl-readme-sizes.mjs';

const read = name => readFileSync(new URL('../images/jxl/v7/' + name, import.meta.url), 'utf8');
const readme = read('README.md');
const {packageExports} = JSON.parse(read('api-surface.json'));
const modules = readme.split('## Modules\n')[1].split('## Efforts')[0]
  .split('\n').filter(line => line.startsWith('| `jpegxl/'));
const sizes = Object.fromEntries(modules.map((line, i) => {
  const key = line.split('`')[1].replace(/^jpegxl/, '.');
  const path = packageExports[key].runtime.replace('./dist/', '');
  return [path, {brotli: 123450 + i}];
}));

test('the module table renders all 15 primary imports in KB and refreshes numeric rows', () => {
  assert.equal(modules.length, 15);
  const updated = fillReadmeSizes(readme, sizes);
  let expected = readme.replace(/^JPEG XL in [^\n]*$/m, line => fillReadmeSizes(line, sizes));
  for (const line of modules) {
    const key = line.split('`')[1].replace(/^jpegxl/, '.');
    const path = packageExports[key].runtime.replace('./dist/', '');
    const measured = Math.round(sizes[path].brotli / 1000).toLocaleString('en-US');
    const next = line.replace(/[\d,]+ KB \|$/, measured + ' KB |');
    expected = expected.replace(line, next);
  }
  assert.equal(updated, expected);
  assert.doesNotMatch(updated, /__BROTLI_BYTES__/);
  assert.equal(fillReadmeSizes(updated, sizes), updated);
  const refreshed = fillReadmeSizes(updated, {...sizes, 'capture.mjs': {brotli: 100201}});
  assert.match(refreshed, /^\| `jpegxl\/capture` \|[^|\n]*\| 100 KB \|$/m);
  assert.throws(() => fillReadmeSizes(readme, {}), /Missing Brotli measurement for /);
  assert.match(fillReadmeSizes('JPEG XL in X. Brotli: ~500 KB full Rapier image encoder.', {'rapier.mjs': {brotli: 541645}}), /~542 KB full Rapier image encoder/);
});

test('only size fields change in existing KB summaries and older numeric table rows', () => {
  const input = "JPEG XL in WebAssembly. Brotli: ~60 KB exact capture, ~485 KB full encoder.\n" +
    "Brotli 11 size of each module's file: `rapier` about 485 KB, `capture` 60.\n" +
    '| `jpegxl/rapier` | Still pictures | about 485 KB |\nOutside `rapier` 485 KB\n';
  const expected = input.replace('~60 KB', '~101 KB').replace('~485 KB', '~357 KB')
    .replace('about 485 KB, `capture` 60', 'about 357 KB, `capture` 101').replace('| about 485 KB |', '| about 357 KB |');
  const files = {'capture.mjs': {brotli: 100501}, 'rapier.mjs': {brotli: 356501}};
  assert.equal(fillReadmeSizes(input, files), expected);
  const templates = 'JPEG XL in WebAssembly. Brotli: ~__CAPTURE_BROTLI_KB__ exact capture.';
  assert.equal(fillReadmeSizes(templates, files), templates);
});

test('the table uses the manifest file even when the specifier and filename differ', () => {
  const input = '| `jpegxl/rapier` | Still pictures | __BROTLI_BYTES__ B |';
  assert.equal(fillReadmeSizes(input, {'actual.mjs': {brotli: 21}}, {'./rapier': {import: './dist/actual.mjs'}}),
    '| `jpegxl/rapier` | Still pictures | 21 B |');
});

test('the inventory measures default and distinct conditional targets, assets, integrations and the CLI', async () => {
  const template = read('bench/module-files.tsv');
  const exports = {
    './metadata': {types: './types/metadata.d.mts', node: './dist/metadata.node.mjs', import: './dist/metadata.mjs'},
    './rapier': {browser: './dist/rapier.browser.mjs', node: './dist/rapier.mjs', import: './dist/rapier.mjs'},
    './wasm/kernels.wasm': './dist/kernels.wasm',
    './vite': {import: './examples/vite/index.mjs'}, './vite/client': {types: './types/client.d.ts'},
    './package.json': './package.json',
  };
  const measured = [];
  const output = await moduleInventory(template, exports, 'dist/cli.mjs', path => {
    measured.push(path);
    return measured.length;
  });
  assert.deepEqual(measured, ['dist/metadata.mjs', 'dist/metadata.node.mjs', 'dist/rapier.mjs', 'dist/rapier.browser.mjs',
    'dist/kernels.wasm', 'examples/vite/index.mjs', 'dist/cli.mjs']);
  const rows = output.trimEnd().split('\n').slice(1).map(line => line.split('\t'));
  assert.deepEqual(rows.map(row => row[0]), ['jpegxl/metadata', 'jpegxl/metadata (node)', 'jpegxl/rapier',
    'jpegxl/rapier (browser)', 'jpegxl/wasm/kernels.wasm', 'jpegxl/vite', 'npx jpegxl']);
  assert.deepEqual(rows.map(row => row[2]), measured);
  assert.deepEqual(rows.map(row => Number(row[3])), [1, 2, 3, 4, 5, 6, 7]);
  await assert.rejects(moduleInventory(template, {'./new': './dist/new.mjs'}, 'dist/cli.mjs', () => 1),
    /Missing public module description for jpegxl\/new/);
});

test('the change note names the moved runtime files', () => {
  const release = read('CHANGELOG.md').split('\n## ')[1];
  const breaking = release.split('\n').filter(line => line.startsWith('- Breaking:')).join('\n');
  assert.ok(breaking.includes('`dist/rapier.*`') && breaking.includes('`dist/index.*`'));
  assert.equal(packageExports['./rapier'].runtime, './dist/rapier.mjs');
  assert.ok(!JSON.stringify(packageExports).includes('./dist/index.'));
  for (const key of ['./rapier', './max']) for (const value of packageExports[key].values) assert.ok(readme.includes('`' + value + '`'));
  for (const key of ['.', './10', './precompiled', './precompiled/10']) assert.equal(packageExports[key], undefined);
  assert.deepEqual(packageExports['./metadata'].conditions, ['node']);
});

test('the README module table and first line carry the finished release sizes in finished-sizes.json', () => {
  const finished = JSON.parse(read('finished-sizes.json'));
  const files = Object.fromEntries(Object.entries(finished.brotli).map(([file, brotli]) => [file, {brotli}]));
  for (const line of modules) {
    const key = line.split('`')[1].replace(/^jpegxl/, '.');
    const path = packageExports[key].runtime.replace('./dist/', '');
    assert.ok(Number.isSafeInteger(finished.brotli[path]), `finished-sizes.json has no size for ${path}`);
  }
  assert.equal(fillReadmeSizes(readme, files), readme, 'the README carries sizes other than finished-sizes.json');
});

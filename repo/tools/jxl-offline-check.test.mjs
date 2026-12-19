import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';

function exercise(t, attempt = '') {
  const directory = mkdtempSync(join(tmpdir(), 'jxl-offline-check-test-'));
  t.after(() => rmSync(directory, {recursive: true, force: true}));
  const file = join(directory, 'capture.mjs'), hashes = join(directory, 'hashes.json');
  writeFileSync(file, `export async function prepare() {}\nexport async function capture(image, options = {}) { ${attempt} return {bytes: Uint8Array.of(options.effort ?? 3)}; }\n`);
  writeFileSync(join(directory, 'late.mjs'), 'export default 1;\n');
  const child = spawnSync(process.execPath, [fileURLToPath(new URL('./jxl-offline-check.mjs', import.meta.url)), file, 'capture-complete'],
    {encoding: 'utf8', env: {...process.env, JXL_OFFLINE_HASHES: hashes}, timeout: 10000});
  return {...child, hashes: JSON.parse(readFileSync(hashes, 'utf8'))};
}

test('complete capture offline exercise reaches every effort and fidelity after import', t => {
  const result = exercise(t);
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  assert.match(result.stdout, /30 calls after import, nothing loaded or attempted/);
  for (let effort = 1; effort <= 9; effort++) {
    assert.ok(result.hashes[`capture exact e${effort}`]);
    assert.ok(result.hashes[`capture mixed e${effort} {"quality":82}`]);
    assert.ok(result.hashes[`capture mixed e${effort} {"quality":80}`]);
  }
  assert.ok(result.hashes['capture bounded']);
  assert.ok(result.hashes['capture P3']);
});

test('caught late imports and fetches still fail the offline exercise', async t => {
  for (const [name, attempt] of [
    ['import', 'try { await import("./late.mjs"); } catch {}'],
    ['fetch', 'try { await fetch("https://example.invalid/late.wasm"); } catch {}'],
  ]) await t.test(name, child => {
    const result = exercise(child, attempt);
    assert.equal(result.status, 1, result.error?.message);
    assert.match(result.stderr, /loads attempted after import/);
    assert.match(result.stdout, /FAILED/);
  });
});

test('rapier offline exercise covers exact 2-9 and lossy 6-9 without calling max-only efforts or ssimulacra2', t => {
  const directory = mkdtempSync(join(tmpdir(), 'jxl-offline-rapier-'));
  t.after(() => rmSync(directory, {recursive: true, force: true}));
  const file = join(directory, 'rapier.mjs'), hashes = join(directory, 'hashes.json');
  writeFileSync(file, [
    'export async function encode(image, options = {}) {',
    '  const e = options.effort ?? 7, lossy = options.fidelity !== "exact" && options.fidelity?.quality !== 100;',
    '  if (e === 1 || e === 10 || (lossy && e < 6) || options.fidelity?.ssimulacra2 !== undefined)',
    '    throw Object.assign(new Error("rapier refuses " + JSON.stringify(options)), {code: "JXL_UNSUPPORTED"});',
    '  return {bytes: Uint8Array.of(e)};',
    '}',
  ].join('\n') + '\n');
  const child = spawnSync(process.execPath, [fileURLToPath(new URL('./jxl-offline-check.mjs', import.meta.url)), file, 'rapier'],
    {encoding: 'utf8', env: {...process.env, JXL_OFFLINE_HASHES: hashes}, timeout: 10000});
  assert.equal(child.status, 0, child.stderr || child.error?.message);
  const recorded = JSON.parse(readFileSync(hashes, 'utf8'));
  assert.ok(recorded['encode photo e2 "exact"']);
  assert.ok(recorded['encode photo e6 {"quality":90}']);
  assert.equal(recorded['encode photo e3 {"quality":90}'], undefined);
});

test('--all checks every shipped module of a package and stops at the first that fails', t => {
  const directory = mkdtempSync(join(tmpdir(), 'jxl-offline-check-all-'));
  t.after(() => rmSync(directory, {recursive: true, force: true}));
  const result = spawnSync(process.execPath, [fileURLToPath(new URL('./jxl-offline-check.mjs', import.meta.url)), '--all', directory],
    {encoding: 'utf8', timeout: 10000});
  assert.equal(result.status, 1, 'a package with no dist/rapier.mjs fails');
  assert.match(result.stderr, /rapier\.mjs/);
});

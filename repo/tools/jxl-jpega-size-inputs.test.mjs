// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {brotliCompressSync, constants} from 'node:zlib';
import {readJpegaModuleSizes, REQUIRED_JPEGA_MODULES, compareJpegaSuppliedReference} from './jxl-jpega-size-inputs.mjs';

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'as278-jpega-size-'));
  await mkdir(join(dir, 'dist'));
  const manifest = {esbuild: '0.25.10', terser: '5.51.2', files: {}};
  for (const name of REQUIRED_JPEGA_MODULES) {
    const bytes = Buffer.from('/*! fixture */ export const module = ' + JSON.stringify(name) + ';\n');
    await writeFile(join(dir, 'dist', name), bytes);
    manifest.files[name] = {min: bytes.length, brotli: brotliCompressSync(bytes, {params: {
      [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT,
    }}).length};
  }
  await writeFile(join(dir, 'sizes.json'), JSON.stringify(manifest));
  return {dir, manifest};
}
async function usingFixture(body) {
  const {dir, manifest} = await fixture();
  try { await body(dir, manifest); } finally { await rm(dir, {recursive: true, force: true}); }
}

test('complete canonical package: every declared module has recomputed raw/Brotli 11 and hash', async () =>
  usingFixture(async dir => {
    const rows = await readJpegaModuleSizes(dir);
    assert.deepEqual(Object.keys(rows).sort(), [...REQUIRED_JPEGA_MODULES].sort());
    for (const row of Object.values(rows)) {
      assert.equal(row.sha256.length, 64);
      assert.ok(row.raw > 0 && row.brotli11 > 0);
    }
  }));

test('a partial manifest with a full directory is NOT PROVEN', async () =>
  usingFixture(async (dir, manifest) => {
    delete manifest.files['animation.mjs'];
    await writeFile(join(dir, 'sizes.json'), JSON.stringify(manifest));
    await assert.rejects(readJpegaModuleSizes(dir), /canonical module inventory mismatch/);
  }));

test('a partially built directory with a full manifest is NOT PROVEN', async () =>
  usingFixture(async (dir, manifest) => {
    await rm(join(dir, 'dist', 'animation.mjs'));
    await assert.rejects(readJpegaModuleSizes(dir), /canonical module inventory mismatch/);
  }));

test('a missing canonical sizes.json is NOT PROVEN', async () =>
  usingFixture(async dir => {
    await rm(join(dir, 'sizes.json'));
    await assert.rejects(readJpegaModuleSizes(dir), /ENOENT/);
  }));

test('a stale manifest cannot attribute module Brotli bytes', async () =>
  usingFixture(async (dir, manifest) => {
    manifest.files['jpeg.mjs'].brotli += 1;
    await writeFile(join(dir, 'sizes.json'), JSON.stringify(manifest));
    await assert.rejects(readJpegaModuleSizes(dir), /disagrees with built jpeg\.mjs/);
  }));

test('an unpinned build toolchain cannot qualify byte results', async () =>
  usingFixture(async (dir, manifest) => {
    manifest.esbuild = '0.25.9';
    await writeFile(join(dir, 'sizes.json'), JSON.stringify(manifest));
    await assert.rejects(readJpegaModuleSizes(dir), /canonical toolchain mismatch/);
  }));

test('an extra undeclared module cannot be silently ignored', async () =>
  usingFixture(async dir => {
    await writeFile(join(dir, 'dist', 'extra.mjs'), 'export default 1;\n');
    await assert.rejects(readJpegaModuleSizes(dir), /canonical module inventory mismatch/);
  }));

test('matching bytes from a supplied reference do not attest pre-toggle origin', async () =>
  usingFixture(async dir => {
    const rows=await readJpegaModuleSizes(dir);
    const verdict=compareJpegaSuppliedReference(rows, structuredClone(rows));
    assert.equal(verdict.bytesEqual, true);
    assert.equal(verdict.status, 'NOT_PROVEN');
    assert.equal(verdict.provenance, 'UNVERIFIED');
  }));

test('supplied default reference with changed bytes is rejected, not certified', async () =>
  usingFixture(async dir => {
    const rows=await readJpegaModuleSizes(dir);
    const supplied=structuredClone(rows);
    supplied['index.mjs'].sha256='0'.repeat(64);
    assert.throws(() => compareJpegaSuppliedReference(rows, supplied), /default build differs from supplied reference/);
  }));

test('supplied default reference with incomplete module inventory is rejected', async () =>
  usingFixture(async dir => {
    const rows=await readJpegaModuleSizes(dir);
    const supplied=structuredClone(rows);
    delete supplied['animation.mjs'];
    assert.throws(() => compareJpegaSuppliedReference(rows, supplied), /reference module set differs/);
  }));

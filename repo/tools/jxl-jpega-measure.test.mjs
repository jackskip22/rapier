// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {jpegaMeasurementSource, JPEGA_MEASUREMENT_FILES} from './jxl-jpega-measure.mjs';

for (const name of JPEGA_MEASUREMENT_FILES) {
  test(name + ': default leaves full source bytes unchanged; off folds fast branches', async () => {
    const path = fileURLToPath(new URL('../images/jxl/' + name, import.meta.url));
    const source = await readFile(path, 'utf8');
    assert.equal(jpegaMeasurementSource(path, source, false), source);
    const off = jpegaMeasurementSource(path, source, true);
    assert.notEqual(off, source);
    assert.match(off, /__RAPIER_JXL_JPEGA__/);
    assert.equal(jpegaMeasurementSource(path, off, false), off);
    assert.throws(() => jpegaMeasurementSource(path, source.replace(
      name === 'jfif.mjs' ? 'const allPackedComp = !frame.progressive' :
      name === 'jpeg-reconstruction.mjs' ? 'const canKernelBands = banded &&' : 'const banded = !!frame.bands', 'missing-sentinel'), true), /source drift/);
  });
}

test('no unrelated codec file is rewritten even when off', () => {
  assert.equal(jpegaMeasurementSource('/repo/images/jxl/photo.mjs', 'const x = 1;', true), 'const x = 1;');
});

test('compiler hooks exactly the JPEG source files and folds upload', async () => {
  const build = await readFile(new URL('./jxl7-build.mjs', import.meta.url), 'utf8');
  const loader = build.split('\n').find(line => line.includes('jfif|jpeg-reconstruction|jpeg-kernels'));
  assert.equal(loader?.trim(), "build.onLoad({filter: /[\\\\/](jfif|jpeg-reconstruction|jpeg-kernels)\\.mjs$/}, async ({path}) => {");
  assert.ok(build.includes("/^upload(\\.|$)/.test(entry)"));
  assert.ok(build.includes("...(JPEGA_MEASUREMENT_OFF ? {__RAPIER_JXL_JPEGA__: 'false'} : {})"));
  assert.ok(build.includes('JPEGA_MEASUREMENT_OFF ? [jpegaMeasurementPlugin(name, true)] : []'));
});

test('default compiler has no added measurement plugin or define; off keeps the normal kernel fold', async () => {
  const build = await readFile(new URL('./jxl7-build.mjs', import.meta.url), 'utf8');
  assert.ok(build.includes("JPEGA_MEASUREMENT_OFF ? [jpegaMeasurementPlugin(name, true)] : []"));
  assert.ok(build.includes("...(JPEGA_MEASUREMENT_OFF ? {__RAPIER_JXL_JPEGA__: 'false'} : {})"));
  assert.ok(build.includes("...plugins, ...jpegaOff, probesOut"));
  assert.ok(build.includes("...plugins, ...jpegaUnfolded, probes(false, name)"));
  assert.ok(build.includes("folds && (/^upload(") && build.includes("jpeg-kernels"));
  assert.ok(build.includes("if (JPEGA_MEASUREMENT_OFF && (!process.env.JXL7_OUT"));
});

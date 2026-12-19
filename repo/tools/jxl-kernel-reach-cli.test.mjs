// SPDX-License-Identifier: MIT
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

const run = promisify(execFile), cli = fileURLToPath(new URL('./jxl-kernel-reach.mjs', import.meta.url));
const hash = text => createHash('sha256').update(text).digest('hex');
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'kernel-reach-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  await mkdir(join(dir, 'dist'));
  const files = {};
  for (const name of ['capture', 'capture.browser']) {
    const file = 'dist/' + name + '.mjs', contents = 'export const module = ' + JSON.stringify(name) + ';';
    files[file] = hash(contents); await writeFile(join(dir, file), contents);
  }
  const distribution = {sha256: hash(JSON.stringify(files)), files};
  await writeFile(join(dir, 'sizes.json'), JSON.stringify({distribution, files: {}}));
  await writeFile(join(dir, 'metafile.json'), JSON.stringify({distributionSha256: distribution.sha256,
    kernelExports: {capture: ['scan'], 'capture.browser': ['captureWeighted']},
    rebuildKernelExports: {capture: []}, decodeKernelExports: {capture: []}, kernelMethodsCut: {capture: {createKernelEngine: ['unused']}}}));
  return dir;
}

test('the audit binds retained exports to the package and unions every recorded profile entry', async t => {
  const dir = await fixture(t), {stdout} = await run(process.execPath, [cli, '--package', dir, '--json', 'capture']);
  const report = JSON.parse(stdout);
  assert.equal(report.basis, 'canonical static call reach');
  assert.equal(report.metafileSha256, hash(await readFile(join(dir, 'metafile.json'))));
  assert.deepEqual(report.modules.map(row => row.module), ['capture']);
  assert.deepEqual(report.modules[0].pixelExports, ['scan']);
  assert.deepEqual(report.modules[0].rebuildExports, []);
  assert.deepEqual(report.modules[0].decodeExports, []);
  assert.deepEqual(report.modules[0].methodsCut, {createKernelEngine: ['unused']});
  assert.ok(!report.profileUnused.capture.includes('scan'));
  assert.ok(!report.profileUnused.capture.includes('captureWeighted'));
});

test('the audit refuses stale modules, unbound records and an absent package argument', async t => {
  const dir = await fixture(t);
  await writeFile(join(dir, 'dist/capture.browser.mjs'), 'export const stale = true;');
  await assert.rejects(run(process.execPath, [cli, '--package', dir, 'capture']), error => error.code === 1 && /differs from the build record/.test(error.stderr));
  const meta = JSON.parse(await readFile(join(dir, 'metafile.json')));
  delete meta.distributionSha256;
  await writeFile(join(dir, 'metafile.json'), JSON.stringify(meta));
  await assert.rejects(run(process.execPath, [cli, '--package', dir]), error => error.code === 1 && /not bound to this distribution/.test(error.stderr));
  const env = {...process.env}; delete env.JXL_PACKAGE;
  await assert.rejects(run(process.execPath, [cli], {env}), error => error.code === 1 && /Usage:/.test(error.stderr));
});

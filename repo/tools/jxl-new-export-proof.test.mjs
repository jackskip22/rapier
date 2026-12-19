import assert from 'node:assert/strict';
import {mkdtemp, mkdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {checkedNewExportReceipt, runNewExportProbes} from './jxl-new-export-proof.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const runtime = './dist/verify.mjs', bytes = 'export const verify = () => true;\n';
const good = {entry: './verify', runtime, runtimeSha256: hash(bytes), calls: 5,
  passed: true, fetchAttempts: 0, loaderAttempts: 0};

test('required new export probe is bound to the actual staged entry and observed no post-import loads', () => {
  const proof = checkedNewExportReceipt('./verify', runtime, hash(bytes), hash('probe'), good);
  assert.equal(proof.runtimeSha256, hash(bytes));
  assert.equal(proof.calls, 5);
  assert.match(proof.scope, /default import only/);
});

test('missing, synthetic and incomplete installed receipts refuse', async t => {
  const bad = [
    ['wrong file', {...good, runtimeSha256: hash('other')}],
    ['no real call', {...good, calls: 0}],
    ['caught fetch attempt', {...good, fetchAttempts: 1}],
    ['caught dynamic load', {...good, loaderAttempts: 1}],
    ['failed probe', {...good, passed: false}],
    ['no result', null],
  ];
  for (const [label, receipt] of bad) await t.test(label, () =>
    assert.throws(() => checkedNewExportReceipt('./verify', runtime, hash(bytes), hash('probe'), receipt), /probe did not prove/));
});

test('no unadvertised module adds a probe prerequisite', async t => {
  const out = await mkdtemp(join(tmpdir(), 'jxl-export-gate-'));
  t.after(async () => rm(out, {recursive: true, force: true}));
  assert.deepEqual(await runNewExportProbes({out, imageRoot: out, exportsMap: {'.': {import: './dist/index.mjs'}}}), []);
});

test('an advertised module without an owner probe refuses staging', async t => {
  const out = await mkdtemp(join(tmpdir(), 'jxl-export-gate-'));
  t.after(async () => rm(out, {recursive: true, force: true}));
  await mkdir(join(out, 'dist'));
  await writeFile(join(out, 'dist/verify.mjs'), bytes);
  await assert.rejects(() => runNewExportProbes({out, imageRoot: out, exportsMap: {'./verify': {import: runtime}}, stagedFiles: [{path: 'dist/verify.mjs', sha256: hash(bytes)}]}), /missing owner-maintained installed-package probe/);
});

test('a malformed public import mapping cannot bypass the owner probe', async t => {
  const out = await mkdtemp(join(tmpdir(), 'jxl-export-gate-'));
  t.after(async () => rm(out, {recursive: true, force: true}));
  await assert.rejects(() => runNewExportProbes({out, imageRoot: out, exportsMap: {'./resumable': {import: '../../other.mjs'}}, stagedFiles: [{path: 'dummy', sha256: hash('dummy')}]}), /missing explicit shipped default import runtime/);
});

test('owner probe executes against staged bytes and records executable and runtime hashes', async t => {
  const out = await mkdtemp(join(tmpdir(), 'jxl-export-gate-'));
  t.after(async () => rm(out, {recursive: true, force: true}));
  const imageRoot = await mkdtemp(join(tmpdir(), 'jxl-probe-owner-'));
  t.after(async () => rm(imageRoot, {recursive: true, force: true}));
  await mkdir(join(out, 'dist'));
  await mkdir(join(imageRoot, 'v7/test'), {recursive: true});
  await writeFile(join(out, 'dist/verify.mjs'), bytes);
  await writeFile(join(imageRoot, 'v7/test/verify-installed-probe.mjs'), `
    import {readFileSync} from 'node:fs';
    import {createHash} from 'node:crypto';
    import {join} from 'node:path';
    const staged = process.argv[2];
    const sha = createHash('sha256').update(readFileSync(join(staged, 'dist/verify.mjs'))).digest('hex');
    process.stdout.write(JSON.stringify({entry: process.argv[3], runtime: './dist/verify.mjs',
      runtimeSha256: sha, calls: 5, passed: true, fetchAttempts: 0, loaderAttempts: 0}));
  `);
  const receipts = await runNewExportProbes({out, imageRoot, exportsMap: {'./verify': {import: runtime}}, stagedFiles: [{path: 'dist/verify.mjs', sha256: hash(bytes)}]});
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0].runtimeSha256, hash(bytes));
  assert.match(receipts[0].probeSha256, /^[0-9a-f]{64}$/);
});

test('a probe that modifies the staged runtime fails even with a matching reported SHA', async t => {
  const out = await mkdtemp(join(tmpdir(), 'jxl-export-gate-'));
  t.after(async () => rm(out, {recursive: true, force: true}));
  const imageRoot = await mkdtemp(join(tmpdir(), 'jxl-probe-owner-'));
  t.after(async () => rm(imageRoot, {recursive: true, force: true}));
  await mkdir(join(out, 'dist'));
  await mkdir(join(imageRoot, 'v7/test'), {recursive: true});
  await writeFile(join(out, 'dist/verify.mjs'), bytes);
  await writeFile(join(imageRoot, 'v7/test/verify-installed-probe.mjs'), `
    import {readFileSync, writeFileSync} from 'node:fs';
    import {createHash} from 'node:crypto';
    import {join} from 'node:path';
    const file = join(process.argv[2], 'dist/verify.mjs');
    const sha = createHash('sha256').update(readFileSync(file)).digest('hex');
    writeFileSync(file, 'tampered');
    process.stdout.write(JSON.stringify({entry: process.argv[3], runtime: './dist/verify.mjs',
      runtimeSha256: sha, calls: 5, passed: true, fetchAttempts: 0, loaderAttempts: 0}));
  `);
  await assert.rejects(() => runNewExportProbes({out, imageRoot, exportsMap: {'./verify': {import: runtime}}, stagedFiles: [{path: 'dist/verify.mjs', sha256: hash(bytes)}]}), /probe changed the tested module/);
});

test('a probe changing any other staged member also fails', async t => {
  const out = await mkdtemp(join(tmpdir(), 'jxl-export-gate-'));
  t.after(async () => rm(out, {recursive: true, force: true}));
  await mkdir(join(out, 'dist'));
  await writeFile(join(out, 'dist/index.mjs'), 'original');
  await assert.rejects(() => runNewExportProbes({out, imageRoot: out,
    exportsMap: {}, stagedFiles: [{path: 'dist/index.mjs', sha256: hash('different')}]}), /probe changed staged file/);
});

test('an advertised entry cannot silently skip whole staged-file inventory binding', async t => {
  const out = await mkdtemp(join(tmpdir(), 'jxl-export-gate-'));
  t.after(async () => rm(out, {recursive: true, force: true}));
  await assert.rejects(() => runNewExportProbes({out, imageRoot: out,
    exportsMap: {'./verify': {import: runtime}}}), /complete staged file inventory/);
});

test('a successful owner probe cannot add an unlisted staged file', async t => {
  const out = await mkdtemp(join(tmpdir(), 'jxl-export-gate-'));
  t.after(async () => rm(out, {recursive: true, force: true}));
  const imageRoot = await mkdtemp(join(tmpdir(), 'jxl-probe-owner-'));
  t.after(async () => rm(imageRoot, {recursive: true, force: true}));
  await mkdir(join(out, 'dist'));
  await mkdir(join(imageRoot, 'v7/test'), {recursive: true});
  await writeFile(join(out, 'dist/verify.mjs'), bytes);
  await writeFile(join(imageRoot, 'v7/test/verify-installed-probe.mjs'), `
    import {readFileSync, writeFileSync} from 'node:fs';
    import {createHash} from 'node:crypto';
    import {join} from 'node:path';
    const staged = process.argv[2];
    const sha = createHash('sha256').update(readFileSync(join(staged, 'dist/verify.mjs'))).digest('hex');
    writeFileSync(join(staged, 'dist/unlisted.mjs'), 'unexpected public file');
    process.stdout.write(JSON.stringify({entry: process.argv[3], runtime: './dist/verify.mjs',
      runtimeSha256: sha, calls: 5, passed: true, fetchAttempts: 0, loaderAttempts: 0}));
  `);
  await assert.rejects(() => runNewExportProbes({out, imageRoot,
    exportsMap: {'./verify': {import: runtime}},
    stagedFiles: [{path: 'dist/verify.mjs', sha256: hash(bytes)}]}),
  /probe changed staged file set/);
});

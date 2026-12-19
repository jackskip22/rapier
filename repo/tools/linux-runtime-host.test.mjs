import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp, mkdir, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const defaultRepo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = process.env.RAPIER_TEST_REPO ? resolve(process.env.RAPIER_TEST_REPO) : defaultRepo;

test('stage-linux excludes build, tests and examples from nativeSources and builds C11 from linux/app', async () => {
  const stageLinuxSource = await readFile(join(repoRoot, 'tools/stage-linux.mjs'), 'utf8');
  assert.match(stageLinuxSource, /exclude:\s*\[[^\]]*'build'[^\]]*'tests'[^\]]*'examples'[^\]]*\]/);
  assert.match(stageLinuxSource, /-std=c11/);
  assert.match(stageLinuxSource, /-fstack-protector-strong/);
  assert.match(stageLinuxSource, /-D_FORTIFY_SOURCE=3/);
  assert.match(stageLinuxSource, /cwd:\s*appDir/);
});

test('stage-plugin-pack reuses verified files from dist/plugin-cache offline before network fetch', async () => {
  const mod = await import(pathToFileURL(join(repoRoot, 'tools/stage-plugin-pack.mjs')).href);
  const body = Buffer.from('rapier-linux-cached-plugin-fixture');
  const sri = createHash('sha384').update(body).digest('base64');
  const id = 'rapier-test-offline-cache-' + process.pid;
  const cacheDir = join(repoRoot, 'dist/plugin-cache');
  const cacheFile = join(cacheDir, id);
  const outDir = await mkdtemp(join(tmpdir(), 'rapier-plugin-cache-test-'));
  const outFile = join(outDir, id);
  const origFetch = globalThis.fetch;
  await mkdir(cacheDir, {recursive: true});
  await writeFile(cacheFile, body);
  globalThis.fetch = async () => { throw new Error('unexpected network fetch for cached plugin'); };
  try {
    const res = await mod.readPluginFile({id, url: 'https://plugins.rapier.website/' + id, sri, bytes: body.length}, outFile);
    assert.equal(res.fetched, false);
    assert.deepEqual(res.bytes, body);
    assert.deepEqual(await readFile(outFile), body);
  } finally {
    globalThis.fetch = origFetch;
    await rm(cacheFile, {force: true});
    await rm(outDir, {recursive: true, force: true});
  }
});

test('linux host allows exclusiveNewDestination Save As with readable mode and seeds active originalFolder', async () => {
  const hostC = await readFile(join(repoRoot, 'linux/app/src/host.c'), 'utf8');
  const folderC = await readFile(join(repoRoot, 'linux/app/src/folder.c'), 'utf8');
  assert.doesNotMatch(hostC, /exclusive copy cannot replace a document binding/);
  assert.match(folderC, /const char \*broker_root_path\(const Broker \*b\)/);
  assert.match(hostC, /broker_root_path\(/);
  assert.match(hostC, /json_get_bool\(args,\s*"originalFolder",\s*false\)/);
  assert.match(hostC, /if \(unchosen \|\| session->exclusive\)/);
  assert.match(hostC, /strcmp\(session->purpose,\s*"saveAs"\)\s*==\s*0\)\s*\?\s*"external_file_changed"\s*:\s*"destination_exists"/);
});

test('run-runtime.mjs no-file-chooser Save As and Open toast checks match editor/engine.js wording', async () => {
  const engineJs = await readFile(join(repoRoot, 'editor/engine.js'), 'utf8');
  const runRuntime = await readFile(join(repoRoot, 'linux/app/tests/run-runtime.mjs'), 'utf8');
  assert(engineJs.includes(' — this desktop has no file chooser'));
  assert(engineJs.includes("'No file chooser. Open the file from your file manager.'"));

  const saveToast = 'Saved document (3).md in ~/Documents — this desktop has no file chooser';
  const openToast = 'No file chooser. Open the file from your file manager.';
  const lines = runRuntime.split('\n');
  const saveLine = lines.find(l => l.includes('document \\(3\\)\\.md') && l.includes('#toast-root')) || '';
  const openLine = lines.find(l => l.toLowerCase().includes('open the file from your file manager') && l.includes('#toast-root')) || '';
  const parseRe = line => {
    const m = line.match(/\/((?:\\.|[^/\\])+)\/([gimsuy]*)\.test/);
    assert(m, 'missing toast regex in line: ' + line);
    return new RegExp(m[1], m[2]);
  };
  assert(parseRe(saveLine).test(saveToast), `save toast regex failed on: ${saveToast}`);
  assert(parseRe(openLine).test(openToast), `open toast regex failed on: ${openToast}`);
});

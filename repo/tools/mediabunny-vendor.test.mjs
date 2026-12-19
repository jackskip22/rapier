// SPDX-License-Identifier: AGPL-3.0-only
// build reads its own pinned copy inside repo/, beside the rapier-jxl vendor files, with its MPL-2.0 text. The public
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync, readFileSync} from 'node:fs';
import {mkdtemp, mkdir, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {gunzipSync} from 'node:zlib';
import {fileURLToPath} from 'node:url';
import {publicationFiles} from './publication-files.mjs';
import {changedObservations} from './build-reuse.mjs';

const repo = fileURLToPath(new URL('..', import.meta.url));
const VENDOR = 'images/vendor/mediabunny/mediabunny-1.66.5.min.cjs.gz', LICENSE = 'images/vendor/mediabunny/MPL-2.0.txt';
const PIN = 'yqWq5iwtjYvnjYuRryhUt8nvvRp1tged7aWhdXFmvbJAHlwnLlSpfpm4uDAYNCZa';

test('Rapier carries its own pinned Mediabunny with its license, and the build reads only that copy', () => {
  assert.ok(existsSync(join(repo, VENDOR)), VENDOR + ' is missing');
  assert.equal(createHash('sha384').update(gunzipSync(readFileSync(join(repo, VENDOR)))).digest('base64'), PIN);
  assert.match(readFileSync(join(repo, LICENSE), 'utf8'), /Mozilla Public License,? [Vv]ersion 2\.0/);
  const build = readFileSync(join(repo, 'tools/build.mjs'), 'utf8');
  assert.ok(build.includes("'" + VENDOR + "'"), 'the build does not read ' + VENDOR);
  assert.doesNotMatch(build, /'\.\.\/apps\//, 'the build still reads a file under ../apps/');
});

test('the public source carries the bundle and its license unchanged', async () => {
  const files = await publicationFiles('public', repo, {artifacts: false});
  for (const path of [VENDOR, LICENSE]) assert.ok(files.some(row => row.path === 'src/' + path), path + ' is not in the public source');
});

test('a build input outside repo/ other than the docs beside it reads as changed again', async () => {
  const top = await mkdtemp(join(tmpdir(), 'rapier-mediabunny-outside-')), root = join(top, 'repo');
  try {
    const bytes = Buffer.from('bundle');
    await mkdir(join(top, 'apps/video-shrinker/vendor'), {recursive: true});
    await mkdir(root);
    await writeFile(join(top, 'apps/video-shrinker/vendor/mediabunny-1.66.5.min.cjs.gz'), bytes);
    const path = '../apps/video-shrinker/vendor/mediabunny-1.66.5.min.cjs.gz';
    const row = {kind: 'file', path, encoding: null, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex')};
    assert.deepEqual(await changedObservations(root, [row]), [path]);
  } finally { await rm(top, {recursive: true, force: true}); }
});

test('Android Gradle staging and stage-android-page tests read Mediabunny inside repo/images/vendor/mediabunny', () => {
  const appGradle = readFileSync(join(repo, 'android/app/build.gradle.kts'), 'utf8');
  const jxlGradle = readFileSync(join(repo, 'android/jxlcomplete/build.gradle.kts'), 'utf8');
  const stageTest = readFileSync(join(repo, 'tools/stage-android-page.test.mjs'), 'utf8');
  for (const [name, text] of [['android/app/build.gradle.kts', appGradle], ['android/jxlcomplete/build.gradle.kts', jxlGradle], ['tools/stage-android-page.test.mjs', stageTest]]) {
    assert.equal(text.includes('apps/video-shrinker/vendor/'), false, name + ' still points outside repo/ at apps/video-shrinker/vendor/');
  }
  assert.equal(appGradle.includes('rapierRoot.file("images/vendor/mediabunny/mediabunny-1.66.5.min.cjs.gz")'), true);
  assert.equal(jxlGradle.includes('rootProject.layout.projectDirectory.file("../images/vendor/mediabunny/MPL-2.0.txt")'), true);
  assert.equal(stageTest.includes("'../images/vendor/mediabunny/mediabunny-1.66.5.min.cjs.gz'"), true);
});

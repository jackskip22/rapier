// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, writeFileSync, readdirSync, rmSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join, dirname, relative} from 'node:path';
import {PROJECT_PARTS, partitionPackageFiles} from './jxl-package-files.mjs';

test('npm and the stage agree without dropping a declared member or hiding other unpacked files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'jxl-package-files-'));
  try {
    const put = (path, text = '') => { mkdirSync(dirname(join(dir, path)), {recursive: true}); writeFileSync(join(dir, path), text); };
    const parts = Object.entries(PROJECT_PARTS).flatMap(([name, paths]) => paths.map(path => 'examples/' + name + '/' + path));
    const declared = ['dist', ...parts, 'README.md'];
    const projectFiles = ['examples/android/app/src/main/AndroidManifest.xml', 'examples/android/build.gradle.kts',
      'examples/android/gradle/wrapper/gradle-wrapper.properties', 'examples/android/gradlew',
      'examples/android/app/src/test/java/app/rapier/jxlexample/BridgeProtocolTest.kt',
      'examples/capacitor/capacitor.config.json', 'examples/capacitor/check.mjs', 'examples/capacitor/index.html',
      'examples/capacitor/package.json', 'examples/capacitor/vite.config.mjs'];
    for (const path of [...parts, ...projectFiles, 'dist/index.mjs', 'README.md', 'examples/android/README.md', 'examples/capacitor/README.md'])
      put(path, path.endsWith('.json') ? '{}' : '');
    put('package.json', JSON.stringify({name: 'jpegxl', version: '8.5.0', files: declared}));
    const [{files: packed}] = JSON.parse(execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts', '--silent', dir],
      {encoding: 'utf8', cwd: tmpdir()}));
    const files = [];
    const walk = folder => { for (const entry of readdirSync(folder, {withFileTypes: true})) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) walk(path); else files.push({path: relative(dir, path)});
    } };
    walk(dir);
    const packedPaths = packed.map(file => file.path), paths = list => list.map(file => file.path).sort();
    const result = partitionPackageFiles(files, packedPaths, declared);
    assert.deepEqual(paths(result.repositoryFiles), [...projectFiles].sort());
    assert.deepEqual(paths(result.packageFiles), [...packedPaths].sort());
    for (const part of parts) assert.ok(packedPaths.includes(part), part + ' is shipped');
    assert.ok(paths(result.packageFiles).includes('examples/android/README.md'), 'npm includes nested README files');

    const required = parts[0], missing = packedPaths.filter(path => path !== required);
    const refused = partitionPackageFiles(files, missing, declared);
    assert.ok(paths(refused.packageFiles).includes(required), 'a declared file missing from npm stays in the comparison');
    assert.notDeepEqual(paths(refused.packageFiles), [...missing].sort());
    const unexpected = partitionPackageFiles([...files, {path: 'examples/other/unpacked.mjs'}], packedPaths, declared);
    assert.ok(paths(unexpected.packageFiles).includes('examples/other/unpacked.mjs'), 'other unexpected files stay in the comparison');
    assert.notDeepEqual(paths(unexpected.packageFiles), [...packedPaths].sort());
  } finally { rmSync(dir, {recursive: true, force: true}); }
});

test('photos/ is repository-only and the package never declares it', async () => {
  const {readFileSync, existsSync} = await import('node:fs');
  const files = [{path: 'photos/manifest.json'}, {path: 'photos/kodak/kodim01.png'}, {path: 'dist/index.mjs'}];
  const result = partitionPackageFiles(files, ['dist/index.mjs'], ['dist']);
  assert.deepEqual(result.repositoryFiles.map(file => file.path), ['photos/manifest.json', 'photos/kodak/kodim01.png']);
  const build = readFileSync(new URL('./jxl7-build.mjs', import.meta.url), 'utf8');
  const declared = /\n\s*files: \[([^\]]*)\]/.exec(build)?.[1];
  assert.ok(declared && !/photos/.test(declared), 'jxl7-build.mjs declares no photos in package.json files');
  const photos = new URL('../images/jxl/photos/manifest.json', import.meta.url);
  if (!existsSync(photos)) return;
  const rows = JSON.parse(readFileSync(photos, 'utf8')).files;
  for (const row of rows) assert.ok(row.license && row.author && row.source && /^[0-9a-f]{64}$/.test(row.sha256), row.file + ' is credited');
  const inGit = rows.filter(row => !row.tar).reduce((sum, row) => sum + row.bytes, 0);
  assert.ok(inGit <= 20e6, 'photos/ in Git holds ' + inGit + ' bytes, over 20 MB');
});

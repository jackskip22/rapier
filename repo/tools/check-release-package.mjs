// SPDX-License-Identifier: AGPL-3.0-only
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {basename, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const names = ['rapier-html', 'rapier-markdown-kit', 'rapier-embed', 'rapier-jxl', 'rapier-math', 'rapier-diff'];
const integrity = bytes => 'sha512-' + createHash('sha512').update(bytes).digest('base64');
export async function checkReleasePackage(directory, output, {fetcher = globalThis.fetch} = {}) {
  directory = resolve(directory); output = resolve(output);
  if (output === directory || output.startsWith(directory + '/')) throw new Error('Pack output must be outside the package');
  const pkg = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'));
  if (!names.includes(pkg.name) || pkg.private || !/^\d+\.\d+\.\d+$/.test(pkg.version)) throw new Error('Invalid release package identity');
  await mkdir(output, {recursive: false});
  const [packed] = JSON.parse(execFileSync('npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', output],
    {cwd: directory, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe']}));
  if (packed.name !== pkg.name || packed.version !== pkg.version || basename(packed.filename) !== packed.filename)
    throw new Error('Packed identity differs');
  const bytes = await readFile(join(output, packed.filename));
  if (bytes.length !== packed.size || integrity(bytes) !== packed.integrity) throw new Error('Packed bytes differ from npm receipt');
  const registry = 'https://registry.npmjs.org/';
  const result = {name: pkg.name, version: pkg.version, node: process.version,
    npm: execFileSync('npm', ['--version'], {encoding: 'utf8'}).trim(),
    observedAt: new Date().toISOString(), status: 'PASS', packed, registry: {status: 'NOT PROVEN'}};
  try {
    const response = await fetcher(registry + pkg.name + '/' + pkg.version, {signal: AbortSignal.timeout(30000), redirect: 'error'});
    if (response.status === 404) {
      result.registry = {status: 'ABSENT', action: 'Version available; publication is a separate lead action'};
    } else {
      if (response.status !== 200) throw new Error('Registry lookup HTTP ' + response.status);
      const existing = await response.json();
      if (existing.name !== pkg.name || existing.version !== pkg.version || existing.dist?.integrity !== packed.integrity)
        throw new Error('npm already holds different bytes at this version; choose a new version before publishing changed bytes');
      if (!existing.dist.tarball?.startsWith(registry)) throw new Error('Unexpected npm tarball origin');
      const tarball = await fetcher(existing.dist.tarball, {signal: AbortSignal.timeout(30000), redirect: 'error'});
      if (tarball.status !== 200 || !tarball.body) throw new Error('Registry tarball HTTP ' + tarball.status);
      const sha512 = createHash('sha512');
      let length = 0;
      for await (const chunk of tarball.body) {
        length += chunk.length;
        if (length > bytes.length) throw new Error('Registry tarball exceeds candidate length');
        sha512.update(chunk);
      }
      if (length !== bytes.length || 'sha512-' + sha512.digest('base64') !== packed.integrity)
        throw new Error('Registry tarball differs from its immutable integrity');
      result.registry = {status: 'IDENTICAL', integrity: existing.dist.integrity, tarball: existing.dist.tarball,
        action: 'Keep the existing version; do not republish'};
    }
  } catch (error) {
    result.status = 'FAIL'; result.registry = {status: 'FAIL', error: error.message};
  }
  await writeFile(join(output, 'pack.json'), JSON.stringify(result, null, 2) + '\n');
  return result;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 4) throw new Error('Usage: check-release-package.mjs <staged-package> <new-output-directory>');
  const result = await checkReleasePackage(process.argv[2], process.argv[3]);
  console.log(JSON.stringify({name: result.name, version: result.version, status: result.status,
    integrity: result.packed.integrity, files: result.packed.files.length, registry: result.registry}, null, 2));
  if (result.status !== 'PASS') process.exitCode = 1;
}

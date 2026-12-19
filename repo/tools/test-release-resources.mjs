// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, relative} from 'node:path';
import {fileURLToPath} from 'node:url';
import {prepareReleaseResources, stageReleaseResources, checkReleaseResources} from './release-resources.mjs';
import {GUIDES} from '../door-worker.js';
import {createHash} from 'node:crypto';
import {checkHostedResources, hostedResources} from './check-release-urls.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const temp = await mkdtemp(join(tmpdir(), 'rapier-release-resources-'));
const fixture = join(temp, 'source'), output = join(temp, 'staged');
let checks = 0, networkCalls = 0;
const fetch = globalThis.fetch;
globalThis.fetch = () => { networkCalls++; throw new Error('release resource test forbids network'); };
const pass = name => { checks++; console.log('PASS ' + name); };
try {
  const body = Buffer.from('exact hosted bytes'), url = 'https://cdn.jsdelivr.net/gh/jackskip22/rapier-plugins@v9.9.9/test.js';
  const identity = {url, bytes: body.length, sha256: createHash('sha256').update(body).digest('hex'),
    sri: createHash('sha384').update(body).digest('base64')};
  const urls = {release: '9.9.9', resources: [identity, {...identity, manifestUrl: url}]};
  assert.equal(hostedResources(urls, 'rapier-plugins').length, 1);
  assert.equal((await checkHostedResources(urls, {fetcher: async () => new Response(body)})).status, 'PASS');
  for (const response of [() => new Response('missing', {status: 404}), () => new Response(body.subarray(1)),
    () => new Response(Buffer.alloc(body.length)), () => new Response(Buffer.concat([body, body]))])
    assert.equal((await checkHostedResources(urls, {fetcher: async () => response()})).status, 'FAIL');
  assert.equal((await checkHostedResources(urls, {fetcher: async () => { throw new Error('network down'); }})).status, 'FAIL');
  assert.throws(() => hostedResources({...urls, resources: [identity, {...identity, sha256: '0'.repeat(64)}]}), /Conflicting/);
  assert.throws(() => hostedResources({...urls, resources: [{...identity, url: 'http://localhost/file'}]}), /Unsafe/);
  assert.throws(() => hostedResources(urls, 'rapier'), /No resource/);
  assert.throws(() => hostedResources({resources: []}), /Empty/);
  pass('host verifier checks exact bytes and SRI, deduplicates addresses, and refuses missing, corrupt, excess or conflicting bytes');
  const prepared = await prepareReleaseResources({root});
  for (const target of Object.keys(prepared.entries)) await stageReleaseResources(join(output, target), prepared, target);
  pass('all artifact resources and licenses stage from verified bytes with no network');
  assert.equal(prepared.entries.native.size, prepared.report.resources.filter(file => file.id).length);
  assert.equal(prepared.report.resources.length, prepared.manifest.plugins.reduce((sum, plugin) => sum + plugin.files.length, 0));
  const math = prepared.report.resources.find(file => file.id === 'rapier-math');
  assert.deepEqual(math.destinations.plugins, ['math/' + math.hostFile]);
  assert.equal(math.url, math.manifestUrl);
  assert(!prepared.entries.plugins.has('math/dist/rapier-math.js'), 'the shipped 1.1.1 alias must never be overwritten');
  pass('only the fresh versioned Math URL is staged; the shipped alias is preserved');
  for (const path of math.destinations.plugins) {
    const at = join(output, 'plugins', path), bytes = await readFile(at), changed = Buffer.from(bytes);
    changed[0] ^= 1;
    await writeFile(at, changed);
    await assert.rejects(checkReleaseResources(join(output, 'plugins'), prepared), /staged bytes differ/);
    await writeFile(at, bytes);
  }
  pass('same-length corruption at the immutable Math address refuses');
  const linked = join(temp, 'linked'), outside = join(temp, 'outside');
  await mkdir(linked); await mkdir(outside);
  await symlink(outside, join(linked, 'math'));
  await assert.rejects(stageReleaseResources(linked, prepared), /linked or non-directory component/);
  assert.deepEqual(await readdir(outside), []);
  pass('a linked output directory refuses before redirecting resource writes');
  await cp(root, fixture, {recursive: true, filter: path => {
    const parts = relative(root, path).split('/');
    return !parts.includes('node_modules') && !parts.includes('.git') && parts[0] !== 'dist';
  }});
  await mkdir(join(temp, 'docs'));
  for (const guide of Object.values(GUIDES))
    await cp(join(root, '../docs', guide.file), join(temp, 'docs', guide.file));
  for (const path of ['BUILD.json', 'plugins', 'chatgpt', 'plugin-cache'])
    await cp(join(root, 'dist', path), join(fixture, 'dist', path), {recursive: true});
  const copy = await prepareReleaseResources({root: fixture});
  assert.deepEqual(copy.report.artifacts, prepared.report.artifacts);
  pass('source identity is portable to an exact copy of the build inputs');
  const loader = join(fixture, 'shell/plugin-loader.js'), original = await readFile(loader);
  await writeFile(loader, Buffer.concat([original, Buffer.from('\n// changed after the build\n')]));
  await assert.rejects(prepareReleaseResources({root: fixture}), /build inputs changed.*shell\/plugin-loader.js/);
  await writeFile(loader, original);
  pass('wrong build-input identity refuses before staging');
  const built = prepared.manifest.plugins.find(plugin => plugin.name === 'docx').files[0];
  const builtPath = join(fixture, 'dist/plugins', built.file), builtBytes = await readFile(builtPath);
  const changed = Buffer.from(builtBytes); changed[0] ^= 1;
  await writeFile(builtPath, changed);
  await assert.rejects(prepareReleaseResources({root: fixture}), /reader build output changed/);
  await rm(builtPath);
  await assert.rejects(prepareReleaseResources({root: fixture}), {code: 'ENOENT'});
  await writeFile(builtPath, builtBytes);
  pass('missing or changed reader-built bytes refuse against their build and manifest');
  const vendor = join(fixture, 'shell/vendor', math.hostFile);
  await rm(vendor);
  await writeFile(join(fixture, 'dist/plugin-cache', math.id), prepared.entries.native.get(math.id));
  const prior = join(temp, 'previous'); await mkdir(prior);
  await writeFile(join(prior, 'sentinel'), 'previous complete stage');
  const run = spawnSync(process.execPath, [join(fixture, 'tools/stage-plugins-repo.mjs'), prior, '--current-endpoint=https://mcp.rapier.website/door/mcp', '--current-package-version=1.2.18'], {cwd: fixture, encoding: 'utf8'});
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /build inputs changed.*rapier-math|ENOENT.*rapier-math/);
  assert.equal(await readFile(join(prior, 'sentinel'), 'utf8'), 'previous complete stage');
  pass('missing local resource cannot be hidden by cache and preserves the previous stage');
  assert.equal(networkCalls, 0);
  console.log(JSON.stringify({checks, resources: prepared.report.resources.length, targets: prepared.report.targets, networkCalls}));
} finally {
  globalThis.fetch = fetch;
  await rm(temp, {recursive: true, force: true});
}

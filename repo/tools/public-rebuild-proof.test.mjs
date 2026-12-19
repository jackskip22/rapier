// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {cp, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {treeDigest} from './release-digest.mjs';
import {inlineParts, PART_IDS} from './parts.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const scratch = await mkdtemp(join(tmpdir(), 'public-proof-inputs-'));
const put = async (path, bytes) => { await mkdir(dirname(path), {recursive: true}); await writeFile(path, bytes); };
const sha = value => createHash('sha256').update(value).digest('hex');
try {
  const owner = join(scratch, 'private'), out = join(scratch, 'stage'), proofCache = join(scratch, 'cache');
  for (const rel of ['tools/public-rebuild-proof.mjs', 'tools/parts.mjs', 'tools/release-digest.mjs',
    'tools/build-cache.mjs', 'tools/build-reuse.mjs', 'tools/strip-comments.mjs', 'tools/own-comments.mjs',
    'agent/vendor/acorn.mjs', 'tools/vendor/terser/bundle.min.js']) {
    await mkdir(dirname(join(owner, rel)), {recursive: true}); await cp(join(repo, rel), join(owner, rel));
  }
  await put(join(owner, 'tools/stage-plugin-pack.mjs'), "import assert from 'node:assert/strict'; export async function pluginPackFiles(options) { assert.equal(typeof options?.root, 'string'); assert.match(options.root, /rapier-public-proof-.*\\/src$/); return []; }\n");
  await put(join(owner, 'tools/public-tests.mjs'), "export const PUBLIC_TEST_FILES = ['tools/test-public.mjs'];\n");
  const check = "import assert from 'node:assert/strict'; assert.equal(1, 1);\n";
  await put(join(owner, 'tools/test-public.mjs'), check);
  const page = '<script type="application/rapier-runtime" id="rapier-editor-runtime">core</script>\n';
  const parts = PART_IDS.map(id => ({id, file: id + '.js', bytes: Buffer.byteLength(id), body: id}));
  for (const file of ['docs/guide.md', 'rapier.html', 'rapier-reader.html']) await put(join(out, file), page);
  await put(join(out, 'src/tools/build.mjs'), `import {readFile,writeFile,mkdir} from 'node:fs/promises';
const page=await readFile('../docs/guide.md','utf8');
await writeFile(process.env.RAPIER_PROFILE==='reader'?'rapier-reader.html':'rapier.html',page);
await mkdir('dist',{recursive:true});await mkdir('parts',{recursive:true});
const parts=${JSON.stringify(parts)};for(const p of parts)await writeFile('parts/'+p.file,p.body);
await writeFile('dist/BUILD.json',JSON.stringify({unchecked:[],profiles:{full:{parts}}}));\n`);
  const {proveRebuild} = await import(pathToFileURL(join(owner, 'tools/public-rebuild-proof.mjs')));
  const ticket = {source: await treeDigest(join(out, 'src')),
    settings: {profiles: ['reader', 'full'], editorEmbedSha256: sha(inlineParts(page, parts))},
    expected: {'rapier.html': sha(page), 'rapier-reader.html': sha(page)}};
  const args = {out, ticket, proofCache};
  assert.equal((await proveRebuild(args)).rebuildProof.cached, false);
  assert.equal((await proveRebuild(args)).rebuildProof.cached, true);
  await put(join(out, 'docs/guide.md'), page + 'changed guide\n');
  await assert.rejects(proveRebuild(args), /rebuilt a different rapier.html/);
  await put(join(out, 'docs/guide.md'), page);
  await put(join(owner, 'tools/test-public.mjs'), "import assert from 'node:assert/strict'; assert.equal(1, 2, 'new required check');\n");
  await assert.rejects(proveRebuild(args), /Command failed/);
  await put(join(owner, 'tools/test-public.mjs'), check);
  assert.equal((await proveRebuild(args)).rebuildProof.cached, true);
  const helper = join(owner, 'tools/release-digest.mjs');
  await put(helper, await readFile(helper, 'utf8') + '\n// A changed proof dependency must invalidate its receipt.\n');
  assert.equal((await proveRebuild(args)).rebuildProof.cached, false);
  assert.equal((await proveRebuild(args)).rebuildProof.cached, true);
  console.log('PASS public rebuild inputs: cold/warm, changed guide, failing private check, changed proof dependency');
} finally { await rm(scratch, {recursive: true, force: true}); }

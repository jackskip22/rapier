// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp, mkdir, readdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {codeIdentity} from './build-cache.mjs';

const scratch = await mkdtemp(join(tmpdir(), 'compiler-cache-'));
try {
  const module = join(scratch, 'source.mjs'), vendor = join(scratch, 'vendor', 'source.mjs');
  const source = 'export const value = 42;\n';
  await writeFile(module, source);
  const identity = (path, stripComments = true) => codeIdentity([pathToFileURL(path)], {stripComments});
  const plain = await identity(module), exact = await identity(module, false);
  await writeFile(module, '// A private explanation mentioning require("./not-a-dependency.mjs").\n' + source);
  assert.equal(await identity(module), plain, 'ordinary comments cannot change compiler identity or invent imports');
  assert.notEqual(await identity(module, false), exact, 'proof callers retain exact-byte identity');
  await writeFile(module, '/* @__NOINLINE__ */\n' + source);
  assert.notEqual(await identity(module), plain, 'compiler directives remain inputs');
  await writeFile(module, source.replace('42', '43'));
  assert.notEqual(await identity(module), plain, 'executable changes remain inputs');
  await mkdir(join(scratch, 'vendor'));
  await writeFile(vendor, source); const vendorIdentity = await identity(vendor);
  await writeFile(vendor, '// Third-party bytes stay exact.\n' + source);
  assert.notEqual(await identity(vendor), vendorIdentity);

  const dependency = join(scratch, 'dependency.mjs'), leaf = join(scratch, 'leaf.mjs');
  for (const statement of [
    "import './dependency.mjs';", 'import"./dependency.mjs";', "import\n'./dependency.mjs';",
    "import {value} from './dependency.mjs';", "export {value} from './dependency.mjs';",
    "export * from './dependency.mjs';", "import('./dependency.mjs', {with: {type: 'json'}});",
    "require('./dependency.mjs');", "createRequire(import.meta.url)('./dependency.mjs');",
  ]) {
    await writeFile(module, statement + '\n');
    for (const stripComments of [false, true]) {
      await writeFile(dependency, source);
      const before = await identity(module, stripComments);
      await writeFile(dependency, source.replace('42', '43'));
      assert.notEqual(await identity(module, stripComments), before, `dependency change: ${statement}; stripComments=${stripComments}`);
    }
  }
  await writeFile(module, "import './dependency.mjs';\n");
  await writeFile(dependency, "import './leaf.mjs';\n");
  await writeFile(leaf, source);
  const transitive = await identity(module), transitiveExact = await identity(module, false);
  await writeFile(leaf, '// Ordinary dependency explanation.\n' + source);
  assert.equal(await identity(module), transitive, 'transitive dependency comments use the public transform');
  assert.notEqual(await identity(module, false), transitiveExact, 'raw identity binds transitive dependency comments');
  await writeFile(leaf, source.replace('42', '43'));
  assert.notEqual(await identity(module), transitive, 'transitive side-effect import changes invalidate normalized identity');
  assert.notEqual(await identity(module, false), transitiveExact, 'transitive side-effect import changes invalidate raw identity');
  await writeFile(leaf, source);
  assert.equal(await identity(module), transitive, 'restored dependency bytes restore normalized identity');
  assert.equal(await identity(module, false), transitiveExact, 'restored dependency bytes restore raw identity');

  await writeFile(dependency, "import './vendor/source.mjs';\n");
  await writeFile(vendor, source);
  const vendorChain = await identity(module);
  await writeFile(vendor, '// Third-party bytes stay exact.\n' + source);
  assert.notEqual(await identity(module), vendorChain, 'transitive side-effect vendor comments stay raw');

  for (const statement of ["import/*! retained */'./dependency.mjs';", "import './depend\\u0065ncy.mjs';", "import('./' + 'dependency.mjs');"]) {
    await writeFile(module, statement + '\n');
    for (const stripComments of [false, true]) {
      const explicit = () => codeIdentity([pathToFileURL(module), pathToFileURL(dependency)], {stripComments});
      await writeFile(dependency, source);
      const before = await explicit();
      await writeFile(dependency, source.replace('42', '43'));
      assert.notEqual(await explicit(), before, 'explicit roots bind dependencies outside literal discovery');
    }
  }

  const cache = join(scratch, 'cache');
  const program = `
import {scriptMinifier} from ${JSON.stringify(new URL('./minify.mjs', import.meta.url).href)};
import {stripJs} from ${JSON.stringify(new URL('./strip-comments.mjs', import.meta.url).href)};
import vm from 'node:vm';
const original='// Ordinary explanation.\\nconst offset=4;\\nfunction reflected(value) { return value+offset; }\\nglobalThis.result=reflected(3); globalThis.workerText=reflected.toString();\\n';
let source=process.argv[1]==='private'?original:stripJs(original,{module:false});
if(process.argv[1]==='changed') source=source.replace('offset=4','offset=5');
const lean=scriptMinifier([source],()=>false);
const code=await lean(source,'fixture.js');
const context={};vm.runInNewContext(code,context);
console.log(JSON.stringify({code,result:context.result,workerText:context.workerText}));`;
  const run = kind => JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', program, kind],
    {encoding: 'utf8', env: {...process.env, RAPIER_PACK_CACHE: cache}}));
  const privateOutput = run('private'), publicOutput = run('public');
  assert.deepEqual(publicOutput, privateOutput);
  assert.equal(privateOutput.result, 7);
  assert.match(privateOutput.workerText, /reflected/);
  assert.equal((await readdir(cache)).length, 1, 'one result for equivalent public/private source');
  assert.equal(run('changed').result, 8);
  assert.equal((await readdir(cache)).length, 2, 'executable change recompiles');
  const readerCache = join(scratch, 'reader-cache');
  const readerProgram = `
import {squeezed} from ${JSON.stringify(new URL('./reader-build-shared.mjs', import.meta.url).href)};
import vm from 'node:vm';
const note=process.argv[1]==='private'?'// Reader explanation.\\n':'';
const value=process.argv[1]==='changed'?43:42;
const code=await squeezed(note+'/*! Required license */\\nglobalThis.result='+value+';',
 {compress:{passes:2},mangle:true,format:{comments:(_,row)=>/^!/.test(row.value)}});
const context={};vm.runInNewContext(code,context);
console.log(JSON.stringify({code,result:context.result}));`;
  const runReader = kind => JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', readerProgram, kind],
    {encoding: 'utf8', env: {...process.env, RAPIER_PACK_CACHE: readerCache}}));
  const privateReader = runReader('private');
  assert.deepEqual(runReader('public'), privateReader);
  assert.equal(privateReader.result, 42);
  assert.match(privateReader.code, /Required license/);
  assert.equal((await readdir(readerCache)).length, 1, 'reader public/private compilation shares one result');
  assert.equal(runReader('changed').result, 43);
  assert.equal((await readdir(readerCache)).length, 2, 'reader executable changes recompile');
  console.log('PASS compiler cache: exact/default identity, transitive imports, comment-equivalent source, retained directives and vendor bytes, reflected functions and executable changes');
} finally { await rm(scratch, {recursive: true, force: true}); }

// SPDX-License-Identifier: MIT
import {readFile, writeFile, mkdir, cp, mkdtemp, rm} from 'node:fs/promises';
import {dirname, join, resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {browserAcornTokenizer, modernAcornUtilities} from './acorn-engine-regexp.mjs';
import {strictIIFE} from './strict-iife.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sourceRoot = join(repo, 'tools/vendor/acorn-source');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const args = process.argv.slice(2), check = args.includes('--check');
const dependencyArg = args.find(arg => arg.startsWith('--dependencies='));
const outputArg = args.find(arg => arg.startsWith('--out='));
if (args.some(arg => arg !== '--check' && !arg.startsWith('--dependencies=') && !arg.startsWith('--out=')))
  throw new Error('usage: node tools/build-acorn.mjs [--check] [--dependencies=/frozen/install] [--out=/repo]');
const outputRoot = outputArg ? resolve(outputArg.slice('--out='.length)) : repo;
const temporary = dependencyArg ? null : await mkdtemp(join(tmpdir(), 'rapier-acorn-'));
const dependencies = dependencyArg ? resolve(dependencyArg.slice('--dependencies='.length)) : temporary;
try {
  if (temporary) {
    await cp(join(sourceRoot, 'package.json'), join(temporary, 'package.json'));
    await cp(join(sourceRoot, 'package-lock.json'), join(temporary, 'package-lock.json'));
    execFileSync('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], {cwd: temporary, stdio: 'inherit'});
  }
  const lock = await readFile(join(sourceRoot, 'package-lock.json'));
  if (!(await readFile(join(dependencies, 'package-lock.json'))).equals(lock))
    throw new Error('Acorn dependencies do not have the committed npm lock');
  const esbuild = await import(pathToFileURL(join(dependencies, 'node_modules/esbuild/lib/main.js')).href);
  if (esbuild.version !== '0.28.2') throw new Error('Acorn builds with esbuild 0.28.2');
  const sourceRecord = await readFile(join(sourceRoot, 'SOURCE.json'));
  const upstream = JSON.parse(sourceRecord), sourceBytes = new Map();
  for (const [path, pin] of Object.entries(upstream.files)) {
    const bytes = await readFile(join(sourceRoot, path));
    if (bytes.length !== pin.bytes || hash(bytes) !== pin.sha256) throw new Error('Acorn source identity changed: ' + path);
    sourceBytes.set(path, bytes.toString('utf8'));
  }
  const artifactPins = {};
  for (const browser of [false, true]) {
    const entry = browser ? 'export * from "./src/index.js";' : 'import * as exports from "./src/index.js"; export default {...exports};';
    const built = await esbuild.build({stdin: {contents: entry, resolveDir: sourceRoot, sourcefile: 'acorn-entry.mjs'},
      bundle: true, write: false, format: browser ? 'iife' : 'esm', globalName: browser ? 'acorn' : undefined,
      target: 'es2022', platform: browser ? 'browser' : 'neutral', minify: true, charset: 'utf8', legalComments: 'none', metafile: true,
      banner: {js: '/*! Acorn ' + upstream.version + '. MIT. ' + upstream.source + '\n' + sourceBytes.get('LICENSE') + '*/'},
      plugins: [{name: 'modern-acorn', setup(build) {
        build.onLoad({filter: /[\\/]acorn-source[\\/]src[\\/].*\.js$/}, async ({path}) => {
          const relative = path.slice(sourceRoot.length + 1).replaceAll('\\', '/');
          let contents = sourceBytes.get(relative);
          if (contents === undefined) throw new Error('Acorn source is not pinned: ' + relative);
          if (relative === 'src/util.js') contents = modernAcornUtilities(contents);
          if (browser && relative === 'src/tokenize.js') contents = browserAcornTokenizer(contents);
          return {contents, loader: 'js'};
        });
      }}]});
    if (Object.values(built.metafile.outputs).some(output => output.imports.length)) throw new Error('Acorn must be self-contained');
    const bytes = browser ? strictIIFE(built.outputFiles[0].contents, 'acorn') : Buffer.from(built.outputFiles[0].contents);
    const path = browser ? 'shell/vendor/acorn-8.19.0.modern.js' : 'agent/vendor/acorn.mjs';
    artifactPins[path] = {bytes: bytes.length, sha256: hash(bytes)};
    if (check) { if (!(await readFile(join(outputRoot, path))).equals(bytes)) throw new Error('Acorn artifact is not its reproducible modern build: ' + path); }
    else { await mkdir(dirname(join(outputRoot, path)), {recursive: true}); await writeFile(join(outputRoot, path), bytes); }
  }
  const provenance = {package: upstream.package, version: upstream.version, source: upstream.source, tag: upstream.tag, commit: upstream.commit,
    license: upstream.license, sourceManifestSha256: hash(sourceRecord), npmLockSha256: hash(lock),
    build: {esbuild: esbuild.version, target: 'es2022', minify: true, strictIIFE: true, nativeIntrinsics: ['Object.hasOwn', 'Array.isArray'],
      browserRegExp: 'tools/acorn-engine-regexp.mjs; unchanged engine grammar and Acorn Unicode-table rule'},
    recipeSha256: hash(await readFile(fileURLToPath(import.meta.url))),
    regexpRecipeSha256: hash(await readFile(join(repo, 'tools/acorn-engine-regexp.mjs'))), artifacts: artifactPins};
  provenance.strictRecipeSha256 = hash(await readFile(join(repo, 'tools/strict-iife.mjs')));
  const record = Buffer.from(JSON.stringify(provenance, null, 2) + '\n'), recordPath = join(outputRoot, 'shell/vendor/acorn/PROVENANCE.json');
  if (check) { if (!(await readFile(recordPath)).equals(record)) throw new Error('Acorn build provenance differs'); }
  else { await mkdir(dirname(recordPath), {recursive: true}); await writeFile(recordPath, record); }
  console.log(JSON.stringify({...provenance, checked: check}, null, 2));
} finally { if (temporary) await rm(temporary, {recursive: true, force: true}); }

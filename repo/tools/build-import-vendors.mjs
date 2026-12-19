// SPDX-License-Identifier: AGPL-3.0-only
import {readFile, writeFile, cp, mkdtemp, rm} from 'node:fs/promises';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {strictIIFE} from './strict-iife.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sourceRoot = join(root, 'shell/vendor/source');
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const recipes = [
  {name: 'dompurify', version: '3.4.17', entry: 'src/purify.ts', global: 'DOMPurify', output: 'dompurify-3.4.17.es2024.min.js'},
  {name: 'turndown', version: '7.2.4', entry: 'src/turndown.js', global: 'TurndownService', output: 'turndown-7.2.4.es2024.min.js'},
];

function nativePurifyIntrinsics(source) {
  const start = source.indexOf('let { freeze, seal, create } = Object;');
  const end = source.indexOf('const arrayForEach = unapply(Array.prototype.forEach);');
  if (start < 0 || end <= start || digest(source.slice(start, end)) !==
      'd7417219704b04ff24ce7f7351028433ce97eb4e324af1cc4818fe6e7113b189')
    throw new Error('The pinned DOMPurify native-intrinsic selection changed.');
  let native = source.slice(0, start) + 'const { freeze, seal, create } = Object;\nconst { apply, construct } = Reflect;\n\n' + source.slice(end);
  for (const name of ['BigInt', 'Symbol']) {
    const old = `typeof ${name} === 'undefined' ? null : unapply(${name}.prototype.toString)`;
    if (native.indexOf(old) < 0 || native.indexOf(old) !== native.lastIndexOf(old))
      throw new Error('The pinned DOMPurify primitive capture changed: ' + name);
    native = native.replace(old, `unapply(${name}.prototype.toString)`);
  }
  return native;
}

export async function buildImportVendors({dependencies, check = false} = {}) {
  const temporary = dependencies ? null : await mkdtemp(join(tmpdir(), 'rapier-import-vendors-'));
  dependencies = dependencies ? resolve(dependencies) : temporary;
  try {
    const lock = await readFile(join(sourceRoot, 'package-lock.json'));
    if (temporary) {
      await cp(join(sourceRoot, 'package.json'), join(temporary, 'package.json'));
      await writeFile(join(temporary, 'package-lock.json'), lock);
      execFileSync('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], {cwd: temporary, stdio: 'inherit'});
    }
    if (!(await readFile(join(dependencies, 'package-lock.json'))).equals(lock)) throw new Error('The import-vendor build dependency lock differs.');
    const esbuild = await import(pathToFileURL(join(dependencies, 'node_modules/esbuild/lib/main.js')).href);
    if (esbuild.version !== '0.28.2') throw new Error('The import-vendor compiler must be esbuild 0.28.2.');
    const pins = {};
    for (const recipe of recipes) {
      const source = join(sourceRoot, recipe.name + '-' + recipe.version);
      const manifest = JSON.parse(await readFile(join(source, 'SOURCE.json'), 'utf8'));
      if (manifest.package !== recipe.name || manifest.version !== recipe.version) throw new Error('The upstream source identity differs.');
      for (const item of manifest.files) {
        const bytes = await readFile(join(source, item.path));
        if (bytes.length !== item.bytes || digest(bytes) !== item.sha256) throw new Error('The upstream source changed: ' + item.path);
      }
      const license = recipe.name === 'dompurify'
        ? (await readFile(join(source, 'src/license_header'), 'utf8')).replace(/VERSION/g, recipe.version)
        : '/*! @license Turndown 7.2.4 | Copyright 2017 Dom Christie | MIT | github.com/mixmark-io/turndown/blob/v7.2.4/LICENSE */';
      const result = await esbuild.build({
        stdin: {contents: `import value from './${recipe.entry}';globalThis.${recipe.global}=value;`, resolveDir: source, loader: 'js'},
        bundle: true, write: false, format: 'iife', platform: 'browser', target: 'es2024', minify: true,
        legalComments: 'none', banner: {js: license}, metafile: true,
        define: {VERSION: JSON.stringify(recipe.version), 'process.env.NODE_ENV': '"production"', 'process.browser': 'true'},
        plugins: [{name: 'native-import-platform', setup(build) {
          if (recipe.name === 'turndown') build.onLoad({filter: /[/\\]html-parser\.js$/}, () =>
            ({contents: 'export default globalThis.DOMParser;', loader: 'js'}));
          else build.onLoad({filter: /[/\\]utils\.ts$/}, async ({path}) =>
            ({contents: nativePurifyIntrinsics(await readFile(path, 'utf8')), loader: 'ts'}));
        }}],
      });
      if (Object.values(result.metafile.outputs).some(output => output.imports.length)) throw new Error('The import vendor has an external import.');
      const bytes = strictIIFE(result.outputFiles[0].contents);
      const output = join(root, 'shell/vendor', recipe.output);
      if (check) {
        if (!(await readFile(output)).equals(bytes)) throw new Error(recipe.output + ' is not the reproducible native build.');
      } else await writeFile(output, bytes);
      pins[recipe.output] = {
        package: recipe.name, version: recipe.version,
        path: 'tools/build-import-vendors.mjs; shell/vendor/source/' + recipe.name + '-' + recipe.version + '/SOURCE.json',
        license: recipe.name === 'dompurify' ? 'Apache-2.0 OR MPL-2.0 (the notice is the file\'s own first comment)' : 'MIT (agent/vendor/NOTICE.txt)',
        bytes: bytes.length, sha256: digest(bytes), tarball: manifest.tarball, integrity: manifest.integrity,
        gitHead: manifest.gitHead, build: {compiler: 'esbuild', version: esbuild.version, target: 'es2024', strict: 'inside IIFE',
          strictRecipeSha256: digest(await readFile(join(root, 'tools/strict-iife.mjs'))), npmLockSha256: digest(lock)},
        note: recipe.name === 'dompurify'
          ? 'Published TypeScript source compiled without Babel; selects native Object.freeze/seal, Reflect.apply/construct and BigInt/Symbol. Captured intrinsics and all sanitizer, DOM, clobbering, capability and hook logic are unchanged.'
          : 'Source from the published package gitHead, with native block scope. The HTML parser import selects globalThis.DOMParser; conversion rules are unchanged.',
        gzipBytes: gzipSync(bytes, {level: 9}).length,
      };
    }
    return pins;
  } finally {
    if (temporary) await rm(temporary, {recursive: true, force: true});
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.some(arg => arg !== '--check' && !arg.startsWith('--dependencies=')))
    throw new Error('usage: node tools/build-import-vendors.mjs [--check] [--dependencies=/path/to/frozen-npm-install]');
  const dependencies = args.find(arg => arg.startsWith('--dependencies='))?.slice('--dependencies='.length);
  console.log(JSON.stringify(await buildImportVendors({dependencies, check: args.includes('--check')}), null, 2));
}

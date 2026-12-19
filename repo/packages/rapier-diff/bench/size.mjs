// SPDX-License-Identifier: MIT
import {readFile, readdir, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {gzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {resolve, join} from 'node:path';
import {fileURLToPath} from 'node:url';
const pkg = fileURLToPath(new URL('../', import.meta.url));
const deps = resolve(process.env.RAPIER_BENCH_DEPS || join(pkg, 'node_modules'));
const require = createRequire(join(deps, '../package.json')), esbuild = require('esbuild'), terser = require('terser');
const hash = value => createHash('sha256').update(value).digest('hex');
const entries = {}, modules = [];
for (const [name, file, exports] of [['index', 'index.mjs', 'diff,merge'], ['diff only', 'index.mjs', 'diff'], ['lines', 'lines.mjs', 'diffLines,diffWords'], ['merge', 'merge.mjs', 'merge']]) {
  const {outputFiles: [out]} = await esbuild.build({stdin: {resolveDir: pkg, contents: `export {${exports}} from './${file}';`},
    bundle: true, minify: true, treeShaking: true, format: 'esm', target: 'es2022', write: false});
  entries[name] = {minified: out.contents.length, gzip: gzipSync(out.contents, {level: 9}).length, sha256: hash(out.contents)};
}
for (const [name, contents] of [['jsdiff ' + require('diff/package.json').version, "export * from 'diff';"],
  ['jsdiff diffWordsWithSpace, diffLines', "export {diffWordsWithSpace, diffLines} from 'diff';"],
  ['diff-match-patch ' + require('diff-match-patch/package.json').version, "export {default} from 'diff-match-patch';"]]) {
  const {outputFiles: [out]} = await esbuild.build({stdin: {resolveDir: deps, contents}, bundle: true, minify: true,
    treeShaking: true, format: 'esm', target: 'es2022', write: false});
  entries[name] = {minified: out.contents.length, gzip: gzipSync(out.contents, {level: 9}).length, sha256: hash(out.contents)};
}
for (const name of (await readdir(pkg)).filter(name => name.endsWith('.mjs')).sort()) {
  const text = await readFile(join(pkg, name), 'utf8');
  const {code} = await terser.minify(text, {module: true, ecma: 2022, compress: {passes: 2}, mangle: true, format: {comments: false}});
  modules.push({name, source: Buffer.byteLength(text), minified: Buffer.byteLength(code), gzip: gzipSync(code, {level: 9}).length, sha256: hash(text)});
}
const number = n => n.toLocaleString('en-US');
const table = ['<!-- sizes:start -->', '| Bundled import | Minified bytes | Gzip bytes |', '| --- | ---: | ---: |',
  ...Object.entries(entries).map(([name, row]) => `| ${name} | ${number(row.minified)} | ${number(row.gzip)} |`), '',
  '| Module | Source bytes | Minified bytes | Gzip bytes |', '| --- | ---: | ---: | ---: |',
  ...modules.map(row => `| \`${row.name}\` | ${number(row.source)} | ${number(row.minified)} | ${number(row.gzip)} |`), '<!-- sizes:end -->'].join('\n');
const readme = await readFile(join(pkg, 'README.md'), 'utf8'), pattern = /<!-- sizes:start -->[^]*?<!-- sizes:end -->/;
if (process.argv.includes('--write')) await writeFile(join(pkg, 'README.md'), readme.replace(pattern, table));
if (process.argv.includes('--check') && readme.match(pattern)?.[0] !== table) throw Error('README sizes differ; run bench/size.mjs --write');
console.log(JSON.stringify({node: process.version, esbuild: require('esbuild/package.json').version, terser: require('terser/package.json').version, entries, modules}, null, 2));

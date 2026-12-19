// SPDX-License-Identifier: AGPL-3.0-only
import {readFile, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import {resolve, relative} from 'node:path';
import {fileURLToPath} from 'node:url';

const pin = JSON.parse(await readFile(new URL('../agent/vendor/MARKDOWNIT.json', import.meta.url), 'utf8'));
const root = fileURLToPath(new URL('..', import.meta.url));
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const args = new Map();
for (let index = 2; index < process.argv.length; index++) {
  const key = process.argv[index];
  if (key === '--write') args.set(key, true);
  else if (['--source', '--dependencies', '--esbuild'].includes(key) && process.argv[index + 1]) args.set(key, process.argv[++index]);
  else throw new Error('unknown or incomplete argument: ' + key);
}
if (!args.has('--source') || !args.has('--dependencies')) throw new Error('provide --source and --dependencies; see this file’s command and MARKDOWNIT.json');
const source = resolve(args.get('--source')), dependencies = resolve(args.get('--dependencies'));
const paths = {source, dependencies};
for (const record of [...pin.inputs, ...pin.manifests]) {
  const file = resolve(paths[record.scope], record.path), inside = relative(paths[record.scope], file);
  if (inside.startsWith('..') || inside.startsWith('/')) throw new Error('vendor input leaves its root: ' + record.path);
  const bytes = await readFile(file);
  if (bytes.length !== record.bytes || sha256(bytes) !== record.sha256) throw new Error('vendor input changed: ' + record.scope + '/' + record.path);
}
const require = createRequire(import.meta.url);
const bundler = require(args.has('--esbuild') ? resolve(args.get('--esbuild')) : 'esbuild');
if (bundler.version !== pin.tool.version) throw new Error('vendor compiler must be ' + pin.tool.name + ' ' + pin.tool.version);
const result = await bundler.build({...pin.tool.options, absWorkingDir: source, entryPoints: ['src/index.ts'],
  nodePaths: [dependencies], write: false, metafile: true});
const actualInputs = Object.keys(result.metafile.inputs).map(name => {
  const file = resolve(source, name), sourcePath = relative(source, file);
  if (!sourcePath.startsWith('..')) return 'source/' + sourcePath;
  const dependencyPath = relative(dependencies, file);
  if (!dependencyPath.startsWith('..')) return 'dependencies/' + dependencyPath;
  throw new Error('unrecorded vendor input: ' + file);
}).sort();
const expectedInputs = pin.inputs.map(row => row.scope + '/' + row.path).sort();
if (JSON.stringify(actualInputs) !== JSON.stringify(expectedInputs)) throw new Error('the bundle import closure changed');

const banner = '/*! markdown-it 15.0.3 https://github.com/markdown-it/markdown-it @license MIT; unchanged release source, ES2022 build. See agent/vendor/MARKDOWNIT.json. */\n';
const text = banner + '(function(factory){if(typeof module==="object"&&module.exports)module.exports=factory();else globalThis.markdownit=factory()})(function(){const module={exports:{}};' +
  result.outputFiles[0].text + 'return module.exports.default;});\n';
if (Buffer.byteLength(text) !== pin.output.bytes || sha256(text) !== pin.output.sha256) throw new Error('generated vendor differs from the proved bytes in MARKDOWNIT.json');
const output = resolve(root, pin.output.path);
if (args.has('--write')) await writeFile(output, text);
else if (!Buffer.from(text).equals(await readFile(output))) throw new Error('checked-in vendor differs from its reproducible build');
console.log(JSON.stringify({engine: pin.package, version: pin.version, compiler: pin.tool, inputs: pin.inputs.length,
  manifests: pin.manifests.length, output: pin.output, action: args.has('--write') ? 'wrote pinned bytes' : 'verified pinned bytes'}, null, 2));

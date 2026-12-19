// SPDX-License-Identifier: AGPL-3.0-only
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdir, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {stripTypeScriptTypes} from 'node:module';
import {dirname, join, posix, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import acorn from '../agent/vendor/acorn.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'agent/vendor/pretext');
const upstream = resolve(process.argv[2] || '.');
const check = process.argv[3] === '--check';
if (process.argv.length > 4 || (process.argv[3] && !check)) throw new Error('Usage: node tools/vendor-pretext.mjs <upstream checkout> [--check]');
const PIN = '0d102a5cd933611e86a7e60bda7b4baa5995c6b0';
const RELEASE = '1.0.0 plus main to #525';
const ENTRIES = ['src/layout.ts', 'src/rich-inline.ts'];
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const git = (...args) => execFileSync('git', ['-C', upstream, ...args], {encoding: 'utf8'}).trim();
const commit = git('rev-parse', 'HEAD');
if (commit !== PIN) throw new Error(`Expected Pretext ${PIN}, received ${commit}`);
const commitDate = git('show', '-s', '--format=%cI', 'HEAD');
const sourceTree = git('rev-parse', 'HEAD^{tree}');

async function exactSource(path) {
  const bytes = await readFile(join(upstream, path));
  const blob = createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
  if (blob !== git('rev-parse', `HEAD:${path}`)) throw new Error(`Source differs from pinned commit: ${path}`);
  return {bytes, blob};
}
const packageSource = await exactSource('package.json');
const pkg = JSON.parse(packageSource.bytes.toString('utf8'));
if (pkg.name !== '@chenglou/pretext') throw new Error('Not a Pretext checkout: ' + upstream);
const license = (await exactSource('LICENSE')).bytes;

function imports(code, path) {
  const ast = acorn.parse(code, {ecmaVersion: 'latest', sourceType: 'module'});
  const specifiers = [];
  const pending = [ast];
  while (pending.length) {
    const node = pending.pop();
    if (node.type === 'ImportExpression') throw new Error(`Review dynamic import before vendoring: ${path}`);
    if (['ImportDeclaration', 'ExportAllDeclaration', 'ExportNamedDeclaration'].includes(node.type) && node.source) {
      const value = node.source.value;
      if (!/^\.{1,2}\/.*\.js$/.test(value)) throw new Error(`Unsupported Pretext import in ${path}: ${value}`);
      specifiers.push(value);
    }
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) pending.push(...value.filter(item => item && typeof item.type === 'string'));
      else if (value && typeof value.type === 'string') pending.push(value);
    }
  }
  return specifiers.sort();
}

const order = [], sources = new Map();
function paragraphSource(code, path) {
  if (path !== 'src/rich-inline.ts' && path !== 'src/prepare.ts') return code;
  const replace = (before, after) => {
    if (code.split(before).length !== 2) throw new Error(`Paragraph source patch no longer matches: ${before}`);
    code = code.replace(before, after);
  };
  if (path === 'src/prepare.ts') {
    replace('  paragraph                       ,\n', '  paragraph                       ,\n  paragraphHyphen = null,\n');
    replace("const hyphenText = discretionaryHyphenContexts === null ? '-' : engineProfile.hyphenFromPrimaryFont ? getHyphenText(fontMeasurement) : '\\u2010'",
      "const hyphenText = paragraphHyphen ?? (discretionaryHyphenContexts === null ? '-' : engineProfile.hyphenFromPrimaryFont ? getHyphenText(fontMeasurement) : '\\u2010')");
    return code;
  }
  replace("  const whiteSpace = options?.whiteSpace ?? 'normal'", "  const paragraphOnly = options?.rapierParagraph === true\n  const whiteSpace = options?.whiteSpace ?? 'normal'");
  replace('profile, language, true, null)', "profile, language, !paragraphOnly, null, paragraphOnly ? '-' : null)");
  replace('profile, language, true, lists)', "profile, language, !paragraphOnly, lists, paragraphOnly ? '-' : null)");
  replace('profile, language, false, null)', "profile, language, false, null, paragraphOnly ? '-' : null)");
  replace('return findWholeLine({', 'return (paragraphOnly ? paragraphSegments : findWholeLine)({');
  replace('return mayNarrow && onlyItem < 0 && narrowsLine(data, itemSegments) ? flow : findWholeLine(flow)',
    'return paragraphOnly ? paragraphSegments(flow) : mayNarrow && onlyItem < 0 && narrowsLine(data, itemSegments) ? flow : findWholeLine(flow)');
  return code.replace(/^([^\n]*!paragraphOnly[^\n]*?)[ \t]+$/gm, '$1') + `\n \n \nfunction paragraphSegments(flow) {\n  if (flow.sourceStarts === null) findSegmentSources(flow)\n  return flow\n}\nexport function prepareRichInlineSegments(items, options) {\n  return prepareRichInline(items, {...options, rapierParagraph: true})\n}\n`;
}
async function visit(path) {
  if (sources.has(path)) return;
  if (!path.startsWith('src/')) throw new Error(`Import leaves Pretext src/: ${path}`);
  const {bytes, blob} = await exactSource(path);
  const code = stripTypeScriptTypes(bytes.toString('utf8'), {mode: 'strip', sourceMap: false});
  const dependencies = imports(code, path);
  sources.set(path, {bytes, blob, code, dependencies});
  for (const specifier of dependencies) {
    await visit(posix.normalize(posix.join(posix.dirname(path), specifier.replace(/\.js$/, '.ts'))));
  }
  order.push(path);
}
for (const entry of ENTRIES) await visit(entry);

const header = `/*! Pretext 1.0.0 + main (${commit.slice(0, 9)}) | MIT; BSD/Unicode/ICU notices in LICENSE | Copyright (c) 2026 Pretext contributors */\n`;
const outputs = new Map(), files = [];
for (const source of order) {
  const {bytes, blob, code, dependencies} = sources.get(source);
  const output = source.replace(/^src\//, '').replace(/\.ts$/, '.js');
  const patched = paragraphSource(code, source);
  if (JSON.stringify(imports(patched, source)) !== JSON.stringify(dependencies)) throw new Error('Paragraph patch changed the runtime graph');
  const outputBytes = Buffer.from(header + patched);
  outputs.set(output, outputBytes);
  files.push({source, sourceGitBlob: blob, sourceBytes: bytes.length, sourceSha256: sha256(bytes), output,
    outputBytes: outputBytes.length, outputSha256: sha256(outputBytes), imports: dependencies,
    ...(patched !== code ? {upstreamOutputSha256: sha256(Buffer.from(header + code)), localPatch: 'rapier-paragraph-segments-v2'} : {})});
}

const generatedData = [];
for (const [source, generator, inputs] of [
  ['src/generated/engine-break-data.ts', 'scripts/generate-engine-break-data.ts', 'scripts/engine-data'],
  ['src/generated/webkit-generic-families.ts', 'scripts/generate-webkit-generic-families.ts', 'scripts/engine-data/safari-27.0'],
]) {
  const {bytes, blob} = await exactSource(generator);
  generatedData.push({source, generator, generatorGitBlob: blob, generatorSha256: sha256(bytes),
    inputs, inputsGitTree: git('rev-parse', `HEAD:${inputs}`), notices: 'LICENSE'});
}
const notice = Buffer.from(`Pretext ${RELEASE} at ${commit} (${commitDate})
Package metadata version: ${pkg.version}; this snapshot is the 1.0.0 release (4a98f37b) plus the 16 commits of main through pull request #525.
Copyright (c) 2026 Pretext contributors
https://github.com/chenglou/pretext

LICENSE is the complete, unchanged upstream license and third-party notices:
- Pretext: MIT.
- Chromium code and tables: BSD-3-Clause.
- WebKit code and tables: BSD-2-Clause and BSD-3-Clause.
- ICU and ICU4X code and data: Unicode-3.0 and the ICU License.

TypeScript is erased with Node's module.stripTypeScriptTypes in strip mode.
Type erasure and the attribution header preserve the upstream comments. rich-inline.js
and prepare.js carry Rapier's recorded paragraph-segments extension: legal-only measurement,
direct source alignment without greedy wrapping/materialization, and the fitted projection's
explicit hyphen-minus glyph. Default wrapping and its glyph selection are unchanged.
Runtime imports retain their upstream .js suffixes. SOURCE.json records the exact commit,
source and output hashes, complete runtime imports, compiler runtime and generator inputs.

generated/engine-break-data.js retains upstream data generated from Chrome 153 (ICU 78.2),
Apple libicucore 78.1 and Firefox 156 (ICU4X 2.1.2), including Chromium/WebKit pair tables,
line/grapheme rules and Unicode properties. generated/webkit-generic-families.js retains
upstream WebKit language/script lists and recorded macOS/iOS generic font-family results.
The original generated-file notices remain in these modules. Data is not regenerated here.

Pretext's source headers describe the Blink, WebKit and Gecko scans it follows and their
deliberate differences. LICENSE contains the supplied upstream notices for this snapshot.
Upstream credits Sebastian Markbage's text-layout research.
`);
outputs.set('LICENSE', license);
outputs.set('NOTICE', notice);
outputs.set('package.json', Buffer.from('{\n  "type": "module"\n}\n'));
outputs.set('SOURCE.json', Buffer.from(JSON.stringify({
  package: pkg.name, version: pkg.version, release: RELEASE, repository: 'https://github.com/chenglou/pretext',
  commit, commitDate, sourceTree, packageSha256: sha256(packageSource.bytes),
  license: pkg.license, thirdPartyLicenses: ['BSD-3-Clause', 'BSD-2-Clause', 'Unicode-3.0', 'ICU'],
  licenseSha256: sha256(license), noticeSha256: sha256(notice),
  exports: {'.': './layout.js', './rich-inline': './rich-inline.js'},
  compiler: {runtime: process.version, amaro: process.versions.amaro, api: 'node:module.stripTypeScriptTypes',
    mode: 'strip', sourceMap: false, importParser: `Acorn ${acorn.version}`,
    toolSha256: sha256(await readFile(fileURLToPath(import.meta.url)))},
  changes: 'Node TypeScript erasure and attribution header; rich-inline.js and prepare.js additionally carry rapier-paragraph-segments-v2 (direct legal source facts and explicit projected hyphen-minus). This local runtime extension is not byte-exact upstream. Source hashes, unchanged-upstream output hash and patched output hash are recorded. Default wrapping and the single measurement graph are preserved.',
  generatedData, files,
}, null, 2) + '\n'));

async function existingFiles(dir, prefix = '') {
  const names = [];
  for (const entry of await readdir(dir, {withFileTypes: true})) {
    const name = prefix + entry.name;
    if (entry.isDirectory()) names.push(...await existingFiles(join(dir, entry.name), name + '/'));
    else names.push(name);
  }
  return names;
}
if (check) {
  const existing = await existingFiles(out);
  if (existing.length !== outputs.size || existing.some(name => !outputs.has(name))) throw new Error('Vendor file closure differs');
  for (const [name, bytes] of outputs) {
    if (!(await readFile(join(out, name))).equals(bytes)) throw new Error(`Vendor bytes differ: ${name}`);
  }
} else {
  await mkdir(out, {recursive: true});
  for (const [name, bytes] of outputs) {
    await mkdir(dirname(join(out, name)), {recursive: true});
    await writeFile(join(out, name), bytes);
  }
  for (const name of await existingFiles(out)) if (!outputs.has(name)) await rm(join(out, name));
}
console.log(`Pretext ${RELEASE} ${commit}: ${files.length} modules, ${files.reduce((sum, file) => sum + file.outputBytes, 0)} bytes; ${check ? 'verified' : 'vendored'}`);

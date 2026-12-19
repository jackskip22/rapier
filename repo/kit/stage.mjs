// SPDX-License-Identifier: MIT
import {readFile, writeFile, mkdir, rm, readdir} from 'node:fs/promises';
import {resolve, dirname, relative, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import acorn from '../agent/vendor/acorn.mjs';
import {markdownVendorFiles, checkMarkdownVendors} from './markdown-vendor.mjs';

const here = dirname(fileURLToPath(import.meta.url)), root = resolve(here, '..');
const facades = ['index', 'layout', 'marks', 'model', 'typography', 'will', 'assets', 'render-entry', 'render', 'render-core', 'render-html-export', 'render-docx', 'render-markdown', 'render-styles', 'render-sanitize', 'render-print', 'render-work', 'rapier-ledger', 'rapier-ledger-core', 'ledger', 'markdown-it', 'parsed'].map(name => 'kit/' + name + '.mjs');
const stylesheet = 'spec/markdown-style.css';
export const KIT_OWNED = Object.freeze([...facades,
  ...['artifact-modules', 'pdf-vectors', 'pdf-glyphs', 'print-capitals', 'render-ink', 'export-fonts', 'pdf-source', 'pdf-source-digest', 'parse-work', 'wiki'].map(name => 'kit/' + name + '.mjs'),
  ...['journal-records', 'hash', 'data', 'format', 'authorship', 'merge', 'text-merge', 'carried', 'history', 'transport', 'transport-core', 'authored-origin', 'inverse-source', 'source'].map(name => 'kit/ledger/' + name + '.mjs'),
  ...['index', 'diff', 'structure', 'tokens', 'matching', 'walk', 'moves', 'concerns', 'merge'].map(name => 'packages/rapier-diff/' + name + '.mjs'), 'images/gif.mjs', 'images/limits.mjs', 'images/playback.mjs',
  ...['md-layout', 'md-marks', 'md-source', 'md-assets', 'md-comments', 'md-parser-config', 'md-parser-runtime', 'md-engine', 'html-blocks', 'frontmatter', 'template-page', 'document-settings', 'document-fonts', 'word-sidecar'].map(name => 'spec/' + name + '.mjs'),
  ...['model', 'line-plan', 'preparation', 'prepared-paragraph', 'hyphenation', 'paragraph-fit', 'initial-range', 'typography'].map(name => 'layout/' + name + '.mjs'),
  ...['delimiters', 'markdown-rules'].map(name => 'math/' + name + '.mjs'),
  'agent/will.mjs', stylesheet]);
export const KIT_TYPES = Object.freeze(['kit/index.d.mts', 'kit/layout.d.mts', 'kit/marks.d.mts', 'kit/model.d.mts', 'kit/typography.d.mts', 'kit/assets.d.mts', 'kit/render-entry.d.mts', 'kit/markdown-it.d.mts', 'kit/parsed.d.mts', 'kit/will.d.mts', 'kit/ledger.d.mts', 'kit/ledger/carried.d.mts', 'kit/pdf-source.d.mts']);
const vendor = 'agent/vendor/pretext/';
const diffLicense = 'packages/rapier-diff/LICENSE';
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

export async function kitSelection(base = root) {
  const fixtures = (await readdir(join(base, 'kit/conformance'))).filter(name => /^\d{2}-[a-z0-9-]+\.(?:md|expected\.json)$/.test(name)).sort();
  const expected = fixtures.filter(name => name.endsWith('.expected.json'));
  if (!expected.length || expected.length * 2 !== fixtures.length || expected.some(name => !fixtures.includes(name.replace(/\.expected\.json$/, '.md'))))
    throw new Error('kit/conformance must hold documents, each paired with its .expected.json');

  const source = JSON.parse(await readFile(join(base, vendor, 'SOURCE.json'), 'utf8'));
  const hyphenVendor = 'agent/vendor/hyphen-en-us/';
  const hyphenSource = JSON.parse(await readFile(join(base, hyphenVendor, 'SOURCE.json'), 'utf8'));
  const vendorModules = source.files.map(file => file.output);
  const files = [...KIT_OWNED, ...KIT_TYPES, diffLicense, ...markdownVendorFiles(base),
    ...[...vendorModules, 'LICENSE', 'NOTICE', 'SOURCE.json', 'package.json'].map(name => vendor + name),
    ...[...hyphenSource.files.map(file => file.output), ...hyphenSource.inputs.map(file => file.path), 'LICENSE', 'SOURCE.json'].map(name => hyphenVendor + name),
    ...[...fixtures, 'README.md', 'run.mjs', 'measurer.mjs'].map(name => 'kit/conformance/' + name)];
  return {files, expected, source, hyphenSource, hyphenVendor};
}

export async function stageKit({check = false} = {}) {
  const pkg = JSON.parse(await readFile(join(here, 'package.json'), 'utf8'));
  if (pkg.name !== 'rapier-markdown-kit' || pkg.license !== 'MIT' || pkg.type !== 'module' || Object.keys(pkg.dependencies || {}).length)
    throw new Error('kit/package.json must stay rapier-markdown-kit, MIT, ESM, with no npm dependencies');
  checkMarkdownVendors(root);
  const {files, expected, source, hyphenSource, hyphenVendor} = await kitSelection();
  const contents = new Map(await Promise.all(files.map(async name => [name, await readFile(join(root, name))])));

  for (const name of [...KIT_OWNED, ...KIT_TYPES, 'kit/conformance/run.mjs', 'kit/conformance/measurer.mjs'])
    if (!/SPDX-License-Identifier:\s*MIT\b/.test(contents.get(name).toString('utf8').slice(0, 400)))
      throw new Error(name + ' is in the MIT kit but does not carry the MIT SPDX line');
  const mitGrant = (await readFile(join(root, 'LICENSE-MIT'), 'utf8')).match(/^MIT License[\s\S]*?\nSOFTWARE\./)?.[0];
  if (!mitGrant || contents.get(diffLicense).toString('utf8').trim() !== mitGrant)
    throw new Error(diffLicense + ' must retain the complete MIT grant');
  if (source.license !== 'MIT' || source.licenseSha256 !== sha256(contents.get(vendor + 'LICENSE')))
    throw new Error('vendored Pretext: the LICENSE is not the MIT license SOURCE.json pins');
  if (source.noticeSha256 !== sha256(contents.get(vendor + 'NOTICE')))
    throw new Error('vendored Pretext: NOTICE differs from the bytes SOURCE.json pins');
  for (const record of source.files) {
    const bytes = contents.get(vendor + record.output);
    if (record.outputBytes !== bytes.length || record.outputSha256 !== sha256(bytes))
      throw new Error('vendored Pretext: ' + record.output + ' differs from the bytes SOURCE.json pins');
  }
  if (hyphenSource.licenseSha256 !== sha256(contents.get(hyphenVendor+'LICENSE'))) throw new Error('English hyphenation license differs');
  for (const record of [...hyphenSource.files,...hyphenSource.inputs]) {
    const bytes = contents.get(hyphenVendor+(record.output || record.path));
    if ((record.outputBytes ?? record.bytes) !== bytes.length || (record.outputSha256 || record.sha256) !== sha256(bytes))
      throw new Error('English hyphenation data differs: '+(record.output || record.path));
  }

  for (const [name, bytes] of contents) {
    if (!/\.m?js$/.test(name)) continue;
    const visit = node => {
      if (!node || typeof node !== 'object') return;
      if (['ImportDeclaration', 'ExportAllDeclaration', 'ExportNamedDeclaration', 'ImportExpression'].includes(node.type) && node.source) {
        const spec = node.source.value;
        if (node.source.type !== 'Literal' || typeof spec !== 'string') throw new Error(name + ': an import whose target is computed');
        const builtin = name.startsWith('kit/conformance/') && spec.startsWith('node:');
        if (!builtin && !(spec.startsWith('.') && contents.has(relative(root, resolve(root, dirname(name), spec)).replaceAll('\\', '/'))))
          throw new Error(name + ' imports ' + spec + ', outside the licensed closure the kit ships');
      }
      if (node.type === 'CallExpression' && node.callee?.name === 'require') throw new Error(name + ': require() in an ES module kit');
      for (const value of Object.values(node)) {
        if (Array.isArray(value)) value.forEach(visit);
        else if (value && typeof value === 'object') visit(value);
      }
    };
    const tree = acorn.parse(bytes.toString('utf8'), {ecmaVersion: 'latest', sourceType: 'module'});
    if (name === 'kit/conformance/run.mjs') tree.body.filter(node => node.type === 'ImportDeclaration').forEach(visit);
    else visit(tree);
  }

  if (check) return {files: files.length, conformance: expected.length};
  await rm(join(here, 'dist'), {recursive: true, force: true});
  await rm(join(here, 'LICENSE'), {force: true});
  await rm(join(here, 'style.css'), {force: true});
  for (const [name, bytes] of contents) {
    const destination = name === stylesheet ? join(here, 'style.css') : join(here, 'dist', name);
    await mkdir(dirname(destination), {recursive: true});
    await writeFile(destination, bytes);
  }
  await writeFile(join(here, 'LICENSE'), await readFile(join(root, 'LICENSE-MIT')));
  console.log('kit stage: ' + files.length + ' files copied byte for byte into kit/dist/ and kit/style.css (' + expected.length + ' conformance documents), the MIT grant as LICENSE; no npm dependencies');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await stageKit({check: process.argv.includes('--check')});

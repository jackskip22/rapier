// SPDX-License-Identifier: AGPL-3.0-only
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {gunzipSync} from 'node:zlib';
import acorn from '../agent/vendor/acorn.mjs';
import {entityTable} from './entities-vendor.mjs';
import {READABLE_MARKDOWN, checkReadableMarkdown} from '../kit/markdown-vendor.mjs';
import {KEEP, stripJs} from './strip-comments.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const args = process.argv.slice(2);
const from = args.includes('--from') ? resolve(args[args.indexOf('--from') + 1]) : null;
const esbuild = args.includes('--esbuild') ? resolve(args[args.indexOf('--esbuild') + 1]) : null;
const pins = JSON.parse(readFileSync(join(root, READABLE_MARKDOWN), 'utf8'));
const LONG = 900;

function untar(bytes) {
  const files = new Map();
  for (let at = 0; at + 512 <= bytes.length;) {
    const header = bytes.subarray(at, at + 512);
    if (header.every(byte => byte === 0)) break;
    const field = (start, length) => header.subarray(start, start + length).toString('latin1').replace(/\0[\s\S]*$/, '');
    const name = (field(345, 155) ? field(345, 155) + '/' : '') + field(0, 100), size = parseInt(field(124, 12).trim() || '0', 8);
    if ('0\0'.includes(String.fromCharCode(header[156]))) files.set(name.replace(/^package\//, ''), bytes.subarray(at + 512, at + 512 + size));
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}

function tarball(pkg) {
  const bytes = readFileSync(join(from, pkg.name + '-' + pkg.version + '.tgz'));
  if ('sha512-' + createHash('sha512').update(bytes).digest('base64') !== pkg.integrity) throw new Error(pkg.name + ' ' + pkg.version + ' is not its npm integrity');
  return untar(gunzipSync(bytes));
}

const stringChunks = (text, indent) => {
  const parts = [];
  for (let at = 0; at < text.length; at += 120) parts.push(JSON.stringify(text.slice(at, at + 120)).replace(/[\u0080-￿]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')));
  return '(\n' + indent + parts.join(' +\n' + indent) + ')';
};

function readable(text, imports) {
  const edits = [];
  const ast = acorn.parse(text, {ecmaVersion: 'latest', sourceType: 'module'});
  const walk = node => {
    if (!node || typeof node.type !== 'string') return;
    if ((node.type === 'ImportDeclaration' || node.type === 'ExportNamedDeclaration' || node.type === 'ExportAllDeclaration') && node.source && imports[node.source.value])
      edits.push({start: node.source.start, end: node.source.end, text: JSON.stringify(imports[node.source.value])});
    if (node.type === 'Literal' && node.end - node.start > LONG) {
      if (node.regex) {
        if (new RegExp(node.regex.pattern, node.regex.flags).source !== node.regex.pattern) throw new Error('a long expression does not round-trip');
        edits.push({start: node.start, end: node.end, text: 'new RegExp' + stringChunks(node.regex.pattern, '  ').slice(0, -1) + (node.regex.flags ? ', ' + JSON.stringify(node.regex.flags) : '') + ')'});
      } else if (typeof node.value === 'string') edits.push({start: node.start, end: node.end, text: stringChunks(node.value, '  ')});
      else throw new Error('a long literal is neither a string nor an expression');
    }
    for (const value of Object.values(node)) for (const child of Array.isArray(value) ? value : [value]) if (child && typeof child === 'object' && child !== node) walk(child);
  };
  walk(ast);
  for (const edit of edits.sort((a, b) => b.start - a.start)) text = text.slice(0, edit.start) + edit.text + text.slice(edit.end);
  text = text.replace(/^(?:\/\/[^\n]*\n)+/, run => KEEP.test(run) ? '/*!\n' + run.replace(/^\/\/ ?/gm, '') + '*/\n' : run);
  return stripJs(text.replace(/\n?\/\/# sourceMappingURL=\S+\s*$/, '\n'), {module: true});
}

function entitiesModule() {
  const upstream = readFileSync(join(root, 'shell/vendor/markdown-it-15.0.3.es2022.umd.js'), 'utf8');
  const {names} = entityTable(upstream);
  const escape = value => JSON.stringify(value).replace(/[^\x20-\x7e]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
  const rows = [...names].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([name, value]) => '[' + JSON.stringify(name) + ', ' + escape(value) + ']');
  const lines = [];
  for (let line = ''; rows.length || line;) {
    const row = rows.shift();
    if (row && (line + row).length < 110) { line += row + ', '; continue; }
    lines.push('  ' + line.trimEnd()); line = row ? row + ', ' : '';
    if (!row) break;
  }
  return '/*! The HTML entity names markdown-it 15.0.3 decodes, read from entities 8.1.0 @license BSD-2-Clause */\n' +
    "import {replaceCodePoint} from './entities/decode-codepoint.mjs';\n\n" +
    'const entityNames = new Map([\n' + lines.join('\n') + '\n]);\n\n' +
    'export function decodeHTMLStrict(text) {\n' +
    '  return text.replace(/&(?:#(?:[xX]([\\dA-Fa-f]+)|(\\d+))|([A-Za-z\\d]+));/g, (match, hex, decimal, name) => name\n' +
    '    ? entityNames.has(name) ? entityNames.get(name) : match\n' +
    '    : String.fromCodePoint(replaceCodePoint(hex ? parseInt(hex, 16) : +decimal)));\n}\n';
}

async function compiled(published) {
  const compiler = createRequire(import.meta.url)(esbuild), pin = JSON.parse(readFileSync(join(root, 'agent/vendor/MARKDOWNIT.json'), 'utf8'));
  if (compiler.version !== pin.tool.version) throw new Error('compile with esbuild ' + pin.tool.version);
  const map = JSON.parse(published(pins.build.package, pins.build.map)), source = mkdtempSync(join(tmpdir(), 'markdown-it-src-'));
  try {
    const inputs = pin.inputs.filter(row => row.scope === 'source');
    if (map.sources.length !== inputs.length) throw new Error('the source map does not carry the pinned sources');
    map.sources.forEach((name, index) => {
      const path = name.replace(/^\.\.\//, ''), text = map.sourcesContent[index], row = inputs.find(input => input.path === path);
      if (!row || sha256(text) !== row.sha256) throw new Error('a markdown-it source is not its pin: ' + path);
      mkdirSync(dirname(join(source, path)), {recursive: true}); writeFileSync(join(source, path), text);
    });
    const result = await compiler.build({bundle: true, format: 'esm', platform: 'neutral', target: 'es2022', legalComments: 'inline',
      absWorkingDir: source, entryPoints: ['src/index.ts'], external: Object.keys(pins.build.imports), write: false});
    return '/*! markdown-it 15.0.3 https://github.com/markdown-it/markdown-it @license MIT */\n' + result.outputFiles[0].text;
  } finally { rmSync(source, {recursive: true, force: true}); }
}

async function build() {
  const packages = new Map(pins.packages.map(pkg => [pkg.name, tarball(pkg)]));
  const published = (name, path) => {
    const bytes = packages.get(name)?.get(path);
    if (!bytes) throw new Error(name + ' has no ' + path);
    return bytes.toString('utf8');
  };
  const out = new Map();
  for (const row of pins.copies) out.set(row.path, readable(published(row.package, row.from), row.imports || {}));
  out.set(pins.build.path, readable(await compiled(published), pins.build.imports));
  out.set('entities.mjs', entitiesModule());
  let bodies = pins.plugins.map(row => {
    const text = readable(published(row.package, row.from), {});
    return text.endsWith('\n') ? text : text + '\n';
  }).join('');
  const footnotePrefix = 'prefix = `-${env.docId}-`;';
  if (bodies.split(footnotePrefix).length !== 2) throw new Error('markdown-it-footnote: expected one docId prefix');
  bodies = bodies.replace(footnotePrefix, () => 'prefix = "-" + env.docId + "-";');
  out.set('markdown-plugins.mjs', '/*! The eight markdown-it plugins as published; their licences are in NOTICE.txt. */\n' +
    'export function createMarkdownPlugins(Math) {\n' +
    "if (!Math || typeof Math.ceil !== 'function' || typeof Math.random !== 'function') throw new TypeError('Markdown plugins need a Math context.');\n" +
    'const root = {};\n{\nconst globalThis = root, window = root, global = root, self = root;\n' +
    'const exports = undefined, module = undefined, define = undefined;\n' + bodies + '}\nreturn Object.freeze(root);\n}\n');
  out.set('markdown-runtime.mjs', "import markdownIt from './markdown-it.mjs';\n\nexport function markdownItConstructor() {\n  return markdownIt;\n}\n");
  return out;
}

if (from) {
  const out = await build(), files = [];
  for (const [path, text] of [...out].sort(([a], [b]) => a < b ? -1 : 1)) {
    const long = text.split('\n').findIndex(line => line.length > 1000);
    if (long >= 0) throw new Error(path + ' line ' + (long + 1) + ' is longer than 1,000 characters');
    files.push({path, bytes: Buffer.byteLength(text), sha256: sha256(text)});
    if (args.includes('--write')) { const file = join(root, dirname(READABLE_MARKDOWN), path); mkdirSync(dirname(file), {recursive: true}); writeFileSync(file, text); }
  }
  if (args.includes('--write')) writeFileSync(join(root, READABLE_MARKDOWN), JSON.stringify({...pins, files}, null, 2) + '\n');
  else if (JSON.stringify(files) !== JSON.stringify(pins.files)) throw new Error('the readable Markdown vendor differs from its pins: run with --write and prove equivalence');
  console.log(JSON.stringify({files: files.length, bytes: files.reduce((sum, row) => sum + row.bytes, 0), action: args.includes('--write') ? 'wrote' : 'verified'}));
} else if (args.includes('--check')) console.log(JSON.stringify(checkReadableMarkdown(root)));
else throw new Error('give --from <tarballs> [--write] or --check');

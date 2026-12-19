// SPDX-License-Identifier: AGPL-3.0-only
import {readFile, writeFile, mkdir} from 'node:fs/promises';
import {resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {gzipSync} from 'node:zlib';
import acorn from '../agent/vendor/acorn.mjs';
import {inspect, OUTPUT} from './size-ledger.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const bytes = value => Buffer.byteLength(value);
const walk = (node, visit, parent = null, ancestors = []) => {
  if (!node || typeof node.type !== 'string') return;
  visit(node, parent, ancestors);
  ancestors.push({node, parent});
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) for (const child of value) walk(child, visit, node, ancestors);
    else if (value && typeof value === 'object') walk(value, visit, node, ancestors);
  }
  ancestors.pop();
};
const parse = source => acorn.parse(source, {ecmaVersion: 'latest', sourceType: 'module', locations: true});
const functions = node => /^(?:FunctionDeclaration|FunctionExpression|ArrowFunctionExpression)$/.test(node.type);
const functionId = (node, parent) => node.id || (parent?.type === 'VariableDeclarator' && parent.id.type === 'Identifier' ? parent.id : null);
const functionKey = (node, parent, ancestors, name = id => id.name) => [...ancestors, {node, parent}]
  .filter(row => functions(row.node)).map(row => functionId(row.node, row.parent)).filter(Boolean).map(name).join('/');
const table = node => node?.type === 'Literal' && !node.regex || node?.type === 'ArrayExpression' && node.elements.every(table) ||
  node?.type === 'UnaryExpression' && ['+', '-'].includes(node.operator) && node.argument.type === 'Literal' && typeof node.argument.value === 'number';

export async function runtimeSizeMap(profile) {
  if (!(profile in OUTPUT)) throw new Error('profile must be full');
  const symbols = JSON.parse(await readFile(resolve(root, 'dist/runtime-symbols-' + profile + '.json'), 'utf8'));
  const html = await readFile(resolve(root, OUTPUT[profile]), 'utf8'), artifact = inspect(html, symbols);
  const origins = new Map();
  const paths = ['editor/engine.js', 'editor/share.js', 'editor/source-store.js', 'editor/lexer.js', ...JSON.parse(await readFile(resolve(root, 'editor/scripts.json'), 'utf8'))];
  for (const path of paths) walk(parse(await readFile(resolve(root, path), 'utf8')), (node, parent, ancestors) => {
    if (!functions(node)) return;
    if (!functionId(node, parent)) return;
    const key = functionKey(node, parent, ancestors);
    if (!origins.has(key)) origins.set(key, []);
    origins.get(key).push({path, line: node.loc.start.line});
  });
  const spans = [], factories = [], declarations = [], literals = new Map(), tables = new Map();
  for (const span of ['rapier-codecs.js', 'rapier-shared.js', 'rapier-editor.js']) {
    const source = artifact.spans.get(span)?.toString('utf8');
    if (!source && span === 'rapier-codecs.js') continue;
    if (!source) throw new Error('missing runtime span ' + span);
    const map = symbols[span], names = new Map();
    let offset = 0;
    for (let i = 0; i < map.offsets.length; i += 3) {
      offset += map.offsets[i]; names.set(offset, map.names[map.offsets[i + 2]]);
    }
    const original = node => names.get(node.start) || node.name;
    spans.push({span, minifiedBytes: bytes(source), gzip9Bytes: gzipSync(source, {level: 9}).length});
    walk(parse(source), (node, parent, ancestors) => {
      if (node.type === 'AssignmentExpression' && node.left.type === 'MemberExpression' && node.left.object.name === 'modules' && typeof node.left.property.value === 'string') {
        const text = source.slice(node.start, node.end);
        factories.push({path: node.left.property.value, minifiedBytes: bytes(text), gzip9Bytes: gzipSync(text, {level: 9}).length});
      }
      if (span === 'rapier-editor.js' && functions(node)) {
        const id = functionId(node, parent);
        if (id) {
          const name = original(id), key = functionKey(node, parent, ancestors, original), text = source.slice(node.start, node.end);
          declarations.push({name, key, minifiedBytes: bytes(text), gzip9Bytes: gzipSync(text, {level: 9}).length, origins: origins.get(key) || []});
        }
      }
      if (node.type === 'Literal' && typeof node.value === 'string' && bytes(node.value) >= 64) {
        if (!literals.has(node.value)) literals.set(node.value, []);
        literals.get(node.value).push({span, offset: node.start, minifiedBytes: bytes(source.slice(node.start, node.end))});
      }
      if (node.type === 'ArrayExpression' && table(node)) {
        const value = source.slice(node.start, node.end);
        if (bytes(value) < 64) return;
        if (!tables.has(value)) tables.set(value, []);
        tables.get(value).push({span, offset: node.start, minifiedBytes: bytes(value)});
      }
    });
  }
  const byBytes = (a, b) => b.minifiedBytes - a.minifiedBytes;
  const duplicates = entries => [...entries].filter(([, sites]) => sites.length > 1).map(([value, sites]) => ({value, sites,
    repeatedBytes: sites.slice(1).reduce((sum, site) => sum + site.minifiedBytes, 0)})).sort((a, b) => b.repeatedBytes - a.repeatedBytes);
  return {profile, node: process.version, pageBytes: bytes(html), pageSha256: artifact.sha256, spans, factories: factories.sort(byBytes), functions: declarations.sort(byBytes),
    repeatedLiterals: duplicates(literals), repeatedTables: duplicates(tables)};
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const profile = process.argv[2] || 'full', report = await runtimeSizeMap(profile);
  await mkdir(resolve(root, 'dist/runtime-size-map'), {recursive: true});
  const path = 'dist/runtime-size-map/' + profile + '.json';
  await writeFile(resolve(root, path), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({path, profile, pageBytes: report.pageBytes, spans: report.spans, factories: report.factories.slice(0, 20),
    engineFunctions: report.functions.filter(row => row.origins.length === 1 && row.origins[0].path === 'editor/engine.js').slice(0, 20),
    repeatedLiterals: report.repeatedLiterals.slice(0, 10).map(({value, sites, repeatedBytes}) => ({value: value.slice(0, 100), copies: sites.length, repeatedBytes})),
    repeatedTables: report.repeatedTables.slice(0, 10).map(({value, sites, repeatedBytes}) => ({value: value.slice(0, 100), copies: sites.length, repeatedBytes}))}, null, 2));
}

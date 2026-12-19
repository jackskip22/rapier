// SPDX-License-Identifier: AGPL-3.0-only
import {readFile, readdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {resolve, relative, posix} from 'node:path';
import {pathToFileURL} from 'node:url';
import acorn from '../agent/vendor/acorn.mjs';

const JS = /\.(?:mjs|cjs|js)$/;
const FAMILY = /(?:^|\/)(?:ssimulacra2[^/]*|photo-s2-stream|s2-cells|gpu-s2[^/]*)\.mjs$/;
const OPERATIONS = new Set([
  'ssimulacra2Score', 'ssimulacra2Pair', 'ssimulacra2Dual', 'ssimulacra2Reference',
  'scoreNorms', 'scaleNorm', 'scaleBand', 'scaleBandPair',
  's2Stream', 's2CellSums', 's2CellMap', 's2CellStream',
  'gpuS2Sums', 'gpuS2Cells', 'gpuS2Prepare', 'gpuS2Record', 'gpuS2Decode',
  'gpuS2Pipelines', 'gpuS2CellsPipelines', 's2Interval',
]);
const slash = value => value.replaceAll('\\', '/');
const unique = values => [...new Set(values)].sort();
export const isS2Module = name => FAMILY.test(slash(name).split(/[?#]/)[0]);

function walk(node, visit, parents = []) {
  if (!node || typeof node !== 'object') return;
  if (typeof node.type === 'string') visit(node, parents);
  for (const [key, value] of Object.entries(node)) {
    if (key === 'loc') continue;
    if (Array.isArray(value)) for (const child of value) walk(child, visit, [...parents, node]);
    else if (value && typeof value === 'object') walk(value, visit, [...parents, node]);
  }
}
function stringOf(node) {
  if (node?.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node?.type === 'TemplateLiteral' && node.expressions.length === 0) return node.quasis[0].value.cooked;
  if (node?.type === 'MemberExpression' && !node.computed && node.property.name === 'href' &&
      node.object.type === 'NewExpression' && node.object.callee.name === 'URL')
    return stringOf(node.object.arguments[0]);
  return null;
}
function functionOf(parents) {
  for (let i = parents.length - 1; i >= 0; i--) {
    const node = parents[i];
    if ((node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression') && node.id) return node.id.name;
    if (node.type === 'VariableDeclarator' && /FunctionExpression$/.test(node.init?.type ?? '')) return node.id.name ?? '<function>';
    if (node.type === 'Property' && /FunctionExpression$/.test(node.value?.type ?? ''))
      return node.key.name ?? node.key.value ?? '<method>';
  }
  return '<module>';
}

export function scanJavaScript(source) {
  const tree = acorn.parse(source, {ecmaVersion: 'latest', sourceType: 'module', locations: true, allowHashBang: true});
  const imports = [], unresolved = [], operations = [], references = [];
  walk(tree, (node, parents) => {
    let kind, argument;
    if (node.type === 'ImportDeclaration') { kind = 'import'; argument = node.source; }
    if ((node.type === 'ExportNamedDeclaration' || node.type === 'ExportAllDeclaration') && node.source) { kind = 'export'; argument = node.source; }
    if (node.type === 'ImportExpression') { kind = 'import()'; argument = node.source; }
    if (node.type === 'NewExpression' && node.callee.name === 'URL') { kind = 'URL'; argument = node.arguments[0]; }
    if (node.type === 'CallExpression' && node.callee.name === 'require') { kind = 'require'; argument = node.arguments[0]; }
    if (kind && argument) {
      const specifier = stringOf(argument);
      const item = {kind, line: node.loc.start.line, specifier};
      if (specifier !== null) imports.push(item);
      else if (kind === 'import()' || kind === 'require')
        unresolved.push({...item, expression: source.slice(argument.start, argument.end)});
    }
    if (node.type === 'Identifier' && OPERATIONS.has(node.name))
      operations.push({line: node.loc.start.line, name: node.name, function: functionOf(parents)});
    if (node.type === 'Literal' && typeof node.value === 'string' && OPERATIONS.has(node.value)) {
      const parent = parents.at(-1);
      if (parent?.type === 'Property' && parent.key === node ||
          parent?.type === 'MemberExpression' && parent.property === node)
        operations.push({line: node.loc.start.line, name: node.value, function: functionOf(parents)});
    }
    if (node.type === 'CallExpression') {
      const name = node.callee.type === 'Identifier' ? node.callee.name :
        node.callee.type === 'MemberExpression' ? node.callee.property.name ?? node.callee.property.value : null;
      if (['ssimulacra2', 's2cChannel', 's2cPrep'].includes(name))
        operations.push({line: node.loc.start.line, name, function: functionOf(parents)});
    }
    if (node.type === 'ImportDeclaration') references.push({
      source: node.source.value, line: node.loc.start.line,
      names: node.specifiers.map(item => ({local: item.local.name, imported: item.imported?.name ?? item.imported?.value ??
        (item.type === 'ImportDefaultSpecifier' ? 'default' : '*')})),
    });
  });
  return {imports, unresolved, operations: [...new Map(operations.map(item => [JSON.stringify(item), item])).values()], references};
}

export function liveInputs(outputName, outputs, trail = new Set()) {
  if (trail.has(outputName)) throw new Error('cyclic derivedFrom: ' + outputName);
  const output = outputs[outputName];
  if (!output || !output.inputs || typeof output.inputs !== 'object') throw new Error('missing output provenance: ' + outputName);
  if (output.derivedFrom) {
    const next = new Set(trail); next.add(outputName);
    const parent = liveInputs(output.derivedFrom, outputs, next);
    if (parent.some(path => !Object.hasOwn(output.inputs, path))) throw new Error('derived output lost a source: ' + outputName);
    return parent;
  }
  return Object.entries(output.inputs).filter(([path, data]) => {
    if (!Number.isFinite(data.bytesInOutput) || data.bytesInOutput < 0) throw new Error('missing input byte count: ' + outputName + ': ' + path);
    return data.bytesInOutput > 0;
  }).map(([path]) => path).sort();
}

function exportTargets(value, condition = []) {
  if (typeof value === 'string') return [{condition: condition.join('/'), file: value.replace(/^\.\//, '')}];
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).filter(([key]) => key !== 'types').flatMap(([key, item]) => exportTargets(item, [...condition, key]));
}
export function packageEntries(manifest) {
  const entries = [];
  for (const [name, value] of Object.entries(manifest.exports ?? {}))
    for (const target of exportTargets(value)) if (JS.test(target.file))
      entries.push({name, ...target});
  for (const [name, file] of Object.entries(typeof manifest.bin === 'string' ? {[manifest.name]: manifest.bin} : manifest.bin ?? {}))
    entries.push({name: 'bin:' + name, condition: 'bin', file: file.replace(/^\.\//, '')});
  for (const key of ['main', 'module']) if (typeof manifest[key] === 'string' && JS.test(manifest[key]))
    entries.push({name: key, condition: key, file: manifest[key].replace(/^\.\//, '')});
  for (const [name, file] of Object.entries(manifest.browser && typeof manifest.browser === 'object' ? manifest.browser : {}))
    if (typeof file === 'string' && JS.test(file)) entries.push({name: 'browser:' + name, condition: 'browser-map', file: file.replace(/^\.\//, '')});
  return entries;
}

function localPath(from, specifier) {
  const value = posix.normalize(posix.join(posix.dirname(from), specifier.split(/[?#]/)[0]));
  if (value === '..' || value.startsWith('../') || value.startsWith('/')) throw new Error('import leaves package: ' + from + ': ' + specifier);
  return value;
}
function selfTargets(manifest, specifier) {
  if (specifier !== manifest.name && !specifier.startsWith(manifest.name + '/')) return null;
  const key = specifier === manifest.name ? '.' : './' + specifier.slice(manifest.name.length + 1);
  if (!Object.hasOwn(manifest.exports ?? {}, key)) throw new Error('unknown package self import: ' + specifier);
  return exportTargets(manifest.exports[key]).map(item => item.file).filter(file => JS.test(file));
}

export function inspectArtifactGraph({manifest, sources, outputs, contents = {}}) {
  const scripts = Object.keys(sources).sort(), graph = {}, evidence = {}, errors = [], external = [], computed = [];
  const outputByFile = new Map();
  for (const name of Object.keys(outputs)) {
    const file = 'dist/' + posix.basename(slash(name));
    if (outputByFile.has(file)) errors.push('duplicate output provenance: ' + file);
    else outputByFile.set(file, name);
  }
  for (const file of scripts) {
    const targets = new Set(), inputHits = [], codeHits = [], name = outputByFile.get(file);
    if (name) {
      try {
        const live = liveInputs(name, outputs);
        inputHits.push(...live.filter(isS2Module));
        const recorded = contents[posix.basename(file, '.mjs')];
        if (!Array.isArray(recorded) || JSON.stringify(unique(recorded)) !== JSON.stringify(unique(live)))
          errors.push('sizes/metafile input mismatch: ' + file);
      } catch (error) { errors.push(error.message); }
    } else if (file.startsWith('dist/') && !/\.(?:workerd|edge-light)\.mjs$/.test(file) && file !== 'dist/polyfill-auto.mjs') {
      errors.push('unattributed dist script: ' + file);
    }
    try {
      const scan = scanJavaScript(sources[file]);
      codeHits.push(...scan.operations);
      for (const edge of scan.imports) {
        const spec = edge.specifier;
        if (isS2Module(spec)) inputHits.push(spec);
        if (spec.startsWith('.')) {
          const dest = localPath(file, spec);
          if (JS.test(dest)) {
            if (!Object.hasOwn(sources, dest)) errors.push('missing script: ' + file + ' -> ' + dest);
            else targets.add(dest);
          }
        } else {
          const own = selfTargets(manifest, spec);
          if (own) for (const dest of own) {
            if (!Object.hasOwn(sources, dest)) errors.push('missing self import: ' + file + ' -> ' + dest);
            else targets.add(dest);
          }
          else if (edge.kind !== 'URL' && !spec.startsWith('node:')) external.push({file, ...edge});
        }
      }
      for (const edge of scan.unresolved) {
        computed.push({file, ...edge, treatment: 'all shipped scripts'});
        for (const dest of scripts) targets.add(dest);
      }
    } catch (error) { errors.push(file + ': ' + error.message); }
    graph[file] = [...targets].sort();
    evidence[file] = {inputs: unique(inputHits), operations: codeHits, provenance: name ?? 'copied source or condition wrapper'};
  }
  const entries = packageEntries(manifest);
  if (!entries.length) errors.push('package has no runtime entries');
  function reached(start) {
    const seen = new Set(), paths = new Map([[start, [start]]]), queue = [start];
    while (queue.length) {
      const file = queue.shift();
      if (seen.has(file)) continue;
      seen.add(file);
      for (const next of graph[file] ?? []) {
        if (!paths.has(next)) paths.set(next, [...paths.get(file), next]);
        if (!seen.has(next)) queue.push(next);
      }
    }
    return {files: [...seen].sort(), hits: [...seen].filter(file => evidence[file]?.inputs.length || evidence[file]?.operations.length)
      .map(file => ({file, via: paths.get(file), ...evidence[file]}))};
  }
  const rows = entries.map(entry => {
    if (!Object.hasOwn(sources, entry.file)) errors.push('missing entry: ' + entry.file);
    return {...entry, ...reached(entry.file)};
  });
  const packageHits = scripts.filter(file => evidence[file].inputs.length || evidence[file].operations.length)
    .map(file => ({file, ...evidence[file]}));
  return {scope: 'all shipped JavaScript, package self imports, worker URLs and all runtime export conditions',
    entries: rows, scripts: scripts.length, packageHits, errors: unique(errors), computed, external,
    clean: errors.length === 0 && packageHits.length === 0};
}

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
export async function auditPackage(directory) {
  const root = resolve(directory);
  const [manifest, sizes, meta] = await Promise.all(['package.json', 'sizes.json', 'metafile.json'].map(async file =>
    JSON.parse(await readFile(resolve(root, file), 'utf8'))));
  const files = sizes.distribution?.files;
  if (!files || typeof files !== 'object' || Array.isArray(files)) throw new Error('sizes.json has no shipped file hashes');
  const distribution = hash(JSON.stringify(files));
  if (distribution !== sizes.distribution.sha256 || meta.distributionSha256 !== distribution)
    throw new Error('sizes.json and metafile.json do not name the same distribution');
  const sources = {}, integrityErrors = [];
  for (const [name, expected] of Object.entries(files)) {
    const path = resolve(root, name);
    if (relative(root, path).startsWith('..') || !/^[0-9a-f]{64}$/.test(expected)) throw new Error('invalid shipped file pin: ' + name);
    let bytes;
    try { bytes = await readFile(path); } catch { integrityErrors.push('missing shipped file: ' + name); continue; }
    if (hash(bytes) !== expected) integrityErrors.push('changed shipped file: ' + name);
    if (JS.test(name)) sources[slash(name)] = bytes.toString('utf8');
  }
  async function looseScripts(folder) {
    let entries;
    try { entries = await readdir(resolve(root, folder), {withFileTypes: true}); } catch { return; }
    for (const entry of entries) {
      const name = posix.join(folder, entry.name);
      if (entry.isDirectory()) await looseScripts(name);
      else if (JS.test(name) && !Object.hasOwn(files, name)) integrityErrors.push('unrecorded script: ' + name);
    }
  }
  await looseScripts('dist');
  const report = inspectArtifactGraph({manifest, sources, outputs: meta.outputs ?? {}, contents: sizes.contents ?? {}});
  report.errors = unique([...integrityErrors, ...report.errors]);
  report.clean = report.clean && report.errors.length === 0;
  return {schema: 'as407-built-s2-closure-v1', package: manifest.name, version: manifest.version,
    distributionSha256: distribution, ...report};
}

async function main(args) {
  const assert = args.includes('--assert'), rest = args.filter(arg => arg !== '--assert');
  if (rest.length !== 2 || rest[0] !== '--package')
    throw new Error('usage: node repo/tools/jxl-s2-closure.mjs --package <built-package> [--assert]');
  const report = await auditPackage(rest[1]);
  console.log(JSON.stringify(report, null, 2));
  if (assert && !report.clean) process.exitCode = 1;
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });

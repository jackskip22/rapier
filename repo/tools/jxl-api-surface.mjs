#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
import {readFile, readdir} from 'node:fs/promises';
import {resolve, join, dirname, relative, sep} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const codec = join(repo, 'images/jxl');
const v7 = join(codec, 'v7');
const compare = (a, b) => a.localeCompare(b, 'en');
const sorted = items => [...new Set(items)].sort(compare);
const sortedObject = entries => Object.fromEntries(entries.sort(([a], [b]) => compare(a, b)));
const read = path => readFile(path, 'utf8');
const textAt = path => read(join(codec, path));
const assert = (condition, message) => { if (!condition) throw new Error('JXL surface: ' + message); };

function quoted(text) {
  return [...text.matchAll(/['"]([^'"]+)['"]/g)].map(match => match[1]);
}
function pick(text, pattern, label) {
  const match = pattern.exec(text);
  assert(match, 'cannot read ' + label + '; update the surface reader for this source layout');
  return match[1];
}
function exportedValues(text) {
  const names = [...text.matchAll(/^[ \t]*export\s+(?:declare\s+)?(?:async\s+)?(?:function|class|const|let|var)\s+([A-Za-z_$]\w*)/gm)].map(m => m[1]);
  if (/^[ \t]*export\s+default\b/m.test(text)) names.push('default');
  for (const match of text.matchAll(/^[ \t]*export\s+(?:const|let|var)\s*\{([^}]+)\}/gm)) {
    const bindings = match[1].split(',').map(name => name.trim()).filter(Boolean);
    assert(bindings.every(name => /^[A-Za-z_$]\w*$/.test(name)), 'unhandled exported destructuring binding');
    names.push(...bindings);
  }
  for (const match of text.matchAll(/^[ \t]*export\s*\{([^}]+)\}/gm)) {
    for (const specifier of match[1].split(',')) {
      const parts = specifier.trim().split(/\s+as\s+/);
      names.push(parts[parts.length - 1]);
    }
  }
  assert(!/^[ \t]*export\s+\*(?!\s+as\s+type\b)/m.test(text), 'unhandled star runtime export');
  return sorted(names);
}

async function moduleValues(path) {
  const text = await textAt(path), stars = [...text.matchAll(/^export \* from '\.\/([\w.-]+)';$/gm)].map(match => match[1]);
  const own = exportedValues(text.replace(/^export \* from '[^']+';$/gm, ''));
  const inherited = await Promise.all(stars.map(file => moduleValues(join(dirname(path), file))));
  return sorted([...own, ...inherited.flat().filter(name => name !== 'default')]);
}

async function entries() {
  const build = await read(join(repo, 'tools/jxl7-build.mjs'));
  const version = pick(build, /\bconst version = '(\d+\.\d+\.\d+)'/, 'package version');
  assert(build.includes("for (const name of ONE_FILE) exports['./' + name]"), 'the exports generator changed');
  const oneFile = quoted(pick(build, /\bexport const ONE_FILE\s*=\s*\[([^\]]+)\]/, 'ONE_FILE'));
  const wasmModules = quoted(pick(build, /\bexport const WASM_MODULES\s*=\s*\[([^\]]+)\]/, 'WASM_MODULES'));
  const nodeFiles = quoted(pick(build, /\bexport const NODE_FILES\s*=\s*\[([^\]]+)\]/, 'NODE_FILES'));
  assert(oneFile.includes('rapier') && oneFile.length === new Set(oneFile).size, 'ONE_FILE must include rapier and have unique entries');
  const result = {};
  for (const name of oneFile) {
    const key = './' + name;
    const runtime = './dist/' + name + '.mjs', types = './types/' + name + '.d.mts';
    const values = await moduleValues('v7/' + name + '.mjs'), declaredValues = exportedValues(await textAt('v7/' + name + '.d.mts'));
    assert(JSON.stringify(values) === JSON.stringify(declaredValues), key + ' runtime exports disagree with its declaration: ' + JSON.stringify({values, declaredValues}));
    const conditions = sorted([...(wasmModules.includes(name) ? ['edge-light', 'workerd'] : []), ...(nodeFiles.includes(name) ? ['node'] : [])]);
    result[key] = {runtime, types, values, declaredValues, ...(conditions.length && {conditions})};
  }
  const fromCodec = new Set([...build.matchAll(/await oneFile\('([a-z-]+)', '\1\.mjs', codec\)/g)].map(match => match[1]));
  for (const [, key, name] of build.matchAll(/exports\['(\.\/[a-z-]+(?:\/[a-z-]+)*)'\]\s*=\s*\{types: '\.\/types\/([a-z-]+)\.d\.mts', import: '\.\/dist\/\2\.mjs'\}/g)) {
    const values = await moduleValues((fromCodec.has(name) ? '' : 'v7/') + name + '.mjs'), declaredValues = exportedValues(await textAt('v7/' + name + '.d.mts'));
    if (fromCodec.has(name)) assert(declaredValues.every(value => values.includes(value)), key + ' declares an export it does not have: ' + JSON.stringify({values, declaredValues}));
    else assert(JSON.stringify(values) === JSON.stringify(declaredValues), key + ' runtime exports disagree with its declaration: ' + JSON.stringify({values, declaredValues}));
    result[key] = {runtime: './dist/' + name + '.mjs', types: './types/' + name + '.d.mts', values: fromCodec.has(name) ? declaredValues : values, declaredValues};
  }
  for (const [, key, types, browser, runtime] of build.matchAll(/exports\['(\.\/[a-z-]+(?:\/[a-z-]+)*)'\]\s*=\s*\{types: '(\.\/examples\/[\w./-]+\.d\.(?:mts|ts))', (?:browser: '(\.\/examples\/[\w./-]+\.(?:mjs|js))', )?import: '(\.\/examples\/[\w./-]+\.(?:mjs|js))'\}/g)) {
    const values = await moduleValues('v7' + runtime.slice(1)), declaredValues = exportedValues(await textAt('v7' + types.slice(1)));
    assert(JSON.stringify(values) === JSON.stringify(declaredValues), key + ' runtime exports disagree with its declaration: ' + JSON.stringify({values, declaredValues}));
    result[key] = {runtime, types, values, declaredValues, ...(browser && {browser})};
  }
  for (const [, key, types] of build.matchAll(/exports\['(\.\/[a-z-]+(?:\/[a-z-]+)*)'\]\s*=\s*\{types: '(\.\/examples\/[\w./-]+\.d\.(?:mts|ts))'\}/g)) {
    await textAt('v7' + types.slice(1));
    result[key] = {types, values: [], declaredValues: [], typeOnly: true};
  }
  const extra = [...build.matchAll(/exports\['([^']+)'\]\s*=\s*'([^']+)'/g)];
  assert(extra.length === 1 && extra[0][1] === './package.json', 'only package.json is exported beside the modules');
  result['./package.json'] = {runtime: './package.json', values: []};
  return {version, packageExports: sortedObject(Object.entries(result))};
}

export function encodeOptionsBody(source) {
  assert(/export type EncodeOptions = StillEncoding;/.test(source) &&
    /type StillEncoding = EncodingExecution & \(PixelEncoding \| MeasuredEncoding\);/.test(source) &&
    /type EncodingExecution =[^\n{]*\{[^}]*effort\?: Effort;/.test(source),
  'EncodeOptions composition changed');
  return ['EncodingExecution', 'PixelEncoding'].map(alias => '{' + pick(source,
    new RegExp(`\\btype ${alias} =[^\\n{]*\\{([^}]+)\\}`), alias) + '}').join('\n');
}

export function editOptionFields(source) {
  source = source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '');
  const edits = pick(source, /\btype Edits = (\{[^}]+\}\s*&\s*Pick<ReframeOptions, [^>]+>);/, 'edit fields');
  const framing = pick(edits, /Pick<ReframeOptions, ([^>]+)>/, 'edit framing fields');
  const editChanges = pick(source, /export type EditChanges = ([\s\S]*?);\n/, 'EditChanges');
  const namedFields = text => [...text.matchAll(/\b([A-Za-z_$]\w*)\??\s*:/g)].map(match => match[1]);
  return union(quoted(framing), namedFields(edits), namedFields(editChanges));
}

async function declarations(packageExports) {
  const examples = new Map(Object.values(packageExports).filter(entry => entry.types?.startsWith('./examples/'))
    .map(entry => [resolve(v7, entry.types), entry.types.slice(2)]));
  const files = [...(await readdir(v7)).filter(name => name.endsWith('.d.mts')).sort(compare).map(name => join(v7, name)), ...examples.keys()];
  const seen = new Set(), all = {};
  for (let at = 0; at < files.length; at++) {
    const file = files[at];
    if (seen.has(file)) continue;
    seen.add(file);
    assert(file.startsWith(codec + sep), 'type import escapes codec: ' + file);
    const source = await read(file);
    const inner = relative(v7, file);
    const staged = examples.get(file) ?? (inner.startsWith('..') ? 'types/codec/' + relative(codec, file) : 'types/' + inner).split(sep).join('/');
    all[staged] = source;
    for (const match of source.matchAll(/\bfrom\s+['"](\.{1,2}\/[^'"]+\.mjs)['"]/g)) {
      const dependency = resolve(dirname(file), match[1].replace(/\.mjs$/, '.d.mts'));
      assert(dependency.startsWith(codec + sep), 'type import escapes codec: ' + match[1]);
      if (!seen.has(dependency) && !files.includes(dependency)) files.push(dependency);
    }
  }
  const typeOptions = {};
  for (const [path, original] of Object.entries(all)) {
    const source = original.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '');
    const blocks = [...source.matchAll(/\b(?:export\s+)?(?:interface|type)\s+([A-Za-z_$]\w*)\b/g)];
    for (let at = 0; at < blocks.length; at++) {
      const name = blocks[at][1];
      if (!/(?:Options|Config|Bounds|Limits|Target|Description)$/.test(name)) continue;
      let body = source.slice(blocks[at].index, blocks[at + 1]?.index ?? source.length);
      if (path === 'types/types.d.mts' && name === 'EncodeOptions') {
        body = encodeOptionsBody(source);
      }
      const keys = sorted([...body.matchAll(/(?:^|[;{]\s*|\n)\s*(?:readonly\s+)?([A-Za-z_$]\w*)\??\s*:/gm)].map(match => match[1]));
      typeOptions[path + '#' + name] = keys;
    }
  }
  return {typeFiles: Object.keys(all).sort(compare), typeOptions: sortedObject(Object.entries(typeOptions)), all};
}
function equalFields(actual, expected, label) {
  assert(JSON.stringify(sorted(actual)) === JSON.stringify(sorted(expected)),
    label + ' runtime/type options disagree: ' + JSON.stringify({runtime: sorted(actual), types: sorted(expected)}));
}
function currentFields(types, file, name) {
  const key = file + '#' + name;
  assert(Object.hasOwn(types, key), 'missing option type ' + key);
  return types[key];
}
function union(...arrays) { return sorted(arrays.flat()); }
async function optionSurface(typeOptions) {
  const tables = await import(pathToFileURL(join(v7, 'options-table.mjs')).href);
  const keysOf = name => { assert(tables[name] && typeof tables[name] === 'object', 'cannot read ' + name + ' in v7/options-table.mjs'); return sorted(Object.keys(tables[name])); };
  const maxError = tables.MAX_ERROR_RULE;
  assert(Array.isArray(maxError) && maxError[1]?.[0] === 0 && maxError[1]?.[1] === 8, 'capture maxError is no longer 0-8');
  const [common, jpeg, client, author, formatDeclaration, typesDeclaration, metadataDeclaration, inspect, metadata] =
    await Promise.all(['v7/encode-options.mjs', 'v7/jpeg.mjs', 'v7/client-base.mjs',
      'v7/author.mjs', 'v7/format.d.mts', 'v7/types.d.mts', 'v7/metadata.d.mts', 'v7/inspect.mjs', 'v7/metadata.mjs'].map(textAt));
  const list = (text, regex, label) => sorted(quoted(pick(text, regex, label)));
  const readme = await textAt('v7/README.md');
  const declaredKinds = sorted([...formatDeclaration.matchAll(/kind: ([^;}]+)/g)].flatMap(match => quoted(match[1])));
  const readmeList = readme.match(/`format\(request\)` authors JPEG XL's own structures, named by `kind`: ([\s\S]*?), each\s+with/);
  if (readmeList) {
    const readmeKinds = sorted(quoted(readmeList[1]));
    assert(JSON.stringify(readmeKinds) === JSON.stringify(declaredKinds), 'README format kinds disagree with format.d.mts: ' + JSON.stringify({readmeKinds, declaredKinds}));
  }
  assert(common.includes('admitTable(options, ENCODE_TABLE,'), 'encode no longer admits ENCODE_TABLE');
  const raw = sorted([...keysOf('ENCODE_TABLE').filter(key => key !== 'features'), 'firstRegion']);
  assert((await textAt('v7/capture-options.mjs')).includes('admitTable(options, CAPTURE_TABLE,'), 'capture no longer admits CAPTURE_TABLE');
  const allowed = [keysOf('CAPTURE_TABLE').filter(key => key !== 'features')];
  const inside = name => jpeg.slice(jpeg.indexOf('function ' + name + '('));
  allowed.push(list(inside('recompressHere'), /admitKeys\(settings, \[([^\]]+)\]\)/, 'JPEG keys'));
  const restore = list(inside('restoreHere'), /admitKeys\(settings, \[([^\]]+)\]\)/, 'restore keys');
  const config = keysOf('CODEC_CONFIG_TABLE');
  equalFields(list(client, /!\[([^\]]+)\]\.includes\(key\)/, 'encoder config keys'), config, 'client-base and CODEC_CONFIG_TABLE');
  assert((await textAt('v7/helper-reservation.mjs')).includes('HELPER_TABLE'), 'helpers no longer admit HELPER_TABLE');
  const helpers = keysOf('HELPER_TABLE');
  const sourceKinds = sorted([...author.matchAll(/case '([a-z][a-z-]*)':/g)].map(match => match[1]));
  equalFields(sourceKinds, declaredKinds, 'format kinds');

  const t = (file, name) => currentFields(typeOptions, file, name);
  const v = name => t('types/types.d.mts', name);
  const c = (file, name) => t('types/codec/' + file + '.d.mts', name);
  equalFields(raw, union(v('JobOptions'), v('EncodeOptions')), 'encode');
  const editSource = await textAt('v7/edit-changes.mjs');
  const editKeys = union(...['METADATA', 'FRAMING', 'BOUNDS'].map(name => list(editSource, new RegExp(`export const ${name} = \\[([^\\]]+)\\]`), name)));
  equalFields(editKeys, editOptionFields(typesDeclaration), 'edit');
  equalFields(list(await textAt('v7/describe.mjs'), /export const DESCRIPTION = \[([^\]]+)\]/, 'image description'), v('SampleDescription'), 'image description');
  equalFields(allowed[0], union(v('CaptureOptions'), v('JobOptions')), 'capture');
  equalFields(allowed[1], union(v('JPEGOptions'), v('JobOptions'), t('types/jpeg.d.mts', 'RecompressOptions')), 'JPEG recompression');
  equalFields(restore, v('JobOptions'), 'JPEG restore');
  equalFields(config, v('CodecConfig').filter(name => name !== 'count' && name !== 'memoryBytes'), 'encoder config');
  equalFields(helpers, v('CodecConfig').filter(name => name === 'count' || name === 'memoryBytes'), 'helper config');

  const inspectFields = quoted(pick(typesDeclaration, /export type InspectOptions = Pick<CoreDecodeOptions,\s*([^>]+)>/, 'InspectOptions'));
  assert(inspect.includes('maxBoxes') && inspect.includes('maxInputBytes'), 'inspect runtime bounds changed');
  for (const key of ['maxBoxes', 'maxInputBytes']) assert(inspectFields.includes(key), 'InspectOptions omits ' + key);
  const container = await textAt('v7/container.mjs');
  assert(container.includes('copy.maxBoxes') && container.includes('settings.maxBytes'), 'container runtime bounds changed');
  assert(/export type EditChanges = [\s\S]*?maxInputBytes\?: number; maxBoxes\?: number/.test(typesDeclaration), 'EditChanges omits runtime container bounds');
  assert(['header', 'inspect', 'edit', 'stream'].every(name => new RegExp(`export function ${name}\\(`).test(metadataDeclaration)) && !/function (read|write|repack)\(/.test(metadataDeclaration), 'rapier-jxl/metadata declares other than header, inspect, edit and stream');
  assert(c('container-advanced', 'ContainerBounds').includes('maxBoxes'), 'ContainerBounds omits runtime maxBoxes');

  const formatOptions = union(v('JobOptions'), t('types/format.d.mts', 'FormatOptions'),
    ...[['channels','ChannelOptions'],['layers','LayerOptions'],['patches','PatchOptions'],['patches','PatchCompositionOptions'],
      ['splines','SplineOptions'],['graphics','GraphicsOptions'],['hybrid','HybridOptions'],['delta-palette','DeltaPaletteOptions'],
      ['photo-advanced','AdvancedPhotoOptions'],['icc','ProfileOptions'],['animation-atlas','AnimationAtlasOptions']]
      .map(([file, name]) => c(file, name)));
  const fidelity = sorted(['exact', 'quality', ...[...pick(typesDeclaration, /export type MeasuredFidelity = ([^;]+);/, 'MeasuredFidelity')
    .matchAll(/Sole<'(\w+)'>/g)].map(match => match[1])]);
  const internals = quoted(pick(typesDeclaration, /type DecodeInternals = ([^;]+);/, 'DecodeInternals'));
  const decodeVocabulary = union(v('JobOptions'), c('decode', 'DecodeOptions'), c('decode', 'DecodeLimits')).filter(name => !internals.includes(name));
  const decodeSource = await textAt('v7/decode.mjs'), limitSource = await textAt('v7/decode-limits.mjs');
  assert(decodeSource.includes('admitTable(given, DECODE_TABLE,'), 'decode no longer admits DECODE_TABLE');
  const decodeRuntime = keysOf('DECODE_TABLE');
  const publicLimits = list(limitSource, /export const PUBLIC_DECODE_LIMITS = \[([^\]]+)\]/, 'public decode limits');
  assert(publicLimits.every(key => decodeRuntime.includes(key)), 'a public decode limit is not in DECODE_TABLE');
  equalFields(decodeRuntime, decodeVocabulary, 'decode');
  const result = {
    'encode': raw,
    'encode.fidelity': fidelity,
    'capture': allowed[0],
    'capture-complete.fidelity': ['exact', 'maxError', 'quality'],
    'jpeg.recompress': allowed[1],
    'jpeg.restore': restore,
    'codec.config': config,
    'codec.helpers': helpers,
    'decode': decodeVocabulary,
    'inspect': sorted(inspectFields),
    'edit': editKeys,
    'inspect.details': ['layout', 'metadata'],
    'metadata.stream': union(c('container-stream', 'ContainerOptions'), c('container-stream', 'ContainerStreamOptions')),
    'format': formatOptions,
    'format.kinds': sourceKinds,
  };
  return sortedObject(Object.entries(result));
}

async function errorCodes() {
  const declaration = await read(join(v7, 'types.d.mts')), runtime = await read(join(v7, 'primitives.mjs'));
  const typed = sorted([...pick(declaration, /export type ErrorCode =([^;]+);/, 'ErrorCode').matchAll(/'(JXL_[A-Z0-9_]+)'/g)].map(match => match[1]));
  const allowed = sorted([...pick(runtime, /const DECLARED = new Set\(\[([^\]]+)\]\)/, 'declared codes').matchAll(/'(JXL_[A-Z0-9_]+)'/g)].map(match => match[1]));
  equalFields(allowed, typed, 'error codes');
  return typed;
}

async function surface() {
  const packageSurface = await entries();
  const [typeSurface, codes] = await Promise.all([declarations(packageSurface.packageExports), errorCodes()]);
  return {
    schema: 1, version: packageSurface.version,
    packageExports: packageSurface.packageExports,
    options: await optionSurface(typeSurface.typeOptions),
    typeFiles: typeSurface.typeFiles,
    typeOptions: typeSurface.typeOptions,
    errorCodes: codes,
  };
}

function removed(previous, current, location = '') {
  if (location === '.version') return [];
  if (Array.isArray(previous)) {
    if (!Array.isArray(current)) return [location + ' is no longer an array'];
    return previous.filter(item => !current.some(candidate => JSON.stringify(candidate) === JSON.stringify(item)))
      .map(item => location + ': removed ' + JSON.stringify(item));
  }
  if (previous && typeof previous === 'object') {
    if (!current || typeof current !== 'object' || Array.isArray(current)) return [location + ' is no longer an object'];
    return Object.entries(previous).flatMap(([key, value]) => Object.hasOwn(current, key)
      ? removed(value, current[key], location + '.' + key) : [location + '.' + key + ' removed']);
  }
  return previous === current ? [] : [location + ': renamed or changed from ' + JSON.stringify(previous) + ' to ' + JSON.stringify(current)];
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.length !== 0 && !(args.length === 2 && args[0] === '--check')) {
    console.error('Usage: node repo/tools/jxl-api-surface.mjs [--check repo/images/jxl/v7/api-surface.json]');
    process.exitCode = 2;
  } else {
    const actual = await surface();
    process.stdout.write(JSON.stringify(actual, null, 2) + '\n');
    if (args.length) {
      const previous = JSON.parse(await read(resolve(args[1])));
      assert(previous.schema === 1, 'unknown saved surface schema');
      const removals = removed(previous, actual);
      if (removals.length) {
        console.error('Breaking rapier-jxl API changes:\n' + removals.map(item => ' - ' + item).join('\n'));
        process.exitCode = 1;
      }
    }
  }
}


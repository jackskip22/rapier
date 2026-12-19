// SPDX-License-Identifier: AGPL-3.0-only
import {createHash} from 'node:crypto';
import acorn from '../agent/vendor/acorn.mjs';
import {parseModuleAst} from './jxl-parse-cache.mjs';
import {storedWasmByte, wasmBytes} from '../images/jxl/wasm-text.mjs';

const FAMILIES = [
  ['XYB colour transform', [['photo-xyb.mjs', ['fillFastBlock', 'xybPlanes']], ['capture-xyb.mjs', ['fillFastBlock', 'captureXYBSteps']]]],
  ['photo coefficient frame writer', [['vardct.mjs', ['varDCTSteps']], ['capture-vardct.mjs', ['writeCaptureVarDCT']]]],
  ['photo coefficient prefix writer', [['entropy.mjs', ['buildTokenCoding']], ['capture-prefix.mjs', ['buildCaptureTokenCoding']]]],
];

const ANCHORS = [
  ['colour transform', 'photo-xyb.mjs', ['seedRoot', 'cubeRoot', 'cubeRootFast', 'fillFastBlock', 'xybPlanes']],
  ['DCT', 'photo-dct.mjs', ['COSINES', 'dctChannel', 'transformDCT8', 'transformDCT8Blocks', 'dct8Butterfly', 'transformDCT8BlocksFast']],
  ['IDCT', 'reconstruct.mjs', ['inverseBasis', 'rcBlockIdct', 'rcXybPlanes']],
  ['IDCT', 'reconstruct-dct8.mjs', ['inverseBasis', 'reconstructDCT8Planes']],
  ['quantization tables', 'photo-dct.mjs', ['QUANT_SHAPE', 'regionTable', 'REGION_TABLE', 'RGB_TABLE']],
  ['quantization tables', 'photo-xyb.mjs', ['fastV6Tables', 'gabTables']],
  ['quantization tables', 'quantization-defaults.mjs', ['QUANT_PARAM_LIBRARY']],
  ['coefficient orders', 'dct8-contexts.mjs', ['SCAN', 'DCT8_DENSITY']],
  ['coefficient orders', 'vardct.mjs', ['ORDER_OF']],
  ['coefficient orders', 'coefficient-layout.mjs', ['ORDER_STRATEGY_BUCKETS', 'naturalOrder', 'naturalOrderLower', 'naturalOrderUpper']],
  ['coefficient orders', 'coefficient-orders.mjs', ['ORDER_STRATEGY_BUCKETS']],
  ['coefficient orders', 'vardct-strategies.mjs', ['naturalOrder']],
  ['photo coefficient entropy writer', 'vardct.mjs', ['varDCTSteps', 'strategyGroup']],
  ['photo coefficient entropy writer', 'entropy.mjs', ['buildTokenCoding', 'prefixGroupWriter', 'clusterTokenCounts']],
  ['quality scorer', 's2-cells.mjs', ['channelSums']],
  ['quality scorer', 'ssimulacra2-reference.mjs', ['ssimulacra2Reference']],
  ['quality scorer', 'ssimulacra2.mjs', ['ssimulacra2']],
];
const PHOTO_EXPORTS = new Set(['dct', 'ycbcrTile', 'ycbcrRegion', 'ycbcrQuant', 'xybTile', 'quantTile', 'rgbTile', 'rgbQuant', 'acGroup',
  'sgFill', 'xybRows', 'fgXyb', 'fgTiles', 'vbDct', 'vbQuant', 'gabTiles']);
const PARSE = {ecmaVersion: 'latest', sourceType: 'module'};
const sha = value => createHash('sha256').update(value).digest('hex');
const sourceIs = (source, file) => source.replaceAll('\\', '/').endsWith('/images/jxl/' + file);

function sourceSyntax(source, path) {
  if (!/^<define:[\w.$]+>$/.test(path)) return acorn.parse(source, PARSE);
  try { JSON.parse(source); }
  catch (cause) { throw new Error('Photo ownership needs JSON for a synthetic define: ' + path, {cause}); }
  return acorn.parseExpressionAt(source, 0, PARSE);
}

function visit(node, fn) {
  if (!node || typeof node.type !== 'string') return;
  if (fn(node) === false) return;
  for (const k in node) {
    if (k === 'type' || k === 'start' || k === 'end' || k === 'loc' || k === 'range' || k === 'raw') continue;
    const v = node[k];
    if (!v || typeof v !== 'object') continue;
    if (Array.isArray(v)) { for (let i = 0; i < v.length; i++) { const c = v[i]; if (c && typeof c.type === 'string') visit(c, fn); } }
    else if (typeof v.type === 'string') visit(v, fn);
  }
}
const bodyOf = node => node.type === 'VariableDeclarator' ? node.init : node;
const nameOf = node => node.id?.type === 'Identifier' ? node.id.name : null;

function fingerprint(node) {
  const names = new Map();
  const binding = name => { if (!names.has(name)) names.set(name, names.size); return names.get(name); };
  function normalize(n, parent, key) {
    if (!n || typeof n !== 'object') return typeof n === 'bigint' ? String(n) : n;
    if (Array.isArray(n)) return n.map(value => normalize(value));
    const property = parent && !parent.computed && (parent.type === 'MemberExpression' && key === 'property' || parent.type === 'Property' && key === 'key');
    if (property && ['Identifier', 'Literal'].includes(n.type)) return ['property', n.name ?? String(n.value)];
    if (n.type === 'Identifier') return ['binding', binding(n.name)];
    if (n.type === 'Literal') return ['literal', n.regex ? [n.regex.pattern, n.regex.flags] : normalize(n.value)];
    const out = {};
    for (const k of Object.keys(n).sort()) {
      if (['start', 'end', 'loc', 'range', 'raw'].includes(k) || k === 'id' && /Function/.test(n.type)) continue;
      out[k] = normalize(n[k], n, k);
    }
    return out;
  }
  return sha(JSON.stringify(normalize(node)));
}

const B64_LUT = (() => {
  const t = new Int8Array(128).fill(-1), s = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < s.length; i++) t[s.charCodeAt(i)] = i;
  return t;
})();
function mappedOffsets(map) {
  if (map.version !== 3 || !Array.isArray(map.sources) || !Array.isArray(map.sourcesContent) ||
      map.sources.length !== map.sourcesContent.length || typeof map.mappings !== 'string') throw new Error('Photo ownership needs the build source map.');
  const starts = map.sourcesContent.map(source => {
    if (typeof source !== 'string') throw new Error('Photo ownership needs source content.');
    const lines = [0]; for (let i = 0; i < source.length; i++) if (source.charCodeAt(i) === 10) lines.push(i + 1); return lines;
  });
  const points = map.sources.map(() => []), m = map.mappings, len = m.length, v = [0, 0, 0, 0, 0];
  let source = 0, line = 0, column = 0, i = 0;
  while (i < len) {
    const ch = m.charCodeAt(i);
    if (ch === 59 || ch === 44) { i++; continue; }
    let count = 0, value = 0, shift = 0;
    while (i < len) {
      const c = m.charCodeAt(i);
      if (c === 59 || c === 44) break;
      i++;
      const digit = c < 128 ? B64_LUT[c] : -1;
      if (digit < 0 || shift > 30) throw new Error('Invalid photo source-map VLQ.');
      value += (digit & 31) * (shift < 30 ? (1 << shift) : 2 ** shift);
      if (digit & 32) shift += 5;
      else { if (count < 5) v[count] = value & 1 ? -Math.floor(value / 2) : Math.floor(value / 2); count++; value = shift = 0; }
    }
    if (shift || (count !== 1 && count !== 4 && count !== 5)) throw new Error('Invalid photo source-map segment.');
    if (count === 1) continue;
    source += v[1]; line += v[2]; column += v[3];
    if (!starts[source] || starts[source][line] === undefined || column < 0) throw new Error('Invalid photo source-map position.');
    points[source].push(starts[source][line] + column);
  }
  return points.map(list => [...new Set(list)].sort((a, b) => a - b));
}
function mapped(points, node) {
  let lo = 0, hi = points.length;
  while (lo < hi) { const mid = lo + hi >> 1; if (points[mid] < node.start) lo = mid + 1; else hi = mid; }
  return points[lo] < node.end;
}

const sourceDeclCache = new Map();
function parsedDeclarations(source, path) {
  const key = /^<define:[\w.$]+>$/.test(path) ? path + '\0' + source : source;
  let list = sourceDeclCache.get(key);
  if (!list) {
    list = [];
    visit(sourceSyntax(source, path), node => {
      if (!(node.type === 'FunctionDeclaration' || node.type === 'VariableDeclarator') || !nameOf(node)) return;
      const body = bodyOf(node); if (!body) return;
      list.push({name: nameOf(node), node, body, fingerprint: fingerprint(body)});
    });
    sourceDeclCache.set(key, list);
  }
  return list;
}
function declarations(map) {
  const offsets = mappedOffsets(map), all = [], sources = [];
  map.sourcesContent.forEach((source, index) => {
    const entries = [], path = map.sources[index], pts = offsets[index];
    for (const item of parsedDeclarations(source, path)) {
      if (!mapped(pts, item.body)) continue;
      const entry = {source: path, ...item};
      entries.push(entry); all.push(entry);
    }
    sources.push({path, entries});
  });
  return {all, sources};
}

export function photoKernelInventory(code) {
  const modules = [];
  const string = node => node.type === 'Literal' && typeof node.value === 'string' ? node.value
    : node.type === 'TemplateLiteral' && !node.expressions.length ? node.quasis[0].value.cooked
    : node.type === 'BinaryExpression' && node.operator === '+' && string(node.left) !== null && string(node.right) !== null
      ? string(node.left) + string(node.right) : null;
  visit(parseModuleAst(code), node => {
    if (node.type === 'Literal' ? (typeof node.value !== 'string' || node.value.length <= 8)
      : node.type === 'TemplateLiteral' ? (node.expressions.length > 0 || node.quasis[0].value.cooked.length <= 8)
      : (node.type !== 'BinaryExpression' || node.operator !== '+')) return;
    const text = string(node); if (text === null || text.length <= 8) return;
    let bytes;
    const tag = text.charCodeAt(0), key = tag & 127, header = [0x61, 0x73, 0x6d, 1, 0, 0, 0];
    if (text.startsWith('\0asm\x01\0\0\0')) bytes = Uint8Array.from(text, c => c.charCodeAt(0));
    else if (text.length > 8 && tag <= 255 && key >= 32 && key < 127 &&
      header.every((b, i) => (text.charCodeAt(i + 1) ^ key) === storedWasmByte(b))) bytes = wasmBytes(text);
    else if (text.startsWith('AGFzbQEAAA')) bytes = Buffer.from(text, 'base64');
    else return;
    if (bytes.length <= 64) return;
    let exports;
    try { exports = WebAssembly.Module.exports(new WebAssembly.Module(bytes)).filter(e => e.kind === 'function').map(e => e.name).sort(); }
    catch (cause) { throw new Error('A shipped WebAssembly literal is invalid.', {cause}); }
    modules.push({sha256: sha(bytes), bytes: bytes.length, at: node.start, exports,
      photo: exports.filter(name => PHOTO_EXPORTS.has(name)), scorer: exports.includes('s2Score') || exports.includes('s2cChannel')});
    return false;
  });
  return modules;
}

const thinWrapper = body => body?.type === 'ArrowFunctionExpression' && body.expression && body.body.type === 'CallExpression' &&
  body.body.callee.type === 'Identifier' && body.body.callee.name === 'complete' && body.body.arguments.length === 1 &&
  body.body.arguments[0].type === 'CallExpression';
export function inspectPhotoOwners(code, map) {
  const {all, sources} = declarations(map), violations = [], owners = {};
  const where = entry => entry.source + '#' + entry.name;
  for (const [algorithm, alternatives] of FAMILIES) {
    const found = alternatives.flatMap(([file, names]) => sources.filter(source => sourceIs(source.path, file))
      .flatMap(source => source.entries.some(entry => names.includes(entry.name)) ? [source.path] : []));
    owners[algorithm] = [...new Set(found)];
    if (owners[algorithm].length > 1) violations.push({algorithm, owners: owners[algorithm]});
  }
  const fingerprints = new Map();
  for (const [algorithm, file, names] of ANCHORS) for (const source of sources.filter(source => sourceIs(source.path, file)))
    for (const entry of source.entries.filter(entry => names.includes(entry.name) && !thinWrapper(entry.body))) {
      const prior = fingerprints.get(entry.fingerprint);
      if (prior) prior.algorithms.add(algorithm);
      else fingerprints.set(entry.fingerprint, {algorithms: new Set([algorithm]), entry});
    }
  for (const [hash, {algorithms}] of fingerprints) {
    const copies = all.filter(entry => entry.fingerprint === hash);
    if (copies.length > 1) violations.push({algorithm: [...algorithms].join(', '), copies: copies.map(where)});
  }
  const kernels = photoKernelInventory(code), photo = kernels.filter(module => module.photo.length);
  owners['photo Wasm kernel'] = photo.map(module => module.sha256);
  violations.push(...kernelViolations(kernels));
  const scorers = sources.filter(source => sourceIs(source.path, 's2-cells.mjs') && source.entries.some(entry => entry.name === 'channelSums')).map(source => source.path);
  scorers.push(...kernels.filter(module => module.scorer).map(module => 'wasm:' + module.sha256));
  owners['quality scorer'] = scorers;
  if (scorers.length > 1) violations.push({algorithm: 'quality scorer', owners: scorers});
  return {pass: violations.length === 0, owners, kernels, violations};
}

function kernelViolations(kernels) {
  const violations = [], photo = kernels.filter(module => module.photo.length), seen = new Map();
  if (photo.length > 1) violations.push({algorithm: 'photo Wasm kernel blob', owners: photo.map(module => ({sha256: module.sha256, bytes: module.bytes, exports: module.photo}))});
  for (const module of kernels) {
    if (seen.has(module.sha256)) violations.push({algorithm: 'Wasm kernel blob', sha256: module.sha256, occurrences: [seen.get(module.sha256), module.at]});
    seen.set(module.sha256, module.at);
  }
  return violations;
}
function assertReport(report, file) {
  if (!report.pass) throw Object.assign(new Error(file + ' contains duplicate photo algorithms: ' +
    report.violations.map(v => v.algorithm + ' (' + (v.copies || v.owners || [v.sha256]).map(x => typeof x === 'string' ? x : x.sha256).join(', ') + ')').join('; ')), {report});
  return report;
}
export function assertPhotoOwners(code, map, file = 'JPEG XL file') {
  return assertReport(inspectPhotoOwners(code, map), file);
}
export function assertPhotoKernels(code, file = 'JPEG XL file') {
  const kernels = photoKernelInventory(code), violations = kernelViolations(kernels);
  return assertReport({pass: !violations.length, kernels, violations}, file);
}

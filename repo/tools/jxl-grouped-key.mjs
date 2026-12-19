// SPDX-License-Identifier: MIT
import {brotliCompressSync, constants, gzipSync} from 'node:zlib';
import acorn from '../agent/vendor/acorn.mjs';
import {parseModuleAst} from './jxl-parse-cache.mjs';
import {wasmBytes} from '../images/jxl/wasm-text.mjs';
import {S2_FUSED} from '../images/jxl/ssimulacra2-fused-bytes.mjs';

const parse = {ecmaVersion: 'latest', sourceType: 'module'};
const header = [0, 97, 115, 109, 1, 0, 0, 0];
const commonKey = 62;
const brotli = text => brotliCompressSync(text, {params: {[constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT}}).length;
const gzip = text => gzipSync(text, {level: 9}).length;

function grouped(text) {
  if (typeof text !== 'string' || text.length < header.length) return false;
  const tag = text.charCodeAt(0), key = tag & 127;
  return tag >= 128 && tag <= 255 && key >= 32 && key <= 126 &&
    header.slice(1).every((byte, i) => (text.charCodeAt(i + 1) ^ key) === byte);
}

export function entryGroupedStores(map) {
  const stores = new Set();
  for (const [i, path] of map.sources.entries()) {
    if (!/(?:^|\/)images\/jxl\/[^/]+-bytes\.mjs$/.test(path.replaceAll('\\', '/'))) continue;
    for (const node of acorn.parse(map.sourcesContent[i], parse).body) {
      for (const binding of node.declaration?.declarations ?? []) {
        const value = binding.init?.value;
        if (grouped(value)) stores.add(value);
      }
    }
  }
  return stores;
}

function byteOffsets(literal) {
  const offsets = [1];
  for (let i = 1; i < literal.length - 1;) {
    const char = literal[i++];
    if (char === '\\') {
      const escape = literal[i++];
      if (escape === 'x') i += 2;
      if (escape === 'u') i = literal[i] === '{' ? literal.indexOf('}', i) + 1 : i + 4;
      if (escape === '\r' && literal[i] === '\n') i++;
      if (escape === '\n' || escape === '\r') continue;
    } else if (char === '\r' && literal[i] === '\n') i++;
    offsets.push(i);
  }
  return offsets;
}

function movedOffset(edits, offset) {
  let delta = 0;
  for (const edit of edits) {
    if (offset <= edit.start) break;
    if (offset < edit.end) {
      edit.oldOffsets ??= byteOffsets(edit.original);
      edit.newOffsets ??= byteOffsets(edit.spelling);
      if (edit.oldOffsets.length !== edit.newOffsets.length) throw Error('Grouped Wasm map changed its stored byte count.');
      const rel = offset - edit.start;
      let lo = 0, hi = edit.oldOffsets.length;
      while (lo + 1 < hi) { const mid = (lo + hi) >>> 1; if (edit.oldOffsets[mid] <= rel) lo = mid; else hi = mid; }
      return edit.start + delta + edit.newOffsets[lo];
    }
    delta += edit.spelling.length - (edit.end - edit.start);
  }
  return offset + delta;
}

function groupedLiterals(code) {
  const found = [];
  function visit(node, parent) {
    if (!node || typeof node.type !== 'string') return;
    const template = node.type === 'TemplateLiteral';
    const value = template ? node.quasis[0].value.cooked : node.type === 'Literal' ? node.value : null;
    if (grouped(value)) {
      const unsafe = template && (node.expressions.length || parent?.type === 'TaggedTemplateExpression') ||
        parent?.type === 'ExpressionStatement' && parent.directive || parent?.key === node && !parent.computed;
      found.push({start: node.start, end: node.end, value, template, unsafe});
      return;
    }
    for (const k in node) {
      if (k === 'type' || k === 'start' || k === 'end' || k === 'loc' || k === 'range' || k === 'raw') continue;
      const child = node[k];
      if (!child || typeof child !== 'object') continue;
      if (Array.isArray(child)) { for (let i = 0; i < child.length; i++) visit(child[i], node); }
      else if (typeof child.type === 'string') visit(child, node);
    }
  }
  visit(parseModuleAst(code), null);
  return found.sort((a, b) => a.start - b.start);
}

export async function chooseGroupedKey(code, stores, terser) {
  if (!stores?.size) return null;
  const edits = [];
  for (const {value, start, end, template, unsafe} of groupedLiterals(code)) {
    if (unsafe || !stores.has(value)) return null;
    const key = value.charCodeAt(0) & 127;
    if (key === commonKey) continue;
    const data = Buffer.from(value, 'latin1');
    for (let i = 0; i < data.length; i++) data[i] ^= key ^ commonKey;
    const changed = data.toString('latin1');
    if (/\x00[0-9]/.test(changed)) return null;
    const bytes = wasmBytes(value);
    if (!(value === S2_FUSED || WebAssembly.validate(bytes)) || !Buffer.from(bytes).equals(wasmBytes(changed))) throw Error('Grouped Wasm key changed a compiled module.');
    const json = JSON.stringify(changed);
    const source = template ? '`' + json.slice(1, -1).replaceAll('`', '\\`').replaceAll('${', '\\${') + '`' : json;
    const {code: printed} = await terser.minify('const s=' + source, {module: true, ecma: 2020, compress: false, mangle: false});
    const spelling = printed.slice('const s='.length, -1), cooked = acorn.parseExpressionAt(spelling, 0, parse);
    if (cooked.end !== spelling.length || (template ? cooked.quasis?.[0]?.value.cooked : cooked.value) !== changed) throw Error('Grouped Wasm literal changed on printing.');
    edits.push({start, end, original: code.slice(start, end), spelling});
  }
  if (!edits.length) return null;
  let next = '', end = 0;
  for (const edit of edits) { next += code.slice(end, edit.start) + edit.spelling; end = edit.end; }
  next += code.slice(end);
  if (gzip(next) >= gzip(code) || brotli(next) >= brotli(code)) return null;
  return {code: next, position: offset => movedOffset(edits, offset)};
}

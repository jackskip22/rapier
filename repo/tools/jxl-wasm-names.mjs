// SPDX-License-Identifier: AGPL-3.0-only
import {existsSync, readdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import acorn from '../agent/vendor/acorn.mjs';

const FILE = new URL('./jxl-wasm-names.json', import.meta.url);
const parseOptions = {ecmaVersion: 'latest', sourceType: 'module'};
const NAME = /^[A-Za-z_$][\w$]*$/;

const leb = (bytes, at) => { let value = 0, shift = 0, byte; do { byte = bytes[at++]; value |= (byte & 127) << shift; shift += 7; } while (byte & 128); return [value >>> 0, at]; };
const lebBytes = value => { const out = []; do { let byte = value & 127; value >>>= 7; if (value) byte |= 128; out.push(byte); } while (value); return out; };
const isModule = bytes => bytes?.length > 8 && bytes[0] === 0 && bytes[1] === 0x61 && bytes[2] === 0x73 && bytes[3] === 0x6d;

export async function codecExports(codec) {
  const {wasmBytes} = await import(pathToFileURL(join(codec, 'wasm-text.mjs')).href);
  const stored = new Set(), fixed = new Set();
  for (const file of readdirSync(codec).filter(name => name.endsWith('-bytes.mjs')).sort()) {
    for (const value of Object.values(await import(pathToFileURL(join(codec, file)).href))) {
      if (typeof value !== 'string' || value.length < 9) continue;
      let bytes = null, into = stored;
      try { bytes = wasmBytes(value); } catch {}
      if (!isModule(bytes)) { bytes = Buffer.from(value, 'base64'); into = fixed; }
      if (!isModule(bytes) || !WebAssembly.validate(bytes)) continue;
      for (const item of WebAssembly.Module.exports(new WebAssembly.Module(bytes))) into.add(item.name);
    }
  }
  for (const name of fixed) stored.delete(name);
  return {stored, fixed};
}

export function testStringNames(repo) {
  const out = new Set(), files = [];
  const walk = dir => { for (const entry of readdirSync(dir, {withFileTypes: true})) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) { if (entry.name !== 'node_modules' && entry.name !== 'dist') walk(path); }
    else if (path.endsWith('.mjs') && (path.includes('/test/') || /\.test\.mjs$/.test(path) || path.includes('/tools/'))) files.push(path);
  } };
  walk(join(repo, 'images/jxl')); walk(join(repo, 'tools'));
  for (const file of files) {
    if (/\/(jxl-wasm-names|jxl7-build|jxl-kernel-strip|jxl-rebuild-kernels|jxl-property-mangle)\.mjs$/.test(file)) continue;
    for (const match of readFileSync(file, 'utf8').matchAll(/(['"`])([A-Za-z_$][\w$]*)\1/g)) out.add(match[2]);
  }
  return out;
}

function* codes(taken) {
  const lead = 'etnraoiscldupmfghbvywkxjqz_$', lead3 = 'etnraoiscldupmfghbvywkxjqz', digits = '0123456789';
  for (const d of digits) for (const l of lead) if (!taken.has(l + d)) yield l + d;
  for (const d1 of digits) for (const d2 of digits) for (const l of lead3) if (!taken.has(l + d1 + d2)) yield l + d1 + d2;
  for (const d1 of digits) for (const d2 of digits) for (const d3 of digits) for (const l of lead3) if (!taken.has(l + d1 + d2 + d3)) yield l + d1 + d2 + d3;
  throw new Error('the WebAssembly name pool is spent');
}

export function wasmNameMap({eligible, taken, mode = 'read'}) {
  const kept = mode === 'fresh' || !existsSync(FILE) ? {} : JSON.parse(readFileSync(FILE, 'utf8')).names ?? {};
  const map = new Map(), used = new Set(taken);
  for (const name of [...eligible].sort()) {
    const code = kept[name];
    if (typeof code === 'string' && NAME.test(code) && !used.has(code)) { map.set(name, code); used.add(code); }
  }
  const pool = codes(used);
  for (const name of [...eligible].sort()) if (!map.has(name)) { const code = pool.next().value; map.set(name, code); used.add(code); }
  if (mode !== 'read') writeFileSync(FILE, JSON.stringify({version: 1, names: Object.fromEntries([...map].sort(([a], [b]) => a < b ? -1 : 1))}, null, 1) + '\n');
  return map;
}

export function renameExports(bytes, map) {
  if (!isModule(bytes)) throw new Error('not a WebAssembly module');
  bytes = Uint8Array.from(bytes);
  const chunks = [bytes.subarray(0, 8)];
  for (let at = 8; at < bytes.length;) {
    const id = bytes[at];
    const [size, body] = leb(bytes, at + 1), end = body + size;
    if (id !== 7) { chunks.push(bytes.subarray(at, end)); at = end; continue; }
    let [count, p] = leb(bytes, body);
    const section = [Uint8Array.from(lebBytes(count))];
    for (let i = 0; i < count; i++) {
      const [length, start] = leb(bytes, p), name = Buffer.from(bytes.subarray(start, start + length)).toString('utf8');
      p = start + length;
      const kind = bytes[p++], [, next] = leb(bytes, p), index = bytes.subarray(p, next);
      p = next;
      const named = Buffer.from(map.get(name) ?? name, 'utf8');
      section.push(Uint8Array.from(lebBytes(named.length)), named, Uint8Array.of(kind), index);
    }
    if (p !== end) throw new Error('export section length mismatch');
    const payload = Buffer.concat(section);
    chunks.push(Uint8Array.of(7), Uint8Array.from(lebBytes(payload.length)), payload);
    at = end;
  }
  const renamed = new Uint8Array(Buffer.concat(chunks));
  if (!WebAssembly.validate(renamed)) throw new Error('renamed module does not validate');
  return renamed;
}

function storedLiterals(code, wasmBytes) {
  const found = [];
  (function visit(node, parent) {
    if (!node || typeof node.type !== 'string') return;
    const template = node.type === 'TemplateLiteral' && !node.expressions.length;
    const value = template ? node.quasis[0].value.cooked : node.type === 'Literal' && typeof node.value === 'string' ? node.value : null;
    if (value && value.length > 8 && [...value.slice(0, 8)].every(c => c.charCodeAt(0) < 256)) {
      let bytes = null;
      try { bytes = wasmBytes(value); } catch {}
      if (isModule(bytes) && WebAssembly.validate(bytes)) {
        if (parent?.type === 'TaggedTemplateExpression' || parent?.type === 'Property' && parent.key === node) throw new Error('a stored module sits where it cannot be respelled');
        found.push({start: node.start, end: node.end, value, template, bytes});
        return;
      }
    }
    for (const key in node) {
      if (key === 'type' || key === 'start' || key === 'end' || key === 'loc' || key === 'range' || key === 'raw') continue;
      const child = node[key];
      if (Array.isArray(child)) for (const item of child) visit(item, node);
      else if (child && typeof child.type === 'string') visit(child, node);
    }
  })(acorn.parse(code, parseOptions), null);
  return found;
}

export async function renameScript(code, map, {wasmBytes, storedWasmText, terser, words}) {
  const edits = [];
  for (const literal of storedLiterals(code, wasmBytes)) {
    const renamed = renameExports(literal.bytes, map);
    if (Buffer.from(renamed).equals(Buffer.from(literal.bytes))) continue;
    const text = storedWasmText(renamed);
    if (!Buffer.from(wasmBytes(text)).equals(Buffer.from(renamed))) throw new Error('a renamed module does not read back');
    const json = JSON.stringify(text);
    const source = literal.template ? '`' + json.slice(1, -1).replaceAll('`', '\\`').replaceAll('${', '\\${') + '`' : json;
    const {code: printed} = await terser.minify('const s=' + source, {module: true, ecma: 2020, compress: false, mangle: false});
    const spelling = printed.slice('const s='.length, -1), parsed = acorn.parseExpressionAt(spelling, 0, parseOptions);
    if (parsed.end !== spelling.length || (literal.template ? parsed.quasis?.[0]?.value.cooked : parsed.value) !== text) throw new Error('a renamed module changed on printing');
    edits.push({start: literal.start, end: literal.end, spelling});
  }
  let next = '', end = 0;
  for (const edit of edits) { next += code.slice(end, edit.start) + edit.spelling; end = edit.end; }
  next += code.slice(end);
  for (const [from, to] of words) if (from !== to) next = next.replaceAll(JSON.stringify(from), JSON.stringify(to)).replaceAll("'" + from + "'", "'" + to + "'");
  return {code: next, modules: edits.length};
}

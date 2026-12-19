// SPDX-License-Identifier: MIT
import {createHash} from 'node:crypto';
import {basename, dirname, resolve} from 'node:path';
import acorn from '../agent/vendor/acorn.mjs';
import {wasmBytes, interfaceOf} from '../images/jxl/wasm-text.mjs';
import {INTERFACES} from '../images/jxl/wasm-interfaces.mjs';

const STORES = [
  ['kernels', 'kernels-bytes.mjs', 'KERNELS', 'stored'],
  ['simd-probe', 'kernels-bytes.mjs', 'SIMD_PROBE', 'stored'],
  ['jpeg', 'jpeg-kernels-bytes.mjs', 'JPEG_KERNELS', 'stored'],
  ['decode', 'decode-kernels-bytes.mjs', 'DECODE_KERNELS', 'stored'],
  ['rebuild', 'rebuild-kernels-bytes.mjs', 'REBUILD_KERNELS', 'stored'],
  ['general', 'jpeg-general-rows-bytes.mjs', 'JPEG_GENERAL_ROWS', 'base64'],
  ['unified', 'unified-meter-bytes.mjs', 'BESPOKE_METER', 'stored'],
  ['s2-fused', 'ssimulacra2-fused-bytes.mjs', 'S2_FUSED', 'stored'],
];
const NAMES = Object.keys(INTERFACES), HEADER = [0, 97, 115, 109, 1, 0, 0, 0];
const sha256 = value => createHash('sha256').update(value).digest('hex');
const fail = message => Object.assign(new Error(message), {code: 'JXL_PRECOMPILED'});
const parse = code => acorn.parse(code, {ecmaVersion: 'latest', sourceType: 'module'});
const literalValue = node => node?.type === 'Literal' && typeof node.value === 'string' ? node.value
  : node?.type === 'TemplateLiteral' && !node.expressions.length ? node.quasis[0].value.cooked : undefined;
const rekeyedText = (value, textSha256) => {
  const data = Buffer.from(value, 'latin1');
  if (data.length !== value.length || !(data[0] >= 128)) return false;
  for (let key = 32; key <= 126; key++) {
    const moved = Buffer.from(data).map(byte => byte ^ ((data[0] & 127) ^ key));
    if (sha256(moved.toString('latin1')) === textSha256) return true;
  }
  return false;
};
const header = bytes => bytes.length >= HEADER.length && HEADER.every((byte, index) => bytes[index] === byte);
const importKey = item => JSON.stringify([item.module, item.name, item.kind]);
const exportKey = item => JSON.stringify([item.name, item.kind]);
const sameImports = (a, b) => JSON.stringify(a.map(importKey).sort()) === JSON.stringify(b.map(importKey).sort());
const subsetExports = (a, b) => {
  const allowed = new Set(b.map(exportKey));
  return a.every(item => allowed.has(exportKey(item)));
};
const describe = (bytes, label, optional = false) => {
  let module;
  try { module = new WebAssembly.Module(bytes); }
  catch (cause) {
    if (optional && cause instanceof WebAssembly.CompileError) return {identityOnly: true, detailsNotCompiled: true};
    throw Object.assign(fail(label + ': invalid WebAssembly'), {cause});
  }
  return {exports: WebAssembly.Module.exports(module), imports: WebAssembly.Module.imports(module)};
};
const byteString = value => {
  for (let i = 0; i < value.length; i++) if (value.charCodeAt(i) > 255) return false;
  return true;
};
function decode(value, encoding, label) {
  let bytes;
  if (encoding === 'base64') {
    bytes = Buffer.from(value, 'base64');
    if (bytes.toString('base64') !== value) throw fail(label + ': noncanonical base64 byte store');
  } else {
    if (!byteString(value)) throw fail(label + ': byte store contains a non-byte character');
    bytes = Buffer.from(wasmBytes(value));
  }
  if (!header(bytes)) throw fail(label + ': missing WebAssembly header');
  return bytes;
}

export function byteStoresFromMap(map, {outfile, codec}) {
  if (!map || map.version !== 3 || map.sections || !Array.isArray(map.sources)
      || !Array.isArray(map.sourcesContent) || map.sources.length !== map.sourcesContent.length
      || (map.sourceRoot !== undefined && typeof map.sourceRoot !== 'string')
      || typeof outfile !== 'string' || !outfile || typeof codec !== 'string' || !codec) {
    throw fail('A flat source map, its output path, and its codec source directory are required');
  }
  const expected = new Map();
  for (const store of STORES) {
    const file = resolve(codec, store[1]);
    if (!expected.has(file)) expected.set(file, []);
    expected.get(file).push(store);
  }
  const records = [], seen = new Set();
  for (let index = 0; index < map.sources.length; index++) {
    const source = map.sources[index];
    if (typeof source !== 'string') throw fail('Source map has a non-string source');
    const file = resolve(dirname(resolve(outfile)), map.sourceRoot ?? '', source), known = expected.get(file);
    if (!known) continue;
    if (seen.has(file)) throw fail(file + ': duplicate canonical byte store in source map');
    seen.add(file);
    const content = map.sourcesContent[index];
    if (typeof content !== 'string') throw fail(file + ': missing byte-store source content');
    const declarations = new Map();
    for (const statement of parse(content).body) {
      if (statement.type !== 'ExportNamedDeclaration' || statement.declaration?.type !== 'VariableDeclaration'
          || statement.declaration.kind !== 'const') continue;
      for (const declaration of statement.declaration.declarations) {
        if (declaration.id.type !== 'Identifier') continue;
        declarations.set(declaration.id.name, declaration.init);
      }
    }
    for (const [owner, , binding, encoding] of known) {
      const node = declarations.get(binding), value = literalValue(node), label = file + '#' + binding;
      if (typeof value !== 'string') throw fail(label + ': expected an exported literal constant');
      const bytes = decode(value, encoding, label), details = describe(bytes, label, owner === 's2-fused');
      records.push(Object.freeze({owner, source: file, binding, encoding, sha256: sha256(bytes),
        binaryBytes: bytes.length, textSha256: sha256(value), sourceContentSha256: sha256(content),
        sourceLiteralStart: node.start, sourceLiteralEnd: node.end,
        sourceLiteralUtf8Bytes: Buffer.byteLength(content.slice(node.start, node.end)), ...details}));
    }
  }
  return records;
}

function candidates(value) {
  if (typeof value !== 'string' || value.length < HEADER.length) return [];
  const found = [];
  if (value.startsWith('AGFzbQEAAA') && /^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    const bytes = Buffer.from(value, 'base64');
    if (header(bytes)) found.push({bytes, encoding: 'base64'});
  }
  if (header(wasmBytes(value.slice(0, HEADER.length))) && byteString(value)) {
    found.push({bytes: Buffer.from(wasmBytes(value)), encoding: 'stored'});
  }
  if (HEADER.every((byte, index) => value.charCodeAt(index) === byte) && byteString(value)) {
    found.push({bytes: Buffer.from(value, 'latin1'), encoding: 'raw'});
  }
  return found;
}

export async function createPrecompiledWriter({assets, probe, fused, unified = false}) {
  const canonical = new Map();
  for (const [owner, file, binding] of STORES) {
    if (owner === 'unified' && !unified) continue;
    const asset = owner === 'simd-probe' ? probe : owner === 's2-fused' ? fused : assets?.[owner];
    if (!asset || !(asset.bytes instanceof Uint8Array) || !/^[a-f0-9]{64}$/.test(asset.sha256 ?? '')) {
      throw fail(owner + ': canonical bytes and SHA-256 are required');
    }
    const bytes = Buffer.from(asset.bytes);
    if (sha256(bytes) !== asset.sha256) throw fail(owner + ': canonical bytes do not match their SHA-256');
    if (!header(bytes)) throw fail(owner + ': missing canonical WebAssembly header');
    const details = describe(bytes, owner, owner === 's2-fused');
    if (NAMES.includes(owner)) {
      const imports = [{module: 'env', name: 'memory', kind: 'memory'}];
      if (interfaceOf(details.exports) !== INTERFACES[owner] || !sameImports(details.imports, imports)) {
        throw fail(owner + ': canonical interface differs from wasm-interfaces.mjs');
      }
    }
    canonical.set(owner, {owner, source: asset.source ?? file + '#' + binding,
      sha256: asset.sha256, binaryBytes: bytes.length, ...details});
  }

  return async function cut({code, supplied, file, stores}) {
    if (typeof code !== 'string' || typeof file !== 'string' || !Array.isArray(stores)
        || !(Array.isArray(supplied) || supplied instanceof Set)) {
      throw fail('Code, output file, supplied names, and captured byte stores are required');
    }
    const provided = new Set(supplied);
    for (const owner of provided) if (!NAMES.includes(owner) || !canonical.has(owner)) throw fail(file + ': unknown supplied owner ' + owner);
    const byHash = new Map();
    for (const store of stores) {
      const spec = STORES.find(([owner]) => owner === store.owner);
      if (!spec || store.binding !== spec[2] || store.encoding !== spec[3]
          || typeof store.source !== 'string' || basename(store.source) !== spec[1]
          || !/^[a-f0-9]{64}$/.test(store.sha256 ?? '') || !/^[a-f0-9]{64}$/.test(store.textSha256 ?? '')
          || !/^[a-f0-9]{64}$/.test(store.sourceContentSha256 ?? '') || !Number.isSafeInteger(store.binaryBytes)) {
        throw fail(file + ': invalid captured byte-store identity');
      }
      const key = store.sha256 + ':' + store.binaryBytes;
      if (byHash.has(key)) throw fail(file + ': ambiguous captured byte-store identity');
      byHash.set(key, store);
    }
    const edits = [], stack = [{node: parse(code), parent: null}];
    while (stack.length) {
      const {node, parent} = stack.pop(), value = literalValue(node), decoded = candidates(value);
      if (decoded.length) {
        let matched;
        for (const candidate of decoded) {
          const hash = sha256(candidate.bytes), store = byHash.get(hash + ':' + candidate.bytes.length);
          if (store && store.encoding === candidate.encoding && (store.textSha256 === sha256(value) || store.encoding === 'stored' && rekeyedText(value, store.textSha256))) {
            if (matched) throw fail(file + ': ambiguous encoded payload at ' + node.start);
            matched = {...candidate, hash, store};
          }
        }
        if (!matched) {
          if (decoded.some(candidate => WebAssembly.validate(candidate.bytes))) {
            throw fail(file + ': valid WebAssembly payload has no captured canonical owner at ' + node.start);
          }
          throw fail(file + ': invalid WebAssembly payload at ' + node.start);
        }
        if (parent?.type === 'TaggedTemplateExpression') throw fail(file + ': tagged byte store cannot be replaced');
        const {bytes, hash, store} = matched, owner = canonical.get(store.owner);
        if (!owner) throw fail(file + ': payload owner is not enabled: ' + store.owner);
        if (store.owner === 's2-fused' && hash !== owner.sha256) {
          throw fail(file + ': fused metric differs from its canonical bytes');
        }
        const details = store.owner === 's2-fused' ? {
          ...(owner.identityOnly ? {identityOnly: true, detailsNotCompiled: true}
            : {exports: owner.exports, imports: owner.imports}),
        } : describe(bytes, file);
        if (!details.identityOnly && (!sameImports(details.imports, owner.imports) || !subsetExports(details.exports, owner.exports))) {
          throw fail(file + ': payload interface differs from canonical owner ' + store.owner);
        }
        let suppliedOwner;
        if (store.owner === 'simd-probe') {
          if (hash !== owner.sha256) throw fail(file + ': SIMD probe differs from its canonical bytes');
          suppliedOwner = provided.has('kernels') ? 'kernels' : undefined;
        } else if (store.owner === 's2-fused') {
          suppliedOwner = [...provided].sort()[0];
        } else if (provided.has(store.owner)) suppliedOwner = store.owner;
        else if (store.owner === 'rebuild' && provided.has('decode')) {
          const decoder = canonical.get('decode');
          if (!sameImports(details.imports, decoder.imports) || !subsetExports(details.exports, decoder.exports)) {
            throw fail(file + ': supplied decode does not cover the rebuild payload interface');
          }
          suppliedOwner = 'decode';
        }
        if (!suppliedOwner) throw fail(file + ': payload owner is not supplied: ' + store.owner);
        edits.push({start: node.start, end: node.end, replacement: '""', owner: store.owner, suppliedOwner,
          source: store.source, binding: store.binding, binarySha256: hash, binaryBytes: bytes.length,
          encoding: matched.encoding, sourceContentSha256: store.sourceContentSha256,
          originalUtf8Start: Buffer.byteLength(code.slice(0, node.start)),
          originalUtf8Bytes: Buffer.byteLength(code.slice(node.start, node.end)), ...details});
      }
      for (const child of Object.values(node)) {
        if (Array.isArray(child)) {
          for (const item of child) if (item && typeof item.type === 'string') stack.push({node: item, parent: node});
        } else if (child && typeof child.type === 'string') stack.push({node: child, parent: node});
      }
    }
    edits.sort((a, b) => a.start - b.start);
    let end = 0, output = '';
    for (const edit of edits) {
      if (edit.start < end) throw fail(file + ': overlapping byte-store literals');
      output += code.slice(end, edit.start) + edit.replacement;
      end = edit.end;
    }
    output += code.slice(end);
    if (edits.length) parse(output);
    return {code: output, edits, provenance: {file, originalSha256: sha256(code), sha256: sha256(output),
      originalUtf8Bytes: Buffer.byteLength(code), utf8Bytes: Buffer.byteLength(output),
      originalUtf16Units: code.length, utf16Units: output.length,
      supplied: [...provided].sort().map(owner => canonical.get(owner)),
      payloads: edits, premise: 'Supplied modules are registered before the first call into this module copy.'}};
  };
}

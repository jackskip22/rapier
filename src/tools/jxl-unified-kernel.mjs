// SPDX-License-Identifier: MIT
import {compileWat} from './jxl-wat-compile.mjs';

const INLINE_MAX = 400;
export function unifiedKernelSource({source, committed, binaryen, check = false, storedWasmText, wasmBytes, interfaceOf}) {
  if (!binaryen && !check) throw new Error('The unified meter build/check needs binaryen@123.0.0 for its qualified ordered passes.');
  const prefix = 'export const BESPOKE_METER = ', lines = committed.split('\n');
  const declarations = lines.flatMap((line, index) => line.startsWith(prefix) ? [index] : []);
  if (declarations.length !== 1 || !lines[declarations[0]].endsWith(';'))
    throw new Error('unified-meter-bytes.mjs must contain one canonical BESPOKE_METER literal');
  const index = declarations[0], literal = JSON.parse(lines[index].slice(prefix.length, -1));
  if (typeof literal !== 'string') throw new Error('BESPOKE_METER must be a literal string');
  const assembled = compileWat(source);
  if (!binaryen) {
    const bytes = Buffer.from(wasmBytes(literal));
    const compiled = new WebAssembly.Module(bytes), raw = new WebAssembly.Module(assembled);
    const iface = interfaceOf(WebAssembly.Module.exports(compiled));
    if (JSON.stringify(iface) !== JSON.stringify(interfaceOf(WebAssembly.Module.exports(raw))))
      throw new Error('unified-meter-bytes.mjs interface differs from unified-meter.wat');
    return {text: committed, bytes, interface: iface};
  }
  binaryen.setFastMath(false);
  binaryen.setLowMemoryUnused(false);
  binaryen.setOptimizeLevel(2);
  binaryen.setShrinkLevel(2);
  binaryen.setAlwaysInlineMaxSize(INLINE_MAX);
  binaryen.setFlexibleInlineMaxSize(INLINE_MAX);
  const module = binaryen.readBinary(assembled);
  let bytes;
  try {
    module.setFeatures(binaryen.Features.SIMD128 | binaryen.Features.BulkMemory |
      binaryen.Features.BulkMemoryOpt | binaryen.Features.NontrappingFPToInt);
    module.runPasses(['inlining', 'code-folding', 'local-cse', 'simplify-locals', 'coalesce-locals',
      'reorder-locals', 'optimize-instructions', 'vacuum']);
    if (!module.validate()) throw new Error('Invalid unified meter module');
    bytes = module.emitBinary();
  } finally { module.dispose(); }
  const compiled = new WebAssembly.Module(bytes), imports = WebAssembly.Module.imports(compiled);
  if (imports.length !== 1 || imports[0].module !== 'env' || imports[0].name !== 'memory' || imports[0].kind !== 'memory')
    throw new Error('The unified meter must import only env.memory');
  const stored = storedWasmText(bytes);
  if (!Buffer.from(wasmBytes(stored)).equals(Buffer.from(bytes))) throw new Error('Unified meter bytes do not round trip');
  lines[index] = prefix + JSON.stringify(stored) + ';';
  return {text: lines.join('\n'), bytes, interface: interfaceOf(WebAssembly.Module.exports(compiled))};
}

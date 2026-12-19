// SPDX-License-Identifier: AGPL-3.0-only
import acorn from '../agent/vendor/acorn.mjs';

export const SHADER = /@compute|@group\(|@vertex|@fragment|\bfn \w+\(|var<|\bstruct \w+ ?\{|\b(?:let|var) \w+ ?[:=]/;
function shrinkLiteral(raws) {
  const text = raws.join('\0').replace(/\/\*[^\0]*?\*\//g, ' ').replace(/\/\/[^\n\0]*(?=\n|$)/g, '')
    .replace(/\s+/g, ' ').replace(/ (?=(.))/g, (blank, after, at, all) => joinable(all[at - 1], after) ? '' : blank);
  const pieces = text.split('\0');
  if (pieces.length !== raws.length) throw new Error('A shader literal lost an expression');
  return pieces;
}
const WORD = /[\w.]/, SEPARATOR = /[()[\]{},;:]/;
function joinable(before, after) {
  if (before === undefined || before === '\0' || after === '\0') return false;
  const wordBefore = WORD.test(before), wordAfter = WORD.test(after);
  if (wordBefore && wordAfter) return false;
  if (wordBefore || wordAfter) return !(before === '.' || after === '.');
  return SEPARATOR.test(before) || SEPARATOR.test(after);
}
const KEEP = new Set(['fn', 'let', 'var', 'const', 'struct', 'return', 'if', 'else', 'for', 'loop', 'break', 'continue', 'switch', 'case',
  'default', 'while', 'true', 'false', 'alias', 'override', 'enable', 'requires', 'diagnostic', 'continuing', 'discard',
  ...('abs acos acosh all any arrayLength asin asinh atan atanh atan2 ceil clamp cos cosh countLeadingZeros countOneBits countTrailingZeros ' +
  'cross degrees determinant distance dot exp exp2 extractBits faceForward firstLeadingBit firstTrailingBit floor fma fract frexp insertBits ' +
  'inverseSqrt ldexp length log log2 max min mix modf normalize pow quantizeToF16 radians reflect refract reverseBits round saturate sign sin ' +
  'sinh smoothstep sqrt step tan tanh transpose trunc select bitcast atomicAdd atomicSub atomicMax atomicMin atomicAnd atomicOr atomicXor ' +
  'atomicExchange atomicCompareExchangeWeak atomicLoad atomicStore workgroupBarrier storageBarrier textureBarrier workgroupUniformLoad array ' +
  'atomic bool f16 f32 i32 u32 ptr sampler vec2 vec3 vec4 vec2f vec3f vec4f vec2u vec3u vec4u vec2i vec3i vec4i vec2h vec3h vec4h mat2x2 ' +
  'mat3x3 mat4x4 mat2x2f mat3x3f mat4x4f dpdx dpdy fwidth pack4x8snorm pack4x8unorm pack2x16float unpack2x16float unpack4x8unorm uniform ' +
  'storage read write read_write workgroup private function').split(' ')]);
const SWIZZLE = /^([xyzw]{1,4}|[rgba]{1,4})$/, IDENT = /[A-Za-z_]\w*/g;
const ENTRY = /@compute[^\0]*?@workgroup_size\([^)]*\)\s*fn\s+(\w+)/g, BINDING = /@binding\([^)]*\)\s*var(?:<[^>]*>)?\s+(\w+)/g;
const TOKENS = /0[xX][\da-fA-F]+[iu]?|(?:\d+\.\d*|\.\d+|\d+)(?:[eE][+-]?\d+)?[fhiu]?|[A-Za-z_]\w*|\0|[^\s]/g;
function scan(source, each) {
  const visit = node => {
    if (!node || typeof node.type !== 'string') return;
    if (node.type === 'TemplateLiteral') each(node.quasis.map(q => q.value.raw), node.quasis.some(q => SHADER.test(q.value.raw)));
    else if (node.type === 'Literal' && typeof node.value === 'string') each([node.value], false);
    for (const value of Object.values(node)) for (const child of Array.isArray(value) ? value : [value]) if (child && typeof child.type === 'string') visit(child);
  };
  visit(acorn.parse(source, {ecmaVersion: 'latest', sourceType: 'module'}));
}
export function shaderNames(sources) {
  const declared = new Map(), kept = new Set(KEEP), seen = new Set();
  for (const source of sources) scan(source, (raws, shader) => {
    const text = raws.join('\0');
    if (!shader) { for (const word of text.match(IDENT) ?? []) kept.add(word); return; }
    for (const [, name] of text.matchAll(ENTRY)) kept.add(name);
    for (const [, name] of text.matchAll(BINDING)) kept.add(name);
    for (const [, name] of text.matchAll(/\bvar<[^>\0]*>\s*(\w+)/g)) declared.set(name, (declared.get(name) ?? 0) + 1);
    const tokens = text.match(TOKENS) ?? [];
    tokens.forEach((t, i) => {
      if (!/^[A-Za-z_]/.test(t)) return;
      seen.add(t);
      if (tokens[i - 1] === '\0' || tokens[i + 1] === '\0') kept.add(t);
      const before = tokens[i - 1], after = tokens[i + 1];
      const declaration = ['fn', 'struct', 'let', 'var', 'const'].includes(before) || after === ':' && tokens[i + 2] !== ':';
      if (declaration) declared.set(t, (declared.get(t) ?? 0) + 1);
    });
    for (const t of tokens) if (/^[A-Za-z_]/.test(t) && declared.has(t)) declared.set(t, declared.get(t) + 1);
  });
  const rename = [...declared.keys()].filter(name => !kept.has(name) && !SWIZZLE.test(name) && !name.startsWith('__'))
    .sort((a, b) => declared.get(b) - declared.get(a) || (a < b ? -1 : 1));
  const taken = new Set([...seen, ...kept]), names = {};
  let k = 0;
  const next = () => { for (;;) { let n = k++, id = ''; do { id = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'[n % 26] + id; n = Math.floor(n / 26) - 1; } while (n >= 0); if (!taken.has(id) && !KEEP.has(id)) return id; } };
  for (const name of rename) { const short = next(); if (short.length < name.length) names[name] = short; }
  return names;
}
const renameIn = (text, names) => text.replace(/(\.?)\b([A-Za-z_]\w*)\b/g, (all, dot, name, at) => {
  if (/[\d.]/.test(text[at - 1] ?? '') && !dot) return all;
  return Object.hasOwn(names, name) ? dot + names[name] : all;
});
export function shrinkShaders(source, names = null) {
  const edits = [], visit = node => {
    if (!node || typeof node.type !== 'string') return;
    if (node.type === 'TemplateLiteral' && node.quasis.some(quasi => SHADER.test(quasi.value.raw))) {
      const pieces = shrinkLiteral(node.quasis.map(quasi => quasi.value.raw)).map(piece => names ? renameIn(piece, names) : piece);
      node.quasis.forEach((quasi, at) => edits.push([quasi.start, quasi.end, pieces[at]]));
    }
    for (const value of Object.values(node)) for (const child of Array.isArray(value) ? value : [value]) if (child && typeof child.type === 'string') visit(child);
  };
  visit(acorn.parse(source, {ecmaVersion: 'latest', sourceType: 'module'}));
  for (const [start, end, text] of edits.sort((a, b) => b[0] - a[0])) source = source.slice(0, start) + text + source.slice(end);
  return source;
}


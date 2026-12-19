// SPDX-License-Identifier: AGPL-3.0-only
import {readdir, readFile} from 'node:fs/promises';
import {join, relative, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import acorn from '../agent/vendor/acorn.mjs';
import {BA_KERNELS} from '../images/jxl/butteraugli-kernels-bytes.mjs';
import {KERNELS, SIMD_PROBE} from '../images/jxl/kernels-bytes.mjs';
import {DECODE_KERNELS} from '../images/jxl/decode-kernels-bytes.mjs';
import {JPEG_GENERAL_ROWS} from '../images/jxl/jpeg-general-rows-bytes.mjs';
import {JPEG_KERNELS} from '../images/jxl/jpeg-kernels-bytes.mjs';
import {REBUILD_KERNELS} from '../images/jxl/rebuild-kernels-bytes.mjs';
import {S2_FUSED} from '../images/jxl/ssimulacra2-fused-bytes.mjs';
import {BESPOKE_METER, CSF_25_Q11} from '../images/jxl/unified-meter-bytes.mjs';
import {VISUAL_LEXER_SEED} from '../images/jxl/visual-lexer-seed.mjs';
import {VISUAL_LEXER_SEED_LARGE} from '../images/jxl/visual-lexer-seed-large.mjs';
import {storedWasmText, wasmBytes} from '../images/jxl/wasm-text.mjs';
import {existsSync, readFileSync} from 'node:fs';
const wasmNamesFile = new URL('./jxl-wasm-names.json', import.meta.url);
const wasmNames = existsSync(wasmNamesFile) ? JSON.parse(readFileSync(wasmNamesFile, 'utf8')).names ?? {} : {};

export const PRIVATE_WORDS = Object.freeze([
  ['a person or lab', /\b(?:Barry|Grok|Argon|Astra|Fable|Codex)\b/],
  ['a job', /\b[Aa][Ss]\d+\b(?!-\d{2}-\d{3,})|\b[CLHPW]8\b|\b(?:CT|JJ|JS|JB|JQ|PP|AR|SD|HF|CR|GB|JD|JP|IC|RL|DS|JC|JT|RV|DC|PW|CV|EX|DG|SE|PF|DR|WF|CL|FL|AU|LW|CP|NL|JX|PT|FD|EM|VC|ED|HL|BH|CX|GX|OR|V6E)\d{1,2}\b/],
  ['the lead or the owner', /\bthe (?:JXL )?lead\b|\(the owner\b|\bowner's words\b/i],
  ['our workflow', /handover\/|team\/mail|gpu\/requests|\bColab\b|\bthe bed\b|\btask\/[a-z0-9-]+-20\d{6}\b|\blead\/[a-z0-9-]+-20\d{6}\b/],
  ["another project's case or issue", /\bGutenberg\b|\bissue \d+|#\d{5}\b|\bPR \d+/],
  ['a date of work', /\b\d{1,2} (?:Oct|October|Nov|November|Dec|December)\b|\b(?:[01]\d|2[0-3])[0-5]\dZ\b/],
  ['an AI note', /\bAI assist|\bAI-generated|\bLLM\b/i],
]);
const TEXT = /\.(?:mjs|cjs|js|mts|ts|json|md|txt|html|css|yml|yaml)$/, SCRIPT = /\.(?:mjs|cjs|js)$/;
const KERNEL_TEXT = new Set([
  KERNELS, SIMD_PROBE, DECODE_KERNELS, JPEG_KERNELS, JPEG_GENERAL_ROWS,
  REBUILD_KERNELS, S2_FUSED, BESPOKE_METER, CSF_25_Q11, BA_KERNELS,
  VISUAL_LEXER_SEED, VISUAL_LEXER_SEED_LARGE,
]);

function wasmSections(bytes) {
  if (bytes.length < 8 || bytes[0] !== 0 || bytes[1] !== 0x61 || bytes[2] !== 0x73 || bytes[3] !== 0x6d) return null;
  if (bytes[4] !== 1 || bytes[5] !== 0 || bytes[6] !== 0 || bytes[7] !== 0) return null;
  const sections = [];
  for (let pos = 8; pos < bytes.length;) {
    const id = bytes[pos++];
    let size = 0, shift = 0;
    for (;;) {
      if (pos >= bytes.length || shift > 28) return null;
      const byte = bytes[pos++];
      size |= (byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) break;
      shift += 7;
    }
    if (size < 0 || pos + size > bytes.length) return null;
    sections.push({id, payload: bytes.subarray(pos, pos + size)});
    pos += size;
  }
  return sections;
}

let fullSets = null;
function kernelSets() {
  if (fullSets) return fullSets;
  fullSets = [KERNELS, JPEG_KERNELS, DECODE_KERNELS, REBUILD_KERNELS, BESPOKE_METER, BA_KERNELS, S2_FUSED, SIMD_PROBE].map(text => {
    const bytes = wasmBytes(text), mod = new WebAssembly.Module(bytes), sections = wasmSections(bytes) ?? [];
    const names = WebAssembly.Module.exports(mod);
    return {
      exports: new Set([...names.map(item => item.name + ':' + item.kind), ...names.filter(item => wasmNames[item.name]).map(item => wasmNames[item.name] + ':' + item.kind)]),
      imports: new Set(WebAssembly.Module.imports(mod).map(item => item.module + ':' + item.name + ':' + item.kind)),
      data: sections.filter(section => section.id === 11).map(section => Buffer.from(section.payload)),
    };
  });
  return fullSets;
}

const cuts = new Map();
async function kernelCut(value) {
  if (value.length < 8 || cuts.has(value)) return cuts.get(value) ?? false;
  let same = false;
  let bytes = null;
  try {
    if ([...value].every(ch => ch.charCodeAt(0) < 256)) bytes = wasmBytes(value);
  } catch {
    bytes = null;
  }
  if (bytes && bytes[0] === 0 && bytes[1] === 0x61 && bytes[2] === 0x73 && bytes[3] === 0x6d &&
      WebAssembly.validate(bytes) && storedWasmText(bytes) === value) {
    const sections = wasmSections(bytes);
    if (sections && sections.every(section => section.id !== 0)) {
      const mod = new WebAssembly.Module(bytes);
      const exportKeys = WebAssembly.Module.exports(mod).map(item => item.name + ':' + item.kind);
      const importKeys = WebAssembly.Module.imports(mod).map(item => item.module + ':' + item.name + ':' + item.kind);
      const data = sections.filter(section => section.id === 11).map(section => Buffer.from(section.payload));
      same = kernelSets().some(full =>
        exportKeys.every(key => full.exports.has(key)) &&
        importKeys.every(key => full.imports.has(key)) &&
        data.every(chunk => full.data.some(known => known.equals(chunk)))
      );
    }
  }
  cuts.set(value, same);
  return same;
}

async function scriptWords(code) {
  const lines = [], put = (start, text) => lines.push({line: code.slice(0, start).split('\n').length, text});
  const tokens = acorn.tokenizer(code, {ecmaVersion: 'latest', sourceType: 'module', onComment: (block, text, start) => put(start, text)});
  for (const token of tokens) if (['string', 'template', 'regexp'].includes(token.type.label) &&
    !(['string', 'template'].includes(token.type.label) && (KERNEL_TEXT.has(token.value) || await kernelCut(token.value))))
    put(token.start, code.slice(token.start, token.end));
  return lines;
}

function sourceWords(code) {
  const ranges = [];
  for (const token of acorn.tokenizer(code, {ecmaVersion: 'latest', sourceType: 'module'}))
    if (['string', 'template'].includes(token.type.label) && KERNEL_TEXT.has(token.value)) ranges.push([token.start, token.end]);
  for (const [start, end] of ranges.reverse()) code = code.slice(0, start) + code.slice(start, end).replace(/[^\r\n]/g, ' ') + code.slice(end);
  return code.split('\n').map((text, index) => ({line: index + 1, text}));
}

export async function publicWordHits(directory) {
  const hits = [];
  const rootIsDist = /(?:^|[\\/])dist[\\/]?$/.test(resolve(directory));
  for (const entry of await readdir(directory, {recursive: true, withFileTypes: true})) {
    const path = join(entry.parentPath ?? entry.path, entry.name), rel = relative(directory, path), posixRel = rel.replaceAll('\\', '/');
    if (!entry.isFile() || !TEXT.test(entry.name)) continue;
    const generated = rootIsDist || /^(?:integrations\/vscode\/)?dist\//.test(posixRel);
    if (generated && !SCRIPT.test(entry.name)) continue;
    const text = await readFile(path, 'utf8');
    const lines = generated ? await scriptWords(text) : SCRIPT.test(entry.name) ? sourceWords(text) : text.split('\n').map((line, index) => ({line: index + 1, text: line}));
    const cliEmdash = posixRel === 'dist/cli-emdash.mjs' || (rootIsDist && posixRel === 'cli-emdash.mjs');
    for (const {line, text: words} of lines) for (const [kind, pattern] of PRIVATE_WORDS) {
      const match = (kind === "another project's case or issue" && (posixRel.startsWith('examples/emdash/') || posixRel.startsWith('examples/wordpress/') || cliEmdash)
        ? /\bGutenberg\b|\bissue \d+|#\d{5}\b|\bPR \d+/ : pattern).exec(words);
      if (match) hits.push(rel + ':' + line + ': ' + kind + ' ("' + match[0] + '")');
    }
  }
  return hits;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const hits = await publicWordHits(resolve(process.argv[2] || '.'));
  for (const hit of hits) console.log(hit);
  process.exitCode = hits.length ? 1 : 0;
}

// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {publicWordHits} from './check-jxl-public-words.mjs';
import {KERNELS} from '../images/jxl/kernels-bytes.mjs';
import {BESPOKE_METER} from '../images/jxl/unified-meter-bytes.mjs';

const person = 'Bar' + 'ry', branch = 'ta' + 'sk/s10-release801-' + '20261031', date = '31 Oct' + 'ober', project = 'Guten' + 'berg', wp = 'Word' + 'Press';

async function stage(files) {
  const directory = await mkdtemp(join(tmpdir(), 'jxl-words-'));
  for (const [path, text] of Object.entries(files)) { await mkdir(join(directory, path, '..'), {recursive: true}); await writeFile(join(directory, path), text); }
  return directory;
}

test('generated dist scripts: literals and comments are read, minified names are not', async () => {
  const clean = 'let L8=1,C8=2;export const a=(e)=>{if(!e)throw new Error("Image dimensions exceed the configured limit.");return L8+C8};\n';
  const directory = await stage({
    'README.md': '# rapier-jxl\n',
    'dist/clean.mjs': clean,
    'dist/string.mjs': clean + `export const b="measured by ${person}";\n`,
    'dist/template.mjs': 'export const c=n=>`row ${n} from ' + branch + '`;\n',
    'dist/comment.mjs': ` \n// ${date}\nexport const d=1;\n`,
    'dist/regexp.mjs': `export const e=/${project}/;\n`,
    'dist/data.wasm': person,
  });
  try {
    const hits = await publicWordHits(directory);
    assert.deepEqual(hits.map(hit => hit.split(':')[0]).sort(), ['dist/comment.mjs', 'dist/regexp.mjs', 'dist/string.mjs', 'dist/template.mjs']);
    assert.ok(hits.some(hit => hit.startsWith('dist/string.mjs:2: a person or lab')), hits.join('\n'));
    assert.ok(hits.some(hit => hit.startsWith('dist/comment.mjs:2: a date of work')), hits.join('\n'));
  } finally { await rm(directory, {recursive: true, force: true}); }
});

test('a clean stage has no hits', async () => {
  const directory = await stage({'README.md': '# rapier-jxl\n', 'dist/index.mjs': '/*! rapier-jxl 8.0.1 | MIT */\nexport const P8=a=>a;\n'});
  try { assert.deepEqual(await publicWordHits(directory), []); } finally { await rm(directory, {recursive: true, force: true}); }
});

test('examples/wordpress allows the host platform name while rejecting issue references', async () => {
  const directory = await stage({
    'examples/wordpress/README.md': `# JPEG XL Image Optimizer for ${wp}\n`,
    'examples/wordpress/bad.md': `See ${project} issue 42.\n`,
  });
  try {
    const hits = await publicWordHits(directory);
    assert.ok(!hits.some(hit => hit.startsWith('examples/wordpress/README.md:')), hits.join('\n'));
    assert.ok(hits.some(hit => hit.startsWith('examples/wordpress/bad.md:1:')), hits.join('\n'));
  } finally { await rm(directory, {recursive: true, force: true}); }
});

test('numbered job IDs in GPU labels and cache keys stay private', async () => {
  const job = 'A' + 'S' + 160, lower = job.toLowerCase();
  const labels = ['MA resident samples', 'MA histogram batch', 'MA resident count and integer pricing',
    'MA exact integer pricing setup', 'sparse MA setup', 'sparse MA exact proposals'];
  const directory = await stage({
    'dist/labels.mjs': labels.map((label, i) => `export const label${i}=${JSON.stringify(job + ' ' + label)};\n`).join(''),
    'dist/cache.mjs': 'export const key=n=>`' + lower + '-ma-batch-u32-v1-wg${n}`;\n',
    'dist/names.mjs': `const ${job}=1;export const value=${job};\n`,
    'dist/boundaries.mjs': 'export const words=' + JSON.stringify('B' + job + ' ' + job + 'name') + ';\n',
    'README.md': 'A' + 'S' + 261 + '\n',
  });
  try {
    const hits = await publicWordHits(directory);
    assert.equal(hits.length, labels.length + 2, hits.join('\n'));
    for (let i = 0; i < labels.length; i++) assert.ok(hits.some(hit => hit.startsWith(`dist/labels.mjs:${i + 1}: a job`)), hits.join('\n'));
    assert.ok(hits.some(hit => hit.startsWith('dist/cache.mjs:1: a job')), hits.join('\n'));
    assert.ok(hits.some(hit => hit.startsWith('README.md:1: a job')), hits.join('\n'));
  } finally { await rm(directory, {recursive: true, force: true}); }
});

test('exact generated kernel text is binary; altered kernels and ordinary words remain checked', async () => {
  const template = '`' + KERNELS.replace(/[\\`]/g, '\\$&').replace(/\$\{/g, '\\${').replace(/\r/g, '\\r') + '`';
  const directory = await stage({
    'dist/kernel.mjs': 'export const bytes=' + JSON.stringify(KERNELS) + ';\n',
    'dist/template-kernel.mjs': 'export const bytes=' + template + ';\n',
    'dist/altered.mjs': 'export const bytes=' + JSON.stringify(KERNELS + ' ' + person) + ';\n',
    'dist/altered-job.mjs': 'export const bytes=' + JSON.stringify(KERNELS + ' A' + 'S' + 160) + ';\n',
    'dist/words.mjs': 'export const note="L8";\n',
    'README.md': 'L8\n',
  });
  try {
    const hits = await publicWordHits(directory);
    assert.deepEqual([...new Set(hits.map(hit => hit.split(':')[0]))].sort(), ['README.md', 'dist/altered-job.mjs', 'dist/altered.mjs', 'dist/words.mjs']);
    assert.ok(hits.some(hit => hit.startsWith('dist/altered.mjs:1: a person or lab')));
    assert.ok(hits.some(hit => hit.startsWith('dist/altered-job.mjs:1: a job')));
  } finally { await rm(directory, {recursive: true, force: true}); }
});

test('public source exempts only exact binary tokens and still reads identifiers and prose', async () => {
  const directory = await stage({
    'src/kernel.mjs': 'export const bytes=' + JSON.stringify(KERNELS) + ';\n',
    'src/altered.mjs': 'export const bytes=' + JSON.stringify(KERNELS + ' ' + person) + ';\n',
    'src/identifier.mjs': 'export const ' + person + '=1;\n',
    'src/comment.mjs': 'export const bytes=' + JSON.stringify(KERNELS) + ';\n// ' + date + '\n',
    'src/string.mjs': 'export const note="' + person + '";\n',
  });
  try {
    const hits = await publicWordHits(directory);
    assert.deepEqual([...new Set(hits.map(hit => hit.split(':')[0]))].sort(),
      ['src/altered.mjs', 'src/comment.mjs', 'src/identifier.mjs', 'src/string.mjs']);
    assert.ok(hits.some(hit => hit.startsWith('src/comment.mjs:2:')));
  } finally { await rm(directory, {recursive: true, force: true}); }
});

test("the extension's bundled scripts are read as generated scripts: names pass, strings do not", async () => {
  const directory = await stage({
    'integrations/vscode/dist/worker.js': 'let L8=1;(()=>{console.log(L8,"a plain message")})();\n',
    'integrations/vscode/dist/webview.js': `(()=>{console.log("measured by ${person}")})();\n`
  });
  try {
    const hits = await publicWordHits(directory);
    assert.equal(hits.length, 1);
    assert.match(hits[0], /^integrations\/vscode\/dist\/webview\.js:1: a person or lab/);
  } finally { await rm(directory, {recursive: true, force: true}); }
});

const asciiEscaped = text => '"' + [...text].map(ch => {
  const code = ch.codePointAt(0);
  if (ch === '\\') return '\\\\';
  if (ch === '"') return '\\"';
  if (ch === '\n') return '\\n';
  if (ch === '\r') return '\\r';
  if (ch === '\t') return '\\t';
  if (code < 0x20 || code >= 0x7f) return '\\x' + code.toString(16).toUpperCase().padStart(2, '0');
  return ch;
}).join('') + '"';

test('exact generated unified meter bytes pass in dist, worker and source; appended or changed bytes fail', async () => {
  const l8 = 'L' + 8, llm = 'Ll' + 'm';
  const template = '`' + BESPOKE_METER.replace(/[\\`]/g, '\\$&').replace(/\$\{/g, '\\${').replace(/\r/g, '\\r') + '`';
  const changed = (BESPOKE_METER[0] === 'X' ? 'Y' : 'X') + BESPOKE_METER.slice(1);
  const directory = await stage({
    'dist/meter.mjs': 'export const meter=' + JSON.stringify(BESPOKE_METER) + ';\n',
    'dist/meter-template.mjs': 'export const meter=' + template + ';\n',
    'integrations/vscode/dist/worker.js': 'export const meter=' + asciiEscaped(BESPOKE_METER) + ';\n',
    'src/meter.mjs': 'export const meter=' + JSON.stringify(BESPOKE_METER) + ';\n',
    'dist/meter-appended.mjs': 'export const meter=' + JSON.stringify(BESPOKE_METER + ' ') + ';\n',
    'dist/meter-changed.mjs': 'export const meter=' + JSON.stringify(changed) + ';\n',
    'integrations/vscode/dist/worker-changed.js': 'export const meter=' + asciiEscaped(changed) + ';\n',
    'src/meter-changed.mjs': 'export const meter=' + JSON.stringify(changed) + ';\n',
  });
  try {
    const hits = await publicWordHits(directory);
    assert.deepEqual([...new Set(hits.map(hit => hit.split(':')[0]))].sort(), [
      'dist/meter-appended.mjs',
      'dist/meter-changed.mjs',
      'integrations/vscode/dist/worker-changed.js',
      'src/meter-changed.mjs',
    ], hits.join('\n'));
    assert.ok(hits.some(hit => hit === `dist/meter-appended.mjs:1: a job ("${l8}")`), hits.join('\n'));
    assert.ok(hits.some(hit => hit === `dist/meter-appended.mjs:1: an AI note ("${llm}")`), hits.join('\n'));
    assert.ok(hits.some(hit => hit === `dist/meter-changed.mjs:1: a job ("${l8}")`), hits.join('\n'));
    assert.ok(hits.some(hit => hit === `dist/meter-changed.mjs:1: an AI note ("${llm}")`), hits.join('\n'));
    assert.ok(hits.some(hit => hit === `integrations/vscode/dist/worker-changed.js:1: a job ("${l8}")`), hits.join('\n'));
    assert.ok(hits.some(hit => hit === `src/meter-changed.mjs:1: a job ("${l8}")`), hits.join('\n'));
  } finally { await rm(directory, {recursive: true, force: true}); }
});

test('real numbered and two-letter job IDs still fail in strings, comments, prose and worker scripts', async () => {
  const job = 'A' + 'S' + 402, lower = job.toLowerCase();
  const l8 = 'L' + 8, h8 = 'H' + 8;
  const directory = await stage({
    'dist/job-string.mjs': `export const msg="complete fitted ${job} scale";\nexport const id="${lower}:abc";\n`,
    'dist/job-comment.mjs': `// fitted by ${job}\nexport const ok=1;\n`,
    'dist/l-comment.mjs': `// measured by ${l8}\nexport const ok=1;\n`,
    'dist/h-comment.mjs': `// measured by ${h8}\nexport const ok=1;\n`,
    'dist/h-string.mjs': `export const tag="${h8}";\n`,
    'integrations/vscode/dist/worker.js': `export const a="${l8}",b="${h8}",c="${job}";\n`,
    'README.md': `Measured on ${l8}.\nMeasured on ${h8}.\n`,
  });
  try {
    const hits = await publicWordHits(directory);
    assert.ok(hits.some(hit => hit === `dist/job-string.mjs:1: a job ("${job}")`), hits.join('\n'));
    assert.ok(hits.some(hit => hit === `dist/job-string.mjs:2: a job ("${lower}")`), hits.join('\n'));
    assert.ok(hits.some(hit => hit === `dist/job-comment.mjs:1: a job ("${job}")`), hits.join('\n'));
    assert.ok(hits.some(hit => hit === `dist/l-comment.mjs:1: a job ("${l8}")`), hits.join('\n'));
    assert.ok(hits.some(hit => hit === `dist/h-comment.mjs:1: a job ("${h8}")`), hits.join('\n'));
    assert.ok(hits.some(hit => hit === `dist/h-string.mjs:1: a job ("${h8}")`), hits.join('\n'));
    assert.ok(hits.some(hit => hit === `integrations/vscode/dist/worker.js:1: a job ("${l8}")`), hits.join('\n'));
    assert.ok(hits.some(hit => hit === `integrations/vscode/dist/worker.js:1: a job ("${h8}")`), hits.join('\n'));
    assert.ok(hits.some(hit => hit === `integrations/vscode/dist/worker.js:1: a job ("${job}")`), hits.join('\n'));
    assert.ok(hits.some(hit => hit === `README.md:1: a job ("${l8}")`), hits.join('\n'));
    assert.ok(hits.some(hit => hit === `README.md:2: a job ("${h8}")`), hits.join('\n'));
  } finally { await rm(directory, {recursive: true, force: true}); }
});

test('passing dist directly as the root folder treats its scripts as generated', async () => {
  const clean = 'let L8=1,W8=2,P8=3,H8=4;export const run=x=>x+L8+W8+P8+H8;\n';
  const directory = await stage({
    'dist/clean.mjs': clean,
    'dist/bad.mjs': clean + `export const note="measured by ${person}";\n`,
  });
  try {
    const hits = await publicWordHits(join(directory, 'dist'));
    assert.equal(hits.length, 1, hits.join('\n'));
    assert.match(hits[0], /^bad\.mjs:2: a person or lab/);
  } finally { await rm(directory, {recursive: true, force: true}); }
});

test('generated Wasm kernel cuts pass without binaryen while custom or foreign data sections fail', async () => {
  const {BA_KERNELS} = await import('../images/jxl/butteraugli-kernels-bytes.mjs');
  const {KEY, storedWasmByte, storedWasmText} = await import('../images/jxl/wasm-text.mjs');
  const encodePlain = text => Uint8Array.from([...text].map(ch => storedWasmByte(ch.charCodeAt(0) ^ KEY)));
  const raw8 = encodePlain(' ' + 'L' + 8 + '     ');
  const body = Uint8Array.from([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    0x01, 0x04, 0x01, 0x60, 0x00, 0x00,
    0x03, 0x02, 0x01, 0x00,
    0x07, 0x0e, 0x01, 0x0a, ...Buffer.from('srgbLevels'), 0x00, 0x00,
    0x0a, 0x0e, 0x01, 0x0c, 0x00, 0x44, ...raw8, 0x1a, 0x0b,
  ]);
  assert.ok(WebAssembly.validate(body));
  const cutText = storedWasmText(body);
  assert.ok(cutText.includes('L' + 8), cutText);

  const payload = Uint8Array.from([0x04, ...Buffer.from('note'), ...raw8]);
  const withCustom = Uint8Array.from([...body, 0x00, payload.length, ...payload]);
  assert.ok(WebAssembly.validate(withCustom));
  const customText = storedWasmText(withCustom);
  assert.ok(customText.includes('L' + 8), customText);

  const prefix = body.subarray(0, 34), codeSec = body.subarray(34);
  const dataCount = Uint8Array.from([0x0c, 0x01, 0x01]);
  const dataSec = Uint8Array.from([0x0b, 0x0b, 0x01, 0x01, 0x08, ...raw8]);
  const foreignDataWasm = Uint8Array.from([...prefix, ...dataCount, ...codeSec, ...dataSec]);
  assert.ok(WebAssembly.validate(foreignDataWasm));
  const foreignDataText = storedWasmText(foreignDataWasm);
  assert.ok(foreignDataText.includes('L' + 8), foreignDataText);

  const saved = process.env.BINARYEN_MODULE;
  delete process.env.BINARYEN_MODULE;
  const directory = await stage({
    'dist/cut.mjs': 'export const k=' + JSON.stringify(cutText) + ';\n',
    'dist/ba.mjs': 'export const ba=' + JSON.stringify(BA_KERNELS) + ';\n',
    'dist/custom.mjs': 'export const bad=' + JSON.stringify(customText) + ';\n',
    'dist/foreign-data.mjs': 'export const badData=' + JSON.stringify(foreignDataText) + ';\n',
    'src/ba.mjs': 'export const ba=' + JSON.stringify(BA_KERNELS) + ';\n',
  });
  try {
    const hits = await publicWordHits(directory);
    assert.deepEqual([...new Set(hits.map(hit => hit.split(':')[0]))].sort(), ['dist/custom.mjs', 'dist/foreign-data.mjs'], hits.join('\n'));
    const directDistHits = await publicWordHits(join(directory, 'dist'));
    assert.deepEqual([...new Set(directDistHits.map(hit => hit.split(':')[0]))].sort(), ['custom.mjs', 'foreign-data.mjs'], directDistHits.join('\n'));
  } finally {
    if (saved !== undefined) process.env.BINARYEN_MODULE = saved;
    await rm(directory, {recursive: true, force: true});
  }
});

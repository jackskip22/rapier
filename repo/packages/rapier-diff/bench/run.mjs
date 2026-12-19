// SPDX-License-Identifier: MIT
import {readFile, writeFile, mkdir, readdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {execFileSync} from 'node:child_process';
import {resolve, join} from 'node:path';
import {tmpdir, cpus} from 'node:os';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {Worker, isMainThread, parentPort, workerData} from 'node:worker_threads';

const here = fileURLToPath(new URL('.', import.meta.url));
const deps = resolve(process.env.RAPIER_BENCH_DEPS || join(here, '../node_modules'));
const require = createRequire(join(deps, '../package.json'));
const cache = resolve(process.env.RAPIER_BENCH_CACHE || join(tmpdir(), 'rapier-diff-bench'));
const digest = value => createHash('sha256').update(value).digest('hex');
const median = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

function ranges(parts) {
  const edits = []; let a = 0, b = 0, current;
  for (const [op, text] of parts) {
    if (!op) { a += text.length; b += text.length; current = null; continue; }
    if (!current) edits.push(current = {before: [a, a], after: [b, b]});
    if (op < 0) a += text.length; else b += text.length;
    current.before[1] = a; current.after[1] = b;
  }
  return edits;
}
function metrics(a, b, edits) {
  let x = 0, y = 0, changed = 0, splitEdges = 0;
  const word = /[\p{L}\p{M}\p{N}_]/u;
  for (const e of edits) {
    if (e.before[0] < x || e.after[0] < y || a.slice(x, e.before[0]) !== b.slice(y, e.after[0])) throw Error('Non-exact edit gaps');
    for (const [text, span] of [[a, e.before], [b, e.after]]) {
      changed += span[1] - span[0];
      for (const at of new Set(span)) if (word.test(text[at - 1] || '') && word.test(text[at] || '')) splitEdges++;
    }
    x = e.before[1]; y = e.after[1];
  }
  if (a.slice(x) !== b.slice(y)) throw Error('Non-exact suffix');
  return {edits: edits.length, changedUtf16: changed, splitWordEdges: splitEdges, exact: true};
}

if (!isMainThread) {
  const {engine, tasks, trials, warmups} = workerData;
  let run;
  if (engine === 'rapier' || engine === 'baseline') {
    const entry = engine === 'baseline' ? resolve(process.env.RAPIER_BENCH_BASELINE, 'index.mjs') : resolve(here, '../index.mjs');
    const {diff} = await import(pathToFileURL(entry));
    run = (a, b, task) => diff(a, b, {as: task.corpus === 'code' ? 'code' : 'prose'}).edits;
  } else if (engine === 'rapier/lines') {
    const {diffLines, diffWords} = await import('../lines.mjs');
    run = (a, b, task) => ranges((task.lines ? diffLines(a, b) : diffWords(a, b)).map(p => [p.added ? 1 : p.removed ? -1 : 0, p.value]));
  } else if (engine === 'jsdiff') {
    const lib = require('diff');
    run = (a, b, task) => {
      const parts = (task.lines ? lib.diffLines : lib.diffWordsWithSpace)(a, b, {timeout: 10000});
      if (!parts) throw Error('jsdiff exceeded 10 seconds');
      return ranges(parts.map(p => [p.added ? 1 : p.removed ? -1 : 0, p.value]));
    };
  } else {
    const Engine = require('diff-match-patch'), lib = new Engine(); lib.Diff_Timeout = 0;
    run = (a, b) => { const parts = lib.diff_main(a, b); lib.diff_cleanupSemantic(parts); return ranges(parts); };
  }
  for (const task of tasks) {
    parentPort.postMessage({start: task.id});
    const a = await readFile(join(cache, task.a), 'utf8'), b = await readFile(join(cache, task.b), 'utf8');
    try {
      for (let i = 0; i < warmups; i++) run(a, b, task);
      const times = []; let out;
      for (let i = 0; i < trials; i++) { const start = performance.now(); out = run(a, b, task); times.push(performance.now() - start); }
      parentPort.postMessage({row: {id: task.id, group: task.group, engine, beforeBytes: Buffer.byteLength(a), afterBytes: Buffer.byteLength(b),
        medianMs: median(times), samplesMs: times, ...metrics(a, b, out)}});
    } catch (e) { parentPort.postMessage({row: {id: task.id, group: task.group, engine, error: e.message}}); }
  }
} else {
  await mkdir(cache, {recursive: true});
  const manifest = JSON.parse(await readFile(join(here, 'corpus.json'), 'utf8'));
  const tasks = [];
  for (const pair of manifest.pairs) {
    for (const record of [pair.before, pair.after]) {
      const file = join(cache, record.sha256 + '.txt');
      let bytes = await readFile(file).catch(() => null);
      if (!bytes) {
        bytes = execFileSync('curl', ['-fsSL', '--retry', '2', '--max-time', '60', record.url], {maxBuffer: 16 * 1024 * 1024});
        if (digest(bytes) !== record.sha256 || bytes.length !== record.bytes) throw Error('Corpus mismatch: ' + record.url);
        await writeFile(file, bytes);
      }
      if (digest(bytes) !== record.sha256 || bytes.length !== record.bytes) throw Error('Cache mismatch: ' + file);
    }
    tasks.push({id: pair.id, corpus: pair.corpus, group: pair.corpus === 'code' ? 'Code revisions (16)' : 'Prose revisions (15)',
      a: pair.before.sha256 + '.txt', b: pair.after.sha256 + '.txt'});
  }
  const largeSource = await readFile(join(cache, tasks.find(t => t.id === 'nodejs-node-English-1').a), 'utf8');
  const repeatedSource = Buffer.from(largeSource.repeat(Math.ceil(1048576 / Buffer.byteLength(largeSource))));
  let end = 1048576; while ((repeatedSource[end] & 0xc0) === 0x80) end--;
  const large = repeatedSource.subarray(0, end).toString('utf8') + ' '.repeat(1048576 - end);
  function scattered(text, count) {
    const changes = [];
    for (let i = 0; i < count; i++) {
      const from = Math.floor((i + .5) * text.length / count), m = /[A-Za-z_]{4,}/.exec(text.slice(from));
      if (m) changes.push([from + m.index, m[0].length]);
    }
    for (const [at, length] of changes.reverse()) text = text.slice(0, at) + 'revised_' + text.slice(at, at + length) + text.slice(at + length);
    return text;
  }
  const codeSource = await readFile(join(cache, tasks.find(t => t.id === 'torvalds-linux-c-2').a), 'utf8');
  const sourceLines = codeSource.trimEnd().split('\n');
  const code = Array.from({length: 20000}, (_, i) => sourceLines[i % sourceLines.length]).join('\n') + '\n';
  const repeated = Array.from({length: 20000}, () => 'const value = computeDefaultItem();\n');
  for (const [id, group, a, b, lines] of [
    ['1mb', '1 MiB prose, 50 scattered edits', large, scattered(large, 50), false],
    ['20000', '20,000 code lines, 80 scattered edits', code, scattered(code, 80), true],
    ['repetitive', '20,000 repetitive lines, every seventh edited', repeated.join(''), repeated.map((s, i) => i % 7 ? s : s.replace('Default', 'Custom')).join(''), true],
  ]) {
    await writeFile(join(cache, id + '-a.txt'), a); await writeFile(join(cache, id + '-b.txt'), b);
    tasks.push({id, group, corpus: lines ? 'code' : 'documents', a: id + '-a.txt', b: id + '-b.txt', lines});
  }
  const engines = ['rapier', 'rapier/lines', 'jsdiff', 'diff-match-patch'];
  if (process.env.RAPIER_BENCH_BASELINE) engines.push('baseline');
  const trials = Number(process.env.RAPIER_BENCH_TRIALS || 5), warmups = Number(process.env.RAPIER_BENCH_WARMUPS || 5), rows = [];
  if (![trials, warmups].every(n => Number.isSafeInteger(n) && n > 0)) throw Error('Trials and warmups must be positive integers');
  for (const engine of engines) await new Promise((done, fail) => {
    const worker = new Worker(new URL(import.meta.url), {workerData: {engine, tasks, trials, warmups}});
    let timer, current;
    worker.on('message', message => {
      if (message.start) {
        current = message.start; clearTimeout(timer);
        timer = setTimeout(() => { worker.terminate(); fail(Error(engine + ' timed out on ' + current)); }, 120000);
      } else { rows.push(message.row); process.stderr.write(engine + ' ' + message.row.id + ': ' + (message.row.error || message.row.medianMs.toFixed(2) + ' ms') + '\n'); }
    });
    worker.on('error', fail); worker.on('exit', code => { clearTimeout(timer); code ? fail(Error('Worker exited ' + code)) : done(); });
  });
  const groups = [...new Set(tasks.map(t => t.group))], table = [];
  for (const group of groups) for (const engine of engines) {
    const own = rows.filter(r => r.group === group && r.engine === engine), good = own.filter(r => !r.error);
    table.push({group, engine, cases: own.length, failures: own.length - good.length,
      medianMs: good.reduce((sum, r) => sum + r.medianMs, 0), edits: good.reduce((sum, r) => sum + r.edits, 0),
      changedUtf16: good.reduce((sum, r) => sum + r.changedUtf16, 0), splitWordEdges: good.reduce((sum, r) => sum + r.splitWordEdges, 0)});
  }
  const versions = Object.fromEntries(['diff', 'diff-match-patch'].map(name => [name, require(name + '/package.json').version]));
  versions['rapier-diff'] = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).version;
  const sourceSha256 = {};
  for (const name of (await readdir(new URL('../', import.meta.url))).filter(name => name.endsWith('.mjs')).sort())
    sourceSha256[name] = digest(await readFile(new URL('../' + name, import.meta.url)));
  console.log(JSON.stringify({node: process.version, cpu: cpus()[0]?.model, warmups, trials, versions, manifestSha256: digest(await readFile(join(here, 'corpus.json'))),
    scriptSha256: digest(await readFile(fileURLToPath(import.meta.url))), sourceSha256,
    method: 'Warmup count recorded; median of trials per pair, summed per corpus. Exact gaps checked. Word splits are edges inside letter/number/mark runs; changed UTF-16 measures marked source. DMP semantic cleanup, no internal timeout. jsdiff preserves whitespace; lines APIs on 20,000-line cases. Native/caller work is outside Rapier search limit.',
    table, rows}, null, 2));
  if (rows.some(r => r.error)) process.exitCode = 1;
}

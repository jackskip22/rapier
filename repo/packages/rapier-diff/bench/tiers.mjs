// SPDX-License-Identifier: MIT
import {readFile, writeFile, mkdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {execFileSync} from 'node:child_process';
import {resolve, join} from 'node:path';
import {tmpdir, cpus} from 'node:os';
import {fileURLToPath} from 'node:url';
import {diff, merge} from '../index.mjs';
import {diffWords} from '../lines.mjs';
import {restore, restoreEdits} from '../restore.mjs';
import {toPatch} from '../patch.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const deps = resolve(process.env.RAPIER_BENCH_DEPS || join(here, '../node_modules'));
const require = createRequire(join(deps, '../package.json')), jsdiff = require('diff'), DMP = require('diff-match-patch');
const cache = resolve(process.env.RAPIER_BENCH_CACHE || join(tmpdir(), 'rapier-diff-bench'));
const trials = Number(process.env.RAPIER_BENCH_TRIALS || 5), warmups = Number(process.env.RAPIER_BENCH_WARMUPS || 3);
const digest = value => createHash('sha256').update(value).digest('hex');
const median = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const dmp = new DMP(); dmp.Diff_Timeout = 0;

const runs = {
  rapier: (a, b, as) => { const {edits} = diff(a, b, {as}); const out = []; let x = 0;
    for (const e of edits) { out.push([0, a.slice(x, e.before[0])], [-1, a.slice(...e.before)], [1, b.slice(...e.after)]); x = e.before[1]; }
    out.push([0, a.slice(x)]); return out; },
  'rapier/lines': (a, b) => diffWords(a, b).map(p => [p.added ? 1 : p.removed ? -1 : 0, p.value]),
  jsdiff: (a, b) => { const parts = jsdiff.diffWordsWithSpace(a, b, {timeout: 10000}); if (!parts) throw Error('jsdiff exceeded 10 seconds');
    return parts.map(p => [p.added ? 1 : p.removed ? -1 : 0, p.value]); },
  'diff-match-patch': (a, b) => { const parts = dmp.diff_main(a, b); dmp.diff_cleanupSemantic(parts); return parts; },
};
const exact = (a, b, parts) => parts.filter(([op]) => op <= 0).map(p => p[1]).join('') === a && parts.filter(([op]) => op >= 0).map(p => p[1]).join('') === b;

async function corpus() {
  await mkdir(cache, {recursive: true});
  const manifest = JSON.parse(await readFile(join(here, 'corpus.json'), 'utf8')), text = {};
  for (const pair of manifest.pairs) {
    const sides = [];
    for (const record of [pair.before, pair.after]) {
      const file = join(cache, record.sha256 + '.txt');
      let bytes = await readFile(file).catch(() => null);
      if (!bytes) { bytes = execFileSync('curl', ['-fsSL', '--retry', '2', '--max-time', '60', record.url], {maxBuffer: 16 << 20}); await writeFile(file, bytes); }
      if (digest(bytes) !== record.sha256 || bytes.length !== record.bytes) throw Error('Corpus mismatch: ' + record.url);
      sides.push(bytes.toString('utf8'));
    }
    (text[pair.corpus] ||= []).push(sides);
  }
  return text;
}

function windows(pairs, size, count) {
  const a = pairs.map(p => p[0]).join('\n'), b = pairs.map(p => p[1]).join('\n'), equal = [];
  let x = 0, y = 0;
  for (const [op, text] of dmp.diff_main(a, b)) {
    if (!op) equal.push([x, y, text.length]);
    if (op <= 0) x += text.length; if (op >= 0) y += text.length;
  }
  const cuts = [[0, 0]];
  for (const [x0, y0, length] of equal) for (let i = a.indexOf('\n', x0); i >= 0 && i < x0 + length - 1; i = a.indexOf('\n', i + 1)) cuts.push([i + 1, y0 + i + 1 - x0]);
  cuts.push([a.length, b.length]);
  const out = [];
  for (let i = 0; i < cuts.length - 1 && out.length < count;) {
    let j = i + 1;
    while (j < cuts.length - 1 && Buffer.byteLength(a.slice(cuts[i][0], cuts[j][0])) < size) j++;
    const before = a.slice(cuts[i][0], cuts[j][0]), after = b.slice(cuts[i][1], cuts[j][1]);
    if (before !== after && Buffer.byteLength(before) >= size) out.push([before, after]);
    i = j;
  }
  return out;
}

function time(f) {
  for (let i = 0; i < warmups; i++) f();
  const samples = []; let out;
  for (let i = 0; i < trials; i++) { const start = performance.now(); out = f(); samples.push(performance.now() - start); }
  return {ms: median(samples), out};
}

function branches(a, b) {
  const hunks = []; let x = 0;
  const parts = dmp.diff_main(a, b); dmp.diff_cleanupSemantic(parts);
  for (const [op, text] of parts) {
    if (op && hunks.length && hunks.at(-1).open) { const h = hunks.at(-1); if (op < 0) h.removed += text; else { h.inserted += text; h.added.push(text); } }
    else if (op) hunks.push({at: x, removed: op < 0 ? text : '', inserted: op > 0 ? text : '', added: op > 0 ? [text] : [], open: true});
    else if (hunks.length) {
      const h = hunks.at(-1);
      if (!/\n[^\n]*\n/.test(text)) { h.removed += text; h.inserted += text; x += text.length; continue; }
      h.open = false;
    }
    if (op <= 0) x += text.length;
  }
  const apply = (keep, alt = h => h.inserted) => {
    let out = '', at = 0;
    for (const [i, h] of hunks.entries()) { out += a.slice(at, h.at) + (keep(i) ? alt(h) : h.removed); at = h.at + h.removed.length; }
    return out + a.slice(at);
  };
  return {hunks: hunks.length, list: hunks, mine: apply(i => i % 2 === 0), theirs: apply(i => i % 2 === 1), apply};
}

function merges(a, b) {
  const {hunks, list, mine, theirs, apply} = branches(a, b);
  if (hunks < 2) return null;
  const row = {hunks};
  const m = time(() => merge(a, mine, theirs)).out;
  row.rapier = {clean: m.conflicts.length === 0 && m.text === b, conflicts: m.conflicts.length};
  const [dmpText, applied] = dmp.patch_apply(dmp.patch_make(a, theirs), mine);
  row['diff-match-patch'] = {clean: dmpText === b && applied.every(Boolean), failedHunks: applied.filter(ok => !ok).length};
  const jsText = jsdiff.applyPatch(mine, jsdiff.structuredPatch('a', 'a', a, theirs));
  row.jsdiff = {clean: jsText === b, refused: jsText === false};
  const contested = list.filter(h => h.inserted), other = apply(() => true, h => h.inserted ? '\u2e3b' : '');
  const c = merge(a, b, other), kept = c.text + '\0' + c.conflicts.map(x => x.theirs).join('\0');
  row.conflicting = {contested: contested.length, conflicts: c.conflicts.length,
    mineKept: contested.every(h => h.added.every(text => c.text.includes(text))), theirsKept: kept.split('\u2e3b').length - 1 >= contested.length};
  return row;
}

const text = await corpus(), report = {node: process.version, cpu: cpus()[0]?.model, warmups, trials,
  versions: {'rapier-diff': JSON.parse(await readFile(join(here, '../package.json'), 'utf8')).version, diff: require('diff/package.json').version,
    'diff-match-patch': require('diff-match-patch/package.json').version}, tiers: [], merges: []};
for (const [label, size, count] of [['1 KB', 1024, 40], ['100 KB', 102400, 8], ['1 MiB', 1048576, 1]]) for (const name of ['documents', 'code']) {
  const cut = windows(text[name], size, count), engines = Object.keys(runs), totals = Object.fromEntries(engines.map(e => [e, 0]));
  let restored = 0, patched = 0;
  for (const [n, [a, b]] of cut.entries()) {
    for (const k of engines.keys()) {
      const engine = engines[(k + n) % engines.length], {ms, out} = time(() => runs[engine](a, b, name === 'code' ? 'code' : 'prose'));
      if (!exact(a, b, out)) throw Error(engine + ' is not exact on ' + name + ' ' + label);
      totals[engine] += ms;
    }
    const result = diff(a, b), ids = result.changes.map(c => c.id);
    let replay = b;
    for (const {pos, removed, inserted} of restoreEdits(a, b, result, ids)) replay = replay.slice(0, pos) + inserted + replay.slice(pos + removed.length);
    if (Buffer.compare(Buffer.from(restore(a, b, result, ids)), Buffer.from(a)) || restore(a, b, result, []) !== b || replay !== a) throw Error('restore is not exact');
    restored++;
    if (jsdiff.applyPatch(a, toPatch(a, b)) !== b) throw Error('patch does not apply on ' + name + ' ' + label);
    patched++;
    if (label !== '1 MiB') { const row = merges(a, b); if (row) report.merges.push({tier: label, corpus: name, ...row}); }
  }
  report.tiers.push({tier: label, corpus: name, comparisons: cut.length, bytes: cut.reduce((s, [a]) => s + Buffer.byteLength(a), 0), restored, patched,
    meanMs: Object.fromEntries(engines.map(e => [e, totals[e] / cut.length]))});
  process.stderr.write(label + ' ' + name + ' ' + cut.length + '\n');
}
const sum = key => report.merges.reduce((s, r) => s + (key(r) ? 1 : 0), 0);
report.mergeTotals = {cases: report.merges.length, rapierClean: sum(r => r.rapier.clean), dmpClean: sum(r => r['diff-match-patch'].clean),
  jsdiffClean: sum(r => r.jsdiff.clean), contested: sum(r => r.conflicting.contested > 0), conflictsKept: sum(r => r.conflicting.contested > 0 && r.conflicting.conflicts > 0 && r.conflicting.mineKept && r.conflicting.theirsKept)};

const fixed = (n, digits) => n.toFixed(digits);
const table = ['<!-- speed:start -->', '| Input | Comparisons | rapier-diff | rapier-diff/lines | jsdiff ' + report.versions.diff + ' | diff-match-patch ' + report.versions['diff-match-patch'] + ' |',
  '| --- | ---: | ---: | ---: | ---: | ---: |',
  ...report.tiers.map(t => `| ${t.tier} ${t.corpus} | ${t.comparisons} | ${['rapier', 'rapier/lines', 'jsdiff', 'diff-match-patch'].map(e => fixed(t.meanMs[e], t.tier === '1 KB' ? 3 : 2)).join(' | ')} |`),
  '<!-- speed:end -->'].join('\n');
if (process.argv.includes('--write')) {
  const path = join(here, '../README.md'), readme = await readFile(path, 'utf8'), pattern = /<!-- speed:start -->[^]*?<!-- speed:end -->/;
  if (!pattern.test(readme)) throw Error('README has no speed table');
  await writeFile(path, readme.replace(pattern, table));
}
console.log(JSON.stringify(report, null, 2));

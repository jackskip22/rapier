// SPDX-License-Identifier: MIT
import {existsSync, readFileSync, writeFileSync, mkdtempSync, rmSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join, resolve, dirname} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {decodePng, pngToRgba} from './jxl-gate/png.mjs';
import {builtPackage} from './jxl-gate/built-package.mjs';

const HERE = dirname(fileURLToPath(import.meta.url)), ROOT = resolve(HERE, '../..'), DATA = join(HERE, 'jxl-webp-guard');
export const EFFORTS = [
  {id: 'cap1', entry: 'capture', call: 'capture', options: {effort: 1}},
  {id: 'cap2', entry: 'capture', call: 'capture', options: {effort: 2}},
  {id: 'cap3', entry: 'capture', call: 'capture', options: {effort: 3}},
  {id: 'cap5', entry: 'capture', call: 'capture', options: {effort: 5}},
  {id: 'cc7', entry: 'capture-complete', call: 'capture', options: {effort: 7}},
  {id: 'up1', entry: 'upload', call: 'encode', options: {fidelity: 'exact', effort: 1}},
  {id: 'up2', entry: 'upload', call: 'encode', options: {fidelity: 'exact', effort: 2}},
  {id: 'up3', entry: 'upload', call: 'encode', options: {fidelity: 'exact', effort: 3}},
];

const tsv = file => {
  const [head, ...rows] = readFileSync(file, 'utf8').split('\n').filter(l => l && !l.startsWith('#'));
  const keys = head.split('\t');
  return rows.map(r => Object.fromEntries(r.split('\t').map((v, i) => [keys[i], v])));
};

export function loadSet() {
  return tsv(join(DATA, 'set.tsv')).map(row => {
    const bytes = readFileSync(join(ROOT, row.path)), sha = createHash('sha256').update(bytes).digest('hex');
    if (sha !== row.sha256) { console.error(`guard set changed: ${row.id} (${row.path}) is ${sha}, recorded ${row.sha256}`); process.exit(2); }
    return {...row, bytes, webp: row.webp === '-' ? null : +row.webp};
  });
}

const rgba = bytes => {
  const png = decodePng(bytes);
  if (png.depth !== 8) throw new Error('the guard set is 8-bit');
  const d = pngToRgba(png);
  return {data: new Uint8Array(d.buffer, d.byteOffset, d.byteLength), width: png.width, height: png.height};
};

async function loadPackage(dir) {
  const pj = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')), modules = {};
  for (const name of ['capture', 'capture-complete', 'upload', 'decode']) {
    const exp = pj.exports?.['./' + name];
    if (!exp) continue;
    modules[name] = await import(pathToFileURL(join(dir, typeof exp === 'string' ? exp : exp.node || exp.import)).href);
  }
  const decode = modules.decode?.decode;
  if (decode) for (const name of ['capture-complete', 'upload']) try { modules[name]?.configureDecoder?.(decode); } catch {}
  return {version: pj.version, name: pj.name, modules};
}

export async function measure(dir, set, efforts = EFFORTS, log = () => {}) {
  const pkg = await loadPackage(dir), rows = [];
  for (const picture of set) {
    const input = rgba(picture.bytes), row = {id: picture.id, webp: picture.webp, bytes: {}, ms: {}};
    for (const e of efforts) {
      const fn = pkg.modules[e.entry]?.[e.call];
      row.bytes[e.id] = row.ms[e.id] = null;
      if (!fn) continue;
      const call = async options => { const t = performance.now(), r = await fn({...input, data: input.data.slice()}, options); return [performance.now() - t, (r.bytes ?? r).length]; };
      try {
        [row.ms[e.id], row.bytes[e.id]] = await call(structuredClone(e.options)).catch(error => {
          if (e.entry === 'capture' && /Unknown capture option: effort/.test(error.message)) { pkg.oneCaptureEffort = true; return call({}); }
          throw error;
        });
      } catch (error) { row.error = (row.error ? row.error + '; ' : '') + e.id + ': ' + (error.code || error.message).slice(0, 80); }
    }
    rows.push(row); log(row);
  }
  return {version: pkg.version, name: pkg.name, rows, oneCaptureEffort: !!pkg.oneCaptureEffort};
}

const median = values => { const s = [...values].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

export function summarize(rows, efforts = EFFORTS) {
  const out = {};
  for (const e of efforts) {
    const have = rows.filter(r => r.bytes[e.id] != null);
    if (have.length !== rows.length) { out[e.id] = null; continue; }
    const paired = rows.filter(r => r.webp), ours = paired.reduce((s, r) => s + r.bytes[e.id], 0), webp = paired.reduce((s, r) => s + r.webp, 0);
    out[e.id] = {total: rows.reduce((s, r) => s + r.bytes[e.id], 0), pairedTotal: ours, webpTotal: webp, ratio: ours / webp,
      median: median(paired.map(r => r.bytes[e.id] / r.webp)), ms: median(rows.map(r => r.ms[e.id]))};
  }
  return out;
}

export const readRatchet = () => !existsSync(join(DATA, 'ratchet.tsv')) ? {} : Object.fromEntries(tsv(join(DATA, 'ratchet.tsv')).map(r => [r.effort, {total: +r.total, median: +r.median, under: r.under === 'yes', commit: r.commit}]));

export function judge(summary, ratchet) {
  const refusals = EFFORTS.filter(e => !ratchet[e.id]).map(e => `${e.id}: no ratchet`);
  for (const [id, r] of Object.entries(ratchet)) {
    const s = summary[id];
    if (!s) { refusals.push(`${id}: not measured`); continue; }
    if (s.total > r.total) refusals.push(`${id}: total ${s.total} bytes, ratchet ${r.total} (+${s.total - r.total}, +${pct(s.total / r.total - 1)})`);
    if (s.median > r.median + 5e-7) refusals.push(`${id}: median ${s.median.toFixed(6)} of WebP, ratchet ${r.median.toFixed(6)}`);
    if (r.under && s.ratio >= 1) refusals.push(`${id}: was under WebP, now ${pct(s.ratio)} of WebP's bytes`);
  }
  return refusals;
}

const pct = x => (x * 100).toFixed(2) + '%';

function writeRatchet(summary, old, commit) {
  const lines = ['# The WebP guard\'s ratchet: lowered by `node repo/tools/jxl-webp-guard.mjs --write`, never raised by it. Raising it', '# takes the lead\'s word in the commit; under=yes is never cleared while that effort is under WebP.', 'effort\ttotal\tmedian\tunder\tcommit'];
  for (const e of EFFORTS) {
    const s = summary[e.id], o = old[e.id];
    if (!s) throw new Error(`${e.id} was not measured`);
    const lower = !o || s.total < o.total || s.median < o.median;
    const total = o ? Math.min(o.total, s.total) : s.total, med = o ? Math.min(o.median, +s.median.toFixed(6)) : +s.median.toFixed(6);
    lines.push([e.id, total, med.toFixed(6), (o?.under || s.ratio < 1) ? 'yes' : 'no', lower ? commit : o.commit].join('\t'));
  }
  writeFileSync(join(DATA, 'ratchet.tsv'), lines.join('\n') + '\n');
}

function packageDir(flags) {
  if (flags.package) return {dir: resolve(flags.package), label: flags.package};
  if (flags.tarball) {
    const scratch = mkdtempSync(join(tmpdir(), 'webp-guard-'));
    execFileSync('tar', ['-xzf', resolve(flags.tarball), '-C', scratch]);
    return {dir: join(scratch, 'package'), label: flags.tarball, scratch};
  }
  const built = builtPackage(join(ROOT, 'repo'), flags['build-cache']);
  return {dir: built.dir, label: 'built ' + built.key};
}

export function table(summary, efforts = EFFORTS) {
  const lines = ['effort\ttotal\tof WebP (total)\tmedian of WebP\tmedian ms'];
  for (const e of efforts) {
    const s = summary[e.id];
    lines.push(s ? [e.id, s.total, pct(s.ratio), pct(s.median), s.ms.toFixed(0)].join('\t') : [e.id, '-', '-', '-', '-'].join('\t'));
  }
  return lines.join('\n');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const flags = {};
  for (let i = 2; i < process.argv.length; i++) {
    const a = process.argv[i].replace(/^--/, '');
    if (['package', 'tarball', 'pictures', 'only', 'build-cache'].includes(a)) flags[a] = process.argv[++i]; else flags[a] = true;
  }
  const efforts = flags.only ? EFFORTS.filter(e => flags.only.split(',').includes(e.id)) : EFFORTS;
  const set = loadSet(), target = packageDir(flags), started = performance.now();
  const result = await measure(target.dir, set, efforts);
  if (target.scratch) rmSync(target.scratch, {recursive: true, force: true});
  const summary = summarize(result.rows, efforts);
  if (flags.pictures) writeFileSync(flags.pictures, ['id\twebp\t' + efforts.map(e => e.id + '\t' + e.id + '_ms').join('\t'),
    ...result.rows.map(r => [r.id, r.webp ?? '-', ...efforts.flatMap(e => [r.bytes[e.id] ?? '-', r.ms[e.id] == null ? '-' : r.ms[e.id].toFixed(1)])].join('\t'))].join('\n') + '\n');
  console.log(`${result.name} ${result.version} (${target.label}), ${set.length} screenshots, ${((performance.now() - started) / 1000).toFixed(0)} s`);
  console.log(table(summary, efforts));
  if (result.oneCaptureEffort) console.log('(this capture has one effort: it is printed under each capture effort)');
  for (const r of result.rows) if (r.error) console.log(`  ${r.id}: ${r.error}`);
  if (flags.table) process.exit(0);
  if (flags.only) { console.log('a subset never passes the guard'); process.exit(1); }
  const commit = (() => { try { return execFileSync('git', ['-C', ROOT, 'rev-parse', '--short=10', 'HEAD'], {encoding: 'utf8'}).trim(); } catch { return '-'; } })();
  let ratchet = readRatchet();
  if (flags.write) {
    const before = judge(summary, ratchet).filter(r => !r.endsWith('no ratchet'));
    if (before.length) { console.log('refused: --write never raises the ratchet\n  ' + before.join('\n  ')); process.exit(1); }
    writeRatchet(summary, ratchet, commit); ratchet = readRatchet(); console.log('ratchet lowered where this package is smaller');
  }
  const refusals = judge(summary, ratchet);
  if (refusals.length) {
    console.log('REFUSED: screenshot bytes grew\n  ' + refusals.join('\n  '));
    process.exit(1);
  }
  console.log('passed: no effort grew past the ratchet');
}

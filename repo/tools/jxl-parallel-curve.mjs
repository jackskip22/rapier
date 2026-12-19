#!/usr/bin/env node
// SPDX-License-Identifier: MIT
import {readFileSync, writeFileSync, appendFileSync, existsSync, mkdirSync, readdirSync} from 'node:fs';
import {execFileSync, spawnSync} from 'node:child_process';
import {cpus} from 'node:os';
import {join, dirname, resolve, basename} from 'node:path';
import {fileURLToPath} from 'node:url';

const [side, ...rest] = process.argv.slice(2);
const args = Object.fromEntries(rest.reduce((pairs, a, i, all) => a.startsWith('--') ? [...pairs, [a.slice(2), all[i + 1]]] : pairs, []));
const list = (v, d) => (v ?? d).split(',').map(Number);
const out = resolve(args.out ?? '.'); mkdirSync(out, {recursive: true});
const median = a => [...a].sort((x, y) => x - y)[a.length >> 1];
const TARGETS = [80, 85];

if (side === 'summary') summary();
else {
  const tools = resolve(args.tools), corpus = resolve(args.corpus), threads = Number(args.threads), reps = Number(args.reps ?? 3);
  const work = join(out, 'work'); mkdirSync(work, {recursive: true});
  const manifest = JSON.parse(readFileSync(join(corpus, 'MANIFEST.json'), 'utf8')), rx = new RegExp(args.files ?? 'phone09');
  const files = manifest.files.filter(f => rx.test(f.file) && /\.(png|jpe?g)$/i.test(f.file)).map(f => f.file);
  const source = file => {
    const base = join(work, basename(file).replace(/\.[^.]+$/, ''));
    if (!existsSync(base + '.png')) execFileSync('vips', ['copy', join(corpus, file), base + '.png[strip]']);
    if (!existsSync(base + '.ppm')) execFileSync('vips', ['copy', base + '.png', base + '.ppm']);
    return base;
  };
  const scores = new Map(existsSync(join(out, 'scores.jsonl')) ? readFileSync(join(out, 'scores.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(l => { const r = JSON.parse(l); return [r.key, r]; }) : []);
  const score = (key, reference, bytes) => {
    if (scores.has(key)) return scores.get(key).ssimulacra2;
    const jxl = join(work, 'score.jxl'), png = join(work, 'score.png');
    writeFileSync(jxl, bytes);
    execFileSync(join(tools, 'djxl'), [jxl, png], {stdio: 'ignore'});
    const ssimulacra2 = Number(String(execFileSync(join(tools, 'ssimulacra2'), [reference, png])).trim().split(/\s+/).pop());
    scores.set(key, {key, ssimulacra2, bytes: bytes.length});
    appendFileSync(join(out, 'scores.jsonl'), JSON.stringify({key, ssimulacra2, bytes: bytes.length}) + '\n');
    return ssimulacra2;
  };
  const row = r => appendFileSync(join(out, `${side}-t${threads}.jsonl`), JSON.stringify({...r, threads, cpu: cpus()[0].model, cores: cpus().length}) + '\n');
  if (side === 'ours') await ours(); else if (side === 'cjxl') cjxl(); else throw new Error('ours, cjxl or summary');
  if (side === 'ours') row({peakRssKb: process.resourceUsage().maxRSS});

  async function ours() {
    const here = dirname(fileURLToPath(import.meta.url)), {createParallelEncoder} = await import(join(here, '../images/jxl/parallel.mjs'));
    const encoder = createParallelEncoder({workers: threads < 2 ? 0 : threads});
    for (const file of files) {
      const base = source(file), {width, height, rgba} = ppm(base + '.ppm');
      for (const level of list(args.levels, '1,2,3,4,5,6,7')) for (const quality of list(args.qualities, '76,82,88,92,95')) {
        const times = []; let bytes;
        for (let r = 0; r < reps; r++) { const t = performance.now(); bytes = await encoder.encode(rgba, width, height, {quality, effort: level}); times.push(performance.now() - t); }
        row({file, encoder: 'ours', level, setting: quality, ms: median(times), times: times.map(Math.round), bytes: bytes.length,
          ssimulacra2: score(`ours|${file}|${level}|${quality}`, base + '.png', bytes)});
      }
    }
    await encoder.close();
  }

  function cjxl() {
    for (const file of files) {
      const base = source(file), jxl = join(work, `c${threads}.jxl`);
      for (const level of list(args.efforts, '1,2,3,4,5,6,7,8,9')) for (const distance of list(args.distances, '0.6,0.9,1.3,1.8,2.5')) {
        const runs = [];
        for (let r = 0; r < reps; r++) {
          const p = spawnSync('python3', ['-c', 'import resource,subprocess,sys,time; t=time.perf_counter(); r=subprocess.run(sys.argv[1:],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL); print("%.4f %d %d" % (time.perf_counter()-t, resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss, r.returncode))',
            join(tools, 'cjxl'), base + '.png', jxl, '-e', String(level), '-d', String(distance), `--num_threads=${threads}`]);
          const [s, rss, code] = String(p.stdout).trim().split(' ').map(Number);
          if (code !== 0) throw new Error(`cjxl -e ${level} -d ${distance} exited ${code}`);
          runs.push({ms: s * 1000, rss});
        }
        const bytes = readFileSync(jxl);
        row({file, encoder: 'cjxl', level, setting: distance, ms: median(runs.map(r => r.ms)), times: runs.map(r => Math.round(r.ms)), bytes: bytes.length,
          peakRssKb: Math.max(...runs.map(r => r.rss)), ssimulacra2: score(`cjxl|${file}|${level}|${distance}|${bytes.length}`, base + '.png', bytes)});
      }
    }
  }
}

function ppm(path) {
  const b = readFileSync(path);
  let at = 0;
  const field = () => {
    for (;;) { while (/\s/.test(String.fromCharCode(b[at]))) at++; if (b[at] !== 35) break; while (b[at] !== 10) at++; }
    let s = ''; while (!/\s/.test(String.fromCharCode(b[at]))) s += String.fromCharCode(b[at++]); return s; };
  if (field() !== 'P6') throw new Error(path + ' is not an 8-bit RGB PPM');
  const width = Number(field()), height = Number(field()); field(); at++;
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0, j = at; i < width * height; i++, j += 3) { rgba[i * 4] = b[j]; rgba[i * 4 + 1] = b[j + 1]; rgba[i * 4 + 2] = b[j + 2]; rgba[i * 4 + 3] = 255; }
  return {width, height, rgba};
}

function atTarget(points, target) {
  const s = [...points].sort((a, b) => a.ssimulacra2 - b.ssimulacra2);
  for (let i = 1; i < s.length; i++) if (s[i - 1].ssimulacra2 <= target && target <= s[i].ssimulacra2) {
    const [a, b] = [s[i - 1], s[i]], f = b.ssimulacra2 === a.ssimulacra2 ? 0 : (target - a.ssimulacra2) / (b.ssimulacra2 - a.ssimulacra2);
    const log = (x, y) => Math.exp(Math.log(x) + f * (Math.log(y) - Math.log(x)));
    return {ms: log(a.ms, b.ms), bytes: log(a.bytes, b.bytes)};
  }
  return null;
}
function bytesAt(curve, ms) {
  const c = curve.filter(p => p).sort((a, b) => a.ms - b.ms);
  for (let i = 1; i < c.length; i++) if (c[i - 1].ms <= ms && ms <= c[i].ms) {
    const f = (Math.log(ms) - Math.log(c[i - 1].ms)) / (Math.log(c[i].ms) - Math.log(c[i - 1].ms));
    return Math.exp(Math.log(c[i - 1].bytes) + f * (Math.log(c[i].bytes) - Math.log(c[i - 1].bytes)));
  }
  return null;
}

function summary() {
  const rows = readdirSync(out).filter(f => /^(ours|cjxl)-t\d+\.jsonl$/.test(f)).flatMap(f => readFileSync(join(out, f), 'utf8').trim().split('\n').map(l => JSON.parse(l)));
  const rss = Object.fromEntries(rows.filter(r => r.peakRssKb && !r.encoder).map(r => [r.threads, r.peakRssKb]));
  const data = rows.filter(r => r.encoder), files = [...new Set(data.map(r => r.file))], threadCounts = [...new Set(data.map(r => r.threads))].sort((a, b) => a - b);
  const curve = (file, encoder, threads, target) => [...new Set(data.filter(r => r.encoder === encoder).map(r => r.level))].sort((a, b) => a - b)
    .map(level => ({level, ...atTarget(data.filter(r => r.file === file && r.encoder === encoder && r.threads === threads && r.level === level), target)}))
    .filter(p => p.ms);
  const lines = ['# rapier-jxl parallel encode as curves', '', `CPU: ${data[0].cpu}, ${data[0].cores} logical CPUs. Time: median of ${data[0].times.length} runs, first included. Scores: libjxl ssimulacra2 of djxl's decode. Each level's point is read at the target score between its two sweep settings (linear in score, log in bytes and time). "libjxl at our time": libjxl's bytes on its curve at the same thread count at our time (log time between its two nearest efforts); "libjxl's smallest": its smallest point at that thread count, and our time over its time. One worker is the caller's thread.`, ''];
  for (const file of files) for (const target of TARGETS) {
    lines.push(`## ${file}, SSIMULACRA2 ${target}`, '', '| Level | Threads | Time s | Bytes | Faster than one worker | Against libjxl at our time | Against libjxl\'s smallest |', '| --- | ---: | ---: | ---: | ---: | ---: | ---: |');
    const one = curve(file, 'ours', 1, target);
    for (const threads of threadCounts) {
      const ours = curve(file, 'ours', threads, target), libjxl = curve(file, 'cjxl', threads, target);
      for (const p of ours) {
        const base = one.find(q => q.level === p.level), other = bytesAt(libjxl, p.ms);
        const smallest = libjxl.reduce((a, q) => !a || q.bytes < a.bytes ? q : a, null);
        lines.push(`| ${p.level} | ${threads} | ${(p.ms / 1000).toFixed(2)} | ${Math.round(p.bytes)} | ${base ? (base.ms / p.ms).toFixed(2) + 'x' : '-'} | ${other ? ((p.bytes / other - 1) * 100).toFixed(1) + '%' : 'outside libjxl\'s times (' + (libjxl.length ? (libjxl[0].ms / 1000).toFixed(2) + '-' + (Math.max(...libjxl.map(q => q.ms)) / 1000).toFixed(2) + ' s' : 'none') + ')'} | ${smallest ? ((p.bytes / smallest.bytes - 1) * 100).toFixed(1) + '% in ' + (p.ms / smallest.ms).toFixed(2) + 'x its time' : '-'} |`);
      }
    }
    lines.push('', `libjxl's curve (effort: time s, bytes) at ${target}: ` + threadCounts.map(t => `${t} threads ` + curve(file, 'cjxl', t, target).map(p => `${p.level}: ${(p.ms / 1000).toFixed(2)}, ${Math.round(p.bytes)}`).join('; ')).join(' | '), '');
  }
  lines.push('Peak RSS of our process per thread count (KB): ' + Object.entries(rss).map(([t, kb]) => `${t}: ${kb}`).join(', '), '');
  writeFileSync(join(out, 'SUMMARY.md'), lines.join('\n'));
  console.log(lines.join('\n'));
}

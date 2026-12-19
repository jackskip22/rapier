#!/usr/bin/env node
// SPDX-License-Identifier: MIT
import {readFileSync, appendFileSync, existsSync, mkdirSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {cpus, tmpdir} from 'node:os';
import {join, dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const here = dirname(fileURLToPath(import.meta.url)), jxl = resolve(here, '../images/jxl');
const [{effortJob}, {searchV6}, {photoAnsSteps}, {job}, {SCREEN_LADDER}, {EXACT_LADDER}, {complete}, {driveGpu, gpuWanted}] = await Promise.all(
  ['effort-job', 'photo-v6-search', 'photo-v6-blocks', 'admit', 'screen-ladder', 'exact-ladder', 'bits', 'gpu-search/legacy/gpu-drive'].map(name => import(join(jxl, name + '.mjs'))));
const encode = (data, width, height, options) => complete(job(effortJob(data, width, height, options, false, undefined, searchV6, photoAnsSteps, SCREEN_LADDER)));
const encodeAsync = async (data, width, height, options) => driveGpu(effortJob(data, width, height, options, gpuWanted(options, width, height), undefined, searchV6, photoAnsSteps, EXACT_LADDER), options?.gpu);
const {createParallelEncoder} = await import(join(jxl, 'parallel.mjs'));
const {transcode} = await import(join(jxl, 'jpeg.mjs')), [{ansTranscodeSteps}, {jpegAnswer}] = await Promise.all(['jpeg-ans-effort', 'jpeg-job'].map(name => import(join(jxl, name + '.mjs'))));
const ansTranscode = (jpeg, options) => jpegAnswer(ansTranscodeSteps(jpeg, options));
const args = Object.fromEntries(process.argv.slice(2).reduce((pairs, a, i, all) => a.startsWith('--') ? [...pairs, [a.slice(2), all[i + 1]]] : pairs, []));
if (!args.corpus) throw new Error('--corpus is required');
const list = (v, d) => (v ?? d).split(',').map(Number);
const efforts = list(args.efforts, '1,3,7'), qualities = list(args.qualities, '90'), workerCounts = list(args.workers, '1,2,4,8'), reps = Number(args.reps ?? 1);
const manifest = JSON.parse(readFileSync(join(args.corpus, 'MANIFEST.json'), 'utf8'));
const rx = new RegExp(args.files ?? '.');
const work = join(tmpdir(), 'jxl-parallel-check'); mkdirSync(work, {recursive: true});
const sha = b => createHash('sha256').update(b).digest('hex');

function pixels(file) {
  const ppm = join(work, sha(file).slice(0, 12) + '.ppm');
  if (!existsSync(ppm)) execFileSync('vips', ['copy', join(args.corpus, file), ppm]);
  const b = readFileSync(ppm);
  let at = 0;
  const field = () => {
    for (;;) { while (/\s/.test(String.fromCharCode(b[at]))) at++; if (b[at] !== 35) break; while (b[at] !== 10) at++; }
    let s = ''; while (!/\s/.test(String.fromCharCode(b[at]))) s += String.fromCharCode(b[at++]); return s; };
  if (field() !== 'P6') throw new Error(file + ' is not an 8-bit RGB PPM');
  const width = Number(field()), height = Number(field()); field(); at++;
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0, j = at; i < width * height; i++, j += 3) { rgba[i * 4] = b[j]; rgba[i * 4 + 1] = b[j + 1]; rgba[i * 4 + 2] = b[j + 2]; rgba[i * 4 + 3] = 255; }
  return {width, height, rgba};
}

const encoders = new Map(workerCounts.map(n => [n, createParallelEncoder({workers: n})]));
const median = a => [...a].sort((x, y) => x - y)[a.length >> 1];
let failures = 0;
const kind = args.kind ?? 'pixels', jpegKind = kind !== 'pixels';
for (const f of manifest.files.filter(f => rx.test(f.file) && (jpegKind ? /\.jpe?g$/i : /\.(png|jpe?g)$/i).test(f.file))) {
  const source = jpegKind && new Uint8Array(readFileSync(join(args.corpus, f.file)));
  const {width, height, rgba} = jpegKind ? {width: f.width, height: f.height} : pixels(f.file);
  const encodeOne = (encoder, options) => jpegKind ? encoder.transcode(source, options, {ans: kind === 'jpeg-ans'}).then(r => r.bytes) : encoder.encode(rgba, width, height, options);
  const serialOne = options => jpegKind ? (kind === 'jpeg-ans' ? ansTranscode : transcode)(source, options).bytes : args.compare === 'async' ? encodeAsync(rgba, width, height, {...options, gpu: false}) : encode(rgba, width, height, options);
  for (const effort of efforts) for (const quality of jpegKind ? [undefined] : qualities) {
    const options = jpegKind ? {effort} : {effort, quality}, row = {kind, file: f.file, width, height, effort, quality, cpu: cpus()[0].model, cores: cpus().length};
    let t = performance.now();
    if (args.compare !== 'off') {
      const serial = await serialOne(options);
      row.serial = {ms: Math.round(performance.now() - t), sha256: sha(serial), bytes: serial.length};
    }
    for (const [n, encoder] of encoders) {
      const times = []; let bytes;
      for (let r = 0; r < reps; r++) { t = performance.now(); bytes = await encodeOne(encoder, options); times.push(Math.round(performance.now() - t)); }
      row['w' + n] = {ms: median(times), times, sha256: sha(bytes), bytes: bytes.length, ...(row.serial && {same: sha(bytes) === row.serial.sha256})};
      if (row.serial && sha(bytes) !== row.serial.sha256) failures++;
    }
    console.log(JSON.stringify(row));
    if (args.out) appendFileSync(args.out, JSON.stringify(row) + '\n');
  }
}
for (const encoder of encoders.values()) await encoder.close();
if (args.compare === 'off') console.error('peak RSS', process.resourceUsage().maxRSS, 'KB');
console.error(failures ? `${failures} outputs differ from encode()` : 'every output is identical to encode()');
process.exitCode = failures ? 1 : 0;

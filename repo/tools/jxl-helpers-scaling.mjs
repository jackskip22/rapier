#!/usr/bin/env node
// SPDX-License-Identifier: MIT
import {readFileSync, appendFileSync, existsSync, mkdirSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {cpus, tmpdir} from 'node:os';
import {join, dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const {createCodec} = await import(join(here, '../images/jxl/v7/session.mjs'));
const args = Object.fromEntries(process.argv.slice(2).reduce((pairs, a, i, all) => a.startsWith('--') ? [...pairs, [a.slice(2), all[i + 1]]] : pairs, []));
const corpus = resolve(args.corpus), helpers = Number(args.helpers ?? 0), reps = Number(args.reps ?? 3), quality = Number(args.quality ?? 90);
const efforts = (args.efforts ?? '3,7').split(',').map(Number), rx = new RegExp(args.files ?? 'phone09-iphone16');
const manifest = JSON.parse(readFileSync(join(corpus, 'MANIFEST.json'), 'utf8'));
const work = join(tmpdir(), 'jxl-helpers-scaling'); mkdirSync(work, {recursive: true});
const median = a => [...a].sort((x, y) => x - y)[a.length >> 1];

function pixels(file) {
  const ppm = join(work, file.replace(/\W/g, '_') + '.ppm');
  if (!existsSync(ppm)) execFileSync('vips', ['copy', join(corpus, file), ppm + '[strip]']);
  const b = readFileSync(ppm);
  let at = 0;
  const field = () => {
    for (;;) { while (/\s/.test(String.fromCharCode(b[at]))) at++; if (b[at] !== 35) break; while (b[at] !== 10) at++; }
    let s = ''; while (!/\s/.test(String.fromCharCode(b[at]))) s += String.fromCharCode(b[at++]); return s; };
  if (field() !== 'P6') throw new Error(file + ' is not an 8-bit RGB PPM');
  const width = Number(field()), height = Number(field()); field(); at++;
  const data = new Uint8Array(width * height * 4);
  for (let i = 0, j = at; i < width * height; i++, j += 3) { data[i * 4] = b[j]; data[i * 4 + 1] = b[j + 1]; data[i * 4 + 2] = b[j + 2]; data[i * 4 + 3] = 255; }
  return {data, width, height};
}

const encoder = createCodec({worker: false, ...(helpers ? {helpers: {count: helpers, memoryBytes: Number(args.memory ?? 2 ** 33)}} : {})});
for (const {file} of manifest.files.filter(f => rx.test(f.file))) {
  const picture = pixels(file);
  for (const effort of efforts) {
    const wall = [], cpu = [];
    let bytes;
    for (let r = 0; r < reps; r++) {
      const c = process.cpuUsage(), t = performance.now();
      bytes = await encoder.encode(picture, {quality, effort});
      wall.push(Math.round(performance.now() - t)); const u = process.cpuUsage(c); cpu.push(Math.round((u.user + u.system) / 1000));
    }
    const row = {file, width: picture.width, height: picture.height, quality, effort, helpers, wallMs: median(wall), wall, cpuMs: median(cpu), cpu,
      bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), node: process.version, cpuModel: cpus()[0].model, logicalCpus: cpus().length};
    console.log(JSON.stringify(row));
    if (args.out) appendFileSync(args.out, JSON.stringify(row) + '\n');
  }
}
encoder.close();
const peak = {helpers, peakRssKb: process.resourceUsage().maxRSS};
console.log(JSON.stringify(peak));
if (args.out) appendFileSync(args.out, JSON.stringify(peak) + '\n');

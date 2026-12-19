#!/usr/bin/env node
// SPDX-License-Identifier: MIT
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {readPng} from '../images/jxl/public/bench/image-io.mjs';

const HERE = dirname(fileURLToPath(import.meta.url)), JXL = resolve(HERE, '../images/jxl');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const KODIM23 = join(JXL, 'v7/jobs/pictures/photo-kodim23.png');
const KODIM23_SHA = '090880a1dbce96bb7d1db3f583fb830e98ef4de67542cbad2185a1111e04e928';
const options = process.argv.slice(2);
const worker = options[0] === '--worker';
const args = worker ? options.slice(2) : options;
let out = null, rl4 = null;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--out' && args[i + 1]) out = resolve(args[++i]);
  else if (args[i] === '--rl4-png' && args[i + 1]) rl4 = resolve(args[++i]);
  else throw new Error('Usage: JXL_PACKAGE=<dir> node repo/tools/jxl-known-crops.mjs [--out <directory>] [--rl4-png <500x500.png>]');
}
if (!process.env.JXL_PACKAGE) throw new Error('Set JXL_PACKAGE to the tree-matched built package.');
const packageRoot = resolve(process.env.JXL_PACKAGE);
const raw = readFileSync(KODIM23);
if (sha(raw) !== KODIM23_SHA) throw new Error('The committed kodim23 PNG has changed.');
const original = readPng(raw);
if (original.width !== 768 || original.height !== 512) throw new Error('The pinned Kodak picture changed size.');
const crop = (p, w, h) => {
  if (p.width < w || p.height < h) throw new Error('Crop does not fit the supplied picture.');
  const data = new Uint8ClampedArray(w * h * 4), x0 = (p.width - w) >> 1, y0 = (p.height - h) >> 1;
  for (let y = 0; y < h; y++) data.set(p.rgba.subarray(((y0 + y) * p.width + x0) * 4, ((y0 + y) * p.width + x0 + w) * 4), y * w * 4);
  return {data, width: w, height: h};
};
const known = crop(original, 255, 257);
const illustrative = crop(original, 500, 500);
let supplied;
if (rl4) {
  const p = readPng(readFileSync(rl4));
  if (p.width !== 500 || p.height !== 500) throw new Error('RL4 source PNG must already be 500x500 (the original crop).');
  supplied = {width: p.width, height: p.height, data: new Uint8ClampedArray(p.rgba)};
}
const cases = [
  {id: '228-js1-kodim23-original-crop', entry: 'capture-complete', effort: 9, quality: 92, photoRects: true, input: known, evidence: 'original JS1 odd.mjs centered crop, public capture()'},
  {id: '293-kodim23-index-diagnostic', entry: 'index', effort: 7, quality: 100, photoRects: false, input: illustrative, evidence: 'original RL4 input and entry not established'},
  {id: '293-kodim23-capture-diagnostic', entry: 'capture-complete', effort: 7, quality: 100, photoRects: true, input: illustrative, evidence: 'original RL4 input and entry not established'},
  ...(supplied ? [
    {id: '293-supplied-index-diagnostic', entry: 'index', effort: 7, quality: 100, photoRects: false, input: supplied, evidence: 'supplied exact 500x500 pixels; RL4 entry not established'},
    {id: '293-supplied-capture-diagnostic', entry: 'capture-complete', effort: 7, quality: 100, photoRects: true, input: supplied, evidence: 'supplied exact 500x500 pixels; RL4 entry not established'},
  ] : [])
];
if (worker) {
  const side = options[1];
  if (side !== 'source' && side !== 'package') throw new Error('Worker side must be source or package.');
  const load = name => import(pathToFileURL(side === 'source' ? join(JXL, 'v7', name + '.mjs') :
    join(packageRoot, 'dist', name + '.mjs')).href);
  const outcomes = [];
  for (const c of cases) {
    const {input, entry, effort, quality, photoRects} = c;
    const record = {id: c.id, inputSha256: sha(input.data), width: input.width, height: input.height, quality, effort,
      entry, evidence: c.evidence};
    try {
      const module = await load(entry);
      if (entry === 'capture-complete') {
        const [{decode}, {restore}] = await Promise.all([load('decode'), load('jpeg')]);
        module.configureDecoder(decode, restore);
      }
      const o = {effort, fidelity: {quality}};
      if (photoRects) o.photoRects = [{x: 0, y: 0, width: input.width, height: input.height}];
      const result = await (entry === 'capture-complete' ? module.capture(input, o) : module.encode(input, {...o, webgpu: false}));
      const bytes = result.bytes ?? result;
      if (!(bytes instanceof Uint8Array) || !bytes.byteLength) throw new Error('No encoder bytes returned.');
      record.bytes = bytes.byteLength; record.sha256 = sha(bytes);
    } catch (error) {
      record.error = {code: error.code ?? null, name: error.name, message: String(error.message ?? error)};
    }
    outcomes.push(record);
  }
  writeFileSync(out, JSON.stringify({side, outcomes}, null, 2) + '\n');
} else {
  const output = out ?? mkdtempSync(join(tmpdir(), 'jxl-known-crops-'));
  mkdirSync(output, {recursive: true});
  const work = (side) => {
    const file = join(output, side + '.json');
    const proc = spawnSync(process.execPath, ['--max-old-space-size=512', fileURLToPath(import.meta.url), '--worker', side,
      '--out', file, ...(rl4 ? ['--rl4-png', rl4] : [])], {stdio: 'inherit'});
    if (proc.error || proc.signal || proc.status !== 0) throw new Error(side + ' did not complete (' + (proc.error?.message || proc.signal || proc.status) + ').');
    return JSON.parse(readFileSync(file, 'utf8')).outcomes;
  };
  try {
    const src = work('source'), pkg = work('package');
    if (src.length !== pkg.length) throw new Error('Source and package answered different row counts.');
    const rows = src.map((s, i) => {
      const p = pkg[i];
      const sameInput = s.id === p?.id && s.inputSha256 === p.inputSha256;
      const same = sameInput && !s.error && !p.error && s.bytes === p.bytes && s.sha256 === p.sha256;
      return {id: s.id, evidence: s.evidence, inputSha256: s.inputSha256,
        source: s.error ?? {bytes: s.bytes, sha256: s.sha256},
        package: p?.error ?? {bytes: p?.bytes, sha256: p?.sha256}, same};
    });
    const receipt = {gate: 'known-crops', sourceFixture: {path: 'v7/jobs/pictures/photo-kodim23.png', sha256: KODIM23_SHA},
      exactOriginalCase: '228-js1-kodim23-original-crop', originalRL4CropRecovered: Boolean(supplied),
      rows, ok: rows.every(r => r.same)};
    writeFileSync(join(output, 'receipt.json'), JSON.stringify(receipt, null, 2) + '\n');
    for (const r of rows) console.log((r.same ? 'equal' : 'DIFFERENT') + ' ' + r.id +
      ': source ' + (r.source.bytes ?? r.source.code) + ' B; built ' + (r.package.bytes ?? r.package.code) + ' B');
    console.log('SHA-256 receipt: ' + join(output, 'receipt.json'));
    if (!receipt.ok) process.exitCode = 1;
    else if (!out) rmSync(output, {recursive: true, force: true});
  } catch (error) { console.error(error.message + '; evidence in ' + output); process.exitCode = 1; }
}

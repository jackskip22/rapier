// SPDX-License-Identifier: AGPL-3.0-only
import {readFile, readdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {readPng} from '../jxl/png.mjs';

const [dist, ...dirs] = process.argv.slice(2);
if (!dist || !dirs.length) { console.error('usage: jxl-capture-tiers.mjs <dist> <picture dir>...'); process.exit(2); }
const load = name => import(pathToFileURL(join(resolve(dist), name + '.mjs')).href);
const MODULES = {'rapier-jxl/capture': 'capture', 'rapier-jxl/capture-complete': 'capture-complete',
  'rapier-jxl/upload': 'upload', 'rapier-jxl/rapier': 'rapier'};
const LEAN = new Set(['rapier-jxl/capture', 'rapier-jxl/upload']);
const TOPS = {'rapier-jxl/capture': 5, 'rapier-jxl/upload': 3, 'rapier-jxl/capture-complete': 9, 'rapier-jxl/rapier': 9};
const entries = Object.fromEntries(await Promise.all(Object.entries(MODULES).map(async ([module, file]) => [module, await load(file)])));
const sha = bytes => createHash('sha256').update(bytes).digest('hex').slice(0, 16);
let failed = 0, calls = 0;
const report = (ok, line) => { calls++; if (!ok) failed++; console.log((ok ? 'same ' : 'FAIL ') + line); };

const untouchable = new Proxy({}, {get(_, key) { if (key === 'then') return undefined; throw new Error('pixels read'); }, has() { throw new Error('pixels read'); }});
const code = promise => promise.then(() => 'written', error => error.code ?? error.message);
let started = 0;
const workerFactory = () => { started++; throw new Error('a worker started'); };
for (const [module, entry] of Object.entries(entries)) {
  const codec = await load(MODULES[module] + '.browser'), pixel = {data: new Uint8Array(4), width: 1, height: 1};
  codec.configure({workerFactory});
  try {
    const past = TOPS[module] + 1;
    for (const [what, options, expected] of [['effort ' + past, {effort: past}, LEAN.has(module) ? 'JXL_UNSUPPORTED' : null], ['effort 10', {effort: 10}, 'JXL_OPTIONS'], ['webgpu required 7', {webgpu: 'required', effort: 7}, LEAN.has(module) ? 'JXL_OPTIONS' : null],
 ['quality 80', {fidelity: {quality: 80}}, module === 'rapier-jxl/capture' ? 'JXL_UNSUPPORTED' : null]]) {
      if (!expected) continue;
      const [direct, queued] = [await code(entry.capture(untouchable, options)), await code(codec.capture(pixel, options))];
      report(direct === expected && queued === expected, `${module.padEnd(28)}${what.padEnd(18)}direct ${direct}, codec ${queued}`);
    }
  } finally { await codec.close(); }
}
report(started === 0, `no worker started (${started})`);

async function pictures(dir) {
  const found = [];
  for (const name of (await readdir(dir)).sort()) {
    const bytes = await readFile(join(dir, name));
    if (name.endsWith('.png')) found.push([name, await readPng(new Uint8Array(bytes))]);
    else if (name.endsWith('.rgba')) {
      const width = bytes.readUInt32LE(0), height = bytes.readUInt32LE(4);
      found.push([name, {width, height, data: new Uint8Array(bytes.buffer, bytes.byteOffset + 8, width * height * 4)}]);
    }
  }
  return found;
}
for (const dir of dirs) for (const [name, {data, width, height}] of await pictures(dir)) {
  const picture = () => ({data: data.slice(), width, height});
  for (let effort = 1; effort <= 9; effort++) for (const fidelity of ['exact', {maxError: 2}, {quality: 80}]) {
    const modules = Object.keys(entries).filter(module => effort <= TOPS[module] && !(module === 'rapier-jxl/capture' && fidelity.quality));
    const sums = [];
    for (const module of modules) sums.push(await entries[module].capture(picture(), {effort, fidelity}).then(sha, error => 'error ' + (error.code ?? error.message)));
    const label = `${name.padEnd(28)}e${effort} ${(typeof fidelity === 'string' ? fidelity : JSON.stringify(fidelity)).padEnd(15)}`;
    report(new Set(sums).size === 1 && !sums[0].startsWith('error'), label + modules.map((module, i) => module.replace('rapier-jxl/', '') + ' ' + sums[i]).join(', '));
  }
}
console.log(failed ? `${failed} of ${calls} checks failed` : `all ${calls} checks pass`);
process.exit(failed ? 1 : 0);

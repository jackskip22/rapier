// SPDX-License-Identifier: AGPL-3.0-only
import {readFileSync, writeFileSync, mkdirSync, renameSync} from 'node:fs';
import {availableParallelism, cpus, totalmem} from 'node:os';
import {resolve, dirname} from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {runNodeWitnesses} from './witness-node.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SAMPLE = ['agent-cursor-motion', 'frontmatter-source-model', 'notes-catalog-authority', 'notes-search-facts',
  'raw-html-authority', 'security-svg-sanitizer', 'source-facts-exact', 'undo-record-admission'];
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const read = path => { try { return readFileSync(path, 'utf8').trim(); } catch { return null; } };

export function verificationMachine() {
  const quota = read('/sys/fs/cgroup/cpu.max');
  const quotaParts = quota?.split(/\s+/).map(Number);
  const quotaCpus = quotaParts?.every(Number.isFinite) && quotaParts[1] > 0 ? quotaParts[0] / quotaParts[1] : null;
  const memory = Number(read('/sys/fs/cgroup/memory.max'));
  return {node: process.version, executable: hash(readFileSync(process.execPath)), platform: process.platform,
    arch: process.arch, cpu: cpus()[0]?.model || 'unknown', available: availableParallelism(), quotaCpus,
    memoryBytes: Number.isFinite(memory) && memory > 0 ? Math.min(memory, totalmem()) : totalmem()};
}

export async function measureJobs({repoRoot = ROOT, directory = resolve(repoRoot, 'dist/verify-merge'), refresh = false,
  onProgress = () => {}} = {}) {
  const root = resolve(repoRoot), machine = verificationMachine();
  const registry = resolve(root, 'tools/verification.mjs'), registryHash = hash(readFileSync(registry));
  const {WITNESSES} = await import(pathToFileURL(registry).href + '?source=' + registryHash);
  if (!Array.isArray(WITNESSES)) throw new Error('invalid retained registry for worker calibration');
  const names = SAMPLE.filter(name => WITNESSES.includes(name));
  if (!names.length) throw new Error('worker calibration has no retained sample rows in this checkout; supply --jobs');
  const identity = hash(JSON.stringify({machine, root, registryHash, flags: process.execArgv,
    environment: Object.keys(process.env).sort().map(key => [key, hash(process.env[key])]),
    sample: names.map(name => [name, hash(readFileSync(resolve(root, 'tools/witnesses', name + '.mjs')))]),
    runner: hash(readFileSync(resolve(root, 'tools/witness-node.mjs'))),
    lock: hash(readFileSync(new URL('./witness-lock.mjs', import.meta.url))),
    calibration: hash(readFileSync(fileURLToPath(import.meta.url)))}));
  const path = resolve(directory, 'jobs.json');
  if (!refresh) {
    try {
      const cached = JSON.parse(readFileSync(path, 'utf8'));
      if (cached.schema === 1 && cached.identity === identity && Number.isSafeInteger(cached.jobs)
        && cached.jobs > 0 && Array.isArray(cached.measurements) && cached.measurements.some(row => row.jobs === cached.jobs))
        return {...cached, reused: true};
    } catch {}
  }
  const limit = Math.max(1, Math.min(8, machine.available, Math.floor(machine.quotaCpus || machine.available)));
  const candidates = [...new Set([1, 2, 4, 8].filter(jobs => jobs <= limit).concat(limit))].sort((a, b) => a - b);
  const measurements = [];
  for (const jobs of candidates) {
    onProgress('Measuring ' + jobs + ' worker' + (jobs === 1 ? '' : 's') + ' on ' + names.length + ' retained rows');
    const result = await runNodeWitnesses(names, {repoRoot: root, jobs, quiet: true});
    measurements.push({jobs, ms: result.ms, rows: result.rows});
    if (result.interrupted) throw new Error('worker calibration interrupted');
  }
  const comparable = measurements.filter(row => row.rows.length === names.length
    && row.rows.every(item => item.verdict === 'pass'));
  const best = comparable.reduce((best, row) => !best || row.ms < best.ms ? row : best, null);
  const result = {schema: 1, identity, machine, measuredAt: new Date().toISOString(), jobs: best?.jobs || 1,
    reason: best ? 'lowest measured wall time for the same retained rows' : 'sample did not pass; use one worker',
    measurements, reused: false};
  mkdirSync(directory, {recursive: true});
  const temporary = path + '.' + process.pid + '.tmp';
  writeFileSync(temporary, JSON.stringify(result, null, 2) + '\n'); renameSync(temporary, path);
  return result;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = await measureJobs({refresh: process.argv.includes('--refresh'), onProgress: line => console.error(line)});
    console.log(JSON.stringify(result, null, 2));
  } catch (error) { console.error(error.stack || error); process.exitCode = 1; }
}

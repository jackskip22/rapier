// SPDX-License-Identifier: AGPL-3.0-only
import {execFileSync, spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync, writeFileSync, mkdirSync, renameSync, openSync, closeSync, unlinkSync, lstatSync, readlinkSync} from 'node:fs';
import {resolve, dirname, relative, isAbsolute} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {BUILD_PROFILES, buildShellSource, gateOutputSourceMatches} from './build-reuse.mjs';
import {runNodeWitnesses} from './witness-node.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SCHEMA = 'rapier-merge-verification/2';
const hash = value => createHash('sha256').update(value).digest('hex');
const slash = path => path.split('\\').join('/');
const git = (root, args, options = {}) => execFileSync('git', ['-C', root, ...args],
  {encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024, ...options});
const revision = (root, value) => git(root, ['rev-parse', '--verify', '--end-of-options', value + '^{commit}']).trim();
const readJSON = path => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } };

function save(path, data) {
  mkdirSync(dirname(path), {recursive: true});
  const temporary = path + '.' + process.pid + '.tmp';
  writeFileSync(temporary, JSON.stringify(data, null, 2) + '\n'); renameSync(temporary, path);
}

function trackedSnapshot(root) {
  const top = git(root, ['rev-parse', '--show-toplevel']).trim();
  const names = git(top, ['ls-files', '-z']).split('\0').filter(Boolean);
  names.push(...git(top, ['ls-files', '--others', '--exclude-standard', '-z']).split('\0').filter(Boolean));
  const entries = [...new Set(names)].sort().map(name => {
    try {
      const path = resolve(top, name), stat = lstatSync(path);
      return [name, stat.mode, stat.isSymbolicLink() ? hash(readlinkSync(path)) : stat.isFile() ? hash(readFileSync(path)) : 'directory'];
    } catch (error) { return [name, error.code]; }
  });
  return hash(JSON.stringify(entries));
}

function authoredChanges(root, head) {
  const top = git(root, ['rev-parse', '--show-toplevel']).trim(), prefix = slash(relative(top, root));
  const product = path => prefix ? prefix + '/' + path : path;
  const generated = new Set(), receipt = readJSON(resolve(root, 'dist/BUILD.json'));
  for (const profile of Object.values(receipt?.profiles || {})) {
    const certificate = profile.reuse;
    if (!certificate) continue;
    const {digest, ...body} = certificate;
    if (hash(JSON.stringify(body)) !== digest) continue;
    for (const output of certificate.outputs || []) {
      if (typeof output.path !== 'string' || isAbsolute(output.path) || output.path.split('/').includes('..')) continue;
      try { if (hash(readFileSync(resolve(root, output.path))) === output.sha256) generated.add(product(output.path)); } catch {}
    }
    for (const output of certificate.gateOutputs || []) {
      if (typeof output.path !== 'string' || isAbsolute(output.path) || output.path.split('/').includes('..')) continue;
      try {
        const after = readFileSync(resolve(root, output.path));
        const before = git(top, ['show', head + ':' + product(output.path)]);
        if (hash(after) === output.sha256 && gateOutputSourceMatches({path: output.path, before, after: after.toString('utf8')}))
          generated.add(product(output.path));
      } catch {}
    }
  }
  generated.delete(product('rapier.html'));
  try {
    const before = git(top, ['show', head + ':' + product('rapier.html')]);
    if (buildShellSource(before) === buildShellSource(readFileSync(resolve(root, 'rapier.html'), 'utf8')))
      generated.add(product('rapier.html'));
  } catch {}
  const changed = git(top, ['diff', '--name-only', '-z', head, '--']).split('\0').filter(Boolean);
  changed.push(...git(top, ['ls-files', '--others', '--exclude-standard', '-z']).split('\0').filter(Boolean));
  return [...new Set(changed)].filter(path => !generated.has(path)).sort();
}

async function build(profile, root, logPath) {
  const started = Date.now(), env = {...process.env, RAPIER_PACK: process.env.RAPIER_PACK || 'release', RAPIER_PROFILE: profile};
  const log = openSync(logPath, 'w');
  let exitCode, failure = null;
  try {
    exitCode = await new Promise((resolveCode, reject) => {
      const child = spawn(process.execPath, ['tools/build.mjs', '--reuse'], {cwd: root,
        env, detached: true, stdio: ['ignore', log, log]});
      const interrupt = () => { try { if (child.pid) process.kill(-child.pid, 'SIGTERM'); } catch (error) { if (error.code !== 'ESRCH') reject(error); } };
      process.on('SIGINT', interrupt); process.on('SIGTERM', interrupt);
      const clean = () => { process.removeListener('SIGINT', interrupt); process.removeListener('SIGTERM', interrupt); };
      child.once('error', error => { clean(); reject(error); });
      child.once('close', (code, signal) => { clean(); resolveCode(code ?? (signal ? 1 : 0)); });
    });
  } catch (error) { exitCode = 1; failure = String(error.stack || error); }
  finally { closeSync(log); }
  const messages = readFileSync(logPath, 'utf8').split('\n').flatMap(line => {
    try { const data = JSON.parse(line); return data.buildReuse ? [data.buildReuse] : []; } catch { return []; }
  });
  const actual = messages.at(-1);
  return {profile, ms: Date.now() - started, exitCode, action: exitCode ? 'failed' : actual?.skipped ? 'reused' : 'built',
    reason: failure || actual?.reason || 'ordinary build completed', gates: exitCode ? 'failed' : 'passed', log: logPath,
    changedInputs: actual?.changedInputs || [], changedOutputs: actual?.changedOutputs || [], evidence: actual || null};
}

export async function verifyMerge(baseRef, headRef, {root = ROOT, directory = resolve(root, 'dist/verify-merge'),
  receiptPath = null, jobs = 2, forceFull = false, rows: requestedRows = null, profiles: requestedProfiles = null,
  onProgress = line => console.error(line)} = {}) {
  const started = Date.now(), head = revision(root, headRef);
  let base = null;
  try { base = revision(root, baseRef); } catch {}
  if (revision(root, 'HEAD') !== head) throw new Error('Check out the requested head before verifying it.');
  const toolchain = readJSON(resolve(root, 'tools/toolchain.json'));
  if (!toolchain?.node?.version || process.version !== toolchain.node.version)
    throw new Error('Verification requires the pinned Node ' + (toolchain?.node?.version || 'from tools/toolchain.json') + '; running ' + process.version);
  if (!Number.isSafeInteger(jobs) || jobs < 1) throw new Error('--jobs requires a positive integer');
  if (forceFull && (requestedRows !== null || requestedProfiles !== null))
    throw new Error('--full cannot be combined with --rows or --profiles');
  if (!forceFull && (!Array.isArray(requestedRows) || !requestedRows.length || !Array.isArray(requestedProfiles)))
    throw new Error('Choose --rows name[,name] and --profiles name[,name] (or none), or use --full for final qualification.');
  const registry = resolve(root, 'tools/verification.mjs');
  const {WITNESSES: names} = await import(pathToFileURL(registry).href + '?source=' + hash(readFileSync(registry)));
  if (!Array.isArray(names) || names.some(name => typeof name !== 'string' || !/^[a-z0-9-]+$/.test(name))
    || new Set(names).size !== names.length) throw new Error('invalid witness registry');
  const selected = forceFull ? names : [...new Set(requestedRows)];
  if (selected.some(name => !names.includes(name))) throw new Error('Unknown retained row: ' + selected.filter(name => !names.includes(name)).join(', '));
  const profiles = forceFull ? Object.keys(BUILD_PROFILES) : [...new Set(requestedProfiles)];
  if (profiles.some(profile => !Object.hasOwn(BUILD_PROFILES, profile))) throw new Error('Unknown build profile: ' + profiles.filter(profile => !Object.hasOwn(BUILD_PROFILES, profile)).join(', '));
  profiles.sort((a, b) => Object.keys(BUILD_PROFILES).indexOf(a) - Object.keys(BUILD_PROFILES).indexOf(b));
  mkdirSync(directory, {recursive: true});
  const lockPath = resolve(root, 'dist/verify-merge/running.lock');
  mkdirSync(dirname(lockPath), {recursive: true});
  let lock;
  try { lock = openSync(lockPath, 'wx'); writeFileSync(lock, JSON.stringify({pid: process.pid, base, head, startedAt: new Date(started).toISOString()})); }
  catch (error) { if (error.code === 'EEXIST') throw new Error('A verification owns ' + lockPath + '; inspect its recorded process before removing an abandoned lock.'); throw error; }
  const destination = receiptPath || resolve(directory, 'receipts', head + '.json');
  try {
    const builds = [];
    for (const profile of profiles) {
      onProgress('Checking ' + profile + ' build inputs and gates');
      const result = await build(profile, root, resolve(directory, head + '-' + profile + '.log'));
      builds.push(result);
      onProgress(profile + ': ' + result.action + ' (' + (result.ms / 1000).toFixed(2) + ' s)');
      if (result.exitCode) break;
    }
    const dirt = authoredChanges(root, head), beforeRows = trackedSnapshot(root);
    let result = null, runnerFailure = null;
    const buildFailed = builds.some(row => row.exitCode) || builds.length !== profiles.length;
    if (!buildFailed) {
      try {
        onProgress('Running ' + selected.length + ' explicitly selected Node rows with ' + jobs + ' workers; ' + (names.length - selected.length) + ' not selected');
        result = await runNodeWitnesses(selected, {repoRoot: root, jobs, onResult: row => onProgress(row.verdict.toUpperCase()
          + ' ' + row.name + ' ' + (row.ms / 1000).toFixed(2) + ' s'), quiet: true});
      } catch (error) { runnerFailure = String(error.stack || error); }
    }
    const stable = beforeRows === trackedSnapshot(root) && revision(root, 'HEAD') === head;
    const outcomes = new Map((result?.rows || []).map(row => [row.name, row]));
    const rows = selected.map(name => outcomes.has(name) ? {name, action: 'run', outcome: outcomes.get(name)} : {
      name, action: 'not-run', reason: buildFailed ? 'build failed before witness execution' : runnerFailure || 'no runner outcome',
    });
    const coverage = rows.map(row => row.outcome || {name: row.name, verdict: 'missing', detail: row.reason});
    const completeNodeObservation = forceFull && !buildFailed && Boolean(result) && !result.interrupted && stable
      && coverage.every(row => !['missing', 'timeout'].includes(row.verdict));
    const record = {schema: SCHEMA, base, baseRef, head, startedAt: new Date(started).toISOString(), finishedAt: new Date().toISOString(),
      ms: Date.now() - started, scope: forceFull ? 'full-node' : 'focused-owner', node: process.version,
      sourceMatchesHead: dirt.length === 0 && stable, authoredChanges: dirt, sourceStable: stable,
      requestedProfiles: profiles, builds, pack: process.env.RAPIER_PACK || 'release', jobs, rows, coverage,
      notSelected: names.filter(name => !selected.includes(name)), completeNodeObservation, runnerFailure,
      nodeMs: result?.ms || 0, browserRequired: coverage.filter(row => row.verdict === 'skip').map(row => row.name),
      exitCode: buildFailed || dirt.length || !stable || !result || result.exitCode ? 1 : 0};
    record.digest = hash(JSON.stringify(record));
    save(destination, record);
    onProgress('Receipt: ' + destination);
    return {...record, receiptPath: destination};
  } finally { closeSync(lock); unlinkSync(lockPath); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2), options = {};
    const take = flag => { const index = args.indexOf(flag); if (index < 0) return null;
      if (!args[index + 1] || args[index + 1].startsWith('--')) throw new Error(flag + ' needs a value'); return args.splice(index, 2)[1]; };
    const requestedJobs = take('--jobs'), receipt = take('--receipt'), directory = take('--directory');
    const rows = take('--rows'), profiles = take('--profiles');
    if (requestedJobs !== null) options.jobs = Number(requestedJobs);
    if (receipt !== null) options.receiptPath = resolve(receipt);
    if (directory !== null) options.directory = resolve(directory);
    if (rows !== null) options.rows = rows.split(',');
    if (profiles !== null) options.profiles = profiles === 'none' ? [] : profiles.split(',');
    const fullAt = args.indexOf('--full');
    if (fullAt >= 0) { args.splice(fullAt, 1); options.forceFull = true; }
    if (args.length !== 2 || args.some(value => value.startsWith('--')))
      throw new Error('Usage: node tools/verify-merge.mjs <base> <head> (--rows name[,name] --profiles name[,name]|none | --full) [--jobs N] [--receipt file]');
    const result = await verifyMerge(args[0], args[1], options);
    console.log(JSON.stringify({head: result.head, scope: result.scope, ms: result.ms,
      ran: result.rows.filter(row => row.action === 'run').length, notSelected: result.notSelected.length,
      browserRequired: result.browserRequired, exitCode: result.exitCode, receipt: result.receiptPath}));
    process.exitCode = result.exitCode;
  } catch (error) { console.error(error.stack || error); process.exitCode = 1; }
}

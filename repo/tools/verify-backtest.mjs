// SPDX-License-Identifier: AGPL-3.0-only
import {spawn, spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createWriteStream} from 'node:fs';
import {appendFile, cp, lstat, mkdir, open, readFile, readdir, readlink, realpath, rename, stat, unlink, writeFile} from 'node:fs/promises';
import {availableParallelism, cpus, totalmem} from 'node:os';
import {delimiter, dirname, join, relative, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {runNodeWitnesses} from './witness-node.mjs';

const SELF = fileURLToPath(import.meta.url);
const REPO_ROOT = resolve(dirname(SELF), '..');
const PROFILES = ['reader', 'full'];
const FAILED = new Set(['fail', 'error', 'missing', 'timeout']);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const elapsed = start => Math.round(performance.now() - start);
const median = values => {
  const sorted = [...values].sort((a, b) => a - b), mid = Math.floor(sorted.length / 2);
  return !sorted.length ? null : sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

function git(root, args, trim = true) {
  const result = spawnSync('git', ['-C', root, ...args], {encoding: 'utf8', maxBuffer: 64 * 1024 * 1024});
  if (result.error || result.status) throw result.error || new Error(result.stderr || 'git ' + args.join(' '));
  return trim ? result.stdout.trim() : result.stdout;
}

async function json(path, value) {
  await mkdir(dirname(path), {recursive: true});
  const temporary = path + '.' + process.pid + '.tmp';
  await writeFile(temporary, JSON.stringify(value, null, 2) + '\n');
  await rename(temporary, path);
}

async function readJSON(path) {
  try { return JSON.parse(await readFile(path, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

function intactRecord(value) {
  if (!value || typeof value.digest !== 'string') return false;
  const {digest, ...body} = value;
  return hash(JSON.stringify(body)) === digest;
}

async function command(args, cwd, logPath, env) {
  await mkdir(dirname(logPath), {recursive: true});
  const log = createWriteStream(logPath), started = performance.now();
  return new Promise((resolveCommand, reject) => {
    const child = spawn(process.execPath, args, {cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe']});
    let interrupted = null, failure = null;
    const terminate = signal => {
      interrupted ||= signal;
      try { process.kill(-child.pid, 'SIGTERM'); } catch (error) { if (error.code !== 'ESRCH') failure ||= error; }
    };
    const onInt = () => terminate('SIGINT'), onTerm = () => terminate('SIGTERM');
    process.once('SIGINT', onInt); process.once('SIGTERM', onTerm);
    child.stdout.pipe(log, {end: false}); child.stderr.pipe(log, {end: false});
    child.once('error', error => { failure = error; });
    child.once('close', (exitCode, signal) => {
      process.removeListener('SIGINT', onInt); process.removeListener('SIGTERM', onTerm);
      log.end(() => failure ? reject(failure) : resolveCommand({args, exitCode, signal, interrupted, ms: elapsed(started), log: logPath}));
    });
  });
}

async function build(root, output) {
  const started = performance.now(), profiles = [];
  for (const profile of PROFILES) {
    const result = await command(['tools/build.mjs'], root, join(output, 'build-' + profile + '.log'),
      {...process.env, RAPIER_PACK: 'fast', RAPIER_PROFILE: profile});
    profiles.push({profile, ...result});
    if (result.interrupted || result.exitCode !== 0) break;
  }
  return {ms: elapsed(started), profiles, complete: profiles.length === PROFILES.length && profiles.every(row => row.exitCode === 0)};
}

async function artifacts(root) {
  const paths = new Set(['rapier.html', 'rapier-reader.html', 'sw.js', 'AGENT-TOOLS.json',
    'mcp/render-assets.mjs', 'tools/engine-ownership.json']);
  const visit = async relative => {
    let entries;
    try { entries = await readdir(join(root, relative), {withFileTypes: true}); }
    catch (error) { if (error.code === 'ENOENT') return; throw error; }
    for (const entry of entries) {
      const path = relative + '/' + entry.name;
      if (entry.isDirectory()) {
        if (path !== 'dist/witness' && !entry.name.startsWith('.')) await visit(path);
      } else if (entry.isFile()) paths.add(path);
    }
  };
  await visit('dist');
  const result = {};
  for (const path of [...paths].sort()) {
    try { result[path] = hash(await readFile(join(root, path))); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  return result;
}

async function changedArtifacts(root, expected) {
  const observed = await artifacts(root);
  return [...new Set([...Object.keys(expected), ...Object.keys(observed)])].sort()
    .filter(path => observed[path] !== expected[path]);
}

async function trackedSource(root, artifactPaths) {
  const top = git(root, ['rev-parse', '--show-toplevel']);
  const generated = new Set(artifactPaths.map(path => relative(top, join(root, path)).split('\\').join('/')));
  const untracked = [];
  for (const path of git(top, ['ls-files', '--others', '--exclude-standard', '-z'], false).split('\0').filter(Boolean).sort()) {
    if (generated.has(path)) continue;
    const full = join(top, path);
    try { untracked.push([path, 'link', await readlink(full)]); }
    catch (error) {
      if (error.code !== 'EINVAL') throw error;
      untracked.push([path, 'file', hash(await readFile(full))]);
    }
  }
  return hash(JSON.stringify([git(top, ['diff', '--binary', '--no-ext-diff', '--no-textconv', 'HEAD', '--',
    ...[...generated].map(path => ':(top,exclude,literal)' + path)], false), untracked]));
}

async function enrollment(root, head) {
  const path = pathToFileURL(join(root, 'tools', 'verification.mjs'));
  path.searchParams.set('head', head);
  const {WITNESSES} = await import(path.href);
  if (!Array.isArray(WITNESSES) || !WITNESSES.length || WITNESSES.some(name => typeof name !== 'string' || !/^[a-z0-9-]+$/.test(name))
    || new Set(WITNESSES).size !== WITNESSES.length) throw new Error('Invalid historical verification.mjs');
  return WITNESSES;
}

async function selectionFor(root, pair, knownFailures, all, directory) {
  const request = join(directory, 'selection-request.json'), output = join(directory, 'selection.json');
  await json(request, {repoRoot: root, ...pair, knownFailures});
  const result = await command(['--max-old-space-size=1024', join(REPO_ROOT, 'tools/affected-rows-worker.mjs'), request, output],
    REPO_ROOT, join(directory, 'selection.log'), process.env);
  if (result.exitCode === 0 && !result.interrupted) return {selection: await readJSON(output), command: result};
  const reason = 'Affected-row analysis did not complete; run every retained row';
  const selection = {schema: 'rapier-affected-rows/1', ...pair, selected: all, skipped: [], always: {},
    changedFiles: git(root, ['diff', '--name-only', pair.base, pair.head, '--']).split('\n').filter(Boolean),
    conservative: true, uncertainties: [reason], fallback: result,
    rows: all.map(name => ({name, selected: true, reasons: [reason], dependencies: [], profiles: [...PROFILES]}))};
  await json(output, selection);
  return {selection, command: result};
}

async function dependencies(root = REPO_ROOT) {
  const result = [];
  for (const location of ['mcp/node_modules', 'tools/node_modules']) {
    const source = join(root, location), digest = createHash('sha256'), packages = {};
    let directory;
    try { directory = await lstat(source); }
    catch (error) { if (error.code !== 'ENOENT') throw error; result.push({location, missing: true}); continue; }
    if (!directory.isDirectory() || directory.isSymbolicLink())
      throw new Error('Dependency root must be a private directory: ' + source);
    let files = 0;
    const visit = async subdirectory => {
      const entries = (await readdir(join(source, subdirectory), {withFileTypes: true})).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
      for (const entry of entries) {
        const path = subdirectory ? subdirectory + '/' + entry.name : entry.name;
        if (entry.isDirectory()) await visit(path);
        else if (entry.isSymbolicLink()) {
          const destination = await realpath(join(source, path));
          const inside = relative(await realpath(source), destination);
          if (inside === '..' || inside.startsWith('../') || inside.startsWith('..\\'))
            throw new Error('Dependency link escapes its private package directory: ' + location + '/' + path);
          digest.update('link\0' + path + '\0' + await readlink(join(source, path)) + '\0');
        }
        else if (entry.isFile()) {
          const bytes = await readFile(join(source, path)); files++;
          digest.update('file\0' + path + '\0' + (await stat(join(source, path))).mode + '\0' + bytes.length + '\0').update(bytes);
          if (entry.name === 'package.json') {
            try { const value = JSON.parse(bytes); if (value.name && value.version) packages[path] = value.name + '@' + value.version; }
            catch (_) {}
          }
        }
      }
    };
    await visit('');
    result.push({location, files, sha256: digest.digest('hex'), packages});
  }
  return result;
}

const PROVIDER_FILE = 'mcp/node_modules/@cloudflare/workers-oauth-provider/dist/oauth-provider.js';

async function copyDependencies(root, installed, providerSeed, sourceDigest) {
  for (const {location, missing} of installed) {
    if (missing) continue;
    const source = join(REPO_ROOT, location), target = join(root, location);
    let existing;
    try { existing = await lstat(target); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (existing && (!existing.isDirectory() || existing.isSymbolicLink()))
      throw new Error('Historical dependencies must be private directories: ' + target);
    if (existing) continue;
    await mkdir(dirname(target), {recursive: true});
    await cp(source, target, {recursive: true, force: false, errorOnExist: true, verbatimSymlinks: true});
  }
  if (providerSeed) await writeFile(join(root, PROVIDER_FILE), providerSeed);
  const installedPrivate = await dependencies(root);
  const evidence = {sourceDigest, providerSeedSha256: providerSeed ? hash(providerSeed) : null,
    installedSha256: hash(JSON.stringify(installedPrivate)), installed: installedPrivate};
  const path = join(root, '../.git/verify-backtest-dependencies.json'), prior = await readJSON(path);
  if (prior && JSON.stringify(prior) !== JSON.stringify(evidence))
    throw new Error('Private dependency inputs changed; use a new --output directory');
  if (!prior) await json(path, evidence);
  return evidence;
}

async function prepareRuntime(root, output, providerSeed) {
  const script = join(root, 'mcp/prepare-provider.mjs');
  let source;
  try { source = await readFile(script); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return {complete: true, action: 'historical tree has no provider preparation', installed: await dependencies(root)};
  }
  if (providerSeed) await writeFile(join(root, PROVIDER_FILE), providerSeed);
  const result = await command(['mcp/prepare-provider.mjs'], root, join(output, 'prepare-runtime.log'), process.env);
  let preparedSha256 = null;
  try { preparedSha256 = hash(await readFile(join(root, PROVIDER_FILE))); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  return {complete: result.exitCode === 0 && !result.interrupted, command: result,
    preparerSha256: hash(source), providerSeedSha256: providerSeed ? hash(providerSeed) : null,
    preparedSha256, installed: await dependencies(root)};
}

async function rows(root, names, jobs, output) {
  const journal = join(output, 'rows.jsonl');
  await writeFile(journal, '');
  let writes = Promise.resolve(), result;
  const observed = [], began = performance.now();
  try {
    result = await runNodeWitnesses(names, {repoRoot: root, jobs, quiet: true, onResult: row => {
      observed.push(row);
      writes = writes.then(() => appendFile(journal, JSON.stringify(row) + '\n'));
      console.log(row.verdict.toUpperCase(), row.name, row.wallMs + ' ms');
    }});
  } catch (error) {
    result = {schema: 1, node: process.version, jobs, ms: elapsed(began), rows: observed,
      blocked: {code: error.code || 'RUNNER_ERROR', message: String(error.stack || error)}, exitCode: error.exitCode || 1};
  }
  await writes;
  await json(join(output, 'rows.json'), result);
  return result;
}

const observedExactly = (result, names) => !result.interrupted && !result.blocked
  && result.rows.length === names.length && new Set(result.rows.map(row => row.name)).size === names.length
  && names.every(name => result.rows.some(row => row.name === name));

function summarize(config, records) {
  const complete = records.filter(row => row.status === 'complete');
  const misses = complete.flatMap(row => row.misses.map(name => ({commit: row.head, row: name})));
  const before = complete.map(row => row.beforeMs), after = complete.map(row => row.afterMs);
  const byRow = new Map();
  for (const commit of complete) for (const row of commit.full.rows) {
    if (!byRow.has(row.name)) byRow.set(row.name, []);
    byRow.get(row.name).push(row.wallMs);
  }
  return {schema: 1, ...config, updatedAt: new Date().toISOString(),
    requested: config.count, completed: complete.length, blocked: records.filter(row => row.status !== 'complete').length,
    zeroMisses: complete.length === config.count && misses.length === 0, misses,
    differentFailureOutcomes: complete.flatMap(row => row.differentFailureOutcomes.map(change => ({commit: row.head, ...change}))),
    timing: {beforeMedianMs: median(before), beforeWorstMs: before.length ? Math.max(...before) : null,
      afterMedianMs: median(after), afterWorstMs: after.length ? Math.max(...after) : null,
      savedMedianMs: median(complete.map(row => row.savedMs))},
    slowest: [...byRow].map(([name, values]) => ({name, medianMs: median(values), worstMs: Math.max(...values), runs: values.length}))
      .sort((a, b) => b.medianMs - a.medianMs).slice(0, 10),
    commits: records.map(({full, affected, selection, ...record}) => ({...record,
      fullRows: full?.rows.length ?? 0, affectedRows: affected?.rows.length ?? 0}))};
}

async function main() {
  const toolchain = await readJSON(join(REPO_ROOT, 'tools', 'toolchain.json'));
  if (process.version !== toolchain.node.version) throw new Error('Use the pinned Node ' + toolchain.node.version + '; found ' + process.version);
  if (process.env.PATH?.split(delimiter)[0] !== dirname(process.execPath))
    process.env.PATH = dirname(process.execPath) + delimiter + (process.env.PATH || '');
  const args = process.argv.slice(2);
  const option = (name, fallback) => {
    const at = args.indexOf(name);
    if (at < 0) return fallback;
    if (!args[at + 1] || args[at + 1].startsWith('--')) throw new Error(name + ' needs a value');
    return args.splice(at, 2)[1];
  };
  const count = Number(option('--count', '60'));
  const jobs = Number(option('--jobs', '2'));
  const headArg = option('--head', 'HEAD');
  const originalPath = option('--provider-original', null);
  const providerOriginal = originalPath ? await readFile(resolve(originalPath)) : null;
  const providerSeed = providerOriginal || await readFile(join(REPO_ROOT, PROVIDER_FILE)).catch(error => {
    if (error.code !== 'ENOENT') throw error; return null;
  });
  const output = resolve(option('--output', join(REPO_ROOT, 'dist', 'verify-backtest')));
  const resumeAt = args.indexOf('--resume'), resume = resumeAt >= 0;
  if (resume) args.splice(resumeAt, 1);
  if (args.length || !Number.isSafeInteger(count) || count < 1 || !Number.isSafeInteger(jobs) || jobs < 1)
    throw new Error('Usage: node tools/verify-backtest.mjs [--head HEAD] [--count 60] [--jobs 2] [--output DIR] [--provider-original file] [--resume]');
  const gitRoot = git(REPO_ROOT, ['rev-parse', '--show-toplevel']);
  const head = git(gitRoot, ['rev-parse', headArg + '^{commit}']);
  const chain = git(gitRoot, ['rev-list', '--first-parent', '--max-count=' + (count + 1), head]).split('\n');
  if (chain.length !== count + 1) throw new Error('Need ' + (count + 1) + ' complete first-parent commits; found ' + chain.length);
  const installedDependencies = await dependencies();
  const config = {head, count, jobs, node: process.version, installedDependencies,
    dependenciesSha256: hash(JSON.stringify(installedDependencies)),
    providerOriginalSha256: providerOriginal ? hash(providerOriginal) : null,
    providerSeedSha256: providerSeed ? hash(providerSeed) : null,
    driverSha256: hash(await readFile(SELF)),
    parserSha256: hash(await readFile(join(REPO_ROOT, 'agent/vendor/acorn.mjs'))),
    executableSha256: hash(await readFile(process.execPath)),
    analyzerSha256: hash(await readFile(join(REPO_ROOT, 'tools', 'affected-rows.mjs'))),
    analyzerWorkerSha256: hash(await readFile(join(REPO_ROOT, 'tools', 'affected-rows-worker.mjs'))),
    analyzerHeapMiB: 1024,
    runnerSha256: hash(await readFile(join(REPO_ROOT, 'tools', 'witness-node.mjs'))),
    runnerMetaSha256: hash(await readFile(join(REPO_ROOT, 'tools', 'witness-node-meta.mjs'))),
    lockSha256: hash(await readFile(join(REPO_ROOT, 'tools', 'witness-lock.mjs'))),
    execArgv: process.execArgv,
    execArgvSha256: hash(JSON.stringify(process.execArgv)),
    environmentSha256: hash(JSON.stringify(Object.keys(process.env).sort().map(key => [key, process.env[key]]))),
    method: 'Each historical head builds reader, document and full once with its own builder. Both row sets execute separately against those artifacts. Both totals include the same measured build time; historical build reuse receives no credit. A later full failure does not influence that commit selection.',
    machine: {availableParallelism: availableParallelism(), cpu: cpus()[0]?.model, memoryBytes: totalmem()}};
  await mkdir(output, {recursive: true});
  const lockPath = join(output, 'running.lock');
  let lock;
  try { lock = await open(lockPath, 'wx'); await lock.writeFile(JSON.stringify({pid: process.pid, head, startedAt: new Date().toISOString()})); }
  catch (error) { if (error.code === 'EEXIST') throw new Error('A backtest owns ' + lockPath + '; inspect its process before removing an abandoned lock'); throw error; }
  try {
  const prior = await readJSON(join(output, 'summary.json'));
  if (prior && !resume) throw new Error('Output has a prior run; use --resume or a new --output directory');
  const identityKeys = ['head', 'count', 'jobs', 'node', 'driverSha256', 'parserSha256', 'executableSha256', 'analyzerSha256', 'analyzerWorkerSha256',
    'analyzerHeapMiB', 'runnerSha256', 'runnerMetaSha256', 'lockSha256', 'execArgvSha256', 'environmentSha256', 'dependenciesSha256', 'providerOriginalSha256', 'providerSeedSha256'];
  const identity = hash(JSON.stringify(identityKeys.map(key => config[key])));
  if (prior && (identityKeys.some(key => prior[key] !== config[key]) || JSON.stringify(prior.execArgv) !== JSON.stringify(config.execArgv)))
    throw new Error('Resume inputs changed; use a new --output directory');
  const workspace = join(output, 'work');
  const ownershipPath = join(workspace, '.git', 'verify-backtest-owner.json');
  const ownership = {schema: 1, gitRoot, workspace};
  try { await stat(join(workspace, '.git')); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    let existing = [];
    try { existing = await readdir(workspace); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (existing.length) throw new Error('Refusing to initialize a nonempty work directory: ' + workspace);
    await mkdir(workspace, {recursive: true});
    git(workspace, ['init', '--quiet']);
    const common = resolve(gitRoot, git(gitRoot, ['rev-parse', '--git-common-dir']));
    await mkdir(join(workspace, '.git', 'objects', 'info'), {recursive: true});
    await writeFile(join(workspace, '.git', 'objects', 'info', 'alternates'), join(common, 'objects') + '\n');
    try { await writeFile(join(workspace, '.git', 'shallow'), await readFile(join(common, 'shallow'))); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    git(workspace, ['update-ref', '--no-deref', 'HEAD', head]);
    git(workspace, ['config', 'core.sparseCheckout', 'true']);
    await mkdir(join(workspace, '.git', 'info'), {recursive: true});
    await writeFile(join(workspace, '.git', 'info', 'sparse-checkout'), '/*\n!/handover/returns/\n');
    await json(ownershipPath, ownership);
  }
  if (JSON.stringify(await readJSON(ownershipPath)) !== JSON.stringify(ownership))
    throw new Error('Refusing to reset an unowned work directory: ' + workspace);
  const targetRoot = join(workspace, 'repo'), records = [];
  config.privateDependencies = await copyDependencies(targetRoot, installedDependencies, providerSeed, config.dependenciesSha256);
  let knownFailures = [], priorObserved = false, priorRecordDigest = null;
  const pairs = chain.slice(0, count).map((head, index) => ({head, base: chain[index + 1]})).reverse();
  for (let index = 0; index < pairs.length; index++) {
    const pair = pairs[index], directory = join(output, 'commits', pair.head), file = join(directory, 'result.json');
    const kept = resume ? await readJSON(file) : null;
    if (intactRecord(kept) && kept.status === 'complete' && kept.identity === identity && kept.head === pair.head && kept.base === pair.base
      && kept.baselineDigest === priorRecordDigest) {
      records.push(kept); knownFailures = kept.full.rows.filter(row => FAILED.has(row.verdict)).map(row => row.name);
      priorObserved = true;
      priorRecordDigest = kept.digest;
      continue;
    }
    console.log('COMMIT', index + 1, 'of', count, pair.head);
    git(workspace, ['reset', '--hard', '--quiet', pair.head]);
    await mkdir(directory, {recursive: true});
    const began = performance.now();
    const all = await enrollment(targetRoot, pair.head);
    const analysis = await selectionFor(targetRoot, pair, knownFailures, all, directory), selection = analysis.selection;
    const analysisMs = elapsed(began);
    if (selection.rows.length !== all.length || all.some(name => !selection.rows.some(row => row.name === name)))
      throw new Error('Analyzer enrollment differs from historical verification.mjs at ' + pair.head);
    selection.baseline = {completePreviousPair: priorObserved};
    if (!priorObserved) {
      const reason = 'No complete full observation for the base; run every retained row';
      selection.selected = [...all]; selection.skipped = []; selection.conservative = true;
      selection.uncertainties = [...selection.uncertainties, reason];
      for (const row of selection.rows) { row.selected = true; row.reasons.push(reason); }
    }
    await json(join(directory, 'selection.json'), selection);
    const runtime = analysis.command.interrupted ? {complete: false, interrupted: true}
      : await prepareRuntime(targetRoot, directory, providerSeed);
    const built = runtime.complete ? await build(targetRoot, directory) : {complete: false, profiles: [], ms: 0};
    const selectionEvidence = {file: join(directory, 'selection.json'), sha256: hash(await readFile(join(directory, 'selection.json'))),
      selected: selection.selected, skipped: selection.skipped, conservative: selection.conservative, uncertainties: selection.uncertainties};
    const record = {...pair, identity, baselineDigest: priorRecordDigest, index: index + 1, analysisMs, analysis: analysis.command, runtime, build: built,
      selection: selectionEvidence, totalRows: all.length, selectedRows: selection.selected.length,
      status: runtime.interrupted || runtime.command?.interrupted ? 'interrupted' : runtime.complete ? 'build-blocked' : 'runtime-blocked'};
    if (built.complete) {
      const exact = await artifacts(targetRoot);
      record.artifacts = exact;
      record.runtimeBefore = hash(JSON.stringify(await dependencies(targetRoot)));
      record.sourceBefore = await trackedSource(targetRoot, Object.keys(exact));
      await mkdir(join(directory, 'full'), {recursive: true});
      record.full = await rows(targetRoot, all, jobs, join(directory, 'full'));
      record.sourceAfterFull = await trackedSource(targetRoot, Object.keys(exact));
      record.runtimeAfterFull = hash(JSON.stringify(await dependencies(targetRoot)));
      record.alteredByFull = await changedArtifacts(targetRoot, exact);
      if (record.alteredByFull.length && record.sourceAfterFull === record.sourceBefore) {
        record.rebuild = await build(targetRoot, join(directory, 'restore-build'));
        record.stillAltered = await changedArtifacts(targetRoot, exact);
        record.sourceAfterRestore = await trackedSource(targetRoot, Object.keys(exact));
        record.runtimeAfterRestore = hash(JSON.stringify(await dependencies(targetRoot)));
      }
      if (observedExactly(record.full, all) && record.sourceAfterFull === record.sourceBefore && record.runtimeAfterFull === record.runtimeBefore
        && (!record.rebuild || record.rebuild.complete && record.sourceAfterRestore === record.sourceBefore && record.runtimeAfterRestore === record.runtimeBefore)
        && !record.stillAltered?.length) {
        await mkdir(join(directory, 'affected'), {recursive: true});
        record.affected = await rows(targetRoot, selection.selected, jobs, join(directory, 'affected'));
        record.sourceAfterAffected = await trackedSource(targetRoot, Object.keys(exact));
        record.runtimeAfterAffected = hash(JSON.stringify(await dependencies(targetRoot)));
        record.alteredByAffected = await changedArtifacts(targetRoot, exact);
        if (observedExactly(record.affected, selection.selected) && record.sourceAfterAffected === record.sourceBefore
          && record.runtimeAfterAffected === record.runtimeBefore && !record.alteredByAffected.length) {
          const selected = new Set(selection.selected);
          record.misses = record.full.rows.filter(row => FAILED.has(row.verdict) && !selected.has(row.name)).map(row => row.name);
          const observed = new Map(record.affected.rows.map(row => [row.name, row]));
          record.differentFailureOutcomes = record.full.rows.filter(row => selected.has(row.name) && (FAILED.has(row.verdict) || FAILED.has(observed.get(row.name)?.verdict))
            && observed.get(row.name)?.verdict !== row.verdict).map(row => ({name: row.name, full: row.verdict,
            affected: observed.get(row.name)?.verdict ?? 'missing'}));
          record.beforeMs = built.ms + record.full.ms;
          record.afterMs = built.ms + analysisMs + record.affected.ms;
          record.savedMs = record.beforeMs - record.afterMs;
          record.status = 'complete';
        } else record.status = record.affected.interrupted ? 'interrupted' : !observedExactly(record.affected, selection.selected) ? 'runner-blocked'
          : record.sourceAfterAffected !== record.sourceBefore ? 'source-altered'
          : record.runtimeAfterAffected !== record.runtimeBefore ? 'runtime-altered' : 'artifacts-altered';
      } else record.status = record.full.interrupted ? 'interrupted' : !observedExactly(record.full, all) ? 'runner-blocked'
        : record.sourceAfterFull !== record.sourceBefore ? 'source-altered'
        : record.runtimeAfterFull !== record.runtimeBefore ? 'runtime-altered' : 'artifacts-altered';
    }
    priorObserved = record.status === 'complete';
    knownFailures = priorObserved ? record.full.rows.filter(row => FAILED.has(row.verdict)).map(row => row.name) : [];
    record.digest = hash(JSON.stringify(record));
    await json(file, record);
    priorRecordDigest = priorObserved ? record.digest : null;
    records.push(record);
    const summary = summarize(config, records);
    await json(join(output, 'summary.json'), summary);
    console.log('RECORDED', record.status, pair.head, record.status === 'complete' ? record.savedMs + ' ms saved; ' + record.misses.length + ' misses' : '');
    if (record.status === 'runner-blocked') { process.exitCode = record.affected?.exitCode || record.full?.exitCode || 1; return; }
    if (record.status === 'interrupted' || built.profiles.some(profile => profile.interrupted)) {
      process.exitCode = 130; return;
    }
  }
  const summary = summarize(config, records);
  await json(join(output, 'summary.json'), summary);
  console.log(JSON.stringify(summary.timing), summary.completed + '/' + count + ' complete;', summary.misses.length + ' misses');
  process.exitCode = summary.zeroMisses ? 0 : 1;
  } finally { await lock.close(); await unlink(lockPath); }
}

if (process.argv[1] && resolve(process.argv[1]) === SELF) {
  try { await main(); }
  catch (error) { console.error('ERROR', error.stack || error); process.exitCode = 1; }
}

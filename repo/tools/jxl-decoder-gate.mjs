#!/usr/bin/env node
// SPDX-License-Identifier: MIT
import {fork} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync, writeFileSync, mkdirSync, existsSync, mkdtempSync, rmSync, readdirSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {cpus, tmpdir} from 'node:os';
import {join, dirname, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {makePicture, rng, mix} from './jxl-gate/pictures.mjs';
import {ENTRIES} from './jxl-gate/entries.mjs';
import {plan, planSummary} from './jxl-gate/plan.mjs';
import {judge, TOLERANCE_8} from './jxl-gate/check.mjs';
import {compareOutcome} from './jxl-gate/compare.mjs';
import * as decoders from './jxl-gate/decoders.mjs';
import {builtPackage} from './jxl-gate/built-package.mjs';
import {versionPattern, checkTool} from '../../handover/tools/libjxl-pin.mjs';

const SELF = fileURLToPath(import.meta.url), HERE = dirname(SELF), REPO = resolve(HERE, '..');
let SOURCE = join(REPO, 'images/jxl/v7');

function args(argv) {
  const out = {mode: null, jobs: Math.max(1, cpus().length), seed: null, soak: 0, flags: {}};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--quick' || a === '--release') out.mode = a.slice(2);
    else if (a === '--soak') { out.mode = 'soak'; out.soak = +argv[++i]; }
    else if (a === '--worker') out.worker = true;
    else if (a.startsWith('--')) out.flags[a.slice(2)] = argv[++i];
    else throw new Error('Unknown argument ' + a);
  }
  return out;
}

function loader(target) {
  const cache = new Map();
  const exports = target.dir && JSON.parse(readFileSync(join(target.dir, 'package.json'), 'utf8')).exports;
  const legacyReference = target.reference && exports?.['.'] && !exports['./rapier'];
  const file = name => {
    if (!target.dir) return join(SOURCE, name + '.mjs');
    const key = legacyReference && (name === 'rapier' || name === 'max') ? '.' : './' + name;
    const exp = exports[key];
    const rel = typeof exp === 'string' ? exp : exp.node || exp.import;
    return join(target.dir, rel);
  };
  return async name => { if (!cache.has(name)) cache.set(name, import(pathToFileURL(file(name)).href)); return cache.get(name); };
}

function resolveTarget(flags) {
  if (flags.tarball) {
    const scratch = mkdtempSync(join(tmpdir(), 'gate-package-')), bytes = readFileSync(flags.tarball);
    execFileSync('tar', ['xzf', resolve(flags.tarball), '-C', scratch]);
    return {kind: 'tarball', dir: join(scratch, 'package'), tarballSha256: createHash('sha256').update(bytes).digest('hex'), scratch};
  }
  if (flags.package) return {kind: 'package', dir: resolve(flags.package), tarballSha256: null};
  if (flags.source) return {kind: 'source', dir: null, tarballSha256: null};
  const built = builtPackage(REPO, flags['build-cache']);
  return {kind: 'built', dir: built.dir, tarballSha256: null, builtFrom: built.key};
}

function treeHash(dir) {
  const hash = createHash('sha256'), walk = d => readdirSync(d, {withFileTypes: true}).sort((a, b) => a.name < b.name ? -1 : 1).forEach(e => { const f = join(d, e.name); if (e.isDirectory()) walk(f); else { hash.update(f.slice(dir.length) + '\0'); hash.update(readFileSync(f)); } });
  walk(dir); return hash.digest('hex');
}
const targetVersion = target => target.dir ? JSON.parse(readFileSync(join(target.dir, 'package.json'), 'utf8')).version : 'source tree (not the shipped build)';

async function worker(flags, targetJson) {
  const target = JSON.parse(targetJson), [djxl, own] = await decoders.decoderSet({djxl: flags.djxl, distDir: target.dir ? join(target.dir, 'dist') : SOURCE});
  async function makeCtx(t) {
    const loadT = loader(t), c = {load: loadT, cliPath: t.dir ? join(t.dir, 'dist/cli.mjs') : join(SOURCE, 'cli.mjs')};
    const [{decode}, {restore}, complete] = [await loadT('decode'), await loadT('jpeg'), await loadT('capture-complete')];
    complete.configureDecoder(decode, restore);
    return c;
  }
  const ctx = await makeCtx(target), referenceCtx = flags.compare ? await makeCtx({dir: resolve(flags.compare), reference: true}) : null;
  let shrinks = 0;
  const failuresDir = flags.out;
  mkdirSync(failuresDir, {recursive: true});
  if (flags.keep) mkdirSync(flags.keep, {recursive: true});

  async function judgeMade(made, o, pic, record) {
    const failures = [], outs = {};
    for (const d of [djxl, own]) try { outs[d.name] = await d.decode(made.bytes); } catch (error) { outs[d.name] = error; }
    outs['rapier-jxl/decode'] && (outs['rapier-jxl/decode'].hasAlpha ??= undefined);
    if (made.mode === 'jpeg') {
      const base = outs.djxl?.frames ? outs.djxl : Object.values(outs).find(x => x?.frames);
      const open = /cmyk/.test(o.file);
      const source = {width: base?.width ?? 0, height: base?.height ?? 0, depth: base?.depth ?? 8, data: new Uint8Array(0)};
      failures.push(...judge({source, mode: open ? 'open' : 'jpeg'}, outs, {record}));
      try { const back = await made.restore(made.bytes); if (!Buffer.from(back).equals(Buffer.from(made.original))) failures.push('rapier-jxl/jpeg restore does not return the original JPEG bytes'); } catch (error) { failures.push('rapier-jxl/jpeg restore threw: ' + error.message.slice(0, 160)); }
      try { const back = await djxl.restoreJpeg(made.bytes); if (!Buffer.from(back).equals(Buffer.from(made.original))) failures.push('djxl does not restore the original JPEG bytes'); } catch (error) { failures.push('djxl could not restore the JPEG: ' + String(error.message).slice(0, 160)); }
    } else if (made.openOnly) {
      for (const [index, file] of [{bytes: made.bytes, ...made.size}, ...made.more].entries()) {
        const here = index ? Object.fromEntries(await Promise.all([djxl, own].map(async d => [d.name, await d.decode(file.bytes).catch(error => error)]))) : outs;
        failures.push(...judge({source: {width: file.width, height: file.height, depth: 8, data: new Uint8Array(0)}, mode: 'lossy'}, here, {record}).map(why => 'output ' + index + ': ' + why));
      }
    } else try { failures.push(...judge({source: pic, frames: made.frames, durations: made.durations, mode: made.mode, maxError: made.maxError}, outs, {record})); } catch (error) { failures.push('the gate could not judge the file: ' + error.message); }
    return {failures, outs};
  }

  async function runCase(c) {
    const started = Date.now(), def = ENTRIES[c.entry], r = rng(mix(c.optionsSeed ?? c.seed, 'options'));
    const pic = def.jpegSource ? null : makePicture(c.family, c.width, c.height, {channels: c.channels, depth: c.depth}, c.pictureSeed ?? c.seed);
    const o = def.draw(r, pic ?? {width: 0, height: 0, depth: 8, family: c.family}, flags.length);
    if (c.force) Object.assign(o, c.force);
    if (c.large && o.effort) o.effort = 2 + (c.seed % (c.entry === 'upload' ? 2 : 8));
    if (c.exact) { if (o.effort && !c.large) o.effort = Math.max(o.effort, 2); if (o.fidelity) o.fidelity = 'exact'; if ('exact' in o) o.exact = true; if (o.args) o.args = ['--exact']; }
    const record = {}, result = {n: c.n, lossyMax: undefined, entry: c.entry, family: c.family, effort: o.effort ?? null, ok: true, failures: [], bytes: 0, ms: 0};
    let made;
    try { made = await def.run(ctx, pic, o, c); } catch (error) {
      if (def.jpegSource && error.code === 'JXL_JPEG' && /cmyk/.test(o.file)) { result.refused = error.code; return result; }
      result.ok = false; result.failures.push('the encoder threw ' + (error.code || error.name) + ': ' + String(error.message).slice(0, 200)); }
    if (made?.refused) { result.refused = made.refused; return result; }
    if (made && !(made.bytes?.length > 0)) { result.ok = false; result.failures.push('the encoder returned no bytes'); made = null; }
    let compared = null;
    if (made && referenceCtx) {
      try {
        const published = made.mode === 'exact' || made.mode === 'jpeg' ? await def.run(referenceCtx, pic, structuredClone(o), c) : null;
        const sound = published?.bytes?.length > 0 ? await judgeMade(published, o, pic, {}) : null;
        compared = compareOutcome({mode: made.mode, candidateBytes: made.bytes?.length, reference: published?.bytes, referenceFailures: sound?.failures});
        result.refStatus = compared.status; result.refBytes = compared.referenceBytes; result.refWhy = compared.why;
      } catch (error) { result.refStatus = 'reference-threw'; result.refError = (error.code || error.name) + ': ' + String(error.message).slice(0, 120); }
    }
    if (made) {
      result.bytes = made.bytes.length;
      if (flags.hashes) result.sha256 = [made.bytes, ...(made.more || []).map(file => file.bytes)]
        .map(bytes => bytes.length + ' ' + createHash('sha256').update(bytes).digest('hex')).join('\t');
      if (flags.keep && !c.noSave && !c.tag) {
        result.keptFiles = [];
        const outputs = [{bytes: made.bytes, ...(made.size || {})}, ...(made.more || [])];
        for (let index = 0; index < outputs.length; index++) {
          const output = outputs[index], id = `${String(c.n).padStart(5, '0')}-${c.entry}-${c.family}-${c.seed}${index ? '-variant-' + index : ''}`;
          const file = id + '.jxl', caseFile = id + '.case.json';
          const row = {file, caseFile, family: c.family, entry: c.entry, mode: made.mode, output: index,
            width: output.width ?? c.width, height: output.height ?? c.height,
            producer: 'jxl-decoder-gate', case: c, options: o,
            sha256: createHash('sha256').update(output.bytes).digest('hex')};
          try { row.statedHeader = (await ctx.load('metadata')).header(output.bytes); }
          catch (error) { row.headerError = {code: error.code ?? error.name, message: error.message}; }
          if (made.mode === 'jpeg') { row.originalFile = id + '.original.jpg'; writeFileSync(join(flags.keep, row.originalFile), made.original); }
          writeFileSync(join(flags.keep, file), output.bytes);
          writeFileSync(join(flags.keep, caseFile), JSON.stringify(row, null, 2) + '\n');
          result.keptFiles.push(row);
        }
      }
      const verdict = await judgeMade(made, o, pic, record);
      const outs = verdict.outs;
      result.failures.push(...verdict.failures);
      if (compared?.larger) { result.larger = true; result.failures.push(compared.failure); }
      if (c.sample && !result.failures.length && outs.djxl?.frames && outs.djxl.depth === 8 && flags.sample) {
        const id = c.entry + '-' + c.family + '-' + c.seed;
        writeFileSync(join(flags.sample, id + '.jxl'), made.bytes); writeFileSync(join(flags.sample, id + '.rgba'), outs.djxl.frames[0]);
        result.sampleId = id;
        writeFileSync(join(flags.sample, id + '.json'), JSON.stringify({width: outs.djxl.width, height: outs.djxl.height, mode: made.mode === 'exact' ? 'exact' : 'lossy'}));
      }
      if (result.failures.length) {
        result.ok = false;
        if (!c.noSave) {
        const base = join(failuresDir, c.entry + '-' + c.family + '-' + c.width + 'x' + c.height + '-' + c.seed + (c.tag ? '-' + c.tag : ''));
        writeFileSync(base + '.jxl', made.bytes);
        writeFileSync(base + '.json', JSON.stringify({case: c, options: o, failures: result.failures}, null, 1));
        }
      }
    } else if (!result.ok) {
      writeFileSync(join(failuresDir, c.entry + '-' + c.family + '-' + c.width + 'x' + c.height + '-' + c.seed + '.json'), JSON.stringify({case: c, options: o, failures: result.failures}, null, 1));
    }
    result.lossyMax = record.max; result.orderInconclusive = record.orderInconclusive; result.ms = Date.now() - started;
    return result;
  }

  async function shrink(c, limit) {
    if (ENTRIES[c.entry].jpegSource || shrinks >= limit) return null;
    shrinks++;
    let tries = 0, best = null, [w, h] = [c.width, c.height];
    const fails = async (width, height) => {
      for (let k = 0; k < 4 && tries < 160; k++) {
        tries++;
        const again = await runCase({...c, width, height, optionsSeed: c.seed, pictureSeed: c.seed + (k ? k : 0), noSave: true});
        if (!again.ok) return {width, height, optionsSeed: c.seed, pictureSeed: c.seed + k, failures: again.failures};
      }
      return null;
    };
    for (let moved = true; moved && tries < 160;) {
      moved = false;
      const steps = [[w >> 1, h], [w, h >> 1], [Math.floor(w * 0.75), h], [w, Math.floor(h * 0.75)], [w - 1, h], [w, h - 1]];
      for (const [nw, nh] of steps) {
        if (nw < 1 || nh < 1 || (nw === w && nh === h)) continue;
        const found = await fails(nw, nh);
        if (found) { best = found; [w, h] = [nw, nh]; moved = true; break; }
      }
    }
    if (!best) return {width: c.width, height: c.height, optionsSeed: c.seed, pictureSeed: c.seed, note: 'no smaller size failed in four picture seeds'};
    await runCase({...c, width: best.width, height: best.height, optionsSeed: c.seed, pictureSeed: best.pictureSeed, tag: 'smallest'});
    return best;
  }

  process.on('message', async message => {
    if (message.done) process.exit(0);
    const results = [];
    for (const c of message.cases) {
      let result = await runCase(c);
      if (!result.ok && !c.noShrink) result.smallest = await shrink(c, message.shrinkLimit);
      result.line = c;
      results.push(result);
    }
    process.send({results});
  });
  process.send({ready: true});
}

async function main() {
  const parsed = args(process.argv.slice(2)), flags = parsed.flags;
  if (flags.jobs !== undefined) { parsed.jobs = Number(flags.jobs); if (!Number.isInteger(parsed.jobs) || parsed.jobs < 1 || parsed.jobs > 64) throw new Error('--jobs must be a whole number from 1 to 64'); }
  flags.djxl ??= process.env.JXL_DJXL;
  flags.out ??= join(tmpdir(), 'jxl-decoder-gate-failures');
  if (flags.source) SOURCE = resolve(flags.source);
  if (parsed.worker) { flags.length = flags.length || 'release'; return worker(flags, process.env.GATE_TARGET); }
  if (!flags.djxl) throw new Error('Set --djxl (or JXL_DJXL) to the pinned djxl: the branch handover/tools/libjxl-pin names, docs/testing.md.');
  if (!parsed.mode) throw new Error('Choose --quick, --release or --soak <hours>.');
  if (flags.keep) {
    mkdirSync(flags.keep, {recursive: true});
    if (readdirSync(flags.keep).length)
      throw new Error('--keep must be a fresh output folder.');
  }
  checkTool('djxl', flags.djxl);
  const target = resolveTarget(flags), djxl = decoders.djxl(flags.djxl);
  const djxlVersion = await djxl.version();
  if (!versionPattern().test(djxlVersion)) throw new Error('djxl must be the pinned libjxl, not: ' + djxlVersion);
  const seed = flags.seed ? +flags.seed : parsed.mode === 'quick' ? 1 : (Date.now() % 1000000);
  const started = Date.now(), counts = {entry: {}, family: {}, effort: {}}, failures = [];
  let total = 0, refused = 0, lastReport = 0, lossyMax = 0, inconclusive = 0;
  const inconclusiveRows = [], unsound = [];
  const larger = [], sums = {}, statuses = {}, referenceErrors = [];
  const msByEntry = {}, samples = [], keptFiles = [], hashes = [];
  const bump = (group, key) => { group[key] = (group[key] || 0) + 1; };

  const runBatch = async (cases, level) => {
    const queue = cases.map((c, n) => ({...c, n})), shrinkLimit = parsed.mode === 'soak' ? 60 : 2, pending = new Set(queue.map(c => c.n));
    await new Promise((done, fail) => {
      let live = parsed.jobs, failed = false;
      const stop = error => { if (!failed) { failed = true; fail(error); } };
      for (let j = 0; j < parsed.jobs; j++) {
        const child = fork(SELF, ['--worker', ...(flags.source ? ['--source', flags.source] : []), '--djxl', flags.djxl, '--out', flags.out, ...(flags.compare ? ['--compare', flags.compare] : []), ...(flags.sample ? ['--sample', flags.sample] : []), ...(flags.hashes ? ['--hashes', '1'] : []), ...(flags.keep ? ['--keep', flags.keep] : []), '--length', parsed.mode === 'quick' ? 'quick' : 'release'], {env: {...process.env, GATE_TARGET: JSON.stringify(target)}});
        const mine = new Set();
        const feed = () => {
          const batch = queue.splice(0, 6);
          if (!batch.length) { child.send({done: true}); return; }
          for (const c of batch) mine.add(c.n);
          child.send({cases: batch, shrinkLimit});
        };
        child.on('message', message => {
          if (message.ready) return feed();
          for (const result of message.results) {
            mine.delete(result.n); pending.delete(result.n);
            lossyMax = Math.max(lossyMax, result.lossyMax || 0); if (result.orderInconclusive) { inconclusive++; if (inconclusiveRows.length < 500) inconclusiveRows.push({case: result.line, frames: result.orderInconclusive}); } total++; msByEntry[result.entry] = (msByEntry[result.entry] || 0) + result.ms; if (result.refused) refused++; bump(counts.entry, result.entry); bump(counts.family, result.family); if (result.effort) bump(counts.effort, result.effort);
            if (flags.compare && result.refStatus) {
              statuses[result.refStatus] = (statuses[result.refStatus] || 0) + 1;
              if (result.refStatus === 'reference-unsound') unsound.push({case: result.line, entry: result.entry, family: result.family, bytes: result.bytes, why: result.refWhy});
              if (result.refStatus === 'reference-threw' && referenceErrors.length < 100) referenceErrors.push({case: result.line, error: result.refError});
              if (result.refStatus === 'compared') {
                const sum = sums[result.entry] ??= {files: 0, bytes: 0, reference: 0, larger: 0};
                sum.files++; sum.bytes += result.bytes; sum.reference += result.refBytes;
                if (result.bytes > result.refBytes) { sum.larger++; larger.push({case: result.line, entry: result.entry, family: result.family, bytes: result.bytes, reference: result.refBytes, ratio: +(result.bytes / result.refBytes).toFixed(4)}); }
              }
            }
            if (flags.hashes) hashes.push(`${JSON.stringify(result.line)}\t${result.sha256 ?? 'refused ' + (result.refused ?? '-')}`);
            if (result.sampleId) samples.push({id: result.sampleId, entry: result.entry, family: result.family});
            if (result.keptFiles) keptFiles.push(...result.keptFiles);
            if (!result.ok) failures.push(result);
          }
          if (Date.now() - lastReport > 5000) { lastReport = Date.now(); process.stderr.write(`  ${total} files, ${failures.length} failures, ${Math.round((Date.now() - started) / 1000)} s\n`); }
          feed();
        });
        child.on('exit', (code, signal) => {
          if (code !== 0 || signal) stop(new Error('a worker ended with ' + (signal || 'code ' + code)));
          else if (mine.size) stop(new Error('a worker exited with ' + mine.size + ' cases unreturned'));
          if (--live === 0 && !failed) done();
        });
      }
    });
    if (pending.size) throw new Error(pending.size + ' of ' + cases.length + ' planned cases never returned');
  };

  let cases = plan(parsed.mode === 'quick' ? 'quick' : 'release', seed);
  if (flags.sample) { mkdirSync(flags.sample, {recursive: true}); const seen = new Map(); for (const c of cases) { const k = c.entry + c.family; if ((seen.get(k) || 0) < 3 && c.depth === 8 && (c.width * c.height <= 65536 || c.entry.endsWith('recompress') || c.entry === 'jpeg')) { c.sample = true; seen.set(k, (seen.get(k) || 0) + 1); } } }
  if (flags.entry && flags.count) cases = plan('release', seed, {[flags.entry]: +flags.count});
  else if (flags.entry) cases = cases.filter(c => c.entry === flags.entry);
  if (flags.only) cases = [JSON.parse(flags.only)];
  if (flags.cases) cases = readFileSync(flags.cases, 'utf8').split('\n').filter(Boolean).map(line => ({...JSON.parse(line), noShrink: true}));
  const subset = parsed.mode === 'release' && Boolean(flags.entry || flags.only || flags.cases || flags.count);
  if (parsed.mode !== 'soak' && !cases.length) throw new Error('The plan is empty: nothing to run.');
  const limit = (parsed.mode === 'soak' ? parsed.soak * 3600000 : Infinity);
  if (parsed.mode === 'soak') {
    let round = 0;
    while (Date.now() - started < limit) { await runBatch(plan('release', seed + round++).sort(() => 0.5 - Math.random()).slice(0, +(flags.round || 2000)), 'release'); process.stderr.write(`soak round ${round}: ${total} files, ${failures.length} failures\n`); }
  } else await runBatch(cases, parsed.mode);

  const seconds = Math.round((Date.now() - started) / 1000);
  const planned = parsed.mode === 'soak' ? null : planSummary(parsed.mode === 'quick' ? 'quick' : 'release', seed, createHash);
  const receipt = {
    gate: 'jxl-decoder-gate', length: subset ? 'diagnostic' : parsed.mode, complete: parsed.mode === 'release' && !subset && !failures.length && total === planned?.files, plan: planned && {version: planned.version, files: planned.files, sha256: planned.sha256}, seed, tarballSha256: target.tarballSha256, encoder: targetVersion(target), targetKind: target.kind, builtFrom: target.builtFrom ?? null,
    decoders: {djxl: djxlVersion, 'rapier-jxl/decode': 'the package under test'}, node: process.version, platform: process.platform + ' ' + process.arch,
    tolerance8: TOLERANCE_8, animationOrderInconclusive: {files: inconclusive, rows: inconclusiveRows}, timingScope: 'frame sequence in both decoders; start times and durations in rapier-jxl/decode only (the djxl adapter supplies no durations)', largestLossyDifference8: lossyMax, files: total, refused, counts, secondsByEntry: Object.fromEntries(Object.entries(msByEntry).map(([k, v]) => [k, Math.round(v / 100) / 10])), failures: failures.length, seconds, chrome: 'its own receipt (jxl-gate/chrome.mjs); not part of this run',
    compare: flags.compare ? {
      scope: 'exact and lossless cases only (still, upload, capture, capture-complete exact; JPEG recompression); lossy and maxError outputs are not compared, they are absent here, not unchanged',
      reference: {version: JSON.parse(readFileSync(join(resolve(flags.compare), 'package.json'), 'utf8')).version, treeSha256: treeHash(resolve(flags.compare)), note: 'the published artifact only if this tree hash is the published tarball\'s; a reference that threw is listed, not counted as a size pass, and its file is not decoded here'},
      outcomes: statuses, referenceErrors, byEntry: sums, referenceUnsound: {count: unsound.length, note: 'the reference\'s own file that djxl or the candidate\'s checks refuse: not a yardstick, listed, never counted as larger', file: flags.receipt ? flags.receipt.split('/').pop() + '.unsound.jsonl' : null, first: unsound.slice(0, 20)}, largerCount: larger.length, largerFailures: 'every larger row here is an exact or JPEG row against a sound reference and is in `failed`/`failures` too',
      largerRows: flags.receipt ? {file: flags.receipt.split('/').pop() + '.larger.jsonl', count: larger.length} : null,
      largest: larger.slice().sort((a, b) => b.ratio - a.ratio).slice(0, 50)} : undefined,
    failed: failures.slice(0, 200).map(f => ({case: f.line, why: f.failures, smallest: f.smallest ?? undefined}))
  };
  if (flags.hashes) writeFileSync(flags.hashes, hashes.sort().join('\n') + '\n');
  if (flags.sample) writeFileSync(join(flags.sample, 'index.json'), JSON.stringify({gate: 'jxl-decoder-gate-sample', seed, length: receipt.length, encoder: receipt.encoder, tarballSha256: receipt.tarballSha256, planSha256: receipt.plan?.sha256 ?? null, samples}, null, 1));
  if (flags.keep) writeFileSync(join(flags.keep, 'manifest.json'), JSON.stringify({gate: 'jxl-decoder-gate', scope: 'every emitted output of the planned cases; shrink probes excluded', seed,
    encoder: receipt.encoder, targetKind: receipt.targetKind, builtFrom: receipt.builtFrom, tarballSha256: receipt.tarballSha256,
    planSha256: receipt.plan?.sha256 ?? null, cases: total, files: keptFiles.sort((a, b) => a.file.localeCompare(b.file))}, null, 2) + '\n');
  if (flags.receipt && flags.compare) { writeFileSync(flags.receipt + '.larger.jsonl', larger.map(row => JSON.stringify(row)).join('\n') + (larger.length ? '\n' : '')); writeFileSync(flags.receipt + '.unsound.jsonl', unsound.map(row => JSON.stringify(row)).join('\n') + (unsound.length ? '\n' : '')); }
  if (flags.receipt) writeFileSync(flags.receipt, JSON.stringify(receipt, null, 1) + '\n');
  const byGroup = {};
  for (const f of failures) { const key = f.entry + ' / ' + f.family; byGroup[key] = (byGroup[key] || 0) + 1; }
  console.log(`${parsed.mode}: ${total} files in ${seconds} s, ${failures.length} failures (seed ${seed}, encoder ${receipt.encoder})`);
  if (flags.compare) console.log(`compared with ${receipt.compare.reference.version}: ${statuses.compared || 0} sound references, ${unsound.length} referenceUnsound (not compared), ${larger.length} larger`);
  if (inconclusive) console.log(`${inconclusive} lossy animations are inconclusive for frame order (frames too alike to tell; listed in the receipt)`);
  if (failures.length) {
    console.log('FAILED, by entry / family:'); for (const [key, n] of Object.entries(byGroup).sort((a, b) => b[1] - a[1])) console.log('  ' + n + '  ' + key);
    for (const f of failures.slice(0, 5)) console.log('  ' + JSON.stringify(f.line) + '\n    ' + f.failures[0] + (f.smallest ? '\n    smallest: ' + f.smallest.width + 'x' + f.smallest.height : ''));
    console.log('Files and reproductions: ' + flags.out);
  }
  if (target.scratch) rmSync(target.scratch, {recursive: true, force: true});
  process.exitCode = failures.length ? 1 : 0;
}
main().catch(error => { console.error(error.stack || error.message); process.exit(2); });

#!/usr/bin/env node
// SPDX-License-Identifier: MIT
import {execFileSync} from 'node:child_process';
import {mkdtempSync, rmSync, statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const cliFile = process.env.JXL_CLI ? resolve(process.env.JXL_CLI) : fileURLToPath(new URL('../cli.mjs', import.meta.url));
const toolsDir = process.env.LIBJXL_TOOLS ? resolve(process.env.LIBJXL_TOOLS) : null;
const cjxl = process.env.CJXL || (toolsDir ? join(toolsDir, 'cjxl') : 'cjxl');
const djxl = process.env.DJXL || (toolsDir ? join(toolsDir, 'djxl') : 'djxl');
const s2Bin = process.env.SSIMULACRA2 || (toolsDir ? join(toolsDir, 'ssimulacra2') : 'ssimulacra2');
const baBin = process.env.BUTTERAUGLI || (toolsDir ? join(toolsDir, 'butteraugli_main') : 'butteraugli_main');

function parseArgs(argv) {
  const photos = [];
  let mode = 'exact', qualities = [90, 92, 95, 98], jobs = 2, maxEffort = 10;
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--mode') mode = argv[++i];
    else if (a === '--qualities') qualities = argv[++i].split(',').map(Number);
    else if (a === '--jobs') jobs = Number(argv[++i]);
    else if (a === '--max-cjxl-effort') maxEffort = Number(argv[++i]);
    else photos.push(resolve(a));
  }
  return {photos, mode, qualities, jobs, maxEffort};
}

function measureLook(origPng, jxlPath, dir) {
  const decPng = join(dir, 'decoded.png');
  execFileSync(djxl, [jxlPath, decPng], {stdio: 'ignore'});
  const s2Out = execFileSync(s2Bin, [origPng, decPng], {encoding: 'utf8'}).trim().split(/\s+/).pop();
  const baOut = execFileSync(baBin, [origPng, decPng], {encoding: 'utf8'}).trim();
  const baLines = baOut.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  const baMax = Number(baLines[0]);
  const p3Match = /3-norm:\s*([0-9.]+)/i.exec(baOut);
  return {
    ssimulacra2: Number(s2Out),
    butteraugli3Norm: p3Match ? Number(p3Match[1]) : NaN,
    butteraugliMax: baMax,
  };
}

export function runExactFrontier(pngPath, jobs, maxEffort) {
  const dir = mkdtempSync(join(tmpdir(), 'jxl10-exact-'));
  try {
    const out10 = join(dir, 'ours-e10.jxl');
    const t0 = performance.now();
    execFileSync(process.execPath, [
      '--max-old-space-size=1024', cliFile, pngPath, '--out', out10,
      '--effort', '10', '--exact', '--jobs', String(jobs), '--verify', '--json',
    ], {stdio: 'ignore'});
    const ourMs = Math.round(performance.now() - t0);
    const ourBytes = statSync(out10).size;
    const decPng = join(dir, 'ours-dec.png');
    execFileSync(djxl, [out10, decPng], {stdio: 'ignore'});
    const s2Exact = Number(execFileSync(s2Bin, [pngPath, decPng], {encoding: 'utf8'}).trim().split(/\s+/).pop());

    const cjxlFrontier = [];
    for (let e = 1; e <= maxEffort; e++) {
      const cOut = join(dir, `cjxl-e${e}.jxl`);
      const c0 = performance.now();
      execFileSync(cjxl, [pngPath, cOut, '-d', '0', '-e', String(e), `--num_threads=${jobs}`], {stdio: 'ignore'});
      const cMs = Math.round(performance.now() - c0);
      const cBytes = statSync(cOut).size;
      cjxlFrontier.push({
        effort: e,
        bytes: cBytes,
        ms: cMs,
        ourDeltaPct: Number((((ourBytes - cBytes) / cBytes) * 100).toFixed(2)),
      });
    }
    return {
      photo: basename(pngPath),
      inputBytes: statSync(pngPath).size,
      jpegxl10: {bytes: ourBytes, ms: ourMs, djxlSsimulacra2: s2Exact},
      cjxlExactFrontier: cjxlFrontier,
    };
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
}

export function runLossyFrontier(pngPath, qualities, jobs) {
  const dir = mkdtempSync(join(tmpdir(), 'jxl10-lossy-'));
  try {
    const rows = [];
    for (const q of qualities) {
      const out = join(dir, `ours-q${q}.jxl`);
      const t0 = performance.now();
      execFileSync(process.execPath, [
        '--max-old-space-size=1024', cliFile, pngPath, '--out', out,
        '--effort', '10', '--quality', String(q), '--jobs', String(jobs), '--verify', '--json',
      ], {stdio: 'ignore'});
      const ourMs = Math.round(performance.now() - t0);
      const ourBytes = statSync(out).size;
      const ourLook = measureLook(pngPath, out, dir);

      let lo = 0.05, hi = 3.0;
      for (let iter = 0; iter < 9; iter++) {
        const mid = Number(((lo + hi) / 2).toFixed(4));
        const cOut = join(dir, `probe-${iter}.jxl`);
        execFileSync(cjxl, [pngPath, cOut, '-d', String(mid), '-e', '10', `--num_threads=${jobs}`], {stdio: 'ignore'});
        const look = measureLook(pngPath, cOut, dir);
        if (look.ssimulacra2 >= ourLook.ssimulacra2 && look.butteraugli3Norm <= ourLook.butteraugli3Norm) lo = mid;
        else hi = mid;
      }
      const matchedOut = join(dir, `matched-q${q}.jxl`);
      const c0 = performance.now();
      execFileSync(cjxl, [pngPath, matchedOut, '-d', String(lo), '-e', '10', `--num_threads=${jobs}`], {stdio: 'ignore'});
      const cMs = Math.round(performance.now() - c0);
      const cBytes = statSync(matchedOut).size;
      const cLook = measureLook(pngPath, matchedOut, dir);
      rows.push({
        quality: q,
        jpegxl10: {bytes: ourBytes, ms: ourMs, ...ourLook},
        cjxlMatchedS2AndBa3: {effort: 10, distance: lo, bytes: cBytes, ms: cMs, ...cLook},
        colorVideoVdp: 'unavailable_offline',
      });
    }
    return {photo: basename(pngPath), lossy: rows};
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
}

if (import.meta.url === 'file://' + resolve(process.argv[1] || '')) {
  const {photos, mode, qualities, jobs, maxEffort} = parseArgs(process.argv);
  const out = [];
  for (const p of photos) {
    if (mode === 'exact' || mode === 'both') out.push(runExactFrontier(p, jobs, maxEffort));
    if (mode === 'lossy' || mode === 'both') out.push(runLossyFrontier(p, qualities, jobs));
  }
  process.stdout.write(JSON.stringify(out, null, 2) + '\n');
}

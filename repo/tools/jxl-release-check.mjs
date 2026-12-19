#!/usr/bin/env node
// SPDX-License-Identifier: MIT
import {fork, execFileSync, spawnSync} from 'node:child_process';
import {readFileSync, writeFileSync, appendFileSync, existsSync, chmodSync, mkdirSync, mkdtempSync, rmSync, readdirSync, symlinkSync} from 'node:fs';
import {cpus, tmpdir, hostname} from 'node:os';
import {join, dirname, resolve} from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {buildRows, GATE_JPEGS} from './jxl-check/rows.mjs';
import {KNOWN_RED, settle, releaseNumbers, knownRedText} from './jxl-check/known-red.mjs';
import {writeLawsManifest} from './jxl-check/laws-manifest.mjs';
import {settleLaws} from './jxl-check/laws-settle.mjs';
import {loadPicture, SIZES, PAGES, animationFrames, ANIMATION, DESCRIPTIONS} from './jxl-check/pictures.mjs';
import {jpegBytes, jpegSize, hasJpegReconstruction} from './jxl-check/calls.mjs';
import {judge} from './jxl-gate/check.mjs';
import {djxl as djxlDecoder} from './jxl-gate/decoders.mjs';
import {FUZZ833} from './jxl-check/fuzz833.mjs';
import {checkDecoderParity} from './jxl-laws/decoder-parity.mjs';
import {verifyPublished} from './jxl-laws/identity.mjs';
import {versionPattern, checkTool} from '../../handover/tools/libjxl-pin.mjs';
import {encodePng} from './jxl-gate/png.mjs';
import {METERS, sharedMeters, createLookReader, settleMatched} from './jxl-check/matched-look.mjs';
import {readStill} from '../images/jxl/framing.mjs';
import {prepareICC} from '../images/jxl/icc-write.mjs';
import {WHOLE} from '../images/jxl/memory-device.mjs';
delete process.env.NODE_USE_ENV_PROXY;

const HERE = dirname(fileURLToPath(import.meta.url)), WORKER = join(HERE, 'jxl-check/worker.mjs');
export const BOUND_MINUTES = 25, ROW_BOUND_MS = 150000;
export const MEMORY_BUDGET_MB = 12288, WORKER_HEAP_MB = 4096, WORKER_RETIRE_MB = 1280, HOST_FLOOR_MB = 512;
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
export const hasCode = code => /^JXL_[A-Z_]+$/.test(String(code ?? ''));
const checkTmp = () => process.env.JXL_CHECK_TMP || tmpdir();

function parse(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--list') flags.list = true;
    else if (a === '--estimates') flags.estimates = true;
    else if (a.startsWith('--')) flags[a.slice(2)] = argv[++i];
    else throw new Error('Unknown argument ' + a);
  }
  return flags;
}

const EXTRA_SIZES = {
  camera: [4032, 3024], 'seeded-640': [640, 640], 'foreign/eight.jpg': [8, 8],
  'base-420.jpg': [64, 48], 'prog-420.jpg': [64, 48], 'gray.jpg': [40, 40], 'icc-srgb.jpg': [40, 40], 'odd-17x33.jpg': [17, 33],
  'bands-420-restart.jpg': [290, 600], 'bands-422.jpg': [290, 600], 'small.jpg': [96, 64], 'cmyk.jpg': [32, 24],
  'gif-two': [13, 18], 'gif-notes': [160, 480],
  anim: [ANIMATION.width, ANIMATION.height * ANIMATION.frames],
};
const FUZZ_BY_ID = new Map(FUZZ833.map(c => [c.i, c]));

export function estimateRowCost(row, sizes = SIZES) {
  const call = row.call ?? '', pic = row.source ?? row.picture, dim = pic && sizes?.[pic] ? sizes[pic] : EXTRA_SIZES[pic];
  const fuzz = call === 'fuzz833' ? FUZZ_BY_ID.get(row.case) : null;
  const [w, h] = Array.isArray(dim) ? dim : dim?.width ? [dim.width, dim.height]
    : fuzz?.image ? [fuzz.image.width, fuzz.image.height]
    : pic?.startsWith('reserved-') ? [32, 24]
    : /wide40k/.test(row.id ?? '') ? [40000, 1040] : /^phone/.test(pic ?? '') ? [4032, 3024]
    : /page|kit/.test((pic ?? '') + '|' + call) ? [1280, 1564] : [96, 64];
  const pixels = Math.max(1, w * h), mp = pixels / 1_000_000, effort = row.effort ?? 3;
  const exact = row.mode === 'exact' || (!row.mode && row.fid === 'exact');
  const hdrOr16 = Boolean(DESCRIPTIONS?.[row.picture] || row.picture === 'float32' || row.picture === 'deep16');
  const jpegRec = call === 'jpeg.recompress' || call === 'resumable.recompress';
  const wideExact = exact && pixels > WHOLE && !DESCRIPTIONS?.[row.picture] && row.picture !== 'float32';
  const warmExtraMb = row.warm || call === 'warm' ? 384 : 0;
  const callExtraMb = (/resumable|fit|variants|^resumed$/.test(call) ? 256 : 0) + warmExtraMb;
  const defaultWorkerMb = row.expectRefusal ? 320
    : pixels > WHOLE ? (effort >= 6 ? 900 + Math.ceil(pixels * 12 / 1048576) : 384 + Math.ceil(pixels * 11 / 1048576))
    : jpegRec ? 320 + Math.ceil(pixels * 24 / 1048576)
    : row.picture === 'kitpage' ? 1152
    : effort >= 6 ? ((exact ? 448 : 512) + Math.ceil(pixels * (exact ? 160 : 250) / 1048576))
    : 352 + Math.ceil(pixels * 48 / 1048576);
  const workerMb = row.workerMb ?? (defaultWorkerMb + callExtraMb);
  const verifyMb = row.djxlMb ?? (row.expectRefusal || row.mode === 'verdict' ? 128
    : wideExact ? 384
    : (row.mode === 'meter' || row.meter) ? 320 + Math.ceil(pixels * 56 / 1048576)
    : 224 + Math.ceil(pixels * 44 / 1048576));
  const peakMb = Math.max(workerMb, verifyMb);

  const pageRectMp = PAGES?.[pic]?.photoRects ? PAGES[pic].photoRects.reduce((acc, r) => acc + r.width * r.height, 0) / 1_000_000 : null;
  const searchMp = pic === 'mixedch2' ? 0.09 : pageRectMp !== null && (call === 'cc.page' || call === 'cc.kit') ? Math.max(0.03, pageRectMp) : mp;
  let estMs;
  if (row.estMs !== undefined) estMs = row.estMs;
  else if (row.expectRefusal) estMs = 60;
  else if (row.picture === 'kitpage' && effort >= 9) estMs = 240000;
  else if (jpegRec) {
    const jMult = {1: 1, 2: 1.2, 3: 1.4, 4: 2, 5: 2.8, 6: 3, 7: 3.5, 8: 6, 9: 9}[effort] ?? 1.5;
    estMs = pic === 'seeded-640' ? Math.round(effort >= 9 ? 10500 : 7200) : Math.round((45 + mp * 110) * jMult);
  } else if (exact) {
    const eMult = {1: 1, 2: 1.8, 3: 2.4, 4: 3.5, 5: 5, 6: 9, 7: 16, 8: 36, 9: 65}[effort] ?? 2.4;
    estMs = Math.round((35 + mp * 120) * eMult * (call === 'resumed' ? 1.9 : 1) + (row.warm || call === 'warm' ? 1400 : 0));
  } else if (hdrOr16) {
    const hMult = {1: 1, 2: 1.6, 3: 2.2, 4: 3.2, 5: 4.5, 6: 8, 7: 11, 8: 12, 9: 14}[effort] ?? 2.5;
    estMs = Math.round((90 + mp * 900) * hMult);
  } else if (call.startsWith('animation.')) {
    const aMult = {1: 1, 2: 1.5, 3: 2.2, 4: 4, 5: 6, 6: 12, 7: 20, 8: 32, 9: 34}[effort] ?? 2.2;
    estMs = Math.round((45 + mp * 550) * aMult);
  } else if (call === 'cc.page' || call === 'cc.kit') {
    const pMult = {1: 1, 2: 1.5, 3: 2.4, 4: 4.5, 5: 7, 6: 18, 7: 32, 8: 34, 9: 150}[effort] ?? 2.4;
    estMs = Math.round((65 + searchMp * 290) * pMult);
  } else {
    const lMult = {1: 1, 2: 1.5, 3: 2.4, 4: 5, 5: 7.5, 6: 17, 7: 30, 8: 68, 9: 155}[effort] ?? 2.5;
    const baseMs = effort >= 6 ? (52 + searchMp * (call === 'index.encode' && pic === 'page' ? 850 : 250)) : (35 + mp * 200);
    const callMult = /fit$/.test(call) ? 2.4 : /variants$/.test(call) ? 1.9 : /resumable|^resumed$/.test(call) ? 1.8
      : /^cc\.|capture-complete/.test(call) ? 1.35 : 1;
    estMs = Math.round(baseMs * lMult * callMult + (row.warm || call === 'warm' ? 1800 : 0) + (row.verify ? 300 : 0) + (row.meter || row.mode === 'meter' ? 350 + mp * 280 + METER_SEARCH * (80 + mp * 700) : 0));
  }
  return {pixels, estMs: Math.max(20, estMs), workerMb, verifyMb, peakMb, wideExact};
}

export async function runScheduled(rows, {jobs, budgetMb = MEMORY_BUDGET_MB, hostMb = () => HOST_FLOOR_MB, poolIdleMb = () => 0, costOf = estimateRowCost, run}) {
  if (!rows.length) return;
  const pending = rows.map((row, index) => ({row, index, cost: costOf(row)}))
    .sort((a, b) => b.cost.estMs - a.cost.estMs || b.cost.peakMb - a.cost.peakMb || a.index - b.index);
  let activeMb = 0, inFlight = 0;
  await new Promise((resolveAll, rejectAll) => {
    let settled = false;
    const pump = () => {
      if (settled) return;
      if (!pending.length && inFlight === 0) { settled = true; resolveAll(); return; }
      while (inFlight < jobs && pending.length) {
        const roomMb = budgetMb - hostMb() - poolIdleMb() - activeMb;
        const idx = inFlight === 0 ? 0 : pending.findIndex(item => item.cost.peakMb <= roomMb);
        if (idx < 0) break;
        const item = pending.splice(idx, 1)[0];
        inFlight++;
        let heldMb = item.cost.peakMb;
        activeMb += heldMb;
        const enterVerify = () => {
          const nextMb = Math.min(heldMb, item.cost.verifyMb);
          if (nextMb < heldMb) { activeMb -= heldMb - nextMb; heldMb = nextMb; pump(); }
        };
        Promise.resolve().then(() => run(item.row, item.cost, enterVerify)).then(
          () => { activeMb -= heldMb; inFlight--; pump(); },
          err => { activeMb -= heldMb; inFlight--; if (!settled) { settled = true; rejectAll(err); } }
        );
      }
    };
    pump();
  });
}

export async function failuresOf(row, reply, file, context) {
  const shared = {}, found = await modeFailures(row, reply, file, context, shared), problems = reply.problems ?? [];
  const lossy = row.fid && row.fid !== 'exact' || row.variant === 'maxError';
  if (reply.status === 'file' && (DESCRIPTIONS[row.picture] || row.picture === 'float32')) {
    const bytes = shared.bytes ?? new Uint8Array(readFileSync(file));
    return [...problems, ...found, ...await ownOpens(context.pkgDir, bytes, row.picture)];
  }
  if (!lossy || reply.status !== 'file' || row.mode === 'ceiling' || row.mode === 'jpegstill' || DESCRIPTIONS[row.picture] || row.picture === 'float32') return [...problems, ...found];
  const bytes = shared.bytes ?? new Uint8Array(readFileSync(file));
  const native = shared.native?.frames ? shared.native : await context.djxl.decode(bytes).catch(() => null);
  if (!native?.frames) return [...problems, ...found];
  const parity = await checkDecoderParity({bytes, native, decode: await ownDecode(context.pkgDir)});
  return [...problems, ...found, ...parity.status === 'pass' ? [] : ['rapier-jxl/decode against djxl: ' + parity.reason]];
}
async function ownOpens(pkgDir, bytes, picture) {
  const [w, h] = SIZES[picture], got = await ownDecode(pkgDir).then(decode => decode(bytes, {format: 'float32', colorSpace: 'original'})).catch(e => e);
  return got instanceof Error ? ['rapier-jxl/decode does not open the file: ' + (got.code ?? '') + ' ' + String(got.message).slice(0, 100)] : got.width === w && got.height === h ? [] : ['rapier-jxl/decode reads ' + got.width + 'x' + got.height + ', the picture is ' + w + 'x' + h];
}
async function modeFailures(row, reply, file, {djxl, djxlPath, pkgDir}, shared = {}) {
  if (reply.status === 'hang') return ['no answer in ' + Math.round(reply.ms / 1000) + ' s'];
  if (row.mode === 'verdict' && reply.status === 'none') return [];
  if (reply.status === 'error' || reply.status === 'none') {
    const code = reply.code;
    if ((row.expectRefusal ?? row.mayRefuse) && code === (row.expectRefusal ?? row.mayRefuse)) return [];
    if (reply.status === 'none') return ['returns no file' + (code ? ' (' + code + ')' : '')];
    return [(hasCode(code) ? 'throws ' + code : 'throws with no JXL_ code') + ': ' + String(reply.message).slice(0, 100)];
  }
  if (row.expectRefusal) return ['answers a call that must be refused (' + row.expectRefusal + ')'];
  if (reply.status === 'files') {
    const failures = reply.present.length === reply.widths.length ? [] : ['returns ' + reply.present.length + ' outputs for ' + reply.widths.length + ' asked'];
    for (let i = 0; i < reply.widths.length; i++) {
      if (!reply.present[i]) { failures.push('output ' + i + ' returns no file'); continue; }
      const got = await djxl.decode(new Uint8Array(readFileSync(file + '.' + i))).catch(e => e);
      if (!got?.frames) failures.push('djxl does not open output ' + i + ': ' + String(got?.message ?? got).slice(0, 80));
      else if (got.width !== reply.widths[i]) failures.push('output ' + i + ' is ' + got.width + ' wide, ' + reply.widths[i] + ' asked');
    }
    return failures;
  }
  const bytes = shared.bytes = new Uint8Array(readFileSync(file));
  if (row.mode === 'jpeg') {
    const original = jpegBytes(row.original ?? row.picture), failures = [];
    const expected = original.subarray(0, original.length - (reply.missing ?? 0));
    try { const back = await djxl.restoreJpeg(bytes); if (Buffer.compare(Buffer.from(back), Buffer.from(expected)) !== 0) failures.push('djxl restores a JPEG that differs from the original' + (reply.missing ? ` without its last ${reply.missing} B` : '')); } catch (e) { failures.push('djxl cannot restore the JPEG: ' + String(e.message).slice(0, 80)); }
    return failures;
  }
  if (row.mode === 'float') {
    const [w, h] = SIZES[row.picture], floats = await Promise.resolve().then(() => djxlFloat(djxlPath, bytes)).catch(e => e);
    return floats instanceof Error ? ['djxl does not open the file: ' + String(floats.message).slice(0, 120)] : floats.length === w * h * 3 ? [] : ['djxl reads ' + floats.length / 3 + ' pixels, the picture has ' + w * h];
  }
  const name = row.source ?? row.picture, dims = name in SIZES ? SIZES[name] : null;
  if ((row.mode === 'exact' || !row.mode && row.fid === 'exact') && dims && dims[0] * dims[1] > WHOLE && !DESCRIPTIONS[row.picture]) {
    const p = readRowPicture(name);
    return checkWideExact(bytes, p, {djxlPath, pkgDir, file});
  }
  const decoded = shared.native = await djxl.decode(bytes).catch(e => e), out = {djxl: decoded};
  if (!decoded?.frames) return ['djxl does not open the file: ' + String(decoded?.message ?? decoded).slice(0, 120)];
  if (row.mode === 'jpegstill') {
    const original = jpegBytes(row.picture), {width, height} = jpegSize(original);
    if (decoded.width !== width || decoded.height !== height) return ['djxl reads ' + decoded.width + 'x' + decoded.height + ', the JPEG is ' + width + 'x' + height];
    if (row.fid !== 'exact' || !hasJpegReconstruction(bytes)) return [];
    const back = await djxl.restoreJpeg(bytes).catch(e => e);
    return back instanceof Error ? ['djxl cannot restore the JPEG: ' + String(back.message).slice(0, 80)] : Buffer.compare(Buffer.from(back), Buffer.from(original)) ? ['djxl restores a JPEG that differs from the original'] : [];
  }
  if (row.mode === 'fuzz') return fuzzFindings(FUZZ833.find(c => c.i === row.case), reply, bytes, decoded);
  if (row.mode === 'open' || row.mode === 'lossy' && !(name in SIZES)) return decoded.frames.length ? [] : ['djxl reads no frame'];
  if (row.mode === 'anim') {
    const frames = animationFrames(ANIMATION), list = frames.map(f => ({width: f.width, height: f.height, depth: 8, data: f.data}));
    return judge({source: list[0], frames: list, durations: frames.map(f => f.duration), mode: row.fid === 'exact' ? 'exact' : 'lossy', maxError: 0}, out);
  }
  const p = readRowPicture(name);
  const source = {width: p.width, height: p.height, depth: p.data instanceof Uint16Array ? 16 : 8, data: p.data};
  if (row.mode === 'meter') return meterFindings(row, reply, file, name, p, djxlPath);
  if (row.mode === 'ceiling') {
    if (decoded.width !== p.width || decoded.height !== p.height) return ['djxl reads ' + decoded.width + 'x' + decoded.height + ', the page is ' + p.width + 'x' + p.height];
    const [theirs, ours] = await Promise.all([djxlFloat(djxlPath, bytes), ownDecode(pkgDir).then(decode => decode(bytes, {format: 'float32', colorSpace: 'srgb'}))]);
    return floatFindings(ours, theirs, p.width, p.height);
  }
  if (row.mode === 'page') {
    const got = decoded.frames[0];
    if (decoded.width !== p.width || decoded.height !== p.height || got?.length !== p.data.length) return ['djxl reads ' + decoded.width + 'x' + decoded.height + ', the page is ' + p.width + 'x' + p.height];
    for (const r of PAGES[name].exactRects) for (let y = r.y; y < r.y + r.height; y++) for (let i = (y * p.width + r.x) * 4, end = i + r.width * 4; i < end; i++)
      if (got[i] !== p.data[i]) return ['a text sample differs at ' + ((i >> 2) % p.width) + ',' + y + ' (' + got[i] + ', the page has ' + p.data[i] + ')'];
    return [];
  }
  const judged = judge({source, mode: row.mode === 'maxError' ? 'maxError' : row.mode, maxError: row.maxError ?? 3}, out);
  return row.meter ? [...judged, ...meterFindings(row, reply, file, name, p, djxlPath)] : judged;
}
const ROW_PICTURES = new Map(), ROW_PNGS = new Map(), ROW_CACHE = {dir: null, tools: {}};
function readRowPicture(name) {
  const dims = SIZES[name];
  if (dims && dims[0] * dims[1] > WHOLE) return loadPicture(name, {tools: ROW_CACHE.tools, cache: ROW_CACHE.dir});
  return ROW_PICTURES.get(name) ?? ROW_PICTURES.set(name, loadPicture(name, {tools: ROW_CACHE.tools, cache: ROW_CACHE.dir})).get(name);
}

export async function checkWideExact(bytes, p, {djxlPath, pkgDir, decode: decodeFn, file}) {
  let still;
  try { still = readStill(bytes, p.icc !== undefined ? {iccBits: prepareICC(p.icc).iccData.bitLength} : {}); }
  catch (e) { return ['invalid still framing: ' + String(e.message ?? e).slice(0, 120)]; }
  if (still.image.width !== p.width || still.image.height !== p.height)
    return ['header reads ' + still.image.width + 'x' + still.image.height + ', the picture is ' + p.width + 'x' + p.height];
  let y = 0, refSlot = null;
  for (let i = 0; i < still.frames.length; i++) {
    const f = still.frames[i], last = i === still.frames.length - 1, blends = f.blending ?? [];
    if ((f.type !== 0 && f.type !== 3) || f.duration !== 0 || f.last !== last)
      return ['band ' + i + ' has invalid frame type/last (' + f.type + ', last=' + f.last + ')'];
    if (f.x0 !== 0 || f.y0 !== y || f.width !== p.width || f.height <= 0 || y + f.height > p.height)
      return ['band ' + i + ' sits at ' + f.x0 + ',' + f.y0 + ' ' + f.width + 'x' + f.height + ', expected 0,' + y + ' ' + p.width + 'x*'];
    if (blends.some(b => b.mode !== 0 || (i > 0 && b.source !== refSlot)))
      return ['band ' + i + ' does not replace onto reference slot ' + refSlot];
    if (!last) {
      if (!Number.isInteger(f.reference) || f.reference <= 0) return ['band ' + i + ' saves no reference slot'];
      refSlot ??= f.reference;
      if (f.reference !== refSlot) return ['band ' + i + ' switches reference slot from ' + refSlot + ' to ' + f.reference];
    }
    y += f.height;
  }
  if (y !== p.height) return ['band frames cover ' + y + ' rows, the picture has ' + p.height];
  const dir = mkdtempSync(join(checkTmp(), 'wide-djxl-'));
  try {
    const jxlFile = file && existsSync(file) ? file : (writeFileSync(join(dir, 'in.jxl'), bytes), join(dir, 'in.jxl'));
    try { execFileSync(djxlPath, [jxlFile, join(dir, 'band.pam'), '--no_coalescing', '--output_frames', '--num_threads=0', '--quiet'], {stdio: 'ignore'}); }
    catch (e) { return ['djxl does not open the file: ' + String(e.message ?? e).slice(0, 120)]; }
    const pamFiles = readdirSync(dir).filter(f => f === 'band.pam' || /^band\.pam-\d+\.pam$/.test(f))
      .sort((a, b) => (a === 'band.pam' ? -1 : +a.match(/-(\d+)\.pam$/)[1]) - (b === 'band.pam' ? -1 : +b.match(/-(\d+)\.pam$/)[1]));
    if (pamFiles.length !== still.frames.length) return ['djxl wrote ' + pamFiles.length + ' band frames, expected ' + still.frames.length];
    const src16 = p.data instanceof Uint16Array;
    for (let i = 0; i < pamFiles.length; i++) {
      const pamPath = join(dir, pamFiles[i]), pam = readFileSync(pamPath); rmSync(pamPath, {force: true});
      const end = pam.indexOf('ENDHDR\n');
      if (end < 0) return ['djxl wrote a truncated PAM header on band ' + i];
      const hdr = pam.toString('latin1', 0, end), field = k => +hdr.match(new RegExp('^' + k + '\\s+(\\d+)', 'm'))?.[1];
      const bw = field('WIDTH'), bh = field('HEIGHT'), depth = field('DEPTH'), maxval = field('MAXVAL'), f = still.frames[i];
      if (bw !== f.width || bh !== f.height) return ['djxl reads band ' + i + ' as ' + bw + 'x' + bh + ', expected ' + f.width + 'x' + f.height];
      const body = pam.subarray(end + 7), pixels = bw * bh, bpc = maxval > 255 ? 2 : 1;
      if (body.length !== pixels * depth * bpc) return ['djxl wrote ' + body.length + ' B for band ' + i + ', expected ' + pixels * depth * bpc];
      const srcBase = f.y0 * p.width * 4;
      if (!src16 && bpc === 1) {
        const s = p.data;
        if (depth === 4) {
          for (let k = 0; k < pixels * 4; k++) if (body[k] !== s[srcBase + k]) { const px = k >> 2; return ['exact sample differs at ' + (px % bw) + ',' + (f.y0 + Math.floor(px / bw))]; }
        } else if (depth === 3) {
          for (let px = 0, bi = 0, si = srcBase; px < pixels; px++, bi += 3, si += 4)
            if (body[bi] !== s[si] || body[bi + 1] !== s[si + 1] || body[bi + 2] !== s[si + 2] || s[si + 3] !== 255)
              return ['exact sample differs at ' + (px % bw) + ',' + (f.y0 + Math.floor(px / bw))];
        } else if (depth === 1 || depth === 2) {
          for (let px = 0, bi = 0, si = srcBase; px < pixels; px++, bi += depth, si += 4)
            if (s[si] !== body[bi] || s[si + 1] !== body[bi] || s[si + 2] !== body[bi] || s[si + 3] !== (depth === 2 ? body[bi + 1] : 255))
              return ['exact sample differs at ' + (px % bw) + ',' + (f.y0 + Math.floor(px / bw))];
        } else return ['unexpected PAM depth ' + depth];
      } else if (src16 && bpc === 2) {
        const view = new DataView(body.buffer, body.byteOffset, body.byteLength), s = p.data;
        for (let px = 0; px < pixels; px++) {
          const si = srcBase + px * 4, r = view.getUint16(px * depth * 2, false);
          const g = depth >= 3 ? view.getUint16((px * depth + 1) * 2, false) : r;
          const b = depth >= 3 ? view.getUint16((px * depth + 2) * 2, false) : r;
          const a = depth === 4 ? view.getUint16((px * depth + 3) * 2, false) : depth === 2 ? view.getUint16((px * depth + 1) * 2, false) : 65535;
          if (s[si] !== r || s[si + 1] !== g || s[si + 2] !== b || s[si + 3] !== a)
            return ['exact 16-bit sample differs at ' + (px % bw) + ',' + (f.y0 + Math.floor(px / bw))];
        }
      } else return ['sample depth mismatch between source and djxl PAM (' + maxval + ')'];
    }
  } finally { rmSync(dir, {recursive: true, force: true}); }
  const decode = decodeFn ?? await ownDecode(pkgDir), cropW = Math.min(64, p.width);
  const seamYs = still.frames.length > 1 ? [...new Set([still.frames[0].height, still.frames.at(-1).y0])] : [0];
  const xs = [...new Set([0, Math.max(0, p.width - cropW)])];
  for (const sy of seamYs) for (const x of xs) {
    const ry = Math.max(0, Math.min(p.height - 1, sy - 2)), rh = Math.min(4, p.height - ry);
    const region = {x, y: ry, width: cropW, height: rh};
    const got = await decode(bytes, {region, format: p.data instanceof Uint16Array ? 'uint16' : 'uint8', colorSpace: 'original'}).catch(e => e);
    if (got instanceof Error) return ['rapier-jxl/decode seam crop failed: ' + (got.code ?? '') + ' ' + String(got.message).slice(0, 100)];
    for (let cy = 0; cy < rh; cy++) for (let cx = 0; cx < cropW; cx++) for (let c = 0; c < 4; c++) {
      if (got.data[(cy * cropW + cx) * 4 + c] !== p.data[((ry + cy) * p.width + x + cx) * 4 + c])
        return ['rapier-jxl/decode seam crop differs at ' + (x + cx) + ',' + (ry + cy)];
    }
  }
  return [];
}

const METER_SEARCH = 12;
function meterFindings(row, reply, file, name, picture, djxlPath) {
  const tool = process.env.JXL_SSIMULACRA2, cjxl = process.env.JXL_CJXL;
  if (!tool) return ['JXL_SSIMULACRA2 is not set: the meter rows read the file on the pinned ssimulacra2 tool'];
  if (!cjxl) return ['JXL_CJXL is not set: the meter rows read cjxl\'s file of no more bytes beside ours'];
  const dir = mkdtempSync(join(checkTmp(), 'meter-row-'));
  try {
    let srcPng = ROW_CACHE.dir ? ROW_PNGS.get(name) : null;
    if (!srcPng || !existsSync(srcPng)) {
      srcPng = join(ROW_CACHE.dir ?? dir, 'meter-src-' + name.replace(/[^\w.-]+/g, '_') + '.png');
      writeFileSync(srcPng, encodePng(picture));
      if (ROW_CACHE.dir) ROW_PNGS.set(name, srcPng);
    }
    const read = jxl => {
      execFileSync(djxlPath, [jxl, join(dir, 'decoded.png'), '--quiet'], {stdio: 'ignore'});
      const token = execFileSync(tool, [srcPng, join(dir, 'decoded.png')], {encoding: 'utf8'}).trim().split(/\s+/).pop();
      return token ? Number(token) : NaN;
    };
    const ours = read(file), size = readFileSync(file).length, effort = Math.max(1, Math.min(10, row.effort ?? 7));
    if (!Number.isFinite(ours)) return ['the ssimulacra2 tool gives no reading'];
    const theirs = join(dir, 'cjxl.jxl'), probe = join(dir, 'probe.jxl');
    let lo = 0.01, hi = 4, found = 0;
    for (let i = 0; i < METER_SEARCH; i++) {
      const distance = Math.round((lo + hi) / 2 * 1e4) / 1e4;
      execFileSync(cjxl, [srcPng, probe, '-e', String(effort), '-d', String(distance), '--quiet'], {stdio: 'ignore'});
      const n = readFileSync(probe);
      if (n.length <= size) { hi = distance; found = n.length; writeFileSync(theirs, n); } else lo = distance;
    }
    if (!found) {
      for (const d of ['4', '8', '15', '25']) {
        execFileSync(cjxl, [srcPng, probe, '-e', String(effort), '-d', d, '--quiet'], {stdio: 'ignore'});
        const n = readFileSync(probe);
        if (n.length <= size) { found = n.length; writeFileSync(theirs, n); break; }
        if (d === '25') return [`NOT PROVEN: no cjxl comparator of no more than ${size} B at any distance (d=25: ${n.length} B)`];
      }
    }
    const score = read(theirs);
    if (!Number.isFinite(score)) return ['the ssimulacra2 tool gives no reading of cjxl\'s file'];
    if (process.env.JXL_METER_TRACE) console.log(`  meter: ${row.id} tool ${ours.toFixed(3)} (${size} B), cjxl ${score.toFixed(3)} (${found} B), look ${reply.look?.toFixed(3) ?? 'not named'}`);
    return ours >= score ? [] : [`libjxl's ssimulacra2 reads ours ${ours.toFixed(2)} (${size} B) under cjxl's ${score.toFixed(2)} (${found} B) at effort ${effort}`];
  } finally { rmSync(dir, {recursive: true, force: true}); }
}
const IN_RANGE = fid => /^q(\d+)$/.test(fid ?? '') && +fid.slice(1) >= 90 && +fid.slice(1) <= 98;
export {METERS, sharedMeters};
export function relationFindings(results, published = new Map(), {lookOf = () => null, lookOfPublished = () => null} = {}) {
  const failed = [], listed = [], pct = r => (100 * r).toFixed(2) + '%';
  const higherLook = (r, ours, theirs) => {
    if (!r.fid || r.fid === 'exact' || IN_RANGE(r.fid)) return null;
    const {read, note} = sharedMeters(ours, theirs);
    if (!read.length || read.some(([m]) => ours[m] <= theirs[m])) return null;
    return ` at a higher look outside q90-98 (${read.map(([m, name]) => `${name} ${ours[m].toFixed(3)} against ${theirs[m].toFixed(3)}`).join(', ')})${note}, no fault (ruling 486)`;
  };
  const key = r => [r.call, r.picture, r.fid, r.variant ?? ''].join('|'), groups = new Map(), byEffort = new Map();
  for (const result of results) {
    const r = result.row; if (r.expectRefusal || !r.effort || /fit$|variants$|^fuzz|^cli\.|^verify\./.test(r.call)) continue;
    if (!groups.has(key(r))) groups.set(key(r), []); groups.get(key(r)).push(result);
    byEffort.set(key(r) + '|' + r.effort, result);
  }
  for (const list of groups.values()) {
    let low;
    for (const result of list.sort((a, b) => a.row.effort - b.row.effort)) {
      if (low && result.bytes > low.bytes) {
        const rise = result.bytes / low.bytes - 1, why = `effort ${result.row.effort} writes ${result.bytes} B, effort ${low.row.effort} ${low.bytes} B (+${pct(rise)})`;
        const look = rise > 0.0025 ? higherLook(result.row, lookOf(result), lookOf(low)) : null;
        (rise > 0.0025 && !look ? failed : listed).push({id: result.row.id, why: ['ladder: ' + why + (look ?? '')], law: 'ladder', numbers: {bytes: result.bytes},
          ...(rise > 0.0025 && !look && IN_RANGE(result.row.fid) && {match: {bytes: result.bytes, look: lookOf(result), theirs: low.row, theirLook: lookOf(low), theirBytes: low.bytes, published: false}})});
      }
      if (!low || result.bytes < low.bytes) low = result;
    }
  }
  for (const result of results) {
    const r = result.row; if (!r.fid || r.fid === 'exact' || !r.effort || r.variant) continue;
    const exact = byEffort.get([r.call, r.picture, 'exact', ''].join('|') + '|' + r.effort);
    if (!exact || result.bytes <= exact.bytes) continue;
    const over = result.bytes / exact.bytes - 1, why = `${r.fid} writes ${result.bytes} B, exact ${exact.bytes} B (+${pct(over)})`;
    (r.effort >= 6 || over > 0.02 ? failed : listed).push({id: r.id, why: ['lossy over exact: ' + why]});
  }
  for (const result of results) {
    const theirs = published.get(result.row.id); if (!result.row.against || !theirs) continue;
    if (result.bytes > theirs) {
      const over = result.bytes / theirs - 1, look = over > 0.0025 ? higherLook(result.row, lookOf(result), lookOfPublished(result.row.id)) : null;
      (over > 0.0025 && !look ? failed : listed).push({id: result.row.id, why: [`against npm 8.3.5: ${result.bytes} B, 8.3.5 ${theirs} B (+${pct(over)})` + (look ?? '')], law: 'over-8.3.5', numbers: {bytes: result.bytes},
        ...(over > 0.0025 && !look && IN_RANGE(result.row.fid) && {match: {bytes: result.bytes, look: lookOf(result), theirs: result.row, theirLook: lookOfPublished(result.row.id), theirBytes: theirs, published: true}})});
    }
  }
  for (const result of results) if (result.row.against && !published.has(result.row.id)) failed.push({id: result.row.id, why: ['against npm 8.3.5: the published package wrote no file for this call']});
  return {failed, listed};
}
export function fuzzFindings(c, reply, bytes, decoded) {
  if (c.gif) { const got = decoded.frames[0]; return got && c.first.every((v, i) => got[i] === v) ? [] : ['the first pixel reads ' + Array.from(got?.subarray(0, 4) ?? []).join(',') + ', the GIF has ' + c.first.join(',')]; }
  if (c.options.maxBytes !== undefined && bytes.length > c.options.maxBytes) return ['writes ' + bytes.length + ' B for maxBytes ' + c.options.maxBytes];
  const {width, height} = c.image, o = c.image.orientation ?? 1, turned = o >= 5, W = turned ? height : width, H = turned ? width : height;
  if (decoded.width !== W || decoded.height !== H) return ['djxl reads ' + decoded.width + 'x' + decoded.height + ', the picture as shown is ' + W + 'x' + H];
  if (!reply.exact) return [];
  const src = Buffer.from(c.image.data, 'base64'), got = decoded.frames[0];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const [sx, sy] = [[x, y], [width - 1 - x, y], [width - 1 - x, height - 1 - y], [x, height - 1 - y], [y, x], [y, height - 1 - x], [width - 1 - y, height - 1 - x], [width - 1 - y, x]][o - 1];
    for (let k = 0; k < 4; k++) if (got[(y * W + x) * 4 + k] !== src[(sy * width + sx) * 4 + k]) return ['an exact file differs from the picture as shown at ' + x + ',' + y];
  }
  return [];
}
export function floatFindings(ours, theirs, width, height) {
  const n = width * height, step = ours?.data?.length / n;
  if (ours?.width !== width || ours?.height !== height) return ['rapier-jxl/decode reads ' + ours?.width + 'x' + ours?.height + ', the page is ' + width + 'x' + height];
  if (step !== 3 && step !== 4) return ['rapier-jxl/decode gives ' + (ours.data?.length ?? 'no') + ' float samples for ' + n + ' pixels'];
  if (theirs?.length !== n * 3) return ['djxl gives ' + theirs?.length + ' float samples for ' + n + ' pixels'];
  let largest = 0, at = 0;
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) {
    const a = ours.data[i * step + c], b = theirs[i * 3 + c];
    if (!Number.isFinite(a) || !Number.isFinite(b)) return [(Number.isFinite(a) ? 'djxl' : 'rapier-jxl/decode') + ' reads a sample that is not a number at ' + i % width + ',' + Math.floor(i / width)];
    const d = Math.abs(a - b); if (d > largest) { largest = d; at = i; }
  }
  return largest < 1e-3 ? [] : ['rapier-jxl/decode reads ' + (largest * 255).toFixed(2) + ' levels from djxl at ' + at % width + ',' + Math.floor(at / width)];
}
function djxlFloat(path, bytes) {
  const dir = mkdtempSync(join(checkTmp(), 'check-pfm-'));
  try {
    writeFileSync(join(dir, 'a.jxl'), bytes); execFileSync(path, [join(dir, 'a.jxl'), join(dir, 'a.pfm'), '--quiet'], {stdio: 'ignore'});
    const pfm = readFileSync(join(dir, 'a.pfm'));
    let at = 0, lines = 0; while (lines < 3) if (pfm[at++] === 10) lines++;
    const [, size, scale] = pfm.toString('latin1', 0, at).split('\n'), [width, height] = size.split(' ').map(Number), view = new DataView(pfm.buffer, pfm.byteOffset + at), little = +scale < 0, out = new Float32Array(width * height * 3);
    for (let y = 0; y < height; y++) for (let i = 0; i < width * 3; i++) out[y * width * 3 + i] = view.getFloat32(((height - 1 - y) * width * 3 + i) * 4, little);
    return out;
  } finally { rmSync(dir, {recursive: true, force: true}); }
}
const OWN = new Map();
const ownDecode = dir => OWN.get(dir) ?? OWN.set(dir, (async () => {
  const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')), exp = manifest.exports['./decode'];
  return (await import(pathToFileURL(join(dir, typeof exp === 'string' ? exp : exp.node || exp.import)).href)).decode;
})()).get(dir);

function procStatusMb(pid) {
  if (!pid) return {rssMb: 0, hwmMb: 0};
  try {
    const text = readFileSync('/proc/' + pid + '/status', 'utf8');
    const rss = +text.match(/^VmRSS:\s+(\d+)\s+kB/m)?.[1] || 0, hwm = +text.match(/^VmHWM:\s+(\d+)\s+kB/m)?.[1] || 0;
    return {rssMb: Math.round(rss / 102.4) / 10, hwmMb: Math.round(hwm / 102.4) / 10};
  } catch { return {rssMb: 0, hwmMb: 0}; }
}

class Pool {
  constructor(pkg, size, env, {retireAlways = false} = {}) {
    this.pkg = pkg; this.env = env; this.size = size; this.retireAlways = retireAlways;
    this.idle = []; this.waiting = []; this.n = 0; this.counter = 0; this.rssByPid = new Map();
  }
  idleMb() { return this.idle.reduce((sum, child) => sum + (this.rssByPid.get(child.pid) ?? 96), 0); }
  spawn() {
    const child = fork(WORKER, [], {env: {...process.env, CHECK_PACKAGE: this.pkg, ...this.env}, serialization: 'advanced', execArgv: [`--max-old-space-size=${WORKER_HEAP_MB}`]});
    return new Promise((ok, no) => { child.once('message', m => m.ready ? ok(child) : no(new Error('worker did not start'))); child.once('exit', code => no(new Error('worker exited ' + code))); });
  }
  async take() { if (this.idle.length) return this.idle.pop(); if (this.n < this.size) { this.n++; try { return await this.spawn(); } catch (e) { this.n--; throw e; } } return new Promise(ok => this.waiting.push(ok)); }
  give(child) { if (this.waiting.length) this.waiting.shift()(child); else this.idle.push(child); }
  async call(message, timeoutMs) {
    const child = await this.take(), id = ++this.counter, started = Date.now(), before = procStatusMb(child.pid);
    return await new Promise(done => {
      let finished = false;
      const finish = (reply, dead) => {
        if (finished) return; finished = true; clearTimeout(timer); child.off('message', onMessage); child.off('exit', onExit);
        if (dead) { this.n--; this.rssByPid.delete(child.pid); try { child.kill('SIGKILL'); } catch {} if (this.waiting.length && this.n < this.size) { this.n++; const next = this.waiting.shift(); this.spawn().then(next, () => { this.n--; }); } } else this.give(child);
        done(reply);
      };
      const onMessage = reply => {
        if (reply.id !== id) return;
        const after = procStatusMb(child.pid);
        this.rssByPid.set(child.pid, after.rssMb);
        reply.workerRssMb = after.rssMb;
        reply.workerMb = this.retireAlways || after.hwmMb > before.hwmMb ? after.hwmMb : Math.max(after.rssMb, reply.rssMb ?? 0);
        finish(reply, this.retireAlways || after.rssMb > WORKER_RETIRE_MB);
      };
      const onExit = code => finish({status: 'error', code: null, message: 'worker exited with ' + code, ms: Date.now() - started}, true);
      const timer = setTimeout(() => finish({status: 'hang', ms: Date.now() - started}, true), timeoutMs);
      child.on('message', onMessage); child.once('exit', onExit); child.send({...message, id});
    });
  }
  close() { for (const child of this.idle) { this.rssByPid.delete(child.pid); child.kill('SIGKILL'); } this.idle = []; }
}

function makeDjxlProfiler(djxlBinary, scratch) {
  const execDir = mkdtempSync(join(HERE, '.djxl-prof-')), logFile = join(scratch, 'djxl-rss.log'), shim = join(execDir, 'djxl');
  writeFileSync(shim, `#!/usr/bin/env python3\nimport resource, subprocess, sys, time\nt0 = time.monotonic()\np = subprocess.run([${JSON.stringify(djxlBinary)}, *sys.argv[1:]])\nms = round((time.monotonic() - t0) * 1000, 1)\nrss = round(resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss / 1024, 1)\nwith open(${JSON.stringify(logFile)}, 'a') as f:\n    f.write(f'{rss}\\t{ms}\\n')\nsys.exit(p.returncode)\n`);
  chmodSync(shim, 0o755);
  let cursor = 0;
  return {
    path: shim,
    close() { rmSync(execDir, {recursive: true, force: true}); },
    drain() {
      if (!existsSync(logFile)) return {djxlMb: 0, djxlMs: 0};
      const lines = readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean), slice = lines.slice(cursor);
      cursor = lines.length;
      let djxlMb = 0, djxlMs = 0;
      for (const line of slice) { const [mb, ms] = line.split('\t').map(Number); if (mb > djxlMb) djxlMb = mb; djxlMs += ms || 0; }
      return {djxlMb, djxlMs: Math.round(djxlMs)};
    }
  };
}

export function resolvePackage(f, scratch) {
  if (f.tarball) {
    const target = join(scratch, 'tarball'); mkdirSync(target, {recursive: true});
    execFileSync('tar', ['xzf', resolve(f.tarball), '-C', target]);
    return {dir: join(target, 'package'), distributionSha256: sha256(readFileSync(f.tarball)), built: false};
  }
  let dir = f.package ? resolve(f.package) : null;
  if (!dir) {
    dir = join(scratch, 'build');
    const env = {...process.env, JXL7_OUT: dir}; delete env.JXL_TEACH;
    execFileSync(process.execPath, [join(HERE, 'jxl7-build.mjs')], {env, stdio: ['ignore', 'ignore', 'inherit'], maxBuffer: 1 << 28});
  }
  const out = join(scratch, 'pack'); mkdirSync(out, {recursive: true});
  execFileSync('npm', ['pack', '--silent', '--pack-destination', out], {cwd: dir, stdio: ['ignore', 'ignore', 'inherit']});
  const [file] = readdirSync(out).filter(name => name.endsWith('.tgz'));
  return {dir, distributionSha256: sha256(readFileSync(join(out, file))), built: !f.package};
}

export async function checkLaws(pkgDir, scratch) {
  const out = join(scratch, 'laws');
  let manifest;
  try { manifest = writeLawsManifest({out: scratch}); } catch (error) { return {exitCode: 2, reason: error.message}; }
  const inputs = manifest.inputs; manifest = manifest.path;
  const run = spawnSync(process.execPath, [join(HERE, 'jxl-laws.mjs'), '--package', pkgDir, '--tier', 'quick', '--manifest', manifest,
    '--seconds', '600', '--out', out], {env: process.env, encoding: 'utf8', timeout: 630000, maxBuffer: 4 * 1024 * 1024});
  if (run.stdout) process.stdout.write(run.stdout);
  if (run.stderr) process.stderr.write(run.stderr);
  let summary;
  try { summary = JSON.parse(readFileSync(join(out, 'summary.json'), 'utf8')); }
  catch { return {exitCode: 2, reason: run.error?.message ?? 'The laws did not finish with a readable result', processStatus: run.status}; }
  if(summary.candidate?.kind!=='package')return {exitCode:2,reason:'Release laws require a built-package result; source diagnostics cannot qualify a release.'};
  const notRun = summary.knownRed?.notRun ?? KNOWN_RED.filter(e => e.check === 'laws');
  if (notRun.length) return {exitCode: 1, reason: 'Known-red rows not run (ruling 295): ' + notRun.map(e => e.row).join(', ')};
  const {failures, listed} = await settleLaws({failures: summary.failures.filter(f => f.package !== 'published'), candidateDir: pkgDir,
    baselineDir: resolve(process.env.JXL_BASELINE), manifest, out: scratch});
  for (const f of listed) console.log('LAWS LISTED:', f.row, '-', f.law + ':', f.why);
  for (const failure of failures.slice(0, 5)) console.log('LAWS REPRO:', failure.repro, ...(failure.why ? ['#', failure.why] : []));
  const exitCode = run.status !== 0 && run.status !== 1 ? run.status || 2 : failures.length ? 1 : summary.incomplete.length || summary.unrun ? 2 : 0;
  return {exitCode, inputs, settled: listed.map(f => ({row: f.row, law: f.law, why: f.why})),
    candidateSha256: summary.candidate.sha256, publishedSha256: summary.published?.sha256 ?? null,
    completed: summary.completed, planned: summary.planned, candidateFailures: failures.length,
    publishedFailures: summary.failures.filter(f => f.package === 'published').length, incomplete: summary.incomplete.length, unrun: summary.unrun};
}

export function checkVite(pkgDir) {
  const run = spawnSync(process.execPath, [join(HERE, '../../handover/tools/checks/jpegxl/vite7.mjs'), pkgDir],
    {env: process.env, encoding: 'utf8', timeout: 600000, maxBuffer: 4 * 1024 * 1024});
  if (run.stdout) process.stdout.write(run.stdout);
  const failures = (run.stdout ?? '').split('\n').filter(line => line.startsWith('FAIL'));
  return {exitCode: run.status === 0 ? 0 : run.status || 2, reason: failures[0] ?? (run.status === 0 ? null : (run.error?.message ?? String(run.stderr).match(/\[vite[^\]]*\][^\n']*/)?.[0].slice(0, 300) ?? 'vite7.mjs exited ' + run.status))};
}

export function checkAndroidExample(pkgDir, scratch) {
  const reportPath = join(scratch, 'android-example.json');
  const run = spawnSync(process.execPath, [join(HERE, 'jxl-android-example.mjs')], {
    env: {...process.env, JXL_PACKAGE: pkgDir, JXL_ANDROID_REPORT: reportPath}, encoding: 'utf8',
    timeout: 300000, maxBuffer: 4 * 1024 * 1024
  });
  let report;
  try { report = JSON.parse(readFileSync(reportPath, 'utf8')); } catch {}
  const pass = run.status === 0 && report?.status === 'PASS' && report.example === 'built package';
  console.log((pass ? 'OK   ' : 'FAIL ') + 'android/worker-port: ' + (pass ? report.cases.length + ' byte and refusal checks' : report?.error?.message || run.error?.message || run.stderr || 'No passing built-package report'));
  return {exitCode: pass ? 0 : 1, status: report?.status || 'NOT PROVEN', browser: report?.browser,
    assets: report?.assets, cases: report?.cases, reason: pass ? null : report?.error?.message || 'Android example check did not pass'};
}

const READER_MARKS = ['The JPEG header is not within its first 64 KiB.', 'The PNG header is not within its first 64 KiB.',
  'PNG cICP needs supported RGB primaries'];
export async function checkHeaderOnly(pkgDir) {
  const dir = mkdtempSync(join(checkTmp(), 'jxl-header-only-'));
  try {
    mkdirSync(join(dir, 'node_modules'));
    symlinkSync(resolve(pkgDir), join(dir, 'node_modules', 'jpegxl'), 'dir');
    writeFileSync(join(dir, 'entry.mjs'), "import {header} from 'jpegxl/metadata';\nconst size = file => header(file);\nexport {size};\n");
    const esbuild = await import(process.env.ESBUILD ? pathToFileURL(join(process.env.ESBUILD, 'lib/main.js')).href : 'esbuild');
    const built = await esbuild.build({entryPoints: [join(dir, 'entry.mjs')], bundle: true, format: 'esm', platform: 'browser',
      minify: true, write: false, metafile: true, absWorkingDir: dir, logLevel: 'silent'});
    const text = built.outputFiles[0].text, found = READER_MARKS.filter(mark => text.includes(mark));
    console.log((found.length ? 'FAIL ' : 'OK   ') + `header-only bundle: ${text.length} B` + (found.length ? `, carries ${found.join('; ')}` : ''));
    return {exitCode: found.length ? 1 : 0, bytes: text.length, reason: found.length ? 'a header-only bundle carries the JPEG or PNG reader' : null};
  } catch (error) {
    return {exitCode: 2, reason: 'header-only bundle: ' + (error?.message ?? error)};
  } finally { rmSync(dir, {recursive: true, force: true}); }
}

const baselineRowKey = row => sha256(JSON.stringify(row));

export async function main(argv) {
  const f = parse(argv), all = buildRows(), started = Date.now();
  const re = f.only ? new RegExp(f.only) : null, rows = re ? all.filter(r => re.test(r.id)) : all;
  if (f.list) {
    for (const r of rows) {
      if (f.estimates) { const c = estimateRowCost(r); console.log(`${r.id}\t${c.estMs}ms\tworker=${c.workerMb}MB\tdjxl=${c.verifyMb}MB\tpeak=${c.peakMb}MB`); }
      else console.log(r.id);
    }
    console.log(rows.length + ' rows');
    return 0;
  }
  const needs = ['JXL_DJXL', 'JXL_SSIMULACRA2', 'JXL_BASELINE', 'JXL_BASELINE_TARBALL', ...(re ? [] : ['JXL_OPEN_CORPUS', 'JXL_CJXL'])].filter(name => !process.env[name]);
  if (needs.length) throw new Error('not set: ' + needs.join(', ') + ' (docs/testing.md, "JPEG XL release check")');
  const tools = {djxl: process.env.JXL_DJXL, cjxl: process.env.JXL_CJXL};
  if (!tools.djxl) throw new Error('JXL_DJXL is not set: the pinned djxl opens the files (docs/testing.md, "The libjxl pin")');
  if (!tools.cjxl && rows.some(r => /^(phone|page$)/.test(r.picture ?? '') || r.mode === 'meter' || r.meter)) throw new Error('JXL_CJXL is not set: the pinned cjxl reads the camera original and the meter rows\' matched file (beside djxl)');
  checkTool('djxl', tools.djxl); if (tools.cjxl) checkTool('cjxl', tools.cjxl);
  const rawDjxl = djxlDecoder(tools.djxl), version = await rawDjxl.version();
  if (!versionPattern().test(version)) throw new Error('djxl is ' + JSON.stringify(version) + ', not the pinned libjxl');
  const scratch = mkdtempSync(join(checkTmp(), 'jxl-check-')), cache = join(scratch, 'pictures');
  ROW_CACHE.dir = cache; ROW_CACHE.tools = tools; ROW_PICTURES.clear(); ROW_PNGS.clear();
  const measureFile = f['measure-rows'] ? resolve(f['measure-rows']) : null;
  if (measureFile) writeFileSync(measureFile, '');
  const profiler = measureFile ? makeDjxlProfiler(tools.djxl, scratch) : null;
  const djxlPath = profiler ? profiler.path : tools.djxl, djxl = profiler ? djxlDecoder(djxlPath) : rawDjxl;
  const budgetMb = Math.max(2048, +(f['memory-mb'] ?? process.env.JXL_CHECK_MEMORY_MB ?? MEMORY_BUDGET_MB));
  const hostMb = () => Math.max(HOST_FLOOR_MB, Math.ceil(process.memoryUsage.rss() / 1048576));
  try {
    const pkg = resolvePackage(f, scratch), manifest = JSON.parse(readFileSync(join(pkg.dir, 'package.json'), 'utf8')), built = Date.now();
    console.error(`rapier-jxl ${manifest.version}: ${rows.length} rows${pkg.built ? ' (built in ' + Math.round((built - started) / 1000) + ' s)' : ''}`);
    for (const name of new Set(rows.map(r => r.picture).filter(n => n in SIZES && SIZES[n][0] * SIZES[n][1] <= WHOLE))) loadPicture(name, {tools, cache});
    const jobs = Math.max(1, +f.jobs || (measureFile ? 1 : Math.min(4, cpus().length)));
    const pool = new Pool(pkg.dir, jobs, {CHECK_CACHE: cache, CHECK_TOOLS: JSON.stringify(tools)}, {retireAlways: !!measureFile});
    const failed = [], out = join(scratch, 'files');
    mkdirSync(out); let done = 0, over = false; const results = [], published = new Map(), publishedFiles = new Map(), timed = [], ran = new Set();
    const boundMs = BOUND_MINUTES * 60000 * Math.max(1, 4 / jobs), deadline = started + boundMs;
    const runRow = async (row, pool, cost = estimateRowCost(row), enterVerify = () => {}) => {
      if (Date.now() > deadline) { over = true; failed.push({id: row.id, cut: true, why: ['not run: the check is over its ' + BOUND_MINUTES + ' minutes']}); return; }
      const file = join(out, row.id.replace(/[^\w.-]+/g, '_') + '.bin'), rowStarted = Date.now();
      const reply = await pool.call({row, out: file}, row.boundMs ?? ROW_BOUND_MS), encodeDone = Date.now();
      enterVerify();
      let why; try { why = await failuresOf(row, reply, file, {djxl, djxlPath, pkgDir: pkg.dir}); } catch (e) { why = ['the check could not judge the file: ' + e.message]; }
      const totalMs = Date.now() - rowStarted, s = Math.round(totalMs / 100) / 10;
      timed.push({id: row.id, s});
      if (measureFile) {
        const {djxlMb, djxlMs} = profiler.drain(), workerMb = reply.workerMb ?? 0;
        appendFileSync(measureFile, JSON.stringify({id: row.id, call: row.call, picture: row.picture ?? null, fid: row.fid ?? null, effort: row.effort ?? null, mode: row.mode ?? null,
          s, encodeMs: encodeDone - rowStarted, judgeMs: totalMs - (encodeDone - rowStarted), djxlMs, workerMb, djxlMb, peakMb: Math.max(workerMb, djxlMb),
          estWorkerMb: cost.workerMb, estVerifyMb: cost.verifyMb, bytes: reply.length ?? null, status: reply.status}) + '\n');
      }
      if (why.length) failed.push({id: row.id, why, numbers: releaseNumbers(row.id, reply)});
      if (reply.status !== 'hang') ran.add(row.id);
      const keep = reply.status === 'file' && /^q\d+$/.test(row.fid ?? '');
      if (reply.status === 'file') results.push({row, bytes: reply.length, ...(keep && {file})});
      if (!keep) rmSync(file, {force: true}); for (let i = 0; i < (reply.present?.length ?? 0); i++) rmSync(file + '.' + i, {force: true});
      if (++done % 50 === 0) console.error(`  ${done}/${rows.length} rows, ${Math.round((Date.now() - started) / 1000)} s`);
    };
    await runScheduled(rows.filter(r => !r.alone), {
      jobs, budgetMb, hostMb, poolIdleMb: () => pool.idleMb(),
      run: (row, cost, enterVerify) => runRow(row, pool, cost, enterVerify),
    });
    pool.close();
    for (const row of rows.filter(r => r.alone)) { const solo = new Pool(pkg.dir, 1, {CHECK_CACHE: cache, CHECK_TOOLS: JSON.stringify(tools)}, {retireAlways: true}); try { await runRow(row, solo); } finally { solo.close(); } }
    const again = failed.filter(f => !f.cut && rows.some(r => r.id === f.id)).map(f => f.id), retried = [];
    for (const id of again) {
      const at = failed.findIndex(f => f.id === id), first = failed.splice(at, 1)[0], row = rows.find(r => r.id === id);
      const solo = new Pool(pkg.dir, 1, {CHECK_CACHE: cache, CHECK_TOOLS: JSON.stringify(tools)}, {retireAlways: true});
      try { await runRow(row, solo); } finally { solo.close(); }
      if (!failed.some(f => f.id === id)) retried.push({id, first: first.why}); else console.error('  ' + id + ' fails again alone');
    }
    if (retried.length) console.error('  passed alone after failing beside other rows: ' + retried.map(r => r.id).join(', '));
    const against = rows.filter(r => r.against);
    if (against.length) {
      const base = process.env.JXL_BASELINE; if (!base) throw new Error('JXL_BASELINE is not set: rows ' + against[0].id + ' and others are held against npm 8.3.5');
      const identity = verifyPublished(base); if (!identity.verified) throw new Error('JXL_BASELINE is not the registry\'s npm 8.3.5 (ruling 213): ' + identity.problems.map(p => p.message ?? p.code).join('; '));
      const cachePath = join(process.env.JXL_BASELINE_CACHE || checkTmp(), `rapier-jxl-8.3.5-sizes-${(identity.sha256 ?? 'verified').slice(0, 16)}.json`);
      let cachedSizes = {};
      try { cachedSizes = JSON.parse(readFileSync(cachePath, 'utf8')); } catch {}
      const uncached = [];
      for (const row of against) {
        const hit = cachedSizes[baselineRowKey(row)];
        if (Number.isSafeInteger(hit) && hit > 0 && !/^q\d+$/.test(row.fid ?? '')) published.set(row.id, hit);
        else uncached.push(row);
      }
      if (uncached.length) {
        const basePool = new Pool(resolve(base), jobs, {CHECK_CACHE: cache, CHECK_TOOLS: JSON.stringify(tools)});
        try {
          await runScheduled(uncached, {
            jobs, budgetMb, hostMb, poolIdleMb: () => basePool.idleMb(),
            costOf: row => { const c = estimateRowCost(row); return {...c, verifyMb: 0, peakMb: c.workerMb}; },
            run: async row => {
              const file = join(out, 'published-' + row.id.replace(/[^\w.-]+/g, '_') + '.bin'), reply = await basePool.call({row, out: file}, row.boundMs ?? ROW_BOUND_MS);
              if (reply.status === 'file') { published.set(row.id, reply.length); cachedSizes[baselineRowKey(row)] = reply.length; }
              if (reply.status === 'file' && /^q\d+$/.test(row.fid ?? '')) publishedFiles.set(row.id, file); else rmSync(file, {force: true});
            },
          });
        } finally { basePool.close(); }
        try { writeFileSync(cachePath, JSON.stringify(cachedSizes)); } catch {}
      }
    }
    const reader = await createLookReader({djxl: djxlPath, out});
    const lookRead = (file, picture) => picture ? reader(file, picture, () => readRowPicture(picture)) : null;
    const relations = relationFindings(results, published, {lookOf: r => lookRead(r.file, r.row.picture),
      lookOfPublished: id => lookRead(publishedFiles.get(id), rows.find(r => r.id === id)?.picture)});
    for (const item of relations.failed.filter(f => f.match)) {
      const m = item.match; delete item.match;
      const stepPool = new Pool(m.published ? resolve(process.env.JXL_BASELINE) : pkg.dir, 1, {CHECK_CACHE: cache, CHECK_TOOLS: JSON.stringify(tools)}, {retireAlways: true});
      try {
        const verdict = await settleMatched({ours: {bytes: m.bytes, look: m.look}, theirs: {bytes: m.theirBytes, look: m.theirLook}, q0: +m.theirs.fid.slice(1),
          writeAt: async q => {
            const row = {...m.theirs, id: m.theirs.id + '|match-q' + q, fid: 'q' + q, against: false}, file = join(out, 'match-' + row.id.replace(/[^\w.-]+/g, '_') + '.bin');
            const reply = await stepPool.call({row, out: file}, row.boundMs ?? ROW_BOUND_MS);
            if (reply.status !== 'file') return null;
            const point = {bytes: reply.length, look: lookRead(file, row.picture)}; rmSync(file, {force: true}); return point;
          }});
        item.why[0] += verdict.text;
        if (verdict.cleared) { item.cleared = true; relations.listed.push(item); }
      } finally { stepPool.close(); }
    }
    failed.push(...relations.failed.filter(f => !f.cleared));
    const rowIds = new Set(rows.map(r => r.id)), knownRed = settle({check: 'release', ran: re ? new Set([...ran].filter(id => re.test(id))) : ran,
      red: failed.filter(f => rowIds.has(f.id) && !f.cut).map(f => ({row: f.id, why: f.why, law: f.law, numbers: f.numbers})), list: KNOWN_RED.filter(e => !re || re.test(e.row))});
    failed.splice(0, failed.length, ...failed.filter(f => !rowIds.has(f.id) || f.cut), ...knownRed.failures.map(f => ({id: f.row, why: f.law !== 'known-red' ? f.why : f.why?.length ? [f.why[0], f.reason, ...f.why.slice(1)] : [f.reason]})));
    console.log(knownRedText(knownRed));
    for (const r of relations.listed) console.log('LISTED:', r.id, '-', r.why.join('; '));
    const laws = re ? {status: 'not-run', reason: 'Filtered diagnostic'} : await checkLaws(pkg.dir, scratch);
    if (!re && laws.exitCode !== 0) failed.push({id: 'encoder-laws/quick', why: [laws.reason ??
      `${laws.candidateFailures} candidate law failures, ${laws.incomplete} incomplete checks, ${laws.unrun} calls unrun`]});
    const vite = re ? {status: 'not-run', reason: 'Filtered diagnostic'} : checkVite(pkg.dir);
    if (!re && vite.exitCode !== 0) failed.push({id: 'vite7/no-config', why: [vite.reason ?? 'vite7.mjs failed']});
    const androidExample = re ? {status: 'not-run', reason: 'Filtered diagnostic'} : checkAndroidExample(pkg.dir, scratch);
    if (!re && androidExample.exitCode !== 0) failed.push({id: 'android/worker-port', why: [androidExample.reason]});
    const headerOnly = re ? {status: 'not-run', reason: 'Filtered diagnostic'} : await checkHeaderOnly(pkg.dir);
    if (!re && headerOnly.exitCode !== 0) failed.push({id: 'metadata/header-only', why: [headerOnly.reason]});
    const seconds = Math.round((Date.now() - started) / 1000), tooLong = seconds > boundMs / 1000;
    const receipt = {tool: 'jxl-release-check', encoder: manifest.version, distributionSha256: pkg.distributionSha256, tarballSha256: f.tarball ? pkg.distributionSha256 : null, built: pkg.built, djxl: version,
      rows: rows.length, complete: !re, laws, vite, androidExample, headerOnly, knownRed: knownRed.listed.map(({entry, numbers}) => ({row: entry.row, ruling: entry.ruling, owner: entry.owner, numbers})), listed: relations.listed.length, failures: failed.length + (tooLong && !over ? 1 : 0), seconds,
      slowest: timed.sort((a, b) => b.s - a.s).slice(0, 10), machine: hostname(), node: process.version, at: new Date().toISOString()};
    if (f.receipt) writeFileSync(resolve(f.receipt), JSON.stringify(receipt, null, 1) + '\n');
    else console.error('no --receipt: nothing written (a release run names handover/releases/jxl/<version>-release-check.json)');
    for (const r of receipt.slowest) console.error(`  slow: ${r.id} ${r.s} s`);
    for (const r of failed) console.log('FAILED:', r.id, '-', r.why.slice(0, 2).join('; '));
    if (tooLong) console.log(`FAILED: the check took ${seconds} s, over its ${BOUND_MINUTES} minutes on 4 cores (ruling 306): make the slowest rows faster; none leaves for the clock`);
    console.log(`${rows.length} rows in ${seconds} s (bound ${BOUND_MINUTES} min): ${failed.length} failed${re ? ' (a filtered run is a diagnostic; its receipt never publishes)' : ''}`);
    return receipt.failures ? 1 : 0;
  } finally {
    profiler?.close();
    rmSync(scratch, {recursive: true, force: true});
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv.slice(2)).then(code => process.exit(code), error => { console.error(error.message); process.exit(2); });
export {GATE_JPEGS};


#!/usr/bin/env node
// SPDX-License-Identifier: MIT
globalThis.__RAPIER_JXL_STAGES__ = true;

import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename, join, resolve} from 'node:path';
import {readPng, writePng} from '../../public/bench/image-io.mjs';
import {complete} from '../../bits.mjs';
import {prepareV6} from '../../photo-v6-planes.mjs';
import {stillPhotoProvider} from '../../photo-v6-provider.mjs';
import {perceptualMaskField} from '../../photo-mask.mjs';
import {planeSearchSteps, planeSearchLayoutSteps} from '../../photo-plane-search.mjs';
import {fixedStrategyImage} from '../../varblock-core.mjs';
import {scoreBandPicture} from '../../photo-layout-picture.mjs';
import {bandedRGBA} from '../../photo-reconstruct-bands.mjs';
import {s2Stream} from '../../photo-s2-stream.mjs';
import {s2CellSums, s2CellMap, dropS2CellRef} from '../../s2-cells.mjs';
import {writeImageSteps} from '../../photo-image-write.mjs';
import {dropTransientPools} from '../../call-scope.mjs';
import {BAND_PIXELS} from '../../memory-device.mjs';
import {encode} from '../../v7/rapier.mjs';
import {decode} from '../../v7/decode.mjs';
import {measuredLook} from '../../photo-quality-table.mjs';

function cpuMsSince(c0) {
  const dc = process.cpuUsage(c0);
  return (dc.user + dc.system) / 1000;
}

function measureSync(fn) {
  const c0 = process.cpuUsage(), t0 = performance.now();
  const out = fn();
  return {out, cpuMs: cpuMsSince(c0), wallMs: performance.now() - t0};
}

function parseArgs(argv) {
  const opts = {mode: 'stage-profile', qualities: [90, 94, 98], photos: [], out: null, jsonl: null, crop: 0, efforts: [8, 9], skipWrite: false, writeE9: false};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--mode') opts.mode = argv[++i];
    else if (a === '--qualities') opts.qualities = argv[++i].split(',').map(Number);
    else if (a === '--efforts') opts.efforts = argv[++i].split(',').map(Number);
    else if (a === '--photo') opts.photos.push(resolve(argv[++i]));
    else if (a === '--out') opts.out = resolve(argv[++i]);
    else if (a === '--jsonl') opts.jsonl = resolve(argv[++i]);
    else if (a === '--crop') opts.crop = Number(argv[++i]);
    else if (a === '--skip-write') opts.skipWrite = true;
    else if (a === '--write-e9') opts.writeE9 = true;
  }
  return opts;
}

function centerCrop(rgba, width, height, side) {
  if (!side || (width <= side && height <= side)) return {rgba, width, height, x0: 0, y0: 0};
  const cw = Math.min(width, side), ch = Math.min(height, side);
  const x0 = Math.floor((width - cw) / 2 / 8) * 8, y0 = Math.floor((height - ch) / 2 / 8) * 8;
  const out = new Uint8Array(cw * ch * 4);
  for (let y = 0; y < ch; y++) {
    const src = ((y0 + y) * width + x0) * 4;
    out.set(rgba.subarray(src, src + cw * 4), y * cw * 4);
  }
  return {rgba: out, width: cw, height: ch, x0: y0};
}

function scoreWithLibjxl(toolsDir, refPngPath, jxlBytes, workDir) {
  const jxlPath = join(workDir, 'cand.jxl');
  const decPng = join(workDir, 'djxl.png');
  writeFileSync(jxlPath, jxlBytes);
  execFileSync(join(toolsDir, 'djxl'), [jxlPath, decPng], {stdio: 'ignore'});
  const s2Raw = execFileSync(join(toolsDir, 'ssimulacra2'), [refPngPath, decPng], {encoding: 'utf8'}).trim();
  const baRaw = execFileSync(join(toolsDir, 'butteraugli_main'), [refPngPath, decPng, '--pnorm', '3'], {encoding: 'utf8'});
  const lines = baRaw.trim().split(/\r?\n/);
  const baMax = Number(lines[0].trim());
  const m3 = /3-norm:\s*([\d.]+)/i.exec(baRaw);
  return {
    djxlSsimulacra2: Number(s2Raw),
    butteraugliMax: baMax,
    butteraugli3Norm: m3 ? Number(m3[1]) : null,
    djxlPngPath: decPng,
  };
}

function worstTileS2(refRgba, candRgba, width, height, tile = 1024) {
  const xs = width <= tile ? [0] : [0, Math.floor((width - tile) / 2), width - tile];
  const ys = height <= tile ? [0] : [0, Math.floor((height - tile) / 2), height - tile];
  const uniq = arr => [...new Set(arr)];
  let worst = Infinity;
  for (const y0 of uniq(ys)) for (const x0 of uniq(xs)) {
    const tw = Math.min(tile, width - x0), th = Math.min(tile, height - y0);
    const rTile = new Uint8Array(tw * th * 4), cTile = new Uint8Array(tw * th * 4);
    for (let y = 0; y < th; y++) {
      const off = ((y0 + y) * width + x0) * 4;
      rTile.set(refRgba.subarray(off, off + tw * 4), y * tw * 4);
      cTile.set(candRgba.subarray(off, off + tw * 4), y * tw * 4);
    }
    const st = s2Stream({rgba: rTile}, tw, th, 1, false, false);
    st.push(0, th, [{rgba: cTile}]);
    const [sc] = st.finish();
    if (sc < worst) worst = sc;
  }
  return worst;
}

const opts = parseArgs(process.argv.slice(2));
const toolsDir = resolve(process.env.JXL_TOOLS || 'libjxl-0.13.0/tools');

if (opts.mode === 'stage-profile') {
  const tiny = new Uint8Array(64 * 64 * 4).fill(128);
  const p0 = prepareV6(tiny, 64, 64, {space: 'srgb'}, {}, {banded: false, upload: true, smallest: true});
  const prov0 = stillPhotoProvider(p0);
  const b0 = prov0.base(90, {keepPlanes: true});
  const pic0 = fixedStrategyImage(b0, 64, 64, {...prov0.blockOptions(b0), layout: [{id: 0, bx: 0, by: 0}], rated: true}).image;
  s2CellSums({rgba: tiny}, {rgba: bandedRGBA(pic0)}, 64, 64, false);
  dropS2CellRef();

  const rows = [];
  for (const photoPath of opts.photos) {
    const id = basename(photoPath, '.png');
    const {width, height, rgba} = readPng(readFileSync(photoPath));
    const mp = Number((width * height / 1e6).toFixed(3));
    const stride = Math.ceil(width / 8), bh = Math.ceil(height / 8);
    const useBanded = width * height > BAND_PIXELS;

    for (const q of opts.qualities) {
      const mForward = measureSync(() => {
        const prep = prepareV6(rgba, width, height, {space: 'srgb'}, {}, {banded: useBanded, upload: true, smallest: true});
        const prov = stillPhotoProvider(prep);
        const base = prov.base(q, {keepPlanes: true, noLevels: true});
        return {prov, base};
      });
      const {prov, base} = mForward.out;
      const mMask = measureSync(() => perceptualMaskField(
        base.planes, stride, bh,
        base.planeRows ? by => base.planeRows(by * 8, by * 8 + 8) : undefined
      ));
      const blockOpts = {...prov.blockOptions(base), ids: [5, 10, 11, 4, 6, 7], perceptual: true, maskWeight: mMask.out.weight, model: 'simple'};
      const mOpenShapes = measureSync(() => useBanded
        ? complete(planeSearchLayoutSteps(base, width, height, blockOpts))
        : complete(planeSearchSteps(base, width, height, blockOpts, null, false)).layout
      );
      const layout = mOpenShapes.out;
      const dzMap = new Float64Array(stride * bh).fill(1.0);
      let strategyPic, layoutLevelsMs = 0, rebuildMs = 0, rebuiltRgba;
      if (useBanded) {
        const mLaz = measureSync(() => {
          const pic = scoreBandPicture(base, width, height, layout, {...prov.blockOptions(base), deadzoneMap: dzMap, rated: true});
          for (let by = 0; by < bh; by += 32) pic.lazyStrategy.rows(by, Math.min(bh, by + 32), true);
          return pic;
        });
        layoutLevelsMs = mLaz.cpuMs;
        const picForRebuild = scoreBandPicture(base, width, height, layout, {...prov.blockOptions(base), deadzoneMap: dzMap, rated: true});
        const mBoth = measureSync(() => bandedRGBA(picForRebuild));
        rebuildMs = Math.max(50, mBoth.cpuMs - layoutLevelsMs);
        rebuiltRgba = mBoth.out;
        strategyPic = picForRebuild;
      } else {
        const mLev = measureSync(() => fixedStrategyImage(base, width, height, {...prov.blockOptions(base), layout, deadzoneMap: dzMap, rated: true}).image);
        layoutLevelsMs = mLev.cpuMs;
        strategyPic = mLev.out;
        const mReb = measureSync(() => bandedRGBA(strategyPic));
        rebuildMs = mReb.cpuMs;
        rebuiltRgba = mReb.out;
      }

      const mS2Stream = measureSync(() => {
        const st = s2Stream({rgba}, width, height, 1, false, false);
        for (let y = 0; y < height; y += 256) {
          const r = Math.min(256, height - y);
          st.push(y, r, [{rgba: rebuiltRgba.subarray(y * width * 4, (y + r) * width * 4)}]);
        }
        return st.finish()[0];
      });
      dropS2CellRef();
      const mS2CellsRef = measureSync(() => {
        const sums = s2CellSums({rgba}, {rgba: rebuiltRgba}, width, height, false);
        return s2CellMap(sums, width, height);
      });
      const mS2CellsCached = measureSync(() => {
        const sums = s2CellSums({rgba}, {rgba: rebuiltRgba}, width, height, false);
        return s2CellMap(sums, width, height, {norms: mS2CellsRef.out.norms});
      });
      dropS2CellRef();
      rebuiltRgba = null;

      const mWriteE8 = opts.skipWrite ? null : measureSync(() => complete(writeImageSteps(strategyPic, 8)));
      const e8Bytes = mWriteE8 ? mWriteE8.out.length : null;
      const mWriteE9 = (!opts.skipWrite && opts.writeE9) ? measureSync(() => complete(writeImageSteps(
        useBanded ? scoreBandPicture(base, width, height, layout, {...prov.blockOptions(base), deadzoneMap: dzMap, rated: true}) : strategyPic,
        9
      ))) : null;
      strategyPic = null;
      dropTransientPools();

      const rec = {
        id, width, height, megapixels: mp, banded: useBanded, quality: q,
        blocksChosen: layout.length,
        s2ProbeScore: Number(mS2Stream.out.toFixed(4)),
        e8CandidateBytes: e8Bytes,
        stagesCpuMs: {
          forwardXybGaborish: Number(mForward.cpuMs.toFixed(2)),
          perceptualMask: Number(mMask.cpuMs.toFixed(2)),
          openLoopShapes7: Number(mOpenShapes.cpuMs.toFixed(2)),
          layoutLevelsQuant: Number(layoutLevelsMs.toFixed(2)),
          vardctRebuild: Number(rebuildMs.toFixed(2)),
          s2StreamScore: Number(mS2Stream.cpuMs.toFixed(2)),
          s2CellsFirstWithRef: Number(mS2CellsRef.cpuMs.toFixed(2)),
          s2CellsSubsequent: Number(mS2CellsCached.cpuMs.toFixed(2)),
          ...(mWriteE8 && {entropyAnsWriteE8: Number(mWriteE8.cpuMs.toFixed(2))}),
          ...(mWriteE9 && {entropyAnsWriteE9: Number(mWriteE9.cpuMs.toFixed(2))}),
        },
      };
      rows.push(rec);
      if (opts.jsonl) appendFileSync(opts.jsonl, JSON.stringify(rec) + '\n');
    }
  }
  if (opts.out) writeFileSync(opts.out, JSON.stringify(rows, null, 2));
} else if (opts.mode === 'e2e-audit') {
  const workDir = mkdtempSync(join(tmpdir(), 'e89-audit-'));
  const rows = [];
  try {
    for (const photoPath of opts.photos) {
      const id = basename(photoPath, '.png');
      const full = readPng(readFileSync(photoPath));
      const {rgba, width, height, x0, y0} = centerCrop(full.rgba, full.width, full.height, opts.crop);
      const refPngPath = opts.crop ? join(workDir, `${id}_crop.png`) : photoPath;
      if (opts.crop) writeFileSync(refPngPath, writePng(width, height, rgba));

      for (const q of opts.qualities) {
        const targetFallback = measuredLook(q / 100);
        for (const effort of opts.efforts) {
          globalThis.__RAPIER_JXL_STAGES = {};
          const c0 = process.cpuUsage(), t0 = performance.now();
          const res = await encode({data: rgba.slice(), width, height}, {effort, fidelity: {quality: q}, webgpu: false});
          const cpuMs = cpuMsSince(c0), wallMs = performance.now() - t0;
          const sha256 = createHash('sha256').update(res.bytes).digest('hex');
          const target = res.measurements?.[0]?.floor ?? targetFallback;

          const ownDec = await decode(res.bytes);
          const ownSt = s2Stream({rgba}, width, height, 1, false, false);
          ownSt.push(0, height, [{rgba: ownDec.data}]);
          const ownS2 = ownSt.finish()[0];
          const ownWorstTile = worstTileS2(rgba, ownDec.data, width, height);

          const libAudit = scoreWithLibjxl(toolsDir, refPngPath, res.bytes, workDir);
          const djxlRgba = readPng(readFileSync(libAudit.djxlPngPath)).rgba;
          const djxlWorstTile = worstTileS2(rgba, djxlRgba, width, height);

          let loQ = 40, hiQ = 99.5, bestMatchBytes = null, bestMatchQ = null;
          for (let it = 0; it < 4; it++) {
            const mid = Number(((loQ + hiQ) / 2).toFixed(2));
            const mp = join(workDir, 'cjxl_m.jxl');
            execFileSync(join(toolsDir, 'cjxl'), [refPngPath, mp, '-q', String(mid), '-e', String(effort), '--num_threads=1'], {stdio: 'ignore'});
            const mb = readFileSync(mp);
            if (mb.length <= res.bytes.length) { bestMatchBytes = mb; bestMatchQ = mid; loQ = mid; }
            else hiQ = mid;
          }
          const matchAudit = bestMatchBytes ? scoreWithLibjxl(toolsDir, refPngPath, bestMatchBytes, workDir) : null;

          const rec = {
            id, width, height, cropOrigin: [x0, y0], quality: q, effort,
            rapierBytes: res.bytes.length, rapierSha256: sha256,
            rapierCpuMs: Number(cpuMs.toFixed(1)), rapierWallMs: Number(wallMs.toFixed(1)),
            targetFloorT: Number(target.toFixed(4)),
            ownMeterS2: Number(ownS2.toFixed(4)),
            djxlSsimulacra2: Number(libAudit.djxlSsimulacra2.toFixed(4)),
            butteraugli3Norm: libAudit.butteraugli3Norm,
            butteraugliMax: libAudit.butteraugliMax,
            worstTileOwnS2: Number(ownWorstTile.toFixed(4)),
            worstTileDjxlS2: Number(djxlWorstTile.toFixed(4)),
            meetsTarget: ownS2 >= target,
            cjxlIsoBytesQ: bestMatchQ,
            cjxlIsoBytes: bestMatchBytes ? bestMatchBytes.length : null,
            cjxlIsoDjxlS2: matchAudit ? Number(matchAudit.djxlSsimulacra2.toFixed(4)) : null,
            stageTrace: globalThis.__RAPIER_JXL_STAGES,
          };
          rows.push(rec);
          if (opts.jsonl) appendFileSync(opts.jsonl, JSON.stringify(rec) + '\n');
        }
      }
    }
  } finally {
    rmSync(workDir, {recursive: true, force: true});
  }
  if (opts.out) writeFileSync(opts.out, JSON.stringify(rows, null, 2));
}

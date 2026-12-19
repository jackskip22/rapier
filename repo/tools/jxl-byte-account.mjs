// SPDX-License-Identifier: MIT

import fs from 'node:fs';
import '../images/jxl/v7/engines.mjs';
import {JxlBits, requireDecode, unpackSigned} from '../images/jxl/decode-bits.mjs';
import {readDecodeImageHeader, readDecodeFrameHeader, readDecodeTOC, power2} from '../images/jxl/decode-header.mjs';
import {readContainer} from '../images/jxl/container-advanced.mjs';
import {frameFeatures, part, addPart} from '../images/jxl/decode-parts.mjs';
import {readFeatures, applyPatches, applySplines, applyNoise} from '../images/jxl/decode-features.mjs';
import {readICC, readICCSteps} from '../images/jxl/decode-icc.mjs';
import {readICCColor} from '../images/jxl/decode-color-icc.mjs';
import {upsamplePlane} from '../images/jxl/decode-upsample.mjs';
import {decompressBrotli, decompressBrotliSteps} from '../images/jxl/decode-brotli.mjs';
import {readModularTransforms, inverseModularTransforms} from '../images/jxl/decode-modular-transforms.mjs';
import {readEntropy, readContextMap, readUintConfig, readPermutation} from '../images/jxl/decode-entropy.mjs';
import {createModular, readMATree} from '../images/jxl/decode-modular.mjs';
import {ceilLog2, COEFF_NUM_NONZERO_CONTEXT, COEFF_FREQ_CONTEXT, QUANT_FIELD_MAX, SIGNATURE} from '../images/jxl/decode-tables.mjs';
import {TRANSFORMS} from '../images/jxl/decode-strategies.mjs';
import {naturalOrder, ORDER_STRATEGY_BUCKETS as ORDER_IDS} from '../images/jxl/coefficient-layout.mjs';
import {decodeOptions} from '../images/jxl/decode-image.mjs';

addPart('features', {readFeatures, applyPatches, applySplines, applyNoise});
addPart('icc', {readICC, readICCSteps});
addPart('iccColor', {readICCColor});
addPart('upsample', {upsamplePlane});
addPart('brotli', {decompressBrotli, decompressBrotliSteps});
addPart('transforms', {readModularTransforms, inverseModularTransforms});

const WIRE_ORDER = [1, 0, 2];
const FAMILY_IDS = [0, 1, 2, 3, 4, 5, 7, 9, 11, 12, 14, 18, 20, 21, 23, 24, 26];
const ORDER_SHAPES = [[1, 1], [1, 1], [2, 2], [4, 4], [2, 1], [4, 1], [4, 2], [8, 8], [8, 4], [16, 16], [16, 8], [32, 32], [32, 16]];

function measureEntropyHeader(r, contexts, options = {}) {
  const b0 = r.bit;
  const lz = !!r.read(1);
  if (lz) {
    r.u32([[0, 224], [0, 512], [0, 4096], [15, 8]]);
    r.u32([[0, 3], [0, 4], [2, 5], [8, 9]]);
    readUintConfig(r, 8);
  }
  const bLz = r.bit;
  const map = readContextMap(r, contexts + Number(lz), (options.maxContexts ?? 268435456) + 1);
  const bMap = r.bit;
  let clusters = 0;
  for (const v of map) clusters = Math.max(clusters, v + 1);
  const prefix = !!r.read(1);
  const logAlphabet = prefix ? 15 : r.read(2) + 5;
  for (let i = 0; i < clusters; i++) readUintConfig(r, logAlphabet);
  if (prefix) {
    for (let i = 0; i < clusters; i++) {
      if (r.read(1)) { const n = r.read(4); r.read(n); }
    }
  }
  const bConfigs = r.bit;
  r.bit = b0;
  const stream = readEntropy(r, contexts, options);
  const bEnd = r.bit;
  return {
    stream,
    clusters,
    prefix,
    lz,
    logAlphabet,
    lzHeaderBits: bLz - b0,
    contextMapBits: bMap - bLz,
    configsBits: bConfigs - bMap,
    histogramsBits: bEnd - bConfigs,
    totalBits: bEnd - b0,
  };
}

function measureMATree(r, maxNodes = 1048576) {
  const b0 = r.bit;
  const treeCode = measureEntropyHeader(r, 6, {values: maxNodes * 5, distanceMultiplier: 0});
  const bTreeHeader = r.bit;
  r.bit = b0;
  const tree = readMATree(r, {maxNodes});
  const bEnd = r.bit;
  r.bit = b0;
  const coding = readEntropy(r, 6, {values: maxNodes * 5, distanceMultiplier: 0});
  const nodes = [{depth: 0}];
  let leaves = 0;
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i], prop = coding.read(1);
    if (prop) {
      unpackSigned(coding.read(0));
      node.left = nodes.length; node.right = nodes.length + 1;
      nodes.push({depth: node.depth + 1}, {depth: node.depth + 1});
    } else {
      leaves++;
      coding.read(2); unpackSigned(coding.read(3)); coding.read(4); coding.read(5);
    }
  }
  coding.finish();
  const bAfterNodes = r.bit;
  const leafInfo = measureEntropyHeader(r, leaves);
  requireDecode(r.bit === bEnd, 'MA tree bit mismatch');
  return {
    tree,
    nodes: nodes.length,
    leaves,
    clusters: leafInfo.clusters,
    prefix: leafInfo.prefix,
    lz: leafInfo.lz,
    treeBits: bAfterNodes - b0,
    treeHeaderBits: bTreeHeader - b0,
    leafHeaderBits: bEnd - bAfterNodes,
    leafContextMapBits: leafInfo.contextMapBits,
    leafHistogramsBits: leafInfo.histogramsBits + leafInfo.configsBits + leafInfo.lzHeaderBits,
    totalBits: bEnd - b0,
  };
}

function measureModularStream(r, inputChannels, options = {}) {
  const b0 = r.bit;
  let useGlobal = false, wpBits = 0, transformBits = 0, treeStats = null;
  if (inputChannels.length) {
    const probe = new JxlBits(r.bytes, true);
    probe.bit = b0;
    useGlobal = !!probe.read(1);
    const bWp0 = probe.bit;
    let parameters = null;
    if (!probe.read(1)) parameters = Array.from({length: 11}, (_, i) => probe.read(i < 7 ? 5 : 4));
    wpBits = probe.bit - bWp0;
    const bTr0 = probe.bit;
    const count = probe.u32([[0, 0], [0, 1], [4, 2], [8, 18]]);
    const dummyChannels = inputChannels.map(c => ({width: c.width, height: c.height, hshift: c.hshift ?? 0, vshift: c.vshift ?? 0}));
    if (count) {
      part('transforms').readModularTransforms(
        probe,
        dummyChannels,
        count,
        parameters,
        list => list.reduce((s, c) => s + c.width * c.height, 0),
        () => {},
      );
    }
    transformBits = probe.bit - bTr0;
    if (!useGlobal) {
      const sampleCount = dummyChannels.reduce((s, c) => s + c.width * c.height, 0);
      treeStats = measureMATree(probe, Math.min(1048576, 1024 + sampleCount));
    }
  }
  const mod = createModular(r, inputChannels, options);
  const bHeaderEnd = r.bit;
  mod.decodeAll(r, options.streamIndex ?? 0);
  const bEnd = r.bit;
  const channels = mod.finish();
  return {
    channels,
    useGlobal,
    headerBits: bHeaderEnd - b0,
    wpBits,
    transformBits,
    treeBits: treeStats ? treeStats.treeBits : 0,
    entropyHeaderBits: treeStats ? treeStats.leafHeaderBits : 0,
    leaves: treeStats ? treeStats.leaves : 0,
    clusters: treeStats ? treeStats.clusters : 0,
    lz: treeStats ? treeStats.lz : false,
    prefix: treeStats ? treeStats.prefix : false,
    payloadBits: bEnd - bHeaderEnd,
    totalBits: bEnd - b0,
  };
}

function readVarDCTGlobalDetailed(r) {
  const b0 = r.bit;
  const globalScale = r.u32([[11, 1], [11, 2049], [12, 4097], [16, 8193]]);
  const quantLF = r.u32([[0, 16], [5, 1], [8, 1], [16, 1]]);
  const bQuant = r.bit;
  const lfThresholds = [[], [], []], qfThresholds = [];
  let map, defaultBlockCtx = false;
  if (r.read(1)) {
    defaultBlockCtx = true;
    const y = [0, 1, 2, 2, 3, 3, 4, 5, 6, 6, 6, 6, 6];
    const chroma = [7, 8, 9, 9, 10, 11, 12, 13, 14, 14, 14, 14, 14];
    map = Uint8Array.from([...y, ...chroma, ...chroma]);
  } else {
    let bins = 1;
    for (const values of lfThresholds) {
      const count = r.read(4); bins *= count + 1;
      for (let i = 0; i < count; i++) values.push(unpackSigned(r.u32([[4, 0], [8, 16], [16, 272], [32, 65808]])));
    }
    const count = r.read(4); bins *= count + 1;
    for (let i = 0; i < count; i++) qfThresholds.push(1 + r.u32([[2, 0], [3, 4], [5, 12], [8, 44]]));
    map = readContextMap(r, bins * 39);
  }
  const bBlockCtx = r.bit;
  let clusters = 1;
  for (const v of map) clusters = Math.max(clusters, v + 1);
  const correlation = {factor: 84, baseX: 0, baseB: 1, lfX: 128, lfB: 128};
  if (!r.read(1)) {
    correlation.factor = r.u32([[0, 84], [0, 256], [8, 2], [16, 258]]);
    correlation.baseX = r.f16(); correlation.baseB = r.f16();
    correlation.lfX = r.read(8); correlation.lfB = r.read(8);
  }
  const bEnd = r.bit;
  return {
    global: {globalScale, quantLF, lfThresholds, qfThresholds, map, clusters, correlation, defaultBlockCtx},
    quantBits: bQuant - b0,
    blockCtxBits: bBlockCtx - bQuant,
    cflHeaderBits: bEnd - bBlockCtx,
    totalBits: bEnd - b0,
  };
}

function readMatrixDescriptorBits(r, family, state) {
  const b0 = r.bit;
  const id = FAMILY_IDS[family], transform = TRANSFORMS[id];
  const width = Math.max(transform.width, transform.height), height = Math.min(transform.width, transform.height);
  const mode = r.read(3);
  const vector = count => { for (let c = 0; c < 3; c++) for (let i = 0; i < count; i++) r.f16(); };
  const bands = () => vector(r.read(4) + 1);
  if (mode === 7) {
    r.f16();
    measureModularStream(r, Array.from({length: 3}, () => ({width: height, height: width})), {
      globalTree: state.globalTree, bitDepth: state.bitDepth, groupDim: 256,
      streamIndex: 1 + state.numLFGroups * 3 + family,
      maxModularWork: state.maxModularWork, modularWork: state.modularWork,
    });
  } else if (mode === 1 || mode === 2) vector(mode === 1 ? 3 : 6);
  else if (mode === 3) { vector(2); bands(); }
  else if (mode === 4) { vector(1); bands(); }
  else if (mode === 5) { vector(9); bands(); bands(); }
  else if (mode === 6) bands();
  return {mode, bits: r.bit - b0};
}

function tokenAnalyticalCost(model, context, value) {
  const cluster = model.map[context];
  const cfg = model.configs[cluster];
  const code = model.codes[cluster];
  let token, extraBits = 0;
  if (value < cfg.splitToken) {
    token = value;
  } else {
    const n = 31 - Math.clz32(value);
    const msb = cfg.msb, lsb = cfg.lsb, msbLsb = msb + lsb;
    extraBits = n - msbLsb;
    const high = (value >>> extraBits) & ((1 << msb) - 1);
    const low = value & ((1 << lsb) - 1);
    token = cfg.splitToken + (((n - cfg.split) << msbLsb) | (high << lsb) | low);
  }
  let tokenBits = 0;
  if (model.prefix) {
    if (code.single < 0) tokenBits = model._prefixLengths[cluster][token];
  } else if (code.single < 0) {
    const c = code.counts[token];
    tokenBits = c > 0 ? 12 - Math.log2(c) : 0;
  }
  return {tokenBits, extraBits, cluster};
}

function attachPrefixLengths(model) {
  if (!model.prefix || model._prefixLengths) return;
  model._prefixLengths = model.codes.map(code => {
    if (code.single >= 0) return new Uint8Array(1);
    const lens = new Uint8Array(4096);
    const tab = code.table;
    for (let i = 0; i < tab.length; i++) {
      const sym = tab[i] >>> 5, len = tab[i] & 31;
      if (len && !lens[sym]) lens[sym] = len;
    }
    return lens;
  });
}

export function accountJxlBytes(bytes) {
  const opts = decodeOptions({});
  let containerBytes = 0, codestream = bytes;
  const isBare = bytes[0] === 0xff && bytes[1] === 0x0a;
  if (!isBare) {
    requireDecode(SIGNATURE.every((b, i) => bytes[i] === b), 'Not a JPEG XL file');
    const parsed = readContainer(bytes, {maxBytes: opts.maxInputBytes, maxBoxes: opts.maxBoxes});
    codestream = parsed.codestream;
    containerBytes = bytes.length - codestream.length;
  }

  const r = new JxlBits(codestream, true);
  const bImg0 = r.bit;
  const h = readDecodeImageHeader(r, opts);
  const bImgHeader = r.bit;
  let iccBits = 0;
  if (h.colorEncoding.wantICC) {
    const bIcc0 = r.bit;
    part('icc').readICC(r, {maxBytes: 268435456, maxProfileBytes: 268435456});
    iccBits = r.bit - bIcc0;
  }
  const bPreAlign = r.bit;
  r.align();
  const imageHeaderAlignBits = r.bit - bPreAlign;

  const bFrame0 = r.bit;
  const f = readDecodeFrameHeader(r, h, opts);
  const bFrameHeader = r.bit;

  const bToc0 = r.bit;
  const readers = readDecodeTOC(r, f);
  const bTocEnd = Math.min(...f.sections.map(s => s.offset)) * 8;
  const trailingAfterFrameBytes = codestream.length - f.end;

  const single = readers.length === 1;
  const sr0 = readers[0];

  const bLfGlobal0 = sr0.bit;
  frameFeatures(sr0, h, f);
  const bFeatures = sr0.bit;
  const lfDequantDefault = !!sr0.read(1);
  if (!lfDequantDefault) { sr0.f16(); sr0.f16(); sr0.f16(); }
  const bLfDequant = sr0.bit;

  const sample = f.jpegUpsampling || [0, 0, 0];
  const hs = sample.map(v => v === 1 || v === 2 ? 1 : 0), vs = sample.map(v => v === 1 || v === 3 ? 1 : 0);
  const maxH = Math.max(...hs), maxV = Math.max(...vs);
  const hshift = hs.map(v => maxH - v), vshift = vs.map(v => maxV - v);
  const width = f.encodedWidth, height = f.encodedHeight;
  const blocksW = Math.ceil(width / (8 << maxH)) << maxH, blocksH = Math.ceil(height / (8 << maxV)) << maxV;
  const groupsX = Math.ceil(width / 256), groupsY = Math.ceil(height / 256), numGroups = groupsX * groupsY;
  const lfGroupsX = Math.ceil(width / 2048), lfGroupsY = Math.ceil(height / 2048), numLFGroups = lfGroupsX * lfGroupsY;
  const dcWidth = hshift.map(s => blocksW >> s), dcHeight = vshift.map(s => blocksH >> s);
  const dc = [new Int32Array(dcWidth[0] * dcHeight[0]), new Int32Array(dcWidth[1] * dcHeight[1]), new Int32Array(dcWidth[2] * dcHeight[2])];

  const channels = [];
  if (f.modular) throw new Error('accountJxlBytes expects a VarDCT frame (got Modular frame)');
  for (let c = 0; c < h.extraChannels.length; c++) {
    const factor = f.extraUpsampling[c] * power2(h.extraChannels[c].dimShift) / f.upsampling, shift = 31 - Math.clz32(factor);
    channels.push({width: Math.ceil(width / factor), height: Math.ceil(height / factor), hshift: shift, vshift: shift});
  }

  const vdGlobalInfo = readVarDCTGlobalDetailed(sr0);
  const global = vdGlobalInfo.global;
  const bGlobalTree0 = sr0.bit;
  const globalTreeInfo = sr0.read(1) ? measureMATree(sr0, Math.min(1048576, 1024 + width * height * 3)) : null;
  const globalTree = globalTreeInfo ? globalTreeInfo.tree : null;
  const bGlobalTreeEnd = sr0.bit;
  const modularWork = {remaining: 2147483647};
  const globalModular = createModular(sr0, channels, {
    globalTree, groupDim: f.groupDim, bitDepth: h.bitDepth.bits, maxModularWork: 2147483647, modularWork, deferConstantFill: true,
  });
  globalModular.decodeGlobal(sr0, 0);
  const bLfGlobalContentEnd = sr0.bit;
  let lfGlobalPadBits = 0;
  if (!single) {
    const remBefore = sr0.remaining;
    sr0.endSection();
    lfGlobalPadBits = remBefore;
  }

  const metadata = new Array(numLFGroups);
  const blockGroups = Array.from({length: numGroups}, () => []);
  const strategyCounts = new Map();
  let quantFieldMin = Infinity, quantFieldMax = -Infinity, quantFieldDistinct = new Set();
  const lfSummary = {
    dcPrecisionBits: 0, dcHeaderBits: 0, dcTreeBits: 0, dcEntropyHeaderBits: 0, dcPayloadBits: 0, dcTotalBits: 0,
    dcLeaves: 0, dcClusters: 0, dcLz: false, dcPrefix: false,
    extraLfBits: 0, nbBlocksBits: 0,
    metaHeaderBits: 0, metaTreeBits: 0, metaEntropyHeaderBits: 0, metaPayloadBits: 0, metaTotalBits: 0,
    metaLeaves: 0, metaClusters: 0, metaLz: false, metaPrefix: false,
    padBits: 0, sectionBytes: 0,
  };

  for (let g = 0; g < numLFGroups; g++) {
    const rr = single ? sr0 : readers[1 + g];
    if (!single) lfSummary.sectionBytes += rr.bytes.length;
    const bx = g % lfGroupsX * 256, by = Math.floor(g / lfGroupsX) * 256;
    const bw = Math.min(256, blocksW - bx), bh = Math.min(256, blocksH - by);
    if (!f.useLFFrame) {
      const bPrec0 = rr.bit;
      rr.read(2);
      lfSummary.dcPrecisionBits += rr.bit - bPrec0;
      const order = [1, 0, 2];
      const dcStream = measureModularStream(rr, order.map(c => ({width: bw >> hshift[c], height: bh >> vshift[c]})), {
        globalTree, bitDepth: h.bitDepth.bits, streamIndex: 1 + g, groupDim: 0, maxModularWork: 2147483647, modularWork,
      });
      lfSummary.dcHeaderBits += dcStream.headerBits;
      lfSummary.dcTreeBits += dcStream.treeBits;
      lfSummary.dcEntropyHeaderBits += dcStream.entropyHeaderBits;
      lfSummary.dcPayloadBits += dcStream.payloadBits;
      lfSummary.dcTotalBits += (rr.bit - bPrec0);
      lfSummary.dcLeaves += dcStream.leaves;
      lfSummary.dcClusters += dcStream.clusters;
      lfSummary.dcLz ||= dcStream.lz;
      lfSummary.dcPrefix ||= dcStream.prefix;
      for (let channel = 0; channel < 3; channel++) {
        const c = order[channel], data = dcStream.channels[channel].data, cw = bw >> hshift[c], ch = bh >> vshift[c];
        for (let y = 0; y < ch; y++) {
          dc[c].set(data.subarray(y * cw, (y + 1) * cw), ((by >> vshift[c]) + y) * dcWidth[c] + (bx >> hshift[c]));
        }
      }
    }
    const bEx0 = rr.bit;
    globalModular.decodeGroup(rr, {x: g % f.lfGroupsX * f.groupDim * 8, y: Math.floor(g / f.lfGroupsX) * f.groupDim * 8, width: f.groupDim * 8, height: f.groupDim * 8, lf: true, streamIndex: 1 + f.numLFGroups + g});
    lfSummary.extraLfBits += rr.bit - bEx0;

    const bNb0 = rr.bit;
    const count = rr.read(ceilLog2(bw * bh)) + 1;
    lfSummary.nbBlocksBits += rr.bit - bNb0;
    const cw = Math.ceil(Math.min(2048, width - bx * 8) / 64), ch = Math.ceil(Math.min(2048, height - by * 8) / 64);
    const metaStream = measureModularStream(rr, [{width: cw, height: ch}, {width: cw, height: ch}, {width: count, height: 2}, {width: bw, height: bh}], {
      globalTree, bitDepth: h.bitDepth.bits, streamIndex: 1 + 2 * numLFGroups + g, groupDim: 0, maxModularWork: 2147483647, modularWork,
    });
    lfSummary.metaHeaderBits += metaStream.headerBits;
    lfSummary.metaTreeBits += metaStream.treeBits;
    lfSummary.metaEntropyHeaderBits += metaStream.entropyHeaderBits;
    lfSummary.metaPayloadBits += metaStream.payloadBits;
    lfSummary.metaTotalBits += (rr.bit - bNb0);
    lfSummary.metaLeaves += metaStream.leaves;
    lfSummary.metaClusters += metaStream.clusters;
    lfSummary.metaLz ||= metaStream.lz;
    lfSummary.metaPrefix ||= metaStream.prefix;

    const xFromY = metaStream.channels[0].data, bFromY = metaStream.channels[1].data, info = metaStream.channels[2].data;
    const occupied = new Int32Array(bw * bh).fill(-1), starts = new Uint8Array(bw * bh), blocks = [];
    let index = 0;
    for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
      if (occupied[y * bw + x] !== -1) continue;
      const id = info[index], multiplier = 1 + Math.max(0, Math.min(QUANT_FIELD_MAX - 1, info[count + index])), transform = TRANSFORMS[id];
      const w = transform.width / 8, th = transform.height / 8;
      for (let dy = 0; dy < th; dy++) for (let dx = 0; dx < w; dx++) occupied[(y + dy) * bw + x + dx] = index;
      starts[y * bw + x] = 1;
      const gx = bx + x, gy = by + y;
      const block = {id, x: gx, y: gy, bw: w, bh: th, area: Math.imul(w, th), multiplier, lfGroup: g};
      blocks.push(block);
      blockGroups[(gy >> 5) * groupsX + (gx >> 5)].push(block);
      strategyCounts.set(transform.name, (strategyCounts.get(transform.name) ?? 0) + 1);
      if (multiplier < quantFieldMin) quantFieldMin = multiplier;
      if (multiplier > quantFieldMax) quantFieldMax = multiplier;
      quantFieldDistinct.add(multiplier);
      index++;
    }
    metadata[g] = {xFromY, bFromY, width: cw, bw, bh, starts, blocks, bx, by};
    if (!single) {
      const rem = rr.remaining;
      rr.endSection();
      lfSummary.padBits += rem;
    }
  }

  const hf = single ? sr0 : readers[1 + numLFGroups];
  const bHf0 = hf.bit;
  const allDefaultMatrices = !!hf.read(1);
  let matrixModes = [];
  const stateForMatrices = {globalTree, bitDepth: h.bitDepth.bits, numLFGroups, maxModularWork: 2147483647, modularWork};
  if (!allDefaultMatrices) {
    matrixModes = FAMILY_IDS.map((_, fam) => readMatrixDescriptorBits(hf, fam, stateForMatrices));
  }
  const bAfterMatrices = hf.bit;
  const numPresets = hf.read(ceilLog2(numGroups)) + 1;
  const bAfterPresets = hf.bit;

  const passCount = f.passes?.count || 1;
  let orderMaskBits = 0, orderHeaderBits = 0, orderPayloadBits = 0, usedOrdersMask = 0;
  let acLzHeaderBits = 0, acContextMapBits = 0, acConfigsBits = 0, acHistogramsBits = 0;
  let acClusters = 0, acPrefix = false, acLz = false, acLogAlphabet = 0;

  const passes = Array.from({length: passCount}, () => {
    const bOrd0 = hf.bit;
    const used = hf.u32([[0, 95], [0, 19], [0, 0], [13, 0]]);
    usedOrdersMask |= used;
    const bOrdMask = hf.bit;
    orderMaskBits += bOrdMask - bOrd0;
    const orders = ORDER_SHAPES.map(() => [null, null, null]);
    if (used) {
      const ordStreamInfo = measureEntropyHeader(hf, 8, {values: 3 * ORDER_SHAPES.reduce((sum, [w, hh]) => sum + w * hh * 64 + 1, 0)});
      orderHeaderBits += ordStreamInfo.totalBits;
      const bPay0 = hf.bit;
      const code = ordStreamInfo.stream;
      for (let order = 0; order < 13; order++) if (used & (1 << order)) {
        const [w, hh] = ORDER_SHAPES[order], size = w * hh * 64, nat = naturalOrder(w, hh);
        for (let c = 0; c < 3; c++) orders[order][c] = Uint32Array.from(readPermutation(code, size, w * hh), i => nat[i]);
      }
      code.finish();
      orderPayloadBits += hf.bit - bPay0;
    }
    const acInfo = measureEntropyHeader(hf, 495 * numPresets * global.clusters);
    acLzHeaderBits += acInfo.lzHeaderBits;
    acContextMapBits += acInfo.contextMapBits;
    acConfigsBits += acInfo.configsBits;
    acHistogramsBits += acInfo.histogramsBits;
    acClusters = acInfo.clusters;
    acPrefix = acInfo.prefix;
    acLz = acInfo.lz;
    acLogAlphabet = acInfo.logAlphabet;
    attachPrefixLengths(acInfo.stream.model);
    return {orders, entropy: acInfo.stream};
  });
  const bHfContentEnd = hf.bit;
  let hfGlobalPadBits = 0;
  if (!single) {
    const rem = hf.remaining;
    hf.endSection();
    hfGlobalPadBits = rem;
  }

  const numLfBins = global.lfThresholds.reduce((n, l) => n * (l.length + 1), 1);
  const numHfBins = global.qfThresholds.length + 1;

  const acSummary = {
    presetBits: 0, streamBits: 0, extraModularGroupBits: 0, padBits: 0, sectionBytes: 0, ansInitStateBits: 0,
    nzLumaTokenBits: 0, nzLumaExtraBits: 0, nzChromaTokenBits: 0, nzChromaExtraBits: 0,
    zdLumaZeroTokenBits: 0, zdLumaNonzeroTokenBits: 0, zdLumaExtraBits: 0,
    zdChromaZeroTokenBits: 0, zdChromaNonzeroTokenBits: 0, zdChromaExtraBits: 0,
    totalNzTokens: 0, totalZeroTokens: 0, totalNonzeroCoeffTokens: 0,
    byBlockCtxBits: new Float64Array(global.clusters),
    byClusterBits: new Float64Array(acClusters),
  };

  let maximum = 3;
  for (let pass = 0; pass < passCount; pass++) {
    let minimum = maximum;
    const hint = f.passes.lastPass.indexOf(pass);
    if (hint >= 0) minimum = 31 - Math.clz32(f.passes.downsample[hint]);
    if (pass === passCount - 1) minimum = 0;
    const passModel = passes[pass].entropy.model;

    for (let g = 0; g < numGroups; g++) {
      const rr = single ? sr0 : readers[2 + numLFGroups + pass * numGroups + g];
      if (!single) acSummary.sectionBytes += rr.bytes.length;
      const bPreset0 = rr.bit;
      const preset = rr.read(ceilLog2(numPresets));
      acSummary.presetBits += rr.bit - bPreset0;

      const bStream0 = rr.bit;
      const code = passes[pass].entropy.start(rr);
      const prefix = preset * global.clusters * 495;
      const groupX = g % groupsX * 32, groupY = Math.floor(g / groupsX) * 32;
      const lfg = Math.floor(groupY / 256) * lfGroupsX + Math.floor(groupX / 256);
      const meta = metadata[lfg];
      const nzRows = [new Int32Array(32), new Int32Array(32), new Int32Array(32)];

      code.begin();
      if (!passModel.prefix) acSummary.ansInitStateBits += 32;

      for (const block of blockGroups[g]) {
        const {id, x, y, bw, area, multiplier} = block;
        const {width: tw, height: th} = TRANSFORMS[id], size = tw * th, orderID = ORDER_IDS[id];
        const log = 31 - Math.clz32(area);

        let low = 0;
        if (!f.useLFFrame) {
          for (const c of [0, 2, 1]) {
            const ths = global.lfThresholds[c];
            const v = dc[c][(y >> vshift[c]) * dcWidth[c] + (x >> hshift[c])];
            low *= ths.length + 1;
            for (let k = 0; k < ths.length; k++) if (v > ths[k]) low++;
          }
        }
        let high = 0;
        for (let k = 0; k < global.qfThresholds.length; k++) if (multiplier > global.qfThresholds[k]) high++;

        for (let wire = 0; wire < 3; wire++) {
          const c = WIRE_ORDER[wire];
          const sx = (x - groupX) >> hshift[c], sy = (y - groupY) >> vshift[c];
          if (sx * (1 << hshift[c]) !== x - groupX || sy * (1 << vshift[c]) !== y - groupY) continue;
          if ((hshift[c] || vshift[c]) && !meta.starts[((groupY & 255) + sy) * meta.bw + (groupX & 255) + sx]) continue;

          const isLuma = c === 1;
          const row = nzRows[c];
          const idx = (((wire * 13 + orderID) * numHfBins + high) * numLfBins) + low;
          const blockCtx = global.map[idx];
          const pred = sx ? (sy ? (row[sx] + row[sx - 1] + 1) >>> 1 : row[sx - 1]) : (sy ? row[sx] : 32);
          const nzCtx = prefix + (pred < 8 ? pred : 4 + (pred >>> 1)) * global.clusters + blockCtx;

          const remaining0 = code.read(nzCtx);
          let remaining = remaining0;
          if (!passModel.lz) {
            const {tokenBits, extraBits, cluster} = tokenAnalyticalCost(passModel, nzCtx, remaining0);
            if (isLuma) { acSummary.nzLumaTokenBits += tokenBits; acSummary.nzLumaExtraBits += extraBits; }
            else { acSummary.nzChromaTokenBits += tokenBits; acSummary.nzChromaExtraBits += extraBits; }
            acSummary.byBlockCtxBits[blockCtx] += tokenBits + extraBits;
            acSummary.byClusterBits[cluster] += tokenBits + extraBits;
          }
          acSummary.totalNzTokens++;

          const density = Math.floor((remaining + area - 1) / area);
          for (let k = sx; k < sx + bw; k++) row[k] = density;

          let previous = remaining <= area * 4 ? 1 : 0;
          const base = prefix + global.clusters * 37 + blockCtx * 458;
          for (let k = area; k < size && remaining > 0; k++) {
            const zdCtx = base + ((COEFF_NUM_NONZERO_CONTEXT[((remaining - 1) >>> log) + 1] + COEFF_FREQ_CONTEXT[((k - area) >>> log) + 1]) << 1) + previous;
            const tokVal = code.read(zdCtx);
            if (!passModel.lz) {
              const {tokenBits, extraBits, cluster} = tokenAnalyticalCost(passModel, zdCtx, tokVal);
              if (tokVal === 0) {
                if (isLuma) acSummary.zdLumaZeroTokenBits += tokenBits;
                else acSummary.zdChromaZeroTokenBits += tokenBits;
                acSummary.totalZeroTokens++;
              } else {
                if (isLuma) { acSummary.zdLumaNonzeroTokenBits += tokenBits; acSummary.zdLumaExtraBits += extraBits; }
                else { acSummary.zdChromaNonzeroTokenBits += tokenBits; acSummary.zdChromaExtraBits += extraBits; }
                acSummary.totalNonzeroCoeffTokens++;
              }
              acSummary.byBlockCtxBits[blockCtx] += tokenBits + extraBits;
              acSummary.byClusterBits[cluster] += tokenBits + extraBits;
            }
            if (tokVal !== 0) { previous = 1; remaining--; }
            else previous = 0;
          }
          requireDecode(remaining === 0, 'AC coefficient count mismatch');
        }
      }
      code.finish();
      acSummary.streamBits += rr.bit - bStream0;

      const bMod0 = rr.bit;
      globalModular.decodeGroup(rr, {
        x: g % f.groupsX * f.groupDim, y: Math.floor(g / f.groupsX) * f.groupDim,
        width: f.groupDim, height: f.groupDim, minShift: minimum, maxShift: maximum,
        streamIndex: 1 + 3 * f.numLFGroups + 17 + pass * f.numGroups + g,
      });
      acSummary.extraModularGroupBits += rr.bit - bMod0;

      if (!single) {
        const rem = rr.remaining;
        rr.endSection();
        acSummary.padBits += rem;
      }
    }
    maximum = minimum;
  }

  let singlePadBits = 0;
  if (single) {
    const rem = sr0.remaining;
    sr0.endSection();
    singlePadBits = rem;
  }

  const analyticalAcBits =
    acSummary.nzLumaTokenBits + acSummary.nzLumaExtraBits +
    acSummary.nzChromaTokenBits + acSummary.nzChromaExtraBits +
    acSummary.zdLumaZeroTokenBits + acSummary.zdLumaNonzeroTokenBits + acSummary.zdLumaExtraBits +
    acSummary.zdChromaZeroTokenBits + acSummary.zdChromaNonzeroTokenBits + acSummary.zdChromaExtraBits;
  const acAnsOverheadBits = acSummary.streamBits - analyticalAcBits;

  const headerAndTocBytes = (bTocEnd - bImg0) / 8;
  const codestreamAccountedBytes = single
    ? headerAndTocBytes + sr0.bytes.length + trailingAfterFrameBytes
    : headerAndTocBytes + sr0.bytes.length + lfSummary.sectionBytes + hf.bytes.length + acSummary.sectionBytes + trailingAfterFrameBytes;
  const totalAccountedBytes = containerBytes + codestreamAccountedBytes;

  return {
    fileBytes: bytes.length,
    accountedBytes: totalAccountedBytes,
    exactByteMatch: totalAccountedBytes === bytes.length,
    dimensions: {width: h.width, height: h.height, numLFGroups, numGroups, passes: passCount},
    frameInfo: {
      gab: !!f.filter?.gab,
      gabCustom: !!f.filter?.gabCustom,
      epfIters: f.filter?.epf?.iters ?? 0,
      epfSharpCustom: !!f.filter?.epf?.sharpCustom,
      epfWeightCustom: !!f.filter?.epf?.weightCustom,
      epfSigmaCustom: !!f.filter?.epf?.sigmaCustom,
      globalScale: global.globalScale,
      quantLF: global.quantLF,
      blockContexts: global.clusters,
      defaultBlockCtx: global.defaultBlockCtx,
      lfThresholds: global.lfThresholds,
      qfThresholds: global.qfThresholds,
      allDefaultMatrices,
      matrixModes: matrixModes.map(m => m.mode),
      usedOrdersMask,
      acClusters,
      acPrefix,
      acLz,
      acLogAlphabet,
      dcLeaves: lfSummary.dcLeaves,
      dcClusters: lfSummary.dcClusters,
      dcLz: lfSummary.dcLz,
      dcPrefix: lfSummary.dcPrefix,
      metaLeaves: lfSummary.metaLeaves,
      metaClusters: lfSummary.metaClusters,
      metaLz: lfSummary.metaLz,
      metaPrefix: lfSummary.metaPrefix,
      strategies: Object.fromEntries(strategyCounts),
      quantFieldRange: [quantFieldMin, quantFieldMax, quantFieldDistinct.size],
    },
    sectionsBytes: {
      container: containerBytes,
      imageHeaderAndIcc: (bImgHeader - bImg0 + iccBits + imageHeaderAlignBits) / 8,
      frameHeaderAndToc: (bTocEnd - bFrame0) / 8,
      lfGlobal: single ? (bLfGlobalContentEnd - bLfGlobal0) / 8 : sr0.bytes.length,
      lfGroups: single ? (lfSummary.dcTotalBits + lfSummary.extraLfBits + lfSummary.metaTotalBits) / 8 : lfSummary.sectionBytes,
      hfGlobal: single ? (bHfContentEnd - bHf0) / 8 : hf.bytes.length,
      acGroups: single ? (acSummary.presetBits + acSummary.streamBits + acSummary.extraModularGroupBits + singlePadBits) / 8 : acSummary.sectionBytes,
      trailing: trailingAfterFrameBytes,
    },
    detailedBits: {
      container: containerBytes * 8,
      imageHeader: bImgHeader - bImg0,
      icc: iccBits,
      imageHeaderAlign: imageHeaderAlignBits,
      frameHeader: bFrameHeader - bFrame0,
      toc: bTocEnd - bToc0,
      lfGlobalFeatures: bFeatures - bLfGlobal0,
      lfGlobalDequant: bLfDequant - bFeatures,
      lfGlobalScaleAndQuant: vdGlobalInfo.quantBits,
      lfGlobalBlockCtxMap: vdGlobalInfo.blockCtxBits,
      lfGlobalColorCorrelation: vdGlobalInfo.cflHeaderBits,
      lfGlobalTree: bGlobalTreeEnd - bGlobalTree0,
      lfGlobalModular: bLfGlobalContentEnd - bGlobalTreeEnd,
      lfGlobalPad: lfGlobalPadBits,
      dcPrecision: lfSummary.dcPrecisionBits,
      dcHeaderAndTransforms: lfSummary.dcHeaderBits - lfSummary.dcTreeBits - lfSummary.dcEntropyHeaderBits,
      dcTree: lfSummary.dcTreeBits,
      dcHistogramsAndMap: lfSummary.dcEntropyHeaderBits,
      dcPayload: lfSummary.dcPayloadBits,
      metaBlockCount: lfSummary.nbBlocksBits,
      metaHeaderAndTransforms: lfSummary.metaHeaderBits - lfSummary.metaTreeBits - lfSummary.metaEntropyHeaderBits,
      metaTree: lfSummary.metaTreeBits,
      metaHistogramsAndMap: lfSummary.metaEntropyHeaderBits,
      metaPayload: lfSummary.metaPayloadBits,
      lfGroupPad: lfSummary.padBits,
      hfDequantMatrices: bAfterMatrices - bHf0,
      hfPresetsCount: bAfterPresets - bAfterMatrices,
      hfOrdersMask: orderMaskBits,
      hfOrdersHistograms: orderHeaderBits,
      hfOrdersPayload: orderPayloadBits,
      hfAcLzHeader: acLzHeaderBits,
      hfAcContextMap: acContextMapBits,
      hfAcUintConfigs: acConfigsBits,
      hfAcHistograms: acHistogramsBits,
      hfGlobalPad: hfGlobalPadBits,
      acGroupPreset: acSummary.presetBits,
      acNzLumaTokens: acSummary.nzLumaTokenBits,
      acNzLumaExtra: acSummary.nzLumaExtraBits,
      acNzChromaTokens: acSummary.nzChromaTokenBits,
      acNzChromaExtra: acSummary.nzChromaExtraBits,
      acZdLumaZeroTokens: acSummary.zdLumaZeroTokenBits,
      acZdLumaNonzeroTokens: acSummary.zdLumaNonzeroTokenBits,
      acZdLumaExtra: acSummary.zdLumaExtraBits,
      acZdChromaZeroTokens: acSummary.zdChromaZeroTokenBits,
      acZdChromaNonzeroTokens: acSummary.zdChromaNonzeroTokenBits,
      acZdChromaExtra: acSummary.zdChromaExtraBits,
      acAnsStateAndFlush: acAnsOverheadBits,
      acGroupPad: acSummary.padBits + singlePadBits,
    },
    counts: {
      totalNzTokens: acSummary.totalNzTokens,
      totalZeroTokens: acSummary.totalZeroTokens,
      totalNonzeroCoeffTokens: acSummary.totalNonzeroCoeffTokens,
    },
  };
}

if (import.meta.url === 'file://' + process.argv[1]) {
  const args = process.argv.slice(2);
  const json = args.includes('--json');
  const files = args.filter(a => !a.startsWith('--'));
  const results = files.map(file => ({file, ...accountJxlBytes(new Uint8Array(fs.readFileSync(file)))}));
  if (json) {
    console.log(JSON.stringify(results, null, 2));
  } else {
    for (const r of results) {
      const b = r.detailedBits;
      const B = bits => (bits / 8).toFixed(1);
      console.log(`=== ${r.file} (${r.fileBytes} B, exact=${r.exactByteMatch}) ===`);
      console.log(`  Dims: ${r.dimensions.width}x${r.dimensions.height}, LF groups=${r.dimensions.numLFGroups}, AC groups=${r.dimensions.numGroups}`);
      console.log(`  Info: scale=${r.frameInfo.globalScale}, quantLF=${r.frameInfo.quantLF}, gab=${r.frameInfo.gab}, epf=${r.frameInfo.epfIters}, blockCtxs=${r.frameInfo.blockContexts} (def=${r.frameInfo.defaultBlockCtx}), acClusters=${r.frameInfo.acClusters} (prefix=${r.frameInfo.acPrefix}, logAlpha=${r.frameInfo.acLogAlphabet}), ordersMask=0x${r.frameInfo.usedOrdersMask.toString(16)}`);
      console.log(`  Strategies:`, JSON.stringify(r.frameInfo.strategies), `QF range:`, JSON.stringify(r.frameInfo.quantFieldRange));
      console.log(`  [Headers & TOC]    Container=${B(b.container)}B | ImgHdr+ICC=${B(b.imageHeader + b.icc + b.imageHeaderAlign)}B | FrameHdr(incl filters)=${B(b.frameHeader)}B | TOC=${B(b.toc)}B`);
      console.log(`  [LF Global]        Feat+Deq+Scale=${B(b.lfGlobalFeatures + b.lfGlobalDequant + b.lfGlobalScaleAndQuant)}B | BlockCtxMap=${B(b.lfGlobalBlockCtxMap)}B | CfLHdr=${B(b.lfGlobalColorCorrelation)}B | GTree=${B(b.lfGlobalTree)}B | Pad=${B(b.lfGlobalPad)}B`);
      console.log(`  [DC Image]         Tree=${B(b.dcTree)}B | Hists+Map=${B(b.dcHistogramsAndMap)}B | Payload=${B(b.dcPayload)}B | Hdr=${B(b.dcPrecision + b.dcHeaderAndTransforms)}B (leaves=${r.frameInfo.dcLeaves}, cl=${r.frameInfo.dcClusters}, lz=${r.frameInfo.dcLz})`);
      console.log(`  [Block Metadata]   Tree=${B(b.metaTree)}B | Hists+Map=${B(b.metaHistogramsAndMap)}B | Payload=${B(b.metaPayload)}B | Hdr=${B(b.metaBlockCount + b.metaHeaderAndTransforms)}B | Pad=${B(b.lfGroupPad)}B (leaves=${r.frameInfo.metaLeaves}, cl=${r.frameInfo.metaClusters}, lz=${r.frameInfo.metaLz})`);
      console.log(`  [HF Global]        Matrices=${B(b.hfDequantMatrices)}B | Orders(mask+hist+pay)=${B(b.hfOrdersMask + b.hfOrdersHistograms + b.hfOrdersPayload)}B | AC Map=${B(b.hfAcContextMap)}B | AC Cfgs=${B(b.hfAcUintConfigs)}B | AC Hists=${B(b.hfAcHistograms)}B | Pad=${B(b.hfGlobalPad)}B`);
      console.log(`  [AC By Context]    NZ-Luma=${B(b.acNzLumaTokens + b.acNzLumaExtra)}B | NZ-Chroma=${B(b.acNzChromaTokens + b.acNzChromaExtra)}B | ZD-Luma(0=${B(b.acZdLumaZeroTokens)}B, nz=${B(b.acZdLumaNonzeroTokens)}B, raw=${B(b.acZdLumaExtra)}B) | ZD-Chroma(0=${B(b.acZdChromaZeroTokens)}B, nz=${B(b.acZdChromaNonzeroTokens)}B, raw=${B(b.acZdChromaExtra)}B) | ANSState=${B(b.acAnsStateAndFlush)}B | Pad=${B(b.acGroupPad)}B`);
    }
  }
}

// SPDX-License-Identifier: MIT
import {existsSync, readFileSync, readdirSync, statSync, writeFileSync} from 'node:fs';
import {join, dirname, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import acorn from '../agent/vendor/acorn.mjs';
import {parseModuleAst} from './jxl-parse-cache.mjs';
import {runtimeNames} from './jxl-runtime-names.mjs';

const HERE = dirname(fileURLToPath(import.meta.url)), PLATFORM = join(HERE, 'jxl-platform-names.txt');
const NAME = /[A-Za-z_$][\w$]*/g;
const MEMBER = /^\s*(?:(?:readonly|static|declare|export|abstract|public|get|set|var|let|const|function)\s+)*["']?([A-Za-z_$][\w$]*)["']?\??\s*[:(<]/gm;
const files = (path, test) => statSync(path).isDirectory()
  ? readdirSync(path).flatMap(name => name === 'node_modules' ? [] : files(join(path, name), test)) : test(path) ? [path] : [];

function wasmNames(bytes, names) {
  let at = 8;
  const u = () => { let r = 0, s = 0, b; do { b = bytes[at++]; r |= (b & 127) << s; s += 7; } while (b & 128); return r >>> 0; };
  const str = () => { const n = u(), text = Buffer.from(bytes.subarray(at, at + n)).toString(); at += n; return text; };
  const limits = () => { const flags = bytes[at++]; u(); if (flags & 1) u(); };
  while (at < bytes.length) {
    const id = bytes[at++], end = u() + at;
    if (id === 2) for (let n = u(); n--;) {
      names.add(str()); names.add(str());
      const kind = bytes[at++];
      if (kind === 0) u(); else if (kind === 1) { at++; limits(); } else if (kind === 2) limits(); else at += 2;
    }
    if (id === 7) for (let n = u(); n--;) { names.add(str()); at++; u(); }
    at = end;
  }
}

export const FOREIGN = ['optimized', 'src', 'file', 'name', 'version'];
const code = text => text.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:\\])\/\/.*$/gm, '$1');
export const COMMAND_CROSSING = ['spentProbes', 'width', 'height', 'precision', 'components', 'subsampling', 'progressive',
  'sourceBytes', 'ycbcr', 'hasICC', 'firstScanComponents', 'allComponentsInFirstScan', 'sequential'];

export const MODULE_CROSSING_RESERVED = [
  'j', 'l',
  'smoothDc',
  'hard', 'knots', 'mosaic', 'vuln', 'wide',
  'unread',
  'i8',
  'hi', 'shapes',
  'drawingBufferToneMapping',
  'dead',
  'rejected',
  'ac', 'clut', 'constant', 'down', 'render',
  'A', 'CF', 'D', 'EM', 'G', 'GAUSS32', 'H', 'ID', 'J', 'M', 'MT', 'NATIVE_PICTURE_OPTIONS', 'OUT', 'R', 'R0', 'RC', 'RV',
  'RW', 'S', 'SS', 'VL', 'W', 'acDeferred', 'acGroup', 'acGroupPair', 'acHist', 'adaptiveLFSmoothing', 'admit',
  'admitDecodedICC', 'ahead', 'alphabet', 'apps', 'band', 'banded', 'bit', 'boundedHeader', 'brotliParse', 'bun',
  'cfl', 'cflEobCost', 'cflHistogram', 'cflMoments', 'coefficients', 'containerBoxes', 'containerRead', 'costs',
  'countClear', 'countFilled', 'dcEvents', 'dcPlan', 'dctFast', 'decodeBand', 'decodeBrotli', 'decodeICC', 'decodeStart',
  'deno', 'distances', 'dropInputs', 'ensure', 'entropy', 'enum', 'epf', 'fast', 'fitCfl', 'free', 'full', 'gabBand',
  'gaborish', 'general', 'grain', 'handed', 'helper',
  'hold', 'idctPlane', 'ids', 'initTable', 'inspectICC', 'journal', 'jpegContainer',
  'jpegEnd', 'jpegHistograms', 'jpegICC', 'jpegICCEntropy', 'jpegMarker', 'jpegPayload', 'jpegProgressive',
  'jpegRgbaRows', 'jpegScan', 'jpegScanRows', 'jpegSignatureHistogram', 'jpegStructure', 'jpegSummary', 'jpegSyntax',
  'kernels', 'lane', 'lease', 'levels', 'lf', 'libjxl', 'literalClusters', 'literals', 'm', 'memory', 'minimum', 'modular',
  'nonzero', 'o', 'openImage', 'orient', 'orientBandRgba', 'packBand', 'packedPayload', 'pairMin', 'pairsInit', 'pairsUpdate',
  'para', 'passLevels', 'photoTile', 'pieces', 'plain', 'planTokens', 'pos', 'predict', 'prefetch', 'prefixWrite',
  'priceConfigs', 'priceEvery', 'quantized', 'ranking', 'readBrotli', 'readEntropyModel', 'readICC', 'rebuild',
  'recips', 'refused', 'resets', 'rgbBand', 'rgbTiles', 'runs', 's2cChannel', 's2cPrep', 'sampled', 'scan', 'scanBand',
  'scanStart', 'seedAll', 'settle', 'strategyData', 'strategyFill', 'strategyWrite', 'sum', 'sums', 'tags', 'task',
  'terms', 'tokensIn', 'trees', 'tuple', 'u', 'u8', 'unified', 'unitDone', 'unitFailed', 'units', 'up', 'varDCTFile', 'varblock',
  'vbRateModel', 'vbTokenBits', 'whole', 'withoutNoise', 'xybPlanes', 'y0', 'ycbcrTile', 'ycbcrTiles', 'ys', 'zeros',
  'Bun', 'Deno', 'EdgeRuntime', 'WebSocketPair', 'ansDcSections', 'baseSteps', 'bgra8unorm', 'blockOptions',
  'blocksFast', 'broad', 'broadAll', 'budgetMs', 'cHRM', 'cICP', 'cLLI', 'cflBase', 'cflGroups',
  'cflMaps', 'correlation', 'countedByOrder', 'dcBuckets', 'dcSections', 'dcShared', 'deadline', 'depth16unorm',
  'depth32float', 'designs', 'deviceHeld', 'deviceMemory', 'e7', 'expectedRevision', 'fastAll', 'field',
  'fine', 'gAMA', 'gab', 'globalScale', 'jpegBroad', 'lf', 'lfSections', 'lfThresholds', 'lib', 'mDCV', 'manifest',
  'modular16bit', 'modularAns', 'off16', 'off32', 'off64', 'off8', 'offG', 'pipelines', 'pooledField', 'qfThresholds', 'quantLF',
  'quick', 'r16float', 'r16uint', 'r2', 'r32float', 'readJPEG', 'readJPEGPixels', 'readJPEGSteps', 'restoreSteps',
  'rgba16float', 'rgba32float', 'rgba8unorm', 'rich', 'richAll', 's2e8', 'sRGB', 'screenFull', 'sharpness', 'sizes3',
  'sizes3Shared', 'sizesDc', 'sizesShared', 'standard', 'stopping', 'straight', 'useDCFrame', 'userAgentData',
  'vardct',
  'ambientLux', 'bandRows', 'cacheBytes', 'contrast', 'exposure', 'masked', 'maxLuminance', 'minLuminance', 'placed',
  'ppd', 'pyrHeight', 'qTc', 'quad', 'referenceBytes', 'reflectivity', 'scored', 'smA',
  'coarse', 'rewind',
];

export const MODULE_CROSSING_SEEDED = [
  'JxlBits', 'ScanReader', 'Type', 'ack', 'admitBoxes', 'admitDecodedICCSteps', 'admitInput', 'alone', 'alphaExact',
  'announce', 'announced', 'answered', 'api', 'arena', 'arenaKernels', 'ask', 'atMarker', 'attempt', 'b0', 'b1', 'b2',
  'bandBytes', 'bandGeometry', 'bandState', 'begin', 'bitOffset', 'bitmap', 'blockFacts', 'blockIndex', 'borrowed',
  'boxCursor', 'boxWords', 'bpe', 'brandAt', 'broken', 'busy', 'by', 'byteHistory', 'candidates', 'carried', 'carry',
  'chroma', 'closeHelpers', 'codestreamFromParts', 'colorBits', 'colorType', 'colourSamples', 'colourType',
  'comparison', 'comparisonContext', 'compileKernels', 'composedOver', 'configs', 'configurationError', 'configured',
  'containerBoxesSteps', 'contextModel', 'conversionProfile', 'corrections', 'crc', 'crcAt', 'cropRect', 'curOff',
  'curves', 'cutEnd', 'cuts', 'decompressBrotliSteps', 'deep', 'deps', 'describedIdentity',
  'disableEntropyKernels', 'displayP3', 'drawingBufferFormat', 'drawn', 'eligible', 'endBoxes', 'endSection', 'ending',
  'ensureKernels', 'eob', 'eobTable', 'eobrun', 'exactlyPredicted', 'exifAt', 'f16', 'facts', 'failure',
  'fields', 'finishScan', 'flatSampleAt', 'flatSampleX', 'flatSampleY', 'flats', 'found', 'fourCC', 'frameAck',
  'frameBlocks', 'frameSequence', 'framesPort', 'frequencies', 'gainBoxes', 'gpuAnswer', 'gradientRows', 'grainRow',
  'grainShares', 'grainSteps', 'groupDim', 'groupsInit', 'handle', 'here', 'highest', 'iccBitOffset',
  'iccProfileLimit', 'indexBoxes', 'inputAck', 'inputSequence', 'intent', 'interlace', 'inverseMatrix', 'isCaller',
  'jobs', 'kernel', 'landing', 'least', 'lendEntropy', 'levelSeen', 'lexer', 'lift', 'lose', 'made', 'maxOutput',
  'maxProfileBytes', 'mcusX', 'mcusY', 'measurementTarget', 'member', 'metaEnd', 'metricSamples', 'missed',
  'modular16', 'nativeBitmap', 'nativeGammaRGBA', 'nativePictureWith', 'natural', 'nextBox', 'nextReset', 'noiseOff',
  'noiseUnread', 'nonZero', 'numbers', 'ny', 'o0', 'o1', 'o2', 'offsets', 'older', 'onGpu', 'operations', 'ops',
  'opsinBiases', 'opsinInverseMatrix', 'orientBlock', 'orientationAt', 'orientationBig', 'outRows', 'owned', 'owner',
  'ox', 'pack', 'packed', 'pages', 'paletteAlpha', 'paletteSlots', 'peak', 'peek', 'pendingBits', 'per', 'phase',
  'photoPreferenceDifference', 'pictureICC', 'pixelEvidence', 'pixelFormat', 'pixelResult', 'pngLayout', 'pngPixels',
  'pngRow', 'pngRows', 'pngWalk', 'pool', 'predictPart', 'preds', 'preferXYB', 'prefixes', 'prepareKernels', 'previous', 'primariesId', 'profileTransformSteps',
  'promote', 'promoted', 'proof', 'protectedExact', 'protectedSamples', 'protectionDomain', 'protectionEvidence',
  'qualityIntent', 'quantBias', 'quantBiasNumerator', 'quantizationBiases', 'radius', 'rankingPositions',
  'rawMetadata', 'readContainer', 'readDecodeFrameHeader', 'readDecodeImageHeader', 'readDecodeTOC', 'readICCSteps',
  'readUnits', 'reconstructionBox', 'reconstructionEnd', 'reconstructionPart', 'reconstructionStart', 'referenceArena',
  'releaseArena', 'releaseReferenceArena', 'remaining', 'reopen', 'repair', 'repairedHeader', 'requireDecode',
  'requirePNGReader', 'restart', 'restoreReset', 'retainInput', 'retire', 'retired', 'retiring', 'row', 'row0',
  'rowsPort', 's2Pad', 'same', 'sameBytes', 'sampleBands', 'sampleBytes', 'sampleResizeConfig', 'sampleResizeStep',
  'scaleBand', 'scaleNorm', 'scales', 'scans', 'scoreNorms', 'scratch', 'screenFromFlags', 'screenLike', 'seen',
  'sent', 'settleFacts', 'shapeResult', 'shapeScan', 'shapeScanNext', 'shapeScanPixels', 'sharedModel', 'shorterSide',
  'smoothProbe', 'smoothProbes', 'softEdges', 'sourceIdentity', 'sourceRows', 'spans', 'spill', 'ssim', 'stage',
  'started', 'starting', 'starts', 'storageNext', 'symbolStarts', 'tables', 'tail', 'taken', 'ticket', 'timer',
  'tool', 'tools', 'transferId', 'transparent', 'tried', 'u32', 'u64', 'u64BigInt', 'uint32View', 'unbounded',
  'unfilterRow', 'unlease', 'useReferenceArena', 'views', 'visibleShare', 'waiters', 'warm', 'wasmModules',
  'wasmRequired', 'whitePointId', 'wholePlane', 'writeAnsTokens', 'x0', 'xs', 'xy', 'xyz', 'pair', 'dropped', 'dropAck', 'qualities',
  '_mod', 'afvLoaded', 'alias', 'bFromY', 'bQmScale', 'bandEdges', 'bandsInit', 'baseB', 'baseX', 'bases',
  'basis', 'bh', 'blackOut', 'blockPlanes', 'borderSadMul', 'borrowOutput', 'bounds', 'breaks', 'bt709Inverse', 'bw',
  'bx', 'canvasRows', 'cflBlock', 'channelScale', 'ctDone', 'dcHeight', 'dcWidth', 'decodeAll',
  'decodeExtraLF', 'decodeGlobal', 'decodeGroup', 'decodePCS', 'deferBottom', 'deferConstantData', 'deferConstantFill',
  'deferTop', 'directGroup', 'dirty', 'distanceMultiplier', 'divide', 'doubles', 'encodePCS',
  'encodedColorChannels', 'encodedHeight', 'encodedWidth', 'epoch', 'execute', 'extraData', 'extraInit', 'extraOut',
  'extraUpsampling', 'factor', 'fastLimit', 'filterSigma', 'filtersApplied', 'finishBand', 'flatCache', 'flatNodeAt',
  'fromModel', 'fromPCS', 'globalTree', 'grayAll', 'grayD50', 'grayFromY', 'gridCols', 'heights', 'hlgInverse',
  'hlgOotf', 'hs', 'iccGamma', 'imageHeader', 'ink', 'inverseModularTransforms', 'io', 'iters', 'jpegUpsampling',
  'lastPass', 'leafAt', 'len', 'lfB', 'lfDequant', 'lfGroup', 'lfGroupsX', 'lfGroupsY', 'lfImage', 'lfOffsets',
  'lfOnly', 'lfReference', 'lfX', 'logAlphabet', 'lz', 'lzRun', 'maps', 'matrices', 'maxContexts', 'maxNodes',
  'maxSection', 'maxShift', 'maxValues', 'metaChannels', 'minShift', 'modularDirect', 'modularWork', 'needRgbaScratch',
  'noLZ77', 'nodeAt', 'numGroups', 'numLFGroups', 'onGroup', 'op', 'orderAddrs', 'orderOffsets', 'orderPassBytes',
  'ordersAt', 'paraInverse', 'parametersAt', 'pass0SigmaScale', 'pass2SigmaScale', 'pcs', 'pqInverse', 'qmScale',
  'quantMul', 'quantize', 'readFeatures', 'readHFGlobal', 'readICCColor', 'readLF', 'readModularTransforms',
  'readPassGroup', 'readerCount', 'reciprocalsAt', 'refsAt', 'reloc', 'renderGroup', 'renderRow', 'reserve',
  'restoration', 'rgba8', 'rgbaBytes', 'ring', 'rowPlanes', 'runSlices', 'sampledInverse', 'saveBeforeColorTransform',
  'scratchSets', 'segmented', 'segments', 'setDirectGroup', 'sharpLut', 'sigmaBot', 'sigmaBotRow', 'sigmaForModular',
  'sigmaTop', 'sigmaTopRow', 'singleZero', 'skipAdaptiveLFSmoothing', 'sliceHeight', 'special', 'srgb8Built',
  'srgb8Table', 'srgbInverse', 'stages', 'streamIndex', 'subHeld', 'subRows', 'subsampled', 'tablesBuilt', 'tested',
  'tightSigma', 'toModel', 'toPCS', 'token', 'useLFFrame', 'vector3', 'vs', 'wantExtra', 'weightedAt', 'xFromY',
  'xQmScale', 'xybForward', 'xybInverse', 'xybNative', 'xybUnscale',
  'typedExtras',
  'extraRegion',
  'ownProfile', 'riffDimensions',
  'aliasTable', 'aliasStride', 'flatEntry', 'flatAt', 'mod', 'constsF32',
  'inputScope', 'refers',
  'trimming',
  'arenaHandle', '_b', '_v', 'tmp',
  'smallPics',
  'jpegRecomp',
  'sentWasm',
  'commandAt', 'commandEnd', 'dataAt', 'pendingAt', 'previousSize', 'previousStart', 'shuffled', 'word',
  'verifyLook',
  'ensureHistory',
  'parallelHeld',
  'arenaBytes', 'asymC0', 'asymStrength', 'cached', 'cachedMask', 'cachedP1', 'cells2', 'colCount',
  'colStep', 'd1', 'dirtyEnd', 'distorted', 'distortedBytes', 'distortedRgba', 'edgeTerms', 'freqSlots', 'fused',
  'gaussian', 'keepMasks', 'kernelModule', 'lastTransform', 'linearInput', 'lms', 'load0', 'matchBug', 'maximumPages',
  'n2', 'numBands', 'own0', 'own1', 'place', 'places', 'planesEnd', 'poolTiles', 'q0', 'qEnd', 'qPerCh', 'qSc',
  'refMaskM0', 'referenceRgba', 'resident', 'residentBytes', 'rowBytes', 'rowU16', 'rowsAt',
  'rowsAt2', 'scratch0', 'scratch1', 'side', 'sm', 'smA0', 'smCap', 'smH', 'smRow', 'smSpan', 'sums0', 'sums1',
  'sums2', 'tCols', 'tCols2', 'tRows', 'tRows2', 'taps', 'termBytes', 'tileJods', 'toLook', 'under',
];

const FIXED_SEED_COUNT = 309;
const SEED_LEAD = 'etaoinshrdlucmfwypvbgkqjxzETAOINSHRDLUCMFWYPVBGKQJXZ$_';
const SEED_TAIL = SEED_LEAD + '0123456789';
const DISJOINT_LEAD = 'etnraoiscldupmfghbvywkxjqz_$';
const DISJOINT_LEAD3 = 'etnraoiscldupmfghbvywkxjqz';
const DISJOINT_DIGITS = '0123456789';
const SKIP_DIGIT_SEEDS = new Set([
  '$1', '$2', '$3', '$4', '$5', '$6', '$7', '$8', '$9',
  'w0', 'w9',
  'b0', 'b1', 'b2', 'c0', 'c3', 'd1', 'e7', 'f1', 'g0', 'g1',
  'h0', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'i0', 'i1', 'i2', 'i3', 'i8',
  'k0', 'k1', 'k2', 'k3', 'k4', 'l1', 'n1', 'n2', 'o0', 'o1', 'o2',
  'p0', 'p1', 'p2', 'p3', 'p4', 'q0', 'r1', 'r2', 's1', 's2',
  't0', 't1', 't2', 't3', 't5', 't7', 't9', 'u2', 'u3', 'u5', 'u7', 'u8', 'u9',
  'v6', 'v8', 'w1', 'w2', 'x0', 'x1', 'x2', 'y0', 'y1', 'y2',
  'c84', 'd50', 'd65', 'f16', 'f32', 'f64', 'i32', 'i64',
  'm11', 'm12', 'm13', 'm14', 'm21', 'm22', 'm23', 'm24', 'm31', 'm32', 'm33', 'm34', 'm41', 'm42', 'm43', 'm44',
  'u16', 'u32', 'u64',
  'h00',
]);
export function crossingSeedEntries() {
  const out = [];
  const used = new Set();
  const fixedCount = Math.min(FIXED_SEED_COUNT, MODULE_CROSSING_SEEDED.length);
  for (let i = 0; i < fixedCount; i++) {
    const code = SEED_LEAD[Math.floor(i / SEED_TAIL.length) % SEED_LEAD.length] + SEED_TAIL[i % SEED_TAIL.length];
    out.push([MODULE_CROSSING_SEEDED[i], code]);
    used.add(code);
  }
  const extra = MODULE_CROSSING_SEEDED.length - fixedCount;
  if (extra > 0) {
    const pool = [];
    for (let d = 0; d < DISJOINT_DIGITS.length && pool.length < extra; d++) {
      for (let l = 0; l < DISJOINT_LEAD.length && pool.length < extra; l++) {
        const code = DISJOINT_LEAD[l] + DISJOINT_DIGITS[d];
        if (!used.has(code) && !SKIP_DIGIT_SEEDS.has(code)) pool.push(code);
      }
    }
    for (let d1 = 0; d1 < DISJOINT_DIGITS.length && pool.length < extra; d1++) {
      for (let d2 = 0; d2 < DISJOINT_DIGITS.length && pool.length < extra; d2++) {
        for (let l = 0; l < DISJOINT_LEAD3.length && pool.length < extra; l++) {
          const code = DISJOINT_LEAD3[l] + DISJOINT_DIGITS[d1] + DISJOINT_DIGITS[d2];
          if (!used.has(code) && !SKIP_DIGIT_SEEDS.has(code)) pool.push(code);
        }
      }
    }
    if (extra > pool.length) throw new Error('MODULE_CROSSING_SEEDED exceeds disjoint digit seed pool');
    for (let i = 0; i < extra; i++) out.push([MODULE_CROSSING_SEEDED[fixedCount + i], pool[i]]);
  }
  return out;
}

const ALL_CAPS = /^[A-Z][A-Z0-9_]*$/;
const STRING_NAME = /^[A-Za-z_$][\w$]*$/;
function astAllCaps(raw) {
  const out = new Set();
  for (let c = 65; c <= 90; c++) out.add(String.fromCharCode(c));
  let ast;
  try {
    ast = acorn.parse(raw.replace(/^#![^\n]*\n/, ''), {ecmaVersion: 'latest', sourceType: 'module'});
  } catch {
    for (const [name] of raw.matchAll(/\b[A-Z][A-Z0-9_]*\b/g)) out.add(name);
    return out;
  }
  const declared = new Set();
  const bind = pat => {
    if (!pat) return;
    if (pat.type === 'Identifier') declared.add(pat.name);
    else if (pat.type === 'ObjectPattern') for (const p of pat.properties) bind(p.type === 'RestElement' ? p.argument : p.value);
    else if (pat.type === 'ArrayPattern') for (const e of pat.elements) bind(e);
    else if (pat.type === 'AssignmentPattern') bind(pat.left);
    else if (pat.type === 'RestElement') bind(pat.argument);
  };
  const scanDecl = node => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const x of node) scanDecl(x); return; }
    if (node.type === 'ImportSpecifier' || node.type === 'ImportDefaultSpecifier' || node.type === 'ImportNamespaceSpecifier') bind(node.local);
    else if (node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression' || node.type === 'ArrowFunctionExpression') {
      if (node.id) bind(node.id);
      for (const p of node.params) bind(p);
    } else if (node.type === 'ClassDeclaration' || node.type === 'ClassExpression') {
      if (node.id) bind(node.id);
    } else if (node.type === 'VariableDeclarator') bind(node.id);
    else if (node.type === 'CatchClause' && node.param) bind(node.param);
    for (const k of Object.keys(node)) if (k !== 'loc' && k !== 'start' && k !== 'end') { const v = node[k]; if (v && typeof v === 'object') scanDecl(v); }
  };
  scanDecl(ast);
  const walk = (node, parent, key) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const x of node) walk(x, parent, key); return; }
    if (node.type === 'Literal' && typeof node.value === 'string' && node.value.length <= 256 && STRING_NAME.test(node.value)) out.add(node.value);
    else if (node.type === 'TemplateLiteral' && !node.expressions.length && STRING_NAME.test(node.quasis[0]?.value?.cooked ?? '')) out.add(node.quasis[0].value.cooked);
    if (node.type === 'MemberExpression' && !node.computed && node.property?.type === 'Identifier' && ALL_CAPS.test(node.property.name)) out.add(node.property.name);
    else if ((node.type === 'Property' || node.type === 'MethodDefinition' || node.type === 'PropertyDefinition') && parent?.type !== 'ObjectPattern' && !node.computed && node.key?.type === 'Identifier' && ALL_CAPS.test(node.key.name)) out.add(node.key.name);
    else if (node.type === 'ExportSpecifier' && node.exported?.type === 'Identifier' && ALL_CAPS.test(node.exported.name)) out.add(node.exported.name);
    else if (node.type === 'Identifier' && ALL_CAPS.test(node.name) && !declared.has(node.name)) {
      const isLabel = (parent?.type === 'LabeledStatement' || parent?.type === 'BreakStatement' || parent?.type === 'ContinueStatement') && key === 'label';
      if (!isLabel) out.add(node.name);
    }
    for (const k of Object.keys(node)) if (k !== 'loc' && k !== 'start' && k !== 'end') { const v = node[k]; if (v && typeof v === 'object') walk(v, node, k); }
  };
  walk(ast, null, null);
  return out;
}

export function scriptReserved(raw) {
  const out = new Set(), parts = [];
  let plainStart = 0;
  for (let i = 0, n = raw.length; i < n;) {
    const q = raw.charCodeAt(i);
    if (q === 34 || q === 39 || q === 96) {
      if (i > plainStart) parts.push(raw.slice(plainStart, i));
      const start = i++;
      while (i < n && raw.charCodeAt(i) !== q) i += raw.charCodeAt(i) === 92 ? 2 : 1;
      if (i < n) i++;
      parts.push(i - start > 256 ? '""' : raw.slice(start, i));
      plainStart = i;
    } else i++;
  }
  if (plainStart < raw.length) parts.push(raw.slice(plainStart));
  const text = parts.join('');
  for (const [, name] of text.matchAll(/["'`]([A-Za-z_$][\w$]*)["'`]/g)) out.add(name);
  for (const [name] of text.matchAll(/\b__[\w$]+/g)) out.add(name);
  for (const name of astAllCaps(raw)) out.add(name);
  return out;
}

export function staticReservedProperties(repo) {
  if (!existsSync(PLATFORM)) throw new Error('jxl-platform-names.txt is missing: run --platform-names.');
  const platform = readFileSync(PLATFORM, 'utf8').split('\n').filter(Boolean);
  const reserved = new Set([...platform, ...FOREIGN, ...COMMAND_CROSSING]);
  const codec = join(resolve(repo), 'images/jxl');
  for (const file of [...files(codec, path => /\.d\.m?ts$/.test(path)), join(codec, 'v7/api-surface.json')])
    for (const [name] of (file.endsWith('.json') ? readFileSync(file, 'utf8') : code(readFileSync(file, 'utf8'))).matchAll(NAME)) reserved.add(name);
  return [...reserved].sort();
}

const wasmFileCache = new Map();
export async function wasmNamesFor(codec, onlyFiles = null) {
  const all = readdirSync(codec).filter(name => name.endsWith('-bytes.mjs')).map(name => join(codec, name));
  const list = onlyFiles ? all.filter(f => onlyFiles.has(f)) : all;
  if (!list.length) return [];
  const {wasmBytes} = await import(pathToFileURL(join(codec, 'wasm-text.mjs')).href);
  const out = new Set();
  for (const file of list) {
    if (!wasmFileCache.has(file)) {
      const names = new Set();
      for (const value of Object.values(await import(pathToFileURL(file).href))) {
        if (typeof value !== 'string' || value.length < 8) continue;
        const bytes = wasmBytes(value);
        if (bytes[0] === 0 && bytes[1] === 0x61 && bytes[2] === 0x73 && bytes[3] === 0x6d) wasmNames(bytes, names);
      }
      wasmFileCache.set(file, [...names]);
    }
    for (const name of wasmFileCache.get(file)) out.add(name);
  }
  return [...out].sort();
}

export async function reservedProperties(repo, scripts = [], {onlyFiles = null} = {}) {
  const reserved = new Set(staticReservedProperties(repo));
  const codec = join(resolve(repo), 'images/jxl');
  for (const name of runtimeNames(codec, onlyFiles)) reserved.add(name);
  for (const name of await wasmNamesFor(codec, onlyFiles)) reserved.add(name);
  for (const raw of scripts) for (const name of scriptReserved(raw)) reserved.add(name);
  return [...reserved].sort();
}

function astProperties(raw, isModule) {
  const stripped = raw.startsWith('#!') ? raw.replace(/^#![^\n]*\n/, '') : raw;
  const ast = isModule ? parseModuleAst(stripped) : acorn.parse(stripped, {ecmaVersion: 'latest', sourceType: 'script'});
  const out = new Set();
  const walk = node => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'MemberExpression' && !node.computed && node.property?.type === 'Identifier') out.add(node.property.name);
    else if ((node.type === 'Property' || node.type === 'MethodDefinition' || node.type === 'PropertyDefinition') && !node.computed && node.key?.type === 'Identifier') out.add(node.key.name);
    for (const key of Object.keys(node)) {
      if (key === 'loc' || key === 'start' || key === 'end') continue;
      const value = node[key];
      if (Array.isArray(value)) for (const item of value) walk(item);
      else if (value && typeof value === 'object' && value.type) walk(value);
    }
  };
  walk(ast);
  return out;
}

export function verifyCrossingNames(sourcesByFile, baseReserved, scriptResByFile, extraSeeded = new Set()) {
  const base = new Set(baseReserved), crossRes = new Set(MODULE_CROSSING_RESERVED), crossSeed = new Set(MODULE_CROSSING_SEEDED);
  const badBase = MODULE_CROSSING_SEEDED.filter(name => base.has(name) || crossRes.has(name));
  if (badBase.length) throw new Error('MODULE_CROSSING_SEEDED overlaps base or reserved names: ' + badBase.join(', '));
  const allSeedEntries = crossingSeedEntries();
  const extraSeedTargets = new Set(allSeedEntries.slice(FIXED_SEED_COUNT).map(([, code]) => code));
  const badTargets = [...extraSeedTargets].filter(code => base.has(code) || crossRes.has(code) || crossSeed.has(code));
  if (badTargets.length) throw new Error('Crossing seed codes overlap reserved/crossing names: ' + badTargets.join(', '));
  const collisions = [], targetCollisions = [];
  for (const [file, res] of scriptResByFile) {
    if (/^cli/.test(file)) continue;
    for (const name of res) {
      if (crossSeed.has(name)) collisions.push(`${name} (${file})`);
      if (extraSeedTargets.has(name)) targetCollisions.push(`${name} (${file} reserved)`);
    }
  }
  if (collisions.length) throw new Error('MODULE_CROSSING_SEEDED name appears as reserved/runtime/string (move to MODULE_CROSSING_RESERVED): ' + [...new Set(collisions)].sort().join(', '));
  const propsByFile = new Map();
  for (const [file, raw] of sourcesByFile) {
    if (/^cli/.test(file)) continue;
    const props = astProperties(raw, file.endsWith('.mjs'));
    for (const name of props) if (extraSeedTargets.has(name)) targetCollisions.push(`${name} (${file} prop)`);
    propsByFile.set(file, new Set([...props].filter(name => !base.has(name))));
  }
  if (targetCollisions.length) throw new Error('Crossing seed code collides with script property/reserved name (add to SKIP_DIGIT_SEEDS): ' + [...new Set(targetCollisions)].sort().join(', '));
  const missing = new Set(), missingStringCross = new Set();
  const checkPair = (a, b, strOnly = false) => {
    const pa = propsByFile.get(a), pb = propsByFile.get(b), sa = scriptResByFile.get(a), sb = scriptResByFile.get(b);
    if (!pa || !pb) return;
    if (!strOnly) for (const name of pa) if (pb.has(name) && !crossRes.has(name) && !crossSeed.has(name) && !extraSeeded.has(name) && !(sa?.has(name) && sb?.has(name))) missing.add(`${name} (${a} <-> ${b})`);
    if (sb) for (const name of pa) if (sb.has(name) && !sa?.has(name) && !crossRes.has(name)) missingStringCross.add(`${name} (${a} prop <-> ${b} res)`);
    if (sa) for (const name of pb) if (sa.has(name) && !sb?.has(name) && !crossRes.has(name)) missingStringCross.add(`${name} (${b} prop <-> ${a} res)`);
  };
  for (const file of propsByFile.keys()) if (file.endsWith('.browser.mjs')) checkPair(file, file.replace('.browser.mjs', '.mjs'));
  checkPair('polyfill.mjs', 'decode.mjs');
  for (const f of ['rapier.mjs', 'max.mjs', 'upload.mjs', 'animation.mjs', 'format.mjs', 'capture-complete.mjs']) checkPair('helpers.mjs', f);
  checkPair('capture-groups.mjs', 'capture-complete.mjs');
  for (const d of ['decode.mjs', 'decode.node.mjs', 'jpeg.mjs', 'jpeg.node.mjs']) checkPair('verify.mjs', d);
  for (const r of ['resumable.mjs', 'resumable.node.mjs']) {
    for (const v of ['max.mjs', 'upload.mjs', 'capture.mjs', 'capture-complete.mjs', 'jpeg.mjs', 'jpeg.node.mjs', 'decode.mjs', 'decode.node.mjs', 'verify.mjs', 'metadata.mjs', 'metadata.node.mjs', 'serve.mjs', 'serve.node.mjs', 'animation.mjs', 'format.mjs'])
      checkPair(r, v);
    checkPair(r, 'verify.node.mjs', true);
  }
  if (missing.size || missingStringCross.size) {
    const crossingContract = {missing: [...missing].sort(), missingStringCross: [...missingStringCross].sort()};
    const sections = [];
    if (missing.size) sections.push('Unlisted cross-file property names (add to MODULE_CROSSING_SEEDED or MODULE_CROSSING_RESERVED):\n' + crossingContract.missing.join('\n'));
    if (missingStringCross.size) sections.push('Unlisted reserved-to-property cross-file names (add to MODULE_CROSSING_RESERVED):\n' + crossingContract.missingStringCross.join('\n'));
    throw Object.assign(new Error(sections.join('\n')), {crossingContract});
  }
  return propsByFile;
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv[2] === '--platform-names') {
  const names = new Set();
  for (const path of process.argv.slice(3)) for (const file of files(resolve(path), p => /\.d\.ts$/.test(p)))
    for (const [, name] of readFileSync(file, 'utf8').matchAll(MEMBER)) names.add(name);
  writeFileSync(PLATFORM, [...names].sort().join('\n') + '\n');
  console.log(`${names.size} names in ${PLATFORM}`);
}

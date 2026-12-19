// SPDX-License-Identifier: AGPL-3.0-only
import acorn from '../agent/vendor/acorn.mjs';
let foldPath = '';
const missing = (from, kind) => { throw new Error(`jxl-fold-reached: a fold's text is gone from ${foldPath} (${kind}): ${JSON.stringify(from.slice(0, 80))}`); };
const sub = (text, from, to) => {
  const at = text.indexOf(from);
  if (at < 0) return missing(from, 'sub');
  if (process.env.JXL_FOLD_STRICT && text.indexOf(from, at + 1) >= 0) {
    const words = `a fold's text occurs more than once in ${foldPath}: ${JSON.stringify(from.slice(0, 80))}`;
    if (process.env.JXL_FOLD_STRICT !== 'list') throw new Error('jxl-fold-reached: ' + words);
    const lines = []; for (let i = at; i >= 0; i = text.indexOf(from, i + 1)) lines.push(text.slice(0, i).split('\n').length);
    console.error('FOLD-STRICT ' + JSON.stringify({path: foldPath, from: from.slice(0, 160), lines}));
  }
  return text.replace(from, to);
};
const subAll = (text, from, to) => text.includes(from) ? text.replaceAll(from, to) : missing(from, 'subAll');

export function foldReached(path, text, entry = '') {
  foldPath = path;
  const out = foldBase(path, text);
  const entryCut = /^max(\.|$)/.test(entry) ? out : foldTenOnlyImports(path, out);
  const jpegCut = /^(jpeg|verify\.node)(\.|$)/.test(entry) ? foldJpegOnly(path, entryCut) : entryCut;
  const verifyCut = /^verify(\.|$)/.test(entry) ? foldVerifyOnly(path, jpegCut, entry) : jpegCut;
  const capPhotoCut = /^capture-(photo|complete)(\.|$)/.test(entry) ? foldCapturePhotoOnly(path, verifyCut) : verifyCut;
  const noFitCut = /^(rapier|animation|format|capture-(photo|complete))(\.|$)/.test(entry) ? foldNoFitOnly(path, capPhotoCut) : capPhotoCut;
  const serveCut = /^serve(\.|$)/.test(entry) ? foldServeOnly(path, noFitCut) : noFitCut;
  const leanCut = /^capture(\.precompiled)?$/.test(entry) ? foldCaptureLeanOnly(path, serveCut) : serveCut;
  const hdrCut = entry === 'hdr' ? foldHdrOnly(path, leanCut) : leanCut;
  const resCut = /^resumable(\.|$)/.test(entry) ? foldResumableOnly(path, hdrCut) : hdrCut;
  const vnodeCut = entry === 'verify.node' ? foldVerifyNodeOnly(path, resCut) : resCut;
  const decodeCut = /^(decode|polyfill)(\.|$)/.test(entry) ? foldDecodeOnly(path, vnodeCut) : vnodeCut;
  const metaCut = /^metadata(\.|$)/.test(entry) ? foldMetadataOnly(path, decodeCut) : decodeCut;
  const uploadCut = /^upload(\.|$)/.test(entry) ? foldUploadOnly(path, metaCut) : metaCut;
  const journalCut = /^(rapier|animation|format)(\.|$)/.test(entry) ? foldUnsteppedJournal(path, uploadCut) : uploadCut;
  const rapierCut = /^rapier(\.|$)/.test(entry) ? foldRapierOnly(path, journalCut) : journalCut;
  const maxCut = /^max(\.precompiled)?$/.test(entry) ? foldMaxOnly(path, rapierCut) : rapierCut;
  const animCut = /^animation(\.precompiled)?$/.test(entry) ? foldAnimationOnly(path, maxCut) : maxCut;
  const formatCut = /^format(\.|$)/.test(entry) ? foldFormatOnly(path, animCut, entry) : animCut;
  const browserCut = /\.browser$/.test(entry) ? foldBrowserOnly(path, formatCut, entry) : formatCut;
  const cliCut = /^cli($|-)/.test(entry) ? foldCliOnly(path, browserCut, entry) : browserCut;
  const nodeCut = /\.node$|^helpers$/.test(entry) ? foldNodeOnly(path, cliCut, entry) : cliCut;
  return /^(rapier|max|upload|capture|capture-complete|animation|format)(\.(precompiled|edge-light|workerd))?$/.test(entry)
    ? foldEncoderNoButteraugli(path, nodeCut) : nodeCut;
}

function foldEncoderNoButteraugli(_path, text) {
  return text
    .replaceAll("if (want.butteraugli === true) throw fault('JXL_INTERNAL', 'photo-measure:butteraugli');", '')
    .replaceAll(', butteraugli: false', '')
    .replaceAll('want?.butteraugli !== false', 'false')
    .replaceAll(' || want.butteraugli', '')
    .replaceAll(' || want?.butteraugli', '')
    .replaceAll(' && !want.butteraugli', '')
    .replaceAll("want.butteraugli ? 'butteraugli' : ", '');
}

function foldMetadataOnly(path, text) {
  if (path.endsWith('/brotli-compress.mjs')) {
    return sub(text, "import {jpegKernels} from './jpeg-kernels.mjs';", 'const jpegKernels = () => null;');
  }
  return text;
}

function foldJpegOnly(path, text) {
  if (path.endsWith('/entropy.mjs')) {
    return sub(text,
      "  merge(other) {\n    const hasOtherRow = typeof other.rowAt === 'function', oSlab = hasOtherRow ? other.rowSlab() : other.small;\n    for (let ctx = 0; ctx < this.contexts; ctx++) {\n      const tot = other.totals[ctx];\n      if (!tot) continue;\n      this.totals[ctx] += tot;\n      const oOff = hasOtherRow ? other.rowAt(ctx) : ctx * 64;\n      if (oOff >= 0) {\n        let any = false;\n        for (let v = 0; v < 64; v++) if (oSlab[oOff + v]) { any = true; break; }\n        if (any) {\n          const base = this.ensureRow(ctx), slab = this.rowSlab();\n          for (let v = 0; v < 64; v++) slab[base + v] += oSlab[oOff + v];\n        }\n      }\n      const oLarge = typeof other.largeAt === 'function' ? other.largeAt(ctx) : other.large[ctx];\n      if (oLarge) {\n        const map = this.ensureLarge(ctx);\n        for (const [v, n] of oLarge) map.set(v, (map.get(v) || 0) + n);\n      }\n    }\n  }\n",
      '');
  }
  if (path.endsWith('/vardct-header.mjs')) {
    return sub(text,
      '  const {isFirstFrame = true, isLastFrame = true, crop = null, saveAsReference = 0, imageWidth, imageHeight,\n    alphaChannel = Boolean(alpha), mask = false, patches = null} = jpeg.placement ?? {};',
      '  const isFirstFrame = true, isLastFrame = true, crop = null, saveAsReference = 0, imageWidth = undefined, imageHeight = undefined, alphaChannel = false, mask = false, patches = null;');
  }
  if (path.endsWith('/vardct.mjs')) {
    let next = sub(text,
      "import {writeQuantParams, photoDCT8Table} from './quantization-params.mjs';",
      'const writeQuantParams = () => {}, photoDCT8Table = () => null;');
    next = sub(next, "import {offloading} from './offload.mjs';", 'const offloading = () => false;');
    next = sub(next,
      '  const {width, height, components, alpha, auxiliary, xyb, strategyData, splineBits, useDCFrame, authoredOrderPasses} = jpeg, grey = components.length === 1;',
      '  const {width, height, components, authoredOrderPasses} = jpeg, alpha = null, auxiliary = null, xyb = false, strategyData = null, splineBits = null, useDCFrame = false, grey = components.length === 1;');
    next = sub(next,
      '  const {isFirstFrame = true, isLastFrame = true, crop = null, saveAsReference = 0, imageWidth, imageHeight,\n    alphaChannel = Boolean(alpha), mask = false, patches = null} = jpeg.placement ?? {};',
      '  const isFirstFrame = true, isLastFrame = true, crop = null, saveAsReference = 0, imageWidth = undefined, imageHeight = undefined, alphaChannel = false, mask = false, patches = null;');
    next = sub(next, '  if (plan.lfGroup !== undefined) {', '  if (false) {');
    next = sub(next, '  if (!CAPTURE_PHOTO && plan.countGroups) {', '  if (false) {');
    next = sub(next,
      "  const skipCount = !(typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) && !!(plan.chosenDesign && plan.writeGroups);",
      '  const skipCount = false;');
    next = sub(next,
      "  const skipPricedCount = skipCount || !!(plan.chosenDesign && shared?.blockCounts && !progression);",
      '  const skipPricedCount = false;');
    next = sub(next,
      "  const remote = !(typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) && (plan.splitGroups && ((typeof __RAPIER_JXL_UPLOAD__ === 'undefined' || __RAPIER_JXL_UPLOAD__ !== true) ? strategyData : null) || plan.remoteDesigns) && list.length > 1 && counts.length === 1 && !plan.fast",
      '  const remote = false && (plan.splitGroups || plan.remoteDesigns)');
    next = sub(next,
      '    dcHit = plan.chosenDesign ? plan.chosenDesign : dcOrderMap.get(dcKey) ?? null;',
      '    dcHit = dcOrderMap.get(dcKey) ?? null;');
    next = sub(next,
      '  } else if (dcCache && plan.chosenDesign) dcHit = plan.chosenDesign;',
      '  }');
    next = sub(next,
      "  if (plan.designOnly) {",
      '  if (false) {');
    next = sub(next, '  if (!cachedAC && plan.acGroupWriters) {', '  if (false) {');
    next = sub(next, '  if (!CAPTURE_PHOTO && plan.writeGroups) {', '  if (false) {');
    next = sub(next,
      "  const sampleCosts = !(typeof __RAPIER_JXL_UPLOAD__ !== 'undefined' && __RAPIER_JXL_UPLOAD__ === true) && single && jpeg.seedSampleCosts;",
      '  const sampleCosts = null;');
    next = sub(next, '  if (plan.estimate && codings.every(coding => coding.payloadBits !== undefined))', '  if (false)');
    next = sub(next, '  const boundedGroups = !jpeg.band &&', '  const boundedGroups = false && !jpeg.band &&');
    return next;
  }
  return text;
}

function foldNodeOnly(path, text, entry) {
  if (entry === 'serve.node' && path.endsWith('/v7/serve.mjs')) {
    let next = sub(text, "import {sha256Start, sha256Update, sha256Finish} from '../sha256.mjs';\n", '');
    return sub(next, "  if (!globalThis.crypto?.subtle) return sha256Finish(sha256Update(sha256Start(), data)).slice(0, 32);\n", '');
  }
  if ((entry === 'decode.node' || entry === 'helpers') && path.endsWith('/v7/worker-start.mjs')) {
    return sub(text, "export function startWorker(file) {\n  const url = file.url?.();\n  if (!url || !elsewhere(url)) return file.worker();\n  const source = URL.createObjectURL(new Blob([program(url.href)], {type: 'text/javascript'})), done = () => URL.revokeObjectURL(source);\n  let worker;\n  try { worker = new Worker(source, {type: 'module', ...file.role && {name: file.role}}); } catch (error) { done(); throw error; }\n  const terminate = worker.terminate;\n  worker.addEventListener('message', done, {once: true});\n  worker.addEventListener('error', done, {once: true});\n  worker.terminate = function () { done(); return terminate.call(this); };\n  return worker;\n}", 'export function startWorker(file) { return file.worker(); }');
  }
  if (entry === 'helpers' && path.endsWith('/helper-pool.mjs')) {
    return sub(text, "function e8HostCap(pixels, perHelper) {\n  if (pixels < 4194304 || !(perHelper > 0)) return Infinity;\n  let isNode = false;\n  if (typeof EdgeRuntime !== 'string') try { isNode = !!globalThis.process?.versions?.node; } catch {}\n  if (!isNode) {\n    const devGiB = Number.isFinite(globalThis.navigator?.deviceMemory) && globalThis.navigator.deviceMemory > 0 ? globalThis.navigator.deviceMemory : 8;\n    const cageBudget = Math.min(devGiB * 0.26, 2.0) * 1073741824;\n    return Math.max(1, Math.floor(cageBudget / perHelper));\n  }\n  let total = 0;\n  try { total = nodeBuiltin('node:os')?.totalmem?.() || 0; } catch {}\n  if (!(total > 0)) return Infinity;\n  return Math.max(1, Math.floor(Math.min(total * 0.35, 2.75 * 1073741824) / perHelper));\n}", "function e8HostCap(pixels, perHelper) { if (pixels < 4194304 || !(perHelper > 0)) return Infinity; let total = 0; try { total = nodeBuiltin('node:os')?.totalmem?.() || 0; } catch {} return total > 0 ? Math.max(1, Math.floor(Math.min(total * 0.35, 2.75 * 1073741824) / perHelper)) : Infinity; }");
  }
  return text;
}

function foldCliOnly(path, text, entry) {
  if (entry === 'cli' && path.endsWith('/look-scale-data.mjs')) {
    let next = sub(text,
      '  source: {"scale":"9d53d9aad22759630ab2054cebbfb58dcc62cbd82df5879041032dbb92752de7","residuals":"8e8e8d393914ab9541385a388d871040cb62f001a8d3482b8712c8b95bb03719","empty":[]},',
      '  source: {"scale":"9d53d9aad22759630ab2054cebbfb58dcc62cbd82df5879041032dbb92752de7"},');
    next = sub(next,
      '  knots: [[8.554592457719263,52.861199325],[8.752688163846813,59.026523275],[8.79728356288785,60.56697968500001],[8.863947841947857,62.717870965],[8.928139574007869,64.817456795],[8.98913555812406,66.69645169],[9.07559275875633,68.95193511],[9.273952288262082,74.03065663],[9.463740036161703,78.98458758000001],[9.592961455237932,82.28456064],[9.669668049759215,84.132846075],[9.735003417513427,85.82950024499999],[9.771282966574931,86.85],[9.806770682061607,87.88],[9.840675564766668,88.9],[9.87286460327214,89.93],[9.901573450007394,90.95],[9.92787219160134,91.98],[9.948760726551143,93],[10,100]],\n',
      '');
    return sub(next,
      '  residuals: {"rebuild":[0.6225050409014387,0],"floor":[4.8767822615166185,0],"vuln":[4.06042736100012,1.5011595783933265],"large":[4.8767822615166185,0],"hard":[1.1016148322159776,0.10714285714285707],"region":[8.865206929345314,0],"wide":[0.22681839203112872,0],"mosaic":[5.383108747556898,0],"slope":[0,1.1199945216188425]},\n',
      '');
  }
  if (entry === 'cli' && path.endsWith('/v7/result-record.mjs')) {
    let next = sub(text, "function dimensionsOf(bytes, reference, options) {\n  if (options.transform) return {width: options.transform.width, height: options.transform.height};\n  if (Number.isSafeInteger(reference?.width) && Number.isSafeInteger(reference?.height)) return displaySize(reference);\n  // JPEG SOF/Exif geometry needs no pixel decoder.\n  if (jpegDisplay && options.format === 'jpeg' && bytes) return jpegDisplay(bytes, PIXELS);\n  const original = reference instanceof Uint8Array ? reference : null;\n  if (jpegDisplay && isJPEG(original)) return jpegDisplay(original, PIXELS);\n  throw fail('JXL_INTERNAL', 'result-record:image-1');\n}", 'function dimensionsOf(_bytes, reference, options) { return options.transform ? {width: options.transform.width, height: options.transform.height} : displaySize(reference); }');
    next = sub(next, "  const source = (typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__) || (typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) ? null : sourceOf(options.source);", '  const source = null;');
    next = sub(next, "  if (settings.lexer !== undefined && (typeof settings.lexer !== 'string' || !settings.lexer.length))\n    throw fail('JXL_INTERNAL', 'result-record:lexer');\n", '');
    next = sub(next, '  const output = options.owned ? bytes : copyBytes(bytes);', '  const output = bytes;');
    return sub(next, "    ...(reason && {reason}), ...(settings.otherDecoders && {otherDecoders: settings.otherDecoders}),\n    ...(settings.timing && {timing: settings.timing}), ...(settings.textMarks && {textMarks: settings.textMarks}),\n    ...(settings.unproved && {unproved: settings.unproved.map(entry => ({...entry}))}),\n    ...(typeof settings.usedWebGPU === 'boolean' && {usedWebGPU: settings.usedWebGPU}),\n    ...(typeof settings.lexer === 'string' && {lexer: settings.lexer})};", '    ...(reason && {reason})};');
  }
  if (entry === 'cli' && path.endsWith('/v7/result.mjs')) {
    let next = sub(text,
      "      return {metric: measurement.metric, domain: 'predicted', floor: measurement.floor,\n        ...(unified && {scale: measurement.scale}), ...(measurement.view && {view: measurement.view})};",
      "      return {metric: measurement.metric, domain: 'predicted', floor: measurement.floor, ...(unified && {scale: measurement.scale})};");
    next = sub(next, "    if (measurement.view !== undefined) { if (measurement.view !== 'pu21' && measurement.view !== 'without-noise') throw fail('JXL_INTERNAL', \"result:measurement-view\"); out.view = measurement.view; }\n", '');
    next = sub(next, '    if (measurement.region !== undefined) {', '    if (false) {');
    return sub(next, "  for (const metric of ['ssimulacra2']) {", "  if (false) for (const metric of ['ssimulacra2']) {");
  }
  if (entry.startsWith('cli-') && path.endsWith('/v7/project-edits.mjs')) {
    let next = text;
    if (entry !== 'cli-emdash') {
      next = sub(next, '  if (!paths.length) { await beforeWrite?.(); return; }', '  if (!paths.length) return;');
      next = sub(next, '  await beforeWrite?.();\n', '');
    }
    if (entry !== 'cli-emdash' && entry !== 'cli-astro') {
      next = sub(next, '  await save(Boolean(install));\n  if (install) {', '  await save(false);\n  if (false) {');
    }
    const recLine = "const recordName = place => place === 'emdash' ? '.rapier-jxl-emdash.json' : place === 'wordpress' ? 'wp-content/plugins/jpegxl/.rapier-jxl-wordpress.json' : '.rapier-jxl-add.json';";
    const allowedAndPlace = "const ALLOWED = {\n  vite: [...vite, ...config('vite', EXTENSIONS)],\n  sveltekit: [...vite, ...config('vite', EXTENSIONS)],\n  nuxt: [...vite, ...config('nuxt', EXTENSIONS)],\n  webpack: [...core, 'package.json', 'rapier-jxl-webpack.mjs', 'rapier-jxl-webpack.d.mts', ...['webpack', 'rspack'].flatMap(n => config(n, EXTENSIONS))],\n  next: [...core, 'rapier-jxl-accept.mjs', 'rapier-jxl-next.mjs', 'rapier-jxl-next-proxy.mjs', 'rapier-jxl-next-loader.mjs', 'package.json', '.gitignore',\n    ...['', 'src/'].flatMap(dir => ['proxy', 'middleware'].flatMap(n => ['js', 'mjs', 'ts'].map(ext => dir + n + '.' + ext)))],\n  netlify: ['netlify.toml', 'package.json', ...['index.mjs', 'edge.mjs', 'manifest.yml', 'package.json', 'rapier-jxl-files.mjs', 'rapier-jxl-accept.mjs'].map(n => 'netlify/plugins/rapier-jxl/' + n)],\n  astro: [...config('astro', ['mjs', 'js', 'ts', 'mts', 'cjs', 'cts']), 'src/jxl/service.mjs', 'src/jxl/service-workers.mjs', 'src/jxl/index.mjs', 'src/jxl/options.mjs',\n    'package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock'],\n  payload: [...['', 'src/'].flatMap(d => config(d + 'payload', EXTENSIONS)),\n    ...['jxl/', 'src/jxl/'].flatMap(d => ['index.mjs', 'index.d.mts', 'picture.mjs', 'picture.d.mts', 'accept.mjs'].map(f => d + f)), ...PACKAGE_FILES],\n  void: ['package.json', 'routes/api/images/_jxl.mjs', 'routes/api/images/index.mjs', 'routes/api/images/[id].mjs', 'src/jxl-upload.mjs'],\n  workers: ['jxl-worker.mjs', 'jxl-space-saver.mjs', 'wrangler.json', 'wrangler.jsonc', 'wrangler.toml', 'package.json'],\n  emdash: ['astro.config.mjs', 'wrangler.json', 'wrangler.jsonc', ...PACKAGE_FILES],\n};\nfunction placeFiles(place, packaged) {\n  if (place !== 'wordpress') return ALLOWED[place] ?? [];\n  // WordPress packages can include supporting assets. Only the caller's packaged file names admit an undo entry.\n  if (!Array.isArray(packaged) || !packaged.length || packaged.some(file => typeof file !== 'string'\n    || /[\\\\\\x00-\\x1f\\x7f]/.test(file) || file === recordName(place)\n    || file.split('/').some(part => !part || part === '.' || part === '..')))\n    throw setup('The WordPress package does not describe safe plugin files');\n  return [...packaged];\n}";
    if (entry === 'cli-emdash') {
      next = sub(next, recLine, "const recordName = () => '.rapier-jxl-emdash.json';");
      next = sub(next, allowedAndPlace, "const placeFiles = () => ['astro.config.mjs', 'wrangler.json', 'wrangler.jsonc', ...PACKAGE_FILES];");
    } else if (entry === 'cli-astro') {
      next = sub(next, "import {PACKAGE_FILES} from './package-manager.mjs';\n", '');
      next = sub(next, recLine, "const recordName = () => '.rapier-jxl-add.json';");
      next = sub(next, allowedAndPlace, "const placeFiles = () => [...config('astro', ['mjs', 'js', 'ts', 'mts', 'cjs', 'cts']), 'src/jxl/service.mjs', 'src/jxl/service-workers.mjs', 'src/jxl/index.mjs', 'src/jxl/options.mjs', 'package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock'];");
    } else if (entry === 'cli-payload') {
      next = sub(next, recLine, "const recordName = () => '.rapier-jxl-add.json';");
      next = sub(next, allowedAndPlace, "const placeFiles = () => [...['', 'src/'].flatMap(d => config(d + 'payload', EXTENSIONS)), ...['jxl/', 'src/jxl/'].flatMap(d => ['index.mjs', 'index.d.mts', 'picture.mjs', 'picture.d.mts', 'accept.mjs'].map(f => d + f)), ...PACKAGE_FILES];");
    } else if (entry === 'cli-workers') {
      next = sub(next, "import {PACKAGE_FILES} from './package-manager.mjs';\n", '');
      next = sub(next, recLine, "const recordName = () => '.rapier-jxl-add.json';");
      next = sub(next, allowedAndPlace, "const placeFiles = () => ['jxl-worker.mjs', 'jxl-space-saver.mjs', 'wrangler.json', 'wrangler.jsonc', 'wrangler.toml', 'package.json'];");
    } else if (entry === 'cli-places') {
      next = sub(next, "import {PACKAGE_FILES} from './package-manager.mjs';\n", '');
      next = sub(next, recLine, "const recordName = () => 'wp-content/plugins/jpegxl/.rapier-jxl-wordpress.json';");
      next = sub(next, "const ALLOWED = {\n  vite: [...vite, ...config('vite', EXTENSIONS)],\n  sveltekit: [...vite, ...config('vite', EXTENSIONS)],\n  nuxt: [...vite, ...config('nuxt', EXTENSIONS)],\n  webpack: [...core, 'package.json', 'rapier-jxl-webpack.mjs', 'rapier-jxl-webpack.d.mts', ...['webpack', 'rspack'].flatMap(n => config(n, EXTENSIONS))],\n  next: [...core, 'rapier-jxl-accept.mjs', 'rapier-jxl-next.mjs', 'rapier-jxl-next-proxy.mjs', 'rapier-jxl-next-loader.mjs', 'package.json', '.gitignore',\n    ...['', 'src/'].flatMap(dir => ['proxy', 'middleware'].flatMap(n => ['js', 'mjs', 'ts'].map(ext => dir + n + '.' + ext)))],\n  netlify: ['netlify.toml', 'package.json', ...['index.mjs', 'edge.mjs', 'manifest.yml', 'package.json', 'rapier-jxl-files.mjs', 'rapier-jxl-accept.mjs'].map(n => 'netlify/plugins/rapier-jxl/' + n)],\n  astro: [...config('astro', ['mjs', 'js', 'ts', 'mts', 'cjs', 'cts']), 'src/jxl/service.mjs', 'src/jxl/service-workers.mjs', 'src/jxl/index.mjs', 'src/jxl/options.mjs',\n    'package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock'],\n  payload: [...['', 'src/'].flatMap(d => config(d + 'payload', EXTENSIONS)),\n    ...['jxl/', 'src/jxl/'].flatMap(d => ['index.mjs', 'index.d.mts', 'picture.mjs', 'picture.d.mts', 'accept.mjs'].map(f => d + f)), ...PACKAGE_FILES],\n  void: ['package.json', 'routes/api/images/_jxl.mjs', 'routes/api/images/index.mjs', 'routes/api/images/[id].mjs', 'src/jxl-upload.mjs'],\n  workers: ['jxl-worker.mjs', 'jxl-space-saver.mjs', 'wrangler.json', 'wrangler.jsonc', 'wrangler.toml', 'package.json'],\n  emdash: ['astro.config.mjs', 'wrangler.json', 'wrangler.jsonc', ...PACKAGE_FILES],\n};", 'const ALLOWED = {};');
    } else if (entry === 'cli-add') {
      next = sub(next, "import {PACKAGE_FILES} from './package-manager.mjs';\n", '');
      next = sub(next, recLine, "const recordName = () => '.rapier-jxl-add.json';");
      next = sub(next, allowedAndPlace, "const ALLOWED = {vite: [...vite, ...config('vite', EXTENSIONS)], sveltekit: [...vite, ...config('vite', EXTENSIONS)], nuxt: [...vite, ...config('nuxt', EXTENSIONS)], webpack: [...core, 'package.json', 'rapier-jxl-webpack.mjs', 'rapier-jxl-webpack.d.mts', ...['webpack', 'rspack'].flatMap(n => config(n, EXTENSIONS))], next: [...core, 'rapier-jxl-accept.mjs', 'rapier-jxl-next.mjs', 'rapier-jxl-next-proxy.mjs', 'rapier-jxl-next-loader.mjs', 'package.json', '.gitignore', ...['', 'src/'].flatMap(dir => ['proxy', 'middleware'].flatMap(n => ['js', 'mjs', 'ts'].map(ext => dir + n + '.' + ext)))], netlify: ['netlify.toml', 'package.json', ...['index.mjs', 'edge.mjs', 'manifest.yml', 'package.json', 'rapier-jxl-files.mjs', 'rapier-jxl-accept.mjs'].map(n => 'netlify/plugins/rapier-jxl/' + n)], void: ['package.json', 'routes/api/images/_jxl.mjs', 'routes/api/images/index.mjs', 'routes/api/images/[id].mjs', 'src/jxl-upload.mjs']};\nconst placeFiles = place => ALLOWED[place] ?? [];");
    }
    return next;
  }
  return text;
}

function foldBrowserOnly(path, text, entry) {
  if (path.endsWith('/v7/queue-door.mjs')) {
    let next = text;
    if (/^(decode|jpeg)\.browser$/.test(entry)) {
      next = sub(next, "import {open2d, read2d, copy2d, isHalf2d, isHalfForeign} from './canvas-2d.mjs';", 'const open2d = null, read2d = null, copy2d = null, isHalf2d = null, isHalfForeign = null;');
      next = sub(next, '    if (isCanvas(arg)) {', '    if (false) {');
    }
    if (entry !== 'animation.browser' && entry !== 'upload.browser' && !/^capture-(photo|complete)\.browser$/.test(entry)) {
      next = sub(next,
        "        if (caps.expand && 'inputBytes' in data) return caps.expand(j, data, maxBytes, () => retained, n => { retained += n; }, r => crash(cur, r), m => w.postMessage(m));\n",
        '');
      next = sub(next, "      if (op === 'encode') caps.frames?.(input, inPlans);\n", '');
    }
    if (entry !== 'decode.browser') {
      next = sub(next,
        "        if ('frame' in data) { frame(j, data.frame, data.frameIndex, () => { if (thread === cur && running.get(j.i) === j && !j.d) w.postMessage({id: j.i, frameAck: data.frameSequence}); }); return; }\n",
        '');
      next = sub(next, '    if (onFrame !== undefined && !isFn(onFrame)) throw optErr("onFrame: function");', '');
      next = sub(next, '      if (onFrame !== undefined && op !== \'decode\') throw optErr("onFrame: decode only");', '');
      next = sub(next,
        '      if (ok) { progress(j, 1); await j.w?.finish(); if (j.G) await abortable(j.G, j.c.signal); }',
        '      if (ok) { progress(j, 1); await j.w?.finish(); }');
      next = sub(next, '...(j.F && {frames: true}), ', '');
      next = sub(next, 'F: onFrame, ', '');
      next = sub(next, '    j.F = j.G = null;\n', '');
    } else {
      next = sub(next,
        '          const ok = !checkResult || checkResult(data.value, j.o);\n          complete(j, ok, ok ? data.value : workErr("worker result: invalid"));',
        '          complete(j, true, data.value);');
    }
    if (/^(capture|capture-complete|decode|jpeg)\.browser$/.test(entry)) {
      next = sub(next, '  let lanes = caps.lanes?.(helpers);', '  const lanes = null;');
      next = sub(next, '      lanes = caps.lanes?.(helpers);\n', '');
    }
    if (/^(upload|capture|decode|jpeg)\.browser$/.test(entry)) {
      next = sub(next, '        if (data.ok === true || data.ok === false) deviceHeld(data.device === true);\n', '');
      next = sub(next, "      if (watching) { watching = false; document.removeEventListener('visibilitychange', onVisibility); }\n", '');
      next = sub(next,
        '    if (thread) (idleTimer = setTimeout(retire, !deviceWorker ? 60000 : hidden() ? 0 : 300000)).unref?.();',
        '    if (thread) (idleTimer = setTimeout(retire, 60000)).unref?.();');
    }
    return next;
  }
  if (path.endsWith('/v7/door-session.mjs')) {
    let next = text;
    if (entry !== 'animation.browser') {
      next = sub(next, '  const anim = Array.isArray(input.frames);', '  const anim = false;');
      next = sub(next, '  if (anim) {', '  if (false) {');
      next = sub(next,
        '      const taking = rules.video?.(input, fixed, maxPixels);\n      if (taking) {',
        '      const taking = null;\n      if (false) {');
      if (!/^(capture|capture-complete)\.browser$/.test(entry)) {
        next = sub(next, ': !cap && Array.isArray(px?.frames) ? px.frames.map(f => f?.data).filter(d => ArrayBuffer.isView(d)) : []', ': []');
      }
    }
    if (!/^(upload|capture|capture-complete)\.browser$/.test(entry)) {
      next = sub(next, "  const cap = name === 'capture', prep = name === 'fit' || name === 'variants', jk = rules.jpeg;",
        "  const cap = false, prep = name === 'fit' || name === 'variants', jk = rules.jpeg;");
    }
    if (/^(capture|capture-complete)\.browser$/.test(entry)) {
      next = sub(next,
        "  const cap = name === 'capture', prep = name === 'fit' || name === 'variants', jk = rules.jpeg;\n  const plainFn = cap ? rules.capPlain : rules.plain;",
        '  const cap = true, prep = false, jk = null;\n  const plainFn = rules.capPlain;');
      next = sub(next, '        const tk = desc.transfer, js = jk && desc[jk.inKey];\n        if (js) {', '        const tk = desc.transfer, js = null;\n        if (false) {');
      next = sub(next, '      const fixed = prep ? {...fix(opt), maxPixels} : fix(opt);', '      const fixed = fix(opt);');
      next = sub(next, "        if (prep) throw fail('JXL_UNSUPPORTED', 'row source: encode directly');\n", '');
      next = sub(next, "      const half = prep || name === 'encode';", '      const half = false;');
      next = sub(next,
        "        px = !cap && isFn(globalThis.Float16Array) && data instanceof Float16Array\n          ? {data: new Uint16Array(data.buffer, data.byteOffset, data.length), width, height, colorSpace, sampleFormat: 'float16'}\n          : {data, width, height, colorSpace};",
        '        px = {data, width, height, colorSpace};');
      next = sub(next, '      if (prep && ArrayBuffer.isView(px?.data)) dimensions(px.width, px.height, maxPixels);\n', '');
      next = sub(next,
        '      const moving = !transfer ? [] : ArrayBuffer.isView(px?.data) ? [px.data]\n        : !cap && Array.isArray(px?.frames) ? px.frames.map(f => f?.data).filter(d => ArrayBuffer.isView(d)) : [];',
        '      const moving = !transfer ? [] : ArrayBuffer.isView(px?.data) ? [px.data] : [];');
      next = sub(next, "      const area = name === 'encode' && SNAPSHOTS.has(px) ? SNAPSHOTS.get(px) / 4 : 0;", '      const area = 0;');
    } else if (/^(rapier|max|format|animation)\.browser$/.test(entry)) {
      next = sub(next, '  const plainFn = cap ? rules.capPlain : rules.plain;', '  const plainFn = rules.plain;');
      next = sub(next, 'cap && rules.banded', 'null');
      next = sub(next, 'cap && rules.richCapture', 'false');
      if (/^(rapier|format|animation)\.browser$/.test(entry)) {
        next = sub(next, '      const fixed = prep ? {...fix(opt), maxPixels} : fix(opt);', '      const fixed = fix(opt);');
        next = sub(next, "        if (prep) throw fail('JXL_UNSUPPORTED', 'row source: encode directly');\n", '');
        next = sub(next, '      if (prep && ArrayBuffer.isView(px?.data)) dimensions(px.width, px.height, maxPixels);\n', '');
      }
    }
    return next;
  }
  return text;
}

function foldVerifyOnly(path, text, entry) {
  if (entry === 'verify' && path.endsWith('/jpeg-kernels.mjs')) {
    let next = sub(text, 'onCallEnd(() => { engine = null; jViews = null; }, () => { engine = null; jViews = null; });', '');
    return sub(next, 'onTransientDrop(dropJpegEngine);', '');
  }
  if (entry === 'verify' && path.endsWith('/v7/preparation-jpeg.mjs')) {
    return sub(text, 'useJpegDisplay(jpegDisplayDimensions);', '');
  }
  if (entry === 'verify.node' && path.endsWith('/v7/decode.mjs')) {
    let next = sub(text,
      '  const result = onFrame || limits[DECODE_BANDS] ? await decodeBandsAsync(owned, limits, opened) : decodeBands(owned, limits, opened);',
      '  const result = decodeBands(owned, limits, opened);');
    return sub(next,
      "import * as self from './decode.mjs';\nimport {serveRole, ownFile, roleName} from './module-role.mjs';\nimport {simpleRuntime, inPlaceSimple} from './decode-runtime.mjs';\nimport {withDecodeBands, serveDecodeHelper} from './decode-helpers.mjs';\nimport {helperReservation} from './helper-reservation.mjs';\nimport {install, workerPort} from './worker-runtime.mjs';\nconst NAME = 'rapier-jxl/decode', raw = {decode, prepare};\nserveRole(NAME, {\n  worker: () => install(workerPort(), [], simpleRuntime(self, NAME)),\n  bands: () => install(workerPort(), [], withDecodeBands(simpleRuntime(self, NAME), ownFile(roleName(NAME, 'band helper')))),\n  'band helper': () => serveDecodeHelper(compileKernels),\n});\n\n// In place, the same names as its browser file: configure, close, and each operation configured (decode-runtime.mjs).\nconst here = inPlaceSimple(NAME, raw, {helpers: helperReservation,\n  runtime: ready => withDecodeBands(simpleRuntime(raw, NAME), ownFile(roleName(NAME, 'band helper'), () => new URL(import.meta.url)), ready)});\nconst decodeIn = here.wrap('decode'), prepareIn = here.wrap('prepare');\nexport {decodeIn as decode, prepareIn as prepare};\nexport const {configure, close} = here;",
      'export {decode, prepare};');
  }
  if (entry === 'verify.node' && path.endsWith('/vardct.mjs')) {
    return sub(text, '  if (!ans) return plainModularStream(w, planes, predictor);', '  if (true) return plainModularStream(w, planes, predictor);');
  }
  if (path.endsWith('/meter-reference.mjs')) {
    return sub(text, '    if (streams[slot] && done[slot]) streams[slot].rewind();\n    else {', '    {');
  }
  if (path.endsWith('/unified-meter.mjs')) {
    let next = sub(text, 'export function bespokeSrgbToLinear(input, width, height) {',
      'export const bespokeSrgbToLinear = null; function _unusedBespokeSrgbToLinear(input, width, height) {');
    next = sub(next,
      '  rows = null, bottom = 0, top = null, kernelModule = null,\n  wantCells = false, views = 1, cellsViews = views, mode = null, coarse = false, masks = null, wantMasks = false,\n  poolTiles = null, fieldWeights = null,\n} = {}, allocationOnly = false) {',
      '  kernelModule = null, poolTiles = null,\n} = {}) {\n  const bottom = 0, coarse = false, masks = null, wantMasks = false, wantCells = false, fieldWeights = null;');
    next = sub(next,
      "  const hi = top ?? pyrHeight, strip = hi < pyrHeight, [from, to] = rows ?? [0, height], unit = 1 << hi;\n  if (!Number.isInteger(bottom) || !Number.isInteger(hi) || bottom < 0 || hi < 0 ||\n      (pyrHeight ? bottom >= hi : bottom !== 0 || hi !== 0) || hi > pyrHeight ||\n      !Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to <= from || to > height ||\n      (strip ? bottom || hi > STRIP_TOP || from % unit || (to % unit && to !== height) : from || to !== height))\n    throw new Error('unifiedMeterBands: rows');\n  const needCells = Boolean(wantCells);\n  if (needCells && (strip || bottom)) throw new Error('unifiedMeterBands: strip fields require the full stream');\n  // `views: 2`: two decoder views of one reference in one stream (Fable meter-design-2 A). The reference is reduced and its\n  // masks made once; each view has its own rows, band sums and row totals, and finish(lower, view) scores one. The kernel\n  // calls and their order per view are the one-view stream's, so each view's score is the same to the bit.\n  const two = views === 2;\n  // A two-view stream keeps a cell field per view (cells2), so a cells reading scores both views in one stream too.\n  if ((views !== 1 && !two) || (two && bottom) || ((masks || wantMasks) && !strip)) throw new Error('unifiedMeterBands: views');\n  // A strip that takes its masks (`masks`, from its own earlier reading) or answers them (`wantMasks`) holds them whole, as a\n  // kept reference does (Fable meter-design-3 E). Masks are a pure function of the strip's reference rows.\n  const holdMasks = keepMasks || !!masks || wantMasks;\n  // `coarse` (Fable meter-design-2 C): level 0 is reduced but neither masked nor scored, so its band is exactly 0 and the\n  // JOD is the bound the adapter's bounded() makes from a full read with band 0 zeroed. A bounded probe reads it first.\n  if (coarse && (two || strip || bottom || needCells || !pyrHeight)) throw new Error('unifiedMeterBands: coarse');\n  // Stored reference contrast (Fable meter-design-2 B): with the masks kept whole, each level's contrast plane (the kernel's\n  // rp, 12 B a pixel) is kept whole too. bespokeRefLevel writes it and bespokeCandBand reads it instead of reloading and\n  // expanding the reference: the same expression on the same rows. After the first finished reading the reference rows\n  // are neither staged nor reduced again (refReady): a rewound reading does candidate work only.\n  const keepRef = keepMasks && !strip && !bottom;",
      '  const hi = pyrHeight, strip = false, from = 0, to = height, needCells = false, two = false, holdMasks = keepMasks, keepRef = keepMasks;');
    next = sub(next, '  if (allocationOnly) return pages * 65536;\n', '');
    next = sub(next,
      "  const placedRows = bottom ? new Uint8Array(levels[bottom].h) : null;\n  const effectiveDisplay = Object.fromEntries(['maxLuminance', 'minLuminance', 'contrast', 'ambientLux', 'reflectivity', 'exposure', 'ppd'].map(key => [key, disp[key]]));\n  const identity = JSON.stringify({version: 1, width, height, disp: effectiveDisplay, asymC0, asymStrength,\n    matchBug, bandRows, keepMasks, from, to, bottom, hi, wantCells,\n    ...(planarInput ? {linearInput: true} : {}), ...(two ? {views: 2} : {}), ...(two && needCells && cellsViews !== 2 ? {cellsViews} : {}), ...(coarse ? {coarse: true} : {}),\n    ...(poolTiles ? {poolTiles: {xs: poolTiles.xs, ys: poolTiles.ys}} : {})},\n    (_key, value) => Object.is(value, -0) ? 'negative-zero' : value);\n  const identityBytes = new TextEncoder().encode(identity);\n  const snapshotHeader = 14336;\n  if (identityBytes.length > SUMS_AT - snapshotHeader - 4) throw new RangeError('unifiedMeterBands: snapshot identity');\n",
      '');
    next = sub(next, '    const gap = takeDead(span);', '    const gap = -1;');
    next = sub(next,
      "  i32[(base + snapshotHeader) >> 2] = identityBytes.length;\n  u8.set(identityBytes, base + snapshotHeader + 4);\n  const mb = matchBug ? 1 : 0;\n  let refReady = false, activeTwo = two, activeCells = needCells;\n  // One stream kept for every read of a picture (PLANES-ONCE 0004): a rewind can read the package view alone or both\n  // views, with or without cell fields, within what the stream was made for, so the reference's masks stay.\n  const applyMode = m => {\n    if (!m) { activeTwo = two; activeCells = needCells; return; }\n    if ((m.views === 2 && !two) || (m.views !== 1 && m.views !== 2) || (m.wantCells && !wantCells))\n      throw new Error('unifiedMeterBands: mode');\n    activeTwo = m.views === 2;\n    activeCells = Boolean(m.wantCells);\n  };\n  if (mode) applyMode(mode);\n  // A strip's own mask rows: six planes of (qEnd - q0) rows each.\n  const maskRows = L => [L.sm + (L.q0 - L.smA0) * L.smRow, (L.qEnd - L.q0) * L.smRow];\n  if (masks) {\n    if (!Array.isArray(masks) || masks.length !== hi) throw new RangeError('unifiedMeterBands: masks');\n    for (let b = 0; b < hi; b++) {\n      const L = levels[b], [at, bytes] = maskRows(L), m = masks[b];\n      if (!(m instanceof Uint8Array) || m.length !== 6 * bytes) throw new RangeError('unifiedMeterBands: masks');\n      for (let p = 0; p < 6; p++) u8.set(m.subarray(p * bytes, (p + 1) * bytes), at + p * L.smSpan);\n      // No row of the reference is masked here: the windows slide as if every row were loaded.\n      L.masked = L.qEnd; L.loaded = L.h;\n    }\n  }",
      '  const mb = matchBug ? 1 : 0, activeTwo = false, activeCells = false;\n  let refReady = false;');
    next = sub(next, "  const PLACE = ['a', 'n', 'placed', 'smA', 'masked', 'loaded', 'scored'];\n\n  // A saved call boundary has one reduction frontier per level. Validate that\n  // frontier and every retained row before copying either part of a snapshot.\n  const validateSnapshot = snapshot => {", '  if (false) {');
    next = sub(next, '    return true;\n  };\n\n  return {\n    width, height, shapes, memoryBytes: pages * 65536, first: levels[bottom].first, end: levels[bottom].end,\n    get rows() { alive(); return levels[bottom].n; },\n    stateBytes: cursor,\n    layout: Object.freeze({version: 1, identity, numBands, pyrHeight, bottom, top: hi, bandRows, keepMasks, linearInput: planarInput}),',
      '  }\n  return {');
    next = sub(next,
      "    place(y, ref, dist) {\n      alive();\n      const L = levels[bottom], count = ref.length / (3 * L.w);\n      if (!bottom || !(ref instanceof Float32Array) || !(dist instanceof Float32Array) ||\n          !Number.isInteger(y) || !Number.isInteger(count) || count < 1 || y < 0 || y + count > L.h || ref.length !== dist.length)\n        throw new RangeError('unifiedMeterBands: placed rows');\n      for (let r = y; r < y + count; r++) if (placedRows[r]) throw new Error('unifiedMeterBands: overlapping rows');\n      for (let p = 0; p < 3; p++) {\n        f32.set(ref.subarray(p * count * L.w, (p + 1) * count * L.w), (L.ref + p * L.span + y * L.rowBytes) >> 2);\n        f32.set(dist.subarray(p * count * L.w, (p + 1) * count * L.w), (L.dist + p * L.span + y * L.rowBytes) >> 2);\n      }\n      placedRows.fill(1, y, y + count);\n      L.placed += count;\n      let ready = L.n;\n      while (ready < L.h && placedRows[ready]) ready++;\n      const step = Math.max(1, Math.ceil(bandRows / (1 << bottom)));\n      while (L.n < ready) { L.n = Math.min(ready, L.n + step); pump(bottom); }\n    },\n",
      '');
    next = sub(next, '    finish(lower = [], view = 0, lowerTiles = null, givenWeights = null) {',
      '    finish() { const lower = [], view = 0, lowerTiles = null;');
    next = sub(next, '      if (strip) {', '      if (false) {');
    next = sub(next, '      for (let b = 0; b < bottom; b++) {', '      if (false) for (let b = 0; b < bottom; b++) {');
    next = sub(next,
      '      const out = {...base, baseJod: base.jod, guardPenalty: 0, guardedQ: base.q, maxTile: 0,\n        bandSums, earlyExit: false, rejected: false, stoppedAfterBand: 0, ...(tileJods && {tileJods})};\n      if (activeCells && wantCells && pyrHeight && (view ? levels[0].cells2 : levels[0].cells)) {',
      '      return tileJods ? {...base, tileJods} : base;\n      if (false) {');
    next = sub(next,
      '    rewind(nextMode = null) {\n      alive();\n      applyMode(nextMode);\n      if (placedRows) placedRows.fill(0);\n      for (let b = bottom; b <= hi; b++) {\n        const L = levels[b];\n        L.a = L.n = L.first; L.placed = 0;\n        if (b < hi) { L.scored = L.own0; if (!keepMasks && !masks) { L.smA = L.smA0; L.masked = L.q0; L.loaded = L.load0; } }\n      }\n    },\n    /** The stream\'s place as data: the arena and each level\'s counters. Both are copies. */\n    save() {\n      alive();\n      const place = [];\n      for (let b = bottom; b <= hi; b++) for (const key of PLACE) place.push(levels[b][key] ?? 0);\n      return {version: 1, identity, arena: u8.slice(base, base + cursor), place: Int32Array.from(place), placedRows: placedRows?.slice() ?? null};\n    },\n    restore(snapshot) {\n      alive();\n      validateSnapshot(snapshot);\n      const {arena, place} = snapshot;\n      u8.set(arena, base);\n      refReady = keepRef && i32[refReadyAt >> 2] === 1;\n      if (placedRows) placedRows.set(snapshot.placedRows);\n      let i = 0;\n      for (let b = bottom; b <= hi; b++) for (const key of PLACE) { if (levels[b][key] !== undefined) levels[b][key] = place[i]; i++; }\n    },\n    validateSnapshot(snapshot) { alive(); return validateSnapshot(snapshot); },\n',
      '');
    next = sub(next, '        else keepDead(base, base + span);\n', '');
    next = sub(next, 'export const unifiedMeterBandBytes = (width, height, options) => unifiedMeterBands(width, height, options, true);',
      'export const unifiedMeterBandBytes = null;');
    next = sub(next, 'export function unifiedMeterStripMaskBytes(', 'export const unifiedMeterStripMaskBytes = null; function _unusedStripMaskBytes(');
    return sub(next, 'export function unifiedMeterJoin(', 'export const unifiedMeterJoin = null; function _unusedJoin(');
  }
  if (path.endsWith('/look-scale-data.mjs')) {
    let next = sub(text,
      '  source: {"scale":"9d53d9aad22759630ab2054cebbfb58dcc62cbd82df5879041032dbb92752de7","residuals":"8e8e8d393914ab9541385a388d871040cb62f001a8d3482b8712c8b95bb03719","empty":[]},',
      '  source: {"scale":"9d53d9aad22759630ab2054cebbfb58dcc62cbd82df5879041032dbb92752de7"},');
    return sub(next,
      '  residuals: {"rebuild":[0.6225050409014387,0],"floor":[4.8767822615166185,0],"vuln":[4.06042736100012,1.5011595783933265],"large":[4.8767822615166185,0],"hard":[1.1016148322159776,0.10714285714285707],"region":[8.865206929345314,0],"wide":[0.22681839203112872,0],"mosaic":[5.383108747556898,0],"slope":[0,1.1199945216188425]},\n',
      '');
  }
  if (path.endsWith('/unified-look-scale.mjs')) {
    let next = sub(text,
      "export const UNVALIDATED_UNIFIED_LOOK = /* @__PURE__ */ Object.freeze({\n  id: 'unvalidated-historical-anchors', status: 'unvalidated',\n  knots: /* @__PURE__ */ Object.freeze(/* @__PURE__ */ [\n    [9.72, 84.132846075], [9.81, 85.82950024499999], [9.88, 87.88],\n    [9.91, 88.9], [9.94, 89.93], [9.97, 91.98], [10, 100],\n  ].map(row => Object.freeze(row))),\n});",
      'export const UNVALIDATED_UNIFIED_LOOK = null;');
    next = sub(next, '    toLook: jod => interpolate(jod, 0, 1), toJod: look => interpolate(look, 1, 0)});',
      '    toLook: jod => interpolate(jod, 0, 1)});');
    return sub(next,
      "export function fittedUnifiedLookScale(table = LOOK_SCALE) {\n  const source = table?.source, digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);\n  if (table?.status !== 'fitted' || !digest(source?.scale) || !digest(source?.residuals) ||\n      !Array.isArray(source.empty) || source.empty.length ||\n      !['rebuild', 'floor', 'vuln', 'large', 'hard', 'region', 'wide', 'mosaic', 'slope'].every(group => {\n        const pair = table.residuals?.[group];\n        return Array.isArray(pair) && pair.length === 2 && pair.every(value => Number.isFinite(value) && value >= 0);\n      })) throw new TypeError('unified look: complete fitted scale and residuals required');\n  return createUnifiedLookScale({id: 'fitted:' + source.scale, status: 'calibrated', knots: table.knots});\n}",
      "export function fittedUnifiedLookScale(table = LOOK_SCALE) { return createUnifiedLookScale({id: 'fitted:' + table.source.scale, status: 'calibrated', knots: table.knots}); }");
  }
  if (path.endsWith('/photo-output.mjs')) {
    let next = sub(text,
      'function tablePack() {\n  if (tableBytes) return tableBytes;\n  const {low, V, R, S} = fast ?? fastTable(), count = V.length, dither = ditherTable();\n  const buf = new ArrayBuffer(4704 + 8 * count);\n  new Float64Array(buf, 0, 12).set([P0, P1, P2, P3, P4, Q0, Q1, Q2, Q3, Q4, LOW, SLOPE]);\n  const pad = new Float32Array(buf, 96, 1152);\n  for (let r = 0; r < 32; r++) {\n    pad.set(dither.subarray(r * 32, r * 32 + 32), r * 36);\n    pad.set(dither.subarray(r * 32, r * 32 + 4), r * 36 + 32);\n  }\n  const knots = new Float32Array(buf, 4704, 2 * count);\n  for (let k = 0; k < count; k++) { knots[2 * k] = f(255 * R[k]); knots[2 * k + 1] = f(255 * S[k]); }\n  return tableBytes = {bytes: new Uint8Array(buf), low, count};\n}',
      'function tablePack() {\n  if (tableBytes) return tableBytes;\n  const dither = ditherTable(), buf = new ArrayBuffer(4704), pad = new Float32Array(buf, 96, 1152);\n  for (let r = 0; r < 32; r++) {\n    pad.set(dither.subarray(r * 32, r * 32 + 32), r * 36);\n    pad.set(dither.subarray(r * 32, r * 32 + 4), r * 36 + 32);\n  }\n  return tableBytes = {bytes: new Uint8Array(buf), low: 0, count: 0};\n}');
    next = sub(next, 'export const nativeTables = ', 'export const nativeTables = null; const _unusedNativeTables = ');
    next = sub(next, 'export const nativeByte = ', 'export const nativeByte = null; const _unusedNativeByte = ');
    next = sub(next, 'export const nativeRGBA = ', 'export const nativeRGBA = null; const _unusedNativeRGBA = ');
    return sub(next, 'export const nativeBandOf = ', 'export const nativeBandOf = null; const _unusedNativeBandOf = ');
  }
  if (path.endsWith('/photo-quality-table.mjs')) {
    let next = sub(text, '].map((target, quality) => Object.freeze([quality, target])));', ']);');
    next = sub(next, 'const lower = Math.floor(quality), value = QUALITY_TARGETS[lower][1];\n  return lower === 100 ? value : value + (quality - lower) * (QUALITY_TARGETS[lower + 1][1] - value);',
      'const lower = Math.floor(quality), value = QUALITY_TARGETS[lower];\n  return lower === 100 ? value : value + (quality - lower) * (QUALITY_TARGETS[lower + 1] - value);');
    return sub(next, 'QUALITY_TARGETS[92][1]', 'QUALITY_TARGETS[92]');
  }
  if (path.endsWith('/jxl/ssimulacra2.mjs')) {
    let next = text;
    next = sub(next, "import {S2_REFERENCE, SCALES} from './ssimulacra2-reference.mjs';", 'const SCALES = 6;');
    next = sub(next, "export {ssimulacra2Reference} from './ssimulacra2-reference.mjs';\nexport {recursiveGaussian, gaussianTaps} from './ssimulacra2-gaussian.mjs';\n", '');
    next = sub(next, "export {linearFromRGBA} from './srgb-levels.mjs';\n", 'export const linearFromRGBA = null;\n');
    next = sub(next, 'export const ssimulacra2Dual = ', 'export const ssimulacra2Dual = null; const _unusedDual = ');
    next = sub(next, 'export function ssimulacra2Pair(', 'export const ssimulacra2Pair = null; function _unusedPair(');
    next = sub(next, 'export function ssimulacra2Score(', 'export const ssimulacra2Score = null; function _unusedScore(');
    next = sub(next,
      "function openS2(reference, width, height, arithmetic) {\n  const pixels = s2Dimensions(width, height), fixed = reference?.[S2_REFERENCE];\n  // A kept reference reads in its own arithmetic (its planes are made in it); a plain one in the one asked, the meter's\n  // by default.\n  arithmetic ??= fixed?.arithmetic ?? 'binary64';\n  if (arithmetic !== 'binary64' && arithmetic !== 'libjxl') throw fault('JXL_INPUT', 'arithmetic: binary64 or libjxl');\n  if (fixed && arithmetic !== fixed.arithmetic) throw fault('JXL_INPUT', 'arithmetic: reference mismatch');\n  if (fixed && (fixed.width !== width || fixed.height !== height)) throw fault('JXL_INTERNAL', 'ssimulacra2:size');\n  if (fixed?.busy) throw fault('JXL_INTERNAL', 'ssimulacra2:busy');\n  if (fixed?.released) throw fault('JXL_INTERNAL', 'ssimulacra2:released');\n  let needRef = !fixed;\n  if (fixed) for (let i = 0; i < fixed.scales.length; i++) if (!scaleComplete(fixed.scales[i])) { needRef = true; break; }\n  // A reference that keeps any scale scores in its own arena, where those planes stay between calls.\n  if (fixed && !fixed.arena && fixed.scales.some(Boolean)) fixed.arena = referenceArena(fixed.sizes);\n  const close = fixed?.arena ? useReferenceArena(fixed.arena) : openMetricArena();\n  if (fixed) fixed.busy = true;\n  return {pixels, fixed, libjxl: arithmetic === 'libjxl', needRef, close};\n}",
      "function openS2(_reference, width, height, arithmetic = 'binary64') {\n  const pixels = s2Dimensions(width, height);\n  if (arithmetic !== 'binary64' && arithmetic !== 'libjxl') throw fault('JXL_INPUT', 'arithmetic: binary64 or libjxl');\n  return {pixels, fixed: null, libjxl: arithmetic === 'libjxl', needRef: true, close: openMetricArena()};\n}");
    return sub(next, '    if (!wantMap && minScore !== undefined && scales === SCALES) {', '    if (false) {');
  }
  if (path.endsWith('/ssimulacra2-memory.mjs')) {
    let next = sub(text,
      "  const pixels = s2Dimensions(width, height), map = options.map ?? false;\n  const mask = options.channels ?? (map ? 1 : 7), cached = options.cached ?? 0, cachedP1 = options.cachedP1 ?? 0, retain = options.retain ?? 0;\n  if (![mask,cached,cachedP1,retain].every(n => Number.isInteger(n) && n >= 0 && n <= 7) || !mask\n      || map && (mask & (mask - 1)))\n    throw fault('JXL_INPUT','masks or mapChannel');",
      '  const pixels = s2Dimensions(width, height), map = false, mask = 7, cached = 0, cachedP1 = 0, retain = 0;');
    next = sub(next, '    if (options.resident || !((cachedMask | retain) & bit)) return 0;', '    if (true) return 0;');
    next = sub(next, 'export const ssimulacra2WorkBytes = ', 'export const ssimulacra2WorkBytes = null; const _unusedWorkBytes = ');
    return sub(next, 'export function ssimulacra2Allocation(', 'export const ssimulacra2Allocation = null; function _unusedAllocation(');
  }
  if (path.endsWith('/ssimulacra2-arithmetic.mjs')) {
    let next = sub(text, "export {ssimulacra2WorkBytes} from './ssimulacra2-memory.mjs';\n", '');
    next = sub(next, 'export const fusedMetric = ', 'export const fusedMetric = null; const _unusedFusedMetric = ');
    next = sub(next, 'export function observeMetricArena(', 'export const observeMetricArena = null; function _unusedObserveMetricArena(');
    next = sub(next, 'export const clearReferenceProbe = ', 'export const clearReferenceProbe = null; const _unusedClearReferenceProbe = ');
    next = sub(next, 'const wholeScale = ', 'const wholeScale = null; const _unusedWholeScale = ');
    next = sub(next, 'const metricBand2 = ', 'const metricBand2 = null; const _unusedMetricBand2 = ');
    next = sub(next, 'export function s2LinearTable(', 'export const s2LinearTable = null; function _unusedS2LinearTable(');
    next = sub(next, 'export const s2DeviceTables = ', 'export const s2DeviceTables = null; const _unusedS2DeviceTables = ');
    next = sub(next, 'export const scaleBandPair = ', 'export const scaleBandPair = null; const _unusedScaleBandPair = ');
    next = sub(next, 'export const streamBandCascade = ', 'export const streamBandCascade = null; const _unusedStreamBandCascade = ');
    next = sub(next, 'export const residentScratch = ', 'export const residentScratch = null; const _unusedResidentScratch = ');
    next = sub(next, 'export const pairState = ', 'export const pairState = null; const _unusedPairState = ');
    next = sub(next, 'export const scoreDualBands = ', 'export const scoreDualBands = null; const _unusedScoreDualBands = ');
    next = sub(next, 'export function scoreScale0Bands(', 'export const scoreScale0Bands = null; function _unusedScoreScale0Bands(');
    next = sub(next, 'export function scaleSums(', 'export const scaleSums = null; function _unusedScaleSums(');
    next = sub(next,
      'export function referenceArena(scales, pairs = [], channelMask = 7, reuse = null) {',
      'export function referenceArena() { ready(); const prevTop = arenaTop(), topLive = liveTopArena(), floor = topLive && prevTop === topLive.cap ? topLive.floor : prevTop, start = (Math.max(S2_MEMORY.base, prevTop) + 65535) & ~65535; allocArenaTo(start); refreshViews(); const arena = {memory, lastTransform: null, floor, start, cap: start, planes: [], planesEnd: start, places: [], base: start, dirtyEnd: start}; liveArenas.add(arena); return arena; } function _unusedReferenceArena(scales, pairs = [], channelMask = 7, reuse = null) {');
    next = sub(next, "    const startAt = callStart(), pair = !!b1;\n    if (pair && (((typeof __RAPIER_JXL_LIBJXL_S2__ === 'undefined' || __RAPIER_JXL_LIBJXL_S2__ === true) && libjxl) || !metricBand2 || !kernel.s2MetricBand2)) return null",
      "    const startAt = callStart(), pair = false; b1 = null; place = null; planes = null; cached = false; boundMask = 0; channelMask = 7;\n    if (pair && (((typeof __RAPIER_JXL_LIBJXL_S2__ === 'undefined' || __RAPIER_JXL_LIBJXL_S2__ === true) && libjxl) || !metricBand2 || !kernel.s2MetricBand2)) return null");
    next = sub(next, 'export function scoreBands(a, b0, b1, width, height, g, fixed, libjxl = false, sparse0 = false, startScale = 0, only0 = false, boundD = false, channelMask = 7) {',
      'export function scoreBands(a, b0, _b1, width, height, g, _fixed, libjxl = false) { const b1 = null, fixed = null, sparse0 = false, startScale = 0, only0 = false, boundD = false, channelMask = 7;');
    return sub(next, "    if (b1 && (((typeof __RAPIER_JXL_LIBJXL_S2__ === 'undefined' || __RAPIER_JXL_LIBJXL_S2__ === true) && libjxl) || !metricBand2 || !kernel.s2MetricBand2)) {",
      '    if (false) {');
  }
  if (path.endsWith('/v7/inspect.mjs')) {
    let next = sub(text, "import {readICC} from '../decode-icc.mjs';\nimport {headerFields} from './header-fields.mjs';\n", '');
    return sub(next, 'export function headerWithIntent(', 'export const headerWithIntent = null; function _unusedHeaderWithIntent(');
  }
    if (entry === 'verify' && path.endsWith('/v7/header-intent.mjs')) {
    let next = sub(text, "import {JxlBits, readSize} from '../jxl-size.mjs';\nimport {BitWriter} from '../bits.mjs';\nimport {JOIN, journalFact, sliceBytes} from '../step-journal.mjs';\n", '');
    return sub(next, 'export function withRenderingIntent(', 'export const withRenderingIntent = null; function _unusedWithRenderingIntent(');
  }
  if (entry === 'verify' && path.endsWith('/kernels.mjs')) {
    let next = sub(text, "import {coldRealm} from './memory-device.mjs';", 'const coldRealm = () => {};');
    next = sub(next, "import {jpegKernels, capJpegKernels, releaseJpegKernels} from './jpeg-kernels.mjs';",
      'const jpegKernels = () => null, capJpegKernels = () => null, releaseJpegKernels = () => {};');
    next = sub(next, "import {WEIGHTED_BUCKET, weightedTables} from './weighted-policy.mjs';",
      'const WEIGHTED_BUCKET = [], weightedTables = () => {};');
    next = sub(next, "import {BitWriter} from './bits.mjs';", 'const BitWriter = null;');
    next = sub(next, "import {hybridToken} from './prefix.mjs';", 'const hybridToken = null;');
    next = sub(next,
      "const OWN_HOOKS = (typeof __RAPIER_JXL_SAMPLE__ !== 'undefined' && __RAPIER_JXL_SAMPLE__ === true) ? [] : ['weighted', 'fill', 'palette', 'rct', 'tuple', 'passLevels', 'group', 'screen', 'sampled', 'dct', 'dctFast', 'ycbcrTile', 'ycbcrTiles', 'rgbTiles', 'rgbBand', 'photoTile', 'acGroup', 'acGroupPair', 'acDeferred', 'opaque', 'nonzero', 'entropy', 'varblock', 'gaborish', 'strategyFill', 'strategyWrite', 'xybPlanes', 'gabBand', 'dcEvents', 'dcPlan', 'planTokens', 'shape', 's2cChannel', 's2cPrep', 'vbRateModel', 'vbTokenBits'];",
      'const OWN_HOOKS = [];');
    next = sub(next,
      "const initializeTables = ((typeof __RAPIER_JXL_SAMPLE__ !== 'undefined' && __RAPIER_JXL_SAMPLE__ === true) || (typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) || (typeof __RAPIER_JXL_JPEG__ !== 'undefined' && __RAPIER_JXL_JPEG__ === true)) ? null : v => { weightedTables(v, DIV, WEIGHTS); v.set(WEIGHTED_BUCKET, BUCKET >> 2); };",
      'const initializeTables = null;');
    next = sub(next,
      "  newTop => {\n    if (s2cTabAt && s2cTabAt + 540672 > newTop) { s2cTabAt = 0; s2cPrepLoaded = -1; }\n    else if (!s2cTabAt) s2cPrepLoaded = -1;\n    if (!acDeferred && AC >= newTop) {\n      setAcBase(Math.max(4194304, (newTop + 15) & ~15));\n      acClean = false; ansStamp = null; zdLoaded = false; acBucketsZero = false; acResident = null;\n    }\n    if (tileBand && tileBand.base >= newTop) tileBand = null;\n    if (VB_STRIP >= newTop) { VB_STRIP = Math.max(4194304, (newTop + 15) & ~15); vbStrip = null; }\n    residentTree = 0;\n  });",
      '  null);');
    next = sub(next,
      '    const inBump = arenaTop() > 4194304, keepVb = inBump && vbLoaded === retainEpoch, keepPrep = s2cTabAt > 0 && s2cPrepLoaded === retainEpoch;\n    acClean = false; ansStamp = null; zdLoaded = false; acBucketsZero = false; tileBand = null; tileTables = null; acResident = null;\n    vbStrip = null; shapeEpoch = -1; sampleTableEpoch = -1; heldLevelsKey = \'\'; retainEpoch++;\n    vbLoaded = keepVb ? retainEpoch : -1;\n    s2cPrepLoaded = keepPrep ? retainEpoch : -1;\n    if (!inBump) resetBases();',
      "    sampleTableEpoch = -1; heldLevelsKey = ''; retainEpoch++;");
    next = sub(next, '    vbViewCache.clear(); vbLevelViews.clear();\n', '');
    next = sub(next, '  () => { arenaHeld = false; memory = buf = u8 = i8 = i16 = u16 = i32 = u32 = f32 = f64 = simd = backend = null; vbViewCache.clear(); vbLevelViews.clear(); },',
      '  () => { arenaHeld = false; memory = buf = u8 = i8 = i16 = u16 = i32 = u32 = f32 = f64 = simd = backend = null; },');
    next = sub(next, "    if (acDeferred) throw fault('JXL_INTERNAL', 'kernels:arena-deferred-ac');\n", '');
    next = sub(next,
      'const dirty = (keepAns, keepVb, keepPrep) => {\n  const kv = keepVb && vbLoaded === retainEpoch, kp = keepPrep && s2cPrepLoaded === retainEpoch;\n  acClean = false; if (!keepAns) ansStamp = null; zdLoaded = false; acBucketsZero = false; tileBand = null; acResident = null;\n  if (keepVb) vbStrip = null;\n  retainEpoch++;\n  if (kv) vbLoaded = retainEpoch;\n  if (kp) s2cPrepLoaded = retainEpoch;\n  sync();\n};',
      'const dirty = () => { retainEpoch++; sync(); };');
    next = sub(next,
      'const rewindKept = () => { if (keptPool) keptPool[1] = keptPool[2] = 0; };\nonCallEnd(rewindKept, () => {\n  keptPool = null;\n  if (!acDeferred) { s2cTabAt = 0; s2cPrepLoaded = -1; resetBases(); }\n  if (acDeferred || arenaLeased()) return;\n  shrinkSharedKernels();\n});',
      'const rewindKept = null;\nonCallEnd(() => {}, () => { if (!arenaLeased()) shrinkSharedKernels(); });');
    next = sub(next, 'const maskOctileRow = ', 'const maskOctileRow = null; const _unusedMaskOctileRow = ');
    next = sub(next,
      "    if (!(typeof __RAPIER_JXL_SAMPLE__ !== 'undefined' && __RAPIER_JXL_SAMPLE__ === true) && !(typeof __RAPIER_JXL_JPEG__ !== 'undefined' && __RAPIER_JXL_JPEG__ === true)) {",
      '    if (false) {');
    next = sub(next,
      "    if (!(typeof __RAPIER_JXL_SAMPLE__ !== 'undefined' && __RAPIER_JXL_SAMPLE__ === true)) {\n      kernelHooks.sampled",
      '    if (false) {\n      kernelHooks.sampled');
    next = sub(next,
      "    if (!(typeof __RAPIER_JXL_SAMPLE__ !== 'undefined' && __RAPIER_JXL_SAMPLE__ === true) && !(typeof __RAPIER_JXL_UPLOAD__ !== 'undefined' && __RAPIER_JXL_UPLOAD__ === true) && !(typeof __RAPIER_JXL_JPEG__ !== 'undefined' && __RAPIER_JXL_JPEG__ === true)) {",
      '    if (false) {');
    next = sub(next,
      "    if (!(typeof __RAPIER_JXL_SAMPLE__ !== 'undefined' && __RAPIER_JXL_SAMPLE__ === true) && !(typeof __RAPIER_JXL_CLI__ !== 'undefined' && __RAPIER_JXL_CLI__ === true) && entropyAllowed) kernelHooks.entropy = entropyKernels;",
      '');
    next = sub(next,
      "if (!(typeof __RAPIER_JXL_SAMPLE__ !== 'undefined' && __RAPIER_JXL_SAMPLE__ === true) && !(typeof __RAPIER_JXL_JPEG__ !== 'undefined' && __RAPIER_JXL_JPEG__ === true)) kernelHooks.keptScope = keptScope;",
      '');
    next = sub(next,
      "if (!(typeof __RAPIER_JXL_SAMPLE__ !== 'undefined' && __RAPIER_JXL_SAMPLE__ === true) && !(typeof __RAPIER_JXL_JPEG__ !== 'undefined' && __RAPIER_JXL_JPEG__ === true)) kernelHooks.capturePhoto = {prepare: prepareKernels, ready: ensureKernels, opaque: captureOpaque};",
      '');
    return sub(next,
      'return {ensureKernels, disableEntropyKernels, prepareKernels, arenaKernels, releaseArena, lendEntropy, orientBlock, pngRow, sampleTable, sampleBands, maskOctileRow, writeAnsTokens: flushTokens};',
      'return {ensureKernels, disableEntropyKernels: null, prepareKernels, arenaKernels: null, releaseArena: null, lendEntropy: null, orientBlock, pngRow, sampleTable, sampleBands, maskOctileRow: null, writeAnsTokens: null};');
  }
  if (entry === 'verify' && path.endsWith('/capture-kernels.mjs')) {
    let next = sub(text, "import {BitWriter} from './bits.mjs';\n", '');
    next = sub(next, "import {weightedTables} from './weighted-policy.mjs';\n", '');
    next = sub(next, 'const writerOk = w => !w || w instanceof BitWriter && w.write === BitWriter.prototype.write && w.grow === BitWriter.prototype.grow;\n', '');
    next = sub(next, 'onCallEnd(() => {}, () => { searches.length = 0; });\n', '');
    next = sub(next, 'let zeroDist = new I32(0);', 'let zeroDist = null;');
    return sub(next,
      'function tables(memory) {\n  const b = new U8(memory.buffer);\n  weightedTables(new I32(memory.buffer), DIV, WEIGHTS);\n  b.set(WEIGHTED_CONTEXT, BANDS);\n  for (let c = 0; c < 16; c++) b[CONTEXTS + 255 + c] = c;\n  b.set(LOG_MANTISSA, LOG);\n}',
      'function tables() {}');
  }
  if (entry === 'verify' && path.endsWith('/decode-header.mjs')) {
    let next = sub(text, "import {readEntropy, readPermutation} from './decode-entropy.mjs';\n", '');
    next = sub(next, 'export function readDecodeFrameHeader(', 'export const readDecodeFrameHeader = null; function _unusedFrameHeader(');
    return sub(next, 'export function readDecodeTOC(', 'export const readDecodeTOC = null; function _unusedTOC(');
  }
  if (entry === 'verify' && path.endsWith('/jfif.mjs')) {
    let next = sub(text, "import {prepareICCSteps} from './icc-write.mjs';\n", '');
    next = sub(next, "import {ZIGZAG, jpegError} from './jpeg-tables.mjs';\n", 'const ZIGZAG = null, jpegError = null;\n');
    next = sub(next, "import {exifOrientation} from './exif-orientation.mjs';\n", 'const exifOrientation = null;\n');
    next = sub(next, "import {jpegYCbCr} from './jpeg-color.mjs';\n", 'const jpegYCbCr = null;\n');
    return sub(next, 'export const CERTIFIED_SCANS = new WeakMap();', 'export const CERTIFIED_SCANS = null;');
  }
  if (entry === 'verify' && path.endsWith('/jxl/container.mjs')) {
    let next = sub(text, 'export function boxHeader(', 'export const boxHeader = null; function _unusedBoxHeader(');
    next = sub(next, 'export function fileHeader(', 'export const fileHeader = null; function _unusedFileHeader(');
    next = sub(next, 'export function* containerBoxesSteps(', 'export const containerBoxesSteps = null; function* _unusedContainerBoxesSteps(');
    next = sub(next, 'export function withJPEGReconstruction(', 'export const withJPEGReconstruction = null; function _unusedWithJPEGReconstruction(');
    next = sub(next, 'export function jpegReconstruction(', 'export const jpegReconstruction = null; function _unusedJpegReconstruction(');
    return sub(next, 'export function* jpegReconstructionSteps(', 'export const jpegReconstructionSteps = null; function* _unusedJpegReconstructionSteps(');
  }
  return text;
}

function foldCapturePhotoOnly(path, text) {
  if (path.endsWith('/photo-look.mjs')) {
    let next = sub(text, "import {s2Stream, s2Dims, scoresFromSums} from './photo-s2-stream.mjs';", 'const s2Stream = null, s2Dims = null, scoresFromSums = null;');
    next = sub(next, 'export const lookReferenceLinear = (planes, width, height, cacheBytes = 0) =>', 'export const lookReferenceLinear = null; const _unusedLookReferenceLinear = (planes, width, height, cacheBytes = 0) =>');
    return next.replace(/\bS2\b/g, "(typeof __RAPIER_JXL_S2_LOOK__ !== 'undefined' && __RAPIER_JXL_S2_LOOK__ === true)");
  }
  if (path.endsWith('/photo-look-meter.mjs')) {
    let next = sub(text,
      "import {unifiedMeterBands, unifiedMeterBandBytes, unifiedMeterStripMaskBytes, prepareMeter, planPyramid25, unifiedMeterJoin} from './unified-meter.mjs';",
      "import {unifiedMeterBands, unifiedMeterBandBytes, prepareMeter, planPyramid25} from './unified-meter.mjs'; const unifiedMeterStripMaskBytes = null, unifiedMeterJoin = null;");
    next = sub(next,
      "import {makeStripTask, stripSpan, stripRanges, copyStripLayout, copyStripOptions, orderedStripParts, stripReplyValid, runStripTask,\n  TOP_LEVEL} from './unified-meter-strip-transport.mjs';",
      'const makeStripTask = null, stripSpan = null, stripRanges = null, copyStripLayout = null, copyStripOptions = null, orderedStripParts = null, stripReplyValid = null, runStripTask = null, TOP_LEVEL = 3;');
    next = sub(next, "import {rebuildRows} from './band-rows.mjs';", 'const rebuildRows = null;');
    next = sub(next, "import {sharedReply, readReply} from './photo-look-reply.mjs';", 'const sharedReply = null, readReply = null;');
    next = sub(next, "import {startWorker, endOnClose} from './v7/worker-start.mjs';", 'const startWorker = null, endOnClose = () => {};');
    next = sub(next, 'export function meterScorer(given, width, height, linearInput = false) {', 'export function meterScorer(given, width, height) { const linearInput = false;');
    next = sub(next, '  const ref = given?.planes ? {...given, planes: given.planes.map(p => p.slice())} : ArrayBuffer.isView(given) ? given.slice() : given;', '  const ref = ArrayBuffer.isView(given) ? given.slice() : given;');
    next = sub(next,
      "  const slice = (input, y, count) => input?.planes\n    ? {colorSpace: 'linear-srgb', planes: input.planes.map(p => p.subarray(y * width, (y + count) * width))}\n    : (input instanceof Uint8Array || input instanceof Uint8ClampedArray) && (input.length === pixels * 4 || input.length === pixels * 3)",
      '  const slice = (input, y, count) => (input instanceof Uint8Array || input instanceof Uint8ClampedArray) && (input.length === pixels * 4 || input.length === pixels * 3)');
    next = sub(next, 'export function meterReferenceLinear(planes, width, height) {', 'export const meterReferenceLinear = null; function _unusedMeterReferenceLinear(planes, width, height) {');
    next = sub(next, 'const pools = new Map();', 'const pools = /* @__PURE__ */ new Map();');
    next = sub(next,
      'endOnClose(() => {\n  const ending = [];\n  for (const pool of pools.values()) {\n    Atomics.store(pool.signal, 1, -1); Atomics.add(pool.signal, 0, 1); Atomics.notify(pool.signal, 0);\n    for (const worker of pool.workers) ending.push(worker.end());\n  }\n  pools.clear();\n  return Promise.allSettled(ending);\n});\n',
      '');
    next = sub(next,
      'export async function warmWholeHelpers(pixels) {\n  const count = wholeHelpers, file = meterFile;\n  if (!count || !file || !(pixels >= HELPED_PIXELS) || !mayWait()) return;',
      'export async function warmWholeHelpers() {\n  if (true) return;');
    next = sub(next,
      '  const layout = planPyramid25(width, height, METER.display.ppd), helpers = wholeHelpers;\n  const pool = helpers && width * height >= HELPED_PIXELS && layout.pyrHeight > TOP_LEVEL ? poolOf(helpers) : null;\n  if (pool) return helpedWhole(rgba, width, height, pool, helpers, copyStripLayout(layout, width, height), tiled);',
      '');
    return sub(next,
      '  if (!helpers || pixels < HELPED_PIXELS) return null;',
      '  if (true) return null;');
  }
  if (path.endsWith('/unified-meter.mjs')) {
    let next = sub(text, 'export function bespokeSrgbToLinear(input, width, height) {', 'export const bespokeSrgbToLinear = null; function _unusedBespokeSrgbToLinear(input, width, height) {');
    next = sub(next, '  const planarInput = Boolean(linear || linearInput);', '  const planarInput = false;');
    next = sub(next,
      '  rows = null, bottom = 0, top = null, kernelModule = null,\n  wantCells = false, views = 1, cellsViews = views, mode = null, coarse = false, masks = null, wantMasks = false,',
      '  kernelModule = null,\n  wantCells = false, views = 1, cellsViews = views, mode = null, coarse = false,');
    next = sub(next,
      "  const hi = top ?? pyrHeight, strip = hi < pyrHeight, [from, to] = rows ?? [0, height], unit = 1 << hi;\n  if (!Number.isInteger(bottom) || !Number.isInteger(hi) || bottom < 0 || hi < 0 ||\n      (pyrHeight ? bottom >= hi : bottom !== 0 || hi !== 0) || hi > pyrHeight ||\n      !Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to <= from || to > height ||\n      (strip ? bottom || hi > STRIP_TOP || from % unit || (to % unit && to !== height) : from || to !== height))\n    throw new Error('unifiedMeterBands: rows');\n  const needCells = Boolean(wantCells);\n  if (needCells && (strip || bottom)) throw new Error('unifiedMeterBands: strip fields require the full stream');",
      '  const bottom = 0, hi = pyrHeight, strip = false, from = 0, to = height, needCells = Boolean(wantCells), masks = null, wantMasks = false;');
    next = sub(next,
      "  if ((views !== 1 && !two) || (two && bottom) || ((masks || wantMasks) && !strip)) throw new Error('unifiedMeterBands: views');",
      "  if (views !== 1 && !two) throw new Error('unifiedMeterBands: views');");
    next = sub(next, '  const holdMasks = keepMasks || !!masks || wantMasks;', '  const holdMasks = keepMasks;');
    next = sub(next, "\n    place(y, ref, dist) {\n      alive();\n      const L = levels[bottom], count = ref.length / (3 * L.w);\n      if (!bottom || !(ref instanceof Float32Array) || !(dist instanceof Float32Array) ||\n          !Number.isInteger(y) || !Number.isInteger(count) || count < 1 || y < 0 || y + count > L.h || ref.length !== dist.length)\n        throw new RangeError('unifiedMeterBands: placed rows');\n      for (let r = y; r < y + count; r++) if (placedRows[r]) throw new Error('unifiedMeterBands: overlapping rows');\n      for (let p = 0; p < 3; p++) {\n        f32.set(ref.subarray(p * count * L.w, (p + 1) * count * L.w), (L.ref + p * L.span + y * L.rowBytes) >> 2);\n        f32.set(dist.subarray(p * count * L.w, (p + 1) * count * L.w), (L.dist + p * L.span + y * L.rowBytes) >> 2);\n      }\n      placedRows.fill(1, y, y + count);\n      L.placed += count;\n      let ready = L.n;\n      while (ready < L.h && placedRows[ready]) ready++;\n      const step = Math.max(1, Math.ceil(bandRows / (1 << bottom)));\n      while (L.n < ready) { L.n = Math.min(ready, L.n + step); pump(bottom); }\n    },", '');
    next = sub(next, '      if (strip) {', '      if (false) {');
    next = sub(next, '      for (let b = 0; b < bottom; b++) {', '      if (false) for (let b = 0; b < bottom; b++) {');
    next = sub(next, '  if (masks) {', '  if (false) {');
    next = sub(next,
      "  const effectiveDisplay = Object.fromEntries(['maxLuminance', 'minLuminance', 'contrast', 'ambientLux', 'reflectivity', 'exposure', 'ppd'].map(key => [key, disp[key]]));\n  const identity = JSON.stringify({version: 1, width, height, disp: effectiveDisplay, asymC0, asymStrength,\n    matchBug, bandRows, keepMasks, from, to, bottom, hi, wantCells,\n    ...(planarInput ? {linearInput: true} : {}), ...(two ? {views: 2} : {}), ...(two && needCells && cellsViews !== 2 ? {cellsViews} : {}), ...(coarse ? {coarse: true} : {}),\n    ...(poolTiles ? {poolTiles: {xs: poolTiles.xs, ys: poolTiles.ys}} : {})},\n    (_key, value) => Object.is(value, -0) ? 'negative-zero' : value);\n  const identityBytes = new TextEncoder().encode(identity);\n  const snapshotHeader = 14336;\n  if (identityBytes.length > SUMS_AT - snapshotHeader - 4) throw new RangeError('unifiedMeterBands: snapshot identity');",
      '  const identity = null;');
    next = sub(next,
      '  i32[(base + snapshotHeader) >> 2] = identityBytes.length;\n  u8.set(identityBytes, base + snapshotHeader + 4);\n',
      '');
    next = sub(next, '  const validateSnapshot = snapshot => {', '  const validateSnapshot = null, _unusedValidateSnapshot = false && (snapshot => {');
    next = sub(next, '    return true;\n  };\n\n  return {', '    return true;\n  });\n\n  return {');
    next = sub(next,
      '    /** The stream\'s place as data: the arena and each level\'s counters. Both are copies. */\n    save() {\n      alive();\n      const place = [];\n      for (let b = bottom; b <= hi; b++) for (const key of PLACE) place.push(levels[b][key] ?? 0);\n      return {version: 1, identity, arena: u8.slice(base, base + cursor), place: Int32Array.from(place), placedRows: placedRows?.slice() ?? null};\n    },\n    restore(snapshot) {\n      alive();\n      validateSnapshot(snapshot);\n      const {arena, place} = snapshot;\n      u8.set(arena, base);\n      refReady = keepRef && i32[refReadyAt >> 2] === 1;\n      if (placedRows) placedRows.set(snapshot.placedRows);\n      let i = 0;\n      for (let b = bottom; b <= hi; b++) for (const key of PLACE) { if (levels[b][key] !== undefined) levels[b][key] = place[i]; i++; }\n    },\n    validateSnapshot(snapshot) { alive(); return validateSnapshot(snapshot); },\n',
      '');
    next = sub(next, '    stageLinearRows = planarInput ? linearRowsWriter(f32, disp, width) : null;', '    stageLinearRows = null;');
    next = sub(next, '  const inputKind = (source, count) => {\n    if (isLinearInput(source)) {', '  const inputKind = (source, count) => {\n    if (false) {');
    next = sub(next, '    if (stride === 1) {\n      stageLinearRows(source, at, L.span, count);\n    } else {', '    if (false) {} else {');
    next = sub(next, 'export function unifiedMeterStripMaskBytes(', 'export const unifiedMeterStripMaskBytes = null; function _unusedStripMaskBytes(');
    return sub(next, 'export function unifiedMeterJoin(', 'export const unifiedMeterJoin = null; function _unusedJoin(');
  }
  if (path.endsWith('/photo-unified-measure.mjs')) {
    let next = sub(text, "import {phoneGpuOn, ipRebuildRgba} from './int-phone.mjs';", 'const phoneGpuOn = () => false, ipRebuildRgba = null;');
    next = sub(next, "import {unifiedMeterJournalPairScore} from './unified-meter-journal.mjs';", 'const unifiedMeterJournalPairScore = null;');
    next = sub(next, "import {unit, stage, journaling, journalInputScope} from './step-journal.mjs';", "import {unit, journaling} from './step-journal.mjs'; const stage = null, journalInputScope = null;");
    next = sub(next,
      '    *measurePairSteps(imageA, imageB, want = {}) {\n      if (!journaling()) {\n        const value = yield* unit(\'unified-look-pair\', () => measurePair(imageA, imageB, want));\n        return typeof value?.next === \'function\' ? yield* value : value;\n      }\n      return yield* stage(\'unified-look-pair\', function* () {\n        check();\n        if (want.arithmetic === \'libjxl\' || want.butteraugli) throw fault(\'JXL_INTERNAL\', \'unified measure: second meter\');\n        const cachedA = scores.get(tagOf(imageA)), cachedB = scores.get(tagOf(imageB));\n        if (cachedA && cachedB) return [settled(imageA, cachedA, true), settled(imageB, cachedB, true)];\n        const inputKey = journalInputScope(), rows = pairRowReader(imageA, imageB);\n        releasePair();\n        try {\n          const result = yield* unifiedMeterJournalPairScore({width, height, inputKey, options: {\n            ppd: 25.23, asymC0: 1, asymStrength: 0.45, bandRows: BAND_ROWS, keepMasks: false, wantCells: false,\n            ...(poolTiles && {poolTiles}),\n          }}, rows, {signal});\n          check();\n          return [packageRecord(result.package), packageRecord(result.native)];\n        } finally { rows.release(); }\n      });\n    },\n    *measureSteps(image, want = {}) {\n      if (!journaling()) {\n        const value = yield* unit(\'unified-look\', () => measure(image, want));\n        return typeof value?.next === \'function\' ? yield* value : value;\n      }\n      return yield* stage(\'unified-look\', function* () {\n        check();\n        if (want.arithmetic === \'libjxl\' || want.butteraugli) throw fault(\'JXL_INTERNAL\', \'unified measure: second meter\');\n        const twin = (want.p !== undefined || want.margin !== undefined) && !want._zoneCells;\n        if (twin) {\n          const hit = twinMaps.get(tagOf(image));\n          if (hit) return twinRecord(hit);\n          if (!want.twoQuality) want = {...want, twoQuality: true};\n        }\n        const wantCells = !!want._zoneCells, cached = scores.get(tagOf(image));\n        if (wantCells && !want.norms && cached?.cells)\n          return cellsRecord(cached);\n        if (!wantCells && !twin && cached) return settled(image, cached, !!want.twoQuality);\n        // The existing journal owner binds source, plan, build and this candidate\'s actual stage path.\n        // No score counter is substituted for authenticated input identity.\n        const inputKey = journalInputScope(), rows = rowReader(image, false, wantCells);\n        releasePair();\n        try {\n          const result = yield* unifiedMeterJournalPairScore({width, height, inputKey, options: {\n            ppd: 25.23, asymC0: 1, asymStrength: 0.45, bandRows: BAND_ROWS, keepMasks: false, wantCells,\n            ...(wantCells && poolTiles && {poolTiles}),\n            ...(!wantCells && want.twoQuality && poolTiles && {poolTiles}),\n            ...(want.norms?.weights && {fieldWeights: want.norms.weights}),\n          }}, rows, {signal});\n          check();\n          if (result.package.tileJods) { keep(tilesOf, tagOf(image), worstOf(result.package, result.native), 64); keep(packTilesOf, tagOf(image), worstOne(result.package), 64); }\n          if (twin) {\n            const {score, norms} = lookOf(result.package, false);\n            const entry = yield* unit(\'unified-twin-cells\', () => twinScale(twinCpuField(image), score, norms));\n            keep(twinMaps, tagOf(image), entry, 8);\n            return twinRecord(entry);\n          }\n          if (!wantCells) return measured(image, want, result.package, result.native);\n          const ans = fieldOf(image, result.package, result.native, want.norms ?? null);\n          if (want.norms) {\n            const pack = result.package.jod, native = result.native.jod;\n            return {...record(Math.min(pack, native), pack, native), ssimulacra2: ans.score, cells: ans.cells.slice(), blocks: ans.cells.slice(), norms: ans.norms};\n          }\n          return cellsRecord(scores.get(tagOf(image)));\n        } finally { rows.release(); }\n      });\n    },',
      '    *measurePairSteps(imageA, imageB, want = {}) {\n      const value = yield* unit(\'unified-look-pair\', () => measurePair(imageA, imageB, want));\n      return typeof value?.next === \'function\' ? yield* value : value;\n    },\n    *measureSteps(image, want = {}) {\n      const value = yield* unit(\'unified-look\', () => measure(image, want));\n      return typeof value?.next === \'function\' ? yield* value : value;\n    },');
    next = sub(next,
      '    if (over || !helpable || !(image.recipe && image.lazyStrategy && image.rates && !image.ycbcr && rebuildable(image) && !journaling() &&\n        offloading(\'score-band\') && offloadWorkers() >= 1)) return packageField(image, want, refNorms);\n    if (image.width !== width || image.height !== height) throw fault(\'JXL_INTERNAL\', \'unified measure: dimensions\');\n    const stepRows = adaptiveScoreBandRows(height, offloadWorkers()), stride = Math.ceil(width / 8);\n    const count = Math.ceil(height / stepRows), ahead = Math.min(count, offloadWorkers() + 1), tasks = new Map(), lookId = {};\n    const hasAlpha = !!image.recipe.base?.alpha;\n    if (zoneStorage && (zoneStorage.alpha !== hasAlpha || zoneStorage.count !== ahead || zoneStorage.stepRows !== stepRows)) { zoneStorage.destroy(); zoneStorage = null; }\n    zoneStorage ??= scoreBandStorage(width, height, ahead, bandRecipe, hasAlpha, stepRows);\n    const storage = zoneStorage;\n    const taskAt = k => {\n      const y0 = k * stepRows, y1 = Math.min(height, y0 + stepRows), task = storage.take({data, recipe: image.recipe, look: lookId, y0, y1, rated: 2});\n      tasks.set(k, task);\n      return task;\n    };\n    const striped = !cells && !!pixels && height > 512 && pyramid.pyrHeight > 3;\n    let finished = false;\n    try {\n      const meter = striped ? null : pairFor(cells, true);\n      yield {offload: \'prefetch\', tasks: Array.from({length: ahead}, (_, k) => taskAt(k))};\n      for (let k = 0; k < count; k++) {\n        const task = tasks.get(k), made = yield {offload: \'run\', task};\n        check();\n        const {y0, y1} = task, rows = y1 - y0, rated = made?.rates instanceof Float64Array && made.rates.length === stride * Math.ceil(rows / 8);\n        tasks.delete(k);\n        const box = made && rated ? (storage.receive(task, made), made) : storage.lost(task);\n        if (made && rated) image.rates.set(made.rates, (y0 / 8) * stride);\n        else bandedOutputs(image, stepRows, null, null, y0, y1, {package: box.pack, native: box.own});\n        if (striped) {\n          pixels.set(box.pack, y0 * width * 4);\n        } else {\n          // push copies the rows (read()), so the band\'s storage goes back before the next one is asked for.\n          for (let y = y0; y < y1; y += BAND_ROWS) {\n            const n = Math.min(BAND_ROWS, y1 - y), from = (y - y0) * width * 4, to = from + n * width * 4;\n            if (pixels) pixels.set(box.pack.subarray(from, to), y * width * 4);\n            meter.push(y, n, data.subarray(y * width * 4, (y + n) * width * 4), box.pack.subarray(from, to));\n          }\n        }\n        storage.release(box);\n        if (k + ahead < count) yield {offload: \'prefetch\', tasks: [taskAt(k + ahead)]};\n      }\n      check();\n      if (striped) {\n        releasePair();\n        const packRows = (y, n) => { const from = y * width * 4, to = from + n * width * 4; return {refRows: data.subarray(from, to), packageRows: pixels.subarray(from, to)}; };\n        const [answer] = yield* unifiedRebuildStrips(data, width, height, pyramid, {\n          ppd: 25.23, asymC0: 1, asymStrength: 0.45, bandRows: BAND_ROWS, ...(poolTiles && {poolTiles}),\n        }, packRows, offloadWorkers(), check, stripStore, true);\n        check();\n        finished = true;\n        return lookOf(answer, true);\n      }\n      const answer = meter.finish([], 0, null, refNorms?.weights ?? null);\n      pairComplete = true;\n      finished = true;\n      return cells ? {...fieldOf(image, answer, null, refNorms), pixels: !!pixels} : lookOf(answer, !!pixels);\n    } finally {\n      tasks.clear();\n      if (!finished) { releasePair(); storage.destroy(); zoneStorage = null; }\n    }',
      '    return packageField(image, want, refNorms);');
    next = sub(next, '  const twinCpuField = image => {\n    const ref = twinReference(data, width, height);\n    if (!ref.bands) return null;\n    const rgba = !over && phoneGpuOn() && image?._ipPacked && width >= 8 && height >= 8 ? ipRebuildRgba(image) : readPackagePixels(image);\n    return twinField(ref, twinCandidate(ref, rgba));\n  };\n', '');
    next = sub(next, '    *cellsSteps(image, want = {cells: true}, norms = null) {\n      if (!journaling()) return yield* zoneCells(image, want, norms);', '    *cellsSteps(image, want = {cells: true}, norms = null) {\n      return yield* zoneCells(image, want, norms);');
    next = sub(next,
      "import {unifiedMeterBands, unifiedMeterBandBytes, unifiedMeterStripMaskBytes, planPyramid25, finishJodFromBands, exactExp2} from './unified-meter.mjs';",
      "import {unifiedMeterBands, unifiedMeterBandBytes, planPyramid25, finishJodFromBands, exactExp2} from './unified-meter.mjs'; const unifiedMeterStripMaskBytes = null;");
    next = sub(next, "import {unifiedRebuildStrips} from './photo-unified-strips.mjs';", 'const unifiedRebuildStrips = null;');
    next = sub(next, "import {offloading, offloadWorkers} from './offload.mjs';", 'const offloading = () => false, offloadWorkers = () => 0;');
    next = sub(next, "import {scoreBandStorage} from './photo-band-storage.mjs';", 'const scoreBandStorage = null;');
    next = sub(next, "import {bandRecipe} from './photo-layout-picture.mjs';", 'const bandRecipe = null;');
    next = sub(next, "import {adaptiveScoreBandRows} from './e8-allcores.mjs';", 'const adaptiveScoreBandRows = null;');
    next = sub(next,
      '  let stripReservation = 0;\n  if (pyramid.pyrHeight > 3) for (let from = 0; from < height; from += 512)\n    stripReservation += unifiedMeterStripMaskBytes(width, height, from, Math.min(height, from + 512)).reduce((sum, bytes) => sum + bytes, 0);\n  const stripStore = !journaling() && !plan?.known && cacheBudget >= shownReservation + stripReservation ? {masks: []} : null;',
      '  const stripStore = null;');
    next = sub(next,
      "    if (helpable && !journaling() && offloading('score-band') && offloadWorkers() > 0 && pyramid.pyrHeight > 3)\n      return helped(image, want, offloadWorkers());\n",
      '');
    next = sub(next,
      "    if (helpable && !journaling() && offloading('score-band') && offloadWorkers() > 0 && pyramid.pyrHeight > 3)\n      return helpedPair(imageA, imageB, offloadWorkers());\n",
      '');
    next = sub(next, '  const helpedPair = function* (imageA, imageB, helpers) {', '  const helpedPair = null, _unusedHelpedPair = false && function* (imageA, imageB, helpers) {');
    return sub(next, '  const helped = function* (image, want, helpers) {', '  const helped = null, _unusedHelped = false && function* (image, want, helpers) {');
  }
  if (path.endsWith('/unified-deadzone-map.mjs')) {
    return sub(text, "import {phoneGpuOn} from './int-phone.mjs';", 'const phoneGpuOn = () => false;');
  }
  if (path.endsWith('/meter-cell-twin.mjs')) {
    let next = sub(text, 'export const TWIN_AT = /* @__PURE__ */ Object.freeze({dkl: 0, logm: 2304, expf: 2560, soft: 2816, asym: 6913, end: 7938});', 'export const TWIN_AT = null;');
    next = sub(next, 'export function twinTableWords(', 'export const twinTableWords = null; function _unusedTwinTableWords(');
    next = sub(next, 'export function twinUpload(', 'export const twinUpload = null; function _unusedTwinUpload(');
    next = sub(next, 'export function twinFromWords(', 'export const twinFromWords = null; function _unusedTwinFromWords(');
    return sub(next, '  const stripMode = pyrHeight > 3;', '  const stripMode = false;');
  }
  if (path.endsWith('/photo-quality-search.mjs')) {
    let next = sub(text, 'function marginDoubt(scores, target) {', 'const marginDoubt = () => 0; function _unusedMarginDoubt(scores, target) {');
    next = sub(next, 'function undecided(tried, pass, options) {', 'const undecided = () => false; function _unusedUndecided(tried, pass, options) {');
    next = sub(next, '  const targetBound = () => targetDoubt ? marginDoubt({doubt: targetDoubt}, target) : 0;\n  const view = () => tried.map(t => ({q: t.q, m: margin(t.scores, target), d: (t.exact ? 0 : marginDoubt(t.scores, target)) + targetBound()}));', '  const targetBound = () => 0, view = () => tried.map(t => ({q: t.q, m: margin(t.scores, target), d: 0}));');
    next = sub(next, '  const settleProbe = function* (idx) {', '  const settleProbe = null, _unusedSettleProbe = false && function* (idx) {');
    next = sub(next, '  const settleStep = function* (pass) {', '  const settleStep = null, _unusedSettleStep = false && function* (pass) {');
    next = sub(next, '    if (!useTwo && undecided(view(), pass, options)) {', '    if (false) {');
    next = sub(next, '  const settleBest = function* (lim) {', '  const settleBest = null, _unusedSettleBest = false && function* (lim) {');
    next = sub(next, '  if (!stopped && probes > RESCUE_PROBES && settle === Infinity && best && tried.some(t => !meets(t.scores, target) && t.q < best.quality)) yield* settleBest(RESCUE_FROM);\n', '');
    next = sub(next, '      if (!useTwo) yield* settleStep(meets(tried[tried.length - 1].scores, target));\n', '');
    return sub(next, '  if (best && Number.isFinite(settle)) yield* settleBest(settle);\n', '');
  }
  if (path.endsWith('/photo-twin-cells.mjs')) {
    let next = sub(text, "import {phoneGpuOn, ipRebuildRgba} from './int-phone.mjs';", 'const phoneGpuOn = () => false, ipRebuildRgba = null;');
    next = sub(next, "import {trialDue, tryStage, leftDevice} from './device-trial.mjs';", 'const trialDue = () => false, tryStage = null, leftDevice = () => true;');
    next = sub(next, '  if (phoneGpuOn() && picture?._ipPacked && width >= 8 && height >= 8) {', '  if (false) {');
    return sub(next,
      "  const req = {gpu: {kind: 'meter-twin', ref, rgbaList: rgbas, held}};\n  let sums = !device || leftDevice('meter-twin', pixels) ? null\n    : trialDue('meter-twin', pixels) ? yield* tryStage('meter-twin', pixels, req, function* () { return cpu(); })\n    : yield req;\n  if (!Array.isArray(sums) || sums.length !== ids.length) sums = cpu();",
      '  const sums = cpu();');
  }
  if (path.endsWith('/photo-plane-search.mjs')) {
    let next = sub(text, "import {offloading, offloadWorkers, callerIsSlow, noteCallerPace} from './offload.mjs';", 'const offloading = () => false, offloadWorkers = () => 0, callerIsSlow = () => false, noteCallerPace = null;');
    next = sub(next, "import {trialDue, tryStage, leftDevice} from './device-trial.mjs';", 'const trialDue = () => false, tryStage = null, leftDevice = () => true;');
    next = sub(next, "import {perceptualMaskField, maskWeights} from './photo-mask.mjs';", "import {perceptualMaskField} from './photo-mask.mjs'; const maskWeights = null;");
    next = sub(next, "import {turn} from './turn.mjs';\n", '');
    next = sub(next, "import {phoneGpuOn, ipPriceShapes, IP_SHAPE_IDS} from './int-phone.mjs';", 'const phoneGpuOn = () => false, ipPriceShapes = null, IP_SHAPE_IDS = null;');
    return sub(next,
      'export function* planeSearchLayoutSteps(base, width, height, options, signal) {\n  options = strategyTeachingOptions(options, base);\n  const stride = base.components[0].stride, rows = base.components[0].rows, bands = [];',
      'export function* planeSearchLayoutSteps(base, width, height, options, signal) {\n  options = strategyTeachingOptions(options, base);\n  const rows = base.components[0].rows, bands = [];\n  const computedMask = options.maskWeight ?? base.maskWeight ?? base.devicePlanes?.maskWeight ?? null;\n  const search = {...options, maskWeight: computedMask ?? maskOf(base)};\n  for (let by = 0; by < rows; by += 32) {\n    check(signal);\n    bands.push(yield* unit(\'shape-band\', () => xybStrategies(base, width, height, {...search, priceOnly: true, chooseOnly: true, regionRows: [by, by + 32]})));\n  }\n  return strategyRowsLayout(bands);\n}\nfunction* _unusedPlaneSearchLayoutSteps(base, width, height, options, signal) {\n  options = strategyTeachingOptions(options, base);\n  const stride = base.components[0].stride, rows = base.components[0].rows, bands = [];');
  }
  if (path.endsWith('/photo-plane-levels.mjs')) {
    let next = sub(text, "import {phoneGpuOn, ipQuantizeImage} from './int-phone.mjs';", 'const phoneGpuOn = () => false, ipQuantizeImage = null;');
    return sub(next, "import {leftDevice} from './device-trial.mjs';", 'const leftDevice = () => true;');
  }
  if (path.endsWith('/v7/kernels-ready.mjs')) {
    return sub(text, "import {checkKernelsFirst} from './webgpu.mjs';", 'const checkKernelsFirst = () => {};');
  }
  if (path.endsWith('/v7/capture-support.mjs')) {
    return sub(text, "import {webgpuUsable} from './webgpu.mjs';", 'const webgpuUsable = () => false;');
  }
  if (path.endsWith('/varblock-measured.mjs')) {
    let next = sub(text, "import {phoneGpuOn} from './int-phone.mjs';", 'const phoneGpuOn = () => false;');
    next = sub(next,
      "  const costs = (yield {varblocks: {kind: 'costs', base, width, height, options: {...options, ids: ids.filter(id => !VB_LARGE.has(id))}}}) || null;",
      '  const costs = null;');
    next = sub(next, '  let mapDoubt = 0;', '  const mapDoubt = 0;');
    next = sub(next, '      maps[pending[0].id] = reply.cells; mapDoubt = Math.max(mapDoubt, reply.doubt?.cells ?? 0);', '      maps[pending[0].id] = reply.cells;');
    next = sub(next, '        mapDoubt = Math.max(mapDoubt, replies[k].doubt?.cells ?? 0);\n', '');
    next = sub(next, '    maps[id] = init ?? reply.cells; if (reply) mapDoubt = Math.max(mapDoubt, reply.doubt?.cells ?? 0);', '    maps[id] = init ?? reply.cells;');
    next = sub(next, '    mapDoubt, totalDoubt: mapDoubt && MAP_TOTAL_DOUBT, ...extra});', '    ...extra});');
    next = sub(next, '    const regions = choice.open.map(({bx, by, size}) => ({x0: bx * 8, y0: by * 8, x1: Math.min(width, (bx + size) * 8), y1: Math.min(height, (by + size) * 8)}));\n', '');
    next = sub(next, '        mapDoubt = 0;\n', '');
    next = sub(next, '    if (mapDoubt) {', '    if (false) {');
    return sub(next,
      '        const whole = mapDoubt ? yield {exact: {kind: \'whole\', image: xybStrategies(base, width, height, {...options, force: 0, maps: null}).image, p}} : {cells: maps[0]};',
      '        const whole = {cells: maps[0]};');
  }
  if (path.endsWith('/look-scale-data.mjs')) {
    return sub(text,
      '  source: {"scale":"9d53d9aad22759630ab2054cebbfb58dcc62cbd82df5879041032dbb92752de7","residuals":"8e8e8d393914ab9541385a388d871040cb62f001a8d3482b8712c8b95bb03719","empty":[]},',
      '  source: {"scale":"9d53d9aad22759630ab2054cebbfb58dcc62cbd82df5879041032dbb92752de7"},');
  }
  if (path.endsWith('/unified-look-scale.mjs')) {
    let next = sub(text,
      "export const UNVALIDATED_UNIFIED_LOOK = /* @__PURE__ */ Object.freeze({\n  id: 'unvalidated-historical-anchors', status: 'unvalidated',\n  knots: /* @__PURE__ */ Object.freeze(/* @__PURE__ */ [\n    [9.72, 84.132846075], [9.81, 85.82950024499999], [9.88, 87.88],\n    [9.91, 88.9], [9.94, 89.93], [9.97, 91.98], [10, 100],\n  ].map(row => Object.freeze(row))),\n});",
      'export const UNVALIDATED_UNIFIED_LOOK = null;');
    return sub(next,
      "export function fittedUnifiedLookScale(table = LOOK_SCALE) {\n  const source = table?.source, digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);\n  if (table?.status !== 'fitted' || !digest(source?.scale) || !digest(source?.residuals) ||\n      !Array.isArray(source.empty) || source.empty.length ||\n      !['rebuild', 'floor', 'vuln', 'large', 'hard', 'region', 'wide', 'mosaic', 'slope'].every(group => {\n        const pair = table.residuals?.[group];\n        return Array.isArray(pair) && pair.length === 2 && pair.every(value => Number.isFinite(value) && value >= 0);\n      })) throw new TypeError('unified look: complete fitted scale and residuals required');\n  return createUnifiedLookScale({id: 'fitted:' + source.scale, status: 'calibrated', knots: table.knots});\n}",
      "export function fittedUnifiedLookScale(table = LOOK_SCALE) { return createUnifiedLookScale({id: 'fitted:' + table.source.scale, status: 'calibrated', knots: table.knots}); }");
  }
  if (path.endsWith('/photo-quality-table.mjs')) {
    let next = sub(text, '].map((target, quality) => Object.freeze([quality, target])));', ']);');
    next = sub(next, 'const lower = Math.floor(quality), value = QUALITY_TARGETS[lower][1];\n  return lower === 100 ? value : value + (quality - lower) * (QUALITY_TARGETS[lower + 1][1] - value);',
      'const lower = Math.floor(quality), value = QUALITY_TARGETS[lower];\n  return lower === 100 ? value : value + (quality - lower) * (QUALITY_TARGETS[lower + 1] - value);');
    return sub(next, 'QUALITY_TARGETS[92][1]', 'QUALITY_TARGETS[92]');
  }
  if (path.endsWith('/v7/ordinary-still-window.mjs')) {
    let next = sub(text, "import {S2_LOOK} from '../look-table.mjs';\n", '');
    next = sub(next, "import {lookReference, lookReferenceLinear, lookWhole, lookTiles, lookTileStream, prepareLook, over, overFrom} from '../photo-look.mjs';", "import {lookReference, lookWhole, lookTiles, prepareLook, over, overFrom} from '../photo-look.mjs'; const lookReferenceLinear = null, lookTileStream = null;");
    next = sub(next, "import {finitePlanes} from '../ssimulacra2-input.mjs';", 'const finitePlanes = null;');
    next = sub(next, "import {linearFromTransform} from '../color-bytes.mjs';", 'const linearFromTransform = null;');
    next = sub(next, "import {P3_TRANSFORM} from '../color-transform.mjs';", 'const P3_TRANSFORM = null;');
    next = sub(next, "import {packFloorStrip, saveFloorStrips, clearFloorStrips} from '../photo-split.mjs';", 'const packFloorStrip = null, saveFloorStrips = null, clearFloorStrips = null;');
    next = sub(next, "import {sampleThreads} from '../photo-look-meter.mjs';", 'const sampleThreads = null;');
    next = sub(next, "import {joinedBand, ownedStrip} from '../band-rows.mjs';", "import {joinedBand} from '../band-rows.mjs'; const ownedStrip = null;");
    next = subAll(next, 'effort >= 1 && effort <= 5', 'effort >= 1');
    next = sub(next, 'function evalProbeOnWin(sharedState, ref, win, probe, wide) {', 'function evalProbeOnWin(sharedState, ref, win, probe) { const wide = false;');
    next = sub(next, 'function calibratedVulnMargin(intent, facts, wide) {', 'function calibratedVulnMargin(intent, facts) { const wide = false;');
    next = sub(next, '  const threads = S2_LOOK ? null : sampleThreads(width * height);', '  const threads = null;');
    next = sub(next, '      if (s === undefined && threads) {', '      if (false) {');
    next = sub(next,
      "  const helperStep = uploadCacheBudget(width * height) >= (32 << 20) ? 64 : 32, sent = new Set();\n  const threaded = probe.splittable !== false && typeof stream.pushStrip === 'function' && stream.pushStrip(null, null, helperStep);\n  const step = threaded ? helperStep : 32;",
      '  const step = 32;');
    next = sub(next,
      '      if (threaded) {\n        for (let at = b0; at < b1; at += 64) if (!sent.has(at)) { sent.add(at); stream.pushStrip(at, ownedStrip(strip(at))); }\n        check();\n        continue;\n      }\n',
      '');
    next = sub(next, "import {STILL_MEASURED_EFFORT} from '../effort-level.mjs';\n", '');
    next = sub(next,
      '  const keepIfMatch = out => {\n    if (!(typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== \'undefined\' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) && lastFloor && out && out.lowFilteredOther === undefined && !out.lowBoth) {\n      const q = out.lowFilteredQuality ?? (out.quality >= 85 ? out.quality - 0.5 : out.quality);\n      if (q === lastFloor.quality) saveFloorStrips(data, lastFloor);\n    }\n    return out;\n  };',
      '  const keepIfMatch = out => out;');
    next = sub(next, '      return keepIfMatch(markFive(out, landed.s));', '      return keepIfMatch(out);');
    next = sub(next, '      return keepIfMatch(markFive(atOut(landed.q), landed.s));', '      return keepIfMatch(atOut(landed.q));');
    next = sub(next, '    if (landed.q === q0 && landed.s >= T && landed.s <= T + WHOLE.band) return keepIfMatch(markFive(decision, landed.s));\n    return keepIfMatch(landed.s >= T ? markFive(at(landed.q), landed.s) : {...at(top), lowFilteredQuality: undefined});', '    if (landed.q === q0 && landed.s >= T && landed.s <= T + WHOLE.band) return keepIfMatch(decision);\n    return keepIfMatch(landed.s >= T ? at(landed.q) : {...at(top), lowFilteredQuality: undefined});');
    next = sub(next,
      '    if (!S2_LOOK) {\n      // The meter\'s arm lands on the whole picture from either side (landOnWhole): the coefficients\' slope moves the first step.\n      const landed = landOnWhole(q => look({...atOut(q), coeffOneCheck: true}, whole, false, writtenUnder), curQ, score0, T, 99.3, 36, over(\'slope\', Math.max(0.38, coeffSlope)), landing);\n      return keepIfMatch(atOut(landed.q));\n    }\n    let baseQ = curQ;\n    if (score0 < floorTarget(0.22)) {\n      const need = (floorTarget(0.42) - score0) / over(\'slope\', Math.max(0.38, coeffSlope));\n      baseQ = Math.min(99.3, Math.round((curQ + need) * 100) / 100);\n      if (score0 >= T) baseQ = Math.min(coeffCapQ, baseQ);\n      // The meter\'s arm: a file lifted from under T is read where it lands, at most twice (ruling 560).\n      else if (!(typeof __RAPIER_JXL_S2_LOOK__ !== \'undefined\' && __RAPIER_JXL_S2_LOOK__ === true)) for (let reads = 0, q0 = curQ, s0 = score0; reads < 2 && baseQ < 99.3; reads++) {\n        const s1 = look({...clean, coeffOneCheck: true, quality: Math.min(top, Math.round((baseQ + 0.5) * 100) / 100), lowFilteredQuality: baseQ}, whole);\n        if (!(s1 < T)) break;\n        const rise = Math.max(over(\'slope\', 0.2), (s1 - s0) / Math.max(0.05, baseQ - q0));\n        q0 = baseQ; s0 = s1;\n        baseQ = Math.min(99.3, Math.round((q0 + Math.max(0.05, (floorTarget(0.42) - s1) / rise)) * 100) / 100);\n      }\n    } else if (score0 > floorTarget(0.46) && !(Number.isFinite(vScore0) && vScore0 < T - TILE_UNDER + 0.35)) {\n      const drop = (score0 - floorTarget(0.28)) / over(\'slope\', Math.max(0.58, coeffSlope * 1.15));\n      baseQ = Math.max(36, Math.min(coeffCapQ, Math.round((curQ - drop) * 100) / 100));\n      if (!flat && curQ >= 85 && baseQ < 85 && score0 < floorTarget(2.2)) baseQ = 85;\n    }\n    if (Number.isFinite(vScore0) && vScore0 < T - TILE_UNDER + 0.12) {\n      const tileLift = (T - TILE_UNDER + 0.18 - vScore0) / over(\'slope\', Math.max(0.45, coeffSlope * 0.8));\n      baseQ = Math.min(99.3, Math.max(baseQ, Math.round((curQ + tileLift) * 100) / 100));\n    }\n    const nextQ = baseQ;\n    return keepIfMatch(atOut(nextQ));',
      '    const landed = landOnWhole(q => look({...atOut(q), coeffOneCheck: true}, whole, false, writtenUnder), curQ, score0, T, 99.3, 36, over(\'slope\', Math.max(0.38, coeffSlope)), landing);\n    return atOut(landed.q);');
    next = sub(next,
      '  if (!S2_LOOK) {\n    // Above 0.92 a landing reads the effort\'s own picture too, and keeps the lower (the S2 arm\'s step-down check, below).\n    const own = intent > 0.92 + 1e-9, q0 = measured.quality;\n    const at = q => ({...measured, quality: q, ...(measured.lowFilteredQuality !== undefined &&\n      {lowFilteredQuality: Math.min(top, Math.round((measured.lowFilteredQuality + q - q0) * 100) / 100)})});\n    const reading = x => own ? Math.min(look(x, whole), look(x, whole, true)) : look(x, whole);\n    const slope = over(\'slope\', Math.max(0.5, 0.9 + 0.02 * (q0 - 70))), sampler = tileSampler(data, width, height, check, held);\n    let landed;\n    try {\n      if (sampler) {\n        const tiles = (x, o) => sampler.read((o ? \'o\' : \'e\') + x.quality, floorProbes(data, width, height, x, memo, effort, o));\n        landed = landSampled(q => own ? Math.min(tiles(at(q), false), tiles(at(q), true)) : tiles(at(q), false), q => reading(at(q)),\n          () => sampler.refit(held.whole?.last), q0, T, top, 8, slope);\n      } else {\n        const s0 = reading(measured);\n        landed = s0 >= T && s0 <= T + WHOLE.band ? {q: q0, s: s0} : landOnWhole(q => reading(at(q)), q0, s0, T, top, 8, slope);\n      }\n    } finally { sampler?.release(); }\n    data.ahead?.(0, 0);\n    // Within the band at its own quality the decision stands as it was, its other candidates kept.\n    if (landed.q === q0 && landed.s >= T && landed.s <= T + WHOLE.band) return keepIfMatch(decision);\n    return keepIfMatch(landed.s >= T ? at(landed.q) : {...at(top), lowFilteredQuality: undefined});\n  }\n  // At or over T the decision stands as it was, its other candidates kept: the coder still writes both and keeps the\n  // smaller (ordinary-still-policy.mjs acrossStep, bothPictures). Dropping them wrote the 1700 x 1200 upload at q82,\n  // effort 3, from 84.5 alone (184,418 B, libjxl 76.20) where 85.07 writes 180,281 B (76.67), both over T 76.03.\n  if (score >= T) {\n    // A landed decision (efforts 2-5) well over T steps down with the floor\'s slope (aim T + 0.3), once, twice at effort 5 where the\n    // second reading is still over T + 0.6, and keeps each lower file where its whole reading is at or over T + LAND_KEEP.\n    // Above 0.92 the file kept after a step is read once more on the effort\'s own picture (ruling 257: a measured effort\n    // never claims a predicted look), and where that reads under T + LAND_KEEP the step before is kept: effort 3\'s probe\n    // read op17 (HJ4\'s open phone, 1,280 px) at q97.34, effort 5, 92.30 where the file it wrote read 91.91 against T 91.98\n    // (verify refused it), its own picture 91.95.\n    let best = decision, before = decision, cur = d, reading = score, prevQ = NaN, prevS = NaN;\n    const stepAim = floorTarget(0.3);\n    const keepBar = T + over(\'rebuild\', LAND_KEEP) - shownUnder;\n    const maxLandSteps = skipVuln ? Math.max(decision.landSteps ?? 0, 5) : (decision.landSteps ?? 0);\n    if (!(typeof __RAPIER_JXL_UPLOAD__ !== \'undefined\' && __RAPIER_JXL_UPLOAD__ === true)) for (let step = 0; step < maxLandSteps && reading > floorTarget(0.6); step++) {\n      const defSlope = over(\'slope\', Math.max(0.5, 0.9 + 0.02 * (cur.quality - 70)));\n      // A small single-group picture steps on the slope its own readings show (SMALL-PICTURES).\n      const empSlope = skipVuln && Number.isFinite(prevQ) && prevQ - cur.quality > 0.15 ? (prevS - reading) / (prevQ - cur.quality) : NaN;\n      const fall = (reading - stepAim) / (Number.isFinite(empSlope) ? Math.max(0.08, Math.min(2.5, empSlope)) : defSlope);\n      const lowerQ = Math.round((cur.quality - fall) * 100) / 100;\n      const lower = {...cur, quality: lowerQ,\n        ...(cur.lowFilteredQuality !== undefined && {lowFilteredQuality: Math.round((cur.lowFilteredQuality - fall) * 100) / 100})};\n      if (!(lower.quality > 8)) break;\n      const next = scoreWhole(lower);\n      if (!(next >= keepBar)) break;\n      prevQ = cur.quality; prevS = reading;\n      before = best; best = cur = lower; reading = next;\n    }\n    if (best !== decision && intent > 0.92 + 1e-9 && !(scoreWhole(best, true) >= keepBar)) best = before;\n    data.ahead?.(0, 0); return keepIfMatch(best);\n  }\n  for (let step = 0; score < T && step < FLOOR.steps && d.quality < top; step++) {\n    const rise = Math.min(top, d.quality + (floorTarget(FLOOR.aim) - score) / over(\'slope\', Math.max(0.5, 0.9 + 0.02 * (d.quality - 70)))) - d.quality;\n    d = {...d, quality: Math.round((d.quality + rise) * 100) / 100,\n      ...(d.lowFilteredQuality !== undefined && {lowFilteredQuality: Math.min(top, Math.round((d.lowFilteredQuality + rise) * 100) / 100)})};\n    score = scoreWhole(d);\n  }\n  data.ahead?.(0, 0);\n  const out2 = score >= T || d.quality >= top ? d : {...d, quality: top, lowFilteredQuality: undefined}; return keepIfMatch(out2);',
      '  const own = intent > 0.92 + 1e-9, q0 = measured.quality;\n  const at = q => ({...measured, quality: q, ...(measured.lowFilteredQuality !== undefined &&\n    {lowFilteredQuality: Math.min(top, Math.round((measured.lowFilteredQuality + q - q0) * 100) / 100)})});\n  const reading = x => own ? Math.min(look(x, whole), look(x, whole, true)) : look(x, whole);\n  const slope = over(\'slope\', Math.max(0.5, 0.9 + 0.02 * (q0 - 70))), sampler = tileSampler(data, width, height, check, held);\n  let landed;\n  try {\n    if (sampler) {\n      const tiles = (x, o) => sampler.read((o ? \'o\' : \'e\') + x.quality, floorProbes(data, width, height, x, memo, effort, o));\n      landed = landSampled(q => own ? Math.min(tiles(at(q), false), tiles(at(q), true)) : tiles(at(q), false), q => reading(at(q)),\n        () => sampler.refit(held.whole?.last), q0, T, top, 8, slope);\n    } else {\n      const s0 = reading(measured);\n      landed = s0 >= T && s0 <= T + WHOLE.band ? {q: q0, s: s0} : landOnWhole(q => reading(at(q)), q0, s0, T, top, 8, slope);\n    }\n  } finally { sampler?.release(); }\n  data.ahead?.(0, 0);\n  if (landed.q === q0 && landed.s >= T && landed.s <= T + WHOLE.band) return decision;\n  return landed.s >= T ? at(landed.q) : {...at(top), lowFilteredQuality: undefined};');
    next = subAll(next, "typeof data.rect === 'function'", 'false');
    next = subAll(next, "typeof data.rect !== 'function'", 'true');
    let _ext3__v7_ordinary_still_window_mjs = next.replace(/\bS2_LOOK\b/g, "(typeof __RAPIER_JXL_S2_LOOK__ !== 'undefined' && __RAPIER_JXL_S2_LOOK__ === true)");
    _ext3__v7_ordinary_still_window_mjs = sub(_ext3__v7_ordinary_still_window_mjs, "import {settledFacts, settledWideFacts} from './low-intent-quality.mjs';", "import {settledFacts} from './low-intent-quality.mjs';");
    _ext3__v7_ordinary_still_window_mjs = sub(_ext3__v7_ordinary_still_window_mjs, '  const owned = settledFacts.has(data) || settledWideFacts.has(data);', '  const owned = settledFacts.has(data);');
    return _ext3__v7_ordinary_still_window_mjs;
  }
  if (path.endsWith('/v7/ordinary-still-policy.mjs')) {
    let next = sub(text, "import {photoIntentReader} from '../photo-intent.mjs';", 'const photoIntentReader = null;');
    next = sub(next, "import {lowIntentFacts, lowIntentDecision, lowPhotoReading, p3StillQuality, coeffLookEligibleFacts} from './low-intent-quality.mjs';", "import {lowIntentFacts, lowIntentDecision, coeffLookEligibleFacts} from './low-intent-quality.mjs'; const lowPhotoReading = null, p3StillQuality = null;");
    next = sub(next, "import {admitSampleFormat, statedSpace} from '../admit-samples.mjs';", 'const admitSampleFormat = null, statedSpace = null;');
    next = sub(next, "import {srgbView} from '../color-bytes.mjs';", 'const srgbView = null;');
    next = sub(next, "import {P3_TRANSFORM} from '../color-transform.mjs';", 'const P3_TRANSFORM = null;');
    next = sub(next, "import {profileTransform} from '../icc-transform.mjs';", 'const profileTransform = null;');
    next = sub(next, "import {S2_LOOK, lookMetadata} from '../look-table.mjs';", "import {lookMetadata} from '../look-table.mjs';");
    next = sub(next,
      "import {needsStillWindow, needsWideWindow, ownedStillWindow, ordinaryStillWindow, ordinaryStillWindowNow, earlierStillWindow, stillFloor, stillFloorSync,\n  windowsReady, releaseWindows, windowsNow, stillWindowNow, retainedStillWindow, stillFloorNow, releaseSharedWindowState} from './ordinary-still-window.mjs';",
      "import {needsStillWindow, ownedStillWindow, ordinaryStillWindowNow, stillFloorSync,\n  windowsReady, releaseWindows, windowsNow, stillWindowNow, retainedStillWindow, stillFloorNow, releaseSharedWindowState} from './ordinary-still-window.mjs'; const needsWideWindow = null, ordinaryStillWindow = null, earlierStillWindow = null, stillFloor = null;");
    next = sub(next, "import {prepareKernels, ensureKernels} from '../kernels.mjs';\n", '');
    next = sub(next,
      'export function ordinaryStillDecision(intent, picture, {exactAllowed = true, facts: suppliedFacts, effort, filteredStill = false, wide = false, stated = false, fifthStart = false, jpeg, shared: sharedLow = true, measuringEffort = MEASURED_EFFORT} = {}) {',
      'export function ordinaryStillDecision(intent, picture, {exactAllowed = true, facts: suppliedFacts, effort, filteredStill = false, fifthStart = false, jpeg, shared: sharedLow = true, measuringEffort = MEASURED_EFFORT} = {}) { const wide = false, stated = false;');
    next = sub(next, '      if (native.cap && native.cap.quality < decision.quality - 0.011) {', '      if (false) {');
    next = sub(next, '    if (capQ !== undefined) {', '    if (false) {');
    next = sub(next,
      '    destroy() { closed = true; pending = null; later = null; reader?.destroy(); },',
      '    destroy() { closed = true; pending = null; later = null; },');
    next = sub(next, '  }; else return {', '  }; if (false) return {');
    return next.replace(/\bS2_LOOK\b/g, "(typeof __RAPIER_JXL_S2_LOOK__ !== 'undefined' && __RAPIER_JXL_S2_LOOK__ === true)");
  }
  if (path.endsWith('/capture-codec.mjs')) {
    let next = sub(text, 'const rank = rct < 0 && !L.gradient && !L.learnOnly &&', 'const rank = rct < 0 && !L.gradient &&');
    next = sub(next, 'L.deviceTrees && tools.trees.steps', 'false');
    next = sub(next, '  if (steerNine && L.learnedNine && !L.groupWp && !first.palette && shape.colour === 3 &&', '  if (false && steerNine && L.learnedNine && !L.groupWp && !first.palette && shape.colour === 3 &&');
    next = sub(next,
      "  if (!(typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__ === true) &&\n      single && plainGlobal && coding.helpers && !coding.gpu && !coding.trace && coding.maxError === 0 && L.noRuns &&",
      '  if (false &&');
    next = sub(next, 'L.forceLargeDim && !frame && !rows ? DIM : ', '');
    next = sub(next, 'L.deviceTrees && !frame && !rows && !journaling()', 'false');
    next = sub(next, 'const wholeOf = new WeakMap();', 'const wholeOf = /* @__PURE__ */ new WeakMap();');
    next = sub(next, 'const rowFactsOf = new WeakMap();', 'const rowFactsOf = /* @__PURE__ */ new WeakMap();');
    let _ext__capture_codec_mjs = sub(next, 'export function captureRowFacts(width, height) {', 'export const captureRowFacts = null; function _unusedCaptureRowFacts(width, height) {');
    _ext__capture_codec_mjs = sub(_ext__capture_codec_mjs, "const isRows = source => source !== null && typeof source === 'object' && typeof source.rows === 'function';", 'const isRows = () => false;');
    _ext__capture_codec_mjs = subAll(_ext__capture_codec_mjs, 'isRows(pixels)', 'false');
    _ext__capture_codec_mjs = subAll(_ext__capture_codec_mjs, 'isRows(source)', 'false');
    _ext__capture_codec_mjs = subAll(_ext__capture_codec_mjs, 'isRows(data)', 'false');
    _ext__capture_codec_mjs = sub(_ext__capture_codec_mjs, 'rows ? rowDim(rowFactsOf.get(pixels)) : ', '');
    _ext__capture_codec_mjs = subAll(_ext__capture_codec_mjs, 'rows ? wholeRows(pixels) : pixels', 'pixels');
    _ext__capture_codec_mjs = sub(_ext__capture_codec_mjs,
      "          else if (!rows) bytes = groupSections(section, pixels, pStride, px + x, py + y, w, h, shape, groupCoding);\n          else if (typeof pixels.rect === 'function') {\n            if (g + 1 < groups) { const [x2, y2, w2, h2] = groupRect(layout, width, height, g + 1, dim); pixels.ahead?.(y2 * width * 4, (y2 + h2) * width * 4, x2, w2); }\n            bytes = groupSections(section, pixels.rect(x, y, w, h), w, 0, 0, w, h, shape, groupCoding);\n          } else {\n            if (y !== bandY) { band = null; band = readRows(pixels, y, h); bandY = y; }\n            bytes = groupSections(section, band, width, x, 0, w, h, shape, groupCoding);\n          }",
      '          else bytes = groupSections(section, pixels, pStride, px + x, py + y, w, h, shape, groupCoding);');
    _ext__capture_codec_mjs = sub(_ext__capture_codec_mjs,
      'const tasked = (coding, frame, rows, placement) => !!L.groupTasks && coding.helpers && !frame && !rows && coding.maxError === 0 && !coding.trace && !coding.onPredictor && !placement.prefix && !journaling();',
      'const tasked = () => false;');
    _ext__capture_codec_mjs = sub(_ext__capture_codec_mjs, 'export function useCaptureSteer(fn) { steerNine = fn; }', 'export const useCaptureSteer = null;');
    if (process.env.JXL_TEACH !== '1') {
      _ext__capture_codec_mjs = sub(_ext__capture_codec_mjs, "const screens860 = () => !((typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true) && globalThis.__RAPIER_JXL_SCREENS_860__ === false);", 'const screens860 = () => true;');
      _ext__capture_codec_mjs = sub(_ext__capture_codec_mjs, "const L3_ANS_E3 = L3_ANS && {...L3_ANS, indexDepth: 28, tree: {split: 96, min: 128, nodes: 56}, prices: 8};", 'const L3_ANS_E3 = null;');
    }
    _ext__capture_codec_mjs = sub(_ext__capture_codec_mjs, "export const CAPTURE_SIZES = /* @__PURE__ */ Symbol('capture candidate sizes');", 'export const CAPTURE_SIZES = null;');
    _ext__capture_codec_mjs = sub(_ext__capture_codec_mjs, "export const CAPTURE_LIMIT = /* @__PURE__ */ Symbol('capture size limit');", 'export const CAPTURE_LIMIT = null;');
    _ext__capture_codec_mjs = sub(_ext__capture_codec_mjs, "const CAPTURE_PATCH_SLOT = Symbol('capture patch slot');", 'const CAPTURE_PATCH_SLOT = null;');
    _ext__capture_codec_mjs = sub(_ext__capture_codec_mjs, "export const CAPTURE_TRACE = /* @__PURE__ */ Symbol('capture byte trace');", 'export const CAPTURE_TRACE = null;');
    _ext__capture_codec_mjs = sub(_ext__capture_codec_mjs,
      "    oneFrame: !!base || level.oneFrame === true, reference: base === 'reference', timing: typeof __RAPIER_JXL_PROBES__ === 'undefined' ? options[CAPTURE_TIMING] : null, trace: typeof __RAPIER_JXL_PROBES__ === 'undefined' ? options[CAPTURE_TRACE] : null, effort, level, tools, sizes: options[CAPTURE_SIZES], ...(ansOverride && {ans: true}),",
      "    oneFrame: !!base || level.oneFrame === true, reference: base === 'reference', timing: null, trace: null, effort, level, tools, sizes: undefined, ...(ansOverride && {ans: true}),");
    _ext__capture_codec_mjs = sub(_ext__capture_codec_mjs,
      "    patchSlot: options[CAPTURE_PATCH_SLOT] === 1 && base !== 'reference' ? 1 : undefined}};",
      '    patchSlot: undefined}};');
    _ext__capture_codec_mjs = sub(_ext__capture_codec_mjs,
      '    const ui8 = yield* scaledSteps(captureFileSteps(data, width, height, {...options, effort: 8, [CAPTURE_SIZES]: undefined}), 0.85, 0.15);',
      '    const ui8 = yield* scaledSteps(captureFileSteps(data, width, height, {...options, effort: 8}), 0.85, 0.15);');
    _ext__capture_codec_mjs = sub(_ext__capture_codec_mjs,
      '  if (hasMemo(data) && coding.maxError === 0 && !options[CAPTURE_BASE] && !options[CAPTURE_FLOOR] && !(options[CAPTURE_LIMIT] > 0) && !options[CAPTURE_LEVEL] && options[CAPTURE_PATCHES] === undefined && options[CAPTURE_PATCH_SLOT] === undefined && !coding.gpu && !coding.helpers && !coding.timing && !coding.trace && !coding.onPredictor) {',
      '  if (hasMemo(data) && coding.maxError === 0 && !options[CAPTURE_BASE] && !options[CAPTURE_FLOOR] && !options[CAPTURE_LEVEL] && options[CAPTURE_PATCHES] === undefined && !coding.gpu && !coding.helpers) {');
    _ext__capture_codec_mjs = sub(_ext__capture_codec_mjs,
      '      if (hit) { setSmallCoding(smallActive); if (coding.sizes && hit.three !== undefined) coding.sizes.three = hit.three; return hit.bytes; }\n      requireCaptureKernels();\n      const runCoding = coding.sizes ? coding : {...coding, sizes: {}};',
      '      if (hit) { setSmallCoding(smallActive); return hit.bytes; }\n      requireCaptureKernels();\n      const runCoding = coding;');
    _ext__capture_codec_mjs = subAll(_ext__capture_codec_mjs,
      'if (bytes) setMemo(data, memoKey, {bytes, three: runCoding.sizes.three});',
      'if (bytes) setMemo(data, memoKey, {bytes});');
    _ext__capture_codec_mjs = sub(_ext__capture_codec_mjs,
      '  const outer = ceiling, limit = options[CAPTURE_LIMIT];\n  if (limit > 0) ceiling = limit - 1;\n  try {\n    const steps = smallestSteps({...coding, pixels: width * height}, c => captureSteps(data, width, height, colorSpace, c), true);\n    return limit > 0 ? yield* within(steps) : yield* steps;\n  } finally { shapeFloor = null; ceiling = outer; smallActive = heldSmall; setSmallCoding(heldSmall); }',
      '  try {\n    return yield* smallestSteps({...coding, pixels: width * height}, c => captureSteps(data, width, height, colorSpace, c), true);\n  } finally { shapeFloor = null; smallActive = heldSmall; setSmallCoding(heldSmall); }');
    _ext__capture_codec_mjs = sub(_ext__capture_codec_mjs,
      '      if (coding.sizes && (levels[i] === L3 || levels[i] === L3_ANS || levels[i] === L3_ANS_E3)) coding.sizes.three = coding.pixels <= SMALL_FLOOR ? best.length : bytes.length;\n',
      '');
    _ext__capture_codec_mjs = sub(_ext__capture_codec_mjs, 'export function captureStillShape(', 'export const captureStillShape = null; function _unusedCaptureStillShape(');
    _ext__capture_codec_mjs = sub(_ext__capture_codec_mjs, 'export function captureSingleCandidateBytes(', 'export const captureSingleCandidateBytes = null; function _unusedCaptureSingleCandidateBytes(');
    _ext__capture_codec_mjs = sub(_ext__capture_codec_mjs, 'export function* captureGroupSteps(', 'export const captureGroupSteps = null; function* _unusedCaptureGroupSteps(');
    _ext__capture_codec_mjs = sub(_ext__capture_codec_mjs,
      '  if (!(typeof __RAPIER_JXL_CAPTURE_LEAN__ !== "undefined" && __RAPIER_JXL_CAPTURE_LEAN__ === true) && !(typeof __RAPIER_JXL_UPLOAD__ !== \'undefined\' && __RAPIER_JXL_UPLOAD__ === true || typeof __RAPIER_JXL_JPEG__ !== \'undefined\' && __RAPIER_JXL_JPEG__ === true) && coding.level.orders) levels.push({...coding.level, morton: true});\n',
      '');
    return _ext__capture_codec_mjs;
  }
  if (path.endsWith('/capture-trees.mjs')) {
    let next = sub(text, '  if (!options?.device) return learnSampleSync(quantized, symbolSets, candidates, population, options);', '  if (true) return learnSampleSync(quantized, symbolSets, candidates, population, options);');
    next = sub(next, '  if (!grown.st?.device) return growSync(grown, splits);\n  return drive(growSteps(grown, splits));', '  return growSync(grown, splits);');
    next = sub(next, '  if (!options?.device) return learnSampledSync(plane, w, h, options, answer, entry);', '  if (true) return learnSampledSync(plane, w, h, options, answer, entry);');
    next = sub(next, '  if (raw?.device) return drive(treeSteps(plane, w, h, raw, answer, entry, prefixEntry));\n', '');
    next = sub(next,
      "  const prefixPair = prefixEntry && !journaling() && !options.clustered && !options.device &&\n    options.samples === 65536 && options.bins === 128 && options.depth === 12 && w * h >= Math.max(64, options.least) &&\n    Number.isSafeInteger(48 * Q * Math.min(w * h, options.samples) * (w * h));\n  const makePrefix = prefixPair && options.leaves === 128 && options.charge === 2;\n  const usePrefix = prefixPair && options.leaves === 64 && options.charge === 8;\n  let tree, key;\n  if (makePrefix || usePrefix) {\n    // The minimum gates this plane above. Once both rungs learn, it changes no sample or split.\n    key = JSON.stringify([options.leafBits, options.histBase, options.histSym, options.clusters,\n      Array.from(options.predictors), Array.from(options.properties), Array.from(options.referenceKinds)]);\n    const kept = prefixEntry.prefix;\n    if (usePrefix && kept && kept.key === key && kept.references.length === options.references.length &&\n        options.references.every((ref, i) => capturePlanesEqual(kept.references[i], ref))) {\n      tree = kept.tree && copyTree(kept.tree);\n    }\n  }\n  if (tree === undefined) {\n    if (makePrefix) options.prefix = {leaves: 64, extraCharge: 6, tree: undefined};\n    tree = learnSampledSync(plane, w, h, options, answer, entry);\n    if (makePrefix && options.prefix.tree !== undefined) {\n      prefixEntry.prefix = {key, references: options.references.map(r => r.slice()), tree: options.prefix.tree};\n    }\n  }",
      '  const tree = learnSampledSync(plane, w, h, options, answer, entry);');
    next = sub(next, '  if (options?.device) return drive(learnedModelSteps(plane, w, h, answer, options, references));\n', '');
    next = next.includes('export function* learnedModelSteps(')
      ? sub(next, 'export function* learnedModelSteps(', 'export const learnedModelSteps = null; function* _unusedLearnedModelSteps(')
      : sub(next, 'export function learnedModelSteps(', 'export const learnedModelSteps = null; function _unusedLearnedModelSteps(');
    next = sub(next,
      "  let best;\n  if (arenaMode) {\n    const clusteredActive = (!(typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__ === true) && (typeof __RAPIER_JXL_UPLOAD__ === 'undefined' || !__RAPIER_JXL_UPLOAD__) && (typeof __RAPIER_JXL_JPEG__ === 'undefined' || !__RAPIER_JXL_JPEG__)) && st.clustered;\n    const maxPrice = clusteredActive ? item.ownBits : item.ownBits - Math.max(0, Math.floor((options.charge || 0) * Q * count / population) - 1);\n    best = store.proposeArena(item.offset, total, item.histSlot, item.ownBits, keep, maxPrice);\n  } else {\n    const members = item.ids, answer = item.device;\n    best = answer === undefined || item.audit ? store.propose(members, item.hist, item.ownBits, keep)\n      : answer instanceof Uint32Array ? store.finish(members, item.hist, item.ownBits, answer) : item.taken ?? store.split(members, item.hist, item.ownBits, answer);\n    if (item.audit && !sameRecord(best, answer, st.columns)) st.auditFailed = true;\n    else if (item.audit && item.taken) best = item.taken;\n  }",
      '  const maxPrice = st.clustered ? item.ownBits : item.ownBits - Math.max(0, Math.floor((options.charge || 0) * Q * count / population) - 1);\n  const best = store.proposeArena(item.offset, total, item.histSlot, item.ownBits, keep, maxPrice);');
    next = sub(next,
      "  const hiHist = arenaMode ? store.histSlotSubarray(best.hiSlot, best.hi.selected) : best.high[best.hi.selected];\n  const loHist = arenaMode ? store.histSlotSubarray(best.loSlot, best.lo.selected) : best.low[best.lo.selected];\n  let ownHdr = item.ownHdr;\n  if (ownHdr === undefined) {\n    const ownHist = arenaMode ? store.histSlotSubarray(item.histSlot, item.choice.selected) : item.hist[item.choice.selected];\n    ownHdr = item.ownHdr = histHeaderBits(ownHist);\n  }",
      '  const hiHist = store.histSlotSubarray(best.hiSlot, best.hi.selected);\n  const loHist = store.histSlotSubarray(best.loSlot, best.lo.selected);\n  let ownHdr = item.ownHdr;\n  if (ownHdr === undefined) ownHdr = item.ownHdr = histHeaderBits(store.histSlotSubarray(item.histSlot, item.choice.selected));');
    next = sub(next,
      "  const device = ((typeof __RAPIER_JXL_CAPTURE_PHOTO__ === 'undefined' || !__RAPIER_JXL_CAPTURE_PHOTO__) && !(typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__ === true) && (typeof __RAPIER_JXL_UPLOAD__ === 'undefined' || !__RAPIER_JXL_UPLOAD__) && (typeof __RAPIER_JXL_JPEG__ === 'undefined' || !__RAPIER_JXL_JPEG__)) && (typeof __RAPIER_JXL_TEN_DEVICE__ === 'undefined' || __RAPIER_JXL_TEN_DEVICE__ === true) && typeof options.device === 'function' && typeof store.split === 'function' ? options.device : null;\n  const arenaMode = !(typeof __RAPIER_JXL_TEN_DEVICE__ === 'undefined' || __RAPIER_JXL_TEN_DEVICE__ === true) || !device;",
      '  const device = null, arenaMode = true;');
    next = sub(next,
      '  if (arenaMode) { first.offset = 0; first.histSlot = rootSlot; }\n  else {\n    first.ids = store.readArenaMembers(0, count);\n    first.hist = store.readArenaHistograms(rootSlot);\n  }',
      '  first.offset = 0; first.histSlot = rootSlot;');
    next = sub(next, 'function gradientPassesInt32(plane, w, h) {', 'const gradientPassesInt32 = () => false; function _unusedGradientPassesInt32(plane, w, h) {');
    return sub(next, 'export function sampleTreePrice(plane, w, h, options = {}, answer = null, references = []) {', 'export const sampleTreePrice = null; function _unusedSampleTreePrice(plane, w, h, options = {}, answer = null, references = []) {');
  }
  if (path.endsWith('/capture-ans.mjs')) {
    let next = sub(text, 'steps: learnedModelSteps', 'steps: null');
    return sub(next,
      '  const n = units.length, pre = wide ? PRE_WIDE : PRE, preCfg = wide ? PRE_CONFIG_WIDE : PRE_CONFIG;\n  const trials = wide ? 8 : 3, vCap = wide ? 4096 : 512;',
      '  const n = units.length, pre = PRE, preCfg = PRE_CONFIG, trials = 3, vCap = 512;');
  }
  if (path.endsWith('/photo-text-layers.mjs')) {
    let next = sub(text, "import {encodeLayersSteps} from './layers-core.mjs';\n", '');
    next = subAll(next, 'if (!direct)', 'if (false)');
    next = sub(next, "  let chosenIndirect = splitRaw.map((bytes, k) => ({bytes, x: boxes[k].x, y: boxes[k].y, blend: 'blend', source: 1, ...(k + 1 < boxes.length && {saveAs: 1})}));\n", '');
    return sub(next, "      chosenIndirect = [{bytes: oneBytes, x: whole.x, y: whole.y, blend: 'blend', source: 1}];\n", '');
  }
  if (path.endsWith('/photo-split.mjs')) {
    let next = sub(text, "import {lfCoder, lfCoderFor} from './lf-coding.mjs';", "import {lfCoderFor} from './lf-coding.mjs'; const lfCoder = null;");
    next = sub(next, "import {buildAnsCoding, ansGroupWriter, writeModularAnsHistograms} from './ans.mjs';", "import {buildAnsCoding, writeModularAnsHistograms} from './ans.mjs'; const ansGroupWriter = null;");
    next = sub(next, "import {TokenCounts, prefixGroupWriter, tokenCountsData, tokenCountsFrom} from './entropy.mjs';", "import {TokenCounts, tokenCountsData, tokenCountsFrom} from './entropy.mjs'; const prefixGroupWriter = null;");
    next = sub(next, "import {progressiveRequested} from './progressive-mode.mjs';", 'const progressiveRequested = () => false;');
    next = sub(next,
      "if (typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true) onCallEnd(() => { floorStrips = new WeakMap(); }, () => { floorStrips = new WeakMap(); });\n",
      '');
    next = sub(next, '  if (gaborish && !image && !split.highQ && !split.color && !split.screen && !smallPicture(width, height)) {', '  if (false) {');
    next = sub(next,
      '  const {key, width, height, quality, data, screen, gaborish, offset, color} = message;',
      '  const {key, width, height, quality, data, screen, gaborish, offset} = message, color = undefined;');
    next = sub(next,
      '  const rawPic = gaborish && color ? {...v6, ...GABORISH, tune: tunedPicture.tune, calibrationRow: tunedPicture.calibrationRow, ...color} : tunedPicture;',
      '  const rawPic = tunedPicture;');
    next = sub(next,
      "  const image = timed('colour-transform', () => message.prepacked ?? message.image?.() ?? (gaborish ? photoXYBBand(data, width, height, quality, message.pack ? {...picture, packed: true} : picture, offset)\n    : complete(photoXYBSteps(data, width, height, quality, color ? {...v6, fast: true, ...color, ...sdc} : screen ? {...v6, fast: true, calibrationRow: 'screen', ...sdc} : {...v6, fast: true, fastBand: true, packed: !!message.pack, ...sdc}))));",
      "  const image = timed('colour-transform', () => gaborish ? photoXYBBand(data, width, height, quality, {...picture, packed: true}, offset)\n    : complete(photoXYBSteps(data, width, height, quality, screen ? {...v6, fast: true, calibrationRow: 'screen', ...sdc} : {...v6, fast: true, fastBand: true, packed: true, ...sdc})));");
    next = sub(next,
      "  const back = message.giveBack && gaborish && data && data.byteOffset === 0 && data.buffer instanceof ArrayBuffer ? data.buffer : null;\n  return [{split: 'band', key, orderCounts, dc, cfl: image.cfl, meta, ...(back ? {pixels: back} : {})},\n    [...orderCounts.map(a => a.buffer), ...dc.map(a => a.buffer), image.cfl.x.buffer, image.cfl.b.buffer, ...(back ? [back] : [])]];",
      "  return [{split: 'band', key, orderCounts, dc, cfl: image.cfl, meta}, []];");
    next = sub(next,
      'const splitContexts = c => c ? {...c, bucketOf: v => { let b = 0; for (const t of c.thresholds) if (v > t) b++; return b; }, ...acContexts(c.map, c.numDc, c.numCtxs)} : blockContexts(new Int32Array(0), 0, false);',
      'const splitContexts = () => blockContexts(new Int32Array(0), 0, false);');
    next = sub(next,
      '  const basePicture = message.full && !message.upload ? {...v6, ...GABORISH} : uploadBandPicture(!!message.uploadFlat, grainOf(message.grain), quality);',
      '  const basePicture = uploadBandPicture(!!message.uploadFlat, grainOf(message.grain), quality);');
    next = sub(next, 'lumaDc: message.full ? Int32Array.from(dc[1]) : null', 'lumaDc: null');
    next = sub(next,
      'const splitBuckets = (band, contexts) => {\n  if (!band.lumaDc || !contexts.thresholds.length) return {lumaBuckets: null, lumaW: 0};',
      'const splitBuckets = () => {\n  if (true) return {lumaBuckets: null, lumaW: 0};');
    next = sub(next, '  const contexts = splitContexts(message.contexts), ladder = !!message.contexts;', '  const contexts = splitContexts(null), ladder = false;');
    next = sub(next, '  if (into) return null;', '  if (true) return null;');
    next = sub(next,
      '  const {key, frame} = message, band = held.get(key), model = frame ? frame.coding : message.model, sections = [], transfer = [];',
      '  const {key} = message, frame = null, band = held.get(key), model = message.model, sections = [], transfer = [];');
    next = sub(next,
      "  const bare = (typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true);\n  let groupWriter = null;\n  const writer = bare ? null : () => groupWriter ||= model.kind === 'prefix' ? prefixGroupWriter(model) : ansGroupWriter(model);\n  const coding = bare ? {model, flush: model.kind !== 'prefix'} : {model, write: (w, ctx, value) => writer().write(w, ctx, value), writeTokens: (w, ctxs, tokens, n) => writer().writeTokens(w, ctxs, tokens, n),\n    flush: model.kind === 'prefix' ? undefined : w => writer().flush(w), reset: () => groupWriter?.reset?.()};",
      "  const bare = true, coding = {model, flush: model.kind !== 'prefix'};");
    next = sub(next, '      else if (!bare && byKernels) coding.flush?.(w);\n', '');
    next = sub(next, '  if (!band.tokens) {', '  if (false) {');
    next = sub(next, 'function selectedDcCoder(effort, rung, ordinary = true) {', 'const selectedDcCoder = null; function _unusedSelectedDcCoder(effort, rung, ordinary = true) {');
    next = sub(next, 'export const raisedPlanLf = () => raisedLf ??= selectedDcCoder(6, \'rich\');', 'export const raisedPlanLf = null;');
    next = sub(next,
      "  const enabled = !(typeof __RAPIER_JXL_UPLOAD__ !== 'undefined' && __RAPIER_JXL_UPLOAD__ === true) &&\n    (lf === 3 || lf === null);\n  const picked = enabled && Array.isArray(lfGroup) ? mine.filter(g => lfGroup.includes(g)) : null;\n  const chosen = enabled && (picked ? picked.length > 0 : lfGroup >= 0 && mine.includes(lfGroup));",
      '  const picked = null, chosen = false;');
    next = sub(next, '  if (chosen && mine.length > (picked?.length ?? 1)) {', '  if (false) {');
    next = sub(next, "  if (chosen && lf === 3) selectedLf ??= selectedDcCoder(3, 'quick');\n  else if (chosen) selectedPlain ??= selectedDcCoder(3, 'quick', false);\n  const lfCoder = chosen ? (lf ? selectedLf : selectedPlain) : lf ? lfCoderFor(lf) : undefined;",
      '  const lfCoder = lf ? lfCoderFor(lf) : undefined;');
    if (process.env.JXL_TEACH !== '1') {
      next = sub(next,
        '  const sdc = message.smoothDc || message.smallDc ? {...(message.smoothDc && {smoothDc: true}), ...(message.smallDc && {smallDc: true, adaptiveLF: true})} : null;',
        '  const sdc = message.smallDc ? {smallDc: true, adaptiveLF: true} : null;');
      next = sub(next, 'smoothDc: !!smoothDc};', 'smoothDc: false};');
      next = sub(next, 'smoothDc: split.smoothDc, ', '');
    }
    return sub(next,
      'export const plainSampleSmaller = (data, width, height, quality, filteredQuality, smoothDc = false, effort) => {',
      'export const plainSampleSmaller = null; const _unusedPlainSampleSmaller = (data, width, height, quality, filteredQuality, smoothDc = false, effort) => {');
  }
  if (path.endsWith('/photo-rebuild.mjs')) {
    let next = sub(text, 'export const rebuildableUpsampled = image =>', 'export const rebuildableUpsampled = null; const _unusedRebuildableUpsampled = image =>');
    next = sub(next, 'export function enableRebuildGpu() { gpuEnabled = true; }', 'export const enableRebuildGpu = null;');
    next = sub(next,
      '  const inputsOn = gpuEnabled && inputs, renderedOn = gpuEnabled && rendered, onlyList = gpuEnabled && only ? [...only] : null, needBlocks = inputsOn || !!onlyList;',
      '  const inputsOn = false, renderedOn = false, onlyList = null, needBlocks = false;');
    next = sub(next,
      '  const factor = upsample && rebuildableUpsampled(image) && !inputsOn && !renderedOn && !onlyList ? image.upsampling : 1;',
      '  const factor = 1;');
    next = sub(next,
      'xyb: wantXYB = false, rendered = false, inputs = false, only = null, views = false, upsample = null, transform = null, sliceFrom = 0, sliceCount = -1} = {}) {',
      'views = false, sliceFrom = 0, sliceCount = -1} = {}) { const wantXYB = false, rendered = false, inputs = false, only = null, upsample = null, transform = null;');
    next = sub(next, '  const narrowArena = inputsOn && !image.wideCoefficients;', '  const narrowArena = false;');
    next = sub(next, '  const needPlanes = !inputsOn;', '  const needPlanes = true;');
    next = subAll(next, 'if (needBlocks)', 'if (false)');
    next = sub(next, '  if (inputsOn) {', '  if (false) {');
    next = sub(next, '  if (renderedOn) {', '  if (false) {');
    next = sub(next, '  if (factor !== 1) {', '  if (false) {');
    if (process.env.JXL_TEACH !== '1') {
      next = sub(next,
        '  const lfDequant = [0, 1, 2].map(c => image.xyb && image.smoothDc ? halfBits(xybDcBits(c, comps[c].quant[0], QS, true)) : half(comps[c].quant[0] / dcScale[c] / (255 * 8 * QS) * 128));',
        '  const lfDequant = [0, 1, 2].map(c => half(comps[c].quant[0] / dcScale[c] / (255 * 8 * QS) * 128));');
    }
    return sub(next, '  const up = upsample && image.upsampling > 1 && rebuildableUpsampled(image);', '  const up = false;');
  }
  if (path.endsWith('/photo-measure.mjs')) {
    let next = sub(text, "import {s2CellSums, s2CellMap} from './s2-cells.mjs';\n", '');
    next = sub(next,
      '    const cells = cellMap ? cellMap(cellReference().rgba, rgba, width, height) : s2CellMap(s2CellSums(cellReference(), {rgba}, width, height), width, height).cells;',
      '    const cells = cellMap(cellReference().rgba, rgba, width, height);');
    next = sub(next, '  measure.banded = (image, want = {}) => {', '  if (false) measure.banded = (image, want = {}) => {');
    return sub(next,
      "  const s2Of = (typeof __RAPIER_JXL_LIBJXL_S2__ !== 'undefined' && __RAPIER_JXL_LIBJXL_S2__ === false) ? () => s2 : want => {\n    const arithmetic = want.arithmetic ?? 'binary64';\n    if (arithmetic === 'binary64') return s2;\n    if (arithmetic !== 'libjxl') throw new Error('arithmetic: binary64 or libjxl');\n    return s2libjxl ??= ssimulacra2Reference(rawReference, width, height, {cacheBytes: 0, immutable: true, arithmetic});\n  };",
      '  const s2Of = () => s2;');
  }
  if (path.endsWith('/vardct.mjs')) {
    let next = sub(text, "import {blockContexts, contextsFromThresholds, acContexts, writeBlockContexts, write3DBlockContexts, learn3DBlockContexts, DESIGNS} from './vardct-contexts.mjs';", "import {blockContexts, contextsFromThresholds, acContexts, writeBlockContexts, DESIGNS} from './vardct-contexts.mjs'; const write3DBlockContexts = null, learn3DBlockContexts = null;");
    next = sub(next, "import {finishSections, assembleCodestream, writeTOC, codestreamFromParts, GROUP_DIM, GROUP_TOKENS, varDCTSectionCount} from './frame.mjs';", "import {finishSections, assembleCodestream, GROUP_DIM, GROUP_TOKENS, varDCTSectionCount} from './frame.mjs'; const writeTOC = null, codestreamFromParts = null;");
    next = sub(next, "import {writeImageHeader as _writeImageHeader} from './icc-write.mjs';", 'const _writeImageHeader = null;');
    next = sub(next, "import {offloading} from './offload.mjs';", 'const offloading = () => false;');
    next = sub(next, "import {ANS_STEP_SLACK} from './ans.mjs';", 'const ANS_STEP_SLACK = 0;');
    next = sub(next,
      "const CAPTURE_PHOTO = typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true;\nconst writeImageHeader = CAPTURE_PHOTO ? undefined : _writeImageHeader;",
      'const CAPTURE_PHOTO = true, writeImageHeader = undefined;');
    next = sub(next,
      "const TYPED_ARRAY = /* @__PURE__ */ (() => Object.getPrototypeOf(Uint8Array.prototype))();\nconst TYPED_LENGTH = /* @__PURE__ */ (() => Object.getOwnPropertyDescriptor(TYPED_ARRAY, 'length').get)();\nconst TYPED_BUFFER = /* @__PURE__ */ (() => Object.getOwnPropertyDescriptor(TYPED_ARRAY, 'buffer').get)();\nconst BUFFER_LENGTH = /* @__PURE__ */ (() => Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'byteLength').get)();",
      'const TYPED_LENGTH = null, TYPED_BUFFER = null, BUFFER_LENGTH = null;');
    next = sub(next, 'export function cachedLfSections(', 'export const cachedLfSections = null; function _unusedCachedLfSections(');
    next = sub(next,
      "  const plans = ans && planes.map((p, i) => planModularChannel(p.data, p.w, p.h, predictor, freqs[i]));\n  if (!ans) planes.forEach((p, i) => codeMetadataPlane(null, freqs[i], p, leaves[i]));\n  writeModularHeader(w, {useGlobalTree: false, transforms: []});\n  const ordered = writeTree(w, channelTree(leaves));\n  const header = ans ? new BitWriter(256) : w;\n  const histograms = writeChannelHistograms(header, ordered, freqs, l => leaves.indexOf(l));\n  if (ans) {",
      "  const plans = planes.map((p, i) => planModularChannel(p.data, p.w, p.h, predictor, freqs[i]));\n  writeModularHeader(w, {useGlobalTree: false, transforms: []});\n  const ordered = writeTree(w, channelTree(leaves));\n  const header = new BitWriter(256);\n  const histograms = writeChannelHistograms(header, ordered, freqs, l => leaves.indexOf(l));\n  {");
    next = sub(next,
      '  const cflInput = plan.cflMaps ?? (plan.cflGroups > 64 ? plan.cflGroups : null);\n  if (shared && (shared.jpeg !== jpeg || (shared.cflInput ?? null) !== cflInput))',
      '  const cflInput = null;\n  if (shared && shared.jpeg !== jpeg)');
    next = sub(next,
      '  const {width, height, components, alpha, auxiliary, xyb, strategyData, splineBits, useDCFrame, authoredOrderPasses} = jpeg, grey = components.length === 1;',
      '  const {width, height, components, alpha, xyb, strategyData, authoredOrderPasses} = jpeg, auxiliary = null, splineBits = null, useDCFrame = false, grey = false;');
    next = sub(next, '  const dcGroup = (g, part) => complete(dcGroupSteps(g, part));\n', '');
    next = sub(next,
      "  const cflFit = ((typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) || (typeof __RAPIER_JXL_RAPIER__ !== 'undefined' && __RAPIER_JXL_RAPIER__ === true) || !canCfl) ? null : jpeg.band ? (() => {\n    const tw = xsizeBlocks + 7 >> 3, th = ysizeBlocks + 7 >> 3, maps = givenCfl ? [givenCfl[0], givenCfl[1], new Uint8Array(groupsY), 1] : shared?.cflMaps || [new Int8Array(tw * th), new Int8Array(tw * th), new Uint8Array(groupsY)];\n    if (shared && !givenCfl) shared.cflMaps = maps;\n    const b0 = new Int16Array(32 * rawComps[0].stride * 64), b2 = new Int16Array(32 * rawComps[2].stride * 64);\n    return {comps: [{...rawComps[0], coeffs: b0}, rawComps[1], {...rawComps[2], coeffs: b2}], maps, tw, b0, b2};\n  })() : (shared ? (shared.cflFit ||= timed('jpeg:dc-context', () => fitJpegCfl(rawComps, xsizeBlocks, ysizeBlocks, groupsY, givenCfl))) : timed('jpeg:dc-context', () => fitJpegCfl(rawComps, xsizeBlocks, ysizeBlocks, groupsY, givenCfl)));\n  const comps = cflFit ? cflFit.comps : rawComps;",
      '  const cflFit = null, comps = rawComps;');
    next = sub(next,
      "    if (cflFit) for (let ty = 0; ty < ch; ty++) {\n      const r = (y0 >> 3) + ty;\n      if (!cflFit.maps[2][r >> 2]) bandOf(r >> 2);\n      for (let tx = 0; tx < cw; tx++) {\n        const at = r * cflFit.tw + (x0 >> 3) + tx;\n        colors[0][ty * cw + tx] = cflFit.maps[0][at]; colors[1][ty * cw + tx] = cflFit.maps[1][at];\n      }\n    } else if (!(typeof __RAPIER_JXL_JPEG__ !== 'undefined' && __RAPIER_JXL_JPEG__ === true) && (xyb || directRGB || ycbcr) && jpeg.cfl) copyVarDCTCorrelation(jpeg.cfl, x0, y0, cw, ch, colors);",
      '    if ((xyb || directRGB || ycbcr) && jpeg.cfl) copyVarDCTCorrelation(jpeg.cfl, x0, y0, cw, ch, colors);');
    next = sub(next, '  if (plan.lfGroup !== undefined) {', '  if (false) {');
    next = sub(next,
      "  const fineDc = !!((typeof __RAPIER_JXL_RECOMPRESS__ === 'undefined' || __RAPIER_JXL_RECOMPRESS__ === true) && plan.fineDc && jpeg.jpegReconstruction && !fast && !strategyData && layout.xsizeBlocks * layout.ysizeBlocks >= 256);\n  const wanted = fineDc ? Math.max(baseWanted, plan.fineDc === true ? 7 : plan.fineDc) : baseWanted;",
      '  const fineDc = false, wanted = baseWanted;');
    next = sub(next, "  const standard = jpeg.jpegReconstruction ? [] : ['standard'];", "  const standard = ['standard'];");
    next = subAll(next, 'counting.dcThresholds', 'false');
    next = sub(next, ', ...(contexts.dcThresholds && {dcThresholds: contexts.dcThresholds})', '');
    next = sub(next,
      "  if ((typeof __RAPIER_JXL_RECOMPRESS__ === 'undefined' || __RAPIER_JXL_RECOMPRESS__ === true) && shared && fineDc) {\n    const key = counting.thresholds.join(',');\n    if (shared.fineDcKey !== key) { shared.fineCountedByOrder?.clear(); shared.fineTokensByOrder?.clear(); shared.fineDcKey = key; }\n  }\n",
      '');
    next = sub(next, '  if (!CAPTURE_PHOTO && plan.countGroups) {', '  if (false) {');
    next = sub(next,
      "  const earlyDcTasks = (!(typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) && (!(typeof __RAPIER_JXL_UPLOAD__ !== 'undefined' && __RAPIER_JXL_UPLOAD__ === true) && offloading())) && !skipPricedCount && !plan.bound && !plan.estimate\n    ? Array.from({length: numDcGroups}, (_, g) => g).filter(g => !earlyLfCached?.[g]).map(g => ({kind: 'lf', image: jpeg, plan, g})) : [];\n  if (earlyDcTasks.length) yield {offload: 'prefetch', tasks: earlyDcTasks, at: () => done / total};\n  const parts = (!(typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) && (!(typeof __RAPIER_JXL_UPLOAD__ !== 'undefined' && __RAPIER_JXL_UPLOAD__ === true) && offloading())) && !reuse && !skipPricedCount && !progression && !plan.pooled && numGroups > 1 && (yield {offload: 'run', task: {kind: 'count', image: jpeg, plan, groups: numGroups}, at: () => done / total});",
      '  const parts = null;');
    next = sub(next,
      "  const fineBuckets = (typeof __RAPIER_JXL_RECOMPRESS__ === 'undefined' || __RAPIER_JXL_RECOMPRESS__ === true) && fineDc && counting.thresholds?.length ? [...new Set([0, 1, baseWanted, counting.thresholds.length].filter(b => b <= counting.thresholds.length))] : null;",
      '  const fineBuckets = null;');
    next = sub(next,
      '  const remoteTotals = Array.isArray(remote) ? remote : remote?.totals ?? null, remotePriced = remote?.priced ?? null;',
      '  const remoteTotals = null, remotePriced = null;');
    next = sub(next, '      if (remoteTotals) { if (remoteTotals[i] != null && (bestAt < 0 || remoteTotals[i] < best)) { best = remoteTotals[i]; bestAt = i; } continue; }\n', '');
    next = sub(next,
      "  if ((typeof __RAPIER_JXL_RECOMPRESS__ === 'undefined' || __RAPIER_JXL_RECOMPRESS__ === true) && contexts.thresholds.length > 0 && (contexts.thresholds.length !== (counting.thresholds?.length ?? 0) || contexts.thresholds.some((t, i) => t !== counting.thresholds[i]))) {\n    const remap = Uint8Array.from({length: counting.thresholds.length + 1}, (_, b) => targetDcIndex(countedMap, contexts, b));\n    activeBuckets = new Uint8Array(lumaBuckets.length);\n    for (let i = 0; i < lumaBuckets.length; i++) activeBuckets[i] = remap[lumaBuckets[i]];\n  }\n",
      '');
    next = sub(next, '  if (!CAPTURE_PHOTO && plan.writeGroups) {', '  if (false) {');
    next = sub(next, '  if (missing.length === 1) {', '  if (false) {');
    next = sub(next, '  } else if (missing.length > 1) {', '  } else if (false) {');
    next = sub(next, '    const remote = remoteDc.get(g) ?? null;', '    const remote = null;');
    next = sub(next, '  if (!cachedAC && plan.acGroupWriters) {', '  if (false) {');
    next = sub(next, '    if (auxiliary) {', '    if (false) {');
    next = sub(next, '      ...(plan.splitGroups ? {lumaBuckets: activeBuckets, lumaW} : {}),\n', '');
    next = sub(next, "  if (jpeg.level === 5 && !modular16bit) throw fault('JXL_INPUT', 'samples > 16-bit: use level 10');\n", '');
    next = sub(next,
      "  const level = isFirstFrame && !jpeg.frameHeader ? Math.max(jpeg.level ?? 5, modular16bit ? 5 : 10) : 5, boundedHeader = !(typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) && journaling() && jpeg.profile?.iccData, joined = journaling() && !single && !boundedHeader;\n  let bytes, sections;\n  if (boundedHeader) bytes = yield* journalTool('varDCTFile')(header => writeVarDCTHeader(header, jpeg, layout, modular16bit, writeImageHeader), writers, level, {BitWriter, writeTOC, codestreamFromParts});\n  else {",
      '  const level = isFirstFrame ? (modular16bit ? 5 : 10) : 5, boundedHeader = false, joined = journaling() && !single;\n  let bytes, sections;\n  {');
    if (process.env.JXL_TEACH !== '1') {
      next = sub(next, '    reconstruction: jpeg.jpegReconstruction, cflBase: jpeg.cflBase, smoothDc: !!jpeg.smoothDc,', '    reconstruction: jpeg.jpegReconstruction, cflBase: jpeg.cflBase, smoothDc: false,');
      next = sub(next,
        "  const mHasRow = typeof m.rowAt === 'function', mSlab = mHasRow ? m.rowSlab() : m.small;\n  for (let x = 0; x < m.contexts; x++) {\n    const tot = m.totals[x];\n    if (!tot) continue;\n    tok += tot;\n    h += populationBits(tot);\n    const o = mHasRow ? m.rowAt(x) : x * 64;\n    if (o >= 0) for (let v = 0; v < 64; v++) h -= populationBits(mSlab[o + v]);\n    const lm = mHasRow ? m.largeAt(x) : m.large[x];\n    if (lm) for (const k of lm.values()) h -= populationBits(k);\n  }",
        '  const mSlab = m._slab, mSlots = m._slots, mLarge = m._large;\n  for (let x = 0; x < m.contexts; x++) {\n    const tot = m.totals[x];\n    if (!tot) continue;\n    tok += tot;\n    h += populationBits(tot);\n    const s = mSlots[x];\n    if (s >= 0) for (let o = s << 6, v = 0; v < 64; v++) h -= populationBits(mSlab[o + v]);\n    const lm = mLarge?.get(x);\n    if (lm) for (const k of lm.values()) h -= populationBits(k);\n  }');
      next = sub(next,
        "  const {totals} = counts, slots = counts._slots ?? null, slab = slots ? counts._slab : (typeof counts.rowSlab === 'function' ? counts.rowSlab() : counts.small);\n  const largeMap = counts._large ?? null, denseLarge = counts._denseLarge ?? (typeof counts.largeAt === 'function' ? null : counts.large);\n  const hasLarge = largeMap ? largeMap.size > 0 : !!denseLarge;\n  if ((typeof __RAPIER_JXL_ENTROPY_LEAN__ !== 'undefined' && __RAPIER_JXL_ENTROPY_LEAN__ === true) && !hasLarge) {\n    const fast = kernels?.shannonBits?.(counts);\n    if (fast !== null && fast !== undefined) { SHANNON_LB.set(counts, fast); return fast; }\n  }\n  let bits = (typeof __RAPIER_JXL_ENTROPY_LEAN__ !== 'undefined' && __RAPIER_JXL_ENTROPY_LEAN__ === true) ? null : kernels?.shannonSmallBits?.(counts);\n  if (bits !== null && bits !== undefined) {\n    if (hasLarge) {\n      if (largeMap) {\n        for (const lm of largeMap.values()) for (const c of lm.values()) if (c > 1) bits -= populationBits(c);\n      } else {\n        for (let x = 0; x < denseLarge.length; x++) {\n          const lm = denseLarge[x];\n          if (lm) for (const c of lm.values()) if (c > 1) bits -= populationBits(c);\n        }\n      }\n    }\n    const lb = bits * (1 - 1e-9);\n    SHANNON_LB.set(counts, lb);\n    return lb;\n  }\n  bits = 0;\n  for (let x = 0; x < totals.length; x++) {\n    const tot = totals[x];\n    if (tot <= 1) continue;\n    let sub = 0, rem = tot;\n    const s = slots ? slots[x] : x;",
        '  const {totals, _slots: slots, _slab: slab, _large: largeMap} = counts;\n  const denseLarge = null, hasLarge = !!(largeMap && largeMap.size > 0);\n  let bits = 0;\n  for (let x = 0; x < totals.length; x++) {\n    const tot = totals[x];\n    if (tot <= 1) continue;\n    let sub = 0, rem = tot;\n    const s = slots[x];');
      next = sub(next,
        "  const srcSlots = counts._slots ?? null;\n  const result = new TokenCounts(target.contexts, srcSlots ? Math.min(target.contexts, counts._used) : 32);\n  const srcTotals = counts.totals, dstTotals = result.totals;\n  const srcSlab = srcSlots ? counts._slab : (typeof counts.rowSlab === 'function' ? counts.rowSlab() : counts.small);\n  const dstSlots = result._slots;\n  let dstSlab = dstSlots ? result._slab : result._denseSmall;\n  const srcLargeMap = counts._large ?? null, srcDenseLarge = counts._denseLarge ?? (typeof counts.largeAt === 'function' ? null : counts.large);\n  const hasAnyLarge = srcLargeMap ? srcLargeMap.size > 0 : !!srcDenseLarge;\n  // An empty context (total 0, no small or large values, as every counter keeps them) adds nothing.\n  const add = (from, to) => {\n    const tot = srcTotals[from];\n    if (!tot) return;\n    dstTotals[to] += tot;\n    const ss = srcSlots ? srcSlots[from] : from;\n    if (ss >= 0) {\n      const fromOff = ss << 6;\n      let toOff;\n      if (dstSlots) {\n        let ds = dstSlots[to];\n        if (ds < 0) {\n          ds = result._used++;\n          dstSlots[to] = ds;\n          if ((ds + 1) * 64 > dstSlab.length) {\n            const next = new Uint32Array(Math.max((ds + 1) * 64, Math.min(result.contexts, Math.max(64, ds * 2)) * 64));\n            next.set(dstSlab);\n            dstSlab = result._slab = next;\n          }\n        }\n        toOff = ds << 6;\n      } else toOff = to << 6;\n      for (let v = 0; v < 64; v++) dstSlab[toOff + v] += srcSlab[fromOff + v];\n    }\n    if (hasAnyLarge) {\n      const lm = srcLargeMap ? srcLargeMap.get(from) : srcDenseLarge[from];",
        '  const srcSlots = counts._slots;\n  const result = new TokenCounts(target.contexts, Math.min(target.contexts, counts._used));\n  const srcTotals = counts.totals, dstTotals = result.totals, srcSlab = counts._slab, dstSlots = result._slots;\n  let dstSlab = result._slab;\n  const srcLargeMap = counts._large;\n  const hasAnyLarge = !!(srcLargeMap && srcLargeMap.size > 0);\n  const add = (from, to) => {\n    const tot = srcTotals[from];\n    if (!tot) return;\n    dstTotals[to] += tot;\n    const ss = srcSlots[from];\n    if (ss >= 0) {\n      const fromOff = ss << 6;\n      let ds = dstSlots[to];\n      if (ds < 0) {\n        ds = result._used++;\n        dstSlots[to] = ds;\n        if ((ds + 1) * 64 > dstSlab.length) {\n          const next = new Uint32Array(Math.max((ds + 1) * 64, Math.min(result.contexts, Math.max(64, ds * 2)) * 64));\n          next.set(dstSlab);\n          dstSlab = result._slab = next;\n        }\n      }\n      const toOff = ds << 6;\n      for (let v = 0; v < 64; v++) dstSlab[toOff + v] += srcSlab[fromOff + v];\n    }\n    if (hasAnyLarge) {\n      const lm = srcLargeMap.get(from);');
    }
    return next;
  }
  if (path.endsWith('/vardct-header.mjs')) {
    let next = sub(text,
      '  const {width, height, components, xyb, strategyData, progression, authoredOrderPasses} = jpeg;',
      '  const {width, height, components, xyb, strategyData, authoredOrderPasses} = jpeg, progression = null;');
    next = sub(next,
      "  const {width, height, alpha, xyb, progression, noiseLut} = jpeg, auxiliary = (typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) ? null : jpeg.auxiliary, splineBits = (typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) ? null : jpeg.splineBits, useDCFrame = !(typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) && jpeg.useDCFrame;",
      '  const {width, height, alpha, xyb} = jpeg, progression = null, noiseLut = null, auxiliary = null, splineBits = null, useDCFrame = false;');
    next = sub(next, '  if (jpeg.frameHeader) jpeg.frameHeader(header);\n  else {', '  if (false) jpeg.frameHeader(header);\n  else {');
    if (process.env.JXL_TEACH !== '1') {
      next = sub(next,
        "  for (let c = 0; c < 3; c++) writer.write(16, xyb && (typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true) && jpeg.smoothDc ? xybDcBits(c, comps[c].quant[0], quantScale, true) : float16Bits(comps[c].quant[0] / dcScale[c] / (255 * 8 * quantScale) * 128));",
        '  for (let c = 0; c < 3; c++) writer.write(16, float16Bits(comps[c].quant[0] / dcScale[c] / (255 * 8 * quantScale) * 128));');
    }
    return next;
  }
  if (path.endsWith('/framing.mjs')) {
    let next = sub(text, "import {boxes, SIGNATURE, CODESTREAM, PARTIAL} from './container.mjs';\n", '');
    next = sub(next, "export function codestreamOf(bytes) {\n  if (bytes[0] === 0xFF && bytes[1] === 0x0A) return {codestream: bytes, level: 5};\n  if (!SIGNATURE.every((byte, i) => bytes[i] === byte)) throw framingFault('signature');\n  const parts = [];\n  let level = 5;\n  for (const box of boxes(bytes)) {\n    if (box.type === 0x6a786c6c) level = bytes[box.body];\n    if (box.type === CODESTREAM || box.type === PARTIAL) parts.push(bytes.subarray(box.body + (box.type === PARTIAL ? 4 : 0), box.end));\n  }\n  if (parts.length === 1) return {codestream: parts[0], level};\n  const codestream = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));\n  let at = 0;\n  for (const part of parts) { codestream.set(part, at); at += part.length; }\n  return {codestream, level};\n}", "export function codestreamOf(bytes) {\n  if (bytes[0] === 0xFF && bytes[1] === 0x0A) return {codestream: bytes, level: 5};\n  throw framingFault('signature');\n}");
    next = sub(next, '  w.write(1, 0); w.write(2, type);\n  if (placement.patchDictionary) {', '  w.write(1, 0); w.write(2, type);\n  if (false) {');
    next = sub(next, '  if (placement.name === undefined) copyBits(w, bytes, frame.nameAt, frame.filterAt);', '  if (true) copyBits(w, bytes, frame.nameAt, frame.filterAt);');
    next = sub(next, '  copyBits(w, bytes, frame.filterAt, frame.tocAt);\n  const sections = frameSections(still, frame, placement.patchDictionary);', '  copyBits(w, bytes, frame.filterAt, frame.tocAt);\n  const sections = frameSections(still, frame, null);');
    next = sub(next, '  if (patchDictionary) {', '  if (false) {');
    next = sub(next, 'export function writeAnimatedFrame(', 'export const writeAnimatedFrame = null; function _unusedWriteAnimatedFrame(');
    next = sub(next, '    if (type === 2) info.spot = Array.from({length: 4}, () => r.read(16));\n    else if (type === 5) info.cfa = r.u32([[0, 1], [2, 0], [4, 3], [8, 19]]);', '');
    next = sub(next, '  if (header.extra && !r.bool()) r.read(16 + 16 + 1 + 16);\n', '');
    next = sub(next, 'function readFrame(r, image, animation, tocPermutation) {', 'function readFrame(r, image) { const animation = null, tocPermutation = null;');
    next = sub(next, '  const preview = image.preview ? readFrame(r, {...image, ...image.preview}, undefined, options?.tocPermutation) : undefined;', '  const preview = undefined;');
    next = sub(next, '  if (permutation) {\n    frame.physicalSizes = frame.sizes; frame.permutation = permutation;\n    const offsets = []; let offset = frame.sectionsAt;\n    for (const size of frame.physicalSizes) { offsets.push(offset); offset += size; }\n    frame.sizes = permutation.map(index => frame.physicalSizes[index]);\n    frame.sectionOffsets = permutation.map(index => offsets[index]);\n  }\n', '');
    next = sub(next, '  if (still.image.animation) throw framingFault(\'already animated\');\n', '');
    next = sub(next, 'function readCustomXY(r) { for (let i = 0; i < 2; i++) r.u32([[19, 0], [19, 524288], [20, 1048576], [21, 2097152]]); }\n', '');
    next = sub(next,
      '      if (space !== 2) { const white = r.enumeration(); header.defaultColor &&= white === 1; if (white === 2) readCustomXY(r); }\n      if (space !== 1 && space !== 2) { const primaries = r.enumeration(); header.defaultColor &&= primaries === 1; if (primaries === 2) for (let i = 0; i < 3; i++) readCustomXY(r); }',
      '      if (space !== 2) { const white = r.enumeration(); header.defaultColor &&= white === 1; }\n      if (space !== 1 && space !== 2) { const primaries = r.enumeration(); header.defaultColor &&= primaries === 1; }');
    next = sub(next,
      '  const type = placement.frameType ?? frame.type;\n  if (frame.type === DC_FRAME || type === DC_FRAME) throw framingFault(\'DC frame: use pyramid header\');\n  if (type !== REGULAR && type !== REFERENCE_ONLY && type !== SKIP_PROGRESSIVE) throw framingFault(\'frame type\');\n  if (type === REFERENCE_ONLY && frame.passes !== 1) throw framingFault(\'reference frame: 1 pass\');',
      '  const type = REGULAR;');
    next = sub(next, '    if (frame.type === REFERENCE_ONLY) w.writeU32(NUM_PASSES, 1);\n    else copyBits(w, bytes, frame.passesAt, frame.fieldsAt);', '    copyBits(w, bytes, frame.passesAt, frame.fieldsAt);');
    next = sub(next, 'function writeFrameFlags(w, flags) {', 'const writeFrameFlags = null; function _unusedWriteFrameFlags(w, flags) {');
    return sub(next,
      "  if (r.bool()) {\n    if (typeof tocPermutation !== 'function') throw framingFault('permuted TOC: needs tocPermutation');\n    if (count > 65536) throw framingFault('TOC sections: max 65536');\n    permutation = tocPermutation(r, count);\n    if (!Array.isArray(permutation) || permutation.length !== count) throw framingFault('TOC permutation length');\n    const seen = new Uint8Array(count);\n    for (const value of permutation) {\n      if (!Number.isInteger(value) || value < 0 || value >= count || seen[value]) throw framingFault('TOC permutation');\n      seen[value] = 1;\n    }\n  }",
      "  if (r.bool()) throw framingFault('permuted TOC: needs tocPermutation');");
  }
  if (path.endsWith('/v7/queue-door.mjs')) {
    let next = sub(text,
      "        if (caps.expand && 'inputBytes' in data) return caps.expand(j, data, maxBytes, () => retained, n => { retained += n; }, r => crash(cur, r), m => w.postMessage(m));",
      '');
    return sub(next,
      "      if (op === 'encode') caps.frames?.(input, inPlans);",
      '');
  }
  if (path.endsWith('/ssimulacra2-reference.mjs')) {
    let next = sub(text,
      "  for (const key of Object.keys(options ?? {})) if (key !== 'cacheBytes' && key !== 'immutable' && key !== 'arithmetic')\n    throw fault('JXL_OPTIONS', 'unknown option: ' + key);",
      '');
    next = sub(next, "  if (!immutable && typeof reference !== 'function') {", '  if (false) {');
    return sub(next,
      "  if (arithmetic !== 'binary64' && arithmetic !== 'libjxl') throw new RangeError('arithmetic: binary64 or libjxl');",
      '');
  }
  if (path.endsWith('/ssimulacra2-memory.mjs')) {
    let next = sub(text,
      "  const pixels = s2Dimensions(width, height), map = options.map ?? false;\n  const mask = options.channels ?? (map ? 1 : 7), cached = options.cached ?? 0, cachedP1 = options.cachedP1 ?? 0, retain = options.retain ?? 0;\n  if (![mask,cached,cachedP1,retain].every(n => Number.isInteger(n) && n >= 0 && n <= 7) || !mask\n      || map && (mask & (mask - 1)))\n    throw fault('JXL_INPUT','masks or mapChannel');",
      '  const pixels = s2Dimensions(width, height), map = false, mask = 7, cached = options.cached ?? 0, cachedP1 = options.cachedP1 ?? 0, retain = 0;');
    return sub(next, '    if (options.resident || !((cachedMask | retain) & bit)) return 0;', '    if (true) return 0;');
  }
  if (path.endsWith('/ssimulacra2-arithmetic.mjs')) {
    let next = sub(text, "import {OPSIN, inverse, times} from './color-transform.mjs';", 'const OPSIN = null, inverse = null, times = null;');
    next = sub(next, "import {S2_FUSED} from './ssimulacra2-fused-bytes.mjs';", 'const S2_FUSED = null;');
    next = sub(next, "import {wasmBytes} from './wasm-text.mjs';", 'const wasmBytes = null;');
    next = sub(next, "import {suppliedWasm, wasmModule} from './wasm-modules.mjs';", 'const suppliedWasm = null, wasmModule = null;');
    next = sub(next, 'export function transformTable(transform) {', 'export const transformTable = null; function _unusedTransformTable(transform) {');
    next = sub(next,
      "const metricBand2 = (typeof __RAPIER_JXL_UPLOAD__ !== 'undefined' && __RAPIER_JXL_UPLOAD__ === true) || (typeof __RAPIER_JXL_SAMPLE__ !== 'undefined' && __RAPIER_JXL_SAMPLE__ === true) ? null\n  : function metricBand2(w,h,first,end,inY,inH,ref,refKind,dist0,dist0Kind,dist1,dist1Kind,lin,g,scratch0,sums0,scratch1,sums1,c0,c1,c2,cmask) {\n    return kernel.s2MetricBand2 ? kernel.s2MetricBand2(w,h,first,end,inY,inH,ref,refKind,dist0,dist0Kind,dist1,dist1Kind,lin,g,scratch0,sums0,scratch1,sums1,c0,c1,c2,cmask) : null;\n  };",
      'const metricBand2 = null;');
    next = sub(next, 'export function downsample(input,width,height,into = null,libjxl = false) {', 'export const downsample = null; function _unusedDownsample(input,width,height,into = null,libjxl = false) {');
    next = sub(next,
      "export const scaleBand = ((typeof __RAPIER_JXL_UPLOAD__ !== 'undefined' && __RAPIER_JXL_UPLOAD__ === true) || (typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true)) ? function scaleBand(",
      'export const scaleBand = null; const _unusedScaleBand = false ? function scaleBand(');
    next = sub(next, 'export function scaleSums(a,b,w,h,g,channels,keep,_colors,channel = null,terms = null,scale = 0,libjxl = false,sparse0 = false,boundD = false) {', 'export const scaleSums = null; function _unusedScaleSums(a,b,w,h,g,channels,keep,_colors,channel = null,terms = null,scale = 0,libjxl = false,sparse0 = false,boundD = false) {');
    next = sub(next,
      'export function scoreBands(a, b0, b1, width, height, g, fixed, libjxl = false, sparse0 = false, startScale = 0, only0 = false, boundD = false, channelMask = 7) {',
      'export function scoreBands(a, b0, b1In, width, height, g, fixed, _libjxl = false, sparse0 = false, startScale = 0, only0 = false, boundD = false, channelMask = 7) { const libjxl = false;');
    next = sub(next,
      "    if (b1 && (((typeof __RAPIER_JXL_LIBJXL_S2__ === 'undefined' || __RAPIER_JXL_LIBJXL_S2__ === true) && libjxl) || !metricBand2 || !kernel.s2MetricBand2)) {\n      const out0 = scoreBands(a, b0, null, width, height, g, fixed, libjxl, sparse0, startScale, only0, boundD, channelMask);\n      let needRef2 = !fixed;\n      if (fixed) for (let s = startScale; s < (only0 ? 1 : fixed.scales.length); s++) if (!scaleComplete(fixed.scales[s])) { needRef2 = true; break; }\n      const out1 = scoreBands(needRef2 ? a : null, b1, null, width, height, g, fixed, libjxl, sparse0, startScale, only0, boundD, channelMask);\n      return [out0, out1];\n    }",
      "    if (b1In) {\n      const out0 = scoreBands(a, b0, null, width, height, g, fixed, false, sparse0, startScale, only0, boundD, channelMask);\n      let needRef2 = !fixed;\n      if (fixed) for (let s = startScale; s < (only0 ? 1 : fixed.scales.length); s++) if (!scaleComplete(fixed.scales[s])) { needRef2 = true; break; }\n      const out1 = scoreBands(needRef2 ? a : null, b1In, null, width, height, g, fixed, false, sparse0, startScale, only0, boundD, channelMask);\n      return [out0, out1];\n    }\n    const b1 = null;");
    return next.includes('  if (terms) {') ? next.replaceAll('  if (terms) {', '  if (false) {') : next;
  }
  if (path.endsWith('/entropy.mjs')) {
    let _ext3__entropy_mjs = sub(text,
      "  merge(other) {\n    const hasOtherRow = typeof other.rowAt === 'function', oSlab = hasOtherRow ? other.rowSlab() : other.small;\n    for (let ctx = 0; ctx < this.contexts; ctx++) {\n      const tot = other.totals[ctx];\n      if (!tot) continue;\n      this.totals[ctx] += tot;\n      const oOff = hasOtherRow ? other.rowAt(ctx) : ctx * 64;\n      if (oOff >= 0) {\n        let any = false;\n        for (let v = 0; v < 64; v++) if (oSlab[oOff + v]) { any = true; break; }\n        if (any) {\n          const base = this.ensureRow(ctx), slab = this.rowSlab();\n          for (let v = 0; v < 64; v++) slab[base + v] += oSlab[oOff + v];\n        }\n      }\n      const oLarge = typeof other.largeAt === 'function' ? other.largeAt(ctx) : other.large[ctx];\n      if (oLarge) {\n        const map = this.ensureLarge(ctx);\n        for (const [v, n] of oLarge) map.set(v, (map.get(v) || 0) + n);\n      }\n    }\n  }\n",
      '');
    _ext3__entropy_mjs = sub(_ext3__entropy_mjs, '  aggregate(contexts) {\n    const result = new TokenCounts(1);\n    const rBase = result.ensureRow(0), rSlab = result.rowSlab(), slab = this.rowSlab(), totals = this.totals;\n    let sum = 0;\n    for (let i = 0; i < contexts.length; i++) {\n      const ctx = contexts[i], base = this.rowAt(ctx);\n      sum += totals[ctx];\n      if (base >= 0) for (let v = 0; v < 64; v++) rSlab[rBase + v] += slab[base + v];\n      const lm = this.largeAt(ctx);\n      if (lm) {\n        const target = result.ensureLarge(0);\n        for (const [v, n] of lm) target.set(v, (target.get(v) || 0) + n);\n      }\n    }\n    result.totals[0] = sum;\n    return result;\n  }\n', '');
    _ext3__entropy_mjs = sub(_ext3__entropy_mjs,
      'function* clusterSteps(counts, {maxClusters = 48, newClusterCost = 320, seeds: seedCap = 96, passes, switchCost, postMerge = 0, everyConfig = false, shapedMerge = false, headerAware = false, jpeg = null, kernels = null, warm = false, anchorRun = false, cutoffBits = Infinity} = {}, modelCost, symbolCosts, shapedCost, memo = null, minClusterCost = null, mapPricer = null) {',
      'function* clusterSteps(counts, {maxClusters = 48, newClusterCost = 320, seeds: seedCap = 96, passes, switchCost, everyConfig = false, shapedMerge = false, headerAware = false, kernels = null, warm = false, anchorRun = false, cutoffBits = Infinity} = {}, modelCost, symbolCosts, shapedCost, memo = null, minClusterCost = null, mapPricer = null) { const jpeg = null, postMerge = 0;');
    _ext3__entropy_mjs = sub(_ext3__entropy_mjs,
      "  if ((typeof __RAPIER_JXL_RECOMPRESS__ === 'undefined' || __RAPIER_JXL_RECOMPRESS__ === true) && postMerge > 0 && clusters.length > 1) {",
      '  if (false) {');
    if (process.env.JXL_TEACH !== '1') {
      _ext3__entropy_mjs = sub(_ext3__entropy_mjs,
        "    if (!((typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true) && globalThis.__RAPIER_JXL_SMALL_HOST_COUNTS === false)) {\n      this._slots = new Int32Array(contexts).fill(-1);\n      this._slab = new Uint32Array(Math.min(contexts, Math.max(32, initialRows)) * 64);\n      this._denseSmall = null;\n      this._denseLarge = null;\n    } else {\n      this._slots = this._slab = null;\n      this._denseSmall = new Uint32Array(contexts * 64);\n      this._denseLarge = new Array(contexts).fill(null);\n    }\n  }\n  get small() {\n    if (!this._denseSmall) {\n      const dense = new Uint32Array(this.contexts * 64);\n      if (this._slots) {\n        const slots = this._slots, slab = this._slab;\n        for (let c = 0; c < this.contexts; c++) {\n          const s = slots[c];\n          if (s >= 0) dense.set(slab.subarray(s * 64, s * 64 + 64), c * 64);\n        }\n        this._slots = this._slab = null;\n      }\n      this._denseSmall = dense;\n    }\n    return this._denseSmall;\n  }\n  set small(value) { this._denseSmall = value; this._slots = this._slab = null; }\n  get large() {\n    if (!this._denseLarge) {\n      const dense = new Array(this.contexts).fill(null);\n      if (this._large) {\n        for (const [c, map] of this._large) dense[c] = map;\n        this._large = null;\n      }\n      this._denseLarge = dense;\n    }\n    return this._denseLarge;\n  }\n  set large(value) { this._denseLarge = value; this._large = null; }\n  rowSlab() { return this._slots ? this._slab : (this._denseSmall ?? this.small); }\n  rowAt(ctx) {\n    if (!this._slots) return ctx * 64;\n    const s = this._slots[ctx];\n    return s >= 0 ? s * 64 : -1;\n  }\n  ensureRow(ctx) {\n    if (!this._slots) return ctx * 64;\n    let s = this._slots[ctx];\n    if (s < 0) {\n      s = this._used++;\n      this._slots[ctx] = s;\n      if ((s + 1) * 64 > this._slab.length) {\n        const next = new Uint32Array(Math.max((s + 1) * 64, Math.min(this.contexts, Math.max(64, s * 2)) * 64));\n        next.set(this._slab);\n        this._slab = next;\n      }\n    }\n    return s * 64;\n  }\n  largeAt(ctx) {\n    if (this._denseLarge) return this._denseLarge[ctx];\n    if (!this._slots && Object.prototype.hasOwnProperty.call(this, 'large')) return this.large[ctx];\n    return this._large ? this._large.get(ctx) ?? null : null;\n  }\n  ensureLarge(ctx) {\n    if (this._denseLarge) return this._denseLarge[ctx] || (this._denseLarge[ctx] = new Map());\n    if (!this._slots && Object.prototype.hasOwnProperty.call(this, 'large')) return this.large[ctx] || (this.large[ctx] = new Map());\n    if (!this._large) this._large = new Map();\n    let map = this._large.get(ctx);\n    if (!map) this._large.set(ctx, map = new Map());\n    return map;\n  }\n  forEachLarge(fn) {\n    const dense = this._denseLarge ?? (!this._slots && Object.prototype.hasOwnProperty.call(this, 'large') ? this.large : null);\n    if (dense) {\n      for (let c = 0; c < dense.length; c++) if (dense[c]) fn(dense[c], c);\n      return;\n    }\n    if (!this._large || !this._large.size) return;\n    const keys = Int32Array.from(this._large.keys()).sort();\n    for (let i = 0; i < keys.length; i++) { const c = keys[i]; fn(this._large.get(c), c); }\n  }\n  addSmallCount(ctx, value, n) {\n    if (!n) return;\n    this.totals[ctx] += n;\n    const slots = this._slots;\n    if (!slots) { (this._denseSmall ?? this.small)[ctx * 64 + value] += n; return; }\n    let s = slots[ctx];\n    if (s < 0) s = this.ensureRow(ctx) >> 6;\n    this._slab[(s << 6) + value] += n;\n  }\n  add(ctx, value) {\n    this.totals[ctx]++;\n    if (value < 64) {\n      const slots = this._slots;\n      if (!slots) { (this._denseSmall ?? this.small)[ctx * 64 + value]++; return; }\n      let s = slots[ctx];\n      if (s < 0) s = this.ensureRow(ctx) >> 6;\n      this._slab[(s << 6) + value]++;\n      return;\n    }\n    const map = this.ensureLarge(ctx);\n    map.set(value, (map.get(value) || 0) + 1);\n  }\n  addTokens(ctxs, values, n) {\n    const totals = this.totals;\n    if (!this._slots) {\n      const small = this.rowSlab();\n      for (let i = 0; i < n; i++) {\n        const ctx = ctxs[i], value = values[i];\n        if (value < 64) { totals[ctx]++; small[ctx * 64 + value]++; } else this.add(ctx, value);\n      }\n      return;\n    }\n    const slots = this._slots;",
        '    this._slots = new Int32Array(contexts).fill(-1);\n    this._slab = new Uint32Array(Math.min(contexts, Math.max(32, initialRows)) * 64);\n  }\n  rowSlab() { return this._slab; }\n  rowAt(ctx) { const s = this._slots[ctx]; return s >= 0 ? s * 64 : -1; }\n  ensureRow(ctx) {\n    let s = this._slots[ctx];\n    if (s < 0) {\n      s = this._used++;\n      this._slots[ctx] = s;\n      if ((s + 1) * 64 > this._slab.length) {\n        const next = new Uint32Array(Math.max((s + 1) * 64, Math.min(this.contexts, Math.max(64, s * 2)) * 64));\n        next.set(this._slab);\n        this._slab = next;\n      }\n    }\n    return s * 64;\n  }\n  largeAt(ctx) { return this._large ? this._large.get(ctx) ?? null : null; }\n  ensureLarge(ctx) {\n    if (!this._large) this._large = new Map();\n    let map = this._large.get(ctx);\n    if (!map) this._large.set(ctx, map = new Map());\n    return map;\n  }\n  forEachLarge(fn) {\n    if (!this._large || !this._large.size) return;\n    const keys = Int32Array.from(this._large.keys()).sort();\n    for (let i = 0; i < keys.length; i++) { const c = keys[i]; fn(this._large.get(c), c); }\n  }\n  addSmallCount(ctx, value, n) {\n    if (!n) return;\n    this.totals[ctx] += n;\n    let s = this._slots[ctx];\n    if (s < 0) s = this.ensureRow(ctx) >> 6;\n    this._slab[(s << 6) + value] += n;\n  }\n  add(ctx, value) {\n    this.totals[ctx]++;\n    if (value < 64) {\n      let s = this._slots[ctx];\n      if (s < 0) s = this.ensureRow(ctx) >> 6;\n      this._slab[(s << 6) + value]++;\n      return;\n    }\n    const map = this.ensureLarge(ctx);\n    map.set(value, (map.get(value) || 0) + 1);\n  }\n  addTokens(ctxs, values, n) {\n    const totals = this.totals, slots = this._slots;');
      _ext3__entropy_mjs = sub(_ext3__entropy_mjs,
        '  tokens(contexts, config, size = 128) {\n    const freqs = new Uint32Array(size), slab = this.rowSlab();\n    for (const ctx of contexts) {\n      const base = this.rowAt(ctx);\n      if (base >= 0) for (let v = 0; v < 64; v++) if (slab[base + v]) freqs[hybridTokenOf(config, v)] += slab[base + v];\n      const map = this.largeAt(ctx);\n      if (map) for (const [v, n] of map) freqs[hybridTokenOf(config, v)] += n;\n    }\n    return freqs;\n  }\n',
        '');
      _ext3__entropy_mjs = sub(_ext3__entropy_mjs,
        '  cost(contexts, config = CLUSTER_CONFIG) {\n    return entropyBits(this.tokens(contexts, config)) + this.rawBits(contexts, config);\n  }\n  rawBits(contexts, config) {\n    const slab = this.rowSlab();\n    let bits = 0;\n    for (const ctx of contexts) {\n      const base = this.rowAt(ctx);\n      if (base >= 0) for (let v = config.splitToken; v < 64; v++) if (slab[base + v]) bits += slab[base + v] * (floorLog2(v) - config.msb - config.lsb);\n      const map = this.largeAt(ctx);\n      if (map) for (const [v, n] of map) if (v >= config.splitToken) bits += n * (floorLog2(v) - config.msb - config.lsb);\n    }\n    return bits;\n  }\n',
        '');
      _ext3__entropy_mjs = sub(_ext3__entropy_mjs,
        "  if (typeof counts.forEachLarge === 'function') {\n    counts.forEachLarge((map, ctx) => { list.push(ctx, map.size); for (const [v, n] of map) list.push(v, n); });\n  } else {\n    counts.large.forEach((map, ctx) => { if (map) { list.push(ctx, map.size); for (const [v, n] of map) list.push(v, n); } });\n  }\n  if (typeof counts.rowAt === 'function') {\n    const slab = counts.rowSlab();\n    let n = 0, gap = 0, most = 0;\n    for (let c = 0, last = 0; c < contexts; c++) {\n      const off = counts.rowAt(c);\n      if (off < 0) continue;\n      for (let v = 0; v < 64; v++) {\n        const val = slab[off + v];\n        if (val) { const i = c * 64 + v; n++; gap = Math.max(gap, i - last); last = i; if (val > most) most = val; }\n      }\n    }\n    const gaps = gap < 65536, at = gaps ? new Uint16Array(n) : new Uint32Array(n), values = most < 65536 ? new Uint16Array(n) : new Uint32Array(n);\n    for (let c = 0, j = 0, last = 0; c < contexts; c++) {\n      const off = counts.rowAt(c);\n      if (off < 0) continue;\n      for (let v = 0; v < 64; v++) {\n        const val = slab[off + v];\n        if (val) { const i = c * 64 + v; at[j] = gaps ? i - last : i; values[j++] = val; last = i; }\n      }\n    }\n    const whole = totals.every(t => t <= 0xffffffff);\n    return {contexts, at, values, totals: whole ? Uint32Array.from(totals) : totals, large: Float64Array.from(list), ...(gaps && {gaps: true})};\n  }\n  const small = counts.small;\n  let n = 0, gap = 0, most = 0;\n  for (let i = 0, last = 0; i < small.length; i++) if (small[i]) { n++; gap = Math.max(gap, i - last); last = i; most = Math.max(most, small[i]); }\n  const gaps = gap < 65536, at = gaps ? new Uint16Array(n) : new Uint32Array(n), values = most < 65536 ? new Uint16Array(n) : new Uint32Array(n);\n  for (let i = 0, j = 0, last = 0; i < small.length; i++) if (small[i]) { at[j] = gaps ? i - last : i; values[j++] = small[i]; last = i; }\n  const whole = totals.every(t => t <= 0xffffffff);\n  return {contexts, at, values, totals: whole ? Uint32Array.from(totals) : totals, large: Float64Array.from(list), ...(gaps && {gaps: true})};",
        '  counts.forEachLarge((map, ctx) => { list.push(ctx, map.size); for (const [v, n] of map) list.push(v, n); });\n  const slab = counts._slab;\n  let n = 0, gap = 0, most = 0;\n  for (let c = 0, last = 0; c < contexts; c++) {\n    const off = counts.rowAt(c);\n    if (off < 0) continue;\n    for (let v = 0; v < 64; v++) {\n      const val = slab[off + v];\n      if (val) { const i = c * 64 + v; n++; gap = Math.max(gap, i - last); last = i; if (val > most) most = val; }\n    }\n  }\n  const gaps = gap < 65536, at = gaps ? new Uint16Array(n) : new Uint32Array(n), values = most < 65536 ? new Uint16Array(n) : new Uint32Array(n);\n  for (let c = 0, j = 0, last = 0; c < contexts; c++) {\n    const off = counts.rowAt(c);\n    if (off < 0) continue;\n    for (let v = 0; v < 64; v++) {\n      const val = slab[off + v];\n      if (val) { const i = c * 64 + v; at[j] = gaps ? i - last : i; values[j++] = val; last = i; }\n    }\n  }\n  const whole = totals.every(t => t <= 0xffffffff);\n  return {contexts, at, values, totals: whole ? Uint32Array.from(totals) : totals, large: Float64Array.from(list), ...(gaps && {gaps: true})};');
      _ext3__entropy_mjs = sub(_ext3__entropy_mjs,
        "  const cSlots = counts._slots ?? null, hasRow = typeof counts.rowAt === 'function', slab = cSlots ? counts._slab : (hasRow ? counts.rowSlab() : counts.small);\n  const cLargeMap = counts._large ?? null, cDenseLarge = counts._denseLarge ?? (typeof counts.largeAt === 'function' ? null : counts.large);\n  const addCtxTo = (freqs, ctx) => {\n    const base = cSlots ? (cSlots[ctx] >= 0 ? cSlots[ctx] << 6 : -1) : ctx << 6;\n    if (base >= 0) for (let v = 0; v < 64; v++) if (slab[base + v]) freqs[CLUSTER_TOKEN_BELOW_64[v]] += slab[base + v];\n    const lm = cLargeMap ? cLargeMap.get(ctx) : cDenseLarge ? cDenseLarge[ctx] : null;",
        '  const cSlots = counts._slots, slab = counts._slab, cLargeMap = counts._large;\n  const addCtxTo = (freqs, ctx) => {\n    const base = cSlots[ctx] >= 0 ? cSlots[ctx] << 6 : -1;\n    if (base >= 0) for (let v = 0; v < 64; v++) if (slab[base + v]) freqs[CLUSTER_TOKEN_BELOW_64[v]] += slab[base + v];\n    const lm = cLargeMap ? cLargeMap.get(ctx) : null;');
      _ext3__entropy_mjs = sub(_ext3__entropy_mjs,
        "  const cSlots = counts._slots ?? null, hasRow = typeof counts.rowAt === 'function', slab = cSlots ? counts._slab : (hasRow ? counts.rowSlab() : counts.small);\n  const cLargeMap = counts._large ?? null, cDenseLarge = counts._denseLarge ?? (typeof counts.largeAt === 'function' ? null : counts.large);\n  const slabLen = cSlots ? counts._used << 6 : slab.length;",
        '  const cSlots = counts._slots, slab = counts._slab, cLargeMap = counts._large, slabLen = counts._used << 6;');
      _ext3__entropy_mjs = subAll(_ext3__entropy_mjs,
        'const ctx = cList[0], base = cSlots ? (cSlots[ctx] >= 0 ? cSlots[ctx] << 6 : -1) : ctx << 6;\n      smallRow = base >= 0 ? slab.subarray(base, base + 64) : (AGG_SMALL.fill(0), AGG_SMALL);\n      largeMap = (cLargeMap ? cLargeMap.get(ctx) : cDenseLarge ? cDenseLarge[ctx] : null) || null;',
        'const ctx = cList[0], base = cSlots[ctx] >= 0 ? cSlots[ctx] << 6 : -1;\n      smallRow = base >= 0 ? slab.subarray(base, base + 64) : (AGG_SMALL.fill(0), AGG_SMALL);\n      largeMap = (cLargeMap ? cLargeMap.get(ctx) : null) || null;');
      _ext3__entropy_mjs = sub(_ext3__entropy_mjs,
        '        const ctx = cList[i], base = cSlots ? (cSlots[ctx] >= 0 ? cSlots[ctx] << 6 : -1) : ctx << 6;\n        if (base >= 0) rowOffScratch[rCount++] = base;\n        const lm = cLargeMap ? cLargeMap.get(ctx) : cDenseLarge ? cDenseLarge[ctx] : null;',
        '        const ctx = cList[i], base = cSlots[ctx] >= 0 ? cSlots[ctx] << 6 : -1;\n        if (base >= 0) rowOffScratch[rCount++] = base;\n        const lm = cLargeMap ? cLargeMap.get(ctx) : null;');
    }
    _ext3__entropy_mjs = sub(_ext3__entropy_mjs,
      '    const ansList = jpeg ? (top < (1 << 14) ? jpeg.configs : PHOTO_ANS_CONFIGS) : seedCap === 128 ? PHOTO_ANS_CONFIGS : ANS_CONFIGS;',
      '    const ansList = seedCap === 128 ? PHOTO_ANS_CONFIGS : ANS_CONFIGS;');
    _ext3__entropy_mjs = sub(_ext3__entropy_mjs,
      '    if (priced0 && !(jpeg && top >= 128)) return saveHit({config: ansList[priced0.index], freqs: priced0.tokens, extra: priced0.raw});',
      '    if (priced0) return saveHit({config: ansList[priced0.index], freqs: priced0.tokens, extra: priced0.raw});');
    _ext3__entropy_mjs = sub(_ext3__entropy_mjs,
      '    if (priced0) return saveHit(jpeg.high({config: ansList[priced0.index], freqs: priced0.tokens, extra: priced0.raw, cost: priced0.cost}, top, split, modelCost, shapedMerge && shapedCost));\n',
      '');
    _ext3__entropy_mjs = sub(_ext3__entropy_mjs, 'export function prefixGroupWriter({contextMap, histograms}) {', 'export const prefixGroupWriter = null; function _unusedPrefixGroupWriter({contextMap, histograms}) {');
    _ext3__entropy_mjs = subAll(_ext3__entropy_mjs,
      '  const bare = typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== \'undefined\' && __RAPIER_JXL_CAPTURE_PHOTO__ === true;\n  const {write, writeTokens} = bare ? {} : prefixGroupWriter(model), writeFilled = bare ? undefined : (options?.kernels?.prefixFilled?.(model) || undefined);',
      '  const write = undefined, writeTokens = undefined, writeFilled = undefined;');
    return _ext3__entropy_mjs;
  }
  if (path.endsWith('/photo-native-scores.mjs')) {
    return sub(text,
      '  const outputs = picture.outputs === undefined ? reconstructedOutputs(picture, width, height, origin)',
      '  const outputs = picture.outputs === undefined ? null');
  }
  if (path.endsWith('/v7/module-runtime.mjs')) {
    let next = sub(text, "import {ownFile} from './module-role.mjs';\n", '');
    next = sub(next, "import {DRIVE} from './drive.mjs';\n", '');
    next = sub(next, "import {JPEG_SOURCE, JPEG_SOURCE_WIRE} from './jpeg-choice-policy.mjs';\n", '');
    next = sub(next, "import {RETAIN_INPUT, MAX_PENDING_BYTES} from './ownership.mjs';\n", '');
    next = sub(next, "import {CONFIGURED_WEBGPU} from './webgpu.mjs';\n", '');
    next = sub(next, "import {hasWasmModule, suppliedWasm} from '../wasm-modules.mjs';\n", '');
    next = sub(next, "import {simdUsable} from './simd-probe.mjs';\n", '');
    next = sub(next, "import {HELPER_PIXELS} from '../e8-allcores.mjs';\n", '');
    next = sub(next, "const encodes = operation => operation === 'encode' || operation === 'fit' || operation === 'variants';", 'const encodes = () => false;');
    next = sub(next, 'export function moduleRuntime(module, {name, gpu = false, helpers, helper: file, ready} = {}) {', 'export function moduleRuntime(module, {name} = {}) { const gpu = false, helpers = undefined, file = undefined, ready = undefined;');
    next = sub(next, '  const helper = ', '  const helper = false && ');
    next = sub(next, '  const closed = ', '  const closed = null && ');
    next = sub(next, '  const helperModule = ', '  const helperModule = null && ');
    next = sub(next, '  const lone = ', '  const lone = null && ');
    next = sub(next, '      if (!(typeof __RAPIER_JXL_JPEG__ !== "undefined" && __RAPIER_JXL_JPEG__ === true || ', '      if (false && !(typeof __RAPIER_JXL_JPEG__ !== "undefined" && __RAPIER_JXL_JPEG__ === true || ');
    next = sub(next,
      "        ...(!(typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__ === true) && operation === 'format' && hooks.webgpu !== undefined && {[CONFIGURED_WEBGPU]: hooks.webgpu}), signal: hooks.signal, onProgress: hooks.onProgress,\n        ...(hooks.onFrame && {onFrame: hooks.onFrame}),",
      '        signal: hooks.signal, onProgress: hooks.onProgress,');
    next = sub(next,
      "      const driven = !((typeof __RAPIER_JXL_JPEG__ !== 'undefined' && __RAPIER_JXL_JPEG__ === true) || (typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__ === true) || (typeof __RAPIER_JXL_NO_HELPERS__ !== 'undefined' && __RAPIER_JXL_NO_HELPERS__ === true)) && !((typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__ === true) || (typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true)) && encodes(operation) && module[operation][DRIVE];",
      '      const driven = false;');
    next = sub(next,
      "      if (!(typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__ === true) && gpu && (encodes(operation) || operation === 'format') && webgpu === 'required') await gpu('required');\n      if (!((typeof __RAPIER_JXL_JPEG__ !== 'undefined' && __RAPIER_JXL_JPEG__ === true) || (typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__ === true) || (typeof __RAPIER_JXL_NO_HELPERS__ !== 'undefined' && __RAPIER_JXL_NO_HELPERS__ === true)) && !((typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__ === true) || (typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true)) && encodes(operation) && owner && reservation?.count && helpers && helper) {\n        const loaded = await helperModule();\n        if (!closed.has(owner)) await loaded.warmHelpers(owner, reservation, helper);\n      }\n",
      '');
    return sub(next,
      "      if (!(typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__ === true)) {\n        if (final) closed.add(owner);\n        if (pool) await (await pool).closeHelpers(owner, final);\n      }",
      '      {}');
  }
  if (path.endsWith('/v7/module-roles.mjs')) {
    let next = sub(text, "import {moduleRuntime} from './module-runtime.mjs';\n", '');
    next = sub(next,
      'export function inPlace(name, raw, {gpu = false, webgpu = !!gpu, pool, url, prepareOp, runtime: own, requiresCaller} = {}) {',
      'export function inPlace(name, raw, {webgpu = false, prepareOp, runtime: own} = {}) { const gpu = false, pool = undefined, url = undefined, requiresCaller = undefined;');
    next = sub(next,
      "  const live = () => runtime ??= !(typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__ === true) && own ? own(ready) : moduleRuntime(raw, {name, gpu,\n    ...(!(typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__ === true) && {ready, ...(pool && {helpers: async () => pool, helper: ownFile(roleName(name, 'helper'), url)})})});",
      '  const live = () => runtime ??= own(ready);');
    return sub(next,
      "  const release = (typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__ === true) ? null : (ending, final) => new Promise(resolve => resolve(runtime.release(ending, final))).catch(cause => {\n    if (own) throw cause;\n    throw Object.assign(fail('JXL_WORKER', 'terminate() failed'), {cause});\n  });",
      '  const release = (ending, final) => new Promise(resolve => resolve(runtime.release(ending, final)));');
  }
  if (path.endsWith('/v7/surface.mjs')) {
    return sub(text,
      '  const {maxPixels = PIXELS, maxPendingBytes = DEFAULT_INPUT_BYTES, retainedBytes = 0, admitSurface, readAs: requested, half: halfAllowed = false, deferPacked = false} = options;',
      '  const {maxPixels = PIXELS, maxPendingBytes = DEFAULT_INPUT_BYTES, retainedBytes = 0, admitSurface, readAs: requested} = options, halfAllowed = false, deferPacked = false;');
  }
  if (path.endsWith('/v7/canvas-2d.mjs')) {
    let next = sub(text, 'export function copy2d(from, width, height, colorSpace, onCanvas, half = false) {', 'export function copy2d(from, width, height, colorSpace, onCanvas) { const half = false;');
    return sub(next, "export function read2d(context, width, height, requested, half, message = 'canvas read: redraw or RGBA pixels') {", "export function read2d(context, width, height, requested, _half, message = 'canvas read: redraw or RGBA pixels') { const half = false;");
  }
  if (path.endsWith('/v7/worker-runtime.mjs')) {
    let next = sub(text, "import {deviceHeld} from '../device-held.mjs';", 'const deviceHeld = () => false;');
    next = sub(next, "    if (message.frameAck !== undefined) { const job = running.get(message.id); if (job) { job.undelivered--; const wake = job.frameWake; job.frameWake = null; wake?.(); } return; }\n", '');
    next = sub(next, "    if (message.inputAck !== undefined) {\n      const job = running.get(message.id), waiting = job?.waiting;\n      if (waiting?.sequence === message.inputAck) {\n        job.waiting = null;\n        message.ok === true ? waiting.resolve() : waiting.reject(Object.assign(new Error(message.error?.message || 'input reservation'), {code: message.error?.code || 'JXL_WORKER'}));\n      }\n      return;\n    }\n", '');
    return sub(next,
      "    const job = {controller, sequence: 0, waiting: null, undelivered: 0, frameWake: null, frameSequence: 0};\n    // onFrame crosses the port as one message a frame. The decode waits here, so frames never\n    // pile up in the page (backpressure), and an abort ends the wait and then the decode.\n    const frames = message.frames === true ? async (frame, index) => {\n      controller.signal.throwIfAborted();\n      job.undelivered++;\n      // Copied, never transferred: the decoder keeps its last frame for the result.\n      port.postMessage({id, frame, frameIndex: index, frameSequence: ++job.frameSequence});\n      while (job.undelivered >= FRAME_WINDOW && !controller.signal.aborted) await new Promise(resolve => { job.frameWake = resolve; });\n      controller.signal.throwIfAborted();\n    } : undefined;\n    controller.signal.addEventListener('abort', () => { const wake = job.frameWake; job.frameWake = null; wake?.(); }, {once: true});\n    running.set(id, job);\n    const stopInput = () => { const waiting = job.waiting; job.waiting = null; waiting?.reject(controller.signal.reason ?? abortError()); };\n    controller.signal.addEventListener('abort', stopInput, {once: true});\n    const retainInput = bytes => new Promise((resolve, reject) => {\n      if (controller.signal.aborted) { reject(controller.signal.reason); return; }\n      const sequence = ++job.sequence;\n      job.waiting = {sequence, resolve, reject};\n      try { port.postMessage({id, inputBytes: bytes, inputSequence: sequence}); }\n      catch (error) { job.waiting = null; reject(error); }\n    });\n    if (!beside) here = true;\n    const done = () => { stopInput(); controller.signal.removeEventListener('abort', stopInput); running.delete(id); if (!beside) here = false; };\n    handed = true;\n    Promise.resolve().then(() => run(operation, input, options, {maxPixels, maxPendingBytes, retainInput, helpers, webgpu, owner, owned: true, lane: beside ? 1 : 0, alone, signal: controller.signal, ...(frames && {onFrame: frames}), onProgress: progress => port.postMessage({id, progress})}))",
      "    running.set(id, {controller});\n    if (!beside) here = true;\n    const done = () => { running.delete(id); if (!beside) here = false; };\n    handed = true;\n    Promise.resolve().then(() => run(operation, input, options, {maxPixels, maxPendingBytes, helpers, webgpu, owner, owned: true, lane: beside ? 1 : 0, alone, signal: controller.signal, onProgress: progress => port.postMessage({id, progress})}))");
  }
  if (path.endsWith('/v7/result-record.mjs')) {
    let next = sub(text, '    ...originalByteFacts(originalBytes, missed ? null : bytes),\n', '');
    next = sub(next,
      "    ...(reason && {reason}), ...(settings.otherDecoders && {otherDecoders: settings.otherDecoders}),\n    ...(settings.timing && {timing: settings.timing}), ...(settings.textMarks && {textMarks: settings.textMarks}),\n    ...(settings.unproved && {unproved: settings.unproved.map(entry => ({...entry}))}),",
      "    ...(reason && {reason}), ...(settings.textMarks && {textMarks: settings.textMarks}),");
    if (process.env.JXL_TEACH !== '1') {
      next = sub(next, "  if (settings.lexer !== undefined && (typeof settings.lexer !== 'string' || !settings.lexer.length))\n    throw fail('JXL_INTERNAL', 'result-record:lexer');\n", '');
      next = sub(next, ",\n    ...(typeof settings.lexer === 'string' && {lexer: settings.lexer})};", '};');
    }
    return next;
  }
  if (path.endsWith('/photo-whole-search.mjs')) {
    let next = sub(text, "import {transformDCT8, dct8Basis} from './photo-dct.mjs';", 'const transformDCT8 = null, dct8Basis = null;');
    next = sub(next, "import {raisedPlanLf} from './photo-split.mjs';", 'const raisedPlanLf = null;');
    next = sub(next, "import {progressiveWritten} from './progressive-mode.mjs';", 'const progressiveWritten = () => null;');
    next = sub(next, "import {strategyAnsSteps, strategyLfLowerBound, strategyOrderEntry, dct8SharedOf, progressiveTwin, progressiveCarried, progressiveKept, passesKept, keptPasses, answeredLength} from './coefficient-ans.mjs';", "import {strategyAnsSteps, strategyLfLowerBound, strategyOrderEntry, dct8SharedOf} from './coefficient-ans.mjs'; const progressiveTwin = null, progressiveCarried = body => body, progressiveKept = v => v, passesKept = null, keptPasses = () => {}, answeredLength = null;");
    next = sub(next, "import {trialDue, tryStage, leftDevice} from './device-trial.mjs';", 'const trialDue = () => false, tryStage = null, leftDevice = () => true;');
    next = sub(next, "import {offloading, offloadWorkers, sharing, callerIsSlow, noteCallerPace} from './offload.mjs';", 'const offloading = () => false, offloadWorkers = () => 0, sharing = () => false, callerIsSlow = () => false, noteCallerPace = null;');
    next = sub(next, "import {layoutPicture, scoreBandPicture, bandRecipe, packLayout, unpackLayout} from './photo-layout-picture.mjs';", "import {layoutPicture, packLayout, unpackLayout} from './photo-layout-picture.mjs'; const scoreBandPicture = null, bandRecipe = null;");
    next = sub(next, "import {packedPicture, packedPictureSteps} from './photo-packed-picture.mjs';", 'const packedPicture = null, packedPictureSteps = null;');
    next = sub(next, "import {dropCellReference} from './s2-cells.mjs';", 'const dropCellReference = () => {};');
    next = sub(next, "import {phoneGpuOn, ipForward} from './int-phone.mjs';", 'const phoneGpuOn = () => false, ipForward = null;');
    next = sub(next, "import {materialize, fixedStrategyImage, packLayoutDct} from './varblock-core.mjs';", "import {materialize, fixedStrategyImage} from './varblock-core.mjs'; const packLayoutDct = null;");
    next = sub(next, "import {hostGPU} from './gpu-gate.mjs';", 'const hostGPU = () => false;');
    next = sub(next,
      '    const exactOf = (picture, file = null) => Object.assign(function* () { return (yield* scoreFile(file, yield* picture(), WANT_S2)).ssimulacra2; },\n      {...(true && {begin: function* () { if (!journal && !measureOutput) yield* provided().begin(yield* picture(), WANT_S2); }})});',
      '    const exactOf = (picture, file = null) => function* () { return (yield* scoreFile(file, yield* picture(), WANT_S2)).ssimulacra2; };');
    next = sub(next,
      '    const readEntry = (false) ? null : function* (c) {\n      if (typeof c.score === \'function\' && c.score.begin) yield* c.score.begin();\n      if (typeof c.score === \'function\') c.score = yield* c.score();\n      return c;\n    };',
      '    const readEntry = null;');
    next = sub(next,
      '    const floorDoubt = floorScores.doubt?.ssimulacra2 ?? 0, floorGap = floorScores.ssimulacra2 - requested.ssimulacra2;',
      '    const floorDoubt = 0, floorGap = 0;');
    next = sub(next,
      "function* wholeSteps(data, width, height, {quality, lowFilteredQuality, lowFilteredOther, lowBoth = false, lowHighQ = false, screen, smooth: givenSmooth, observe = null, chooseLfGroup, route: lowRoute = null, colorSpace = 'srgb', effort, readingIntent, signal,\n  firstEffort = effort, retainFloor = null, photoAdmission = null, photoSearch = null, maxPixels, measureOutput = null, imageMeasure = null, fit = null,\n  deadzones = null, alpha = false, palette, _sharedNine: sharedNine = null, _phoneRoute: phoneParent = false, _cpuPass: cpuPass = false, ctx = null, onRecipes = null, lexer = null, onLexerEvaluated, chooseFloorGroup, noPhoneRoute = false, regionStill = false, _unifiedLook = false, _measureFive = false, _pictureBand: pictureBand = false}) {",
      "function* wholeSteps(data, width, height, {quality, lowFilteredQuality, smooth: givenSmooth, colorSpace = 'srgb', effort, readingIntent, signal,\n  firstEffort = effort, retainFloor = null, photoAdmission = null, photoSearch = null, maxPixels, measureOutput = null, imageMeasure = null, fit = null,\n  deadzones = null, alpha = false, palette, _sharedNine: sharedNine = null, ctx = null, lexer = null, onLexerEvaluated, chooseFloorGroup, regionStill = false, _unifiedLook = false, _measureFive = false}) {\n  const lowFilteredOther = undefined, lowBoth = false, lowHighQ = false, screen = undefined, observe = null, chooseLfGroup = undefined, lowRoute = null, phoneParent = false, cpuPass = false, onRecipes = null, noPhoneRoute = true, pictureBand = false;");
    next = sub(next, '  const journal = true && !measureOutput && journaling();', '  const journal = false;');
    next = sub(next, '  const lazyKeep = asked >= 8 && !journal && !taught && !measureOutput && !lexed && !fit && width * height > 16384;', '  const lazyKeep = asked >= 8 && !journaling() && !taught && !measureOutput && !lexed && width * height > 16384;');
    next = subAll(next, "offloading('score-band')", 'false');
    next = subAll(next, 'offloading()', 'false');
    next = subAll(next, 'offloadWorkers()', '0');
    next = subAll(next, 'progressiveWritten()', 'null');
    next = sub(next, '        image = image.lazyStrategy && !image.lazyStrategy.held?.() && !false ? packedPicture(image) : materialize(image);', '        image = materialize(image);');
    next = sub(next, '  if (raw.lazyStrategy && !raw.lazyStrategy.held?.() && (effort >= 7 || !false))\n    return raw.packed = yield* packedPictureSteps(raw, bandRecipe);', '  if (raw.lazyStrategy && !raw.lazyStrategy.held?.()) return raw.packed = materialize(raw);');
    next = sub(next, '  const image = raw.strategyData ? raw : raw.packed ?? (raw.lazyStrategy ? (raw.packed = !raw.lazyStrategy.held?.() && !false ? packedPicture(raw) : materialize(raw)) : raw);', '  const image = raw.strategyData ? raw : raw.packed ?? (raw.lazyStrategy ? (raw.packed = materialize(raw)) : raw);');
    next = sub(next, '              if (prepared.retain && !fullPacked) plainPacked = pImg?.lazyStrategy ? packedPicture(pImg) : materialize(pImg);', '              if (prepared.retain && !fullPacked) plainPacked = materialize(pImg);');
    next = sub(next, '                const pL8 = mL8?.lazyStrategy && !mL8.lazyStrategy.held?.() ? packedPicture(mL8) : materialize(mL8);', '                const pL8 = materialize(mL8);');
    next = sub(next, '                      const packed8 = m8?.lazyStrategy && !m8.lazyStrategy.held?.() ? packedPicture(m8) : materialize(m8);', '                      const packed8 = materialize(m8);');
    next = sub(next, '                plainPacked = pImg?.lazyStrategy ? packedPicture(pImg) : materialize(pImg);', '                plainPacked = materialize(pImg);');
    next = sub(next, '        const wEff = isFive ? 5 : Math.max(6, asked);', '        const wEff = Math.max(6, asked);');
    next = sub(next, 'const alphaFive = isFive && alpha;', 'const alphaFive = false;');
    next = sub(next, "          const e5Designs = alphaFive ? (cur.q >= 90 ? ['standard:0', 'dcBuckets:wanted'] : ['standard:0']) : undefined;\n          const file = yield* writeImage(cur.img, isFive ? 5 : 6, false, Infinity, e5Designs);", '          const file = yield* writeImage(cur.img, 6);');
    next = sub(next, "              hit = yield* timedSteps('land-probes', landSix(lexAt, start6, isFive ? 2 : 3));", "              hit = yield* timedSteps('land-probes', landSix(lexAt, start6, 3));");
    next = sub(next, '          const shaped = yield* shapes(q6, cOpts, isFive);', '          const shaped = yield* shapes(q6, cOpts);');
    next = sub(next, '        if (isFive || lexed?.layout &&', '        if (lexed?.layout &&');
    if (process.env.JXL_TEACH !== '1') {
      next = sub(next, "import {lexerBlocksOn, lexerQuantOn, lexerQuantQuality} from './visual-lexer-plan.mjs';", "import {lexerBlocksOn} from './visual-lexer-plan.mjs'; const lexerQuantOn = () => false, lexerQuantQuality = null;");
      next = sub(next, "import {retainsWhole, BAND_PIXELS, RETAINED_BYTES, ONE_PLANE_BYTES, smallHost, bandRetainCap} from './memory-device.mjs';", "import {retainsWhole, BAND_PIXELS, RETAINED_BYTES, ONE_PLANE_BYTES, smallHost} from './memory-device.mjs'; const bandRetainCap = () => false;");
      next = sub(next, "  const taught = (typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true) && true ? (typeof globalThis.__RAPIER_JXL_TEACH === 'function' ? globalThis.__RAPIER_JXL_TEACH : null) : null;", '  const taught = null;');
      next = sub(next, 'const _sharedNine = (false) ? null : sharedNine;', 'const _sharedNine = sharedNine;');
    }
    next = sub(next,
      'function wholeProvider(prepared, signal, device = false, banded = false, unsaturatedMask = false, octile = false, phoneRoute = false, defaultRecipe = null) {',
      'function wholeProvider(prepared, signal, _device = false, banded = false, _unsaturatedMask = false, _octile = false, _phoneRoute = false, defaultRecipe = null) { const device = false, unsaturatedMask = false, octile = false, phoneRoute = false;');
    next = sub(next, '  const journal = true && journaling();', '  const journal = false;');
    next = sub(next, '  const sourceSteps = function* (quality) {', '  const sourceSteps = null, _unusedSourceSteps = false && function* (quality) {');
    next = sub(next, '      if (true && journal && options.keepPlanes && filter === \'gaborish\' && (prepared.retain || !prepared.pres?.get(coreAt(quality).gaborish))) {\n        yield* sourceSteps(quality);\n        check(signal);\n        return retarget(sources.get(keyOf(filter, quality)), quality, options);\n      }', '');
    next = sub(next, '        if ((options.filter ?? \'gaborish\') === \'gaborish\' && (prepared.retain || !prepared.pres?.get(coreAt(quality).gaborish))) yield* sourceSteps(quality);', '');
    next = sub(next, '    const usePhoneRoute = !(typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== \'undefined\' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) && !noPhoneRoute && phoneGpuOn() && !measureOutput && !color?.transform && (color?.space ?? \'srgb\') === \'srgb\' && !smallPicture(width, height) && (asked >= 9 || !!_sharedNine?.isNine || phoneParent);', '    const usePhoneRoute = false;');
    next = sub(next, '    const gpuDz = !(typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== \'undefined\' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) && asked >= 8 && !e8EarnActive && provider.onDevice();', '    const gpuDz = false;');
    next = subAll(next, 'prepared.retain', 'false');
    next = sub(next,
      '  const v6 = v6For(width, height), coreAt = quality => v6Options(prepared, quality), lib = {complete, photoXYBSteps, transformDCT8, dct8Basis, xyb: XYB_TABLES};',
      '  const v6 = v6For(width, height), coreAt = quality => v6Options(prepared, quality), lib = null;');
    next = sub(next, '    onDevice: () => onDevice,', '    onDevice: () => false,');
    next = sub(next, 'onDevice && sparseRows()', 'false');
    next = sub(next, '      if (onDevice && (!options.deadzoneMap || options.gpuDeadzone)) {', '      if (false) {');
    next = sub(next, "      if (true && device && filter === 'gaborish' && coreAt(quality).gaborish && options.fieldScale === undefined && !leftDevice('core', n)) {", '      if (false) {');
    next = sub(next, '        if (options.raisedLf) return yield* spannedSteps(writeImageSteps(image, effort, undefined, undefined, raisedPlanLf()));\n', '');
    next = sub(next,
      '    const answered = new Map();\n    for (const f of [seven, eight, nine]) if (f && !answered.has(f)) { const n = yield* answeredLength(f, isNine ? 9 : 8); if (n !== null) answered.set(f, n); }\n    const size = f => answered.get(f) ?? f.length;',
      '    const size = f => f.length;');
    next = sub(next, '        const n = (yield* answeredLength(f, e)) ?? f.length;', '        const n = f.length;');
    next = sub(next, '        const mineLen = (yield* answeredLength(mine, options.effort)) ?? mine.length, sixLen = (yield* answeredLength(six, 6)) ?? six.length;', '        const mineLen = mine.length, sixLen = six.length;');
    next = sub(next, "      const {laid, ...probe} = yield* stage('low-probe', function* () {\n        const made = yield* lowRun(image.lowQuality), file = lowFiles.get(made);\n        return {file, scores: yield* scoreFile(file, made, want), laid: yield* passesKept(file, effort)};\n      }, undefined, width * height <= 1024);\n      keptPasses(probe.file, laid);\n      return probe;", "      return yield* stage('low-probe', function* () {\n        const made = yield* lowRun(image.lowQuality), file = lowFiles.get(made);\n        return {file, scores: yield* scoreFile(file, made, want)};\n      }, undefined, width * height <= 1024);");
    next = sub(next,
      '        for (const c of kept.slice(before)) files.push({bytes: c.bytes, score: score(c), quality: c.quality, laid: yield* passesKept(c.bytes, effort)});',
      '        for (const c of kept.slice(before)) files.push({bytes: c.bytes, score: score(c), quality: c.quality});');
    next = sub(next,
      '      for (const {laid, ...c} of floor.kept) { keptPasses(c.bytes, laid); kept.push({...c, score: c.score ?? lowExact(c.bytes, c.quality), ...lowMore(c.quality)}); }',
      '      for (const c of floor.kept) kept.push({...c, score: c.score ?? lowExact(c.bytes, c.quality), ...lowMore(c.quality)});');
    next = sub(next, '      const cap = Math.min((yield* answeredLength(fileU, writeEff)) ?? fileU.length, incCap);', '      const cap = Math.min(fileU.length, incCap);');
    next = sub(next, '      const len = (yield* answeredLength(file, writeEff)) ?? file.length;', '      const len = file.length;');
    next = subAll(next, '              const len7 = (yield* answeredLength(e7Bytes, 7)) ?? e7Bytes.length;', '              const len7 = e7Bytes.length;');
    next = sub(next, '                const lenL8 = (yield* answeredLength(fileL8, 8)) ?? fileL8.length;', '                const lenL8 = fileL8.length;');
    next = sub(next, '                    const len8 = (yield* answeredLength(file8, 8)) ?? file8.length;', '                    const len8 = file8.length;');
    next = sub(next, '        const out = yield* progressiveTwin(shown(rawOut, m), effort);', '        const out = shown(rawOut, m);');
    next = sub(next, '        const compare = raised && planFirst && width <= 2048 && height <= 2048 && chooseFloorGroup?.() === 0;', '        const compare = false;');
    next = sub(next, '          : compare && !seedOrders ? spannedSteps(writeImageSteps(m, effort, undefined, undefined, raisedPlanLf()))\n', '');
    next = sub(next, "    const isFive = !(typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) && !(typeof __RAPIER_JXL_RAPIER__ !== 'undefined' && __RAPIER_JXL_RAPIER__ === true) && asked === STILL_MEASURED_EFFORT;", '    const isFive = false;');
    next = sub(next, '        if (isFive && smallPictures() && singleGroup(width, height) && !subSixPicture(width, height) && !alpha && smooth && readingIntent >= 0.75 - 1e-9 && hit) {', '        if (false) {');
    next = sub(next, 'function* follow(targetBytes, curve, minQuality, maxQuality) {', 'const follow = null; function* _unusedFollow(targetBytes, curve, minQuality, maxQuality) {');
    next = sub(next, "export const fitFinalWriter = (typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) ? null : (writerEffort, asked) => asked === 7 && writerEffort < 7 ? 7 : null;", 'export const fitFinalWriter = null;');
    next = sub(next, "export const fitLayoutLevels = (typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) ? null : (effort, asked) => asked === 7 ? [[7, undefined]]\n  : [[6, [4]], [7, undefined]].filter(([level]) => effort >= level);", 'export const fitLayoutLevels = null;');
    next = sub(next, "export const curveBytes = (typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) ? null : function curveBytes(", 'export const curveBytes = null; function _unusedCurveBytes(');
    if (process.env.JXL_TEACH !== '1') {
      next = sub(next, "export const lowPlanPictureSteps = ((typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) && !(typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true)) ? null : function* (", 'export const lowPlanPictureSteps = null; function* _unusedLowPlanPictureSteps(');
      next = sub(next, "import {octileQf, octileField, withOctileField} from './photo-octile-field.mjs';", 'const octileQf = null, octileField = null, withOctileField = null;');
      next = sub(next, "  const maskExperiment = !(typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) && !measureOutput && asked >= 6 && asked <= 9 && maskChroma();", '  const maskExperiment = false;');
      next = sub(next, "  const octileExperiment = !(typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) && !measureOutput && asked >= 6 && asked <= 9 && octileQf();", '  const octileExperiment = false;');
    }
    return next;
  }
  if (path.endsWith('/v7/header-intent.mjs')) {
    let next = sub(text, "import {JxlBits, readSize} from '../jxl-size.mjs';\n", 'const JxlBits = null, readSize = null;\n');
    next = sub(next, "import {BitWriter} from '../bits.mjs';\n", 'const BitWriter = null;\n');
    next = sub(next, "import {JOIN, journalFact, sliceBytes} from '../step-journal.mjs';\n", 'const JOIN = null, journalFact = null, sliceBytes = null;\n');
    next = sub(next, "import {profileFields, lutSamples} from '../icc-transform.mjs';\n", 'const profileFields = null, lutSamples = null;\n');
    return sub(next, "export function withRenderingIntent(bytes, intent, join) {\n  if (!intent || intent === 'relative') return bytes;\n  return bytes[0] === 0xff && bytes[1] === 0x0a ? codestream(bytes, intent, join) : boxed(bytes, intent);\n}", "export function withRenderingIntent(bytes, intent) {\n  if (!intent || intent === 'relative' || bytes[0] !== 0xff || bytes[1] !== 0x0a) return bytes;\n  const code = intent === 'perceptual' ? 0 : intent === 'saturation' ? 2 : intent === 'absolute' ? 3 : -1;\n  if (code < 0) return bytes;\n  const bit = i => (bytes[i >> 3] >> (i & 7)) & 1;\n  const read = (i, n) => { let v = 0; for (let k = 0; k < n; k++) v |= bit(i + k) << k; return v; };\n  let p = 16;\n  if (bit(p++)) { p += 5; p += 3 + (read(p, 3) ? 0 : 5); }\n  else { const SZ = [9, 13, 18, 30]; p += 2 + SZ[read(p, 2)]; const r = read(p, 3); p += 3; if (!r) p += 2 + SZ[read(p, 2)]; }\n  p += 6; p += (read(p, 2) ? 3 : 2) + 1;\n  let wPos = p, midBits = 0, midLen = 0, oldEnd = 0;\n  if (bit(p)) { oldEnd = p + 1; midBits = 0x5c50; midLen = 15; }\n  else {\n    const cs = read(p + 2, 2), psel = cs === 1 ? -1 : read(p + 6, 2), ip = p + (cs === 1 ? 13 : psel < 2 ? 15 : 19), isel = read(ip, 2);\n    if ((isel < 2 ? isel : 2 + read(ip + 2, 4)) === code) return bytes;\n    oldEnd = ip + (isel < 2 ? 2 : 6); wPos = ip;\n  }\n  const oldByteEnd = (oldEnd + 10) >> 3, iBits = code < 2 ? code : 2 | ((code - 2) << 2), iLen = code < 2 ? 2 : 6;\n  const newByteEnd = (wPos + midLen + iLen + 10) >> 3, out = new Uint8Array(newByteEnd + bytes.length - oldByteEnd);\n  const put = (pos, val, len) => { for (let k = 0; k < len; k++) if ((val >> k) & 1) out[(pos + k) >> 3] |= 1 << ((pos + k) & 7); };\n  out.set(bytes.subarray(0, wPos >> 3));\n  for (let i = (wPos >> 3) << 3; i < wPos; i++) if (bit(i)) out[i >> 3] |= 1 << (i & 7);\n  if (midLen) { put(wPos, midBits, midLen); wPos += midLen; }\n  put(wPos, iBits, iLen); put(wPos + iLen, 4, 3);\n  out.set(bytes.subarray(oldByteEnd), newByteEnd);\n  return out;\n}");
  }
  if (path.endsWith('/icc-write.mjs')) {
    let next = sub(text, "import {profileFields} from './icc-transform.mjs';\n", '');
    return sub(next, 'export function fastICC(profile) {', 'export const fastICC = null; function _unusedFastICC(profile) {');
  }
  if (path.endsWith('/photo-job.mjs')) {
    return sub(text, "import {spaceTransform} from './icc-transform.mjs';\n", 'const spaceTransform = null;\n');
  }
  if (path.endsWith('/v7/result-reference.mjs')) {
    let next = sub(text, "import {CAPTURE_PROTECTION} from '../capture-protection.mjs';\n", '');
    next = sub(next, 'OPTION_SYMBOLS.add(CAPTURE_PROTECTION);\n', '');
    return sub(next, '  if (reference !== undefined) options?.[CAPTURE_PROTECTION]?.bind(reference, source);\n', '');
  }
  if (path.endsWith('/v7/run-capture.mjs')) {
    let next = sub(text, "import {CAPTURE_PROTECTION} from '../capture-protection.mjs';\n", '');
    next = sub(next, '          options[CAPTURE_PROTECTION]?.referenceRows(y, band); return band.data; };', '          return band.data; };');
    next = subAll(next, 'if (captureExact(result)) options[CAPTURE_PROTECTION]?.full(result, width, height);\n', '');
    next = sub(next, '    if (captureExact(part)) coding[CAPTURE_PROTECTION]?.full(part, width, count);\n', '');
    next = sub(next, '  coding[CAPTURE_PROTECTION]?.join(bytes, width, height, parts, rows);\n', '');
    return sub(next, 'export async function runCapture(input, options, hooks) {', 'export const runCapture = null; async function _unusedRunCapture(input, options, hooks) {');
  }
  if (path.endsWith('/capture-photo.mjs')) {
    let next = sub(text, "import {CAPTURE_PROTECTION} from './capture-protection.mjs';\n", '');
    next = sub(next, "import {lowWholePhotoSteps} from './photo-low.mjs';", 'const lowWholePhotoSteps = null;');
    next = sub(next, 'const runWhole=at=>(options.wholePhoto??lowWholePhotoSteps)(', 'const runWhole=at=>options.wholePhoto(');
    next = sub(next, "import {encodeCaptureSteps, encodeCaptureBytes, captureBandSteps, captureCompareLevel, captureExact, markCaptureExact, markNoPhotoExact, CAPTURE_LEVEL, CAPTURE_BASE, CAPTURE_FLOOR, CAPTURE_SMALL_FLOOR, CAPTURE_PATCHES, CAPTURE_TOOLS, CAPTURE_TRACE, CAPTURE_HELPERS, CAPTURE_GPU, DEFAULT_EFFORT, LEVELS} from './capture-codec.mjs';", "import {encodeCaptureSteps, encodeCaptureBytes, captureBandSteps, captureCompareLevel, captureExact, markCaptureExact, markNoPhotoExact, CAPTURE_LEVEL, CAPTURE_BASE, CAPTURE_FLOOR, CAPTURE_SMALL_FLOOR, CAPTURE_PATCHES, CAPTURE_TOOLS, CAPTURE_HELPERS, CAPTURE_GPU, DEFAULT_EFFORT, LEVELS} from './capture-codec.mjs';");
    next = sub(next,
      '  const level={effort,[CAPTURE_TOOLS]:tools,[CAPTURE_TRACE]:trace,...asks,...captureCompareLevel(effort)};',
      '  const level={effort,[CAPTURE_TOOLS]:tools,...asks,...captureCompareLevel(effort)};');
    next = sub(next,
      '  const effort=options.effort??DEFAULT_EFFORT,tools=options[CAPTURE_TOOLS],trace=options[CAPTURE_TRACE],asks={[CAPTURE_HELPERS]:options[CAPTURE_HELPERS],[CAPTURE_GPU]:options[CAPTURE_GPU]};\n  return {colorSpace,quality,effort,tools,trace,asks,level:{effort,[CAPTURE_TOOLS]:tools,[CAPTURE_TRACE]:trace,...asks},exactRects:(typeof __RAPIER_JXL_PAGE_RECTS__===\'undefined\'||__RAPIER_JXL_PAGE_RECTS__===true)?options.exactRects??[]:[]};',
      '  const effort=options.effort??DEFAULT_EFFORT,tools=options[CAPTURE_TOOLS],asks={[CAPTURE_HELPERS]:options[CAPTURE_HELPERS],[CAPTURE_GPU]:options[CAPTURE_GPU]};\n  return {colorSpace,quality,effort,tools,asks,level:{effort,[CAPTURE_TOOLS]:tools,...asks},exactRects:(typeof __RAPIER_JXL_PAGE_RECTS__===\'undefined\'||__RAPIER_JXL_PAGE_RECTS__===true)?options.exactRects??[]:[]};');
    next = sub(next, '  const {colorSpace,quality,effort,tools,trace,asks,level:admittedLevel,exactRects:rects}=admitted(', '  const {colorSpace,quality,effort,tools,asks,level:admittedLevel,exactRects:rects}=admitted(');
    next = sub(next, ',tools,trace,asks,', ',tools,asks,');
    next = sub(next, ',tools,trace,asks={},', ',tools,asks={},');
    next = subAll(next, '[CAPTURE_PROTECTION]:options[CAPTURE_PROTECTION],', '');
    next = sub(next, ',[CAPTURE_PROTECTION]:protection}={}', ',protection}={}');
    next = subAll(next, 'options[CAPTURE_PROTECTION]', 'undefined');
    if (process.env.JXL_TEACH !== '1') {
      next = sub(next,
        "const regionLexer = carried => (typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true) &&\n  (globalThis.__RAPIER_JXL_REGION_LEXER === true || carried === true);\nlet regionHook=null;\nexport const setRegionFrameHook=fn=>{if(!UPLOAD)regionHook=fn;};",
        'const regionLexer = () => false, regionHook = null;\nexport const setRegionFrameHook = () => {};');
      next = sub(next,
        "  const useLexer=(typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true)&&regionLexer(jobRegionLexer);\n  const reference=!UPLOAD&&useLexer&&regionHook&&intent!==undefined&&!graphic&&effort>=4&&effort<=5&&quality<100?(exact?raw.slice():raw):null;",
        '');
      next = sub(next,
        '  if(!UPLOAD&&reference){\n    const planned=regionHook({pixels,reference,width,height,quality,areas,photoCrops,colorSpace,effort,placement,exact,intent,regionLexer:true});\n    if(planned)return planned;\n  }\n',
        '');
      next = sub(next,
        '  const place=img=>placement===undefined?(useLexer?{...img,_regionLexer:true}:img):{...img,placement,...(useLexer&&{_regionLexer:true})};',
        '  const place=img=>placement===undefined?img:{...img,placement};');
      next = sub(next,
        "  const useLexer = (typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true) && regionLexer();\n  const baseRungKey = pageData && regionMemo && job.photoCropsComplete !== false ? `${placement?.crop?.x},${placement?.crop?.y},${width}x${height}:${placement?.isLastFrame?1:0}:${placement?.mask?1:0}:${quality}:${areas?areas.map(a=>`${a.x},${a.y},${a.width},${a.height},${a.quality}`).join(';'):'-'}:${photoBlockEffort}` : null;\n  const memoKey = baseRungKey ? (useLexer ? `${baseRungKey}:${photoBlocks?.lexed?1:0}:${writerEffort}:${readingIntent}:${readingLook}` : `${baseRungKey}:${writerEffort}:${readingIntent}:${readingLook}`) : null;\n  const plainKey = useLexer && baseRungKey && photoBlocks?.lexed ? `${baseRungKey}:0:${writerEffort}:${readingIntent}:${readingLook}` : null;\n  const plainMemo = plainKey ? regionMemo.get(plainKey) : null, floorCached = plainMemo?.data === pageData ? plainMemo : null;",
        "  const baseRungKey = pageData && regionMemo && job.photoCropsComplete !== false ? `${placement?.crop?.x},${placement?.crop?.y},${width}x${height}:${placement?.isLastFrame?1:0}:${placement?.mask?1:0}:${quality}:${areas?areas.map(a=>`${a.x},${a.y},${a.width},${a.height},${a.quality}`).join(';'):'-'}:${photoBlockEffort}` : null;\n  const memoKey = baseRungKey ? `${baseRungKey}:${writerEffort}:${readingIntent}:${readingLook}` : null;");
      next = sub(next,
        '    ...(floorImage && (useLexer ? {floorImage,floorCached,floorWriter:()=>writeImage(floorImage,job.effort,placement)} : {floorImage,floorBytes:writeImage(floorImage,job.effort,placement)})),',
        '    ...(floorImage && {floorImage,floorBytes:writeImage(floorImage,job.effort,placement)}),');
      next = sub(next,
        "  const taught=(typeof __RAPIER_JXL_TEACH__==='undefined'||__RAPIER_JXL_TEACH__===true)&&typeof globalThis.__RAPIER_JXL_TEACH==='function'?globalThis.__RAPIER_JXL_TEACH:null;",
        '  const taught = null;');
      next = sub(next,
        "    const told=taught?{decision:'capture-frame',effort,rung:photoBlockEffort??null,x:kept[i].r.x,y:kept[i].r.y+top,width:kept[i].r.width,height:kept[i].r.height,\n      quality:jobs[i].quality,areas:jobs[i].areas?.length??0,photo:kept[i].photo,masked:!!kept[i].masked,union:!!kept[i].union,graphic:!!kept[i].graphic,base:baseBytes.length}:null;\n",
        '');
      next = sub(next, '    if(told)taught({...told,bytes:parts.at(-1).length});\n', '');
      next = sub(next,
        "  const pageLowSwitch=(typeof __RAPIER_JXL_TEACH__==='undefined'||__RAPIER_JXL_TEACH__===true)&&globalThis.__RAPIER_JXL_CAPTURE_PAGE_LOW===true;\n",
        '');
      next = sub(next, '  const regionEffort=pageLowSwitch&&lowAsked===5?5:effort;', '  const regionEffort=effort;');
      next = sub(next, 'facts:options[CAPTURE_FACTS],lexer:options.lexer,onLexerEvaluated:options.onLexerEvaluated,', 'facts:options[CAPTURE_FACTS],');
      next = sub(next, '...(route&&{firstEffort:4,retainFloor}),...(route?.lexer&&(asked!==6||width*height>400000)&&{lexer:route.lexer}),...(route?.onLexerEvaluated&&(asked!==6||width*height>400000)&&{onLexerEvaluated:route.onLexerEvaluated}),', '...(route&&{firstEffort:4,retainFloor}),');
    }
    return next;
  }
  if (path.endsWith('/capture-patched.mjs')) {
    let next = sub(text, "import {CAPTURE_PROTECTION} from './capture-protection.mjs';\n", '');
    next = sub(next,
      "import {captureBoxLines, captureGroundCells, captureTextMask, captureGrounded, captureMaskComponents, captureInkBits, captureMarkFacts, captureMarkStrokes, captureProtectedBoxes, captureInkKeep, capturePatchMarks, releaseMaskArena} from './capture-kernels.mjs';",
      "import {captureBoxLines, captureTextMask, captureGrounded, captureMaskComponents, captureMarkFacts, captureMarkStrokes, captureProtectedBoxes, captureInkKeep, capturePatchMarks, releaseMaskArena} from './capture-kernels.mjs';");
    next = sub(next, 'export function groundCells(data, width, height, box, text = null) {', 'export const groundCells = null; function _unusedGroundCells(data, width, height, box, text = null) {');
    next = sub(next,
      'export function solidInk(data, width, box, ground = null) {\n  // In the kernels (capture-kernels.mjs captureInkKeep, capture-masks.wat inkKeep). Each run of equal samples in a row counts\n  // its pairs at once; the colour that first passes the most so far is the text\'s `c`. On a picture, runs of the ground\'s\n  // colours do not count, and a run of a STRONG ring colour (the picture beside the box holds it: a dark feature beside a\n  // dark caption) makes the box strong (the box\'s glyphs exact, its ground still the picture\'s). The strong colours\n  // make the read ambiguous only where the text\'s colour may be one of the ring\'s (a map\'s attribution bar,\n  // white over a green park): unambiguous where `c` is none of the ring\'s and every ring colour forming as many runs as it\n  // fills half the box or more (products\' badges, white on red). Kept: on a picture, the samples within NEAR of one that\n  // does not stand out from `c`, is unlike the ring\'s, or (strong) is in a STRONG cell; else every sample standing out\n  // from `c` lies within NEAR of it, and kept are those within NEAR of `c` or of either side of a STEP. Null where the\n  // box reads as no solid text (no counted run on a picture; under one run pair in 50 samples otherwise).\n  const read = captureInkKeep(data, width, box, ground);\n  return read && solidParts(data, width, box, ground, read.strong, read.keep);\n}\n// solidInk\'s parts of the kept samples and its picture test.\nfunction solidParts(data, width, box, ground, strong, keep) {\n  const {x: X, y: Y, w, h} = box, n = w * h;\n  // Parts and their bounds: each row\'s runs of kept samples, joined to the runs of the row above that touch them (eight\n  // neighbours: overlapping or meeting at a corner), in the order of each part\'s first sample (capture-kernels.mjs\n  // captureMaskComponents).\n  const out = captureMaskComponents(keep, w, h).map(r => ({x: X + r.x, y: Y + r.y, width: r.width, height: r.height}));\n  const parts = patchBoxes(out, Infinity, Infinity);\n  if (ground && parts.reduce((s, r) => s + r.w * r.h, 0) >= (strong ? STRONG_KEPT : PICTURE_KEPT) * n) return null;\n  // A box with the picture\'s strong colours in it reads finer than whole only where the samples it leaves to the picture\n  // are the picture\'s own detail (gradient residuals of STRONG_BITS a sample or more): a smooth ground is cheaper kept.\n  // Or where nothing it leaves to the picture is off its clamped-gradient prediction by more than FLAT (a flat\n  // ground: no ink can be there; dashboard phone\'s headings over rules of their own colour), in a box of FLAT_BOX samples\n  // or more (a smaller box\'s parts cost more than its flat ground does kept: dashboard desktop\'s labels). The residual\n  // bits and the samples off are the kernels\' (capture-kernels.mjs captureInkBits).\n  if (strong) {\n    const {bits, out, off} = captureInkBits(data, width, box, parts);\n    if ((off || n < FLAT_BOX) && bits < STRONG_BITS * out) return null;\n  }\n  // The kept samples go with the parts: the samples of a part not kept are its ground (masked()).\n  parts.kept = {x: X, y: Y, w, h, keep};\n  return parts;\n}',
      'export function solidInk(data, width, box) {\n  const read = captureInkKeep(data, width, box, null);\n  if (!read) return null;\n  const {x: X, y: Y, w, h} = box;\n  return patchBoxes(captureMaskComponents(read.keep, w, h).map(r => ({x: X + r.x, y: Y + r.y, width: r.width, height: r.height})), Infinity, Infinity);\n}');
    next = sub(next, 'function groundOf(reads, width, height) {', 'const groundOf = () => null; function _unusedGroundOf(reads, width, height) {');
    next = sub(next,
      '  let solid, plainOwn, freed, glyphs, ground;\n  if (shared) {\n    ({solid, plainOwn, freed, glyphs} = shared);\n    ground = shared.groundBase ? shared.groundBase.slice() : null;\n  } else {\n    const own = exactRects.filter(r => r.solidText === true);\n    solid = patchBoxes(own, width, height);\n    plainOwn = patchBoxes(exactRects.filter(r => r.solidText !== true), width, height);\n    const released = textMask ? releasedBoxes(own, releasedRects, textMask, width, height) : null;\n    freed = solid.map(b => !!textMask && onPicture(b) && released(b));\n    const reads = solid.map((b, i) => freed[i] ? [] : onPicture(b) ? [b] : solidInk(data, width, b) ?? [b]);\n    glyphs = reads.flat();\n    ground = groundOf(solid.flatMap((b, i) => onPicture(b) ? [reads[i]] : []), width, height);\n  }',
      '  let solid, plainOwn, freed, glyphs;\n  if (shared) {\n    ({solid, plainOwn, freed, glyphs} = shared);\n  } else {\n    const own = exactRects.filter(r => r.solidText === true);\n    solid = patchBoxes(own, width, height);\n    plainOwn = patchBoxes(exactRects.filter(r => r.solidText !== true), width, height);\n    const released = textMask ? releasedBoxes(own, releasedRects, textMask, width, height) : null;\n    freed = solid.map(b => !!textMask && onPicture(b) && released(b));\n    glyphs = solid.flatMap((b, i) => freed[i] ? [] : onPicture(b) ? [b] : solidInk(data, width, b) ?? [b]);\n  }');
    next = sub(next, '  if (shared && !ground) {', '  if (shared) {');
    next = sub(next, '    for (const b of inked) for (const u of uncoveredBoxes(width, b, covered)) pieces.push(masked(data, width, u, ground) ?? u);', '    for (const b of inked) append(pieces, uncoveredBoxes(width, b, covered));');
    next = sub(next,
      '  for (const r of masks) if (r.under && under) for (let y = 0; y < r.h; y++) for (let x = 0; x < r.w; x++) if (r.mask[y * r.w + x]) {\n    const o = ((r.y + y) * width + r.x + x) * 4;\n    out[o] = under[o]; out[o + 1] = under[o + 1]; out[o + 2] = under[o + 2];\n  }\n  for (const r of masks) if (!(r.under && under)) for (let y = 0; y < r.h; y++) {\n    const row = (r.y + y) * width;\n    for (let x = 0; x < r.w;) {\n      if (!r.mask[y * r.w + x]) { x++; continue; }\n      let e = x; while (e < r.w && r.mask[y * r.w + e]) e++;\n      const L = r.x + x > 0 ? (row + r.x + x - 1) * 4 : -1, R = r.x + e < width ? (row + r.x + e) * 4 : -1;\n      for (let k = x; k < e; k++) {\n        const t = (k - x + 1) / (e - x + 1), o = (row + r.x + k) * 4;\n        for (let c = 0; c < 3; c++) { const a = L >= 0 ? out[L + c] : R >= 0 ? out[R + c] : 255, b = R >= 0 ? out[R + c] : a; out[o + c] = Math.round(a + (b - a) * t); }\n      }\n      x = e;\n    }\n  }',
      "  for (const r of masks) {\n    if (!(r.under && under)) throw fault('JXL_INTERNAL', 'capture-patched:ink');\n    for (let y = 0; y < r.h; y++) for (let x = 0; x < r.w; x++) if (r.mask[y * r.w + x]) {\n      const o = ((r.y + y) * width + r.x + x) * 4;\n      out[o] = under[o]; out[o + 1] = under[o + 1]; out[o + 2] = under[o + 2];\n    }\n  }");
    next = sub(next,
      '    const reads = solid.map((b, i) => freed[i] ? [] : onPicture(b) ? [b] : solidInk(source, width, b) ?? [b]), glyphs = reads.flat();\n    const groundBase = groundOf(solid.flatMap((b, i) => onPicture(b) ? [reads[i]] : []), width, height);\n    return textShared = {solid, plainOwn, freed, glyphs, groundBase, groups: null, covered: null, boxCache: null};',
      '    const glyphs = solid.flatMap((b, i) => freed[i] ? [] : onPicture(b) ? [b] : solidInk(source, width, b) ?? [b]);\n    return textShared = {solid, plainOwn, freed, glyphs, groups: null, covered: null, boxCache: null};');
    next = sub(next, ', [CAPTURE_PROTECTION]: collector', '');
    next = sub(next, '  const selectedProtection = collector?.patches(width, height, all);\n', '');
    next = sub(next, ' collector?.record(bytes, selectedProtection); return ordered(bytes);', ' return ordered(bytes);');
    next = sub(next, '!collector && ', '');
    return sub(next, '  collector?.record(bytes, selectedProtection);\n', '');
  }
  if (path.endsWith('/capture-kernels.mjs')) {
    let next = sub(text,
      "export function capturePlaneHash(plane) {\n  const jpeg = typeof __RAPIER_JXL_JPEG__ !== 'undefined' && __RAPIER_JXL_JPEG__;\n  return (!jpeg && !(plane instanceof I16)\n    ? callFit(k => k.treeNumbersHash, [into(F64, plane), plane.length, out(U32, 2)], true)[1]\n    : callFit(k => k.treePlaneHash, [into(I16, plane), plane.length, out(U32, 4)], true)[1]).join(':');\n}",
      "export function capturePlaneHash(plane) {\n  if (!(plane instanceof I16)) outside();\n  return callFit(k => k.treePlaneHash, [into(I16, plane), plane.length, out(U32, 4)], true)[1].join(':');\n}");
    return sub(next,
      "  if ((typeof __RAPIER_JXL_JPEG__ === 'undefined' || !__RAPIER_JXL_JPEG__) && (!(a instanceof I16) || !(b instanceof I16)))\n    return Boolean(callFit(k => k.treeNumbersEqual, [into(F64, a), into(F64, b), n], true)[0]);",
      '  if (!(a instanceof I16) || !(b instanceof I16)) outside();');
  }
  if (path.endsWith('/v7/capture-photo-runner.mjs')) {
    let next = sub(text, "import {lowLexer} from '../look-table.mjs';\n", '');
    next = sub(next, '  const target = targetSteps ? targetSteps(settings, selected) : null;', '  const target = null;');
    next = sub(next, '    if (recorded?.lexer) facts.lexer = recorded.lexer;\n', '');
    next = sub(next, "lowPhotoSteps(data, width, height, {...settings, colorSpace: 'srgb'}, route, lowLexer() && (settings.effort === 4 || settings.effort === 5) ? lexer : null)", "lowPhotoSteps(data, width, height, {...settings, colorSpace: 'srgb'}, route)");
    next = sub(next, '    if (!runPhoto && backend.enableWholeLow !== false) {', '    if (false) {');
    next = sub(next, '    const lossy = runPhoto ? await runPhoto({input, options, hooks: quiet(true), coding, photo, exact})\n      : await runCaptureUsing(input, options, quiet(true), lowCoding, photo);', '    const lossy = await runPhoto({input, options, hooks: quiet(true), coding, photo, exact});');
    return sub(next, 'export function lowCaptureRunner(tools = CAPTURE_TOOLS_LEAN, backend = {}) {\n  return capturePhotoRunner(tools, backend);\n}', 'export const lowCaptureRunner = null;');
  }
  if (path.endsWith('/v7/capture-photo-ladder.mjs')) {
    let next = sub(text, "import {stillWholeLowLexer} from './still-whole-low.mjs';", 'const stillWholeLowLexer = () => null;');
    if (process.env.JXL_TEACH !== '1') {
      next = sub(next,
        "      let got = null, evaluatedLexer = null;\n      const asked = new Map(), read = candidate.regionQuality;\n      if (admission && coder === photo) admission.watch();\n      const onEval = id => { if (typeof id === 'string' && id) evaluatedLexer = id; };\n      const candidateRoute = candidate.wholePhotoRoute ? {...candidate.wholePhotoRoute, onLexerEvaluated: onEval} : undefined;\n      const activeCandidate = candidateRoute ? {...candidate, wholePhotoRoute: candidateRoute} : candidate;\n      const bytes = await runCaptureUsing(input, {...ownOptions, [CAPTURE_SMALL_FLOOR]: exactFloor}, {\n        ...hooks,\n        onProgress: hooks.onProgress && (f => { if (f < 1) hooks.onProgress(from + f * span); }),\n        onEncoded: r => { got = evaluatedLexer ? {...r, lexer: evaluatedLexer} : r; },",
        '      let got = null;\n      const asked = new Map(), read = candidate.regionQuality;\n      if (admission && coder === photo) admission.watch();\n      const candidateRoute = candidate.wholePhotoRoute, activeCandidate = candidate;\n      const bytes = await runCaptureUsing(input, {...ownOptions, [CAPTURE_SMALL_FLOOR]: exactFloor}, {\n        ...hooks,\n        onProgress: hooks.onProgress && (f => { if (f < 1) hooks.onProgress(from + f * span); }),\n        onEncoded: r => { got = r; },');
      next = sub(next,
        "    const searched = ((typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true) && regionLexer()) ? Object.assign(table(settled), {\n      tight: state.size > 0 && [...state.values()].every(s => s.hi !== null && Number.isFinite(s.sHi) && s.sHi - s.floor < 0.65),\n    }) : table(settled);\n    // Write the settled readings unless the last file already held every region at them.\n    const held = last && new Map(last.asked), lexed = ((typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true) && regionLexer()) && candidates[0]?.lexedBlocks;\n    if (!held || [...state].some(([k, s]) => held.get(k) !== settled(k, s))) await write(settled);\n    if (lexed) await run({...coding, ...candidates[0], photoBlocks: lexed, photoAdmission: admission, regionQuality: searched});",
        '    const searched = table(settled);\n    const held = last && new Map(last.asked);\n    if (!held || [...state].some(([k, s]) => held.get(k) !== settled(k, s))) await write(settled);');
      next = sub(next,
        "  if (admission && best && !noPhotoExact && coding.lowerRegionQuality && !wholePhotoRoute?.complete && !(((typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true) && regionLexer()) && candidates.length === 1 && candidates[0]?.lexedBlocks && searched?.tight)) await run({...coding, ...candidates[0], ...(((typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true) && regionLexer()) && candidates[0]?.lexedBlocks && {photoBlocks: candidates[0].lexedBlocks}), photoAdmission: admission, regionQuality: coding.lowerRegionQuality});",
        '  if (admission && best && !noPhotoExact && coding.lowerRegionQuality && !wholePhotoRoute?.complete) await run({...coding, ...candidates[0], photoAdmission: admission, regionQuality: coding.lowerRegionQuality});');
      next = sub(next,
        "    let ladderLexer = null;\n    const wholeLexer = asked === 6 && policy.lexer ? stillWholeLowLexer(asked, policy.lexer, id => { ladderLexer?.(id); }) : null;\n    const wholePhotoRoute = {effort: asked, complete: false, ...(wholeLexer && !wholeLexer.seed && {lexer: wholeLexer})};\n    // The order of the call's no-hint and hinted files, set at its first write (capture-patched.mjs pageRoute).\n    const lexer = ((typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true) && regionLexer()) && asked <= 6 && policy.lexer ? stillWholeLowLexer(asked, policy.lexer, id => { ladderLexer?.(id); }) : null;\n    const lexedBlocks = lexer && Object.assign((rows, width, height, opts) => {\n      ladderLexer = opts.wholePhotoRoute?.onLexerEvaluated ?? null;\n      return policy.regionPhotoFrameSteps(rows, width, height, {...opts, lexer});\n    }, {lexed: true});\n    const regionMemo = Object.assign(new Map(), {stillRegionSteps: policy.stillRegionSteps, letteredRegionSteps: policy.letteredRegionSteps, wholePhotoRoute, photoSearch: policy.photoSearch, onLexerEvaluated: call.coding?.onLexerEvaluated});\n    const engine = {photoBlocks: policy.regionPhotoFrameSteps, ...(lexedBlocks && {lexedBlocks}), photoSearch: policy.photoSearch, photoScoreMemo: looks.scoreMemo, baseMemo: new Map(), regionMemo, wholePhotoRoute, pageRoute: {}};",
        '    const wholePhotoRoute = {effort: asked, complete: false};\n    const regionMemo = Object.assign(new Map(), {stillRegionSteps: policy.stillRegionSteps, letteredRegionSteps: policy.letteredRegionSteps, wholePhotoRoute, photoSearch: policy.photoSearch, onLexerEvaluated: call.coding?.onLexerEvaluated});\n    const engine = {photoBlocks: policy.regionPhotoFrameSteps, photoSearch: policy.photoSearch, photoScoreMemo: looks.scoreMemo, baseMemo: new Map(), regionMemo, wholePhotoRoute, pageRoute: {}};');
    }
    return next;
  }
  if (process.env.JXL_TEACH !== '1' && path.endsWith('/v7/still-whole-low.mjs')) {
    let next = sub(text, "import {letteredSteps, lettersRead} from './page-route.mjs';", 'const letteredSteps = null, lettersRead = null;');
    next = sub(next, "import {textFloorEligible, textFloorSteps} from '../text-floor.mjs';", 'const textFloorEligible = null, textFloorSteps = null;');
    next = sub(next, "import {planGate, lowPlanPictureSteps} from '../photo-whole-search.mjs';", 'const planGate = null, lowPlanPictureSteps = null;');
    next = sub(next, "import {writeImageSteps} from '../photo-image-write.mjs';", 'const writeImageSteps = null;');
    next = sub(next, "import {bespokeLookMeasure} from '../photo-look-bespoke.mjs';", 'const bespokeLookMeasure = null;');
    next = sub(next, "import {seedLexer, lexerQuantOn} from '../visual-lexer-plan.mjs';", 'const seedLexer = null, lexerQuantOn = () => false;');
    next = sub(next, 'export function stillWholeLowLexer(', 'export const stillWholeLowLexer = null; function _unusedStillWholeLowLexer(');
    return sub(next, "export function* stillWholeLowCaptureSteps(data, width, height, {effort, readingIntent, signal, facts, lexer, onLexerEvaluated, exactSteps, capQuality}) {\n  const activeLexer = lexer ? stillWholeLowLexer(effort, lexer, onLexerEvaluated) : null;\n  const targetSteps = activeLexer && stillWholeLowTargetSteps ? (settings, selected) => stillWholeLowTargetSteps(data, width, height, settings, {\n    intent: readingIntent,\n    signal,\n    selected,\n    lexer: activeLexer,\n    onLexerEvaluated,\n  }) : null;\n  return yield* lowWholeCaptureSteps(data, width, height, {effort, readingIntent, signal, facts, exactSteps, capQuality, targetSteps, lexer: activeLexer});\n}", "export function* stillWholeLowCaptureSteps(data, width, height, {effort, readingIntent, signal, facts, exactSteps, capQuality}) {\n  return yield* lowWholeCaptureSteps(data, width, height, {effort, readingIntent, signal, facts, exactSteps, capQuality});\n}");
  }
  if (path.endsWith('/v7/low-intent-quality.mjs')) {
    let next = sub(text, 'export const settledWideFacts = /* @__PURE__ */ new WeakMap();\n', 'export const settledWideFacts = null;\n');
    next = sub(next, 'let callFacts = /* @__PURE__ */ new WeakMap(), callWideFacts = /* @__PURE__ */ new WeakMap();\nonCallEnd(() => { callFacts = new WeakMap(); callWideFacts = new WeakMap(); }, () => { callFacts = new WeakMap(); callWideFacts = new WeakMap(); });', 'let callFacts = /* @__PURE__ */ new WeakMap();\nonCallEnd(() => { callFacts = new WeakMap(); }, () => { callFacts = new WeakMap(); });');
    next = sub(next, "export const lowIntentWideEligible = picture => nativeRgb(picture) && picture.colorSpace === 'display-p3';\n", 'export const lowIntentWideEligible = null;\n');
    next = sub(next, "export function lowIntentFacts(picture, {wide = false} = {}) {\n  // Eligibility first: settled facts are keyed by the samples, and the same samples can come back as another picture\n  // (a Display P3 description), which must not read the sRGB call's facts.\n  if (!(wide ? lowIntentWideEligible(picture) : lowIntentEligible(picture))) return {eligible: false};\n  const {data, width, height} = picture;\n  const settled = (wide ? settledWideFacts : settledFacts).get(data);\n  if (settled) return settled;\n  const canMemo = inCall() && !journalFact(data, JOIN) && !shapeFloors.has(data);\n  if (canMemo) {\n    const hit = (wide ? callWideFacts : callFacts).get(data);", "export function lowIntentFacts(picture) {\n  if (!lowIntentEligible(picture)) return {eligible: false};\n  const {data, width, height} = picture;\n  const settled = settledFacts.get(data);\n  if (settled) return settled;\n  const canMemo = inCall() && !journalFact(data, JOIN) && !shapeFloors.has(data);\n  if (canMemo) {\n    const hit = callFacts.get(data);");
    return sub(next, '  if (canMemo) (wide ? callWideFacts : callFacts).set(data, out);', '  if (canMemo) callFacts.set(data, out);');
  }
  if (path.endsWith('/jpeg-kernels.mjs')) {
    let next = sub(text, "import {JPEG_GENERAL_ROWS} from './jpeg-general-rows-bytes.mjs';\n", '');
    next = sub(next, "import {hybridToken} from './prefix.mjs';\n", '');
    next = sub(next, "import {drainBits} from './kernel-call.mjs';\n", '');
    next = sub(next,
      'const DPARAMS = 1048576, DBAND = 1049600, DIN = 1261568, BAND_BYTES = DIN - DBAND;\nconst CTAB = 7426048, CTAB_END = 9523200, DYNAMIC = 11882496;\nconst GROUP_VALUES = 3 * 1024 * 64, WCOEFFS = DYNAMIC, WCTXS = WCOEFFS + GROUP_VALUES * 4, WVALUES = WCTXS + GROUP_VALUES * 2;\nconst DECODE_CAP = 64 * 1048576;',
      'const CTAB = 7426048;');
    next = sub(next,
      'let buf, viewBase = -1, f64, f32, u32, i32, u16, i16, u8;\n    const views = () => {\n      if (buf === memory.buffer && viewBase === jBase) return;\n      buf = memory.buffer; viewBase = jBase;\n      f64 = new Float64Array(buf, jBase); f32 = new Float32Array(buf, jBase); u32 = new Uint32Array(buf, jBase);\n      i32 = new Int32Array(buf, jBase); u16 = new Uint16Array(buf, jBase); i16 = new Int16Array(buf, jBase); u8 = new Uint8Array(buf, jBase);\n    };',
      'let buf, viewBase = -1, f64, u32, i32, u8;\n    const views = () => {\n      if (buf === memory.buffer && viewBase === jBase) return;\n      buf = memory.buffer; viewBase = jBase;\n      f64 = new Float64Array(buf, jBase); u32 = new Uint32Array(buf, jBase); i32 = new Int32Array(buf, jBase); u8 = new Uint8Array(buf, jBase);\n    };');
    next = sub(next, "      if (end > limit) throw fault('JXL_MEMORY', 'arena: too large');\n", '');
    next = sub(next, '    const tryCap = end => { if (end > jSpan) { if (end > DECODE_CAP) return false; fixedUsed = true; try { grow(end); } catch { return false; } } return true; };', '');
    next = sub(next, '    const scanSlots = scan => {', '    const scanSlots = null; const _unusedScanSlots = scan => {');
    next = sub(next,
      '    let fixedUsed = false, scratchLow = false, loaded = null, priceStamp = null, priceMore = null, slabStamp = null, slabAt = 0, slabCopied = 0, lastFillWide = false;\n    let tableEnd = CTAB, listsEnd = CTAB;\n    const reserve = end => { fixedUsed = true; if (end > jSpan) grow(end); };\n    const clearCtab = end => { if (end > CTAB) { u8.fill(0, CTAB, Math.min(CTAB_END, end)); priceStamp = priceMore = slabStamp = null; } };\n    const scratchAt = bytes => {\n      const low = !fixedUsed && CMAP + bytes <= CTAB;\n      if (low !== scratchLow) { priceStamp = priceMore = slabStamp = null; scratchLow = low; }\n      if (low) loaded = null;\n      return low ? CMAP : listsEnd;\n    };',
      '    let scratchLow = false, priceStamp = null, priceMore = null, slabStamp = null, slabAt = 0, slabCopied = 0;\n    const scratchAt = bytes => {\n      const low = CMAP + bytes <= CTAB;\n      if (low !== scratchLow) { priceStamp = priceMore = slabStamp = null; scratchLow = low; }\n      return low ? CMAP : CTAB;\n    };');
    next = sub(next,
      '    const put = (a, off) => {\n      if (a instanceof Float64Array) f64.set(a, off >> 3);\n      else if (a instanceof Float32Array) f32.set(a, off >> 2);\n      else if (a.BYTES_PER_ELEMENT === 4) i32.set(a, off >> 2);\n      else if (a.BYTES_PER_ELEMENT === 2) i16.set(a, off >> 1);\n      else u8.set(new Uint8Array(a.buffer, a.byteOffset, a.byteLength), off);\n      return off;\n    };\n',
      '');
    next = sub(next, '      memoryBytes: (typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== \'undefined\' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) ? null : () => jSpan,\n', '');
    next = sub(next, "      ansWriter: (typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) ? () => ({write: true, flush: true}) : function ansWriter(model) {", '      ansWriter: null, _unusedAnsWriter: false && function ansWriter(model) {');
    if (process.env.JXL_TEACH !== '1') {
      next = sub(next,
        '      shannonBits(counts) {\n        if (counts._slots) return null;\n        ensureTable();\n        const small = counts.rowSlab(), totals = counts.totals, n = totals.length;\n        const [sAt, tAt] = alloc([small.byteLength, totals.byteLength]);\n        u32.set(small, sAt >> 2); f64.set(totals, tAt >> 3);\n        return exports.shannonBitsLean(R(sAt), R(tAt), n);\n      }\n',
        '      shannonBits() { return null; }\n');
      next = sub(next,
        "        const n = used.length, slots = counts._slots ?? null, hasRow = typeof counts.rowAt === 'function', slab = slots ? counts._slab : (hasRow ? counts.rowSlab() : counts.small);\n        const largeMap = counts._large ?? null, denseLarge = counts._denseLarge ?? (typeof counts.largeAt === 'function' ? null : counts.large);\n        const hasAnyLarge = largeMap ? largeMap.size > 0 : !!denseLarge;\n        let pairs = 0;\n        if (hasAnyLarge) for (const ctx of used) { const lm = largeMap ? largeMap.get(ctx) : denseLarge[ctx]; if (lm) pairs += lm.size; }\n        const [small, tok, loff, runs, offs, ownBits, assign, lpairs] = alloc([n * 256, 256, (n + 1) * 4, n * 512, (n + 1) * 4, n * 8, n * 4, pairs * 8]);\n        for (let v = 0; v < 64; v++) u32[(tok >> 2) + v] = tokenOf(v);\n        let at = 0;\n        for (let t = 0; t < n; t++) {\n          const ctx = used[t], s = slots ? slots[ctx] : ctx, dst = (small >> 2) + t * 64;\n          if (s >= 0) u32.set(slab.subarray(s << 6, (s << 6) + 64), dst); else u32.fill(0, dst, dst + 64);\n          u32[(loff >> 2) + t] = at;\n          if (hasAnyLarge) {\n            const lm = largeMap ? largeMap.get(ctx) : denseLarge[ctx];",
        '        const n = used.length, slots = counts._slots, slab = counts._slab, largeMap = counts._large, hasAnyLarge = !!(largeMap && largeMap.size > 0);\n        let pairs = 0;\n        if (hasAnyLarge) for (const ctx of used) { const lm = largeMap.get(ctx); if (lm) pairs += lm.size; }\n        const [small, tok, loff, runs, offs, ownBits, assign, lpairs] = alloc([n * 256, 256, (n + 1) * 4, n * 512, (n + 1) * 4, n * 8, n * 4, pairs * 8]);\n        for (let v = 0; v < 64; v++) u32[(tok >> 2) + v] = tokenOf(v);\n        let at = 0;\n        for (let t = 0; t < n; t++) {\n          const ctx = used[t], s = slots[ctx], dst = (small >> 2) + t * 64;\n          if (s >= 0) u32.set(slab.subarray(s << 6, (s << 6) + 64), dst); else u32.fill(0, dst, dst + 64);\n          u32[(loff >> 2) + t] = at;\n          if (hasAnyLarge) {\n            const lm = largeMap.get(ctx);');
    }
    return next;
  }
  if (process.env.JXL_TEACH !== '1' && path.endsWith('/photo-region-quality.mjs')) {
    let next = sub(text, "import {rgbCoefficientSteps, photoCoefficientSteps} from './photo-dct.mjs';", "import {rgbCoefficientSteps} from './photo-dct.mjs'; const photoCoefficientSteps = null;");
    next = sub(next, "import {reconstructRGB, reconstructYCbCr} from './reconstruct-planes.mjs';", 'const reconstructRGB = null, reconstructYCbCr = null;');
    next = sub(next, "import {TRANSFORMS} from './vardct-transforms.mjs';", 'const TRANSFORMS = null;');
    next = sub(next, "import {isPlainLayout, splitRegionLayout, regionPlanImage} from './photo-rgb.mjs';", 'const isPlainLayout = () => true, splitRegionLayout = null, regionPlanImage = null;');
    next = sub(next,
      '  const nonPlain = (typeof __RAPIER_JXL_TEACH__ === \'undefined\' || __RAPIER_JXL_TEACH__ === true) && regionLexer() && (!isPlainLayout(layout) || Boolean(field || options?.deadzoneMap || ycbcr));',
      '  const nonPlain = false;');
    next = sub(next, '  const winLayout = nonPlain && layout && parts.length ? sliceWindowLayout(layout, bx0, by0, bw, bh) : null;', '  const winLayout = null;');
    next = sub(next, '  const winField = nonPlain && field && parts.length ? sliceWindowField(field, fStride, fRows, bx0, by0, bw, bh) : null;', '  const winField = null;');
    next = sub(next, '  const winDz = nonPlain && options?.deadzoneMap && parts.length ? sliceWindowField(options.deadzoneMap, fStride, fRows, bx0, by0, bw, bh) : null;', '  const winDz = null;');
    next = sub(next, '  if (nonPlain && parts.length && exactRects.length) {', '  if (false) {');
    return sub(next, '    if (!nonPlain) {', '    if (true) {');
  }
  if (path.endsWith('/photo-low.mjs')) {
    let next = sub(text,
      "import {photoSplitCandidates, photoSplitBands, splitCandidates, splitHasAlpha, splitEnd,\n  splitRoute, encodeSplitCandidates, plainSampleSmaller} from './photo-split.mjs';",
      "import {photoSplitCandidates, splitRoute} from './photo-split.mjs'; const photoSplitBands = null, splitCandidates = null, splitHasAlpha = null, splitEnd = null, encodeSplitCandidates = null, plainSampleSmaller = null;");
    next = sub(next, '  // scratch: the caller reads each band before the next (photo-dct.mjs bandCoefficients).\n', '');
    next = sub(next, '  if (lowBoth && effort >= 3 && !small) {', '  if (false) {');
    next = sub(next,
      '    const onePicture = chooseLfGroup && (!filter || (alone(quality, effort, filter, smooth, lowBoth || Math.min(width, height) < 256, lowFilteredQuality !== undefined && calibratedPicture(effort)) &&\n      gaborishQualities(quality, smooth, lowFilteredQuality, other).length === 1));',
      '    const onePicture = false;');
    if (process.env.JXL_TEACH !== '1') {
      next = sub(next, "    } catch (error) { if (error !== FAST_RANGE) throw error; }\n  }\n  const smoothDc = ((typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true) && e13Smooth()) && effort <= 3 && !smallPicture(width, height);", "    } catch (error) { if (error !== FAST_RANGE) throw error; }\n  }\n  const smoothDc = false;");
      next = sub(next, '  const fastOpts = smoothDc ? {...v6For(width, height), smoothDc: true} : v6For(width, height);', '  const fastOpts = v6For(width, height);');
      next = sub(next, '...(smoothDc && {smoothDc: true}), ', '');
    }
    return next;
  }
  if (path.endsWith('/v7/low-photo.mjs')) {
    let next = sub(text, "import {admitSampleFormat} from '../admit-samples.mjs';", 'const admitSampleFormat = null;');
    return sub(next,
      'export function lowPhotoSteps(data, width, height, options, route = lowPhotoRoute(data, width, height, options), lexer = null) {',
      'export function lowPhotoSteps(data, width, height, options, route = lowPhotoRoute(data, width, height, options)) { const lexer = null;');
  }
  if (path.endsWith('/coefficient-ans.mjs')) {
    let next = sub(text, "import {offloading as _e8Offloading, offloadWorkers as _e8OffloadWorkers, callerIsSlow as _e8CallerIsSlow} from './offload.mjs';", 'const _e8Offloading = () => false, _e8OffloadWorkers = () => 0, _e8CallerIsSlow = () => false;');
    next = sub(next, "import {serializePackedPicture as _serializePacked, lfSection} from './packed-payload.mjs';", 'const _serializePacked = null, lfSection = null;');
    next = sub(next, "import {offloading} from './offload.mjs';", 'const offloading = () => false;');
    next = sub(next, "import {progressiveImage, progressiveSearch, progressiveWritten} from './progressive-mode.mjs';", 'const progressiveImage = null, progressiveSearch = null, progressiveWritten = () => null;');
    next = sub(next, "import {bandOrders, bandBuckets} from './vardct-progressive.mjs';", 'const bandOrders = null, bandBuckets = null;');
    next = sub(next, "import {watchShown, shown} from './photo-shown.mjs';", "import {shown} from './photo-shown.mjs'; const watchShown = null;");
    next = subAll(next, 'offloading()', 'false');
    next = subAll(next, "_e8Offloading('score-band')", 'false');
    next = subAll(next, '_e8OffloadWorkers()', '0');
    next = sub(next, 'export function* coefficientAnsSteps(jpeg, effort, fallback, retain, pooled = false) {', 'export function* coefficientAnsSteps(jpeg, effort, fallback, retain) { const pooled = false;');
    next = sub(next, 'export function* strategyAnsSteps(image, effort = 7, learned = null, pooled = false, primed = null, both = true) {', 'export function* strategyAnsSteps(image, effort = 7, learned = null, _pooled = false, primed = null, both = true) { const pooled = false;');
    next = sub(next, 'export function* withProgressive(enabled, steps, effort) {', 'export const withProgressive = null; function* _unusedWithProgressive(enabled, steps, effort) {');
    next = sub(next, 'export function* progressiveProbe(steps, written) {', 'export const progressiveProbe = null; function* _unusedProgressiveProbe(steps, written) {');
    next = sub(next, 'export function* progressiveLayout(value, written, effort) {', 'export const progressiveLayout = null; function* _unusedProgressiveLayout(value, written, effort) {');
    next = sub(next, 'export function* progressiveTwin(bytes, effort) {', 'export const progressiveTwin = null; function* _unusedProgressiveTwin(bytes, effort) {');
    return sub(next, 'export function* answeredLength(bytes, effort) {', 'export const answeredLength = null; function* _unusedAnsweredLength(bytes, effort) {');
  }
  if (path.endsWith('/vardct-ranks.mjs')) {
    let next = sub(text, "import {progressiveValue} from './vardct-progressive.mjs';", 'const progressiveValue = null;');
    next = sub(next, '  if (!CAPTURE_PHOTO && progression) {', '  if (false) {');
    return sub(next, '!CAPTURE_PHOTO && progression ? progressiveValue(progression.passes, coeffs[base + pos],\n      transpose ? ((pos & 7) << 3) | (pos >> 3) : pos, width, height, pass) : coeffs[base + pos]', 'coeffs[base + pos]');
  }
  if (path.endsWith('/coefficient-effort.mjs')) {
    let next = sub(text, "import {offloading} from './offload.mjs';", 'const offloading = () => false;');
    next = sub(next, "import {progressiveRequested} from './progressive-mode.mjs';", 'const progressiveRequested = () => false;');
    return sub(next, 'export function* coefficientEffortSteps(jpeg, effort, fallback, retain, shared = {}, pooled = false) {', 'export function* coefficientEffortSteps(jpeg, effort, fallback, retain, shared = {}) { const pooled = false;');
  }
  if (path.endsWith('/photo-search.mjs')) {
    let next = sub(text, "import {offloading} from './offload.mjs';", 'const offloading = () => false;');
    next = sub(next, "import {progressiveWritten} from './progressive-mode.mjs';", 'const progressiveWritten = () => null;');
    return sub(next,
      '      return pooled ? yield {encode: {image, effort, pass: f.pass}} : yield* provider.write(image, effort, {pass: f.pass});',
      '      return yield* provider.write(image, effort, {pass: f.pass});');
  }
  if (path.endsWith('/ans.mjs')) {
    let next = sub(text, "import {GROUP_TOKENS} from './frame.mjs';\n", '');
    next = sub(next, "import {writeAnsTokens} from './kernels.mjs';\n", '');
    next = sub(next, 'export function ansGroupWriter(model) {', 'export const ansGroupWriter = null; function _unusedAnsGroupWriter(model) {');
    next = sub(next, '  !!options.jpeg,\n  options.postMerge ?? 0,\n', '  false,\n  0,\n');
    next = sub(next,
      "  let measured = null;\n  const prepare = plans => {\n    const packed = pack(plans),\n      bits = captureModularAnsWrite(null, packed.tags, packed.extras, packed.n, histograms, packed.offset);\n    if (bits === false) throw fault('JXL_INTERNAL', 'ans:layout');\n    return {plans, packed, bits};\n  };\n  const write = (plans, maxBits = Infinity) => {\n    const packed = measured?.plans === plans ? measured.packed : pack(plans);\n    measured = null;\n    const bits = captureModularAnsWrite(w, packed.tags, packed.extras, packed.n, histograms, packed.offset, maxBits);\n    if (bits === false) throw fault('JXL_INTERNAL', 'ans:writer');\n    return bits;\n  };\n  write.measure = plans => (measured = prepare(plans)).bits;",
      "  const write = (plans, maxBits = Infinity) => {\n    const packed = pack(plans);\n    const bits = captureModularAnsWrite(w, packed.tags, packed.extras, packed.n, histograms, packed.offset, maxBits);\n    if (bits === false) throw fault('JXL_INTERNAL', 'ans:writer');\n    return bits;\n  };");
    if (process.env.JXL_TEACH !== '1') {
      next = sub(next,
        "  if (typeof counts.forEachLarge === 'function') {\n    counts.forEachLarge((map, c) => { for (const [v, n] of map) h = Math.imul(h ^ (c + Math.imul(v, 31) + Math.imul(n, 0x9e3779b1)), 0x01000193); });\n  } else {\n    const {large} = counts;\n    for (let c = 0; c < large.length; c++) if (large[c]) for (const [v, n] of large[c]) h = Math.imul(h ^ (c + Math.imul(v, 31) + Math.imul(n, 0x9e3779b1)), 0x01000193);\n  }",
        '  counts.forEachLarge((map, c) => { for (const [v, n] of map) h = Math.imul(h ^ (c + Math.imul(v, 31) + Math.imul(n, 0x9e3779b1)), 0x01000193); });');
      next = sub(next,
        "  const {contexts, totals} = counts, slots = counts._slots ?? null, hasRow = typeof counts.rowAt === 'function', slab = slots ? counts._slab : (hasRow ? counts.rowSlab() : counts.small);\n  let ns = 0, nt = 0;\n  for (let c = 0; c < totals.length; c++) {\n    if (!totals[c]) continue;\n    nt += 2;\n    const s = slots ? slots[c] : c;\n    if (s >= 0) for (let off = s << 6, v = 0; v < 64; v++) if (slab[off + v]) ns += 2;\n  }\n  const s = new Uint32Array(ns), t = new Float64Array(nt), l = [];\n  for (let c = 0, ks = 0, kt = 0; c < totals.length; c++) {\n    if (!totals[c]) continue;\n    t[kt++] = c; t[kt++] = totals[c];\n    const slot = slots ? slots[c] : c, base = c << 6;\n    if (slot >= 0) for (let off = slot << 6, v = 0; v < 64; v++) if (slab[off + v]) { s[ks++] = base + v; s[ks++] = slab[off + v]; }\n  }\n  if (typeof counts.forEachLarge === 'function') {\n    counts.forEachLarge((map, c) => { l.push(c, map.size); for (const [v, n] of map) l.push(v, n); });\n  } else {\n    const {large} = counts;\n    for (let c = 0; c < large.length; c++) if (large[c]) { l.push(c, large[c].size); for (const [v, n] of large[c]) l.push(v, n); }\n  }\n  return {contexts, totalsLength: totals.length, smallLength: hasRow ? contexts * 64 : slab.length, small: s, totals: t, large: l};",
        '  const {contexts, totals, _slots: slots, _slab: slab} = counts;\n  let ns = 0, nt = 0;\n  for (let c = 0; c < totals.length; c++) {\n    if (!totals[c]) continue;\n    nt += 2;\n    const s = slots[c];\n    if (s >= 0) for (let off = s << 6, v = 0; v < 64; v++) if (slab[off + v]) ns += 2;\n  }\n  const s = new Uint32Array(ns), t = new Float64Array(nt), l = [];\n  for (let c = 0, ks = 0, kt = 0; c < totals.length; c++) {\n    if (!totals[c]) continue;\n    t[kt++] = c; t[kt++] = totals[c];\n    const slot = slots[c], base = c << 6;\n    if (slot >= 0) for (let off = slot << 6, v = 0; v < 64; v++) if (slab[off + v]) { s[ks++] = base + v; s[ks++] = slab[off + v]; }\n  }\n  counts.forEachLarge((map, c) => { l.push(c, map.size); for (const [v, n] of map) l.push(v, n); });\n  return {contexts, totalsLength: totals.length, smallLength: contexts * 64, small: s, totals: t, large: l};');
      next = sub(next,
        "  const {contexts, totals} = counts, slots = counts._slots ?? null, hasRow = typeof counts.rowAt === 'function', slab = slots ? counts._slab : (hasRow ? counts.rowSlab() : counts.small);\n  const smallLength = hasRow ? contexts * 64 : slab.length;\n  if (copy.contexts !== contexts || copy.totalsLength !== totals.length || copy.smallLength !== smallLength) return false;\n  let ks = 0, kt = 0;\n  for (let c = 0; c < totals.length; c++) {\n    const tot = totals[c];\n    if (!tot) continue;\n    if (copy.totals[kt] !== c || copy.totals[kt + 1] !== tot) return false;\n    kt += 2;\n    const slot = slots ? slots[c] : c, base = c << 6;\n    if (slot >= 0) for (let off = slot << 6, v = 0; v < 64; v++) if (slab[off + v]) {\n      if (copy.small[ks] !== base + v || copy.small[ks + 1] !== slab[off + v]) return false;\n      ks += 2;\n    }\n  }\n  if (kt !== copy.totals.length || ks !== copy.small.length) return false;\n  let k = 0, ok = true;\n  const l = copy.large;\n  if (typeof counts.forEachLarge === 'function') {\n    counts.forEachLarge((map, c) => {\n      if (!ok) return;\n      if (l[k] !== c || l[k + 1] !== map.size) { ok = false; return; }\n      k += 2;\n      for (const [v, n] of map) { if (l[k] !== v || l[k + 1] !== n) { ok = false; return; } k += 2; }\n    });\n    return ok && k === l.length;\n  }\n  const {large} = counts;\n  for (let c = 0; c < large.length; c++) if (large[c]) {\n    if (l[k] !== c || l[k + 1] !== large[c].size) return false;\n    k += 2;\n    for (const [v, n] of large[c]) { if (l[k] !== v || l[k + 1] !== n) return false; k += 2; }\n  }\n  return k === l.length;",
        '  const {contexts, totals, _slots: slots, _slab: slab} = counts;\n  if (copy.contexts !== contexts || copy.totalsLength !== totals.length || copy.smallLength !== contexts * 64) return false;\n  let ks = 0, kt = 0;\n  for (let c = 0; c < totals.length; c++) {\n    const tot = totals[c];\n    if (!tot) continue;\n    if (copy.totals[kt] !== c || copy.totals[kt + 1] !== tot) return false;\n    kt += 2;\n    const slot = slots[c], base = c << 6;\n    if (slot >= 0) for (let off = slot << 6, v = 0; v < 64; v++) if (slab[off + v]) {\n      if (copy.small[ks] !== base + v || copy.small[ks + 1] !== slab[off + v]) return false;\n      ks += 2;\n    }\n  }\n  if (kt !== copy.totals.length || ks !== copy.small.length) return false;\n  let k = 0, ok = true;\n  const l = copy.large;\n  counts.forEachLarge((map, c) => {\n    if (!ok) return;\n    if (l[k] !== c || l[k + 1] !== map.size) { ok = false; return; }\n    k += 2;\n    for (const [v, n] of map) { if (l[k] !== v || l[k + 1] !== n) { ok = false; return; } k += 2; }\n  });\n  return ok && k === l.length;');
    }
    return next;
  }
  if (path.endsWith('/photo-xyb.mjs')) {
    let next = sub(text,
      'function gaborishInverse(planes, W, H, {weights, strength = 1, iterations = 4, adapt = 0, floor = 0.3, boost = 1}, scratch = null) {',
      'function gaborishInverse(planes, W, H, {weights, strength = 1, iterations = 4, floor = 0.3, boost = 1}, scratch = null) { const adapt = 0;');
    next = sub(next, 'const kernelColor = (T, samples = null) => samples ? {linear: samples.curve, mix: samples.mix}\n  : !T ? {linear: SRGB_LINEAR3, mix: SRGB_MIX}\n  : {linear: T.tables, mix: T.lms};', 'const kernelColor = T => !T ? {linear: SRGB_LINEAR3, mix: SRGB_MIX} : {linear: T.tables, mix: T.lms};');
    next = sub(next, 'const isSigned = (T, samples = null) => samples ? true : T ? !(T.tables[0] === T.tables[1] && T.tables[1] === T.tables[2] && T.lms.every(v => v >= 0) && inTable(T)) : false;', 'const isSigned = T => T ? !(T.tables[0] === T.tables[1] && T.tables[1] === T.tables[2] && T.lms.every(v => v >= 0) && inTable(T)) : false;');
    next = sub(next, 'function xybPlanes(data, width, height, T, W, H, into = null, samples = null) {', 'function xybPlanes(data, width, height, T, W, H, into = null) { const samples = null;');
    next = sub(next, 'export function xybScanReading(data, width, height, samples) {', 'export const xybScanReading = null; function _unusedXybScanReading(data, width, height, samples) {');
    next = sub(next, '  const g = options.gaborish, s = g?.strength ?? 1, T = options.transform, samples = options.samples ?? null;', '  const g = options.gaborish, s = g?.strength ?? 1, T = options.transform, samples = null;');
    next = sub(next, '  const samples = options?.samples ?? null;', '  const samples = null;');
    if (process.env.JXL_TEACH !== '1') {
      next = sub(next, '  const entry = GAB_TABLES.get(q), sdc = !!smoothDc && calibrationRow === false, fdc = !!smallDc;', '  const entry = GAB_TABLES.get(q), sdc = false, fdc = !!smallDc;');
      next = sub(next, '  const sdc = !!options.smoothDc && options.calibrationRow === false, fdc = !!options.smallDc;', '  const sdc = false, fdc = !!options.smallDc;');
      next = sub(next, "  const smoothDc = !!((typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true) && options?.smoothDc) && options?.calibrationRow === false;", '  const smoothDc = false;');
    }
    return sub(next,
      '      alpha = data instanceof Float32Array ? new Int32Array(data.buffer, data.byteOffset, data.length) : data;\n      alphaWords = !(data instanceof Uint8Array || data instanceof Uint8ClampedArray);',
      '      alpha = data;');
  }
  if (path.endsWith('/photo-v6-planes.mjs')) {
    let next = sub(text, "import {memoryPlan} from './memory-plan.mjs';\n", '');
    next = sub(next, "import {offloading} from './offload.mjs';", 'const offloading = () => false;');
    next = sub(next, '  const plan = admitV6Memory(rgba, width, height, memory), cache = plan.dct, whole = !(banded && plan.banded);', '  const plan = admitV6Memory(rgba, width, height, memory), cache = false, whole = !(banded && plan.banded);');
    next = sub(next, '    whole, retain, pres: new Map(), upload, smallest, effort, highQ, fine, dct: whole && cache ? {} : null, dctPlain: cache ? {} : null};', '    whole, retain, pres: new Map(), upload, smallest, effort, highQ, fine, dct: null, dctPlain: null};');
    next = sub(next, '  if (pre) return complete(photoXYBSteps(rgba, width, height, quality, {...options, pre, dctCache: cache ? dctOf(prepared, options) : null, ...extra}));', '  if (pre) return complete(photoXYBSteps(rgba, width, height, quality, {...options, pre, dctCache: null, ...extra}));');
    next = sub(next, 'const dctOf = (prepared, options) => {', 'const dctOf = () => null, _unusedDctOf = (prepared, options) => {');
    return sub(next, 'export function gaborishRows(data, width, height, options, sparse = false, into = null, scratch = null) {', 'export function gaborishRows(data, width, height, options, _sparse = false, into = null, scratch = null) { const sparse = false;');
  }
  if (path.endsWith('/photo-v6-provider.mjs')) {
    let next = sub(text, '    *image(quality, options) { return this.base(quality, options); },\n', '');
    return sub(next,
      "    *layout(base, layout, options) {\n      if (base.planeRows) return lazyStrategyImage(base, width, height, options, layout);\n      const {transforms, ...deviceOptions} = options;\n      const exact = yield {varblocks: {kind: 'layout', base, width, height, options: deviceOptions, layout}};\n      return fixedStrategyImage(base, width, height, {...options, layout, ...(exact ? {exact} : {})}).image;\n    },\n",
      '');
  }
  if (path.endsWith('/photo-v6-settings.mjs')) {
    let next = sub(text,
      'export const profiledUploadPicture = (width, height, picture, color) =>\n  ({...v6For(width, height), ...GABORISH, tune: picture.tune, calibrationRow: picture.calibrationRow,\n    ...(picture.uploadGrain !== undefined && {uploadGrain: picture.uploadGrain}), ...color});',
      'export const profiledUploadPicture = null;');
    next = sub(next,
      'export const uploadProfileTune = (kind, grain = true) => {\n  const cs = chromaScale() && grainy(grain);\n  return kind === 2 ? (cs ? busyTuneOn : busyTuneOff) : (cs ? uploadTuneOn : uploadTuneOff);\n};',
      'export const uploadProfileTune = null;');
    if (process.env.JXL_TEACH !== '1') {
      next = sub(next,
        "const butterTables = /* @__PURE__ */ (() => (typeof __RAPIER_JXL_UNIFIED_METER__ === 'undefined' || __RAPIER_JXL_UNIFIED_METER__ === true)\n  && !((typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true) && globalThis.__RAPIER_JXL_BUTTER_TABLES === false))();",
        'const butterTables = true;');
      next = sub(next,
        'const lumaLow = /* @__PURE__ */ (() => butterTables && !((typeof __RAPIER_JXL_TEACH__ === \'undefined\' || __RAPIER_JXL_TEACH__ === true) && globalThis.__RAPIER_JXL_LUMA_LOW === false))();',
        'const lumaLow = true;');
      next = sub(next,
        "export const chromaScale = () => !((typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true)\n  && globalThis.__RAPIER_JXL_CHROMA_SCALE === false);",
        'export const chromaScale = () => true;');
      next = sub(next,
        "const wide32Blocks = () => (typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true) && globalThis.__RAPIER_JXL_WIDE32_BLOCKS === true;",
        'const wide32Blocks = () => false;');
      next = sub(next,
        "export const chromaDzMode = (grain = true, flat = false, intent = 0.9) => !((typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true)\n  && globalThis.__RAPIER_JXL_CHROMA_DZ === false) ? (!flat && calmPhoto(grain) && !(intent > 0.95 + 1e-9) ? 3 : 2) : true;",
        'export const chromaDzMode = (grain = true, flat = false, intent = 0.9) => (!flat && calmPhoto(grain) && !(intent > 0.95 + 1e-9) ? 3 : 2);');
    }
    return next;
  }
  if (process.env.JXL_TEACH !== '1' && path.endsWith('/visual-lexer-plan.mjs')) {
    let next = sub(text, "import {OPSIN_LUT, evalVisualLexerFromRgbaWasm, evalVisualLexerGuideWasm, readVisualLexerVote, visualLexerPacketShape} from './visual-lexer-core.mjs';", "import {OPSIN_LUT, evalVisualLexerFromRgbaWasm, readVisualLexerVote, visualLexerPacketShape} from './visual-lexer-core.mjs'; const evalVisualLexerGuideWasm = null;");
    return sub(next, "    guide(rgba, width, height, quality, readingIntent) {\n      const qKey = `${width}x${height}:${Math.round((readingIntent ?? (quality / 100)) * 8192)}`;\n      if (memo.guideRgba === rgba && memo.guides.has(qKey)) return memo.guides.get(qKey);\n      if (memo.guideRgba !== rgba) { memo.guideRgba = rgba; memo.guides.clear(); }\n      lexer.ran = true;\n      const g = timed('lexer-plan', () => evalVisualLexerGuideWasm(packet, rgba, width, height, readingIntent, false, quality, memo));\n      const out = {...g, trainedQuant};\n      memo.guides.set(qKey, out);\n      return out;\n    },\n", '');
  }
  if (path.endsWith('/kernels.mjs')) {
    let next = sub(text, "import {jpegKernels, capJpegKernels, releaseJpegKernels} from './jpeg-kernels.mjs';", "import {jpegKernels} from './jpeg-kernels.mjs'; const capJpegKernels = null, releaseJpegKernels = null;");
    next = sub(next, "import {WEIGHTED_BUCKET, weightedTables} from './weighted-policy.mjs';\n", '');
    next = sub(next, 'const SAMPLE_TABLE = P, SAMPLE_LEVELS = P + 524288, SAMPLE_SAFE = SAMPLE_LEVELS + 32768 + 4097 * 4 + 7 & ~7, SAMPLE_BAND_AT = SAMPLE_SAFE + 131072;\n', '');
    next = sub(next, "const regionLexer = () => (typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true) &&\n  globalThis.__RAPIER_JXL_REGION_LEXER === true;", 'const regionLexer = () => false;');
    next = sub(next, 'const PLAIN = {split: 0, msb: 0, lsb: 0}, GROUP_PLANES = [P, PROPERTY, CONTEXT, STATE], FILL_OUT = [P, R, PROPERTY, CONTEXT];', 'const PLAIN = null, GROUP_PLANES = null, FILL_OUT = null;');
    next = sub(next, 'const acceptableConfig = c => isInt(c.split) && isInt(c.msb) && isInt(c.lsb) && c.split >= 0 && c.split <= 15 && c.msb >= 0 && c.lsb >= 0 && c.msb + c.lsb <= c.split && (1 << c.split) + ((19 - c.split) << (c.msb + c.lsb)) <= 224;', 'const acceptableConfig = null;');
    next = sub(next, 'const tupleTables = /* @__PURE__ */ new WeakMap();', 'const tupleTables = null;');
    next = sub(next, 'const paletteTables = /* @__PURE__ */ new WeakMap();', 'const paletteTables = null;');
    next = sub(next,
      "const OWN_HOOKS = (typeof __RAPIER_JXL_SAMPLE__ !== 'undefined' && __RAPIER_JXL_SAMPLE__ === true) ? [] : ['weighted', 'fill', 'palette', 'rct', 'tuple', 'passLevels', 'group', 'screen', 'sampled', 'dct', 'dctFast', 'ycbcrTile', 'ycbcrTiles', 'rgbTiles', 'rgbBand', 'photoTile', 'acGroup', 'acGroupPair', 'acDeferred', 'opaque', 'nonzero', 'entropy', 'varblock', 'gaborish', 'strategyFill', 'strategyWrite', 'xybPlanes', 'gabBand', 'dcEvents', 'dcPlan', 'planTokens', 'shape', 's2cChannel', 's2cPrep', 'vbRateModel', 'vbTokenBits'];",
      "const OWN_HOOKS = ['rct', 'sampled', 'ycbcrTile', 'ycbcrTiles', 'rgbTiles', 'rgbBand', 'photoTile', 'acGroup', 'acGroupPair', 'acDeferred', 'opaque', 'nonzero', 'entropy', 'varblock', 'gaborish', 'strategyFill', 'strategyWrite', 'xybPlanes', 'gabBand', 'dcEvents', 'dcPlan', 'planTokens', 'shape'];");
    next = sub(next, '  if (passes) for (let p = 0; p <= pass; p++)', '  if (false) for (let p = 0; p <= pass; p++)');
    next = subAll(next, 'layout.mode === 2', 'false');
    next = sub(next, 'layout.mode <= 1', 'true');
    next = sub(next, 'const setupXyb = (roots, lin, mix, layout, curveAt, lumaWeights, weightsAt) => {', 'const setupXyb = (roots, lin, mix, layout, curveAt, _lumaWeights, weightsAt) => { const lumaWeights = null;');
    next = sub(next, 'lumaWeights = samples?.weights ?? null;', 'lumaWeights = null;');
    next = sub(next, 'function disableEntropyKernels() { entropyAllowed = false; if (kernelHooks.entropy === entropyKernels) kernelHooks.entropy = null; coldRealm(); }', 'const disableEntropyKernels = null;');
    next = sub(next,
      "      kernelHooks.weighted = weighted; kernelHooks.fill = fill; if (kernelHooks.fill) kernelHooks.group = group;\n      kernelHooks.palette = paletteFill; kernelHooks.rct = rctFill; kernelHooks.tuple = tupleIndex;\n      if ((typeof __RAPIER_JXL_PROGRESSIVE__ === 'undefined' || __RAPIER_JXL_PROGRESSIVE__ === true)) kernelHooks.passLevels = passLevels;\n      kernelHooks.screen = screen; kernelHooks.dct = dct; kernelHooks.dctFast = dctFast;\n      kernelHooks.xybPlanes = xybPlanesKernel; kernelHooks.ycbcrTile = ycbcrTile; kernelHooks.ycbcrTiles = ycbcrTiles;",
      '      kernelHooks.rct = rctFill;\n      kernelHooks.xybPlanes = xybPlanesKernel; kernelHooks.ycbcrTile = ycbcrTile; kernelHooks.ycbcrTiles = ycbcrTiles;');
    next = sub(next,
      '      kernelHooks.varblock = varblock; kernelHooks.gaborish = gaborish; kernelHooks.s2cChannel = s2cChannel;\n      kernelHooks.s2cPrep = s2cPrep; kernelHooks.strategyFill = strategyFill; kernelHooks.strategyWrite = strategyWrite;\n      kernelHooks.vbRateModel = vbRateModelBuild; kernelHooks.vbTokenBits = vbTokenBitsCalc;',
      '      kernelHooks.varblock = varblock; kernelHooks.gaborish = gaborish;\n      kernelHooks.strategyFill = strategyFill; kernelHooks.strategyWrite = strategyWrite;');
    next = sub(next,
      'const dirty = (keepAns, keepVb, keepPrep) => {\n  const kv = keepVb && vbLoaded === retainEpoch, kp = keepPrep && s2cPrepLoaded === retainEpoch;\n  acClean = false; if (!keepAns) ansStamp = null; zdLoaded = false; acBucketsZero = false; tileBand = null; acResident = null;\n  if (keepVb) vbStrip = null;\n  retainEpoch++;\n  if (kv) vbLoaded = retainEpoch;\n  if (kp) s2cPrepLoaded = retainEpoch;\n  sync();\n};',
      'const dirty = (keepAns, keepVb) => {\n  const kv = keepVb && vbLoaded === retainEpoch;\n  acClean = false; if (!keepAns) ansStamp = null; zdLoaded = false; acBucketsZero = false; tileBand = null; acResident = null;\n  if (keepVb) vbStrip = null;\n  retainEpoch++;\n  if (kv) vbLoaded = retainEpoch;\n  sync();\n};');
    next = sub(next,
      "    const inBump = arenaTop() > 4194304, keepVb = inBump && vbLoaded === retainEpoch, keepPrep = s2cTabAt > 0 && s2cPrepLoaded === retainEpoch;\n    acClean = false; ansStamp = null; zdLoaded = false; acBucketsZero = false; tileBand = null; tileTables = null; acResident = null;\n    vbStrip = null; shapeEpoch = -1; sampleTableEpoch = -1; heldLevelsKey = ''; retainEpoch++;\n    vbLoaded = keepVb ? retainEpoch : -1;\n    s2cPrepLoaded = keepPrep ? retainEpoch : -1;",
      '    const inBump = arenaTop() > 4194304, keepVb = inBump && vbLoaded === retainEpoch;\n    acClean = false; ansStamp = null; zdLoaded = false; acBucketsZero = false; tileBand = null; tileTables = null; acResident = null;\n    vbStrip = null; shapeEpoch = -1; retainEpoch++;\n    vbLoaded = keepVb ? retainEpoch : -1;');
    next = sub(next,
      '    if (s2cTabAt && s2cTabAt + 540672 > newTop) { s2cTabAt = 0; s2cPrepLoaded = -1; }\n    else if (!s2cTabAt) s2cPrepLoaded = -1;\n',
      '');
    next = sub(next, '  if (!acDeferred) { s2cTabAt = 0; s2cPrepLoaded = -1; resetBases(); }', '  if (!acDeferred) resetBases();');
    next = sub(next, '    if (!inBump) { vbLoaded = -1; s2cPrepLoaded = -1; }', '    if (!inBump) vbLoaded = -1;');
    next = sub(next, "  if (typeof counts.addSmallCount === 'function') {", '  if (true) {');
    next = sub(next, "sink.keep === 'view' ? {values: v, ctxs: c} : keptTokens(v, c)", 'keptTokens(v, c)');
    next = sub(next, 'hshifts.some(Boolean) || vshifts.some(Boolean) || ', '');
    next = sub(next, "let retainEpoch = 0, heldSampleTable = null, sampleTableEpoch = -1, sampleTableBase = P, heldLevels = null, heldSafe = null, heldLevelsKey = '';", 'let retainEpoch = 0;');
    next = sub(next,
      'let S2C = 4194304, S2C_LIMIT = 640 * 65536, S2C_PREP_TAB = S2C, S2C_PREP_WORK = S2C + 540672, s2cTabAt = 0;\nconst syncS2c = needTab => {',
      'const syncS2c = null, _unusedSyncS2c = needTab => {');
    next = sub(next,
      "const s2cChannel = (typeof __RAPIER_JXL_SAMPLE__ !== 'undefined' && __RAPIER_JXL_SAMPLE__ === true) || (typeof __RAPIER_JXL_UPLOAD__ !== 'undefined' && __RAPIER_JXL_UPLOAD__ === true) || (typeof __RAPIER_JXL_JPEG__ !== 'undefined' && __RAPIER_JXL_JPEG__ === true) ? null : function s2cChannel(",
      'const s2cChannel = null; function _unusedS2cChannel(');
    next = sub(next,
      "const s2cPrep = (typeof __RAPIER_JXL_SAMPLE__ !== 'undefined' && __RAPIER_JXL_SAMPLE__ === true) || (typeof __RAPIER_JXL_UPLOAD__ !== 'undefined' && __RAPIER_JXL_UPLOAD__ === true) || (typeof __RAPIER_JXL_JPEG__ !== 'undefined' && __RAPIER_JXL_JPEG__ === true) ? null : function s2cPrep(",
      'const s2cPrep = null; function _unusedS2cPrep(');
    next = sub(next,
      "const vbRateModelBuild = (typeof __RAPIER_JXL_SAMPLE__ !== 'undefined' && __RAPIER_JXL_SAMPLE__ === true) || (typeof __RAPIER_JXL_UPLOAD__ !== 'undefined' && __RAPIER_JXL_UPLOAD__ === true) || (typeof __RAPIER_JXL_JPEG__ !== 'undefined' && __RAPIER_JXL_JPEG__ === true) ? null : function vbRateModelBuild(",
      'const vbRateModelBuild = null; function _unusedVbRateModelBuild(');
    next = sub(next,
      "const vbTokenBitsCalc = (typeof __RAPIER_JXL_SAMPLE__ !== 'undefined' && __RAPIER_JXL_SAMPLE__ === true) || (typeof __RAPIER_JXL_UPLOAD__ !== 'undefined' && __RAPIER_JXL_UPLOAD__ === true) || (typeof __RAPIER_JXL_JPEG__ !== 'undefined' && __RAPIER_JXL_JPEG__ === true) ? null : function vbTokenBitsCalc(",
      'const vbTokenBitsCalc = null; function _unusedVbTokenBitsCalc(');
    next = sub(next, '  grow(end); s2cPrepLoaded = -1;', '  grow(end);');
    next = sub(next, '  s2cTabAt = 0; S2C = 4194304; S2C_LIMIT = 640 * 65536; S2C_PREP_TAB = S2C; S2C_PREP_WORK = S2C + 540672;\n', '');
    next = sub(next, 'let shapeEpoch = -1, shapeTables = null, s2cPrepLoaded = -1, vbLoaded = -1, vbSlots = null, vbNext = 0, vbStrip = null, bandLast = null, vbRegionNext = R + 12352;', 'let shapeEpoch = -1, shapeTables = null, vbLoaded = -1, vbSlots = null, vbNext = 0, vbStrip = null, vbRegionNext = R + 12352;');
    next = sub(next, '      bandLast = {levelsAt, sizesAt, endsAt, packAt, bound, epoch: vbLoaded};\n', '');
    next = sub(next,
      '      if (W) { if (!direct) { vbStripAt(planes, top, y, W, 8); if (!vbStrip) return null; } }\n      else if (!direct) vbStrip = null;\n      const p0Off = direct ? planes[0].byteOffset : 0;\n      const at = direct ? VB_STRIP : VB_STRIP + (W ? 3 * vbStrip.rows * W * 8 : 3 * n * 512), deadAt = at + n * 32, onesAt = deadAt + 48, dcAt = onesAt + 32, levelsAt = dcAt + n * 24, ratesAt = levelsAt + n * 768;\n      if (!tryGrow(ratesAt + (rates ? n * 8 : 0))) return null;\n      if (!W && !direct) for (let c = 0; c < 3; c++) {\n        const p = planes[c].arenaHandle ? planes[c].view() : planes[c];\n        f64.set(p.subarray(x, x + n * 64), (VB_STRIP >> 3) + c * n * 64);\n      }\n      f64.set(params.subarray(0, n * 4), at >> 3); f64.set(dead, deadAt >> 3); f64.set(ones, onesAt >> 3);\n      const srcPtr = W ? (direct ? p0Off + 8 * ((y - top) * W + x) : VB_STRIP + 8 * ((y - vbStrip.y) * W + x)) : (direct ? p0Off + x * 8 : VB_STRIP);\n      const planeStride = W ? (direct || 8 * vbStrip.rows * W) : (direct || n * 512);',
      '      if (!direct) { vbStripAt(planes, top, y, W, 8); if (!vbStrip) return null; }\n      const p0Off = direct ? planes[0].byteOffset : 0;\n      const at = direct ? VB_STRIP : VB_STRIP + 3 * vbStrip.rows * W * 8, deadAt = at + n * 32, onesAt = deadAt + 48, dcAt = onesAt + 32, levelsAt = dcAt + n * 24, ratesAt = levelsAt + n * 768;\n      if (!tryGrow(ratesAt + (rates ? n * 8 : 0))) return null;\n      f64.set(params.subarray(0, n * 4), at >> 3); f64.set(dead, deadAt >> 3); f64.set(ones, onesAt >> 3);\n      const srcPtr = direct ? p0Off + 8 * ((y - top) * W + x) : VB_STRIP + 8 * ((y - vbStrip.y) * W + x);\n      const planeStride = direct || 8 * vbStrip.rows * W;');
    next = sub(next,
      '    pack: (sizes, n) => {\n      if (!simd.vbPack || !bandLast || bandLast.epoch !== vbLoaded || vbLoaded !== retainEpoch || n > bandLast.bound) return null;\n      sync();\n      const {levelsAt, sizesAt, endsAt, packAt} = bandLast;\n      i32.set(sizes.subarray(0, n), sizesAt >> 2);\n      const total = simd.vbPack(levelsAt, sizesAt, n, packAt, endsAt);\n      return {bytes: u8.subarray(packAt, packAt + total), ends: i32.subarray(endsAt >> 2, (endsAt >> 2) + n)};\n    },',
      '    pack: null,');
    return sub(next,
      'return {ensureKernels, disableEntropyKernels, prepareKernels, arenaKernels, releaseArena, lendEntropy, orientBlock, pngRow, sampleTable, sampleBands, maskOctileRow, writeAnsTokens: flushTokens};',
      'return {ensureKernels, disableEntropyKernels: null, prepareKernels, arenaKernels: null, releaseArena: null, lendEntropy: () => null, orientBlock: null, pngRow: null, sampleTable: null, sampleBands: null, maskOctileRow: null, writeAnsTokens: null};');
  }
  if (path.endsWith('/photo-image-write.mjs')) {
    let next = sub(text, "import {packedPictureSteps} from './photo-packed-picture.mjs';\n", '');
    next = sub(next, "import {bandRecipe} from './photo-layout-picture.mjs';\n", '');
    next = sub(next, "import {offloading} from './offload.mjs';\n", '');
    return sub(next,
      "  if (!(typeof __RAPIER_JXL_UPLOAD__ !== 'undefined' && __RAPIER_JXL_UPLOAD__ === true)) image = image?.lazyStrategy && !image.lazyStrategy.held?.() && (effort >= 7 || !offloading()) ? yield* packedPictureSteps(image, bandRecipe) : materialize(image);",
      '  image = materialize(image);');
  }
  if (path.endsWith('/photo-layout-picture.mjs')) {
    let next = sub(text, "import {packRows} from './photo-packed-picture.mjs';\n", '');
    next = sub(next, "const pack = (typeof __RAPIER_JXL_UPLOAD__ !== 'undefined' && __RAPIER_JXL_UPLOAD__ === true) ? null : packRows;", 'const pack = null;');
    next = sub(next, 'export function scoreBandPicture(', 'export const scoreBandPicture = null; function _unusedScoreBandPicture(');
    return sub(next, 'export function bandRecipe(', 'export const bandRecipe = null; function _unusedBandRecipe(');
  }
  if (path.endsWith('/memory-plan.mjs')) {
    let next = sub(text, 'export function memoryPlan(pixels, options = {}) {', 'export function memoryPlan(pixels, options = {}) {\n  const banded = options.banded === true ? true : options.banded === false ? false : pixels > UNKNOWN_WHOLE_PIXELS;\n  return Object.freeze({known: false, fits: false, used: 0, budgetBytes: MEMORY_BUDGET, dct: false, workers: 0, cacheBytes: 0, banded});\n}\nfunction _unusedMemoryPlan(pixels, options = {}) {');
    return sub(next, 'export function s2Admitted(plan, width, height) {', 'export function s2Admitted() { return true; }\nfunction _unusedS2Admitted(plan, width, height) {');
  }
  if (path.endsWith('/varblocks.mjs')) {
    let next = sub(text,
      'const rateView = /* @__PURE__ */ new DataView(/* @__PURE__ */ new ArrayBuffer(8));\nfunction rateRound(value, up) {\n  if (!Number.isFinite(value) || value === 0 && !up) return value;\n  rateView.setFloat64(0, value, false);\n  let hi = rateView.getUint32(0, false), lo = rateView.getUint32(4, false);\n  if (up) { if (lo === 0xffffffff) { lo = 0; hi++; } else lo++; }\n  else if (lo === 0) { lo = 0xffffffff; hi--; } else lo--;\n  rateView.setUint32(0, hi, false); rateView.setUint32(4, lo, false);\n  return rateView.getFloat64(0, false);\n}\nfunction sumRateError(total, error, count) {\n  // Zero Re means the same input doubles and the same fold, hence exactly the same total.\n  if (!error) return 0;\n  if (!Number.isFinite(error)) return Infinity;\n  const nu = count * 2 ** -53;\n  if (!(nu < 1)) return Infinity;\n  const gamma = rateRound(nu / rateRound(1 - nu, false), true), denominator = rateRound(1 - gamma, false);\n  if (!(denominator > 0)) return Infinity;\n  const sum = rateRound(total / denominator, true), bound = rateRound(error / denominator, true);\n  return rateRound(bound + rateRound(gamma * rateRound(rateRound(2 * sum, true) + bound, true), true), true);\n}\n',
      '');
    next = sub(next,
      "function strategyCertifiedRateError(error) {\n  if (!(error >= 0 && Number.isFinite(error))) throw fault('JXL_INTERNAL', 'varblocks:Re');\n  return error;\n}\n",
      '');
    next = sub(next,
      'function strategyMeasuredRateTotalDoubt(exactTotal, certifiedRates, error, total, rateDoubt, totalDoubt) {\n  return exactTotal ? 0 : certifiedRates ? error ? rateRound(error / total, true) : 0\n    : !rateDoubt ? 0 : totalDoubt ?? rateDoubt;\n}\nfunction strategyMeasuredPrice(m, R, lambda, mapTotal, rateTotal, doubt, exact, exactRate, certifiedRates, error, rateDoubt) {\n  const r = lambda * R;\n  return {J: m / mapTotal + r / rateTotal, m, me: exact ? 0 : doubt * m, r,\n    re: exactRate ? 0 : certifiedRates ? Math.abs(lambda) * error : !rateDoubt ? 0 : rateDoubt * r};\n}',
      'function strategyMeasuredPrice(m, R, lambda, mapTotal, rateTotal) {\n  return {J: m / mapTotal + lambda * R / rateTotal};\n}');
    next = sub(next,
      '  const over = (d, e, total, t) => {\n    const lo = d - e, hi = d + e;\n    return [lo >= 0 ? lo / (total * (1 + t)) : lo / (total * (1 - t)), hi >= 0 ? hi / (total * (1 - t)) : hi / (total * (1 + t))];\n  };\n',
      '');
    next = sub(next,
      '    if ((doubt || boundedRates) && Number.isFinite(a.J) && Number.isFinite(b.J) && (a.me || b.me || a.re || b.re || totalDoubt || rateTotalDoubt)) {\n      const [m0, m1] = over((b.m ?? 0) - (a.m ?? 0), (b.me ?? 0) + (a.me ?? 0), mapTotal, totalDoubt);\n      const [r0, r1] = over((b.r ?? 0) - (a.r ?? 0), (b.re ?? 0) + (a.re ?? 0), rateTotal, rateTotalDoubt), slack = 1e-14 * (Math.abs(a.J) + Math.abs(b.J));\n      if (!(m1 + r1 < -slack || m0 + r0 > slack)) opened = true;\n    }\n',
      '');
    next = sub(next,
      '    if (plainRange) {\n      let J = 0;\n      for (let i = 0; i < list.length; i++) J += list[i].J;\n      return {J, m: 0, me: 0, r: 0, re: 0, Je: 0};\n    }\n    return {J: list.reduce((s, b) => s + b.J, 0), m: list.reduce((s, b) => s + (b.m ?? 0), 0), me: list.reduce((s, b) => s + (b.me ?? 0), 0),\n      r: list.reduce((s, b) => s + (b.r ?? 0), 0), re: list.reduce((s, b) => s + (b.re ?? 0), 0), Je: list.reduce((s, b) => s + (b.Je ?? 0), 0)};',
      '    if (plainRange) {\n      let J = 0;\n      for (let i = 0; i < list.length; i++) J += list[i].J;\n      return {J, Je: 0};\n    }\n    return {J: list.reduce((s, b) => s + b.J, 0), Je: list.reduce((s, b) => s + (b.Je ?? 0), 0)};');
    next = sub(next,
      "  const certifiedRates = !!maps && !!rates && certifiedCosts;\n  const rateDoubt = certifiedRates ? 0 : options.rateDoubt || 0, boundedRates = certifiedRates || !!rateDoubt, exactRate = new Set();\n  const cpuRate = builder.cpuRate;\n  if (maps && boundedRates && costs) for (const [id, c] of costs) if ((certifiedRates || c.uncertain) && rates?.has(id)) for (let at = 0; at < (certifiedRates ? c.R.length : c.uncertain.length); at++) if (c.uncertain?.[at] || certifiedRates && (c.De?.[at] === Infinity || c.Re?.[at] === Infinity)) {\n    rates.get(id)[at] = cpuRate(id, at % stride, (at / stride) | 0); exactRate.add(id * 16777216 + at);\n  }\n  const rateError = (id, at) => {\n    if (exactRate.has(id * 16777216 + at)) return 0;\n    const error = costs.get(id)?.Re?.[at] ?? 0;\n    return strategyCertifiedRateError(error);\n  };\n  let mapTotal = 1, rateTotal = 1, rateTotalError = 0;\n  if (maps) {\n    mapTotal = sumStrategyValues(maps[0], 0, maps[0].length);\n    rateTotal = 0;\n    if (rates?.has(0)) rateTotal = sumStrategyValues(rates.get(0), 0, rates.get(0).length);\n    else for (let by = 0; by < rows; by++) for (let bx = 0; bx < stride; bx++) rateTotal += candidateRate(bx, by);\n    if (certifiedRates && !options.exactTotal) {\n      let error = 0;\n      for (let at = 0; at < stride * rows; at++) error += rateError(0, at);\n      rateTotalError = sumRateError(rateTotal, error, stride * rows);\n      // A denominator interval reaching zero cannot be divided. Settle its DCT8 rates before comparing layouts.\n      if (!(rateTotalError < rateTotal)) {\n        rateTotal = 0;\n        for (let by = 0; by < rows; by++) for (let bx = 0; bx < stride; bx++) {\n          const at = by * stride + bx, r = cpuRate(0, bx, by);\n          rates.get(0)[at] = r; exactRate.add(at); rateTotal += r;\n        }\n        rateTotalError = 0;\n      }\n    }\n    if (certifiedRates && !(rateTotal > 0 && Number.isFinite(rateTotal))) throw fault('JXL_INTERNAL', 'varblocks:rateTotal');\n  }",
      '  const certifiedRates = false, rateDoubt = 0, boundedRates = false;\n  let mapTotal = 1, rateTotal = 1;\n  if (maps) {\n    mapTotal = sumStrategyValues(maps[0], 0, maps[0].length);\n    rateTotal = 0;\n    if (rates?.has(0)) rateTotal = sumStrategyValues(rates.get(0), 0, rates.get(0).length);\n    else for (let by = 0; by < rows; by++) for (let bx = 0; bx < stride; bx++) rateTotal += candidateRate(bx, by);\n  }');
    next = sub(next,
      "  const doubt = options.mapDoubt || 0, totalDoubt = options.exactTotal ? 0 : options.totalDoubt ?? doubt;\n  const rateTotalDoubt = strategyMeasuredRateTotalDoubt(options.exactTotal, certifiedRates, rateTotalError, rateTotal, rateDoubt, options.rateTotalDoubt);\n  function measuredCost(id, bx, by, bw, bh, R) {\n    const m = addStrategyMapCells(maps[id], stride, bx, by, bw, 0, bw * bh);\n    const at = by * stride + bx, key = id * 16777216 + at, exact = exactCells?.has(at);\n    if (exact && boundedRates && rates?.has(id) && !exactRate.has(key)) { R = rates.get(id)[at] = cpuRate(id, bx, by); exactRate.add(key); }\n    const rateExact = exactRate.has(key);\n    return strategyMeasuredPrice(m, R, lambda, mapTotal, rateTotal, doubt, exact, rateExact, certifiedRates,\n      certifiedRates && !rateExact ? rateError(id, at) : 0, rateDoubt);\n  }\n  // `options.exactCells`: the cells (by * stride + bx) whose maps are the CPU's for every transform, `exactTotal`: the\n  // maps' and the rates' totals are the CPU's.\n  const exactCells = options.exactCells, open = [], reprices = [];",
      '  const doubt = 0, totalDoubt = 0, rateTotalDoubt = 0;\n  function measuredCost(id, bx, by, bw, bh, R) {\n    return strategyMeasuredPrice(addStrategyMapCells(maps[id], stride, bx, by, bw, 0, bw * bh), R, lambda, mapTotal, rateTotal);\n  }\n  const open = [], reprices = [];');
    return sub(next, '    if (options.cells) {', '    if (true) {');
  }
  if (path.endsWith('/varblock-core.mjs')) {
    let next = sub(text,
      "import {scaledDCT, scaledDCTAt, smallTransform, naturalOrder, lowFrequenciesScratch, lowFrequencyTable, TRANSFORMS, scaledDCTBases} from './vardct-strategies.mjs';",
      "import {scaledDCTAt, smallTransform, naturalOrder, lowFrequenciesScratch, lowFrequencyTable, TRANSFORMS, scaledDCTBases} from './vardct-strategies.mjs'; const scaledDCT = null;");
    next = sub(next, '  const blockPixels = new Map(), blockOutputs = new Map();', '  const blockOutputs = new Map();');
    next = subAll(next,
      "    const cache = transforms, key = id * 16777216 + by * stride + bx;\n    let transformed = cache?.get(key), transformChannel = null;\n    if (!transformed) {\n      const pixels = blockPixels.get(size) || blockPixels.set(size, new Float64Array(size)).get(size);\n      // Without a transform cache a block's transforms are read only by this call: three outputs a size, reused.\n      const outputs = blockOutputs.get(size) || blockOutputs.set(size, [0, 1, 2].map(() => new Float64Array(size))).get(size);\n      transformed = [];\n      const {planes: rowsOf, top, left = 0, stride: rowW = W} = planeRows(by * 8, by * 8 + h, bx * 8, bx * 8 + w);\n      transformChannel = c => {\n        if (w <= 32 && h <= 32) {\n          if (VB_SMALL.has(id) && false) noSmall();\n          vkKernel.block(rowsOf, top, bx * 8 - left, by * 8, rowW, w, h, c, c, id);\n          const src = vkKernel.coefficients(c, size), dst = cache ? new Float64Array(size) : outputs[c];\n          dst.set(src); transformed[c] = dst; return;\n        }\n        const rc = rowsOf[c].arenaHandle ? rowsOf[c].view() : rowsOf[c];\n        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) pixels[y * w + x] = rc[(by * 8 + y - top) * rowW + bx * 8 - left + x];\n        transformed[c] = scaledDCT(pixels, w, h, cache ? undefined : outputs[c]);\n      };\n      const early = bounded && !numericLimit && !!loses;\n      for (let c = 0; c < 3; c++) if (!early || c === 1) transformChannel(c);\n      cache?.set(key, transformed);\n    }",
      '    const outputs = blockOutputs.get(size) || blockOutputs.set(size, [0, 1, 2].map(() => new Float64Array(size))).get(size);\n    const transformed = [];\n    const {planes: rowsOf, top, left = 0, stride: rowW = W} = planeRows(by * 8, by * 8 + h, bx * 8, bx * 8 + w);\n    const transformChannel = c => {\n      vkKernel.block(rowsOf, top, bx * 8 - left, by * 8, rowW, w, h, c, c, id);\n      const dst = outputs[c];\n      dst.set(vkKernel.coefficients(c, size)); transformed[c] = dst;\n    };\n    const early = bounded && !numericLimit && !!loses;\n    for (let c = 0; c < 3; c++) if (!early || c === 1) transformChannel(c);');
    if (process.env.JXL_TEACH !== '1') {
      next = sub(next, "import {maskChromaThresholds} from './photo-mask-chroma.mjs';\n", '');
      next = sub(next, "  if ((typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true) && decoupled) return maskChromaThresholds(dead, c, z);\n", '');
      next = sub(next, "  const gentleDz = options.gentleChromaDz || false, decoupled = (typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true) && !!options.maskChroma;", '  const gentleDz = options.gentleChromaDz || false, decoupled = false;');
      next = sub(next, "    if ((typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true) && decoupled) return maskChromaThresholds(dead, c, z, deadPairScratch);\n", '');
    }
    next = sub(next,
      '  const transforms = options.transforms instanceof TransformCache ? options.transforms.forSource(planes, width, height, stride, rows) : null;',
      '  const transforms = null;');
    next = sub(next,
      '  const rateBlock = true && options.rateBlock || null, rateFrom = options.rateFrom ?? 0;\n  const plainTables = rateBlock ? searchTables(base, {...options, perceptual: false}) : null;\n  if (plainTables) tableFor(0, comps, sizeScale, plainTables);',
      '  const rateBlock = null, rateFrom = 0, plainTables = null;');
    next = sub(next,
      "  const tokens = !options.layout && options.model !== 'simple' && rateModel(base, stride, rows, 8);\n  const tokenBits = (c, plane, order, area, size) => tokenBitsOf(tokens, c, plane, order, area, size);",
      '  const tokens = false;');
    next = sub(next,
      "  return {stride, rows, planes: base.planes, transforms, tokens: options.model !== 'simple' ? rateModel(base, stride, rows, 8) : null,",
      '  return {stride, rows, planes: base.planes, transforms, tokens: null,');
    next = subAll(next,
      "    if (!priced && rateBlock && by >= rateFrom) {\n      if (id === 0) rateBlock({id, bx, by, area, size, order, coeffs});\n      else {\n        const pTable = tableFor(id, comps, sizeScale, plainTables), pSlot = vkKernel.table(id + 32, pTable, size, order, highOf(id, size));\n        const pLevels = scratch.get(size) || scratch.set(size, new Int32Array(3 * size)).get(size), pCoeffs = [null, null, null];\n        for (let i = 0; i < 3; i++) {\n          const c = i === 0 ? 1 : i === 1 ? 0 : 2, pPlane = pLevels.subarray(c * size, (c + 1) * size);\n          const fc = c === 0 ? cfl.x[ti] / 84 : c === 2 ? cfl.b[ti] / 84 : 0, lo = dead ? dead[c * 2] : 0.5, hi = dead ? dead[c * 2 + 1] : 0.5;\n          if (!pSlot || !vkKernel.quant(c, pSlot, area, size, fc, lo, hi, fine, unit, VB_ONE[c], 1, rc[1], rc[2], 0, pPlane, null, -1))\n            throw fault('JXL_PLATFORM', 'varblock:quant');\n          pCoeffs[c] = pPlane;\n        }\n        rateBlock({id, bx, by, area, size, order, coeffs: pCoeffs});\n      }\n    }\n",
      '');
    next = sub(next,
      '    if (gpuBlocks?.has(id) && !maps) {\n      tableFor(id, comps, sizeScale, tables);\n      const {coeffs, dc} = gpuBlocks.get(id)(bx, by), R = costs.get(id).R[by * stride + bx];\n      return {id, bx, by, bw, bh, area, size, order: naturalOrder(bw, bh), coeffs, dc, R, J: costs.get(id).D[by * stride + bx] + lambda * R};\n    }\n',
      '');
    next = subAll(next, '      if (!priced) {} else if (tokens) R += tokenBits(c, plane, order, area, size) - (R - R0);\n      else R += rc[0] + zeroBits(area) * zeros;', '      if (priced) R += rc[0] + zeroBits(area) * zeros;');
    next = subAll(next,
      '    if (!priced && rateBlock && by >= rateFrom) {\n      if (id === 0) rateBlock({id, bx, by, area, size, order, coeffs});\n      else {\n        const pTable = tableFor(id, comps, sizeScale, plainTables), pLevels = scratch.get(size) || scratch.set(size, new Int32Array(3 * size)).get(size), pCoeffs = [];\n        pLevels.fill(0);\n        for (const c of [1, 0, 2]) {\n          const tr = transformed[c], luma = transformed[1], pPlane = pLevels.subarray(c * size, (c + 1) * size), pSteps = pTable.planes[c], fc = factor[c];\n          for (let k = area; k < size; k++) {\n            const pos = order[k], coefficient = tr[pos] - (c !== 1 ? fc * luma[pos] : 0);\n            const v = coefficient * 8 * VB_QS / pSteps[pos] * fine, a = Math.abs(v), q = a < (dead ? dead[c * 2 + high[pos]] : 0.5) ? 0 : Math.round(a);\n            pPlane[pos] = v < 0 ? -q : q;\n          }\n          pCoeffs[c] = pPlane;\n        }\n        rateBlock({id, bx, by, area, size, order, coeffs: pCoeffs});\n      }\n    }\n',
      '');
    next = sub(next, '  const dctPack = true && vk && !priced && base.dctPack || null, needSums = priced || rated;', '  const dctPack = null, needSums = priced || rated;');
    next = sub(next, 'export function packLayoutDct(', 'export const packLayoutDct = null; function _unusedPackLayoutDct(');
    next = sub(next, '    if (pk && vk.pack && blocks) {', '    if (false) {');
    return sub(next, 'export function strategyTables(base, ids, options) {', 'export const strategyTables = null; function _unusedStrategyTables(base, ids, options) {');
  }
  if (path.endsWith('/varblock-write.mjs')) {
    let next = sub(text, "import {offloading as _e8Offloading, offloadWorkers as _e8OffloadWorkers} from './offload.mjs';\n", '');
    next = sub(next, "import {serializePackedPicture as _serializePacked} from './packed-payload.mjs';\n", '');
    next = sub(next, 'export function optimalOrderCandidates(image) {', 'export const optimalOrderCandidates = null; function _unusedOptimalOrderCandidates(image) {');
    next = sub(next, 'export function optimalOrderPart(image, spec, fromGroup, toGroup) {', 'export const optimalOrderPart = null; function _unusedOptimalOrderPart(image, spec, fromGroup, toGroup) {');
    next = sub(next,
      "function* optimalLearnedOrdersSteps(image) {\n  const sdKey = image.strategyData;\n  if (sdKey && OPTIMAL_ORDERS.has(sdKey)) return OPTIMAL_ORDERS.get(sdKey);\n  const numGroups = sdKey?.groups?.length ?? 0;\n  const payload = !(typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) && !journaling() && _e8Offloading('score-band') && _e8OffloadWorkers() >= 1 && numGroups >= 2 ? _serializePacked(image) : null;\n  if (payload) {",
      'function* optimalLearnedOrdersSteps(image) {\n  return optimalLearnedOrders(image);\n  if (false) {');
    return sub(next,
      'export function* encodeStrategyImageSteps(image, orders = true, effort = 7, pooled = false, primed = null, both = true) {',
      'export function* encodeStrategyImageSteps(image, orders = true, effort = 7, _pooled = false, primed = null, both = true) { const pooled = false;');
  }
  if (path.endsWith('/jxl/ssimulacra2.mjs')) {
    let next = sub(text,
      "import {gaussianCoefficients, downsample as down, scaleComplete, scaleSums, scoreBands, scoreDualBands, scoreScale0Bands, openMetricArena, referenceArena, useReferenceArena} from './ssimulacra2-arithmetic.mjs';",
      "import {gaussianCoefficients, scaleComplete, scoreBands, scoreScale0Bands, openMetricArena, referenceArena, useReferenceArena} from './ssimulacra2-arithmetic.mjs'; const down = null, scaleSums = null, scoreDualBands = null;");
    next = sub(next, 'export function downsample(input,width,height) {', 'export const downsample = null; function _unusedDownsample(input,width,height) {');
    next = sub(next,
      "  arithmetic ??= fixed?.arithmetic ?? 'binary64';\n  if (arithmetic !== 'binary64' && arithmetic !== 'libjxl') throw fault('JXL_INPUT', 'arithmetic: binary64 or libjxl');\n  if (fixed && arithmetic !== fixed.arithmetic) throw fault('JXL_INPUT', 'arithmetic: reference mismatch');",
      '');
    next = sub(next, "  return {pixels, fixed, libjxl: arithmetic === 'libjxl', needRef, close};", '  return {pixels, fixed, libjxl: false, needRef, close};');
    return sub(next,
      "    if (true) {\n      const norms = normsFromBandResults(scoreBands(a, b, null, width, height, GAUSS32, fixed, libjxl, sparse0, 0));\n      const {score, sum} = scoreNorms(norms, tw);\n      if (fixed && fixed.scales.every(scaleComplete)) { fixed.reference = null; fixed.inputBytes = 0; }\n      return {score, sum, norms, map: null};\n    }\n\n    let w = width, h = height;\n    const norms = [], map = new Float64Array(width * height);\n    const pyramid = {a: [null, null], b: [null, null]}, half = ((width + 1) >> 1) * ((height + 1) >> 1);\n    const level = (set, s, n) => set[s & 1] ??= [new Float32Array(n), new Float32Array(n), new Float32Array(n)];\n    const termPlanes = {d: new Float64Array(width * height), dd: new Float64Array(width * height)};\n    let sharePlane = null, lastSourceScale = -1;\n    if (fixed) for (let s = 0; s < fixed.scales.length; s++) if (!scaleComplete(fixed.scales[s])) lastSourceScale = s;\n    for (let scale = 0; scale < SCALES; scale++) {\n      if (w < 8 || h < 8) break;\n      if (scale) {\n        const n = ((w + 1) >> 1) * ((h + 1) >> 1);\n        if (a) a = down(a, w, h, level(pyramid.a, scale, n), libjxl).planes;\n        const db = down(b, w, h, level(pyramid.b, scale, n), libjxl); b = db.planes; w = db.width; h = db.height;\n      }\n      const n = w * h, per = {ssim: new Float64Array(6), edge: new Float64Array(12)};\n      const channels = fixed?.scales[scale], keepMode = fixed ? fixed.sizes[scale].keep : false;\n      const refArg = scaleComplete(channels) ? null : a;\n      const share = scale ? (sharePlane ??= new Float64Array(half)).subarray(0, n).fill(0) : map;\n      const terms = {d: termPlanes.d.subarray(0, n), dd: termPlanes.dd.subarray(0, n)};\n      for (let c = 0; c < 3; c++) {\n        const result = null;\n        keepRefChannel(fixed, channels, c, result);\n        scaleNorm(per, c, result.sums, n);\n        shareChannel(share, n, scales, scale, c, per, terms, tw);\n      }\n      if (fixed && scale === lastSourceScale) a = null;\n      norms.push(per);\n      if (scale) spreadScale(map, width, height, scale, w, h, share);\n    }\n    const {score,sum} = scoreNorms(norms, tw);\n    settleS2Ref(fixed);\n    let resultMap = map;\n    if (originalWidth !== width || originalHeight !== height) {\n      resultMap = new Float64Array(pixels);\n      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++)\n        resultMap[Math.min(y, originalHeight - 1) * originalWidth + Math.min(x, originalWidth - 1)] += map[y * width + x];\n    }\n    return {score, sum, norms, map: resultMap};",
      "    const norms = normsFromBandResults(scoreBands(a, b, null, width, height, GAUSS32, fixed, false, sparse0, 0));\n    const {score, sum} = scoreNorms(norms, tw);\n    if (fixed && fixed.scales.every(scaleComplete)) { fixed.reference = null; fixed.inputBytes = 0; }\n    return {score, sum, norms, map: null};");
  }
  if (path.endsWith('/v7/result.mjs')) {
    return sub(text, "  for (const metric of ['ssimulacra2']) {", "  if (false) for (const metric of ['ssimulacra2']) {");
  }
  if (path.endsWith('/v7/fidelity.mjs')) {
    let next = sub(text, "import {photoTarget} from '../photo-target.mjs';", 'const photoTarget = null;');
    next = sub(next, 'export function exactFidelity(value) {', 'export const exactFidelity = null; function _unusedExactFidelity(value) {');
    next = sub(next, 'export function measuredFidelity(value) {', 'export const measuredFidelity = null; function _unusedMeasuredFidelity(value) {');
    next = sub(next, 'export function encodeFidelity(value = ENCODE_DEFAULTS.fidelity, rapier = false) {', 'export const encodeFidelity = null; function _unusedEncodeFidelity(value = ENCODE_DEFAULTS.fidelity, rapier = false) {');
    next = sub(next, 'export function encodeEffort(effort, _fidelity, ten = false, rapier = false) {', 'export const encodeEffort = null; function _unusedEncodeEffort(effort, _fidelity, ten = false, rapier = false) {');
    next = sub(next, 'export function progressiveSetting(progressive, fidelity) {', 'export const progressiveSetting = null; function _unusedProgressiveSetting(progressive, fidelity) {');
    return sub(next, "  if (key === 'quality') throw fail('JXL_UNSUPPORTED', 'quality: use jpegxl/capture-complete');\n", '');
  }
  if (process.env.JXL_TEACH !== '1' && path.endsWith('/photo-rgb.mjs')) {
    let next = sub(text, "import {TRANSFORMS} from './vardct-transforms.mjs';\n", '');
    next = sub(next, "import {gcPlaneBound} from './gpu-arithmetic.mjs';", 'const gcPlaneBound = null;');
    next = sub(next, "import {pruneRareTransforms} from './visual-lexer-core.mjs';\n", '');
    next = sub(next, "import {seedLexer} from './visual-lexer-plan.mjs';\n", '');
    next = sub(next, "import {measuredLook} from './photo-quality-table.mjs';\n", '');
    next = sub(next, "import {coefficientAnsSteps} from './coefficient-ans.mjs';\n", '');
    next = sub(next, "import {ssimulacra2Reference} from './ssimulacra2.mjs';\n", '');
    next = sub(next, "import {photoNativeScores} from './photo-native-scores.mjs';\n", '');
    next = sub(next, "import {measuredTarget, djxlResidual} from './photo-browser-margin.mjs';\n", '');
    next = sub(next, "import {photoRegionTarget, clipPhotoRect, cutPhotoRGBA} from './photo-region-helpers.mjs';\n", '');
    next = sub(next, "import {rgbCoefficientBandsSteps} from './photo-coefficient-bands.mjs';\n", '');
    next = sub(next, 'const PLAN_COMPACT = Object.freeze({compactDct8: true, tableBands: 6, dct8Bands: 8});', 'const PLAN_COMPACT = null;');
    next = sub(next, 'export const isPlainLayout = layout => !layout || layout.every(b => b.id === 0);', 'export const isPlainLayout = () => true;');
    next = sub(next, 'export function splitRegionLayout(', 'export const splitRegionLayout = null; function _unusedSplitRegionLayout(');
    next = sub(next, 'export function regionPlanImage(', 'export const regionPlanImage = null; function _unusedRegionPlanImage(');
    next = sub(next,
      "export const regionLexerFrameBytes = !(typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true) ? null : function regionLexerFrameBytes(",
      'export const regionLexerFrameBytes = null; const _unusedRegionLexerFrameBytes = false && function regionLexerFrameBytes(');
    return sub(next,
      "  if (floorImage) {\n    if (!(typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true) || !regionLexer()) {\n      const result = qualifyPhotoImage(floorImage, {rows, referenceRows, exactRows, crops: photoCrops ?? frame.areas,\n        readingIntent, readingLook, mask: frame.placement?.mask === true, project, signal, colorSpace: frame.colorSpace, origin});\n      check(signal); photoAdmission?.record(floorBytes, result.passed, result.measurements); return floorBytes;\n    }\n    const mask = frame.placement?.mask === true, crops = photoCrops ?? frame.areas;\n    let floorResult = floorCached ? {passed: floorCached.passed, measurements: floorCached.scored} : null;\n    const ensureFloor = () => floorResult ??= qualifyPhotoImage(floorImage, {rows, referenceRows, exactRows, crops,\n      readingIntent, readingLook, mask, project, signal, colorSpace: frame.colorSpace, origin});\n    if ((typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true) && regionLexer() && lexer && readingIntent !== undefined && frame.quality < 100 && width >= 64 && height >= 64) {\n      const cacheKey = `${origin.x},${origin.y},${width}x${height}:${readingIntent}:${frame.areas ? frame.areas.map(a => `${a.x},${a.y},${a.width},${a.height}`).join(';') : '-'}`;\n      let cached = (lexer.regionPlans ??= new Map()).get(cacheKey);\n      let pixels = null, exact = null;\n      if (cached === undefined) {\n        pixels = rows(0, height);\n        exact = exactRows ? exactRows(0, height) : null;\n        const rawPlan = lexer.plan(pixels, width, height, frame.quality, readingIntent, 6);\n        const split = rawPlan?.layout ? splitRegionLayout(rawPlan.layout, width, height, {\n          exact, areas: frame.areas, quantFields: floorImage.quantFields, pixels, mask,\n        }) : null;\n        const n8 = Math.ceil(width / 8) * Math.ceil(height / 8);\n        cached = split && (layoutVariableCells(split) * 5 >= n8 || rawPlan.field || rawPlan.options?.deadzoneMap)\n          ? {layout: split, field: rawPlan.field ?? null, options: rawPlan.options ?? null} : null;\n        lexer.regionPlans.set(cacheKey, cached);\n      }\n      if (cached && !(width * height > BANDED_PLAN_PIXELS && (width * height > MAX_BANDED_PLAN_PIXELS || (crops?.length ?? 0) > 1))) {\n        let planImage = null, planPassed = false, planMeasurements = null, nzPlain = 0, nzSaved = 0;\n        if (width * height > BANDED_PLAN_PIXELS) {\n          const guard = cropGuard(width, height, crops, readingIntent, mask, project, signal, frame.colorSpace, origin, readingLook);\n          try {\n            planImage = yield* regionPlanBandedSteps(rows, width, height, cached.layout, {\n              quality: frame.quality, colorSpace: frame.colorSpace, areas: frame.areas, crops: photoCrops, ycbcr,\n              exactRows, referenceRows, mask, field: cached.field, options: cached.options, guard,\n            });\n            planPassed = guard.complete();\n            planMeasurements = guard.measurements();\n          } catch (error) {\n            if (error !== GUARD_FAILED) throw error;\n          }\n        } else {\n          pixels ??= rows(0, height);\n          exact ??= exactRows ? exactRows(0, height) : null;\n          const planQ = Math.min(99.5, frame.quality + 0.3);\n          const planAreas = frame.areas?.map(a => Number.isFinite(a.quality) ? {...a, quality: Math.min(99.5, a.quality + 0.3)} : a);\n          planImage = regionPlanImage(pixels, width, height, floorImage, cached.layout, {\n            quality: planQ, areas: planAreas, crops, exact, mask, field: cached.field, options: cached.options,\n          });\n          nzPlain = plainAcNonZero(floorImage);\n          nzSaved = nzPlain - strategyAcNonZero(planImage);\n          if (nzSaved >= Math.max(192, nzPlain * 0.008)) {\n            const pRes = qualifyPhotoImage(planImage, {rows, referenceRows, exactRows, crops,\n              readingIntent, readingLook, mask, project, signal, colorSpace: frame.colorSpace, origin, regionLexer: true});\n            planPassed = pRes.passed;\n            planMeasurements = pRes.measurements;\n          }\n        }\n        check(signal);\n        if (planPassed && planImage) {\n          const designs = frame.quality >= 86 ? ['standard:0', 'dcBuckets:wanted'] : ['standard:0'];\n          const planBytes = yield* writeImageSteps(planImage, frame.effort ?? effort, frame.placement, designs);\n          check(signal);\n          if (nzSaved >= Math.max(1024, nzPlain * 0.012) && !floorCached && !floorBytes) {\n            photoAdmission?.record(planBytes, true, planMeasurements);\n            return planBytes;\n          }\n          const result = ensureFloor();\n          check(signal);\n          if (!result.passed) {\n            photoAdmission?.record(planBytes, true, planMeasurements);\n            return planBytes;\n          }\n          const fBytes = floorCached?.bytes ?? floorBytes ?? floorWriter();\n          if (rdKeepsPlan(fBytes.length, planBytes.length, result.measurements, planMeasurements)) {\n            photoAdmission?.record(planBytes, true, planMeasurements);\n            return planBytes;\n          }\n          photoAdmission?.record(fBytes, true, result.measurements);\n          return fBytes;\n        }\n      }\n    }\n    const result = ensureFloor();\n    check(signal);\n    if (!result.passed && !floorBytes && !floorCached && floorWriter && photoAdmission) {\n      const rejected = new Uint8Array(0);\n      photoAdmission.record(rejected, false, result.measurements);\n      return rejected;\n    }\n    const fBytes = floorCached?.bytes ?? floorBytes ?? floorWriter();\n    photoAdmission?.record(fBytes, result.passed, result.measurements);\n    return fBytes;\n  }",
      '  if (floorImage) {\n    const result = qualifyPhotoImage(floorImage, {rows, referenceRows, exactRows, crops: photoCrops ?? frame.areas,\n      readingIntent, readingLook, mask: frame.placement?.mask === true, project, signal, colorSpace: frame.colorSpace, origin});\n    check(signal); photoAdmission?.record(floorBytes, result.passed, result.measurements); return floorBytes;\n  }');
  }
  if (path.endsWith('/photo-dct.mjs')) {
    return sub(text,
      'export function* photoCoefficientSteps(data, width, height, quality, colorSpace, gray = false, table = false, areas = null, options = {}) {',
      'export function* photoCoefficientSteps(data, width, height, quality, colorSpace, _gray = false, table = false, areas = null, options = {}) { const gray = false;');
  }
  if (process.env.JXL_TEACH !== '1' && path.endsWith('/reconstruct-dct8.mjs')) {
    return sub(text,
      '    band.dcView[c] = (image.xyb && image.smoothDc ? halfBits(xybDcBits(c, comps[c].quant[0], QS, true)) : half(comps[c].quant[0] / (255 * 8 * QS) * 128)) / 128 * 255 * 8;',
      '    band.dcView[c] = half(comps[c].quant[0] / (255 * 8 * QS) * 128) / 128 * 255 * 8;');
  }
  if (process.env.JXL_TEACH !== '1' && path.endsWith('/reconstruct-planes.mjs')) {
    return sub(text,
      '  const dcStep = comps.map((c, i) => (image.xyb && image.smoothDc ? halfBits(xybDcBits(i, c.quant[0], QS, true)) : half(c.quant[0] / (255 * 8 * QS) * 128)) / 128 * 255 * 8);',
      '  const dcStep = comps.map(c => half(c.quant[0] / (255 * 8 * QS) * 128) / 128 * 255 * 8);');
  }
  if (process.env.JXL_TEACH !== '1' && (path.endsWith('/modular.mjs') || path.endsWith('/capture-modular-stream.mjs') || path.endsWith('/capture-patches.mjs'))) {
    return sub(text, "const screens860 = () => !((typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true) && globalThis.__RAPIER_JXL_SCREENS_860__ === false);", 'const screens860 = () => true;');
  }
  return text;
}

function foldNoFitOnly(path, text) {
  if (path.endsWith('/v7/still.mjs')) {
    return sub(text, 'fit = given?.[FIT_BYTES];', 'fit = undefined;');
  }
  if (path.endsWith('/v7/still-photo-target.mjs')) {
    let next = sub(text,
      'export function stillPhotoTargetSteps(data, width, height, settings, {intent, signal, exact, selected, maxPixels, fit, lexer, onLexerEvaluated, screen = false, banded = false, rapier = false} = {}) {',
      'export function stillPhotoTargetSteps(data, width, height, settings, {intent, signal, exact, selected, maxPixels, lexer, onLexerEvaluated, screen = false, banded = false, rapier = false} = {}) { const fit = null;');
    return sub(next,
      'function* measuredSteps(data, width, height, settings, {intent, signal, exact, selected, maxPixels, fit, lexer, onLexerEvaluated, banded = false, rapier = false}) {',
      'function* measuredSteps(data, width, height, settings, {intent, signal, exact, selected, maxPixels, lexer, onLexerEvaluated, banded = false, rapier = false}) { const fit = null;');
  }
  if (path.endsWith('/photo-whole-search.mjs')) {
    let next = sub(text, '!options.measureOutput && !options.fit;', '!options.measureOutput;');
    next = sub(next, 'measureOutput = null, imageMeasure = null, fit = null,', 'measureOutput = null, imageMeasure = null,');
    next = subAll(next, '&& !fit', '');
    return sub(next,
      "    if (!(typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) && fit) return yield* (function* fitSteps() {",
      '    const fit = null; if (false) return yield* (function* fitSteps() {');
  }
  return text;
}

function foldFormatOnly(path, text, entry = 'format') {
  if (path.endsWith('/v7/author.mjs')) {
    let next = sub(text, "import {encodePhotoSteps} from '../photo-advanced.mjs';\n", '');
    return sub(next, "    case 'photo': return finish(encodePhotoSteps(image.data, image.width, image.height, codec));\n", '');
  }
  if (path.endsWith('/animation-frames.mjs')) {
    let next = sub(text, "import {READ_GIFS} from './v7/gif-source.mjs';\n", '');
    next = sub(next, '  if (!READ_GIFS.has(animation)) for (const frame of frames) {', '  if (true) for (const frame of frames) {');
    next = sub(next,
      '  return {width, height, loops, frames, quality, colorSpace, effort, filter, samples, photo, signal, probe: probe === true, observe, form, diffs, keep, plain, sheetOnly: sheetOnly === true, still: {...still, quality, effort}};',
      '  return {width, height, loops, frames, quality, colorSpace, effort, filter, samples, photo, signal, probe: false, observe: null, form: null, diffs: null, keep: null, plain, sheetOnly: false, still: {...still, quality, effort}};');
    next = sub(next, '  const observer = a.observe?.();', '  const observer = null;');
    next = sub(next, '  if (opt && a.sheetOnly) {', '  if (false) {');
    next = sub(next, '  let keeper = null;', '  const keeper = null;');
    next = sub(next,
      "  keeper = !(typeof __RAPIER_JXL_FORMAT__ !== 'undefined' && __RAPIER_JXL_FORMAT__ === true) && a.keep && !patchPlan?.tall && !shared &&\n    mode !== 'modular' ? frameKeeper(a.keep, shown, frames, width, height, patching, a.loops, floor.alpha) : null;",
      '');
    next = sub(next,
      '          const repair = keeper?.repair(k, round, keeper.coder ?? activeCoder);\n          if (keeper?.exact) return true;\n          if (!repair) break;',
      '          if (true) break;');
    next = sub(next, '  if (keeper?.exact) {', '  if (false) {');
    return next.replaceAll('new WeakMap()', '/* @__PURE__ */ new WeakMap()').replaceAll('new WeakSet()', '/* @__PURE__ */ new WeakSet()');
  }
  if (!/^format(\.precompiled)?$/.test(entry)) return text;
  text = foldStillNoPageRects(path, text);
  text = foldStillNoRows(path, text);
  text = foldStillUnstepped(path, text);
  return foldStillNoAnimRuntime(path, text);
}

function foldServeOnly(path, text) {
  if (path.endsWith('/framing.mjs')) {
    return sub(text, '  if (!options) return header;', '  if (true) return header;');
  }
  if (path.endsWith('/jpeg-reconstruction.mjs')) {
    let next = sub(text, "import {kernelHooks} from './kernel-hooks.mjs';", 'const kernelHooks = {};');
    return sub(next, "import {compressBrotliSteps} from './brotli-compress.mjs';", 'const compressBrotliSteps = function* () {};');
  }
  if (path.endsWith('/decode-entropy.mjs')) {
    return sub(text,
      "export function* readEntropyModelSteps(r, contexts, options = {}) {\n  return yield* journalTool('readEntropyModel')(r, contexts, options, {header: entropyHeader, code: entropyCode});\n}",
      'export function* readEntropyModelSteps() {}');
  }
  return text;
}

function foldHdrOnly(path, text) {
  if (path.endsWith('/v7/hdr.mjs')) {
    return sub(text, "    } else if (key === 'PIXASPECT') {", '    } else if (false) {');
  }
  if (path.endsWith('/v7/primitives.mjs')) {
    return sub(text, "const AS = {JXL_SIZE: 'JXL_LIMIT', JXL_INVALID: 'JXL_DECODE', JXL_FRAMING: 'JXL_INPUT', JXL_RGBA: 'JXL_INPUT', JXL_PROTOCOL: 'JXL_WORKER',\n  JXL_WORKER_LEASE: 'JXL_WORKER', JXL_THREAD_REQUIRED: 'JXL_PLATFORM', JXL_UNAVAILABLE: 'JXL_PLATFORM', JXL_QUEUE_FULL: 'JXL_MEMORY',\n  JXL_BUSY: 'JXL_INTERNAL', JXL_CODEC: 'JXL_INTERNAL', JXL_DICTIONARY: 'JXL_INTERNAL', JXL_ENCODE: 'JXL_INTERNAL',\n  JXL_GPU: 'JXL_INTERNAL', JXL_GPU_NATIVE_UNPROVEN: 'JXL_INTERNAL', JXL_INITIALIZE: 'JXL_INTERNAL',\n  JXL_MEMORY_GPU_UNPROVEN: 'JXL_INTERNAL', JXL_OPERATION: 'JXL_INTERNAL', JXL_PART: 'JXL_INTERNAL'};", "const AS = {JXL_SIZE: 'JXL_LIMIT', JXL_FRAMING: 'JXL_INPUT'};");
  }
  return text;
}

function foldResumableOnly(path, text) {
  if (process.env.JXL_TEACH !== '1' && path.endsWith('/visual-lexer-plan.mjs')) {
    let next = sub(text, "import {OPSIN_LUT, evalVisualLexerFromRgbaWasm, evalVisualLexerGuideWasm, readVisualLexerVote, visualLexerPacketShape} from './visual-lexer-core.mjs';", "import {OPSIN_LUT, evalVisualLexerFromRgbaWasm, readVisualLexerVote, visualLexerPacketShape} from './visual-lexer-core.mjs'; const evalVisualLexerGuideWasm = null;");
    return sub(next, "    guide(rgba, width, height, quality, readingIntent) {\n      const qKey = `${width}x${height}:${Math.round((readingIntent ?? (quality / 100)) * 8192)}`;\n      if (memo.guideRgba === rgba && memo.guides.has(qKey)) return memo.guides.get(qKey);\n      if (memo.guideRgba !== rgba) { memo.guideRgba = rgba; memo.guides.clear(); }\n      lexer.ran = true;\n      const g = timed('lexer-plan', () => evalVisualLexerGuideWasm(packet, rgba, width, height, readingIntent, false, quality, memo));\n      const out = {...g, trainedQuant};\n      memo.guides.set(qKey, out);\n      return out;\n    },\n", '');
  }
  if (path.endsWith('/kernels.mjs')) {
    let next = sub(text, "import {jpegKernels, capJpegKernels, releaseJpegKernels} from './jpeg-kernels.mjs';",
      'const jpegKernels = () => null, capJpegKernels = () => null, releaseJpegKernels = () => {};');
    next = sub(next, "import {WEIGHTED_BUCKET, weightedTables} from './weighted-policy.mjs';",
      'const WEIGHTED_BUCKET = [], weightedTables = () => {};');
    return next.replaceAll('new WeakMap()', '/* @__PURE__ */ new WeakMap()');
  }
  return text;
}

function foldVerifyNodeOnly(path, text) {
  if (path.endsWith('/decode-tables.mjs')) {
    return sub(text, "export {ceilLog2, float16Bits} from './bits.mjs';", "export {ceilLog2} from './bits.mjs';");
  }
  if (path.endsWith('/quantization-math.mjs')) {
    let next = sub(text,
      "  if (library) return value;\n  if (Math.abs(value / divisor) >= 65520) throw fault('JXL_INPUT', 'quantization param: overflows float16');\n  const decoded = quantParamHalfValue(float16Bits(value / divisor)) * divisor;\n  if (positive && decoded <= 0) throw fault('JXL_INPUT', 'quantization param: underflows float16');\n  return decoded;",
      "  return value;");
    next = sub(next,
      "  if ((!Array.isArray(value) && !ArrayBuffer.isView(value)) || value.length !== count)\n    throw fault('JXL_INPUT', 'quantization vector length');\n  return Array.from(value, convert);",
      "  return value.map(convert);");
    next = sub(next,
      "  if (!Array.isArray(value) || value.length !== 3)\n    throw fault('JXL_INPUT', 'quantization params: 3 vectors');\n",
      "");
    return sub(next,
      "  const count = value?.[0]?.length;\n  if (!Number.isInteger(count) || count < 1 || count > 16)\n    throw fault('JXL_INPUT', 'bands: 1-16 per channel');",
      "  const count = value[0].length;");
  }
  if (path.endsWith('/decode-strategies.mjs')) {
    return sub(text,
      "  if (!input || typeof input !== 'object' || Array.isArray(input) || ArrayBuffer.isView(input))\n    throw fault('JXL_INPUT', 'quantization table: {mode}');\n  const mode = QUANT_PARAM_MODES.indexOf(input.mode), library = mode === 0;\n  if (mode < 0) throw fault('JXL_INPUT', 'mode: library, identity, dct2, dct4, dct4x8, afv or dct');\n  if (mode > 0 && mode < 6 && width * height !== 64)\n    throw fault('JXL_INPUT', 'compact mode: 8x8 family required');\n  const source = library ? QUANT_PARAM_LIBRARY[family] : input;\n  if (!source) throw fault('JXL_INPUT', 'unknown quantization family');",
      "  const mode = QUANT_PARAM_MODES.indexOf(input.mode), library = mode === 0, source = library ? QUANT_PARAM_LIBRARY[family] : input;");
  }
  return text;
}

function foldDecodeOnly(path, text) {
  if (path.endsWith('/decode-tables.mjs')) {
    return sub(text, "export {ceilLog2, float16Bits} from './bits.mjs';", "export {ceilLog2} from './bits.mjs';");
  }
  if (path.endsWith('/quantization-math.mjs')) {
    let next = sub(text,
      "  if (library) return value;\n  if (Math.abs(value / divisor) >= 65520) throw fault('JXL_INPUT', 'quantization param: overflows float16');\n  const decoded = quantParamHalfValue(float16Bits(value / divisor)) * divisor;\n  if (positive && decoded <= 0) throw fault('JXL_INPUT', 'quantization param: underflows float16');\n  return decoded;",
      "  return value;");
    next = sub(next,
      "  if ((!Array.isArray(value) && !ArrayBuffer.isView(value)) || value.length !== count)\n    throw fault('JXL_INPUT', 'quantization vector length');\n  return Array.from(value, convert);",
      "  return value.map(convert);");
    next = sub(next,
      "  if (!Array.isArray(value) || value.length !== 3)\n    throw fault('JXL_INPUT', 'quantization params: 3 vectors');\n",
      "");
    return sub(next,
      "  const count = value?.[0]?.length;\n  if (!Number.isInteger(count) || count < 1 || count > 16)\n    throw fault('JXL_INPUT', 'bands: 1-16 per channel');",
      "  const count = value[0].length;");
  }
  if (path.endsWith('/decode-strategies.mjs')) {
    return sub(text,
      "  if (!input || typeof input !== 'object' || Array.isArray(input) || ArrayBuffer.isView(input))\n    throw fault('JXL_INPUT', 'quantization table: {mode}');\n  const mode = QUANT_PARAM_MODES.indexOf(input.mode), library = mode === 0;\n  if (mode < 0) throw fault('JXL_INPUT', 'mode: library, identity, dct2, dct4, dct4x8, afv or dct');\n  if (mode > 0 && mode < 6 && width * height !== 64)\n    throw fault('JXL_INPUT', 'compact mode: 8x8 family required');\n  const source = library ? QUANT_PARAM_LIBRARY[family] : input;\n  if (!source) throw fault('JXL_INPUT', 'unknown quantization family');",
      "  const mode = QUANT_PARAM_MODES.indexOf(input.mode), library = mode === 0, source = library ? QUANT_PARAM_LIBRARY[family] : input;");
  }
  if (path.endsWith('/brotli-read.mjs')) {
    return sub(text,
      "  return {read, owner: (typeof __RAPIER_JXL_UNSTEPPED__ !== 'undefined' && __RAPIER_JXL_UNSTEPPED__ === true) ? null : {limits: settings, start: streamStart, header: metaHeader, groups: treeGroups, reader: readerAt, trees: readTrees, part: outputPart, metaEnd, end: streamEnd, require: requireValue}};",
      "  return {read, owner: null};");
  }
  if (path.endsWith('/icc-profile.mjs')) {
    return sub(text,
      "  return {decode, owner: (typeof __RAPIER_JXL_UNSTEPPED__ !== 'undefined' && __RAPIER_JXL_UNSTEPPED__ === true) ? null : {start, part, require: requireValue}};",
      "  return {decode, owner: null};");
  }
  if (path.endsWith('/decode-entropy.mjs')) {
    return sub(text,
      "export function* readEntropyModelSteps(r, contexts, options = {}) {\n  return yield* journalTool('readEntropyModel')(r, contexts, options, {header: entropyHeader, code: entropyCode});\n}",
      "export function* readEntropyModelSteps() {}");
  }
  return text;
}

function foldTenOnlyImports(path, text) {
  if (path.endsWith('/exact-ladder.mjs')) return sub(text,
    "import {effortTenSteps, effortTenAhead} from './effort-ten.mjs';",
    'const effortTenSteps = null, effortTenAhead = null;');
  if (path.endsWith('/parallel-serve.mjs')) return sub(text,
    "import {effortTenGroup, effortTenTree} from './effort-ten.mjs';",
    'const effortTenGroup = null, effortTenTree = null;');
  if (path.endsWith('/photo-whole-search.mjs')) return sub(text,
    "import {photoEffortTenPass2Steps} from './photo-effort-ten.mjs';",
    'const photoEffortTenPass2Steps = null;');
  return text;
}

function foldBase(path, text) {
  if (path.endsWith('/photo-output.mjs')) {
    return sub(sub(text,
      'export const nativeTables = () =>',
      "export const nativeTables = (typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) ? null : () =>"),
      'export const nativeByte = (v, d) =>',
      "export const nativeByte = (typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) ? null : (v, d) =>");
  }
  if (path.endsWith('/gpu-blocks16.mjs')) {
    return sub(sub(text,
      'export async function gpuBlocks16EnergyHook(device, ds, width, height, planeBound) {',
      "export const gpuBlocks16EnergyHook = (typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) ? null : async function gpuBlocks16EnergyHook(device, ds, width, height, planeBound) {"),
      'export async function gpuBlocks16Mask(device, request, ds, core) {',
      "export const gpuBlocks16Mask = (typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) ? null : async function gpuBlocks16Mask(device, request, ds, core) {");
  }
  if (path.endsWith('/v7/intent-quality.mjs')) {
    return ['export function settleIntent('].reduce((next, name) => {
      const fn = name.slice('export function '.length);
      return sub(next, name, "export const " + fn.slice(0, -1) + " = (typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) ? null : function " + fn);
    }, text);
  }
  if (path.endsWith('/brotli-read.mjs')) {
    return sub(text,
      '  return {read, owner: {limits: settings, start: streamStart, header: metaHeader, groups: treeGroups, reader: readerAt,\n    trees: readTrees, part: outputPart, metaEnd, end: streamEnd, require: requireValue}};',
      "  return {read, owner: (typeof __RAPIER_JXL_UNSTEPPED__ !== 'undefined' && __RAPIER_JXL_UNSTEPPED__ === true) ? null : {limits: settings, start: streamStart, header: metaHeader, groups: treeGroups, reader: readerAt, trees: readTrees, part: outputPart, metaEnd, end: streamEnd, require: requireValue}};");
  }
  if (path.endsWith('/icc-profile.mjs')) {
    return sub(text,
      '  return {decode, owner: {start, part, require: requireValue}};',
      "  return {decode, owner: (typeof __RAPIER_JXL_UNSTEPPED__ !== 'undefined' && __RAPIER_JXL_UNSTEPPED__ === true) ? null : {start, part, require: requireValue}};");
  }
  if (path.endsWith('/capture-trees.mjs')) {
    let next = sub(text, 'export function* learnTreeSteps(',
      "export const learnTreeSteps = (typeof __RAPIER_JXL_UNSTEPPED__ !== 'undefined' && __RAPIER_JXL_UNSTEPPED__ === true) ? null : function* learnTreeSteps(");
    next = sub(next, 'export function* planeTreeSteps(',
      "export const planeTreeSteps = (typeof __RAPIER_JXL_UNSTEPPED__ !== 'undefined' && __RAPIER_JXL_UNSTEPPED__ === true) ? null : function* planeTreeSteps(");
    return next;
  }
  if (path.endsWith('/photo-split.mjs')) {
    let next = sub(sub(sub(sub(sub(sub(text,
      'export function* photoSplitSteps(',
      "export const photoSplitSteps = (typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) ? null : function* photoSplitSteps("),
      'export function photoSplitBands(',
      "export const photoSplitBands = (typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) ? null : function photoSplitBands("),
      'export function* splitSteps(',
      "export const splitSteps = (typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) ? null : function* splitSteps("),
      'export function* splitCandidates(',
      "export const splitCandidates = (typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) ? null : function* splitCandidates("),
      'export function encodeSplit(',
      "export const encodeSplit = (typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) ? null : function encodeSplit("),
      'export function encodeSplitCandidates(',
      "export const encodeSplitCandidates = (typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) ? null : function encodeSplitCandidates(");
    next = sub(next, 'if (plans[p].lf === 3 && !dcLf3) {',
      "if (!(typeof __RAPIER_JXL_UPLOAD__ !== 'undefined' && __RAPIER_JXL_UPLOAD__ === true) && plans[p].lf === 3 && !dcLf3) {");
    return sub(next, 'if (plan.lf === 3 && !dcLf3) {',
      "if (!(typeof __RAPIER_JXL_UPLOAD__ !== 'undefined' && __RAPIER_JXL_UPLOAD__ === true) && plan.lf === 3 && !dcLf3) {");
  }
  if (path.endsWith('/jxl/ssimulacra2.mjs')) {
    const next = sub(text,
      'function scoreOne(reference, distorted, width, height, wantMap, arithmetic, allowSparse0, extra = null) {',
      'function scoreOne(reference, distorted, width, height, _wantMap, arithmetic, allowSparse0, extra = null) { const wantMap = false;');
    const next2 = sub(next, '    if (!wantMap) {', '    if (true) {');
    return sub(next2,
      '        const result = scaleSums(refArg, b, w, h, GAUSS32, channels, keepMode, null, c, terms, scale, libjxl, false)[c];',
      '        const result = null;');
  }
  return text;
}


function foldCaptureLeanOnly(path, text) {
  if (path.endsWith("/v7/header-intent.mjs")) {
    let next = text;
    next = sub(next, "import {JxlBits, readSize} from '../jxl-size.mjs';\n", "const JxlBits = null, readSize = null;\n");
    next = sub(next, "import {BitWriter} from '../bits.mjs';\n", "const BitWriter = null;\n");
    next = sub(next, "import {JOIN, journalFact, sliceBytes} from '../step-journal.mjs';\n", "const JOIN = null, journalFact = null, sliceBytes = null;\n");
    next = sub(next, "import {profileFields, lutSamples} from '../icc-transform.mjs';\n", "const profileFields = null, lutSamples = null;\n");
    next = sub(next, "export function withRenderingIntent(bytes, intent, join) {\n  if (!intent || intent === 'relative') return bytes;\n  return bytes[0] === 0xff && bytes[1] === 0x0a ? codestream(bytes, intent, join) : boxed(bytes, intent);\n}", "export function withRenderingIntent(bytes, intent) {\n  if (!intent || intent === 'relative' || bytes[0] !== 0xff || bytes[1] !== 0x0a) return bytes;\n  const code = intent === 'perceptual' ? 0 : intent === 'saturation' ? 2 : intent === 'absolute' ? 3 : -1;\n  if (code < 0) return bytes;\n  const bit = i => (bytes[i >> 3] >> (i & 7)) & 1;\n  const read = (i, n) => { let v = 0; for (let k = 0; k < n; k++) v |= bit(i + k) << k; return v; };\n  let p = 16;\n  if (bit(p++)) { p += 5; p += 3 + (read(p, 3) ? 0 : 5); }\n  else { const SZ = [9, 13, 18, 30]; p += 2 + SZ[read(p, 2)]; const r = read(p, 3); p += 3; if (!r) p += 2 + SZ[read(p, 2)]; }\n  p += 6; p += (read(p, 2) ? 3 : 2) + 1;\n  let wPos = p, midBits = 0, midLen = 0, oldEnd = 0;\n  if (bit(p)) { oldEnd = p + 1; midBits = 0x5c50; midLen = 15; }\n  else {\n    const cs = read(p + 2, 2), psel = cs === 1 ? -1 : read(p + 6, 2), ip = p + (cs === 1 ? 13 : psel < 2 ? 15 : 19), isel = read(ip, 2);\n    if ((isel < 2 ? isel : 2 + read(ip + 2, 4)) === code) return bytes;\n    oldEnd = ip + (isel < 2 ? 2 : 6); wPos = ip;\n  }\n  const oldByteEnd = (oldEnd + 10) >> 3, iBits = code < 2 ? code : 2 | ((code - 2) << 2), iLen = code < 2 ? 2 : 6;\n  const newByteEnd = (wPos + midLen + iLen + 10) >> 3, out = new Uint8Array(newByteEnd + bytes.length - oldByteEnd);\n  const put = (pos, val, len) => { for (let k = 0; k < len; k++) if ((val >> k) & 1) out[(pos + k) >> 3] |= 1 << ((pos + k) & 7); };\n  out.set(bytes.subarray(0, wPos >> 3));\n  for (let i = (wPos >> 3) << 3; i < wPos; i++) if (bit(i)) out[i >> 3] |= 1 << (i & 7);\n  if (midLen) { put(wPos, midBits, midLen); wPos += midLen; }\n  put(wPos, iBits, iLen); put(wPos + iLen, 4, 3);\n  out.set(bytes.subarray(oldByteEnd), newByteEnd);\n  return out;\n}");
    return next;
  }
  if (path.endsWith("/capture-codec.mjs")) {
    let next = text;
    next = sub(next, "const screens860 = () => !((typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true) && globalThis.__RAPIER_JXL_SCREENS_860__ === false);\n", "");
    next = subAll(next, "screens860()", "false");
    next = sub(next, "import {leaf, split, writeTree, writeModularHeader as generalModular, setUiTinyTree} from './modular.mjs';", "import {leaf, split, writeTree, writeModularHeader as generalModular} from './modular.mjs'; const setUiTinyTree = () => {};");
    next = sub(next, "import {buildCode, compactCode, prefixCodeBits, hybridToken, uintConfig, writeHistograms, smallCoding, setSmallCoding, jobSmall} from './prefix.mjs';", "import {buildCode, hybridToken, uintConfig, writeHistograms, setSmallCoding, jobSmall} from './prefix.mjs'; const compactCode = null, prefixCodeBits = null, smallCoding = () => false;");
    next = sub(next, "const SKIP_UI8 = Symbol('skip ui8');", "const SKIP_UI8 = /* @__PURE__ */ Symbol('skip ui8');");
    next = sub(next, "  if (false && L.ui860 && L.common === undefined && opt && L.autoCommon8 && n <= 2048) commonCut = 8;\n", "");
    next = sub(next, "  const opt = useOptLz ? optLzParse(values, stride, origin, w, h, minimum) : null;\n  const {count, value: pieceValue, distance: pieceDistance, context: pieceContext} = opt ?? (kind === 'rows'", "  const {count, value: pieceValue, distance: pieceDistance, context: pieceContext} = (kind === 'rows'");
    next = sub(next, "  const model = {kind, tree, leaves, classes, width: w, height: h, stride, origin, plane, minimum, count, pieceValue, pieceDistance, pieceContext,\n    ...(opt && {optMatches: opt.matches, optPlane: opt.compact})};", "  const model = {kind, tree, leaves, classes, width: w, height: h, stride, origin, plane, minimum, count, pieceValue, pieceDistance, pieceContext};");
    next = sub(next, "if (kind === 'index' && searched && !opt)", "if (kind === 'index' && searched)");
    next = sub(next, "    for (const p of (false && L.ui860 ? (channels === 1 ? [1, 0] : [1, 5, 2, 0]) : [5, 1, 2, 0])) {", "    for (const p of [5, 1, 2, 0]) {");
    next = sub(next, "    const k = keyMode === 'morton' ? mortonKey(c) : (keyMode === 'luma' || keyMode === 'lumaDesc' || keyMode === 'ycocg') ? lumaKey(c) : rgbaKey(c);", "    const k = keyMode === 'morton' ? mortonKey(c) : keyMode === 'luma' ? lumaKey(c) : rgbaKey(c);");
    next = sub(next, "  if (keyMode === 'lumaDesc') keys.reverse();\n", "");
    next = sub(next, "  } else if ((keyMode === 'ycocg' || keyMode === 'octaveYcocg') && order.length >= 3 && order.length <= 256) {", "  } else if (false) {");
    next = sub(next, "    ...(snap.optMatches && {optMatches: snap.optMatches, optPlane: snap.optPlane}),\n", "");
    next = sub(next, "  const deltaOnly = Boolean(L.delta && (!false || L.delta.common || L.delta.minCopy));\n  const tinyOpt = false && Boolean(L.ui860) && Boolean(L.optLz) && (L.common === undefined || L.common === 8) && baseSnap.width * baseSnap.height <= 1024 && n <= 256;\n  const orderSpecs = tinyOpt\n    ? (palShape.colour === 1\n        ? [[stdCut, 'lumaDesc'], [8, 'lumaDesc'], [stdCut, 'walk'], [Infinity, 'walk']]\n        : [[1, 'octaveYcocg'], [2, 'octaveYcocg'], [8, 'ycocg'], [stdCut, 'walk']])\n    : deltaOnly\n      ? [[stdCut, 'walk'], [scaledCut, 'morton']]\n      : [[stdCut, 'rgba'], [stdCut, 'walk'], [scaledCut, 'walk'], [scaledCut, 'morton'], ...(!deltaOnly && n <= 256 ? [[Infinity, 'walk'], [Infinity, 'luma'], [1 << 30, 'rgba']] : [])];", "  const orderSpecs = [[stdCut, 'rgba'], [stdCut, 'walk'], [scaledCut, 'walk'], [scaledCut, 'morton']];\n  if (n <= 256) orderSpecs.push([Infinity, 'walk'], [Infinity, 'luma'], [1 << 30, 'rgba']);");
    next = sub(next, "  const tinyRgb = tinyOpt && palShape.colour === 3 && !palShape.alpha;\n  const buildYccMeta = sortedCols => {\n    const mCols = sortedCols.length, rP = new Int16Array(mCols), gP = new Int16Array(mCols), bP = new Int16Array(mCols);\n    for (let i = 0; i < mCols; i++) { const c = sortedCols[i]; rP[i] = c & 255; gP[i] = c >>> 8 & 255; bP[i] = c >>> 16 & 255; }\n    const tr = forwardRct([rP, gP, bP], 6), rPl = new Int32Array(mCols * 3);\n    for (let ch = 0; ch < 3; ch++) rPl.set(tr[ch], ch * mCols);\n    return {plane: rPl, width: mCols, height: 3, transform: {type: 'palette', beginC: 0, numC: 3, nbColors: mCols}};\n  };\n  const out = [];\n  for (let oi = 0; oi < orders.length; oi++) {\n    const {ord, smoothAll} = orders[oi], meta = paletteMeta(ord.sorted, palShape);\n    const r1 = compactRowsModel(meta, 1, scratch.minimum, true);\n    const r2 = palShape.channels > 1 ? compactRowsModel(meta, 2, scratch.minimum, true) : null;\n    const makeOneIdx = maxD => {\n      const idx = cloneSnap(scratch), oneTree = leaf(0);\n      oneTree.local = 0; idx.tree = oneTree; idx.leaves = [oneTree]; idx.classes = 1;\n      captureLiterals([idx], n, ord.remap);\n      if (idx.optMatches) optLzContextReParse(idx, ord.remap, ord.totalCount, maxD);\n      return {...idx, group: true};\n    };\n    const idxVariants = tinyOpt && oi < 3 && scratch.optMatches ? [makeOneIdx(0), makeOneIdx(4), makeOneIdx(2)] : [makeOneIdx(0)];\n    for (const oneIdx of idxVariants) {\n      out.push({transforms: [meta.transform], models: [r1, oneIdx]});\n      if (r2 && !tinyRgb) out.push({transforms: [meta.transform], models: [r2, oneIdx]});\n      if (tinyRgb) {", "  const out = [];\n  for (let oi = 0; oi < orders.length; oi++) {\n    const {ord, smoothAll} = orders[oi], meta = paletteMeta(ord.sorted, palShape);\n    const r1 = compactRowsModel(meta, 1, scratch.minimum, true);\n    const r2 = palShape.channels > 1 ? compactRowsModel(meta, 2, scratch.minimum, true) : null;\n    const oneIdx = cloneSnap(scratch), oneTree = leaf(0);\n    oneTree.local = 0; oneIdx.tree = oneTree; oneIdx.leaves = [oneTree]; oneIdx.classes = 1;\n    captureLiterals([oneIdx], n, ord.remap);\n    out.push({transforms: [meta.transform], models: [r1, {...oneIdx, group: true}]});\n    if (r2) out.push({transforms: [meta.transform], models: [r2, {...oneIdx, group: true}]});\n    if (false) {\n      if (false) {");
    next = sub(next, "        if (lrnIdx.optMatches) optLzContextReParse(lrnIdx, ord.remap, ord.totalCount, 0);\n", "");
    next = sub(next, "if (opt && m.optMatches)", "if (false)");
    next = sub(next, ", ...(indexModels[0].optMatches && {optMatches: indexModels[0].optMatches, optPlane: indexModels[0].optPlane})", "");
    next = sub(next, "        let bestSec = stream({transforms: [palette.meta.transform], models: [palette.model, indexModels[0], ...alphaModels ?? []]}, planned), bestYccCand = null;", "        let bestSec = stream({transforms: [palette.meta.transform], models: [palette.model, indexModels[0], ...alphaModels ?? []]}, planned);");
    next = sub(next, "            if (sec.length < bestSec.length) { bestSec = sec; if (cand.sortedCols) bestYccCand = cand; }\n            else if (cand.sortedCols && !bestYccCand && sec.length <= bestSec.length + 1) bestYccCand = cand;", "            if (sec.length < bestSec.length) bestSec = sec;");
    next = sub(next, "          if (bestYccCand && L.ui860 && width * height <= 1024) {", "          if (false) {");
    next = sub(next, "capturePeel(source, imageWidth, imageHeight, leastShare, L.glyph, Boolean(L.ui860))", "capturePeel(source, imageWidth, imageHeight, leastShare, L.glyph)");
    next = sub(next, "  const header = new BitWriter(128), atlasScan = patches.photoPeel ? null : yield* unit('atlas-scan', () => scanOf(patches.atlas, patches.width, 0, 0, patches.width, patches.height, PALETTE_LIMIT));", "  const header = new BitWriter(128), atlasScan = yield* unit('atlas-scan', () => scanOf(patches.atlas, patches.width, 0, 0, patches.width, patches.height, PALETTE_LIMIT));");
    next = sub(next, "  const ui = false && losslessScreens() && coding.exactUi && !coding.customLevel && !coding.level.combine;\n  const fastFlag = coding.pixels > 131072;\n  const e7Opt = ui ? {...coding.level, ui860: true, optLz: true, optFast: fastFlag, autoCommon8: coding.pixels >= 200000, optChain: fastFlag ? 12 : 64, also: undefined, combine: false} : null;\n  const e8Delta = ui ? {...coding.level, ui860: true, common: 8, optLz: true, optFast: false, optChain: fastFlag ? 24 : 64, also: undefined, combine: false, delta: {common: 8, optLz: true}} : null;", "  const ui = false, e7Opt = null, e8Delta = null;");
    for (const prop of ['also', 'combine', 'morton', 'channels', 'indexPredict', 'learnRcts', 'signs', 'trees', 'treeContexts', 'gpu', 'textDelta', 'gradient', 'ans', 'optLz', 'ui860', 'optFast', 'autoCommon8'])
      next = next.replace(new RegExp('\\bL\\.' + prop + '\\b', 'g'), 'false');
    for (const prop of ['delta', 'minCopy', 'glyph', 'common', 'learn', 'optChain'])
      next = next.replace(new RegExp('\\bL\\.' + prop + '\\b', 'g'), '(void 0)');
    next = sub(next, "export const CAPTURE_TOOLS = Symbol('capture tools');", "export const CAPTURE_TOOLS = /* @__PURE__ */ Symbol('capture tools');");
    next = sub(next, "export const CAPTURE_BASE = Symbol('capture base layer');", "export const CAPTURE_BASE = /* @__PURE__ */ Symbol('capture base layer');");
    next = sub(next, "export const CAPTURE_PATCHES = Symbol('capture patches');", "export const CAPTURE_PATCHES = /* @__PURE__ */ Symbol('capture patches');");
    next = sub(next, "const CAPTURE_PATCH_SLOT = Symbol('capture patch slot');", "const CAPTURE_PATCH_SLOT = /* @__PURE__ */ Symbol('capture patch slot');");
    next = sub(next, "export const CAPTURE_LEVEL = Symbol('capture level');", "export const CAPTURE_LEVEL = /* @__PURE__ */ Symbol('capture level');");
    next = sub(next, "const writeCodecChannels = (out, models, trace) => {\n  setUiTinyTree(Boolean(false));\n  try {\n    return writeChannels(out, models, trace, (typeof __RAPIER_JXL_CAPTURE_LEAN__ === 'undefined' || !__RAPIER_JXL_CAPTURE_LEAN__) && false && !(false && false && models.reduce((sum, m) => sum + m.count, 0) <= 512) ? tools.ans : null);\n  } finally { setUiTinyTree(false); }\n};", "const writeCodecChannels = (out, models) => writeChannels(out, models);");
    next = sub(next, "export function admitCapture(data, width, height, options) {\n  if (options === null || typeof options !== 'object' || Array.isArray(options)) throw fault('JXL_INPUT', 'capture options: object');\n  const maxError = options.maxError ?? 0;\n  if (!Number.isInteger(maxError) || maxError < 0 || maxError > 8)\n    throw fault('JXL_INPUT', 'maxError: integer 0-8');\n  const tools = options[CAPTURE_TOOLS] ?? CAPTURE_TOOLS_LEAN, effort = options.effort ?? DEFAULT_EFFORT;\n  if (!Number.isInteger(effort) || effort < 1 || effort > 9) throw fault('JXL_INPUT', `effort: integer 1-9, default ${DEFAULT_EFFORT}`);\n  const baseLevel = options[CAPTURE_LEVEL] ?? LEVELS[effort];\n  const ansOverride = (typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true) && !(typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__ === true) && options.ans === true;\n  const level = ansOverride && !baseLevel.ans ? (baseLevel === L3 ? l3Ans() : {...baseLevel, ans: true, needs: baseLevel.needs.includes('ans') ? baseLevel.needs : [...baseLevel.needs, 'ans']}) : baseLevel;\n  if (effort > tools.top || level.needs.some(tool => !tools[tool]))\n    throw fault('JXL_UNSUPPORTED', `effort ${effort}: use ${tools.next}; available 1-${tools.top}`);\n  const {colorSpace} = admitOptions({colorSpace: options.colorSpace});\n  if (((typeof __RAPIER_JXL_CAPTURE_PHOTO__ === 'undefined' || !__RAPIER_JXL_CAPTURE_PHOTO__) && !(typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__ === true)) && isRows(data)) {\n    // A row source (captureRowFacts): its own width and height, rows read as the coder needs them.\n    admitSize(width, height);\n    if (data.width !== width || data.height !== height) throw fault('JXL_INPUT', 'row source: picture dimensions');\n  } else {\n    admitPixels(data, width, height);\n    if (!(data instanceof Uint8Array || data instanceof Uint8ClampedArray)) throw fault('JXL_INPUT', 'data: Uint8Array/Uint8ClampedArray RGBA8');\n  }\n  // `base`: a colour header even for a grey page (the photographs' frames need three channels); `oneFrame`: every\n  // public effort and every base keeps one rendered body, with no crop, bands, columns or regions. `reference`:\n  // capture-photo.mjs's base, saved as reference 1 under the photographs' frames.\n  const base = options[CAPTURE_BASE];\n  // `legacy` (efforts 7 to 9's captures, effort-job.mjs): the small-picture candidates and pricing stay off, as before.\n  // The small-picture coding is for the captures that ask for it (`small`, or inside one) on pictures up to SMALL_FLOOR pixels: a page's\n  // groups cost 1.6x to 1.9x the time for 0.5% of the bytes. Every other capture keeps its earlier bytes.\n  const exactUi = false && !(typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__ === true) &&\n    !(typeof __RAPIER_JXL_UPLOAD__ !== 'undefined' && __RAPIER_JXL_UPLOAD__ === true) &&\n    maxError === 0 && (effort === 7 || effort === 8) && !options[CAPTURE_LEVEL] && !base &&\n    (data instanceof Uint8Array || data instanceof Uint8ClampedArray) && sharedFlatSamples(data, width, height) >= 64;\n  const legacy = !((options.small === true || smallActive || jobSmall()) && width * height <= SMALL_FLOOR && effort <= 4);\n  setSmallCoding(!legacy);\n  const screenFlat = screenFlatShortCircuit() && (data instanceof Uint8Array || data instanceof Uint8ClampedArray) && (screenLike(data, width, height) || Math.min(width, height) < 32);\n  return {colorSpace, coding: {legacy, exactUi, customLevel: Boolean(options[CAPTURE_LEVEL]), screenFlat, maxError, onPredictor: typeof __RAPIER_JXL_PROBES__ === 'undefined' ? options[CAPTURE_PREDICTOR_PROBE] : null, base: base === true || base === 'reference',\n    oneFrame: !!base || level.oneFrame === true, reference: base === 'reference', timing: typeof __RAPIER_JXL_PROBES__ === 'undefined' ? options[CAPTURE_TIMING] : null, trace: typeof __RAPIER_JXL_PROBES__ === 'undefined' ? options[CAPTURE_TRACE] : null, effort, level, tools, sizes: options[CAPTURE_SIZES], ...(ansOverride && {ans: true}),\n    gpu: !(typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__ === true) && !(typeof __RAPIER_JXL_UPLOAD__ !== 'undefined' && __RAPIER_JXL_UPLOAD__ === true) && !(typeof __RAPIER_JXL_NO_GPU__ !== 'undefined' && __RAPIER_JXL_NO_GPU__ === true) && options[CAPTURE_GPU] === true && level.gpu && tools.gpu ? {pixels: null, map: new Map()} : null, helpers: options[CAPTURE_HELPERS] === true,\n    patches: [false, 'one', 'peel'].includes(options[CAPTURE_PATCHES]) ? options[CAPTURE_PATCHES] : undefined,\n    // capture-photo.mjs's base already holds slot 1, so its atlas keeps slot 2.\n    patchSlot: options[CAPTURE_PATCH_SLOT] === 1 && base !== 'reference' ? 1 : undefined}};\n}", "export function admitCapture(_data, width, height, options) {\n  const maxError = options.maxError ?? 0, effort = options.effort ?? DEFAULT_EFFORT, level = LEVELS[effort], colorSpace = options.colorSpace ?? 'srgb';\n  const legacy = !(options.small === true && width * height <= SMALL_FLOOR && effort <= 4);\n  setSmallCoding(!legacy);\n  return {colorSpace, coding: {legacy, maxError, effort, level, tools: CAPTURE_TOOLS_LEAN, gpu: null, helpers: options[CAPTURE_HELPERS] === true}};\n}");
    next = sub(next, "function* captureFileSteps(data, width, height, options) {\n  idle();\n  const {colorSpace, coding} = admitCapture(data, width, height, options);\n  if (hasMemo(data) && coding.maxError === 0 && !options[CAPTURE_BASE] && !options[CAPTURE_FLOOR] && !(options[CAPTURE_LIMIT] > 0) && !options[CAPTURE_LEVEL] && options[CAPTURE_PATCHES] === undefined && options[CAPTURE_PATCH_SLOT] === undefined && !coding.gpu && !coding.helpers && !coding.timing && !coding.trace && !coding.onPredictor) {\n    const space = spaceKey(colorSpace);\n    if (space !== null) {\n      const memoKey = `cap-exact:${width}x${height}:${space}:${coding.effort}:${!coding.legacy}:${coding.tools === CAPTURE_TOOLS_LEAN ? 0 : 1}:${false ? 1 : 0}${losslessE3() ? ':' + (coding.ans ? 1 : 0) : ''}`;\n      const hit = getMemo(data, memoKey);\n      // admitCapture set the small-picture coding for this capture: a stored answer restores it, as a coded one does.\n      if (hit) { setSmallCoding(smallActive); if (coding.sizes && hit.three !== undefined) coding.sizes.three = hit.three; return hit.bytes; }\n      requireCaptureKernels();\n      const runCoding = coding.sizes ? coding : {...coding, sizes: {}};\n      if (typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__ === true) {\n        const bytes = yield* smallestSteps({...runCoding, pixels: width * height}, c => captureSteps(data, width, height, colorSpace, c), true);\n        if (bytes) setMemo(data, memoKey, {bytes, three: runCoding.sizes.three});\n        return bytes;\n      }\n      shapeFloor = options[CAPTURE_FLOOR] ?? null;\n      const heldSmall = smallActive; smallActive = !coding.legacy;\n      try {\n        const bytes = yield* smallestSteps({...runCoding, pixels: width * height}, c => captureSteps(data, width, height, colorSpace, c), true);\n        if (bytes) setMemo(data, memoKey, {bytes, three: runCoding.sizes.three});\n        return bytes;\n      } finally { shapeFloor = null; smallActive = heldSmall; setSmallCoding(heldSmall); }\n    }\n  }\n  requireCaptureKernels();\n  if (typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__ === true) return yield* smallestSteps({...coding, pixels: width * height}, c => captureSteps(data, width, height, colorSpace, c), true);\n  shapeFloor = options[CAPTURE_FLOOR] ?? null;\n  const heldSmall = smallActive; smallActive = !coding.legacy;\n  const outer = ceiling, limit = options[CAPTURE_LIMIT];\n  if (limit > 0) ceiling = limit - 1;\n  try {\n    const steps = smallestSteps({...coding, pixels: width * height}, c => captureSteps(data, width, height, colorSpace, c), true);\n    return limit > 0 ? yield* within(steps) : yield* steps;\n  } finally { shapeFloor = null; ceiling = outer; smallActive = heldSmall; setSmallCoding(heldSmall); }\n}", "function* captureFileSteps(data, width, height, options) {\n  idle();\n  const {colorSpace, coding} = admitCapture(data, width, height, options);\n  if (hasMemo(data) && coding.maxError === 0 && !coding.helpers) {\n    const memoKey = `cap-exact:${width}x${height}:${colorSpace}:${coding.effort}:${!coding.legacy}:0`;\n    const hit = getMemo(data, memoKey);\n    if (hit) { setSmallCoding(false); return hit; }\n    requireCaptureKernels();\n    const bytes = yield* smallestSteps({...coding, pixels: width * height}, c => captureSteps(data, width, height, colorSpace, c), true);\n    if (bytes) setMemo(data, memoKey, bytes);\n    return bytes;\n  }\n  requireCaptureKernels();\n  return yield* smallestSteps({...coding, pixels: width * height}, c => captureSteps(data, width, height, colorSpace, c), true);\n}");
    next = sub(next, "export function* encodeCaptureSteps(data, width, height, options = {}) {\n  if (false && !(typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__ === true) &&\n      !(typeof __RAPIER_JXL_UPLOAD__ !== 'undefined' && __RAPIER_JXL_UPLOAD__ === true) &&\n      options?.effort === 9 && (options.maxError ?? 0) === 0 && !options[CAPTURE_LEVEL] && !options[CAPTURE_BASE] && !options[SKIP_UI8] &&\n      (data instanceof Uint8Array || data instanceof Uint8ClampedArray) && sharedFlatSamples(data, width, height) >= 64) {\n    const own9 = yield* scaledSteps(encodeCaptureSteps(data, width, height, {...options, [SKIP_UI8]: true}), 0, 0.85);\n    const ui8 = yield* scaledSteps(captureFileSteps(data, width, height, {...options, effort: 8, [CAPTURE_SIZES]: undefined}), 0.85, 0.15);\n    return ui8 && (!own9 || ui8.length < own9.length) ? ui8 : own9;\n  }\n  // A public small capture keeps effort 4's coding at every higher effort. The requested effort wins a size tie.\n  // Each candidate reads the same pixels and bound. Its own generator owns the predictor, limit and exact mark.\n  if (options?.small === true && width * height <= SMALL_FLOOR && !options[CAPTURE_LEVEL] && !options[CAPTURE_BASE]) {\n    if (options.effort > 4) {\n      const own = yield* scaledSteps(captureFileSteps(data, width, height, options), 0, 0.5);\n      const fastSmall = screenFlatShortCircuit() && (data instanceof Uint8Array || data instanceof Uint8ClampedArray) && (screenLike(data, width, height) || Math.min(width, height) < 32);\n      const low = yield* scaledSteps(smallFourSteps(data, width, height, fastSmall ? {...options, effort: 4, ans: false, [CAPTURE_LEVEL]: {...L4, floor: false}} : screenFlatShortCircuit() ? {...options, effort: 4, ans: false} : {...options, effort: 4}), 0.5, 0.5);\n      return low && (!own || low.length < own.length) ? low : own;\n    }\n    if (options.effort === 4) return yield* smallFourSteps(data, width, height, options);\n  }\n  return yield* captureFileSteps(data, width, height, options);\n}", "export function* encodeCaptureSteps(data, width, height, options = {}) {\n  if (options?.small === true && width * height <= SMALL_FLOOR && options.effort > 4) {\n    const own = yield* scaledSteps(captureFileSteps(data, width, height, options), 0, 0.5);\n    const low = yield* scaledSteps(captureFileSteps(data, width, height, {...options, effort: 4}), 0.5, 0.5);\n    return low && (!own || low.length < own.length) ? low : own;\n  }\n  return yield* captureFileSteps(data, width, height, options);\n}");
    next = sub(next, "function shapeOf(keys, margin = keys[0], rgb = false, width = keys.length, height = 1, stride = width, origin = 0) {\n  const floor = !(typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__ === true) ? shapeFloor : null;\n  let grey = !rgb && !(floor?.colour >= 3) && !((margin ^ margin >>> 8) & 0xffff);\n  let opaque = !floor?.alpha && margin >>> 24 === 255;\n  if (grey || opaque) ({grey, opaque} = captureRgbaShape(keys, width, height, stride, origin, grey, opaque));\n  return shapeFrom(grey, opaque);\n}", "function shapeOf(keys) {\n  const m = keys[0];\n  let grey = !((m ^ m >>> 8) & 0xffff), opaque = m >>> 24 === 255;\n  if (grey || opaque) ({grey, opaque} = captureRgbaShape(keys, keys.length, 1, keys.length, 0, grey, opaque));\n  const colour = grey ? 1 : 3;\n  return {colour, alpha: !opaque, channels: colour + (opaque ? 0 : 1)};\n}");
    next = sub(next, "    const one = fits(assembleCodestream(header, sections, 5, journaling() && !layout.single ? journalJoin : null));", "    const one = fits(assembleCodestream(header, sections));");
    next = sub(next, "const patchLeast = (effort, pixels = Infinity) => pixels <= 131072 ? 0.005 : effort <= 3 ? 0.03 : effort <= 5 ? 0.01 : 0.005;", "const patchLeast = (effort, pixels) => pixels <= 131072 ? 0.005 : effort <= 3 ? 0.03 : 0.01;");
    next = sub(next, "  const past = peeled && !peeled.scan && coding.effort <= 5;", "  const past = peeled && !peeled.scan;");
    next = sub(next, "function capturePaletteChoice(colours, area, base, channels, repeated) {\n  if (!colours || !(typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__ === true) && channels && colours > 1) return 'channels';\n  if (base !== true && area <= SMALL_PICTURE && colours > 512 && colours * 32 <= area) {", "function capturePaletteChoice(colours, area, _base, _channels, repeated) {\n  if (!colours) return 'channels';\n  if (area <= SMALL_PICTURE && colours > 512 && colours * 32 <= area) {");
    next = sub(next, "  return {levels, own: levels.indexOf(coding.level)};", "  return {levels};");
    next = sub(next, "  stepCache = {patches: new Map(), cardPeel: new Map(), onePalette: new Map(), scans: new Map(), wideCopies: new Map(), ...((!(typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__ === true) && !(typeof __RAPIER_JXL_UPLOAD__ !== 'undefined' && __RAPIER_JXL_UPLOAD__ === true) && !(typeof __RAPIER_JXL_JPEG__ !== 'undefined' && __RAPIER_JXL_JPEG__ === true)) && {optMatches: new Map()})};", "  stepCache = {patches: new Map(), onePalette: new Map(), scans: new Map(), wideCopies: new Map()};");
    next = sub(next, "    const {levels, own} = captureCandidateLevels(coding);\n    const span = 1 / (levels.length + (coding.level.combine ? 1 : 0)) / (exactToo ? 2 : 1), sizes = [];", "    const {levels} = captureCandidateLevels(coding), span = 1 / levels.length / (exactToo ? 2 : 1);");
    next = sub(next, "      const both = levels[i].smallBoth && coding.pixels <= SMALL_FLOOR ? {...levels[i], weighted: 'both'} : levels[i];\n      const level = coding.maxError > 0 && both.treeContexts ? {...both, treeContexts: false} : both;\n      const uiSmall = Boolean(level.ui860) && coding.pixels <= SMALL_FLOOR;\n      const candidate = {...coding, legacy: uiSmall ? false : coding.legacy, level, stepped: false, oneFrame: coding.base === true || level.oneFrame === true}, start = exactToo ? 2 * i * span : i * span;\n      const prevSmall = smallCoding();\n      if (uiSmall) setSmallCoding(true);\n      L = level; tools = coding.tools; setStreamLevel(L);\n      let bytes, kept;\n      try {\n        // A stage per candidate file: a resume answers a written candidate without writing it again (its stepped flag too).\n        const written = yield* stage('candidate', function* () {\n          const file = yield* scaledSteps(guarded(run(candidate)), start, span);\n          return {file, stepped: candidate.stepped};\n        });\n        candidate.stepped = written.stepped;\n        bytes = answer(written.file); kept = !candidate.stepped;\n        if (exactToo && candidate.stepped) {\n          L = levels[i]; setStreamLevel(L);\n          try {\n            const exact = answer(yield* stage('exact', () => scaledSteps(guarded(run({...candidate, level: levels[i], maxError: 0})), start + span, span)));\n            if (exact.length <= bytes.length) { bytes = exact; kept = true; }\n          } finally { L = level; setStreamLevel(L); }\n        }\n      } finally { if (uiSmall) setSmallCoding(prevSmall); }", "      const level = levels[i].smallBoth && coding.pixels <= SMALL_FLOOR ? {...levels[i], weighted: 'both'} : levels[i];\n      const candidate = {...coding, level, stepped: false}, start = exactToo ? 2 * i * span : i * span;\n      L = level; tools = coding.tools; setStreamLevel(L);\n      const written = yield* stage('candidate', function* () {\n        const file = yield* scaledSteps(guarded(run(candidate)), start, span);\n        return {file, stepped: candidate.stepped};\n      });\n      candidate.stepped = written.stepped;\n      let bytes = answer(written.file), kept = !candidate.stepped;\n      if (exactToo && candidate.stepped) {\n        L = levels[i]; setStreamLevel(L);\n        try {\n          const exact = answer(yield* stage('exact', () => scaledSteps(guarded(run({...candidate, level: levels[i], maxError: 0})), start + span, span)));\n          if (exact.length <= bytes.length) { bytes = exact; kept = true; }\n        } finally { L = level; setStreamLevel(L); }\n      }");
    next = sub(next, "      sizes[i] = bytes.length;\n", "");
    next = sub(next, "      if (coding.sizes && (levels[i] === L3 || levels[i] === L3_ANS || levels[i] === L3_ANS_E3)) coding.sizes.three = coding.pixels <= SMALL_FLOOR ? best.length : bytes.length;\n", "");
    next = sub(next, "if (!outer) { if (holds) owed = coding.tools; else letGo(coding.tools); }", "if (!outer) letGo();");
    next = subAll(next, "screenFlatShortCircuit()", "false");
    next = sub(next, "import {screenLike, sharedFlatSamples, screenFlatShortCircuit, screenCardPeel} from './screen-samples.mjs';\n", "const screenLike = null, sharedFlatSamples = null, screenFlatShortCircuit = () => false, screenCardPeel = () => false;\n");
    next = sub(next, "captureHeld(captureBusy);\n", "");
    next = sub(next, "export function useCaptureSteer(fn) { steerNine = fn; }", "export const useCaptureSteer = null;");
    next = subAll(next, "L.learnedNine", "false");
    next = subAll(next, "L.forceLargeDim", "false");
    next = subAll(next, "L.groupTasks", "false");
    next = subAll(next, "L.learnOnly", "false");
    next = subAll(next, "L.noRuns", "false");
    next = subAll(next, "L.deviceTrees", "false");
    next = subAll(next, "L.combined", "false");
    next = next.replace(/\bcoding\.(base|reference)\b/g, 'false')
      .replace(/\bcoding\.(patches|patchSlot)\b/g, '(void 0)')
      .replace(/\bcoding\.(trace|onPredictor|timing)\b/g, 'null')
      .replace(/\bcoding\.oneFrame\b/g, 'true');
    next = sub(next, "const activeSmallPalette = (coding = null) => (!false || !coding || L === coding.level || Boolean(false)) && !false && (!(void 0) || Boolean((void 0).common || (void 0).minCopy || (false && (void 0).optLz)));", "const activeSmallPalette = () => true;");
    next = sub(next, "const activeSmallChannels = (coding = null) => !(false && coding?.screenFlat) && (!L.patches || L === L3 || Boolean(false && !(void 0) && !false));", "const activeSmallChannels = () => !L.patches || L === L3;");
    next = sub(next, "export function captureGroupBytes(pixels, stride, {x, y, width, height}, level, shape, kit = CAPTURE_TOOLS_LEAN) {\n  requireCaptureKernels();\n  const outerLevel = L, outerTools = tools, coding = {maxError: 0};\n  L = level; tools = kit; setStreamLevel(L);\n  try { return groupSections(groupSection(width, height, coding), pixels, stride, x, y, width, height, shape, coding); }\n  finally { L = outerLevel; tools = outerTools; setStreamLevel(L); if (!stepping) letGo(kit); }\n}", "export function captureGroupBytes(pixels, stride, {x, y, width, height}, level, shape) {\n  requireCaptureKernels();\n  const outerLevel = L, coding = {maxError: 0};\n  L = level; setStreamLevel(L);\n  try { return groupSections(groupSection(width, height, coding), pixels, stride, x, y, width, height, shape, coding); }\n  finally { L = outerLevel; setStreamLevel(L); if (!stepping) letGo(); }\n}");
    return next;
  }
  if (path.endsWith("/capture-patches.mjs")) {
    let next = text;
    next = sub(next, "const screens860 = () => !((typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true) && globalThis.__RAPIER_JXL_SCREENS_860__ === false);\n", "");
    next = subAll(next, "screens860()", "false");
    next = sub(next, "  const doPhoto = false && allowPhotoPeel, largeMarks = [];\n  for (let i = 0; i < found.marks.length; i += 6) {\n    const mark = {x: found.marks[i], y: found.marks[i + 1], w: found.marks[i + 2], h: found.marks[i + 3],\n      start: found.marks[i + 4], end: found.marks[i + 5]}, extracted = kernels.cells(keys, width, mark, runs);\n    if (extracted) { marks.push(mark); inked += extracted.pixels; add(first, extracted.cells, mark.w, mark.h, [mark.x, mark.y]); }\n    else if (doPhoto && mark.w * mark.h >= 256 && mark.w * mark.h * 8 <= n) largeMarks.push(mark);\n  }\n  if (!doPhoto && (!marks.length || inked < least * n)) return null;\n  buckets = new Map();\n  if (first.length) {\n    const templates = first.filter(g => g.w <= glyph && g.inkCount >= MIN_GLYPH_INK).sort((a, b) => b.inkCount - a.inkCount);\n    for (const t of templates) t.ink = kernels.info(t.cells, t.w, t.h, true).ink;\n    kernels.templates(templates);\n    const moved = (positions, dx, dy) => positions.map((v, i) => v + (i & 1 ? dy : dx));\n    for (const g of first) {\n      if (g.w <= glyph) { add(groups, g.cells, g.w, g.h, g.positions, g); continue; }\n      const factored = kernels.factor(g);\n      for (let i = 0; i < factored.matches.length; i += 3) {\n        const t = templates[factored.matches[i]];\n        add(groups, t.cells, t.w, t.h, moved(g.positions, factored.matches[i + 1], factored.matches[i + 2]), t);\n      }\n      if (factored.cells) add(groups, factored.cells, factored.width, factored.height, moved(g.positions, factored.x, factored.y));\n    }\n    kernels.contain(groups);\n  }\n  let glyphPlacements = 0;\n  for (const g of groups) glyphPlacements += g.positions.length >> 1;\n  const replaced = [], bgKey = bg0 >>> 0;\n  if (doPhoto && largeMarks.length && (!marks.length || inked < Math.max(least, 0.015) * n) && glyphPlacements <= groups.length + 3) {", "  for (let i = 0; i < found.marks.length; i += 6) {\n    const mark = {x: found.marks[i], y: found.marks[i + 1], w: found.marks[i + 2], h: found.marks[i + 3],\n      start: found.marks[i + 4], end: found.marks[i + 5]}, extracted = kernels.cells(keys, width, mark, runs);\n    if (extracted) { marks.push(mark); inked += extracted.pixels; add(first, extracted.cells, mark.w, mark.h, [mark.x, mark.y]); }\n  }\n  if (!marks.length || inked < least * n) return null;\n  buckets = new Map();\n  const templates = first.filter(g => g.w <= glyph && g.inkCount >= MIN_GLYPH_INK).sort((a, b) => b.inkCount - a.inkCount);\n  for (const t of templates) t.ink = kernels.info(t.cells, t.w, t.h, true).ink;\n  kernels.templates(templates);\n  const moved = (positions, dx, dy) => positions.map((v, i) => v + (i & 1 ? dy : dx));\n  for (const g of first) {\n    if (g.w <= glyph) { add(groups, g.cells, g.w, g.h, g.positions, g); continue; }\n    const factored = kernels.factor(g);\n    for (let i = 0; i < factored.matches.length; i += 3) {\n      const t = templates[factored.matches[i]];\n      add(groups, t.cells, t.w, t.h, moved(g.positions, factored.matches[i + 1], factored.matches[i + 2]), t);\n    }\n    if (factored.cells) add(groups, factored.cells, factored.width, factored.height, moved(g.positions, factored.x, factored.y));\n  }\n  kernels.contain(groups);\n  if (false) {");
    next = sub(next, "  if ((!marks.length && !replaced.length) || (!replaced.length && inked < least * n)) return null;\n", "");
    next = sub(next, "  for (const r of replaced) for (let ry = 0; ry < r.h; ry++) body.fill(bgKey, (r.y + ry) * width + r.x, (r.y + ry) * width + r.x + r.w);\n", "");
    next = sub(next, "  const atlasFill = replaced.length ? bgKey : 0xffffffff;\n  const {atlas, atlasKeys, atlasWidth, atlasHeight} = packAtlas(groups.filter(g => !g.in).sort((a, b) => b.h - a.h || b.w - a.w), side, area, atlasFill);", "  const {atlas, atlasKeys, atlasWidth, atlasHeight} = packAtlas(groups.filter(g => !g.in).sort((a, b) => b.h - a.h || b.w - a.w), side, area, 0xffffffff);");
    next = sub(next, "  return {groups, atlas, width: atlasWidth, height: atlasHeight, placements, cover: inked / n, body: new Uint8Array(body.buffer), peel: true, photoPeel: replaced.length > 0};", "  return {groups, atlas, width: atlasWidth, height: atlasHeight, placements, cover: inked / n, body: new Uint8Array(body.buffer), peel: true};");
    next = sub(next, "export function writeCapturePatches(w, patches, alpha, slot = PATCH_SLOT) {", "export function writeCapturePatches(w, patches, alpha) { const slot = PATCH_SLOT;");
    next = sub(next, "export function writeAtlasFrameHeader(w, alpha, width, height, shift = 3, slot = PATCH_SLOT) {", "export function writeAtlasFrameHeader(w, alpha, width, height, shift = 3) { const slot = PATCH_SLOT;");
    next = sub(next, "export function writePatchedFrameHeader(w, alpha, shift = 3, reference = 0) {\n  const u = alpha ? 4 : 2;\n  w.write(17 + 2 * u, 88 | shift << 11 + u | (reference ? 0 : 1 << 16 + 2 * u));\n  if (reference) w.write(3, reference);\n  w.write(10, 0);\n}", "export function writePatchedFrameHeader(w, alpha, shift = 3) {\n  const u = alpha ? 4 : 2;\n  w.write(17 + 2 * u, 88 | shift << 11 + u | 1 << 16 + 2 * u);\n  w.write(10, 0);\n}");
    return next;
  }
  if (path.endsWith("/capture-headers.mjs")) {
    let next = text;
    next = sub(next, "  else if (colour === 3 && colorSpace === 'rec2020') w.write(21, 0b01_1011_10_0_0111_10_01_00_0_0);\n", "");
    next = sub(next, "    w.writeU32([[0, 0], [8, 1], [10, 257], [16, 1281]], t.nbDeltas ?? 0);\n    w.write(4, t.predictor ?? 0);", "    w.write(6, 0);");
    next = sub(next, "t.rctType ?? 6", "t.rctType");
    return next;
  }
  if (path.endsWith("/screen-crop.mjs")) {
    let next = text;
    next = sub(next, "function cropEdges(words, width, height, stride, origin) {\n  const color = words[origin];\n  let first = -1, last = -1;\n  for (let y = 0; y < height && first < 0; y++) {\n    const start = origin + y * stride, found = runFrom(words, start, start + width, color);\n    if (found < start + width) first = y * width + found - start;\n  }\n  if (first < 0) return null;\n  for (let y = height - 1; last < 0; y--) {\n    const start = origin + y * stride, found = runBack(words, start + width - 1, start, color);\n    if (found >= start) last = y * width + found - start;\n  }\n  const bottom = Math.floor(last / width) + 1;\n  let x = first % width, right = last % width + 1;\n  for (let row = Math.floor(first / width); row < bottom && (x || right < width); row++) {\n    const start = origin + row * stride, left = runFrom(words, start, start + x, color) - start;\n    if (left < x) x = left;\n    const end = runBack(words, start + width - 1, start + right, color) - start + 1;\n    if (end > right) right = end;\n  }\n  return [first, last, x, right];\n}", "function cropEdges(words, width, height) {\n  const color = words[0];\n  let first = -1, last = -1;\n  for (let y = 0; y < height && first < 0; y++) {\n    const start = y * width, found = runFrom(words, start, start + width, color);\n    if (found < start + width) first = found;\n  }\n  if (first < 0) return null;\n  for (let y = height - 1; last < 0; y--) {\n    const start = y * width, found = runBack(words, start + width - 1, start, color);\n    if (found >= start) last = found;\n  }\n  const bottom = Math.floor(last / width) + 1;\n  let x = first % width, right = last % width + 1;\n  for (let row = Math.floor(first / width); row < bottom && (x || right < width); row++) {\n    const start = row * width, left = runFrom(words, start, start + x, color) - start;\n    if (left < x) x = left;\n    const end = runBack(words, start + width - 1, start + right, color) - start + 1;\n    if (end > right) right = end;\n  }\n  return [first, last, x, right];\n}");
    next = sub(next, "export function screenCrop(data, width, height, stride = width, origin = 0) {\n  const at = origin * 4, background = Uint8Array.of(data[at], data[at + 1], data[at + 2], data[at + 3]);\n  const words = pixelKeys(data), held = captureCropEdges(words, width, height, stride, origin),\n    edges = held === undefined ? cropEdges(words, width, height, stride, origin) : held;\n  if (!edges) return null;\n  const [first, last] = edges, y = Math.floor(first / width), bottom = Math.floor(last / width) + 1;\n  let [,, x, right] = edges;\n  if (!x && !y && right === width && bottom === height) return null;\n  // The cropped pixels are copied when first read: a caller with the crop's palette indices never needs them.\n  const w = right - x, h = bottom - y;\n  let cropped = null;\n  return {get data() {\n    return cropped ||= viewPixels(data, w, h, stride, origin + y * stride + x);\n  }, width: w, height: h, x, y, background};\n}", "export function screenCrop(data, width, height) {\n  const words = pixelKeys(data), edges = captureCropEdges(words, width, height, width, 0) ?? cropEdges(words, width, height);\n  if (!edges) return null;\n  const [first, last, x, right] = edges, y = Math.floor(first / width), bottom = Math.floor(last / width) + 1;\n  if (!x && !y && right === width && bottom === height) return null;\n  return {width: right - x, height: bottom - y, x, y};\n}");
    next = sub(next, "export function writeScreenBackground(writer, width, height, shape, background, crop, final = false, canvas) {\n  const global = new BitWriter(128), layout = groupLayout(width, height, 1024);\n  writeModularFrameHeader(writer, {alpha: shape.alpha, shift: 3, last: final, reference: final ? 0 : 1, crop, canvas});", "export function writeScreenBackground(writer, width, height, shape, background) {\n  const global = new BitWriter(128), layout = groupLayout(width, height, 1024);\n  writeModularFrameHeader(writer, {alpha: shape.alpha});");
    return next;
  }
  if (path.endsWith("/capture-modular-stream.mjs")) {
    let next = sub(text, "const screens860 = () => !((typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true) && globalThis.__RAPIER_JXL_SCREENS_860__ === false);\n", "");
    next = subAll(next, "screens860()", "false");
    next = sub(next,
      'export const ANS_FIT = [];\nfor (let split = 0; split <= 8; split++) for (let msb = 0; msb <= split; msb++) for (let lsb = 0; msb + lsb <= split; lsb++) ANS_FIT.push(uintConfig(split, msb, lsb));',
      'export const ANS_FIT = null;');
    next = sub(next, "const EXACT_SMALL_CONFIGS = /* @__PURE__ */ (ANS_FIT ? [...ANS_FIT.filter(c => c.split <= 4 || (c.split <= 6 && c.msb <= 1 && c.lsb <= 1)), uintConfig(15)] : null);", "const EXACT_SMALL_CONFIGS = null;");
    next = subAll(next, "Boolean(L.ui860)", "false");
    next = subAll(next, "!L.ui860", "true");
    next = sub(next, "const streamPayloadBits = (curLive, curCodes, curConfigs, lenCfg, curMinSym = minSymbol) => {", "const streamPayloadBits = (curLive, curCodes, curConfigs, lenCfg) => {");
    next = sub(next, "const exactHistPrice = (h, cfg, lenCfg, top, curMinSym = minSymbol) => {", "const exactHistPrice = (h, cfg, lenCfg, top) => {");
    next = sub(next, "    const canReuse = Boolean(reuseBase) && (!false || true || pieces > 2048 || curLive.length > 6);\n    let sameConfigs = canReuse;", "    const canReuse = Boolean(reuseBase);\n    let sameConfigs = canReuse;");
    next = sub(next, "    let curMinSym = minSymbol;\n    let curCodes = curLive.map((h, m) => canReuse && curConfigs[m].config === reuseBase.configs[m].config\n      ? reuseBase.codes[m]\n      : bundleCode(h, curConfigs[m].config, curLength.config, curMinSym, h.copies ? curMinSym + 1024 : curConfigs[m].top + 1));\n    const curMap = reuseBase ? reuseBase.contextMap : new Uint8Array(ordered.length + offset);\n    if (curLive.length + offset > 256) throw fault('JXL_INTERNAL', 'capture-modular-stream:histograms');\n    if (!reuseBase) for (const model of models) for (const node of model.leaves) curMap[node.context] = curIndex[model.base + node.local] + offset;\n    let curLz77 = distance ? {minSymbol: curMinSym, minLength: copyMinimum, lengthConfig: curLength.config} : null;\n    let curHeader = new BitWriter(1024);\n    writeHistograms(curHeader, {lz77: curLz77, contextMap: curMap,\n      histograms: [...(distance ? [{config: distance.config, code: distance.code}] : []),\n        ...curCodes.map((code, m) => ({config: curConfigs[m].config, code}))]\n    });\n    let payload = trySmall ? streamPayloadBits(curLive, curCodes, curConfigs, curLength.config, curMinSym) : null;\n    if (false && false && useExact && pieces <= 2048 && curLive.length <= 6 && distance && payload !== null) {", "    const curCodes = curLive.map((h, m) => canReuse && curConfigs[m].config === reuseBase.configs[m].config\n      ? reuseBase.codes[m]\n      : bundleCode(h, curConfigs[m].config, curLength.config, minSymbol, h.copies ? minSymbol + 1024 : curConfigs[m].top + 1));\n    const curMap = reuseBase ? reuseBase.contextMap : new Uint8Array(ordered.length + offset);\n    if (curLive.length + offset > 256) throw fault('JXL_INTERNAL', 'capture-modular-stream:histograms');\n    if (!reuseBase) for (const model of models) for (const node of model.leaves) curMap[node.context] = curIndex[model.base + node.local] + offset;\n    const curLz77 = distance ? {minSymbol, minLength: copyMinimum, lengthConfig: curLength.config} : null;\n    const curHeader = new BitWriter(1024);\n    writeHistograms(curHeader, {lz77: curLz77, contextMap: curMap,\n      histograms: [...(distance ? [{config: distance.config, code: distance.code}] : []),\n        ...curCodes.map((code, m) => ({config: curConfigs[m].config, code}))]\n    });\n    const payload = trySmall ? streamPayloadBits(curLive, curCodes, curConfigs, curLength.config) : null;\n    if (false) {");
    next = sub(next, "          if (tHeader.bitLength + tPayload < curHeader.bitLength + payload) {\n            curMinSym = sym; curLength = {config: lc, bits: 0}; curCodes = tCodes; curLz77 = tLz77; curHeader = tHeader; payload = tPayload;\n          }\n", "");
    next = subAll(next, "curMinSym", "minSymbol");
    next = sub(next, "  const chosenMinSym = lz77 ? lz77.minSymbol : minSymbol;\n", "");
    next = subAll(next, "chosenMinSym", "minSymbol");
    next = sub(next, "export function writeChannels(writer, models, trace, ansTools = null, own = false) {", "export function writeChannels(writer, models) { const trace = null, ansTools = null, own = false;");
    return next;
  }
  if (path.endsWith("/modular.mjs")) {
    let next = sub(text, "const screens860 = () => !((typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true) && globalThis.__RAPIER_JXL_SCREENS_860__ === false);\n", "");
    next = subAll(next, "screens860()", "false");
    next = sub(next, "let uiTinyTree = false;\nexport const setUiTinyTree = v => { uiTinyTree = v; };", "const uiTinyTree = false;\nexport const setUiTinyTree = () => {};");
    next = sub(next, "export function writeTree(w, root, separate = false) {\n  const queue = [root], tokens = [], leaves = [];\n  const contexts = !(typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__ === true) && separate ? [] : null;", "export function writeTree(w, root) {\n  const queue = [root], tokens = [], leaves = [], contexts = null;");
    next = sub(next, " contexts?.push(1, 0);", "");
    next = sub(next, "    contexts?.push(1, 2, 3, 3, 3);\n", "");
    return next;
  }
  if (path.endsWith("/step-journal.mjs")) {
    let next = sub(text, "function* unit(name, run, save, tail = false, cold = false) {\n  if (!globalThis[ACTIVE]) return run();\n  return yield* globalThis[ACTIVE].step(name, run, save, 0, tail, cold);\n}", "function* unit(name, run) {\n  if (!globalThis[ACTIVE]) return run();\n  return yield* globalThis[ACTIVE].step(name, run, void 0, 0);\n}");
    next = sub(next, "function* stage(name, steps, save, whole = false, cold = false) {\n  if (!globalThis[ACTIVE]) return yield* steps();\n  return yield* globalThis[ACTIVE].step(name, steps, save, 2, whole, cold);\n}", "function* stage(name, steps) {\n  if (!globalThis[ACTIVE]) return yield* steps();\n  return yield* globalThis[ACTIVE].step(name, steps, void 0, 2);\n}");
    next = sub(next, "const typedProto = /* @__PURE__ */ Object.getPrototypeOf(Uint8Array.prototype);", "const typedProto = null;");
    return next;
  }
  if (path.endsWith("/prefix.mjs")) {
    return sub(text, "let headerUsedScratch = new Uint16Array(256);\nconst headerTokensScratch = new Uint32Array(18), headerClclScratch = new Uint32Array(18);", "let headerUsedScratch = /* @__PURE__ */ new Uint16Array(256);\nconst headerTokensScratch = /* @__PURE__ */ new Uint32Array(18), headerClclScratch = /* @__PURE__ */ new Uint32Array(18);");
  }
  if (path.endsWith("/bits.mjs")) {
    let next = text;
    next = sub(next, "  constructor(capacity = 4096, maxBytes = Infinity) {\n    if (maxBytes !== Infinity && (!Number.isSafeInteger(maxBytes) || maxBytes < 0)) throw fault('JXL_INTERNAL', 'bits:maxBytes');\n    this.bytes = new Uint8Array(maxBytes === Infinity ? capacity : Math.min(capacity, maxBytes));\n    this.maxBytes = maxBytes;\n    this.at = 0;       // whole bytes written\n    this.acc = 0;      // the pending bits, as a number below 2^40\n    this.pending = 0;  // how many bits `acc` holds, always below 8 between calls\n  }", "  constructor(capacity = 4096) {\n    this.bytes = new Uint8Array(capacity);\n    this.at = 0;\n    this.acc = 0;\n    this.pending = 0;\n  }");
    next = sub(next, "    if (required > this.maxBytes) throw Object.assign(new RangeError('output: over maxBytes'), {code: 'JXL_MEMORY'});\n", "");
    next = sub(next, "    const capacity = Math.min(this.maxBytes, Math.max(this.bytes.length * 2, required));", "    const capacity = Math.max(this.bytes.length * 2, required);");
    return next;
  }
  if (path.endsWith("/call-scope.mjs")) {
    let next = text;
    next = sub(next, "export function deferRetirement(pending, cleanup) {\n  if (!pending) return cleanup();\n  const held = {failure: null};\n  retiring.add(held);\n  const refuse = error => {\n    held.failure ??= Object.assign(fault('JXL_WEBGPU', 'GPU retirement did not complete'), error === undefined ? {} : {cause: error});\n    for (const waiter of waiters.splice(0)) waiter.refuse(held.failure);\n  };\n  const timer = setTimeout(() => refuse(), RETIREMENT_MS);\n  Promise.resolve(pending).then(cleanup, cleanup).then(() => {\n    clearTimeout(timer);\n    retiring.delete(held);\n    // A released owner is gone before idle-pool hooks run, but the next owner is granted only after they finish.\n    if (!retiring.size && arena?.release) arena = null;\n    try { finishScopes(); }\n    catch (error) { retiring.add(held); refuse(error); return; }\n    admitArena();\n  }, error => { clearTimeout(timer); refuse(error); });\n}", "export const deferRetirement = null;");
    next = sub(next, "let calls = 0, pictures = 0, arena = null, endDue = false, rewindDue = false;\nconst rewinds = new Set(), ends = new Set(), waiters = [];\nconst retiring = new Set(), RETIREMENT_MS = 3000;\nfunction finishScopes() {\n  if (retiring.size) return;\n  if (!pictures && rewindDue) { rewindDue = false; for (const rewind of rewinds) rewind(); }\n  if (!calls && endDue) { endDue = false; for (const fn of transients) fn(); for (const end of ends) end(); }\n}\nexport async function withinCall(run) {\n  calls++;\n  try { return await run(); }\n  finally { if (--calls === 0) { endDue = true; finishScopes(); } }\n}\nexport async function withinPicture(run) {\n  pictures++;\n  try { return await run(); }\n  finally { if (--pictures === 0) { rewindDue = true; finishScopes(); } }\n}\nexport const inCall = () => calls > 0 || retiring.size > 0;\n// A warm arena kept after a call goes once this realm has run no call for `ms` (kernel-runtime.mjs, rebuild-kernels.mjs,\n// ssimulacra2-arithmetic.mjs): `arm()` after keeping it; a call or arena lease still running when the time comes waits again.\nexport function idleDrop(drop, ms = 1000) {\n  let timer = null;\n  const arm = () => { if (timer) clearTimeout(timer); timer = setTimeout(fire, ms); timer.unref?.(); };\n  const fire = () => { timer = null; if (inCall() || arenaLeased()) arm(); else drop(); };\n  return arm;\n}\nexport const arenaLeased = () => !!arena || retiring.size > 0;\nconst transients = new Set(), preRebuilds = new Set();\nexport const onCallEnd = (rewind, end) => { rewinds.add(rewind); ends.add(end); };\nexport const onTransientDrop = (fn, keepForRebuild = false) => { transients.add(fn); if (!keepForRebuild) preRebuilds.add(fn); };\nexport const dropTransientPools = () => { for (const fn of transients) fn(); };\nexport const dropPreRebuildPools = () => { for (const fn of preRebuilds) fn(); };\n\nfunction acquireArena(signal) {\n  if (signal?.aborted) return Promise.reject(abortReason(signal));\n  for (const held of retiring) if (held.failure) return Promise.reject(held.failure);\n  if (!arena && !retiring.size) return arena = {release: false};", "let calls = 0, arena = null, endDue = false;\nconst ends = new Set(), waiters = [], retiring = null, RETIREMENT_MS = 0;\nfunction finishScopes() {\n  if (!calls && endDue) { endDue = false; for (const end of ends) end(); }\n}\nexport async function withinCall(run) {\n  calls++;\n  try { return await run(); }\n  finally { if (--calls === 0) { endDue = true; finishScopes(); } }\n}\nexport const withinPicture = null;\nexport const inCall = () => calls > 0;\nexport function idleDrop(drop, ms = 1000) {\n  let timer = null;\n  const arm = () => { if (timer) clearTimeout(timer); timer = setTimeout(fire, ms); timer.unref?.(); };\n  const fire = () => { timer = null; if (inCall() || arenaLeased()) arm(); else drop(); };\n  return arm;\n}\nexport const arenaLeased = () => !!arena;\nexport const onCallEnd = (_rewind, end) => { ends.add(end); };\nexport const onTransientDrop = fn => { ends.add(fn); };\nexport const dropTransientPools = null, dropPreRebuildPools = null;\n\nfunction acquireArena(signal) {\n  if (signal?.aborted) return Promise.reject(abortReason(signal));\n  if (!arena) return arena = {release: false};");
    next = sub(next, "function admitArena() {\n  if (arena || retiring.size) return;\n  const next = waiters.shift();\n  if (next) next.grant(arena = {release: false});\n}\nfunction releaseArena(owner) {\n  if (!owner || arena !== owner) return;\n  owner.release = true;\n  if (retiring.size) return;\n  arena = null;\n  admitArena();\n}", "function admitArena() {\n  if (arena) return;\n  const next = waiters.shift();\n  if (next) next.grant(arena = {release: false});\n}\nfunction releaseArena(owner) {\n  if (!owner || arena !== owner) return;\n  arena = null;\n  admitArena();\n}");
    return next;
  }
  if (path.endsWith("/kernel-runtime.mjs")) {
    let next = sub(text,
      'ArenaHandle.prototype.arenaHandle = true;\nexport const arenaHandle = (T, offset, length) => new ArenaHandle(T, offset, length);\nexport function allocPlaneTrio(length, T = Float64Array) {\n  const bytes = length * T.BYTES_PER_ELEMENT, base = allocArena(bytes * 3, 16);\n  return [arenaHandle(T, base, length), arenaHandle(T, base + bytes, length), arenaHandle(T, base + bytes * 2, length)];\n}',
      'export const arenaHandle = null, allocPlaneTrio = null;');
    next = sub(next, "export function arenaHolder(lose, refresh = null, gain = null, retire = null, release = null) {\n  const h = {lose, refresh, gain, retire, release};\n  holders.push(h);\n  return h;\n}", "export function arenaHolder(lose, _refresh, _gain, retire) { return holder = {lose, retire}; }");
    next = sub(next, "export function takeArena(h) {\n  if (holder === h) return;\n  const was = holder;\n  holder = h;\n  for (const other of holders) if (other !== h) other.lose();\n  if (was) h.gain?.();\n}", "export const takeArena = () => {};");
    next = sub(next, "export function arenaEnd(", "export const arenaEnd = null; function _unused_arenaEnd(");
    next = sub(next, "export function allocArena(", "export const allocArena = null; function _unused_allocArena(");
    next = sub(next, "export function allocArenaTo(", "export const allocArenaTo = null; function _unused_allocArenaTo(");
    next = sub(next, "export function releaseArena(mark) {\n  if (mark < top) {\n    top = Math.max(ARENA_FLOOR, mark);\n    for (const h of holders) h.release?.(top);\n  }\n}", "export function releaseArena() {}");
    next = sub(next, "export const arenaTop = () => top;", "export const arenaTop = () => ARENA_FLOOR;");
    next = sub(next, "onCallEnd(() => {}, () => { releaseArena(ARENA_FLOOR); shrinkSharedKernels(); });\nlet arenaBusy = false;\nexport const setArenaBusy = v => { arenaBusy = !!v; };\nexport function retireKernels() {\n  if (!instance) { releaseArena(ARENA_FLOOR); return; }\n  top = ARENA_FLOOR;\n  for (const h of holders) h.lose();\n  instance = null; holder = null;\n  for (const h of holders) h.retire?.();\n}\n// The caller's realm on a full host keeps up to 32 MiB of arena warm between calls, and down to the root's 4 MiB once idle.\nconst armKernelDrop = idleDrop(() => { if (arenaBusy || top > ARENA_FLOOR) armKernelDrop(); else shrinkSharedKernels(4 << 20); });\nexport function shrinkSharedKernels(maxBytes = warmRealm() ? 32 << 20 : 4 << 20) {\n  if (!arenaBusy && !inCall() && !arenaLeased() && top <= ARENA_FLOOR && instance && instance.memory.buffer.byteLength > maxBytes) retireKernels();\n  else if (instance && instance.memory.buffer.byteLength > (4 << 20)) armKernelDrop();\n}\nexport function growMemory(memory, bytes, msg = 'kernel arena: grow failed', limit = Infinity) {\n  if (bytes > limit) throw fault('JXL_MEMORY', 'arena: too large');\n  const have = memory.buffer.byteLength;\n  if (bytes <= have) return false;\n  try { memory.grow(Math.ceil((bytes - have) / 65536)); }\n  catch (cause) { throw Object.assign(fault('JXL_MEMORY', msg), {cause}); }\n  return true;\n}\n// Held to ARENA_LIMIT: the bridges shift addresses (>> 2, >> 3), which go negative past 2^31 (Fable settle-wat 3).\nexport function growArena(bytes) {\n  if (growMemory(kernelInstance().memory, bytes, 'kernel arena: grow failed', ARENA_LIMIT)) for (const h of holders) h.refresh?.();\n}", "onCallEnd(() => {}, () => shrinkSharedKernels());\nexport const setArenaBusy = null;\nexport function retireKernels() {\n  if (!instance) return;\n  holder?.lose(); instance = null; holder?.retire();\n}\nconst armKernelDrop = idleDrop(() => shrinkSharedKernels(4 << 20));\nexport function shrinkSharedKernels(maxBytes = warmRealm() ? 32 << 20 : 4 << 20) {\n  if (!inCall() && !arenaLeased() && instance && instance.memory.buffer.byteLength > maxBytes) retireKernels();\n  else if (instance && instance.memory.buffer.byteLength > (4 << 20)) armKernelDrop();\n}\nexport function growMemory(memory, bytes, msg = 'kernel arena: grow failed') {\n  const have = memory.buffer.byteLength;\n  if (bytes <= have) return;\n  try { memory.grow(Math.ceil((bytes - have) / 65536)); }\n  catch (cause) { throw Object.assign(fault('JXL_MEMORY', msg), {cause}); }\n}\nexport function growArena(bytes) { growMemory(kernelInstance().memory, bytes); }");
    return next;
  }
  if (path.endsWith("/memory-device.mjs")) {
    let next = sub(text, "function hostLimit(realm) {\n  let worker = false;\n  try { worker = realm.navigator?.userAgent === 'Cloudflare-Workers'; } catch {}\n  if (worker) return -1;\n  const host = realm.process;\n  return nodeHost(host) ? smallNodeHeap(host) : 0;\n}\nexport function smallHost(realm = globalThis) {\n  if (realm !== globalThis) return hostLimit(realm) !== 0;\n  return small === undefined ? small = hostLimit(realm) !== 0 : small;\n}", "function hostLimit() {\n  let worker = false;\n  try { worker = globalThis.navigator?.userAgent === 'Cloudflare-Workers'; } catch {}\n  if (worker) return true;\n  const host = globalThis.process;\n  if (!nodeHost(host)) return false;\n  const heap = attempt(() => host.getBuiltinModule?.('node:v8')?.getHeapStatistics?.()?.heap_size_limit);\n  return heap > 0 && heap <= 256 * 1048576;\n}\nexport const smallHost = () => (small ??= hostLimit());");
    return sub(next, "export const warmRealm = () => !cold && !smallHost();", "export const warmRealm = () => !smallHost();");
  }
  if (path.endsWith("/turn.mjs")) {
    let next = sub(text, "async function outside(read) {\n  active = false; pass();\n  try { return await read(); }\n  finally { const wait = take(); if (wait) await wait; while (held()) await turn(); active = true; }\n}", "async function outside(read) {\n  pass();\n  try { return await read(); }\n  finally { const wait = take(); if (wait) await wait; }\n}");
    next = sub(next, "        while (work !== null && held()) await turn();\n        if (work === null) return;\n        const start = work;\n        work = null; detach();\n        // Once started, the driver's promise owns cancellation and cleanup. Only waiters settle early.\n        active = true;\n        try { resolve(await start(outside)); } catch (error) { reject(error); } finally { active = false; }", "        if (work === null) return;\n        const start = work;\n        work = null; detach();\n        try { resolve(await start(outside)); } catch (error) { reject(error); }");
    return next;
  }
  if (path.endsWith("/capture-kernels.mjs")) {
    let next = sub(text, "const freeBase = () => arenaTop() > ARENA_FLOOR ? align16(arenaTop()) : P;\nconst workBase = () => Math.max(base, freeBase());", "const freeBase = () => P, workBase = () => base;");
    next = subAll(next, "arenaTop() > ARENA_FLOOR", "false");
    next = sub(next, "export function captureLetGo() { pageIndices = null; aux = null; }", "export function captureLetGo() { pageIndices = null; }");
    next = sub(next, "    holder ??= arenaHolder(captureRelease, null, () => tables(engine.memory), () => { engine = buf = u8 = i16 = u16 = i32 = u32 = f64 = null; });", "    holder ??= arenaHolder(captureRelease, null, null, () => { engine = buf = u8 = i16 = u16 = i32 = u32 = f64 = null; });");
    next = sub(next, "  takeArena(holder);\n", "");
    next = sub(next, "    reserve(arenaEnd(at, words.byteLength + 16));", "    reserve(at + words.byteLength + 16);");
    next = sub(next, "export function captureRgbaShape(keys, width, height, stride, origin, grey, opaque) {\n  let flags = (opaque ? 1 : 0) | (grey ? 2 : 0);\n  if (!flags || width < 1 || height < 1) return {grey: !!(flags & 2), opaque: !!(flags & 1)};\n  return run(() => {\n    if (stride === width) {\n      const total = width * height, span = origin === 0 && keys.length === total ? keys : keys.subarray(origin, origin + total);\n      const at = heldAt(span);\n      if (at >= 0) flags = engine.rgbaShape(at, total, flags);\n      else {\n        reserve(base + Math.min(total, DISTINCT_BAND) * 4);\n        for (let s = 0; s < total && flags; s += DISTINCT_BAND) {\n          const m = Math.min(DISTINCT_BAND, total - s);\n          u32.set(span.subarray(s, s + m), base >> 2);\n          flags = engine.rgbaShape(base, m, flags);\n        }\n      }\n    } else {\n      const at = heldAt(keys);\n      if (at >= 0) {\n        for (let y = 0; y < height && flags; y++) flags = engine.rgbaShape(at + (origin + y * stride) * 4, width, flags);\n      } else {\n        const bandRows = Math.max(1, Math.min(height, DISTINCT_BAND / width | 0));\n        reserve(base + bandRows * width * 4);\n        for (let y = 0; y < height && flags; y += bandRows) {\n          const r = Math.min(bandRows, height - y);\n          for (let q = 0; q < r; q++) {\n            const from = origin + (y + q) * stride;\n            u32.set(keys.subarray(from, from + width), (base >> 2) + q * width);\n          }\n          flags = engine.rgbaShape(base, r * width, flags);\n        }\n      }\n    }\n    return {grey: !!(flags & 2), opaque: !!(flags & 1)};\n  });\n}", "export function captureRgbaShape(keys, width, _height, _stride, _origin, grey, opaque) {\n  let flags = (opaque ? 1 : 0) | (grey ? 2 : 0);\n  if (!flags || width < 1) return {grey: !!(flags & 2), opaque: !!(flags & 1)};\n  return run(() => {\n    const at = heldAt(keys);\n    if (at >= 0) flags = engine.rgbaShape(at, width, flags);\n    else {\n      reserve(base + Math.min(width, DISTINCT_BAND) * 4);\n      for (let s = 0; s < width && flags; s += DISTINCT_BAND) {\n        const m = Math.min(DISTINCT_BAND, width - s);\n        u32.set(keys.subarray(s, s + m), base >> 2);\n        flags = engine.rgbaShape(base, m, flags);\n      }\n    }\n    return {grey: !!(flags & 2), opaque: !!(flags & 1)};\n  });\n}");
    next = sub(next, "let zeroDist = new I32(0);", "let zeroDist = /* @__PURE__ */ new I32(0);");
    next = sub(next, 'const isZeroDistances = a => zeroDist.length > 0 && a.buffer === zeroDist.buffer;', 'const isZeroDistances = () => false;');
    next = sub(next, "if (blank)", "if (false)");
    next = sub(next, "blank ? -1 :", "false ? -1 :");
    return next;
  }
  if (path.endsWith("/admit.mjs")) {
    let next = sub(text, "import {isSignal} from './color-signal.mjs';\n", "const isSignal = null;\n");
    next = sub(next, "export const FRAMES = Number.MAX_SAFE_INTEGER;\nexport const INPUT_BYTES = Number.MAX_SAFE_INTEGER;", "export const FRAMES = null, INPUT_BYTES = null;");
    next = sub(next, "export function admitSize(width, height, limits = LIMITS, invalidCode = 'JXL_INPUT', what) {\n  // A caller's maxPixels (a number) under the entry's side limit.\n  if (typeof limits === 'number') limits = {edge: EDGE, pixels: limits};\n  const edge = limits?.edge ?? EDGE, pixels = limits?.pixels ?? PIXELS;\n  // A side that is not a whole number from 1 names the range, as the root's message did (dropin-refusals.test.mjs).\n  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1)\n    throw fault(invalidCode, `sides: integer 1-${edge}${edge === EDGE ? ', JPEG XL size field' : ''}`);\n  if (width > edge || height > edge)\n    throw fault('JXL_DIMENSIONS', what ? `${what} ${shownCount(width)} x ${shownCount(height)}: over maxDimension ${shownCount(edge)}`\n      : `sides: integer 1-${edge}${edge === EDGE ? ', JPEG XL size field' : ''}`);\n  if (pixels !== Infinity && width > Math.floor(pixels / height))\n    throw fault('JXL_DIMENSIONS', what ? `${what} ${shownCount(width)} x ${shownCount(height)}: over maxPixels ${shownCount(pixels)}`\n      : `${width * height} pixels: maxPixels ${pixels} exceeded`);\n}", "export function admitSize(width, height, pixels = PIXELS) {\n  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 || width > EDGE || height > EDGE)\n    throw fault('JXL_DIMENSIONS', `sides: integer 1-${EDGE}, JPEG XL size field`);\n  if (pixels !== Infinity && width > Math.floor(pixels / height))\n    throw fault('JXL_DIMENSIONS', `${width * height} pixels: maxPixels ${pixels} exceeded`);\n}");
    return next;
  }
  if (path.endsWith("/v7/primitives.mjs")) {
    let next = sub(text, "const FILES = [[[0x89, 0x50, 0x4e, 0x47], 'PNG'], [[0xff, 0xd8, 0xff], 'JPEG'], [[0x47, 0x49, 0x46, 0x38], 'GIF'], [[0x52, 0x49, 0x46, 0x46], 'WebP']];", "const FILES = null;");
    next = sub(next, "export const filePassed = view => {", "export const filePassed = null; const _unusedFilePassed = view => {");
    next = sub(next, "const AS = {JXL_SIZE: 'JXL_LIMIT', JXL_INVALID: 'JXL_DECODE', JXL_FRAMING: 'JXL_INPUT', JXL_RGBA: 'JXL_INPUT', JXL_PROTOCOL: 'JXL_WORKER',\n  JXL_WORKER_LEASE: 'JXL_WORKER', JXL_THREAD_REQUIRED: 'JXL_PLATFORM', JXL_UNAVAILABLE: 'JXL_PLATFORM', JXL_QUEUE_FULL: 'JXL_MEMORY',\n  JXL_BUSY: 'JXL_INTERNAL', JXL_CODEC: 'JXL_INTERNAL', JXL_DICTIONARY: 'JXL_INTERNAL', JXL_ENCODE: 'JXL_INTERNAL',\n  JXL_GPU: 'JXL_INTERNAL', JXL_GPU_NATIVE_UNPROVEN: 'JXL_INTERNAL', JXL_INITIALIZE: 'JXL_INTERNAL',\n  JXL_MEMORY_GPU_UNPROVEN: 'JXL_INTERNAL', JXL_OPERATION: 'JXL_INTERNAL', JXL_PART: 'JXL_INTERNAL'};", "const AS = {JXL_SIZE: 'JXL_LIMIT'};");
    next = sub(next, "export function dimensions(width, height, maxPixels = PIXELS, maxDimension = EDGE) {\n  admitSize(width, height, {edge: maxDimension, pixels: maxPixels}, 'JXL_DIMENSIONS');\n}", "export function dimensions(width, height, maxPixels = PIXELS) {\n  admitSize(width, height, maxPixels);\n}");
    return next;
  }
  if (path.endsWith("/v7/options-table.mjs")) {
    let next = sub(text, "export function checkField(name, value, rule, prefix = '') {\n  if (!rule || value === undefined) return value;\n  const [kind, range, words, code, highWords] = rule;\n  const label = prefix ? prefix + name : name;\n  if (kind === KIND_REFUSE) bad(label, words, code);\n  else if (kind === KIND_FN) { if (typeof value !== 'function') bad(label, words, code); }\n  else if (kind === KIND_BOOL) { if (typeof value !== 'boolean') bad(label, words, code); }\n  else if (kind === KIND_SIGNAL) admitSignal(value);\n  else if (kind === KIND_ENUM) { if (!range.includes(value)) bad(label, words, code); }\n  else if (kind === KIND_INT) {\n    if (value === 10 && range[2]) bad(label, range[2], code);\n    if (!Number.isSafeInteger(value) || value < range[0]) bad(label, words, code);\n    if (value > range[1]) bad(label, highWords ?? words, code);\n  } else if (!(typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__ === true) && kind === KIND_NUM && (typeof value !== 'number' || !Number.isFinite(value) || value < range[0] || value > range[1])) {\n    bad(label, words, code);\n  }\n  return value;\n}", "export function checkField(name, value, rule) {\n  if (!rule || value === undefined) return value;\n  const [kind, range, words, code] = rule;\n  if (kind === KIND_REFUSE) bad(name, words, code);\n  else if (kind === KIND_FN) { if (typeof value !== 'function') bad(name, words, code); }\n  else if (kind === KIND_ENUM) { if (!range.includes(value)) bad(name, words, code); }\n  else if (value === 10 && range[2]) bad(name, range[2], code);\n  else if (!Number.isSafeInteger(value) || value < range[0] || value > range[1]) bad(name, words, code);\n  return value;\n}");
    next = sub(next, "export function admitTable(options, table, unknown, prefix = '', hooks = null) {\n  if (unknown !== null) admitUnknown(options, table, unknown);\n  for (const [key, rule] of Object.entries(table)) {\n    if (rule) checkField(key, options[key], rule, prefix);\n    if (hooks?.[key]) hooks[key](options[key]);\n  }\n  return options;\n}", "export function admitTable(options, table) {\n  for (const [key, rule] of Object.entries(table)) if (rule) checkField(key, options[key], rule);\n  return options;\n}");
    return next;
  }
  if (path.endsWith("/v7/capture-options.mjs")) {
    const next = sub(text, "import {GPU_FROM} from './capture-levels.mjs';\n", "");
    return sub(next, "export function admitCapture(options = {}, carried = null) {\n  refuseDescription(options);\n  // exactRects and photoRects are capture-complete's: refused below by name, after the fidelity.\n  // webgpu only where the module has GPU stages (capture-complete); the lean and upload captures run on WebAssembly.\n  // A module without GPU stages says so in one line (9.0: capture-complete has no GPU code, his word 9 Dec 14:48).\n  if (Object.hasOwn(options, 'webgpu') && !(carried?.gpu ?? true)) throw fail('JXL_OPTIONS', `${shownEntry(carried.module)} runs without the GPU: remove webgpu`);\n  for (const key of Object.keys(options)) if (!Object.hasOwn(CAPTURE_TABLE, key) && key !== 'exactRects' && key !== 'photoRects' && !(key === 'webgpu' && (carried?.gpu ?? true))) throw unknownOption(key, options);\n  // The table checks readAs, maxPixels and effort in that order. Effort changes coding work only.\n  admitTable(options, CAPTURE_TABLE, null);\n  if (carried && options.effort > carried.top) throw fail('JXL_UNSUPPORTED', `${shownEntry(carried.module)} effort: 1-${carried.top}, or use ${carried.next}`);\n  // The option's check lives in primitives.mjs, so the lean capture file carries none of webgpu.mjs.\n  webgpuSetting(options.webgpu);\n  // A capture's device stages run at efforts GPU_FROM-9 only: 'required' below them would be a file written without a\n  // device, so it refuses (principle 7).\n  if (options.webgpu === 'required' && (options.effort ?? CAPTURE_DEFAULTS.effort) < GPU_FROM)\n    throw fail('JXL_WEBGPU', `capture efforts ${GPU_FROM}-9, or omit webgpu`);\n  // features: {firstRegion} alone, which capture refuses as not offered (capture.mjs).\n  if (options.features !== undefined && (!options.features || typeof options.features !== 'object' || Array.isArray(options.features) || Object.keys(options.features).some(key => key !== 'firstRegion')))\n    throw fail('JXL_OPTIONS', 'features: {firstRegion}');\n  // The fidelity first: a quality's refusal names what the caller asked for (S15 2152Z).\n  const maxError = captureFidelity(options.fidelity);\n  // exactRects and photoRects shape lossy photos (rapier-jxl/capture-complete); this module codes every pixel exact.\n  admitTable(options, CAPTURE_RECTS_TABLE, null);\n  return maxError;\n}", "export function admitCapture(options = {}) {\n  refuseDescription(options);\n  if (options.webgpu !== undefined) throw fail('JXL_OPTIONS', 'jpegxl/capture runs without the GPU: remove webgpu');\n  for (const key of Object.keys(options)) if (!Object.hasOwn(CAPTURE_TABLE, key) && key !== 'exactRects' && key !== 'photoRects') throw unknownOption(key, options);\n  admitTable(options, CAPTURE_TABLE);\n  if (options.effort > 5) throw fail('JXL_UNSUPPORTED', 'jpegxl/capture effort: 1-5, or use jpegxl/capture-complete');\n  if (options.features !== undefined && (!options.features || typeof options.features !== 'object' || Array.isArray(options.features) || Object.keys(options.features).some(key => key !== 'firstRegion')))\n    throw fail('JXL_OPTIONS', 'features: {firstRegion}');\n  const maxError = captureFidelity(options.fidelity);\n  admitTable(options, CAPTURE_RECTS_TABLE);\n  return maxError;\n}");
  }
  if (path.endsWith("/v7/capture-steps.mjs")) {
    let next = sub(text, "export function captureSteps(carried, tools) {\n  return Object.freeze({id: 'capture:' + carried.module,", "export function captureSteps() {\n  return Object.freeze({id: 'capture:rapier-jxl/capture',");
    next = sub(next, "const maxError = admitCapture(options, carried), effort = options.effort ?? 3;", "const maxError = admitCapture(options), effort = options.effort ?? 3;");
    next = sub(next, "      dimensions(width, height, pixelLimit(options.maxPixels));", "      dimensions(width, height);");
    return sub(next, ", ...(tools && {[CAPTURE_TOOLS]: tools})", "");
  }
  if (path.endsWith("/v7/defaults.mjs")) {
    let next = sub(text, "const PHOTO_FIDELITY = /* @__PURE__ */ Object.freeze({quality: 90});\nexport const ENCODE_DEFAULTS = /* @__PURE__ */ Object.freeze({effort: 7, fidelity: PHOTO_FIDELITY});\nexport const UPLOAD_DEFAULTS = /* @__PURE__ */ Object.freeze({effort: 3, fidelity: PHOTO_FIDELITY});", "export const ENCODE_DEFAULTS = null, UPLOAD_DEFAULTS = null;");
    next = sub(next, "export const TEN_DEFAULTS = /* @__PURE__ */ Object.freeze({effort: 7, fidelity: PHOTO_FIDELITY});\nexport const JPEG_DEFAULTS = /* @__PURE__ */ Object.freeze({effort: ENCODE_DEFAULTS.effort});", "export const TEN_DEFAULTS = null, JPEG_DEFAULTS = null;");
    return next;
  }
  if (path.endsWith("/v7/ownership.mjs")) {
    let next = sub(text, 'export const SNAPSHOTS = new WeakMap();', 'export const SNAPSHOTS = /* @__PURE__ */ new WeakMap();');
    next = sub(next, 'export const HANDED = new WeakSet();', 'export const HANDED = /* @__PURE__ */ new WeakSet();');
    next = sub(next, 'const constructors = {', 'const constructors = null && {');
    return sub(next, "export const withCost = (value, cost) => { SNAPSHOTS.set(value, cost); return value; };", "export const withCost = value => value;");
  }
  if (path.endsWith("/v7/surface.mjs")) {
    let next = sub(text, "import {withCost, DEFAULT_INPUT_BYTES} from './ownership.mjs';\n", "");
    next = sub(next, "filePassed, ", "");
    next = sub(next, "filePassed(data) ?? RGBA", "RGBA");
    next = sub(next,
      '  const {maxPixels = PIXELS, maxPendingBytes = DEFAULT_INPUT_BYTES, retainedBytes = 0, admitSurface, readAs: requested, half: halfAllowed = false, deferPacked = false} = options;',
      '  const {maxPixels = PIXELS, readAs: requested} = options, halfAllowed = false, deferPacked = false;');
    next = sub(next, "    admitSurface?.({width, height, byteLength: data.byteLength, colorSpace});\n", "");
    next = sub(next, "  const admit = byteLength => {\n    admitSurface?.({width, height, byteLength});\n    if (byteLength + retainedBytes > maxPendingBytes) throw fail('JXL_MEMORY', \"image: raise maxPendingBytes\");\n  };\n  admit(width * height * 4);\n", "");
    next = sub(next, "  if (half) admit(width * height * 8);\n", "");
    return sub(next, "withCost(direct.data, direct.data.byteLength); ", "");
  }
  if (path.endsWith("/v7/canvas-2d.mjs")) {
    let next = sub(text, "import {withCost} from './ownership.mjs';\n", "");
    next = sub(next, 'export function copy2d(from, width, height, colorSpace, onCanvas, half = false) {', 'export function copy2d(from, width, height, colorSpace, onCanvas) { const half = false;');
    next = sub(next, "export function read2d(context, width, height, requested, half, message = 'canvas read: redraw or RGBA pixels') {", "export function read2d(context, width, height, requested, _half, message = 'canvas read: redraw or RGBA pixels') { const half = false;");
    return sub(next, "  withCost(data, data.byteLength);\n", "");
  }
  if (path.endsWith("/v7/input-native.mjs")) {
    let next = sub(text, "filePassed, ", "");
    next = sub(next, "  const passed = filePassed(input);\n  if (passed) return passed;\n", "");
    next = sub(next, "filePassed(result.data) ?? ", "");
    next = sub(next, "export function pixels(input, options, maxPixels, half = false) {", "export function pixels(input, options, maxPixels) { const half = false;");
    return sub(next, "export async function nativeBitmap(input, options, hooks, policy) {\n  const prepared = await policy?.prepare?.();\n  // A call canceled while the file was inspected never starts the native decode.\n  check(hooks.signal);\n  if (typeof createImageBitmap !== 'function' || typeof OffscreenCanvas !== 'function')\n    throw fail('JXL_PLATFORM', 'image decoder: unavailable; ' + (policy?.platform?.() ?? 'use 8-bit RGBA pixels'));\n  let bitmap;\n  try {\n    const source = policy?.blob?.(prepared) ?? input, region = policy?.region;\n    bitmap = await abortable(region ? createImageBitmap(source, region.x, region.y, region.width, region.height, {imageOrientation: 'from-image'})\n      : createImageBitmap(source, {imageOrientation: 'from-image'}), hooks.signal, value => value.close());\n  }\n  catch (cause) { check(hooks.signal); throw Object.assign(fail('JXL_INPUT', policy?.failure?.(prepared) ?? 'image decode: complete file or RGBA pixels'), {cause}); }\n  try {\n    check(hooks.signal); dimensions(bitmap.width, bitmap.height, hooks.maxPixels);\n    policy?.admit?.(bitmap, prepared);\n    const picture = surface(bitmap, {maxPixels: hooks.maxPixels, readAs: options?.readAs});\n    return picture;\n  } finally { bitmap.close(); }\n}", "export async function nativeBitmap(input, options, hooks) {\n  check(hooks.signal);\n  if (typeof createImageBitmap !== 'function' || typeof OffscreenCanvas !== 'function')\n    throw fail('JXL_PLATFORM', 'image decoder: unavailable; use 8-bit RGBA pixels');\n  let bitmap;\n  try {\n    bitmap = await abortable(createImageBitmap(input, {imageOrientation: 'from-image'}), hooks.signal, value => value.close());\n  }\n  catch (cause) { check(hooks.signal); throw Object.assign(fail('JXL_INPUT', 'image decode: complete file or RGBA pixels'), {cause}); }\n  try {\n    check(hooks.signal); dimensions(bitmap.width, bitmap.height, hooks.maxPixels);\n    return surface(bitmap, {maxPixels: hooks.maxPixels, readAs: options?.readAs});\n  } finally { bitmap.close(); }\n}");
  }
  if (path.endsWith("/v7/result-reference.mjs")) {
    let next = text;
    next = sub(next, "import {CAPTURE_PROTECTION} from '../capture-protection.mjs';\n", "");
    next = sub(next, "OPTION_SYMBOLS.add(CAPTURE_PROTECTION);\n", "");
    next = sub(next, "  if (reference !== undefined) options?.[CAPTURE_PROTECTION]?.bind(reference, source);\n", "");
    next = sub(next, "export const DEVICE_RAN = /* @__PURE__ */ optionSymbol('device ran');", "export const DEVICE_RAN = null;");
    next = sub(next, "export const PROFILE_NAMED = /* @__PURE__ */ optionSymbol('profile named');", "export const PROFILE_NAMED = null;");
    return next;
  }
  if (path.endsWith("/v7/run-capture.mjs")) {
    let next = text;
    next = sub(next, "import {CAPTURE_PROTECTION} from '../capture-protection.mjs';\n", "");
    next = sub(next, "export async function runCapture(input, options, hooks) {\n  return runCaptureUsing(input, options, hooks, {maxError: admitCapture(options)}, exactCoder);\n}", "export async function runCapture(input, options, hooks) {\n  return runCaptureUsing(input, options, hooks, options.fidelity, exactCoder);\n}");
    next = sub(next, "          options[CAPTURE_PROTECTION]?.referenceRows(y, band); return band.data; };", "          return band.data; };");
    next = subAll(next, "if (captureExact(result)) options[CAPTURE_PROTECTION]?.full(result, width, height);\n", "");
    next = sub(next, "    if (captureExact(part)) coding[CAPTURE_PROTECTION]?.full(part, width, count);\n", "");
    next = sub(next, "  coding[CAPTURE_PROTECTION]?.join(bytes, width, height, parts, rows);\n", "");
    next = sub(next, "  const {[RESULT_REFERENCE]: _reference, [DEVICE_RAN]: ran, fidelity: _fidelity, readAs: _readAs, maxPixels, [GROUPS]: groups, ...rest} = options;", "  const {[RESULT_REFERENCE]: _reference, fidelity: _fidelity, readAs: _readAs, maxPixels, [GROUPS]: groups, ...rest} = options, ran = undefined;");
    next = sub(next, "  const asked = rest.effort ?? CAPTURE_DEFAULTS.effort, needs = Boolean(coder.device) && rest.webgpu === 'required' && asked >= GPU_FROM;", "  const needs = false;");
    next = sub(next, "    hooks.onPicture?.(picture);\n", "");
    next = sub(next, "    const coding = {...rest, askedEffort: asked, ...fidelity, colorSpace, signal: hooks.signal};", "    const coding = {...rest, ...fidelity, colorSpace, signal: hooks.signal};");
    next = sub(next, "      const output = step.value?.photoOutput === true;", "      const output = false;");
    next = sub(next, "      else if (step.value.ahead) reply = answer(step.value);\n", "");
    next = sub(next, "    const selected = page?.band(band, i), writer = selected?.coder ?? coder, options = selected?.options ?? band;", "    const writer = coder, options = band;");
    next = sub(next, "import {GPU_FROM} from './capture-levels.mjs';\n", "");
    next = sub(next, "import {CAPTURE_FACTS} from './capture-facts.mjs';\n", "");
    next = sub(next, "export const exactCoderWith = tools => ({...exactCoder, tools});", "export const exactCoderWith = null;");
    next = sub(next, "  } finally {\n    try { await answer?.retire?.(); } catch (error) { if (!failed) throw error; }\n  }", "  }");
    next = sub(next, "const helped = (coder, answer, groups, signal) => {\n  if (!groups || !coder.steps) return answer;\n  // A region or atlas may be written ahead while the page's DCT runs. Its await belongs to these helpers, not to the GPU\n  // answerer (whose required-device policy applies only to its own work). A driver that stops also stops its outstanding jobs.\n  const pending = (typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__ === true) ? null : new Map();\n  return Object.assign(value => {\n    if (!(typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__ === true)) {\n      const held = pending.get(value.await);\n      if (held) { pending.delete(value.await); held.request.promoted = true; held.request.promote?.(); return value.await; }\n    }\n    const request = value.groups ?? (!(typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__ === true) && Array.isArray(value.regions) && {regions: value.regions, ...(value.ahead && {ahead: true})});\n    if (!request) return answer ? answer(value) : null;\n    if ((typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__ === true) || !value.ahead) return groups(request, signal);\n    const controller = new AbortController(), stop = () => controller.abort(signal?.reason);\n    if (signal?.aborted) stop(); else signal?.addEventListener('abort', stop, {once: true});\n    let promise;\n    try { promise = Promise.resolve(groups(request, controller.signal)); }\n    catch (error) { signal?.removeEventListener?.('abort', stop); throw error; }\n    promise = promise.finally(() => signal?.removeEventListener?.('abort', stop));\n    promise.catch(() => {}); pending.set(promise, {controller, request}); return promise;\n  }, {options: {...answer?.options, [CAPTURE_HELPERS]: true}, async retire() {\n    let failed = false, failure;\n    if (!(typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__ === true)) {\n      for (const {controller} of pending.values()) try { controller.abort(); }\n      catch (error) { if (!failed) { failed = true; failure = error; } }\n      pending.clear();\n    }\n    try { await answer?.retire?.(); } catch (error) { if (!failed) { failed = true; failure = error; } }\n    if (failed) throw failure;\n  }});\n};", "const helped = (groups, signal) => groups ? Object.assign(value => value.groups ? groups(value.groups, signal) : null, {options: {[CAPTURE_HELPERS]: true}}) : undefined;");
    next = subAll(next, "const answer = helped(coder, await ((typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__ === true) ? undefined : coder.answerer?.(coding, width * height, ran)), groups, hooks.signal);", "const answer = helped(groups, hooks.signal);");
    next = sub(next, "  const facts = {bands: 1};\n  // Efforts 1 to 4 take the small-picture coding. Higher efforts keep its effort-4 file where smaller.\n  fidelity = {...fidelity, [CAPTURE_FACTS]: facts, small: true};", "  fidelity = {...fidelity, small: true};");
    next = subAll(next, "return finished(result, hooks, facts);", "return finished(result, hooks);");
    next = subAll(next, "  coding[CAPTURE_FACTS].bands = Math.ceil(height / rows);\n", "");
    next = sub(next, "    page?.scan(data, y, count);\n", "");
    next = sub(next, "  if (!page?.photos() && !(coding.maxError > 0)) return oneFrame(read, width, height, coding, shape, hooks, answer);\n  const prepared = page && await page.prepare(shape);\n  if (prepared?.bytes) return prepared.bytes;\n  shape = prepared?.shape ?? shape;", "  if (!(coding.maxError > 0)) return oneFrame(read, width, height, coding, shape, hooks, answer);");
    next = sub(next, "  return page ? page.finish(bytes, parts) : bytes;", "  return bytes;");
    next = sub(next, "    const steps = bandGroupSteps(data, width, count, level, shape, coding[CAPTURE_TOOLS], answer?.options?.[CAPTURE_HELPERS] === true);", "    const steps = bandGroupSteps(data, width, count, level, shape, !!answer);");
    next = sub(next, "export function finished(result, hooks, facts) {\n  check(hooks.signal); hooks.onEncoded?.({exact: captureExact(result), ...facts});", "export function finished(result, hooks) {\n  check(hooks.signal); hooks.onEncoded?.({exact: captureExact(result)});");
    return next;
  }
  if (path.endsWith("/v7/result-operation.mjs")) {
    let next = sub(text, "import {DRIVE} from './drive.mjs';\n", "");
    next = sub(next, "import {own} from './ownership.mjs';\n", "");
    next = sub(next, "import {publicVocabulary} from './encode-options.mjs';\n", "");
    next = sub(next, "import {RESULT_REFERENCE, RAW_OPERATION, PROFILE_NAMED, DEVICE_RAN, keptOf} from './result-reference.mjs';\nexport {RESULT_REFERENCE, RAW_OPERATION, resultReference, resultFacts} from './result-reference.mjs';",
      "import {RESULT_REFERENCE} from './result-reference.mjs';\nexport {RESULT_REFERENCE, resultReference} from './result-reference.mjs';");
    next = sub(next, "  if (isPlainRecord(fid.quality)) fid.quality = snapshotOptions(fid.quality, 'quality', [], true);\n", "");
    next = sub(next, "export function completionOptions(given, capture = false) {", "export function completionOptions(given) {");
    next = sub(next, "  options = publicVocabulary(options);", "  if ('firstRegion' in options) { const {firstRegion, ...rest} = options; options = firstRegion === undefined ? rest : {...rest, features: {firstRegion}}; }");
    next = sub(next, "  if (capture) options[CAPTURE_RECORD] = record => { encoded = record; };", "  options[CAPTURE_RECORD] = record => { encoded = record; };");
    next = sub(next, "export function resultOperationWith(record, raw, {format = 'jxl', fidelity: defaultFidelity = {quality: 90}, kept, capture = false, device = false} = {}) {\n  const invoke = async (input, completion, helpers) => {\n    const options = completion.options, readAs = options.readAs;\n    let reference, readSpace;\n    const facts = {...(kept && {kept}), ...(device && {usedWebGPU: false})};\n    options[RESULT_REFERENCE] = (picture, _original, recorded) => {\n      if (picture !== undefined) {\n        // The space the picture was read in, which readAs names in the record: a browser with no Display P3 canvas\n        // (Firefox) reads sRGB however readAs asks, and the record says the space written (ruling 72).\n        if (picture?.colorSpace === 'srgb' || picture?.colorSpace === 'display-p3') readSpace = picture.colorSpace;\n        reference = Number.isSafeInteger(picture.width) && Number.isSafeInteger(picture.height)\n          ? {width: picture.width, height: picture.height, ...(picture.orientation !== undefined && {orientation: picture.orientation})} : picture;\n      }\n      if (recorded) Object.assign(facts, recorded);\n    };\n    if (device) options[DEVICE_RAN] = () => { facts.usedWebGPU = true; };\n    const run = helpers && raw[DRIVE];\n    let callInput = input; input = null;\n    const pending = run ? run(callInput, options, helpers) : raw(callInput, options);\n    callInput = null;\n    const bytes = await pending;\n    const fidelity = own(options.fidelity ?? defaultFidelity);\n    check(options.signal);\n    if (!reference) throw fail('JXL_INTERNAL', 'result-operation:dimensions');\n    if (capture) {\n      facts.kept = completion.encoded?.exact ? 'pixels' : 'lossy';\n      if (completion.encoded?.textMarks) facts.textMarks = completion.encoded.textMarks;\n      if (completion.encoded?.measurements && !facts.measurements) facts.measurements = completion.encoded.measurements;\n      if (completion.encoded?.lexer && !facts.lexer) facts.lexer = completion.encoded.lexer;\n    }\n    if (facts.kept !== undefined) facts.kept = keptOf(facts);\n    delete facts[PROFILE_NAMED];\n    const result = await record(bytes, reference, {fidelity, format, readAs: readAs && (readSpace ?? readAs), ...facts, signal: options.signal, owned: true});\n    await completion.finish();\n    return result;\n  };\n  // The caller's own abort reason reaches it as it is, whatever it carries (as offline.mjs and the queue pass it); the\n  // signal is the one the call's options were read for, never read again.\n  const settle = (input, given, helpers) => {\n    let completion, held = input;\n    input = null;\n    return withinCall(() => { const v = held; held = null; return invoke(v, completion = completionOptions(given, capture), helpers); })\n      .then(result => { check(completion.options.signal); return result; }, error => {\n        // A queue rejects with the signal's reason itself, unmarked: that value is the caller's and passes as it is.\n        let reason; try { reason = completion?.options?.signal?.reason; } catch {}\n        throw error !== undefined && error === reason ? error : declared(error);\n      });\n  };\n  const operation = (input, options) => settle(input, options);\n  operation[RAW_OPERATION] = raw;\n  operation[DRIVE] = (input, options, helpers) => settle(input, options, helpers);\n  return operation;\n}", "export function resultOperationWith(record, raw) {\n  const invoke = async (input, completion) => {\n    const options = completion.options, readAs = options.readAs;\n    let reference, readSpace;\n    options[RESULT_REFERENCE] = picture => {\n      if (picture !== undefined) {\n        if (picture?.colorSpace === 'srgb' || picture?.colorSpace === 'display-p3') readSpace = picture.colorSpace;\n        reference = Number.isSafeInteger(picture.width) && Number.isSafeInteger(picture.height)\n          ? {width: picture.width, height: picture.height} : picture;\n      }\n    };\n    let callInput = input; input = null;\n    const pending = raw(callInput, options);\n    callInput = null;\n    const bytes = await pending, fid = options.fidelity ?? 'exact';\n    const fidelity = fid && typeof fid === 'object' ? {...fid} : fid;\n    check(options.signal);\n    if (!reference) throw fail('JXL_INTERNAL', 'result-operation:dimensions');\n    const kept = completion.encoded?.exact ? 'pixels' : 'lossy';\n    const result = await record(bytes, reference, {fidelity, readAs: readAs && (readSpace ?? readAs), kept, signal: options.signal});\n    await completion.finish();\n    return result;\n  };\n  return (input, given) => {\n    let completion, held = input;\n    input = null;\n    return withinCall(() => { const v = held; held = null; return invoke(v, completion = completionOptions(given)); })\n      .then(result => { check(completion.options.signal); return result; }, error => {\n        let reason; try { reason = completion?.options?.signal?.reason; } catch {}\n        throw error !== undefined && error === reason ? error : declared(error);\n      });\n  };\n}");
    return next;
  }
  if (path.endsWith("/v7/result-record.mjs")) {
    let next = sub(text, "import {copyBytes} from './bytes.mjs';\nimport {own} from './ownership.mjs';\n", "const copyBytes = null, own = null;\n");
    next = sub(next, "export const unmeasuredResult = (bytes, reference, options) => imageResultRecord(bytes, reference, options, noMeasurements, captureResultFidelity);",
      "export async function unmeasuredResult(bytes, reference, options = {}) {\n  const {signal} = options;\n  check(signal);\n  const rawFid = options.fidelity, fidelity = captureFidelity(rawFid) === 0 ? 'exact' : rawFid && typeof rawFid === 'object' ? {...rawFid} : rawFid;\n  const width = reference?.width, height = reference?.height;\n  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1)\n    throw fail('JXL_INTERNAL', 'result-record:image-2');\n  if (!(bytes instanceof Uint8Array) || !bytes.length) throw fail('JXL_INTERNAL', 'result-record:empty');\n  const kept = options.kept ?? (fidelity === 'exact' ? 'pixels' : 'lossy');\n  const reason = fidelity === 'exact' && kept === 'lossy' ? targetMiss('lossy output: does not preserve exact samples') : undefined;\n  check(signal);\n  return {bytes, width, height, format: 'jxl', source: null, fidelity, ...(options.readAs && {readAs: options.readAs}), kept, meetsTarget: !reason, measurements: [], ...(reason && {reason})};\n}");
    next = sub(next, "export const exactResult = ", "export const exactResult = null; const _unusedExactResult = ");
    next = sub(next, 'export function resultJSON(result) {', 'export const resultJSON = null; function _unusedResultJSON(result) {');
    return next;
  }
  if (path.endsWith("/v7/module-roles.mjs")) {
    let next = sub(text, "import {configuredDecoder} from '../decoder-setting.mjs';\n", "");
    next = sub(next, "const MOVES = ['encode', 'fit', 'variants', 'capture'];\n", "");
    next = sub(next, "export function inPlace(name, raw, {gpu = false, webgpu = !!gpu, pool, url, prepareOp, runtime: own, requiresCaller} = {}) {",
      "export function inPlace(name, raw) {\n  const gpu = false, webgpu = false, pool = null, url = null, prepareOp = undefined, own = null, requiresCaller = null;");
    next = sub(next, "    pixelLimit(config.maxPixels); webgpuSetting(config.webgpu);", "    pixelLimit(config.maxPixels);");
    next = sub(next, "  const close = () => {\n    if (closing) return closing;\n    const ending = owner, taking = [...admissions], reason = shut(), held = !(typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__ === true) ? retirement : null;\n    owner = {};\n    for (const admission of taking) admission.cancel(reason);\n    // Only admissions still reading their kind are joined: an active callback may itself return close().\n    return closing = (async () => {\n      await Promise.all(taking.map(admission => admission.done));\n      const results = await Promise.allSettled([held?.promise, !(typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__ === true) && runtime && release(ending, true)]);\n      if (!(typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__ === true)) {\n        const failure = results.find(result => result.status === 'rejected');\n        if (failure) throw failure.reason;\n        if (retirement === held) retirement = null;\n      }\n    })().finally(() => { closing = null; });\n  };",
      "  const close = () => {\n    if (closing) return closing;\n    const taking = [...admissions], reason = shut();\n    for (const admission of taking) admission.cancel(reason);\n    return closing = Promise.all(taking.map(admission => admission.done)).then(() => {}).finally(() => { closing = null; });\n  };");
    next = sub(next, "          const alone = running === 1;\n          if (!(typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__ === true)) {\n            // A caller-owned source can contain an iterator method that structured cloning would discard.\n            lane = op !== 'prepare' && helps && !!helpers && !first && !alone && lanes < helpers.count && !hostRead && !requiresCaller?.(input);\n            if (lane) lanes++;\n          }\n          const hooks = {signal: options.signal, onProgress: options.onProgress, onEncoded: options.onEncoded,\n            maxPixels: config.maxPixels, webgpu: config.webgpu, helpers, owner: heldOwner, owned: false, lane, alone};",
      "          const hooks = {signal: options.signal, onProgress: options.onProgress, onEncoded: options.onEncoded, maxPixels: config.maxPixels, owned: false};");
    next = sub(next, "    return Object.defineProperties(MOVES.includes(op) ? handing(call) : call, Object.getOwnPropertyDescriptors(fn));",
      "    return Object.defineProperties(op === 'capture' ? handing(call) : call, Object.getOwnPropertyDescriptors(fn));");
    return next;
  }
  if (path.endsWith("/v7/module-runtime.mjs")) {
    let next = sub(text, "import {DRIVE} from './drive.mjs';\n", "");
    next = sub(next, "import {RETAIN_INPUT, MAX_PENDING_BYTES} from './ownership.mjs';\n", "");
    next = sub(next, "import {hasWasmModule, suppliedWasm} from '../wasm-modules.mjs';\n", "const hasWasmModule = null, suppliedWasm = null;\n");
    next = sub(next, "export function moduleRuntime(module, {name, gpu = false, helpers, helper: file, ready} = {}) {",
      "export function moduleRuntime(module, {name} = {}) {\n  const gpu = false, helpers = null, file = null, ready = null;");
    next = sub(next, "...(hooks.onFrame && {onFrame: hooks.onFrame}), ", "");
    next = sub(next, "      const takes = module.prepare?.operations;\n      return module.prepare?.(takes ? (takes.includes(operation) ? operation : takes[0]) : undefined);\n    },\n    // The owner's helpers end, whichever codec's jobs started this runner's pool; `final` (close()) for good.\n    async release(owner, final = false) {\n      if (!(typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__ === true)) {\n        if (final) closed.add(owner);\n        if (pool) await (await pool).closeHelpers(owner, final);\n      }",
      "      return module.prepare();");
    return next;
  }
  if (path.endsWith("/v7/worker-runtime.mjs")) {
    let next = sub(text, "export function install(port, pending = [], runtime) {", "export function install(port, _pending, runtime) {");
    next = sub(next, "  let here = false, configurationError;\n  const owner = {}, running = new Map();", "  let configurationError;\n  const running = new Map();");
    next = sub(next, "    if (message.id !== undefined || typeof message.prepare === 'string') {\n      if ((typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true) && typeof message.onGpu === 'boolean') globalThis.__RAPIER_JXL_PHONE_GPU = message.onGpu;\n      else if ((typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true) && globalThis.__RAPIER_JXL_PHONE_GPU !== undefined) delete globalThis.__RAPIER_JXL_PHONE_GPU;\n      if (typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true) {\n        if (message.smallPics === false) globalThis.__RAPIER_JXL_SMALL_PICTURES = false;\n        else if (globalThis.__RAPIER_JXL_SMALL_PICTURES !== undefined) delete globalThis.__RAPIER_JXL_SMALL_PICTURES;\n        if (message.jpegRecomp === false) globalThis.__RAPIER_JXL_JPEG_RECOMPRESS = false;\n        else if (globalThis.__RAPIER_JXL_JPEG_RECOMPRESS !== undefined) delete globalThis.__RAPIER_JXL_JPEG_RECOMPRESS;\n        if (message.CHROMA_SCALE === false) globalThis.__RAPIER_JXL_CHROMA_SCALE = false;\n        else if (globalThis.__RAPIER_JXL_CHROMA_SCALE !== undefined) delete globalThis.__RAPIER_JXL_CHROMA_SCALE;\n        if (message.CHROMA_DZ === false) globalThis.__RAPIER_JXL_CHROMA_DZ = false;\n        else if (globalThis.__RAPIER_JXL_CHROMA_DZ !== undefined) delete globalThis.__RAPIER_JXL_CHROMA_DZ;\n      }\n    }\n", '');
    next = sub(next, "      prepare(message.prepare, {webgpu: message.webgpu, owner, helpers: message.helpers})", "      prepare(message.prepare)");
    next = sub(next, "    if (message.frameAck !== undefined) { const job = running.get(message.id); if (job) { job.undelivered--; const wake = job.frameWake; job.frameWake = null; wake?.(); } return; }\n", '');
    next = sub(next, "    if (message.inputAck !== undefined) {\n      const job = running.get(message.id), waiting = job?.waiting;\n      if (waiting?.sequence === message.inputAck) {\n        job.waiting = null;\n        message.ok === true ? waiting.resolve() : waiting.reject(Object.assign(new Error(message.error?.message || 'input reservation'), {code: message.error?.code || 'JXL_WORKER'}));\n      }\n      return;\n    }\n", '');
    next = sub(next, "    const {id, operation, options, maxPixels, maxPendingBytes, helpers, webgpu, lane, alone} = message;\n    // Last guard: the page posted a bitmap or frame and this worker did not receive one. Fail the job. No second try.\n    if (message.bitmap === true && !arrived) { reply(id, Object.assign(new Error(\"bitmap: live transfer required\"), {code: 'JXL_INPUT'})); return; }\n    const beside = lane === 1 && helpers && running.size - here < helpers.count;\n    if (running.has(id) || (here && !beside)) { reply(id, Object.assign(new Error(\"worker: active operation\"), {code: 'JXL_BUSY'})); return; }",
      "    const {id, operation, options, maxPixels, webgpu} = message;\n    if (message.bitmap === true && !arrived) { reply(id, Object.assign(new Error(\"bitmap: live transfer required\"), {code: 'JXL_INPUT'})); return; }\n    if (running.size) { reply(id, Object.assign(new Error(\"worker: active operation\"), {code: 'JXL_BUSY'})); return; }");
    next = sub(next,
      "    const job = {controller, sequence: 0, waiting: null, undelivered: 0, frameWake: null, frameSequence: 0};\n    // onFrame crosses the port as one message a frame. The decode waits here, so frames never\n    // pile up in the page (backpressure), and an abort ends the wait and then the decode.\n    const frames = message.frames === true ? async (frame, index) => {\n      controller.signal.throwIfAborted();\n      job.undelivered++;\n      // Copied, never transferred: the decoder keeps its last frame for the result.\n      port.postMessage({id, frame, frameIndex: index, frameSequence: ++job.frameSequence});\n      while (job.undelivered >= FRAME_WINDOW && !controller.signal.aborted) await new Promise(resolve => { job.frameWake = resolve; });\n      controller.signal.throwIfAborted();\n    } : undefined;\n    controller.signal.addEventListener('abort', () => { const wake = job.frameWake; job.frameWake = null; wake?.(); }, {once: true});\n    running.set(id, job);\n    const stopInput = () => { const waiting = job.waiting; job.waiting = null; waiting?.reject(controller.signal.reason ?? abortError()); };\n    controller.signal.addEventListener('abort', stopInput, {once: true});\n    const retainInput = bytes => new Promise((resolve, reject) => {\n      if (controller.signal.aborted) { reject(controller.signal.reason); return; }\n      const sequence = ++job.sequence;\n      job.waiting = {sequence, resolve, reject};\n      try { port.postMessage({id, inputBytes: bytes, inputSequence: sequence}); }\n      catch (error) { job.waiting = null; reject(error); }\n    });\n    if (!beside) here = true;\n    const done = () => { stopInput(); controller.signal.removeEventListener('abort', stopInput); running.delete(id); if (!beside) here = false; };\n    handed = true;\n    Promise.resolve().then(() => run(operation, input, options, {maxPixels, maxPendingBytes, retainInput, helpers, webgpu, owner, owned: true, lane: beside ? 1 : 0, alone, signal: controller.signal, ...(frames && {onFrame: frames}), onProgress: progress => port.postMessage({id, progress})}))",
      "    running.set(id, {controller});\n    const done = () => { running.delete(id); };\n    handed = true;\n    Promise.resolve().then(() => run(operation, input, options, {maxPixels, webgpu, owned: true, signal: controller.signal, onProgress: progress => port.postMessage({id, progress})}))");
    next = sub(next, "  for (const message of pending) receive(message);\n", "");
    return next;
  }
  if (path.endsWith("/frame.mjs")) {
    return sub(text, "import {signalFields} from './color-signal.mjs';\n", "const signalFields = null;\n");
  }
  if (path.endsWith("/capture-band-frame.mjs")) {
    let next = sub(text, "import {captureGroupBytes, CAPTURE_TOOLS_LEAN} from './capture-codec.mjs';", "import {captureGroupBytes} from './capture-codec.mjs';");
    next = sub(next, "export function* bandGroupSteps(data, width, rows, level, shape, tools = CAPTURE_TOOLS_LEAN, helpers = false) {", "export function* bandGroupSteps(data, width, rows, level, shape, helpers = false) {");
    next = sub(next, "captureGroupBytes(data, width, rects[i], level, whole, tools)", "captureGroupBytes(data, width, rects[i], level, whole)");
    return next;
  }
  if (path.endsWith("/v7/capture-module.mjs")) {
    let next = sub(text, "import {CAPTURE_LEAN, carriedBy} from './capture-levels.mjs';\n", "");
    return sub(next, "captureSteps(carriedBy('rapier-jxl/capture', CAPTURE_LEAN))", "captureSteps()");
  }
  if (path.endsWith("/v7/capture-core.mjs")) {
    let next = sub(text, "import {CAPTURE_LEAN, carriedBy} from './capture-levels.mjs';\n", "");
    next = sub(next, "filePassed, ", "");
    next = sub(next, "const LEAN = carriedBy('rapier-jxl/capture', CAPTURE_LEAN);\nconst exactDriver = {admit: options => ({maxError: admitCapture(options, LEAN)}), run: runCapture};\n// The photographic entry supplies its fidelity admission and coder; acquisition, early validation and custody stay here.\n// An error that is the admitted signal's reason passes as it is; options.signal is read once, at admission (hostile-82 O04).\nexport const captureWith = (readTexture, driver = exactDriver, record = unmeasuredResult, device = false) => resultOperationWith(record, (input, options) => {\n  return captureHere(input, options, readTexture, driver);\n}, {fidelity: 'exact', capture: true, device});\nconst RECT = ['x', 'y', 'width', 'height', 'solidText', 'edge'];\nasync function captureHere(input, options = {}, readTexture, driver) {", "export const captureWith = () => resultOperationWith(unmeasuredResult, (input, options) => captureHere(input, options));\nconst RECT = null;\nasync function captureHere(input, options = {}) {");
    next = sub(next, "  rest.fidelity = driver.admit(rest);", "  rest.fidelity = {maxError: admitCapture(rest)};");
    next = sub(next, "  let normalizedRects;\n  const rectangles = !(typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__ === true) && driver.rectangles && (rest.exactRects !== undefined || rest.photoRects !== undefined || rest.withoutText !== undefined)\n    ? ({width, height}) => {\n      if (normalizedRects?.width === width && normalizedRects?.height === height) return;\n      Object.assign(rest, driver.rectangles(rest, width, height));\n      // Only this owned call can certify its arrays. A surface/texture callback and the runner reuse that same work.\n      normalizedRects = {width, height, normalize: driver.rectangles, exactRects: rest.exactRects, photoRects: rest.photoRects};\n    } : undefined;", "");
    next = sub(next, "if ((typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__ === true) || !readTexture) throw fail('JXL_UNSUPPORTED', \"texture: use jpegxl/capture-complete or jpegxl/max\");\n    // The reader validates the texture's shape and description before this acquisition callback.\n    input = await abortable(readTexture(input, maxPixels, rectangles && (take => { rectangles(input.texture); return take(); })), signal);", "throw fail('JXL_UNSUPPORTED', \"texture: use jpegxl/capture-complete or jpegxl/max\");");
    next = sub(next, "    : journal ? journalPicture(input, maxPixels, rectangles)\n    : ownPixels(input, surface(input, {readAs: rest.readAs, maxPixels, admitSurface: rectangles}), maxPixels, rectangles);", "    : journal ? journalPicture(input, maxPixels)\n    : ownPixels(input, surface(input, {readAs: rest.readAs, maxPixels}), maxPixels);");
    next = sub(next, "  const bytes = await withArenaLease(signal, outsideArena => driver.run(owned, rest, {signal: signal ?? new AbortController().signal, onProgress: report, onEncoded: record, outsideArena,\n    ...(normalizedRects && {normalizedRects}), ...(journal && {journal})}));", "  const bytes = await withArenaLease(signal, outsideArena => runCapture(owned, rest, {signal: signal ?? new AbortController().signal, onProgress: report, onEncoded: record, outsideArena, ...(journal && {journal})}));");
    next = sub(next, "function journalPicture({data, width, height, colorSpace}, maxPixels, rectangles) {\n  dimensions(width, height, maxPixels);\n  const picture = {data, width, height, ...(colorSpace && {colorSpace})};\n  captureDomain(picture);\n  rectangles?.(picture);\n  return picture;\n}", "function journalPicture({data, width, height, colorSpace}, maxPixels) {\n  dimensions(width, height, maxPixels);\n  const picture = {data, width, height, ...(colorSpace && {colorSpace})};\n  captureDomain(picture);\n  return picture;\n}");
    next = sub(next, "function ownPixels(input, picture, maxPixels, rectangles) {\n  if (picture === input) throw fail('JXL_INPUT', filePassed(input) ?? unreadInput(input));", "function ownPixels(input, picture, maxPixels) {\n  if (picture === input) throw fail('JXL_INPUT', unreadInput(input));");
    next = sub(next, "  rectangles?.(picture);\n", "");
    return next;
  }
  if (path.endsWith("/kernel-call.mjs")) {
    let next = text;
    next = sub(next, "  const v = src?.arenaHandle ? src.view() : src;", "  const v = src;");
    next = sub(next, "  const d = dst?.arenaHandle ? dst.view() : dst;", "  const d = dst;");
    next = sub(next, "  const v = a.arenaHandle ? a.view() : a, len = n ?? v.length, kb = kernelBuffer();", "  const v = a, len = n ?? v.length, kb = kernelBuffer();");
    next = sub(next, "  const v = a?.arenaHandle ? a.view() : a, kb = kernelBuffer(), copy = kb && v.buffer === kb && new v.constructor(w * h * size);", "  const v = a, kb = kernelBuffer(), copy = kb && v.buffer === kb && new v.constructor(w * h * size);");
    next = sub(next, "export const out = (T, target, zero, n) => ArrayBuffer.isView(target) || target?.arenaHandle\n  ? [target.T ?? target.constructor, n ?? target.length, zero ? 1 : 0, n ?? target.length, target]", "export const out = (T, target, zero, n) => ArrayBuffer.isView(target)\n  ? [target.constructor, n ?? target.length, zero ? 1 : 0, n ?? target.length, target]");
    next = sub(next, "      specs[i] = !a || typeof a === 'number' || a.arenaHandle ? null", "      specs[i] = !a || typeof a === 'number' ? null");
    next = sub(next, "      } else callArgs[i] = a?.arenaHandle ? a.offset : (a ?? 0);", "      } else callArgs[i] = a ?? 0;");
    next = sub(next, "      res.push(s[4] ? ((s[4].arenaHandle ? s[4].view() : s[4]).set(got), s[4]) : views ? got : got.slice());", "      res.push(s[4] ? (s[4].set(got), s[4]) : views ? got : got.slice());");
    next = sub(next, "export const part = (T, a, size = 1) => a?.arenaHandle && a.T === T\n  ? at => a.offset + at * size * T.BYTES_PER_ELEMENT\n  : (at, n) => into(T, (a?.arenaHandle ? a.view() : a).subarray(at * size, (at + n) * size));", "export const part = (T, a, size = 1) => (at, n) => into(T, a.subarray(at * size, (at + n) * size));");
    next = sub(next, "export const partOut = (T, a, size = 1) => a?.arenaHandle && a.T === T\n  ? at => a.offset + at * size * T.BYTES_PER_ELEMENT\n  : Object.assign((at, n) => out(T, n * size), {to: a, size});", "export const partOut = (T, a, size = 1) => Object.assign((at, n) => out(T, n * size), {to: a, size});");
    next = sub(next, "        if (dst) (dst.arenaHandle ? dst.view() : dst).set(got[r], at * args[i].size);", "        if (dst) dst.set(got[r], at * args[i].size);");
    return next;
  }
  return text;
}
const stageTraceCache = new Map();
function stripStageTrace(text) {
  if (!text.includes('stage-trace.mjs')) return text;
  if (stageTraceCache.has(text)) return stageTraceCache.get(text);
  const initial = text;
  const pure = node => node.type === 'Literal' || node.type === 'Identifier' || node.type === 'ConditionalExpression' && [node.test, node.consequent, node.alternate].every(pure);
  for (;;) {
    const calls = [];
    (function walk(node) {
      if (!node || typeof node.type !== 'string') return;
      if (node.type === 'CallExpression' && node.callee.type === 'Identifier' &&
          (node.callee.name === 'timed' || node.callee.name === 'timedSteps') &&
          node.arguments.length === 2 && pure(node.arguments[0])) calls.push(node);
      for (const value of Object.values(node)) for (const child of Array.isArray(value) ? value : [value]) if (child && typeof child === 'object') walk(child);
    })(acorn.parse(text, {ecmaVersion: 'latest', sourceType: 'module'}));
    const inners = calls.filter(outer => !calls.some(inner => inner !== outer && inner.start >= outer.start && inner.end <= outer.end)).sort((a, b) => b.start - a.start);
    if (!inners.length) { stageTraceCache.set(initial, text); return text; }
    for (const call of inners) {
      const work = call.arguments[1];
      if (call.callee.name === 'timedSteps') {
        text = text.slice(0, call.start) + '(' + text.slice(work.start, work.end) + ')' + text.slice(call.end);
      } else {
        const arrow = work.type === 'ArrowFunctionExpression' && !work.params.length && !work.async && work.body.type !== 'BlockStatement';
        text = text.slice(0, call.start) + '(' + (arrow ? text.slice(work.body.start, work.body.end) + ')' : text.slice(work.start, work.end) + ')()') + text.slice(call.end);
      }
    }
  }
}
function foldUploadOnly(path, text) {
  const out = foldUploadBody(path, text);
  return process.env.JXL_STAGE_TRACE !== '1' && out.includes('stage-trace.mjs') ? stripStageTrace(out) : out;
}
function foldUploadBody(path, text) {
  if (path.endsWith('/photo-rebuild.mjs')) {
    let next0 = sub(text, "import {blockQuantField, mergedQuantField} from './quant-field-block.mjs';", 'const blockQuantField = () => 0, mergedQuantField = () => false;');
    next0 = sub(next0, "import {renderVarBlockFast} from './vardct-render.mjs';", 'const renderVarBlockFast = () => {};');
    next0 = sub(next0, "import {TRANSFORMS} from './vardct-transforms.mjs';", 'const TRANSFORMS = null;');
    next0 = sub(next0, 'export function enableRebuildGpu() { gpuEnabled = true; }', 'export const enableRebuildGpu = null;');
    next0 = sub(next0,
      'const TABLE_BYTES = [768, 768, 768, 768, 3072, 12288, 1536, 3072, 6144, 768, 768, 49152, 24576, 196608, 98304, 786432, 393216],',
      'const TABLE_BYTES = [768],');
    next0 = sub(next0,
      '    const t = table === 0 ? null : TRANSFORMS.find(item => item.table === table);',
      '    const t = null;');
    let next = sub(next0,
      '  const factor = upsample && rebuildableUpsampled(image) && !inputsOn && !renderedOn && !onlyList ? image.upsampling : 1;',
      '  const factor = 1;');
    next = sub(next, 'gamma: wantGamma = false, xyb: wantXYB = false, rendered = false, inputs = false, only = null, views = false, upsample = null, transform = null, sliceFrom = 0, sliceCount = -1} = {}) {',
      'views = false, sliceFrom = 0, sliceCount = -1} = {}) { const wantGamma = false, wantXYB = false, rendered = false, inputs = false, only = null, upsample = null, transform = null;');
    next = sub(next, '  const strategy = image.strategyData, fields = image.quantFields, n = width * height, cells = BW * BH;',
      '  const strategy = null, fields = null, n = width * height, cells = BW * BH;');
    next = sub(next, '  const pooledField = mergedQuantField(null, image);', '  const pooledField = false;');
    next = sub(next, '  const image = materialize(source.lazyStrategy || source.coefficientRows ? coded(source) : source);',
      '  const image = materialize(source.coefficientRows ? coded(source) : source);');
    next = sub(next, '  if (image.lazyStrategy) return image.lazyStrategy.materialize();\n', '');
    next = sub(next, '    const sharp = image.sharpness, hasBlocks = cMeta ? cMeta.length > 0 : full ? full.blocks.length > 0 : cells > 0;',
      '    const sharp = null, hasBlocks = true;');
    next = sub(next, '    const block8 = kernels.block8, blocks8 = kernels.blocks8;', '    const block8 = kernels.block8, blocks8 = null;');
    next = sub(next, 'function renderCells8(by0, by1, tTop, BW, width, height, dcGroupsX, groups, baseX, baseB, corrFactor, arenaByte, w0, uniformScale, fields, shift, gScale, b0, b1, b2, num, lf0, lf1, lf2, lf0Off, lf1Off, lf2Off, t0, t1, t2, rowBytes, basis8, block8, blocks8) {',
      'function renderCells8(by0, by1, tTop, BW, width, height, dcGroupsX, groups, baseX, baseB, corrFactor, arenaByte, w0, uniformScale, fields, shift, gScale, b0, b1, b2, num, lf0, lf1, lf2, lf0Off, lf1Off, lf2Off, t0, t1, t2, rowBytes, basis8, block8) { const blocks8 = null;');
    next = sub(next, '  if (factor !== 1) {', '  if (false) {');
    return sub(next,
      '  const up = upsample && image.upsampling > 1 && rebuildableUpsampled(image);\n  const ycbcr = !!image.ycbcr, width = up ? image.canvasWidth : image.width, height = up ? image.canvasHeight : image.height;\n  const made = rebuildPicture(image, {rgba: true, linear: !ycbcr, gamma: ycbcr, upsample});\n  return {rgba: made.rgba, native(origin = {x: 0, y: 0}) {\n    const out = ycbcr ? nativeGammaRGBA(made.gamma, width, height, origin) : nativeRGBA(made.linear, width, height, origin);\n    for (let at = 3; at < out.length; at += 4) out[at] = made.rgba[at];\n    return out;\n  }};',
      '  return {rgba: rebuildPicture(image, {rgba: true}).rgba};');
  }
  if (path.endsWith('/vardct-contexts.mjs')) {
    let next = sub(text,
      '  sizes: grey => (row, ord) => (grey && row ? 1 : row) * 2 + (ord ? 1 : 0),\n  sizesShared: () => (row, ord) => (row ? 2 : 0) + (ord ? 1 : 0),\n  sizes3: grey => (row, ord) => (grey && row ? 1 : row) * 3 + (ORDER_CLASS[ord] === 0 ? 0 : ORDER_CLASS[ord] === 2 ? 1 : 2),\n  sizes3Shared: () => (row, ord) => (row ? 3 : 0) + (ORDER_CLASS[ord] === 0 ? 0 : ORDER_CLASS[ord] === 2 ? 1 : 2),\n  sizesDc: grey => (row, ord, i, n) => {\n    const b = n <= 2 ? i : (i * 2 / n) | 0;\n    if (row === 0) return (ORDER_CLASS[ord] ? 2 : 0) + b;\n    if (grey) return 4 + (ORDER_CLASS[ord] ? 1 : 0);\n    return 4 + (row - 1) * 2 + (ORDER_CLASS[ord] ? 1 : 0);\n  },\n  fine: () => (row, ord, i, n) => (row * 8 + ORDER_CLASS[ord]) * n + i,\n',
      '');
    next = sub(next, "export function learn3DBlockContexts(comps, dcs, hshifts, vshifts, xsizeBlocks, ysizeBlocks, shapeSpec, sigCache = null, loadBand = null) {", 'export const learn3DBlockContexts = null; function _unusedLearn3DBlockContexts(comps, dcs, hshifts, vshifts, xsizeBlocks, ysizeBlocks, shapeSpec, sigCache = null, loadBand = null) {');
    return next;
  }
  if (path.endsWith('/vardct.mjs')) {
    let next = sub(text, "import {varDCTField, varDCTDCSpec, copyVarDCTDCRows, copyVarDCTSharpness, copyVarDCTStrategies, copyVarDCTStrategyFields, copyVarDCTFieldRows, copyVarDCTCorrelation, copyVarDCTAlphaRows, copyVarDCTQuantRows, rawStepShift, varDCTLFGeometry, varDCTLFMetadataShape} from './vardct-planes.mjs';",
      "import {varDCTField, varDCTDCSpec, copyVarDCTDCRows, copyVarDCTSharpness, copyVarDCTFieldRows, copyVarDCTCorrelation, copyVarDCTAlphaRows, copyVarDCTQuantRows, rawStepShift, varDCTLFGeometry, varDCTLFMetadataShape} from './vardct-planes.mjs';");
    next = sub(next, "import {mergedQuantField} from './quant-field-block.mjs';", 'const mergedQuantField = () => false;');
    next = sub(next,
      '      if (regionBlocks) copyVarDCTStrategies(regionBlocks, blocks);\n      if (jpeg.quantFields && regionBlocks) copyVarDCTStrategyFields(jpeg.quantFields, xsizeBlocks, shift, regionBlocks, blocks, 0, regionBlocks.length, mergedQuantField(null, jpeg));\n      else if (jpeg.quantFields) copyVarDCTFieldRows(jpeg.quantFields, xsizeBlocks, shift, x0, y0, rw, rh, blocks);',
      '      if (jpeg.quantFields) copyVarDCTFieldRows(jpeg.quantFields, xsizeBlocks, shift, x0, y0, rw, rh, blocks);');
    next = sub(next,
      '  const {width, height, components, alpha, auxiliary, xyb, strategyData, splineBits, useDCFrame, authoredOrderPasses} = jpeg, grey = components.length === 1;',
      '  const {width, height, components, alpha, xyb, authoredOrderPasses} = jpeg, auxiliary = null, strategyData = null, splineBits = null, useDCFrame = false, grey = components.length === 1;');
    next = sub(next, '  if (plan.lfGroup !== undefined) {', '  if (false) {');
    next = sub(next, '  if (!CAPTURE_PHOTO && plan.countGroups) {', '  if (false) {');
    next = sub(next, '  if (!CAPTURE_PHOTO && plan.writeGroups) {', '  if (false) {');
    next = sub(next, '  if (plan.estimate && codings.every(coding => coding.payloadBits !== undefined))', '  if (false)');
    next = sub(next,
      'export function coalescedColors(colors, cw, ch, x0, y0, rw, rh, blocks, luma, nonZero) {',
      'export const coalescedColors = null; function _unusedCoalescedColors(colors, cw, ch, x0, y0, rw, rh, blocks, luma, nonZero) {');
    next = sub(next,
      '    const coalesced = lfCoder?.coalesceCfl && !cflFit && jpeg.cfl && xyb && (!strategyData || regionBlocks) ? coalescedColors(colors, cw, ch, x0, y0, rw, rh, regionBlocks, rawComps[1], jpeg.nonZero?.[map[1]]) : null;\n    if (coalesced && lfCoder.metadataSteps) {\n      const a = new BitWriter(256), b = new BitWriter(256), other = [{w: cw, h: ch, data: coalesced[0]}, {w: cw, h: ch, data: coalesced[1]}, metadata[2], metadata[3]];\n      yield* lfCoder.metadataSteps(a, metadata, plainMetadata, kernels);\n      yield* lfCoder.metadataSteps(b, other, plainMetadataOf(other), kernels);\n      w.append(b.bitLength < a.bitLength ? b : a);\n    } else if (lfCoder?.metadataSteps) yield* lfCoder.metadataSteps(w, metadata, plainMetadata, kernels);\n    else if (lfCoder) lfCoder.metadata(w, metadata, plainMetadata, kernels); else plainMetadata(w);',
      '    plainMetadata(w);');
    next = sub(next, '  const cflInput = plan.cflMaps ?? (plan.cflGroups > 64 ? plan.cflGroups : null);', '  const cflInput = null;');
    next = sub(next, '    const metadataPlain = !lfCoder || lfCoder.plainMetadata === true;', '    const metadataPlain = true;');
    next = sub(next, '    if (plan.lfCoder && plan.lfCoder.plainMetadata !== true) plan.lfCoder.metadata(w, planes, plain, kernels); else plain(w);', '    plain(w);');
    next = sub(next, "  const fineDc = !!((typeof __RAPIER_JXL_RECOMPRESS__ === 'undefined' || __RAPIER_JXL_RECOMPRESS__ === true) && plan.fineDc && jpeg.jpegReconstruction && !fast && !strategyData && layout.xsizeBlocks * layout.ysizeBlocks >= 256);", '  const fineDc = false;');
    next = sub(next, "  const fineBuckets = (typeof __RAPIER_JXL_RECOMPRESS__ === 'undefined' || __RAPIER_JXL_RECOMPRESS__ === true) && fineDc && counting.thresholds?.length ? [...new Set([0, 1, baseWanted, counting.thresholds.length].filter(b => b <= counting.thresholds.length))] : null;", '  const fineBuckets = null;');
    next = sub(next, "  if (plan.designs) { const only = list.filter(([name, buckets]) => plan.designs.includes(`${name}:${buckets === wanted && wanted > 0 ? 'wanted' : buckets}`) || (wanted === 0 && plan.designs.includes(`${name}:wanted`))); if (only.length) list.splice(0, list.length, ...only); }", '');
    next = sub(next,
      "  const earlyLfCached = journaling() && !shared?.ownDc ? null\n    : plan.lfCoder && plan.modularAns ? lfEntryOf(jpeg, plan).sections\n    : shared?.[plan.lfCoder ? 'lfSections' : plan.modularAns ? 'ansDcSections' : 'dcSections'];\n  const earlyDcTasks = (!(typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) && (!(typeof __RAPIER_JXL_UPLOAD__ !== 'undefined' && __RAPIER_JXL_UPLOAD__ === true) && offloading())) && !skipPricedCount && !plan.bound && !plan.estimate\n    ? Array.from({length: numDcGroups}, (_, g) => g).filter(g => !earlyLfCached?.[g]).map(g => ({kind: 'lf', image: jpeg, plan, g})) : [];\n  if (earlyDcTasks.length) yield {offload: 'prefetch', tasks: earlyDcTasks, at: () => done / total};",
      '');
    next = sub(next,
      '  const remoteTotals = Array.isArray(remote) ? remote : remote?.totals ?? null, remotePriced = remote?.priced ?? null;',
      '  const remoteTotals = null, remotePriced = null;');
    next = sub(next,
      "    const rank = d => d === 'standard' ? 0 : d === 'dcBuckets' ? 1 : d === 'sizesShared' ? 2 : d === 'sizes' ? 3 : d === 'sizes3Shared' ? 4 : d === 'sizes3' ? 5 : 6;",
      "    const rank = d => d === 'standard' ? 0 : 1;");
    next = sub(next,
      "  if ((typeof __RAPIER_JXL_RECOMPRESS__ === 'undefined' || __RAPIER_JXL_RECOMPRESS__ === true) && contexts.thresholds.length > 0 && (contexts.thresholds.length !== (counting.thresholds?.length ?? 0) || contexts.thresholds.some((t, i) => t !== counting.thresholds[i]))) {",
      '  if (false) {');
    next = sub(next,
      "  const dcTask = g => ({kind: 'lf', image: jpeg, plan, g}), missing = (!(typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) && (!(typeof __RAPIER_JXL_UPLOAD__ !== 'undefined' && __RAPIER_JXL_UPLOAD__ === true) && offloading())) ? Array.from({length: numDcGroups}, (_, g) => g).filter(g => !cached?.[g]) : [];\n  const remoteDc = new Map();\n  if (missing.length === 1) {\n    const t = dcTask(missing[0]);\n    yield {offload: 'prefetch', tasks: [t], at: () => done / total};\n    const r = yield {offload: 'run', task: t, at: () => done / total};\n    if (r) remoteDc.set(missing[0], r);\n  } else if (missing.length > 1) {\n    const pendingDc = missing.map(dcTask);\n    yield {offload: 'prefetch', tasks: pendingDc, at: () => done / total};\n    while (pendingDc.length) {\n      const won = yield {offload: 'race', tasks: pendingDc, at: () => done / total};\n      if (!won) break;\n      const [doneTask] = pendingDc.splice(won.idx, 1);\n      if (won.result) remoteDc.set(doneTask.g, won.result);\n    }\n  }",
      '');
    next = sub(next,
      '    const remote = remoteDc.get(g) ?? null;\n    if (remote?.wide) modular16bit = false;\n    // Two stages per DC group (step-journal.mjs): the planes, then the block metadata, and whether each needed wide\n    // Modular samples (a learned coder\'s trees are their units). The section is the first\'s bits and then the second\'s.\n    let w;\n    if (remote) w = Object.assign(new BitWriter(0), {bytes: remote.bytes, at: remote.at, pending: remote.pending, acc: remote.acc});\n    else for (const part of [0, 1]) {',
      '    let w;\n    for (const part of [0, 1]) {');
    next = sub(next, '  const maxOutBytes = plan[WRITE_BOUND];', '  const maxOutBytes = Infinity;');
    next = sub(next,
      "  const skipCount = !(typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) && !!(plan.chosenDesign && plan.writeGroups);",
      '  const skipCount = false;');
    next = sub(next,
      "  const skipPricedCount = skipCount || !!(plan.chosenDesign && shared?.blockCounts && !progression);",
      '  const skipPricedCount = false;');
    next = sub(next,
      "  const remote = !(typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) && (plan.splitGroups && ((typeof __RAPIER_JXL_UPLOAD__ === 'undefined' || __RAPIER_JXL_UPLOAD__ !== true) ? strategyData : null) || plan.remoteDesigns) && list.length > 1 && counts.length === 1 && !plan.fast\n    ? yield {kind: 'designs', list, counts: counts[0], lumaDc: lumaDcOf(), wanted, grey, fine: !!((typeof __RAPIER_JXL_UPLOAD__ === 'undefined' || __RAPIER_JXL_UPLOAD__ !== true) ? strategyData : null), clusters: plan.clusters, coding: buildCoding} : null;",
      '  const remote = null;');
    next = sub(next,
      '    dcHit = plan.chosenDesign ? plan.chosenDesign : dcOrderMap.get(dcKey) ?? null;',
      '    dcHit = dcOrderMap.get(dcKey) ?? null;');
    next = sub(next,
      '  } else if (dcCache && plan.chosenDesign) dcHit = plan.chosenDesign;',
      '  }');
    next = sub(next,
      "  if (plan.designOnly) {",
      '  if (false) {');
    next = sub(next, '  if (!cachedAC && plan.acGroupWriters) {', '  if (false) {');
    next = sub(next,
      "    reply = yield {kind: 'ac-group', offload: plan.pooled ? undefined : 'groups', image: jpeg, plan, groups: numGroups, model, job,\n      // `plan.splitGroups` (a block picture on helpers, block-split.mjs): the luma buckets its groups are written under.\n      ...(plan.splitGroups ? {lumaBuckets: activeBuckets, lumaW} : {}),\n      local: (typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) ? null : function local(g) {\n        try {\n          const w = new BitWriter(4096);\n          writeGroupTokens(g, coding, w, 0); return w;\n        } finally { coding.reset?.(); }\n      },\n      at: g => (done + g + 1) / total, stop: g => plan.abortable && g + 1 < numGroups};",
      "    reply = yield {kind: 'ac-group', groups: numGroups};");
    next = sub(next, "    if (!(typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) && dc3dSpec) {", '    if (false) {');
    next = sub(next, "export function designPriced(list, at, {counts, lumaDc, wanted, grey, clusters, fine = true}, buildCoding, kernels) {", 'export const designPriced = null; function _unusedDesignPriced(list, at, {counts, lumaDc, wanted, grey, clusters, fine = true}, buildCoding, kernels) {');
    return next;
  }
  if (path.endsWith('/framing.mjs')) {
    let next = sub(text,
      '    if (r.bool()) {\n      const small = r.bool(), size = small ? [[0, 16], [0, 32], [5, 1], [9, 33]] : [[6, 1], [8, 65], [10, 321], [12, 1345]];\n      const height = r.u32(size) * (small ? 8 : 1), ratio = r.read(3);\n      const ratios = [null, [1, 1], [12, 10], [4, 3], [3, 2], [16, 9], [5, 4], [2, 1]];\n      const width = ratio ? Math.floor(height * ratios[ratio][0] / ratios[ratio][1]) : r.u32(size) * (small ? 8 : 1);\n      header.preview = {width, height};\n    }\n    header.animationAt = r.pos;\n    if (r.bool()) header.animation = {numerator: r.u32(TPS_NUMERATOR), denominator: r.u32(TPS_DENOMINATOR), loops: r.u32(LOOPS), timecodes: r.bool()};',
      "    if (r.bool()) throw framingFault('preview');\n    header.animationAt = r.pos;\n    if (r.bool()) throw framingFault('already animated');");
    next = sub(next, 'function readFrame(r, image, animation, tocPermutation) {', 'function readFrame(r, image) {');
    next = sub(next, '    if (animation) { frame.durationAt = r.pos; frame.duration = r.u32(DURATION); if (animation.timecodes) r.read(32); }\n', '');
    next = sub(next,
      "  let permutation;\n  if (r.bool()) {\n    if (typeof tocPermutation !== 'function') throw framingFault('permuted TOC: needs tocPermutation');\n    if (count > 65536) throw framingFault('TOC sections: max 65536');\n    permutation = tocPermutation(r, count);\n    if (!Array.isArray(permutation) || permutation.length !== count) throw framingFault('TOC permutation length');\n    const seen = new Uint8Array(count);\n    for (const value of permutation) {\n      if (!Number.isInteger(value) || value < 0 || value >= count || seen[value]) throw framingFault('TOC permutation');\n      seen[value] = 1;\n    }\n  }",
      "  if (r.bool()) throw framingFault('permuted TOC: needs tocPermutation');");
    next = sub(next,
      '  if (permutation) {\n    frame.physicalSizes = frame.sizes; frame.permutation = permutation;\n    const offsets = []; let offset = frame.sectionsAt;\n    for (const size of frame.physicalSizes) { offsets.push(offset); offset += size; }\n    frame.sizes = permutation.map(index => frame.physicalSizes[index]);\n    frame.sectionOffsets = permutation.map(index => offsets[index]);\n  }\n',
      '');
    next = sub(next,
      '  const preview = image.preview ? readFrame(r, {...image, ...image.preview}, undefined, options?.tocPermutation) : undefined;\n  const frames = [];\n  do frames.push(readFrame(r, image, image.animation, options?.tocPermutation)); while (!frames.at(-1).last && r.pos < codestream.length * 8);',
      '  const preview = undefined, frames = [];\n  do frames.push(readFrame(r, image)); while (!frames.at(-1).last && r.pos < codestream.length * 8);');
    next = sub(next, '  w.write(1, 0); w.write(2, type);\n  if (placement.patchDictionary) {', '  w.write(1, 0); w.write(2, type);\n  if (false) {');
    next = sub(next, '  if (placement.name === undefined) copyBits(w, bytes, frame.nameAt, frame.filterAt);', '  if (true) copyBits(w, bytes, frame.nameAt, frame.filterAt);');
    next = sub(next, '  copyBits(w, bytes, frame.filterAt, frame.tocAt);\n  const sections = frameSections(still, frame, placement.patchDictionary);', '  copyBits(w, bytes, frame.filterAt, frame.tocAt);\n  const sections = frameSections(still, frame, null);');
    next = sub(next, '    const start = frame.sectionOffsets?.[i] ?? at, size = frame.sizes[i];', '    const start = at, size = frame.sizes[i];');
    return sub(next, '  if (patchDictionary) {', '  if (false) {');
  }
  if (path.endsWith('/photo-xyb.mjs')) {
    let next = subAll(subAll(text, 'options?.keepPlanes', 'false'), 'options?.noLevels', 'false');
    next = sub(next,
      '  const fieldScale = options?.fieldScale, FIELD = 64, quantFields = fieldScale && new Int32Array(stride * rows);',
      '  const fieldScale = null, quantFields = null;');
    next = sub(next, "  const low = options?.lowScale;", '  const low = null;');
    next = sub(next, 'export function xybScanReading(data, width, height, samples) {',
      'export const xybScanReading = null; function _unusedXybScanReading(data, width, height, samples) {');
    next = sub(next, '  return height === 1 || !g ? planes : gaborishInverse(planes, W, H, g, scratch);',
      '  return planes;');
    next = sub(next, '(recipe ? recipeStepScale(recipe, c, k) : 1)', '1');
    return sub(next, 'export function recipeStepScale(recipe, c, k) {',
      'export const recipeStepScale = null; function _unusedRecipeStepScale(recipe, c, k) {');
  }
  if (path.endsWith('/entropy.mjs')) {
    let next = sub(text, 'everyConfig = false, ', '');
    next = sub(next,
      "  merge(other) {\n    const hasOtherRow = typeof other.rowAt === 'function', oSlab = hasOtherRow ? other.rowSlab() : other.small;\n    for (let ctx = 0; ctx < this.contexts; ctx++) {\n      const tot = other.totals[ctx];\n      if (!tot) continue;\n      this.totals[ctx] += tot;\n      const oOff = hasOtherRow ? other.rowAt(ctx) : ctx * 64;\n      if (oOff >= 0) {\n        let any = false;\n        for (let v = 0; v < 64; v++) if (oSlab[oOff + v]) { any = true; break; }\n        if (any) {\n          const base = this.ensureRow(ctx), slab = this.rowSlab();\n          for (let v = 0; v < 64; v++) slab[base + v] += oSlab[oOff + v];\n        }\n      }\n      const oLarge = typeof other.largeAt === 'function' ? other.largeAt(ctx) : other.large[ctx];\n      if (oLarge) {\n        const map = this.ensureLarge(ctx);\n        for (const [v, n] of oLarge) map.set(v, (map.get(v) || 0) + n);\n      }\n    }\n  }\n",
      '');
    next = sub(next, 'postMerge: postMerge, everyConfig: everyConfig, shapedMerge: shapedMerge, ', '');
    next = next.replaceAll('everyConfig', 'false');
    next = sub(next, "  aggregate(contexts) {\n    const result = new TokenCounts(1);\n    const rBase = result.ensureRow(0), rSlab = result.rowSlab(), slab = this.rowSlab(), totals = this.totals;\n    let sum = 0;\n    for (let i = 0; i < contexts.length; i++) {\n      const ctx = contexts[i], base = this.rowAt(ctx);\n      sum += totals[ctx];\n      if (base >= 0) for (let v = 0; v < 64; v++) rSlab[rBase + v] += slab[base + v];\n      const lm = this.largeAt(ctx);\n      if (lm) {\n        const target = result.ensureLarge(0);\n        for (const [v, n] of lm) target.set(v, (target.get(v) || 0) + n);\n      }\n    }\n    result.totals[0] = sum;\n    return result;\n  }\n", '');
    next = subAll(next, 'postMerge = 0, ', '');
    next = sub(next, "postMerge > 0 && clusters.length > 1", 'false');
    next = next.replaceAll('postMerge', '0');
    next = sub(next, "shapedMerge = false, ", '');
    next = subAll(next, 'shapedMerge', 'false');
    next = sub(next,
      '  if (!didWarmStart && prepared && used.length) {\n    for (const c of prepared.chunks) { ready(clusters); clusters = kernel[LOADED] = kernel.seedSparse(c.part, c.runs, c.offsets, c.ownBits, seeds, newClusterCost / 2, clusters); }\n  } else if (!didWarmStart && used.length) {',
      '  if (!didWarmStart && used.length) {');
    return next;
  }
  if (path.endsWith('/photo-measure.mjs')) {
    let next = sub(text, "import {s2CellSums, s2CellMap} from './s2-cells.mjs';\n", '');
    next = sub(next,
      'export function cpuMeasure(rgba, width, height, {reconstruct, bandedRGBA, rgbaOutputs = null, streamedScores = null, native = false, reference = null, cacheBytes = 0, immutable = false, cellMap = null}) {',
      'export function cpuMeasure(rgba, width, height, {reconstruct, rgbaOutputs = null, native = false, reference = null}) { const bandedRGBA = null, streamedScores = null, cacheBytes = 0, immutable = true, cellMap = null;');
    next = sub(next, '    const cells = cellMap ? cellMap(cellReference().rgba, rgba, width, height) : s2CellMap(s2CellSums(cellReference(), {rgba}, width, height), width, height).cells;\n    out.cells = cells; out.blocks = cells.slice();\n', "    throw fault('JXL_INTERNAL', 'photo-measure:upload-maps');\n");
    next = sub(next, '  measure.banded = (image, want = {}) => {', '  if (false) measure.banded = (image, want = {}) => {');
    next = sub(next, '  measure.withReference = consume => {', '  if (false) measure.withReference = consume => {');
    next = sub(next, '  Object.defineProperties(measure, {\n    cacheBytes: {get: () => (s2?.cacheBytes ?? 0) + (s2libjxl?.cacheBytes ?? 0)},\n    cacheAllowanceBytes: {value: cacheBytes},\n    referenceBytes: {value: 0},\n    inputBytes: {get: () => inputBytes},\n  });\n', '');
    next = sub(next, '  let s2libjxl = null;\n  const s2Of = (typeof __RAPIER_JXL_LIBJXL_S2__ !== \'undefined\' && __RAPIER_JXL_LIBJXL_S2__ === false) ? () => s2 : want => {\n    const arithmetic = want.arithmetic ?? \'binary64\';\n    if (arithmetic === \'binary64\') return s2;\n    if (arithmetic !== \'libjxl\') throw new Error(\'arithmetic: binary64 or libjxl\');\n    return s2libjxl ??= ssimulacra2Reference(rawReference, width, height, {cacheBytes: 0, immutable: true, arithmetic});\n  };', '  const s2libjxl = null, s2Of = () => s2;');
    next = sub(next, '  const bounded = (want, score) => want.minScore !== undefined && !(score >= want.minScore);', '  const bounded = () => false;');
    next = sub(next, '    const scores = nativeOutputScores(outputs, null, width, height, {reference, minScore: want.minScore});', '    const scores = nativeOutputScores(outputs, null, width, height, {reference});');
    next = sub(next, '    s2?.release(); s2libjxl?.release(); s2libjxl = null;', '    s2?.release();');
    next = sub(next, '    reconstruct = null; bandedRGBA = null; rgbaOutputs = null; streamedScores = null;', '    reconstruct = null; rgbaOutputs = null;');
    return sub(next, '    const wantMaps = want.p !== undefined || want.margin !== undefined;', '    const wantMaps = false;');
  }
  if (path.endsWith('/v7/capture-region-look.mjs')) {
    let next = sub(text, "import {PAGE_MARGIN} from './page-margin.mjs';\n", '');
    next = sub(next, "    coder === 'ycbcr' ? 1 : 0, coder === 'standalone' ? 1 : 0, effort >= 4 ? 1 : 0];",
      "    coder === 'ycbcr' ? 1 : 0, coder === 'standalone' ? 1 : 0, 0];");
    next = sub(next,
      'function lookReading(q, data, width, rect, reading, colorSpace = \'srgb\', frame = null, {measureLarge = true, measured = false, onProbe = null, effort = 3, pageMargin = false, full = false, effortOne = null, offGrid = false} = {}) {',
      'function lookReading(q, data, width, rect, reading, colorSpace = \'srgb\', frame = null, {onProbe = null, effortOne = null, offGrid = false} = {}) { const measureLarge = true, measured = false, effort = 3, pageMargin = false, full = false;');
    next = sub(next, '  const six = !frame && effort >= MEASURED_EFFORT;', '  const six = false;');
    next = sub(next,
      '  if (!measured && effort < MEASURED_EFFORT && (full ? area <= FULL_AREA\n    : effort >= MEASURED_FROM && spectrum.cs > CS_FITTED[0] + (CS_FITTED[1] - CS_FITTED[0]) * t && area <= MEASURE_AREA)) {',
      '  if (false) {');
    return sub(next, '      if (m === PAGE_MARGIN) { pageMargin = true; return false; }', '');
  }
  if (path.endsWith('/capture-photo.mjs')) {
    text = sub(text, "const UPLOAD = typeof __RAPIER_JXL_UPLOAD__ !== 'undefined' && __RAPIER_JXL_UPLOAD__ === true;\n", '');
    text = text.replace(/\bUPLOAD\b/g, 'true');
    let next = sub(text, "import {CAPTURE_PROTECTION} from './capture-protection.mjs';\n", '');
    next = sub(next, "import {encodeXybModularBase} from './capture-xyb-base.mjs';", 'const encodeXybModularBase = null;');
    next = sub(next, "import {writeStillFrame} from './framing.mjs';", 'const writeStillFrame = null;');
    next = sub(next, 'readingIntent,readingLook,photoAdmission,reading,textComplete=false', 'readingIntent,readingLook,reading,textComplete=false');
    next = sub(next, 'export function* composeCapturePhotoSteps(data,width,height,quality,colorSpace,regions,{signal,band,effort,baseEffort,baseMemo,regionMemo,tools,trace,asks={},exactRects=[],graphics=[],from=0,regionQuality,floorRegionQuality,photos=[],unhintedBase=false,unionCap=UNION_CAP,photoBlocks=null,photoBlockEffort,readingIntent,readingLook,reading,textComplete=false,[CAPTURE_PROTECTION]:protection}={}){',
      'export function* composeCapturePhotoSteps(data,width,height,quality,colorSpace,regions,{signal,band,effort,baseEffort,baseMemo,regionMemo,tools,trace,asks={},exactRects=[],graphics=[],from=0,regionQuality,photos=[],unhintedBase=false,unionCap=UNION_CAP,photoBlocks=null,photoBlockEffort,readingIntent,readingLook,reading,textComplete=false}={}){ const photoAdmission = null, protection = undefined, floorRegionQuality = null;');
    next = sub(next, "import {PAGE_MARGIN} from './v7/page-margin.mjs';\n", '');
    next = sub(next, 'asks={[CAPTURE_HELPERS]:options[CAPTURE_HELPERS],[CAPTURE_GPU]:options[CAPTURE_GPU]}', 'asks={}');
    next = sub(next, 'const handle=(true||!photoBlocks)&&asks[CAPTURE_HELPERS]&&jobs.length?yield {regions:jobs,ahead:true}:null;', 'const handle=null;');
    next = sub(next, ',{signal,photoAdmission}=options;', ',{signal}=options,photoAdmission=null;');
    next = sub(next, '  const readings={*tapped(steps){const was=tap,taken=tap=[];try{return [yield* steps,taken];}finally{tap=was;}},\n    taps(run){const was=tap,taken=tap=[];try{return [run(),taken];}finally{tap=was;}},\n    seen(taken){for(const [r,q] of taken)readQuality.seen(r,q);}};', '  const readings=null;');
    next = sub(next, '    const measured=actualEffort>=MEASURED_EFFORT;', '    const measured=false;');
    next = sub(next, '    const measured=((true?undefined:options.wholePhotoRoute)?.effort??options.photoBlockEffort??effort)>=MEASURED_EFFORT;', '    const measured=false;');
    next = sub(next, '          const bound = effort <= 3 ? (yield* exactFile(0.9)).slice() :\n            (yield* within(encodeCaptureSteps(data, width, height, {...level, effort: 3, colorSpace, maxError: 0, signal}), 0.9, 0)).slice();\n          made = {exact: bound};', '          const bound = (yield* exactFile(0.9)).slice();\n          made = {exact: bound};');
    next = sub(next, '    const look=options.look&&(effort??3)>=4&&options.readingIntent!==undefined?options.look:null;', '    const look=null;');
    next = sub(next, '      readQuality?.seen?{readings}:{});', '      {});');
    next = sub(next, '    const pageMargin=covered&&at>=MEASURED_EFFORT;', '    const pageMargin=false;');
    next = sub(next, '    if(baseline)baseline.seen=reads=>{for(const [r,q] of reads)readQuality?.seen?.(r,q);};\n', '');
    next = sub(next, 'const route=true?null:options.wholePhotoRoute,measuredWhole=partial&&route&&route.effort>=MEASURED_EFFORT;', 'const route=null,measuredWhole=false;');
    next = sub(next, 'const retainFloor=route?function*(floor,_effort,limit){if(floor)return null;if(!exact)exact=yield* exactFile(0);return limit>0&&exact.length>=limit?null:exact;}:null;', 'const retainFloor=null;');
    next = sub(next, '(options.wholePhoto??lowWholePhotoSteps)', 'lowWholePhotoSteps');
    next = sub(next, 'lowAsked>=3&&lowAsked<MEASURED_EFFORT', 'lowAsked>=3');
    next = sub(next, 'lowAsked<MEASURED_EFFORT&&', '');
    next = sub(next, 'at>=3&&at<MEASURED_EFFORT&&', 'at>=3&&');
    next = sub(next, 'const protection=options[CAPTURE_PROTECTION];\n        protection?.record(bytes,protection.mixed(width,height,quantized.kept));\n', '');
    next = sub(next,
      'const reads=[],read=readQuality&&((...a)=>{const q=pageMargin?readQuality(a[0],a[1],a[2],a[3],a[4],...a.slice(5),PAGE_MARGIN):readQuality(...a);const r=a[2];if(r)reads.push([{x:r.x,y:r.y,width:r.width,height:r.height},q]);return q;});\n      const baseRegions=hinted&&(regions.length||at>=MEASURED_EFFORT&&graphics.length)\n        ?(at>=MEASURED_EFFORT&&graphics.length?[...regions,...graphics.map(g=>({x:g.x,y:g.y,width:g.width,height:g.height}))]:regions)\n        :unhintedRegions;\n      const bytes=yield* photoSteps(data,width,height,{...options,...(read&&{regionQuality:read}),wholePhotoRoute:null,...(!true&&{baseEffort:at}),exactRects:[],photoRects:[],withoutText:undefined,textComplete:undefined,photoSubjects:photoAdmission||hinted&&photoSubjects.length<=256?photoSubjects:[],regions:baseRegions},undefined,false,reading);\n      return {bytes,exact:reading.exact,wholePhoto:reading.wholePhoto===true,stillComplete:reading.stillComplete===true,reads};',
      'const bytes=yield* photoSteps(data,width,height,{...options,wholePhotoRoute:null,exactRects:[],photoRects:[],withoutText:undefined,textComplete:undefined,photoSubjects:hinted&&photoSubjects.length<=256?photoSubjects:[],regions:hinted&&regions.length?regions:unhintedRegions},undefined,false,reading);\n      return {bytes,exact:reading.exact,wholePhoto:reading.wholePhoto===true};');
    next = subAll(next, '[CAPTURE_PROTECTION]:options[CAPTURE_PROTECTION],', '');
    next = subAll(next, 'options[CAPTURE_PROTECTION]', 'undefined');
    next = sub(next, "import {GRADIENT, gradientField} from './screen-gradient-regions.mjs';\n", '');
    next = sub(next, "  // A page where the finder takes no photograph but which holds a picture-sized smooth field (a paused video frame) has\n  // that field's gradient rectangles as its photo regions, masked as the page route's gradient class is: its text and flat\n  // samples stay exact. ig5's desktop screenshot at q90 e7: 95,966 B (the page palette route) -> 47,279 B.\n  const findPhotos=gradient=>capturePhotoRegions(data,width,height,photoRects,exactRects,(typeof __RAPIER_JXL_PAGE_RECTS__==='undefined'||__RAPIER_JXL_PAGE_RECTS__===true)&&options.textComplete===true,gradient);\n  let regions=options.regions??(yield* unit('photo-regions',()=>{const found=findPhotos(options[GRADIENT]===true);\n    return found.length||options[GRADIENT]===true||band||large||photoRects.length||!gradientField(data,width,height)?found:findPhotos(true);})),exact=null;", "  let regions=options.regions??(yield* unit('photo-regions',()=>capturePhotoRegions(data,width,height,photoRects,exactRects,(typeof __RAPIER_JXL_PAGE_RECTS__==='undefined'||__RAPIER_JXL_PAGE_RECTS__===true)&&options.textComplete===true,false))),exact=null;");
    next = sub(next, '  if(groups.length>unionCap){', '  if(false){');
    next = sub(next, "  const out=yield* gradientInstead(result);\n  return noPhoto&&effort>3&&captureExact(out)&&screenLike(data,width,height)?markNoPhotoExact(out):out;", "  return yield* gradientInstead(result);");
    next = sub(next, "if(made?.exact){const out=yield* gradientInstead(markCaptureExact(made.exact.slice()));return effort>3&&captureExact(out)&&screenLike(data,width,height)?markNoPhotoExact(out):out;}", "if(made?.exact)return yield* gradientInstead(markCaptureExact(made.exact.slice()));");
    next = sub(next, "noPhoto&&effort>3?3:level.effort", "level.effort");
    next = sub(next, "[CAPTURE_SMALL_FLOOR]:options[CAPTURE_SMALL_FLOOR],", "");
    next = sub(next, "  const {stillRegionSteps,wholePhotoRoute,photoSearch,onLexerEvaluated}=!true&&regionMemo?regionMemo:{};\n  const stillEffort=Math.max(wholePhotoRoute?.effort??0,photoBlockEffort??0);\n  let stillCandidate=null;\n", "  const stillRegionSteps=null,stillEffort=0; let stillCandidate=null;\n");
    next = sub(next, "  const letteredStepsFn=!true&&options.regionMemo?.letteredRegionSteps;\n  const letteredEffort=Math.max((true?undefined:options.wholePhotoRoute)?.effort??0,options.photoBlockEffort??0);", "  const letteredStepsFn=false,letteredEffort=0;");
    next = sub(next, ',...(options.unionCap&&{unionCap:options.unionCap})}', '}');
    return next;
  }
  if (path.endsWith('/capture-patched.mjs')) {
    text = sub(text, "const UPLOAD = typeof __RAPIER_JXL_UPLOAD__ !== 'undefined' && __RAPIER_JXL_UPLOAD__ === true;\n", '');
    text = text.replace(/\bUPLOAD\b/g, 'true');
    let next = sub(text, "import {CAPTURE_PROTECTION} from './capture-protection.mjs';\n", '');
    next = sub(next, ', [CAPTURE_PROTECTION]: collector', '');
    next = sub(next, 'photoRects = [], photoAdmission, photoScoreMemo = null, baseline, noHintFirst = false, pageRoute = null,',
      'photoRects = [], photoScoreMemo = null, baseline, noHintFirst = false,');
    next = sub(next, '  const large = width * height > WHOLE,', '  const photoAdmission = null, pageRoute = null, large = width * height > WHOLE,');
    next = sub(next, '  if (bare?.reads?.length) baseline.seen?.(bare.reads);\n', '');
    next = sub(next, '    if (bare.reads?.length) baseline.seen?.(bare.reads);\n', '');
    next = subAll(next, '    if (bare.stillComplete && wholePhotoRoute) wholePhotoRoute.complete = true;\n', '');
    next = sub(next, '  const selectedProtection = collector?.patches(width, height, all);\n', '');
    next = sub(next, ' collector?.record(bytes, selectedProtection); return ordered(bytes);', ' return ordered(bytes);');
    next = sub(next, '!collector && ', '');
    next = sub(next, '  collector?.record(bytes, selectedProtection);\n', '');
    next = sub(next,
      "  const photoCrops = (photoRects.length ? photoRects : regions).map(r => {\n    if (!photoAdmission) return {...r, x: r.x + dx, y: r.y + dy};\n    const x = Math.max(0, r.x), y = Math.max(0, r.y);\n    return {...r, x: x + dx, y: y + dy, width: Math.min(width, r.x + r.width) - x, height: Math.min(height, r.y + r.height) - y};\n  }).filter(r => !photoAdmission || r.width > 0 && r.height > 0);",
      '  const photoCrops = null;');
    return sub(next,
      "    const readings = qualityOf.readings;\n    if (readings) {\n      const [q, taken] = journaling() && qualityOf.steps ? yield* stage('region-quality', () => readings.tapped(qualityOf.steps(r, offGrid, dx, dy)))\n        : yield* unit('region-quality', () => readings.taps(() => qualityOf(r, offGrid, dx, dy)));\n      readings.seen(taken); looked.push(q);\n    } else looked.push(journaling() && qualityOf.steps ? yield* stage('region-quality', () => qualityOf.steps(r, offGrid, dx, dy))\n      : yield* unit('region-quality', () => qualityOf(r, offGrid, dx, dy)));",
      "    looked.push(yield* unit('region-quality', () => qualityOf(r, offGrid, dx, dy)));");
  }
  if (path.endsWith('/native-modular.mjs')) {
    let next = sub(text, "import {hostShort} from './fault.mjs';\n", '');
    next = sub(next,
      "function safeWriteCapture(w, models, ans, opts) {\n  if (!ans) return writeCaptureStream(w, models, null, opts);\n  const snapAt = w.at, snapAcc = w.acc, snapPending = w.pending;\n  try { return writeCaptureStream(w, models, ans, opts); }\n  catch (err) {\n    if (err?.code !== 'JXL_MEMORY' || hostShort(err)) throw err;\n    w.at = snapAt; w.acc = snapAcc; w.pending = snapPending;\n    return writeCaptureStream(w, models, null, opts);\n  }\n}",
      'const safeWriteCapture = (w, models, _ans, opts) => writeCaptureStream(w, models, null, opts);');
    next = sub(next,
      "  rungs.push({kind: 'wp', treeKey: 'wp', rctType: inlineTop, ans: false});\n  if (effort >= 4) rungs.push({kind: 'wp', treeKey: 'wp', rctType: inlineTop, ans: true});\n  if (effort >= 3) rungs.push({kind: 'tree', treeKey: 't3', rctType: inlineTop, ans: false, refs: false, opts: OPTS_T3});\n  if (effort >= 4 && ranked[0] !== inlineTop) rungs.push({kind: 'tree', treeKey: 't3', rctType: inlineTop, ans: true, refs: false, opts: OPTS_T3});\n  if (effort >= 4) rungs.push({kind: 'tree', treeKey: 't3', rctType: ranked[0], ans: true, refs: false, opts: OPTS_T3});\n  if (effort >= 5) rungs.push({kind: 'tree', treeKey: 't5', rctType: ranked[0], ans: true, refs: true, opts: OPTS_T5});\n  if (effort >= 7) rungs.push({kind: 'tree', treeKey: 't7', rctType: ranked[0], ans: true, refs: true, opts: OPTS_T7});\n  if (effort >= 9) rungs.push({kind: 'tree', treeKey: 't9', rctType: ranked[0], ans: true, refs: true, opts: {...OPTS_T9, clustered: true}});",
      "  rungs.push({kind: 'wp', treeKey: 'wp', rctType: inlineTop, ans: false});\n  if (effort >= 3) rungs.push({kind: 'tree', treeKey: 't3', rctType: inlineTop, ans: false, refs: false, opts: OPTS_T3});");
    next = sub(next,
      '  return planes.map((p, c) => planeModel(p, w, h, rung.opts, rung.refs && c > 0 ? planes.slice(0, c).reverse() : []));',
      '  return planes.map(p => planeModel(p, w, h, rung.opts, []));');
    next = sub(next, '  const colourTransform = deepTools?.transform ?? null;', '  const colourTransform = null;');
    next = subAll(next, '    const ans = rung.ans ? (deepTools?.ans ?? null) : null;', '    const ans = null;');
    next = sub(next,
      "  const rungs = learnRungs(effort, inlineTop, ranked).map(r => r.treeKey === 't9' && width * height * channels > 1200000 ? {...r, opts: OPTS_T9} : r);",
      '  const rungs = learnRungs(effort, inlineTop, ranked);');
    next = sub(next,
      "    ...(effort >= 2 ? [{treeKey: 'u3', nodes: 47, samples: 8192, bins: 32, ans: false}] : []),\n    ...(effort >= 4 ? [{treeKey: 'u3', nodes: 47, samples: 8192, bins: 32, ans: true}] : []),\n    ...(effort >= 5 ? [{treeKey: 'u5', nodes: 95, samples: 12288, bins: 44, ans: true}] : []),\n    ...(effort >= 7 ? [{treeKey: 'u7', nodes: 191, samples: 16384, bins: 56, ans: true}] : []),\n    ...(effort >= 9 ? [{treeKey: 'u9', nodes: 287, samples: 24576, bins: 64, clustered: width * height * channels <= 1200000, ans: true}] : []),",
      "    ...(effort >= 2 ? [{treeKey: 'u3', nodes: 47, samples: 8192, bins: 32, ans: false}] : []),");
    next = subAll(next, 'clustered: !!rung.clustered,', 'clustered: false,');
    return sub(next,
      '  const compacted = encodeCompactedFrame(words, width, height, shape, samples, effort, floorBytes.length, deepTools);\n  if (compacted && compacted.length < floorBytes.length) { found.compacted = true; return compacted; }\n  const shifted = encodeShiftedUint16Frame(words, width, height, shape, samples, effort, floorBytes.length, deepTools);',
      '  const compacted = encodeCompactedFrame(words, width, height, shape, samples, effort, floorBytes.length, null);\n  if (compacted && compacted.length < floorBytes.length) { found.compacted = true; return compacted; }\n  const shifted = encodeShiftedUint16Frame(words, width, height, shape, samples, effort, floorBytes.length, null);');
  }
  if (path.endsWith('/effort-job.mjs')) {
    let next = sub(text,
      '  if (effort === 7 && pixels <= PUBLISHED_PIXELS) { const set = publishedSeven(ranked); seen.set(JSON.stringify(set), set); }',
      '');
    next = sub(next,
      "const losslessLadder = () => (typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true) && globalThis.__RAPIER_JXL_LOSSLESS_LADDER === true;",
      'const losslessLadder = () => false;');
    next = sub(next,
      'export function effortJob(data, width, height, options, gpu = false, limits, search, writer = coefficientAnsSteps, deep = null, hdr = null) {',
      'export function effortJob(data, width, height, options, gpu = false, limits, search, writer = coefficientAnsSteps, _unusedDeep = null, hdr = null) { const deep = null;');
    next = sub(next,
      'function* exactNativeSteps(data, width, height, quality, samples, effort, deep, report) {',
      'function* exactNativeSteps(data, width, height, quality, samples, effort, _deep, report) { const deep = null;');
    next = sub(next,
      'const exactSteps = (data, width, height, colorSpace, effort, photo, deep) => {\n  const steps = recall(data, spaceKey(colorSpace) && `exact:${effort}:${spaceKey(colorSpace)}:${photo}:${!!deep?.frame}`,\n    () => effortSteps(data, width, height, 100, colorSpace, effort, photo, undefined, false, undefined, undefined, deep));',
      'const exactSteps = (data, width, height, colorSpace, effort, photo) => {\n  const steps = recall(data, spaceKey(colorSpace) && `exact:${effort}:${spaceKey(colorSpace)}:${photo}:false`,\n    () => effortSteps(data, width, height, 100, colorSpace, effort, photo, undefined, false, undefined, undefined, null));');
    next = sub(next,
      'function* effortStepsOf(data, width, height, quality, colorSpace, effort, photo = true, filter, gpu = false, search, writer = coefficientAnsSteps, deep = null) {',
      'function* effortStepsOf(data, width, height, quality, colorSpace, effort, photo = true, filter, gpu = false, search, writer = coefficientAnsSteps) { const deep = null;');
    next = sub(next, '    if (effort <= 5 && paletteCutout(data, width, height, colorSpace, shape)) {', '    if (paletteCutout(data, width, height, colorSpace, shape)) {');
    next = sub(next,
      '      return effort <= SMALL_TOP && width * height <= 16384 && typeof colorSpace !== \'object\' && !deep?.frame',
      "      return width * height <= 16384 && typeof colorSpace !== 'object'");
    next = sub(next,
      '    const pixels = width * height, flat = flatSamples(data, width, height) >= CAPTURE_FLAT || (effort <= SMALL_TOP ? pixels <= 524288 : pixels >= 4096 && pixels <= 524288);',
      '    const pixels = width * height, flat = flatSamples(data, width, height) >= CAPTURE_FLAT || pixels <= 524288;');
    next = sub(next,
      '  const ladder = losslessLadder(), e3 = ladder || losslessE3();',
      '  const ladder = false, e3 = false;');
    next = sub(next,
      '  const photoPage = !isScreen && !shape.palette && !deep?.frame && effort <= 3 && width * height > 2100000;',
      '  const photoPage = !isScreen && !shape.palette && width * height > 2100000;');
    next = sub(next,
      '  const smallNonScreen = effort <= SMALL_TOP && !screenish && !shape.palette && width * height <= 65536;',
      '  const smallNonScreen = !screenish && !shape.palette && width * height <= 65536;');
    next = sub(next,
      '    ? yield* exactCapture({data, width, height, colorSpace, effort: greyPalette && effort <= 5 || smallNonScreen ? 3 : Math.max(effort, 3), tools: ladderAns ? CAPTURE_TOOLS_COMPLETE : deep?.capture, ...(ladderAns && {ans: true}), small: !deep?.frame, sizes: captureSizes, ...(deep?.limit > 0 && {limit: deep.limit})}) : null;',
      '    ? yield* exactCapture({data, width, height, colorSpace, effort: 3, small: true, sizes: captureSizes}) : null;');
    next = sub(next,
      "  const useHelpers = !localOnly && ((typeof __RAPIER_JXL_EFFORT_TEN__ === 'undefined' || __RAPIER_JXL_EFFORT_TEN__ === true) && tasks || !rowSource && !journaling() && offloading('capture-group'));",
      '  const useHelpers = false;');
    next = sub(next,
      "import {encodeCaptureSteps, captureBusy, captureExact, CAPTURE_TOOLS, CAPTURE_LIMIT, CAPTURE_LEVEL, CAPTURE_FLOOR, CAPTURE_HELPERS, LEVELS, markCaptureExact, holdCaptureMemory, losslessE3} from './capture-codec.mjs';",
      "import {encodeCaptureSteps, captureBusy, captureExact, CAPTURE_TOOLS, CAPTURE_LEVEL, CAPTURE_FLOOR, LEVELS, markCaptureExact} from './capture-codec.mjs'; const holdCaptureMemory = null, losslessE3 = () => false, CAPTURE_LIMIT = null, CAPTURE_HELPERS = null;");
    next = sub(next, "  if (effort === 10 && (typeof __RAPIER_JXL_EFFORT_TEN__ === 'undefined' || __RAPIER_JXL_EFFORT_TEN__ === true)) {", '  if (false) {');
    next = sub(next, '  const release = width * height <= 262144 ? holdCaptureMemory() : null;', '  const release = null;');
    next = sub(next, '  if (effort >= 4 || screen) {', '  if (screen) {');
    next = sub(next,
      '    const earnGate = losslessEarnNine() && effort === 9 && !deep?.frame && !(captured instanceof Uint8Array) &&\n      !held && shape.colour === 3 && !shape.alpha && largePhoto(estimate, pixels, few);',
      '    const earnGate = false;');
    next = sub(next,
      '    const baseLevel = earn && !ladder ? earnNineLevel(ranked, estimate, pixels) : losslessLevel(own, ranked, estimate, pixels, deep?.frame, few, flatSmall);',
      '    const baseLevel = losslessLevel(own, ranked, estimate, pixels, false, few, flatSmall);');
    next = sub(next,
      '    const floor = smallLearnedFloor(effort, ranked, estimate, pixels, deep?.frame, flatSmall);',
      '    const floor = null;');
    next = sub(next,
      '    const limitOf = () => deep?.limit > 0 ? (best ? Math.min(deep.limit, best.length) : deep.limit) : 0;',
      '    const limitOf = () => 0;');
    next = sub(next,
      'const lowLosslessSets = (effort, first) => losslessLadder() && effort === 3\n  ? [lowSet(first, lowLosslessSet(3, true)), lowSet(first, LOW_SET)] : [lowSet(first, lowLosslessSet(effort, losslessLadder()))];',
      'const lowLosslessSets = (_effort, first) => [lowSet(first, LOW_SET)];');
    next = sub(next,
      "function smallSets(effort, ranked, pixels, screen = false) {\n  // Up to 4,096 pixels efforts 2-5 learn their own set alone: every lower one doubled their time.\n  const seen = new Map(), wide = !(typeof __RAPIER_JXL_UPLOAD__ !== 'undefined' && __RAPIER_JXL_UPLOAD__ === true) && pixels <= 4096 && effort >= 6 && !(screenFlatShortCircuit() && screen) ? 16 : 2;\n  for (let e = pixels <= 4096 && effort <= 5 ? effort : 2; e <= effort; e++) for (const set of losslessSets(e, ranked)) seen.set(JSON.stringify(set), set);\n  if (!(typeof __RAPIER_JXL_UPLOAD__ !== 'undefined' && __RAPIER_JXL_UPLOAD__ === true) && effort >= 7 && pixels <= PUBLISHED_PIXELS) { const set = publishedSeven(ranked); seen.set(JSON.stringify(set), set); }\n  return [...seen.values()].map(set => Object.freeze({...set, rcts: [...new Set([...set.rcts, ...ranked.slice(0, wide), 6])]}));\n}",
      'function smallSets(_effort, ranked) { const set = lowSet(ranked[0], LOW_SET); return [Object.freeze({...set, rcts: [...new Set([ranked[0], ...ranked.slice(0, 2), 6])]})]; }');
    next = sub(next,
      "const losslessEarnNine = () => (typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true) && globalThis.__RAPIER_JXL_LOSSLESS_E9_EARN === true;",
      'const losslessEarnNine = () => false;');
    next = sub(next, 'export const borrowsSeven = (estimate, pixels, few) => !losslessLadder() && largePhoto(estimate, pixels, few);', 'export const borrowsSeven = () => false;');
    next = sub(next, "export const earnsNine = bytes => (typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true) && globalThis.__RAPIER_JXL_LOSSLESS_E9_EARN === true && bytes instanceof Uint8Array &&\n  earnedNine.has(bytes);", 'export const earnsNine = () => false;');
    next = sub(next, 'export const losslessEffort = (effort, estimate, pixels, few) => (effort === 8 || effort === 9) && borrowsSeven(estimate, pixels, few) ? 7 : effort;', 'export const losslessEffort = effort => effort;');
    next = sub(next,
      '  const ladder = losslessLadder(), fastThree = (ladder || losslessE3()) && effort === 3 && !frame && !screen && !few;\n  const fastHigh = ladder && effort >= 8 && !frame && !screen && largePhoto(estimate, pixels, few);\n  const steer8 = steersEight(effort, estimate, pixels, ladder, few);',
      '  const ladder = false, fastThree = false, fastHigh = false, steer8 = false;');
    next = sub(next,
      'export function* losslessCapture(data, width, height, colorSpace, level, smallFloor = null, limit = 0) {\n  // Keep the requested file as a candidate: small stream pricing also changes copy-distance selection, so merely\n  // switching the higher level to small coding need not retain every earlier file. The requested file keeps ties.\n  const ownSteps = losslessFile(data, width, height, colorSpace, level, jobSmall(), false, limit);\n  const own = yield* (smallFloor ? within(ownSteps, 0, 1 / 2) : ownSteps);\n  if (!smallFloor) return own;\n  const lowLimit = limit > 0 && own instanceof Uint8Array ? Math.min(limit, own.length) : limit;\n  let low;\n  // The helper reply neither carries small coding nor runs its extra candidates: keep only this lower pass local.\n  try { low = yield* within(losslessFile(data, width, height, colorSpace, smallFloor, true, true, lowLimit), 1 / 2, 1 / 2); }\n  catch (error) { if (error.code !== \'JXL_SIZE\') throw error; }\n  return low instanceof Uint8Array && (!(own instanceof Uint8Array) || low.length < own.length) ? low : own;\n}',
      'export function* losslessCapture(data, width, height, colorSpace, level) {\n  return yield* losslessFile(data, width, height, colorSpace, level, jobSmall(), false, 0);\n}');
    next = sub(next,
      "  const tasks = (typeof __RAPIER_JXL_EFFORT_TEN__ === 'undefined' || __RAPIER_JXL_EFFORT_TEN__ === true) && Boolean(level.groupTasks);",
      '  const tasks = false;');
    next = sub(next,
      '  const steps = encodeCaptureSteps(source, width, height, {colorSpace, effort: 3, small, [CAPTURE_TOOLS]: CAPTURE_TOOLS_COMPLETE, [CAPTURE_LEVEL]: level, [CAPTURE_FLOOR]: shapeFloors.get(data), ...(useHelpers && {[CAPTURE_HELPERS]: true}), ...(limit > 0 && {[CAPTURE_LIMIT]: limit})});',
      '  const steps = encodeCaptureSteps(source, width, height, {colorSpace, effort: 3, small, [CAPTURE_TOOLS]: CAPTURE_TOOLS_COMPLETE, [CAPTURE_LEVEL]: level, [CAPTURE_FLOOR]: shapeFloors.get(data)});');
    next = sub(next,
      "      else if (step.value?.groups) reply = yield {offload: 'capture-groups', ...step.value.groups};\n      else if (step.value?.singleCandidates && !((typeof __RAPIER_JXL_EFFORT_TEN__ === 'undefined' || __RAPIER_JXL_EFFORT_TEN__ === true) && tasks)) reply = yield {offload: 'capture-single', ...step.value.singleCandidates};\n",
      '');
    next = sub(next, '  const contexts = effort < 3 ? 1 : CONTEXTS;', '  const contexts = CONTEXTS;');
    next = sub(next, '  if (Number.isFinite(ceiling)) {', '  if (true) {');
    next = sub(next, '  const rung3 = effort < 3 ? rung2 : rung2.map((plan, c) => {', '  const rung3 = rung2.map((plan, c) => {');
    next = sub(next, "  const tinyFlatUi = screens860() && (effort === 7 || effort === 8) && width * height <= 4096 && !!shape.palette && shape.palette.colours.length * 8 <= width * height && sharedFlatSamples(data, width, height) >= 64;", '  const tinyFlatUi = false;');
    next = sub(next,
      '    // A driver that cannot answer {capture} (screen-ladder.mjs) passes the older screen coder: its candidates run first,\n    // at this effort on a screen and at effort 3 where effort 3 admits one, so a higher effort never writes a larger file.\n    const older = !(typeof __RAPIER_JXL_UPLOAD__ !== \'undefined\' && __RAPIER_JXL_UPLOAD__ === true) && deep?.screenSteps;\n    if (older && screen) searches.unshift(() => older(data, width, height, shape, colorSpace, {fastFloor: effort === 3 ? best.length : 0, effort, deep: deep.screen}));\n    if (older && effort >= 4 && !screen && losslessScreenCandidate(data, width, height, shape, 3))\n      searches.unshift(() => older(data, width, height, shape, colorSpace, {fastFloor: best.length, effort: 3, deep: deep.screen}));\n',
      '');
    next = sub(next, "  const alone = !screen && (effort < 4 || !shape.palette) || paletteAlone;", '  const alone = !screen || paletteAlone;');
    return next;
  }
  if (path.endsWith('/lossless.mjs')) {
    return sub(text,
      '  if (chan && best && options.deep && options.effort >= 3) {',
      '  if (false) {');
  }
  if (path.endsWith('/v7/queue-door.mjs')) {
    let next = sub(text,
      "        if (caps.expand && 'inputBytes' in data) return caps.expand(j, data, maxBytes, () => retained, n => { retained += n; }, r => crash(cur, r), m => w.postMessage(m));",
      '');
    return sub(next,
      "      if (op === 'encode') caps.frames?.(input, inPlans);",
      '');
  }
  if (path.endsWith('/jxl/ssimulacra2.mjs')) {
    let next = sub(text,
      'import {gaussianCoefficients, downsample as down, scaleComplete, scaleSums, scoreBands, scoreDualBands, scoreScale0Bands, openMetricArena, referenceArena, useReferenceArena} from \'./ssimulacra2-arithmetic.mjs\';',
      'import {gaussianCoefficients, scaleComplete, scoreBands, openMetricArena, referenceArena, useReferenceArena} from \'./ssimulacra2-arithmetic.mjs\'; const down = null, scaleSums = null, scoreDualBands = null, scoreScale0Bands = null;');
    next = sub(next, "  let {wantMap = false, arithmetic} = options ?? {};\n  if ((typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true)) wantMap = false;", "  const wantMap = false, arithmetic = 'binary64';");
    next = sub(next,
      '  arithmetic ??= fixed?.arithmetic ?? \'binary64\';\n  if (arithmetic !== \'binary64\' && arithmetic !== \'libjxl\') throw fault(\'JXL_INPUT\', \'arithmetic: binary64 or libjxl\');\n  if (fixed && arithmetic !== fixed.arithmetic) throw fault(\'JXL_INPUT\', \'arithmetic: reference mismatch\');',
      '  arithmetic = \'binary64\';');
    next = sub(next, '  return {pixels, fixed, libjxl: arithmetic === \'libjxl\', needRef, close};', '  return {pixels, fixed, libjxl: false, needRef, close};');
    next = sub(next, '    if (!wantMap && minScore !== undefined && scales === SCALES) {', '    if (false) {');
    next = sub(next, '    if (true) {\n      const norms = normsFromBandResults(scoreBands(a, b, null, width, height, GAUSS32, fixed, libjxl, sparse0, 0));\n      const {score, sum} = scoreNorms(norms, tw);\n      if (fixed && fixed.scales.every(scaleComplete)) { fixed.reference = null; fixed.inputBytes = 0; }\n      return {score, sum, norms, map: null};\n    }', '    if (true) {\n      const norms = normsFromBandResults(scoreBands(a, b, null, width, height, GAUSS32, fixed, libjxl, sparse0, 0));\n      const {score, sum} = scoreNorms(norms, tw);\n      if (fixed && fixed.scales.every(scaleComplete)) { fixed.reference = null; fixed.inputBytes = 0; }\n      return {score, sum, norms, map: null};\n    } else {');
    next = sub(next, '    return {score, sum, norms, map: resultMap};\n  } finally {', '    return {score, sum, norms, map: resultMap};\n    }\n  } finally {');
    next = sub(next, '    if (scales === SCALES && minScore !== undefined) {', '    if (false) {');
    return sub(next, 'export const toolWeightsOn = libjxl => (typeof __RAPIER_JXL_LIBJXL_S2__ === \'undefined\' || __RAPIER_JXL_LIBJXL_S2__ === true) && libjxl && (typeof __RAPIER_JXL_TEACH__ === \'undefined\' || __RAPIER_JXL_TEACH__ === true) && globalThis.__RAPIER_JXL_ANIM_OPT === true;', 'export const toolWeightsOn = () => false;');
  }
  if (path.endsWith('/ssimulacra2-reference.mjs')) {
    let next = sub(text,
      "  for (const key of Object.keys(options ?? {})) if (key !== 'cacheBytes' && key !== 'immutable' && key !== 'arithmetic')\n    throw fault('JXL_OPTIONS', 'unknown option: ' + key);",
      '');
    next = sub(next, "  const {cacheBytes = 0, immutable = false, arithmetic = 'binary64'} = options ?? {};", "  const {cacheBytes = 0} = options ?? {}, immutable = true, arithmetic = 'binary64';");
    next = sub(next, '  if (!immutable && typeof reference !== \'function\') {', '  if (false) {');
    return sub(next,
      "  if (arithmetic !== 'binary64' && arithmetic !== 'libjxl') throw new RangeError('arithmetic: binary64 or libjxl');",
      '');
  }
  if (path.endsWith('/ssimulacra2-arithmetic.mjs')) {
    let next = sub(text,
      'export function referenceArena(scales, pairs = [], channelMask = 7, reuse = null) {',
      'export function referenceArena(scales) { const pairs = [], channelMask = 7, reuse = null;');
    next = sub(next,
      '  const canReuse = !!(isLiveArena(reuse) && (reuse.cap - reuse.start >= span || arenaTop() === reuse.cap));',
      '  const canReuse = false;');
    next = sub(next,
      '  const places = pairs.map(width => { if (!width) return null; const rowBytes = ssimulacra2Layout(Math.abs(width),1,{channels:channelMask}).rowBytes, p = {rowBytes, scratch0:take(rowBytes), sums0:take(144)}; return width < 0 ? p : {...p, scratch1:take(rowBytes), sums1:take(144)}; });',
      '  const places = [];');
    next = sub(next,
      'export const scaleBand = ((typeof __RAPIER_JXL_UPLOAD__ !== \'undefined\' && __RAPIER_JXL_UPLOAD__ === true) || (typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== \'undefined\' && __RAPIER_JXL_CAPTURE_PHOTO__ === true)) ? function scaleBand(a,b,w,h,g,first,end,place,sparse) {',
      'export const scaleBand = null; const _unusedScaleBand = false ? function scaleBand(a,b,w,h,g,first,end,place,sparse) {');
    next = sub(next,
      '    if (b1 && (((typeof __RAPIER_JXL_LIBJXL_S2__ === \'undefined\' || __RAPIER_JXL_LIBJXL_S2__ === true) && libjxl) || !metricBand2 || !kernel.s2MetricBand2)) {',
      '    if (b1) {');
    next = sub(next,
      '    const mask = only0 ? (boundD ? 2 : channelMask) : 7, fullMask = only0 && boundD ? 7 : mask;\n    const boundBit = only0 ? (boundD ? 10240 : mask !== 7 ? mask << 10 : 0) : 0;',
      '    { const b1 = null, only0 = false, boundD = false, startScale = 0, libjxl = false, mask = 7, fullMask = 7, boundBit = 0;');
    next = sub(next, '    return b1 ? [out0, out1] : out0;\n  } finally { releaseAboveLive(mark); }', '    return out0; }\n  } finally { releaseAboveLive(mark); }');
    next = sub(next, 'export function scaleSums(', 'export const scaleSums = null; function _unusedScaleSums(');
    next = sub(next, 'export function scoreScale0Bands(', 'export const scoreScale0Bands = null; function _unusedScoreScale0Bands(');
    return sub(next, 'export function downsample(', 'export const downsample = null; function _unusedDownsample(');
  }
  if (path.endsWith('/ssimulacra2-memory.mjs')) {
    let next = sub(text,
      '  const pixels = s2Dimensions(width, height), map = options.map ?? false;\n  const mask = options.channels ?? (map ? 1 : 7), cached = options.cached ?? 0, cachedP1 = options.cachedP1 ?? 0, retain = options.retain ?? 0;\n  if (![mask,cached,cachedP1,retain].every(n => Number.isInteger(n) && n >= 0 && n <= 7) || !mask\n      || map && (mask & (mask - 1)))\n    throw fault(\'JXL_INPUT\',\'masks or mapChannel\');',
      '  const pixels = s2Dimensions(width, height), map = false, mask = 7, cached = options.cached ?? 0, cachedP1 = options.cachedP1 ?? 0, retain = 0;');
    return sub(next, '    if (options.resident || !((cachedMask | retain) & bit)) return 0;', '    if (true) return 0;');
  }
  if (path.endsWith('/capture-gradient-page.mjs')) {
    let next = sub(text, '    if (!measured) {', '    if (true) {');
    return sub(next, '  if (measured && landed.unmeasured && landed.unmeasured.q !== landed.q) {', '  if (false) {');
  }
  if (path.endsWith('/photo-dct.mjs')) {
    let next = sub(text,
      '    (qc >= 99 ? 0.19 - 0.16 * (qc - 99) : qc >= 30 ? 0.1 + (100 - qc) * 0.09 : 53 / 3000 * qc * qc - 23 / 20 * qc + 25));',
      '    (0.1 + (100 - qc) * 0.09));');
    next = sub(next,
      '  const components = [0, 1, 2].map(() => ({h: 1, v: 1, stride, rows, quant: null, coeffs: options.packed && kernelHooks.rgbBand ? null : new Int16Array(stride * rows * 64)}));',
      '  const components = [0, 1, 2].map(() => ({h: 1, v: 1, stride, rows, quant: null, coeffs: new Int16Array(stride * rows * 64)}));');
    next = sub(next,
      '  if (!kernelHooks.rgbTiles && !(options.packed && kernelHooks.rgbBand)) kernelHooks.ensure?.();\n  if (!kernelHooks.rgbTiles && !(options.packed && kernelHooks.rgbBand))',
      '  if (!kernelHooks.rgbTiles) kernelHooks.ensure?.();\n  if (!kernelHooks.rgbTiles)');
    next = sub(next,
      '  if (options.packed && kernelHooks.rgbBand?.(data, width, height, {components, tableOf, cflOf, basis: COSINES, quantScale})) {',
      '  if (false) {');
    return sub(next,
      '  const ramp = pictureOpts.dcRamp && qc < 70 ? Math.min(1, (70 - qc) / 20) : 0;',
      '  const ramp = 0;');
  }
  if (path.endsWith('/v7/ordinary-still-policy.mjs')) {
    let next = sub(text, "import {S2_LOOK, lookMetadata} from '../look-table.mjs';", "import {lookMetadata} from '../look-table.mjs'; const S2_LOOK = false;");
    next = sub(next, "import {needsStillWindow, needsWideWindow, ownedStillWindow, ordinaryStillWindow, ordinaryStillWindowNow, earlierStillWindow, stillFloor, stillFloorSync,",
      "import {needsStillWindow, needsWideWindow, ownedStillWindow, ordinaryStillWindow, ordinaryStillWindowNow, stillFloor, stillFloorSync,");
    next = sub(next, "  if (!(grain > 0) || effort === 4 && opaque && (smallPictures() && singleGroup(f.width, f.height) || intent < 0.85 - 1e-9)) return intent;", '  if (!(grain > 0)) return intent;');
    next = sub(next, "export function ordinaryStillDecision(intent, picture, {exactAllowed = true, facts: suppliedFacts, effort, filteredStill = false, wide = false, stated = false, fifthStart = false, jpeg, shared: sharedLow = true, measuringEffort = MEASURED_EFFORT} = {}) {",
      "export function ordinaryStillDecision(intent, picture, {exactAllowed = true, facts: suppliedFacts, effort, wide = false, jpeg, shared: sharedLow = true} = {}) { const filteredStill = true, stated = false, fifthStart = false, measuringEffort = MEASURED_EFFORT;");
    next = sub(next, "  const recast = read.soft === true && read.palette && read.smooth !== true && !read.screenLike && intent < NATIVE_STILL_CALIBRATION.exactIntent &&\n    effort >= 1 && effort < MEASURED_EFFORT;",
      "  const recast = read.soft === true && read.palette && read.smooth !== true && !read.screenLike && intent < NATIVE_STILL_CALIBRATION.exactIntent && effort >= 1;");
    next = sub(next, "    if (effort >= measuringEffort) return {quality: intent * 100, route: 'photo', facts};", "    if (false) return null;");
    next = sub(next, "  const fastFive = fastFivePhoto(effort, intent, facts, {filteredStill, wide, stated, fifthStart});\n  const decisionFacts = fastFive && !facts.preferXYB ? {...facts, preferXYB: true} : facts;\n  const decisionEffort = filteredStill && measuringEffort < MEASURED_EFFORT && effort >= measuringEffort && !fastFive && !fifthStart ? MEASURED_EFFORT : effort;",
      "  const fastFive = false, decisionFacts = facts, decisionEffort = effort;");
    next = sub(next, "  const predictionEffort = wide && decisionEffort < MEASURED_EFFORT ? 1 : commonLow ? 3 : decisionEffort;",
      "  const predictionEffort = wide ? 1 : commonLow ? 3 : decisionEffort;");
    next = sub(next, "  if (decisionEffort >= MEASURED_EFFORT && effort < MEASURED_EFFORT) return {quality: curve, route: curve === 100 ? 'exact' : 'photo', facts};\n", '');
    next = subAll(next, ', ...(fastFive && {fastFive: true})', '');
    next = sub(next, "  const model = !wide && sharedLow && filteredStill && curve < 100 && effort >= 1 && effort < MEASURED_EFFORT && windowed &&",
      "  const model = !wide && sharedLow && curve < 100 && effort >= 1 && windowed &&");
    next = sub(next, "  effort >= 1 && effort < MEASURED_EFFORT && facts.shorterSide >= 256 && !facts.palette && facts.preferXYB;",
      "  effort >= 1 && facts.shorterSide >= 256 && !facts.palette && facts.preferXYB;");
    next = sub(next,
      "  if ((!S2_LOOK || intent >= 0.85 - 1e-9) && shared && effort <= 3) return {earlier: at(3), first: null};\n  const first = effort > 1 && shared ? at(1) : null;\n  return {earlier: at(effort), first};",
      "  return {earlier: at(shared ? 3 : effort), first: null};");
    next = sub(next,
      "const firstOwned = (first, intent) => !!first && ownedStillWindow(first, 1, intent);\nexport const firstStill = (typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) ? null : async (intent, picture, first, signal, effort) =>\n  firstOwned(first, intent) ? earlierStillWindow(intent, picture, first, 1, signal, null, effort) : first;",
      "const firstOwned = () => false;\nexport const firstStill = null;");
    next = sub(next,
      "export const lowerOfEarlier = (reading, earlier, first) => {\n  const own = lowerOf(reading, earlier), low = first && lowerOf(reading, first);\n  const filtered = low && atMost(low.lowFilteredQuality ?? filteredQuality(low.quality), own.lowFilteredQuality ?? filteredQuality(own.quality, false));\n  const pick = low && atMost(low.quality, own.quality) && filtered ? low : own;\n  // The earlier still's own filtered quality, which lowerOf drops for a lower one where the reading names none.\n  const kept = earlier.lowFilteredQuality !== undefined && own.lowFilteredQuality === undefined && {...own, lowFilteredQuality: earlier.lowFilteredQuality};\n  return low ? bothPictures(acrossStep(pick, [own, kept, low]), own, low) : acrossStep(pick, [own, kept]);\n};",
      "export const lowerOfEarlier = (reading, earlier) => {\n  const own = lowerOf(reading, earlier);\n  const kept = earlier.lowFilteredQuality !== undefined && own.lowFilteredQuality === undefined && {...own, lowFilteredQuality: earlier.lowFilteredQuality};\n  return acrossStep(own, [own, kept]);\n};");
    next = sub(next,
      '    (effort >= 4 || effort === 3 && smallPicture(f.width, f.height));',
      '    (effort === 3 && smallPicture(f.width, f.height));');
    next = sub(next,
      "  if (native.decision?.calibratedWindow) {\n    const d = stillWindowNow(intent, picture, native.decision, landEffort, signal, false, null, null);\n    return needsFloor(d, landEffort, intent) ? floor(intent, picture, d, signal, landEffort) : d;\n  }",
      "  if (native.decision?.calibratedWindow) return stillWindowNow(intent, picture, native.decision, landEffort, signal, false, null, null);");
    next = sub(next,
      "    const first = native.first && (firstOwned(native.first, intent) ? retainedStillWindow(intent, picture, native.first, 1, signal, sharedState, landEffort) : native.first);",
      "    const first = null;");
    next = sub(next,
      "      decision = stillWindowNow(intent, picture, native.decision, landEffort, signal, false, native.cap ?? null, sharedState);\n      if (native.cap && native.cap.quality < decision.quality - 0.011) {\n        const c = {quality: native.cap.quality, ...(native.cap.quality >= 80 && {lowFilteredQuality: filteredQuality(native.cap.quality, false)})};\n        decision = {...lowerOf(decision, c), route: 'photo', facts: native.decision.facts};\n      }",
      "      decision = stillWindowNow(intent, picture, native.decision, landEffort, signal, false, null, sharedState);");
    next = sub(next, "  const filteredStill = options?.filteredStill !== false, measuringEffort = options?.measuringEffort ?? MEASURED_EFFORT;",
      "  const filteredStill = true, measuringEffort = MEASURED_EFFORT;");
    next = sub(next,
      "  let later = null, laterAsked = false, fifthAsked = false;\n  const deferred = (intent, picture, decision) => { later = decision; return decision; };\n  const floorOf = (intent, picture, decision, signal, effort, sharedState = null) => laterAsked ? deferred(intent, picture, decision) : stillFloorNow(intent, picture, decision, signal, effort, sharedState);",
      "  let later = null, laterAsked = false; const fifthAsked = false;\n  const floorOf = stillFloorNow;");
    next = sub(next, "    let decision = ordinaryStillDecision(intent, picture, {...capabilities, filteredStill, measuringEffort, ...(fifthAsked && {fifthStart: true})});",
      "    let decision = ordinaryStillDecision(intent, picture, {...capabilities, filteredStill});");
    next = sub(next, "    if (filteredStill && capabilities?.effort >= measuringEffort && !decision?.fastFive && !fifthAsked) return withFiveShapes(intent, picture, capabilities, decision);\n", '');
    next = sub(next, "    fifthQuality(codec, picture) {\n      pending = null; later = null; laterAsked = true; fifthAsked = true;\n      try {\n        const now = nativeRead(codec.qualityIntent, picture, {exactAllowed: true, effort: codec.effort});\n        return now !== null ? coding(codec, now).quality : null;\n      } finally { laterAsked = false; fifthAsked = false; }\n    },\n", '');
    next = sub(next, "    if (laterAsked) return deferred(intent, picture, decision);\n", "");
    next = sub(next,
      "    const capQ = (typeof __RAPIER_JXL_S2_LOOK__ !== 'undefined' && __RAPIER_JXL_S2_LOOK__ === true) && capabilities?.effort === 3 && capabilities?.capQuality !== undefined && decision?.route === 'photo' &&\n      !decision.settled && !decision.calibratedWindow && usesRegionalCalibration(intent, 3) &&\n      decision.facts?.shorterSide >= 256 && !decision.facts.palette && decision.facts.preferXYB ? capabilities.capQuality : undefined;\n    if (capQ !== undefined) {\n      const cap = {quality: capQ, ...(capQ >= 80 && {lowFilteredQuality: filteredQuality(capQ, false)})};\n      if (capQ < decision.quality - 0.011) decision = {...lowerOf(decision, cap), route: 'photo', facts: decision.facts};\n      else if (decision.today && capQ < decision.today.quality - 0.011) decision = {...decision, today: lowerOf(decision.today, cap)};\n    }",
      "    const capQ = undefined;");
    next = sub(next,
      "      const landed = d => needsFloor(d, capabilities.effort, intent) ? floorOf(intent, picture, d, options?.signal, capabilities.effort) : d;\n      const now = ordinaryStillWindowNow(intent, picture, decision, capabilities.effort, options?.signal, null, landed);\n      if (now) return now;\n      if (windowsNow()) {\n        try { return landed(stillWindowNow(intent, picture, decision, capabilities.effort, options?.signal, false, null, null)); }",
      "      const now = ordinaryStillWindowNow(intent, picture, decision, capabilities.effort, options?.signal, null);\n      if (now) return now;\n      if (windowsNow()) {\n        try { return stillWindowNow(intent, picture, decision, capabilities.effort, options?.signal, false, null, null); }");
    next = sub(next,
      "    const asked = laterAsked;\n    laterAsked = false;\n    try {\n      const now = nativeRead(codec.qualityIntent, view, {effort: codec.effort, jpeg, facts, stated: true});\n      if (now !== null) return now;\n      const native = pending; pending = null;\n      return native && await nativeOwned(codec, view, native);\n    } finally { laterAsked = asked; }",
      "    const now = nativeRead(codec.qualityIntent, view, {effort: codec.effort, jpeg, facts});\n    if (now !== null) return now;\n    const native = pending; pending = null;\n    return native && await nativeOwned(codec, view, native);");
    next = sub(next, "      ...(decision.lowBoth && {lowBoth: true}),\n", "");
    next = sub(next, ',\n      ...(decision.measuredScore !== undefined && {measuredScore: decision.measuredScore, measuredFloor: decision.measuredFloor})', '');
    next = sub(next,
      "    read(codec, picture, asked) {\n      pending = null; later = null; laterAsked = asked?.floorLater === true; fifthAsked = asked?.fifthStart === true;\n      try {\n        const capabilities = asked && ('floorLater' in asked || 'fifthStart' in asked) ? (({floorLater: _later, fifthStart: _fifth, ...rest}) => rest)(asked) : asked;\n        // The lossy retry beside an exact answer (still.mjs unlettered, ruling 276) codes the intent's number, except a\n        // picture with alpha, which keeps its prediction there: a 48 x 29 cut-out read 94 at q90 and its file was the exact\n        // capture, and the retry's intent's number then wrote the smaller file 6.2 under its look.\n        if (codec.qualityIntent !== undefined && capabilities?.exactAllowed === false) {\n          const decision = codec.effort < measuringEffort ? reader.read(codec, picture, {...capabilities, exactAllowed: true}) : null;\n          later = null;\n          return decision?.facts && decision.facts.alpha !== false && decision.route === 'photo' ? coding(codec, decision) : number(codec);\n        }\n        const decision = reader.read(codec, picture, capabilities);\n        return decision === null ? null : coding(codec, decision);\n      } finally { fifthAsked = false; }\n    },\n    settleSync(codec, picture, {exactAllowed = true, jpeg, capQuality} = {}) {\n      pending = null; later = null; laterAsked = false;\n      const now = nativeRead(codec.qualityIntent, picture, {exactAllowed, effort: codec.effort, jpeg, capQuality});",
      "    read(codec, picture, asked) {\n      pending = null;\n      if (codec.qualityIntent !== undefined && asked?.exactAllowed === false) {\n        const decision = reader.read(codec, picture, {...asked, exactAllowed: true});\n        return decision?.facts && decision.facts.alpha !== false && decision.route === 'photo' ? coding(codec, decision) : number(codec);\n      }\n      const decision = reader.read(codec, picture, asked);\n      return decision === null ? null : coding(codec, decision);\n    },\n    settleSync(codec, picture, {exactAllowed = true, jpeg} = {}) {\n      pending = null;\n      const now = nativeRead(codec.qualityIntent, picture, {exactAllowed, effort: codec.effort, jpeg});");
    next = sub(next,
      "    async project(codec, ownedPicture, {jpeg, floorLater = false} = {}) {\n      const native = pending; pending = null; later = null; laterAsked = floorLater;",
      "    async project(codec, ownedPicture, {jpeg} = {}) {\n      const native = pending; pending = null;");
    next = sub(next, "        if (filteredStill && codec.qualityIntent > 0.92 + 1e-9 && codec.effort < measuringEffort) {",
      "        if (codec.qualityIntent > 0.92 + 1e-9) {");
    next = sub(next, "        let decision = ordinaryStillDecision(codec.qualityIntent, ownedPicture, {effort: codec.effort, filteredStill, wide: true, jpeg, measuringEffort});",
      "        let decision = ordinaryStillDecision(codec.qualityIntent, ownedPicture, {effort: codec.effort, filteredStill, wide: true, jpeg});");
    next = sub(next, "        if (filteredStill && codec.effort >= measuringEffort) return decision ? coding(codec, decision) : number(codec);\n", "");
    next = sub(next, "          : ordinaryStillDecision(codec.qualityIntent, ownedPicture, {effort: codec.effort, filteredStill: true, jpeg, facts, measuringEffort}));",
      "          : ordinaryStillDecision(codec.qualityIntent, ownedPicture, {effort: codec.effort, filteredStill: true, jpeg, facts}));");
    next = sub(next,
      "    deferredFloor() { return later; },\n    async floor(codec, picture, decision) {\n      const fe = !S2_LOOK && codec.effort < 3 && decision?.facts && sharesLowPicture(codec.qualityIntent, decision.facts, codec.effort, {filteredStill: true, wide: false}) ? 3 : codec.effort;\n      const floored = await stillFloor(codec.qualityIntent, picture, decision, options?.signal, fe);\n      if (closed) throw fault('JXL_INTERNAL', 'ordinary-still-policy:closed');\n      return coding(codec, floored);\n    },\n    destroy() { closed = true; pending = null; later = null; reader.destroy(); },",
      "    destroy() { closed = true; pending = null; reader.destroy(); },");
    next = sub(next, "  if (intent === undefined || !(intent > 0.92) || !(codec.quality < 100) || !((codec.effort ?? 0) < STILL_MEASURED_EFFORT)) return null;",
      "  if (intent === undefined || !(intent > 0.92) || !(codec.quality < 100)) return null;");
    return next;
  }
  if (path.endsWith('/v7/ordinary-still-window.mjs')) {
    let next = sub(text, "import {photoXYBBands} from '../photo-bands.mjs';\n", '');
    next = sub(next, "import {measuredTarget} from '../photo-browser-margin.mjs';\n", '');
    next = sub(next, "import {photoCoefficientSteps, coeffLookSettle} from '../photo-dct.mjs';",
      "import {photoCoefficientSteps} from '../photo-dct.mjs'; const coeffLookSettle = null;");
    next = sub(next, "import {S2_LOOK} from '../look-table.mjs';", "const S2_LOOK = false;");
    next = sub(next, "import {NATIVE_STILL_CALIBRATION, filteredStillQuality, coeffLookPadding} from './native-still-prediction.mjs';",
      "import {NATIVE_STILL_CALIBRATION, filteredStillQuality} from './native-still-prediction.mjs'; const coeffLookPadding = null;");
    next = sub(next, "import {STILL_MEASURED_EFFORT} from '../effort-level.mjs';\n", '');
    next = sub(next, "import {sampleThreads} from '../photo-look-meter.mjs';", "const sampleThreads = null;");
    next = sub(next, "import {joinedBand, ownedStrip} from '../band-rows.mjs';", "import {joinedBand} from '../band-rows.mjs'; const ownedStrip = null;");
    next = subAll(next, 'effort >= 1 && effort <= 5', 'effort >= 1');
    next = sub(next,
      "function evalProbeOnWin(sharedState, ref, win, probe, wide) {\n  if (!wide && sharedState) {",
      "function evalProbeOnWin(sharedState, ref, win, probe) {\n  const wide = false;\n  if (sharedState) {");
    next = sub(next,
      "  try { return stillWindowNow(intent, picture, decision, effort, signal, wide, cap, sharedState); }",
      "  try { return wideStillWindow(intent, picture, decision, signal); }");
    next = sub(next,
      "export const earlierStillWindow = (typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) ? null : async function earlierStillWindow(intent, picture, decision, effort, signal, sharedState = null, coded = effort) {",
      "export const earlierStillWindow = null; async function _unusedEarlierStillWindow(intent, picture, decision, effort, signal, sharedState = null, coded = effort) {");
    next = sub(next, "  const threads = S2_LOOK ? null : sampleThreads(width * height);", "  const threads = null;");
    next = sub(next,
      "  const helperStep = uploadCacheBudget(width * height) >= (32 << 20) ? 64 : 32, sent = new Set();\n  const threaded = probe.splittable !== false && typeof stream.pushStrip === 'function' && stream.pushStrip(null, null, helperStep);\n  const step = threaded ? helperStep : 32;",
      "  const step = 32;");
    next = sub(next,
      "      if (threaded) {\n        for (let at = b0; at < b1; at += 64) if (!sent.has(at)) { sent.add(at); stream.pushStrip(at, ownedStrip(strip(at))); }\n        check();\n        continue;\n      }\n",
      "");
    next = sub(next,
      "    if (!(typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) && lastFloor && out && out.lowFilteredOther === undefined && !out.lowBoth) {",
      "    if (lastFloor && out && out.lowFilteredOther === undefined) {");
    next = sub(next, "  const {lowFilteredOther: _o, lowBoth: _b, windowRead: _r, ...measured} = decision;",
      "  const {lowFilteredOther: _o, windowRead: _r, ...measured} = decision;");
    next = sub(next, '      return keepIfMatch(markFive(out, landed.s));', '      return keepIfMatch(out);');
    next = sub(next, '      return keepIfMatch(markFive(atOut(landed.q), landed.s));', '      return keepIfMatch(atOut(landed.q));');
    next = sub(next, '    if (landed.q === q0 && landed.s >= T && landed.s <= T + WHOLE.band) return keepIfMatch(markFive(decision, landed.s));\n    return keepIfMatch(landed.s >= T ? markFive(at(landed.q), landed.s) : {...at(top), lowFilteredQuality: undefined});', '    if (landed.q === q0 && landed.s >= T && landed.s <= T + WHOLE.band) return keepIfMatch(decision);\n    return keepIfMatch(landed.s >= T ? at(landed.q) : {...at(top), lowFilteredQuality: undefined});');
    next = sub(next,
      "function stillWindowRead(intent, picture, decision, effort, signal, _wide, cap, sharedState, reads) { const wide = !(typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) && _wide;\n  if (!(typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) && wide) return wideStillWindow(intent, picture, decision, signal);",
      "function stillWindowRead(intent, picture, decision, effort, signal, _wide, cap, sharedState, reads) { const wide = false;");
    next = sub(next,
      '  const cappedAbove = !!(cap && cap.lowFilteredQuality === undefined && Math.min(q1, Math.round(q1 * 100) / 100) >= cap.quality - 0.011);',
      '  const cappedAbove = false;');
    return next;
  }
  if (path.endsWith('/v7/capture-photo-runner.mjs')) {
    let next = sub(text, "import {lowLexer} from '../look-table.mjs';\n", '');
    next = sub(next,
      "  const target = targetSteps ? targetSteps(settings, selected) : null;",
      "  const target = null;");
    next = sub(next,
      "    if (recorded?.lexer) facts.lexer = recorded.lexer;\n",
      "");
    next = sub(next,
      "lowPhotoSteps(data, width, height, {...settings, colorSpace: 'srgb'}, route, lowLexer() && (settings.effort === 4 || settings.effort === 5) ? lexer : null)",
      "lowPhotoSteps(data, width, height, {...settings, colorSpace: 'srgb'}, route)");
    next = sub(next,
      "      coding.regionQuality = lookingReader(intent, reading(false), {measureLarge: true, measured: Boolean(runPhoto) && effort >= MEASURED_EFFORT, effort, effortOne: coding.regionQuality});\n      if (runPhoto && effort >= 4 && effort < MEASURED_EFFORT)\n        coding.floorRegionQuality = lookingReader(intent, reading(false), {measureLarge: true, measured: false, effort: 3, effortOne: reading(true)});\n      // The measured ladder also tries a landing measured on every region (capture-region-look.mjs `full`), kept only\n      // where its file is smaller (capture-photo-ladder.mjs).\n      if (runPhoto && effort >= MEASURED_EFFORT) coding.lowerRegionQuality = lookingReader(intent, reading(false), {measureLarge: true, effort: MEASURED_EFFORT - 1, full: true});",
      "      coding.regionQuality = lookingReader(intent, reading(false), {measureLarge: true, measured: false, effort, effortOne: coding.regionQuality});");
    next = sub(next,
      "    if (runPhoto && effort >= MEASURED_EFFORT) return runPhoto({input, options, hooks, coding, photo, exact});\n",
      "");
    next = sub(next,
      "    if (!runPhoto && backend.enableWholeLow !== false) {\n      const wholeLow = backend.wholeLow ?? lowWholeCaptureSteps;\n      if (effort >= 3 && effort < MEASURED_EFFORT && coding.readingIntent !== undefined)\n        await (backend.prepareWholeLow ?? windowsReady)(hooks.signal);\n      lowCoding = {...coding, wholeLow};\n    }",
      "    if (effort >= 3 && coding.readingIntent !== undefined) await windowsReady(hooks.signal);\n    lowCoding = {...coding, wholeLow: lowWholeCaptureSteps};");
    next = sub(next, "    const at = Math.max(FLOOR, effort);\n    if (!captureNoPhotoExact(lossy) && (!captureExact(lossy) || Math.min(effort, photo.effortCap) !== at) && exactCouldWin(lossy, picture ?? input, effort)) {",
      "    const at = Math.max(FLOOR, effort);\n    if ((!captureExact(lossy) || effort !== at) && exactCouldWin(lossy, picture ?? input, effort)) {");
    return sub(next,
      "    const lossy = runPhoto ? await runPhoto({input, options, hooks: quiet(true), coding, photo, exact})\n      : await runCaptureUsing(input, options, quiet(true), lowCoding, photo);",
      "    const lossy = await runCaptureUsing(input, options, quiet(true), lowCoding, photo);");
  }
  if (path.endsWith('/v7/low-photo.mjs')) {
    let next = sub(text, "import {lowPhotoPictureSteps, lowOtherPhotoSteps} from '../photo-low.mjs';",
      "import {lowPhotoPictureSteps} from '../photo-low.mjs';");
    next = sub(next,
      "export function lowPhotoSteps(data, width, height, options, route = lowPhotoRoute(data, width, height, options), lexer = null) {\n  // The route judged no screen (lowPhotoRoute): the split need not judge it again.\n  const steps = route === 'xyb' || route === 'xyb-smooth' ? lowPhotoPictureSteps(data, width, height, {...options, screen: false, smooth: route === 'xyb-smooth',\n      ...((lexer?.lfGroup && options.effort >= 3) && {chooseLfGroup: () => lexer.lfGroup(data, width, height, options.lowIntent)})})\n    : route === 'other' ? lowOtherPhotoSteps(data, width, height, options) : null;",
      "export function lowPhotoSteps(data, width, height, options, route = lowPhotoRoute(data, width, height, options)) {\n  const steps = route === 'xyb' || route === 'xyb-smooth' ? lowPhotoPictureSteps(data, width, height, {...options, screen: false, smooth: route === 'xyb-smooth'}) : null;");
    return sub(next,
      "  if (!xyb && options.effort < 4) return null;\n  if (facts) { if (facts.alpha) return null; }\n  else if (!opaquePixels(data)) return null;\n  return xyb ? smoothDecides(options, width, height) && smoothPhoto(data, width, height, facts) ? 'xyb-smooth' : 'xyb' : 'other';",
      "  if (!xyb) return null;\n  if (facts) { if (facts.alpha) return null; }\n  else if (!opaquePixels(data)) return null;\n  return smoothDecides(options, width, height) && smoothPhoto(data, width, height, facts) ? 'xyb-smooth' : 'xyb';");
  }
  if (path.endsWith('/v7/upload.mjs')) {
    let next = sub(text, "import {serveMeter} from '../photo-look-strip-serve.mjs';\n", '');
    next = sub(next, "import {CAPTURE_PROTECTION} from '../capture-protection.mjs';\n", '');
    next = sub(next, "      !codec.progressive && !arenaLeased() && !options[CAPTURE_PROTECTION] &&\n", "      !codec.progressive && !arenaLeased() &&\n");
    next = sub(next, "    smoothDecides(direct) && smoothPhoto(read.input.data, read.input.width, read.input.height), direct.lowFilteredQuality, direct.lowFilteredOther, direct.lowBoth,\n",
      "    smoothDecides(direct) && smoothPhoto(read.input.data, read.input.width, read.input.height), direct.lowFilteredQuality, direct.lowFilteredOther, false,\n");
    next = sub(next, "function* splitAsk(data, width, height, {quality, gaborish, lowIntent, effort, lowFilteredQuality, lowFilteredOther, lowBoth, lowHighQ}) {\n  if (lowIntent !== undefined) return (yield {split: {pixels: width * height,\n    run: (helpers, options) => encodeLowSplit(data, width, height, quality, effort, helpers, {...options, smooth: smoothDecides({effort, quality}) && smoothPhoto(data, width, height), lowFilteredQuality, lowFilteredOther, lowBoth, ...(lowHighQ && {lowHighQ})})}}) ?? null;",
      "function* splitAsk(data, width, height, {quality, gaborish, lowIntent, effort, lowFilteredQuality, lowFilteredOther, lowHighQ}) {\n  if (lowIntent !== undefined) return (yield {split: {pixels: width * height,\n    run: (helpers, options) => encodeLowSplit(data, width, height, quality, effort, helpers, {...options, smooth: smoothDecides({effort, quality}) && smoothPhoto(data, width, height), lowFilteredQuality, lowFilteredOther, ...(lowHighQ && {lowHighQ})})}}) ?? null;");
    next = sub(next, "lowBoth: settings.lowBoth, ", "");
    return sub(next, "  // The floor's whole reading and sampled tiles on the helpers (photo-look-strip-serve.mjs).\n  meter: serveMeter,\n", '');
  }
  if (path.endsWith('/v7/module-runtime.mjs')) {
    let next = sub(text, "import {ownFile} from './module-role.mjs';\n", '');
    next = sub(next, "import {RETAIN_INPUT, MAX_PENDING_BYTES} from './ownership.mjs';\n", '');
    next = sub(next, "import {CONFIGURED_WEBGPU} from './webgpu.mjs';\n", '');
    next = sub(next, 'export function moduleRuntime(module, {name, gpu = false, helpers, helper: file, ready} = {}) {',
      'export function moduleRuntime(module, {name, helpers, helper: file, ready} = {}) { const gpu = false;');
    next = sub(next,
      "      const execution = {maxPixels, ...(!(typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__ === true) && gpu && encodes(operation) && {webgpu: options.webgpu ?? hooks.webgpu})};",
      '      const execution = {maxPixels};');
    next = sub(next,
      "        ...(operation === 'capture' && options.webgpu === undefined && hooks.webgpu !== undefined && {webgpu: hooks.webgpu}),\n        ...(!(typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__ === true) && operation === 'format' && hooks.webgpu !== undefined && {[CONFIGURED_WEBGPU]: hooks.webgpu}), signal: hooks.signal, onProgress: hooks.onProgress,\n        ...(hooks.onFrame && {onFrame: hooks.onFrame}), ...(!((typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__ === true) || (typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true)) && name === 'rapier-jxl/animation' && hooks.retainInput && {[RETAIN_INPUT]: hooks.retainInput}), ...(!((typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__ === true) || (typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true)) && name === 'rapier-jxl/animation' && hooks.maxPendingBytes !== undefined && {[MAX_PENDING_BYTES]: hooks.maxPendingBytes})};",
      "        signal: hooks.signal, onProgress: hooks.onProgress};");
    next = sub(next,
      "      if (!(typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__ === true) && gpu && (encodes(operation) || operation === 'format') && webgpu === 'required') await gpu('required');\n",
      '');
    return sub(next,
      "  const lone = ((typeof __RAPIER_JXL_JPEG__ !== 'undefined' && __RAPIER_JXL_JPEG__ === true) || (typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__ === true) || (typeof __RAPIER_JXL_NO_HELPERS__ !== 'undefined' && __RAPIER_JXL_NO_HELPERS__ === true)) ? null : hooks => ({\n    owned: hooks.owned !== false,\n    // The reservation's helper count: the meter's whole reading at efforts 1-5 runs on as many threads (photo-look-meter.mjs).\n    count: hooks.helpers?.count ?? 0,\n    // The module file's `meter` role, started as its helpers are (photo-look-strip-serve.mjs).\n    meterFile: helper ? ownFile(helper.role.replace(/ helper$/, ' meter'), helper.url) : null,\n    stage: (pixels, jobBytes, geometry, floor) => {\n      if (!pool) return;\n      return helperModule(hooks.signal).then(({reservedHelpers, retireBandHelpers}) => retireBandHelpers(hooks.owner ?? hooks.helpers,\n        jobBytes !== undefined && reservedHelpers(hooks.helpers, pixels, jobBytes, floor) > 0 ? geometry : undefined));\n    },\n    pool: hooks.alone === false ? undefined : async (pixels, jobBytes, geometry, floor) => {\n      const {reservedHelpers, helperPool, retireBandHelpers} = await helperModule(hooks.signal);\n      if (reservedHelpers(hooks.helpers, pixels, jobBytes, floor) < (jobBytes === undefined ? 2 : 1)) {\n        await retireBandHelpers(hooks.owner ?? hooks.helpers);\n        return null;\n      }\n      // A runtime that starts no helper (an edge runtime): the job runs here, with the same bytes.\n      return helperPool(hooks.owner ?? hooks.helpers, hooks.helpers, pixels, helper, jobBytes, geometry, floor).catch(error => { if (error?.lost && !hooks.signal?.aborted) return null; throw error; });\n    },\n    split: hooks.owner ? async request => request?.pixels >= HELPER_PIXELS ? (await helperModule(hooks.signal)).splitOnIdle(hooks.owner, hooks.helpers, request, hooks.signal, helper) : undefined : undefined,\n  });",
      "  const lone = hooks => ({owned: hooks.owned !== false, split: hooks.owner ? async request => request?.pixels >= HELPER_PIXELS ? (await helperModule(hooks.signal)).splitOnIdle(hooks.owner, hooks.helpers, request, hooks.signal, helper) : undefined : undefined});");
  }
  if (path.endsWith('/photo-look-meter.mjs')) {
    let next = sub(text,
      "import {unifiedMeterBands, unifiedMeterBandBytes, unifiedMeterStripMaskBytes, prepareMeter, planPyramid25, unifiedMeterJoin} from './unified-meter.mjs';",
      "import {unifiedMeterBands, unifiedMeterBandBytes, prepareMeter} from './unified-meter.mjs'; const unifiedMeterStripMaskBytes = null, unifiedMeterJoin = null;");
    next = sub(next,
      "import {makeStripTask, stripSpan, stripRanges, copyStripLayout, copyStripOptions, orderedStripParts, stripReplyValid, runStripTask,\n  TOP_LEVEL} from './unified-meter-strip-transport.mjs';",
      "const makeStripTask = null, stripSpan = null, stripRanges = null, copyStripLayout = null, copyStripOptions = null, orderedStripParts = null, stripReplyValid = null, runStripTask = null, TOP_LEVEL = 3;");
    next = sub(next, "import {rebuildRows} from './band-rows.mjs';", "const rebuildRows = null;");
    next = sub(next, "import {sharedReply, readReply} from './photo-look-reply.mjs';", "const sharedReply = null, readReply = null;");
    next = sub(next, "import {startWorker, endOnClose} from './v7/worker-start.mjs';", "const startWorker = null, endOnClose = () => {};");
    next = sub(next,
      "  const pixels = width * height, pyrHeight = planPyramid25(width, height, METER.display.ppd).pyrHeight;\n  const streams = [null, null], done = [false, false];",
      "  const pixels = width * height;\n  const streams = [null], done = [false];");
    next = sub(next, "...(linearInput && {linearInput: true}), ...(slot && {coarse: true})});", "...(linearInput && {linearInput: true})});");
    next = sub(next,
      "    scoreBounded(shown, minJod) {\n      if (minJod > 0 && pyrHeight) {\n        const upper = run(1, shown);\n        if (upper < minJod) return {jod: upper, earlyExit: true};\n      }\n      return {jod: run(0, shown), earlyExit: false};\n    },\n",
      "");
    next = sub(next, "for (let i = 0; i < 2; i++)", "for (let i = 0; i < 1; i++)");
    return sub(next,
      "  const layout = planPyramid25(width, height, METER.display.ppd), helpers = wholeHelpers;\n  const pool = helpers && width * height >= HELPED_PIXELS && layout.pyrHeight > TOP_LEVEL ? poolOf(helpers) : null;\n  if (pool) return helpedWhole(rgba, width, height, pool, helpers, copyStripLayout(layout, width, height), tiled);",
      "");
  }
  if (path.endsWith('/photo-look.mjs')) {
    let next = sub(text, "import {s2Stream, s2Dims, scoresFromSums} from './photo-s2-stream.mjs';", "const s2Stream = null, s2Dims = null, scoresFromSums = null;");
    return next.replace(/\bS2\b/g, "(typeof __RAPIER_JXL_S2_LOOK__ !== 'undefined' && __RAPIER_JXL_S2_LOOK__ === true)");
  }
  if (path.endsWith('/unified-meter.mjs')) {
    let next = sub(text,
      "  rows = null, bottom = 0, top = null, kernelModule = null,\n  wantCells = false, views = 1, cellsViews = views, mode = null, coarse = false, masks = null, wantMasks = false,\n  poolTiles = null, fieldWeights = null,",
      "  kernelModule = null, poolTiles = null,");
    next = sub(next,
      "  const hi = top ?? pyrHeight, strip = hi < pyrHeight, [from, to] = rows ?? [0, height], unit = 1 << hi;\n  if (!Number.isInteger(bottom) || !Number.isInteger(hi) || bottom < 0 || hi < 0 ||\n      (pyrHeight ? bottom >= hi : bottom !== 0 || hi !== 0) || hi > pyrHeight ||\n      !Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to <= from || to > height ||\n      (strip ? bottom || hi > STRIP_TOP || from % unit || (to % unit && to !== height) : from || to !== height))\n    throw new Error('unifiedMeterBands: rows');\n  const needCells = Boolean(wantCells);\n  if (needCells && (strip || bottom)) throw new Error('unifiedMeterBands: strip fields require the full stream');\n  // `views: 2`: two decoder views of one reference in one stream (Fable meter-design-2 A). The reference is reduced and its\n  // masks made once; each view has its own rows, band sums and row totals, and finish(lower, view) scores one. The kernel\n  // calls and their order per view are the one-view stream's, so each view's score is the same to the bit.\n  const two = views === 2;\n  // A two-view stream keeps a cell field per view (cells2), so a cells reading scores both views in one stream too.\n  if ((views !== 1 && !two) || (two && bottom) || ((masks || wantMasks) && !strip)) throw new Error('unifiedMeterBands: views');\n  // A strip that takes its masks (`masks`, from its own earlier reading) or answers them (`wantMasks`) holds them whole, as a\n  // kept reference does (Fable meter-design-3 E). Masks are a pure function of the strip's reference rows.\n  const holdMasks = keepMasks || !!masks || wantMasks;\n  // `coarse` (Fable meter-design-2 C): level 0 is reduced but neither masked nor scored, so its band is exactly 0 and the\n  // JOD is the bound the adapter's bounded() makes from a full read with band 0 zeroed. A bounded probe reads it first.\n  if (coarse && (two || strip || bottom || needCells || !pyrHeight)) throw new Error('unifiedMeterBands: coarse');",
      "  const bottom = 0, hi = pyrHeight, strip = false, from = 0, to = height, needCells = false, wantCells = false, two = false, cellsViews = 1, mode = null, coarse = false, masks = null, wantMasks = false, fieldWeights = null, holdMasks = keepMasks;");
    next = sub(next,
      "  const placedRows = bottom ? new Uint8Array(levels[bottom].h) : null;\n  const effectiveDisplay = Object.fromEntries(['maxLuminance', 'minLuminance', 'contrast', 'ambientLux', 'reflectivity', 'exposure', 'ppd'].map(key => [key, disp[key]]));\n  const identity = JSON.stringify({version: 1, width, height, disp: effectiveDisplay, asymC0, asymStrength,\n    matchBug, bandRows, keepMasks, from, to, bottom, hi, wantCells,\n    ...(planarInput ? {linearInput: true} : {}), ...(two ? {views: 2} : {}), ...(two && needCells && cellsViews !== 2 ? {cellsViews} : {}), ...(coarse ? {coarse: true} : {}),\n    ...(poolTiles ? {poolTiles: {xs: poolTiles.xs, ys: poolTiles.ys}} : {})},\n    (_key, value) => Object.is(value, -0) ? 'negative-zero' : value);\n  const identityBytes = new TextEncoder().encode(identity);\n  const snapshotHeader = 14336;\n  if (identityBytes.length > SUMS_AT - snapshotHeader - 4) throw new RangeError('unifiedMeterBands: snapshot identity');",
      "  const placedRows = null;");
    next = sub(next, "  i32[(base + snapshotHeader) >> 2] = identityBytes.length;\n  u8.set(identityBytes, base + snapshotHeader + 4);\n", '');
    next = sub(next, "  let refReady = false, activeTwo = two, activeCells = needCells;", "  let refReady = false; const activeTwo = false, activeCells = false;");
    next = sub(next,
      "  const applyMode = m => {\n    if (!m) { activeTwo = two; activeCells = needCells; return; }\n    if ((m.views === 2 && !two) || (m.views !== 1 && m.views !== 2) || (m.wantCells && !wantCells))\n      throw new Error('unifiedMeterBands: mode');\n    activeTwo = m.views === 2;\n    activeCells = Boolean(m.wantCells);\n  };",
      "  const applyMode = () => {};");
    next = sub(next, "    layout: Object.freeze({version: 1, identity, numBands, pyrHeight, bottom, top: hi, bandRows, keepMasks, linearInput: planarInput}),\n", '');
    next = sub(next,
      "    place(y, ref, dist) {\n      alive();\n      const L = levels[bottom], count = ref.length / (3 * L.w);\n      if (!bottom || !(ref instanceof Float32Array) || !(dist instanceof Float32Array) ||\n          !Number.isInteger(y) || !Number.isInteger(count) || count < 1 || y < 0 || y + count > L.h || ref.length !== dist.length)\n        throw new RangeError('unifiedMeterBands: placed rows');\n      for (let r = y; r < y + count; r++) if (placedRows[r]) throw new Error('unifiedMeterBands: overlapping rows');\n      for (let p = 0; p < 3; p++) {\n        f32.set(ref.subarray(p * count * L.w, (p + 1) * count * L.w), (L.ref + p * L.span + y * L.rowBytes) >> 2);\n        f32.set(dist.subarray(p * count * L.w, (p + 1) * count * L.w), (L.dist + p * L.span + y * L.rowBytes) >> 2);\n      }\n      placedRows.fill(1, y, y + count);\n      L.placed += count;\n      let ready = L.n;\n      while (ready < L.h && placedRows[ready]) ready++;\n      const step = Math.max(1, Math.ceil(bandRows / (1 << bottom)));\n      while (L.n < ready) { L.n = Math.min(ready, L.n + step); pump(bottom); }\n    },\n",
      "");
    next = sub(next,
      "    save() {\n      alive();\n      const place = [];\n      for (let b = bottom; b <= hi; b++) for (const key of PLACE) place.push(levels[b][key] ?? 0);\n      return {version: 1, identity, arena: u8.slice(base, base + cursor), place: Int32Array.from(place), placedRows: placedRows?.slice() ?? null};\n    },\n    restore(snapshot) {\n      alive();\n      validateSnapshot(snapshot);\n      const {arena, place} = snapshot;\n      u8.set(arena, base);\n      refReady = keepRef && i32[refReadyAt >> 2] === 1;\n      if (placedRows) placedRows.set(snapshot.placedRows);\n      let i = 0;\n      for (let b = bottom; b <= hi; b++) for (const key of PLACE) { if (levels[b][key] !== undefined) levels[b][key] = place[i]; i++; }\n    },\n    validateSnapshot(snapshot) { alive(); return validateSnapshot(snapshot); },\n",
      "");
    next = sub(next, "    finish(lower = [], view = 0, lowerTiles = null, givenWeights = null) {", "    finish() { const lower = [], view = 0, lowerTiles = null, givenWeights = null;");
    next = sub(next, "  const columnRows = (L, view, j, r0, r1) => {\n    const out = new Float64Array((r1 - r0) * 3);\n    if (!L.fused) { const at = (view ? L.tRows2 : L.tRows)[j] >> 3; out.set(f64.subarray(at + r0 * 3, at + r1 * 3)); return out; }\n    const cols = (view ? L.tCols2 : L.tCols) >> 3, rowsAt = (view ? L.rowsAt2 : L.rowsAt) >> 3, n = L.colCount;\n    for (let r = r0; r < r1; r++) for (let c = 0; c < 3; c++)\n      out[(r - r0) * 3 + c] = (j < n ? f64[cols + (r * n + j) * 3 + c] : f64[rowsAt + r * 3 + c]) - (j ? f64[cols + (r * n + j - 1) * 3 + c] : 0);\n    return out;\n  };",
      "  const columnRows = (L, _view, j, r0, r1) => {\n    const out = new Float64Array((r1 - r0) * 3);\n    if (!L.fused) { const at = L.tRows[j] >> 3; out.set(f64.subarray(at + r0 * 3, at + r1 * 3)); return out; }\n    const cols = L.tCols >> 3, rowsAt = L.rowsAt >> 3, n = L.colCount;\n    for (let r = r0; r < r1; r++) for (let c = 0; c < 3; c++)\n      out[(r - r0) * 3 + c] = (j < n ? f64[cols + (r * n + j) * 3 + c] : f64[rowsAt + r * 3 + c]) - (j ? f64[cols + (r * n + j - 1) * 3 + c] : 0);\n    return out;\n  };");
    next = sub(next,
      "  const shiftLevel = (L, d) => {\n    if (L.ref) L.ref += d;\n    if (L.dist) L.dist += d;\n    if (L.dist2) L.dist2 += d;\n    if (L.sm) L.sm += d;\n    if (L.ring) L.ring += d;\n    if (L.sums) L.sums += d;\n    if (L.rowsAt) L.rowsAt += d;\n    if (L.cells) L.cells += d;\n    if (L.cells2) L.cells2 += d;\n    if (L.tCols) L.tCols += d;\n    if (L.tCols2) L.tCols2 += d;\n    if (L.sums2) L.sums2 += d;\n    if (L.rowsAt2) L.rowsAt2 += d;\n    if (L.rp) L.rp += d;\n  };",
      "  const shiftLevel = (L, d) => {\n    if (L.ref) L.ref += d;\n    if (L.dist) L.dist += d;\n    if (L.sm) L.sm += d;\n    if (L.ring) L.ring += d;\n    if (L.sums) L.sums += d;\n    if (L.rowsAt) L.rowsAt += d;\n    if (L.tCols) L.tCols += d;\n    if (L.rp) L.rp += d;\n  };");
    next = sub(next, "      if (L.tRows2) L.tRows2 = L.tRows2.map(at => at + d);\n", '');
    next = sub(next, "    if (rowsScratch) rowsScratch += d;\n", '');
    next = sub(next, "    if (refReadyAt) refReadyAt += d;\n", '');
    next = sub(next, "      if (keepRef) { refReady = true; i32[refReadyAt >> 2] = 1; }", "      if (keepRef) refReady = true;");
    next = sub(next, "      for (let b = 0; b < bottom; b++) {", "      if (false) for (let b = 0; b < bottom; b++) {");
    next = sub(next, "      if (activeCells && wantCells && pyrHeight && (view ? levels[0].cells2 : levels[0].cells)) {", "      if (false) {");
    return next;
  }
  if (path.endsWith('/photo-split.mjs')) {
    let next = sub(text,
      '  const basePicture = message.full && !message.upload ? {...v6, ...GABORISH} : uploadBandPicture(!!message.uploadFlat, grainOf(message.grain), quality);',
      '  const basePicture = uploadBandPicture(!!message.uploadFlat, grainOf(message.grain), quality);');
    next = sub(next, 'lumaDc: message.full ? Int32Array.from(dc[1]) : null', 'lumaDc: null');
    next = sub(next,
      'const splitContexts = c => c ? {...c, bucketOf: v => { let b = 0; for (const t of c.thresholds) if (v > t) b++; return b; }, ...acContexts(c.map, c.numDc, c.numCtxs)} : blockContexts(new Int32Array(0), 0, false);\nconst splitBuckets = (band, contexts) => {\n  if (!band.lumaDc || !contexts.thresholds.length) return {lumaBuckets: null, lumaW: 0};',
      'const splitContexts = () => blockContexts(new Int32Array(0), 0, false);\nconst splitBuckets = () => {\n  if (true) return {lumaBuckets: null, lumaW: 0};');
    next = sub(next,
      '  const contexts = splitContexts(message.contexts), ladder = !!message.contexts;',
      '  const contexts = splitContexts(null), ladder = false;');
    next = sub(next, "import {lfCoder, lfCoderFor} from './lf-coding.mjs';", "import {lfCoderFor} from './lf-coding.mjs'; const lfCoder = null;");
    next = sub(next, "export const raisedPlanLf = () => raisedLf ??= selectedDcCoder(6, 'rich');", 'export const raisedPlanLf = null;');
    next = sub(next, 'export const plainSampleSmaller = (data, width, height, quality, filteredQuality, smoothDc = false, effort) => {', 'export const plainSampleSmaller = null; const _unusedPlainSampleSmaller = (data, width, height, quality, filteredQuality, smoothDc = false, effort) => {');
    next = sub(next, "  if (chosen && lf === 3) selectedLf ??= selectedDcCoder(3, 'quick');\n  else if (chosen) selectedPlain ??= selectedDcCoder(3, 'quick', false);\n", '');
    next = sub(next, 'function* splitCandidateRest(split, data, clusters, hurry = false, observe = null, lfGroup) {', 'function* splitCandidateRest(split, data, clusters, hurry = false, observe = null) { const lfGroup = undefined;');
    return sub(next,
      '  const {key, frame} = message, band = held.get(key), model = frame ? frame.coding : message.model, sections = [], transfer = [];',
      '  const {key} = message, frame = null, band = held.get(key), model = message.model, sections = [], transfer = [];');
  }
  if (path.endsWith('/coefficient-ans.mjs')) {
    let next = sub(text,
      'export const BUDGETS = warmed([{maxClusters: 64, newClusterCost: 80, seeds: 128, switchCost: 5}, {maxClusters: 48, newClusterCost: 130, seeds: 128}, {maxClusters: 64, newClusterCost: 90, seeds: 128, everyConfig: true}]);',
      'export const BUDGETS = warmed([{maxClusters: 64, newClusterCost: 80, seeds: 128, switchCost: 5}, {maxClusters: 48, newClusterCost: 130, seeds: 128}]);');
    next = sub(next,
      'const EXTRA_BUDGETS = warmed([{maxClusters: 64, newClusterCost: 70, seeds: 128, switchCost: 4, everyConfig: true}, {maxClusters: 64, newClusterCost: 58, seeds: 128, switchCost: 4, everyConfig: true}, {maxClusters: 64, newClusterCost: 44, seeds: 128, switchCost: 3, everyConfig: true}, {maxClusters: 32, newClusterCost: 175, seeds: 128, everyConfig: true}]);',
      'const EXTRA_BUDGETS = [];');
    next = sub(next,
      "const coefficientAnsKey = (rung, use, orders) => (use === orders && use ? 'o' : use ? '?' : 'n') + ':' + (rung.lf ?? 0) + ':' + (rung.clusters ? (SHAPED_BUDGETS.includes(rung.clusters) ? 200 + SHAPED_BUDGETS.indexOf(rung.clusters) : (typeof __RAPIER_JXL_EFFORT_TEN__ === 'undefined' || __RAPIER_JXL_EFFORT_TEN__ === true) && BUDGETS.indexOf(rung.clusters) < 0 ? 100 + E10_BUDGETS.indexOf(rung.clusters) : BUDGETS.indexOf(rung.clusters)) : -1);",
      "const coefficientAnsKey = (rung, use, orders) => (use === orders && use ? 'o' : use ? '?' : 'n') + ':' + (rung.lf ?? 0) + ':' + (rung.clusters ? BUDGETS.indexOf(rung.clusters) : -1);");
    next = sub(next,
      'let DCT8_SHARED = new WeakMap();\nexport const dct8SharedOf = (jpeg, effort) => {\n  const c0 = jpeg.components?.[0];\n  if (effort < 4 || !c0 || jpeg.strategyData || jpeg.placement !== undefined || jpeg.band)\n    return {acCoding: buildAnsCoding};\n  const hit = DCT8_SHARED.get(c0);\n  if (hit && hit.quantScale === jpeg.quantScale && hit.field === jpeg.quantFieldBase && hit.cfl === jpeg.cfl && hit.epf === jpeg.epf && hit.sharpness === jpeg.sharpness && hit.alpha === jpeg.alpha && hit.useDCFrame === jpeg.useDCFrame)\n    return hit.shared;\n  const shared = {acCoding: buildAnsCoding};\n  DCT8_SHARED.set(c0, {quantScale: jpeg.quantScale, field: jpeg.quantFieldBase, cfl: jpeg.cfl, epf: jpeg.epf, sharpness: jpeg.sharpness, alpha: jpeg.alpha, useDCFrame: jpeg.useDCFrame, shared});\n  return shared;\n};',
      'export const dct8SharedOf = () => ({acCoding: buildAnsCoding});');
    next = sub(next, 'if (smallHostCounts()) DCT8_SHARED = new WeakMap(); ', '');
    next = sub(next,
      'let STRATEGY_SHARED = new WeakMap();\nconst dropAnsShared = () => { DCT8_SHARED = new WeakMap(); STRATEGY_SHARED = new WeakMap(); };\nonCallEnd(dropAnsShared, dropAnsShared);\nonTransientDrop(dropAnsShared);',
      'let STRATEGY_SHARED = null;');
    next = sub(next, "import {PHOTO_LEVELS} from './photo-quality-table.mjs';", 'const PHOTO_LEVELS = null;');
    next = sub(next, 'export const plannedEffort = (effort, pixels) => PHOTO_LEVELS[effort].plan[pixels >= SMALL_PIXELS ? 1 : 0];',
      'export const plannedEffort = effort => effort;');
    next = sub(next, '  const regionFastGuard = effort >= 3 && effort <= 5 && !jpeg.xyb && !!jpeg.quantTable && jpeg.width * jpeg.height >= 32768;\n  const regionThree = regionFastGuard && effort === 3;\n  const list = effort <= 3 && jpeg.xyb && jpeg.width * jpeg.height < SMALL_PIXELS ? [{orders: true, clusters: SMALL_CLUSTERS}] : regionThree ? [{orders: true, lf: 3, clusters: REGION_CLUSTERS_3}] : rungs(effort), learn = list.some(rung => rung.orders) ? 1 : 0, small = jpeg.width * jpeg.height <= PREFIX_PIXELS;',
      '  const regionFastGuard = effort === 3 && !jpeg.xyb && !!jpeg.quantTable && jpeg.width * jpeg.height >= 32768;\n  const list = jpeg.xyb && jpeg.width * jpeg.height < SMALL_PIXELS ? [{orders: true, clusters: SMALL_CLUSTERS}] : regionFastGuard ? [{orders: true, lf: 3, clusters: REGION_CLUSTERS_3}] : rungs(effort), learn = 1, small = jpeg.width * jpeg.height <= PREFIX_PIXELS;');
    next = sub(next, '  if ((typeof __RAPIER_JXL_PROGRESSIVE__ === \'undefined\' || __RAPIER_JXL_PROGRESSIVE__ === true) && jpeg.progressiveOrders && effort <= 5) jpeg = {...jpeg, authoredOrderPasses: jpeg.progressiveOrders, progressiveOrders: null};',
      '  if (jpeg.progressiveOrders) jpeg = {...jpeg, authoredOrderPasses: jpeg.progressiveOrders, progressiveOrders: null};');
    next = sub(next, '  if (policy.regionFastGuard && !pooled && !hurry && orders && (effort >= 4 || !best || best.length < 72000)) {\n    for (const clusters of effort >= 4 ? [REGION_CLUSTERS, UPLOAD_CLUSTERS] : [UPLOAD_CLUSTERS]) {',
      '  if (policy.regionFastGuard && !pooled && !hurry && orders && (!best || best.length < 72000)) {\n    for (const clusters of [UPLOAD_CLUSTERS]) {');
    return sub(next, 'coding: effort < 6 ? plan.coding : passCoding', 'coding: plan.coding');
  }
  if (path.endsWith('/photo-text-layers.mjs')) {
    let next = sub(text,
      'bytes = complete(e <= 5 ? lowCoefficientSteps(image, e) : coefficientAnsSteps(image, e));',
      'bytes = complete(lowCoefficientSteps(image, e));');
    next = sub(next,
      '      const earlier = effort <= 4 ? Array.from({length: effort - 1}, (_, i) => i + 1)\n        : effort === 5 ? [1, 2, 3]\n        : [3, 5, ...(effort >= 7 ? [6] : [])];',
      '      const earlier = Array.from({length: effort - 1}, (_, i) => i + 1);');
    next = sub(next,
      'function splitBoxLevels(effort, top, count = 1, area = 0) {\n  const cap = Math.min(effort, top, count >= 4 || area > 262144 ? 7 : top);\n  return effort <= 5 || cap <= 1 ? [1] : [1, cap];\n}',
      'const splitBoxLevels = () => [1];');
    return sub(next,
      '    const levels = [effort <= 5 ? 1 : Math.min(effort, tools.top), ...((base && effort > 5 && tools.top > 5) ? [5] : [])];',
      '    const levels = [1];');
  }
  if (path.endsWith('/capture-codec.mjs')) {
    let next = sub(text,
      '      for (const rct of level.rcts ?? []) for (const mode of modes) choices.push({mode, single, rct});',
      '      if (false) for (const rct of []) for (const mode of modes) choices.push({mode, single, rct});');
    next = sub(next,
      '      else for (const rct of level.learnOnly ?? [10, ...level.learnRcts ?? []]) choices.push({mode: \'learned\', single, rct});',
      '      else if (false) for (const rct of []) choices.push({mode: \'learned\', single, rct});');
    next = sub(next,
      '  if (steerNine && L.learnedNine && !L.groupWp && !first.palette && shape.colour === 3 &&',
      '  if (false && !L.groupWp && !first.palette && shape.colour === 3 &&');
    next = sub(next,
      '      single && plainGlobal && coding.helpers && !coding.gpu && !coding.trace && coding.maxError === 0 && L.noRuns &&',
      '      false &&');
    next = sub(next, '      if (!L.noRuns) {', '      if (false) {');
    next = sub(next,
      '  const dim = placement.dim ?? (L.forceLargeDim && !frame && !rows ? DIM : frame ? DIM : rows ? rowDim(rowFactsOf.get(pixels)) : groupSize(pixels, pStride, px, py, width, height)), shift = 31 - Math.clz32(dim >> 7);',
      '  const dim = placement.dim ?? (frame ? DIM : rows ? rowDim(rowFactsOf.get(pixels)) : groupSize(pixels, pStride, px, py, width, height)), shift = 31 - Math.clz32(dim >> 7);');
    next = sub(next,
      "    if (L.routes === 'all' || L.routes === 'rare' && imageWidth * imageHeight <= SMALL_PICTURE || scan && L.routes !== 'one')",
      "    if (L.routes === 'rare' && imageWidth * imageHeight <= SMALL_PICTURE || scan && L.routes !== 'one')");
    next = sub(next,
      '  if (options?.small === true && width * height <= SMALL_FLOOR && !options[CAPTURE_LEVEL] && !options[CAPTURE_BASE]) {',
      '  if (false) {');
    next = sub(next, 'export function useCaptureSteer(fn) { steerNine = fn; }', 'export const useCaptureSteer = null;');
    next = sub(next,
      "    if (!(typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__ === true) && !rows && helped(coding, frame, groups) && (!((typeof __RAPIER_JXL_EFFORT_TEN__ === 'undefined' || __RAPIER_JXL_EFFORT_TEN__ === true) && strips) || tasked(coding, frame, rows, placement)) && (dim === DIM || dim === 256 || (typeof __RAPIER_JXL_EFFORT_TEN__ === 'undefined' || __RAPIER_JXL_EFFORT_TEN__ === true) && tasked(coding, frame, rows, placement))) {",
      '    if (false) {');
    next = sub(next,
      'export function captureSingleCandidateBytes(pixels, stride, {x, y, width, height}, level, shape, choice, kit = CAPTURE_TOOLS_LEAN) {',
      'export const captureSingleCandidateBytes = null; function _unusedCaptureSingleCandidateBytes(pixels, stride, {x, y, width, height}, level, shape, choice, kit = CAPTURE_TOOLS_LEAN) {');
    next = sub(next,
      'export function* captureGroupSteps(pixels, stride, {x, y, width, height, single = false}, level, shape, kit) {',
      'export const captureGroupSteps = null; function* _unusedCaptureGroupSteps(pixels, stride, {x, y, width, height, single = false}, level, shape, kit) {');
    next = sub(next, 'export function holdCaptureMemory() {', 'export const holdCaptureMemory = null; function _unusedHoldCaptureMemory() {');
    next = sub(next,
      '    const span = 1 / (levels.length + (coding.level.combine ? 1 : 0)) / (exactToo ? 2 : 1), sizes = [];',
      '    const span = 1 / levels.length / (exactToo ? 2 : 1), sizes = [];');
    next = sub(next, "const writeCodecChannels = (out, models, trace) => {\n  setUiTinyTree(Boolean(L.ui860));\n  try {\n    return writeChannels(out, models, trace, (typeof __RAPIER_JXL_CAPTURE_LEAN__ === 'undefined' || !__RAPIER_JXL_CAPTURE_LEAN__) && L.ans && !(screens860() && L.ui860 && models.reduce((sum, m) => sum + m.count, 0) <= 512) ? tools.ans : null);\n  } finally { setUiTinyTree(false); }\n};", 'const writeCodecChannels = (out, models, trace) => writeChannels(out, models, trace, L.ans ? tools.ans : null);');
    next = sub(next, "  if (screens860() && L.ui860 && L.common === undefined && opt && L.autoCommon8 && n <= 2048) commonCut = 8;\n", '');
    next = sub(next, "const activeSmallPalette = (coding = null) => (!screenFlatShortCircuit() || !coding || L === coding.level || Boolean(L.ui860)) && !L.combined && (!L.delta || Boolean(L.delta.common || L.delta.minCopy || (screens860() && L.delta.optLz)));", 'const activeSmallPalette = (coding = null) => !screenFlatShortCircuit() || !coding || L === coding.level;');
    next = sub(next, "const activeSmallChannels = (coding = null) => !(screenFlatShortCircuit() && coding?.screenFlat) && (!L.patches || L === L3 || Boolean(L.ans && !L.delta && !L.combined));", 'const activeSmallChannels = (coding = null) => !(screenFlatShortCircuit() && coding?.screenFlat) && (!L.patches || L === L3 || Boolean(L.ans));');
    next = sub(next, "    for (const p of (screens860() && L.ui860 ? (channels === 1 ? [1, 0] : [1, 5, 2, 0]) : [5, 1, 2, 0])) {", '    for (const p of [5, 1, 2, 0]) {');
    next = sub(next, "    const k = keyMode === 'morton' ? mortonKey(c) : (keyMode === 'luma' || keyMode === 'lumaDesc' || keyMode === 'ycocg') ? lumaKey(c) : rgbaKey(c);", "    const k = keyMode === 'morton' ? mortonKey(c) : keyMode === 'luma' ? lumaKey(c) : rgbaKey(c);");
    next = sub(next, "  if (keyMode === 'lumaDesc') keys.reverse();\n", '');
    next = sub(next, "  } else if ((keyMode === 'ycocg' || keyMode === 'octaveYcocg') && order.length >= 3 && order.length <= 256) {", '  } else if (false) {');
    next = sub(next, "  if (screenFlatShortCircuit() && coding?.screenFlat && !(screens860() && L.ui860 && coding?.exactUi)) {", '  if (screenFlatShortCircuit() && coding?.screenFlat) {');
    next = sub(next, "  const deltaOnly = Boolean(L.delta && (!screens860() || L.delta.common || L.delta.minCopy));\n  const tinyOpt = screens860() && Boolean(L.ui860) && Boolean(L.optLz) && (L.common === undefined || L.common === 8) && baseSnap.width * baseSnap.height <= 1024 && n <= 256;", '  const deltaOnly = false, tinyOpt = false;');
    next = sub(next,
      '      if (frame) {\n        const planned = coding.maxError === 0 && (Boolean(L.ui860) || !L.needs.length) && !coding.trace;\n        let bestSec = stream({transforms: [palette.meta.transform], models: [palette.model, indexModels[0], ...alphaModels ?? []]}, planned), bestYccCand = null;\n        if (singleSnap && coding.maxError === 0) {\n          for (const cand of smallPaletteCandidates(frame.colours, singleSnap, shape, coding)) {\n            const sec = stream(cand, planned);\n            if (sec.length < bestSec.length) { bestSec = sec; if (cand.sortedCols) bestYccCand = cand; }\n            else if (cand.sortedCols && !bestYccCand && sec.length <= bestSec.length + 1) bestYccCand = cand;\n          }',
      '      if (frame) {\n        const planned = coding.maxError === 0 && !L.needs.length && !coding.trace;\n        let bestSec = stream({transforms: [palette.meta.transform], models: [palette.model, indexModels[0], ...alphaModels ?? []]}, planned);\n        if (singleSnap && coding.maxError === 0) {\n          for (const cand of smallPaletteCandidates(frame.colours, singleSnap, shape, coding)) {\n            const sec = stream(cand, planned);\n            if (sec.length < bestSec.length) bestSec = sec;\n          }');
    next = sub(next, "          if (bestYccCand && L.ui860 && width * height <= 1024) {", '          if (false) {');
    next = sub(next, "capturePeel(source, imageWidth, imageHeight, leastShare, L.glyph, Boolean(L.ui860))", "capturePeel(source, imageWidth, imageHeight, leastShare)");
    next = sub(next, "  const header = new BitWriter(128), atlasScan = patches.photoPeel ? null : yield* unit('atlas-scan', () => scanOf(patches.atlas, patches.width, 0, 0, patches.width, patches.height, PALETTE_LIMIT));", "  const header = new BitWriter(128), atlasScan = yield* unit('atlas-scan', () => scanOf(patches.atlas, patches.width, 0, 0, patches.width, patches.height, PALETTE_LIMIT));");
    next = sub(next, "  if (choice === 'palette' && !coding.legacy && !L.ui860 && activeSmallChannels(coding)", "  if (choice === 'palette' && !coding.legacy && activeSmallChannels(coding)");
    next = sub(next, "  stepCache = {patches: new Map(), cardPeel: new Map(), onePalette: new Map(), scans: new Map(), wideCopies: new Map(), ...((!(typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__ === true) && !(typeof __RAPIER_JXL_UPLOAD__ !== 'undefined' && __RAPIER_JXL_UPLOAD__ === true) && !(typeof __RAPIER_JXL_JPEG__ !== 'undefined' && __RAPIER_JXL_JPEG__ === true)) && {optMatches: new Map()})};", '  stepCache = {patches: new Map(), cardPeel: new Map(), onePalette: new Map(), scans: new Map(), wideCopies: new Map()};');
    next = sub(next, "      const uiSmall = Boolean(level.ui860) && coding.pixels <= SMALL_FLOOR;", '      const uiSmall = false;');
    next = sub(next, "      if (idx.optMatches) optLzContextReParse(idx, ord.remap, ord.totalCount, maxD);\n", '');
    next = sub(next, "        if (lrnIdx.optMatches) optLzContextReParse(lrnIdx, ord.remap, ord.totalCount, 0);\n", '');
    next = sub(next, 'if (opt && m.optMatches)', 'if (false)');
    next = subAll(next, 'L.optLz', 'false');
    next = sub(next, 'export const frameCapture = (frame, floor) => !frame ? {} : floor?.alpha ? {[CAPTURE_PATCHES]: false} : {[CAPTURE_PATCH_SLOT]: 1};', 'export const frameCapture = () => ({});');
    next = subAll(next, 'L.common ?? 16', '16');
    next = subAll(next, 'L.minCopy ?? 3', '3');
    next = sub(next, "L.alphaPlane === 'soft' ? 1 / 8 : 0", '1 / 8');
    next = sub(next, 'const helped = (coding, frame, groups) => coding.helpers && !frame && coding.maxError === 0 && !coding.trace && !coding.onPredictor && groups > 1;', 'const helped = () => false;');
    next = sub(next, 'const patchLeast = (effort, pixels = Infinity) => pixels <= 131072 ? 0.005 : effort <= 3 ? 0.03 : effort <= 5 ? 0.01 : 0.005;', 'const patchLeast = (effort, pixels = Infinity) => pixels <= 131072 ? 0.005 : 0.03;');
    next = sub(next, 'const past = peeled && !peeled.scan && coding.effort <= 5;', 'const past = peeled && !peeled.scan;');
    next = subAll(next, 'L.channels', 'false');
    next = sub(next, 'const legacy = !((options.small === true || smallActive || jobSmall()) && width * height <= SMALL_FLOOR && effort <= 4);', 'const legacy = !((options.small === true || smallActive || jobSmall()) && width * height <= SMALL_FLOOR);');
    next = sub(next, 'helpers: options[CAPTURE_HELPERS] === true,', 'helpers: false,');
    next = sub(next, "patchSlot: options[CAPTURE_PATCH_SLOT] === 1 && base !== 'reference' ? 1 : undefined}};", 'patchSlot: undefined}};');
    next = sub(next,
      "export function captureCandidateLevels(coding) {\n  const ui = screens860() && losslessScreens() && coding.exactUi && !coding.customLevel && !coding.level.combine;\n  const fastFlag = coding.pixels > 131072;\n  const e7Opt = ui ? {...coding.level, ui860: true, optLz: true, optFast: fastFlag, autoCommon8: coding.pixels >= 200000, optChain: fastFlag ? 12 : 64, also: undefined, combine: false} : null;\n  const e8Delta = ui ? {...coding.level, ui860: true, common: 8, optLz: true, optFast: false, optChain: fastFlag ? 24 : 64, also: undefined, combine: false, delta: {common: 8, optLz: true}} : null;\n  const levels = ((typeof __RAPIER_JXL_UPLOAD__ === 'undefined' || !__RAPIER_JXL_UPLOAD__) && (typeof __RAPIER_JXL_JPEG__ === 'undefined' || !__RAPIER_JXL_JPEG__)) && coding.level.floor ? [!(typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__ === true) && coding.ans ? l3Ans() : L3, coding.level] : [coding.level];\n  // Efforts 1 and 2 take it too on a small picture (a few milliseconds; a 1,233 B React heading, 1,234 without it), so\n  // no effort below 3 writes a larger file than effort 3's floor gives it.\n  if (coding.pixels <= SMALL_FLOOR && (coding.effort <= 3 || levels.length > 1)) levels.unshift(FLOOR2);\n  if (!(typeof __RAPIER_JXL_CAPTURE_LEAN__ !== \"undefined\" && __RAPIER_JXL_CAPTURE_LEAN__ === true) && !(typeof __RAPIER_JXL_UPLOAD__ !== 'undefined' && __RAPIER_JXL_UPLOAD__ === true || typeof __RAPIER_JXL_JPEG__ !== 'undefined' && __RAPIER_JXL_JPEG__ === true) && coding.level.orders) levels.push({...coding.level, morton: true});\n  if (ui && !coding.level.also) levels.push(e7Opt);\n  if (!(typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__ === true) && !(typeof __RAPIER_JXL_UPLOAD__ !== 'undefined' && __RAPIER_JXL_UPLOAD__ === true) && coding.level.also) {\n    if (ui) {\n      levels.push(e7Opt, e8Delta);\n      const common32 = coding.level.also.find(c => c.common === 32);\n      if (common32) levels.push(common32);\n    } else {\n      levels.push(...coding.level.also);\n      if (losslessScreens() && coding.level.combine) levels.push({...coding.level, optLz: true, delta: {optLz: true}, also: undefined, combine: false});\n    }\n  }\n  return {levels, own: levels.indexOf(coding.level)};\n}",
      "export function captureCandidateLevels(coding) {\n  const levels = [coding.level];\n  if (coding.pixels <= SMALL_FLOOR) levels.unshift(FLOOR2);\n  return {levels, own: levels.indexOf(coding.level)};\n}");
    next = sub(next,
      '      const level = coding.maxError > 0 && both.treeContexts ? {...both, treeContexts: false} : both;',
      '      const level = both;');
    next = sub(next, 'export function learnIndexContexts(model, remap, common, total, {split: splitCost, min, nodes, signs = false}) {',
      'export function learnIndexContexts(model, remap, common, total, {split: splitCost, min, nodes}) { const signs = false;');
    next = sub(next, "function channelModel(plane, w, h, kind, step = 1, minimum = 3, weighted = true, stride = w, origin = 0, searched = kind === 'index', rowCopies = false) {",
      "function channelModel(plane, w, h, kind, step = 1, minimum = 3, weighted = true, stride = w, origin = 0, searched = kind === 'index') { const rowCopies = false;");
    next = sub(next, "    const rank = rct < 0 && !L.gradient && !L.learnOnly && (L.weighted === 'both' || w * h >= SMALL_FLOOR) && mode !== 'learned' && mode !== 'runs';",
      "    const rank = rct < 0 && !L.gradient && (L.weighted === 'both' || w * h >= SMALL_FLOOR) && mode !== 'learned';");
    next = sub(next,
      '      if (coding.sizes && (levels[i] === L3 || levels[i] === L3_ANS || levels[i] === L3_ANS_E3)) coding.sizes.three = coding.pixels <= SMALL_FLOOR ? best.length : bytes.length;',
      '      if (coding.sizes && levels[i] === L3) coding.sizes.three = coding.pixels <= SMALL_FLOOR ? best.length : bytes.length;');
    return next;
  }
  if (path.endsWith('/capture-ans.mjs')) {
    let next = sub(text, "import {learnedModel, learnedModelSteps, letGoTrees, warmLearnedPlanes} from './capture-trees.mjs';",
      "import {learnedModel, letGoTrees, warmLearnedPlanes} from './capture-trees.mjs'; const learnedModelSteps = null;");
    next = sub(next, "import {colourTransform} from './rct-fill.mjs';", 'const colourTransform = null;');
    next = sub(next, "import {ANS_FIT, ANS_FIT_ROWS, mergeCounts as joined, sharedHistograms, valueCounts} from './capture-modular-stream.mjs';",
      'const ANS_FIT = [], ANS_FIT_ROWS = null, joined = null, sharedHistograms = null, valueCounts = null;');
    next = sub(next, 'export function exactClusters(', 'export const exactClusters = null; function _unusedExactClusters(');
    next = sub(next, 'export function writeSharedAns(', 'export const writeSharedAns = null; function _unusedWriteSharedAns(');
    next = sub(next, 'export function writeCrossChannelAns(', 'export const writeCrossChannelAns = null; function _unusedWriteCrossChannelAns(');
    next = sub(next, 'export const writeCrossChannelAnsWide = (models, live, index, contextMap, pieces) => writeCrossChannelAns(models, live, index, contextMap, pieces, true, 96);',
      'export const writeCrossChannelAnsWide = null;');
    return sub(next, 'gpu: /* @__PURE__ */ Object.freeze({pixels: 1048576})});', 'gpu: null});');
  }
  if (path.endsWith('/lf-coding.mjs')) {
    let next = sub(text, "import {lfPlanFor, monotonicLfPlanFor} from './lf-plans.mjs';", 'const lfPlanFor = null, monotonicLfPlanFor = null;');
    next = sub(next, "import {planeModel, planeModelOf, planeTreeSteps, weightedTrees} from './capture-trees.mjs';",
      "import {weightedTrees} from './capture-trees.mjs'; const planeModel = null, planeModelOf = null, planeTreeSteps = null;");
    next = sub(next, "import {writeCaptureStream, writeCaptureStreamExtra, runModels} from './capture-modular-stream.mjs';",
      "import {writeCaptureStream} from './capture-modular-stream.mjs'; const writeCaptureStreamExtra = null, runModels = null;");
    next = sub(next, "import {CAPTURE_ANS, writeCrossChannelAns} from './capture-ans.mjs';",
      "import {CAPTURE_ANS} from './capture-ans.mjs'; const writeCrossChannelAns = null;");
    next = sub(next, "import {RUNGS} from './lf-options.mjs';\nimport {smallPictures} from './photo-quality-table.mjs';\nexport {RUNGS} from './lf-options.mjs';",
      "import {smallPictures} from './photo-quality-table.mjs';\nexport const RUNGS = null;");
    next = sub(next, "import {createQuickOrFixedLfCoder} from './lf-quick.mjs';", 'const createQuickOrFixedLfCoder = () => null;');
    next = sub(next, "export function lfCoder(rung = 'fast') {", "export const lfCoder = null; function _unusedLfCoder(rung = 'fast') {");
    next = sub(next, "export const quickOrFixedLfCoder = /* @__PURE__ */ createQuickOrFixedLfCoder(/* @__PURE__ */ lfCoder('quick'), fixedDcSteps, stepped, own);",
      'export const quickOrFixedLfCoder = null;');
    next = sub(next, 'export function lfCodeOf({rung, stream, planes, plain}) {', 'export const lfCodeOf = null; function _unusedLfCodeOf({rung, stream, planes, plain}) {');
    next = sub(next, "const smallerLf = (higher, lower) => Object.freeze({pair: [higher, lower], ...Object.fromEntries([\n  ['dc', 'dcSteps'], ['metadata', 'metadataSteps'],\n].flatMap(([stream, stepName]) => {\n  const steps = (w, planes, plain, kernels) => smallerSteps(higher, lower, stream, w, planes, plain, kernels);\n  return [[stream, (...args) => complete(steps(...args))], [stepName, steps]];\n}))});",
      'const smallerLf = () => null;');
    next = sub(next, 'const coalescing = coder => Object.freeze({...coder, coalesceCfl: true});', 'const coalescing = () => null;');
    next = sub(next, 'export const monotonicLfCoderFor = effort => lfCoderForPlan(monotonicLfPlanFor(effort));', 'export const monotonicLfCoderFor = null;');
    return next;
  }
  if (path.endsWith('/capture-trees.mjs')) {
    let next = sub(text, '  if (!options?.device) return learnSampleSync(quantized, symbolSets, candidates, population, options);',
      '  if (true) return learnSampleSync(quantized, symbolSets, candidates, population, options);');
    next = sub(next, "  if (!(typeof __RAPIER_JXL_UNSTEPPED__ !== 'undefined' && __RAPIER_JXL_UNSTEPPED__ === true) && saved && store.initArena) {",
      '  if (false) {');
    next = sub(next, '  if (!grown.st?.device) return growSync(grown, splits);\n  return drive(growSteps(grown, splits));',
      '  return growSync(grown, splits);');
    next = sub(next, "  const prefix = (typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) ? null : options.prefix;",
      '  const prefix = null;');
    next = sub(next, '  if (!options?.device) return learnSampledSync(plane, w, h, options, answer, entry);',
      '  if (true) return learnSampledSync(plane, w, h, options, answer, entry);');
    next = sub(next, 'export function* sharedTreeSteps(planes, options) {', 'export const sharedTreeSteps = null; function* _unusedSharedTreeSteps(planes, options) {');
    next = sub(next, 'export function sampleTreePrice(plane, w, h, options = {}, answer = null, references = []) {',
      'export const sampleTreePrice = null; function _unusedSampleTreePrice(plane, w, h, options = {}, answer = null, references = []) {');
    next = sub(next, 'export const streamTreeOf = (tree, id) => tree.left ? tree.property === 1 ? streamTreeOf(id > tree.splitval ? tree.left : tree.right, id)\n  : split(tree.property, tree.splitval, streamTreeOf(tree.left, id), streamTreeOf(tree.right, id)) : tree;',
      'export const streamTreeOf = null;');
    next = sub(next, '  if (raw?.device) return drive(treeSteps(plane, w, h, raw, answer, entry, prefixEntry));\n', '');
    next = sub(next, '  const prefixPair = prefixEntry && !journaling() && !options.clustered && !options.device &&',
      '  const prefixPair = false && prefixEntry && !journaling() && !options.clustered && !options.device &&');
    next = sub(next, "export const learnTreeSteps = (typeof __RAPIER_JXL_UNSTEPPED__ !== 'undefined' && __RAPIER_JXL_UNSTEPPED__ === true) ? null : function* learnTreeSteps(plane, w, h, raw, answer = null) {",
      'export const learnTreeSteps = null; function* _unusedLearnTreeSteps(plane, w, h, raw, answer = null) {');
    next = sub(next, "export const planeTreeSteps = (typeof __RAPIER_JXL_UNSTEPPED__ !== 'undefined' && __RAPIER_JXL_UNSTEPPED__ === true) ? null : function* planeTreeSteps(plane, w, h, options, references = []) {",
      'export const planeTreeSteps = null; function* _unusedPlaneTreeSteps(plane, w, h, options, references = []) {');
    next = sub(next, '  if (options?.device) return drive(learnedModelSteps(plane, w, h, answer, options, references));\n', '');
    return sub(next, 'export function* learnedModelSteps(plane, w, h, answer = null, options = undefined, references = []) {',
      'export const learnedModelSteps = null; function* _unusedLearnedModelSteps(plane, w, h, answer = null, options = undefined, references = []) {');
  }
  if (path.endsWith('/v7/kept-look.mjs')) {
    let next = sub(text, "import {materialize} from '../varblock-core.mjs';", "import {materialize} from '../materialize.mjs';");
    next = sub(next, "import {bandedRGBA} from '../photo-reconstruct-bands.mjs';\n", '');
    next = sub(next, '    bandedRGBA: image => image.ycbcr ? selectedYCbCrRGBA(image, color, signal) : bandedRGBA(image, SCORE_BAND_ROWS),\n', '');
    next = sub(next, "    let scores = meter.measure(image, {ssimulacra2: true, butteraugli: false, ...(arithmetic === 'libjxl' && {exact: true, arithmetic})});", '    let scores = meter.measure(image, {ssimulacra2: true, butteraugli: false});');
    next = sub(next, 'codec.effort >= 2 && codec.effort < MEASURED_EFFORT', 'codec.effort >= 2');
    next = sub(next, 'codec.effort >= 1 && codec.effort <= 3', 'true');
    return next;
  }
  if (path.endsWith('/v7/exact-cap.mjs')) {
    return sub(text, 'if (!(effort < MEASURED_EFFORT) || captureExact(bytes)) return false;', 'if (captureExact(bytes)) return false;');
  }
  if (path.endsWith('/photo-alpha-looks.mjs')) {
    return sub(text, "import {materialize} from './varblock-core.mjs';", "import {materialize} from './materialize.mjs';");
  }
  if (path.endsWith('/photo-quality-table.mjs')) {
    let next = sub(text, "export const landsAtEffort = effort => landingOf(effort) === 'window' || landingOf(effort) === 'checked';",
      'export const landsAtEffort = () => false;');
    return sub(next, "export const keepsRoute = effort => landingOf(effort) === 'none' || landingOf(effort) === 'window';",
      'export const keepsRoute = () => true;');
  }
  if (path.endsWith('/photo-low.mjs')) {
    let next = sub(text, "  splitRoute, encodeSplitCandidates, plainSampleSmaller} from './photo-split.mjs';",
      "  splitRoute, encodeSplitCandidates} from './photo-split.mjs'; const plainSampleSmaller = null;");
    next = sub(next, 'const landedPicture = (effort, coded = effort, highQ = false) => keepsRoute(coded) ? landsAtEffort(effort) || highQ || effort >= 1 && effort <= 3 : true;',
      'const landedPicture = () => true;');
    next = sub(next, 'const calibratedPicture = effort => effort >= 1 && effort < MEASURED_EFFORT;',
      'const calibratedPicture = () => true;');
    next = sub(next, '  if (lowBoth && effort >= 3 && !small) {', '  if (false) {');
    next = sub(next,
      '    const onePicture = chooseLfGroup && (!filter || (alone(quality, effort, filter, smooth, lowBoth || Math.min(width, height) < 256, lowFilteredQuality !== undefined && calibratedPicture(effort)) &&\n      gaborishQualities(quality, smooth, lowFilteredQuality, other).length === 1));\n    const lfGroup = onePicture ? chooseLfGroup() : undefined;',
      '    const lfGroup = undefined;');
    return sub(next,
      'const filteredBudgets = (effort, pixels) => plannedEffort(effort, pixels) >= 4 ? LF3_BUDGET : [];',
      'const filteredBudgets = () => [];');
  }
  if (path.endsWith('/ans.mjs')) {
    let next = sub(text, "export function ansCodingsKept(open) {", 'export const ansCodingsKept = () => {}; function _unusedAnsCodingsKept(open) {');
    next = sub(next, "  if (options?.uncached || NO_SEARCH_CACHE || (!builtScopes && !inCall()) || !(counts instanceof TokenCounts)) return yield* buildAnsCodingOnce(counts, options);", '  if (true) return yield* buildAnsCodingOnce(counts, options);');
    next = sub(next,
      "  let _bundle = null, _distBits = 0;\n  if (!journaling()) {\n    const bw = new BitWriter();\n    writeAnsDistributionBundle(bw, histograms, logAlphabet);\n    _distBits = bw.bitLength;\n    _bundle = {bytes: bw.bytes.slice(0, bw.at + 1), at: bw.at, pending: bw.pending, acc: bw.acc};\n    const baseBits = bits + 1 + _distBits;\n    if (cutoff < Infinity && baseBits > cutoff + eps) return reportAbort ? {abortedLb: baseBits} : null;\n    if (clustered.contextMap.length > 1) {\n      if (clustered.prebuiltMap?.mapWriter) {\n        header.append(clustered.prebuiltMap.mapWriter);\n        if (cutoff < Infinity && bits + header.bitLength + _distBits > cutoff + eps) return reportAbort ? {abortedEntryLb: bits + header.bitLength + _distBits} : null;\n      } else {\n        const maxMapBits = cutoff < Infinity ? cutoff - baseBits + eps : Infinity;\n        if (options?.smallestMap) {\n          if (!writeSmallestContextMap(header, clustered.contextMap, options?.mapLz ?? true, maxMapBits))\n            return reportAbort ? {abortedEntryLb: baseBits + Math.floor(maxMapBits) + 1} : null;\n        } else {\n          writeContextMap(header, clustered.contextMap);\n          if (cutoff < Infinity && bits + header.bitLength + _distBits > cutoff + eps) return reportAbort ? {abortedEntryLb: bits + header.bitLength + _distBits} : null;\n        }\n      }\n    }\n    header.append(bw);\n  } else {\n    // `options.smallestMap` (vardct.mjs): move-to-front and LZ77 map forms too (jpeg-coefficients.mjs reads them for JPEG\n    // reconstruction).\n    if (clustered.contextMap.length > 1) {\n      const map = yield* unit('map', () => {\n        const w = new BitWriter();\n        (options?.smallestMap ? writeSmallestContextMap : writeContextMap)(w, clustered.contextMap, options?.mapLz ?? true);\n        return {bytes: w.bytes, at: w.at, pending: w.pending, acc: w.acc};\n      }, w => ({...w, bytes: w.bytes.slice(0, w.at + 1)}));\n      header.append(Object.assign(new BitWriter(0), map));\n    }\n    writeAnsDistributionBundle(header, histograms, logAlphabet);\n  }",
      "  const _bundle = null, _distBits = 0;\n  if (clustered.contextMap.length > 1) {\n    const map = yield* unit('map', () => {\n      const w = new BitWriter();\n      (options?.smallestMap ? writeSmallestContextMap : writeContextMap)(w, clustered.contextMap, options?.mapLz ?? true);\n      return {bytes: w.bytes, at: w.at, pending: w.pending, acc: w.acc};\n    }, w => ({...w, bytes: w.bytes.slice(0, w.at + 1)}));\n    header.append(Object.assign(new BitWriter(0), map));\n  }\n  writeAnsDistributionBundle(header, histograms, logAlphabet);");
    return next;
  }
  if (path.endsWith('/unified-look-scale.mjs')) {
    let next = sub(text, "export const UNVALIDATED_UNIFIED_LOOK = /* @__PURE__ */ Object.freeze({", 'export const UNVALIDATED_UNIFIED_LOOK = null; const _unusedUnvalidatedLook = ({');
    next = sub(next, "export function createUnifiedLookScale(config) {\n  if (!config || !Array.isArray(config.knots) || config.knots.length < 2 ||\n      typeof config.id !== 'string' || !config.id || !['unvalidated', 'calibrated'].includes(config.status))\n    throw new TypeError('unified look: id, status and knots required');\n  const knots = config.knots.map(row => {\n    if (!Array.isArray(row) || row.length !== 2 || !row.every(Number.isFinite))\n      throw new TypeError('unified look: finite [JOD, look] knots required');\n    return Object.freeze([...row]);\n  });\n  for (let i = 1; i < knots.length; i++)\n    if (!(knots[i][0] > knots[i - 1][0] && knots[i][1] > knots[i - 1][1]))\n      throw new TypeError('unified look: both axes must increase strictly');\n  if (knots.at(-1)[0] !== 10 || knots.at(-1)[1] !== 100)\n    throw new TypeError('unified look: exact endpoint must be [10, 100]');\n", 'export function createUnifiedLookScale(config) {\n  const knots = config.knots;\n');
    next = sub(next, "export function fittedUnifiedLookScale(table = LOOK_SCALE) {\n  const source = table?.source, digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);\n  if (table?.status !== 'fitted' || !digest(source?.scale) || !digest(source?.residuals) ||\n      !Array.isArray(source.empty) || source.empty.length ||\n      !['rebuild', 'floor', 'vuln', 'large', 'hard', 'region', 'wide', 'mosaic', 'slope'].every(group => {\n        const pair = table.residuals?.[group];\n        return Array.isArray(pair) && pair.length === 2 && pair.every(value => Number.isFinite(value) && value >= 0);\n      })) throw new TypeError('unified look: complete fitted scale and residuals required');\n  return createUnifiedLookScale({id: 'fitted:' + source.scale, status: 'calibrated', knots: table.knots});\n}", "export function fittedUnifiedLookScale(table = LOOK_SCALE) {\n  return createUnifiedLookScale({id: 'fitted:' + table.source.scale, status: 'calibrated', knots: table.knots});\n}");
    return next;
  }
  if (path.endsWith('/hdr-look.mjs')) {
    let next = sub(text, "import {float16Sample as half} from './sample-values.mjs';", 'const half = null;');
    next = sub(next,
      "  if (!samples.exponentBits) {\n    const ch = samples.colorChannels ?? 3;\n    if (hdrCurve(samples) !== 'srgb' || samples.alphaPremultiplied || samples.bitDepth > 16 || (ch !== 3 && ch !== 1)) return false;\n    return true;\n  }\n  if (hdrCurve(samples) !== 'linear') return false;\n  const value = samples.exponentBits === 5 ? i => half(data[i]) : i => data[i];\n  // Every value finite and no alpha below zero (alpha is coded exactly beside the color; the look takes it as at most 1).\n  for (let i = 0; i < data.length; i++) { const v = value(i); if (!Number.isFinite(v) || (i & 3) === 3 && !(v >= 0)) return false; }\n  return true;",
      "  const ch = samples.colorChannels ?? 3;\n  if (hdrCurve(samples) !== 'srgb' || samples.alphaPremultiplied || samples.bitDepth > 16 || (ch !== 3 && ch !== 1)) return false;\n  return true;");
    next = sub(next,
      'function hdrValue(data, samples) {\n  const curve = samples.exponentBits ? null : srgbLight(samples.bitDepth);\n  return curve ? i => curve[data[i]] : samples.exponentBits === 5 ? i => half(data[i]) : i => data[i];\n}',
      'function hdrValue(data, samples) {\n  const curve = srgbLight(samples.bitDepth);\n  return i => curve[data[i]];\n}');
    next = sub(next, 'export function hdrAlpha(data, samples) {',
      'export const hdrAlpha = null; function _unusedHdrAlpha(data, samples) {');
    next = sub(next, '  if (!opacity) return [pu21Planes(planes, count, scale)];',
      '  if (true) return [pu21Planes(planes, count, scale)];');
    return sub(next, 'export function hdrLook(source, output, width, height) {',
      'export const hdrLook = null; function _unusedHdrLook(source, output, width, height) {');
  }
  if (path.endsWith('/v7/jpeg-choice-policy.mjs')) {
    let next = sub(text, "  return effort >= 6 ? 'weigh' : 'pixels';", "  return 'pixels';");
    return next;
  }
  if (path.endsWith('/v7/jpeg-choice.mjs')) {
    let next = sub(text, "import {jpegPixelsReady} from './jpeg-pixels.mjs';\n", '');
    next = sub(next, 'async function carryJpeg(bytes, effort, hooks, belowBytes = 0, gainMap = true) {', 'async function carryJpeg(bytes, effort, hooks, _belowBytes = 0, gainMap = true) { const belowBytes = 0;');
    next = sub(next, "  if (mode === 'weigh' && hooks.readsSource) jpegPixelsReady();\n", '');
    next = sub(next, "  const split = mode === 'weigh' || hooks.maxBytes !== undefined;", '  const split = hooks.maxBytes !== undefined;');
    next = sub(next, "  if (mode === 'weigh' && !hooks.carry && hooks.maxBytes === undefined && !progress && !hooks.journal) {", '  if (false) {');
    return next;
  }
  if (path.endsWith('/v7/lettered-landed.mjs')) {
    let next = sub(text, '  const first = Math.min(6, codec.effort), passes = Math.max(1, codec.effort - first + 1);', '  const first = 6, passes = codec.effort - 5;');
    next = sub(next, '      quality, colorSpace: \'srgb\', placement: basePlacement, effort, photoBlockEffort: effort < 6 ? 4 : effort,',
      '      quality, colorSpace: \'srgb\', placement: basePlacement, effort, photoBlockEffort: effort,');
    return sub(next, '      const maxProbes = codec.effort < 6 ? 4 : PROBES;', '      const maxProbes = PROBES;');
  }
  if (path.endsWith('/v7/preparation-fit.mjs')) {
    let next = sub(text, "  if ((effort !== 6 && effort !== 7) || !main.meetsTarget || !picture?.data || policy.encode[JPEG_SOURCE] !== undefined || look(main) === undefined) return main;", '  if (true) return main;');
    next = sub(next,
      "function knownFitProbe(policy) {\n  const {encode: options, search} = policy, named = options.features && Object.keys(options.features);\n  return policy.probed ?? (named && !(named.length === 1 && named[0] === 'firstRegion') &&\n    search.maxQuality === 100 && search.minQuality < 100 ? {quality: 100, bytes: null} : null);\n}",
      'const knownFitProbe = policy => policy.probed ?? null;');
    next = sub(next,
      "        else if (encoded) {\n          if (reuse === undefined) reuse = capabilities.retainedFit?.(picture, policy) ?? null;\n          const result = await reuse?.probe(next.value, hooks);\n          bytes = result?.bytes ?? null;\n          if (bytes instanceof Uint8Array) facts.set(bytes, result);\n        }",
      '');
    next = sub(next,
      "            ...(!encoded && capabilities.fitTarget && {[FIT_BYTES]: {maxBytes, minQuality: search.minQuality, maxQuality: search.maxQuality, candidates: (pixels, [minQuality, maxQuality] = []) => fitSearch(maxBytes, {...search, maxProbes: search.maxProbes - spent, picture: pixels, effort: rest.effort, ...(minQuality !== undefined && {minQuality, maxQuality})})}})});",
      '});');
    next = sub(next,
      "        if (!capabilities.qualityMiss?.(error) && error?.code !== 'JXL_SIZE' &&",
      "        if (error?.code !== 'JXL_SIZE' &&");
    next = sub(next, "    try { reuse?.dispose(); } catch (error) { if (!broken) { cleanup = error; broken = true; } }\n", '');
    return next;
  }
  if (path.endsWith('/v7/preparation-variants.mjs')) {
    let next = sub(text, "const helperWorkBytes = (area, effort) => {\n  if (effort <= 5) return 24 * area;\n  return 200 * 1048576 + (area > STREAMED_S2_PIXELS ? 56 * area : 118 * area);\n};", 'const helperWorkBytes = area => 24 * area;');
    next = sub(next, "const canSendWhole = settings => {\n  const {features} = settings;\n  return features === undefined || (Object.keys(features).length === 1 && features.firstRegion !== undefined);\n};", 'const canSendWhole = () => true;');
    next = sub(next, "const toPublicEncodeOptions = settings => {\n  const {readAs: _r, signal: _s, onProgress: _p, features, ...rest} = settings;\n  return {...rest, ...(features?.firstRegion !== undefined && {firstRegion: features.firstRegion})};\n};", 'const toPublicEncodeOptions = settings => { const {readAs: _r, signal: _s, onProgress: _p, ...rest} = settings; return rest; };');
    next = sub(next, "  const measuredAny = fixedOnly && requests.some(r => (r.options?.effort ?? defaultEffort) >= 6);", '  const measuredAny = false;');
    next = sub(next, "    if (!measuredAny || !distinctSizes(sizes)) return Array.from({length: sizes.length}, (_, i) => i);", '    if (true) return Array.from({length: sizes.length}, (_, i) => i);');
    next = sub(next, "  const sequentialCoder = measuredAny && variantHelpers && variantHelpers.reservation.memoryBytes < MEASURED_BAND_THRASH_LIMIT && requests.length > 1\n    ? localEncode : encode;", '  const sequentialCoder = encode;');
    next = sub(next, "    const perHelper = measuredAny ? MEASURED_WHOLE_RESERVATION : HELPER_ISOLATE_BYTES;\n    const reserveHeadroom = measuredAny ? 0 : 64 * 1048576;\n    const byMem = reservation.memoryBytes >= 160 * 1048576\n      ? Math.max(measuredAny ? 0 : 1, Math.floor((reservation.memoryBytes - reserveHeadroom) / perHelper)) : 0;",
      "    const byMem = reservation.memoryBytes >= 160 * 1048576 ? Math.max(1, Math.floor((reservation.memoryBytes - 64 * 1048576) / HELPER_ISOLATE_BYTES)) : 0;");
    next = sub(next, "    const coordOrder = measuredAny ? order(sizes) : [...slots].reverse();", '    const coordOrder = [...slots].reverse();');
    next = sub(next, "    const modelOf = i => measuredAny ? MEASURED_BYTES_PER_PIXEL * areaOf(i) + HELPER_ISOLATE_BYTES : 0;\n    const helperBudget = MEASURED_HELPER_SHARE * MEASURED_BYTES_PER_PIXEL * areaOf(peakIndex);\n    const underCap = k => !measuredAny || activeModel + modelOf(k) <= helperBudget;",
      '    const modelOf = () => 0, underCap = () => true;');
    return next;
  }
  if (path.endsWith('/v7/page-route.mjs')) {
    let next = sub(text, "  if (effort < 8 || !gradientRegions(picture.data, picture.width, picture.height).length) return off;", '  if (true) return off;');
    next = sub(next, "    const lossy = () => { if (effort >= MEASURED_EFFORT && record?.measurements?.length) selected?.({kept: 'lossy', measurements: record.measurements}); return bytes; };", '    const lossy = () => bytes;');
    return next;
  }
  if (path.endsWith('/screen-photo-regions.mjs')) {
    let next = sub(text, "import {gradientRegions} from './screen-gradient-regions.mjs';\n", '');
    next = sub(next, "  if (masked && gradient) regions.push(...gradientRegions(data, width, height));\n", '');
    return next;
  }
  if (path.endsWith('/screen-photo-mixed.mjs')) {
    let next = sub(text, "    if (effort > 3) bytes = yield* stage(partsOf(coefficientAnsSteps(image, 3, bytes)), start, 0.1 / regions.length);\n    layers[i + 1].bytes = yield* stage(partsOf(coefficientAnsSteps(image, effort, bytes)), start + (effort > 3 ? 0.1 : 0) / regions.length, (effort > 3 ? 0.2 : 0.3) / regions.length);", '    layers[i + 1].bytes = yield* stage(partsOf(coefficientAnsSteps(image, effort, bytes)), start, 0.3 / regions.length);');
    return next;
  }
  if (path.endsWith('/v7/native-still-prediction.mjs')) {
    let next = sub(text, "  const above = intent > NATIVE_STILL_CALIBRATION.intent[2] + 1e-9, measured = above && effort >= MEASURED_EFFORT;", '  const above = intent > NATIVE_STILL_CALIBRATION.intent[2] + 1e-9, measured = false;');
    next = sub(next, "      if (smallPictures() && effort >= 4 && singleGroup(facts.width, facts.height) && facts.shorterSide >= 32) {", '      if (false) {');
    next = sub(next, '      if (!(effort >= MEASURED_EFFORT)) reading = lowNeed(intent, facts, reading, effort);', '      reading = lowNeed(intent, facts, reading, effort);');
    next = sub(next, '  if (!(effort >= 3 && effort <= 5) || !facts.eligible || facts.alpha !== false || facts.palette ||',
      '  if (effort < 3 || !facts.eligible || facts.alpha !== false || facts.palette ||');
    return next;
  }
  if (path.endsWith('/photo-hdr.mjs')) {
    let next = sub(text, "import {photoXYBSteps, gaborishPlanes, xybScanReading, XYB_TABLES} from './photo-xyb.mjs';",
      "import {photoXYBSteps, gaborishPlanes, XYB_TABLES} from './photo-xyb.mjs'; const xybScanReading = null;");
    next = sub(next, "import {hdrSpace, srgbLight, hdrAlpha, hdrNits, hdrViews, hdrScorers, hdrDomain, pu21Levels} from './hdr-look.mjs';",
      "import {hdrSpace, srgbLight, hdrNits, hdrViews, hdrScorers, hdrDomain} from './hdr-look.mjs'; const hdrAlpha = null, pu21Levels = null;");
    next = sub(next, '  return !!samples.exponentBits || opaque(data, samples);', '  return opaque(data, samples);');
    next = sub(next, '  const small = effort >= 6 || width * height < SMALL_PIXELS;', '  const small = width * height < SMALL_PIXELS;');
    next = sub(next,
      '  const curve = samples.exponentBits ? null : samples.bitDepth === 8 && lift !== 1 ? curveOfBits(8).map(v => v * lift) : curveOfBits(samples.bitDepth);',
      '  const curve = samples.bitDepth === 8 && lift !== 1 ? curveOfBits(8).map(v => v * lift) : curveOfBits(samples.bitDepth);');
    next = sub(next,
      '  const measuring = effort >= 6, measured = (measuring || width * height <= SMALL_PIXELS) && !!note;',
      '  const measuring = false, measured = width * height <= SMALL_PIXELS && !!note;');
    next = sub(next,
      '  const weights = !measuring && !clear && samples.exponentBits ? lumaWeights() : null;',
      '  const weights = null;');
    next = sub(next,
      '  if (weights && !retainPre) xybScanReading(data, width, height, sampleSpec);\n  const reading = sampleSpec.reading;\n',
      '');
    next = sub(next, "transferFunction: curve ? 'srgb' : 'linear'", "transferFunction: 'srgb'");
    next = sub(next,
      '  const start = weights ? predictedQuality(quality, reading / (width * height))\n    : curve && !measuring && !clear ? integerQuality(quality) : Math.min(100, quality + boostFor(quality));',
      '  const start = !clear ? integerQuality(quality) : Math.min(100, quality);');
    next = sub(next, '    const limit = measuring ? 6 : 10;', '    const limit = 10;');
    next = sub(next,
      '      if (pass && (measuring || fail)) {\n        let low = fail ? fail.q : 0;\n        while (probes < limit) {\n          const q = low ? (low + pass.q) >> 1 : Math.max(7, pass.q - 12);',
      '      if (pass && fail) {\n        let low = fail.q;\n        while (probes < limit) {\n          const q = (low + pass.q) >> 1;');
    return sub(next,
      '    const alpha = clear ? hdrAlpha(data, samples) : null;\n    const opacity = alpha ? Float32Array.from({length: count}, (_, i) => Math.min(1, alpha(i * 4 + 3))) : null;',
      '    const opacity = null;');
  }
  if (path.endsWith('/v7/run-capture.mjs')) {
    let next = sub(text, "import {GROUPS} from './groups.mjs';", 'const GROUPS = Symbol();');
    next = sub(next, "import {GPU_FROM} from './capture-levels.mjs';\n", '');
    next = sub(next, "import {readBand, untilAborted} from './rows.mjs';", "import {readBand} from './rows.mjs';");
    next = sub(next, "import {admitCapture} from './capture-options.mjs';\n", '');
    next = sub(next, "import {CAPTURE_PROTECTION} from '../capture-protection.mjs';\n", '');
    next = sub(next, 'export async function runCapture(input, options, hooks) {', 'export const runCapture = null; async function _unusedRunCapture(input, options, hooks) {');
    next = sub(next,
      "async function drive(steps, answer, hooks, from = 0, span = 1) {\n  let step, reply, failed = false, last = performance.now();\n  const {journal} = hooks;\n  try {\n    check(hooks.signal);\n    // A resumable call advances the steps under its journal (step-journal.mjs), which answers their unit requests.\n    while (!(step = journal ? journalNext(steps, reply, journal) : steps.next(reply)).done) {\n      if (journal && journalRequest(step.value)) { reply = await journal(step.value); continue; }\n      // The producer has already started this owned read. Register it before an abort or event-loop turn can\n      // close the generator, so retirement also covers a native promise created during that last next().\n      const output = step.value?.photoOutput === true;\n      reply = output && answer ? answer(step.value) : undefined; check(hooks.signal);\n      if (hooks.signal && performance.now() - last >= 8) { await loopTurn(); check(hooks.signal); last = performance.now(); }\n      if (typeof step.value === 'number') hooks.onProgress?.(Math.min(0.999, from + step.value * span));\n      else if (!answer) reply = null;\n      else if (step.value.ahead) reply = answer(step.value);\n      else { reply = await untilAborted(output ? reply : answer(step.value), hooks.signal); check(hooks.signal); last = performance.now(); }\n    }\n  } catch (error) {\n    failed = true;\n    try { steps.return?.(); } catch {}\n    throw error;\n  } finally {\n    try { await answer?.retire?.(); } catch (error) { if (!failed) throw error; }\n  }\n  return step.value;\n}",
      "async function drive(steps, _answer, hooks, from = 0, span = 1) {\n  let step, reply, last = performance.now();\n  const {journal} = hooks;\n  try {\n    check(hooks.signal);\n    while (!(step = journal ? journalNext(steps, reply, journal) : steps.next(reply)).done) {\n      if (journal && journalRequest(step.value)) { reply = await journal(step.value); continue; }\n      reply = undefined; check(hooks.signal);\n      if (hooks.signal && performance.now() - last >= 8) { await loopTurn(); check(hooks.signal); last = performance.now(); }\n      if (typeof step.value === 'number') hooks.onProgress?.(Math.min(0.999, from + step.value * span));\n      else reply = null;\n    }\n  } catch (error) {\n    try { steps.return?.(); } catch {}\n    throw error;\n  }\n  return step.value;\n}");
    next = sub(next, 'const helped = (coder, answer, groups, signal) => {', 'const helped = () => null; const _unusedHelped = (coder, answer, groups, signal) => {');
    next = sub(next, "  const asked = rest.effort ?? CAPTURE_DEFAULTS.effort, needs = Boolean(coder.device) && rest.webgpu === 'required' && asked >= GPU_FROM;",
      '  const asked = rest.effort ?? CAPTURE_DEFAULTS.effort, needs = false;');
    next = sub(next, "  if (known && needs) {\n    check(hooks.signal);\n    await untilAborted(coder.device(), hooks.signal);\n  }\n", '');
    next = sub(next, "  const capped = !(typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__ === true) && coder.effortCap && asked > coder.effortCap;",
      '  const capped = false;');
    next = sub(next, '          options[CAPTURE_PROTECTION]?.referenceRows(y, band); return band.data; };', '          return band.data; };');
    next = subAll(next, '      if (captureExact(result)) options[CAPTURE_PROTECTION]?.full(result, width, height);\n', '');
    next = sub(next, '    if (captureExact(result)) options[CAPTURE_PROTECTION]?.full(result, width, height);\n', '');
    next = sub(next, '    if (capped && !known && needs) { check(hooks.signal); await untilAborted(coder.device(), hooks.signal); }\n', '');
    next = sub(next, "        const answer = helped(coder, await ((typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__ === true) ? undefined : coder.answerer?.(coding, width * height, ran)), groups, hooks.signal);",
      '        const answer = null;');
    next = sub(next, "      const answer = helped(coder, await ((typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__ === true) ? undefined : coder.answerer?.(coding, width * height, ran)), groups, hooks.signal);",
      '      const answer = null;');
    next = sub(next, '      const driven = answer || hooks.signal;\n      return capturePicture(coder, data, width, height, driven ? {...coding, ...answer?.options} : coding,\n        driven ? steps => drive(steps, answer, hooks) : null);',
      '      return capturePicture(coder, data, width, height, coding, hooks.signal ? steps => drive(steps, null, hooks) : null);');
    next = sub(next, '    const driven = answer || hooks.signal;\n    return capturePicture(coder, data, width, height, driven ? {...options, ...answer?.options, signal: hooks.signal} : {...options, signal: hooks.signal},\n      driven ? steps => drive(steps, answer, hooks) : null);',
      '    return capturePicture(coder, data, width, height, {...options, signal: hooks.signal}, hooks.signal ? steps => drive(steps, null, hooks) : null);');
    next = sub(next, '    const part = answer || hooks.signal\n      ? await drive(writer.bandSteps(data, width, count, {...options, ...answer?.options}), answer, hooks, y / height, count / height)',
      '    const part = hooks.signal\n      ? await drive(writer.bandSteps(data, width, count, options), null, hooks, y / height, count / height)');
    next = sub(next, '    if (captureExact(part)) coding[CAPTURE_PROTECTION]?.full(part, width, count);\n', '');
    next = sub(next, '  coding[CAPTURE_PROTECTION]?.join(bytes, width, height, parts, rows);\n', '');
    return sub(next, '    const steps = bandGroupSteps(data, width, count, level, shape, coding[CAPTURE_TOOLS], answer?.options?.[CAPTURE_HELPERS] === true);',
      '    const steps = bandGroupSteps(data, width, count, level, shape, coding[CAPTURE_TOOLS], false);');
  }
  if (path.endsWith('/capture-band-frame.mjs')) {
    return sub(text,
      '  const given = helpers ? yield {groups: {pixels: data, stride: width, rects, level, shape: whole}} : null;\n  const written = Array.isArray(given) && given.length === rects.length && given.every(bytes => bytes instanceof Uint8Array) ? given : [];',
      '  const written = [];');
  }
  if (path.endsWith('/capture-page-palette.mjs')) {
    return sub(text,
      'export function pagePalette(data, width, height, intent, signal, measured = false, near = true) {',
      'export function pagePalette(data, width, height, intent, signal) { const measured = false, near = false;');
  }
  if (path.endsWith('/jpeg-ans-effort.mjs')) {
    let next = sub(text, "import {TokenCounts, buildTokenCoding} from './entropy.mjs';", "import {TokenCounts} from './entropy.mjs'; const buildTokenCoding = null;");
    next = sub(next, "import {predictICC, iccContextOf} from './icc-profile.mjs';", 'const predictICC = null, iccContextOf = null;');
    next = sub(next, "import {prepareICC, fastICC, lzICC, writeLength as writeIccLength} from './icc-write.mjs';", "import {fastICC} from './icc-write.mjs'; const prepareICC = null, lzICC = null, writeIccLength = null;");
    next = sub(next,
      'const twins = (jpeg, clusters, keepFloor = false) => {\n  const list = [clusters];\n  if (keepFloor && clusters.jpeg && clusters.headerAware)\n    list.push({...clusters, headerAware: false, shapedMerge: false});\n  if (jpeg.width * jpeg.height <= SMALL_PIXELS && clusters.jpeg)\n    list.push({maxClusters: clusters.maxClusters, seeds: clusters.seeds, newClusterCost: clusters.newClusterCost, ...clusters.everyConfig && {everyConfig: true}});\n  return list;\n};',
      'const twins = (jpeg, clusters) => jpeg.width * jpeg.height <= SMALL_PIXELS && clusters.jpeg ? [clusters, {maxClusters: clusters.maxClusters, seeds: clusters.seeds, newClusterCost: clusters.newClusterCost}] : [clusters];');
    next = sub(next,
      'function* jpegAnsFirstSteps(jpeg, effort, fallback, retain, shared = {}, every = effort >= 9) {',
      'function* jpegAnsFirstSteps(jpeg, effort, fallback, retain, shared = {}) { const every = false;');
    next = sub(next, '  const active = jpegRecompress();', '  const active = true;');
    next = sub(next, "  const first = effort <= 4 && !ladder ? 'learned' : undefined;", "  const first = !ladder ? 'learned' : undefined;");
    next = sub(next, '  if (active && effort === 7 && jpeg.width * jpeg.height <= SMALL_PIXELS && jpeg.components.length === 3 &&', '  if (false &&');
    return sub(next, 'function encodeReconstructedICC(profile, effort) {\n  if (jpegRecompress() && effort < 7) return fastICC(profile);',
      'function encodeReconstructedICC(profile) { return fastICC(profile); }\nfunction _unusedEncodeReconstructedICC(profile, effort) {');
  }
  if (path.endsWith('/jpeg-reconstruction.mjs')) {
    let next = sub(text,
      '  const state = {...previous}, cuts = [], appKind = seg => {\n    if (seg[0] === 225 && seg.length > 9 && seg[3] === 69 && seg[4] === 120) return 1;\n    if (seg[0] === 225 && seg.length > 24 && seg[3] === 88 && seg[4] === 77 && seg[5] === 80) return 2;\n    if (seg[0] === 225 && seg.length > 32 && seg[3] === 104 && seg[4] === 116 && seg[25] === 97) return 2;\n    if (seg[0] === 225 && seg.length > 35 && seg[3] === 104 && seg[4] === 116) return 3;\n    if (seg[0] === 237) return 5;\n    if (seg[0] === 226) return 6;\n    return seg[0] === 235 ? 4 : 0;\n  };',
      '  const state = {...previous}, cuts = [], appKind = seg => seg[0] === 225 && seg.length > 9 && seg[3] === 69 && seg[4] === 120 ? 1 : 0;');
    next = sub(next,
      "  const findThumb = !((typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true) && globalThis.__RAPIER_JXL_JPEG_RECOMPRESS === false) && !!splitApps;",
      '  const findThumb = !!splitApps;');
    next = sub(next,
      "    const activeJbrd = !((typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true) && globalThis.__RAPIER_JXL_JPEG_RECOMPRESS === false);",
      '    const activeJbrd = true;');
    next = sub(next, '    const literalContexts = effort >= 7 || effort >= contextsFrom && raw.length <= CONTEXT_BYTES;',
      '    const literalContexts = effort >= contextsFrom && raw.length <= CONTEXT_BYTES;');
    next = sub(next,
      "        const cuts = yield* stage('jpeg-payload-cuts', () => payloadCuts(data, splitApps));\n        const unsplit = splitApps && rawApps.length > 1 ? yield* stage('jpeg-payload-tail-cuts', () => payloadCuts(data, false)) : cuts;\n        const cutSets = cuts.length !== unsplit.length ? [cuts, unsplit] : [cuts];\n        const baseCutCount = cutSets.length;\n        if (activeJbrd && splitApps && raw.length <= 65536) {\n          const thumbCuts = yield* stage('jpeg-payload-thumb-cuts', () => payloadCuts(data, 'thumb'));\n          const sameAs = list => cutSets.some(c => c.length === list.length && c.every((v, i) => v === list[i]));\n          if (thumbCuts.length && !sameAs(thumbCuts)) cutSets.push(thumbCuts);\n        }\n        let bestSettings = null, bestFastLen = Infinity;\n        for (let idx = 0; idx < cutSets.length; idx++) {\n          const chosenCuts = cutSets[idx];\n          for (const contexts of literalContexts && effort >= 5 ? [true, false] : [literalContexts]) {\n            const settings = {literalContexts: contexts, thorough: splitApps && (!activeJbrd || raw.length <= 65536), cuts: chosenCuts, kernels: kernelHooks.entropy?.(), ...(activeJbrd && {jpegRecompress: true})};\n            const compressed = yield* timedSteps('jpeg:write-brotli', compressBrotliSteps(raw, settings, unit));\n            if (compressed.length < packed.length) packed = compressed;\n            if (compressed.length < bestFastLen) { bestFastLen = compressed.length; bestSettings = settings; }\n            if (activeJbrd && splitApps && raw.length <= 8192 && contexts) {\n              const light = yield* timedSteps('jpeg:write-brotli', compressBrotliSteps(raw, {...settings, thorough: false}, unit));\n              if (light.length < packed.length) packed = light;\n              if (light.length < bestFastLen) { bestFastLen = light.length; bestSettings = {...settings, thorough: false}; }\n            }\n            if (!(typeof __RAPIER_JXL_UPLOAD__ !== 'undefined' && __RAPIER_JXL_UPLOAD__ === true) && effort >= 8 && (!activeJbrd || idx < baseCutCount)) {\n              const optimal = yield* timedSteps('jpeg:write-brotli', compressBrotliSteps(raw, {...settings, optimal: true}, unit));\n              if (optimal.length < packed.length) packed = optimal;\n            }\n          }\n        }\n        if (activeJbrd && bestSettings && !(typeof __RAPIER_JXL_UPLOAD__ !== 'undefined' && __RAPIER_JXL_UPLOAD__ === true) && effort >= 8 && !cutSets.slice(0, baseCutCount).includes(bestSettings.cuts)) {\n          const optimal = yield* timedSteps('jpeg:write-brotli', compressBrotliSteps(raw, {...bestSettings, optimal: true}, unit));\n          if (optimal.length < packed.length) packed = optimal;\n        }",
      "        const cuts = yield* stage('jpeg-payload-cuts', () => payloadCuts(data, false));\n        const settings = {literalContexts, thorough: false, cuts, kernels: kernelHooks.entropy?.(), jpegRecompress: true};\n        const compressed = yield* timedSteps('jpeg:write-brotli', compressBrotliSteps(raw, settings, unit));\n        if (compressed.length < packed.length) packed = compressed;");
    next = sub(next,
      "    const activeRecomp = !((typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true) && globalThis.__RAPIER_JXL_JPEG_RECOMPRESS === false);",
      '    const activeRecomp = true;');
    next = sub(next,
      '          if (activeRecomp && effort <= 3 && rebuilt.iccLength * 4 < found.iccBytes.length * 3 && rebuilt.iccLength + 64 < found.iccBytes.length) return candidate;',
      '          if (rebuilt.iccLength * 4 < found.iccBytes.length * 3 && rebuilt.iccLength + 64 < found.iccBytes.length) return candidate;');
    next = sub(next,
      '  constructor(expected = null, limit = Infinity) {\n    this.limit = limit;\n    this.parts = journaling() && !expected ? [] : null;\n    this.expected = expected; this.same = true; this.chunks = []; this.done = 0;\n    this.bytes = new Uint8Array(expected ? Math.min(CHUNK, expected.length + 16) : 4096); this.at = 0; this.acc = 0; this.pending = 0;\n  }',
      '  constructor(expected) {\n    this.limit = Infinity; this.parts = null; this.expected = expected; this.same = true; this.done = 0;\n    this.bytes = new Uint8Array(Math.min(CHUNK, expected.length + 16)); this.at = 0; this.acc = 0; this.pending = 0;\n  }');
    next = sub(next,
      '  spill(n) {\n    const filled = this.bytes.subarray(0, this.at), total = this.done + this.at;\n    admitOutputSize(total + n); requireJPEG(total + n <= this.limit);\n    if (this.expected) {\n      const expected = this.expected;\n      // The original\'s bytes here, as a range (a resumable call reads only that of its source).\n      const want = this.same ? expected.subarray(this.done, this.done + filled.length) : null;\n      if (want) for (let i = 0; i < filled.length; i++) if (filled[i] !== want[i]) { this.same = false; break; }\n      if (total + n > expected.length + 16) this.same = false;\n    } else this.chunks.push(filled);\n    this.done = total; this.at = 0;\n    // Restore\'s chunks grow from 4 KiB to 1 MiB, so a small JPEG stays small.\n    // Within `limit`: a chunk is never larger than what is left of it (49).\n    if (n > this.bytes.length || !this.expected) this.bytes = new Uint8Array(Math.max(n, Math.min(this.expected ? this.bytes.length : Math.min(CHUNK, Math.max(4096, total)), this.limit - total)));\n  }',
      '  spill(n) {\n    const filled = this.bytes.subarray(0, this.at), total = this.done + this.at;\n    admitOutputSize(total + n);\n    const expected = this.expected, want = this.same ? expected.subarray(this.done, this.done + filled.length) : null;\n    if (want) for (let i = 0; i < filled.length; i++) if (filled[i] !== want[i]) { this.same = false; break; }\n    if (total + n > expected.length + 16) this.same = false;\n    this.done = total; this.at = 0;\n    if (n > this.bytes.length) this.bytes = new Uint8Array(n);\n  }');
    next = sub(next,
      '  // Hand the bytes since the previous band to the journal; pending entropy bits stay with the scan\'s state.\n  take() {\n    this.spill(0);\n    const bytes = concatenate(this.chunks); this.chunks = []; return bytes;\n  }\n  // The JPEG; with `expected`, whether it is those bytes.\n  finish() {\n    requireJPEG(!this.pending);\n    this.spill(0);\n    if (this.expected) return this.same && this.done === this.expected.length;\n    const chunks = this.chunks, bytes = new Uint8Array(this.done);\n    for (let i = 0, at = 0; i < chunks.length; at += chunks[i].length, chunks[i++] = null) bytes.set(chunks[i], at);\n    this.chunks = []; return bytes;\n  }',
      '  finish() { requireJPEG(!this.pending); this.spill(0); return this.same && this.done === this.expected.length; }');
    next = sub(next, '  const per = 32 * (single ? lead.v : 1) / vmax, banded = bands && jpeg.band && (out.expected || out.parts);', '  const per = 32 * (single ? lead.v : 1) / vmax, banded = Boolean(bands && jpeg.band);');
    next = sub(next,
      '      if (banded) {\n        jpeg.band(Math.floor(y / per));\n        for (const e of entries) {\n          ({coeffs: e.co, row0: e.row0} = components[e.index]);\n          if (progressive && ss) e.nonzero = nonzeroMasks({coeffs: e.co});\n        }\n      }\n      else { const band = bands.next().value?.components ?? requireJPEG(0); for (const e of entries) ({coeffs: e.co, row0: e.row0} = band[e.index]); }',
      '      jpeg.band(Math.floor(y / per));\n      for (const e of entries) {\n        ({coeffs: e.co, row0: e.row0} = components[e.index]);\n        if (progressive && ss) e.nonzero = nonzeroMasks({coeffs: e.co});\n      }');
    next = sub(next, '        if (out.same && !out.pending && out.done === cert.start && cert.end <= out.limit) {', '        if (out.same && !out.pending && out.done === cert.start) {');
    next = sub(next, '      if (journaling() && (out.expected || out.parts))', '      if (journaling())');
    next = sub(next,
      '      if (out.expected && journaling()) for (let at = 0; at < data.tail.length; at += 65536)\n        yield* metadata(() => out.chunk(data.tail.subarray(at, Math.min(data.tail.length, at + 65536))));\n      else if (!out.parts) out.chunk(data.tail);',
      '      if (journaling()) for (let at = 0; at < data.tail.length; at += 65536)\n        yield* metadata(() => out.chunk(data.tail.subarray(at, Math.min(data.tail.length, at + 65536))));\n      else out.chunk(data.tail);');
    return sub(next,
      "  if (!out.parts) return out.finish();\n  return yield* journalTool('jpegEnd')(out, data.tail, requireJPEG);",
      '  return out.finish();');
  }
  if (path.endsWith('/brotli-compress.mjs')) {
    let next = sub(text,
      "const jpegRecompressBrotli = () => !((typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true) && globalThis.__RAPIER_JXL_JPEG_RECOMPRESS === false);",
      'const jpegRecompressBrotli = () => true;');
    next = sub(next, 'function matcher(data, windowBits, cache = false, thorough = false) {', 'function matcher(data, windowBits) { const thorough = false;');
    next = sub(next, '    insert(at, deep = thorough) {', '    insert(at) { const deep = false;');
    next = sub(next, '    fill(from, to, deep = thorough) {', '    fill(from, to) { const deep = false;');
    next = sub(next, '    find(at, end, useCache, deep = thorough) {', '    find(at, end, useCache) { const deep = false;');
    next = sub(next, 'function matchesFor(data, at, to, end, matches, cache, thorough, found) {', 'function matchesFor(data, at, to, end, matches, cache, _thorough, found) { const thorough = false;');
    next = sub(next,
      'function compressedBlock(data, start, end, plan, contexts, kernels, thorough = true, models = null, modeList = null) {',
      'function compressedBlock(data, start, end, plan, contexts, kernels, _thorough, models = null, modeList = null) { const thorough = false;');
    next = sub(next,
      'const placed = (bytes, from, to) => {\n  if (ArrayBuffer.isView(bytes)) return bytes;\n  const out = new Uint8Array(bytes.length); out.set(bytes.subarray(from, Math.min(bytes.length, to + 8)), from); return out;\n};',
      'const placed = bytes => bytes;');
    next = sub(next, "  const reachBytes = !(typeof __RAPIER_JXL_METADATA__ !== 'undefined' && __RAPIER_JXL_METADATA__ === true) && options.contextLimit ? Math.min(bytes.length, options.contextLimit) : bytes.length;",
      '  const reachBytes = bytes.length;');
    next = sub(next, "    const ring = matches.history.slice(), parts = [], blockCache = !(typeof __RAPIER_JXL_METADATA__ !== 'undefined' && __RAPIER_JXL_METADATA__ === true) && cache && (!options.contextLimit || start < options.contextLimit);",
      '    const ring = matches.history.slice(), parts = [], blockCache = cache;');
    return sub(next, 'return options.optimal ? modeModel(data, spans, options.kernels, 3) : sparseSignedModel(data, spans);',
      'return sparseSignedModel(data, spans);');
  }
  if (path.endsWith('/vardct-header.mjs')) {
    let next = sub(text,
      '  const {width, height, components, xyb, strategyData, progression, authoredOrderPasses} = jpeg;',
      '  const {width, height, components, xyb, progression} = jpeg, strategyData = null, authoredOrderPasses = null;');
    next = sub(next,
      "  const {width, height, alpha, xyb, progression, noiseLut} = jpeg, auxiliary = (typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) ? null : jpeg.auxiliary, splineBits = (typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) ? null : jpeg.splineBits, useDCFrame = !(typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) && jpeg.useDCFrame;",
      '  const {width, height, alpha, xyb, progression} = jpeg, noiseLut = null, auxiliary = null, splineBits = null, useDCFrame = false;');
    next = subAll(next, "header.write(2, ((typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) ? 0 : [1, 2, 4, 8].indexOf(jpeg.upsampling ?? 1)));",
      'header.write(2, 0);');
    return sub(next,
      "  return fast || (!(typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) && image.useDCFrame) || blocksTotal < 256",
      '  return fast || blocksTotal < 256');
  }
  if (path.endsWith('/v7/result-record.mjs')) {
    let next = sub(text, "  if (settings.lexer !== undefined && (typeof settings.lexer !== 'string' || !settings.lexer.length))\n    throw fail('JXL_INTERNAL', 'result-record:lexer');\n", '');
    next = sub(next,
      "    ...(reason && {reason}), ...(settings.otherDecoders && {otherDecoders: settings.otherDecoders}),\n    ...(settings.timing && {timing: settings.timing}), ...(settings.textMarks && {textMarks: settings.textMarks}),\n    ...(settings.unproved && {unproved: settings.unproved.map(entry => ({...entry}))}),\n    ...(typeof settings.usedWebGPU === 'boolean' && {usedWebGPU: settings.usedWebGPU}),\n    ...(typeof settings.lexer === 'string' && {lexer: settings.lexer})};",
      "    ...(reason && {reason}), ...(settings.otherDecoders && {otherDecoders: settings.otherDecoders}), ...(settings.textMarks && {textMarks: settings.textMarks})};");
    return sub(next, 'export function resultJSON(result) {', 'export const resultJSON = null; function _unusedResultJSON(result) {');
  }
  if (path.endsWith('/photo-v6.mjs')) {
    let next = sub(text, "import {photoXYBBands, photoFastBands, photoFastImage} from './photo-bands.mjs';",
      "import {photoXYBBands, photoFastImage} from './photo-bands.mjs'; const photoFastBands = null;");
    next = sub(next, "import {photoXYBSteps, FAST_RANGE, XYB_TABLES} from './photo-xyb.mjs';",
      "import {FAST_RANGE, XYB_TABLES} from './photo-xyb.mjs'; const photoXYBSteps = null;");
    next = sub(next, '  ? (data, width, height, quality, effort, encodeCoefficients, search, color, gpu, memory, screen = false, both = false) =>\n      pictureSteps(data, width, height, quality, color ? Math.min(effort, 8) : effort, encodeCoefficients, color ? undefined : search, color, gpu, memory, screen, false, false, both)',
      '  ? (data, width, height, quality, effort, encodeCoefficients, _search, color) =>\n      pictureSteps(data, width, height, quality, effort, encodeCoefficients, undefined, color, undefined, undefined, false, false, false, false)');
    next = sub(next, 'function* pictureSteps(data, width, height, quality, effort, encodeCoefficients, search, color, gpu, memory, screen = false, floored = false, deferred = false, both = true, pair = null) {',
      'function* pictureSteps(data, width, height, quality, effort, encodeCoefficients, _search, color) { const search = undefined, gpu = undefined, memory = undefined, screen = false, floored = false, deferred = false, both = false, pair = null;');
    next = sub(next, '  if (effort <= 5 && !color && !screen && quality < 100 && smallPicture(width, height)) {',
      '  if (!color && quality < 100 && smallPicture(width, height)) {');
    next = sub(next, '  if (effort <= 3 && !color) {', '  if (!color) {');
    next = sub(next, '    const smoothDc = e13Smooth(), gaborish = quality < 100 && !screen;', '    const smoothDc = e13Smooth(), gaborish = true;');
    next = sub(next,
      '    if (gaborish) {\n      if (!(typeof __RAPIER_JXL_UPLOAD__ !== \'undefined\' && __RAPIER_JXL_UPLOAD__ === true)) admitV6Memory(data, width, height, memory);\n      if ((!(typeof __RAPIER_JXL_UPLOAD__ !== \'undefined\' && __RAPIER_JXL_UPLOAD__ === true) && offloading())) return yield* bandsThenCoefficients(photoXYBBands(data, width, height, quality, picture, {}), image => encodeCoefficients(image, 3));\n      const image = yield* part(photoXYBBands(data, width, height, quality, picture), 0, 2);\n      return yield* part(encodeCoefficients(image, 3), 1, 2);\n    }\n    const fastPic = {...v6For(width, height), fast: true, ...(screen ? {calibrationRow: \'screen\'} : {fastBand: true}), ...(smoothDc && {smoothDc: true})};\n    const image = (!(typeof __RAPIER_JXL_UPLOAD__ !== \'undefined\' && __RAPIER_JXL_UPLOAD__ === true) && offloading()) && !screen ? yield* part(photoFastBands(data, width, height, quality, fastPic), 0, 2)\n      : complete(photoXYBSteps(data, width, height, quality, fastPic));\n    const coded = encodeCoefficients(image, effort);\n    return yield* ((!(typeof __RAPIER_JXL_UPLOAD__ !== \'undefined\' && __RAPIER_JXL_UPLOAD__ === true) && offloading()) ? part(coded, 1, 2) : coded);',
      '    const image = yield* part(photoXYBBands(data, width, height, quality, picture), 0, 2);\n    return yield* part(encodeCoefficients(image, 3), 1, 2);');
    next = sub(next, '  if (effort <= 3 && color?.transform && !color.transform.gray) {', '  if (color?.transform && !color.transform.gray) {');
    next = sub(next, '  const commonUpload = (effort <= 5 && (effort >= 4 || !!color)) && quality < 100 && !screen && (!color || color.transform && !color.transform.gray);',
      '  const commonUpload = !!color && quality < 100 && Boolean(color.transform && !color.transform.gray);');
    return next;
  }
  if (path.endsWith('/photo-job.mjs')) {
    let next = sub(text, 'export const v6Effort = effort => effort >= 6 ? effort + 1 : effort;', 'export const v6Effort = effort => effort;');
    next = sub(next, '    if (screen && (effort <= 7 || width < 128 || height < 128)) return yield* photoScreenSteps(data, width, height, quality, effort, encodeCoefficients);',
      '    if (screen) return yield* photoScreenSteps(data, width, height, quality, effort, encodeCoefficients);');
    next = sub(next, '    return yield* photoV6Steps(data, width, height, quality, screen ? effort : v6Effort(effort), encodeCoefficients, search, undefined, gpu, memory, screen, effort >= 8);',
      '    return yield* photoV6Steps(data, width, height, quality, effort, encodeCoefficients, search, undefined, gpu, memory, false, false);');
    next = subAll(next, ', undefined, memory, false, effort >= 8);', ', undefined, memory, false, false);');
    return sub(next, "  return colorSpace === 'srgb' && preferXYB(data, width, height) && screenLike(data, width, height) && (effort <= 7 || width < 128 || height < 128);",
      "  return colorSpace === 'srgb' && preferXYB(data, width, height) && screenLike(data, width, height);");
  }
  if (path.endsWith('/fit-model.mjs')) {
    return sub(text,
      'export const fitScale = (q, effort) => Math.exp(-(effort >= 6 ? 0.315 + 0.01516 * Math.max(0, 50 - q) : 0.0388));',
      'export const fitScale = () => Math.exp(-0.0388);');
  }
  if (path.endsWith('/v7/result-shape.mjs')) {
    let next = sub(text, "  if (key === 'ssimulacra2') return finite(amount) && amount <= 100;\n", '');
    next = sub(next, "  if (value.timing !== undefined && !['exact', 'rounded'].includes(value.timing)) return false;\n  if (value.usedWebGPU !== undefined && typeof value.usedWebGPU !== 'boolean') return false;\n  if (value.lexer !== undefined && (typeof value.lexer !== 'string' || !value.lexer.length)) return false;\n", '');
    return sub(next, "    if (value.kept === 'lossy' && fidelity && typeof fidelity === 'object') for (const metric of ['ssimulacra2']) {\n      if (typeof fidelity[metric] !== 'number') continue;\n      const m = value.measurements.find(item => item.metric === metric && item.region === undefined);\n      if (!m || m.domain === 'predicted' || !Number.isFinite(m.score) ||\n          (metric === 'ssimulacra2' ? m.score < fidelity[metric] : m.score > fidelity[metric])) return false;\n    }\n", '');
  }
  if (path.endsWith('/v7/worker-runtime.mjs')) {
    let next = sub(text, "import {deviceHeld} from '../device-held.mjs';\n", '');
    next = subAll(next, ', ...(deviceHeld() && {device: true})', '');
    next = sub(next, "    if (message.frameAck !== undefined) { const job = running.get(message.id); if (job) { job.undelivered--; const wake = job.frameWake; job.frameWake = null; wake?.(); } return; }\n", '');
    next = sub(next, "    if (message.inputAck !== undefined) {\n      const job = running.get(message.id), waiting = job?.waiting;\n      if (waiting?.sequence === message.inputAck) {\n        job.waiting = null;\n        message.ok === true ? waiting.resolve() : waiting.reject(Object.assign(new Error(message.error?.message || 'input reservation'), {code: message.error?.code || 'JXL_WORKER'}));\n      }\n      return;\n    }\n", '');
    return sub(next,
      "    const job = {controller, sequence: 0, waiting: null, undelivered: 0, frameWake: null, frameSequence: 0};\n    // onFrame crosses the port as one message a frame. The decode waits here, so frames never\n    // pile up in the page (backpressure), and an abort ends the wait and then the decode.\n    const frames = message.frames === true ? async (frame, index) => {\n      controller.signal.throwIfAborted();\n      job.undelivered++;\n      // Copied, never transferred: the decoder keeps its last frame for the result.\n      port.postMessage({id, frame, frameIndex: index, frameSequence: ++job.frameSequence});\n      while (job.undelivered >= FRAME_WINDOW && !controller.signal.aborted) await new Promise(resolve => { job.frameWake = resolve; });\n      controller.signal.throwIfAborted();\n    } : undefined;\n    controller.signal.addEventListener('abort', () => { const wake = job.frameWake; job.frameWake = null; wake?.(); }, {once: true});\n    running.set(id, job);\n    const stopInput = () => { const waiting = job.waiting; job.waiting = null; waiting?.reject(controller.signal.reason ?? abortError()); };\n    controller.signal.addEventListener('abort', stopInput, {once: true});\n    const retainInput = bytes => new Promise((resolve, reject) => {\n      if (controller.signal.aborted) { reject(controller.signal.reason); return; }\n      const sequence = ++job.sequence;\n      job.waiting = {sequence, resolve, reject};\n      try { port.postMessage({id, inputBytes: bytes, inputSequence: sequence}); }\n      catch (error) { job.waiting = null; reject(error); }\n    });\n    if (!beside) here = true;\n    const done = () => { stopInput(); controller.signal.removeEventListener('abort', stopInput); running.delete(id); if (!beside) here = false; };\n    handed = true;\n    Promise.resolve().then(() => run(operation, input, options, {maxPixels, maxPendingBytes, retainInput, helpers, webgpu, owner, owned: true, lane: beside ? 1 : 0, alone, signal: controller.signal, ...(frames && {onFrame: frames}), onProgress: progress => port.postMessage({id, progress})}))",
      '    running.set(id, {controller});\n    if (!beside) here = true;\n    const done = () => { running.delete(id); if (!beside) here = false; };\n    handed = true;\n    Promise.resolve().then(() => run(operation, input, options, {maxPixels, maxPendingBytes, helpers, webgpu, owner, owned: true, lane: beside ? 1 : 0, alone, signal: controller.signal, onProgress: progress => port.postMessage({id, progress})}))');
  }
  if (path.endsWith('/reconstruct-planes.mjs')) {
    let next = sub(text, "import {scaledDCT, TRANSFORMS} from './vardct-strategies.mjs';", 'const scaledDCT = null, TRANSFORMS = null;');
    next = sub(next, "import {llfDivisors} from './vardct-bases.mjs';", 'const llfDivisors = null;');
    return sub(next, "import {blockQuantField, mergedQuantField} from './quant-field-block.mjs';", 'const blockQuantField = null, mergedQuantField = null;');
  }
  if (path.endsWith('/vardct-planes.mjs')) {
    let next = sub(text, "import {blockQuantField} from './quant-field-block.mjs';", 'const blockQuantField = null;');
    next = sub(next, "import {WIDTHS, HEIGHTS} from './vardct-transforms.mjs';", 'const WIDTHS = null, HEIGHTS = null;');
    next = sub(next, 'export function copyVarDCTStrategies(blocks, out, from = 0, to = blocks.length) {', 'export const copyVarDCTStrategies = null; function _unusedCopyVarDCTStrategies(blocks, out, from = 0, to = blocks.length) {');
    return sub(next, 'export function copyVarDCTStrategyFields(fields, stride, shift, blocks, out, from = 0, to = blocks.length, pool = false) {', 'export const copyVarDCTStrategyFields = null; function _unusedCopyVarDCTStrategyFields(fields, stride, shift, blocks, out, from = 0, to = blocks.length, pool = false) {');
  }
  if (path.endsWith('/photo-image-write.mjs')) {
    let next = sub(text, "import {materialize} from './materialize.mjs';", 'const materialize = null;');
    next = sub(next, "import {encodeStrategyImageSteps} from './varblock-write.mjs';", 'const encodeStrategyImageSteps = null;');
    next = sub(next, "import {coefficientAnsSteps, PLAN_LF, WRITE_BOUND} from './coefficient-ans.mjs';", "import {coefficientAnsSteps} from './coefficient-ans.mjs';");
    next = sub(next, "import {packedPictureSteps} from './photo-packed-picture.mjs';", 'const packedPictureSteps = null;');
    next = sub(next, "import {bandRecipe} from './photo-layout-picture.mjs';", 'const bandRecipe = null;');
    next = sub(next, "import {offloading} from './offload.mjs';", 'const offloading = null;');
    next = sub(next, 'export function* writeImageSteps(image, effort = 7, placement, designs, planLf) {\n  const wb = image?.[WRITE_BOUND];', 'export function* writeImageSteps(image, effort = 7, placement) {\n  const designs = null, planLf = null;');
    next = sub(next, '  if (designs) image = {...image, lowDesigns: designs};\n  if (planLf) image = {...image, [PLAN_LF]: planLf};\n  if (wb < Infinity && image && image[WRITE_BOUND] !== wb) image = {...image, [WRITE_BOUND]: wb};\n', '');
    return next;
  }
  if (path.endsWith('/photo-reconstruct-bands.mjs')) {
    let next = sub(text, '  if (image.lazyStrategy) return subImage(image.lazyStrategy.rows(by0, by1, bx0 === 0 && bx1 === image.components[0].stride), bx0, by0, bx1, by1);', '  if (false) return null;');
    return sub(next, '  const sub = sliceBlocks(image, bx0, by0, bx1, by1), sd = image.strategyData;', '  const sub = sliceBlocks(image, bx0, by0, bx1, by1), sd = null;');
  }
  if (path.endsWith('/photo-native-scores.mjs')) {
    let next = sub(text, "import {ssimulacra2Score, ssimulacra2Pair, ssimulacra2Reference} from './ssimulacra2.mjs';", "import {ssimulacra2Pair, ssimulacra2Reference} from './ssimulacra2.mjs'; const ssimulacra2Score = null;");
    next = sub(next, 'export function photoNativeScores(', 'export const photoNativeScores = null; function _unusedPhotoNativeScores(');
    next = sub(next, 'export function nativeOutputScores(outputs, source, width, height, {reference = null, cacheBytes = 0, arithmetic, minScore} = {}) {', 'export function nativeOutputScores(outputs, source, width, height, {reference = null, cacheBytes = 0} = {}) { const arithmetic = undefined, minScore = undefined;');
    return sub(next, '    if (Array.isArray(outputs) && outputs.length === 2) {', '    if (true) {');
  }
  if (path.endsWith('/modular.mjs')) {
    let next = sub(text, "export const setUiTinyTree = v => { uiTinyTree = v; };", 'export const setUiTinyTree = () => {};');
    next = sub(next, "  const contexts = !(typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__ === true) && separate ? [] : null;", '  const contexts = null;');
    next = sub(next, "  if (!(typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__ === true) && contexts) {", '  if (false) {');
    return next;
  }
  if (path.endsWith('/capture-modular-stream.mjs')) {
    let next = sub(text, "const EXACT_SMALL_CONFIGS = /* @__PURE__ */ (ANS_FIT ? [...ANS_FIT.filter(c => c.split <= 4 || (c.split <= 6 && c.msb <= 1 && c.lsb <= 1)), uintConfig(15)] : null);", 'const EXACT_SMALL_CONFIGS = null;');
    next = sub(next, '  const ordered = writeTree(writer, intervals(0, upTo(models.length - 1), m => models[m].tree), L.treeContexts);',
      '  const ordered = writeTree(writer, intervals(0, upTo(models.length - 1), m => models[m].tree), false);');
    next = sub(next, '  const canReuse = Boolean(reuseBase) && (!screens860() || !L.ui860 || pieces > 2048 || curLive.length > 6);',
      '  const canReuse = Boolean(reuseBase);');
    next = sub(next, "  const extraAns = ansTools?.extra ?? ((typeof __RAPIER_JXL_EFFORT_TEN__ === 'undefined' || __RAPIER_JXL_EFFORT_TEN__ === true) ? L.ansExtra : null);",
      '  const extraAns = null;');
    next = subAll(next, 'Boolean(L.ui860)', 'false');
    return next;
  }
  if (path.endsWith('/capture-patches.mjs')) {
    let next = sub(text, "  const doPhoto = screens860() && allowPhotoPeel, largeMarks = [];", '  const doPhoto = false, largeMarks = null;');
    next = sub(next, '  if (!doPhoto && (!marks.length || inked < least * n)) return null;', '  if (!marks.length || inked < least * n) return null;');
    next = sub(next,
      '  let glyphPlacements = 0;\n  for (const g of groups) glyphPlacements += g.positions.length >> 1;\n  const replaced = [], bgKey = bg0 >>> 0;\n  if (doPhoto && largeMarks.length && (!marks.length || inked < Math.max(least, 0.015) * n) && glyphPlacements <= groups.length + 3) {',
      '  if (false) {');
    next = sub(next,
      '  if ((!marks.length && !replaced.length) || (!replaced.length && inked < least * n)) return null;\n  const body = kernels.body(keys, width, height, marks, runs);\n  for (const r of replaced) for (let ry = 0; ry < r.h; ry++) body.fill(bgKey, (r.y + ry) * width + r.x, (r.y + ry) * width + r.x + r.w);',
      '  const body = kernels.body(keys, width, height, marks, runs);');
    next = sub(next, '  const atlasFill = replaced.length ? bgKey : 0xffffffff;', '  const atlasFill = 0xffffffff;');
    next = sub(next, 'photoPeel: replaced.length > 0', 'photoPeel: false');
    return next;
  }
  if (path.endsWith('/v7/result-reference.mjs')) {
    let next = sub(text, "import {CAPTURE_PROTECTION} from '../capture-protection.mjs';\n", '');
    next = sub(next, 'OPTION_SYMBOLS.add(CAPTURE_PROTECTION);\n', '');
    return sub(next, '  if (reference !== undefined) options?.[CAPTURE_PROTECTION]?.bind(reference, source);\n', '');
  }
  if (path.endsWith('/v7/capture-core.mjs')) {
    let next = sub(text, "import {unmeasuredResult} from './result-record.mjs';\n", '');
    next = sub(next, "import {runCapture, prepareCapture} from './run-capture.mjs';", "import {prepareCapture} from './run-capture.mjs';");
    next = sub(next, "import {admitCapture} from './capture-options.mjs';\n", '');
    next = sub(next, "import {CAPTURE_LEAN, carriedBy} from './capture-levels.mjs';\n", '');
    next = sub(next,
      "const LEAN = carriedBy('rapier-jxl/capture', CAPTURE_LEAN);\nconst exactDriver = {admit: options => ({maxError: admitCapture(options, LEAN)}), run: runCapture};",
      'const exactDriver = null;');
    next = sub(next,
      'export const captureWith = (readTexture, driver = exactDriver, record = unmeasuredResult, device = false) => resultOperationWith(record, (input, options) => {\n  return captureHere(input, options, readTexture, driver);',
      'export const captureWith = (_readTexture, driver, record, device = false) => resultOperationWith(record, (input, options) => {\n  return captureHere(input, options, null, driver);');
    return sub(next,
      '  if (isPlainRecord(input) && input.texture !== undefined && input.device !== undefined) {\n    if ((typeof __RAPIER_JXL_CAPTURE_LEAN__ !== \'undefined\' && __RAPIER_JXL_CAPTURE_LEAN__ === true) || !readTexture) throw fail(\'JXL_UNSUPPORTED\', "texture: use jpegxl/capture-complete or jpegxl/max");\n    // The reader validates the texture\'s shape and description before this acquisition callback.\n    input = await abortable(readTexture(input, maxPixels, rectangles && (take => { rectangles(input.texture); return take(); })), signal);\n  }',
      '  if (isPlainRecord(input) && input.texture !== undefined && input.device !== undefined)\n    throw fail(\'JXL_UNSUPPORTED\', "texture: use jpegxl/capture-complete or jpegxl/max");');
  }
  if (path.endsWith('/jpeg-job.mjs')) {
    let next = sub(text, "import {jpegKernels} from './jpeg-kernels.mjs';\n", '');
    next = sub(next, '  const belowBytes = options?.belowBytes > 0 ? options.belowBytes : 0;', '  const belowBytes = 0;');
    return sub(next, '  if (belowBytes > 0 && !journaling() && (jpegKernels()?.acLowerBound?.(parsed) ?? 0) > belowBytes) return new Uint8Array(0);\n', '');
  }
  if (path.endsWith('/jpeg-kernels.mjs')) {
    let next = sub(text,
      "      acLowerBound(parsed) {\n        if (!exports.acHist || parsed.progression || parsed.progressive || parsed.bandFrame) return 0;\n        const comps = parsed.components;\n        if (!comps || comps.length !== 1 && comps.length !== 3 || comps.some(c => !(c.coeffs instanceof Int16Array))) return 0;\n        const maxH = Math.max(...comps.map(c => c.h)), maxV = Math.max(...comps.map(c => c.v));\n        const active = comps.length === 1 || comps.some(c => c.h !== maxH || c.v !== maxV) ? comps : [parsed.colorSpace === 'rgb' ? comps[1] : comps[0]];\n        const histAt = SCRATCH, bufAt = SCRATCH + 8192, roomBytes = VALUES - bufAt;\n        u32.fill(0, histAt >> 2, (histAt >> 2) + 2048);\n        const totalW = Math.ceil(parsed.width / 8), totalH = Math.ceil(parsed.height / 8);\n        let maxTokens = 0, nPos = 0, sumHLogH = 0;\n        for (const c of active) {\n          const bw = Math.ceil(totalW * c.h / maxH), bh = Math.ceil(totalH * c.v / maxV), stride = c.stride;\n          if (bw < 1 || bh < 1 || stride < bw) return 0;\n          const rowBytes = stride * 128, batch = Math.max(1, roomBytes / rowBytes | 0);\n          if (rowBytes > roomBytes) reserve(bufAt + rowBytes);\n          for (let y = 0; y < bh; y += batch) {\n            const h = Math.min(batch, bh - y);\n            i16.set(c.coeffs.subarray(y * stride * 64, (y + h) * stride * 64), bufAt >> 1);\n            exports.acHist(R(bufAt), bw, h, stride, R(histAt));\n          }\n          maxTokens += bw * bh * 64;\n        }\n        for (let v = 1; v < 2048; v++) {\n          const count = u32[(histAt >> 2) + v];\n          if (count > 0) { nPos += count; if (count > 1) sumHLogH += count * Math.log2(count); }\n        }\n        if (nPos <= 1) return 0;\n        const bits = nPos * Math.log2(nPos) - sumHLogH - maxTokens * 0.02273;\n        return bits > 0 ? Math.floor(bits / 8) : 0;\n      },",
      '      acLowerBound: null,');
    return sub(next,
      '      seedSparse(used, runsIn, offsetsIn, ownBitsIn, seeds, threshold, prior = []) {\n        ensureTable();\n        const n = used.length, [rAt, oAt, bAt, assign] = alloc([runsIn.byteLength, offsetsIn.byteLength, ownBitsIn.byteLength, n * 4]);\n        u32.set(runsIn, rAt >> 2); u32.set(offsetsIn, oAt >> 2); f64.set(ownBitsIn, bAt >> 3);\n        return seedOut(used, assign, prior, exports.seedAllLean(n, 0, 0, 0, 0, seeds, threshold, R(rAt), R(oAt), R(bAt), R(assign), prior.length, 1));\n      },',
      '      seedSparse: null,');
  }
  if (path.endsWith('/photo-coefficient-bands.mjs')) {
    let next = sub(text, "import {stage, carried, PASSED} from './step-journal.mjs';", "import {stage} from './step-journal.mjs'; const carried = null, PASSED = null;");
    next = sub(next, "import {rgbCoefficientSteps, photoCoefficientSteps} from './photo-dct.mjs';", "import {rgbCoefficientSteps} from './photo-dct.mjs'; const photoCoefficientSteps = null;");
    next = sub(next, "import {learnedOrderCounts, seedLearnedOrderCounts} from './varblock-write.mjs';\n", '');
    next = sub(next,
      'export function* rgbCoefficientBandsSteps(rows, width, height, {quality, colorSpace, areas = null, ycbcr = false, crops = null,\n  keep = COEFFICIENT_BAND_BYTES, strategy = null, observeBand = null} = {}) {',
      'export function* rgbCoefficientBandsSteps(rows, width, height, {quality, colorSpace, areas = null, keep = COEFFICIENT_BAND_BYTES} = {}) { const ycbcr = false, crops = null, strategy = null, observeBand = null;');
    next = sub(next,
      '    const observed = observeBand && !again ? pixels.slice() : null, own = areas?.map(a => ({...a, y: a.y - top}));\n    const ownCrops = crops?.map(c => ({...c, y: c.y - top}));\n    const band = strategy ? yield* strategy.band(pixels, width, h, {quality, colorSpace, areas: own, crops: ownCrops, ycbcr, top, again})\n      : ycbcr ? yield* photoCoefficientSteps(pixels, width, h, quality, colorSpace, false, true, own, {crops: ownCrops})\n      : yield* rgbCoefficientSteps(pixels, width, h, quality, colorSpace, own, {packed: !observeBand});\n    if (observed) observing = [band, observed];',
      '    const own = areas?.map(a => ({...a, y: a.y - top}));\n    const band = yield* rgbCoefficientSteps(pixels, width, h, quality, colorSpace, own, {packed: true});');
    next = sub(next, '    if (observeBand) {', '    if (false) {');
    next = sub(next, '    if (current && !current.strategyData) packedOnly(current);', '    if (current) packedOnly(current);');
    next = sub(next, '    if (!current.strategyData) for (let c = 0; c < 3; c++) {', '    for (let c = 0; c < 3; c++) {');
    next = sub(next, '          dc: band.strategyData ? new Int32Array(stride * blockRows) : new Int16Array(stride * blockRows), natural: new Uint32Array(64)})),',
      '          dc: new Int16Array(stride * blockRows), natural: new Uint32Array(64)})),');
    next = sub(next, '          if (!current || current.strategyData || current.components[0].coeffs) return;', '          if (!current || current.components[0].coeffs) return;');
    next = sub(next, '      if (band.strategyData) image.strategyData = {groups: [], blocks: [], at: new Int32Array(stride * blockRows).fill(-2), tables: new Array(17).fill(null), stride};\n', '');
    next = sub(next, '      || band.cflBase !== image.cflBase || !!band.strategyData !== !!image.strategyData', '      || band.cflBase !== image.cflBase');
    next = sub(next, '    if (!band.summary && bytes <= keep - keptBytes) { saved[b] = band.strategyData || band.components[0].packed ? band : packLevels(band); keptBytes += bytes; }',
      '    if (!band.summary && bytes <= keep - keptBytes) { saved[b] = band.components[0].packed ? band : packLevels(band); keptBytes += bytes; }');
    return sub(next, '  if (saved[0] || !(image.strategyData || summarized)) load(0);', '  if (saved[0] || !summarized) load(0);');
  }
  if (path.endsWith('/kernel-engine.mjs')) {
    let next = sub(text, "import {wasmRequired} from './capture-wasm-error.mjs';\n", '');
    next = sub(next,
      "  let memory, base, exports;\n  try {\n    memory = host ? host.memory : new WebAssembly.Memory({initial: 64, maximum: 65536});\n    base = host ? host.base : 0;\n    exports = host?.exports || new WebAssembly.Instance(module(), {env: {memory}}).exports;\n    exports.setBase(base);\n  } catch (error) { throw error?.code === 'JXL_WASM' || error?.code === 'JXL_MEMORY' ? error : wasmRequired(error); }",
      '  const {memory, base, exports} = host; exports.setBase(base);');
    next = sub(next, '      engine.coefficients = [0, 1, 2].map(c => new Float64Array(b, base + c * BLOCK, 65536));\n      engine.output = new Float64Array(b, outAt, 65536);\n', '');
    next = sub(next,
      '      let at = from === undefined ? (host ? Math.max(arenaAt, host.top()) : arenaAt) : from;',
      '      let at = from === undefined ? Math.max(arenaAt, host.top()) : from;');
    next = sub(next,
      "        if (host) host.grow(at);\n        else try { memory.grow(Math.ceil((at - memory.buffer.byteLength) / 65536)); }\n        catch (cause) { throw Object.assign(err('kernel memory grow failed'), {cause}); }",
      '        host.grow(at);');
    next = sub(next,
      '    idct: (c, w, h, bx, by) => w === 8 && h === 8 ? exports.idct8(c, bx, outAt, tmpAt) : exports.idct(c, w, h, bx, by, outAt, tmpAt, rowsAt),\n    store: (w, p, at, s, xs, ys) => exports.store(outAt, w, p.byteOffset + at * 4, s * 4, xs, ys),\n',
      '');
    next = sub(next, '    srgbTables() { if (!engine.tablesBuilt) { exports.srgbTables(tablesAt); engine.tablesBuilt = true; } return tablesAt; },\n', '');
    return sub(next, '    srgb: p => exports.srgb(p.length, p.byteOffset, engine.srgbTables()),\n', '');
  }
  if (path.endsWith('/v7/preparation-with.mjs')) {
    let next = sub(text, "import {DEVICE_RAN} from './result-reference.mjs';\n", '');
    next = sub(next,
      "      let ran = false;\n      const markRan = () => { ran = true; };\n      const marked = hooks.device ? (picture, settings) => direct(picture, {...settings, [DEVICE_RAN]: markRan}) : direct;\n      const markedLocal = hooks.device ? (picture, settings) => local(picture, {...settings, [DEVICE_RAN]: markRan}) : local;\n      const coder = journal === undefined ? marked : (picture, settings) => marked(picture, {...settings, [JOURNAL]: journal});\n      const callHooks = journal !== undefined ? {...hooks, journal}\n        : variantHelpers ? {...hooks, variantHelpers, localEncode: markedLocal, ...(hooks.device && {markDeviceRan: markRan})} : hooks;",
      '      const coder = journal === undefined ? direct : (picture, settings) => direct(picture, {...settings, [JOURNAL]: journal});\n      const callHooks = journal !== undefined ? {...hooks, journal} : variantHelpers ? {...hooks, variantHelpers, localEncode: local} : hooks;');
    return sub(next, '      if (hooks.device) result = Array.isArray(result) ? result.map(each => ({...each, usedWebGPU: ran})) : {...result, usedWebGPU: ran};\n', '');
  }
  if (path.endsWith('/jpeg-coefficients.mjs')) {
    let next = sub(text, "import {LOG_LENGTHS, LOG_CODES, reverseAlias} from './ans-core.mjs';\n", '');
    next = sub(next, "import {SCREEN_SPECIAL_DISTANCES as SPECIAL} from './screen-codes.mjs';\n", '');
    next = sub(next, '  if (byteHistory) requireJPEG(map.subarray(0, contexts).every(value => value === map[0]));\n  return {contexts, lz, minimum, minLength, lengthConfig, map, ...histograms(r, 1 + Math.max(...map)), byteHistory: byteHistory || history};',
      '  return {contexts, lz, minimum, minLength, lengthConfig, map, ...histograms(r, 1 + Math.max(...map))};');
    next = sub(next,
      'function histograms(r, count) {\n  const prefix = r.read(1), log = prefix ? 15 : r.read(2) + 5;\n  const configs = Array.from({length: count}, () => config(r, log));\n  let decoders, aliases;\n  if (prefix) {\n    const sizes = configs.map(() => r.read(1) ? (n => (1 << n) + r.read(n) + 1)(r.read(4)) : 1);\n    decoders = sizes.map(size => readPrefixCode(r, size));\n  } else aliases = configs.map(() => {\n    const counts = distribution(r), {starts, reverse} = reverseAlias(counts, log), symbols = new Uint16Array(4096), offsets = new Uint16Array(4096);\n    for (let s = 0; s < counts.length; s++) for (let i = 0; i < counts[s]; i++) { const at = reverse[starts[s] + i]; symbols[at] = s; offsets[at] = i; }\n    return {counts, symbols, offsets};\n  });\n  return {prefix, configs, decoders, aliases};\n}',
      'function histograms(r, count) {\n  requireJPEG(r.read(1) === 1);\n  const configs = Array.from({length: count}, () => config(r, 15));\n  const sizes = configs.map(() => r.read(1) ? (n => (1 << n) + r.read(n) + 1)(r.read(4)) : 1);\n  return {configs, decoders: sizes.map(size => readPrefixCode(r, size))};\n}');
    next = sub(next,
      'function entropyReader(model, r, values, multiplier = 0) {\n  requireJPEG(Number.isSafeInteger(values) && values >= 0);\n  const {contexts, lz, minimum, minLength, lengthConfig, map, prefix, configs, decoders, aliases, byteHistory} = model;\n  let remaining = values, state = null, left = 0, position = 0, distance = 1;\n  // The ring is read only by LZ77 copies: a stream without LZ77 keeps none (an entropy-coded context map, 1 MiB less), and\n  // a byte stream still refuses a value of 256 or more.\n  const history = !lz ? null : byteHistory ? new Uint8Array(1048576) : new Int32Array(1048576);\n  // Tokens below 2^split are their own values; the hybrid reader handles the rest.\n  const direct = Int32Array.from(configs, c => 1 << c.split), tables = prefix && decoders.map(d => d.table), widths = prefix && Int32Array.from(decoders, d => d.bits);\n  const remember = value => {\n    if (byteHistory) requireJPEG(value < 256);\n    if (history) history[position++ & 1048575] = value;\n    return value;\n  };\n  const token = h => {\n    if (prefix) {\n      const entry = lookup(tables[h], r.peek(widths[h]), widths[h]);\n      if (entry < 0) throw invalidJPEGData();\n      r.skip(entry & 31); return entry >> 5;\n    }\n    state ??= r.read(32);\n    const a = aliases[h], at = state & 4095, s = a.symbols[at];\n    state = a.counts[s] * Math.floor(state / 4096) + a.offsets[at];\n    if (state < 65536) state = state * 65536 + r.read(16);\n    return s;\n  };\n  // Without LZ77 or a byte history a read is one token: the same steps as below, inline.\n  const plain = lz || byteHistory ? null : prefix ? ctx => {\n    requireJPEG(ctx >= 0 && ctx < contexts && remaining > 0); remaining--;\n    const h = map[ctx], bit = r.bit, bytes = r.window(bit >>> 3), at = (bit >>> 3) - r.offset;\n    const entry = lookup(tables[h], (bytes[at] | bytes[at + 1] << 8 | bytes[at + 2] << 16 | bytes[at + 3] << 24) >>> (bit & 7), widths[h]);\n    if (entry < 0) throw invalidJPEGData();\n    requireJPEG(bit + (entry & 31) <= r.bytes.length * 8); r.bit = bit + (entry & 31);\n    const t = entry >> 5;\n    return t < direct[h] ? t : hybrid(r, t, configs[h]);\n  } : ctx => {\n    requireJPEG(ctx >= 0 && ctx < contexts && remaining > 0); remaining--;\n    const h = map[ctx];\n    state ??= r.read(32);\n    const a = aliases[h], at = state & 4095, s = a.symbols[at];\n    state = a.counts[s] * Math.floor(state / 4096) + a.offsets[at];\n    if (state < 65536) state = state * 65536 + r.read(16);\n    return s < direct[h] ? s : hybrid(r, s, configs[h]);\n  };\n  return {\n    read: plain || (ctx => {\n      requireJPEG(ctx >= 0 && ctx < contexts && remaining > 0); remaining--;\n      if (left) { left--; return remember(history[(position - distance) & 1048575]); }\n      const h = map[ctx], t = token(h);\n      if (lz && t >= minimum) {\n        left = hybrid(r, t - minimum, lengthConfig) + minLength - 1;\n        requireJPEG(left <= remaining);\n        const histogram = map[contexts], d = hybrid(r, token(histogram), configs[histogram]);\n        requireJPEG(position > 0);\n        distance = Math.min(multiplier && d < 120 ? Math.max(1, SPECIAL[2 * d] + multiplier * SPECIAL[2 * d + 1]) : multiplier ? d - 119 : d + 1, position, 1048576);\n        return remember(history[(position - distance) & 1048575]);\n      }\n      return remember(t < direct[h] ? t : hybrid(r, t, configs[h]));\n    }),\n    finish() { requireJPEG(!left && (prefix || state === 0x130000 || values === 0)); state = null; },\n    checkpoint() { return {remaining, state, left, position, distance, history: history?.slice(0, Math.min(position, history.length)) ?? null}; },\n    resume(saved) {\n      ({remaining, state, left, position, distance} = saved);\n      if (history) { history.fill(0); history.set(saved.history); }\n    },\n  };\n}',
      'function entropyReader(model, r, values) {\n  requireJPEG(Number.isSafeInteger(values) && values >= 0);\n  const {contexts, lz, minimum, minLength, lengthConfig, map, configs, decoders} = model;\n  let remaining = values, left = 0, position = 0, distance = 1;\n  const history = lz ? new Uint8Array(1048576) : null;\n  const direct = Int32Array.from(configs, c => 1 << c.split), tables = decoders.map(d => d.table), widths = Int32Array.from(decoders, d => d.bits);\n  const remember = value => { requireJPEG(value < 256); if (history) history[position++ & 1048575] = value; return value; };\n  const token = h => {\n    const entry = lookup(tables[h], r.peek(widths[h]), widths[h]);\n    if (entry < 0) throw invalidJPEGData();\n    r.skip(entry & 31); return entry >> 5;\n  };\n  return {\n    read(ctx) {\n      requireJPEG(ctx >= 0 && ctx < contexts && remaining > 0); remaining--;\n      if (left) { left--; return remember(history[(position - distance) & 1048575]); }\n      const h = map[ctx], t = token(h);\n      if (lz && t >= minimum) {\n        left = hybrid(r, t - minimum, lengthConfig) + minLength - 1;\n        requireJPEG(left <= remaining);\n        const histogram = map[contexts], d = hybrid(r, token(histogram), configs[histogram]);\n        requireJPEG(position > 0);\n        distance = Math.min(d + 1, position, 1048576);\n        return remember(history[(position - distance) & 1048575]);\n      }\n      return remember(t < direct[h] ? t : hybrid(r, t, configs[h]));\n    },\n    finish() { requireJPEG(!left); },\n  };\n}');
    return sub(next, 'function entropy(r, contexts, options) { return entropyReader(entropyModel(r, contexts, options), r, options.values, options.multiplier); }',
      'function entropy(r, contexts, options) { return entropyReader(entropyModel(r, contexts, options), r, options.values); }');
  }
  if (path.endsWith('/helper-pool-base.mjs')) {
    let next = sub(text, 'export function coreWorkerPool(spawn, count, setup) {', 'export function coreWorkerPool(spawn, count) { const setup = null;');
    next = sub(next, '  const gated = spawn.module !== undefined, usable = member => !gated || member.loaded;',
      '  const gated = true, usable = member => member.loaded;');
    next = sub(next, '    member.dropAck?.();\n', '');
    next = sub(next, '        if (reply.dropped) { member.dropAck?.(); return; }\n', '');
    next = sub(next, '    const member = {worker: spawn(), id: ++memberSerial, busy: null, sent: new Set(), sentWasm: new Set(), dead: false, loaded: false, ready: new Promise(resolve => { settle = resolve; })};',
      '    const member = {worker: spawn(), id: ++memberSerial, busy: null, sentWasm: new Set(), dead: false, loaded: false, ready: new Promise(resolve => { settle = resolve; })};');
    next = sub(next, '        if (hooks && hooks[1](member, job, reply)) return;\n        if (reply.error && !job.whole) { drop(member); pump(); return; }\n        if (hooks && !hooks[2](member, job, reply)) return;', '');
    next = sub(next, '        if (hooks) hooks[0](member, job);\n        else member.worker.postMessage(', '        member.worker.postMessage(');
    next = sub(next, "          if (message.task?.kind === 'm') member.meter = true;\n", '');
    next = sub(next, '    warm() { while (!closed && members.length + retiring.size < (api.bandBytes === undefined ? count : api.limit) && tryStart()); },',
      '    warm() { while (!closed && members.length + retiring.size < count && tryStart()); },');
    next = sub(next,
      "    hold(on) {\n      if (on && meterIdle) { clearTimeout(meterIdle); meterIdle = null; }\n      for (const member of members) member.worker.hold?.(on);\n    },\n    // A helper that ran a meter task (parallel-serve.mjs) retires once the pool has been idle METER_IDLE_MS: its realm\n    // may still hold released metric memory that only its own GC returns. Back-to-back jobs keep their warm helpers,\n    // the next job after a retire starts helpers again (parallel-drive.mjs: warm, then lease).\n    idle() {\n      if (closed || this.jobs || this.busy || this.starting) return;\n      this.hold(false);\n      if (!meterIdle && members.some(m => m.meter)) {\n        meterIdle = setTimeout(() => {\n          meterIdle = null;\n          if (closed || this.jobs || this.busy || this.starting) return;\n          for (const member of members.filter(m => m.meter && !m.busy)) { mark('meter-retire'); drop(member); }\n        }, METER_IDLE_MS);\n        meterIdle.unref?.();\n      }\n    },",
      '    hold(on) { for (const member of members) member.worker.hold?.(on); },\n    idle() { if (!closed && !this.jobs && !this.starting) this.hold(false); },');
    next = sub(next, '  if (setup) hooks = setup(api, members, queue, pending, drop, end, finish, pump, () => ++serial, () => closed);\n', '');
    next = sub(next,
      'async function ordinaryPool(pool) {\n  while (pool.trimming) await pool.trimming;\n  if (pool.bandBytes !== undefined && !pool.busy && !pool.jobs) {\n    pool.bandBytes = undefined;\n    pool.bandGeometry = undefined;\n    pool.used = false;\n    const p = pool.trim(0);\n    pool.trimming = p;\n    try { await p; } finally { if (pool.trimming === p) pool.trimming = null; }\n  }\n  return pool;\n}',
      'const ordinaryPool = pool => pool;');
    next = sub(next,
      '  const once = !!shared.busy;\n  const pool = once ? makePool(spawn, 1) : await ordinaryPool(shared);\n  if (signal?.aborted) { if (once) await pool.close(); throw signal.reason; }\n  if (pool.broken) throw await lost(pool);\n  pool.hold(true); if (!pool.busy) pool.limit = pool.count; pool.jobs = (pool.jobs ?? 0) + 1;',
      '  const once = false, pool = shared;\n  if (pool.broken) throw await lost(pool);\n  pool.hold(true); pool.limit = pool.count; pool.jobs = (pool.jobs ?? 0) + 1;');
    return sub(next,
      '  if (signal?.aborted || shared.busy) return undefined;\n  const pool = await ordinaryPool(shared);\n  if (signal?.aborted || pool.busy) return undefined;',
      '  if (signal?.aborted) return undefined;\n  const pool = shared;');
  }
  if (path.endsWith('/jfif.mjs')) {
    let next = sub(text,
      "export function* parseJPEGSteps(bytes, retainScans = false, {preserveICC = false, compression = 'auto', bands = false, maxPixels = LIMITS.pixels, allowFourComponents = false, scalarMap = false} = {}, kernels = true) {",
      "export function* parseJPEGSteps(bytes, _retainScans = false, {preserveICC = false, compression = 'auto', bands = false, maxPixels = LIMITS.pixels, scalarMap = false} = {}, kernels = true) { const retainScans = true, allowFourComponents = false;");
    next = sub(next,
      "  if (frame.components.length === 4 && icc.count && allowFourComponents) {\n    throw jpegError('CMYK/YCCK with ICC: pass RGBA pixels', 'JXL_UNSUPPORTED');\n  }\n",
      '');
    return sub(next,
      "      const expected = frame.components.length === 1 ? 'gray' : frame.components.length === 4 ? 'cmyk' : 'rgb';",
      "      const expected = frame.components.length === 1 ? 'gray' : 'rgb';");
  }
  if (path.endsWith('/v7/module-roles.mjs')) {
    let next = sub(text, "import {moduleRuntime} from './module-runtime.mjs';\n", '');
    next = sub(next, "import {fail, object, snapshotOptions, pixelLimit, webgpuSetting, blobHead, abortable, callers, admitSignal, check, isBlob} from './primitives.mjs';",
      "import {fail, object, snapshotOptions, pixelLimit, blobHead, abortable, callers, admitSignal, check, isBlob} from './primitives.mjs';");
    next = sub(next,
      "  const data = ownValue(input, 'data'), frames = ownValue(input, 'frames');\n  const views = ArrayBuffer.isView(data) ? [data] : Array.isArray(frames) ? frames.map(frame => ownValue(frame, 'data')) : [];",
      "  const data = ownValue(input, 'data'), views = ArrayBuffer.isView(data) ? [data] : [];");
    next = sub(next,
      'export function inPlace(name, raw, {gpu = false, webgpu = !!gpu, pool, url, prepareOp, runtime: own, requiresCaller} = {}) {',
      'export function inPlace(name, raw, {prepareOp, runtime: own} = {}) { const gpu = false, webgpu = false, requiresCaller = null;');
    next = sub(next,
      "  const helps = !((typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__ === true) || (typeof __RAPIER_JXL_JPEG__ !== 'undefined' && __RAPIER_JXL_JPEG__ === true) || (typeof __RAPIER_JXL_NO_HELPERS__ !== 'undefined' && __RAPIER_JXL_NO_HELPERS__ === true)) && !!(pool || own), keys = [...(webgpu ? ['webgpu'] : []), 'maxPixels', ...(helps ? ['helpers'] : [])];",
      "  const helps = true, keys = ['maxPixels', 'helpers'];");
    next = sub(next,
      "  const live = () => runtime ??= !(typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__ === true) && own ? own(ready) : moduleRuntime(raw, {name, gpu,\n    ...(!(typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__ === true) && {ready, ...(pool && {helpers: async () => pool, helper: ownFile(roleName(name, 'helper'), url)})})});",
      '  const live = () => runtime ??= own(ready);');
    next = sub(next,
      "  const release = (typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__ === true) ? null : (ending, final) => new Promise(resolve => resolve(runtime.release(ending, final))).catch(cause => {\n    if (own) throw cause;\n    throw Object.assign(fail('JXL_WORKER', 'terminate() failed'), {cause});\n  });",
      '  const release = (ending, final) => new Promise(resolve => resolve(runtime.release(ending, final)));');
    next = sub(next, '    pixelLimit(config.maxPixels); webgpuSetting(config.webgpu);', '    pixelLimit(config.maxPixels);');
    return sub(next,
      '            lane = op !== \'prepare\' && helps && !!helpers && !first && !alone && lanes < helpers.count && !hostRead && !requiresCaller?.(input);',
      "            lane = op !== 'prepare' && !!helpers && !first && !alone && lanes < helpers.count && !hostRead;");
  }
  if (path.endsWith('/photo-v6-settings.mjs')) {
    return sub(text,
      '    || effort !== undefined && effort !== 4 && effort !== 5 && width * height < LUMA_LOW_MIN_PIXELS;',
      '    || effort !== undefined && width * height < LUMA_LOW_MIN_PIXELS;');
  }
  if (path.endsWith('/v7/drain.mjs')) {
    let next = sub(text, "import {exclusive, exclusiveActive, turn, gpuReadPending} from '../turn.mjs';", "import {exclusive, exclusiveActive, turn} from '../turn.mjs';");
    next = sub(next, "import {deferRetirement} from '../call-scope.mjs';\n", '');
    next = sub(next, 'export async function drainCore(iterator, hooks = {}, gpuAnswer, makeQueue, setTrials) {', 'export async function drainCore(iterator, hooks = {}) {');
    next = sub(next, '  let gpu = gpuAnswer && makeQueue ? makeQueue(gpuAnswer) : null;\n', '');
    next = sub(next, '    const warm = gpuAnswer?.warm?.();\n    if (warm !== undefined) await abortable(warm, signal);\n', '');
    next = sub(next, '      while (gpuReadPending) await abortable(gpuReadPending, signal);\n', '');
    next = sub(next, '      setTrials?.(gpu?.trials, gpu?.generation, gpu?.phoneRequired, !!gpuAnswer);\n', '');
    next = sub(next, "      const pending = typeof asked?.then === 'function' && makeQueue ? (gpu ??= makeQueue(() => null)).watch(asked) : asked;", '      const pending = asked;');
    next = sub(next, '      if (step.value?.gpu) { const answer = gpu ? gpu(step.value.gpu) : null; reply = step.value.later ? answer : await abortable(answer, signal); continue; }', '      if (step.value?.gpu) { reply = null; continue; }');
    next = subAll(next, ', undefined, makeQueue, setTrials', '');
    return sub(next, '    try { await deferRetirement(gpu?.end(), () => iterator.return?.()); } catch (reason) { if (!failed) throw reason; }', '    try { iterator.return?.(); } catch (reason) { if (!failed) throw reason; }');
  }
  if (path.endsWith('/call-scope.mjs')) {
    let next = sub(text, "import {abortReason, fault} from './fault.mjs';", "import {abortReason} from './fault.mjs';");
    next = sub(next, 'const retiring = new Set(), RETIREMENT_MS = 3000;\n', '');
    next = sub(next, 'function finishScopes() {\n  if (retiring.size) return;\n', 'function finishScopes() {\n');
    next = sub(next, 'export const inCall = () => calls > 0 || retiring.size > 0;', 'export const inCall = () => calls > 0;');
    next = sub(next, 'export const arenaLeased = () => !!arena || retiring.size > 0;', 'export const arenaLeased = () => !!arena;');
    next = sub(next, '  for (const held of retiring) if (held.failure) return Promise.reject(held.failure);\n  if (!arena && !retiring.size) return arena = {release: false};', '  if (!arena) return arena = {release: false};');
    next = sub(next, '  if (arena || retiring.size) return;', '  if (arena) return;');
    next = sub(next, '  owner.release = true;\n  if (retiring.size) return;\n', '');
    return sub(next, 'export function deferRetirement(pending, cleanup) {', 'export const deferRetirement = null; function _unusedDeferRetirement(pending, cleanup) {');
  }
  return text;
}

function foldUnsteppedJournal(path, text) {
  if (path.endsWith('/photo-unified-measure.mjs')) {
    let next = sub(text, "import {unifiedMeterJournalPairScore} from './unified-meter-journal.mjs';", 'const unifiedMeterJournalPairScore = null;');
    next = sub(next, "if (!journaling()) return yield* zoneCells(image, want, norms);", "if (true) return yield* zoneCells(image, want, norms);");
    next = sub(next, "if (!journaling()) {\n        const value = yield* unit('unified-look'", "if (true) {\n        const value = yield* unit('unified-look'");
    return sub(next, "const result = yield* unifiedMeterJournalPairScore({width, height, inputKey, options: {\n            ppd: 25.23, asymC0: 1, asymStrength: 0.45, bandRows: BAND_ROWS, keepMasks: false, wantCells,\n            ...(wantCells && poolTiles && {poolTiles}),\n            ...(!wantCells && want.twoQuality && poolTiles && {poolTiles}),\n            ...(want.norms?.weights && {fieldWeights: want.norms.weights}),\n          }}, rows, {signal});", 'const result = null;');
  }
  if (path.endsWith('/photo-whole-rebuild.mjs')) {
    let next = sub(text, "shrinkSharedKernels(); } stream = s2Stream(ref, width, height, nOut, resume, libjxl, cache, bnd, earlyMin); if (place) stream.restore(place);", "shrinkSharedKernels(); } stream = s2Stream(ref, width, height, nOut, resume, libjxl, cache, bnd, earlyMin);");
    next = sub(next, "return resume ? stream.save() : null;", "return null;");
    next = sub(next, "if (journaling() && streamsInJournal(image, want))", "if (false)");
    return sub(next, "if (journaling() && mapsInJournal(image, want)) return yield* mapSteps(image);", "");
  }
  if (path.endsWith('/unified-meter.mjs')) {
    let next = text;
    next = sub(next, "\n    save() {\n      alive();\n      const place = [];\n      for (let b = bottom; b <= hi; b++) for (const key of PLACE) place.push(levels[b][key] ?? 0);\n      return {version: 1, identity, arena: u8.slice(base, base + cursor), place: Int32Array.from(place), placedRows: placedRows?.slice() ?? null};\n    },", '');
    next = sub(next, "\n    restore(snapshot) {\n      alive();\n      validateSnapshot(snapshot);\n      const {arena, place} = snapshot;\n      u8.set(arena, base);\n      refReady = keepRef && i32[refReadyAt >> 2] === 1;\n      if (placedRows) placedRows.set(snapshot.placedRows);\n      let i = 0;\n      for (let b = bottom; b <= hi; b++) for (const key of PLACE) { if (levels[b][key] !== undefined) levels[b][key] = place[i]; i++; }\n    },", '');
    next = sub(next, "\n    validateSnapshot(snapshot) { alive(); return validateSnapshot(snapshot); },", '');
    return next;
  }
  if (path.endsWith('/photo-s2-stream.mjs')) {
    let next = text;
    next = sub(next, "\n    save() {\n      return scales.map(({w, have, ref, out, first, state, odd}, s) => {\n        // Only the rows the next band reads: from its first input row less AGAIN (made again into its rings), and the\n        // odd row the next scale pairs. The kernel's state alone, not its rings.\n        // Always copies: the stream writes its own held arrays in place (append).\n        const keep = Math.min(have, Math.max(0, Math.ceil((first + 4) / 4) * 4 - AGAIN), odd ?? Infinity), trim = held => {\n          const drop = Math.max(0, keep - held.y);\n          if (!held.rgba && !held.planes) return held;\n          const per = held.rgba ? w * 4 : w, cut = a => a.slice(drop * per, held.rows * per);\n          return held.rgba ? {y: held.y + drop, rows: held.rows - drop, rgba: cut(held.rgba)} : {y: held.y + drop, rows: held.rows - drop, planes: held.planes.map(cut)};\n        };\n        const places = state.map((st, k) => st && (st.states ? st : bandState(st.resident ? {scratch: residentScratch(arena, arena.places[s], st.output), sums: st.sums} : st, w)));\n        // A pair's second place takes the first's reference lines (scaleBandPair).\n        if (state[1]?.pair) places[1] = pairState(places[0], places[1], w);\n        return {have, ref: trim(ref), out: out.map(trim), first, state: places, odd};\n      });\n    },", '');
    next = sub(next, "\n    restore(saved) {\n      if (!Array.isArray(saved) || saved.length !== scales.length) throw fault('JXL_INTERNAL', 'photo-s2-stream:place');\n      saved.forEach(({have, ref, out, first, state, odd}, s) => Object.assign(scales[s], {have, ref, out: out.slice(), first, state: state.slice(), odd}));\n    },", '');
    return next;
  }
  if (path.endsWith('/s2-cells.mjs')) {
    let next = text;
    next = sub(next, "\n    save() { return held.map(({next, have, a, b}) => ({next, have, a, b: b && {y: b.y, rows: b.rows, ...(b.rgba ? {rgba: b.rgba} : {lin: b.lin})}})); },", '');
    next = sub(next, "\n    restore(saved) { saved.forEach((place, s) => Object.assign(held[s], place)); },", '');
    return next;
  }
  return text;
}

function foldRapierOnly(path, text) {
  if (path.endsWith('/v7/still.mjs')) {
    text = sub(text, "import {JPEG_SOURCE, jpegSource, chooseJpeg} from './jpeg-choice.mjs';",
      "import {JPEG_SOURCE} from './jpeg-choice-policy.mjs'; const jpegSource = null, chooseJpeg = null;");
    text = sub(text, "import {jpegPixels} from './jpeg-pixels.mjs';", 'const jpegPixels = undefined;');
    text = sub(text, "import {useWholeHelpers, warmWholeHelpers} from '../photo-look-meter.mjs';", 'const useWholeHelpers = null, warmWholeHelpers = null;');
    text = sub(text, "import {smallExactBeside, exactCandidate} from './exact-cap.mjs';", 'const smallExactBeside = null, exactCandidate = null;');
    text = sub(text, "import {coreSteps} from './instant.mjs';", 'const coreSteps = null;');
    text = sub(text, "import {createStillWholeLowReader as ordinaryStillReader, stillWholeLowPredictedFacts as predictedFacts, stillWholeLowRoute} from './still-whole-low.mjs';",
      "import {ordinaryStillReader, predictedFacts} from './ordinary-still-policy.mjs'; const stillWholeLowRoute = null;");
    text = sub(text, "import {lowPhotoSteps, lowPhotoRoute, encodeLowSplit, makeLowUpload, finishLowUpload, closeLowUpload, smoothPhoto, smoothDecides} from './low-photo.mjs';",
      'const lowPhotoSteps = null, lowPhotoRoute = null, encodeLowSplit = null, makeLowUpload = null, finishLowUpload = null, closeLowUpload = null, smoothPhoto = null, smoothDecides = null;');
    text = sub(text, "import {photoSplitBands, splitSteps, splitEnd, splitHasAlpha, splitRoute, encodeSplit, moveFloorStrips} from '../photo-split.mjs';",
      'const photoSplitBands = null, splitSteps = null, splitEnd = null, splitHasAlpha = null, splitRoute = null, encodeSplit = null, moveFloorStrips = null;');
    text = sub(text, "import {keptFloor, keptShown, keptLook, keptLookSteps, keptMetric, smallestShown, takesLowScreen, lowScreenPicture, takesSmallPhoto, lowSmallPhoto, takesAlphaPhoto, lowAlphaPhoto} from './kept-look.mjs';",
      "import {keptFloor, keptShown, keptLook, keptLookSteps, keptMetric, smallestShown} from './kept-look.mjs'; const takesLowScreen = null, lowScreenPicture = null, takesSmallPhoto = null, lowSmallPhoto = null, takesAlphaPhoto = null, lowAlphaPhoto = null;");
    text = sub(text, "import {pagePicture, pageFile, exactCodec, unletteredFile, letteredSteps, letteredFound, lettersRead, cutoutPage, lettersFound} from './page-route.mjs';",
      "import {pagePicture, pageFile, exactCodec, unletteredFile, letteredSteps, letteredFound, lettersFound} from './page-route.mjs'; const lettersRead = null, cutoutPage = null;");
    text = sub(text, "const wholeWas = useWholeHelpers(codec.effort < MEASURED_EFFORT && codec.quality < 100 && codec.qualityIntent !== undefined && target === undefined ? (helpers?.count ?? 0) : 0, helpers?.meterFile ?? null);", "const wholeWas = null;");
    text = sub(text, "finally { reader.destroy(); useWholeHelpers(wholeWas); }", "finally { reader.destroy(); }");
    text = sub(text, "await warmWholeHelpers((picture?.width ?? 0) * (picture?.height ?? 0));", "");
    text = sub(text, "if (!blob && !journal && !owned && !region && !fit && codec.effort >= 1 && codec.effort <= 3 &&", "if (false &&");
    text = sub(text, "(settled.effort <= 5 && cutoutPage(data, width, height) ? once({data}, async () => {", "(false ? once({data}, async () => {");
    text = sub(text, "const exact = await smallExactBeside(bytes, captured.input, settings.effort, exactCandidate(captured.input, runCaptureComplete,\n    effort => encodePicture(captured.input, exactCodec({...captured.codec, effort}), hooks, helpers, false), hooks));", "const exact = null;");
    text = sub(text, "if (!measuring) return takesLowScreen(picture, codec, hooks, intent) ? lowScreenPicture(picture, codec, hooks, helpers, intent, selected, run)\n    : takesSmallPhoto(picture, codec, hooks, intent) ? lowSmallPhoto(picture, codec, hooks, helpers, intent, selected, run)\n    : takesAlphaPhoto(picture, codec, hooks, intent) ? lowAlphaPhoto(picture, codec, hooks, helpers, intent, selected, run) : run(codec, hooks, selected);",
      "if (!measuring) return run(codec, hooks, selected);");
    text = sub(text, "  const eightBit = picture.data instanceof Uint8Array || picture.data instanceof Uint8ClampedArray;\n  const measuring = (codec.effort >= MEASURED_EFFORT || codec.effort >= STILL_MEASURED_EFFORT && eightBit) && codec.quality < 100 && intent !== undefined && !hooks.fit && !hooks.measureScreen;",
      "  const measuring = codec.effort >= MEASURED_EFFORT && codec.quality < 100 && intent !== undefined && !hooks.fit && !hooks.measureScreen;");
    text = sub(text, "  const small = (codec.effort === MEASURED_EFFORT || codec.effort === STILL_MEASURED_EFFORT) && width * height <= LOW_MEASURED_PIXELS;", "  const small = codec.effort === MEASURED_EFFORT && width * height <= LOW_MEASURED_PIXELS;");
    text = sub(text, "  const found5 = read && settings.effort === STILL_MEASURED_EFFORT && !target?.measured &&\n    !(Number.isFinite(settings.measuredScore) && settings.measuredScore >= settings.measuredFloor) ? letteredFound({data, width, height, ...source}, settings) : null;\n  const measured = !!target && (settings.effort >= MEASURED_EFFORT || target.measured === true) || !!found5;\n  const found = found5 ?? (read && measured ? letteredFound({data, width, height, ...source}, settings) : null);",
      "  const measured = !!target && settings.effort >= MEASURED_EFFORT;\n  const found = read && measured ? letteredFound({data, width, height, ...source}, settings) : null;");
    text = sub(text, "    const ownDeep = landed && settings.effort === STILL_MEASURED_EFFORT ? {...DEEP, limit: landed.bytes.length + 1} : DEEP;\n    const own = yield* spannedSteps(effortJob(data, width, height, {...settings, quality: 100, effort: 5}, false, undefined, undefined, undefined, ownDeep, HDR), 0.85, 1, true);\n    if (!landed || own && own.length <= landed.bytes.length) { selected?.({kept: 'pixels', measurements: []}); return own; }",
      "    const own = yield* spannedSteps(effortJob(data, width, height, {...settings, quality: 100, effort: 5}, false, undefined, undefined, undefined, DEEP, HDR), 0.85, 1, true);\n    if (!landed || own.length <= landed.bytes.length) { selected?.({kept: 'pixels', measurements: []}); return own; }");
    text = sub(text,
      "  const lowRoute = !measured ? await stillWholeLowRoute({data, width, height, ...source}, settings, {intent, target, read, lossy, hooks, selected,\n    exact: () => settings.effort === 1 ? coreSteps(data, width, height, exactCodec(settings), HDR)\n      : effortJob(data, width, height, exactCodec(settings), false, undefined, undefined, undefined, DEEP, HDR)}) : null;",
      "  const lowRoute = null;\n  const unmeasuredLettered = !measured && read ? letteredSteps({data, width, height, ...source}, settings, intent, () => effortJob(data, width, height, exactCodec(settings), false, undefined, undefined, undefined, DEEP, HDR), selected) : null;");
    text = sub(text, "})() : lowRoute?.lettered ?? null;", "})() : unmeasuredLettered;");
    text = sub(text,
      "  const coded = lettered ?? low ?? (settings.effort === 1 ? coreSteps(data, width, height, settings, selected ? {...HDR, report: selected} : HDR)\n    : effortJob(data, width, height, settings, !!gpu, undefined, lossy && settings.effort >= 8 ? searchV6 : undefined,\n        lossy && settings.effort >= 6 ? photoAnsSteps : undefined, DEEP, selected ? {...HDR, report: selected} : HDR));\n  const baseSteps = lowRoute ? lowRoute.wrap(coded) : coded;",
      "  const coded = lettered ?? low ?? effortJob(data, width, height, settings, !!gpu, undefined, lossy && settings.effort >= 8 ? searchV6 : undefined,\n        lossy && settings.effort >= 6 ? photoAnsSteps : undefined, DEEP, selected ? {...HDR, report: selected} : HDR);\n  let baseSteps = coded;\n  if (!measured && !lettered && lossy && !target && await journaled(hooks.journal, 'text-floor', () => textFloorEligible(data, width, height, settings, settledFacts.get(data))))\n    baseSteps = textFloorSteps(baseSteps, data, width, height, settings.colorSpace);");
  }
  if (path.endsWith('/v7/full-entry.mjs')) {
    let next = sub(text, "import {jpegPixels} from './jpeg-pixels.mjs';", 'const jpegPixels = undefined;');
    return sub(next, "import {serveMeter} from '../photo-look-strip-serve.mjs';", 'const serveMeter = null;');
  }
  if (path.endsWith('/v7/low-photo.mjs')) {
    let next = sub(text, "import {lowPhotoPictureSteps, lowOtherPhotoSteps} from '../photo-low.mjs';", 'const lowPhotoPictureSteps = null, lowOtherPhotoSteps = null;');
    next = sub(next, "export {encodeLowSplit, makeLowUpload, finishLowUpload, closeLowUpload} from '../photo-low.mjs';", 'export const encodeLowSplit = null, makeLowUpload = null, finishLowUpload = null, closeLowUpload = null;');
    text = sub(next, "export function lowPhotoSteps(", "export const lowPhotoSteps = null; function _unusedLowPhotoSteps(");
  }
  if (path.endsWith('/v7/band-recode.mjs')) {
    let next = sub(text, "import {lowPhotoSteps} from './low-photo.mjs';", 'const lowPhotoSteps = null;');
    return sub(next, "const low = lowPhotoSteps(data, width, height, options);", "const low = null;");
  }
  if (path.endsWith('/v7/capture-complete-run.mjs')) {
    let next = sub(text, "import {stillWholeLowCaptureSteps, prepareStillWholeLow} from './still-whole-low.mjs';", 'const stillWholeLowCaptureSteps = null, prepareStillWholeLow = null;');
    return sub(next, "wholeLow: stillWholeLowCaptureSteps, prepareWholeLow: prepareStillWholeLow", "enableWholeLow: false, wholeLow: null, prepareWholeLow: null");
  }
  if (path.endsWith('/v7/run-capture-photo.mjs')) {
    let next = sub(text, "import {stillWholeLowCaptureSteps, prepareStillWholeLow} from './still-whole-low.mjs';", 'const stillWholeLowCaptureSteps = null, prepareStillWholeLow = null;');
    next = sub(next, "const wholeLow = backend.wholeLow ?? stillWholeLowCaptureSteps;", "const wholeLow = null;");
    next = sub(next, "const prepLow = backend.prepareWholeLow ?? prepareStillWholeLow;", "const prepLow = null;");
    text = sub(next, "    if (asked < MEASURED_EFFORT)\n      return runCaptureUsing(input, options, hooks, coding, photo);\n", '');
  }
  if (path.endsWith('/v7/still-photo-target.mjs')) {
    let next = sub(text, "import {stillWholeLowTargetSteps, LOW_MEASURED_PIXELS} from './still-whole-low.mjs';", 'const stillWholeLowTargetSteps = null, LOW_MEASURED_PIXELS = 400000;');
    next = sub(next, "import {wholePhotoSteps, planGate, lowPlanPictureSteps} from '../photo-whole-search.mjs';", "import {wholePhotoSteps} from '../photo-whole-search.mjs'; const planGate = null, lowPlanPictureSteps = null;");
    next = sub(next, "const markMeasured = steps => (steps && (steps.measured = true), steps);", "const markMeasured = steps => steps;");
    next = sub(next, "const low = settings.effort < STILL_MEASURED_EFFORT;", "const low = false;");
    next = sub(next, "if (low) return stillWholeLowTargetSteps(data, width, height, settings, {intent, signal, selected, lexer, onLexerEvaluated, fit});", "");
    next = sub(next, "    readingIntent: intent, firstEffort: Math.min(settings.effort, MEASURED_EFFORT), _measureFive: true,", "    readingIntent: intent, firstEffort: MEASURED_EFFORT,");
    text = sub(next, "&& unifiedWholeRange(width, height, {...settings, readingIntent: intent, alpha, fit, _measureFive: true});", "&& unifiedWholeRange(width, height, {...settings, readingIntent: intent, alpha, fit});");
  }
  if (path.endsWith('/v7/still-whole-low.mjs')) {
    text = sub(text, "import {windowsReady} from './ordinary-still-window.mjs';", 'const windowsReady = null;');
    text = sub(text, 'export const createStillWholeLowReader = options => ordinaryStillReader({...options, measuringEffort: STILL_MEASURED_EFFORT});', 'export const createStillWholeLowReader = options => ordinaryStillReader(options);');
  }
  if (path.endsWith('/photo-unified-options.mjs')) {
    text = sub(text, '  options.effort >= (options._measureFive ? 5 : 6) &&', '  options.effort >= 6 &&');
  }
  if (path.endsWith('/v7/capture-photo-ladder.mjs')) {
    text = sub(text, "import {stillWholeLowLexer} from './still-whole-low.mjs';",
      process.env.JXL_TEACH !== '1'
        ? 'const stillWholeLowLexer = null;'
        : "const stillWholeLowLexer = (effort, makeLexer, onLexerEvaluated) => { if (!(effort >= 4 && effort <= 6) || !makeLexer) return null; const base = typeof makeLexer === 'function' ? makeLexer() : makeLexer; return !base || !onLexerEvaluated ? base : {...base, ...(base.lfGroup && {lfGroup: (rgba, w, h, intent, cb = onLexerEvaluated) => base.lfGroup(rgba, w, h, intent, cb)}), ...(base.plan && {plan: (rgba, w, h, q, intent, asked = effort, cb = onLexerEvaluated) => base.plan(rgba, w, h, q, intent, asked, cb)})}; };");
    text = sub(text, '    const wholeLexer = asked === 6 && policy.lexer ? stillWholeLowLexer(asked, policy.lexer, id => { ladderLexer?.(id); }) : null;\n    const wholePhotoRoute = {effort: asked, complete: false, ...(wholeLexer && !wholeLexer.seed && {lexer: wholeLexer})};',
      '    const wholePhotoRoute = {effort: asked, complete: false};');
    if (process.env.JXL_TEACH !== '1') {
      text = sub(text, "    const lexer = ((typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true) && regionLexer()) && asked <= 6 && policy.lexer ? stillWholeLowLexer(asked, policy.lexer, id => { ladderLexer?.(id); }) : null;",
        '    const lexer = null;');
    }
  }
  if (path.endsWith('/v7/capture-photo-runner.mjs')) {
    let next = sub(text, "import {windowsReady} from './ordinary-still-window.mjs';", 'const windowsReady = null;');
    next = sub(next, "import {lowPhotoSteps, lowPhotoRoute} from './low-photo.mjs';", 'const lowPhotoSteps = null, lowPhotoRoute = null;');
    next = sub(next, "import {ordinaryStillReader, predictedFacts} from './ordinary-still-policy.mjs';", 'const ordinaryStillReader = null, predictedFacts = null;');
    next = sub(next, "export function* lowWholeCaptureSteps(", "export const lowWholeCaptureSteps = null; function* _unusedLowWholeCaptureSteps(");
    text = sub(next, "if (runPhoto && effort >= MEASURED_EFFORT) return runPhoto({input, options, hooks, coding, photo, exact});",
      "if (true) return runPhoto({input, options, hooks, coding, photo, exact});");
  }
  if (path.endsWith('/v7/native-still-prediction.mjs')) {
    text = sub(text, "export const alphaStillQuality = (typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) ? null : function alphaStillQuality(intent, facts, opaque = null) {", "export const alphaStillQuality = null; function _unusedAlphaStillQuality(intent, facts, opaque = null) {");
  }
  if (path.endsWith('/v7/ordinary-still-policy.mjs')) {
    let next = sub(text, "import {needsStillWindow, needsWideWindow, ownedStillWindow, ordinaryStillWindow, ordinaryStillWindowNow, earlierStillWindow, stillFloor, stillFloorSync,\n  windowsReady, releaseWindows, windowsNow, stillWindowNow, retainedStillWindow, stillFloorNow, releaseSharedWindowState} from './ordinary-still-window.mjs';",
      "import {needsStillWindow, ownedStillWindow, ordinaryStillWindow, ordinaryStillWindowNow, windowsReady, releaseWindows, windowsNow, stillWindowNow, retainedStillWindow, releaseSharedWindowState} from './ordinary-still-window.mjs'; const needsWideWindow = null, earlierStillWindow = null, stillFloor = null, stillFloorSync = null, stillFloorNow = null;");
    next = sub(next, "export function ordinaryStillDecision(intent, picture, {exactAllowed = true, facts: suppliedFacts, effort, filteredStill = false, wide = false, stated = false, fifthStart = false, jpeg, shared: sharedLow = true, measuringEffort = MEASURED_EFFORT} = {}) {",
      "export function ordinaryStillDecision(intent, picture, {exactAllowed = true, facts: suppliedFacts, effort, filteredStill = false, wide = false, fifthStart = false, jpeg, shared: sharedLow = true} = {}) { const stated = false, measuringEffort = MEASURED_EFFORT;");
    next = sub(next, "    if (effort >= measuringEffort) return {quality: intent * 100, route: 'photo', facts};",
      "    if (true) return {quality: intent * 100, route: 'photo', facts};");
    next = sub(next, "  if (landsModel(effort, intent) &&", "  if (false &&");
    next = sub(next, "  const floorOf = (intent, picture, decision, signal, effort, sharedState = null) => laterAsked ? deferred(intent, picture, decision) : stillFloorNow(intent, picture, decision, signal, effort, sharedState);",
      "  const floorOf = (intent, picture, decision) => laterAsked ? deferred(intent, picture, decision) : decision;");
    next = sub(next, "  const floorNow = (intent, picture, effort, decision) => {",
      "  const floorNow = (intent, picture, _effort, decision) => laterAsked ? deferred(intent, picture, decision) : decision; const _unusedFloorNow = (intent, picture, effort, decision) => {");
    next = sub(next, "    if (native.floor) {\n      const fe = !S2_LOOK && codec.effort < 3 && native.floor?.facts && sharesLowPicture(codec.qualityIntent, native.floor.facts, codec.effort, {filteredStill: true, wide: false}) ? 3 : codec.effort;\n      decision = await stillFloor(codec.qualityIntent, ownedPicture, native.floor, options?.signal, fe);\n    }\n    else {",
      "    if (true) {");
    next = sub(next, "  const statedNative = (typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) ? null : async (codec, view, facts, jpeg) => {",
      "  const statedNative = async (codec, view, facts, jpeg) => nativeRead(codec.qualityIntent, view, {effort: codec.effort, jpeg, facts}); const _unusedStatedNative = async (codec, view, facts, jpeg) => {");
    next = sub(next, "      const now = nativeRead(codec.qualityIntent, view, {effort: codec.effort, jpeg, facts, stated: true});",
      "      const now = nativeRead(codec.qualityIntent, view, {effort: codec.effort, jpeg, facts});");
    next = sub(next, "const decision = codec.effort < measuringEffort ? reader.read(codec, picture, {...capabilities, exactAllowed: true}) : null;",
      "const decision = null;");
    next = sub(next, "        if (filteredStill && codec.qualityIntent > 0.92 + 1e-9 && codec.effort < measuringEffort) {",
      "        if (false) {");
    next = sub(next, "        let decision = ordinaryStillDecision(codec.qualityIntent, ownedPicture, {effort: codec.effort, filteredStill, wide: true, jpeg, measuringEffort});",
      "        let decision = ordinaryStillDecision(codec.qualityIntent, ownedPicture, {effort: codec.effort, filteredStill, wide: true, jpeg});");
    next = sub(next, "        if (filteredStill && codec.effort >= measuringEffort) return decision ? coding(codec, decision) : number(codec);",
      "        if (filteredStill) return decision ? coding(codec, decision) : number(codec);");
    next = sub(next, "        if (decision && filteredStill && needsWideWindow(decision, codec.effort)) {",
      "        if (false) {");
    next = sub(next, "          : ordinaryStillDecision(codec.qualityIntent, ownedPicture, {effort: codec.effort, filteredStill: true, jpeg, facts, measuringEffort}));",
      "          : ordinaryStillDecision(codec.qualityIntent, ownedPicture, {effort: codec.effort, filteredStill: true, jpeg, facts}));");
    next = sub(next, "    async floor(codec, picture, decision) {",
      "    async floor(codec, picture, decision) { if (true) return coding(codec, decision);");
    next = sub(next, "import {nativeStillPrediction, filteredStillQuality, alphaStillQuality, ALPHA_OPAQUE, NATIVE_STILL_CALIBRATION, usesCoeffLookLanding} from './native-still-prediction.mjs';",
      "import {nativeStillPrediction, filteredStillQuality, NATIVE_STILL_CALIBRATION, usesCoeffLookLanding} from './native-still-prediction.mjs'; const alphaStillQuality = null, ALPHA_OPAQUE = null;");
    next = sub(next, ',\n      ...(decision.measuredScore !== undefined && {measuredScore: decision.measuredScore, measuredFloor: decision.measuredFloor})', '');
    text = sub(next, "export function predictedFacts(codec) {",
      "export function predictedFacts(codec) { if (true) return null;");
  }
  if (path.endsWith('/v7/lettered-landed.mjs')) {
    let next = sub(text, '  const first = Math.min(6, codec.effort), passes = Math.max(1, codec.effort - first + 1);', '  const first = 6, passes = codec.effort - 5;');
    next = sub(next, '      quality, colorSpace: \'srgb\', placement: basePlacement, effort, photoBlockEffort: effort < 6 ? 4 : effort,',
      '      quality, colorSpace: \'srgb\', placement: basePlacement, effort, photoBlockEffort: effort,');
    return sub(next, '      const maxProbes = codec.effort < 6 ? 4 : PROBES;', '      const maxProbes = PROBES;');
  }
  if (path.endsWith('/v7/preparation-fit.mjs')) {
    return sub(text, "import {JPEG_SOURCE, jpegSource, chooseJpeg} from './jpeg-choice.mjs';",
      "import {JPEG_SOURCE} from './jpeg-choice-policy.mjs'; const jpegSource = null, chooseJpeg = null;");
  }
  if (path.endsWith('/v7/preparation-variants.mjs')) {
    return sub(text, "import {JPEG_SOURCE, jpegSource, readJpegSource, chooseJpeg} from './jpeg-choice.mjs';",
      "import {JPEG_SOURCE} from './jpeg-choice-policy.mjs'; const jpegSource = null, readJpegSource = null, chooseJpeg = null;");
  }
  if (path.endsWith('/v7/still.mjs')) {
    let next = sub(text, "import {isFastLosslessPhoto, encodeFastLossless} from '../fast-lossless.mjs';", 'const isFastLosslessPhoto = null, encodeFastLossless = null;');
    next = sub(next, "import {scoreTarget} from './score-target.mjs';", 'const scoreTarget = null;');
    next = sub(next, "import {journalPNG} from './journal-png.mjs';", 'const journalPNG = null;');
    next = sub(next, "import {verbSteps, STEPS, journalPixels} from './verb-steps.mjs';", 'const verbSteps = null, STEPS = null, journalPixels = null;');
    next = sub(next, "import {takeFirstRegion, orderRegion, admitRegion} from './first-region.mjs';", 'const takeFirstRegion = null, orderRegion = null, admitRegion = null;');
    next = sub(next, "import {isTexture, readTexture} from './texture.mjs';", "import {isTexture} from './texture.mjs'; const readTexture = null;");
    next = sub(next, "import {lowIntentFacts, knownIntentFacts, settledFacts, lowIntentEligible, LOW_INTENT_CALIBRATION} from './low-intent-quality.mjs';",
      "import {lowIntentFacts, settledFacts, lowIntentEligible, LOW_INTENT_CALIBRATION} from './low-intent-quality.mjs'; const knownIntentFacts = null;");
    text = sub(next, "import {isRowSource, admitRows, readBand} from './rows.mjs';", "import {isRowSource} from './rows.mjs'; const admitRows = null, readBand = null;");
  }
  if (path.endsWith('/v7/instant.mjs')) {
    return sub(text, "import {FAST_LOSSLESS_MIN_PIXELS, encodeFastLossless} from '../fast-lossless.mjs';", 'const FAST_LOSSLESS_MIN_PIXELS = Infinity, encodeFastLossless = null;');
  }
  if (path.endsWith('/v7/preparation.mjs')) {
    return sub(text, "import {readTexture} from './texture.mjs';", 'const readTexture = undefined;');
  }
  if (path.endsWith('/v7/full-browser.mjs')) {
    let next = sub(text, "import {readTexture} from './texture.mjs';", 'const readTexture = undefined;');
    return sub(next, "import {surfaceCall, variantsResult, admitEncodeDoor, admitFitDoor, admitVariantsDoor, admitEncodePlain, jpegSourceKeys} from './door-session.mjs';",
      "import {surfaceCall, variantsResult, admitEncodeDoor, admitFitDoor, admitVariantsDoor, admitEncodePlain} from './door-session.mjs'; const jpegSourceKeys = null;");
  }
  if (path.endsWith('/v7/door-session.mjs')) {
    return sub(text, "if (rules.noRows) throw fail('JXL_UNSUPPORTED', 'row source: use ' + FULL_MODULE_WORDS);",
      "throw fail('JXL_UNSUPPORTED', 'row source: use ' + FULL_MODULE_WORDS);");
  }
  if (path.endsWith('/v7/low-photo.mjs')) {
    text = sub(text, 'export function lowPhotoRoute(data, width, height, options, facts = null) {', 'export function lowPhotoRoute() { return null; } function _unusedLowPhotoRoute(data, width, height, options, facts = null) {');
  }
  if (path.endsWith('/capture-trees.mjs')) {
    text = sub(text, '  if (!options?.device) return learnSampleSync(quantized, symbolSets, candidates, population, options);', '  if (true) return learnSampleSync(quantized, symbolSets, candidates, population, options);');
    text = sub(text, '  if (!grown.st?.device) return growSync(grown, splits);\n  return drive(growSteps(grown, splits));', '  return growSync(grown, splits);');
    text = sub(text, '  if (!options?.device) return learnSampledSync(plane, w, h, options, answer, entry);', '  if (true) return learnSampledSync(plane, w, h, options, answer, entry);');
    text = sub(text, '  if (raw?.device) return drive(treeSteps(plane, w, h, raw, answer, entry, prefixEntry));\n', '');
    text = sub(text, '  if (options?.device) return drive(learnedModelSteps(plane, w, h, answer, options, references));\n', '');
    text = sub(text, "export function* learnedModelSteps(plane, w, h, answer = null, options = undefined, references = []) {\n  if (!options?.device) return learnedModelSync(plane, w, h, answer, options, references);", "export const learnedModelSteps = null; function* _unusedLearnedModelSteps(plane, w, h, answer = null, options = undefined, references = []) {\n  if (!options?.device) return learnedModelSync(plane, w, h, answer, options, references);");
    text = sub(text, 'export function sampleTreePrice(plane, w, h, options = {}, answer = null, references = []) {', 'export const sampleTreePrice = null; function _unusedSampleTreePrice(plane, w, h, options = {}, answer = null, references = []) {');
    text = subAll(text, 'journaling()', 'false');
  }
  if (path.endsWith('/lossless.mjs')) {
    text = subAll(text, 'journaling()', 'false');
  }
  if (path.endsWith('/photo-whole-search.mjs')) {
    text = subAll(text, 'journaling()', 'false');
    text = sub(text, "import {progressiveWritten} from './progressive-mode.mjs';", 'const progressiveWritten = () => null;');
    text = sub(text, 'function* follow(targetBytes, curve, minQuality, maxQuality) {', 'const follow = null; function* _unusedFollow(targetBytes, curve, minQuality, maxQuality) {');
    text = sub(text, "export const fitFinalWriter = (typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) ? null : (writerEffort, asked) => asked === 7 && writerEffort < 7 ? 7 : null;", 'export const fitFinalWriter = null;');
    text = sub(text, "export const fitLayoutLevels = (typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) ? null : (effort, asked) => asked === 7 ? [[7, undefined]]\n  : [[6, [4]], [7, undefined]].filter(([level]) => effort >= level);", 'export const fitLayoutLevels = null;');
    text = sub(text, "export const curveBytes = (typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) ? null : function curveBytes(", 'export const curveBytes = null; function _unusedCurveBytes(');
    text = sub(text, "export const lowPlanPictureSteps = ((typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) && !(typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true)) ? null : function* (", 'export const lowPlanPictureSteps = null; function* _unusedLowPlanPictureSteps(');
    text = sub(text, 'measureOutput = null, imageMeasure = null,', 'imageMeasure = null,');
    text = sub(text, 'const _sharedNine =', 'const measureOutput = null, _sharedNine =');
    text = sub(text, ', _unifiedLook = false, _measureFive = false, _pictureBand: pictureBand = false}) {', ', _unifiedLook = false, _pictureBand: pictureBand = false}) {');
    text = sub(text, '  const measuredCall = effort >= MEASURED_EFFORT || _measureFive && effort >= STILL_MEASURED_EFFORT;', '  const measuredCall = effort >= MEASURED_EFFORT;');
    text = sub(text, "    const isFive = !(typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) && !(typeof __RAPIER_JXL_RAPIER__ !== 'undefined' && __RAPIER_JXL_RAPIER__ === true) && asked === STILL_MEASURED_EFFORT;", '    const isFive = false;');
    text = sub(text, ' && !(isFive && lexer?.seed && (alpha || width * height > 400000))) {', ') {');
    text = sub(text, '      const prepared = prepareV6(data, width, height, color, {}, {banded: true, upload, smallest: wantSmallest, effort: isFive ? 6 : asked, fine: readingIntent > 0.93 + 1e-9, highQ: upload ? highQMode(readingIntent, data, width, height) : 0});', '      const prepared = prepareV6(data, width, height, color, {}, {banded: true, upload, smallest: wantSmallest, effort: asked, fine: readingIntent > 0.93 + 1e-9, highQ: upload ? highQMode(readingIntent, data, width, height) : 0});');
    text = sub(text, '        const seedOrders = planFirst && !(isFive && alpha);\n        const write = lowDesigns ? (false ? writeImageSteps(m, effort, undefined, lowDesigns) : spannedSteps(writeImageSteps(m, effort, undefined, lowDesigns)))\n          : compare && !seedOrders ? spannedSteps(writeImageSteps(m, effort, undefined, undefined, raisedPlanLf()))', '        const seedOrders = planFirst;\n        const write = compare && !seedOrders ? spannedSteps(writeImageSteps(m, effort, undefined, undefined, raisedPlanLf()))');
    text = sub(text, '        const wEff = isFive ? 5 : Math.max(6, asked);', '        const wEff = Math.max(6, asked);');
    text = sub(text, 'const alphaFive = isFive && alpha;', 'const alphaFive = false;');
    text = sub(text, "          const e5Designs = alphaFive ? (cur.q >= 90 ? ['standard:0', 'dcBuckets:wanted'] : ['standard:0']) : undefined;\n          const file = yield* writeImage(cur.img, isFive ? 5 : 6, false, Infinity, e5Designs);", '          const file = yield* writeImage(cur.img, 6);');
    text = sub(text, "              hit = yield* timedSteps('land-probes', landSix(lexAt, start6, isFive ? 2 : 3));", "              hit = yield* timedSteps('land-probes', landSix(lexAt, start6, 3));");
    text = sub(text, '          const shaped = yield* shapes(q6, cOpts, isFive);', '          const shaped = yield* shapes(q6, cOpts);');
    text = sub(text, '        if (isFive && smallPictures() && singleGroup(width, height) && !subSixPicture(width, height) && !alpha && smooth && readingIntent >= 0.75 - 1e-9 && hit) {', '        if (false) {');
    text = sub(text, '        if (planFirst && ownFloor && (!kept.length || !(isFive && alpha) && hit && hit.q > quality + 0.04)) yield* ownFloor();', '        if (planFirst && ownFloor && (!kept.length || hit && hit.q > quality + 0.04)) yield* ownFloor();');
    text = sub(text, '        if (isFive || lexed?.layout &&', '        if (lexed?.layout &&');
    text = sub(text, '  const sourceSteps = function* (quality) {', '  const sourceSteps = null; const _unusedSourceSteps = function* (quality) {');
    text = sub(text, '    sourceSteps,\n', '');
    if (process.env.JXL_TEACH !== '1') {
      text = sub(text, "import {octileQf, octileField, withOctileField} from './photo-octile-field.mjs';", 'const octileQf = null, octileField = null, withOctileField = null;');
      text = sub(text, "  const maskExperiment = !(typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) && !measureOutput && asked >= 6 && asked <= 9 && maskChroma();", '  const maskExperiment = false;');
      text = sub(text, "  const octileExperiment = !(typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) && !measureOutput && asked >= 6 && asked <= 9 && octileQf();", '  const octileExperiment = false;');
    }
  }
  if (path.endsWith('/photo-split.mjs')) {
    text = subAll(text, 'journaling()', 'false');
    text = sub(text, "if (typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true) onCallEnd(() => { floorStrips = new WeakMap(); }, () => { floorStrips = new WeakMap(); });\n", '');
    text = sub(text, "export const photoSplitBands = (typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) ? null : function photoSplitBands(", 'export const photoSplitBands = null; function _unusedPhotoSplitBands(');
    text = sub(text, "export const splitSteps = (typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) ? null : function* splitSteps(", 'export const splitSteps = null; function* _unusedSplitSteps(');
    text = sub(text, "export const splitCandidates = (typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) ? null : function* splitCandidates(", 'export const splitCandidates = null; function* _unusedSplitCandidates(');
    text = sub(text, "export const packFloorStrip = (typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) ? null : function packFloorStrip(", 'export const packFloorStrip = null; function _unusedPackFloorStrip(');
    text = sub(text, 'export function saveFloorStrips(data, entry) { if (data && typeof data === \'object\') floorStrips.set(data, entry); }', 'export const saveFloorStrips = null;');
    text = sub(text, 'export function clearFloorStrips(data) { if (data && typeof data === \'object\') floorStrips.delete(data); else floorStrips = new WeakMap(); }', 'export const clearFloorStrips = null;');
    text = sub(text, 'export function moveFloorStrips(from, to) { const e = from && floorStrips.get(from); if (e && to && from !== to) { floorStrips.delete(from); floorStrips.set(to, e); } }', 'export const moveFloorStrips = () => {};');
    text = sub(text, '  if (gaborish && !image && !split.highQ && !split.color && !split.screen && !smallPicture(width, height)) {', '  if (false) {');
    text = sub(text, '    if (gaborish && !highQ && !color && !screen && !smallPicture(width, height)) {', '    if (false) {');
    text = sub(text, '  const basePicture = message.full && !message.upload ? {...v6, ...GABORISH} : uploadBandPicture(!!message.uploadFlat, grainOf(message.grain), quality);', '  const basePicture = uploadBandPicture(!!message.uploadFlat, grainOf(message.grain), quality);');
    text = sub(text, 'lumaDc: message.full ? Int32Array.from(dc[1]) : null', 'lumaDc: null');
    text = sub(text, 'const splitBuckets = (band, contexts) => {\n  if (!band.lumaDc || !contexts.thresholds.length) return {lumaBuckets: null, lumaW: 0};', 'const splitBuckets = () => {\n  if (true) return {lumaBuckets: null, lumaW: 0};');
    text = sub(text, '  const contexts = splitContexts(message.contexts), ladder = !!message.contexts;', '  const contexts = splitContexts(null), ladder = false;');
    text = sub(text, '  const {key, frame} = message, band = held.get(key), model = frame ? frame.coding : message.model, sections = [], transfer = [];', '  const {key} = message, frame = null, band = held.get(key), model = message.model, sections = [], transfer = [];');
    text = sub(text, '  if (!band.tokens) {', '  if (false) {');
    text = sub(text, "export const encodeSplitCandidates = (typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) ? null : function encodeSplitCandidates(", 'export const encodeSplitCandidates = null; function _unusedEncodeSplitCandidates(');
  }
  if (path.endsWith('/effort-job.mjs')) {
    text = subAll(text, 'journaling()', 'false');
  }
  if (path.endsWith('/capture-codec.mjs')) {
    text = subAll(text, 'journaling()', 'false');
    text = sub(text, "const isRows = source => source !== null && typeof source === 'object' && typeof source.rows === 'function';", 'const isRows = () => false;');
    text = subAll(text, 'isRows(pixels)', 'false');
    text = subAll(text, 'isRows(source)', 'false');
    text = subAll(text, 'isRows(data)', 'false');
    text = sub(text, 'const rowFactsOf = new WeakMap();', 'const rowFactsOf = /* @__PURE__ */ new WeakMap();');
    text = sub(text, 'export function captureRowFacts(width, height) {', 'export const captureRowFacts = null; function _unusedCaptureRowFacts(width, height) {');
    text = sub(text, '  const {maxError} = coding,', '  const maxError = 0,');
    text = sub(text, '  const step = 2 * maxError + 1, words = shape.colour === 3 ? pixelKeys(rgba) : null;', '  const step = 1, words = shape.colour === 3 ? pixelKeys(rgba) : null;');
    text = sub(text, '  } else { if (!fastSmooth) predictSmooth(plane, w, h, values, contexts, step); tree = smoothTree(leaves, step); classes = 16; }', '  } else { tree = smoothTree(leaves, 1); classes = 16; }');
    text = sub(text, '  if (step > 1) coding.stepped = true;\n', '');
    text = subAll(text, 'coding.maxError === 0', 'true');
    text = subAll(text, 'coding.maxError !== 0', 'false');
    text = subAll(text, 'coding.maxError > 0', 'false');
    text = subAll(text, 'options.maxError === 0', 'true');
    text = subAll(text, 'maxError === 0', 'true');
    text = sub(text, '      if (exactToo && candidate.stepped) {', '      if (false) {');
  }
  if (path.endsWith('/jpeg-kernels.mjs')) {
    text = sub(text, "...((!(typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) && !(typeof __RAPIER_JXL_UPLOAD__ !== 'undefined' && __RAPIER_JXL_UPLOAD__ === true) && (typeof __RAPIER_JXL_RECOMPRESS__ === 'undefined' || __RAPIER_JXL_RECOMPRESS__ === true)) ? {", '...(false ? {');
    text = sub(text, '    const scanSlots = scan => {', '    const scanSlots = null; const _unusedScanSlots = scan => {');
  }
  if (path.endsWith('/icc-write.mjs')) {
    text = sub(text, 'export function fastICC(profile) {', 'export const fastICC = null; function _unusedFastICC(profile) {');
  }
  if (path.endsWith('/v7/input-native.mjs')) {
    text = sub(text, 'export function jpegDimensions(input, maxPixels, maxDimension) {', 'export const jpegDimensions = null; function _unusedJpegDimensions(input, maxPixels, maxDimension) {');
    text = sub(text, 'export async function jpegBlobDimensions(blob, maxPixels, signal, maxDimension) {', 'export const jpegBlobDimensions = null; async function _unusedJpegBlobDimensions(blob, maxPixels, signal, maxDimension) {');
    text = sub(text, "export const jpegInfo = ((typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__ === true) || (typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) || (typeof __RAPIER_JXL_RAPIER__ !== 'undefined' && __RAPIER_JXL_RAPIER__ === true)) ? null : function jpegInfo(", 'export const jpegInfo = null; function _unusedJpegInfo(');
    text = sub(text, "export const jpegBlobInfo = ((typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__ === true) || (typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) || (typeof __RAPIER_JXL_RAPIER__ !== 'undefined' && __RAPIER_JXL_RAPIER__ === true)) ? null : (blob, maxPixels, signal) => scanJpegBlob(blob, signal, frameScan(blob.size, maxPixels));", 'export const jpegBlobInfo = null;');
    text = sub(text, 'export async function admitJpeg(blob, maxPixels, signal) {', 'export const admitJpeg = null; async function _unusedAdmitJpeg(blob, maxPixels, signal) {');
  }
  if (path.endsWith('/parallel-serve.mjs')) {
    text = sub(text, "const LF_CODERS = [...Array.from({length: 10}, (_, e) => e ? lfCoderFor(e) : null), fixedLfCoder, quickOrFixedLfCoder, lfCoder('jpegBroad'), monotonicLfCoderFor(8), jpegBroadOrFastLfCoder, richLfCoder, monotonicLfCoderFor(9), (typeof __RAPIER_JXL_EFFORT_TEN__ === 'undefined' || __RAPIER_JXL_EFFORT_TEN__ === true) ? monotonicLfCoderFor(10) : null];", 'const LF_CODERS = [...Array.from({length: 10}, (_, e) => e ? lfCoderFor(e) : null), null, null, null, monotonicLfCoderFor(8), null, richLfCoder, monotonicLfCoderFor(9), null];');
  }
  if (path.endsWith('/vardct.mjs')) {
    text = sub(text, '  const {width, height, components, alpha, auxiliary, xyb, strategyData, splineBits, useDCFrame, authoredOrderPasses} = jpeg, grey = components.length === 1;', '  const {width, height, components, alpha, auxiliary, xyb, strategyData, authoredOrderPasses} = jpeg, splineBits = null, useDCFrame = false, grey = components.length === 1;');
    text = subAll(text, 'journaling()', 'false');
    text = subAll(text, 'counting.dcThresholds', 'false');
    text = sub(text, "  const standard = jpeg.jpegReconstruction ? [] : ['standard'];", "  const standard = ['standard'];");
    text = sub(text, ', ...(contexts.dcThresholds && {dcThresholds: contexts.dcThresholds})', '');
    text = sub(text, '    const state = () => ({counts: counts.map(tokenCountsData), blockCounts});', '    const state = null;');
    text = sub(text, '    const restore = () => {\n      if (!answered) return;\n      answered.counts.forEach((saved, p) => { counts[p] = tokenCountsFrom(saved); });\n      answered.blockCounts.forEach((from, c) => from && blockCounts[c].set(from));\n      answered = null;\n    };', '    const restore = () => {};');
  }
  if (path.endsWith('/framing.mjs')) {
    text = subAll(text, '  if (placement.patchDictionary) {', '  if (false) {');
    text = sub(text, '  if (placement.name === undefined) copyBits(w, bytes, frame.nameAt, frame.filterAt);', '  if (true) copyBits(w, bytes, frame.nameAt, frame.filterAt);');
    text = subAll(text, '  const sections = frameSections(still, frame, placement.patchDictionary);', '  const sections = frameSections(still, frame, null);');
    text = sub(text, '  if (patchDictionary) {', '  if (false) {');
    text = sub(text, 'export function writeAnimatedFrame(', 'export const writeAnimatedFrame = null; function _unusedWriteAnimatedFrame(');
    text = sub(text, "  if (r.bool()) {\n    if (typeof tocPermutation !== 'function') throw framingFault('permuted TOC: needs tocPermutation');\n    if (count > 65536) throw framingFault('TOC sections: max 65536');\n    permutation = tocPermutation(r, count);\n    if (!Array.isArray(permutation) || permutation.length !== count) throw framingFault('TOC permutation length');\n    const seen = new Uint8Array(count);\n    for (const value of permutation) {\n      if (!Number.isInteger(value) || value < 0 || value >= count || seen[value]) throw framingFault('TOC permutation');\n      seen[value] = 1;\n    }\n  }", "  if (r.bool()) throw framingFault('permuted TOC: needs tocPermutation');");
  }
  if (path.endsWith('/photo-rebuild.mjs')) {
    text = sub(text, '  const factor = upsample && rebuildableUpsampled(image) && !inputsOn && !renderedOn && !onlyList ? image.upsampling : 1;', '  const factor = 1;');
    text = sub(text, '  if (factor !== 1) {', '  if (false) {');
    text = sub(text, '  const up = upsample && image.upsampling > 1 && rebuildableUpsampled(image);', '  const up = false;');
  }
  if (path.endsWith('/v7/rows.mjs')) {
    text = sub(text, 'export function admitRows(source, maxPixels) {', 'export const admitRows = null; function _unusedAdmitRows(source, maxPixels) {');
    text = sub(text, 'export async function readBand({width, rows, description}, y, count, signal) {', 'export const readBand = null; async function _unusedReadBand({width, rows, description}, y, count, signal) {');
    text = sub(text, 'export function rowBridge(source) {', 'export const rowBridge = null; function _unusedRowBridge(source) {');
    text = sub(text, 'export function bridgedRows({rowsPort, ...record}) {', 'export const bridgedRows = null; function _unusedBridgedRows({rowsPort, ...record}) {');
  }
  if (path.endsWith('/v7/result.mjs')) {
    text = sub(text, '    if (measurement.region !== undefined) {', '    if (false) {');
    text = sub(text, "  for (const metric of ['ssimulacra2']) {", "  if (false) for (const metric of ['ssimulacra2']) {");
    text = sub(text, "  if (typeof fidelity?.maxError === 'number') {", '  if (false) {');
  }
  if (path.endsWith('/v7/capture-region-look.mjs')) {
    text = sub(text, "  const tapered = () => {\n    if (!(!measured && !full && effortOne && area <= MEASURE_AREA && spectrum.cs > CS_FITTED[0] + (CS_FITTED[1] - CS_FITTED[0]) * t)) return null;\n    // Use the measured search's step grid, rounded finer, so both effort ranges use the same allowed steps.\n    const low = lowBase ?? effortOne(data, width, rect, offGrid, colorSpace);\n    const first = frame ? qOfV(areaFieldValue(base, low, 'regions', AREA_FIELD))\n      : quality(effectiveStep(reading) * Math.pow(2, -Math.ceil(Math.log2(effectiveStep(reading) / effectiveStep(low)) * D_GRID) / D_GRID));\n    const finer = frame ? areaFieldValue(base, capped, 'regions', AREA_FIELD) > areaFieldValue(base, first, 'regions', AREA_FIELD) : capped > first;\n    return finer && low < reading && capped <= reading ? first : null;\n  };\n  if (effort < MEASURED_FROM) { const first = tapered(); if (first !== null) return first; }\n", '');
    text = sub(text, "    if (full) return land();\n    // Efforts 4 and 5 first read effort 3's landing (the same facts, so `capped` or its taper) and keep it where it reads\n    // at the look; only a landing under the look is measured up. A higher effort never writes a region larger than\n    // effort 3 at the same look (capture-effort-order: 1.6% to 7.7% larger before), with one reading in place of two.\n    const low = tapered() ?? capped, lowScore = score(low);\n    if (lowScore < target) return land();\n    if (frame || lowScore < need) return low;\n    // Over the margin: measure coarser from effort 3's step, its reading reused (the grid step at or finer than it reads\n    // at least as high), so no reading is spent twice.\n    const from = Math.log2(effectiveStep(reading) / effectiveStep(low)), first = quality(effectiveStep(reading) * Math.pow(2, -Math.ceil(from * D_GRID - 1e-9) / D_GRID));\n    const coarser = measuredLanding(need, reading, frame, from, q => Math.abs(q - first) < 1e-9 ? lowScore : score(q), [at(SAFE_SLOPE), at(SHALLOW)], MEASURES);\n    return Math.min(low, coarser);\n", '    return land();\n');
    text = sub(text, '  if (!measured && effort < MEASURED_EFFORT && (full ? area <= FULL_AREA\n    : effort >= MEASURED_FROM && spectrum.cs > CS_FITTED[0] + (CS_FITTED[1] - CS_FITTED[0]) * t && area <= MEASURE_AREA)) {', '  if (!measured && effort < MEASURED_EFFORT && full && area <= FULL_AREA) {');
  }
  if (path.endsWith('/v7/module-runtime.mjs')) {
    text = sub(text, '      if (!(typeof __RAPIER_JXL_JPEG__ !== "undefined" && __RAPIER_JXL_JPEG__ === true) && isRowBridge(input)) {', '      if (false) {');
  }
  if (path.endsWith('/v7/result-record.mjs')) {
    text = sub(text, 'let jpegDisplay = null;\nexport const useJpegDisplay = reader => { jpegDisplay = reader; };', 'const jpegDisplay = null;\nexport const useJpegDisplay = null;');
    text = sub(text, "  const missed = !(typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__) && !(typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) &&\n    (bytes === null || Number.isFinite(settings.maxBytes) && bytes.length > settings.maxBytes);", '  const missed = false;');
    text = sub(text, "  if (!(typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__) && !(typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) && missed)", '  if (false)');
    text = sub(text, '    ...(reason && {reason}), ...(settings.otherDecoders && {otherDecoders: settings.otherDecoders}),\n    ...(settings.timing && {timing: settings.timing}), ...(settings.textMarks && {textMarks: settings.textMarks}),\n    ...(settings.unproved && {unproved: settings.unproved.map(entry => ({...entry}))}),', '    ...(reason && {reason}), ...(settings.textMarks && {textMarks: settings.textMarks}),');
    text = sub(text, 'export function resultJSON(result) {', 'export const resultJSON = null; function _unusedResultJSON(result) {');
  }
  if (path.endsWith('/unified-meter.mjs')) {
    text = sub(text, 'export function bespokeSrgbToLinear(input, width, height) {', 'export const bespokeSrgbToLinear = null; function _unusedBespokeSrgbToLinear(input, width, height) {');
    text = sub(text, "  const effectiveDisplay = Object.fromEntries(['maxLuminance', 'minLuminance', 'contrast', 'ambientLux', 'reflectivity', 'exposure', 'ppd'].map(key => [key, disp[key]]));\n  const identity = JSON.stringify({version: 1, width, height, disp: effectiveDisplay, asymC0, asymStrength,\n    matchBug, bandRows, keepMasks, from, to, bottom, hi, wantCells,\n    ...(planarInput ? {linearInput: true} : {}), ...(two ? {views: 2} : {}), ...(two && needCells && cellsViews !== 2 ? {cellsViews} : {}), ...(coarse ? {coarse: true} : {}),\n    ...(poolTiles ? {poolTiles: {xs: poolTiles.xs, ys: poolTiles.ys}} : {})},\n    (_key, value) => Object.is(value, -0) ? 'negative-zero' : value);\n  const identityBytes = new TextEncoder().encode(identity);\n  const snapshotHeader = 14336;\n  if (identityBytes.length > SUMS_AT - snapshotHeader - 4) throw new RangeError('unifiedMeterBands: snapshot identity');", '  const identity = null;');
    text = sub(text, '  i32[(base + snapshotHeader) >> 2] = identityBytes.length;\n  u8.set(identityBytes, base + snapshotHeader + 4);\n', '');
    text = sub(text, '    layout: Object.freeze({version: 1, identity, numBands, pyrHeight, bottom, top: hi, bandRows, keepMasks, linearInput: planarInput}),\n', '');
  }
  if (path.endsWith('/v7/surface.mjs')) {
    text = sub(text, '  const {maxPixels = PIXELS, maxPendingBytes = DEFAULT_INPUT_BYTES, retainedBytes = 0, admitSurface, readAs: requested, half: halfAllowed = false, deferPacked = false} = options;', '  const {maxPixels = PIXELS, maxPendingBytes = DEFAULT_INPUT_BYTES, retainedBytes = 0, admitSurface, readAs: requested, half: halfAllowed = false} = options, deferPacked = false;');
  }
  if (path.endsWith('/v7/worker-runtime.mjs')) {
    text = sub(text, '    if (message.frameAck !== undefined) { const job = running.get(message.id); if (job) { job.undelivered--; const wake = job.frameWake; job.frameWake = null; wake?.(); } return; }\n', '');
    text = sub(text, "    if (message.inputAck !== undefined) {\n      const job = running.get(message.id), waiting = job?.waiting;\n      if (waiting?.sequence === message.inputAck) {\n        job.waiting = null;\n        message.ok === true ? waiting.resolve() : waiting.reject(Object.assign(new Error(message.error?.message || 'input reservation'), {code: message.error?.code || 'JXL_WORKER'}));\n      }\n      return;\n    }\n", '');
    text = sub(text, "    const job = {controller, sequence: 0, waiting: null, undelivered: 0, frameWake: null, frameSequence: 0};\n    // onFrame crosses the port as one message a frame. The decode waits here, so frames never\n    // pile up in the page (backpressure), and an abort ends the wait and then the decode.\n    const frames = message.frames === true ? async (frame, index) => {\n      controller.signal.throwIfAborted();\n      job.undelivered++;\n      // Copied, never transferred: the decoder keeps its last frame for the result.\n      port.postMessage({id, frame, frameIndex: index, frameSequence: ++job.frameSequence});\n      while (job.undelivered >= FRAME_WINDOW && !controller.signal.aborted) await new Promise(resolve => { job.frameWake = resolve; });\n      controller.signal.throwIfAborted();\n    } : undefined;\n    controller.signal.addEventListener('abort', () => { const wake = job.frameWake; job.frameWake = null; wake?.(); }, {once: true});\n    running.set(id, job);\n    const stopInput = () => { const waiting = job.waiting; job.waiting = null; waiting?.reject(controller.signal.reason ?? abortError()); };\n    controller.signal.addEventListener('abort', stopInput, {once: true});\n    const retainInput = bytes => new Promise((resolve, reject) => {\n      if (controller.signal.aborted) { reject(controller.signal.reason); return; }\n      const sequence = ++job.sequence;\n      job.waiting = {sequence, resolve, reject};\n      try { port.postMessage({id, inputBytes: bytes, inputSequence: sequence}); }\n      catch (error) { job.waiting = null; reject(error); }\n    });\n    if (!beside) here = true;\n    const done = () => { stopInput(); controller.signal.removeEventListener('abort', stopInput); running.delete(id); if (!beside) here = false; };\n    handed = true;\n    Promise.resolve().then(() => run(operation, input, options, {maxPixels, maxPendingBytes, retainInput, helpers, webgpu, owner, owned: true, lane: beside ? 1 : 0, alone, signal: controller.signal, ...(frames && {onFrame: frames}), onProgress: progress => port.postMessage({id, progress})}))", "    running.set(id, {controller});\n    if (!beside) here = true;\n    const done = () => { running.delete(id); if (!beside) here = false; };\n    handed = true;\n    Promise.resolve().then(() => run(operation, input, options, {maxPixels, maxPendingBytes, helpers, webgpu, owner, owned: true, lane: beside ? 1 : 0, alone, signal: controller.signal, onProgress: progress => port.postMessage({id, progress})}))");
  }
  if (path.endsWith('/exact-ladder.mjs')) {
    text = sub(text, "import {encodeSplitLadder} from './photo-split-ladder.mjs';", 'const encodeSplitLadder = null;');
    text = sub(text, 'SPLIT_HOOKS.ladder ??= (...args) => Promise.resolve().then(() => encodeSplitLadder(...args));', '');
  }
  if (path.endsWith('/photo-v6.mjs')) {
    text = sub(text, "    if (!(typeof __RAPIER_JXL_UPLOAD__ !== 'undefined' && __RAPIER_JXL_UPLOAD__ === true) && (effort === 4 || effort === 5) && !color && !screen && quality < 100 && width * height > 512 * 512 && encodeCoefficients.splits && SPLIT_HOOKS.ladder) {", '    if (false) {');
  }
  if (path.endsWith('/photo-low.mjs')) {
    text = sub(text, 'export function lowWholePhotoSteps(data, width, height, options) {', 'export const lowWholePhotoSteps = null; function _unusedLowWholePhotoSteps(data, width, height, options) {');
    text = sub(text, 'export function lowPhotoWindow(data, width, height, {', 'export const lowPhotoWindow = null; function _unusedLowPhotoWindow(data, width, height, {');
    text = sub(text, "    const remote = !(typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) && !images && (yield {split: {pixels: width * height,", '    const remote = false && (yield {split: {pixels: width * height,');
    text = sub(text, "export const encodeLowSplit = (typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) ? null : async function encodeLowSplit(", 'export const encodeLowSplit = null; async function _unusedEncodeLowSplit(');
    text = sub(text, "export const makeLowUpload = (typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) ? null : function makeLowUpload(", 'export const makeLowUpload = null; function _unusedMakeLowUpload(');
    text = sub(text, "export const finishLowUpload = (typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) ? null : function* finishLowUpload(", 'export const finishLowUpload = null; function* _unusedFinishLowUpload(');
    text = sub(text, "export const closeLowUpload = (typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) ? null : function closeLowUpload(", 'export const closeLowUpload = null; function _unusedCloseLowUpload(');
  }
  if (path.endsWith('/capture-photo.mjs')) {
    text = sub(text, "import {lowWholePhotoSteps} from './photo-low.mjs';", 'const lowWholePhotoSteps = null;');
    text = sub(text, "import {photoKernels, captureMergePhotoHints, captureBoxBound, captureFillUnder, captureTextDiff, captureUnionExact, captureProtectedBoxes} from './capture-kernels.mjs';", "import {photoKernels, captureBoxBound, captureFillUnder, captureUnionExact, captureProtectedBoxes} from './capture-kernels.mjs'; const captureMergePhotoHints = null, captureTextDiff = null;");
    text = sub(text, "export function capturePhotoRegions(data,width,height,hints=[],exactRects=[],textComplete=false,gradient=false){\n  // One table of the picture's cells for the hints and the classifier, so a cell under a hint is read once.\n  const kept=[],cells=hints.length?photoCells(data,width,height):null,trimmed=hints.slice();\n  for(let hi=0;hi<hints.length;hi++){", "export function capturePhotoRegions(data,width,height,_hints=[],exactRects=[],_textComplete=false,gradient=false){\n  const hints=[],textComplete=false,kept=[],cells=null,trimmed=[];\n  if(false)for(let hi=0;hi<hints.length;hi++){");
    text = sub(text, '    inside=captureMergePhotoHints(inside);', '    inside=[];');
    text = sub(text, '  const out=[],keptByKey=new Map();', '  if(true)return expanded;\n  const out=[],keptByKey=new Map();');
    text = sub(text, "  const asked=(typeof __RAPIER_JXL_PAGE_RECTS__==='undefined'||__RAPIER_JXL_PAGE_RECTS__===true)?options.photoRects??[]:[],photos=asked.length>MERGE_HINTS?captureMergePhotoHints(asked):asked,subjects=options.photoSubjects??(photos===asked?asked:photos);", '  const asked=[],photos=asked,subjects=options.photoSubjects??asked;');
    text = sub(text, "  const canWholeLow=typeof options.wholeLow==='function'&&", '  const canWholeLow=false&&');
    text = sub(text, 'const runWhole=at=>(options.wholePhoto??lowWholePhotoSteps)(', 'const runWhole=at=>options.wholePhoto(');
    text = subAll(text, 'options[CAPTURE_PROTECTION]', 'undefined');
    text = sub(text, 'export const capturePatchedLargeSteps=(data,width,height,options={})=>photoSteps(data,width,height,options,undefined,true);', 'export const capturePatchedLargeSteps=null;');
  }
  if (path.endsWith('/v7/capture-photo-bands.mjs')) {
    text = sub(text, '      if (whole && photos && coder.large && !shape.alpha && coding.quality < 100 && coding.exactRects?.some(e => e.edge !== true)) {', '      if (false) {');
  }
  if (path.endsWith('/v7/capture-photo-options.mjs')) {
    text = sub(text, 'export function admitCapturePhoto(options = {}, carried = null) {', 'export const admitCapturePhoto = null; function _unusedAdmitCapturePhoto(options = {}, carried = null) {');
  }
  if (path.endsWith('/v7/run-capture.mjs')) {
    text = sub(text, 'export async function runCapture(input, options, hooks) {', 'export const runCapture = null; async function _unusedRunCapture(input, options, hooks) {');
    text = sub(text, "    if (input?.description && typeof input.rows === 'function') {", '    if (false) {');
    text = subAll(text, '    if (captureExact(result)) options[CAPTURE_PROTECTION]?.full(result, width, height);\n', '');
    text = sub(text, '  if (!page?.photos() && !(coding.maxError > 0)) return oneFrame(read, width, height, coding, shape, hooks, answer);', '  if (!page?.photos()) return oneFrame(read, width, height, coding, shape, hooks, answer);');
  }
  if (path.endsWith('/v7/result-reference.mjs')) {
    text = sub(text, '  if (reference !== undefined) options?.[CAPTURE_PROTECTION]?.bind(reference, source);\n', '');
  }
  if (process.env.JXL_TEACH !== '1' && path.endsWith('/deadzone-map.mjs')) {
    text = sub(text, 'export function* aqFieldSteps(pictureOfField, reference, width, height, signal) {', 'export const aqFieldSteps = null; function* _unusedAqFieldSteps(pictureOfField, reference, width, height, signal) {');
    text = sub(text, 'export function* closedLayoutSteps(base, pictureOfLayout, reference, width, height, signal, options = {}, lambda = 2.2) {', 'export const closedLayoutSteps = null; function* _unusedClosedLayoutSteps(base, pictureOfLayout, reference, width, height, signal, options = {}, lambda = 2.2) {');
    text = sub(text, 'deadzoneMapSteps.closedLayout = closedLayoutSteps;\ndeadzoneMapSteps.aqField = aqFieldSteps;\n', '');
  }
  if (process.env.JXL_TEACH !== '1' && path.endsWith('/visual-lexer-plan.mjs')) {
    text = sub(text, "import {OPSIN_LUT, evalVisualLexerFromRgbaWasm, evalVisualLexerGuideWasm, readVisualLexerVote, visualLexerPacketShape} from './visual-lexer-core.mjs';", "import {OPSIN_LUT, evalVisualLexerFromRgbaWasm, readVisualLexerVote, visualLexerPacketShape} from './visual-lexer-core.mjs'; const evalVisualLexerGuideWasm = null;");
    text = sub(text, "    guide(rgba, width, height, quality, readingIntent) {\n      const qKey = `${width}x${height}:${Math.round((readingIntent ?? (quality / 100)) * 8192)}`;\n      if (memo.guideRgba === rgba && memo.guides.has(qKey)) return memo.guides.get(qKey);\n      if (memo.guideRgba !== rgba) { memo.guideRgba = rgba; memo.guides.clear(); }\n      lexer.ran = true;\n      const g = timed('lexer-plan', () => evalVisualLexerGuideWasm(packet, rgba, width, height, readingIntent, false, quality, memo));\n      const out = {...g, trainedQuant};\n      memo.guides.set(qKey, out);\n      return out;\n    },\n", '');
  }
  if (path.endsWith('/photo-whole-rebuild.mjs')) {
    text = subAll(text, 'journaling()', 'false');
    text = sub(text, '      if (!stream) { stream = s2Stream(ref, width, height, nOut, resume, libjxl, cache, bnd, earlyMin); if (place) stream.restore(place); }', '      if (!stream) { stream = s2Stream(ref, width, height, nOut, resume, libjxl, cache, bnd, earlyMin); }');
    text = sub(text, "    *measureSteps(image, want) {\n      // Integer candidate maps must read the same reconstructed pixels as an ordinary phone call. The enclosing\n      // score/forced stage persists these cells; the generic journal map reader reconstructs the float route.\n      if (phoneGpuOn() && image?._ipPacked && mapRoute(image, want)) return yield* timedSteps('device-maps', mapLook(image, want));\n      if (false) return yield* timedSteps('band-score', streamedSteps(image));\n      \n      const value = measure(image, want);\n      return typeof value?.next === 'function' ? yield* value : value;\n    },\n", '');
  }
  if (path.endsWith('/photo-alpha-looks.mjs')) {
    text = sub(text, '    *measureSteps(image, want) { return measure(image, want); },\n', '');
  }
  if (path.endsWith('/photo-measure.mjs')) {
    text = sub(text, '  measure.withReference = consume => {', '  if (false) measure.withReference = consume => {');
  }
  if (path.endsWith('/photo-native-scores.mjs')) {
    text = sub(text, '  const outputs = picture.outputs === undefined ? reconstructedOutputs(picture, width, height, origin)', '  const outputs = picture.outputs === undefined ? null');
  }
  if (path.endsWith('/entropy.mjs')) {
    text = sub(text, '  aggregate(contexts) {\n    const result = new TokenCounts(1);\n    const rBase = result.ensureRow(0), rSlab = result.rowSlab(), slab = this.rowSlab(), totals = this.totals;\n    let sum = 0;\n    for (let i = 0; i < contexts.length; i++) {\n      const ctx = contexts[i], base = this.rowAt(ctx);\n      sum += totals[ctx];\n      if (base >= 0) for (let v = 0; v < 64; v++) rSlab[rBase + v] += slab[base + v];\n      const lm = this.largeAt(ctx);\n      if (lm) {\n        const target = result.ensureLarge(0);\n        for (const [v, n] of lm) target.set(v, (target.get(v) || 0) + n);\n      }\n    }\n    result.totals[0] = sum;\n    return result;\n  }\n', '');
  }
  if (path.endsWith('/v7/run-capture.mjs')) {
    text = sub(text, "import {bandGroupSteps, bandFrameFile, frameBandRows} from '../capture-band-frame.mjs';", 'const bandGroupSteps = null, bandFrameFile = null, frameBandRows = null;');
    text = sub(text, '      if (width * height > WHOLE) return captureLarge((y, rows) => data.subarray(y * width * 4, (y + rows) * width * 4), width, height, coding, hooks, coder, answer, data);', '      if (false) return null;');
  }
  if (path.endsWith('/v7/capture-photo-runner.mjs')) {
    text = sub(text, "import {exactCouldWin, WITHIN, FLOOR} from './exact-cap.mjs';", 'const exactCouldWin = null, WITHIN = 1.02, FLOOR = 3;');
    text = sub(text, "import {planCapturePhotoBands} from './capture-photo-bands.mjs';", 'const planCapturePhotoBands = null;');
    text = sub(text, 'const photoCoder = {ready, whole: encodeCapturePhotoBytes, band: capturePhotoBand, steps: encodeCapturePhotoSteps,\n  bandSteps: capturePhotoBandSteps, regions: capturePhotoRegions, rectangles: captureRectangles, planBands: planCapturePhotoBands, large: capturePatchedLargeSteps};', 'const photoCoder = {ready, whole: encodeCapturePhotoBytes, steps: encodeCapturePhotoSteps, regions: capturePhotoRegions, rectangles: captureRectangles};');
    text = sub(text, 'export function lowCaptureRunner(tools = CAPTURE_TOOLS_LEAN, backend = {}) {\n  return capturePhotoRunner(tools, backend);\n}', 'export const lowCaptureRunner = null;');
  }
  if (path.endsWith('/photo-region-search.mjs')) {
    text = sub(text, "import {photoScoreMemo} from './photo-score-cache.mjs';", 'const photoScoreMemo = null;');
    text = sub(text, '  const memo = photoQualityMemo(owned), scoreMemo = photoScoreMemo(owned);', '  const memo = photoQualityMemo(owned), scoreMemo = null;');
    text = sub(text, '    destroy() { memo.destroy(); scoreMemo.destroy(); }};', '    destroy() { memo.destroy(); }};');
  }
  if (path.endsWith('/capture-photo.mjs')) {
    text = sub(text, 'export const capturePhotoBandSteps=(data,width,height,options)=>photoSteps(data,width,height,options,\n  {y:options.y,imageHeight:options.imageHeight,shape:options.quality===100?options.shape:{...options.shape,colour:3}});\nexport const capturePhotoBand=(data,width,height,options)=>complete(capturePhotoBandSteps(data,width,height,options));', 'export const capturePhotoBandSteps=null,capturePhotoBand=null;');
    text = sub(text, 'function* photoSteps(data,width,height,options,band,large=false,reading=options.captureReading){', 'function* photoSteps(data,width,height,options){const band=null,large=false,reading=null;');
    text = sub(text, '  if(!UPLOAD&&photoAdmission&&blend)completePhotoGroups(plans,photos,width,height,band,hidden,kept.filter(k=>k.graphic));\n', '');
    text = sub(text, '  if(reading){\n    reading.exact=keepsPieces(kept,reading.pieces,band?.y??0);\n    // A comparison-only plan that misses required text cannot win. The caller retains every possible exact fallback.\n    if(reading.requirePieces&&!reading.exact){check(signal);return null;}\n  }\n', '');
    text = sub(text, '  const completeCrops=photoAdmission?jobs.map((j,i)=>j.photoCropsComplete=completePhotoCrops(photos,kept[i].r,width,band?.imageHeight??height,top)):null;', '  const completeCrops=null;');
    text = sub(text, '    if(!band&&!measuredCrops){', '    if(true){');
    text = sub(text, '  const readings={*tapped(steps){const was=tap,taken=tap=[];try{return [yield* steps,taken];}finally{tap=was;}},\n    taps(run){const was=tap,taken=tap=[];try{return [run(),taken];}finally{tap=was;}},\n    seen(taken){for(const [r,q] of taken)readQuality.seen(r,q);}};', '  const readings=null;');
  }
  if (path.endsWith('/v7/still.mjs')) {
    text = sub(text, "    const settled = await journaled(journal, 'settle', async () => {\n      const coded = await settle(captured.input, journal !== undefined), floor = reader.deferredFloor();\n      return floor ? {coded, floor} : {coded};\n    });\n    captured.codec = settled.floor ? await journaled(journal, 'floor', () => reader.floor(codec, captured.input, settled.floor)) : settled.coded;", "    captured.codec = await journaled(journal, 'settle', () => settle(captured.input, false));");
  }
  if (path.endsWith('/v7/ordinary-still-policy.mjs')) {
    text = subAll(text, '    settleSync(codec, picture, {exactAllowed = true, jpeg, capQuality} = {}) {\n      pending = null; later = null; laterAsked = false;\n      const now = nativeRead(codec.qualityIntent, picture, {exactAllowed, effort: codec.effort, jpeg, capQuality});\n      if (now !== null) return coding(codec, now);\n      const native = pending; pending = null;\n      if (!native) return number(codec);\n      try {\n        const decision = native.floor\n          ? stillFloorNow(codec.qualityIntent, picture, native.floor, options?.signal, codec.effort)\n          : nativeNow(codec.qualityIntent, picture, native, codec.effort, options?.signal, stillFloorNow);\n        return coding(codec, decision);\n      } finally { releaseWindows(); }\n    },\n', '');
    text = sub(text, '    deferredFloor() { return later; },\n', '');
  }
  if (path.endsWith('/v7/encode-options.mjs')) {
    text = sub(text, "import {ENCODE_TABLE, ENCODE_FEATURES_TABLE, FULL_MODULE_WORDS, admitTable, admitUnknown} from './options-table.mjs';", "import {ENCODE_TABLE, FULL_MODULE_WORDS, admitTable} from './options-table.mjs'; const ENCODE_FEATURES_TABLE = null, admitUnknown = null;");
    text = sub(text, '  if (options.features !== undefined) {', '  if (false) {');
  }
  if (path.endsWith('/parallel-drive.mjs')) {
    text = sub(text, "  if (task.kind.startsWith('effort-ten')) { const {kind, data, pixels, payload, shape: s, ...rest} = task; return `${kind}|${idOf(data ?? pixels)}|${JSON.stringify(rest)}|${s ? [s.colour, +s.alpha, s.channels] : ''}`; }\n", '');
    text = sub(text, ": task.kind.startsWith('effort-ten') ? {...task}\n    ", '');
    text = sub(text, "    else if (task.kind === 'effort-ten' && gpu) {\n      const relay = relayTo(gpu, dispatch);\n      promise = pool.run({...msg, device: gpu.mode ?? 'auto'}, BIG[task.kind], [], null, relay).then(bytes => { if (relay.failure) throw relay.failure; return bytes; });\n    }\n", '');
  }
  if (path.endsWith('/look-scale-data.mjs')) {
    text = sub(text, '  source: {"scale":"9d53d9aad22759630ab2054cebbfb58dcc62cbd82df5879041032dbb92752de7","residuals":"8e8e8d393914ab9541385a388d871040cb62f001a8d3482b8712c8b95bb03719","empty":[]},', '  source: {"scale":"9d53d9aad22759630ab2054cebbfb58dcc62cbd82df5879041032dbb92752de7"},');
    text = sub(text, '  residuals: {"rebuild":[0.6225050409014387,0],"floor":[4.8767822615166185,0],"vuln":[4.06042736100012,1.5011595783933265],"large":[4.8767822615166185,0],"hard":[1.1016148322159776,0.10714285714285707],"region":[8.865206929345314,0],"wide":[0.22681839203112872,0],"mosaic":[5.383108747556898,0],"slope":[0,1.1199945216188425]},\n', '');
  }
  if (path.endsWith('/unified-look-scale.mjs')) {
    text = sub(text, "export const UNVALIDATED_UNIFIED_LOOK = /* @__PURE__ */ Object.freeze({\n  id: 'unvalidated-historical-anchors', status: 'unvalidated',\n  knots: /* @__PURE__ */ Object.freeze(/* @__PURE__ */ [\n    [9.72, 84.132846075], [9.81, 85.82950024499999], [9.88, 87.88],\n    [9.91, 88.9], [9.94, 89.93], [9.97, 91.98], [10, 100],\n  ].map(row => Object.freeze(row))),\n});", 'export const UNVALIDATED_UNIFIED_LOOK = null;');
    text = sub(text, "export function fittedUnifiedLookScale(table = LOOK_SCALE) {\n  const source = table?.source, digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);\n  if (table?.status !== 'fitted' || !digest(source?.scale) || !digest(source?.residuals) ||\n      !Array.isArray(source.empty) || source.empty.length ||\n      !['rebuild', 'floor', 'vuln', 'large', 'hard', 'region', 'wide', 'mosaic', 'slope'].every(group => {\n        const pair = table.residuals?.[group];\n        return Array.isArray(pair) && pair.length === 2 && pair.every(value => Number.isFinite(value) && value >= 0);\n      })) throw new TypeError('unified look: complete fitted scale and residuals required');\n  return createUnifiedLookScale({id: 'fitted:' + source.scale, status: 'calibrated', knots: table.knots});\n}", "export function fittedUnifiedLookScale(table = LOOK_SCALE) { return createUnifiedLookScale({id: 'fitted:' + table.source.scale, status: 'calibrated', knots: table.knots}); }");
  }
  if (path.endsWith('/v7/module-runtime.mjs')) {
    text = sub(text, "import {ownFile} from './module-role.mjs';\n", '');
    text = sub(text, "    // The module file's `meter` role, started as its helpers are (photo-look-strip-serve.mjs).\n    meterFile: helper ? ownFile(helper.role.replace(/ helper$/, ' meter'), helper.url) : null,\n", '');
  }
  if (path.endsWith('/v7/still.mjs')) {
    text = sub(text, '    const steps = settings.progressive && !captured.features?.progressive ? withProgressive(true, rawSteps, settings.effort) : rawSteps;', '    const steps = rawSteps;');
    text = sub(text, '  const rawSteps = settings.progressive ? withProgressive(true, baseSteps, settings.effort) : baseSteps;', '  const rawSteps = baseSteps;');
  }
  if (path.endsWith('/coefficient-ans.mjs')) {
    text = sub(text, "import {progressiveImage, progressiveSearch, progressiveWritten} from './progressive-mode.mjs';", 'const progressiveImage = null, progressiveSearch = null, progressiveWritten = () => null;');
    text = sub(text, "import {bandOrders, bandBuckets} from './vardct-progressive.mjs';", 'const bandOrders = null, bandBuckets = null;');
    text = sub(text, 'export function* withProgressive(enabled, steps, effort) {', 'export const withProgressive = null; function* _unusedWithProgressive(enabled, steps, effort) {');
    text = sub(text, 'export function* progressiveProbe(steps, written) {', 'export const progressiveProbe = null; function* _unusedProgressiveProbe(steps, written) {');
    text = sub(text, 'export function* progressiveLayout(value, written, effort) {', 'export const progressiveLayout = null; function* _unusedProgressiveLayout(value, written, effort) {');
  }
  if (path.endsWith('/vardct-ranks.mjs')) {
    text = sub(text, "import {progressiveValue} from './vardct-progressive.mjs';", 'const progressiveValue = null;');
    text = sub(text, '  if (!CAPTURE_PHOTO && progression) {', '  if (false) {');
    text = sub(text, '!CAPTURE_PHOTO && progression ? progressiveValue(progression.passes, coeffs[base + pos],\n      transpose ? ((pos & 7) << 3) | (pos >> 3) : pos, width, height, pass) : coeffs[base + pos]', 'coeffs[base + pos]');
  }
  if (path.endsWith('/coefficient-effort.mjs')) {
    text = sub(text, "import {progressiveRequested} from './progressive-mode.mjs';", 'const progressiveRequested = () => false;');
  }
  if (path.endsWith('/photo-search.mjs')) {
    text = sub(text, "import {progressiveWritten} from './progressive-mode.mjs';", 'const progressiveWritten = () => null;');
  }
  if (path.endsWith('/photo-split.mjs')) {
    text = sub(text, "import {progressiveRequested} from './progressive-mode.mjs';", 'const progressiveRequested = () => false;');
  }
  if (path.endsWith('/v7/fidelity.mjs')) {
    text = sub(text, "import {photoTarget} from '../photo-target.mjs';", 'const photoTarget = null;');
  }
  if (path.endsWith('/photo-quality-search.mjs')) {
    text = sub(text, "export {photoTarget} from './photo-target.mjs';", 'export const photoTarget = null;');
  }
  if (path.endsWith('/v7/input.mjs')) {
    text = sub(text, '  if (!png && head[0] === 255 && head[1] === 216 && !bitmapReadable() && hooks.jpegPixels && options?.readAs === undefined) {', '  if (false) {');
  }
  if (path.endsWith('/photo-low.mjs')) {
    text = sub(text, '  if (lowBoth && effort >= 3 && !small) {', '  if (false) {');
    text = sub(text, "    } catch (error) { if (error !== FAST_RANGE) throw error; }\n  }\n  const smoothDc = ((typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true) && e13Smooth()) && effort <= 3 && !smallPicture(width, height);", "    } catch (error) { if (error !== FAST_RANGE) throw error; }\n  }\n  const smoothDc = false;");
  }
  if (path.endsWith('/photo-split.mjs')) {
    text = sub(text, 'export const plainSampleSmaller = (data, width, height, quality, filteredQuality, smoothDc = false, effort) => {',
      'export const plainSampleSmaller = null; const _unusedPlainSampleSmaller = (data, width, height, quality, filteredQuality, smoothDc = false, effort) => {');
  }
  if (path.endsWith('/effort-job.mjs')) {
    text = sub(text, "export const paletteCutout = (data, width, height, colorSpace, shape) => typeof colorSpace !== 'object' && !!shape.palette && !!shape.alpha &&\n  flatSurround(data, width, height) && !screenLike(data, width, height);", 'export const paletteCutout = null;');
    text = sub(text, '    if (effort <= 5 && paletteCutout(data, width, height, colorSpace, shape)) {', '    if (false) {');
    text = sub(text, '  if (effort < 2) {', '  if (false) {');
    text = sub(text, 'function frameSets(effort, ranked, pixels) {', 'const frameSets = null; function _unusedFrameSets(effort, ranked, pixels) {');
    text = sub(text, "!(typeof __RAPIER_JXL_UPLOAD__ !== 'undefined' && __RAPIER_JXL_UPLOAD__ === true) && frame && effort >= 6 && effort <= 7 ? frameSets(effort, ranked, pixels) :", 'false ? null :');
    if (process.env.JXL_TEACH !== '1') {
      text = sub(text, "const losslessLadder = () => (typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true) && globalThis.__RAPIER_JXL_LOSSLESS_LADDER === true;", 'const losslessLadder = () => false;');
      text = sub(text, 'const SMALL_FAST_FLAT = /* @__PURE__ */ [63, 127].map(nodes => Object.freeze({...SMALL_FAST, clustered: false, predictors: undefined, bins: undefined, nodes}));', 'const SMALL_FAST_FLAT = null;');
      text = sub(text, 'const LADDER_LOW_SETS = /* @__PURE__ */ Object.freeze([', 'const LADDER_LOW_SETS = null && Object.freeze([');
      text = sub(text, 'const lowLosslessSet = (effort, ladder) => ladder ? LADDER_LOW_SETS[effort >= 3 ? 1 : 0] : effort >= 3 && losslessE3() ? LEARN_THREE : LOW_SET;', 'const lowLosslessSet = () => LOW_SET;');
      text = sub(text, "const losslessEarnNine = () => (typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true) && globalThis.__RAPIER_JXL_LOSSLESS_E9_EARN === true;", 'const losslessEarnNine = () => false;');
      text = sub(text, 'const EARN_NINE_SINGLE = /* @__PURE__ */ Object.freeze(', 'const EARN_NINE_SINGLE = null && Object.freeze(');
      text = sub(text, 'const EARN_NINE_LARGE = /* @__PURE__ */ Object.freeze(', 'const EARN_NINE_LARGE = null && Object.freeze(');
    }
  }
  if (process.env.JXL_TEACH !== '1' && path.endsWith('/exact-ladder.mjs')) {
    text = sub(text, "import {earnsLosslessNine} from './search-models.mjs';", 'const earnsLosslessNine = null;');
  }
  if (path.endsWith('/photo-look-meter.mjs')) {
    text = sub(text,
      "import {unifiedMeterBands, unifiedMeterBandBytes, unifiedMeterStripMaskBytes, prepareMeter, planPyramid25, unifiedMeterJoin} from './unified-meter.mjs';",
      "import {unifiedMeterBands, unifiedMeterBandBytes, prepareMeter} from './unified-meter.mjs'; const unifiedMeterStripMaskBytes = null, planPyramid25 = null, unifiedMeterJoin = null;");
    text = sub(text,
      "import {makeStripTask, stripSpan, stripRanges, copyStripLayout, copyStripOptions, orderedStripParts, stripReplyValid, runStripTask,\n  TOP_LEVEL} from './unified-meter-strip-transport.mjs';",
      'const makeStripTask = null, stripSpan = null, stripRanges = null, copyStripLayout = null, copyStripOptions = null, orderedStripParts = null, stripReplyValid = null, runStripTask = null, TOP_LEVEL = 3;');
    text = sub(text, "import {sharedReply, readReply} from './photo-look-reply.mjs';", 'const sharedReply = null, readReply = null;');
    text = sub(text, "import {startWorker, endOnClose} from './v7/worker-start.mjs';", 'const startWorker = null, endOnClose = () => {};');
    text = sub(text, 'export function useWholeHelpers(count, file = null) {', 'export const useWholeHelpers = null; function _unusedUseWholeHelpers(count, file = null) {');
    text = sub(text, 'export async function warmWholeHelpers(pixels) {', 'export const warmWholeHelpers = null; async function _unusedWarmWholeHelpers(pixels) {');
    text = sub(text, 'export const meterThreads = () => [...pools.values()].reduce((n, p) => n + p.workers.length, 0);', 'export const meterThreads = () => 0;');
    text = sub(text, 'endOnClose(() => {\n  const ending = [];\n  for (const pool of pools.values()) {\n    Atomics.store(pool.signal, 1, -1); Atomics.add(pool.signal, 0, 1); Atomics.notify(pool.signal, 0);\n    for (const worker of pool.workers) ending.push(worker.end());\n  }\n  pools.clear();\n  return Promise.allSettled(ending);\n});', '');
    text = sub(text, '  const layout = planPyramid25(width, height, METER.display.ppd), helpers = wholeHelpers;\n  const pool = helpers && width * height >= HELPED_PIXELS && layout.pyrHeight > TOP_LEVEL ? poolOf(helpers) : null;\n  if (pool) return helpedWhole(rgba, width, height, pool, helpers, copyStripLayout(layout, width, height), tiled);', '');
    text = sub(text, 'export function sampleThreads(pixels) {', 'export const sampleThreads = null; function _unusedSampleThreads(pixels) {');
  }
  if (path.endsWith('/v7/capture-region-still.mjs')) {
    text = sub(text, "import {windowsReady} from './ordinary-still-window.mjs';", 'const windowsReady = () => Promise.resolve();');
    text = sub(text, "import {captureFillClear} from '../capture-kernels.mjs';", 'const captureFillClear = null;');
    text = sub(text, '  allowAlpha = false,\n  regionStill = false,', '');
    text = sub(text, '  let alpha = false;\n  if (allowAlpha) {\n    for (let at = 3; at < data.length; at += 4) if (data[at] !== 255) { alpha = true; break; }\n  }', '  const alpha = false, regionStill = true;');
    text = sub(text, '  const codedPixels = alpha ? captureFillClear(data, width, height) : data;', '  const codedPixels = data;');
    text = sub(text, 'export function* encodeWholeStillSteps(data, width, height, options) {', 'export const encodeWholeStillSteps = null; function* _unusedEncodeWholeStillSteps(data, width, height, options) {');
  }
  if (path.endsWith('/v7/run-capture-photo.mjs')) {
    text = sub(text, "import {wholePhotoOutputSteps} from './whole-photo.mjs';", 'const wholePhotoOutputSteps = null;');
    text = sub(text, "import {rebuiltPhotoOutputMeasure} from './rebuilt-photo-output-measure.mjs';", 'const rebuiltPhotoOutputMeasure = null;');
    text = sub(text, "const wholePhoto = Object.assign(function* (data, width, height, options) {\n  if (!options.photoCrops?.length && (options.colorSpace ?? 'srgb') === 'srgb' &&\n      options.effort >= MEASURED_EFFORT && options.readingIntent > 0 && options.readingIntent <= 0.98 + 1e-12) {\n    const out = yield* encodeWholeStillSteps(data, width, height, options);\n    if (out) return out;\n  }\n  return yield* wholePhotoOutputSteps(data, width, height, {...options, maxPixels: width * height}, rebuiltPhotoOutputMeasure);\n}, {unified: true});", 'const wholePhoto = null;');
    text = sub(text, "  const measuredBackend = {...backend, exactSteps: backend.exactSteps ?? makeExactSteps(tools), answerer(coding, pixels, ran) {\n    const provided = backend.answerer?.(coding, pixels, ran);\n    // The measured ladder's floor rung is photoBlockEffort 4 (capture-photo-ladder.mjs); only rungs below it go unwrapped.\n    if ((coding.photoBlockEffort ?? coding.effort ?? 3) < 4) return provided;\n    // File qualification is owned by this full photo entry even when no device answers numerical requests.\n    // Helpers and GPU requests retain their existing answerer, option and retirement lifetimes.\n    return Promise.resolve(provided).then(answer => {\n      const pending = new Set();\n      return Object.assign(value => {\n        if (value.photoOutput !== true) return answer?.(value) ?? null;\n        const promise = Promise.resolve(value.await);\n        pending.add(promise);\n        promise.then(() => pending.delete(promise), () => pending.delete(promise));\n        return promise;\n      }, {options: answer?.options, async retire() {\n        // The generator closes its output owner first; retain this job until every owned measure has settled, even\n        // when the public signal aborted.\n        let failed = false, failure;\n        try { await answer?.retire?.(); } catch (error) { failed = true; failure = error; }\n        await Promise.allSettled(pending);\n        if (failed) throw failure;\n      }});\n    });\n  }};", '  const measuredBackend = backend;');
    text = sub(text, '    const ownWholePhoto = hasSnap ? Object.assign((data, width, height, opts) => wholePhoto(data, width, height, {...opts, [DECODER_SNAPSHOT]: options.fidelity[DECODER_SNAPSHOT]}), {unified: true}) : wholePhoto;', '    const ownWholePhoto = null;');
    text = sub(text, '    const activeLow = backend.enableWholeLow !== false ? wholeLow : null;\n    if (activeLow && asked >= 3 && asked < MEASURED_EFFORT && coding.readingIntent !== undefined) await prepLow(hooks.signal);', '    const activeLow = null;');
    text = sub(text, '    const lowLexer = asked >= 4 && asked < MEASURED_EFFORT ? backend.lexer ?? null : null;', '    const lowLexer = null;');
  }
  if (path.endsWith('/capture-file-stage.mjs')) {
    text = sub(text, 'export function* fileStage(name, steps, file, admission, whole = false) {', 'export function* fileStage(_name, steps) { return yield* steps(); } function* _unusedFileStage(name, steps, file, admission, whole = false) {');
  }
  if (path.endsWith('/v7/capture-photo-ladder.mjs')) {
    text = sub(text, '    notesOf,\n    restore(file, list) { if (notes && list?.length && !notes.has(file) && !parts.has(file)) notes.set(file, new Map(list)); }};', '  };');
    text = sub(text, '  const exactFloor = hooks.journal ? undefined : {};', '  const exactFloor = {};');
    text = sub(text, '  if (hooks.journal) resultReference(options, input);\n', '');
    text = sub(text, 'const smallRegionsOnly = ({photoRects}, input) => Array.isArray(photoRects) && photoRects.length > 0 &&\n  Number.isFinite(input?.width) && Number.isFinite(input?.height) &&\n  photoRects.every(r => Math.max(r.width, r.height) < SMALL_REGION && r.width * r.height < input.width * input.height);', 'const smallRegionsOnly = () => false;');
  }
  if (path.endsWith('/v7/run-capture.mjs')) {
    text = sub(text, 'const exactCoder = {ready: load, whole: encodeCaptureBytes, band: captureBand, steps: encodeCaptureSteps, bandSteps: captureBandSteps};', 'const exactCoder = {ready: load, whole: encodeCaptureBytes, steps: encodeCaptureSteps};');
    text = sub(text, '  const {journal} = hooks;', '  const journal = null;');
    text = sub(text, '      const output = step.value?.photoOutput === true;\n      reply = output && answer ? answer(step.value) : undefined;', '      const output = false;\n      reply = undefined;');
    text = sub(text, 'const helped = (coder, answer, groups, signal) => {\n  if (!groups || !coder.steps) return answer;', 'const helped = (_coder, answer) => answer; const _unusedHelped = (coder, answer, groups, signal) => {\n  if (!groups || !coder.steps) return answer;');
    text = sub(text, '    const picture = hooks.journal && isPlainPicture(input) ? input : await image(input, options, hooks);', '    const picture = await image(input, options, hooks);');
  }
  if (path.endsWith('/capture-photo.mjs')) {
    text = sub(text, 'export const regionFrameBytes=job=>photoFrameBytes(job);', 'export const regionFrameBytes=null;');
    text = sub(text, '  if (photoAdmission && photoBlockEffort === 4 && job.photoCropsComplete === false) {', '  if (false) {');
    text = sub(text, '  const baseRungKey = pageData && regionMemo && job.photoCropsComplete !== false ?', '  const baseRungKey = pageData && regionMemo ?');
    text = sub(text, '  return photoAdmission && job.photoCropsComplete === false ? photoAdmission.record(bytes, false) : bytes;', '  return bytes;');
    text = sub(text, '  const handle=(UPLOAD||!photoBlocks)&&asks[CAPTURE_HELPERS]&&jobs.length?yield {regions:jobs,ahead:true}:null;', '  const handle=null;');
    text = sub(text, '    baseBytes=yield* within(band||(masked&&!richBase)?captureBandSteps(base,width,height,{...(band??{y:0,imageHeight:height}),...level,shape:{colour:3,alpha},colorSpace,[CAPTURE_BASE]:\'reference\',signal})\n      :encodeCaptureSteps(base,width,height,{...level,effort:targetBaseEffort,colorSpace,[CAPTURE_BASE]:\'reference\',...(richBase&&{[CAPTURE_FLOOR]:{colour:3,alpha},...(targetBaseEffort>=6&&{[CAPTURE_PATCHES]:\'peel\'})}),signal}),from,span);', '    baseBytes=yield* within(encodeCaptureSteps(base,width,height,{...level,effort:targetBaseEffort,colorSpace,[CAPTURE_BASE]:\'reference\',[CAPTURE_FLOOR]:{colour:3,alpha},...(targetBaseEffort>=6&&{[CAPTURE_PATCHES]:\'peel\'}),signal}),from,span);');
    text = sub(text, '    parts.push(!UPLOAD&&photoBlocks ? yield* within(photoBlockRegionSteps(jobs[i],photoBlocks,photoBlockEffort,readingIntent,signal,photoAdmission,readingLook,targetBaseEffort,asks.journal?null:data,regionMemo),from+span*(1+i)/(1+kept.length),span/(1+kept.length))\n      : got??regionFrameBytes(jobs[i]));', '    parts.push(yield* within(photoBlockRegionSteps(jobs[i],photoBlocks,photoBlockEffort,readingIntent,signal,photoAdmission,readingLook,targetBaseEffort,data,regionMemo),from+span*(1+i)/(1+kept.length),span/(1+kept.length)));');
    text = sub(text, '  const unlettered=!classified&&!large&&!band&&!exactRects.length&&smallPicture(width,height)&&\n    lowAsked<MEASURED_EFFORT&&!(yield* unit(\'flat-graphic\',()=>sharedFlatSamples(data,width,height)>=CAPTURE_FLAT))&&\n    !(yield* unit(\'letters\',()=>lettersFound(data,width,height)));', '  const unlettered=false;');
    text = sub(text, '  if(whole&&!flatLetters&&!exactRects.length&&!((typeof __RAPIER_JXL_PAGE_RECTS__===\'undefined\'||__RAPIER_JXL_PAGE_RECTS__===true)&&reading?.exactRects?.length)){', '  if(false){');
  }
  if (path.endsWith('/jxl/ssimulacra2.mjs')) {
    text = sub(text, "import {gaussianCoefficients, downsample as down, scaleComplete, scaleSums, scoreBands, scoreDualBands, scoreScale0Bands, openMetricArena, referenceArena, useReferenceArena} from './ssimulacra2-arithmetic.mjs';",
      "import {gaussianCoefficients, downsample as down, scaleComplete, scoreBands, scoreDualBands, scoreScale0Bands, openMetricArena, referenceArena, useReferenceArena} from './ssimulacra2-arithmetic.mjs'; const scaleSums = null;");
    text = sub(text, "export const toolWeightsOn = libjxl => (typeof __RAPIER_JXL_LIBJXL_S2__ === 'undefined' || __RAPIER_JXL_LIBJXL_S2__ === true) && libjxl && (typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true) && globalThis.__RAPIER_JXL_ANIM_OPT === true;", 'export const toolWeightsOn = () => false;');
    text = sub(text, 'export function scoreNorms(norms, toolWeights = false) {\n  const weights = toolWeights ? S2_WEIGHTS : s2ActiveWeights();', 'export function scoreNorms(norms) {\n  const weights = s2ActiveWeights(), toolWeights = false;');
    text = sub(text, "  for (const key of Object.keys(options ?? {})) if (key !== 'wantMap' && key !== 'arithmetic')\n    throw fault('JXL_OPTIONS', 'unknown option: ' + key);\n  let {wantMap = false, arithmetic} = options ?? {};\n  if ((typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true)) wantMap = false;\n  return scoreOne(reference, distorted, width, height, wantMap, arithmetic, false);", "  return scoreOne(reference, distorted, width, height, false, 'binary64', false);");
    text = sub(text, "  arithmetic ??= fixed?.arithmetic ?? 'binary64';\n  if (arithmetic !== 'binary64' && arithmetic !== 'libjxl') throw fault('JXL_INPUT', 'arithmetic: binary64 or libjxl');\n  if (fixed && arithmetic !== fixed.arithmetic) throw fault('JXL_INPUT', 'arithmetic: reference mismatch');", '  const libjxl = false;');
    text = sub(text, "  return {pixels, fixed, libjxl: arithmetic === 'libjxl', needRef, close};", '  return {pixels, fixed, libjxl, needRef, close};');
    text = sub(text, '  const {pixels, fixed, libjxl, needRef, close} = openS2(reference, width, height, arithmetic);',
      "  const libjxl = false, {pixels, fixed, needRef, close} = openS2(reference, width, height, 'binary64');");
    text = sub(text, '  const {pixels, fixed, libjxl, needRef, close} = openS2(reference, width, height, options.arithmetic);',
      "  const libjxl = false, {pixels, fixed, needRef, close} = openS2(reference, width, height, 'binary64');");
  }
  if (path.endsWith('/ssimulacra2-reference.mjs')) {
    text = sub(text, 'function planReferenceScales(width, height, cacheBytes, libjxl = false) {', 'function planReferenceScales(width, height, cacheBytes) { const libjxl = false;');
    text = sub(text, "  for (const key of Object.keys(options ?? {})) if (key !== 'cacheBytes' && key !== 'immutable' && key !== 'arithmetic')\n    throw fault('JXL_OPTIONS', 'unknown option: ' + key);\n", '');
    text = sub(text, "  if (!immutable && typeof reference !== 'function') {", '  if (false) {');
    text = sub(text, "  if (arithmetic !== 'binary64' && arithmetic !== 'libjxl') throw new RangeError('arithmetic: binary64 or libjxl');\n", '');
    text = sub(text, "  const {dims, left} = planReferenceScales(width, height, cacheBytes, arithmetic === 'libjxl');", '  const {dims, left} = planReferenceScales(width, height, cacheBytes);');
  }
  if (path.endsWith('/ssimulacra2-memory.mjs')) {
    text = sub(text, "  const pixels = s2Dimensions(width, height), map = options.map ?? false;\n  const mask = options.channels ?? (map ? 1 : 7), cached = options.cached ?? 0, cachedP1 = options.cachedP1 ?? 0, retain = options.retain ?? 0;\n  if (![mask,cached,cachedP1,retain].every(n => Number.isInteger(n) && n >= 0 && n <= 7) || !mask\n      || map && (mask & (mask - 1)))\n    throw fault('JXL_INPUT','masks or mapChannel');", '  const pixels = s2Dimensions(width, height), map = false, mask = options.channels ?? 7, cached = options.cached ?? 0, cachedP1 = options.cachedP1 ?? 0, retain = 0;');
    text = sub(text, '    if (options.resident || !((cachedMask | retain) & bit)) return 0;', '    if (true) return 0;');
  }
  if (path.endsWith('/memory-plan.mjs')) {
    text = sub(text, 'export function memoryPlan(pixels, options = {}) {', 'export function memoryPlan(pixels, options = {}) {\n  const banded = options.banded === true ? true : options.banded === false ? false : pixels > UNKNOWN_WHOLE_PIXELS;\n  return Object.freeze({known: false, fits: false, used: 0, budgetBytes: MEMORY_BUDGET, dct: false, workers: 0, cacheBytes: 0, banded});\n}\nfunction _unusedMemoryPlan(pixels, options = {}) {');
    text = sub(text, 'export function s2Admitted(plan, width, height) {', 'export function s2Admitted() { return true; }\nfunction _unusedS2Admitted(plan, width, height) {');
  }
  if (path.endsWith('/ssimulacra2-arithmetic.mjs')) {
    text = sub(text, 'export function observeMetricArena(fn) { const prev = metricArenaObserver; metricArenaObserver = fn; return prev; }', 'export const observeMetricArena = null;');
    text = sub(text, '  if (metricArenaObserver) metricArenaObserver(plan.arenaBytes - startAt + S2_MEMORY.base, resident);\n', '');
    text = sub(text, "function metricBand(libjxl,w,h,first,end,inY,inH,ref,refKind,dist,distKind,lin,g,scratch,sums,c0,c1,c2,cmask) {\n  return (typeof __RAPIER_JXL_LIBJXL_S2__ === 'undefined' || __RAPIER_JXL_LIBJXL_S2__ === true) && libjxl\n    ? runWithFused(kernel.s2LibjxlBand, [w,h,first,end,inY,inH,ref,refKind,dist,distKind,lin,g,scratch,sums,c0,c1,c2,cmask])\n    : kernel.s2MetricBand(w,h,first,end,inY,inH,ref,refKind,dist,distKind,lin,g,scratch,sums,c0,c1,c2,cmask);\n}", 'function metricBand(_libjxl,w,h,first,end,inY,inH,ref,refKind,dist,distKind,lin,g,scratch,sums,c0,c1,c2,cmask) {\n  return kernel.s2MetricBand(w,h,first,end,inY,inH,ref,refKind,dist,distKind,lin,g,scratch,sums,c0,c1,c2,cmask);\n}');
    text = sub(text, "const arithmeticFlag = libjxl => { syncArithmetic(libjxl); if ((typeof __RAPIER_JXL_LIBJXL_S2__ === 'undefined' || __RAPIER_JXL_LIBJXL_S2__ === true)) views.i32[(GAUSS + 248) >> 2] = libjxl ? 1 : 0; };", 'const arithmeticFlag = () => { syncArithmetic(false); };');
    text = sub(text, 'export function downsample(input,width,height,into = null,libjxl = false) {', 'export function downsample(input,width,height,into = null) {\n  const libjxl = false;');
    text = sub(text, "const runBand = ((typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) || (typeof __RAPIER_JXL_UPLOAD__ !== 'undefined' && __RAPIER_JXL_UPLOAD__ === true)) ? null : function runBand(a,b0,b1,w,h,g,first,end,p0,p1,from,libjxl,place,planes,cached,boundMask,channelMask) {", "const runBand = function runBand(a,b0,b1,w,h,g,first,end,p0,p1,from,_libjxl,place,planes,cached,boundMask,channelMask) {\n  const libjxl = false;");
    text = sub(text, '      if (previous.states) {\n        const rows = new Float32Array(memory.buffer,scratch,plan.rowBytes >> 2);\n        for (let i = 0; i < 15; i++) rows.set(previous.states.subarray(i * 6 * w,(i + 1) * 6 * w),stateAt(i,w));\n      } else new Uint8Array(memory.buffer,scratch,plan.rowBytes).set(previous.scratch);', '      new Uint8Array(memory.buffer,scratch,plan.rowBytes).set(previous.scratch);');
    text = sub(text, "export const streamBandCascade = ((typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) || (typeof __RAPIER_JXL_UPLOAD__ !== 'undefined' && __RAPIER_JXL_UPLOAD__ === true)) ? null : function streamBandCascade(scales, sFrom, sTo, y0, rows, height, a, b0, b1, g, places, planes, cacheModes, bMask0, chMask, libjxl) {", "export const streamBandCascade = function streamBandCascade(scales, sFrom, sTo, y0, rows, height, a, b0, b1, g, places, planes, cacheModes, bMask0, chMask) {\n  const libjxl = false;");
    text = sub(text, 'export function scoreBands(a, b0, b1, width, height, g, fixed, libjxl = false, sparse0 = false, startScale = 0, only0 = false, boundD = false, channelMask = 7) {', 'export function scoreBands(a, b0, b1, width, height, g, fixed, _libjxl = false, sparse0 = false, startScale = 0, only0 = false, boundD = false, channelMask = 7) {\n  const libjxl = false;');
    text = sub(text, 'export function scoreScale0Bands(a, b0, b1, w, h, g, fixed, libjxl = false, sparse0 = false, boundD = false, channelMask = 7) {', 'export function scoreScale0Bands(a, b0, b1, w, h, g, fixed, _libjxl = false, sparse0 = false, boundD = false, channelMask = 7) {\n  const libjxl = false;');
  }
  if (path.endsWith('/photo-s2-stream.mjs')) {
    text = sub(text, 'export function scoresFromSums(dims, sumsByOutput, useBound = false, toolWeights = false) {', 'export function scoresFromSums(dims, sumsByOutput, useBound = false) { const toolWeights = false;');
    text = sub(text, "export const s2Stream = ((typeof __RAPIER_JXL_UPLOAD__ !== 'undefined' && __RAPIER_JXL_UPLOAD__ === true) || (typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true)) ? uploadS2Stream : function s2Stream(reference, width, height, outputs, resumable = false, libjxl = false, refCache = null, bounded = false, minScore = undefined, part = null) {", 'export const s2Stream = function s2Stream(reference, width, height, outputs, resumable = false, _libjxl = false, refCache = null, bounded = false, minScore = undefined, part = null) { const libjxl = false;');
    text = sub(text, "      const again = !((typeof __RAPIER_JXL_UPLOAD__ !== 'undefined' && __RAPIER_JXL_UPLOAD__ === true) || (typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true)) && sc.state[0]?.states !== undefined,", '      const again = false,');
    text = sub(text, 'sc.state[0]?.states !== undefined || ', '');
  }
  if (path.endsWith('/photo-s2-parallel.mjs')) {
    text = sub(text, 'export function* openParallelS2(reference, width, height, outputs, libjxl, rc, minScore, maxLease, bounded = false) {', 'export function* openParallelS2(reference, width, height, outputs, _libjxl, rc, minScore, maxLease, bounded = false) { const libjxl = false;');
  }
  if (path.endsWith('/photo-measure.mjs')) {
    text = sub(text, "  let s2libjxl = null;\n  const s2Of = (typeof __RAPIER_JXL_LIBJXL_S2__ !== 'undefined' && __RAPIER_JXL_LIBJXL_S2__ === false) ? () => s2 : want => {\n    const arithmetic = want.arithmetic ?? 'binary64';\n    if (arithmetic === 'binary64') return s2;\n    if (arithmetic !== 'libjxl') throw new Error('arithmetic: binary64 or libjxl');\n    return s2libjxl ??= ssimulacra2Reference(rawReference, width, height, {cacheBytes: 0, immutable: true, arithmetic});\n  };", '  const s2Of = () => s2;');
    text = sub(text, "    if (want.butteraugli === true) throw fault('JXL_INTERNAL', 'photo-measure:butteraugli');\n", '');
    text = sub(text, "      const streamed = wantS2 && native && (want.arithmetic ?? 'binary64') === 'binary64' ? streamedScores?.(image, want) ?? null : null;", '      const streamed = wantS2 && native ? streamedScores?.(image, want) ?? null : null;');
    text = sub(text, '    cacheBytes: {get: () => (s2?.cacheBytes ?? 0) + (s2libjxl?.cacheBytes ?? 0)},', '    cacheBytes: {get: () => s2?.cacheBytes ?? 0},');
    text = sub(text, '    s2?.release(); s2libjxl?.release(); s2libjxl = null;', '    s2?.release();');
  }
  if (path.endsWith('/photo-whole-rebuild.mjs')) {
    text = subAll(text, 'plan?.known', 'false');
    text = sub(text, '!want.ssimulacra2 && !want.butteraugli && okBytes &&', '!want.ssimulacra2 && okBytes &&');
    text = sub(text, '  const mapRoute = (image, want) => (want?.p !== undefined || want?.margin !== undefined) && !want.ssimulacra2 && !want.butteraugli &&', '  const mapRoute = (image, want) => (want?.p !== undefined || want?.margin !== undefined) && !want.ssimulacra2 &&');
    text = sub(text, "    : libjxlStreams(image, want) ? timedSteps('band-score', streamedSteps(image, true, false, want?.minScore))\n", '');
    text = sub(text, '      if (helperReading(image, want) || libjxlStreams(image, want) || cpuRoute(image, want)', '      if (helperReading(image, want) || cpuRoute(image, want)');
    text = sub(text, '  const plainS2 = want => !!want?.ssimulacra2 && !want.butteraugli && want.p === undefined && want.margin === undefined;', '  const plainS2 = want => !!want?.ssimulacra2 && want.p === undefined && want.margin === undefined;');
    text = sub(text, "  const streamsInJournal = (image, want) => canStream(image) && plainS2(want) && (want.arithmetic ?? 'binary64') === 'binary64' &&", '  const streamsInJournal = (image, want) => canStream(image) && plainS2(want) &&');
    text = sub(text, "    if (image.ycbcr || color.transform || !want?.ssimulacra2 || want.butteraugli || (want.arithmetic ?? 'binary64') !== 'binary64' ||", '    if (image.ycbcr || color.transform || !want?.ssimulacra2 ||');
    text = sub(text, '  function* streamedSteps(image, libjxl = false, wantDoubt = false, minScore = undefined) {', '  function* streamedSteps(image, _libjxl = false, wantDoubt = false, minScore = undefined) { const libjxl = false;');
    text = sub(text, '    let stream = null, place = null, filled = 0;', '    let stream = null, filled = 0;');
    text = sub(text, "        const saved = yield* carried('score-band', () => {", '        (() => {');
    text = sub(text, '        });\n        if (saved !== PASSED && saved !== null && !stream) place = saved;', '        })();');
    text = sub(text, '  function* helpedSteps(image, libjxl = false, wantDoubt = false, minScore = undefined) {', '  function* helpedSteps(image, _libjxl = false, wantDoubt = false, minScore = undefined) { const libjxl = false;');
    text = sub(text, "  const cpuOnly = (image, want) => canStream(image) && plainS2(want) && (want.arithmetic ?? 'binary64') === 'binary64';", '  const cpuOnly = (image, want) => canStream(image) && plainS2(want);');
    text = sub(text, "  const cpuRoute = (image, want) => refused || image.ycbcr || color.transform || !plainS2(want) || (want.arithmetic ?? 'binary64') !== 'binary64';", '  const cpuRoute = (image, want) => refused || image.ycbcr || color.transform || !plainS2(want);');
    text = sub(text, "  const rawMeasure = (image, want) => helperReading(image, want) ? timedSteps('helper-score', helpedSteps(image, (want.arithmetic ?? 'binary64') === 'libjxl', false, want?.minScore))", "  const rawMeasure = (image, want) => helperReading(image, want) ? timedSteps('helper-score', helpedSteps(image, false, false, want?.minScore))");
    text = sub(text, "    const canMemo = !false && plainS2(want) && (want.arithmetic ?? 'binary64') === 'binary64';", '    const canMemo = plainS2(want);');
  }
  if (path.endsWith('/s2-cells.mjs')) {
    text = sub(text, 'export function s2CellStream(reference, width, height, yOnly = false, cacheRef = true, direct = false, meter = meterThreeOn(), reuseDirect = false) {', 'export function s2CellStream(reference, width, height, yOnly = false, _cacheRef = false, _direct = true, meter = meterThreeOn(), reuseDirect = false) { const cacheRef = false, direct = true;');
    text = sub(text, '  const raw = cacheRef ? reference.rgba : null, prev = raw && ArrayBuffer.isView(raw) ? (reference.s2c?.raw === raw ? reference.s2c : S2C_REFS.get(raw)) : null;\n  const cachedRef = raw && ArrayBuffer.isView(raw) ? (prev?.raw === raw && prev.width === width && prev.height === height ? prev\n    : {raw, rgba: raw, width, height, p0: [null, null, null], below: []}) : null;\n  if (cachedRef) { S2C_REFS.set(raw, cachedRef); reference.s2c = cachedRef; cachedRef.p0 ??= [null, null, null]; }', '  const cachedRef = null;');
    text = subAll(text, 'if (directOut) {', 'if (true) {');
    text = sub(text, '      if (directOut) addDirect(s, c0, sums); else part.push({s, cell: c0, sums});', '      addDirect(s, c0, sums);');
    text = sub(text, "      if (!directOut) throw fault('JXL_INTERNAL', 's2-cells:direct');\n", '');
  }
  if (path.endsWith('/photo-split.mjs')) {
    text = sub(text, '  const tunedPicture = message.highQ && !message.uploadFlat ? HIGH_Q_PICTURE : basePicture;', '  const tunedPicture = basePicture;');
    text = sub(text, "  const image = timed('colour-transform', () => message.prepacked ?? message.image?.() ?? (", "  const image = timed('colour-transform', () => message.image?.() ?? (");
    text = sub(text, 'async function encodeSplitUsing(data, width, height, quality, helpers, {signal, gaborish = false, highQ = false, effort, color, screen: known, uploadFlat: knownFlat, grain: knownGrain, opaque = false, arena = false, lfGroup, smoothDc = false, grainEffort = effort} = {}, extraClusters = []) {',
      'async function encodeSplitUsing(data, width, height, quality, helpers, {signal, gaborish = false, effort, color, screen: known, uploadFlat: knownFlat, grain: knownGrain, arena = false, smoothDc = false, grainEffort = effort} = {}) {\n  const highQ = false, opaque = false, lfGroup = undefined, extraClusters = [];');
    text = sub(text, "    let cachedFloor = null;\n    if (false) {\n      const cached = (typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) ? null : floorStrips.get(data);\n      if (cached) {\n        if (cached.width === width && cached.height === height && cached.quality === quality && cached.uploadFlat === !!flat && cached.grain === grainOf(grain) && !!cached.smoothDc === !!smoothDc)\n          cachedFloor = cached;\n        floorStrips.delete(data);\n      }\n    }", '    const cachedFloor = null;');
    text = sub(text, '    let shape = splitShape(width, height), mapFallback = null;\n    if (extraClusters.length === 1 && shape.clusters.mapLz === false && extraClusters[0].mapLz === true && sameClusters(shape.clusters, {...extraClusters[0], mapLz: false})) {\n      mapFallback = shape; shape = {...shape, clusters: {...shape.clusters, mapLz: true}}; extraClusters = [];\n    }', '    const shape = splitShape(width, height), mapFallback = null;');
    text = sub(text, '    const plans = [shape, ...extraClusters.map(planOf(shape))],', '    const plans = [shape],');
    text = sub(text, '    const keep = furtherAc(plans, 0);', '    const keep = false;');
    text = sub(text, '    for (let p = 1; p < plans.length; p++) {', '    if (false) for (let p = 1; p < plans.length; p++) {');
  }
  if (path.endsWith('/photo-whole-search.mjs')) {
    text = sub(text, '  if (effort < 6) {', '  if (false) {');
    text = sub(text, "function* wholeSteps(data, width, height, {quality, lowFilteredQuality, lowFilteredOther, lowBoth = false, lowHighQ = false, screen, smooth: givenSmooth, observe = null, chooseLfGroup, route: lowRoute = null, colorSpace = 'srgb', effort, readingIntent, signal,",
      "function* wholeSteps(data, width, height, {quality, smooth: givenSmooth, colorSpace = 'srgb', effort, readingIntent, signal,");
    text = sub(text, 'const measureOutput = null, _sharedNine =', 'const measureOutput = null, lowFilteredQuality = undefined, lowFilteredOther = undefined, lowBoth = false, lowHighQ = false, screen = undefined, observe = null, chooseLfGroup = undefined, lowRoute = null, _sharedNine =');
    if (process.env.JXL_TEACH !== '1') {
      text = sub(text, 'ctx = null, onRecipes = null, lexer = null,', 'ctx = null, lexer = null,');
      text = sub(text, 'const measureOutput = null,', 'const measureOutput = null, onRecipes = null,');
    }
    text = sub(text, '  if (measuredCall) {', '  if (true) {');
    text = sub(text, '  if (!measuredCall) return yield* low({quality, effort, ...(lowFilteredQuality !== undefined && {lowFilteredQuality}),\n    ...(lowFilteredOther !== undefined && {lowFilteredOther}), ...(lowBoth && {lowBoth: true}), ...(lowHighQ && {lowHighQ: true}),\n    ...(screen !== undefined && {screen}), ...(observe && {observe}), ...(chooseLfGroup && {chooseLfGroup})});\n', '');
    text = sub(text, '  const exactKept = new Set(), shownImages = new WeakMap();', '  const exactKept = new Set(), shownImages = null;');
    text = sub(text, '      const shiftedFiltered = lowFilteredQuality !== undefined ? Math.max(1, Math.min(99.9, Math.round((lowFilteredQuality + q - quality) * 100) / 100)) : undefined;', '      const shiftedFiltered = undefined;');
    text = sub(text, '      if (readingIntent === undefined) shownImages.set(out, image);\n', '');
    text = sub(text, "      if (!Number.isFinite(selectedScore)) {\n        const image = shownImages.get(bytes);\n        if (!image) throw fault('JXL_INTERNAL', 'photo-whole-search:measure');\n        selectedScore = (yield* scoreFile(bytes, image, {...WANT_S2, exact: true})).ssimulacra2;\n      }", "      if (!Number.isFinite(selectedScore)) throw fault('JXL_INTERNAL', 'photo-whole-search:measure');");
    text = sub(text, '        if (readingIntent === undefined && out instanceof Uint8Array && m) shownImages.set(out, m);\n', '');
  }
  if (path.endsWith('/photo-low.mjs')) {
    text = sub(text, "export function lowWholePhoto(data, width, height, {colorSpace = 'srgb', signal, smooth, v6 = false, route = null} = {}) {", "export function lowWholePhoto(data, width, height, {colorSpace = 'srgb', signal, smooth} = {}) {\n  const v6 = true, route = null;");
    text = sub(text, 'export function* lowPhotoPictureSteps(data, width, height, {quality, effort, observe = null, color = {}, split = true, screen, smooth, lowFilteredQuality, lowFilteredOther, lowBoth = false, lowHighQ = false, v6 = false, chooseLfGroup}) {\n  lowFilteredQuality = filteredPredictionFor(lowFilteredQuality, width, height);', 'export function* lowPhotoPictureSteps(data, width, height, {quality, observe = null, color = {}, split = true, smooth, chooseLfGroup}) {\n  const effort = 5, screen = undefined, lowFilteredQuality = undefined, lowFilteredOther = undefined, lowBoth = false, lowHighQ = false, v6 = true;');
    text = sub(text, 'function* pictureSteps(data, width, height, quality, effort, images, color, split, screen, smooth, lowFilteredQuality, v6 = false, other = undefined, lowBoth = false, chooseLfGroup, lowHighQ = false) {', 'function* pictureSteps(data, width, height, quality, _effort, images, color, split, _screen, smooth, _lowFilteredQuality, _v6, _other, _lowBoth, chooseLfGroup) {\n  const effort = 5, screen = undefined, lowFilteredQuality = undefined, v6 = true, other = undefined, lowBoth = false, lowHighQ = false;');
    text = sub(text, 'function* filteredSteps(data, width, height, quality, effort, best, control, images, color, smooth, lowFilteredQuality, lowHighQ = false, smoothDc = false) {', 'function* filteredSteps(data, width, height, quality, _effort, best, control, images, color, smooth) {\n  const effort = 5, lowFilteredQuality = undefined, lowHighQ = false, smoothDc = false;');
    text = sub(text, "export function* lowOtherPhotoSteps(data, width, height, {quality, filter, colorSpace = 'srgb', effort = 4, observe = null}) {", "export function* lowOtherPhotoSteps(data, width, height, {quality, filter, colorSpace = 'srgb', observe = null}) {\n  const effort = 5;");
    text = sub(text, 'const gaborishQualities = (quality, smooth, lowFilteredQuality, other) => {\n  const q = lowFilteredQuality ?? filteredQuality(quality, smooth);\n  return other === undefined || other === q ? [q] : [q, other];\n};', 'const gaborishQualities = (quality, smooth) => [filteredQuality(quality, smooth)];');
  }
  if (path.endsWith('/photo-v6.mjs')) {
    text = sub(text, '  if (effort <= 3 || color && !blocks8) return yield* pictureSteps(', '  if (color && !blocks8) return yield* pictureSteps(');
    text = sub(text, '  let hurry = false;', '  const hurry = false;');
    text = sub(text, '      if (typeof value === \'number\' && reply) hurry = true;\n', '');
    text = sub(text, "    if (gpu) { made = yield* overlapped(picture(8, 'prelearn'), below); hurry ||= made.hurry; }", "    if (gpu) { made = yield* overlapped(picture(8, 'prelearn'), below); }");
  }
  if (path.endsWith('/unified-deadzone-map.mjs')) {
    text = subAll(text, 'journaling()', 'false');
    if (process.env.JXL_TEACH !== '1') {
      text = sub(text, "    const gateOff = (typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true) && globalThis.__RAPIER_JXL_DZ_GATE === false;", '    const gateOff = false;');
      text = sub(text, "    const e9On = effort >= 9 && !((typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true) && globalThis.__RAPIER_JXL_E9_EARNS === false);", '    const e9On = effort >= 9;');
    }
  }
  if (path.endsWith('/photo-v6-search.mjs')) {
    text = sub(text, '    if (!s2Admitted(plan, width, height)) return deeperFloor(floor, effort);\n', '');
  }
  if (path.endsWith('/photo-hdr.mjs')) {
    text = sub(text, "import {photoXYBSteps, gaborishPlanes, xybScanReading, XYB_TABLES} from './photo-xyb.mjs';",
      "import {photoXYBSteps, gaborishPlanes, XYB_TABLES} from './photo-xyb.mjs'; const xybScanReading = null;");
    text = sub(text, "import {hdrSpace, srgbLight, hdrAlpha, hdrNits, hdrViews, hdrScorers, hdrDomain, pu21Levels} from './hdr-look.mjs';",
      "import {hdrSpace, srgbLight, hdrAlpha, hdrNits, hdrViews, hdrScorers, hdrDomain} from './hdr-look.mjs'; const pu21Levels = null;");
    text = sub(text, "import {flatSamples, CAPTURE_FLAT} from './screen-samples.mjs';", 'const flatSamples = null, CAPTURE_FLAT = 0;');
    text = sub(text, "import {captureDeepLeaves} from './capture-kernels.mjs';", 'const captureDeepLeaves = null;');
    text = sub(text, '    const own = effort > 1 ? yield* exact(effort) : cheap;', '    const own = yield* exact(effort);');
    text = sub(text, '  const small = effort >= 6 || width * height < SMALL_PIXELS;\n  if (effort > 1 && (small || graphic(data, width, height))) {', '  if (true) {');
    text = sub(text, '  const measuring = effort >= 6, measured = (measuring || width * height <= SMALL_PIXELS) && !!note;', '  const measuring = true, measured = !!note;');
    text = sub(text, '  const weights = !measuring && !clear && samples.exponentBits ? lumaWeights() : null;', '  const weights = null;');
    text = sub(text, '  if (weights && !retainPre) xybScanReading(data, width, height, sampleSpec);\n', '');
    text = sub(text, '  const start = weights ? predictedQuality(quality, reading / (width * height))\n    : curve && !measuring && !clear ? integerQuality(quality) : Math.min(100, quality + boostFor(quality));', '  const start = Math.min(100, quality + boostFor(quality));');
    text = sub(text, '    const limit = measuring ? 6 : 10;', '    const limit = 6;');
    text = sub(text, '    if (pass && (measuring || fail)) {', '    if (pass) {');
  }
  if (path.endsWith('/lossy.mjs')) {
    text = sub(text, "import {inspectPixels, nativeSteps} from './lossless.mjs';", "import {nativeSteps} from './lossless.mjs'; const inspectPixels = null;");
    text = sub(text, '  const {shape = inspectPixels(rgba, width, height, {palette: false}), colorSpace} = options;', '  const {shape, colorSpace} = options;');
  }
  if (path.endsWith('/v7/low-intent-quality.mjs')) {
    text = sub(text, "import {inspectPixels, shapeResult, shapeScanNext, shapeFloors} from '../lossless.mjs';",
      "import {inspectPixels, shapeFloors} from '../lossless.mjs'; const shapeResult = null, shapeScanNext = null;");
    text = sub(text, "  const carried = (typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) ? null : carriedFacts(data, width * height);\n  const shape = !(typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) && carried ? shapeResult(structuredClone(carried.scan)) : inspectPixels(data, width, height);\n  const stats = !(typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) && carried ? structuredClone(carried.gradient) : {sum: 0, n: 0};\n  if ((typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) || !carried) gradientRows(stats, data, width, height, 1, height);",
      '  const shape = inspectPixels(data, width, height), stats = {sum: 0, n: 0};\n  gradientRows(stats, data, width, height, 1, height);');
  }
  if (path.endsWith('/photo-whole-search.mjs')) {
    text = sub(text, "import {inspectPixels} from './lossless.mjs';", 'const inspectPixels = null;');
    text = sub(text, "      if (c && retainFloor && (exact.has(c) || c.length * 8 >= EXACT_BITS * width * height || (options.palette ?? (yield* unit('whole-palette-10', () => Boolean(inspectPixels(data, width, height, {opacity: false}).palette)))))) {",
      '      if (c && retainFloor && (exact.has(c) || c.length * 8 >= EXACT_BITS * width * height || Boolean(options.palette))) {');
    text = sub(text, "        const hasPalette = retainExact ? (palette !== undefined ? Boolean(palette)\n          : (yield* unit('whole-palette', () => Boolean(inspectPixels(data, width, height, {opacity: false}).palette)))) : false;",
      '        const hasPalette = retainExact ? Boolean(palette) : false;');
    if (process.env.JXL_TEACH !== '1') {
      text = sub(text, "import {maskEnergy, maskWeights, perceptualMaskField} from './photo-mask.mjs';",
        "import {maskEnergy, maskWeights} from './photo-mask.mjs'; const perceptualMaskField = null;");
      text = sub(text, "import {maskChroma} from './photo-mask-chroma.mjs';", 'const maskChroma = null;');
      text = sub(text, 'function wholeProvider(prepared, signal, device = false, banded = false, unsaturatedMask = false, octile = false, phoneRoute = false, defaultRecipe = null) {',
        'function wholeProvider(prepared, signal, device = false, banded = false, _unsaturatedMask = false, _octile = false, phoneRoute = false, defaultRecipe = null) {\n  const unsaturatedMask = false, octile = false;');
    }
  }
  if (path.endsWith('/lossless.mjs')) {
    text = sub(text, "        if (!(typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) && !opacity) {", '        if (false) {');
    text = sub(text, "        if ((typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) || opacity) {", '        if (true) {');
    text = sub(text, "        if ((typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) || opacity || allOpaque || allGrey || floor?.colour === 3) {", '        if (true) {');
    text = sub(text, "  if ((typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true)) throw wasmRequired();", '  if (true) throw wasmRequired();');
  }
  if (path.endsWith('/lossy-sections.mjs')) {
    text = sub(text, 'const EXTRA = new Uint8Array(ALPHABET);\nfor (let s = 1; s < MIN_RUN_SYMBOL; s++) EXTRA[s] = s - 1;\nfor (let s = MIN_RUN_SYMBOL + 16; s < ALPHABET; s++) EXTRA[s] = s - (MIN_RUN_SYMBOL + 12);', 'const EXTRA = null;');
    text = sub(text, 'export function* lossySections(rgba, width, height, quality, shape, lengthOnly = false) {', 'export function* lossySections(rgba, width, height, quality, shape) {\n  const lengthOnly = false;');
  }
  if (path.endsWith('/vardct-header.mjs')) {
    text = sub(text, "  const {width, height, alpha, xyb, progression, noiseLut} = jpeg, auxiliary = (typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) ? null : jpeg.auxiliary, splineBits = (typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) ? null : jpeg.splineBits, useDCFrame = !(typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) && jpeg.useDCFrame;",
      '  const {width, height, alpha, auxiliary, xyb, progression} = jpeg, noiseLut = null, splineBits = null, useDCFrame = false;');
    text = subAll(text, "((typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) ? 0 : [1, 2, 4, 8].indexOf(jpeg.upsampling ?? 1))", '0');
    text = sub(text, "  return fast || (!(typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) && image.useDCFrame) || blocksTotal < 256 ? 0", '  return fast || blocksTotal < 256 ? 0');
  }
  if (path.endsWith('/parallel-drive.mjs')) {
    text = sub(text, " 'effort-ten': ['data'], 'effort-ten-tree': ['data'],", '');
  }
  if (path.endsWith('/photo-split.mjs')) {
    text = sub(text, '      const prepacked = cachedFloor && assembleFloorBand(cachedFloor, null, band.top, band.height);', '      const prepacked = null;');
    text = sub(text, '    const ownAssembled = cachedFloor && assembleFloorBand(cachedFloor, data, bands[0].top, bands[0].height);', '    const ownAssembled = null;');
    text = sub(text, '    const coding = mapFallback ? complete(mapCodingSteps(counts, shape, mapFallback)) : splitCoding(counts, shape, plans.length === 1);', '    const coding = splitCoding(counts, shape, true);');
    text = sub(text, '      if (plans.length > 1 && sameClusters(shape.clusters, plans[1].clusters)) ac = {coding, results};', '');
    text = subAll(text, 'extraClusters.length', '0');
  }
  if (path.endsWith('/photo-still-extras.mjs')) {
    text = sub(text, "import {encodePhotoSteps as encodeOrdinaryPhotoSteps} from './photo.mjs';", 'const encodeOrdinaryPhotoSteps = null;');
    text = sub(text, "import {losslessSteps, nativeSteps} from './lossless.mjs';", 'const losslessSteps = null, nativeSteps = null;');
    text = sub(text, "  if (gaborish && effort <= 3) { yield 0; return complete(photoXYBSteps(data, width, height, quality, {...v6, fast: true, fastBand: true})); }\n  if (gaborish) return yield* photoXYBBands(data, width, height, quality, {...v6, ...GABORISH});",
      '  if (true) return yield* photoXYBBands(data, width, height, quality, {...v6, ...GABORISH});');
    text = sub(text, "  if (effort < 3 || !samples.native8 || quality >= 100 || extras || options.orientation !== undefined || colorSpace !== 'srgb') return bytes;\n  const lower = yield* steps(data, width, height, {...call, effort: effort >= 6 ? 5 : 2});\n  return lower.length < bytes.length ? lower : bytes;",
      '  return bytes;');
    text = sub(text, "  if (!samples.native8) return yield* nativeSteps(data, width, height, {quality, samples, effort});\n  if (quality >= 100) return yield* losslessSteps(data, width, height, {colorSpace, fast: effort < 2});\n  if (effort >= 4 && !extras && options.orientation === undefined && colorSpace === 'srgb' && preferXYB(data, width, height))\n    return yield* encodeOrdinaryPhotoSteps(data, width, height, {quality, effort});\n", '');
  }
  if (path.endsWith('/photo-unified-measure.mjs')) {
    text = subAll(text, 'journaling()', 'false');
    text = subAll(text, 'plan?.known', 'false');
  }
  if (path.endsWith('/photo-look-meter.mjs')) {
    text = sub(text, "import {rebuildRows} from './band-rows.mjs';", 'const rebuildRows = null;');
    text = sub(text, '  const pixels = width * height, pyrHeight = planPyramid25(width, height, METER.display.ppd).pyrHeight;\n  const streams = [null, null], done = [false, false];',
      '  const pixels = width * height;\n  const streams = [null], done = [false];');
    text = sub(text, '        ...(linearInput && {linearInput: true}), ...(slot && {coarse: true})});',
      '        ...(linearInput && {linearInput: true})});');
    text = sub(text, '    scoreBounded(shown, minJod) {\n      if (minJod > 0 && pyrHeight) {\n        const upper = run(1, shown);\n        if (upper < minJod) return {jod: upper, earlyExit: true};\n      }\n      return {jod: run(0, shown), earlyExit: false};\n    },\n    release() { released = true; for (let i = 0; i < 2; i++) { streams[i]?.release(); streams[i] = null; done[i] = false; } },',
      '    release() { released = true; streams[0]?.release(); streams[0] = null; done[0] = false; },');
    text = sub(text, 'const TILE = Object.freeze({side: 1024, under: 0.49, join: 8});', 'const TILE = /* @__PURE__ */ Object.freeze({side: 1024, under: 0.49, join: 8});');
    text = sub(text, 'export const meterTiles = (width, height) => {', 'export const meterTiles = null; const _unusedMeterTiles = (width, height) => {');
    text = sub(text, 'const pools = new Map();', 'const pools = /* @__PURE__ */ new Map();');
  }
  if (path.endsWith('/lf-coding.mjs')) {
    text = sub(text, "import {planeModel, planeModelOf, planeTreeSteps, weightedTrees} from './capture-trees.mjs';",
      "import {planeModel, weightedTrees} from './capture-trees.mjs'; const planeModelOf = null, planeTreeSteps = null;");
    text = sub(text, 'const stepped = planes => journaling() && planes.reduce((n, p) => n + p.w * p.h, 0) >= STEP_SAMPLES;', 'const stepped = () => false;');
    text = sub(text, 'function* own(planes, steps) { return stepped(planes) ? yield* steps : complete(steps); }', 'function* own(_planes, steps) { return complete(steps); }');
    text = sub(text, '  const step = stepped(planes) ? unit : ran;', '  const step = ran;');
    text = sub(text, '  const learn = learnOptions(options), hit = step === ran && learnedLfStream(planes, data, learn, fallback, together);',
      '  const learn = learnOptions(options), hit = learnedLfStream(planes, data, learn, fallback, together);');
    text = sub(text, "  for (let i = 0; i < planes.length; i++) models.push(step === unit ? yield* stage('lf-tree', () => planeTreeSteps(data[i], planes[i].w, planes[i].h, learn, references(i)))\n    : planeModel(data[i], planes[i].w, planes[i].h, learn, references(i)));",
      '  for (let i = 0; i < planes.length; i++) models.push(planeModel(data[i], planes[i].w, planes[i].h, learn, references(i)));');
    text = sub(text, '    const chosen = form(readAll(models).map((model, i) => model?.pieceValue ? model : planeModelOf(data[i], planes[i].w, planes[i].h, model, references(i))));',
      '    const chosen = form(readAll(models));');
    text = sub(text,
      '  if (step === ran) {\n    retainLearnedLfStream(planes, data, learn, fallback, together, chosen);\n    if (treeKey) retainLearnedLfByTrees(planes, data, treeKey, fallback, together, chosen);\n    if (activeCrossStreams && learn.ans && learn.crossAns && ANS_CROSS && !(smallPictures() && planes.reduce((n, p) => n + p.w * p.h, 0) <= 3072)) activeCrossStreams.set(treeSig, chosen);\n  }',
      '  retainLearnedLfStream(planes, data, learn, fallback, together, chosen);\n  if (treeKey) retainLearnedLfByTrees(planes, data, treeKey, fallback, together, chosen);\n  if (activeCrossStreams && learn.ans && learn.crossAns && ANS_CROSS && !(smallPictures() && planes.reduce((n, p) => n + p.w * p.h, 0) <= 3072)) activeCrossStreams.set(treeSig, chosen);');
    text = sub(text, "const helpedLf = (typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) ? () => false : planes => !journaling() && !stepped(planes) && offloading('score-band') && offloadWorkers() >= 1;",
      "const helpedLf = () => offloading('score-band') && offloadWorkers() >= 1;");
  }
  if (path.endsWith('/v7/kept-look.mjs')) {
    text = sub(text, 'const WHOLE = Object.freeze({banded: false});\n', '');
    text = sub(text, "export function* keptLookSteps({data, width, height, colorSpace: space = 'srgb', colorEncoding, icc}, image, signal, arithmetic = 'binary64') {",
      "export function* keptLookSteps({data, width, height, colorSpace: space = 'srgb', colorEncoding, icc}, image, signal) {\n  const arithmetic = 'binary64';");
  }
  if (path.endsWith('/v7/still.mjs')) {
    text = sub(text, 'async function encodeOwned(input, options, helpers, {codec, target, webgpu, maxPixels, journal, fit, lexer, carried = {}, isRapier = false, jpeg, owned}, reader, region) {',
      'async function encodeOwned(input, options, helpers, {codec, webgpu, maxPixels, lexer, carried = {}, owned}, reader) {\n  const target = undefined, journal = undefined, fit = undefined, isRapier = true, jpeg = undefined, region = undefined;');
    text = sub(text, '  const asked = codec.qualityIntent !== undefined && codec.quality < 100 && codec.effort < MEASURED_EFFORT && features === undefined && target === undefined;',
      '  const asked = false;');
    text = sub(text, '      if (activeCodec.quality === 100 || activeCodec.effort >= STILL_MEASURED_EFFORT || !admitSampleFormat(d, {...desc, ...activeCodec}).native8) {',
      '      if (true) {');
    text = sub(text, 'async function encodePicture(picture, codec, hooks, helpers, webgpu, intent, selected, route = intent) {',
      'async function encodePicture(picture, codec, hooks, helpers, webgpu, intent, selected) {\n  const route = intent;');
    text = sub(text, '  const onSelected = route === null ? undefined : found => { facts = found; };',
      '  const onSelected = found => { facts = found; };');
    text = sub(text, '  if (route === null) {', '  if (false) {');
    text = sub(text, '  const helperFloor = !lossy && settings.effort === 10 ? EFFORT_TEN_HELPERS : undefined;', '  const helperFloor = undefined;');
    text = sub(text, '  const exactTen = !lossy && settings.effort === EXACT_GPU_EFFORT, eight = data instanceof Uint8Array || data instanceof Uint8ClampedArray;',
      '  const exactTen = false, eight = data instanceof Uint8Array || data instanceof Uint8ClampedArray;');
    text = sub(text, '  if (helpers?.pool && !lettered && (low || settings.effort !== 1) && width * height >= (helperFloor ?? HELPER_PIXELS)) {',
      '  if (helpers?.pool && !lettered && width * height >= HELPER_PIXELS) {');
    text = sub(text, '  return helpers && !lettered && (low || settings.effort !== 1) ?', '  return helpers && !lettered ?');
  }
  if (path.endsWith('/capture-codec.mjs')) {
    text = sub(text, 'export const captureCompareLevel = effort => effort === 1 ? {[CAPTURE_LEVEL]: L1_COMPARE} : null;', 'export const captureCompareLevel = () => null;');
  }
  if (path.endsWith('/v7/capture-region-look.mjs')) {
    text = sub(text, "    coder === 'ycbcr' ? 1 : 0, coder === 'standalone' ? 1 : 0, effort >= 4 ? 1 : 0];",
      "    coder === 'ycbcr' ? 1 : 0, coder === 'standalone' ? 1 : 0, 1];");
  }
  if (process.env.JXL_TEACH !== '1' && path.endsWith('/int-phone.mjs')) {
    text = sub(text, "import {maskChromaThresholds} from './photo-mask-chroma.mjs';", 'const maskChromaThresholds = null;');
    text = sub(text, 'export function ipBlockDeadZonesQ16(layout, stride, baseDead, deadzoneMap, gentleChromaDz, decoupled = false) {',
      'export function ipBlockDeadZonesQ16(layout, stride, baseDead, deadzoneMap, gentleChromaDz) {\n  const decoupled = false;');
  }
  if (path.endsWith('/photo-v6-planes.mjs')) {
    text = sub(text, "      if (plan.known && !plan.fits) throw fault('JXL_MEMORY', 'over memory reservation');\n", '');
    text = sub(text, '  const retain = !whole && !plan.known &&', '  const retain = !whole &&');
  }
  if (path.endsWith('/photo-v6-search.mjs')) {
    text = sub(text, "  if (plan.known && !plan.fits) throw fault('JXL_MEMORY', 'over memory reservation');\n", '');
  }
  if (path.endsWith('/photo-whole-search.mjs')) {
    text = subAll(text, '!plan.known', 'true');
  }
  if (path.endsWith('/capture-codec.mjs')) {
    text = sub(text, 'const wholeOf = new WeakMap();', 'const wholeOf = /* @__PURE__ */ new WeakMap();');
    text = sub(text, "        const groupOut = written ? written[g] : !(typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__ === true) && !(typeof __RAPIER_JXL_UPLOAD__ !== 'undefined' && __RAPIER_JXL_UPLOAD__ === true) && L.deviceTrees && !frame && !rows && !false\n          ? yield* requestsOf(groupSectionsSteps(groupSection(w, h, coding), pixels, pStride, px + x, py + y, w, h, shape, coding)) : yield* unit('group', () => {",
      "        const groupOut = written ? written[g] : yield* unit('group', () => {");
    text = sub(text, 'const tasked = (coding, frame, rows, placement) => !!L.groupTasks && coding.helpers && !frame && !rows && true && !coding.trace && !coding.onPredictor && !placement.prefix && !false;',
      'const tasked = () => false;');
  }
  if (path.endsWith("/v7/ordinary-still-window.mjs")) {
    text = sub(text, "import {photoWindow} from './capture-region-look.mjs';", "const photoWindow = null;");
    text = sub(text, "import {captureWindowVulnerability} from '../capture-kernels.mjs';", "const captureWindowVulnerability = null;");
    text = sub(text, "import {lowPhotoWindow} from '../photo-low.mjs';", "const lowPhotoWindow = null;");
    text = sub(text, "import {photoXYBBands} from '../photo-bands.mjs';", "const photoXYBBands = null;");
    text = sub(text, "import {photoCoefficientSteps, coeffLookSettle} from '../photo-dct.mjs';", "import {coeffLookSettle} from '../photo-dct.mjs'; const photoCoefficientSteps = null;");
    text = sub(text, "import {settleSampledLook} from '../photo-sampled-look.mjs';", "const settleSampledLook = null;");
    text = sub(text, "import {smoothPhoto, smoothDecides} from './low-photo.mjs';", "const smoothPhoto = null, smoothDecides = null;");
    text = sub(text, "import {rebuildShown, rebuildPicture} from '../photo-rebuild.mjs';", "const rebuildShown = null, rebuildPicture = null;");
    text = sub(text, "import {lookReference, lookReferenceLinear, lookWhole, lookTiles, lookTileStream, prepareLook, over, overFrom} from '../photo-look.mjs';", "import {prepareLook} from '../photo-look.mjs'; const lookReference = null, lookReferenceLinear = null, lookWhole = null, lookTiles = null, lookTileStream = null, over = null, overFrom = null;");
    text = sub(text, "import {sampleThreads} from '../photo-look-meter.mjs';", "const sampleThreads = null;");
    text = sub(text, "import {finitePlanes} from '../ssimulacra2-input.mjs';", "const finitePlanes = null;");
    text = sub(text, "import {packFloorStrip, saveFloorStrips, clearFloorStrips} from '../photo-split.mjs';", "const packFloorStrip = null, saveFloorStrips = null, clearFloorStrips = null;");
    text = sub(text, "import {measuredTarget} from '../photo-browser-margin.mjs';", "const measuredTarget = null;");
    text = sub(text, "import {NATIVE_STILL_CALIBRATION, filteredStillQuality, coeffLookPadding} from './native-still-prediction.mjs';", "import {NATIVE_STILL_CALIBRATION, coeffLookPadding} from './native-still-prediction.mjs'; const filteredStillQuality = null;");
    text = sub(text, "import {joinedBand, ownedStrip} from '../band-rows.mjs';", "const joinedBand = null, ownedStrip = null;");
    text = sub(text, "onCallEnd(() => { callVulnWindows = new WeakMap(); }, () => { callVulnWindows = new WeakMap(); });\n", "");
    text = sub(text, "export function ownedStillWindow(decision, effort, intent) {", "export const ownedStillWindow = () => false; function _unusedOwnedStillWindow(decision, effort, intent) {");
    text = sub(text, "export const needsWideWindow = ", "export const needsWideWindow = () => false; const _unusedNeedsWideWindow = ");
    text = sub(text, "export function needsStillWindow(decision, effort, intent) {", "export const needsStillWindow = () => false; function _unusedNeedsStillWindow(decision, effort, intent) {");
    text = sub(text, "export function releaseSharedWindowState(sharedState) {", "export const releaseSharedWindowState = () => {}; function _unusedReleaseSharedWindowState(sharedState) {");
    text = sub(text, "export const ordinaryStillWindow = ", "export const ordinaryStillWindow = null; const _unusedOrdinaryStillWindow = ");
    text = sub(text, "export function ordinaryStillWindowNow(intent, picture, decision, effort, signal, cap = null, then = reading => reading) {", "export const ordinaryStillWindowNow = () => null; function _unusedOrdinaryStillWindowNow(intent, picture, decision, effort, signal, cap = null, then = reading => reading) {");
    text = sub(text, "export const earlierStillWindow = ", "export const earlierStillWindow = null; const _unusedEarlierStillWindow = ");
    text = sub(text, "export function stillFloorNow(intent, picture, decision, signal, effort, sharedState = null) {", "export const stillFloorNow = null; function _unusedStillFloorNow(intent, picture, decision, signal, effort, sharedState = null) {");
    text = sub(text, "export function stillFloorSync(intent, picture, decision, signal, effort) {", "export const stillFloorSync = null; function _unusedStillFloorSync(intent, picture, decision, signal, effort) {");
    text = sub(text, "export const stillFloor = ", "export const stillFloor = null; const _unusedStillFloor = ");
    text = sub(text, "function stillWindowNow(intent, picture, decision, effort, signal, wide, cap = null, sharedState = null) {\n  const reads = new Map(), out = stillWindowRead(intent, picture, decision, effort, signal, wide, cap, sharedState, reads);\n  const score = reads.get(out);\n  return score === undefined ? out : {...out, windowRead: {quality: out.quality, lowFilteredQuality: out.lowFilteredQuality, score}};\n}", "function stillWindowNow(intent, picture, decision, effort, signal) {\n  return decision?.coeffLand ? sampledSettleNow(intent, picture, decision, effort, signal) : decision;\n}");
    text = sub(text, "function retainedStillWindow(intent, picture, decision, effort, signal, sharedState = null, coded = effort) {", "const retainedStillWindow = null; function _unusedRetainedStillWindow(intent, picture, decision, effort, signal, sharedState = null, coded = effort) {");
  }
  if (path.endsWith("/v7/ordinary-still-policy.mjs")) {
    text = sub(text, "import {needsStillWindow, ownedStillWindow, ordinaryStillWindow, ordinaryStillWindowNow, windowsReady, releaseWindows, windowsNow, stillWindowNow, retainedStillWindow, releaseSharedWindowState} from './ordinary-still-window.mjs'; const needsWideWindow = null, earlierStillWindow = null, stillFloor = null, stillFloorSync = null, stillFloorNow = null;", "import {windowsReady, releaseWindows, windowsNow, stillWindowNow} from './ordinary-still-window.mjs'; const needsStillWindow = () => false, ownedStillWindow = () => false, ordinaryStillWindow = null, ordinaryStillWindowNow = () => null, retainedStillWindow = null, releaseSharedWindowState = () => {}, needsWideWindow = null, earlierStillWindow = null, stillFloor = null, stillFloorSync = null, stillFloorNow = null;");
    text = sub(text, "import {nativeStillPrediction, filteredStillQuality, NATIVE_STILL_CALIBRATION, usesCoeffLookLanding} from './native-still-prediction.mjs'; const alphaStillQuality = null, ALPHA_OPAQUE = null;", "import {nativeStillPrediction, NATIVE_STILL_CALIBRATION, usesCoeffLookLanding} from './native-still-prediction.mjs'; const filteredStillQuality = null, alphaStillQuality = null, ALPHA_OPAQUE = null;");
    text = sub(text, "const GRAIN_INTENT = /* @__PURE__ */ Object.freeze({", "const GRAIN_INTENT = null && Object.freeze({");
    text = sub(text, "const grainIntent = (intent, f, effort, still) => {", "const grainIntent = intent => intent, _unusedGrainIntent = (intent, f, effort, still) => {");
    text = sub(text, "const sharesLowPicture = (intent, facts, effort, {filteredStill, wide}) =>", "const sharesLowPicture = () => false, _unusedSharesLowPicture = (intent, facts, effort, {filteredStill, wide}) =>");
    text = sub(text, "  const filtered = q => filteredStill ? filteredStillQuality(intent, facts, q, commonLow ? 3 : effort, jpeg) : undefined;", "  const filtered = () => undefined;");
    text = sub(text, "  if (!(typeof __RAPIER_JXL_UPLOAD__ !== 'undefined' && __RAPIER_JXL_UPLOAD__ === true) && landsAtEffort(effort) && commonLow && curve < 100 && decisionFacts.blocks) {", "  if (false) {");
    text = sub(text, "  const windowed = usesRegionalCalibration(intent, effort) || ownedStillWindow({route: 'photo', quality: curve, facts}, effort, intent);", "  const windowed = false;");
    text = sub(text, "export const lowerOf = (reading, earlier) => {", "export const lowerOf = null; const _unusedLowerOf = (reading, earlier) => {");
    text = sub(text, "export function earlierStill(intent, picture, capabilities, decision) {", "export const earlierStill = null; function _unusedEarlierStill(intent, picture, capabilities, decision) {");
    text = sub(text, "export const firstStill = ", "export const firstStill = null; const _unusedFirstStill = ");
    text = sub(text, "export const lowerOfEarlier = (reading, earlier, first) => {", "export const lowerOfEarlier = null; const _unusedLowerOfEarlier = (reading, earlier, first) => {");
    text = sub(text, "export const needsFloor = (decision, effort, intent) => {", "export const needsFloor = () => false; const _unusedNeedsFloor = (decision, effort, intent) => {");
    text = sub(text, "function nativeNow(intent, picture, native, effort, signal, floor = stillFloorNow) {", "function nativeNow(intent, picture, native, effort, signal) { if (true) return stillWindowNow(intent, picture, native.decision, effort, signal);");
    text = sub(text, "    if (filteredStill && needsStillWindow(decision, capabilities.effort, intent)) {", "    if (false) {");
  }
  if (path.endsWith("/v7/native-still-prediction.mjs")) {
    text = sub(text, "const LOW_NEED = /* @__PURE__ */ Object.freeze({", "const LOW_NEED = null && Object.freeze({");
    text = sub(text, "function lowNeed(intent, facts, reading, effort) {", "const lowNeed = (_i, _f, reading) => reading; function _unusedLowNeed(intent, facts, reading, effort) {");
    text = sub(text, "export function filteredStillQuality(intent, facts, quality, effort) {", "export const filteredStillQuality = null; function _unusedFilteredStillQuality(intent, facts, quality, effort) {");
  }
  if (path.endsWith("/v7/still-photo-target.mjs")) {
    text = sub(text, "import {fastShapeEffort5Steps} from './still-whole-low.mjs';", "const fastShapeEffort5Steps = null;");
    text = sub(text, "import {smoothPhoto} from './low-photo.mjs';", "const smoothPhoto = null;");
    text = sub(text, "  const singleSmall = smallLanding(width, height, settings.effort);", "  const singleSmall = false;");
  }
  if (path.endsWith("/photo-v6.mjs")) {
    text = sub(text, "import {photoXYBBands, photoFastBands, photoFastImage} from './photo-bands.mjs';", "import {photoXYBBands, photoFastImage} from './photo-bands.mjs'; const photoFastBands = null;");
    text = sub(text, "    if (!hurry && bytes) return bytes;\n    const late = yield* share(pictureSteps(data, width, height, quality, 1, encodeCoefficients, undefined, color, undefined, memory, screen), 1, 1);\n    return bytes && bytes.length < late.length ? bytes : late;", "    return bytes;");
    text = sub(text, "    const best = floor7?.bytes ?? null;\n    v6Trace('hurried: effort 1');\n    const late = yield* share(pictureSteps(data, width, height, quality, 1, encodeCoefficients, undefined, color, undefined, memory, screen), 1, 1);\n    return best && best.length < late.length ? best : late;", "    return floor7?.bytes ?? null;");
    text = sub(text, "&& !screen ? yield* part(photoFastBands(data, width, height, quality, fastPic), 0, 2)", "&& false ? null");
    text = sub(text, "  if (effort <= 3 && color?.transform && !color.transform.gray) {", "  if (false) {");
    text = sub(text, "  if (!(typeof __RAPIER_JXL_UPLOAD__ !== 'undefined' && __RAPIER_JXL_UPLOAD__ === true) && (effort === 4 || effort === 5) && quality < 100 && !screen && color?.transform && !color.transform.gray && smallPicture(width, height)) {", "  if (false) {");
    text = sub(text, "  const commonUpload = (effort <= 5 && (effort >= 4 || !!color)) && quality < 100 && !screen && (!color || color.transform && !color.transform.gray);", "  const commonUpload = false;");
  }
  if (path.endsWith("/parallel-serve.mjs")) {
    text = sub(text, "import {captureGroupBytes, captureSingleCandidateBytes} from './capture-codec.mjs';", "import {captureSingleCandidateBytes} from './capture-codec.mjs'; const captureGroupBytes = null;");
    text = sub(text, "    if (task.kind === 'band' || task.kind === 'fast-band') {", "    if (task.kind === 'band') {");
    text = sub(text, "      const result = task.kind === 'band' ? photoXYBBand(data.subarray(from * width * 4, to * width * 4), width, h, quality, {...picture, ...color, ...sdc}, y - from)\n        : complete(photoXYBSteps(data.subarray(y * width * 4, (y + h) * width * 4), width, h, quality, {...v6, fast: true, fastBand: true, ...sdc}));", "      const result = photoXYBBand(data.subarray(from * width * 4, to * width * 4), width, h, quality, {...picture, ...color, ...sdc}, y - from);");
    text = sub(text, "    if (task.kind === 'capture-group') {\n      const res = captureGroupBytes(task.pixels, task.stride, task.rect, task.level, task.shape, CAPTURE_TOOLS_COMPLETE);\n      const bytes = res;\n      return [{id, result: res}, [bytes.buffer]];\n    }\n", "");
  }
  if (path.endsWith("/parallel-drive.mjs")) {
    text = sub(text, "import {captureGroupBytes, captureSingleCandidateBytes} from './capture-codec.mjs';", "import {captureSingleCandidateBytes} from './capture-codec.mjs'; const captureGroupBytes = null;");
    text = sub(text, "  if (task.kind === 'fast-band') return `fast-band|${idOf(task.data)}|${task.width}|${task.quality}|${task.y}|${task.h}|${!!task.small}${task.smallDc ? '|d' : ''}${task.smoothDc ? '|s' : ''}`;\n", "");
    text = sub(text, "'fast-band': ['data', 'target'], ", "");
    text = sub(text, "    : task.kind === 'fast-band' ? {kind: 'fast-band', data: task.data, target: task.target, width: task.width, h: task.h, quality: task.quality, y: task.y, small: task.small, ...(task.smallDc && {smallDc: true}), ...(task.smoothDc && {smoothDc: true})}\n", "");
    text = sub(text, "(task.kind === 'band' || task.kind === 'fast-band')", "task.kind === 'band'");
    text = sub(text, "    async captureGroups({pixels, stride, rects, level, shape}) {\n      const n = rects.length, results = new Array(n), {helpers: limit, caller} = captureCoders(pool.limit);\n      let nextIdx = 0;\n      const workerLoop = async () => {\n        while (!ended && nextIdx < n) {\n          const i = nextIdx++;\n          const res = await pool.run(...rectangle('capture-group', pixels, stride, rects[i], {level, shape}));\n          if (res instanceof Uint8Array) results[i] = res;\n          else if (!ended && !pool.failure) results[i] = captureGroupBytes(pixels, stride, rects[i], level, shape, CAPTURE_TOOLS_COMPLETE);\n          else return;\n        }\n      };\n      const workers = Math.min(n, limit);\n      const done = Promise.all(Array.from({length: workers}, () => workerLoop()));\n      await new Promise(r => setTimeout(r, 0));\n      while (caller && !ended && !pool.failure && nextIdx < n) {\n        const i = nextIdx++;\n        results[i] = captureGroupBytes(pixels, stride, rects[i], level, shape, CAPTURE_TOOLS_COMPLETE);\n        if (nextIdx < n) await new Promise(r => setTimeout(r, 0));\n      }\n      await done;\n      return !ended && !pool.failure && results.every(r => r instanceof Uint8Array) ? results : null;\n    },\n", "");
  }
  if (path.endsWith("/job-drive.mjs")) {
    text = sub(text, "      else if (value?.offload === 'capture-groups') reply = await settle(offload.captureGroups(value));\n", "");
  }
  if (path.endsWith("/effort-job.mjs")) {
    text = sub(text, "      else if (step.value?.groups) reply = yield {offload: 'capture-groups', ...step.value.groups};\n", "");
  }
  if (path.endsWith("/capture-codec.mjs")) {
    text = sub(text, "export function captureGroupBytes(pixels, stride, {x, y, width, height}, level, shape, kit = CAPTURE_TOOLS_LEAN) {", "export const captureGroupBytes = null; function _unusedCaptureGroupBytes(pixels, stride, {x, y, width, height}, level, shape, kit = CAPTURE_TOOLS_LEAN) {");
  }
  if (path.endsWith("/v7/run-capture-photo.mjs")) {
    text = sub(text, "import {qualityLooks} from '../photo-region-search.mjs';", "const qualityLooks = null;");
    text = sub(text, "const policy = {qualityLooks, lexer: seedLexer,", "const policy = {lexer: seedLexer,");
  }
  if (path.endsWith("/photo-region-search.mjs")) {
    text = sub(text, "import {photoQualityMemo} from './photo-quality-cache.mjs';", "const photoQualityMemo = null;");
    text = sub(text, "export function qualityLooks(owned) {", "export const qualityLooks = null; function _unusedQualityLooks(owned) {");
    text = sub(text, "  const recipe = cropProbe && plainProbe && [data, width, r, crops, dx, dy, exactRects, colorSpace, frameQuality];", "  const recipe = null;");
  }
  if (path.endsWith("/v7/capture-photo-ladder.mjs")) {
    text = sub(text, "  const looks = policy.qualityLooks(input), release = holdCaptureMemory();", "  const release = holdCaptureMemory();");
    text = sub(text, ", photoScoreMemo: looks.scoreMemo", "");
    text = sub(text, "    if (level >= 6) {\n      if (level >= 9) candidates.push({look: looks.fine, ...engine, photoBlockEffort: 7});\n      candidates.push({look: looks.fine, ...engine, photoBlockEffort: level === 8 ? 7 : level});\n    }",
      "    if (level >= 9) candidates.push({...engine, photoBlockEffort: 7});\n    candidates.push({...engine, photoBlockEffort: level === 8 ? 7 : level});");
    text = sub(text, "  finally { release(); try { looks.destroy(); } catch (error) { if (!failed) throw error; } }", "  finally { release(); }");
    if (process.env.JXL_TEACH !== '1') {
      text = sub(text, "    const searched = ((typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true) && regionLexer()) ? Object.assign(table(settled), {\n      tight: state.size > 0 && [...state.values()].every(s => s.hi !== null && Number.isFinite(s.sHi) && s.sHi - s.floor < 0.65),\n    }) : table(settled);\n    // Write the settled readings unless the last file already held every region at them.\n    const held = last && new Map(last.asked), lexed = ((typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true) && regionLexer()) && candidates[0]?.lexedBlocks;\n    if (!held || [...state].some(([k, s]) => held.get(k) !== settled(k, s))) await write(settled);\n    if (lexed) await run({...coding, ...candidates[0], photoBlocks: lexed, photoAdmission: admission, regionQuality: searched});",
        "    const searched = table(settled), held = last && new Map(last.asked);\n    if (!held || [...state].some(([k, s]) => held.get(k) !== settled(k, s))) await write(settled);");
      text = sub(text, "  if (admission && best && !noPhotoExact && coding.lowerRegionQuality && !wholePhotoRoute?.complete && !(((typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true) && regionLexer()) && candidates.length === 1 && candidates[0]?.lexedBlocks && searched?.tight)) await run({...coding, ...candidates[0], ...(((typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true) && regionLexer()) && candidates[0]?.lexedBlocks && {photoBlocks: candidates[0].lexedBlocks}), photoAdmission: admission, regionQuality: coding.lowerRegionQuality});",
        "  if (admission && best && !noPhotoExact && coding.lowerRegionQuality && !wholePhotoRoute?.complete) await run({...coding, ...candidates[0], photoAdmission: admission, regionQuality: coding.lowerRegionQuality});");
      text = sub(text, "    const lexedBlocks = lexer && Object.assign((rows, width, height, opts) => {\n      ladderLexer = opts.wholePhotoRoute?.onLexerEvaluated ?? null;\n      return policy.regionPhotoFrameSteps(rows, width, height, {...opts, lexer});\n    }, {lexed: true});",
        "    const lexedBlocks = null;");
    }
  }
  if (path.endsWith("/v7/capture-photo-runner.mjs")) {
    text = sub(text, "const wholeSmall = (intent, region) => (data, width, rect, offGrid, colorSpace, ...rest) => {",
      "const wholeSmall = null, _unusedWholeSmall = (intent, region) => (data, width, rect, offGrid, colorSpace, ...rest) => {");
    text = sub(text, "    coding.regionQuality = reading(true);\n    // From effort LOOK_FROM each photo region takes one measured look (capture-region-look.mjs), mirror-padded to 256 px\n    // when its window or crop is smaller, probed from the reading its landing was fitted from (no smooth-chroma taper:\n    // from the tapered one 6 demo rows grew 1 to 19%); a whole photograph keeps the predicted reading, unprobed.\n    const effort = options.effort ?? 3;\n    coding.wholeQuality = wholeSmall(intent, coding.regionQuality);\n    if (effort >= LOOK_FROM) {\n      coding.regionQuality = lookingReader(intent, reading(false), {measureLarge: true, measured: Boolean(runPhoto) && effort >= MEASURED_EFFORT, effort, effortOne: coding.regionQuality});\n      if (runPhoto && effort >= 4 && effort < MEASURED_EFFORT)\n        coding.floorRegionQuality = lookingReader(intent, reading(false), {measureLarge: true, measured: false, effort: 3, effortOne: reading(true)});\n      // The measured ladder also tries a landing measured on every region (capture-region-look.mjs `full`), kept only\n      // where its file is smaller (capture-photo-ladder.mjs).\n      if (runPhoto && effort >= MEASURED_EFFORT) coding.lowerRegionQuality = lookingReader(intent, reading(false), {measureLarge: true, effort: MEASURED_EFFORT - 1, full: true});\n    }",
      "    const effort = options.effort ?? 3;\n    coding.regionQuality = lookingReader(intent, reading(false), {measureLarge: true, measured: true, effort});\n    coding.lowerRegionQuality = lookingReader(intent, reading(false), {measureLarge: true, effort: MEASURED_EFFORT - 1, full: true});");
  }
  if (process.env.JXL_TEACH !== '1' && path.endsWith("/photo-region-quality.mjs")) {
    text = sub(text, "import {rgbCoefficientSteps, photoCoefficientSteps} from './photo-dct.mjs';", "import {rgbCoefficientSteps} from './photo-dct.mjs'; const photoCoefficientSteps = null;");
    text = sub(text, "import {reconstructRGB, reconstructYCbCr} from './reconstruct-planes.mjs';", "const reconstructRGB = null, reconstructYCbCr = null;");
    text = sub(text, "import {TRANSFORMS} from './vardct-transforms.mjs';", "const TRANSFORMS = null;");
    text = sub(text, "import {isPlainLayout, splitRegionLayout, regionPlanImage} from './photo-rgb.mjs';", "const isPlainLayout = () => true, splitRegionLayout = null, regionPlanImage = null;");
    text = sub(text, "  const nonPlain = (typeof __RAPIER_JXL_TEACH__ === 'undefined' || __RAPIER_JXL_TEACH__ === true) && regionLexer() && (!isPlainLayout(layout) || Boolean(field || options?.deadzoneMap || ycbcr));", "  const nonPlain = false;");
    text = sub(text, "  const winLayout = nonPlain && layout && parts.length ? sliceWindowLayout(layout, bx0, by0, bw, bh) : null;", "  const winLayout = null;");
    text = sub(text, "  const winField = nonPlain && field && parts.length ? sliceWindowField(field, fStride, fRows, bx0, by0, bw, bh) : null;", "  const winField = null;");
    text = sub(text, "  const winDz = nonPlain && options?.deadzoneMap && parts.length ? sliceWindowField(options.deadzoneMap, fStride, fRows, bx0, by0, bw, bh) : null;", "  const winDz = null;");
    text = sub(text, "  if (nonPlain && parts.length && exactRects.length) {", "  if (false) {");
    text = sub(text, "    if (!nonPlain) {", "    if (true) {");
  }
  if (path.endsWith("/capture-photo.mjs")) {
    text = sub(text, "export const composeCapturePhoto=(...args)=>complete(composeCapturePhotoSteps(...args));", "export const composeCapturePhoto=null;");
    text = sub(text, "    const floorQuality=!UPLOAD&&!graphic&&!read.areas&&floorRegionQuality&&effort>=4&&effort<MEASURED_EFFORT?own(subjects,!!offGrid,r,floorRegionQuality).quality:undefined;", "    const floorQuality=undefined;");
    text = sub(text, "  let graphics=yield* unit('graphic-regions',()=>captureGraphicRegions(data,width,height,photoRects,exactRects,(typeof __RAPIER_JXL_PAGE_RECTS__==='undefined'||__RAPIER_JXL_PAGE_RECTS__===true)&&options.textComplete===true));", "  const graphics=[];");
    text = sub(text, "  if(graphics.length){\n    const covered=r=>graphics.reduce((s,g)=>{if(!g.palette)return s;const m=meet(r,g);return s+(m.width>0&&m.height>0?m.width*m.height:0);},0)>=HINTED*r.width*r.height;\n    regions=regions.filter(r=>!covered(r));graphics=graphics.filter(g=>!regions.some(r=>meets(g,r)));\n  }", "");
  }
  if (path.endsWith('/entropy.mjs')) {
    text = sub(text, "if (!(typeof __RAPIER_JXL_ENTROPY_LEAN__ !== 'undefined' && __RAPIER_JXL_ENTROPY_LEAN__ === true) && !journaling() && passes > 0 && kernel.assignMulti) {\n    const {k: finalK, chosen, freqs} = kernel.assignMulti(flat, clusters, symbolCosts, switchCost, assignments, passes);\n    const ctxs = flat.ctxs, n = ctxs.length, next = new Array(finalK);\n    for (let i = 0; i < finalK; i++) next[i] = {contexts: [], freqs: postMerge > 0 ? freqs.slice(i << 6, (i + 1) << 6) : null, bits: 0, last: 0, cost: -1};\n    for (let t = 0; t < n; t++) {\n      const ctx = ctxs[t], ni = chosen[t];\n      next[ni].contexts.push(ctx);\n      assignments[ctx] = ni;\n    }\n    clusters = next;\n  } else {\n    const remapScratch = new Int32Array(256);\n    for (let pass = 0; pass < passes; pass++) {\n      let changed = false;\n      const saved = yield* carried('pass', () => {\n      const n = flat.ctxs.length, k = clusters.length;\n      const res = kernel.assign(flat, clusters, symbolCosts, switchCost, assignments);\n      changed = res.changed;\n      const {chosen, freqs} = res, ctxs = flat.ctxs;\n      const next = [];\n      remapScratch.fill(-1, 0, k);\n      for (let i = 0; i < k; i++) {\n        let has = false;\n        for (let s = 0, b = i << 6; s < 64; s++) if (freqs[b + s]) { has = true; break; }\n        if (has) {\n          remapScratch[i] = next.length;\n          next.push({contexts: [], freqs: freqs.slice(i << 6, (i + 1) << 6), bits: 0, last: 0, cost: -1});\n        }\n      }\n      for (let t = n - 1; t >= 0; t--) {\n        const ctx = ctxs[t], ni = remapScratch[chosen[t]];\n        next[ni].contexts.push(ctx);\n        assignments[ctx] = ni;\n      }\n      clusters = next;\n      return null;\n      }, (typeof __RAPIER_JXL_UNSTEPPED__ !== 'undefined' && __RAPIER_JXL_UNSTEPPED__ === true) ? undefined : () => ({clusters: packClusters(clusters), assignments: assignments.slice(), changed}));\n      // A passed pass had a later one, so it changed an assignment.\n      if (saved === PASSED) continue;\n      if (!(typeof __RAPIER_JXL_UNSTEPPED__ !== 'undefined' && __RAPIER_JXL_UNSTEPPED__ === true) && saved !== null) { clusters = unpackClusters(saved.clusters); assignments.set(saved.assignments); changed = saved.changed; }\n      if (!changed) break;\n    }\n  }", "if (passes > 0) {\n    const {k: finalK, chosen, freqs} = kernel.assignMulti(flat, clusters, symbolCosts, switchCost, assignments, passes);\n    const ctxs = flat.ctxs, n = ctxs.length, next = new Array(finalK);\n    for (let i = 0; i < finalK; i++) next[i] = {contexts: [], freqs: postMerge > 0 ? freqs.slice(i << 6, (i + 1) << 6) : null, bits: 0, last: 0, cost: -1};\n    for (let t = 0; t < n; t++) {\n      const ctx = ctxs[t], ni = chosen[t];\n      next[ni].contexts.push(ctx);\n      assignments[ctx] = ni;\n    }\n    clusters = next;\n  }");
    text = sub(text, "headerAware = false, jpeg = null, kernels = null,", "headerAware = false, kernels = null,");
    text = sub(text, "headerAware: headerAware, jpeg: jpeg, kernels: kernels,", "headerAware: headerAware, kernels: kernels,");
    text = sub(text, "headerAware: true, jpeg, kernels: kernel,", "headerAware: true, kernels: kernel,");
    text = sub(text, " | (jpeg ? 8 : 0) | (headerAware ? 16 : 0) | (jpeg && shapedMerge ? 32 : 0);", " | (headerAware ? 16 : 0);");
    text = sub(text, "    const ansList = jpeg ? (top < (1 << 14) ? jpeg.configs : PHOTO_ANS_CONFIGS) : seedCap === 128 ? PHOTO_ANS_CONFIGS : ANS_CONFIGS;", "    const ansList = seedCap === 128 ? PHOTO_ANS_CONFIGS : ANS_CONFIGS;");
    text = sub(text, "    if (priced0 && !(jpeg && top >= 128)) return saveHit({config: ansList[priced0.index], freqs: priced0.tokens, extra: priced0.raw});", "    if (priced0) return saveHit({config: ansList[priced0.index], freqs: priced0.tokens, extra: priced0.raw});");
    text = sub(text, "    if (priced0) return saveHit(jpeg.high({config: ansList[priced0.index], freqs: priced0.tokens, extra: priced0.raw, cost: priced0.cost}, top, split, modelCost, shapedMerge && shapedCost));\n", "");
  }
  if (path.endsWith('/jpeg-kernels.mjs')) {
    text = sub(text, "assign(sparse, clusters, symbolBits, switchCost, prevAssign) {\n        const n = sparse.offsets.length - 1, k = clusters.length, kPad = (k + 7) & ~7;\n        const [inFreqs, symAt, tablesT, best, next, offsets, pairs, back, ctxs, prev, chosen, outFreqs, scratch] = alloc([\n          k * 256, symbolBits.byteLength, kPad * 512, kPad * 8, kPad * 8, (n + 1) * 4, sparse.pairs.byteLength,\n          n * k * 2, n * 4, prevAssign.byteLength, n * 4, k * 256, 896]);\n        for (let i = 0; i < k; i++) u32.set(clusters[i].freqs, (inFreqs >> 2) + i * 64);\n        f64.set(symbolBits, symAt >> 3);\n        f64.fill(0, best >> 3, (best >> 3) + kPad);\n        f64.fill(0, next >> 3, (next >> 3) + kPad);\n        u32.set(sparse.offsets, offsets >> 2); u32.set(sparse.pairs, pairs >> 2);\n        i32.set(sparse.ctxs, ctxs >> 2); i32.set(prevAssign, prev >> 2);\n        const changed = exports.assignFast(n, k, switchCost, R(offsets), R(pairs), R(inFreqs), R(symAt), R(tablesT), R(back), R(best), R(next), R(ctxs), R(prev), R(chosen), R(outFreqs), R(scratch));\n        return {changed: changed !== 0, chosen: i32.subarray(chosen >> 2, (chosen >> 2) + n), freqs: u32.subarray(outFreqs >> 2, (outFreqs >> 2) + k * 64)};\n      },\n      ", "");
  }
  if (path.endsWith('/photo-v6.mjs')) {
    text = sub(text, "  let shown = 0, hurry = false, reply, pending = null, done = false, val = null;", "  const hurry = false;\n  let shown = 0, reply, pending = null, done = false, val = null;");
    text = sub(text, "        if (typeof v === 'number') { shown = Math.max(shown, v * 0.8 * scale); if (yield shown) { hurry = true; break; } }", "        if (typeof v === 'number') { shown = Math.max(shown, v * 0.8 * scale); yield shown; }");
  }
  if (path.endsWith('/v7/still-photo-target.mjs')) {
    text = sub(text, "  if (settings.e5Shape && fastShapeEffort5Steps && settings.effort === MEASURED_EFFORT && !fit && !screen) {\n    const {e5Shape, ...six} = settings, opts = {intent, signal, exact, maxPixels, fit, lexer, onLexerEvaluated, screen, banded, rapier};\n    if (stillPhotoTargetSteps(data, width, height, six, {...opts, selected: null}))\n      return markMeasured(sixOverShapes(data, width, height, e5Shape, {intent, signal, selected, lexer, onLexerEvaluated},\n        report => stillPhotoTargetSteps(data, width, height, six, {...opts, selected: report})));\n  }", "");
    text = sub(text, "  if (settings.e5ShapeFast && fastShapeEffort5Steps) return markMeasured(fastShapeEffort5Steps(data, width, height, settings, {intent, signal, selected, lexer, onLexerEvaluated}));", "");
  }
  if (path.endsWith('/v7/surface.mjs')) {
    text = sub(text, "if (animation) {\n      if (input.parts !== undefined && (!Number.isSafeInteger(input.parts) || input.parts < 1))\n        throw fail('JXL_INPUT', 'Invalid picture parts count; use a positive integer.');\n      const description = described(input);\n      if (input.frames.some(frame => typedName.call(frame?.data) === 'Float16Array')) {\n        if (description.sampleFormat !== undefined && description.sampleFormat !== 'float16') throw fail('JXL_INPUT', \"sampleFormat: float16 for Float16Array\");\n        if (!input.frames.every(frame => typedName.call(frame?.data) === 'Float16Array')) throw fail('JXL_INPUT', \"frames: matching sample array types\");\n        return {width: input.width, height: input.height, ...(input.loops !== undefined && {loops: input.loops}),\n          frames: input.frames.map(frame => ({...frame, data: halfWords(frame.data)})),\n          ...description, sampleFormat: 'float16'};\n      }\n      return {width: input.width, height: input.height, ...(input.loops !== undefined && {loops: input.loops}), frames: input.frames, ...description};\n    }", "");
  }
  if (path.endsWith('/v7/capture-photo-options.mjs')) {
    text = sub(text, "export function captureRectangles(options, width, height) {", "export function captureRectangles() { return {}; }\nfunction _unusedCaptureRectangles() {");
  }
  if (path.endsWith('/capture-codec.mjs')) {
    text = sub(text, "rows = ((typeof __RAPIER_JXL_CAPTURE_PHOTO__ === 'undefined' || !__RAPIER_JXL_CAPTURE_PHOTO__) && !(typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__ === true)) && !frame && false", "rows = false");
  }
  if (path.endsWith('/photo-job.mjs')) {
    text = sub(text, "fast: effort < 2", "fast: false");
  }
  if (path.endsWith('/v7/still.mjs')) {
    text = sub(text, "  } : regioned;", "  } : null;");
    text = sub(text, "  const admit = ({maxBytes, outputs, ...rest}) => { encodeOptions(publicVocabulary(rest), ten, true, isRapier); };", "  const admit = null;");
    text = sub(text, "async function regioned(run, input, options, helpers) {", "async function _unusedRegioned(run, input, options, helpers) {");
  }
  return text;
}

function foldStillNoPageRects(path, text) {
  if (process.env.JXL_TEACH !== '1' && path.endsWith('/photo-whole-search.mjs')) {
    text = sub(text, "import {octileQf, octileField, withOctileField} from './photo-octile-field.mjs';", 'const octileQf = null, octileField = null, withOctileField = null;');
    text = sub(text, "  const maskExperiment = !(typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) && !measureOutput && asked >= 6 && asked <= 9 && maskChroma();", '  const maskExperiment = false;');
    text = sub(text, "  const octileExperiment = !(typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) && !measureOutput && asked >= 6 && asked <= 9 && octileQf();", '  const octileExperiment = false;');
  }
  if (process.env.JXL_TEACH !== '1' && path.endsWith('/deadzone-map.mjs')) {
    text = sub(text, 'export function* aqFieldSteps(pictureOfField, reference, width, height, signal) {', 'export const aqFieldSteps = null; function* _unusedAqFieldSteps(pictureOfField, reference, width, height, signal) {');
    text = sub(text, 'export function* closedLayoutSteps(base, pictureOfLayout, reference, width, height, signal, options = {}, lambda = 2.2) {', 'export const closedLayoutSteps = null; function* _unusedClosedLayoutSteps(base, pictureOfLayout, reference, width, height, signal, options = {}, lambda = 2.2) {');
    text = sub(text, 'deadzoneMapSteps.closedLayout = closedLayoutSteps;\ndeadzoneMapSteps.aqField = aqFieldSteps;\n', '');
  }
  if (process.env.JXL_TEACH !== '1' && path.endsWith('/visual-lexer-plan.mjs')) {
    text = sub(text, "import {OPSIN_LUT, evalVisualLexerFromRgbaWasm, evalVisualLexerGuideWasm, readVisualLexerVote, visualLexerPacketShape} from './visual-lexer-core.mjs';", "import {OPSIN_LUT, evalVisualLexerFromRgbaWasm, readVisualLexerVote, visualLexerPacketShape} from './visual-lexer-core.mjs'; const evalVisualLexerGuideWasm = null;");
    text = sub(text, "    guide(rgba, width, height, quality, readingIntent) {\n      const qKey = `${width}x${height}:${Math.round((readingIntent ?? (quality / 100)) * 8192)}`;\n      if (memo.guideRgba === rgba && memo.guides.has(qKey)) return memo.guides.get(qKey);\n      if (memo.guideRgba !== rgba) { memo.guideRgba = rgba; memo.guides.clear(); }\n      lexer.ran = true;\n      const g = timed('lexer-plan', () => evalVisualLexerGuideWasm(packet, rgba, width, height, readingIntent, false, quality, memo));\n      const out = {...g, trainedQuant};\n      memo.guides.set(qKey, out);\n      return out;\n    },\n", '');
  }
  if (path.endsWith('/v7/capture-region-still.mjs')) {
    text = sub(text, "import {captureFillClear} from '../capture-kernels.mjs';", 'const captureFillClear = null;');
    text = sub(text, '  allowAlpha = false,\n  regionStill = false,', '');
    text = sub(text, '  let alpha = false;\n  if (allowAlpha) {\n    for (let at = 3; at < data.length; at += 4) if (data[at] !== 255) { alpha = true; break; }\n  }', '  const alpha = false, regionStill = true;');
    text = sub(text, '  const codedPixels = alpha ? captureFillClear(data, width, height) : data;', '  const codedPixels = data;');
    text = sub(text, 'export function* encodeWholeStillSteps(data, width, height, options) {', 'export const encodeWholeStillSteps = null; function* _unusedEncodeWholeStillSteps(data, width, height, options) {');
  }
  if (path.endsWith('/v7/run-capture-photo.mjs')) {
    text = sub(text, "import {wholePhotoOutputSteps} from './whole-photo.mjs';", 'const wholePhotoOutputSteps = null;');
    text = sub(text, "import {rebuiltPhotoOutputMeasure} from './rebuilt-photo-output-measure.mjs';", 'const rebuiltPhotoOutputMeasure = null;');
    text = sub(text, "const wholePhoto = Object.assign(function* (data, width, height, options) {\n  if (!options.photoCrops?.length && (options.colorSpace ?? 'srgb') === 'srgb' &&\n      options.effort >= MEASURED_EFFORT && options.readingIntent > 0 && options.readingIntent <= 0.98 + 1e-12) {\n    const out = yield* encodeWholeStillSteps(data, width, height, options);\n    if (out) return out;\n  }\n  return yield* wholePhotoOutputSteps(data, width, height, {...options, maxPixels: width * height}, rebuiltPhotoOutputMeasure);\n}, {unified: true});", 'const wholePhoto = null;');
    text = sub(text, "  const measuredBackend = {...backend, exactSteps: backend.exactSteps ?? makeExactSteps(tools), answerer(coding, pixels, ran) {\n    const provided = backend.answerer?.(coding, pixels, ran);\n    // The measured ladder's floor rung is photoBlockEffort 4 (capture-photo-ladder.mjs); only rungs below it go unwrapped.\n    if ((coding.photoBlockEffort ?? coding.effort ?? 3) < 4) return provided;\n    // File qualification is owned by this full photo entry even when no device answers numerical requests.\n    // Helpers and GPU requests retain their existing answerer, option and retirement lifetimes.\n    return Promise.resolve(provided).then(answer => {\n      const pending = new Set();\n      return Object.assign(value => {\n        if (value.photoOutput !== true) return answer?.(value) ?? null;\n        const promise = Promise.resolve(value.await);\n        pending.add(promise);\n        promise.then(() => pending.delete(promise), () => pending.delete(promise));\n        return promise;\n      }, {options: answer?.options, async retire() {\n        // The generator closes its output owner first; retain this job until every owned measure has settled, even\n        // when the public signal aborted.\n        let failed = false, failure;\n        try { await answer?.retire?.(); } catch (error) { failed = true; failure = error; }\n        await Promise.allSettled(pending);\n        if (failed) throw failure;\n      }});\n    });\n  }};", '  const measuredBackend = backend;');
    text = sub(text, '    const ownWholePhoto = hasSnap ? Object.assign((data, width, height, opts) => wholePhoto(data, width, height, {...opts, [DECODER_SNAPSHOT]: options.fidelity[DECODER_SNAPSHOT]}), {unified: true}) : wholePhoto;', '    const ownWholePhoto = null;');
    text = sub(text, '    const activeLow = backend.enableWholeLow !== false ? wholeLow : null;\n    if (activeLow && asked >= 3 && asked < MEASURED_EFFORT && coding.readingIntent !== undefined) await prepLow(hooks.signal);', '    const activeLow = null;');
    text = sub(text, '    const lowLexer = asked >= 4 && asked < MEASURED_EFFORT ? backend.lexer ?? null : null;', '    const lowLexer = null;');
  }
  if (path.endsWith('/v7/run-capture.mjs')) {
    text = sub(text, 'export async function runCapture(input, options, hooks) {', 'export const runCapture = null; async function _unusedRunCapture(input, options, hooks) {');
    text = subAll(text, '    if (captureExact(result)) options[CAPTURE_PROTECTION]?.full(result, width, height);\n', '');
    text = sub(text, '  if (!page?.photos() && !(coding.maxError > 0)) return oneFrame(read, width, height, coding, shape, hooks, answer);', '  if (!page?.photos()) return oneFrame(read, width, height, coding, shape, hooks, answer);');
    text = sub(text, '      const output = step.value?.photoOutput === true;\n      reply = output && answer ? answer(step.value) : undefined;', '      const output = false;\n      reply = undefined;');
  }
  if (path.endsWith('/v7/capture-photo-runner.mjs')) {
    text = sub(text, "import {planCapturePhotoBands} from './capture-photo-bands.mjs';", 'const planCapturePhotoBands = null;');
    text = sub(text, 'const photoCoder = {ready, whole: encodeCapturePhotoBytes, band: capturePhotoBand, steps: encodeCapturePhotoSteps,\n  bandSteps: capturePhotoBandSteps, regions: capturePhotoRegions, rectangles: captureRectangles, planBands: planCapturePhotoBands, large: capturePatchedLargeSteps};', 'const photoCoder = {ready, whole: encodeCapturePhotoBytes, steps: encodeCapturePhotoSteps, regions: capturePhotoRegions, rectangles: captureRectangles};');
    text = sub(text, 'export function lowCaptureRunner(tools = CAPTURE_TOOLS_LEAN, backend = {}) {\n  return capturePhotoRunner(tools, backend);\n}', 'export const lowCaptureRunner = null;');
  }
  if (path.endsWith('/v7/capture-photo-options.mjs')) {
    text = sub(text, 'export function admitCapturePhoto(options = {}, carried = null) {', 'export const admitCapturePhoto = null; function _unusedAdmitCapturePhoto(options = {}, carried = null) {');
  }
  if (path.endsWith('/v7/result-reference.mjs')) {
    text = sub(text, '  if (reference !== undefined) options?.[CAPTURE_PROTECTION]?.bind(reference, source);\n', '');
  }
  if (path.endsWith('/capture-photo.mjs')) {
    text = sub(text, "import {photoKernels, captureMergePhotoHints, captureBoxBound, captureFillUnder, captureTextDiff, captureUnionExact, captureProtectedBoxes} from './capture-kernels.mjs';", "import {photoKernels, captureBoxBound, captureFillUnder, captureUnionExact, captureProtectedBoxes} from './capture-kernels.mjs'; const captureMergePhotoHints = null, captureTextDiff = null;");
    text = sub(text, "export function capturePhotoRegions(data,width,height,hints=[],exactRects=[],textComplete=false,gradient=false){\n  // One table of the picture's cells for the hints and the classifier, so a cell under a hint is read once.\n  const kept=[],cells=hints.length?photoCells(data,width,height):null,trimmed=hints.slice();\n  for(let hi=0;hi<hints.length;hi++){", "export function capturePhotoRegions(data,width,height,_hints=[],exactRects=[],_textComplete=false,gradient=false){\n  const hints=[],textComplete=false,kept=[],cells=null,trimmed=[];\n  if(false)for(let hi=0;hi<hints.length;hi++){");
    text = sub(text, '    inside=captureMergePhotoHints(inside);', '    inside=[];');
    text = sub(text, '  const out=[],keptByKey=new Map();', '  if(true)return expanded;\n  const out=[],keptByKey=new Map();');
    text = sub(text, "  const asked=(typeof __RAPIER_JXL_PAGE_RECTS__==='undefined'||__RAPIER_JXL_PAGE_RECTS__===true)?options.photoRects??[]:[],photos=asked.length>MERGE_HINTS?captureMergePhotoHints(asked):asked,subjects=options.photoSubjects??(photos===asked?asked:photos);", '  const asked=[],photos=asked,subjects=options.photoSubjects??asked;');
    text = subAll(text, 'options[CAPTURE_PROTECTION]', 'undefined');
    text = sub(text, 'export const capturePatchedLargeSteps=(data,width,height,options={})=>photoSteps(data,width,height,options,undefined,true);', 'export const capturePatchedLargeSteps=null;');
    text = sub(text, 'export const capturePhotoBandSteps=(data,width,height,options)=>photoSteps(data,width,height,options,\n  {y:options.y,imageHeight:options.imageHeight,shape:options.quality===100?options.shape:{...options.shape,colour:3}});\nexport const capturePhotoBand=(data,width,height,options)=>complete(capturePhotoBandSteps(data,width,height,options));', 'export const capturePhotoBandSteps=null,capturePhotoBand=null;');
    text = sub(text, 'function* photoSteps(data,width,height,options,band,large=false,reading=options.captureReading){', 'function* photoSteps(data,width,height,options){const band=null,large=false,reading=null;');
    text = sub(text, '  if(!UPLOAD&&photoAdmission&&blend)completePhotoGroups(plans,photos,width,height,band,hidden,kept.filter(k=>k.graphic));\n', '');
    text = sub(text, '  if(reading){\n    reading.exact=keepsPieces(kept,reading.pieces,band?.y??0);\n    // A comparison-only plan that misses required text cannot win. The caller retains every possible exact fallback.\n    if(reading.requirePieces&&!reading.exact){check(signal);return null;}\n  }\n', '');
    text = sub(text, '  const completeCrops=photoAdmission?jobs.map((j,i)=>j.photoCropsComplete=completePhotoCrops(photos,kept[i].r,width,band?.imageHeight??height,top)):null;', '  const completeCrops=null;');
    text = sub(text, '    if(!band&&!measuredCrops){', '    if(true){');
    text = sub(text, '  const unlettered=!classified&&!large&&!band&&!exactRects.length&&smallPicture(width,height)&&\n    lowAsked<MEASURED_EFFORT&&!(yield* unit(\'flat-graphic\',()=>sharedFlatSamples(data,width,height)>=CAPTURE_FLAT))&&\n    !(yield* unit(\'letters\',()=>lettersFound(data,width,height)));', '  const unlettered=false;');
    text = sub(text, '  if(whole&&!flatLetters&&!exactRects.length&&!((typeof __RAPIER_JXL_PAGE_RECTS__===\'undefined\'||__RAPIER_JXL_PAGE_RECTS__===true)&&reading?.exactRects?.length)){', '  if(false){');
  }
  if (path.endsWith('/capture-codec.mjs')) {
    text = sub(text, 'const rowFactsOf = new WeakMap();', 'const rowFactsOf = /* @__PURE__ */ new WeakMap();');
    text = sub(text, '  const {maxError} = coding,', '  const maxError = 0,');
    text = sub(text, '  const step = 2 * maxError + 1, words = shape.colour === 3 ? pixelKeys(rgba) : null;', '  const step = 1, words = shape.colour === 3 ? pixelKeys(rgba) : null;');
    text = sub(text, '  } else { if (!fastSmooth) predictSmooth(plane, w, h, values, contexts, step); tree = smoothTree(leaves, step); classes = 16; }', '  } else { tree = smoothTree(leaves, 1); classes = 16; }');
    text = sub(text, '  if (step > 1) coding.stepped = true;\n', '');
    text = subAll(text, 'coding.maxError === 0', 'true');
    text = subAll(text, 'coding.maxError !== 0', 'false');
    text = subAll(text, 'coding.maxError > 0', 'false');
    text = subAll(text, 'options.maxError === 0', 'true');
    text = subAll(text, 'maxError === 0', 'true');
    text = sub(text, '      if (exactToo && candidate.stepped) {', '      if (false) {');
  }
  if (path.endsWith('/photo-measure.mjs')) {
    text = sub(text, '  measure.withReference = consume => {', '  if (false) measure.withReference = consume => {');
  }
  if (path.endsWith('/photo-native-scores.mjs')) {
    text = sub(text, '  const outputs = picture.outputs === undefined ? reconstructedOutputs(picture, width, height, origin)', '  const outputs = picture.outputs === undefined ? null');
  }
  if (path.endsWith('/v7/result-record.mjs')) {
    text = sub(text, 'export function resultJSON(result) {', 'export const resultJSON = null; function _unusedResultJSON(result) {');
  }
  if (path.endsWith('/unified-meter.mjs')) {
    text = sub(text, 'export function bespokeSrgbToLinear(input, width, height) {', 'export const bespokeSrgbToLinear = null; function _unusedBespokeSrgbToLinear(input, width, height) {');
  }
  if (path.endsWith('/unified-look-scale.mjs')) {
    text = sub(text, "export const UNVALIDATED_UNIFIED_LOOK = /* @__PURE__ */ Object.freeze({\n  id: 'unvalidated-historical-anchors', status: 'unvalidated',\n  knots: /* @__PURE__ */ Object.freeze(/* @__PURE__ */ [\n    [9.72, 84.132846075], [9.81, 85.82950024499999], [9.88, 87.88],\n    [9.91, 88.9], [9.94, 89.93], [9.97, 91.98], [10, 100],\n  ].map(row => Object.freeze(row))),\n});", 'export const UNVALIDATED_UNIFIED_LOOK = null;');
    text = sub(text, "export function fittedUnifiedLookScale(table = LOOK_SCALE) {\n  const source = table?.source, digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);\n  if (table?.status !== 'fitted' || !digest(source?.scale) || !digest(source?.residuals) ||\n      !Array.isArray(source.empty) || source.empty.length ||\n      !['rebuild', 'floor', 'vuln', 'large', 'hard', 'region', 'wide', 'mosaic', 'slope'].every(group => {\n        const pair = table.residuals?.[group];\n        return Array.isArray(pair) && pair.length === 2 && pair.every(value => Number.isFinite(value) && value >= 0);\n      })) throw new TypeError('unified look: complete fitted scale and residuals required');\n  return createUnifiedLookScale({id: 'fitted:' + source.scale, status: 'calibrated', knots: table.knots});\n}", "export function fittedUnifiedLookScale(table = LOOK_SCALE) { return createUnifiedLookScale({id: 'fitted:' + table.source.scale, status: 'calibrated', knots: table.knots}); }");
  }
  return text;
}

function foldStillNoRows(path, text) {
  if (path.endsWith('/v7/run-capture.mjs')) {
    text = sub(text, "import {bandGroupSteps, bandFrameFile, frameBandRows} from '../capture-band-frame.mjs';", 'const bandGroupSteps = null, bandFrameFile = null, frameBandRows = null;');
    text = sub(text, "    if (input?.description && typeof input.rows === 'function') {", '    if (false) {');
    text = sub(text, '      if (width * height > WHOLE) return captureLarge((y, rows) => data.subarray(y * width * 4, (y + rows) * width * 4), width, height, coding, hooks, coder, answer, data);', '      if (false) return null;');
  }
  if (path.endsWith('/capture-codec.mjs')) {
    text = sub(text, 'export function captureRowFacts(width, height) {', 'export const captureRowFacts = null; function _unusedCaptureRowFacts(width, height) {');
    text = sub(text, "const isRows = source => source !== null && typeof source === 'object' && typeof source.rows === 'function';", 'const isRows = () => false;');
    text = subAll(text, 'isRows(pixels)', 'false');
    text = subAll(text, 'isRows(source)', 'false');
    text = subAll(text, 'isRows(data)', 'false');
  }
  return text;
}

function foldStillUnstepped(path, text) {
  if (path.endsWith('/photo-whole-search.mjs')) {
    text = subAll(text, 'journaling()', 'false');
    text = sub(text, "export const fitFinalWriter = (typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) ? null : (writerEffort, asked) => asked === 7 && writerEffort < 7 ? 7 : null;", 'export const fitFinalWriter = null;');
    text = sub(text, "export const fitLayoutLevels = (typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) ? null : (effort, asked) => asked === 7 ? [[7, undefined]]\n  : [[6, [4]], [7, undefined]].filter(([level]) => effort >= level);", 'export const fitLayoutLevels = null;');
    text = sub(text, "export const curveBytes = (typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) ? null : function curveBytes(", 'export const curveBytes = null; function _unusedCurveBytes(');
    text = sub(text, '  const sourceSteps = function* (quality) {', '  const sourceSteps = null; const _unusedSourceSteps = function* (quality) {');
    text = sub(text, '    sourceSteps,\n', '');
  }
  if (path.endsWith('/capture-trees.mjs')) {
    text = sub(text, '  if (!options?.device) return learnSampleSync(quantized, symbolSets, candidates, population, options);', '  if (true) return learnSampleSync(quantized, symbolSets, candidates, population, options);');
    text = sub(text, '  if (!grown.st?.device) return growSync(grown, splits);\n  return drive(growSteps(grown, splits));', '  return growSync(grown, splits);');
    text = sub(text, '  if (!options?.device) return learnSampledSync(plane, w, h, options, answer, entry);', '  if (true) return learnSampledSync(plane, w, h, options, answer, entry);');
    text = sub(text, '  if (raw?.device) return drive(treeSteps(plane, w, h, raw, answer, entry, prefixEntry));\n', '');
    text = sub(text, '  if (options?.device) return drive(learnedModelSteps(plane, w, h, answer, options, references));\n', '');
    text = sub(text, "export function* learnedModelSteps(plane, w, h, answer = null, options = undefined, references = []) {\n  if (!options?.device) return learnedModelSync(plane, w, h, answer, options, references);", "export const learnedModelSteps = null; function* _unusedLearnedModelSteps(plane, w, h, answer = null, options = undefined, references = []) {\n  if (!options?.device) return learnedModelSync(plane, w, h, answer, options, references);");
    text = sub(text, 'export function sampleTreePrice(plane, w, h, options = {}, answer = null, references = []) {', 'export const sampleTreePrice = null; function _unusedSampleTreePrice(plane, w, h, options = {}, answer = null, references = []) {');
    text = subAll(text, 'journaling()', 'false');
  }
  if (path.endsWith('/lossless.mjs') || path.endsWith('/effort-job.mjs') || path.endsWith('/photo-split.mjs') || path.endsWith('/v7/still-photo-target.mjs') || path.endsWith('/v7/still-whole-low.mjs')) {
    text = subAll(text, 'journaling()', 'false');
  }
  if (path.endsWith('/v7/still.mjs')) {
    text = sub(text, "import {journalPNG} from './journal-png.mjs';", 'const journalPNG = null;');
    text = sub(text, "import {verbSteps, STEPS, journalPixels} from './verb-steps.mjs';", 'const verbSteps = null, STEPS = null, journalPixels = null;');
    text = sub(text, "    const settled = await journaled(journal, 'settle', async () => {\n      const coded = await settle(captured.input, journal !== undefined), floor = reader.deferredFloor();\n      return floor ? {coded, floor} : {coded};\n    });\n    captured.codec = settled.floor ? await journaled(journal, 'floor', () => reader.floor(codec, captured.input, settled.floor)) : settled.coded;", "    captured.codec = await journaled(journal, 'settle', () => settle(captured.input, false));");
  }
  if (path.endsWith('/parallel-drive.mjs')) {
    text = sub(text, "  if (task.kind.startsWith('effort-ten')) { const {kind, data, pixels, payload, shape: s, ...rest} = task; return `${kind}|${idOf(data ?? pixels)}|${JSON.stringify(rest)}|${s ? [s.colour, +s.alpha, s.channels] : ''}`; }\n", '');
    text = sub(text, ": task.kind.startsWith('effort-ten') ? {...task}\n    ", '');
    text = sub(text, "    else if (task.kind === 'effort-ten' && gpu) {\n      const relay = relayTo(gpu, dispatch);\n      promise = pool.run({...msg, device: gpu.mode ?? 'auto'}, BIG[task.kind], [], null, relay).then(bytes => { if (relay.failure) throw relay.failure; return bytes; });\n    }\n", '');
  }
  if (path.endsWith('/capture-photo.mjs')) {
    text = sub(text, '  const readings={*tapped(steps){const was=tap,taken=tap=[];try{return [yield* steps,taken];}finally{tap=was;}},\n    taps(run){const was=tap,taken=tap=[];try{return [run(),taken];}finally{tap=was;}},\n    seen(taken){for(const [r,q] of taken)readQuality.seen(r,q);}};', '  const readings=null;');
  }
  if (path.endsWith('/capture-codec.mjs')) {
    text = subAll(text, 'journaling()', 'false');
  }
  if (path.endsWith('/vardct.mjs')) {
    text = subAll(text, 'journaling()', 'false');
    text = sub(text, '    const state = () => ({counts: counts.map(tokenCountsData), blockCounts});', '    const state = null;');
    text = sub(text, '    const restore = () => {\n      if (!answered) return;\n      answered.counts.forEach((saved, p) => { counts[p] = tokenCountsFrom(saved); });\n      answered.blockCounts.forEach((from, c) => from && blockCounts[c].set(from));\n      answered = null;\n    };', '    const restore = () => {};');
  }
  if (path.endsWith('/photo-whole-rebuild.mjs')) {
    text = subAll(text, 'journaling()', 'false');
    text = sub(text, "    *measureSteps(image, want) {\n      // Integer candidate maps must read the same reconstructed pixels as an ordinary phone call. The enclosing\n      // score/forced stage persists these cells; the generic journal map reader reconstructs the float route.\n      if (phoneGpuOn() && image?._ipPacked && mapRoute(image, want)) return yield* timedSteps('device-maps', mapLook(image, want));\n      if (false) return yield* timedSteps('band-score', streamedSteps(image));\n      \n      const value = measure(image, want);\n      return typeof value?.next === 'function' ? yield* value : value;\n    },\n", '');
  }
  if (path.endsWith('/photo-alpha-looks.mjs')) {
    text = sub(text, '    *measureSteps(image, want) { return measure(image, want); },\n', '');
  }
  if (path.endsWith('/v7/result-record.mjs')) {
    text = sub(text, "  const missed = !(typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__) && !(typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) &&\n    (bytes === null || Number.isFinite(settings.maxBytes) && bytes.length > settings.maxBytes);", '  const missed = false;');
    text = sub(text, "  if (!(typeof __RAPIER_JXL_CAPTURE_LEAN__ !== 'undefined' && __RAPIER_JXL_CAPTURE_LEAN__) && !(typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) && missed)", '  if (false)');
  }
  if (path.endsWith('/unified-meter.mjs')) {
    text = sub(text, "  const effectiveDisplay = Object.fromEntries(['maxLuminance', 'minLuminance', 'contrast', 'ambientLux', 'reflectivity', 'exposure', 'ppd'].map(key => [key, disp[key]]));\n  const identity = JSON.stringify({version: 1, width, height, disp: effectiveDisplay, asymC0, asymStrength,\n    matchBug, bandRows, keepMasks, from, to, bottom, hi, wantCells,\n    ...(planarInput ? {linearInput: true} : {}), ...(two ? {views: 2} : {}), ...(two && needCells && cellsViews !== 2 ? {cellsViews} : {}), ...(coarse ? {coarse: true} : {}),\n    ...(poolTiles ? {poolTiles: {xs: poolTiles.xs, ys: poolTiles.ys}} : {})},\n    (_key, value) => Object.is(value, -0) ? 'negative-zero' : value);\n  const identityBytes = new TextEncoder().encode(identity);\n  const snapshotHeader = 14336;\n  if (identityBytes.length > SUMS_AT - snapshotHeader - 4) throw new RangeError('unifiedMeterBands: snapshot identity');", '  const identity = null;');
    text = sub(text, '  i32[(base + snapshotHeader) >> 2] = identityBytes.length;\n  u8.set(identityBytes, base + snapshotHeader + 4);\n', '');
    text = sub(text, '    layout: Object.freeze({version: 1, identity, numBands, pyrHeight, bottom, top: hi, bandRows, keepMasks, linearInput: planarInput}),\n', '');
  }
  return text;
}

function foldStillNoAuthored(path, text) {
  if (path.endsWith('/framing.mjs')) {
    text = sub(text, "  if (r.bool()) {\n    if (typeof tocPermutation !== 'function') throw framingFault('permuted TOC: needs tocPermutation');\n    if (count > 65536) throw framingFault('TOC sections: max 65536');\n    permutation = tocPermutation(r, count);\n    if (!Array.isArray(permutation) || permutation.length !== count) throw framingFault('TOC permutation length');\n    const seen = new Uint8Array(count);\n    for (const value of permutation) {\n      if (!Number.isInteger(value) || value < 0 || value >= count || seen[value]) throw framingFault('TOC permutation');\n      seen[value] = 1;\n    }\n  }", "  if (r.bool()) throw framingFault('permuted TOC: needs tocPermutation');");
  }
  if (path.endsWith('/photo-rebuild.mjs')) {
    text = sub(text, '  const factor = upsample && rebuildableUpsampled(image) && !inputsOn && !renderedOn && !onlyList ? image.upsampling : 1;', '  const factor = 1;');
    text = sub(text, '  if (factor !== 1) {', '  if (false) {');
    text = sub(text, '  const up = upsample && image.upsampling > 1 && rebuildableUpsampled(image);', '  const up = false;');
  }
  if (path.endsWith('/vardct.mjs')) {
    text = sub(text, '  const {width, height, components, alpha, auxiliary, xyb, strategyData, splineBits, useDCFrame, authoredOrderPasses} = jpeg, grey = components.length === 1;', '  const {width, height, components, alpha, auxiliary, xyb, strategyData, authoredOrderPasses} = jpeg, splineBits = null, useDCFrame = false, grey = components.length === 1;');
  }
  if (path.endsWith('/vardct-header.mjs')) {
    text = sub(text, "  const {width, height, alpha, xyb, progression, noiseLut} = jpeg, auxiliary = (typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) ? null : jpeg.auxiliary, splineBits = (typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) ? null : jpeg.splineBits, useDCFrame = !(typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) && jpeg.useDCFrame;", '  const {width, height, alpha, auxiliary, xyb, progression} = jpeg, noiseLut = null, splineBits = null, useDCFrame = false;');
    text = subAll(text, "header.write(2, ((typeof __RAPIER_JXL_CAPTURE_PHOTO__ !== 'undefined' && __RAPIER_JXL_CAPTURE_PHOTO__ === true) ? 0 : [1, 2, 4, 8].indexOf(jpeg.upsampling ?? 1)));", 'header.write(2, 0);');
  }
  if (path.endsWith('/entropy.mjs')) {
    text = sub(text, '  aggregate(contexts) {\n    const result = new TokenCounts(1);\n    const rBase = result.ensureRow(0), rSlab = result.rowSlab(), slab = this.rowSlab(), totals = this.totals;\n    let sum = 0;\n    for (let i = 0; i < contexts.length; i++) {\n      const ctx = contexts[i], base = this.rowAt(ctx);\n      sum += totals[ctx];\n      if (base >= 0) for (let v = 0; v < 64; v++) rSlab[rBase + v] += slab[base + v];\n      const lm = this.largeAt(ctx);\n      if (lm) {\n        const target = result.ensureLarge(0);\n        for (const [v, n] of lm) target.set(v, (target.get(v) || 0) + n);\n      }\n    }\n    result.totals[0] = sum;\n    return result;\n  }\n', '');
  }
  if (path.endsWith('/v7/result.mjs')) {
    text = sub(text, "  if (typeof fidelity?.maxError === 'number') {", '  if (false) {');
  }
  return text;
}

function foldStillNoAnimRuntime(path, text) {
  if (path.endsWith('/v7/worker-runtime.mjs')) {
    text = sub(text, '    if (message.frameAck !== undefined) { const job = running.get(message.id); if (job) { job.undelivered--; const wake = job.frameWake; job.frameWake = null; wake?.(); } return; }\n', '');
    text = sub(text, "    if (message.inputAck !== undefined) {\n      const job = running.get(message.id), waiting = job?.waiting;\n      if (waiting?.sequence === message.inputAck) {\n        job.waiting = null;\n        message.ok === true ? waiting.resolve() : waiting.reject(Object.assign(new Error(message.error?.message || 'input reservation'), {code: message.error?.code || 'JXL_WORKER'}));\n      }\n      return;\n    }\n", '');
    text = sub(text, "    const job = {controller, sequence: 0, waiting: null, undelivered: 0, frameWake: null, frameSequence: 0};\n    // onFrame crosses the port as one message a frame. The decode waits here, so frames never\n    // pile up in the page (backpressure), and an abort ends the wait and then the decode.\n    const frames = message.frames === true ? async (frame, index) => {\n      controller.signal.throwIfAborted();\n      job.undelivered++;\n      // Copied, never transferred: the decoder keeps its last frame for the result.\n      port.postMessage({id, frame, frameIndex: index, frameSequence: ++job.frameSequence});\n      while (job.undelivered >= FRAME_WINDOW && !controller.signal.aborted) await new Promise(resolve => { job.frameWake = resolve; });\n      controller.signal.throwIfAborted();\n    } : undefined;\n    controller.signal.addEventListener('abort', () => { const wake = job.frameWake; job.frameWake = null; wake?.(); }, {once: true});\n    running.set(id, job);\n    const stopInput = () => { const waiting = job.waiting; job.waiting = null; waiting?.reject(controller.signal.reason ?? abortError()); };\n    controller.signal.addEventListener('abort', stopInput, {once: true});\n    const retainInput = bytes => new Promise((resolve, reject) => {\n      if (controller.signal.aborted) { reject(controller.signal.reason); return; }\n      const sequence = ++job.sequence;\n      job.waiting = {sequence, resolve, reject};\n      try { port.postMessage({id, inputBytes: bytes, inputSequence: sequence}); }\n      catch (error) { job.waiting = null; reject(error); }\n    });\n    if (!beside) here = true;\n    const done = () => { stopInput(); controller.signal.removeEventListener('abort', stopInput); running.delete(id); if (!beside) here = false; };\n    handed = true;\n    Promise.resolve().then(() => run(operation, input, options, {maxPixels, maxPendingBytes, retainInput, helpers, webgpu, owner, owned: true, lane: beside ? 1 : 0, alone, signal: controller.signal, ...(frames && {onFrame: frames}), onProgress: progress => port.postMessage({id, progress})}))", "    running.set(id, {controller});\n    if (!beside) here = true;\n    const done = () => { running.delete(id); if (!beside) here = false; };\n    handed = true;\n    Promise.resolve().then(() => run(operation, input, options, {maxPixels, maxPendingBytes, helpers, webgpu, owner, owned: true, lane: beside ? 1 : 0, alone, signal: controller.signal, onProgress: progress => port.postMessage({id, progress})}))");
  }
  if (path.endsWith('/v7/result-record.mjs')) {
    text = sub(text, '    ...(reason && {reason}), ...(settings.otherDecoders && {otherDecoders: settings.otherDecoders}),\n    ...(settings.timing && {timing: settings.timing}), ...(settings.textMarks && {textMarks: settings.textMarks}),\n    ...(settings.unproved && {unproved: settings.unproved.map(entry => ({...entry}))}),', '    ...(reason && {reason}), ...(settings.otherDecoders && {otherDecoders: settings.otherDecoders}), ...(settings.textMarks && {textMarks: settings.textMarks}),');
  }
  return text;
}

function foldMaxOnly(path, text) {
  text = foldStillNoPageRects(path, text);
  text = foldStillNoAuthored(path, text);
  text = foldStillNoAnimRuntime(path, text);
  if (path.endsWith('/framing.mjs')) {
    text = subAll(text, '  if (placement.patchDictionary) {', '  if (false) {');
    text = sub(text, '  if (placement.name === undefined) copyBits(w, bytes, frame.nameAt, frame.filterAt);', '  if (true) copyBits(w, bytes, frame.nameAt, frame.filterAt);');
    text = subAll(text, '  const sections = frameSections(still, frame, placement.patchDictionary);', '  const sections = frameSections(still, frame, null);');
    text = sub(text, '  if (patchDictionary) {', '  if (false) {');
    text = sub(text, 'export function writeAnimatedFrame(', 'export const writeAnimatedFrame = null; function _unusedWriteAnimatedFrame(');
  }
  return text;
}

function foldAnimationOnly(path, text) {
  text = foldStillNoPageRects(path, text);
  text = foldStillNoRows(path, text);
  text = foldStillUnstepped(path, text);
  text = foldStillNoAuthored(path, text);
  if (path.endsWith('/v7/worker-runtime.mjs')) {
    text = sub(text, '    if (message.frameAck !== undefined) { const job = running.get(message.id); if (job) { job.undelivered--; const wake = job.frameWake; job.frameWake = null; wake?.(); } return; }\n', '');
    text = sub(text,
      "    const job = {controller, sequence: 0, waiting: null, undelivered: 0, frameWake: null, frameSequence: 0};\n    // onFrame crosses the port as one message a frame. The decode waits here, so frames never\n    // pile up in the page (backpressure), and an abort ends the wait and then the decode.\n    const frames = message.frames === true ? async (frame, index) => {\n      controller.signal.throwIfAborted();\n      job.undelivered++;\n      // Copied, never transferred: the decoder keeps its last frame for the result.\n      port.postMessage({id, frame, frameIndex: index, frameSequence: ++job.frameSequence});\n      while (job.undelivered >= FRAME_WINDOW && !controller.signal.aborted) await new Promise(resolve => { job.frameWake = resolve; });\n      controller.signal.throwIfAborted();\n    } : undefined;\n    controller.signal.addEventListener('abort', () => { const wake = job.frameWake; job.frameWake = null; wake?.(); }, {once: true});",
      '    const job = {controller, sequence: 0, waiting: null}, frames = undefined;');
  }
  return text;
}

// SPDX-License-Identifier: MIT

import {readFile, writeFile} from 'node:fs/promises';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {brotliCompressSync, constants} from 'node:zlib';
import {dirname, basename, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import acorn from '../agent/vendor/acorn.mjs';
import {UNSTEPPED, entryDefines, meterBuildInputs} from './jxl-build-defines.mjs';
import {createKernelStripper, createBridgeCutter, kernelProfile, keptExports} from './jxl-kernel-strip.mjs';
import {bundleKernelNeeds} from './jxl-kernel-reach.mjs';
import {unsteppedSource} from './jxl-unstepped.mjs';
import {foldReached} from './jxl-fold-reached.mjs';
import {shrinkShaders, shaderNames} from './jxl-shaders.mjs';
import {KERNEL_EXPORTS} from '../images/jxl/kernel-sets.mjs';
import {wasmBytes} from '../images/jxl/wasm-text.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '..');
const codec = join(repo, 'images/jxl');
const v7 = join(codec, 'v7');

const arg = name => {
  const i = process.argv.indexOf(name);
  return i < 0 ? null : process.argv[i + 1];
};

const BROTLI_TEXT = {
  params: {
    [constants.BROTLI_PARAM_QUALITY]: 11,
    [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT,
  },
};
const brotliLen = text => text.length ? brotliCompressSync(Buffer.from(text, 'utf8'), BROTLI_TEXT).length : 0;

export const TRACKED_MODULES = [
  {label: 'capture-complete', name: 'capture-complete', file: 'capture-complete.mjs', b850: 320114, root: 364167},
  {label: 'upload', name: 'upload', file: 'upload.mjs', b850: 353043, root: 406993},
  {label: 'animation', name: 'animation', file: 'animation.mjs', b850: 568697, root: 661365},
  {label: 'format', name: 'format', file: 'format.mjs', b850: 582914, root: 683496},
  {label: 'index (still)', name: 'index', file: 'index.mjs', b850: 544768, root: 643021},
  {label: 'polyfill', name: 'polyfill', file: 'polyfill.mjs', b850: 28080, root: 82063},
  {label: 'decode', name: 'decode', file: 'decode.mjs', b850: 121846, root: 136523},
  {label: 'verify', name: 'verify', file: 'verify.mjs', b850: 76625, root: 83975},
  {label: 'cli', name: 'cli', file: 'cli.mjs', b850: 32649, root: 38556},
  {label: 'jpeg', name: 'jpeg', file: 'jpeg.mjs', b850: 188206, root: 192437},
];

function growthRole(modName, inputPath) {
  if (modName === 'polyfill') {
    if (inputPath.includes('decode-') || inputPath.endsWith('afv-basis.mjs') || inputPath.endsWith('vardct-render.mjs') || inputPath.endsWith('upsample-plane.mjs')) {
      if (inputPath === 'images/jxl/decode-header.mjs') return 'carried since 8.5.0 (image header parser)';
      return 'new in 9.0.0 polyfill (leaked via codec-spec-decode.mjs)';
    }
  }
  const roles = new Map([
    ['images/jxl/unified-meter.mjs', 'new in 9.0.0 (unified meter JS runtime)'],
    ['images/jxl/unified-meter-bytes.mjs', 'new in 9.0.0 (unified meter SIMD Wasm + CSF tables)'],
    ['images/jxl/unified-look-scale.mjs', 'new in 9.0.0 (unified meter look scale)'],
    ['images/jxl/look-scale-data.mjs', 'new in 9.0.0 (calibrated look residuals)'],
    ['images/jxl/v7/ordinary-still-window.mjs', 'grown in 9.0.0 (unified meter window + landing probes)'],
    ['images/jxl/v7/ordinary-still-policy.mjs', 'grown in 9.0.0 (MLP landing + unified meter policy)'],
    ['images/jxl/gpu-phone.mjs', 'new in 9.0.0 (integer phone GPU WGSL shaders + runner)'],
    ['images/jxl/int-phone.mjs', 'new in 9.0.0 (integer phone CPU reference twin)'],
    ['images/jxl/int-spec.mjs', 'new in 9.0.0 (integer phone fixed-point tables)'],
    ['images/jxl/visual-lexer-core.mjs', 'new in 9.0.0 (visual lexer Wasm bridge + guide)'],
    ['images/jxl/visual-lexer-low.mjs', 'new in 9.0.0 (low-effort visual lexer MLP)'],
    ['images/jxl/visual-lexer-plan.mjs', 'new in 9.0.0 (visual lexer plan + packet wrapper)'],
    ['images/jxl/visual-lexer-seed.mjs', 'new in 9.0.0 (visual lexer trained weights)'],
    ['images/jxl/model-weights.mjs', 'new in 9.0.0 (quality landing MLP weights)'],
    ['images/jxl/v7/e13-land-model.mjs', 'new in 9.0.0 (effort 1-3 landing model packet)'],
    ['images/jxl/rebuild-kernels-bytes.mjs', 'grown in 9.0.0 (setBase arena + fast reconstruction exports)'],
    ['images/jxl/jpeg-kernels-bytes.mjs', 'grown in 9.0.0 (setBase + entropy helper exports)'],
    ['images/jxl/decode-kernels-bytes.mjs', 'grown in 9.0.0 (setBase arena + SIMD decode exports)'],
    ['images/jxl/photo-whole-search.mjs', 'grown in 9.0.0 (lexer-steered search + unified meter scoring)'],
    ['images/jxl/photo-whole-rebuild.mjs', 'grown in 9.0.0 (band reconstruction for unified meter)'],
    ['images/jxl/photo-dct.mjs', 'grown in 9.0.0 (coeff-look quantization model)'],
    ['images/jxl/quantization-math.mjs', 'grown in 9.0.0 (COEFF_LOOK_PACKET trained weights)'],
    ['images/jxl/decode-parallel.mjs', 'grown in 9.0.0 (band decode helper scheduling)'],
    ['images/jxl/jpeg-reconstruction.mjs', 'grown in 9.0.0 (ISO 21496-1 gain map and MPF boxes)'],
    ['images/jxl/v7/cli.mjs', 'grown in 9.0.0 (CLI flags, verification and result reporting)'],
    ['images/jxl/v7/verify.mjs', 'grown in 9.0.0 (foreign box, preview and identity checks)'],
    ['images/jxl/v7/verify-compare.mjs', 'grown in 9.0.0 (color profile, HDR and extra-channel checks)'],
    ['images/jxl/v7/result-identity.mjs', 'grown in 9.0.0 (snapshot source and row digest checks)'],
  ]);
  if (inputPath === 'images/jxl/kernels-bytes.mjs') {
    if (modName === 'verify' || modName === 'cli') return 'carried since 8.5.0 (stripped Wasm subset)';
    if (modName === 'jpeg') return 'grown in 9.0.0 (29 stripped Wasm exports for modular + ANS)';
    return 'grown in 9.0.0 (lexer, coeff-look and modular Wasm exports)';
  }
  if (inputPath === 'images/jxl/kernels.mjs') {
    if (modName === 'verify' || modName === 'cli' || modName === 'jpeg') return 'carried since 8.5.0 (stripped JS kernel bridges)';
    return 'grown in 9.0.0 (lexer, coeff-look and photo kernel bridges)';
  }
  return roles.get(inputPath) || 'carried since 8.5.0';
}

function untimed(text) {
  const pure = node => node.type === 'Literal' || node.type === 'Identifier' ||
    (node.type === 'ConditionalExpression' && [node.test, node.consequent, node.alternate].every(pure));
  for (;;) {
    const calls = [];
    (function walk(node) {
      if (!node || typeof node.type !== 'string') return;
      if (node.type === 'CallExpression' && node.callee.type === 'Identifier' && node.callee.name === 'timed' &&
          node.arguments.length === 2 && pure(node.arguments[0])) calls.push(node);
      for (const value of Object.values(node)) {
        for (const child of Array.isArray(value) ? value : [value]) {
          if (child && typeof child === 'object') walk(child);
        }
      }
    })(acorn.parse(text, {ecmaVersion: 'latest', sourceType: 'module'}));
    const inners = calls.filter(outer => !calls.some(inner => inner !== outer && inner.start >= outer.start && inner.end <= outer.end))
      .sort((a, b) => b.start - a.start);
    if (!inners.length) return text;
    for (const call of inners) {
      const work = call.arguments[1];
      const arrow = work.type === 'ArrowFunctionExpression' && !work.params.length && !work.async && work.body.type !== 'BlockStatement';
      text = text.slice(0, call.start) + '(' + (arrow ? text.slice(work.body.start, work.body.end) + ')' : text.slice(work.start, work.end) + ')()') + text.slice(call.end);
    }
  }
}

function collectDeclarations(stmts, items) {
  for (let stmt of stmts) {
    if (stmt.type === 'ExportNamedDeclaration' && stmt.declaration) stmt = stmt.declaration;
    else if (stmt.type === 'ExportDefaultDeclaration' && stmt.declaration) stmt = stmt.declaration;
    if (stmt.type === 'FunctionDeclaration' && stmt.id) {
      items.push({name: stmt.id.name + '()', size: stmt.end - stmt.start});
    } else if (stmt.type === 'ClassDeclaration' && stmt.id) {
      items.push({name: 'class ' + stmt.id.name, size: stmt.end - stmt.start});
    } else if (stmt.type === 'VariableDeclaration') {
      for (const d of stmt.declarations) {
        if (d.id.type === 'Identifier' && d.init && d.init.type !== 'Literal' && !(d.init.type === 'Identifier' && d.init.name === 'null')) {
          const isFn = /Function/.test(d.init.type);
          items.push({name: d.id.name + (isFn ? '()' : ''), size: d.end - d.start});
        }
      }
    }
  }
}

function describeSliceContributors(inputPath, sliceText) {
  if (!sliceText.trim()) return [];
  if (/-bytes\.mjs$/.test(inputPath)) {
    const out = [];
    for (const tok of acorn.tokenizer(sliceText, {ecmaVersion: 'latest', sourceType: 'module'})) {
      if ((tok.type.label === 'string' || tok.type.label === 'template') && typeof tok.value === 'string' && tok.value.length > 120) {
        const bytes = wasmBytes(tok.value);
        if (bytes.length >= 8 && bytes[0] === 0 && bytes[1] === 0x61 && bytes[2] === 0x73 && bytes[3] === 0x6d && WebAssembly.validate(bytes)) {
          const exps = WebAssembly.Module.exports(new WebAssembly.Module(bytes)).filter(e => e.kind === 'function').map(e => e.name);
          out.push(`Wasm (${exps.length} exports: ${exps.slice(0, 5).join(', ')}${exps.length > 5 ? ', ...' : ''})`);
        }
      }
    }
    if (inputPath.endsWith('unified-meter-bytes.mjs') && /\bCSF_25_POLY3\b/.test(sliceText)) {
      out.push('CSF_25_Q11 + CSF_25_POLY3');
    } else if (inputPath.endsWith('unified-meter-bytes.mjs')) {
      out.push('CSF_25_Q11');
    }
    if (out.length) return out;
  }
  let ast;
  try {
    ast = acorn.parse(sliceText, {ecmaVersion: 'latest', sourceType: 'module'});
  } catch {
    return [];
  }
  const items = [];
  if (inputPath.endsWith('/kernels.mjs')) {
    (function findFactory(node) {
      if (!node || typeof node.type !== 'string') return;
      if ((node.type === 'ArrowFunctionExpression' || node.type === 'FunctionExpression') && node.body.type === 'BlockStatement' && node.body.body.length >= 10) {
        collectDeclarations(node.body.body, items);
        return;
      }
      for (const v of Object.values(node)) {
        for (const c of Array.isArray(v) ? v : [v]) {
          if (c && typeof c === 'object') findFactory(c);
        }
      }
    })(ast);
  }
  if (!items.length) collectDeclarations(ast.body, items);
  items.sort((a, b) => b.size - a.size);
  return items.slice(0, 4).map(item => item.name.replace(/\d+$/, ''));
}

function reachabilityOf(modName, inputPath, sliceText) {
  if (modName === 'polyfill') {
    const leaked = new Set([
      'images/jxl/decode-kernels-bytes.mjs',
      'images/jxl/decode-vardct.mjs',
      'images/jxl/decode-modular.mjs',
      'images/jxl/decode-color.mjs',
      'images/jxl/decode-parallel.mjs',
      'images/jxl/v7/decode-helpers.mjs',
      'images/jxl/decode-color-program.mjs',
      'images/jxl/afv-basis.mjs',
      'images/jxl/vardct-render.mjs',
      'images/jxl/decode-color-math.mjs',
      'images/jxl/decode-strategies.mjs',
      'images/jxl/decode-tables.mjs',
      'images/jxl/decode-dct.mjs',
      'images/jxl/decode-epf.mjs',
      'images/jxl/decode-kernels.mjs',
      'images/jxl/upsample-plane.mjs',
    ]);
    if (leaked.has(inputPath)) {
      return 'no (leaked via codec-spec-decode.mjs import of decode-helpers.mjs - native JPEG XL browsers never decode and fallback loads external decode.mjs)';
    }
    if (inputPath === 'images/jxl/decode-entropy.mjs' || inputPath === 'images/jxl/decode-frame.mjs') {
      return 'no (pulled in by leaked decode-helpers and inspect.mjs unused exports - polyfill inspectPhone only parses container and header bits)';
    }
    if (inputPath === 'images/jxl/v7/inspect.mjs') {
      return 'partial (native JPEG XL browsers skip polyfill - fallback uses header() only while firstFrameNoise and boundedHeaderSteps are uncalled)';
    }
    if (inputPath === 'images/jxl/v7/client-base.mjs') {
      return 'partial (native JPEG XL browsers only run installPolyfill check - fallback uses worker queue while encoder admittedFrames and WebGPU IDLE_DEVICE hooks never run)';
    }
    if (inputPath === 'images/jxl/v7/polyfill-runtime.mjs' || inputPath === 'images/jxl/v7/polyfill.mjs') {
      return 'partial (native JPEG XL probe runs and exits early when supported - DOM rewrite, Canvas and PNG transcode run only when native support is absent)';
    }
    return 'partial (only reached when browser reports no native image/jxl support)';
  }

  if (inputPath === 'images/jxl/unified-meter.mjs') {
    if (modName === 'capture-complete' || modName === 'upload') {
      return 'partial (bespokeMeterReference and unifiedMeterBands run, while csfMode poly3, scoreDetailed, scoreWithCells, setBaseline, scoreBlockDelta, wantCells, tailMode, stereo views=2 and save/restore are unreachable)';
    }
    if (modName === 'animation') {
      return 'partial (meter runs, while csfMode poly3, scoreDetailed, scoreWithCells, setBaseline, scoreBlockDelta, bespokeSrgbToLinear and save/restore snapshot paths are unreachable)';
    }
    return 'partial (meter runs, while csfMode poly3, scoreDetailed, scoreWithCells, setBaseline, scoreBlockDelta and bespokeSrgbToLinear are unreachable)';
  }

  if (inputPath === 'images/jxl/unified-meter-bytes.mjs') {
    if (modName === 'capture-complete' || modName === 'upload') {
      return 'partial (6 of 8 Wasm exports run - accumulateFieldCells, sumExactRows and CSF_25_POLY3 are unreachable)';
    }
    return 'partial (7 of 8 Wasm exports run - accumulateFieldCells and CSF_25_POLY3 are unreachable)';
  }

  if (inputPath === 'images/jxl/kernels.mjs' && /\bregionLexer\b/.test(sliceText)) {
    return 'partial (kernel bridges run, while unguarded regionLexer bridge behind global flag never runs by default)';
  }

  if (inputPath === 'images/jxl/kernels-bytes.mjs' && ['capture-complete', 'upload', 'animation', 'format', 'index'].includes(modName)) {
    if (modName === 'index' || modName === 'animation' || modName === 'format') {
      return 'partial (most stripped Wasm exports run, while evalVisualLexerGuide, evalVisualLexerFromRgba and regionLexer exports sit behind unreached or teaching-only paths)';
    }
    return 'partial (most stripped Wasm exports run, while regionLexer export sits behind unguarded global flag)';
  }

  if (inputPath === 'images/jxl/v7/ordinary-still-window.mjs') {
    return 'partial (unified window search runs, while mosaicLooks under inverted S2_LOOK guard is unreachable in shipped builds)';
  }

  if (inputPath === 'images/jxl/photo-whole-search.mjs') {
    return 'partial (whole-photo search runs, while unguarded teaching branches e6Landing, e9ExactPick and lossyE9Banded behind global flags never run by default)';
  }

  if (inputPath === 'images/jxl/photo-whole-rebuild.mjs') {
    return 'partial (reconstruction runs, while unguarded fewerReadsOn teaching hook never runs by default)';
  }

  if (inputPath === 'images/jxl/capture-codec.mjs') {
    return 'partial (lossless modular encoder runs, while unguarded losslessE3 global flag branch never runs by default)';
  }

  if (inputPath === 'images/jxl/capture-photo.mjs') {
    return 'partial (mixed page-photo coder runs, while unguarded regionLexer global flag branch never runs by default)';
  }

  if (inputPath === 'images/jxl/entropy.mjs') {
    if (modName === 'upload' || modName === 'jpeg') {
      return 'partial (entropy clustering and coding run, while TokenCounts.prototype.merge is uncalled)';
    }
  }

  if (inputPath === 'images/jxl/unified-look-scale.mjs' && modName === 'cli') {
    return 'partial (bundled only to format constant lookMetadata scale string - fittedUnifiedLookScale curve math never runs in cli.mjs)';
  }

  if (inputPath === 'images/jxl/gpu-phone.mjs') {
    return 'yes (phone GPU integer VarDCT pipeline at efforts 8 and 9 when WebGPU and phone GPU mode are enabled)';
  }

  return 'yes';
}

async function buildModuleSlices(esbuildPath) {
  const esbuild = createRequire(import.meta.url)(esbuildPath);
  const MODULE_FILE = /^\.\/(index|10|upload|capture|capture-complete|animation|format|decode|jpeg|codec|helpers|capture-groups|verify)\.mjs$/;
  const CLI_MODULES = ['emdash', 'astro', 'payload', 'add', 'workers', 'cloudflare', 'servers', 'places', 'site', 'selftest', 'epub'];
  const CLI_MODULE = new RegExp('^\\./cli-(' + CLI_MODULES.join('|') + ')\\.mjs$');
  const SHADER_FILE = /^(gpu-[\w-]+|int-ops)\.mjs$/;

  const moduleFiles = {name: 'module-files', setup(build) {
    build.onResolve({filter: /^\.\/(metadata|hdr)\.mjs$/}, ({path, importer}) => importer === join(v7, 'cli.mjs') ? {path, external: true} : undefined);
    build.onResolve({filter: CLI_MODULE}, ({path, importer}) => importer === join(v7, 'cli.mjs') ? {path, external: true} : undefined);
    build.onResolve({filter: MODULE_FILE}, ({path, importer}) => importer === join(v7, 'cli.mjs') && path === './verify.mjs' ? {path: './verify.node.mjs', external: true}
      : importer === join(v7, 'codec-modules.mjs') || /[\\/](codec-(spec-[\w-]+|runner)|queue-spec-[\w-]+)\.mjs$/.test(importer) || importer === join(v7, 'cli.mjs') ? {path, external: true} : undefined);
  }};
  const browserVerify = {name: 'browser-verify', setup(build) {
    build.onResolve({filter: /(^|\/)verify-own\.mjs$/}, () => ({path: join(v7, 'verify-own.browser.mjs')}));
  }};

  const kernels = await createKernelStripper(codec);
  const bridges = createBridgeCutter(codec);
  const meterInputs = meterBuildInputs();
  const common = {
    absWorkingDir: repo, bundle: true, minify: false, minifySyntax: true, format: 'esm', target: 'es2022',
    legalComments: 'none', logLevel: 'warning', external: ['node:*'],
    define: {
      __RAPIER_JXL_VERSION__: JSON.stringify('8.5.0'),
      __RAPIER_JXL_SAMPLE__: 'false',
      __RAPIER_JXL_PROBES__: 'false',
      __RAPIER_JXL_UNIFIED_METER__: String(meterInputs.high),
      __RAPIER_JXL_UNIFIED_LOOK__: 'null',
    },
  };

  const out = {};
  for (const mod of TRACKED_MODULES) {
    const name = mod.name;
    const plugins = [];
    if (name === 'verify') plugins.push(browserVerify);
    const probes = {name: 'probes-out', setup(build) {
      build.onLoad({filter: /\.mjs$/}, async ({path}) => {
        if (!path.startsWith(codec + '/')) return undefined;
        const raw = await readFile(path, 'utf8');
        const text = /[\\/]capture-codec\.mjs$/.test(path) ? untimed(raw) : raw;
        const next = foldReached(path, text, name);
        return next === raw ? undefined : {contents: next, loader: 'js', resolveDir: dirname(path)};
      });
    }};
    if (UNSTEPPED.test(name)) {
      plugins.push({name: 'unstepped', setup(build) {
        build.onLoad({filter: /\.mjs$/}, async ({path}) => {
          if (!path.startsWith(codec + '/')) return undefined;
          const text = await readFile(path, 'utf8');
          const timed = /[\\/]capture-codec\.mjs$/.test(path) ? untimed(text) : text;
          const folded = foldReached(path, timed, name);
          const next = unsteppedSource(folded, {file: path, journal: join(codec, 'step-journal.mjs')});
          return next !== text ? {contents: next, loader: 'js', resolveDir: dirname(path)} : undefined;
        });
      }});
    }
    const define = {...common.define, ...entryDefines(name)};
    const cfg = {...common, define, write: false, metafile: true, entryPoints: [join(v7, name + '.mjs')], outfile: join(repo, 'dist', name + '.mjs')};
    const first = await esbuild.build({...cfg, plugins: [moduleFiles, ...plugins, probes]});
    const firstText = first.outputFiles[0].text;
    const {unreached} = bundleKernelNeeds(firstText, [], null);
    const readable = unreached.length ? await esbuild.build({...cfg, plugins: [moduleFiles, ...plugins, probes, bridges(unreached)]}) : first;
    const rText = readable.outputFiles[0].text;

    const embeds = f => Object.values(readable.metafile.outputs).some(output =>
      Object.entries(output.inputs).some(([input, data]) => input.endsWith('/' + f) && data.bytesInOutput > 0));
    const profile = kernelProfile(name);
    const keep = embeds('kernels-bytes.mjs') ? (({needs, optional}) => keptExports(name + '.mjs', needs, optional, profile ? KERNEL_EXPORTS[profile] : kernels.exports, profile))(
      bundleKernelNeeds(rText, kernels.exports, 'kernels')) : null;
    const jpegKeep = embeds('jpeg-kernels-bytes.mjs') ? [...new Set(['setBase', ...(({needs, optional}) =>
      keptExports(name + '.mjs', needs, optional, kernels.jpegExports, null))(bundleKernelNeeds(rText, kernels.jpegExports, 'jpeg'))])].sort() : null;
    const engineKeep = (exps, family) => [...new Set(['setBase', ...bundleKernelNeeds(rText, exps, family).needs])].sort();
    const decodeKeep = embeds('decode-kernels-bytes.mjs') ? engineKeep(kernels.decodeExports, 'decode') : null;
    const rebuildKeep = embeds('rebuild-kernels-bytes.mjs') ? (profile === 'upload'
      ? ['setBase', 'block8', 'lfPrepare', 'gabRows', 'epf', 'xyb', 'srgb8Build', 'srgb8', 'rgba', 'transposeCells8']
      : engineKeep(kernels.rebuildExports, 'rebuild')) : null;

    const gpuFiles = [...new Set(Object.values(readable.metafile.outputs).flatMap(output =>
      Object.entries(output.inputs).filter(([input, data]) => data.bytesInOutput > 0 && dirname(join(repo, input)) === codec && SHADER_FILE.test(basename(input))).map(([input]) => basename(input))
    ))].sort();
    const sMap = gpuFiles.length ? shaderNames(await Promise.all(gpuFiles.map(f => readFile(join(codec, f), 'utf8')))) : null;
    const shaders = {name: 'shaders', setup(build) {
      build.onLoad({filter: /[\\/](gpu-[\w-]+|int-ops)\.mjs$/}, async ({path}) => ({contents: shrinkShaders(await readFile(path, 'utf8'), dirname(path) === codec ? sMap : null), loader: 'js'}));
    }};

    const finalPass = await esbuild.build({
      ...cfg,
      plugins: [moduleFiles, kernels({kernels: keep, jpeg: jpegKeep, decode: decodeKeep, rebuild: rebuildKeep}), bridges(unreached), shaders, ...plugins, probes],
    });
    const bundleText = finalPass.outputFiles[0].text;
    const slices = new Map();
    const marker = /^\/\/ ([^\r\n]+\.mjs)$/gm;
    const hits = [...bundleText.matchAll(marker)];
    for (let i = 0; i < hits.length; i++) {
      const inputPath = hits[i][1];
      const start = hits[i].index + hits[i][0].length;
      const end = i + 1 < hits.length ? hits[i + 1].index : bundleText.length;
      slices.set(inputPath, (slices.get(inputPath) || '') + bundleText.slice(start, end));
    }
    out[name] = {slices, metaInputs: Object.values(finalPass.metafile.outputs)[0].inputs};
  }
  return out;
}

const metafilePath = resolve(arg('--metafile') || join(repo, 'dist/metafile.json'));
const esbuildPath = process.env.ESBUILD || 'esbuild';
const meta = JSON.parse(readFileSync(metafilePath, 'utf8'));
const builtSlices = await buildModuleSlices(esbuildPath);

const report = {modules: []};
const mdLines = [];

for (const mod of TRACKED_MODULES) {
  const outKey = Object.keys(meta.outputs).find(k => k.endsWith('/dist/' + mod.file));
  if (!outKey) throw new Error('metafile missing dist/' + mod.file);
  const metaInputs = meta.outputs[outKey].inputs;
  const {slices} = builtSlices[mod.name];

  const rows = [];
  for (const [inputPath, info] of Object.entries(metaInputs)) {
    if (!info.bytesInOutput) continue;
    const slice = slices.get(inputPath) || '';
    const rawSliceBrotli = slice ? brotliLen(slice) : Math.max(1, Math.round(info.bytesInOutput * 0.3));
    rows.push({
      inputPath,
      shortPath: inputPath.replace(/^images\/jxl\//, ''),
      bytesInOutput: info.bytesInOutput,
      rawSliceBrotli,
      symbols: describeSliceContributors(inputPath, slice),
      since850: growthRole(mod.name, inputPath),
      reachable: reachabilityOf(mod.name, inputPath, slice),
    });
  }
  const sumRawBrotli = rows.reduce((s, r) => s + r.rawSliceBrotli, 0) || 1;
  for (const r of rows) {
    r.brotliBytes = Math.round(r.rawSliceBrotli / sumRawBrotli * mod.root);
  }
  rows.sort((a, b) => b.brotliBytes - a.brotliBytes || b.bytesInOutput - a.bytesInOutput);

  const top20 = rows.slice(0, 20);
  const top20Sum = top20.reduce((s, r) => s + r.brotliBytes, 0);
  const growth = mod.root - mod.b850;
  report.modules.push({
    ...mod,
    growth,
    inputCount: rows.length,
    top20Sum,
    top20,
  });

  mdLines.push(`### \`${mod.file}\` — 8.5.0: ${mod.b850.toLocaleString('en-US')} B, Root: ${mod.root.toLocaleString('en-US')} B (+${growth.toLocaleString('en-US')} B across ${rows.length} bundled files)`);
  mdLines.push('');
  mdLines.push('| # | Source file | Largest carried functions, tables or Wasm exports | Brotli B | Metafile B | Growth role since 8.5.0 | Reachable at run time |');
  mdLines.push('|---:|---|---|---:|---:|---|---|');
  top20.forEach((r, idx) => {
    const syms = r.symbols.length ? r.symbols.map(s => `\`${s}\``).join(', ') : 'entry wiring';
    mdLines.push(`| ${idx + 1} | \`${r.shortPath}\` | ${syms} | ${r.brotliBytes.toLocaleString('en-US')} | ${r.bytesInOutput.toLocaleString('en-US')} | ${r.since850} | ${r.reachable} |`);
  });
  mdLines.push('');
}

const outJson = arg('--out-json');
const outMd = arg('--out-md');
if (outJson) await writeFile(resolve(outJson), JSON.stringify(report, null, 2) + '\n');
if (outMd) await writeFile(resolve(outMd), mdLines.join('\n') + '\n');
if (!outJson && !outMd) console.log(mdLines.join('\n'));

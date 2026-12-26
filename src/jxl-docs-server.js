// SPDX-License-Identifier: AGPL-3.0-only

const SITE = 'https://rapier.website/jxl/docs/';
const CACHE_ORIGIN = 'https://rapier.website/__jxl_docs_cache/';
const NPM_DIST_TAGS = 'https://registry.npmjs.org/-/package/jpegxl/dist-tags';
const JSDELIVR_META = 'https://data.jsdelivr.com/v1/packages/npm/jpegxl';
const JSDELIVR_FILE = (version, rel) => `https://cdn.jsdelivr.net/npm/jpegxl@${version}/${rel}`;
const GITHUB_FILE = (version, rel) => `https://raw.githubusercontent.com/jackskip22/rapier-jxl/v${version}/${rel}`;

const REAL_NAME = 'jpegxl';
const SOURCE_NAME = 'rapier-jxl';
const PAGE_LIMIT = 60 * 1024;
const FRESH_MS = 60_000;
const REVALIDATE_GAP_MS = 2_000;
const UPSTREAM_TIMEOUT_MS = 2_500;
const STALE_TTL_SECONDS = 7 * 86_400;
const IMMUTABLE_TTL_SECONDS = 31_536_000;
const MAX_ISOLATE_PAGES = 64;
const MAX_ISOLATE_VERSIONS = 2;

const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const SLUG_RE = /^[a-z0-9-]+(?:\/[a-z0-9-]+)*$/;
const SAFE_REL_RE = /^[A-Za-z0-9._/-]+$/;

const HTML_CSP = "default-src 'none'; style-src 'self'; script-src 'self'; font-src data:; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'";

const GROUPS = [
  ['Encode', ['rapier', 'max', 'upload', 'capture', 'capture-complete', 'animation', 'jpeg', 'format']],
  ['Read and check', ['decode', 'hdr', 'metadata', 'verify', 'polyfill']],
  ['Serve and run', ['serve', 'resumable', 'page-rects', 'svg-jxl']],
];
const README_SECTION = {
  './rapier': 'Encode', upload: 'Upload', capture: 'Screenshots', 'capture-complete': 'Screenshots', jpeg: 'JPEG, decoding, metadata',
  decode: 'JPEG, decoding, metadata', metadata: 'JPEG, decoding, metadata', serve: 'Serving', resumable: 'Resumable encoding',
  polyfill: 'Browsers',
};
const PLUGINS = [
  {slug: 'snapdom', name: 'SnapDOM', source: 'examples/snapdom/README.md', url: 'https://snapdom.dev/plugins/jxl/', into: 'capture'},
  {slug: 'emdash', name: 'EmDash', source: 'examples/emdash/README.md', url: 'https://plugins.emdashcms.com/plugins/@rapier.website/jxl', readmeSection: 'EmDash'},
  {slug: 'astro', name: 'Astro', url: ''},
  {slug: 'vscode', name: 'VS Code', url: ''},
  {slug: 'obsidian', name: 'Obsidian', url: ''},
  {slug: 'figma', name: 'Figma', url: ''},
];
const PLATFORM_INPUT = {Blob: 'An image file the browser can decode, read in sRGB or its own space.'};
const ERROR_ACTION = {
  'The call': 'Fix the options.', 'The input': 'Change the input.', 'A bound': 'Raise the bound or send less.',
  'The host': 'Set up the host.', 'The lifecycle': 'Check how the call or module was closed.',
  'Not done by this version': 'Ask for something this version does.', Ours: 'Report it.',
};
export const SHARED = ['signal', 'onProgress', 'maxPixels', 'readAs', 'webgpu'];

const encoder = new TextEncoder();
const esc = text => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const squash = text => text.replace(/\s+/g, ' ').trim();
const kb = bytes => {
  const k = bytes / 1000;
  return 'about ' + (k >= 100 ? Math.round(k / 10) * 10 : k >= 10 ? Math.round(k) : Math.round(k * 10) / 10) + ' KB';
};
const firstSentence = text => {
  const flat = squash(text);
  const at = flat.search(/[.!?](\s|$)/);
  return at < 0 ? flat : flat.slice(0, at + 1);
};
const cut = (text, max) => text.length <= max ? text : text.slice(0, text.lastIndexOf(' ', max - 1)).replace(/[,;:(\s]+$/, '') + '…';

function normalizeRel(path) {
  const parts = String(path || '').replace(/\\/g, '/').split('/');
  const out = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (!out.length) return null;
      out.pop();
    } else out.push(part);
  }
  const joined = out.join('/');
  return joined && SAFE_REL_RE.test(joined) ? joined : null;
}

function dirRel(path) {
  const at = path.lastIndexOf('/');
  return at < 0 ? '' : path.slice(0, at);
}

function resolveRel(from, spec) {
  const base = dirRel(from);
  return normalizeRel(base ? base + '/' + spec : spec);
}

function nameUses(from, to) {
  const n = from.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&');
  return [
    [new RegExp(`(\\b(?:from|import|require|resolve|declare module)\\s*\\(?\\s*)(['"\`])${n}(?=[/'"\`])`, 'g'), `$1$2${to}`],
    [new RegExp(`\\b((?:npm (?:install|i)|npx|pnpm (?:add|dlx)|yarn (?:add|dlx)|bun add|bunx)(?: -{1,2}[\\w-]+)*) ${n}\\b`, 'g'), `$1 ${to}`],
    [new RegExp(`\`${n}(/[\\w./-]+)\``, 'g'), `\`${to}$1\``],
    [new RegExp(`\`${n}(@\\d[\\w.-]*)\``, 'g'), `\`${to}$1\``],
    [new RegExp(`("dependencies"|"devDependencies"|"peerDependencies")(\\s*:\\s*\\{[^}]*?)"${n}"(\\s*:\\s*"\\d)`, 'g'), `$1$2"${to}"$3`],
    [new RegExp(`\\bnode_modules/${n}\\b`, 'g'), `node_modules/${to}`],
    [new RegExp(`\\bnpm:${n}\\b`, 'g'), `npm:${to}`],
    [new RegExp(`\\b(cdn\\.jsdelivr\\.net/npm|unpkg\\.com|esm\\.sh|esm\\.run)/${n}\\b`, 'g'), `$1/${to}`],
    [new RegExp(`\\bnpmjs\\.com/package/${n}\\b`, 'g'), `npmjs.com/package/${to}`],
    [new RegExp(`\\bimg\\.shields\\.io/npm/(\\w+)/${n}\\b`, 'g'), `img.shields.io/npm/$1/${to}`],
  ];
}

function items(src, separators, closeAt = false) {
  const out = [];
  let depth = 0, parts = [], seg = 0, doc = '', pending = '', i = 0, started = false;
  const pushSeg = end => { if (end > seg) parts.push(src.slice(seg, end)); };
  const joined = () => parts.length === 1 ? parts[0] : parts.join('');
  const flush = () => {
    const t = joined().trim();
    if (t) out.push({text: t, doc});
    parts = []; doc = ''; started = false;
  };
  const len = src.length;
  while (i < len) {
    const c = src[i];
    if (c === '/' && i + 1 < len) {
      const next = src[i + 1];
      if (next === '*') {
        pushSeg(i);
        const end = src.indexOf('*/', i + 2);
        const close = end < 0 ? len : end + 2;
        const body = src.slice(i, close);
        if (body.startsWith('/**')) pending = body;
        if (depth > 0) parts.push(body);
        i = close; seg = i; continue;
      }
      if (next === '/') {
        pushSeg(i);
        const end = src.indexOf('\n', i + 2);
        i = end < 0 ? len : end; seg = i; continue;
      }
    }
    if (c === "'" || c === '"' || c === '`') {
      let j = i + 1;
      while (j < len && src[j] !== c) j += src[j] === '\\' ? 2 : 1;
      if (!started) { started = true; doc = pending; pending = ''; }
      i = j < len ? j + 1 : len; continue;
    }
    if (!started && c > ' ') { started = true; doc = pending; pending = ''; }
    if (c === '{' || c === '[' || c === '(' || (c === '<' && i > 0 && /[\w$]/.test(src[i - 1]))) depth++;
    else if (c === '}' || c === ']' || c === ')' || (c === '>' && depth > 0 && src[i - 1] !== '=')) depth--;
    if (depth === 0 && separators.includes(c)) {
      if (c === '\n') {
        pushSeg(i); seg = i;
        const cur = joined();
        if (/[|&:,?=>(<{\[]\s*$/.test(cur) || /^\s*[|&?:)\]}.]/.test(src.slice(i + 1, i + 40)) || !cur.trim()) { i++; continue; }
        flush(); i++; seg = i; continue;
      }
      pushSeg(i); flush(); i++; seg = i; continue;
    }
    i++;
    if (closeAt && c === '}' && depth === 0) {
      pushSeg(i); seg = i;
      if (/^(export\s+)?(declare\s+)?(interface|class|namespace)\b/.test(joined().trim())) flush();
    }
  }
  pushSeg(len); flush();
  return out;
}

const plain = text => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/[ \t]*\n[ \t]*\n/g, '\n');
const docText = doc => doc.replace(/^\/\*\*+/, '').replace(/\*+\/$/, '').split('\n').map(line => line.replace(/^\s*\* ?/, '')).join('\n').trim();

const TYPE_WORDS = {"animation/close":"Ends this module's worker and helpers. The next call starts them again.\nCancels cold calls still waiting to start. Calls already running in place are neither canceled nor awaited.\n@example await close();","animation/configure":"Settings for following calls. Configure before the first call or after close() resolves.\nA browser import on a page uses this module's worker. Inside your own worker it runs in place without\na nested queue worker. Cold calls copy plain pixels and options and read 2D canvases before the module loads.\nmaxPendingJobs includes these calls. maxPendingBytes bounds their total retained snapshot bytes until they settle.\nLoaded in-place calls, including Node, Deno, Bun, and edge calls, make no queue copy. workerFactory,\nworkerStartupTimeout, and maxPendingBytes have no effect there. maxPendingJobs still applies.\nConfiguring during a configured call refuses JXL_OPTIONS. An unconfigured call keeps running unchanged.\n@example configure({maxPendingJobs: 4});","animation/configureDecoder":"Where the host reads no JPEG (Node, Deno, Bun), the one setup step for a JPEG input: `configureDecoder(decode, restore,\nrecompress)` with jpegxl/decode's decode and jpegxl/jpeg's recompress (restore may be null). Without it a JPEG\nrefuses JXL_PLATFORM. One call serves every jpegxl module in the realm. null alone clears it, while null with helpers keeps them.\n@example configureDecoder((await import('jpegxl/decode')).decode, null, (await import('jpegxl/jpeg')).recompress);","animation/encode":"An animation ({width, height, frames}), an animated GIF Blob (its frames, loops and timing), a video, or a still: carries still encode (efforts 1-9, default 7) alongside animation, in one file: a page's calls run in its own worker. Calls in a worker, Node and edge hosts run in place.\nA video (a Blob or File the browser plays, such as MP4, WebM or MOV, or a `<video>`) is read on the page: each distinct\nframe the browser shows, lasting until the next one's time. Identical neighbors become one frame, looping forever. Frames\nthe browser skips while playing are found again by seeking back over gaps longer than 1.5 times the shortest interval\nread. A frame under half that interval inside a shorter gap is not found. Without native frame timestamps, or on a\nhidden page, frames are sampled by seeking. Frames stream to the encoder and are released after each encoding\nwindow. Frame size, effort, and mode set each window. A device that cannot hold one refuses JXL_MEMORY. A video the browser cannot play, or\nwhose length it cannot learn, refuses JXL_INPUT with its reason. Elsewhere a video Blob refuses JXL_PLATFORM: pass its\ndecoded frames. A single-frame GIF Blob given `readAs` goes to the still reader. An animated GIF with `readAs` refuses\nJXL_OPTIONS. Animation orientation or extra channels refuse JXL_INPUT. A required WebGPU device or job that cannot run\nrefuses JXL_WEBGPU.\n`frames` may be an async (or sync) iterable of `{data, duration}`: each frame is read as the coder takes it and released\nafter its window, and the file equals the array form's for the same frames. A one-shot iterator that a lossy clip must read\ntwice refuses JXL_INPUT: give an iterable that iterates again, or quality 100. An animated GIF over 64 MiB of frames, and an\nanimated PNG or WebP where the platform has ImageDecoder, are read the same way.\n@example const {bytes} = await encode(gif); // an animated GIF, a video or {width, height, loops, frames}","animation/prepare":"Compiles the kernels used by still and animation encoding.\n@example await prepare();","capture-complete/CaptureCompleteOptions":"Photographic capture's options with efforts 8 and 9 too.","capture-complete/CaptureCompleteOptions.effort":"1 (fastest) to 9 (smallest file). Default 3: fast, not the smallest file. A higher effort such as 7 takes longer and\noften writes a significantly smaller one where the page holds photos. Efforts 1-5 predict the look, 6-9 measure it.","capture-complete/capture":"In one file: a page's calls run in its own worker. Calls in a worker, Node and edge hosts run in place. Exact, bounded and photographic capture at efforts 1-9 (jpegxl/capture's exact files at 1-5) and GPU textures. Runs on WebAssembly only.\njpegxl/rapier and jpegxl/max have no capture() export. jpegxl/upload carries photographic capture at 1-3. Invalid options refuse JXL_OPTIONS, oversized rectangle work JXL_LIMIT, and unavailable decoding JXL_PLATFORM.\n@example const {bytes} = await capture(canvas, {fidelity: {quality: 92}});","capture-complete/close":"Ends this module's worker and helpers. The next call starts them again.\nCancels cold calls still waiting to start. Calls already running in place are neither canceled nor awaited.\n@example await close();","capture-complete/configure":"Settings for following calls. Configure before the first call or after close() resolves.\nA browser import on a page uses this module's worker. Inside your own worker it runs in place without\na nested queue worker. Cold calls copy plain pixels and options and read 2D canvases before the module loads.\nmaxPendingJobs includes these calls. maxPendingBytes bounds their total retained snapshot bytes until they settle.\nLoaded in-place calls, including Node, Deno, Bun, and edge calls, make no queue copy. workerFactory,\nworkerStartupTimeout, and maxPendingBytes have no effect there. maxPendingJobs still applies.\nConfiguring during a configured call refuses JXL_OPTIONS. An unconfigured call keeps running unchanged.\n@example configure({maxPendingJobs: 4});","capture-complete/configureDecoder":"Measured capture (efforts 6-9) needs no decoder: it scores the picture each file shows, rebuilt by the decoder's own\nsteps, so every host writes the same file. `configureDecoder(decode)` with jpegxl/decode's decode (and jpegxl/jpeg's\nrestore) serves jpegxl/verify and a JPEG where the host reads none. One call serves every jpegxl module in the realm.\nnull alone clears it, while null with helpers keeps them.\n@example configureDecoder((await import('jpegxl/decode')).decode);","capture-complete/prepare":"@example await prepare();","capture-complete/supported":"True when this realm runs the capture encoder. supported('webgpu') is false: capture-complete runs on WebAssembly only.\n@example const ok = await supported();","capture/CaptureInput":"Input admitted by the lean screenshot encoder. GPU textures belong to capture-complete.","capture/capture":"The screenshot encoder in one file: a page's calls run in its own worker. Calls in a worker, Node and edge hosts run in place. 8-bit sRGB or Display P3 RGBA, exact or within integer maxError 0-8.\nEfforts 1-5 (default 3: fast, not the smallest file, and higher efforts take longer for smaller files). `jpegxl/capture-complete` adds photographic fidelity and efforts 6-9. Invalid options refuse JXL_OPTIONS, unsupported efforts and textures JXL_UNSUPPORTED, and unreadable canvas data JXL_PLATFORM.\n@example const {bytes} = await capture(canvas); // exact","capture/close":"Ends this module's worker and helpers. The next call starts them again.\nCancels cold calls still waiting to start. Calls already running in place are neither canceled nor awaited.\n@example await close();","capture/configure":"Settings for following calls. Configure before the first call or after close() resolves.\nA browser import on a page uses this module's worker. Inside your own worker it runs in place without\na nested queue worker. Cold calls copy plain pixels and options and read 2D canvases before the module loads.\nmaxPendingJobs includes these calls. maxPendingBytes bounds their total retained snapshot bytes until they settle.\nLoaded in-place calls, including Node, Deno, Bun, and edge calls, make no queue copy. workerFactory,\nworkerStartupTimeout, and maxPendingBytes have no effect there. maxPendingJobs still applies.\nConfiguring during a configured call refuses JXL_OPTIONS. An unconfigured call keeps running unchanged.\n@example configure({maxPendingJobs: 4});","capture/prepare":"Compiles the kernels and warms the coder, with no job.\n@example await prepare();","capture/supported":"True when this realm runs the capture encoder. supported('webgpu') is false: captures run on WebAssembly only.\n@example const gpu = await supported('webgpu');","decode/close":"Ends this module's worker and helpers. The next call starts them again.\nCancels cold calls still waiting to start. Calls already running in place are neither canceled nor awaited.\n@example await close();","decode/configure":"Settings for following calls. Configure before the first call or after close() resolves.\nA browser import on a page uses this module's worker. Inside your own worker it runs in place without\na nested queue worker. Cold calls copy plain pixels and options and read 2D canvases before the module loads.\nmaxPendingJobs includes these calls. maxPendingBytes bounds their total retained snapshot bytes until they settle.\nLoaded in-place calls, including Node, Deno, Bun, and edge calls, make no queue copy. workerFactory,\nworkerStartupTimeout, and maxPendingBytes have no effect there. maxPendingJobs still applies.\nConfiguring during a configured call refuses JXL_OPTIONS. An unconfigured call keeps running unchanged.\n@example configure({maxPendingJobs: 4});","decode/decode":"The whole picture decoded: a page's calls run in its own worker. Calls in a worker, Node and edge hosts run in place. Every decoder part and the Brotli dictionary are in this module, so nothing\nloads after its import. A cut or malformed file refuses JXL_DECODE or JXL_INPUT. An invalid option JXL_OPTIONS, a limit JXL_LIMIT, unsupported HDR conversion JXL_UNSUPPORTED, and unavailable memory JXL_MEMORY.\nDecoded frames are in `result.frames`. `result.animation` gives the tick rate and loop count. A literal `format` types\nthe result, frames and preview: `{format: 'uint8'}` gives Uint8ClampedArray data throughout.\n@example const {data, width, height} = await decode(jxl);","decode/prepare":"Compiles the WebAssembly kernels before the first decode. Decoding requires WebAssembly with SIMD. Without it this\nand decode() reject with JXL_WASM.\n@example await prepare();","decode/supported":"Whether this realm decodes: WebAssembly with SIMD compiles here. supported('webgpu') is false: the decoder runs\nnothing on WebGPU.\nOther feature names refuse JXL_OPTIONS.\n@example const gpu = await supported('webgpu');","format/ByteDescription":"Authored byte-pixel routes require straight RGBA8 with an sRGB transfer, not a deeper image description.\nOrientation and channel support are checked separately by each kind.","format/FormatCall":"An authored structure (layers, patches, splines, extra channels, palettes, profiles, atlases): the request names its\nkind. Still encode (efforts 1-9, default 7) rides in the same file: a page's calls run in its own worker. Calls in a worker, Node and edge hosts run in place.","format/FormatKind":"The kinds of file format() authors: channels, layers, patch-composition, patches, atlas, splines, graphics, hybrid, palette, photo, profile.","format/FormatOptions":"One kind's own options with encode's fidelity. Every kind takes efforts 1-9 (each kind keeps its own default, usually 1, and higher efforts spend more time for smaller files).","format/FormatRequest":"What format() authors: a kind, and the picture or structure for it.","format/HybridPixels":"Hybrid admits no extraChannels key at all, not even an empty list.","format/SplinePixels":"Splines use an sRGB base. The other byte routes can also use Display P3.","format/UnorientedBytePixels":"These authored routes have no Exif orientation field.","format/close":"Ends this module's worker and helpers. The next call starts them again.\nCancels cold calls still waiting to start. Calls already running in place are neither canceled nor awaited.\n@example await close();","format/configure":"Settings for following calls. Configure before the first call or after close() resolves.\nA browser import on a page uses this module's worker. Inside your own worker it runs in place without\na nested queue worker. Cold calls copy plain pixels and options and read 2D canvases before the module loads.\nmaxPendingJobs includes these calls. maxPendingBytes bounds their total retained snapshot bytes until they settle.\nLoaded in-place calls, including Node, Deno, Bun, and edge calls, make no queue copy. workerFactory,\nworkerStartupTimeout, and maxPendingBytes have no effect there. maxPendingJobs still applies.\nConfiguring during a configured call refuses JXL_OPTIONS. An unconfigured call keeps running unchanged.\n@example configure({maxPendingJobs: 4});","format/configureDecoder":"Where the host reads no JPEG (Node, Deno, Bun), the one setup step for a JPEG input: `configureDecoder(decode, restore,\nrecompress)` with jpegxl/decode's decode and jpegxl/jpeg's recompress (restore may be null). Without it a JPEG\nrefuses JXL_PLATFORM. One call serves every jpegxl module in the realm. null alone clears it, while null with helpers keeps them.\n@example configureDecoder((await import('jpegxl/decode')).decode, null, (await import('jpegxl/jpeg')).recompress);","format/format":"@example const {bytes} = await format({kind: 'graphics', ...pixels}, {fidelity: 'exact'});","format/prepare":"Compiles the authored routes' kernels ('format', the default), or prepares the shared still encoder.\nAny other preparation operation refuses JXL_OPTIONS.\n@example await prepare('format');","hdr/HdrOptions":"Options for reading an OpenEXR or Radiance file.","hdr/HdrOptions.maxPixels":"Optional caller ceiling in pixels. A picture above it refuses JXL_DIMENSIONS. Without it, only the host's allocation limits apply.","hdr/HdrOptions.window":"OpenEXR only. 'data' (default) is the pixels the file stores. 'display' is its display window, transparent black\nwhere the data window does not reach.","hdr/HdrPicture":"The picture record `encode` takes, read from a file: RGBA, straight rows, linear light, exact samples.\n`sampleFormat` is 'float16' (raw binary16 words in a Uint16Array) when every sample is exactly a half, else 'float32'.\nA picture without alpha has alpha 1. Nothing is tone-mapped, converted or scaled.","hdr/HdrPicture.alphaPremultiplied":"OpenEXR color is associated with alpha (premultiplied), unless every alpha is 1, which reads as straight. Radiance has no alpha.","hdr/HdrPicture.colorEncoding":"Present instead when they are any others, exactly as the file states them: `encode(picture)` and `format({kind: 'profile', ...picture})` take it.","hdr/HdrPicture.colorSpace":"Present when the file's primaries and white point are sRGB, Display P3 or Rec. 2020 (D65): `encode(picture)` takes it.","hdr/HdrPicture.intensityTarget":"OpenEXR whiteLuminance, in nits.","hdr/HdrPicture.parts":"Number of parts in a multi-part OpenEXR file. The first image part supplies the picture.","hdr/read":"Read an OpenEXR (.exr) or Radiance (.hdr) file. Errors carry the encoder's codes: JXL_INPUT (malformed, or a feature\nnamed in the message that is not read), JXL_OPTIONS (invalid options), JXL_DIMENSIONS (invalid dimensions or the\ncaller's maxPixels), JXL_MEMORY (host allocation refusal), JXL_IO (file read failure), JXL_PLATFORM (missing host API).\n\nOpenEXR: scan-line and tiled files (level 0 of mip and rip maps), the first image part in multi-part files.\nHALF or FLOAT R, G, B or Y with optional A, and luminance-chroma Y, RY, BY. Other channels are skipped.\nNONE, RLE, ZIPS, ZIP, PIZ, PXR24, B44, B44A, DWAA and DWAB. Refused by name: HTJ2K, LJ2K and ZSTD compression,\ndeep files, UINT color or alpha, and subsampled color other than 2-by-2 RY/BY with full-size Y.\nRadiance: RGBE, either Y-row order and either X-column order, new run-length or flat rows. EXPOSURE and COLORCORR\nare not applied. Refused: XYZE, old run-length rows and X-major files.\nZIP data is inflated by the platform's DecompressionStream, so the realm needs it (browsers, workers, Node 18+, Deno, Bun,\nCloudflare Workers). A picture the host cannot hold refuses JXL_MEMORY.\n@example const picture = await read(exr); // then encode(picture) from jpegxl/rapier","jpeg/RecompressOptions":"In one file: a page's calls run in its own worker. Calls in a worker, Node and edge hosts run in place. A JPEG's coefficients coded as JPEG XL with no loss, with what restore needs to write the same JPEG back. The input\nand options are taken at the call. effort is 7 unless given (1 fastest to 9 smallest file, higher takes longer for smaller files). maxPixels (no default) bounds the JPEG's size, and\nrestore's (JXL_DIMENSIONS). An input the host cannot hold refuses JXL_MEMORY. Combined APP, COM, inter-marker and inline-tail\nreconstruction payload above 64 MiB refuses JXL_JPEG. Caller bytes use an ArrayBuffer or any view of one.\nSharedArrayBuffer backing is refused at runtime with JXL_INPUT. Invalid options refuse JXL_OPTIONS, oversize pictures JXL_DIMENSIONS, and unavailable SIMD JXL_WASM.","jpeg/RecompressOptions.gainMap":"True unless false is passed: an Ultra HDR photo keeps its gain map in jhgm with ISO 21496-1 metadata, for\nviewers that support JPEG XL gain maps. restore still returns the exact JPEG, gain map included.\ndjxl restores the primary JPEG alone. otherDecoders counts the bytes it leaves out. With false, the gain map stays inside jbrd, so every decoder with JPEG reconstruction restores the whole JPEG. A photo without\none is unchanged. jpegxl/max takes the same option.","jpeg/SmallerOptions":"What smaller takes, with JobOptions.","jpeg/SmallerOptions.method":"One way only: 'rewrite' (a JPEG's own coefficients, the same pixels) or 'pixels' (coded afresh). Unless given,\nboth, and the smaller is kept.","jpeg/SmallerOptions.progressive":"Progressive (true) or baseline (false) scans. Unless given, whichever is smaller.","jpeg/SmallerOptions.quality":"The look to keep, as encode's quality: 1 to 100, the look that quality reaches on the Rapier Meter, read against\nthe source's pixels. 96 unless given (look 89.93): visually lossless, so the look the source already has. A rewrite\nalways keeps the same pixels.","jpeg/SmallerOptions.subsampling":"Pixels coded afresh: chroma at half resolution both ways ('4:2:0') or full ('4:4:4'). A 4:4:4 JPEG keeps\n'4:4:4' unless given, any other source '4:2:0'. A gray JPEG stays gray.","jpeg/SmallerResult":"A smaller JPEG, or bytes null when the input is a JPEG and nothing at the look is smaller than it: keep the original.","jpeg/SmallerResult.jpegQuality":"Pixels coded afresh: the JPEG quality found (1 to 100, libjpeg's scale of the T.81 tables) and the chroma resolution.","jpeg/SmallerResult.look":"The file's look on the Rapier Meter against the source's pixels, both as rapier-jxl decodes them: 100 for a rewrite.","jpeg/SmallerResult.method":"'rewrite': the source's own coefficients with Huffman tables made for them, so the same pixels. 'pixels': coded\nafresh. null with bytes null.","jpeg/SmallerResult.originalBytes":"The input JPEG's size in bytes. Absent for pixels.","jpeg/SmallerResult.target":"The look the call aimed at, from its quality.","jpeg/close":"Ends this module's worker and helpers. The next call starts them again.\nCancels cold calls still waiting to start. Calls already running in place are neither canceled nor awaited.\n@example await close();","jpeg/configure":"Settings for following calls. Configure before the first call or after close() resolves.\nA browser import on a page uses this module's worker. Inside your own worker it runs in place without\na nested queue worker. Cold calls copy plain pixels and options and read 2D canvases before the module loads.\nmaxPendingJobs includes these calls. maxPendingBytes bounds their total retained snapshot bytes until they settle.\nLoaded in-place calls, including Node, Deno, Bun, and edge calls, make no queue copy. workerFactory,\nworkerStartupTimeout, and maxPendingBytes have no effect there. maxPendingJobs still applies.\nConfiguring during a configured call refuses JXL_OPTIONS. An unconfigured call keeps running unchanged.\n@example configure({maxPendingJobs: 4});","jpeg/prepare":"Compiles the WebAssembly kernels recompress needs. restore needs none.\n@example await prepare();","jpeg/recompress":"@example const {bytes} = await recompress(jpeg); // restores the original JPEG exactly","jpeg/restore":"The JPEG a recompressed file was made from, restored exactly. A file with no reconstruction data refuses\nJXL_RECONSTRUCTION. jpegxl/metadata header(bytes).reconstruction says, without a decode, whether the bytes hold a\nreconstruction box. restore alone says whether the JPEG comes back.\nUnknown restore options refuse JXL_OPTIONS.\n@example const {bytes: original} = await restore(jxl);","jpeg/smaller":"A smaller JPEG that stays JPEG, for clients and sites that cannot take JPEG XL, from a JPEG's bytes or opaque 8-bit\nRGBA pixels. Two ways, the smaller kept: a rewrite of the JPEG's own coefficients (optimized Huffman tables,\nprogressive or baseline scans: the same pixels), or the pixels coded afresh (YCbCr, optimized Huffman tables) at the\nlowest JPEG quality whose look on the Rapier Meter meets the target. Every APP and COM segment (Exif, ICC, XMP) is kept, and data after\nthe JPEG's end (an Ultra HDR gain map) follows it with its MPF offsets moved. Bytes that are no JPEG refuse JXL_JPEG,\ntranslucent pixels and a rewrite of pixels JXL_INPUT.\n@example const {bytes} = await smaller(jpeg); // null: the original is already the smaller JPEG","jpeg/supported":"Whether this realm compiles the WebAssembly kernels with SIMD, which recompress needs. supported('webgpu') is false.\n@example const gpu = await supported('webgpu');","max/Effort":"1 (fastest) to 10 (the most search for the smallest file). Default 7. Higher efforts spend more time searching for smaller files.","max/EncodeOptions":"encode's options in jpegxl/max: efforts 1-10, default 7, with JPEG inputs, progressive, firstRegion and {ssimulacra2}.","max/EncodeOptions.effort":"1 (fastest) to 10 (smallest file). Default 7. Higher efforts take longer for smaller files, and effort 10 can take minutes.","max/ImageJob":"An image operation whose encode options can request effort 10. Other operations keep their own options.","max/close":"Close this module's worker and helpers.\n@example await close()","max/configure":"Configure worker and helper settings before the first call or after close() resolves.\n@example configure({helpers: {count: 3, memoryBytes: 1 << 30}})","max/configureDecoder":"Configure the JPEG reader and lossless recompression hooks on runtimes without a built-in JPEG decoder.\n@example configureDecoder((await import('jpegxl/decode')).decode, null, (await import('jpegxl/jpeg')).recompress)","max/encode":"jpegxl/max: the full still encoder with efforts 1-10 (default 7), JPEG preservation, progressive passes, {ssimulacra2} targets, firstRegion, row sources, GPU textures and resumable steps.\n@example const {bytes} = await encode(file, {fidelity: {quality: 90}})","max/fit":"Fit the same oriented dimensions to maxBytes within explicit fidelity bounds. Efforts 1-9, default 7.\n@example const {bytes, meetsTarget} = await fit(file, {maxBytes: 100_000}) // bytes is null when nothing fits","max/prepare":"Compile the WebAssembly kernels ahead of the first job.\n@example await prepare()","max/supported":"Whether this realm compiles the WebAssembly kernels with SIMD, or offers a usable WebGPU adapter.\n@example const gpu = await supported('webgpu')","max/variants":"Acquire and orient once and encode each explicitly sized output independently. Efforts 1-9, default 7.\n@example const [small, large] = await variants(file, {outputs: [{width: 480}, {width: 1440}]})","metadata/PlaceholderOptions.format":"'jxl' (default): the file's bytes. 'dataUrl' adds a data:image/jxl URL of them.","metadata/PlaceholderResult":"The extracted 1:8 image and its original and preview dimensions.","metadata/SliceOptions.maxBytes":"The largest size in at most this many bytes. None refuses JXL_LIMIT.","metadata/SliceOptions.maxWidth":"The smallest size at least this many pixels wide.","metadata/SliceOptions.scale":"The size wanted: 1, 2, 4 or 8. Supported VarDCT stills provide 1:8. Progressive files with those passes also provide 1:4 and 1:2. A missing size refuses JXL_UNSUPPORTED.","metadata/SliceResult":"width and height are the picture's, and renderedWidth and renderedHeight are the detail the file carries.","metadata/edit":"New bytes with the metadata and the container's framing changed as asked. The codestream and every other box stay\nexact.\nA file above maxInputBytes refuses JXL_LIMIT. An invalid JPEG XL signature refuses JXL_INPUT. null changes nothing.\n@example const tagged = await edit(jxl, {xmp: '<x:xmpmeta xmlns:x=\"adobe:ns:meta/\"/>'});","metadata/header":"The image header, read synchronously from a file or its first bytes, with no pixel decoded: a container is read up\nto the box the input cuts, under every container rule those bytes decide, and at most 64 KiB of a codestream split in\nparts is joined. Up to the format's 2^30 pixels a side. Refuses when\nthe header itself is not all there. A JPEG XL file only: inspect reads a JPEG's or PNG's header. Caller bytes\nuse an ArrayBuffer or any view of one. SharedArrayBuffer backing is refused at runtime with JXL_INPUT.\nUnknown header options refuse JXL_OPTIONS.\n@example const {width, height} = header(jxl);","metadata/inspect":"The image header after complete JPEG XL container framing is admitted, with details on request: 'metadata'\n(Exif, XMP and JUMBF) and 'layout' (boxes, fragments and codestream). This does not validate compressed pixel data.\nAlso reads a JPEG's or PNG's intrinsic size, orientation, sample depth and color statement up to its first scan.\nAn embedded profile is read and grayscale stays grayscale. These source formats take no details.\nInvalid details or decompress options refuse JXL_OPTIONS. A file above maxInputBytes refuses JXL_LIMIT.\n@example const {width, height, orientation} = await inspect(jpeg);","metadata/placeholder":"A complete JPEG XL file of a VarDCT still's 1:8 image, cut from the file or from its first bytes once they hold the\nLF groups, without decoding. A prefix before them refuses JXL_INPUT. A Modular, animated or framed file, or one with alpha,\nJXL_UNSUPPORTED.\n@example const {dataUrl} = placeholder(jxl, {format: 'dataUrl'});","metadata/slice":"A complete JPEG XL file of one of a VarDCT still's sizes, cut from the whole file without decoding: encode with\nprogressive: true for 1:4 and 1:2. Refuses what placeholder() refuses.\n@example const {bytes} = slice(jxl, {maxWidth: 480});","metadata/sourceMetadata":"The Exif and XMP a JPEG, PNG or WebP file carries, ready for `edit`, with the Exif orientation set to normal for pictures\nwhose pixels were already turned upright. Nothing is decoded. A file of another format refuses JXL_INPUT. A file with\nneither is null, which `edit` takes as no change.\n@example const tagged = await edit(jxl, await sourceMetadata(file)); // null: the file as it is","metadata/stream":"A raw codestream wrapped in a container as it streams, chunk by chunk.\nUnsupported stream options refuse JXL_OPTIONS. Chunks are encoded byte buffers or views, awaited if promised. Invalid iterators or chunks refuse JXL_INPUT.\n@example for await (const part of stream(codestream)) parts.push(part);","polyfill/PolyfillController":"Controls an installed JPEG XL image polyfill.","polyfill/PolyfillOptions":"Options for install(). All are optional.","polyfill/PolyfillOptions.decode":"Your own decoder in place of the package's (a native or a server-side one): it receives owned bytes and may\nreturn the decoded image directly or asynchronously.","polyfill/PolyfillOptions.document":"The document to patch. Default the global one.","polyfill/PolyfillOptions.force":"true decodes every image here, even where the browser shows JPEG XL itself. Default false.","polyfill/PolyfillOptions.maxDecodedBytes":"Bytes for decoded images, none by default: when set, each decode, one per worker at once, is bounded by it alone,\nand the images shown together stay under it. A decode holds about 32 bytes a pixel. A larger picture fails with\nJXL_DIMENSIONS, naming its size and this limit.","polyfill/PolyfillOptions.maxInputBytes":"Largest file fetched, in bytes. None by default. A larger one fails with JXL_LIMIT.","polyfill/PolyfillOptions.onError":"An image that could not be shown, with its ErrorCode: JXL_IO where the image request failed, JXL_PLATFORM where the\npage's image policy refuses decoded images or the decoded picture could not be put on screen.\nA value this callback throws or rejects is reported unchanged through the window's reportError.","polyfill/PolyfillOptions.probeURL":"A JPEG XL data or image URL the native test loads. Default a built-in one.","polyfill/PolyfillOptions.root":"Where to look for images: a document, element or shadow root. Default the document.","polyfill/PolyfillOptions.rootMargin":"How far off screen an image starts decoding, in pixels or percent. Default '1000px'.","polyfill/PolyfillOptions.workerFactory":"Makes the decode worker. For a bundler or a Content Security Policy that needs your own URL.","polyfill/PolyfillOptions.workers":"Images decoded at once, 1 to 4. Default 2.","polyfill/install":"Shows JPEG XL images where the browser does not: those on the page and those added later. Importing installs\nnothing. One installation a document: a later call returns it until disconnect(). refresh() rereads the page at once.\nOptions are read once, at the call. Invalid ones reject with JXL_OPTIONS and leave any earlier installation connected.\n@example const polyfill = await install();","polyfill/supportsAnimatedJXL":"Whether the browser plays animated JPEG XL: `false` where it shows stills only (Safari), `null` where that is not known.\n@example if (await supportsAnimatedJXL() === false) await install();","polyfill/supportsJXL":"null means policy or a timeout prevented detection, not lack of native support.\nA document unable to create images, or a non-string probeURL, refuses JXL_OPTIONS.\n@example if (!await supportsJXL()) await install();","preparation-upload/UploadFitOptions":"fit's options with upload's efforts 1-3, and no firstRegion.","preparation-upload/UploadFitOptions.effort":"1 (fastest) to 3 (smallest file in jpegxl/upload). Default 3: fast uploads, not the smallest files. Use jpegxl/max at effort 7 or higher for smaller files.","preparation-upload/UploadFitOptions.webgpu":"Not accepted by jpegxl/upload. Passing webgpu refuses JXL_OPTIONS.","preparation-upload/UploadPreparation":"A fit and a variants call over one picture, for a queue that prepares uploads.","preparation-upload/UploadPreparationInput":"What upload's fit and variants read: one still image, not a texture.","preparation-upload/UploadVariantRequest":"One output of upload's variants: its size, and its own effort (1-3), progressive, JPEG policy, maxBytes or fidelity.","preparation-upload/UploadVariantRequest.jpeg":"As encode's JPEG policy.","preparation-upload/UploadVariantRequest.progressive":"As encode's progressive.","preparation-upload/UploadVariantRequest.upscale":"true: a side past the source's enlarges. By default it gives the source's.","preparation-upload/UploadVariantsOptions":"upload's options plus the outputs wanted.","preparation-upload/UploadVariantsOptions.outputs":"One entry per file wanted.","preparation-upload/preparationUpload":"Internal entry composition: the supplied encoder writes every file. Hooks are entry-owned implementation wiring.","rapier/Effort":"Lossy efforts 6-9 (default 7) and exact efforts 2-9. Higher efforts spend more time searching for smaller files. Lossy efforts 2-5 refuse JXL_UNSUPPORTED.","rapier/EncodeOptions":"jpegxl/rapier encode options: lossy efforts 6-9 (default 7) and exact efforts 2-9, 'exact' or {quality: 1-100}. Higher efforts take longer for smaller files. progressive, jpeg and gainMap refuse JXL_UNSUPPORTED (use jpegxl/max).","rapier/FitOptions":"Retained stub type for fit on jpegxl/rapier (fit rejects with JXL_UNSUPPORTED, use jpegxl/max or jpegxl/upload).","rapier/RapierInput":"Inputs accepted by jpegxl/rapier: pixels, canvases, ImageData, ImageBitmap, VideoFrame, non-JPEG Blob or File, and DecodedImage. JPEG files and Blobs refuse JXL_UNSUPPORTED (use jpegxl/max or jpegxl/jpeg).","rapier/VariantRequest":"Retained stub output type for variants on jpegxl/rapier (variants rejects with JXL_UNSUPPORTED, use jpegxl/max or jpegxl/upload).","rapier/VariantsOptions":"Retained stub options type for variants on jpegxl/rapier (variants rejects with JXL_UNSUPPORTED, use jpegxl/max or jpegxl/upload).","rapier/close":"Close this module's worker and helpers.\n@example await close()","rapier/configure":"Configure worker and helper settings before the first call or after close() resolves.\n@example configure({helpers: {count: 3, memoryBytes: 1 << 30}})","rapier/configureDecoder":"Register the package decoder hooks in this realm. JPEG inputs belong to jpegxl/max and jpegxl/jpeg.\n@example configureDecoder((await import('jpegxl/decode')).decode)","rapier/encode":"jpegxl/rapier: the still image encoder for single-file Markdown, drawing and painting apps, in one file.\nLossy efforts 6-9 (default 7) and exact efforts 2-9, WebGPU at lossy efforts 7-9, HDR and 16-bit samples,\nICC and alpha. Refuses effort 1, effort 10, lossy efforts 2-5, JPEG inputs,\nprogressive: true, jpeg, gainMap, fit, variants, measured fidelity, firstRegion, row sources, GPU textures\nand resumable steps with JXL_UNSUPPORTED.\n@example const {bytes} = await encode(file, {fidelity: {quality: 90}})","rapier/fit":"Unsupported in jpegxl/rapier: always rejects with JXL_UNSUPPORTED. Import fit from jpegxl/max or jpegxl/upload.","rapier/prepare":"Compile the WebAssembly kernels ahead of the first job.\n@example await prepare()","rapier/supported":"Whether this realm compiles the WebAssembly kernels with SIMD, or offers a usable WebGPU adapter.\n@example const gpu = await supported('webgpu')","rapier/variants":"Unsupported in jpegxl/rapier: always rejects with JXL_UNSUPPORTED. Import variants from jpegxl/max or jpegxl/upload.","result/Digest":"SHA-256 of the identified bytes or canonical sample description and pixels.","result/EncodedResult":"A result that always holds a file: what encode, capture, recompress, restore, format and animation's encode resolve with.","result/ImageJob":"An ordinary image operation. The original is supplied separately to the chosen execution host.","result/ImageResult":"One record per requested output, shared by ordinary calls and queues. Only fit and variants can resolve without a file. A preserved JPEG has kept: 'jpeg-bytes',\nfidelity: 'exact' and measurements: []: the original JPEG restores exactly, with no claim of a measured score.\nEmpty measurements add no independent verification claim. An encode can return meetsTarget: false with bytes when its\nmeasured look target was missed. An unmet size target (fit, variants) returns meetsTarget: false without a file.","result/ImageVerb":"The call that made a result: encode, fit, variants, capture, recompress, restore or another verb.","result/OutputFidelity":"A result retains the requested fitting range when no file meets the byte target. Result error bounds may be\nfractional finite nonnegative values (for example, decoded PNG samples). Capture inputs keep their integer bounds.","result/ResultDescription":"A target estimate in S2 units or on the named unified look scale, without a measured score.","result/ResultDescription.format":"The file's format: 'jxl', or 'jpeg' for a restored JPEG, or 'png'.","result/ResultDescription.largerThanOriginal":"True exactly when the returned file exceeds originalBytes. Omitted when no file was returned.","result/ResultDescription.originalBytes":"Original encoded input size when known, retained even when no output file meets the target.","result/ResultDescription.otherDecoders":"Present on an exact JPEG result when another decoder returns less than the whole JPEG: with an Ultra HDR gain map\nin jhgm (the default), djxl and other decoders restore the primary JPEG alone, and restore returns the whole file.","result/ResultDescription.source":"A canonical execution identity when already supplied. Ordinary calls do not hash their input.","result/ResultDescription.textMarks":"A capture: 'skipped' where the page held more marks of ink than the reader takes. The caller's boxes and the\nrepeated marks stayed exact, and unboxed text was not looked for.","result/ResultDescription.timing":"An animation's durations: 'rounded' when one was rounded to the file's tick (each frame still ends within half a tick).","result/ResultDescription.unproved":"An animation: the frames (each its first input frame) that needed a final quality-floor repair, and what was done:\n'raised' (coded at the top lossy quality and read over it) or 'exact file' (the animation's exact file returned).","result/ResultDescription.usedWebGPU":"From the entries that can run stages on WebGPU (jpegxl/rapier's encode, jpegxl/max's encode, fit and variants, animation and format's encode):\ntrue when a stage of this call ran on the device. The file is the same either way.","result/ResultFidelity":"The fidelity the file was made at, or for a fit the range it was searched in.","result/ResultMeasurement":"Measurements already made by the encoder, or attached by an independent verifier. The domain names\nwhat was measured. A 'predicted' record states the target estimate as its floor, without a score. It makes no\nper-picture measurement claim. A lower bound uses floor and an upper bound uses limit. Explicit S2 targets at efforts 1–5\nreport a guarded reconstruction score: a lower bound for the browser-decoded picture.","result/ResultMeasurement.scale":"Unified JOD mapped to the named immutable look scale. The score and floor use that scale's units.","result/ResultMeasurement.view":"Absent: the picture as it is, 8-bit sRGB. 'pu21': a high dynamic range picture seen through PU21 (203 cd/m2 is white, light above it counts), scored by the same SSIMULACRA 2. 'without-noise': the file as coded before the noise it was asked to carry was added.","result/ResultOtherDecoders":"Another decoder (libjxl's djxl) returns this JPEG without its last `missing` bytes. Jpegxl/jpeg's restore returns\nall of it. 'past-jbrd': data after the JPEG's end travels outside the reconstruction box. This happens for tails\nlonger than the 4,260,096 bytes the box holds, or when an Ultra HDR gain map is kept in a jhgm bundle.","result/ResultReason":"A requested target could not be met. Codes keep their ordinary meanings.","result/ResultSource":"What the result was made from: bytes or pixels, and the SHA-256 of them.","result/ResultTransform":"The transform applied to the original for this output: area averaging in linear light to width and height.","resumable/AdvanceOptions":"Options for advancing a resumable job within this call's budget.","resumable/AdvanceOptions.budget":"`ms`: positive milliseconds, at most 60000. Defaults to {ms: 30}. A call advances at least one step. `reads`: the store\nreads a call may make, for a host that allows few calls a request (none by default).","resumable/AdvanceOptions.verify":"jpegxl/verify's verify, for a job started with it (an advance without it refuses with JXL_OPTIONS).","resumable/AdvanceResult":"The saved checkpoint, completion state and parts released by an advance.","resumable/AdvanceResult.released":"The parts the given checkpoint reached and this one does not. Delete them once this checkpoint is kept, unless\nanother job's checkpoint reaches the same part (parts are content-addressed).","resumable/Checkpoint":"An opaque JSON record returned by start or advance. Persist it unchanged after the call's writes finish,\nusing revision to guard the host's save, and pass the latest saved record to the next call. The driver\nrejects stale, changed or foreign records. Keep checkpoints where only your service writes them. The original and\nparts may be in any store, and every byte read back is checked. The brand exists only in the type system.","resumable/FinishOptions":"Options for assembling the output of a finished resumable job.","resumable/FinishOptions.input":"The input start was given, the same descriptor: a checkpoint of another original is refused.","resumable/FinishOptions.signal":"Aborts this call. The job stays resumable from its last checkpoint. Explicit undefined is accepted.","resumable/OperationContext.memoryBytes":"Optional memory admission, in bytes, on each call. Uses measured working sets with 10% headroom and\n32,000,000 bytes for the host. Unmeasured sizes, source types or verification choices refuse with JXL_MEMORY.\nMeasurements cover PNG8 encode/fit and baseline 4:2:0 JPEG recompress. On advance it also bounds what a call holds\nof the job's saved values (JXL_MEMORY past it). Without it the host's allocation is the limit.","resumable/OperationContext.operation":"Pass the imported verb itself: capture, recompress, restore, encode, fit, variants or verify.","resumable/OperationContext.store":"Where the original, parts and checkpoints live. Every call of one job gets the same store.","resumable/PartRef":"An immutable stored part, at most 1 MiB. hash is its SHA-256 as 64 lowercase hexadecimal characters.","resumable/ResumableCaptureCompleteOptions":"capture-complete's data-only saved options: its rectangles too.","resumable/ResumableCaptureOptions":"Capture's data-only saved options. Per-call cancellation is supplied to advance or finish.","resumable/ResumableDecode":"A stored JPEG XL, such as a JPEG's lossless one, whose picture is its decode: jpegxl/decode's decode, set once with\nconfigureDecoder(decode) from jpegxl/verify. The job encodes the decoded pixels, as encode() of them would.","resumable/ResumableFile":"An encoded file (JPEG, PNG, WebP and the others an upload reads), read in the job's own steps.","resumable/ResumableFunction":"A callable carrying its own resumable steps. The private marker exists only in the type system.","resumable/ResumableInput":"The immutable original held by the store. generation is a nonempty host identifier (at most 256 characters),\nand sha256 is the original bytes' SHA-256 as 64 lowercase hexadecimal characters, without a prefix.\nJPEG operations read file bytes. Capture reads straight RGBA8 rows described by ResumablePixels. Encode, fit and\nvariants and verify read either, an encoded file named by kind 'file' (ResumableFile). Encode and fit also read a JPEG XL\nwhose decode is the picture (ResumableDecode).","resumable/ResumableInput.colorSpace":"Defaults to sRGB.","resumable/ResumableInput.renderingIntent":"The profile's rendering intent where it is not relative (0, 2 or 3). The file's header carries it.","resumable/ResumableJPEGOptions":"Recompression preserves the JPEG's coefficients and takes these ordinary JPEG settings.","resumable/ResumableOperation":"Resumable verbs: encode/fit/variants from jpegxl/max or jpegxl/upload, capture from jpegxl/capture or\njpegxl/capture-complete (every effort), recompress/restore from jpegxl/jpeg, and verify from jpegxl/verify.","resumable/ResumableOptions":"The data options an operation saves in its plan. Callbacks and signals belong to each call.","resumable/ResumablePixels":"Straight RGBA8 rows: positive pixel dimensions. byteLength is width * height * 4.","resumable/ResumableRestoreOptions":"Restoration admits only the pixel bound in its saved plan.","resumable/ResumableStore":"write keeps one part. writeMany keeps a call's parts in one request. A store has either, or both.","resumable/ResumableUploadOptions":"encode, fit and variants save their data options: callbacks, signals and helpers belong to each call.","resumable/ResumableVerificationOptions":"Verify a separately uploaded candidate against the stored original. The host stores its nonempty byte parts under\ntheir SHA references before start. Result metadata declares a promise to check. It supplies no trusted evidence.","resumable/StartOptions":"The operation alone determines the admitted source and option shapes.","resumable/StartOptions.verify":"jpegxl/verify's verify: verify in the advances and return the whole-file verifier's receipt at\nresult.verification. The plan saves that verification was chosen. Pass the same verify to every advance. The host\nsupplies a decoder through configureDecoder where needed.","resumable/StoreReads":"Keep every part until the job no longer needs its checkpoint. Writes are idempotent and finish persisting\nbefore they resolve. A call awaits its writes before returning the checkpoint the host saves. Reads return\nthe exact requested byte range or part. A readMany result follows its references' order.","resumable/WorkerAdmission":"Whether a resumable job runs within a Cloudflare Workers isolate's 128 MB, from jpegxl's measured table: the\nNode estimate (total peak minus bare runtime) x 1.1 <= 96,000,000 B, admitted only where every measured size up to the\nfirst at least this large was admitted. Pass the imported operation function (encode, recompress, etc.), never\nthe operation name as a string. The answer rests on the next measured size bucket at least width x height pixels,\nwhich can be larger than the requested picture. A size without a matching row is not admitted.","resumable/WorkerAdmission.measured":"The next measured size at least the requested pixel count, with estimated bytes. null without a row.\nInvalid dimensions, kind or operation value refuse JXL_OPTIONS. An operation without resumable steps refuses JXL_UNSUPPORTED.","resumable/advance":"Advance the latest checkpoint within this call's budget, awaiting every new part's write.\nInvalid budget.ms or budget.reads, or a missing verifier for a verifying checkpoint, refuses JXL_OPTIONS.\n@example const {done, checkpoint: next} = await advance(checkpoint, {operation: encode, store, input});","resumable/finish":"Assemble a finished checkpoint's output and return the ordinary result, or variants' list. verification is\npresent only when start asked for it. A verify job returns its receipt without reading either image.\nfinish does no whole-file hashing, decoding or scoring.\nAn assembled result beyond memoryBytes or a failed allocation refuses JXL_MEMORY. Incomplete or missing saved output refuses JXL_INPUT.\n@example const {bytes} = await finish(checkpoint, {operation: encode, store, input});","resumable/start":"Start the operation over the stored original and return its first durable checkpoint.\nInvalid operation, store or verification settings refuse JXL_OPTIONS. An operation without resumable steps refuses JXL_UNSUPPORTED. Missing decoder or verification setup refuses JXL_PLATFORM.\n@example const checkpoint = await start({operation: encode, store, input, options: {fidelity: {quality: 82}}}); // encode from jpegxl/upload","resumable/workerAdmission":"Malformed option records, unknown option keys and invalid maxPixels refuse JXL_OPTIONS.\nVerification estimates read result.kept. Stored result and part identities are checked when the job starts.\n@example const {admitted} = workerAdmission({operation: encode, width: 4032, height: 3024});","serve/ServeNodeResponse":"node:http's response: status, headers and body are written to it.","serve/ServeOptions":"How serve answers: cache header, entity tag, pixel bound and abort.","serve/ServeOptions.cacheControl":"Cache-Control header (default 'private, no-cache', pass 'public, max-age=31536000, immutable' for public, content-addressed URLs).","serve/ServeOptions.etag":"The stored file's entity tag. Each representation gets its own (-jxl, -jpeg). Default: the first 128 bits of the file's SHA-256, computed\nonce per stored Uint8Array or Blob (pass a new array, or your own etag, after changing its bytes, a large file's own\nkey or version is a cheap etag).","serve/ServeOptions.fallback":"Another representation, ranked by Accept alongside JPEG XL and any restorable JPEG. A function is called only\nwhen this representation is selected, before any 304. The response has Vary: Accept and a tag from its type and\nbytes, independent of `etag`.","serve/ServeOptions.maxBytes":"To an image/jxl client, the largest of the file's sizes in at most this many bytes. None refuses JXL_LIMIT.","serve/ServeOptions.maxPixels":"The largest picture served, in pixels. None by default. A larger one refuses JXL_DIMENSIONS.","serve/ServeOptions.responsive":"Take width from the client's Sec-CH-Viewport-Width (or Viewport-Width) times its DPR, and Vary on them.","serve/ServeOptions.width":"To an image/jxl client, the smallest of the file's sizes (1:8, 1:4, 1:2, 1:1) at least this many pixels wide, cut\nfrom the file without decoding (jpegxl/metadata slice). A file with no passes to cut is served whole.","serve/ServeRequest":"A request: a Web Request, or anything with `method` and `headers` (a Headers object or a header record).","serve/acceptsJxl":"Whether an `Accept` header prefers `image/jxl` to `alternative` (RFC 9110 12.5.1), as `serve` decides. Default `image/jpeg`.\nWith a string Accept header, a non-string alternative refuses JXL_OPTIONS.\n@example const wantsJxl = acceptsJxl(request.headers.get('accept'));","serve/serve":"Serve stored JPEG XL according to Accept, with its exact original JPEG when restorable or a supplied `fallback`.\nResponses include `Vary: Accept`, an ETag per representation, `Cache-Control`, `Content-Length`, `304` and `HEAD`.\nWith a node:http response, a refusal first answers it 500, so no client waits. Handle the promise. Invalid requests and options refuse JXL_OPTIONS, oversized pictures JXL_DIMENSIONS, and missing JPEG reconstruction data JXL_RECONSTRUCTION. Caller bytes use an ArrayBuffer or any view of one. SharedArrayBuffer backing is refused with JXL_INPUT.\n@example const response = await serve(stored, request);","types/Animation":"Frame lists are copied at the call. Callers may keep them readonly.","types/Animation.frames":"The frames, or an iterable that gives them one at a time (8-bit RGBA, the whole canvas each). An iterable is read as the coder takes frames, in windows, so a long animation never sits in memory whole. It writes the file the array of the same frames writes.","types/AnimationInput":"An animation describes its frames' samples as a still does, without orientation or extra channels.","types/AnimationOptions":"An animation, {width, height, frames}: 'exact' or a quality for every frame. No measured target.","types/AnimationOptions.effort":"1 (fastest) to 9 (smallest file). Default 7. Higher efforts take longer for smaller files.","types/AnimationOptions.fidelity":"'exact', or {quality} from 1 to 100 for every frame. Default {quality: 90}.","types/AnimationOptions.webgpu":"Animation frames run on WebAssembly. 'required' refuses with JXL_WEBGPU at every effort.","types/BitmapSurface":"An ImageBitmap, read at its size. The caller keeps it and closes it.","types/BrotliCodec":"Metadata callbacks receive owned bytes and may return bytes immediately or through any thenable.","types/Bytes":"Library-produced bytes own an ArrayBuffer. Byte callbacks may return plain Uint8Array. Encoded files use EncodedInput.","types/CanvasSurface":"A 2D, WebGL or WebGPU canvas, or an OffscreenCanvas, read at its size.","types/CaptureDecodedImage":"decode() can return 16-bit or float samples, which capture refuses. Only a verified 8-bit\ndecoded result is a capture input. Color/profile/alpha/orientation are still admitted at runtime.","types/CaptureDecoder":"(bytes, {colorSpace, format, signal}) returning 8-bit RGBA, or floats where format is 'float32', with width and height.","types/CaptureEffort":"A capture's effort in jpegxl/capture (1-5). jpegxl/upload takes 1-3, and\njpegxl/capture-complete takes every Effort, 1-9. jpegxl/rapier and jpegxl/max have no capture() export.","types/CaptureFidelity":"A capture's fidelity: 'exact' (the default), or every sample within maxError of the input. Choose one measure.","types/CaptureInput":"What a capture reads: ImageInput with 8-bit pixels only.","types/CaptureOptions":"A capture runs on WebAssembly. The pixels say their colorSpace, readAs reads a canvas, bitmap or Blob in a chosen one.\neffort: 3 by default. Higher is slower and smaller, with the same pixels at the same quality, and each effort writes its\nown file. A module refuses an effort another module carries with JXL_UNSUPPORTED and names that module, and effort\n10 with JXL_OPTIONS, naming jpegxl/max. Every module\nthat carries an effort writes the same file for the same call. Captures run on\nWebAssembly and take no webgpu.","types/CaptureOptions.effort":"1 (fastest) to 5 (smallest file in jpegxl/capture). Default 3: fast, not the smallest file. Higher efforts take longer for smaller files (use jpegxl/capture-complete for efforts 6-9).","types/CaptureOptions.fidelity":"'exact' (default), or {maxError} 0 to 8: every sample within that many levels of the input.","types/CaptureOptions.readAs":"Space a canvas, bitmap or Blob is read in: 'srgb' or 'display-p3'. If omitted, sRGB or the source's own. Pixels you pass say their own.","types/CapturePhotoFidelity":"Exact by default. A maxError is integer 0–8. Quality 1–100 offers photographic capture, with 100 normalized to exact:\neach photo gets its own coding, aimed at the look on the Rapier Meter that number names.\nFidelity is one exclusive choice. The picture itself continues to describe its samples.","types/CapturePhotoOptions":"exactRects: kept exact inside lossy photos (text whose boxes the caller knows). photoRects: pictures the caller knows\nof (an <img>'s box). Lossy only where the encoder also finds a photo there. effort: 1-9 accepted.\nEfforts 1-5 predict the photo's look without decoder setup. Efforts 6-9 measure the completed file and search for a qualifying winner.","types/CapturePhotoOptions.effort":"1 (fastest) to 9 (smallest file). Default 3: fast, not the smallest file. A higher effort such as 7 takes longer and\noften writes a significantly smaller one where the page holds photos. Efforts 1-5 predict the look, 6-9 measure it.","types/CapturePhotoOptions.exactRects":"Rectangles kept exact inside lossy photos. text boxes the caller knows.","types/CapturePhotoOptions.fidelity":"'exact' (default), {maxError} 0 to 8, or {quality} from 1 to 100 to code photos lossy.","types/CapturePhotoOptions.photoRects":"Rectangles the caller knows are pictures. Coded lossy only where the encoder also finds a photo.","types/CapturePhotoOptions.textComplete":"Set by page-rects with its record: exactRects covers all the page's text, even when empty.","types/CapturePhotoOptions.withoutText":"The same canvas drawn again with its text transparent, in the main capture's color description: where the two\ndiffer is text, kept exact. The rest of a solidText box over a photo is coded with the photo.\nrects: the boxes whose text was made transparent for certain.","types/CapturePicture":"A host's JPEG XL decoder for configureDecoder where no browser decodes JPEG XL: jpegxl/decode's decode, or any\nfunction answering the whole file in the asked color space, straight alpha. An sRGB file is asked for floats (straight RGB\nor RGBA, 0 to 1). A decoder that gives none throws an error with code 'JXL_UNSUPPORTED' and is asked for 8-bit RGBA.\nHooks receive owned bytes and supplied options.","types/CapturePixels":"A capture takes straight RGBA8, not the deeper sample descriptions accepted by encode.","types/CaptureRect":"A rectangle in whole canvas pixels. width and height are positive safe integers. Parts outside the canvas are ignored.","types/CaptureRowBand":"Capture row bands supply 8-bit pixels or a native surface.","types/CodecConfig":"A module's settings. Browser imports inside your own worker run in place without a nested queue worker.\nCold calls copy plain pixels and options and read 2D canvases before the module loads. maxPendingJobs includes these calls.\nmaxPendingBytes bounds their total retained snapshot bytes until they settle.\nLoaded in-place calls, including Node, Deno, Bun, and edge calls, make no queue copy.\nworkerFactory, workerStartupTimeout, and maxPendingBytes have no effect there. maxPendingJobs still applies.","types/CodecConfig.helpers":"Helper workers granted only from this reservation: at most `count` helpers (0 or more) inside `memoryBytes`, the queue's\nuntil close(): prepare() may start them before a job, and one that ends is replaced. None by default. The CPU count\ngrants nothing.\nThe bytes are the same with any number of helpers. `true` sizes them by the device: one fewer than its cores, 96 MiB\neach within a sixteenth of a phone's memory (an eighth of a computer's, two helpers where the browser does not say).\nIn place, changing or removing this reservation with configure() retires its previous helpers. Calls still take\ntheir input at the call. New helper work and successful completion wait for retirement. close() joins it too,\nand a failed retirement rejects with JXL_WORKER. An operation's own failure keeps its original value.","types/CodecConfig.maxPendingBytes":"A job is pending from acceptance until its resources are released, queued or running. A canceled running job has\nrejected but stays pending until its work lets go of them. The pending jobs' retained input and options together,\nin bytes (a quarter of navigator.deviceMemory in a browser, 1 GB where it does not say, else no bound). A job past it refuses\nJXL_MEMORY. It counts input and options only, not the work's memory. Canvas and bitmap accounting does not measure\nnative storage or peak memory, and is not a promise that the host holds the input.","types/CodecConfig.maxPendingJobs":"Pending jobs, queued or running, at once. One more refuses JXL_MEMORY.","types/CodecConfig.maxPixels":"The largest picture any operation admits, restore included. None by default. A side is at most 2^30. A picture's\npixels still count against maxPendingBytes.","types/CodecConfig.webgpu":"Left out: use it where it helps. Lossy stills at efforts 7-9, and jpegxl/max's lossy or exact 8-bit stills at effort 10, can use\nWebGPU from the size this version measured it faster. Phones use the CPU by default unless 'required'. Otherwise they use WebAssembly and write the same file.\nExact effort 10 accepts profiles and named color spaces on WebGPU. The result's usedWebGPU says whether a stage\nran on the device.\n'required': the GPU, at any size, or a refusal (JXL_WEBGPU) if no usable device is available, a device fails the\njob, or the chosen route runs only on WebAssembly. Lossy routes on WebAssembly include animation frames, a\nmeasured fidelity, codestream features, an ICC profile, deeper or HDR samples, premultiplied alpha and color\nspaces other than sRGB. Exact efforts 1-9, deeper exact samples and preserved JPEG reconstruction also run on\nWebAssembly. Which coding a picture's content selects (a screen, a palette) never refuses.\nOn jpegxl/rapier, jpegxl/max and jpegxl/format, prepare() refuses without an adapter.\nfalse: never ask for a device.","types/CodecConfig.workerFactory":"Returns a fresh worker running this module's own file as its worker each time it is called: in a browser\n`new Worker(url, {type: 'module', name: '<module> worker'})` (such as `'rapier-jxl/upload worker'`), in Node a worker\nthread with that name as its workerData. The queue owns it: it may end it and start another (when a job running on\nit is canceled, or the worker stops), and ends the last on close().","types/ColorEncoding":"A color encoding as a file names it, and as decoded samples are in.","types/ColorEncoding.iccSpace":"Decoded samples a profile describes: the profile's color space signature ('RGB ', 'GRAY', 'CMYK', ...).","types/ColorEncoding.invertedCMYK":"Decoded CMYK samples: true, as JPEG XL stores ink inverted.","types/ColorEncoding.space":"'cmyk': a CMYK profile describes decoded native planes (JPEG XL stores them inverted, as ink).","types/ColorEncoding.transferFunction":"'icc': an ICC profile describes the samples (decode's icc or rgbaICC), and no white point or primaries stand beside it.","types/DecodeInternals":"The decoder's work counters stay internal at their defaults. A lowered maxTotalSamples also caps the samples held at once.","types/DecodeOptions":"What decode takes: output format, color space, orientation, region and the like, with the limits and JobOptions.","types/DecodedImage":"`header` is the whole file's image header, as decode parsed it: header()'s fields for the same file, plus `icc`, the\nfile's own profile (header() reads no profile and may read only the file's first bytes). `metadata` (Exif, XMP,\nJUMBF) is inspect's detail, as everywhere.","types/DecodedImageOf":"decode()'s result, frames and preview for the format and extraChannels options asked: 'uint8' gives a Uint8ClampedArray,\n'uint16' a Uint16Array, 'float32' a Float32Array, and extraChannels: true types extraChannels as DecodedExtraChannelPlane[].","types/DecodedSamples":"Decoded samples: 8-bit as a Uint8ClampedArray (what ImageData takes), 16-bit as Uint16Array, float as Float32Array.","types/Described":"The description keys, refused in the options.","types/EditChanges":"At least one defined edit is required. Input limits alone request no change.","types/Edits":"edit's changes: the metadata (exif, xmp, jumb, null removes, undefined keeps, compression) first, then the\ncontainer's framing (chunkSize, fragmentOrder, ...). The codestream and every other box stay exact. Caller metadata\npayloads use any ArrayBuffer view of their byte range. SharedArrayBuffer backing is refused at runtime with JXL_INPUT.","types/Edits.compression":"When compression and compress are omitted, newly written metadata stays uncompressed. auto uses brob only when\nits full payload is smaller. brotli always compresses. Passing compress without compression uses auto.","types/Effort":"1 (fastest) to 9 (smallest file). Higher efforts spend more time searching for smaller files.","types/EncodeOptions":"The full still encoder's options. jpegxl/max specializes the effort range to include 10.","types/EncodedInput":"Encoded bytes, as a whole buffer or a view of its byte range. Shared and detached storage is refused at runtime.\nA file input must be nonempty. Stream chunks may be empty.","types/EncodingExecution":"The score to reach: {ssimulacra2}. The search seeks the smallest qualifying candidate it finds. Check the result's meetsTarget.","types/EncodingExecution.effort":"1 (fastest) to 9 (smallest file). Default 7. Higher efforts take longer for smaller files at the same fidelity, writing the same file on every host.","types/EncodingExecution.firstRegion":"The groups covering this rectangle come first in the file, so a browser loading it shows the rectangle before the\nrest. The pixels are unchanged. Other codestream settings, such as upsampling, are format({kind: 'photo'})'s.","types/EncodingExecution.gainMap":"In jpegxl/max, an Ultra HDR JPEG's gain map: kept as a jhgm box by default, as in recompress. Pass false to keep it inside jbrd only. Refused JXL_UNSUPPORTED in jpegxl/rapier.","types/EncodingExecution.jpeg":"In jpegxl/max and jpegxl/upload, encode a JPEG's decoded pixels without reconstruction data. Omitted, an unchanged JPEG is preserved for\n'exact'. A look request at efforts 6-10 in jpegxl/max compares reversible recompression with the pixel result. Refused JXL_UNSUPPORTED in jpegxl/rapier.","types/EncodingExecution.progressive":"In jpegxl/max and jpegxl/upload, lossy pictures in three passes over the 1:8 image (1:4, 1:2, then the rest): a browser loading the file sharpens\nit in steps, and jpegxl/metadata slice() cuts each size from it. The same picture in a file a few percent\nlarger. A picture the encoder codes as graphics (Modular) keeps one pass. Exact fidelity refuses JXL_OPTIONS, and jpegxl/rapier refuses progressive: true with JXL_UNSUPPORTED.","types/EncodingExecution.readAs":"Space a canvas, bitmap or Blob is read in: 'srgb' or 'display-p3'. If omitted, sRGB or the source's own. Pixels you pass say their own.","types/EncodingExecution.webgpu":"As CodecConfig.webgpu: the call's setting wins over configure's.","types/ErrorCode":"Codes identify refusals raised by rapier-jxl, while caller callback errors and abort reasons pass through unchanged. The call: JXL_OPTIONS (an option is unknown or its value is\nnot allowed). The input: JXL_INPUT (the picture or bytes are missing, empty, not what the call takes, or a file that changed while it was read), JXL_DIMENSIONS\n(the picture is over maxPixels or the side limit), JXL_JPEG (the bytes are not a JPEG), JXL_DECODE (the file is not a valid\nJPEG XL), JXL_RECONSTRUCTION (no JPEG reconstruction data), JXL_TARGET (a measured fidelity this version cannot reach),\nJXL_PLATFORM (an input this realm cannot decode, or a host API this call needs, a missing decoder's message names\nconfigureDecoder or the effort that runs here). A bound: JXL_MEMORY (not enough\nmemory for this picture here, or the queue's maxPendingBytes, maxPendingJobs), JXL_LIMIT (a parser's maxInputBytes or\nmaxBytes, a written file over its byte bound, or capture's rectangle budget). The host: JXL_WASM (no\nWebAssembly with SIMD here), JXL_WEBGPU (webgpu: 'required' and a job this version would run on WebAssembly: efforts 1-6,\nexact efforts 1-9, no usable device, a device that failed the job, or a route this version runs on WebAssembly only),\nJXL_WORKER (the worker could not start, stopped or failed, its message names the fix: a blocked worker-src, a start\nthat timed out), JXL_IO (a Blob or an image request could not be read). The lifecycle: JXL_CLOSED (the module's queue is\nclosed). A job canceled through its signal rejects with that signal's reason, an AbortError DOMException unless you\npassed one. Not done by this version: JXL_UNSUPPORTED, a valid request or file asking for\nsomething this version does not do. The setup commands: JXL_SETUP (`add` or `remove` cannot change a project's files\nsafely. Its message names the step to do by hand). JXL_INTERNAL means a fault in jpegxl itself. A code keeps its meaning through 9.x. New codes arrive only as additions.","types/ExactRect":"edge: the rectangle holds a drawn edge (a border, an outline, a stroke). Photographs code as they would without it,\nand only flat or smooth areas keep it exact.","types/ExtraChannelInfo":"An extra channel as the header declares it. type: alpha 0, depth 1, spot 2, selection 3, black 4, CFA 5, thermal 6,\noptional 15, nonoptional 16. dimShift: the channel's resolution is the image's divided by 2 ** dimShift.","types/FidelityKey":"One measure and no other, as the runtime refuses an object naming two.","types/FitFidelity":"{quality: max} searches from max down to 1. If omitted, from 90 down to 1. A range sets both bounds. 'exact' never becomes lossy.","types/FitOptions.fidelity":"'exact', or {quality} as the highest quality, or {quality: {min, max}}. Default searches 90 down to 1.","types/FitOptions.maxBytes":"Largest file in bytes. An unmet target resolves with meetsTarget false and no file.","types/Float16Samples":"Half floats as a Float16Array holds them (typed here by its shape: TypeScript's lib has the global only in esnext).\nRead as sampleFormat 'float16', as a Uint16Array of their bits with sampleFormat 'float16' is.","types/FrameSurface":"A WebCodecs VideoFrame (a camera, a screen capture, a decoded video): read at its display size, converted by the\nbrowser from its own color space to sRGB, or to readAs. The caller keeps it and closes it.","types/GPUTextureLike":"A WebGPU texture (2D, one sample, COPY_SRC usage, rgba8unorm, bgra8unorm, their -srgb forms, rgba16float or\nrgba32float), read from mip level 0 and its `layer` in the realm of its device: the copy is submitted at the call, so GPU work\nsubmitted later does not reach the file. A texture carries no color meaning: the description says it. Unsaid, 8-bit\nformats are sRGB and float formats linear sRGB. Through a module's worker queue it is read in the page, then queued.","types/Handed":"A pixel call's handoff (encode, fit, variants, capture).","types/Handed.transfer":"true: the call takes the pixels' ArrayBuffer (an animation's frames') instead of copying it. The caller's buffer\nis empty afterwards. A call refused leaves it as it was. A SharedArrayBuffer is refused with JXL_INPUT.","types/HeaderBitDepth":"The sample depth and floating-point layout declared by the image header.","types/HeaderOptions":"The header alone, read synchronously (jpegxl/metadata header): no metadata is read, so no maxMetadataBytes.","types/ImageHeader":"The image header: header() returns it, inspect() adds the details asked for, and decode() returns it as `header`.\n`reconstruction`: a JPEG reconstruction box was among the bytes read (on a file's first bytes, false says nothing).","types/ImageHeader.animation":"Tick rate in ticks per second (numerator / denominator). 0 loops repeats forever.","types/ImageHeader.icc":"decode's header only: the file's own ICC profile, whatever space the samples were decoded to. header() and inspect()\nread no profile.","types/ImageHeader.orientation":"The Exif value, 1-8.","types/ImageHeader.toneMapping":"HDR tone mapping: intensityTarget and minNits in nits (cd/m^2). linearBelow in nits when relativeToMaxDisplay is false, or 0..1 fraction of intensityTarget when true.","types/ImageInfo":"What inspect reads with no pixel decoded: the image header, and each detail asked for. A field absent because it was\nnot asked for says nothing about the file. `reconstruction`: a JPEG reconstruction box was among the bytes read. It\ndoes not prove restore will succeed, and false on a file's first bytes says nothing. restore decides.","types/ImageInput":"What an encode, fit or variants call reads: pixels, a decode result, a canvas, bitmap, video frame, Blob, rows or a GPU texture.","types/InspectOptions":"details: 'metadata' (Exif, XMP, JUMBF) and 'layout' (the container: boxes, fragments, the codestream). None by\ndefault: the header alone, no metadata inflated, no copy of the codestream.","types/InspectOptions.decompress":"A Brotli decoder for compressed metadata the built-in reader does not take. Used with details metadata.","types/InspectOptions.details":"'metadata' reads Exif, XMP and JUMBF. 'layout' reads the container's boxes and codestream. None by default.","types/JPEGOptions":"JPEG recompression runs on WebAssembly.","types/JPEGOptions.effort":"1 (fastest) to 9 (smallest file). Default 7, as encode's. Higher efforts take longer for smaller files.","types/JobOptions":"maxPixels: the largest picture this call admits, the caller's bound. None by default. A side is at most 2^30 (the JPEG\nXL size field). Under configure's the smaller of the two holds. Above 40,000,000 an encode or\ncapture is coded in bands of about 4 MP, composed as one still, so working memory stays about one band's beside the\ninput. Where the host cannot hold the work, the call refuses JXL_MEMORY.","types/JobOptions.maxPixels":"Most pixels the call admits. None by default. Larger refuses JXL_DIMENSIONS.","types/JobOptions.onProgress":"Called with 0 when the job starts, rising to 1 before the result. A throw or rejection cancels the job.","types/JobOptions.signal":"Aborting before this call's promise settles rejects it with the signal's reason.\nShare one AbortController's signal among calls to cancel them together.\nA call whose promise has already settled keeps its result.","types/JpegRecompress":"jpegxl/jpeg's recompress: how an encoder reads a JPEG where the host has none (Node, Deno, Bun).","types/MaxError":"The integer bound on each 8-bit capture sample, from 0 to 8. Zero is exact.","types/MeasuredEncoding":"'exact', or {quality} from 1 to 100 (100 is exact). Default {quality: 90}.","types/MeasuredEncoding.fidelity":"The score to reach: {ssimulacra2}. The search seeks the smallest qualifying candidate it finds. Check the result's meetsTarget.","types/OutputSize":"Oriented dimensions: width, height or both. A side left out keeps the picture's aspect (rounded, at least 1). Each\noutput is resampled from the original, and its result names both sides. Exact describes those samples.","types/PackageDecode":"A full decoded description. configureDecoder accepts jpegxl/decode's decode as it is.","types/PixelEncoding":"effort, readAs as above. webgpu: as CodecConfig.webgpu says (the call's wins over configure's). maxPixels: as\nJobOptions says, the smaller of the call's and configure's. A larger picture refuses with JXL_DIMENSIONS before any\nwork.","types/PixelEncoding.fidelity":"'exact', or {quality} from 1 to 100 (100 is exact). Default {quality: 90}.","types/PixelFidelity":"The one fidelity choice. Its shape is exclusive. For a pixel encode, 'exact' reproduces the input samples in their\ntagged color space. {quality}: 1 to 100, fractions allowed. 100 is 'exact'. The number aims at a look on the Rapier\nMeter (scaled to SSIMULACRA 2), measured from effort 5 up and predicted at efforts 1-4, and the file is the smallest\nthis version finds with that look. Samples are read in their own domain (deeper integers by their depth, floats as\nnumbers, linear through sRGB's curve). {ssimulacra2}: in jpegxl/max, the smallest file its search finds reaching that\nscore under this version's own SSIMULACRA 2 metric, for 8-bit straight sRGB RGBA.\nDefault {quality: 90}.","types/Pixels":"A picture is width x height pixels of straight RGBA samples. Float pictures (a Float32Array, a Float16Array, or a Uint16Array\nwith sampleFormat 'float16') may be packed RGB instead, three samples a pixel, and then take alpha 1.","types/PreparationInput":"Preparation owns one still image. Streamed rows are encoded directly.","types/ReadAs":"Reads a canvas, bitmap or Blob in this space (a conversion where the source is another). pixels describe themselves.\nThe browser reads them: one that cannot (Firefox has no Display P3 canvas) gives sRGB, written and named sRGB in the record.","types/Region":"A rectangle of the picture, in whole pixels.","types/RestoredJPEG":"jpegxl/jpeg's restore: the JPEG a recompressed file holds.","types/RowSource":"A picture given a band of rows at a time, so it is never whole in memory: rows(y, count) returns rows y to\ny + count - 1 as {data} (width x count RGBA samples, described by the source) or a canvas, bitmap or video frame of\nwidth x count (8-bit, in the source's colorSpace: sRGB or Display P3). Bands are asked for top to bottom and may be\nasked for again. Each is copied as it arrives, so its buffer may be reused. Coded in bands of about 4 MP. Through a\nworker queue the page answers the worker's asks. No readAs, orientation, extra channels or features.","types/SampleDescription":"What the samples are, on the image itself (the image says what it is, the options what to make of it). A\ndescription key in the options is refused with JXL_OPTIONS. Defaults: sRGB, its own transfer curve, the depth of the\narray (Uint8Array 8, Uint16Array 16, Float32Array float), straight alpha. An ICC profile is the one authority when\ngiven. orientation (the Exif value): a lossy file carries it, an exact file is written as shown, its samples turned.\nextraChannels need an 8-bit lossy encode (JXL_UNSUPPORTED otherwise).","types/SampleDescription.colorEncoding":"The primaries and white point as a file states them, for a picture that is none of the named color spaces (what\n`read()` from jpegxl/hdr returns). The picture's transferFunction names its curve. Instead of colorSpace, not beside it.","types/Samples":"The typed arrays a picture's samples may be in: 8 or 16 bit integers, half or full floats.","types/StillEncoding":"The groups covering this rectangle come first in the file, so a browser loading it shows the rectangle before the\nrest. The pixels are unchanged. Other codestream settings, such as upsampling, are format({kind: 'photo'})'s.","types/TextureChannel":"An extra channel read from a texture of the input's device (a depth buffer: depth16unorm, depth32float, r16uint,\nr16float or r32float), from the input's layer, at the picture's size or its 2^dimShift reduction.","types/TextureInput":"A GPU texture read from its own device, at the encoder's size. jpegxl/max and jpegxl/capture-complete take it.","types/TextureInput.device":"The GPU operations used by readback, without a dependency on ambient WebGPU declarations.\nNative GPUDevice and GPUQueue satisfy this structural contract.","types/TextureInput.extraChannels":"Written lossy. An exact picture with extra channels is format({kind: 'channels'}) from jpegxl/format. Asked here, it refuses JXL_UNSUPPORTED.","types/TextureInput.layer":"The array layer read: a WebXR projection layer holds one eye per layer. Default 0.","types/UploadCaptureInput":"Upload's capture: its inputs, with pixels the caller makes 8-bit.","types/UploadCaptureOptions":"jpegxl/upload's capture: efforts 1-3, as its encode.","types/UploadCaptureOptions.effort":"1 (fastest) to 3 (smallest file in jpegxl/upload). Default 3: fast, not the smallest file. Use jpegxl/capture-complete at a higher effort such as 7 for smaller files where the page holds photos.","types/UploadInput":"Upload keeps the universal image inputs except GPU textures, which jpegxl/max reads.","types/UploadOptions":"jpegxl/upload's options: efforts 1-3 (default 3), 'exact' or a quality, with the full encoder's meanings. Lossy\nfloat (HDR) samples belong to jpegxl/rapier (efforts 6-9) or jpegxl/max, and GPU textures and firstRegion belong to jpegxl/max: refused JXL_UNSUPPORTED. Upload runs on\nWebAssembly: it takes no webgpu.","types/UploadOptions.effort":"1 (fastest) to 3 (smallest file in jpegxl/upload). Default 3: fast uploads, not the smallest files. Use jpegxl/rapier or jpegxl/max at effort 7 or higher for smaller files.","types/UploadOptions.fidelity":"'exact', or {quality} from 1 to 100 (100 is exact). Default {quality: 90}.","types/UploadOptions.gainMap":"An Ultra HDR JPEG's gain map: kept as a jhgm box by default, as in recompress. Pass false to keep it inside jbrd only.","types/UploadOptions.jpeg":"Encode a JPEG's decoded pixels without reconstruction data. Omitted, an unchanged 'exact' JPEG preserves the original file.","types/UploadOptions.maxPixels":"Most pixels the call admits. None by default. Larger refuses JXL_DIMENSIONS.","types/UploadOptions.progressive":"As encode's progressive.","types/UploadOptions.readAs":"Space a canvas, bitmap or Blob is read in: 'srgb' or 'display-p3'. If omitted, sRGB or the source's own. Pixels you pass say their own.","types/VariantRequest.effort":"As encode's effort.","types/VariantRequest.fidelity":"As fit's fidelity.","types/VariantRequest.jpeg":"As encode's JPEG policy.","types/VariantRequest.maxBytes":"Largest file in bytes for this output.","types/VariantRequest.progressive":"As encode's progressive.","types/VariantRequest.upscale":"true: a side past the source's enlarges. By default it gives the source's.","types/VariantsOptions":"Options for independently sized outputs from one source picture.","types/VariantsOptions.outputs":"One entry per file wanted: its size, and its own effort, fidelity, JPEG policy or maxBytes.","types/VideoSurface":"A <video> (playing, or paused on a frame): read as the frame it shows, as a VideoFrame of it is. Refused JXL_INPUT\nbefore it has a frame (readyState below 2) or when the browser will not read it (cross-origin without CORS).","types/WorkerLike":"A worker a module's queue talks to: a browser or Deno Worker (addEventListener with removeEventListener), or Node's\nworker_threads Worker (on with off).","upload/capture":"@example const {bytes} = await capture(canvas);","upload/close":"Ends this module's worker and helpers. The next call starts them again.\nCancels cold calls still waiting to start. Calls already running in place are neither canceled nor awaited.\n@example await close();","upload/configure":"Settings for following calls. Configure before the first call or after close() resolves.\nA browser import on a page uses this module's worker. Inside your own worker it runs in place without\na nested queue worker. Cold calls copy plain pixels and options and read 2D canvases before the module loads.\nmaxPendingJobs includes these calls. maxPendingBytes bounds their total retained snapshot bytes until they settle.\nLoaded in-place calls, including Node, Deno, Bun, and edge calls, make no queue copy. workerFactory,\nworkerStartupTimeout, and maxPendingBytes have no effect there. maxPendingJobs still applies.\nConfiguring during a configured call refuses JXL_OPTIONS. An unconfigured call keeps running unchanged.\n@example configure({maxPendingJobs: 4});","upload/configureDecoder":"The upload encoder in one file: a page's calls run in its own worker. Calls in a worker, Node and edge hosts run in place: a File, Blob, canvas or pixels in. Efforts 1-3 (default 3: fast uploads, not the smallest files). An exact, unchanged\nJPEG preserves the original file. jpeg: 'pixels' requires pixel encoding instead.\n`encode` from `jpegxl/max` writes the same file at efforts 1-3 and runs efforts 4-10 too (`jpegxl/rapier` runs lossy efforts 6-9 and exact efforts 2-9).\nFor JPEG input in Node, Deno, Bun or a Worker, the setup call is configureDecoder, exported here as from `jpegxl/max`.\nEfforts 4-9 refuse JXL_UNSUPPORTED, and effort 10 refuses JXL_OPTIONS. Passing webgpu refuses JXL_OPTIONS.\n@example configureDecoder((await import('jpegxl/decode')).decode, null, (await import('jpegxl/jpeg')).recompress);","upload/encode":"@example const {bytes} = await encode(file, {fidelity: {quality: 82}});","upload/fit":"Owned still preparation at the source depth. Efforts 1-3. No features, measured targets, textures or rows.\nExact float preparation preserves its samples. Upload refuses lossy float encoding.\n@example const {bytes, meetsTarget} = await fit(file, {maxBytes: 100_000}); // bytes is null when nothing fits","upload/prepare":"Compiles the kernels (and, for 'capture', warms the capture coder), with no job.\nAn operation other than 'encode' or 'capture' refuses JXL_OPTIONS.\n@example await prepare('capture');","upload/supported":"True when this realm runs these encoders. supported('webgpu') is false: this module runs on WebAssembly only.\n@example const gpu = await supported('webgpu');","upload/variants":"Every output is resampled independently from the owned original. An error rejects the whole call.\n@example const [small, large] = await variants(file, {outputs: [{width: 480}, {width: 1440}]});","verify/ExtraChannelEvidence":"Sample error measured on one extra channel in the reference channel's sample domain.","verify/FailedVerificationReceipt":"Available on a failed comparison when the original and output were admitted.","verify/NormalEvidence":"Angular error in degrees measured on a named .u / .v octahedral normal pair.","verify/ProtectionEvidence":"Evidence for the exact-pixel selection supplied to verification.","verify/ProtectionEvidence.digest":"SHA-256 of the canonical output dimensions and selected pixel set.","verify/ProtectionEvidence.exact":"Every selected decoded RGBA sample equals its reference.","verify/VerificationDetails":"The digests, measurements and limits recorded by verification.","verify/VerificationDetails.arithmetic":"An SSIMULACRA 2 score is libjxl's definition read as binary64 would read it (within 0.00001), not libjxl\n0.12's binary32 tool, which reads smooth, bright and large pictures up to several points lower.","verify/VerificationDetails.colorScope":"'opaque': color was compared only where alpha is 255 (alpha everywhere). This browser hands its decode back\npremultiplied and no decoder was configured. configureDecoder(decode, restore) compares every sample.","verify/VerificationDetails.decodedScore":"Beside a noise-off reading: the decoded reading, what every decoder shows.","verify/VerificationDetails.extraChannels":"Per-channel error for each extra channel beyond RGBA's straight alpha, reported without deciding verification.","verify/VerificationDetails.libjxlScore":"The same file's SSIMULACRA 2 as libjxl defines it, read by libjxl 0.12's binary32 arithmetic: what libjxl's\n`ssimulacra2` tool prints for it. Beside every score.","verify/VerificationDetails.metric":"'unified-look': rapier-jxl's look, the reading its encoder aims at (the unified meter's look on `scale`). 'ssimulacra2':\na file whose record says its encoder aimed on SSIMULACRA 2. 'max-error': a sample error bound.","verify/VerificationDetails.normals":"Angular error in degrees for each named .u / .v octahedral normal pair among extraChannels.","verify/VerificationDetails.notChecked":"'noise': the record's look was searched with the noise off and only another decoder was here: that look is not\nchecked. The file verifies only where its decoded reading, noise and all, meets the floor.","verify/VerificationDetails.otherDecoders":"A JPEG restore whose last bytes another decoder does not return, measured on the file.","verify/VerificationDetails.protection":"Proves only the supplied selection. Its completeness is the caller's separate obligation.","verify/VerificationDetails.scale":"The look's scale, beside a 'unified-look' score.","verify/VerificationDetails.targetOrigin":"A quality predictor is a declared score target, not a same-picture WebP comparison.","verify/VerificationDetails.unchecked":"The record's measurements this verification did not measure (another metric, or a region): not vouched for.","verify/VerificationDetails.view":"'without-noise': the record's look was searched with the noise off, and `score` is the file's noise-off reading\n(jpegxl/decode's alone gives it). 'pu21': a high dynamic range file read through PU21.","verify/VerificationError":"What verify rejects with: a JXL_ code, and the failed receipt when the comparison ran.","verify/VerificationReceipt":"Independent evidence bound to the original and the actual output file.","verify/VerifyOptions":"Options for independent verification.","verify/VerifyOptions.protection":"Pixels that must decode exactly, whatever the output's fidelity.","verify/VerifyProtection":"Explicit exact-pixel obligations in output-canvas coordinates, snapshotted at verify().\nApplies to an unrotated still raster, including a transformed still reference.\nSupply the actual selected mask for conditional text or edge protection. Hints are not masks.","verify/VerifyProtection.exactRects":"Unconditional full rectangles. Negative/off-canvas coordinates are clipped. Overlapping pixels count once.","verify/VerifyProtection.mask":"One binary byte per output pixel, 1 = exact. The selection unions with exactRects.","verify/configureDecoder":"In a browser, direct verify() reads 8-bit sRGB and Display P3 stills with the browser's own JPEG XL decode, and direct\nverify() in Node, Deno and Bun needs nothing. Resumable verification (jpegxl/resumable with verify), and elsewhere\nfor recompressed JPEGs, row sources, animations, more than 8 bits, float samples, extra channels or\nother color, the one setup step is `configureDecoder(decode, restore)` with jpegxl/decode's decode and\njpegxl/jpeg's restore. Without it those refuse JXL_PLATFORM, naming it. One call serves every jpegxl module.\n@example configureDecoder((await import('jpegxl/decode')).decode, (await import('jpegxl/jpeg')).restore);","verify/verify":"@example const receipt = await verify(pixels, result);","wasm-modules/WasmModuleName":"The package's canonical WebAssembly modules, compiled by the host.","wasm-modules/provideWasm":"Supply canonical modules before the first codec call in this realm. Each entry uses its own instance memory.\nImport the modules and assets from the same package version. Repeated calls preserve modules already supplied."};
const wordsOf = (ctx, file, name, doc) => {
  const key = file.replace(/^types\//, '').replace(/\.d\.m?ts$/, '') + '/' + name, words = docText(doc);
  ctx.heard?.(key, words);
  return words || TYPE_WORDS[key] || '';
};
export async function typeWords(readText, files) {
  const words = {}, ctx = {readText, modules: new Map(), members: new Map(), heard: (key, doc) => { if (doc) words[key] ??= doc; }};
  for (const file of files) for (const decl of (await loadModule(ctx, file)).decls.values()) await membersOf(ctx, decl);
  return Object.fromEntries(Object.entries(words).sort(([a], [b]) => a < b ? -1 : 1));
}

function splitDoc(doc) {
  const prose = [], examples = [];
  let current = null;
  for (const line of String(doc || '').split('\n')) {
    const trimmed = line.trim();
    const match = /^@example(?:\s+(.*))?$/.exec(trimmed);
    if (match) {
      if (current !== null) examples.push(current.join('\n').trim());
      current = match[1] ? [match[1]] : [];
    } else if (current !== null) {
      if (/^@\w+/.test(trimmed)) { examples.push(current.join('\n').trim()); current = null; prose.push(line); }
      else current.push(line);
    } else prose.push(line);
  }
  if (current !== null) examples.push(current.join('\n').trim());
  return {prose: prose.join('\n').trim(), examples: examples.filter(Boolean)};
}

function specFile(from, spec) {
  if (!spec || !spec.startsWith('.')) return null;
  const resolved = resolveRel(from, spec);
  if (!resolved) return null;
  if (/\.d\.m?ts$/.test(resolved)) return resolved;
  return resolved.replace(/\.m?js$/, '') + '.d.mts';
}

async function loadModule(ctx, file) {
  const rel = normalizeRel(file);
  if (!rel) return {file: '', decls: new Map(), from: [], imports: new Map()};
  if (ctx.modules.has(rel)) return ctx.modules.get(rel);
  const mod = {file: rel, decls: new Map(), from: [], imports: new Map()};
  ctx.modules.set(rel, mod);
  const src = await ctx.readText(rel);
  if (!src) return mod;
  for (const {text, doc} of items(src, ';', true)) {
    let m;
    if ((m = /^import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+['"](.+)['"]$/s.exec(text))) {
      for (const part of m[1].split(',')) {
        const [orig, local] = part.trim().replace(/^type\s+/, '').split(/\s+as\s+/);
        if (orig) mod.imports.set(local || orig, {orig, from: m[2]});
      }
    } else if ((m = /^export\s+(type\s+)?\{([^}]*)\}\s+from\s+['"](.+)['"]$/s.exec(text))) {
      const allType = !!m[1];
      mod.from.push({
        typeOnly: allType,
        names: m[2].split(',').map(part => part.trim()).filter(Boolean).map(part => {
          const isType = allType || /^type\s+/.test(part);
          const [orig, as] = part.replace(/^type\s+/, '').split(/\s+as\s+/);
          return {orig, as: as || orig, typeOnly: isType};
        }),
        from: m[3],
      });
    } else if ((m = /^export\s+\*\s+from\s+['"](.+)['"]$/.exec(text))) {
      mod.from.push({typeOnly: false, names: null, from: m[1]});
    } else if ((m = /^(export\s+)?(?:declare\s+)?(function|const|let|class|interface|type|enum)\s+([A-Za-z_$][\w$]*)/.exec(text))) {
      const kind = m[2], name = m[3];
      const prior = mod.decls.get(name);
      if (prior && kind === 'function') { prior.signatures.push(plain(text)); continue; }
      mod.decls.set(name, {name, kind, exported: !!m[1], doc: wordsOf(ctx, rel, name, doc), text: plain(text), raw: text, signatures: [plain(text)], file: rel});
    } else if ((m = /^export\s+(?:declare\s+)?(type\s+)?\{([^}]*)\}$/.exec(text))) {
      const allType = !!m[1];
      mod.from.push({
        typeOnly: allType,
        names: m[2].split(',').map(part => part.trim()).filter(Boolean).map(part => {
          const isType = allType || /^type\s+/.test(part);
          const [orig, as] = part.replace(/^type\s+/, '').split(/\s+as\s+/);
          return {orig, as: as || orig, typeOnly: isType};
        }),
        from: null,
      });
    }
  }
  return mod;
}

async function resolveName(ctx, file, name, depth = 0) {
  if (depth > 6 || !file) return null;
  const mod = await loadModule(ctx, file);
  if (mod.decls.has(name)) return mod.decls.get(name);
  for (const re of mod.from) {
    const hit = re.names === null ? {orig: name} : re.names.find(entry => entry.as === name);
    if (!hit) continue;
    if (re.from === null) {
      const via = mod.imports.get(hit.orig);
      if (via && via.from.startsWith('.')) {
        const found = await resolveName(ctx, specFile(mod.file, via.from), via.orig, depth + 1);
        if (found) return found;
      }
      continue;
    }
    const found = await resolveName(ctx, specFile(mod.file, re.from), hit.orig, depth + 1);
    if (found) return found;
  }
  const via = mod.imports.get(name);
  if (via && via.from.startsWith('.')) return resolveName(ctx, specFile(mod.file, via.from), via.orig, depth + 1);
  return null;
}

const VALUE_KINDS = new Set(['function', 'const', 'let', 'class', 'enum']);

async function exportsOf(ctx, file) {
  const mod = await loadModule(ctx, file), seen = new Set(), out = [], values = new Set();
  const add = async (name, declFile, typeOnly) => {
    if (seen.has(name)) return;
    seen.add(name);
    const decl = await resolveName(ctx, declFile, name);
    if (decl) {
      out.push(decl);
      if (!typeOnly && VALUE_KINDS.has(decl.kind)) values.add(name);
    }
  };
  for (const decl of mod.decls.values()) if (decl.exported) await add(decl.name, mod.file, false);
  for (const re of mod.from) {
    if (re.names) {
      for (const entry of re.names) await add(entry.as, mod.file, entry.typeOnly);
    } else if (re.from) {
      const subFile = specFile(mod.file, re.from);
      const sub = await loadModule(ctx, subFile);
      for (const decl of sub.decls.values()) if (decl.exported) await add(decl.name, subFile, re.typeOnly);
    }
  }
  return {decls: out, values: [...values].sort((a, b) => a < b ? -1 : a > b ? 1 : 0)};
}

async function membersOf(ctx, decl, seen = new Set(), depth = 0) {
  if (!decl || depth > 4) return [];
  const key = decl.file + ':' + decl.name;
  if (depth === 0 && ctx.members.has(key)) return ctx.members.get(key);
  if (seen.has(key)) return [];
  seen.add(key);
  const out = [], body = decl.raw;
  if (decl.kind === 'interface') {
    const open = body.indexOf('{'), head = body.slice(0, open), inner = body.slice(open + 1, body.lastIndexOf('}'));
    const ext = /\bextends\s+([\s\S]+)$/.exec(head);
    if (ext) {
      for (const name of ext[1].split(',').map(part => part.trim().replace(/<.*$/s, '')))
        out.push(...await membersOf(ctx, await resolveName(ctx, decl.file, name), seen, depth + 1));
    }
    for (const {text, doc} of items(inner, ';,\n')) {
      const m = /^(readonly\s+)?([A-Za-z_$][\w$]*)(\?)?\s*:\s*([\s\S]+)$/.exec(text);
      if (m) out.push({name: m[2], optional: !!m[3], type: squash(plain(m[4])), doc: wordsOf(ctx, decl.file, decl.name + '.' + m[2], doc)});
    }
  } else if (decl.kind === 'type') {
    const pieces = rhs => items(rhs, '&|').map(piece => piece.text.trim());
    const walk = async (rhs, level) => {
      for (let piece of pieces(rhs)) {
        while (/^\(.*\)$/s.test(piece)) piece = piece.slice(1, -1).trim();
        if (/^\{[\s\S]*\}$/.test(piece)) {
          for (const {text, doc} of items(piece.slice(1, -1), ';,\n')) {
            const m = /^(readonly\s+)?([A-Za-z_$][\w$]*)(\?)?\s*:\s*([\s\S]+)$/.exec(text);
            if (m) out.push({name: m[2], optional: !!m[3], type: squash(plain(m[4])), doc: wordsOf(ctx, decl.file, decl.name + '.' + m[2], doc)});
          }
        } else if (/^[A-Z][\w$]*/.test(piece) && level < 4) {
          const head = /^[A-Z][\w$]*/.exec(piece)[0];
          const generic = /^(?:Omit|Pick|Partial|Required|Readonly)<\s*([A-Z][\w$]*)/.exec(piece);
          let taken = await membersOf(ctx, await resolveName(ctx, decl.file, generic ? generic[1] : head), seen, depth + 1);
          const keyed = /^(Omit|Pick)<[^,]+,\s*([\s\S]*)>$/.exec(piece);
          if (keyed) {
            const keys = new Set([...keyed[2].matchAll(/'([^']+)'/g)].map(k => k[1]));
            taken = taken.filter(member => keys.has(member.name) === (keyed[1] === 'Pick'));
          }
          out.push(...taken);
        } else if (level < 4 && /^[({]/.test(piece)) await walk(piece, level + 1);
      }
    };
    await walk(body.slice(body.indexOf('=') + 1).replace(/;\s*$/, ''), 0);
  }
  for (const member of out) {
    const m = /^([A-Z][\w$]*)\['(\w+)'\]$/.exec(member.type);
    if (!m) continue;
    const found = (await membersOf(ctx, await resolveName(ctx, decl.file, m[1]), new Set(), depth + 1)).find(entry => entry.name === m[2]);
    if (found) { member.type = found.type; member.doc = member.doc || found.doc; }
  }
  const byName = new Map();
  for (const member of out) if (!byName.has(member.name) || (!byName.get(member.name).doc && member.doc)) byName.set(member.name, member);
  const result = [...byName.values()];
  if (depth === 0) ctx.members.set(key, result);
  return result;
}

async function optionTypes(ctx, decl) {
  const text = squash(decl.signatures.join(' ')), names = new Set();
  for (const m of text.matchAll(/\boptions\??\s*:\s*([A-Z][A-Za-z0-9]*)/g)) names.add(m[1]);
  const result = [];
  for (const name of names) {
    const found = await resolveName(ctx, decl.file, name);
    const members = found ? await membersOf(ctx, found) : [];
    if (members.length) result.push({name, members});
  }
  return result;
}

async function sharedOptions(ctx) {
  if (ctx.shared) return ctx.shared;
  const file = 'types/types.d.mts', found = new Map();
  for (const name of ['JobOptions', 'EncodingExecution'])
    for (const member of await membersOf(ctx, await resolveName(ctx, file, name)))
      if (SHARED.includes(member.name)) found.set(member.name, member);
  const missing = SHARED.filter(name => !found.has(name) || !found.get(name).doc);
  if (ctx.strict && missing.length) throw new Error('Shared options with no doc in the types: ' + missing.join(', '));
  return ctx.shared = found;
}

function inline(text, links = true) {
  const parts = text.split(/(`[^`]+`)/);
  return parts.map(part => {
    if (part.startsWith('`') && part.endsWith('`') && part.length > 1) return '<code>' + esc(part.slice(1, -1)) + '</code>';
    let html = esc(part);
    html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    html = html.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (all, label, href) => links && /^https:\/\//.test(href) ? `<a href="${href}">${label}</a>` : label);
    return html;
  }).join('');
}

function code(text, lang = '') {
  return `<div class="code"><pre><code${lang ? ` class="language-${esc(lang)}"` : ''}>${esc(text.replace(/\n+$/, ''))}</code></pre></div>`;
}

function markdown(src, {level = 2, skipTitle = false} = {}) {
  const lines = src.replace(/\r/g, '').split('\n'), out = [];
  let i = 0, titleSeen = false;
  const list = (tag, re) => {
    const rows = [];
    while (i < lines.length && re.test(lines[i])) {
      let row = lines[i].replace(re, ''); i++;
      while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !re.test(lines[i])) row += ' ' + lines[i++].trim();
      rows.push('<li>' + inline(row) + '</li>');
    }
    out.push(`<${tag}>${rows.join('')}</${tag}>`);
  };
  while (i < lines.length) {
    const line = lines[i];
    let m;
    if (!line.trim()) { i++; continue; }
    if ((m = /^```(\w*)/.exec(line))) {
      const body = []; i++;
      while (i < lines.length && !lines[i].startsWith('```')) body.push(lines[i++]);
      i++; out.push(code(body.join('\n'), m[1])); continue;
    }
    if ((m = /^(#{1,4})\s+(.*)$/.exec(line))) {
      i++;
      if (m[1].length === 1 && !titleSeen && skipTitle) { titleSeen = true; continue; }
      const n = Math.min(6, level + m[1].length - 2);
      out.push(`<h${n}>${inline(m[2], false)}</h${n}>`); continue;
    }
    if (/^\|/.test(line) && /^\|[\s:|-]+\|?$/.test(lines[i + 1] || '')) {
      const cells = row => row.replace(/^\||\|$/g, '').split('|').map(cell => cell.trim());
      const head = cells(line); i += 2; const rows = [];
      while (i < lines.length && /^\|/.test(lines[i])) rows.push(cells(lines[i++]));
      out.push('<ul class="rows">' + rows.map(row => `<li>${row.map((cell, k) => `<p>${head[k] ? `<span class="label">${inline(head[k], false)}</span> ` : ''}${inline(cell)}</p>`).join('')}</li>`).join('') + '</ul>'); continue;
    }
    if (/^\s*[-*]\s+/.test(line)) { list('ul', /^\s*[-*]\s+/); continue; }
    if (/^\s*\d+\.\s+/.test(line)) { list('ol', /^\s*\d+\.\s+/); continue; }
    const para = [];
    while (i < lines.length && lines[i].trim() && !/^(```|#{1,4}\s|\|\s|\s*[-*]\s|\s*\d+\.\s)/.test(lines[i])) para.push(lines[i++]);
    if (para.length) out.push('<p>' + inline(para.join(' ')) + '</p>'); else i++;
  }
  return out.join('\n');
}

function sectionsOf(src) {
  const out = new Map(); let title = null, body = [];
  for (const line of src.split('\n')) {
    const m = /^## (.*)$/.exec(line);
    if (m) { if (title) out.set(title, body.join('\n').trim()); title = m[1].trim(); body = []; }
    else if (title) body.push(line);
  }
  if (title) out.set(title, body.join('\n').trim());
  return out;
}

const docBlocks = doc => {
  const {prose, examples} = splitDoc(doc);
  return (prose ? `<p>${inline(squash(prose))}</p>` : '') + examples.map(ex => code(ex, 'js')).join('');
};
const memberRow = member => `<li><p><span class="name">${esc(member.name)}${member.optional ? '?' : ''}</span> <span class="type">${esc(cut(member.type, 160))}</span></p>${member.doc ? docBlocks(member.doc) : ''}</li>`;
const choice = (href, label, note = '') => `<a class="choice" href="${esc(href)}"><span>${esc(label)}</span>${note ? `<span class="choice__note">${esc(note)}</span>` : ''}</a>`;
const section = (id, head, inner) => `<section id="${id}">\n<h2>${esc(head)}</h2>\n${inner}\n</section>`;
const contents = list => `<nav class="contents" aria-label="On this page">${list.map(([id, label]) => choice('#' + id, label)).join('')}</nav>`;
const rowList = rows => `<ul class="rows">${rows.join('')}</ul>`;
const typeBlock = text => `<div class="code"><pre><code>${esc(text)}</code></pre></div>`;

function shell({slug, title, description, body}) {
  const url = SITE + (slug === 'index' ? '' : slug + '.html');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${url}">
<meta name="color-scheme" content="light dark">
<link rel="stylesheet" href="/fonts.css">
<link rel="stylesheet" href="/jxl/docs/docs.css">
<script src="/jxl/docs/docs.js" defer></script>
</head>
<body>
<header class="bar"><a class="bar__title" href="/jxl/docs/">rapier-jxl docs</a><a class="bar__link" href="/jxl">Converter</a></header>
<main>
${body}
</main>
<footer class="foot"><a href="https://github.com/jackskip22/rapier-jxl">GitHub</a><a href="https://www.npmjs.com/package/jpegxl">npm</a><a href="/jxl/docs/">All docs</a></footer>
</body>
</html>
`;
}

export function parseReadmeSizes(readme) {
  const sizes = new Map();
  for (const m of readme.matchAll(/^\|\s*`(?:jpegxl|rapier-jxl)(?:\/([a-z0-9-]+))?`\s*\|[^|]+\|\s*(?:about\s+)?(\d+(?:,\d{3})*)\s*KB\s*\|/gm)) {
    const entry = m[1] ? './' + m[1] : '.';
    const brotliKb = Number(m[2].replace(/,/g, ''));
    if (Number.isFinite(brotliKb) && brotliKb > 0) sizes.set(entry, {brotliKb});
  }
  if (!sizes.size) {
    const line = /^Brotli 11 size of each module's file:\s*(.*)$/m.exec(readme)?.[1] || '';
    for (const m of line.matchAll(/`([a-z0-9-]+)`\s+(?:about\s+)?(\d+(?:,\d{3})*)\s*KB/g)) {
      const entry = m[1] === 'jpegxl' || m[1] === 'rapier-jxl' ? '.' : './' + m[1];
      const brotliKb = Number(m[2].replace(/,/g, ''));
      if (Number.isFinite(brotliKb) && brotliKb > 0) sizes.set(entry, {brotliKb});
    }
  }
  return sizes;
}

export function extractCliHelp(src, commandName) {
  let raw = /export const HELP_TEXT = `([\s\S]*?)`;/.exec(src)?.[1];
  let escaped = false;
  if (!raw) {
    raw = /`(Usage:[\s\S]*?)`/.exec(src)?.[1];
    escaped = true;
  }
  if (!raw) return null;
  let help = raw.replace(/\$\{[^}]+\}/g, commandName);
  if (escaped) help = help.replace(/\\n/g, '\n').replace(/\\t/g, '\t').replace(/\\r/g, '\r').replace(/\\([\\`$])/g, '$1');
  return help;
}

const slugOf = entry => entry === '.' ? 'rapier-jxl' : entry.slice(2);
const entryName = entry => entry === '.' ? 'rapier-jxl' : 'rapier-jxl/' + entry.slice(2);
const entryOfSlug = slug => slug === 'rapier-jxl' ? '.' : './' + slug;

function normalizedExports(pkgExports) {
  const out = {};
  for (const [key, value] of Object.entries(pkgExports || {})) {
    if (!value || typeof value !== 'object' || typeof value.types !== 'string') continue;
    const runtime = value.import || value.default || value.node || value.browser || value.runtime || '';
    out[key] = {types: value.types, runtime, values: Array.isArray(value.values) ? value.values : null};
  }
  return out;
}

function weight(ctx, entry) {
  if (ctx.sizes?.files) {
    const run = entry === './cli' ? './dist/cli.mjs' : ctx.exports[entry]?.runtime;
    const file = run && run.split('/').pop();
    const hit = file && ctx.sizes.files[file];
    if (hit) return {gzip: hit.gzip, brotli: hit.brotli};
  }
  return ctx.readmeSizes.get(entry) || null;
}

const shortWeight = w => !w ? '' : w.brotliKb !== undefined ? `about ${w.brotliKb} KB` : kb(w.brotli);
const weightLine = w => {
  if (!w) return '';
  const br = shortWeight(w) + ' Brotli';
  return w.gzip !== undefined ? `${br}, ${kb(w.gzip)} gzip` : br;
};

function extraEntries(ctx) {
  const known = new Set(GROUPS.flatMap(([, entries]) => entries).map(entry => entry === '.' ? '.' : './' + entry));
  return Object.keys(ctx.exports).filter(key => !known.has(key) && key !== './emdash' && key !== './package.json').sort();
}

export async function createDocsContext({readText, strict = false, sizes = null, exports: explicitExports = null, name: explicitName = null, version: explicitVersion = null}) {
  const [pkgText, readme] = await Promise.all([readText('package.json'), readText('README.md')]);
  if (!pkgText) throw new Error('package.json not found in package');
  if (!readme) throw new Error('README.md not found in package');
  const pkg = JSON.parse(pkgText);
  const exports = normalizedExports(explicitExports || pkg.exports);
  const version = explicitVersion || sizes?.version || pkg.version;
  if (!version) throw new Error('package version missing');
  const name = explicitName || (pkg.name === SOURCE_NAME ? REAL_NAME : pkg.name || REAL_NAME);
  return {
    readText, strict, pkg, exports, version, name, readme,
    sections: sectionsOf(readme),
    sizes,
    readmeSizes: parseReadmeSizes(readme),
    modules: new Map(),
    members: new Map(),
    shared: null,
  };
}

async function optionTable(ctx, typeName, members) {
  const shared = await sharedOptions(ctx);
  const isShared = member => shared.has(member.name) && (!member.doc || member.doc === shared.get(member.name).doc);
  const own = members.filter(member => !isShared(member)), also = members.filter(isShared);
  return `<h4>${esc(typeName)}</h4>` + (own.length ? rowList(own.map(memberRow)) : '') +
    (also.length ? `<p class="meta">Also takes ${also.map(member => `<a href="options.html#${esc(member.name)}">${esc(member.name)}</a>`).join(', ')}: <a href="options.html">shared options</a>.</p>` : '');
}

async function optionsPage(ctx) {
  const shared = await sharedOptions(ctx);
  const rows = SHARED.filter(name => shared.has(name)).map(name => {
    const member = shared.get(name);
    return memberRow(member).replace('<li>', `<li id="${esc(name)}">`);
  });
  const body = [
    '<h1>shared options</h1>',
    '<p class="lede">These options mean the same in every function that takes them. Each function\'s page lists its own options first and links here for the rest.</p>',
    contents([['options', 'Options']]),
    section('options', 'options', rowList(rows)),
  ].join('\n');
  return {slug: 'options', title: 'rapier-jxl shared options | rapier-jxl', description: 'The options every rapier-jxl function shares: signal, onProgress, maxPixels, readAs and webgpu.', body};
}

async function entryPage(ctx, entry) {
  const info = ctx.exports[entry];
  if (!info) return null;
  const name = entryName(entry), slug = slugOf(entry);
  const {decls, values: inferred} = await exportsOf(ctx, info.types);
  const values = info.values || inferred;
  const byName = new Map(decls.map(decl => [decl.name, decl]));
  const callables = values.map(value => byName.get(value)).filter(Boolean);
  const lead = [...callables].sort((a, b) => decls.indexOf(a) - decls.indexOf(b)).find(decl => splitDoc(decl.doc).prose) || decls.find(decl => splitDoc(decl.doc).prose);
  const intro = lead ? firstSentence(splitDoc(lead.doc).prose) : '';
  const w = weight(ctx, entry);
  const parts = [], toc = [];
  const importLine = `import {${values.join(', ')}} from '${name}';`;
  parts.push(`<h1>${esc(name)}</h1>`);
  if (intro) parts.push(`<p class="lede">${inline(intro)}</p>`);
  parts.push(section('import', 'import', code(importLine, 'js') + (w ? `<p class="meta">${esc(weightLine(w))}. One file, no dependencies.</p>` : '')));
  toc.push(['import', 'Import']);
  const readmeBody = README_SECTION[entry] && ctx.sections.get(README_SECTION[entry]);
  if (readmeBody) { parts.push(section('example', 'example', markdown(readmeBody, {level: 3}))); toc.push(['example', 'Example']); }
  if (callables.length) {
    const blocks = [];
    for (const decl of callables) {
      const opts = await optionTypes(ctx, decl);
      const memberRows = (await Promise.all(opts.map(({name: typeName, members}) => optionTable(ctx, typeName, members)))).join('');
      const {prose, examples} = splitDoc(decl.doc);
      blocks.push(`<article id="fn-${esc(decl.name)}"><h3>${esc(decl.name)}</h3>${prose ? `<p>${inline(squash(prose))}</p>` : ''}${typeBlock(squash(decl.signatures.map(s => s.replace(/^export\s+/, '')).join(';\n')))}${examples.map(ex => code(ex, 'js')).join('')}${memberRows}</article>`);
    }
    parts.push(section('api', 'api', blocks.join('\n'))); toc.push(['api', 'API']);
  }
  const types = decls.filter(decl => !values.includes(decl.name) && (decl.kind === 'interface' || decl.kind === 'type') && decl.exported !== false);
  if (types.length) {
    parts.push(section('types', 'types', rowList(types.map(decl => `<li id="type-${esc(decl.name)}"><p><span class="name">${esc(decl.name)}</span></p>${decl.doc ? docBlocks(decl.doc) : ''}</li>`))));
    toc.push(['types', 'Types']);
  }
  for (const plugin of PLUGINS.filter(p => p.url && p.into === slug)) {
    const source = await ctx.readText(plugin.source);
    if (!source) continue;
    const heading = /^# (.*)$/m.exec(source)?.[1] || plugin.name;
    parts.push(section(plugin.slug, heading, `<p class="actions">${choice(plugin.url, plugin.name + ' page')}</p>` + markdown(source, {level: 3, skipTitle: true})));
    toc.push([plugin.slug, plugin.name]);
  }
  parts.push(section('errors', 'errors', '<p>Codes identify refusals raised by rapier-jxl, while caller callback errors and abort reasons pass through unchanged. <a href="errors.html">Every code, and what to do</a>.</p>'));
  toc.push(['errors', 'Errors']);
  return {
    slug,
    title: `${name} reference | rapier-jxl`,
    description: cut(`${name}: ${intro || ctx.pkg.description || ''}`, 160),
    body: [parts[0], intro ? parts[1] : '', contents(toc), ...parts.slice(intro ? 2 : 1)].join('\n'),
  };
}

async function cliPage(ctx) {
  const [cli, skill] = await Promise.all([ctx.readText('dist/cli.mjs'), ctx.readText('skills/rapier-jxl/SKILL.md')]);
  const help = cli && extractCliHelp(cli, ctx.name);
  if (!help) throw new Error('dist/cli.mjs: HELP_TEXT not found');
  const jsonSection = skill && sectionsOf(skill.replace(/^---[\s\S]*?---\n/, '').replace(/\n(## `--json`)/, '\n## json')).get('json');
  if (!jsonSection?.trim()) throw new Error('skills/rapier-jxl/SKILL.md: --json section not found');
  const section1 = ctx.sections.get('Command line');
  const flags = [...help.matchAll(/^\s+(?:(-\w), )?(--[\w-]+)(?: (<[^>]+>))?\s{2,}(.+)$/gm)].map(([, short, long, arg, text]) => `<li><p><span class="name">${esc(long)}${arg ? ' ' + esc(arg) : ''}</span>${short ? ` <span class="type">${esc(short)}</span>` : ''}</p><p>${inline(text.trim())}</p></li>`);
  const w = weight(ctx, './cli');
  const toc = [['run', 'Run'], ['options', 'Options'], ['json', 'JSON'], ['help', 'Help text']];
  const parts = [
    '<h1>rapier-jxl command line</h1>',
    `<p class="lede">${inline(firstSentence(help.split('\n\n')[1] || 'Encode images to JPEG XL.'))} ${inline((help.split('\n\n')[1] || '').split('\n').slice(1).join(' '))}</p>`,
    contents(toc),
    section('run', 'run', code('npx jpegxl <file|folder...> [options]', 'sh') + (section1 ? markdown(section1.replace(/`--quality[\s\S]*$/m, '').trim(), {level: 3}) : '')),
    section('options', 'options', rowList(flags)),
    section('json', 'json', markdown(jsonSection, {level: 3})),
    section('help', 'help text', code(help.trim(), 'text') + (w ? `<p class="meta">${esc(weightLine(w))}.</p>` : '')),
  ];
  return {slug: 'cli', title: 'rapier-jxl command line | rapier-jxl', description: 'Convert PNG, JPEG and GIF files or folders to JPEG XL with npx jpegxl. JPEGs recompress losslessly and restore exactly.', body: parts.join('\n')};
}

async function pluginPage(ctx, plugin) {
  const source = await ctx.readText(plugin.source);
  if (!source) return null;
  const heading = /^# (.*)$/m.exec(source)?.[1] || plugin.name;
  const sectionBody = plugin.readmeSection && ctx.sections.get(plugin.readmeSection);
  const parts = [`<h1>${esc(heading)}</h1>`];
  if (plugin.url) parts.push(`<p class="actions">${choice(plugin.url, plugin.name + ' page')}</p>`);
  parts.push(markdown(source, {level: 2, skipTitle: true}));
  if (sectionBody) parts.push(section('package', 'with the package', markdown(sectionBody, {level: 3})));
  const lead = source.split('\n').find(line => line.trim() && !line.startsWith('#') && !line.startsWith('```') && !line.startsWith('|'));
  return {slug: plugin.slug, title: `${heading} | rapier-jxl`, description: cut(squash((lead || heading).replace(/[`*]/g, '')), 160), body: parts.join('\n')};
}

async function formatsPage(ctx) {
  const pool = ['types/types.d.mts', 'types/result.d.mts', 'types/format.d.mts'];
  const find = async name => {
    for (const file of pool) {
      const d = await resolveName(ctx, file, name);
      if (d) return d;
    }
    return null;
  };
  const union = async name => {
    const decl = await find(name);
    if (!decl) return [];
    const rhs = decl.text.slice(decl.text.indexOf('=') + 1);
    return rhs.split(/\s*\|\s*(?![^<{(]*[>})])/).map(part => part.trim()).filter(Boolean);
  };
  const member = async (type, field) => {
    const decl = await find(type);
    return decl && (await membersOf(ctx, decl)).find(entry => entry.name === field);
  };
  const parts = [], toc = [];
  parts.push('<h1>formats</h1>');
  parts.push('<p class="lede">What goes in, what comes out, and what each entry weighs.</p>');
  const inputs = await union('ImageInput'), inRows = [];
  for (const raw of inputs) {
    const type = raw.replace(/\s+/g, ' '), decl = await find(type);
    const words = decl?.doc ? firstSentence(splitDoc(decl.doc).prose) : PLATFORM_INPUT[type];
    inRows.push(`<li><p><span class="name">${esc(type)}</span></p>${words ? `<p>${inline(words)}</p>` : ''}</li>`);
  }
  parts.push(section('in', 'goes in', rowList(inRows))); toc.push(['in', 'Goes in']);
  const samples = await find('Samples'), sampleRows = [];
  const fields = ['bitDepth', 'sampleFormat', 'transferFunction', 'colorSpace', 'intensityTarget', 'alphaPremultiplied', 'icc'];
  if (samples) sampleRows.push(`<li><p><span class="name">samples</span> <span class="type">${esc(squash(samples.text.slice(samples.text.indexOf('=') + 1)))}</span></p>${samples.doc ? docBlocks(samples.doc) : ''}</li>`);
  for (const field of fields) {
    const entry = (await member('EncodeOptions', field)) || (await member('SampleDescription', field));
    if (entry) sampleRows.push(`<li><p><span class="name">${esc(field)}</span> <span class="type">${esc(cut(entry.type, 120))}</span></p>${entry.doc ? docBlocks(entry.doc) : ''}</li>`);
  }
  parts.push(section('depth', 'depth, color and HDR', rowList(sampleRows))); toc.push(['depth', 'Depth and color']);
  const featRows = [];
  const featMembers = (await member('EncodeOptions', 'features')) ? await membersOf(ctx, await resolveName(ctx, pool[0], 'EncodeOptions')) : [];
  const featType = (featMembers.find(entry => entry.name === 'features') || {}).type;
  const featName = featType && /([A-Z][A-Za-z0-9]*)/.exec(featType)?.[1];
  const featDecl = featName && await find(featName);
  if (featDecl) for (const entry of await membersOf(ctx, featDecl)) featRows.push(`<li><p><span class="name">${esc(entry.name)}</span> <span class="type">${esc(cut(entry.type, 120))}</span></p>${entry.doc ? docBlocks(entry.doc) : ''}</li>`);
  if (featRows.length) { parts.push(section('features', 'features', rowList(featRows))); toc.push(['features', 'Features']); }
  const [result, skillText] = await Promise.all([find('ImageResult'), ctx.readText('skills/rapier-jxl/SKILL.md')]);
  const outRows = [];
  const keptMatch = skillText && /^`kept`: (.*)$/m.exec(skillText);
  const keptNote = keptMatch?.[1].replace(/\.$/, '') ? '`kept`: ' + keptMatch[1] : '';
  const fmt = await member('ResultDescription', 'format'), keptField = result && /kept:\s*('jpeg-bytes'[^;]*)/.exec(result.text);
  if (fmt) outRows.push(`<li><p><span class="name">format</span> <span class="type">${esc(fmt.type)}</span></p>${fmt.doc ? docBlocks(fmt.doc) : ''}</li>`);
  if (keptField) outRows.push(`<li><p><span class="name">kept</span> <span class="type">${esc(squash(keptField[1]))}</span></p>${keptNote ? `<p>${inline(keptNote)}</p>` : ''}</li>`);
  if (result?.doc) outRows.unshift(`<li>${docBlocks(result.doc)}</li>`);
  parts.push(section('out', 'comes out', rowList(outRows))); toc.push(['out', 'Comes out']);
  const weights = [];
  const listed = [...GROUPS.flatMap(([, entries]) => entries.map(e => e === '.' ? '.' : './' + e)), ...extraEntries(ctx)];
  for (const key of listed) {
    if (!ctx.exports[key]) continue;
    const w = weight(ctx, key);
    if (w) weights.push(`<li><p><span class="name">${esc(entryName(key))}</span></p><p>${esc(weightLine(w))}</p></li>`);
  }
  parts.push(section('size', 'what each entry weighs', `<p>Measured from the build, version ${esc(ctx.version)}. One file each, minified.</p>` + rowList(weights))); toc.push(['size', 'Size']);
  const [h1, lede, ...rest] = parts;
  return {slug: 'formats', title: 'JPEG XL formats: what rapier-jxl reads and writes | rapier-jxl', description: 'The pictures rapier-jxl takes in, the sample depths, color and HDR it keeps, the files it writes, and what each entry weighs.', body: [h1, lede, contents(toc), ...rest].join('\n')};
}

async function errorsPage(ctx) {
  const decl = await resolveName(ctx, 'types/types.d.mts', 'ErrorCode');
  if (!decl) throw new Error('types/types.d.mts: ErrorCode not found');
  const codes = [...decl.text.matchAll(/'(JXL_[A-Z_]+)'/g)].map(m => m[1]);
  const prose = squash(splitDoc(decl.doc).prose), meaning = new Map();
  const splitDepth0 = (text, re) => {
    const out = []; let depth = 0, from = 0;
    for (let k = 0; k < text.length; k++) {
      if (text[k] === '(') depth++;
      else if (text[k] === ')') depth--;
      else if (depth === 0) {
        const m = re.exec(text.slice(k));
        if (m && m.index === 0) { out.push(text.slice(from, k)); k += m[0].length - 1; from = k + 1; }
      }
    }
    out.push(text.slice(from));
    return out.map(part => part.trim()).filter(Boolean);
  };
  const sentences = splitDepth0(prose, /^\.\s+(?=[A-Z])/);
  for (const sentence of sentences) {
    const lead = /^([A-Z][A-Za-z ]*?):\s+(.*?)\.?$/s.exec(sentence);
    if (!lead || /\bJXL_/.test(lead[1])) continue;
    let last = null;
    for (const part of splitDepth0(lead[2], /^,\s+/)) {
      const codeName = /\b(JXL_[A-Z_]+)\b/.exec(part)?.[1];
      if (codeName) {
        const paren = /\(([^)]*(?:\([^)]*\))?[^)]*)\)/.exec(part)?.[1];
        const tail = part.replace(/^.*?\bJXL_[A-Z_]+\b/, '').replace(/\([\s\S]*\)/, '').replace(/^\s*where\s+/, 'when ').trim();
        last = {group: lead[1], note: paren || tail}; meaning.set(codeName, last);
      } else if (last && !last.note) last.note = part;
      else if (last) last.note += ', ' + part;
    }
  }
  const groups = [];
  for (const codeName of codes) {
    const entry = meaning.get(codeName) || {group: 'Other', note: ''};
    let group = groups.find(g => g.name === entry.group);
    if (!group) groups.push(group = {name: entry.group, codes: []});
    group.codes.push({code: codeName, note: entry.note});
  }
  const rowsOf = group => rowList(group.codes.map(({code: codeName, note}) => {
    const words = note ? `<p>${inline(note.charAt(0).toUpperCase() + note.slice(1) + '.')}</p>` : '';
    return `<li id="${codeName.toLowerCase()}"><p><span class="name">${codeName}</span></p>${words}</li>`;
  }));
  const blocks = groups.map(group => section(group.name.toLowerCase().replace(/\W+/g, '-'), group.name.toLowerCase(), (ERROR_ACTION[group.name] ? `<p>${esc(ERROR_ACTION[group.name])}</p>` : '') + rowsOf(group)));
  const parts = [
    '<h1>errors</h1>',
    `<p class="lede">${inline(firstSentence(prose))} ${inline(sentences.find(sentence => /^A code keeps/.test(sentence)) || '')}</p>`,
    code("try {\n  await encode(picture);\n} catch (error) {\n  if (error.code === 'JXL_INPUT') showMessage(error.message);\n  else throw error;\n}", 'js'),
    ...blocks,
  ];
  return {slug: 'errors', title: 'rapier-jxl error codes | rapier-jxl', description: 'Every JXL_ error code rapier-jxl throws, what it means and what a caller does next.', body: parts.join('\n')};
}

function indexPage(ctx) {
  const blocks = [];
  for (const [group, entries] of GROUPS) {
    const links = entries.map(entry => {
      const key = entry === '.' ? '.' : './' + entry;
      if (!ctx.exports[key]) return '';
      const w = weight(ctx, key);
      return choice(slugOf(key) + '.html', entryName(key), shortWeight(w));
    }).join('');
    if (links) blocks.push(section(group.toLowerCase().replace(/\W+/g, '-'), group.toLowerCase(), `<nav class="choices">${links}</nav>`));
  }
  const extras = extraEntries(ctx);
  if (extras.length) {
    const links = extras.map(key => choice(slugOf(key) + '.html', entryName(key), shortWeight(weight(ctx, key)))).join('');
    blocks.push(section('more-entries', 'more entries', `<nav class="choices">${links}</nav>`));
  }
  blocks.push(section('tools', 'tools and plug-ins', `<nav class="choices">${choice('cli.html', 'rapier-jxl CLI')}${PLUGINS.filter(p => p.url).map(p => choice(p.into ? p.into + '.html#' + p.slug : p.slug + '.html', p.name)).join('')}</nav>`));
  blocks.push(section('more', 'formats and errors', `<nav class="choices">${choice('options.html', 'Shared options')}${choice('formats.html', 'Formats')}${choice('errors.html', 'Errors')}</nav>`));
  const intro = firstSentence(ctx.readme.split('\n').find(line => /^JPEG XL in /.test(line)) || ctx.pkg.description || '');
  const body = ['<h1>rapier-jxl</h1>', `<p class="lede">${esc(intro)} Version ${esc(ctx.version)}.</p>`, code('npm install jpegxl', 'sh'), ...blocks].join('\n');
  return {slug: 'index', title: 'rapier-jxl documentation: JPEG XL in JavaScript | rapier-jxl', description: cut(`${intro} Reference for every rapier-jxl entry, the CLI, the plug-ins, formats and errors.`, 160), body};
}

export const DOCS_CSS = `
:root{--bg:#fff;--surface:#f7f6f3;--surface-2:#f1f0ee;--hover:#e6e4e0;--text:#121212;--text-2:#444;--icon:#000;--sans:'Rapier Sans',system-ui,sans-serif;--mono:'Gothic Web Mono',ui-monospace,monospace;--s1:4px;--s2:8px;--s3:12px;--s4:16px;--s6:24px;--s8:32px;--track:.055em;color-scheme:light}
@media (prefers-color-scheme:dark){*{font-variation-settings:"GRAD" -60!important}:root{--bg:#000;--surface:#0d0d0d;--surface-2:#121212;--hover:#1a1a1a;--text:#fafafa;--text-2:#a1a1a1;--icon:#fff;color-scheme:dark}}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--text);font:400 1rem/1.55 var(--sans)}
a{color:inherit;text-decoration:underline;text-underline-offset:.2em}
.bar{position:sticky;top:0;z-index:2;display:flex;align-items:center;justify-content:space-between;gap:var(--s2);min-height:48px;padding:0 var(--s4);background:var(--bg)}
.bar a{font:560 .875rem/1 var(--mono);letter-spacing:var(--track);text-transform:uppercase;text-decoration:none}
.bar__title{font-size:1.125rem}
main{display:flex;flex-direction:column;gap:var(--s6);max-width:720px;margin:0 auto;padding:var(--s2) var(--s4) var(--s8)}
section,article{display:flex;flex-direction:column;gap:var(--s3);min-width:0}
h1,h2{margin:0;font:560 2rem/1.1 var(--sans);text-transform:lowercase;overflow-wrap:anywhere}
h2{font-size:1.5rem;margin-top:var(--s4)}
h3{margin:var(--s4) 0 0;font:560 .875rem/1.4 var(--mono);letter-spacing:var(--track);text-transform:uppercase;overflow-wrap:anywhere}
h4{margin:var(--s2) 0 0;font:560 .875rem/1.4 var(--mono);letter-spacing:var(--track);color:var(--text-2);overflow-wrap:anywhere}
p,ul,ol{margin:0}
ul,ol{padding-left:1.25em}
li+li{margin-top:var(--s1)}
.lede{font-size:1.125rem}
.meta,.choice__note{font:400 .875rem/1.4 var(--sans);color:var(--text-2)}
code{font:400 .875em/1.4 var(--mono)}
.code{display:flex;align-items:flex-start;gap:var(--s2);background:var(--surface-2)}
.code pre{flex:1 1 auto;min-width:0;margin:0;padding:var(--s4);overflow-x:auto;font:400 .8125rem/1.5 var(--mono);tab-size:2}
.code code{font:inherit}
.copy{flex:none;margin:var(--s2) var(--s2) 0 0;min-height:36px;padding:0 var(--s3);border:0;border-radius:0;background:var(--bg);color:var(--text);font:560 .75rem/1 var(--mono);letter-spacing:var(--track);text-transform:uppercase;cursor:pointer;touch-action:manipulation}
.copy:hover{background:var(--hover)}
.contents,.choices{display:flex;flex-direction:column;gap:6px}
.contents{flex-direction:row;flex-wrap:wrap}
.contents .choice{flex:1 1 140px}
.choice{display:flex;align-items:center;justify-content:space-between;gap:var(--s2);min-height:48px;padding:var(--s2) var(--s4);background:var(--surface-2);color:var(--text);font:560 .875rem/1.3 var(--mono);letter-spacing:var(--track);text-transform:uppercase;text-decoration:none;touch-action:manipulation;overflow-wrap:anywhere}
.choice:hover,.choice:focus-visible{background:var(--hover);outline:none}
.choice__note{text-transform:none;letter-spacing:0;white-space:nowrap}
@media (min-width:720px){.choices{display:grid;grid-template-columns:repeat(2,minmax(0,1fr))}}
.rows{list-style:none;padding:0;display:flex;flex-direction:column;gap:var(--s2)}
.rows>li{margin:0;padding:var(--s2) var(--s4);background:var(--surface-2);display:flex;flex-direction:column;gap:2px;min-width:0}
.rows p{overflow-wrap:anywhere}
.name,.label{font:560 .875rem/1.3 var(--mono)}
.type{font:400 .8125rem/1.3 var(--mono);color:var(--text-2)}
.label{letter-spacing:var(--track);text-transform:uppercase}
.actions{display:flex}
.foot{display:flex;flex-wrap:wrap;gap:var(--s4);max-width:720px;margin:0 auto;padding:var(--s4) var(--s4) var(--s8);font:400 .875rem/1.4 var(--sans)}
`;

export const DOCS_JS = `
for (const block of document.querySelectorAll('.code')) {
  const button = document.createElement('button');
  button.type = 'button'; button.className = 'copy'; button.textContent = 'Copy';
  button.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(block.querySelector('pre').innerText); button.textContent = 'Copied'; }
    catch (_) { const range = document.createRange(); range.selectNodeContents(block.querySelector('pre')); const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range); button.textContent = 'Selected'; }
    setTimeout(() => { button.textContent = 'Copy'; }, 1500);
  });
  block.append(button);
}
`;

const KEEP = /rapier-jxl(?=\.html)|(?<=github\.com\/jackskip22\/)rapier-jxl|(?<=skills\/)rapier-jxl/g;
const named = (html, name) => html.replace(/(<code\b[^>]*>)([\s\S]*?)(<\/code>)/g, (_, open, body, close) => {
  let text = body.replace(/&(amp|lt|gt|quot);/g, (_, entity) => ({amp: '&', lt: '<', gt: '>', quot: '"'})[entity]);
  for (const [pattern, replacement] of nameUses(SOURCE_NAME, name)) text = text.replace(pattern, replacement);
  text = text.replace(/(['"])rapier-jxl(?=\/[\w./-]+\1)/g, '$1\0');
  return open + esc(text) + close;
}).replace(KEEP, '\0').replaceAll('rapier-jxl', name).replaceAll('\0', 'rapier-jxl');

function finishPage(page, name) {
  const html = named(shell(page), name);
  if (/rapier-plugins/i.test(html)) throw new Error(`${page.slug}: names the rapier-plugins repository`);
  const bytes = encoder.encode(html).byteLength;
  if (bytes > PAGE_LIMIT) throw new Error(`${page.slug}.html is ${bytes} bytes, above the ${PAGE_LIMIT} byte limit`);
  return html;
}

export function docSlugs(ctx) {
  const seen = new Set(), out = ['index'];
  const add = slug => { if (!seen.has(slug)) { seen.add(slug); out.push(slug); } };
  for (const [, entries] of GROUPS) for (const entry of entries) {
    const key = entry === '.' ? '.' : './' + entry;
    if (ctx.exports[key]) add(slugOf(key));
  }
  for (const key of extraEntries(ctx)) add(slugOf(key));
  add('cli');
  for (const plugin of PLUGINS) if (plugin.url && !plugin.into) add(plugin.slug);
  add('options'); add('formats'); add('errors');
  return out;
}

export async function renderDocPage(ctx, slug) {
  let page = null;
  if (slug === 'index') page = indexPage(ctx);
  else if (slug === 'cli') page = await cliPage(ctx);
  else if (slug === 'options') page = await optionsPage(ctx);
  else if (slug === 'formats') page = await formatsPage(ctx);
  else if (slug === 'errors') page = await errorsPage(ctx);
  else {
    const plugin = PLUGINS.find(p => p.url && !p.into && p.slug === slug);
    if (plugin) page = await pluginPage(ctx, plugin);
    else {
      const entry = entryOfSlug(slug);
      if (ctx.exports[entry] && entry !== './emdash' && entry !== './package.json') page = await entryPage(ctx, entry);
    }
  }
  if (!page) return null;
  return {slug: page.slug, html: finishPage(page, ctx.name), version: ctx.version};
}

export async function renderAllPages(options) {
  const ctx = await createDocsContext(options);
  const files = new Map(), pages = [];
  for (const slug of docSlugs(ctx)) {
    const rendered = await renderDocPage(ctx, slug);
    if (!rendered) continue;
    pages.push({slug: rendered.slug, html: rendered.html});
    files.set(slug === 'index' ? 'index.html' : slug + '.html', rendered.html);
  }
  files.set('docs.css', DOCS_CSS);
  files.set('docs.js', DOCS_JS);
  return {files, pages, version: ctx.version};
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);
const SHA256_H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
const rotr = (v, n) => (v >>> n) | (v << (32 - n));

export function sha256Hex(text) {
  const msg = encoder.encode(String(text));
  const bitLen = msg.length * 8;
  const padded = new Uint8Array(((msg.length + 9 + 63) >> 6) << 6);
  padded.set(msg);
  padded[msg.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(padded.length - 4, bitLen >>> 0, false);
  let [h0, h1, h2, h3, h4, h5, h6, h7] = SHA256_H;
  const w = new Uint32Array(64);
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7].map(n => n.toString(16).padStart(8, '0')).join('');
}

const RENDERER_BEGIN = '// --- renderer begin ---';
const RENDERER_END = '// --- renderer end ---';

export const DOCS_TEMPLATE_HASH = '96b41ac459964c7c';

export function verifyRendererSourceHash(sourceText) {
  const start = sourceText.indexOf(RENDERER_BEGIN);
  const end = sourceText.indexOf(RENDERER_END, start + RENDERER_BEGIN.length);
  if (start < 0 || end < 0) return {ok: false, actual: null, expected: DOCS_TEMPLATE_HASH};
  const block = sourceText.slice(start, end + RENDERER_END.length);
  const actual = sha256Hex(block).slice(0, 16);
  return {ok: actual === DOCS_TEMPLATE_HASH, actual, expected: DOCS_TEMPLATE_HASH};
}

export function assetEtag(kind, text) {
  return `"jxl-docs-${kind}-${sha256Hex(text).slice(0, 16)}"`;
}

export function computeDocsRendererRev({templateHash = DOCS_TEMPLATE_HASH, css = DOCS_CSS, js = DOCS_JS, csp = HTML_CSP} = {}) {
  return sha256Hex(JSON.stringify([templateHash, css, js, csp])).slice(0, 16);
}

export const DOCS_CSS_ETAG = assetEtag('css', DOCS_CSS);
export const DOCS_JS_ETAG = assetEtag('js', DOCS_JS);
export const DOCS_RENDERER_REV = computeDocsRendererRev();

function matchesIfNoneMatch(headerValue, etag) {
  if (!headerValue || !etag) return false;
  const norm = value => value.trim().replace(/^W\//, '');
  const target = norm(etag);
  return headerValue.split(',').some(part => {
    const trimmed = part.trim();
    return trimmed === '*' || norm(trimmed) === target;
  });
}


function defaultCache() {
  return typeof caches !== 'undefined' && caches?.default ? caches.default : null;
}

function scheduleWrite(ctx, promise) {
  const guarded = Promise.resolve(promise).catch(() => {});
  if (ctx?.waitUntil) { ctx.waitUntil(guarded); return Promise.resolve(); }
  return guarded;
}

async function fetchWithTimeout(fetcher, url, timeoutMs) {
  const init = {headers: {accept: '*/*'}};
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') init.signal = AbortSignal.timeout(timeoutMs);
  return fetcher(url, init);
}

async function notFound(request, env, url) {
  if (env?.ASSETS?.fetch) {
    try {
      const page = await env.ASSETS.fetch(new Request(new URL('/404.html', url), {method: request.method === 'HEAD' ? 'HEAD' : 'GET'}));
      if (page.ok) {
        const headers = new Headers(page.headers);
        headers.set('cache-control', 'no-cache');
        return new Response(request.method === 'HEAD' ? null : page.body, {status: 404, headers});
      }
      try { await page.body?.cancel(); } catch (_) {}
    } catch (_) {}
  }
  return new Response(request.method === 'HEAD' ? null : '<!doctype html><html lang="en"><meta charset="utf-8"><title>Page not found</title><h1>Page not found</h1></html>\n', {
    status: 404,
    headers: {'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff'},
  });
}

export function createJxlDocsHandler({
  css = DOCS_CSS,
  js = DOCS_JS,
  csp = HTML_CSP,
  templateHash = DOCS_TEMPLATE_HASH,
  renderPage = renderDocPage,
} = {}) {
  const rendererRev = computeDocsRendererRev({templateHash, css, js, csp});
  const cssEtag = assetEtag('css', css);
  const jsEtag = assetEtag('js', js);
  const isolate = {
    latest: null,
    filesByVersion: new Map(),
    pages: new Map(),
    lastBySlug: new Map(),
  };

  function rememberVersionFiles(version) {
    let store = isolate.filesByVersion.get(version);
    if (store) return store;
    store = new Map();
    isolate.filesByVersion.set(version, store);
    while (isolate.filesByVersion.size > MAX_ISOLATE_VERSIONS) {
      const oldest = isolate.filesByVersion.keys().next().value;
      isolate.filesByVersion.delete(oldest);
    }
    return store;
  }

  function rememberPage(key, value) {
    isolate.pages.delete(key);
    isolate.pages.set(key, value);
    while (isolate.pages.size > MAX_ISOLATE_PAGES) {
      const oldest = isolate.pages.keys().next().value;
      isolate.pages.delete(oldest);
    }
  }

  function reset() {
    isolate.latest = null;
    isolate.filesByVersion.clear();
    isolate.pages.clear();
    isolate.lastBySlug.clear();
  }

  async function resolveLatestVersion({fetcher, cache, ctx, now, noCache, freshMs, revalidateGapMs, timeoutMs}) {
    let held = isolate.latest;
    const cacheKey = new Request(CACHE_ORIGIN + 'latest.json');
    if (!held && cache) {
      try {
        const hit = await cache.match(cacheKey);
        if (hit?.ok) {
          const parsed = await hit.json();
          if (SEMVER_RE.test(parsed?.version || '') && Number.isFinite(parsed?.checkedAt)) held = isolate.latest = parsed;
        }
      } catch (_) {}
    }
    const age = held ? now - held.checkedAt : Infinity;
    if (held && ((!noCache && age < freshMs) || (noCache && age < revalidateGapMs))) {
      return {version: held.version, degraded: false};
    }
    const sources = [
      async () => {
        const res = await fetchWithTimeout(fetcher, NPM_DIST_TAGS, timeoutMs);
        if (!res.ok) throw new Error('npm dist-tags HTTP ' + res.status);
        return (await res.json())?.latest;
      },
      async () => {
        const res = await fetchWithTimeout(fetcher, JSDELIVR_META, timeoutMs);
        if (!res.ok) throw new Error('jsdelivr meta HTTP ' + res.status);
        return (await res.json())?.tags?.latest;
      },
    ];
    for (const probe of sources) {
      try {
        const found = await probe();
        if (typeof found === 'string' && SEMVER_RE.test(found)) {
          const record = {version: found, checkedAt: now};
          isolate.latest = record;
          if (cache) {
            await scheduleWrite(ctx, cache.put(cacheKey, new Response(JSON.stringify(record), {
              headers: {'content-type': 'application/json; charset=utf-8', 'cache-control': `public, max-age=${STALE_TTL_SECONDS}`},
            })));
          }
          return {version: found, degraded: false};
        }
      } catch (_) {}
    }
    if (held?.version) return {version: held.version, degraded: true};
    return null;
  }

  function createVersionLoader(version, {fetcher, cache, ctx, timeoutMs}) {
    const versionFiles = rememberVersionFiles(version);
    const perRequest = new Map();
    return async relPath => {
      const rel = normalizeRel(relPath);
      if (!rel) return null;
      if (perRequest.has(rel)) return perRequest.get(rel);
      if (versionFiles.has(rel)) return versionFiles.get(rel);
      const cacheKey = new Request(CACHE_ORIGIN + `v/${version}/${rel}`);
      if (cache) {
        try {
          const hit = await cache.match(cacheKey);
          if (hit?.ok) {
            const text = await hit.text();
            versionFiles.set(rel, text);
            perRequest.set(rel, text);
            return text;
          }
        } catch (_) {}
      }
      let notFoundCount = 0;
      let lastError = null;
      for (const url of [JSDELIVR_FILE(version, rel), GITHUB_FILE(version, rel)]) {
        try {
          const res = await fetchWithTimeout(fetcher, url, timeoutMs);
          if (res.ok) {
            const text = await res.text();
            versionFiles.set(rel, text);
            perRequest.set(rel, text);
            if (cache) {
              await scheduleWrite(ctx, cache.put(cacheKey, new Response(text, {
                headers: {'content-type': 'text/plain; charset=utf-8', 'cache-control': `public, max-age=${IMMUTABLE_TTL_SECONDS}, immutable`},
              })));
            }
            return text;
          }
          if (res.status === 404) notFoundCount++;
          else lastError = new Error('upstream HTTP ' + res.status);
          try { await res.body?.cancel(); } catch (_) {}
        } catch (error) {
          lastError = error;
        }
      }
      if (notFoundCount === 2) { perRequest.set(rel, null); return null; }
      throw lastError || new Error('upstream unavailable for ' + rel);
    };
  }

  function htmlHeaders({version, renderer, slug, degraded = false, stale = false}) {
    const headers = {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': degraded || stale ? 'no-store' : 'public, max-age=60, s-maxage=60, stale-while-revalidate=300, stale-if-error=86400',
      'content-security-policy': csp,
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'x-jxl-docs-version': version,
      'x-jxl-docs-renderer': renderer,
    };
    if (!degraded && !stale && renderer === rendererRev) {
      headers.etag = `"jxl-docs-${version}-${renderer}-${slug}"`;
    }
    if (stale) headers['x-jxl-docs-stale'] = '1';
    return headers;
  }

  function staticResponse(body, contentType, etag, request) {
    const headers = {
      'content-type': contentType,
      'cache-control': 'public, max-age=60, s-maxage=60, stale-while-revalidate=86400',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'x-jxl-docs-renderer': rendererRev,
      etag,
    };
    if (matchesIfNoneMatch(request.headers.get('if-none-match'), etag)) return new Response(null, {status: 304, headers});
    return new Response(request.method === 'HEAD' ? null : body, {status: 200, headers});
  }

  async function readStaleFallback(slug, cache) {
    const mem = isolate.lastBySlug.get(slug);
    if (mem) return mem;
    if (!cache) return null;
    try {
      const hit = await cache.match(new Request(CACHE_ORIGIN + `last/${slug}.html`));
      if (hit?.ok) {
        const html = await hit.text();
        const version = hit.headers.get('x-jxl-docs-version') || 'unknown';
        const renderer = hit.headers.get('x-jxl-docs-renderer') || 'unknown';
        const record = {html, version, renderer};
        isolate.lastBySlug.set(slug, record);
        return record;
      }
    } catch (_) {}
    return null;
  }

  async function serve(request, env, ctx, options = {}) {
    const url = new URL(request.url);
    const method = request.method.toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') {
      return new Response('Method not allowed', {status: 405, headers: {allow: 'GET, HEAD', 'cache-control': 'no-store'}});
    }
    const pathname = url.pathname;
    if (pathname === '/jxl/docs') {
      return Response.redirect(url.origin + '/jxl/docs/' + url.search, 308);
    }
    if (!pathname.startsWith('/jxl/docs/')) return notFound(request, env, url);
    const tail = pathname.slice('/jxl/docs/'.length);
    if (tail === 'docs.css') return staticResponse(css, 'text/css; charset=utf-8', cssEtag, request);
    if (tail === 'docs.js') return staticResponse(js, 'text/javascript; charset=utf-8', jsEtag, request);

    let slug;
    if (tail === '' || tail === 'index.html') slug = 'index';
    else if (tail.endsWith('.html')) {
      slug = tail.slice(0, -'.html'.length);
      if (!SLUG_RE.test(slug)) return notFound(request, env, url);
    } else return notFound(request, env, url);

    const fetcher = options.fetcher || fetch;
    const cache = options.cache !== undefined ? options.cache : defaultCache();
    const now = (options.now || Date.now)();
    const freshMs = options.freshMs ?? FRESH_MS;
    const revalidateGapMs = options.revalidateGapMs ?? REVALIDATE_GAP_MS;
    const timeoutMs = options.timeoutMs ?? UPSTREAM_TIMEOUT_MS;
    const noCache = /\bno-cache\b/i.test(request.headers.get('pragma') || '') || /(?:^|,)\s*no-store\b/i.test(request.headers.get('cache-control') || '');

    const respondHtml = (html, version, actualRenderer, degraded, stale) => {
      const isStale = stale || actualRenderer !== rendererRev;
      const headers = htmlHeaders({version, renderer: actualRenderer, slug, degraded, stale: isStale});
      if (!degraded && !isStale && headers.etag && matchesIfNoneMatch(request.headers.get('if-none-match'), headers.etag)) {
        return new Response(null, {status: 304, headers});
      }
      return new Response(method === 'HEAD' ? null : html, {status: 200, headers});
    };

    const resolved = await resolveLatestVersion({fetcher, cache, ctx, now, noCache, freshMs, revalidateGapMs, timeoutMs});
    if (!resolved) {
      const stale = await readStaleFallback(slug, cache);
      if (stale) return respondHtml(stale.html, stale.version, stale.renderer, true, true);
      return new Response(method === 'HEAD' ? null : 'Documentation temporarily unavailable.\n', {
        status: 503,
        headers: {'content-type': 'text/plain; charset=utf-8', 'retry-after': '30', 'cache-control': 'no-store'},
      });
    }

    const {version, degraded} = resolved;
    const pageMemKey = `${rendererRev}:${version}:${slug}`;
    const pageCacheKey = new Request(CACHE_ORIGIN + `page/${rendererRev}/${version}/${slug}.html`);
    const lastCacheKey = new Request(CACHE_ORIGIN + `last/${slug}.html`);

    const memHit = isolate.pages.get(pageMemKey);
    if (memHit) return respondHtml(memHit, version, rendererRev, degraded, false);

    if (cache) {
      try {
        const hit = await cache.match(pageCacheKey);
        if (hit?.ok && hit.headers.get('x-jxl-docs-renderer') === rendererRev) {
          const html = await hit.text();
          rememberPage(pageMemKey, html);
          return respondHtml(html, version, rendererRev, degraded, false);
        }
      } catch (_) {}
    }

    try {
      const readText = createVersionLoader(version, {fetcher, cache, ctx, timeoutMs});
      const docsCtx = await createDocsContext({readText, version});
      const rendered = await renderPage(docsCtx, slug);
      if (!rendered) return notFound(request, env, url);
      rememberPage(pageMemKey, rendered.html);
      isolate.lastBySlug.set(slug, {html: rendered.html, version, renderer: rendererRev});
      if (cache) {
        const writes = Promise.all([
          cache.put(pageCacheKey, new Response(rendered.html, {
            headers: {
              'content-type': 'text/html; charset=utf-8',
              'cache-control': `public, max-age=${IMMUTABLE_TTL_SECONDS}, immutable`,
              'x-jxl-docs-version': version,
              'x-jxl-docs-renderer': rendererRev,
            },
          })),
          cache.put(lastCacheKey, new Response(rendered.html, {
            headers: {
              'content-type': 'text/html; charset=utf-8',
              'cache-control': `public, max-age=${STALE_TTL_SECONDS}`,
              'x-jxl-docs-version': version,
              'x-jxl-docs-renderer': rendererRev,
            },
          })),
        ]);
        await scheduleWrite(ctx, writes);
      }
      return respondHtml(rendered.html, version, rendererRev, degraded, false);
    } catch (_) {
      const stale = await readStaleFallback(slug, cache);
      if (stale) return respondHtml(stale.html, stale.version, stale.renderer, true, true);
      return new Response(method === 'HEAD' ? null : 'Documentation temporarily unavailable.\n', {
        status: 503,
        headers: {'content-type': 'text/plain; charset=utf-8', 'retry-after': '30', 'cache-control': 'no-store'},
      });
    }
  }

  return {rendererRev, cssEtag, jsEtag, serve, reset};
}

const defaultHandler = createJxlDocsHandler();
export const serveJxlDocs = defaultHandler.serve;
export const resetDocsRuntimeCache = defaultHandler.reset;

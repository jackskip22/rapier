// SPDX-License-Identifier: AGPL-3.0-only
import {availableParallelism} from 'node:os';
import {Worker, isMainThread, parentPort} from 'node:worker_threads';
import {unobservedBuildIO} from './build-reuse.mjs';

export const WORKER_CONCURRENCY = Math.max(1, availableParallelism());

if (!isMainThread) {
  let modernMod, closureMod, packMods, wordsMods, terserMinify;
  const cachedTables = new Map();
  const trackedTable = table => {
    const spanAsked = new Set();
    const note = row => { if (row) spanAsked.add(row.english); return row; };
    const proxy = new Proxy(table, {
      get(target, prop) {
        if (prop === 'get') return key => note(target.get(key));
        if (prop === 'find') return key => note(target.find(key));
        const val = Reflect.get(target, prop);
        return typeof val === 'function' ? val.bind(target) : val;
      },
    });
    return {proxy, spanAsked};
  };

  async function runTask(type, data) {
    if (type === 'modern-scan') {
      modernMod ||= await import('./check-modern-foundations.mjs');
      return modernMod.scanModernSource(data.source, data.path);
    }
    if (type === 'compile-slice' || type === 'compile-single') {
      if (!closureMod) {
        const [cc, st] = await Promise.all([import('./closure-compiler.mjs'), import('./style-text.mjs')]);
        closureMod = {
          optimizeAndPackSlice: cc.optimizeAndPackSlice,
          compileSingleForWorker: cc.compileSingleForWorker,
          defaultFormat: {comments: (_, row) => st.keepsComment(row.value)},
        };
      }
      if (type === 'compile-slice') return await closureMod.optimizeAndPackSlice(data.source, new Set(data.names), closureMod.defaultFormat);
      return await closureMod.compileSingleForWorker(data, closureMod.defaultFormat);
    }
    if (type === 'realm-item') {
      if (!terserMinify) {
        const {createRequire} = await import('node:module');
        terserMinify = createRequire(import.meta.url)('./vendor/terser/bundle.min.js').minify;
      }
      const {ast} = await terserMinify(data.source, {module: data.module, compress: false, mangle: false, format: {ast: true, code: false}});
      ast.figure_out_scope({module: data.module});
      return {
        read: [...ast.globals.keys()],
        declared: data.module ? [] : [...ast.variables.keys()],
      };
    }
    if (type === 'brotli-pack' || type === 'pack-group-fast') {
      if (!packMods) {
        const [zlib, tpBuild, tp, bnd, fb, b124, c32] = await Promise.all([
          import('node:zlib'), import('./text-pack-build.mjs'), import('./text-pack.mjs'),
          import('./brotli-no-dict.mjs'), import('../draw/font-brotli.mjs'),
          import('./base124.mjs'), import('../images/crc32.mjs'),
        ]);
        packMods = {gzipSync: zlib.gzipSync, encodeTextPack: tpBuild.encodeTextPack, decodeTextPack: tp.decodeTextPack, encodeBrotliNoDict: bnd.encodeBrotliNoDict, decodeBrotli: fb.decodeBrotli, encodeBase124: b124.encodeBase124, crc32: c32.crc32};
      }
      if (type === 'brotli-pack') {
        const input = Buffer.from(data.input);
        return Buffer.from(packMods.encodeBrotliNoDict(input, data.options));
      }
      const combined = Buffer.from(data.combined), id = data.id, brotliOpts = data.brotliOpts;
      const words = packMods.encodeTextPack(combined);
      if (words && !Buffer.from(packMods.decodeTextPack(words, combined.length)).equals(combined)) throw new Error('Word packing changed ' + id);
      const bootstrap = id === 'rapier-codec-runtime' || id === 'rapier-phone-bench-runtime';
      const inputs = [[combined, ''], ...(words ? [[words, ' prefilter=words2']] : [])];
      let selected = null, selectedPackedBytes = 0;
      for (const [input, prefilter] of inputs) {
        const brotli = bootstrap ? null : Buffer.from(packMods.encodeBrotliNoDict(input, brotliOpts));
        const gzip = brotli && brotli.length < 0.85 * packMods.gzipSync(input, {level: 9}).length ? null : packMods.gzipSync(input, {level: 9, mtime: 0});
        const candidates = gzip ? [['gzip', gzip]] : [];
        if (brotli) {
          if (!Buffer.from(packMods.decodeBrotli(brotli, input.length, {dictionary: false})).equals(input)) throw new Error('Brotli packing changed ' + id);
          candidates.push(['brotli', brotli]);
        }
        for (const [compression, packed] of candidates) {
          const metadata = compression === 'brotli' ? ' inflated=' + input.length + ' crc32=' + packMods.crc32(combined).toString(16).padStart(8, '0') : '';
          const stored = packMods.encodeBase124(packed);
          const body = `/* RAPIER_VENDOR_GROUP bytes=${combined.length} stored=${compression}+base124${metadata}${prefilter} */\n` + stored + `\n/* RAPIER_VENDOR_GROUP_END */\n`;
          if (selected === null || Buffer.byteLength(body) < Buffer.byteLength(selected)) { selected = body; selectedPackedBytes = packed.length; }
        }
      }
      return {body: selected, packedBytes: selectedPackedBytes};
    }
    if (type === 'word-src-literals' || type === 'word-span-literals' || type === 'word-matched' || type === 'word-span') {
      if (!wordsMods) {
        const [w, wp] = await Promise.all([import('./words.mjs'), import('./words-page.mjs')]);
        wordsMods = {...w, spanPlaces: wp.spanPlaces};
      }
      if (type === 'word-src-literals') {
        try {
          wordsMods.syntax(data.source, data.module ? 'module' : 'script');
          return {ok: true, list: wordsMods.scriptLiterals(data.source, data.module ? 'module' : 'script').map(row => row[1])};
        } catch (_) {
          return {ok: false, list: []};
        }
      }
      if (type === 'word-span-literals') return wordsMods.scriptLiterals(data.source);
      if (type === 'word-matched') return [...wordsMods.matchedWords(data.source)].sort();
      const {name, source, map, matchedList, listOffsets, triFiles, reviewedList, langs} = data;
      const isJs = name.endsWith('.js');
      const matched = isJs ? new Set(matchedList) : null;
      const names = isJs && map ? wordsMods.namesAt(map) : null;
      const flow = isJs ? wordsMods.scriptFlow(source, {names, matched}) : null;
      const read = new Set(reviewedList);
      let fileAt = null;
      if (isJs) {
        const at = new Map(listOffsets.map((pos, index) => [pos, index]));
        const triCount = triFiles.length;
        fileAt = start => {
          let index = at.get(start);
          if (index === undefined) index = listOffsets.findIndex(pos => pos >= start);
          for (let far = 0; far < 12; far++) for (const side of far ? [index - far, index + far] : [index]) {
            if (side < 0 || side >= listOffsets.length) continue;
            for (const from of [side, side - 2, side - 1]) {
              const file = from >= 0 && from < triCount ? triFiles[from] : '';
              if (file) return file;
            }
          }
          return null;
        };
      }
      const results = {};
      for (const {language, wordsHash, wordsText} of langs) {
        const prev = cachedTables.get(language);
        let table;
        if (prev && prev.hash === wordsHash) table = prev.table;
        else { table = wordsMods.wordTable(JSON.parse(wordsText)); cachedTables.set(language, {hash: wordsHash, table}); }
        const {proxy: spanTable, spanAsked} = trackedTable(table);
        results[language] = {...wordsMods.spanPlaces(name, source, spanTable, {fileAt, names, matched, flow, read}), asked: [...spanAsked]};
      }
      return results;
    }
    throw new Error('Unknown build worker task: ' + type);
  }

  parentPort.on('message', async ({id, type, data}) => {
    try {
      const value = await runTask(type, data);
      parentPort.postMessage({id, value});
    } catch (error) {
      parentPort.postMessage({id, error: error && error.stack ? error.stack : String(error)});
    }
  });
}

const workers = [], waiting = [], resting = [];
let nextTaskId = 0;

function acquireWorker() {
  const idle = workers.find(row => !row.busy);
  if (idle) { idle.busy = true; return Promise.resolve(idle); }
  if (workers.length < WORKER_CONCURRENCY) {
    const worker = unobservedBuildIO(() => new Worker(new URL(import.meta.url), {execArgv: []}));
    const row = {worker, busy: true};
    worker.unref();
    workers.push(row);
    return Promise.resolve(row);
  }
  return new Promise(resolve => waiting.push(resolve));
}

export async function runWorkerTask(type, data) {
  if (!isMainThread) throw new Error('Nested worker dispatch is not allowed');
  const row = await acquireWorker(), id = ++nextTaskId;
  row.worker.ref();
  try {
    return await new Promise((resolve, reject) => {
      const onMessage = message => {
        if (message.id !== id) return;
        cleanup();
        if (message.error) reject(new Error(message.error));
        else resolve(message.value);
      };
      const onError = error => { cleanup(); reject(error); };
      const onExit = code => { cleanup(); reject(new Error('Build worker exited with code ' + code)); };
      const cleanup = () => {
        row.worker.off('message', onMessage);
        row.worker.off('error', onError);
        row.worker.off('exit', onExit);
      };
      row.worker.on('message', onMessage);
      row.worker.once('error', onError);
      row.worker.once('exit', onExit);
      row.worker.postMessage({id, type, data});
    });
  } finally {
    const next = waiting.shift();
    if (next) next(row);
    else {
      row.busy = false; row.worker.unref();
      if (!workers.some(row => row.busy)) for (const rest of resting.splice(0)) rest();
    }
  }
}

export async function runWorkerPool(type, items, mapItem = null, onResult = null) {
  if (!items.length) return [];
  const results = onResult ? null : new Array(items.length);
  const limit = Math.min(items.length, WORKER_CONCURRENCY);
  let next = 0;
  const runOne = async () => {
    while (true) {
      const idx = next++;
      if (idx >= items.length) return;
      const payload = mapItem ? mapItem(items[idx], idx) : items[idx];
      const out = await runWorkerTask(type, payload);
      if (onResult) await onResult(out, items[idx], idx);
      else results[idx] = out;
    }
  };
  await Promise.all(Array.from({length: limit}, runOne));
  return results || [];
}

export async function shutdownWorkers() {
  while (workers.some(row => row.busy)) await new Promise(resolve => resting.push(resolve));
  const active = workers.splice(0, workers.length);
  await Promise.all(active.map(row => row.worker.terminate().catch(() => {})));
}

// SPDX-License-Identifier: AGPL-3.0-only
globalThis.RapierPdfPlugin = (() => {
  'use strict';
  const spec = globalThis.RapierPdf;
  const version = spec.PDF_JS_VERSION;
  const manifest = spec.PDF_JS_RESOURCE_MANIFEST;
  const root = spec.PDF_JS_RESOURCE_ROOT;
  const readerFile = spec.PDF_READER_FILE;
  const downloadBytes = spec.PDF_JS_DOWNLOAD_BYTES;
  const cache = RapierBundleIO.store('pdfjs');
  const key = 'pdfjs-' + version;
  const base = 'https://rapier.website/plugins/pdfjs-dist-' + version + '/';
  const learn = () => {
    globalThis.Iterator ??= {prototype: Object.getPrototypeOf(Object.getPrototypeOf([][Symbol.iterator]()))};
    const steps = Iterator.prototype;
    steps.toArray ??= function() { return [...this]; };
    steps.filter ??= function(test) { return [...this].filter(test).values(); };
    for (const name of ['find', 'some']) steps[name] ??= function(test) { return [...this][name](test); };
    for (const {prototype} of [Map, WeakMap]) {
      prototype.getOrInsertComputed ??= function(key, make) { if (!this.has(key)) this.set(key, make(key)); return this.get(key); };
      prototype.getOrInsert ??= function(key, value) { return this.getOrInsertComputed(key, () => value); };
    }
    Math.sumPrecise ??= numbers => { let sum = 0; for (const number of numbers) sum += number; return sum; };
    ReadableStream.prototype[Symbol.asyncIterator] ??= async function*() {
      const reader = this.getReader(); let ended = false;
      try { for (let row; !(row = await reader.read()).done;) yield row.value; ended = true; }
      finally { if (!ended) await reader.cancel(); reader.releaseLock(); }
    };
  };
  const decoder = new TextDecoder('utf-8', {fatal: true});
  const sessions = new Set();
  let files = null, api = null, reader = null, lastError = '';
  let loading = null, removing = null;

  async function admitted(held) {
    const entries = [];
    for (const [path, length] of manifest) {
      const bytes = RapierBundleIO.bytes(held[path]);
      if (!bytes || bytes.byteLength !== length) throw new Error('PDF reader resource ' + path + ' has an unexpected size.');
      entries.push([path, length, await RapierBundleIO.digestSha384(bytes)]);
    }
    if (await RapierBundleIO.digestSha384(new TextEncoder().encode(spec.pdfResourceRootText(entries))) !== root)
      throw new Error('PDF reader resources do not match their pinned set.');
  }

  const provider = RapierPluginLoader.files({
    key: 'pdfjs', plugin: 'pdf', noun: 'PDF reader', dash: ' — ', version,
    storeKey: key, hostStatusId: 'rapier-pdf', store: cache, admit: admitted,
    rawError: true, autoCheck: false, lanes: 4, fileTimeoutMs: 25000,
    files: manifest.map(row => ({
      name: row[0],
      id: 'rapier-pdf-' + row[0].replaceAll('/', '-').replace(/-[0-9a-f]{16}(?=\.mjs$)/, ''),
      flat: 'pdfjs-dist-' + version + '/' + row[0],
      url: base + row[0],
      bytes: row[1],
    })),
  });

  const state = () => ({version, downloadBytes, installed: !!files || provider.installed, loaded: !!api,
    persistent: provider.persistent, deletable: provider.deletable, downloading: provider.status === 'downloading' || provider.status === 'installing',
    reading: [...sessions].some(session => !session.background), error: lastError || provider.error || ''});

  async function syncFiles() {
    if (files) return true;
    const held = await provider.bytes();
    files = new Map(manifest.map(([path]) => [path, RapierBundleIO.bytes(held[path])]));
    return true;
  }

  async function checkInstalled() {
    if (removing) await removing.catch(() => {});
    if (files) return true;
    const status = await provider.check();
    if (status !== 'ready') { lastError = provider.error || ''; return false; }
    try { await syncFiles(); lastError = ''; return true; }
    catch (error) { lastError = String(error.message || error); return false; }
  }

  async function install({signal, onProgress = () => {}} = {}) {
    if (removing) await removing.catch(() => {});
    try {
      await provider.install({signal, onProgress});
      if (!api) { files = null; await syncFiles(); }
      lastError = '';
      return {...state(), downloading: false};
    } catch (error) {
      lastError = String(error.message || error);
      throw error;
    }
  }

  async function ensureLoaded() {
    if (removing) await removing;
    if (api) return api;
    if (loading) return loading;
    loading = (async () => {
      if (!await checkInstalled()) throw new Error('Download the PDF import plugin before opening a PDF.');
      learn();
      const url = URL.createObjectURL(new Blob([files.get('build/pdf.mjs')], {type: 'text/javascript'}));
      const layoutUrl = URL.createObjectURL(new Blob(['export const {' + Object.keys(globalThis.RapierPageLayout) + '} = globalThis.RapierPageLayout;'], {type: 'text/javascript'}));
      const readerUrl = URL.createObjectURL(new Blob([decoder.decode(files.get(readerFile)).replace("'./page-layout.mjs'", JSON.stringify(layoutUrl))], {type: 'text/javascript'}));
      try {
        const loaded = await import(/* webpackIgnore: true */ url);
        if (loaded.version !== version || typeof loaded.getDocument !== 'function')
          throw new Error('The cached PDF reader has an unexpected version.');
        const structure = await import(/* webpackIgnore: true */ readerUrl);
        if (typeof structure.readPdf !== 'function') throw new Error('The cached PDF structure reader is invalid.');
        reader = structure; api = loaded;
        return api;
      } catch (error) {
        lastError = String(error.message || error);
        throw new Error('This app host could not load the PDF reader: ' + lastError);
      } finally { for (const held of [url, readerUrl, layoutUrl]) URL.revokeObjectURL(held); }
    })();
    try { return await loading; } finally { loading = null; }
  }

  async function createSession({background = false} = {}) {
    const loaded = await ensureLoaded();
    if (removing) throw new Error('The PDF import plugin is being removed.');
    if (!background) for (const session of sessions) if (session.background) session.close();
    if (sessions.size) throw new Error('Another PDF is still being read.');
    const urls = [];
    const moduleUrl = bytes => {
      const url = URL.createObjectURL(new Blob([bytes], {type: 'text/javascript'}));
      urls.push(url); return url;
    };
    let nativeWorker = null, worker = null, closed = false;
    let rejectWorker;
    const failure = new Promise((_, reject) => { rejectWorker = reject; });
    failure.catch(() => {});
    const session = {api: loaded, background, worker: null, failure, options: null, close() {
      if (closed) return;
      closed = true; sessions.delete(session); rejectWorker(new Error('The PDF was closed.'));
      try { worker?.destroy(); } catch (_) {}
      nativeWorker?.terminate();
      for (const url of urls) URL.revokeObjectURL(url);
    }};
    try {
      const fallback = Object.create(null);
      for (const name of ['jbig2_nowasm_fallback.js', 'openjpeg_nowasm_fallback.js'])
        fallback[name] = moduleUrl(files.get('wasm/' + name));
      let source = decoder.decode(files.get('build/pdf.worker.mjs'));
      const original = '`${WasmImage.#wasmUrl}${this._noWasmFilename}`';
      if (source.indexOf(original) < 0 || source.indexOf(original) !== source.lastIndexOf(original))
        throw new Error('The pinned PDF decoder resource hook has changed.');
      source = source.replace(original, '_rapierPdfModuleUrl(this._noWasmFilename)');
      const prelude = '(' + learn + ')();\nconst _rapierPdfFallbacks=Object.freeze(' + JSON.stringify(fallback) + ');\n' +
        'function _rapierPdfModuleUrl(name){if(!Object.hasOwn(_rapierPdfFallbacks,name))throw new Error("Unknown PDF decoder");return _rapierPdfFallbacks[name];}\n' +
        'globalThis.fetch=()=>Promise.reject(new Error("PDF import cannot access the network"));\n' +
        'globalThis.XMLHttpRequest=globalThis.WebSocket=globalThis.EventSource=class{constructor(){throw new Error("PDF import cannot access the network")}};\n';
      nativeWorker = new Worker(moduleUrl(prelude + source), {type: 'module', name: 'rapier-pdf-import'});
      nativeWorker.addEventListener('error', event => {
        event.preventDefault();
        rejectWorker(new Error('This app host could not run the PDF reader worker.'));
      });
      nativeWorker.addEventListener('messageerror', () => rejectWorker(new Error('The PDF reader worker returned invalid data.')));
      worker = new loaded.PDFWorker({port: nativeWorker, verbosity: 0});
      class CachedBinaryDataFactory {
        async fetch({kind, filename}) {
          if (closed) throw new DOMException('PDF import canceled.', 'AbortError');
          const prefix = {cMapUrl: 'cmaps/', standardFontDataUrl: 'standard_fonts/', wasmUrl: 'wasm/'}[kind];
          if (!prefix || !/^[A-Za-z0-9_.+-]+$/.test(filename)) throw new Error('Unknown PDF reader resource.');
          const bytes = files.get(prefix + filename);
          if (!bytes) throw new Error('A required PDF reader resource is missing.');
          return bytes.slice();
        }
      }
      session.worker = worker;
      session.options = {BinaryDataFactory: CachedBinaryDataFactory, useWorkerFetch: false,
        cMapUrl: 'rapier-pdf-cache:/cmaps/', cMapPacked: true,
        standardFontDataUrl: 'rapier-pdf-cache:/standard_fonts/', wasmUrl: 'rapier-pdf-cache:/wasm/'};
      sessions.add(session);
      return session;
    } catch (error) { session.close(); throw error; }
  }

  async function readPdf(blob, options) {
    await ensureLoaded();
    return reader.readPdf(blob, options, {createSession});
  }

  function forget() {
    if (!provider.deletable) return Promise.reject(new Error('The PDF reader is included in this app.'));
    if (removing) return removing;
    if (sessions.size || loading || provider.status === 'downloading' || provider.status === 'installing' || provider.status === 'checking')
      return Promise.reject(new Error('Finish PDF import before removing its plugin.'));
    removing = (async () => {
      const ok = await provider.forget();
      if (!ok) throw new Error('The PDF reader is included in this app.');
      files = null; api = null; reader = null; lastError = '';
      return state();
    })();
    removing.finally(() => { removing = null; }).catch(() => {});
    return removing;
  }
  return Object.freeze({version, downloadBytes, state, checkInstalled, install, ensureLoaded, createSession, readPdf, forget});
})();

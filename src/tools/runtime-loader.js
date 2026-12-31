function _rapierPackedReader() {
  /* RAPIER_PACKED_READER */
const _RAPIER_STORED_SPAN_MARKER =
  /\/\* RAPIER_VENDOR_SPAN (\S+) offset=(\d+) bytes=(\d+) \*\//g;
async function inflate(id, text, codecs, bytesOnly = false) {
  if (!text) throw new Error(id, {cause: new Error('Packed resource is missing')});
  let combined, record;
  try {
    record = packedHeader(text);
    if (id === 'rapier-codec-runtime' && record.compression === 'brotli') throw new Error('Packed codec must not use Brotli');
    if (record.compression === 'plain') combined = new TextEncoder().encode(packedPlainText(text.slice(record.from, record.to)));
    else {
      const compressed = decodeBase124(text.slice(record.from, record.to), {maxBytes: 64 * 1024 * 1024});
      let transform;
      try { transform = new DecompressionStream(record.compression); }
      catch (error) { if (!codecs) throw error; }
      const limit = record.inflated ?? record.limit;
      if (!transform) combined = codecs.decodeBrotli(compressed, limit);
      else {
        const reader = new ReadableStream({start(c) { c.enqueue(compressed); c.close(); }}).pipeThrough(transform).getReader(), parts = [];
        let used = 0;
        try {
          for (;;) {
            const {done, value} = await reader.read(); if (done) break;
            used += value.length;
            if (used > limit) throw new Error('Packed resource exceeds its declared size');
            parts.push(value);
          }
        } catch (error) { await reader.cancel().catch(() => {}); throw error; }
        combined = new Uint8Array(used);
        let at = 0; for (const part of parts) { combined.set(part, at); at += part.length; }
      }
    }
    if (record.inflated !== null && combined.length !== record.inflated) throw new Error('Packed intermediate length differs');
    if (record.prefilter) combined = decodeTextPack(combined, record.bytes);
    if (combined.length !== record.bytes) throw new Error('Unpacked length does not match');
    if (record.crc32 !== null && codecs.crc32(combined) !== record.crc32) throw new Error('Packed content differs');
  } catch (error) { throw new Error(id, {cause: error}); }
  const marked = _RAPIER_STORED_SPAN_MARKER;
  marked.lastIndex = record.to;
  const sources = [];
  let covered = 0;
  for (let marker; (marker = marked.exec(text));) {
    const [, name, offset, bytes] = marker;
    if (Number(offset) !== covered) throw new Error(name);
    const slice = combined.subarray(covered, covered + Number(bytes));
    if (slice.byteLength !== Number(bytes)) throw new Error(name);
    covered += slice.byteLength;
    let source;
    try {
      if (bytesOnly && name.endsWith('.js')) {
        const decoder = new TextDecoder('utf-8', {fatal: true});
        for (let at = 0; at < slice.byteLength; at += 65536)
          decoder.decode(slice.subarray(at, at + 65536), {stream: at + 65536 < slice.byteLength});
      } else source = new TextDecoder('utf-8', {fatal: true}).decode(slice);
    }
    catch (error) { throw new Error(name, {cause: error}); }
    sources.push(source === undefined ? {name, bytes: slice} : {name, source, bytes: slice});
  }
  if (!sources.length || covered !== combined.byteLength) throw new Error(id);
  return sources;
}
  function install(scope, codecs) {
    scope.onmessage = async ({data}) => {
      try {
        const spans = await inflate(data.name, data.text, codecs, data.bytesOnly === true);
        const owned = data.name === 'rapier-styles-runtime' && codecs.modules['shell/fonts/docx-fonts.mjs'];
        const fonts = owned
          ? [...owned.DOCX_FONTS, owned.SCREEN_FONT].map(font => { try { return font.read(); } catch (_) { return null; } }) : [];
        if (fonts.length) spans[0].fonts = fonts;
        scope.postMessage({id: data.id, spans}, [...new Set([...spans.map(span => span.bytes.buffer), ...fonts.filter(Boolean).map(bytes => bytes.buffer)])]);
      } catch (error) {
        scope.postMessage({id: data.id, error: error.cause?.message || error.message});
      }
    };
  }
  return {inflate, decodeBase124, install};
}
const _rapierPacked = _rapierPackedReader();
const _rapierBase124 = _rapierPacked;
let _rapierRuntimeReady, _rapierCodecsReady, _rapierCodecsSource;
let _rapierUnpackShared = null, _rapierUnpackIdle = 0;
const _rapierStoredVendorsPending = new Map();
let _rapierWords = null, _rapierWordsLate = false, _rapierWordsUsed = false, _rapierWordsWaitOver = null, _rapierEarlyLanguage = '', _rapierEarlyOpening = null;
const _rapierWordsReady = (() => {
  const meta = document.querySelector('meta[name="rapier-words"]');
  const pins = Object.fromEntries((meta?.content || '').split(',').filter(Boolean).map(row => { const [language, file, integrity, opening, seal] = row.trim().split(' '); return [language, {file, integrity, opening, seal}]; }));
  meta?.remove();
  const view = typeof globalThis.RAPIER_ASSET_BASE === 'string';
  const here = location.protocol !== 'file:' && (window.self === window.top || view) && Object.keys(pins).length > 0;
  let language = /^(ko|ja|ru|zh(?!-(?:hant|tw|hk|mo)\b))\b/i.exec(navigator.language || '')?.[1].toLowerCase() || 'en';
  try { language = JSON.parse(localStorage.getItem('rapier:preference:language')) || language; } catch (_) {}
  if (!here || !Object.hasOwn(pins, language)) language = 'en';
  let rules = null;
  const many = (count, forms) => forms.split('|')[{one: 0, many: 2}[(rules ||= new Intl.PluralRules(language)).select(Number(String(count).replace(/[^\d.]/g, '')))] ?? 1];
  let shapes = null;
  const say = text => {
    const said = _rapierWords?.said, value = String(text ?? ''), known = said && value.trim();
    if (!known) return text;
    if (Object.hasOwn(said, known)) return value.replace(known, () => said[known]);
    shapes ||= Object.entries(said).filter(([english]) => english.includes('{')).map(([english, words]) => ({words, names: [...english.matchAll(/\{(\w+)\}/g)].map(match => match[1]),
      shape: new RegExp('^' + english.split(/\{\w+\}/).map(part => RegExp.escape(part)).join('(.+?)') + '$'), fixed: english.replace(/\{\w+\}/g, '').length})).sort((a, b) => b.fixed - a.fixed);
    for (const {shape, words, names} of shapes) { const found = shape.exec(known); if (found) return words.replace(/\{(\w+)(?::([^{}]*))?\}/g, (hole, name, forms) => { const value = found[names.indexOf(name) + 1]; return value === undefined ? hole : forms ? many(value, forms) : value; }); }
    return text;
  };
  const welcome = english => {
    const pictures = Object.fromEntries([...english.matchAll(/^\[([\w-]+)\]: (data:\S+)/gm)].map(([, name, data]) => [name, data]));
    return _rapierWords?.welcome?.replace('{version}', () => /^## rapier(.*)$/m.exec(english)[1]).replace(/^(\[([\w-]+)\]: )@/gm, (row, head, name) => head + pictures[name]).replace(/^@$/m, () => /^```html.*\n([^]*?)\n```$/m.exec(english)[1]) ?? english;
  };
  const TURN = 'rapier:language-turn';
  let turned = null;
  try { turned = JSON.parse(sessionStorage.getItem(TURN)); sessionStorage.removeItem(TURN); } catch (_) {}
  const turn = view => { try { sessionStorage.setItem(TURN, JSON.stringify(view)); } catch (_) {} location.reload(); };
  globalThis.RapierWords = Object.freeze({get language() { return _rapierWords ? language : 'en'; }, languages: Object.freeze(here && globalThis.RAPIER_APPS_HOST !== true ? ['en', ...Object.keys(pins)] : ['en']), say, many, welcome, turn, turned});
  if (language === 'en') return null;
  _rapierEarlyLanguage = language;
  if (location.pathname === '/' && pins[language].opening) _rapierEarlyOpening = pins[language];
  const {file, integrity} = pins[language], url = new URL(file, view ? globalThis.RAPIER_ASSET_BASE : location.href).href;
  return (async () => {
    const shelf = await (async () => caches.open('rapier-words'))().catch(() => null);
    let answer = await shelf?.match(url).catch(() => null);
    if (!answer) {
      answer = await fetch(url, {integrity});
      if (!answer.ok) throw new Error(file);
      await shelf?.put(url, answer.clone()).catch(() => {});
      for (const row of await shelf?.keys().catch(() => []) || []) if (row.url !== url && row.url.includes('/' + language + '-')) shelf.delete(row).catch(() => {});
    }
    const words = await answer.json();
    if (_rapierWordsLate) return;
    _rapierWords = words;
    document.documentElement.lang = language;
    const style = document.createElement('style');
    style.id = 'rapier-words-style';
    style.textContent = _rapierWords.css;
    document.head.append(style);
  })().catch(error => console.warn('[rapier] the page stays English', error));
})();
function _rapierSaid(name, source) {
  const row = _rapierWords?.places[name];
  if (!row || row[0] !== source.length) return source;
  const out = [];
  let at = 0;
  for (let index = 1; index < row.length; index += 3) {
    out.push(source.slice(at, at += row[index]), _rapierWords.texts[row[index + 2]]);
    at += row[index + 1];
  }
  out.push(source.slice(at));
  return out.join('');
}

function _rapierRuntimeElements(file, ids, text) {
  const element = /<script type="(application\/rapier-runtime|application\/rapier-jxl-worker|text\/rapier-vendor)" id="([a-z-]+)">([^<]*)<\/script>\n/y, elements = [];
  while (element.lastIndex < text.length) {
    const match = element.exec(text);
    if (!match || match[2] !== ids[elements.length]) throw new Error(file, {cause: new Error('Packed resource is invalid')});
    const script = document.createElement('script');
    script.type = match[1]; script.id = match[2]; script.textContent = match[3];
    elements.push(script);
  }
  if (elements.length !== ids.length) throw new Error(file, {cause: new Error('Packed resource is incomplete')});
  return elements;
}
const _rapierRuntimeFiles = (() => {
  const metas = [...document.querySelectorAll('meta[name="rapier-runtime-file"]')];
  if (!metas.length) return null;
  for (const meta of metas) meta.remove();
  const parsed = document.readyState === 'loading' ? new Promise(done => document.addEventListener('DOMContentLoaded', done, {once: true})) : null;
  const {promise: begun, resolve: doneBegun} = Promise.withResolvers();
  const begin = after => Promise.resolve(after).catch(() => {}).then(shown => shown && new Promise(painted => {
    const shownAt = performance.now();
    let observer = null;
    const go = () => { observer?.disconnect(); painted(); };
    try {
      observer = new PerformanceObserver(list => { if (list.getEntries().some(entry => entry.startTime >= shownAt)) go(); });
      observer.observe({type: 'largest-contentful-paint', buffered: true});
    } catch (_) { requestAnimationFrame(() => requestAnimationFrame(go)); }
    setTimeout(go, 500);
  })).then(doneBegun);
  const RELOADED = 'rapier:runtime-reload';
  const reload = file => async error => {
    let tried = null;
    try { tried = sessionStorage.getItem(RELOADED); } catch (_) { throw error; }
    if (tried !== null || navigator.onLine === false) throw error;
    const answered = await fetch(location.href, {cache: 'no-store'}).then(response => response.ok, () => false);
    if (!answered) throw error;
    try { sessionStorage.setItem(RELOADED, file); } catch (_) { throw error; }
    location.reload();
    return new Promise(() => {});
  };
  let askAgain = null;
  const waiting = new Set();
  const kept = (file, get) => async error => {
    if (!globalThis._rapierCanvasFirst) return reload(file)(error);
    for (;;) {
      const drawn = typeof _rapierDrawState !== 'undefined' && _rapierDrawState.open && _rapierDrawHasContent(_rapierDrawState.recipe);
      const gone = navigator.onLine !== false && await fetch(file, {method: 'HEAD', cache: 'no-store'}).then(response => response.status === 404 || response.status === 410, () => false);
      if (gone && !drawn) return reload(file)(error);
      if (!gone || !waiting.size) {
        for (const refuse of waiting) refuse(error);
        waiting.clear();
        await new Promise(again => { askAgain = again; addEventListener('online', again, {once: true}); if (!gone) setTimeout(again, 5000); });
        askAgain = null;
      }
      if (gone && waiting.size) {
        await _rapierDrawBackupWrite(true);
        await reload(file)(error).catch(refused => { for (const refuse of waiting) refuse(refused); waiting.clear(); });
      }
      try { return await get(); } catch (next) { error = next; }
    }
  };
  const need = ready => new Promise((resolve, reject) => { waiting.add(reject); ready.then(resolve, reject); askAgain?.(); });
  const read = (file, ids) => async text => {
    const elements = _rapierRuntimeElements(file, ids, text);
    await parsed;
    const descriptor = document.querySelector('body > script[type="application/speedracer-app+json"]');
    if (descriptor) descriptor.before(...elements); else document.body.append(...elements);
  };
  const {promise: rest, resolve: ask} = Promise.withResolvers();
  const ready = () => setTimeout(ask, 10000);
  let after = begun;
  const files = metas.map((meta, index) => {
    const [file, integrity, ...ids] = meta.content.split(' ');
    const get = () => fetch(file, {integrity, ...(index ? {priority: 'low'} : {})}).then(response => {
      if (!response.ok) throw new Error(file, {cause: new Error('Packed resource is missing')});
      return response.text();
    }).then(read(file, ids));
    const retried = () => get().catch(() => new Promise(again => setTimeout(again, 1000)).then(get));
    const arrived = after.then(() => index ? rest.then(retried) : retried().catch(kept(file, get)));
    arrived.catch(() => {});
    after = arrived;
    return {ids, arrived};
  });
  files[0].arrived.then(() => { try { sessionStorage.removeItem(RELOADED); } catch (_) {} }, () => {});
  return {files, begin, ready, ask, need};
})();

function _rapierLoadCodecs() {
  return _rapierCodecsReady ||= (async () => {
    await _rapierWhenRuntime('rapier-codec-runtime');
    const spans = await _rapierPacked.inflate('rapier-codec-runtime', document.getElementById('rapier-codec-runtime')?.textContent, null);
    if (spans.length !== 1 || spans[0].name !== 'rapier-codecs.js') throw new Error('Packed codec is invalid');
    _rapierCodecsSource = spans[0].source;
    _rapierExecuteVendorSource(spans[0].name, spans[0].source);
    const codecs = globalThis.RapierCodecs;
    if (typeof codecs?.decodeBrotli !== 'function' || typeof codecs?.crc32 !== 'function') throw new Error('Packed codec did not initialize');
    return codecs;
  })();
}

const _rapierViewFile = id => { const spans = globalThis.RapierViewFiles?.[id]; if (spans) delete globalThis.RapierViewFiles[id]; return spans; };
const _rapierLateFiles = [...document.querySelectorAll('meta[name="rapier-late-file"]')].map(meta => { meta.remove(); const [file, integrity, ...ids] = meta.content.split(' '); return {file, integrity, ids, arrived: null}; });
const _rapierLateArrived = late => late.arrived ||= fetch(new URL(late.file, globalThis.RAPIER_ASSET_BASE), {integrity: late.integrity, priority: 'low'}).then(async response => {
  if (!response.ok) throw new Error(late.file, {cause: new Error('Packed resource is missing')});
  const elements = _rapierRuntimeElements(late.file, late.ids, await response.text());
  for (const id of late.ids) document.getElementById(id)?.remove();
  document.body.append(...elements);
}).catch(error => { late.arrived = null; throw error; });

async function _rapierInflateVendor(id, text, bytesOnly = false) {
  if (text === undefined) {
    const pending = !bytesOnly && _rapierStoredVendorsPending.get(id);
    if (pending) { _rapierStoredVendorsPending.delete(id); return pending; }
    text = document.getElementById(id)?.textContent;
  }
  const beside = !text && _rapierViewFile(id);
  if (beside) return beside;
  const codecs = await _rapierLoadCodecs();
  const own = id === 'rapier-editor-runtime' && _rapierUnpackShared?.waiting.size ? _rapierUnpacker(codecs) : null;
  const unpacker = own || (_rapierUnpackShared ||= _rapierUnpacker(codecs));
  const spans = await unpacker.ask({name: id, text, bytesOnly}).finally(() => own?.end());
  clearTimeout(_rapierUnpackIdle);
  _rapierUnpackIdle = setTimeout(() => { if (!_rapierUnpackShared?.waiting.size) _rapierUnpackShared?.end(); }, 30000);
  if (id === 'rapier-jxl-worker' && spans.some(row => row.source?.startsWith('/* RAPIER_SHARED_WORKER_SOURCE */\n'))) {
    if (!globalThis.RapierAndroidWorkerSources) throw new Error('Missing bundled JPEG worker reader');
    return globalThis.RapierAndroidWorkerSources(spans);
  }
  return spans;
}

const _rapierScriptEnd = name => '\n;document.currentScript._rapierExecuted = true;\n//# sourceURL=' + name;
function _rapierExecuteVendorSource(name, source, mountInterface) {
  const element = document.createElement('script');
  element._rapierExecuted = false;
  if (mountInterface) element._rapierMountInterface = mountInterface;
  element.textContent = _rapierSaid(name, source) + _rapierScriptEnd(name);
  let thrown = null;
  const caught = event => {
    if (document.currentScript === element || event.filename === name)
      thrown = event.error || new Error(event.message);
  };
  addEventListener('error', caught);
  try { document.head.appendChild(element); }
  finally { removeEventListener('error', caught); element.remove(); }
  if (element._rapierExecuted !== true) throw new Error(name, {cause: thrown || new Error('Runtime script did not finish')});
}

try {
  let theme = null;
  try { if (globalThis.RapierBenchRoute !== true && globalThis.RapierBenchSession?.active !== true) theme = JSON.parse(localStorage.getItem('rapier:preference:theme')); } catch (_) {}
  if (theme === 'light' || (theme !== 'dark' && !/^\/jxl\/?$/.test(location.pathname) && matchMedia('(prefers-color-scheme: light)').matches)) {
    document.documentElement.classList.add('rapier-boot-light');
    if (document.body) document.body.classList.add('light');
  }
} catch (_) {}

if (window.self !== window.top) {
  const held = [];
  const hold = event => {
    if (event.source === window.parent && event.data?.type === 'rapier-connect' && held.length < 4) held.push(event);
  };
  addEventListener('message', hold);
  globalThis.RapierEarlyConnects = Object.freeze({take() { removeEventListener('message', hold); return held.splice(0); }});
}

function _rapierRuntimeComplete(id) {
  const element = document.getElementById(id);
  if (!element) return false;
  if (element.tagName === 'SCRIPT') return element.textContent.endsWith('/* RAPIER_VENDOR_SPANS_END */\n');
  return element.nextSibling !== null || document.readyState !== 'loading';
}
function _rapierWhenRuntime(id) {
  if (_rapierRuntimeComplete(id)) return Promise.resolve();
  const file = _rapierRuntimeFiles?.files.find(row => row.ids.includes(id));
  if (file && file !== _rapierRuntimeFiles.files[0]) _rapierRuntimeFiles.ask();
  if (file) return file.arrived.then(() => {
    if (!_rapierRuntimeComplete(id)) throw new Error(id, {cause: new Error('Packed resource is incomplete')});
  });
  const late = _rapierLateFiles.find(row => row.ids.includes(id));
  if (late) return _rapierLateArrived(late);
  if (document.readyState !== 'loading') return Promise.reject(new Error(id, {cause: new Error('Packed resource is incomplete')}));
  return new Promise((resolve, reject) => {
    const finish = () => {
      observer.disconnect();
      document.removeEventListener('DOMContentLoaded', finish);
      removeEventListener('load', finish);
      if (_rapierRuntimeComplete(id)) resolve();
      else reject(new Error(id, {cause: new Error('Packed resource is incomplete')}));
    };
    const observer = new MutationObserver(() => { if (_rapierRuntimeComplete(id)) finish(); });
    observer.observe(document.documentElement, {childList: true, characterData: true, subtree: true});
    document.addEventListener('DOMContentLoaded', finish);
    addEventListener('load', finish);
  });
}

function _rapierBootFailureShow() {
  const later = document.getElementById('rapier-boot-failure-later');
  if (later) later.replaceWith(typeof later.content?.cloneNode === 'function' ? later.content.cloneNode(true) : later.content);
}

function _rapierKeepPortableTemplate() {
  if (globalThis.RAPIER_APPS_HOST === true || globalThis.RapierBenchRoute === true || globalThis.RapierBenchSession?.active === true) return;
  const loader = document.currentScript, screen = document.getElementById('rapier-first-screen');
  if (!loader || !screen) return;
  const snap = node => {
    if (!node || typeof node.nodeType !== 'number') return node;
    if (node.nodeType === 3 || node.nodeType === 8) return {type: node.nodeType, data: node.data};
    if (node.nodeType !== 1) return {type: 1, node};
    const attrs = [];
    if (node.attributes) {
      for (let i = 0; i < node.attributes.length; i++) {
        const a = node.attributes[i];
        attrs.push([a.name, a.value]);
      }
    }
    const tag = node.tagName;
    if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'TEMPLATE' || tag === 'META' || tag === 'LINK') {
      return {type: 1, node, attrs};
    }
    const kids = [];
    for (let c = node.firstChild; c; c = c.nextSibling) kids.push(snap(c));
    return {type: 1, tag: node.localName || String(tag || '').toLowerCase(), attrs, kids};
  };
  let rawHead = document.head;
  let snapHead = null;
  if (rawHead && typeof rawHead.nodeType === 'number') {
    snapHead = [];
    for (let c = rawHead.firstChild; c; c = c.nextSibling) snapHead.push(snap(c));
  }
  let snapFailure = snap(document.querySelector('body > .rapier-boot-failure') || document.querySelector('body > #rapier-boot-failure-later'));
  let snapScreen = snap(screen);
  let snapLoader = snap(loader);
  let cached;
  let assigned = false;
  const materialize = desc => {
    if (!desc) return null;
    if (desc.type === undefined) return desc;
    if (desc.type === 3) return document.createTextNode(desc.data);
    if (desc.type === 8) return document.createComment(desc.data);
    if (desc.node) {
      const copy = typeof desc.node.cloneNode === 'function' ? desc.node.cloneNode(true) : desc.node;
      if (desc.attrs && copy.attributes) {
        while (copy.attributes.length) copy.removeAttribute(copy.attributes[0].name);
        for (let i = 0; i < desc.attrs.length; i++) copy.setAttribute(desc.attrs[i][0], desc.attrs[i][1]);
      }
      return copy;
    }
    const el = document.createElement(desc.tag);
    for (let i = 0; i < desc.attrs.length; i++) el.setAttribute(desc.attrs[i][0], desc.attrs[i][1]);
    for (let i = 0; i < desc.kids.length; i++) {
      const child = materialize(desc.kids[i]);
      if (child) el.appendChild(child);
    }
    return el;
  };
  Object.defineProperty(globalThis, 'RapierPortableShell', {
    configurable: true,
    enumerable: true,
    get() {
      if (!assigned && cached === undefined) {
        let keptHead = rawHead;
        if (snapHead) {
          keptHead = document.createElement('head');
          for (let i = 0; i < snapHead.length; i++) {
            const child = materialize(snapHead[i]);
            if (child) keptHead.appendChild(child);
          }
        }
        const keptFailure = materialize(snapFailure);
        const keptScreen = materialize(snapScreen);
        const keptLoader = materialize(snapLoader);
        const head = keptHead.innerHTML;
        const first = (keptFailure ? keptFailure.outerHTML + '\n' : '') + keptScreen.outerHTML + '\n' + keptLoader.outerHTML;
        rawHead = snapHead = snapFailure = snapScreen = snapLoader = null;
        cached = Object.freeze({head, first});
      }
      return cached;
    },
    set(value) {
      assigned = true;
      rawHead = snapHead = snapFailure = snapScreen = snapLoader = null;
      cached = value;
    }
  });
}

function _rapierRetireSiteHeading() {
  const mounted = [...document.querySelectorAll('#editor-blocks h1, .rapier-draw-hint h1')];
  if (!mounted.length) return true;
  const name = document.querySelector('#rapier-seo > h1')?.textContent;
  if (mounted.some(heading => heading.textContent.trim() === name)) for (const node of document.querySelectorAll('#rapier-seo > :is(h1, article)')) node.remove();
  return false;
}
(function _rapierWatchSiteHeading() {
  if (!_rapierRetireSiteHeading()) return;
  const addsHeading = records => records.some(record => Array.prototype.some.call(record.addedNodes, node =>
    node.nodeType === 1 && (node.localName === 'h1' || !!node.querySelector('h1'))));
  const observer = new MutationObserver(records => { if (addsHeading(records) && !_rapierRetireSiteHeading()) observer.disconnect(); });
  observer.observe(document.documentElement, {childList: true, subtree: true});
})();

const _rapierEarlyTap = {last: null, listeners: null, keys: [], over: false};
const _rapierHeldRuns = keys => keys.reduce((runs, key) => {
  if (typeof key === 'string' && key !== '\n' && typeof runs.at(-1) === 'string' && runs.at(-1) !== '\n') runs[runs.length - 1] += key;
  else runs.push(key);
  return runs;
}, []);
function _rapierQueueHeldKeys() {
  const typed = _rapierEarlyTap.keys.splice(0);
  if (!typed.length) return;
  const authority = typeof rapier === 'undefined' ? '' : String(rapier.identity?.authority || '');
  for (const run of _rapierHeldRuns(typed))
    globalThis._rapierEarlyKeys.push(run === '\n' ? {kind: 'key', key: 'Enter', authority} : typeof run === 'string' ? {kind: 'text', text: run, authority} : {kind: 'paste', row: run, authority});
  if (typeof _rapierFlushEarlyKeys === 'function') _rapierFlushEarlyKeys();
}
function _rapierWordsAt(x, y) {
  const at = document.caretPositionFromPoint?.(x, y);
  return at?.offsetNode?.nodeType === 3 ? at.offsetNode.nodeValue.slice(at.offset, at.offset + 3) : '';
}
function _rapierHoldEarlyTap() {
  if (_rapierEarlyTap.listeners) return;
  const host = () => document.getElementById('editor-blocks');
  let down = null;
  const press = event => {
    down = event.isPrimary && event.target?.closest && !event.target.closest('.settings-overlay, dialog')
      ? {x: event.clientX, y: event.clientY, at: event.timeStamp, id: event.pointerId} : null;
  };
  const lift = event => {
    if (!down || event.pointerId !== down.id) return;
    const moved = (event.clientX - down.x) ** 2 + (event.clientY - down.y) ** 2;
    _rapierEarlyTap.last = null;
    _rapierQueueHeldKeys();
    if (moved <= 100 && (event.pointerType === 'mouse' || event.timeStamp - down.at < 2000)) {
      for (const node of host()?.querySelectorAll('.block-wrapper') || []) {
        const box = node.getBoundingClientRect();
        if (box.top > event.clientY) break;
        if (box.height && box.bottom >= event.clientY) {
          _rapierEarlyTap.last = {node, text: node.textContent, top: box.top, x: event.clientX - box.left, y: event.clientY - box.top, words: _rapierWordsAt(event.clientX, event.clientY), type: event.pointerType || 'touch', at: performance.now()};
          break;
        }
      }
    }
    down = null;
    if (!_rapierEarlyTap.over) return;
    if (!event.target?.closest?.('#editor-blocks')) _rapierEarlyTap.last = null;
    if (_rapierEarlyTap.last) {
      const own = click => { if (click.isTrusted) { click.preventDefault(); click.stopImmediatePropagation(); } };
      window.addEventListener('click', own, true); setTimeout(() => window.removeEventListener('click', own, true), 100);
    }
    _rapierReplayEarlyTap();
  };
  const cancel = () => { down = null; _rapierEarlyTap.last = null; _rapierQueueHeldKeys(); if (_rapierEarlyTap.over) _rapierReplayEarlyTap(); };
  const key = event => {
    if (!_rapierEarlyTap.last || event.ctrlKey || event.metaKey || event.isComposing || event.target?.closest?.('input, textarea, .settings-overlay, dialog')) return;
    if (event.key === 'Backspace') _rapierEarlyTap.keys.pop();
    else if (event.key === 'Enter') _rapierEarlyTap.keys.push('\n');
    else if ([...event.key].length === 1) _rapierEarlyTap.keys.push(event.key);
    else return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  document.addEventListener('pointerdown', press, true);
  document.addEventListener('pointerup', lift, true);
  document.addEventListener('pointercancel', cancel, true);
  window.addEventListener('keydown', key, true);
  _rapierEarlyTap.listeners = {press, lift, cancel, key, pressed: () => !!down};
}

if (window.self !== window.top) _rapierHoldEarlyTap();

const _rapierFirstVisitEligible = (() => {
  try {
    if (globalThis.RapierBenchRoute === true || globalThis.RAPIER_APPS_HOST === true || window.RapierHost || window.self !== window.top) return false;
    if (!/^https?:$/.test(location.protocol) || !/^(?:(?:www\.)?rapier\.website|127\.0\.0\.1|localhost)$/.test(location.hostname)) return false;
    if (location.search || location.hash || navigator.serviceWorker?.controller) return false;
    return localStorage.length === 0 && sessionStorage.length === 0;
  } catch (_) { return false; }
})();

const _rapierFirstEarlyStorage = (async () => {
  if (!_rapierFirstVisitEligible) return false;
  return (await indexedDB.databases()).every(row => row.name === 'rapier:cache');
})().catch(() => false);
let _rapierFirstEarlyClosed = false;

let _rapierWaterAsked = null;

let _rapierEarlyPicture = null;
const _RAPIER_EARLY_HELD = ['clientX', 'clientY', 'screenX', 'screenY', 'button', 'buttons', 'detail', 'pointerId', 'pointerType', 'isPrimary',
  'pressure', 'tiltX', 'tiltY', 'twist', 'width', 'height', 'shiftKey', 'ctrlKey', 'altKey', 'metaKey'];

const _RAPIER_EARLY_CONTROL = 'button,summary,[role="button"],[role="radio"],[role="switch"],[role="tab"],[role="menuitem"]';
const _rapierEarlyActs = {rows: [], marks: [], over: new AbortController(), linked: false, coming: false, pasting: false, down: null};
const _rapierEarlyName = control => [control.dataset.action || control.getAttribute('aria-label') || control.textContent.trim(), control.dataset.value || control.dataset.mode || ''].join(' ');
function _rapierEarlyControlAt(event) {
  const held = [...document.querySelectorAll('[data-rapier-early],[data-rapier-early-inert]')].filter(node => node.inert);
  for (const node of held) node.inert = false;
  const at = event.detail || event.type !== 'click' ? document.elementFromPoint(event.clientX, event.clientY) : event.target;
  for (const node of held) node.inert = true;
  return at?.closest?.('a[href],label,input,textarea,select,' + _RAPIER_EARLY_CONTROL);
}
function _rapierEarlyMark(control) {
  const set = (node, name, value) => {
    _rapierEarlyActs.marks.push([node, name, node.getAttribute(name)]);
    if (value === null) node.removeAttribute(name); else node.setAttribute(name, value);
  };
  if (control.getAttribute('role') === 'radio') {
    for (const each of control.parentElement.children) if (each.getAttribute('role') === 'radio') {
      set(each, 'aria-checked', String(each === control)); set(each, 'data-active', each === control ? '' : null);
    }
  } else set(control, 'style', 'opacity:.65');
}
function _rapierEarlyUnmark() {
  for (const [node, name, value] of _rapierEarlyActs.marks.splice(0).reverse())
    if (value === null) node.removeAttribute(name); else node.setAttribute(name, value);
}
function _rapierEarlyTransfer(from) {
  const to = new DataTransfer();
  for (const type of from.types) if (type !== 'Files') to.setData(type, from.getData(type));
  for (const file of from.files) to.items.add(file);
  if (Array.from(from.items || []).some(item => item.webkitGetAsEntry?.()?.isDirectory))
    Object.defineProperty(to, 'items', {value: [{kind: 'file', getAsFile: () => null, webkitGetAsEntry: () => ({isDirectory: true})}]});
  return to;
}
function _rapierEarlyAct(event) {
  if (!event.isTrusted || _rapierEarlyPicture || globalThis.RapierBenchRoute === true || document.body?.matches('.rapier-boot-failed')) return;
  const {type, target} = event, {rows} = _rapierEarlyActs;
  if (!/^dr/.test(type) && target.closest?.('#toast-root,#confirm-overlay,input:not([type="file"]),textarea,select')) return;
  if (type === 'click' || type === 'pointerup') {
    const control = _rapierEarlyControlAt(event);
    if (!control?.matches(_RAPIER_EARLY_CONTROL)) return;
    const name = _rapierEarlyName(control);
    const alone = () => { _rapierEarlyTap.last = null; _rapierQueueHeldKeys(); };
    if (type === 'click') alone(); else setTimeout(alone);
    if (rows.at(-1)?.name !== name) { rows.push({type: 'click', name, x: event.clientX, y: event.clientY}); _rapierEarlyMark(control); }
    if (type === 'pointerup') return true;
  } else {
    if (type !== 'paste' && target.closest?.('[data-rapier-early-part="jxl"]')) return;
    if (type === 'dragenter' || type === 'dragover') { event.preventDefault(); return; }
    const row = {type, ...(type === 'drop' && {x: event.clientX, y: event.clientY}), data: _rapierEarlyTransfer(event.clipboardData || event.dataTransfer)};
    if (type === 'paste' && _rapierEarlyTap.last) _rapierEarlyTap.keys.push(row);
    else if (type === 'paste') globalThis._rapierEarlyKeys.push({kind: 'paste', row, authority: String(globalThis._rapierEarlyKeysBound || '')}); else rows.push(row);
  }
  event.preventDefault(); event.stopImmediatePropagation();
}
for (const type of ['click', 'paste', 'dragenter', 'dragover', 'drop']) window.addEventListener(type, _rapierEarlyAct, {capture: true, signal: _rapierEarlyActs.over.signal});
const _rapierEarlyFinger = {signal: _rapierEarlyActs.over.signal, capture: true};
window.addEventListener('pointerdown', event => {
  if (!event.isTrusted || !event.isPrimary || event.button || _rapierEarlyPicture) return;
  const control = _rapierEarlyControlAt(event);
  _rapierEarlyActs.down = {id: event.pointerId, x: event.clientX, y: event.clientY, at: event.timeStamp, name: control?.matches(_RAPIER_EARLY_CONTROL) && _rapierEarlyName(control)};
}, _rapierEarlyFinger);
window.addEventListener('pointercancel', () => { _rapierEarlyActs.down = null; }, true);
window.addEventListener('pointerup', event => {
  const {down, over, rows} = _rapierEarlyActs, late = over.signal.aborted;
  if (!down || down.id !== event.pointerId) return;
  _rapierEarlyActs.down = null;
  if ((event.clientX - down.x) ** 2 + (event.clientY - down.y) ** 2 > 100 || event.timeStamp - down.at > 2000 || !(late ? down.name : _rapierEarlyAct(event))) return;
  const own = click => { if (click.isTrusted && over.signal.aborted) { click.preventDefault(); click.stopImmediatePropagation(); } };
  window.addEventListener('click', own, true); setTimeout(() => window.removeEventListener('click', own, true), 400);
  if (!late) return;
  rows.push({type: 'click', name: down.name, x: down.x, y: down.y});
  void _rapierEarlyActsPlay();
}, true);
function _rapierDropOnGone(event) {
  if (event.currentTarget.isConnected) return;
  event.preventDefault();
  _rapierEarlyActs.rows.push({type: 'drop', x: event.clientX, y: event.clientY, data: _rapierEarlyTransfer(event.dataTransfer)});
  if (_rapierEarlyActs.over.signal.aborted) void _rapierEarlyActsPlay();
}
for (const type of ['dragenter', 'dragover']) window.addEventListener(type, event => event.target.addEventListener('drop', _rapierDropOnGone), true);
const _RAPIER_STARTING = '.rapier-jxl-start,.rapier-notes-start,.rapier-draw-start,.rapier-signature-start,.rapier-diff-start,.rapier-math-start';

globalThis._rapierEarlyKeys = globalThis._rapierFirstKeys || []; globalThis._rapierFirstKeys = null;
const _rapierHoldEarlyLoader = (row, event) => {
  if (globalThis._rapierEditorKeysLive || globalThis._rapierEditorKeysOwned) return;
  const target = event.target;
  if (target && target.closest) {
    if (target.closest('input, textarea, select, dialog, [role="dialog"]')) return;
    const host = document.getElementById('editor-blocks');
    const editable = target.isContentEditable === true || target.closest('[contenteditable]');
    if (editable && !(host && (target === host || host.contains(target)))) return;
  }
  if (globalThis._rapierEarlyKeys.length >= 4000) {
    globalThis._rapierEarlyKeysOverflow = true;
    return;
  }
  event.preventDefault();
  globalThis._rapierEarlyKeys.push(row);
};
document.addEventListener('keydown', event => {
  if (!event.isTrusted || event.ctrlKey || event.metaKey || event.altKey) return;
  const key = event.key || '', code = event.keyCode || 0;
  if (code === 229 || key === 'Unidentified' || event.isComposing) return;
  const typing = key.length === 1 || key === 'Enter' || key === 'Backspace' || key === 'Delete' ||
    key === 'ArrowLeft' || key === 'ArrowRight' || key === 'ArrowUp' || key === 'ArrowDown';
  if (!typing) return;
  _rapierHoldEarlyLoader({kind: 'key', key, shiftKey: event.shiftKey === true, keyCode: code, authority: ''}, event);
}, true);
document.addEventListener('compositionend', event => {
  if (!event.isTrusted) return;
  const text = String(event.data || '');
  if (!text) return;
  _rapierHoldEarlyLoader({kind: 'text', text, authority: ''}, event);
}, true);

(async () => {
  _rapierKeepPortableTemplate();
  if (!_rapierFirstVisitEligible) _rapierRuntimeFiles?.begin(false);
  const {promise: runtimeReady, resolve: publishRuntime} = Promise.withResolvers();
  _rapierRuntimeReady = runtimeReady;
  try {
    if (globalThis.RapierBenchRoute === true || globalThis.RapierBenchSession?.active === true) {
      try { await _rapierWhenRuntime('rapier-phone-bench-runtime'); }
      catch (_) { throw new Error('The benchmark requires the full Rapier build.'); }
      for (const {name, source} of await _rapierInflateVendor('rapier-phone-bench-runtime')) _rapierExecuteVendorSource(name, source);
    }
    const benchmarkPage = globalThis.RapierBenchRoute === true && globalThis.RapierBenchSession?.active !== true;
    if (!benchmarkPage && globalThis.RapierBenchSession?.active === true) await globalThis.RapierBenchSession.startEditor?.();
    await _rapierLoadCodecs();
    if (benchmarkPage) await _rapierStartPhoneBench();
    else await _rapierStartRuntime();
    publishRuntime(true);
    void _rapierEarlyActsLetGo();
  } catch (error) {
    publishRuntime(false);
    _rapierEarlyActs.over.abort();
    try { if (typeof _rapierBootstrapRuntime !== 'undefined') _rapierBootstrapRuntime.failed = true; } catch (_) {}
    try { window.RapierPlatform?.files?.clearIntake?.(); } catch (_) {}
    _rapierBootFailureShow();
    document.body.classList.add('rapier-boot-failed');
    const detail = document.getElementById('rapier-boot-failure-detail');
    const reasons = [];
    for (let cause = error, depth = 0; cause && depth < 3; cause = cause.cause, depth++) {
      const message = String(cause.message || cause);
      if (!reasons.includes(message)) reasons.push(message);
    }
    if (detail) detail.textContent = 'The editor could not finish starting. Reload this file. Your document has not been opened or changed. Startup resource: ' + (reasons.join(': ') || 'unknown').slice(0, 240) + '.';
    void _rapierRescueStartup();
    globalThis.RapierStartupRelease?.failed();
    if (window.self !== window.top) try { window.parent.postMessage({type: 'rapier-boot-failed'}, '*'); } catch (_) {}
    console.error('[rapier] runtime could not load', error);
  }
})();

// RAPIER_PACKED_STARTUP

function _rapierUnpacker(codecs) {
  const waiting = new Map();
  let serial = 0;
  const worker = codecs.modules['shell/worker-execution.mjs'].createWorkerExecution({
    name: 'rapier-unpack',
    source: () => _rapierCodecsSource + '\n(' + _rapierPackedReader.toString() + ')().install(self, globalThis.RapierCodecs);',
    install: scope => _rapierPacked.install(scope, codecs),
  });
  const end = () => { worker.terminate(); if (_rapierUnpackShared?.waiting === waiting) _rapierUnpackShared = null; };
  worker.onmessage = ({data}) => {
    const pending = waiting.get(data.id);
    if (!pending) return;
    waiting.delete(data.id);
    if (data.error) pending.reject(new Error(pending.name, {cause: new Error(data.error)}));
    else pending.resolve(data.spans);
  };
  worker.onerror = worker.onmessageerror = event => {
    end();
    for (const pending of waiting.values()) pending.reject(new Error(pending.name, {cause: event.error || new Error(event.message)}));
    waiting.clear();
  };
  const ask = request => new Promise((resolve, reject) => {
    const id = ++serial;
    waiting.set(id, {resolve, reject, name: request.name});
    worker.postMessage({id, ...request});
  });
  return {waiting, ask, end};
}
function _rapierSayEarly() {
  const early = _rapierEarlyLanguage && document.getElementById('rapier-first-early');
  if (!early) return;
  _rapierSayOpening(early);
  let said = null;
  try { said = JSON.parse(early.getAttribute('data-rapier-said') || '{}')[_rapierEarlyLanguage]; } catch (_) {}
  if (!said) return;
  const say = text => { const known = text.trim(); return Object.hasOwn(said, known) ? text.replace(known, () => said[known]) : text; };
  const walk = document.createTreeWalker(early.content, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  for (let node; (node = walk.nextNode());) {
    if (node.nodeType === Node.TEXT_NODE) { if (!node.parentElement?.closest('style')) node.data = say(node.data); }
    else for (const name of ['aria-label', 'title', 'placeholder', 'data-tip']) if (node.hasAttribute(name)) node.setAttribute(name, say(node.getAttribute(name)));
  }
}
async function _rapierSayOpening(early) {
  const blocks = _rapierEarlyOpening ? [...early.content.querySelectorAll('[data-rapier-early]')] : [];
  if (!blocks.length || !await _rapierFirstEarlyStorage || _rapierWordsUsed) return;
  const wait = document.createElement('style');
  const show = said => {
    if (!wait.isConnected || !said && _rapierWordsUsed) return;
    wait.remove();
    if (said) return;
    _rapierWords = null; _rapierWordsLate = true;
    document.getElementById('rapier-words-style')?.remove();
    document.documentElement.lang = 'en';
    _rapierWordsWaitOver?.();
  };
  wait.textContent = 'html.rapier-first-early body:not(.rapier-first-ready) #editor-blocks>[data-rapier-early]{visibility:hidden}';
  document.head.append(wait);
  setTimeout(show, 1500);
  fetch(new URL(_rapierEarlyOpening.opening, location.href), {integrity: _rapierEarlyOpening.seal}).then(answer => answer.json()).then(rows => {
    if (wait.isConnected) blocks.forEach((block, index) => {
      const said = rows[index], picture = block.querySelector('img');
      if (!said) return;
      if (!picture) return void (block.querySelector('.block-read').innerHTML = said);
      picture.alt = said.slice(2, said.indexOf(']'));
      picture.setAttribute('data-rapier-image-source', encodeURIComponent(said));
    });
    show(true);
  }).catch(() => show());
}
function _rapierSayScreen(name, source) {
  const screen = document.getElementById('rapier-first-screen'), said = _rapierSaid(name, source);
  if (!screen || said === source) return;
  const [before, after] = [source, said].map(html => { const template = document.createElement('template'); template.innerHTML = html; return [...template.content.querySelectorAll('*:not(#editor-blocks *)')]; });
  const live = [...screen.querySelectorAll('*:not(#editor-blocks *)')];
  if (live.length !== before.length || after.length !== before.length) return;
  after.forEach((element, index) => {
    for (const {name, value} of element.attributes) if (before[index].getAttribute(name) !== value) live[index].setAttribute(name, value);
    element.childNodes.forEach((node, at) => { const old = before[index].childNodes[at], here = live[index].childNodes[at]; if (node.nodeType === Node.TEXT_NODE && old?.data !== node.data && here?.data === old?.data) here.data = node.data; });
  });
}
function _rapierReplayEarlyTap() {
  const held = _rapierEarlyTap.last, listeners = _rapierEarlyTap.listeners;
  if (!listeners) return;
  _rapierEarlyTap.over = true;
  if (listeners.pressed()) return;
  _rapierEarlyTap.over = false;
  document.removeEventListener('pointerdown', listeners.press, true);
  document.removeEventListener('pointerup', listeners.lift, true);
  document.removeEventListener('pointercancel', listeners.cancel, true);
  _rapierEarlyTap.listeners = null;
  const done = () => { window.removeEventListener('keydown', listeners.key, true); _rapierEarlyTap.last = null; _rapierQueueHeldKeys(); };
  if (!held || !_rapierEarlyTap.keys.length && performance.now() - held.at > 20000) return done();
  const replay = tries => {
    if (!held.node.isConnected) held.node = [...document.querySelectorAll('#editor-blocks .block-wrapper')].filter(node => node.textContent === held.text)
      .sort((a, b) => Math.abs(a.getBoundingClientRect().top - held.top) - Math.abs(b.getBoundingClientRect().top - held.top))[0] || held.node;
    if (tries && held.node.isConnected) {
      const box = held.node.getBoundingClientRect();
      if (document.getElementById('rapier-first-early-flow') || _rapierWordsAt(box.left + held.x, box.top + held.y) !== held.words) return requestAnimationFrame(() => replay(tries - 1));
    }
    const read = held.node.isConnected ? held.node.querySelector(':scope > .block-read') : null;
    if (!read || document.querySelector('.block-wrapper--editing')) return done();
    const box = held.node.getBoundingClientRect(), x = box.left + held.x, y = box.top + held.y;
    const at = document.elementFromPoint(x, y);
    (at && read.contains(at) ? at : read).dispatchEvent(new PointerEvent('click', {bubbles: true, cancelable: true, composed: true, view: window,
      clientX: x, clientY: y, detail: 1, pointerType: held.type, isPrimary: true}));
    _rapierTypeHeld(held.node, done, 600);
  };
  requestAnimationFrame(() => replay(30));
}
async function _rapierTypeHeld(node, done, tries) {
  const open = node.querySelector(':scope > .block-edit');
  if (!open) {
    if (tries > 0) setTimeout(_rapierTypeHeld, 50, node, done, tries - 1);
    else done();
    return;
  }
  const typed = _rapierEarlyTap.keys.splice(0);
  done();
  if (!typed.length) return;
  if (!open.contains(document.activeElement)) open.focus({preventScroll: true});
  for (const run of _rapierHeldRuns(typed)) {
    if (run === '\n') document.execCommand('insertParagraph');
    else if (typeof run === 'string') document.execCommand('insertText', false, run);
    else await _rapierLandHeldPaste(document.activeElement || open, run.data);
  }
  if (typeof _rapierFlushEarlyKeys === 'function') _rapierFlushEarlyKeys();
}
function _rapierWaterRuns() {
  return _rapierWaterAsked ||= (async () => {
    const adapter = await navigator.gpu?.requestAdapter({powerPreference: 'high-performance'});
    if (!adapter) return false;
    const info = adapter.info || {};
    const software = info.isFallbackAdapter === true || adapter.isFallbackAdapter === true ||
      /swiftshader|llvmpipe|lavapipe|softpipe|microsoft basic render|\bwarp\b/i.test([info.vendor, info.architecture, info.device, info.description].filter(Boolean).join(' '));
    return !software || globalThis.__rapierWaterSoftwareTest === true;
  })().catch(() => false);
}
function _rapierEarlyPictureHold(surface) {
  const early = {surface, held: [], down: new Set(), over: new AbortController(), lifted: null}, {held, down} = early;
  const keep = event => {
    const {type, pointerId} = event;
    if (type === 'click' ? event.target.closest('a[href]') : type !== 'pointerdown' && !down.has(pointerId)) return;
    if (type === 'pointermove' && held.length > 20000) return;
    if (type === 'pointerdown') {
      down.add(pointerId);
      try { event.target.setPointerCapture(pointerId); } catch (_) {}
    }
    const row = {type, at: event.timeStamp};
    for (const name of _RAPIER_EARLY_HELD) row[name] = event[name];
    if (type === 'click' && !event.detail) {
      const box = event.target.getBoundingClientRect();
      row.clientX = box.left + box.width / 2; row.clientY = box.top + box.height / 2;
    }
    held.push(row);
    if (type !== 'pointerup' && type !== 'pointercancel') return;
    down.delete(pointerId);
    if (!down.size) setTimeout(() => early.lifted?.(), 0);
  };
  for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'click']) surface.addEventListener(type, keep, {signal: early.over.signal});
  surface.addEventListener('contextmenu', event => { if (!event.target.closest('a[href]')) event.preventDefault(); }, {signal: early.over.signal});
  _rapierEarlyPicture = early;
}
async function _rapierEarlyPictureLeave(real) {
  const early = _rapierEarlyPicture;
  if (!early) return;
  _rapierEarlyPicture = null;
  const frame = () => new Promise(done => requestAnimationFrame(done));
  if (real) {
    await frame(); await frame();
    await Promise.allSettled(real.getAnimations({subtree: true}).filter(animation => Number.isFinite(animation.effect?.getComputedTiming().endTime)).map(animation => animation.finished));
    while (early.down.size) await new Promise(done => { early.lifted = done; });
    for (const node of early.surface.querySelectorAll('*')) if (node.scrollTop) {
      const twin = real.getElementsByClassName(node.className)[0];
      if (twin) twin.scrollTop = node.scrollTop;
    }
  }
  early.over.abort(); early.surface.remove();
  for (const style of document.querySelectorAll('style[data-rapier-early-sheet]')) style.remove();
  if (!real) return;
  const targets = new Map();
  for (const {type, at, ...init} of early.held) {
    if (type === 'pointerdown' && !targets.size) await frame();
    const target = type === 'pointerdown' || type === 'click' ? document.elementFromPoint(init.clientX, init.clientY) : targets.get(init.pointerId);
    if (!target) continue;
    if (type === 'pointerdown') targets.set(init.pointerId, target);
    const event = new PointerEvent(type, {...init, bubbles: true, cancelable: type !== 'pointercancel', composed: true, view: window});
    Object.defineProperty(event, 'timeStamp', {value: at});
    target.dispatchEvent(event);
    if (type === 'pointerup' || type === 'pointercancel') targets.delete(init.pointerId);
  }
}
async function _rapierEarlyActsLetGo() {
  for (let stood = 0, waited = 0; stood < 3 && waited < 60; waited++) {
    await new Promise(done => setTimeout(done, 1000));
    if (_rapierEarlyActs.over.signal.aborted) return;
    const ready = document.body.classList.contains('rapier-first-ready') && !document.documentElement.matches(_RAPIER_STARTING) && !_rapierEarlyActs.linked;
    stood = ready ? stood + 1 : 0;
  }
  await _rapierEarlyActsPlay();
}
async function _rapierEarlyActsPlay() {
  _rapierEarlyActs.over.abort(); _rapierEarlyUnmark();
  if (document.body.matches('.rapier-boot-failed')) return;
  if (typeof _rapierNotes !== 'undefined') await _rapierNotes?.bootOpening?.catch(() => {});
  for (const row of _rapierEarlyActs.rows.splice(0)) {
    await new Promise(done => requestAnimationFrame(done));
    const {type, name, x, y, data} = row, init = {bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y};
    if (type === 'paste') { (document.activeElement || document.body).dispatchEvent(new ClipboardEvent(type, {...init, clipboardData: data})); continue; }
    const at = document.elementsFromPoint(x, y).find(node => !node.closest('#toast-root'));
    if (type === 'drop') (at || document.body).dispatchEvent(new DragEvent(type, {...init, dataTransfer: data}));
    else {
      const same = control => control && _rapierEarlyName(control) === name;
      const control = [at?.closest(_RAPIER_EARLY_CONTROL), ...document.querySelectorAll(_RAPIER_EARLY_CONTROL)].find(node => same(node) && !node.closest('[inert]') && node.getClientRects().length);
      control?.dispatchEvent(new PointerEvent('click', {...init, view: window, detail: 1, isPrimary: true}));
    }
  }
}

function _rapierExecuteBootSource({name, source, bytes, file, integrity}, mountInterface, again = false) {
  const beside = file && new URL(file, globalThis.RAPIER_ASSET_BASE).href;
  const inline = globalThis.RAPIER_APPS_HOST === true && typeof globalThis.RAPIER_PAIRED_DOCUMENT !== 'string';
  if (beside && (_rapierWords?.places[name] || !inline))
    return globalThis.RapierViewFetch(file, integrity).then(answer => answer.text()).then(text => _rapierExecuteBootSource({name, source: text.slice(0, -_rapierScriptEnd(name).length)}, mountInterface));
  if (_rapierWords) {
    if (name === _rapierWords.view.part) _rapierExecuteVendorSource('rapier-words-view.js', _rapierWords.view.script);
    if (_rapierWords.places[name]) { source ??= new TextDecoder().decode(bytes); if (!inline) bytes = source = _rapierSaid(name, source); }
  }
  if (inline && !beside) return _rapierExecuteVendorSource(name, source, mountInterface);
  return new Promise((resolve, reject) => {
    const element = document.createElement('script');
    element._rapierExecuted = false;
    element.async = false;
    const url = beside || URL.createObjectURL(new Blob([bytes ?? source, _rapierScriptEnd(name)], {type: 'text/javascript;charset=utf-8'}));
    if (beside) { element.crossOrigin = 'anonymous'; element.integrity = integrity; }
    let thrown = null;
    const caught = event => {
      if (document.currentScript === element || event.filename === name || event.filename === url)
        thrown = event.error || new Error(event.message);
    };
    const finish = error => {
      removeEventListener('error', caught);
      element.remove();
      URL.revokeObjectURL(url);
      if (error) reject(new Error(name, {cause: error}));
      else resolve();
    };
    element._rapierMountInterface = mountInterface;
    element.onload = () => finish(element._rapierExecuted === true ? null : thrown || new Error('Runtime script did not finish'));
    element.onerror = () => {
      if (beside && !again) { removeEventListener('error', caught); element.remove(); setTimeout(() => _rapierExecuteBootSource({name, file, integrity}, mountInterface, true).then(resolve, reject), 1000); }
      else finish(thrown || new Error('Runtime script could not load'));
    };
    element.src = url;
    addEventListener('error', caught);
    try { document.head.appendChild(element); }
    catch (error) { finish(error); }
  });
}

function _rapierRevealFirstScreen() {
  const screen = document.getElementById('rapier-first-screen');
  if (screen?.dataset.rapierEarly !== undefined) {
    screen.inert = false; delete screen.dataset.rapierEarly;
    if (typeof _rapierIsolationFence === 'function') _rapierIsolationFence([screen], false);
  }
  document.body.classList.add('rapier-first-ready');
  try { performance.mark('rapier-first-ready'); } catch (_) {}
  requestAnimationFrame(() => requestAnimationFrame(() => document.getElementById('rapier-first-early-flow')?.remove()));
  if (!globalThis._rapierCanvasFirst) _rapierRuntimeFiles?.ready();
  setTimeout(() => { for (const late of _rapierLateFiles) if (late.ids.includes('rapier-jxl-worker') || globalThis.RAPIER_APPS_HOST !== true) _rapierLateArrived(late).catch(() => {}); }, 3000);
  _rapierReplayEarlyTap();
}

function _rapierStyleElements(source, anchor) {
  const boot = document.getElementById('rapier-boot-style');
  if (boot?.tagName !== 'STYLE') throw new Error('Editor style anchor is missing');
  const sheets = JSON.parse(source).map(row => {
    if (typeof row.id !== 'string' || typeof row.css !== 'string') throw new Error('Editor style record is invalid');
    const element = document.createElement('style');
    element.id = row.id;
    element.textContent = row.css;
    return element;
  });
  if (!sheets.length) return [];
  if (!document.getElementById(sheets[0].id)) (anchor || boot).after(...sheets);
  return sheets;
}

async function _rapierLoadPaintStyles(mountScreen = true, pending = null) {
  await _rapierWhenRuntime('rapier-styles-runtime');
  const styles = await (pending || _rapierInflateVendor('rapier-styles-runtime'));
  if (styles.length !== 3 || styles[0].name !== 'rapier-factory-fonts.js' || styles[1].name !== 'rapier-styles.json' ||
      styles[2].name !== 'rapier-first-screen.html')
    throw new Error('Editor interface records are invalid');
  _rapierExecuteVendorSource(styles[0].name, styles[0].source);
  const sheets = _rapierStyleElements(styles[1].source);
  if (!sheets.length) throw new Error('Editor interface records are invalid');
  if (mountScreen) {
    const screen = document.getElementById('rapier-first-screen');
    if (!screen) throw new Error('Editor first screen is missing');
    screen.innerHTML = _rapierSaid(styles[2].name, styles[2].source);
    if (_rapierWords) _rapierWords.screen = true;
  }
  const {DOCX_FONTS, SCREEN_FONT} = globalThis.RapierCodecs.modules['shell/fonts/docx-fonts.mjs'];
  const fonts = Promise.allSettled([...DOCX_FONTS, SCREEN_FONT].map(async (font, index) => {
    if (!styles[0].fonts[index]) throw new Error('Bundled font unavailable');
    const faces = [font.family, font.also].filter(Boolean).flatMap(family => (font.weights || [font.weight]).map(weight =>
      new FontFace(family, styles[0].fonts[index], {weight: String(weight), unicodeRange: font.unicodeRange, display: 'swap'})));
    for (const face of faces) document.fonts.add(face);
    return Promise.all(faces.map(face => face.load()));
  }));
  return {sheets, fonts};
}

async function _rapierShowFirstEarly(fonts) {
  const early = document.getElementById('rapier-first-early');
  if (!early) return false;
  early.remove();
  let view;
  try { view = JSON.parse(early.getAttribute('data-rapier-presentation') || ''); } catch (_) { return false; }
  if (view?.water) void _rapierWaterRuns();
  const eligible = await _rapierFirstEarlyStorage;
  await Promise.race([fonts, new Promise(resolve => setTimeout(resolve, 1500))]);
  const screen = document.getElementById('rapier-first-screen'), host = document.getElementById('editor-blocks');
  if (!eligible || _rapierFirstEarlyClosed || !screen || !host || host.firstElementChild ||
      document.body.matches('.rapier-first-ready, .rapier-boot-failed')) return false;
  if (!view?.light || !view.dark || typeof view.mark !== 'string' && typeof view.part !== 'string') return false;
  if (typeof view.gpu === 'boolean' && view.gpu !== !!navigator.gpu ||
      Array.isArray(view.viewport) && (view.viewport[0] !== innerWidth || view.viewport[1] !== innerHeight) ||
      typeof view.reach === 'number' && innerWidth > view.reach)
    return false;
  const theme = view[document.documentElement.classList.contains('rapier-boot-light') ? 'light' : 'dark'];
  const apply = (element, attributes) => {
    for (const [name, value] of Object.entries(attributes || {})) {
      if (name === 'class') element.classList.add(...String(value).split(/\s+/).filter(token => token && token !== 'rapier-first-ready'));
      else if (name !== 'lang') element.setAttribute(name, value);
    }
  };
  apply(document.documentElement, theme.root);
  apply(document.body, {class: theme.body});
  for (const [id, record] of Object.entries(view.shell || {})) {
    const element = document.getElementById(id);
    if (!element || !record) continue;
    apply(element, record.attributes);
    if (typeof record.text === 'string') element.textContent = record.text;
  }
  if (view.picture) {
    const light = document.documentElement.classList.contains('rapier-boot-light') ? 'light' : 'dark';
    const look = water => early.content.querySelector('[data-rapier-early-look~="' + light + (water ? '-water' : '') + '"]');
    const water = view.water && await Promise.race([_rapierWaterRuns(), new Promise(resolve => setTimeout(resolve, 0))]);
    const surface = look(water);
    if (!surface || _rapierFirstEarlyClosed) return false;
    if (view.water && water === undefined) {
      surface.setAttribute('data-rapier-early-unknown', '');
      void _rapierWaterRuns().then(answer => {
        surface.removeAttribute('data-rapier-early-unknown');
        if (!answer || !surface.isConnected || _rapierEarlyPicture?.down.size) return;
        const other = look(true);
        for (const {name, value} of [...other.attributes]) surface.setAttribute(name, value);
        surface.replaceChildren(...other.childNodes);
      });
    }
    for (const style of early.content.querySelectorAll('style[data-rapier-early-sheet]')) document.head.append(style);
    screen.after(surface);
    _rapierEarlyPictureHold(surface);
  } else if (view.part) {
    const themed = early.content.querySelector('[data-rapier-early-theme="' + (document.documentElement.classList.contains('rapier-boot-light') ? 'light' : 'dark') + '"]');
    const surface = themed || early.content.querySelector('[data-rapier-early-part]');
    if (!surface) return false;
    surface.removeAttribute('data-rapier-early-theme');
    for (const style of early.content.querySelectorAll('style[data-rapier-early-sheet]')) {
      style.id = style.dataset.rapierEarlySheet + '-early';
      document.head.append(style);
    }
    if (typeof view.built === 'string') surface.dataset.rapierEarlyBuilt = view.built;
    const pick = surface.querySelector('.rapier-jxl-view__pick>span');
    if (pick?.textContent === 'Choose files' && matchMedia('(hover: hover) and (pointer: fine)').matches) pick.textContent = 'Choose/drop files';
    const field = surface.querySelector('input[type="file"]');
    for (let node = field; node && node !== surface; node = node.parentElement)
      for (const sibling of node.parentElement.children) if (sibling !== node) { sibling.inert = true; sibling.dataset.rapierEarlyInert = ''; }
    if (!field) { surface.inert = true; surface.dataset.rapierEarlyInert = ''; }
    else {
      const early = new AbortController();
      surface._rapierEarlyRetire = () => early.abort();
      surface.addEventListener('dragover', event => { if (event.dataTransfer?.types.includes('Files')) event.preventDefault(); }, {signal: early.signal});
      surface.addEventListener('drop', event => { if (!event.dataTransfer?.files.length) return; event.preventDefault(); field.files = event.dataTransfer.files; }, {signal: early.signal});
    }
    screen.after(surface);
    field?.focus({preventScroll: true});
  } else {
    for (const style of early.content.querySelectorAll('style[data-rapier-early-sheet]')) {
      style.id = style.dataset.rapierEarlySheet;
      document.head.append(style);
    }
    host.append(early.content);
    host.setAttribute('data-rapier-early-source', _rapierEarlyOpening ? 'said' : view.mark);
    _rapierRetireSiteHeading();
  }
  screen.inert = true;
  screen.dataset.rapierEarly = '';
  if (!view.picture) _rapierHoldEarlyTap();
  const sheet = document.createElement('style');
  sheet.id = 'rapier-first-early-style';
  sheet.textContent = 'html.rapier-script.rapier-first-early body:not(.rapier-first-ready):not(.rapier-boot-failed) #rapier-first-screen>*{opacity:1;pointer-events:auto}' +
    'html.rapier-script.rapier-first-early body:not(.rapier-first-ready):not(.rapier-boot-failed)>#rapier-first-screen~[data-rapier-early-part]:not(#rapier-first-early){opacity:1;pointer-events:auto}';
  document.head.append(sheet);
  document.documentElement.classList.add('rapier-first-early');
  try { performance.mark('rapier-first-early'); } catch (_) {}
  return true;
}

function _rapierShowBarEarly() {
  try {
    if (_rapierFirstVisitEligible || window.self !== window.top || window.RapierHost || !/^https?:$/.test(location.protocol) ||
        !/^(?:(?:www\.)?rapier\.website|127\.0\.0\.1|localhost)$/.test(location.hostname) || location.pathname !== '/' || location.search || !/^(?:#d\/|$)/.test(location.hash) ||
        document.getElementById('rapier-document') || !['editor', null].includes(JSON.parse(localStorage.getItem('rapier:preference:notes-start')))) return;
  } catch (_) { return; }
  const screen = document.getElementById('rapier-first-screen'), sheet = document.createElement('style');
  sheet.textContent = 'html.rapier-script body:not(.rapier-first-ready):not(.rapier-boot-failed) #rapier-first-screen>.top-bar{opacity:1;pointer-events:auto;& .top-bar__left{visibility:hidden}}';
  document.head.append(sheet);
  screen.inert = true;
  screen.dataset.rapierEarly = '';
}

async function _rapierStartRuntime() {
    const unpack = (id, bytesOnly = false) => {
      const pending = (globalThis.RapierViewFiles?.[id] ? Promise.resolve() : _rapierWhenRuntime(id)).then(() => _rapierInflateVendor(id, document.getElementById(id)?.textContent, bytesOnly));
      pending.catch(() => {});
      return pending;
    };
    const stylesPending = unpack('rapier-styles-runtime');
    const platformPending = unpack('rapier-platform-runtime');
    let reloaded = null;
    try { reloaded = sessionStorage.getItem('rapier:runtime-reload'); } catch (_) {}
    const splitCanvasFirst = !reloaded && globalThis.RapierWords?.turned?.drawing !== true && !document.getElementById('rapier-document') && !window.RapierHost &&
      globalThis.RAPIER_APPS_HOST !== true && typeof globalThis.RAPIER_PAIRED_DOCUMENT !== 'string' &&
      !/^#v\/notes\/?$/.test(String(location.hash || '')) &&
      (/^#v\/(draw|watercolor|paint)\/?$/.test(String(location.hash || '')) || /^\/(draw|watercolor|paint)\/?$/.test(String(location.pathname || '')));
    let editorPending = splitCanvasFirst ? null : unpack('rapier-editor-runtime', globalThis.RAPIER_APPS_HOST !== true);
    const {sheets, fonts} = await _rapierLoadPaintStyles(true, stylesPending);
    if (_rapierWordsReady) _rapierSayEarly();
    const shown = document.getElementById('rapier-first-early')
      ? _rapierShowFirstEarly(fonts).catch(error => console.warn('[rapier] early first screen skipped', error))
      : Promise.resolve(false);
    _rapierShowBarEarly();
    if (!splitCanvasFirst) _rapierRuntimeFiles?.begin(shown);
    if (_rapierWordsReady) {
      await Promise.race([_rapierWordsReady, new Promise(done => { if (_rapierWordsLate) done(); else _rapierWordsWaitOver = done; }), (editorPending || platformPending).catch(() => {}).then(() => typeof globalThis.RAPIER_ASSET_BASE === 'string' ? null : new Promise(done => setTimeout(done, 3000)))]);
      if (!_rapierWords) { _rapierWordsLate = true; document.documentElement.lang = 'en'; }
      _rapierWordsUsed = true;
      if (_rapierWords && !_rapierWords.screen) { const markup = (await stylesPending)[2]; _rapierSayScreen(markup.name, markup.source); }
    }
    for (const {name, source} of await platformPending) _rapierExecuteVendorSource(name, source);
    if (typeof RapierKeptScreen !== 'undefined' && RapierKeptScreen) await Promise.race([RapierKeptScreen.shown, new Promise(done => setTimeout(done, 300))]);
    let canCanvasFirst = splitCanvasFirst && typeof RapierParts !== 'undefined' && RapierParts.has('drawing') &&
      RapierParts.has('canvas') && !RapierParts.sealed() && window.RapierPlatform?.environment?.native !== true &&
      !(typeof RapierPreferences !== 'undefined' && RapierPreferences.read('readOnly'));
    if (splitCanvasFirst && !canCanvasFirst) {
      editorPending = unpack('rapier-editor-runtime', globalThis.RAPIER_APPS_HOST !== true);
      _rapierRuntimeFiles?.begin(shown);
    }
    let editorTail = null;
    if (canCanvasFirst) {
      globalThis._rapierCanvasFirst = true;
      const wcPageFirst = /^\/watercolor\/?$/.test(String(location.pathname || '')) && !location.hash &&
        window.self === window.top && window.RapierPlatform?.environment?.id === 'web' &&
        !window.RapierPlatform.environment.app && RapierParts.has('watercolorpage');
      const doorPart = wcPageFirst ? 'watercolorpage' : 'drawing';
      RapierParts.warm('canvas', true);
      RapierParts.warm(doorPart, true);
      if (doorPart === 'drawing' && typeof RapierBundledPlugins !== 'undefined') RapierBundledPlugins.need('letters').catch(() => {});
      const {promise: waitKick, resolve: kickEditor} = Promise.withResolvers();
      setTimeout(kickEditor, 1200);
      globalThis._rapierEditorRestReady = _rapierRuntimeReady.then(ok => ok ? _rapierBootFactsPublished : Promise.reject(new Error('Editor runtime did not start')));
      globalThis._rapierNeedEditorRest = () => { kickEditor(); return _rapierRuntimeFiles ? _rapierRuntimeFiles.need(globalThis._rapierEditorRestReady) : globalThis._rapierEditorRestReady; };
      await Promise.all([shown, Promise.race([fonts, new Promise(resolve => setTimeout(resolve, 1500))])]);
      _rapierFirstEarlyClosed = true;
      if (await RapierParts.need('canvas').then(() => true, () => false)) {
        await RapierParts.need(doorPart).catch(() => {});
        await waitKick;
      } else canCanvasFirst = globalThis._rapierCanvasFirst = false;
      editorPending = unpack('rapier-editor-runtime', globalThis.RAPIER_APPS_HOST !== true);
      _rapierRuntimeFiles?.begin(false);
    }
    const editor = await editorPending;
    if (editor.length !== 3 || editor[0].name !== 'rapier-ui.html' || editor[1].name !== 'rapier-shared.js' || editor[2].name !== 'rapier-editor.js')
      throw new Error('Editor runtime records are invalid');
    if (canCanvasFirst) {
      const mark = '/* RAPIER_CANVAS_CORE_END */\n';
      const text = _rapierSaid(editor[2].name, editor[2].source ?? new TextDecoder('utf-8', {fatal: true}).decode(editor[2].bytes));
      const at = text.indexOf(mark);
      if (at < 0) throw new Error('Editor canvas split marker is missing');
      const tail = '"use strict";document.currentScript._rapierMountInterface();' + text.slice(at + mark.length);
      editorTail = {name: editor[2].name, source: tail, bytes: new TextEncoder().encode(tail)};
      while (typeof _rapierDrawState !== 'undefined' && _rapierDrawState?.gesture) {
        await new Promise(resolve => setTimeout(resolve, 60));
      }
    }
    for (const id of /* RAPIER_STARTUP_VENDORS */ []) _rapierStoredVendorsPending.set(id, unpack(id));
    let sharedRan = false;
    const shared = (async () => { const running = _rapierExecuteBootSource(editor[1]); if (running) await running; sharedRan = true; })();
    shared.catch(() => {});
    if (editorTail || editor[2].file || /* RAPIER_BUILTIN_PLUGINS_CARRIED */ false) {
      await shared;
      /* RAPIER_BUILTIN_PLUGINS_READY */
    }
    const template = document.createElement('template');
    template.innerHTML = _rapierSaid(editor[0].name, editor[0].source);
    const mountInterface = () => {
      if (!sharedRan) throw new Error('The shared runtime did not finish');
      if (!document.getElementById(sheets[0].id)) {
        const boot = document.getElementById('rapier-boot-style');
        if (boot) boot.after(...sheets);
      }
      const earlyToasts = document.getElementById('toast-root');
      if (earlyToasts) earlyToasts.remove();
      const deferred = template.content;
      const screen = document.getElementById('rapier-first-screen');
      const slot = document.getElementById('rapier-ui-slot');
      if (slot) slot.replaceWith(deferred);
      else if (screen) screen.after(deferred);
      else throw new Error('Editor interface slot is missing');
      if (earlyToasts?.childNodes.length) document.getElementById('toast-root')?.append(...earlyToasts.childNodes);
      if (editorTail && typeof _rapierDrawState !== 'undefined' && _rapierDrawState.open) _rapierDrawToastHome(true);
    };
    if (editorTail) {
      globalThis._rapierCanvasFirst = false;
      await _rapierExecuteBootSource(editorTail, mountInterface);
      _rapierIsolationJoin([...document.body.children]);
      _rapierRuntimeFiles?.ready();
    } else {
      await Promise.race([fonts, new Promise(resolve => setTimeout(resolve, 1500))]);
      _rapierFirstEarlyClosed = true;
      await Promise.all([shared, _rapierExecuteBootSource(editor[2], mountInterface)]);
    }
    if (globalThis.RAPIER_APPS_HOST === true || typeof globalThis.RAPIER_PAIRED_DOCUMENT === 'string') {
      await RapierParts.need('agent');
    }
    if (globalThis.RAPIER_APPS_HOST === true) {
      for (const span of await _rapierInflateVendor('rapier-apps-runtime')) await _rapierExecuteBootSource(span);
    }
    window.dispatchEvent(new Event('rapier:runtime-loaded'));
}

async function _rapierStartPhoneBench() {
  const {fonts} = await _rapierLoadPaintStyles(false);
  await fonts;
  await globalThis.RapierPhoneBenchController.startPage();
}

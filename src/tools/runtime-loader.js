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
        const fonts = data.name === 'rapier-styles-runtime'
          ? codecs.modules['shell/fonts/docx-fonts.mjs'].DOCX_FONTS.map(font => { try { return font.read(); } catch (_) { return null; } }) : [];
        if (fonts.length) spans[0].fonts = fonts;
        scope.postMessage({id: data.id, spans}, [...new Set([...spans.map(span => span.bytes.buffer), ...fonts.filter(Boolean).map(bytes => bytes.buffer)])]);
      } catch (error) {
        scope.postMessage({id: data.id, error: error.cause?.message || error.message});
      }
    };
  }
  return {inflate, encodeBase124, decodeBase124, install};
}
const _rapierPacked = _rapierPackedReader();
const _rapierBase124 = _rapierPacked;
let _rapierRuntimeReady, _rapierCodecsReady, _rapierCodecsSource;
let _rapierUnpackWorker = null, _rapierUnpackSerial = 0, _rapierUnpackIdle = 0;
const _rapierUnpackRequests = new Map();
const _rapierStoredVendorsPending = new Map();
const _rapierRuntimeFiles = (() => {
  const metas = [...document.querySelectorAll('meta[name="rapier-runtime-file"]')];
  if (!metas.length) return null;
  for (const meta of metas) meta.remove();
  const parsed = document.readyState === 'loading' ? new Promise(done => document.addEventListener('DOMContentLoaded', done, {once: true})) : null;
  let begin;
  const begun = new Promise(done => { begin = after => Promise.resolve(after).catch(() => {}).then(shown => shown && new Promise(painted => {
    const shownAt = performance.now();
    let observer = null;
    const go = () => { observer?.disconnect(); painted(); };
    try {
      observer = new PerformanceObserver(list => { if (list.getEntries().some(entry => entry.startTime >= shownAt)) go(); });
      observer.observe({type: 'largest-contentful-paint', buffered: true});
    } catch (_) { requestAnimationFrame(() => requestAnimationFrame(go)); }
    setTimeout(go, 500);
  })).then(done); });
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
  const read = (file, ids) => async text => {
    const element = /<script type="(application\/rapier-runtime|application\/rapier-jxl-worker|text\/rapier-vendor)" id="([a-z-]+)">([^<]*)<\/script>\n/y, elements = [];
    while (element.lastIndex < text.length) {
      const match = element.exec(text);
      if (!match || match[2] !== ids[elements.length]) throw new Error(file, {cause: new Error('Packed resource is invalid')});
      const script = document.createElement('script');
      script.type = match[1]; script.id = match[2]; script.textContent = match[3];
      elements.push(script);
    }
    if (elements.length !== ids.length) throw new Error(file, {cause: new Error('Packed resource is incomplete')});
    await parsed;
    const descriptor = document.querySelector('body > script[type="application/speedracer-app+json"]');
    if (descriptor) descriptor.before(...elements); else document.body.append(...elements);
  };
  let ready, ask;
  const rest = new Promise(go => { ask = go; ready = () => setTimeout(go, 10000); });
  let after = begun;
  const files = metas.map((meta, index) => {
    const [file, integrity, ...ids] = meta.content.split(' ');
    const get = () => fetch(file, {integrity, ...(index ? {priority: 'low'} : {})}).then(response => {
      if (!response.ok) throw new Error(file, {cause: new Error('Packed resource is missing')});
      return response.text();
    }).then(read(file, ids));
    const retried = () => get().catch(() => new Promise(again => setTimeout(again, 1000)).then(get));
    const arrived = after.then(() => index ? rest.then(retried) : retried().catch(reload(file)));
    arrived.catch(() => {});
    after = arrived;
    return {ids, arrived};
  });
  files[0].arrived.then(() => { try { sessionStorage.removeItem(RELOADED); } catch (_) {} }, () => {});
  return {files, begin, ready, ask};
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

async function _rapierInflateVendor(id, text, bytesOnly = false) {
  if (text === undefined) {
    const pending = !bytesOnly && _rapierStoredVendorsPending.get(id);
    if (pending) { _rapierStoredVendorsPending.delete(id); return pending; }
    text = document.getElementById(id)?.textContent;
  }
  const codecs = await _rapierLoadCodecs();
  clearTimeout(_rapierUnpackIdle);
  if (!_rapierUnpackWorker) {
    const worker = _rapierUnpackWorker = codecs.modules['shell/worker-execution.mjs'].createWorkerExecution({
      name: 'rapier-unpack',
      source: () => _rapierCodecsSource + '\n(' + _rapierPackedReader.toString() + ')().install(self, globalThis.RapierCodecs);',
      install: scope => _rapierPacked.install(scope, codecs),
    });
    worker.onmessage = ({data}) => {
      const pending = _rapierUnpackRequests.get(data.id);
      if (!pending) return;
      _rapierUnpackRequests.delete(data.id);
      if (data.error) pending.reject(new Error(pending.name, {cause: new Error(data.error)}));
      else pending.resolve(data.spans);
      if (!_rapierUnpackRequests.size) _rapierUnpackIdle = setTimeout(() => {
        worker.terminate(); if (_rapierUnpackWorker === worker) _rapierUnpackWorker = null;
      }, 30000);
    };
    worker.onerror = worker.onmessageerror = event => {
      worker.terminate(); if (_rapierUnpackWorker === worker) _rapierUnpackWorker = null;
      for (const pending of _rapierUnpackRequests.values()) pending.reject(new Error(pending.name, {cause: event.error || new Error(event.message)}));
      _rapierUnpackRequests.clear();
    };
  }
  const worker = _rapierUnpackWorker, request = ++_rapierUnpackSerial;
  const spans = await new Promise((resolve, reject) => {
    _rapierUnpackRequests.set(request, {resolve, reject, name: id});
    try { worker.postMessage({id: request, name: id, text, bytesOnly}); }
    catch (error) { _rapierUnpackRequests.delete(request); reject(error); }
  });
  if (id === 'rapier-jxl-worker' && spans.some(row => row.source?.startsWith('/* RAPIER_SHARED_WORKER_SOURCE */\n'))) {
    if (!globalThis.RapierAndroidWorkerSources) throw new Error('Missing bundled JPEG worker reader');
    return globalThis.RapierAndroidWorkerSources(spans);
  }
  return spans;
}

function _rapierExecuteVendorSource(name, source, mountInterface) {
  const element = document.createElement('script');
  element._rapierExecuted = false;
  if (mountInterface) element._rapierMountInterface = mountInterface;
  element.textContent = source + '\n;document.currentScript._rapierExecuted = true;\n//# sourceURL=' + name;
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
  const mounted = document.querySelectorAll('#editor-blocks h1, .rapier-draw-hint h1');
  if (!mounted.length) return true;
  if (mounted.length === 1) for (const node of document.querySelectorAll('#rapier-seo > h1:not(.rapier-page-id), #rapier-seo > article')) node.remove();
  return false;
}
(function _rapierWatchSiteHeading() {
  if (!_rapierRetireSiteHeading()) return;
  const addsHeading = records => records.some(record => Array.prototype.some.call(record.addedNodes, node =>
    node.nodeType === 1 && (node.localName === 'h1' || !!node.querySelector('h1'))));
  const observer = new MutationObserver(records => { if (addsHeading(records) && !_rapierRetireSiteHeading()) observer.disconnect(); });
  observer.observe(document.documentElement, {childList: true, subtree: true});
})();

const _rapierEarlyTap = {last: null, listeners: null};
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
    if (moved <= 100 && event.timeStamp - down.at < 2000)
      _rapierEarlyTap.last = {x: event.clientX, y: event.clientY, type: event.pointerType || 'touch', at: performance.now(), top: host()?.scrollTop || 0, page: scrollY};
    else _rapierEarlyTap.last = null;
    down = null;
  };
  const cancel = () => { down = null; _rapierEarlyTap.last = null; };
  document.addEventListener('pointerdown', press, true);
  document.addEventListener('pointerup', lift, true);
  document.addEventListener('pointercancel', cancel, true);
  _rapierEarlyTap.listeners = {press, lift, cancel};
}

function _rapierReplayEarlyTap() {
  const held = _rapierEarlyTap.last, listeners = _rapierEarlyTap.listeners;
  if (!listeners) return;
  document.removeEventListener('pointerdown', listeners.press, true);
  document.removeEventListener('pointerup', listeners.lift, true);
  document.removeEventListener('pointercancel', listeners.cancel, true);
  _rapierEarlyTap.last = _rapierEarlyTap.listeners = null;
  if (!held || performance.now() - held.at > 20000) return;
  requestAnimationFrame(() => {
    const host = document.getElementById('editor-blocks');
    if (!host || host.scrollTop !== held.top || scrollY !== held.page || document.querySelector('.block-wrapper--editing')) return;
    const target = document.elementFromPoint(held.x, held.y);
    if (!target?.closest('#editor-blocks .block-read')) return;
    target.dispatchEvent(new PointerEvent('click', {bubbles: true, cancelable: true, composed: true, view: window,
      clientX: held.x, clientY: held.y, detail: 1, pointerType: held.type, isPrimary: true}));
  });
}
if (window.self !== window.top) _rapierHoldEarlyTap();

const _rapierFirstPaintEligible = (() => {
  try {
    if (globalThis.RapierBenchRoute === true || globalThis.RAPIER_APPS_HOST === true || window.RapierHost || window.self !== window.top) return false;
    if (!/^https?:$/.test(location.protocol) || !/^(?:(?:www\.)?rapier\.website|127\.0\.0\.1|localhost)$/.test(location.hostname)) return false;
    if (location.search || location.hash || navigator.serviceWorker?.controller) return false;
    return localStorage.length === 0 && sessionStorage.length === 0;
  } catch (_) { return false; }
})();

const _rapierFirstEarlyStorage = (async () => {
  if (!_rapierFirstPaintEligible || typeof indexedDB?.databases !== 'function') return false;
  return (await indexedDB.databases()).every(row => row.name === 'rapier:cache');
})().catch(() => false);
let _rapierFirstEarlyClosed = false;

let _rapierWaterAsked = null;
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

let _rapierEarlyPicture = null;
const _RAPIER_EARLY_HELD = ['clientX', 'clientY', 'screenX', 'screenY', 'button', 'buttons', 'detail', 'pointerId', 'pointerType', 'isPrimary',
  'pressure', 'tiltX', 'tiltY', 'twist', 'width', 'height', 'shiftKey', 'ctrlKey', 'altKey', 'metaKey'];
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

globalThis._rapierEarlyKeys = [];
const _rapierHoldEarlyLoader = (row, event) => {
  if (globalThis._rapierEditorKeysLive || globalThis._rapierEditorKeysOwned) return;
  const target = event.target;
  if (target && target.closest) {
    if (target.closest('input, textarea, select, [role="dialog"]')) return;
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
  if (!_rapierFirstPaintEligible) _rapierRuntimeFiles?.begin(false);
  let publishRuntime;
  _rapierRuntimeReady = new Promise(resolve => { publishRuntime = resolve; });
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
  } catch (error) {
    publishRuntime(false);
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

function _rapierExecuteBootSource({name, source, bytes}, mountInterface) {
  if (globalThis.RAPIER_APPS_HOST === true) return _rapierExecuteVendorSource(name, source, mountInterface);
  return new Promise((resolve, reject) => {
    const element = document.createElement('script');
    element._rapierExecuted = false;
    const url = URL.createObjectURL(new Blob([bytes, '\n;document.currentScript._rapierExecuted = true;\n//# sourceURL=' + name], {type: 'text/javascript;charset=utf-8'}));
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
    element.onerror = () => finish(thrown || new Error('Runtime script could not load'));
    element.src = url;
    addEventListener('error', caught);
    try { document.head.appendChild(element); }
    catch (error) { finish(error); }
  });
}

function _rapierRevealFirstScreen() {
  const screen = document.getElementById('rapier-first-screen');
  if (screen?.dataset.rapierEarly !== undefined) { screen.inert = false; delete screen.dataset.rapierEarly; }
  document.body.classList.add('rapier-first-ready');
  try { performance.mark('rapier-first-ready'); } catch (_) {}
  _rapierRuntimeFiles?.ready();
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
    screen.innerHTML = styles[2].source;
  }
  const fonts = Promise.allSettled(globalThis.RapierCodecs.modules['shell/fonts/docx-fonts.mjs'].DOCX_FONTS.map(async (font, index) => {
    if (!styles[0].fonts[index]) throw new Error('Bundled font unavailable');
    const face = new FontFace(font.family, styles[0].fonts[index], {weight: String(font.weight), display: 'swap'});
    document.fonts.add(face);
    return face.load();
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
    return _rapierShowFirstPaint(fonts);
  const theme = view[document.documentElement.classList.contains('rapier-boot-light') ? 'light' : 'dark'];
  const apply = (element, attributes) => {
    for (const [name, value] of Object.entries(attributes || {})) {
      if (name === 'class') element.classList.add(...String(value).split(/\s+/).filter(token => token && token !== 'rapier-first-ready'));
      else element.setAttribute(name, value);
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
    host.setAttribute('data-rapier-early-source', view.mark);
    _rapierRetireSiteHeading();
  }
  screen.inert = true;
  screen.dataset.rapierEarly = '';
  if (!view.picture) _rapierHoldEarlyTap();
  const sheet = document.createElement('style');
  sheet.id = 'rapier-first-early-style';
  sheet.textContent = 'html.rapier-script.rapier-first-early body:not(.rapier-first-ready):not(.rapier-boot-failed) #rapier-first-screen>*{opacity:1}' +
    'html.rapier-script.rapier-first-early body:not(.rapier-first-ready):not(.rapier-boot-failed)>#rapier-first-screen~[data-rapier-early-part]:not(#rapier-first-early){opacity:1;pointer-events:auto}';
  document.head.append(sheet);
  document.documentElement.classList.add('rapier-first-early');
  try { performance.mark('rapier-first-early'); } catch (_) {}
  return true;
}

async function _rapierShowFirstPaint(fonts) {
  if (!_rapierFirstPaintEligible || !document.getElementById('rapier-first-paint-runtime')) return;
  const records = await _rapierInflateVendor('rapier-first-paint-runtime');
  if (records.length !== 1 || records[0].name !== 'rapier-first-paint.json') throw new Error('Site pictures are invalid');
  const pictures = JSON.parse(records[0].source);
  const path = location.pathname === '/rapier.html' ? '/' : location.pathname.replace(/(.)\/+$/, '$1');
  const coarse = matchMedia('(pointer: coarse)').matches, width = innerWidth;
  const view = pictures.paths?.[path]?.find(row => row.coarse === coarse && row.widths.includes(width));
  if (!view) return;
  await Promise.race([fonts, new Promise(resolve => setTimeout(resolve, 1500))]);
  const finished = () => document.body.matches('.rapier-first-ready, .rapier-boot-failed');
  if (finished() || innerWidth !== width) return;
  const light = document.documentElement.classList.contains('rapier-boot-light');
  const theme = view[light ? 'light' : 'dark'];
  const swap = selector => selector.replace(/(^|[\s>+~,(])(html|body|:root)(?=$|[\s>+~,.#:[)])/g,
    (_, before, name) => before + (name === ':root' ? '.rapier-paint-root' : 'div:where(.rapier-paint-' + (name === 'body' ? 'body' : 'root') + ')'));
  const sheet = new CSSStyleSheet();
  sheet.replaceSync([...[...document.querySelectorAll('style')].map(style => style.textContent), ...pictures.css || []].join('\n'));
  const walk = rules => {
    for (const rule of rules) {
      if (rule.selectorText !== undefined) rule.selectorText = swap(rule.selectorText);
      if (rule.cssRules) walk(rule.cssRules);
    }
  };
  walk(sheet.cssRules);
  const agent = new CSSStyleSheet();
  agent.replaceSync(':where(.rapier-paint-root){display:block;position:absolute;inset:0;overflow:hidden}:where(.rapier-paint-body){display:block;margin:8px}');
  const host = document.createElement('div');
  host.setAttribute('aria-hidden', 'true');
  host.inert = true;
  host.style.cssText = 'all:initial;position:fixed;inset:0;z-index:150;opacity:1;pointer-events:none;overflow:hidden;contain:strict';
  const shadow = host.attachShadow({mode: 'closed'});
  shadow.adoptedStyleSheets = [agent, sheet];
  const root = document.createElement('div'), body = document.createElement('div');
  for (const [name, value] of theme.root) root.setAttribute(name, value);
  root.className = 'rapier-paint-root ' + root.className;
  body.className = 'rapier-paint-body ' + theme.body;
  const version = document.querySelector('meta[name="rapier-version"]')?.content || '';
  body.innerHTML = pictures.version ? view.html.replaceAll(pictures.version, version) : view.html;
  root.append(body);
  shadow.append(root);
  if (finished() || innerWidth !== width) return;
  const leave = () => { watch.disconnect(); removeEventListener('resize', leave); host.remove(); };
  const watch = new MutationObserver(() => { if (finished()) leave(); });
  watch.observe(document.body, {attributes: true, attributeFilter: ['class']});
  addEventListener('resize', leave);
  document.body.append(host);
  try { performance.mark('rapier-first-paint'); } catch (_) {}
  return true;
}

async function _rapierStartRuntime() {
    const unpack = (id, bytesOnly = false) => {
      const pending = _rapierWhenRuntime(id).then(() => _rapierInflateVendor(id, document.getElementById(id)?.textContent, bytesOnly));
      pending.catch(() => {});
      return pending;
    };
    const stylesPending = unpack('rapier-styles-runtime');
    const platformPending = unpack('rapier-platform-runtime');
    const editorPending = unpack('rapier-editor-runtime', globalThis.RAPIER_APPS_HOST !== true);
    const {sheets, fonts} = await _rapierLoadPaintStyles(true, stylesPending);
    const shown = document.getElementById('rapier-first-early')
      ? _rapierShowFirstEarly(fonts).catch(error => console.warn('[rapier] early first screen skipped', error))
      : _rapierShowFirstPaint(fonts).catch(error => console.warn('[rapier] first picture skipped', error));
    _rapierRuntimeFiles?.begin(shown);
    for (const {name, source} of await platformPending) _rapierExecuteVendorSource(name, source);
    const editor = await editorPending;
    if (editor.length !== 3 || editor[0].name !== 'rapier-ui.html' || editor[1].name !== 'rapier-shared.js' || editor[2].name !== 'rapier-editor.js')
      throw new Error('Editor runtime records are invalid');
    for (const id of /* RAPIER_STARTUP_VENDORS */ []) _rapierStoredVendorsPending.set(id, unpack(id));
    await _rapierExecuteBootSource(editor[1]);
    /* RAPIER_BUILTIN_PLUGINS_READY */
    const template = document.createElement('template');
    template.innerHTML = editor[0].source;
    const mountInterface = () => {
      if (!document.getElementById(sheets[0].id)) {
        const boot = document.getElementById('rapier-boot-style');
        if (boot) boot.after(...sheets);
      }
      const deferred = template.content;
      const screen = document.getElementById('rapier-first-screen');
      const slot = document.getElementById('rapier-ui-slot');
      if (slot) slot.replaceWith(deferred);
      else if (screen) screen.after(deferred);
      else throw new Error('Editor interface slot is missing');
    };
    await Promise.race([fonts, new Promise(resolve => setTimeout(resolve, 1500))]);
    _rapierFirstEarlyClosed = true;
    await _rapierExecuteBootSource(editor[2], mountInterface);
    if (globalThis.RAPIER_APPS_HOST === true || typeof globalThis.RAPIER_PAIRED_DOCUMENT === 'string') {
      await RapierParts.need('agent');
    }
    if (globalThis.RAPIER_APPS_HOST === true) {
      await _rapierWhenRuntime('rapier-apps-runtime');
      for (const span of await _rapierInflateVendor('rapier-apps-runtime')) await _rapierExecuteBootSource(span);
    }
    window.dispatchEvent(new Event('rapier:runtime-loaded'));
}

async function _rapierStartPhoneBench() {
  const {fonts} = await _rapierLoadPaintStyles(false);
  await fonts;
  await globalThis.RapierPhoneBenchController.startPage();
}

// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import vm from 'node:vm';
import {gzipSync} from 'node:zlib';
import {webcrypto} from 'node:crypto';
import {encodeBase124, decodeBase124} from './base124.mjs';
import {decodeTextPack} from './text-pack.mjs';
import {packedHeader} from './packed-header.mjs';
import * as RapierPreferenceDefinitions from '../shell/preferences.mjs';
import * as RapierPersonal from '../notes/personal.mjs';
import acorn from '../agent/vendor/acorn.mjs';

const source = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const loader = () => source('tools/runtime-loader.js').replace('/* RAPIER_PACKED_READER */', () =>
  ['tools/base124.mjs', 'tools/text-pack.mjs', 'tools/packed-header.mjs'].map(path => source(path).replace(/^export /gm, '')).join('\n'));
function realm({route = false, opaque = true} = {}) {
  const violations = [], listeners = new Map(), resources = new Map();
  const forbidden = name => { violations.push(name); throw new Error('Forbidden benchmark boundary: ' + name); };
  const element = () => ({style: {}, dataset: {}, classList: {add() {}, remove() {}, toggle() {}, contains() { return false; }},
    setAttribute() {}, getAttribute() { return null; }, removeAttribute() {}, append() {}, after() {}, remove() {},
    querySelector() { return null; }, querySelectorAll() { return []; }, addEventListener() {}, removeEventListener() {}});
  const document = {...element(), documentElement: element(), body: element(), head: element(),
    readyState: 'complete', createElement: element, getElementById: id => resources.get(id) || null, hidden: false};
  const win = {document, RapierPreferenceDefinitions, RapierPersonal,
    RapierBenchRoute: route, RapierBenchSession: route ? undefined : {active: true, capture: {clipboard: null, saved: null}},
    origin: opaque ? 'null' : 'https://rapier.invalid',
    location: new URL(route ? 'https://rapier.invalid/bench' : 'about:srcdoc'),
    navigator: {userAgent: 'benchmark custody', platform: 'Linux', language: 'en', languages: ['en'], clipboard: {},
      get serviceWorker() { return forbidden('serviceWorker'); }, storage: {getDirectory: () => forbidden('OPFS')}},
    addEventListener(type, fn) { (listeners.get(type) || listeners.set(type, []).get(type)).push(fn); },
    removeEventListener() {}, dispatchEvent(event) { for (const fn of listeners.get(event.type) || []) fn(event); },
    matchMedia: () => ({matches: false, addEventListener() {}, addListener() {}}),
    history: {replaceState() {}, pushState() {}, state: null}, screen: {width: 390, height: 844},
    devicePixelRatio: 1, innerWidth: 390, innerHeight: 844, scrollTo() {}, getComputedStyle: () => ({}),
    setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask,
    MutationObserver: class { observe() {} disconnect() {} takeRecords() { return []; } },
    requestAnimationFrame: fn => setTimeout(fn, 0), cancelAnimationFrame: clearTimeout,
    console, Event, CustomEvent, TextEncoder, TextDecoder, Blob, Response, URL, URLSearchParams, AbortController,
    DOMException, Uint8Array, ArrayBuffer, DataView, DecompressionStream, structuredClone, crypto: webcrypto, performance,
    btoa, atob, fetch: () => forbidden('fetch'), showToast: () => forbidden('personal failure'),
    _rapierBase124: {decodeBase124}, decodeTextPack, packedHeader};
  for (const name of ['localStorage', 'sessionStorage', 'indexedDB', 'caches'])
    Object.defineProperty(win, name, {get: () => forbidden(name)});
  win.window = win; win.self = win; win.globalThis = win;
  win.top = route ? win : {}; win.parent = win.top;
  const context = vm.createContext(win);
  document.head.appendChild = node => {
    document.currentScript = node;
    try { vm.runInContext(node.textContent, context); }
    finally { document.currentScript = null; }
    return node;
  };
  return {context, win, violations, resources};
}

export async function checkPhoneBenchIsolation() {
  const build = source('tools/build.mjs');
  const theme = acorn.parse(build, {ecmaVersion: 'latest', sourceType: 'module'}).body
    .flatMap(node => node.declarations || []).find(node => node.id.name === 'bootTheme').init;
  const themeMarkup = vm.runInNewContext(build.slice(theme.start, theme.end));
  const themeScript = /<script[^>]*>([\s\S]*?)<\/script>/.exec(themeMarkup)[1];
  for (const [url, marked] of [['https://rapier.invalid/bench', false], ['file:///saved-any-name.html', true]]) {
    const early = realm({route: true});
    early.win.RapierBenchRoute = false;
    early.win.location = new URL(url);
    early.win.document.querySelector = () => marked ? {} : null;
    vm.runInContext(themeScript, early.context);
    assert.equal(early.win.RapierBenchRoute, true);
    assert.deepEqual(early.violations, []);
  }
  const child = realm();
  vm.runInContext(source('shell/platform.js'), child.context);
  const platform = child.win.RapierPlatform, session = child.win.RapierBenchSession;
  assert.equal(platform.recovery.ownsStore, true);
  assert.equal(platform.recovery.ownsWriterBoundary, true);
  assert.equal(platform.environment.allowsBrowserIntake, false);
  assert.equal(platform.environment.allowsBrowserDownloadFallback, false);
  vm.runInContext('RapierPreferences.write("theme", "light")', child.context);
  assert.equal(vm.runInContext('RapierPreferences.read("theme")', child.context), 'light');
  vm.runInContext(source('editor/personal-store.js'), child.context);
  vm.runInContext(source('editor/personal.js'), child.context);
  await vm.runInContext('_rapierPersonal.ready', child.context);
  await vm.runInContext('_rapierPersonal.set("drawing/paintBrush", "benchmark")', child.context);
  assert.equal(vm.runInContext('_rapierPersonal.values("drawing/").paintBrush', child.context), 'benchmark');

  const text = '\uFEFF# Generated fixture\r\nCafé 👩🏽‍🎨\r\n';
  const blob = new Blob([text], {type: 'text/markdown'});
  const receipt = await platform.files.saveAs(blob, 'fixture.md', {});
  assert.equal(receipt.confirmed && receipt.verified, true);
  assert.deepEqual(new Uint8Array(await session.capture.saved.blob.arrayBuffer()), new Uint8Array(await blob.arrayBuffer()));
  const clipboard = {text, html: '<p>Generated fixture</p>'};
  await platform.host.clipboardWrite(clipboard);
  assert.deepEqual(session.capture.clipboard, clipboard);
  const recovery = {canonicalText: text, generation: 1, undo: {records: []}};
  await platform.recovery.persist(recovery);
  assert.deepEqual(session.recovery, recovery);
  await platform.recovery.clear();
  assert.equal(session.recovery, null);

  const abort = new AbortController(); session.signal = abort.signal;
  let continueWrite;
  const beforeWrite = new Promise(resolve => { continueWrite = resolve; });
  const pending = platform.files.saveAs(new Blob(['late']), 'late.md', {beforeWrite});
  abort.abort(); continueWrite();
  await assert.rejects(pending, error => error.name === 'AbortError');
  assert.equal(session.capture.saved.filename, 'fixture.md');
  assert.deepEqual(child.violations, []);

  const shared = realm({opaque: false});
  assert.throws(() => vm.runInContext(source('shell/platform.js'), shared.context));
  assert.deepEqual(shared.violations, []);

  const page = realm({route: true});
  vm.runInContext(source('tools/startup-release.js').replace('__RAPIER_PWA_ENABLED__', 'true'), page.context);
  vm.runInContext(source('tools/startup-rescue.js'), page.context);
  await vm.runInContext('_rapierRescueStartup()', page.context);
  const controller = 'globalThis.benchmarkFixtureLoaded=true;globalThis.RapierPhoneBenchController = {async startPage(){globalThis.benchmarkStarted=true;}};';
  const bytes = Buffer.from(controller);
  page.resources.set('rapier-phone-bench-runtime', {tagName: 'SCRIPT',
    textContent: '/* RAPIER_VENDOR_GROUP bytes=' + bytes.length + ' stored=gzip+base124 */\n' +
      encodeBase124(gzipSync(bytes)) + '\n/* RAPIER_VENDOR_GROUP_END */\n' +
      '/* RAPIER_VENDOR_SPAN benchmark-controller.js offset=0 bytes=' + bytes.length + ' */\n/* RAPIER_VENDOR_SPANS_END */\n'});
  page.resources.set('rapier-boot-style', {tagName: 'STYLE', after() {}});
  for (const [id, spans] of [
    ['rapier-codec-runtime', [['rapier-codecs.js', 'globalThis.RapierCodecs={decodeBrotli(){},crc32(){},modules:{"shell/worker-execution.mjs":(function(){' +
      source('shell/worker-execution.mjs').replace(/^export /gm, '') + '\nreturn {workerStartupRefused, yieldWork, createWorkerExecution};})(),"shell/fonts/docx-fonts.mjs":{DOCX_FONTS:[]}}};']]],
    ['rapier-styles-runtime', [
      ['rapier-factory-fonts.js', 'globalThis.RapierDocxFonts={DOCX_FONTS:[]};'],
      ['rapier-styles.json', JSON.stringify([{id: 'rapier-font-style', css: ''}])],
      ['rapier-first-screen.html', '<div id="editor-blocks"></div>'],
    ]],
  ]) {
    const bytes = Buffer.from(spans.map(([, text]) => text).join(''));
    let offset = 0;
    page.resources.set(id, {tagName: 'SCRIPT',
      textContent: '/* RAPIER_VENDOR_GROUP bytes=' + bytes.length + ' stored=gzip+base124 */\n' +
        encodeBase124(gzipSync(bytes)) + '\n/* RAPIER_VENDOR_GROUP_END */\n' + spans.map(([name, text]) => {
          const size = Buffer.byteLength(text), marker = '/* RAPIER_VENDOR_SPAN ' + name + ' offset=' + offset + ' bytes=' + size + ' */\n';
          offset += size; return marker;
        }).join('') + '/* RAPIER_VENDOR_SPANS_END */\n'});
  }
  vm.runInContext(loader(), page.context);
  assert.equal(await vm.runInContext('_rapierRuntimeReady', page.context), true);
  assert.equal(page.win.benchmarkStarted, true);
  assert.equal(page.win.RapierPlatform, undefined);
  assert.deepEqual(page.violations, []);

  const starting = realm();
  starting.resources.set('rapier-phone-bench-runtime', page.resources.get('rapier-phone-bench-runtime'));
  starting.resources.set('rapier-codec-runtime', page.resources.get('rapier-codec-runtime'));
  let fixtureReadyAtStart = false, platformReachedAfterStart = false;
  starting.win.RapierBenchSession.startEditor = () => { fixtureReadyAtStart = starting.win.benchmarkFixtureLoaded === true; };
  const resource = starting.win.document.getElementById;
  starting.win.document.getElementById = id => {
    if (id === 'rapier-platform-runtime') platformReachedAfterStart = fixtureReadyAtStart;
    return resource(id);
  };
  starting.win.console = {...console, error() {}};
  vm.runInContext(source('tools/startup-rescue.js'), starting.context);
  vm.runInContext(loader(), starting.context);
  assert.equal(await vm.runInContext('_rapierRuntimeReady', starting.context), false);
  assert.equal(fixtureReadyAtStart && platformReachedAfterStart, true);
  assert.deepEqual(starting.violations, []);
  return {transientCapture: true, stoppedCaptureRefused: true, sharedOriginRefused: true,
    startupStorageUntouched: true, fixtureUnpackOutsideEditorStart: true};
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url)
  console.log(JSON.stringify(await checkPhoneBenchIsolation()));

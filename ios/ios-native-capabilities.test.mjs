import assert from 'node:assert/strict';
import { Buffer as NodeBuffer, File as BufferFile } from 'node:buffer';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { adaptOpusHtmlForScheme, OPUS_IOS_ORIGIN } from './stage-opus.mjs';

const FileCtor = globalThis.File || BufferFile;
const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..', '..');
const opusHtmlPath = path.join(repoRoot, 'apps', 'opus-converter', 'Opus.html');

function extractScriptBlock(htmlText, id) {
  const match = new RegExp(`<script\\b[^>]*\\bid="${id}"[^>]*>([\\s\\S]*?)<\\/script>`).exec(htmlText);
  assert.ok(match, `Missing <script id="${id}">`);
  return match[1];
}

function mountIosPage(rawHtmlText, { inspectStub = null } = {}) {
  const htmlText = adaptOpusHtmlForScheme(rawHtmlText);
  const makeEl = id => {
    const listeners = new Map();
    const classes = new Set();
    const formatOpts = id === 'output-format'
      ? ['opus', 'mp3', 'wav', 'flac', 'm4a'].map(v => ({ value: v, textContent: v, disabled: false, dataset: {} }))
      : [];
    return {
      id,
      value: id === 'output-format' ? 'opus' : '',
      options: formatOpts,
      children: [],
      textContent: '',
      innerHTML: '',
      hidden: false,
      disabled: false,
      checked: false,
      dataset: {},
      style: { transform: '', setProperty() {}, removeProperty() {} },
      classList: {
        add: (...n) => n.forEach(x => classes.add(x)),
        remove: (...n) => n.forEach(x => classes.delete(x)),
        toggle: (n, force) => {
          const next = force === undefined ? !classes.has(n) : !!force;
          if (next) classes.add(n); else classes.delete(n);
          return next;
        },
        contains: n => classes.has(n),
      },
      attributes: new Map(),
      setAttribute(k, v) { this.attributes.set(k, String(v)); },
      getAttribute(k) { return this.attributes.get(k) ?? null; },
      removeAttribute(k) { this.attributes.delete(k); },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener() {},
      dispatchEvent(ev) {
        for (const fn of listeners.get(ev.type) || []) fn(ev);
      },
      querySelector: () => makeEl('sub'),
      querySelectorAll: () => [],
      closest: () => null,
      getClientRects: () => [{ width: 100, height: 40 }],
      add(opt) { this.options.push(opt); },
      appendChild(c) { this.children.push(c); return c; },
      append(...nodes) { this.children.push(...nodes); },
      prepend(...nodes) { this.children.unshift(...nodes); },
      replaceChildren(...nodes) { this.options.length = 0; this.children = [...nodes]; },
      remove() {},
      matches() { return false; },
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 240, height: 40 }),
      setPointerCapture() {},
      releasePointerCapture() {},
      focus() {},
      blur() {},
      click() {
        for (const fn of listeners.get('click') || []) fn({ preventDefault() {}, target: this });
      },
    };
  };

  const elements = new Map();
  const getEl = id => {
    if (!elements.has(id)) elements.set(id, makeEl(id));
    return elements.get(id);
  };
  const docListeners = new Map();
  const document = {
    body: makeEl('body'),
    documentElement: makeEl('html'),
    activeElement: null,
    getElementById: id => getEl(id),
    createElement: tag => makeEl(tag),
    querySelector: sel => {
      if (sel.startsWith('#')) return getEl(sel.slice(1));
      if (sel === 'meta[name="opus-version"]') return { content: '1.6.19' };
      return makeEl(sel);
    },
    querySelectorAll: () => [],
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    removeEventListener() {},
  };

  const origin = OPUS_IOS_ORIGIN;
  const capabilityToken = crypto.randomBytes(32).toString('hex');
  const hostLog = [];
  let hostHandler = null;
  let latestState = null;
  let currentInspectStub = inspectStub;

  const rapierHost = {
    set onmessage(fn) { hostHandler = fn; },
    get onmessage() { return hostHandler; },
    postMessage(raw) {
      const msg = typeof raw === 'string' ? JSON.parse(raw) : raw;
      hostLog.push(msg);
      let result = {};
      if (msg.operation === 'platform.state') {
        result = {
          capabilityToken,
          pricing: { pricingMode: 'allFormatsFree', allFormatsFree: true },
          background: { supported: true, active: false, restricted: false, expired: false, message: '' },
          files: [],
        };
      } else if (msg.operation === 'controls.state') {
        latestState = msg.arguments;
        result = { accepted: true, revision: msg.arguments.revision };
      } else if (msg.operation === 'controls.describe') {
        result = { accepted: true, hash: msg.arguments.hash };
      }
      queueMicrotask(() => {
        hostHandler?.({ data: JSON.stringify({ type: 'response', id: msg.id, ok: true, result }) });
      });
    },
  };

  class BridgeWorker {
    constructor() { this.onmessage = null; }
    postMessage(msg) {
      queueMicrotask(async () => {
        if (msg?.type === 'capabilities') {
          this.onmessage?.({
            data: {
              type: 'response',
              id: msg.id,
              ok: true,
              value: { formats: { opus: true, mp3: true, wav: true, flac: true, m4a: true } },
            },
          });
        } else if (msg?.type === 'inspect') {
          const value = currentInspectStub
            ? await currentInspectStub(msg)
            : { name: msg.file.name, codec: 'opus', container: 'webm', sampleRate: 48000, channels: 2, duration: 6.0, size: msg.file.size, video: false, tracks: [], tags: {} };
          this.onmessage?.({ data: { type: 'response', id: msg.id, ok: true, value } });
        } else if (msg?.type === 'release-source' || msg?.type === 'close-preview') {
          this.onmessage?.({ data: { type: 'response', id: msg.id, ok: true, value: true } });
        }
      });
    }
    terminate() {}
  }

  function FakeOption(text = '', value = '') {
    this.textContent = String(text);
    this.value = String(value);
    this.disabled = false;
    this.dataset = {};
  }

  const storage = new Map();
  const rafQueue = [];
  const ctx = vm.createContext({
    console,
    Object, Array, Number, String, Boolean, Math, JSON, Date, RegExp, Set, Map, WeakMap, WeakSet, Promise, Symbol,
    Error, TypeError, RangeError, Uint8Array, Int16Array, Int32Array, Float32Array, ArrayBuffer, DataView,
    Blob,
    File: FileCtor,
    DOMException: globalThis.DOMException,
    Option: FakeOption,
    Event: class { constructor(type) { this.type = type; } },
    getComputedStyle: () => ({ visibility: 'visible' }),
    createImageBitmap: async () => ({ width: 1, height: 1, close() {} }),
    TextEncoder, TextDecoder,
    URL: { createObjectURL: () => 'blob:ios-worker', revokeObjectURL: () => {} },
    atob: s => NodeBuffer.from(s, 'base64').toString('binary'),
    btoa: s => NodeBuffer.from(s, 'binary').toString('base64'),
    setTimeout, clearTimeout, queueMicrotask,
    performance: { now: () => 250 },
    requestAnimationFrame: fn => { rafQueue.push(fn); return rafQueue.length; },
    cancelAnimationFrame: () => {},
    localStorage: {
      getItem: k => storage.get(k) ?? null,
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: k => storage.delete(k),
    },
    fetch: async () => { throw new Error('Unexpected fetch'); },
    navigator: { wakeLock: undefined, canShare: () => true },
    Worker: BridgeWorker,
    location: { origin, protocol: 'opus-app:', hostname: 'localhost', pathname: '/Opus.html', href: `${origin}/Opus.html` },
    document,
    __RAPIER_NATIVE_CHROME: 'native',
    RapierHost: rapierHost,
  });
  ctx.window = ctx;
  ctx.self = ctx;
  ctx.globalThis = ctx;

  vm.runInContext(extractScriptBlock(htmlText, 'config-source'), ctx);
  vm.runInContext(extractScriptBlock(htmlText, 'platform-source'), ctx);
  vm.runInContext(extractScriptBlock(htmlText, 'app-source'), ctx);

  return {
    ctx,
    hostLog,
    getEl,
    get state() { return latestState; },
    setInspectStub(fn) { currentInspectStub = fn; },
    async settle(turns = 12) {
      for (let i = 0; i < turns; i++) {
        while (rafQueue.length) rafQueue.shift()();
        await new Promise(r => setImmediate(r));
      }
    },
    importFile({ name, mime, size = 65536 }) {
      const token = crypto.randomBytes(16).toString('hex');
      hostHandler?.({
        data: JSON.stringify({
          type: 'event',
          event: 'files',
          detail: {
            files: [{
              token,
              name,
              mime,
              size,
              lastModified: 1700000000000,
              nativeUrl: `${origin}/imports/${token}/media`,
              operationId: 1,
              ignored: 0,
            }],
          },
        }),
      });
    },
  };
}

test('Authoritative video-stream flag and MIME flow through iOS ControlStateSnapshot.document', async () => {
  const rawHtml = fs.readFileSync(opusHtmlPath, 'utf8');
  const page = mountIosPage(rawHtml);
  await page.settle();

  page.setInspectStub(async msg => ({
    name: msg.file.name,
    codec: 'opus',
    container: 'webm',
    sampleRate: 48000,
    channels: 2,
    duration: 12.5,
    size: msg.file.size,
    video: false,
    tracks: [],
    tags: {},
  }));
  page.importFile({ name: 'VoiceRecording.webm', mime: 'audio/webm', size: 81920 });
  await page.settle();
  assert.equal(page.state.phase, 'ready');
  assert.equal(page.state.document.video, false);
  assert.equal(page.state.document.mime, 'audio/webm');

  page.setInspectStub(async msg => ({
    name: msg.file.name,
    codec: 'vorbis',
    container: 'ogg',
    sampleRate: 48000,
    channels: 2,
    duration: 9.0,
    size: msg.file.size,
    video: true,
    tracks: [],
    tags: {},
  }));
  page.importFile({ name: 'TheoraClip.ogg', mime: 'video/ogg', size: 163840 });
  await page.settle();
  assert.equal(page.state.phase, 'ready');
  assert.equal(page.state.document.video, true);
  assert.equal(page.state.document.mime, 'video/ogg');
});

test('The output folder is under Advanced, asks once, can be changed and removed, and is kept in Application Support', () => {
  const folderStore = fs.readFileSync(path.join(here, 'OpusConverter', 'OpusOutputFolderStore.swift'), 'utf8');
  const sheets = fs.readFileSync(path.join(here, 'OpusConverter', 'Native', 'OpusSheets.swift'), 'utf8');
  const screens = fs.readFileSync(path.join(here, 'OpusConverter', 'Native', 'OpusFileScreen.swift'), 'utf8');
  const vc = fs.readFileSync(path.join(here, 'OpusConverter', 'OpusViewController.swift'), 'utf8');

  assert.doesNotMatch(folderStore, /UserDefaults|AppStorage|NSLock|@unchecked Sendable/);
  assert.match(folderStore, /applicationSupportDirectory/);
  assert.match(folderStore, /output-folder\.json/);
  assert.match(folderStore, /applyBackgroundProtection/);
  assert.match(folderStore, /static func uniqueDestinationURL\(/);
  assert.match(folderStore, /func saveSealedOutput\(/);
  assert.doesNotMatch(folderStore, /removeItem\(at: destination/);
  assert.match(folderStore, /copyItem\(at: source, to: part\)[\s\S]*?moveItem\(at: part, to: url\)/);

  assert.match(sheets, /@State private var showsAdvanced = false/);
  const advanced = /private var advanced: some View \{[\s\S]*?\n    \}/.exec(sheets)[0];
  assert.match(advanced, /DisclosureGroup\(isExpanded: \$showsAdvanced\)/);
  assert.match(advanced, /Button \{ store\.chooseOutputFolder\(\) \}[\s\S]*?\.accessibilityIdentifier\("opus\.outputFolderChoose"\)/);
  assert.match(advanced, /Menu \{\s*Button\("Change"\) \{ store\.chooseOutputFolder\(\) \}[\s\S]*?Button\("Remove", role: \.destructive\) \{ store\.clearOutputFolder\(\) \}/);
  assert.match(screens, /Text\(folder == nil \? "Done\." : "Saved\."\)/);
  assert.match(screens, /folder\.map \{ "In \\\(\$0\)" \} \?\? folderError/);
  assert.match(screens, /Button \{ store\.retryOutputFolderSave\(\) \} label: \{ OpusButtonTitle\("Change Folder"\) \}/);
  assert.match(vc, /func scheduleAutomaticOutputFolderSaveIfNeeded\(/);
});

test('Background conversion shows the phone\'s own setting under Advanced and opens it', () => {
  const bg = fs.readFileSync(path.join(here, 'OpusConverter', 'OpusBackgroundCoordinator.swift'), 'utf8');
  const sheets = fs.readFileSync(path.join(here, 'OpusConverter', 'Native', 'OpusSheets.swift'), 'utf8');
  const cs = fs.readFileSync(path.join(here, 'OpusConverter', 'Native', 'ControlStore.swift'), 'utf8');

  assert.match(bg, /static func currentSettingSummary\(/);
  assert.match(bg, /"Restricted"/);
  assert.match(bg, /"Unrestricted"/);
  assert.match(bg, /UIApplication\.openSettingsURLString/);
  assert.match(cs, /func refreshBackgroundSettingSummary\(/);
  assert.match(cs, /func openBackgroundSettings\(\)/);
  assert.match(sheets, /Button \{ store\.openBackgroundSettings\(\) \} label: \{\s*value\("Background Conversion", store\.backgroundSettingLabel\)/);
  assert.match(sheets, /\.accessibilityIdentifier\("opus\.backgroundSettingsOpen"\)/);
});

test('Background conversion completion and failure local notifications link UserNotifications and avoid UserDefaults', () => {
  const yml = fs.readFileSync(path.join(here, 'project.yml'), 'utf8');
  const notif = fs.readFileSync(path.join(here, 'OpusConverter', 'OpusNotificationCoordinator.swift'), 'utf8');
  const vc = fs.readFileSync(path.join(here, 'OpusConverter', 'OpusViewController.swift'), 'utf8');
  const app = fs.readFileSync(path.join(here, 'OpusConverter', 'OpusApp.swift'), 'utf8');

  assert.match(yml, /- sdk: UserNotifications\.framework/);
  assert.doesNotMatch(notif, /UserDefaults|AppStorage|NSLock|@unchecked Sendable/);
  assert.match(notif, /notification-state\.json/);
  assert.match(notif, /cleanFolder\.isEmpty \? "Audio Ready" : "Audio Saved"/);
  assert.match(notif, /"Audio Not Saved"/);
  assert.match(notif, /func notifyCompletionIfBackgrounded\(/);
  assert.match(notif, /func notifyFailureIfBackgrounded\(/);
  assert.match(vc, /func observeNotificationTransitions\(/);
  assert.match(app, /handleSceneDidEnterBackground\(\)/);
  assert.match(app, /handleSceneDidBecomeActive\(\)/);
});

test('Bounded local offline diagnostics forward OpusPlatform.mark over RapierHost and expose Share Diagnostics in About', async () => {
  const rawHtml = fs.readFileSync(opusHtmlPath, 'utf8');
  const page = mountIosPage(rawHtml);
  await page.settle();

  page.ctx.OpusPlatform.mark('trim.open');
  page.ctx.OpusPlatform.mark('INVALID ACTION!');
  await page.settle(4);

  const diagCalls = page.hostLog.filter(m => m.operation === 'diagnostics.mark');
  assert.equal(diagCalls.length, 1);
  assert.equal(diagCalls[0].arguments.action, 'trim.open');

  const diagSwift = fs.readFileSync(path.join(here, 'OpusConverter', 'OpusDiagnosticsStore.swift'), 'utf8');
  const bridgeSwift = fs.readFileSync(path.join(here, 'OpusConverter', 'OpusBridge.swift'), 'utf8');
  const aboutSwift = fs.readFileSync(path.join(here, 'OpusConverter', 'Native', 'OpusSheets.swift'), 'utf8');

  assert.doesNotMatch(diagSwift, /UserDefaults|AppStorage|NSLock|@unchecked Sendable/);
  assert.match(diagSwift, /diagnostics\.json/);
  assert.match(diagSwift, /static let maxEvents: Int = 20/);
  assert.match(diagSwift, /func reportText\(/);
  assert.match(bridgeSwift, /case "diagnostics\.mark":/);
  assert.match(aboutSwift, /ShareLink\(item: diagnosticsStore\.reportText\(appVersion: appVersion\)\)/);
  assert.match(aboutSwift, /Text\("Share Diagnostics"\)/);
  assert.match(aboutSwift, /\.accessibilityIdentifier\("opus\.shareDiagnostics"\)/);
});

test('A keyboard opens Settings with Command and comma, and closes every sheet with Escape', () => {
  const rules = fs.readFileSync(path.join(here, 'Shared', 'OpusRules.swift'), 'utf8');
  const vc = fs.readFileSync(path.join(here, 'OpusConverter', 'OpusViewController.swift'), 'utf8');
  const sheets = fs.readFileSync(path.join(here, 'OpusConverter', 'Native', 'OpusSheets.swift'), 'utf8');

  assert.match(rules, /case openOutputSettings/);
  assert.match(rules, /static func canOpenOutputSettingsCommand\(/);
  assert.match(rules, /input: \.character\(","\)/);
  assert.match(vc, /func performOutputSettingsKeyCommand\(\)/);
  assert.match(sheets, /\.accessibilityAction\(\.escape\) \{ dismiss\(\) \}/);
});

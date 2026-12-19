// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import * as Api from '../notes/sync-api.mjs';
import * as Integrity from '../notes/integrity.mjs';
import {listProviders} from '../notes/cloud-providers.mjs';
import {providerAvailability} from '../notes/sync-provider-session.mjs';
import {owned, memoryDevice, pendingStorage} from './witnesses/_notes-rig.mjs';
import {otherWorld, WEBDAV_FIXTURE} from './witnesses/_other-storage-fakes.mjs';

const REGISTRATIONS = Object.freeze({
  github: Object.freeze({on: false}),
  drive: Object.freeze({clientId: '', redirectUri: 'https://rapier.website/notes'}),
  onedrive: Object.freeze({clientId: '', redirectUri: 'https://rapier.website/notes'}),
  dropbox: Object.freeze({clientId: '', redirectUri: 'https://rapier.website/notes'}),
});

class El {
  constructor(tag = 'div', className = '', text = '') {
    this.tagName = tag.toUpperCase();
    this.className = className;
    this.own = String(text || '');
    this.children = [];
    this.listeners = {};
    this.attributes = {};
    this.dataset = {};
    this.style = {};
    this.value = '';
    this.disabled = false;
    this.hidden = false;
    this.type = '';
    this.classList = { add() {}, remove() {}, contains() { return false; } };
  }
  set textContent(v) { this.own = String(v ?? ''); this.children = []; }
  get textContent() { return this.own + this.children.map(c => c.textContent).join(''); }
  append(...nodes) { this.children.push(...nodes); }
  appendChild(node) { this.children.push(node); return node; }
  replaceChildren(...nodes) { this.children = nodes; }
  setAttribute(k, v) { this.attributes[k] = String(v); }
  getAttribute(k) { return this.attributes[k] ?? null; }
  toggleAttribute(k, force) {
    const next = force === undefined ? !(k in this.attributes) : !!force;
    if (next) this.attributes[k] = ''; else delete this.attributes[k];
    return next;
  }
  addEventListener(k, fn) { (this.listeners[k] ||= []).push(fn); }
  click() { if (!this.disabled) for (const fn of this.listeners.click || []) fn({target: this}); }
  focus() {}
  querySelectorAll(selector) {
    const out = [];
    const match = el => selector.split(',').some(part => {
      const s = part.trim();
      const attr = /^\[data-sync-key="([^"]+)"\]$/.exec(s);
      if (attr) return el.dataset?.syncKey === attr[1];
      const role = /^\[role="([^"]+)"\]$/.exec(s);
      if (role) return el.attributes?.role === role[1];
      const m = /^([a-z]*)(?:\.([\w-]+))?$/.exec(s);
      return m && (!m[1] || el.tagName === m[1].toUpperCase()) && (!m[2] || el.className.split(/\s+/).includes(m[2]));
    });
    const walk = el => { for (const c of el.children) { if (match(c)) out.push(c); walk(c); } };
    walk(this);
    return out;
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
}


function createSyncUiRig({row, fetchFn, setTimeoutFn, FakeDate, fakePerf}) {
  const listed = listProviders(REGISTRATIONS);
  const devices = new Map();
  const getDevice = scope => { if (!devices.has(scope)) devices.set(scope, memoryDevice()); return devices.get(scope); };
  const overlay = new El('dialog'), body = new El('div', 'notes-sync-body'), closeBtn = new El('button', 'notes-sync-close'), heading = new El('h2', 'settings-section__title');
  overlay.append(body, closeBtn, heading);
  const state = { current: null, syncState: {}, index: {notes: {}, sections: [], conflicts: []}, titles: new Map() };
  const store = { folder: row.folder, bytes: row.folder.store, kind: async () => 'persistent', fileReferences: () => row.folder.fileReferences() };
  const refreshFolder = async () => {
    const snap = await row.folder.read({syncState: true});
    state.index = snap.index;
    state.syncState = snap.syncState ?? {};
  };
  const sessionApi = {
    ...Api,
    WEB_SYNC_PRO: false,
    OTHER_SYNC: REGISTRATIONS,
    OTHER_PROVIDERS: Object.freeze(Object.keys(Api.PROVIDERS)),
    syncAvailability: () => ({ready: true, reason: ''}),
    providerGate: (id, env) => providerAvailability(id, {environment: env, registration: REGISTRATIONS[id], listed}),
    createDeviceStorage: ({scope}) => getDevice(scope),
    createPlainRelay: () => (url, init) => fetchFn(url, init),
  };
  const win = {fetch: fetchFn};
  win.top = win;
  const context = vm.createContext({
    console, crypto: webcrypto, URL, URLSearchParams, Headers, Request, Response, DOMException,
    TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, AbortController, atob, btoa, structuredClone, queueMicrotask,
    Date: FakeDate || Date,
    ...(fakePerf ? {performance: fakePerf} : {}),
    Math, Object, JSON, Set, Number, String, Array, Map, WeakMap, Promise, Error, TypeError, Boolean, RegExp,
    window: win,
    location: {href: 'https://rapier.website/notes', origin: 'https://rapier.website', protocol: 'https:', pathname: '/notes', search: '', hash: '', assign() {}},
    history: {replaceState() {}},
    navigator: {onLine: true, clipboard: {writeText: async () => {}}},
    sessionStorage: pendingStorage(),
    addEventListener() {},
    removeEventListener() {},
    document: {
      hidden: false,
      addEventListener() {},
      createElement: tag => new El(tag),
      querySelector: () => null,
      querySelectorAll: () => [],
      getElementById: id => id === 'notes-sync-overlay' ? overlay : null,
    },
    setTimeout: setTimeoutFn,
    clearTimeout: () => {},
    openDialog() {},
    closeDialog() {},
    renderSettings() {},
    showToast() {},
    _rapierProgressOver: () => ({open: () => ({end() {}}), release() {}}),
    _rapierNotesEl: (tag, cls, txt) => new El(tag, cls, txt),
    _rapierNotesSyncShown: () => true,
    _rapierNotesBackupWhen: () => '6 Dec 2026, 9:00',
    _rapierNotesModel: () => ({clockWords: () => '9:00'}),
    _rapierNotesSyncBoxWear() {},
    _rapierUi: null,
    RapierNotesSyncSession: sessionApi,
    RapierNotesIntegrity: Integrity,
    RapierStorage: {scope: '/test-rig'},
    RapierProducts: {WEB_FREE_SYNC: Object.freeze(['cloudflare', 'github', 'webdav', 's3'])},
    RapierPlatform: {environment: {id: 'web'}, pro: {supported: false}, host: {}},
    _rapierFeatureAllowed: () => true,
    _rapierRequireFeature: () => true,
    _rapierBootPathAndQuery: () => '/notes',
    _rapierNotes: state,
    _rapierNotesStore: store,
    _rapierNotesReady: refreshFolder,
    _rapierNotesFolderChanged: refreshFolder,
    _rapierNotesAdoptStored: refreshFolder,
    _rapierNotesBytesWords: n => n + ' B',
    _rapierNotesFlush: async () => ({}),
    _rapierMutationStampIsCurrent: () => true,
    _rapierNotesStorageKind: async () => 'persistent',
    _rapierNotesIsLocked: () => false,
    _rapierNotesIsApp: () => false,
    _rapierIsDirty: () => false,
    rapier: {document: {filename: ''}},
  });
  context.globalThis = context;
  return {context, body, closeBtn, state, refreshFolder};
}


test('device wall-clock jumps (+2h forward and -2h backward) preserve exact 15s and 1.6s Sync scheduling', async t => {
  const sheetSource = await readFile(new URL('../notes/sync-ui.js', import.meta.url), 'utf8');
  const row = owned('clock-jump-web');
  t.after(() => row.folder.close());
  const world = otherWorld();

  let wallNow = 1_765_000_000_000;
  let monoMs = 5_000;
  const FakeDate = Object.assign(function (...a) { return new Date(...a); }, {
    now: () => wallNow,
    parse: Date.parse,
    UTC: Date.UTC,
  });
  FakeDate.prototype = Date.prototype;

  const scheduled = [];
  const {context, body, closeBtn, refreshFolder} = createSyncUiRig({
    row,
    fetchFn: world.fetch,
    FakeDate,
    fakePerf: {now: () => monoMs},
    setTimeoutFn: (fn, ms) => {
      if (ms >= 1000) { scheduled.push(ms); return {delay: ms, fn}; }
      return setTimeout(fn, ms);
    },
  });
  vm.runInContext(sheetSource + '\n;globalThis.__ui = _rapierNotesSyncUi;', context);
  const settle = async () => { for (let i = 0; i < 12; i++) await new Promise(r => setImmediate(r)); };

  await refreshFolder();
  context.__ui.open({others: true});
  await settle();
  body.querySelector('[data-sync-key="plain-key:webdav"]').click();
  await settle();
  const inputs = body.querySelectorAll('input');
  inputs[0].value = WEBDAV_FIXTURE.endpoint;
  inputs[1].value = WEBDAV_FIXTURE.username;
  inputs[2].value = WEBDAV_FIXTURE.password;
  inputs[3].value = 'Notes';
  body.querySelector('[data-sync-key="plain-connect"]').click();
  await settle();
  while (context.__ui.status().busy) await new Promise(r => setImmediate(r));
  closeBtn.click();
  await settle();

  assert.equal(scheduled.at(-1), 60000);
  wallNow += 2 * 60 * 60 * 1000;
  monoMs += 50;
  scheduled.length = 0;
  context.__ui.changed('settings');
  assert.deepEqual(scheduled, [15000], '+2h wall-clock jump must not suppress rescheduling 60s timer down to 15s');

  context.__ui.changed('saved');
  await settle();
  assert.equal(scheduled.at(-1), 1600);
  wallNow -= 4 * 60 * 60 * 1000;
  monoMs += 50;
  scheduled.length = 0;
  context.__ui.changed('settings');
  assert.deepEqual(scheduled, [], '-2h wall-clock jump must not allow settings change to overwrite 1.6s edit timer with 15s');
});

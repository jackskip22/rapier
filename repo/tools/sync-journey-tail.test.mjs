// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {randomBytes, webcrypto} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';

import {declarations} from './check-satellite-support.mjs';
import {fixture as makeFixture, publicFixtures, SITE} from './live/fixtures.mjs';
import {queuedRevocationRefused} from './live/common.mjs';
import {stopButtonResult} from './live/save-cases.mjs';
import {openProviderDoubles} from './sync-journey-tail.mjs';
import {owned, memoryDevice, pendingStorage} from './witnesses/_notes-rig.mjs';
import {listProviders} from '../notes/cloud-providers.mjs';
import * as Api from '../notes/sync-api.mjs';
import * as Integrity from '../notes/integrity.mjs';
import {providerAvailability} from '../notes/sync-provider-session.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const notesProgram = declarations(readFileSync(join(repoRoot, 'notes/notes.js'), 'utf8'), [
  '_rapierNotesSave', '_rapierNotesTake', '_rapierNotesDocumentBound', '_rapierNotesCopyIndex', '_rapierNotesIsLocked', '_rapierNotesLock',
]);
const sheetProgram = readFileSync(join(repoRoot, 'notes/sync-ui.js'), 'utf8');

class SheetElement {
  constructor(tag = 'div') {
    Object.assign(this, {
      tagName: tag.toUpperCase(),
      children: [],
      listeners: {},
      attributes: {},
      dataset: {},
      style: {},
      className: '',
      value: '',
      own: '',
      disabled: false,
      checked: false,
      type: '',
    });
  }
  set textContent(value) { this.own = String(value); this.children = []; }
  get textContent() { return this.own + this.children.map(child => child.textContent).join(''); }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  setAttribute(key, value) { this.attributes[key] = String(value); }
  toggleAttribute(key, force) { const next = force === undefined ? !(key in this.attributes) : !!force; if (next) this.attributes[key] = ''; else delete this.attributes[key]; return next; }
  getAttribute(key) { return this.attributes[key] ?? null; }
  addEventListener(key, fn) { (this.listeners[key] ||= []).push(fn); }
  click() {
    if (this.disabled) return;
    for (const fn of this.listeners.click || []) fn({target: this});
  }
  focus() {}
  querySelectorAll(selector) {
    const found = [];
    const match = el => selector.split(',').some(part => {
      const parsed = /^([a-z]*)(?:\.([\w-]+))?(?:\[type="(\w+)"\])?$/.exec(part.trim());
      assert(parsed, 'unsupported DOM selector: ' + part);
      return (!parsed[1] || el.tagName === parsed[1].toUpperCase()) &&
        (!parsed[2] || el.className.split(/\s+/).includes(parsed[2])) &&
        (!parsed[3] || el.type === parsed[3]);
    });
    const walk = el => { for (const child of el.children) { if (match(child)) found.push(child); walk(child); } };
    walk(this);
    return found;
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
}

function makeSheetHost({row, fetchFn, flushFn, sessionOverrides = {}}) {
  const devices = new Map();
  const getDevice = scope => {
    if (!devices.has(scope)) devices.set(scope, memoryDevice());
    return devices.get(scope);
  };
  const listed = listProviders(publicFixtures);
  const pStorage = pendingStorage();
  let keySessionRef = null;
  let providerSessionRef = null;
  const sessionApi = {
    ...Api,
    WEB_SYNC_PRO: true,
    OTHER_SYNC: publicFixtures,
    OTHER_PROVIDERS: Object.freeze(Object.keys(Api.PROVIDERS)),
    syncAvailability: env => Api.syncAvailability(env, publicFixtures.cloudflare),
    providerGate: (id, env, win) => win
      ? Api.windowsProviderGate(id, win.bootstrap)
      : providerAvailability(id, {environment: env, registration: publicFixtures[id], listed}),
    createDeviceStorage: ({scope}) => getDevice(scope),
    createPlainRelay: () => fetchFn,
    createPlainKeySession: opts => (keySessionRef = Api.createPlainKeySession(opts)),
    createProviderSession: opts => (providerSessionRef = Api.createProviderSession({
      ...opts,
      config: publicFixtures.cloudflare,
      registrations: publicFixtures,
      listed,
    })),
    ...sessionOverrides,
  };
  const overlay = new SheetElement('div');
  const body = new SheetElement('div');
  const close = new SheetElement('button');
  body.className = 'notes-sync-body';
  close.className = 'notes-sync-close';
  overlay.append(body, close);
  const win = {fetch: fetchFn};
  win.top = win;
  const timers = new Set();
  const state = {
    current: null,
    currentProof: null,
    index: {notes: {}, sections: []},
    texts: new Map(),
    attempted: new Map(),
    attemptedLedger: new Map(),
    captured: new Set(),
    selected: new Set(),
    thumbQueue: [],
    locking: false,
  };
  const store = {folder: row.folder, bytes: row.folder.store, kind: async () => 'persistent', settle: async () => {}};
  const context = vm.createContext({
    console,
    crypto: webcrypto,
    URL,
    URLSearchParams,
    Headers,
    Request,
    Response,
    DOMException,
    TextEncoder,
    TextDecoder,
    Uint8Array,
    ArrayBuffer,
    AbortController,
    atob,
    btoa,
    structuredClone,
    queueMicrotask,
    window: win,
    location: {href: SITE + '/notes', origin: SITE, protocol: 'https:', host: 'rapier.website', hostname: 'rapier.website', pathname: '/notes', search: '', hash: '', assign() {}},
    history: {replaceState() {}},
    navigator: {onLine: true},
    sessionStorage: pStorage,
    addEventListener() {},
    removeEventListener() {},
    document: {
      hidden: false,
      addEventListener() {},
      createElement: tag => new SheetElement(tag),
      querySelector: () => null,
      getElementById: id => id === 'notes-sync-overlay' ? overlay : null,
    },
    setTimeout: (fn, delay, ...args) => {
      if (delay >= 1500) { const fake = {delay, fn}; timers.add(fake); return fake; }
      return setTimeout(fn, delay, ...args);
    },
    clearTimeout: id => { timers.delete(id); if (typeof id !== 'object' || !id?.fn) clearTimeout(id); },
    openDialog() {},
    closeDialog() {},
    renderSettings() {},
    showToast() {},
    _rapierProgressOver: () => ({open: () => ({set() {}, end() {}}), release() {}}),
    RapierNotesSyncSession: sessionApi,
    RapierNotesIntegrity: Integrity,
    RapierStorage: {scope: '/tail-test'},
    RapierProducts: {WEB_FREE_SYNC: Object.freeze(['cloudflare'])},
    RapierPlatform: {environment: {id: 'web'}, pro: {supported: true, state: () => ({unlocked: true})}, host: {}},
    _rapierFeatureAllowed: () => true,
    _rapierRequireFeature: () => true,
    _rapierBootFactsPublished: Promise.resolve(),
    _rapierBootPathAndQuery: () => '/notes',
    _rapierNotes: state,
    _rapierNotesStore: store,
    rapier: {identity: {authority: 'doc', epoch: 1}, document: {filename: 'Note.md'}},
    _rapierNotesReady: async () => {},
    _rapierNotesRemindSync() {},
    _rapierNotesAskPersistenceOnce() {},
    _rapierNotesFolderChanged: async () => {},
    _rapierNotesSyncBoxWear() {},
    _rapierNotesPending: {known: () => null},
    _rapierMutationStamp: () => ({}),
    _rapierMutationStampIsCurrent: () => true,
    _rapierNotesStorageKind: async () => 'persistent',
    _rapierIsDirty: () => false,
    _rapierNotesHasStore: () => true,
    _rapierNotesFlush: flushFn || (async () => ({})),
    _rapierNotesEditor: async () => false,
    _rapierNotesLoad: async () => {},
  });
  vm.runInContext(notesProgram + '\n' + sheetProgram + '\n;globalThis.__sync = _rapierNotesSyncUi;', context);
  const settle = async () => {
    for (let idle = 0; idle < 6;) {
      await new Promise(r => setImmediate(r));
      idle = context.__sync.status().busy ? 0 : idle + 1;
    }
  };
  return {
    ui: context.__sync,
    body,
    close,
    pStorage,
    settle,
    get keySession() { return keySessionRef; },
    get providerSession() { return providerSessionRef; },
  };
}

test('Fault 1 (cloudflare-double.mjs:187): absenceProbe accepts the connected Sync-proof-<runId> folder', async t => {
  const runId = randomBytes(12).toString('hex');
  const facts = makeFixture('cloudflare', runId);
  const doubles = await openProviderDoubles({provider: 'cloudflare', runId});
  const row = owned('tail-cf-' + runId);
  t.after(async () => { await row.folder.close(); await doubles.close(); });

  const fetchFn = (url, init = {}) => {
    const headers = new Headers();
    if (init.headers) {
      if (typeof init.headers.entries === 'function') for (const [k, v] of init.headers.entries()) headers.set(k, v);
      else for (const [k, v] of Object.entries(init.headers)) if (v !== undefined) headers.set(k, String(v));
    }
    headers.set('Origin', SITE);
    return doubles.fetch(new Request(url, {...init, headers}));
  };
  const ps = pendingStorage();
  const session = Api.createProviderSession({
    folder: row.folder,
    fetch: fetchFn,
    storageFetch: fetchFn,
    pendingStorage: ps,
    config: publicFixtures.cloudflare,
    registrations: publicFixtures,
    listed: listProviders(publicFixtures),
    environment: {url: SITE + '/notes#sync-verify', verification: true},
  });

  const authUrl = await session.beginSignIn();
  const consentHtml = await (await doubles.fetch(new Request(authUrl))).text();
  const ticket = /value="([^"]+)"/.exec(consentHtml)[1];
  const redirect = await doubles.fetch(new Request('https://dash.cloudflare.com/__rapier-proof/consent?id=' + ticket));
  const callback = new URL(redirect.headers.get('location'));
  await session.finishSignIn(callback.search, callback.href);
  await session.plainConnect({place: facts.place});

  const absentBefore = await doubles.absenceProbe(facts.reconnect, facts.place);
  assert.equal(absentBefore, true, 'uncreated reconnect note must be absent in connected Sync-proof-<runId> folder');

  await assert.rejects(
    () => doubles.absenceProbe(facts.reconnect, 'Rapier Notes'),
    err => err?.proofCode === 'fixture_absence_unverified'
  );
});

test('Fault 2 (sync-ui.js:628): syncNow refuses with notes_sync_sign_in_required when warm plain sync hits revoked credentials', async t => {
  for (const provider of ['webdav', 's3']) {
    const runId = randomBytes(12).toString('hex');
    const facts = makeFixture(provider, runId);
    const doubles = await openProviderDoubles({provider, runId});
    const row = owned('tail-revoked-' + provider + '-' + runId);
    t.after(async () => { await row.folder.close(); await doubles.close(); });

    let refusedCount = 0;
    const fetchFn = async (url, init = {}) => {
      const headers = new Headers();
      if (init.headers) {
        if (typeof init.headers.entries === 'function') for (const [k, v] of init.headers.entries()) headers.set(k, v);
        else for (const [k, v] of Object.entries(init.headers)) if (v !== undefined) headers.set(k, String(v));
      }
      headers.set('Origin', SITE);
      const res = await doubles.fetch(new Request(url, {...init, headers}));
      if (res.status === 401 || res.status === 403) refusedCount++;
      return res;
    };

    const host = makeSheetHost({row, fetchFn});
    host.ui.open({others: true});
    await host.settle();
    const keyBtn = host.body.querySelectorAll('button').find(b => b.dataset.syncKey === 'plain-key:' + provider);
    keyBtn.click();
    await host.settle();

    await host.keySession.connect({provider, place: facts.place, settings: doubles.testFields});
    await host.ui.syncNow();
    await doubles.revoke();

    const first = await host.ui.syncNow();
    assert.equal(first.synced, false, provider + ' first revoked syncNow must not report synced:true');
    assert.equal(first.reason, 'notes_sync_sign_in_required');

    await row.folder.create(facts.texts.reconnect, facts.reconnect);
    refusedCount = 0;
    const second = await host.ui.syncNow();
    assert.equal(second.synced, false, provider + ' queued revoked syncNow must not report synced:true');
    assert.equal(second.reason, 'notes_sync_sign_in_required');
    assert.ok(refusedCount > 0, provider + ' must hit the revoked storage boundary');

    const attempt = {
      answer: {ok: true, value: {synced: second.synced, complete: false, refused: false, reason: second.reason}},
      refused: refusedCount,
    };
    assert.equal(queuedRevocationRefused(attempt), true, provider + ' must satisfy queuedRevocationRefused');
  }
});

test('Fault 3 (sync-plain-keys.mjs & sync-ui.js): locking a key session repaints the open Sync sheet with credential inputs', async t => {
  for (const provider of ['webdav', 's3']) {
    const runId = randomBytes(12).toString('hex');
    const facts = makeFixture(provider, runId);
    const doubles = await openProviderDoubles({provider, runId});
    const row = owned('tail-keylock-' + provider + '-' + runId);
    t.after(async () => { await row.folder.close(); await doubles.close(); });

    const fetchFn = (url, init = {}) => {
      const headers = new Headers();
      if (init.headers) {
        if (typeof init.headers.entries === 'function') for (const [k, v] of init.headers.entries()) headers.set(k, v);
        else for (const [k, v] of Object.entries(init.headers)) if (v !== undefined) headers.set(k, String(v));
      }
      headers.set('Origin', SITE);
      return doubles.fetch(new Request(url, {...init, headers}));
    };

    const host = makeSheetHost({row, fetchFn});
    host.ui.open({others: true});
    await host.settle();
    const keyBtn = host.body.querySelectorAll('button').find(b => b.dataset.syncKey === 'plain-key:' + provider);
    keyBtn.click();
    await host.settle();
    await host.keySession.connect({provider, place: facts.place, settings: doubles.testFields});

    host.ui.open({others: false});
    await host.settle();
    assert.equal(host.body.querySelectorAll('input[type="password"]').length, 0, 'keyHeld sheet hides secret input');

    await host.keySession.lock();
    await host.settle();

    const passwordInputs = host.body.querySelectorAll('input[type="password"]');
    assert.equal(passwordInputs.length, 1, provider + ' open Sync sheet must repaint its secret input after keySession.lock()');
  }
});

test('Fault 4 (sync-provider-session & sync-plain-keys): syncUi.pause() during active editor flush never deadlocks on folder.owner lease', async t => {
  for (const kind of ['provider', 'key']) {
    const provider = kind === 'key' ? 'webdav' : 'drive';
    const runId = randomBytes(12).toString('hex');
    const facts = makeFixture(provider, runId);
    const doubles = await openProviderDoubles({provider, runId});
    const row = owned('tail-pause-' + kind + '-' + runId);
    let releaseRead = null;
    t.after(async () => { releaseRead?.(); await row.folder.close(); await doubles.close(); });

    let requests = 0;
    const fetchFn = (url, init = {}) => {
      requests++;
      const headers = new Headers();
      if (init.headers) {
        if (typeof init.headers.entries === 'function') for (const [k, v] of init.headers.entries()) headers.set(k, v);
        else for (const [k, v] of Object.entries(init.headers)) if (v !== undefined) headers.set(k, String(v));
      }
      headers.set('Origin', SITE);
      return doubles.fetch(new Request(url, {...init, headers}));
    };

    const created = await row.folder.create(facts.texts.reconnect, facts.reconnect);
    let enteredFlushRead = null;
    const flushEnteredPromise = new Promise(r => { enteredFlushRead = r; });
    let holdFlushRead = false;
    row.hook(async (op, name) => {
      if (holdFlushRead && op === 'read' && name === facts.reconnect) {
        holdFlushRead = false;
        enteredFlushRead();
        await new Promise(r => { releaseRead = r; });
      }
    });

    const flushFn = async () => {
      await row.folder.save({
        file: facts.reconnect,
        id: created.id,
        expectedDigest: created.digest,
        ledger: created.ledger,
        text: facts.texts.reconnect,
        canonical: {},
        keepTrashed: true,
      });
      return {};
    };

    const host = makeSheetHost({row, fetchFn, flushFn});
    host.ui.open({others: true});
    await host.settle();

    if (kind === 'key') {
      await host.keySession.connect({provider, place: facts.place, settings: doubles.testFields});
    } else {
      const pick = host.body.querySelectorAll('button').find(b => b.dataset.syncKey === 'provider:drive');
      pick.click();
      await host.settle();
      const authUrl = await host.providerSession.beginSignIn().catch(() => null);
      if (authUrl) {
        const html = await (await doubles.fetch(new Request(authUrl))).text();
        const ticket = /value="([^"]+)"/.exec(html)[1];
        const redir = await doubles.fetch(new Request('https://accounts.google.com/__rapier-proof/consent?id=' + ticket));
        const cb = new URL(redir.headers.get('location'));
        await host.providerSession.finishSignIn(cb.hash, cb.origin + cb.pathname);
      } else {
        const pending = JSON.parse(host.pStorage.getItem('rapier:provider:pending/tail-test'));
        const synth = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
          response_type: 'token',
          client_id: publicFixtures.drive.clientId,
          redirect_uri: publicFixtures.drive.redirectUri,
          scope: 'https://www.googleapis.com/auth/drive.file',
          state: pending.state,
        });
        const html = await (await doubles.fetch(new Request(synth))).text();
        const ticket = /value="([^"]+)"/.exec(html)[1];
        const redir = await doubles.fetch(new Request('https://accounts.google.com/__rapier-proof/consent?id=' + ticket));
        const cb = new URL(redir.headers.get('location'));
        await host.providerSession.finishSignIn(cb.hash, cb.origin + cb.pathname);
      }
      await host.providerSession.plainConnect({place: facts.place});
    }

    await host.ui.handoffLocal();
    host.ui.open({others: false});
    await host.settle();

    const checkpointBefore = row.data.get('.rapier-sync.json').slice();
    const requestsBefore = requests;
    holdFlushRead = true;

    const syncBtn = host.body.querySelectorAll('button').find(b => b.dataset.syncKey === 'sync');
    assert.ok(syncBtn && !syncBtn.disabled, kind + ' sync button must be enabled');
    syncBtn.click();
    await flushEnteredPromise;

    const paused = await Promise.race([
      host.ui.pause().then(() => 'resolved'),
      new Promise(r => setTimeout(() => r('deadlocked'), 1000)),
    ]);
    assert.equal(paused, 'resolved', kind + ' syncUi.pause() must not deadlock on folder.owner lease during editor flush');

    releaseRead();
    await host.settle();

    assert.equal(requests, requestsBefore, kind + ' paused flush must dispatch zero provider requests');
    assert.deepEqual(row.data.get('.rapier-sync.json'), checkpointBefore, kind + ' pause must keep exact durable checkpoint');
  }
});

test('Fault 5 (sync-ui.js:374,484): ordinary Stop button [data-sync-key="plain-forget"] stays enabled and stops Sync during editor flush', async t => {
  for (const kind of ['provider', 'key']) {
    const provider = kind === 'key' ? 'webdav' : 'drive';
    const runId = randomBytes(12).toString('hex');
    const facts = makeFixture(provider, runId);
    const doubles = await openProviderDoubles({provider, runId});
    const row = owned('tail-stopbtn-' + kind + '-' + runId);
    let releaseFlush = null;
    t.after(async () => { releaseFlush?.(); await row.folder.close(); await doubles.close(); });

    let requests = 0;
    const fetchFn = (url, init = {}) => {
      requests++;
      const headers = new Headers();
      if (init.headers) {
        if (typeof init.headers.entries === 'function') for (const [k, v] of init.headers.entries()) headers.set(k, v);
        else for (const [k, v] of Object.entries(init.headers)) if (v !== undefined) headers.set(k, String(v));
      }
      headers.set('Origin', SITE);
      return doubles.fetch(new Request(url, {...init, headers}));
    };

    let enteredFlush = null;
    const flushEntered = new Promise(r => { enteredFlush = r; });
    let holdFlush = false;
    const flushFn = async () => {
      if (holdFlush) {
        holdFlush = false;
        enteredFlush();
        await new Promise(r => { releaseFlush = r; });
      }
      return {};
    };

    const host = makeSheetHost({row, fetchFn, flushFn});
    host.ui.open({others: true});
    await host.settle();

    if (kind === 'key') {
      await host.keySession.connect({provider, place: facts.place, settings: doubles.testFields});
    } else {
      const pick = host.body.querySelectorAll('button').find(b => b.dataset.syncKey === 'provider:drive');
      pick.click();
      await host.settle();
      const authUrl = await host.providerSession.beginSignIn().catch(() => null);
      const targetUrl = authUrl || ('https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
        response_type: 'token',
        client_id: publicFixtures.drive.clientId,
        redirect_uri: publicFixtures.drive.redirectUri,
        scope: 'https://www.googleapis.com/auth/drive.file',
        state: JSON.parse(host.pStorage.getItem('rapier:provider:pending/tail-test')).state,
      }));
      const html = await (await doubles.fetch(new Request(targetUrl))).text();
      const ticket = /value="([^"]+)"/.exec(html)[1];
      const redir = await doubles.fetch(new Request('https://accounts.google.com/__rapier-proof/consent?id=' + ticket));
      const cb = new URL(redir.headers.get('location'));
      await host.providerSession.finishSignIn(cb.hash, cb.origin + cb.pathname);
      await host.providerSession.plainConnect({place: facts.place});
    }

    host.ui.open({others: false});
    await host.settle();

    const requestsBefore = requests;
    holdFlush = true;
    const syncBtn = host.body.querySelectorAll('button').find(b => b.dataset.syncKey === 'sync');
    syncBtn.click();
    await flushEntered;

    const stopBtn = host.body.querySelectorAll('button').find(b => b.dataset.syncKey === 'plain-forget');
    const available = !!stopBtn && !stopBtn.disabled;
    assert.deepEqual(stopButtonResult(available), {result: 'PASS', route: 'ordinary Stop button', available: true});

    stopBtn.click();
    releaseFlush();
    await host.settle();

    assert.equal(requests, requestsBefore, kind + ' clicking ordinary Stop during flush must dispatch zero provider requests');
    assert.equal((await Api.readSyncState(row.folder)).plain, undefined, kind + ' ordinary Stop must remove local plain connection');
  }
});

test('opening GitHub Sync while a cold save is finishing inspects the remembered connection', async t => {
  for (const outcome of ['saved', 'refused', 'closed', 'paused']) await t.test(outcome, async t => {
    const row = owned('tail-cold-github-' + outcome);
    t.after(() => row.folder.close());
    const started = Promise.withResolvers(), release = Promise.withResolvers();
    let busy = false, inspected = 0;
    const kept = {provider: 'github', place: 'Notes'};
    const host = makeSheetHost({row, fetchFn: assert.fail, sessionOverrides: {
      KEY_PLAIN_PROVIDERS: [],
      readSyncState: async () => ({plain: kept}),
      createProviderSession: ({onChange}) => ({
        status: () => ({provider: 'github', hasConnection: true, authorized: inspected > 0, busy}),
        async handoffLocal() {
          busy = true;
          started.resolve();
          try { await release.promise; } finally { busy = false; onChange(); }
        },
        async inspect() {
          assert.equal(busy, false, 'the sheet inspects after the local save has finished');
          inspected++;
          onChange();
        },
        async pause() {},
      }),
    }});
    const saving = host.ui.handoffLocal();
    const done = outcome === 'refused' ? assert.rejects(saving, /checkpoint refused/) : saving;
    await started.promise;
    assert.equal(inspected, 0, 'a local save does not inspect the remembered account');
    host.ui.open();
    await new Promise(resolve => setImmediate(resolve));
    if (outcome === 'closed') host.close.click();
    if (outcome === 'paused') await host.ui.pause();
    if (outcome === 'refused') release.reject(new Error('checkpoint refused'));
    else release.resolve();
    await done;
    await host.settle();
    if (outcome === 'closed' || outcome === 'paused') {
      assert.equal(inspected, 0, 'a canceled opening must not inspect the account');
      return;
    }
    assert.equal(inspected, 1, 'the open sheet must inspect the remembered GitHub connection after a busy local save');
    const sync = host.body.querySelectorAll('button').find(button => button.dataset.syncKey === 'sync');
    assert.ok(sync && !sync.disabled, 'the same sheet offers an enabled Sync button');
  });
});

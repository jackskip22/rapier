// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import vm from 'node:vm';

const read = p => readFileSync(new URL('../' + p, import.meta.url), 'utf8');

test('Sync UI passes progress labels for sign-in, key replacement, revocation retry, and workspace callback', async () => {
  const src = read('notes/sync-ui.js');
  const openedLabels = [];
  let holdResolve = null;

  const makeEl = tag => {
    const children = [];
    const attrs = new Map();
    const listeners = new Map();
    const el = {
      tagName: String(tag).toUpperCase(),
      className: '',
      textContent: '',
      style: {},
      dataset: {},
      disabled: false,
      hidden: false,
      addEventListener() {},
      inert: false,
      children,
      classList: {add() {}, remove() {}, contains: () => true, toggle() {}},
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: k => attrs.get(k) ?? null,
      removeAttribute: k => attrs.delete(k),
      toggleAttribute: (k, on) => { if (on) attrs.set(k, ''); else attrs.delete(k); },
      append: (...nodes) => { for (const n of nodes) if (n && typeof n === 'object') children.push(n); },
      appendChild: n => { children.push(n); return n; },
      replaceChildren: (...nodes) => { children.length = 0; for (const n of nodes) if (n && typeof n === 'object') children.push(n); },
      addEventListener: (t, fn) => listeners.set(t, fn),
      click: () => listeners.get('click')?.({preventDefault() {}}),
      focus: () => {},
      remove: () => {},
      querySelector: sel => {
        const walk = list => {
          for (const c of list) {
            if (sel === '.notes-sync-body' && c.className === 'notes-sync-body') return c;
            if (sel.startsWith('[data-sync-key="') && c.dataset?.syncKey === sel.slice(16, -2)) return c;
            const found = walk(c.children || []);
            if (found) return found;
          }
          return null;
        };
        return walk(children);
      },
      querySelectorAll: () => [],
    };
    return el;
  };

  const bodyEl = makeEl('div');
  bodyEl.className = 'notes-sync-body';
  const titleEl = makeEl('div');
  titleEl.className = 'settings-section__title';
  const overlayEl = makeEl('dialog');
  overlayEl.id = 'notes-sync-overlay';
  const closeEl = makeEl('button');
  overlayEl.querySelector = sel => sel === '.notes-sync-body' ? bodyEl : sel === '.settings-section__title' ? titleEl : sel === '.notes-sync-close' ? closeEl : bodyEl.querySelector(sel);

  const ctx = vm.createContext({
    URL, URLSearchParams, DOMException, TextDecoder, TextEncoder, setTimeout, clearTimeout, Promise, addEventListener() {},
    location: {href: 'https://rapier.website/notes', origin: 'https://rapier.website', pathname: '/notes', hash: ''},
    history: {replaceState() {}},
    navigator: {onLine: true},
    sessionStorage: {getItem: () => null, setItem() {}, removeItem() {}},
    document: {
      hidden: false,
      body: makeEl('body'),
      addEventListener() {},
      createElement: makeEl,
      getElementById: id => id === 'notes-sync-overlay' ? overlayEl : null,
      querySelector: () => null,
    },
    window: {addEventListener() {}},
    RapierStorage: {scope: ''},
    RapierPlatform: {environment: {id: 'web', native: false}},
    _rapierBootFactsPublished: Promise.resolve(),
    _rapierBootPathAndQuery: () => '/notes',
    _rapierNotes: {index: {notes: {}, folderDeviceId: 'dev1'}, syncState: null},
    _rapierNotesStore: {
      folder: {store: {read: async () => null}},
      kind: async () => 'opfs',
      settle: async () => {},
    },
    _rapierNotesReady: async () => {},
    _rapierNotesFlush: async () => ({}),
    _rapierNotesFolderChanged: async () => {},
    _rapierNotesIsLocked: () => false,
    _rapierNotesSyncBoxWear: () => {},
    openDialog: () => {},
    closeDialog: () => {},
    showToast: () => {},
    renderSettings: () => {},
    _rapierProgressOver: () => ({
      open: ({label}) => {
        openedLabels.push(label);
        return {set() {}, end() {}};
      },
    }),
    RapierNotesSyncSession: {
      WEB_SYNC_PRO: false,
      PLAIN_DETAIL: 'not private',
      PROVIDERS: {icloud: {label: 'iCloud'}, github: {label: 'GitHub'}},
      OTHER_PROVIDERS: ['github', 'icloud'],
      KEY_PLAIN_PROVIDERS: ['webdav', 's3'],
      KEY_PLAIN_LABELS: {webdav: 'webdav', s3: 's3-compatible storage'},
      syncAvailability: () => ({ready: false, reason: 'soon'}),
      providerUsesSignIn: () => true,
      isOtherProvider: id => id === 'icloud' || id === 'github',
      providerGate: () => ({ready: true, reason: ''}),
      readSyncState: async () => ({}),
      createProviderSession: () => ({
        status: () => ({provider: 'icloud', authorized: false, busy: false, stage: 'signed-out', gate: {ready: true}}),
        inspect: async () => ({provider: 'icloud', authorized: false, busy: false, stage: 'signed-out', gate: {ready: true}}),
        startSignIn: () => new Promise(r => { holdResolve = r; }),
        pause: async () => {},
      }),
    },
  });
  ctx.window.top = ctx.window;
  ctx.globalThis = ctx;
  vm.runInContext(src + '\n;globalThis.__ui = _rapierNotesSyncUi;', ctx);

  ctx.__ui.open({provider: 'icloud'});
  await new Promise(r => setTimeout(r, 40));
  assert.ok(openedLabels.includes('Signing in'), 'Direct Sign in with Apple from Settings must open "Signing in" progress, got: ' + JSON.stringify(openedLabels));
  holdResolve?.('https://idmsa.apple.com/IDMSWebAuth/auth?ckSignInTicket=t1');
  await new Promise(r => setTimeout(r, 20));

  for (const expected of ["'save storage settings': 'Connecting'", "'retry removing access': 'Signing out'", "'stop syncing': 'Stopping sync'", "'sign in to your workspace': 'Signing in'"]) {
    assert.ok(src.includes(expected), 'WAITS must cover ' + expected);
  }
});

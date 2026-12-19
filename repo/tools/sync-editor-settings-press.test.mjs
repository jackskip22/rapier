// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import vm from 'node:vm';

const read = p => readFileSync(new URL('../' + p, import.meta.url), 'utf8');

function extractFunction(src, marker) {
  const start = src.indexOf(marker);
  assert.ok(start >= 0, 'missing marker: ' + marker);
  const bodyOpen = src.indexOf(') {', start);
  assert.ok(bodyOpen >= 0, 'missing body open: ' + marker);
  let depth = 0, began = false;
  for (let i = bodyOpen + 2; i < src.length; i++) {
    const ch = src[i];
    if (ch === '{') { depth++; began = true; }
    else if (ch === '}') {
      depth--;
      if (began && depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error('unbalanced function: ' + marker);
}

test('Editor Settings stays open when _rapierNotesSyncPress answers offline or unavailable', () => {
  const fnSource = extractFunction(read('notes/notes.js'), 'function _rapierNotesSyncPress(');
  let closed = 0, toggled = 0;
  const toasts = [];
  const overlay = {classList: {contains: c => c === 'open'}};
  const ctx = vm.createContext({
    location: {href: 'https://rapier.website/'},
    window: {showDirectoryPicker: undefined},
    navigator: {onLine: false},
    _rapierNotes: {syncState: null},
    _rapierNotesIsLocked: () => false,
    _rapierNotesIsApp: () => false,
    _rapierUi: {refs: {settingsOverlay: overlay}},
    closeDialog: () => { closed++; },
    showToast: msg => { toasts.push(msg); },
    _rapierCfToggle: () => { toggled++; },
  });
  ctx.window.top = ctx.window;
  ctx.globalThis = ctx;
  ctx.RapierPlatform = {environment: {id: 'web', native: false}};
  ctx.RapierNotesSyncSession = {syncAvailability: () => ({ready: false})};
  vm.runInContext(fnSource, ctx);

  ctx._rapierNotesSyncPress({});
  assert.equal(closed, 0, 'Settings must stay open when Cloudflare is coming soon');
  assert.deepEqual(toasts.splice(0), ['sign in with cloudflare will be available soon.']);

  ctx._rapierNotesSyncPress({provider: 'icloud'});
  assert.equal(closed, 0, 'Settings must stay open when tapping Sign in with Apple offline');
  assert.deepEqual(toasts.splice(0), ['You\u2019re offline.']);

  ctx._rapierNotesSyncPress({others: true});
  assert.equal(closed, 0, 'Settings must stay open when tapping other sync options offline without folder picker');
  assert.deepEqual(toasts.splice(0), ['You\u2019re offline.']);

  ctx.navigator.onLine = true;
  ctx._rapierNotesSyncPress({provider: 'icloud'});
  assert.equal(closed, 1, 'Settings closes when opening Sync sheet online');
  assert.equal(toggled, 1);
});

test('Cold Editor Settings door keeps Settings open on unavailable Cloudflare or offline tap', async () => {
  const doorSource = read('notes/door.js');
  const listeners = [];
  let closed = 0, partFetches = 0;
  const toasts = [];
  const overlay = {classList: {contains: c => c === 'open'}};
  let syncPressImpl = null;
  const ctx = vm.createContext({
    location: {hash: '', pathname: '/', search: '', href: 'https://rapier.website/'},
    history: {replaceState() {}, state: null},
    document: {
      documentElement: {classList: {toggle() {}}, append() {}},
      body: {classList: {toggle() {}}},
      getElementById: () => null,
      querySelector: () => null,
      addEventListener: (type, fn) => { if (type === 'click') listeners.push(fn); },
    },
    window: {addEventListener() {}, showDirectoryPicker: undefined},
    navigator: {onLine: false},
    RapierPreferences: {read: () => 'editor'},
    _rapierBareLaunch: () => true,
    _rapierPartAvailable: () => true,
    _rapierPartWait: async () => {},
    _rapierBootFactsPublished: Promise.resolve(),
    _rapierNotesPart: null,
    _rapierUi: {refs: {settingsOverlay: overlay}},
    closeDialog: () => { closed++; },
    showToast: msg => { toasts.push(msg); },
    _rapierPartReady: async () => {
      partFetches++;
      if (!ctx.navigator.onLine) return false;
      ctx._rapierNotesPart = {
        open: () => {},
        syncPress: opts => syncPressImpl(opts),
      };
      return true;
    },
  });
  ctx.window.self = ctx.window;
  ctx.window.top = ctx.window;
  ctx.globalThis = ctx;
  ctx.RapierPlatform = {environment: {id: 'web', native: false, android: false, network: true}};
  vm.runInContext(doorSource, ctx);
  assert.ok(listeners.length >= 1, 'door click listener registered');

  const tap = action => listeners[0]({target: {closest: sel => sel === `[data-action="${action}"]` ? {} : null}});

  tap('notes-sync-apple');
  await new Promise(r => setTimeout(r, 10));
  assert.equal(closed, 0, 'Settings stays open on offline cold Apple tap');
  assert.deepEqual(toasts.splice(0), ['You\u2019re offline.']);
  assert.equal(partFetches, 0, 'Does not attempt network part download while offline for online-only provider');

  ctx.navigator.onLine = true;
  syncPressImpl = () => { toasts.push('sign in with cloudflare will be available soon.'); };
  tap('notes-sync');
  await new Promise(r => setTimeout(r, 10));
  assert.equal(closed, 0, 'door.js leaves Settings open so syncPress only closes it when opening the Sync sheet');
  assert.deepEqual(toasts.splice(0), ['sign in with cloudflare will be available soon.']);
});

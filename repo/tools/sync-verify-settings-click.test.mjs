// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import vm from 'node:vm';
import {syncAvailability} from '../notes/sync-config.mjs';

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

test('Cloudflare #sync-verify un-fades button and admits Settings click after /notes URL publication', () => {
  const notesSrc = read('notes/notes.js');
  const syncUiSrc = read('notes/sync-ui.js');
  assert.ok(syncUiSrc.includes('verification:'), 'sync-ui must expose verification state');

  const wearFn = extractFunction(notesSrc, 'function _rapierNotesSyncBoxWear(');
  const pressFn = extractFunction(notesSrc, 'function _rapierNotesSyncPress(');
  const cfConfig = {
    clientId: 'as616-cloudflare-public',
    redirectUri: 'https://rapier.website/notes',
    scopes: ['workers-scripts.write', 'account-settings.read', 'offline_access'],
    browserRoundTripVerified: false,
  };

  let verifiedDoor = false, openedSync = 0;
  const toasts = [];
  const btn = {
    style: {opacity: '.45'},
    dataset: {},
    hidden: false,
    classList: {add() {}},
    replaceChildren() {},
    appendChild() {},
  };

  const ctx = vm.createContext({
    location: {href: 'https://rapier.website/notes', hash: ''},
    window: {},
    navigator: {onLine: true},
    document: {querySelectorAll: () => [btn]},
    _rapierNotes: {syncState: null},
    _rapierNotesSyncFacts: () => ({connected: false, plain: false, at: 0, service: '', app: false}),
    _rapierNotesSyncShown: () => true,
    _rapierNotesSyncMarkWear: () => {},
    _rapierNotesEl: (_tag, cls, txt) => ({cls, txt}),
    _rapierNotesBackupWhen: () => '',
    _rapierNotesIsLocked: () => false,
    _rapierNotesIsApp: () => false,
    _rapierNotesSyncUi: {verification: () => verifiedDoor},
    _rapierUi: {refs: {}},
    closeDialog: () => {},
    showToast: msg => { toasts.push(msg); },
    _rapierCfToggle: () => { openedSync++; },
  });
  ctx.window.top = ctx.window;
  ctx.globalThis = ctx;
  ctx.RapierPlatform = {environment: {id: 'web', native: false}};
  ctx.RapierNotesSyncSession = {
    syncAvailability: opts => syncAvailability(opts, cfConfig),
  };
  vm.runInContext(wearFn + '\n' + pressFn, ctx);

  ctx._rapierNotesSyncBoxWear(btn);
  assert.equal(btn.style.opacity, '.45');
  ctx._rapierNotesSyncPress({});
  assert.equal(openedSync, 0);
  assert.deepEqual(toasts.splice(0), ['sign in with cloudflare will be available soon.']);

  verifiedDoor = true;
  ctx._rapierNotesSyncBoxWear(btn);
  assert.equal(btn.style.opacity, '');
  ctx._rapierNotesSyncPress({});
  assert.equal(openedSync, 1);
  assert.deepEqual(toasts, []);
});

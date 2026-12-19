#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only

import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import { readFile } from 'node:fs/promises';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const defaultRoot = fs.existsSync(join(here, '../tools/parts.mjs'))
  ? resolve(here, '..')
  : resolve(here, '../source/repo');
const root = resolve(process.argv[2] || defaultRoot);

const { PARTS } = await import(pathToFileURL(join(root, 'tools/parts.mjs')).href);
const { inspect } = await import(pathToFileURL(join(root, 'tools/size-ledger.mjs')).href);

const reviewPart = PARTS.find(part => part.id === 'review');
assert(reviewPart, 'tools/parts.mjs must declare the review part');
assert(!reviewPart.fetched, 'the review part must be carried in saved copies, not marked fetched');
assert.deepEqual(
  reviewPart.scripts,
  ['agent/comments-ui.js', 'editor/changes-draw.js', 'editor/changes.js', 'editor/seen-margin.js'],
  'review part owns agent/comments-ui.js, editor/changes-draw.js, editor/changes.js, and editor/seen-margin.js'
);
assert.deepEqual(reviewPart.styles, ['rapier-changes-style'], 'review part owns rapier-changes-style');

const gradleSrc = await readFile(join(root, 'android/app/build.gradle.kts'), 'utf8');
assert(gradleSrc.includes('"rapier-review-*.txt"'), 'android/app/build.gradle.kts must stage rapier-review-*.txt');

const pageHtml = await readFile(join(root, 'rapier.html'), 'utf8');
const artifact = inspect(pageHtml);
const coreEditor = artifact.text('rapier-editor.js');
const coreStyles = JSON.parse(artifact.text('rapier-styles.json'));
assert(!coreStyles.some(row => row.id === 'rapier-changes-style'), 'rapier-changes-style must not remain in core rapier-styles.json');
assert(!coreEditor.includes('rapier-changes-deleted-drawing'), 'editor/changes-draw.js implementation must not remain in core rapier-editor.js');
assert(!coreEditor.includes('rapier-changes-away__count'), 'editor/changes.js implementation must not remain in core rapier-editor.js');
assert(!coreEditor.includes('Discard saved draft'), 'agent/comments-ui.js implementation must not remain in core rapier-editor.js');

const portablePath = join(root, 'dist/chatgpt/rapier.html');
if (fs.existsSync(portablePath)) {
  const portableHtml = await readFile(portablePath, 'utf8');
  assert(portableHtml.includes('id="rapier-part-review"'), 'saved all-parts copy must carry id="rapier-part-review" inline');
}

const doorPath = join(root, 'editor/review-door.js');
assert(fs.existsSync(doorPath), 'editor/review-door.js must exist in core');
const doorSrc = await readFile(doorPath, 'utf8');
const shareSrc = await readFile(join(root, 'editor/share.js'), 'utf8');
const shareLoop = shareSrc.match(/for \(const id of \[([^\]]*'structure'[^\]]*)\]\)/);
assert(shareLoop && /'review'/.test(shareLoop[1]) && shareSrc.includes('RapierParts.has(id)') && shareSrc.includes('RapierParts.element(id'), 'editor/share.js must carry review part in Share');
const wrapSrc = await readFile(join(root, 'skills/rapier-html/wrap.mjs'), 'utf8');
assert(wrapSrc.includes("'rapier-part-review'"), 'skills/rapier-html/wrap.mjs carry() must keep the review part in a saved page');

let needCalls = 0;
let partLoaded = false;
let ledgerRows = [];
let docText = '# Plain Note\n\nSingle-author text.\n';
let projectedRows = null;

const realChangesStub = {
  current: async () => ({ ok: true, places: [{ key: 'p1' }] }),
  show: async key => ({ ok: true, key }),
  next: async () => ({ ok: true }),
  done: () => {},
  undo: async () => ({ outcome: 'applied' }),
  close: () => {},
  schedule: () => {},
  reset: () => {},
  presence: () => {},
  locate: () => {},
};
const realCommentsStub = {
  project: rows => { projectedRows = rows; },
  open: async () => true,
  keepDraft: () => true,
};

const sandbox = {
  console,
  setTimeout: fn => { fn(); return 1; },
  clearTimeout() {},
  Promise,
  Object,
  Array,
  String,
  Boolean,
  Error,
  rapier: {
    identity: { authority: 'doc-1', epoch: 1 },
    revision: { settled: 1, generation: 1 },
    undo: { get ledger() { return ledgerRows; } },
    document: { source: { contains: needle => docText.includes(needle) } },
    review: { seen: null },
  },
  _rapierPendingSource: () => null,
  _rapierSourceText: () => docText,
  _rapierReviewText: seen => seen?.text ?? null,
  _rapierLive: { active: () => false, author: () => null },
  RapierParts: {
    has: id => id === 'review',
    ready: id => id === 'review' && partLoaded,
    sealed: () => false,
    need: async id => {
      assert.equal(id, 'review');
      needCalls++;
      if (!partLoaded) {
        partLoaded = true;
        sandbox.RapierChangesDraw = { currentPlaces: () => [] };
        sandbox.RapierChanges = realChangesStub;
        sandbox.RapierCommentsUI = realCommentsStub;
      }
    },
    element: async (id, opts = {}) => {
      assert.equal(id, 'review');
      if (opts.availableOnly && !partLoaded) {
        throw Object.assign(new Error('part unavailable offline'), { bundleFetchUnavailable: true });
      }
      return '<script type="application/rapier-runtime" id="rapier-part-review">packed</script>\n';
    },
  },
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
const ctx = vm.createContext(sandbox);

vm.runInContext(doorSrc, ctx);
assert(sandbox.RapierChanges, 'door installs RapierChanges stub');
assert(sandbox.RapierCommentsUI, 'door installs RapierCommentsUI stub');
assert.equal(needCalls, 0, 'review part is not fetched at startup');

sandbox.RapierChanges.reset();
sandbox.RapierChanges.schedule();
sandbox.RapierChanges.locate();
sandbox.RapierChanges.close();
sandbox.RapierChanges.presence(null);
assert.equal(sandbox.RapierCommentsUI.keepDraft(), true);
sandbox.RapierCommentsUI.project([]);
assert.equal(needCalls, 0, 'plain first open must never fetch the review part');

ledgerRows = [{ transaction: { actor: { kind: 'agent', id: 'guide' } } }];
sandbox.RapierChanges.schedule();
await new Promise(r => setImmediate(r));
assert.equal(needCalls, 1, 'agent act triggers first-use fetch of review part');
assert.equal(partLoaded, true, 'review part loaded');
assert.equal(sandbox.RapierChanges, realChangesStub, 'real RapierChanges installed');
assert.equal(sandbox.RapierCommentsUI, realCommentsStub, 'real RapierCommentsUI installed');

partLoaded = false;
const offlineHtml = await sandbox.RapierParts.element('review', { availableOnly: true }).catch(err => {
  if (err?.bundleFetchUnavailable === true) return null;
  throw err;
});
assert.equal(offlineHtml, null, 'offline unfetched Share resolves null without failing');
const onlineHtml = await sandbox.RapierParts.element('review', { availableOnly: false });
assert(onlineHtml.includes('id="rapier-part-review"'), 'online Share carries rapier-part-review');

console.log('review part check passed: out of core page, silent on first open, loads on first use, carried in saved copies and Share');

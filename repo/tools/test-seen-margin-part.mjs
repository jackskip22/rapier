#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {fileURLToPath, pathToFileURL} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');

const {PARTS} = await import(pathToFileURL(path.join(root, 'tools/parts.mjs')).href);
const {inspect} = await import(pathToFileURL(path.join(root, 'tools/size-ledger.mjs')).href);
const {EXTRACTED_PARTS} = await import(pathToFileURL(path.join(root, 'tools/check-satellite-support.mjs')).href);

test('Row 4 manifest: review part owns editor/seen-margin.js and remains carried', () => {
  const review = PARTS.find(part => part.id === 'review');
  assert(review, 'tools/parts.mjs must declare the review part');
  assert.equal(review.fetched, undefined, 'review part must remain carried');
  assert(review.scripts.includes('editor/seen-margin.js'), 'review part must own editor/seen-margin.js');
  assert(EXTRACTED_PARTS.includes('editor/review-door.js'), 'EXTRACTED_PARTS must include editor/review-door.js');
  assert(
    EXTRACTED_PARTS.indexOf('editor/review-door.js') < EXTRACTED_PARTS.indexOf('editor/seen-margin.js'),
    'editor/review-door.js must precede editor/seen-margin.js in EXTRACTED_PARTS'
  );
});

test('Row 4 built artifact: rapier.html drops seen-margin projection and observer from core', () => {
  const pageHtml = fs.readFileSync(path.join(root, 'rapier.html'), 'utf8');
  assert.deepEqual(pageHtml.match(/id="rapier-part-[a-z0-9-]*"/g) || [], []);

  const artifact = inspect(pageHtml);
  const coreEditor = artifact.text('rapier-editor.js');

  assert(!coreEditor.includes('.block-sleep-group > [data-seen-unit]'), 'seen-margin IntersectionObserver selector must be out of core rapier-editor.js');
  assert(!coreEditor.includes('seenUnit'), 'seen-margin dataset.seenUnit projection must be out of core rapier-editor.js');

  const portablePath = path.join(root, 'dist/chatgpt/rapier.html');
  if (fs.existsSync(portablePath)) {
    const portableHtml = fs.readFileSync(portablePath, 'utf8');
    assert(portableHtml.includes('id="rapier-part-review"'), 'saved copy carries id="rapier-part-review"');
  }
});

test('Row 4 VM behavior: single-author typing never loads review, while non-human edit loads seen-margin without losing transactions', async () => {
  const doorSrc = fs.readFileSync(path.join(root, 'editor/review-door.js'), 'utf8');
  const seenMarginSrc = fs.readFileSync(path.join(root, 'editor/seen-margin.js'), 'utf8');

  let needCalls = 0;
  let reviewLoaded = false;
  let docText = '# Daily Log\n\nInitial paragraph.\n';
  let ledgerRows = [];
  const announced = [];

  const wrapper2 = {
    dataset: {blockId: '2'},
    isConnected: true,
    getBoundingClientRect: () => ({top: 40, bottom: 80, height: 40}),
  };
  const editorHost = {
    getBoundingClientRect: () => ({top: 0, bottom: 600, height: 600}),
    querySelectorAll: sel => sel.includes('data-seen-unit') && wrapper2.dataset.seenUnit ? [wrapper2] : [],
  };

  const sandbox = {
    console, Date, Math, Set, Map, Object, Array, String, Number, Boolean, Promise, Error,
    IntersectionObserver: class { observe() {} disconnect() {} },
    setTimeout: (fn, ms = 0) => { if (ms < 500) setImmediate(fn); return 1; },
    clearTimeout() {},
    srAnnounce: msg => announced.push(msg),
    _rapierNow: () => 5000,
    _rapierReviewRoot: (name, meta = null) => ({name: String(name || ''), ...(meta || {})}),
    _rapierHistoryStateId: () => 'state-1',
    _rapierJournalTextAt: () => null,
    _rapierTextIntegrity: s => ({chars: s.length, fnv: 'f', adler: 'a'}),
    _rapierSpliceHash: s => 'h:' + s.length + ':' + s.slice(0, 8),
    _rapierPendingSource: () => null,
    _rapierHistoryIsComplete: () => true,
    _rapierMutationBarrierActive: () => false,
    _rapierSourceText: () => docText,
    _rapierGetCanonicalText: () => docText,
    _rapierBodyOffsetOfCanonical: n => n,
    _rapierMarkdownRangeBlockIndices: () => ({first: 1, last: 1}),
    _blockWrapperChildren: () => [{dataset: {blockId: '1'}}, wrapper2],
    _rapierBlockWrapperById: id => String(id) === '2' ? wrapper2 : {dataset: {blockId: '1'}, getBoundingClientRect: () => ({top: 0, bottom: 30, height: 30})},
    _RAPIER_COMPARE_TIMEOUT_MS: 2000,
    _rapierCompareAdmission: (a, b) => ({same: a === b, oldCount: 2, newCount: 3}),
    _rapierCompareTakeWorker: async () => { throw new Error('no worker'); },
    _rapierCompareGiveWorker() {},
    _rapierCompareWorkerMain: () => ({status: 'ok', hunks: [{newStart: 3, rows: [{type: 'add', newLine: 3, afterFrom: 14, text: 'Added by agent.'}]}]}),
    _rapierCompareOnPage: (_alive, _req, finish) => finish({
      status: 'ok',
      hunks: [{newStart: 3, rows: [{type: 'add', newLine: 3, afterFrom: 14, text: 'Added by agent.'}]}],
    }),
    RapierJournalRecords: {journalOperations: () => []},
    _rapierLive: {active: () => false, author: () => null},
    rapier: {
      identity: {authority: 'doc-s', epoch: 1},
      revision: {settled: 1, generation: 1},
      undo: {get ledger() { return ledgerRows; }},
      composition: {block: null, source: null},
      compare: {active: false},
      view: {mode: 'edit'},
      document: {
        docKind: 'markdown',
        filename: 'log.md',
        codeLang: '',
        source: {contains: s => docText.includes(s)},
      },
      review: {seen: null, moved: new Map(), shown: new Map(), decided: null},
    },
    window: {addEventListener() {}, removeEventListener() {}},
    document: {
      documentElement: {classList: {contains: () => false}},
      getElementById: id => id === 'editor-blocks' ? editorHost : null,
      querySelectorAll: () => wrapper2.dataset.seenUnit ? [wrapper2] : [],
    },
    RapierParts: {
      has: id => id === 'review',
      ready: id => id === 'review' && reviewLoaded,
      sealed: () => false,
      need: async id => {
        assert.equal(id, 'review');
        needCalls++;
        if (!reviewLoaded) {
          reviewLoaded = true;
          sandbox.RapierChanges = {schedule() {}, reset() {}, close() {}, locate() {}, presence() {}};
          sandbox.RapierCommentsUI = {project() {}, open: async () => true, keepDraft: () => true};
          vm.runInContext(seenMarginSrc, ctx);
        }
      },
    },
  };
  sandbox.globalThis = sandbox;
  sandbox.window.RapierParts = sandbox.RapierParts;

  const ctx = vm.createContext(sandbox);
  vm.runInContext(doorSrc, ctx);

  sandbox.rapier.review.seen = vm.runInContext("_rapierSeenRecord('# Daily Log\\n\\nInitial paragraph.\\n', 'log.md', {revision: 1, generation: 1})", ctx);
  vm.runInContext('_rapierSeenSpend()', ctx);
  assert.equal(vm.runInContext('_rapierSeenAwaiting()', ctx), false);

  docText = '# Daily Log\n\nInitial paragraph edited by person.\n';
  ledgerRows = [{transaction: {actor: {kind: 'human', id: 'local'}, operation: 'document.edit'}}];
  vm.runInContext("_rapierSeenRecordTransaction({actor: {kind: 'human', id: 'local'}, transport: 'platform', affectedBlockIds: ['1']})", ctx);
  await new Promise(r => setImmediate(r));
  assert.equal(needCalls, 0, 'single-author human typing must never fetch review part');
  assert.equal(vm.runInContext('_rapierSeenAwaiting()', ctx), false);

  docText = '# Daily Log\n\nAdded by agent.\n';
  ledgerRows.push({transaction: {actor: {kind: 'agent', id: 'claude'}, operation: 'document.edit'}});
  vm.runInContext("_rapierSeenRecordTransaction({actor: {kind: 'agent', id: 'claude'}, transport: 'webmcp', affectedBlockIds: ['2']})", ctx);
  assert.equal(sandbox.rapier.review.moved.has('2'), true, 'door records non-human transaction immediately before part finishes loading');
  assert.equal(vm.runInContext('_rapierSeenAwaiting()', ctx), true);

  await new Promise(r => setImmediate(r));
  await new Promise(r => setImmediate(r));
  assert(needCalls >= 1, 'non-human transaction loads review part on first use');
  assert.equal(reviewLoaded, true);
  assert.equal(wrapper2.dataset.seenUnit, '2', 'seen-margin projects data-seen-unit onto changed block after loading');
  assert(announced.includes('Agent changed the document.'), 'screen-reader announcement preserved');
});

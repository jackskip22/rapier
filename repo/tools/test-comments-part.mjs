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

const {PARTS, PART_IDS} = await import(pathToFileURL(path.join(root, 'tools/parts.mjs')).href);
const {inspect, modules} = await import(pathToFileURL(path.join(root, 'tools/size-ledger.mjs')).href);

test('Row 3 manifest: review part owns RapierComments and RapierCommentDrafts in valid part dependency order', () => {
  const review = PARTS.find(part => part.id === 'review');
  const sheets = PARTS.find(part => part.id === 'sheets');
  const word = PARTS.find(part => part.id === 'word');
  const agent = PARTS.find(part => part.id === 'agent');
  assert(review && sheets && word && agent);
  assert.equal(review.fetched, undefined, 'review part must remain carried');
  assert.equal(review.globals.RapierComments, 'agent/comments.mjs');
  assert.equal(review.globals.RapierCommentDrafts, 'agent/comment-drafts.mjs');
  assert.equal(sheets.globals.RapierCommentDrafts, undefined, 'sheets part must no longer duplicate RapierCommentDrafts');

  const diffIdx = PART_IDS.indexOf('diff');
  const reviewIdx = PART_IDS.indexOf('review');
  const wordIdx = PART_IDS.indexOf('word');
  const agentIdx = PART_IDS.indexOf('agent');
  assert(diffIdx >= 0 && diffIdx < reviewIdx, 'diff must precede review in PARTS');
  assert(reviewIdx < wordIdx, 'review must precede word in PARTS');
  assert(reviewIdx < agentIdx, 'review must precede agent in PARTS');
  assert(word.needs.includes('review'), 'word must declare review in needs');
  assert(agent.needs.includes('diff') && agent.needs.includes('review'), 'agent must declare diff and review in needs');

  const liveMergeSrc = fs.readFileSync(path.join(root, 'kernel/live-merge.mjs'), 'utf8');
  assert(!liveMergeSrc.includes("from '../agent/comments.mjs'"), 'kernel/live-merge.mjs must import portable comment helpers from spec/md-comments.mjs');
  assert(liveMergeSrc.includes("from '../spec/md-comments.mjs'"));
});

test('Row 3 built artifact: rapier.html drops agent/comments.mjs, agent/comment-index.mjs, and agent/comment-drafts.mjs from core', () => {
  const pageHtml = fs.readFileSync(path.join(root, 'rapier.html'), 'utf8');
  assert.deepEqual(pageHtml.match(/id="rapier-part-[a-z0-9-]*"/g) || [], []);

  const artifact = inspect(pageHtml);
  const coreShared = artifact.text('rapier-shared.js');
  assert(!coreShared.includes('modules["agent/comments.mjs"]='), 'agent/comments.mjs must be out of core rapier.html');
  assert(!coreShared.includes('modules["agent/comment-index.mjs"]='), 'agent/comment-index.mjs must be out of core rapier.html');
  assert(!coreShared.includes('modules["agent/comment-drafts.mjs"]='), 'agent/comment-drafts.mjs must be out of core rapier.html');
  assert(coreShared.includes('modules["spec/md-comments.mjs"]='), 'spec/md-comments.mjs must remain in core');

  const portablePath = path.join(root, 'dist/chatgpt/rapier.html');
  if (fs.existsSync(portablePath)) {
    const portableHtml = fs.readFileSync(portablePath, 'utf8');
    assert(portableHtml.includes('id="rapier-part-review"'), 'saved copy carries id="rapier-part-review"');
  }
});

test('Row 3 VM and module behavior: plain Markdown stays silent while <!-- md-comments:v1 loads review and parses threads', async () => {
  const commentsMod = await import(pathToFileURL(path.join(root, 'agent/comments.mjs')).href);
  const draftsMod = await import(pathToFileURL(path.join(root, 'agent/comment-drafts.mjs')).href);
  const doorSrc = fs.readFileSync(path.join(root, 'editor/review-door.js'), 'utf8');

  let needCalls = 0;
  let reviewLoaded = false;
  let docText = '# Clean Document\n\nNo comment markers here.\n';

  const sandbox = {
    console,
    setTimeout: fn => { fn(); return 1; },
    clearTimeout() {},
    Promise, Object, Array, String, Number, Boolean, Map, Set, Error,
    rapier: {
      identity: {authority: 'doc-c', epoch: 1},
      revision: {settled: 1, generation: 1},
      undo: {ledger: []},
      document: {
        docKind: 'markdown',
        source: {
          contains: s => docText.includes(s),
          read: () => docText,
          readSlice: (a = 0, b = docText.length) => docText.slice(a, b),
          length: docText.length,
        },
      },
      review: {seen: null, moved: new Map(), shown: new Map(), decided: null},
    },
    _rapierPendingSource: () => null,
    _rapierSourceText: () => docText,
    _rapierLive: {active: () => false, author: () => null},
    RapierParts: {
      has: id => id === 'review',
      ready: id => id === 'review' && reviewLoaded,
      sealed: () => false,
      need: async id => {
        assert.equal(id, 'review');
        needCalls++;
        if (!reviewLoaded) {
          reviewLoaded = true;
          sandbox.RapierComments = commentsMod;
          sandbox.RapierCommentDrafts = draftsMod;
          sandbox.RapierChanges = {schedule() {}, reset() {}, close() {}, locate() {}, presence() {}};
          sandbox.RapierCommentsUI = {project() {}, open: async () => true, keepDraft: () => true};
        }
      },
    },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  const ctx = vm.createContext(sandbox);
  vm.runInContext(doorSrc, ctx);

  assert.equal(sandbox.RapierComments, undefined, 'RapierComments is absent before review loads');
  sandbox.RapierChanges.reset();
  sandbox.RapierChanges.schedule();
  assert.equal(needCalls, 0, 'marker-free Markdown document must never fetch review part');

  const baseBody = '# Proposal\n\nKey sentence to review.\n';
  const anchor = commentsMod.commentAnchor('text', 12, 35, baseBody, {record: null});
  const writeRow = commentsMod.writeComments(baseBody, [{
    id: 'thr_1',
    anchor,
    resolved: false,
    messages: [{id: 'msg_1', text: 'Tighten this line.', author: {kind: 'human', name: 'Alex'}, createdAt: 1700000000000}],
  }]);
  docText = baseBody.slice(0, writeRow.pos) + writeRow.inserted + baseBody.slice(writeRow.pos + writeRow.removed.length);

  sandbox.RapierChanges.schedule();
  await new Promise(r => setImmediate(r));
  assert.equal(needCalls, 1, 'Markdown with <!-- md-comments:v1 fetches review part on demand');
  assert.equal(sandbox.RapierComments, commentsMod);
  const parsed = sandbox.RapierComments.parseComments(docText);
  const threads = sandbox.RapierComments.commentThreads(docText, parsed);
  assert.equal(threads.length, 1);
  assert.equal(threads[0].messages[0].text, 'Tighten this line.');

  const mapStore = new Map();
  const draftStore = sandbox.RapierCommentDrafts.createCommentDraftStore({
    getItem: k => mapStore.get(k) ?? null,
    setItem: (k, v) => mapStore.set(k, String(v)),
    removeItem: k => mapStore.delete(k),
    get length() { return mapStore.size; },
    key: i => [...mapStore.keys()][i] ?? null,
  });
  assert.equal(draftStore.write('tab:doc-c', {documentId: 'doc-c', filename: 'proposal.md', text: 'Draft reply', recipient: '', replyId: 'thr_1', target: 'document'}), true);
  assert.equal(draftStore.read('tab:doc-c').text, 'Draft reply');
});

test('FAULT-1: _rapierCommitSourceProjection keeps source, comment anchors, ledger, and font prepare in sync on documents with <!-- md-comments:v1 -->', async () => {
  const commentsMod = await import(pathToFileURL(path.join(root, 'agent/comments.mjs')).href);
  const ledgerMod = await import(pathToFileURL(path.join(root, 'kit/rapier-ledger.mjs')).href);
  const drawFonts = await import(pathToFileURL(path.join(root, 'draw/font.mjs')).href);
  const docFontsSpec = await import(pathToFileURL(path.join(root, 'spec/document-fonts.mjs')).href);
  const docSettingsSpec = await import(pathToFileURL(path.join(root, 'spec/document-settings.mjs')).href);
  const mdMarksSpec = await import(pathToFileURL(path.join(root, 'spec/md-marks.mjs')).href);
  const {materializeDocumentFonts} = await import(pathToFileURL(path.join(root, 'editor/document-fonts.mjs')).href);
  const {PREFERENCE_DEFINITIONS} = await import(pathToFileURL(path.join(root, 'shell/preferences.mjs')).href);
  const markdownitMod = await import(pathToFileURL(path.join(root, 'shell/vendor/markdown-it-15.0.3.es2022.umd.js')).href);
  const markdownit = markdownitMod.default || globalThis.markdownit;
  const md = mdMarksSpec.typography.install(markdownit({html: true}));

  const actionsSrc = fs.readFileSync(path.join(root, 'layout/actions.js'), 'utf8');
  const fontsSrc = fs.readFileSync(path.join(root, 'editor/fonts.js'), 'utf8');
  const sourceStoreSrc = fs.readFileSync(path.join(root, 'editor/source-store.js'), 'utf8');

  const geistBytes = fs.readFileSync(path.join(root, 'shell/fonts/Geist.wght400-700.woff2'));
  const geistFont = (await drawFonts.importFonts([{name: 'Geist.woff2', bytes: geistBytes}])).fonts[0];
  const family = geistFont.family || geistFont.name;

  const baseDoc = `# Report\n\n<span style="font-family:${family}">Opening</span> paragraph with commented words.\n`;
  const withFont = await materializeDocumentFonts(baseDoc, {parser: md, catalog: [geistFont]});
  const docBeforeComment = withFont.replace('Opening', 'Opening zebra');
  const targetStart = docBeforeComment.indexOf('commented words');
  const targetEnd = targetStart + 'commented words'.length;
  const anchor = commentsMod.commentAnchor('text', targetStart, targetEnd, docBeforeComment, {record: null});
  const commentRow = commentsMod.writeComments(docBeforeComment, [{
    id: 'thr_f1',
    anchor,
    resolved: false,
    messages: [{id: 'msg_f1', text: 'Check phrasing.', author: {kind: 'human', name: 'Alice'}, createdAt: 1700000000000}],
  }]);
  const editedDoc = docBeforeComment.slice(0, commentRow.pos) + commentRow.inserted + docBeforeComment.slice(commentRow.pos + commentRow.removed.length);

  const shelfAssets = new Map([['font/' + geistFont.id, geistFont]]);
  const localPrefs = new Map();
  let commentProjections = 0;

  const storeCtx = vm.createContext({Object, Array, String, Number, Math, Uint8Array, TextEncoder, TextDecoder});
  storeCtx.globalThis = storeCtx;
  vm.runInContext(sourceStoreSrc, storeCtx);
  const createSource = text => {
    const s = storeCtx.RapierSourceStore.create(text);
    commentsMod.prepareCommentSource(s, {rootAfter: storeCtx.RapierSourceStore.rootAfter});
    return s;
  };

  const rapier = {
    identity: {authority: 'doc-fault1', epoch: 1, loadToken: 1},
    document: {docKind: 'markdown', filename: 'report.md', source: createSource(editedDoc)},
    revision: {settled: 0, generation: 1},
    view: {mode: 'edit', restoreToken: 1},
    composition: {block: false, source: false},
    access: {readOnly: false},
    undo: {ledger: [], branch: [], cursor: 0, earliestRevision: 0, trimReason: ''},
    sourceTransition: {owner: 'test'},
  };

  let resetCalls = 0;
  const ctx = vm.createContext({
    URL, TextDecoder, TextEncoder, Object, Array, Set, Map, Promise, Number, String, Math, Date, queueMicrotask, console,
    md,
    rapier,
    RapierComments: commentsMod,
    RapierCommentsUI: {project() { commentProjections++; }},
    RapierKernel: {imageDeletionSplices: () => [], inkDeletionSplices: () => []},
    RapierMarkdownSpec: {...docFontsSpec, ...docSettingsSpec, ...mdMarksSpec},
    RapierDrawFonts: drawFonts,
    RapierExportFonts: {materializeDocumentFonts},
    RapierStorage: {preferences: PREFERENCE_DEFINITIONS},
    RapierPlatform: {preferences: {ownsStore: false}, pro: {supported: false}},
    RapierPreferences: {
      read: k => localPrefs.get(PREFERENCE_DEFINITIONS[k].key) ?? '',
      write: (k, v) => localPrefs.set(PREFERENCE_DEFINITIONS[k].key, String(v)),
      chosen: k => localPrefs.has(PREFERENCE_DEFINITIONS[k].key),
    },
    localStorage: {
      getItem: k => localPrefs.get(k) ?? null,
      setItem: (k, v) => localPrefs.set(k, String(v)),
      removeItem: k => localPrefs.delete(k),
    },
    FontFace: class { constructor() {} async load() { return this; } },
    _rapierFeatureAllowed: () => true,
    _rapierPersonalStore: {
      ready: Promise.resolve(),
      values: prefix => prefix === 'font/' ? Object.fromEntries([...shelfAssets].map(([k, v]) => [k.slice(5), v])) : {},
      set: async () => {},
      subscribe: () => () => {},
    },
    _rapierApplyDocumentSettings: () => {},
    renderSettings: () => {},
    _rapierUserMutationBlocked: () => false,
    _rapierSettlePendingDocumentChange: () => true,
    _rapierSourceText: () => rapier.document.source.read(),
    _rapierMutationStamp: () => ({
      documentEpoch: rapier.identity.epoch,
      documentAuthority: rapier.identity.authority,
      documentRevision: rapier.revision.settled,
      docGeneration: rapier.revision.generation,
      loadToken: rapier.identity.loadToken,
    }),
    _rapierMutationStampIsCurrent: s => s.documentRevision === rapier.revision.settled && s.loadToken === rapier.identity.loadToken,
    _rapierMutationStampSharesDocument: s => s.documentAuthority === rapier.identity.authority && s.documentEpoch === rapier.identity.epoch,
    _rapierCaptureEditorViewport: () => ({token: 1}),
    _rapierRestoreEditorViewport: () => {},
    _rapierSelectionContext: () => null,
    _rapierSelectionBookmark: () => null,
    _rapierRestoreSelectionBookmark: () => {},
    _rapierAfterImageRetirement: sel => sel,
    _rapierBeginSourceTransitionBusy: () => ({}),
    _rapierEndSourceTransitionBusy: () => {},
    _bumpDocGeneration: () => { rapier.revision.generation++; },
    _rapierArmAutosave: () => {},
    _notifyHistoryState: () => {},
    showToast: () => {},
    _rapierPrefixSuffixDiff: (before, after) => {
      let start = 0;
      while (start < before.length && start < after.length && before[start] === after[start]) start++;
      let endB = before.length, endA = after.length;
      while (endB > start && endA > start && before[endB - 1] === after[endA - 1]) { endB--; endA--; }
      return {pos: start, removed: before.slice(start, endB), inserted: after.slice(start, endA)};
    },
    _rapierCaptureSettledExternalDocument: async () => ({
      canonical: rapier.document.source.read(),
      stamp: ctx._rapierMutationStamp(),
    }),
    _rapierCommitSplices: (splices, options = null) => {
      const config = {...(options || {})};
      let rows = splices.map(r => Object.freeze({pos: Number(r.pos), removed: String(r.removed ?? ''), inserted: String(r.inserted ?? '')}));
      if (config.derive !== false && !config.sourceTransactionId && config.navigation !== false &&
          rapier.document.docKind === 'markdown' && rapier.document.source.contains('md-comments:') && ctx.RapierComments) {
        const extra = ctx.RapierComments.commentSplices(rapier.document.source, rows);
        if (extra.length) rows = rows.concat(extra.map(r => Object.freeze(r)));
      }
      const beforeHash = rapier.document.source.rootId;
      for (const r of rows) rapier.document.source.splice(r.pos, r.removed, r.inserted);
      const afterHash = rapier.document.source.rootId;
      const baseRevision = rapier.revision.settled;
      rapier.revision.settled++;
      const transaction = {
        id: 'tx_' + rapier.revision.settled,
        documentAuthority: rapier.identity.authority,
        baseRevision,
        revision: rapier.revision.settled,
        actor: {kind: 'human', id: 'local'},
        transport: 'platform',
        operation: config.operation || 'edit',
        requestId: null,
        sourceTransactionId: null,
        parent: null,
        reverts: null,
        reapplies: null,
        createdAt: Date.now(),
        beforeHash,
        afterHash,
        affectedBlockIds: [],
      };
      rapier.undo.ledger.push({splices: rows, transaction, beforeHash, afterHash});
      return {transaction, splices: rows};
    },
    _loadMarkdownDoc: async (sourceMarkdown, _filename, _token, options) => {
      if (typeof options.sourceProjectionCommit === 'function' && options.sourceProjectionCommit(sourceMarkdown) !== true) return false;
      if (!(options.sameDocument && sourceMarkdown === rapier.document.source.read())) {
        resetCalls++;
        rapier.document.source = createSource(sourceMarkdown);
      }
      return true;
    },
    window: {getSelection: () => null},
    document: {getElementById: () => null, fonts: {add() {}, delete() {}}},
  });
  ctx.globalThis = ctx;
  vm.runInContext(actionsSrc.slice(0, actionsSrc.indexOf('\nfunction _rapierLayoutEmptyLine(')), ctx);
  vm.runInContext(fontsSrc + '\nglobalThis._rapierDocumentFonts = _rapierDocumentFonts;', ctx);

  const preparedOk = await ctx._rapierDocumentFonts.prepare();
  assert.equal(preparedOk, true, 'font prepare must succeed');
  assert.equal(resetCalls, 0, '_loadMarkdownDoc must not reset source out from under the committed ledger');

  const finalSource = rapier.document.source.read();
  const exported = ledgerMod.exportLedger({
    text: finalSource,
    metadata: {filename: 'report.md', docKind: 'markdown'},
    records: rapier.undo.ledger,
    documentAuthority: rapier.identity.authority,
    revision: rapier.revision.settled,
    root: rapier.document.source.rootId,
    complete: true,
  });
  const read = ledgerMod.readLedger(exported, finalSource);
  assert.equal(read.text, finalSource, 'exported ledger must reverse cleanly from live document');

  const parsed = commentsMod.parseComments(finalSource);
  const threads = commentsMod.commentThreads(finalSource, parsed);
  assert.equal(threads.length, 1);
  assert.equal(threads[0].anchor.status, 'attached', 'comment anchor stays attached after font preparation');
  assert.equal(finalSource.slice(threads[0].anchor.start, threads[0].anchor.end), 'commented words');
  assert.equal(ctx._rapierDocumentFonts.isPrepared(finalSource), true, 'Save isPrepared() check must pass after comment-adjusted font commit');
  assert.ok(commentProjections >= 1, 'comment projection notified');
});

import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import * as History from '../notes/history.mjs';
import {declarations} from './check-satellite-support.mjs';

test('History flushes pending open-note edits before reading versions and diffs against live source', async () => {
  const noteId = 'device:1';
  const entry = {id: noteId, order: 'a', pinned: false, skill: false, archived: false, trashed: false, colour: ''};
  const historyFiles = new Map();
  let manifest = History.emptyManifest(noteId);
  const writeVersion = async (file, text, time) => {
    const rec = await History.recordVersion(manifest, {file, text, entry, reason: 'save', now: time});
    manifest = rec.manifest;
    for (const w of rec.writes) historyFiles.set(w.path || w.name, w.bytes);
    historyFiles.set(History.manifestName(noteId), History.serializeManifest(manifest));
  };
  await writeVersion('Journal.md', '# Journal\n\nOne.\n', 1000);
  await writeVersion('Journal.md', '# Journal\n\nOne.\nTwo.\n', 2000);

  let liveSource = '# Journal\n\nOne.\nTwo.\nThree.\n';
  let flushed = 0;
  const state = {
    current: 'Journal.md',
    compose: true,
    selected: new Set(['Journal.md']),
    index: {notes: {'Journal.md': entry}},
    texts: new Map([['Journal.md', '# Journal\n\nOne.\nTwo.\n']]),
    historyRows: null,
    historyOne: null,
    historyTidied: null,
  };

  const notesSrc = readFileSync(new URL('../notes/notes.js', import.meta.url), 'utf8');
  const actBodyMatch = notesSrc.match(/if \(act === 'history-face'\) \{[\s\S]*?if \(act === 'history-restore'\) \{[\s\S]*?\n\t\}/);
  assert(actBodyMatch, 'found history act block');

  const ctx = vm.createContext({
    Map, Set, Number, String, Promise, Math, Date, Infinity,
    RapierNotesHistory: History,
    _rapierNotes: state,
    _rapierNotesStore: {readHistory: async p => historyFiles.get(p) ?? null},
    _rapierSourceText: () => liveSource,
    _rapierNotesDocumentBound: () => true,
    _rapierNotesFlush: async () => {
      flushed++;
      await writeVersion('Journal.md', liveSource, 3000);
      state.texts.set('Journal.md', liveSource);
    },
    _rapierNotesOpenSheet: () => {},
    _rapierNotesCloseSheet: () => {},
  });
  vm.runInContext(declarations(notesSrc, ['RAPIER_NOTES_DIFF_LINES', '_rapierNotesHistoryOne', '_rapierNotesHistoryPreviews', '_rapierNotesHistoryRead']), ctx);
  vm.runInContext(`async function runAct(act, arg) { const state = _rapierNotes; ${actBodyMatch[0]} }`, ctx);

  await ctx.runAct('history-face');
  assert.equal(flushed, 1, 'history-face flushed pending edit before reading manifest');
  assert.equal(state.historyRows.length, 3, 'all 3 versions including just-typed edit appear in History');

  await ctx.runAct('history-put', state.historyRows.at(-1).id);
  assert(state.historyOne.words.includes('takes away 2 lines'), `diff compares v1 against v3 (2 added lines removed), got: ${state.historyOne.words}`);
});

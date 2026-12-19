import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {declarations} from './check-satellite-support.mjs';
import * as Links from '../notes/links.mjs';
import * as Search from '../notes/search.mjs';
import * as Model from '../notes/model.mjs';

function makeMiniDom() {
  class MiniEl {
    constructor(tag) {
      this.tagName = String(tag).toUpperCase();
      this.className = '';
      this.dataset = {};
      this.attributes = new Map();
      this.children = [];
      this._text = '';
    }
    get textContent() {
      if (this.children.length === 0) return this._text;
      return this.children.map(c => typeof c === 'string' ? c : c.textContent).join('');
    }
    set textContent(v) {
      this.children = [];
      this._text = String(v ?? '');
    }
    setAttribute(k, v) { this.attributes.set(k, String(v)); }
    getAttribute(k) { return this.attributes.get(k) ?? null; }
    appendChild(child) { this.children.push(child); return child; }
    append(...nodes) {
      for (const n of nodes) {
        if (typeof n === 'string') { const s = new MiniEl('#text'); s._text = n; this.children.push(s); }
        else if (n) this.children.push(n);
      }
    }
    walk(out = []) {
      for (const c of this.children) {
        if (c instanceof MiniEl && c.tagName !== '#TEXT') { out.push(c); c.walk(out); }
      }
      return out;
    }
  }
  return {createElement: tag => new MiniEl(tag)};
}

test('Connections omits trashed notes from unlinked mentions and reads unread candidate texts after reload', async () => {
  const document = makeMiniDom();
  const disk = new Map([
    ['Harbor Lighthouse.md', '# Harbor Lighthouse\n\nFoghorn schedule.\n'],
    ['Coastal Log.md', '# Coastal Log\n\nSee [Harbor Lighthouse](Harbor%20Lighthouse.md) at dusk.\n'],
    ['Archived Watch.md', '# Archived Watch\n\nStrong gusts near Harbor Lighthouse tonight.\n'],
    ['Scrapped Draft.md', '# Scrapped Draft\n\nOld mention of Harbor Lighthouse in trash.\n'],
  ]);
  const index = {
    sections: [],
    notes: {
      'Harbor Lighthouse.md': {id: 'device:1', revision: 'r1', trashed: false, archived: false},
      'Coastal Log.md': {id: 'device:2', revision: 'r2', trashed: false, archived: false},
      'Archived Watch.md': {id: 'device:3', revision: 'r3', trashed: false, archived: true},
      'Scrapped Draft.md': {id: 'device:4', revision: 'r4', trashed: true, archived: false},
    },
  };
  const lidx = Links.buildLinkIndex(disk);
  const sidx = Search.buildSearchIndex(disk, index);
  const state = {
    index,
    loadGen: 1,
    current: 'Harbor Lighthouse.md',
    compose: true,
    selected: new Set(['Harbor Lighthouse.md']),
    texts: new Map([
      ['Harbor Lighthouse.md', disk.get('Harbor Lighthouse.md')],
      ['Scrapped Draft.md', disk.get('Scrapped Draft.md')],
    ]),
    titles: new Map(),
  };
  let savedFile = null, savedText = null;
  const ctx = vm.createContext({
    document, Map, Set, Object, Array, String, Number, Promise, Date,
    RapierNotesLinks: Links,
    RapierNotesSearch: Search,
    _rapierNotes: state,
    _rapierNotesModel: () => Model,
    _rapierNotesEl: (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; },
    _rapierNotesReadRow: f => ({key: f, revision: index.notes[f]?.revision || '', bytes: (disk.get(f) || '').length}),
    _rapierNotesTexts: async files => new Map(files.filter(f => disk.has(f)).map(f => [f, disk.get(f)])),
    _rapierNotesTextsComplete: () => true,
    _rapierNotesLibraryChange: () => false,
    _rapierNotesCloseSheet: () => {},
    _rapierNotesOpenNote: async () => {},
    _rapierNotesOpenSheet: () => {},
    _rapierNotesWriteIndex: async () => {},
    _rapierNotesStore: {
      write: async (f, t) => { savedFile = f; savedText = t; disk.set(f, t); },
    },
  });
  const libSrc = readFileSync(new URL('../notes/library.js', import.meta.url), 'utf8');
  vm.runInContext(declarations(libSrc, [
    'RAPIER_NOTES_LIB_MENTION_MIN', '_rapierNotesLib', '_rapierNotesSearchModule', '_rapierNotesLinksModule',
    '_rapierNotesLibraryFresh', '_rapierNotesLibraryLinkIndex', '_rapierNotesLibrarySearchIndex',
    '_rapierNotesLibraryLinksReady', '_rapierNotesLibraryTitle', '_rapierNotesLibraryConnections',
    '_rapierNotesLibraryContext', '_rapierNotesLibraryConnectionsFace', '_rapierNotesLibraryRefit',
    '_rapierNotesLibraryTouch', '_rapierNotesLibraryLinkMention',
  ]), ctx);
  try { vm.runInContext(declarations(libSrc, ['_rapierNotesLibraryPrepareConnections']), ctx); } catch {}
  const lib = vm.runInContext('_rapierNotesLib', ctx);
  lib.from = state.texts;
  lib.generation = state.loadGen;
  lib.lidx = lidx;
  lib.sidx = sidx;
  lib.build = {done: true, pending: new Set(), index: sidx};

  if (typeof ctx._rapierNotesLibraryPrepareConnections === 'function') {
    await ctx._rapierNotesLibraryPrepareConnections('Harbor Lighthouse.md');
  }
  const sheet = document.createElement('div');
  ctx._rapierNotesLibraryConnectionsFace(sheet, 'Harbor Lighthouse.md');

  const allNodes = sheet.walk();
  const connButtons = allNodes.filter(n => n.dataset.notesConnFile).map(b => ({
    act: b.dataset.notesConn,
    file: b.dataset.notesConnFile,
  }));
  assert(!connButtons.some(b => b.file === 'Scrapped Draft.md'), 'trashed note in Recycle Bin must never appear in Connections');
  assert(connButtons.some(b => b.act === 'link' && b.file === 'Archived Watch.md'), 'unread archived note mention must appear in Connections');
  const contexts = allNodes.filter(n => n.className === 'rapier-notes-conn-context');
  assert(contexts.length >= 2, 'both backlink and mention render surrounding context lines');

  const hit = lib.connections.mentions.find(m => m.file === 'Archived Watch.md');
  state.current = null;
  await ctx._rapierNotesLibraryLinkMention('Harbor Lighthouse.md', hit);
  assert.equal(savedFile, 'Archived Watch.md');
  assert(savedText.includes('[[Harbor Lighthouse]]'), 'link it rewrites mention even when note text was not held in state.texts');
});

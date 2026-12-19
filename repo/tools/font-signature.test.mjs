import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../editor/fonts.js', import.meta.url), 'utf8');
const code = source.slice(0, source.indexOf('\n})();') + 6) + '\nglobalThis.__fonts = _rapierDocumentFonts;';

function harness() {
  const calls = {reads: 0, writes: 0, hold: null};
  let assets = [];
  const library = [{id: 'f' + '0'.repeat(24), format: 'ttf', data: 'AA', family: 'A', name: 'a'}];
  const session = {read: async asset => { calls.reads++; return {id: asset.sourceId, family: asset.family}; }};
  const context = {
    console, JSON, Map, Set, Object, Array, Promise, String, Number, Error,
    rapier: {document: {docKind: 'markdown'}, identity: {authority: 'a', epoch: 1, loadToken: 1}},
    md: {}, document: {fonts: {add() {}, delete() {}}}, FontFace: class { constructor() {} async load() { return this; } },
    RapierPreferences: {read: () => '', write() {}, chosen: () => false}, _rapierFeatureAllowed: () => true, showToast() {}, _rapierErrorWords: e => String(e),
    _rapierApplyDocumentSettings() {}, renderSettings() {}, _rapierSourceText: () => '',
    _rapierPersonalStore: {ready: Promise.resolve(), values: () => Object.fromEntries(library.map(f => ['font/' + f.id, f])), removeAsset: async () => {}, subscribe() {}},
    RapierMarkdownSpec: {
      readFontAssets: () => ({assets, refused: []}), fontAssetKey: asset => asset.family + '|' + asset.url,
      readDocumentSettings: () => ({}), documentFontUsage: () => new Map(),
    },
    RapierDrawFonts: {fontSession: () => session, fontMetadata: () => [{}], fontBytes: () => new Uint8Array(), admitFonts: fonts => fonts},
    RapierExportFonts: {materializeDocumentFonts: async () => { calls.writes++; await calls.hold; return ''; }},
    globalThis: null,
  };
  context.globalThis = context;
  vm.runInNewContext(code, vm.createContext(context));
  return {fonts: context.__fonts, calls, set: next => { assets = next; }, library};
}

test('a change to a font asset\'s license, origin or subsetting refreshes the document\'s fonts', async () => {
  const run = harness();
  const asset = {family: 'Body', url: 'https://x.test/a.ttf', sourceId: 'f' + '1'.repeat(24), weightRange: null, axes: null};
  run.set([asset]);
  await run.fonts.refresh('one');
  const first = run.calls.reads;
  assert.ok(first > 0, 'the first refresh reads the asset');
  await run.fonts.refresh('one');
  assert.equal(run.calls.reads, first, 'the same assets read nothing again');
  for (const change of [{license: 'OFL'}, {origin: 'catalog'}, {subsetted: true}]) {
    const before = run.calls.reads;
    run.set([{...asset, ...change}]);
    await run.fonts.refresh('one');
    assert.ok(run.calls.reads > before, 'a changed ' + Object.keys(change)[0] + ' refreshes');
    run.set([{...asset, ...change}]);
  }
});

test('a font whose license, origin or subsetting changes while the document\'s fonts are written is refused as changed', async () => {
  for (const change of [{license: 'OFL'}, {origin: 'catalog'}, {subsetted: true}]) {
    const run = harness();
    run.set([]);
    let release;
    run.calls.hold = new Promise(done => { release = done; });
    const pending = run.fonts.materialize('one', {force: true});
    await new Promise(done => setTimeout(done, 0));
    Object.assign(run.library[0], change);
    release();
    await assert.rejects(pending, /library changed/, 'a changed ' + Object.keys(change)[0]);
  }
});

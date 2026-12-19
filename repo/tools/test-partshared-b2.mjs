// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {fileURLToPath, pathToFileURL} from 'node:url';
import acorn from '../agent/vendor/acorn.mjs';
import {PARTS, PART_IDS, inlineParts, partElement} from './parts.mjs';
import {APP_SETS, appSet} from './app-sets.mjs';
import {inspect, modules} from './size-ledger.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function topDeclaredNames(filePath) {
  const src = fs.readFileSync(filePath, 'utf8');
  const tree = acorn.parse(src, {ecmaVersion: 'latest', sourceType: 'module'});
  const out = [];
  for (const node of tree.body) {
    const decl = node.type === 'ExportNamedDeclaration' ? node.declaration : node;
    if (!decl) continue;
    if (decl.type === 'FunctionDeclaration' || decl.type === 'ClassDeclaration') {
      if (decl.id) out.push(decl.id.name);
    } else if (decl.type === 'VariableDeclaration') {
      for (const row of decl.declarations) {
        if (row.id.type === 'Identifier') out.push(row.id.name);
      }
    }
  }
  return out;
}

test('PARTS registers partshared before dependent parts and carries it in saved copies, Share, wrap, Android, and Windows app sets', () => {
  assert.ok(PART_IDS.includes('partshared'), 'PARTS must include partshared');
  const partshared = PARTS.find(part => part.id === 'partshared');
  assert.ok(partshared);
  assert.equal(partshared.fetched, undefined, 'partshared must be carried in saved copies');
  assert.deepEqual(partshared.scripts, ['editor/shared-glyphs.js', 'editor/field-dialog.js']);
  assert.deepEqual(partshared.styles, []);
  assert.ok(partshared.roots.includes('jxl/choices.mjs'));
  assert.deepEqual(partshared.globals, {
    RapierDrawEdit: 'draw/edit.mjs',
    RapierWatercolorControls: 'agent/controls.mjs',
    RapierNotesIntegrity: 'notes/integrity.mjs',
    RapierLedger: 'kit/rapier-ledger.mjs',
    RapierSignatureBox: 'signature/box.mjs',
  });

  const sharedIdx = PART_IDS.indexOf('partshared');
  for (const dep of ['drawing', 'jxl', 'notes', 'agent']) {
    const row = PARTS.find(part => part.id === dep);
    assert.ok(row?.needs?.includes('partshared'), `${dep} must declare partshared in needs`);
    assert.ok(sharedIdx < PART_IDS.indexOf(dep), `partshared must precede ${dep} in PARTS`);
  }

  const shareSrc = fs.readFileSync(path.join(ROOT, 'editor/share.js'), 'utf8');
  const shareLoop = shareSrc.match(/for \(const id of \[([^\]]*'structure'[^\]]*)\]\)/);
  assert.ok(shareLoop && /'partshared'/.test(shareLoop[1]), 'editor/share.js parts loop must carry partshared');

  const wrapSrc = fs.readFileSync(path.join(ROOT, 'skills/rapier-html/wrap.mjs'), 'utf8');
  assert.ok(wrapSrc.includes("'rapier-part-partshared'"), 'wrap.mjs carry() must retain rapier-part-partshared');

  const gradleSrc = fs.readFileSync(path.join(ROOT, 'android/app/build.gradle.kts'), 'utf8');
  assert.ok(gradleSrc.includes('"rapier-partshared-*.txt"'), 'build.gradle.kts must stage rapier-partshared-*.txt');

  assert.ok(APP_SETS.watercolor.parts.includes('partshared'), 'watercolor app set must carry partshared');
  assert.ok(APP_SETS.converter.parts.includes('partshared'), 'converter app set must carry partshared');
  assert.ok(appSet('rapier').parts.includes('partshared'), 'rapier app set must carry partshared');

  const shell = '<!doctype html><html><body><script type="application/rapier-runtime" id="rapier-editor-runtime">core</script>\n</body></html>';
  const carried = inlineParts(shell, PART_IDS.map(id => ({id, body: 'body_' + id, element: partElement(id, 'body_' + id)})));
  assert.ok(carried.includes('id="rapier-part-partshared"'));
});

test('core slices split cleanly with zero duplicate declarations while keeping passive tilt-box and ledger helpers', async () => {
  const editCorePath = path.join(ROOT, 'draw/edit-core.mjs');
  const ledgerCorePath = path.join(ROOT, 'kit/rapier-ledger-core.mjs');
  const transportCorePath = path.join(ROOT, 'kit/ledger/transport-core.mjs');
  assert.ok(fs.existsSync(editCorePath), 'draw/edit-core.mjs must exist');
  assert.ok(fs.existsSync(ledgerCorePath), 'kit/rapier-ledger-core.mjs must exist');
  assert.ok(fs.existsSync(transportCorePath), 'kit/ledger/transport-core.mjs must exist');

  const editCore = await import(pathToFileURL(editCorePath).href);
  const editFull = await import(pathToFileURL(path.join(ROOT, 'draw/edit.mjs')).href);
  assert.equal(typeof editCore.contentTiltBox, 'function');
  assert.equal(editCore.editDrawing, undefined, 'editDrawing belongs only to partshared');
  assert.equal(editCore.applyOperations, undefined, 'applyOperations belongs only to partshared');
  assert.equal(editFull.contentTiltBox, editCore.contentTiltBox, 'draw/edit.mjs re-exports identical contentTiltBox');
  assert.equal(typeof editFull.editDrawing, 'function');
  assert.equal(typeof editFull.rotateDrawing, 'function');

  const editCoreDecls = new Set(topDeclaredNames(editCorePath));
  const editDecls = topDeclaredNames(path.join(ROOT, 'draw/edit.mjs'));
  assert.deepEqual(editDecls.filter(name => editCoreDecls.has(name)), [], 'zero duplicate declarations across edit-core.mjs and edit.mjs');

  const transportCoreDecls = new Set(topDeclaredNames(transportCorePath));
  const transportDecls = topDeclaredNames(path.join(ROOT, 'kit/ledger/transport.mjs'));
  assert.deepEqual(transportDecls.filter(name => transportCoreDecls.has(name)), [], 'zero duplicate declarations across transport-core.mjs and transport.mjs');

  const ledgerCore = await import(pathToFileURL(ledgerCorePath).href);
  const ledgerFull = await import(pathToFileURL(path.join(ROOT, 'kit/rapier-ledger.mjs')).href);
  assert.equal(typeof ledgerCore.readLedger, 'function');
  assert.equal(typeof ledgerCore.exportLedger, 'function');
  assert.equal(typeof ledgerCore.authoredHistory, 'function');
  assert.equal(ledgerCore.merge, undefined, 'ledger merge belongs only to partshared');
  assert.equal(typeof ledgerFull.merge, 'function');
  assert.equal(ledgerFull.readLedger, ledgerCore.readLedger);
});

test('built rapier.html drops B2 part-only modules from core and keeps inline parts empty', () => {
  const page = fs.readFileSync(path.join(ROOT, 'rapier.html'), 'utf8');
  assert.deepEqual(page.match(/id="rapier-part-[a-z0-9-]*"/g) || [], []);
  const coreMods = modules(inspect(page));
  for (const moved of [
    'draw/edit.mjs',
    'kit/rapier-ledger.mjs',
    'kit/ledger/merge.mjs',
    'kit/ledger/text-merge.mjs',
    'kit/ledger/transport.mjs',
    'agent/controls.mjs',
    'draw/watercolor-order.mjs',
    'notes/integrity.mjs',
    'jxl/choices.mjs',
  ]) {
    assert.equal(coreMods.has(moved), false, `${moved} must not remain in core rapier.html`);
  }
  for (const kept of ['draw/edit-core.mjs', 'kit/rapier-ledger-core.mjs', 'kit/ledger/transport-core.mjs']) {
    assert.equal(coreMods.has(kept), true, `${kept} must stay in core rapier.html`);
  }
  const portablePath = path.join(ROOT, 'dist/chatgpt/rapier.html');
  if (fs.existsSync(portablePath)) {
    const portable = fs.readFileSync(portablePath, 'utf8');
    assert.ok(portable.includes('id="rapier-part-partshared"'), 'saved copy carries rapier-part-partshared');
  }
});

test('first open stays silent while _rapierLedgerMergeCopy loads partshared on first use without loss', async () => {
  const shareSrc = fs.readFileSync(path.join(ROOT, 'editor/share.js'), 'utf8');
  const ledgerCore = await import(pathToFileURL(path.join(ROOT, 'kit/rapier-ledger-core.mjs')).href);
  const ledgerFull = await import(pathToFileURL(path.join(ROOT, 'kit/rapier-ledger.mjs')).href);

  const authority = 'doc-merge-test';
  const base = ledgerCore.exportLedger({
    text: 'Alpha\n\nBeta\n',
    metadata: {filename: 'note.md', docKind: 'markdown'},
    records: [],
    documentAuthority: authority,
    revision: 0,
    complete: true,
  });
  const incoming = ledgerCore.replaceLedgerText(base, 'Alpha\n\nBeta updated\n', {
    actor: {kind: 'human', id: 'peer'},
    operation: 'document.change',
  });

  const needCalls = [];
  let appliedSplices = null;
  const ctx = vm.createContext({
    console,
    Date,
    Object,
    Array,
    String,
    Error,
    Promise,
    Set,
    Map,
    navigator: {onLine: true},
    document: {getElementById: () => null, querySelector: () => null, addEventListener() {}},
    RapierPlatform: {environment: {native: false}},
    RapierLedger: {...ledgerCore},
    RapierParts: {
      has: id => id === 'partshared',
      sealed: () => false,
      async need(id) {
        needCalls.push(id);
        if (id === 'partshared') ctx.RapierLedger = {...ledgerFull};
      },
    },
    rapier: {view: {mode: 'visual'}},
    _rapierCaptureSettledExternalDocument: async () => ({
      canonical: 'Alpha\n\nBeta\n',
      metadata: {filename: 'note.md', docKind: 'markdown'},
      ledger: base,
      stamp: 's1',
    }),
    _rapierUserMutationBlocked: () => false,
    _rapierMutationStampIsCurrent: s => s === 's1',
    _rapierPrefixSuffixDiff: (a, b) => ({pos: 0, removed: a, inserted: b}),
    _rapierDocumentMetadata: () => ({filename: 'note.md', docKind: 'markdown'}),
    _rapierDrawShown: () => false,
    _rapierWithCompoundTransaction: async (_c, fn) => fn({}),
    _rapierApplyCanonicalSplices: async rows => { appliedSplices = rows; return true; },
    _rapierCommitSplices: () => true,
    rapierFlushDirty: async () => {},
  });
  ctx.globalThis = ctx;
  ctx.window = ctx;
  vm.runInContext(shareSrc, ctx);

  assert.deepEqual(needCalls, [], 'silent on first open');
  assert.equal(ctx.RapierLedger.merge, undefined, 'merge absent before partshared loads');

  const mergedOk = await ctx._rapierLedgerMergeCopy(incoming, 'note.md');
  assert.equal(mergedOk, true);
  assert.deepEqual(needCalls, ['partshared']);
  assert.equal(appliedSplices?.[0]?.inserted, 'Alpha\n\nBeta updated\n');
});

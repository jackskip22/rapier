import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {
  openLedger,
  exportLedger,
  readLedger,
  historyEnvelope,
  writeDocument,
  readDocument,
  validDrawingPayload,
  invertDrawingPayload,
  openDrawingLedger,
  initDrawingLedgerState,
  drawingPushSnapshot,
  drawingSealSnapshot,
  drawingNavigate,
  drawingUndoCount,
  drawingRedoCount,
  syncDrawingLedgerRecipe,
} from '../ledger.mjs';
import {canonicalJSON} from './data.mjs';
import {
  _rapierDrawBuildSVG,
  _rapierDrawReadRecipeFromSVGText,
  _rapierDrawRecipeLedger,
} from '../../draw/core.mjs';
import {cleanEntry, emptyIndex, parseIndex, serializeIndex, isNoteFile, isCodeFile} from '../../notes/model.mjs';
import {adoptCanonical, emptyManifest, manifestName, parseManifest, readCanonical, recordVersion, serializeManifest} from '../../notes/history.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../..');
const sha256 = buf => crypto.createHash('sha256').update(buf).digest('hex');

const PNG_A = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const PNG_B = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

test('rapier-ledger/2 admits vector-stroke, raster-tile and watercolor-layer payloads and rejects malformed ones', () => {
  const vectorPayload = {
    kind: 'vector-stroke',
    strokes: [{index: 0, before: null, after: {pts: [[10, 10, 0], [40, 30, 8]]}}],
    shapes: [{id: 's1', recognized: 'line'}],
    delta: {shapes: {s1: {before: null, after: {id: 's1', recognized: 'line', stroke: 0, geom: {x1: 10, y1: 10, x2: 40, y2: 30}}}}},
  };
  const rasterPayload = {
    kind: 'raster-tile',
    tiles: [{id: 'p1', px: [64, 64], beforeRaster: null, afterRaster: 'raster:1'}],
    delta: {},
  };
  const waterPayload = {
    kind: 'watercolor-layer',
    layers: [{id: 'w1', paper: 'cold', opacity: 0.85, px: [128, 128], beforeRaster: 'raster:1', afterRaster: 'raster:2'}],
    delta: {},
  };
  assert.equal(validDrawingPayload(vectorPayload), true);
  assert.equal(validDrawingPayload(rasterPayload), true);
  assert.equal(validDrawingPayload(waterPayload), true);
  assert.equal(validDrawingPayload({kind: 'unknown'}), false);
  assert.equal(validDrawingPayload({kind: 'raster-tile', tiles: []}), false);
  assert.equal(validDrawingPayload({kind: 'watercolor-layer', layers: [{id: 'w1', beforeRaster: 'bad', afterRaster: null}]}), false);

  const invWater = invertDrawingPayload(waterPayload);
  assert.equal(invWater.layers[0].beforeRaster, 'raster:2');
  assert.equal(invWater.layers[0].afterRaster, 'raster:1');
});

test('Draw ledger records vector strokes, paint raster tiles and watercolor layers, navigates Undo/Redo, and persists across SVG Done and reopen', () => {
  const baseRecipe = {
    version: 1,
    canvas: {w: 320, h: 240},
    strokes: [],
    shapes: [],
  };
  const state = {now: () => Date.now(), session: 1, recipe: structuredClone(baseRecipe), ledger: null};
  initDrawingLedgerState(state, state.recipe, {filename: 'scene.svg', docKind: 'svg', documentAuthority: 'draw:test-persist'});
  assert.equal(state.ledger.format, 'rapier-ledger/2');
  assert.equal(drawingUndoCount(state), 0);

  const snap1 = drawingPushSnapshot(state, {recipe: structuredClone(state.recipe), selection: [], solo: false});
  const vecShape = {id: 's1', stroke: 0, recognized: 'line', asDrawn: true, brush: 'ink', style: 'plain', geom: {x1: 12, y1: 16, x2: 120, y2: 80}};
  const vecStroke = {pts: [[12, 16, 0], [60, 48, 8], [120, 80, 16]]};
  state.recipe = {...state.recipe, strokes: [vecStroke], shapes: [vecShape]};
  drawingSealSnapshot(state, snap1, {
    delta: {shapes: {s1: {before: null, after: vecShape}}, strokes: {length: {before: 0, after: 1}, at: {0: {before: null, after: vecStroke}}}},
    selection: [],
    solo: false,
    redoSelection: [],
    redoSolo: false,
    act: snap1.act,
  }, state.recipe);
  assert.equal(state.ledger.records.at(-1).drawing.kind, 'vector-stroke');

  const before2 = structuredClone(state.recipe);
  const snap2 = drawingPushSnapshot(state, {recipe: before2, selection: [], solo: false});
  const paintShape = {id: 's2', recognized: 'paint', geom: {cx: 40, cy: 40, w: 32, h: 32, rot: 0}, raster: PNG_A, paint: {px: [1, 1], scale: 1}};
  state.recipe = {...state.recipe, shapes: [...state.recipe.shapes, paintShape]};
  drawingSealSnapshot(state, snap2, {
    delta: {shapes: {s2: {before: null, after: paintShape}}, order: {head: 1, tail: 0, before: [], after: ['s2']}},
    selection: [],
    solo: false,
    redoSelection: [],
    redoSolo: false,
    act: snap2.act,
  }, state.recipe);
  assert.equal(state.ledger.records.at(-1).drawing.kind, 'raster-tile');

  const before3 = structuredClone(state.recipe);
  const snap3 = drawingPushSnapshot(state, {recipe: before3, selection: [], solo: false});
  const waterShape = {id: 's3', recognized: 'paint', geom: {cx: 80, cy: 80, w: 48, h: 48, rot: 0}, raster: PNG_B, paint: {px: [1, 1], scale: 1, mode: 'water', paper: 'cold'}};
  state.recipe = {...state.recipe, shapes: [...state.recipe.shapes, waterShape]};
  drawingSealSnapshot(state, snap3, {
    delta: {shapes: {s3: {before: null, after: waterShape}}, order: {head: 2, tail: 0, before: [], after: ['s3']}},
    selection: [],
    solo: false,
    redoSelection: [],
    redoSolo: false,
    act: snap3.act,
  }, state.recipe);
  assert.equal(state.ledger.records.at(-1).drawing.kind, 'watercolor-layer');
  assert.equal(drawingUndoCount(state), 3);
  assert.equal(readLedger(state.ledger).ledger.records.length, 3);

  const undone = drawingNavigate(state, false);
  assert.equal(undone.act.id, snap3.act.id);
  state.recipe = {...state.recipe, shapes: state.recipe.shapes.slice(0, 2)};
  assert.equal(drawingUndoCount(state), 2);
  assert.equal(drawingRedoCount(state), 1);

  const synced = syncDrawingLedgerRecipe(state.ledger, state.recipe, {foldIntoHead: false});
  const savedSvg = _rapierDrawBuildSVG(state.recipe, undefined, true, {ledger: synced, filename: 'scene.svg'});
  assert.ok(savedSvg.includes('<metadata id="rapier-ledger">'));
  assert.ok(savedSvg.includes('data-rapier-ledger-rasters='));

  const reopenedRecipe = _rapierDrawReadRecipeFromSVGText(savedSvg);
  const reopenedLedgerState = _rapierDrawRecipeLedger(reopenedRecipe);
  assert.ok(reopenedLedgerState?.ledger);
  assert.equal(reopenedLedgerState.ledger.format, 'rapier-ledger/2');

  const reopenedState = {now: () => Date.now(), session: 2, recipe: reopenedRecipe, ledger: null};
  initDrawingLedgerState(reopenedState, reopenedRecipe, {
    ledger: reopenedLedgerState.ledger,
    rasters: reopenedLedgerState.rasters,
    filename: 'scene.svg',
  });
  assert.equal(drawingUndoCount(reopenedState), 2);
  assert.equal(drawingRedoCount(reopenedState), 1);

  const redone = drawingNavigate(reopenedState, true);
  assert.equal(redone.delta.shapes.s3.after.raster, PNG_B);
  assert.equal(drawingUndoCount(reopenedState), 3);
  assert.equal(drawingRedoCount(reopenedState), 0);
  assert.equal(historyEnvelope(reopenedState.ledger).cursor, 3);
});

test('Real files from text, Notes folder and drawing SVG round-trip cleanly and byte-for-byte on second save', async () => {
  const mdBytes = fs.readFileSync(path.join(repoRoot, 'tools/corpus/real-markdown/logseq-docs/022-draw.md'));
  const mdParsed1 = readDocument(mdBytes.toString('utf8'));
  assert.equal(mdParsed1.ledger, null);
  const mdLedger1 = openLedger(mdParsed1.text, {filename: '022-draw.md', docKind: 'markdown', documentAuthority: 'doc:022-draw'});
  const mdSaved1 = Buffer.from(writeDocument(mdParsed1.text, {ledger: mdLedger1}), 'utf8');
  const mdParsed2 = readDocument(mdSaved1.toString('utf8'));
  assert.equal(mdParsed2.text, mdParsed1.text);
  assert.deepEqual(mdParsed2.ledger, mdLedger1);
  const mdSaved2 = Buffer.from(writeDocument(mdParsed2.text, {ledger: mdParsed2.ledger}), 'utf8');
  assert.equal(Buffer.compare(mdSaved1, mdSaved2), 0);

  const notesBase = path.join(repoRoot, 'tools/sync-vectors/11-conflict-cards-lww/base');
  const cards = JSON.parse(fs.readFileSync(path.join(notesBase, '.rapier-cards.json'), 'utf8'));
  const noteFiles = fs.readdirSync(notesBase).filter(isNoteFile).sort();
  const savedStore1 = new Map();
  const index1 = emptyIndex();
  index1.notes = {};
  index1.sections = [];
  let seq = 1;
  for (const file of noteFiles) {
    const raw = fs.readFileSync(path.join(notesBase, file));
    const text = raw.toString('utf8');
    const id = 'note:' + (seq++);
    const card = cards?.notes?.[file] || {};
    const at = Number.isSafeInteger(card.at) ? card.at : 100;
    const docKind = isCodeFile(file) ? 'code' : 'markdown';
    const ledger = openLedger(text, {filename: file, docKind, documentAuthority: 'notes:' + id});
    const entry = cleanEntry({
      id,
      created: at,
      modified: at,
      pinned: card.pinned === true,
      colour: typeof card.colour === 'string' ? card.colour : '',
      category: typeof card.category === 'string' ? card.category : '',
      archived: card.archived === true,
      order: typeof card.order === 'string' ? card.order : '',
      revision: 'sha256:' + sha256(raw),
      canonicalHistory: ledger.sha256,
    });
    index1.notes[file] = entry;
    const adopted = adoptCanonical(emptyManifest(id), JSON.parse(canonicalJSON(ledger)), text);
    const rec = await recordVersion(adopted.manifest, {file, text, entry, reason: 'import', now: at});
    savedStore1.set(file, Buffer.from(text, 'utf8'));
    savedStore1.set('history/' + manifestName(id), Buffer.from(serializeManifest(rec.manifest), 'utf8'));
    for (const w of rec.writes) if (w.immutable) savedStore1.set('history/' + w.name, Buffer.from(w.bytes));
  }
  savedStore1.set('notes.json', Buffer.from(serializeIndex(index1), 'utf8'));
  const index2 = parseIndex(savedStore1.get('notes.json').toString('utf8'));
  assert.deepEqual(index2, index1);
  assert.equal(Buffer.compare(savedStore1.get('notes.json'), Buffer.from(serializeIndex(index2), 'utf8')), 0);
  for (const file of noteFiles) {
    const entry = index2.notes[file];
    const m = parseManifest(savedStore1.get('history/' + manifestName(entry.id)).toString('utf8'), {noteId: entry.id, now: 100});
    const verified = readCanonical(m, savedStore1.get(file).toString('utf8'));
    assert.equal(verified.ledger.format, 'rapier-ledger/2');
    assert.equal(verified.ledger.sha256, entry.canonicalHistory);
    const reserialized = Buffer.from(serializeManifest(m), 'utf8');
    assert.equal(Buffer.compare(savedStore1.get('history/' + manifestName(entry.id)), reserialized), 0);
  }

  const svgBytes = fs.readFileSync(path.join(repoRoot, 'tools/probes/refracted-light/evidence/gesture-preview/red-saved.svg'));
  const r1 = _rapierDrawReadRecipeFromSVGText(svgBytes.toString('utf8'));
  assert.equal(_rapierDrawRecipeLedger(r1), null);
  const l1 = openDrawingLedger(r1, {filename: 'red-saved.svg', docKind: 'svg'});
  const s1 = Buffer.from(_rapierDrawBuildSVG(r1, undefined, true, {ledger: l1, filename: 'red-saved.svg'}), 'utf8');
  const r2 = _rapierDrawReadRecipeFromSVGText(s1.toString('utf8'));
  const l2 = _rapierDrawRecipeLedger(r2);
  assert.ok(l2?.ledger);
  assert.equal(l2.ledger.format, 'rapier-ledger/2');
  assert.deepEqual(r2, r1);
  assert.deepEqual(l2.ledger, l1);
  const s2 = Buffer.from(_rapierDrawBuildSVG(r2, undefined, true, {ledger: l2.ledger, filename: 'red-saved.svg'}), 'utf8');
  assert.equal(Buffer.compare(s1, s2), 0);
});

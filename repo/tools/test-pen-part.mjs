// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
import acorn from '../agent/vendor/acorn.mjs';
import {PARTS, PART_IDS} from './parts.mjs';
import {satelliteSlots} from './engine-slots.mjs';
import {unpackGroup} from './packed-group.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function topDeclaredNames(filePath, sourceType = 'script') {
  const src = fs.readFileSync(filePath, 'utf8');
  const tree = acorn.parse(src, {ecmaVersion: 'latest', sourceType});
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

test('PARTS registers editor/ink-pen.js in its own pen part without fetched and removes INK_PEN engine slot', () => {
  assert.ok(PART_IDS.includes('pen'));
  const pen = PARTS.find(part => part.id === 'pen');
  assert.ok(pen);
  assert.equal(pen.fetched, undefined);
  assert.deepEqual(pen.scripts, ['editor/ink-pen.js']);
  assert.equal(PARTS.find(part => part.id === 'drawing').scripts.includes('editor/ink-pen.js'), false);
  const scripts = JSON.parse(fs.readFileSync(path.join(ROOT, 'editor/scripts.json'), 'utf8'));
  assert.ok(scripts.includes('editor/ink-pen.js'));
  assert.equal(fs.existsSync(path.join(ROOT, 'editor/ink-pen.mjs')), false);
  const slotNames = Object.keys(satelliteSlots);
  assert.equal(slotNames.includes('INK_PEN'), false);
  const gradle = fs.readFileSync(path.join(ROOT, 'android/app/build.gradle.kts'), 'utf8');
  assert.ok(gradle.includes('"rapier-pen-*.txt"'));
});

test('pen input and exact-source ink writers split cleanly from core with zero duplicated declarations', () => {
  const penNames = new Set(topDeclaredNames(path.join(ROOT, 'editor/ink-pen.js')));
  const engineNames = new Set(topDeclaredNames(path.join(ROOT, 'editor/engine.js')));
  const planNames = new Set(topDeclaredNames(path.join(ROOT, 'editor/plan-exact.js')));
  const doorNames = new Set(topDeclaredNames(path.join(ROOT, 'draw/door.js')));

  for (const moved of [
    '_rapierInkPenInstall',
    '_rapierInkPenBoot',
    '_rapierInkPenAdoptDoor',
    '_rapierApplyInk',
    '_rapierApplyInkArrow',
    '_rapierRemoveInk',
    '_rapierPlanExactSourceInk',
    '_rapierPlanExactSourceInkRemoval',
  ]) {
    assert.ok(penNames.has(moved), `${moved} lives in editor/ink-pen.js`);
    assert.equal(engineNames.has(moved), false, `${moved} was removed from editor/engine.js`);
    assert.equal(planNames.has(moved), false, `${moved} was removed from editor/plan-exact.js`);
  }

  assert.ok(doorNames.has('_rapierInkPenDoorInstall'), 'cold pen door lives in draw/door.js');
  for (const other of [engineNames, planNames, doorNames]) {
    for (const name of penNames) {
      assert.equal(other.has(name), false, `no duplicate declaration for ${name}`);
    }
  }
});

test('cold pen door ignores touch and mouse while pen is up, loads the pen part on stylus or button, and replays buffered strokes in order', async () => {
  const hostListeners = new Map();
  const docListeners = new Map();
  const winListeners = new Map();
  const buttonListeners = [];
  const addTo = (map, type, fn) => {
    const list = map.get(type) || [];
    list.push(fn);
    map.set(type, list);
  };
  const removeFrom = (map, type, fn) => {
    const list = map.get(type) || [];
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  };
  const fire = (map, type, event) => {
    for (const fn of [...(map.get(type) || [])]) fn(event);
  };

  const penButton = {
    attrs: new Map([['data-action', 'ink-pen'], ['aria-pressed', 'false']]),
    getAttribute(k) { return this.attrs.get(k) ?? null; },
    setAttribute(k, v) { this.attrs.set(k, String(v)); },
    closest(sel) { return sel === '[data-action="ink-pen"]' ? this : null; },
    addEventListener(type, fn) { if (type === 'click') buttonListeners.push(fn); },
    removeEventListener(type, fn) {
      if (type === 'click') {
        const idx = buttonListeners.indexOf(fn);
        if (idx >= 0) buttonListeners.splice(idx, 1);
      }
    },
  };

  const captured = [];
  const released = [];
  const host = {
    style: {touchAction: ''},
    attrs: new Map(),
    contains: () => false,
    setAttribute(k, v) { this.attrs.set(k, String(v)); },
    removeAttribute(k) { this.attrs.delete(k); },
    setPointerCapture(id) { captured.push(id); },
    releasePointerCapture(id) { released.push(id); },
    addEventListener(type, fn) { addTo(hostListeners, type, fn); },
    removeEventListener(type, fn) { removeFrom(hostListeners, type, fn); },
  };

  let drawingRequested = 0;
  let resolveDrawing;
  const drawingPromise = new Promise(resolve => { resolveDrawing = resolve; });

  const targetParagraph = {
    isConnected: true,
    closest: () => null,
  };

  const replayed = [];
  const ctx = vm.createContext({
    Element: class {},
    setTimeout: () => 1,
    clearTimeout: () => {},
    addEventListener: (type, fn) => addTo(winListeners, type, fn),
    removeEventListener: (type, fn) => removeFrom(winListeners, type, fn),
    document: {
      activeElement: null,
      getElementById: () => null,
      querySelectorAll: sel => sel === '[data-action="ink-pen"]' ? [penButton] : [],
      elementFromPoint: () => targetParagraph,
      addEventListener: (type, fn) => addTo(docListeners, type, fn),
      removeEventListener: (type, fn) => removeFrom(docListeners, type, fn),
    },
    RapierPreferences: {read: () => 'on', write: () => {}},
    RapierParts: {
      ready: () => false,
      need: () => { drawingRequested++; return drawingPromise; },
    },
    _rapierInkHost: () => host,
    _rapierPartAvailable: id => id === 'pen',
    _rapierUserMutationBlocked: () => false,
    _rapierPartWait: () => { drawingRequested++; return drawingPromise; },
    _rapierPartReady: () => { drawingRequested++; return drawingPromise.then(() => true); },
    _RAPIER_INK_STRIP_ID: 'ink-strip',
    _rapierInkPenState: h => (h._rapierInkPen ||= {down: false, tool: 'pen', stroke: null, swallowClick: false, doors: {}}),
    _rapierInkPenSet: (h, down) => { h._rapierInkPen.down = down; },
    _rapierInkPenMode: () => {},
    _rapierInkPenPaintStrip: () => {},
    _rapierInkPenDown: ev => {
      host._rapierInkPen.stroke = {id: ev.pointerId};
      replayed.push(['down', ev.pointerType, ev.clientX, ev.clientY, ev.buttons]);
    },
    _rapierInkPenMove: ev => {
      const pts = ev.getCoalescedEvents ? ev.getCoalescedEvents() : [{clientX: ev.clientX, clientY: ev.clientY}];
      replayed.push(['move', ev.pointerType, pts.map(p => [p.clientX, p.clientY]), ev.buttons]);
    },
    _rapierInkPenUp: async ev => {
      host._rapierInkPen.stroke = null;
      replayed.push(['up', ev.pointerType, ev.clientX, ev.clientY, ev.buttons]);
    },
  });

  const doorSrc = fs.readFileSync(path.join(ROOT, 'draw/door.js'), 'utf8');
  const doorFnStart = doorSrc.indexOf('function _rapierInkPenDoorInstall()');
  assert.ok(doorFnStart > 0);
  vm.runInContext(doorSrc.slice(doorFnStart), ctx);

  const penSrc = fs.readFileSync(path.join(ROOT, 'editor/ink-pen.js'), 'utf8');
  const adoptStart = penSrc.indexOf('async function _rapierInkPenAdoptDoor(');
  const bootStart = penSrc.indexOf('function _rapierInkPenBoot()');
  assert.ok(adoptStart > 0 && bootStart > adoptStart);
  vm.runInContext(penSrc.slice(adoptStart, bootStart), ctx);

  ctx._rapierInkPenDoorInstall();
  assert.ok(host._rapierInkPenDoor);

  for (const pointerType of ['touch', 'mouse']) {
    let prevented = false;
    fire(hostListeners, 'pointerdown', {
      pointerId: 1, pointerType, isPrimary: true, button: 0, buttons: 1,
      clientX: 40, clientY: 80, target: targetParagraph,
      preventDefault() { prevented = true; }, stopPropagation() {},
    });
    assert.equal(prevented, false);
    assert.equal(drawingRequested, 0);
  }

  fire(hostListeners, 'pointermove', {
    pointerId: 9, pointerType: 'pen', isPrimary: true, button: -1, buttons: 0,
    clientX: 98, clientY: 199, target: targetParagraph,
    preventDefault() {}, stopPropagation() {},
  });
  assert.equal(drawingRequested, 1);
  assert.ok(host._rapierInkPenDoor.hover);

  let penPrevented = false;
  fire(hostListeners, 'pointerdown', {
    pointerId: 9, pointerType: 'pen', isPrimary: true, button: 0, buttons: 1,
    clientX: 100, clientY: 200, target: targetParagraph,
    preventDefault() { penPrevented = true; }, stopPropagation() {},
  });
  assert.equal(penPrevented, true);
  assert.equal(drawingRequested, 1);
  assert.deepEqual(captured, [9]);

  fire(hostListeners, 'pointermove', {
    pointerId: 9, pointerType: 'pen', isPrimary: true, button: -1, buttons: 1,
    clientX: 140, clientY: 202, target: targetParagraph,
    getCoalescedEvents: () => [{clientX: 120, clientY: 201}, {clientX: 140, clientY: 202}],
    preventDefault() {}, stopPropagation() {},
  });
  fire(hostListeners, 'pointerup', {
    pointerId: 9, pointerType: 'pen', isPrimary: true, button: 0, buttons: 0,
    clientX: 160, clientY: 202, target: targetParagraph,
    preventDefault() {}, stopPropagation() {},
  });
  assert.equal(host._rapierInkPenDoor.queue.length, 1);

  resolveDrawing();
  await ctx._rapierInkPenAdoptDoor(host, host._rapierInkPenDoor);
  assert.equal(host._rapierInkPenDoor, undefined);
  assert.deepEqual(replayed, [
    ['down', 'pen', 100, 200, 1],
    ['move', 'pen', [[120, 201], [140, 202]], 1],
    ['up', 'pen', 160, 202, 0],
  ]);
});

test('built rapier.html keeps zero inline parts and omits pen-only code from rapier-editor-runtime', () => {
  const pagePath = path.join(ROOT, 'rapier.html');
  if (!fs.existsSync(pagePath)) return;
  const page = fs.readFileSync(pagePath, 'utf8');
  assert.deepEqual(page.match(/id="rapier-part-[a-z0-9-]*"/g) || [], []);

  const runtimeMatch = /<script type="application\/rapier-runtime" id="rapier-editor-runtime">([\s\S]*?)<\/script>/.exec(page);
  assert.ok(runtimeMatch, 'rapier-editor-runtime is present');
  const unpackedCore = unpackGroup(runtimeMatch[1]).bytes.toString('utf8');
  assert.equal(unpackedCore.includes('ink-hover-nib'), false, 'stylus hover nib string moved out of core');
  assert.equal(unpackedCore.includes('data-ink-refused'), false, 'refused pen stroke marker moved out of core');

  const partsDir = path.join(ROOT, 'parts');
  if (fs.existsSync(partsDir)) {
    const penFile = fs.readdirSync(partsDir).find(name => /^rapier-pen-[0-9a-f]+\.txt$/.test(name));
    assert.ok(penFile, 'built pen part exists');
    const unpackedPen = unpackGroup(fs.readFileSync(path.join(partsDir, penFile), 'utf8')).bytes.toString('utf8');
    assert.ok(unpackedPen.includes('ink-hover-nib'), 'pen part carries stylus hover nib');
    assert.ok(unpackedPen.includes('data-ink-refused'), 'pen part carries pen stroke logic');
  }
});

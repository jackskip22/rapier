// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
import acorn from '../agent/vendor/acorn.mjs';
import {PARTS, PART_IDS, inlineParts, partElement} from './parts.mjs';
import {carry} from '../skills/rapier-html/wrap.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function topDeclaredNames(filePath) {
  const src = fs.readFileSync(filePath, 'utf8');
  const tree = acorn.parse(src, {ecmaVersion: 'latest', sourceType: 'script'});
  const body = tree.body[0]?.declarations?.[0]?.init?.callee?.body?.body || tree.body;
  const out = [];
  for (const node of body) {
    if (node.type === 'FunctionDeclaration' || node.type === 'ClassDeclaration') {
      if (node.id) out.push(node.id.name);
    } else if (node.type === 'VariableDeclaration') {
      for (const row of node.declarations) {
        if (row.id.type === 'Identifier') out.push(row.id.name);
      }
    }
  }
  return out;
}

test('PARTS registers zoom without fetched and carries it in Share, wrap, and Android', () => {
  assert.ok(PART_IDS.includes('zoom'), 'PART_IDS includes zoom');
  const zoom = PARTS.find(row => row.id === 'zoom');
  assert.ok(zoom, 'PARTS has zoom entry');
  assert.equal(zoom.fetched, undefined, 'zoom is carried in saved copies');
  assert.deepEqual(zoom.scripts, ['editor/pinch-zoom.js']);

  const scripts = JSON.parse(fs.readFileSync(path.join(ROOT, 'editor/scripts.json'), 'utf8'));
  assert.ok(scripts.includes('editor/zoom-door.js'));
  assert.ok(scripts.includes('editor/pinch-zoom.js'));
  assert.ok(scripts.indexOf('editor/zoom-door.js') < scripts.indexOf('editor/pinch-zoom.js'));
  assert.equal(PARTS.some(row => row.scripts.includes('editor/zoom-door.js')), false, 'zoom-door stays in core');

  const shareSrc = fs.readFileSync(path.join(ROOT, 'editor/share.js'), 'utf8');
  const shareLoop = shareSrc.match(/for \(const id of \[([^\]]*'structure'[^\]]*)\]\)/);
  assert.ok(shareLoop && /'zoom'/.test(shareLoop[1]), 'editor/share.js parts loop carries zoom');

  const wrapSrc = fs.readFileSync(path.join(ROOT, 'skills/rapier-html/wrap.mjs'), 'utf8');
  assert.ok(wrapSrc.includes("'rapier-part-zoom'"), 'wrap.mjs carry() retains rapier-part-zoom');

  const gradleSrc = fs.readFileSync(path.join(ROOT, 'android/app/build.gradle.kts'), 'utf8');
  assert.ok(gradleSrc.includes('"rapier-zoom-*.txt"'), 'build.gradle.kts stages rapier-zoom-*.txt');

  const shell = '<!doctype html><html><body><script type="application/rapier-runtime" id="rapier-editor-runtime">core</script>\n</body></html>';
  const carried = carry(inlineParts(shell, PART_IDS.map(id => ({id, body: 'body_' + id, element: partElement(id, 'body_' + id)}))), []);
  assert.ok(carried.includes('id="rapier-part-zoom"'), 'minimal carried copy keeps rapier-part-zoom');
});

test('zoom-door.js and pinch-zoom.js have zero duplicate declarations with core', () => {
  const doorPath = path.join(ROOT, 'editor/zoom-door.js');
  assert.ok(fs.existsSync(doorPath), 'editor/zoom-door.js exists');
  const engineNames = new Set(topDeclaredNames(path.join(ROOT, 'editor/engine.js')));
  const doorNames = new Set(topDeclaredNames(doorPath));
  const zoomNames = new Set(topDeclaredNames(path.join(ROOT, 'editor/pinch-zoom.js')));
  for (const name of zoomNames) {
    assert.equal(engineNames.has(name), false, `${name} not duplicated in engine.js`);
    assert.equal(doorNames.has(name), false, `${name} not duplicated in zoom-door.js`);
  }
});

test('cold zoom door ignores single touch and plain wheel, prevents default on Ctrl+wheel, loads zoom, and replays buffered zoom', async () => {
  const listeners = new Map();
  const addTo = (map, type, fn) => { const list = map.get(type) || []; list.push(fn); map.set(type, list); };
  const removeFrom = (map, type, fn) => { const list = map.get(type) || []; const i = list.indexOf(fn); if (i >= 0) list.splice(i, 1); };
  const fire = (map, type, ev) => { for (const fn of [...(map.get(type) || [])]) fn(ev); };

  class FakeElement {}
  const para = Object.assign(new FakeElement(), {
    closest: () => null,
    getBoundingClientRect: () => ({left: 0, top: 0, width: 360, height: 40}),
  });
  const props = new Map();
  const host = Object.assign(new FakeElement(), {
    hidden: false,
    dataset: {},
    clientWidth: 390,
    scrollLeft: 0,
    scrollTop: 0,
    style: {
      overflowY: '', willChange: '', transform: '', transformOrigin: '',
      setProperty(k, v) { props.set(k, v); },
      removeProperty(k) { props.delete(k); },
      getPropertyValue(k) { return props.get(k) || ''; },
    },
    contains: node => node === para || node === host,
    querySelector: () => para,
    getBoundingClientRect: () => ({left: 0, top: 0, width: 390, height: 800}),
    addEventListener: (type, fn) => addTo(listeners, type, fn),
    removeEventListener: (type, fn) => removeFrom(listeners, type, fn),
  });

  let needCalls = 0;
  let resolveZoom;
  const zoomPromise = new Promise(resolve => { resolveZoom = resolve; });
  const timers = [];

  const win = {
    addEventListener() {},
    removeEventListener() {},
  };
  const docListeners = new Map();
  const ctx = vm.createContext({
    Element: FakeElement,
    Math, Number, String, Object, Array,
    window: win,
    performance: {now: () => 100},
    getComputedStyle: () => ({paddingLeft: '0px', paddingRight: '0px', zoom: '1'}),
    requestAnimationFrame: fn => { fn(); return 1; },
    cancelAnimationFrame() {},
    setTimeout: fn => { timers.push(fn); return timers.length; },
    clearTimeout() {},
    document: {
      documentElement: {dataset: {}},
      body: {classList: {contains: () => false}, appendChild() {}},
      getElementById: id => id === 'editor-blocks' ? host : null,
      elementFromPoint: () => para,
      createElement: () => ({
        style: {setProperty() {}}, dataset: {}, setAttribute() {}, append() {}, addEventListener() {},
      }),
      createElementNS: () => ({setAttribute() {}, append() {}}),
      addEventListener: (type, fn) => addTo(docListeners, type, fn),
      removeEventListener: (type, fn) => removeFrom(docListeners, type, fn),
    },
    RapierParts: {
      has: id => id === 'zoom',
      ready: () => false,
      need(id) {
        assert.equal(id, 'zoom');
        needCalls++;
        return zoomPromise;
      },
    },
  });
  win.document = ctx.document;

  vm.runInContext(fs.readFileSync(path.join(ROOT, 'editor/zoom-door.js'), 'utf8'), ctx);
  assert.ok(win._rapierZoomDoor, 'zoom door installed on window');

  fire(listeners, 'touchstart', {touches: [{target: para, clientX: 50, clientY: 50}]});
  let plainPrevented = false;
  fire(listeners, 'wheel', {ctrlKey: false, target: para, deltaY: -20, deltaMode: 0, preventDefault() { plainPrevented = true; }});
  assert.equal(plainPrevented, false);
  assert.equal(needCalls, 0, 'silent on single touch and plain wheel');

  let ctrlPrevented = false;
  fire(listeners, 'wheel', {
    ctrlKey: true, target: para, clientX: 180, clientY: 220, deltaY: -25, deltaMode: 0,
    preventDefault() { ctrlPrevented = true; },
  });
  assert.equal(ctrlPrevented, true, 'Ctrl+wheel prevented synchronously while zoom loads');
  assert.equal(needCalls, 1, 'zoom part requested once');

  vm.runInContext(fs.readFileSync(path.join(ROOT, 'editor/pinch-zoom.js'), 'utf8'), ctx);
  resolveZoom();
  await zoomPromise;
  for (const fn of timers) fn();

  assert.equal(win._rapierZoomDoor, null, 'door detached after handoff');
  assert.ok(Number(host.dataset.viewZoom) > 1.2, `initial wheel gesture magnified host (${host.dataset.viewZoom})`);
});

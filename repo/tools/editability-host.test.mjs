// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import test from 'node:test';

const engine = readFileSync(new URL('../editor/engine.js', import.meta.url), 'utf8');
const first = engine.indexOf('function _setBlockEditability(');
const end = engine.indexOf('\nfunction _nodeInsideActiveEdit(', first);
assert.ok(first >= 0 && end > first, 'the exact editing-host owner must be present');

function environment() {
  const rapier = {
    access: {readOnly: false}, sourceTransition: {busy: false},
    view: {activeEditDiv: null},
  };
  const directions = [];
  const set = runInNewContext(engine.slice(first, end) + '\n_setBlockEditability', {
    rapier,
    _rapierRenderModule: name => {
      assert.equal(name, 'render-markdown');
      return {_rapierApplyBlockDirection: element => directions.push(element)};
    },
  }, {filename: 'repo/editor/engine.js::_setBlockEditability'});
  return {set, rapier, directions};
}

function surface(initial = {}, connected = true) {
  const attrs = new Map(Object.entries(initial));
  const writes = [];
  return {
    writes, isConnected: connected,
    getAttribute: name => attrs.has(name) ? attrs.get(name) : null,
    hasAttribute: name => attrs.has(name),
    removeAttribute(name) { writes.push('remove:' + name); attrs.delete(name); },
    get contentEditable() { return attrs.get('contenteditable') ?? 'inherit'; },
    set contentEditable(value) {
      writes.push('set:contenteditable=' + value);
      attrs.set('contenteditable', String(value));
    },
    get tabIndex() { return attrs.has('tabindex') ? Number(attrs.get('tabindex')) : -1; },
    set tabIndex(value) {
      writes.push('set:tabindex=' + value);
      attrs.set('tabindex', String(value));
    },
  };
}

test('reapplying the active semantic host never rewrites unchanged attributes', () => {
  const {set, rapier, directions} = environment(), edit = surface({tabindex: '0'});
  rapier.view.activeEditDiv = edit;
  for (let n = 0; n < 4; n++) set(edit, true, false);
  assert.deepEqual(edit.writes, [], 'no contenteditable remove or tabindex write on an unchanged semantic surface');
  assert.equal(edit.getAttribute('contenteditable'), null, 'semantic surface inherits from document host');
  assert.equal(edit.getAttribute('tabindex'), '0');
  assert.equal(rapier.view.activeEditDiv, edit);
  assert.equal(directions.length, 4, 'direction processing is still called as before');
});

test('reapplying the active plaintext-only host never writes the same values', () => {
  const {set, rapier, directions} = environment();
  const edit = surface({contenteditable: 'plaintext-only', tabindex: '0'});
  rapier.view.activeEditDiv = edit;
  for (let n = 0; n < 4; n++) set(edit, true, true);
  assert.deepEqual(edit.writes, [], 'a raw composing host is not toggled on refresh');
  assert.equal(rapier.view.activeEditDiv, edit);
  assert.equal(directions.length, 0, 'raw source does not apply rendered direction');
});

test('reapplying disabled state does not rewrite false and -1', () => {
  const {set, rapier} = environment();
  const edit = surface({contenteditable: 'false', tabindex: '-1'});
  for (let n = 0; n < 4; n++) set(edit, false, false);
  assert.deepEqual(edit.writes, []);
  assert.equal(rapier.view.activeEditDiv, null);
  assert.equal(edit.getAttribute('contenteditable'), 'false');
  assert.equal(edit.getAttribute('tabindex'), '-1');
});

test('opening another block disables its connected former owner once, not repeatedly', () => {
  const {set, rapier} = environment();
  const former = surface({tabindex: '0'});
  const next = surface({contenteditable: 'false', tabindex: '-1'});
  rapier.view.activeEditDiv = former;
  set(next, true, false);
  assert.deepEqual(former.writes, ['set:contenteditable=false', 'set:tabindex=-1']);
  assert.deepEqual(next.writes, ['remove:contenteditable', 'set:tabindex=0']);
  assert.equal(rapier.view.activeEditDiv, next);
  former.writes.length = next.writes.length = 0;
  set(next, true, false);
  assert.deepEqual(former.writes, []);
  assert.deepEqual(next.writes, []);
});

test('raw, semantic, read-only, and source-transition changes retain every real write', () => {
  const {set, rapier} = environment();
  const edit = surface({tabindex: '0'});
  rapier.view.activeEditDiv = edit;
  set(edit, true, true);
  assert.deepEqual(edit.writes, ['set:contenteditable=plaintext-only']);
  edit.writes.length = 0;
  set(edit, true, false);
  assert.deepEqual(edit.writes, ['remove:contenteditable']);
  edit.writes.length = 0;
  rapier.access.readOnly = true;
  set(edit, true, false);
  assert.deepEqual(edit.writes, ['set:contenteditable=false', 'set:tabindex=-1']);
  assert.equal(rapier.view.activeEditDiv, null);
  edit.writes.length = 0;
  set(edit, true, false);
  assert.deepEqual(edit.writes, [], 'read-only refresh does not retoggle the host');
  rapier.access.readOnly = false;
  set(edit, true, false);
  assert.deepEqual(edit.writes, ['remove:contenteditable', 'set:tabindex=0']);
  assert.equal(rapier.view.activeEditDiv, edit);
  edit.writes.length = 0;
  rapier.sourceTransition.busy = true;
  set(edit, true, false);
  assert.deepEqual(edit.writes, ['set:contenteditable=false', 'set:tabindex=-1']);
  assert.equal(rapier.view.activeEditDiv, null);
  edit.writes.length = 0;
  rapier.sourceTransition.busy = false;
  set(edit, true, true);
  assert.deepEqual(edit.writes, ['set:contenteditable=plaintext-only', 'set:tabindex=0']);
  assert.equal(rapier.view.activeEditDiv, edit);
});

test('detached previous owner cannot be rewritten when another block opens', () => {
  const {set, rapier} = environment();
  const detached = surface({tabindex: '0'}, false);
  const edit = surface({tabindex: '0'});
  rapier.view.activeEditDiv = detached;
  set(edit, true, false);
  assert.deepEqual(detached.writes, []);
  assert.deepEqual(edit.writes, []);
  assert.equal(rapier.view.activeEditDiv, edit);
});

test('canonical attribute spellings are retained as exact strings', () => {
  const {set, rapier} = environment();
  const edit = surface({contenteditable: 'PLAINTEXT-ONLY', tabindex: '00'});
  set(edit, true, true);
  assert.deepEqual(edit.writes, ['set:contenteditable=plaintext-only', 'set:tabindex=0']);
  assert.equal(edit.getAttribute('contenteditable'), 'plaintext-only');
  assert.equal(edit.getAttribute('tabindex'), '0');
  assert.equal(rapier.view.activeEditDiv, edit);
  edit.writes.length = 0;
  set(edit, true, true);
  assert.deepEqual(edit.writes, []);
});

test('a missing edit surface is a no-op', () => {
  const {set, rapier} = environment();
  const previous = surface({tabindex: '0'});
  rapier.view.activeEditDiv = previous;
  set(null, true, false);
  assert.equal(rapier.view.activeEditDiv, previous);
  assert.deepEqual(previous.writes, []);
});

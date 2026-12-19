// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const drawDoor = fs.readFileSync(new URL('../draw/door.js', import.meta.url), 'utf8');
const DOORS = [
  '/notes', '/draw', '/watercolor', '/privacy', '/commercial', '/agents',
  '/paint', '/jxl', '/diff', '/convert', '/math',
  '/markdown-to-pdf', '/markdown-to-word', '/word-to-markdown', '/pdf-to-markdown',
  '/diagrams', '/signature',
];

function evalBareLaunch(pathname) {
  const win = {
    location: {pathname, search: '', hash: ''},
    document: {getElementById: () => null, documentElement: {classList: {toggle() {}, remove() {}}}},
    RapierPreferences: {read: () => 'notes'},
    _rapierPartAvailable: () => false,
    addEventListener() {},
  };
  win.window = win;
  win.self = win;
  win.top = win;
  win.globalThis = win;
  vm.runInNewContext(drawDoor, win);
  return win._rapierBareLaunch();
}

test('_rapierBareLaunch is true on / and false on every search door including /convert and /math', () => {
  assert.equal(evalBareLaunch('/'), true);
  for (const door of DOORS) {
    assert.equal(evalBareLaunch(door), false, door + ' must not be treated as a bare launch');
    assert.equal(evalBareLaunch(door + '/'), false, door + '/ must not be treated as a bare launch');
  }
});

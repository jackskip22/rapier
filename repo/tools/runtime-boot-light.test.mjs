import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import {declarations} from './check-satellite-support.mjs';

test('L19: _rapierExecuteBootSource omits eager allFunctionsCalledOnLoad compilation directive and _rapierStartRuntime reveals early paint before synchronous platform execution', async () => {
  const loaderSrc = readFileSync(new URL('./runtime-loader.js', import.meta.url), 'utf8');
  const execSrc = declarations(loaderSrc, ['_rapierExecuteBootSource']);
  const startSrc = declarations(loaderSrc, ['_rapierStartRuntime']);

  let capturedParts = null;
  class FakeBlob {
    constructor(parts) {
      capturedParts = parts;
    }
  }
  const execCtx = vm.createContext({
    globalThis: {},
    Blob: FakeBlob,
    URL: {
      createObjectURL: () => 'blob:boot-test',
      revokeObjectURL: () => {},
    },
    addEventListener: () => {},
    removeEventListener: () => {},
    document: {
      currentScript: null,
      createElement: () => ({remove() {}}),
      head: {
        appendChild(el) {
          el._rapierExecuted = true;
          el.onload();
        },
      },
    },
  });
  execCtx.globalThis = execCtx;
  vm.runInContext(execSrc, execCtx);
  await execCtx._rapierExecuteBootSource({name: 'rapier-editor.js', source: '0;', bytes: new Uint8Array([48, 59])});
  assert.ok(Array.isArray(capturedParts), 'expected Blob parts');
  for (const part of capturedParts) {
    if (typeof part === 'string') {
      assert.ok(!part.includes('allFunctionsCalledOnLoad'), 'boot script Blob must not force eager compilation of all functions');
    }
  }

  const events = [];
  const unpackOrder = [];
  const startCtx = vm.createContext({
    globalThis: {},
    Set,
    Map,
    Promise,
    Error,
    Event: class FakeEvent { constructor(type) { this.type = type; } },
    setTimeout: fn => { fn(); return 1; },
    console,
    _rapierStoredVendorsPending: new Map(),
    _rapierFirstEarlyClosed: false,
    _rapierRuntimeFiles: {
      begin() {
        events.push('runtime-files-begin');
      },
    },
    _rapierWhenRuntime: async id => {
      unpackOrder.push(id);
    },
    _rapierInflateVendor: async id => {
      if (id === 'rapier-platform-runtime') return [{name: 'rapier-platform.js', source: '1;'}];
      if (id === 'rapier-styles-runtime') return [];
      if (id === 'rapier-editor-runtime') {
        return [
          {name: 'rapier-ui.html', source: '<div></div>'},
          {name: 'rapier-shared.js', source: '1;', bytes: new Uint8Array([49])},
          {name: 'rapier-editor.js', source: '2;', bytes: new Uint8Array([50])},
        ];
      }
      return [];
    },
    _rapierExecuteVendorSource: name => {
      events.push('vendor:' + name);
    },
    _rapierLoadPaintStyles: async () => {
      events.push('paint-styles');
      return {sheets: [{id: 's1'}], fonts: Promise.resolve()};
    },
    _rapierShowFirstEarly: async () => {
      events.push('show-first-early');
      return true;
    },
    _rapierShowFirstPaint: async () => {
      events.push('show-first-paint');
      return true;
    },
    _rapierExecuteBootSource: async span => {
      events.push('boot:' + span.name);
    },
    window: {
      dispatchEvent: () => {},
    },
    document: {
      getElementById: id => {
        if (id === 'rapier-first-early') return {id};
        if (id === 'rapier-first-screen') return {after() {}};
        if (id === 'rapier-ui-slot') return {replaceWith() {}};
        if (id === 's1') return {id};
        return {textContent: 'packed'};
      },
      createElement: () => ({innerHTML: '', content: {}}),
    },
  });
  startCtx.globalThis = startCtx;
  vm.runInContext(startSrc, startCtx);
  await startCtx._rapierStartRuntime();

  assert.equal(unpackOrder[0], 'rapier-styles-runtime', 'styles unpack must be queued first');
  const paintIdx = events.indexOf('paint-styles');
  const earlyIdx = events.indexOf('show-first-early');
  const platformIdx = events.indexOf('vendor:rapier-platform.js');
  const sharedIdx = events.indexOf('boot:rapier-shared.js');
  assert.ok(paintIdx >= 0 && earlyIdx > paintIdx, 'paint styles and early reveal must run');
  assert.ok(platformIdx > earlyIdx, `platform vendor execution must follow early screen reveal, got order: ${events.join(', ')}`);
  assert.ok(sharedIdx > platformIdx, 'platform vendor execution must finish before shared/editor boot scripts');
});

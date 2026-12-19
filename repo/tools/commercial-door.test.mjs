// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

test('rapier-app.css hides editor chrome under html.rapier-commercial-start until #commercial-overlay opens', () => {
  const css = fs.readFileSync(path.join(ROOT, 'editor/styles/rapier-app.css'), 'utf8');
  assert.match(
    css,
    /html\.rapier-commercial-start\s+body:not\(\.rapier-boot-failed\)\s*>\s*\*:not\(#commercial-overlay\):not\(#toast-root\):not\(#confirm-overlay\):not\(#sr-live\)\s*\{\s*visibility:\s*hidden\s*\}/,
  );
});

test('/commercial starts loading sheets beside boot, holds rapier-commercial-start, and releases on open or failure', async () => {
  const uiOpenSrc = fs.readFileSync(path.join(ROOT, 'editor/ui-open.js'), 'utf8');

  const runScenario = async ({resolveReady}) => {
    const classes = new Set();
    const elements = new Map();
    const opened = [];
    let partReadyCalls = 0;
    let resolveSheets;
    const sheetsPromise = new Promise(res => { resolveSheets = res; });

    const document = {
      documentElement: {
        classList: {
          add: (...names) => names.forEach(n => classes.add(n)),
          remove: (...names) => names.forEach(n => classes.delete(n)),
          contains: n => classes.has(n),
        },
      },
      getElementById: id => elements.get(id) || null,
    };

    const ctx = vm.createContext({
      window: {},
      document,
      location: {protocol: 'https:', pathname: '/commercial'},
      _rapierPartAvailable: id => id === 'sheets',
      _rapierPartReady: id => {
        assert.equal(id, 'sheets');
        partReadyCalls++;
        return sheetsPromise;
      },
      _rapierSheetsPart: null,
      _rapierUi: {refs: {settingsOverlay: null}},
      closeDialog() {},
      openDialog: (el, opts) => opened.push({el, opts}),
      _rapierDoorPathMark() {},
      _rapierRenderDocumentHead() {},
    });
    ctx.globalThis = ctx;

    vm.runInContext(uiOpenSrc, ctx);

    assert.equal(classes.has('rapier-commercial-start'), true, 'sets rapier-commercial-start at evaluation');
    assert.equal(partReadyCalls, 1, 'starts loading sheets beside boot before rapierBoot finishes');

    ctx._rapierUiOpenPrivacy('commercial');
    assert.equal(partReadyCalls, 1, 'reuses in-flight sheets load without duplicate _rapierPartReady');
    assert.equal(classes.has('rapier-commercial-start'), true, 'keeps editor hidden while sheets is still loading');

    if (resolveReady) {
      const dlg = {id: 'commercial-overlay'};
      ctx._rapierSheetsPart = {
        ensureCommercial: () => {
          elements.set('commercial-overlay', dlg);
          return dlg;
        },
      };
      resolveSheets(true);
      await new Promise(r => setTimeout(r, 10));
      assert.equal(opened.length, 1, 'opens #commercial-overlay once sheets arrives');
      assert.equal(opened[0].el.id, 'commercial-overlay');
      assert.equal(classes.has('rapier-commercial-start'), false, 'clears rapier-commercial-start when sheet opens');
    } else {
      resolveSheets(false);
      await new Promise(r => setTimeout(r, 10));
      assert.equal(opened.length, 0, 'does not open missing overlay on part refusal');
      assert.equal(classes.has('rapier-commercial-start'), false, 'clears rapier-commercial-start on failure');
    }
  };

  await runScenario({resolveReady: true});
  await runScenario({resolveReady: false});
});

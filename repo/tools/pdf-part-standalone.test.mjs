// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

test('_rapierEnsurePdfImportPlugin installs PDF reader when convert part (_rapierImportProgress) is not loaded', async () => {
  const src = fs.readFileSync(new URL('../interchange/pdf-part.js', import.meta.url), 'utf8');
  let installed = false;
  let loaded = false;
  const ctx = vm.createContext({
    AbortController,
    DOMException,
    RapierPdfPlugin: {
      downloadBytes: 6120600,
      checkInstalled: async () => installed,
      install: async ({onProgress}) => { onProgress?.(0.5); installed = true; },
      ensureLoaded: async () => { loaded = true; },
    },
    _rapierUiAndroid: () => false,
    _rapierPdfSettingsRefresh() {},
    rapierConfirm: async () => true,
  });
  ctx.globalThis = ctx;
  vm.runInContext(src, ctx);
  const run = {controller: new AbortController(), banner: null};
  assert.equal(await ctx._rapierEnsurePdfImportPlugin(run), true);
  assert.equal(installed, true);
  assert.equal(loaded, true);
});

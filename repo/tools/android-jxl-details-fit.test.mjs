// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

test('Image Details Longer Side segmented switch fits ORIGINAL cleanly on 390px phones', () => {
  const css = readFileSync(new URL('../editor/styles/rapier-jxl.css', import.meta.url), 'utf8');
  assert.match(css, /@media\s*\(max-width:440px\)\{\.link-dialog\s+\.theme-switcher__btn\{/);
  assert.match(css, /\.link-dialog\s+\.theme-switcher__btn:first-child\{flex-grow:1\.4\}/);
});

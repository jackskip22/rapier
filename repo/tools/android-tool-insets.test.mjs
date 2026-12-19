// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const FILES = ["../editor/styles/rapier-tool-view.css","../editor/styles/rapier-jxl.css","../editor/styles/rapier-diff.css","../editor/styles/rapier-convert.css","../editor/styles/rapier-diagrams.css"];

test('Android tool overlays and JPEG XL crop controls honor --native-inset-* system bar insets', () => {
  for (const rel of FILES) {
    const css = readFileSync(new URL(rel, import.meta.url), 'utf8');
    const bare = [...css.matchAll(/(?<!var\(--native-inset-(?:top|bottom|left|right),\s*)env\(safe-area-inset-(top|bottom|left|right),\s*0(?:px)?\)/g)];
    assert.equal(bare.length, 0, rel + ' has bare env(safe-area-inset-*) without --native-inset-*');
  }
  const jxl = readFileSync(new URL('../editor/styles/rapier-jxl.css', import.meta.url), 'utf8');
  assert.match(jxl, /\.rapier-jxl-crop\{[^}]*padding-top:var\(--native-inset-top,env\(safe-area-inset-top,0px\)\)/);
  assert.match(jxl, /\.rapier-jxl-crop__controls\{[^}]*--native-inset-bottom/);
});

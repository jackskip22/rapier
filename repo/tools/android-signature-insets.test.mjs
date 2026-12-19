// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

test('Sign mode bars, compose pane, and pad sheet honor Android --native-inset-* system bar insets', () => {
  const css = readFileSync(new URL('../editor/styles/rapier-signature.css', import.meta.url), 'utf8');
  const bare = [...css.matchAll(/(?<!var\(--native-inset-(?:top|bottom|left|right),\s*)env\(safe-area-inset-(top|bottom|left|right),\s*0(?:px)?\)/g)];
  assert.equal(bare.length, 0, 'every safe-area-inset in rapier-signature.css must read --native-inset-* first on Android edge-to-edge WebView');
  assert.match(css, /\.rapier-signature-topbar\s*\{[^}]*--native-inset-top/);
  assert.match(css, /\.rapier-signature-bar\s*\{[^}]*--native-inset-bottom/);
  assert.match(css, /\.rapier-signature-sheet\s*\{[^}]*--native-inset-bottom/);
});

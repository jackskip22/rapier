// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {cardHtml} from './og-card.mjs';

test('a card writes its words as text', () => {
  const html = cardHtml({name: 'rapier', line: 'Tables & <b>lists</b>', detail: 'Say "hi" <img src=x onerror=alert(1)>', site: 'rapier.website/a&b'});
  assert.ok(html.includes('Tables &amp; &lt;b&gt;lists&lt;/b&gt;'));
  assert.ok(html.includes('Say &quot;hi&quot; &lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(!/<b>lists|<img src=x/.test(html));
  assert.ok(html.includes('rapier.website/a&amp;b'));
});
test('a card without a description reads empty, never "undefined"', () => {
  assert.ok(!cardHtml({name: 'rapier', line: 'x', site: 'rapier.website'}).includes('undefined'));
});

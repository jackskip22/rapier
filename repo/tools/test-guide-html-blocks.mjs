#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {guideResult} from '../agent/guide.mjs';
import {HTML_ELEMENTS} from '../spec/html-blocks.mjs';

const guide = guideResult({topic: 'blocks'}).instructions;
const html = guide.slice(guide.indexOf('HTML previews use'));
assert.ok(html.length > 200, 'the blocks guide has an HTML section');
assert.doesNotMatch(html, /edit it with block:/, 'the guide must not suggest a top-level edit block field');
assert.match(html, /changes \[\{old,new,block:"prices"\}\]/, 'the guide shows block inside a change');
const catalog = readFileSync(new URL('../agent/catalog.mjs', import.meta.url), 'utf8');
assert.match(catalog, /object\(\{old: text, new: text, \.\.\.scope\}/, 'the catalog still scopes changes by block');
const allowed = new Set(HTML_ELEMENTS);
for (const tag of ['script', 'canvas', 'output', 'iframe']) {
  assert.ok(!allowed.has(tag), tag + ' is not rendered by the preview');
  assert.match(html, new RegExp('\\b' + tag + '\\b'), 'the guide names ' + tag + ' as removed');
}
assert.match(html, /tell the person/i, 'the guide says to tell the person when an interactive request cannot run');
console.log('guide html blocks: ok');

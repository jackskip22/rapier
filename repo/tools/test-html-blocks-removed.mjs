#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {stubRuntime, call} from './witnesses/_hosted-lib.mjs';
import {htmlRemoved} from '../spec/html-blocks.mjs';

assert.deepEqual(htmlRemoved('<div><script>if (a<b) x()</script><form><input><button>Go</button></form><canvas></canvas><b>ok</b></div>'), ['script', 'form', 'canvas']);
assert.deepEqual(htmlRemoved('<svg><rect/><circle/></svg><p>plain</p>'), []);

const kept = '```html {#card height=auto}\n<div class="card"><b>Static</b></div>\n```\n';
const env = stubRuntime(), opened = await call(env, 'open', {text: '# Blocks\n\n' + kept, filename: 'blocks.md'});
const document = opened.document;
const plain = await call(env, 'read', {document, block: 'card'});
assert.equal(plain.removed, undefined, 'a block the preview shows whole reports nothing');
const edited = await call(env, 'edit', {document, revision: plain.revision, changes: [{block: 'card', old: '<b>Static</b>', new: '<b>Static</b><script>go()</script><canvas></canvas>'}]});
assert.equal(edited.outcome, 'applied', JSON.stringify(edited));
assert.deepEqual(edited.removed, ['script', 'canvas'], 'the edit receipt names what the preview removes');
assert.deepEqual((await call(env, 'read', {document, block: 'card'})).removed, ['script', 'canvas'], 'read {block} names it too');
const other = await call(env, 'edit', {document, revision: edited.revision, changes: [{old: '# Blocks', new: '# Blocks, again'}]});
assert.equal(other.removed, undefined, 'an edit that leaves the block alone reports nothing');
console.log('html blocks removed: ok');

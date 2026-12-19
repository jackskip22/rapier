// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const doorSource = fs.readFileSync(path.join(ROOT, 'editor/review-door.js'), 'utf8');
const ME = 'person:11111111-1111-4111-8111-111111111111';

async function loadsReview(actors) {
  const needed = [];
  const ctx = vm.createContext({
    console, Promise, Object, Array, Set, Map, JSON, Boolean, String, Number,
    setTimeout: fn => { queueMicrotask(fn); return 1; }, clearTimeout() {},
    document: {createElement: () => ({addEventListener() {}, remove() {}, isConnected: false}), getElementById: () => null},
    RapierParts: {has: id => id === 'review', need: async id => { needed.push(id); throw new Error('not here'); }},
    _rapierLive: {active: () => false, author: () => null},
    _rapierLocalAuthor: () => ({id: ME}),
    rapier: {
      undo: {ledger: actors.map(([actor, operation]) => ({transaction: {actor, operation}}))},
      document: {source: {contains: () => false}}, review: null, identity: {authority: 'a'}, revision: {settled: 1},
    },
  });
  ctx.globalThis = ctx;
  vm.runInContext(doorSource, ctx);
  ctx.RapierChanges.schedule();
  for (let i = 0; i < 6; i++) await new Promise(resolve => setImmediate(resolve));
  return needed.includes('review');
}

test('Notes\' own write of a note is not another person\'s edit', async () => {
  assert.equal(await loadsReview([[{kind: 'human', id: 'da0d73600d80451b9975dfdee9c5d5d9'}, 'notes.write'], [{kind: 'human', id: ME}, 'document.embed-image']]), false);
});

test('the person\'s own edits and the old local id do not load review', async () => {
  assert.equal(await loadsReview([[{kind: 'human', id: ME}, 'document.type'], [{kind: 'human', id: 'local'}, 'document.type']]), false);
});

test('another person\'s edit on this page loads review, and so does an agent\'s', async () => {
  assert.equal(await loadsReview([[{kind: 'human', id: 'person:22222222-2222-4222-8222-222222222222'}, 'document.type']]), true);
  assert.equal(await loadsReview([[{kind: 'agent', id: 'agent'}, 'document.type']]), true);
});

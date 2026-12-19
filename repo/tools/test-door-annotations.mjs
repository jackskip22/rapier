// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {mcpDescriptors} from '../agent/catalog.mjs';

const TABLE = {
  open:   {readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true,
    why: 'creates or resumes a workspace (write, additive); url resumes an authorized editor link; file imports a host file'},
  read:   {readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false,
    why: 'text, image, outline, state, history, guide and Notes search only read stored state'},
  edit:   {readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false,
    why: 'whole-document replacement, rename and Note fields (trashed, archived) overwrite or remove; acts stay in the store'},
  undo:   {readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false,
    why: 'reverts an act, discarding its content; a repeat reverts another act'},
  show:   {readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true,
    why: 'preferences replace device settings and the file picker can replace the current document'},
  export: {readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true,
    why: 'save and sync can overwrite files; clipboard replaces the current clipboard contents'},
  convert: {readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false,
    why: 'makes new files from the bytes it is given; touches no document, file or setting and fetches nothing'},
  feedback: {readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true,
    why: 'sends one line to the Rapier team outside the document store; touches no document, file or setting, and a repeat sends another'},
};

for (const [label, listing] of [['anonymous', mcpDescriptors()], ['oauth', mcpDescriptors({auth: 'oauth'})]]) {
  test(`door annotations, ${label} listing`, () => {
    assert.deepEqual(listing.map(t => t.name).sort(), Object.keys(TABLE).sort());
    for (const tool of listing) {
      const {why, ...hints} = TABLE[tool.name];
      const {title, ...actual} = tool.annotations;
      assert.deepEqual(actual, hints, `${tool.name}: ${why}`);
    }
  });
}

test('private deletion, replacement and revocation operations retain destructive hints', () => {
  const listing = mcpDescriptors({editor: true});
  for (const name of ['document.delete', 'document.rotate_capability', 'document.connect_agents', 'editor.pair'])
    assert.equal(listing.find(tool => tool.name === name)?.annotations.destructiveHint, true, name);
});

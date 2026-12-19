// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
import acorn from '../agent/vendor/acorn.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function topDeclaredNames(filePath) {
  const src = fs.readFileSync(filePath, 'utf8');
  const tree = acorn.parse(src, {ecmaVersion: 'latest', sourceType: 'script'});
  const body = tree.body[0]?.declarations?.[0]?.init?.callee?.body?.body || tree.body;
  const out = [];
  for (const node of body) {
    if (node.type === 'FunctionDeclaration' && node.id) out.push(node.id.name);
    else if (node.type === 'VariableDeclaration') {
      for (const row of node.declarations) if (row.id.type === 'Identifier') out.push(row.id.name);
    }
  }
  return out;
}

test('Rank 15 dead-code cut: unreachable rendered replacement helpers leave editor/engine.js while _rapierReplaceMarkdownResolved stays for syntax definition insertion', () => {
  const enginePath = path.join(ROOT, 'editor/engine.js');
  const engineSrc = fs.readFileSync(enginePath, 'utf8');
  const engineNames = new Set(topDeclaredNames(enginePath));

  for (const dead of [
    '_RAPIER_RENDERED_BLOCK_BREAK',
    '_rapierRenderedReplacementChunks',
    '_rapierSpliceRenderedBlock',
    '_rapierReplaceRenderedText',
    '_rapierGrowRenderedAppend',
  ]) {
    assert.equal(engineNames.has(dead), false, `${dead} is cut from editor/engine.js`);
    assert.equal(engineSrc.includes(dead), false, `${dead} has zero residual references in editor/engine.js`);
  }

  assert.equal(engineNames.has('_rapierReplaceMarkdownResolved'), true, '_rapierReplaceMarkdownResolved stays for _rapierInsertDefinitionTransaction');
  assert.ok(engineSrc.includes('/* RAPIER_RENDERED_EDITS_MODULE */'), 'satellite slot marker RAPIER_RENDERED_EDITS_MODULE remains intact');

  const findSrc = fs.readFileSync(path.join(ROOT, 'editor/find-controller.js'), 'utf8');
  assert.equal(findSrc.includes('_rapierReplaceMarkdownResolved'), false);
  assert.equal(findSrc.includes('_rapierReplaceRenderedText'), false);
});

test('Rank 15 runtime behavior: _rapierReplaceMarkdownResolved commits syntax insertion and refuses unsupported non-syntax rendered replacement cleanly', async () => {
  const engineSrc = fs.readFileSync(path.join(ROOT, 'editor/engine.js'), 'utf8');
  const start = engineSrc.indexOf('async function _rapierReplaceMarkdownResolved(');
  const end = engineSrc.indexOf('\nfunction _rapierChangeSetMetadata(', start);
  assert.ok(start >= 0 && end > start);
  const fnSrc = engineSrc.slice(start, end);

  let replacedMarkdown = null;
  let checkpointed = 0;
  const editDiv = {_rapierCheckpointFresh: true};
  const wrapper = {
    dataset: {blockId: '1'},
    classList: {contains: cls => cls === 'block-wrapper--editing'},
    querySelector: sel => sel === ':scope > .block-edit' ? editDiv : null,
  };
  const range = {
    startContainer: editDiv,
    cloneContents: () => 'anchor',
    deleteContents: () => {},
  };
  const ctx = vm.createContext({
    String,
    Number,
    rapier: {undo: {ledger: []}},
    _rapierTransactionRuntime: {compound: null},
    _rapierSelectResolvedMarkdownRange: () => true,
    _rangeBoundaryWrapper: () => wrapper,
    _rapierSemanticProjection: () => 'hello',
    _nodeInside: () => true,
    _setCursorCharOffset: () => {},
    _rapierPastePart: {
      replaceRangeWithMarkdown: async (_r, text, opts) => {
        replacedMarkdown = {text, opts};
        ctx.rapier.undo.ledger.push({id: 1});
      },
    },
    _rapierCheckpointEdit: () => { checkpointed++; },
    _rapierMutationConflict: (msg, code) => { throw Object.assign(new Error(msg), {code}); },
    window: {getSelection: () => ({rangeCount: 1, getRangeAt: () => range})},
  });
  vm.runInContext(fnSrc, ctx);

  const resolved = {startBlock: {id: 1}, endBlock: {id: 1}, start: 0, end: 5, record: {anchor: {selected: 'hello'}}};
  const res = await ctx._rapierReplaceMarkdownResolved('![alt][ref]', resolved, {syntax: true});
  assert.equal(res, true);
  assert.equal(replacedMarkdown.text, '![alt][ref]');
  assert.equal(replacedMarkdown.opts.plainText, true);
  assert.equal(checkpointed, 1);

  await assert.rejects(
    () => ctx._rapierReplaceMarkdownResolved('rendered text', resolved, {syntax: false}),
    err => err.code === 'unsupported_replacement'
  );
});

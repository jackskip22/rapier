// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import acorn from '../agent/vendor/acorn.mjs';
import {PARTS, PART_IDS, inlineParts, partElement} from './parts.mjs';
import {carry} from '../skills/rapier-html/wrap.mjs';
import * as kernel from '../agent/kernel.mjs';
import * as kernelCore from '../agent/kernel-core.mjs';
import * as humanMessage from '../agent/human-message.mjs';
import * as catalog from '../agent/catalog.mjs';
import {pairedShell} from '../mcp/paired.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function topDeclaredNames(filePath) {
  const src = fs.readFileSync(filePath, 'utf8');
  const tree = acorn.parse(src, {ecmaVersion: 'latest', sourceType: 'module'});
  const out = [];
  for (const node of tree.body) {
    const decl = node.type === 'ExportNamedDeclaration' ? node.declaration : node;
    if (!decl) continue;
    if (decl.type === 'FunctionDeclaration' || decl.type === 'ClassDeclaration') {
      if (decl.id) out.push(decl.id.name);
    } else if (decl.type === 'VariableDeclaration') {
      for (const row of decl.declarations) {
        if (row.id.type === 'Identifier') out.push(row.id.name);
      }
    }
  }
  return out;
}

test('PARTS registers agent without fetched so saved copies carry it', () => {
  assert.ok(PART_IDS.includes('agent'));
  const agent = PARTS.find(part => part.id === 'agent');
  assert.ok(agent);
  assert.equal(agent.fetched, undefined);
  assert.deepEqual(agent.scripts, ['editor/agent-bar.js', 'agent/presence.js', 'editor/will-popover.js', 'agent/browser.js']);
  assert.deepEqual(agent.styles, []);
  assert.deepEqual(Object.keys(agent.globals).sort(), [
    'RapierAgentCatalog',
    'RapierAgentEditor',
    'RapierAgentMarkdown',
    'RapierAgentVisual',
    'RapierCursorMotion',
    'RapierCustodyBridge',
    'RapierDoorIdentity',
    'RapierKernel',
    'RapierLiveMerge',
    'RapierLiveSession',
    'RapierPageRules',
  ]);
  const custodyOwners = PARTS.filter(part => part.globals?.RapierCustodyBridge);
  assert.deepEqual(custodyOwners.map(part => part.id), ['agent']);
  assert.equal(custodyOwners[0].globals.RapierCustodyBridge, 'editor/custody-bridge.mjs');
  assert.ok(PARTS.find(part => part.id === 'notes').scripts.includes('editor/live.js'));
  const gradle = fs.readFileSync(path.join(ROOT, 'android/app/build.gradle.kts'), 'utf8');
  assert.ok(gradle.includes('"rapier-agent-*.txt"'));

  const shell = '<!doctype html><html><body><script type="application/rapier-runtime" id="rapier-editor-runtime">core</script>\n</body></html>';
  const fakeParts = PART_IDS.map(id => ({id, body: 'body_' + id, element: partElement(id, 'body_' + id)}));
  const inlined = inlineParts(shell, fakeParts);
  assert.ok(inlined.includes('id="rapier-part-agent"'), 'inlineParts embeds rapier-part-agent');
  const carried = carry(inlined, []);
  assert.ok(carried.includes('id="rapier-part-agent"'), 'wrap.mjs carry() retains rapier-part-agent in base saved copies');
});

test('kernel.mjs and operation-contracts.mjs split cleanly with zero duplicated declarations', () => {
  for (const fn of ['imageDeletionSplices', 'inkDeletionSplices', 'enforceWillReferences', 'enforceWill', 'minimalSplice']) {
    assert.equal(typeof kernelCore[fn], 'function', `kernel-core exports ${fn}`);
    assert.equal(kernel[fn], kernelCore[fn], `kernel re-exports identical ${fn}`);
  }
  assert.equal(kernelCore.paintUndoChanges, undefined, 'paintUndoChanges moved out of kernel-core into the agent part');
  assert.equal(typeof kernel.paintUndoChanges, 'function', 'kernel exports paintUndoChanges');
  assert.equal(kernelCore.createKernel, undefined, 'createKernel lives only in the agent part');
  assert.equal(typeof kernel.createKernel, 'function');

  const coreNames = new Set(topDeclaredNames(path.join(ROOT, 'agent/kernel-core.mjs')));
  const agentNames = topDeclaredNames(path.join(ROOT, 'agent/kernel.mjs'));
  const overlap = agentNames.filter(name => coreNames.has(name));
  assert.deepEqual(overlap, [], 'no helper is declared twice across kernel-core.mjs and kernel.mjs');

  assert.equal(humanMessage.HUMAN_MESSAGE_CODE_POINTS, 2000);
  assert.equal(catalog.clipHumanMessage, humanMessage.clipHumanMessage);
  const hmNames = new Set(topDeclaredNames(path.join(ROOT, 'agent/human-message.mjs')));
  const ocNames = topDeclaredNames(path.join(ROOT, 'agent/operation-contracts.mjs'));
  assert.deepEqual(ocNames.filter(name => hmNames.has(name)), []);
});

test('built pages keep rapier.html free of inline parts while app views and saved copies carry rapier-part-agent', () => {
  const pagePath = path.join(ROOT, 'rapier.html');
  const page = fs.readFileSync(pagePath, 'utf8');
  assert.deepEqual(page.match(/id="rapier-part-[a-z0-9-]*"/g) || [], []);
  assert.equal(page.includes('id="lib-acorn"'), false, 'acorn moved out of rapier.html into its part');

  const appPath = path.join(ROOT, 'dist/chatgpt/rapier-app.html');
  if (fs.existsSync(appPath)) {
    const appHtml = fs.readFileSync(appPath, 'utf8');
    assert.deepEqual(appHtml.match(/id="rapier-part-[a-z0-9-]*"/g), ['id="rapier-part-partshared"', 'id="rapier-part-diff"', 'id="rapier-part-review"', 'id="rapier-part-agent"']);
    const pairedHtml = pairedShell(appHtml);
    assert.deepEqual(pairedHtml.match(/id="rapier-part-[a-z0-9-]*"/g), ['id="rapier-part-partshared"', 'id="rapier-part-diff"', 'id="rapier-part-review"', 'id="rapier-part-agent"']);
  }
  const portablePath = path.join(ROOT, 'dist/chatgpt/rapier.html');
  if (fs.existsSync(portablePath)) {
    const portableHtml = fs.readFileSync(portablePath, 'utf8');
    assert.ok(portableHtml.includes('id="rapier-part-agent"'));
  }
});

test('kernel selective undo reverses an earlier agent edit while keeping a later human edit', async () => {
  let now = 1700000000000;
  let seq = 0;
  const mintId = prefix => `${prefix}${++seq}`;
  const initial = kernel.createState({
    mintId,
    filename: 'notes.md',
    docKind: 'markdown',
    text: '# Field Notes\n\nAlpha paragraph.\n\nBeta paragraph.\n',
  });
  const instance = kernel.createKernel({
    state: initial,
    clock: () => (now += 10),
    mintId,
  });
  const agentCtx = {actor: 'agent', principal: 'claude', transport: 'webmcp', requestId: 'req_1'};
  const readRes = await instance.invoke('read', {}, agentCtx);
  assert.equal(readRes.outcome, 'ok');

  const editRes = await instance.invoke(
    'edit',
    {
      revision: readRes.revision,
      changes: [{old: 'Alpha paragraph.', new: 'Alpha edited by agent.'}],
      label: 'Rewrite alpha',
    },
    {...agentCtx, requestId: 'req_2'}
  );
  assert.equal(editRes.outcome, 'applied');
  const snapAfterAgent = instance.snapshot();
  const rawAct = editRes.act || editRes.change_id || snapAfterAgent.journal.at(-1).id;
  const agentActId = typeof rawAct === 'string' ? rawAct : rawAct?.id;
  assert.ok(agentActId);

  const afterHuman = snapAfterAgent.text.replace('Beta paragraph.', 'Beta edited by human.');
  instance.reconcile({text: afterHuman, filename: 'notes.md', docKind: 'markdown'}, {actor: 'human', principal: 'local'});
  assert.ok(instance.snapshot().text.includes('Alpha edited by agent.'));
  assert.ok(instance.snapshot().text.includes('Beta edited by human.'));

  const undone = await instance.undoHistoryAct({actId: agentActId}, {actor: 'human', principal: 'local', requestId: 'req_3'});
  assert.equal(undone.outcome, 'applied');
  const finalSnap = instance.snapshot();
  assert.ok(finalSnap.text.includes('Alpha paragraph.'));
  assert.ok(!finalSnap.text.includes('Alpha edited by agent.'));
  assert.ok(finalSnap.text.includes('Beta edited by human.'));
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stubRuntime, call, rpc, editorKeyFromPage} from './witnesses/_hosted-lib.mjs';
import {admitMaterialResult} from '../agent/material.mjs';
import * as Paint from '../draw/agent-paint.mjs';
import {blockText} from '../agent/text-surface.mjs';

test('pending painting 0.1s after an agent text edit survives an unsettled human_context report without document_changed', async () => {
  const env = stubRuntime({FIXTURE_KIND: 'oauth'});
  const initial = '# Canvas Notes\n\nParagraph one.\n';
  const {document} = await call(env, 'open', {text: initial});
  const editorKey = await editorKeyFromPage(env, document);

  const openDrawing = {
    open: true,
    session: 'draw_session_1',
    surfaceGeneration: 1,
    assetGeneration: null,
    occurrence: null,
    held: [{start: 0, end: 0}],
  };

  const ctx0 = await call(env, 'document.human_context', {
    document,
    editorKey,
    contextId: 'live-page',
    sequence: 1,
    expectedRevision: 0,
    visible: true,
    editing: false,
    view: 'formatted',
    drawing: openDrawing,
  });
  assert.equal(ctx0.outcome, 'ok', JSON.stringify(ctx0));

  const textEdit = await call(env, 'edit', {
    document,
    revision: 0,
    changes: [{old: 'Paragraph one.', new: 'Paragraph one updated.'}],
  });
  assert.equal(textEdit.outcome, 'applied', JSON.stringify(textEdit));

  const fence = blockText('rapier-draw', {id: 'sketch', alt: 'Sketch'}, JSON.stringify({
    figures: [{
      kind: 'paint',
      seed: 5,
      strokes: [{brush: 'rapier/pen', colour: '#1d5a8a', size: 5, points: [[12, 12, 0.7], [30, 28, 0.7]]}],
    }],
  }));
  const currentDoc = await call(env, 'read', {document});
  const paintArgs = {
    document,
    operation_id: 'paint-after-text-edit',
    revision: textEdit.revision,
    changes: [{after: currentDoc.text, insert: '\n' + fence + '\n'}],
  };
  const pending = await call(env, 'edit', paintArgs);
  assert.equal(pending.outcome, 'pending', JSON.stringify(pending));

  await call(env, 'document.human_context', {
    document,
    editorKey,
    contextId: 'live-page',
    sequence: 2,
    expectedRevision: textEdit.revision,
    visible: true,
    editing: true,
    view: 'formatted',
  });

  const synced = (await rpc(env, 'tools/call', {name: 'document.sync', arguments: {document, editorKey}})).result._meta.rapier.snapshot;
  assert.equal(synced.materialIntent?.status, 'pending', JSON.stringify(synced.materialIntent));

  const req = synced.materialIntent;
  const shape = await Paint.paintAgentStrokes(req.payload.strokes, req.payload.seed, req.payload.target, req.payload);
  const identity = {kind: 'material', documentId: req.documentId, revision: req.revision, job: req.job};
  const fact = {...identity, ...admitMaterialResult(req, {...identity, outcome: 'ok', value: shape})};
  const ack = await call(env, 'document.material_ack', {
    document,
    editorKey,
    materialId: req.id,
    expectedRevision: req.revision,
    fact,
  });
  assert.equal(ack.outcome, 'ok', JSON.stringify(ack));

  const finished = await call(env, 'edit', paintArgs);
  assert.equal(finished.outcome, 'applied', JSON.stringify(finished));
});

test('browser.js and apps.js do not misclassify remote live projections or ledger generation bumps as human document_changed during paint', async () => {
  const liveSource = readFileSync(new URL('../editor/live.js', import.meta.url), 'utf8');
  assert.match(liveSource, /projecting:\s*\(\)\s*=>\s*preparing\s*\|\|\s*applying/);

  const browserSource = readFileSync(new URL('../agent/browser.js', import.meta.url), 'utf8');
  const editingStart = browserSource.indexOf('  const composing = ');
  const editingEnd = browserSource.indexOf('  const pointerCurrent = ', editingStart);
  assert.ok(editingStart > 0 && editingEnd > editingStart);

  const probeEditing = new Function(
    'rapier', 'globalThis', '_rapierMutationBarrierActive', 'replacing', 'projecting', 'humanSequence', 'checkpointedSequence', 'lastInputAt',
    browserSource.slice(editingStart, editingEnd) + '\nreturn editing;'
  )(
    {composition: {source: false, block: false}, document: {blocks: []}},
    {_rapierLive: {projecting: () => true}},
    () => true,
    false,
    0,
    0,
    0,
    0
  );
  assert.equal(probeEditing(), false);

  assert.doesNotMatch(
    browserSource,
    /if \(!events\.length\) events\.push\(\{actor: replacing \? 'system' : 'human'/,
  );

  const appsSource = readFileSync(new URL('../agent/apps.js', import.meta.url), 'utf8');
  const matStart = appsSource.indexOf('  const materialIdentity = ');
  const matEnd = appsSource.indexOf('  function editorContextBusy()', matStart);
  assert.ok(matStart > 0 && matEnd > matStart);

  const sentCalls = [];
  const runAckProbe = async ({bumpEditEpoch = false}) => {
    sentCalls.length = 0;
    const lastEdit = 0;
    const localSnap = {documentId: 'doc_1', revision: 1, generation: 1, text: '# Doc\n', filename: 'Doc.md', docKind: 'markdown'};
    const currentSnap = {...localSnap, generation: 2};
    const intent = {id: 'mat_1', job: 'job_1', status: 'pending', documentId: 'doc_1', revision: 1, expiresAt: Date.now() + 60000};
    const base = {documentId: 'doc_1', revision: 1, materialIntent: intent};
    let bump = () => {};
    const host = {
      snapshot: async () => currentSnap,
      prepareMaterial: async () => {
        if (bumpEditEpoch) bump();
        return {outcome: 'ok', value: {id: 'p1'}};
      },
      closeAgentDrawingTurn() {},
    };
    const fn = new Function(
      'host', 'base', 'incoming', 'token', 'same', 'visible', 'editing', 'dirty', 'composing',
      'closed', 'closing', 'switching', 'openingSwitch', 'lastEdit', 'globalThis', 'call', 'captureIncoming', 'ensureResult', 'schedule', 'failed',
      `let materialFlight = null, editEpoch = 1;
       ` + appsSource.slice(matStart, matEnd) +
      `\nreturn {presentMaterial, bumpEpoch: () => { editEpoch++; }};`
    )(
      host, base, null, 'rpr_' + 'a'.repeat(43),
      (a, b) => a.documentId === b.documentId && a.text === b.text && a.filename === b.filename && a.docKind === b.docKind,
      () => true,
      () => true,
      false,
      false,
      false, false, false, false,
      lastEdit,
      {RapierKernel: {materialMatches: () => true}},
      async (name, args) => { sentCalls.push({name, args}); return {structuredContent: {outcome: 'ok', materialId: 'mat_1'}}; },
      () => {}, () => {}, () => {}, err => { throw err; }
    );
    bump = fn.bumpEpoch;
    fn.presentMaterial(localSnap, {expectedDocumentId: 'doc_1', expectedRevision: 1, expectedText: '# Doc\n', expectedGeneration: 1});
    await new Promise(resolve => setTimeout(resolve, 20));
    return sentCalls[0];
  };

  const quietAck = await runAckProbe({bumpEditEpoch: false});
  assert.equal(quietAck.args.fact.outcome, 'ok');

  const humanTypedAck = await runAckProbe({bumpEditEpoch: true});
  assert.equal(humanTypedAck.args.fact.outcome, 'refused');
  assert.equal(humanTypedAck.args.fact.reason, 'document_changed');
});

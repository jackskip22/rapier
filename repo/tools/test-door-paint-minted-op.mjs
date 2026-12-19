import test from 'node:test';
import assert from 'node:assert/strict';
import {stubRuntime, call, rpc, appsRpc, toolValue, editorKeyFromPage} from './witnesses/_hosted-lib.mjs';
import {admitMaterialResult} from '../agent/material.mjs';
import * as Paint from '../draw/agent-paint.mjs';
import {blockText} from '../agent/text-surface.mjs';

test('painting edit without operation_id returns a minted operation_id so retries collect the result instead of painting again', async () => {
  const env = stubRuntime({FIXTURE_KIND: 'oauth'});
  const initial = '# Sketchbook\n\nFirst page.\n';
  const opened = toolValue((await appsRpc(env, 'tools/call', {name: 'open', arguments: {text: initial}})).result);
  const document = opened.document;
  const editorKey = await editorKeyFromPage(env, document);

  await call(env, 'document.human_context', {
    document,
    editorKey,
    contextId: 'sketch-editor',
    sequence: 1,
    expectedRevision: 0,
    visible: true,
    editing: false,
    view: 'formatted',
  });

  const fence = blockText('rapier-draw', {id: 'sun', alt: 'Sun'}, JSON.stringify({
    figures: [{
      kind: 'paint',
      seed: 9,
      strokes: [{brush: 'rapier/pen', colour: '#d97706', size: 8, points: [[18, 18, 0.8], [42, 30, 0.7]]}],
    }],
  }));
  const editArgs = {
    document,
    revision: 0,
    changes: [{after: initial, insert: '\n' + fence + '\n'}],
  };

  const firstReply = toolValue((await appsRpc(env, 'tools/call', {name: 'edit', arguments: editArgs})).result);
  assert.equal(firstReply.outcome, 'pending');
  assert.equal(typeof firstReply.operation_id, 'string');
  assert.ok(firstReply.operation_id.length > 0);
  assert.equal(firstReply.next.includes('had no operation_id'), false);
  assert.match(firstReply.next, /operation_id/);

  const synced = (await rpc(env, 'tools/call', {name: 'document.sync', arguments: {document, editorKey}})).result._meta.rapier.snapshot;
  const req = synced.materialIntent;
  assert.equal(req?.status, 'pending');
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
  assert.equal(ack.outcome, 'ok');

  const collected = toolValue((await appsRpc(env, 'tools/call', {
    name: 'edit',
    arguments: {...editArgs, operation_id: firstReply.operation_id},
  })).result);
  assert.equal(collected.outcome, 'applied', JSON.stringify(collected));
  assert.equal(collected.revision, 1);

  const replay = toolValue((await appsRpc(env, 'tools/call', {
    name: 'edit',
    arguments: {...editArgs, operation_id: firstReply.operation_id},
  })).result);
  assert.equal(replay.outcome, 'applied');
  assert.equal(replay.revision, 1);
});

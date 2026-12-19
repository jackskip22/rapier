import test from 'node:test';
import assert from 'node:assert/strict';
import {stubRuntime, call, rpc, editorKeyFromPage} from './witnesses/_hosted-lib.mjs';
import {hostedMaterialCaller} from './witnesses/_hosted-material.mjs';
import {blockText} from '../agent/text-surface.mjs';
import {guideResult} from '../agent/guide.mjs';

test('show {act} and show {act, target:"passage"} reveal paintings without base64 comparison or passage_too_large', async () => {
  const env = stubRuntime({FIXTURE_KIND: 'oauth'});
  const initial = '# Studio\n\nOpening notes.\n';
  const {document} = await call(env, 'open', {text: initial});
  const editorKey = await editorKeyFromPage(env, document);
  const paintAgent = hostedMaterialCaller(env, {document, editorKey, contextId: 'studio-view'});

  const fence = blockText('rapier-draw', {id: 'garden', alt: 'Garden sketch'}, JSON.stringify({
    figures: [{
      kind: 'paint',
      seed: 3,
      strokes: [{brush: 'rapier/pen', colour: '#245a96', size: 6, points: [[16, 16, 0.7], [32, 24, 0.7], [48, 30, 0.6]]}],
    }],
  }));
  const painted = await paintAgent('edit', {
    revision: 0,
    changes: [{after: initial, insert: '\n' + fence + '\n'}],
  });
  assert.equal(painted.outcome, 'applied');
  const paintAct = typeof painted.act === 'string' ? painted.act : painted.act?.id;
  assert.ok(paintAct);

  const sync = async () => (await rpc(env, 'tools/call', {name: 'document.sync', arguments: {document, editorKey}})).result._meta.rapier.snapshot;
  const snapAfterPaint = await sync();
  await call(env, 'document.human_context', {
    document,
    editorKey,
    contextId: 'studio-view',
    sequence: 10,
    expectedRevision: snapAfterPaint.revision,
    visible: true,
    editing: false,
    view: 'formatted',
  });

  const shownAct = await call(env, 'show', {document, act: paintAct});
  assert.notEqual(shownAct.reason, 'passage_too_large');
  assert.equal(shownAct.compareId, undefined);
  assert.equal(shownAct.mode, undefined);
  assert.ok(shownAct.outcome === 'pending' || shownAct.outcome === 'ok', JSON.stringify(shownAct));
  assert.equal(shownAct.block, 'garden');

  const viewAfterAct = await sync();
  assert.equal(viewAfterAct.compare, null);
  assert.equal(viewAfterAct.viewIntent?.kind, 'document');
  const occurrenceSlice = viewAfterAct.text.slice(viewAfterAct.viewIntent.start, viewAfterAct.viewIntent.end);
  assert.match(occurrenceSlice, /^!\[Garden sketch\]\[/);
  assert.equal(occurrenceSlice.includes('base64'), false);

  await call(env, 'document.view_ack', {
    document,
    editorKey,
    expectedRevision: viewAfterAct.revision,
    viewId: viewAfterAct.viewIntent.id,
    status: 'presented',
  });

  const shownPassage = await call(env, 'show', {document, act: paintAct, target: 'passage'});
  assert.notEqual(shownPassage.reason, 'passage_too_large');
  assert.ok(shownPassage.outcome === 'pending' || shownPassage.outcome === 'ok', JSON.stringify(shownPassage));

  const viewAfterPassage = await sync();
  assert.equal(viewAfterPassage.viewIntent?.kind, 'document');
  await call(env, 'document.view_ack', {
    document,
    editorKey,
    expectedRevision: viewAfterPassage.revision,
    viewId: viewAfterPassage.viewIntent.id,
    status: 'presented',
  });

  const shownBlock = await call(env, 'show', {document, block: 'garden'});
  assert.notEqual(shownBlock.reason, 'passage_too_large');
  assert.ok(shownBlock.outcome === 'pending' || shownBlock.outcome === 'ok', JSON.stringify(shownBlock));

  const viewAfterBlock = await sync();
  await call(env, 'document.view_ack', {
    document,
    editorKey,
    expectedRevision: viewAfterBlock.revision,
    viewId: viewAfterBlock.viewIntent.id,
    status: 'presented',
  });

  const proseEdited = await call(env, 'edit', {
    document,
    revision: viewAfterBlock.revision,
    changes: [{old: 'Opening notes.', new: 'Revised studio notes.'}],
  });
  assert.equal(proseEdited.outcome, 'applied');
  const proseAct = typeof proseEdited.act === 'string' ? proseEdited.act : proseEdited.act?.id;
  await call(env, 'document.human_context', {
    document,
    editorKey,
    contextId: 'studio-view',
    sequence: 11,
    expectedRevision: proseEdited.revision,
    visible: true,
    editing: false,
    view: 'formatted',
  });
  const proseShown = await call(env, 'show', {document, act: proseAct});
  assert.equal(proseShown.mode, 'applied_changes');
  assert.equal(typeof proseShown.compareId, 'string');
});

test('overview guide clarifies show {block} without semicolons', () => {
  const overview = guideResult({topic: 'overview'}).instructions;
  const showSection = overview.slice(overview.indexOf('## Show'), overview.indexOf('## Notes'));
  assert.match(showSection, /show \{block/);
  assert.equal(showSection.includes(';'), false);
});

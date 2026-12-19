import test from 'node:test';
import assert from 'node:assert/strict';
import * as ledgerKit from '../kit/rapier-ledger.mjs';
import {mergeText} from '../kit/ledger/text-merge.mjs';
import {parseComments, createCommentSourceOwner, commentAnchor} from '../spec/md-comments.mjs';
import {mergeSource, replay} from '../kernel/live-merge.mjs';
import {createKernel, createState} from '../agent/kernel.mjs';
import {copyLedgerFixture} from './witnesses/_ledger-format-cells.mjs';
import {stubRuntime, call, rpc, appsRpc, editorKeyFromPage, operationId, toolValue} from './witnesses/_hosted-lib.mjs';

const owner = createCommentSourceOwner();
const meta = {filename: 'plan.md', docKind: 'markdown'};
const makeLedger = text => ledgerKit.exportLedger({text, metadata: meta, records: [], documentAuthority: 'doc-comments', complete: true});
const applyEdit = (baseLedger, nextText, actorId, kind = 'human') =>
  ledgerKit.replaceLedgerText(baseLedger, nextText, {actor: {kind, id: actorId}});

function withCommentOp(source, fn) {
  const parsed = owner.parseComments(source);
  const threads = owner.commentThreads(source, parsed).map(t => structuredClone(t));
  fn(threads, parsed);
  const splice = owner.writeComments(source, threads, parsed);
  const text = source.slice(0, splice.pos) + splice.inserted + source.slice(splice.pos + splice.removed.length);
  return {text, splices: [splice]};
}

function makeThread(id, source, quoteText, messageId, authorKind, authorName, messageText, createdAt) {
  const parsed = owner.parseComments(source);
  const start = source.indexOf(quoteText);
  assert.ok(start >= 0);
  const anchor = commentAnchor('text', start, start + quoteText.length, source, parsed);
  return {
    id,
    anchor,
    resolved: false,
    messages: [{id: messageId, text: messageText, author: {kind: authorKind, name: authorName}, createdAt}],
  };
}

const BASE_PROSE = '# Release Plan\n\nAlpha milestone details.\n\nBeta milestone details.\n\nGamma milestone details.\n';

function baseWithThreadOne(prose = BASE_PROSE) {
  return withCommentOp(prose, threads => {
    threads.push(makeThread('thread_1', prose, 'Alpha milestone', 'msg_1', 'human', 'Alice', 'Check Alpha scope.', 1791345600000));
  }).text;
}

test('ledger merge: copy A and copy B each reply to thread 1 without conflict in stable order', () => {
  const baseText = baseWithThreadOne();
  const opA = withCommentOp(baseText, threads => {
    threads[0].messages.push({
      id: 'msg_reply_b',
      text: 'Reply from copy A.',
      author: {kind: 'human', name: 'Alice'},
      createdAt: 1791345602000,
      replyTo: 'msg_1',
    });
  });
  const opB = withCommentOp(baseText, threads => {
    threads[0].messages.push({
      id: 'msg_reply_a',
      text: 'Reply from copy B.',
      author: {kind: 'agent', name: 'Claude'},
      createdAt: 1791345601000,
      replyTo: 'msg_1',
    });
  });

  for (const [copyA, copyB] of [
    [copyLedgerFixture(ledgerKit, baseText, [opA.splices]), copyLedgerFixture(ledgerKit, baseText, [opB.splices], 'agent-door/Claude')],
    [applyEdit(makeLedger(baseText), opA.text, 'alice', 'human'), applyEdit(makeLedger(baseText), opB.text, 'claude', 'agent')],
  ]) {
    const ab = ledgerKit.merge(copyA, copyB);
    const ba = ledgerKit.merge(copyB, copyA);
    assert.equal(ab.clean, true);
    assert.equal(ba.clean, true);
    assert.equal(ab.text, ba.text);
    assert.equal(ledgerKit.readLedger(ab.ledger).text, ab.text);
    assert.equal(ledgerKit.readLedger(ba.ledger).text, ba.text);

    const parsed = parseComments(ab.text);
    assert.equal(parsed.current, true);
    assert.equal(parsed.reason, undefined);
    assert.equal(parsed.threads.length, 1);
    assert.deepEqual(parsed.threads[0].messages.map(m => m.id), ['msg_1', 'msg_reply_a', 'msg_reply_b']);
  }

  const tmAB = mergeText(baseText, opA.text, opB.text, {oursId: 'alice', theirsId: 'claude'});
  const tmBA = mergeText(baseText, opB.text, opA.text, {oursId: 'claude', theirsId: 'alice'});
  assert.equal(tmAB.clean, true);
  assert.equal(tmBA.clean, true);
  assert.equal(tmAB.text, tmBA.text);
  assert.deepEqual(parseComments(tmAB.text).threads[0].messages.map(m => m.id), ['msg_1', 'msg_reply_a', 'msg_reply_b']);
});

test('ledger merge: copy A starts thread 2 and copy B starts thread 3 without conflict in stable order', () => {
  for (const baseText of [baseWithThreadOne(), BASE_PROSE]) {
    const opA = withCommentOp(baseText, threads => {
      threads.push(makeThread('thread_2', baseText, 'Beta milestone', 'msg_t2', 'human', 'Alice', 'Beta timing note.', 1791345605000));
    });
    const opB = withCommentOp(baseText, threads => {
      threads.push(makeThread('thread_3', baseText, 'Gamma milestone', 'msg_t3', 'agent', 'Claude', 'Gamma risk note.', 1791345603000));
    });
    const expectedIds = baseText === BASE_PROSE ? ['thread_3', 'thread_2'] : ['thread_1', 'thread_3', 'thread_2'];

    for (const [copyA, copyB] of [
      [copyLedgerFixture(ledgerKit, baseText, [opA.splices]), copyLedgerFixture(ledgerKit, baseText, [opB.splices], 'agent-door/Claude')],
      [applyEdit(makeLedger(baseText), opA.text, 'alice', 'human'), applyEdit(makeLedger(baseText), opB.text, 'claude', 'agent')],
    ]) {
      const ab = ledgerKit.merge(copyA, copyB);
      const ba = ledgerKit.merge(copyB, copyA);
      assert.equal(ab.clean, true);
      assert.equal(ba.clean, true);
      assert.equal(ab.text, ba.text);
      assert.equal(ledgerKit.readLedger(ab.ledger).text, ab.text);

      const parsed = parseComments(ab.text);
      assert.equal(parsed.current, true);
      assert.equal(parsed.reason, undefined);
      assert.deepEqual(parsed.threads.map(t => t.id), expectedIds);
    }

    const tmAB = mergeText(baseText, opA.text, opB.text, {oursId: 'alice', theirsId: 'claude'});
    const tmBA = mergeText(baseText, opB.text, opA.text, {oursId: 'claude', theirsId: 'alice'});
    assert.equal(tmAB.clean, true);
    assert.equal(tmBA.clean, true);
    assert.equal(tmAB.text, tmBA.text);
    assert.deepEqual(parseComments(tmAB.text).threads.map(t => t.id), expectedIds);
  }
});

test('ledger merge: copy A resolves thread 1 while copy B replies to it keeping both reply and resolve', () => {
  const baseText = baseWithThreadOne();
  const opA = withCommentOp(baseText, threads => {
    threads[0].resolved = true;
  });
  const opB = withCommentOp(baseText, threads => {
    threads[0].messages.push({
      id: 'msg_2',
      text: 'Added context before closing.',
      author: {kind: 'agent', name: 'Claude'},
      createdAt: 1791345604000,
      replyTo: 'msg_1',
    });
  });

  for (const [copyA, copyB] of [
    [copyLedgerFixture(ledgerKit, baseText, [opA.splices]), copyLedgerFixture(ledgerKit, baseText, [opB.splices], 'agent-door/Claude')],
    [applyEdit(makeLedger(baseText), opA.text, 'alice', 'human'), applyEdit(makeLedger(baseText), opB.text, 'claude', 'agent')],
  ]) {
    const ab = ledgerKit.merge(copyA, copyB);
    const ba = ledgerKit.merge(copyB, copyA);
    assert.equal(ab.clean, true);
    assert.equal(ba.clean, true);
    assert.equal(ab.text, ba.text);

    const parsed = parseComments(ab.text);
    assert.equal(parsed.current, true);
    assert.equal(parsed.threads.length, 1);
    assert.equal(parsed.threads[0].resolved, true);
    assert.deepEqual(parsed.threads[0].messages.map(m => m.id), ['msg_1', 'msg_2']);
  }

  const tmAB = mergeText(baseText, opA.text, opB.text, {oursId: 'alice', theirsId: 'claude'});
  const tmBA = mergeText(baseText, opB.text, opA.text, {oursId: 'claude', theirsId: 'alice'});
  assert.equal(tmAB.clean, true);
  assert.equal(tmBA.clean, true);
  assert.equal(tmAB.text, tmBA.text);
  assert.equal(parseComments(tmAB.text).threads[0].resolved, true);
  assert.deepEqual(parseComments(tmAB.text).threads[0].messages.map(m => m.id), ['msg_1', 'msg_2']);
});

test('BOM + CRLF prose and comment edits merge cleanly across mergeText and mergeSource', () => {
  const crlfProse = '\uFEFF# Plan\r\n\r\nIntro line.\r\n\r\nTarget phrase stays.\r\n\r\nClosing line.\r\n';
  const base2 = withCommentOp(crlfProse, threads => {
    threads.push(makeThread('thread_1', crlfProse, 'Target phrase', 'msg_1', 'human', 'Alice', 'Keep target.', 1791345600000));
  }).text;

  const bodyEdit = {pos: base2.indexOf('Intro line.'), removed: 'Intro line.', inserted: 'Updated intro line.'};
  const afterBody = base2.slice(0, bodyEdit.pos) + bodyEdit.inserted + base2.slice(bodyEdit.pos + bodyEdit.removed.length);
  const derived = owner.commentSplices(base2, [bodyEdit]);
  const afterBodyDerived = afterBody.slice(0, derived[0].pos) + derived[0].inserted + afterBody.slice(derived[0].pos + derived[0].removed.length);
  const replyA = withCommentOp(afterBodyDerived, threads => {
    threads[0].messages.push({id: 'msg_a', text: 'A reply.', author: {kind: 'human', name: 'Alice'}, createdAt: 1791345601000});
  });
  const editsA = [bodyEdit, {pos: derived[0].pos, removed: derived[0].removed, inserted: replyA.splices[0].inserted}];

  const replyB = withCommentOp(base2, threads => {
    threads[0].resolved = true;
    threads[0].messages.push({id: 'msg_b', text: 'B reply.', author: {kind: 'agent', name: 'Agent'}, createdAt: 1791345602000});
  });

  const live = mergeSource(base2, editsA, 'client_b', [{
    client: 'client_a',
    splices: replyB.splices.map(r => ({at: r.pos, remove: r.removed.length, insert: r.inserted})),
  }]);
  const liveParsed = parseComments(live.text);
  assert.equal(liveParsed.current, true);
  assert.ok(live.text.startsWith('\uFEFF# Plan\r\n'));
  assert.equal(liveParsed.threads[0].resolved, true);
  assert.deepEqual(liveParsed.threads[0].messages.map(m => m.id), ['msg_1', 'msg_a', 'msg_b']);
  assert.equal(liveParsed.body.slice(liveParsed.threads[0].anchor.start, liveParsed.threads[0].anchor.end), 'Target phrase');
  assert.equal(replay(replyA.text, live.remote), live.text);

  const tm = mergeText(base2, replyA.text, replyB.text, {oursId: 'alice', theirsId: 'agent'});
  assert.equal(tm.clean, true);
  assert.equal(tm.text, live.text);
});

test('Door: person and agent each comment on the same document in either order with no conflict', async () => {
  const initial = '# Door Review\n\nFirst section text.\n\nSecond section text.\n';

  {
    const env = stubRuntime({FIXTURE_KIND: 'anonymous', DOOR_PAGE_CUSTODY: '0'});
    const listBefore = (await appsRpc(env, 'tools/list', {})).result;
    const opened = await call(env, 'open', {text: initial, filename: 'review.md'});
    const docId = opened.document;
    const editorKey = await editorKeyFromPage(env);

    const agentEdit = toolValue((await rpc(env, 'tools/call', {
      name: 'edit',
      arguments: {
        document: docId,
        revision: 0,
        changes: [{
          after: 'Second section text.',
          insert: '\n\n```rapier-comment id=c_agent on="Second section text."\nAgent comment on second section.\n```',
        }],
      },
    })).result);
    assert.equal(agentEdit.outcome, 'applied');

    const personDraft = withCommentOp(initial, threads => {
      threads.push(makeThread('c_person', initial, 'First section text.', 'm_person', 'human', 'Reader', 'Person comment on first section.', 1791345600500));
    });
    const commitRes = await rpc(env, 'tools/call', {
      name: 'document.commit',
      arguments: {
        document: docId,
        editorKey,
        expectedRevision: 0,
        commitId: operationId('person-comment-1'),
        text: personDraft.text,
        splices: personDraft.splices,
      },
    });
    assert.equal(commitRes.result?.structuredContent?.outcome, 'committed');
    const mergedText = commitRes.result?._meta?.rapier?.snapshot?.text;
    const parsed = parseComments(mergedText);
    assert.equal(parsed.current, true);
    assert.deepEqual(parsed.threads.map(t => t.id).sort(), ['c_agent', 'c_person']);
    const listAfter = (await appsRpc(env, 'tools/list', {})).result;
    assert.deepEqual(listAfter, listBefore);
  }

  {
    const env = stubRuntime({FIXTURE_KIND: 'anonymous', DOOR_PAGE_CUSTODY: '0'});
    const opened = await call(env, 'open', {text: initial, filename: 'review.md'});
    const docId = opened.document;
    const editorKey = await editorKeyFromPage(env);

    const personDraft = withCommentOp(initial, threads => {
      threads.push(makeThread('c_person', initial, 'First section text.', 'm_person', 'human', 'Reader', 'Person comment first.', 1791345600500));
    });
    const personCommit = await rpc(env, 'tools/call', {
      name: 'document.commit',
      arguments: {
        document: docId,
        editorKey,
        expectedRevision: 0,
        commitId: operationId('person-first'),
        text: personDraft.text,
        splices: personDraft.splices,
      },
    });
    assert.equal(personCommit.result?.structuredContent?.outcome, 'committed');

    const agentRes = (await rpc(env, 'tools/call', {
      name: 'edit',
      arguments: {
        document: docId,
        revision: 0,
        changes: [{
          after: '# Door Review\n\nFirst section text.\n\nSecond section text.\n',
          insert: '\n```rapier-comment id=c_agent on="Second section text."\nAgent comment from rev 0.\n```\n',
        }],
      },
    })).result;
    assert.equal(agentRes.isError, undefined, JSON.stringify(agentRes));
    const receipt = toolValue(agentRes);
    assert.ok(['applied', 'rebased'].includes(receipt.outcome));

    const readAfter = toolValue((await rpc(env, 'tools/call', {
      name: 'read',
      arguments: {document: docId},
    })).result);
    assert.match(readAfter.text, /rapier-comment id=c_person/);
    assert.match(readAfter.text, /rapier-comment id=c_agent/);
  }

  {
    const seeded = baseWithThreadOne(BASE_PROSE);
    let minted = 0, tick = 1791345615000;
    const kernel = createKernel({
      state: createState({documentId: 'shared-thread-door', filename: 'plan.md', text: seeded}),
      clock: () => (tick += 1000),
      mintId: prefix => prefix + '_' + (++minted),
    });
    const agentWho = {actor: 'agent', agent: 'Claude', principal: 'agent-1', transport: 'mcp'};
    const humanWho = {actor: 'human', principal: 'reader-1', transport: 'platform'};

    const read0 = await kernel.invoke('open', {}, agentWho);
    assert.equal(read0.outcome, 'ok');
    const rev0 = read0.revision;
    const fenceMatch = /```rapier-comment id=thread_1[^\n]*\n[\s\S]*?\n```/.exec(read0.text);
    assert.ok(fenceMatch);

    const humanResolve = await kernel.invoke('comments.write', {
      action: 'reply',
      thread_id: 'thread_1',
      text: 'Human reply on thread 1.',
    }, humanWho);
    assert.equal(humanResolve.outcome, 'applied');
    const humanClose = await kernel.invoke('comments.write', {
      action: 'resolve',
      thread_id: 'thread_1',
    }, humanWho);
    assert.equal(humanClose.outcome, 'applied');

    const oldFence = fenceMatch[0];
    const fenceBody = JSON.parse(oldFence.split('\n').slice(1, -1).join('\n'));
    fenceBody.messages.push({text: 'Agent concurrent reply on thread 1.'});
    const newFence = oldFence.split('\n')[0] + '\n' + JSON.stringify(fenceBody) + '\n```';

    const agentReply = await kernel.invoke('edit', {
      revision: rev0,
      changes: [{old: oldFence, new: newFence}],
    }, agentWho);
    assert.ok(['applied', 'rebased'].includes(agentReply.outcome), JSON.stringify(agentReply));

    const finalSnap = kernel.snapshot().text;
    const finalParsed = parseComments(finalSnap);
    assert.equal(finalParsed.current, true);
    assert.equal(finalParsed.threads.length, 1);
    assert.equal(finalParsed.threads[0].resolved, true);
    assert.equal(finalParsed.threads[0].messages.length, 3);
    assert.deepEqual(
      finalParsed.threads[0].messages.map(m => m.text),
      ['Check Alpha scope.', 'Human reply on thread 1.', 'Agent concurrent reply on thread 1.'],
    );
  }
});

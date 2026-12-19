// SPDX-License-Identifier: MIT
import {_rapierTransformSplices, _rapierValidAuthored, _rapierHistoryEffects} from './journal-records.mjs';
import {projectInverseSource} from './inverse-source.mjs';
import {authoredBasis, authoredPlacement, authoredPlacements} from './authored-origin.mjs';
import {sha256} from './hash.mjs';
import {canonicalJSON} from './data.mjs';
import {parseComments, commentThreads, writeComments, commentSplices, derivedCommentEdits, mergeCommentThreads, finalizeMergedComments} from '../../spec/md-comments.mjs';
export {authoredBasis, authoredPlacement, authoredPlacements};

const whole = text => typeof text === 'string' && !/[\uD800-\uDFFF]/u.test(text);

function admitted(rows) {
  if (!Array.isArray(rows)) throw new RangeError('source_edits_invalid');
  let end = 0;
  for (const row of rows) {
    if (!row || !Number.isSafeInteger(row.at) || row.at < end || Object.is(row.at, -0) ||
        !Number.isSafeInteger(row.remove) || row.remove < 0 || Object.is(row.remove, -0) ||
        !Number.isSafeInteger(row.at + row.remove) || !whole(row.insert)) throw new RangeError('source_edits_invalid');
    end = row.at + row.remove;
  }
}

function emit(rows, at, remove, insert = '') {
  if (!remove && !insert) return;
  const prior = rows.at(-1);
  if (prior && prior.at + prior.remove === at && (!insert || !prior.remove)) {
    prior.remove += remove; prior.insert += insert;
  } else rows.push({at, remove, insert});
}

export function transformPair(left, right, leftFirst) {
  admitted(left); admitted(right);
  const points = [...new Set([0, ...left.flatMap(row => [row.at, row.at + row.remove]),
    ...right.flatMap(row => [row.at, row.at + row.remove])])].sort((a, b) => a - b);
  const out = [[], []], rows = [left, right], index = [0, 0], position = [0, 0], deletingUntil = [0, 0];
  for (let point = 0; point < points.length; point++) {
    const at = points[point], insertions = ['', ''];
    for (let side = 0; side < 2; side++) while (rows[side][index[side]]?.at === at) {
      const row = rows[side][index[side]++];
      insertions[side] += row.insert;
      deletingUntil[side] = Math.max(deletingUntil[side], row.at + row.remove);
    }
    for (const side of leftFirst ? [0, 1] : [1, 0]) if (insertions[side]) {
      emit(out[side], position[1 - side], 0, insertions[side]);
      position[side] += insertions[side].length;
    }
    const length = (points[point + 1] ?? at) - at;
    for (let side = 0; side < 2; side++) {
      if (deletingUntil[side] > at && deletingUntil[1 - side] <= at)
        emit(out[side], position[1 - side], length);
    }
    for (let side = 0; side < 2; side++) if (deletingUntil[side] <= at) position[side] += length;
  }
  return {left: out[0], right: out[1]};
}

function applyBatch(text, rows) {
  const exact = rows.slice().reverse().map(row => ({pos: row.at,
    removed: text.slice(row.at, row.at + row.remove), inserted: row.insert}));
  if (rows.some(row => row.at + row.remove > text.length)) throw new RangeError('source_edits_invalid');
  const after = _rapierTransformSplices(text, exact);
  if (after === null) throw new RangeError('source_edits_invalid');
  return {text: after, splices: exact};
}

export function transposeRecord(base, splices, id, records, derivedCommentIndex) {
  const comments = transposeCommentRecord(base, splices, id, records, derivedCommentIndex);
  return comments || transposeTextRecord(base, splices, id, records);
}

function trailingNewlineCount(value, eol) {
  let count = 0, at = value.length;
  while (at >= eol.length && value.slice(at - eol.length, at) === eol) {
    count++; at -= eol.length;
  }
  return count;
}

function stripAddedFooterBody(doc, parsed, referenceBase) {
  if (!parsed.record) return doc;
  const tail = doc.slice(parsed.record.end);
  if (tail !== '\n' && tail !== '\r\n' && tail !== '\r') return null;
  const before = doc.slice(0, parsed.record.start);
  const wantCount = Math.min(2, trailingNewlineCount(referenceBase, tail));
  for (const count of [wantCount, 1, 0, 2]) {
    const maxStrip = Math.max(0, 2 - count);
    let candidate = before, stripped = 0;
    while (stripped < maxStrip && candidate.endsWith(tail)) {
      candidate = candidate.slice(0, -tail.length); stripped++;
    }
    const prefix = !candidate || /(?:\r\n|\n|\r){2}$/.test(candidate) ? '' : /[\r\n]$/.test(candidate) ? tail : tail + tail;
    if (candidate + prefix === before) {
      const actualCount = trailingNewlineCount(candidate, tail);
      if (count === 2 ? actualCount >= 2 : actualCount === count) return candidate;
    }
  }
  return null;
}

function decomposeCommentStep(source, splices) {
  if (typeof source !== 'string' || !Array.isArray(splices)) return null;
  const after = _rapierTransformSplices(source, splices);
  if (after === null) return null;
  const beforeParsed = parseComments(source), afterParsed = parseComments(after);
  if (beforeParsed.reason || afterParsed.reason) return null;
  if (beforeParsed.record && !beforeParsed.current || afterParsed.record && !afterParsed.current) return null;
  if (!beforeParsed.record && !afterParsed.record) {
    return {
      beforeParsed,
      afterParsed,
      text: after,
      cleanBefore: source,
      cleanAfter: after,
      bodyEdits: splices.map(row => ({...row})),
      recordPositionBefore: null,
      recordPositionAfter: null,
      commentIndex: null,
      threadsBefore: [],
      threadsAfter: [],
    };
  }
  if (beforeParsed.record && afterParsed.record) {
    let start = beforeParsed.record.start, end = beforeParsed.record.end;
    const bodyEdits = [];
    let commentIndex = null;
    for (const [index, row] of splices.entries()) {
      const stop = row.pos + row.removed.length, delta = row.inserted.length - row.removed.length;
      if (row.pos < end && stop > start || row.pos > start && row.pos < end) {
        if (row.pos < start || stop > end) return null;
        end += delta;
        commentIndex = index;
      } else {
        bodyEdits.push({...row, pos: row.pos >= end ? row.pos - (end - start) : row.pos});
        if (stop <= start) { start += delta; end += delta; }
      }
    }
    const cleanAfter = _rapierTransformSplices(beforeParsed.body, bodyEdits);
    if (cleanAfter === null || cleanAfter !== afterParsed.body || start !== afterParsed.record.start) return null;
    return {
      beforeParsed,
      afterParsed,
      text: after,
      cleanBefore: beforeParsed.body,
      cleanAfter,
      bodyEdits,
      recordPositionBefore: beforeParsed.record.start,
      recordPositionAfter: afterParsed.record.start,
      commentIndex,
      threadsBefore: commentThreads(source, beforeParsed),
      threadsAfter: commentThreads(after, afterParsed),
    };
  }
  if (!beforeParsed.record && afterParsed.record && splices.length) {
    const last = splices.at(-1);
    const mid = _rapierTransformSplices(source, splices.slice(0, -1));
    if (mid !== null && !parseComments(mid).record && last.pos === mid.length && !last.removed) {
      const expected = writeComments(mid, afterParsed.threads);
      if (expected.pos === last.pos && expected.inserted === last.inserted) {
        return {
          beforeParsed,
          afterParsed,
          text: after,
          cleanBefore: source,
          cleanAfter: mid,
          bodyEdits: splices.slice(0, -1).map(row => ({...row})),
          recordPositionBefore: null,
          recordPositionAfter: null,
          commentIndex: splices.length - 1,
          threadsBefore: [],
          threadsAfter: commentThreads(after, afterParsed),
        };
      }
    }
    const first = splices[0];
    if (first.pos === source.length && !first.removed && splices.slice(1).every(row => row.pos + row.removed.length <= source.length)) {
      const midDesc = _rapierTransformSplices(source, splices.slice(1));
      if (midDesc !== null && !parseComments(midDesc).record) {
        const expectedDesc = writeComments(midDesc, afterParsed.threads);
        if (expectedDesc.inserted === first.inserted && midDesc + first.inserted === after) {
          return {
            beforeParsed,
            afterParsed,
            text: after,
            cleanBefore: source,
            cleanAfter: midDesc,
            bodyEdits: splices.slice(1).map(row => ({...row})),
            recordPositionBefore: null,
            recordPositionAfter: null,
            commentIndex: 0,
            threadsBefore: [],
            threadsAfter: commentThreads(after, afterParsed),
          };
        }
      }
    }
    const stripped = stripAddedFooterBody(after, afterParsed, source);
    if (stripped !== null && !parseComments(stripped).record) {
      const expectedTail = writeComments(stripped, afterParsed.threads).inserted;
      for (const idx of [0, splices.length - 1]) {
        const candidateRow = splices[idx];
        if (candidateRow.inserted.endsWith(expectedTail)) {
          const trimmedSplices = splices.map((row, rIdx) => rIdx === idx
            ? {...row, inserted: row.inserted.slice(0, -expectedTail.length)}
            : {...row});
          const filtered = trimmedSplices.filter(row => row.removed.length || row.inserted.length);
          if (_rapierTransformSplices(source, filtered) === stripped) {
            return {
              beforeParsed,
              afterParsed,
              text: after,
              cleanBefore: source,
              cleanAfter: stripped,
              bodyEdits: filtered,
              recordPositionBefore: null,
              recordPositionAfter: null,
              commentIndex: idx,
              threadsBefore: [],
              threadsAfter: commentThreads(after, afterParsed),
            };
          }
        }
      }
    }
  }
  return null;
}

function liftBodySplicesToDoc(doc, docParsed, bodySplices, targetText, targetParsed) {
  if (docParsed.record) {
    let start = docParsed.record.start;
    const rows = [];
    for (const row of bodySplices) {
      if (row.pos < start && row.pos + row.removed.length > start) return null;
      const mappedPos = row.pos >= start ? row.pos + docParsed.record.raw.length : row.pos;
      rows.push({...row, pos: mappedPos});
      if (row.pos + row.removed.length <= start) start += row.inserted.length - row.removed.length;
    }
    const mid = _rapierTransformSplices(doc, rows);
    if (mid === null || start !== targetParsed.record.start) return null;
    const footerRows = docParsed.record.raw === targetParsed.record.raw
      ? []
      : [{pos: start, removed: docParsed.record.raw, inserted: targetParsed.record.raw}];
    const all = [...rows, ...footerRows];
    if (_rapierTransformSplices(doc, all) !== targetText) return null;
    return {bodyRows: rows, footerRows, splices: all};
  }
  const mid = _rapierTransformSplices(doc, bodySplices);
  if (mid === null) return null;
  const footerRow = writeComments(mid, targetParsed.threads);
  const all = [...bodySplices, footerRow];
  if (_rapierTransformSplices(doc, all) !== targetText) return null;
  return {bodyRows: bodySplices, footerRows: [footerRow], splices: all};
}

function transposeCommentPair(base, splices, id, derivedCommentIndex, record) {
  const local = decomposeCommentStep(base, splices);
  const remote = decomposeCommentStep(base, record.splices);
  if (!local || !remote) return null;
  if (!local.beforeParsed.record && !local.afterParsed.record && !remote.afterParsed.record) return null;
  const movedBody = transposeTextRecord(local.cleanBefore, local.bodyEdits, id, [{
    ...record,
    splices: remote.bodyEdits,
  }]);
  const againstBodySplices = movedBody.against[0].splices;
  let mergedRecordPos = null;
  if (local.beforeParsed.record) {
    let pos = remote.recordPositionAfter;
    for (const row of movedBody.splices) {
      if (row.pos < pos && row.pos + row.removed.length > pos) throw new RangeError('canonical_act_rebase_conflict');
      if (row.pos + row.removed.length <= pos) pos += row.inserted.length - row.removed.length;
    }
    mergedRecordPos = pos;
  }
  const fullMergedBody = local.beforeParsed.record ? movedBody.text : (() => {
    const eol = /\r\n|\n|\r/.exec(movedBody.text)?.[0] || '\n';
    const prefix = !movedBody.text || /(?:\r\n|\n|\r){2}$/.test(movedBody.text) ? '' : /[\r\n]$/.test(movedBody.text) ? eol : eol + eol;
    return movedBody.text + prefix + eol;
  })();
  const mergedThreads = mergeCommentThreads(local.threadsBefore, local.threadsAfter, remote.threadsAfter, {
    leftSplices: againstBodySplices,
    rightSplices: movedBody.splices,
    mergedBody: fullMergedBody,
  });
  if (!mergedThreads) throw new RangeError('canonical_act_rebase_conflict');
  const finalized = finalizeMergedComments(movedBody.text, mergedRecordPos, mergedThreads);
  if (!finalized) throw new RangeError('canonical_act_rebase_conflict');
  const acceptedLift = liftBodySplicesToDoc(remote.text, remote.afterParsed, movedBody.splices, finalized.text, finalized.parsed);
  const againstLift = liftBodySplicesToDoc(local.text, local.afterParsed, againstBodySplices, finalized.text, finalized.parsed);
  if (!acceptedLift || !againstLift) throw new RangeError('canonical_act_rebase_conflict');
  if (!acceptedLift.splices.length && !splices.some(row => row.removed.length))
    throw new RangeError('canonical_act_rebase_conflict');
  if (!againstLift.splices.length && !record.splices.some(row => row.removed.length))
    throw new RangeError('canonical_act_rebase_conflict');
  const localFooterIdx = Number.isSafeInteger(local.commentIndex) ? local.commentIndex
    : Number.isSafeInteger(derivedCommentIndex) && derivedCommentIndex >= 0 && derivedCommentIndex < splices.length ? derivedCommentIndex
      : (movedBody.sourceIndices.at(-1) ?? 0);
  return {
    text: finalized.text,
    splices: acceptedLift.splices,
    againstRecord: {...record, splices: againstLift.splices},
    sourceIndices: [...movedBody.sourceIndices, ...acceptedLift.footerRows.map(() => localFooterIdx)],
    nextDerivedIdx: acceptedLift.footerRows.length ? acceptedLift.bodyRows.length : undefined,
    remoteText: remote.text,
  };
}

function transposeCommentRecord(base, splices, id, records, derivedCommentIndex) {
  if (!Array.isArray(records) || !records.length || !Array.isArray(splices) || !splices.length) return null;
  const localPreview = _rapierTransformSplices(base, splices);
  if (localPreview === null) return null;
  let remotePreview = base;
  for (const rec of records) {
    remotePreview = _rapierTransformSplices(remotePreview, rec.splices);
    if (remotePreview === null) return null;
  }
  if (!base.includes('<!-- md-comments:') && !localPreview.includes('<!-- md-comments:') && !remotePreview.includes('<!-- md-comments:'))
    return null;
  let curBase = base;
  let curSplices = splices;
  let curIndices = splices.map((_, index) => index);
  let curDerived = derivedCommentIndex;
  const against = [];
  for (const record of records) {
    const step = transposeCommentPair(curBase, curSplices, id, curDerived, record);
    if (!step) return null;
    curIndices = step.sourceIndices.map(idx => curIndices[idx] ?? curIndices.at(-1) ?? 0);
    curBase = step.remoteText;
    curSplices = step.splices;
    curDerived = step.nextDerivedIdx;
    against.push(step.againstRecord);
  }
  let verifyReciprocal = localPreview;
  for (const rec of against) {
    verifyReciprocal = _rapierTransformSplices(verifyReciprocal, rec.splices);
    if (verifyReciprocal === null) throw new RangeError('canonical_transport_invalid');
  }
  const verifyAccepted = _rapierTransformSplices(curBase, curSplices);
  if (verifyAccepted === null || verifyAccepted !== verifyReciprocal)
    throw new RangeError('canonical_transport_invalid');
  return {
    text: verifyAccepted,
    splices: curSplices,
    against,
    sourceIndices: curIndices,
  };
}

function transposeTextRecord(base, splices, id, records) {
  if (typeof base !== 'string' || !Array.isArray(splices) || typeof id !== 'string' || !Array.isArray(records))
    throw new RangeError('canonical_transport_invalid');
  let source = base, current = base;
  let crossed = records.map(record => ({...record, splices: record.splices.map(row => ({...row}))}));
  for (const record of crossed) {
    const next = _rapierTransformSplices(current, record.splices);
    if (next === null) throw new RangeError('canonical_transport_invalid');
    current = next;
  }
  const sameRows = (left, right) => left.length === right.length && left.every((row, index) =>
    row.pos === right[index].pos && row.removed === right[index].removed && row.inserted === right[index].inserted);
  const matched = crossed.filter(record => sameRows(record.splices, splices));
  const targetsOf = record => record.transaction.sourceTransactionIds || (record.transaction.sourceTransactionId ? [record.transaction.sourceTransactionId] : []);
  const withdrawn = matched.some(record => crossed.some(other => targetsOf(other).includes(record.transaction.id) ||
    other.transaction.reverts === record.transaction.id || other.transaction.reapplies === record.transaction.id));
  if (splices.some(row => row.removed.length) && matched.length && !withdrawn)
    return {splices: [], sourceIndices: [], against: crossed, text: current};
  const moved = [], sourceIndices = [];
  for (const [sourceIndex, row] of splices.entries()) {
    const submitted = _rapierTransformSplices(source, [row]);
    if (submitted === null) throw new RangeError('canonical_transport_invalid');
    let left = [{at: row.pos, remove: row.removed.length, insert: row.inserted}];
    const reciprocal = [];
    for (const record of crossed) {
      const steps = [];
      for (const other of record.splices) {
        const pair = transformPair(left, [{at: other.pos, remove: other.removed.length, insert: other.inserted}], id < record.transaction.id);
        left = pair.left; steps.push(pair.right);
      }
      reciprocal.push({record, steps});
    }
    if (left.reduce((sum, part) => sum + part.remove, 0) !== row.removed.length ||
        left.map(part => part.insert).join('') !== row.inserted) throw new RangeError('canonical_act_rebase_conflict');
    const applied = applyBatch(current, left);
    let replay = submitted;
    crossed = reciprocal.map(({record, steps}) => {
      const transported = [];
      for (const step of steps) {
        const value = applyBatch(replay, step); replay = value.text; transported.push(...value.splices);
      }
      const before = record.splices.reduce((sum, part) => sum + part.removed.length, 0);
      if (transported.reduce((sum, part) => sum + part.removed.length, 0) !== before ||
          transported.map(part => part.inserted).join('') !== record.splices.map(part => part.inserted).join(''))
        throw new RangeError('canonical_act_rebase_conflict');
      return {...record, splices: transported};
    });
    if (replay !== applied.text) throw new RangeError('canonical_transport_invalid');
    moved.push(...applied.splices); sourceIndices.push(...applied.splices.map(() => sourceIndex)); current = applied.text; source = submitted;
  }
  return {splices: moved, sourceIndices, against: crossed, text: current};
}

function authoredReplay(base, records, append = null) {
  const origins = new Map(), byId = new Map(), originalOrder = [], cache = new Map(), frontier = new Set();
  const effects = _rapierHistoryEffects(append ? [...records, append] : records);
  if (!effects.ok) throw new RangeError('canonical_origin_invalid');
  const referenced = new Set();
  let sharedInverses = false;
  for (const refs of effects.references.values()) for (const id of refs) {
    if (referenced.has(id)) sharedInverses = true;
    referenced.add(id);
  }
  const projectInverse = (text, placed, id) => {
    const refs = effects.references.get(id), before = _rapierHistoryEffects(placed);
    const after = _rapierHistoryEffects([...placed, {transaction: {id, sourceTransactionIds: refs}}]);
    if (!before.ok || !after.ok) throw new RangeError('canonical_origin_invalid');
    const result = projectInverseSource({source: text, initialSource: base,
      rows: placed.map(record => ({record, splices: record.splices})), effects: before}, new Set(refs), after);
    if (!result.ok) throw new RangeError('canonical_origin_invalid');
    return result;
  };
  const textHashes = new Map();
  const hashText = text => {
    if (typeof text !== 'string') return sha256(text);
    let digest = textHashes.get(text);
    if (digest === undefined) { digest = sha256(text); textHashes.set(text, digest); }
    return digest;
  };
  const same = (a, b) => canonicalJSON(a) === canonicalJSON(b);
  const sameIds = (a, b) => {
    if (a.length !== b.length) return false;
    for (let index = 0; index < a.length; index++) if (a[index] !== b[index]) return false;
    return true;
  };
  let source = base, linearPrefix = 0;
  for (const record of append ? [...records, append] : records) {
    const id = record.transaction.id;
    if (byId.has(id)) throw new RangeError('canonical_origin_invalid');
    const origin = Object.hasOwn(record, 'authored') ? record.authored : authoredPlacement(source, record.splices, [...frontier]);
    if (!_rapierValidAuthored(origin) || origin.basis.some(prior => !byId.has(prior)))
      throw new RangeError('canonical_origin_invalid');
    const seen = new Set(), pending = [...origin.basis];
    while (pending.length) {
      const prior = pending.pop(); if (seen.has(prior)) continue;
      seen.add(prior); pending.push(...origins.get(prior).basis);
    }
    if (origin.basis.some(id => origin.basis.some(other => other !== id && (() => {
      const pending = [...origins.get(other).basis], visited = new Set();
      while (pending.length) { const next = pending.pop(); if (next === id) return true;
        if (!visited.has(next)) { visited.add(next); pending.push(...origins.get(next).basis); } }
      return false;
    })()))) throw new RangeError('canonical_origin_invalid');
    const refs = effects.references.get(id) || [];
    if (refs.some(id => !seen.has(id))) throw new RangeError('canonical_origin_invalid');
    if (linearPrefix === originalOrder.length && same(origin.basis, [...frontier].sort()) &&
        same(origin.splices, record.splices) && (!Object.hasOwn(record, 'authored') || origin.source === sha256(source)))
      linearPrefix++;
    for (const prior of seen) frontier.delete(prior); frontier.add(id);
    origins.set(id, origin); byId.set(id, record); originalOrder.push(id);
    if (record !== append) {
      source = _rapierTransformSplices(source, record.splices);
      if (source === null) throw new RangeError('canonical_origin_invalid');
    }
  }
  const coverKey = origin => origin?.splices.some(row => row.removed.length)
    ? canonicalJSON({basis: origin.basis, splices: origin.splices}) : null;
  const coverCounts = new Map();
  for (const [id, origin] of origins) {
    if (effects.references.get(id)?.length) continue;
    const key = coverKey(origin);
    if (key) coverCounts.set(key, (coverCounts.get(key) || 0) + 1);
  }
  const sharesCover = id => (effects.references.get(id) || []).some(ref => {
    const key = coverKey(origins.get(ref));
    return !!key && coverCounts.get(key) > 1;
  });
  const ordered = (ids, selected = null) => {
    const order = [], known = new Set(ids), waiting = new Map(), dependents = new Map(), ready = [];
    const rank = id => selected ? Number(selected.has(id)) : Number(origins.get(id).splices.some(row => row.removed.length));
    const compare = (a, b) => rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0);
    const push = id => { let at = ready.length; ready.push(id);
      while (at) { const parent = (at - 1) >> 1; if (compare(ready[parent], id) <= 0) break;
        ready[at] = ready[parent]; at = parent; } ready[at] = id; };
    const pop = () => { const first = ready[0], last = ready.pop(); if (ready.length) {
      let at = 0; while (at * 2 + 1 < ready.length) { let child = at * 2 + 1;
        if (child + 1 < ready.length && compare(ready[child + 1], ready[child]) < 0) child++;
        if (compare(last, ready[child]) <= 0) break; ready[at] = ready[child]; at = child;
      } ready[at] = last; } return first; };
    for (const id of ids) {
      const basis = origins.get(id)?.basis;
      if (!basis || basis.some(prior => !known.has(prior))) throw new RangeError('canonical_origin_invalid');
      waiting.set(id, basis.length);
      for (const prior of basis) { if (!dependents.has(prior)) dependents.set(prior, []); dependents.get(prior).push(id); }
      if (!basis.length) push(id);
    }
    while (ready.length) {
      const id = pop(); order.push(id);
      for (const next of dependents.get(id) || []) { waiting.set(next, waiting.get(next) - 1); if (!waiting.get(next)) push(next); }
    }
    if (order.length !== ids.length) throw new RangeError('canonical_origin_invalid');
    return order;
  };
  const closureOf = basis => {
    const closure = new Set(), pending = [...basis];
    while (pending.length) { const prior = pending.pop(); if (closure.has(prior)) continue;
      closure.add(prior); pending.push(...origins.get(prior).basis); }
    return closure;
  };
  const canonicalOrder = ordered(originalOrder);
  const literalKey = order => {
    for (let index = 0; index < order.length; index++)
      if (typeof order[index] !== 'string') return canonicalJSON(order);
    return '[' + Array.from({length: order.length}, (_, index) => canonicalJSON(order[index])).join(',') + ']';
  };
  const materialize = (order, rawSubmitted = false) => materializeKey(order, canonicalJSON(order), rawSubmitted);
  const materializeLiteral = order => materializeKey(order, literalKey(order), false);
  const materializeKey = (order, key, rawSubmitted) => {
    if (cache.has(key)) return cache.get(key);
    let prefixEnds = null;
    const prefixKey = length => {
      if (rawSubmitted) return canonicalJSON(order.slice(0, length));
      if (!prefixEnds) {
        prefixEnds = [1];
        let quoted = false, depth = 0;
        for (let at = 1; at < key.length - 1; at++) {
          const code = key.charCodeAt(at);
          if (quoted) {
            if (code === 92) at++;
            else if (code === 34) quoted = false;
          } else if (code === 34) quoted = true;
          else if (code === 91 || code === 123) depth++;
          else if (code === 93 || code === 125) depth--;
          else if (code === 44 && depth === 0) prefixEnds.push(at);
        }
        if (key.length > 2) prefixEnds.push(key.length - 1);
      }
      return length === prefixEnds.length - 1 ? key : key.slice(0, prefixEnds[length]) + ']';
    };
    let placed = [], ids = new Set(), sourceIndices = new Map(), text = base;
    if (!order.length) { const empty = {text, records: [], sourceIndices}; cache.set(key, empty); return empty; }
    let prefix = 0;
    for (let length = order.length - 1; length > 0; length--) {
      const prior = cache.get(prefixKey(length));
      if (!prior) continue;
      placed = prior.records.slice(); ids = new Set(order.slice(0, length));
      sourceIndices = new Map(prior.sourceIndices); text = prior.text; prefix = length;
      break;
    }
    while (prefix < order.length && prefix < linearPrefix && order[prefix] === originalOrder[prefix]) {
      const record = byId.get(order[prefix]); text = _rapierTransformSplices(text, record.splices);
      if (text === null) throw new RangeError('canonical_origin_invalid');
      placed.push(record); ids.add(order[prefix++]);
      if (record.derivedCommentIndex != null) sourceIndices.set(record.transaction.id, record.splices.map((_, index) => index));
    }
    for (const id of order.slice(prefix)) {
      const original = byId.get(id), origin = origins.get(id);
      if (!original || ids.has(id) || origin.basis.some(prior => !ids.has(prior)))
        throw new RangeError('canonical_origin_invalid');
      const closure = closureOf(origin.basis);
      if (closure.size === ids.size && [...closure].every(prior => ids.has(prior))) {
        if (hashText(text) !== origin.source) throw new RangeError('canonical_origin_invalid');
        const next = _rapierTransformSplices(text, origin.splices);
        if (next === null) throw new RangeError('canonical_origin_invalid');
        placed.push({...original, splices: origin.splices}); text = next; ids.add(id);
        if (original.derivedCommentIndex != null) sourceIndices.set(id, origin.splices.map((_, index) => index));
        cache.set(prefixKey(placed.length), {text, records: placed.slice(), sourceIndices: new Map(sourceIndices)});
        continue;
      }
      const basisOrder = canonicalOrder.filter(prior => closure.has(prior)), basis = materialize(basisOrder);
      if (hashText(basis.text) !== origin.source) throw new RangeError('canonical_origin_invalid');
      const contextOrder = canonicalOrder.filter(prior => ids.has(prior)), context = sameIds(contextOrder, [...ids]) ? {text, records: placed} : materialize(contextOrder);
      if (context.text !== text) throw new RangeError('canonical_origin_invalid');
      const alignedOrder = [...basisOrder, ...contextOrder.filter(prior => !closure.has(prior))];
      const aligned = sameIds(alignedOrder, [...ids]) ? {text, records: placed} : materializeLiteral(alignedOrder);
      if (aligned.text !== text) throw new RangeError('canonical_origin_invalid');
      const crossed = aligned.records.slice(basisOrder.length);
      let moved;
      if (effects.references.get(id)?.length && (sharedInverses || sharesCover(id))) {
        const authored = projectInverse(basis.text, basis.records, id);
        if (!same(origin.splices, authored.splices) ||
            _rapierTransformSplices(basis.text, origin.splices) !== authored.after)
          throw new RangeError('canonical_origin_invalid');
        const accepted = projectInverse(text, aligned.records, id);
        moved = {text: accepted.after, splices: accepted.splices};
      } else moved = transposeRecord(basis.text, origin.splices, id, crossed, original.derivedCommentIndex);
      if (_rapierTransformSplices(text, moved.splices) !== moved.text) throw new RangeError('canonical_origin_invalid');
      placed.push({...original, splices: moved.splices}); text = moved.text; ids.add(id);
      if (original.derivedCommentIndex != null) sourceIndices.set(id, moved.sourceIndices);
      cache.set(prefixKey(placed.length), {text, records: placed.slice(), sourceIndices: new Map(sourceIndices)});
    }
    const value = {text, records: placed, sourceIndices}; cache.set(key, value); return value;
  };
  const physicalOrder = append ? originalOrder.slice(0, -1) : originalOrder, physical = materialize(physicalOrder);
  if (physical.text !== source || physical.records.some((row, index) => !same(row.splices, records[index].splices)))
    throw new RangeError('canonical_origin_invalid');
  return {source, origins, originalOrder, materialize, materializeLiteral,
    materializeSubmitted: order => materialize(order, true), ordered};
}

export function authoredHistory(base, records, selected = null) {
  const replay = authoredReplay(base, records);
  if (!selected) return {text: replay.source, records, origins: replay.origins};
  const projected = replay.materialize(replay.ordered(replay.originalOrder, selected));
  if (projected.text !== replay.source) throw new RangeError('canonical_origin_invalid');
  return {...projected, origins: replay.origins};
}

export {authoredReplay, applyBatch};

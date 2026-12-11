// SPDX-License-Identifier: MIT
import {sha256} from './hash.mjs';
import {canonicalJSON} from './data.mjs';
import {authoredBasis, authoredPlacement, authoredPlacements, transformPair, applyBatch, transposeRecord, authoredReplay, authoredHistory} from './transport-core.mjs';
export {authoredBasis, authoredPlacement, authoredPlacements, transformPair, applyBatch, transposeRecord, authoredHistory};

export function transposeSource(base, splices, client, log) {
  let source = base;
  const records = log.map(entry => {
    const applied = applyBatch(source, entry.splices); source = applied.text;
    return {transaction: {id: entry.client}, splices: applied.splices};
  });
  return transposeRecord(base, splices, client, records);
}

export function authoredSourceReader(base, records) {
  const replay = authoredReplay(base, records);
  return actId => {
    const origin = replay.origins.get(actId);
    if (!origin) throw new RangeError('canonical_origin_invalid');
    const ids = new Set(), pending = [...origin.basis];
    while (pending.length) {
      const id = pending.pop();
      if (ids.has(id)) continue;
      ids.add(id); pending.push(...replay.origins.get(id).basis);
    }
    const basis = replay.materialize(replay.ordered([...ids]));
    if (sha256(basis.text) !== origin.source) throw new RangeError('canonical_origin_invalid');
    return {source: basis.text, splices: origin.splices};
  };
}

export function transposeAuthored(base, records, incoming, submitted) {
  if (!incoming.authored || !Array.isArray(submitted)) throw new RangeError('canonical_origin_invalid');
  const replay = authoredReplay(base, records, incoming), id = incoming.transaction.id;
  const authored = replay.materializeLiteral([...submitted, id]);
  if (canonicalJSON(authored.records.at(-1).splices) !== canonicalJSON(incoming.splices))
    throw new RangeError('canonical_origin_invalid');
  const accepted = replay.materialize(replay.originalOrder), known = new Set([...submitted, id]);
  const reciprocal = replay.materializeLiteral([...submitted, id, ...replay.ordered(replay.originalOrder).filter(prior => !known.has(prior))]);
  if (reciprocal.text !== accepted.text) throw new RangeError('canonical_origin_invalid');
  return {text: accepted.text, splices: accepted.records.at(-1).splices,
    submittedBefore: replay.materializeSubmitted(submitted).text, submitted: authored.text,
    against: reciprocal.records.slice(submitted.length + 1)};
}

// SPDX-License-Identifier: AGPL-3.0-only
import {carriesSignature, findMarkdownSignatureBoxes, putSignatureBoxBack, wordsBesideSignatures} from '../signature/box.mjs';
import {_rapierTransformSplices as transformSplices} from '../kit/ledger/journal-records.mjs';
import {parseComments} from './comments.mjs';
import {willRefusal, minimalSplice} from './kernel-core.mjs';

const withoutComments = text => {
  const record = text.includes('md-comments:') ? parseComments(text).record : null;
  return record ? (text.slice(0, record.start).trimEnd() + '\n' + text.slice(record.end).trimStart()).trimEnd() : text.trimEnd();
};
export function signedRefusal(beforeText, afterText) {
  if (beforeText === afterText) return null;
  if (carriesSignature(beforeText)) return withoutComments(beforeText) === withoutComments(afterText) ? null : {reason: 'document_signed'};
  return carriesSignature(afterText) ? {reason: 'signature_person_only'} : null;
}
export const lawReason = refusal => refusal.reason || 'document_law';
export function enforceWill(beforeText, afterText, splices, {docKind = 'markdown', actor = 'agent', copied = false, ...will} = {}) {
  if (actor !== 'agent') return null;
  const signed = copied ? null : signedRefusal(beforeText, afterText);
  return signed || (docKind === 'markdown' ? willRefusal(beforeText, afterText, splices, will) : null);
}
export function unseenBy(authored, journal) {
  const at = new Map(journal.map((row, index) => [row.id, index])), seen = new Set(), pending = [...authored.basis];
  while (pending.length) {
    const id = pending.pop(), index = at.get(id);
    if (index === undefined || seen.has(id)) continue;
    seen.add(id);
    pending.push(...journal[index].authored?.basis ?? journal.slice(0, index).map(row => row.id));
  }
  return journal.filter(row => !seen.has(row.id));
}
export function paperBefore(journal, others, text) {
  const rows = journal.filter(row => row.revision >= others[0].revision), start = rows.reduceRight((source, row) => source === null ? null : transformSplices(source, row.splices, true), text);
  return {start, rows, read: rows.filter(row => !others.includes(row)).reduce(asWritten, start)};
}
export const asWritten = (source, row) => source === null ? null : transformSplices(source, (row.authored || row).splices);
const inks = text => new Map(findMarkdownSignatureBoxes(text).map(row => [row.id, row.box.signed ? JSON.stringify([row.box.strokes, row.box.paths]) : '']));
export const paperOf = text => withoutComments(wordsBesideSignatures(text)).replace(/[ \t]+$/gm, '').replace(/\n{2,}/g, '\n\n').trim();
export function signedStands({read, signed, text, start = read, rows, others, still = false}) {
  if (!others.length || !carriesSignature(signed)) return null;
  const from = read ?? start, had = inks(from), marked = carriesSignature(from), fresh = [...inks(signed)].filter(([id, ink]) => ink && ink !== had.get(id));
  if (marked && !fresh.length) return null;
  let at = start, last = null, waits = false;
  for (const row of rows) {
    const next = transformSplices(at, row.splices);
    if (next === null) { waits = true; last = null; break; }
    waits ||= (row.actor !== 'agent' || read === null) && others.includes(row) && paperOf(at) !== paperOf(next);
    last = others.includes(row) ? null : at; at = next;
  }
  const empty = text => { const held = inks(text); return fresh.every(([id]) => (held.get(id) || '') === (had.get(id) || '')); };
  const aside = waits && still && read !== null;
  if (aside) waits = false;
  const whole = waits ? last !== null && empty(last) ? last : fresh.reduce((now, [id]) => putSignatureBoxBack(now, id, from), text)
    : aside || !marked && read !== null && others.some(row => row.actor === 'agent') ? signed : text;
  return whole === text ? null : {splice: minimalSplice(text, whole), text: whole, waits, aside};
}
export const signsStill = rows => rows.some(row => row.operation === 'document.signed_aside');
export function underSignature(read, signed, text) {
  const had = inks(read);
  if (![...inks(signed)].some(([id, ink]) => ink && ink !== had.get(id)) || paperOf(signed) === paperOf(text)) return null;
  return {splice: minimalSplice(text, signed), text: signed, aside: true};
}
const ROWS = {
  waits: {operation: 'document.signature_waits', label: 'Signature waits'},
  aside: {operation: 'document.signed_aside', label: 'Signed text put back'},
  back: {operation: 'document.human_edit', label: 'Signed text put back'},
};
export const standsRow = ({waits, aside, splice}) => ({...ROWS[waits ? 'waits' : aside ? 'aside' : 'back'], affectedBlockIds: [], splices: [splice]});
export function unsign(read, signed, text) {
  const had = inks(read), stands = inks(text);
  return [...inks(signed)].reduce((now, [id, ink]) => ink && ink !== had.get(id) && ink === stands.get(id) ? putSignatureBoxBack(now, id, read) : now, text);
}

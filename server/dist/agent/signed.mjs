// SPDX-License-Identifier: AGPL-3.0-only
import {carriesSignature, findMarkdownSignatureBoxes, putSignatureBoxBack, wordsBesideSignatures} from '../signature/box.mjs';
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
function withoutAgent(read, rows) {
  const pieces = [{text: read, agent: false, cut: ''}];
  const at = offset => {
    let index = 0;
    for (; offset > 0; index++) {
      const piece = pieces[index], size = piece.cut ? 0 : piece.text.length;
      if (size > offset) pieces.splice(index, 1, {...piece, text: piece.text.slice(0, offset)}, {...piece, text: piece.text.slice(offset)});
      offset -= Math.min(size, offset);
    }
    return index;
  };
  for (const row of rows) for (const {pos, removed, inserted} of row.splices) {
    const agent = row.actor === 'agent', end = at(pos + removed.length), from = pieces.length, start = at(pos);
    const taken = pieces.slice(start, end + pieces.length - from).filter(piece => !piece.cut);
    for (const piece of taken) piece.cut = agent ? 'agent' : 'person';
    if (inserted) pieces.splice(start, 0, {text: inserted, agent, cut: ''});
    if (agent) continue;
    const space = letter => !letter || /\s/.test(letter), meets = (index, step) => {
      const open = !inserted || !space(step < 0 ? inserted[0] : inserted.at(-1));
      for (let piece = pieces[index]; piece; piece = pieces[index += step]) {
        if (piece.cut === 'agent') return true;
        if (piece.cut) continue;
        let letter = step < 0 ? piece.text.length - 1 : 0;
        if (!open || space(piece.text[letter])) return false;
        if (piece.agent) return true;
        while (!space(piece.text[letter])) letter += step;
        if (piece.text[letter]) return false;
      }
      return false;
    };
    const after = start + (inserted ? 1 : 0), seen = (index, step) => { while (pieces[index]?.cut) index += step; return pieces[index]?.agent; };
    if (inserted && taken.some(piece => piece.agent) || seen(start - 1, -1) && seen(after, 1) || meets(start - 1, -1) || meets(after, 1)) return null;
  }
  return pieces.filter(piece => !piece.agent && piece.cut !== 'person').map(piece => piece.text).join('');
}
export function signedStands({read, signed, text, start = read, rows, others}) {
  if (!others.some(row => row.actor === 'agent') || !carriesSignature(signed) || carriesSignature(read)) return null;
  const joined = others.some(row => row.actor !== 'agent') ? withoutAgent(start, rows) : signed;
  const whole = joined !== null && carriesSignature(joined) ? joined : signed;
  return whole === text ? null : {splice: minimalSplice(text, whole), text: whole, aside: whole !== joined};
}
const inks = text => new Map(findMarkdownSignatureBoxes(text).map(row => [row.id, row.box.signed ? JSON.stringify([row.box.strokes, row.box.paths]) : '']));
export const paperOf = text => withoutComments(wordsBesideSignatures(text)).replace(/[ \t]+$/gm, '').replace(/\n{2,}/g, '\n\n').trim();
export function unsign(read, signed, text) {
  const had = inks(read), stands = inks(text);
  return [...inks(signed)].reduce((now, [id, ink]) => ink && ink !== had.get(id) && ink === stands.get(id) ? putSignatureBoxBack(now, id, read) : now, text);
}

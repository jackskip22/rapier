// SPDX-License-Identifier: AGPL-3.0-only
import {carriesSignature} from '../signature/box.mjs';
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
export function signedStands(baseText, signedText, text, others) {
  return text !== signedText && others.some(row => row.actor === 'agent') && carriesSignature(signedText) && !carriesSignature(baseText)
    ? minimalSplice(text, signedText) : null;
}

// SPDX-License-Identifier: AGPL-3.0-only
import {base64url} from '../agent/door-identity.mjs';
import {editorSecretUsable, editorSecretHmacKey} from './editor-keys.mjs';

const ID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}', AT = '(0|[1-9][0-9]{0,14})\\.([A-Za-z0-9_-]{22})';
const FORM = new RegExp('^(r([cp])2\\.(' + ID + ')\\.' + AT + '(?:\\.' + AT + ')?)\\.([A-Za-z0-9_-]{22})$'), DOCUMENT = new RegExp('^' + ID + '$');

export const fingerprintOf = hash => base64url(Uint8Array.from(hash.slice(0, 32).match(/../g), pair => parseInt(pair, 16)));
const seal = async (secret, body) => base64url(new Uint8Array(await crypto.subtle.sign('HMAC', await editorSecretHmacKey(secret, 'rapier-copy-stamp-v2:'), new TextEncoder().encode(body))).subarray(0, 16));

export function names(stamp) {
  const found = typeof stamp === 'string' ? FORM.exec(stamp) : null;
  return found && {documentId: found[3], revision: Number(found[4]), fingerprint: found[5], paged: found[2] === 'p',
    ...(found[7] ? {base: {revision: Number(found[6]), fingerprint: found[7]}} : {})};
}
export async function mint(secret, documentId, revision, hash, paged = false, base = null) {
  if (!editorSecretUsable(secret) || !DOCUMENT.test(documentId) || !Number.isSafeInteger(revision) || revision < 0 || !/^[a-f0-9]{64}$/.test(hash || '')) return null;
  if (base && base.documentId !== documentId) throw new Error('A stamp\'s base is of the same document.');
  const body = (paged ? 'rp2.' : 'rc2.') + documentId + '.' + revision + '.' + fingerprintOf(hash) + (base ? '.' + base.revision + '.' + base.fingerprint : '');
  return body + '.' + await seal(secret, body);
}
export async function goesOn(secret, stamp, documentId, revision, hash) {
  const from = await open(secret, stamp);
  if (!from || from.documentId !== documentId) return null;
  const exact = fingerprintOf(hash) === from.fingerprint;
  return {from, exact, revision: Math.max(Number.isSafeInteger(revision) ? revision : 0, from.revision + (exact ? 0 : 1))};
}
export async function open(secret, stamp) {
  const said = editorSecretUsable(secret) ? names(stamp) : null;
  if (!said) return null;
  const at = stamp.length - 22, right = await seal(secret, stamp.slice(0, at - 1));
  let differs = 0;
  for (let i = 0; i < 22; i++) differs |= right.charCodeAt(i) ^ stamp.charCodeAt(at + i);
  return differs ? null : said;
}

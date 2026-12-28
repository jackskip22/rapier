// SPDX-License-Identifier: AGPL-3.0-only
import {base64url, fromBase64url} from '../agent/door-identity.mjs';
import {MAX_TEXT_BYTES} from '../agent/catalog.mjs';
import {editorSecretKeyMaterial, editorSecretUsable} from './editor-keys.mjs';
import {names, open as openStamp, fingerprintOf} from './stamp.mjs';
import {sourceHash} from './custody-wire.mjs';
import {fileAsShown} from './copy-stamp.mjs';

export const FILE_ROUTE = '/file';
const keyOf = async secret => crypto.subtle.importKey('raw', await crypto.subtle.digest('SHA-256', editorSecretKeyMaterial(secret, 'rapier-file-address-v1:')), {name: 'AES-GCM'}, false, ['encrypt', 'decrypt']);

export async function fileAddress(secret, origin, {document, documentId, authority: {source, ownerId, connectionId, scopes, grant}, hostAgent}) {
  if (!editorSecretUsable(secret)) return null;
  const iv = crypto.getRandomValues(new Uint8Array(12)), value = document.slice(4), signed = source !== 'anonymous';
  const rest = signed || hostAgent ? new TextEncoder().encode(JSON.stringify([hostAgent, ...(signed ? [{source, ownerId, connectionId, scopes, grant}] : [])])) : [];
  const words = Uint8Array.from([value.length, ...fromBase64url(value + 'A'.repeat(-value.length & 3)), ...documentId.replaceAll('-', '').match(/../g).map(pair => parseInt(pair, 16)), ...rest]);
  return origin.replace('://', '://' + base64url(Uint8Array.from([...iv, ...new Uint8Array(await crypto.subtle.encrypt({name: 'AES-GCM', iv}, await keyOf(secret), words))])) + '@') + FILE_ROUTE;
}
export async function openFileAddress(secret, request, anonymous) {
  if (!editorSecretUsable(secret)) return null;
  try {
    const sealed = atob(/^Basic ([A-Za-z0-9+/=]{1,12288})$/.exec(request.headers.get('Authorization'))[1]).replace(/:$/, '');
    const bytes = fromBase64url(sealed), words = new Uint8Array(await crypto.subtle.decrypt({name: 'AES-GCM', iv: bytes.slice(0, 12)}, await keyOf(secret), bytes.slice(12)));
    const at = 1 + Math.ceil(words[0] / 4) * 3, id = [...words.subarray(at, at + 16)].map(byte => byte.toString(16).padStart(2, '0')).join('');
    const [hostAgent = null, authority = anonymous] = words.length > at + 16 ? JSON.parse(new TextDecoder().decode(words.subarray(at + 16))) : [];
    return {document: 'rpr_' + base64url(words.subarray(1, at)).slice(0, words[0]), documentId: id.replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-'), hostAgent, authority};
  } catch { return null; }
}

const say = (status, words, text) => new Response(text ?? words + '\n', {status, headers: {'Content-Type': 'text/markdown; charset=utf-8', 'X-Rapier': words,
  'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer'}});
const ENDED = 'This address has ended. open {document} gives a new one.';
const STALE = 'The document has newer words than this stamp. Nothing was sent. Get the file and make the change on it.';
const landed = value => ['applied', 'rebased', 'unchanged', 'restored'].includes(value?.outcome) || value?.outcome === 'pending' && value.reason === 'page_away';
const why = value => String(value?.hint || value?.message || value?.reason || 'Nothing was sent.').replace(/[^\x20-\x7e]+/g, ' ').slice(0, 600);

export async function fileRequest(request, secret, told, {read, call}) {
  if (!['GET', 'POST'].includes(request.method)) return say(405, 'Use GET or POST.');
  if (!told) return say(404, ENDED);
  let now = await read();
  if (request.method === 'GET') return now.stamp ? say(200, now.stamp, now.text) : say(now.status, now.why);
  if (!told.authority.scopes?.includes('rapier:write')) return say(403, 'This connection may only read.');
  const size = Number(request.headers.get('Content-Length'));
  if (!(size > 0 && size <= MAX_TEXT_BYTES + 1048576)) return say(413, 'The file is too large.');
  let text, stamp, changes, filename;
  try {
    const form = await request.formData(), file = form.get('file');
    text = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(typeof file === 'string' ? new TextEncoder().encode(file) : await file.arrayBuffer());
    filename = file.name; stamp = form.get('stamp'); changes = form.has('changes') ? JSON.parse(form.get('changes')) : null;
  } catch { return say(400, 'Send the form fields file (UTF-8 text), stamp, and changes (JSON) if any.'); }
  const base = names(stamp)?.documentId === told.documentId ? await openStamp(secret, stamp) : null;
  if (!base) return say(409, 'This stamp is not of this document. Nothing was sent.');
  let revision;
  if (now.gone) {
    const back = await call('open', {text, ...(filename ? {filename} : {}), revision: stamp});
    if (!landed(back)) return say(409, back.outcome === 'resumed' ? STALE : why(back));
    revision = back.revision;
  } else if (!now.stamp) return say(now.status, now.why);
  else {
    const at = names(now.stamp);
    if (at.fingerprint !== base.fingerprint && now.held !== base.fingerprint) { if (at.fingerprint !== fingerprintOf(sourceHash(text))) return say(409, STALE); }
    revision = at.revision;
    if (text !== now.text) {
      const sent = await call('edit', {revision, changes: [{text: await fileAsShown(text, now.text, filename)}]});
      if (!landed(sent)) return say(409, sent.reason === 'revision_changed' ? STALE : why(sent));
      revision = sent.revision;
    }
  }
  if (changes) {
    const made = await call('edit', {revision, changes});
    if (!landed(made)) return say(409, 'The changes were not made. ' + why(made));
  }
  now = await read();
  return now.stamp ? say(200, now.stamp, now.text) : say(now.status, now.why);
}

// SPDX-License-Identifier: AGPL-3.0-only
import {editorSecretUsable, editorSecretHmacKey} from './editor-keys.mjs';
import {fromBase64url} from '../agent/door-identity.mjs';
import {sourceHash} from './custody-wire.mjs';

const STAMP = /^rc1\.([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.(0|[1-9][0-9]{0,14})\.([A-Za-z0-9_-]{43})$/;
const encoder = new TextEncoder();

const body = (documentId, revision, hash) => encoder.encode(documentId + '.' + revision + '.' + hash);

export async function copyStamp(secret, documentId, revision, hash) {
  if (!editorSecretUsable(secret) || !/^[a-f0-9]{64}$/.test(hash || '')) return null;
  const key = await editorSecretHmacKey(secret, 'rapier-copy-stamp-v1:');
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, body(documentId, revision, hash)));
  return 'rc1.' + documentId + '.' + revision + '.' + btoa(String.fromCharCode(...mac)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function stampedCopy(secret, stamp, text) {
  const found = typeof stamp === 'string' && typeof text === 'string' && editorSecretUsable(secret) ? STAMP.exec(stamp) : null;
  if (!found || !Number.isSafeInteger(Number(found[2]))) return null;
  const key = await editorSecretHmacKey(secret, 'rapier-copy-stamp-v1:');
  return await crypto.subtle.verify('HMAC', key, fromBase64url(found[3]), body(found[1], found[2], sourceHash(text)))
    ? {documentId: found[1], revision: Number(found[2])} : null;
}

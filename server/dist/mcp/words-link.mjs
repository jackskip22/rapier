// SPDX-License-Identifier: AGPL-3.0-only
import {editorSecretUsable, editorSecretKeyMaterial} from './editor-keys.mjs';
import {fromBase64url} from '../agent/door-identity.mjs';

export const WORDS_LINK_CHARS = 1600, WORDS_LINK_MS = 86400000;
export const WORDS_LINK = /^rpfile_([A-Za-z0-9_-]{40,1600})$/;
const FORMATS = new Set(['markdown', 'txt', 'docx', 'pdf', 'page']), encoder = new TextEncoder();
const base64url = bytes => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
const through = async (bytes, stream) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
const sealKey = async (secret, usage) => crypto.subtle.importKey('raw', await crypto.subtle.digest('SHA-256', editorSecretKeyMaterial(secret, 'rapier-words-link-v1:')), {name: 'AES-GCM'}, false, [usage]);

export async function sealWords(secret, {text, filename, docKind, format}, now = Date.now()) {
  if (!editorSecretUsable(secret) || !FORMATS.has(format) || typeof text !== 'string' || text.length > 65536) return null;
  const packed = await through(encoder.encode(JSON.stringify([now + WORDS_LINK_MS, format, docKind, filename, text])), new CompressionStream('deflate-raw'));
  if (packed.length > WORDS_LINK_CHARS) return null;
  const iv = crypto.getRandomValues(new Uint8Array(12)), cipher = new Uint8Array(await crypto.subtle.encrypt({name: 'AES-GCM', iv}, await sealKey(secret, 'encrypt'), packed));
  const sealed = new Uint8Array(12 + cipher.length); sealed.set(iv); sealed.set(cipher, 12);
  const token = base64url(sealed);
  return token.length <= WORDS_LINK_CHARS ? 'rpfile_' + token : null;
}

export async function openWords(secret, token, now = Date.now()) {
  const sealed = WORDS_LINK.exec(token)?.[1];
  if (!sealed || !editorSecretUsable(secret)) return null;
  try {
    const bytes = fromBase64url(sealed), packed = new Uint8Array(await crypto.subtle.decrypt({name: 'AES-GCM', iv: bytes.slice(0, 12)}, await sealKey(secret, 'decrypt'), bytes.slice(12)));
    const [until, format, docKind, filename, text] = JSON.parse(new TextDecoder().decode(await through(packed, new DecompressionStream('deflate-raw'))));
    return until > now ? {format, docKind, filename, text} : {expired: true};
  } catch { return null; }
}

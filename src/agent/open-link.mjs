// SPDX-License-Identifier: AGPL-3.0-only
export const CHATGPT_PLUGIN = 'plugin_asdk_app_6abea42e87d08191b8c4419228822259';
export const RAPIER_OPEN = 'https://rapier.website/open';
export const LINK_MAX = 100000;
export const UNPACKED_MAX = 8 * 1024 * 1024;
const NAME_MAX = 120, RETURN_ID = /^[A-Za-z0-9_-]{22}$/, BASE = /^[0-9a-f]{32}$/, DOCUMENT = /^[\x21-\x7e]{1,256}$/, PACKED = /^[A-Za-z0-9_-]+$/,
  STAMP = /^r[cp]2\.[0-9a-f-]{36}\.(0|[1-9][0-9]{0,14})\.[A-Za-z0-9_-]{22}(?:\.(?:0|[1-9][0-9]{0,14})\.[A-Za-z0-9_-]{22})?\.[A-Za-z0-9_-]{22}$/, SESSION = /^wss?:\/\/[A-Za-z0-9.:[\]-]{1,253}\/live\/[A-Za-z0-9_-]{1,128}(?:\/socket)?$/, KEY = /^[\x21-\x7e]{1,2048}$/, WAY = /^wb1\.[A-Za-z0-9_-]{40,8188}$/;

const base64url = bytes => {
  let text = '';
  for (let at = 0; at < bytes.length; at += 32768) text += String.fromCharCode(...bytes.subarray(at, at + 32768));
  return btoa(text).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
};
const bytesOf = text => Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), char => char.charCodeAt(0));

async function inflate(bytes) {
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader(), parts = [];
  for (let size = 0; ;) {
    const {done, value} = await reader.read();
    if (done) return new Blob(parts).arrayBuffer();
    if ((size += value.length) > UNPACKED_MAX) { await reader.cancel(); throw new Error('LINK_TOO_LARGE'); }
    parts.push(value);
  }
}

function linkName(value) {
  const name = Array.from(String(value ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').replace(/^.*[\\/]/s, '').trim());
  if (name.length <= NAME_MAX) return name.join('');
  const dot = name.lastIndexOf('.'), ending = dot > name.length - 12 ? name.slice(dot) : [];
  return name.slice(0, NAME_MAX - ending.length).join('') + ending.join('');
}

export const newReturnId = () => base64url(crypto.getRandomValues(new Uint8Array(16)));

const mark = async text => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))).subarray(0, 16),
  byte => byte.toString(16).padStart(2, '0')).join('');
export const linkBase = text => mark(String(text).replace(/^\ufeff/, '').replace(/\r\n?/g, '\n'));
export const linkKey = document => mark(document);

export async function writePayload({text, document, filename, returnId, key, base, stamp, session} = {}) {
  const fields = new URLSearchParams();
  if (linkName(filename)) fields.set('n', linkName(filename));
  if (typeof text === 'string') fields.set('z', base64url(new Uint8Array(await new Response(
    new Blob([text]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer())));
  else if (DOCUMENT.test(document ?? '')) fields.set('d', document);
  if (RETURN_ID.test(returnId ?? '')) fields.set('r', returnId);
  if (typeof text === 'string' && BASE.test(key ?? '')) fields.set('k', key);
  if (typeof text === 'string' && STAMP.test(stamp ?? '')) fields.set('s', stamp);
  if (typeof text === 'string' && SESSION.test(session?.url ?? '') && KEY.test(session?.key ?? '')) { fields.set('l', session.url); fields.set('e', session.key); if (WAY.test(session.way ?? '')) fields.set('w', session.way); }
  if (!fields.has('r') && BASE.test(base ?? '')) fields.set('b', base);
  return fields.toString().replaceAll('+', '%20');
}

export async function readPayload(payload) {
  if (typeof payload !== 'string' || !payload || payload.length > LINK_MAX) return null;
  const fields = new URLSearchParams(payload), field = (key, shape) => shape.test(fields.get(key) ?? '') ? fields.get(key) : '';
  const packed = field('z', PACKED), document = packed ? '' : field('d', DOCUMENT), returnId = field('r', RETURN_ID), key = packed ? field('k', BASE) : '', base = returnId ? '' : field('b', BASE);
  if (fields.has('z') && !packed || !packed && !document && !returnId) return null;
  let text;
  if (packed) {
    try { text = new TextDecoder('utf-8', {fatal: true}).decode(await inflate(bytesOf(packed))); }
    catch { return null; }
  }
  const filename = linkName(fields.get('n')), stamp = packed ? field('s', STAMP) : '', url = packed ? field('l', SESSION) : '', live = url ? field('e', KEY) : '', way = live ? field('w', WAY) : '';
  return {...(filename ? {filename} : {}), ...(packed ? {text} : {}), ...(document ? {document} : {}),
    ...(stamp ? {stamp, revision: Number(STAMP.exec(stamp)[1])} : {}), ...(live ? {session: {url, key: live, ...(way ? {way} : {})}} : {}),
    ...(returnId ? {returnId} : {}), ...(key ? {key} : {}), ...(base ? {base} : {})};
}

const short = link => link.length <= LINK_MAX ? link : null;
export const chatgptLink = payload => short('https://chatgpt.com/plugins/' + CHATGPT_PLUGIN + '/app/open?path=' + encodeURIComponent('/open?' + payload));
export const rapierLink = payload => short(RAPIER_OPEN + '#' + payload);
export const RAPIER_APP = Object.freeze({android: false});
export const appleLink = payload => short('rapier://open#' + payload);
export const androidLink = (payload, id, store) => short('intent://open#Intent;scheme=web+rapier;package=' + id +
  ';S.rapier=' + encodeURIComponent(payload) + ';S.browser_fallback_url=' + encodeURIComponent(store) + ';end');

export function chatgptPayload(path) {
  return typeof path === 'string' && path.startsWith('/open?') ? path.slice(6) : null;
}

// SPDX-License-Identifier: AGPL-3.0-only
import {MAX_TEXT_BYTES} from '../agent/catalog.mjs';

const listed = ({origin}, allowed) => allowed.some(entry => {
  const [head, tail] = entry.split('*');
  return tail === undefined ? origin === entry : origin.startsWith(head) && origin.endsWith(tail) && /^[a-z0-9-]+$/.test(origin.slice(head.length, -tail.length));
});
const own = (url, allowed) => url.protocol === 'https:' && !url.username && !url.password && listed(url, allowed);

export const plainName = value => {
  const name = typeof value === 'string' ? value.trim().split(/[\\/]/).pop().slice(0, 256) : '';
  return name && !/[\u0000-\u001f\u007f]/.test(name) ? name : '';
};
const saidName = header => {
  const [, wide, quoted, bare] = /filename\*=UTF-8''([^;]+)|filename="([^"]+)"|filename=([^;"]+)/i.exec(header || '') || [];
  try { return plainName(wide ? decodeURIComponent(wide) : quoted ?? bare); } catch { return ''; }
};

export async function chatFile(file, allowed, signal, limit = MAX_TEXT_BYTES) {
  try {
    let url = new URL(file?.download_url), response;
    const until = AbortSignal.any([signal, AbortSignal.timeout(10000)].filter(Boolean));
    for (let hop = 0; ; hop++) {
      if (hop > 2 || !own(url, allowed)) return null;
      response = await fetch(url, {redirect: 'manual', signal: until});
      const next = [301, 302, 303, 307, 308].includes(response.status) && response.headers.get('Location');
      if (!next) break;
      await response.body?.cancel();
      url = new URL(next, url);
    }
    const type = response.headers.get('Content-Type') || '', name = plainName(file.file_name) || saidName(response.headers.get('Content-Disposition'));
    if (response.status !== 200 || Number(response.headers.get('Content-Length')) > limit || /^(?:image\/(?!svg)|audio\/|video\/|font\/)/i.test(type)
      || /^text\/html/i.test(type) && !/\.html?$/i.test(name)) { await response.body?.cancel(); return null; }
    const decoder = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
    let text = '', size = 0;
    for await (const bytes of response.body ?? []) {
      if ((size += bytes.byteLength) > limit) return null;
      text += decoder.decode(bytes, {stream: true});
    }
    text += decoder.decode();
    return text.includes('\0') ? null : {text, name};
  } catch { return null; }
}

// SPDX-License-Identifier: MIT
const PARTS = /* @__PURE__ */ Uint8Array.of(0x41, 0x59, 0xd6, 0x83, 0xef, 0xfb, 0x49, 0x73, 0x8f, 0x6d, 0x8d, 0xdf, 0x8a, 0x63, 0x7d, 0xdc);
const text = value => new TextEncoder().encode(value);
const utf8 = bytes => new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytes);
const fault = (code, message) => Object.assign(new Error(message), {code}), invalid = message => fault('JXL_INPUT', message);

export function packParts(parts, pack = () => null) {
  const rows = parts.map(({name, type = '', at, data}) => { const less = pack(data); return {head: [text(name), text(type)], from: at, whole: less && data.length, data: less ?? data}; });
  const out = new Uint8Array(rows.reduce((n, {head, whole, data}) => n + (whole ? 29 : 21) + head[0].length + head[1].length + data.length, 17)), view = new DataView(out.buffer);
  out.set(PARTS); out[16] = 1;
  let at = 17;
  const put64 = value => { view.setUint32(at, value === undefined ? 0xffffffff : Math.floor(value / 4294967296)); view.setUint32(at + 4, value === undefined ? 0xffffffff : value >>> 0); at += 8; };
  for (const {head, from, whole, data} of rows) {
    for (const word of head) { view.setUint16(at, word.length); out.set(word, at + 2); at += 2 + word.length; }
    put64(from); out[at++] = whole ? 1 : 0; put64(data.length); if (whole) put64(whole); out.set(data, at); at += data.length;
  }
  return out;
}
export const isParts = body => body.length >= 16 && PARTS.every((byte, i) => body[i] === byte);
export async function unpackParts(body, unpack = () => { throw invalid('carried parts: Brotli'); }, most = Infinity) {
  if (body[16] !== 1) throw fault('JXL_UNSUPPORTED', 'carried parts: a later version wrote them');
  const view = new DataView(body.buffer, body.byteOffset, body.byteLength), parts = [];
  let at = 17, sum = 0;
  const take = n => { if (n > body.length - at) throw invalid('carried parts: incomplete'); at += n; return body.subarray(at - n, at); };
  const u16 = () => { take(2); return view.getUint16(at - 2); }, u64 = () => { take(8); return view.getUint32(at - 8) * 4294967296 + view.getUint32(at - 4); };
  while (at < body.length) {
    const name = utf8(take(u16())), type = utf8(take(u16())), from = u64(), form = take(1)[0];
    if (form > 1) throw invalid('carried parts: form');
    const stored = u64(), whole = form ? u64() : stored, held = take(stored);
    if ((sum += whole) > most) throw fault('JXL_SIZE', `carried parts: past maxBytes at ${name}`);
    const data = form ? await unpack(held, whole) : held.slice();
    if (data.length !== whole) throw invalid(`carried parts: ${name} is not whole`);
    parts.push({name, ...(type && {type}), ...(from <= Number.MAX_SAFE_INTEGER && {at: from}), data});
  }
  return parts;
}

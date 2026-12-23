// SPDX-License-Identifier: MIT
import {blobBytes, fail} from './primitives.mjs';

const WINDOW = 65536;
const text = (b, at) => String.fromCharCode(b[at], b[at + 1], b[at + 2], b[at + 3]);
const cut = kind => fail('JXL_INPUT', `${kind}: incomplete; pass a complete image file`);
const HOLE = 256;

export async function wholeFile(blob, signal, strict = false) {
  const size = blob.size;
  let from = 0, win = await blobBytes(blob, signal, 0, 32);
  const has = async (at, n) => {
    if (at + n > size) return false;
    if (at < from || at + n > from + win.length) { win = await blobBytes(blob, signal, at, at + WINDOW); from = at; }
    return at + n <= from + win.length;
  };
  const byte = at => win[at - from], be32 = at => (byte(at) << 24 | byte(at + 1) << 16 | byte(at + 2) << 8 | byte(at + 3)) >>> 0;
  if (win[0] === 0xFF && win[1] === 0xD8) {
    const first = []; let at = 2, scanned = false, firm = false;
    while (await has(at, 2)) {
      const found = win.indexOf(0xFF, at - from), hit = found < 0 ? win.length : found;
      if (firm && zeros(win, at - from, hit)) throw cut('JPEG');
      at = from + hit;
      if (found < 0) continue;
      if (!await has(at, 2)) break;
      const marker = byte(at + 1);
      if (marker === 0xFF) { at++; continue; }
      if (marker === 0xD9 && scanned) return {opaque: true};
      if (marker <= 1 || marker >= 0xD0 && marker <= 0xD9) { at += 2; continue; }
      if (!await has(at, 4)) break;
      const length = byte(at + 2) << 8 | byte(at + 3), body = at + 4, end = at + 2 + length;
      if (marker === 0xC4 && await has(at, 2 + length)) for (let t = body; t + 17 < end;) {
        let count = 0; for (let i = 1; i <= 16; i++) count += byte(t + i);
        if (byte(t) & 16) first[byte(t) & 15] = byte(t + 17);
        t += 17 + count;
      }
      if (marker === 0xDA) {
        scanned = true; firm = false;
        if (await has(at, 2 + length) && byte(end - 2))
          for (let i = 0; i < byte(body); i++) { const code = first[byte(body + 2 + 2 * i) & 15]; if (code & 15 || code === 0xF0) firm = true; }
      }
      at += 2 + length;
    }
    throw cut('JPEG');
  }
  if (win[0] === 0x89 && text(win, 1) === 'PNG\r') {
    if (win.length < 26) throw cut('PNG');
    let opaque = win[25] !== 4 && win[25] !== 6;
    for (let at = 8; await has(at, 8);) {
      const end = at + 12 + be32(at), kind = text(win, at + 4 - from);
      if (end > size) break;
      if (kind === 'IEND') return {opaque, sound: () => checksums(blob, signal)};
      if (kind === 'tRNS') opaque = false;
      at = end;
    }
    throw cut('PNG');
  }
  if (text(win, 0) === 'RIFF' && text(win, 8) === 'WEBP') {
    if (win.length < 26) throw cut('WebP');
    if (8 + ((win[4] | win[5] << 8 | win[6] << 16 | win[7] << 24) >>> 0) > size) throw cut('WebP');
    const kind = text(win, 12), a = win[20], c = win[24];
    if (strict) for (let at = 12; await has(at, 8);) {
      const name = text(win, at - from), length = (byte(at + 4) | byte(at + 5) << 8 | byte(at + 6) << 16 | byte(at + 7) << 24) >>> 0, end = at + 8 + length;
      if (name === 'VP8 ' || name === 'VP8L') for (let i = at + 8; i < end && await has(i, 1); i = from + win.length)
        if (zeros(win, i - from, Math.min(win.length, end - from))) throw fail('JXL_INPUT', 'WebP: long run of zeros, may be incomplete; pass a complete image file');
      at = name === 'ANMF' ? at + 24 : end + (length & 1);
      if (name === '\0\0\0\0') break;
    }
    return {opaque: kind === 'VP8 ' || kind === 'VP8X' && !(a & 0x10) || kind === 'VP8L' && !(c & 0x10)};
  }
  if (text(win, 4) === 'ftyp') for (let at = 0, told = false;;) {
    if (at === size) { if (told) break; throw cut('image'); }
    if (!await has(at, 8)) break;
    const name = text(win, at + 4 - from);
    if (!['ftyp', 'meta', 'mdat', 'moov', 'idat', 'free'].includes(name)) break;
    told ||= name === 'meta' || name === 'moov';
    let length = be32(at);
    if (length === 1) { if (!await has(at, 16)) throw cut('image'); length = be32(at + 8) * 2 ** 32 + be32(at + 12); } else if (!length) break;
    if (length < 8) break;
    if (at + length > size) throw cut('image');
    at += length;
  }
  return {opaque: false};
}

function zeros(b, from, to) {
  for (let i = from; i + HOLE <= to; i += HOLE >> 1) if (!b[i]) {
    let a = i, z = i;
    while (a > from && !b[a - 1]) a--;
    while (z < to && !b[z]) z++;
    if (z - a >= HOLE) return true;
  }
  return false;
}

async function checksums(blob, signal) {
  const b = await blobBytes(blob, signal, 0, blob.size), v = new DataView(b.buffer, b.byteOffset, b.length);
  for (let at = 8; at + 12 <= b.length;) {
    const end = at + 8 + v.getUint32(at);
    if (text(b, at + 4) === 'IDAT') {
      let crc = -1;
      for (let i = at + 4; i < end; i++) { crc ^= b[i]; for (let k = 0; k < 8; k++) crc = crc >>> 1 ^ (crc & 1 ? 0xEDB88320 : 0); }
      if (~crc !== v.getInt32(end)) return false;
    }
    at = end + 4;
  }
  return true;
}

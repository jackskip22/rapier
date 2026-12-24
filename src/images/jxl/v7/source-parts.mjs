// SPDX-License-Identifier: MIT
import {heicItems, readBox, tag4, u16be, u32be} from './heic-items.mjs';

const u32le = (b, at) => (b[at] | b[at + 1] << 8 | b[at + 2] << 16 | b[at + 3] << 24) >>> 0;
const latin = (b, at, n) => String.fromCharCode(...b.subarray(at, at + n));
const starts = (b, text) => latin(b, 0, text.length) === text;
const isTiff = b => b.length >= 8 && (starts(b, 'II*\0') || starts(b, 'MM\0*'));

export function sourceParts(bytes) {
  const drawn = [], names = new Map(), out = {};
  const draws = (at, end) => { drawn.push([at, end]); };
  const named = (name, at) => { names.set(at, name); };
  const exif = (data, at, end) => {
    const tiff = starts(data, 'Exif\0\0') ? data.subarray(6) : data;
    if (out.exif || !isTiff(tiff)) return;
    out.exif = tiff; draws(at, end);
  };
  const xmp = (data, at, end) => { if (!out.xmp && data.length) { out.xmp = data; draws(at, end); } };
  const read = bytes.length < 16 ? null : starts(bytes, '\x89PNG') ? png : starts(bytes, '\xff\xd8') ? jpeg : starts(bytes, 'GIF8') ? gif
    : starts(bytes, 'RIFF') && tag4(bytes, 8) === 'WEBP' ? webp : tag4(bytes, 4) === 'ftyp' ? heic : null;
  read?.(bytes, {draws, named, exif, xmp});
  const cuts = [...names.keys()].sort((a, b) => a - b);
  let cut = 0, name = 'file';
  const add = (from, to) => {
    for (; cuts[cut] <= from; cut++) name = names.get(cuts[cut]);
    for (; cuts[cut] < to; cut++) { out.other.push({name, at: from, data: bytes.subarray(from, cuts[cut])}); from = cuts[cut]; name = names.get(from); }
    out.other.push({name, at: from, data: bytes.subarray(from, to)});
  };
  out.other = [];
  let at = 0;
  for (const [from, end] of drawn.sort((a, b) => a[0] - b[0])) { if (from > at) add(at, from); at = Math.max(at, end); }
  if (at < bytes.length) add(at, bytes.length);
  return out;
}

const PNG_DRAWS = new Set(['IHDR', 'PLTE', 'tRNS', 'IDAT', 'IEND', 'acTL', 'fcTL', 'fdAT', 'iCCP', 'sRGB']), PNG_XMP = 'XML:com.adobe.xmp\0\0\0\0\0';
function png(b, {draws, named, exif, xmp}) {
  draws(0, 8);
  for (let at = 8; at + 12 <= b.length;) {
    const end = at + 12 + u32be(b, at), name = tag4(b, at + 4), body = b.subarray(at + 8, end - 4);
    if (end > b.length) return;
    named(name, at);
    if (PNG_DRAWS.has(name)) draws(at, end);
    else if (name === 'eXIf') exif(body, at, end);
    else if (name === 'iTXt' && starts(body, PNG_XMP)) xmp(body.subarray(PNG_XMP.length), at, end);
    at = end;
    if (name === 'IEND') return named('end', at);
  }
}

function webp(b, {draws, named, exif, xmp}) {
  draws(0, 12);
  const chunks = (at, end) => {
    while (at + 8 <= end) {
      const name = tag4(b, at), length = u32le(b, at + 4), next = at + 8 + length + (length & 1), body = b.subarray(at + 8, at + 8 + length);
      if (at + 8 + length > end) return at;
      named(name, at);
      if (['VP8 ', 'VP8L', 'VP8X', 'ALPH', 'ICCP', 'ANIM', 'JUNK'].includes(name)) draws(at, next);
      else if (name === 'ANMF') { draws(at, at + 24); chunks(at + 24, at + 8 + length); if (length & 1) draws(next - 1, next); }
      else if (name === 'EXIF') exif(body, at, next);
      else if (name === 'XMP ') xmp(body, at, next);
      at = next;
    }
    return at;
  };
  named('end', chunks(12, Math.min(b.length, 8 + u32le(b, 4))));
}

function gif(b, {draws, named}) {
  const table = flags => flags & 128 ? 3 << (flags & 7) + 1 : 0;
  let at = 13 + table(b[10]);
  draws(b[12] && b[12] !== 49 ? 13 : 0, at);
  while (at < b.length) {
    const from = at, kind = b[at++], label = kind === 0x21 ? b[at++] : -1;
    if (kind === 0x3b) { draws(from, at); return named('end', at); }
    if (kind === 0x2c) at += 9 + table(b[at + 8]) + 1;
    else if (kind !== 0x21) return named('end', from);
    const body = at;
    while (at < b.length && b[at]) at += b[at] + 1;
    at++;
    named({0xfe: 'comment', 0x01: 'text', 0xf9: 'control', 0xff: 'application'}[label] ?? 'extension', from);
    if (kind === 0x2c || label === 0xf9 && !(b[body + 1] & 2) || label === 0xff && /^(NETSCAPE2\.0|ANIMEXTS1\.0)$/.test(latin(b, body + 1, 11))) draws(from, at);
  }
}

const XAP = 'http://ns.adobe.com/xap/1.0/\0';
function jpeg(b, {draws, named, exif, xmp}) {
  draws(0, 2);
  for (let at = 2; at + 2 <= b.length && b[at] === 255;) {
    const from = at, marker = b[at + 1];
    if (marker === 255) { draws(at, ++at); continue; }
    if (marker === 0xd9) { draws(at, at + 2); return named('end', at + 2); }
    const body = b.subarray(at + 4, at + 2 + u16be(b, at + 2));
    at += 2 + u16be(b, at + 2);
    if (marker === 0xda) while (at + 1 < b.length && (b[at] !== 255 || b[at + 1] === 0 || b[at + 1] >= 0xd0 && b[at + 1] <= 0xd7)) at++;
    named(marker === 0xfe ? 'COM' : 'APP' + (marker - 0xe0), from);
    if (marker < 0xe0 || marker === 0xee && starts(body, 'Adobe') || marker === 0xe2 && starts(body, 'ICC_PROFILE\0')) draws(from, at);
    else if (marker === 0xe1 && starts(body, 'Exif\0\0')) exif(body, from, at);
    else if (marker === 0xe1 && starts(body, XAP)) xmp(body.subarray(XAP.length), from, at);
  }
}

function heic(b, {draws, named, exif, xmp}) {
  for (let at = 0, box; box = readBox(b, at, b.length); at = box.end) { named(box.type, at); named('end', box.end); }
  const items = heicItems(b);
  if (!items) return;
  const {primaryId, kinds, describes, madeOf, partsOf} = items;
  const range = part => [part.byteOffset - b.byteOffset, part.byteOffset - b.byteOffset + part.length];
  for (const id of [primaryId, ...madeOf.get(primaryId) ?? []]) if (kinds.get(id) === 'picture') for (const part of partsOf(id) ?? []) draws(...range(part));
  const own = id => describes.get(id)?.includes(primaryId) ? 0 : 1;
  for (const [id, kind] of [...kinds].sort(([a], [c]) => own(a) - own(c))) {
    const parts = kind === 'picture' ? null : partsOf(id);
    if (parts?.length !== 1 || !parts[0].length) continue;
    const [data] = parts;
    if (kind === 'xmp') xmp(data, ...range(data));
    else if (data.length > 12) exif(data.subarray(4 + u32be(data, 0)), ...range(data));
  }
}

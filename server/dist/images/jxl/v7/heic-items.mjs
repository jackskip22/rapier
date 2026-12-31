// SPDX-License-Identifier: MIT
export const tag4 = (b, o) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
export const u16be = (b, o) => b[o] << 8 | b[o + 1];
export const u32be = (b, o) => (b[o] << 24 | b[o + 1] << 16 | b[o + 2] << 8 | b[o + 3]) >>> 0;

export function readBox(bytes, offset, end) {
  if (offset + 8 > end) return null;
  let size = u32be(bytes, offset), head = 8;
  const type = tag4(bytes, offset + 4);
  if (size === 1) {
    if (offset + 16 > end) return null;
    size = u32be(bytes, offset + 8) * 4294967296 + u32be(bytes, offset + 12);
    head = 16;
  } else if (size === 0) size = end - offset;
  if (size < head || offset + size > end) return null;
  return {type, start: offset, body: offset + head, end: offset + size};
}
function* boxes(bytes, from, to) {
  for (let at = from, box; box = readBox(bytes, at, to); at = box.end) yield box;
}

export function heicItems(bytes) {
  const meta = [...boxes(bytes, 0, bytes.length)].find(box => box.type === 'meta' && box.body + 4 <= box.end);
  if (!meta) return null;
  let primaryId = null, idat = null;
  const kinds = new Map(), locs = new Map(), describes = new Map(), madeOf = new Map();
  for (const {type, body, end} of boxes(bytes, meta.body + 4, meta.end)) {
    const version = bytes[body];
    let at = body + 4;
    const read = n => {
      if (at + n > end) { at = end + 1; return 0; }
      let value = 0;
      for (let k = 0; k < n; k++) value = value * 256 + bytes[at++];
      return value;
    };
    if (type === 'pitm') { const id = read(version ? 4 : 2); primaryId = at <= end ? id : null; }
    else if (type === 'idat') idat = {body, end};
    else if (type === 'iref') for (const ref of boxes(bytes, body + 4, end)) {
      const into = ref.type === 'cdsc' ? describes : ref.type === 'dimg' ? madeOf : null, wide = version ? 4 : 2;
      if (!into || ref.body + wide + 2 > ref.end) continue;
      at = ref.body;
      const from = read(wide), count = read(2), to = into.get(from) ?? [];
      for (let i = 0; i < count && at + wide <= ref.end; i++) to.push(read(wide));
      into.set(from, to);
    }
    else if (type === 'iinf') {
      read(version ? 4 : 2);
      for (const item of boxes(bytes, at, end)) {
        const v = bytes[item.body], kindAt = item.body + (v === 2 ? 8 : 10);
        if (item.type !== 'infe' || v < 2 || kindAt + 4 > item.end) continue;
        const id = v === 2 ? u16be(bytes, item.body + 4) : u32be(bytes, item.body + 4), kind = tag4(bytes, kindAt);
        if (kind === 'Exif') kinds.set(id, 'exif');
        else if (kind === 'hvc1') kinds.set(id, 'picture');
        else if (kind === 'mime') {
          const [, mime, coding] = new TextDecoder().decode(bytes.subarray(kindAt + 4, item.end)).split('\0');
          if (mime === 'application/rdf+xml' && !coding) kinds.set(id, 'xmp');
        }
      }
    }
    else if (type === 'iloc' && version <= 2) {
      const sizes = read(2), indexed = version > 0;
      for (let n = read(version < 2 ? 2 : 4); n > 0 && at < end; n--) {
        const id = read(version < 2 ? 2 : 4), method = indexed ? read(2) & 15 : 0, elsewhere = read(2), base = read(sizes >> 4 & 15), extents = [];
        for (let e = read(2); e > 0 && at <= end; e--) {
          if (indexed) read(sizes & 15);
          const from = base + read(sizes >> 12), length = read(sizes >> 8 & 15);
          if (at <= end && !elsewhere) extents.push({from, length, method});
        }
        if (extents.length) locs.set(id, extents);
      }
    }
  }
  const partsOf = id => {
    const parts = [];
    for (const {from, length, method} of locs.get(id) ?? []) {
      if (method > 1 || method === 1 && !idat) return null;
      const start = (method ? idat.body : 0) + from;
      if (start + length > (method ? idat.end : bytes.length)) return null;
      parts.push(bytes.subarray(start, start + length));
    }
    return parts;
  };
  return {primaryId, kinds, describes, madeOf, partsOf};
}

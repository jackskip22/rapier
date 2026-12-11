// SPDX-License-Identifier: MIT
export function fileSize(bytes) {
  try {
    const word = i => (bytes[i] << 24 | bytes[i + 1] << 16 | bytes[i + 2] << 8 | bytes[i + 3]) >>> 0;
    let stream = bytes[0] === 255 && bytes[1] === 10 ? bytes : null;
    for (let at = 0; !stream && at + 8 <= bytes.length;) {
      let length = word(at), body = at + 8;
      const type = word(at + 4);
      if (length === 1) { length = word(at + 8) * 4294967296 + word(at + 12); body += 8; } else if (!length) length = bytes.length - at;
      const end = at + length;
      if (end < body || end > bytes.length) return null;
      if (type === 0x6a786c63) stream = bytes.subarray(body, end);
      else if (type === 0x6a786c70 && end - body >= 4 && !(word(body) & 0x7fffffff)) stream = bytes.subarray(body + 4, end);
      at = end;
    }
    if (!stream) return null;
    let bit = 0;
    const read = n => { let v = 0; for (let i = 0; i < n; i++, bit++) { if (bit >> 3 >= stream.length) throw 0; v += (stream[bit >> 3] >> (bit & 7) & 1) * 2 ** i; } return v; };
    const u32 = () => read([9, 13, 18, 30][read(2)]) + 1;
    if (read(16) !== 0x0aff) return null;
    const small = read(1), height = small ? (read(5) + 1) * 8 : u32(), ratio = read(3);
    return {height, width: ratio ? Math.floor(height * [0, 1, 12, 4, 3, 16, 5, 2][ratio] / [1, 1, 10, 3, 2, 9, 4, 1][ratio]) : small ? (read(5) + 1) * 8 : u32()};
  } catch { return null; }
}
export function headSize(b) {
  const u16 = i => b[i] << 8 | b[i + 1], u32 = i => (u16(i) * 65536 + u16(i + 2));
  if (b.length >= 24 && u32(0) === 0x89504e47 && u32(4) === 0x0d0a1a0a && u32(12) === 0x49484452) return {width: u32(16), height: u32(20)};
  if (b[0] === 0xff && b[1] === 0xd8) {
    for (let at = 2; at + 9 <= b.length;) {
      if (b[at] !== 0xff) return null;
      const m = b[at + 1];
      if (m === 0xff) { at++; continue; }
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return {
        width: u16(at + 7), height: u16(at + 5),
        jpeg420: m === 0xc0 && at + 19 <= b.length && u16(at + 2) === 17 && b[at + 4] === 8 && b[at + 9] === 3 &&
          b[at + 11] === 0x22 && b[at + 14] === 0x11 && b[at + 17] === 0x11,
      };
      if (m === 0xd9 || m === 0xda) return null;
      at += 2 + u16(at + 2);
    }
    return null;
  }
  if (!(b[0] === 0xff && b[1] === 0x0a)) for (let at = 0; at + 8 <= b.length;) {
    let length = u32(at), body = at + 8;
    const type = u32(at + 4);
    if (length === 1) { if (at + 16 > b.length) return null; length = u32(at + 8) * 4294967296 + u32(at + 12); body += 8; }
    if (type === 0x6a786c63) return fileSize(b.subarray(body));
    if (type === 0x6a786c70) return fileSize(b.subarray(body + 4));
    if (!length || length < body - at) return null;
    at += length;
  }
  return fileSize(b);
}

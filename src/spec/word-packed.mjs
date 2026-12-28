// SPDX-License-Identifier: MIT
const LENGTH = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258], LENGTH_BITS = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const FAR = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577], ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
const broken = () => { throw new Error('word_record_broken'); };

function codes(lengths) {
  const count = new Uint16Array(16), first = new Uint16Array(16), symbols = new Uint16Array(lengths.length);
  for (const length of lengths) count[length]++;
  count[0] = 0;
  for (let i = 1; i < 16; i++) first[i] = first[i - 1] + count[i - 1];
  lengths.forEach((length, symbol) => { if (length) symbols[first[length]++] = symbol; });
  return {count, symbols};
}

export function inflate(bytes, limit) {
  let at = 0, held = 0, bits = 0, out = new Uint8Array(Math.min(limit, bytes.length * 8 + 1024)), size = 0;
  const take = n => { while (bits < n) { if (at >= bytes.length) broken(); held |= bytes[at++] << bits; bits += 8; } const value = held & (1 << n) - 1; held >>>= n; bits -= n; return value; };
  const symbol = ({count, symbols}) => { let code = 0, first = 0, index = 0; for (let i = 1; i < 16; i++) { code |= take(1); if (code - count[i] < first) return symbols[index + code - first]; index += count[i]; first = first + count[i] << 1; code <<= 1; } return broken(); };
  const room = more => { if (size + more > limit) broken(); if (size + more > out.length) { const next = new Uint8Array(Math.min(limit, Math.max(out.length * 2, size + more))); next.set(out); out = next; } };
  for (let last = 0; !last;) {
    last = take(1); const kind = take(2);
    if (kind === 3) broken();
    if (kind === 0) {
      held = bits = 0; const length = bytes[at] | bytes[at + 1] << 8; if (at + 4 + length > bytes.length || (length ^ 0xffff) !== (bytes[at + 2] | bytes[at + 3] << 8)) broken();
      room(length); out.set(bytes.subarray(at += 4, at += length), size); size += length; continue;
    }
    let words, places;
    if (kind === 1) { words = codes(Array.from({length: 288}, (_, i) => i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8)); places = codes(Array(30).fill(5)); }
    else {
      const wordCount = take(5) + 257, placeCount = take(5) + 1, orderCount = take(4) + 4, order = Array(19).fill(0), lengths = [];
      for (let i = 0; i < orderCount; i++) order[ORDER[i]] = take(3);
      const table = codes(order);
      while (lengths.length < wordCount + placeCount) {
        const next = symbol(table); if (next < 16) { lengths.push(next); continue; }
        const value = next === 16 ? lengths.at(-1) ?? broken() : 0;
        for (let left = next === 16 ? 3 + take(2) : next === 17 ? 3 + take(3) : 11 + take(7); left; left--) lengths.push(value);
      }
      if (lengths.length > wordCount + placeCount) broken();
      words = codes(lengths.slice(0, wordCount)); places = codes(lengths.slice(wordCount));
    }
    for (let next; (next = symbol(words)) !== 256;) {
      if (next < 256) { room(1); out[size++] = next; continue; }
      if (next > 285) broken();
      const length = LENGTH[next - 257] + take(LENGTH_BITS[next - 257]), place = symbol(places); if (place > 29) broken();
      const back = FAR[place] + take(Math.max(0, (place >> 1) - 1)); if (back > size) broken();
      room(length); for (let i = 0; i < length; i++, size++) out[size] = out[size - back];
    }
  }
  return out.subarray(0, size);
}

const LIMIT = 256 * 1024 * 1024, KEPT = 4, seen = new Map();
const letters = bytes => { let out = ''; for (let i = 0; i < bytes.length; i += 32768) out += String.fromCharCode(...bytes.subarray(i, i + 32768)); return out; };
export const unpacked = line => new TextDecoder('utf-8', {fatal: true}).decode(inflate(Uint8Array.from(atob(line), letter => letter.charCodeAt(0)), LIMIT));
export function recordText(line) {
  if (line[0] === '{') return line;
  if (!seen.has(line)) { if (seen.size >= KEPT) seen.delete(seen.keys().next().value); seen.set(line, unpacked(line)); }
  return seen.get(line);
}
export async function packed(text) {
  const line = btoa(letters(new Uint8Array(await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer())));
  if (unpacked(line) !== text) throw new Error('word_record_unpacked');
  return line;
}

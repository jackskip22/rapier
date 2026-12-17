// SPDX-License-Identifier: AGPL-3.0-only
import zlib from 'node:zlib';
import {brotliDictionary} from '../draw/font-brotli-dictionary.mjs';
import {decodeBrotli} from '../draw/font-brotli.mjs';

const CODE_LENGTH_ORDER = [1, 2, 3, 4, 0, 5, 17, 6, 16, 7, 8, 9, 10, 11, 12, 13, 14, 15];
const CLCL_BITS = [2, 4, 3, 2, 2, 4];
const CLCL_CODE = [0, 7, 3, 2, 1, 15];
const INSERT_EXTRA = [0, 0, 0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 7, 8, 9, 10, 12, 14, 24];
const COPY_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 7, 8, 9, 10, 24];
const INSERT_RANGE = [0, 0, 0, 0, 8, 8, 0, 16, 8, 16, 16];
const COPY_RANGE = [0, 8, 0, 8, 0, 8, 16, 0, 16, 8, 16];
const BLOCK_BITS = [2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 6, 6, 7, 8, 9, 10, 11, 12, 13, 24];

function buildBases(widths, first) {
  let at = first;
  return widths.map(n => { const base = at; at += 2 ** n; return base; });
}
const INSERT_BASE = buildBases(INSERT_EXTRA, 0);
const COPY_BASE = buildBases(COPY_EXTRA, 2);
const BLOCK_BASE = buildBases(BLOCK_BITS, 1);

const CMD_IMPLICIT = new Int16Array(24 * 24).fill(-1);
const CMD_EXPLICIT = new Int16Array(24 * 24).fill(-1);
for (let cmd = 0; cmd < 704; cmd++) {
  const range = cmd >> 6;
  const insertCode = INSERT_RANGE[range] + ((cmd >> 3) & 7);
  const copyCode = COPY_RANGE[range] + (cmd & 7);
  const key = insertCode * 24 + copyCode;
  if (range < 2) CMD_IMPLICIT[key] = cmd;
  else CMD_EXPLICIT[key] = cmd;
}

const ASCII_UTF8 = [
  0, 0, 0, 0, 0, 0, 0, 0, 0, 4, 4, 0, 0, 4, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  8, 12, 16, 12, 12, 20, 12, 16, 24, 28, 12, 12, 32, 12, 36, 12, 44, 44, 44, 44, 44, 44, 44, 44, 44, 44, 32, 32, 24, 40, 28, 12,
  12, 48, 52, 52, 52, 48, 52, 52, 52, 48, 52, 52, 52, 52, 52, 48, 52, 52, 52, 52, 52, 48, 52, 52, 52, 52, 52, 24, 12, 28, 12, 12,
  12, 56, 60, 60, 60, 56, 60, 60, 60, 56, 60, 60, 60, 60, 60, 56, 60, 60, 60, 60, 60, 56, 60, 60, 60, 60, 60, 24, 12, 28, 12, 0,
];
const SIGNED_LUT = new Uint8Array(256);
const FIRST_LUT = new Uint8Array(256);
const SECOND_LUT = new Uint8Array(256);
for (let v = 0; v < 256; v++) {
  SIGNED_LUT[v] = !v ? 0 : v < 16 ? 1 : v < 64 ? 2 : v < 128 ? 3 : v < 192 ? 4 : v < 240 ? 5 : v < 255 ? 6 : 7;
  FIRST_LUT[v] = v < 128 ? ASCII_UTF8[v] : (v < 192 ? 0 : 2) | (v & 1);
  SECOND_LUT[v] = v >= 224 ? 2 : v < 33 || v >= 127 ? 0 : v >= 97 && v <= 122 ? 3 : v >= 65 && v <= 90 || v >= 48 && v <= 57 ? 2 : 1;
}
function litContextId(mode, a, b) {
  return mode === 0 ? a & 63 : mode === 1 ? a >> 2 : mode === 3 ? SIGNED_LUT[a] * 8 + SIGNED_LUT[b] : FIRST_LUT[a] | SECOND_LUT[b];
}

const REVERSED_15 = new Uint16Array(32768);
for (let v = 1; v < 32768; v++) REVERSED_15[v] = (REVERSED_15[v >> 1] >> 1) | ((v & 1) << 14);
function floorLog2(v) { return 31 - Math.clz32(v); }

class Bits {
  constructor(bytes) { this.bytes = bytes; this.at = 0; this.word = 0; this.count = 0; }
  peek(n) {
    while (this.count < n && this.at < this.bytes.length) { this.word |= this.bytes[this.at++] << this.count; this.count += 8; }
    return this.word & ((1 << n) - 1);
  }
  read(n) { const v = this.peek(n); if (this.count < n) throw new Error('Truncated'); this.word >>>= n; this.count -= n; return v; }
  drop(n) { this.word >>>= n; this.count -= n; }
  align() { if (this.read(this.count & 7)) throw new Error('Nonzero alignment'); }
  skipBytes(length) { const at = this.at - this.count / 8; this.at = at + length; this.count = 0; this.word = 0; }
}

function buildFastPrefix(lengths, allowSingle = false) {
  const counts = new Uint16Array(16);
  let symbols = 0, lone = -1, space = 32768;
  for (let i = 0; i < lengths.length; i++) if (lengths[i]) { const n = lengths[i]; counts[n]++; symbols++; lone = i; space -= 32768 >> n; }
  if (symbols === 1 && allowSingle) return {read: () => lone};
  if (symbols < 2 || space) throw new Error('Invalid prefix tree');
  const offsets = new Uint16Array(16), sorted = new Uint16Array(symbols);
  for (let n = 1; n < 16; n++) offsets[n] = offsets[n - 1] + counts[n - 1];
  for (let s = 0; s < lengths.length; s++) if (lengths[s]) sorted[offsets[lengths[s]]++] = s;
  const fast = new Int32Array(256), next = new Uint16Array(16);
  let code = 0, index = 0;
  for (let n = 1; n < 16; n++) { code = (code + counts[n - 1]) * 2; next[n] = code; }
  for (let s = 0; s < lengths.length; s++) {
    const n = lengths[s]; if (!n || n > 8) continue;
    const val = REVERSED_15[next[n]++] >> (15 - n);
    for (let fill = val; fill < 256; fill += 1 << n) fast[fill] = (n << 16) | (s + 1);
  }
  let first = 0;
  for (let n = 1; n <= 8; n++) { index += counts[n]; first = (first + counts[n]) * 2; }
  const firstLong = first, indexLong = index;
  return {
    read(bits) {
      const entry = fast[bits.peek(8)];
      if (entry > 0) { bits.drop(entry >>> 16); return (entry & 65535) - 1; }
      const val = REVERSED_15[bits.peek(15)];
      let start = firstLong, at = indexLong;
      for (let n = 9; n < 16; n++) {
        const c = val >> (15 - n), cnt = counts[n];
        if (c - start < cnt) { bits.drop(n); return sorted[at + c - start]; }
        at += cnt; start = (start + cnt) * 2;
      }
      throw new Error('Missing prefix branch');
    },
  };
}

function readPrefix(bits, alphabet) {
  const kind = bits.read(2), lengths = new Uint8Array(alphabet);
  if (kind === 1) {
    const count = bits.read(2) + 1, width = Math.ceil(Math.log2(alphabet)), syms = [];
    for (let i = 0; i < count; i++) syms.push(bits.read(width));
    if (count === 1) return {read: () => syms[0]};
    const sizes = count === 2 ? [1, 1] : count === 3 ? [1, 2, 2] : bits.read(1) ? [1, 2, 3, 3] : [2, 2, 2, 2];
    for (let i = 0; i < count; i++) lengths[syms[i]] = sizes[i];
    return buildFastPrefix(lengths);
  }
  const codes = new Uint8Array(18);
  let space = 32;
  for (let i = kind; i < 18 && space; i++) {
    const low = bits.read(2);
    const n = low === 3 ? (bits.read(1) ? (bits.read(1) ? 5 : 1) : 2) : [0, 4, 3][low];
    codes[CODE_LENGTH_ORDER[i]] = n;
    if (n) space -= 32 >> n;
  }
  const tree = buildFastPrefix(codes, true);
  space = 32768;
  let at = 0, previous = 8, previousCode = -1, repeat = 0;
  while (at < alphabet && space) {
    const v = tree.read(bits);
    let count = 1, length = v;
    if (v >= 16) {
      const width = v === 16 ? 2 : 3;
      const next = (v === previousCode ? 2 ** width * (repeat - 2) : 0) + bits.read(width) + 3;
      count = next - (v === previousCode ? repeat : 0); repeat = next;
      length = v === 16 ? previous : 0;
    } else { repeat = 0; if (v) previous = v; }
    lengths.fill(length, at, at + count); at += count; previousCode = v;
    if (length) space -= count * (32768 >> length);
  }
  return buildFastPrefix(lengths);
}

function count256(bits) {
  if (!bits.read(1)) return 1;
  const n = bits.read(3);
  return n ? 2 ** n + bits.read(n) + 1 : 2;
}

function blockState(bits) {
  const count = count256(bits);
  const typeTree = count > 1 ? readPrefix(bits, count + 2) : null;
  const lengthTree = count > 1 ? readPrefix(bits, 26) : null;
  const length = () => { const s = lengthTree.read(bits); return BLOCK_BASE[s] + bits.read(BLOCK_BITS[s]); };
  let remaining = count > 1 ? length() : 0x7fffffff, current = 0, previous = 1;
  const state = {
    count,
    current: 0,
    next() {
      if (!remaining) {
        const s = typeTree.read(bits);
        const type = s === 0 ? previous : s === 1 ? (current + 1) % count : s - 2;
        previous = current; current = type; state.current = type; remaining = length();
      }
      remaining--;
      return current;
    },
  };
  return state;
}

function readContextMap(bits, size) {
  const count = count256(bits), map = new Uint8Array(size);
  if (count > 1) {
    const runs = bits.read(1) ? bits.read(4) + 1 : 0;
    const tree = readPrefix(bits, count + runs);
    let at = 0;
    while (at < size) {
      const s = tree.read(bits);
      if (s && s <= runs) at += 2 ** s + bits.read(s);
      else map[at++] = s ? s - runs : 0;
    }
    if (bits.read(1)) {
      const values = Uint8Array.from({length: 256}, (_, i) => i);
      for (let i = 0; i < size; i++) { const idx = map[i], val = values[idx]; values.copyWithin(1, 0, idx); values[0] = val; map[i] = val; }
    }
  }
  return {count, map};
}

export function scanBrotliStream(compressed, referenceUnpacked) {
  const bits = new Bits(compressed);
  let windowBits = 16;
  if (bits.read(1)) {
    const v = bits.read(3);
    if (v) windowBits = 17 + v;
    else { const v2 = bits.read(3); windowBits = v2 ? 8 + v2 : 17; }
  }
  const win = 2 ** windowBits - 16;
  const distances = new Int32Array([4, 11, 15, 16]);
  const metaBlocks = [];
  let at = 0, last = false, dictRefs = 0;

  while (!last) {
    last = !!bits.read(1);
    if (last && bits.read(1)) break;
    const nibbles = bits.read(2) + 4;
    if (nibbles === 7) {
      bits.read(1);
      const width = bits.read(2), encoded = bits.read(width * 8);
      bits.align(); bits.skipBytes(width ? encoded + 1 : 0);
      continue;
    }
    const encoded = bits.read(nibbles * 4), mbStart = at, end = at + encoded + 1, mlen = end - mbStart;
    if (!last && bits.read(1)) {
      bits.align(); bits.skipBytes(mlen);
      metaBlocks.push({uncompressed: true, start: mbStart, mlen});
      at = end;
      continue;
    }
    const literals = blockState(bits), lengths = blockState(bits), matches = blockState(bits);
    const postfix = bits.read(2), direct = bits.read(4) * 2 ** postfix;
    const modes = Uint8Array.from({length: literals.count}, () => bits.read(2));
    const literalMap = readContextMap(bits, literals.count * 64);
    const distanceMap = readContextMap(bits, matches.count * 4);
    const literalTrees = Array.from({length: literalMap.count}, () => readPrefix(bits, 256));
    const lengthTrees = Array.from({length: lengths.count}, () => readPrefix(bits, 704));
    const distanceTrees = Array.from({length: distanceMap.count}, () => readPrefix(bits, 16 + direct + 48 * 2 ** postfix));
    const contextTrees = Array.from(literalMap.map, t => literalTrees[t]);

    const byteLitBlock = new Uint8Array(mlen);
    const cmds = [];
    while (at < end) {
      const cmdBlock = lengths.next();
      const command = lengthTrees[cmdBlock].read(bits);
      const range = command >> 6;
      const insertCode = INSERT_RANGE[range] + ((command >> 3) & 7);
      const copyCode = COPY_RANGE[range] + (command & 7);
      const insert = INSERT_BASE[insertCode] + bits.read(INSERT_EXTRA[insertCode]);
      const copy = COPY_BASE[copyCode] + bits.read(COPY_EXTRA[copyCode]);
      for (let n = 0; n < insert; n++) {
        const block = literals.next(), mode = modes[block];
        byteLitBlock[at - mbStart] = block;
        const a = at > 0 ? referenceUnpacked[at - 1] : 0;
        const b = at > 1 ? referenceUnpacked[at - 2] : 0;
        contextTrees[block * 64 + litContextId(mode, a, b)].read(bits);
        at++;
      }
      if (at === end) {
        cmds.push({insertLen: insert, copyLen: 0, distance: 0, isDict: false, cmdBlock, distBlock: matches.current});
        break;
      }
      let code = 0, distance = distances[0], distBlock = matches.current;
      if (command >= 128) {
        distBlock = matches.next();
        code = distanceTrees[distanceMap.map[distBlock * 4 + Math.min(copy - 2, 3)]].read(bits);
        if (code < 4) distance = distances[code];
        else if (code < 16) {
          const pair = code < 10 ? code - 4 : code - 10;
          distance = distances[code < 10 ? 0 : 1] + (pair & 1 ? 1 : -1) * (1 + (pair >> 1));
        } else if (code < 16 + direct) distance = code - 15;
        else {
          const value = code - direct - 16, high = value >> postfix, low = value & ((1 << postfix) - 1);
          const width = 1 + (high >> 1), offset = ((2 + (high & 1)) << width) - 4;
          distance = ((offset + bits.read(width)) << postfix) + low + direct + 1;
        }
      }
      const maximum = Math.min(win, at);
      const isDict = distance > maximum;
      let spanLen = copy;
      if (isDict) {
        dictRefs++;
        spanLen = brotliDictionary(copy, distance - maximum - 1, decodeBrotli).length;
      } else if (code) {
        distances[3] = distances[2]; distances[2] = distances[1]; distances[1] = distances[0]; distances[0] = distance;
      }
      byteLitBlock.fill(literals.current, at - mbStart, at - mbStart + spanLen);
      at += spanLen;
      cmds.push({insertLen: insert, copyLen: spanLen, distance, isDict, cmdBlock, distBlock});
    }
    metaBlocks.push({
      uncompressed: false,
      start: mbStart,
      mlen,
      litBlockCount: literals.count,
      cmdBlockCount: lengths.count,
      distBlockCount: matches.count,
      postfix,
      direct,
      modes,
      literalMap: literalMap.map,
      literalTreeCount: literalMap.count,
      distanceMap: distanceMap.map,
      distanceTreeCount: distanceMap.count,
      byteLitBlock,
      cmds,
    });
  }
  return {windowBits, win, dictRefs, metaBlocks, totalOut: at};
}

class BitWriter {
  constructor(initialCapacity = 65536) { this.buf = new Uint8Array(initialCapacity); this.bytePos = 0; this.bitPos = 0; }
  ensure(extraBytes) {
    if (this.bytePos + extraBytes + 8 <= this.buf.length) return;
    let nextLen = this.buf.length * 2;
    while (nextLen < this.bytePos + extraBytes + 8) nextLen *= 2;
    const next = new Uint8Array(nextLen); next.set(this.buf); this.buf = next;
  }
  writeBits(value, count) {
    if (count === 0) return;
    this.ensure((count >> 3) + 2);
    let v = value >>> 0, rem = count;
    while (rem > 0) {
      const space = 8 - this.bitPos, take = rem < space ? rem : space;
      this.buf[this.bytePos] |= (v & ((1 << take) - 1)) << this.bitPos;
      v >>>= take; rem -= take; this.bitPos += take;
      if (this.bitPos === 8) { this.bitPos = 0; this.bytePos++; }
    }
  }
  alignZero() { if (this.bitPos > 0) { this.bitPos = 0; this.bytePos++; } }
  writeBytes(bytes) { this.alignZero(); this.ensure(bytes.length); this.buf.set(bytes, this.bytePos); this.bytePos += bytes.length; }
  finish() { if (this.bitPos > 0) { this.bytePos++; this.bitPos = 0; } return this.buf.subarray(0, this.bytePos); }
}

function writeCount256(bw, count) {
  if (count <= 1) { bw.writeBits(0, 1); return; }
  bw.writeBits(1, 1);
  if (count === 2) { bw.writeBits(0, 3); return; }
  const n = floorLog2(count - 1);
  bw.writeBits(n, 3);
  bw.writeBits(count - 1 - (1 << n), n);
}

const HUFF_WEIGHTS = new Float64Array(2048);
const HUFF_PARENTS = new Int32Array(2048);
function limitedHuffmanLengths(freqs, alphabetSize, limit) {
  const lengths = new Uint8Array(alphabetSize);
  const used = [];
  for (let i = 0; i < alphabetSize; i++) if (freqs[i] > 0) used.push(i);
  const count = used.length;
  if (count === 0) return {used: [0], lengths};
  if (count === 1) return {used, lengths};
  const nodes = count * 2 - 1;
  for (let floor = 1; ; floor *= 2) {
    const sorted = used.slice().sort((a, b) => Math.max(freqs[a], floor) - Math.max(freqs[b], floor) || a - b);
    for (let i = 0; i < count; i++) HUFF_WEIGHTS[i] = Math.max(freqs[sorted[i]], floor);
    let li = 0, ii = count, deepest = 0;
    for (let next = count; next < nodes; next++) {
      const a = li < count && (ii >= next || HUFF_WEIGHTS[li] <= HUFF_WEIGHTS[ii]) ? li++ : ii++;
      const b = li < count && (ii >= next || HUFF_WEIGHTS[li] <= HUFF_WEIGHTS[ii]) ? li++ : ii++;
      HUFF_WEIGHTS[next] = HUFF_WEIGHTS[a] + HUFF_WEIGHTS[b];
      HUFF_PARENTS[a] = next;
      HUFF_PARENTS[b] = next;
    }
    HUFF_PARENTS[nodes - 1] = 0;
    for (let i = nodes - 2; i >= count; i--) HUFF_PARENTS[i] = HUFF_PARENTS[HUFF_PARENTS[i]] + 1;
    for (let i = 0; i < count; i++) deepest = Math.max(deepest, (lengths[sorted[i]] = HUFF_PARENTS[HUFF_PARENTS[i]] + 1));
    if (deepest <= limit) return {used, lengths};
  }
}

function buildCanonicalCodes(lengths, alphabetSize) {
  let maxLen = 0;
  for (let s = 0; s < alphabetSize; s++) if (lengths[s] > maxLen) maxLen = lengths[s];
  const codes = new Uint16Array(alphabetSize);
  if (!maxLen) return codes;
  const counts = new Int32Array(maxLen + 1);
  for (let s = 0; s < alphabetSize; s++) if (lengths[s]) counts[lengths[s]]++;
  const nextCode = new Int32Array(maxLen + 1);
  let code = 0;
  for (let bits = 1; bits <= maxLen; bits++) { code = (code + counts[bits - 1]) << 1; nextCode[bits] = code; }
  for (let s = 0; s < alphabetSize; s++) {
    const n = lengths[s]; if (!n) continue;
    codes[s] = REVERSED_15[nextCode[n]++] >> (15 - n);
  }
  return codes;
}

function writePrefixTree(bw, freqs, alphabetSize) {
  const {used, lengths} = limitedHuffmanLengths(freqs, alphabetSize, 15);
  const width = Math.ceil(Math.log2(alphabetSize));
  if (used.length <= 4) {
    if (used.length === 1) {
      bw.writeBits(1, 2); bw.writeBits(0, 2); bw.writeBits(used[0], width);
      return {lengths: new Uint8Array(alphabetSize), codes: new Uint16Array(alphabetSize)};
    }
    const order = used.slice().sort((a, b) => freqs[b] - freqs[a] || a - b);
    const treeSel = order.length === 4 && freqs[order[0]] > freqs[order[2]] + freqs[order[3]] ? 1 : 0;
    const depths = order.length === 2 ? [1, 1] : order.length === 3 ? [1, 2, 2] : treeSel ? [1, 2, 3, 3] : [2, 2, 2, 2];
    const sLengths = new Uint8Array(alphabetSize);
    for (let i = 0; i < order.length; i++) sLengths[order[i]] = depths[i];
    order.sort((a, b) => sLengths[a] - sLengths[b] || a - b);
    bw.writeBits(1, 2);
    bw.writeBits(order.length - 1, 2);
    for (const s of order) bw.writeBits(s, width);
    if (order.length === 4) bw.writeBits(treeSel, 1);
    return {lengths: sLengths, codes: buildCanonicalCodes(sLengths, alphabetSize)};
  }

  let last = alphabetSize - 1;
  while (last > 0 && !lengths[last]) last--;
  const tokens = [], extras = [], clFreqs = new Int32Array(18);
  let previous = 8;
  for (let i = 0; i <= last;) {
    const value = lengths[i];
    let j = i + 1;
    while (j <= last && lengths[j] === value) j++;
    let repeats = j - i;
    if (value && value !== previous) {
      tokens.push(value); extras.push(0); clFreqs[value]++;
      repeats--; previous = value;
    }
    if (repeats < 3) {
      for (let k = 0; k < repeats; k++) { tokens.push(value); extras.push(0); }
      clFreqs[value] += repeats;
    } else {
      const sym = value ? 16 : 17, mask = value ? 3 : 7, shift = value ? 2 : 3;
      const digits = [];
      for (let c = repeats - 3; ; c--) {
        digits.push(c & mask);
        c >>= shift;
        if (!c) break;
      }
      for (let d = digits.length - 1; d >= 0; d--) { tokens.push(sym); extras.push(digits[d]); }
      clFreqs[sym] += digits.length;
    }
    i = j;
  }

  const clUsed = [];
  for (let i = 0; i < 18; i++) if (clFreqs[i] > 0) clUsed.push(i);
  if (clUsed.length === 1) {
    const only = clUsed[0], other = only === 0 ? 1 : 0;
    clFreqs[other] = clFreqs[only];
  }
  const clLengths = limitedHuffmanLengths(clFreqs, 18, 5).lengths;
  const clCodes = buildCanonicalCodes(clLengths, 18);
  let clCount = 18;
  while (clCount > 0 && !clLengths[CODE_LENGTH_ORDER[clCount - 1]]) clCount--;
  let skip = 0;
  if (!clLengths[CODE_LENGTH_ORDER[0]] && !clLengths[CODE_LENGTH_ORDER[1]]) {
    skip = !clLengths[CODE_LENGTH_ORDER[2]] ? 3 : 2;
  }
  bw.writeBits(skip, 2);
  for (let i = skip; i < clCount; i++) {
    const v = clLengths[CODE_LENGTH_ORDER[i]];
    bw.writeBits(CLCL_CODE[v], CLCL_BITS[v]);
  }
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    bw.writeBits(clCodes[t], clLengths[t]);
    if (t >= 16) bw.writeBits(extras[i], t === 16 ? 2 : 3);
  }
  return {lengths, codes: buildCanonicalCodes(lengths, alphabetSize)};
}

function findBlockLenCode(len) {
  for (let i = 25; i >= 0; i--) if (len >= BLOCK_BASE[i]) return {sym: i, extra: len - BLOCK_BASE[i], extraBits: BLOCK_BITS[i]};
  return {sym: 0, extra: 0, extraBits: 2};
}

function prepareBlockSwitch(rawSeq, rawBlockCount) {
  const remap = new Int32Array(rawBlockCount).fill(-1);
  if (rawSeq.length === 0) { remap[0] = 0; return {count: 1, remap, order: [0], switches: []}; }
  const runs = [];
  let curRaw = rawSeq[0], curLen = 1;
  for (let i = 1; i < rawSeq.length; i++) {
    if (rawSeq[i] === curRaw) curLen++;
    else { runs.push({raw: curRaw, len: curLen}); curRaw = rawSeq[i]; curLen = 1; }
  }
  runs.push({raw: curRaw, len: curLen});

  const order = [];
  for (const r of runs) {
    if (remap[r.raw] === -1) { remap[r.raw] = order.length; order.push(r.raw); }
    r.type = remap[r.raw];
  }
  const count = order.length;
  if (count <= 1) return {count: 1, remap, order, switches: []};

  const typeFreqs = new Int32Array(count + 2), lenFreqs = new Int32Array(26);
  const firstLen = findBlockLenCode(runs[0].len);
  lenFreqs[firstLen.sym]++;
  const switches = [];
  let current = 0, previous = 1, eventAt = runs[0].len;
  for (let i = 1; i < runs.length; i++) {
    const type = runs[i].type;
    const typeSym = type === previous ? 0 : type === (current + 1) % count ? 1 : type + 2;
    const lenEnc = findBlockLenCode(runs[i].len);
    typeFreqs[typeSym]++; lenFreqs[lenEnc.sym]++;
    switches.push({eventAt, typeSym, lenEnc});
    previous = current; current = type; eventAt += runs[i].len;
  }
  return {count, remap, order, firstLen, typeFreqs, lenFreqs, switches};
}

function writeBlockSwitchHeader(bw, plan) {
  writeCount256(bw, plan.count);
  if (plan.count <= 1) return null;
  const typeTree = writePrefixTree(bw, plan.typeFreqs, plan.count + 2);
  const lenTree = writePrefixTree(bw, plan.lenFreqs, 26);
  bw.writeBits(lenTree.codes[plan.firstLen.sym], lenTree.lengths[plan.firstLen.sym]);
  if (plan.firstLen.extraBits > 0) bw.writeBits(plan.firstLen.extra, plan.firstLen.extraBits);
  return {typeTree, lenTree, switches: plan.switches, switchIdx: 0};
}

function emitSwitchIfDue(bw, emitter, eventIndex) {
  if (!emitter || emitter.switchIdx >= emitter.switches.length) return;
  const sw = emitter.switches[emitter.switchIdx];
  if (sw.eventAt !== eventIndex) return;
  emitter.switchIdx++;
  bw.writeBits(emitter.typeTree.codes[sw.typeSym], emitter.typeTree.lengths[sw.typeSym]);
  bw.writeBits(emitter.lenTree.codes[sw.lenEnc.sym], emitter.lenTree.lengths[sw.lenEnc.sym]);
  if (sw.lenEnc.extraBits > 0) bw.writeBits(sw.lenEnc.extra, sw.lenEnc.extraBits);
}

function writeContextMap(bw, map, treeCount) {
  writeCount256(bw, treeCount);
  if (treeCount <= 1) return;
  const values = Array.from({length: treeCount}, (_, i) => i);
  const mtf = new Uint8Array(map.length);
  for (let i = 0; i < map.length; i++) {
    const v = map[i], idx = values.indexOf(v);
    mtf[i] = idx;
    if (idx > 0) { values.splice(idx, 1); values.unshift(v); }
  }
  let maxCode = 0;
  const seq = [];
  for (let i = 0; i < mtf.length;) {
    if (mtf[i] !== 0) { seq.push({sym: mtf[i], extra: 0, extraBits: 0, nonZero: true}); i++; continue; }
    let run = 0;
    while (i + run < mtf.length && mtf[i + run] === 0) run++;
    i += run;
    while (run >= 2) {
      const c = Math.min(16, floorLog2(run)), rem = run - (1 << c);
      if (rem < (1 << c)) { if (c > maxCode) maxCode = c; seq.push({sym: c, extra: rem, extraBits: c, nonZero: false}); run = 0; }
      else { maxCode = 16; seq.push({sym: 16, extra: 65535, extraBits: 16, nonZero: false}); run -= 131071; }
    }
    if (run === 1) seq.push({sym: 0, extra: 0, extraBits: 0, nonZero: false});
  }
  if (maxCode > 0) { bw.writeBits(1, 1); bw.writeBits(maxCode - 1, 4); }
  else bw.writeBits(0, 1);
  const alpha = treeCount + maxCode, rleFreqs = new Int32Array(alpha);
  for (const item of seq) rleFreqs[item.nonZero ? item.sym + maxCode : item.sym]++;
  const rleTree = writePrefixTree(bw, rleFreqs, alpha);
  for (const item of seq) {
    const s = item.nonZero ? item.sym + maxCode : item.sym;
    bw.writeBits(rleTree.codes[s], rleTree.lengths[s]);
    if (item.extraBits > 0) bw.writeBits(item.extra, item.extraBits);
  }
  bw.writeBits(1, 1);
}

function findInsertCode(insertLen) {
  for (let i = 23; i >= 0; i--) if (insertLen >= INSERT_BASE[i]) return {code: i, extra: insertLen - INSERT_BASE[i], extraBits: INSERT_EXTRA[i]};
  return {code: 0, extra: 0, extraBits: 0};
}
function findCopyCode(copyLen) {
  for (let i = 23; i >= 0; i--) if (copyLen >= COPY_BASE[i]) return {code: i, extra: copyLen - COPY_BASE[i], extraBits: COPY_EXTRA[i]};
  return {code: 0, extra: 0, extraBits: 0};
}

function encodeDistance(distance, ring, postfix, direct) {
  if (distance === ring[0]) return {sym: 0, extra: 0, extraBits: 0};
  if (distance === ring[1]) return {sym: 1, extra: 0, extraBits: 0};
  if (distance === ring[2]) return {sym: 2, extra: 0, extraBits: 0};
  if (distance === ring[3]) return {sym: 3, extra: 0, extraBits: 0};
  for (let d = 1; d <= 3; d++) {
    if (distance === ring[0] - d) return {sym: 4 + (d - 1) * 2, extra: 0, extraBits: 0};
    if (distance === ring[0] + d) return {sym: 5 + (d - 1) * 2, extra: 0, extraBits: 0};
  }
  for (let d = 1; d <= 3; d++) {
    if (distance === ring[1] - d) return {sym: 10 + (d - 1) * 2, extra: 0, extraBits: 0};
    if (distance === ring[1] + d) return {sym: 11 + (d - 1) * 2, extra: 0, extraBits: 0};
  }
  if (distance <= direct) return {sym: 15 + distance, extra: 0, extraBits: 0};
  const u = distance - direct - 1;
  const low = u & ((1 << postfix) - 1);
  const v = (u >>> postfix) + 4;
  const width = floorLog2(v) - 1;
  const highBit = (v >>> width) & 1;
  const sym = 16 + direct + (((((width - 1) << 1) | highBit) << postfix) | low);
  const extra = v - ((2 + highBit) << width);
  return {sym, extra, extraBits: width};
}

export function encodeBrotliNoDict(input, options = {}) {
  const bytes = input instanceof Uint8Array ? input : Uint8Array.from(input);
  const quality = options.quality ?? 11;
  const lgwin = options.lgwin ?? 22;
  const mode = options.mode ?? zlib.constants.BROTLI_MODE_TEXT;
  const rawCompressed = new Uint8Array(
    zlib.brotliCompressSync(bytes, {
      params: {
        [zlib.constants.BROTLI_PARAM_QUALITY]: quality,
        [zlib.constants.BROTLI_PARAM_MODE]: mode,
        [zlib.constants.BROTLI_PARAM_LGWIN]: lgwin,
      },
    })
  );

  const scanned = scanBrotliStream(rawCompressed, bytes);
  if (scanned.dictRefs === 0) {
    const check = decodeBrotli(rawCompressed, bytes.length, {dictionary: false});
    if (!Buffer.from(check).equals(Buffer.from(bytes))) throw new Error('Direct mismatch');
    return rawCompressed;
  }

  const win = scanned.win;
  const heads4 = new Int32Array(65536).fill(-1);
  const prev4 = new Int32Array(bytes.length).fill(-1);
  const heads3 = new Int32Array(32768).fill(-1);
  let hashedUntil = 0;
  const hash4 = at => Math.imul(bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16) | (bytes[at + 3] << 24), 0x1e35a7bd) >>> 16;
  const hash3 = at => Math.imul(bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16), 0x1e35a7bd) >>> 17;
  const advanceHash = to => {
    const stop4 = Math.min(to, bytes.length - 3);
    const stop3 = Math.min(to, bytes.length - 2);
    for (let p = hashedUntil; p < stop4; p++) {
      const h4 = hash4(p); prev4[p] = heads4[h4]; heads4[h4] = p;
      heads3[hash3(p)] = p;
    }
    for (let p = Math.max(hashedUntil, stop4); p < stop3; p++) heads3[hash3(p)] = p;
    if (to > hashedUntil) hashedUntil = to;
  };

  const findWindowMatch = (at, limitEnd) => {
    const avail = limitEnd - at;
    if (avail < 3 || at === 0) return null;
    const oldest = Math.max(0, at - win);
    let bestLen = 0, bestDist = 0, bestScore = 4;
    if (avail >= 4 && at + 3 < bytes.length) {
      let probe = heads4[hash4(at)], steps = 256;
      while (probe >= oldest && steps-- > 0) {
        if (bytes[probe] === bytes[at] && bytes[probe + 1] === bytes[at + 1] && bytes[probe + 2] === bytes[at + 2] && bytes[probe + 3] === bytes[at + 3]) {
          let len = 4;
          while (len < avail && bytes[probe + len] === bytes[at + len]) len++;
          const dist = at - probe;
          const score = len * 7 - floorLog2(dist + 3);
          if (score > bestScore) {
            bestScore = score; bestLen = len; bestDist = dist;
            if (len === avail) break;
          }
        }
        probe = prev4[probe];
      }
    }
    if (bestLen < 4 && avail >= 3 && at + 2 < bytes.length) {
      const p3 = heads3[hash3(at)];
      if (p3 >= oldest && at - p3 <= 4096 && bytes[p3] === bytes[at] && bytes[p3 + 1] === bytes[at + 1] && bytes[p3 + 2] === bytes[at + 2]) {
        const dist = at - p3, score = 21 - floorLog2(dist + 3);
        if (score > bestScore) { bestLen = 3; bestDist = dist; bestScore = score; }
      }
    }
    return bestLen > 0 ? {len: bestLen, dist: bestDist} : null;
  };

  const bw = new BitWriter(Math.max(4096, rawCompressed.length + 8192));
  const wb = scanned.windowBits;
  if (wb === 16) bw.writeBits(0, 1);
  else if (wb === 17) { bw.writeBits(1, 1); bw.writeBits(0, 3); bw.writeBits(0, 3); }
  else if (wb >= 18) { bw.writeBits(1, 1); bw.writeBits(wb - 17, 3); }
  else { bw.writeBits(1, 1); bw.writeBits(0, 3); bw.writeBits(wb - 8, 3); }

  const ring = [4, 11, 15, 16];
  for (let mbi = 0; mbi < scanned.metaBlocks.length; mbi++) {
    const mb = scanned.metaBlocks[mbi];
    const mlen = mb.mlen;
    const isLast = mbi === scanned.metaBlocks.length - 1 && !mb.uncompressed;
    bw.writeBits(isLast ? 1 : 0, 1);
    if (isLast) bw.writeBits(0, 1);
    if (mlen <= 65536) { bw.writeBits(0, 2); bw.writeBits(mlen - 1, 16); }
    else if (mlen <= 1048576) { bw.writeBits(1, 2); bw.writeBits(mlen - 1, 20); }
    else { bw.writeBits(2, 2); bw.writeBits(mlen - 1, 24); }

    if (mb.uncompressed) {
      bw.writeBits(1, 1);
      bw.writeBytes(bytes.subarray(mb.start, mb.start + mlen));
      advanceHash(mb.start + mlen);
      continue;
    }
    if (!isLast) bw.writeBits(0, 1);

    const resolved = [];
    let cursor = mb.start, pendingStart = mb.start, pendingLit = 0, lastCmdBlock = 0;
    for (const cmd of mb.cmds) {
      lastCmdBlock = cmd.cmdBlock;
      if (cmd.insertLen > 0) {
        advanceHash(cursor + cmd.insertLen);
        pendingLit += cmd.insertLen;
        cursor += cmd.insertLen;
      }
      if (cmd.copyLen === 0) continue;
      if (!cmd.isDict) {
        resolved.push({litStart: pendingStart, litLen: pendingLit, copyLen: cmd.copyLen, distance: cmd.distance, cmdBlock: cmd.cmdBlock, distBlock: cmd.distBlock});
        advanceHash(cursor + cmd.copyLen);
        cursor += cmd.copyLen; pendingStart = cursor; pendingLit = 0;
      } else {
        const spanEnd = cursor + cmd.copyLen;
        while (cursor < spanEnd) {
          advanceHash(cursor);
          const m = findWindowMatch(cursor, spanEnd);
          if (m) {
            resolved.push({litStart: pendingStart, litLen: pendingLit, copyLen: m.len, distance: m.dist, cmdBlock: cmd.cmdBlock, distBlock: cmd.distBlock});
            advanceHash(cursor + m.len);
            cursor += m.len; pendingStart = cursor; pendingLit = 0;
          } else {
            advanceHash(cursor + 1);
            pendingLit++; cursor++;
          }
        }
      }
    }
    if (pendingLit > 0 || resolved.length === 0) {
      resolved.push({litStart: pendingStart, litLen: pendingLit, copyLen: 0, distance: 0, cmdBlock: lastCmdBlock, distBlock: 0});
    }

    const rawLitSeq = [], rawCmdSeq = [], rawDistSeq = [], preparedCmds = [];
    for (let idx = 0; idx < resolved.length; idx++) {
      const cmd = resolved[idx];
      const isEnd = idx === resolved.length - 1 && cmd.copyLen === 0;
      const ins = findInsertCode(cmd.litLen);
      const cpy = isEnd ? {code: 2, extra: 0, extraBits: 0} : findCopyCode(cmd.copyLen);
      const key = ins.code * 24 + cpy.code;
      let cmdSym, distEnc = null;
      if (isEnd) cmdSym = CMD_IMPLICIT[key] >= 0 ? CMD_IMPLICIT[key] : CMD_EXPLICIT[key];
      else if (cmd.distance === ring[0] && CMD_IMPLICIT[key] >= 0) cmdSym = CMD_IMPLICIT[key];
      else {
        cmdSym = CMD_EXPLICIT[key];
        distEnc = encodeDistance(cmd.distance, ring, mb.postfix, mb.direct);
        rawDistSeq.push(cmd.distBlock);
        if (distEnc.sym !== 0) { ring[3] = ring[2]; ring[2] = ring[1]; ring[1] = ring[0]; ring[0] = cmd.distance; }
      }
      rawCmdSeq.push(cmd.cmdBlock);
      for (let p = cmd.litStart, stop = cmd.litStart + cmd.litLen; p < stop; p++) rawLitSeq.push(mb.byteLitBlock[p - mb.start]);
      preparedCmds.push({cmdSym, insExtra: ins.extra, insExtraBits: ins.extraBits, cpyExtra: cpy.extra, cpyExtraBits: cpy.extraBits, litStart: cmd.litStart, litLen: cmd.litLen, distEnc});
    }

    const litPlan = prepareBlockSwitch(rawLitSeq, mb.litBlockCount);
    const cmdPlan = prepareBlockSwitch(rawCmdSeq, mb.cmdBlockCount);
    const distPlan = prepareBlockSwitch(rawDistSeq, mb.distBlockCount);

    const newModes = Uint8Array.from(litPlan.order, rawB => mb.modes[rawB]);
    const uncompactedLitMap = new Uint8Array(litPlan.count * 64);
    for (let cb = 0; cb < litPlan.count; cb++) uncompactedLitMap.set(mb.literalMap.subarray(litPlan.order[cb] * 64, litPlan.order[cb] * 64 + 64), cb * 64);
    const uncompactedDistMap = new Uint8Array(distPlan.count * 4);
    for (let cb = 0; cb < distPlan.count; cb++) uncompactedDistMap.set(mb.distanceMap.subarray(distPlan.order[cb] * 4, distPlan.order[cb] * 4 + 4), cb * 4);

    const distAlpha = 16 + mb.direct + (48 << mb.postfix);
    const rawLitTreeFreqs = Array.from({length: mb.literalTreeCount}, () => new Int32Array(256));
    const cmdTreeFreqs = Array.from({length: cmdPlan.count}, () => new Int32Array(704));
    const rawDistTreeFreqs = Array.from({length: mb.distanceTreeCount}, () => new Int32Array(distAlpha));

    let litIdx = 0, distIdx = 0;
    for (let idx = 0; idx < preparedCmds.length; idx++) {
      const pc = preparedCmds[idx];
      cmdTreeFreqs[cmdPlan.remap[rawCmdSeq[idx]]][pc.cmdSym]++;
      for (let p = pc.litStart, stop = pc.litStart + pc.litLen; p < stop; p++) {
        const cbLit = litPlan.remap[rawLitSeq[litIdx++]];
        const a = p > 0 ? bytes[p - 1] : 0, b = p > 1 ? bytes[p - 2] : 0;
        rawLitTreeFreqs[uncompactedLitMap[cbLit * 64 + litContextId(newModes[cbLit], a, b)]][bytes[p]]++;
      }
      if (pc.distEnc) {
        const cbDist = distPlan.remap[rawDistSeq[distIdx++]];
        rawDistTreeFreqs[uncompactedDistMap[cbDist * 4 + Math.min(resolved[idx].copyLen - 2, 3)]][pc.distEnc.sym]++;
      }
    }

    const compactTrees = (mapArr, rawFreqs, alpha) => {
      const remapTree = new Int32Array(rawFreqs.length).fill(-1);
      const keptFreqs = [];
      for (let i = 0; i < mapArr.length; i++) {
        const t = mapArr[i];
        if (remapTree[t] === -1 && rawFreqs[t].some(v => v > 0)) {
          remapTree[t] = keptFreqs.length;
          keptFreqs.push(rawFreqs[t]);
        }
      }
      if (keptFreqs.length === 0) { const dummy = new Int32Array(alpha); dummy[0] = 1; keptFreqs.push(dummy); }
      const newMap = new Uint8Array(mapArr.length);
      for (let i = 0; i < mapArr.length; i++) { const rt = remapTree[mapArr[i]]; newMap[i] = rt >= 0 ? rt : 0; }
      return {map: newMap, freqs: keptFreqs};
    };

    const litCompact = compactTrees(uncompactedLitMap, rawLitTreeFreqs, 256);
    const distCompact = compactTrees(uncompactedDistMap, rawDistTreeFreqs, distAlpha);

    const litSw = writeBlockSwitchHeader(bw, litPlan);
    const cmdSw = writeBlockSwitchHeader(bw, cmdPlan);
    const distSw = writeBlockSwitchHeader(bw, distPlan);
    bw.writeBits(mb.postfix, 2);
    bw.writeBits(mb.direct >> mb.postfix, 4);
    for (let cb = 0; cb < litPlan.count; cb++) bw.writeBits(newModes[cb], 2);
    writeContextMap(bw, litCompact.map, litCompact.freqs.length);
    writeContextMap(bw, distCompact.map, distCompact.freqs.length);

    const litTrees = litCompact.freqs.map(f => writePrefixTree(bw, f, 256));
    const cmdTrees = cmdTreeFreqs.map(f => writePrefixTree(bw, f, 704));
    const distTrees = distCompact.freqs.map(f => writePrefixTree(bw, f, distAlpha));

    let emitLitIdx = 0, emitDistIdx = 0;
    for (let idx = 0; idx < preparedCmds.length; idx++) {
      emitSwitchIfDue(bw, cmdSw, idx);
      const pc = preparedCmds[idx];
      const ct = cmdTrees[cmdPlan.remap[rawCmdSeq[idx]]];
      bw.writeBits(ct.codes[pc.cmdSym], ct.lengths[pc.cmdSym]);
      if (pc.insExtraBits > 0) bw.writeBits(pc.insExtra, pc.insExtraBits);
      if (pc.cpyExtraBits > 0) bw.writeBits(pc.cpyExtra, pc.cpyExtraBits);
      for (let p = pc.litStart, stop = pc.litStart + pc.litLen; p < stop; p++) {
        emitSwitchIfDue(bw, litSw, emitLitIdx);
        const cbLit = litPlan.remap[rawLitSeq[emitLitIdx++]];
        const a = p > 0 ? bytes[p - 1] : 0, b = p > 1 ? bytes[p - 2] : 0;
        const lt = litTrees[litCompact.map[cbLit * 64 + litContextId(newModes[cbLit], a, b)]];
        const bVal = bytes[p];
        bw.writeBits(lt.codes[bVal], lt.lengths[bVal]);
      }
      if (pc.distEnc) {
        emitSwitchIfDue(bw, distSw, emitDistIdx);
        const cbDist = distPlan.remap[rawDistSeq[emitDistIdx++]];
        const dt = distTrees[distCompact.map[cbDist * 4 + Math.min(resolved[idx].copyLen - 2, 3)]];
        bw.writeBits(dt.codes[pc.distEnc.sym], dt.lengths[pc.distEnc.sym]);
        if (pc.distEnc.extraBits > 0) bw.writeBits(pc.distEnc.extra, pc.distEnc.extraBits);
      }
    }
  }
  if (scanned.metaBlocks.length === 0 || scanned.metaBlocks[scanned.metaBlocks.length - 1].uncompressed) {
    bw.writeBits(1, 1); bw.writeBits(1, 1);
  }
  const out = Uint8Array.from(bw.finish());
  const d1 = decodeBrotli(out, bytes.length, {dictionary: false});
  if (!Buffer.from(d1).equals(Buffer.from(bytes))) throw new Error('decodeBrotli mismatch');
  const d2 = zlib.brotliDecompressSync(out);
  if (!d2.equals(Buffer.from(bytes))) throw new Error('zlib mismatch');
  return out;
}

export function countBrotliDictionaryRefs(compressed, referenceUnpacked) {
  return scanBrotliStream(compressed, referenceUnpacked).dictRefs;
}

// SPDX-License-Identifier: MIT
export function textRoot(text) {
  return textRootParts([text]);
}
export function textRootParts(parts) {
  let fnv = 0x811c9dc5, a = 1, b = 0, length = 0;
  for (const text of parts) {
    length += text.length;
    for (let i = 0; i < text.length;) {
      const end = Math.min(text.length, i + 4096);
      for (; i < end; i++) { const c = text.charCodeAt(i); fnv = Math.imul(fnv ^ c, 16777619); a += c; b += a; }
      a %= 65521; b %= 65521;
    }
  }
  return length + ':' + (fnv >>> 0).toString(36) + ':' + (((b << 16) | a) >>> 0).toString(36);
}
export function rootAfter(root, row) {
  return textRoot(String(root || '') + ':' + row.pos + ':' + textRoot(row.removed) + ':' + textRoot(row.inserted));
}
const K = new Uint32Array([
  0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
  0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
  0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
  0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
  0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
  0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
  0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
  0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2,
]);
const rotate = (x, n) => (x >>> n) | (x << (32 - n));
const W = new Uint32Array(64), PAD = new Uint8Array(64), PAD_VIEW = new DataView(PAD.buffer), ENCODED = new Uint8Array(65536);
const FREE_H = [new Uint32Array(8), new Uint32Array(8), new Uint32Array(8), new Uint32Array(8)];
const FREE_BLOCKS = [new Uint8Array(64), new Uint8Array(64), new Uint8Array(64), new Uint8Array(64)];
const sharedEncoder = new TextEncoder();
const hex32 = x => (x >>> 0).toString(16).padStart(8, '0');

function compressBlock(h, input, offset) {
  const w = W, kTable = K;
  for (let i = 0; i < 16; i++) {
    const at = offset + i * 4;
    w[i] = (input[at] << 24) | (input[at + 1] << 16) | (input[at + 2] << 8) | input[at + 3];
  }
  for (let i = 16; i < 64; i++) {
    const x = w[i - 15], y = w[i - 2];
    w[i] = (w[i - 16] + (rotate(x, 7) ^ rotate(x, 18) ^ (x >>> 3)) + w[i - 7] + (rotate(y, 17) ^ rotate(y, 19) ^ (y >>> 10))) | 0;
  }
  let a = h[0] | 0, b = h[1] | 0, c = h[2] | 0, d = h[3] | 0, e = h[4] | 0, f = h[5] | 0, g = h[6] | 0, k = h[7] | 0;
  for (let i = 0; i < 64; i++) {
    const t1 = (k + (rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25)) + ((e & f) ^ (~e & g)) + kTable[i] + w[i]) | 0;
    const t2 = ((rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
    k = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
  }
  h[0] = (h[0] + a) | 0; h[1] = (h[1] + b) | 0; h[2] = (h[2] + c) | 0; h[3] = (h[3] + d) | 0;
  h[4] = (h[4] + e) | 0; h[5] = (h[5] + f) | 0; h[6] = (h[6] + g) | 0; h[7] = (h[7] + k) | 0;
}

function initH(h) {
  h[0] = 0x6a09e667; h[1] = 0xbb67ae85; h[2] = 0x3c6ef372; h[3] = 0xa54ff53a;
  h[4] = 0x510e527f; h[5] = 0x9b05688c; h[6] = 0x1f83d9ab; h[7] = 0x5be0cd19;
  return h;
}

function createByteState() {
  let h = null, block = null, used = 0, bytes = 0, finished = false;
  const feed = (input, size) => {
    h ||= initH(FREE_H.pop() || new Uint32Array(8));
    bytes += size;
    let at = 0;
    if (used) {
      const take = Math.min(64 - used, size);
      for (let i = 0; i < take; i++) block[used + i] = input[i];
      used += take; at = take;
      if (used === 64) { compressBlock(h, block, 0); used = 0; }
    }
    for (; at + 64 <= size; at += 64) compressBlock(h, input, at);
    if (at < size) {
      block ||= FREE_BLOCKS.pop() || new Uint8Array(64);
      const rem = size - at;
      for (let i = 0; i < rem; i++) block[i] = input[at + i];
      used = rem;
    }
  };
  return {
    feed,
    update(input) {
      if (finished || !(input instanceof Uint8Array)) throw new TypeError('SHA-256 needs bytes before finish');
      if (!Number.isSafeInteger(bytes + input.length)) throw new Error('SHA-256 input length is not exact');
      feed(input, input.length);
    },
    finish() {
      if (finished) throw new Error('SHA-256 is already finished');
      finished = true;
      h ||= initH(FREE_H.pop() || new Uint32Array(8));
      for (let i = 0; i < used; i++) PAD[i] = block[i];
      if (block) {
        if (FREE_BLOCKS.length < 4) FREE_BLOCKS.push(block);
        block = null;
      }
      PAD[used++] = 0x80;
      PAD.fill(0, used);
      if (used > 56) { compressBlock(h, PAD, 0); PAD.fill(0); }
      PAD_VIEW.setUint32(56, Math.floor(bytes / 0x20000000));
      PAD_VIEW.setUint32(60, (bytes * 8) >>> 0);
      compressBlock(h, PAD, 0);
      const out = hex32(h[0]) + hex32(h[1]) + hex32(h[2]) + hex32(h[3]) + hex32(h[4]) + hex32(h[5]) + hex32(h[6]) + hex32(h[7]);
      if (FREE_H.length < 4) FREE_H.push(h);
      h = null;
      return out;
    },
    get bytes() { return bytes; },
    get finished() { return finished; },
  };
}

export function sha256State() {
  const state = createByteState();
  return {
    update(input) { state.update(input); },
    finish() { return state.finish(); },
    get bytes() { return state.bytes; },
  };
}

export function createSHA256() {
  const state = createByteState();
  let high = '', finished = false;
  const write = text => {
    for (let at = 0; at < text.length;) {
      let end = Math.min(text.length, at + 32768);
      if (end < text.length && (text.charCodeAt(end - 1) & 0xfc00) === 0xd800 && (text.charCodeAt(end) & 0xfc00) === 0xdc00) end--;
      const part = sharedEncoder.encodeInto(text.slice(at, end), ENCODED);
      if (!Number.isSafeInteger(state.bytes + part.written)) throw new Error('SHA-256 input length is not exact');
      state.feed(ENCODED, part.written); at += part.read;
    }
  };
  return {
    update(value) {
      if (finished) throw new Error('SHA-256 is finished');
      let text = high + String(value === undefined ? '' : value); high = '';
      if (text.length && (text.charCodeAt(text.length - 1) & 0xfc00) === 0xd800) { high = text.slice(-1); text = text.slice(0, -1); }
      write(text); return this;
    },
    digest() {
      if (finished) throw new Error('SHA-256 is finished');
      if (high) { write(high); high = ''; }
      finished = true;
      return state.finish();
    },
    get bytes() { return state.bytes; },
  };
}
export function sha256Parts(parts) {
  const hash = createSHA256();
  for (const part of parts) hash.update(part);
  return hash.digest();
}
export async function sha256PartsAsync(parts, {yield: yieldWork, signal, byteLength} = {}) {
  if (Array.isArray(parts) && (byteLength !== undefined ? byteLength < 65536 : parts.length <= 16)) {
    let charSum = 0, small = true;
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      const len = typeof p === 'string' ? p.length : p === undefined ? 0 : String(p).length;
      charSum += len;
      if (charSum >= 21845) { small = false; break; }
    }
    if (small && (byteLength === undefined || byteLength < 65536)) {
      signal?.throwIfAborted();
      const h = createSHA256();
      for (let i = 0; i < parts.length; i++) h.update(parts[i]);
      const out = h.digest();
      if (byteLength !== undefined && h.bytes !== byteLength) throw new RangeError('SHA-256 byte length differs');
      const pending = yieldWork?.(); if (pending) await pending;
      signal?.throwIfAborted();
      return out;
    }
  }
  const encoder = sharedEncoder, chunks = [];
  let bytes = byteLength === undefined ? null : new Uint8Array(byteLength);
  let high = '', length = 0;
  const write = text => {
    if (bytes) {
      const result = encoder.encodeInto(text, bytes.subarray(length));
      if (result.read !== text.length) throw new RangeError('SHA-256 byte length differs');
      length += result.written;
    } else {
      const chunk = encoder.encode(text); chunks.push(chunk); length += chunk.length;
    }
  };
  for (const value of parts) {
    let text = high + String(value === undefined ? '' : value); high = '';
    if (text.length && (text.charCodeAt(text.length - 1) & 0xfc00) === 0xd800) {
      high = text.slice(-1); text = text.slice(0, -1);
    }
    for (let at = 0; at < text.length;) {
      signal?.throwIfAborted();
      let end = Math.min(text.length, at + 32768);
      if (end < text.length && (text.charCodeAt(end - 1) & 0xfc00) === 0xd800 &&
          (text.charCodeAt(end) & 0xfc00) === 0xdc00) end--;
      write(text.slice(at, end)); at = end;
      const pending = yieldWork?.(); if (pending) await pending;
    }
  }
  if (high) write(high);
  if (bytes && length !== bytes.length) throw new RangeError('SHA-256 byte length differs');
  bytes ||= new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) {
    signal?.throwIfAborted(); bytes.set(chunk, at); at += chunk.length;
    const pending = yieldWork?.(); if (pending) await pending;
  }
  chunks.length = 0;
  signal?.throwIfAborted();
  if (bytes.byteLength < 65536) {
    const h = sha256State(); h.update(bytes);
    return h.finish();
  }
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  signal?.throwIfAborted();
  return Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, '0')).join('');
}
const LONG_TEXT = 65536, DOCUMENT_TEXT = 1048576, DIGESTS = new Map();
export function sha256(text) {
  if (typeof text !== 'string' || text.length < LONG_TEXT || text.length >= DOCUMENT_TEXT) return createSHA256().update(text).digest();
  let digest = DIGESTS.get(text);
  if (digest === undefined) {
    digest = createSHA256().update(text).digest();
    if (DIGESTS.size >= 4) DIGESTS.delete(DIGESTS.keys().next().value);
  } else DIGESTS.delete(text);
  DIGESTS.set(text, digest);
  return digest;
}

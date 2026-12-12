// SPDX-License-Identifier: MIT
// Dedicated off-main-thread Web Worker running rapier-jxl WebAssembly SIMD + optional WebGPU.
// Binary buffers flow strictly over loopback HTTP (`GET ./in/<id>`, `POST ./out/<id>/<kind>`).

let maxModPromise = null;
let jpegModPromise = null;
let decodeModPromise = null;
let verifyModPromise = null;
let metadataModPromise = null;
let hdrModPromise = null;
let animationModPromise = null;
let decoderConfigured = false;
let verifyConfigured = false;
let animationConfigured = false;

const loadMax = () => (maxModPromise ??= import('./jpegxl/max.mjs'));
const loadJpeg = () => (jpegModPromise ??= import('./jpegxl/jpeg.mjs'));
const loadDecode = () => (decodeModPromise ??= import('./jpegxl/decode.mjs'));
const loadVerify = () => (verifyModPromise ??= import('./jpegxl/verify.mjs'));
const loadMetadata = () => (metadataModPromise ??= import('./jpegxl/metadata.mjs'));
const loadHdr = () => (hdrModPromise ??= import('./jpegxl/hdr.mjs'));
const loadAnimation = () => (animationModPromise ??= import('./jpegxl/animation.mjs'));

async function ensureEncoderConfigured() {
  const [maxMod, jpegMod, decodeMod] = await Promise.all([loadMax(), loadJpeg(), loadDecode()]);
  if (!decoderConfigured) {
    maxMod.configureDecoder(decodeMod.decode, jpegMod.restore, jpegMod.recompress);
    decoderConfigured = true;
  }
  return { maxMod, jpegMod, decodeMod };
}

async function ensureVerifierConfigured() {
  const [verifyMod, jpegMod, decodeMod] = await Promise.all([loadVerify(), loadJpeg(), loadDecode()]);
  if (!verifyConfigured) {
    verifyMod.configureDecoder(decodeMod.decode, jpegMod.restore, jpegMod.recompress);
    verifyConfigured = true;
  }
  return { verifyMod, jpegMod, decodeMod };
}

async function ensureAnimationConfigured() {
  const [{ maxMod, jpegMod, decodeMod }, animationMod] = await Promise.all([
    ensureEncoderConfigured(),
    loadAnimation(),
  ]);
  if (!animationConfigured) {
    if (typeof animationMod.configureDecoder === 'function') {
      animationMod.configureDecoder(decodeMod.decode, jpegMod.restore, jpegMod.recompress);
    }
    if (typeof animationMod.configureEncoder === 'function') {
      animationMod.configureEncoder(maxMod.encode);
    }
    if (typeof maxMod.configureAnimation === 'function') {
      maxMod.configureAnimation(animationMod.encode ?? animationMod.encodeAnimation ?? animationMod);
    }
    animationConfigured = true;
  }
  return { animationMod, maxMod, decodeMod };
}

const send = (msg) => globalThis.postMessage?.(msg);
const refusal = (code, message) => Object.assign(new Error(message), { code });

export const LARGE_PIXELS = 5_000_000;
export const RECOMMENDED_SIDE = 2048;

export const isLargePhoto = (width, height) => Number(width) * Number(height) > LARGE_PIXELS;

export function recommendedSize(width, height, side = RECOMMENDED_SIDE) {
  const longest = Math.max(width, height);
  if (!(side > 0 && longest > side)) return { width, height };
  return width >= height
    ? { width: side, height: Math.max(1, Math.round((height * side) / width)) }
    : { width: Math.max(1, Math.round((width * side) / height)), height: side };
}


export function inscribedValid(cx, cy, hw, hh, angle, width, height) {
  if (!(hw > 0 && hh > 0)) return false;
  const rad = (angle * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const as = Math.abs(s);
  const u0 = cx * c + cy * s;
  const v0 = -cx * s + cy * c;
  return Math.abs(u0) + hw * c + hh * as <= width / 2 + 1e-5 && Math.abs(v0) + hw * as + hh * c <= height / 2 + 1e-5;
}

export function fitCropToAngle(desired, angle, width, height, minSide = 24) {
  const clampedAngle = Math.max(-45, Math.min(45, Math.round(Number(angle) || 0)));
  const rad = (clampedAngle * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const as = Math.abs(s);
  const minHalf = Math.min(minSide / 2, width / 4, height / 4);
  let hw = Math.max(minHalf, desired.hw);
  let hh = Math.max(minHalf, desired.hh);
  const k = Math.min(1, (width / 2) / (hw * c + hh * as), (height / 2) / (hw * as + hh * c));
  hw *= k;
  hh *= k;
  const u0 = desired.cx * c + desired.cy * s;
  const v0 = -desired.cx * s + desired.cy * c;
  const uMax = Math.max(0, width / 2 - (hw * c + hh * as));
  const vMax = Math.max(0, height / 2 - (hw * as + hh * c));
  const cu = Math.max(-uMax, Math.min(uMax, u0));
  const cv = Math.max(-vMax, Math.min(vMax, v0));
  return { cx: cu * c - cv * s, cy: cu * s + cv * c, hw, hh, angle: clampedAngle };
}

export function normalizeCrop(box, width, height) {
  if (!box) return null;
  const angle = Math.round(box.angle || 0);
  const cx = box.cx / width;
  const cy = box.cy / height;
  const hw = box.hw / width;
  const hh = box.hh / height;
  if (angle === 0 && Math.abs(cx) < 5e-4 && Math.abs(cy) < 5e-4 && hw > 0.4995 && hh > 0.4995) return null;
  return Object.freeze({ angle, cx, cy, hw, hh });
}

export function denormalizeCrop(crop, width, height) {
  if (!crop) return { cx: 0, cy: 0, hw: width / 2, hh: height / 2, angle: 0 };
  return fitCropToAngle({ cx: crop.cx * width, cy: crop.cy * height, hw: crop.hw * width, hh: crop.hh * height }, crop.angle, width, height);
}

export function cropPixels(picture, crop) {
  if (!crop) return picture;
  const srcW = picture?.width | 0;
  const srcH = picture?.height | 0;
  const src = picture?.data;
  if (!(srcW > 0 && srcH > 0) || !src || src.length < srcW * srcH * 4) {
    throw refusal('JXL_INPUT', 'Invalid source pixel buffer for crop.');
  }
  const maxSide = Math.max(srcW, srcH) * 2;
  const rawOutW = Math.max(1, Math.round(2 * Math.max(0, Number(crop.hw) || 0) * srcW));
  const rawOutH = Math.max(1, Math.round(2 * Math.max(0, Number(crop.hh) || 0) * srcH));
  const outW = crop.angle === 0 ? Math.min(srcW, rawOutW) : Math.min(maxSide, rawOutW);
  const outH = crop.angle === 0 ? Math.min(srcH, rawOutH) : Math.min(maxSide, rawOutH);
  const Ctor = src.constructor;
  const out = new Ctor(outW * outH * 4);
  const maxAlpha = Ctor === Float32Array ? 1 : Ctor === Uint16Array ? 65535 : 255;
  const isFloat = Ctor === Float32Array;
  if (crop.angle === 0) {
    const x0 = Math.max(0, Math.min(srcW - outW, Math.round(srcW / 2 + (crop.cx - crop.hw) * srcW)));
    const y0 = Math.max(0, Math.min(srcH - outH, Math.round(srcH / 2 + (crop.cy - crop.hh) * srcH)));
    const safeRows = Math.min(outH, srcH - y0);
    for (let y = 0; y < safeRows; y++) {
      const rowStart = ((y0 + y) * srcW + x0) * 4;
      out.set(src.subarray(rowStart, rowStart + outW * 4), y * outW * 4);
    }
    return { ...picture, width: outW, height: outH, data: out };
  }
  const rad = (crop.angle * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const cxPx = crop.cx * srcW;
  const cyPx = crop.cy * srcH;
  const halfW = crop.hw * srcW;
  const halfH = crop.hh * srcH;
  const stepX = outW > 1 ? (2 * halfW) / outW : 0;
  const stepY = outH > 1 ? (2 * halfH) / outH : 0;
  const startX = cxPx - halfW + stepX * 0.5;
  const startY = cyPx - halfH + stepY * 0.5;
  const centerSrcX = srcW * 0.5 - 0.5;
  const centerSrcY = srcH * 0.5 - 0.5;
  for (let dy = 0; dy < outH; dy++) {
    const py = startY + dy * stepY;
    for (let dx = 0; dx < outW; dx++) {
      const px = startX + dx * stepX;
      const su = Math.max(0, Math.min(srcW - 1, centerSrcX + px * c + py * s));
      const sv = Math.max(0, Math.min(srcH - 1, centerSrcY - px * s + py * c));
      const x0 = Math.floor(su);
      const y0 = Math.floor(sv);
      const x1 = Math.min(srcW - 1, x0 + 1);
      const y1 = Math.min(srcH - 1, y0 + 1);
      const fx = su - x0;
      const fy = sv - y0;
      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;
      const i00 = (y0 * srcW + x0) * 4;
      const i10 = (y0 * srcW + x1) * 4;
      const i01 = (y1 * srcW + x0) * 4;
      const i11 = (y1 * srcW + x1) * 4;
      const a00 = src[i00 + 3];
      const a10 = src[i10 + 3];
      const a01 = src[i01 + 3];
      const a11 = src[i11 + 3];
      const a = w00 * a00 + w10 * a10 + w01 * a01 + w11 * a11;
      const dst = (dy * outW + dx) * 4;
      if ((a00 === maxAlpha && a10 === maxAlpha && a01 === maxAlpha && a11 === maxAlpha) || a <= 0) {
        for (let ch = 0; ch < 3; ch++) {
          const v = w00 * src[i00 + ch] + w10 * src[i10 + ch] + w01 * src[i01 + ch] + w11 * src[i11 + ch];
          out[dst + ch] = isFloat ? v : Math.round(v);
        }
      } else {
        const aw00 = w00 * a00;
        const aw10 = w10 * a10;
        const aw01 = w01 * a01;
        const aw11 = w11 * a11;
        for (let ch = 0; ch < 3; ch++) {
          const v = (aw00 * src[i00 + ch] + aw10 * src[i10 + ch] + aw01 * src[i01 + ch] + aw11 * src[i11 + ch]) / a;
          out[dst + ch] = isFloat ? v : Math.max(0, Math.min(maxAlpha, Math.round(v)));
        }
      }
      out[dst + 3] = isFloat ? a : Math.round(a);
    }
  }
  return { ...picture, width: outW, height: outH, data: out };
}

const CARRY_JPEG_LIMIT = 256 * 1024 * 1024;
const TIFF_TYPE_WIDTH = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8];
const TAG_GPS_IFD = 0x8825;
const TAG_EXIF_IFD = 0x8769;
const TAG_ORIENTATION = 0x0112;
const TAG_IMAGE_WIDTH = 0x0100;
const TAG_IMAGE_LENGTH = 0x0101;
const TAG_EXIF_PIXEL_X = 0xa002;
const TAG_EXIF_PIXEL_Y = 0xa003;
const XMP_JPEG_HEADER = 'http://ns.adobe.com/xap/1.0/\0';

export function formatLimitWords(limit) {
  return limit >= 1_000_000 ? `${limit / 1_000_000} MB` : `${limit / 1_000} KB`;
}

function asciiAt(bytes, offset, text) {
  if (offset < 0 || offset + text.length > bytes.byteLength) return false;
  for (let i = 0; i < text.length; i++) {
    if (bytes[offset + i] !== text.charCodeAt(i)) return false;
  }
  return true;
}

function findTiffStart(bytes) {
  if (!bytes || bytes.byteLength < 8) return -1;
  if ((bytes[0] === 0x49 && bytes[1] === 0x49) || (bytes[0] === 0x4d && bytes[1] === 0x4d)) {
    return 0;
  }
  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0 && bytes[1] === 0 && bytes[2] === 0 && bytes[3] === 0 &&
    ((bytes[4] === 0x49 && bytes[5] === 0x49) || (bytes[4] === 0x4d && bytes[5] === 0x4d))
  ) {
    return 4;
  }
  return -1;
}

function openTiffView(bytes) {
  const start = findTiffStart(bytes);
  if (start < 0) return null;
  const view = bytes.subarray(start);
  const little = view[0] === 0x49 && view[1] === 0x49;
  const u16 = (at) => (little ? (view[at] | (view[at + 1] << 8)) : ((view[at] << 8) | view[at + 1]));
  const u32 = (at) => (
    little
      ? (view[at] | (view[at + 1] << 8) | (view[at + 2] << 16) | (view[at + 3] << 24)) >>> 0
      : ((view[at] << 24) | (view[at + 1] << 16) | (view[at + 2] << 8) | view[at + 3]) >>> 0
  );
  if (u16(2) !== 42) return null;
  const readEntries = (ifdOffset) => {
    if (!ifdOffset || ifdOffset + 2 > view.byteLength) return [];
    const count = u16(ifdOffset);
    const list = [];
    for (let i = 0; i < count && ifdOffset + 2 + (i + 1) * 12 <= view.byteLength; i++) {
      const entryOffset = ifdOffset + 2 + i * 12;
      const tag = u16(entryOffset);
      const type = u16(entryOffset + 2);
      const valueBytes = (TIFF_TYPE_WIDTH[type] || 0) * u32(entryOffset + 4);
      const valueOffset = valueBytes > 4 ? u32(entryOffset + 8) : entryOffset + 8;
      list.push({ entryOffset, tag, type, valueBytes, valueOffset });
    }
    return list;
  };
  return { view, little, u16, u32, firstIfd: u32(4), readEntries };
}

// Blanks EXIF GPS IFD entries and pointed-to values in place while preserving exact segment lengths.
export function blankTiffLocation(bytes) {
  const tiff = openTiffView(bytes);
  if (!tiff) return false;
  const gpsPtr = tiff.readEntries(tiff.firstIfd).find((e) => e.tag === TAG_GPS_IFD);
  if (!gpsPtr) return false;
  const gpsIfd = tiff.u32(gpsPtr.valueOffset);
  if (!gpsIfd || gpsIfd + 2 > tiff.view.byteLength) return false;
  const gpsEntries = tiff.readEntries(gpsIfd);
  if (!gpsEntries.length) return false;
  for (const entry of gpsEntries) {
    if (entry.valueBytes > 4 && entry.valueOffset + entry.valueBytes <= tiff.view.byteLength) {
      tiff.view.fill(0, entry.valueOffset, entry.valueOffset + entry.valueBytes);
    }
    tiff.view.fill(0, entry.entryOffset, entry.entryOffset + 12);
  }
  tiff.view.fill(0, gpsIfd, gpsIfd + 2);
  const nextIfdPos = gpsIfd + 2 + gpsEntries.length * 12;
  if (nextIfdPos + 4 <= tiff.view.byteLength) {
    tiff.view.fill(0, nextIfdPos, nextIfdPos + 4);
  }
  return true;
}

export function normalizeTiffOrientation(bytes) {
  const tiff = openTiffView(bytes);
  if (!tiff) return;
  const orient = tiff.readEntries(tiff.firstIfd).find((e) => e.tag === TAG_ORIENTATION && e.type === 3);
  if (!orient || orient.valueOffset + 2 > tiff.view.byteLength) return;
  tiff.view[orient.valueOffset] = tiff.little ? 1 : 0;
  tiff.view[orient.valueOffset + 1] = tiff.little ? 0 : 1;
}

export function syncTiffDimensions(bytes, width, height) {
  const w = Math.max(1, Math.round(Number(width) || 0));
  const h = Math.max(1, Math.round(Number(height) || 0));
  if (!(w > 0 && h > 0)) return false;
  const tiff = openTiffView(bytes);
  if (!tiff) return false;
  let updated = false;
  const writeDim = (entry, value) => {
    if (!entry || tiff.u32(entry.entryOffset + 4) !== 1) return;
    if (entry.type === 3 && entry.valueOffset + 2 <= tiff.view.byteLength) {
      if (value <= 0xffff) {
        if (tiff.little) {
          tiff.view[entry.valueOffset] = value & 0xff;
          tiff.view[entry.valueOffset + 1] = (value >>> 8) & 0xff;
        } else {
          tiff.view[entry.valueOffset] = (value >>> 8) & 0xff;
          tiff.view[entry.valueOffset + 1] = value & 0xff;
        }
      } else if (entry.entryOffset + 12 <= tiff.view.byteLength) {
        if (tiff.little) {
          tiff.view[entry.entryOffset + 2] = 4;
          tiff.view[entry.entryOffset + 3] = 0;
          tiff.view[entry.entryOffset + 8] = value & 0xff;
          tiff.view[entry.entryOffset + 9] = (value >>> 8) & 0xff;
          tiff.view[entry.entryOffset + 10] = (value >>> 16) & 0xff;
          tiff.view[entry.entryOffset + 11] = (value >>> 24) & 0xff;
        } else {
          tiff.view[entry.entryOffset + 2] = 0;
          tiff.view[entry.entryOffset + 3] = 4;
          tiff.view[entry.entryOffset + 8] = (value >>> 24) & 0xff;
          tiff.view[entry.entryOffset + 9] = (value >>> 16) & 0xff;
          tiff.view[entry.entryOffset + 10] = (value >>> 8) & 0xff;
          tiff.view[entry.entryOffset + 11] = value & 0xff;
        }
      }
      updated = true;
    } else if (entry.type === 4 && entry.valueOffset + 4 <= tiff.view.byteLength) {
      if (tiff.little) {
        tiff.view[entry.valueOffset] = value & 0xff;
        tiff.view[entry.valueOffset + 1] = (value >>> 8) & 0xff;
        tiff.view[entry.valueOffset + 2] = (value >>> 16) & 0xff;
        tiff.view[entry.valueOffset + 3] = (value >>> 24) & 0xff;
      } else {
        tiff.view[entry.valueOffset] = (value >>> 24) & 0xff;
        tiff.view[entry.valueOffset + 1] = (value >>> 16) & 0xff;
        tiff.view[entry.valueOffset + 2] = (value >>> 8) & 0xff;
        tiff.view[entry.valueOffset + 3] = value & 0xff;
      }
      updated = true;
    }
  };
  const ifd0 = tiff.readEntries(tiff.firstIfd);
  for (const e of ifd0) {
    if (e.tag === TAG_IMAGE_WIDTH) writeDim(e, w);
    else if (e.tag === TAG_IMAGE_LENGTH) writeDim(e, h);
  }
  const exifPtr = ifd0.find((e) => e.tag === TAG_EXIF_IFD && e.type === 4);
  if (exifPtr && exifPtr.valueOffset + 4 <= tiff.view.byteLength) {
    const exifIfd = tiff.u32(exifPtr.valueOffset);
    for (const e of tiff.readEntries(exifIfd)) {
      if (e.tag === TAG_EXIF_PIXEL_X) writeDim(e, w);
      else if (e.tag === TAG_EXIF_PIXEL_Y) writeDim(e, h);
    }
  }
  return updated;
}

export function blankXmpLocationBytes(bytes) {
  let latin = '';
  for (let at = 0; at < bytes.byteLength; at += 32768) {
    latin += String.fromCharCode(...bytes.subarray(at, at + 32768));
  }
  let removed = false;
  const patterns = [
    /<(([\w-]+):GPS\w*)\b[^>]*?(?:\/>|>[\s\S]*?<\/\1\s*>)/g,
    /\s[\w-]+:GPS\w*\s*=\s*(?:"[^"]*"|'[^']*')/g,
  ];
  for (const pattern of patterns) {
    for (const match of latin.matchAll(pattern)) {
      bytes.fill(0x20, match.index, match.index + match[0].length);
      removed = true;
    }
  }
  return removed;
}

export function blankXmpLocationString(text) {
  if (typeof text !== 'string' || !text.length) return { text, removed: false };
  let removed = false;
  let updated = text;
  const patterns = [
    /<(([\w-]+):GPS\w*)\b[^>]*?(?:\/>|>[\s\S]*?<\/\1\s*>)/g,
    /\s[\w-]+:GPS\w*\s*=\s*(?:"[^"]*"|'[^']*')/g,
  ];
  for (const pattern of patterns) {
    updated = updated.replace(pattern, (matched) => {
      removed = true;
      return ' '.repeat(matched.length);
    });
  }
  return { text: updated, removed };
}

// Blanks GPS entries across all JPEG APP1 Exif and XMP segments in place so lossless JPEG carry still restores cleanly.
export function stripJpegLocationInPlace(jpegBytes) {
  const copy = jpegBytes.slice();
  let removed = false;
  for (let at = 0; at + 10 <= copy.byteLength; at++) {
    if (copy[at] !== 0xff || copy[at + 1] !== 0xe1) continue;
    const length = (copy[at + 2] << 8) | copy[at + 3];
    const end = at + 2 + length;
    if (length < 8 || end > copy.byteLength) continue;
    if (asciiAt(copy, at + 4, 'Exif\0\0')) {
      if (blankTiffLocation(copy.subarray(at + 10, end))) removed = true;
    } else if (length > 31 && asciiAt(copy, at + 4, XMP_JPEG_HEADER)) {
      if (blankXmpLocationBytes(copy.subarray(at + 4 + XMP_JPEG_HEADER.length, end))) removed = true;
    }
    at = end - 1;
  }
  return { bytes: removed ? copy : jpegBytes, removed };
}

export function metadataBoxOverhead({ exif, xmp } = {}) {
  const hasExif = exif && exif.byteLength > 0;
  const xmpLen = !xmp
    ? 0
    : typeof xmp === 'string'
      ? new TextEncoder().encode(xmp).byteLength
      : xmp.byteLength;
  if (!hasExif && !xmpLen) return 0;
  const exifHasPrefix = hasExif && findTiffStart(exif) === 4;
  const exifBox = hasExif ? (exifHasPrefix ? 8 + exif.byteLength : 12 + exif.byteLength) : 0;
  const xmpBox = xmpLen > 0 ? 8 + xmpLen : 0;
  return 12 + 20 + 8 + exifBox + xmpBox;
}

export function unwrapVariantsResult(rawResult) {
  if (Array.isArray(rawResult)) return rawResult[0] ?? null;
  if (Array.isArray(rawResult?.outputs)) return rawResult.outputs[0] ?? null;
  if (Array.isArray(rawResult?.variants)) return rawResult.variants[0] ?? null;
  return rawResult ?? null;
}

export function resolveEncodePlan({
  srcWidth = 0,
  srcHeight = 0,
  longerSide = 0,
  maxBytes = 0,
  metadataOverhead = 0,
  fidelity = { quality: 90 },
  effort = 7,
  exactFallback = false,
} = {}) {
  const side = Number.isSafeInteger(longerSide) && longerSide > 0 ? longerSide : 0;
  const resize = side > 0 && srcWidth > 0 && srcHeight > 0 && Math.max(srcWidth, srcHeight) > side;
  const sized = resize ? (srcWidth >= srcHeight ? { width: side } : { height: side }) : null;
  const hasBudget = typeof maxBytes === 'number' && maxBytes > 0;
  const room = hasBudget ? maxBytes - metadataOverhead : 0;
  if (hasBudget && room < 1) {
    throw refusal('JXL_TARGET', `Cannot fit under ${formatLimitWords(maxBytes)}.`);
  }
  const fitQuality = fidelity === 'exact'
    ? 100
    : typeof fidelity?.quality === 'number'
      ? fidelity.quality
      : 90;
  const fitFidelity = exactFallback ? 'exact' : { quality: fitQuality };
  const resolvedEffort = resize || hasBudget ? Math.min(9, effort) : effort;
  return {
    resize,
    sized,
    hasBudget,
    room,
    fidelity,
    fitFidelity,
    effort: resolvedEffort,
  };
}

function bytesEqual(a, b) {
  if (!a || !b || a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

async function fetchInputBytes(name, signal) {
  const res = await fetch(`./in/${name}`, { signal });
  if (!res.ok) {
    throw refusal('JXL_IO', `Host did not supply input '${name}' (HTTP ${res.status}).`);
  }
  return new Uint8Array(await res.arrayBuffer());
}

async function postOutputBytes(id, kind, bytes) {
  const view = bytes instanceof Uint8Array
    ? bytes
    : new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const res = await fetch(`./out/${id}/${kind}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: view,
  });
  if (!res.ok) {
    throw refusal('JXL_IO', `Host rejected '${kind}' output for job '${id}' (HTTP ${res.status}).`);
  }
}

async function sha256Hex(bytes) {
  if (globalThis.crypto?.subtle) {
    const view = bytes instanceof Uint8Array
      ? bytes
      : new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const digest = await globalThis.crypto.subtle.digest('SHA-256', view);
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  return '';
}

function makeProgressReporter(id) {
  let lastPercent = -1;
  return (fraction) => {
    const clamped = Math.max(0, Math.min(1, Number(fraction) || 0));
    const step = Math.floor(clamped * 100);
    if (step > lastPercent || clamped === 1) {
      lastPercent = step;
      send({ type: 'progress', id, fraction: clamped });
    }
  };
}

// Masks browser `createImageBitmap` during PNG/JPEG admission when `readAs` is unset so
// rapier-jxl uses its exact deterministic JS/Wasm PNG and JPEG readers identically to Node.
async function withDeterministicRasterDecode(mime, readAs, fn) {
  const useDeterministic = !readAs && (mime === 'image/png' || mime === 'image/jpeg');
  if (!useDeterministic || typeof globalThis.createImageBitmap !== 'function') {
    return await fn();
  }
  const saved = globalThis.createImageBitmap;
  try {
    globalThis.createImageBitmap = undefined;
    return await fn();
  } finally {
    globalThis.createImageBitmap = saved;
  }
}

export function buildFidelity(options) {
  if (options?.fidelity === 'exact' || options?.exact === true || options?.quality === 100) {
    return 'exact';
  }
  if (typeof options?.ssimulacra2 === 'number') {
    return { ssimulacra2: options.ssimulacra2 };
  }
  const q = typeof options?.quality === 'number' ? options.quality : 90;
  return { quality: q };
}

export function buildVerificationRecord({
  jxlBytes,
  width,
  height,
  srcWidth = 0,
  srcHeight = 0,
  fidelity = 'exact',
  kept = null,
}) {
  const view = jxlBytes instanceof Uint8Array
    ? jxlBytes
    : new Uint8Array(jxlBytes.buffer, jxlBytes.byteOffset, jxlBytes.byteLength);
  const resolvedFidelity = fidelity === 'exact' || fidelity?.quality === 100
    ? 'exact'
    : fidelity;
  const resolvedKept = kept || (resolvedFidelity === 'exact' ? 'pixels' : 'lossy');
  const resized = srcWidth > 0 && srcHeight > 0 && (srcWidth !== width || srcHeight !== height);
  return {
    bytes: view,
    width,
    height,
    format: 'jxl',
    source: null,
    fidelity: resolvedFidelity,
    kept: resolvedKept,
    meetsTarget: true,
    measurements: [],
    ...(resized ? { transform: { width, height } } : {}),
  };
}

function fidelityToJXLDistance(fidelity) {
  if (fidelity === 'exact') return 0;
  if (typeof fidelity?.quality === 'number') {
    const q = fidelity.quality;
    if (q >= 100) return 0;
    if (q >= 30) return 0.1 + (100 - q) * 0.09;
    return (53 / 3000) * q * q - (23 / 20) * q + 25;
  }
  if (typeof fidelity?.ssimulacra2 === 'number') {
    const s2 = fidelity.ssimulacra2;
    return s2 >= 100 ? 0 : Math.max(0.01, (100 - s2) * 0.1);
  }
  return 1.0;
}

// Unwraps an ISO BMFF JPEG XL container (`jxlc` / `jxlp` boxes) to a naked `0xFF 0x0A` codestream
// when writing DNG 1.7 (`Compression = 52546`) tiles or strips, avoiding per-tile container headers.
function extractBareCodestream(bytes) {
  if (bytes.byteLength >= 2 && bytes[0] === 0xff && bytes[1] === 0x0a) {
    return bytes;
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const chunks = [];
  let offset = 0;
  while (offset + 8 <= bytes.byteLength) {
    let boxSize = dv.getUint32(offset, false);
    const type = String.fromCharCode(
      bytes[offset + 4],
      bytes[offset + 5],
      bytes[offset + 6],
      bytes[offset + 7]
    );
    let headerLen = 8;
    if (boxSize === 1) {
      if (offset + 16 > bytes.byteLength) {
        throw refusal('JXL_DECODE', 'Truncated 64-bit box header in JPEG XL container.');
      }
      boxSize = Number(dv.getBigUint64(offset + 8, false));
      headerLen = 16;
    } else if (boxSize === 0) {
      boxSize = bytes.byteLength - offset;
    }
    if (boxSize < headerLen || offset + boxSize > bytes.byteLength) {
      throw refusal('JXL_DECODE', 'Invalid box extent in JPEG XL container.');
    }
    if (type === 'jxlc') {
      chunks.push(bytes.subarray(offset + headerLen, offset + boxSize));
    } else if (type === 'jxlp') {
      if (boxSize < headerLen + 4) {
        throw refusal('JXL_DECODE', 'Truncated jxlp partial codestream box.');
      }
      chunks.push(bytes.subarray(offset + headerLen + 4, offset + boxSize));
    }
    offset += boxSize;
  }
  if (chunks.length === 0) {
    throw refusal('JXL_DECODE', 'JPEG XL output contained no codestream payload.');
  }
  if (chunks.length === 1) {
    return chunks[0];
  }
  const total = chunks.reduce((sum, part) => sum + part.byteLength, 0);
  const joined = new Uint8Array(total);
  let pos = 0;
  for (const part of chunks) {
    joined.set(part, pos);
    pos += part.byteLength;
  }
  return joined;
}


// Fast ITU-T T.81 marker scan checking whether a secondary JPEG stream (ISO 21496-1 / MPF HDR gain map)
// follows the primary JPEG's EOI marker, avoiding any work on ordinary single-stream JPEGs.
export function jpegHasSecondaryStreamAfterPrimaryEOI(jpegBytes) {
  if (!jpegBytes || jpegBytes.byteLength < 8 || jpegBytes[0] !== 0xff || jpegBytes[1] !== 0xd8) {
    return false;
  }
  const len = jpegBytes.byteLength;
  let at = 2;
  let primaryEOIEnd = -1;
  while (at < len) {
    if (jpegBytes[at] !== 0xff) break;
    while (at < len && jpegBytes[at] === 0xff) at++;
    if (at >= len) break;
    const marker = jpegBytes[at++];
    if (marker === 0xd9) {
      primaryEOIEnd = at;
      break;
    }
    if (marker === 0x00) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
    if (at + 2 > len) break;
    const segLen = (jpegBytes[at] << 8) | jpegBytes[at + 1];
    if (segLen < 2 || at + segLen > len) break;
    at += segLen;
    if (marker === 0xda) {
      while (at < len) {
        if (jpegBytes[at] !== 0xff) {
          at++;
          continue;
        }
        let ff = at;
        while (ff < len && jpegBytes[ff] === 0xff) ff++;
        if (ff >= len) {
          at = len;
          break;
        }
        const next = jpegBytes[ff];
        if (next === 0x00 || (next >= 0xd0 && next <= 0xd7)) {
          at = ff + 1;
          continue;
        }
        at = ff - 1;
        break;
      }
    }
  }
  if (primaryEOIEnd < 0 || primaryEOIEnd + 4 >= len) return false;
  for (let i = primaryEOIEnd; i + 2 < len; i++) {
    if (jpegBytes[i] === 0xff && jpegBytes[i + 1] === 0xd8 && jpegBytes[i + 2] === 0xff) {
      return true;
    }
  }
  return false;
}

export function extractIsoBox(bytes, wantedType) {
  if (!bytes || bytes.byteLength < 12) return null;
  if (bytes[0] === 0xff && bytes[1] === 0x0a) return null;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 0;
  while (offset + 8 <= bytes.byteLength) {
    let boxSize = dv.getUint32(offset, false);
    const type = String.fromCharCode(
      bytes[offset + 4],
      bytes[offset + 5],
      bytes[offset + 6],
      bytes[offset + 7]
    );
    let headerLen = 8;
    if (boxSize === 1) {
      if (offset + 16 > bytes.byteLength) return null;
      boxSize = Number(dv.getBigUint64(offset + 8, false));
      headerLen = 16;
    } else if (boxSize === 0) {
      boxSize = bytes.byteLength - offset;
    }
    if (boxSize < headerLen || offset + boxSize > bytes.byteLength) return null;
    if (type === wantedType) {
      return {
        box: bytes.subarray(offset, offset + boxSize),
        payload: bytes.subarray(offset + headerLen, offset + boxSize),
      };
    }
    offset += boxSize;
  }
  return null;
}

const JXL_CONTAINER_SIGNATURE_AND_FTYP = new Uint8Array([
  0x00, 0x00, 0x00, 0x0c, 0x4a, 0x58, 0x4c, 0x20, 0x0d, 0x0a, 0x87, 0x0a,
  0x00, 0x00, 0x00, 0x14, 0x66, 0x74, 0x79, 0x70, 0x6a, 0x78, 0x6c, 0x20,
  0x00, 0x00, 0x00, 0x00, 0x6a, 0x78, 0x6c, 0x20,
]);

export function appendIsoBoxToJxl(jxlBytes, boxBytes) {
  if (!boxBytes || !boxBytes.byteLength) return jxlBytes;
  if (jxlBytes.byteLength >= 2 && jxlBytes[0] === 0xff && jxlBytes[1] === 0x0a) {
    const jxlcLen = 8 + jxlBytes.byteLength;
    const out = new Uint8Array(JXL_CONTAINER_SIGNATURE_AND_FTYP.byteLength + jxlcLen + boxBytes.byteLength);
    let pos = 0;
    out.set(JXL_CONTAINER_SIGNATURE_AND_FTYP, pos);
    pos += JXL_CONTAINER_SIGNATURE_AND_FTYP.byteLength;
    const dv = new DataView(out.buffer);
    dv.setUint32(pos, jxlcLen, false);
    out[pos + 4] = 0x6a; // j
    out[pos + 5] = 0x78; // x
    out[pos + 6] = 0x6c; // l
    out[pos + 7] = 0x63; // c
    out.set(jxlBytes, pos + 8);
    pos += jxlcLen;
    out.set(boxBytes, pos);
    return out;
  }
  const out = new Uint8Array(jxlBytes.byteLength + boxBytes.byteLength);
  out.set(jxlBytes, 0);
  out.set(boxBytes, jxlBytes.byteLength);
  return out;
}

export function replaceIsoBoxInJxl(jxlBytes, wantedType, replacementBox) {
  if (!jxlBytes || jxlBytes.byteLength < 12 || !replacementBox || !replacementBox.byteLength) return null;
  if (jxlBytes[0] === 0xff && jxlBytes[1] === 0x0a) return null;
  const dv = new DataView(jxlBytes.buffer, jxlBytes.byteOffset, jxlBytes.byteLength);
  const parts = [];
  let offset = 0;
  let replaced = false;
  while (offset + 8 <= jxlBytes.byteLength) {
    let boxSize = dv.getUint32(offset, false);
    const type = String.fromCharCode(
      jxlBytes[offset + 4],
      jxlBytes[offset + 5],
      jxlBytes[offset + 6],
      jxlBytes[offset + 7]
    );
    let headerLen = 8;
    if (boxSize === 1) {
      if (offset + 16 > jxlBytes.byteLength) return null;
      boxSize = Number(dv.getBigUint64(offset + 8, false));
      headerLen = 16;
    } else if (boxSize === 0) {
      boxSize = jxlBytes.byteLength - offset;
    }
    if (boxSize < headerLen || offset + boxSize > jxlBytes.byteLength) return null;
    if (!replaced && type === wantedType) {
      parts.push(replacementBox);
      replaced = true;
    } else {
      parts.push(jxlBytes.subarray(offset, offset + boxSize));
    }
    offset += boxSize;
  }
  if (!replaced || offset !== jxlBytes.byteLength) return null;
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const part of parts) {
    out.set(part, pos);
    pos += part.byteLength;
  }
  return out;
}

const ENCODE_OPTION_KEYS = new Set([
  'effort',
  'fidelity',
  'exact',
  'quality',
  'ssimulacra2',
  'progressive',
  'jpegPixels',
  'compareCarriedJPEG',
  'gainMap',
  'preserveMetadata',
  'removeLocation',
  'longerSide',
  'maxBytes',
  'maxPixels',
  'webgpu',
  'readAs',
  'crop',
  'exactFallback',
  'sourceWidth',
  'sourceHeight',
  'hasGainMapSourceJpeg',
  'hasSuppliedExif',
  'suppliedXmp',
  'hostLocationRemoved',
]);

const RECOMPRESS_OPTION_KEYS = new Set([
  'effort',
  'gainMap',
  'removeLocation',
  'maxPixels',
  'webgpu',
]);

function admitWorkerOptions(options, allowedKeys) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw refusal('JXL_OPTIONS', 'Options must be an object.');
  }
  for (const key of Object.keys(options)) {
    if (!allowedKeys.has(key)) {
      throw refusal('JXL_OPTIONS', `unknown option: ${key}`);
    }
  }
  if (options.effort !== undefined && (!Number.isSafeInteger(options.effort) || options.effort < 1 || options.effort > 10)) {
    throw refusal('JXL_OPTIONS', 'effort: integer 1-10');
  }
  if (options.gainMap !== undefined && typeof options.gainMap !== 'boolean') {
    throw refusal('JXL_OPTIONS', 'gainMap: boolean');
  }
}

async function carryJpegBytes({
  jpegBytes,
  effort,
  wantGainMap,
  maxPixels,
  webgpu,
  signal,
  onProgress,
  maxMod,
  jpegMod,
}) {
  if (effort < 10) {
    const rec = await jpegMod.recompress(jpegBytes, {
      effort,
      gainMap: wantGainMap,
      ...(maxPixels !== undefined ? { maxPixels } : {}),
      signal,
      ...(onProgress ? { onProgress } : {}),
    });
    if (!rec?.bytes) return null;
    return { bytes: rec.bytes, width: rec.width, height: rec.height, kept: rec.kept ?? 'jpeg-bytes', meetsTarget: rec.meetsTarget ?? true };
  }

  // At effort 10, max.encode carries the JPEG coefficients at effort 10 without accepting a gainMap option.
  const rec = await maxMod.encode(new Blob([jpegBytes], { type: 'image/jpeg' }), {
    effort: 10,
    fidelity: 'exact',
    ...(maxPixels !== undefined ? { maxPixels } : {}),
    ...(webgpu !== undefined ? { webgpu } : {}),
    signal,
    ...(onProgress ? { onProgress } : {}),
  });
  if (!rec?.bytes || rec.kept !== 'jpeg-bytes') return null;

  let carriedBytes = rec.bytes;
  const hasJhgm = extractIsoBox(carriedBytes, 'jhgm') !== null;
  if (wantGainMap && !hasJhgm && jpegHasSecondaryStreamAfterPrimaryEOI(jpegBytes)) {
    const maxJxlc = extractIsoBox(carriedBytes, 'jxlc');
    const gmRec = await jpegMod.recompress(jpegBytes, {
      effort: 7,
      gainMap: true,
      ...(maxPixels !== undefined ? { maxPixels } : {}),
      signal,
    });
    if (gmRec?.bytes && extractIsoBox(gmRec.bytes, 'jhgm') !== null && maxJxlc) {
      const merged = replaceIsoBoxInJxl(gmRec.bytes, 'jxlc', maxJxlc.box);
      if (merged) carriedBytes = merged;
    }
  } else if (!wantGainMap && hasJhgm) {
    const maxJxlc = extractIsoBox(carriedBytes, 'jxlc');
    const inlineRec = await jpegMod.recompress(jpegBytes, {
      effort: 7,
      gainMap: false,
      ...(maxPixels !== undefined ? { maxPixels } : {}),
      signal,
    });
    if (inlineRec?.bytes && maxJxlc) {
      const merged = replaceIsoBoxInJxl(inlineRec.bytes, 'jxlc', maxJxlc.box);
      if (merged) carriedBytes = merged;
    }
  }

  return {
    bytes: carriedBytes,
    width: rec.width,
    height: rec.height,
    kept: 'jpeg-bytes',
    meetsTarget: rec.meetsTarget ?? true,
  };
}

function parseJhgmPayload(payload) {
  if (!payload || payload.byteLength < 9 || payload[0] !== 0) return null;
  const dv = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  let pos = 1;
  const metaSize = dv.getUint16(pos, false);
  pos += 2 + metaSize;
  if (pos + 5 > payload.byteLength) return null;
  const colorEncodingSize = payload[pos];
  pos += 1 + colorEncodingSize;
  if (pos + 4 > payload.byteLength) return null;
  const altIccSize = dv.getUint32(pos, false);
  pos += 4 + altIccSize;
  if (pos + 2 > payload.byteLength) return null;
  return {
    prefix: payload.subarray(0, pos),
    codestream: payload.subarray(pos),
  };
}

export async function buildResizedJpegGainMapBox({
  rawJpegBytes,
  postCropWidth,
  postCropHeight,
  longerSide,
  fidelity,
  effort,
  cropTransform = null,
  jpegMod,
  decodeMod,
  maxMod,
  signal,
}) {
  if (!jpegHasSecondaryStreamAfterPrimaryEOI(rawJpegBytes)) return null;
  let rec = null;
  try {
    rec = await jpegMod.recompress(rawJpegBytes, { effort: 1, gainMap: true, signal });
  } catch (err) {
    if (err?.name === 'AbortError' || signal?.aborted) throw err;
    return null;
  }
  if (!rec?.bytes) return null;
  const jhgm = extractIsoBox(rec.bytes, 'jhgm');
  if (!jhgm) return null;
  const parsed = parseJhgmPayload(jhgm.payload);
  if (!parsed) return null;

  let gmDecoded;
  try {
    gmDecoded = await decodeMod.decode(parsed.codestream, {
      format: 'uint8',
      colorSpace: 'original',
      applyOrientation: true,
      signal,
    });
  } catch (err) {
    if (err?.name === 'AbortError' || signal?.aborted) throw err;
    return null;
  }
  if (!gmDecoded?.width || !gmDecoded?.height || !gmDecoded?.data) return null;

  if (typeof cropTransform === 'function') {
    gmDecoded = cropTransform(gmDecoded);
  }

  const srcLonger = Math.max(1, postCropWidth || gmDecoded.width, postCropHeight || gmDecoded.height);
  const finalPrimaryLonger = longerSide > 0 && srcLonger > longerSide ? longerSide : srcLonger;
  const gmLonger = Math.max(gmDecoded.width, gmDecoded.height);
  const targetGmLonger = Math.max(1, Math.min(gmLonger, Math.round((gmLonger * finalPrimaryLonger) / srcLonger)));

  const gmInput = {
    data: gmDecoded.data,
    width: gmDecoded.width,
    height: gmDecoded.height,
    bitDepth: 8,
    sampleFormat: 'uint',
    alphaPremultiplied: false,
    colorSpace: 'srgb',
  };
  const gmEffort = Math.min(7, Math.max(1, Number(effort) || 7));
  const gmFidelity = fidelity === 'exact'
    ? 'exact'
    : { quality: typeof fidelity?.quality === 'number' ? fidelity.quality : 90 };

  let gmEncodedBytes = null;
  if (gmLonger > targetGmLonger) {
    const sized = gmDecoded.width >= gmDecoded.height ? { width: targetGmLonger } : { height: targetGmLonger };
    const rawVar = await maxMod.variants(gmInput, {
      outputs: [{ ...sized, fidelity: gmFidelity }],
      effort: gmEffort,
      signal,
    });
    gmEncodedBytes = unwrapVariantsResult(rawVar)?.bytes ?? null;
  } else {
    const enc = await maxMod.encode(gmInput, {
      effort: gmEffort,
      fidelity: gmFidelity,
      signal,
    });
    gmEncodedBytes = enc instanceof Uint8Array ? enc : enc?.bytes ?? null;
  }
  if (!gmEncodedBytes) return null;
  const gmBare = extractBareCodestream(gmEncodedBytes);
  const totalBoxLen = 8 + parsed.prefix.byteLength + gmBare.byteLength;
  const box = new Uint8Array(totalBoxLen);
  const dv = new DataView(box.buffer);
  dv.setUint32(0, totalBoxLen, false);
  box[4] = 0x6a; // j
  box[5] = 0x68; // h
  box[6] = 0x67; // g
  box[7] = 0x6d; // m
  box.set(parsed.prefix, 8);
  box.set(gmBare, 8 + parsed.prefix.byteLength);
  return box;
}

const f32Scratch = new Float32Array(1);
const u32Scratch = new Uint32Array(f32Scratch.buffer);

function float32ToFloat16Bits(val) {
  f32Scratch[0] = val;
  const x = u32Scratch[0];
  const sign = (x >>> 16) & 0x8000;
  const exp = (x >>> 23) & 0xff;
  const mant = x & 0x7fffff;
  if (exp === 0xff) {
    return mant ? (sign | 0x7e00 | (mant >>> 13)) : (sign | 0x7c00);
  }
  const halfExp = exp - 127 + 15;
  if (halfExp >= 31) return sign | 0x7c00;
  if (halfExp <= 0) {
    if (halfExp < -10) return sign;
    const fullMant = mant | 0x800000;
    const shift = 14 - halfExp;
    const halfMant = fullMant >>> shift;
    const rem = fullMant & ((1 << shift) - 1);
    const halfway = 1 << (shift - 1);
    const round = rem > halfway || (rem === halfway && (halfMant & 1)) ? 1 : 0;
    return sign | (halfMant + round);
  }
  const halfMant = mant >>> 13;
  const rem = mant & 0x1fff;
  const round = rem > 0x1000 || (rem === 0x1000 && (halfMant & 1)) ? 1 : 0;
  return sign + ((halfExp << 10) + halfMant + round);
}

function readLittleEndianUint16View(bytes) {
  if (bytes.byteLength % 2 !== 0) {
    throw refusal('JXL_INPUT', '16-bit sample buffer byte length must be even.');
  }
  // WebAssembly/ARM64/x86_64 hosts are little-endian; ensure 2-byte alignment before viewing.
  if ((bytes.byteOffset & 1) === 0) {
    return new Uint16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >>> 1);
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Uint16Array(copy.buffer, 0, copy.byteLength >>> 1);
}

async function buildRawTileInput(id, pixelSpec, isLossy, signal) {
  if (!pixelSpec || typeof pixelSpec !== 'object') {
    throw refusal('JXL_OPTIONS', 'encodeRawTile requires pixelSpec.');
  }
  const {
    width,
    height,
    channels = 3,
    bitDepth = 12,
    sampleFormat = 'uint',
  } = pixelSpec;
  if (!Number.isInteger(width) || width < 1 || !Number.isInteger(height) || height < 1) {
    throw refusal('JXL_DIMENSIONS', 'Raw tile width and height must be positive integers.');
  }
  if (channels !== 1 && channels !== 3) {
    throw refusal('JXL_UNSUPPORTED', `DNG 1.7 JPEG XL requires 1 or 3 channels (got ${channels}).`);
  }
  if (sampleFormat !== 'uint' && sampleFormat !== 'float16') {
    throw refusal('JXL_UNSUPPORTED', `Unsupported DNG raw sampleFormat '${sampleFormat}'.`);
  }
  if (sampleFormat === 'float16' && bitDepth !== 16) {
    throw refusal('JXL_UNSUPPORTED', `Floating-point DNG JPEG XL requires 16-bit half-float (got ${bitDepth}).`);
  }
  if (sampleFormat === 'uint' && bitDepth !== 8 && bitDepth !== 10 && bitDepth !== 12 && bitDepth !== 16) {
    throw refusal('JXL_UNSUPPORTED', `Unsigned integer DNG JPEG XL requires bitDepth 8, 10, 12, or 16 (got ${bitDepth}).`);
  }

  const raw = await fetchInputBytes(id, signal);
  const pixelCount = width * height;
  const bytesPerSample = bitDepth === 8 ? 1 : 2;
  const expectedBytes = pixelCount * channels * bytesPerSample;
  if (raw.byteLength !== expectedBytes) {
    throw refusal(
      'JXL_INPUT',
      `Raw tile buffer byte length (${raw.byteLength}) does not match ${width}x${height}x${channels} (${expectedBytes} bytes).`
    );
  }

  const tf = sampleFormat === 'float16' || !isLossy ? 'linear' : 'srgb';
  const colorProps = channels === 1
    ? { colorEncoding: { space: 'gray', whitePoint: 'd65', transferFunction: tf } }
    : { colorSpace: 'srgb', transferFunction: tf };

  if (sampleFormat === 'float16') {
    const src16 = readLittleEndianUint16View(raw);
    const rgba16 = new Uint16Array(pixelCount * 4);
    if (channels === 3) {
      for (let i = 0, src = 0, dst = 0; i < pixelCount; i++, src += 3, dst += 4) {
        rgba16[dst] = src16[src];
        rgba16[dst + 1] = src16[src + 1];
        rgba16[dst + 2] = src16[src + 2];
        rgba16[dst + 3] = 0x3c00;
      }
    } else {
      for (let i = 0, dst = 0; i < pixelCount; i++, dst += 4) {
        const v = src16[i];
        rgba16[dst] = v;
        rgba16[dst + 1] = v;
        rgba16[dst + 2] = v;
        rgba16[dst + 3] = 0x3c00;
      }
    }
    return {
      data: rgba16,
      width,
      height,
      bitDepth: 16,
      sampleFormat: 'float16',
      alphaPremultiplied: false,
      ...colorProps,
    };
  }

  if (bitDepth === 8) {
    const rgba8 = new Uint8Array(pixelCount * 4);
    if (channels === 3) {
      for (let i = 0, src = 0, dst = 0; i < pixelCount; i++, src += 3, dst += 4) {
        rgba8[dst] = raw[src];
        rgba8[dst + 1] = raw[src + 1];
        rgba8[dst + 2] = raw[src + 2];
        rgba8[dst + 3] = 255;
      }
    } else {
      for (let i = 0, dst = 0; i < pixelCount; i++, dst += 4) {
        const y = raw[i];
        rgba8[dst] = y;
        rgba8[dst + 1] = y;
        rgba8[dst + 2] = y;
        rgba8[dst + 3] = 255;
      }
    }
    return {
      data: rgba8,
      width,
      height,
      bitDepth: 8,
      sampleFormat: 'uint',
      alphaPremultiplied: false,
      ...colorProps,
    };
  }

  const maxVal = (1 << bitDepth) - 1;
  const src16 = readLittleEndianUint16View(raw);
  const rgba16 = new Uint16Array(pixelCount * 4);
  if (channels === 3) {
    for (let i = 0, src = 0, dst = 0; i < pixelCount; i++, src += 3, dst += 4) {
      const r = src16[src];
      const g = src16[src + 1];
      const b = src16[src + 2];
      if (r > maxVal || g > maxVal || b > maxVal) {
        throw refusal('JXL_INPUT', `Raw sample exceeds ${bitDepth}-bit maximum (${maxVal}).`);
      }
      rgba16[dst] = r;
      rgba16[dst + 1] = g;
      rgba16[dst + 2] = b;
      rgba16[dst + 3] = maxVal;
    }
  } else {
    for (let i = 0, dst = 0; i < pixelCount; i++, dst += 4) {
      const y = src16[i];
      if (y > maxVal) {
        throw refusal('JXL_INPUT', `Raw sample exceeds ${bitDepth}-bit maximum (${maxVal}).`);
      }
      rgba16[dst] = y;
      rgba16[dst + 1] = y;
      rgba16[dst + 2] = y;
      rgba16[dst + 3] = maxVal;
    }
  }
  return {
    data: rgba16,
    width,
    height,
    bitDepth,
    sampleFormat: 'uint',
    alphaPremultiplied: false,
    ...colorProps,
  };
}

async function buildPixelInput(id, pixelSpec, signal, { dropICC = false } = {}) {
  const raw = await fetchInputBytes(id, signal);
  const { width, height, bitDepth = 8, sampleFormat = 'uint', colorSpace = 'srgb', transferFunction, hasICC } = pixelSpec;
  let samples;
  if (sampleFormat === 'float32') {
    if (raw.byteLength % 4 !== 0) throw refusal('JXL_INPUT', 'Float32 pixel buffer byte length is not a multiple of 4.');
    samples = new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4);
  } else if (bitDepth === 16 || sampleFormat === 'float16') {
    if (raw.byteLength % 2 !== 0) throw refusal('JXL_INPUT', '16-bit pixel buffer byte length is not a multiple of 2.');
    samples = readLittleEndianUint16View(raw);
  } else {
    samples = raw;
  }
  const input = {
    data: samples,
    width,
    height,
    bitDepth,
    sampleFormat,
    alphaPremultiplied: false,
  };
  if (hasICC && !dropICC) {
    input.icc = await fetchInputBytes(`${id}.icc`, signal);
  } else if (colorSpace) {
    input.colorSpace = colorSpace;
  }
  if (transferFunction && (!hasICC || dropICC)) {
    input.transferFunction = transferFunction;
  }
  return input;
}

const activeJobs = new Map();

export async function executeJob(job) {
  const { id, op, mime = 'application/octet-stream', options = {}, pixelSpec = null, animationSpec = null } = job;
  const controller = new AbortController();
  const { signal } = controller;
  activeJobs.set(id, controller);
  const onProgress = makeProgressReporter(id);

  try {
    send({ type: 'started', id });

    if (op === 'probe') {
      const { maxMod } = await ensureEncoderConfigured();
      const wasmSimd = await maxMod.supported();
      const webgpu = await maxMod.supported('webgpu');
      send({
        type: 'done',
        id,
        meta: {
          wasmSimd,
          webgpu,
          isSecureContext: Boolean(globalThis.isSecureContext),
        },
      });
      return;
    }

    if (op === 'recompress') {
      admitWorkerOptions(options, RECOMPRESS_OPTION_KEYS);
      const effort = options.effort ?? 7;
      const { maxMod, jpegMod } = effort === 10
        ? await ensureEncoderConfigured()
        : { maxMod: null, jpegMod: await loadJpeg() };
      const inputBytes = await fetchInputBytes(id, signal);
      const source = options.removeLocation ? stripJpegLocationInPlace(inputBytes) : { bytes: inputBytes, removed: false };
      const result = await carryJpegBytes({
        jpegBytes: source.bytes,
        effort,
        wantGainMap: options.gainMap !== false,
        maxPixels: options.maxPixels,
        webgpu: options.webgpu,
        signal,
        onProgress,
        maxMod,
        jpegMod,
      });
      if (!result?.bytes) {
        throw refusal('JXL_JPEG', 'JPEG recompression produced no bytes.');
      }
      await postOutputBytes(id, 'result', result.bytes);
      send({
        type: 'done',
        id,
        meta: {
          width: result.width,
          height: result.height,
          kept: result.kept,
          meetsTarget: result.meetsTarget,
          originalBytes: inputBytes.byteLength,
          outputBytes: result.bytes.byteLength,
          usedWebGPU: false,
          locationRemoved: source.removed,
        },
      });
      return;
    }

    if (op === 'restore') {
      const jpegMod = await loadJpeg();
      const jxlBytes = await fetchInputBytes(id, signal);
      const result = await jpegMod.restore(jxlBytes, {
        ...(options.maxPixels ? { maxPixels: options.maxPixels } : {}),
        signal,
        onProgress,
      });
      if (!result.bytes) {
        throw refusal(result.reason?.code || 'JXL_RECONSTRUCTION', result.reason?.message || 'No JPEG reconstruction data.');
      }
      await postOutputBytes(id, 'result', result.bytes);
      send({
        type: 'done',
        id,
        meta: {
          width: result.width,
          height: result.height,
          kept: result.kept,
          meetsTarget: result.meetsTarget,
          outputBytes: result.bytes.byteLength,
        },
      });
      return;
    }

    if (op === 'encodeRawTile') {
      const { maxMod } = await ensureEncoderConfigured();
      const effort = Math.min(10, Math.max(1, Number(options.effort ?? 7)));
      const fidelity = buildFidelity(options);
      const isLossy = fidelity !== 'exact';
      const tileInput = await buildRawTileInput(id, pixelSpec, isLossy, signal);

      const result = await maxMod.encode(tileInput, {
        effort,
        fidelity,
        ...(options.maxPixels ? { maxPixels: options.maxPixels } : {}),
        ...(options.webgpu === false ? { webgpu: false } : {}),
        signal,
        onProgress,
      });
      if (!result.bytes) {
        throw refusal(result.reason?.code || 'JXL_TARGET', result.reason?.message || 'Raw tile encode produced no bytes.');
      }

      const outBytes = options.bareCodestream === false
        ? result.bytes
        : extractBareCodestream(result.bytes);
      const effectiveDistance = result.kept === 'pixels' ? 0 : fidelityToJXLDistance(fidelity);
      await postOutputBytes(id, 'result', outBytes);
      send({
        type: 'done',
        id,
        meta: {
          width: result.width,
          height: result.height,
          channels: pixelSpec.channels ?? 3,
          bitDepth: pixelSpec.bitDepth ?? 12,
          sampleFormat: pixelSpec.sampleFormat ?? 'uint',
          kept: result.kept,
          distance: effectiveDistance,
          outputBytes: outBytes.byteLength,
          usedWebGPU: Boolean(result.usedWebGPU),
        },
      });
      return;
    }

    if (op === 'decodeRawTile') {
      const [decodeMod, metadataMod] = await Promise.all([loadDecode(), loadMetadata()]);
      const jxlBytes = await fetchInputBytes(id, signal);
      const hdr = metadataMod.header(jxlBytes);
      const hdrBits = typeof hdr.bitDepth === 'number' ? hdr.bitDepth : (hdr.bitDepth?.bits ?? 16);
      const targetBits = typeof options.bitDepth === 'number' ? options.bitDepth : hdrBits;
      const isFloat = Boolean(hdr.bitDepth?.float) || options.sampleFormat === 'float16';
      const targetChannels = typeof options.expectedChannels === 'number'
        ? options.expectedChannels
        : (hdr.colorEncoding?.space === 'gray' ? 1 : 3);

      const decodeFormat = isFloat ? 'float32' : (targetBits <= 8 ? 'uint8' : 'uint16');
      const decoded = await decodeMod.decode(jxlBytes, {
        format: decodeFormat,
        colorSpace: 'original',
        applyOrientation: false,
        ...(options.maxPixels ? { maxPixels: options.maxPixels } : {}),
        signal,
      });

      if (typeof options.expectedWidth === 'number' && decoded.width !== options.expectedWidth) {
        throw refusal('JXL_DECODE', `Decoded JXL tile width (${decoded.width}) != IFD tile width (${options.expectedWidth}).`);
      }
      if (typeof options.expectedHeight === 'number' && decoded.height !== options.expectedHeight) {
        throw refusal('JXL_DECODE', `Decoded JXL tile height (${decoded.height}) != IFD tile height (${options.expectedHeight}).`);
      }
      const pixelCount = decoded.width * decoded.height;
      const srcComp = decoded.data.length / pixelCount;
      const fits = srcComp === targetChannels
        || (targetChannels === 3 && srcComp === 4)
        || (targetChannels === 1 && (srcComp === 2 || srcComp === 3 || srcComp === 4));
      if (!Number.isInteger(srcComp) || !fits) {
        throw refusal('JXL_DECODE', `Decoded JXL tile channel count (${srcComp}) != IFD SamplesPerPixel (${targetChannels}).`);
      }
      const totalSamples = pixelCount * targetChannels;
      let samples = decoded.data;
      if (srcComp !== targetChannels) {
        samples = new decoded.data.constructor(totalSamples);
        for (let i = 0; i < pixelCount; i++) {
          for (let c = 0; c < targetChannels; c++) {
            samples[i * targetChannels + c] = decoded.data[i * srcComp + c];
          }
        }
      }

      let outBytes;
      if (isFloat) {
        const out16 = new Uint16Array(totalSamples);
        for (let i = 0; i < totalSamples; i++) {
          out16[i] = float32ToFloat16Bits(samples[i]);
        }
        outBytes = new Uint8Array(out16.buffer, out16.byteOffset, out16.byteLength);
      } else if (targetBits <= 8 || targetBits === 16) {
        outBytes = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);
      } else {
        const maxVal = (1 << targetBits) - 1;
        const out16 = new Uint16Array(totalSamples);
        for (let i = 0; i < totalSamples; i++) {
          out16[i] = Math.round((samples[i] * maxVal) / 65535);
        }
        outBytes = new Uint8Array(out16.buffer, out16.byteOffset, out16.byteLength);
      }

      await postOutputBytes(id, 'result', outBytes);
      send({
        type: 'done',
        id,
        meta: {
          width: decoded.width,
          height: decoded.height,
          channels: targetChannels,
          bitDepth: targetBits,
          sampleFormat: isFloat ? 'float16' : 'uint',
          outputBytes: outBytes.byteLength,
        },
      });
      return;
    }

    if (op === 'encodeAnimation') {
      if (!animationSpec || typeof animationSpec !== 'object') {
        throw refusal('JXL_OPTIONS', 'encodeAnimation requires animationSpec.');
      }
      const {
        width,
        height,
        loops = 0,
        durations = [],
        colorSpace = 'srgb',
        transferFunction,
      } = animationSpec;
      if (!Number.isInteger(width) || width < 1 || !Number.isInteger(height) || height < 1) {
        throw refusal('JXL_DIMENSIONS', 'Animation width and height must be positive integers.');
      }
      if (!Array.isArray(durations) || durations.length < 1 || durations.length > 3600) {
        throw refusal('JXL_FRAMING', 'Animation requires between 1 and 3600 frame durations.');
      }
      const frameBytes = width * height * 4;
      const expectedBytes = frameBytes * durations.length;
      if (!Number.isSafeInteger(expectedBytes) || width * height > 24_000_000 || width * height * durations.length > 80_000_000) {
        throw refusal('JXL_DIMENSIONS', 'Animation exceeds frame or memory budget.');
      }

      const { animationMod, maxMod } = await ensureAnimationConfigured();
      let packed = await fetchInputBytes(id, signal);
      if (packed.byteLength !== expectedBytes) {
        throw refusal(
          'JXL_INPUT',
          `Packed animation buffer length (${packed.byteLength}) does not match ${width}x${height}x${durations.length} (${expectedBytes}).`
        );
      }

      const frames = durations.map((dur, index) => {
        const start = index * frameBytes;
        return {
          data: packed.slice(start, start + frameBytes),
          duration: Math.max(1, Math.min(600_000, Math.round(Number(dur) || 100))),
        };
      });
      packed = null;

      const effort = Math.min(9, Math.max(1, Number(options.effort ?? 7)));
      const fidelity = buildFidelity(options);
      const animInput = {
        width,
        height,
        loops: Math.max(0, Math.min(65_535, Math.round(Number(loops) || 0))),
        frames,
        ...(colorSpace && colorSpace !== 'srgb' ? { colorSpace } : {}),
        ...(transferFunction ? { transferFunction } : {}),
      };
      const encodeFn = animationMod.encode ?? animationMod.encodeAnimation ?? maxMod.encode;
      const result = await encodeFn(animInput, {
        effort,
        fidelity,
        ...(options.webgpu === false ? { webgpu: false } : {}),
        signal,
        onProgress,
      });
      frames.length = 0;

      const outBytes = result instanceof Uint8Array ? result : result?.bytes;
      if (!outBytes || outBytes.byteLength < 2) {
        throw refusal(
          result?.reason?.code || 'JXL_FRAMING',
          result?.reason?.message || 'Animation encoder returned no output.'
        );
      }

      await postOutputBytes(id, 'result', outBytes);
      send({
        type: 'done',
        id,
        meta: {
          width: result?.width ?? width,
          height: result?.height ?? height,
          frameCount: durations.length,
          loops: animInput.loops,
          kept: result?.kept || (fidelity === 'exact' ? 'pixels' : 'lossy'),
          meetsTarget: result?.meetsTarget ?? true,
          outputBytes: outBytes.byteLength,
        },
      });
      return;
    }

    if (op === 'encode') {
      admitWorkerOptions(options, ENCODE_OPTION_KEYS);
      const { maxMod, jpegMod, decodeMod } = await ensureEncoderConfigured();
      const effort = options.effort ?? 7;
      const fidelity = buildFidelity(options);
      const longerSide = Number.isSafeInteger(options.longerSide) && options.longerSide > 0 ? options.longerSide : 0;

      let sourceInput;
      let rawFileBytes = null;
      if (pixelSpec) {
        sourceInput = await buildPixelInput(id, pixelSpec, signal);
      } else if (mime === 'image/x-exr' || mime === 'image/vnd.radiance') {
        const hdrMod = await loadHdr();
        rawFileBytes = await fetchInputBytes(id, signal);
        sourceInput = await hdrMod.read(rawFileBytes);
        if (options.crop) sourceInput = cropPixels(sourceInput, options.crop);
      } else {
        rawFileBytes = await fetchInputBytes(id, signal);
        sourceInput = new Blob([rawFileBytes], { type: mime });
      }

      const srcWidth = pixelSpec?.width || sourceInput?.width || Number(options.sourceWidth) || 0;
      const srcHeight = pixelSpec?.height || sourceInput?.height || Number(options.sourceHeight) || 0;
      const isJPEG = !pixelSpec
        && mime === 'image/jpeg'
        && rawFileBytes
        && rawFileBytes.byteLength >= 3
        && rawFileBytes[0] === 0xff
        && rawFileBytes[1] === 0xd8;
      const shrinksJPEG = longerSide > 0 && (srcWidth === 0 || Math.max(srcWidth, srcHeight) > longerSide);
      const canCarryJPEG = isJPEG && rawFileBytes.byteLength <= CARRY_JPEG_LIMIT && !shrinksJPEG && !options.progressive && !options.crop;
      const wantsCarry = canCarryJPEG && (
        (!options.jpegPixels && fidelity === 'exact') ||
        Boolean(options.compareCarriedJPEG)
      );

      let carriedCandidate = null;
      if (wantsCarry) {
        const carrySource = options.removeLocation
          ? stripJpegLocationInPlace(rawFileBytes)
          : { bytes: rawFileBytes, removed: false };
        try {
          const rec = await carryJpegBytes({
            jpegBytes: carrySource.bytes,
            effort,
            wantGainMap: options.gainMap !== false,
            maxPixels: options.maxPixels,
            webgpu: options.webgpu,
            signal,
            onProgress: fidelity === 'exact' ? onProgress : undefined,
            maxMod,
            jpegMod,
          });
          if (rec?.bytes) {
            const restored = await jpegMod.restore(rec.bytes, {
              ...(options.maxPixels !== undefined ? { maxPixels: options.maxPixels } : {}),
              signal,
            });
            if (restored?.bytes && bytesEqual(restored.bytes, carrySource.bytes)) {
              carriedCandidate = {
                bytes: rec.bytes,
                width: rec.width || srcWidth,
                height: rec.height || srcHeight,
                locationRemoved: carrySource.removed,
              };
            }
          }
        } catch (carryError) {
          if (
            carryError?.name === 'AbortError' ||
            signal.aborted ||
            (carryError?.code !== 'JXL_JPEG' && carryError?.code !== 'JXL_RECONSTRUCTION')
          ) {
            throw carryError;
          }
        }

        const fitsLimit = !options.maxBytes || (carriedCandidate && carriedCandidate.bytes.byteLength <= options.maxBytes);
        if (carriedCandidate && fidelity === 'exact' && fitsLimit) {
          await postOutputBytes(id, 'result', carriedCandidate.bytes);
          send({
            type: 'done',
            id,
            meta: {
              width: carriedCandidate.width,
              height: carriedCandidate.height,
              kept: 'jpeg-bytes',
              meetsTarget: true,
              achievedQuality: 100,
              originalBytes: rawFileBytes.byteLength,
              outputBytes: carriedCandidate.bytes.byteLength,
              usedWebGPU: false,
              locationRemoved: carriedCandidate.locationRemoved,
              exactKept: false,
            },
          });
          return;
        }
      }

      // Resolve EXIF / XMP metadata up front so `fit` and `variants` leave exact room for container boxes.
      let exifToEmbed = null;
      let xmpToEmbed = null;
      let locationRemoved = Boolean(options.hostLocationRemoved);
      if (options.preserveMetadata === true) {
        if (options.hasSuppliedExif || options.suppliedXmp) {
          exifToEmbed = options.hasSuppliedExif ? await fetchInputBytes(`${id}.exif`, signal) : null;
          xmpToEmbed = options.suppliedXmp || null;
        } else if (rawFileBytes && (mime === 'image/jpeg' || mime === 'image/png' || mime === 'image/webp')) {
          const metadataMod = await loadMetadata();
          const extracted = await metadataMod.sourceMetadata(new Blob([rawFileBytes], { type: mime }));
          if (extracted?.exif) {
            exifToEmbed = new Uint8Array(extracted.exif);
            normalizeTiffOrientation(exifToEmbed);
          }
          if (extracted?.xmp) {
            xmpToEmbed = typeof extracted.xmp === 'string'
              ? extracted.xmp
              : new Uint8Array(extracted.xmp);
          }
        }
        if (exifToEmbed && options.removeLocation) {
          if (blankTiffLocation(exifToEmbed)) locationRemoved = true;
        }
        if (xmpToEmbed && options.removeLocation) {
          if (typeof xmpToEmbed === 'string') {
            const stripped = blankXmpLocationString(xmpToEmbed);
            xmpToEmbed = stripped.text;
            if (stripped.removed) locationRemoved = true;
          } else if (blankXmpLocationBytes(xmpToEmbed)) {
            locationRemoved = true;
          }
        }
      }

      const willResize = longerSide > 0 && srcWidth > 0 && srcHeight > 0 && Math.max(srcWidth, srcHeight) > longerSide;
      const gmJpegBytes = isJPEG
        ? (willResize ? rawFileBytes : null)
        : (options.hasGainMapSourceJpeg ? await fetchInputBytes(`${id}.gmjpeg`, signal) : null);
      const jhgmBox = gmJpegBytes && options.gainMap !== false
        ? await buildResizedJpegGainMapBox({
            rawJpegBytes: gmJpegBytes,
            postCropWidth: srcWidth,
            postCropHeight: srcHeight,
            longerSide,
            fidelity,
            effort,
            cropTransform: options.crop ? (gm) => cropPixels(gm, options.crop) : null,
            jpegMod,
            decodeMod,
            maxMod,
            signal,
          })
        : null;
      const baseMetaOverhead = options.preserveMetadata === true ? metadataBoxOverhead({ exif: exifToEmbed, xmp: xmpToEmbed }) : 0;
      const jhgmOverhead = jhgmBox ? (baseMetaOverhead > 0 ? jhgmBox.byteLength : 12 + 20 + 8 + jhgmBox.byteLength) : 0;

      const plan = resolveEncodePlan({
        srcWidth,
        srcHeight,
        longerSide,
        maxBytes: options.maxBytes,
        metadataOverhead: baseMetaOverhead + jhgmOverhead,
        fidelity,
        effort,
        exactFallback: Boolean(options.exactFallback),
      });

      const forceJpegPixels = isJPEG && (
        Boolean(options.jpegPixels) ||
        Boolean(options.compareCarriedJPEG) ||
        plan.resize ||
        plan.hasBudget ||
        fidelity === 'exact'
      );

      const runCodec = async (inputObj) => {
        const sharedOpts = {
          ...(options.progressive && plan.fidelity !== 'exact' ? { progressive: true } : {}),
          ...(forceJpegPixels ? { jpeg: 'pixels' } : {}),
          ...(options.maxPixels !== undefined ? { maxPixels: options.maxPixels } : {}),
          ...(options.webgpu !== undefined ? { webgpu: options.webgpu } : {}),
          signal,
          onProgress,
        };
        if (plan.resize) {
          const variantSpec = plan.hasBudget
            ? { ...plan.sized, maxBytes: plan.room, fidelity: plan.fitFidelity }
            : { ...plan.sized, fidelity: plan.fidelity };
          const rawVariants = await withDeterministicRasterDecode(mime, options.readAs, () =>
            maxMod.variants(inputObj, {
              outputs: [variantSpec],
              effort: plan.effort,
              ...sharedOpts,
            })
          );
          const first = unwrapVariantsResult(rawVariants);
          const fallbackW = Math.max(1, Math.round(plan.sized.width ?? (srcWidth * longerSide) / Math.max(1, srcHeight)));
          const fallbackH = Math.max(1, Math.round(plan.sized.height ?? (srcHeight * longerSide) / Math.max(1, srcWidth)));
          return {
            ...first,
            width: first?.width || fallbackW,
            height: first?.height || fallbackH,
            kept: first?.kept || (first?.fidelity === 'exact' || plan.fidelity === 'exact' ? 'pixels' : 'lossy'),
            meetsTarget: first?.meetsTarget ?? true,
            usedWebGPU: Boolean(first?.usedWebGPU ?? rawVariants?.usedWebGPU),
          };
        }
        if (plan.hasBudget && !options.exactFallback) {
          return await withDeterministicRasterDecode(mime, options.readAs, () =>
            maxMod.fit(inputObj, {
              maxBytes: plan.room,
              fidelity: plan.fitFidelity,
              effort: plan.effort,
              ...sharedOpts,
            })
          );
        }
        return await withDeterministicRasterDecode(mime, options.readAs, () =>
          maxMod.encode(inputObj, {
            effort: plan.effort,
            fidelity: plan.fidelity,
            ...(options.readAs ? { readAs: options.readAs } : {}),
            ...sharedOpts,
          })
        );
      };

      const sourceOriginalByteLength = rawFileBytes
        ? rawFileBytes.byteLength
        : (pixelSpec ? pixelSpec.originalBytes ?? 0 : 0);
      let result;
      try {
        result = await runCodec(sourceInput);
      } catch (encodeError) {
        if (encodeError?.code === 'JXL_TARGET') {
          throw refusal('JXL_TARGET', `Cannot fit under ${formatLimitWords(options.maxBytes)}.`);
        }
        if (
          pixelSpec?.hasICC &&
          encodeError?.name !== 'AbortError' &&
          !signal.aborted &&
          /^JXL_(INPUT|OPTIONS|SIZE|RGBA)$/.test(encodeError?.code || '')
        ) {
          sourceInput = null;
          const srgbFallbackInput = await buildPixelInput(id, pixelSpec, signal, { dropICC: true });
          result = await runCodec(srgbFallbackInput);
        } else {
          throw encodeError;
        }
      }
      sourceInput = null;
      rawFileBytes = null;

      if (!result?.bytes) {
        const message = options.maxBytes
          ? `Cannot fit under ${formatLimitWords(options.maxBytes)}.`
          : (result?.reason?.message || 'Target size could not be met.');
        throw refusal(result?.reason?.code || 'JXL_TARGET', message);
      }

      let finalBytes = result.bytes;
      let finalKept = result.kept || (fidelity === 'exact' ? 'pixels' : 'lossy');
      let finalWidth = result.width || srcWidth;
      let finalHeight = result.height || srcHeight;
      let exactKept = false;

      if (options.preserveMetadata === true && finalKept !== 'jpeg-bytes' && (exifToEmbed || xmpToEmbed)) {
        if (exifToEmbed && finalWidth > 0 && finalHeight > 0) {
          syncTiffDimensions(exifToEmbed, finalWidth, finalHeight);
        }
        const metadataMod = await loadMetadata();
        const changes = {
          ...(exifToEmbed ? { exif: exifToEmbed } : {}),
          ...(xmpToEmbed ? { xmp: xmpToEmbed } : {}),
        };
        finalBytes = await metadataMod.edit(finalBytes, changes);
      }
      if (jhgmBox && finalKept !== 'jpeg-bytes') {
        finalBytes = appendIsoBoxToJxl(finalBytes, jhgmBox);
      }

      if (
        carriedCandidate &&
        (!options.maxBytes || carriedCandidate.bytes.byteLength <= options.maxBytes) &&
        carriedCandidate.bytes.byteLength <= finalBytes.byteLength
      ) {
        finalBytes = carriedCandidate.bytes;
        finalKept = 'jpeg-bytes';
        finalWidth = carriedCandidate.width;
        finalHeight = carriedCandidate.height;
        locationRemoved = carriedCandidate.locationRemoved;
        exactKept = true;
      }

      const achievedQuality = finalKept === 'jpeg-bytes' || result.fidelity === 'exact' || fidelity === 'exact'
        ? 100
        : (typeof result.fidelity?.quality === 'number'
            ? result.fidelity.quality
            : (typeof fidelity?.quality === 'number' ? fidelity.quality : null));
      await postOutputBytes(id, 'result', finalBytes);
      send({
        type: 'done',
        id,
        meta: {
          width: finalWidth,
          height: finalHeight,
          kept: finalKept,
          meetsTarget: result.meetsTarget ?? true,
          ...(achievedQuality !== null ? { achievedQuality } : {}),
          originalBytes: sourceOriginalByteLength,
          outputBytes: finalBytes.byteLength,
          usedWebGPU: Boolean(result.usedWebGPU),
          locationRemoved,
          exactKept,
        },
      });
      return;
    }

    if (op === 'decodeAnimation') {
      const [{ animationMod }, decodeMod, metadataMod] = await Promise.all([
        ensureAnimationConfigured(),
        loadDecode(),
        loadMetadata(),
      ]);
      const jxlBytes = await fetchInputBytes(id, signal);
      const hdr = metadataMod.header(jxlBytes);
      const animMeta = hdr.animation ?? null;
      const loops = Math.max(0, Number(animMeta?.loops ?? animMeta?.numLoops ?? 0) || 0);
      const tpsNum = Number(animMeta?.tpsNumerator ?? animMeta?.numerator ?? 1000) || 1000;
      const tpsDen = Math.max(1, Number(animMeta?.tpsDenominator ?? animMeta?.denominator ?? 1) || 1);
      const tps = tpsNum / tpsDen;

      let decoded = null;
      if (typeof animationMod.decode === 'function') {
        decoded = await animationMod.decode(jxlBytes, {
          format: 'uint8',
          colorSpace: 'srgb',
          ...(options.maxPixels ? { maxPixels: options.maxPixels } : {}),
          signal,
        });
      } else {
        decoded = await decodeMod.decode(jxlBytes, {
          format: 'uint8',
          ...(options.maxPixels ? { maxPixels: options.maxPixels } : {}),
          signal,
        });
      }

      const width = decoded.width ?? hdr.width ?? 0;
      const height = decoded.height ?? hdr.height ?? 0;
      const frameBytes = width * height * 4;
      if (width < 1 || height < 1) {
        throw refusal('JXL_DECODE', 'Decoded animation had invalid dimensions.');
      }

      const rawFrames = Array.isArray(decoded.frames) && decoded.frames.length > 0
        ? decoded.frames
        : [{ data: decoded.data, durationMs: 100 }];

      const hasTickRate = typeof animMeta?.numerator === 'number' || typeof decoded.animation?.numerator === 'number';
      const normalizedFrames = [];
      for (let i = 0; i < rawFrames.length; i++) {
        const entry = rawFrames[i];
        const rgba = entry?.data ?? (i === 0 ? decoded.data : null);
        if (!rgba) {
          throw refusal('JXL_DECODE', `Decoded animation frame ${i + 1} had no pixel buffer.`);
        }
        const view = rgba instanceof Uint8Array
          ? rgba
          : new Uint8Array(rgba.buffer, rgba.byteOffset, rgba.byteLength);
        if (view.byteLength !== frameBytes) {
          throw refusal('JXL_DECODE', `Decoded animation frame ${i + 1} length mismatch.`);
        }
        const rawDur = typeof entry?.durationSeconds === 'number'
          ? entry.durationSeconds * 1000
          : typeof entry?.durationMs === 'number'
            ? entry.durationMs
            : typeof entry?.ticks === 'number'
              ? (entry.ticks * 1000) / tps
              : typeof entry?.duration === 'number'
                ? (hasTickRate ? (entry.duration * 1000) / tps : entry.duration)
                : 100;
        const durationMs = Math.max(1, Math.min(600_000, Math.round(Number(rawDur) || 100)));
        normalizedFrames.push({ view, durationMs });
      }

      const packed = new Uint8Array(frameBytes * normalizedFrames.length);
      const durations = [];
      for (let i = 0; i < normalizedFrames.length; i++) {
        packed.set(normalizedFrames[i].view, i * frameBytes);
        durations.push(normalizedFrames[i].durationMs);
      }

      await postOutputBytes(id, 'result', packed);
      send({
        type: 'done',
        id,
        meta: {
          width,
          height,
          loops: Number(decoded.loops ?? decoded.animation?.loops ?? loops) || 0,
          frameCount: normalizedFrames.length,
          durations,
        },
      });
      return;
    }

    if (op === 'decodeHDR') {
      const [decodeMod, metadataMod] = await Promise.all([loadDecode(), loadMetadata()]);
      const jxlBytes = await fetchInputBytes(id, signal);
      const hdr = metadataMod.header(jxlBytes);
      const decoded = await decodeMod.decode(jxlBytes, {
        format: 'float32',
        colorSpace: 'original',
        ...(options.maxPixels ? { maxPixels: options.maxPixels } : {}),
        signal,
      });
      const width = decoded.width;
      const height = decoded.height;
      const pixelCount = width * height;
      if (!width || !height || !decoded.data) {
        throw refusal('JXL_DECODE', 'HDR decode returned empty image.');
      }
      const f32 = decoded.data instanceof Float32Array
        ? decoded.data
        : new Float32Array(decoded.data.buffer, decoded.data.byteOffset, decoded.data.byteLength >>> 2);
      const comp = Math.round(f32.length / pixelCount);
      if (comp < 1 || comp > 4) {
        throw refusal('JXL_DECODE', `Unexpected HDR component count (${comp}).`);
      }

      const tf = String(decoded.transferFunction ?? hdr.colorEncoding?.transferFunction ?? 'linear').toLowerCase();
      const cs = String(decoded.colorSpace ?? hdr.colorEncoding?.primaries ?? 'srgb').toLowerCase().includes('p3')
        ? 'display-p3'
        : 'srgb';

      const toLinear = (v) => {
        if (!Number.isFinite(v)) return 0;
        if (tf === 'pq') {
          const vp = Math.max(0, v);
          const m1 = 0.1593017578125;
          const m2 = 78.84375;
          const c1 = 0.8359375;
          const c2 = 18.8515625;
          const c3 = 18.6875;
          const p = Math.pow(vp, 1 / m2);
          const num = Math.max(0, p - c1);
          const den = c2 - c3 * p;
          const nits = 10000 * Math.pow(num / Math.max(1e-6, den), 1 / m1);
          return nits / 203.0; // SDR reference white = 203 nits -> >1.0 is EDR headroom
        }
        if (tf === 'hlg') {
          const x = Math.max(0, v);
          const a = 0.17883277;
          const b = 1 - 4 * a;
          const c = 0.5 - a * Math.log(4 * a);
          const scene = x <= 0.5 ? (x * x) / 3 : (Math.exp((x - c) / a) + b) / 12;
          return scene * 4.9; // Nominal HLG peak ~1000 nits over 203 nits SDR white
        }
        if (tf === 'srgb') {
          const s = Math.sign(v);
          const av = Math.abs(v);
          const lin = av <= 0.04045 ? av / 12.92 : Math.pow((av + 0.055) / 1.055, 2.4);
          return s * lin;
        }
        return v;
      };

      const out16 = new Uint16Array(pixelCount * 4);
      let peak = 0;
      for (let i = 0; i < pixelCount; i++) {
        const base = i * comp;
        const r = toLinear(f32[base]);
        const g = comp >= 3 ? toLinear(f32[base + 1]) : r;
        const b = comp >= 3 ? toLinear(f32[base + 2]) : r;
        const a = comp === 4 ? Math.max(0, Math.min(1, f32[base + 3])) : (comp === 2 ? Math.max(0, Math.min(1, f32[base + 1])) : 1.0);
        const pr = r * a;
        const pg = g * a;
        const pb = b * a;
        const m = Math.max(r, g, b);
        if (m > peak) peak = m;
        const dst = i * 4;
        out16[dst] = float32ToFloat16Bits(pr);
        out16[dst + 1] = float32ToFloat16Bits(pg);
        out16[dst + 2] = float32ToFloat16Bits(pb);
        out16[dst + 3] = float32ToFloat16Bits(a);
      }

      const outBytes = new Uint8Array(out16.buffer, out16.byteOffset, out16.byteLength);
      await postOutputBytes(id, 'result', outBytes);
      send({
        type: 'done',
        id,
        meta: {
          width,
          height,
          colorSpace: cs,
          transferFunction: tf,
          peakLuminanceRatio: peak,
        },
      });
      return;
    }

    if (op === 'decode') {
      const [decodeMod, metadataMod] = await Promise.all([loadDecode(), loadMetadata()]);
      const jxlBytes = await fetchInputBytes(id, signal);
      let format = options.format || 'uint8';
      if (format === 'auto') {
        const hdr = metadataMod.header(jxlBytes);
        const hdrBits = typeof hdr.bitDepth === 'number' ? hdr.bitDepth : (hdr.bitDepth?.bits ?? 8);
        format = hdrBits > 8 ? 'uint16' : 'uint8';
      }
      const decoded = await decodeMod.decode(jxlBytes, {
        format,
        ...(options.maxPixels ? { maxPixels: options.maxPixels } : {}),
        signal,
      });
      const pixelBytes = new Uint8Array(decoded.data.buffer, decoded.data.byteOffset, decoded.data.byteLength);
      await postOutputBytes(id, 'result', pixelBytes);
      let hasICC = false;
      if (decoded.icc && decoded.icc.byteLength > 0) {
        await postOutputBytes(id, 'icc', decoded.icc);
        hasICC = true;
      }
      const resolvedBits = typeof decoded.bitDepth === 'number'
        ? decoded.bitDepth
        : (decoded.bitDepth?.bits ?? (format === 'uint16' ? 16 : 8));
      send({
        type: 'done',
        id,
        meta: {
          width: decoded.width,
          height: decoded.height,
          bitDepth: resolvedBits,
          format: decoded.format ?? format,
          colorSpace: typeof decoded.colorSpace === 'string' ? decoded.colorSpace : 'srgb',
          frameCount: Array.isArray(decoded.frames) ? decoded.frames.length : 1,
          hasICC,
        },
      });
      return;
    }

    if (op === 'inspect') {
      const metadataMod = await loadMetadata();
      const jxlBytes = await fetchInputBytes(id, signal);
      const hdr = metadataMod.header(jxlBytes);
      const full = await metadataMod.inspect(jxlBytes, { details: ['metadata', 'layout'] });
      const resolvedBits = typeof hdr.bitDepth === 'number'
        ? hdr.bitDepth
        : (hdr.bitDepth?.bits ?? full.bitDepth?.bits ?? 8);
      const extraChannels = Array.isArray(hdr.extraChannels) ? hdr.extraChannels : (full.extraChannels || []);
      const hasAlpha = extraChannels.some((ch) => ch?.type === 0 || ch?.type === 'alpha' || ch?.kind === 'alpha' || ch === 'alpha');
      const hasMetaEntries = (val) => (Array.isArray(val) ? val.length > 0 : Boolean(val));
      send({
        type: 'done',
        id,
        meta: {
          width: hdr.width,
          height: hdr.height,
          bitDepth: resolvedBits,
          hasAlpha,
          isAnimated: Boolean(hdr.animation ?? full.animation),
          hasJPEGReconstruction: Boolean(hdr.reconstruction ?? full.reconstruction),
          hasExif: hasMetaEntries(full.metadata?.exif ?? full.exif),
          hasXMP: hasMetaEntries(full.metadata?.xmp ?? full.xmp),
          hasGainMap: extractIsoBox(jxlBytes, 'jhgm') !== null,
        },
      });
      return;
    }

    if (op === 'verifyArchive') {
      const { jpegMod, decodeMod } = await ensureVerifierConfigured();
      const metadataMod = await loadMetadata();
      const originalBytes = await fetchInputBytes(id, signal);
      const jxlBytes = await fetchInputBytes(`${id}.jxl`, signal);
      const hdr = metadataMod.header(jxlBytes);

      const isJPEG = originalBytes.byteLength >= 2 && originalBytes[0] === 0xff && originalBytes[1] === 0xd8;
      if (isJPEG) {
        const restored = await jpegMod.restore(jxlBytes, { signal });
        if (!restored.bytes || restored.bytes.byteLength !== originalBytes.byteLength) {
          throw refusal(
            'JXL_RECONSTRUCTION',
            `Restored JPEG length (${restored.bytes?.byteLength ?? 0}) does not match original (${originalBytes.byteLength}).`
          );
        }
        for (let i = 0; i < originalBytes.byteLength; i++) {
          if (restored.bytes[i] !== originalBytes[i]) {
            throw refusal('JXL_RECONSTRUCTION', `Restored JPEG differs at byte offset ${i}.`);
          }
        }
        const origDigest = await sha256Hex(originalBytes);
        const restDigest = await sha256Hex(restored.bytes);
        if (origDigest && restDigest && origDigest !== restDigest) {
          throw refusal('JXL_RECONSTRUCTION', 'Restored JPEG SHA-256 mismatch.');
        }
        send({
          type: 'done',
          id,
          meta: {
            verified: true,
            kind: 'jpeg-restore',
            width: hdr.width,
            height: hdr.height,
            restoredBytes: restored.bytes.byteLength,
          },
        });
        return;
      }

      const decoded = await decodeMod.decode(jxlBytes, { format: 'uint8', signal });
      if (!decoded.width || !decoded.height || decoded.data.byteLength !== decoded.width * decoded.height * 4) {
        throw refusal('JXL_DECODE', 'Decoded JPEG XL pixel buffer is incomplete.');
      }
      send({
        type: 'done',
        id,
        meta: {
          verified: true,
          kind: 'decode',
          width: decoded.width,
          height: decoded.height,
        },
      });
      return;
    }

    if (op === 'verifyConversion') {
      const { verifyMod, jpegMod, decodeMod } = await ensureVerifierConfigured();
      const metadataMod = await loadMetadata();
      const jxlBytes = await fetchInputBytes(`${id}.jxl`, signal);
      const hdr = metadataMod.header(jxlBytes);
      const fidelity = typeof options.achievedQuality === 'number'
        ? (options.achievedQuality >= 100 ? 'exact' : { quality: options.achievedQuality })
        : buildFidelity(options);
      const declaredKept = typeof options.kept === 'string' ? options.kept : null;

      if (animationSpec && typeof animationSpec === 'object') {
        const { animationMod } = await ensureAnimationConfigured();
        const {
          width,
          height,
          loops = 0,
          durations = [],
          colorSpace = 'srgb',
          transferFunction,
        } = animationSpec;
        const frameBytes = width * height * 4;
        const packed = await fetchInputBytes(id, signal);
        if (packed.byteLength !== frameBytes * durations.length) {
          throw refusal('JXL_INPUT', 'Animation verification input frame buffer size mismatch.');
        }
        const frames = durations.map((dur, index) => ({
          data: packed.slice(index * frameBytes, (index + 1) * frameBytes),
          duration: Math.max(1, Math.min(600_000, Math.round(Number(dur) || 100))),
        }));
        const animInput = {
          width,
          height,
          loops: Math.max(0, Math.min(65_535, Math.round(Number(loops) || 0))),
          frames,
          ...(colorSpace && colorSpace !== 'srgb' ? { colorSpace } : {}),
          ...(transferFunction ? { transferFunction } : {}),
        };
        if (typeof animationMod.decode === 'function') {
          const decodedAnim = await animationMod.decode(jxlBytes, { format: 'uint8', colorSpace: 'srgb', signal });
          const decodedCount = Array.isArray(decodedAnim?.frames) ? decodedAnim.frames.length : 0;
          if (decodedCount !== durations.length) {
            throw refusal('JXL_DECODE', `Decoded animation frame count (${decodedCount}) != source (${durations.length}).`);
          }
        }
        const animCodestream = extractBareCodestream(jxlBytes);
        const record = buildVerificationRecord({
          jxlBytes: animCodestream,
          width: hdr.width || width,
          height: hdr.height || height,
          srcWidth: width,
          srcHeight: height,
          fidelity,
          kept: declaredKept || (fidelity === 'exact' ? 'pixels' : 'lossy'),
        });
        const receipt = await verifyMod.verify(animInput, record, { signal });
        send({
          type: 'done',
          id,
          meta: {
            verified: Boolean(receipt?.verified),
            kind: receipt?.kind || 'score',
            width: hdr.width || width,
            height: hdr.height || height,
            frameCount: durations.length,
          },
        });
        return;
      }

      if (declaredKept === 'jpeg-bytes' || Boolean(hdr.reconstruction)) {
        const rawJpeg = await fetchInputBytes(id, signal);
        const expectedJpeg = options.removeLocation ? stripJpegLocationInPlace(rawJpeg).bytes : rawJpeg;
        const record = buildVerificationRecord({
          jxlBytes,
          width: hdr.width,
          height: hdr.height,
          fidelity: 'exact',
          kept: 'jpeg-bytes',
        });
        const receipt = await verifyMod.verify(expectedJpeg, record, { signal });
        send({
          type: 'done',
          id,
          meta: {
            verified: Boolean(receipt?.verified),
            kind: 'jpeg-restore',
            width: hdr.width,
            height: hdr.height,
            restoredBytes: expectedJpeg.byteLength,
          },
        });
        return;
      }

      let sourceInput;
      if (pixelSpec) {
        sourceInput = await buildPixelInput(id, pixelSpec, signal);
      } else if (mime === 'image/x-exr' || mime === 'image/vnd.radiance') {
        const hdrMod = await loadHdr();
        const rawBytes = await fetchInputBytes(id, signal);
        sourceInput = await hdrMod.read(rawBytes, options.maxPixels ? { maxPixels: options.maxPixels } : undefined);
      } else {
        const rawBytes = await fetchInputBytes(id, signal);
        sourceInput = new Blob([rawBytes], { type: mime });
      }
      if (options.crop && sourceInput && typeof sourceInput === 'object' && 'data' in sourceInput) {
        sourceInput = cropPixels(sourceInput, options.crop);
      }

      const srcWidth = pixelSpec?.width || sourceInput?.width || Number(options.sourceWidth) || 0;
      const srcHeight = pixelSpec?.height || sourceInput?.height || Number(options.sourceHeight) || 0;
      const codestreamBytes = extractBareCodestream(jxlBytes);
      const record = buildVerificationRecord({
        jxlBytes: codestreamBytes,
        width: hdr.width,
        height: hdr.height,
        srcWidth,
        srcHeight,
        fidelity,
        kept: declaredKept || (fidelity === 'exact' ? 'pixels' : 'lossy'),
      });

      let receipt;
      try {
        receipt = await withDeterministicRasterDecode(mime, options.readAs, () =>
          verifyMod.verify(sourceInput, record, { signal })
        );
      } catch (verifyError) {
        if (
          pixelSpec?.hasICC &&
          verifyError?.name !== 'AbortError' &&
          !signal.aborted &&
          /^JXL_(INPUT|OPTIONS|SIZE|RGBA|UNSUPPORTED)$/.test(verifyError?.code || '')
        ) {
          const srgbFallback = await buildPixelInput(id, pixelSpec, signal, { dropICC: true });
          receipt = await verifyMod.verify(srgbFallback, record, { signal });
        } else {
          throw verifyError;
        }
      }

      send({
        type: 'done',
        id,
        meta: {
          verified: Boolean(receipt?.verified),
          kind: receipt?.kind || 'pixels',
          width: hdr.width,
          height: hdr.height,
          ...(typeof receipt?.score === 'number' ? { score: receipt.score } : {}),
          ...(typeof receipt?.floor === 'number' ? { floor: receipt.floor } : {}),
        },
      });
      return;
    }

    throw refusal('JXL_OPTIONS', `Unsupported worker operation '${op}'.`);
  } catch (error) {
    const isAbort = error?.name === 'AbortError' || signal.aborted;
    const code = isAbort
      ? 'JXL_CANCELED'
      : (typeof error?.code === 'string' && /^JXL_[A-Z0-9_]+$/.test(error.code) ? error.code : 'JXL_INTERNAL');
    const detail = (error?.message || String(error)) + (error?.cause?.message ? ` (${error.cause.message})` : '');
    send({ type: 'error', id, code, message: detail });
  } finally {
    activeJobs.delete(id);
  }
}

globalThis.onmessage = ({ data }) => {
  if (!data || typeof data !== 'object') return;
  if (data.type === 'cancel' && typeof data.id === 'string') {
    activeJobs.get(data.id)?.abort();
    return;
  }
  if (typeof data.id === 'string' && data.id.length > 0) {
    executeJob(data);
    return;
  }
  send({ type: 'error', id: null, code: 'JXL_OPTIONS', message: 'Expected a job with a non-empty string id.' });
};

send({ type: 'ready' });

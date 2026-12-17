// SPDX-License-Identifier: AGPL-3.0-only
import {documentAssets, normalizeLabel, dataImage} from '../images/assets.mjs';
import {exportFilename, exportFidelity} from '../agent/kernel.mjs';
import {createPaintPNGCodec} from '../draw/paint-png.mjs';
import {decodePaintRaster} from '../images/paint-raster.mjs';
import {traceRgbaToSvg} from '../packages/rapier-tracer/index.mjs';
import {HOSTED_PAINT_PIXELS} from './paint-raster.mjs';

export const SVG_EXPORT_LIMITS = Object.freeze({
  sourceBytes: 4 * 1024 * 1024,
  imageBytes: 4 * 1024 * 1024,
  pixels: HOSTED_PAINT_PIXELS,
});
const MAX_TRACE_SIDE = 1536;
const encoder = new TextEncoder();

function decodeBase64(b64) {
  const clean = b64.includes('%') ? decodeURIComponent(b64) : b64;
  const bin = atob(clean.replace(/\s+/g, ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function parseDataUrl(url) {
  if (typeof url !== 'string' || !/^data:image\//i.test(url)) return null;
  const comma = url.indexOf(',');
  if (comma < 0) return null;
  const header = url.slice(5, comma);
  const mime = header.split(';', 1)[0].toLowerCase();
  const body = url.slice(comma + 1);
  const bytes = /;base64(?:;|$)/i.test(header)
    ? decodeBase64(body)
    : encoder.encode(decodeURIComponent(body));
  return {mime, bytes};
}

function locatePictureUrl(text, source, selectionText) {
  const full = typeof source === 'string' && source.length ? source : text;
  const focus = typeof selectionText === 'string' && selectionText.trim() ? selectionText.trim() : text;
  const docIndex = documentAssets(full);

  const inline = /data:image\/(?:png|jpeg|webp|gif|jxl|svg\+xml)(?:;base64)?,[^\s"'<>)]+/i.exec(focus);
  if (inline) return inline[0];

  if (selectionText) {
    const byKey = docIndex.assets.get(normalizeLabel(focus.replace(/^\[|\]$/g, '')));
    if (byKey?.url) return byKey.url;
  }

  for (const m of focus.matchAll(/!\[([^\]]*)\]\[([^\]\r\n]*)\]|!\[([^\]]+)\](?!\(|\[)|\[([^\]\r\n]+)\]/g)) {
    const candidate = m[2] !== undefined ? (m[2] || m[1]) : (m[3] || m[4]);
    if (!candidate) continue;
    const hit = docIndex.assets.get(normalizeLabel(candidate));
    if (hit?.url) return hit.url;
  }

  const localIndex = focus === full ? docIndex : documentAssets(focus);
  const first = [...localIndex.assets.values()][0] || (!selectionText ? [...docIndex.assets.values()][0] : null);
  return first?.url || null;
}

async function decodeGeneralPng(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 45 || v.getUint32(0) !== 0x89504e47 || v.getUint32(4) !== 0x0d0a1a0a) return null;
  const width = v.getUint32(16), height = v.getUint32(20);
  const bitDepth = bytes[24], colorType = bytes[25], interlace = bytes[28];
  if (bitDepth !== 8 || interlace !== 0 || !width || !height || width * height > SVG_EXPORT_LIMITS.pixels) return null;
  const channels = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}[colorType];
  if (!channels) return null;
  let plte = null, trns = null;
  const idats = [];
  for (let at = 8; at + 12 <= bytes.length;) {
    const len = v.getUint32(at), tag = v.getUint32(at + 4);
    const body = bytes.subarray(at + 8, at + 8 + len);
    if (tag === 0x504c5445) plte = body;
    else if (tag === 0x74524e53) trns = body;
    else if (tag === 0x49444154) idats.push(body);
    else if (tag === 0x49454e44) break;
    at += len + 12;
  }
  if (!idats.length || (colorType === 3 && !plte)) return null;
  const raw = new Uint8Array(await new Response(new Blob(idats).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer());
  const stride = width * channels;
  if (raw.length < (stride + 1) * height) return null;
  const recon = new Uint8Array(stride * height);
  const paeth = (a, b, c) => {
    const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)], srcOff = y * (stride + 1) + 1, dstOff = y * stride, prevOff = (y - 1) * stride;
    for (let x = 0; x < stride; x++) {
      const val = raw[srcOff + x];
      const a = x >= channels ? recon[dstOff + x - channels] : 0;
      const b = y > 0 ? recon[prevOff + x] : 0;
      const c = y > 0 && x >= channels ? recon[prevOff + x - channels] : 0;
      recon[dstOff + x] = (val + (f === 0 ? 0 : f === 1 ? a : f === 2 ? b : f === 3 ? ((a + b) >> 1) : paeth(a, b, c))) & 255;
    }
  }
  if (colorType === 6) return {width, height, data: recon};
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const q = i * 4;
    if (colorType === 3) {
      const idx = recon[i];
      rgba[q] = plte[idx * 3] ?? 0;
      rgba[q + 1] = plte[idx * 3 + 1] ?? 0;
      rgba[q + 2] = plte[idx * 3 + 2] ?? 0;
      rgba[q + 3] = trns && idx < trns.length ? trns[idx] : 255;
    } else if (colorType === 2) {
      rgba[q] = recon[i * 3]; rgba[q + 1] = recon[i * 3 + 1]; rgba[q + 2] = recon[i * 3 + 2]; rgba[q + 3] = 255;
    } else if (colorType === 4) {
      rgba[q] = rgba[q + 1] = rgba[q + 2] = recon[i * 2]; rgba[q + 3] = recon[i * 2 + 1];
    } else {
      rgba[q] = rgba[q + 1] = rgba[q + 2] = recon[i]; rgba[q + 3] = 255;
    }
  }
  return {width, height, data: rgba};
}

function downscaleRgba(rgba, width, height, maxSide = MAX_TRACE_SIDE) {
  const longest = Math.max(width, height);
  if (longest <= maxSide) return {rgba, width, height};
  const scale = maxSide / longest;
  const nw = Math.max(1, Math.round(width * scale)), nh = Math.max(1, Math.round(height * scale));
  const out = new Uint8Array(nw * nh * 4);
  for (let y = 0; y < nh; y++) {
    const sy0 = (y * height) / nh, sy1 = ((y + 1) * height) / nh;
    const iy0 = Math.floor(sy0), iy1 = Math.min(height - 1, Math.floor(sy1));
    for (let x = 0; x < nw; x++) {
      const sx0 = (x * width) / nw, sx1 = ((x + 1) * width) / nw;
      const ix0 = Math.floor(sx0), ix1 = Math.min(width - 1, Math.floor(sx1));
      let r = 0, g = 0, b = 0, a = 0, n = 0;
      for (let yy = iy0; yy <= iy1; yy++) {
        for (let xx = ix0; xx <= ix1; xx++) {
          const p = (yy * width + xx) * 4;
          r += rgba[p]; g += rgba[p + 1]; b += rgba[p + 2]; a += rgba[p + 3]; n++;
        }
      }
      const o = (y * nw + x) * 4;
      out[o] = Math.round(r / n); out[o + 1] = Math.round(g / n); out[o + 2] = Math.round(b / n); out[o + 3] = Math.round(a / n);
    }
  }
  return {rgba: out, width: nw, height: nh};
}

export async function decodeJpegBytes(bytes, {signal} = {}) {
  const {decodeJpegPixels} = await import('../images/jxl/jpeg-scaled-decode.mjs');
  return decodeJpegPixels(bytes, {maxPixels: SVG_EXPORT_LIMITS.pixels, scale: 8, signal});
}

export async function exportSvgFromMarkdown({text, source, selectionText, filename, docKind, signal}) {
  signal?.throwIfAborted();
  const bodyToScan = typeof source === 'string' && source.length ? source : (text || '');
  if (encoder.encode(bodyToScan).byteLength > SVG_EXPORT_LIMITS.sourceBytes) return {reason: 'export_render_unavailable'};
  const url = locatePictureUrl(text || '', source, selectionText);
  if (!url) return {reason: 'export_unavailable'};
  if (url.length > Math.ceil(SVG_EXPORT_LIMITS.imageBytes * 1.5)) return {reason: 'export_render_unavailable'};
  const parsed = parseDataUrl(url);
  if (!parsed) return {reason: 'export_unavailable'};
  if (parsed.bytes.byteLength > SVG_EXPORT_LIMITS.imageBytes) return {reason: 'export_render_unavailable'};

  const name = exportFilename(filename || 'document.md', 'svg');
  const fidelity = exportFidelity('svg', docKind);

  if (parsed.mime === 'image/svg+xml') {
    return {name, mimeType: 'image/svg+xml', bytes: parsed.bytes, fidelity};
  }

  let decoded = null;
  if (parsed.mime === 'image/png') {
    const pngCodec = createPaintPNGCodec();
    decoded = await pngCodec.decode(parsed.bytes).catch(() => null) || await decodeGeneralPng(parsed.bytes);
  } else if (parsed.mime === 'image/jpeg') {
    decoded = await decodeJpegBytes(parsed.bytes, {signal});
  } else if (parsed.mime === 'image/jxl') {
    let binary = '';
    for (let at = 0; at < parsed.bytes.length; at += 16384) binary += String.fromCharCode(...parsed.bytes.subarray(at, at + 16384));
    decoded = await decodePaintRaster('data:image/jxl;base64,' + btoa(binary), {signal}).catch(() => null);
  }
  signal?.throwIfAborted();
  if (!decoded || !(decoded.width > 0 && decoded.height > 0) || decoded.width * decoded.height > SVG_EXPORT_LIMITS.pixels || !decoded.data) {
    return {reason: 'export_render_unavailable'};
  }
  const scaled = downscaleRgba(decoded.data, decoded.width, decoded.height, MAX_TRACE_SIDE);
  const traced = traceRgbaToSvg(scaled.rgba, scaled.width, scaled.height, {colors: 'auto', detail: 'high'});
  let svg = traced.svg;
  if (scaled.width !== decoded.width || scaled.height !== decoded.height) {
    svg = svg.replace(
      `width="${scaled.width}" height="${scaled.height}"`,
      `width="${decoded.width}" height="${decoded.height}"`,
    );
  }
  return {name, mimeType: 'image/svg+xml', bytes: encoder.encode(svg), fidelity};
}

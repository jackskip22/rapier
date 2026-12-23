// SPDX-License-Identifier: AGPL-3.0-only
import {markdownItConstructor} from '../agent/vendor/markdown-runtime.mjs';
import {markdownPlugins} from '../agent/markdown-plugins.mjs';
import {createMarkdownRenderer} from '../kit/render-markdown.mjs';
import {parseMarkdownWork} from '../kit/parse-work.mjs';
import {createRenderer} from '../kit/render-core.mjs';
import {createPandocDialect} from './export-dialect.mjs';
import {_rapierLineStartOffsets, _rapierSourceLineSpan} from './source-facts.mjs';
import {RAPIER_MARKDOWN_SPEC, RAPIER_HIGHLIGHT_COLORS, applyMarkdownSpec, installMarkdownMath, splitOpeningFrontmatter, sourceCharEscaped, parseInkBody, fontFamilyCss, typography} from '../agent/markdown-spec.mjs';
import {installMarkdownImages, dataImage, parseAssetsWork, packAssetIndex} from '../spec/md-assets.mjs';
import {installMarkdownLayout, parseLayout, parseLayoutAttribute, imageStyle, layoutTargets} from '../layout/markdown.mjs';
import {printFont} from '../draw/font.mjs';
import {fontCids, subsetSfnt} from '../draw/font-subset.mjs';

export function installExportWorker(scope) {
  const work = {signal: scope.signal, yield: scope.yield || (() => Promise.resolve())};
  const runtime = {
    window: {markdownit: markdownItConstructor(), ...markdownPlugins}, globalThis: scope,
    RAPIER_MARKDOWN_SPEC: RAPIER_MARKDOWN_SPEC,
    RAPIER_HIGHLIGHT_COLOR_BY_MARKER: Object.fromEntries(Object.entries(RAPIER_HIGHLIGHT_COLORS).map(([color, marker]) => [marker, color])),
    _rapierApplyMarkdownSpec: applyMarkdownSpec,
    _rapierInstallMarkdownMath: installMarkdownMath,
    _rapierSplitOpeningFrontmatter: splitOpeningFrontmatter,
    _rapierSourceCharEscaped: sourceCharEscaped,
    _rapierHighlightAdmitted: () => false,
    _rapierProviders: {math: null, mermaid: null},
    escapeRapierHtmlText: value => String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;'),
  };
  scope.RapierMarkdownSpec = {parseInkBody, fontFamilyCss, typography};
  scope.RapierImageAssets = {installMarkdownImages, configureParser() {}, dataImage};
  scope.RapierMarkdownLayout = {installMarkdownLayout, parseLayout, parseLayoutAttribute, imageStyle, layoutTargets};
  scope.RapierExportFonts = {subsetSfnt};
  const owner = createMarkdownRenderer(runtime);
  owner.initMarkdownIt();
  const parser = owner.parser();
  let tokens = null, segments = null, value = null, input = null, parts = [], at = 0;
  const weight = token => (token.content?.length || 0) + (token.attrs || []).reduce((sum, pair) => sum + String(pair[1]).length, 0) +
    (token.children || []).reduce((sum, child) => sum + weight(child), 0);
  const segWeight = seg => typeof seg === 'string' ? seg.length : (seg.tokens || []).reduce((sum, t) => sum + weight(t), 0);
  const send = () => {
    if (value !== null) {
      if (at >= value.length) { scope.postMessage({done: true, value: true}); value = null; return; }
      const start = at; at = Math.min(value.length, at + 65536);
      scope.postMessage({text: value.slice(start, at), fraction: at / value.length}); return;
    }
    if (segments !== null) {
      if (at >= segments.length) { scope.postMessage({done: true, assembled: true}); segments = null; return; }
      const start = at; let chars = 0;
      do { chars += segWeight(segments[at++]); } while (at < segments.length && at - start < 256 && chars < 32768);
      scope.postMessage({segments: segments.slice(start, at), fraction: at / segments.length}); return;
    }
    if (at >= tokens.length) { scope.postMessage({done: true}); tokens = null; return; }
    const start = at; let chars = 0;
    do { chars += weight(tokens[at++]); } while (at < tokens.length && at - start < 128 && chars < 16384);
    scope.postMessage({tokens: tokens.slice(start, at), fraction: at / tokens.length});
  };
  const parse = async (source, env) => {
    const tokens = await parseMarkdownWork(parser, source, env, work);
    scope.postMessage({progress: 1});
    return tokens;
  };
  let serial = Promise.resolve();
  scope.onmessage = event => { serial = serial.then(() => receive(event)); return serial; };
  const receive = async event => {
    work.signal?.throwIfAborted();
    try {
      let data = event.data || {};
      if (data.next) { if (tokens || segments !== null || value !== null) send(); return; }
      if (data.operation === 'begin') { input = data; parts = []; return; }
      if (data.operation === 'part') { if (input) parts.push(data.text); return; }
      if (data.operation === 'finish') { if (!input) return; data = {...input, source: parts.join('')}; parts = []; input = null; }
      const source = String(data.source || '');
      at = 0;
      if (data.kind === 'pandoc' || data.kind === 'semantic-markdown') {
        const body = splitOpeningFrontmatter(source).body, blocks = await parse(body, {});
        let completed = 0, last = performance.now();
        const dialect = createPandocDialect(parser, size => {
          completed += size;
          if (performance.now() - last >= 24) {
            last = performance.now(); scope.postMessage({fraction: .3 + .4 * completed / Math.max(1, body.length)});
          }
        });
        value = data.kind === 'semantic-markdown' ? dialect.semanticText(source) : dialect.exportText(source, blocks);
        scope.postMessage({value: true}); return;
      }
      if (data.kind === 'destinations') {
        const reader = createRenderer({globalThis: scope, md: parser, _rapierLineStartOffsets, _rapierSourceLineSpan,
          _rapierSourceCharEscaped: sourceCharEscaped, _rapierMarkdownEnvironment: () => ({})});
        scope.postMessage({result: reader._rapierImageDestinations(source, url => !!dataImage(url))}); return;
      }
      if (data.kind === 'assets') {
        const bodyOffset = splitOpeningFrontmatter(source).bodyOffset;
        const index = await parseAssetsWork(source, source.includes(']:') ? parser : null, bodyOffset, work);
        scope.postMessage({result: {packet: packAssetIndex(index, bodyOffset), bodyOffset}});
        return;
      }
      if (data.kind === 'pdf-font') {
        const payload = data.payload || {};
        const raw = payload.bytes instanceof Uint8Array ? payload.bytes : new Uint8Array(payload.bytes);
        const font = await printFont(raw, String(payload.text ?? ''), payload.face || {});
        const outBytes = font.bytes instanceof Uint8Array ? font.bytes : new Uint8Array(font.bytes);
        const cids = font.axes.length ? null : fontCids(outBytes);
        const transfer = outBytes.byteOffset === 0 && outBytes.byteLength === outBytes.buffer.byteLength ? [outBytes.buffer] : [];
        scope.postMessage({result: {bytes: outBytes, axes: font.axes, style: font.style, postscriptName: font.postscriptName, subset: font.subset, cids}}, transfer);
        return;
      }
      if (data.kind === 'utf8') {
        const bytes = new TextEncoder().encode(source);
        scope.postMessage({result: {bytes}}, [bytes.buffer]);
        return;
      }
      if (data.kind === 'sha256') {
        const bytes = new TextEncoder().encode(source);
        const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes));
        const hex = Array.from(digest, b => b.toString(16).padStart(2, '0')).join('');
        scope.postMessage({result: {hex}});
        return;
      }
      if (data.kind === 'deflate') {
        const buffers = data.payload?.buffers || [];
        const out = [], transfers = [];
        for (const item of buffers) {
          work.signal?.throwIfAborted();
          const view = item instanceof Uint8Array ? item : new Uint8Array(item);
          const stream = new globalThis.Blob([view]).stream().pipeThrough(new globalThis.CompressionStream('deflate'));
          const packed = new Uint8Array(await new globalThis.Response(stream).arrayBuffer());
          out.push(packed);
          transfers.push(packed.buffer);
        }
        scope.postMessage({result: {buffers: out}}, transfers);
        return;
      }
      if (data.kind === 'docx-pack') {
        const result = await packDocxInWorker(source, data.payload, work);
        scope.postMessage({result}, result.transfers || []);
        return;
      }
      if (data.kind === 'pdf-write') {
        const bytes = await writePdfInWorker(source, data.payload, work);
        scope.postMessage({result: {bytes}}, [bytes.buffer]);
        return;
      }
      const env = data.page ? {rapierPage: true} : {};
      const parsedTokens = await parse(source, env);
      if (env.footnotes?.list) env.footnotes.list = env.footnotes.list.map(({tokens, ...note}) => note);
      delete env.__rapierInlineCandidates;
      delete env.__rapierFootnoteDefinitions;
      if (data.assemble) {
        const renderEnv = {...env, rapierImagePresentation: data.imagePresentation === true, rapierPassive: data.passive === true};
        segments = owner._rapierAssembleWorkerBlocks(parsedTokens, renderEnv);
        tokens = null;
        scope.postMessage({env, count: segments.length, assembled: true});
      } else {
        segments = null;
        tokens = parsedTokens;
        scope.postMessage({env, count: tokens.length});
      }
    } catch (error) { scope.postMessage({error: String(error?.message || error)}); }
  };
}


let workerCrcTable = null;
function workerCrc32(bytes, crc = 0) {
  if (!workerCrcTable) {
    workerCrcTable = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      workerCrcTable[i] = c >>> 0;
    }
  }
  let c = (crc ^ 0xffffffff) >>> 0;
  for (let i = 0; i < bytes.length; i++) c = workerCrcTable[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

async function workerSha256Hex(bytes) {
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes));
  let out = '';
  for (let i = 0; i < digest.length; i++) out += digest[i].toString(16).padStart(2, '0');
  return out;
}

function workerEscapeXml(text) {
  return String(text ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function workerObfuscateFont(bytes, key) {
  const hex = key.replace(/[{}-]/g, '');
  const mask = new Uint8Array(16);
  for (let i = 0; i < 16; i++) mask[15 - i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  const out = new Uint8Array(bytes.length);
  out.set(bytes);
  for (let i = 0; i < 32 && i < out.length; i++) out[i] ^= mask[i & 15];
  return out;
}

async function workerRecoveryRecord(fullSource, limitBytes, equations, work) {
  const enc = new TextEncoder(), bytes = enc.encode(fullSource);
  const maxPacked = Math.floor((limitBytes - 512) * .75);
  const reader = new globalThis.Blob([bytes]).stream().pipeThrough(new globalThis.CompressionStream('gzip')).getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      work.signal?.throwIfAborted();
      const {value, done} = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxPacked) {
        await reader.cancel().catch(() => {});
        const err = new Error('DOCX recovery limit');
        err.code = 'docx_recovery_limit';
        throw err;
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const packed = new Uint8Array(total);
  let pos = 0;
  for (const chunk of chunks) { packed.set(chunk, pos); pos += chunk.byteLength; }
  const b64Parts = [];
  for (let at = 0; at < packed.length; at += 49152) {
    let bin = '';
    const sub = packed.subarray(at, at + 49152);
    for (let i = 0; i < sub.length; i++) bin += String.fromCharCode(sub[i]);
    b64Parts.push(globalThis.btoa(bin));
  }
  return JSON.stringify({gzip: b64Parts.join(''), sha256: await workerSha256Hex(bytes), ...(equations?.length ? {equations} : {})});
}

async function packDocxInWorker(canonical, p, work) {
  const enc = new TextEncoder();
  let recovery = null;
  const canonicalBytes = p.carrySource ? enc.encode(canonical) : null;
  if (p.carrySource) {
    try {
      recovery = await workerRecoveryRecord((p.bom ? '\﻿' : '') + canonical, p.limits.recoveryBytes, p.equations, work);
    } catch (err) {
      if (err?.code !== 'docx_recovery_limit') throw err;
    }
    const pictures = p.media.reduce((sum, row) => sum + row.bytes.byteLength, 0);
    if (recovery && pictures + canonicalBytes.length + recovery.length * 2 + p.documentXml.length + 1048576 > p.limits.archiveBytes) recovery = null;
  }
  const carryRecovery = recovery !== null;
  const entries = [
    {name: '[Content_Types].xml', bytes: enc.encode(carryRecovery ? p.contentTypesWithRecovery : p.contentTypesWithoutRecovery)},
    {name: '_rels/.rels', bytes: enc.encode(carryRecovery ? p.packageRelsWithRecovery : p.packageRelsWithoutRecovery)},
    {name: 'word/document.xml', bytes: enc.encode(p.documentXml)},
    {name: 'word/_rels/document.xml.rels', bytes: enc.encode(carryRecovery ? p.mainRelsWithRecovery : p.mainRelsWithoutRecovery)},
    {name: 'word/styles.xml', bytes: enc.encode(p.stylesXml)},
    {name: 'word/numbering.xml', bytes: enc.encode(p.numberingXml)},
  ];
  if (p.fontTableXml) {
    entries.push({name: 'word/fontTable.xml', bytes: enc.encode(p.fontTableXml)});
    entries.push({name: 'word/_rels/fontTable.xml.rels', bytes: enc.encode(p.fontTableRelsXml)});
    for (const f of p.fontFiles) {
      const raw = f.bytes instanceof Uint8Array ? f.bytes : new Uint8Array(f.bytes);
      entries.push({name: f.name, bytes: f.obfuscateKey ? workerObfuscateFont(raw, f.obfuscateKey) : raw});
    }
  }
  if (p.settingsXml) entries.push({name: 'word/settings.xml', bytes: enc.encode(p.settingsXml)});
  for (const n of p.noteExtras) {
    entries.push({name: 'word/' + n.kind + '.xml', bytes: enc.encode(n.xml)});
    if (n.relsXml) entries.push({name: 'word/_rels/' + n.kind + '.xml.rels', bytes: enc.encode(n.relsXml)});
  }
  if (p.headerXml) {
    entries.push({name: 'word/header1.xml', bytes: enc.encode(p.headerXml)});
    entries.push({name: 'word/_rels/header1.xml.rels', bytes: enc.encode(p.headerRelsXml)});
  }
  if (p.footerXml) entries.push({name: 'word/footer1.xml', bytes: enc.encode(p.footerXml)});
  if (p.commentsXml) {
    entries.push({name: 'word/comments.xml', bytes: enc.encode(p.commentsXml)});
    entries.push({name: 'word/commentsExtended.xml', bytes: enc.encode(p.commentsExtendedXml)});
    if (p.commentRelsXml) entries.push({name: 'word/_rels/comments.xml.rels', bytes: enc.encode(p.commentRelsXml)});
  }
  if (p.coreXml) entries.push({name: 'docProps/core.xml', bytes: enc.encode(p.coreXml)});
  entries.push({name: 'docProps/app.xml', bytes: enc.encode(p.appXml)});
  if (carryRecovery) {
    const escapedRecovery = workerEscapeXml(recovery);
    entries.push({name: 'customXml/item1.xml', bytes: enc.encode('<?xml version="1.0" encoding="UTF-8"?><rapier:recovery xmlns:rapier="' + p.nsRapier + '">' + escapedRecovery + '</rapier:recovery>')});
    entries.push({name: 'customXml/itemProps1.xml', bytes: enc.encode(p.itemPropsXml)});
    entries.push({name: 'customXml/_rels/item1.xml.rels', bytes: enc.encode(p.itemRelsXml)});
    entries.push({name: 'docProps/custom.xml', bytes: enc.encode('<?xml version="1.0" encoding="UTF-8"?><Properties xmlns="' + p.nsCustom + '" xmlns:vt="' + p.nsVt + '"><property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="2" name="RapierMarkdown"><vt:lpwstr>' + escapedRecovery + '</vt:lpwstr></property></Properties>')});
  }
  for (const m of p.media) entries.push({name: m.name, bytes: m.bytes instanceof Uint8Array ? m.bytes : new Uint8Array(m.bytes)});
  let nativeXmlBytes = 0;
  for (const entry of entries) if (/\.(?:xml|rels)$/.test(entry.name)) {
    const carrier = entry.name === 'customXml/item1.xml' || entry.name === 'docProps/custom.xml';
    if (!carrier) nativeXmlBytes += entry.bytes.length;
    if (entry.bytes.length > (carrier ? p.limits.recoveryBytes : p.limits.xmlBytes) || nativeXmlBytes > p.limits.totalXmlBytes) {
      return {errorCode: 'docx_too_large', errorMessage: 'This document is too large for a Word file. Use fewer or smaller pictures, or export a PDF or an HTML page.'};
    }
  }
  let storedSize = 22;
  for (const entry of entries) storedSize += 76 + 2 * enc.encode(entry.name).length + entry.bytes.length;
  if (storedSize > p.limits.archiveBytes) return {errorCode: 'docx_too_large', errorMessage: 'DOCX exceeds 128 MiB.'};
  if (typeof p.finalDocXml === 'string') {
    const at = entries.findIndex(entry => entry.name === 'word/document.xml');
    entries[at] = {name: entries[at].name, bytes: enc.encode(p.finalDocXml)};
  }
  if (p.carrySource) {
    const fullSource = (p.bom ? '\﻿' : '') + canonical;
    const sourceBytes = enc.encode(fullSource);
    if (sourceBytes.length > p.limits.archiveBytes || fullSource.includes('\u0000') || new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(sourceBytes) !== fullSource) {
      return {errorCode: 'docx_source_invalid', errorMessage: 'DOCX source is not an admitted UTF-8 document.'};
    }
    const parts = [];
    for (const entry of [...entries].sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
      work.signal?.throwIfAborted();
      parts.push({name: entry.name, bytes: entry.bytes.length, sha256: await workerSha256Hex(entry.bytes)});
    }
    const record = JSON.stringify({format: 'md-source:v1', source: fullSource, sha256: await workerSha256Hex(sourceBytes), parts, ...(p.equations?.length ? {equations: p.equations} : {})});
    entries.push({name: p.docxSourcePath, bytes: enc.encode(record)});
  }
  const transfers = [];
  for (const entry of entries) {
    work.signal?.throwIfAborted();
    entry.crc = workerCrc32(entry.bytes);
    if (entry.bytes.byteOffset === 0 && entry.bytes.byteLength === entry.bytes.buffer.byteLength) transfers.push(entry.bytes.buffer);
  }
  return {entries, transfers};
}

function workerWillFont(markers, advance = 500) {
  const scalars = Array.from(new Set(markers.flatMap(marker => Array.from(marker, ch => ch.codePointAt(0)))));
  const order = scalars.filter(code => code < 0x10000).sort((a, b) => a - b)
    .concat(scalars.filter(code => code >= 0x10000).sort((a, b) => b - a));
  const count = order.length + 1;
  const u16 = v => [(v >> 8) & 255, v & 255];
  const u32 = v => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
  const cat = (...parts) => parts.flat(Infinity);
  const groups = pairs => pairs.reduce((out, [code, glyph]) => {
    const last = out.at(-1);
    if (last && code === last.end + 1 && glyph === last.glyph + code - last.start) last.end = code;
    else out.push({start: code, end: code, glyph});
    return out;
  }, []);
  const pairs = order.map((code, index) => [code, index + 1]).sort((a, b) => a[0] - b[0]);
  const segments = groups(pairs.filter(([code]) => code < 0xffff))
    .map(g => [g.start, g.end, (g.glyph - g.start) & 0xffff]).concat([[0xffff, 0xffff, 1]]);
  const wide = groups(pairs);
  let power = 1, select = 0;
  while (power * 2 <= segments.length) { power *= 2; select++; }
  const narrow = cat(u16(4), u16(16 + segments.length * 8), u16(0), u16(segments.length * 2), u16(power * 2), u16(select),
    u16(segments.length * 2 - power * 2), segments.map(s => u16(s[1])), u16(0), segments.map(s => u16(s[0])),
    segments.map(s => u16(s[2])), segments.map(() => u16(0)));
  const full = cat(u16(12), u16(0), u32(16 + wide.length * 12), u32(0), u32(wide.length), wide.map(g => cat(u32(g.start), u32(g.end), u32(g.glyph))));
  const cmap = narrow.length <= 0xffff
    ? cat(u16(0), u16(2), u16(3), u16(1), u32(20), u16(3), u16(10), u32(20 + narrow.length), narrow, full)
    : cat(u16(0), u16(1), u16(3), u16(10), u32(12), full);
  const bounds = [0, -400, 10, 0];
  const outline = cat(u16(1), bounds.map(u16), u16(2), u16(0), [1, 1, 1], u16(0), u16(10), u16(-5), u16(bounds[1]), u16(bounds[3] - bounds[1]), u16((bounds[1] - bounds[3]) / 2), [0]);
  const utf16 = text => Array.from(text, ch => u16(ch.charCodeAt(0)));
  const names = [[1, 'RapierWillCarrier'], [2, 'Regular'], [4, 'RapierWillCarrier Regular'], [6, 'RapierWillCarrier-Regular']];
  let offset = 0;
  const glyfBytes = new Uint8Array(count * outline.length);
  const outlineArr = Uint8Array.from(outline);
  for (let i = 0; i < count; i++) glyfBytes.set(outlineArr, i * outlineArr.length);
  const hmtxBytes = new Uint8Array(count * 4);
  for (let i = 0; i < count; i++) { hmtxBytes[i * 4] = (advance >> 8) & 255; hmtxBytes[i * 4 + 1] = advance & 255; }
  const locaBytes = new Uint8Array((count + 1) * 4);
  for (let i = 0; i <= count; i++) {
    const v = i * outlineArr.length;
    locaBytes[i * 4] = (v >>> 24) & 255; locaBytes[i * 4 + 1] = (v >>> 16) & 255; locaBytes[i * 4 + 2] = (v >>> 8) & 255; locaBytes[i * 4 + 3] = v & 255;
  }
  const tables = {
    'OS/2': Uint8Array.from(cat(u16(4), u16(advance), u16(400), u16(5), u16(0), u16(650), u16(600), u16(0), u16(75), u16(650), u16(600), u16(0), u16(350),
      u16(50), u16(300), u16(0), new Array(10).fill(0), u32(0), u32(0), u32(0), u32(0), [78, 79, 78, 69], u16(0x40),
      u16(order.find(code => code < 0xffff) || 0x20), u16(order.filter(code => code < 0xffff).pop() || 0x20), u16(500), u16(-500), u16(0),
      u16(500), u16(500), u32(1), u32(0), u16(500), u16(700), u16(0), u16(32), u16(0))),
    cmap: Uint8Array.from(cmap),
    glyf: glyfBytes,
    head: Uint8Array.from(cat(u32(0x00010000), u32(0x00010000), u32(0), u32(0x5f0f3cf5), u16(1), u16(1000), new Array(16).fill(0), bounds.map(u16),
      u16(0), u16(8), u16(2), u16(1), u16(0))),
    hhea: Uint8Array.from(cat(u32(0x00010000), u16(500), u16(-500), u16(0), u16(advance), u16(0), u16(advance - 10), u16(10), u16(1), u16(0), u16(0), new Array(8).fill(0), u16(0), u16(count))),
    hmtx: hmtxBytes,
    loca: locaBytes,
    maxp: Uint8Array.from(cat(u32(0x00010000), u16(count), u16(3), u16(1), u16(0), u16(0), u16(2), new Array(16).fill(0))),
    name: Uint8Array.from(cat(u16(0), u16(names.length), u16(6 + names.length * 12),
      names.map(([id, text]) => { const at = offset; offset += text.length * 2; return cat(u16(3), u16(1), u16(0x409), u16(id), u16(text.length * 2), u16(at)); }),
      names.map(([, text]) => utf16(text)))),
    post: Uint8Array.from(cat(u32(0x00030000), u32(0), u16(-100), u16(50), new Array(20).fill(0))),
  };
  const tags = Object.keys(tables).sort();
  const padded = bytes => {
    if (bytes.length % 4 === 0) return bytes;
    const out = new Uint8Array(bytes.length + (4 - bytes.length % 4));
    out.set(bytes);
    return out;
  };
  const sum = bytes => {
    let total = 0;
    for (let at = 0; at < bytes.length; at += 4) total = (total + ((bytes[at] << 24 | (bytes[at + 1] || 0) << 16 | (bytes[at + 2] || 0) << 8 | (bytes[at + 3] || 0)) >>> 0)) >>> 0;
    return total;
  };
  const paddedTables = Object.fromEntries(tags.map(t => [t, padded(tables[t])]));
  let place = 12 + tags.length * 16;
  const directory = Uint8Array.from(cat(...tags.map(tag => {
    const at = place;
    place += paddedTables[tag].length;
    return cat([...tag].map(ch => ch.charCodeAt(0)), u32(sum(paddedTables[tag])), u32(at), u32(tables[tag].length));
  })));
  let tableSelect = 0;
  while (2 << tableSelect <= tags.length) tableSelect++;
  const header = Uint8Array.from(cat(u32(0x00010000), u16(tags.length), u16((1 << tableSelect) * 16), u16(tableSelect), u16(tags.length * 16 - (1 << tableSelect) * 16)));
  const file = new Uint8Array(place);
  file.set(header, 0);
  file.set(directory, 12);
  let cursor = 12 + directory.length;
  let headAt = 0;
  for (const tag of tags) {
    if (tag === 'head') headAt = cursor;
    file.set(paddedTables[tag], cursor);
    cursor += paddedTables[tag].length;
  }
  const checkAdjustment = (0xb1b0afba - sum(file)) >>> 0;
  file.set(u32(checkAdjustment), headAt + 8);
  return {family: 'RapierWillCarrier', bytes: file, size: 2, codes: order, bounds};
}

function workerPrintSlots(text, rtl, segmenter) {
  const pieces = [];
  let scalars = 0, count = 0;
  for (const {segment} of segmenter.segment(text)) {
    const dir = /[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]/u.test(segment) ? 'r' : /\p{L}/u.test(segment) ? 'l' : '';
    const cluster = {from: scalars, length: Array.from(segment).length}, last = pieces.at(-1);
    scalars += cluster.length; count++;
    if (last && (!dir || !last.dir || last.dir === dir)) { last.glyphTextThreadThresholds.push(cluster); last.dir ||= dir; }
    else pieces.push({dir, glyphTextThreadThresholds: [cluster]});
  }
  const slots = new Array(scalars);
  let slot = 0;
  for (const piece of rtl ? pieces.reverse() : pieces) {
    for (const cluster of (piece.dir || (rtl ? 'r' : 'l')) === 'r' ? piece.glyphTextThreadThresholds.reverse() : piece.glyphTextThreadThresholds) {
      slots.fill(slot++, cluster.from, cluster.from + cluster.length);
    }
  }
  return {slots, count};
}

async function writePdfInWorker(canonical, p, work) {
  const encoder = new TextEncoder(), encode = value => encoder.encode(value);
  const fail = code => { throw Object.assign(new Error(code), {code}); };
  const segmenter = new Intl.Segmenter(undefined, {granularity: 'grapheme'});
  const fontPool = p.fonts.map(f => ({
    ...f,
    bytes: f.bytes ? (f.bytes instanceof Uint8Array ? f.bytes : new Uint8Array(f.bytes)) : null,
    glyph: code => code === 32 ? (f.spaceGlyph || 0) : 0,
  }));
  const nodePool = new Map();
  const nodeOf = id => {
    let n = nodePool.get(id);
    if (!n) { n = {id}; nodePool.set(id, n); }
    return n;
  };
  const imagePool = p.sharedImages.map(im => ({
    width: im.width,
    height: im.height,
    rgb: im.rgb instanceof Uint8Array ? im.rgb : new Uint8Array(im.rgb),
    alpha: im.alpha instanceof Uint8Array ? im.alpha : new Uint8Array(im.alpha),
  }));
  const hydrateDrawings = list => (list || []).map(d => ({
    ...d,
    sequence: d.sequence.map(piece => piece.imageId != null ? {...piece, image: imagePool[piece.imageId]} : piece),
  }));
  const textPages = p.textPages.map(page => page.map(run => ({
    ...run,
    tags: (run.tags || []).map(t => ({node: nodeOf(t.nodeId), role: t.role})),
    parts: run.parts ? run.parts.map(part => ({...part, font: part.fontId != null ? fontPool[part.fontId] : null})) : undefined,
  })));
  const vectorPages = (p.vectorPages || []).map(hydrateDrawings);
  const backdrop = p.backdrop ? hydrateDrawings(p.backdrop) : null;
  const pages = p.pages;
  const {linkPages = [], bom = false, filename, title, width, height, margins, pixelWidth, pixelHeight, pageNumbers, maxBytes, digestPlaceholder} = p;
  const allText = textPages.flatMap(page => page.map(run => run.text));
  const glyphs = new Set();
  for (const line of allText) for (const ch of line) {
    glyphs.add(ch);
    if (glyphs.size > 65000) fail('pdf_text_glyph_limit');
  }
  const font = workerWillFont(allText, 500);
  const concat = parts => {
    const length = parts.reduce((sum, part) => sum + part.length, 0), bytes = new Uint8Array(length);
    let at = 0; for (const part of parts) { bytes.set(part, at); at += part.length; } return bytes;
  };
  const compressed = async bytes => {
    work.signal?.throwIfAborted();
    const pipe = new globalThis.Blob([bytes]).stream().pipeThrough(new globalThis.CompressionStream('deflate'));
    return new Uint8Array(await new globalThis.Response(pipe).arrayBuffer());
  };
  const objects = [null, null, null];
  let used = 0;
  const put = (id, bytes) => {
    bytes = typeof bytes === 'string' ? encode(bytes) : bytes;
    used += bytes.length + 32; if (used > maxBytes) fail('export_too_large'); objects[id] = bytes; return id;
  };
  const add = bytes => { objects.push(null); return put(objects.length - 1, bytes); };
  const stream = (dict, bytes) => add(concat([encode('<<' + dict + ' /Length ' + bytes.length + '>>\nstream\n'), bytes, encode('\nendstream')]));
  const hex = value => Array.from({length: value.length}, (_, index) => value.charCodeAt(index).toString(16).padStart(4, '0')).join('');
  const literal = value => '(' + String(value).replace(/[\\()\r\n]/g, ch => ({'\\': '\\\\', '(': '\\(', ')': '\\)', '\r': '\\r', '\n': '\\n'}[ch])) + ')';
  const source = encoder.encode((bom ? '\﻿' : '') + canonical);
  const embedded = stream('/Type /EmbeddedFile /Subtype /text#2Fmarkdown /Params <</Size ' + source.length + '>> /Filter /FlateDecode', await compressed(source));
  const file = add('<< /Type /Filespec /F ' + literal(String(filename).replace(/[^\x20-\x7e]/g, '_')) + ' /UF <feff' + hex(filename) + '> /AFRelationship /Source /EF << /F ' + embedded + ' 0 R /UF ' + embedded + ' 0 R >> >>');
  for (const page of textPages) for (const run of page) {
    let previous = null;
    for (const part of run.parts || []) {
      part.unicode = part.text.normalize('NFC'); part.actual = part.text.replace(/\u00ad/g, '');
      if (part.font && /^ +$/.test(part.text) && previous) {
        if (previous.font && /[\p{Script=Hebrew}]/u.test(previous.text) && previous.font.glyph(32)) {
          part.font = previous.font; part.glyph = previous.font.glyph(32); previous = part;
        } else {
          if (previous.font) previous.unicode += part.text; else previous.text += part.text;
          previous.actual += part.actual;
          const right = Math.max(previous.x + previous.width, part.x + part.width);
          if (!previous.font) previous.x = Math.min(previous.x, part.x);
          previous.width = right - previous.x; part.unicode = '';
        }
      } else if (part.text !== '\u00ad') previous = part;
    }
    if (previous && !run.carrier && !run.parts?.at(-1)?.soft && previous === run.parts?.findLast(part => part.text.trim() && part.text !== '\u00ad')) {
      if (previous.font) {
        let ending = previous;
        const tail = [];
        for (let at = run.parts.indexOf(previous); at >= 0; at--) {
          const part = run.parts[at];
          if (part.font && !part.unicode) continue;
          if (part.font !== previous.font) break;
          tail.push(part);
        }
        if (tail.some(part => /\p{Script=Hebrew}/u.test(part.text))) ending = tail.reduce((a, b) => a.x > b.x ? a : b);
        ending.unicode += '\n';
      } else previous.copyEnd = '\n';
    }
  }
  const codes = new Map(font.codes.map((code, index) => [code, index + 1]));
  const rows = font.codes.map((code, index) => '<' + (index + 1).toString(16).padStart(4, '0') + '> <' + hex(String.fromCodePoint(code)) + '>');
  const fallbackCharacters = (part, carrier) => {
    const characters = Array.from(part.text);
    if (!carrier && !/[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]/u.test([...part.text.trimEnd()].at(-1) || '')) {
      let suffix = part.copyEnd || '';
      while (characters.length > 1 && characters.at(-1) === ' ') suffix = characters.pop() + suffix;
      if (suffix && characters.length) characters[characters.length - 1] += suffix;
    }
    return characters;
  };
  const fallbackIds = font.codes.map((_, index) => index + 1);
  for (const page of textPages) for (const run of page) for (const part of run.parts || [run]) if (!part.font)
    for (const character of fallbackCharacters(part, run.carrier)) if ([...character].length > 1 && !codes.has(character)) {
      const code = rows.length + 1; if (code > 65535) fail('pdf_text_glyph_limit');
      codes.set(character, code); fallbackIds.push(codes.get(character.codePointAt(0)));
      rows.push('<' + code.toString(16).padStart(4, '0') + '> <' + hex(character) + '>');
    }
  let cmap = '/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /RapierText def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <ffff>\nendcodespacerange\n';
  for (let at = 0; at < rows.length; at += 100) cmap += Math.min(100, rows.length - at) + ' beginbfchar\n' + rows.slice(at, at + 100).join('\n') + '\nendbfchar\n';
  cmap += 'endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend';
  const mapping = stream('/Filter /FlateDecode', await compressed(encode(cmap)));
  const fontFile = stream('/Length1 ' + font.bytes.length + ' /Filter /FlateDecode', await compressed(font.bytes));
  const descriptor = add('<< /Type /FontDescriptor /FontName /RapierText /Flags 4 /FontBBox [' + font.bounds.join(' ') + '] /ItalicAngle 0 /Ascent 500 /Descent -500 /CapHeight 500 /StemV 80 /FontFile2 ' + fontFile + ' 0 R >>');
  const fallbackMap = new Uint8Array((fallbackIds.length + 1) * 2);
  fallbackIds.forEach((id, index) => { fallbackMap[(index + 1) * 2] = id >> 8; fallbackMap[(index + 1) * 2 + 1] = id & 255; });
  const fallbackGlyphs = stream('/Filter /FlateDecode', await compressed(fallbackMap));
  const descendant = add('<< /Type /Font /Subtype /CIDFontType2 /BaseFont /RapierText /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor ' + descriptor + ' 0 R /DW 500 /CIDToGIDMap ' + fallbackGlyphs + ' 0 R >>');
  const type = add('<< /Type /Font /Subtype /Type0 /BaseFont /RapierText /Encoding /Identity-H /DescendantFonts [' + descendant + ' 0 R] /ToUnicode ' + mapping + ' 0 R >>');
  const carrierDescriptor = add('<< /Type /FontDescriptor /FontName /RapierWillCarrier /Flags 4 /FontBBox [' + font.bounds.join(' ') + '] /ItalicAngle 0 /Ascent 500 /Descent -500 /CapHeight 500 /StemV 80 /FontFile2 ' + fontFile + ' 0 R >>');
  const carrierDescendant = add('<< /Type /Font /Subtype /CIDFontType2 /BaseFont /RapierWillCarrier /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor ' + carrierDescriptor + ' 0 R /DW 500 /CIDToGIDMap /Identity >>');
  const carrierType = add('<< /Type /Font /Subtype /Type0 /BaseFont /RapierWillCarrier /Encoding /Identity-H /DescendantFonts [' + carrierDescendant + ' 0 R] /ToUnicode ' + mapping + ' 0 R >>');
  const numberFont = pageNumbers ? add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>') : null;
  const kids = pages.map(() => { objects.push(null); return objects.length - 1; }), decimal = value => Number(value.toFixed(4));
  const nativeFonts = new Map(), nativeEntries = [], fontFiles = new Map();
  const glyphKey = part => part.glyph + ':' + part.unicode + ':' + decimal(part.width / part.size / (part.scaleX || 1));
  for (const page of textPages) for (const run of page) for (const part of run.parts || []) if (part.font && part.unicode) {
    const key = glyphKey(part), cff = part.font.outline === 'cff';
    const cid = cff ? part.font.cids?.[part.glyph] ?? part.glyph : null;
    let variants = nativeFonts.get(part.font);
    if (!variants) { variants = []; nativeFonts.set(part.font, variants); }
    let entry = variants.find(e => !cff || !e.rows.some(row => row.code === cid && glyphKey(row) !== key));
    if (!entry) {
      entry = {font: part.font, name: '/Fn' + nativeEntries.length, codes: new Map(), rows: []};
      variants.push(entry); nativeEntries.push(entry);
    }
    if (!entry.codes.has(key)) {
      const code = cff ? cid : entry.rows.length + 1;
      if (code > 65535) fail('pdf_text_glyph_limit');
      entry.codes.set(key, code); entry.rows.push({...part, code});
    }
    part.pdfFont = entry;
  }
  const nativeResources = [], fontNames = new Map();
  for (const entry of nativeEntries) {
    work.signal?.throwIfAborted();
    const face = entry.font, scale = 1000 / face.units;
    if (!fontNames.has(face)) {
      const prefix = face.asset.subset ? fontNames.size.toString(26).padStart(6, '0').replace(/[0-9a-p]/g, c => String.fromCharCode(65 + parseInt(c, 26))) + '+' : '';
      fontNames.set(face, prefix + (face.asset.postscriptName || 'Rapier' + entry.name.slice(1) + '-' + face.asset.family + (face.weight >= 550 || /bold/i.test(face.asset.style || '') ? '-Bold' : '')).replace(/[^a-z0-9-]/gi, ''));
    }
    const name = fontNames.get(face);
    let unicode = '/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /' + name + 'Unicode def\n/CMapType 2 def\n1 begincodespacerange\n' + (face.type3 ? '<00> <ff>' : '<0000> <ffff>') + '\nendcodespacerange\n';
    for (let at = 0; at < entry.rows.length; at += 100) { const r = entry.rows.slice(at, at + 100); unicode += r.length + ' beginbfchar\n' + r.map(row => '<' + row.code.toString(16).padStart(face.type3 ? 2 : 4, '0') + '> <' + hex(row.unicode) + '>').join('\n') + '\nendbfchar\n'; }
    unicode += 'endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend';
    const mapObj = stream('/Filter /FlateDecode', await compressed(encode(unicode)));
    if (face.type3) {
      if (entry.rows.length > 255) fail('pdf_text_glyph_limit');
      const widths = entry.rows.map(row => decimal(row.width / row.size / (row.scaleX || 1) * 1000));
      const paths = [];
      for (let index = 0; index < entry.rows.length; index++) {
        const row = entry.rows[index], drawing = widths[index] + ' 0 d0\n' + face.commands;
        paths[index] = '/g' + row.code + ' ' + stream('/Filter /FlateDecode', await compressed(encode(drawing))) + ' 0 R';
      }
      const t3 = add('<< /Type /Font /Subtype /Type3 /Name /' + name + ' /FontBBox [' + face.bbox.join(' ') + '] /FontMatrix [.001 0 0 .001 0 0] /CharProcs << ' + paths.join(' ') + ' >> /Encoding << /Type /Encoding /Differences [1 ' + entry.rows.map(row => '/g' + row.code).join(' ') + '] >> /FirstChar 1 /LastChar ' + entry.rows.length + ' /Widths [' + widths.join(' ') + '] /Resources << >> /ToUnicode ' + mapObj + ' 0 R >>');
      nativeResources.push(entry.name + ' ' + t3 + ' 0 R'); continue;
    }
    let desc = fontFiles.get(face);
    if (!desc) {
      const fStream = stream((face.outline === 'cff' ? '/Subtype /OpenType ' : '/Length1 ' + face.bytes.length) + ' /Filter /FlateDecode', await compressed(face.bytes));
      desc = add('<< /Type /FontDescriptor /FontName /' + name + ' /Flags ' + (face.italic ? 96 : 32) + ' /FontBBox [' + face.bbox.map(value => decimal(value * scale)).join(' ') + '] /ItalicAngle ' + decimal(face.italicAngle || 0) + ' /Ascent ' + decimal(face.ascent * scale)
        + ' /Descent ' + decimal(face.descent * scale) + ' /CapHeight ' + decimal(face.capHeight * scale) + ' /StemV 80 /' + (face.outline === 'cff' ? 'FontFile3' : 'FontFile2') + ' ' + fStream + ' 0 R >>');
      fontFiles.set(face, desc);
    }
    let glyphMap = '';
    if (face.outline !== 'cff') {
      const ids = new Uint8Array((entry.rows.length + 1) * 2);
      for (const row of entry.rows) { ids[row.code * 2] = row.glyph >> 8; ids[row.code * 2 + 1] = row.glyph & 255; }
      glyphMap = ' /CIDToGIDMap ' + stream('/Filter /FlateDecode', await compressed(ids)) + ' 0 R';
    }
    const descFont = add('<< /Type /Font /Subtype /' + (face.outline === 'cff' ? 'CIDFontType0' : 'CIDFontType2') + ' /BaseFont /' + name + ' /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor ' + desc + ' 0 R' + glyphMap + ' /W [' + entry.rows.map(row => row.code + ' [' + decimal(row.width / row.size / (row.scaleX || 1) * 1000) + ']').join(' ') + '] >>');
    const t0 = add('<< /Type /Font /Subtype /Type0 /BaseFont /' + name + ' /Encoding /Identity-H /DescendantFonts [' + descFont + ' 0 R] /ToUnicode ' + mapObj + ' 0 R >>');
    nativeResources.push(entry.name + ' ' + t0 + ' 0 R');
  }
  const sharedImages = new Map();
  const structs = new Map(), documentElement = {role: 'Document', kids: []}, parentTree = [];
  const structOf = tags => {
    let parent = documentElement;
    for (const {node, role} of tags) {
      let element = structs.get(node);
      if (!element) { element = {role, kids: [], parent}; structs.set(node, element); parent.kids.push(element); }
      parent = element;
    }
    return parent === documentElement ? null : parent;
  };
  for (let index = 0; index < pages.length; index++) {
    work.signal?.throwIfAborted();
    const marked = [];
    parentTree.push(marked);
    const held = pages[index], flate = !!held?.rgb;
    const tiles = held?.tiles || [{...(flate ? held : {jpeg: held}), x: 0, y: 0, width: pixelWidth, height: pixelHeight}];
    const pictures = tiles.map((tile, at) => '/Im0_' + at + ' ' + stream('/Type /XObject /Subtype /Image /Width ' + tile.width + ' /Height ' + tile.height +
      ' /ColorSpace /DeviceRGB /BitsPerComponent 8' + (tile.alpha ? ' /SMask ' + stream('/Type /XObject /Subtype /Image /Width ' + tile.width + ' /Height ' + tile.height +
        ' /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode', tile.alpha instanceof Uint8Array ? tile.alpha : new Uint8Array(tile.alpha)) + ' 0 R' : '') +
      ' /Filter /' + (tile.rgb ? 'FlateDecode' : 'DCTDecode'), (tile.rgb || tile.jpeg) instanceof Uint8Array ? (tile.rgb || tile.jpeg) : new Uint8Array(tile.rgb || tile.jpeg)) + ' 0 R'), states = [];
    pages[index] = null;
    const emit = (drawing, left, top, clipWidth, clipHeight) => {
      let out = `q\n.75 0 0 -.75 ${decimal(left)} ${decimal(top)} cm\n0 0 ${clipWidth} ${clipHeight} re W n\n1 0 0 1 ${decimal(drawing.x)} 0 cm\n`;
      out += [drawing.clip.x, drawing.clip.y, drawing.clip.width, drawing.clip.height].map(decimal).join(' ') + ' re W n\n';
      for (const piece of drawing.sequence) {
        if (piece.image) {
          let shared = sharedImages.get(piece.image);
          if (!shared) {
            const image = piece.image;
            const mask = stream('/Type /XObject /Subtype /Image /Width ' + image.width + ' /Height ' + image.height + ' /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode', image.alpha);
            const object = stream('/Type /XObject /Subtype /Image /Width ' + image.width + ' /Height ' + image.height + ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /SMask ' + mask + ' 0 R /Filter /FlateDecode', image.rgb);
            image.alpha = image.rgb = null;
            const name = '/Im' + (sharedImages.size + 1);
            shared = {name, resource: name + ' ' + object + ' 0 R'};
            sharedImages.set(piece.image, shared);
          }
          if (!pictures.includes(shared.resource)) pictures.push(shared.resource);
          out += `q\n${[piece.width, 0, 0, -piece.height, piece.x, piece.y + piece.height].map(decimal).join(' ')} cm\n${shared.name} Do\nQ\n`;
        } else {
          const state = '/Gs' + states.length;
          states.push(state + ' ' + add('<< /Type /ExtGState /ca ' + decimal(piece.fillAlpha) + ' /CA ' + decimal(piece.strokeAlpha) + ' >>') + ' 0 R');
          out += 'q\n' + state + ' gs\n' + piece.commands + 'Q\n';
        }
      }
      return out + 'Q\n';
    };
    let commands = '';
    for (const drawing of backdrop || []) commands += emit(drawing, 0, height, Math.round(width * 4 / 3), Math.round(height * 4 / 3));
    for (const drawing of vectorPages[index] || []) if (drawing.under) commands += emit(drawing, margins.left, height - margins.top, pixelWidth, pixelHeight);
    commands += '/Artifact BMC\n' + tiles.map((tile, at) => 'q\n' + [decimal(tile.width * .75), 0, 0, decimal(tile.height * .75), decimal(margins.left + tile.x * .75),
      decimal(height - margins.top - (tile.y + tile.height) * .75)].join(' ') + ' cm\n/Im0_' + at + ' Do\nQ\n').join('') + 'EMC\n';
    for (const drawing of vectorPages[index] || []) if (!drawing.under) commands += emit(drawing, margins.left, height - margins.top, pixelWidth, pixelHeight);
    const textAlphas = new Map();
    for (const run of textPages[index]) {
      if (!run.text && !run.parts?.some(part => part.font)) continue;
      const element = structOf(run.tags || []);
      if (element) { element.kids.push({page: index, mcid: marked.length}); commands += `/${element.role} << /MCID ${marked.length} >> BDC\n`; marked.push(element); }
      commands += 'q\n';
      const lineBaseline = run.parts?.find(item => item.font && Number.isFinite(item.baseline))?.baseline;
      const groups = [];
      for (const part of run.parts || [run]) {
        if (part.font && !part.unicode) continue;
        const last = groups.at(-1), previous = last?.at(-1);
        if (previous && previous.font === part.font && previous.skew === part.skew && previous.size === part.size && previous.scaleX === part.scaleX) last.push(part);
        else groups.push([part]);
      }
      for (const group of groups) {
        const actual = group.map(part => part.actual ?? part.text).join('');
        let text = `/Span << /ActualText <feff${hex(actual)}> >> BDC\nBT\n100 Tz\n`;
        const shown = group.some(part => part.font && /\p{Script=Hebrew}/u.test(part.text)) ? [...group].sort((a, b) => a.x - b.x) : group;
        for (const part of shown) {
          if (part.font) {
            const entry = part.pdfFont, value = entry.codes.get(glyphKey(part)).toString(16).padStart(part.font.type3 ? 2 : 4, '0'), alpha = decimal(part.rgba[3]);
            let state = textAlphas.get(alpha);
            if (!state) { state = '/Gs' + states.length; states.push(state + ' ' + add('<< /Type /ExtGState /ca ' + alpha + ' >>') + ' 0 R'); textAlphas.set(alpha, state); }
            text += `${state} gs\n${part.rgba.slice(0, 3).map(decimal).join(' ')} rg\n${entry.name} ${decimal(part.size * .75)} Tf\n${decimal((part.scaleX || 1) * 100)} Tz\n0 Tr\n1 0 ${decimal((part.skew || 0) * (part.scaleX || 1))} 1 ${decimal(margins.left + part.x * .75)} ${decimal(height - margins.top - part.baseline * .75)} Tm\n<${value}> Tj\n`;
          } else {
            const characters = fallbackCharacters(part, run.carrier); if (!characters.length) continue;
            const {slots, count} = workerPrintSlots(part.text, part.rtl, segmenter);
            const advance = part.width * .75 / count;
            const baseline = decimal(height - margins.top - (!run.carrier && lineBaseline !== undefined ? lineBaseline : part.baseline ?? part.y + part.height * .8) * .75);
            for (let letter = 0; letter < characters.length; letter++) {
              const size = Math.max(.1, advance * 2 * [...characters[letter].replace(/\n/g, '')].length), scaleY = Math.max(.1, part.height * .75) / size;
              const value = (codes.get(characters[letter]) || codes.get(characters[letter].codePointAt(0))).toString(16).padStart(4, '0');
              text += `${run.carrier ? '/Fc' : '/F1'} ${decimal(size)} Tf\n3 Tr\n1 0 0 ${decimal(scaleY)} ${decimal(margins.left + part.x * .75 + slots[letter] * advance)} ${baseline} Tm\n<${value}> Tj\n`;
            }
          }
        }
        text += 'ET\nEMC\n';
        const name = '/Tx' + pictures.length;
        const object = stream('/Type /XObject /Subtype /Form /BBox [0 0 ' + decimal(width) + ' ' + decimal(height) + '] /Resources << /Font << /F1 ' + type + ' 0 R /Fc ' + carrierType + ' 0 R ' + nativeResources.join(' ') + ' >> /ExtGState << ' + states.join(' ') + ' >> >> /Filter /FlateDecode', await compressed(encode(text)));
        pictures.push(name + ' ' + object + ' 0 R');
        commands += name + ' Do\n';
      }
      commands += 'Q\n' + (element ? 'EMC\n' : '');
    }
    if (numberFont) commands += `BT\n/F2 9 Tf\n0 Tr\n1 0 0 1 ${decimal(width / 2 - String(index + 1).length * 2.5)} ${decimal(margins.bottom / 2)} Tm\n(${index + 1}) Tj\nET\n`;
    const content = stream('/Filter /FlateDecode', await compressed(encode(commands)));
    const annotations = (linkPages[index] || []).map(link => {
      const rect = [margins.left + link.x * .75, height - margins.top - (link.y + link.height) * .75,
        margins.left + (link.x + link.width) * .75, height - margins.top - link.y * .75].map(decimal);
      const target = link.target.uri ? '/A << /S /URI /URI ' + literal(link.target.uri) + ' >>'
        : '/Dest [' + kids[link.target.page] + ' 0 R /XYZ ' + decimal(margins.left + link.target.x * .75) + ' ' + decimal(height - margins.top - link.target.y * .75) + ' null]';
      return add('<< /Type /Annot /Subtype /Link /Border [0 0 0] /Rect [' + rect.join(' ') + '] ' + target + ' >>');
    });
    put(kids[index], '<< /Type /Page /Parent 2 0 R /StructParents ' + index + ' /MediaBox [0 0 ' + decimal(width) + ' ' + decimal(height) + '] /Resources << /XObject << ' + pictures.join(' ') + ' >> /ExtGState << ' + states.join(' ') + ' >> /Font << /F1 ' + type + ' 0 R /Fc ' + carrierType + ' 0 R' + (numberFont ? ' /F2 ' + numberFont + ' 0 R' : '') + ' ' + nativeResources.join(' ') + ' >> >> /Contents ' + content + ' 0 R' + (annotations.length ? ' /Annots [' + annotations.map(id => id + ' 0 R').join(' ') + ']' : '') + ' >>');
  }
  put(2, '<< /Type /Pages /Count ' + kids.length + ' /Kids [' + kids.map(id => id + ' 0 R').join(' ') + '] >>');
  const tree = add(''), ids = new Map([[documentElement, add('')]]);
  const reserve = element => { for (const kid of element.kids) if (kid.kids) { ids.set(kid, add('')); reserve(kid); } };
  reserve(documentElement);
  for (const [element, id] of ids) put(id, '<< /Type /StructElem /S /' + element.role + ' /P ' + (element.parent ? ids.get(element.parent) : tree) + ' 0 R /K [' +
    element.kids.map(kid => kid.kids ? ids.get(kid) + ' 0 R' : '<< /Type /MCR /Pg ' + kids[kid.page] + ' 0 R /MCID ' + kid.mcid + ' >>').join(' ') + '] >>');
  const parents = add('<< /Nums [' + parentTree.map((marked, index) => index + ' [' + marked.map(element => ids.get(element) + ' 0 R').join(' ') + ']').join(' ') + '] >>');
  put(tree, '<< /Type /StructTreeRoot /K [' + ids.get(documentElement) + ' 0 R] /ParentTree ' + parents + ' 0 R /ParentTreeNextKey ' + parentTree.length + ' >>');
  put(1, '<< /Type /Catalog /Pages 2 0 R /MarkInfo << /Marked true >> /StructTreeRoot ' + tree + ' 0 R /Names << /EmbeddedFiles << /Names [<feff' + hex(filename) + '> ' + file + ' 0 R] >> >> /AF [' + file + ' 0 R] >>');
  const info = add('<< /Producer (Rapier) /Creator (Rapier) /Title <feff' + hex(title || filename.replace(/\.[^.]*$/, '')) + '> >>');
  const header = encode('%PDF-1.7\n%\u00e2\u00e3\u00cf\u00d3\n'), offsets = new Array(objects.length);
  let cursor = header.length;
  for (let id = 1; id < objects.length; id++) {
    offsets[id] = cursor;
    cursor += (id + ' 0 obj\n').length + objects[id].length + 8;
  }
  const xrefAt = cursor;
  const table = 'xref\n0 ' + objects.length + '\n0000000000 65535 f \n' + offsets.slice(1).map(at => String(at).padStart(10, '0') + ' 00000 n \n').join('') + 'trailer\n<< /Size ' + objects.length + ' /Root 1 0 R /Info ' + info + ' 0 R ' + digestPlaceholder + ' >>\nstartxref\n' + xrefAt + '\n%%EOF\n';
  const xref = encode(table), digestAt = xrefAt + table.indexOf(digestPlaceholder) + digestPlaceholder.indexOf('<') + 1;
  if (cursor + xref.length > maxBytes) fail('export_too_large');
  const bytes = new Uint8Array(cursor + xref.length);
  bytes.set(header, 0);
  let at = header.length;
  for (let id = 1; id < objects.length; id++) {
    const prefix = encode(id + ' 0 obj\n');
    bytes.set(prefix, at); at += prefix.length;
    bytes.set(objects[id], at); at += objects[id].length;
    objects[id] = null;
    const suffix = encode('\nendobj\n');
    bytes.set(suffix, at); at += suffix.length;
  }
  bytes.set(xref, at);
  bytes.set(encode(await workerSha256Hex(bytes.slice(0, bytes.length - 1))), digestAt);
  return bytes;
}

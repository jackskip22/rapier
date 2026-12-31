// SPDX-License-Identifier: AGPL-3.0-only
import {markdownItConstructor} from '../agent/vendor/markdown-runtime.mjs';
import {markdownPlugins} from '../agent/markdown-plugins.mjs';
import {createMarkdownRenderer} from '../kit/render-markdown.mjs';
import {parseMarkdownWork} from '../kit/parse-work.mjs';
import {createRenderer} from '../kit/render-core.mjs';
import {deflate} from '../kit/render-work.mjs';
import {_rapierPrintWillFont, writeRasterPdf} from '../kit/pdf-source-digest.mjs';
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
          const packed = await deflate(view);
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

function workerObfuscateFont(bytes, key) {
  const hex = key.replace(/[{}-]/g, '');
  const mask = new Uint8Array(16);
  for (let i = 0; i < 16; i++) mask[15 - i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  const out = new Uint8Array(bytes.length);
  out.set(bytes);
  for (let i = 0; i < 32 && i < out.length; i++) out[i] ^= mask[i & 15];
  return out;
}

async function packDocxInWorker(canonical, p, work) {
  const enc = new TextEncoder();
  const canonicalBytes = p.carrySource ? enc.encode(canonical) : null;
  const entries = [
    {name: '[Content_Types].xml', bytes: enc.encode(p.contentTypes)},
    {name: '_rels/.rels', bytes: enc.encode(p.packageRelsXml)},
    {name: 'word/document.xml', bytes: enc.encode(p.documentXml)},
    {name: 'word/_rels/document.xml.rels', bytes: enc.encode(p.mainRelsXml)},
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
  for (const m of p.media) entries.push({name: m.name, bytes: m.bytes instanceof Uint8Array ? m.bytes : new Uint8Array(m.bytes)});
  let nativeXmlBytes = 0;
  for (const entry of entries) if (/\.(?:xml|rels)$/.test(entry.name)) {
    nativeXmlBytes += entry.bytes.length;
    if (entry.bytes.length > p.limits.xmlBytes || nativeXmlBytes > p.limits.totalXmlBytes) {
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
    for (const entry of entries.toSorted((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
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

async function writePdfInWorker(canonical, p, work) {
  const check = () => { work.signal?.throwIfAborted(); };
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
    tags: (run.tags || []).map(t => ({node: t.node ?? nodeOf(t.nodeId), role: t.role})),
    parts: run.parts ? run.parts.map(part => ({...part, font: part.fontId != null ? fontPool[part.fontId] : null})) : undefined,
  })));
  const allText = textPages.flatMap(page => page.map(run => run.text));
  const glyphs = new Set();
  for (const line of allText) for (const ch of line) {
    glyphs.add(ch);
    if (glyphs.size > 65000) throw Object.assign(new Error('pdf_text_glyph_limit'), {code: 'pdf_text_glyph_limit'});
  }
  return writeRasterPdf({
    pages: p.pages, textPages, linkPages: p.linkPages || [], vectorPages: (p.vectorPages || []).map(hydrateDrawings),
    backdrop: p.backdrop ? hydrateDrawings(p.backdrop) : null, canonical, bom: p.bom, filename: p.filename, title: p.title,
    lang: p.lang || '', font: _rapierPrintWillFont(allText, 500), width: p.width, height: p.height, margins: p.margins,
    pixelWidth: p.pixelWidth, pixelHeight: p.pixelHeight, pageNumbers: p.pageNumbers, maxBytes: p.maxBytes, check,
  });
}

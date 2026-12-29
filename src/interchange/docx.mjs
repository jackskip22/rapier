// SPDX-License-Identifier: AGPL-3.0-only
import {isTemplatePage, isPageBorderLayout} from '../spec/template-page.mjs';
import {openArchive, createImportWork, ARCHIVE_LIMITS, crc32} from '../images/archive.mjs';
import {deflated, zipStored, zipStoredAsync, zipStoredSize} from '../notes/zip-records.mjs';
import {finish, finishAsync, cloneTree, encodeUtf8Steps, pause, check, needFrameYield} from '../kit/render-work.mjs';
import {formatLayout, parseLayout, decodeLayoutAttribute, indentLevel, textStyle as indentStyle, textLayout, wrapColumnFloor} from '../spec/md-layout.mjs';
import {parseInkBody, normalizeFontFamily, fontFamilyCss, FONT_STACKS, houseFontName, typography, SANS_FAMILY, isSansFamily, MONO_FAMILY, isMonoFamily} from '../spec/md-marks.mjs';
import {plainWord, signOf, symbolFont} from '../spec/word-signs.mjs';
import {readDocumentSettings, normalizeDocumentSpacing, documentSpacing, wordDocumentSettings, documentHeadingSize, DOCUMENT_LEADING, documentLanguage, languageTag} from '../spec/document-settings.mjs';
import {writeFontAssets, documentFontUsage} from '../spec/document-fonts.mjs';
import {DOCX_FONT_TYPE, writeDocxFonts, readDocxFontPart, obfuscateDocxFont} from './docx-fonts.mjs';
import {frontMatterFrame} from '../spec/frontmatter.mjs';
import {WORD_SIDECAR_OPEN, wordRecordAt} from '../spec/word-sidecar.mjs';
import {jpegWithoutPlace} from '../jxl/place.mjs';
import {sourceForOthers} from '../spec/source-for-others.mjs';
import {recordText} from '../spec/word-packed.mjs';
import {alignedText, changeOf, drawingWithoutSteps, editPairs, encodeWordRecord, standingChanges, wordRange, wordRecordLast, withoutTakenOut} from '../spec/word-record.mjs';
import {initialRange} from '../layout/initial-range.mjs';
import {willMarkerOf} from '../agent/will.mjs';
import {PICTURE_BYTES, ASSET_PIXELS, PLAYBACK_PIXELS} from '../images/limits.mjs';
import {inspectRaster, inspectSVG, inspectJPEGXL, isJxl, dataImage, decodeDataImageBytes, sanitizeSvgText, svgElements, validAssetDimensions} from '../images/assets.mjs';
import {markdownParser, markdownBodyOffset, documentAssets, normalizeLabel} from '../spec/md-assets.mjs';
import {parseComments, commentThreads, commentAnchor, writeComments, commentSplices, validCommentDate, validCommentTimestamp} from '../agent/comments.mjs';
import {DOCX_FONTS} from '../shell/fonts/docx-fonts.mjs';
import {_rapierHeadingSlugBase, _rapierNextHeadingSlug} from '../editor/source-facts.mjs';

const DOCX_LIMITS = Object.freeze({xmlBytes: 32 * 1024 * 1024, totalXmlBytes: 48 * 1024 * 1024,
  elements: 1000000, depth: 96, paragraphs: 200000, images: 1024, tableColumns: 64});

const CELL_LAYOUT_NOTE = 'Individual paragraph alignment and picture sizing inside table cells were not retained; Markdown column alignment remains.';

const NS = Object.freeze({
  w: ['http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'http://purl.oclc.org/ooxml/wordprocessingml/main'],
  m: ['http://schemas.openxmlformats.org/officeDocument/2006/math', 'http://purl.oclc.org/ooxml/officeDocument/math'],
  r: ['http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'http://purl.oclc.org/ooxml/officeDocument/relationships'],
  a: ['http://schemas.openxmlformats.org/drawingml/2006/main', 'http://purl.oclc.org/ooxml/drawingml/main'],
  wp: ['http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing', 'http://purl.oclc.org/ooxml/drawingml/wordprocessingDrawing'],
  pic: ['http://schemas.openxmlformats.org/drawingml/2006/picture', 'http://purl.oclc.org/ooxml/drawingml/picture'],
  svg: ['http://schemas.microsoft.com/office/drawing/2016/SVG/main'],
  dgm: ['http://schemas.openxmlformats.org/drawingml/2006/diagram', 'http://purl.oclc.org/ooxml/drawingml/diagram'],
  c: ['http://schemas.openxmlformats.org/drawingml/2006/chart', 'http://purl.oclc.org/ooxml/drawingml/chart'],
  rapier: ['https://rapier.website/ns/docx'],
  rel: ['http://schemas.openxmlformats.org/package/2006/relationships'],
  ct: ['http://schemas.openxmlformats.org/package/2006/content-types'],
  mc: ['http://schemas.openxmlformats.org/markup-compatibility/2006'],
  w14: ['http://schemas.microsoft.com/office/word/2010/wordml'],
  w15: ['http://schemas.microsoft.com/office/word/2012/wordml'],
  thm15: ['http://schemas.microsoft.com/office/thememl/2012/main'],
  w16cid: ['http://schemas.microsoft.com/office/word/2016/wordml/cid'],
  w16cex: ['http://schemas.microsoft.com/office/word/2018/wordml/cex'],
  wps: ['http://schemas.microsoft.com/office/word/2010/wordprocessingShape'],
  wpg: ['http://schemas.microsoft.com/office/word/2010/wordprocessingGroup'],
  wpc: ['http://schemas.microsoft.com/office/word/2010/wordprocessingCanvas'],
  a14: ['http://schemas.microsoft.com/office/drawing/2010/main'],
  dgm: ['http://schemas.openxmlformats.org/drawingml/2006/diagram', 'http://purl.oclc.org/ooxml/drawingml/diagram'],
  cp: ['http://schemas.openxmlformats.org/package/2006/metadata/core-properties'],
  dc: ['http://purl.org/dc/elements/1.1/'],
  v: ['urn:schemas-microsoft-com:vml'], o: ['urn:schemas-microsoft-com:office:office']
});
const utf8 = new TextEncoder();
const descendants = function* (node, family, name) {
  const stack = [children(node)[Symbol.iterator]()];
  while (stack.length) {
    const {value: item, done} = stack.at(-1).next();
    if (done) { stack.pop(); continue; }
    if (!family || is(item, family, name)) yield item;
    if (item.firstElementChild) stack.push(children(item)[Symbol.iterator]());
  }
};
const activeMcBranch = node => {
  for (const ch of children(node, 'mc', 'Choice')) {
    const req = (ch.getAttribute('Requires') || '').trim().split(/\s+/).filter(Boolean);
    if (req.every(r => Object.hasOwn(NS, r))) return ch;
  }
  return child(node, 'mc', 'Fallback') || node.firstElementChild;
};
const activeDescendants = function* (node, family, name) {
  if (!node?.children) return;
  const stack = [{nodes: node.children, at: 0}];
  while (stack.length) {
    const frame = stack.at(-1), item = frame.nodes[frame.at++];
    if (!item) { stack.pop(); continue; }
    if (is(item, 'mc', 'AlternateContent')) {
      const br = activeMcBranch(item);
      if (br?.children?.length) stack.push({nodes: br.children, at: 0});
      continue;
    }
    if (!family || is(item, family, name)) yield item;
    const nested = item.children;
    if (nested.length) stack.push({nodes: nested, at: 0});
  }
};
const pageParagraphs = root => {
  const rows = [];
  const walk = (parent, host) => {
    for (const node of is(parent, 'mc', 'AlternateContent') ? [activeMcBranch(parent)].filter(Boolean) : parent.children) {
      if (is(node, 'w', 'p')) { const own = {node}; walk(node, own); if (!own.said) rows.push(node); continue; }
      if (is(node, 'w') && ['del', 'moveFrom'].includes(node.localName)) { walk(node, null); continue; }
      if (host && !host.said && (is(node, 'w', 't') && /\S/.test(node.textContent) || is(node, 'pic', 'pic') || is(node, 'v', 'imagedata') || is(node, 'm', 'oMath'))) { host.said = true; rows.push(host.node); }
      walk(node, host);
    }
  };
  walk(root, null);
  return rows;
};
const MARKERS = ['bookmarkStart','bookmarkEnd','proofErr','permStart','permEnd','moveFromRangeStart','moveFromRangeEnd','moveToRangeStart','moveToRangeEnd','customXmlPr','smartTagPr'];
const DETAILS_BOOKMARK = /^_RapierDetails_(open|closed|end)_(\d+)$/;
const PICTURE_OUT = 'Pictures Rapier cannot read were not imported.', EFFECTS_OUT = 'Picture borders and shadows were not imported.';
const LEFT_OUT = 'Decorative shapes without text were not imported.';
const FONT_KINDS = 'Fonts the Word file names but does not contain became Rapier’s fonts of the same kind.';
const STRUCTURAL_EMPHASIS = 'RapierStructuralEmphasis';
const STRUCTURAL_EMPHASIS_NAME = 'Rapier structural emphasis';
const DOCX_SOURCE = Object.freeze({path: 'rapier/source.json',
  type: 'application/vnd.rapier.markdown-source+json',
  relationship: 'https://rapier.website/relationships/markdown-source'});
const sha256 = async bytes => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
  byte => byte.toString(16).padStart(2, '0')).join('');

async function docxSourceRecord(entries, source, work = null, equations = []) {
  const bytes = work ? await finishAsync(encodeUtf8Steps(source), work) : utf8.encode(source);
  if (bytes.length > ARCHIVE_LIMITS.bytes || source.includes('\u0000') || new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytes) !== source)
    return fail('DOCX source is not an admitted UTF-8 document.', 'docx_source_invalid');
  const parts = [];
  for (const entry of [...entries].sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    parts.push({name: entry.name, bytes: entry.bytes.length, sha256: await sha256(entry.bytes)});
  const record = JSON.stringify({format: 'md-source:v1', source, sha256: await sha256(bytes), parts, ...(equations.length ? {equations} : {})});
  return work ? finishAsync(encodeUtf8Steps(record), work) : utf8.encode(record);
}

async function readDocxSource(files, path, work) {
  if (!files.has(path)) return null;
  let bytes = await files.read(path);
  if (bytes.length > ARCHIVE_LIMITS.bytes) return null;
  work.check();
  let record;
  try { record = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes)); }
  catch (_) { return null; }
  bytes = null;
  await work.checkpoint();
  if (!record || record.format !== 'md-source:v1' || typeof record.source !== 'string' ||
      record.source.length > ARCHIVE_LIMITS.bytes || typeof record.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(record.sha256) ||
      !Array.isArray(record.parts)) return null;
  const native = files.entries.filter(entry => !entry.directory && entry.name !== path)
    .sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  let exact = record.parts.length === native.length;
  let size = 0, nextCheck = 0;
  for (let at = 0; at < record.source.length; at++) {
    const code = record.source.charCodeAt(at);
    if (!code) return null;
    if (code >= 0xd800 && code <= 0xdbff) {
      const tail = record.source.charCodeAt(++at);
      if (!(tail >= 0xdc00 && tail <= 0xdfff)) return null;
      size += 4;
    } else {
      if (code >= 0xdc00 && code <= 0xdfff) return null;
      size += code < 0x80 ? 1 : code < 0x800 ? 2 : 3;
    }
    if (size > ARCHIVE_LIMITS.bytes) return null;
    if (at >= nextCheck) { nextCheck = at + 4096; await work.checkpoint(); }
  }
  let source = new Uint8Array(size), offset = 0;
  for (let at = 0; at < record.source.length;) {
    let end = Math.min(record.source.length, at + 65536);
    if (end < record.source.length && record.source.charCodeAt(end - 1) >= 0xd800 && record.source.charCodeAt(end - 1) <= 0xdbff) end--;
    offset += utf8.encodeInto(record.source.slice(at, end), source.subarray(offset)).written;
    at = end; await work.checkpoint();
  }
  if (await sha256(source) !== record.sha256) return null;
  source = null;
  for (let index = 0; exact && index < native.length; index++) {
    await work.checkpoint();
    const entry = native[index], part = record.parts[index];
    if (!part || part.name !== entry.name || part.bytes !== entry.size || typeof part.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(part.sha256)) { exact = false; break; }
    if (await sha256(await files.read(entry.name)) !== part.sha256) exact = false;
  }
  work.check();
  const equations = new Map();
  if (Array.isArray(record.equations) && record.equations.length <= DOCX_LIMITS.elements)
    for (const pair of record.equations)
      if (Array.isArray(pair) && typeof pair[0] === 'string' && typeof pair[1] === 'string' && mathSourceParts(pair[1]) && record.source.includes(pair[1])) equations.set(pair[0], pair[1]);
  return {source: record.source, exact, equations, parts: record.parts};
}
const is = (node, family, name) => node?.nodeType === 1 && NS[family].includes(node.namespaceURI) && (!name || node.localName === name);
const children = (node, family, name) => {
  const out = [];
  if (node?.stoodFor) { if (!family || is(node.stoodFor, family, name)) out.push(node.stoodFor); return out; }
  for (let item = node?.firstElementChild; item; item = item.nextElementSibling) if (!family || is(item, family, name)) out.push(item);
  return out;
};
const child = (node, family, name) => {
  if (node?.stoodFor) return is(node.stoodFor, family, name) ? node.stoodFor : null;
  for (let item = node?.firstElementChild; item; item = item.nextElementSibling) if (is(item, family, name)) return item;
  return null;
};
const attr = (node, family, name) => {
  if (!node) return null;
  for (const namespace of NS[family]) if (node.hasAttributeNS(namespace, name)) return node.getAttributeNS(namespace, name);
  return null;
};
const val = node => attr(node, 'w', 'val');
const holder = (localName, node) => ({nodeType: 1, namespaceURI: NS.w[0], localName, nodeName: 'w:' + localName, parentNode: node.parentNode, stoodFor: node, children: [node], attributes: [],
  hasAttributeNS: () => false, getAttributeNS: () => null, getAttribute: () => null, get textContent() { return node.textContent; }});
const foldRotationDegrees = degrees => {
  let folded = degrees > 180 ? degrees - 360 : degrees;
  folded = Math.round(folded * 10) / 10;
  if (folded <= -180) folded += 360;
  else if (folded > 180) folded -= 360;
  return folded === 0 ? 0 : folded;
};
const htmlEscape = value => String(value ?? '').toWellFormed()
  .replace(/[&<>"']/g, character => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[character]));
const escape = value => htmlEscape(String(value ?? '').toWellFormed().replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, ''));
const attributeText = value => escape(value).replace(/\r/g, '&#13;').replace(/\n/g, '&#10;').replace(/\t/g, '&#9;');
const turnMatrix = (degrees, flipH, flipV) => {
  const r = degrees * Math.PI / 180, c = Math.cos(r), s = Math.sin(r), h = flipH ? -1 : 1, v = flipV ? -1 : 1;
  return [c * h, -s * v, s * h, c * v];
};
const multiplyTurns = (m, n) => [m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3], m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3]];
const rightAngles = m => {
  const mirrored = m[0] * m[3] - m[1] * m[2] < 0, n = mirrored ? multiplyTurns(m, [-1, 0, 0, 1]) : m;
  const rotation = ((Math.round(Math.atan2(n[2], n[0]) * 2 / Math.PI) * 90) % 360 + 360) % 360;
  return {rotation, flipH: mirrored, flipV: false};
};
const fail = (message, code = 'docx_invalid') => { const error = new Error(message); error.code = code; throw error; };
const alphaOpacity = value => {
  if (value == null) return 100;
  const amount = /^(\d{1,6}(?:\.\d+)?)(%?)$/.exec(value), percent = amount && (amount[2] ? Number(amount[1]) : Number(amount[1]) / 1000);
  return !amount || percent > 100 ? 100 : Math.max(5, Math.round(percent));
};
const writtenInteger = (value, fallback = null, min = 0, max = 2147483647) => {
  if (value == null) return fallback;
  if (!/^-?\d+$/.test(value)) return fail('DOCX contains an invalid number.');
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < min || number > max) return fail('DOCX contains an out-of-range number.');
  return number;
};
const UNIT_POINTS = Object.freeze({pt: 1, pc: 12, pi: 12, in: 72, cm: 72 / 2.54, mm: 72 / 25.4});
const measure = (value, fallback = null, min = 0, max = 2147483647, points = 20) => {
  const [, amount, unit] = /^\s*([+-]?(?:\d+\.?\d*|\.\d+))(pt|pc|pi|in|cm|mm)?\s*$/.exec(value ?? '') || [];
  const number = amount === undefined ? NaN : Math.round(unit ? Number(amount) * UNIT_POINTS[unit] * points : Number(amount));
  return number >= min && number <= max ? number || 0 : fallback;
};
const EMU = 12700;
const whole = (value, fallback = null, min = 0, max = 2147483647) => /^-?\d+$/.test(value ?? '') && Number(value) >= min && Number(value) <= max ? Number(value) : fallback;
const on = node => node ? !['0', 'false', 'off'].includes(val(node)) : undefined;
const cropFraction = (value, legacy = false) => {
  if (value == null) return 0;
  const pattern = legacy ? /^-?(?:\d+(?:\.\d*)?|\.\d+)(?:%|f)?$/ : /^(?:-?\d+|-?\d+(?:\.\d+)?%)$/;
  if (!pattern.test(value)) return 0;
  const number = value.endsWith('%') ? Number(value.slice(0, -1)) / 100 :
    value.endsWith('f') ? Number(value.slice(0, -1)) / 65536 : Number(value) / (legacy ? 1 : 100000);
  return number < 1 ? number : 0;
};

function wordFont(value) {
  const match = /^\s*(?:"([^"]+)"|'([^']+)'|([^,]+))/.exec(value || ''), name = (match?.[1] || match?.[2] || match?.[3] || '').trim();
  if (!name || name.length > 256 || /[\u0000-\u001f]/.test(name)) return null;
  return ({serif: 'Georgia', 'sans-serif': 'Calibri', 'system-ui': 'Calibri', 'ui-monospace': 'Courier New', monospace: 'Courier New'})[name] || name;
}

function pictureInitialLayout(layout) {
  return !!layout?.lines && layout.wrap === 'around' && !layout.x && !layout.y && !layout.rotate &&
    (!layout.align || layout.align === 'left');
}

function proseInitial(runs) {
  const initial = initialRange(runs.filter(run => run.type === 'text').map(run => run.text || '').join(''));
  if (!initial) return null;
  const letterAt = initial.start + Math.max(0, initial.text.search(/[\p{L}\p{N}]/u));
  let offset = 0;
  for (const run of runs) {
    if (run.type === 'text') {
      const end = offset + (run.text || '').length;
      if (letterAt < end) return run.code ? null : initial;
      offset = end;
    } else if (!['bookmarkStart', 'bookmarkEnd'].includes(run.type)) return null;
  }
  return null;
}

function splitTextRuns(runs, boundary) {
  const before = [], after = [];
  let offset = 0;
  for (const run of runs) {
    const length = run.type === 'text' ? (run.text || '').length : 0;
    if (offset + length <= boundary) before.push(run);
    else if (offset >= boundary) after.push(run);
    else {
      const at = boundary - offset;
      const events = run.commentEvents || [];
      before.push({...run, text: run.text.slice(0, at), commentEvents: events.filter(event => event.at < at || event.at === at && !event.start)});
      after.push({...run, text: run.text.slice(at), commentEvents: events.filter(event => event.at > at || event.at === at && event.start)
        .map(event => ({...event, at: event.at - at}))});
    }
    offset += length;
  }
  return [before, after];
}

let docxMeasurementFacesReady = null;
export async function prepareDocxTypography(root, canonical, {work, willTokens = [], wordLayout = false} = {}) {
  const carriers = new Set(willTokens);
  const pictureCaps = new Map();
  for (const paragraph of root.querySelectorAll('p')) {
    if (paragraph.closest('table,pre') || paragraph.textContent.trim()) continue;
    const images = paragraph.querySelectorAll('img'), next = paragraph.nextElementSibling;
    if (images.length !== 1 || next?.tagName !== 'P' || !next.textContent.trim() ||
        !next.children.length && carriers.has(next.textContent)) continue;
    const image = images[0], layout = parseLayout(decodeLayoutAttribute(image.getAttribute('data-rapier-image-layout') || paragraph.getAttribute('data-md-layout')));
    const textLayout = parseLayout(decodeLayoutAttribute(next.getAttribute('data-md-layout')));
    if (pictureInitialLayout(layout) && !textLayout?.lines) pictureCaps.set(next, {paragraph, image, layout});
  }
  const paragraphs = Array.from(root.querySelectorAll('p')).filter(node => {
    const layout = parseLayout(decodeLayoutAttribute(node.getAttribute('data-md-layout')));
    return !node.closest('table,pre') && (layout?.lines || layout?.caps || pictureCaps.has(node));
  });
  const document = root.ownerDocument?.defaultView ? root.ownerDocument : globalThis.document, view = document?.defaultView;
  if (!paragraphs.length || !document?.body || !view?.getComputedStyle) return;
  const {protectInitial, apply: applyTypography, firstLineEnd} = globalThis.RapierTypography || fail('The Word export needs the page layout engine.', 'docx_typography');
  const authored = readDocumentSettings(canonical), settings = wordLayout ? wordDocumentSettings(authored) : authored, type = referenceType(settings);
  const page = wordPage(settings), width = (page.width - page.margins.left - page.margins.right) / 15;
  const allOriginals = Array.from(root.querySelectorAll('p'));
  const sparse = allOriginals.length > 96;
  const measure = sparse ? root.cloneNode(false) : root.cloneNode(true);
  const sparseMap = new Map();
  if (sparse) {
    for (const paragraph of paragraphs) {
      const pic = pictureCaps.get(paragraph);
      if (pic && !sparseMap.has(pic.paragraph)) {
        const clonedPic = pic.paragraph.cloneNode(true);
        sparseMap.set(pic.paragraph, clonedPic);
        measure.appendChild(clonedPic);
      } else if (!pic && paragraph.previousElementSibling) {
        measure.appendChild(paragraph.previousElementSibling.cloneNode(false));
      }
      const clonedPara = paragraph.cloneNode(true);
      sparseMap.set(paragraph, clonedPara);
      measure.appendChild(clonedPara);
    }
  }
  measure.classList.add('md-render');
  measure.setAttribute('aria-hidden', 'true'); measure.setAttribute('inert', '');
  measure.setAttribute('lang', documentLanguage(settings, view.navigator?.language));
  Object.assign(measure.style, {position: 'fixed', left: '-100000px', top: '0', width: Math.max(1, width) + 'px',
    maxWidth: 'none', margin: '0', padding: '0', visibility: 'hidden', pointerEvents: 'none', contentVisibility: 'visible'});
  measure.style.setProperty('--md-unit', '16px');
  measure.style.setProperty('--md-text-body', type.body * 4 / 3 + 'px');
  measure.style.setProperty('--md-line', type.line * 4 / 3 + 'px');
  const bodyFont = settings.mainfont?.css || settings.sansfont?.css;
  if (bodyFont) measure.style.setProperty('--md-font-sans', bodyFont);
  const measured = sparse ? null : Array.from(measure.querySelectorAll('p'));
  const originals = sparse ? null : allOriginals;
  const context = document.createElement('canvas').getContext('2d');
  document.body.appendChild(measure);
  try {
    measure.getBoundingClientRect();
    if (typeof FontFace === 'function' && document.fonts?.add && globalThis.RapierDocxFonts?.DOCX_FONTS?.length) {
      await (docxMeasurementFacesReady ||= Promise.allSettled(globalThis.RapierDocxFonts.DOCX_FONTS.map(async font => {
        const face = new FontFace(font.family, font.read(), {weight: String(font.weight), display: 'swap'});
        document.fonts.add(face);
        return face.load();
      })));
    }
    if (document.fonts) await document.fonts.ready;
    for (const paragraph of paragraphs) {
      check(work);
      if (work && needFrameYield(4)) await pause(work);
      const target = sparse ? sparseMap.get(paragraph) : measured[originals.indexOf(paragraph)], layout = parseLayout(decodeLayoutAttribute(paragraph.getAttribute('data-md-layout'))) || {};
      protectInitial(target);
      const initial = initialRange(target), sourceText = target.textContent || '';
      let initialNode = target;
      if (initial) {
        const walker = document.createTreeWalker(target, 4);
        const letterAt = initial.start + Math.max(0, initial.text.search(/[\p{L}\p{N}]/u));
        let offset = 0, text;
        while ((text = walker.nextNode())) {
          if (offset + text.length > letterAt) { initialNode = text.parentElement || target; break; }
          offset += text.length;
        }
      }
      const face = view.getComputedStyle(initialNode).fontFamily;
      const picture = pictureCaps.get(paragraph);
      if (picture) {
        const pictureParagraph = sparse ? sparseMap.get(picture.paragraph) : measured[originals.indexOf(picture.paragraph)], image = pictureParagraph.querySelector('img');
        if (typeof image.decode === 'function') await image.decode().catch(() => {});
        const style = view.getComputedStyle(initialNode);
        let cap = .7, ascent = .8, descent = .2;
        if (context) {
          context.font = style.fontStyle + ' ' + style.fontWeight + ' 100px ' + style.fontFamily;
          const metrics = context.measureText('H');
          cap = metrics.actualBoundingBoxAscent / 100 || cap;
          ascent = metrics.fontBoundingBoxAscent / 100 || ascent;
          descent = metrics.fontBoundingBoxDescent / 100 || descent;
        }
        const height = (picture.layout.lines - 1) * type.line + type.body * cap;
        const top = Math.max(0, (type.line - type.body * (ascent + descent)) / 2 + type.body * (ascent - cap));
        picture.image.setAttribute('data-md-picture-cap-height', String(Math.max(1, Math.round(height * 12700))));
        picture.image.setAttribute('data-md-picture-cap-top', String(Math.round(top * 12700)));
        const ratio = (image.naturalWidth || Number(image.getAttribute('width')) || 1) / (image.naturalHeight || Number(image.getAttribute('height')) || 1);
        const pictureWidth = Math.min(width, height * ratio * 4 / 3);
        const float = document.createElement('span');
        Object.assign(float.style, {float: 'left', width: pictureWidth + 'px',
          height: pictureWidth / ratio + 'px', marginTop: top * 4 / 3 + 'px', marginRight: '5.333333px'});
        pictureParagraph.style.display = 'none'; target.insertBefore(float, target.firstChild);
      }
      if (layout.lines && face && !target.hasAttribute('data-rapier-typography-protected-initial')) {
        target.style.setProperty('--md-drop-cap-font', face);
        paragraph.setAttribute('data-md-initial-font', face);
        if (context && initial) {
          const bodyStyle = view.getComputedStyle(target), initialStyle = view.getComputedStyle(initialNode);
          context.font = bodyStyle.fontStyle + ' ' + bodyStyle.fontWeight + ' 100px ' + bodyStyle.fontFamily;
          const cap = context.measureText('H').actualBoundingBoxAscent / 100;
          context.font = initialStyle.fontStyle + ' ' + initialStyle.fontWeight + ' 100px ' + face;
          const glyph = context.measureText(initial.text), ink = (glyph.actualBoundingBoxAscent + glyph.actualBoundingBoxDescent) / 100;
          if (cap > 0 && ink > 0) paragraph.setAttribute('data-md-initial-size', String(Math.min(3276,
            Math.max(1, Math.round(((layout.lines - 1) * type.line + type.body * cap) / ink * 2)))));
        }
      }
      applyTypography(target, {all: true});
      if (layout.caps === 'small') {
        const end = firstLineEnd(target);
        if (Number.isSafeInteger(end) && end >= 0 && end <= sourceText.length) {
          const range = document.createRange(), walker = document.createTreeWalker(target, 4);
          range.setStart(target, 0); range.setEnd(target, 0);
          let offset = 0, text;
          while ((text = walker.nextNode())) {
            if (offset + text.length >= end) { range.setEnd(text, end - offset); break; }
            offset += text.length;
          }
          const prefix = target.cloneNode(false), holder = document.createElement('div');
          prefix.append(range.cloneContents()); holder.append(prefix);
          const runs = docxBlocksFromDom(holder).blocks[0]?.runs || [];
          paragraph.setAttribute('data-md-first-line-end', String(runs.reduce((length, run) => length + (run.type === 'text' ? run.text.length : 0), 0)));
        }
      }
      await pause(work);
    }
  } finally { measure.remove(); }
}

function partPath(source, target) {
  if (!target || /[\\\u0000-\u0020\u007f?#]/.test(target) || /%(?:00|2f|5c)/i.test(target) || /^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('//'))
    return fail('DOCX contains an invalid internal relationship.');
  let decoded;
  try { decoded = decodeURIComponent(target); } catch (_) { return fail('DOCX contains an invalid part name.'); }
  if (/[\\\u0000-\u001f\u007f?#]/.test(decoded) || /%(?:2e|2f|5c)/i.test(decoded)) return fail('DOCX contains an invalid part name.');
  const parts = target.startsWith('/') ? [] : source.split('/').slice(0, -1);
  for (const component of decoded.split('/')) {
    if (!component || component === '.') continue;
    if (component === '..') { if (!parts.length) return fail('DOCX relationship escapes its package.', 'docx_relationship_escape'); parts.pop(); }
    else parts.push(component);
  }
  if (!parts.length) return fail('DOCX contains an empty part name.');
  return parts.join('/');
}

async function xmlText(bytes, work) {
  const utf16le = bytes[0] === 255 && bytes[1] === 254 || bytes[0] === 60 && bytes[1] === 0;
  const utf16be = bytes[0] === 254 && bytes[1] === 255 || bytes[0] === 0 && bytes[1] === 60;
  const decoder = new TextDecoder(utf16le ? 'utf-16le' : utf16be ? 'utf-16be' : 'utf-8', {fatal: true}), parts = [];
  for (let at = 0; at < bytes.length; at += 65536) {
    try { parts.push(decoder.decode(bytes.subarray(at, at + 65536), {stream: true})); }
    catch (_) { return fail('DOCX XML is not valid UTF-8 or UTF-16.'); }
    await work.checkpoint();
  }
  try { parts.push(decoder.decode()); }
  catch (_) { return fail('DOCX XML is not valid UTF-8 or UTF-16.'); }
  return parts.join('');
}

function twipsRow(node) {
  const spacing = child(child(node, 'w', 'pPr'), 'w', 'spacing');
  if (!spacing) return null;
  const twips = name => /^\d+$/.test(attr(spacing, 'w', name) || '') ? Number(attr(spacing, 'w', name)) : null;
  return {before: twips('before'), after: twips('after'), line: twips('line'), lineRule: attr(spacing, 'w', 'lineRule') || 'auto'};
}
const rounded = (value, places) => Number(value.toFixed(places));
const headingLevel = kind => Number(/^h([1-6])$/.exec(kind)?.[1] || 0);
const ownDefaults = (settings, kind) => nativeDocumentSpacing(settings, kind, headingLevel(kind) ? documentHeadingSize(settings, headingLevel(kind)) : referenceType(settings).body);

function ownExportSettings(stylesRoot, styles) {
  const defaults = child(stylesRoot, 'w', 'docDefaults'), runs = [child(styles.get('Normal'), 'w', 'rPr'), child(child(defaults, 'w', 'rPrDefault'), 'w', 'rPr')];
  const spacings = [styles.get('Normal'), child(defaults, 'w', 'pPrDefault')].map(twipsRow).filter(Boolean);
  const row = spacings.length ? spacings.reduceRight((under, over) => Object.fromEntries(Object.entries(over).map(([key, value]) => [key, value ?? under[key]]))) : null;
  const half = Number(runs.map(run => val(child(run, 'w', 'sz'))).find(Boolean));
  if (!row || !half) return null;
  const word = runs.some(run => attr(child(run, 'w', 'rFonts'), 'w', 'ascii') === 'Calibri') && row.after === 160 && row.lineRule !== 'exact';
  const fields = half === (word ? 22 : 26) ? {} : {fontsize: half / 2 + 'pt'};
  const read = () => {
    const settings = readDocumentSettings('---\n' + Object.entries(fields).map(([key, value]) => key + ': ' + (typeof value === 'string' ? value : JSON.stringify(value)) + '\n').join('') + '---\n');
    return word ? wordDocumentSettings(settings) : settings;
  };
  if (!word && row.lineRule === 'atLeast') {
    const preset = ['compact', 'roomy'].find(name => {
      const made = nativeDocumentSpacing({...read(), spacing: {preset: name}});
      return made.after === row.after && made.line === row.line;
    });
    if (preset) fields.spacing = {preset};
    else if (row.line !== ownDefaults(read(), 'paragraph').line) fields.linestretch = String(rounded(row.line / (referenceType(read()).body * 20), 3));
  }
  const spacing = {...fields.spacing}, plain = read();
  const rows = [['paragraph', row], ['item', twipsRow(styles.get('ListParagraph'))], ...[1, 2, 3, 4, 5, 6].map(level => ['h' + level, twipsRow(styles.get('Heading' + level))])];
  for (const [kind, made] of rows) {
    if (!made) continue;
    const usual = ownDefaults(plain, kind), own = {};
    for (const side of ['before', 'after']) if (made[side] !== null && made[side] !== usual[side]) own[side] = made[side] / 20;
    const size = headingLevel(kind) ? documentHeadingSize(plain, headingLevel(kind)) : referenceType(plain).body;
    if (made.lineRule === 'exact' && made.line !== null) own.line = rounded(made.line / (size * 20), 3);
    if (Object.keys(own).length) spacing[kind] = own;
  }
  if (Object.keys(spacing).length) fields.spacing = spacing;
  return {fields, settings: read()};
}

function ownExportBlocks(body, settings) {
  const blocks = Array.from(body.children).filter(node => !is(node, 'w', 'sectPr')).map(node => {
    const properties = child(node, 'w', 'pPr'), style = val(child(properties, 'w', 'pStyle'));
    const kind = !is(node, 'w', 'p') || child(properties, 'w', 'numPr') || child(properties, 'w', 'framePr') || child(properties, 'w', 'pBdr') ||
      !descendants(node, 'w', 'drawing').next().done ? null : !style || style === 'Normal' ? 'paragraph' : /^Heading[1-6]$/.test(style) ? 'h' + style.at(-1) : null;
    const row = kind && twipsRow(node);
    return row ? {node, row, usual: ownDefaults(settings, kind), own: {}} : null;
  });
  for (const block of blocks) {
    if (!block || block.row.line === null) continue;
    const {row, usual, own} = block;
    if (row.lineRule === 'auto') own.line = rounded(row.line / 240, 2);
    else if (row.line !== usual.line || row.lineRule !== usual.lineRule) own.line = row.line / 20 + 'pt' + (row.lineRule === 'atLeast' ? '+' : '');
  }
  blocks.forEach((block, index) => {
    if (!block) return;
    const gap = block.row.before ?? 0, previous = blocks[index - 1];
    if (!index) { if (gap) block.own.before = gap / 20; }
    else if (previous) {
      const usual = Math.max(previous.usual.after, block.usual.before);
      if (gap > usual) {
        if (previous.own.line !== undefined && block.own.line === undefined) previous.own.after = gap / 20;
        else block.own.before = gap / 20;
      } else if (gap < usual) {
        if (previous.usual.after > gap) previous.own.after = gap / 20;
        if (block.usual.before > gap) block.own.before = gap / 20;
      }
    }
    if (index === blocks.length - 1 && block.row.after !== null && block.row.after !== block.usual.after) block.own.after = block.row.after / 20;
  });
  return new Map(blocks.filter(block => block && Object.keys(block.own).length).map(block => [block.node, block.own]));
}

function paragraphProperties(node) {
  const out = {}, number = child(node, 'w', 'numPr');
  const spacing = child(node, 'w', 'spacing');
  const contextual = on(child(node, 'w', 'contextualSpacing'));
  if (contextual !== undefined) out.contextualSpacing = contextual;
  if (child(node, 'w', 'contextualSpacing') || ['beforeAutospacing', 'afterAutospacing', 'beforeLines', 'afterLines'].some(name => attr(spacing, 'w', name) != null))
    out.conditionalSpacing = true;
  if (spacing) {
    const twipsOf = raw => { const twips = measure(raw, null, -2147483648); return twips === null ? null : Math.max(0, twips); };
    out.hasSpacing = true;
    const beforeAuto = attr(spacing, 'w', 'beforeAutospacing'), afterAuto = attr(spacing, 'w', 'afterAutospacing');
    const beforeLines = twipsOf(attr(spacing, 'w', 'beforeLines')), afterLines = twipsOf(attr(spacing, 'w', 'afterLines'));
    const before = twipsOf(attr(spacing, 'w', 'before')), after = twipsOf(attr(spacing, 'w', 'after'));
    const line = twipsOf(attr(spacing, 'w', 'line')), lineRule = attr(spacing, 'w', 'lineRule');
    if (['1', 'true', 'on'].includes(beforeAuto)) { out.beforeAuto = true; out.beforeLines = null; out.spaceBefore = null; }
    else {
      if (['0', 'false', 'off'].includes(beforeAuto)) out.beforeAuto = false;
      if (beforeLines !== null) { out.beforeLines = beforeLines; out.spaceBefore = null; out.beforeAuto = false; }
      else if (before !== null) { out.spaceBefore = before; out.beforeLines = null; out.beforeAuto = false; }
    }
    if (['1', 'true', 'on'].includes(afterAuto)) { out.afterAuto = true; out.afterLines = null; out.spaceAfter = null; }
    else {
      if (['0', 'false', 'off'].includes(afterAuto)) out.afterAuto = false;
      if (afterLines !== null) { out.afterLines = afterLines; out.spaceAfter = null; out.afterAuto = false; }
      else if (after !== null) { out.spaceAfter = after; out.afterLines = null; out.afterAuto = false; }
    }
    if (line !== null && line > 0) {
      out.spaceLine = line;
      out.spaceLineRule = ['auto', 'exact', 'atLeast'].includes(lineRule) ? lineRule : 'auto';
    } else if (['auto', 'exact', 'atLeast'].includes(lineRule)) out.spaceLineRule = lineRule;
  }
  const indent = child(node, 'w', 'ind');
  const left = attr(indent, 'w', 'start') ?? attr(indent, 'w', 'left');
  if (measure(left, null, -2147483648) !== null) out.leftIndent = measure(left, null, -2147483648);
  const hanging = measure(attr(indent, 'w', 'hanging')), first = measure(attr(indent, 'w', 'firstLine'));
  if (hanging !== null) out.firstIndent = -hanging;
  else if (first !== null) out.firstIndent = first;
  for (const tab of children(child(node, 'w', 'tabs'), 'w', 'tab')) {
    const position = measure(attr(tab, 'w', 'pos'), null, -2147483648);
    if (position !== null) (out.tabs ||= new Map()).set(position, attr(tab, 'w', 'val'));
  }
  for (const [name, key] of [['jc', 'align'], ['outlineLvl', 'outline']]) {
    const value = val(child(node, 'w', name));
    if (value != null) out[key] = value;
  }
  const bidi = on(child(node, 'w', 'bidi'));
  if (bidi !== undefined) out.bidi = bidi;
  const pageBreakBefore = on(child(node, 'w', 'pageBreakBefore'));
  if (pageBreakBefore !== undefined) out.pageBreakBefore = pageBreakBefore;
  for (const [name, key] of [['suppressAutoHyphens', 'suppressHyphens'], ['overflowPunct', 'hangingPunctuation']]) {
    const value = on(child(node, 'w', name));
    if (value !== undefined) out[key] = value;
  }
  const frame = child(node, 'w', 'framePr');
  if (['drop', 'margin'].includes(attr(frame, 'w', 'dropCap'))) out.dropLines = whole(attr(frame, 'w', 'lines'), 3, 1, 12);
  for (const [name, key] of [['numId', 'numId'], ['ilvl', 'level']]) {
    const value = whole(val(child(number, 'w', name)), null, 0, name === 'ilvl' ? 8 : 2147483647);
    if (value !== null) out[key] = value;
  }
  return out;
}

function mergeParagraphProperties(...layers) {
  const result = Object.assign({}, ...layers), tabs = new Map(layers.flatMap(layer => [...(layer?.tabs || [])]));
  if (tabs.size) result.tabs = tabs;
  return result;
}

const DOCX_HIGHLIGHT_TO_RAPIER = Object.freeze({yellow:'yellow', green:'green', red:'red', blue:'blue', magenta:'purple'});
const DOCX_HIGHLIGHT_HEX = Object.freeze({black:'#000000', blue:'#0000ff', cyan:'#00ffff', green:'#00ff00',
  magenta:'#ff00ff', red:'#ff0000', yellow:'#ffff00', white:'#ffffff', darkBlue:'#000080', darkCyan:'#008080',
  darkGreen:'#008000', darkMagenta:'#800080', darkRed:'#800000', darkYellow:'#808000', darkGray:'#808080', lightGray:'#c0c0c0'});

function themeColor(node, colors) {
  const rgb = colors.get(attr(node, 'w', 'themeColor'));
  if (!rgb) return val(node);
  const tint = attr(node, 'w', 'themeTint'), shade = attr(node, 'w', 'themeShade'), amount = tint ?? shade;
  if (amount == null) return rgb;
  if (!/^[0-9a-f]{2}$/i.test(amount)) return rgb;
  const channels = [0,2,4].map(at => parseInt(rgb.slice(at,at + 2),16) / 255);
  const low = Math.min(...channels), high = Math.max(...channels), delta = high - low, light = (high + low) / 2;
  const ratio = parseInt(amount,16) / 255, nextLight = tint != null ? light * ratio + 1 - ratio : light * ratio;
  const saturation = delta ? delta / (1 - Math.abs(2 * light - 1)) : 0;
  const chroma = (1 - Math.abs(2 * nextLight - 1)) * saturation, minimum = nextLight - chroma / 2;
  return channels.map(channel => Math.round(255 * (minimum + (delta ? (channel - low) / delta * chroma : 0))).toString(16).padStart(2,'0')).join('');
}

function runProperties(node, theme = new Map(), inlineSize = true) {
  const out = {};
  const size = child(node, 'w', 'sz'), complexSize = child(node, 'w', 'szCs');
  if (inlineSize && (size || complexSize)) {
    const halfPoints = measure(val(size || complexSize), null, 1, 3276, 2);
    if (halfPoints !== null) out.halfPoints = halfPoints;
  }
  const fonts = child(node, 'w', 'rFonts'), font = (name, themed = name + 'Theme') => attr(fonts, 'w', name) || theme.get(attr(fonts, 'w', themed));
  const letter = is(node?.parentNode, 'w', 'r') && /\p{L}/u.exec(children(node.parentNode, 'w', 't').map(text => text.textContent).join(''))?.[0];
  const slot = letter && /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}]/u.test(letter) ? font('eastAsia') :
    letter && !/[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}]/u.test(letter) ? font('cs', 'cstheme') : null;
  const family = normalizeFontFamily(slot || font('ascii') || font('hAnsi') || font('eastAsia') || font('cs', 'cstheme'));
  if (family) out.family = family;
  for (const [name, key] of [['b', 'bold'], ['i', 'italic'], ['strike', 'strike'], ['vanish', 'hidden'], ['smallCaps', 'smallCaps']]) {
    const value = on(child(node, 'w', name));
    if (value !== undefined) out[key] = value;
  }
  const underline = child(node, 'w', 'u'), vertical = val(child(node, 'w', 'vertAlign'));
  if (underline) out.underline = val(underline) !== 'none';
  if (vertical != null) out.vertical = vertical;
  const color = themeColor(child(node, 'w', 'color'), theme);
  if (color && /^[0-9a-f]{6}$/i.test(color)) out.color = '#' + color.toLowerCase();
  else if (color === 'auto') out.color = null;
  const highlight = val(child(node, 'w', 'highlight'));
  if (Object.hasOwn(DOCX_HIGHLIGHT_HEX, highlight ?? '')) {
    out.highlight = highlight === 'yellow' ? 'default' : DOCX_HIGHLIGHT_TO_RAPIER[highlight] || highlight;
  }
  else if (highlight === 'none') out.highlight = null;
  const shading = child(node, 'w', 'shd'), fill = '#' + String(attr(shading, 'w', 'fill')).toLowerCase();
  if (out.highlight === undefined && val(shading) === 'clear' && /^#[0-9a-f]{6}$/.test(fill)) out.highlight = fill === HIGHLIGHT_HEX.yellow ? 'yellow' : fill;
  const language = languageTag(attr(child(node, 'w', 'lang'), 'w', 'val'));
  if (language) out.language = language;
  return out;
}

function mergeRunStyle(base, own) {
  const result = {...base, ...own};
  for (const key of ['bold', 'italic', 'strike', 'hidden', 'smallCaps']) if (Object.hasOwn(own, key)) result[key] = own[key] ? !base[key] : !!base[key];
  return result;
}

const styledWords = (words, runKey, formatting, href, title) => {
  let made = null;
  return {words, runKey, formatting, href, title, set html(value) { made = value; },
    get html() { return made ??= (href ? linkOpen(href, false, title) : '') + textStyle(this.words, formatting) + (href ? '</a>' : ''); }};
};
function textStyle(html, style) {
  if (!html) return html;
  const pieces = html.split(/(^(?:<br>)+|(?:<br>){2,}|(?:<br>)+$)/);
  if (pieces.length > 1) return pieces.map((piece, at) => at % 2 ? piece : textStyle(piece, style)).join('');
  for (const [key, tag] of [['bold','strong'], ['italic','em'], ['strike','s'], ['underline','u']]) if (style[key]) html = '<' + tag + '>' + html + '</' + tag + '>';
  if (style.vertical === 'superscript') html = '<sup>' + html + '</sup>';
  if (style.vertical === 'subscript') html = '<sub>' + html + '</sub>';
  const typed = {};
  if (style.halfPoints != null) typed.size = style.halfPoints / 2 + 'pt';
  if (style.color) typed.color = style.color;
  if (style.family) typed.family = style.family;
  try { html = typography.wrap(typed, html); } catch { if (!/<pre\b/i.test(html)) try { html = typography.wrap(typed, html.replace(/\s*[\r\n]+\s*/g, ' ')); } catch {} }
  if (style.highlight === 'default') html = '<mark>' + html + '</mark>';
  else if (style.highlight) {
    if (Object.values(DOCX_HIGHLIGHT_TO_RAPIER).includes(style.highlight)) html = '<mark data-rapier-highlight="' + style.highlight + '">' + html + '</mark>';
    else html = sourceToken('<mark style="background-color:' + (DOCX_HIGHLIGHT_HEX[style.highlight] || style.highlight) + '">') + html + sourceToken('</mark>');
  }
  return html;
}

const BLANK_LINE = '&nbsp;';
function sourceToken(source, visible = source) {
  return '<span class="rapier-source-token" data-rapier-source="' + escape(encodeURIComponent(source)) +
    '" data-rapier-visible="' + escape(encodeURIComponent(visible)) + '">' + htmlEscape(visible) + '</span>';
}
function blockToken(html) { return sourceToken(html, html.replace(/[ \t\r\n]/g, '\u00a0')); }
function importedText(text) {
  return String(text).replace(/(https?:\/\/[^\s<>"'\u00a0]+)\u00a0/gi, '$1 ').split(/([\t\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff])/u)
    .map(part => /^[\t\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]$/u.test(part)
      ? sourceToken('&#' + part.codePointAt(0) + ';') : escape(part)).join('');
}

let mathTexHalfPoints = 26;
const MATH_BORDER_EDGES = [['top', 'hideTop'], ['bottom', 'hideBot'], ['left', 'hideLeft'], ['right', 'hideRight']];
const MATH_BORDER_STRIKES = [['horizontalstrike', 'strikeH'], ['verticalstrike', 'strikeV'], ['updiagonalstrike', 'strikeBLTR'], ['downdiagonalstrike', 'strikeTLBR']];
const ommlSource = (node, halfPoints = 26) => {
  const saved = mathTexHalfPoints;
  mathTexHalfPoints = halfPoints;
  try { return (is(node, 'm', 'oMathPara') ? '$$' : '$') + mathTex(node).trim() + (is(node, 'm', 'oMathPara') ? '$$' : '$'); }
  finally { mathTexHalfPoints = saved; }
};
const MATH_TEX_SIZES = [['tiny', .5], ['scriptsize', .7], ['footnotesize', .8], ['small', .9], ['normalsize', 1], ['large', 1.2], ['Large', 1.44], ['LARGE', 1.728], ['huge', 2.074], ['Huge', 2.488]];
function mathSourceParts(source) {
  const dollars = /^(?:\$\$((?:(?!\$\$)[\s\S])+)\$\$|\$([^$]+)\$)$/.exec(source);
  if (dollars) return {tex: dollars[1] ?? dollars[2], display: dollars[1] !== undefined};
  if (!/[\r\n]/.test(source)) return null;
  try {
    const tokens = markdownParser().parse(source, {}), token = tokens[0];
    if (tokens.length === 1 && token.type === 'fence' && String(token.info || '').trim().split(/\s+/)[0].toLowerCase() === 'math' &&
        token.meta?.rapierFenceClosed === true && token.meta.mathSource === source) return {tex: token.content, display: true};
  } catch (_) {}
  return null;
}
function groupCommand(node) {
  const property = key => attr(child(child(node, 'm', 'groupChrPr'), 'm', key), 'm', 'val');
  const symbol = property('chr') ?? '⏟', below = (property('pos') ?? 'bot') === 'bot';
  if (symbol === '⏟' || symbol === '⏞') return below ? '\\underbrace' : '\\overbrace';
  const command = {__proto__: null, '⏜': 'overparen', '⏝': 'underparen', '⎴': 'overbracket', '⎵': 'underbracket'}[symbol];
  if (command) return '\\' + command;
  const arrow = {__proto__: null, '→': 'rightarrow', '←': 'leftarrow', '↔': 'leftrightarrow'}[symbol];
  if (arrow) return '\\' + (below ? 'under' : 'over') + arrow;
  const harpoon = {__proto__: null, '⇀': 'overrightharpoon', '↼': 'overleftharpoon'}[symbol];
  return harpoon && !below ? '\\' + harpoon : null;
}
const MATH_UNSTYLE_RANGES = [
  ['bold', 0x1d400, 0x1d41a, 0x1d7ce],
  ['italic', 0x1d434, 0x1d44e, null],
  ['bold-italic', 0x1d468, 0x1d482, null],
  ['script', 0x1d49c, 0x1d4b6, null],
  ['bold-script', 0x1d4d0, 0x1d4ea, null],
  ['fraktur', 0x1d504, 0x1d51e, null],
  ['double-struck', 0x1d538, 0x1d552, 0x1d7d8],
  ['bold-fraktur', 0x1d56c, 0x1d586, null],
  ['sans-serif', 0x1d5a0, 0x1d5ba, 0x1d7e2],
  ['bold-sans-serif', 0x1d5d4, 0x1d5ee, 0x1d7ec],
  ['sans-serif-italic', 0x1d608, 0x1d622, null],
  ['sans-serif-bold-italic', 0x1d63c, 0x1d656, null],
  ['monospace', 0x1d670, 0x1d68a, 0x1d7f6]
];
const MATH_UNSTYLE_LEGACY = new Map([
  [0x210e, ['italic', 104]],
  [0x212c, ['script', 66]], [0x2130, ['script', 69]], [0x2131, ['script', 70]], [0x210b, ['script', 72]],
  [0x2110, ['script', 73]], [0x2112, ['script', 76]], [0x2133, ['script', 77]], [0x211b, ['script', 82]],
  [0x212f, ['script', 101]], [0x210a, ['script', 103]], [0x2134, ['script', 111]],
  [0x212d, ['fraktur', 67]], [0x210c, ['fraktur', 72]], [0x2111, ['fraktur', 73]], [0x211c, ['fraktur', 82]], [0x2128, ['fraktur', 90]],
  [0x2102, ['double-struck', 67]], [0x210d, ['double-struck', 72]], [0x2115, ['double-struck', 78]],
  [0x2119, ['double-struck', 80]], [0x211a, ['double-struck', 81]], [0x211d, ['double-struck', 82]], [0x2124, ['double-struck', 90]]
]);
const MATH_UNSTYLE_GREEK = [
  ['bold', 0x1d6a8], ['italic', 0x1d6e2], ['bold-italic', 0x1d71c],
  ['bold-sans-serif', 0x1d756], ['sans-serif-bold-italic', 0x1d790]
];
const MATH_GREEK_SPECIAL_CP = [0x2207, 0x2202, 0x3f5, 0x3d1, 0x3f0, 0x3d5, 0x3f1, 0x3d6];

function mathUnstyleCodePoint(cp) {
  if (MATH_UNSTYLE_LEGACY.has(cp)) {
    const [variant, base] = MATH_UNSTYLE_LEGACY.get(cp);
    return {variant, text: String.fromCodePoint(base)};
  }
  for (const [variant, upper, lower, digit] of MATH_UNSTYLE_RANGES) {
    if (cp >= upper && cp < upper + 26) return {variant, text: String.fromCodePoint(65 + cp - upper)};
    if (cp >= lower && cp < lower + 26) return {variant, text: String.fromCodePoint(97 + cp - lower)};
    if (digit && cp >= digit && cp < digit + 10) return {variant, text: String.fromCodePoint(48 + cp - digit)};
  }
  for (const [variant, base] of MATH_UNSTYLE_GREEK) {
    if (cp >= base && cp < base + 25) return {variant, text: String.fromCodePoint(0x391 + cp - base)};
    if (cp === base + 25) return {variant, text: String.fromCodePoint(0x2207)};
    if (cp >= base + 26 && cp < base + 51) return {variant, text: String.fromCodePoint(0x3b1 + cp - (base + 26))};
    if (cp >= base + 51 && cp < base + 58) return {variant, text: String.fromCodePoint(MATH_GREEK_SPECIAL_CP[cp - (base + 50)])};
  }
  return null;
}

function mathUnstyleRunText(str) {
  const chars = Array.from(String(str || ''));
  if (!chars.length) return null;
  let variant = null, out = '';
  for (const ch of chars) {
    const res = mathUnstyleCodePoint(ch.codePointAt(0));
    if (!res) return null;
    if (variant === null) variant = res.variant;
    else if (variant !== res.variant) return null;
    out += res.text;
  }
  return variant ? {variant, text: out} : null;
}

function mathTex(node, inEqArr = false) {
  const text = value => String(value).replace(inEqArr ? /[\\{}$%#_^~\u2002\u2003\u2005\u205f\u2009]/g : /[\\{}$%#&_^~\u2002\u2003\u2005\u205f\u2009]/g, c => ({'\\':'\\backslash{}',
    '^':'\\text{\\textasciicircum}', '~':'\\text{\\textasciitilde}', '\u2003':'\\quad ', '\u2002':'\\enspace ', '\u2005':'\\;',
    '\u205f':'\\:', '\u2009':'\\,'}[c] || '\\' + c));
  const property = (name, key, fallback = null) => attr(child(child(node, 'm', name + 'Pr'), 'm', key), 'm', 'val') ?? fallback;
  const hidden = (name, key) => {
    const bit = child(child(node, 'm', name + 'Pr'), 'm', key);
    return bit ? !['0', 'false', 'off'].includes(attr(bit, 'm', 'val')) : false;
  };
  const contents = (parent, eqArrCtx = inEqArr) => Array.from(parent?.children || []).filter(n =>
    !(is(n, 'm') && n.localName.endsWith('Pr')) && !(is(n, 'w') && (n.localName === 'rPr' || n.localName === 'lastRenderedPageBreak' || MARKERS.includes(n.localName)))).map(n => mathTex(n, eqArrCtx)).join('');
  const part = name => contents(child(node, 'm', name));
  if (is(node, 'm', 't') || is(node, 'w', 't')) return text(node.textContent);
  if (is(node, 'w', 'br') || is(node, 'w', 'cr') || is(node, 'm', 'brk')) return ' \\\\ ';
  if (is(node, 'm', 'aln')) return ' & ';
  if (is(node, 'w', 'r')) return contents(node);
  if (!is(node, 'm')) return node.children.length ? contents(node) : text(node.textContent);
  const name = node.localName;
  if (name === 'oMath') {
    const words = run => Array.from(run.children).some(n => is(n, 'm', 't') || is(n, 'w', 't'));
    const breaks = run => is(run, 'm', 'r') && !words(run) && (Array.from(run.children).some(n => is(n, 'w', 'br') || is(n, 'w', 'cr')) ||
      !!child(child(run, 'm', 'rPr'), 'm', 'brk'));
    const kept = Array.from(node.children);
    while (kept.length && (breaks(kept.at(-1)) || is(kept.at(-1), 'w') && MARKERS.includes(kept.at(-1).localName))) kept.pop();
    return contents({children: kept});
  }
  if (['oMathPara', 'e', 'num', 'den', 'sub', 'sup', 'deg', 'lim', 'fName', 'box'].includes(name)) return contents(node);
  if (name === 'r') {
    const word = child(node, 'w', 'rPr');
    if (on(child(word, 'w', 'vanish'))) return '';
    const hasAln = hidden(name, 'aln'), hasBrk = hidden(name, 'brk');
    const prefix = (hasAln ? ' & ' : '') + (hasBrk ? ' \\\\ ' : '');
    let rawText = Array.from(node.children || []).filter(n => is(n, 'm', 't') || is(n, 'w', 't')).map(n => n.textContent).join('');
    let value = contents(node);
    if (!value) return prefix;
    const paint = attr(child(word, 'w', 'color'), 'w', 'val'), colored = tex => /^[0-9A-Fa-f]{6}$/.test(paint || '') ? '\\textcolor[HTML]{' + paint.toUpperCase() + '}{' + tex + '}' : tex;
    const half = Number(val(child(word, 'w', 'sz'))), ratio = half > 0 ? half / mathTexHalfPoints : 1,
      size = Math.abs(ratio - 1) < 0.04 ? null : MATH_TEX_SIZES.reduce((best, row) => Math.abs(Math.log(row[1] / ratio)) < Math.abs(Math.log(best[1] / ratio)) ? row : best)[0],
      struck = tex => ['strike', 'dstrike'].some(key => on(child(word, 'w', key))) ? '\\enclose{horizontalstrike}{' + tex + '}' : tex,
      painted = tex => prefix + (size && size !== 'normalsize' ? '{\\' + size + ' ' + colored(struck(tex)) + '}' : colored(struck(tex)));
    if (hidden(name, 'nor')) {
      const shape = property(name, 'sty', ''), bold = /b/.test(shape) || on(child(word, 'w', 'b')), italic = /i/.test(shape) || on(child(word, 'w', 'i'));
      const inner = bold && italic ? '\\textbf{\\textit{' + value + '}}' : bold ? '\\textbf{' + value + '}' : italic ? '\\textit{' + value + '}' : '\\text{' + value + '}';
      return painted(inner);
    }
    let script = property(name, 'scr', 'roman');
    const scripts = {roman:'', 'double-struck':'mathbb', script:'mathcal',
      fraktur:'mathfrak', 'sans-serif':'mathsf', monospace:'mathtt'};
    if (!Object.hasOwn(scripts, script)) script = 'roman';
    let style = property(name, 'sty') || (on(child(word, 'w', 'b')) ? (on(child(word, 'w', 'i')) ? 'bi' : 'b') : 'i');
    if (!['p', 'b', 'i', 'bi'].includes(style)) style = 'i';
    const unstyled = script === 'roman' ? mathUnstyleRunText(rawText) : null;
    if (unstyled) {
      value = text(unstyled.text);
      const mapVariant = {
        'double-struck': ['p', 'double-struck'],
        script: ['p', 'script'],
        'bold-script': ['b', 'script'],
        fraktur: ['p', 'fraktur'],
        'bold-fraktur': ['b', 'fraktur'],
        bold: ['b', 'roman'],
        italic: ['i', 'roman'],
        'bold-italic': ['bi', 'roman'],
        'sans-serif': ['p', 'sans-serif'],
        'bold-sans-serif': ['b', 'sans-serif'],
        'sans-serif-italic': ['i', 'sans-serif'],
        'sans-serif-bold-italic': ['bi', 'sans-serif'],
        monospace: ['p', 'monospace']
      }[unstyled.variant];
      if (mapVariant) [style, script] = mapVariant;
    }
    if (scripts[script]) value = '\\' + scripts[script] + '{' + value + '}';
    const command = style === 'bi' ? 'boldsymbol' : style === 'b' ? 'mathbf' : style === 'p' && !scripts[script] ? (/^[0-9.,+\-=*/()\[\]<>|&: !?]+$/.test(rawText) ? '' : 'mathrm') : '';
    return painted(command ? '\\' + command + '{' + value + '}' : value);
  }
  if (name === 'phant') {
    let current = node, show = true, zeroWidth = false, zeroAsc = false, zeroDesc = false, value;
    for (;;) {
      const properties = child(current, 'm', 'phantPr'), flag = (key, fallback = false) => {
        const bit = child(properties, 'm', key), value = bit ? attr(bit, 'm', 'val') ?? '1' : null;
        return ['1', 'true', 'on'].includes(value) || !['0', 'false', 'off'].includes(value) && fallback;
      };
      const visible = flag('show', true), width = flag('zeroWid'), ascent = flag('zeroAsc'), descent = flag('zeroDesc');
      show = show && visible; zeroWidth ||= width; zeroAsc ||= ascent; zeroDesc ||= descent;
      const base = child(current, 'm', 'e');
      if (!base) return '';
      const parts = Array.from(base.children).filter(n => !(is(n, 'm') && n.localName.endsWith('Pr')));
      if (parts.length === 1 && is(parts[0], 'm', 'phant')) { current = parts[0]; continue; }
      value = contents(base); break;
    }
    if (!show) {
      value = (zeroWidth ? '\\vphantom' : zeroAsc && zeroDesc ? '\\hphantom' : '\\phantom') + '{' + value + '}';
      if (!zeroWidth && zeroAsc && zeroDesc) return value;
    }
    if (zeroAsc || zeroDesc) value = '\\smash' + (zeroAsc && zeroDesc ? '' : zeroAsc ? '[t]' : '[b]') + '{' + value + '}';
    return show && zeroWidth ? '\\mathrlap{' + value + '}' : value;
  }
  if (name === 'f') return property('f', 'type') === 'noBar'
    ? '\\genfrac{}{}{0pt}{}{' + part('num') + '}{' + part('den') + '}'
    : '\\frac{' + part('num') + '}{' + part('den') + '}';
  if (name === 'rad') {
    const degree = hidden('rad', 'degHide') ? '' : part('deg');
    return '\\sqrt' + (degree ? '[{' + degree + '}]' : '') + '{' + part('e') + '}';
  }
  if (['sSub', 'sSup', 'sSubSup', 'sPre'].includes(name)) {
    const base = '{' + part('e') + '}', sub = name !== 'sSup' ? part('sub') : '', sup = name !== 'sSub' ? part('sup') : '';
    return name === 'sPre' ? '\\prescript{' + sup + '}{' + sub + '}' + base :
      base + (name !== 'sSup' ? '_{' + sub + '}' : '') + (name !== 'sSub' ? '^{' + sup + '}' : '');
  }
  if (name === 'nary') {
    const symbol = property(name, 'chr', '∫');
    const sub = hidden(name, 'subHide') ? '' : part('sub'), sup = hidden(name, 'supHide') ? '' : part('sup');
    const operator = {__proto__:null, '∑':'sum', '∏':'prod', '∐':'coprod', '∫':'int', '∬':'iint', '∭':'iiint',
      '∮':'oint', '⋃':'bigcup', '⋂':'bigcap', '⋁':'bigvee', '⋀':'bigwedge', '⨁':'bigoplus', '⨂':'bigotimes'}[symbol];
    return (operator ? '\\' + operator : '\\mathop{' + text(symbol) + '}') +
      (sub ? '_{' + sub + '}' : '') + (sup ? '^{' + sup + '}' : '') + '{' + part('e') + '}';
  }
  if (name === 'd') {
    const delimiter = value => {
      if (!value) return '.';
      if (/^[()[\]|/.]$/.test(value)) return value;
      const command = {__proto__:null, '{':'\\{', '}':'\\}', '‖':'\\|', '⟨':'\\langle ', '⟩':'\\rangle ',
        '⌊':'\\lfloor ', '⌋':'\\rfloor ', '⌈':'\\lceil ', '⌉':'\\rceil ', '\\':'\\backslash '}[value];
      return command || null;
    };
    const [opening, closing, between] = [property(name, 'begChr', '('), property(name, 'endChr', ')'), property(name, 'sepChr', '|')];
    const unusual = value => delimiter(value) ? '' : '\\text{' + text(value) + '}';
    const items = children(node, 'm', 'e'), only = items.length === 1 ? Array.from(items[0].children).filter(n => !(is(n, 'm') && n.localName.endsWith('Pr'))) : [];
    if (property(name, 'begChr', '(') === '(' && property(name, 'endChr', ')') === ')' && only.length === 1 && is(only[0], 'm', 'f') &&
        attr(child(child(only[0], 'm', 'fPr'), 'm', 'type'), 'm', 'val') === 'noBar')
      return '\\binom{' + contents(child(only[0], 'm', 'num')) + '}{' + contents(child(only[0], 'm', 'den')) + '}';
    return unusual(opening) + '\\left' + (delimiter(opening) || '.') +
      children(node, 'm', 'e').map(item => mathTex(item)).join(delimiter(between) ? '\\middle' + delimiter(between) : unusual(between)) +
      '\\right' + (delimiter(closing) || '.') + unusual(closing);
  }
  if (name === 'm') {
    const rows = children(node, 'm', 'mr').map(row => children(row, 'm', 'e')), columns = rows.reduce((max, row) => Math.max(max, row.length), 0), align = [];
    for (const column of children(child(child(node, 'm', 'mPr'), 'm', 'mcs'), 'm', 'mc')) {
      const properties = child(column, 'm', 'mcPr'), count = attr(child(properties, 'm', 'count'), 'm', 'val') ?? '1',
        value = attr(child(properties, 'm', 'mcJc'), 'm', 'val') ?? 'center';
      align.push(...Array(Math.min(whole(count, 1, 1), columns)).fill(['left', 'right'].includes(value) ? value[0] : 'c'));
    }
    while (align.length < columns) align.push('c');
    const body = rows.map(row => row.map(n => mathTex(n, false)).join(' & ')).join(' \\\\ ');
    return align.slice(0, columns).every(value => value === 'c') ? '\\begin{matrix}' + body + '\\end{matrix}' :
      '\\begin{array}{' + align.slice(0, columns).join('') + '}' + body + '\\end{array}';
  }
  if (name === 'eqArr') return '\\begin{aligned}' + children(node, 'm', 'e').map(n => mathTex(n, true)).join(' \\\\ ') + '\\end{aligned}';
  if (name === 'func') return '\\operatorname{' + part('fName') + '}{' + part('e') + '}';
  if (name === 'limLow' || name === 'limUpp') {
    const base = Array.from(child(node, 'm', 'e')?.children || []).filter(n => !(is(n, 'm') && n.localName.endsWith('Pr')));
    if (base.length === 1 && is(base[0], 'm', 'groupChr') && /^\\(?:over|under)(?:brace|paren|bracket)$/.test(groupCommand(base[0]) || '') &&
        (groupCommand(base[0]).startsWith('\\over') === (name === 'limUpp')))
      return mathTex(base[0]) + (name === 'limLow' ? '_' : '^') + '{' + part('lim') + '}';
    return (name === 'limLow' ? '\\underset' : '\\overset') + '{' + part('lim') + '}{' + part('e') + '}';
  }
  if (name === 'bar') return (property(name, 'pos', 'bot') === 'bot' ? '\\underline' : '\\overline') + '{' + part('e') + '}';
  if (name === 'acc') {
    const symbol = property(name, 'chr', '\u0302');
    if (!symbol) return part('e');
    const accent = {__proto__:null, '\u0302':'hat', '\u0303':'tilde', '\u0304':'bar', '\u0305':'overline', '\u0306':'breve',
      '\u0307':'dot', '\u0308':'ddot', '\u030c':'check', '\u20d7':'vec', '→':'vec'}[symbol];
    return (accent ? '\\' + accent : '\\overset{' + text(symbol) + '}') + '{' + part('e') + '}';
  }
  if (name === 'groupChr') {
    const symbol = property(name, 'chr', '⏟'), below = property(name, 'pos', 'bot') === 'bot';
    return (groupCommand(node) || (below ? '\\underset' : '\\overset') + '{' + text(symbol) + '}') + '{' + part('e') + '}';
  }
  if (name === 'borderBox') {
    const edges = MATH_BORDER_EDGES.filter(([, key]) => !hidden(name, key)).map(([notation]) => notation),
      strikes = MATH_BORDER_STRIKES.filter(([, key]) => hidden(name, key)).map(([notation]) => notation),
      word = child(child(child(node, 'm', 'borderBoxPr'), 'm', 'ctrlPr'), 'w', 'rPr'), options = [];
    for (const [tag, attribute, option] of [['color', 'val', 'mathcolor'], ['shd', 'fill', 'mathbackground']]) {
      const value = attr(child(word, 'w', tag), 'w', attribute);
      if (/^[\da-f]{6}$/i.test(value || '')) options.push(option + '=#' + value.toUpperCase());
    }
    if (edges.length === 4 && !strikes.length && !options.length) return '\\boxed{' + part('e') + '}';
    const notation = [...(edges.length === 4 ? ['box'] : edges), ...strikes];
    return notation.length ? '\\enclose{' + notation.join(' ') + '}' + (options.length ? '[' + options.join(',') + ']' : '') + '{' + part('e') + '}' : part('e');
  }
  return contents(node);
}

function webArchive(bytes) {
  const latin = new TextDecoder('windows-1252'), plain = from => latin.decode(from), found = {page: null, charset: '', pictures: new Map()};
  const cut = (from, to) => {
    let at = from;
    const headers = {};
    for (let name = ''; at < to;) {
      let end = bytes.indexOf(10, at); if (end < 0 || end > to) end = to;
      const line = plain(bytes.subarray(at, end)).replace(/\r$/, ''); at = end + 1;
      if (!line) { if (name) break; continue; }
      const field = /^([!-9;-~]+):\s*(.*)$/.exec(line);
      if (field) headers[name = field[1].toLowerCase()] = field[2]; else if (name) headers[name] += ' ' + line.trim();
    }
    return {headers, from: at, to};
  };
  const marks = boundary => {
    const mark = utf8.encode('--' + boundary), at = [];
    for (let i = bytes.indexOf(45); i >= 0; i = bytes.indexOf(45, i + 1))
      if ((!i || bytes[i - 1] === 10) && mark.every((byte, k) => bytes[i + k] === byte)) { at.push(i); i += mark.length - 1; }
    return at.map((start, index) => [bytes.indexOf(10, start) + 1, at[index + 1] ?? bytes.length]).filter(([from]) => from);
  };
  const body = ({headers, from, to}) => {
    const part = bytes.subarray(from, to), coding = (headers['content-transfer-encoding'] || '').trim().toLowerCase();
    if (coding === 'base64') { try { return Uint8Array.from(atob(plain(part).replace(/[^A-Za-z0-9+/=]/g, '')), byte => byte.charCodeAt(0)); } catch (_) { return new Uint8Array(); } }
    if (coding !== 'quoted-printable') return part;
    const out = new Uint8Array(part.length); let length = 0;
    for (let i = 0; i < part.length; i++) {
      const code = part[i] === 61 ? plain(part.subarray(i + 1, i + 3)) : '';
      if (/^\r?\n/.test(code)) i += code[0] === '\r' ? 2 : 1;
      else if (/^[\da-f]{2}$/i.test(code)) { out[length++] = parseInt(code, 16); i += 2; }
      else out[length++] = part[i];
    }
    return out.subarray(0, length);
  };
  const read = (part, depth) => {
    const type = part.headers['content-type'] || '', boundary = /boundary\s*=\s*(?:"([^"]+)"|([^\s;]+))/i.exec(type);
    if (/^multipart\//i.test(type) && boundary && depth < 4) { for (const [from, to] of marks(boundary[1] || boundary[2])) read(cut(from, to), depth + 1); return; }
    if (/^(?:text\/html|application\/xhtml)/i.test(type)) { if (!found.page) { found.page = body(part); found.charset = /charset\s*=\s*"?([\w-]+)/i.exec(type)?.[1] || ''; } }
    else if (/^image\//i.test(type)) for (const name of [part.headers['content-location'], part.headers['content-id']?.replace(/^<|>$/g, '').replace(/^/, 'cid:')]) if (name) found.pictures.set(name.trim(), body(part));
  };
  read(cut(0, bytes.length), 0);
  return found.page ? found : null;
}
const wordsIn = (bytes, charset = '') => {
  const head = new TextDecoder('windows-1252').decode(bytes.subarray(0, 2048));
  const name = bytes[0] === 255 && bytes[1] === 254 ? 'utf-16le' : bytes[0] === 254 && bytes[1] === 255 ? 'utf-16be' : charset || /<meta[^>]*charset\s*=\s*["']?([\w-]+)/i.exec(head)?.[1] || '';
  if (name) try { return new TextDecoder(name).decode(bytes); } catch (_) {}
  try { return new TextDecoder('utf-8', {fatal: true}).decode(bytes); } catch (_) { return new TextDecoder('windows-1252').decode(bytes); }
};

async function wholeArchive(blob) {
  const from = Math.max(0, blob.size - 65557), tail = new Uint8Array(await blob.slice(from).arrayBuffer());
  for (let at = tail.length - 22, blank = true; blank && at >= 0; at--) {
    if (tail[at] === 80 && tail[at + 1] === 75 && tail[at + 2] === 5 && tail[at + 3] === 6 && !tail[at + 20] && !tail[at + 21])
      return at + 22 === tail.length ? blob : blob.slice(0, from + at + 22, blob.type);
    blank = [0, 9, 10, 13, 32].includes(tail[at + 21]);
  }
  return blob;
}
export async function readDocx(blob, {embedImage, checkCurrent, signal, onProgress, work, name = 'Word.dotx', inspect = false, plain = false, imagesAtOnce = 1, inside = false} = {}) {
  if (!(blob instanceof Blob) || blob.size > ARCHIVE_LIMITS.bytes) return fail('DOCX exceeds 128 MiB.');
  if (typeof DOMParser !== 'function') return fail('DOCX import requires an XML parser.');
  work ||= createImportWork({signal, checkCurrent, onProgress});
  work.check();
  const progress = (fraction, stage) => { work.check(); (onProgress || work.onProgress)?.({fraction, stage}); work.check(); };
  progress(0, 'archive');
  const files = await openArchive(await wholeArchive(blob), {work});
  try {
  work.check();
  const entries = new Map(files.entries.filter(entry => !entry.directory).map(entry => [entry.name, entry]));
  const warnings = new Set(), xmlCache = new Map(), relationCache = new Map(), converted = new Map(), naturalWidths = new Map(), readablePictures = new Map(), imageRequests = [], rawBlocks = [];
  const missingPictures = new Map(), missingPlaces = new Set(), pictureBytes = async path => missingPictures.get(path) || files.read(path);
  const stats = {paragraphs: 0, images: 0, uniqueImages: 0, tables: 0, footnotes: 0, endnotes: 0, comments: 0};
  let xmlBytes = 0, elements = 0, outputBytes = 0;
  const warn = text => warnings.add(text);
  let looks = 0;
  let revisionMode = 'accepted';
  const revisionNodes = new WeakMap(), revisionMarkers = new WeakMap(), revisions = [], reviewMarker = '\uFFFERapierWordRevision\uFFFF';
  const revision = node => {
    let row = revisionNodes.get(node);
    if (!row) {
      const author = (attr(node, 'w', 'author') || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 256) || 'Word', stated = attr(node, 'w', 'date'), date = validCommentDate(stated) ? stated : null;
      row = {id: String(revisions.length), author, date};
      revisionNodes.set(node, row); revisions.push(row);
    }
    return row;
  };
  const account = html => {
    if (html.length > ARCHIVE_LIMITS.bytes - outputBytes) return fail('Converted DOCX exceeds 128 MiB.');
    outputBytes += utf8.encode(html).length;
    if (outputBytes > ARCHIVE_LIMITS.bytes) return fail('Converted DOCX exceeds 128 MiB.');
    return html;
  };
  const readXml = async (path, family, rootName) => {
    if (xmlCache.has(path)) {
      const root = xmlCache.get(path);
      if (!is(root, family, rootName)) return fail('DOCX contains invalid XML: ' + path, 'docx_xml_invalid');
      return root;
    }
    const entry = entries.get(path);
    if (!entry) return fail('DOCX is missing a required part: ' + path);
    xmlBytes += entry.size;
    if (entry.size > DOCX_LIMITS.xmlBytes || xmlBytes > DOCX_LIMITS.totalXmlBytes) return fail('DOCX XML exceeds the import limit.');
    let source = await xmlText(await files.read(path), work);
    if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(source)) return fail('DOCX XML declarations are not supported.', 'docx_xml_declaration');
    {
      let preDepth = 0, preElements = elements;
      for (let i = 0; i < source.length; i++) {
        if (source.charCodeAt(i) !== 60) continue;
        const c1 = source.charCodeAt(i + 1);
        if (c1 === 33) {
          if (source.startsWith('<!--', i)) { const e = source.indexOf('-->', i + 4); if (e < 0) break; i = e + 2; continue; }
          if (source.startsWith('<![CDATA[', i)) { const e = source.indexOf(']]>', i + 9); if (e < 0) break; i = e + 2; continue; }
          continue;
        }
        if (c1 === 63) { const e = source.indexOf('?>', i + 2); if (e < 0) break; i = e + 1; continue; }
        if (c1 === 47) { if (preDepth > 0) preDepth--; const e = source.indexOf('>', i + 2); if (e < 0) break; i = e; continue; }
        let j = i + 1, q = 0;
        while (j < source.length) {
          const ch = source.charCodeAt(j);
          if (q) { if (ch === q) q = 0; }
          else if (ch === 34 || ch === 39) q = ch;
          else if (ch === 62) break;
          j++;
        }
        if (j >= source.length) break;
        if (++preElements > DOCX_LIMITS.elements) return fail('DOCX XML structure exceeds the import limit.');
        if (source.charCodeAt(j - 1) !== 47 && ++preDepth > DOCX_LIMITS.depth) return fail('DOCX XML structure exceeds the import limit.');
        i = j;
      }
    }
    await work.checkpoint();
    let document;
    try { document = new DOMParser().parseFromString(source, 'application/xml'); }
    catch (_) { return fail('DOCX contains invalid XML: ' + path, 'docx_xml_invalid'); }
    source = null;
    work.check();
    if (!is(document.documentElement, family, rootName))
      return fail('DOCX contains invalid XML: ' + path, 'docx_xml_invalid');
    const stack = [{next: document.documentElement}];
    while (stack.length) {
      const frame = stack.at(-1), node = frame.next;
      if (!node) { stack.pop(); continue; }
      frame.next = stack.length > 1 ? node.nextElementSibling : null;
      if (++elements > DOCX_LIMITS.elements || stack.length > DOCX_LIMITS.depth) return fail('DOCX XML structure exceeds the import limit.');
      if (node.localName === 'parsererror') return fail('DOCX contains invalid XML: ' + path, 'docx_xml_invalid');
      const historical = frame.historical || is(node, 'w') && /^(?:(?:pPr|rPr|sectPr|tblPr|tblGrid|trPr|tcPr)Change|numberingChange)$/.test(node.localName);
      if (historical && !frame.historical) looks++;
      if (node.firstElementChild) stack.push({next: node.firstElementChild, historical});
      if ((elements & 127) === 0) await work.checkpoint();
    }
    xmlCache.set(path, document.documentElement);
    return document.documentElement;
  };
  const usablePath = (source, target) => { try { return partPath(source, target); } catch (error) { if (error.code === 'docx_relationship_escape') throw error; return null; } };
  const relationships = async source => {
    if (relationCache.has(source)) return relationCache.get(source);
    const at = source.lastIndexOf('/'), path = source ? source.slice(0, at + 1) + '_rels/' + source.slice(at + 1) + '.rels' : '_rels/.rels';
    const result = new Map();
    if (entries.has(path)) for (const node of children(await readXml(path, 'rel', 'Relationships'), 'rel', 'Relationship')) {
      if ((result.size & 127) === 0) await work.checkpoint();
      const id = node.getAttribute('Id'), type = node.getAttribute('Type'), target = node.getAttribute('Target'), mode = node.getAttribute('TargetMode');
      if (!id || !type || result.has(id)) continue;
      const kind = NS.r.flatMap(namespace => type.startsWith(namespace + '/') ? [type.slice(namespace.length + 1)] : [])[0] ||
        ({'http://schemas.microsoft.com/office/2011/relationships/commentsExtended': 'commentsExtended',
          'http://schemas.microsoft.com/office/2016/09/relationships/commentsIds': 'commentsIds',
          'http://schemas.microsoft.com/office/2018/08/relationships/commentsExtensible': 'commentsExtensible'}[type] || '');
      result.set(id, {kind, type, target, external: mode === 'External', path: mode === 'External' ? null : usablePath(source, target)});
    }
    relationCache.set(source, result);
    return result;
  };
  const related = async (source, kind, required = false) => {
    const matches = [...(await relationships(source)).values()].filter(row => row.kind === kind), match = matches.find(row => entries.has(row.path));
    if (required && !match) return fail('DOCX has no ' + kind + ' part.');
    if (matches.length && !match) warn(LEFT_OUT);
    return match?.path || null;
  };
  const mainPath = await related('', 'officeDocument', true);
  const types = await readXml('[Content_Types].xml', 'ct', 'Types'), overrides = new Map(), defaults = new Map();
  for (const node of children(types, 'ct')) {
    if (((overrides.size + defaults.size) & 127) === 0) await work.checkpoint();
    const type = node.getAttribute('ContentType');
    if (node.localName === 'Override') {
      const path = usablePath('', node.getAttribute('PartName'));
      if (path && !overrides.has(path)) overrides.set(path, type);
    } else if (node.localName === 'Default') {
      const extension = (node.getAttribute('Extension') || '').toLowerCase();
      if (extension && !defaults.has(extension)) defaults.set(extension, type);
    }
  }
  const contentType = path => (type => type === 'image/svg' ? 'image/svg+xml' : type)(overrides.get(path) || defaults.get(path.slice(path.lastIndexOf('.') + 1).toLowerCase()) || '');
  if (!['document', 'template'].some(kind => contentType(mainPath) === 'application/vnd.openxmlformats-officedocument.wordprocessingml.' + kind + '.main+xml'))
    return fail('Only ordinary DOCX documents and DOTX templates can be imported.');
  const sourceParts = [...(await relationships('')).values()].filter(row => row.type === DOCX_SOURCE.relationship);
  let canonical = null, base = null, equations = new Map(), baselineParts = null;
  if (sourceParts.length) {
    const sourcePart = sourceParts[0];
    const stored = sourceParts.length === 1 && !sourcePart.external && contentType(sourcePart.path) === DOCX_SOURCE.type ? await readDocxSource(files, sourcePart.path, work) : null;
    baselineParts = stored?.parts ?? null;
    if (stored?.exact) canonical = stored.source; else { base = stored?.source ?? null; equations = stored?.equations ?? equations; }
    if (canonical === null) warn('The stored Markdown does not match this Word file. Current Word content was imported.');
  }
  progress(.2, 'native');
  const main = await readXml(mainPath, 'w', 'document'), body = child(main, 'w', 'body');
  if (!body) return fail('DOCX has no document body.');
  if (canonical !== null && Array.from(descendants(body, 'w')).some(node => ['ins','del','moveFrom','moveTo'].includes(node.localName)) &&
      !wordReview(canonical).changes.length) { base = canonical; canonical = null; }
  if (inside) canonical = base = null;
  const project = canonical === null;
  if (inspect) return {canonical, pictures: [...entries.keys()].filter(path => path.startsWith('word/media/')).length};
  const carriedLists = project ? await carriedDocxListLayouts(base, baselineParts, files, main, mainPath, work) : new Map();
  const spacingBody = project && base === null && !sourceParts.length &&
    ![...entries.keys()].some(path => path === DOCX_SOURCE.path || path === 'docProps/custom.xml' || path.startsWith('customXml/')) &&
    ![...(await relationships(mainPath)).values()].some(row => row.kind === 'customXml') &&
    Array.from(body.children).every(node => is(node, 'w', 'p') || is(node, 'w', 'sectPr')) &&
    !descendants(body, 'w', 'docGrid').next().value ? children(body, 'w', 'p') : [];
  const proseSpacings = new Map();
  const sections = Array.from(descendants(body, 'w', 'sectPr'));
  const newPage = section => {
    const next = sections[sections.indexOf(section) + 1], paper = row => ['w', 'h'].map(side => attr(child(row, 'w', 'pgSz'), 'w', side)).join('x');
    return !next || !['continuous', 'nextColumn'].includes(val(child(next, 'w', 'type'))) || child(next, 'w', 'pgSz') && paper(next) !== paper(section);
  };
  const stylesPath = await related(mainPath, 'styles'), numberingPath = await related(mainPath, 'numbering');
  const settingsPath = await related(mainPath, 'settings');
  const nativeSettings = settingsPath ? await readXml(settingsPath, 'w', 'settings') : null;
  const autoHyphens = on(child(nativeSettings, 'w', 'autoHyphenation')) === true;
  const tracking = on(child(nativeSettings, 'w', 'trackRevisions')) === true;
  const stylesRoot = stylesPath ? await readXml(stylesPath, 'w', 'styles') : null;
  const styles = new Map(), styleCache = new Map();
  let defaultStyle = null;
  for (const node of children(stylesRoot, 'w', 'style')) {
    if ((styles.size & 127) === 0) await work.checkpoint();
    const id = attr(node, 'w', 'styleId');
    const key = id || '\u0000' + styles.size;
    styles.set(key, node);
    if (attr(node, 'w', 'type') === 'paragraph' && ['1','true','on'].includes(attr(node, 'w', 'default'))) defaultStyle = key;
  }
  const fontsPath = await related(mainPath, 'fontTable'), fontAssets = [], seenFonts = new Set(), fontKinds = new Map();
  const builtinFontFamilies = new Set(Object.values(FONT_STACKS).map(stack => stack.name).filter(Boolean));
  if (fontsPath) {
    const fontRelations = await relationships(fontsPath);
    for (const font of children(await readXml(fontsPath, 'w', 'fonts'), 'w', 'font')) {
      await work.checkpoint();
      const family = attr(font, 'w', 'name'), familyParts = [];
      let builtin = true;
      for (const kind of ['embedRegular', 'embedBold', 'embedItalic', 'embedBoldItalic']) {
        const embedded = child(font, 'w', kind);
        if (!embedded) continue;
        await work.checkpoint();
        const part = fontRelations.get(attr(embedded, 'r', 'id'));
        if (!part || part.kind !== 'font' || part.external || !entries.has(part.path)) { builtin = false; warn(FONT_KINDS); continue; }
        const key = family + '\u0000' + part.path;
        if (seenFonts.has(key)) continue;
        seenFonts.add(key);
        const bytes = await files.read(part.path), fontKey = attr(embedded, 'w', 'fontKey'), type = contentType(part.path);
        const bundled = DOCX_FONTS.find(face => (face.family === family || face.also === family) && 'embed' + face.style === ({embedItalic: 'embedRegular', embedBoldItalic: 'embedBold'}[kind] || kind));
        const digest = bundled && type === DOCX_FONT_TYPE && /^\{?[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\}?$/i.test(fontKey || '') ?
          await sha256(obfuscateDocxFont(bytes, fontKey)) : null;
        const own = []; if (digest) for (const face of DOCX_FONTS) if (face.family === bundled.family) own.push(face.sha256, (await wordFace(face)).sha256);
        const sameBuiltin = !!digest && (own.includes(digest) || digest.startsWith(fontKey.replace(/[{}-]/g, '').toLowerCase()));
        builtin &&= sameBuiltin;
        familyParts.push({name: part.path, family, bytes, key: fontKey, type, subsetted: ['1', 'true', 'on'].includes(attr(embedded, 'w', 'subsetted'))});
      }
      const kind = val(child(font, 'w', 'family')), lowerFamily = String(family || '').trim().toLowerCase();
      const knownSans = /^(?:calibri(?: light)?|arial(?: narrow| unicode ms)?|helvetica(?: neue)?|segoe ui(?: light| semibold)?|tahoma|verdana|trebuchet ms|aptos(?: display| narrow)?|liberation sans|noto sans|dejavu sans|carlito|candara|corbel|century gothic|franklin gothic.*|gill sans.*|futura|optima)$/.test(lowerFamily);
      const knownSerif = /^(?:cambria|times new roman|times|georgia|garamond|palatino(?: linotype)?|book antiqua|bookman old style|century(?: schoolbook)?|constantia|baskerville|didot|bodoni.*|liberation serif|noto serif|dejavu serif|caladea)$/.test(lowerFamily);
      const knownMono = /^(?:consolas|courier new|courier|lucida console|monaco|menlo|liberation mono|dejavu sans mono|cascadia (?:mono|code))$/.test(lowerFamily);
      if (!familyParts.length || !builtin) fontKinds.set(family,
        val(child(font, 'w', 'pitch')) === 'fixed' || kind === 'modern' || (!kind || kind === 'auto') && knownMono ? 'mono' :
        knownSans ? null :
        kind === 'roman' || (!kind || kind === 'auto') && knownSerif ? 'serif' :
        kind === 'script' ? 'hand' : null);
      if (familyParts.length && builtin) builtinFontFamilies.add(family);
      else for (const part of familyParts) {
        try {
          const asset = await readDocxFontPart(part, {asset: project, checkCurrent: work.check});
          if (asset) fontAssets.push(asset);
        } catch (_) {
          work.check();
          warn(FONT_KINDS);
        }
        await work.checkpoint();
      }
    }
  }
  const themePath = await related(mainPath, 'theme'), theme = new Map();
  if (themePath) {
    const themeRoot = await readXml(themePath, 'a', 'theme'), scheme = child(child(themeRoot, 'a', 'themeElements'), 'a', 'clrScheme');
    for (const entry of children(scheme, 'a')) {
      const rgb = child(entry, 'a', 'srgbClr')?.getAttribute('val') || child(entry, 'a', 'sysClr')?.getAttribute('lastClr');
      if (rgb && /^[0-9a-f]{6}$/i.test(rgb)) theme.set(entry.localName, rgb);
    }
    for (const [name, key] of [['dark1','dk1'], ['dark2','dk2'], ['light1','lt1'], ['light2','lt2'], ['text1','dk1'], ['text2','dk2'], ['background1','lt1'], ['background2','lt2'], ['hyperlink','hlink'], ['followedHyperlink','folHlink']])
      if (theme.has(key)) theme.set(name, theme.get(key));
    const fontScheme = child(child(themeRoot, 'a', 'themeElements'), 'a', 'fontScheme');
    for (const level of ['major', 'minor']) for (const [script, names] of [['latin', ['Ascii', 'HAnsi']], ['ea', ['EastAsia']], ['cs', ['Bidi']]]) {
      const typeface = child(child(fontScheme, 'a', level + 'Font'), 'a', script)?.getAttribute('typeface');
      if (typeface) for (const name of names) theme.set(level + name, typeface);
    }
  }
  const propertiesOf = (node, inlineSize = true) => runProperties(node, theme, inlineSize);
  const docDefaults = child(stylesRoot, 'w', 'docDefaults');
  const defaultParagraph = paragraphProperties(child(child(docDefaults, 'w', 'pPrDefault'), 'w', 'pPr'));
  const defaultRun = propertiesOf(child(child(docDefaults, 'w', 'rPrDefault'), 'w', 'rPr'), false);
  const defaultHalfPoints = measure(val(child(child(styles.get('Normal'), 'w', 'rPr'), 'w', 'sz')) ??
    val(child(child(child(docDefaults, 'w', 'rPrDefault'), 'w', 'rPr'), 'w', 'sz')), 26, 1, 3276, 2);
  const defaultLineSpacing = child(child(child(docDefaults, 'w', 'pPrDefault'), 'w', 'pPr'), 'w', 'spacing');
  const defaultLineTwips = measure(attr(defaultLineSpacing, 'w', 'line'), null, 1, 31680);
  const pictureMeasure = {em: defaultHalfPoints / 2 * 12700, body: defaultHalfPoints / 2,
    line: !defaultLineTwips ? defaultHalfPoints / 2 * 1.2 : ['auto', null].includes(attr(defaultLineSpacing, 'w', 'lineRule')) ?
      defaultHalfPoints / 2 * 1.2 * defaultLineTwips / 240 : defaultLineTwips / 20};
  const runSetting = (properties, name) => {
    let found = child(properties, 'w', name);
    for (let id = val(child(properties, 'w', 'rStyle')), depth = 0; !found && id && depth < 32; depth++) {
      const node = styles.get(id); found = child(child(node, 'w', 'rPr'), 'w', name); id = val(child(node, 'w', 'basedOn'));
    }
    return found;
  };
  const ownExport = project && base === null && [...styles.values()].some(node => val(child(node, 'w', 'name')) === STRUCTURAL_EMPHASIS_NAME)
    ? ownExportSettings(stylesRoot, styles) : null;
  const ownSpacing = ownExport ? ownExportBlocks(body, ownExport.settings) : new Map();
  const importedSettings = readDocumentSettings(base ?? ''), indentPoints = referenceType(ownExport?.settings ?? importedSettings).body;
  const hasVerbatimStyle = [...styles.values()].some(node => val(child(node, 'w', 'name')) === 'Verbatim Char');
  const legacyRapierCode = !hasVerbatimStyle && (base !== null || [...styles.values()].some(node => val(child(node, 'w', 'name')) === STRUCTURAL_EMPHASIS_NAME));
  const legacyCodePoints = base !== null && importedSettings.fontsize ? referenceType(importedSettings).body : ownExport ? referenceType(ownExport.settings).body : defaultHalfPoints / 2;
  const legacyCodeSizes = new Set([21, 22, Math.round(legacyCodePoints * .85 * 2), Math.round(Math.round(legacyCodePoints * 2) * .85)]);
  const itemSpace = nativeDocumentSpacing(importedSettings, 'item');
  const listSpace = child(child([...styles].find(([id]) => id.toLowerCase() === 'listparagraph')?.[1], 'w', 'pPr'), 'w', 'spacing');
  const looseGap = Math.max(240, ...['before', 'after'].map(side => Math.max(itemSpace[side] || 0, measure(attr(listSpace, 'w', side), 0, 0)) + 240));
  const style = (id, chain = []) => {
    if (!id) return {p: {}, r: {}};
    if (styleCache.has(id)) return styleCache.get(id);
    const node = chain.includes(id) || chain.length >= 32 ? null : styles.get(id);
    if (!node) { warn('Some referenced styles were missing; their text was retained.'); return {p: {}, r: {}}; }
    const parent = val(child(node, 'w', 'basedOn')), parentNode = styles.get(parent);
    const base = parentNode && attr(parentNode, 'w', 'type') === attr(node, 'w', 'type') ? style(parent, [...chain, id]) : {p: {}, r: {}};
    const own = propertiesOf(child(node, 'w', 'rPr'), attr(node, 'w', 'type') === 'character');
    const structuralStyle = id.toLowerCase() === STRUCTURAL_EMPHASIS.toLowerCase() && attr(node, 'w', 'type') === 'paragraph' &&
      val(child(node, 'w', 'name')) === STRUCTURAL_EMPHASIS_NAME && parent === 'Normal' ||
      id.toLowerCase() === 'rapiertableheader' && attr(node, 'w', 'type') === 'character' && val(child(node, 'w', 'name')) === 'Rapier table header' && !parent;
    const structuralBold = structuralStyle && own.bold === true && Object.keys(own).length === 1 && !child(node, 'w', 'pPr')?.children.length;
    const pPrNode = child(node, 'w', 'pPr'), rPrNode = child(node, 'w', 'rPr');
    const keepNext = on(child(pPrNode, 'w', 'keepNext')) ?? base.keepNext;
    const tableRtl = attr(node, 'w', 'type') === 'table' ? on(child(child(node, 'w', 'tblPr'), 'w', 'bidiVisual')) ?? base.tableRtl : undefined;
    const styleHalfPoints = measure(val(child(rPrNode, 'w', 'sz') || child(rPrNode, 'w', 'szCs')), null, 1, 3276, 2) ?? base.styleHalfPoints ?? null;
    const result = {p: mergeParagraphProperties(base.p, paragraphProperties(pPrNode)), r: mergeRunStyle(base.r, own),
      keepNext, tableRtl, styleHalfPoints, structuralBold: structuralBold || base.structuralBold && !Object.hasOwn(own, 'bold')};
    styleCache.set(id, result);
    return result;
  };
  const headingFromStyleToken = token => {
    if (!token) return null;
    const s = String(token).trim();
    const numbered = /^(?:Heading|Heading_20_|Titre|Überschrift|Ueberschrift|T[íi]tulo|Titolo|Kop|Rubrik|Nagłówek|Заголовок|标题|見出し|제목)[ _-]*([1-9])$/i.exec(s);
    if (numbered) return Number(numbered[1]);
    if (/^(?:Title|Document[ _-]*Title|Cover[ _-]*Title|Book[ _-]*Title|Chapter(?:[ _-]*(?:Heading|Title))?|Part(?:[ _-]*(?:Heading|Title))?|Heading|Header|Titel)$/i.test(s)) return 1;
    if (/^(?:Subtitle|Sub[ _-]*title|Subheading|Sub[ _-]*heading|Section(?:[ _-]*(?:Heading|Title))?|Major[ _-]*Heading|Custom[ _-]*Heading(?:[ _-]*1)?|Untertitel|Sous[ _-]*titre)$/i.test(s)) return 2;
    if (/^(?:Subsection|Sub[ _-]*section(?:[ _-]*(?:Heading|Title))?|Minor[ _-]*Heading|Custom[ _-]*Heading[ _-]*2)$/i.test(s)) return 3;
    const customNum = /^Custom[ _-]*Heading[ _-]*([1-9])$/i.exec(s);
    if (customNum) return Number(customNum[1]);
    return null;
  };
  const semanticHeadingLevel = (id, effectiveProps, warnOnDeep = false) => {
    if (tocLevelOf(id)) return null;
    const rawOutline = whole(effectiveProps?.outline, null, 0, 9);
    if (rawOutline !== null && rawOutline < 6) return rawOutline + 1;
    if (rawOutline !== null && rawOutline >= 6 && rawOutline < 9) {
      if (warnOnDeep) warn('Headings deeper than level six became ordinary paragraphs.');
      return null;
    }
    const visited = new Set();
    for (let cur = id; cur && !visited.has(cur) && visited.size < 32;) {
      visited.add(cur);
      const node = styles.get(cur), name = val(child(node, 'w', 'name'));
      const matched = headingFromStyleToken(cur) ?? headingFromStyleToken(name);
      if (matched !== null) {
        if (matched > 6) {
          if (warnOnDeep) warn('Headings deeper than level six became ordinary paragraphs.');
          return null;
        }
        return matched;
      }
      cur = val(child(node, 'w', 'basedOn'));
    }
    if ((canonical === null && base === null) && id && styles.has(id) &&
        !/^(?:Normal|Body[ _-]*Text|Default|List[ _-]*Paragraph|Quote|Intense[ _-]*Quote|Caption|Header|Footer|Footnote[ _-]*Text|Endnote[ _-]*Text|Comment[ _-]*Text|TOC[ _-]*\d+)$/i.test(id)) {
      const resolved = style(id);
      if (resolved.keepNext && resolved.r.bold && resolved.styleHalfPoints >= 28 && !resolved.p.numId) {
        return resolved.styleHalfPoints >= 44 ? 1 : resolved.styleHalfPoints >= 36 ? 2 : resolved.styleHalfPoints >= 30 ? 3 : 4;
      }
    }
    return null;
  };
  const namedHeading = id => {
    const visited = new Set();
    for (let cur = id; cur && !visited.has(cur) && visited.size < 32; cur = val(child(styles.get(cur), 'w', 'basedOn'))) {
      visited.add(cur);
      if (headingFromStyleToken(cur) !== null || headingFromStyleToken(val(child(styles.get(cur), 'w', 'name'))) !== null) return true;
    }
    return false;
  };
  const tocLevelOf = id => {
    if (!id) return null;
    const node = styles.get(id), name = val(child(node, 'w', 'name'));
    const m = /^TOC[ _-]*([1-9])$/i.exec(id) || /^toc[ _-]*([1-9])$/i.exec(name || '');
    return m ? Math.min(6, Number(m[1])) : null;
  };
  const abstracts = new Map(), numbers = new Map(), counts = new Map(), restarted = new Set(), levelCache = new Map();
  if (numberingPath) {
    const root = await readXml(numberingPath, 'w', 'numbering');
    for (const node of children(root, 'w', 'abstractNum')) {
      if ((abstracts.size & 127) === 0) await work.checkpoint();
      const id = whole(attr(node, 'w', 'abstractNumId'));
      if (id === null || abstracts.has(id)) continue;
      const levels = new Map();
      for (const level of children(node, 'w', 'lvl')) {
        const index = whole(attr(level, 'w', 'ilvl'), null, 0, 8);
        if (index !== null && !levels.has(index)) levels.set(index, level);
      }
      abstracts.set(id, {levels, link: val(child(node, 'w', 'numStyleLink'))});
    }
    for (const node of children(root, 'w', 'num')) {
      if ((numbers.size & 127) === 0) await work.checkpoint();
      const id = whole(attr(node, 'w', 'numId'));
      if (id !== null && !numbers.has(id)) numbers.set(id, node);
    }
  }
  const numberingLevels = (id, chain = []) => {
    if (levelCache.has(id)) return levelCache.get(id);
    const definition = abstracts.get(id);
    if (!definition) return null;
    const instance = definition.link && !chain.includes(id) && chain.length < 32 && styles.has(definition.link) ? numbers.get(style(definition.link).p.numId) : null;
    const levels = instance && numberingLevels(whole(val(child(instance, 'w', 'abstractNumId'))), [...chain, id]) || definition.levels;
    if (!chain.length) levelCache.set(id, levels);
    return levels;
  };
  const numbering = (properties, styleId) => {
    if (!properties.numId) return null;
    const missing = () => { warn('Some referenced styles were missing; their text was retained.'); return null; };
    const instance = numbers.get(properties.numId);
    if (!instance) return missing();
    const abstractId = whole(val(child(instance, 'w', 'abstractNumId'))), levels = numberingLevels(abstractId) || new Map();
    let index = properties.level ?? 0;
    if (properties.level == null) for (const [level, node] of levels) if (val(child(node, 'w', 'pStyle')) === styleId) index = level;
    const override = children(instance, 'w', 'lvlOverride').find(node => whole(attr(node, 'w', 'ilvl'), null, 0, 8) === index);
    const level = child(override, 'w', 'lvl') || levels.get(index);
    if (!level) return missing();
    const format = val(child(level, 'w', 'numFmt')) || 'decimal';
    if (format === 'none') return null;
    if (!['decimal','bullet'].includes(format)) warn('Custom list markers became ordinary numbered or bulleted lists.');
    const template = val(child(level, 'w', 'lvlText')) || '';
    if (format !== 'bullet' && template && template !== '%' + (index + 1) + '.' && template !== '%' + (index + 1) + ')')
      warn('Custom list markers became ordinary numbered or bulleted lists.');
    const start = whole(val(child(override, 'w', 'startOverride')), whole(val(child(level, 'w', 'start')), 1, 0, 999999999), 0, 999999999);
    const key = abstractId + ':' + index, first = child(override, 'w', 'startOverride') && !restarted.has(properties.numId + ':' + index);
    if (first) restarted.add(properties.numId + ':' + index);
    const ordinal = Math.min(first ? start : counts.get(key) ?? start, 999999999);
    counts.set(key, ordinal + 1);
    for (const [deeper, candidate] of levels) if (deeper > index) {
      const restart = whole(val(child(candidate, 'w', 'lvlRestart')), null, 0, 9);
      if (restart !== 0 && (restart === null || index < restart)) {
        counts.delete(abstractId + ':' + deeper);
        for (const [numId, number] of numbers) if (whole(val(child(number, 'w', 'abstractNumId'))) === abstractId) restarted.delete(numId + ':' + deeper);
      }
    }
    return {id: properties.numId, level: index, tag: format === 'bullet' ? 'ul' : 'ol', ordinal, unmarked: format === 'bullet' && !template,
      delimiter: template.endsWith(')') ? ')' : '.', p: paragraphProperties(child(level, 'w', 'pPr'))};
  };
  const alignment = properties => {
    const value = properties.align;
    if (!value) return null;
    if (['left','right','center'].includes(value)) return value;
    if (value === 'start') return properties.bidi ? 'right' : 'left';
    if (value === 'end') return properties.bidi ? 'left' : 'right';
    if (value === 'both') return 'justify';
    warn('Distributed paragraph alignment became justified text.');
    return 'justify';
  };
  const layoutAttribute = layout => {
    const marker = formatLayout(layout);
    return marker ? ' data-md-layout="' + escape(encodeURIComponent(marker)) + '"' : '';
  };
  const measuredLevel = levels => {
    const value = Number(levels.toFixed(6));
    return indentLevel(value) ? value : 0;
  };
  const quoteDepthOf = id => {
    const node = styles.get(id), name = val(child(node, 'w', 'name')), deeper = /^Quote([2-9]|[1-9]\d)$/i.exec(id || '');
    if (/^quote$/i.test(id || '') || /^(?:intense quote|block text)$/i.test(name || '')) return 1;
    return deeper && name?.toLowerCase() === 'quote ' + deeper[1] && /^quote$/i.test(val(child(node, 'w', 'basedOn')) || '') ? Number(deeper[1]) : 0;
  };
  const quoteRule = properties => {
    const borders = child(properties, 'w', 'pBdr');
    const edge = child(borders, 'w', on(child(properties, 'w', 'bidi')) ? 'right' : 'left');
    return val(edge) === 'single' && attr(edge, 'w', 'sz') === '12' && attr(edge, 'w', 'space') === '8';
  };
  let activeWordSpacing = false, computedDocSpacing = null;
  const resolveTwipsSpacing = (props, halfPoints, samePrev = false, sameNext = false) => {
    const fontPt = (halfPoints || defaultHalfPoints || 24) / 2;
    const before = props.contextualSpacing && samePrev ? 0 :
      props.beforeAuto ? 100 :
      props.beforeLines != null ? Math.round(props.beforeLines / 100 * fontPt * 24) :
      (props.spaceBefore ?? 0);
    const after = props.contextualSpacing && sameNext ? 0 :
      props.afterAuto ? 100 :
      props.afterLines != null ? Math.round(props.afterLines / 100 * fontPt * 24) :
      (props.spaceAfter ?? 0);
    const rule = props.spaceLine != null ? (props.spaceLineRule || 'auto') : 'auto';
    const line = props.spaceLine ?? 240;
    return {before, after, line, rule};
  };
  const docSpacingRowOf = sp => {
    if (sp.rule !== 'auto') return null;
    const before = Math.round(sp.before / 20 * 100) / 100;
    const after = Math.round(sp.after / 20 * 100) / 100;
    const line = Math.round(sp.line / 240 * 100) / 100;
    return before >= 0 && before <= 720 && after >= 0 && after <= 720 && line >= 0.5 && line <= 4 ? {before, after, line} : null;
  };
  const blockSpacingOf = (node, id, named, effective, heading, list, quote, definition, tocLevel, context) => {
    if (!activeWordSpacing || context.tableCell || context.note || definition || tocLevel) return null;
    const adjStyle = (el, d) => {
      const adj = d < 0 ? el?.previousElementSibling : el?.nextElementSibling;
      return is(adj, 'w', 'p') ? (val(child(child(adj, 'w', 'pPr'), 'w', 'pStyle')) || defaultStyle) : null;
    };
    const sp = resolveTwipsSpacing(effective, named.styleHalfPoints, id != null && adjStyle(node, -1) === id, id != null && adjStyle(node, 1) === id);
    const kind = heading ? 'h' + heading : list ? 'item' : quote ? 'quote' : 'paragraph';
    const settingsNow = {...importedSettings, ...(computedDocSpacing ? {spacing: computedDocSpacing} : {})};
    const rapierRow = documentSpacing(settingsNow, kind);
    const wordRow = documentSpacing(wordDocumentSettings(settingsNow), kind);
    const out = {};
    if (Math.abs(sp.before - Math.round(rapierRow.before * 20)) > 1 || Math.abs(sp.before - Math.round(wordRow.before * 20)) > 1)
      out.before = Math.min(720, Math.max(0, Math.round(sp.before / 20 * 100) / 100));
    if (Math.abs(sp.after - Math.round(rapierRow.after * 20)) > 1 || Math.abs(sp.after - Math.round(wordRow.after * 20)) > 1)
      out.after = Math.min(720, Math.max(0, Math.round(sp.after / 20 * 100) / 100));
    if (sp.rule === 'auto') {
      if (Math.abs(sp.line - Math.round(rapierRow.line * 240)) > 2 || Math.abs(sp.line - Math.round(wordRow.line * 240)) > 2) {
        const factor = Math.round(sp.line / 240 * 100) / 100;
        if (factor >= 0.5 && factor <= 4) out.line = factor;
      }
    } else {
      const pts = Math.round(sp.line / 20 * 100) / 100;
      if (pts > 0 && pts <= 720) out.line = String(pts) + (sp.rule === 'atLeast' ? 'pt+' : 'pt');
    }
    return Object.keys(out).length ? out : null;
  };
  const paragraphLayout = (properties, heading, list, base, blockSpacing = null) => {
    const layout = {}, align = alignment(properties);
    if (align) layout.align = align;
    const step = indentPoints * 40;
    const left = properties.leftIndent ?? base;
    const indent = list?.id === 'toc-list' ? 0 : measuredLevel((left - base) / step);
    if (indent) layout.indent = indent;
    if (list && !heading && list.id !== 'toc-list') {
      const hanging = list.tag === 'ol' ? 660 : 240;
      const numberTab = [...(properties.tabs || [])].filter(([, kind]) => kind === 'num' || kind === 'left').sort(([a], [b]) => a - b)[0]?.[0];
      const first = measuredLevel(((numberTab ?? left) - left) / step);
      const marker = measuredLevel((left + (properties.firstIndent ?? -hanging) - (base - hanging)) / step);
      if (first) layout.first = first;
      if (marker) layout.marker = marker;
    } else if (!heading && properties.firstIndent) layout.first = measuredLevel(properties.firstIndent / step);
    if (!heading) {
      if (properties.dropLines) layout.lines = properties.dropLines;
      if (autoHyphens && properties.suppressHyphens !== true) layout.hyphens = 'auto';
      if (properties.hangingPunctuation) layout.hanging = 'on';
      if (properties.smallCapsLead) layout.caps = 'small';
    }
    if (blockSpacing) Object.assign(layout, blockSpacing);
    return layout;
  };
  const chooseAlternate = node => {
    for (const choice of children(node, 'mc', 'Choice')) {
      const required = (choice.getAttribute('Requires') || '').trim().split(/\s+/).filter(Boolean);
      if (required.length && required.every(prefix => ['w','a','wp','pic','wps','wpg','wpc','a14','w14','w15'].some(family => NS[family]?.includes(choice.lookupNamespaceURI?.(prefix))))) return choice;
    }
    return child(node, 'mc', 'Fallback') || children(node, 'mc', 'Choice')[0] || {children: []};
  };
  const quoteControl = node => is(node, 'w', 'sdt') && val(child(child(node, 'w', 'sdtPr'), 'w', 'tag')) === 'rapier:quote';
  const consumedDetailsEnds = new WeakSet(), detailsPointCache = new WeakMap(), bookmarkIndexes = new WeakMap();
  const sequence = async container => {
    const blocks = [], stack = [{nodes: container?.children || [], at: 0}];
    let visited = 0;
    while (stack.length) {
      const frame = stack.at(-1), node = frame.nodes[frame.at++];
      if (!node) { stack.pop(); continue; }
      if ((visited++ & 127) === 0) await work.checkpoint();
      if (is(node, 'w', 'p') || is(node, 'w', 'tbl') || is(node, 'w', 'altChunk') || quoteControl(node)) blocks.push(node);
      else if (is(node, 'w', 'sdt')) stack.push({nodes: child(node, 'w', 'sdtContent')?.children || [], at: 0});
      else if (is(node, 'mc', 'AlternateContent')) stack.push({nodes: chooseAlternate(node).children, at: 0});
      else if (is(node, 'w', 'customXml')) {
        stack.push({nodes: node.children, at: 0});
      } else if (is(node, 'w', 'ins') || is(node, 'w', 'moveTo')) stack.push({nodes: node.children, at: 0});
      else if (is(node, 'w', 'del') || is(node, 'w', 'moveFrom')) looks++;
      else if (is(node, 'w') && ['commentRangeStart','commentRangeEnd','bookmarkStart','bookmarkEnd'].includes(node.localName)) blocks.push(node);
      else if (is(node, 'w') && ['sectPr','tcPr','tblPr','tblGrid','trPr',...MARKERS].includes(node.localName)) continue;
      else if ([...descendants(node)].some(inner => is(inner, 'w', 'p') || is(inner, 'w', 'tbl'))) stack.push({nodes: node.children, at: 0});
      else if (node.textContent.trim() || is(node, 'w', 'r')) blocks.push(holder('p', node));
      else warn(LEFT_OUT);
    }
    const broken = new Set();
    for (;;) {
      const consumed = [];
      try { return await disclosed(blocks, broken, consumed); }
      catch (error) {
        if (error.code !== 'docx_details_boundary' || !error.ids.some(id => !broken.has(id))) throw error;
        for (const mark of consumed) consumedDetailsEnds.delete(mark);
        for (const id of error.ids) broken.add(id);
      }
    }
  };
  const disclosed = async (blocks, broken, consumed) => {
    const result = [], ranges = [], active = new Map(), used = new Set();
    const destination = () => ranges.at(-1)?.blocks || result;
    const transparent = node => is(node, 'w') && (node.localName.endsWith('Pr') || MARKERS.includes(node.localName) ||
      node.localName === 'r' && Array.from(node.children).every(transparent));
    const edge = (mark, block, start) => {
      for (let node = mark; node !== block; node = node.parentNode) {
        if (!node.parentNode) return false;
        const siblings = Array.from(node.parentNode.children), at = siblings.indexOf(node);
        if ((start ? siblings.slice(0, at) : siblings.slice(at + 1)).some(node => !transparent(node))) return false;
      }
      return true;
    };
    const refuse = (...marks) => { throw Object.assign(new Error('Broken disclosure'), {code: 'docx_details_boundary', ids: marks.flatMap(mark => !mark.nodeType ? mark.id : DETAILS_BOOKMARK.exec(attr(mark, 'w', 'name') || '')?.[2] ?? [])}); };
    const point = mark => {
      if (detailsPointCache.has(mark)) return detailsPointCache.get(mark);
      let root = mark; while (root.parentNode) root = root.parentNode;
      let index = bookmarkIndexes.get(root);
      if (!index) {
        index = {starts: new Map(), ends: new Map()};
        for (const [kind, name] of [['starts', 'bookmarkStart'], ['ends', 'bookmarkEnd']])
          for (const node of descendants(root, 'w', name)) {
            const id = whole(attr(node, 'w', 'id')), values = index[kind].get(id) || [];
            values.push(node); index[kind].set(id, values);
          }
        bookmarkIndexes.set(root, index);
      }
      const siblings = Array.from(mark.parentNode?.children || []), at = siblings.indexOf(mark);
      const bookmark = node => is(node, 'w', 'bookmarkStart') || is(node, 'w', 'bookmarkEnd');
      let first = at, last = at; while (first && bookmark(siblings[first - 1])) first--;
      while (last + 1 < siblings.length && bookmark(siblings[last + 1])) last++;
      const group = new Set(siblings.slice(first, last + 1)), names = new Map();
      for (const node of group) if (is(node, 'w', 'bookmarkStart') && DETAILS_BOOKMARK.test(attr(node, 'w', 'name') || '')) {
        const name = attr(node, 'w', 'name'), values = names.get(name) || []; values.push(node); names.set(name, values);
      }
      if ([...names.keys()].filter(name => DETAILS_BOOKMARK.exec(name)[1] !== 'end').length > 1) refuse(mark);
      for (const values of names.values()) {
        let closed = 0;
        for (const node of values) {
          const id = whole(attr(node, 'w', 'id')), ends = index.ends.get(id) || [];
          if (id === null || index.starts.get(id)?.length !== 1 || ends.length > 1 || ends.some(end => !group.has(end))) refuse(mark, node);
          closed += ends.length;
        }
        if (closed !== 1 || values.length > 2) refuse(mark);
        for (const node of values) detailsPointCache.set(node, values[0]);
      }
      return detailsPointCache.get(mark);
    };
    for (const node of blocks) {
      await work.checkpoint();
      const standalone = is(node, 'w', 'bookmarkStart') || is(node, 'w', 'bookmarkEnd');
      const starts = is(node, 'w', 'bookmarkStart') ? [node] : [...descendants(node, 'w', 'bookmarkStart')];
      const endings = new Map(), seen = new Set();
      for (const mark of starts) {
        const match = DETAILS_BOOKMARK.exec(attr(mark, 'w', 'name') || '');
        if (!match) continue;
        const id = match[2];
        if (broken.has(id)) continue;
        if (!standalone && !is(node, 'w', 'p') && !(match[1] === 'end' && active.has(id))) continue;
        const canonical = point(mark);
        if (seen.has(canonical) || consumedDetailsEnds.has(canonical)) continue;
        seen.add(canonical);
        if (match[1] === 'end') {
          if (!active.has(id) || !edge(mark, node, false)) refuse(mark);
          if (endings.has(id)) refuse(mark);
          endings.set(id, canonical); continue;
        }
        if (used.has(id) || !edge(mark, node, true) || ranges.length >= DOCX_LIMITS.depth) refuse(mark);
        const range = {id, open: match[1] === 'open', blocks: []};
        ranges.push(range); active.set(id, range); used.add(id);
      }
      if (!standalone) destination().push(node);
      while (endings.size) {
        const range = ranges.at(-1), mark = range && endings.get(range.id);
        if (!mark) refuse(...ranges.slice(-1), ...[...endings.keys()].map(id => ({id})));
        endings.delete(range.id);
        ranges.pop(); active.delete(range.id); consumedDetailsEnds.add(mark); consumed.push(mark);
        destination().push({details: range});
      }
    }
    if (ranges.length) refuse(...ranges);
    return result;
  };
  let headed = false;
  const sectionWidth = section => {
    const size = child(section, 'w', 'pgSz'), margins = child(section, 'w', 'pgMar');
    const width = measure(attr(size, 'w', 'w'), 12240, 1, 31680);
    const left = measure(attr(margins, 'w', 'left'), 1440, 0, 31680), right = measure(attr(margins, 'w', 'right'), 1440, 0, 31680);
    const gutter = measure(attr(margins, 'w', 'gutter'), 0, 0, 31680);
    const usable = width > left + right + gutter, text = usable ? width - left - right - gutter : 9360;
    if (children(section, 'w', 'headerReference').length || children(section, 'w', 'footerReference').length)
      headed = true;
    const columns = whole(attr(child(section, 'w', 'cols'), 'w', 'num'), 1, 1, 64) > 1;
    if (columns) warn('Multiple columns became one continuous text flow.');
    const contentWidth = text * 635;
    return {width: contentWidth, sectionWidth: contentWidth, columns, assumed: !size || !margins || !usable};
  };
  const chartTable = async (chart, context) => {
    warn('Charts became tables of their data.');
    const relation = (await relationships(context.path)).get(attr(chart, 'r', 'id'));
    if (relation?.kind !== 'chart' || relation.external || !entries.has(relation.path)) return {html: ''};
    const space = await readXml(relation.path, 'c', 'chartSpace'), drawn = child(space, 'c', 'chart');
    const points = node => {
      const values = new Map(), source = child(node, 'c', 'strRef') || child(node, 'c', 'numRef') || child(node, 'c', 'multiLvlStrRef');
      const cache = source ? child(source, 'c', 'strCache') || child(source, 'c', 'numCache') || child(source, 'c', 'multiLvlStrCache') : child(node, 'c', 'strLit') || child(node, 'c', 'numLit');
      const level = cache && (child(cache, 'c', 'lvl') || cache);
      for (const point of children(level, 'c', 'pt')) {
        const index = whole(point.getAttribute('idx'), null, 0, 100000);
        if (index !== null && !values.has(index)) values.set(index, child(point, 'c', 'v')?.textContent ?? '');
      }
      if (!source && !cache && child(node, 'c', 'v')) values.set(0, child(node, 'c', 'v').textContent);
      return values;
    };
    const series = [...descendants(child(drawn, 'c', 'plotArea') || space, 'c', 'ser')].slice(0, DOCX_LIMITS.tableColumns - 1).map(row => ({
      name: points(child(row, 'c', 'tx') || row).get(0) || '',
      categories: points(child(row, 'c', 'cat') || child(row, 'c', 'xVal') || row), values: points(child(row, 'c', 'val') || child(row, 'c', 'yVal') || row)}));
    const count = Math.min(10000, Math.max(0, ...series.flatMap(row => [...row.categories.keys(), ...row.values.keys()].map(index => index + 1))));
    const title = [...descendants(child(child(drawn, 'c', 'title'), 'c', 'tx') || space, 'a', 't')].filter(() => child(drawn, 'c', 'title')).map(node => node.textContent).join('').trim();
    if (!project) return {html: series.length ? 'x' : '', block: true, semantic: true};
    if (!series.length) return {html: title ? account('<p>' + importedText(title) + '</p>') : '', block: true, semantic: true};
    const categories = series.find(row => row.categories.size)?.categories || new Map();
    const cell = (tag, text) => '<' + tag + '>' + importedText(text) + '</' + tag + '>';
    const rows = Array.from({length: count}, (_, index) => '<tr>' + cell('td', categories.get(index) ?? '') + series.map(row => cell('td', row.values.get(index) ?? '')).join('') + '</tr>');
    return {html: account((title ? '<p>' + importedText(title) + '</p>' : '') + '<table><thead><tr>' + cell('th', '') + series.map(row => cell('th', row.name)).join('') +
      '</tr></thead><tbody>' + rows.join('') + '</tbody></table>'), block: true, semantic: true};
  };
  const groupPictures = node => {
    const group = is(node, 'w', 'drawing') && [...descendants(node, 'wpg', 'wgp')][0];
    const members = group ? [...descendants(group, 'pic', 'pic')] : [];
    if (members.length < 2 || [...descendants(group, 'w', 'txbxContent')].length) return null;
    const scale = (node, attribute) => {
      let factor = 1;
      for (let at = node.parentNode; at; at = at.parentNode) {
        if (is(at, 'wpg', 'wgp') || is(at, 'wpg', 'grpSp')) {
          const box = child(child(at, 'wpg', 'grpSpPr'), 'a', 'xfrm');
          const outer = measure(child(box, 'a', 'ext')?.getAttribute(attribute), null, 1, 27273042316900, EMU), inner = measure(child(box, 'a', 'chExt')?.getAttribute(attribute), null, 1, 27273042316900, EMU);
          if (outer && inner) factor *= outer / inner;
        }
        if (at === group) break;
      }
      return factor;
    };
    const turn = node => {
      const levels = [];
      for (let at = node.parentNode; at; at = at.parentNode) {
        if (is(at, 'wpg', 'wgp') || is(at, 'wpg', 'grpSp')) {
          const box = child(child(at, 'wpg', 'grpSpPr'), 'a', 'xfrm'), on = name => ['1', 'true', 'on'].includes(box?.getAttribute(name));
          levels.unshift(turnMatrix(whole(box?.getAttribute('rot'), 0, -2147483647) / 60000, on('flipH'), on('flipV')));
        }
        if (at === group) break;
      }
      return levels.reduce(multiplyTurns, [1, 0, 0, 1]);
    };
    return members.map(member => ({member, scaleX: scale(member, 'cx'), scaleY: scale(member, 'cy'), matrix: turn(member)}));
  };
  const leftOut = () => { warn(PICTURE_OUT); return {html: ''}; };
  const readable = async path => {
    if (readablePictures.has(path)) return readablePictures.get(path);
    await work.checkpoint();
    let info = null;
    const size = entries.get(path).size, bytes = size && size <= PICTURE_BYTES ? await pictureBytes(path) : null;
    if (bytes) try {
      if (isJxl(bytes)) info = {...inspectJPEGXL(bytes, false, {animatedPixels: PLAYBACK_PIXELS}), type: 'image/jxl'};
      else try { info = inspectRaster(bytes, {maximumPixels: ASSET_PIXELS}); }
      catch (error) {
        if (contentType(path) !== 'image/svg+xml') throw error;
        info = inspectSVG(bytes);
        if (!sanitizeSvgText(await xmlText(bytes, work))) info = null;
      }
    } catch (_) { work.check(); info = null; }
    readablePictures.set(path, info);
    return info;
  };
  const drawnWords = async (node, context) => {
    const ids = [...descendants(node, 'dgm', 'relIds')][0], relation = ids && (await relationships(context.path)).get(attr(ids, 'r', 'dm'));
    const root = relation?.kind === 'diagramData' && entries.has(relation.path) ? await readXml(relation.path, 'dgm', 'dataModel') : node;
    const lines = [...descendants(root, 'a', 'p')].map(line => [...descendants(line, 'a', 't')].map(text => text.textContent).join('')).filter(line => line.trim());
    if (!lines.length) return leftOut();
    warn('Text boxes became normal-flow content in source order.');
    let html = '';
    for (const line of lines) html += '<p>' + await imported(line) + '</p>';
    return {html: project ? html : 'x', block: true, semantic: true};
  };
  const chunks = new Map();
  const chunk = async (node, context) => {
    if (!chunks.has(node)) chunks.set(node, await chunkHtml(node, context));
    return chunks.get(node);
  };
  const chunkHtml = async (node, context) => {
    const relation = (await relationships(context.path)).get(attr(node, 'r', 'id')), path = relation?.kind === 'aFChunk' && relation.path;
    const lost = () => { warn(LEFT_OUT); return ''; };
    if (!path || !entries.has(path)) return lost();
    const bytes = await files.read(path), type = contentType(path), order = chunks.size + 1;
    if (bytes[0] === 80 && bytes[1] === 75) {
      if (inside) return lost();
      let read;
      try { read = await readDocx(new Blob([bytes]), {embedImage, checkCurrent, signal, work, inside: true}); }
      catch (error) { work.check(); if (![error?.code, error?.message].some(said => /^(?:docx|archive)_/.test(said || ''))) throw error; return lost(); }
      for (const note of read.warnings) warn(note);
      return project ? account(read.html.replace(/((?:id|href|data-footnote-label)="#?(?:fn-)?docx-)/g, '$1' + order + '-')) : 'x';
    }
    const archive = /^\s*(?:MIME-Version|Content-Type|From|Subject|Date|Message-ID)\s*:/i.test(wordsIn(bytes.subarray(0, 256))) ? webArchive(bytes) : null;
    const source = archive ? wordsIn(archive.page, archive.charset) : wordsIn(bytes);
    if (!archive && (/^text\/plain/i.test(type) || /\.te?xt$/i.test(path))) {
      let html = '';
      for (const words of source.replace(/^\uFEFF/, '').split(/(?:\r\n?|\n){2,}/)) if (words.trim()) html += '<p>' + (await imported(words.trim())).replace(/\r\n?|\n/g, '<br>') + '</p>';
      return html;
    }
    if (!archive && !/html/i.test(type) && !/<(?:html|body|p|div|h[1-6]|table|ul|ol)\b/i.test(source)) return lost();
    if (typeof _rapierPreparePasteHtml !== 'function' && typeof RapierParts !== 'undefined') await RapierParts.need('paste');
    if (typeof _rapierPreparePasteHtml !== 'function') return lost();
    const page = new DOMParser().parseFromString('<body>' + _rapierPreparePasteHtml(source.replace(/[\uFFFE\uFFFF]/g, '')) + '</body>', 'text/html').body;
    for (const element of page.querySelectorAll('*')) for (const {name} of Array.from(element.attributes)) if (/^data-rapier-(?!fence-info$)/.test(name)) element.removeAttribute(name);
    for (const image of Array.from(page.querySelectorAll('img'))) {
      const address = image.getAttribute('src') || '';
      let data = null, info = null;
      try {
        data = dataImage(address) ? decodeDataImageBytes(address).bytes : archive?.pictures.get(address) ||
          [...archive?.pictures || []].find(([name]) => address && name.endsWith('/' + address.replace(/^\.\//, '')))?.[1];
        if (data?.length && data.length <= PICTURE_BYTES) info = isJxl(data) ? {...inspectJPEGXL(data, false, {animatedPixels: PLAYBACK_PIXELS}), type: 'image/jxl'} : inspectRaster(data, {maximumPixels: ASSET_PIXELS});
      } catch (_) { info = null; }
      if (!info || stats.uniqueImages >= DOCX_LIMITS.images) { warn(PICTURE_OUT); image.remove(); continue; }
      const reference = 'docx-pending-' + imageRequests.length, placed = image.ownerDocument.createElement('img');
      placed.setAttribute('data-rapier-asset', reference); placed.setAttribute('alt', image.getAttribute('alt') || ''); image.replaceWith(placed);
      stats.images++; stats.uniqueImages++;
      imageRequests.push({reference, image: {name: 'picture', path, bytes: data, mime: info.type, type: info.type, alt: image.getAttribute('alt') || '', width: null, transform: {crop: {left:0, top:0, right:0, bottom:0}, rotation:0, flipH:false, flipV:false}, displayWidth: null, displayHeight: null}});
    }
    if (!page.textContent.trim() && !page.querySelector('img')) return '';
    return project ? account(page.innerHTML) : 'x';
  };
  const picture = async (node, context, grouped = null) => {
    const boxes = [...descendants(node, 'w', 'txbxContent')].filter(box => {
      for (let parent = box.parentNode; parent && parent !== node; parent = parent.parentNode)
        if (is(parent, 'w', 'txbxContent')) return false;
      return true;
    });
    if (boxes.length) {
      warn('Text boxes became normal-flow content in source order.');
      const parts = [];
      for (const box of boxes) parts.push(await renderBlocks(await sequence(box), context));
      return {html: parts.join(''), block: true, semantic: true};
    }
    let id, alt = null, title = null, extent = null, extentHeight = null, align = null, opacity = 100, wrap = null, x = null, y = null, lines = null, lock = false;
    const transform = {crop: {left:0, top:0, right:0, bottom:0}, rotation:0, flipH:false, flipV:false};
    if (is(node, 'w', 'drawing')) {
      const drawing = child(node, 'wp', 'inline') || child(node, 'wp', 'anchor');
      const graphic = child(drawing, 'a', 'graphic'), data = child(graphic, 'a', 'graphicData');
      const wsp = child(data, 'wps', 'wsp') || [...descendants(data || node, 'wps', 'wsp')][0];
      let image = grouped?.member || child(data, 'pic', 'pic') || [...descendants(data || node, 'pic', 'pic')][0];
      if (!image && wsp) {
        const spPr = child(wsp, 'wps', 'spPr'), geom = child(spPr, 'a', 'prstGeom')?.getAttribute('prst');
        if (geom === 'line' || geom === 'straightConnector1') return context.hasBoxInParagraph ? {html: ''} : {rule: true, semantic: true};
        if (!child(spPr, 'a', 'blipFill')) { warn('Decorative shapes without text were not imported.'); return {html: ''}; }
      }
      const chart = !image && !wsp && child(data, 'c', 'chart');
      if (drawing && chart) return chartTable(chart, context);
      if (!drawing || (!image && !wsp)) return drawnWords(node, context);
      const fill = image ? child(image, 'pic', 'blipFill') : child(child(wsp, 'wps', 'spPr'), 'a', 'blipFill');
      const blip = child(fill, 'a', 'blip'), crop = child(fill, 'a', 'srcRect');
      const shape = image ? child(image, 'pic', 'spPr') : child(wsp, 'wps', 'spPr'), drawingTransform = child(shape, 'a', 'xfrm');
      for (const [source, target] of [['l','left'], ['t','top'], ['r','right'], ['b','bottom']]) transform.crop[target] = cropFraction(crop?.getAttribute(source));
      transform.rotation = ((whole(drawingTransform?.getAttribute('rot'), 0, -2147483647) / 60000) % 360 + 360) % 360;
      for (const name of ['flipH','flipV']) transform[name] = ['1','true','on'].includes(drawingTransform?.getAttribute(name));
      if (grouped) Object.assign(transform, rightAngles(multiplyTurns(grouped.matrix, turnMatrix(transform.rotation, transform.flipH, transform.flipV))));
      const fix = child(blip, 'a', 'alphaModFix');
      if (children(blip, 'a').some(effect => effect.localName !== 'extLst' && effect !== fix) || child(fill, 'a', 'tile')) warn(EFFECTS_OUT);
      if (fix) opacity = alphaOpacity(fix.getAttribute('amt'));
      const fillRect = child(child(fill, 'a', 'stretch'), 'a', 'fillRect');
      if (fillRect && ['l','t','r','b'].some(key => cropFraction(fillRect.getAttribute(key)) !== 0)) warn('Padding around pictures was not kept.');
      const geometry = child(shape, 'a', 'prstGeom');
      if (child(shape, 'a', 'custGeom') || geometry && geometry.getAttribute('prst') && geometry.getAttribute('prst') !== 'rect') warn('Shaped picture masks became rectangular images.');
      const line = child(shape, 'a', 'ln');
      if (child(shape, 'a', 'effectLst')?.children.length || child(shape, 'a', 'effectDag') || line && !child(line, 'a', 'noFill')) warn(EFFECTS_OUT);
      const extensions = children(child(blip, 'a', 'extLst'), 'a', 'ext');
      const given = extensions.flatMap(extension => children(extension, 'svg', 'svgBlip')), vectors = given.length === 1 && !attr(given[0], 'r', 'link') ? given : [];
      const plain = !Object.values(transform.crop).some(Boolean) && !transform.flipH && !transform.flipV;
      const originals = extensions.flatMap(extension => children(extension, 'rapier', 'original')), original = originals.length === 1 && attr(originals[0], 'r', 'embed');
      const kept = original && (await relationships(context.path)).get(original);
      id = plain && attr(vectors[0], 'r', 'embed') || plain && kept?.kind === 'image' && !kept.external && entries.has(kept.path) && original || attr(blip, 'r', 'embed');
      if (!id && attr(blip, 'r', 'link')) { warn('Linked pictures were not imported; their files are not inside the document.'); return {html: ''}; }
      const properties = grouped ? null : child(drawing, 'wp', 'docPr'), nonVisual = image ? child(child(image, 'pic', 'nvPicPr'), 'pic', 'cNvPr') : child(wsp, 'wps', 'cNvPr');
      alt = properties?.getAttribute('descr') ?? nonVisual?.getAttribute('descr') ?? properties?.getAttribute('title') ?? nonVisual?.getAttribute('title') ?? null;
      title = properties?.getAttribute('title') ?? nonVisual?.getAttribute('title') ?? null;
      lock = !!image && ['1', 'true'].includes(child(child(child(image, 'pic', 'nvPicPr'), 'pic', 'cNvPicPr'), 'a', 'picLocks')?.getAttribute('noMove'));
      const equation = mathSourceParts(alt || ''), display = equation?.display;
      if (plain && vectors.length === 1 && equation) {
        const relation = (await relationships(context.path)).get(attr(vectors[0], 'r', 'embed'));
        if (relation?.kind === 'image' && !relation.external && entries.has(relation.path) && contentType(relation.path) === 'image/svg+xml' &&
            new RegExp('^<svg\\b[^>]*\\sdata-rapier-math="' + (display ? 'display' : 'inline') + '"').test(new TextDecoder().decode((await files.read(relation.path)).subarray(0, 4096))))
          return {html: project ? account('<span class="math-rendered" data-math-src="' + escape(encodeURIComponent(alt)) + '">' + escape(alt) + '</span>') : 'x', semantic: true, displayMath: display};
      }
      extent = measure(child(drawing, 'wp', 'extent')?.getAttribute('cx'), null, 1, 27273042316900, EMU);
      extentHeight = measure(child(drawing, 'wp', 'extent')?.getAttribute('cy'), null, 1, 27273042316900, EMU);
      if (grouped) {
        const own = child(drawingTransform, 'a', 'ext');
        extent = Math.round(measure(own?.getAttribute('cx'), 0, 0, 27273042316900, EMU) * grouped.scaleX) || null;
        extentHeight = Math.round(measure(own?.getAttribute('cy'), 0, 0, 27273042316900, EMU) * grouped.scaleY) || null;
      } else if (is(drawing, 'wp', 'anchor')) {
        const position = child(drawing, 'wp', 'positionH'), value = child(position, 'wp', 'align')?.textContent;
        if (['left','center','right'].includes(value)) align = value;
        const vertical = child(drawing, 'wp', 'positionV'), square = child(drawing, 'wp', 'wrapSquare');
        if (square) wrap = square.getAttribute('wrapText') === 'largest' ? 'beside' : 'box';
        else if (['wrapTight', 'wrapThrough'].some(name => child(drawing, 'wp', name))) wrap = 'around';
        else if (child(drawing, 'wp', 'wrapNone')) wrap = ['1', 'true', 'on'].includes(drawing.getAttribute('behindDoc')) ? 'behind' : 'front';
        else warn('Floating pictures became normal-flow images in source order.');
        const left = measure(child(position, 'wp', 'posOffset')?.textContent?.trim(), null, -27273042316900, 27273042316900, EMU);
        if (wrap && left > 0 && position?.getAttribute('relativeFrom') === 'column' && extent && left + extent <= context.width)
          x = Math.round((left + extent / 2) / context.width * 10000) / 100;
        const top = measure(child(vertical, 'wp', 'posOffset')?.textContent?.trim(), null, -27273042316900, 27273042316900, EMU);
        if (wrap && top && vertical?.getAttribute('relativeFrom') === 'paragraph' && !child(vertical, 'wp', 'align'))
          y = Math.max(-50, Math.round(top / pictureMeasure.em * 100) / 100) || null;
        if (square && square.getAttribute('wrapText') === 'right' && position?.getAttribute('relativeFrom') === 'character' &&
            vertical?.getAttribute('relativeFrom') === 'line' && extentHeight && !context.tableCell) {
          const count = Math.round((extentHeight / 12700 - pictureMeasure.body * .7) / pictureMeasure.line) + 1;
          if (count >= 1 && count <= 12) { lines = count; wrap = 'around'; x = null; y = null; }
        }
      }
    } else {
      if (child(node, 'v', 'line')) return context.hasBoxInParagraph ? {html: ''} : {rule: true, semantic: true};
      const shape = child(node, 'v', 'shape') || child(node, 'v', 'rect') || child(node, 'v', 'oval') || child(node, 'v', 'roundrect') ||
        [...descendants(node, 'v')].find(candidate => child(candidate, 'v', 'imagedata'));
      const image = child(shape, 'v', 'imagedata');
      if (!image && ['t','true'].includes(attr(shape, 'o', 'hr'))) return {rule: true, semantic: true};
      if (!image) { warn('Decorative shapes without text were not imported.'); return {html: ''}; }
      for (const key of ['left','top','right','bottom']) transform.crop[key] = cropFraction(image.getAttribute('crop' + key), true);
      const styleText = shape.getAttribute('style') || '';
      const rotation = /(?:^|;)\s*rotation\s*:\s*(-?\d+(?:\.\d+)?)\s*(?:;|$)/i.exec(styleText);
      if (rotation) transform.rotation = ((Number(rotation[1]) % 360) + 360) % 360;
      const flip = /(?:^|;)\s*flip\s*:\s*(x|y|xy|yx)\s*(?:;|$)/i.exec(styleText);
      if (flip) { transform.flipH = flip[1].toLowerCase().includes('x'); transform.flipV = flip[1].toLowerCase().includes('y'); }
      if (['gain','blacklevel','gamma','chromakey','bilevel','grayscale'].some(key => image.hasAttribute(key))) warn(EFFECTS_OUT);
      const width = /(?:^|;)\s*width\s*:\s*(\d+(?:\.\d+)?)(pt|in|cm|mm|px)\s*(?:;|$)/i.exec(styleText);
      if (width) extent = Number(width[1]) * ({pt:12700, in:914400, cm:360000, mm:36000, px:9525}[width[2].toLowerCase()]);
      const height = /(?:^|;)\s*height\s*:\s*(\d+(?:\.\d+)?)(pt|in|cm|mm|px)\s*(?:;|$)/i.exec(styleText);
      if (height) extentHeight = Number(height[1]) * ({pt:12700, in:914400, cm:360000, mm:36000, px:9525}[height[2].toLowerCase()]);
      id = attr(image, 'r', 'id'); alt = attr(image, 'o', 'title');
      warn('Legacy picture positioning became normal document flow.');
    }
    if (Object.values(transform.crop).some(value => value < 0)) {
      warn('Padding around pictures was not kept.');
      for (const side in transform.crop) transform.crop[side] = Math.max(0, transform.crop[side]);
    }
    if (transform.crop.left + transform.crop.right >= 1 || transform.crop.top + transform.crop.bottom >= 1) transform.crop = {left:0, top:0, right:0, bottom:0};
    if (!Number.isFinite(transform.rotation)) transform.rotation = 0;
    const rotate = transform.rotation ? foldRotationDegrees(transform.rotation) : 0;
    transform.rotation = 0;
    const sound = size => Number.isFinite(size) && size > 0 && size <= 27273042316900 ? size : null;
    extent = sound(extent); extentHeight = sound(extentHeight);
    stats.images++;
    let relation = id ? (await relationships(context.path)).get(id) : null;
    if (!relation || relation.kind !== 'image' || relation.external || !entries.has(relation.path)) {
      const width = Math.max(1, Math.round((extent || 1828800) / 9525)), height = Math.max(1, Math.round((extentHeight || (extent || 1828800) * .75) / 9525)), path = 'rapier-missing-' + width + 'x' + height + '.svg';
      if (!missingPictures.has(path)) missingPictures.set(path, utf8.encode('<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + height + '" viewBox="0 0 ' + width + ' ' + height + '"><rect x=".5" y=".5" width="' + Math.max(0, width - 1) + '" height="' + Math.max(0, height - 1) + '" fill="none" stroke="#999"/></svg>'));
      entries.set(path, {name: path, size: missingPictures.get(path).length}); overrides.set(path, 'image/svg+xml');
      Object.assign(transform, {crop: {left: 0, top: 0, right: 0, bottom: 0}, flipH: false, flipV: false});
      relation = {kind: 'image', path}; alt ??= ''; missingPlaces.add(node);
    }
    if (project && typeof embedImage !== 'function') return fail('DOCX image conversion is unavailable.');
    const path = relation.path, name = path.slice(path.lastIndexOf('/') + 1);
    if (/^image\/(?:x-)?(?:emf|wmf|bmp|tiff)$/.test(contentType(path)) || contentType(path) === 'image/gif' && (Object.values(transform.crop).some(Boolean) || transform.flipH || transform.flipV)) {
      warn('Pictures in formats Rapier cannot keep (such as EMF, WMF or a cropped GIF) were not imported.');
      return {html: ''};
    }
    if (!await readable(path)) return leftOut();
    alt ??= name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ');
    const altSource = grouped && extent ? alt.replace(/[\\[\]|]/g, '\\$&') + '|' + Math.max(1, Math.round(extent / 9525)) : null;
    let width = extent ? Math.max(0.01, Math.min(100, Math.round(extent / context.width * 10000) / 100)) : null;
    if (width !== null && !Object.values(transform.crop).some(Boolean)) {
      if (!naturalWidths.has(path)) {
        let natural = 0;
        try { const bytes = await pictureBytes(path), info = contentType(path) === 'image/svg+xml' ? inspectSVG(bytes) : inspectRaster(bytes, {maximumPixels: ASSET_PIXELS}); natural = info.orientation >= 5 ? info.height : info.width; }
        catch (_) { natural = 0; }
        naturalWidths.set(path, natural);
      }
      const natural = naturalWidths.get(path);
      if (natural > 0 && Math.abs(extent - Math.min(context.width, natural * 9525)) <= 1) width = null;
    }
    if (extent > context.width) warn('Oversized pictures were fitted to the text width.');
    if (context.assumed && extent) warn('Missing page dimensions used a standard text width for picture sizing.');
    const key = path + '\n' + JSON.stringify(transform) + '\n' + (extent && extentHeight ? Math.round(extent / extentHeight * 1000000) : '');
    if (!converted.has(key)) {
      if (stats.uniqueImages >= DOCX_LIMITS.images) return leftOut();
      const reference = 'docx-pending-' + imageRequests.length;
      imageRequests.push({reference, image: {name, path, alt, width, type: contentType(path), transform,
        displayWidth: extent, displayHeight: extentHeight}});
      converted.set(key, reference); stats.uniqueImages++;
    }
    return {image: project ? account('<img data-rapier-asset="' + converted.get(key) + '" alt="' + attributeText(alt) + '"' + (altSource ? ' data-rapier-image-alt-source="' + attributeText(altSource) + '" width="' + altSource.slice(altSource.lastIndexOf('|') + 1) + '"' : '') + (title === null ? '' : ' title="' + attributeText(title) + '"') + '>') : '<img>', width: lines ? null : width, align, rotate, opacity, wrap, x, y, lines, lock};
  };
  const noteParts = new Map(), notes = new Map();
  const notePart = async kind => {
    if (!noteParts.has(kind)) {
      const path = await related(mainPath, kind + 's');
      if (!path) return null;
      const root = await readXml(path, 'w', kind + 's'), records = new Map();
      for (const record of children(root, 'w', kind)) {
        if ((records.size & 127) === 0) await work.checkpoint();
        const type = attr(record, 'w', 'type');
        if (type && type !== 'normal') continue;
        const key = whole(attr(record, 'w', 'id'));
        if (key !== null && !records.has(key)) records.set(key, record);
      }
      noteParts.set(kind, {path, records});
    }
    return noteParts.get(kind);
  };
  const registerNote = async (kind, id, context) => {
    const part = await notePart(kind), content = part?.records.get(id), label = 'docx-' + ({footnote:'fn-', endnote:'en-', comment:'comment-'}[kind]) + id;
    if (!content) { warn(LEFT_OUT); return ''; }
    if (!notes.has(label)) {
      const ordinal = notes.size + 1;
      const review = kind === 'comment' ? commentInfo.get(id) : null;
      const author = kind === 'comment' ? attr(content, 'w', 'author') || '' : '', date = review?.date || '';
      const metadata = !project ? '' : (author || date ? '<p>' + importedText(author) + (author && date ? '<br>' : '') + importedText(date) + '</p>' : '') +
        (review?.resolved ? '<p>Resolved</p>' : '') + (review?.parent != null ? '<p>Reply to Word comment ' + review.parent + '</p>' : '');
      notes.set(label, {label, ordinal, content, metadata, context: {...context, path: part.path, p: {}, note: true, tableCell: false, width: context.sectionWidth || context.width}});
      if (kind !== 'comment') stats[kind + 's']++;
    }
    return project ? '<sup class="footnote-ref"><a href="#fn-' + label + '" data-footnote-label="' + label + '">' + notes.get(label).ordinal + '</a></sup>' : 'x';
  };
  const noteReference = async (node, context) => {
    const kind = node.localName === 'footnoteReference' ? 'footnote' : node.localName === 'endnoteReference' ? 'endnote' : 'comment';
    const id = whole(attr(node, 'w', 'id'));
    if (['1','true','on'].includes(attr(node, 'w', 'customMarkFollows'))) warn('Custom note marks became automatic Markdown note numbers.');
    return registerNote(kind, id, context);
  };
  const commentPart = await notePart('comment');
  const commentInfo = new Map(), commentByParagraph = new Map(), activeComments = new Set(), commentGroups = [];

  for (const [id, node] of commentPart?.records || []) {
    let paragraph;
    for (const item of descendants(node)) { if (is(item, 'w', 'p')) paragraph = item; await work.checkpoint(); }
    const paraId = attr(paragraph, 'w14', 'paraId');
    if (/^[\da-f]{8}$/i.test(paraId || '') && !commentByParagraph.has(paraId.toUpperCase())) commentByParagraph.set(paraId.toUpperCase(), id);
    commentInfo.set(id, {id, node, parent: null, resolved: false, date: attr(node, 'w', 'date'), starts: [], ends: []});
  }
  stats.comments = commentInfo.size;
  const extendedPath = commentPart && await related(mainPath, 'commentsExtended');
  if (extendedPath) {
    const seen = new Set();
    for (const node of children(await readXml(extendedPath, 'w15', 'commentsEx'), 'w15', 'commentEx')) {
      if ((seen.size & 127) === 0) await work.checkpoint();
      const key = attr(node, 'w15', 'paraId')?.toUpperCase(), parent = attr(node, 'w15', 'paraIdParent')?.toUpperCase();
      const info = commentInfo.get(commentByParagraph.get(key)), done = attr(node, 'w15', 'done');
      if (!info || seen.has(key)) continue;
      seen.add(key); info.parent = commentByParagraph.get(parent) ?? null; info.resolved = ['1','true','on'].includes(done);
    }
  }
  const commentIdsPath = commentPart && await related(mainPath, 'commentsIds'), extensiblePath = commentPart && await related(mainPath, 'commentsExtensible');
  if (commentIdsPath || extensiblePath) {
    const durable = new Map();
    if (commentIdsPath) for (const node of children(await readXml(commentIdsPath, 'w16cid', 'commentsIds'), 'w16cid', 'commentId')) {
      if ((durable.size & 127) === 0) await work.checkpoint();
      const key = attr(node, 'w16cid', 'durableId')?.toUpperCase(), paragraph = attr(node, 'w16cid', 'paraId')?.toUpperCase();
      if (!/^[\da-f]{8}$/i.test(key || '') || durable.has(key) || !commentByParagraph.has(paragraph))
        continue;
      durable.set(key, commentInfo.get(commentByParagraph.get(paragraph)));
    }
    if (extensiblePath) {
      const seen = new Set();
      for (const node of children(await readXml(extensiblePath, 'w16cex', 'commentsExtensible'), 'w16cex', 'commentExtensible')) {
        if ((seen.size & 127) === 0) await work.checkpoint();
        const key = attr(node, 'w16cex', 'durableId')?.toUpperCase(), info = durable.get(key);
        if (!info || seen.has(key)) continue;
        seen.add(key);
        const date = attr(node, 'w16cex', 'dateUtc');
        if (date != null) info.date = date;
      }
    }
  }
  let reviewOrder = 0;
  let visitedComments = 0;
  for (const node of descendants(body)) {
    if ((visitedComments++ & 127) === 0) await work.checkpoint();
    if (!is(node, 'w')) continue;
    if (!['commentRangeStart','commentRangeEnd','commentReference'].includes(node.localName)) continue;
    const id = whole(attr(node, 'w', 'id')), info = commentInfo.get(id);
    if (!info) { warn(LEFT_OUT); continue; }
    if (node.localName !== 'commentReference') info[node.localName === 'commentRangeStart' ? 'starts' : 'ends'].push(reviewOrder++);
  }
  const commentRoots = new Map(), groupsById = new Map();
  for (const info of commentInfo.values()) {
    await work.checkpoint();
    let root = info, chain = new Set();
    while (root?.parent != null && !chain.has(root.id)) {
      if (commentRoots.has(root.id)) { root = commentRoots.get(root.id); break; }
      chain.add(root.id); root = commentInfo.get(root.parent);
      if ((chain.size & 127) === 0) await work.checkpoint();
    }
    if (root && chain.has(root.id)) root = null;
    let linked = 0;
    for (const id of chain) { commentRoots.set(id, root); if ((linked++ & 127) === 0) await work.checkpoint(); }
    commentRoots.set(info.id, root);
    if (!root) { warn('A comment thread with circular replies became Markdown notes.'); continue; }
    const document = !root.starts.length && !root.ends.length;
    if (!document && (root.starts.length !== 1 || root.ends.length !== 1 || root.starts[0] >= root.ends[0])) continue;
    let group = groupsById.get(root.id);
    if (!group) { group = {id: root.id, document, resolved: root.resolved, records: [root]}; commentGroups.push(group); groupsById.set(root.id, group); }
    if (info !== root) group.records.push(info);
    activeComments.add(info.id); activeComments.add(root.id);
  }
  const commentMarker = '\uFFFERapierWordComment\uFFFF';
  const commentBoundary = node => {
    const id = whole(attr(node, 'w', 'id'));
    return groupsById.has(id) ? project ? sourceToken(commentMarker + id + (node.localName === 'commentRangeStart' ? 'S' : 'E') + commentMarker) : 'x' : '';
  };
  if ([...commentInfo.keys()].some(id => !activeComments.has(id))) warn('Comments without an attached range became Markdown notes.');
  const imported = async text => {
    const parts = [];
    for (let at = 0; at < text.length;) {
      let end = Math.min(text.length, at + 65536);
      if (end < text.length && text.charCodeAt(end - 1) >= 0xd800 && text.charCodeAt(end - 1) <= 0xdbff) end--;
      const part = text.slice(at, end);
      if (project) parts.push(account(importedText(part)));
      else if (/[^\r\n ]/.test(part)) return 'x';
      at = end; await work.checkpoint();
    }
    return project ? parts.join('') : text ? ' ' : '';
  };
  const coreProps = {title: null, subtitle: null, author: null};
  const corePath = await related('', 'metadata/core-properties') || (entries.has('docProps/core.xml') ? 'docProps/core.xml' : null);
  if (corePath && entries.has(corePath)) {
    try {
      const coreRoot = await readXml(corePath, 'cp', 'coreProperties');
      coreProps.title = child(coreRoot, 'dc', 'title')?.textContent?.trim() || null;
      coreProps.subtitle = child(coreRoot, 'dc', 'subject')?.textContent?.trim() || null;
      coreProps.author = child(coreRoot, 'dc', 'creator')?.textContent?.trim() || null;
    } catch (_) { work.check(); }
  }
  const bookmarkTargets = new Map(), bookmarkTexts = new Map(), bookmarkSpans = new WeakMap(), headingSlugs = Object.create(null), headingTargets = new WeakMap(), headingList = [];
  for (const node of activeDescendants(body, 'w', 'p')) {
    const properties = child(node, 'w', 'pPr'), id = val(child(properties, 'w', 'pStyle')) || defaultStyle;
    const effective = {...defaultParagraph, ...style(id).p, ...paragraphProperties(properties)};
    const level = semanticHeadingLevel(id, effective, false);
    if (!level) continue;
    const words = [...descendants(node, 'w', 't')].map(part => part.textContent).join('').trim();
    const slug = _rapierNextHeadingSlug(_rapierHeadingSlugBase(words), headingSlugs);
    headingTargets.set(node, slug);
    headingList.push({level, words, slug});
  }
  for (const mark of descendants(body, 'w', 'bookmarkStart')) {
    const name = attr(mark, 'w', 'name');
    if (!name || name === '_GoBack' || DETAILS_BOOKMARK.test(name) || /[\u0000-\u0020\u007f]/.test(name) || bookmarkTargets.has(name)) continue;
    let paragraph = mark.parentNode;
    while (paragraph && !is(paragraph, 'w', 'p')) paragraph = paragraph.parentNode;
    const heading = headingTargets.get(paragraph), target = heading || _rapierNextHeadingSlug(name, headingSlugs);
    bookmarkTargets.set(name, '#' + encodeURIComponent(target));
    if (paragraph) {
      const pWords = [...descendants(paragraph, 'w', 't')].map(part => part.textContent).join('').trim();
      if (pWords) bookmarkTexts.set(name, pWords);
    }
    if (!heading) bookmarkSpans.set(mark, target);
  }
  const seqCounters = new Map();
  const resolveFieldInstruction = instruction => {
    const link = wordHyperlink(instruction);
    if (link) {
      if (link.href.startsWith('#')) {
        const bkm = link.href.slice(1);
        return {...link, href: bookmarkTargets.get(bkm) || null, fallbackText: bookmarkTexts.get(bkm) || null, internal: true};
      }
      return link;
    }
    const tokens = String(instruction || '').trim().split(/\s+/).filter(Boolean);
    const kind = (tokens[0] || '').toUpperCase();
    if (['REF', 'PAGEREF', 'NOTEREF'].includes(kind)) {
      const target = tokens.slice(1).find(tok => !tok.startsWith('\\'))?.replace(/^["']|["']$/g, '');
      const slug = target && _rapierHeadingSlugBase(target);
      const href = target ? bookmarkTargets.get(target) || (headingList.some(heading => heading.slug === slug) ? '#' + encodeURIComponent(slug) : null) : null;
      return {kind, href, internal: true, fallbackText: (target && bookmarkTexts.get(target)) || (kind === 'PAGEREF' ? '1' : target || '')};
    }
    if (kind === 'SEQ') {
      const seqId = (tokens[1] || 'default').replace(/^["']|["']$/g, '');
      let nextVal = (seqCounters.get(seqId) || 0) + 1;
      for (let i = 2; i < tokens.length; i++) {
        if (tokens[i].toLowerCase() === '\\r' && /^\d+$/.test(tokens[i + 1] || '')) nextVal = Number(tokens[++i]);
        else if (tokens[i].toLowerCase() === '\\c') nextVal = seqCounters.get(seqId) || 1;
      }
      seqCounters.set(seqId, nextVal);
      const hidden = tokens.some(token => /^\\h$/i.test(token)) && !tokens.some(token => token.startsWith('\\*'));
      return {kind: 'SEQ', resolvedText: hidden ? '' : String(nextVal)};
    }
    if (kind === 'TITLE' || (kind === 'DOCPROPERTY' && /^"?title"?$/i.test(tokens[1] || '')))
      return {kind: 'DOCPROPERTY', resolvedText: coreProps.title || ''};
    if (kind === 'SUBJECT' || (kind === 'DOCPROPERTY' && /^"?subject"?$/i.test(tokens[1] || '')))
      return {kind: 'DOCPROPERTY', resolvedText: coreProps.subtitle || ''};
    if (kind === 'AUTHOR' || (kind === 'DOCPROPERTY' && /^"?author"?$/i.test(tokens[1] || '')))
      return {kind: 'DOCPROPERTY', resolvedText: coreProps.author || ''};
    if (kind === 'TOC') {
      return {kind: 'TOC', tocItems: headingList};
    }
    return null;
  };
  let inlineSteps = 0;
  const foreignPresentation = canonical === null && base === null;
  const baseFamily = mergeRunStyle(defaultRun, style(defaultStyle).r).family;
  const mainfont = (base !== null && ['serif', 'mono', 'hand'].includes(importedSettings.mainfont?.stack) ? importedSettings.mainfont.stack : null) ||
    (FONT_STACKS[baseFamily?.toLowerCase()]?.name || (baseFamily && !fontAssets.some(font => font.family === baseFamily) && !builtinFontFamilies.has(baseFamily) ? fontKinds.get(baseFamily) : null));
  const inline = async (container, context, inherited = {}, pieces = []) => {
    const fieldText = html => {
      const field = context.fields?.findLast(field => field.href);
      return {html, href: field?.href, title: field?.title};
    };
    for (const node of container.children) {
      if ((inlineSteps++ & 127) === 0) await work.checkpoint();
      if (context.omitRevision && !(is(node, 'w') && ['ins','del','moveTo','moveFrom'].includes(node.localName))) {
        if (node.children.length) await inline(node, context, inherited, pieces);
        continue;
      }
      if (revisionMarkers.has(node)) { if (project) pieces.push({html: sourceToken(revisionMarkers.get(node)), semantic: true, edge: revisionMarkers.get(node).slice(reviewMarker.length, -reviewMarker.length), mark: true}); continue; }
      if (is(node, 'w', 'r')) {
        const properties = child(node, 'w', 'rPr'), named = style(val(child(properties, 'w', 'rStyle')));
        const direct = propertiesOf(properties), formatting = {...mergeRunStyle(inherited, named.r), ...direct};
        if (formatting.hidden) { warn('Hidden text was not imported.'); continue; }
        let text = '';
        const projected = {...formatting}, styleName = val(child(styles.get(val(child(properties, 'w', 'rStyle'))), 'w', 'name'));
        const houseCode = legacyRapierCode && isMonoFamily(formatting.family) && builtinFontFamilies.has(formatting.family) &&
          legacyCodeSizes.has(direct.halfPoints);
        if (project && !context.fields?.some(field => field.inInstruction) && (styleName === 'Verbatim Char' || houseCode) &&
            Array.from(node.children).every(part => is(part, 'w') && ['rPr','t','tab'].includes(part.localName))) {
          let code = Array.from(node.children, part => is(part, 'w', 't') ? part.textContent : is(part, 'w', 'tab') ? '\t' : '').join('');
          const last = pieces.at(-1), field = context.fields?.findLast(field => field.href), href = field?.href || '', title = field?.title;
          const marks = [['bold','strong'], ['italic','em'], ['strike','s']].filter(([key]) => formatting[key]).map(([, tag]) => tag), key = [...marks, formatting.color || ''].join();
          if (last?.code != null && last.href === href && last.title === title && last.marks === key) { pieces.pop(); code = last.code + code; }
          const fence = '`'.repeat(Math.max(0, ...(code.match(/`+/g) || []).map(ticks => ticks.length)) + 1), pad = /^`|`$|^ (?=.*[^ ]).* $/s.test(code) ? ' ' : '';
          const span = sourceToken(fence + pad + code + pad + fence, (fence + pad + code + pad + fence).replace(/[ \t]/g, '\u00a0'));
          const marked = typography.wrap(formatting.color ? {color: formatting.color} : {}, marks.reduceRight((html, tag) => '<' + tag + '>' + html + '</' + tag + '>', span));
          if (code) pieces.push({html: href ? linkOpen(href, false, title) + marked + '</a>' : marked, code, href, title, marks: key});
          continue;
        }
        if (direct.halfPoints == null && named.r.halfPoints == null || context.initial || context.rapierTable && formatting.halfPoints === 21) projected.halfPoints = null;
        if (projected.family && projected.family === mainfont || formatting.family === defaultRun.family && builtinFontFamilies.has(defaultRun.family)) projected.family = null;
        else if (projected.family && !fontAssets.some(font => font.family === projected.family) && !builtinFontFamilies.has(projected.family)) {
          const kind = projected.family === baseFamily ? null : fontKinds.get(projected.family) || null;
          projected.family = kind === mainfont ? null : kind;
          warn(FONT_KINDS);
        }
        if ((context.structuralBold || context.wordHeading || context.tableHeader && named.structuralBold) &&
            (!Object.hasOwn(named.r, 'bold') || named.structuralBold) && !Object.hasOwn(direct, 'bold')) projected.bold = false;
        if (context.wordHeadingTheme && !Object.hasOwn(named.r, 'color') && !Object.hasOwn(direct, 'color')) projected.color = null;
        if (context.wordHeadingTheme && !Object.hasOwn(named.r, 'family') && !Object.hasOwn(direct, 'family')) projected.family = null;
        if (foreignPresentation && projected.color === '#000000' && (!Object.hasOwn(direct, 'color') || !defaultRun.color || defaultRun.color === '#000000')) projected.color = null;
        let field = context.fields?.findLast(field => field.href), href = field?.href, title = field?.title;
        const linkFormatting = href => {
          const result = {...projected};
          if (project && (context.link || href || context.fields?.some(field => field.internal)) && canonical === null && base === null) {
            const underline = runSetting(properties, 'u'), color = runSetting(properties, 'color');
            if (result.underline && [null, 'single'].includes(val(underline))) result.underline = false;
            if (result.color && (['hyperlink', 'followedHyperlink'].includes(attr(color, 'w', 'themeColor')) || DOCX_LINK_COLORS.has(result.color) ||
                !child(properties, 'w', 'color') && /^(?:hyperlink|followedhyperlink|internet ?link|visited internet ?link)$/i.test(styleName || ''))) result.color = null;
          }
          return result;
        };
        let currentFormatting = linkFormatting(href), runKey = JSON.stringify([currentFormatting, href || '', title ?? null]), last = pieces.at(-1);
        const flush = () => { if (!text) return;
          if (project && (last?.runKey === runKey || context.tocLevel && text === ' ' && last?.words != null && last.href === href && last.title === title) && last === pieces.at(-1)) { last.words += text; last.html = null; }
          else pieces.push(project ? styledWords(text, runKey, currentFormatting, href, title) : {html:
            projected.smallCaps || projected.highlight && projected.highlight !== 'default' && !Object.values(DOCX_HIGHLIGHT_TO_RAPIER).includes(projected.highlight) ? 'x' : text});
          text = ''; };
        for (const piece of await inline(node, context, formatting)) {
          if (piece.image || piece.semantic) { flush(); pieces.push(piece); }
          else {
            if (piece.href !== href || piece.title !== title) {
              flush(); href = piece.href; title = piece.title;
              currentFormatting = linkFormatting(href);
              runKey = JSON.stringify([currentFormatting, href || '', title ?? null]); last = pieces.at(-1);
            }
            text += piece.html;
          }
        }
        flush();
      } else if (is(node, 'w', 'bookmarkStart') && bookmarkSpans.has(node)) {
        if (project) pieces.push({html: sourceToken('<span id="' + attributeText(bookmarkSpans.get(node)) + '"></span>'), semantic: true});
      } else if (is(node, 'w', 't') || is(node, 'w', 'delText')) {
        const cleanText = wordLetters(node);
        if (context.fields?.some(field => field.inInstruction)) { context.fields.at(-1).instruction += cleanText; continue; }
        if (context.fields?.some(field => field.ffCheck)) continue;
        const pageField = context.tocLevel && context.fields?.find(field => field.kind === 'PAGEREF');
        if (pageField) {
          const words = cleanText.slice(0, Math.max(0, pageField.title)); pageField.title -= cleanText.length;
          if (words) pieces.push(fieldText(await imported(words)));
          continue;
        }
        for (const f of context.fields || []) if (!f.inInstruction) f.emitted = (f.emitted || 0) + 1;
        pieces.push(fieldText(await imported(cleanText)));
      }
      else if (is(node, 'w', 'tab') || is(node, 'w', 'ptab')) {
        if (context.tocLevel) { const page = context.fields?.find(field => field.kind === 'PAGEREF'); if (page) { page.title--; continue; } if (!child(child(node.parentNode, 'w', 'rPr'), 'w', 'webHidden')) pieces.push(fieldText(' ')); continue; }
        pieces.push(fieldText(project ? sourceToken('&#9;') : 'x')); warn('Tab characters were retained; custom tab stops became ordinary text flow.');
      }
      else if (is(node, 'w', 'sym')) {
        const encoded = attr(node, 'w', 'char'), code = /^[0-9a-f]{1,4}$/i.test(encoded || '') ? parseInt(encoded, 16) : -1;
        let glyph = shownSign(node);
        if (!glyph) { glyph = '•'; warn('Some symbols became bullets because their original font mapping is unavailable.'); }
        pieces.push(fieldText(await imported(glyph)));
      }
      else if (is(node, 'm', 'oMath') || is(node, 'm', 'oMathPara')) {
        const displayMath = is(node, 'm', 'oMathPara'), projected = ommlSource(node, defaultHalfPoints);
        const source = equations.get(projected) ?? projected;
        pieces.push({html: project ? account('<span class="math-rendered" data-math-src="' + escape(encodeURIComponent(source)) + '">' +
          escape(source) + '</span>') : 'x', semantic: true, displayMath});
      }
      else if (is(node, 'w', 'br') || is(node, 'w', 'cr')) {
        const type = attr(node, 'w', 'type') || node.getAttribute?.('type');
        if (type === 'page' || type === 'column' && !context.columns && !context.tableCell && !context.note) pieces.push({pageBreak: true, semantic: true});
        else {
          pieces.push(fieldText('<br>'));
          if (type === 'column') warn('Column breaks became line breaks.');
        }
      } else if (is(node, 'w', 'noBreakHyphen')) pieces.push(fieldText('\u2011'));
      else if (is(node, 'w', 'softHyphen')) pieces.push(fieldText('\u00ad'));
      else if (is(node, 'w', 'drawing') || is(node, 'w', 'pict') || is(node, 'w', 'object')) {
        const members = groupPictures(node);
        if (members && is(child(node, 'wp', 'anchor'), 'wp', 'anchor')) warn('Floating pictures became normal-flow images in source order.');
        if (!members) pieces.push(await picture(node, context));
        else {
          const shown = [];
          for (const grouped of members) shown.push(await picture(node, context, grouped));
          const images = shown.filter(piece => piece.image);
          if (images.some(piece => piece.rotate || piece.opacity < 100 || piece.lock)) pieces.push(...images);
          else if (images.length) pieces.push({image: images.map(piece => piece.image).join(' '), width: null, align: null, rotate: 0, opacity: 100, wrap: null, x: null, y: null, lines: null, lock: false});
        }
      }
      else if (is(node, 'w', 'hyperlink')) {
        const relation = (await relationships(context.path)).get(attr(node, 'r', 'id'));
        const anchor = attr(node, 'w', 'anchor');
        const href = relation?.kind === 'hyperlink' && relation.external && LINK_SCHEMES.test(relation.target) && !/[\u0000-\u0020\u007f]/.test(relation.target) ? relation.target : bookmarkTargets.get(anchor) || null;
        if (!href) warn('Internal document links became plain text.');
        const title = attr(node, 'w', 'tooltip');
        const linked = await inline(node, href || anchor ? {...context, link: true} : context, inherited), only = linked.length === 1 && linked[0];
        const auto = !!(project && href && title === null && canonical === null && base === null && only?.formatting && textStyle(only.words, only.formatting) === only.words &&
          (only.words === href && /^[A-Za-z][A-Za-z0-9+.-]{1,31}:[^<>]*$/.test(href) || href === 'mailto:' + only.words && DOCX_AUTOLINK_EMAIL.test(only.words)));
        for (const piece of linked) {
          if (project && href && !piece.semantic) {
            if (piece.image) piece.image = linkOpen(href, false, title) + piece.image + '</a>';
            else { piece.html = linkOpen(href, auto, title) + piece.html + '</a>'; piece.href = href; piece.title = title; piece.autolink = auto; }
          }
          pieces.push(piece);
        }
      } else if (is(node, 'w', 'sdt')) {
        const properties = child(node, 'w', 'sdtPr'), checkbox = child(properties, 'w14', 'checkbox');
        if (checkbox) {
          const chkNode = child(checkbox, 'w14', 'checked');
          const checked = attr(chkNode, 'w14', 'val') ?? attr(chkNode, 'w', 'val') ?? chkNode?.getAttribute('w14:val') ?? chkNode?.getAttribute('val');
          const isChecked = ['1','true','on'].includes(checked);
          if (context.unmarkedList && !context.taskState?.done) {
            context.taskState.done = true;
            pieces.push({html: '<input type="checkbox" disabled' + (isChecked ? ' checked' : '') + '>', semantic: true});
          } else {
            pieces.push(fieldText(await imported(isChecked ? '\u2612' : '\u2610')));
          }
        } else if (val(child(properties, 'w', 'tag')) === 'rapier-abbreviation') {
          const title = val(child(properties, 'w', 'alias')) ?? '';
          if (project) pieces.push({html: sourceToken('<abbr title="' + attributeText(title) + '">'), semantic: true});
          await inline(child(node, 'w', 'sdtContent') || node, context, inherited, pieces);
          if (project) pieces.push({html: sourceToken('</abbr>'), semantic: true});
        } else await inline(child(node, 'w', 'sdtContent') || node, context, inherited, pieces);
      }
      else if (is(node, 'mc', 'AlternateContent')) await inline(chooseAlternate(node), context, inherited, pieces);
      else if (context.path !== mainPath && isRevision(node)) { if (is(node, 'w', 'ins') || is(node, 'w', 'moveTo')) await inline(node, context, inherited, pieces); }
      else if (isRevision(node)) {
        const row = revision(node), included = ['ins','moveTo'].includes(node.localName) === (revisionMode === 'accepted');
        if (project) pieces.push({html: sourceToken(reviewMarker + row.id + 'S' + reviewMarker), semantic: true, edge: row.id + 'S'});
        await inline(node, {...context, omitRevision: context.omitRevision || !included}, inherited, pieces);
        if (project) pieces.push({html: sourceToken(reviewMarker + row.id + 'E' + reviewMarker), semantic: true, edge: row.id + 'E'});
      }
      else if (is(node, 'w', 'fldSimple')) {
        const field = resolveFieldInstruction(attr(node, 'w', 'instr'));
        if (!field) warn('Fields became their stored displayed text.');
        const activeField = field ? {...field, emitted: 0} : null;
        await inline(node, activeField ? {...context, fields: [...(context.fields || []), activeField]} : context, inherited, pieces);
        if (activeField && !activeField.emitted) {
          const fallback = field.resolvedText ?? field.fallbackText;
          if (fallback) pieces.push({html: field.href ? linkOpen(field.href, false, field.title) + escape(fallback) + '</a>' : escape(fallback), href: field.href, title: field.title});
        }
      }
      else if (is(node, 'w') && ['smartTag','customXml'].includes(node.localName)) {
        await inline(node, context, inherited, pieces);
      }
      else if (is(node, 'w') && ['dir','bdo'].includes(node.localName)) {
        if (node.localName === 'bdo') warn('Forced text direction was not kept.');
        await inline(node, context, inherited, pieces);
      }
      else if (is(node, 'w', 'ruby')) {
        await inline(child(node, 'w', 'rubyBase') || node, context, inherited, pieces);
        const reading = child(node, 'w', 'rt');
        if (reading) { pieces.push({html: '('}); await inline(reading, context, inherited, pieces); pieces.push({html: ')'}); }
        warn('Phonetic guides became readings in parentheses.');
      }
      else if (is(node, 'w', 'commentReference') && activeComments.has(whole(attr(node, 'w', 'id')))) continue;
      else if (is(node, 'w') && ['footnoteReference','endnoteReference','commentReference'].includes(node.localName)) pieces.push({html: await noteReference(node, context), semantic: true});
      else if (is(node, 'w') && ['instrText','delInstrText','fldChar'].includes(node.localName)) {
        const fields = context.fields || [], type = attr(node, 'w', 'fldCharType'), field = fields.at(-1);
        if (type === 'begin') {
          const ff = child(node, 'w', 'ffData'), info = ff && ffInfoOf(ff);
          if (info?.sub === 'cb') {
            fields.push({instruction: '', inInstruction: true, emitted: 1, ffCheck: true, ffInfo: info});
            if (context.unmarkedList && !context.taskState?.done) {
              context.taskState.done = true;
              pieces.push({html: '<input type="checkbox" disabled' + (info.checked ? ' checked' : '') + '>', semantic: true});
            } else {
              pieces.push(fieldText(await imported(info.text)));
            }
          } else {
            fields.push({instruction: '', inInstruction: true, emitted: 0, ...(info ? {ffInfo: info} : {})});
          }
        }
        else if (type === 'end') {
          if (field) {
            if (field.inInstruction) {
              field.inInstruction = false;
              if (!field.ffInfo) {
                const resolved = resolveFieldInstruction(field.instruction);
                if (resolved) Object.assign(field, resolved);
                else warn('Fields became their stored displayed text.');
              }
            }
            if (field.ffInfo && !field.ffCheck && !field.emitted && field.ffInfo.text) {
              pieces.push(fieldText(await imported(field.ffInfo.text)));
            } else if (!field.ffInfo && field.kind !== 'PAGEREF' && !field.emitted) {
              const fallback = field.resolvedText ?? field.fallbackText;
              if (fallback) pieces.push(fieldText(escape(fallback)));
            }
          }
          fields.pop();
        }
        else if (field && type === 'separate') {
          field.inInstruction = false;
          if (!field.ffInfo) {
            const resolved = resolveFieldInstruction(field.instruction);
            if (resolved) Object.assign(field, resolved, resolved.kind === 'PAGEREF' ? {title: titleBeforePage(node)} : {});
            else warn('Fields became their stored displayed text.');
          }
        } else if (field && !type) field.instruction += node.textContent;
      }
      else if (is(node, 'w') && ['commentRangeStart','commentRangeEnd'].includes(node.localName)) pieces.push({html: commentBoundary(node), semantic: true});
      else if (is(node, 'w') && ['pPr','rPr','sdtPr','sdtEndPr','lastRenderedPageBreak','footnoteRef','endnoteRef','annotationRef',...MARKERS].includes(node.localName)) continue;
      else if (node.children.length) await inline(node, context, inherited, pieces);
      else if (node.textContent.trim()) pieces.push(fieldText(await imported(node.textContent)));
      else warn(LEFT_OUT);
    }
    return pieces;
  };
  const paragraph = async (node, context) => {
    if (++stats.paragraphs > DOCX_LIMITS.paragraphs) return fail('DOCX contains too many paragraphs.');
    const carried = carriedLists.get(node);
    const properties = child(node, 'w', 'pPr'), id = val(child(properties, 'w', 'pStyle')) || defaultStyle;
    if (/^RapierBlockSpacing$/i.test(id || '') && /^Rapier Block Spacing$/i.test(val(child(styles.get(id), 'w', 'name')) || '') &&
        Array.from(node.children).every(part => is(part, 'w', 'pPr') || is(part, 'w', 'r') &&
          Array.from(part.children).every(run => is(run, 'w', 'rPr') || is(run, 'w', 't') && !run.textContent)))
      return {html: () => '', list: null, transparent: true};
    const definition = !context.tableCell && !context.note && Object.hasOwn(DEFINITION_NAMES, id || '') && val(child(styles.get(id), 'w', 'name')) === DEFINITION_NAMES[id] ? id : null;
    const named = style(id), direct = paragraphProperties(properties), base = mergeParagraphProperties(defaultParagraph, context.p, named.p, direct);
    let list = numbering(base, id), effective = mergeParagraphProperties(defaultParagraph, context.p, list?.p, named.p, direct);
    const indents = child(properties, 'w', 'numPr') ? mergeParagraphProperties(defaultParagraph, context.p, named.p, list?.p, direct) : effective;
    for (const key of ['leftIndent', 'firstIndent', 'tabs']) if (Object.hasOwn(indents, key)) effective[key] = indents[key];
    if (definition === 'RapierDefinition' && effective.leftIndent === DEFINITION_INDENT && !Object.hasOwn(direct, 'leftIndent')) delete effective.leftIndent;
    if (!context.tableCell && !effective.bidi && ['left', 'start'].includes(effective.align)) delete effective.align;
    const quoteDepth = quoteDepthOf(id) || (!context.tableCell && (quoteRule(properties) || quoteRule(child(styles.get(id), 'w', 'pPr'))) ?
      1 + Math.max(0, Math.floor(((effective.leftIndent || 0) - (list ? (list.level + 1) * (list.tag === 'ol' ? 660 : 300) : 0)) / QUOTE_STEP)) : 0);
    const quote = Math.max(0, quoteDepth - (context.quoteDepth || 0));
    const align = alignment(effective);
    const inferredHeading = semanticHeadingLevel(id, effective, true);
    const tocLevel = !inferredHeading && !list ? tocLevelOf(id) : null;
    if (tocLevel && !list) {
      list = {id: 'toc-list', level: tocLevel - 1, tag: 'ul', ordinal: 1, unmarked: false, delimiter: '.', p: {}};
    }
    if (inferredHeading && effective.firstIndent) warn('First-line indentation on headings was not retained; the Markdown standard ignores it.');
    const tag = inferredHeading ? 'h' + inferredHeading : 'p';
    const runs = children(node, 'w', 'r');
    if (runs.length && runs.every(run => {
      const properties = child(run, 'w', 'rPr'), namedRun = style(val(child(properties, 'w', 'rStyle')));
      return {...mergeRunStyle(mergeRunStyle(defaultRun, named.r), namedRun.r), ...propertiesOf(properties)}.hidden;
    })) {
      const marker = runs.map(run => children(run, 'w', 't').map(text => text.textContent).join('')).join('');
      if (willMarkerOf(marker)) {
        if (context.tableCell || context.note || list ||
            Array.from(node.children).some(part => !is(part, 'w') || !['pPr','r','bookmarkStart','bookmarkEnd','proofErr'].includes(part.localName)) ||
            runs.some(run => Array.from(run.children).some(part => !is(part, 'w') || !['rPr','t'].includes(part.localName))))
          return fail('The document’s Will cannot be preserved at this position.');
        return {html: () => project ? account('<p>' + sourceToken(marker) + '</p>') : 'x', list: null};
      }
    }
    const inherited = mergeRunStyle(defaultRun, named.r);
    const wordHeading = foreignPresentation && !!inferredHeading && namedHeading(id);
    const wordHeadingTheme = wordHeading;
    const written = rapierNativeExport && effective.align === 'center' && runs.length === 1 && Array.from(node.children).every(part => is(part, 'w', 'pPr') || part === runs[0])
      ? Array.from(runs[0].children).map(part => is(part, 'w', 't') ? part.textContent : is(part, 'w', 'br') && !attr(part, 'w', 'type') ? '\n' : is(part, 'w', 'rPr') ? '' : '\0').join('') : '';
    const formula = !written.includes('\0') && mathSourceParts(written)?.display ? written : null;
    const hasBoxInParagraph = !descendants(node, 'w', 'txbxContent').next().done;
    const unmarkedTask = Boolean(list?.unmarked && (!descendants(node, 'w14', 'checkbox').next().done || !descendants(node, 'w', 'checkBox').next().done));
    if (unmarkedTask) list.task = true;
    const pieces = formula ? [{html: project ? account('<span class="math-rendered" data-math-src="' + escape(encodeURIComponent(formula)) + '">' + escape(formula) + '</span>') : 'x',
      semantic: true, displayMath: true}] : await inline(node, {...context, fields: [], initial: !!effective.dropLines, wordHeading, wordHeadingTheme, tocLevel, unmarkedList: unmarkedTask, taskState: {done: false}, hasBoxInParagraph,
      structuralBold: !!named.structuralBold && !!inherited.bold && !!(inferredHeading || context.tableHeader)}, inherited), output = [];
    if (project) {
      const runs = pieces.filter(piece => piece.formatting);
      let lead = true, later = false;
      for (const piece of runs) { if (!piece.formatting.smallCaps) { if (piece.words?.trim()) lead = false; } else if (!lead) later = true; }
      if (runs[0]?.formatting.smallCaps) effective.smallCapsLead = true;
      if (later) warn('Small capitals became ordinary letters.');
    }
    const marks = [['bold','strong'], ['italic','em'], ['strike','s']];
    const formatted = runs => {
      let html = '';
      for (let at = 0; at < runs.length;) {
        let length = 1, shared = null;
        for (const [key, tag] of marks) {
          let end = at; while (end < runs.length && runs[end].formatting[key] && runs[end].href === runs[at].href && runs[end].title === runs[at].title) end++;
          if (end - at > length) { length = end - at; shared = [key, tag]; }
        }
        if (shared) {
          const [key, tag] = shared;
          const [, before, inner, after] = /^((?:<br>)*)([\s\S]*?)((?:<br>)*)$/.exec(formatted(runs.slice(at, at + length).map(run => ({...run, formatting: {...run.formatting, [key]: false}}))));
          html += before + (inner && '<' + tag + '>' + inner + '</' + tag + '>') + after;
        } else {
          const run = runs[at], value = textStyle(run.words, run.formatting);
          const auto = run.autolink || run.title == null && canonical === null && base === null && value === run.words &&
            (run.words === run.href && /^[A-Za-z][A-Za-z0-9+.-]{1,31}:[^<>]*$/.test(run.href) || run.href === 'mailto:' + run.words && DOCX_AUTOLINK_EMAIL.test(run.words));
          html += run.href ? linkOpen(run.href, auto, run.title) + value + '</a>' : value;
        }
        at += length;
      }
      return html;
    };
    for (let at = 0; at < pieces.length;) {
      let end = at; while (end < pieces.length && pieces[end].formatting) end++;
      if (end > at) {
        pieces[at].html = formatted(pieces.slice(at, end));
        for (let i = at + 1; i < end; i++) pieces[i].html = '';
      }
      at = Math.max(at + 1, end);
    }
    const bottom = val(child(child(properties, 'w', 'pBdr'), 'w', 'bottom') || child(child(child(styles.get(id), 'w', 'pPr'), 'w', 'pBdr'), 'w', 'bottom'));
    if (!pieces.length && !list && bottom && !['nil','none'].includes(bottom)) return {html: () => project ? '<hr>' : '', list: null};
    const codeStyle = /^(?:Source Code|HTML Preformatted|Plain Text)$|^Source Code \(([^()\s]+)\)$/i.exec(val(child(styles.get(id), 'w', 'name')) || '');
    if (!list && !context.tableCell && !inferredHeading && pieces.every(piece => !piece.image && !piece.semantic) && codeStyle) {
      let code = '';
      const words = parent => { for (const part of parent.children) {
        if (is(part, 'w') && ['pPr','rPr','instrText'].includes(part.localName)) continue;
        if (is(part, 'w') && ['ins','del','moveTo','moveFrom'].includes(part.localName)) {
          const row = revision(part);
          code += reviewMarker + row.id + 'S' + reviewMarker;
          if (['ins','moveTo'].includes(part.localName) === (revisionMode === 'accepted')) words(part);
          code += reviewMarker + row.id + 'E' + reviewMarker;
        } else if (revisionMarkers.has(part)) code += revisionMarkers.get(part);
        else if (is(part, 'w', 't') || is(part, 'w', 'delText')) code += part.textContent;
        else if (is(part, 'w', 'tab')) code += '\t';
        else if (is(part, 'w', 'br') || is(part, 'w', 'cr')) code += '\n';
        else words(part);
      } };
      words(node);
      return {html: () => '', code, language: codeStyle[1] || '', list: null, quote};
    }
    if (list?.unmarked && !list.task) for (const item of descendants(node)) {
      if (is(item, 'w14', 'checkbox') || is(item, 'w', 'checkBox')) { list.task = true; break; }
      await work.checkpoint();
    }
    const section = child(properties, 'w', 'sectPr');
    if (section && newPage(section) && !pieces.at(-1)?.pageBreak) pieces.push({pageBreak: true, semantic: true});
    const ahead = node.previousElementSibling, behind = child(child(ahead, 'w', 'pPr'), 'w', 'sectPr');
    if (effective.pageBreakBefore && ahead && !(behind && newPage(behind))) pieces.unshift({pageBreak: true, semantic: true});
    const annotation = layout => {
      if (carried && !context.tableCell) return carried.marker ? ' data-md-layout="' + escape(encodeURIComponent(carried.marker)) + '"' : '';
      if (!context.tableCell) return layoutAttribute(layout);
      if (['first', 'indent', 'marker', 'hyphens'].some(key => Object.hasOwn(layout, key))) {
        const {marker, ...paragraph} = layout;
        const css = indentStyle(paragraph, {portable: true, pointSize: referenceType(null).body, indentOffset: -(marker || 0)}) +
          (layout.align ? ';text-align:' + layout.align : '');
        return layoutAttribute(layout) + ' style="' + escape(css) + '"';
      }
      if (Object.keys(layout).some(key => key !== 'align')) warn(CELL_LAYOUT_NOTE);
      return '';
    };
    const ownBlockSpacing = ownSpacing.get(node) ?? blockSpacingOf(node, id, named, effective, inferredHeading, list, quote, definition, tocLevel, context);
    if (!project) {
      const value = pieces.map(piece => piece.image || piece.html || '').join('');
      const hasProse = pieces.some(piece => piece.html && !piece.displayMath);
      return {html: base => { if (hasProse) annotation(paragraphLayout(effective, inferredHeading, list, base, ownBlockSpacing)); return value; },
        layout: base => paragraphLayout(effective, inferredHeading, list, base, ownBlockSpacing), list, nativeIndent: effective.leftIndent, tableCell: context.tableCell};
    }
    const padding = html => typeof html === 'string' && html.replace(/<span class="rapier-source-token" data-rapier-source="[^"]*" data-rapier-visible="[^"]*">[^<]*<\/span>/g, '') === '';
    const canStandBlank = markEnds.get(node) !== false && !section && !list && !quote && !definition && !context.tableCell && !context.note && !context.quoteDepth &&
      !['left', 'right', 'start', 'end'].some(side => child(child(properties, 'w', 'pBdr'), 'w', side)) &&
      !(is(node.previousElementSibling, 'w', 'tbl') && is(node.nextElementSibling, 'w', 'tbl')) &&
      !child(child(properties, 'w', 'rPr'), 'w', revisionMode === 'accepted' ? 'moveFrom' : 'moveTo');
    const bare = canStandBlank ? pieces.filter(({formatting, words, image}) => !formatting || image || !/^(?:[ \t\n]|&#9;)*$/.test(words ?? 'x') ||
      formatting.underline || formatting.strike || formatting.highlight) : pieces;
    if (canStandBlank && tag === 'p' && bare.length && bare.every(piece => piece.edge)) {
      pieces.splice(0, pieces.length, ...bare);
      const edges = pieces.map(piece => piece.edge), open = [];
      let at = -1, inside = -1;
      edges.forEach((edge, i) => {
        const id = edge.slice(0, -1);
        if (pieces[i].mark) { inside = -1; if (markEnds.get(node) && edge.endsWith('S') && edges[i + 1] === id + 'E') at = i + 1; }
        if (edge.endsWith('E')) { if (open.at(-1) === id) open.pop(); return; }
        if (!edges.includes(id + 'E', i)) at = i + 1; else { if (!open.length && !pieces[i].mark && edges[i + 1] === id + 'E') inside = i + 1; open.push(id); }
      });
      pieces.splice(at >= 0 ? at : inside >= 0 ? inside : pieces.length, 0, {html: sourceToken(BLANK_LINE, '\u2060'), semantic: true});
    }
    let text = '';
    const flush = () => { if (text) {
      const body = text;
      output.push(base => '<' + tag + (padding(body) ? '' : annotation(paragraphLayout(effective, inferredHeading, list, base, ownBlockSpacing))) + '>' + body + '</' + tag + '>');
      text = '';
    } };
    for (let index = 0; index < pieces.length; index++) {
      const piece = pieces[index];
      if (piece.block) { flush(); output.push(piece.html); continue; }
      if (piece.displayMath) { flush(); output.push('<p>' + piece.html + '</p>'); continue; }
      if (piece.rule) { flush(); output.push('<hr>'); continue; }
      if (piece.pageBreak) {
        flush();
        output.push('<div class="rapier-page-break" data-md-break="page" contenteditable="false" role="separator" aria-label="Page break"><br></div>');
        continue;
      }
      if (!piece.image) { text += piece.html; continue; }
      const lead = padding(text) ? text : '';
      if (lead) text = ''; else flush();
      let tail = '';
      while (padding(pieces[index + 1]?.html)) tail += pieces[++index].html;
      const layout = {}, imageAlign = piece.align || align;
      if (imageAlign && imageAlign !== 'justify') layout.align = imageAlign;
      if (piece.width !== null) layout.width = piece.width;
      if (piece.rotate) layout.rotate = piece.rotate;
      if (piece.opacity < 100) layout.opacity = piece.opacity;
      if (piece.lock) layout.lock = 'on';
      if (piece.wrap) {
        layout.wrap = piece.wrap;
        const x = piece.x ?? {center: 50, right: 100}[piece.align];
        if (x != null) layout.x = x;
        if (piece.y) layout.y = piece.y;
        if (piece.lines) layout.lines = piece.lines;
        delete layout.align;
      }
      if (context.figure) Object.assign(layout, context.figure);
      output.push('<p' + annotation(layout) + '>' + lead + piece.image + tail + '</p>');
    }
    flush();
    const blank = canStandBlank && (!output.length || !bare.length) && !Array.from(descendants(node, 'w')).some(part => ['drawing', 'pict', 'object'].includes(part.localName));
    if (!output.length && !section) output.push('<p><br></p>');
    if (pieces.some(piece => piece.image && !piece.lines) && pieces.some(piece => piece.html?.trim() && !padding(piece.html))) warn('Pictures within text became separate source-order paragraphs.');
    const prose = tag === 'p' && !context.tableCell && output.length === 1 && pieces.every(piece => !piece.image && !piece.pageBreak && !piece.displayMath && !piece.rule);
    const initial = prose && effective.dropLines ? pieces.map(piece => piece.html || '').join('') : null;
    if (spacingBody.length > 1 && node.parentNode === body && prose && !list && !quote && !definition && !initial && !section &&
        !effective.conditionalSpacing && !calloutKind(node) && pieces.some(piece => piece.formatting && piece.words?.trim())) {
      const own = child(properties, 'w', 'spacing'), names = ['before', 'after', 'line'];
      const values = names.map(name => attr(own, 'w', name));
      if (attr(own, 'w', 'lineRule') === 'auto' && values.every(value => /^\d+$/.test(value || '') && Number.isSafeInteger(Number(value))) && Number(values[1]) > 0) {
        const row = {before: Number(values[0]) / 20, after: Number(values[1]) / 20, line: Number(values[2]) / 240};
        const admitted = normalizeDocumentSpacing({paragraph: row});
        if (admitted) proseSpacings.set(node, admitted.paragraph);
      }
    }
    const spacing = side => on(child(properties, 'w', 'contextualSpacing')) ? 0 : Number(/^\d+$/.exec(attr(child(properties, 'w', 'spacing'), 'w', side) || '')?.[0] || 0);
    return {html: base => output.map(piece => typeof piece === 'function' ? piece(base) : piece).join(''),
      layout: base => carried?.layout ?? paragraphLayout(effective, inferredHeading, list, base, ownBlockSpacing), list, nativeIndent: effective.leftIndent, tableCell: context.tableCell,
      before: spacing('before'), after: spacing('after'),
      carriedList: carried?.list,
      prose, initial, dropLines: effective.dropLines, definition, quote: inferredHeading ? 0 : quote, blank};
  };
  const groupLists = async (blocks, enclosingQuoteDepth = 0, enclosingInset = 0) => {
    const inset = enclosingInset + Math.max(0, enclosingQuoteDepth - 1) * QUOTE_STEP;
    const parts = [], stack = []; let hasText = false, hasImage = false, visited = 0;
    const emit = value => {
      if (project) parts.push(value);
      else { hasImage ||= /<img\b/.test(value); hasText ||= !!value.replace(/<[^>]*>/g, '').trim(); }
    };
    const close = () => {
      const level = stack.pop();
      if (!project) return;
      if (level.loose && !level.tableCell) parts[level.open] = parts[level.open].replace(/>$/, ' data-rapier-list-loose>');
      else if (!level.tableCell) for (const at of level.items) if (!/^<ol start="(?!1")/.test(parts[at + 1] || ''))
        parts[at] = parts[at].replace(/^<p>((?:(?!<\/?p\b)[\s\S])*)<\/p>$/, '$1')
          .replace(/^(<p data-md-layout="[^"]*")(>(?:(?!<\/?p\b)[\s\S])*<\/p>)$/, '$1 data-md-layout-tight$2');
      emit('</li></' + level.tag + '>');
    };
    let code = null, language = '', definitions = false, quoted = [], blanks = 0;
    const flushQuote = async () => {
      if (!quoted.length) return;
      const html = await groupLists(quoted, enclosingQuoteDepth + 1, enclosingInset); quoted = [];
      emit(project ? '<blockquote>' + html + '</blockquote>' : html);
    };
    const closeDefinitions = () => { if (definitions) { definitions = false; if (project) emit('</dl>'); } };
    const flushCode = () => { if (code != null) { while (stack.length) close();
      emit(project ? account('<pre><code' + (language ? ' class="language-' + escape(language) + '"' : '') + '>' + escape(code) + '</code></pre>') : 'x'); code = null; } };
    for await (const block of blocks) {
      if ((visited++ & 127) === 0) await work.checkpoint();
      if (block.transparent) continue;
      if (block.blank) { flushCode(); await flushQuote(); closeDefinitions(); while (stack.length) close(); blanks++; continue; }
      for (; blanks; blanks--) if (project) emit('<p>' + sourceToken(BLANK_LINE, '\u2060') + '</p>');
      if (block.quote > 0) {
        flushCode(); closeDefinitions(); while (stack.length) close();
        quoted.push({...block, quote: block.quote - 1}); continue;
      }
      await flushQuote();
      if (block.code != null && code != null && block.language !== language) flushCode();
      if (block.code != null) { code = code == null ? block.code : code + '\n' + block.code; language = block.language; continue; }
      flushCode();
      if (block.definition && !block.list) {
        while (stack.length) close();
        if (!definitions && project) emit('<dl>');
        definitions = true;
        const html = block.html(0);
        emit(block.definition === 'RapierTerm' ? '<dt>' + html.replace(/^<p(?: [^>]*)?>([\s\S]*)<\/p>$/, '$1') + '</dt>' : '<dd>' + html + '</dd>');
        continue;
      }
      closeDefinitions();
      const content = base => block.html(base);
      if (!block.list) {
        while (stack.length) close();
        emit(block.html(inset));
        continue;
      }
      const list = block.list;
      const same = prior => prior.tag === list.tag && (prior.id === list.id || list.tag === 'ul' && (prior.task || list.task) || list.tag === 'ol' && prior.delimiter === list.delimiter);
      while (stack.length && (stack.at(-1).level > list.level || stack.at(-1).level === list.level && !same(stack.at(-1)))) close();
      if (stack.length && stack.at(-1).level === list.level) {
        if (project) emit('</li>');
        const prior = stack.at(-1);
        if (prior.carriedList && prior.carriedList === block.carriedList) prior.loose = prior.carriedList.loose;
        else { prior.carriedList = null; prior.loose ||= Math.max(prior.after, block.before) >= looseGap; }
      }
      else {
        if (stack.length) {
          const parent = stack.at(-1);
          if (parent.carriedList && parent.carriedList === block.carriedList?.parent) parent.loose = parent.carriedList.loose;
          else { parent.carriedList = null; parent.loose ||= Math.max(parent.after, block.before) >= looseGap; }
        }
        const parentMarker = block.tableCell && stack.at(-1)?.marker;
        const start = '<' + list.tag + (list.tag === 'ol' ? ' start="' + list.ordinal + '" data-rapier-list-numbering="authored" data-rapier-list-delimiter="' + list.delimiter + '"' : '') +
          (parentMarker ? ' style="' + indentStyle({indent: -parentMarker}, {portable: true, pointSize: referenceType(null).body}) + '"' : '') + '>';
        if (project) emit(start);
        stack.push({...list, base: (stack.at(-1)?.base ?? inset) + (list.tag === 'ol' ? 660 : 300), open: parts.length - 1, items: [],
          loose: block.carriedList?.loose ?? false, carriedList: block.carriedList, tableCell: block.tableCell});
      }
      const base = stack.at(-1).base, marker = block.layout(base).marker;
      stack.at(-1).id = list.id; stack.at(-1).task = list.task;
      stack.at(-1).marker = marker;
      const item = '<li' + (list.tag === 'ol' ? ' data-rapier-list-ordinal="' + list.ordinal + '"' : '') +
        (marker ? ' style="' + (block.tableCell ? indentStyle({indent: marker}, {portable: true, pointSize: referenceType(null).body}) :
          indentStyle({marker})) + '"' : '') + '>';
      if (project) emit(item);
      emit(content(base));
      stack.at(-1).after = block.after;
      if (project) stack.at(-1).items.push(parts.length - 1);
    }
    await flushQuote();
    flushCode();
    closeDefinitions();
    while (stack.length) close();
    return project ? parts.join('') : (hasImage ? '<img>' : '') + (hasText ? 'x' : '');
  };
  const markEnds = new WeakMap();
  const whollyRevised = (node, kind) => Array.from(node.children).every(part => is(part, 'w', kind) || is(part, 'w', 'pPr') ||
    (is(part, 'w', 'r') ? Array.from(part.children).every(inner => is(inner, 'w', 'rPr')) : whollyRevised(part, kind)));
  const renderBlocks = async (nodes, context, sectionContexts = null) => {
    nodes = nodes.slice(); sectionContexts = sectionContexts?.slice();
    const copy = (node, without = null) => {
      const cloned = node.cloneNode(true), pair = (a, b) => {
        if (a === without) return;
        if (revisionMarkers.has(a)) revisionMarkers.set(b, revisionMarkers.get(a));
        if (is(a, 'w') && ['ins','del','moveTo','moveFrom'].includes(a.localName)) revisionNodes.set(b, revision(a));
        Array.from(a.children).forEach((n, i) => pair(n, b.children[i]));
      };
      pair(node, cloned); return cloned;
    };
    const marker = (row, edge) => {
      const node = new DOMParser().parseFromString('<w:r xmlns:w="' + NS.w[0] + '"/>', 'application/xml').documentElement;
      revisionMarkers.set(node, reviewMarker + row.id + edge + reviewMarker); return node;
    };
    for (let i = 0; i < nodes.length; i++) {
      const p = nodes[i], properties = child(child(p, 'w', 'pPr'), 'w', 'rPr');
      const mark = child(properties, 'w', 'ins') || child(properties, 'w', 'del');
      if (!is(p, 'w', 'p') || !mark || context.path !== mainPath) continue;
      const aside = nodes[i + 1] && !is(nodes[i + 1], 'w', 'p');
      if (aside && !whollyRevised(p, mark.localName)) { if (revisionNodes.has(mark)) revisionNodes.get(mark).within = true; continue; }
      const innerRevs = Array.from(p.children).filter(part => !is(part, 'w', 'pPr')).flatMap(part => is(part, 'w', mark.localName) ? [part] : Array.from(descendants(part, 'w', mark.localName)));
      const wordless = !innerRevs.length;
      const markRow = revisionNodes.get(mark), sameMarkOwner = !wordless && innerRevs.every(part => { const r = revision(part); return r.author === (markRow ?? revision(mark)).author && r.date === (markRow ?? revision(mark)).date; });
      if (aside && sameMarkOwner) {
        if (revisionNodes.has(mark)) revisionNodes.get(mark).within = true;
        const stands = is(mark, 'w', 'ins') === (revisionMode === 'accepted'), alone = copy(p, mark), own = child(child(alone, 'w', 'pPr'), 'w', 'rPr');
        (child(own, 'w', 'ins') || child(own, 'w', 'del')).remove();
        if (!stands) for (const part of Array.from(child(alone, 'w', 'pPr').children)) if (is(part, 'w', 'pStyle') || is(part, 'w', 'numPr') || is(part, 'w', 'outlineLvl')) part.remove();
        markEnds.set(alone, stands); nodes[i] = alone; continue;
      }
      const row = revision(mark), keepBreak = is(mark, 'w', 'ins') === (revisionMode === 'accepted');
      const next = nodes[i + 1] || new DOMParser().parseFromString('<w:p xmlns:w="' + NS.w[0] + '"/>', 'application/xml').documentElement;
      const left = copy(p), right = copy(next), pr = child(left, 'w', 'pPr'), rPr = child(pr, 'w', 'rPr');
      (child(rPr, 'w', 'ins') || child(rPr, 'w', 'del')).remove();
      left.appendChild(marker(row, 'S'));
      if (aside) {
        if (!keepBreak && !wordless) for (const part of Array.from(pr.children)) if (is(part, 'w', 'pStyle') || is(part, 'w', 'numPr') || is(part, 'w', 'outlineLvl')) part.remove();
        left.appendChild(marker(row, 'E')); markEnds.set(left, keepBreak); nodes[i] = left; continue;
      }
      if (right.firstChild) right.insertBefore(marker(row, 'E'), right.firstChild); else right.appendChild(marker(row, 'E'));
      if (!nodes[i + 1]) markEnds.set(keepBreak ? right : left, false);
      if (keepBreak) { nodes[i] = left; nodes[i + 1] = right; }
      else {
        if (whollyRevised(p, mark.localName)) {
          const own = child(left, 'w', 'pPr'), next = child(right, 'w', 'pPr');
          if (next) left.insertBefore(next, own);
          own.remove();
        }
        for (const node of Array.from(right.children)) if (!is(node, 'w', 'pPr')) left.appendChild(node);
        const nextMark = child(child(right, 'w', 'pPr'), 'w', 'rPr');
        const nextRevision = child(nextMark, 'w', 'ins') || child(nextMark, 'w', 'del');
        if (nextRevision) {
          let ownPr = child(left, 'w', 'pPr');
          if (!ownPr) { ownPr = child(copy(right), 'w', 'pPr'); left.insertBefore(ownPr, left.firstChild); }
          else { let ownRun = child(ownPr, 'w', 'rPr'); if (!ownRun) { ownRun = copy(nextMark); ownPr.appendChild(ownRun); } else ownRun.appendChild(copy(nextRevision)); }
        }
        nodes.splice(i, 2, left); sectionContexts?.splice(i + 1, 1); i--;
      }
    }
    const blocks = async function* () {
    let previous = null;
    for (let index = 0; index < nodes.length; index++) {
      await work.checkpoint();
      const node = nodes[index], active = sectionContexts ? {...context, ...sectionContexts[index]} : context;
      if (node.details) {
        const [summary, ...content] = node.details.blocks;
        if (!is(summary, 'w', 'p')) {
          const flat = await renderBlocks(node.details.blocks, active);
          if (previous) yield previous;
          previous = {html: () => flat, list: null};
          continue;
        }
        const lead = await paragraph(summary, active);
        const label = lead.html(0).replace(/^<p(?: [^>]*)?>([\s\S]*)<\/p>$/, '$1');
        const bodyContext = {...active, quoteDepth: (active.quoteDepth || 0) + (lead.quote || 0)};
        if (lead.list) bodyContext.indentBase = lead.nativeIndent ?? active.indentBase ?? 0;
        const html = await renderBlocks(content, bodyContext);
        const task = lead.list?.task ? /^<input type="checkbox" disabled(?: checked)?>\s*/.exec(label)?.[0] || '' : '';
        if (previous) yield previous;
        previous = {...lead, initial: null, prose: false,
          html: () => project ? task + '<details' + (node.details.open ? ' open' : '') + '><summary>' + label.slice(task.length) + '</summary>' + html + '</details>' : label + html};
        continue;
      }
      if (quoteControl(node)) {
        const content = child(node, 'w', 'sdtContent');
        if (!content) continue;
        const html = await renderBlocks(await sequence(content), {...active, quoteDepth: (active.quoteDepth || 0) + 1});
        if (previous) yield previous;
        previous = {html: () => html, list: null, quote: 1};
        continue;
      }
      const kind = !context.tableCell && is(node, 'w', 'p') && calloutKind(node);
      if (kind) {
        let end = index + 1;
        while (end < nodes.length && is(nodes[end], 'w', 'p') && calloutRule(nodes[end]) === calloutRule(node)) end++;
        const html = await callout(kind, nodes.slice(index + 1, end), active);
        if (previous) yield previous;
        previous = {html: () => html, list: null, quote: (await paragraph(node, active)).quote};
        index = end - 1;
        continue;
      }
      const caption = is(node, 'w', 'p') && captionOf(node, nodes[index - 1]);
      if (caption) {
        if (previous) yield previous;
        const text = await imported(caption);
        previous = {html: () => project ? '<p>' + text + '</p>' : text, list: null};
        continue;
      }
      if (is(node, 'w', 'p')) {
        const block = await paragraph(node, active), initial = previous;
        if (initial?.initial && !initial.list && block.prose && !block.dropLines) {
          previous = null;
          const html = block.html, layout = block.layout;
          block.layout = base => ({...layout(base), lines: initial.dropLines});
          block.html = base => html(base).replace(/^<p(?: [^>]*)?>((?:<(?:span|strong|em|s|u|sup|sub)\b[^>]*>)*)(\[(?:x| )\] )?/, (_, wrappers, task = '') =>
            '<p' + layoutAttribute(block.layout(base)) + '>' +
            (task && block.list ? '<input type="checkbox" disabled' + (task[1] === 'x' ? ' checked' : '') + '> ' : task) + initial.initial + wrappers);
        }
        if (previous) yield previous;
        previous = block;
      }
      else {
        const html = is(node, 'w', 'tbl') ? await table(node, active) : is(node, 'w', 'altChunk') ? await chunk(node, active) : commentBoundary(node);
        if (previous) yield previous;
        const tableQuote = is(node, 'w', 'tbl') && [...descendants(node, 'w', 'p')].length > 0 && [...descendants(node, 'w', 'p')].every(paragraph => quoteRule(child(paragraph, 'w', 'pPr')));
        const inset = Math.max(0, measure(attr(child(child(node, 'w', 'tblPr'), 'w', 'tblInd'), 'w', 'w'), 0, -2147483647));
        const title = is(node, 'w', 'tbl') && descendants(node, 'w', 'p').next().value;
        const depth = title && calloutKind(title) ? quoteDepthOf(val(child(child(title, 'w', 'pPr'), 'w', 'pStyle'))) : tableQuote ? 1 + Math.floor(inset / QUOTE_STEP) : 0;
        previous = {html: () => html, list: null, quote: Math.max(0, depth - (active.quoteDepth || 0))};
      }
    }
    if (previous) yield previous;
    };
    return groupLists(blocks(), context.quoteDepth || 0, context.indentBase || 0);
  };
  const tableParts = async (container, name, ignored) => {
    const result = [], stack = [{nodes: container.children, at: 0}]; let visited = 0;
    while (stack.length) {
      const frame = stack.at(-1), node = frame.nodes[frame.at++];
      if (!node) { stack.pop(); continue; }
      if ((visited++ & 127) === 0) await work.checkpoint();
      if (is(node, 'w', name)) result.push(node);
      else if (is(node, 'w') && ignored.includes(node.localName)) continue;
      else if (is(node, 'w', 'sdt')) {
        const content = child(node, 'w', 'sdtContent');
        if (!content) continue;
        stack.push({nodes: content.children, at: 0});
      } else if (is(node, 'w', 'customXml')) {
        stack.push({nodes: node.children, at: 0});
      } else if (is(node, 'mc', 'AlternateContent')) stack.push({nodes: chooseAlternate(node).children, at: 0});
      else if (is(node, 'w', 'ins') || is(node, 'w', 'moveTo')) stack.push({nodes: node.children, at: 0});
      else if (is(node, 'w', 'del') || is(node, 'w', 'moveFrom')) looks++;
      else if (is(node, 'w') && ['commentRangeStart','commentRangeEnd'].includes(node.localName)) continue;
      else if (descendants(node, 'w', name).next().value) stack.push({nodes: node.children, at: 0});
      else if (is(node, 'w', 'p') || is(node, 'w', 'tbl') || node.textContent.trim()) result.push(holder(name, node));
      else warn(LEFT_OUT);
    }
    return result;
  };
  const calloutRule = node => {
    const properties = child(node, 'w', 'pPr'), left = child(child(properties, 'w', 'pBdr'), 'w', on(child(properties, 'w', 'bidi')) ? 'right' : 'left');
    return left && val(left) === 'single' && attr(left, 'w', 'sz') === '24' && attr(left, 'w', 'space') === '8' ? attr(left, 'w', 'color') || '' : null;
  };
  const calloutKind = node => {
    const runs = children(node, 'w', 'r'), label = runs.length === 1 && on(child(child(runs[0], 'w', 'rPr'), 'w', 'b')) &&
      children(runs[0], 'w', 't').map(text => text.textContent).join('');
    return calloutRule(node) != null && /^(?:Note|Tip|Important|Warning|Caution|Danger|Info)$/.test(label || '') ? label.toLowerCase() : null;
  };
  const captionOf = (node, prior) => {
    const kind = is(prior, 'w', 'tbl') ? 'Table: ' : is(prior, 'w', 'p') && !descendants(prior, 'w', 'drawing').next().done ? 'Figure: ' : null;
    const parts = Array.from(node.children).filter(part => !is(part, 'w', 'pPr')), run = kind && parts.length === 1 && is(parts[0], 'w', 'r') && parts[0];
    if (!run || !Array.from(run.children).every(part => is(part, 'w', 'rPr') || is(part, 'w', 't'))) return null;
    const format = child(run, 'w', 'rPr'), text = children(run, 'w', 't').map(part => part.textContent).join('');
    return on(child(format, 'w', 'i')) && val(child(format, 'w', 'sz')) === '21' && text.startsWith(kind) ? text : null;
  };
  const callout = async (kind, nodes, context) => project
    ? '<blockquote class="callout callout-' + kind + '"><div class="callout__label">' + kind + '</div>' + await renderBlocks(nodes, context) + '</blockquote>' : renderBlocks(nodes, context);
  const wordTables = [];
  const table = async (node, context) => {
    const properties = child(node, 'w', 'tblPr'), styleId = val(child(properties, 'w', 'tblStyle')), named = style(styleId);
    const tableRtl = on(child(properties, 'w', 'bidiVisual')) ?? named.tableRtl;
    const rapierTable = val(child(styles.get(styleId), 'w', 'name')) === 'Rapier table' && val(child(child(styles.get(styleId), 'w', 'rPr'), 'w', 'sz')) === '21';
    const only = children(node, 'w', 'tr'), cell = only.length === 1 && children(only[0], 'w', 'tc').length === 1 && child(only[0], 'w', 'tc');
    const inner = cell && children(cell, 'w').filter(part => part.localName !== 'tcPr');
    if (inner.length > 1 && inner.every(part => is(part, 'w', 'p')) && calloutKind(inner[0])) return callout(calloutKind(inner[0]), inner.slice(1), context);
    const float = child(properties, 'w', 'tblpPr'), cellWidth = float && measure(attr(child(properties, 'w', 'tblW'), 'w', 'w'), 0);
    if (float && cellWidth && inner.length === 2 && inner.every(part => is(part, 'w', 'p')) && !descendants(inner[0], 'w', 'drawing').next().done && captionOf(inner[1], inner[0])) {
      const percent = value => Math.max(0, Math.min(100, Math.round(value / context.width * 10000) / 100));
      const wrap = val(child(properties, 'w', 'tblOverlap')) === 'never' ? 'box' : 'around';
      const top = measure(attr(float, 'w', 'tblpY'), 0, -31680, 31680), y = top ? Math.max(-50, Math.round(top * 635 / pictureMeasure.em * 100) / 100) : null;
      return renderBlocks(inner, {...context, figure: {wrap, x: percent((measure(attr(float, 'w', 'tblpX'), 0) + cellWidth / 2) * 635), ...(y ? {y} : {}), width: percent(cellWidth * 635)}});
    }
    stats.tables++;
    if (project && !context.tableCell && !context.note) {
      let cols = children(child(node, 'w', 'tblGrid'), 'w', 'gridCol')
        .map(col => measure(attr(col, 'w', 'w'), null, 0, 3168000))
        .filter(w => w !== null && w > 0);
      if (!cols.length) {
        const firstRow = children(node, 'w', 'tr')[0];
        if (firstRow) {
          const derived = [];
          for (const tc of children(firstRow, 'w', 'tc')) {
            const p = child(tc, 'w', 'tcPr'), span = whole(val(child(p, 'w', 'gridSpan')), 1, 1, DOCX_LIMITS.tableColumns);
            const tcW = child(p, 'w', 'tcW'), wType = attr(tcW, 'w', 'type'), wVal = measure(attr(tcW, 'w', 'w'), null, 0, 3168000);
            const tw = wVal && wType === 'dxa' ? wVal : wVal && wType === 'pct' ? Math.round((context.width / 635) * wVal / 5000) : 0;
            if (tw > 0) for (let s = 0; s < span; s++) derived.push(Math.max(1, Math.round(tw / span)));
          }
          if (derived.length) cols = derived;
        }
      }
      if (cols.length && cols.length <= DOCX_LIMITS.tableColumns) wordTables.push({cols});
    }
    if (children(styles.get(styleId), 'w', 'tblStylePr').length) warn('Conditional table styling was not imported.');
    const rows = await tableParts(node, 'tr', ['tblPr','tblGrid',...MARKERS]), output = [], spanning = new Map();
    for (const row of rows) {
      await work.checkpoint();
      if (goneRow(row)) continue;
      const rawCells = await tableParts(row, 'tc', ['trPr','tblPrEx',...MARKERS]), rendered = []; let column = 0;
      const before = whole(val(child(child(row, 'w', 'trPr'), 'w', 'gridBefore')), 0, 0, DOCX_LIMITS.tableColumns);
      for (; column < before; column++) { rendered.push({html:'', span:1, rows:1}); spanning.delete(column); }
      const cells = [];
      for (const cell of rawCells) {
        const p = child(cell, 'w', 'tcPr'), baseSpan = whole(val(child(p, 'w', 'gridSpan')), 1, 1, DOCX_LIMITS.tableColumns);
        const hMerge = child(p, 'w', 'hMerge');
        if (hMerge && val(hMerge) !== 'restart') {
          const prev = cells.at(-1);
          if (prev?.hMergeActive) { prev.span += baseSpan; prev.covered.push(cell); continue; }
        }
        cells.push({cell, p, span: baseSpan, covered: [], hMergeActive: !!hMerge});
      }
      for (const {cell, p, span: said, covered} of cells) {
        const span = Math.max(1, Math.min(said, DOCX_LIMITS.tableColumns - column));
        const vertical = child(p, 'w', 'vMerge'), continuation = vertical && val(vertical) !== 'restart';
        const cellWidth = child(p, 'w', 'tcW'), widthType = attr(cellWidth, 'w', 'type'), widthValue = measure(attr(cellWidth, 'w', 'w'), null, 0, 3168000);
        const width = widthValue && widthType === 'dxa' ? widthValue * 635 : widthValue && widthType === 'pct' ? context.width * widthValue / 5000 : context.width / Math.max(1, cells.length);
        const cellBlocks = await sequence(cell);
        const cellContext = {...context, quoteDepth: 0, tableCell: true, tableHeader: on(child(child(row, 'w', 'trPr'), 'w', 'tblHeader')) === true, rapierTable,
          width: Math.min(context.width, width), p: mergeParagraphProperties(context.p, named.p)};
        const written = html => html.replace(/<(?!input\b|img\b|hr\b)[^>]*>/g, '').trim() ? html : '';
        let html = await renderBlocks(cellBlocks, cellContext);
        for (const hidden of covered) html += written(await renderBlocks(await sequence(hidden), cellContext));
        const previous = spanning.get(column);
        if (column >= DOCX_LIMITS.tableColumns) { rendered.at(-1).html += written(html); continue; }
        if (continuation && previous?.span === span) {
          previous.html += written(html);
          previous.rows++;
        } else {
          const firstParagraph = cellBlocks.find(candidate => is(candidate, 'w', 'p'));
          const firstProperties = child(firstParagraph, 'w', 'pPr'), paragraphStyle = style(val(child(firstProperties, 'w', 'pStyle')) || defaultStyle);
          const align = alignment({...defaultParagraph, ...named.p, ...paragraphStyle.p, ...paragraphProperties(firstProperties)});
          const result = {html, span, rows:1, align}; rendered.push(result);
          for (let offset = 0; offset < span; offset++) spanning.delete(column + offset);
          if (vertical) spanning.set(column, result);
        }
        if (span > 1 || vertical) warn('Merged table cells were kept as an HTML table.');
        column += span;
      }
      for (const key of [...spanning.keys()]) if (key >= column) spanning.delete(key);
      output.push({cells: rendered, header: on(child(child(row, 'w', 'trPr'), 'w', 'tblHeader'))});
    }
    const structuralComplex = output.some((row, idx) => (idx > 0 && row.header) || row.cells.some(cell => {
      const paragraphs = /<p(?: |>)/g;
      return cell.span > 1 || cell.rows > 1 || cell.html.includes(' data-md-layout=') ||
        (paragraphs.test(cell.html) && paragraphs.test(cell.html)) || /<(?:table|[ou]l|h[1-6])(?: |>)/.test(cell.html);
    }));
    const boldHeader = !rapierTable && foreignPresentation && !output[0]?.header && !structuralComplex && (() => {
      const filled = output[0]?.cells.filter(c => c.html.replace(/<[^>]*>/g, '').trim()) || [];
      return filled.length && filled.every(c => /^<p><strong>[\s\S]*<\/strong><\/p>$/.test(c.html) && !/<\/strong>[\s\S]*<strong>/.test(c.html)) ? filled : null;
    })();
    if (boldHeader) {
      output[0].header = true;
      for (const c of boldHeader) c.html = c.html.replace(/^<p><strong>([\s\S]*)<\/strong><\/p>$/, '<p>$1</p>');
    }
    if (project && output.some((row, at) => at && row.cells.some((cell, column) => cell.span === 1 && (cell.align || 'left') !== (output[0].cells[column]?.align || 'left')))) warn(CELL_LAYOUT_NOTE);
    if (plain && !output[0]?.header && !structuralComplex && output.length > 1 && output.every(row => row.cells.every(cell => cell.span === 1 && cell.rows === 1))) output[0].header = true;
    let content = '', picture = '', complex = !output[0]?.header || structuralComplex;
    const parts = project ? ['<table' + (tableRtl === undefined ? '' : ' dir="' + (tableRtl ? 'rtl' : 'ltr') + '"') + '><tbody>'] : [];
    for (let index = 0; index < output.length; index++) {
      if ((index & 127) === 0) await work.checkpoint();
      const row = output[index];
      if (project) { parts.push('<tr>'); }
      for (const cell of row.cells) {
        if (!project) {
          if (cell.html.replace(/<[^>]*>/g, '').trim()) content = 'x';
          if (/<img\b/.test(cell.html)) picture = '<img>';
          continue;
        }
        const tag = row.header ? 'th' : 'td';
        parts.push('<' + tag + (cell.span > 1 ? ' colspan="' + cell.span + '"' : '') + (cell.rows > 1 ? ' rowspan="' + cell.rows + '"' : '') +
          (cell.align && cell.align !== 'justify' ? ' style="text-align:' + cell.align + '"' : '') + '>' + cell.html + '</' + tag + '>');
      }
      if (project) parts.push('</tr>');
    }
    if (!project) return picture + content;
    parts.push('</tbody></table>');
    const html = parts.join('');
    if (!complex || context.tableCell) return html;
    const placeholder = '<p>' + blockToken(html) + '</p>';
    rawBlocks.push({placeholder, html});
    return placeholder;
  };
  const nodes = await sequence(body), contexts = new Array(nodes.length);
  const rapierNativeExport = [...styles.values()].some(node => val(child(node, 'w', 'name')) === STRUCTURAL_EMPHASIS_NAME);
  const hasXmlSpacing = Boolean(
    defaultParagraph.hasSpacing ||
    (!!child(stylesRoot, 'w', 'latentStyles') && !!defaultStyle) ||
    [...styles.values()].some(node => !!child(child(node, 'w', 'pPr'), 'w', 'spacing')) ||
    [...abstracts.values()].some(def => [...def.levels.values()].some(lvl => !!child(child(lvl, 'w', 'pPr'), 'w', 'spacing'))) ||
    !descendants(body, 'w', 'spacing').next().done
  );
  activeWordSpacing = project && base === null && !rapierNativeExport && hasXmlSpacing;
  if (activeWordSpacing) {
    const rawDocSpacing = {};
    const normalDeclared = Boolean(defaultParagraph.hasSpacing || style(defaultStyle).p.hasSpacing || (!!child(stylesRoot, 'w', 'latentStyles') && !!defaultStyle));
    const normalStyle = style(defaultStyle);
    const normalRow = normalDeclared ? docSpacingRowOf(resolveTwipsSpacing(mergeParagraphProperties(defaultParagraph, normalStyle.p), normalStyle.styleHalfPoints)) : null;
    const proseRows = [], listRows = [], headingStyleIds = new Map(), listStyleIds = [];
    for (const p of children(body, 'w', 'p')) {
      const hasWords = [...descendants(p, 'w', 't')].some(t => t.textContent.trim());
      if (!hasWords) continue;
      const pPr = child(p, 'w', 'pPr'), id = val(child(pPr, 'w', 'pStyle')) || defaultStyle;
      const named = style(id), direct = paragraphProperties(pPr), merged = mergeParagraphProperties(defaultParagraph, named.p, direct);
      const isDef = Object.hasOwn(DEFINITION_NAMES, id || '') && val(child(styles.get(id), 'w', 'name')) === DEFINITION_NAMES[id];
      const isCode = /^(?:Source Code|HTML Preformatted|Plain Text)$|^Source Code \(([^()\s]+)\)$/i.test(val(child(styles.get(id), 'w', 'name')) || '');
      const isQuote = Boolean(quoteDepthOf(id) || quoteRule(pPr) || quoteRule(child(styles.get(id), 'w', 'pPr')));
      const isList = Boolean(merged.numId && numbers.has(merged.numId));
      const hLevel = semanticHeadingLevel(id, merged, false);
      if (hLevel) {
        if (!headingStyleIds.has(hLevel)) headingStyleIds.set(hLevel, id);
      } else if (isList) {
        listStyleIds.push(id);
        listRows.push(docSpacingRowOf(resolveTwipsSpacing(merged, named.styleHalfPoints, true, true)));
      } else if (!isDef && !isCode && !isQuote && !tocLevelOf(id)) {
        const adjStyle = (el, d) => {
          const adj = d < 0 ? el?.previousElementSibling : el?.nextElementSibling;
          return is(adj, 'w', 'p') ? (val(child(child(adj, 'w', 'pPr'), 'w', 'pStyle')) || defaultStyle) : null;
        };
        proseRows.push(docSpacingRowOf(resolveTwipsSpacing(merged, named.styleHalfPoints, id != null && adjStyle(p, -1) === id, id != null && adjStyle(p, 1) === id)));
      }
    }
    const sameRow = (a, b) => Boolean(a && b && a.before === b.before && a.after === b.after && a.line === b.line);
    if (proseRows.length && (!normalRow || proseRows.length > 1) && proseRows.every(row => sameRow(row, proseRows[0]))) rawDocSpacing.paragraph = proseRows[0];
    else if (normalRow) rawDocSpacing.paragraph = normalRow;
    for (const [level, id] of headingStyleIds) {
      const st = style(id);
      if (defaultParagraph.hasSpacing || st.p.hasSpacing || normalDeclared) {
        const hRow = docSpacingRowOf(resolveTwipsSpacing(mergeParagraphProperties(defaultParagraph, st.p), st.styleHalfPoints));
        if (hRow) rawDocSpacing['h' + level] = hRow;
      }
    }
    if (listStyleIds.length) {
      if (!normalRow && listRows.length > 1 && listRows.every(row => sameRow(row, listRows[0]))) rawDocSpacing.item = listRows[0];
      else {
        const st = style(listStyleIds[0]);
        const iRow = (defaultParagraph.hasSpacing || st.p.hasSpacing || normalDeclared)
          ? docSpacingRowOf(resolveTwipsSpacing(mergeParagraphProperties(defaultParagraph, st.p), st.styleHalfPoints, true, true))
          : null;
        if (iRow) rawDocSpacing.item = iRow;
        else if (normalRow) rawDocSpacing.item = normalRow;
      }
    }
    if (Object.keys(rawDocSpacing).length) computedDocSpacing = normalizeDocumentSpacing(rawDocSpacing);
  }
  let currentSection = sectionWidth(child(body, 'w', 'sectPr'));
  for (let index = nodes.length - 1; index >= 0; index--) {
    if ((index & 127) === 0) await work.checkpoint();
    const section = is(nodes[index], 'w', 'p') ? child(child(nodes[index], 'w', 'pPr'), 'w', 'sectPr') : null;
    if (section) currentSection = sectionWidth(section);
    contexts[index] = currentSection;
  }
  progress(.4, 'content');
  let html = await renderBlocks(nodes, {path: mainPath, p: {}}, contexts);
  let rejectedHtml = null;
  if (revisions.length) {
    revisionMode = 'rejected';
    rejectedHtml = await renderBlocks(nodes, {path: mainPath, p: {}}, contexts);
    revisionMode = 'accepted';
  }
  const unplaced = [];
  for (const id of commentPart?.records.keys() || []) if (!activeComments.has(id) && !notes.has('docx-comment-' + id))
    unplaced.push(await registerNote('comment', id, {path: mainPath, p: {}, ...currentSection}));
  if (unplaced.length) html += '<p>' + unplaced.join(' ') + '</p>';
  if (notes.size) {
    const rawLabels = new Set(rawBlocks.flatMap(block => [...block.html.matchAll(/data-footnote-label="([^"]+)"/g)].map(match => match[1])));
    const items = [];
    for (const note of notes.values()) {
      await work.checkpoint();
      const body = await renderBlocks(await sequence(note.content), note.context);
      items.push('<li id="fn-' + note.label + '" data-footnote-label="' + note.label + '">' +
        note.metadata + (body.replace(/<(?!img)[^>]*>/g, '').trim() ? body : '<p><br></p>') + '</li>');
    }
    const content = '<section class="footnotes"><ol>' + items.join('') + '</ol></section>';
    if (rawLabels.size) {
      const preserve = value => value.replace(/<sup class="footnote-ref"><a href="#fn-([^"]+)" data-footnote-label="\1">\d+<\/a><\/sup>/g,
        reference => sourceToken(reference));
      html = preserve(html);
      if (rejectedHtml !== null) rejectedHtml = preserve(rejectedHtml);
      const placeholder = '<p>' + blockToken(content) + '</p>';
      rawBlocks.push({placeholder, html: content});
      html += placeholder;
      if (rejectedHtml !== null) rejectedHtml += placeholder;
    } else { html += content; if (rejectedHtml !== null) rejectedHtml += content; }
  }
  const comments = {marker: commentMarker, threads: []};
  for (const group of commentGroups) {
    await work.checkpoint();
    const messages = [];
    for (const info of group.records) {
      const date = validCommentDate(info.date) ? info.date : null;
      const instant = date && /(?:Z|[+-]\d{2}:\d{2})$/.test(date) ? Date.parse(date) : null;
      const createdAt = validCommentTimestamp(instant) ? instant : null;
      messages.push({id: 'word-message-' + info.id, author: {kind: 'human', name: attr(info.node, 'w', 'author') || ''},
        createdAt, ...(date != null ? {date} : {}), ...(info.parent != null ? {replyTo: 'word-message-' + info.parent} : {}),
        html: await renderBlocks(await sequence(info.node),
          {path: commentPart.path, p: {}, note: true, ...currentSection})});
    }
    comments.threads.push({id: 'word-thread-' + group.id, wordId: group.id, document: group.document, resolved: group.resolved, messages});
  }
  work.check();
  if (html.length > ARCHIVE_LIMITS.bytes || new Blob([html]).size > ARCHIVE_LIMITS.bytes) return fail('Converted DOCX exceeds 128 MiB.');
  progress(.75, 'integrity');
  const pictureCount = new Set(imageRequests.map(({image}) => image.bytes ?? image.path)).size;
  for (const request of imageRequests) request.image.mime ??= readablePictures.get(request.image.path).type;
  await files.verify();
  work.check();
  let spacing = computedDocSpacing;
  if (!spacing && spacingBody.length > 1 && proseSpacings.size === spacingBody.length && !notes.size && !comments.threads.length && !revisions.length && !rawBlocks.length) {
    const first = proseSpacings.get(spacingBody[0]);
    if (first && spacingBody.every(node => ['before', 'after', 'line'].every(key => proseSpacings.get(node)?.[key] === first[key])))
      spacing = normalizeDocumentSpacing({paragraph: first});
  }
  proseSpacings.clear();
  const nativeLanguage = defaultRun.language;
  if (!project) {
    progress(1, 'complete');
    return {html: '', warnings: [], stats, canonical, ...(nativeLanguage ? {language: nativeLanguage} : {})};
  }
  const leaveHidden = root => { let left = false; for (const run of [...descendants(root, 'w', 'r')]) {
    const properties = child(run, 'w', 'rPr'), named = style(val(child(properties, 'w', 'rStyle')));
    let line = run.parentNode; while (line && !is(line, 'w', 'p')) line = line.parentNode;
    if (!{...mergeRunStyle(mergeRunStyle(defaultRun, style(val(child(child(line, 'w', 'pPr'), 'w', 'pStyle')) || defaultStyle).r), named.r), ...propertiesOf(properties)}.hidden) continue;
    if (line && willMarkerOf([...descendants(line, 'w', 't')].map(text => text.textContent).join(''))) continue;
    for (const part of Array.from(run.children)) if (!is(part, 'w') || !['rPr', 'fldChar', 'instrText'].includes(part.localName)) { part.remove(); left = true; }
  } return left; };
  leaveHidden(body);
  const activeBodyParagraphs = stylesPath ? pageParagraphs(body) : [];
  const keptText = async path => { let text = await xmlText(await files.read(path), work); if (text.includes('purl.oclc.org/ooxml')) for (const [plain, strict] of Object.values(NS)) if (strict) text = text.replaceAll('"' + strict + '"', '"' + plain + '"'); return text; };
  const wordStyle = stylesPath ? {name: String(name).replace(/\.(?:docx|dotx)$/i, '') + '.dotx',
    styles: await keptText(stylesPath),
    paragraphs: activeBodyParagraphs.map(wordParagraph)} : null;
  const wordPages = async () => {
    const parts = [], media = [], known = new Map(), pictures = new Map(); let bytes = 0;
    const part = async id => {
      const link = (await relationships(mainPath)).get(id), kind = link?.kind;
      if (!['header', 'footer'].includes(kind) || link.external || !entries.has(link.path)) return null;
      if (known.has(link.path)) return known.get(link.path);
      const rawXml = await keptText(link.path);
      const {xml, usedIds} = sanitizePagePartXml(rawXml, leaveHidden), links = [];
      if (bytes + xml.length > PAGE_BYTES) return null;
      let partOk = true;
      for (const [name, row] of await relationships(link.path)) {
        if (!usedIds.has(name)) continue;
        if (row.kind === 'image' && !row.external) {
          if (entries.has(row.path)) {
            if (!pictures.has(row.path)) {
              const type = row.path.slice(row.path.lastIndexOf('.') + 1).toLowerCase();
              if (!Object.hasOwn(PAGE_TYPES, type) || bytes + xml.length + entries.get(row.path).size > PAGE_BYTES) { partOk = false; break; }
              const packed = await files.read(row.path); let text = '';
              for (let at = 0; at < packed.length; at += 49152) text += btoa(String.fromCharCode(...packed.subarray(at, at + 49152)));
              bytes += entries.get(row.path).size;
              pictures.set(row.path, media.length); media.push({type, data: text});
            }
            links.push([name, pictures.get(row.path)]);
          } else {
            const missKey = '__missing_page_dot__';
            if (!pictures.has(missKey)) { pictures.set(missKey, media.length); media.push({type: 'png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='}); }
            links.push([name, pictures.get(missKey)]);
          }
        } else if (row.kind === 'hyperlink' && row.external && PAGE_LINKS.test(row.target)) links.push([name, row.target]);
        else { partOk = false; break; }
      }
      if (!partOk || !admitPagePart(xml, kind, new Set(links.map(row => row[0])))) { known.set(link.path, null); return null; }
      bytes += xml.length;
      known.set(link.path, parts.length); parts.push({kind, xml, links}); return known.get(link.path);
    };
    const paragraphs = new Map(activeBodyParagraphs.map((node, i) => [node, i])), made = [];
    for (const node of sections) {
      const hostP = node.parentNode === body ? null : node.parentNode?.parentNode;
      if (node.parentNode !== body && !paragraphs.has(hostP)) continue;
      const refs = [];
      for (const ref of [...children(node, 'w', 'headerReference'), ...children(node, 'w', 'footerReference')]) { const at = await part(attr(ref, 'r', 'id')); const type = attr(ref, 'w', 'type') || 'default'; if (at !== null && ['default', 'first', 'even'].includes(type)) refs.push([type, at]); }
      let sectEnd = paragraphs.size;
      if (hostP) {
        sectEnd = paragraphs.get(hostP);
        for (const subP of activeDescendants(hostP, 'w', 'p')) {
          const idx = paragraphs.get(subP);
          if (idx !== undefined && idx > sectEnd) sectEnd = idx;
        }
      }
      made.push({end: sectEnd, pr: sectionProperties(node), refs});
    }
    if (made.at(-1)?.end !== paragraphs.size) return null;
    return {sections: made, parts, media};
  };
  const wordTheme = await related(mainPath, 'theme');
  if (wordStyle) wordStyle.settings = nativeSettings ? keptSettings(nativeSettings) : '<w:settings xmlns:w="' + NS.w[0] + '"></w:settings>';
  if (wordStyle && wordTheme) wordStyle.theme = (await keptText(wordTheme)).replace(/<a:blipFill\b[\s\S]*?<\/a:blipFill>/g, '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>');
  if (wordStyle && numberingPath) {
    wordStyle.numbering = await keptText(numberingPath);
    if (/<(?:\w+:)?(?:numPicBullet|lvlPicBulletId)\b/.test(wordStyle.numbering)) {
      const root = new DOMParser().parseFromString(wordStyle.numbering, 'application/xml').documentElement;
      const pictures = [...descendants(root)].filter(node => is(node, 'w', 'numPicBullet') || is(node, 'w', 'lvlPicBulletId'));
      if (pictures.some(node => node.localName === 'lvlPicBulletId')) warn('Picture bullets became the bullet characters Word gives with them.');
      for (const node of pictures) node.remove();
      wordStyle.numbering = wordXml(root);
    }
  }
  if (wordStyle && wordTables.length) wordStyle.tables = wordTables;
  const tableLooks = wordStyle && wordTableLooks(body, activeBodyParagraphs);
  if (tableLooks) wordStyle.looks = tableLooks;
  const contents = wordStyle && wordContentsOf(activeBodyParagraphs, wordStyle.paragraphs, node => tocLevelOf(val(child(child(node, 'w', 'pPr'), 'w', 'pStyle'))));
  if (contents) wordStyle.contents = contents;
  const formFields = wordStyle && wordFieldsOf(body, activeBodyParagraphs)?.filter(field => field.kind !== 'fld' || !wordStyle.paragraphs[field.p].page);
  if (formFields?.length) wordStyle.fields = formFields;
  const boxes = wordStyle && await wordBoxesOf(body, activeBodyParagraphs, entries, files, mainPath, relationships);
  if (boxes) wordStyle.boxes = boxes;
  if (wordStyle) for (const kind of ['footnote', 'endnote']) {
    const look = wordNoteLook((await notePart(kind, false))?.records || new Map(), kind);
    if (look) (wordStyle.notes ||= {})[kind] = look;
    const changed = [...(await notePart(kind, false))?.records.values() || []].filter(note => [...descendants(note)].some(isRevision));
    if (look && changed.length) look.whole = changed.map(note => [noteWords(note), wholePart(note)]);
  }
  const pages = wordStyle && await wordPages();
  if (pages) wordStyle.pages = pages;
  if (wordStyle?.fields) {
    const inColumns = at => /<w:cols\b[^>]*\bw:num="(?!1")/.test(pages?.sections.find(section => at <= section.end)?.pr || '');
    wordStyle.fields = wordStyle.fields.filter(field => field.kind !== 'column' || inColumns(field.p));
    if (!wordStyle.fields.length) delete wordStyle.fields;
  }
  if (headed && !pages?.parts.length) warn('Headers and footers were not imported.');
  if (wordStyle) admitWordStyle(wordStyle);
  xmlCache.clear(); relationCache.clear(); styles.clear(); styleCache.clear();
  notes.clear(); noteParts.clear(); commentInfo.clear(); commentRoots.clear(); groupsById.clear();
  commentGroups.length = 0; commentByParagraph.clear(); activeComments.clear();
  nodes.length = 0; contexts.length = 0;
  progress(.8, 'images');
  const references = new Map(), imageResults = [];
  const made = [], make = async ({image}, turn) => embedImage({...image, turn, bytes: image.bytes ?? await pictureBytes(image.path), count: pictureCount});
  for (const [index, request] of imageRequests.entries()) {
    await work.checkpoint();
    while (made.length < imageRequests.length && made.length < index + imagesAtOnce) { const next = make(imageRequests[made.length], made.length); next.catch(() => {}); made.push(next); }
    let result;
    try { result = await made[index]; }
    catch (error) {
      work.check();
      if (!['EncodingError', 'InvalidStateError'].includes(error?.name) && !/^(?:IMAGE|RASTER)_/.test(error?.code || '')) throw error;
      warn(PICTURE_OUT); continue;
    }
    const reference = result?.reference;
    made[index] = null;
    work.check();
    if (typeof reference !== 'string' || !/^[a-z0-9-]+$/i.test(reference))
      return fail('DOCX picture conversion did not return an image reference.');
    references.set(request.reference, reference);
    const url = result?.url;
    if (!dataImage(url))
      return fail('DOCX picture conversion did not return embedded image bytes.', 'docx_image_conversion');
    imageResults.push({request: request.reference, reference, url});
    progress(.8 + .15 * imageResults.length / imageRequests.length, 'images');
  }
  const urls = new Map(imageResults.map(image => [image.request, image.url]));
  const present = value => value.replace(/<img\b[^>]*\bdata-rapier-asset="(docx-pending-\d+)"[^>]*>/g, (tag, key) => urls.has(key) ? tag : '');
  if (rawBlocks.length) {
    const portableBlocks = new Map();
    const replaceRawBlocks = (value, asToken = true) => value.replace(/<p><span class="rapier-source-token" data-rapier-source="[^"]*" data-rapier-visible="[^"]*">[^<]*<\/span><\/p>/g,
      token => {
        const portable = portableBlocks.get(token);
        return portable === undefined ? token : asToken ? '<p>' + blockToken(portable) + '</p>' : portable;
      });
    for (const block of rawBlocks) {
      await work.checkpoint();
      portableBlocks.set(block.placeholder, docxPortableHtml(present(replaceRawBlocks(block.html, false)), urls));
    }
    html = replaceRawBlocks(html);
    if (rejectedHtml !== null) rejectedHtml = replaceRawBlocks(rejectedHtml);
    for (const thread of comments.threads) for (const message of thread.messages) {
      await work.checkpoint(); message.html = replaceRawBlocks(message.html);
    }
    rawBlocks.length = 0;
  }
  const replaceImages = value => present(value).replace(/<img\b[^>]*\bdata-rapier-asset="(docx-pending-\d+)"[^>]*>/g, (tag, key) =>
    tag.replace('data-rapier-asset="' + key + '"', /\btitle="/.test(tag) ? 'src="' + attributeText(urls.get(key)) + '"' :
      'data-rapier-asset="' + references.get(key) + '"'));
  html = replaceImages(html);
  if (rejectedHtml !== null) rejectedHtml = replaceImages(rejectedHtml);
  if (html.length > ARCHIVE_LIMITS.bytes || new Blob([html]).size > ARCHIVE_LIMITS.bytes) return fail('Converted DOCX exceeds 128 MiB.');
  for (const thread of comments.threads) for (const message of thread.messages)
    message.html = replaceImages(message.html);
  if (inside) {
    const marks = new RegExp('<span class="rapier-source-token"[^>]*>(?:' + commentMarker + '\\d+[SE]' + commentMarker + '|' + reviewMarker + '\\d+[SE]' + reviewMarker + ')</span>', 'g');
    const remarks = comments.threads.flatMap(thread => thread.messages.map(message => message.html));
    if (remarks.length) warn('Comments without an attached range became Markdown notes.');
    return {html: (html + remarks.join('')).replace(marks, ''), warnings: [...warnings]};
  }
  const detailsOpen = {marker: '\uFFFERapierWordDetailsOpen\uFFFF'};
  while ([html, rejectedHtml, base].some(value => typeof value === 'string' && value.includes(detailsOpen.marker))) detailsOpen.marker += 'x';
  let guardedDetails = false;
  const guardDetails = value => value.replace(/<details open><summary>/g, () => {
    guardedDetails = true;
    return '<details><summary>' + sourceToken(detailsOpen.marker);
  });
  html = guardDetails(html);
  if (rejectedHtml !== null) rejectedHtml = guardDetails(rejectedHtml);
  const mathFences = {marker: '\uFFFERapierWordMathFence\uFFFF', tails: []};
  while ([html, rejectedHtml, base].some(value => typeof value === 'string' && value.includes(mathFences.marker))) mathFences.marker += 'x';
  const guardMathFences = value => value.replace(/<span class="math-rendered" data-math-src="([^"]*)">[\s\S]*?<\/span>/g, (whole, encoded) => {
    let source;
    try { source = decodeURIComponent(encoded); } catch (_) { return fail('DOCX equation source proof does not match.', 'docx_source_token'); }
    const tail = /[ \t]+$/.exec(source)?.[0];
    if (!tail || !mathSourceParts(source)) return whole;
    if (mathFences.tails.length >= DOCX_LIMITS.elements) return fail('DOCX contains too many fenced equations.');
    const marker = mathFences.marker + mathFences.tails.length + mathFences.marker;
    mathFences.tails.push(tail);
    return whole + sourceToken('\n' + marker, marker);
  });
  html = guardMathFences(html);
  if (rejectedHtml !== null) rejectedHtml = guardMathFences(rejectedHtml);
  if ((guardedDetails || mathFences.tails.length) && (html.length > ARCHIVE_LIMITS.bytes || new Blob([html]).size > ARCHIVE_LIMITS.bytes)) return fail('Converted DOCX exceeds 128 MiB.');
  const token = '<span class="rapier-source-token"[^>]*>[^<]*</span>', alone = new RegExp('(<(?:p|li)\\b[^>]*>(?:' + token + ')*)(\\d{1,9}[.)]|#{1,6})(\\s*(?:' + token + ')*\\s*(?:</p>|</li>|<[ou]l\\b))', 'g');
  const lone = page => page.replace(alone, (whole, open, sign, close) => open + sourceToken(sign.replace(/[.)]$|^#/, '\\$&'), sign) + close);
  html = lone(html); if (rejectedHtml !== null) rejectedHtml = lone(rejectedHtml);
  if (rejectedHtml !== null) [html, rejectedHtml] = joinRevisedLooks([html, rejectedHtml], row => sourceToken(reviewMarker + row + reviewMarker));
  const acceptedHtml = html;
  if (revisions.length) html = html.replace(new RegExp([sourceToken(reviewMarker + '0S' + reviewMarker), encodeURIComponent(reviewMarker + '0S' + reviewMarker), reviewMarker + '0S' + reviewMarker]
    .map(mark => mark.replaceAll('0S', '\\d+[SE]')).join('|'), 'g'), '');
  if (missingPlaces.size) warn(missingPlaces.size === 1 ? '1 picture is missing from this Word file.' : missingPlaces.size + ' pictures are missing from this Word file.');
  progress(1, 'complete');
  const lengths = new Map(); let section = child(body, 'w', 'sectPr');
  for (const node of Array.from(body.children).reverse()) { section = child(child(node, 'w', 'pPr'), 'w', 'sectPr') || section; lengths.set(section, (lengths.get(section) || 0) + 1); }
  const mainSection = [...lengths].reduce((best, row) => row[1] >= best[1] ? row : best, [section, 0])[0], pgSz = child(mainSection, 'w', 'pgSz'), pgMar = child(mainSection, 'w', 'pgMar');
  const pgW = measure(attr(pgSz, 'w', 'w'), 12240, 1, 31680), pgH = measure(attr(pgSz, 'w', 'h'), 15840, 1, 31680);
  const PAPERS = {letter: [12240, 15840], legal: [12240, 20160], tabloid: [15840, 24480], a3: [16838, 23811], a4: [11906, 16838], a5: [8391, 11906]};
  const papersize = Object.entries(PAPERS).find(([name, [w, h]]) => name !== 'letter' && Math.abs(pgW - w) <= 20 && Math.abs(pgH - h) <= 20)?.[0] ?? null;
  const marTop = Math.abs(measure(attr(pgMar, 'w', 'top'), 1440, -31680, 31680)), marRight = measure(attr(pgMar, 'w', 'right'), 1440, 0, 31680),
    marBottom = Math.abs(measure(attr(pgMar, 'w', 'bottom'), 1440, -31680, 31680)), marLeft = measure(attr(pgMar, 'w', 'left'), 1440, 0, 31680);
  const geometry = (marTop !== 1440 || marRight !== 1440 || marBottom !== 1440 || marLeft !== 1440)
    ? (marTop === marRight && marRight === marBottom && marBottom === marLeft
      ? `margin=${+(marTop / 1440).toFixed(2)}in`
      : `top=${+(marTop / 1440).toFixed(2)}in, right=${+(marRight / 1440).toFixed(2)}in, bottom=${+(marBottom / 1440).toFixed(2)}in, left=${+(marLeft / 1440).toFixed(2)}in`)
    : null;
  if (looks && (plain || !revisions.length)) warn('Version history removed.');
  if (plain) return {html: html.replace(/ data-md-layout="[^"]*"/g, ''), warnings: [...warnings], stats, ...(comments.threads.length ? {comments} : {}),
    ...(guardedDetails ? {detailsOpen} : {}), ...(mathFences.tails.length ? {mathFences} : {})};
  return {html, warnings: [...warnings], stats, ...(comments.threads.length ? {comments} : {}),
    ...(wordStyle ? {wordStyle} : {}), ...(revisions.length ? {review: {marker: reviewMarker, looks, changes: revisions.filter(row => !row.within), html: rejectedHtml, acceptedHtml}} : {}),
    ...(guardedDetails ? {detailsOpen} : {}),
    ...(mathFences.tails.length ? {mathFences} : {}),
    ...(fontAssets.length ? {fontAssets} : {}),
    ...(nativeLanguage ? {language: nativeLanguage} : {}), ...(mainfont ? {mainfont} : {}),
    ...(papersize ? {papersize} : {}), ...(geometry ? {geometry} : {}), ...(spacing ? {spacing} : {}), ...ownExport?.fields,
    ...(coreProps.title ? {title: coreProps.title} : {}), ...(coreProps.subtitle ? {subtitle: coreProps.subtitle} : {}),
    ...(base !== null ? {base} : {})};
  } finally { files.close(); }
}

function docxSourceBlocks(text, env = {}) {
  let parser;
  try { parser = markdownParser(); } catch (_) { return null; }
  const offset = frontMatterFrame(text).closing?.next ?? 0, body = text.slice(offset), starts = [0], ends = [];
  for (const end of body.matchAll(/\r\n|\r|\n/g)) { starts.push(end.index + end[0].length); ends.push(end.index); }
  starts.push(body.length + 1);
  const tokens = parser.parse(body, env), result = [], recordAbbreviations = !!env.abbreviations || /<abbr\b/i.test(body);
  for (let at = 0; at < tokens.length; at++) {
    const open = tokens[at];
    if (open.level !== 0 || !open.map) continue;
    let end = at;
    for (let depth = 0; end < tokens.length; end++) if ((depth += tokens[end].nesting) <= 0) break;
    const parts = [], words = [], references = [], abbreviations = [], abbreviationText = [], abbreviationStack = []; let linkDepth = 0;
    const flush = () => { if (words.length) parts.push(words.join('').replace(/\s+/g, ' ').trim()); words.length = 0; };
    const visit = token => {
      if (token.type === 'link_open') linkDepth++;
      else if (token.type === 'link_close') linkDepth--;
      if (linkDepth && token.type === 'html_inline' && /^<\/?u>$/.test(token.content)) return;
      const abbreviation = token.type === 'html_inline' && /^<abbr\s+title=(?:"([^"]*)"|'([^']*)')\s*>$/i.exec(token.content);
      if (token.type === 'abbr_open' || abbreviation) {
        flush();
        const title = abbreviation ? (abbreviation[1] ?? abbreviation[2]).replace(/&(?:#(?:x[0-9a-f]+|[0-9]+)|[a-z][a-z0-9]+);/gi,
          entity => parser.utils.unescapeAll(entity)) : token.attrGet('title');
        parts.push('abbr_open\u0000' + title);
        abbreviationStack.push({title, text: '', definition: !abbreviation});
        return;
      }
      if (token.type === 'abbr_close' || token.type === 'html_inline' && /^<\/abbr\s*>$/i.test(token.content)) {
        flush(); parts.push('abbr_close');
        const opened = abbreviationStack.pop();
        if (opened?.definition) abbreviations.push({label: opened.text, title: opened.title});
        return;
      }
      if (['text', 'text_special', 'rapier_escape', 'softbreak'].includes(token.type)) {
        const text = token.type === 'softbreak' ? ' ' : token.content;
        words.push(text);
        if (recordAbbreviations) abbreviationText.push({text, title: abbreviationStack.at(-1)?.title ?? null});
        for (const opened of abbreviationStack) opened.text += text;
        return;
      }
      flush();
      const definition = token.type === 'reference_definition' ? token.meta?.mdImageDefinition : null;
      if (['image', 'link_open'].includes(token.type) && token.meta?.label) references.push(token.meta.label);
      parts.push([token.type, token.tag, token.hidden, token.info, token.attrGet?.('href'), token.attrGet?.('src'), token.attrGet?.('title'),
        definition ? token.meta.label : '', definition?.href, definition?.title, token.children ? '' : token.content].join('\u0000'));
      if (token.children) { token.children.forEach(visit); flush(); }
    };
    tokens.slice(at, end + 1).forEach(visit); flush();
    const start = offset + starts[open.map[0]], stop = offset + (ends[open.map[1] - 1] ?? body.length), raw = text.slice(start, stop);
    const inlineTokens = tokens.slice(at, end + 1).flatMap(token => token.children || [token]);
    const links = inlineTokens.filter(token => token.type === 'image' || token.type === 'link_open' && !['autolink', 'linkify'].includes(token.markup)).length;
    let inline = links <= raw.split('](').length - 1;
    if (!inline) {
      const pictures = tokens => tokens.filter(token => token.type === 'image').length;
      inline = pictures(parser.parseInline(raw, {}).flatMap(token => token.children || [token])) === pictures(inlineTokens);
    }
    result.push({start, stop, key: parts.join('\u0001'), inline, type: open.type, references, abbreviations, abbreviationText});
    at = end;
  }
  return result;
}
function docxSourceDefinitions(text, blocks) {
  return blocks.filter(block => block.type === 'reference_definition').map(block => {
    const raw = text.slice(block.start, block.stop), label = /^ {0,3}\[((?:\\.|[^[\]\\])+)\]:/.exec(raw);
    return label && {label: label[1], text: raw.trimEnd()};
  }).filter(Boolean);
}
function docxAbbreviationDefinitions(text, blocks, env) {
  const rows = new Map(), offset = frontMatterFrame(text).closing?.next ?? 0;
  if (!env.abbreviations) return rows;
  let at = 0;
  for (const match of text.matchAll(/(^|\r\n|\r|\n)( {0,3}\*\[((?:\\.|[^\[\]\\\r\n])+)\]:([^\r\n]*))/g)) {
    const start = match.index + match[1].length;
    if (start < offset) continue;
    while (at < blocks.length && blocks[at].stop <= start) at++;
    if (at < blocks.length && blocks[at].start <= start) continue;
    const label = match[3].replace(/\\(.)/g, '$1'), title = match[4].trim();
    if (title && env.abbreviations?.[':' + label] === title && !rows.has(label)) rows.set(label, {label, title, text: match[2]});
  }
  return rows;
}
function respellDocxLinks(edited, base, baseBlocks, baseEnv, parser) {
  const editedEnv = {};
  const editedTokens = parser.parse(edited.slice(frontMatterFrame(edited).closing?.next ?? 0), editedEnv);
  const references = baseEnv.references || {}, defined = editedEnv.references || {}, key = label => parser.utils.normalizeReference(label);
  const labels = docxSourceDefinitions(base, baseBlocks).map(row => row.label).filter(label => references[key(label)] && !defined[key(label)]);
  const brackets = new Set(), inline = new Set(), full = new Set(), collapsed = new Set(), uses = new Set();
  for (const hit of base.matchAll(/\[((?:\\.|[^[\]\\\n])*)\](\(((?:\\.|[^\s()<>\\])+)|\[((?:\\.|[^[\]\\\n])*)\])?/g)) {
    const [, text, after, destination, label] = hit, next = base[hit.index + hit[0].length];
    brackets.add(text);
    if (destination !== undefined) inline.add(text + '\u0000' + destination);
    else if (label === '') { collapsed.add(text); uses.add(key(text)); }
    else if (label !== undefined) { full.add(text + '\u0000' + label); uses.add(key(label)); }
    else if (next !== ':' && !after) uses.add(key(text));
  }
  const unescape = value => value.replace(/\\([!-/:-@[-`{-~])/g, '$1');
  const offset = frontMatterFrame(edited).closing?.next ?? 0, skip = new Set(), lineOf = offset ? edited.slice(0, offset).split('\n').length - 1 : 0;
  for (const token of editedTokens) if (['fence', 'code_block', 'html_block'].includes(token.type) && token.map)
    for (let line = token.map[0]; line < token.map[1]; line++) skip.add(line + lineOf);
  const link = /(!?)\[((?:\\.|[^[\]\\\n])*)\]\(((?:\\.|[^\s()<>\\])+)(?: "((?:\\.|[^"\\\n])*)")?\)/g;
  return edited.split('\n').map((line, index) => skip.has(index) ? line : line.replace(link, (whole, bang, text, destination, title = '', at, all) => {
    if (bang || (all.slice(0, at).match(/`/g) || []).length % 2) return whole;
    const href = unescape(destination), label = title === '' ? '' : unescape(title);
    const underline = /^<u>((?:(?!<\/?u>)[\s\S])*)<\/u>$/.exec(text);
    if (underline && !brackets.has(text)) text = underline[1];
    if (inline.has(text + '\u0000' + destination)) return '[' + text + '](' + destination + (title === '' ? '' : ' "' + title + '"') + ')';
    const plain = unescape(text);
    if (!title && plain === href && /^[A-Za-z][A-Za-z0-9+.-]{1,31}:[^\s<>\u0000-\u001f]*$/.test(href)) return '<' + href + '>';
    if (!title && href === 'mailto:' + plain && /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/.test(plain)) return '<' + plain + '>';
    const target = parser.normalizeLink(href), matches = labels.filter(name => references[key(name)].href === target && (references[key(name)].title || '') === label && uses.has(key(name)));
    const name = matches.find(name => full.has(text + '\u0000' + name)) || matches[0];
    if (!name) return '[' + text + '](' + destination + (title === '' ? '' : ' "' + title + '"') + ')';
    const next = all[at + whole.length];
    if (key(text) === key(name) && collapsed.has(text)) return '[' + text + '][]';
    if (key(text) === key(name) && next !== '(' && next !== '[' && !full.has(text + '\u0000' + name)) return '[' + text + ']';
    return '[' + text + '][' + name + ']';
  })).join('\n');
}
function carryDocxDefinitions(merged, base, baseBlocks, env, parser, usage = merged) {
  const lower = usage.toLowerCase(), carried = new Set();
  const rows = docxSourceDefinitions(base, baseBlocks).filter(row => {
    const name = parser.utils.normalizeReference(row.label);
    if (env.references?.[name] || carried.has(name)) return false;
    const label = row.label.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    if (!new RegExp('\\[' + label + '\\](?!:)').test(lower)) return false;
    carried.add(name); return true;
  });
  if (!rows.length) return merged;
  const tail = /\s*$/.exec(merged)[0];
  return merged.slice(0, merged.length - tail.length) + '\n\n' + rows.map(row => row.text).join('\n') + (tail.includes('\n') ? '\n' : '');
}
function docxBlockPairs(base, edited) {
  const head = [], tail = [];
  let first = 0, lastBase = base.length, lastEdited = edited.length;
  while (first < lastBase && first < lastEdited && base[first].key === edited[first].key) {
    head.push({index: first, at: first}); first++;
  }
  while (lastBase > first && lastEdited > first && base[lastBase - 1].key === edited[lastEdited - 1].key)
    tail.push({index: --lastBase, at: --lastEdited});
  const byKey = new Map(), counts = new Map();
  for (let index = first; index < lastBase; index++) {
    const key = base[index].key;
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push(index);
  }
  let matches = 0;
  for (let at = first; at < lastEdited; at++) {
    const key = edited[at].key;
    counts.set(key, (counts.get(key) || 0) + 1);
    matches += byKey.get(key)?.length || 0;
  }
  if (matches > 262144) {
    const n = lastBase - first, m = lastEdited - first;
    const pairs = editPairs(base.slice(first, lastBase).map(block => block.key), edited.slice(first, lastEdited).map(block => block.key),
      Math.min(512, Math.floor(1048576 / (n + m))));
    if (pairs.length) return head.concat(pairs.reverse().map(([index, at]) => ({index: index + first, at: at + first})), tail.reverse());
    for (const [key, indices] of byKey) if (indices.length !== 1 || counts.get(key) !== 1) byKey.delete(key);
  }
  const tails = [];
  for (let at = first; at < lastEdited; at++) {
    const indices = byKey.get(edited[at].key) || [];
    for (let i = indices.length - 1; i >= 0; i--) {
      const index = indices[i];
      let low = 0, high = tails.length;
      while (low < high) { const mid = (low + high) >> 1; if (tails[mid].index < index) low = mid + 1; else high = mid; }
      tails[low] = {index, at, previous: low ? tails[low - 1] : null};
    }
  }
  const middle = [];
  for (let link = tails.at(-1); link; link = link.previous) middle.push(link);
  return head.concat(middle.reverse(), tail.reverse());
}
function mergeDocxBase(edited, base) {
  let parser;
  try { parser = markdownParser(); } catch (_) { return edited; }
  const baseEnv = {}, editedEnv = {}, baseBlocks = docxSourceBlocks(base, baseEnv);
  if (!baseBlocks) return edited;
  if (edited.includes('](')) edited = respellDocxLinks(edited, base, baseBlocks, baseEnv, parser);
  const editedBlocks = docxSourceBlocks(edited, editedEnv);
  if (!editedBlocks) return edited;
  const abbreviationDefinitions = docxAbbreviationDefinitions(base, baseBlocks, baseEnv);
  for (const [label, row] of abbreviationDefinitions) if (editedEnv.abbreviations?.[':' + label] != null && editedEnv.abbreviations[':' + label] !== row.title ||
      editedBlocks.some(block => block.abbreviationText.some(run => run.text.includes(label) && run.title !== row.title))) abbreviationDefinitions.delete(label);
  const kept = baseBlocks.filter(block => block.inline && block.references.every(name => !editedEnv.references?.[name] ||
    editedEnv.references[name].href === baseEnv.references?.[name]?.href && (editedEnv.references[name].title || '') === (baseEnv.references?.[name]?.title || '')) &&
    block.abbreviations.every(row => editedEnv.abbreviations?.[':' + row.label] === row.title || abbreviationDefinitions.get(row.label)?.title === row.title));
  const pairs = docxBlockPairs(kept, editedBlocks);
  let merged = '', cursor = 0;
  const carriedAbbreviations = new Map();
  for (const {index, at} of pairs) {
    const block = editedBlocks[at], eol = /^(?:\r\n|\r|\n)/.exec(base.slice(kept[index].stop))?.[0];
    for (const row of kept[index].abbreviations) if (editedEnv.abbreviations?.[':' + row.label] == null)
      carriedAbbreviations.set(row.label, abbreviationDefinitions.get(row.label));
    merged += edited.slice(cursor, block.start) + base.slice(kept[index].start, kept[index].stop);
    cursor = block.stop;
    const separator = /^\n+/.exec(edited.slice(cursor))?.[0];
    if (eol && separator) {
      const saved = base.slice(kept[index].stop).match(/^(?:\r\n|\r|\n)+/)[0].match(/\r\n|\r|\n/g);
      merged += Array.from({length: separator.length}, (_, n) => saved[n] ?? eol).join(''); cursor += separator.length;
    }
  }
  merged = carryDocxFrontMatter(pruneDocxImageDefinitions(carryDocxDefinitions(merged + edited.slice(cursor), base, baseBlocks, editedEnv, parser), base), base);
  if (carriedAbbreviations.size) {
    const tail = /\s*$/.exec(merged)[0];
    merged = merged.slice(0, merged.length - tail.length) + '\n\n' + [...carriedAbbreviations.values()].map(row => row.text).join('\n') + (tail.includes('\n') ? '\n' : '');
  }
  merged = carryDocxSourceComments(merged, base, baseBlocks);
  return /\r\n/.test(base) && !/\r(?!\n)|(?<!\r)\n/.test(base) ? merged.replace(/\r\n|\r|\n/g, '\r\n') : merged;
}
function carryDocxFrontMatter(merged, base) {
  const saved = frontMatterFrame(base);
  if (!saved.closing) return merged;
  const own = frontMatterFrame(merged), name = line => /^([^\s:#][^:]*):/.exec(line)?.[1];
  const fields = base.slice(saved.opening.next, saved.closing.start), names = new Set(fields.split(/\r?\n|\r/).map(name).filter(Boolean));
  const added = own.closing ? merged.slice(own.opening.next, own.closing.start).split(/\r?\n|\r/).filter(line => name(line) && !names.has(name(line))) : [];
  return base.slice(0, saved.opening.next) + fields + added.map(line => line + saved.opening.eol).join('') + base.slice(saved.closing.start, saved.closing.next) +
    (own.closing ? merged.slice(own.closing.next) : saved.closing.eol + merged);
}
function pruneDocxImageDefinitions(text, base) {
  let index;
  try { index = documentAssets(text); } catch (_) { return text; }
  if (!index.blocks.length) return text;
  let remaining = '', at = 0;
  for (const row of index.blocks) { remaining += text.slice(at, row.start); at = row.end; }
  remaining = normalizeLabel(remaining + text.slice(at)).replace(/\[\s+/g, '[');
  const unused = index.blocks.filter(row => row.topLevel && !index.duplicateLabels.has(row.id) && !base.includes(row.source) &&
    !remaining.includes('[' + row.id + ']'));
  for (const row of unused.sort((a, b) => b.start - a.start)) {
    let start = row.start, end = row.end;
    while (start > 0 && /[\r\n]/.test(text[start - 1])) start--;
    if (!start) while (end < text.length && /[\r\n]/.test(text[end])) end++;
    text = text.slice(0, start) + text.slice(end);
  }
  return text;
}
function docxSourceComment(text, block) {
  if (block.type !== 'html_block') return null;
  const raw = text.slice(block.start, block.stop);
  return /<!--[\s\S]*?-->/.test(raw) && !raw.replace(/<!--[\s\S]*?-->/g, '').trim() ? raw : null;
}
function carryDocxSourceComments(merged, base, baseBlocks) {
  if (!baseBlocks.some(block => docxSourceComment(base, block))) return merged;
  const current = docxSourceBlocks(merged);
  if (!current) return merged;
  const matches = new Map(docxBlockPairs(baseBlocks, current).map(({index, at}) => [baseBlocks[index], at]));
  const reading = block => block.type !== 'reference_definition' && !docxSourceComment(base, block);
  const placed = new Map();
  for (let i = 0; i < baseBlocks.length; i++) {
    const block = baseBlocks[i], raw = docxSourceComment(base, block);
    if (!raw || matches.has(block)) continue;
    let prior = i - 1, next = i + 1;
    while (prior >= 0 && !reading(baseBlocks[prior])) prior--;
    while (next < baseBlocks.length && !reading(baseBlocks[next])) next++;
    const before = matches.get(baseBlocks[prior]), after = matches.get(baseBlocks[next]);
    const at = before != null ? current[before + 1]?.start ?? merged.length : after != null ? current[after].start : null;
    if (at == null) continue;
    const start = before != null ? current[before].stop : current[after - 1]?.stop ?? (frontMatterFrame(merged).closing?.next ?? 0);
    if (merged.slice(start, at).trim()) continue;
    let gap = base.slice(block.stop, baseBlocks[i + 1]?.start ?? base.length);
    if (gap.trim()) continue;
    if (at < merged.length && !/[\r\n]/.test(gap)) gap += '\n\n';
    if (placed.has(at)) placed.get(at).text += raw + gap;
    else {
      const prefix = before != null ? base.slice(baseBlocks[prior].stop, block.start) : null;
      const savedGap = prefix != null && !prefix.trim();
      placed.set(at, {start: savedGap ? start : at, text: (savedGap ? prefix : '') + raw + gap});
    }
  }
  for (const at of [...placed.keys()].sort((a, b) => b - a)) {
    const row = placed.get(at);
    merged = merged.slice(0, row.start) + row.text + merged.slice(at);
  }
  return merged;
}
function scopeReviewCustody(merged, plain, changes) {
  const mergedEnv = {}, plainEnv = {}, nativeBlocks = docxSourceBlocks(plain, plainEnv), savedBlocks = docxSourceBlocks(merged, mergedEnv);
  if (!nativeBlocks || !savedBlocks) return null;
  const plainBlocks = nativeBlocks.filter(block => block.type !== 'reference_definition' && !docxSourceComment(plain, block));
  const mergedBlocks = savedBlocks.filter(block => block.type !== 'reference_definition' && !docxSourceComment(merged, block));
  if (plainBlocks.length !== mergedBlocks.length) return null;
  const touches = block => changes.some(change => change.from === change.to
    ? change.from >= block.start && change.from <= block.stop
    : change.from < block.stop && change.to > block.start);
  let out = '', cursor = 0;
  const nativeUsage = changes.map(change => change.before);
  for (let i = 0; i < plainBlocks.length; i++) {
    const current = plainBlocks[i], prior = mergedBlocks[i];
    if (current.key !== prior.key) return null;
    const changed = touches(current);
    const body = changed ? plain.slice(current.start, current.stop) : merged.slice(prior.start, prior.stop);
    if (changed) nativeUsage.push(body);
    out += merged.slice(cursor, prior.start);
    out += body;
    cursor = prior.stop;
  }
  out += merged.slice(cursor);
  const usage = nativeUsage.join('\n'), normalizedUsage = normalizeLabel(usage), parser = markdownParser();
  for (const row of docxSourceDefinitions(plain, nativeBlocks)) {
    const name = parser.utils.normalizeReference(row.label), current = mergedEnv.references?.[name], native = plainEnv.references?.[name];
    if (current && native && (current.href !== native.href || (current.title || '') !== (native.title || '')) &&
        normalizedUsage.includes('[' + normalizeLabel(row.label) + ']')) return null;
  }
  return carryDocxDefinitions(out, plain, nativeBlocks, mergedEnv, parser, usage);
}

function finishDocxText(source, result, {convertHtml} = {}) {
  if (typeof result?.canonical === 'string') return result.canonical;
  const finishFonts = value => {
    if (!result?.fontAssets?.length) return value;
    const usage = new Set([...documentFontUsage(value, undefined, undefined, {house: true}).keys()].map(name => name.toLowerCase()));
    return writeFontAssets(value, result.fontAssets.filter(font => usage.has(font.family.toLowerCase()) && !(font.subsetted && houseFontName(font.family))));
  };
  const language = languageTag(result?.language), settings = readDocumentSettings(source), spacing = normalizeDocumentSpacing(result?.spacing);
  const fields = (result?.title && !settings.title ? 'title: ' + JSON.stringify(result.title) + '\n' : '') +
    (result?.subtitle && !settings.subtitle ? 'subtitle: ' + JSON.stringify(result.subtitle) + '\n' : '') +
    (language && !settings.lang ? 'lang: ' + language + '\n' : '') +
    (result?.mainfont && !settings.mainfont ? (FONT_STACKS[result.mainfont.toLowerCase()]?.name ? 'rapier-mainfont: ' : 'mainfont: ') + result.mainfont + '\n' : '') +
    (result?.papersize && !settings.papersize ? 'papersize: ' + result.papersize + '\n' : '') +
    (result?.geometry && !settings.geometry ? 'geometry: ' + result.geometry + '\n' : '') +
    (result?.fontsize && !settings.fontsize ? 'fontsize: ' + result.fontsize + '\n' : '') +
    (result?.linestretch && !settings.linestretch ? 'linestretch: ' + result.linestretch + '\n' : '') +
    (spacing && !settings.spacing ? 'spacing: ' + JSON.stringify(spacing) + '\n' : '');
  if (fields && typeof source === 'string') {
    const frame = frontMatterFrame(source);
    source = frame.closing ? source.slice(0, frame.closing.start) + fields + source.slice(frame.closing.start) : '---\n' + fields + '---\n\n' + source;
  }
  if (typeof result?.base === 'string' && typeof source === 'string') source = mergeDocxBase(source, result.base);
  const review = result?.comments;
  if (!review?.threads.length) return finishFonts(source);
  if (typeof source !== 'string' || typeof convertHtml !== 'function') throw new TypeError('docx_comments_writer_required');
  const events = [], ranges = new Map();
  for (const thread of review.threads) {
    const range = {};
    if (thread.document) { ranges.set(thread, range); continue; }
    for (const [edge, suffix] of [['start','S'], ['end','E']]) {
      const token = review.marker + thread.wordId + suffix + review.marker;
      let at = source.indexOf(token), count = 0;
      while (at !== -1) { events.push({at, token, range, edge}); count++; at = source.indexOf(token, at + token.length); }
      if (count !== 1) range.invalid = true;
    }
    ranges.set(thread, range);
  }
  events.sort((a, b) => a.at - b.at);
  let body = '', cursor = 0;
  for (const event of events) {
    if (event.at < cursor) return fail('DOCX comment boundaries overlap.', 'docx_comments_invalid');
    body += source.slice(cursor, event.at); event.range[event.edge] = body.length; cursor = event.at + event.token.length;
  }
  body += source.slice(cursor);
  const wordAt = at => {
    const from = body.lastIndexOf('\n', at - 1) + 1, before = body.slice(from, at), after = body.slice(at).split(/[\n<]/, 1)[0];
    const left = /[\p{L}\p{N}]*$/u.exec(before)[0].length, right = /^[\p{L}\p{N}]*/u.exec(after)[0].length;
    if (left + right) return {start: at - left, end: at + right};
    const near = /([\p{L}\p{N}]+)[^\p{L}\p{N}<>]*$/u.exec(before), next = /^[^\p{L}\p{N}]*?([\p{L}\p{N}]+)/u.exec(after);
    if (near && !/\]\([^)\s]*$/.test(before.slice(0, near.index))) return {start: from + near.index, end: from + near.index + near[1].length};
    return next ? {start: at + next[0].length - next[1].length, end: at + next[0].length} : null;
  };
  const attached = [];
  for (const thread of review.threads) {
    const range = ranges.get(thread);
    if (!range.invalid && range.start === range.end && range.start !== undefined) Object.assign(range, wordAt(range.start));
    const messages = thread.messages.map(({html, ...message}) => ({...message, text: convertHtml(html).trim()}));
    const placed = !thread.document && !range.invalid && range.end > range.start;
    attached.push({id: thread.id, resolved: thread.resolved, messages, anchor: commentAnchor(placed ? 'text' : 'document', placed ? range.start : undefined, placed ? range.end : undefined, body, parseComments(body))});
  }
  const parsed = parseComments(body), splice = writeComments(body, [...commentThreads(body, parsed), ...attached], parsed);
  return finishFonts(body.slice(0, splice.pos) + splice.inserted + body.slice(splice.pos + splice.removed.length));
}

const WORD_SIDECAR = '\n\n' + WORD_SIDECAR_OPEN;
const DOTS = {'svg+xml': 'PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIxIiBoZWlnaHQ9IjEiLz4=',
  png: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='};
const unpictured = source => source.replace(/(\]\(<?|\]:[ \t]*<?|\bsrc=")data:image\/([\w.+-]+);base64,[A-Za-z0-9+/]+={0,2}/g,
  (_, before, kind) => before + (kind === 'svg+xml' ? 'data:image/svg+xml;base64,' + DOTS['svg+xml'] : 'data:image/png;base64,' + DOTS.png));
let hostXmlParser = null;
export const useXmlParser = Parser => { hostXmlParser = Parser; };
const xmlParser = () => new (typeof DOMParser === 'function' ? DOMParser : hostXmlParser)();
const wordXml = node => node ? '<' + node.nodeName + Array.from(node.attributes || [], a => ' ' + a.name + '="' + escape(a.value) + '"').join('') + '>' +
  Array.from(node.childNodes || [], n => n.nodeType === 1 ? wordXml(n) : n.nodeType === 3 ? escape(n.nodeValue ?? n.textContent) : '').join('') + '</' + node.nodeName + '>' : '';
function ffInfoOf(ff) {
  if (!ff) return null;
  const cb = child(ff, 'w', 'checkBox');
  if (cb) {
    const chk = child(cb, 'w', 'checked') || child(cb, 'w', 'default');
    const checked = chk ? !['0', 'false', 'off'].includes(val(chk)) : false;
    return {sub: 'cb', checked, text: checked ? '\u2612' : '\u2610'};
  }
  const dd = child(ff, 'w', 'ddList');
  if (dd) {
    const entries = children(dd, 'w', 'listEntry').map(e => val(e) ?? '');
    const res = child(dd, 'w', 'result') || child(dd, 'w', 'default');
    const idx = whole(val(res), 0, 0, Math.max(0, entries.length - 1));
    return {sub: 'dd', entries, text: entries[idx] ?? entries[0] ?? ''};
  }
  const ti = child(ff, 'w', 'textInput');
  return {sub: 'ti', text: val(child(ti, 'w', 'default')) ?? ''};
}
function sdtCheckboxGlyph(sdtNode) {
  const cb = child(child(sdtNode, 'w', 'sdtPr'), 'w14', 'checkbox');
  if (!cb) return null;
  const chkNode = child(cb, 'w14', 'checked');
  const raw = attr(chkNode, 'w14', 'val') ?? attr(chkNode, 'w', 'val') ?? chkNode?.getAttribute('w14:val') ?? chkNode?.getAttribute('val');
  return ['1', 'true', 'on'].includes(raw) ? '\u2612' : '\u2610';
}
function wordNodeText(node, state) {
  if (is(node, 'w') && ['pPr','rPr','del','moveFrom','instrText','delInstrText'].includes(node.localName)) return '';
  if (is(node, 'w', 'sdt')) {
    const glyph = sdtCheckboxGlyph(node);
    if (glyph !== null) return glyph;
  }
  if (is(node, 'w', 'fldChar')) {
    const ft = attr(node, 'w', 'fldCharType');
    if (ft === 'begin') {
      const info = ffInfoOf(child(node, 'w', 'ffData'));
      if (state) state.stack.push({inInst: true, emitted: 0, info});
      return info?.sub === 'cb' ? info.text : '';
    }
    if (ft === 'separate') {
      const top = state?.stack.at(-1);
      if (top) top.inInst = false;
      return '';
    }
    if (ft === 'end') {
      const top = state?.stack.pop();
      if (top?.info && top.info.sub !== 'cb' && !top.emitted) return top.info.text || '';
      return '';
    }
    return '';
  }
  if (is(node, 'w', 't') || is(node, 'w', 'delText')) {
    if (state?.stack.some(f => f.inInst || f.info?.sub === 'cb')) return '';
    const v = wordLetters(node);
    if (state) for (const f of state.stack) if (!f.inInst) f.emitted++;
    return v;
  }
  if (is(node, 'w', 'sym')) return shownSign(node) || '•';
  if (is(node, 'w', 'tab')) return state?.stack.some(f => f.inInst || f.info?.sub === 'cb') ? '' : '\t';
  if (is(node, 'mc', 'AlternateContent')) {
    const br = activeMcBranch(node);
    return br ? wordNodeText(br, state) : '';
  }
  if (is(node, 'w', 'br') || is(node, 'w', 'cr')) return '\n';
  if (is(node, 'w') && ['drawing','pict','object','footnoteReference','endnoteReference'].includes(node.localName) || is(node, 'm', 'oMath')) return '\uFFFC';
  return Array.from(node.children || [], c => wordNodeText(c, state)).join('');
}
const wordLetters = node => {
  const text = (node.textContent || '').replace(/[\r\n]+/g, ' '), fonts = child(child(node.parentNode, 'w', 'rPr'), 'w', 'rFonts');
  return fonts || /[\uf000-\uf0ff]/.test(text) ? plainWord(text, attr(fonts, 'w', 'ascii') || '', attr(fonts, 'w', 'hAnsi') || '', (code, font) => signOf(code, font) || String.fromCharCode(code)) : text;
};
const shownSign = node => {
  const code = parseInt(attr(node, 'w', 'char'), 16), font = attr(node, 'w', 'font');
  return code >= 0xf000 && code <= 0xf0ff || symbolFont(font) ? signOf(code, font) : code >= 0x100 && (code < 0xd800 || code > 0xf8ff) && code < 0xfffe ? String.fromCharCode(code) : '';
};
function wordText(node) {
  return wordNodeText(node, is(node, 'w', 'p') ? {stack: []} : null);
}
function wordParagraph(node) {
  const runs = [], state = {stack: []}; let text = '';
  const properties = node => {
    if (!node) return '';
    const copy = node.cloneNode(true);
    for (const part of Array.from(descendants(copy))) if (is(part, 'w') && (['sectPr','pPrChange','rPrChange','ins','del','moveFrom','moveTo'].includes(part.localName) ||
        part.localName === 'rFonts' && symbolFont(attr(part, 'w', 'ascii')))) part.remove();
    return wordXml(copy);
  };
  const walk = parent => {
    for (const n of parent.children) {
      if (is(n, 'w') && ['del','moveFrom','pPr','txbxContent'].includes(n.localName) || is(n, 'v', 'textbox')) continue;
      if (is(n, 'mc', 'AlternateContent')) {
        const br = activeMcBranch(n);
        if (br) walk(br);
        continue;
      }
      if (is(n, 'w', 'sdt') && sdtCheckboxGlyph(n) !== null) {
        const value = sdtCheckboxGlyph(n), firstR = descendants(n, 'w', 'r').next().value;
        runs.push({from: text.length, to: text.length + value.length, pr: properties(child(firstR, 'w', 'rPr'))});
        text += value;
        continue;
      }
      if (is(n, 'w', 'r')) {
        const value = wordNodeText(n, state);
        runs.push({from: text.length, to: text.length + value.length, pr: properties(child(n, 'w', 'rPr'))});
        text += value;
      } else walk(n);
    }
  };
  walk(node);
  return {text, pr: properties(child(node, 'w', 'pPr')), runs};
}
function wordPart(source, kind) {
  if (typeof source !== 'string' || source.length > DOCX_LIMITS.xmlBytes || /<!\s*(?:DOCTYPE|ENTITY)\b/i.test(source))
    return fail('The carried Word template contains invalid XML.', 'docx_template_invalid');
  const xml = xmlParser().parseFromString(source, 'application/xml'), root = xml.documentElement;
  if (!is(root, kind === 'theme' ? 'a' : 'w', kind)) return fail('The carried Word template has an invalid part.', 'docx_template_invalid');
  let count = 0;
  const walk = (node, depth) => {
    if (++count > DOCX_LIMITS.elements || depth > DOCX_LIMITS.depth || node.localName === 'parsererror' ||
        !['w','a','w14','w15','w16cid','w16cex','mc','thm15'].flatMap(key => NS[key]).includes(node.namespaceURI) ||
        /^(?:object|OLEObject|altChunk|pict|drawing|hyperlink|subDoc|attachedTemplate|control|fldSimple|fldChar|instrText|delInstrText)$/.test(node.localName) ||
        Array.from(node.attributes).some(a => NS.r.includes(a.namespaceURI) || /^(?:href|src)$/i.test(a.localName)))
      return fail('The carried Word template contains active or unsupported content.', 'docx_template_invalid');
    for (const n of node.children) walk(n, depth + 1);
  };
  walk(root, 1); return root;
}
const TABLE_ORDER = {tblPr: 'tblStyle tblpPr tblOverlap bidiVisual tblStyleRowBandSize tblStyleColBandSize tblW jc tblCellSpacing tblInd tblBorders shd tblLayout tblCellMar tblLook tblCaption tblDescription',
  tblPrEx: 'tblW jc tblCellSpacing tblInd tblBorders shd tblLayout tblCellMar tblLook',
  trPr: 'ins del', tcPr: 'cnfStyle tcW gridSpan hMerge vMerge tcBorders shd noWrap tcMar textDirection tcFitText vAlign hideMark cellIns cellDel cellMerge'};
const isRevision = node => is(node, 'w') && ['ins','del','moveTo','moveFrom'].includes(node.localName);
const goneRow = row => !!child(child(row, 'w', 'trPr'), 'w', 'del');
const inGoneRow = node => { for (let up = node.parentNode; up; up = up.parentNode) if (is(up, 'w', 'tr') && goneRow(up)) return true; return false; };
const CHANGE_MARKS = ['ins','del','cellIns','cellDel','cellMerge'];
function wholePart(node) {
  const copy = node.cloneNode(true);
  for (const part of [...descendants(copy)]) {
    if (!part.parentNode) continue;
    if (/^(?:hyperlink|fldSimple|smartTag|customXml|sdtContent|sdt)$/.test(part.localName)) part.replaceWith(...part.children);
    else if (!is(part, 'w') || /Change$|Range(?:Start|End)$|^(?:sdtPr|sdtEndPr|smartTagPr|customXmlPr|drawing|pict|object|control|fldChar|instrText|delInstrText|bookmarkStart|bookmarkEnd|commentReference|footnoteReference|endnoteReference|proofErr|sectPr|subDoc)$/.test(part.localName)) part.remove();
  }
  for (const part of [copy, ...descendants(copy)]) for (const row of Array.from(part.attributes))
    if (!row.name.startsWith('w:') && !row.name.startsWith('xmlns') && row.name !== 'xml:space' || /^w:rsid/.test(row.name) || row.name === 'w:id' && (isRevision(part) || CHANGE_MARKS.includes(part.localName))) part.removeAttribute(row.name);
  return wordXml(copy);
}
const wholeNode = (xml, kind) => undeclared(wordPart(xml.includes('xmlns:w=') ? xml : xml.replace('<w:' + kind, '<w:' + kind + ' xmlns:w="' + NS.w[0] + '"'), kind));
function numberMarks(xml) {
  let next = Math.max(0, ...Array.from(xml.matchAll(/ w:id="(\d{1,9})"/g), match => Number(match[1])));
  return xml.replace(/<w:(?:ins|del|moveTo|moveFrom|cellIns|cellDel|cellMerge)\b(?![^>]*\bw:id=)/g, tag => tag + ' w:id="' + ++next + '"');
}
const ownTable = node => { for (let at = node.parentNode; at; at = at.parentNode) if (is(at, 'w', 'tbl')) return at; return null; };
const through = (node, name) => Array.from(node?.children || []).flatMap(part => is(part, 'w', name) ? [part] : is(part, 'w', 'sdt') ? through(child(part, 'w', 'sdtContent'), name) : is(part, 'w', 'customXml') ? through(part, name) : []);
const rowsOf = table => through(table, 'tr'), cellsOf = row => through(row, 'tc');
function wordTableLooks(body, paragraphs) {
  const looks = [], known = new Map(), frames = [], seats = [], gone = [], index = new Map();
  const keep = (node, kind) => {
    if (!node) return 0;
    const copy = node.cloneNode(true);
    for (const part of [...descendants(copy)]) if (!is(part, 'w') || /Change$|^cnfStyle$/.test(part.localName)) part.remove();
    for (const part of [copy, ...descendants(copy)]) for (const row of Array.from(part.attributes)) if (CHANGE_MARKS.includes(part.localName) && row.name === 'w:id' || !row.name.startsWith('w:') && !row.name.startsWith('xmlns')) part.removeAttribute(row.name);
    const xml = Array.from(copy.children, wordXml).join(''), key = kind + xml;
    if (!known.has(key)) { looks.push([kind, xml]); known.set(key, looks.length); }
    return known.get(key);
  };
  for (const table of activeDescendants(body, 'w', 'tbl')) {
    const cols = children(child(table, 'w', 'tblGrid'), 'w', 'gridCol').map(col => whole(attr(col, 'w', 'w'), 0, 0, 3168000));
    if (cols.length > DOCX_LIMITS.tableColumns) continue;
    const liveRows = rowsOf(table).filter(row => !goneRow(row)), goneRows = [];
    if (!liveRows.length) {
      const order = [...descendants(body, 'w')], here = order.indexOf(table), at = paragraphs.findIndex(node => !inGoneRow(node) && order.indexOf(node) > here);
      if (rowsOf(table).length) gone.push([at, wholePart(table)]);
      continue;
    }
    index.set(table, frames.length);
    for (const [at, row] of rowsOf(table).entries()) if (goneRow(row)) goneRows.push([rowsOf(table).slice(0, at).filter(row => !goneRow(row)).length, wholePart(row)]);
    const ex = liveRows.map(row => keep(child(row, 'w', 'tblPrEx'), 'tblPrEx'));
    frames.push({cols, look: keep(child(table, 'w', 'tblPr'), 'tblPr'), ...(ex.some(Boolean) ? {ex} : {}), ...(goneRows.length ? {gone: goneRows} : {}),
      rows: liveRows.map(row => [keep(child(row, 'w', 'trPr'), 'trPr'), ...cellsOf(row).map(cell => keep(child(cell, 'w', 'tcPr'), 'tcPr'))])});
  }
  if (!frames.length && !gone.length) return null;
  for (const [at, node] of paragraphs.entries()) {
    const table = ownTable(node);
    if (table && index.has(table)) {
      let row = node.parentNode; while (row && !is(row, 'w', 'tr')) row = row.parentNode;
      const place = rowsOf(table).filter(row => !goneRow(row)).indexOf(row);
      if (place >= 0) seats.push([at, index.get(table), place]);
    }
  }
  return {looks, frames, seats, ...(gone.length ? {gone} : {})};
}
function admitTableLooks(tables) {
  const bad = () => fail('Invalid Word table look.', 'docx_template_invalid'), count = (value, max) => Number.isSafeInteger(value) && value >= 0 && value < max;
  if (!tables || ![tables.looks, tables.frames, tables.seats].every(Array.isArray) || tables.frames.length > DOCX_LIMITS.paragraphs || tables.looks.length > DOCX_LIMITS.elements || tables.seats.length > DOCX_LIMITS.paragraphs) return bad();
  for (const look of tables.looks) {
    if (!Array.isArray(look) || !Object.hasOwn(TABLE_ORDER, look[0]) || typeof look[1] !== 'string') return bad();
    wordPart('<w:' + look[0] + ' xmlns:w="' + NS.w[0] + '">' + look[1] + '</w:' + look[0] + '>', look[0]);
  }
  const whole = (rows, kind) => { if (rows !== undefined && (!Array.isArray(rows) || rows.some(row => !Array.isArray(row) || !Number.isSafeInteger(row[0]) || typeof row[1] !== 'string' || !wholeNode(row[1], kind)))) bad(); };
  whole(tables.gone, 'tbl'); for (const frame of tables.frames) whole(frame?.gone, 'tr');
  let cells = 0;
  for (const frame of tables.frames) if (!frame || !Array.isArray(frame.cols) || frame.cols.length > DOCX_LIMITS.tableColumns || frame.cols.some(width => !count(width, 3168001)) || !count(frame.look, tables.looks.length + 1) ||
    !Array.isArray(frame.rows) || frame.rows.some(row => !Array.isArray(row) || (cells += row.length) > DOCX_LIMITS.elements || row.some(look => !count(look, tables.looks.length + 1))) ||
    frame.ex !== undefined && (!Array.isArray(frame.ex) || frame.ex.length !== frame.rows.length || frame.ex.some(look => !count(look, tables.looks.length + 1)))) return bad();
  for (const seat of tables.seats) if (!Array.isArray(seat) || !count(seat[0], Infinity) || !count(seat[1], tables.frames.length) || !count(seat[2], tables.frames[seat[1]]?.rows.length ?? 0)) return bad();
}
const FORM_NS = ['w', 'w14', 'w15'].map(name => [name, NS[name][0]]), FORM_DECL = FORM_NS.map(([name, uri]) => ' xmlns:' + name + '="' + uri + '"').join('');
function declareWord(root, pairs) {
  for (const [name, uri] of [...pairs, ['mc', NS.mc[0]]]) if (!root.hasAttribute('xmlns:' + name)) root.setAttribute('xmlns:' + name, uri);
  const skipped = pairs.map(([name]) => name).filter(name => /^(?:w1\d\w*|wp14)$/.test(name));
  root.setAttribute('mc:Ignorable', [...new Set([...(root.getAttribute('mc:Ignorable') || '').split(/\s+/).filter(Boolean), ...skipped])].join(' '));
}
function cleanFormPart(node, clearAttrs = []) {
  if (!node) return '';
  const copy = node.cloneNode(true);
  for (const sub of [...descendants(copy)]) {
    if (/Change$|^(?:entryMacro|exitMacro|ins|del|object|OLEObject|control|pict|drawing)$/.test(sub.localName) || !FORM_NS.some(([name, uri]) => sub.nodeName.startsWith(name + ':') && sub.namespaceURI === uri)) sub.remove();
  }
  for (const sub of [copy, ...descendants(copy)]) {
    for (const a of [...(sub.attributes || [])]) {
      if (!FORM_NS.some(([name]) => a.name.startsWith(name + ':')) || /^(?:href|src)$/i.test(a.localName) || clearAttrs.includes(a.localName)) sub.removeAttribute(a.name);
    }
  }
  return Array.from(copy.children, wordXml).join('');
}
function isInternalSdt(node) {
  const pr = child(node, 'w', 'sdtPr');
  if (!pr) return false;
  const tagVal = val(child(pr, 'w', 'tag')) || '', aliasVal = val(child(pr, 'w', 'alias')) || '';
  return /^(?:rapier:|rapier-)/.test(tagVal) || /^(?:rapier:|rapier-)/.test(aliasVal);
}
const KEPT_FIELD = /^\s*(?:REF|PAGEREF|NOTEREF|SEQ|STYLEREF|PAGE|NUMPAGES|SECTION|SECTIONPAGES|DATE|TIME|CREATEDATE|SAVEDATE|PRINTDATE|TITLE|SUBJECT|AUTHOR|FILENAME|NUMWORDS)\b[^\r\n]{0,1000}$/i;
const CROSS_REFERENCE = /^\s*(?:REF|PAGEREF|NOTEREF)\s+"?([^\s"\\]{1,255})/i;
function wordFieldsOf(body, paragraphs) {
  const fields = [], marks = new Map(), pIndex = new Map(paragraphs.map((p, i) => [p, i]));
  const blockWalk = parent => {
    for (const node of parent?.children || []) {
      if (is(node, 'mc', 'AlternateContent')) {
        const ch = chooseAlternate(node);
        if (ch) blockWalk(ch);
        continue;
      }
      if (is(node, 'w', 'sdt') && !isInternalSdt(node)) {
        const content = child(node, 'w', 'sdtContent');
        const directBlock = Array.from(content?.children || []).some(c => is(c, 'w', 'p') || is(c, 'w', 'tbl') || is(c, 'w', 'tr') || is(c, 'w', 'tc') || is(c, 'w', 'sdt'));
        if (directBlock) {
          let lo = Infinity, hi = -1;
          for (const d of descendants(content, 'w', 'p')) if (pIndex.has(d)) { const idx = pIndex.get(d); if (idx < lo) lo = idx; if (idx > hi) hi = idx; }
          if (hi >= lo) fields.push({kind: 'sdtBlock', pFrom: lo, pTo: hi, pr: cleanFormPart(child(node, 'w', 'sdtPr'), ['lastValue', 'fullDate'])});
          if (content) blockWalk(content);
          continue;
        }
      }
      if (!is(node, 'w', 'p')) blockWalk(node);
      else for (const tx of descendants(node, 'w', 'txbxContent')) blockWalk(tx);
    }
  };
  blockWalk(body);

  paragraphs.forEach((p, pIdx) => {
    let pos = 0, openBkm = null;
    const state = {stack: []}, ffRecords = [];
    const inlineWalk = parent => {
      for (const node of parent?.children || []) {
        if (is(node, 'w') && ['pPr','rPr','del','moveFrom','txbxContent'].includes(node.localName) || is(node, 'v', 'textbox')) continue;
        if (is(node, 'mc', 'AlternateContent')) {
          const ch = activeMcBranch(node);
          if (ch) inlineWalk(ch);
          continue;
        }
        if (is(node, 'w', 'bookmarkStart')) { openBkm = attr(node, 'w', 'name') || null; if (openBkm) marks.set(attr(node, 'w', 'id'), {name: openBkm, p: pIdx, from: pos}); continue; }
        if (is(node, 'w', 'bookmarkEnd')) { openBkm = null; const mark = marks.get(attr(node, 'w', 'id')); if (mark?.p === pIdx) mark.to = pos; continue; }
        if (is(node, 'w', 'fldSimple')) {
          const from = pos, instr = attr(node, 'w', 'instr') || ''; inlineWalk(node);
          if (KEPT_FIELD.test(instr) && pos > from) fields.push({kind: 'fld', p: pIdx, from, to: pos, instr});
          continue;
        }
        if (is(node, 'w', 'sdt') && !isInternalSdt(node)) {
          const pr = child(node, 'w', 'sdtPr'), cb = child(pr, 'w14', 'checkbox');
          const from = pos;
          const textVal = cb ? sdtCheckboxGlyph(node) : wordNodeText(node, state);
          pos += textVal.length;
          fields.push({kind: 'sdt', p: pIdx, from, to: pos, pr: cleanFormPart(pr, ['lastValue', 'fullDate']), ...(cb ? {cb: true} : {})});
          continue;
        }
        if (is(node, 'w', 'r')) {
          for (const part of node.children) {
            if (is(part, 'w', 'rPr')) continue;
            if (is(part, 'w', 'fldChar')) {
              const ft = attr(part, 'w', 'fldCharType');
              if (ft === 'begin') {
                const ff = child(part, 'w', 'ffData'), info = ffInfoOf(ff);
                const startAt = pos;
                const chunk = wordNodeText(part, state);
                pos += chunk.length;
                if (ff && info) {
                  const fname = val(child(ff, 'w', 'name')) || '';
                  ffRecords.push({ff: true, sub: info.sub, from: startAt, xml: cleanFormPart(ff), bkm: fname || openBkm || ''});
                } else { if (ffRecords.length) ffRecords.at(-1).holds = true; ffRecords.push({ff: false, instr: '', from: startAt}); }
              } else if (ft === 'separate') {
                wordNodeText(part, state);
                const top = ffRecords.at(-1);
                if (top && top.sub !== 'cb') top.from = pos;
              } else if (ft === 'end') {
                const chunk = wordNodeText(part, state);
                pos += chunk.length;
                const top = ffRecords.pop();
                if (top?.ff) {
                  fields.push({kind: 'ff', sub: top.sub, p: pIdx, from: top.from, to: pos, xml: top.xml, ...(top.bkm ? {bkm: top.bkm} : {})});
                } else if (top && !top.holds && KEPT_FIELD.test(top.instr) && pos > top.from) fields.push({kind: 'fld', p: pIdx, from: top.from, to: pos, instr: top.instr});
              }
            } else {
              if (is(part, 'w', 'br') && attr(part, 'w', 'type') === 'column') fields.push({kind: 'column', p: pIdx, from: pos, to: pos});
              if (is(part, 'w', 'instrText') && ffRecords.at(-1)?.ff === false) ffRecords.at(-1).instr += part.textContent;
              pos += wordNodeText(part, state).length;
            }
          }
          continue;
        }
        inlineWalk(node);
      }
    };
    inlineWalk(p);
  });
  const spoken = new Set(fields.flatMap(field => CROSS_REFERENCE.exec(field.instr || '')?.[1] || []));
  for (const {name, p, from, to} of marks.values()) if (to !== undefined && spoken.has(name)) fields.push({kind: 'mark', p, from, to, name});
  return fields.length ? fields : null;
}
const CONTENTS_FIELD = /^\s*TOC\b[^\r\n]{0,1000}$/i;
function titleBeforePage(separate) {
  let text = '', depth = 0;
  for (let at = separate.parentNode; at; at = at.nextElementSibling) for (const part of descendants(at)) {
    if (part === separate) { text = ''; continue; }
    const type = is(part, 'w', 'fldChar') && attr(part, 'w', 'fldCharType');
    if (type === 'begin') depth++;
    if (type === 'end' && !depth--) return Math.max(0, text.lastIndexOf('\t'));
    if (is(part, 'w', 't') || is(part, 'w', 'tab')) text += wordNodeText(part);
  }
  return 0;
}
function wordContentsOf(paragraphs, rows, levelOf) {
  const found = [], open = [];
  for (const [at, node] of paragraphs.entries()) {
    const row = rows[at], drops = !!levelOf(node), page = []; let pos = 0, shown = '';
    const isPage = field => /^\s*PAGEREF\s/i.test(field.instr), walk = parent => {
      for (const part of parent.children) {
        if (is(part, 'w') && ['del','moveFrom','pPr','rPr','txbxContent'].includes(part.localName) || is(part, 'v', 'textbox')) continue;
        if (is(part, 'w', 'fldChar')) {
          const type = attr(part, 'w', 'fldCharType'), top = open.at(-1);
          if (type === 'begin') open.push({instr: '', at, from: pos});
          else if (type === 'separate' && top) { top.shows = true; const title = drops && isPage(top) ? titleBeforePage(part) : 0; top.from = pos + title + (title ? 1 : 0); }
          else if (type === 'end' && top) {
            open.pop();
            if (CONTENTS_FIELD.test(top.instr)) found.push({from: top.at, to: at, instr: top.instr});
            else if (drops && isPage(top)) page.push(top.from, pos);
          }
        } else if (is(part, 'w', 'instrText')) { if (open.length) open.at(-1).instr += part.textContent; }
        else if (is(part, 'w', 't') || is(part, 'w', 'tab')) {
          const text = wordNodeText(part), tab = text === '\t', page = drops && open.find(field => field.shows && isPage(field));
          const words = page ? text.slice(0, Math.max(0, page.from - 1 - pos)) : tab && drops && child(child(parent, 'w', 'rPr'), 'w', 'webHidden') ? '' : text;
          pos += text.length; shown += words.replace(/\t/g, ' ');
        } else if (is(part, 'mc', 'AlternateContent')) { const branch = activeMcBranch(part); if (branch) walk(branch); }
        else if (part.children.length) walk(part);
        else { const text = wordNodeText(part); pos += text.length; shown += text; }
      }
    };
    walk(node);
    if (page.length === 2 && page[1] <= row.text.length) { row.page = page; row.shown = shown; }
  }
  return found.length ? found : null;
}
function admitWordContents(contents, paragraphs) {
  if (!Array.isArray(contents) || contents.length > 1000 || contents.some(row => !row || ![row.from, row.to].every(Number.isSafeInteger) || row.from < 0 || row.to < row.from || typeof row.instr !== 'string' || !CONTENTS_FIELD.test(row.instr)) ||
      paragraphs.some(row => row.page !== undefined && (!Array.isArray(row.page) || row.page.length !== 2 || !row.page.every(Number.isSafeInteger) || row.page[0] < 0 || row.page[1] < row.page[0] || typeof row.shown !== 'string')))
    return fail('Invalid Word contents list.', 'docx_template_invalid');
}
function restoreWordContents(documentXml, house) {
  const root = nativeWordDocument(documentXml), now = wordParagraphs(root), places = new Map([...wordMatches(house.paragraphs, now)].map(([at, prior]) => [prior, now[at]]));
  const put = (parent, nodes, next = null) => { for (const node of nodes) next ? parent.insertBefore(node, next) : parent.appendChild(node); };
  const runs = xml => Array.from(wordParagraphNode(xml).children), field = (instr, pr, inner = '') => ['begin', 'separate', 'end'].map(type => (type === 'end' ? inner : '') +
    '<w:r>' + pr + '<w:fldChar w:fldCharType="' + type + '"/></w:r>' + (type === 'begin' ? '<w:r>' + pr + '<w:instrText xml:space="preserve">' + escape(instr) + '</w:instrText></w:r>' : '')).join('');
  for (const {from, to, instr} of house.contents) {
    const lines = [];
    for (let at = from; at <= to; at++) {
      const node = places.get(at), row = house.paragraphs[at];
      if (!node) continue;
      lines.push(node);
      if (!row.page) continue;
      const link = child(node, 'w', 'hyperlink'), anchor = attr(link, 'w', 'anchor'), [start, end] = row.page, digits = row.text.slice(start, end);
      const look = at => row.runs.find(run => run.from <= at && at < run.to)?.pr || '';
      if (row.text[start - 1] === '\t') put(link || node, runs('<w:r>' + look(start - 1) + '<w:tab/></w:r>'));
      const shown = '<w:r>' + look(start) + tXml(digits).replace(/^<w:r>/, '');
      put(link || node, runs(anchor ? field(' PAGEREF ' + anchor + ' \\h ', look(start), shown) : shown));
    }
    if (!lines.length || lines.some(node => node.parentNode !== lines[0].parentNode)) continue;
    const [begin, code, separate, end] = runs(field(instr, '')), first = child(lines[0], 'w', 'pPr');
    put(lines[0], [begin, code, separate], first ? first.nextElementSibling : lines[0].firstElementChild);
    put(lines.at(-1), [end]);
  }
  return wordXml(root);
}
function admitWordFields(fields) {
  const bad = () => fail('Invalid Word form field record.', 'docx_template_invalid');
  if (!Array.isArray(fields) || fields.length > DOCX_LIMITS.elements) return bad();
  for (const fld of fields) {
    if (!fld || typeof fld !== 'object') return bad();
    if (fld.kind === 'sdtBlock') {
      if (!Number.isSafeInteger(fld.pFrom) || !Number.isSafeInteger(fld.pTo) || fld.pFrom < 0 || fld.pTo < fld.pFrom || typeof fld.pr !== 'string') return bad();
      wordPart('<w:sdtPr' + FORM_DECL + '>' + fld.pr + '</w:sdtPr>', 'sdtPr');
    } else if (fld.kind === 'sdt') {
      if (!Number.isSafeInteger(fld.p) || fld.p < 0 || !Number.isSafeInteger(fld.from) || !Number.isSafeInteger(fld.to) || fld.from < 0 || fld.to < fld.from || typeof fld.pr !== 'string') return bad();
      wordPart('<w:sdtPr' + FORM_DECL + '>' + fld.pr + '</w:sdtPr>', 'sdtPr');
    } else if (fld.kind === 'ff') {
      if (!['cb', 'dd', 'ti'].includes(fld.sub) || !Number.isSafeInteger(fld.p) || fld.p < 0 || !Number.isSafeInteger(fld.from) || !Number.isSafeInteger(fld.to) || fld.from < 0 || fld.to < fld.from || typeof fld.xml !== 'string') return bad();
      if (fld.bkm !== undefined && (typeof fld.bkm !== 'string' || fld.bkm.length > 255)) return bad();
      wordPart('<w:ffData' + FORM_DECL + '>' + fld.xml + '</w:ffData>', 'ffData');
    } else if (['fld', 'mark', 'column'].includes(fld.kind)) {
      if (![fld.p, fld.from, fld.to].every(Number.isSafeInteger) || fld.p < 0 || fld.from < 0 || fld.to < fld.from ||
        (fld.kind === 'fld' ? typeof fld.instr !== 'string' || !KEPT_FIELD.test(fld.instr) : fld.kind === 'mark' && (typeof fld.name !== 'string' || !fld.name || fld.name.length > 255))) return bad();
    } else return bad();
  }
}
function splitParagraphRunsAt(p, targetOffset) {
  let pos = 0;
  for (const node of [...p.children]) {
    if (is(node, 'w') && ['pPr','del','moveFrom'].includes(node.localName)) continue;
    if (pos === targetOffset) return node;
    const len = wordText(node).length;
    if (targetOffset > pos && targetOffset < pos + len && is(node, 'w', 'r')) {
      const rPr = child(node, 'w', 'rPr');
      const leftRun = xmlParser().parseFromString('<w:r xmlns:w="' + NS.w[0] + '"/>', 'application/xml').documentElement;
      leftRun.removeAttribute('xmlns:w');
      const rightRun = leftRun.cloneNode(false);
      if (rPr) { leftRun.appendChild(rPr.cloneNode(true)); rightRun.appendChild(rPr.cloneNode(true)); }
      let cur = pos;
      for (const part of [...node.children]) {
        if (is(part, 'w', 'rPr')) continue;
        const pLen = wordText(part).length;
        if (cur + pLen <= targetOffset) {
          leftRun.appendChild(part.cloneNode(true));
        } else if (cur >= targetOffset) {
          rightRun.appendChild(part.cloneNode(true));
        } else if (is(part, 'w', 't')) {
          const cut = targetOffset - cur, txt = part.textContent || '';
          const t1 = part.cloneNode(false); t1.textContent = txt.slice(0, cut); t1.setAttribute('xml:space', 'preserve');
          const t2 = part.cloneNode(false); t2.textContent = txt.slice(cut); t2.setAttribute('xml:space', 'preserve');
          leftRun.appendChild(t1); rightRun.appendChild(t2);
        } else {
          rightRun.appendChild(part.cloneNode(true));
        }
        cur += pLen;
      }
      p.insertBefore(leftRun, node);
      p.insertBefore(rightRun, node);
      node.remove();
      return rightRun;
    }
    pos += len;
  }
  return null;
}
function restoreWordFields(documentXml, house) {
  if (!house?.fields?.length) return documentXml;
  const parsed = xmlParser().parseFromString(documentXml, 'application/xml'), root = parsed.documentElement;
  declareWord(root, FORM_NS);
  const paras = wordParagraphs(root);
  const matches = wordMatches(house.paragraphs, paras);
  const origToCurr = new Map();
  for (const [currIdx, origIdx] of matches) if (!origToCurr.has(origIdx)) origToCurr.set(origIdx, currIdx);

  const makeFrag = xml => {
    const wrap = xmlParser().parseFromString('<w:p' + FORM_DECL + '>' + xml + '</w:p>', 'application/xml').documentElement;
    return [...wrap.children].map(el => { for (const [name] of FORM_NS) el.removeAttribute('xmlns:' + name); return el; });
  };
  let nextBkmId = 9000;
  for (const bm of descendants(root, 'w', 'bookmarkStart')) {
    const n = Number(attr(bm, 'w', 'id'));
    if (Number.isFinite(n) && n >= nextBkmId) nextBkmId = n + 1;
  }

  const byPara = new Map(), blockFields = [];
  for (const fld of house.fields) {
    if (fld.kind === 'sdtBlock') { blockFields.push(fld); continue; }
    const cIdx = origToCurr.get(fld.p);
    if (cIdx === undefined) continue;
    if (!byPara.has(cIdx)) byPara.set(cIdx, []);
    byPara.get(cIdx).push(fld);
  }

  const spanMap = (oldT, newT, from, to) => {
    if (oldT === newT) return [from, to];
    const m = alignedText(oldT, newT);
    let nf = 0;
    if (from > 0) {
      nf = newT.length;
      for (let k = from - 1; k >= 0; k--) if (m[k] >= 0) { nf = m[k] + 1; break; }
      if (nf === newT.length) for (let k = from; k < oldT.length; k++) if (m[k] >= 0) { nf = m[k]; break; }
    }
    let nt = newT.length;
    if (to < oldT.length) {
      for (let k = to; k < oldT.length; k++) if (m[k] >= 0) { nt = m[k]; break; }
    }
    if (nt < nf) nt = nf;
    return [nf, nt];
  };

  for (const [cIdx, list] of byPara) {
    const p = paras[cIdx];
    const origP = house.paragraphs[list[0].p];
    const oldText = origP?.text ?? '';
    list.sort((a, b) => a.from - b.from || a.to - b.to);

    const taskSdt = Array.from(p.children).find(n => is(n, 'w', 'sdt') && child(child(n, 'w', 'sdtPr'), 'w14', 'checkbox'));
    if (taskSdt && list.length === 1 && (list[0].cb || list[0].sub === 'cb')) {
      const fld = list[0];
      const chkEl = child(child(child(taskSdt, 'w', 'sdtPr'), 'w14', 'checkbox'), 'w14', 'checked');
      const rawChk = attr(chkEl, 'w14', 'val') ?? chkEl?.getAttribute('w14:val');
      const isChecked = ['1','true','on'].includes(rawChk);
      if (fld.kind === 'sdt') {
        const [prNode] = makeFrag('<w:sdtPr>' + fld.pr + '</w:sdtPr>');
        const cbNode = child(prNode, 'w14', 'checkbox');
        if (cbNode) {
          let chkNode = child(cbNode, 'w14', 'checked');
          if (!chkNode) { [chkNode] = makeFrag('<w14:checked w14:val="0"/>'); cbNode.firstChild ? cbNode.insertBefore(chkNode, cbNode.firstChild) : cbNode.appendChild(chkNode); }
          chkNode.setAttribute('w14:val', isChecked ? '1' : '0');
        }
        const oldPr = child(taskSdt, 'w', 'sdtPr');
        if (oldPr) oldPr.replaceWith(prNode);
      } else {
        const [ffNode] = makeFrag('<w:ffData>' + fld.xml + '</w:ffData>');
        const cbNode = child(ffNode, 'w', 'checkBox');
        if (cbNode) {
          let chkNode = child(cbNode, 'w', 'checked');
          if (!chkNode) { [chkNode] = makeFrag('<w:checked w:val="0"/>'); cbNode.appendChild(chkNode); }
          chkNode.setAttribute('w:val', isChecked ? '1' : '0');
        }
        const seq = makeFrag(
          '<w:r><w:fldChar w:fldCharType="begin">' + wordXml(ffNode) + '</w:fldChar></w:r>' +
          '<w:r><w:instrText xml:space="preserve"> FORMCHECKBOX </w:instrText></w:r>' +
          '<w:r><w:fldChar w:fldCharType="end"/></w:r>'
        );
        for (const n of seq) p.insertBefore(n, taskSdt);
        taskSdt.remove();
      }
      continue;
    }

    const planned = [], places = [], columns = [];
    let cursor = 0;
    const nowText = wordText(p);
    for (const fld of list) {
      if (fld.kind === 'column') { columns.push(spanMap(oldText, nowText, fld.from, fld.from)[0]); continue; }
      if (fld.kind === 'mark') { places.push([fld.name, ...spanMap(oldText, nowText, fld.from, fld.to)]); continue; }
      let [nf, nt] = spanMap(oldText, nowText, fld.from, fld.to);
      if (fld.cb || fld.sub === 'cb') {
        let boxAt = -1;
        for (let k = Math.max(cursor, Math.min(nf, Math.max(0, nowText.length - 1))); k < nowText.length; k++) {
          if ('\u2610\u2611\u2612'.includes(nowText[k])) { boxAt = k; break; }
        }
        if (boxAt < 0) {
          for (let k = Math.min(nf, nowText.length) - 1; k >= cursor; k--) {
            if ('\u2610\u2611\u2612'.includes(nowText[k])) { boxAt = k; break; }
          }
        }
        if (boxAt < 0) continue;
        nf = boxAt; nt = boxAt + 1; cursor = nt;
      } else {
        if (nf < cursor) nf = cursor;
        if (nt < nf) nt = nf;
        cursor = nt;
      }
      if (fld.kind === 'fld' && nowText.slice(nf, nt) !== oldText.slice(fld.from, fld.to)) continue;
      planned.push({fld, nf, nt, slice: nowText.slice(nf, nt)});
    }

    for (let i = planned.length - 1; i >= 0; i--) {
      const {fld, nf, nt, slice} = planned[i];
      const endNode = splitParagraphRunsAt(p, nt);
      const startNode = splitParagraphRunsAt(p, nf);
      const between = [];
      if (nf < nt) {
        for (let cur = startNode; cur && cur !== endNode; cur = cur.nextElementSibling) {
          if (!(is(cur, 'w') && ['pPr','del','moveFrom'].includes(cur.localName))) between.push(cur);
        }
      }
      const putBeforeEnd = node => endNode ? p.insertBefore(node, endNode) : p.appendChild(node);
      const firstRun = between.find(n => is(n, 'w', 'r'));
      const leadRPr = firstRun ? child(firstRun, 'w', 'rPr') : null;
      const rPrXml = leadRPr ? wordXml(leadRPr) : '';

      if (fld.kind === 'sdt') {
        const [sdtNode] = makeFrag('<w:sdt><w:sdtPr>' + fld.pr + '</w:sdtPr><w:sdtContent/></w:sdt>');
        const prNode = child(sdtNode, 'w', 'sdtPr'), contentNode = child(sdtNode, 'w', 'sdtContent');
        if (fld.cb) {
          const isChecked = slice.includes('\u2611') || slice.includes('\u2612');
          const cbNode = child(prNode, 'w14', 'checkbox');
          if (cbNode) {
            let chkNode = child(cbNode, 'w14', 'checked');
            if (!chkNode) { [chkNode] = makeFrag('<w14:checked w14:val="0"/>'); cbNode.firstChild ? cbNode.insertBefore(chkNode, cbNode.firstChild) : cbNode.appendChild(chkNode); }
            chkNode.setAttribute('w14:val', isChecked ? '1' : '0');
          }
          const [glyphRun] = makeFrag('<w:r>' + rPrXml + '<w:t>' + (isChecked ? '\u2612' : '\u2610') + '</w:t></w:r>');
          contentNode.appendChild(glyphRun);
          for (const b of between) b.remove();
        } else {
          const trimmed = slice.trim();
          const dateNode = child(prNode, 'w', 'date');
          if (dateNode && /^\d{4}-\d{2}-\d{2}$/.test(trimmed)) dateNode.setAttribute('w:fullDate', trimmed + 'T00:00:00Z');
          if (between.length) {
            for (const b of between) contentNode.appendChild(b);
          } else {
            const [emptyRun] = makeFrag('<w:r>' + rPrXml + '<w:t/></w:r>');
            contentNode.appendChild(emptyRun);
          }
        }
        putBeforeEnd(sdtNode);
      } else if (fld.kind === 'fld') {
        if (!between.length) continue;
        const char = type => '<w:r>' + rPrXml + '<w:fldChar w:fldCharType="' + type + '"/></w:r>';
        for (const n of makeFrag(char('begin') + '<w:r>' + rPrXml + '<w:instrText xml:space="preserve">' + escape(fld.instr) + '</w:instrText></w:r>' + char('separate'))) p.insertBefore(n, between[0]);
        for (const n of makeFrag(char('end'))) putBeforeEnd(n);
      } else {
        const [ffNode] = makeFrag('<w:ffData>' + fld.xml + '</w:ffData>');
        const bkmId = fld.bkm ? nextBkmId++ : -1;
        const bkmStart = bkmId >= 0 ? '<w:bookmarkStart w:id="' + bkmId + '" w:name="' + escape(fld.bkm) + '"/>' : '';
        const bkmEnd = bkmId >= 0 ? '<w:bookmarkEnd w:id="' + bkmId + '"/>' : '';
        if (fld.sub === 'cb') {
          const isChecked = slice.includes('\u2611') || slice.includes('\u2612');
          const cbNode = child(ffNode, 'w', 'checkBox');
          if (cbNode) {
            let chkNode = child(cbNode, 'w', 'checked');
            if (!chkNode) { [chkNode] = makeFrag('<w:checked w:val="0"/>'); cbNode.appendChild(chkNode); }
            chkNode.setAttribute('w:val', isChecked ? '1' : '0');
          }
          for (const b of between) b.remove();
          const seq = makeFrag(
            bkmStart +
            '<w:r>' + rPrXml + '<w:fldChar w:fldCharType="begin">' + wordXml(ffNode) + '</w:fldChar></w:r>' +
            '<w:r>' + rPrXml + '<w:instrText xml:space="preserve"> FORMCHECKBOX </w:instrText></w:r>' +
            '<w:r>' + rPrXml + '<w:fldChar w:fldCharType="end"/></w:r>' +
            bkmEnd
          );
          for (const n of seq) putBeforeEnd(n);
        } else if (fld.sub === 'dd') {
          const ddNode = child(ffNode, 'w', 'ddList');
          if (ddNode) {
            const entries = children(ddNode, 'w', 'listEntry').map(e => val(e) ?? '');
            const trimmed = slice.trim();
            const matchIdx = entries.findIndex(e => e === slice || e.trim() === trimmed);
            if (matchIdx >= 0) {
              let resNode = child(ddNode, 'w', 'result');
              if (!resNode) { [resNode] = makeFrag('<w:result w:val="0"/>'); ddNode.firstChild ? ddNode.insertBefore(resNode, ddNode.firstChild) : ddNode.appendChild(resNode); }
              resNode.setAttribute('w:val', String(matchIdx));
            }
          }
          for (const b of between) b.remove();
          const seq = makeFrag(
            bkmStart +
            '<w:r>' + rPrXml + '<w:fldChar w:fldCharType="begin">' + wordXml(ffNode) + '</w:fldChar></w:r>' +
            '<w:r>' + rPrXml + '<w:instrText xml:space="preserve"> FORMDROPDOWN </w:instrText></w:r>' +
            '<w:r>' + rPrXml + '<w:fldChar w:fldCharType="end"/></w:r>' +
            bkmEnd
          );
          for (const n of seq) putBeforeEnd(n);
        } else {
          const tiNode = child(ffNode, 'w', 'textInput');
          const defNode = child(tiNode, 'w', 'default');
          if (defNode) {
            const defVal = val(defNode) ?? '';
            if (defVal && defVal !== slice) defNode.setAttribute('w:val', '');
          }
          const headSeq = makeFrag(
            bkmStart +
            '<w:r>' + rPrXml + '<w:fldChar w:fldCharType="begin">' + wordXml(ffNode) + '</w:fldChar></w:r>' +
            '<w:r>' + rPrXml + '<w:instrText xml:space="preserve"> FORMTEXT </w:instrText></w:r>' +
            '<w:r>' + rPrXml + '<w:fldChar w:fldCharType="separate"/></w:r>'
          );
          const tailSeq = makeFrag('<w:r>' + rPrXml + '<w:fldChar w:fldCharType="end"/></w:r>' + bkmEnd);
          const anchor = between[0] || endNode;
          for (const n of headSeq) anchor ? p.insertBefore(n, anchor) : p.appendChild(n);
          for (const n of tailSeq) putBeforeEnd(n);
        }
      }
    }
    for (const at of columns.reverse()) {
      const behind = splitParagraphRunsAt(p, nowText[at] === '\n' ? at + 1 : at), shown = nowText[at] === '\n' && splitParagraphRunsAt(p, at), [turn] = makeFrag('<w:r><w:br w:type="column"/></w:r>');
      behind ? p.insertBefore(turn, behind) : p.appendChild(turn);
      if (shown && is(shown, 'w', 'r') && wordText(shown) === '\n') shown.remove();
    }
    for (const [name, from, to] of places) {
      const id = nextBkmId++, [start, end] = makeFrag('<w:bookmarkStart w:id="' + id + '" w:name="' + escape(name) + '"/><w:bookmarkEnd w:id="' + id + '"/>');
      const behind = splitParagraphRunsAt(p, to), ahead = splitParagraphRunsAt(p, from);
      behind ? p.insertBefore(end, behind) : p.appendChild(end); ahead ? p.insertBefore(start, ahead) : p.insertBefore(start, end);
    }
  }

  for (let i = blockFields.length - 1; i >= 0; i--) {
    const fld = blockFields[i];
    let lo = Infinity, hi = -1;
    for (let orig = fld.pFrom; orig <= fld.pTo; orig++) {
      const c = origToCurr.get(orig);
      if (c !== undefined) { if (c < lo) lo = c; if (c > hi) hi = c; }
    }
    if (hi < lo) continue;
    let firstEl = paras[lo], lastEl = paras[hi];
    if (!firstEl || !lastEl) continue;
    const ancestors = [];
    for (let a = firstEl; a; a = a.parentNode) ancestors.push(a);
    let common = null;
    for (let b = lastEl; b; b = b.parentNode) if (ancestors.includes(b)) { common = b; break; }
    if (!common || common === firstEl || common === lastEl) common = firstEl.parentNode;
    if (!common) continue;
    while (firstEl.parentNode && firstEl.parentNode !== common) firstEl = firstEl.parentNode;
    while (lastEl.parentNode && lastEl.parentNode !== common) lastEl = lastEl.parentNode;
    if (firstEl.parentNode !== common || lastEl.parentNode !== common) continue;
    const [sdtNode] = makeFrag('<w:sdt><w:sdtPr>' + fld.pr + '</w:sdtPr><w:sdtContent/></w:sdt>');
    const prNode = child(sdtNode, 'w', 'sdtPr'), contentNode = child(sdtNode, 'w', 'sdtContent');
    const dateNode = child(prNode, 'w', 'date');
    if (dateNode) {
      const blockText = wordText(firstEl).trim();
      if (/^\d{4}-\d{2}-\d{2}$/.test(blockText)) dateNode.setAttribute('w:fullDate', blockText + 'T00:00:00Z');
    }
    common.insertBefore(sdtNode, firstEl);
    let cur = firstEl;
    while (cur) {
      const nxt = cur === lastEl ? null : cur.nextElementSibling;
      contentNode.appendChild(cur);
      cur = nxt;
    }
  }

  return wordXml(root);
}
const BOX_NS_PAIRS = [
  ['w', NS.w[0]], ['r', NS.r[0]], ['wp', NS.wp[0]], ['a', NS.a[0]], ['pic', NS.pic[0]],
  ['wps', NS.wps[0]], ['wpg', NS.wpg[0]], ['wpc', NS.wpc[0]], ['v', NS.v[0]], ['o', NS.o[0]],
  ['mc', NS.mc[0]], ['w14', NS.w14[0]], ['w15', NS.w15[0]], ['a14', NS.a14[0]],
  ['wp14', 'http://schemas.microsoft.com/office/word/2010/wordprocessingDrawing'],
  ['w10', 'urn:schemas-microsoft-com:office:word'],
  ['w16cid', NS.w16cid[0]], ['w16cex', NS.w16cex[0]],
  ['w16se', 'http://schemas.microsoft.com/office/word/2015/wordml/symex'],
  ['a16', 'http://schemas.microsoft.com/office/drawing/2014/main'],
  ['asvg', NS.svg[0]], ['svg', NS.svg[0]], ['m', NS.m[0]], ['c', NS.c[0]], ['thm15', NS.thm15[0]]
];
const BOX_NS_KNOWN = new Set(['xml', 'xmlns', ...BOX_NS_PAIRS.map(([k]) => k)]);
const BOX_NS_DECL = BOX_NS_PAIRS.map(([k, u]) => ' xmlns:' + k + '="' + u + '"').join('');
function isPureShapeUnit(node) {
  if (!descendants(node, 'w', 'txbxContent').next().done) return false;
  if (!descendants(node, 'pic', 'pic').next().done || !descendants(node, 'v', 'imagedata').next().done) return false;
  if (!descendants(node, 'c', 'chart').next().done) return false;
  return [...descendants(node)].some(d => ['wsp', 'shape', 'rect', 'roundrect', 'oval', 'line', 'polyline', 'arc', 'curve'].includes(d.localName));
}
async function wordBoxesOf(body, paragraphs, entries, files, mainPath, relationships) {
  const pIndex = new Map(paragraphs.map((p, i) => [p, i]));
  const items = [], media = [], links = [], mediaByPath = new Map(), linkByUrl = new Map();
  let mediaBytes = 0;
  const rels = await relationships(mainPath);
  const insideTxbx = p => {
    for (let cur = p.parentNode; cur && cur !== body; cur = cur.parentNode) {
      if (is(cur, 'w', 'txbxContent') || is(cur, 'v', 'textbox')) return true;
    }
    return false;
  };
  const topTxbxs = root => [...descendants(root, 'w', 'txbxContent')].filter(tx => {
    for (let cur = tx.parentNode; cur && cur !== root; cur = cur.parentNode) if (is(cur, 'w', 'txbxContent')) return false;
    return true;
  });

  for (let hostIdx = 0; hostIdx < paragraphs.length; hostIdx++) {
    const hostP = paragraphs[hostIdx];
    if (insideTxbx(hostP) || descendants(hostP, 'w', 'txbxContent').next().done) continue;
    const units = [];
    const findUnits = parent => {
      for (const node of parent?.children || []) {
        if (is(node, 'w') && ['pPr','rPr','del','moveFrom'].includes(node.localName)) continue;
        if (is(node, 'mc', 'AlternateContent')) {
          const active = activeMcBranch(node);
          if (active && (!descendants(active, 'w', 'txbxContent').next().done || isPureShapeUnit(active))) {
            units.push(node);
            continue;
          }
          if (active) findUnits(active);
          continue;
        }
        if (is(node, 'w', 'drawing') || is(node, 'w', 'pict')) {
          if (!descendants(node, 'w', 'txbxContent').next().done || isPureShapeUnit(node)) {
            units.push(node);
            continue;
          }
        }
        if (!is(node, 'w', 'txbxContent') && !is(node, 'v', 'textbox')) findUnits(node);
      }
    };
    findUnits(hostP);

    for (const unit of units) {
      const clone = unit.cloneNode(true);
      for (const sub of [...descendants(clone)]) {
        if (/Change$|^(?:OLEObject|control|altChunk|subDoc|attachedTemplate|entryMacro|exitMacro|script)$/.test(sub.localName)) sub.remove();
      }
      const activeClone = is(clone, 'mc', 'AlternateContent') ? activeMcBranch(clone) : clone;
      const activeTxs = activeClone ? topTxbxs(activeClone) : [];
      const slots = [];
      for (let s = 0; s < activeTxs.length; s++) {
        const tx = activeTxs[s];
        tx.setAttribute('w:id', 'slot' + s);
      }
      const origActive = is(unit, 'mc', 'AlternateContent') ? activeMcBranch(unit) : unit;
      const origTxs = origActive ? topTxbxs(origActive) : [];
      for (let s = 0; s < origTxs.length; s++) {
        const otx = origTxs[s];
        const slotPs = [];
        let hadWords = false;
        for (const subP of activeDescendants(otx, 'w', 'p')) {
          const idx = pIndex.get(subP);
          if (idx !== undefined) {
            slotPs.push(idx);
            if (/\S/.test(wordText(subP).replace(/\uFFFC/g, ''))) hadWords = true;
          }
        }
        slots.push({p: slotPs, hadWords});
      }
      for (let s = 0; s < activeTxs.length; s++) {
        const tx = activeTxs[s];
        while (tx.firstChild) tx.removeChild(tx.firstChild);
      }
      if (is(clone, 'mc', 'AlternateContent')) {
        for (const br of clone.children) {
          if (br === activeClone) continue;
          const fbTxs = topTxbxs(br);
          for (let s = 0; s < fbTxs.length; s++) {
            const ftx = fbTxs[s];
            ftx.setAttribute('w:id', 'slot' + Math.min(s, Math.max(0, activeTxs.length - 1)));
            while (ftx.firstChild) ftx.removeChild(ftx.firstChild);
          }
        }
      }

      let unitOk = true;
      for (const sub of [...descendants(clone)]) {
        const ep = sub.nodeName.includes(':') ? sub.nodeName.split(':')[0] : '';
        if (ep && !BOX_NS_KNOWN.has(ep) && !sub.hasAttribute('xmlns:' + ep)) sub.remove();
      }
      for (const sub of [clone, ...descendants(clone)]) {
        for (const a of [...(sub.attributes || [])]) {
          if (a.localName === 'gfxdata') { sub.removeAttribute(a.name); continue; }
          const ap = a.name.includes(':') ? a.name.split(':')[0] : '';
          if (ap && !BOX_NS_KNOWN.has(ap) && ap !== 'xmlns') { sub.removeAttribute(a.name); continue; }
          if (NS.r.includes(a.namespaceURI)) {
            const rel = rels.get(a.value);
            if (!rel) { sub.removeAttribute(a.name); continue; }
            if (rel.kind === 'image' && !rel.external) {
              if (entries.has(rel.path)) {
                if (!mediaByPath.has(rel.path)) {
                  const ext = rel.path.slice(rel.path.lastIndexOf('.') + 1).toLowerCase();
                  if (!Object.hasOwn(PAGE_TYPES, ext) || mediaBytes + entries.get(rel.path).size > PAGE_BYTES * 4) { unitOk = false; break; }
                  const packed = await files.read(rel.path);
                  let b64 = '';
                  for (let at = 0; at < packed.length; at += 49152) b64 += btoa(String.fromCharCode(...packed.subarray(at, at + 49152)));
                  mediaBytes += entries.get(rel.path).size;
                  mediaByPath.set(rel.path, media.length);
                  media.push({type: ext, data: b64});
                }
                sub.setAttribute(a.name, 'rIdWordBoxM' + mediaByPath.get(rel.path));
              } else {
                const missKey = '__missing_box_dot__';
                if (!mediaByPath.has(missKey)) { mediaByPath.set(missKey, media.length); media.push({type: 'png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='}); }
                sub.setAttribute(a.name, 'rIdWordBoxM' + mediaByPath.get(missKey));
              }
            } else if (rel.kind === 'hyperlink' && rel.external && PAGE_LINKS.test(rel.target)) {
              if (!linkByUrl.has(rel.target)) { linkByUrl.set(rel.target, links.length); links.push(rel.target); }
              sub.setAttribute(a.name, 'rIdWordBoxL' + linkByUrl.get(rel.target));
            } else {
              sub.removeAttribute(a.name);
            }
          } else if (/^(?:href|src)$/i.test(a.localName) && !PAGE_LINKS.test(a.value)) {
            sub.removeAttribute(a.name);
          }
        }
        if (!unitOk) break;
      }
      if (!unitOk) continue;
      const item = {host: hostIdx, xml: wordXml(clone), slots};
      if (soundBox(item, boxRelIds(media, links))) items.push(item);
    }
  }
  return items.length ? {items, ...(media.length ? {media} : {}), ...(links.length ? {links} : {})} : null;
}
const boxRelIds = (media, links) => new Set([...media.map((_, i) => 'rIdWordBoxM' + i), ...links.map((_, i) => 'rIdWordBoxL' + i)]);
function soundBox(item, relIds) {
  if (!item || !Number.isSafeInteger(item.host) || item.host < 0 || typeof item.xml !== 'string' || item.xml.length > PAGE_BYTES || /<!\s*(?:DOCTYPE|ENTITY)\b/i.test(item.xml) || !Array.isArray(item.slots) || item.slots.length > 500 ||
    item.slots.some(slot => !slot || !Array.isArray(slot.p) || slot.p.length > DOCX_LIMITS.paragraphs || slot.p.some(idx => !Number.isSafeInteger(idx) || idx < 0) || typeof slot.hadWords !== 'boolean')) return false;
  const wrap = xmlParser().parseFromString('<w:r' + BOX_NS_DECL + '>' + item.xml + '</w:r>', 'application/xml').documentElement;
  const shell = wrap?.firstElementChild; let count = 0;
  if (!shell || wrap.children.length !== 1 || !(is(shell, 'mc', 'AlternateContent') || is(shell, 'w', 'drawing') || is(shell, 'w', 'pict'))) return false;
  const walk = (node, depth) => ++count <= DOCX_LIMITS.elements && depth <= DOCX_LIMITS.depth &&
    !/^(?:parsererror|object|OLEObject|altChunk|subDoc|attachedTemplate|control|script|iframe|embed|relIds|contentPart)$/.test(node.localName) &&
    Array.from(node.attributes).every(a => (!NS.r.includes(a.namespaceURI) || !a.value || relIds.has(a.value)) && (!/^(?:href|src)$/i.test(a.localName) || PAGE_LINKS.test(a.value))) &&
    Array.from(node.children).every(part => walk(part, depth + 1));
  return walk(shell, 1);
}
function admitWordBoxes(boxes) {
  const media = boxes?.media ?? [], links = boxes?.links ?? []; let bytes = 0;
  if (!Array.isArray(boxes?.items) || boxes.items.length > DOCX_LIMITS.paragraphs || !Array.isArray(media) || media.length > 2000 || !Array.isArray(links) || links.length > 2000 ||
    media.some(row => !row || !Object.hasOwn(PAGE_TYPES, row.type) || typeof row.data !== 'string' || (bytes += row.data.length) > PAGE_BYTES * 6 || !/^[A-Za-z0-9+/]*={0,2}$/.test(row.data)) ||
    links.some(url => typeof url !== 'string' || url.length > 4096 || !PAGE_LINKS.test(url)) ||
    !boxes.items.every((ids => item => soundBox(item, ids))(boxRelIds(media, links)))) return fail('Invalid Word text box record.', 'docx_template_invalid');
}
function removeSlotShape(txNode, shellRoot) {
  let cur = txNode;
  while (cur && cur.parentNode && cur.parentNode !== shellRoot) {
    if (is(cur, 'wps', 'wsp') || is(cur, 'v') && ['shape', 'rect', 'roundrect', 'oval'].includes(cur.localName)) {
      const parent = cur.parentNode;
      cur.remove();
      return parent;
    }
    cur = cur.parentNode;
  }
  txNode.remove();
  return null;
}
function restoreWordBoxes(documentXml, house) {
  if (!house?.boxes?.items?.length) return {xml: documentXml, usedMedia: false, usedLinks: false};
  const parsed = xmlParser().parseFromString(documentXml, 'application/xml'), root = parsed.documentElement;
  const body = child(root, 'w', 'body');
  if (!body) return {xml: documentXml, usedMedia: false, usedLinks: false};

  declareWord(root, BOX_NS_PAIRS);

  const paras = wordParagraphs(root);
  const hostBoxPs = new Map(), seenBoxP = new Set(), hostUnits = new Map();
  for (const item of house.boxes.items) {
    hostUnits.set(item.host, (hostUnits.get(item.host) || 0) + 1);
    let list = hostBoxPs.get(item.host);
    if (!list) { list = []; hostBoxPs.set(item.host, list); }
    for (const slot of item.slots) for (const pIdx of slot.p) if (!seenBoxP.has(pIdx)) { seenBoxP.add(pIdx); list.push(pIdx); }
  }
  const normAlign = (str, stripObj) => {
    const clean = stripObj ? String(str || '').replace(/\uFFFC/g, ' ') : String(str || '');
    return clean.replace(/[\r\n\t]+/g, ' ').replace(/ {2,}/g, ' ').trim();
  };
  const flowBefore = house.paragraphs.flatMap(({text = ''}, origIdx) => {
    const boxed = hostBoxPs.get(origIdx)?.length > 0;
    return boxed && !/\S/.test(text.replace(/\uFFFC/g, '')) && (text.match(/\uFFFC/g) || []).length <= hostUnits.get(origIdx) ? [] : [{origIdx, text: normAlign(text, boxed)}];
  });
  const flowAfter = paras.map(p => ({text: normAlign(wordText(p), false)}));
  const flowMatches = wordMatches(flowBefore, flowAfter);
  const matches = new Map();
  for (const [ci, fi] of flowMatches) if (flowBefore[fi]) matches.set(ci, flowBefore[fi].origIdx);
  const origToCurr = new Map();
  for (const [currIdx, origIdx] of matches) {
    if (!origToCurr.has(origIdx)) origToCurr.set(origIdx, []);
    origToCurr.get(origIdx).push(currIdx);
  }

  const blockIn = (node, home) => { while (node && node.parentNode !== home) node = node.parentNode; return node; };
  const homeOf = node => { while (node && node !== body && !is(node, 'w', 'tc')) node = node.parentNode; return node; };
  const seat = new Map(house.looks?.seats.map(([p, frame]) => [p, frame])), nowOf = idx => paras[origToCurr.get(idx)?.[0]];
  const allBoxOrigPs = new Set();
  for (const item of house.boxes.items) for (const slot of item.slots) for (const pIdx of slot.p) allBoxOrigPs.add(pIdx);

  for (const [ci, oi] of matches) {
    if (allBoxOrigPs.has(oi) || hostBoxPs.has(oi)) continue;
    const pNode = paras[ci], prior = house.paragraphs[oi];
    if (!pNode || pNode.parentNode !== body || !prior || prior.added) continue;
    if (wordText(pNode).trim() || Array.from(pNode.children).some(c => !is(c, 'w', 'pPr'))) continue;
    const oldPr = child(pNode, 'w', 'pPr');
    if (child(oldPr, 'w', 'sectPr')) continue;
    if (prior.pr) {
      const freshPr = xmlParser().parseFromString('<w:p xmlns:w="' + NS.w[0] + '" xmlns:w14="' + NS.w14[0] + '">' + prior.pr + '</w:p>', 'application/xml').documentElement.firstElementChild;
      if (freshPr) oldPr ? pNode.replaceChild(freshPr, oldPr) : pNode.appendChild(freshPr);
    } else if (oldPr) {
      oldPr.remove();
    }
  }

  const makeRunWithShell = xml => {
    const r = xmlParser().parseFromString('<w:r' + BOX_NS_DECL + '>' + xml + '</w:r>', 'application/xml').documentElement;
    for (const [pfx] of BOX_NS_PAIRS) r.removeAttribute('xmlns:' + pfx);
    return r;
  };
  const makeP = prXml => {
    const p = xmlParser().parseFromString('<w:p xmlns:w="' + NS.w[0] + '" xmlns:w14="' + NS.w14[0] + '">' + (prXml || '') + '</w:p>', 'application/xml').documentElement;
    p.removeAttribute('xmlns:w'); p.removeAttribute('xmlns:w14');
    return p;
  };
  const putAfter = (ref, node) => ref.nextSibling ? ref.parentNode.insertBefore(node, ref.nextSibling) : ref.parentNode.appendChild(node);

  const hostHolders = new Map(), holderAnchors = new Map();
  for (const item of house.boxes.items) {
    const slotBlocks = [], host = allBoxOrigPs.has(item.host) ? null : nowOf(item.host);
    const home = homeOf(hostHolders.get(item.host) || host || item.slots.flatMap(slot => slot.p).filter(idx => seat.get(idx) === seat.get(item.host)).map(nowOf).find(Boolean)) || body;
    let firstTopBlock = null;
    for (let s = 0; s < item.slots.length; s++) {
      const slot = item.slots[s];
      if (slot.gone) { slotBlocks.push(null); continue; }
      const cIndices = slot.p.flatMap(idx => origToCurr.get(idx) || []).sort((a, b) => a - b);
      if (!cIndices.length) {
        slotBlocks.push(slot.hadWords ? null : []);
        continue;
      }
      const blocks = [], seen = new Set();
      const lo = cIndices[0], hi = cIndices[cIndices.length - 1];
      for (let ci = lo; ci <= hi; ci++) {
        const mOrig = matches.get(ci);
        if (mOrig !== undefined && !slot.p.includes(mOrig)) continue;
        const top = blockIn(paras[ci], home);
        if (top && !seen.has(top)) { seen.add(top); blocks.push(top); if (!firstTopBlock) firstTopBlock = top; }
      }
      const hasWordsNow = blocks.some(b => /\S/.test(wordText(b)));
      if (slot.hadWords && !hasWordsNow) {
        for (const b of blocks) b.remove();
        if (home !== body && !is(home.lastElementChild, 'w', 'p')) home.appendChild(makeP(''));
        slotBlocks.push(null);
      } else {
        slotBlocks.push(blocks);
      }
    }

    if (item.slots.length && slotBlocks.every(b => b === null)) continue;

    let holder = hostHolders.get(item.host) || null;
    if (!holder && host?.parentNode === home && !slotBlocks.some(arr => arr?.includes(host))) holder = host;
    if (!holder) {
      holder = makeP(house.paragraphs[item.host]?.pr || '');
      let insertBeforeNode = firstTopBlock;
      if (!insertBeforeNode) {
        for (let ci = 0; ci < paras.length; ci++) {
          const mOrig = matches.get(ci);
          if (mOrig !== undefined && mOrig > item.host) {
            const candTop = blockIn(paras[ci], home);
            if (candTop) { insertBeforeNode = candTop; break; }
          }
        }
      }
      const target = insertBeforeNode?.parentNode === home ? insertBeforeNode : child(home, 'w', 'sectPr');
      target ? home.insertBefore(holder, target) : home.appendChild(holder);
    }
    const own = slotBlocks.flatMap(blocks => blocks || []);
    let within = holder; while (within && !own.includes(within)) within = within.parentNode;
    if (within) continue;
    hostHolders.set(item.host, holder);

    let lastSectCarrier = holder;
    for (const arr of slotBlocks) {
      if (!arr) continue;
      for (const blk of arr) {
        const pPr = is(blk, 'w', 'p') ? child(blk, 'w', 'pPr') : null;
        const sect = child(pPr, 'w', 'sectPr');
        if (sect) {
          sect.remove();
          let hPr = child(lastSectCarrier, 'w', 'pPr');
          if (!hPr) { hPr = makeP('<w:pPr/>').firstElementChild; lastSectCarrier.firstChild ? lastSectCarrier.insertBefore(hPr, lastSectCarrier.firstChild) : lastSectCarrier.appendChild(hPr); }
          if (!child(hPr, 'w', 'sectPr')) {
            hPr.appendChild(sect);
          } else {
            const extraP = makeP('<w:pPr/>');
            putAfter(lastSectCarrier, extraP);
            extraP.firstElementChild.appendChild(sect);
            lastSectCarrier = extraP;
          }
        }
      }
    }

    const runEl = makeRunWithShell(item.xml);
    const shell = runEl.firstElementChild;
    if (!shell) continue;
    const activeBranch = is(shell, 'mc', 'AlternateContent') ? activeMcBranch(shell) : shell;
    for (let s = 0; s < item.slots.length; s++) {
      const blocks = slotBlocks[s];
      const activeTx = [...descendants(activeBranch, 'w', 'txbxContent')].find(n => n.getAttribute('w:id') === 'slot' + s);
      const fbTxs = is(shell, 'mc', 'AlternateContent')
        ? [...descendants(shell, 'w', 'txbxContent')].filter(n => n !== activeTx && n.getAttribute('w:id') === 'slot' + s)
        : [];
      if (blocks === null) {
        if (activeTx) removeSlotShape(activeTx, activeBranch);
        for (const ftx of fbTxs) removeSlotShape(ftx, shell);
        continue;
      }
      const prepared = blocks.length ? blocks : [makeP('')];
      for (const b of prepared) b.remove();
      if (activeTx) {
        activeTx.removeAttribute('w:id');
        for (const b of prepared) activeTx.appendChild(b);
        if (!children(activeTx, 'w', 'p').length) activeTx.appendChild(makeP(''));
      }
      for (const ftx of fbTxs) {
        ftx.removeAttribute('w:id');
        for (const b of prepared) ftx.appendChild(b.cloneNode(true));
        if (!children(ftx, 'w', 'p').length) ftx.appendChild(makeP(''));
      }
    }
    if (!holderAnchors.has(holder)) holderAnchors.set(holder, Array.from(holder.children).find(c => !is(c, 'w', 'pPr')) || null);
    const anchorNode = holderAnchors.get(holder);
    anchorNode?.parentNode === holder ? holder.insertBefore(runEl, anchorNode) : holder.appendChild(runEl);
  }

  const outXml = wordXml(root);
  return {
    xml: outXml,
    usedMedia: Boolean(house.boxes.media?.length && outXml.includes('rIdWordBoxM')),
    usedLinks: Boolean(house.boxes.links?.length && outXml.includes('rIdWordBoxL'))
  };
}
function completeParagraphMatches(matches, beforeLen, afterLen) {
  const full = new Map(matches);
  const used = new Set(full.values());
  let prevAfter = -1, prevBefore = -1;
  for (let a = 0; a <= afterLen; a++) {
    if (a < afterLen && !full.has(a)) continue;
    const nextBefore = a < afterLen ? full.get(a) : beforeLen;
    const gapA = a - prevAfter - 1, gapB = nextBefore - prevBefore - 1;
    if (gapA > 0 && gapA === gapB && nextBefore > prevBefore) {
      for (let k = 1; k <= gapA; k++) {
        const candB = prevBefore + k;
        if (!used.has(candB)) { full.set(prevAfter + k, candB); used.add(candB); }
      }
    }
    if (a < afterLen) {
      if (nextBefore > prevBefore) { prevAfter = a; prevBefore = nextBefore; }
    }
  }
  return full;
}
function restoreTableLooks(current, baseline, house, nowMatches, thenMatches) {
  const nodes = house.looks.gone && wordParagraphs(current), {looks, frames, seats} = house.looks, seat = new Map(seats.map(([p, frame, row]) => [p, [frame, row]]));
  const tablesOf = root => [...descendants(root, 'w', 'tbl')].filter(table => {
    const rows = rowsOf(table), pr = child(table, 'w', 'tblPr'), edges = child(pr, 'w', 'tblBorders');
    return !(rows.length === 1 && cellsOf(rows[0]).length === 1 && (child(pr, 'w', 'tblpPr') || val(child(edges, 'w', 'top')) === 'nil' && val(child(edges, 'w', 'bottom')) === 'nil'));
  });
  const shape = rows => rows.map(cells => cells.length).join(), shapes = tables => tables.map(table => shape(rowsOf(table).map(cellsOf)));
  const kept = frames.map(frame => shape(frame.rows.map(row => row.slice(1)))).join(';');
  const place = (root, matches) => {
    const rootParas = wordParagraphs(root);
    const tables = tablesOf(root), found = new Map();
    if (tables.length === frames.length && shapes(tables).join(';') === kept) {
      tables.forEach((table, i) => {
        const rs = rowsOf(table).map((_, r) => r);
        found.set(table, {frame: i, rows: rs, explicit: rs.map(() => true)});
      });
      return found;
    }
    const votes = new Map(), rowVotes = new Map(), add = (map, key, value) => { const row = map.get(key) || map.set(key, new Map()).get(key); row.set(value, (row.get(value) || 0) + 1); };
    rootParas.forEach((node, i) => {
      const at = seat.get(matches.get(i)), table = at && ownTable(node); if (!table) return;
      let row = node.parentNode; while (!is(row, 'w', 'tr')) row = row.parentNode;
      add(votes, table, at[0]); add(rowVotes, row, at.join());
    });
    const best = map => map && [...map].sort((a, b) => b[1] - a[1])[0][0], used = new Set();
    for (const table of tables) {
      const frame = best(votes.get(table)); if (frame === undefined || used.has(frame)) continue;
      used.add(frame);
      const tRows = rowsOf(table), totalOrig = frames[frame].rows.length;
      const voted = tRows.map(row => {
        const raw = best(rowVotes.get(row));
        if (!raw) return -1;
        const [of, at] = raw.split(',').map(Number);
        return of === frame && at >= 0 ? at : -1;
      });
      const explicit = voted.map(v => v >= 0);
      let prevR = -1, prevAt = -1;
      for (let r = 0; r <= tRows.length; r++) {
        if (r < tRows.length && voted[r] < 0) continue;
        const nextAt = r < tRows.length ? voted[r] : totalOrig;
        const gapR = r - prevR - 1, gapAt = nextAt - prevAt - 1;
        if (gapR > 0 && gapR === gapAt && nextAt > prevAt) {
          for (let k = 1; k <= gapR; k++) { voted[prevR + k] = prevAt + k; explicit[prevR + k] = true; }
        }
        if (r < tRows.length && nextAt > prevAt) { prevR = r; prevAt = nextAt; }
      }
      let last = 0;
      const rows = voted.map(v => v >= 0 ? (last = v) : last);
      found.set(table, {frame, rows, explicit});
    }
    return found;
  };
  const now = place(current, nowMatches), was = new Map([...place(baseline, thenMatches)].map(([table, row]) => [row.frame, {table, rows: row.rows}]));
  const look = (id, before, node, kind, own = true) => {
    if (!id) return;
    const xml = propertyDelta('<w:' + kind + '>' + looks[id - 1][1] + '</w:' + kind + '>', before ? wordXml(before) : wordXml(node), wordXml(node), kind) || '<w:' + kind + '></w:' + kind + '>';
    const next = undeclared(wordPart(xml.replace('<w:' + kind, '<w:' + kind + ' xmlns:w="' + NS.w[0] + '"'), kind));
    if (kind === 'tcPr') for (const name of ['gridSpan', 'vMerge', 'hMerge']) {
      const own = child(node, 'w', name), old = child(next, 'w', name); old?.remove(); if (own) next.appendChild(own.cloneNode(true));
    }
    if (!own) for (const name of CHANGE_MARKS) child(next, 'w', name)?.remove();
    const order = TABLE_ORDER[kind].split(' ');
    if (order.length > 1) for (const part of Array.from(next.children).sort((a, b) => order.indexOf(a.localName) - order.indexOf(b.localName))) next.appendChild(part);
    node.parentNode.replaceChild(next, node);
  };
  const ensure = (parent, kind) => {
    const found = child(parent, 'w', kind); if (found) return found;
    const made = undeclared(wordPart('<w:' + kind + ' xmlns:w="' + NS.w[0] + '"></w:' + kind + '>', kind));
    const after = kind === 'trPr' && child(parent, 'w', 'tblPrEx');
    const target = kind === 'tblPrEx' ? parent.firstChild : after ? after.nextSibling : parent.firstChild;
    target ? parent.insertBefore(made, target) : parent.appendChild(made);
    return made;
  };
  const gridBeforeOf = rowLookId => {
    if (!rowLookId) return 0;
    const m = /<w:gridBefore\b[^>]*\bw:val="(\d+)"/.exec(looks[rowLookId - 1]?.[1] || '');
    return m ? Number(m[1]) : 0;
  };
  for (const [table, {frame: id, rows, explicit}] of now) {
    const frame = frames[id], base = was.get(id), grid = children(child(table, 'w', 'tblGrid'), 'w', 'gridCol');
    look(frame.look, child(base?.table, 'w', 'tblPr'), ensure(table, 'tblPr'), 'tblPr');
    if (grid.length === frame.cols.length) grid.forEach((col, i) => { if (frame.cols[i]) col.setAttributeNS(NS.w[0], 'w:w', String(frame.cols[i])); });
    rowsOf(table).forEach((row, r) => {
      const origR = rows[r];
      const [rowLook, ...cellLooks] = frame.rows[origR] || [0], cells = cellsOf(row);
      const old = base && rowsOf(base.table)[base.rows.indexOf(origR)], olds = old ? cellsOf(old) : [];
      const exLook = explicit[r] && frame.ex ? frame.ex[origR] || 0 : 0;
      if (exLook) look(exLook, old && child(old, 'w', 'tblPrEx'), ensure(row, 'tblPrEx'), 'tblPrEx');
      if (cells.length === cellLooks.length) {
        look(rowLook, old && ensure(old, 'trPr'), ensure(row, 'trPr'), 'trPr', explicit[r]);
        cells.forEach((cell, c) => look(cellLooks[c], olds.length === cells.length ? ensure(olds[c], 'tcPr') : null, ensure(cell, 'tcPr'), 'tcPr', explicit[r]));
      } else if (cells.length > cellLooks.length && cellLooks.length > 0) {
        const pad = Math.min(cells.length - cellLooks.length, gridBeforeOf(rowLook));
        cellLooks.forEach((cLook, c) => {
          const targetCell = cells[pad + c];
          if (targetCell) look(cLook, olds.length === cells.length ? ensure(olds[pad + c], 'tcPr') : null, ensure(targetCell, 'tcPr'), 'tcPr', explicit[r]);
        });
      }
    });
    const live = rowsOf(table);
    for (const [at, xml] of frame.gone || []) table.insertBefore(wholeNode(xml, 'tr'), live.find((_, r) => explicit[r] && rows[r] >= at) || live.at(-1).nextSibling);
  }
  const body = child(current, 'w', 'body');
  for (const [at, xml] of house.looks.gone || []) {
    let next = at < 0 ? null : nodes[[...nowMatches].filter(([, prior]) => prior >= at).sort(([, a], [, b]) => a - b)[0]?.[0]];
    while (next && next.parentNode !== body) next = next.parentNode;
    body.insertBefore(wholeNode(xml, 'tbl'), next || child(body, 'w', 'sectPr'));
  }
}
const PAGE_BYTES = 1 << 20, PAGE_LINKS = /^(?:https?|mailto):/i, SECTION_ORDER = ('footnotePr endnotePr type pgSz pgMar paperSrc pgBorders lnNumType pgNumType cols formProt vAlign noEndnote titlePg textDirection bidi rtlGutter docGrid').split(' ');
const PAGE_TYPES = {png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', tif: 'image/tiff', tiff: 'image/tiff', svg: 'image/svg+xml', emf: 'image/x-emf', wmf: 'image/x-wmf', pdf: 'application/pdf'};
const sectionProperties = node => Array.from(node?.children || []).filter(part => is(part, 'w') && SECTION_ORDER.includes(part.localName)).map(part => {
  const copy = part.cloneNode(true);
  for (const row of Array.from(copy.attributes)) if (!row.name.startsWith('w:') && !row.name.startsWith('xmlns')) copy.removeAttribute(row.name);
  return wordXml(copy);
}).join('');
function sanitizePagePartXml(xml, leaveHidden) {
  if (typeof xml !== 'string' || xml.length > PAGE_BYTES || /<!\s*(?:DOCTYPE|ENTITY)\b/i.test(xml)) return {xml, usedIds: new Set()};
  const doc = xmlParser().parseFromString(xml, 'application/xml'), root = doc.documentElement;
  if (!root || root.localName === 'parsererror') return {xml, usedIds: new Set()};
  let touched = leaveHidden(root);
  for (const obj of [...descendants(root, 'w', 'object')]) {
    if (!descendants(obj, 'v', 'imagedata').next().done) {
      const pict = xmlParser().parseFromString('<w:pict xmlns:w="' + NS.w[0] + '"/>', 'application/xml').documentElement;
      pict.removeAttribute('xmlns:w');
      for (const ch of [...obj.children]) {
        if (ch.localName === 'OLEObject' || ch.localName === 'control') continue;
        pict.appendChild(ch);
      }
      obj.replaceWith(pict);
      touched = true;
    }
  }
  const outXml = touched ? wordXml(root) : xml;
  const checkRoot = touched ? xmlParser().parseFromString(outXml, 'application/xml').documentElement : root;
  const usedIds = new Set();
  for (const node of [checkRoot, ...descendants(checkRoot)]) {
    for (const a of Array.from(node.attributes || [])) {
      if (NS.r.includes(a.namespaceURI) && a.value) usedIds.add(a.value);
    }
  }
  return {xml: outXml, usedIds};
}
function admitPagePart(xml, kind, ids) {
  if (typeof xml !== 'string' || xml.length > PAGE_BYTES || /<!\s*(?:DOCTYPE|ENTITY)\b/i.test(xml)) return false;
  const root = xmlParser().parseFromString(xml, 'application/xml').documentElement;
  if (!is(root, 'w', kind === 'header' ? 'hdr' : 'ftr')) return false;
  let count = 0, orders = '';
  const walk = (node, depth) => {
    if (++count > DOCX_LIMITS.elements || depth > DOCX_LIMITS.depth || node.localName === 'parsererror' ||
        /^(?:object|OLEObject|altChunk|subDoc|attachedTemplate|control|footnoteReference|endnoteReference|commentReference|chart|relIds|contentPart)$/.test(node.localName) ||
        Array.from(node.attributes).some(row => NS.r.includes(row.namespaceURI) ? row.value && !ids.has(row.value) : /^(?:href|src)$/i.test(row.localName) && !PAGE_LINKS.test(row.value))) return false;
    if (is(node, 'w', 'instrText') || is(node, 'w', 'delInstrText')) orders += node.textContent;
    if (is(node, 'w', 'fldChar')) orders += '\n';
    if (is(node, 'w', 'fldSimple')) orders += '\n' + attr(node, 'w', 'instr') + '\n';
    return Array.from(node.children).every(part => walk(part, depth + 1));
  };
  return walk(root, 1) && !/(?:^|\n)\s*(?:DDE|DDEAUTO|INCLUDE\w*|IMPORT|LINK|EMBED|MACROBUTTON|DATABASE|AUTOTEXT\w*)\b/i.test(orders);
}
function admitWordPages(pages) {
  const bad = () => fail('Invalid Word page setup.', 'docx_template_invalid'), index = (value, max) => Number.isSafeInteger(value) && value >= 0 && value < max;
  if (!pages || ![pages.sections, pages.parts, pages.media].every(Array.isArray) || !pages.sections.length || pages.sections.length > 1000 || pages.parts.length > 1000 || pages.media.length > 1000) return bad();
  let bytes = 0;
  for (const row of pages.media) if (!row || !Object.hasOwn(PAGE_TYPES, row.type) || typeof row.data !== 'string' || (bytes += row.data.length) > PAGE_BYTES * 4 / 3 + 4096 || !/^[A-Za-z0-9+/]*={0,2}$/.test(row.data)) return bad();
  for (const part of pages.parts) if (!part || !['header', 'footer'].includes(part.kind) || !Array.isArray(part.links) ||
    part.links.some(row => !Array.isArray(row) || typeof row[0] !== 'string' || !/^[\w.-]{1,64}$/.test(row[0]) || !(index(row[1], pages.media.length) || typeof row[1] === 'string' && row[1].length < 4096 && PAGE_LINKS.test(row[1]))) ||
    !admitPagePart(part.xml, part.kind, new Set(part.links.map(row => row[0])))) return bad();
  for (const row of pages.sections) {
    if (!row || !index(row.end, Infinity) || typeof row.pr !== 'string' || !Array.isArray(row.refs) || row.refs.length > 6 ||
      row.refs.some(ref => !Array.isArray(ref) || !['default', 'first', 'even'].includes(ref[0]) || !index(ref[1], pages.parts.length))) return bad();
    wordPart('<w:sectPr xmlns:w="' + NS.w[0] + '">' + row.pr + '</w:sectPr>', 'sectPr');
  }
}
function restoreWordPages(current, baseline, house, matches) {
  const {sections, parts} = house.pages, body = child(current, 'w', 'body'), final = child(body, 'w', 'sectPr'), first = child(child(baseline, 'w', 'body'), 'w', 'sectPr');
  if (!final) return;
  const make = xml => xmlParser().parseFromString('<w:p xmlns:w="' + NS.w[0] + '" xmlns:r="' + NS.r[0] + '">' + xml + '</w:p>', 'application/xml').documentElement.firstElementChild;
  const changed = name => { const [now, was] = [final, first].map(node => wordXml(child(node, 'w', name)) || ''); return now !== was && now; };
  const refsOf = node => Array.from(node.children).filter(part => ['headerReference', 'footerReference'].includes(part.localName));
  const own = refsOf(final), size = changed('pgSz'), margins = changed('pgMar');
  const section = row => {
    const refs = row.refs.map(([type, part]) => [parts[part].kind + 'Reference', type, part]).filter(([kind, type]) => !own.some(node => node.localName === kind && attr(node, 'w', 'type') === type));
    const node = make('<w:sectPr>' + refs.map(([kind, type, part]) => '<w:' + kind + ' w:type="' + type + '" r:id="rIdWordPage' + part + '"/>').join('') + own.map(wordXml).join('') + row.pr + '</w:sectPr>');
    for (const [name, xml] of [['pgSz', size], ['pgMar', margins]]) {
      const old = child(node, 'w', name); if (!xml || !old) continue;
      const next = make(xml), wide = name === 'pgSz' && Number(attr(old, 'w', 'w')) > Number(attr(old, 'w', 'h'));
      if (wide) { const [w, h] = [attr(next, 'w', 'w'), attr(next, 'w', 'h')]; next.setAttributeNS(NS.w[0], 'w:w', h); next.setAttributeNS(NS.w[0], 'w:h', w); next.setAttributeNS(NS.w[0], 'w:orient', 'landscape'); }
      node.replaceChild(next, old);
    }
    return node;
  };
  const top = node => { while (node.parentNode !== body) node = node.parentNode; return node; };
  const breaks = node => is(node, 'w', 'p') && !wordText(node).trim() && Array.from(descendants(node, 'w', 'br')).some(br => attr(br, 'w', 'type') === 'page');
  const places = wordParagraphs(current).map((node, i) => [matches.get(i), node]).filter(([at, node]) => at !== undefined && !breaks(node)).sort((a, b) => a[0] - b[0]);
  const starts = row => !/<w:type\b[^>]*w:val="(?:continuous|nextColumn)"/.test(row.pr), paper = row => { const m = /<w:pgSz\b[^>]*>/.exec(row.pr)?.[0]; return m ? [/\bw:w="([^"]*)"/.exec(m)?.[1] || '', /\bw:h="([^"]*)"/.exec(m)?.[1] || ''].join('x') : ''; };
  const brokeAt = idx => starts(sections[idx + 1]) || Boolean(paper(sections[idx + 1]) && paper(sections[idx + 1]) !== paper(sections[idx]));
  let lead = null;
  sections.slice(0, -1).forEach((row, i) => {
    const madeBreak = brokeAt(i);
    const before = places.filter(([at]) => at <= row.end).at(-1), after = places.find(([at]) => at > row.end);
    const stop = after && top(after[1]);
    let turn = null;
    if (madeBreak) {
      const start = before ? top(before[1]).nextElementSibling : lead ? lead.nextElementSibling : body.firstElementChild;
      for (let node = start; node && node !== stop && !is(node, 'w', 'sectPr'); node = node.nextElementSibling) if (breaks(node) && !child(child(node, 'w', 'pPr'), 'w', 'sectPr')) { turn = node; break; }
      if (!turn) return;
    }
    let holder = turn ? turn.previousElementSibling : before ? top(before[1]) : null;
    const laterTurn = !madeBreak && sections.slice(i + 1, -1).some((later, off) => (!after || later.end < after[0]) && brokeAt(i + 1 + off));
    if (!madeBreak && !laterTurn && before && row.end > before[0]) {
      for (let node = top(before[1]).nextElementSibling; node && node !== stop && !is(node, 'w', 'sectPr'); node = node.nextElementSibling)
        if (breaks(node) && !child(child(node, 'w', 'pPr'), 'w', 'sectPr')) { holder = node; break; }
    }
    const putAfter = (ref, node) => ref.nextSibling ? ref.parentNode.insertBefore(node, ref.nextSibling) : ref.parentNode.appendChild(node);
    if (!holder) {
      holder = make('<w:p/>');
      if (lead) putAfter(lead, holder);
      else if (turn || body.firstElementChild) body.insertBefore(holder, turn || body.firstElementChild);
      else body.appendChild(holder);
    } else if (!is(holder, 'w', 'p') || child(child(holder, 'w', 'pPr'), 'w', 'sectPr')) {
      const line = make('<w:p/>');
      putAfter(holder, line);
      holder = line;
    }
    if (!before) lead = holder;
    let pr = child(holder, 'w', 'pPr'); if (!pr) { pr = make('<w:pPr/>'); holder.firstChild ? holder.insertBefore(pr, holder.firstChild) : holder.appendChild(pr); }
    const chg = child(pr, 'w', 'pPrChange'); chg ? pr.insertBefore(section(row), chg) : pr.appendChild(section(row));
    turn?.remove();
  });
  body.replaceChild(section(sections.at(-1)), final);
}
function admitWordStyle(style) {
  wordPart(style.styles, 'styles');
  if (style.theme) wordPart(style.theme, 'theme');
  if (style.settings) wordPart(style.settings, 'settings');
  if (style.numbering) wordPart(style.numbering, 'numbering');
  if (!Array.isArray(style.paragraphs) || style.paragraphs.length > DOCX_LIMITS.paragraphs)
    return fail('The carried Word template exceeds the paragraph limit.', 'docx_template_invalid');
  let runs = 0; const seen = new Set();
  for (const p of style.paragraphs) {
    if (typeof p.text !== 'string' || !Array.isArray(p.runs)) return fail('Invalid Word style binding.', 'docx_template_invalid');
    let end = 0;
    for (const r of p.runs) {
      if (++runs > DOCX_LIMITS.elements || !Number.isSafeInteger(r.from) || !Number.isSafeInteger(r.to) ||
          r.from < end || r.to < r.from || r.to > p.text.length || typeof r.pr !== 'string')
        return fail('Invalid Word character style binding.', 'docx_template_invalid');
      end = r.to;
    }
    for (const [kind, value] of [['pPr', p.pr], ...p.runs.map(r => ['rPr', r.pr])])
      if (value && !seen.has(kind + value)) {
        wordPart('<w:' + kind + ' xmlns:w="' + NS.w[0] + '" xmlns:w14="' + NS.w14[0] + '">' + value + '</w:' + kind + '>', kind); seen.add(kind + value);
      }
  }
  if (style.looks !== undefined) admitTableLooks(style.looks);
  if (style.pages !== undefined) admitWordPages(style.pages);
  for (const look of Object.values(style.notes || {})) {
    if (!look || typeof look.pr !== 'string' || typeof look.ref !== 'string' || !['', ' ', '\t'].includes(look.gap) ||
      look.whole !== undefined && (!Array.isArray(look.whole) || look.whole.some(row => !Array.isArray(row) || typeof row[0] !== 'string' || typeof row[1] !== 'string'))) return fail('Invalid Word note look.', 'docx_template_invalid');
    for (const [kind, value] of [['pPr', look.pr], ['rPr', look.ref]]) if (value) wordPart(value.replace('<w:' + kind, '<w:' + kind + ' xmlns:w="' + NS.w[0] + '" xmlns:w14="' + NS.w14[0] + '"'), kind);
  }
  if (style.contents !== undefined) admitWordContents(style.contents, style.paragraphs);
  if (style.fields !== undefined) admitWordFields(style.fields);
  if (style.boxes !== undefined) admitWordBoxes(style.boxes);
  if (style.tables !== undefined) {
    if (!Array.isArray(style.tables) || style.tables.length > DOCX_LIMITS.paragraphs)
      return fail('The carried Word template exceeds the table limit.', 'docx_template_invalid');
    for (const tbl of style.tables) {
      if (!tbl || !Array.isArray(tbl.cols) || !tbl.cols.length || tbl.cols.length > DOCX_LIMITS.tableColumns ||
          tbl.cols.some(w => !Number.isSafeInteger(w) || w <= 0 || w > 3168000))
        return fail('Invalid Word table column width.', 'docx_template_invalid');
    }
  }
  return style;
}
function readWordSidecar(source) {
  source = wordRecordLast(source);
  const at = wordRecordAt(source, '\n\n');
  if (at < 0) return {body: source, record: null};
  const offset = markdownBodyOffset(source), line = source.slice(offset, at + 2).split('\n').length - 1;
  if (at + 2 < offset || !markdownParser().parse(source.slice(offset), {}).some(token =>
      token.type === 'html_block' && token.level === 0 && token.map?.[0] === line)) return {body: source, record: null};
  const tail = source.slice(at + WORD_SIDECAR.length).trimEnd() + '\n';
  if (!tail.endsWith('\n-->\n') || tail.length > ARCHIVE_LIMITS.bytes) return fail('The Word sidecar is incomplete.', 'docx_sidecar_invalid');
  let record;
  try { record = JSON.parse(recordText(tail.slice(0, -5))); } catch (_) { return fail('The Word sidecar is invalid.', 'docx_sidecar_invalid'); }
  if (!record || typeof record !== 'object' || Array.isArray(record)) return fail('The Word sidecar is invalid.', 'docx_sidecar_invalid');
  if (at < offset) delete record.review;
  const from = Math.max(at, offset);
  return {body: wordSplice(source, from, source.slice(from), ''), record};
}
function wordSplice(source, pos, removed, inserted) {
  const derived = commentSplices(source, [{pos, removed, inserted}]);
  let next = source.slice(0, pos) + inserted + source.slice(pos + removed.length);
  for (const row of derived) next = next.slice(0, row.pos) + row.inserted + next.slice(row.pos + row.removed.length);
  return next;
}
function writeWordSidecar(body, record) {
  const suffix = WORD_SIDECAR + encodeWordRecord(record) + '\n-->\n';
  const source = wordSplice(body, body.length, '', suffix);
  if (source.length > ARCHIVE_LIMITS.bytes || utf8.encode(source).length > ARCHIVE_LIMITS.bytes) return fail('The Word sidecar exceeds the document limit.');
  return source;
}
function wordRangeShielded(text, from, to, map, length) {
  const range = wordRange(from, to, map, length); if (range || from >= to || map[from] < 0 || map[to - 1] < 0) return range;
  for (let i = from, next = map[from]; i < to; i++) if (map[i] === next) next++; else if (map[i] >= 0 || text[i] !== '\\') return null;
  return [map[from], map[to - 1] + 1];
}
function wordRangeNear(text, from, to, map, saved, before) {
  const lost = (from, to) => { for (let i = from; i < to; i++) if (!/\s/.test(text[i]) && !(text[i] === '\\' && /[!-/:-@[-`{-~]/.test(text[i + 1] || ''))) return false; return true; };
  let first = from, last = to;
  while (first < last && map[first] < 0) first++;
  while (last > first && map[last - 1] < 0) last--;
  if (!lost(from, first) || !lost(last, to)) return null;
  if (first < last) {
    const range = wordRangeShielded(text, first, last, map, saved.length) || [map[first], map[last - 1] + 1], bare = text => text.replace(/\s+/g, ' ').replace(/\\(?=[!-/:-@[-`{-~])/g, '');
    return range[0] < range[1] && bare(saved.slice(...range)) === bare(text.slice(first, last)) ? {from: range[0], to: range[1], before} : null;
  }
  let left = from, right = to;
  while (left > 0 && map[left - 1] < 0) left--;
  while (right < text.length && map[right] < 0) right++;
  const at = left ? map[left - 1] + 1 : 0, next = right < text.length ? map[right] : saved.length;
  if (!lost(left, from) || !lost(to, right) || !/^\s*$/.test(saved.slice(at, next))) return null;
  if (before) {
    const gap = (from, to) => text.slice(from, to).includes('\n') ? text.slice(from, to) : ' ';
    if (left < from && /\S/.test(saved.slice(at - 1, at)) && /^\S/.test(before)) before = gap(left, from) + before;
    if (right > to && /\S/.test(saved.slice(at, at + 1)) && /\S$/.test(before)) before += gap(to, right);
  }
  return {from: at, to: at, before};
}
function wordRangeEmptied(text, from, to, map, saved, before, emptied) {
  if (from !== to || !before.trim()) return null;
  const bare = /^[ \t>]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)*(?:#{1,6}[ \t]+)?$/, empty = part => part.split('\n').every(line => bare.test(line) || !line.trim() || /^[-*+]$|^\d{1,9}[.)]$|^#{1,6}$/.test(line.trim()));
  const start = text.lastIndexOf('\n', from - 1) + 1, sign = text.slice(start, from), first = !emptied.has(start);
  let end = text.indexOf('\n', from); if (end < 0) end = text.length;
  if (!sign.trim() || !bare.test(sign) || text.slice(from, end).trim()) return null;
  let left = start, right = end;
  while (left > 0 && (map[left - 1] < 0 || /\s/.test(text[left - 1]))) left--;
  if (left && empty(text.slice(left, start))) {
    emptied.add(start);
    const gap = /\n\s*$/.exec(text.slice(left, start))?.[0] || '\n', at = map[left - 1] + 1;
    return {from: at, to: at, before: (first ? gap + sign : '') + before};
  }
  while (right < text.length && (map[right] < 0 || /\s/.test(text[right]))) right++;
  if (left || right >= text.length || !first) return null;
  const line = text.lastIndexOf('\n', right - 1) + 1;
  if (!empty(text.slice(end, line)) || map[line] < 0) return null;
  emptied.add(start);
  return {from: map[line], to: map[line], before: sign + before + /^\s*/.exec(text.slice(end))[0]};
}
export function wordReview(source) {
  const {body, record} = readWordSidecar(String(source)), pending = record?.review;
  if (!pending) return {body, base: body, changes: []};
  if (typeof pending.source !== 'string' || !Array.isArray(pending.changes) || pending.changes.length > DOCX_LIMITS.elements)
    return fail('The Word review is invalid.', 'docx_revision_invalid');
  const ids = new Set(); let end = 0;
  for (const row of pending.changes) {
    if (!row || typeof row.id !== 'string' || ids.has(row.id) || !Number.isSafeInteger(row.from) || !Number.isSafeInteger(row.to) ||
        row.from < end || row.to < row.from || row.to > pending.source.length || typeof row.before !== 'string' ||
        typeof row.author !== 'string' || row.author.length > 256 || row.date && !validCommentDate(row.date))
      return fail('The Word review contains an invalid range.', 'docx_revision_invalid');
    end = row.to; ids.add(row.id);
  }
  const changes = standingChanges(pending.changes, pending.source, body).map(row => ({...row, conflict: row.conflict === true}));
  let base = body;
  for (const row of changes.slice().reverse()) if (!row.conflict) base = wordSplice(base, row.from, base.slice(row.from, row.to), row.before);
  return {body, base, changes};
}
export function decideWordChange(source, id, accept) {
  const {record} = readWordSidecar(source), review = wordReview(source), row = review.changes.find(row => row.id === id);
  if (!row || review.changes.some(row => row.conflict)) return fail('This Word change overlaps a later edit. Undo that edit before deciding it.', 'docx_revision_conflict');
  const mine = review.changes.filter(other => changeOf(other.id) === changeOf(id));
  let body = review.body, changes = review.changes.map(({conflict, ...other}) => other);
  for (const part of mine.reverse()) {
    const at = changes.findIndex(other => other.id === part.id), shift = accept ? 0 : part.before.length - (part.to - part.from);
    if (!accept) body = wordSplice(body, part.from, body.slice(part.from, part.to), part.before);
    changes = changes.flatMap((other, index) => index === at ? [] : [other.from > part.to || other.from === part.to && (part.from !== part.to || index > at)
      ? {...other, from: other.from + shift, to: other.to + shift} : other]);
  }
  return writeWordSidecar(body, {...record, review: {source: body, changes}});
}
function stripDecorativeLinkUnderline(record) {
  const hits = [...record.text.matchAll(/\[<u>((?:(?!<\/u>)[\s\S])*?)<\/u>\]\(/g)];
  for (const hit of hits.reverse()) {
    const openAt = hit.index + 1, closeAt = openAt + 3 + hit[1].length;
    record.text = record.text.slice(0, openAt) + hit[1] + record.text.slice(closeAt + 4);
    for (const edge of record.edges.values()) for (const key of ['S', 'E']) {
      const pos = edge[key];
      edge[key] = pos > closeAt ? pos - 7 : pos > openAt ? pos - 3 : pos;
    }
  }
}
function joinRevisedLooks(pages, token) {
  const mark = token('0S').replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replaceAll('0S', '\\d+[SE]');
  const marks = '(?:' + mark + ')*', ids = text => [...text.matchAll(new RegExp(mark, 'g'))].map(hit => /\d+[SE](?=\uFFFE)/.exec(decodeURIComponent(hit[0]))[0]);
  pages = pages.map(page => page.replace(/<mark ([^>]+)>((?:(?!<\/?mark\b)[^])*)<\/mark>/g, '<marked $1>$2</marked>'));
  for (const look of ['mark', 's', 'strong', 'em', 'strong', 's', 'mark']) {
    const met = new RegExp('</' + look + '>((?:' + mark + ')+)<' + look + '>', 'g'), parted = new RegExp('</' + look + '>(' + marks + ')</p><p( [^>]*)?>(' + marks + ')<' + look + '>', 'g');
    for (const [one, other] of [[0, 1], [1, 0]]) {
      const apart = new Set([...pages[other].matchAll(parted)].map(hit => hit[1] + hit[3])), through = new Set([...pages[one].matchAll(met)].map(hit => hit[1]).filter(row => apart.has(row)));
      if (!through.size) continue;
      pages[one] = pages[one].replace(met, (whole, between) => through.has(between) ? between : whole);
      pages[other] = pages[other].replace(parted, (whole, before, look2, after) => through.has(before + after) ? before + '</' + look + '></p><p' + (look2 || '') + '><' + look + '>' + after : whole);
    }
    const seam = new RegExp('</' + look + '>(' + marks + ')<' + look + '>', 'g'), loose = new Set();
    for (let more = true; more;) {
      more = false;
      for (const page of pages) {
        const held = new Set();
        for (const hit of page.matchAll(seam)) { const rows = ids(hit[1]); if (rows.every(row => !loose.has(row.slice(0, -1)))) rows.forEach(row => held.add(row)); }
        for (const row of held) { const id = row.slice(0, -1); if (!(held.has(id + 'S') && held.has(id + 'E'))) { loose.add(id); more = true; } }
      }
      const both = pages.map(page => new Set([...page.matchAll(seam)].flatMap(hit => ids(hit[1])).map(row => row.slice(0, -1)).filter(id => !loose.has(id))));
      for (const id of new Set(both.flatMap(set => [...set]))) if (!both.every(set => set.has(id))) { loose.add(id); more = true; }
    }
    pages = pages.map(page => page.replace(seam, (whole, between) => ids(between).every(row => !loose.has(row.slice(0, -1))) ? between : whole));
  }
  const open = look => sourceToken('<' + look + '>'), close = look => sourceToken('</' + look + '>');
  for (const look of ['strong', 'em', 's', 'mark']) {
    const touching = new RegExp('(?<![ \\t\\n])</' + look + '>(' + '(?:' + mark + ')+)<' + look + '>(?![ \\t\\n])([^]*?)</' + look + '>', 'g');
    pages = pages.map(page => page.replace(touching, (whole, between, words) => '</' + look + '>' + between + open(look) + words + close(look)));
  }
  return pages.map(page => page.replace(/(<\/?mark)ed\b/g, '$1'));
}
export function finishDocxMarkdown(source, result, options = {}) {
  if (typeof result?.canonical === 'string') return result.canonical;
  const detailsOpen = result?.detailsOpen, restoreDetails = text => detailsOpen && /^\uFFFERapierWordDetailsOpen\uFFFFx*$/.test(detailsOpen.marker)
    ? text.replace(new RegExp('<details>(\\n[ \\t>]*<summary>)' + detailsOpen.marker, 'g'), (_, summary) => '<details open>' + summary) : text;
  const fences = result?.mathFences, unguard = text => fences && /^\uFFFERapierWordMathFence\uFFFFx*$/.test(fences.marker) &&
    Array.isArray(fences.tails) && fences.tails.length > 0 && fences.tails.length <= DOCX_LIMITS.elements && fences.tails.every(tail => typeof tail === 'string' && /^[ \t]+$/.test(tail))
    ? text.replace(new RegExp('[ \\t]*\\n[ \\t>]*' + fences.marker + '(\\d+)' + fences.marker, 'g'), (whole, index) => fences.tails[Number(index)] ?? whole) : text;
  const opened = text => text.replace(/^(\s*)---(?=[ \t]*(?:\n|$))/, '$1***');
  source = opened(restoreDetails(unguard(source)));
  if (typeof options.convertHtml === 'function') {
    const convert = options.convertHtml;
    options = {...options, convertHtml: html => opened(restoreDetails(unguard(convert(html))))};
  }
  const strip = text => {
    const edges = new Map(), marker = result.review?.marker;
    if (!marker) return {text, edges};
    const noted = result.comments?.marker;
    if (noted) text = text.replace(new RegExp(noted + '[^\\uFFFE\\uFFFF]*[SE]' + noted, 'g'), '');
    let clean = '', cursor = 0;
    const pattern = new RegExp(marker + '(\\d+)([SE])' + marker, 'g');
    for (const hit of text.matchAll(pattern)) {
      clean += text.slice(cursor, hit.index);
      const range = edges.get(hit[1]) || {}; if (range[hit[2]] != null) return fail('Repeated Word revision boundary.', 'docx_revision_invalid');
      range[hit[2]] = clean.length; edges.set(hit[1], range); cursor = hit.index + hit[0].length;
    }
    return {text: clean + text.slice(cursor), edges};
  };
  if (result.review && typeof options.convertHtml !== 'function') throw new TypeError('docx_review_writer_required');
  const accepted = strip(result.review ? options.convertHtml(result.review.acceptedHtml) + '\n' : source), finish = text => finishDocxText(text, result, options);
  const before = typeof result.base === 'string' ? wordRecordAt(result.base, '\n\n') : -1, ended = before < 0 ? '' : result.base.slice(before);
  const project = text => {
    let body = text;
    if (result.wordStyle) {
      const frame = frontMatterFrame(body), field = 'word-template: ' + JSON.stringify(result.wordStyle.name.replace(/[\r\n]/g, ' ')) + '\n';
      if (!/^word-template:/m.test(frame.closing ? body.slice(0, frame.closing.start) : ''))
        body = frame.closing ? body.slice(0, frame.closing.start) + field + body.slice(frame.closing.start) : '---\n' + field + '---\n\n' + body;
    }
    body = finish(body);
    return ended ? body.split(ended).reduce((text, rest) => text + (rest.trim() && '\n') + rest) : body;
  };
  let body = project(source);
  const styleSource = text => { const {record: comments} = parseComments(text); return unpictured(comments ? text.slice(0, comments.start) + text.slice(comments.end) : text); };
  const record = {...(result.wordStyle ? {style: {...result.wordStyle, source: styleSource(body)}} : {}), ...(result.tracking && !result.wordStyle ? {tracking: true} : {})};
  if (result.review) {
    if (typeof options.convertHtml !== 'function') throw new TypeError('docx_review_writer_required');
    const rejected = strip(options.convertHtml(result.review.html) + '\n');
    const clone = record => ({text: record.text, edges: new Map([...record.edges].map(([id, edge]) => [id, {S: edge.S, E: edge.E}]))});
    const acceptedOriginal = clone(accepted), rejectedOriginal = clone(rejected);
    const emptyParagraphs = (one, other) => {
      for (const [id, edge] of one.edges) {
        if (edge.S !== edge.E) continue;
        const peer = other.edges.get(id);
        if (!peer) {
          if (one.text.slice(edge.S - 2, edge.S) === '\n\n' && one.text.slice(edge.E, edge.E + 2) === '\n\n') {
            const at = edge.S - 2;
            one.text = one.text.slice(0, at) + one.text.slice(at + 2);
            for (const row of one.edges.values()) for (const key of ['S','E']) if (row[key] > at) row[key] -= Math.min(2, row[key] - at);
          }
          continue;
        }
        if ([...one.edges].some(([next, row]) => next !== id && row.S === edge.S && row.E === edge.E &&
            (other.edges.get(next)?.E > peer.E || other.edges.get(next)?.E === peer.E && other.edges.get(next)?.S > peer.S))) continue;
        let at = -1;
        if ((edge.S === 0 || one.text.slice(edge.S - 2, edge.S) === '\n\n') &&
            one.text.slice(edge.E, edge.E + 2) === '\n\n' && other.text.slice(peer.E, peer.E + 2) === '\n\n') {
          at = edge.E; peer.E += 2;
        } else if (one.text.slice(edge.S - 2, edge.S) === '\n\n' && /^\n?$/.test(one.text.slice(edge.E)) &&
            other.text.slice(peer.S - 2, peer.S) === '\n\n') { at = edge.S - 2; peer.S -= 2; }
        if (at < 0) continue;
        one.text = one.text.slice(0, at) + one.text.slice(at + 2);
        for (const row of one.edges.values()) for (const key of ['S','E']) if (row[key] > at) row[key] -= Math.min(2, row[key] - at);
      }
    };
    let unkept = 0;
    const place = (text, near = false) => {
      const accepted = clone(acceptedOriginal), rejected = clone(rejectedOriginal);
      emptyParagraphs(accepted, rejected); emptyParagraphs(rejected, accepted);
      if (!text.includes('<u>')) { stripDecorativeLinkUnderline(accepted); stripDecorativeLinkUnderline(rejected); }
      const map = alignedText(accepted.text, text), emptied = new Set(), signed = new Set(), given = new Set();
      const signAt = (text, at) => { const start = text.lastIndexOf('\n', at - 1) + 1, sign = text.slice(start, at); return /^[ \t>]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)*(?:#{1,6}[ \t]+)?$/.test(sign) ? {start, sign} : null; };
      const led = at => { const start = accepted.text.lastIndexOf('\n', at - 1) + 1, sign = /^[ \t>]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)*(?:#{1,6}[ \t]+)?/.exec(accepted.text.slice(start, at))[0]; return !!sign && !brought(accepted, start); };
      const shielded = at => at < accepted.text.length && map[at] < 0 && accepted.text[at] === '\\' ? at + 1 : at;
      const brought = (record, start) => [...record.edges.values()].some(edge => edge.S < start && edge.E > start), kind = sign => sign.replace(/\d+/g, '1');
      const changes = [];
      for (const row of result.review.changes) {
        const a = accepted.edges.get(row.id), b = rejected.edges.get(row.id);
        if (!a || !b || b.E < b.S) { if (!near) return null; unkept++; continue; }
        const before = rejected.text.slice(b.S, b.E), from = shielded(a.S), to = shielded(a.E), exact = from === to && from > a.S && map[from] >= 0 ? [map[from], map[from]] : wordRangeShielded(accepted.text, from, to, map, text.length);
        const at = exact ? {from: exact[0], to: exact[1], before} : near && (wordRangeNear(accepted.text, a.S, a.E, map, text, before) ||
          wordRangeEmptied(accepted.text, a.S, a.E, map, text, before, emptied));
        if (!at) { if (!near) return null; unkept++; continue; }
        const now = exact && signAt(accepted.text, a.S), then = now && signAt(rejected.text, b.S);
        if (then && !signed.has(now.start) && !given.has(then.start) && !brought(rejected, then.start)) {
          signed.add(now.start);
          const behind = text.slice(at.from - now.sign.length, at.from) === now.sign && !brought(accepted, now.start);
          if (kind(now.sign) === kind(then.sign)) given.add(then.start);
          else if (behind) { at.from -= now.sign.length; at.before = then.sign + before; given.add(then.start); }
        }
        const ends = exact && !before && a.E > a.S && !led(a.S) && signAt(accepted.text, a.E), stays = ends && ends.start > a.S && signAt(rejected.text, b.S);
        if (stays?.sign && !given.has(stays.start) && !brought(rejected, stays.start) && kind(stays.sign) === kind(ends.sign) && text.slice(at.to - ends.sign.length, at.to) === ends.sign) at.to -= ends.sign.length;
        if (exact || at.from < at.to || at.before) changes.push([{...row, ...at}, b.S]);
      }
      let reach = -1;
      const rows = changes.sort(([a, x], [b, y]) => a.from - b.from || a.to - b.to || x - y).map(([row]) => row)
        .filter(row => { const gone = row.from === row.to && !row.before && row.from < reach; reach = Math.max(reach, row.to); return !gone; });
      const goesOn = /^\n(?!1[.)])\d{1,9}[.)][ \t]/, plain = () => /^[^\s\d>|<#*+-]|^\*\*|^\d+[^\d.)]/.test(line);
      let line = '', cursor = 0; const more = part => { const cut = part.lastIndexOf('\n'); line = cut < 0 ? line + part : part.slice(cut + 1); };
      for (const row of rows) {
        more(text.slice(cursor, row.from)); if (plain() && goesOn.test(row.before)) row.before = '\n' + row.before;
        more(row.before); cursor = row.to; if (plain() && goesOn.test(text.slice(row.to, row.to + 13))) { row.before += '\n'; line = ''; }
      }
      return rows;
    };
    let changes = place(body);
    if (!changes && typeof result.base === 'string') {
      const saved = result.base;
      result.base = undefined;
      let plain = null, retry = null;
      try { plain = project(source); retry = place(plain); }
      finally { result.base = saved; }
      const hybrid = retry && scopeReviewCustody(body, plain, retry);
      const scoped = hybrid && place(hybrid);
      if (scoped) { body = hybrid; changes = scoped; if (record.style) record.style.source = styleSource(body); }
    }
    changes ||= place(body, true);
    if (changes.length) record.review = {source: body, changes};
    unkept += result.review.looks;
    if (unkept) result.warnings?.push(changes.length ? unkept + ' of ' + (result.review.changes.length + result.review.looks) + " tracked changes couldn't be kept."
      : 'Version history removed.');
  }
  return Object.keys(record).length ? writeWordSidecar(body, record) : body;
}

function nativeWordDocument(source) {
  const root = xmlParser().parseFromString(source, 'application/xml').documentElement;
  if (!is(root, 'w', 'document')) return fail('Invalid native Word projection.', 'docx_review_projection');
  declareWord(root, BOX_NS_PAIRS);
  return root;
}
const wordParagraphs = root => Array.from(activeDescendants(root, 'w', 'p'));
const wordOpen = node => '<' + node.nodeName + Array.from(node.attributes, a => ' ' + a.name + '="' + escape(a.value) + '"').join('') + '>';
const undeclared = node => { for (const [name] of BOX_NS_PAIRS) node.removeAttribute('xmlns:' + name); return node; };
const wordParagraphNode = inner => undeclared(xmlParser().parseFromString('<w:p' + BOX_NS_DECL + '>' + inner + '</w:p>', 'application/xml').documentElement);
const shownText = row => row.shown ?? row.text ?? wordText(row);
const wordStream = rows => rows.map(shownText).join('\u2029');
function wordMatches(before, after) {
  const a = wordStream(before), b = wordStream(after), map = alignedText(a, b), targets = [];
  let offset = 0;
  for (let index = 0; index < after.length; index++) {
    const size = shownText(after[index]).length;
    targets.push({from: offset, to: offset + size, index}); offset += size + 1;
  }
  const matches = new Map(), quality = new Map(); offset = 0;
  for (let index = 0; index < before.length; index++) {
    const size = shownText(before[index]).length, scores = new Map();
    for (let i = offset; i <= offset + size; i++) if (map[i] >= 0) {
      let lo = 0, hi = targets.length;
      while (lo < hi) { const mid = (lo + hi) >>> 1; if (targets[mid].to < map[i]) lo = mid + 1; else hi = mid; }
      const target = targets[lo];
      if (target) scores.set(target.index, (scores.get(target.index) || 0) + 1);
    }
    const best = [...scores].sort((a, b) => b[1] - a[1])[0];
    if (best && best[1] > (quality.get(best[0]) || 0)) { matches.set(best[0], index); quality.set(best[0], best[1]); }
    offset += size + 1;
  }
  return completeParagraphMatches(matches, before.length, after.length);
}
const noteMark = (kind, ref = '<w:rPr><w:vertAlign w:val="superscript"/></w:rPr>', gap = ' ') => '<w:r>' + ref + '<w:' + kind + 'Ref/></w:r>' + (gap && tXml(gap));
function wordNoteLook(records, kind) {
  for (const record of records.values()) {
    const first = child(record, 'w', 'p'), mark = first && [...activeDescendants(first, 'w', kind + 'Ref')][0], {text, pr, runs} = first ? wordParagraph(first) : {};
    if (mark) return {pr, ref: wordXml(child(mark.parentNode, 'w', 'rPr')), gap: /^[ \t]?/.exec(text)[0], ...(runs.length ? {} : {gap: ' '})};
  }
  return null;
}
const noteWords = note => [...activeDescendants(note, 'w', 'p')].map(node => wordParagraph(node).text).join('\n').replace(/\s+/g, ' ').trim();
function restoreWordNotes(xml, kind, look) {
  const root = xmlParser().parseFromString(xml, 'application/xml').documentElement;
  declareWord(root, BOX_NS_PAIRS);
  const whole = [...look.whole || []];
  for (const note of children(root, 'w', kind)) {
    const at = attr(note, 'w', 'type') ? -1 : whole.findIndex(([words]) => words === noteWords(note));
    if (at >= 0) { note.replaceChildren(...wholeNode(whole.splice(at, 1)[0][1], kind).children); continue; }
    if (!attr(note, 'w', 'type')) for (const node of children(note, 'w', 'p')) {
    const pr = child(node, 'w', 'pPr'); if (child(pr, 'w', 'pStyle') || child(pr, 'w', 'numPr')) continue;
    child(pr, 'w', 'spacing')?.remove();
    const rest = Array.from(node.children).filter(part => part !== pr), marked = rest[0] && child(rest[0], 'w', kind + 'Ref');
    node.parentNode.replaceChild(wordParagraphNode(propertyDelta(look.pr, '', wordXml(pr), 'pPr') + (marked ? noteMark(kind, look.ref, look.gap) : '') + rest.slice(marked ? 2 : 0).map(wordXml).join('')), node);
    }
  }
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' + wordXml(root);
}
const PROPERTY_ORDER = {pPr: 'pStyle keepNext keepLines pageBreakBefore framePr widowControl numPr suppressLineNumbers pBdr shd tabs suppressAutoHyphens kinsoku wordWrap overflowPunct topLinePunct autoSpaceDE autoSpaceDN bidi adjustRightInd snapToGrid spacing ind contextualSpacing mirrorIndents suppressOverlap jc textDirection textAlignment textboxTightWrap outlineLvl divId cnfStyle rPr sectPr pPrChange'.split(' '),
  rPr: 'rStyle rFonts b bCs i iCs caps smallCaps strike dstrike outline shadow emboss imprint noProof snapToGrid vanish webHidden color spacing w kern position sz szCs highlight u effect bdr shd fitText vertAlign rtl cs em lang eastAsianLayout specVanish oMath rPrChange'.split(' ')};
function propertyDelta(original, before, after, kind) {
  const read = source => source ? wordPart('<w:' + kind + ' xmlns:w="' + NS.w[0] + '" xmlns:w14="' + NS.w14[0] + '">' + source + '</w:' + kind + '>', kind).firstElementChild : null;
  const key = node => node.namespaceURI + ':' + node.localName;
  const entries = node => new Map(Array.from(node?.children || [], child => [key(child), wordXml(child)]));
  const old = entries(read(original)), base = entries(read(before)), now = entries(read(after));
  for (const row of [base, now]) for (const name of ['bidi', 'rtl']) if (/ w:val="0"/.test(row.get(NS.w[0] + ':' + name))) row.delete(NS.w[0] + ':' + name);
  const attributes = xml => new Map(Array.from(read(xml)?.attributes || [], a => [a.name, a.value]).filter(([name]) => !name.startsWith("xmlns")));
  const spacing = (name, original, before, after) => {
    const merged = attributes(original), was = attributes(before), next = attributes(after);
    for (const key of new Set([...was.keys(), ...next.keys()])) {
      if (was.get(key) === next.get(key)) continue;
      if (next.has(key)) merged.set(key, next.get(key)); else merged.delete(key);
    }
    return merged.size ? '<' + name + [...merged].map(([key, value]) => ' ' + key + '="' + escape(value) + '"').join('') + '/>' : null;
  };
  for (const name of new Set([...base.keys(), ...now.keys()])) {
    if (base.get(name) === now.get(name)) continue;
    if (name === NS.w[0] + ':spacing' && old.has(name) && base.has(name) && now.has(name)) {
      const merged = spacing('w:spacing', old.get(name), base.get(name), now.get(name));
      if (merged) old.set(name, merged); else old.delete(name);
      continue;
    }
    if (now.has(name)) old.set(name, now.get(name));
    else if (kind === 'rPr' && /:(?:b|i|strike|smallCaps|caps|vanish|rtl)$/.test(name) || /:bidi$/.test(name)) old.set(name, '<w:' + name.slice(name.lastIndexOf(':') + 1) + ' w:val="0"/>');
    else old.delete(name);
  }
  const place = name => { const at = (PROPERTY_ORDER[kind] || []).indexOf(name.slice(name.lastIndexOf(':') + 1)); return name.startsWith(NS.w[0]) && at >= 0 ? at : Infinity; };
  const rows = [...old].map(([name, xml]) => [place(name), xml]).sort(([a], [b]) => a === b ? 0 : a - b);
  return rows.length ? '<w:' + kind + '>' + rows.map(row => row[1]).join('') + '</w:' + kind + '>' : '';
}
function restoreWordStyle(currentXml, baselineXml, house, withGone = false) {
  const current = nativeWordDocument(currentXml), after = wordParagraphs(current), baselineRoot = nativeWordDocument(baselineXml), baseline = wordParagraphs(baselineRoot);
  const original = house.paragraphs;
  let nativeMatches = wordMatches(original, after);
  if (house.boxes?.items?.length && nativeMatches.size * 2 < after.length) {
    const pick = new Map(), usedOrig = new Set(nativeMatches.values());
    let oiStart = 0;
    for (let ai = 0; ai < after.length; ai++) {
      if (nativeMatches.has(ai)) { pick.set(ai, nativeMatches.get(ai)); oiStart = Math.max(oiStart, nativeMatches.get(ai) + 1); continue; }
      const aw = wordText(after[ai]).replace(/[ \t\u00a0]+/g, ' ').trim();
      if (!aw) continue;
      for (let oi = oiStart; oi < Math.min(original.length, oiStart + 64); oi++) {
        if (usedOrig.has(oi)) continue;
        const ow = String(original[oi]?.text || '').replace(/\uFFFC/g, ' ').replace(/[ \t\u00a0]+/g, ' ').trim();
        if (ow === aw) { pick.set(ai, oi); usedOrig.add(oi); oiStart = oi + 1; break; }
      }
    }
    nativeMatches = completeParagraphMatches(pick, original.length, after.length);
  }
  const baselineMatches = wordMatches(baseline, after);
  const ownPage = wordOwnPage(house.styles), twice = [];
  const pageOver = node => { const over = node?.previousElementSibling; return over && is(over, 'w', 'p') && !wordText(over).trim() && attr(child(child(over, 'w', 'r'), 'w', 'br'), 'w', 'type') === 'page' ? over : null; };
  for (let index = 0; index < after.length; index++) {
    const prior = original[nativeMatches.get(index)], node = after[index], baselineNode = baseline[baselineMatches.get(index)] || (withGone && !original[nativeMatches.get(index)]?.text ? node : null);
    if (!prior || prior.added || !baselineNode) continue;
    const actual = wordParagraph(node), projected = wordParagraph(baselineNode), originalMap = alignedText(actual.text, prior.text), baselineMap = alignedText(actual.text, projected.text);
    let at = 0, previous = prior.runs[0]; const properties = new Map();
    const runAt = (rows, pos) => rows.find(row => row.from <= pos && pos < row.to);
    const walk = parent => {
      let xml = '';
      for (const n of parent.children) {
        if (is(n, 'w', 'pPr')) continue;
        if (is(n, 'w', 'r')) {
          const text = wordText(n), start = at; at += text.length;
          const called = child(n, 'w', 'footnoteReference') || child(n, 'w', 'endnoteReference'), caller = called && n.children.length <= 2 && prior.text[originalMap[start]] === '\uFFFC' && runAt(prior.runs, originalMap[start]);
          if (caller) { xml += '<w:r>' + propertyDelta(caller.pr, runAt(projected.runs, baselineMap[start])?.pr || '', wordXml(child(n, 'w', 'rPr')), 'rPr') + wordXml(called) + '</w:r>'; continue; }
          if (Array.from(n.children).some(child => !is(child, 'w') || !['rPr','t','tab','br','cr'].includes(child.localName) ||
              is(child, 'w', 'br') && (attr(child, 'w', 'type') || attr(child, 'w', 'clear')))) { xml += wordXml(n); continue; }
          let buffer = '', props = null;
          const flush = () => { if (buffer) xml += '<w:r>' + props + tXml(buffer).replace(/^<w:r>|<\/w:r>$/g, ''); buffer = ''; if (props !== null) xml += '</w:r>'; };
          for (let i = 0; i < text.length; i++) {
            const first = originalMap[start + i - 1] + 1, next = originalMap[start + i + 1], spaces = text[i] === ' ' && next - first > 1 && /^ +$/.test(prior.text.slice(first, next));
            for (let k = spaces ? first : originalMap[start + i], end = spaces ? next : k + 1; k < end; k++) {
              const origin = runAt(prior.runs, k) || previous, base = runAt(projected.runs, baselineMap[start + i]);
              const values = [origin?.pr || '', base?.pr ?? projected.runs.at(-1)?.pr ?? '', wordXml(child(n, 'w', 'rPr'))], key = JSON.stringify(values);
              if (!properties.has(key)) properties.set(key, propertyDelta(...values, 'rPr'));
              const pr = properties.get(key);
              if (pr !== props) { if (props !== null) flush(); props = pr; }
              buffer += text[i]; previous = origin;
            }
          }
          if (props !== null) flush();
          if (!text) xml += wordXml(n);
        } else if (n.children.length && !is(n, 'm')) xml += wordOpen(n) + walk(n) + '</' + n.nodeName + '>';
        else xml += wordXml(n);
      }
      return xml;
    };
    const page = pageOver(baselineNode) && ownPage(prior.pr), over = page && pageOver(node);
    if (over) twice.push(over); else if (page) actual.pr = (actual.pr || '<w:pPr></w:pPr>').replace('</w:pPr>', '<w:pageBreakBefore w:val="0"/></w:pPr>');
    const inner = propertyDelta(prior.pr, projected.pr, actual.pr, 'pPr') + walk(node);
    const replacement = wordParagraphNode(inner);
    node.parentNode.replaceChild(replacement, node);
  }
  if (house.pages) restoreWordPages(current, baselineRoot, house, nativeMatches);
  if (house.looks) restoreTableLooks(current, baselineRoot, house, nativeMatches, wordMatches(original, baseline));
  else if (Array.isArray(house.tables) && house.tables.length) {
    const bodyNode = child(current, 'w', 'body');
    const dataTables = children(bodyNode, 'w', 'tbl').filter(tbl => {
      const trs = children(tbl, 'w', 'tr');
      if (trs.length === 1 && children(trs[0], 'w', 'tc').length === 1) {
        const tblPr = child(tbl, 'w', 'tblPr');
        if (child(tblPr, 'w', 'tblpPr')) return false;
        const borders = child(tblPr, 'w', 'tblBorders');
        if (borders && val(child(borders, 'w', 'top')) === 'nil' && val(child(borders, 'w', 'bottom')) === 'nil') return false;
      }
      return true;
    });
    let cursor = 0;
    for (const tbl of dataTables) {
      const grid = child(tbl, 'w', 'tblGrid');
      const existingCols = children(grid, 'w', 'gridCol');
      if (!grid || !existingCols.length) continue;
      let spec = null;
      for (let j = cursor; j < house.tables.length; j++) {
        if (house.tables[j].cols.length === existingCols.length) { spec = house.tables[j]; cursor = j + 1; break; }
      }
      if (!spec) continue;
      existingCols.forEach((col, i) => col.setAttributeNS(NS.w[0], 'w:w', String(spec.cols[i])));
      for (const tr of children(tbl, 'w', 'tr')) {
        let colAt = whole(val(child(child(tr, 'w', 'trPr'), 'w', 'gridBefore')), 0, 0, DOCX_LIMITS.tableColumns);
        for (const tc of children(tr, 'w', 'tc')) {
          const tcPr = child(tc, 'w', 'tcPr'), span = whole(val(child(tcPr, 'w', 'gridSpan')), 1, 1, DOCX_LIMITS.tableColumns);
          const tcW = child(tcPr, 'w', 'tcW');
          if (tcW && colAt + span <= spec.cols.length) {
            let sum = 0;
            for (let s = 0; s < span; s++) sum += spec.cols[colAt + s];
            tcW.setAttributeNS(NS.w[0], 'w:w', String(sum));
            tcW.setAttributeNS(NS.w[0], 'w:type', 'dxa');
          }
          colAt += span;
        }
      }
    }
  }
  for (const node of twice) node.remove();
  return wordXml(current);
}
function wordOwnPage(styleXml) {
  const styles = new Map(children(wordPart(styleXml, 'styles'), 'w', 'style').map(node => [attr(node, 'w', 'styleId'), child(node, 'w', 'pPr') || node]));
  return source => {
    let pr = source && wordPart(source.replace('<w:pPr', '<w:pPr' + BOX_NS_DECL), 'pPr'), said, left = 32;
    while (pr && said === undefined && left--) {
      said = on(child(pr, 'w', 'pageBreakBefore'));
      pr = styles.get(val(child(pr, 'w', 'pStyle') || child(is(pr, 'w', 'pPr') ? pr.parentNode : pr, 'w', 'basedOn')));
    }
    return said === true;
  };
}
function wordTemplateProjection(xml, source) {
  const settings = readDocumentSettings(source);
  if (settings.mainfont || settings.defaultfont || [...documentFontUsage(source).keys()].some(isSansFamily)) return xml;
  return xml.replace(/<w:rFonts\b[^>]*\/>/g, tag =>
    ['ascii','hAnsi','eastAsia','cs'].every(name => tag.includes('w:' + name + '="' + SANS_FAMILY + '"')) ? '' : tag);
}
const WORD_SETTINGS = 'embedTrueTypeFonts saveSubsetFonts mirrorMargins alignBordersAndEdges bordersDoNotSurroundHeader bordersDoNotSurroundFooter gutterAtTop trackRevisions doNotTrackMoves doNotTrackFormatting documentProtection defaultTabStop autoHyphenation consecutiveHyphenLimit hyphenationZone doNotHyphenateCaps evenAndOddHeaders bookFoldRevPrinting bookFoldPrinting bookFoldPrintingSheets drawingGridHorizontalSpacing drawingGridVerticalSpacing displayHorizontalDrawingGridEvery displayVerticalDrawingGridEvery doNotUseMarginsForDrawingGridOrigin drawingGridHorizontalOrigin drawingGridVerticalOrigin doNotShadeFormData noPunctuationKerning characterSpacingControl printTwoOnOne strictFirstAndLastChars noLineBreaksAfter noLineBreaksBefore footnotePr endnotePr compat themeFontLang clrSchemeMapping decimalSymbol listSeparator'.split(' ');
function keptSettings(root) {
  const copy = root.cloneNode(true);
  for (const node of [...copy.children]) if (node.nodeName !== 'w:' + node.localName || !WORD_SETTINGS.includes(node.localName) || /^(?:embed|saveSubset)/.test(node.localName)) node.remove();
  for (const kind of ['footnotePr', 'endnotePr']) for (const node of [...child(copy, 'w', kind)?.children || []]) if (/^(?:foot|end)note$/.test(node.localName)) node.remove();
  return wordXml(copy);
}
function wordSettingsXml(fonts, hyphenation, kept = '', tracking = false) {
  const rows = new Map(kept ? Array.from(wordPart(kept, 'settings').children, node => [node.localName, wordXml(node)]) : [['compat', '<w:compat>' +
    [['compatibilityMode', 15], ['overrideTableStyleFontSizeAndJustification', 1], ['enableOpenTypeFeatures', 1], ['doNotFlipMirrorIndents', 1], ['differentiateMultirowTableHeaders', 1]]
      .map(([name, value]) => '<w:compatSetting w:name="' + name + '" w:uri="http://schemas.microsoft.com/office/word" w:val="' + value + '"/>').join('') + '</w:compat>']]);
  if (tracking) rows.set('trackRevisions', '<w:trackRevisions/>');
  if (fonts) for (const name of ['embedTrueTypeFonts', 'saveSubsetFonts']) rows.set(name, '<w:' + name + '/>');
  if (hyphenation) for (const [name, value] of [['autoHyphenation'], ['consecutiveHyphenLimit', 2], ['hyphenationZone', 0], ['doNotHyphenateCaps']])
    rows.set(name, '<w:' + name + (value === undefined ? '' : ' w:val="' + value + '"') + '/>');
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:settings xmlns:w="' + NS.w[0] + '">' + WORD_SETTINGS.map(name => rows.get(name) || '').join('') + '</w:settings>';
}
function appendWordNumbering(existing, generated) {
  const root = wordPart(existing, 'numbering'), extra = wordPart(generated, 'numbering'), maps = new Map();
  for (const [kind, attribute] of [['abstractNum','abstractNumId'], ['num','numId']]) {
    const used = new Set(children(root, 'w', kind).map(n => attr(n, 'w', attribute))), ids = new Map();
    let next = 1;
    for (const n of children(extra, 'w', kind)) {
      while (used.has(String(next))) next++;
      const id = String(next++); ids.set(attr(n, 'w', attribute), id); used.add(id);
      n.setAttributeNS(NS.w[0], 'w:' + attribute, id);
    }
    maps.set(kind, ids);
  }
  for (const n of descendants(extra, 'w', 'abstractNumId')) {
    const id = maps.get('abstractNum').get(val(n));
    if (id) n.setAttributeNS(NS.w[0], 'w:val', id);
  }
  const end = child(root, 'w', 'numIdMacAtCleanup'), first = child(root, 'w', 'num') || end;
  for (const n of Array.from(extra.children)) { const next = is(n, 'w', 'abstractNum') ? first : end; next ? root.insertBefore(n, next) : root.appendChild(n); }
  return {xml: wordXml(root), added: [...maps].flatMap(([kind, ids]) => [...ids.values()].map(id => [kind, id])),
    remap: xml => xml.replace(/(<w:numId\b[^>]*\bw:val=")([^"]+)(")/g,
    (whole, before, id, after) => before + (maps.get('num').get(id) || id) + after)};
}
function wordInlineSlice(paragraph, from, to, deleted = false, own = false) {
  if (from === to) return '';
  let at = 0;
  const walk = node => {
    if (is(node, 'w', 'pPr')) return '';
    if (is(node, 'w', 'rPr') || is(node, 'w', 'sdtPr')) return wordXml(node);
    const atom = is(node, 'w') && ['t','delText','tab','br','cr','drawing','pict','object','footnoteReference','endnoteReference'].includes(node.localName) || is(node, 'm', 'oMath');
    if (atom) {
      const text = wordText(node), start = at; at += text.length;
      if (at <= from || start >= to) return '';
      if (is(node, 'w', 't') || is(node, 'w', 'delText')) return '<w:' + (deleted ? 'delText' : 't') + ' xml:space="preserve">' + escape(text.slice(Math.max(0, from - start), to - start)) + '</w:' + (deleted ? 'delText' : 't') + '>';
      if (deleted && (is(node, 'w', 'footnoteReference') || is(node, 'w', 'endnoteReference'))) return own ? '' : fail('Decide changes to note references before exporting Word review.', 'docx_review_note');
      return wordXml(node);
    }
    if (!node.children.length) return !deleted && is(node, 'w') &&
      ['bookmarkStart','bookmarkEnd','commentRangeStart','commentRangeEnd','commentReference'].includes(node.localName) &&
      at >= from && (at < to || to === wordText(paragraph).length && at === to) ? wordXml(node) : '';
    const start = at, value = Array.from(node.children, walk).join('');
    if (at <= from || start >= to) return at === start && value.includes('<w:commentReference') ? wordOpen(node) + value + '</' + node.nodeName + '>' : '';
    return wordOpen(node) + value + '</' + node.nodeName + '>';
  };
  return Array.from(paragraph.children, walk).join('');
}
async function reviewRelationKeys(relsXml, entries) {
  const keys = new Map();
  if (!relsXml) return keys;
  const root = xmlParser().parseFromString(relsXml, 'application/xml').documentElement;
  for (const relation of root.children) {
    const id = relation.getAttribute('Id'), type = relation.getAttribute('Type') || '', target = relation.getAttribute('Target') || '';
    let key = type + '\n' + target;
    if (relation.getAttribute('TargetMode') !== 'External' && type.endsWith('/image')) {
      const path = target.replace(/^\//, '');
      const file = entries.find(row => row.name === 'word/' + path);
      key = type + '\n' + (file ? await sha256(file.bytes) : 'missing');
    }
    keys.set(id, key);
  }
  return keys;
}
function reviewParagraphMarkup(node, spacing = true) {
  return Array.from(child(node, 'w', 'pPr')?.children || [])
    .filter(n => !(is(n, 'w') && ['numPr','sectPr','pStyle','outlineLvl','pageBreakBefore'].includes(n.localName)))
    .filter(n => spacing || !is(n, 'w', 'spacing'))
    .map(wordXml).join('');
}
function paragraphLineMetrics(node) {
  const spacing = child(child(node, 'w', 'pPr'), 'w', 'spacing');
  if (!spacing) return null;
  const line = attr(spacing, 'w', 'line'), rule = attr(spacing, 'w', 'lineRule');
  return line || rule ? (line || '') + '\n' + (rule || '') : null;
}
function reviewAtom(node, relKey) {
  return wordXml(node).replace(/\br:(?:embed|link|id)="([^"]*)"/g, (_, id) => 'r:ref="' + relKey(id) + '"')
    .replace(/ (?:id|name)="[^"]*"/g, '');
}
function wordReviewSigs(paragraph, relKey) {
  const sigs = [];
  const add = (text, sig) => { for (let i = 0; i < text.length; i++) sigs.push(sig); };
  const walk = (node, link, props, meaning = '') => {
    if (is(node, 'w') && ['pPr','rPr','del','moveFrom'].includes(node.localName)) return;
    if (is(node, 'w', 'hyperlink')) {
      const next = [relKey(attr(node, 'r', 'id')), attr(node, 'w', 'anchor') || '', attr(node, 'w', 'tooltip') || ''].join('\n');
      for (const childNode of node.children) walk(childNode, next, props, meaning);
      return;
    }
    if (is(node, 'w', 'sdt') && val(child(child(node, 'w', 'sdtPr'), 'w', 'tag')) === 'rapier-abbreviation') {
      const title = val(child(child(node, 'w', 'sdtPr'), 'w', 'alias')) ?? '';
      for (const childNode of child(node, 'w', 'sdtContent')?.children || []) walk(childNode, link, props, JSON.stringify([meaning, title]));
      return;
    }
    if (is(node, 'w', 'r')) {
      const pr = wordXml(child(node, 'w', 'rPr'));
      for (const childNode of node.children) walk(childNode, link, pr, meaning);
      return;
    }
    if (is(node, 'w', 't') || is(node, 'w', 'delText') || is(node, 'w', 'tab') || is(node, 'w', 'br') || is(node, 'w', 'cr')) {
      add(wordText(node), (props || '') + '\n' + (link || '') + '\n' + meaning);
      return;
    }
    if (is(node, 'w') && ['drawing','pict','object','footnoteReference','endnoteReference'].includes(node.localName) || is(node, 'm', 'oMath') || is(node, 'm', 'oMathPara')) {
      add(wordText(node), (props || '') + '\n' + (link || '') + '\n' + meaning + '\n' + reviewAtom(node, relKey));
      return;
    }
    for (const childNode of node.children || []) walk(childNode, link, props, meaning);
  };
  for (const childNode of paragraph.children) walk(childNode, '', '');
  return sigs;
}
function reviewPlaces(rows, source, projectSource, stream) {
  let name = 'RapierWordPlace'; while (source.includes(name)) name += 'x';
  const project = text => commentProjection(projectSource(text).blocks).text, plain = project(source), direct = alignedText(plain, stream), places = new Map();
  const first = frontMatterFrame(source).closing?.end ?? 0, look = /[ \t]*<!--md-layout:v1[^>]*-->[ \t]*$|[ \t]+$/, lines = [];
  for (let at = 0; at <= source.length;) {
    let end = source.indexOf('\n', at); if (end < 0) end = source.length;
    const line = source.slice(at, end), stop = line.search(look);
    if (at >= first && line.replace(look, '').trim()) lines.push({at, end: at + (stop < 0 ? line.length : stop),
      words: at + /^[ \t>]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+(?:\[[ xX]\][ \t]+)?)*(?:#{1,6}[ \t]+)?(?:<(?:table|thead|tbody|tr|td|th|p|ul|ol|li)\b[^>]*>)*/.exec(line)[0].length});
    at = end + 1;
  }
  const slot = at => {
    let low = 0, high = lines.length;
    while (low < high) { const mid = (low + high) >> 1; if (lines[mid].at <= at) low = mid + 1; else high = mid; }
    const line = lines[low - 1], next = lines[low], here = line && source.indexOf('\n', line.end), inside = line && (here < 0 || at <= here);
    if (inside || !next) return line ? Math.max(line.words, Math.min(at, line.end)) : source.length;
    return next.words;
  };
  const find = (from, to, edge = '') => {
    if (from >= to) return;
    const edges = [];
    for (let i = from; i < to; i++) edges.push([slot(rows[i].from), i, 0], [slot(rows[i].to), i, 1]);
    let marked = '', cursor = 0;
    for (const [at, i, end] of edges.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2])) { marked += source.slice(cursor, at) + edge + '\uFFFE' + name + i + (end ? 'E' : 'S') + '\uFFFF' + edge; cursor = at; }
    let clean = '', at = 0, text = ''; const seen = new Map();
    try { text = project(marked + source.slice(cursor)); } catch {}
    for (const hit of text.matchAll(new RegExp(edge + '\uFFFE' + name + '(\\d+)([SE])\uFFFF' + edge, 'g'))) { clean += text.slice(at, hit.index); seen.set(hit[1] + hit[2], clean.length); at = hit.index + hit[0].length; }
    clean += text.slice(at);
    const blank = [...clean.matchAll(/(?<=^|\u2029)\u00a0(?=\u2029|$)/g)].map(hit => hit.index);
    if (blank.length) {
      for (const [key, value] of seen) seen.set(key, value - blank.filter(at => at < value).length);
      clean = clean.replace(/(?<=^|\u2029)\u00a0(?=\u2029|$)/g, '');
    }
    const bare = text => text.replace(/ +/g, ' ').replace(/ (?=\u2029|$)/g, ''), spaced = clean !== plain && bare(clean) === bare(plain), map = spaced ? alignedText(clean, stream) : direct;
    if (clean !== plain && !spaced) {
      const middle = (from + to) >> 1;
      if (to - from > 1) { find(from, middle); find(middle, to); } else if (!edge) find(from, to, '\u2016');
      return;
    }
    for (let i = from; i < to; i++) {
      const start = seen.get(i + 'S'); let end = seen.get(i + 'E');
      if (start == null || end == null || end < start) continue;
      while (end > start && map[end - 1] < 0 && clean[end - 1] === ' ') end--;
      const a = map[start] >= 0 ? map[start] : start && map[start - 1] >= 0 ? map[start - 1] + 1 : -1, b = end === start ? a : map[end - 1] >= 0 ? map[end - 1] + 1 : -1;
      if (a >= 0 && b >= a) places.set(i, [a, b]);
    }
  };
  if (/[^\s\u2029]/.test(plain)) find(0, rows.length); else rows.forEach((row, i) => places.set(i, [0, 0]));
  return places;
}
const withinLinks = (value, mark) => value.split(/(<w:hyperlink\b[^>]*>|<\/w:hyperlink>)/).map((part, i) => i % 2 || !part ? part : mark(part)).join('');
function reviewedWordXml(currentXml, beforeXml, review, source, projectSource) {
  const current = nativeWordDocument(currentXml), now = wordParagraphs(current), then = wordParagraphs(nativeWordDocument(beforeXml));
  const rows = review.changes, kept = new Set(), was = []; let shift = 0, id = 0;
  const ended = row => row.before.length - (/[^\n]\n$|^\n$/.test(row.before) && /^\n(?!1[.)])\d{1,9}[.)][ \t]/.test(source.slice(row.to, row.to + 13)) ? 1 : 0);
  for (const row of rows) { was.push({from: row.from + shift, to: row.from + shift + ended(row)}); shift += row.before.length - (row.to - row.from); }
  const added = reviewPlaces(rows, source, projectSource, wordStream(now)), taken = reviewPlaces(was, review.base, projectSource, wordStream(then));
  const starts = nodes => { let at = 0; return nodes.map(node => { const start = at; at += wordText(node).length + 1; return start; }); };
  const nowAt = starts(now), thenAt = starts(then);
  const tag = (kind, row) => {
    kept.add(row);
    const {author, date} = rows[row];
    return '<w:' + kind + ' w:id="' + id++ + '" w:author="' + escape(String(author || 'Unattributed').slice(0, 256)) + '"' + (date && validCommentDate(date) ? ' w:date="' + escape(date) + '"' : '');
  };
  const wrap = (kind, value, row) => withinLinks(value, part => tag(kind, row) + '>' + part + '</w:' + kind + '>');
  const properties = (node, kind, row) => {
    const props = (wordXml(child(node, 'w', 'pPr')) || (kind ? '<w:pPr></w:pPr>' : '')).replace(kind === 'del' ? /<w:sectPr\b[\s\S]*?<\/w:sectPr>/ : '', '');
    if (!kind || props.includes('<w:' + kind + ' ')) return props;
    const mark = tag(kind, row) + '/>';
    if (/<w:rPr\b[^>]*\/>/.test(props)) return props.replace(/<w:rPr\b[^>]*\/>/, '<w:rPr>' + mark + '</w:rPr>');
    return /<w:rPr\b[^>]*>/.test(props) ? props.replace(/<w:rPr\b[^>]*>/, whole => whole + mark) : props.replace('</w:pPr>', '<w:rPr>' + mark + '</w:rPr></w:pPr>');
  };
  const follows = node => is(node.nextElementSibling, 'w', 'p'), beforeTable = node => is(node?.nextElementSibling, 'w', 'tbl');
  const depth = node => { let deep = 0; for (let up = node.parentNode; up; up = up.parentNode) if (is(up, 'w', 'tbl')) deep++; return deep; };
  const pieces = row => {
    const [from, to] = taken.get(row) || [0, 0], found = [];
    for (let i = 0; i < then.length; i++) {
      const start = thenAt[i], end = start + wordText(then[i]).length;
      if (end < from || start > to || from === to || start === to && beforeTable(found.at(-1)?.node)) continue;
      found.push({node: then[i], from: Math.max(from, start) - start, to: Math.min(to, end) - start, mark: to > end});
    }
    return found.slice(0, -1).every((piece, i) => piece.node.nextElementSibling === found[i + 1].node) && (!found.at(-1)?.mark || beforeTable(found.at(-1).node)) ? found : [];
  };
  const reached = now.map((node, index) => {
    const start = nowAt[index], length = wordText(node).length, here = [];
    for (const [row, [from, to]] of added) {
      if (to < start || from > start + length) continue;
      here.push({row, from: Math.max(from, start) - start, to: Math.min(to, start + length) - start, out: from >= start ? pieces(row) : []});
    }
    const outs = here.filter(row => row.from === row.to && row.out.length).sort((a, b) => a.from - b.from || a.row - b.row), stands = outs.findLastIndex(({out}) => out.at(-1).mark && beforeTable(out.at(-1).node)), last = outs[stands]?.out.at(-1);
    if (last) {
      const group = outs.slice(0, stands + 1).filter(row => row.from === outs[stands].from), deep = depth(last.node);
      let table = node, gone = '';
      while (table && !(is(table, 'w', 'tbl') && depth(table) === deep)) table = table.parentNode;
      if (!table && group[0].out[0].from === 0 && beforeTable(node) && depth(node) === deep) table = node.nextElementSibling;
      if (table) for (const change of group) {
        for (const piece of change.out) {
          gone += wrap('del', wordInlineSlice(piece.node, piece.from, piece.to, true, true), change.row);
          if (piece.mark) { table.parentNode.insertBefore(wordParagraphNode(properties(piece.node, 'del', change.row) + gone), table); gone = ''; }
        }
        change.out = [];
      }
    }
    return here;
  });
  for (let index = 0; index < now.length; index++) {
    const node = now[index], start = nowAt[index], length = wordText(node).length, here = reached[index];
    let ending = null;
    const whollyAdded = () => { let cov = 0; for (const h of here.slice().sort((a, b) => a.from - b.from)) if (h.from <= cov) cov = Math.max(cov, h.to); return cov >= length; };
    for (const {row} of here) {
      const [from, to] = added.get(row);
      if (to > start + length && from <= start + length && (follows(node) || (from <= start || whollyAdded()) && beforeTable(node))) ending ??= row;
    }
    const work = here.filter(row => row.from < row.to || row.out.length).sort((a, b) => a.from - b.from || a.row - b.row);
    if (!work.length && ending == null) continue;
    const paragraphs = []; let inner = '', at = 0;
    for (const change of work) {
      if (change.from < at) continue;
      inner += wordInlineSlice(node, at, change.from);
      if (change.out.length === 1 && change.from === change.to) {
        const [piece] = change.out, was = wordText(piece.node), shown = wordText(node), base = thenAt[then.indexOf(piece.node)], here = change.from;
        const outside = (places, place) => ![...places.values()].some(([from, to]) => from <= place && to > place);
        const word = place => /\S/.test(shown[place] || '') && outside(added, start + place), space = place => was[place] === ' ' && outside(taken, base + place);
        if (word(here) && was[piece.to - 1] !== ' ' && space(piece.to)) piece.to++;
        else if (shown[here] === ' ' && word(here - 1) && was[piece.from] !== ' ' && space(piece.from - 1)) piece.from--;
      }
      for (const piece of change.out) {
        inner += wrap('del', wordInlineSlice(piece.node, piece.from, piece.to, true, true), change.row);
        if (piece.mark) { paragraphs.push(properties(piece.node, 'del', change.row) + inner); inner = ''; }
      }
      inner += wrap('ins', wordInlineSlice(node, change.from, change.to), change.row); at = change.to;
    }
    inner += length ? wordInlineSlice(node, at, length) : Array.from(node.children).filter(n => !is(n, 'w', 'pPr')).map(wordXml).join('');
    paragraphs.push(properties(node, ending == null ? null : 'ins', ending) + inner);
    for (const paragraph of paragraphs) node.parentNode.insertBefore(wordParagraphNode(paragraph), node);
    node.remove();
  }
  const spoken = text => text.replace(/<[^>]*>|&#?\w+;/g, '').replace(/^\s*(?:[-*+]|\d+[.)]|#+)\s/gm, '').trim();
  return {xml: wordXml(current), unkept: rows.filter((row, i) => !kept.has(i) && (spoken(source.slice(row.from, row.to)) || spoken(row.before))).length};
}
function trackedWordXml(currentXml, beforeXml, options, review, source, projectSource, numberingXml = '', relKeys = new Map()) {
  const current = nativeWordDocument(currentXml), before = nativeWordDocument(beforeXml), a = wordParagraphs(before), b = wordParagraphs(current);
  const refuseStructure = () => fail('Decide structural changes before exporting Word review.', 'docx_review_structure');
  const numbering = numberingXml ? xmlParser().parseFromString(numberingXml, 'application/xml').documentElement : null;
  const nativeShape = node => {
    if (!node) return null;
    if (is(node, 'w', 'numId')) {
      const num = children(numbering, 'w', 'num').find(row => attr(row, 'w', 'numId') === val(node));
      const abstract = children(numbering, 'w', 'abstractNum').find(row => attr(row, 'w', 'abstractNumId') === val(child(num, 'w', 'abstractNumId')));
      if (!num || !abstract) return refuseStructure();
      return ['numbering', Array.from(num.children).filter(row => !is(row, 'w', 'abstractNumId')).map(nativeShape),
        Array.from(abstract.children, nativeShape)];
    }
    return [node.namespaceURI, node.localName,
      Array.from(node.attributes || []).filter(a => !a.name.startsWith('xmlns')).map(a => [a.namespaceURI, a.localName, a.value]).sort(),
      Array.from(node.children || [], nativeShape), Array.from(node.childNodes || []).filter(n => n.nodeType === 3).map(n => n.textContent).join('')];
  };
  const properties = node => Array.from(child(node, 'w', 'pPr')?.children || [])
    .filter(n => is(n, 'w') && ['numPr','sectPr','pStyle','outlineLvl','pageBreakBefore'].includes(n.localName)).map(nativeShape);
  const topology = node => is(node, 'w', 'p') ? is(node.parentNode, 'w', 'body') ? null : ['p', properties(node)] :
    is(node, 'w') && ['document','body','tbl','tr','tc'].includes(node.localName)
      ? [node.localName, Array.from(node.children, topology).filter(row => row !== null)] : nativeShape(node);
  const context = node => {
    const path = [];
    for (let at = node; at.parentNode && !is(at, 'w', 'body'); at = at.parentNode) {
      if (is(at, 'w', 'p') && is(at.parentNode, 'w', 'body')) continue;
      path.push([at.localName, Array.from(at.parentNode.children).filter(n => n.localName === at.localName).indexOf(at)]);
    }
    return path;
  };
  if (JSON.stringify(topology(before)) !== JSON.stringify(topology(current)) ||
      a.length !== b.length && wordStream(a).replace(/\s/g, '') === wordStream(b).replace(/\s/g, '')) refuseStructure();
  const authors = [], stream = wordStream(b);
  const ranges = [...review.changes, ...(options.authors || [])];
  for (const row of ranges) {
    let marker = '\uFFFERapierWordAuthor\uFFFF'; while (source.includes(marker)) marker += 'x';
    const marked = source.slice(0, row.from) + marker + source.slice(row.from, row.to) + marker + source.slice(row.to);
    const projected = commentProjection(projectSource(marked).blocks).text, first = projected.indexOf(marker), last = projected.lastIndexOf(marker);
    if (first < 0 || first === last) continue;
    const clean = projected.slice(0, first) + projected.slice(first + marker.length, last) + projected.slice(last + marker.length);
    const map = alignedText(clean, stream); let range = wordRange(first, last - marker.length, map, stream.length);
    if (!range && first === last - marker.length) {
      let left = first, right = first;
      while (left > 0 && map[left - 1] < 0) left--;
      while (right < map.length && map[right] < 0) right++;
      const from = left ? map[left - 1] + 1 : 0, to = right < map.length ? map[right] : stream.length;
      range = [Math.min(from, to), Math.max(from, to)];
    }
    if (range) authors.push({...row, from: range[0], to: range[1]});
  }
  let id = 0, offset = 0;
  const attributes = (start, end) => {
    const row = authors.find(row => row.from <= start && row.to >= end) || !options.author && authors.map(row => [Math.max(row.from - start, end - row.to), row])
      .filter(([off, row]) => off <= 1 && row.from <= end + 1 && row.to >= start - 1).sort((a, b) => a[0] - b[0])[0]?.[1] || options;
    const author = row.author || 'Unattributed', date = row.date;
    if (typeof author !== 'string' || author.length > 256 || date && !validCommentDate(date)) return fail('Invalid Word review author.', 'docx_revision_invalid');
    return ' w:id="' + id++ + '" w:author="' + escape(author) + '"' + (date ? ' w:date="' + escape(date) + '"' : '');
  };
  const revision = (kind, value, start, end) => withinLinks(value, part => '<w:' + kind + attributes(start, end) + '>' + part + '</w:' + kind + '>');
  const seat = node => JSON.stringify([wordText(node), context(node)]), aSeats = a.map(seat), bSeats = b.map(seat);
  const pairs = []; let ai = 0, bi = 0;
  while (ai < a.length || bi < b.length) {
    if (ai < a.length && bi < b.length && aSeats[ai] === bSeats[bi]) { pairs.push([ai++, bi++]); continue; }
    let anchor = null;
    for (let span = 1; span <= 32 && !anchor; span++) for (let x = 0; x <= span && !anchor; x++) {
      const y = span - x;
      if (ai + x < a.length && bi + y < b.length && aSeats[ai + x] === bSeats[bi + y]) anchor = [ai + x, bi + y];
    }
    const [ae, be] = anchor || [a.length, b.length];
    while (ai < ae || bi < be) pairs.push([ai < ae ? ai++ : null, bi < be ? bi++ : null]);
  }
  for (const [oldIndex, index] of pairs) if (oldIndex !== null && index !== null &&
      (JSON.stringify(context(a[oldIndex])) !== JSON.stringify(context(b[index])) ||
       JSON.stringify(properties(a[oldIndex])) !== JSON.stringify(properties(b[index])))) refuseStructure();
  const relKey = id => relKeys.get(id) || '';
  const refuseFormat = () => fail('Decide formatting changes before exporting Word review.', 'docx_review_format');
  for (const [oldIndex, index] of pairs) if (oldIndex !== null && index !== null &&
      reviewParagraphMarkup(a[oldIndex]) !== reviewParagraphMarkup(b[index])) {
    const oldNode = a[oldIndex], newNode = b[index];
    const oldLine = paragraphLineMetrics(oldNode), newLine = paragraphLineMetrics(newNode);
    const sameWords = wordText(oldNode) === wordText(newNode);
    const spacingOnly = sameWords && reviewParagraphMarkup(oldNode, false) === reviewParagraphMarkup(newNode, false);
    if (!spacingOnly || (oldLine && newLine && oldLine !== newLine)) refuseFormat();
  }
  const paragraphMark = (node, kind, at) => {
    let props = wordXml(child(node, 'w', 'pPr')) || '<w:pPr></w:pPr>';
    const mark = '<w:' + kind + attributes(at, at) + '/>';
    return props.includes('</w:rPr>') ? props.replace('</w:rPr>', mark + '</w:rPr>') : props.replace('</w:pPr>', '<w:rPr>' + mark + '</w:rPr></w:pPr>');
  };
  const markExisting = (node, kind, at) => {
    if (!is(node, 'w', 'p')) return fail('A tracked paragraph has no preceding paragraph.', 'docx_review_structure');
    const inner = paragraphMark(node, kind, at) + Array.from(node.children).filter(n => !is(n, 'w', 'pPr')).map(wordXml).join('');
    node.parentNode.replaceChild(wordParagraphNode(inner), node);
  };
  for (let pair = 0; pair < pairs.length; pair++) {
    const [oldIndex, index] = pairs[pair], old = a[oldIndex], next = b[index];
    if (oldIndex === null || index === null) {
      const node = oldIndex === null ? next : old, kind = oldIndex === null ? 'ins' : 'del', length = wordText(node).length;
      if (!is(node.parentNode, 'w', 'body')) return fail('Decide table structure changes before exporting Word review.', 'docx_review_structure');
      const tail = pairs.slice(pair).every(row => row[kind === 'ins' ? 0 : 1] === null);
      if (tail && (!pair || pairs[pair - 1][kind === 'ins' ? 0 : 1] !== null)) {
        const preceding = next ? next.previousElementSibling : wordParagraphs(current).at(-1);
        markExisting(preceding, kind, Math.max(0, offset - 1));
      }
      const props = tail && pair === pairs.length - 1 ? wordXml(child(node, 'w', 'pPr')) : paragraphMark(node, kind, offset + (kind === 'ins' ? length : 0));
      const inner = props + revision(kind, wordInlineSlice(node, 0, length, kind === 'del'), offset, offset + (kind === 'ins' ? length : 0));
      const replacement = wordParagraphNode(inner);
      if (next) { next.parentNode.replaceChild(replacement, next); offset += length + 1; }
      else {
        const after = pairs.slice(pair + 1).find(row => row[1] !== null), following = after ? b[after[1]] : null, body = child(current, 'w', 'body');
        if (following && following.parentNode !== body) return fail('A deleted paragraph crosses a table boundary.', 'docx_review_structure');
        body.insertBefore(replacement, following || child(body, 'w', 'sectPr'));
      }
      continue;
    }
    const left = wordText(old), right = wordText(next), map = alignedText(left, right);
    const leftSig = wordReviewSigs(old, relKey), rightSig = wordReviewSigs(next, relKey);
    if (leftSig.length !== left.length || rightSig.length !== right.length) refuseFormat();
    if (!is(next.parentNode, 'w', 'body')) for (let i = 0; i < left.length; i++) if (map[i] >= 0 && leftSig[i] !== rightSig[map[i]]) refuseFormat();
    if (left === right && leftSig.every((sig, i) => sig === rightSig[i])) { offset += right.length + 1; continue; }
    let x = 0, y = 0, inner = wordXml(child(next, 'w', 'pPr'));
    const change = (toX, toY) => {
      inner += revision('del', wordInlineSlice(old, x, toX, true), offset + y, offset + y);
      const edges = [...new Set([y, toY, ...authors.flatMap(row => [row.from - offset, row.to - offset]).filter(at => at > y && at < toY)])].sort((a,b) => a-b);
      for (let i = 1; i < edges.length; i++) inner += revision('ins', wordInlineSlice(next, edges[i-1], edges[i]), offset + edges[i-1], offset + edges[i]);
    };
    while (x < left.length || y < right.length) {
      const startX = x, startY = y;
      let keep = x; while (keep < left.length && map[keep] < 0) keep++;
      let target = keep < left.length ? map[keep] : right.length;
      while (keep < left.length && target < right.length && map[keep] === target && leftSig[keep] !== rightSig[target]) { keep++; target++; }
      change(keep, target); x = keep; y = target;
      let end = x; while (end < left.length && map[end] === y + end - x && leftSig[end] === rightSig[y + end - x]) end++;
      inner += wordInlineSlice(next, y, y + end - x); y += end - x; x = end;
      if (x === startX && y === startY) refuseFormat();
    }
    change(left.length, right.length);
    const replacement = wordParagraphNode(inner);
    next.parentNode.replaceChild(replacement, next); offset += right.length + 1;
  }
  return wordXml(current);
}

export function docxPortableHtml(html, imageUrls = new Map()) {
  const decodeSourceUri = encoded => {
    try { return decodeURIComponent(encoded); }
    catch (_) { return fail('DOCX source token proof does not match.', 'docx_source_token'); }
  };
  html = html.replace(/<span class="math-rendered" data-math-src="([^"]*)">([\s\S]*?)<\/span>/g, (_, encoded, visible) => {
    const source = decodeSourceUri(encoded);
    if (escape(source) !== visible) return fail('DOCX equation source proof does not match.', 'docx_source_token');
    return escape(source);
  });
  html = html.replace(/<span class="rapier-source-token" data-rapier-source="([^"]*)" data-rapier-visible="([^"]*)">([\s\S]*?)<\/span>/g,
    (whole, encoded, visibleEncoded, visible) => {
      const source = decodeSourceUri(encoded), shown = decodeSourceUri(visibleEncoded);
      if (htmlEscape(shown) !== visible) return fail('DOCX source token proof does not match.', 'docx_source_token');
      if (source.startsWith('`')) {
        const tokens = markdownParser().parseInline(source, {})[0]?.children;
        if (tokens?.length !== 1 || tokens[0].type !== 'code_inline' || shown !== source.replace(/[ \t]/g, '\u00a0'))
          return fail('DOCX code source proof does not match.', 'docx_source_token');
        return '<code>' + escape(tokens[0].content) + '</code>';
      }
      if (source === '\n' + shown && /^(\uFFFERapierWordMathFence\uFFFFx*)\d+\1$/.test(shown)) return '';
      if (source === BLANK_LINE && shown === '\u2060') return source;
      if (source !== shown && !(source.startsWith('<') && shown === source.replace(/[ \t\r\n]/g, '\u00a0')))
        return fail('DOCX source token proof does not match.', 'docx_source_token');
      return source;
    });
  html = html.replace(/<span data-md-color="(#[0-9a-f]{6})">/g, '<span style="color:$1">');
  html = html.replace(/<mark data-rapier-highlight="([a-z]+)">/g, (_, name) => '<mark style="background-color:' + HIGHLIGHT_HEX[name] + '">');
  html = html.replace(/data-rapier-asset="([^"]+)"/g, (_, reference) => {
    const url = imageUrls.get(reference);
    if (!dataImage(url)) return fail('DOCX picture conversion did not supply an embedded image.', 'docx_image_conversion');
    return 'src="' + escape(url) + '"';
  });
  return html.replace(/ data-(?:rapier|md)-[a-z-]+="[^"]*"/g, '');
}

const DOCX_HEADING_SCALE = Object.freeze([2.2, 1.75, 1.5, 1.25, 1.1, 1]);
const PNG_SIG = Object.freeze([137, 80, 78, 71, 13, 10, 26, 10]);
const HIGHLIGHT_TO_DOCX = Object.freeze({...Object.fromEntries(Object.keys(DOCX_HIGHLIGHT_HEX).map(name => [name,name])), purple:'magenta', default:'yellow'});

function neededCuts(written, stylesXml) {
  const styles = new Map([...stylesXml.matchAll(/<w:style\b[^>]*\bw:styleId="([^"]*)"[\s\S]*?<\/w:style>/g)].map(([xml, id]) => [id, xml])), worn = new Set();
  const wear = xml => { for (const [, id] of xml.matchAll(/<w:(?:pStyle|rStyle|tblStyle|basedOn)\b[^>]*\bw:val="([^"]*)"/g)) if (styles.has(id) && !worn.has(id)) { worn.add(id); wear(styles.get(id)); } };
  for (const [id, xml] of styles) if (/<w:style\b[^>]*\bw:default="1"/.test(xml)) { worn.add(id); wear(xml); }
  wear(written);
  const bold = xml => /<w:b(?: w:val="(?:1|true|on)")?(?:\/>|><\/w:b>)/.test(xml), looks = [...worn].map(id => styles.get(id)).join('') + (/<w:docDefaults>[\s\S]*?<\/w:docDefaults>/.exec(stylesXml)?.[0] || ''),
    heavy = new Set([...worn].filter(id => { for (let left = 32; id && left--; id = /<w:basedOn\b[^>]*\bw:val="([^"]*)"/.exec(styles.get(id) || '')?.[1]) if (bold(styles.get(id) || '')) return true; return false; })), paragraphs = written.match(/<w:p[ >][\s\S]*?<\/w:p>/g) || [];
  return (family, slot) => {
    const named = '"' + family + '"', everywhere = looks.includes(named);
    if (!everywhere && !written.includes(named)) return false;
    return slot === 'Regular' || heavy.size > 0 && everywhere || paragraphs.some(xml => (everywhere || xml.includes(named)) &&
      (bold(xml) || [...xml.matchAll(/<w:[pr]Style\b[^>]*\bw:val="([^"]*)"/g)].some(([, id]) => heavy.has(id))));
  };
}
const packDocx = async (entries, work) => {
  const rows = [];
  for (const entry of entries) rows.push({...(/\.(?:xml|rels|json|odttf|svg)$/.test(entry.name) ? await deflated(entry) : entry), modified: 0});
  return work ? zipStoredAsync(rows, {utf8Flag: false, work}) : zipStored(rows, {utf8Flag: false});
};

function xmlBytes(text) { return utf8.encode(text); }
function isPng(bytes) { return bytes.length >= 8 && PNG_SIG.every((value, index) => bytes[index] === value); }
function isJpeg(bytes) { return bytes.length >= 2 && bytes[0] === 255 && bytes[1] === 216; }
function pngSize(bytes) {
  if (bytes.length < 24) return {width: 1, height: 1};
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {width: view.getUint32(16) || 1, height: view.getUint32(20) || 1};
}
function jpegSize(bytes) {
  try {
    const info = inspectRaster(bytes);
    return {width: info.displayWidth, height: info.displayHeight};
  } catch (_) { return {width: 1, height: 1}; }
}
function fromBase64(ascii) {
  const bin = atob(ascii), bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}
const animationOf = image => /^data:image\/gif;base64,/i.test(image.getAttribute('data-rapier-animation') || '') ? image.getAttribute('data-rapier-animation') : null;
function decodeDataUrl(url) {
  const text = String(url || '').trim(), head = /^data:(image\/[a-z0-9.+-]+);base64,/i.exec(text);
  if (head) {
    const body = text.slice(head[0].length), pad = body.indexOf('=');
    if (body && !/[^A-Za-z0-9+/=]/.test(body) && (pad < 0 || (pad > 0 && !/[^=]/.test(body.slice(pad)))))
      return {type: head[1].toLowerCase(), bytes: fromBase64(body)};
  }
  const info = dataImage(text);
  if (info?.encoding !== 'percent') return null;
  const bytes = new Uint8Array(info.byteLength);
  for (let at = info.payloadStart, out = 0; at < text.length; at++, out++) {
    if (text[at] === '%') { bytes[out] = parseInt(text.slice(at + 1, at + 3), 16); at += 2; }
    else bytes[out] = text.charCodeAt(at);
  }
  return {type: info.codec, bytes};
}
const INLINE_TAGS = new Set(['STRONG', 'B', 'EM', 'I', 'U', 'INS', 'DEL', 'S', 'STRIKE', 'MARK', 'CODE', 'A', 'SPAN', 'SUB', 'SUP', 'ABBR', 'IMG', 'INPUT', 'BR', 'KBD', 'SAMP', 'SMALL', 'MATH', 'math']);
const wordFamily = value => {
  const family = normalizeFontFamily(value);
  if (!family) return null;
  if (isMonoFamily(family)) return MONO_FAMILY;
  if (isSansFamily(family)) return SANS_FAMILY;
  const stack = Object.hasOwn(FONT_STACKS, family.toLowerCase()) ? FONT_STACKS[family.toLowerCase()] : null;
  return stack ? stack.word || 'Calibri' : family;
};
const domFontFamily = node => {
  const typed = typography.nodeStyle(node).family;
  if (typed) return wordFamily(typed.name);
  const authored = normalizeFontFamily(node.getAttribute?.('data-md-font'));
  if (authored) return wordFamily(authored);
  const css = /^\s*(?:"((?:\\.|[^"])*)"|'((?:\\.|[^'])*)'|([^,]*))/.exec(node.style?.fontFamily || '');
  if (!css) return null;
  const value = (css[1] ?? css[2] ?? css[3]).replace(/\\(?:([\da-f]{1,6})\s?|([^\r\n\f]))/gi,
    (_, hex, character) => hex ? String.fromCodePoint(Math.max(1, Math.min(0x10ffff, parseInt(hex, 16)))) : character);
  return wordFamily(value);
};
const mathSourceOf = value => typeof value.source === 'string' ? value.source : (value.display ? '$$' : '$') + value.tex + (value.display ? '$$' : '$');
function mathSvgXml(node) {
  if (node.nodeType === 3) return escape(node.nodeValue).replace(/\r/g, '&#13;');
  if (node.nodeType !== 1) return '';
  const attrs = Array.from(node.attributes, attribute => ' ' + attribute.name + '="' + escape(attribute.value)
    .replace(/\r/g, '&#13;').replace(/\n/g, '&#10;').replace(/\t/g, '&#9;') + '"').join('');
  return '<' + node.localName + attrs + '>' + Array.from(node.childNodes, mathSvgXml).join('') + '</' + node.localName + '>';
}
function mathRunFromDom(node, style, pointSize) {
  let source = node.textContent || '';
  const encoded = node.getAttribute('data-math-src') ?? node.getAttribute('data-rapier-math-source');
  if (encoded !== null) {
    try { source = decodeURIComponent(encoded); } catch (_) { source = encoded; }
  }
  const equation = mathSourceParts(source), display = equation?.display || false;
  const run = {...style, type: 'math', source, display};
  const toMathML = globalThis.RapierMath?.toMathML;
  if (equation && typeof toMathML === 'function') {
    try {
      const {mathml, status, errors} = toMathML(equation.tex, {displayMode: display});
      if (status === 'complete' || status === 'presentation-fallback' && errors?.every(error => ['semantic-overlay', 'semantic-table-spacing', 'semantic-chemistry-presentation', 'semantic-rich-operator'].includes(error.code)))
        return {...run, omml: nativeEquationXml(mathmlRecord(xmlParser().parseFromString(mathml, 'application/xml').documentElement, style))};
    } catch (_) {}
  }
  const rendered = node.querySelector('svg');
  if (!rendered) return run;
  const em = name => {
    const value = /^((?:\d+(?:\.\d*)?|\.\d+))em$/.exec(rendered.getAttribute(name) || '');
    return value ? Number(value[1]) : NaN;
  };
  const width = em('width') * pointSize * 4 / 3, height = em('height') * pointSize * 4 / 3;
  if (!validAssetDimensions(Math.ceil(width * 2), Math.ceil(height * 2)))
    return fail('This equation is too large to embed in Word.', 'docx_math_dimensions');
  const svg = rendered.cloneNode(true);
  svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  svg.setAttribute('width', String(width * 2)); svg.setAttribute('height', String(height * 2));
  svg.setAttribute('color', style.color || '#000000');
  const depth = /^-((?:\d+(?:\.\d*)?|\.\d+))em$/.exec(svg.style?.verticalAlign || '');
  svg.removeAttribute('style');
  const alternative = svg.getAttribute('aria-label');
  svg.removeAttribute('aria-label');
  const label = escape(alternative).replace(/\r/g, '&#13;').replace(/\n/g, '&#10;').replace(/\t/g, '&#9;');
  const text = sanitizeSvgText(mathSvgXml(svg)).replace(/^<svg(?=[\s>])/, '<svg aria-label="' + label + '"');
  if (utf8.encode(text).length > 8 * 1024 * 1024) return fail('This equation produces too much SVG to embed in Word.', 'docx_math_size');
  return {...run, svg: text, width, height, depth: depth ? Number(depth[1]) * pointSize : 0,
    ...(svg.hasAttribute('data-tex-utf16') ? {alternative: (display ? '$$' : '$') + alternative + (display ? '$$' : '$')} : {})};
}
const HIGHLIGHT_RGB = Object.freeze({green: [53, 197, 122], red: [240, 90, 98], blue: [79, 145, 247], yellow: [230, 185, 30], purple: [155, 109, 234]});
const HIGHLIGHT_HEX = Object.freeze(Object.fromEntries(Object.entries(HIGHLIGHT_RGB).map(([name, rgb]) => [name, '#' + rgb.map(n => n.toString(16).padStart(2, '0')).join('')])));
function cssColorHex(value) {
  const text = String(value || '').trim().toLowerCase();
  let m = /^#([0-9a-f]{6})$/.exec(text);
  if (m) return '#' + m[1];
  m = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(text);
  if (m) return '#' + m[1] + m[1] + m[2] + m[2] + m[3] + m[3];
  m = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(text);
  if (m) return '#' + [m[1], m[2], m[3]].map(n => Math.max(0, Math.min(255, Number(n))).toString(16).padStart(2, '0')).join('');
  return null;
}
const FOOTNOTE_ID = /^#?(?:.*?-)??fn(?:ref)?[-:]?(.+)$/;
function footnoteTail(value) { const m = FOOTNOTE_ID.exec(String(value || '')); return m ? m[1] : null; }

function docxNavigation(blocks, firstId = 0, parent) { return finish(docxNavigationSteps(blocks, firstId, parent)); }
function* docxNavigationSteps(blocks, firstId = 0, parent) {
  const bookmarks = new Map(), targets = new Map(), links = new Set();
  let nextId = firstId;
  const visit = function* (value) {
    yield;
    if (Array.isArray(value)) { for (const item of value) yield* visit(item); return; }
    if (!value || typeof value !== 'object') return;
    if (value.type === 'bookmarkStart') {
      const id = nextId++, anchor = value.bookmark.anchor;
      const name = 'b_' + anchor.replace(/[^a-z0-9_]/gi, '_').slice(0, 28) + '_' + id;
      const mark = {id, name};
      bookmarks.set(value.bookmark, mark);
      if (!targets.has(anchor)) targets.set(anchor, mark);
    }
    if (value.type === 'details') {
      const id = nextId++, endId = nextId++;
      bookmarks.set(value, {id, name: '_RapierDetails_' + (value.open ? 'open' : 'closed') + '_' + id,
        endId, endName: '_RapierDetails_end_' + id});
    }
    if (typeof value.href === 'string' && value.href.startsWith('#')) links.add(value.href);
    for (const key of ['runs', 'items', 'header', 'rows', 'blocks']) if (value[key]) yield* visit(value[key]);
  };
  yield* visit(blocks);
  const resolve = href => {
    let anchor = href.slice(1);
    try { anchor = decodeURIComponent(anchor); } catch (_) {}
    return targets.get(anchor) || parent?.resolve(href);
  };
  return {bookmarks, nextId, resolve, unresolvedLinks: [...links].filter(href => !resolve(href)).length};
}

function commentProjection(blocks) {
  let text = ''; const slots = [];
  const leaf = (value, valueText) => {
    const start = text.length; text += valueText;
    slots.push({value, start, end: text.length});
  };
  const runs = list => {
    for (const run of list || []) {
      if (run.type === 'text') leaf(run, run.text);
      else if (run.type === 'mathml') leaf(run, run.text);
      else if (run.type === 'image') leaf(run, '\uFFFC');
      else if (run.type === 'math') leaf(run, mathSourceOf(run));
      else if (run.type === 'footnote') leaf(run, '\uFFFC');
    }
  };
  const paragraph = runList => { runs(runList); text += '\u2029'; };
  const visit = list => {
    for (const block of list || []) {
      if (block.type === 'list') for (const item of block.items) item.continuation ? visit(item.blocks) : paragraph(item.runs);
      else if (block.type === 'table') for (const row of [block.header, ...block.rows]) for (const value of row) {
        const cell = Array.isArray(value) ? {runs: value} : value;
        if (cell.blocks) visit(cell.blocks); else paragraph(cell.runs);
      }
      else if (block.blocks) visit(block.blocks);
      else if (block.type === 'image') { leaf(block, '\uFFFC'); text += '\u2029'; }
      else if (block.type === 'code') { if (block.runs) runs(block.runs); else leaf(block, block.text); text += '\u2029'; }
      else if (block.type === 'mathml') { leaf(block, block.text); text += '\u2029'; }
      else if (block.type === 'math') { leaf(block, mathSourceOf({...block, display: true})); text += '\u2029'; }
      else if (block.type !== 'will') paragraph(block.runs);
    }
  };
  visit(blocks);
  return {text, slots};
}

const docxRoots = new WeakMap(), docxEquations = new WeakMap();
const DOCX_LINK_COLORS = new Set(['#0563c1', '#0000ff', '#1155cc', '#000080', '#954f72', '#800080']);
const DOCX_AUTOLINK_EMAIL = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/;
const linkOpen = (href, auto, title) => '<a href="' + attributeText(href) + '"' + (title == null ? '' : ' title="' + attributeText(title) + '"') + (auto ? ' data-rapier-auto-link="autolink"' : '') + '>';
const LINK_SCHEMES = /^(?:https?:\/\/|ftps?:\/\/|mailto:|tel:|callto:|sms:|xmpp:|matrix:)/i;
function wordHyperlink(instruction) {
  const text = String(instruction || ''), tokens = [];
  for (let at = 0; at < text.length;) {
    if (/\s/.test(text[at])) { at++; continue; }
    let value = '';
    if (text[at] === '"') {
      at++;
      while (at < text.length && text[at] !== '"') {
        if (text[at] === '\\' && /["\\]/.test(text[at + 1] || '')) at++;
        value += text[at++];
      }
      if (text[at++] !== '"' || at < text.length && !/\s/.test(text[at])) return null;
    } else {
      while (at < text.length && !/\s/.test(text[at])) value += text[at++];
      if (value.includes('"')) return null;
    }
    tokens.push(value);
  }
  if (tokens.shift()?.toUpperCase() !== 'HYPERLINK') return null;
  let href = null, anchor = null, title;
  for (let at = 0; at < tokens.length; at++) {
    const token = tokens[at];
    if (/^\\[lot*]$/i.test(token)) {
      const value = tokens[++at];
      if (value == null || value.startsWith('\\')) return null;
      if (token.toLowerCase() === '\\l') anchor = value;
      if (token.toLowerCase() === '\\o') title = value;
    } else if (!/^\\[mn]$/i.test(token)) {
      if (href !== null || token.startsWith('\\')) return null;
      href = token;
    }
  }
  if (!href && anchor) return /[\u0000-\u0020\u007f]/.test(anchor) ? null : {href: '#' + anchor, title};
  if (!href || !LINK_SCHEMES.test(href)) return null;
  if (anchor) href += '#' + anchor;
  return /[\u0000-\u0020\u007f]/.test(href) ? null : {href, title};
}
const QUOTE_STEP = 528;
const DEFINITION_STYLES = {term: 'RapierTerm', detail: 'RapierDefinition'}, DEFINITION_INDENT = 720,
  DEFINITION_NAMES = {RapierTerm: 'Rapier Definition Term', RapierDefinition: 'Rapier Definition'};

function mathmlRecord(root, style = {}) {
  const namespace = 'http://www.w3.org/1998/Math/MathML', words = [];
  const variants = {normal: ['p', 'roman'], bold: ['b', 'roman'], italic: ['i', 'roman'], 'bold-italic': ['bi', 'roman'],
    'double-struck': ['p', 'double-struck'], script: ['p', 'script'], 'bold-script': ['b', 'script'],
    fraktur: ['p', 'fraktur'], 'bold-fraktur': ['b', 'fraktur'], 'sans-serif': ['p', 'sans-serif'],
    'bold-sans-serif': ['b', 'sans-serif'], 'sans-serif-italic': ['i', 'sans-serif'],
    'sans-serif-bold-italic': ['bi', 'sans-serif'], monospace: ['p', 'monospace']};
  let count = 0, scale = 1;
  const sizeRun = () => Math.abs(scale - 1) > 1e-6 ? '<w:sz w:val="@' + +scale.toFixed(4) + '"/><w:szCs w:val="@' + +scale.toFixed(4) + '"/>' : '';
  const SCRIPT_SIZES = [1, 0.7, 0.5];
  const structuralLevel = node => {
    let level = 0;
    for (let child = node, parent = node.parentNode; parent && parent.nodeType === 1; child = parent, parent = parent.parentNode) {
      if (parent.hasAttribute('scriptlevel')) return level + Number(parent.getAttribute('scriptlevel'));
      const index = Array.prototype.indexOf.call(parent.children, child);
      if (['msub', 'msup', 'msubsup', 'mmultiscripts', 'munder', 'mover', 'munderover'].includes(parent.localName) && index > 0) level++;
      if (parent.localName === 'mroot' && index === 1) level += 2;
    }
    return level;
  };
  const levelScale = node => {
    const own = node.getAttribute('scriptlevel');
    if (own === null) return 1;
    if (!/^\d+$/.test(own)) return refuse('<' + node.localName + '> scriptlevel ' + own);
    return SCRIPT_SIZES[Math.min(2, Number(own))] / SCRIPT_SIZES[Math.min(2, structuralLevel(node))];
  };
  const refuse = reason => fail('DOCX cannot represent this MathML faithfully: ' + reason + '. The original equation remains in the document source.', 'docx_mathml_unsupported');
  const textRun = (text, props = '<m:sty m:val="p"/>', word = '') => '<m:r>' + (props ? '<m:rPr>' + props + '</m:rPr>' : '') + (word ? '<w:rPr>' + word + '</w:rPr>' : '') +
    '<m:t xml:space="preserve">' + escape(text) + '</m:t></m:r>';
  const named = {black: '000000', blue: '0000FF', brown: 'A52A2A', cyan: '00FFFF', darkgray: 'A9A9A9', gray: '808080', green: '008000', lightgray: 'D3D3D3',
    lime: '00FF00', magenta: 'FF00FF', olive: '808000', orange: 'FFA500', pink: 'FFC0CB', purple: '800080', red: 'FF0000', teal: '008080',
    violet: 'EE82EE', white: 'FFFFFF', yellow: 'FFFF00'};
  const color = value => {
    const v = value.trim().toLowerCase(), short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(v);
    const hex = short ? short.slice(1).map(c => c + c).join('') : /^#[0-9a-f]{6}$/.test(v) ? v.slice(1) : Object.hasOwn(named, v) ? named[v] : null;
    return hex ? hex.toUpperCase() : refuse('color ' + value);
  };
  const declarations = (node, allowed) => {
    const out = {};
    for (const declaration of (node.getAttribute('style') || '').split(';').map(d => d.trim()).filter(Boolean)) {
      const [key, ...rest] = declaration.split(':'), property = key.trim().toLowerCase(), value = rest.join(':').trim();
      if (!allowed.includes(property)) return refuse('<' + node.localName + '> style ' + property);
      if (property === 'font-weight' && !/^(?:700|bold)$/.test(value) || property === 'font-style' && value !== 'italic' ||
        property === 'font-size' && !(/^\d*\.?\d+em$/.test(value) && parseFloat(value) > 0 && parseFloat(value) <= 10)) return refuse('<' + node.localName + '> style ' + declaration);
      out[property] = property === 'color' ? color(value) : value;
    }
    return out;
  };
  const spaces = width => {
    const em = /^(-?\d*\.?\d+)em$/.exec(width || '0em');
    if (!em) return refuse('space width ' + width);
    let w = Number(em[1]), out = '';
    if (!(w > 0)) return '';
    while (w >= 0.99) { out += '\u2003'; w -= 1; }
    return out + (w >= 0.45 ? '\u2002' : w >= 0.25 ? '\u2005' : w >= 0.2 ? '\u205f' : w >= 0.1 ? '\u2009' : '');
  };
  const NARY = /^[∑∏∐∫∬∭∮∯∰∱∲∳⋃⋂⋁⋀⨀⨁⨂⨄⨆⨌]$/u, STOP = /^[=<>≤≥≠≈≡≢∼≃≅≆∝∈∉∋⊂⊃⊆⊇⊊⊋≺≻⪯⪰∣∥⊥→←↔⇒⇐⇔⟶⟵⟹⟸⟺↦⟼,;:]$/u;
  const largeOp = node => node?.localName === 'mo' && node.getAttribute('largeop') === 'true' && NARY.test(node.textContent.trim()) ? node.textContent.trim() : null;
  const naryOf = node => ['msub', 'msup', 'msubsup', 'munder', 'mover', 'munderover'].includes(node.localName) ? largeOp(node.children[0]) : largeOp(node);
  const sequence = (elements, variant, depth, paint) => {
    let out = '';
    for (let i = 0; i < elements.length; i++) {
      const node = elements[i], chr = naryOf(node);
      if (!chr) { out += convert(node, variant, depth + 1, paint); continue; }
      let j = i + 1;
      while (j < elements.length && !(elements[j].localName === 'mo' && STOP.test(elements[j].textContent.trim()))) j++;
      const kind = node.localName, parts = Array.from(node.children), sub = {msub: 1, msubsup: 1, munder: 1, munderover: 1}[kind] ? parts[1] : null,
        sup = kind === 'msup' || kind === 'mover' ? parts[1] : kind === 'msubsup' || kind === 'munderover' ? parts[2] : null;
      if (kind !== 'mo' && parts.length !== (kind === 'msubsup' || kind === 'munderover' ? 3 : 2)) return refuse('<' + kind + '> arguments');
      out += '<m:nary><m:naryPr><m:chr m:val="' + escape(chr) + '"/><m:limLoc m:val="' + (/^mu/.test(kind) ? 'undOvr' : 'subSup') + '"/>' +
        (sub ? '' : '<m:subHide m:val="1"/>') + (sup ? '' : '<m:supHide m:val="1"/>') + '</m:naryPr>' +
        '<m:sub>' + (sub ? convert(sub, variant, depth + 1, paint) : '') + '</m:sub><m:sup>' + (sup ? convert(sup, variant, depth + 1, paint) : '') + '</m:sup>' +
        '<m:e>' + sequence(elements.slice(i + 1, j), variant, depth + 1, paint) + '</m:e></m:nary>';
      i = j - 1;
    }
    return out;
  };
  const BARS = {mover: /^[¯‾̅]$/u, munder: /^[_̲‾]$/u}, GROUPS = /^[⏞⏟⏜⏝⎴⎵→←↔⇀↼]$/u;
  const fence = (element, form) => element?.localName === 'mo' && element.getAttribute('fence') === 'true' && element.getAttribute('stretchy') === 'true' &&
    element.getAttribute('form') === form && Array.from(element.textContent.trim()).length === 1 ? element.textContent.trim() : null;
  const convert = (node, inherited = null, depth = 0, paint = null) => {
    if (++count > DOCX_LIMITS.elements || depth > DOCX_LIMITS.depth) return refuse('equation limit');
    if (node.namespaceURI !== namespace) return refuse('MathML namespace is required');
    const name = node.localName.toLowerCase(), elements = Array.from(node.children), own = node.getAttribute('mathvariant');
    const variant = own || inherited;
    if (variant && !Object.hasOwn(variants, variant)) return refuse('mathvariant=' + variant);
    const specific = {math: ['display'], mfrac: ['linethickness', 'bevelled'], mfenced: ['open', 'close', 'separators'],
      mo: ['form', 'stretchy', 'fence', 'separator', 'symmetric', 'largeop', 'movablelimits', 'lspace', 'rspace', 'minsize', 'maxsize', 'accent', 'style'],
      mi: ['style'], mn: ['style'], mtext: ['style'],
      mover: ['accent'], munder: ['accentunder'], munderover: ['accent', 'accentunder'], mspace: ['width', 'height', 'depth', 'style'],
      menclose: ['notation', 'style'], mpadded: ['width', 'height', 'depth', 'lspace', 'voffset'],
      mstyle: ['displaystyle', 'scriptlevel', 'style'], mtable: ['columnalign', 'rowalign', 'columnspacing', 'rowspacing', 'displaystyle', 'scriptlevel', 'width', 'equalrows', 'equalcolumns'],
      mtr: ['columnalign', 'rowalign'], mtd: ['columnalign', 'rowalign', 'columnspan', 'style']}[name] || [];
    for (const attribute of Array.from(node.attributes)) {
      if (attribute.name === 'xmlns' || attribute.name.startsWith('xmlns:') || attribute.name.startsWith('data-') || ['id', 'title', 'mathvariant'].includes(attribute.name) || specific.includes(attribute.name) ||
        attribute.name === 'scriptlevel' && attribute.value === '0') continue;
      return refuse('<' + name + '> attribute ' + attribute.name);
    }
    const arity = n => { if (elements.length !== n) refuse('<' + name + '> needs ' + n + ' arguments'); };
    const childrenXml = () => sequence(elements, variant, depth, paint);
    const argument = (tag, element) => '<m:' + tag + '>' + convert(element, variant, depth + 1, paint) + '</m:' + tag + '>';
    const colorRun = (paint ? '<w:color w:val="' + paint + '"/>' : '') + sizeRun();
    if (['mi', 'mn', 'mo', 'mtext'].includes(name)) {
      if (elements.length) return refuse('<' + name + '> contains elements');
      const text = node.textContent.replace(/[\t\r\n ]+/g, ' ').trim(); words.push(text);
      const own = declarations(node, ['font-weight', 'font-style']), bold = !!own['font-weight'], italic = !!own['font-style'];
      if (!variant && !style.bold && !bold && !italic && (name === 'mn' || name === 'mo') && !/\p{L}/u.test(text)) return textRun(text, '', colorRun);
      let [shape, script] = variant ? variants[variant] : [name === 'mi' && Array.from(text).length === 1 ? 'i' : 'p', 'roman'];
      if (!variant && (style.bold || bold)) shape = shape === 'i' ? 'bi' : 'b';
      if (italic) shape = shape === 'b' || shape === 'bi' ? 'bi' : 'i';
      const word = (name === 'mtext' ? (bold ? '<w:b/>' : '') + (italic ? '<w:i/>' : '') : '') + colorRun;
      return textRun(text, (name === 'mtext' ? '<m:nor/>' : '') + '<m:scr m:val="' + script + '"/><m:sty m:val="' + shape + '"/>', word);
    }
    if (Array.from(node.childNodes).some(child => child.nodeType === 3 && child.nodeValue.trim())) return refuse('text outside a MathML token');
    if (name === 'math') {
      if (node.hasAttribute('display') && !['inline', 'block'].includes(node.getAttribute('display'))) return refuse('display value');
      return childrenXml();
    }
    if (name === 'mrow') {
      const open = fence(elements[0], 'prefix'), close = fence(elements.at(-1), 'postfix');
      if (open !== null || close !== null) {
        const body = sequence(elements.slice(open === null ? 0 : 1, close === null ? elements.length : -1), variant, depth, paint);
        return '<m:d><m:dPr><m:begChr m:val="' + escape(open ?? '') + '"/><m:endChr m:val="' + escape(close ?? '') + '"/></m:dPr><m:e>' + body + '</m:e></m:d>';
      }
    }
    if (name === 'mstyle') {
      const own = declarations(node, ['color', 'font-size']), saved = scale;
      scale *= levelScale(node) * (own['font-size'] ? parseFloat(own['font-size']) : 1);
      try { return sequence(elements, variant, depth, own.color || paint); }
      finally { scale = saved; }
    }
    if (name === 'mrow') return childrenXml();
    if (name === 'mphantom' || name === 'mpadded') {
      const zero = value => /^0(?:\.0*)?(?:em|ex|px|in|cm|mm|pt|pc|%)?$/.test(value);
      const flags = [['width', 'zeroWid'], ['height', 'zeroAsc'], ['depth', 'zeroDesc']];
      let properties = '<m:show m:val="' + (name === 'mphantom' ? '0' : '1') + '"/>';
      for (const [dimension, key] of flags) if (node.hasAttribute(dimension)) {
        if (!zero(node.getAttribute(dimension))) return refuse('<mpadded> ' + dimension);
        properties += '<m:' + key + ' m:val="1"/>';
      }
      for (const key of ['lspace', 'voffset']) if (node.hasAttribute(key) && !zero(node.getAttribute(key))) return refuse('<mpadded> ' + key);
      return '<m:phant><m:phantPr>' + properties + '</m:phantPr><m:e>' + childrenXml() + '</m:e></m:phant>';
    }
    if (name === 'menclose') {
      const notation = new Set((node.getAttribute('notation') || 'longdiv').trim().split(/\s+/)),
        known = new Set(['box', 'actuarial', 'madruwb', ...MATH_BORDER_EDGES.map(([name]) => name), ...MATH_BORDER_STRIKES.map(([name]) => name)]);
      for (const name of notation) if (!known.has(name)) return refuse('enclosure ' + name);
      if (notation.has('box')) for (const [name] of MATH_BORDER_EDGES) notation.add(name);
      if (notation.has('actuarial')) { notation.add('top'); notation.add('right'); }
      if (notation.has('madruwb')) { notation.add('bottom'); notation.add('right'); }
      const own = declarations(node, ['color', 'background']), ink = own.color || paint,
        word = (ink ? '<w:color w:val="' + ink + '"/>' : '') + (own.background ? '<w:shd w:val="clear" w:fill="' + color(own.background) + '"/>' : '') + sizeRun(),
        properties = MATH_BORDER_EDGES.filter(([name]) => !notation.has(name)).map(([, key]) => '<m:' + key + ' m:val="1"/>').join('') +
          MATH_BORDER_STRIKES.filter(([name]) => notation.has(name)).map(([, key]) => '<m:' + key + ' m:val="1"/>').join('');
      return '<m:borderBox><m:borderBoxPr>' + properties + (word ? '<m:ctrlPr><w:rPr>' + word + '</w:rPr></m:ctrlPr>' : '') +
        '</m:borderBoxPr><m:e>' + sequence(elements, variant, depth, ink) + '</m:e></m:borderBox>';
    }
    if (name === 'mspace') {
      const style = node.getAttribute('style');
      if (style && !/^margin-left:\s*-[\d.]+em;?$/.test(style.trim())) return refuse('<mspace> style');
      const text = style ? '' : spaces(node.getAttribute('width'));
      return text ? textRun(text, '', colorRun) : '';
    }
    if (name === 'munder' || name === 'mover' || name === 'munderover') {
      arity(name === 'munderover' ? 3 : 2);
      const mark = elements[1]?.localName === 'mo' ? elements[1].textContent.trim() : '';
      if (name !== 'munderover' && BARS[name].test(mark))
        return '<m:bar><m:barPr><m:pos m:val="' + (name === 'mover' ? 'top' : 'bot') + '"/></m:barPr>' + argument('e', elements[0]) + '</m:bar>';
      if (name !== 'munderover' && GROUPS.test(mark) && (elements[1].getAttribute('stretchy') === 'true' || /^[⏞⏟⏜⏝⎴⎵]$/u.test(mark)))
        return '<m:groupChr><m:groupChrPr><m:chr m:val="' + escape(mark) + '"/><m:pos m:val="' + (name === 'mover' ? 'top' : 'bot') + '"/><m:vertJc m:val="' +
          (name === 'mover' ? 'bot' : 'top') + '"/></m:groupChrPr>' + argument('e', elements[0]) + '</m:groupChr>';
      const accent = name === 'mover' && node.getAttribute('accent') === 'true' && elements[1].localName === 'mo' && Array.from(elements[1].textContent.trim()).length === 1;
      if (accent) return '<m:acc><m:accPr><m:chr m:val="' + escape(elements[1].textContent.trim()) + '"/></m:accPr>' + argument('e', elements[0]) + '</m:acc>';
      const lower = name === 'mover' ? convert(elements[0], variant, depth + 1, paint) : '<m:limLow>' + argument('e', elements[0]) + argument('lim', elements[1]) + '</m:limLow>';
      return name === 'munder' ? lower : '<m:limUpp><m:e>' + lower + '</m:e>' + argument('lim', elements[name === 'mover' ? 1 : 2]) + '</m:limUpp>';
    }
    if (name === 'semantics') {
      if (!elements.length || elements.slice(1).some(element => !['annotation', 'annotation-xml'].includes(element.localName))) return refuse('semantics alternatives');
      return convert(elements[0], variant, depth + 1, paint);
    }
    if (name === 'mfrac') {
      arity(2);
      const thickness = node.getAttribute('linethickness'), bevelled = node.getAttribute('bevelled');
      if (thickness != null && !/^(?:0(?:\.0*)?(?:px|pt|em|ex|%)?|1|medium)$/.test(thickness)) return refuse('fraction line thickness');
      if (bevelled != null && !['true', 'false'].includes(bevelled)) return refuse('bevelled value');
      const type = thickness?.startsWith('0') ? 'noBar' : bevelled === 'true' ? 'skw' : 'bar';
      if (type === 'noBar' && bevelled === 'true') return refuse('bevelled fraction without a bar');
      return '<m:f><m:fPr><m:type m:val="' + type + '"/></m:fPr>' + argument('num', elements[0]) + argument('den', elements[1]) + '</m:f>';
    }
    if (['msub', 'msup', 'msubsup'].includes(name)) {
      arity(name === 'msubsup' ? 3 : 2);
      const type = {msub: 'sSub', msup: 'sSup', msubsup: 'sSubSup'}[name];
      return '<m:' + type + '>' + argument('e', elements[0]) + (name !== 'msup' ? argument('sub', elements[1]) : '') +
        (name !== 'msub' ? argument('sup', elements[name === 'msubsup' ? 2 : 1]) : '') + '</m:' + type + '>';
    }
    if (name === 'mmultiscripts') {
      arity(4);
      if (elements[1].localName !== 'mprescripts' || elements.filter(element => element.localName === 'mprescripts').length !== 1)
        return refuse('multiple script pairs');
      convert(elements[1], variant, depth + 1, paint);
      return '<m:sPre>' + argument('sub', elements[2]) + argument('sup', elements[3]) + argument('e', elements[0]) + '</m:sPre>';
    }
    if (name === 'mprescripts' && node.parentNode?.localName === 'mmultiscripts') { arity(0); return ''; }
    if (name === 'msqrt' || name === 'mroot') {
      if (name === 'mroot') arity(2);
      const base = name === 'msqrt' ? childrenXml() : convert(elements[0], variant, depth + 1, paint);
      const degree = name === 'msqrt' ? '' : convert(elements[1], variant, depth + 1, paint);
      return '<m:rad><m:radPr><m:degHide m:val="' + (name === 'msqrt' ? '1' : '0') + '"/></m:radPr>' +
        '<m:deg>' + degree + '</m:deg><m:e>' + base + '</m:e></m:rad>';
    }
    if (name === 'mfenced') {
      const open = node.getAttribute('open') ?? '(', close = node.getAttribute('close') ?? ')';
      if (Array.from(open).length > 1 || Array.from(close).length > 1) return refuse('multi-character fence');
      const separators = Array.from((node.getAttribute('separators') ?? ',').replace(/\s/g, ''));
      const body = elements.map((element, index) => (index && separators.length ? textRun(separators[Math.min(index - 1, separators.length - 1)]) : '') +
        convert(element, variant, depth + 1, paint)).join('');
      return '<m:d><m:dPr><m:begChr m:val="' + escape(open) + '"/><m:endChr m:val="' + escape(close) + '"/></m:dPr><m:e>' + body + '</m:e></m:d>';
    }
    if (name === 'mtable') {
      const alignment = (element, column, fallback) => {
        const values = (element.getAttribute('columnalign') || '').trim().split(/\s+/).filter(Boolean);
        if (values.some(value => !['left', 'center', 'right'].includes(value))) return refuse('matrix column alignment');
        return values[Math.min(column, values.length - 1)] || fallback;
      };
      const rows = elements.map(row => {
        if (row.localName !== 'mtr' || !row.children.length) return refuse('matrix row');
        const spans = Array.from(row.children, cell => {
          const value = cell.getAttribute('columnspan') ?? '1';
          if (cell.localName !== 'mtd' || !/^[1-9]\d*$/.test(value) || Number(value) > DOCX_LIMITS.tableColumns) return refuse('matrix cell span');
          return Number(value);
        });
        return {node: row, columns: spans.reduce((sum, value) => sum + value, 0), wide: spans.length === 1 && spans[0] > 1,
          partial: spans.length > 1 && spans.some(value => value > 1)};
      });
      const columns = rows[0]?.columns;
      if (!columns || columns > DOCX_LIMITS.tableColumns || rows.some(row => row.columns !== columns)) return refuse('nonrectangular matrix');
      if (rows.some(row => row.partial)) return refuse('partial matrix cell span');
      const align = Array.from({length: columns}, (_, column) => {
        const values = rows.filter(row => !row.wide).map(row => {
          const cell = row.node.children[column], own = declarations(cell, ['text-align']), value = own['text-align'] ||
            alignment(cell, 0, alignment(row.node, column, alignment(node, column, 'center')));
          if (!['left', 'center', 'right'].includes(value)) return refuse('matrix cell alignment');
          return value;
        });
        if (values.some(value => value !== values[0])) return refuse('mixed alignment in a matrix column');
        return values[0] || alignment(node, column, 'center');
      }), groups = [];
      for (const value of align) {
        if (groups.at(-1)?.value === value) groups.at(-1).count++;
        else groups.push({value, count: 1});
      }
      const properties = '<m:mPr><m:mcs>' + groups.map(({value, count}) => '<m:mc><m:mcPr><m:count m:val="' + count +
        '"/><m:mcJc m:val="' + value + '"/></m:mcPr></m:mc>').join('') + '</m:mcs></m:mPr>';
      const matrix = rows => '<m:m>' + properties +
        sequence(rows.map(row => row.node), variant, depth, paint) + '</m:m>';
      const saved = scale;
      scale *= levelScale(node);
      try {
        if (!rows.some(row => row.wide)) return matrix(rows);
        let band = [], body = '';
        const flush = () => { if (band.length) { body += '<m:e>' + matrix(band) + '</m:e>'; band = []; } };
        for (const row of rows) {
          if (row.wide) { flush(); body += convert(row.node, variant, depth + 1, paint); }
          else band.push(row);
        }
        flush();
        return '<m:eqArr>' + body + '</m:eqArr>';
      }
      finally { scale = saved; }
    }
    if (name === 'mtr' && node.parentNode?.localName === 'mtable')
      return elements.length === 1 && Number(elements[0].getAttribute('columnspan')) > 1 ? childrenXml() : '<m:mr>' + childrenXml() + '</m:mr>';
    if (name === 'mtd' && node.parentNode?.localName === 'mtr') return '<m:e>' + childrenXml() + '</m:e>';
    return refuse('<' + name + '>');
  };
  if (root.localName?.toLowerCase() !== 'math') return refuse('math root is required');
  const body = convert(root), xml = '<m:oMath xmlns:m="' + NS.m[0] + '"' + (body.includes('<w:') ? ' xmlns:w="' + NS.w[0] + '"' : '') + '>' + body + '</m:oMath>';
  const record = {...style, type: 'mathml', text: words.join(''), display: root.getAttribute('display') === 'block'};
  docxEquations.set(record, record.display ? '<m:oMathPara xmlns:m="' + NS.m[0] + '"><m:oMathParaPr><m:jc m:val="center"/></m:oMathParaPr>' + xml + '</m:oMathPara>' : xml);
  return record;
}

function sizedEquationXml(xml, halfPoints) {
  return xml.replace(/ w:val="@([\d.]+)"/g, (_, factor) => ' w:val="' + Math.max(1, Math.min(3276, Math.round(halfPoints * Number(factor)))) + '"');
}

function nativeEquationXml(record) {
  return docxEquations.get(record) || fail('DOCX equation has no admitted MathML tree.', 'docx_mathml_unsupported');
}

function commentMessageBlocks(model) {
  const blocks = [...model.blocks];
  for (const [id, note] of model.notes) {
    const label = {type: 'text', text: '[' + id + '] ', sup: true}, content = note.blocks;
    if (content[0]?.runs) content[0].runs.unshift(label);
    else blocks.push({type: 'paragraph', runs: [label]});
    blocks.push(...content);
  }
  const flatten = value => {
    if (Array.isArray(value)) { value.forEach(flatten); return; }
    if (!value || typeof value !== 'object') return;
    if (value.type === 'footnote') Object.assign(value, {type: 'text', text: '[' + value.id + ']', sup: true});
    for (const key of ['runs', 'items', 'header', 'rows', 'blocks']) if (value[key]) flatten(value[key]);
  };
  flatten(blocks);
  return blocks;
}

function docxSourceModel(root, source, options = {}, env = {}) {
  const template = root.ownerDocument.createElement('template');
  template.innerHTML = markdownParser().render(source.slice(markdownBodyOffset(source)), env);
  for (const image of template.content.querySelectorAll('img')) {
    const id = image.getAttribute('data-rapier-asset');
    const url = id ? env.references?.[normalizeLabel(id)]?.href : image.getAttribute('data-rapier-image-url');
    if (dataImage(url)) image.setAttribute('src', url);
  }
  for (const token of template.content.querySelectorAll('.rapier-source-token--softbreak'))
    if (token.getAttribute('data-rapier-source') === '%0A') token.textContent = ' ';
  return docxBlocksFromDom(template.content, options);
}

async function carriedDocxListLayouts(source, records, files, main, mainPath, work) {
  const restored = new Map();
  if (typeof source !== 'string' || !source.includes('<!--md-layout:v1') || !Array.isArray(records) ||
      records.length > ARCHIVE_LIMITS.entries || mainPath !== 'word/document.xml') return restored;
  let interrupted;
  const guarded = {...work, onProgress: undefined,
    check() { try { work.check(); } catch (error) { interrupted = error; throw error; } },
    async checkpoint(force) { try { await work.checkpoint(force); } catch (error) { interrupted = error; throw error; } },
  };
  if (work.yield) guarded.yield = async () => { try { await work.yield(); } catch (error) { interrupted = error; throw error; } };
  try {
    const parts = new Map();
    for (const row of records) {
      if (!row || typeof row.name !== 'string' || !row.name || parts.has(row.name) ||
          !Number.isSafeInteger(row.bytes) || row.bytes < 0 || row.bytes > ARCHIVE_LIMITS.bytes ||
          typeof row.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(row.sha256)) return restored;
      parts.set(row.name, row);
    }
    const bound = parts.get(mainPath);
    if (!bound || bound.bytes > DOCX_LIMITS.xmlBytes) return restored;
    const nativePart = name => name.startsWith('word/') || name === '[Content_Types].xml' || name === '_rels/.rels';
    const current = new Map(files.entries.filter(row => !row.directory && nativePart(row.name)).map(row => [row.name, row]));
    const native = [...parts.values()].filter(row => nativePart(row.name));
    if (current.size !== native.length) return restored;
    for (const row of native) {
      await guarded.checkpoint();
      const entry = current.get(row.name);
      if (!entry || row.name !== mainPath && (entry.size !== row.bytes || await sha256(await files.read(row.name)) !== row.sha256)) return restored;
    }
    const document = new DOMParser().parseFromString('<html><body></body></html>', 'text/html');
    const root = document.documentElement;
    if (!root?.ownerDocument?.createElement('template')?.content) return restored;
    const env = {}, blocks = docxSourceBlocks(source, env), candidates = [];
    for (const block of blocks || []) {
      await guarded.checkpoint();
      if (!['bullet_list_open', 'ordered_list_open'].includes(block.type)) continue;
      const model = docxSourceModel(root, source.slice(block.start, block.stop), {canonical: source},
        {references: {...env.references}, abbreviations: env.abbreviations});
      const list = model.blocks.length === 1 && model.blocks[0];
      if (list?.type !== 'list' || !list.items.length || list.items.length > DOCX_LIMITS.paragraphs ||
          !list.items.some(item => ['before','after','line'].some(key => item.layout?.[key] != null)) ||
          list.items.some(item => item.continuation || item.task != null || item.heading || item.quote || item.code ||
            item.runs.some(run => !['text','bookmarkStart','bookmarkEnd'].includes(run.type)))) continue;
      const sourceRoot = docxRoots.get(model).root, listNode = sourceRoot.children[0];
      if (sourceRoot.children.length !== 1 || !['UL','OL'].includes(listNode?.tagName)) continue;
      const nodes = Array.from(listNode.querySelectorAll('li')), parents = new Map();
      if (nodes.length !== list.items.length) continue;
      const items = nodes.map((li, at) => {
        const owner = li.parentNode, parent = owner.parentNode?.closest?.('ul,ol');
        let depth = 0, ancestor = owner;
        while (ancestor && ancestor !== listNode) { depth++; ancestor = ancestor.parentNode?.closest?.('ul,ol'); }
        if (ancestor !== listNode || depth !== list.items[at].level || depth > 8 || owner !== listNode && !parents.has(parent)) return null;
        if (!parents.has(owner)) parents.set(owner, {loose: list.items[at].loose, parent: parents.get(parent)});
        const paragraph = Array.from(li.children).find(node => node.tagName === 'P');
        const marker = decodeLayoutAttribute(paragraph?.getAttribute('data-md-layout'));
        const layout = marker ? parseLayout(marker) : {};
        return layout && formatLayout(layout) === formatLayout(list.items[at].layout || {}) ? {marker, layout, level: depth, list: parents.get(owner)} : null;
      });
      const text = commentProjection([list]).text.split('\u2029'); text.pop();
      if (items.some(item => !item) || text.length !== items.length) continue;
      candidates.push({key: JSON.stringify(text), text, items});
    }
    if (!candidates.length) return restored;
    const model = docxSourceModel(root, source, {canonical: source});
    const projected = [], sourceLists = [];
    for (const block of model.blocks) {
      const text = commentProjection([block]).text.split('\u2029'); text.pop();
      if (block.type === 'list') sourceLists.push({key: JSON.stringify(text), start: projected.length, count: text.length});
      for (const value of text) projected.push(value);
    }
    const generated = new Map((await buildDocx(model, {canonical: source, work: guarded}, false, true)).map(row => [row.name, row.bytes]));
    if ([...generated.keys()].filter(nativePart).length !== native.length) return restored;
    for (const row of native) {
      await guarded.checkpoint();
      const bytes = generated.get(row.name);
      if (!bytes || bytes.length !== row.bytes || await sha256(bytes) !== row.sha256) return restored;
    }
    const boundary = node => {
      if (!node) return '';
      if (is(node, 'w', 'sectPr')) return wordXml(node);
      const properties = child(node, 'w', 'pPr');
      if (!is(node, 'w', 'p') || child(properties, 'w', 'numPr') || child(properties, 'w', 'sectPr') ||
          on(child(properties, 'w', 'pageBreakBefore')) === true ||
          Array.from(descendants(node, 'w', 'br')).some(part => ['page','column'].includes(attr(part, 'w', 'type')))) return null;
      return wordXml(properties);
    };
    const groups = body => {
      const nodes = Array.from(body?.children || []), result = [];
      const positions = new Map(Array.from(descendants(body, 'w', 'p'), (node, at) => [node, at]));
      const listed = node => is(node, 'w', 'p') && child(child(node, 'w', 'pPr'), 'w', 'numPr');
      for (let at = 0; at < nodes.length;) {
        const first = at, list = [];
        while (at < nodes.length && listed(nodes[at])) list.push(nodes[at++]);
        if (!list.length) { at++; continue; }
        const before = boundary(nodes[first - 1]), after = boundary(nodes[at]);
        result.push({key: JSON.stringify(list.map(wordText)), list, before, after, start: positions.get(list[0])});
      }
      return result;
    };
    const unique = rows => {
      const byKey = new Map();
      for (const row of rows) byKey.set(row.key, byKey.has(row.key) ? null : row);
      return byKey;
    };
    const original = nativeWordDocument(new TextDecoder().decode(generated.get(mainPath)));
    const originalBody = child(original, 'w', 'body'), paragraphs = Array.from(descendants(originalBody, 'w', 'p'));
    if (projected.length !== paragraphs.length || paragraphs.some((node, at) => wordText(node) !== projected[at])) return restored;
    const saved = unique(candidates), sourcePositions = unique(sourceLists), before = unique(groups(originalBody)), after = unique(groups(child(main, 'w', 'body')));
    const projectedText = '\u2029' + projected.join('\u2029') + '\u2029';
    for (const [key, sourceList] of saved) {
      await guarded.checkpoint();
      if (!sourceList) continue;
      const sequence = '\u2029' + sourceList.text.join('\u2029') + '\u2029', occurrence = projectedText.indexOf(sequence);
      if (occurrence < 0 || projectedText.indexOf(sequence, occurrence + 1) >= 0) continue;
      const position = sourcePositions.get(key), was = before.get(key), now = after.get(key);
      if (!position || !was || !now || position.start !== was.start || position.count !== was.list.length ||
          was.before === null || was.after === null || was.before !== now.before || was.after !== now.after ||
          was.list.length !== sourceList.items.length || now.list.some((node, at) => wordXml(node) !== wordXml(was.list[at]) ||
            val(child(child(child(node, 'w', 'pPr'), 'w', 'numPr'), 'w', 'ilvl')) !== String(sourceList.items[at].level))) continue;
      now.list.forEach((node, at) => restored.set(node, sourceList.items[at]));
    }
    guarded.check();
    return restored;
  } catch (error) {
    if (interrupted) throw interrupted;
    work.check();
    if (error?.name === 'AbortError' || ['cancelled','document_authority_changed'].includes(error?.code)) throw error;
    return new Map();
  }
}
function standingComments(source, parsed = parseComments(source)) {
  const threads = commentThreads(source, parsed), kept = threads.length ? new Set(parseComments(withoutTakenOut(source)).threads.map(thread => thread.id)) : null;
  return threads.filter(thread => kept.has(thread.id));
}
function projectDocxComments(root, model, canonical) {
  const parsed = parseComments(canonical), threads = standingComments(canonical, parsed);
  if (!threads.length) return model;
  const references = documentAssets(canonical).references, render = (source, env = {}) => {
    env.references = {...references};
    return docxSourceModel(root, source, {}, env);
  };
  const source = parsed.body, original = commentProjection(render(source).blocks);
  const actual = commentProjection(model.blocks);
  let marker = '\uFDD0RapierWordRange0\uFDD1';
  for (let counter = 1; source.includes(marker) || actual.text.includes(marker); counter++) marker = '\uFDD0RapierWordRange' + counter + '\uFDD1';
  const insertions = [], candidates = new Map();
  model.comments = threads.map((thread, index) => {
    const messages = thread.messages.map(message => ({...message, blocks: commentMessageBlocks(render(message.text))}));
    const review = {id: index, resolved: thread.resolved, messages, attached: false};
    const anchor = thread.anchor;
    if (anchor.status === 'attached' && anchor.kind !== 'document') {
      const start = marker + index + 'S' + marker, end = marker + index + 'E' + marker;
      candidates.set(review, {start, end});
      insertions.push({at: anchor.start, token: start}, {at: anchor.end, token: end});
    }
    return review;
  });
  if (!candidates.size) return model;
  const kept = original.text === actual.text ? null : alignedText(original.text, actual.text);
  insertions.sort((a, b) => b.at - a.at);
  let marked = source;
  for (const entry of insertions) marked = marked.slice(0, entry.at) + entry.token + marked.slice(entry.at);
  const projected = commentProjection(render(marked).blocks).text, removals = [];
  for (const [review, range] of candidates) for (const edge of ['start','end']) {
    const token = range[edge], at = projected.indexOf(token);
    if (at < 0 || projected.indexOf(token, at + token.length) !== -1) range.invalid = true;
    else removals.push({at, token, range, edge, review});
  }
  removals.sort((a, b) => a.at - b.at);
  let clean = '', cursor = 0;
  for (const entry of removals) {
    clean += projected.slice(cursor, entry.at); entry.range[entry.edge + 'At'] = clean.length; cursor = entry.at + entry.token.length;
  }
  clean += projected.slice(cursor);
  if (clean !== original.text) return model;
  for (const [review, range] of candidates) {
    if (range.invalid || range.endAt <= range.startAt) continue;
    if (kept) {
      let first = range.startAt, last = range.endAt - 1;
      while (first <= last && kept[first] < 0) first++;
      while (last >= first && kept[last] < 0) last--;
      if (first > last) continue;
      range.startAt = kept[first]; range.endAt = kept[last] + 1;
    }
    const start = actual.slots.find(slot => slot.start <= range.startAt && range.startAt < slot.end),
      end = [...actual.slots].reverse().find(slot => slot.start < range.endAt && range.endAt <= slot.end);
    if (!start || !end) continue;
    (start.value.commentEvents ||= []).push({at: range.startAt - start.start, id: review.id, start: true});
    (end.value.commentEvents ||= []).push({at: range.endAt - end.start, id: review.id, start: false});
    review.attached = true;
  }
  return model;
}

const RTL = String.raw`\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}`, RTL_LETTER = new RegExp('[' + RTL + ']', 'u');
const DIRECTION_RUNS = new RegExp(String.raw`\P{L}*(?:[R](?:[R]|\P{L})*|(?![R])\p{L}(?:(?![R])\p{L}|\P{L})*)|\P{L}+`.replaceAll('R', RTL), 'gu');
const directionRuns = text => RTL_LETTER.test(text) ? text.match(DIRECTION_RUNS) : [text];
export function docxBlocksFromDom(root, options = {}) { return finish(docxBlocksFromDomSteps(root, options)); }
export async function docxBlocksFromDomAsync(root, options = {}) { return finishAsync(docxBlocksFromDomSteps(root, options), options.work); }
export function finalizeDocxBlocks(model, {document, canonical} = {}) {
  const all = [...model.blocks, ...Array.from(model.notes.values()).flatMap(note => note.blocks || [])];
  model.unresolvedLinks = finish(docxNavigationSteps(all)).unresolvedLinks;
  const root = document ? document.createElement('div') : null;
  if (root) docxRoots.set(model, {root, canonical});
  return typeof canonical === 'string' && root ? projectDocxComments(root, model, canonical) : model;
}
function captionOf(all, lead) {
  const runs = all.filter(run => run.type !== 'bookmarkStart' && run.type !== 'bookmarkEnd').map(({color, family, halfPoints, size, rtl, language, ...marks}) => marks);
  const found = lead.exec(runs.map(run => run.type === 'text' ? run.text : '').join(''));
  let skip = found ? found[0].length : 0;
  const kept = [];
  for (const run of runs) {
    if (run.type !== 'text' || !skip) { kept.push(run); continue; }
    if (run.text.length <= skip) { skip -= run.text.length; continue; }
    kept.push({...run, text: run.text.slice(skip)}); skip = 0;
  }
  return {caption: kept.map(run => run.type === 'text' ? run.text : '').join('').trim(), captionRuns: kept};
}

function hasNonInlineChild(node) {
  for (let child = node.firstElementChild; child; child = child.nextElementSibling) {
    if (!INLINE_TAGS.has(child.tagName)) return true;
  }
  return false;
}

function ownTableRows(table) {
  const rows = [], stack = [];
  for (let child = table.lastElementChild; child; child = child.previousElementSibling) stack.push(child);
  while (stack.length) {
    const current = stack.pop();
    if (current.tagName === 'TABLE') continue;
    if (current.tagName === 'TR') rows.push(current);
    for (let child = current.lastElementChild; child; child = child.previousElementSibling) stack.push(child);
  }
  return rows;
}

function* docxBlocksFromDomSteps(root, {canonical, willTokens = [], pointSize = referenceType(typeof canonical === 'string' ? readDocumentSettings(canonical) : null).body, indentOffset = 0, chunk = false, pendingFootnotes = null} = {}) {
  const blocks = [], refs = new Map(), notes = new Map();
  const directionOf = element => {
    for (let node = element; node; node = node.parentNode) {
      const value = node.style?.direction || node.getAttribute?.('dir');
      if (value === 'rtl' || value === 'ltr') return value;
      if (value === 'auto') {
        const first = String(element.textContent || '').match(/\p{Letter}/u)?.[0];
        return first && RTL_LETTER.test(first) ? 'rtl' : 'ltr';
      }
    }
    return null;
  };
  const cloneDirected = function* (node) {
    const clone = yield* cloneTree(node), direction = directionOf(node);
    if (direction) clone.setAttribute('dir', direction);
    return clone;
  };
  const carriers = new Set(willTokens);
  const layoutOf = element => {
    const raw = element.tagName === 'IMG' ? element.getAttribute?.('data-rapier-image-layout') : null;
    if (raw) {
      const parsed = parseLayout(decodeLayoutAttribute(raw));
      if (parsed) return parsed;
    }
    const marker = element.getAttribute?.('data-md-layout');
    if (marker) {
      const parsed = parseLayout(decodeLayoutAttribute(marker));
      if (parsed) return parsed;
    }
    const align = element.getAttribute?.('data-md-align') || element.style?.textAlign || element.getAttribute?.('align');
    const layout = /^(?:P|H[1-6])$/.test(element.tagName) ? textLayout(element.style, {pointSize, offset: indentOffset}) : {};
    const width = element.tagName === 'IMG' ? element.getAttribute?.('width')?.trim() : null;
    if (/^\d+$/.test(width || '') && Number.isSafeInteger(+width) && +width > 0) layout.pixelWidth = +width;
    if (['left', 'center', 'right', 'justify'].includes(align)) layout.align = align;
    return Object.keys(layout).length ? layout : null;
  };
  const runsOf = function* (node, style = {}, out = [], mathPointSize = pointSize) {
    const direction = directionOf(node);
    if (direction) style = {...style, rtl: direction === 'rtl'};
    const ownFamily = domFontFamily(node);
    if (ownFamily) style = {...style, family: ownFamily};
    const typed = typography.nodeStyle(node);
    if (typed.size) style = {...style, halfPoints: typography.size(typed.size).halfPoints};
    if (typed.color) style = {...style, color: typed.color};
    const anchor = node.getAttribute?.('id') || (node.tagName === 'A' && node.getAttribute('name'));
    const bookmark = anchor ? {anchor} : null;
    if (bookmark) out.push({type: 'bookmarkStart', bookmark});
    let nonInline;
    for (let child = node.firstChild; child; child = child.nextSibling) {
      yield;
      if (child.nodeType === 3) {
        const value = child.previousSibling?.nodeName === 'BR' ? child.nodeValue.replace(/^\n/, '') : child.nodeValue;
        if (/^[ \r\n]*$/.test(value) && (nonInline ??= hasNonInlineChild(node))) continue;
        if (value) for (const text of directionRuns(style.code ? value.replace(/\r\n?|\n/g, ' ') : value.replace(/[ \r\n]+/g, ' '))) {
          const rtl = RTL_LETTER.test(text) ? true : style.rtl && /\p{L}/u.test(text) ? false : style.rtl;
          out.push({...style, type: 'text', text, ...(rtl == null ? {} : {rtl})});
        }
        continue;
      }
      if (child.nodeType !== 1) continue;
      const tag = child.tagName;
      if (child.localName?.toLowerCase() === 'math') { out.push(mathmlRecord(child, style)); continue; }
      if (tag === 'BR') { out.push({...style, type: 'text', text: '\n'}); continue; }
      if (tag === 'IMG') {
        const src = child.getAttribute('src') || '';
        if (/^data:image\//i.test(src)) out.push({...style, type: 'image', alt: child.getAttribute('alt') || '', title: child.getAttribute('title'), src, ref: null,
          layout: layoutOf(child), original: animationOf(child)});
        continue;
      }
      if (tag === 'SUP') {
        const rawHref = child.querySelector('a')?.getAttribute('href') || '';
        if (child.classList.contains('footnote-ref') || FOOTNOTE_ID.test(rawHref)) {
          const id = footnoteTail(rawHref) || child.textContent.trim();
          const footnoteRun = {...style, type: 'footnote', id};
          if (pendingFootnotes && rawHref) pendingFootnotes.push([footnoteRun, rawHref]);
          out.push(footnoteRun);
          continue;
        }
      }
      if (tag === 'SPAN' && (child.classList.contains('math-rendered') || child.classList.contains('math-placeholder') || child.hasAttribute('data-rapier-math-source'))) {
        out.push(mathRunFromDom(child, style, mathPointSize));
        continue;
      }
      const next = {...style};
      if (child.style?.fontVariantCaps === 'small-caps' || child.style?.fontVariant === 'small-caps') next.smallCaps = true;
      if (child.hasAttribute('lang')) next.language = languageTag(child.getAttribute('lang'));
      const ink = tag === 'SPAN' ? parseInkBody(child.getAttribute('data-rapier-ink')) : null;
      if (ink?.kind === 'under') next.underline = true;
      else if (ink?.kind === 'strike') next.strike = true;
      if (tag === 'STRONG' || tag === 'B') next.bold = true;
      else if (tag === 'EM' || tag === 'I') next.italic = true;
      else if (tag === 'U' || tag === 'INS') next.underline = true;
      else if (tag === 'DEL' || tag === 'S' || tag === 'STRIKE') next.strike = true;
      else if (tag === 'CODE' || tag === 'KBD' || tag === 'SAMP') { next.code = true; next.family = null; }
      else if (tag === 'ABBR') next.abbreviation = {title: child.getAttribute('title') || ''};
      else if (tag === 'SUB') next.sub = true;
      else if (tag === 'SUP') next.sup = true;
      else if (tag === 'MARK') next.highlight = HIGHLIGHT_TO_DOCX[child.getAttribute('data-rapier-highlight')] ? child.getAttribute('data-rapier-highlight') :
        cssColorHex(child.style?.backgroundColor) || 'default';
      else if (tag === 'SPAN' && child.hasAttribute('data-md-color')) next.color = child.getAttribute('data-md-color');
      else if (tag === 'SPAN' && cssColorHex(child.style?.color)) next.color = cssColorHex(child.style.color);
      else if (tag === 'A') {
        const href = child.getAttribute('href') || '';
        if (href.startsWith('#') || LINK_SCHEMES.test(href)) { next.href = href; next.linkTitle = child.getAttribute('title'); }
      }
      if (INLINE_TAGS.has(tag)) yield* runsOf(child, next, out, mathPointSize);
      else yield* runsOf(child, style, out, mathPointSize);
    }
    const last = out.at(-1);
    if (last?.type === 'text' && !last.code && node.hasAttribute?.('data-md-layout') && /(?:^|\S) $/.test(last.text)) { last.text = last.text.slice(0, -1); if (!last.text) out.pop(); }
    if (bookmark) out.push({type: 'bookmarkEnd', bookmark});
    return out;
  };
  const codeRunsOf = node => {
    const runs = [];
    const visit = (part, inherited = {}) => {
      if (part.nodeType === 3) { if (part.nodeValue) runs.push({...inherited, type: 'text', text: part.nodeValue, code: true}); return; }
      if (part.nodeType !== 1) return;
      const style = {...inherited}, color = cssColorHex(part.style?.color), weight = part.style?.fontWeight, italic = part.style?.fontStyle;
      if (color) style.color = color;
      if (weight) style.bold = weight === 'bold' || Number(weight) >= 600;
      if (italic) style.italic = /^(?:italic|oblique)/.test(italic);
      if (/^(?:STRONG|B)$/.test(part.tagName)) style.bold = true;
      if (/^(?:EM|I)$/.test(part.tagName)) style.italic = true;
      for (let child = part.firstChild; child; child = child.nextSibling) visit(child, style);
    };
    visit(node);
    if (runs.length) runs.at(-1).text = runs.at(-1).text.replace(/\n$/, '');
    return runs.some(run => run.color || run.bold || run.italic) ? runs : null;
  };
  const listItems = function* (list, level, items, inheritedOffset = indentOffset) {
    const ordered = list.tagName === 'OL';
    const listOffset = textLayout(list.style, {pointSize, offset: inheritedOffset}).indent || 0;
    let start = ordered ? parseInt(list.getAttribute('start') || '1', 10) : null;
    const loose = Array.from(list.children).some(li => Array.from(li.children).some(child => child.tagName === 'P' && !child.hasAttribute('data-md-layout-tight')));
    const delimiter = list.getAttribute('data-rapier-list-delimiter') === ')' ? ')' : '.';
    for (const li of Array.from(list.children)) {
      yield;
      if (li.tagName !== 'LI') continue;
      const authored = ordered && /^\d{1,9}$/.exec(li.getAttribute('data-rapier-list-ordinal') || '');
      if (authored) start = Number(authored[0]);
      const own = yield* cloneDirected(li);
      const itemOffset = textLayout(own.style, {listMarker: true, pointSize, offset: listOffset}).marker || 0;
      const isList = child => /^(UL|OL)$/.test(child.tagName);
      const text = Array.from(own.childNodes).filter(child => !isList(child)).map(child => child.textContent || '').join('');
      const checkbox = own.querySelector('input[type="checkbox"]');
      const task = checkbox ? checkbox.checked || checkbox.hasAttribute('checked') : /^\s*[☐☒]/.test(text) ? text.trim().startsWith('☒') : null;
      let taskLength = 0;
      if (checkbox) checkbox.remove();
      else if (task != null) {
        const removeGlyph = node => {
          if (node.nodeType === 3 && /[☐☒]/.test(node.nodeValue)) {
            node.nodeValue = node.nodeValue.replace(/^\s*[☐☒]\s?/, prefix => { taskLength = prefix.length; return ''; }); return true;
          }
          return !isList(node) && Array.from(node.childNodes || []).some(removeGlyph);
        };
        Array.from(own.childNodes).some(removeGlyph);
      }
      const anchor = own.getAttribute('id');
      own.removeAttribute('id');
      let group = own.cloneNode(false), first = true;
      const begin = paragraph => {
        const runs = paragraph?.runs || [];
        if (anchor) {
          const bookmark = {anchor};
          runs.unshift({type: 'bookmarkStart', bookmark});
          runs.push({type: 'bookmarkEnd', bookmark});
        }
        const layout = {...paragraph?.layout};
        if (paragraph?.type === 'paragraph' && itemOffset && !Object.hasOwn(layout, 'marker')) layout.marker = itemOffset;
        items.push({level, ordered, task, start, ...(ordered ? {delimiter} : {}), runs, loose, layout: Object.keys(layout).length ? layout : null,
          heading: paragraph?.type === 'heading' ? paragraph.level : null,
          quote: paragraph?.type === 'quote', ...(paragraph?.type === 'quote' && paragraph.color ? {quoteColor: paragraph.color} : {}),
          direction: directionOf(li), nativeQuote: paragraph?.nativeQuote, code: paragraph?.type === 'code',
          firstLineEnd: paragraph?.firstLineEnd == null ? null : Math.max(0, paragraph.firstLineEnd - taskLength),
          initialFont: paragraph?.initialFont, initialHalfPoints: paragraph?.initialHalfPoints});
        first = false;
      };
      const flush = function* () {
        for (const fromStart of [true, false]) {
          let edge;
          while ((edge = fromStart ? group.firstChild : group.lastChild)?.nodeType === 3 && /^[ \r\n]*$/.test(edge.nodeValue)) edge.remove();
        }
        if (!group.firstChild) return;
        const content = yield* nestedBlocks(group, itemOffset);
        if (first) {
          if (content[0]?.type === 'image') {
            const image = content.shift();
            begin({runs: [image]});
            if (image.caption) content.unshift({type: 'paragraph', runs: [{type: 'text', text: 'Figure: '}, ...(image.captionRuns || [{type: 'text', text: image.caption}])].map(run => ({italic: true, size: 21, ...run})), layout: {align: 'center'}});
          } else if (content[0]?.type === 'code') {
            const code = content.shift(), lines = code.text.split('\n'), firstLine = lines.shift();
            const slice = (from, to) => {
              let at = 0;
              return (code.runs || [{type: 'text', text: code.text, code: true}]).flatMap(run => {
                const start = at; at += run.text.length;
                return start < to && at > from ? [{...run, text: run.text.slice(Math.max(0, from - start), to - start)}] : [];
              });
            };
            begin({type: 'code', runs: slice(0, firstLine.length)});
            if (lines.length) content.unshift({type: 'code', text: lines.join('\n'), ...(code.runs ? {runs: slice(firstLine.length + 1, code.text.length)} : {})});
          } else begin((content[0]?.type === 'paragraph' && !content[0].rule || ['heading', 'quote'].includes(content[0]?.type)) ? content.shift() : null);
        }
        if (content.length) items.push({level, continuation: true, blocks: content});
        group = own.cloneNode(false);
      };
      for (const child of Array.from(own.childNodes)) {
        if (isList(child)) {
          yield* flush();
          if (first) begin(null);
          yield* listItems(child, Math.min(8, level + 1), items, itemOffset);
        } else if (child.nodeType === 1 && !INLINE_TAGS.has(child.tagName)) {
          yield* flush(); group.appendChild(child); yield* flush();
        } else group.appendChild(child);
      }
      yield* flush();
      if (first) begin(null);
      if (ordered) start++;
    }
  };
  const nestedBlocks = function* (node, offset = indentOffset) {
    if (hasNonInlineChild(node)) {
      const nested = yield* docxBlocksFromDomSteps(node, {pointSize, indentOffset: offset, chunk: true, pendingFootnotes});
      for (const [id, note] of nested.notes) notes.set(id, note);
      return nested.blocks;
    }
    return [{type: 'paragraph', runs: yield* runsOf(node), layout: {...layoutOf(node), ...(offset ? {indent: offset} : {})}, direction: directionOf(node)}];
  };
  const cellText = function* (cell) {
    const blocks = yield* nestedBlocks(cell), layout = layoutOf(cell);
    for (const block of blocks) if (layout?.align && !block.layout?.align) block.layout = {...block.layout, align: layout.align};
    return {blocks, colspan: writtenInteger(cell.getAttribute('colspan'), 1, 1, DOCX_LIMITS.tableColumns),
      rowspan: writtenInteger(cell.getAttribute('rowspan'), 1, 1), header: cell.tagName === 'TH'};
  };
  const elements = [];
  let inlineGroup = null;
  for (let node = root.firstChild; node; node = node.nextSibling) {
    yield;
    if (node.nodeType === 1 && !INLINE_TAGS.has(node.tagName)) {
      inlineGroup = null; elements.push(node);
    } else if (node.nodeType === 1 || node.nodeType === 3 && (!/^[ \r\n]*$/.test(node.nodeValue) || inlineGroup)) {
      if (!inlineGroup) {
        inlineGroup = root.ownerDocument.createElement('p');
        const direction = directionOf(root);
        if (direction) inlineGroup.setAttribute('dir', direction);
        elements.push(inlineGroup);
      }
      inlineGroup.appendChild(yield* cloneTree(node));
    }
  }
  for (const element of elements) {
      yield;
    const tag = element.tagName;
    if (element.localName?.toLowerCase() === 'math') { blocks.push(mathmlRecord(element)); continue; }
    if (tag === 'P' && carriers.size && !element.firstElementChild && carriers.has(element.textContent)) {
      blocks.push({type: 'will', text: element.textContent});
      continue;
    }
    if (tag === 'SECTION' && (element.classList.contains('footnotes') || Array.from(element.querySelectorAll('li[id]')).some(li => footnoteTail(li.id)))) {
      for (const li of element.querySelectorAll('li[id]')) {
      yield;
        const clone = yield* cloneDirected(li);
        clone.querySelectorAll('a.footnote-backref, a[href*="fnref"]').forEach(a => {
          if (a.classList.contains('footnote-backref') && a.previousSibling?.nodeType === 3)
            a.previousSibling.nodeValue = a.previousSibling.nodeValue.replace(/ $/, '');
          a.remove();
        });
        notes.set(footnoteTail(li.id) || li.id, {blocks: yield* nestedBlocks(clone)});
      }
      continue;
    }
    if (tag === 'DETAILS') {
      const clone = yield* cloneDirected(element), summary = Array.from(clone.children).find(node => node.tagName === 'SUMMARY');
      const runs = summary ? yield* runsOf(summary) : [];
      summary?.remove();
      blocks.push({type: 'details', open: element.hasAttribute('open'), runs, blocks: yield* nestedBlocks(clone)}); continue;
    }
    if (tag === 'HR' && element.classList.contains('footnotes-sep')) continue;
    if ((tag === 'DIV' || tag === 'P') && (element.getAttribute('data-md-break') === 'page' || /page-break-before\s*:\s*always/i.test(element.getAttribute('style') || '')) && !element.textContent.trim()) { blocks.push({type: 'break'}); continue; }
    if (/^H[1-6]$/.test(tag)) {
      const level = Number(tag[1]), size = Math.round(pointSize * DOCX_HEADING_SCALE[level - 1] * 2) / 2;
      blocks.push({type: 'heading', level, runs: yield* runsOf(element, {}, [], size), layout: layoutOf(element), direction: directionOf(element)}); continue;
    }
    if (tag === 'HR') { blocks.push({type: 'paragraph', runs: [], layout: null, rule: true}); continue; }
    if (tag === 'PRE') {
      const runs = codeRunsOf(element), language = (element.querySelector('code')?.getAttribute('class') || '').split(/\s+/).find(name => /^language-[^()]+$/.test(name))?.slice(9);
      blocks.push({type: 'code', text: element.textContent.replace(/\n$/, ''), ...(runs ? {runs} : {}), ...(language ? {language} : {})}); continue;
    }
    if (tag === 'BLOCKQUOTE') {
      const label = element.querySelector(':scope > p:first-child > strong:first-child');
      const kind = label && /^(Note|Tip|Important|Warning|Caution|Danger|Info): $/.test(label.textContent) ? label.textContent.slice(0, -2).toUpperCase() : null;
      const color = cssColorHex(element.style?.borderInlineStartColor);
      const decoration = {...(kind ? {kind} : {}), ...(color ? {color} : {})};
      const clone = yield* cloneDirected(element);
      if (kind) clone.querySelector(':scope > p:first-child > strong:first-child').remove();
      const content = yield* nestedBlocks(clone);
      const nativeQuote = !kind;
      if (content.length === 1 && content[0].type === 'paragraph') {
        blocks.push({...content[0], type: kind ? 'callout' : 'quote', ...decoration,
          ...(nativeQuote ? {nativeQuote: true} : {}), direction: directionOf(element)});
      } else blocks.push({type: kind ? 'callout' : 'quote', ...decoration,
        blocks: nativeQuote ? content.map(block => block.type === 'paragraph' ? {...block, type: 'quote', nativeQuote: true, quoteMember: true} : block) : content,
        direction: directionOf(element)});
      continue;
    }
    if (tag === 'DL') {
      for (const child of Array.from(element.children)) {
        yield;
        if (child.tagName === 'DT') blocks.push({type: 'paragraph', runs: yield* runsOf(child), layout: null, direction: directionOf(child), definition: 'term'});
        else if (child.tagName === 'DD') for (const block of yield* nestedBlocks(child)) blocks.push(block.type === 'paragraph' && !block.rule ? {...block, definition: 'detail'} : block);
      }
      continue;
    }
    if (tag === 'UL' || tag === 'OL') { const items = []; yield* listItems(element, 0, items); if (items.length) blocks.push({type: 'list', items}); continue; }
    if (tag === 'TABLE' || (tag === 'DIV' && element.querySelector(':scope > table'))) {
      const table = tag === 'TABLE' ? element : element.querySelector(':scope > table');
      const rows = ownTableRows(table);
      const header = [];
      let hasTh = false;
      if (rows.length) {
        for (let cell = rows[0].firstElementChild; cell; cell = cell.nextElementSibling) {
          if (cell.tagName === 'TH') { hasTh = true; break; }
        }
      }
      if (hasTh) {
        for (let cell = rows[0].firstElementChild; cell; cell = cell.nextElementSibling) header.push(yield* cellText(cell));
      }
      const body = [];
      for (let at = header.length ? 1 : 0; at < rows.length; at++) {
        const cells = [];
        for (let cell = rows[at].firstElementChild; cell; cell = cell.nextElementSibling) cells.push(yield* cellText(cell));
        body.push(cells); yield;
      }
      blocks.push({type: 'table', header, rows: body, caption: null, direction: directionOf(table)});
      continue;
    }
    if (tag === 'P' && element.classList.contains('rapier-table-caption') && blocks.length && blocks.at(-1).type === 'table') {
      Object.assign(blocks.at(-1), captionOf(yield* runsOf(element), /^(?:Table:|:) +/));
      continue;
    }
    if (tag === 'P' && element.classList.contains('rapier-figure-caption') && blocks.length && blocks.at(-1).type === 'image') {
      Object.assign(blocks.at(-1), captionOf(yield* runsOf(element), /^Figure: +/));
      continue;
    }
    if (['P', 'DIV', 'FIGURE', 'DETAILS', 'SECTION', 'ARTICLE', 'ASIDE', 'MAIN', 'HEADER', 'FOOTER'].includes(tag)) {
      if (tag !== 'P' && hasNonInlineChild(element)) {
        blocks.push(...(yield* nestedBlocks(element)));
        continue;
      }
      const images = element.firstElementChild ? element.querySelectorAll('img') : [];
      if (images.length === 1 && !element.textContent.trim()) {
        const image = images[0], link = image.closest('a'), href = link?.getAttribute('href') || '';
        const linked = href.startsWith('#') || LINK_SCHEMES.test(href) ? {href, linkTitle: link.getAttribute('title')} : {};
        blocks.push({type: 'image', ...linked, alt: image.getAttribute('alt') || '', title: image.getAttribute('title'), src: image.getAttribute('src') || '', ref: null, layout: layoutOf(image) || layoutOf(element), original: animationOf(image),
          capHeight: writtenInteger(image.getAttribute('data-md-picture-cap-height'), null, 1),
          capTop: writtenInteger(image.getAttribute('data-md-picture-cap-top'), null)});
        continue;
      }
      const runs = yield* runsOf(element);
      const blank = runs.length === 1 && runs[0].type === 'text' && /^(?:\u00a0+|\n)$/.test(runs[0].text);
      blocks.push({type: 'paragraph', runs: blank ? [] : runs, layout: layoutOf(element), direction: directionOf(element),
        firstLineEnd: writtenInteger(element.getAttribute('data-md-first-line-end'), null),
        initialFont: wordFont(element.getAttribute('data-md-initial-font')),
        initialHalfPoints: writtenInteger(element.getAttribute('data-md-initial-size'), null, 1, 3276)});
      continue;
    }
    blocks.push({type: 'paragraph', runs: yield* runsOf(element), layout: null});
  }
  if (chunk) return {blocks, refs, notes};
  const model = {blocks, refs, notes, unresolvedLinks: (yield* docxNavigationSteps([...blocks, ...Array.from(notes.values()).flatMap(note => note.blocks || [])])).unresolvedLinks};
  docxRoots.set(model, {root, canonical});
  return typeof canonical === 'string' ? projectDocxComments(root, model, canonical) : model;
}

function rPrXml(style) {
  const bits = [];
  if (style.characterStyle) bits.push('<w:rStyle w:val="' + escape(style.characterStyle) + '"/>');
  const family = wordFamily(style.family) || style.font || (style.code ? MONO_FAMILY : '');
  if (family) bits.push(fontFamilyXml(family));
  if (style.bold) bits.push('<w:b/>');
  if (style.italic) bits.push('<w:i/>');
  if (style.underline) bits.push('<w:u w:val="single"/>');
  if (style.strike) bits.push('<w:strike/>');
  if (style.smallCaps) bits.push('<w:smallCaps/>');
  const halfPoints = style.halfPoints ?? style.size;
  if (halfPoints != null) {
    const size = Math.round(Number(halfPoints));
    if (!Number.isFinite(Number(halfPoints)) || size < 1 || size > 3276)
      return fail('DOCX cannot represent this run size in half-points.', 'docx_run_size');
    bits.push('<w:sz w:val="' + size + '"/><w:szCs w:val="' + size + '"/>');
  }
  if (languageTag(style.language)) bits.push('<w:lang w:val="' + languageTag(style.language) + '"/>');
  if (style.color && /^#[0-9a-f]{6}$/i.test(style.color)) bits.push('<w:color w:val="' + style.color.slice(1).toLowerCase() + '"/>');
  if (style.highlight && /^#[0-9a-f]{6}$/i.test(style.highlight)) bits.push('<w:shd w:val="clear" w:color="auto" w:fill="' + style.highlight.slice(1).toUpperCase() + '"/>');
  else if (style.highlight === 'yellow') bits.push('<w:shd w:val="clear" w:color="auto" w:fill="' + HIGHLIGHT_HEX.yellow.slice(1).toUpperCase() + '"/>');
  else if (style.highlight && HIGHLIGHT_TO_DOCX[style.highlight]) bits.push('<w:highlight w:val="' + HIGHLIGHT_TO_DOCX[style.highlight] + '"/>');
  if (style.sub) bits.push('<w:vertAlign w:val="subscript"/>');
  else if (style.sup) bits.push('<w:vertAlign w:val="superscript"/>');
  if (style.vanish) bits.push('<w:vanish/>');
  if (style.rtl != null) bits.push('<w:rtl w:val="' + (style.rtl ? '1' : '0') + '"/>');
  return bits.length ? '<w:rPr>' + bits.join('') + '</w:rPr>' : '';
}

function fontFamilyXml(family) {
  const face = escape(family);
  return '<w:rFonts w:ascii="' + face + '" w:hAnsi="' + face + '" w:eastAsia="' + face + '" w:cs="' + face + '"/>';
}

function tXml(text, style = {}) {
  return '<w:r>' + rPrXml(style) + String(text).split(/([\n\t])/).map(part => part === '\n' ? '<w:br/>' :
    part === '\t' ? '<w:tab/>' : '<w:t xml:space="preserve">' + escape(part).replace(/\r/g, '&#13;') + '</w:t>').join('') + '</w:r>';
}

function pPrXml({styleId, outline, align, numId, ilvl, borders, shading, ind, numTab, leftTab, direction, before, after, line, lineRule = 'atLeast', keepNext, hyphens, hanging, frame} = {}) {
  const bits = [];
  if (styleId) bits.push('<w:pStyle w:val="' + escape(styleId) + '"/>');
  if (keepNext) bits.push('<w:keepNext/>');
  if (frame) bits.push('<w:framePr w:dropCap="drop" w:lines="' + writtenInteger(frame, null, 1, 12) + '" w:hSpace="80" w:wrap="around" w:vAnchor="text" w:hAnchor="text"/>');
  if (numId != null) bits.push('<w:numPr><w:ilvl w:val="' + (ilvl || 0) + '"/><w:numId w:val="' + numId + '"/></w:numPr>');
  if (borders) bits.push(direction === 'rtl' ? borders.replace('<w:left ', '<w:right ') : borders);
  if (shading) bits.push(shading);
  if (numTab != null) bits.push('<w:tabs><w:tab w:val="num" w:pos="' + writtenInteger(numTab, null, -2147483648) + '"/></w:tabs>');
  else if (leftTab != null) bits.push('<w:tabs><w:tab w:val="left" w:pos="' + writtenInteger(leftTab, null, -2147483648) + '"/></w:tabs>');
  if (hyphens === 'auto') bits.push('<w:suppressAutoHyphens w:val="0"/>');
  if (hanging === 'on') bits.push('<w:overflowPunct/>');
  else if (hanging === 'off') bits.push('<w:overflowPunct w:val="0"/>');
  if (direction) bits.push('<w:bidi w:val="' + (direction === 'rtl' ? '1' : '0') + '"/>');
  if (before != null || after != null || line != null) bits.push(spacingXml({before, after, line, lineRule}));
  if (ind) bits.push(ind);
  if (align && ['left', 'right', 'center', 'both'].includes(align)) bits.push('<w:jc w:val="' + align + '"/>');
  if (outline != null) bits.push('<w:outlineLvl w:val="' + outline + '"/>');
  return bits.length ? '<w:pPr>' + bits.join('') + '</w:pPr>' : '';
}

function pXml(inner, props) { return '<w:p>' + pPrXml(props) + inner + '</w:p>'; }

function spacingXml({before, after, line, lineRule = 'atLeast'}) {
  const measure = value => writtenInteger(Math.round(value));
  return '<w:spacing' + (before != null ? ' w:before="' + measure(before) + '"' : '') +
    (after != null ? ' w:after="' + measure(after) + '"' : '') +
    (line != null ? ' w:line="' + measure(line) + '" w:lineRule="' + lineRule + '"' : '') + '/>';
}

function ownSpacingOf(layout) {
  const own = {};
  if (layout?.before != null) own.before = Math.round(layout.before * 20);
  if (layout?.after != null) own.after = Math.round(layout.after * 20);
  if (typeof layout?.line === 'number') { own.line = Math.round(layout.line * 240); own.lineRule = 'auto'; }
  else if (typeof layout?.line === 'string') {
    const m = /^(\d+(?:\.\d+)?)pt(\+?)$/.exec(layout.line);
    if (m) { own.line = Math.round(Number(m[1]) * 20); own.lineRule = m[2] ? 'atLeast' : 'exact'; }
  }
  return own;
}

function jcOf(layout) {
  const value = layout?.align;
  return value === 'justify' ? 'both' : ['left', 'right', 'center'].includes(value) ? value : null;
}

function indOf(layout, {first = true, base = 0, pointSize = referenceType(null).body, hanging = null} = {}) {
  const step = pointSize * 40;
  const left = Math.round(base + (layout?.indent || 0) * step);
  const firstLine = first && layout?.first ? Math.round(layout.first * step) : -Math.round(hanging);
  writtenInteger(left, null, -2147483648);
  writtenInteger(Math.abs(firstLine));
  if (!left && !firstLine && hanging == null) return '';
  return '<w:ind' + (left ? ' w:left="' + left + '"' : '') +
    (firstLine > 0 ? ' w:firstLine="' + firstLine + '"' : firstLine < 0 ? ' w:hanging="' + -firstLine + '"' :
      hanging != null ? ' w:hanging="0"' : '') + '/>';
}

function referenceType(settings) {
  const body = settings?.fontsize ? settings.fontsize.unit * 12 : 13.2;
  return {body, line: settings?.linestretch ? body * settings.linestretch.factor : settings?.fontsize ? body * DOCUMENT_LEADING : 21};
}

function nativeDocumentSpacing(settings, kind = 'paragraph', size = referenceType(settings).body) {
  const row = documentSpacing(settings, kind);
  return {before: Math.round(row.before * 20), after: Math.round(row.after * 20), line: Math.round(size * row.line * 20),
    lineRule: settings?.spacing?.[kind]?.line != null ? 'exact' : 'atLeast'};
}
function referenceSpacing(settings) {
  return {paragraph: nativeDocumentSpacing(settings).after, block: nativeDocumentSpacing(settings, 'list').after,
    heading: [nativeDocumentSpacing(settings, 'h1').before, nativeDocumentSpacing(settings, 'h1').after]};
}

function wordBodyFace(settings) {
  return (settings?.mainfont || settings?.defaultfont || settings?.sansfont)?.word;
}

function documentDefaultsXml(settings, hyphens) {
  if (!settings && !hyphens) return '';
  const type = referenceType(settings), half = writtenInteger(Math.max(1, Math.round(type.body * 2)));
  const run = [];
  const family = wordBodyFace(settings) || SANS_FAMILY;
  if (family) run.push(fontFamilyXml(family));
  run.push('<w:sz w:val="' + half + '"/><w:szCs w:val="' + half + '"/>');
  if (languageTag(settings?.lang)) run.push('<w:lang w:val="' + documentLanguage(settings) + '"/>');
  const spacing = spacingXml(nativeDocumentSpacing(settings));
  return '<w:docDefaults>' +
    (run.length ? '<w:rPrDefault><w:rPr>' + run.join('') + '</w:rPr></w:rPrDefault>' : '') +
    '<w:pPrDefault><w:pPr>' + (hyphens ? '<w:suppressAutoHyphens/>' : '') + spacing + '</w:pPr></w:pPrDefault>' +
    '</w:docDefaults>';
}

export const WORD_PAGE_LIMIT = 31680;
export function wordPage(settings) {
  const width = settings?.papersize?.width || 12240, height = settings?.papersize?.height || 15840;
  const scale = Math.min(1, WORD_PAGE_LIMIT / Math.max(width, height)), fit = value => Math.round(value * scale);
  return {width: fit(width), height: fit(height),
    margins: Object.fromEntries(['top', 'right', 'bottom', 'left'].map(side => [side, fit(settings?.geometry?.[side] ?? 1440)]))};
}

function sectionPropertiesXml(settings, footerId, headerId = '') {
  const base = !settings || (!settings.papersize && !settings.geometry && !footerId && !headerId);
  if (base) return '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/>' +
    '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>';
  const {width, height, margins} = wordPage(settings);
  const footer = (headerId ? '<w:headerReference w:type="default" r:id="' + headerId + '"/>' : '') + (footerId ? '<w:footerReference w:type="default" r:id="' + footerId + '"/>' : '');
  return '<w:sectPr>' + footer + '<w:pgSz w:w="' + width + '" w:h="' + height + '"/>' +
    '<w:pgMar w:top="' + margins.top + '" w:right="' + margins.right + '" w:bottom="' + margins.bottom + '" w:left="' + margins.left + '" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>';
}

function pageNumberFooterXml() {
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
    '<w:ftr xmlns:w="' + NS.w[0] + '" xmlns:xml="http://www.w3.org/XML/1998/namespace"><w:p><w:pPr><w:jc w:val="center"/></w:pPr>' +
    '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r>' +
    '<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p></w:ftr>';
}

function corePropertiesXml(settings) {
  if (!settings || (!settings.title && !settings.subtitle)) return null;
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
    '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/">' +
    (settings.title ? '<dc:title>' + escape(settings.title) + '</dc:title>' : '') +
    (settings.subtitle ? '<dc:subject>' + escape(settings.subtitle) + '</dc:subject>' : '') +
    '</cp:coreProperties>';
}

export function writeDocx(input, options = {}) { return buildDocx(input, options); }

const wordFaces = new Map();
async function wordFace(font) {
  if (!wordFaces.has(font)) {
    const bytes = font.read(), view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const sum = (from, length) => { let total = 0; for (let at = from; at < from + length; at += 4) total = (total + view.getUint32(at)) >>> 0; return total; };
    if (font.weight % 100) {
      const rows = Array.from({length: view.getUint16(4)}, (_, i) => 12 + 16 * i), row = tag => rows.find(at => String.fromCharCode(...bytes.subarray(at, at + 4)) === tag), os2 = row('OS/2'), head = view.getUint32(row('head') + 8);
      view.setUint16(view.getUint32(os2 + 8) + 4, font.style === 'Bold' ? 700 : 400);
      view.setUint32(os2 + 4, sum(view.getUint32(os2 + 8), view.getUint32(os2 + 12)));
      view.setUint32(head + 8, 0); view.setUint32(head + 8, (0xB1B0AFBA - sum(0, bytes.length)) >>> 0);
    }
    wordFaces.set(font, {bytes, sha256: font.weight % 100 ? await sha256(bytes) : font.sha256});
  }
  const {bytes, sha256: digest} = wordFaces.get(font);
  return {bytes: bytes.slice(), sha256: digest};
}
async function buildDocx(input, {convertImage, rewriteDocument, canonical, comparison, onReview, bom = false, work, wordLayout = false, houseFonts = []} = {}, native = false, finalParts = false) {
  check(work);
  const carriedWord = typeof canonical === 'string' ? readWordSidecar(canonical) : null;
  if (carriedWord?.record?.style) admitWordStyle(carriedWord.record.style);
  const tracking = carriedWord?.record?.tracking === true;
  const equations = [];
  const encodeXml = text => work ? finishAsync(encodeUtf8Steps(text), work) : xmlBytes(text);
  let emitted = 0;
  const tick = async () => {
    check(work);
    if (!needFrameYield(4)) return;
    await pause(work);
  };
  const model = input && typeof input === 'object' && Array.isArray(input.blocks) ? input : docxBlocksFromDom(input);
  const projection = docxRoots.get(model);
  if (typeof canonical === 'string' && projection && projection.canonical !== canonical) {
    for (const {value} of commentProjection(model.blocks).slots) delete value.commentEvents;
    delete model.comments; projectDocxComments(projection.root, model, canonical); projection.canonical = canonical;
  }
  const {blocks, refs, notes} = model;
  const comments = model.comments || (typeof canonical === 'string' ? standingComments(canonical).map((thread, id) =>
    ({id, resolved: thread.resolved, messages: thread.messages, attached: false})) : []);
  const authored = typeof canonical === 'string' ? readDocumentSettings(canonical) : null;
  const settings = wordLayout ? wordDocumentSettings(authored) : authored;
  const fonts = await writeDocxFonts(canonical, {check: () => check(work), house: houseFonts});
  const authoredFamilies = new Set(fonts.map(font => font.family.toLowerCase()));
  const baseFamilies = new Map();
  const deferBaseFontObfuscation = !!(work && typeof globalThis._rapierExportWorkerCall === 'function' && !native && !finalParts && !carriedWord?.record?.style && !comparison && !(typeof canonical === 'string' && wordReview(canonical).changes.length));
  for (const [index, font] of DOCX_FONTS.entries()) {
    if (authoredFamilies.has(font.family.toLowerCase())) continue;
    await tick();
    const {bytes, sha256: digest} = await wordFace(font), digits = digest.slice(0, 32).toUpperCase();
    const key = '{' + digits.slice(0, 8) + '-' + digits.slice(8, 12) + '-' + digits.slice(12, 16) + '-' + digits.slice(16, 20) + '-' + digits.slice(20) + '}';
    const resource = {id: 'rIdBaseFont' + index, name: 'base-font' + index + '.odttf', key,
      bytes: deferBaseFontObfuscation ? bytes : obfuscateDocxFont(bytes, key), obfuscateKey: deferBaseFontObfuscation ? key : null, subsetted: false};
    const family = baseFamilies.get(font.family) || {family: font.family, embeddings: []};
    family.embeddings.push({slot: font.style, resource}); baseFamilies.set(font.family, family);
  }
  fonts.push(...baseFamilies.values());
  const carrySource = typeof canonical === 'string', carriedSource = carrySource && !native ? sourceForOthers(withoutTakenOut(canonical), true) : '';
  const templatePage = carrySource && isTemplatePage(canonical);
  let pageBorder = null;
  const quoteDepths = new Set();
  let hyphenation = false, quotations = false, definitions = false, tableHeaderStyle = false, sourceCode = false, tableStyle = false;
  const codeLanguages = new Map();
  const bodyPointSize = referenceType(settings).body;
  const emPoints = Math.max(1, Math.round(bodyPointSize * 2)) / 2;
  const bodyFace = wordBodyFace(settings) || SANS_FAMILY;
  const lineTwips = writtenInteger(Math.max(1, Math.round(referenceType(settings).line * 20)));
  const blockSpace = referenceSpacing(settings);
  const page = wordPage(settings), contentWidth = page.width - page.margins.left - page.margins.right;
  if (contentWidth <= 0) return fail('DOCX page margins leave no text width.');
  const contentWidthEmu = contentWidth * 635;
  const navigation = await finishAsync(docxNavigationSteps([...blocks, ...Array.from(notes.values()).flatMap(note => note.blocks || [])]), work);
  const rels = [], media = [];
  let rid = 1, docPr = 1;
  const nextRid = () => 'rId' + (rid++);
  const noteMap = new Map();
  const wordNote = label => /^docx-(fn|en)-([1-9]\d{0,8})$/.exec(label), noteKind = label => wordNote(label)?.[1] === 'en' ? 'endnote' : 'footnote';
  const reservedNotes = new Set([...notes.keys()].flatMap(label => wordNote(label) ? [noteKind(label) + wordNote(label)[2]] : []));
  const usedNotes = new Set(), noteId = label => {
    const kind = noteKind(label);
    let id = wordNote(label) ? Number(wordNote(label)[2]) : 0;
    if (!id || usedNotes.has(kind + id)) for (id = 1; reservedNotes.has(kind + id) || usedNotes.has(kind + id);) id++;
    usedNotes.add(kind + id);
    return id;
  };
  const stylesRid = nextRid(), numberingRid = nextRid(), footnotesRid = nextRid();
  const fontTableRid = fonts.length ? nextRid() : '', settingsRid = nextRid();
  const numbering = {abstracts: [
    {id: 1, format: 'bullet', text: '•'},
    {id: 2, format: 'decimal', text: null},
    {id: 3, format: 'bullet', text: ''},
    {id: 4, format: 'decimal', text: ')'}
  ], nums: []};
  let nextNum = 1;
  const numEntries = new Map();
  const allocNum = abstract => {
    const id = nextNum++;
    const entry = {id, abstract, starts: new Map()};
    numbering.nums.push(entry);
    numEntries.set(id, entry);
    return id;
  };

  const rasterise = async (decoded, alt, drawing) => {
    if (!decoded) return fail('DOCX export needs embedded image bytes (a data URL).');
    let {bytes, type} = decoded, width, height, vector = null;
    if (type === 'image/svg+xml') {
      const source = new TextDecoder('utf-8', {fatal: true}).decode(bytes), safe = drawingWithoutSteps(sanitizeSvgText(source));
      if (safe !== source) bytes = new TextEncoder().encode(safe);
      vector = {bytes, type, preferred: true};
      svgElements(safe, {inspect: false, visit: node => {
        if ((!node.ns || node.ns === 'http://www.w3.org/2000/svg') && ['feTurbulence', 'feDisplacementMap'].includes(node.local))
          vector.preferred = false;
      }});
    }
    const foreign = type !== 'image/png' && type !== 'image/jpeg';
    if (foreign || isJxl(bytes)) {
      if (typeof convertImage !== 'function')
        return fail('DOCX export needs a PNG preview for JPEG XL, WebP and SVG; pass convertImage.');
      const converted = await convertImage({bytes, type, alt: alt || '', drawing: drawing || type === 'image/svg+xml'});
      bytes = converted.bytes instanceof Uint8Array ? converted.bytes : new Uint8Array(converted.bytes);
      type = converted.type || 'image/png';
      width = converted.width; height = converted.height;
    }
    if (isJxl(bytes) || type === 'image/jxl')
      return fail('JPEG XL must arrive as PNG in the DOCX (picture format law).');
    const png = isPng(bytes);
    if (!png && !isJpeg(bytes)) return fail('DOCX pictures must be PNG or JPEG.');
    if (!png) bytes = jpegWithoutPlace(bytes).bytes;
    const size = png ? pngSize(bytes) : jpegSize(bytes);
    return {bytes, type: png ? 'image/png' : 'image/jpeg', width: width || size.width, height: height || size.height, vector};
  };

  const assetCache = new Map(), mediaByBytes = new Map();
  const registerMedia = image => {
    const key = image.type + ':' + image.bytes.length + ':' + crc32(image.bytes);
    const bucket = mediaByBytes.get(key) || [];
    let part = bucket.find(row => row.bytes.every((byte, at) => byte === image.bytes[at]));
    if (!part) {
      const id = nextRid(), extension = image.type === 'image/svg+xml' ? '.svg' : image.type === 'image/jpeg' ? '.jpeg' : image.type === 'image/gif' ? '.gif' : '.png';
      const name = 'image' + media.length + extension;
      part = {id, name, bytes: image.bytes, type: image.type};
      media.push(part); bucket.push(part); mediaByBytes.set(key, bucket);
      rels.push({id, type: 'image', target: 'media/' + name});
    }
    return part;
  };
  const assetFor = (src, alt, drawing, animation = null) => {
    const original = animation || (/^data:image\/gif;/i.test(src) ? src : null), key = src + '|' + (drawing ? '1' : '0') + '|' + (original || '');
    let promise = assetCache.get(key);
    if (!promise) {
      promise = rasterise(decodeDataUrl(src), alt, drawing).then(image => {
        const part = registerMedia(image), vector = image.vector && registerMedia(image.vector), kept = original && registerMedia(decodeDataUrl(original));
        return {id: part.id, svgId: image.vector?.preferred ? vector?.id : null, originalId: kept?.id || null, width: image.width, height: image.height};
      });
      assetCache.set(key, promise);
    }
    return promise;
  };
  const mathAssetCache = new Map();
  const mathAssetFor = run => {
    let promise = mathAssetCache.get(run.svg);
    if (!promise) {
      promise = (async () => {
        if (typeof run.svg !== 'string' || run.svg.length > 8 * 1024 * 1024 ||
            !validAssetDimensions(Math.ceil(run.width * 2), Math.ceil(run.height * 2)))
          return fail('This equation cannot be embedded in Word safely.', 'docx_math_dimensions');
        const resources = run.svg.replace(/\saria-label="[^"]*"/g, '');
        if (sanitizeSvgText(resources) !== resources)
          return fail('This equation contains an unsafe SVG resource.', 'docx_math_svg_unsafe');
        const bytes = utf8.encode(run.svg);
        if (bytes.length > 8 * 1024 * 1024) return fail('This equation produces too much SVG to embed in Word.', 'docx_math_size');
        const fallback = await rasterise({bytes, type: 'image/svg+xml'}, run.alternative || mathSourceOf(run), true);
        const raster = registerMedia(fallback), vector = registerMedia({bytes, type: 'image/svg+xml'});
        return {id: raster.id, svgId: vector.id, width: run.width, height: run.height};
      })();
      mathAssetCache.set(run.svg, promise);
    }
    return promise;
  };

  const linesEmu = lines => {
    const {body, line} = referenceType(settings);
    return ((lines - 1) * line + body * .7) * 12700;
  };
  const pictureSize = (asset, layout, availableWidth, cap = null) => {
    const fraction = layout?.width > 0 ? Math.min(100, layout.width) / 100 : null;
    const tall = cap?.height || (layout?.lines > 0 ? linesEmu(layout.lines) : null);
    const cx = Math.max(1, Math.round(tall ? Math.min(availableWidth, tall * (asset.width || 1) / (asset.height || 1))
      : fraction ? availableWidth * fraction : Math.min(availableWidth, (layout?.pixelWidth || asset.width || 1) * 9525)));
    const cy = Math.max(1, Math.round(cx * ((asset.height || 1) / (asset.width || 1))));
    return {cx, cy};
  };
  const wrapDistances = (width, left, cx) => {
    const minimum = wrapColumnFloor(bodyPointSize * 4 / 3) * 9525, spacing = 91440;
    const distance = gap => gap > spacing && gap - spacing < minimum ? Math.round(gap) : spacing;
    return {left: distance(left), right: distance(width - left - cx)};
  };
  const pictureXml = (asset, alt, layout, availableWidth = contentWidthEmu, baseline = 0, cap = null, title = null) => {
    const {cx, cy} = pictureSize(asset, layout, availableWidth, cap);
    const pr = docPr++;
    const description = attributeText(alt || ''), tip = title == null ? '' : ' title="' + attributeText(title) + '"';
    const rot = layout?.rotate ? Math.round(((layout.rotate * 60000) % 21600000 + 21600000) % 21600000) : 0;
    const effects = (layout?.opacity < 100 ? '<a:alphaModFix amt="' + layout.opacity * 1000 + '"/>' : '') +
      (asset.svgId ? '<a:extLst><a:ext uri="{96DAC541-7B7A-43D3-8B79-37D633B846F1}"><asvg:svgBlip xmlns:asvg="' + NS.svg[0] +
        '" r:embed="' + asset.svgId + '"/></a:ext></a:extLst>' : '') +
      (asset.originalId ? '<a:extLst><a:ext uri="' + NS.rapier[0] + '/original"><rapier:original xmlns:rapier="' + NS.rapier[0] +
        '" r:embed="' + asset.originalId + '"/></a:ext></a:extLst>' : '');
    const graphic = '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
      '<pic:pic><pic:nvPicPr><pic:cNvPr id="' + pr + '" name="Picture ' + pr + '" descr="' + description + '"' + tip + '/>' + (layout?.lock === 'on' ? '<pic:cNvPicPr><a:picLocks noMove="1"/></pic:cNvPicPr>' : '<pic:cNvPicPr/>') + '</pic:nvPicPr>' +
      '<pic:blipFill><a:blip r:embed="' + asset.id + (effects ? '">' + effects + '</a:blip>' : '"/>') +
      '<a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
      '<pic:spPr><a:xfrm' + (rot ? ' rot="' + rot + '"' : '') + '><a:off x="0" y="0"/><a:ext cx="' + cx + '" cy="' + cy + '"/></a:xfrm>' +
      '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic>';
    const floating = layout?.wrap;
    const left = Math.round(Math.max(0, Math.min(availableWidth - cx, availableWidth * (layout?.x ?? 0) / 100 - cx / 2)));
    const top = Math.round((layout?.y || 0) * emPoints * 12700);
    const distance = ['around', 'beside', 'box'].includes(floating) ? wrapDistances(availableWidth, left, cx) : {left: 91440, right: 91440};
    const placement = cap ? '<wp:anchor distT="0" distB="0" distL="0" distR="50800" simplePos="0" relativeHeight="0" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="0">' +
      '<wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="character"><wp:posOffset>0</wp:posOffset></wp:positionH>' +
      '<wp:positionV relativeFrom="line"><wp:posOffset>' + Math.round(cap.top || 0) + '</wp:posOffset></wp:positionV>' : floating ? '<wp:anchor distT="0" distB="0" distL="' + distance.left + '" distR="' + distance.right + '" simplePos="0" relativeHeight="' + pr +
      '" behindDoc="' + (floating === 'behind' ? '1' : '0') + '" locked="0" layoutInCell="1" allowOverlap="1">' +
      '<wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="column"><wp:posOffset>' + left + '</wp:posOffset></wp:positionH>' +
      '<wp:positionV relativeFrom="paragraph"><wp:posOffset>' + top + '</wp:posOffset></wp:positionV>' :
      '<wp:inline distT="0" distB="0" distL="0" distR="0">';
    const wrapping = cap ? '<wp:wrapSquare wrapText="right"/>' : !floating ? '' : ['behind', 'front'].includes(floating) ? '<wp:wrapNone/>' :
      floating === 'box' ? '<wp:wrapSquare wrapText="bothSides"/>' : floating === 'beside' ? '<wp:wrapSquare wrapText="largest"/>' : '<wp:wrapTight wrapText="bothSides"><wp:wrapPolygon edited="0"><wp:start x="0" y="0"/>' +
        '<wp:lineTo x="0" y="21600"/><wp:lineTo x="21600" y="21600"/><wp:lineTo x="21600" y="0"/><wp:lineTo x="0" y="0"/></wp:wrapPolygon></wp:wrapTight>';
    return '<w:r>' + (baseline ? '<w:rPr><w:position w:val="' + Math.round(baseline * 2) + '"/></w:rPr>' : '') + '<w:drawing>' + placement +
      '<wp:extent cx="' + cx + '" cy="' + cy + '"/><wp:effectExtent l="0" t="0" r="0" b="0"/>' +
      wrapping +
      '<wp:docPr id="' + pr + '" name="Picture ' + pr + '" descr="' + description + '"' + tip + '/><wp:cNvGraphicFramePr/>' +
      graphic + (cap || floating ? '</wp:anchor>' : '</wp:inline>') + '</w:drawing></w:r>';
  };

  const resolveSrc = run => run.src || (run.ref ? refs.get(String(run.ref).toLowerCase()) : null);

  const commentEventXml = event => event.start ? '<w:commentRangeStart w:id="' + event.id + '"/>' :
    '<w:commentRangeEnd w:id="' + event.id + '"/><w:r><w:commentReference w:id="' + event.id + '"/></w:r>';
  const commentedTextXml = (text, style, start = 0, end = text.length) => {
    if (style.bold && !style.family && !style.font) style = {...style, font: bodyFace};
    if (style.code && !style.blockCode) style = {...style, characterStyle: style.characterStyle || 'VerbatimChar'};
    if (style.code && !style.family) style = {...style, family: settings?.monofont?.word || MONO_FAMILY};
    if (style.code && !style.size && !style.halfPoints) style = {...style, size: style.tableText ? 21 : Math.round(bodyPointSize * .85 * 2)};
    const events = (style.commentEvents || []).filter(event => event.at >= start && event.at <= end)
      .sort((a, b) => a.at - b.at || Number(a.start) - Number(b.start) || a.id - b.id);
    let xml = '', at = start;
    for (const event of events) { if (event.at > at) xml += tXml(text.slice(at, event.at), style); xml += commentEventXml(event); at = event.at; }
    if (at < end) xml += tXml(text.slice(at, end), style);
    return xml;
  };
  const commentObjectXml = (inner, value) => (value.commentEvents || []).filter(event => event.start).map(commentEventXml).join('') +
    inner + (value.commentEvents || []).filter(event => !event.start).map(commentEventXml).join('');

  const linkObject = (item, targets, inner) => {
    const internal = item.href?.startsWith('#'), target = internal && targets.resolve(item.href);
    const tooltip = item.linkTitle == null ? '' : ' w:tooltip="' + attributeText(item.linkTitle) + '"';
    if (target) return '<w:hyperlink w:anchor="' + target.name + '"' + tooltip + '>' + inner + '</w:hyperlink>';
    if (item.href && !internal) {
      const id = nextRid(); rels.push({id, type: 'hyperlink', target: item.href, external: true});
      return '<w:hyperlink r:id="' + id + '"' + tooltip + '>' + inner + '</w:hyperlink>';
    }
    return inner;
  };
  const emitRuns = async (runList, targets = navigation, availableWidth = contentWidthEmu, runDefaults = null) => {
    let xml = '', abbreviation = null;
    for (const authored of runList) {
      await tick();
      const run = runDefaults ? {...runDefaults, ...authored} : authored;
      if ((run.abbreviation || null) !== abbreviation) {
        if (abbreviation) xml += '</w:sdtContent></w:sdt>';
        abbreviation = run.abbreviation || null;
        if (abbreviation) xml += '<w:sdt><w:sdtPr><w:alias w:val="' + attributeText(abbreviation.title) + '"/><w:tag w:val="rapier-abbreviation"/></w:sdtPr><w:sdtContent>';
      }
      if (run.type === 'bookmarkStart' || run.type === 'bookmarkEnd') {
        const mark = targets.bookmarks.get(run.bookmark);
        xml += run.type === 'bookmarkStart'
          ? '<w:bookmarkStart w:id="' + mark.id + '" w:name="' + mark.name + '"/>'
          : '<w:bookmarkEnd w:id="' + mark.id + '"/>';
        continue;
      }
      const link = inner => linkObject(run, targets, inner);
      if (run.type === 'image') {
        const src = resolveSrc(run);
        if (!src) continue;
        xml += commentObjectXml(link(pictureXml(await assetFor(src, run.alt, false, run.original), run.alt, run.layout || null, availableWidth, 0, null, run.title)), run);
        continue;
      }
      if (run.type === 'footnote') {
        if (!noteMap.has(run.id)) noteMap.set(run.id, {id: noteId(run.id), kind: noteKind(run.id), content: notes.get(run.id) || ''});
        const note = noteMap.get(run.id);
        xml += commentObjectXml('<w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:' + note.kind + 'Reference w:id="' + note.id + '"/></w:r>', run);
        continue;
      }
      if (run.type === 'math') {
        const source = mathSourceOf(run), events = run.commentEvents || [];
        if (run.omml) {
          xml += link(events.filter(event => event.start).map(commentEventXml).join('') + sizedEquationXml(run.omml, emPoints * 2) + events.filter(event => !event.start).map(commentEventXml).join(''));
          equations.push([ommlSource(xmlParser().parseFromString(sizedEquationXml(run.omml, emPoints * 2), 'application/xml').documentElement, emPoints * 2), source]);
        }
        else if (run.svg) {
          const picture = pictureXml(await mathAssetFor(run), run.alternative || source, null, availableWidth, run.display ? 0 : -(run.depth || 0));
          xml += link(events.filter(event => event.start).map(commentEventXml).join('') + picture + events.filter(event => !event.start).map(commentEventXml).join(''));
        } else xml += link(commentedTextXml(source, run));
        continue;
      }
      if (run.type === 'mathml') {
        xml += commentObjectXml(link(sizedEquationXml(nativeEquationXml(authored), Number(run.halfPoints ?? run.size) || emPoints * 2)), authored);
        continue;
      }
      const text = run.text ?? '';
      if (!text) continue;
      const resolved = run.href && (native || !run.href.startsWith('#') || targets.resolve(run.href));
      xml += link(commentedTextXml(text, resolved ? {...run, underline: true} : run));
    }
    return xml + (abbreviation ? '</w:sdtContent></w:sdt>' : '');
  };

  const prosePart = async (block, props, targets, typography = true, prefix = '', availableWidth = contentWidthEmu, runDefaults = null) => {
    let runs = block.runs || [];
    const nativeInitial = typography && (block.layout?.lines || block.layout?.hanging === 'on') ? proseInitial(runs) : null;
    if (typography && block.layout?.hanging === 'on' && !nativeInitial) props = {...props, hanging: 'off'};
    if (typography && block.layout?.caps === 'small' && block.firstLineEnd > 0) {
      const [line, rest] = splitTextRuns(runs, block.firstLineEnd);
      runs = [...line.map(run => run.type === 'text' && !run.code ? {...run, smallCaps: true} : run), ...rest];
    }
    const initial = typography && block.layout?.lines ? nativeInitial : null;
    if (!initial) return paragraph(prefix + await emitRuns(runs, targets, availableWidth, runDefaults), props);
    const [letter, rest] = splitTextRuns(runs, initial.end), type = referenceType(settings);
    const halfPoints = block.initialHalfPoints || Math.min(3276, Math.max(1, Math.round(((block.layout.lines - 1) * type.line / .7 + type.body) * 2)));
    const enlarged = letter.map(run => run.type === 'text' ? {...run, smallCaps: false, halfPoints,
      family: block.initialFont || run.family || wordBodyFace(settings) || null} : run);
    const initialInner = await emitRuns(enlarged, targets, availableWidth, runDefaults);
    return {...paragraph(prefix + await emitRuns(rest, targets, availableWidth, runDefaults), props),
      initial: {inner: initialInner, props: {frame: block.layout.lines, ind: props.ind, direction: props.direction}}};
  };

  const quoteBorders = color => '<w:pBdr><w:left w:val="single" w:sz="12" w:space="8" w:color="' +
    (cssColorHex(color) || '#777777').slice(1) + '"/></w:pBdr>';
  const codeShading = '<w:shd w:val="clear" w:color="auto" w:fill="F4F4F4"/>';
  const paragraph = (inner, props = {}) => ({inner, props, before: props.before || 0, after: props.after ?? blockSpace.paragraph});
  const paragraphXml = (part, props = part.props) =>
    (part.initial ? pXml(part.initial.inner, {...part.initial.props,
      ...(settings ? {before: 0, after: 0, line: lineTwips, lineRule: 'atLeast'} : {})}) : '') + pXml(part.inner, props);
  let nativeSpacing = false;
  const tableSpacing = line => {
    nativeSpacing = true;
    return pXml('', {styleId: 'RapierBlockSpacing', before: 0, after: 0, line, lineRule: 'exact'});
  };
  const boundary = (previous, next) => Math.max(previous.after || 0, next.before || 0);
  const quoteParts = parts => {
    parts[0].open = '<w:sdt><w:sdtPr><w:tag w:val="rapier:quote"/></w:sdtPr><w:sdtContent>' + (parts[0].open || '');
    parts.at(-1).close = (parts.at(-1).close || '') + '</w:sdtContent></w:sdt>';
    return parts;
  };
  function* writeBlocksSteps(parts, inCell = false, firstGap = false) {
    const wrapped = (part, inner) => (part.open || '') + inner + (part.close || '');
    if (!settings) {
      const pieces = [];
      for (let i = 0; i < parts.length; i++) {
        if ((i & 15) === 15) yield;
        const part = parts[i];
        pieces.push(wrapped(part, part.xml ?? paragraphXml(part)));
      }
      return pieces.join('');
    }
    const visible = [];
    for (let i = 0; i < parts.length; i++) {
      if ((i & 63) === 63) yield;
      if (!parts[i].transparent) visible.push(parts[i]);
    }
    let index = 0;
    const pieces = [];
    for (let i = 0; i < parts.length; i++) {
      if ((i & 15) === 15) yield;
      const part = parts[i];
      if (part.transparent) {
        pieces.push(wrapped(part, paragraphXml(part, {...part.props, before: 0, after: 0, line: 0, lineRule: 'exact'})));
        continue;
      }
      const previous = visible[index - 1], next = visible[++index];
      if (part.break) {
        pieces.push(wrapped(part, paragraphXml(part, {...part.props, before: 0, after: 0})));
        continue;
      }
      const before = previous?.break ? part.before || 0 : previous ? boundary(previous, part)
        : firstGap ? part.before || 0 : part.ownBefore ?? 0;
      const after = next?.xml ? boundary(part, next) : next ? 0 : inCell ? part.ownAfter ?? 0 : part.after || 0;
      if (part.xml) {
        if (previous?.xml) pieces.push(tableSpacing(before));
        pieces.push(wrapped(part, part.xml));
        if (!next && !inCell && after) pieces.push(tableSpacing(after));
        continue;
      }
      const level = /^Heading([1-6])$/.exec(part.props.styleId || '');
      pieces.push(wrapped(part, paragraphXml(part, {...part.props, before, after, keepNext: !!level || !!part.props.keepNext})));
    }
    return pieces.join('');
  }
  const writeBlocks = (parts, inCell = false, firstGap = false) => finish(writeBlocksSteps(parts, inCell, firstGap));
  const emitBlocks = async (blocks, inset = 0, targets = navigation, availableWidth = contentWidthEmu, decoration = null, tableCell = false) => {
   const bodyParts = [], groups = [];
   const inheritedProps = props => ({...decoration, ...props,
     borders: props?.borders || decoration?.borders, direction: props?.direction || decoration?.direction});
   const paragraphPart = (inner, props) => paragraph(inner, inheritedProps(props));
   const renderRuns = (runs, defaults = decoration?.runs) => emitRuns(runs, targets, Math.max(1, availableWidth - inset * 635), defaults);
   const plainRun = run => run?.type === 'text' && Object.entries(run).every(([key, value]) => key === 'type' || key === 'text' || value == null || value === false);
   const captionXml = (label, block) => {
     const words = (block.captionRuns || [{type: 'text', text: block.caption}]).map(run => ({...run})), lead = {type: 'text', text: label};
     const runs = plainRun(words[0]) ? [{...lead, text: label + words[0].text}, ...words.slice(1)] : [lead, ...words];
     return renderRuns(runs.reduce((merged, run) => {
       if (plainRun(merged.at(-1)) && plainRun(run)) merged.at(-1).text += run.text; else merged.push(run);
       return merged;
     }, []), {italic: true, size: 21});
   };
   const prose = (block, props, typography = true, prefix = '') => prosePart(block, inheritedProps(props), targets,
     typography, prefix, Math.max(1, availableWidth - inset * 635),
     block.heading ? {...decoration?.runs, characterStyle: undefined} : decoration?.runs);
   const paragraphInd = layout => indOf(layout, {base: inset, pointSize: bodyPointSize});
   const calloutTitleProps = (borders, direction) => {
     const depth = decoration?.quoteDepth || 0;
     if (depth) quotations = true;
     if (depth > 1) quoteDepths.add(depth);
     return {borders, direction, ind: paragraphInd(null), styleId: depth ? depth > 1 ? 'Quote' + depth : 'Quote' : null};
   };
   const tableInd = inset ? '<w:tblInd w:w="' + Math.round(inset) + '" w:type="dxa"/>' : '';
   const typography = layout => {
     if (layout?.hyphens === 'auto') hyphenation = true;
     return {hyphens: layout?.hyphens, hanging: tableCell ? undefined : layout?.hanging, ...ownSpacingOf(layout)};
   };
   const disclosure = async (block, bodyInset = inset, lead = null) => {
      const mark = targets.bookmarks.get(block);
      const point = (id, name) => '<w:bookmarkStart w:id="' + id + '" w:name="' + name + '"/><w:bookmarkEnd w:id="' + id + '"/>';
      const inner = point(mark.id, mark.name) + (lead?.inner || '') + await renderRuns(block.runs);
      const summary = lead ? {...lead, inner} : paragraphPart(inner);
      const parts = [summary, ...await emitBlocks(block.blocks, bodyInset, targets, availableWidth, decoration, tableCell)];
      const last = parts.at(-1), end = point(mark.endId, mark.endName);
      if (last.xml) {
        const at = last.detailsEndAt ?? last.xml.lastIndexOf('</w:p>');
        if (at < 0) fail('Cannot preserve this disclosure boundary in Word.', 'docx_details_boundary');
        last.xml = last.xml.slice(0, at) + end + last.xml.slice(at);
      } else last.inner += end;
      const xml = writeBlocks(parts, tableCell);
      return {xml, detailsEndAt: xml.indexOf(end) + end.length};
   };
   for (let index = 0; index < blocks.length; index++) {
      const block = blocks[index];
      groups.push({block, start: bodyParts.length});
      if (blocks === model.blocks) work?.onProgress?.(.72 + .13 * (++emitted / Math.max(1, blocks.length)));
      await tick();
    if (block.type === 'details') {
      bodyParts.push(await disclosure(block)); continue;
    }
    if (block.type === 'break') {
      bodyParts.push(paragraphPart('<w:r><w:br w:type="page"/></w:r>'));
      continue;
    }
    if (block.type === 'will') {
      bodyParts.push(paragraphPart(tXml(block.text, {vanish: true})));
      continue;
    }
    if (block.type === 'heading') {
      const inner = await renderRuns(block.runs, {...decoration?.runs, characterStyle: undefined});
      bodyParts.push(paragraphPart(inner, {direction: block.direction, styleId: 'Heading' + block.level, outline: block.level - 1, align: jcOf(block.layout), ind: indOf(block.layout, {first: false, base: inset, pointSize: bodyPointSize}), ...ownSpacingOf(block.layout)}));
      continue;
    }
    if (block.type === 'math') {
      bodyParts.push(paragraphPart(await renderRuns([{...block, display: true}]), {align: 'center', ind: paragraphInd(null)}));
      continue;
    }
    if (block.type === 'mathml') {
      bodyParts.push(paragraphPart(commentObjectXml(sizedEquationXml(nativeEquationXml(block), emPoints * 2), block), {ind: paragraphInd(null)}));
      continue;
    }
    if (block.type === 'image') {
      const src = block.src || (block.ref ? refs.get(String(block.ref).toLowerCase()) : null);
      if (!src) continue;
      if (templatePage && !pageBorder && !tableCell && isPageBorderLayout(block.layout) && /^data:image\/(?:png|jpeg|webp|gif|svg\+xml|jxl)[;,]/i.test(src)) { pageBorder = {src, alt: block.alt || ''}; continue; }
      const drawing = /^data:image\/svg\+xml/i.test(src);
      const asset = await assetFor(src, block.alt, drawing, block.original), width = Math.max(1, availableWidth - inset * 635);
      const draw = (layout, width, cap = null) => commentObjectXml(linkObject(block, targets, pictureXml(asset, block.alt, layout, width, 0, cap, block.title)), block);
      const next = blocks[index + 1];
      if (!tableCell && !block.caption && pictureInitialLayout(block.layout) && next?.type === 'paragraph' &&
          !next.rule && !next.layout?.lines && next.runs?.some(run => run.type === 'text' && run.text.trim())) {
        const type = referenceType(settings), cap = {height: writtenInteger(block.capHeight, null, 1) || linesEmu(block.layout.lines),
          top: writtenInteger(block.capTop, null) ?? Math.round(Math.max(0, (type.line - type.body) / 2 + type.body * .1) * 12700)};
        const prefix = draw(block.layout, width, cap);
        bodyParts.push(await prose(next, {align: jcOf(next.layout), ind: paragraphInd(next.layout), direction: next.direction, ...typography(next.layout)}, true, prefix));
        groups.at(-1).block = next;
        index++; emitted++; continue;
      }
      if (block.caption && ['around', 'beside', 'box'].includes(block.layout?.wrap)) {
        const {cx} = pictureSize(asset, block.layout, width), cellWidth = Math.max(1, Math.round(cx / 635));
        const left = Math.round(Math.max(0, Math.min(width - cx, width * (block.layout.x ?? 0) / 100 - cx / 2)) / 635);
        const top = Math.round((block.layout.y || 0) * emPoints * 20);
        const distance = wrapDistances(width, left * 635, cellWidth * 635);
        const inlineLayout = {...block.layout, width: 100};
        for (const key of ['wrap', 'x', 'y', 'lines', 'align']) delete inlineLayout[key];
        const image = draw(inlineLayout, cellWidth * 635);
        bodyParts.push({xml: '<w:tbl><w:tblPr><w:tblpPr w:horzAnchor="text" w:vertAnchor="text" w:tblpX="' + left + '" w:tblpY="' + top +
          '" w:leftFromText="' + Math.round(distance.left / 635) + '" w:rightFromText="' + Math.round(distance.right / 635) + '" w:topFromText="0" w:bottomFromText="120"/>' +
          (block.layout.wrap === 'box' ? '<w:tblOverlap w:val="never"/>' : '') + '<w:tblW w:w="' + cellWidth + '" w:type="dxa"/><w:tblLayout w:type="fixed"/>' +
          '<w:tblCellMar>' + ['top', 'left', 'bottom', 'right'].map(edge => '<w:' + edge + ' w:w="0" w:type="dxa"/>').join('') + '</w:tblCellMar>' +
          '</w:tblPr><w:tblGrid><w:gridCol w:w="' + cellWidth + '"/></w:tblGrid><w:tr><w:trPr><w:cantSplit/></w:trPr><w:tc>' +
          '<w:tcPr><w:tcW w:w="' + cellWidth + '" w:type="dxa"/></w:tcPr>' +
          pXml(image, {after: 60, keepNext: true}) + pXml(await captionXml('Figure: ', block), {align: 'center', after: 0}) +
          '</w:tc></w:tr></w:tbl>'});
        continue;
      }
      bodyParts.push(paragraphPart(draw(block.layout, width),
        {align: jcOf(block.layout), ind: paragraphInd(null), ...ownSpacingOf(block.layout), ...(block.caption ? {after: 60, keepNext: true} : {})}));
      if (block.caption) bodyParts.push(paragraphPart(await captionXml('Figure: ', block), {align: 'center', ind: paragraphInd(null)}));
      continue;
    }
    if (block.blocks && (block.type === 'quote' || block.type === 'callout')) {
      const color = cssColorHex(block.color) || '#0969da';
      const borders = block.type === 'callout' ? '<w:pBdr><w:left w:val="single" w:sz="24" w:space="8" w:color="' + color.slice(1) + '"/></w:pBdr>' : quoteBorders(block.color);
      if (block.type === 'callout') bodyParts.push(paragraphPart(tXml(block.kind.charAt(0) + block.kind.slice(1).toLowerCase(), {bold: true, ...(block.color ? {color} : {})}), calloutTitleProps(borders, block.direction)));
      const quoteDepth = block.type === 'quote' ? (decoration?.quoteDepth || 0) + 1 : decoration?.quoteDepth;
      const step = block.type === 'quote' && quoteDepth > 1 ? QUOTE_STEP : 0;
      const parts = await emitBlocks(block.blocks, inset + step, targets, availableWidth, {...decoration, borders, direction: block.direction, quoteDepth}, tableCell);
      bodyParts.push(...(block.type === 'quote' ? quoteParts(parts) : parts));
      continue;
    }
    if (block.type === 'callout') {
      const color = cssColorHex(block.color) || '#0969da';
      const label = tXml(block.kind.charAt(0) + block.kind.slice(1).toLowerCase(), {bold: true, ...(block.color ? {color} : {})});
      const body = await renderRuns(block.runs);
      const border = '<w:pBdr><w:left w:val="single" w:sz="24" w:space="8" w:color="' + color.slice(1) + '"/></w:pBdr>';
      const parts = [paragraphPart(label, calloutTitleProps(border, block.direction)), paragraphPart(body || tXml(''), {borders: border, direction: block.direction})];
      bodyParts.push({xml: '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/>' + tableInd + '<w:tblBorders>' +
        ['top', 'left', 'bottom', 'right'].map(side => '<w:' + side + (side === (block.direction === 'rtl' ? 'right' : 'left') ? ' w:val="single" w:sz="24" w:space="0" w:color="' + color.slice(1) + '"/>' : ' w:val="nil"/>')).join('') +
        '</w:tblBorders></w:tblPr><w:tblGrid><w:gridCol w:w="9000"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="9000" w:type="dxa"/></w:tcPr>' +
        writeBlocks(parts, true) + '</w:tc></w:tr></w:tbl>'});
      continue;
    }
    if (block.type === 'quote') {
      if (block.nativeQuote) quotations = true;
      const depth = (decoration?.quoteDepth || 0) + (block.quoteMember ? 0 : 1);
      if (block.nativeQuote && depth > 1) quoteDepths.add(depth);
      const part = await prose(block, {
        styleId: block.nativeQuote ? depth > 1 ? 'Quote' + depth : 'Quote' : null,
        borders: block.color ? quoteBorders(block.color) : decoration?.borders || quoteBorders(),
        ind: block.nativeQuote && depth > 1 ? indOf(block.layout, {base: inset + (depth - Math.max(1, decoration?.quoteDepth || 0)) * QUOTE_STEP, pointSize: bodyPointSize}) : paragraphInd(block.layout), align: jcOf(block.layout), direction: block.direction, ...typography(block.layout)
      }, !tableCell);
      bodyParts.push(...(block.quoteMember ? [part] : quoteParts([part])));
      continue;
    }
    if (block.type === 'list') {
      const idAt = [], leftAt = [];
      let lastNumberedLevel = -1;
      for (let itemAt = 0; itemAt < block.items.length; itemAt++) {
        const item = block.items[itemAt];
      await tick();
        if (item.continuation) {
          while (idAt.length && idAt.at(-1).level > item.level) idAt.pop();
          bodyParts.push(...await emitBlocks(item.blocks, leftAt[item.level] ?? inset, targets, availableWidth, decoration, tableCell));
          continue;
        }
        const advance = item.ordered ? 660 : 300;
        const left = (leftAt[item.level - 1] ?? inset + item.level * advance) + advance;
        leftAt.length = item.level + 1; leftAt[item.level] = left;
        const pointSize = bodyPointSize;
        const authoredIndent = (item.layout?.indent || 0) * pointSize * 40;
        const numTab = Math.round(left + authoredIndent + (item.heading ? 0 : item.layout?.first || 0) * pointSize * 40);
        const ind = indOf(item.layout, {first: false, base: left, pointSize,
          hanging: (item.ordered ? 660 : 240) + authoredIndent - (item.layout?.marker || 0) * pointSize * 40});
        while (idAt.length && idAt.at(-1).level > item.level) idAt.pop();
        const top = idAt.at(-1);
        let numId;
        const task = item.task != null;
        const abstract = item.ordered ? item.delimiter === ')' ? 4 : 2 : task ? 3 : 1;
        if (top && top.level === item.level && top.abstract === abstract) numId = top.numId;
        else if (top && top.abstract === abstract && item.level > top.level) numId = top.numId;
        else numId = allocNum(abstract);
        const freshLevel = !top || top.level !== item.level || top.numId !== numId;
        if (freshLevel && item.ordered) {
          const start = item.start ?? 1, prior = numEntries.get(numId).starts.get(item.level);
          if (prior != null && (prior !== start || lastNumberedLevel >= item.level)) numId = allocNum(abstract);
          numEntries.get(numId).starts.set(item.level, start);
        } else if (item.ordered && top.next !== item.start) {
          numId = top.numId = allocNum(abstract);
          numEntries.get(numId).starts.set(item.level, item.start);
        }
        if (freshLevel) idAt.push({level: item.level, ordered: item.ordered, abstract, numId});
        if (item.ordered) idAt.at(-1).next = item.start + 1;
        const firstRun = item.runs.find(run => !['bookmarkStart', 'bookmarkEnd'].includes(run.type));
        const prefix = !task ? '' : '<w:sdt><w:sdtPr><w14:checkbox xmlns:w14="' + NS.w14[0] + '">' +
          '<w14:checked w14:val="' + (item.task ? '1' : '0') + '"/>' +
          '<w14:checkedState w14:font="Segoe UI Symbol" w14:val="2612"/><w14:uncheckedState w14:font="Segoe UI Symbol" w14:val="2610"/>' +
          '</w14:checkbox></w:sdtPr><w:sdtContent>' + tXml(item.task ? '☒' : '☐') + '</w:sdtContent></w:sdt>' +
          (firstRun?.type === 'text' && /^\s/.test(firstRun.text) ? '' : tXml(' '));
        if (item.nativeQuote) quotations = true;
        const itemSpace = nativeDocumentSpacing(settings, item.heading ? 'h' + item.heading : 'item');
        const lead = await prose(item, {styleId: item.heading ? 'Heading' + item.heading : item.nativeQuote ? 'Quote' : 'ListParagraph',
          outline: item.heading ? item.heading - 1 : null, numId, ilvl: item.level, align: jcOf(item.layout), ind, numTab, direction: item.direction,
          ...(item.heading ? {before: itemSpace.before, after: itemSpace.after} : itemSpace),
          ...(item.loose && !item.heading ? {after: Math.max(lineTwips, 240, (itemSpace.before || 0) + 240, (itemSpace.after || 0) + 240)} : {}),
          ...(item.heading || item.code ? ownSpacingOf(item.layout) : typography(item.layout)),
          borders: item.quote ? quoteBorders(item.quoteColor) : null, shading: item.code ? codeShading : null},
          !tableCell && !item.heading && !item.code, prefix);
        const next = block.items[itemAt + 1];
        if (!firstRun && next?.continuation && next.level === item.level && next.blocks[0]?.type === 'details') {
          bodyParts.push(await disclosure(next.blocks[0], left, lead));
          if (next.blocks.length > 1) bodyParts.push(...await emitBlocks(next.blocks.slice(1), left, targets, availableWidth, decoration, tableCell));
          itemAt++;
        } else bodyParts.push(lead);
        lastNumberedLevel = item.level;
      }
      continue;
    }
    if (block.type === 'table') {
      const authored = [...(block.header.length ? [{cells:block.header, header:true}] : []),
        ...block.rows.map(cells => ({cells, header:cells.length > 0 && cells.every(cell => cell.header)}))];
      const grid = [], spanning = new Map(); let cols = 1;
      for (const [rowIndex, row] of authored.entries()) {
      await tick();
        const cells = []; let column = 0;
        const continuation = () => {
          const active = spanning.get(column);
          if (!active || active.end <= rowIndex) return false;
          cells.push({column, colspan:active.colspan, continuation:true}); column += active.colspan;
          return true;
        };
        for (const source of row.cells) {
          while (continuation()) {}
          const cell = Array.isArray(source) ? {runs:source} : source;
          const colspan = cell.colspan || 1, rowspan = cell.rowspan || 1;
          if (column + colspan > DOCX_LIMITS.tableColumns) return fail('DOCX table exceeds the column limit.');
          for (let offset = 1; offset < colspan; offset++) if ((spanning.get(column + offset)?.end || 0) > rowIndex)
            return fail('DOCX table has overlapping merged cells.');
          cells.push({...cell, column, colspan, rowspan});
          if (rowspan > 1) spanning.set(column, {colspan, end:rowIndex + rowspan});
          column += colspan;
        }
        while (continuation()) {}
        cols = Math.max(cols, column); grid.push({cells, header:row.header});
      }
      if ([...spanning.values()].some(cell => cell.end > authored.length)) return fail('DOCX table has a merged cell beyond its last row.');
      const width = Math.max(1, Math.floor(Math.max(1, availableWidth / 635 - inset) / cols));
      const cell = async value => {
        const span = value.colspan || 1;
        const runs = {tableText: true}; tableStyle = true;
        if (value.header) { runs.characterStyle = 'RapierTableHeader'; tableHeaderStyle = true; }
        const cellWidth = width * span * 635;
        const parts = value.continuation ? [paragraphPart('')] : value.blocks ?
          await emitBlocks(value.blocks, 0, targets, cellWidth, {...decoration, quoteDepth: 0, runs, after: 0}, true) :
          [paragraphPart(await emitRuns(value.runs || [], targets, cellWidth, runs), {after: 0})];
        for (const part of parts) if (part.props && !part.props.styleId?.startsWith('Heading') && part.props.line == null)
          part.props = {...part.props, line: nativeDocumentSpacing(settings, 'table', 10.5).line, lineRule: nativeDocumentSpacing(settings, 'table', 10.5).lineRule};
        const inner = writeBlocks(parts, true);
        const tailParagraph = value.blocks?.at(-1)?.type === 'table' ? writeBlocks([paragraph('')], true) : '';
        return '<w:tc><w:tcPr><w:tcW w:w="' + width * span + '" w:type="dxa"/>' +
          (span > 1 ? '<w:gridSpan w:val="' + span + '"/>' : '') +
          (value.continuation ? '<w:vMerge/>' : value.rowspan > 1 ? '<w:vMerge w:val="restart"/>' : '') +
          '</w:tcPr>' +
          (inner || writeBlocks([paragraph('')], true)) + tailParagraph + '</w:tc>';
      };
      let tbl = '<w:tbl><w:tblPr><w:tblStyle w:val="RapierTable"/>' + (block.direction === 'rtl' ? '<w:bidiVisual/>' : '') +
        '<w:tblW w:w="0" w:type="auto"/>' + tableInd + '<w:tblBorders>' +
        ['top', 'left', 'bottom', 'right'].map(edge => '<w:' + edge + ' w:val="single" w:sz="12" w:color="000000"/>').join('') +
        '<w:insideH w:val="single" w:sz="6" w:color="424242"/><w:insideV w:val="single" w:sz="6" w:color="424242"/>' +
        '</w:tblBorders><w:tblCellMar><w:top w:w="' + 120 + '" w:type="dxa"/>' +
        '<w:left w:w="180" w:type="dxa"/><w:bottom w:w="' + 120 + '" w:type="dxa"/>' +
        '<w:right w:w="180" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>' +
        Array.from({length: cols}, () => '<w:gridCol w:w="' + width + '"/>').join('') + '</w:tblGrid>';
      for (const row of grid) {
        const unnamed = row.header && row.cells.every(value => !value.continuation && !value.runs?.length && (value.blocks || []).every(part => part.type === 'paragraph' && !part.runs?.length));
        tbl += '<w:tr>' + (row.header ? '<w:trPr>' + (unnamed ? '<w:trHeight w:val="20" w:hRule="exact"/>' : '') + '<w:tblHeader/></w:trPr>' : '');
        let end = 0;
        for (const value of row.cells) { tbl += await cell(value); end = value.column + value.colspan; }
        for (; end < cols; end++) tbl += await cell({});
        tbl += '</w:tr>';
      }
      tbl += '</w:tbl>';
      bodyParts.push({xml: tbl});
      if (block.caption) bodyParts.push(paragraphPart(await captionXml('Table: ', block), {align: 'center', ind: paragraphInd(null), before: 60}));
      continue;
    }
    if (block.type === 'code') {
      let inner = '';
      if (block.language && !codeLanguages.has(block.language)) codeLanguages.set(block.language, 'SourceCode' + (codeLanguages.size + 1));
      const styleId = block.language ? codeLanguages.get(block.language) : 'SourceCode';
      const line = after => paragraphPart(inner, {styleId, shading: codeShading, ind: paragraphInd(null), ...nativeDocumentSpacing(settings, 'code', bodyPointSize * .7386), after});
      sourceCode = true;
      for (const run of block.runs || [{...block, text: String(block.text || '')}]) {
        let at = 0;
        const parts = run.text.split('\n');
        for (const [index, part] of parts.entries()) {
          await tick();
          inner += commentedTextXml(run.text, {...run, code: true, blockCode: true, size: Math.round(bodyPointSize * .7386 * 2)}, at, at + part.length);
          at += part.length + 1;
          if (index < parts.length - 1) { bodyParts.push(line(0)); inner = ''; }
        }
      }
      bodyParts.push(line(lineTwips));
      continue;
    }
    if (block.rule) {
      bodyParts.push(paragraphPart('', {borders: '<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="999999"/></w:pBdr>', ind: paragraphInd(null), line: 1, lineRule: 'exact'}));
      continue;
    }
    if (block.definition) definitions = true;
    bodyParts.push(await prose(block, {...(block.definition ? {styleId: DEFINITION_STYLES[block.definition]} : {}),
      align: jcOf(block.layout), ind: paragraphInd(block.layout), direction: block.direction, ...typography(block.layout)}, !tableCell));
   }
   if (settings) for (let index = 0; index < groups.length; index++) {
     if ((index & 31) === 31) await tick();
     const {block, start} = groups[index], end = groups[index + 1]?.start ?? bodyParts.length;
     const parts = bodyParts.slice(start, end);
     if (!parts.length) continue;
     if (block.type === 'will') {
       for (const part of parts) part.transparent = true;
       continue;
     }
     if (block.type === 'break') {
       for (const part of parts) part.break = true;
       continue;
     }
     const kind = block.type === 'heading' ? 'h' + block.level : block.rule ? 'rule' : block.type === 'image'
       ? /^data:image\/svg\+xml/i.test(block.src || '') ? 'drawing' : 'picture'
       : block.type === 'list' && block.items.every(item => item.runs.some(run => run.href?.startsWith('#'))) ? 'toc'
       : ['list', 'table', 'quote', 'code'].includes(block.type) ? block.type : 'paragraph';
     const space = nativeDocumentSpacing(settings, kind);
     const firstOwn = ownSpacingOf(block.type === 'list' ? block.items?.[0]?.layout : block.blocks ? block.blocks[0]?.layout : block.layout);
     const lastOwn = ownSpacingOf(block.type === 'list' ? block.items?.at(-1)?.layout : block.blocks ? block.blocks.at(-1)?.layout : block.layout);
     if (block.type === 'code') for (const part of parts) { part.before = 0; part.after = 0; }
     if (!['list', 'table', 'code', 'rule'].includes(kind) && !kind.startsWith('h'))
       for (const part of parts) if (part.props && part.props.line == null) part.props = {...part.props, line: space.line, lineRule: space.lineRule};
     if (firstOwn.before != null) parts[0].ownBefore = firstOwn.before;
     if (lastOwn.after != null) parts.at(-1).ownAfter = lastOwn.after;
     parts[0].before = firstOwn.before ?? space.before;
     parts.at(-1).after = lastOwn.after ?? space.after;
   }
   return bodyParts.length ? bodyParts : [paragraphPart('')];
  };
  const emittedBodyParts = await emitBlocks(blocks);
  await tick();
  const bodyXml = (work ? await finishAsync(writeBlocksSteps(emittedBodyParts), work) : writeBlocks(emittedBodyParts)) + comments.filter(comment => !comment.attached)
    .map(comment => pXml('<w:r><w:commentReference w:id="' + comment.id + '"/></w:r>')).join('');
  await tick();
  const commentXml = [], commentExXml = [];
  let nextComment = comments.length, nextBookmark = navigation.nextId;
  for (const comment of comments) {
    const identifiers = new Map(comment.messages.map((message, index) => [message.id, index ? nextComment++ : comment.id]));
    for (let index = 0; index < comment.messages.length; index++) {
      const message = comment.messages[index], id = identifiers.get(message.id), paraId = (id + 1).toString(16).toUpperCase().padStart(8, '0');
      const parent = index ? identifiers.get(message.replyTo) ?? comment.id : null;
      const date = message.date ?? (message.createdAt === null ? null : new Date(message.createdAt).toISOString());
      const targets = docxNavigation(message.blocks || [], nextBookmark, navigation);
      nextBookmark = targets.nextId;
      let body = message.blocks ? writeBlocks(await emitBlocks(message.blocks, 0, targets)) : writeBlocks([paragraph(tXml(message.text))]);
      const paragraphs = [...body.matchAll(/<w:p(?=>)/g)], last = paragraphs.at(-1)?.index;
      if (last == null) body += '<w:p w14:paraId="' + paraId + '"/>';
      else body = body.slice(0, last) + '<w:p w14:paraId="' + paraId + '"' + body.slice(last + 4);
      commentXml.push('<w:comment w:id="' + id + '" w:author="' + escape(message.author.name) + '"' +
        (date ? ' w:date="' + escape(date) + '"' : '') + '>' + body + '</w:comment>');
      commentExXml.push('<w15:commentEx w15:paraId="' + paraId + '" w15:done="' + (comment.resolved ? 1 : 0) + '"' +
        (parent != null ? ' w15:paraIdParent="' + (parent + 1).toString(16).toUpperCase().padStart(8, '0') + '"' : '') + '/>');
    }
  }
  const noteXml = {footnote: [], endnote: []};
  for (const note of noteMap.values()) {
    const parts = typeof note.content === 'string' ? [paragraph(tXml(note.content))] : await emitBlocks(note.content.blocks);
    for (const part of parts) if (part.props) { const space = nativeDocumentSpacing(settings, 'footnote'); part.props = {...part.props, line: space.line, lineRule: space.lineRule}; part.before = space.before; part.after = space.after; }
    const body = writeBlocks(parts, false, true);
    const marked = body.replace(/<w:p>(<w:pPr>[\s\S]*?<\/w:pPr>)?/, (open) => open + noteMark(note.kind));
    noteXml[note.kind].push('<w:' + note.kind + ' w:id="' + note.id + '">' + marked + '</w:' + note.kind + '>');
  }

  const footerId = settings && settings.pagestyle === 'plain' ? nextRid() : '';
  let headerId = '', headerXml = '';
  if (pageBorder) {
    const asset = await assetFor(pageBorder.src, pageBorder.alt, /^data:image\/svg\+xml/i.test(pageBorder.src), null);
    headerId = nextRid();
    const cx = page.width * 635, cy = page.height * 635, pr = docPr++, description = attributeText(pageBorder.alt);
    const blip = '<a:blip r:embed="' + asset.id + (asset.svgId ? '"><a:extLst><a:ext uri="{96DAC541-7B7A-43D3-8B79-37D633B846F1}"><asvg:svgBlip xmlns:asvg="' + NS.svg[0] + '" r:embed="' + asset.svgId + '"/></a:ext></a:extLst></a:blip>' : '"/>');
    headerXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:hdr xmlns:w="' + NS.w[0] + '" xmlns:r="' + NS.r[0] + '" xmlns:a="' + NS.a[0] + '" xmlns:wp="' + NS.wp[0] + '" xmlns:pic="' + NS.pic[0] + '"><w:p><w:r><w:drawing>' +
      '<wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="0" behindDoc="1" locked="1" layoutInCell="1" allowOverlap="1"><wp:simplePos x="0" y="0"/>' +
      '<wp:positionH relativeFrom="page"><wp:posOffset>0</wp:posOffset></wp:positionH><wp:positionV relativeFrom="page"><wp:posOffset>0</wp:posOffset></wp:positionV>' +
      '<wp:extent cx="' + cx + '" cy="' + cy + '"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:wrapNone/><wp:docPr id="' + pr + '" name="Page border" descr="' + description + '"/><wp:cNvGraphicFramePr/>' +
      '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="' + pr + '" name="Page border" descr="' + description + '"/><pic:cNvPicPr/></pic:nvPicPr>' +
      '<pic:blipFill>' + blip + '<a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="' + cx + '" cy="' + cy + '"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic>' +
      '</wp:anchor></w:drawing></w:r></w:p></w:hdr>';
  }
  await tick();
  const sectPr = sectionPropertiesXml(settings, footerId, headerId);
  let documentXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
    '<w:document xmlns:w="' + NS.w[0] + '" xmlns:r="' + NS.r[0] + '" xmlns:a="' + NS.a[0] +
    '" xmlns:wp="' + NS.wp[0] + '" xmlns:pic="' + NS.pic[0] + '">\n<w:body>' +
    bodyXml + sectPr + '</w:body></w:document>';
  await tick();

  const type = referenceType(settings);
  const headingFace = settings?.sansfont?.word || (bodyFace === SANS_FAMILY ? bodyFace : null);
  const headingEmphasis = true;
  const headingStyles = [1, 2, 3, 4, 5, 6].map(level => {
    const size = type ? writtenInteger(Math.max(1, Math.round(documentHeadingSize(settings, level) * 2))) : 0;
    const space = nativeDocumentSpacing(settings, 'h' + level, type ? documentHeadingSize(settings, level) : 13.2);
    const face = headingFace;
    return '<w:style w:type="paragraph" w:styleId="Heading' + level + '"><w:name w:val="heading ' + level + '"/>' +
      '<w:basedOn w:val="' + (headingEmphasis ? STRUCTURAL_EMPHASIS : 'Normal') + '"/><w:pPr><w:keepNext/>' +
      (type ? spacingXml(space) : '') +
      '<w:outlineLvl w:val="' + (level - 1) + '"/></w:pPr>' +
      (type ? '<w:rPr>' + (face ? fontFamilyXml(face) : '') +
        '<w:sz w:val="' + size + '"/><w:szCs w:val="' + size + '"/></w:rPr>' : '') + '</w:style>';
  }).join('');
  const emphasisStyles = (headingEmphasis ?
    '<w:style w:type="paragraph" w:styleId="' + STRUCTURAL_EMPHASIS + '"><w:name w:val="' + STRUCTURAL_EMPHASIS_NAME + '"/>' +
    '<w:basedOn w:val="Normal"/><w:rPr><w:b/></w:rPr></w:style>' : '') +
    (tableHeaderStyle ? '<w:style w:type="character" w:styleId="RapierTableHeader"><w:name w:val="Rapier table header"/>' +
      '<w:rPr><w:b/></w:rPr></w:style>' : '') +
    (tableStyle ? '<w:style w:type="table" w:customStyle="1" w:styleId="RapierTable"><w:name w:val="Rapier table"/>' +
      '<w:rPr><w:sz w:val="21"/><w:szCs w:val="21"/></w:rPr></w:style>' : '');
  let stylesXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:styles xmlns:w="' + NS.w[0] + '">' +
    documentDefaultsXml(settings, hyphenation) +
    '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/>' +
    (settings && !languageTag(settings.lang) ? '<w:rPr><w:lang w:val="' + documentLanguage(settings) + '"/></w:rPr>' : '') + '</w:style>' + emphasisStyles + headingStyles +
    (nativeSpacing ? '<w:style w:type="paragraph" w:customStyle="1" w:styleId="RapierBlockSpacing"><w:name w:val="Rapier Block Spacing"/><w:basedOn w:val="Normal"/></w:style>' : '') +
    '<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:pPr>' + spacingXml(nativeDocumentSpacing(settings, 'item')) + '</w:pPr></w:style>' +
    (quotations ? '<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/></w:style>' : '') +
    [...quoteDepths].sort((a, b) => a - b).map(depth => '<w:style w:type="paragraph" w:customStyle="1" w:styleId="Quote' + depth + '"><w:name w:val="Quote ' + depth +
      '"/><w:basedOn w:val="Quote"/><w:pPr><w:ind w:left="' + (depth - 1) * QUOTE_STEP + '"/></w:pPr></w:style>').join('') +
    (definitions ? '<w:style w:type="paragraph" w:customStyle="1" w:styleId="RapierTerm"><w:name w:val="' + DEFINITION_NAMES.RapierTerm + '"/><w:basedOn w:val="Normal"/><w:next w:val="RapierDefinition"/><w:pPr><w:keepNext/></w:pPr></w:style>' +
      '<w:style w:type="paragraph" w:customStyle="1" w:styleId="RapierDefinition"><w:name w:val="' + DEFINITION_NAMES.RapierDefinition + '"/><w:basedOn w:val="Normal"/><w:pPr><w:ind w:left="' + DEFINITION_INDENT + '"/></w:pPr></w:style>' : '') +
    (sourceCode ? '<w:style w:type="paragraph" w:styleId="SourceCode"><w:name w:val="Source Code"/><w:basedOn w:val="Normal"/></w:style>' : '') +
    '<w:style w:type="character" w:customStyle="1" w:styleId="VerbatimChar"><w:name w:val="Verbatim Char"/></w:style>' +
    [...codeLanguages].map(([language, id]) => '<w:style w:type="paragraph" w:customStyle="1" w:styleId="' + id + '"><w:name w:val="Source Code (' + escape(language) + ')"/>' +
      '<w:basedOn w:val="SourceCode"/></w:style>').join('') +
    '</w:styles>';

  const lvl = (ilvl, format, text) => '<w:lvl w:ilvl="' + ilvl + '"><w:start w:val="1"/><w:numFmt w:val="' + format + '"/>' +
    '<w:lvlText w:val="' + (format === 'bullet' ? escape(text ?? '•') : '%' + (ilvl + 1) + (text || '.')) + '"/><w:lvlJc w:val="left"/></w:lvl>';
  const abstracts = numbering.abstracts.map(row => '<w:abstractNum w:abstractNumId="' + row.id + '">' +
    Array.from({length: 9}, (_, ilvl) => lvl(ilvl, row.format, row.text)).join('') + '</w:abstractNum>').join('');
  const overrideXml = ([ilvl, start]) => '<w:lvlOverride w:ilvl="' + ilvl + '"><w:startOverride w:val="' + start + '"/></w:lvlOverride>';
  const nums = numbering.nums.map(row => '<w:num w:numId="' + row.id + '"><w:abstractNumId w:val="' + row.abstract + '"/>' +
    [...row.starts].sort((a, b) => a[0] - b[0]).map(overrideXml).join('') + '</w:num>').join('');
  let numberingXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:numbering xmlns:w="' + NS.w[0] + '">' +
    abstracts + nums + '</w:numbering>';

  const notesXml = kind => noteXml[kind].length ? '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:' + kind + 's xmlns:w="' + NS.w[0] +
    '" xmlns:r="' + NS.r[0] + '" xmlns:a="' + NS.a[0] + '" xmlns:wp="' + NS.wp[0] + '" xmlns:pic="' + NS.pic[0] + '">' +
    [['separator', -1], ['continuationSeparator', 0]].map(([type, id]) => '<w:' + kind + ' w:type="' + type + '" w:id="' + id + '"><w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:' + type + '/></w:r></w:p></w:' + kind + '>').join('') +
    noteXml[kind].join('') + '</w:' + kind + 's>' : null;
  let footnoteXml = notesXml('footnote'), endnoteXml = notesXml('endnote');
  let commentsXml = commentXml.length ? '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:comments xmlns:w="' + NS.w[0] +
    '" xmlns:r="' + NS.r[0] + '" xmlns:a="' + NS.a[0] + '" xmlns:wp="' + NS.wp[0] + '" xmlns:pic="' + NS.pic[0] +
    '" xmlns:w14="' + NS.w14[0] + '" xmlns:mc="' + NS.mc[0] + '" mc:Ignorable="w14">' + commentXml.join('') + '</w:comments>' : null;
  const renamed = fonts.filter(font => font.shown);
  if (renamed.length) {
    const rename = xml => xml && renamed.reduce((out, font) => out.split('="' + font.family + '"').join('="' + escape(font.shown) + '"'), xml);
    [documentXml, stylesXml, numberingXml, footnoteXml, endnoteXml, headerXml, commentsXml] =
      [documentXml, stylesXml, numberingXml, footnoteXml, endnoteXml, headerXml, commentsXml].map(rename);
    for (const font of renamed) font.family = font.shown;
  }
  const commentsExtendedXml = commentsXml ? '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w15:commentsEx xmlns:w15="' +
    NS.w15[0] + '">' + commentExXml.join('') + '</w15:commentsEx>' : null;

  const relXml = list => '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="' + NS.rel[0] + '">' +
    list.map(row => '<Relationship Id="' + escape(row.id) + '" Type="' + (row.type.startsWith('http:') ? row.type : NS.r[0] + '/' + row.type) +
      '" Target="' + escape(row.target) + '"' + (row.external ? ' TargetMode="External"' : '') + '/>').join('') +
    '</Relationships>';

  if (!carriedWord?.record?.style && !comparison && !(carrySource && wordReview(canonical).changes.length)) {
    const needed = neededCuts([documentXml, footnoteXml, endnoteXml, headerXml, commentsXml].filter(Boolean).join(''), stylesXml);
    for (const font of baseFamilies.values()) {
      font.embeddings = font.embeddings.filter(({slot}) => needed(font.family, slot));
      if (!font.embeddings.length) fonts.splice(fonts.indexOf(font), 1);
    }
  }
  if (deferBaseFontObfuscation) {
    await tick();
    const finalDocXml = typeof rewriteDocument === 'function' ? rewriteDocument(documentXml) : null;
    await tick();
    const fontResources = fonts.length ? [...new Map(fonts.flatMap(font => font.embeddings.map(({resource}) => [resource.id, resource]))).values()] : [];
    const hasNamedAscii = needle => documentXml.includes(needle) || stylesXml.includes(needle) || (footnoteXml ? footnoteXml.includes(needle) : false) || (endnoteXml ? endnoteXml.includes(needle) : false);
    const portable = [['Georgia', 'roman', 'variable'], ['Courier New', 'modern', 'fixed'], ['Segoe Print', 'script', 'variable']]
      .filter(([family]) => hasNamedAscii(' w:ascii="' + family + '"') && !fonts.some(font => font.family === family));
    const fontTableXml = fonts.length ? '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:fonts xmlns:w="' + NS.w[0] + '" xmlns:r="' + NS.r[0] + '">' +
      fonts.map(font => '<w:font w:name="' + escape(font.family) + '">' + font.embeddings.map(({slot, resource}) =>
        '<w:embed' + slot + ' r:id="' + resource.id + '" w:fontKey="' + resource.key + '"' + (resource.subsetted ? ' w:subsetted="true"' : '') + '/>').join('') + '</w:font>').join('') +
      portable.map(([family, kind, pitch]) => '<w:font w:name="' + family + '"><w:family w:val="' + kind + '"/><w:pitch w:val="' + pitch + '"/></w:font>').join('') + '</w:fonts>' : null;
    const fontTableRelsXml = fonts.length ? relXml(fontResources.map(resource => ({id: resource.id, type: 'font', target: 'fonts/' + resource.name}))) : null;
    const settingsXml = wordSettingsXml(fonts.length > 0, hyphenation, '', tracking);
    const baseMainRels = [
      {id: stylesRid, type: 'styles', target: 'styles.xml'},
      {id: numberingRid, type: 'numbering', target: 'numbering.xml'},
      ...(fonts.length ? [{id: fontTableRid, type: 'fontTable', target: 'fontTable.xml'}] : []),
      {id: settingsRid, type: 'settings', target: 'settings.xml'},
      ...(footnoteXml ? [{id: footnotesRid, type: 'footnotes', target: 'footnotes.xml'}] : []),
      ...(endnoteXml ? [{id: nextRid(), type: 'endnotes', target: 'endnotes.xml'}] : []),
      ...(headerId ? [{id: headerId, type: 'header', target: 'header1.xml'}] : []),
      ...(footerId ? [{id: footerId, type: 'footer', target: 'footer1.xml'}] : []),
      ...(commentsXml ? [{id: nextRid(), type: 'comments', target: 'comments.xml'},
        {id: nextRid(), type: 'http://schemas.microsoft.com/office/2011/relationships/commentsExtended', target: 'commentsExtended.xml'}] : []),
    ];
    const mainRelsXml = relXml([...baseMainRels, ...rels]);
    const types = ['png', 'jpeg', 'svg', 'gif'].filter(ext => media.some(row => row.name.endsWith('.' + ext)));
    const defaultType = (extension, mime) => '<Default Extension="' + extension + '" ContentType="' + mime + '"/>';
    const defaults = defaultType('rels', 'application/vnd.openxmlformats-package.relationships+xml') +
      defaultType('xml', 'application/xml') + (fonts.length ? defaultType('odttf', DOCX_FONT_TYPE) : '') +
      types.map(t => defaultType(t, 'image/' + (t === 'svg' ? 'svg+xml' : t))).join('');
    const wordOverride = (name, kind = name) => '<Override PartName="/word/' + name + '.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.' + kind + '+xml"/>';
    const overrides = [wordOverride('document', 'document.main'), wordOverride('styles'), wordOverride('numbering')];
    for (const [kind, xml] of [['footnotes', footnoteXml], ['endnotes', endnoteXml]]) if (xml) overrides.push(wordOverride(kind));
    if (fonts.length) overrides.push(wordOverride('fontTable'));
    overrides.push(wordOverride('settings'));
    if (headerId) overrides.push(wordOverride('header1', 'header'));
    if (footerId) overrides.push(wordOverride('footer1', 'footer'));
    if (commentsXml) overrides.push(wordOverride('comments'), wordOverride('commentsExtended'));
    const coreXml = corePropertiesXml(settings);
    if (coreXml) overrides.push('<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>');
    overrides.push('<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>');
    if (carrySource) overrides.push('<Override PartName="/' + DOCX_SOURCE.path + '" ContentType="' + DOCX_SOURCE.type + '"/>');
    const contentTypes = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="' + NS.ct[0] + '">' + defaults + overrides.join('') + '</Types>';
    const basePkgRel = relXml([{id: 'rIdDoc', type: 'officeDocument', target: 'word/document.xml'}]);
    const pkgExtra = (coreXml ? '<Relationship Id="rIdCore" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>' : '') +
      '<Relationship Id="rIdApp" Type="' + NS.r[0] + '/extended-properties" Target="docProps/app.xml"/>' +
      (carrySource ? '<Relationship Id="rIdRapierSource" Type="' + DOCX_SOURCE.relationship + '" Target="' + DOCX_SOURCE.path + '"/>' : '');
    const packageRelsXml = basePkgRel.replace('</Relationships>', pkgExtra + '</Relationships>');
    const noteExtras = [];
    for (const [kind, xml] of [['footnotes', footnoteXml], ['endnotes', endnoteXml]]) {
      if (!xml) continue;
      const used = new Set([...xml.matchAll(/\br:(?:id|embed)="([^"]+)"/g)].map(match => match[1]));
      const noteRels = rels.filter(row => used.has(row.id));
      noteExtras.push({kind, xml, relsXml: noteRels.length ? relXml(noteRels) : null});
    }
    const headerRelsXml = headerId ? relXml(rels.filter(row => new Set([...headerXml.matchAll(/\br:(?:id|embed)="([^"]+)"/g)].map(m => m[1])).has(row.id))) : null;
    const commentRelsList = commentsXml ? rels.filter(row => new Set([...commentsXml.matchAll(/\br:(?:id|embed)="([^"]+)"/g)].map(m => m[1])).has(row.id)) : [];
    const commentRelsXml = commentRelsList.length ? relXml(commentRelsList) : null;
    const appXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Properties xmlns="' + NS.r[0].replace('relationships', 'extended-properties') + '"><Application>Rapier</Application></Properties>';
    await tick();
    const fontFiles = [];
    for (const r of fontResources) {
      await tick();
      fontFiles.push({name: 'word/fonts/' + r.name, bytes: new Uint8Array(r.bytes), obfuscateKey: r.obfuscateKey || null});
    }
    const mediaFiles = [];
    for (const row of media) {
      await tick();
      mediaFiles.push({name: 'word/media/' + row.name, bytes: new Uint8Array(row.bytes)});
    }
    await tick();
    const packedOut = await globalThis._rapierExportWorkerCall('docx-pack', {
      carrySource, bom: bom === true, equations,
      docxSourcePath: DOCX_SOURCE.path,
      limits: {xmlBytes: DOCX_LIMITS.xmlBytes, totalXmlBytes: DOCX_LIMITS.totalXmlBytes, archiveBytes: ARCHIVE_LIMITS.bytes},
      documentXml, finalDocXml, stylesXml, numberingXml,
      fontTableXml, fontTableRelsXml,
      fontFiles,
      settingsXml, noteExtras,
      headerXml: headerId ? headerXml : null, headerRelsXml,
      footerXml: footerId ? pageNumberFooterXml() : null,
      commentsXml, commentsExtendedXml, commentRelsXml,
      coreXml, appXml,
      contentTypes, packageRelsXml, mainRelsXml,
      media: mediaFiles,
    }, [], work, carriedSource);
    if (packedOut.errorCode) return fail(packedOut.errorMessage, packedOut.errorCode);
    await pause(work, .94);
    const complete = await packDocx(packedOut.entries, work);
    if (complete.length > ARCHIVE_LIMITS.bytes) return fail('DOCX exceeds 128 MiB.');
    return complete;
  }
  const mainRels = [
    {id: stylesRid, type: 'styles', target: 'styles.xml'},
    {id: numberingRid, type: 'numbering', target: 'numbering.xml'},
    ...(fonts.length ? [{id: fontTableRid, type: 'fontTable', target: 'fontTable.xml'}] : []),
    {id: settingsRid, type: 'settings', target: 'settings.xml'},
    ...(footnoteXml ? [{id: footnotesRid, type: 'footnotes', target: 'footnotes.xml'}] : []),
    ...(endnoteXml ? [{id: nextRid(), type: 'endnotes', target: 'endnotes.xml'}] : []),
    ...(headerId ? [{id: headerId, type: 'header', target: 'header1.xml'}] : []),
    ...(footerId ? [{id: footerId, type: 'footer', target: 'footer1.xml'}] : []),
    ...(commentsXml ? [{id: nextRid(), type: 'comments', target: 'comments.xml'},
      {id: nextRid(), type: 'http://schemas.microsoft.com/office/2011/relationships/commentsExtended', target: 'commentsExtended.xml'}] : []),
    ...rels
  ];
  const types = ['png', 'jpeg', 'svg', 'gif'].filter(ext => media.some(row => row.name.endsWith('.' + ext)));
  const defaultType = (extension, type) => '<Default Extension="' + extension + '" ContentType="' + type + '"/>';
  const defaults = defaultType('rels', 'application/vnd.openxmlformats-package.relationships+xml') +
    defaultType('xml', 'application/xml') + (fonts.length ? defaultType('odttf', DOCX_FONT_TYPE) : '') +
    types.map(type => defaultType(type, 'image/' + (type === 'svg' ? 'svg+xml' : type))).join('');
  const wordOverride = (name, kind = name) => '<Override PartName="/word/' + name + '.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.' + kind + '+xml"/>';
  const overrides = [wordOverride('document', 'document.main'), wordOverride('styles'), wordOverride('numbering')];
  for (const [kind, xml] of [['footnotes', footnoteXml], ['endnotes', endnoteXml]])
    if (xml) overrides.push(wordOverride(kind));
  if (fonts.length) overrides.push(wordOverride('fontTable'));
  overrides.push(wordOverride('settings'));
  if (headerId) overrides.push(wordOverride('header1', 'header'));
  if (footerId) overrides.push(wordOverride('footer1', 'footer'));
  if (commentsXml) overrides.push(wordOverride('comments'), wordOverride('commentsExtended'));
  const coreXml = corePropertiesXml(settings);
  if (coreXml) overrides.push('<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>');
  overrides.push('<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>');
  if (carrySource) overrides.push('<Override PartName="/' + DOCX_SOURCE.path + '" ContentType="' + DOCX_SOURCE.type + '"/>');
  const contentTypesXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="' + NS.ct[0] + '">' +
    defaults + overrides.join('') + '</Types>';

  const packageRels = relXml([{id: 'rIdDoc', type: 'officeDocument', target: 'word/document.xml'}])
    .replace('</Relationships>', (coreXml ? '<Relationship Id="rIdCore" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>' : '') +
      '<Relationship Id="rIdApp" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>' +
      (carrySource ? '<Relationship Id="rIdRapierSource" Type="' + DOCX_SOURCE.relationship + '" Target="' + DOCX_SOURCE.path + '"/>' : '') + '</Relationships>');
  const entries = [
    {name: '[Content_Types].xml', bytes: await encodeXml(contentTypesXml)},
    {name: '_rels/.rels', bytes: await encodeXml(packageRels)},
    {name: 'word/document.xml', bytes: await encodeXml(documentXml)},
    {name: 'word/_rels/document.xml.rels', bytes: await encodeXml(relXml(mainRels))},
    {name: 'word/styles.xml', bytes: await encodeXml(stylesXml)},
    {name: 'word/numbering.xml', bytes: await encodeXml(numberingXml)}
  ];
  if (fonts.length) {
    const resources = new Map(fonts.flatMap(font => font.embeddings.map(({resource}) => [resource.id, resource])));
    const named = [documentXml, stylesXml, footnoteXml || '', endnoteXml || ''].join('');
    const portable = [['Georgia', 'roman', 'variable'], ['Courier New', 'modern', 'fixed'], ['Segoe Print', 'script', 'variable']]
      .filter(([family]) => named.includes(' w:ascii="' + family + '"') && !fonts.some(font => font.family === family));
    const fontTableXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:fonts xmlns:w="' + NS.w[0] + '" xmlns:r="' + NS.r[0] + '">' +
      fonts.map(font => '<w:font w:name="' + escape(font.family) + '">' + font.embeddings.map(({slot, resource}) =>
        '<w:embed' + slot + ' r:id="' + resource.id + '" w:fontKey="' + resource.key + '"' + (resource.subsetted ? ' w:subsetted="true"' : '') + '/>').join('') + '</w:font>').join('') +
      portable.map(([family, kind, pitch]) => '<w:font w:name="' + family + '"><w:family w:val="' + kind + '"/><w:pitch w:val="' + pitch + '"/></w:font>').join('') + '</w:fonts>';
    entries.push({name: 'word/fontTable.xml', bytes: await encodeXml(fontTableXml)},
      {name: 'word/_rels/fontTable.xml.rels', bytes: await encodeXml(relXml([...resources.values()].map(resource =>
        ({id: resource.id, type: 'font', target: 'fonts/' + resource.name}))))});
    for (const resource of resources.values()) entries.push({name: 'word/fonts/' + resource.name, bytes: resource.bytes});
  }
  entries.push({name: 'word/settings.xml', bytes: await encodeXml(wordSettingsXml(fonts.length > 0, hyphenation, '', tracking))});
  for (const [kind, xml] of [['footnotes', footnoteXml], ['endnotes', endnoteXml]]) {
    if (!xml) continue;
    entries.push({name: 'word/' + kind + '.xml', bytes: await encodeXml(xml)});
    const used = new Set([...xml.matchAll(/\br:(?:id|embed)="([^"]+)"/g)].map(match => match[1]));
    const noteRels = rels.filter(row => used.has(row.id));
    if (noteRels.length) entries.push({name: 'word/_rels/' + kind + '.xml.rels', bytes: await encodeXml(relXml(noteRels))});
  }
  if (headerId) {
    entries.push({name: 'word/header1.xml', bytes: await encodeXml(headerXml)});
    const used = new Set([...headerXml.matchAll(/\br:(?:id|embed)="([^"]+)"/g)].map(match => match[1]));
    entries.push({name: 'word/_rels/header1.xml.rels', bytes: await encodeXml(relXml(rels.filter(row => used.has(row.id))))});
  }
  if (footerId) entries.push({name: 'word/footer1.xml', bytes: await encodeXml(pageNumberFooterXml())});
  if (commentsXml) {
    entries.push({name: 'word/comments.xml', bytes: await encodeXml(commentsXml)}, {name: 'word/commentsExtended.xml', bytes: await encodeXml(commentsExtendedXml)});
    const used = new Set([...commentsXml.matchAll(/\br:(?:id|embed)="([^"]+)"/g)].map(match => match[1]));
    const commentRels = rels.filter(row => used.has(row.id));
    if (commentRels.length) entries.push({name: 'word/_rels/comments.xml.rels', bytes: await encodeXml(relXml(commentRels))});
  }
  if (coreXml) entries.push({name: 'docProps/core.xml', bytes: await encodeXml(coreXml)});
  entries.push({name: 'docProps/app.xml', bytes: await encodeXml('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
    '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Rapier</Application></Properties>')});
  for (const row of media) entries.push({name: 'word/media/' + row.name, bytes: row.bytes});
  if (native) return entries;
  if (typeof canonical === 'string') {
    const carried = carriedWord, review = wordReview(canonical);
    const projectSource = source => {
      if (!projection?.root?.ownerDocument) return fail('Word review export requires the document’s semantic root.', 'docx_review_projection');
      return docxSourceModel(projection.root, source, {canonical: source});
    };
    const get = (rows, path) => new TextDecoder().decode(rows.find(row => row.name === path)?.bytes || new Uint8Array());
    const set = (path, value) => {
      const row = entries.find(row => row.name === path);
      if (row) row.bytes = utf8.encode(value); else entries.push({name: path, bytes: utf8.encode(value)});
    };
    let house = null, originalXml = null, ownStyles = xml => xml;
    const added = new Set();
    const addedNumbering = [];
    if (carried.record?.style) {
      house = admitWordStyle(carried.record.style);
      if (typeof house.source !== 'string') return fail('The Word template has no source binding.', 'docx_template_invalid');
      const original = await buildDocx(projectSource(house.source), {canonical: house.source, convertImage, work, wordLayout}, true);
      originalXml = wordTemplateProjection(get(original, 'word/document.xml'), house.source);
      let documentXml = wordTemplateProjection(get(entries, 'word/document.xml'), canonical), baselineXml = originalXml;
      if (house.numbering) {
        const numbering = appendWordNumbering(house.numbering, get(entries, 'word/numbering.xml'));
        addedNumbering.push(...numbering.added);
        set('word/numbering.xml', numbering.xml);
        documentXml = numbering.remap(documentXml); baselineXml = numbering.remap(originalXml);
      }
      set('word/document.xml', restoreWordStyle(documentXml, baselineXml, house));
      const generated = wordPart(get(entries, 'word/styles.xml'), 'styles'), template = wordPart(house.styles, 'styles');
      const known = new Set(children(template, 'w', 'style').map(node => attr(node, 'w', 'styleId')));
      const styleKey = node => attr(node, 'w', 'type') + ' ' + (val(child(node, 'w', 'name')) || '').toLowerCase();
      const own = new Map(children(template, 'w', 'style').map(node => [styleKey(node), attr(node, 'w', 'styleId')]));
      const alias = new Map(), extras = [];
      for (const node of children(generated, 'w', 'style')) {
        const id = attr(node, 'w', 'styleId');
        if (known.has(id)) continue;
        if (own.has(styleKey(node))) alias.set(id, own.get(styleKey(node))); else { extras.push(wordXml(node)); added.add(id); }
      }
      ownStyles = xml => !alias.size ? xml : xml.replace(/(<w:(?:pStyle|rStyle|tblStyle|basedOn|next|link)\b[^>]*\bw:val=")([^"]*)"/g,
        (tag, head, id) => head + (alias.get(id) ?? id) + '"');
      if (house.fields?.length && get(entries, 'word/document.xml')) set('word/document.xml', restoreWordFields(get(entries, 'word/document.xml'), house));
      if (house.boxes?.items?.length && get(entries, 'word/document.xml')) {
        const boxed = restoreWordBoxes(get(entries, 'word/document.xml'), house);
        set('word/document.xml', boxed.xml);
        if (boxed.usedMedia && house.boxes.media?.length) {
          const bMedia = house.boxes.media, bNames = bMedia.map((row, i) => 'media/box' + (i + 1) + '.' + row.type);
          bMedia.forEach((row, i) => entries.push({name: 'word/' + bNames[i], bytes: fromBase64(row.data)}));
          set('word/_rels/document.xml.rels', get(entries, 'word/_rels/document.xml.rels').replace('</Relationships>', bMedia.map((_, i) =>
            '<Relationship Id="rIdWordBoxM' + i + '" Type="' + NS.r[0] + '/image" Target="' + bNames[i] + '"/>').join('') + '</Relationships>'));
          const types = get(entries, '[Content_Types].xml'), more = [...new Set(bMedia.map(row => row.type))].filter(type => !types.includes('Extension="' + type + '"'));
          if (more.length) set('[Content_Types].xml', types.replace(/(<Types\b[^>]*>)/, whole => whole + more.map(type => defaultType(type, PAGE_TYPES[type])).join('')));
        }
        if (boxed.usedLinks && house.boxes.links?.length) {
          set('word/_rels/document.xml.rels', get(entries, 'word/_rels/document.xml.rels').replace('</Relationships>', house.boxes.links.map((url, i) =>
            '<Relationship Id="rIdWordBoxL' + i + '" Type="' + NS.r[0] + '/hyperlink" Target="' + escape(url) + '" TargetMode="External"/>').join('') + '</Relationships>'));
        }
      }
      for (const [kind, look] of Object.entries(house.notes || {})) if (['footnote', 'endnote'].includes(kind) && get(entries, 'word/' + kind + 's.xml'))
        set('word/' + kind + 's.xml', restoreWordNotes(get(entries, 'word/' + kind + 's.xml'), kind, look));
      for (const part of ['document', 'footnotes', 'endnotes', 'comments']) if (get(entries, 'word/' + part + '.xml')) set('word/' + part + '.xml', ownStyles(get(entries, 'word/' + part + '.xml')));
      set('word/styles.xml', wordXml(template).replace(/<\/[^>]+>$/, ownStyles(extras.join('')) + '</' + template.nodeName + '>'));
      if (house.theme) {
        set('word/theme/theme1.xml', house.theme);
        set('word/_rels/document.xml.rels', get(entries, 'word/_rels/document.xml.rels').replace('</Relationships>',
          '<Relationship Id="rIdWordTheme" Type="' + NS.r[0] + '/theme" Target="theme/theme1.xml"/></Relationships>'));
        set('[Content_Types].xml', get(entries, '[Content_Types].xml').replace('</Types>',
          '<Override PartName="/word/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/></Types>'));
      }
      if (house.pages?.parts.length) {
        const {parts, media} = house.pages, names = media.map((row, i) => 'media/page' + (i + 1) + '.' + row.type);
        media.forEach((row, i) => entries.push({name: 'word/' + names[i], bytes: fromBase64(row.data)}));
        parts.forEach((part, i) => {
          entries.push({name: 'word/' + part.kind + (i + 101) + '.xml', bytes: utf8.encode(part.xml)});
          if (part.links.length) entries.push({name: 'word/_rels/' + part.kind + (i + 101) + '.xml.rels', bytes: utf8.encode(relXml(part.links.map(([id, to]) =>
            typeof to === 'number' ? {id, type: 'image', target: names[to]} : {id, type: 'hyperlink', target: to, external: true})))});
        });
        set('word/_rels/document.xml.rels', get(entries, 'word/_rels/document.xml.rels').replace('</Relationships>', parts.map((part, i) =>
          '<Relationship Id="rIdWordPage' + i + '" Type="' + NS.r[0] + '/' + part.kind + '" Target="' + part.kind + (i + 101) + '.xml"/>').join('') + '</Relationships>'));
        const types = get(entries, '[Content_Types].xml'), more = [...new Set(media.map(row => row.type))].filter(type => !types.includes('Extension="' + type + '"'));
        set('[Content_Types].xml', types.replace(/(<Types\b[^>]*>)/, (whole) => whole + more.map(type => defaultType(type, PAGE_TYPES[type])).join(''))
          .replace('</Types>', parts.map((part, i) => wordOverride(part.kind + (i + 101), part.kind)).join('') + '</Types>'));
      }
    }
    if (comparison || review.changes.length) {
      if (review.changes.some(row => row.conflict)) return fail('A Word change overlaps a later edit. Decide it before exporting.', 'docx_revision_conflict');
      const own = review.changes.length > 0 && (!comparison || comparison.source === review.base && !comparison.author);
      const beforeSource = comparison?.source ?? review.base, beforeModel = comparison?.model || projectSource(beforeSource);
      const before = await buildDocx(beforeModel, {canonical: beforeSource, convertImage, work, wordLayout}, true);
      let beforeXml = get(before, 'word/document.xml'), reviewRelations = '', mediaId = 0;
      beforeXml = beforeXml.replace(/<w:p>(?:<w:pPr>(?:(?!<\/w:pPr>)[\s\S])*<\/w:pPr>)?<w:r><w:commentReference w:id="(\d+)"\/><\/w:r><\/w:p>/g,
        (line, id) => get(entries, 'word/document.xml').includes('<w:commentRangeStart w:id="' + id + '"') ? '' : line);
      const noteIdentity = async (rows, part) => {
        let xml = get(rows, 'word/' + part + '.xml');
        const rels = get(rows, 'word/_rels/' + part + '.xml.rels');
        if (rels) for (const r of xmlParser().parseFromString(rels, 'application/xml').documentElement.children) {
          const target = r.getAttribute('Target'), file = rows.find(row => row.name === 'word/' + target);
          const value = r.getAttribute('TargetMode') === 'External' ? target : file ? await sha256(file.bytes) : '';
          if (!value) return fail('A Word note has an unresolved asset.', 'docx_review_note');
          const key = await sha256(utf8.encode(r.getAttribute('Type') + ':' + value));
          xml = xml.replace(new RegExp('(r:(?:id|embed|link)=")' + r.getAttribute('Id') + '"', 'g'), '$1' + key + '"');
        }
        return xml.replace(/<(?:wp:docPr|pic:cNvPr)\b[^>]*>/g, tag => tag.replace(/\b(?:id|name)="[^"]*"/g, ''));
      };
      if (!own) for (const part of ['footnotes','endnotes','comments']) if (await noteIdentity(before, part) !== await noteIdentity(entries, part))
        return fail('Decide changes in notes and comments before exporting Word review.', 'docx_review_note');
      const numbering = appendWordNumbering(get(entries, 'word/numbering.xml'), get(before, 'word/numbering.xml'));
      addedNumbering.push(...numbering.added);
      set('word/numbering.xml', numbering.xml); beforeXml = numbering.remap(beforeXml);
      if (house) beforeXml = ownStyles(restoreWordStyle(wordTemplateProjection(beforeXml, beforeSource), numbering.remap(originalXml), house, true));
      const relationships = xmlParser().parseFromString(get(before, 'word/_rels/document.xml.rels'), 'application/xml').documentElement;
      for (const relation of relationships.children) {
        const type = relation.getAttribute('Type'), oldId = relation.getAttribute('Id');
        if (!['hyperlink','image'].some(kind => type === NS.r[0] + '/' + kind)) continue;
        const id = 'rIdWordReview' + mediaId++, target = relation.getAttribute('Target'), external = relation.getAttribute('TargetMode') === 'External';
        beforeXml = beforeXml.replace(new RegExp('(r:(?:id|embed|link)=")' + oldId + '"', 'g'), '$1' + id + '"');
        if (!external) {
          const file = before.find(row => row.name === 'word/' + target);
          if (!file) return fail('A deleted picture has no embedded bytes.', 'docx_review_image');
          entries.push({name: 'word/review/' + target, bytes: file.bytes});
        }
        reviewRelations += '<Relationship Id="' + id + '" Type="' + type + '" Target="' + escape(external ? target : 'review/' + target) + '"' + (external ? ' TargetMode="External"' : '') + '/>';
      }
      if (reviewRelations) {
        set('word/_rels/document.xml.rels', get(entries, 'word/_rels/document.xml.rels').replace('</Relationships>', reviewRelations + '</Relationships>'));
        const oldTypes = xmlParser().parseFromString(get(before, '[Content_Types].xml'), 'application/xml').documentElement;
        const newTypes = xmlParser().parseFromString(get(entries, '[Content_Types].xml'), 'application/xml').documentElement;
        const extensions = new Set(Array.from(newTypes.children, row => row.getAttribute('Extension')));
        const extra = Array.from(oldTypes.children).filter(row => row.localName === 'Default' && !extensions.has(row.getAttribute('Extension'))).map(wordXml).join('');
        set('[Content_Types].xml', get(entries, '[Content_Types].xml').replace('</Types>', extra + '</Types>'));
      }
      if (own) {
        const reviewed = reviewedWordXml(get(entries, 'word/document.xml'), beforeXml, review, canonical, projectSource);
        set('word/document.xml', reviewed.xml); onReview?.({changes: review.changes.length, unkept: reviewed.unkept});
      } else set('word/document.xml', trackedWordXml(get(entries, 'word/document.xml'), beforeXml,
        comparison || {}, review, canonical, projectSource, get(entries, 'word/numbering.xml'),
        await reviewRelationKeys(get(entries, 'word/_rels/document.xml.rels'), entries)));
    }
    if (house) for (const part of ['document', 'footnotes', 'endnotes']) { const xml = get(entries, 'word/' + part + '.xml'); if (xml) set('word/' + part + '.xml', numberMarks(xml)); }
    if (house?.contents) set('word/document.xml', restoreWordContents(get(entries, 'word/document.xml'), house));
    if (house) {
      const styles = wordPart(get(entries, 'word/styles.xml'), 'styles'), spare = new Map(children(styles, 'w', 'style').map(node => [attr(node, 'w', 'styleId'), node]).filter(([id]) => added.has(id)));
      const keep = text => { for (const [, id] of text.matchAll(/<w:(?:pStyle|rStyle|tblStyle|basedOn|next|link)\b[^>]*\bw:val="([^"]*)"/g)) { const node = spare.get(id); if (spare.delete(id)) keep(wordXml(node)); } };
      for (const row of entries) if (/^word\/(?!styles)[^/]*\.xml$/.test(row.name)) keep(get(entries, row.name));
      for (const node of spare.values()) node.remove();
      set('word/styles.xml', wordXml(styles));
      const needed = neededCuts(entries.filter(row => /^word\/(?!fontTable|styles)[^/]*\.xml$/.test(row.name)).map(row => get(entries, row.name)).join(''), wordXml(styles));
      const without = (path, wanted) => set(path, get(entries, path).replace(wanted, ''));
      for (const {family, embeddings} of baseFamilies.values()) {
        const gone = embeddings.filter(({slot}) => !needed(family, slot));
        if (gone.length === embeddings.length) { without('word/fontTable.xml', new RegExp('<w:font w:name="' + family + '">.*?</w:font>')); fonts.splice(fonts.findIndex(font => font.family === family), 1); }
        for (const {resource: {id, name}} of gone) {
          entries.splice(entries.findIndex(row => row.name === 'word/fonts/' + name), 1);
          without('word/fontTable.xml', new RegExp('<w:embed\\w+ r:id="' + id + '"[^>]*/>')); without('word/_rels/fontTable.xml.rels', new RegExp('<Relationship\\b[^>]*Id="' + id + '"[^>]*/>'));
        }
      }
      if (house.settings) set('word/settings.xml', wordSettingsXml(fonts.length > 0, hyphenation, house.settings));
    }
    if (addedNumbering.length) {
      const root = wordPart(get(entries, 'word/numbering.xml'), 'numbering'), used = new Set();
      for (const row of entries) if (/^word\/.*\.xml$/.test(row.name) && row.name !== 'word/numbering.xml')
        for (const hit of new TextDecoder().decode(row.bytes).matchAll(/<w:numId\b[^>]*\bw:val="([^"]+)"/g)) used.add(hit[1]);
      const added = new Set(addedNumbering.map(([kind,id]) => kind + ':' + id));
      for (const n of children(root, 'w', 'num')) if (added.has('num:' + attr(n, 'w', 'numId')) && !used.has(attr(n, 'w', 'numId'))) n.remove();
      const abstracts = new Set(children(root, 'w', 'num').map(n => val(child(n, 'w', 'abstractNumId'))));
      for (const n of children(root, 'w', 'abstractNum')) if (added.has('abstractNum:' + attr(n, 'w', 'abstractNumId')) && !abstracts.has(attr(n, 'w', 'abstractNumId'))) n.remove();
      set('word/numbering.xml', wordXml(root));
    }
  }
  let nativeXmlBytes = 0;
  for (const entry of entries) if (/\.(?:xml|rels)$/.test(entry.name)) {
    nativeXmlBytes += entry.bytes.length;
    if (entry.bytes.length > DOCX_LIMITS.xmlBytes || nativeXmlBytes > DOCX_LIMITS.totalXmlBytes)
      return fail('This document is too large for a Word file. Use fewer or smaller pictures, or export a PDF or an HTML page.', 'docx_too_large');
  }
  await pause(work, .87);
  if (zipStoredSize(entries) > ARCHIVE_LIMITS.bytes) return fail('DOCX exceeds 128 MiB.');
  if (typeof rewriteDocument === 'function') {
    const at = entries.findIndex(entry => entry.name === 'word/document.xml');
    entries[at] = {name: entries[at].name, bytes: await encodeXml(rewriteDocument(new TextDecoder('utf-8').decode(entries[at].bytes)))};
  }
  if (finalParts) return entries;
  if (carrySource) entries.push({name: DOCX_SOURCE.path, bytes: await docxSourceRecord(entries, (bom === true ? '\uFEFF' : '') + carriedSource, work, equations)});
  await pause(work, .94);
  const complete = await packDocx(entries, work);
  if (complete.length > ARCHIVE_LIMITS.bytes) return fail('DOCX exceeds 128 MiB.');
  return complete;
}


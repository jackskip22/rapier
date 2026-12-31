// SPDX-License-Identifier: AGPL-3.0-only
import {PDF_JS_VERSION, PDF_READER_FILE, PDF_JS_DOWNLOAD_BYTES, PDF_JS_RESOURCE_MANIFEST, PDF_JS_RESOURCE_ROOT, pdfResourceRootText} from './pdf-resources.mjs';
import {readAttachedSource, SOURCE_SET_ASIDE} from './pdf-source.mjs';
export {PDF_JS_VERSION, PDF_READER_FILE, PDF_JS_DOWNLOAD_BYTES, PDF_JS_RESOURCE_MANIFEST, PDF_JS_RESOURCE_ROOT, pdfResourceRootText};
export {readAttachedSource};
import {PICTURE_BYTES} from '../images/limits.mjs';
import {buildSignatureSVG, normalizeSignatureBox} from '../signature/box.mjs';

const failure = (message, code) => Object.assign(new Error(message), {code});

const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const SIGNED_BY = 'Signed by ';
const drawing = box => { try { return buildSignatureSVG(box); } catch (_) { return ''; } };
const row = ({line, layout, font, at, box}) => {
  const held = normalizeSignatureBox({...box, signed: true});
  return {line: String(line ?? ''), layout: /^width=\d{1,3}%(?: x=\d{1,3}%)?$/.test(layout) ? layout : 'width=60%', font: /^\w+$/.test(font) ? font : '', at: /^[-\d. ]+$/.test(at) ? at : '', box: held, svg: held && drawing(held)};
};
const rowsOf = json => { try { const rows = JSON.parse(json); return Array.isArray(rows) ? rows.slice(0, 256).filter(each => each?.box).map(row).filter(each => each.svg) : []; } catch (_) { return []; } };
const KEY = '/RapierSignatures (';
function keyIn(bytes) {
  for (let at = bytes.lastIndexOf(47); at >= 0; at = at ? bytes.lastIndexOf(47, at - 1) : -1)
    if ([...KEY].every((char, n) => bytes[at + n] === char.charCodeAt(0))) return at;
  return -1;
}
const isInk = drawn => /^[-\d.\sqQrgmlchf]*$/.test(drawn);
const saysOnly = (drawn, words) => {
  const said = [...drawn.matchAll(/\(((?:\\[\s\S]|[^\\()])*)\)\s*Tj/g)].map(([, text]) => text.replace(/\\(?:([0-7]{1,3})|([\s\S]))/g, (_, octal, char) => octal ? String.fromCharCode(parseInt(octal, 8)) : char));
  return /^[-\d.\sA-Za-z/]*$/.test(drawn.replace(/\((?:\\[\s\S]|[^\\()])*\)\s*Tj/g, '')) && !/\b(?:Do|BI|BMC|BDC)\b/.test(drawn.replace(/\((?:\\[\s\S]|[^\\()])*\)/g, '')) && said.join(' ').replace(/\s+/g, ' ').trim() === words;
};
const STRUCK = /\/RapierStruck BMC\nBT 0 0 0 rg (?:1 0 \S+ 1 )?(\S+ \S+) T[dm] (\S+ (\S+) Tf [^\n]*)ET\nq \S+ w \S+ \S+ m \S+ \S+ l S Q\nEMC\n/g;
const struckHtml = html => html.replaceAll('\xa4\xa6\xa6\xa4', '').replace(/\xa6\xa4([^]*?)\xa4\xa6/g, '<s>$1</s>');
async function signedCopy(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer()), key = keyIn(bytes), from = key + KEY.length;
  if (key < 0) return null;
  let text = '', to = from, changed = false;
  for (let at = 0; at < bytes.length; at += 32768) text += String.fromCharCode(...bytes.subarray(at, at + 32768));
  while (to < text.length && text[to] !== ')') to += text[to] === '\\' ? 2 : 1;
  const rows = rowsOf(text.slice(from, to).replace(/\\([\\()])/g, '$1'));
  text = text.replace(STRUCK, (whole, at, words, size) => {
    const sign = said => `/F1 ${size} Tf 1 Tz (${said}) Tj 100 Tz `, put = `BT ${at} Td ${sign('\xa6\xa4')}${words}${sign('\xa4\xa6')}ET\n`;
    if (put.length > whole.length) return whole;
    changed = true;
    return put.padEnd(whole.length);
  });
  for (const [n, row] of rows.entries()) {
    const word = 'RapierSignature' + [...String(n)].map(digit => 'abcdefghij'[digit]).join('') + 'z', mark = '/RapierSig-' + row.box.id + ' BMC\n';
    for (let at = text.indexOf(mark); at >= 0; at = text.indexOf(mark, at + 1)) {
      const start = at + mark.length, end = text.indexOf('EMC\n', start), held = text.slice(start, end), ink = isInk(held);
      if (end < 0) break;
      if (!ink && !saysOnly(held, SIGNED_BY + row.box.signer)) continue;
      const drawn = `BT /${row.font} 9 Tf ${row.at} Tm (${word}) Tj ET\n`, put = ink && row.font && row.at && !row.word && end - start >= drawn.length ? drawn : '';
      if (put) row.word = word;
      if (!ink) row.said = true;
      text = text.slice(0, start) + put.padEnd(end - start) + text.slice(end);
      changed = true;
    }
  }
  return rows.length ? {rows, blob: changed ? new Blob([Uint8Array.from(text, char => char.charCodeAt(0))], {type: 'application/pdf'}) : blob} : null;
}
const INK_REACH = 100;
const over = (m, [x, y]) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]], within = (m, n) => [...over([...m.slice(0, 4), 0, 0], n), ...over([...m.slice(0, 4), 0, 0], n.slice(2)), ...over(m, n.slice(4))];
function drawnStrokes({fnArray, argsArray}, OPS, view) {
  const strokes = [], kept = [];
  let now = {at: view, black: true};
  for (const [n, op] of fnArray.entries()) {
    const args = argsArray[n];
    if (op === OPS.save) kept.push({...now});
    else if (op === OPS.restore) now = kept.pop() || now;
    else if (op === OPS.transform) now.at = within(now.at, args);
    else if (op === OPS.paintFormXObjectBegin) { kept.push({...now}); if (args?.[0]) now.at = within(now.at, args[0]); }
    else if (op === OPS.paintFormXObjectEnd) now = kept.pop() || now;
    else if (op === OPS.setFillRGBColor) now.black = /^#(?:[01].){3}$/.test(args[0]);
    else if (op === OPS.setFillColorN) now.black = false;
    else if (op === OPS.constructPath && now.black && (args[0] === OPS.fill || args[0] === OPS.eoFill)) {
      const data = args[1]?.[0], parts = [];
      let curves = 0;
      for (let at = 0; at < (data?.length || 0);) {
        const kind = data[at], size = {0: 2, 2: 6, 4: 0}[kind];
        if (size === undefined) { curves = 0; break; }
        curves += kind === 2;
        parts.push({kind, points: Array.from({length: size / 2}, (_, n) => over(now.at, [data[at + 1 + n * 2], data[at + 2 + n * 2]]))});
        at += size + 1;
      }
      const all = parts.flatMap(({points}) => points), xs = all.map(([x]) => x), ys = all.map(([, y]) => y);
      if (curves > 4 && parts.filter(({kind}) => !kind).length === 1 && all.length < 20000) strokes.push({parts, left: xs.reduce((a, b) => Math.min(a, b)), right: xs.reduce((a, b) => Math.max(a, b)), top: ys.reduce((a, b) => Math.min(a, b)), foot: ys.reduce((a, b) => Math.max(a, b))});
    }
  }
  return strokes;
}
function inBox(strokes) {
  const edge = (key, pick) => strokes.map(stroke => stroke[key]).reduce((a, b) => pick(a, b)), left = edge('left', Math.min), top = edge('top', Math.min), wide = edge('right', Math.max) - left, high = edge('foot', Math.max) - top;
  const scale = Math.min(1.06, 288 / wide, 72 / high), put = ([x, y]) => [16 + (x - left) * scale, 80 + (y - top - high) * scale].map(value => Math.round(value * 100) / 100).join(' ');
  return strokes.map(({parts}) => parts.map(({kind, points}) => 'MLCQZ'[kind] + points.map(put).join(' ')).join(''));
}

async function signedProperties(blob) {
  const session = await globalThis.RapierPdfPlugin.createSession();
  let loading;
  const wait = async work => {
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(Object.assign(new Error('Reading the PDF timed out.'), {code: 'PDF_TIMEOUT'})), 45_000);
    });
    try { return await Promise.race([work, session.failure, timeout]); }
    finally { clearTimeout(timer); }
  };
  try {
    loading = session.api.getDocument({data: new Uint8Array(await blob.arrayBuffer()), worker: session.worker, ...session.options, enableXfa: false, verbosity: 0,
      stopAtErrors: true, disableFontFace: true, useSystemFonts: false, disableAutoFetch: true, disableRange: true, disableStream: true,
      maxImageSize: PICTURE_BYTES});
    const pdf = await wait(loading.promise), {info} = await wait(pdf.getMetadata());
    const rows = rowsOf(info?.Custom?.get?.('RapierSignatures')), told = /^rapier-signature\b(?:.*? signedAt=([\d-]{10}))?(?:.*? signer=(.*))?/s.exec(info?.Keywords || '');
    if (rows.length) return rows;
    const names = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await wait(pdf.getPage(n)), open = [], here = [], view = page.getViewport({scale: 1}).transform;
      let last = null;
      for (const item of (await wait(page.getTextContent({includeMarkedContent: true}))).items) {
        if (/^beginMarkedContent/.test(item.type)) open.push({ours: /^RapierSig-/.test(item.tag), text: ''});
        else if (item.type === 'endMarkedContent') { const {ours, text, first} = open.pop() || {}; if (ours && text.startsWith(SIGNED_BY)) here.push(Object.assign(first, {ours, signer: text.slice(SIGNED_BY.length)})); last = null; }
        else {
          const at = over(view, item.transform.slice(4)), high = Math.hypot(item.transform[2], item.transform[3]), first = {x: at[0], y: at[1], high, signer: item.str.slice(SIGNED_BY.length)};
          for (const mark of open) { mark.text += item.str; if (item.str) mark.first ||= first; }
          if (open.some(({ours}) => ours)) continue;
          if (last) last.signer += item.str;
          else if (item.str.startsWith(SIGNED_BY)) here.push(last = first);
          if (item.hasEOL && item.str) last = null;
        }
      }
      const under = here.filter(({ours, high}) => ours || told && Math.abs(high - 8) < 0.1), lines = under.filter(({ours, signer}) => ours || signer === told[2]);
      for (const stroke of lines.length ? drawnStrokes(await wait(page.getOperatorList()), session.api.OPS, view) : []) {
        const far = ({x, y}) => y - stroke.foot + stroke.left - x, near = under.filter(({x, y}) => stroke.foot < y && y - stroke.foot < INK_REACH && stroke.left > x - 12 && stroke.left < x + 320).toSorted((a, b) => far(a) - far(b))[0];
        if (near) (near.ink ||= []).push(stroke);
      }
      if (under.some(({ink}) => !ink)) for (const line of lines) if (!line.ours) delete line.ink;
      names.push(...lines.toSorted((a, b) => a.y - b.y || a.x - b.x));
      page.cleanup();
    }
    if (told && !names.length) names.push({signer: told[2]});
    return names.map(({signer, ink}, n) => ({...row({box: {id: 'sig-' + (n + 1), signer, date: signer === told?.[2] ? told?.[1] : '', ...(ink ? {paths: inBox(ink)} : {})}}), bare: true}));
  } finally { await loading?.destroy().catch(() => {}); session.close(); }
}
async function signedBoxes(html, rows, embedImage) {
  const lost = [], stands = [];
  for (const row of rows) {
    const {line, layout, box, svg} = row, reference = await embedImage({bytes: new TextEncoder().encode(svg), name: box.id + '.svg', mime: 'image/svg+xml', alt: line});
    row.picture = `<img data-rapier-asset="${reference}" alt="${escape(line || 'Signature')}">`;
    row.own = `<p data-md-layout="${encodeURIComponent('<!--md-layout:v1 ' + layout + '-->')}">${row.picture}</p>`;
    row.name = line && `<p>${escape(line)}</p>`;
    row.by = !row.said && box.signer && `<p>${escape(SIGNED_BY + box.signer)}</p>`;
  }
  for (const row of rows) {
    const {word, picture, own, name, by} = row, at = word ? html.indexOf(word) : -1;
    if (at < 0) { lost.push(row); continue; }
    stands.push(row);
    const open = html.lastIndexOf('<p', at), shut = html.indexOf('</p>', at), before = html.slice(open, at), after = html.slice(at + word.length, shut);
    if (open < 0 || shut < 0 || before.includes('</p>') || /<(?:t[dh]|li)\b/.test(before)) { html = html.slice(0, at) + picture + html.slice(at + word.length); continue; }
    const words = before + after + '</p>';
    let next = html.slice(shut + 4);
    for (const each of [name, by]) if (each && next.startsWith('\n' + each)) next = next.slice(each.length + 1);
    html = html.slice(0, open) + (words.replace(/<[^>]*>|\s/g, '') ? words + '\n' : '') + own + next;
  }
  for (const said of [({name, by}) => name && by && name + '\n' + by, ({by}) => by, ({name}) => name]) for (const row of lost.toReversed()) {
    const words = !stands.includes(row) && said(row), at = words ? html.lastIndexOf(words) : -1;
    if (at < 0) continue;
    stands.push(row);
    row.place = `<!--${rows.indexOf(row)}-->`;
    html = html.slice(0, at) + row.place + html.slice(at + words.length);
  }
  for (const {place, own, bare, by} of stands) if (place) html = html.replace(place, () => own + (bare ? '\n' + by : ''));
  return stands.length ? html : [html, ...lost.map(({own}) => own)].join('\n');
}

export async function readPdf(blob, options = {}) {
  const {mode = 'text', checkCurrent = () => {}, signal} = options;
  if (!(blob instanceof Blob) || !blob.size || blob.size > 25 * 1024 * 1024)
    throw failure('Choose a PDF smaller than 25 MiB.', 'PDF_SIZE');
  if (mode !== 'text' && mode !== 'pages') throw new Error('Choose editable text or page images.');
  let sourceSetAside = false;
  if (mode === 'text') {
    const source = await readAttachedSource(blob, {checkCurrent, signal, onSourceSetAside: () => { sourceSetAside = true; }});
    if (source) return source;
  }
  if (!globalThis.RapierPdfPlugin) throw new Error('The PDF import plugin is unavailable.');
  const signed = mode === 'text' && options.embedImage ? await signedCopy(blob) : null;
  const result = await globalThis.RapierPdfPlugin.readPdf(signed?.blob ?? blob, options);
  checkCurrent();
  const rows = signed?.rows ?? (mode === 'text' && options.embedImage && result.html.includes(SIGNED_BY) ? await signedProperties(blob) : []);
  checkCurrent();
  if (rows.length) result.html = await signedBoxes(struckHtml(result.html), rows, options.embedImage);
  if (sourceSetAside && result) result.warnings = [...(result.warnings || []), SOURCE_SET_ASIDE];
  return result;
}

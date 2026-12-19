import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {JSDOM} from 'jsdom';
import {handleMcp, PROTOCOL_VERSION} from '../mcp/worker.mjs';
import {configureHostedExportRenderer} from '../mcp/render-export.mjs';
import {readPdf as importPdf} from '../interchange/pdf.mjs';
import {DOCX_FONTS} from '../shell/fonts/docx-fonts.mjs';
import {collectPdfGlyphs} from '../kit/pdf-glyphs.mjs';
import {PDF_SOURCE_DIGEST, pdfSourceDigest} from '../kit/pdf-source-digest.mjs';
import {MAX_EXPORT_BYTES} from '../agent/catalog.mjs';
import {PAGE_BREAK_MARKER} from '../spec/md-marks.mjs';
import {stubRuntime, realBudgetBinding, authHeaders, APPS_CAPABILITIES} from './witnesses/_hosted-lib.mjs';
import {readPdf, lines} from './witnesses/_pdf-will-lib.mjs';
import {functionSource, SOURCE_ROOT} from './witnesses/_export-source-lib.mjs';

configureHostedExportRenderer();

const WILL_OPEN = '<!-- will/1 keep: source survives -->';
const WILL_CLOSE = '<!-- /will -->';
const BREAK = PAGE_BREAK_MARKER;
const SOURCE = '# Export beside the person\n\n' + WILL_OPEN + '\n\n' +
  'Unicode café Ω 😀 and **strong words**.\n\nMixed fonts **bold Ω 😀** and *italic Ω 😀*.\n\nPage-local paragraph 1.\n\n' + BREAK + '\n\n' +
  Array.from({length: 4}, (_, index) => '## Part ' + (index + 1) + '\n\n' +
    'A complete paragraph keeps its words when it crosses a paper boundary. Item ' + (index + 1) + '.\n\n').join('') +
  BREAK + '\n\nPage-local paragraph 5.\n\n' + WILL_CLOSE + '\n\nEnd of the document.\n';

test('Door PDF export preserves fallback Unicode, Will markers and authored page breaks', async () => {
  const env = stubRuntime({DOOR_KEEPS_NOTHING: '1', BUDGET: realBudgetBinding()});
  let session = null, serial = 0;
  const send = async (method, params, notify = false) => {
    const response = await handleMcp(new Request('https://rapier.example/mcp', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'MCP-Protocol-Version': PROTOCOL_VERSION,
        ...await authHeaders(env),
        ...(session ? {'Mcp-Session-Id': session} : {}),
      },
      body: JSON.stringify(notify ? {jsonrpc: '2.0', method, params} : {jsonrpc: '2.0', id: ++serial, method, params}),
    }), env);
    session = response.headers.get('Mcp-Session-Id') || session;
    return response.status === 202 ? null : response.json();
  };
  await send('initialize', {protocolVersion: PROTOCOL_VERSION, capabilities: APPS_CAPABILITIES, clientInfo: {name: 'openai-mcp', version: '1'}});
  await send('notifications/initialized', {}, true);
  const value = result => result.structuredContent || JSON.parse(result.content.find(part => part.type === 'text').text.split('\n')[0]);
  const opened = value((await send('tools/call', {name: 'open', arguments: {text: SOURCE, filename: 'complete.md'}})).result);
  const exported = (await send('tools/call', {name: 'export', arguments: {document: opened.document, format: 'pdf', to: 'file'}})).result;
  const receipt = value(exported);
  assert.equal(receipt.outcome, 'ok');
  const link = exported.content.find(part => part.type === 'resource_link');
  const readRes = (await send('resources/read', {uri: link.uri})).result.contents[0];
  const bytes = Buffer.from(readRes.blob, 'base64');
  const parsed = readPdf(bytes);
  const rows = lines(parsed);
  const text = rows.map(line => line.text).join('\n');
  assert.equal(parsed.pages, 3);
  assert.equal(receipt.pages, parsed.pages);
  for (const wanted of ['Unicode café Ω 😀', 'bold Ω 😀', 'italic Ω 😀', 'Part 4', 'End of the document.', WILL_OPEN, WILL_CLOSE]) {
    assert.ok(text.includes(wanted), 'missing ' + wanted);
  }
  assert.ok(text.indexOf(WILL_OPEN) < text.indexOf('Part 4') && text.indexOf('Part 4') < text.indexOf(WILL_CLOSE));
  const onPage = index => rows.filter(line => line.page === index).map(line => line.text).join('\n');
  assert.ok(onPage(0).includes('Page-local paragraph 1.') && !onPage(0).includes('Part 1'));
  assert.ok(onPage(1).includes('Part 1') && !onPage(1).includes('Page-local paragraph 5.'));
  assert.ok(onPage(2).includes('Page-local paragraph 5.') && onPage(2).includes('End of the document.') && !onPage(2).includes('Part 4'));
  const imported = await importPdf(new Blob([bytes], {type: 'application/pdf'}));
  assert.equal(imported.canonical, SOURCE);
});

test('print PDF writer keeps fallback Unicode and emoji on the shaped line baseline', async () => {
  const PIXEL = Uint8Array.from(Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAAP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AL+AD//Z', 'base64'));
  const lineText = 'Unicode café Ω 😀 and strong words.';
  const dom = new JSDOM('<!doctype html><html><body><main><p>' + lineText + '</p></main></body></html>');
  const {window} = dom;
  const computed = {
    display: 'block', visibility: 'visible', opacity: '1', transform: 'none', filter: 'none',
    mixBlendMode: 'normal', position: 'static', zIndex: 'auto', clip: 'auto', clipPath: 'none',
    maskImage: 'none', overflowX: 'visible', overflowY: 'visible',
    fontFamily: 'Geist', fontSize: '17.6px', fontStyle: 'normal', fontWeight: '400',
    direction: 'ltr', writingMode: 'horizontal-tb', textTransform: 'none', textShadow: 'none',
    hyphens: 'manual', webkitTextStrokeWidth: '0px', fontVariantNumeric: 'normal',
    fontVariantCaps: 'normal', fontStretch: 'normal', fontVariantLigatures: 'normal',
    letterSpacing: 'normal', wordSpacing: 'normal', color: 'rgb(18, 18, 18)',
    webkitTextFillColor: 'rgb(18, 18, 18)', content: 'none', getPropertyValue: () => '',
  };
  window.getComputedStyle = () => computed;
  window.FontFace = class { constructor(family, bytes) { this.family = family; this.bytes = bytes; } async load() { return this; } };
  window.document.fonts = {add() {}, delete() {}, ready: Promise.resolve()};
  const origCreate = window.document.createElement.bind(window.document);
  window.document.createElement = tag => {
    if (String(tag).toLowerCase() === 'canvas') {
      return {
        width: 0, height: 0,
        getContext: () => ({
          font: '', fillStyle: '',
          clearRect() {}, fillText() {}, fillRect() {},
          measureText: str => ({width: [...String(str)].length * 8, fontBoundingBoxAscent: 16.9}),
          getImageData: () => ({data: new Uint8Array([18, 18, 18, 255])}),
        }),
      };
    }
    return origCreate(tag);
  };
  const main = window.document.querySelector('main');
  const p = main.querySelector('p');
  main.getBoundingClientRect = () => ({left: 0, top: 0, right: 500, bottom: 700, width: 500, height: 700});
  p.getBoundingClientRect = () => ({left: 0, top: 20, right: 320, bottom: 42, width: 320, height: 22});
  window.Range.prototype.getClientRects = function () {
    const slice = this.toString();
    if (!slice) return [];
    const fallback = /[Ω😀]/u.test(slice) && slice.length <= 4;
    const left = this.startOffset * 8;
    const width = Math.max(8, (this.endOffset - this.startOffset) * 8);
    return fallback
      ? [{left, top: 17.4, right: left + width, bottom: 40.4, width, height: 23}]
      : [{left, top: 20, right: left + width, bottom: 40, width, height: 20}];
  };
  const glyphResult = await collectPdfGlyphs(main, {
    width: 500,
    check() {},
    maskFont: bytes => bytes,
    faces: DOCX_FONTS.filter(face => face.family === 'Geist' && face.style === 'Regular'),
  });
  const parts = glyphResult.nodes.get(p.firstChild);
  assert.ok(parts?.some(part => part.font) && parts?.some(part => !part.font));
  const sandbox = vm.createContext({
    Blob, Uint8Array, DataView, ArrayBuffer, TextEncoder, Response, CompressionStream, Intl, Math, Number, String, Map, Set, Object, Array, Promise,
    Node: window.Node, document: window.document, globalThis: window,
    PDF_SOURCE_DIGEST, pdfSourceDigest,
  });
  vm.runInContext(['_rapierPrintWillFont', '_rapierPrintWillMetrics', '_rapierPrintSlots', '_rapierPrintTextPages', 'writeRasterPdf']
    .map(name => functionSource(SOURCE_ROOT, 'kit/render-print.mjs', name)).join('\n'), sandbox);
  const textPages = await sandbox._rapierPrintTextPages(main, 500, 1, () => {}, main.getBoundingClientRect(), glyphResult.nodes, glyphResult.markers);
  const allText = textPages.flatMap(pg => pg.map(run => run.text));
  const pdfBytes = await sandbox.writeRasterPdf({
    pages: [PIXEL],
    textPages,
    linkPages: [[]],
    canonical: lineText + '\n',
    bom: false,
    filename: 'complete.md',
    title: 'complete',
    font: sandbox._rapierPrintWillFont(allText),
    width: 595,
    height: 842,
    margins: {top: 42, right: 42, bottom: 42, left: 42},
    pixelWidth: 1,
    pixelHeight: 1,
    pageNumbers: false,
    maxBytes: MAX_EXPORT_BYTES,
    check() {},
  });
  dom.window.close();
  const rows = lines(readPdf(Buffer.from(pdfBytes)));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].text.trim(), lineText);
});

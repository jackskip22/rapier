// SPDX-License-Identifier: MIT
import {createServer} from 'node:http';
import {readFile, mkdir, writeFile} from 'node:fs/promises';
import {resolve, dirname, extname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {JUSTIFY_SAMPLES} from './justify-samples.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export async function compareJustify({fastJustify = null, out = null, widths = [640, 340], size = 18, samples = JUSTIFY_SAMPLES, fjOptions = null} = {}) {
if (out) await mkdir(out, {recursive: true});
const types = {'.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.json': 'application/json'};
const page = `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/spec/markdown-style.css">
<style>body{margin:0;background:#fff;color:#111}.row{display:flex;gap:28px;padding:16px;align-items:flex-start}
.cell{flex:none}.cell h3{font:600 12px/1.2 sans-serif;margin:0 0 8px;color:#555}.text{font-size:${size}px;line-height:1.5;margin:0}
.fj-line{white-space:nowrap;font-variant-ligatures:none;display:block}</style><body></body>`;
const server = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://x');
  if (url.pathname === '/') { response.writeHead(200, {'content-type': 'text/html'}); return response.end(page); }
  const path = url.pathname.startsWith('/fj/') ? fastJustify && join(fastJustify, url.pathname.slice(4)) : join(repo, url.pathname);
  if (!path || !path.startsWith(repo) && !path.startsWith(fastJustify)) { response.writeHead(404); return response.end(); }
  try { const body = await readFile(path); response.writeHead(200, {'content-type': types[extname(path)] || 'application/octet-stream'}); response.end(body); }
  catch { response.writeHead(404); response.end(); }
});
await new Promise(done => server.listen(0, '127.0.0.1', done));
const origin = 'http://127.0.0.1:' + server.address().port;

const {chromium} = createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const browser = await chromium.launch({executablePath: process.env.CHROME || '/opt/pw-browsers/chromium'});
const results = [];
try {
  const context = await browser.newContext({viewport: {width: 1500, height: 1200}, deviceScaleFactor: 1});
  const tab = await context.newPage();
  tab.on('pageerror', error => console.error('page:', String(error).slice(0, 300)));
  await tab.goto(origin + '/');
  await tab.evaluate(async withFastJustify => {
    globalThis.typography = await import('/layout/typography.mjs');
    if (withFastJustify) { globalThis.fj = await import('/fj/dist/index.js'); globalThis.fjEnglish = await import('/fj/dist/english.js'); }
  }, !!fastJustify);
  if (fjOptions) await tab.evaluate(options => { globalThis.FJ_OPTIONS = options; }, fjOptions);
  for (const sample of samples) for (const width of widths) {
    const row = await tab.evaluate(async ({sample, width, size}) => {
      document.body.textContent = '';
      const rowEl = document.createElement('div'); rowEl.className = 'row'; document.body.append(rowEl);
      const font = `${size}px ${sample.font}`;
      const cell = name => {
        const el = document.createElement('div'); el.className = 'cell'; el.style.width = width + 'px';
        el.innerHTML = '<h3>' + name + '</h3>'; rowEl.append(el); return el;
      };
      const paragraph = (holder, attributes) => {
        const box = document.createElement('div'); box.className = 'md-render'; box.style.width = width + 'px';
        const p = document.createElement('p'); p.className = 'text'; p.lang = sample.lang; p.dir = sample.dir || 'ltr';
        p.style.fontFamily = sample.font; p.textContent = sample.text;
        for (const [name, value] of Object.entries(attributes)) p.setAttribute(name, value);
        box.append(p); holder.append(box); return {box, p};
      };
      const frame = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
      await document.fonts.ready;
      const rapier = paragraph(cell('Rapier Justifier'), {'data-md-align': 'justify', 'data-md-hyphens': 'auto'});
      const set = async (target = rapier) => {
        let spent = 0;
        for (let pass = 0; pass < 40; pass++) {
          const t = performance.now(); typography.apply(target.box, {all: true}); spent += performance.now() - t;
          await frame();
          if ((target.p.hasAttribute('data-rapier-typography-fit') || target.p.dir === 'rtl') && pass > 1) break;
        }
        return spent;
      };
      let t0;
      const rapierMs = await set();
      rapier.box.style.width = (width - 37) + 'px';
      const rapierResizeMs = await set();
      rapier.box.style.width = width + 'px';
      await set();
      const warmHolder = document.createElement('div'); document.body.append(warmHolder);
      const warm = paragraph(warmHolder, {'data-md-align': 'justify', 'data-md-hyphens': 'auto'});
      const rapierWarmMs = await set(warm);
      warm.box.style.width = (width - 37) + 'px';
      const rapierWarmResizeMs = await set(warm);
      warmHolder.remove();
      const native = paragraph(cell('Browser text-align: justify'), {});
      native.p.style.textAlign = 'justify'; native.p.style.hyphens = 'auto';
      const fjCell = cell('fast-justify');
      const box = document.createElement('div'); box.className = 'md-render'; box.style.width = width + 'px';
      const fjP = document.createElement('div'); fjP.className = 'text'; fjP.lang = sample.lang; fjP.style.fontFamily = sample.font;
      box.append(fjP); fjCell.append(box);
      const canvas = new OffscreenCanvas(1, 1).getContext('2d'); canvas.font = font; canvas.fontVariantLigatures = 'none';
      const measure = text => canvas.measureText(text).width;
      let fjMs = null, fjWarmMs = null, fjDrawMs = null, fjResizeMs = null, fjError = null, fjLines = 0;
      try {
        t0 = performance.now();
        let prepared = fj.prepare(sample.text, measure);
        if (sample.lang === 'en') prepared = fj.addHyphenation(prepared, fjEnglish.hyphenate, measure);
        const layout = fj.breakLines(prepared, width, globalThis.FJ_OPTIONS || {});
        fjMs = performance.now() - t0;
        t0 = performance.now(); fj.breakLines(prepared, width - 37, globalThis.FJ_OPTIONS || {}); fjResizeMs = performance.now() - t0;
        t0 = performance.now();
        let again = fj.prepare(sample.text, measure);
        if (sample.lang === 'en') again = fj.addHyphenation(again, fjEnglish.hyphenate, measure);
        fj.breakLines(again, width, globalThis.FJ_OPTIONS || {});
        fjWarmMs = performance.now() - t0;
        fjLines = layout.lines.length;
        t0 = performance.now();
        for (const line of layout.lines) {
          const el = document.createElement('span'); el.className = 'fj-line';
          el.textContent = fj.getLineText(prepared, line);
          el.style.wordSpacing = line.wordSpacing + 'px'; el.style.letterSpacing = line.letterSpacing + 'px';
          el.style.marginLeft = -line.startHang + 'px';
          if (line === layout.lines.at(-1)) { el.style.wordSpacing = '0px'; el.style.letterSpacing = '0px'; }
          fjP.append(el);
        }
        fjP.getBoundingClientRect(); fjDrawMs = performance.now() - t0;
      } catch (error) { fjError = String(error?.message || error); }
      await frame();
      const space = measure(' ');
      const words = element => {
        const found = [], walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT), range = document.createRange();
        while (walker.nextNode()) {
          const node = walker.currentNode;
          for (const match of node.data.matchAll(/\S+/g)) {
            for (let i = 0; i < match[0].length; i++) {
              range.setStart(node, match.index + i); range.setEnd(node, match.index + i + 1);
              for (const rect of range.getClientRects()) if (rect.width > 0) found.push({left: rect.left, right: rect.right, top: Math.round(rect.top), ch: match[0][i], word: found.wordCount});
            }
            found.wordCount = (found.wordCount || 0) + 1;
          }
        }
        const lines = new Map();
        for (const c of found) { if (!lines.has(c.top)) lines.set(c.top, []); lines.get(c.top).push(c); }
        return [...lines.entries()].sort((a, b) => a[0] - b[0]).map(([top, chars]) => {
          chars.sort((a, b) => a.left - b.left);
          const pieces = [];
          for (const c of chars) {
            const last = pieces.at(-1);
            if (last && last.word === c.word && c.left - last.right < space * .5) { last.right = c.right; last.text += c.ch; }
            else pieces.push({left: c.left, right: c.right, word: c.word, text: c.ch});
          }
          return {top, pieces};
        });
      };
      const stats = (element, hyphenOf) => {
        const lines = words(element), body = lines.slice(0, -1), ratios = [], spreads = [], gapsByLine = [];
        for (const line of body) {
          const gaps = [];
          for (let i = 1; i < line.pieces.length; i++) gaps.push({left: line.pieces[i - 1].right, right: line.pieces[i].left, ratio: (line.pieces[i].left - line.pieces[i - 1].right) / space});
          gapsByLine.push(gaps);
          if (gaps.length) { for (const g of gaps) ratios.push(g.ratio); spreads.push(Math.max(...gaps.map(g => g.ratio)) - Math.min(...gaps.map(g => g.ratio))); }
        }
        let rivers = 0;
        const seen = new Set();
        for (let l = 0; l < gapsByLine.length; l++) for (const g of gapsByLine[l]) {
          if (seen.has(g)) continue;
          let chain = 1, current = g;
          for (let m = l + 1; m < gapsByLine.length; m++) {
            const below = gapsByLine[m].find(h => Math.min(current.right, h.right) - Math.max(current.left, h.left) >= space * .5);
            if (!below) break;
            seen.add(below); current = below; chain++;
          }
          if (chain >= 3) rivers++;
        }
        const margin = element.getBoundingClientRect().right;
        const flush = body.filter(line => !/[\p{P}\p{S}]$/u.test(line.pieces.at(-1).text));
        const edge = flush.length ? Math.max(...flush.map(line => Math.abs(margin - line.pieces.at(-1).right))) : 0;
        const mean = ratios.reduce((a, b) => a + b, 0) / (ratios.length || 1);
        const sd = Math.sqrt(ratios.reduce((a, b) => a + (b - mean) ** 2, 0) / (ratios.length || 1));
        const round = value => Math.round(value * 1000) / 1000;
        return {lines: lines.length, gaps: ratios.length, mean: round(mean), sd: round(sd), min: round(Math.min(...ratios)), max: round(Math.max(...ratios)),
          worstLineSpread: round(Math.max(0, ...spreads)), meanLineSpread: round(spreads.reduce((a, b) => a + b, 0) / (spreads.length || 1)), rivers,
          hyphens: hyphenOf(lines), edge: round(edge)};
      };
      const endsHyphen = lines => lines.slice(0, -1).filter(line => /[-‐]$/.test(line.pieces.at(-1)?.text || '')).length;
      const rapierHyphens = () => rapier.p.querySelectorAll('[data-rapier-typography-break]').length
        ? [...rapier.p.querySelectorAll('[data-rapier-typography-break]')].filter(el => getComputedStyle(el, '::after').content.includes('-') || el.dataset.rapierTypographyBreak === 'hyphen').length : endsHyphen(words(rapier.p));
      const nativeHyphens = () => null;
      const perK = ms => ms === null ? null : Math.round(ms / sample.text.split(/\s+/).length * 1000 * 100) / 100;
      return {sample: sample.id, lang: sample.lang, width, words: sample.text.split(/\s+/).length,
        lineGaps: {rapier: words(rapier.p).map(line => line.pieces.slice(1).map((piece, i) => Math.round((piece.left - line.pieces[i].right) / space * 100) / 100)),
          fastJustify: fjError ? null : words(fjP).map(line => line.pieces.slice(1).map((piece, i) => Math.round((piece.left - line.pieces[i].right) / space * 100) / 100))},
        rapier: {...stats(rapier.p, () => rapierHyphens()), ms: Math.round(rapierMs * 100) / 100, msPer1k: perK(rapierMs), resizeMs: Math.round(rapierResizeMs * 100) / 100,
          warmMs: Math.round(rapierWarmMs * 100) / 100, warmPer1k: perK(rapierWarmMs), warmResizeMs: Math.round(rapierWarmResizeMs * 100) / 100, set: rapier.p.hasAttribute('data-rapier-typography-fit')},
        browser: stats(native.p, nativeHyphens),
        fastJustify: fjError ? {error: fjError} : {...stats(fjP, endsHyphen), ms: Math.round(fjMs * 100) / 100, msPer1k: perK(fjMs), resizeMs: Math.round(fjResizeMs * 100) / 100,
          warmMs: Math.round(fjWarmMs * 100) / 100, warmPer1k: perK(fjWarmMs),
          drawMs: Math.round(fjDrawMs * 100) / 100, layoutLines: fjLines}};
    }, {sample, width, size});
    if (out) await tab.screenshot({path: join(out, `${sample.id}-${width}.png`), fullPage: true});
    results.push(row);
  }
} finally {
  await browser.close();
  server.close();
}
if (out) await writeFile(join(out, 'results.json'), JSON.stringify(results, null, 1) + '\n');
return results;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const option = name => { const at = process.argv.indexOf(name); return at < 0 ? null : process.argv[at + 1]; };
  if (!option('--fast-justify')) throw new Error('usage: node tools/justify-compare.mjs --fast-justify <package folder> --out <folder> [--widths 640,340] [--size 18] [--fj-options <json>]');
  const results = await compareJustify({fastJustify: resolve(option('--fast-justify')), out: resolve(option('--out') || '/tmp/justify-compare'),
    widths: (option('--widths') || '640,340').split(',').map(Number), size: Number(option('--size') || 18), fjOptions: option('--fj-options') && JSON.parse(option('--fj-options'))});
  for (const row of results) console.log(JSON.stringify({...row, lineGaps: undefined}));
}

#!/usr/bin/env node
import {createHash} from 'node:crypto';
import {existsSync, readFileSync, writeFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

export const FIGURES_FILE = join(dirname(fileURLToPath(import.meta.url)), '../images/jxl/v7/size-figures.json');

const percent = (jxl, webp) => Math.floor(100 * (webp - jxl) / webp);
const clean = value => Number(value.toFixed(9));
const middle = values => { const sorted = [...values].sort((a, b) => a - b), mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2; };
const median = values => { const sorted = [...values].sort((a, b) => a - b), mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : Math.floor((sorted[mid - 1] + sorted[mid]) / 2); };

export function webpFigures(receipt, exceptions = [], sameBytesRows = null) {
  if (sameBytesRows) {
    const byId = new Map(sameBytesRows.map(entry => [entry.id, entry]));
    receipt = {...receipt, pages: receipt.pages.map(row => {
      const entry = row.quality === 0.92 && byId.get(row.id);
      if (!entry || !('sameBytes' in entry)) return row;
      return {...row, sameBytes: entry.sameBytes, ...(typeof entry.why === 'string' && {sameBytesWhy: entry.why}), ...(entry.jxlSha256 && {jxlSha256: entry.jxlSha256})};
    })};
  }
  const isException = row => exceptions.some(item => item.id === row.id && item.quality === row.quality);
  const excused = row => isException(row) && row.ok !== true && Array.isArray(row.why) && row.why.length > 0 && row.why.every(why => why === 'not smaller than WebP');
  void excused;
  if (receipt?.check !== 'jxl-webp-size' || receipt.complete !== true || !Array.isArray(receipt.pages))
    throw new Error('jxl-webp-figures: the receipt is not a complete jxl-webp-size receipt');
  if (exceptions.some(item => typeof item.words !== 'string' || !item.words.includes('{pct}')))
    throw new Error('jxl-webp-figures: every exception carries its public words with {pct}');
  const all = receipt.pages.filter(row => row.comparator !== 'none'), rows = all.filter(row => !isException(row));
  const figures = {CASES: String(new Set(receipt.pages.map(row => row.id)).size)};
  for (const [quality, key] of [[0.92, '092'], [0.8, '08']]) {
    const savings = rows.filter(row => row.quality === quality && (quality !== 0.8 || row.pageKind === 'photo')).map(row => percent(row.jxlBytes, row.webpBytes));
    if (quality === 0.8 && !savings.length) continue;
    if (!savings.length) throw new Error('jxl-webp-figures: no figures at ' + quality);
    if (savings.some(saving => !(saving >= 0))) continue;
    const low = Math.min(...savings), high = Math.max(...savings);
    Object.assign(figures, {['MEDIAN_' + key]: median(savings) + '%', ['RANGE_' + key]: low === high ? low + '%' : low + '–' + high + '%'});
  }
  const compared92 = all.filter(row => row.quality === 0.92);
  Object.assign(figures, {CASES_092: String(compared92.length), UNDER_092: String(compared92.filter(row => row.jxlBytes < row.webpBytes).length)});
  const artifact = row => {
    const same = row.sameBytes;
    if (!same || !['jxlBytes', 's2Jxl', 's2Webp', 'cvvdpJxl', 'cvvdpWebp'].every(key => Number.isFinite(same[key])) || !(same.jxlBytes <= row.webpBytes)) return null;
    const identical = typeof same.sha256 === 'string' && same.sha256 === row.jxlSha256;
    const text = same.text ?? (identical ? row.text : undefined), timeRatio = same.timeRatio ?? (identical ? row.timeRatio : undefined);
    return text ? {...same, text, timeRatio} : null;
  };
  const files = compared92.map(row => row.sameBytes === null && typeof row.sameBytesWhy === 'string' ? {lost: true} : artifact(row));
  if (compared92.length && files.every(Boolean)) {
    const exact = file => file.text.changed === 0 && file.text.stable === true && file.text.sameCapture === true;
    const coded = files.filter(file => !file.lost);
    const better = coded.filter(file => exact(file) && file.s2Jxl > file.s2Webp && file.cvvdpJxl > file.cvvdpWebp);
    Object.assign(figures, {SAME_BYTES_CASES: String(files.length), SAME_BYTES_BETTER: String(better.length)});
    if (better.length) Object.assign(figures, {
      SAME_BYTES_S2_GAIN: String(Math.floor(clean(middle(better.map(file => file.s2Jxl - file.s2Webp))))),
      SAME_BYTES_CVVDP_GAIN: (Math.floor(clean(100 * middle(better.map(file => file.cvvdpJxl - file.cvvdpWebp)))) / 100).toFixed(2)});
    if (coded.length && coded.every(file => Number.isFinite(file.timeRatio) && file.timeRatio > 0))
      figures.TIME_RATIO = (Math.ceil(clean(100 * middle(coded.map(file => file.timeRatio)))) / 100).toFixed(2);
  }
  const named = exceptions.map(item => {
    const row = receipt.pages.find(row => row.id === item.id && row.quality === item.quality);
    if (!row || !(row.jxlBytes >= row.webpBytes)) throw new Error('jxl-webp-figures: exception ' + item.id + ' at ' + item.quality + ' is not a row over WebP in the receipt');
    return '- ' + item.words.replaceAll('{pct}', (Math.ceil(1000 * (row.jxlBytes - row.webpBytes) / row.webpBytes) / 10).toFixed(1) + '%');
  });
  if (named.length) figures.EXCEPTIONS = named.join('\n');
  if (receipt.pages.some(row => row.comparator === 'none') && receipt.pages.filter(row => row.comparator === 'none').every(row => row.ok === true)) figures.TALL = '';
  return figures;
}

export const COMPARISON_FILE = join(dirname(fileURLToPath(import.meta.url)), '../images/jxl/v7/webp-comparison.md');
export function comparisonRecord(receipt, sameBytesRows = null) {
  const same = new Map((sameBytesRows || []).map(entry => [entry.id, entry.sameBytes]));
  const cell = value => value === undefined || value === null ? '' : String(value);
  const s2 = value => Number.isFinite(value) ? value.toFixed(1) : '', jod = value => Number.isFinite(value) ? value.toFixed(2) : '';
  const text = row => row.text?.stable !== true ? 'unproven (page moved)' : row.text.changed === 0 ? 'exact' : row.text.changed + ' glyph px changed';
  const lines = ['# rapier-jxl ' + receipt.version + ' and WebP, page by page', '',
    'Generated from the release receipt for the published tarball (sha256 ' + receipt.tarball?.sha256 + '). Each page is captured once and',
    'saved both ways: `canvas.toBlob(\'image/webp\', q)` and rapier-jxl at `fidelity: {quality: 100q}`. SSIMULACRA 2 and CVVDP score each',
    'file against the capture; higher is better. "At WebP\'s bytes" is rapier-jxl coded to at most the WebP\'s size.', '',
    '| Page | q | rapier-jxl bytes | WebP bytes | SSIMULACRA 2 rapier-jxl / WebP | At WebP\'s bytes: SSIMULACRA 2 / CVVDP, rapier-jxl vs WebP | Text |',
    '|---|---|---|---|---|---|---|'];
  for (const row of [...receipt.pages].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : b.quality - a.quality)) {
    const at = row.quality === 0.92 ? same.get(row.id) : undefined;
    const atCell = at ? s2(at.s2Jxl) + ' vs ' + s2(at.s2Webp) + ' / ' + jod(at.cvvdpJxl) + ' vs ' + jod(at.cvvdpWebp) : at === null ? 'WebP\'s bytes not reached' : '';
    lines.push('| ' + [row.id, row.quality, cell(row.jxlBytes), row.comparator === 'none' ? 'none (over 16,383 px)' : cell(row.webpBytes),
      row.comparator === 'none' ? '' : s2(row.s2Jxl) + ' / ' + s2(row.s2Webp), atCell, text(row)].join(' | ') + ' |');
  }
  return lines.join('\n') + '\n';
}

export function figuresFile(path) {
  const bytes = readFileSync(path), receipt = JSON.parse(bytes);
  const exceptionsPath = path.replace(/-webp-size\.json$/, '-exceptions.json');
  const exceptionBytes = exceptionsPath !== path && existsSync(exceptionsPath) ? readFileSync(exceptionsPath) : null;
  const sameBytesPath = path.replace(/-webp-size\.json$/, '-samebytes.json');
  const sameBytes = sameBytesPath !== path && existsSync(sameBytesPath) ? readFileSync(sameBytesPath) : null;
  return {receipt: {version: receipt.version, sha256: createHash('sha256').update(bytes).digest('hex'), tarball: receipt.tarball.sha256,
    ...(exceptionBytes && {exceptions: createHash('sha256').update(exceptionBytes).digest('hex')}),
    ...(sameBytes && {sameBytes: createHash('sha256').update(sameBytes).digest('hex')})},
    figures: webpFigures(receipt, exceptionBytes ? JSON.parse(exceptionBytes) : [], sameBytes ? JSON.parse(sameBytes) : null)};
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [path, flag] = process.argv.slice(2);
  if (!path) { console.error('usage: jxl-webp-figures.mjs <receipt.json> [--check]'); process.exit(2); }
  const want = JSON.stringify(figuresFile(path), null, 1) + '\n';
  const sameBytesPath = path.replace(/-webp-size\.json$/, '-samebytes.json');
  const record = comparisonRecord(JSON.parse(readFileSync(path, 'utf8')), sameBytesPath !== path && existsSync(sameBytesPath) ? JSON.parse(readFileSync(sameBytesPath, 'utf8')) : null);
  if (flag === '--check') {
    let have = '';
    try { have = readFileSync(FIGURES_FILE, 'utf8'); } catch {}
    if (have !== want) { console.error('jxl-webp-figures: ' + FIGURES_FILE + ' does not hold this receipt\'s figures; run without --check'); process.exit(1); }
    let haveRecord = '';
    try { haveRecord = readFileSync(COMPARISON_FILE, 'utf8'); } catch {}
    if (haveRecord !== record) { console.error('jxl-webp-figures: ' + COMPARISON_FILE + ' is not this receipt\'s comparison; run without --check'); process.exit(1); }
    console.log('jxl-webp-figures: the figures are this receipt\'s');
  } else { writeFileSync(FIGURES_FILE, want); writeFileSync(COMPARISON_FILE, record); console.log(want.trim()); }
}

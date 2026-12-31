// SPDX-License-Identifier: AGPL-3.0-only
import {exportFontCss, requireDocumentFonts, fontRequests, waitForFonts, waitForFontRequests, fontSource} from '../kit/export-fonts.mjs';
import {documentFontUsage, readFontAssets} from '../spec/document-fonts.mjs';
import {HOUSE_FONTS, FONT_CUTS, facesFor, faceLetters, fontUnavailable} from '../draw/house.mjs';
import {exportFontFile as readFontFile} from '../draw/font-file.mjs';
import {materializeDocumentFonts, materializeComparisonFonts} from './document-fonts.mjs';
import {importFonts, printFont, fontSession, fontFaceFamily, fontDataURL} from '../draw/font.mjs';
import {unpackFonts} from '../draw/font-format.mjs';
import {fontKind, houseFontName, isSansFamily, isMonoFamily, SANS_FAMILY, MONO_FAMILY} from '../spec/md-marks.mjs';
import {fontCids, maskFontGlyphs, subsetSfnt, mergeSfnt} from '../draw/font-subset.mjs';
import {collectPdfGlyphs} from '../kit/pdf-glyphs.mjs';

export {exportFontCss, requireDocumentFonts, fontRequests, waitForFonts, waitForFontRequests, materializeDocumentFonts, materializeComparisonFonts};

const carriedFamilies = (source, parser) => new Set(readFontAssets(source, parser).assets.map(asset => asset.family.toLowerCase()));

const CARLITO = [['400', 'normal', 'Regular-0f249cce'], ['700', 'normal', 'Bold-99d35df5'], ['400', 'italic', 'Italic-1eba45ba'], ['700', 'italic', 'BoldItalic-d55064af']]
  .map(([weight, style, name]) => ({weight, style, path: 'shell/fonts/carlito/' + name + '.woff2'}));
const onDevice = async family => {
  try { await new FontFace('rapier-on-device', 'local("' + family.replace(/[\\"]/g, '\\$&') + '")').load(); return true; }
  catch (_) { return false; }
};

async function standInCss(usage, own, {subset, read, print, factory, kept}) {
  const rules = [];
  for (const [family, text] of usage) {
    const kind = fontKind(family), serif = kind === 'serif' && kept('Geist Serif');
    if (own.has(family.toLowerCase()) || isSansFamily(family) || isMonoFamily(family) || houseFontName(family) || kind === 'serif' && !serif || print && await onDevice(family)) continue;
    const carried = async () => (await factory()).filter(face => face.family === (kind === 'mono' ? MONO_FAMILY : SANS_FAMILY)).map(face => ({weight: face.weight === 400 ? 400 : 700, style: 'normal', bytes: face.read()}));
    const faces = serif ? [{weight: 400, style: 'normal', bytes: Uint8Array.from(atob(serif.data), letter => letter.charCodeAt(0))}] : !/^(?:calibri|carlito)$/i.test(family) ? await carried()
      : await Promise.all(CARLITO.map(async face => ({...face, bytes: await read(face.path)}))).then(all => all.every(face => face.bytes) ? all : carried(), carried);
    const name = '"' + family.replace(/[\\"]/g, '\\$&') + '"';
    for (const {weight, style, bytes} of faces) {
      const used = await subset(bytes, text + text.toUpperCase());
      if (!used || used === bytes && !print) continue;
      rules.push('@font-face{font-family:' + name + ';font-style:' + style + ';font-weight:' + weight + ';src:' + (print ? '' : 'local(' + name + '),') + fontSource(used) + '}');
    }
  }
  return rules.join('');
}

export async function houseFontCss(source, {parser, subset, read = readFontFile, print = false, factory = async () => [], kept = () => null} = {}) {
  const usage = documentFontUsage(source, parser, undefined, {house: true}), own = carriedFamilies(source, parser), rules = [];
  for (const font of HOUSE_FONTS.filter(font => !font.declared)) {
    const text = [...usage].filter(([family]) => family.toLowerCase() === font.name.toLowerCase()).map(row => row[1]).join('');
    if (!text || own.has(font.name.toLowerCase())) continue;
    for (const face of facesFor(font, text)) {
      const bytes = await read(face.path), used = bytes && await subset(bytes, text + text.toUpperCase());
      if (!used) continue;
      if (used === bytes && !print) throw fontUnavailable();
      const data = fontSource(used);
      rules.push("@font-face{font-family:'" + font.name + "';font-style:normal;font-weight:" + face.weight + ';src:' + data + (face.range ? ';unicode-range:' + face.range : '') + '}');
    }
  }
  return rules.join('') + await standInCss(usage, own, {subset, read, print, factory, kept});
}
export {maskFontGlyphs as maskPdfFont, subsetSfnt, collectPdfGlyphs};

export async function houseWordFonts(source, {parser, subset, read = readFontFile} = {}) {
  const usage = documentFontUsage(source, parser, undefined, {house: true}), own = carriedFamilies(source, parser), faces = [];
  for (const font of HOUSE_FONTS.filter(font => !font.declared)) {
    const text = [...usage].filter(([family]) => family.toLowerCase() === font.name.toLowerCase()).map(row => row[1]).join('');
    if (!text || own.has(font.name.toLowerCase())) continue;
    const words = text + text.toUpperCase(), ranged = !!font.faces[0].range, parts = [];
    for (const [index, face] of facesFor(font, words).entries()) {
      const bytes = await read(face.path), used = bytes && await subset(bytes, words);
      if (!used) continue;
      const sfnt = (await unpackFonts(used))[0];
      if (ranged) parts.push(sfnt);
      else faces.push({family: font.name, weight: index ? 700 : 400, bytes: sfnt});
    }
    if (parts.length) faces.push({family: font.name, weight: 400, bytes: parts.reduce((one, other) => mergeSfnt(one, other, words))});
  }
  return faces;
}

async function readCuts(text, read, wanted = () => true) {
  const left = {}, needed = FONT_CUTS.toReversed().filter(cut => {
    const key = cut.family + cut.style, rest = left[key] ??= new Set(text), has = wanted(cut) ? faceLetters(cut, [...rest].join('')) : [];
    for (const letter of has) rest.delete(letter);
    return has.length;
  }).reverse();
  const cuts = await Promise.all(needed.map(async cut => ({...cut, bytes: await read(cut.path).catch(error => { if (cut.style === 'italic') return null; throw error; })})));
  return cuts.filter(cut => cut.bytes);
}

export const leaning = root => ({'Rapier Sans': !!root.querySelector('em,i,cite,dfn,var,address,[style*="italic"],[style*="oblique"]'), 'Gothic Web Mono': !!root.querySelector('pre')});

const pinned = (family, weight) => ({wght: weight, ...(family === 'Rapier Sans' ? {opsz: 14} : {})});
export async function cutFontCss(text, factoryFonts, {subset, read = readFontFile, leans = {}} = {}) {
  const words = [...new Set(text + text.toUpperCase())].join(''), rules = [];
  for (const cut of await readCuts(words, read, cut => factoryFonts.some(font => font.family === cut.family) && (cut.style === 'normal' || leans[cut.family]))) for (const font of factoryFonts.filter(font => font.family === cut.family)) {
    const bytes = await subset(cut.bytes, words, {coordinates: pinned(cut.family, font.weight)});
    if (bytes) rules.push("@font-face{font-family:'" + cut.family + "';font-style:" + cut.style + ';font-weight:' + font.weight + ';src:' + fontSource(bytes) + ';unicode-range:' + cut.range + '}');
  }
  return rules.join('');
}

const PAGE_LETTERS = Array.from({length: 0x2c00}, (_, code) => String.fromCodePoint(code)).join('');

export async function cutWordFonts(source, factoryFonts, {subset, read = readFontFile} = {}) {
  const words = [...new Set(source + source.toUpperCase())].join(''), code = /^\s*(?:```|~~~)/m.test(source);
  const leans = {'Rapier Sans': /(?<![*\w])\*(?![*\s])|(?<![_\w])_(?![_\s])|\*\*\*|<(?:em|i|cite|dfn|var|address)\b|italic|oblique/i.test(source), 'Gothic Web Mono': code};
  const cuts = await readCuts(words, read, cut => cut.style === 'normal' || leans[cut.family]), faces = [];
  for (const family of new Set(cuts.map(cut => cut.family))) {
    const made = [];
    for (const style of ['normal', 'italic']) for (const font of factoryFonts.filter(font => font.family === family)) {
      const parts = style === 'normal' ? [font.read()] : [];
      for (const cut of cuts.filter(cut => cut.family === family && cut.style === style)) {
        const part = await subset(cut.bytes, words, {format: 'sfnt', coordinates: pinned(family, font.weight)});
        if (part) parts.push(part);
      }
      if (parts.length) made.push({family, style, weight: font.weight === 400 ? 400 : 700, own: true, bytes: parts.reduce((one, other) => mergeSfnt(one, other, style === 'normal' ? PAGE_LETTERS + words : words))});
    }
    faces.push(...made);
  }
  return faces;
}

const diagramFontSessions = new WeakMap();
export async function embedDiagramFonts(svg, factoryFonts, work = null) {
  let session = typeof factoryFonts === 'object' && factoryFonts ? diagramFontSessions.get(factoryFonts) : null;
  if (!session) {
    session = fontSession();
    if (typeof factoryFonts === 'object' && factoryFonts) diagramFontSessions.set(factoryFonts, session);
  }
  const runs = new Map();
  for (const node of svg.querySelectorAll('text,tspan')) {
    const family = node.style.fontFamily.split(',')[0].replace(/["']/g, '').trim();
    const weight = Number(node.style.fontWeight) || 400;
    const face = factoryFonts.filter(font => font.family === family)
      .sort((a, b) => Math.abs(a.weight - weight) - Math.abs(b.weight - weight))[0];
    if (!face) continue;
    if (!runs.has(face)) runs.set(face, []);
    runs.get(face).push(node);
  }
  for (const [face, nodes] of runs) {
    if (work?.yield) await work.yield();
    const loaded = await session.read({url: 'data:font/ttf;base64,' + face.data});
    if (work?.yield) await work.yield();
    const font = await session.subset(loaded, nodes.map(node => node.textContent).join('\n'));
    if (work?.yield) await work.yield();
    const family = fontFaceFamily(font), style = svg.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'style');
    style.setAttribute('data-rapier-font', font.id);
    style.textContent = '@font-face{font-family:' + family + ';src:url(' + fontDataURL(font) + ')}';
    svg.insertBefore(style, svg.firstChild);
    for (const node of nodes) node.style.fontFamily = family;
  }
}

export async function validateFont(bytes, {family = 'document-font', format = 'font'} = {}) {
  const result = await importFonts([{name: family + '.' + format, bytes}]);
  return result.refused.length === 0 && result.fonts.length === 1;
}

export async function preparePdfFont(bytes, text, style = {}, face = {}, {subset, work = null} = {}) {
  const runPrint = async (input, targetFace = {}) => {
    if (!work || typeof globalThis._rapierExportWorkerCall !== 'function') return printFont(input, text, targetFace);
    let raw = input instanceof Uint8Array ? input : new Uint8Array(input);
    const isWoff2 = raw.length >= 4 && raw[0] === 0x77 && raw[1] === 0x4f && raw[2] === 0x46 && raw[3] === 0x32;
    if (isWoff2) {
      const unpacked = await unpackFonts(raw);
      if (unpacked.length !== 1) return printFont(raw, text, targetFace);
      raw = unpacked[0];
    } else {
      raw = raw.slice();
    }
    const transfer = raw.byteOffset === 0 && raw.byteLength === raw.buffer.byteLength ? [raw.buffer] : [];
    const safeFace = {postscriptName: targetFace?.postscriptName, fullName: targetFace?.fullName};
    return globalThis._rapierExportWorkerCall('pdf-font', {bytes: raw, text, face: safeFace}, transfer, work);
  };
  let font = await runPrint(bytes, face);
  if (font.axes.length) {
    const named = String(face.weight || '').replace('normal', '400').replace('bold', '700').match(/\d+/g)?.map(Number) || [1, 1000], low = named[0], high = named.at(-1), weight = Math.max(low, Math.min(high, Number(style.fontWeight) || 400));
    const coordinates = Object.fromEntries(font.axes.map(axis => [axis.tag, Math.max(axis.min, Math.min(axis.max,
      axis.tag === 'wght' ? weight :
      axis.tag === 'opsz' && style.fontOpticalSizing !== 'none' ? parseFloat(style.fontSize) * .75 || axis.default : axis.default))]));
    const nextBytes = await subset?.(font.bytes, text, {format: 'sfnt', coordinates});
    if (nextBytes) {
      font = await runPrint(nextBytes);
      if (!font || font.axes.length) return null;
    } else if (Object.entries(coordinates).some(([tag, value]) => value !== font.axes.find(axis => axis.tag === tag).default)) return null;
  }
  return {bytes: font.bytes, cids: font.cids !== undefined && font.cids !== null ? font.cids : fontCids(font.bytes), postscriptName: font.postscriptName, subset: font.subset};
}

export async function systemPdfFonts() {
  if (!globalThis.queryLocalFonts || !globalThis.navigator?.permissions) return [];
  try {
    if ((await navigator.permissions.query({name: 'local-fonts'})).state !== 'granted') return [];
    return (await queryLocalFonts()).map(face => ({family: face.family, style: face.style, fullName: face.fullName, postscriptName: face.postscriptName,
      system: true, read: async () => await (await face.blob()).bytes()}));
  } catch (_) {return [];}
}

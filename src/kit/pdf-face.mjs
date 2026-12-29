// SPDX-License-Identifier: AGPL-3.0-only
import {fontTables, writeSfnt, fontCharacterMap} from '../draw/font-format.mjs';

export class PdfFace {
  constructor(bytes, name) {
    this.name = name;
    const {flavor, tables} = fontTables(bytes);
    this.flavor = flavor; this.tables = tables;
    const view = tag => new DataView(tables.get(tag).buffer, tables.get(tag).byteOffset, tables.get(tag).byteLength);
    const head = view('head'), hhea = view('hhea'), maxp = view('maxp'), os2 = tables.has('OS/2') ? view('OS/2') : null;
    this.units = head.getUint16(18);
    this.bbox = [head.getInt16(36), head.getInt16(38), head.getInt16(40), head.getInt16(42)];
    this.longLoca = head.getInt16(50) === 1;
    this.ascent = hhea.getInt16(4); this.descent = hhea.getInt16(6);
    this.capHeight = os2 && os2.byteLength >= 90 ? os2.getInt16(88) : Math.round(this.ascent * 0.7);
    this.glyphCount = maxp.getUint16(4);
    const metrics = hhea.getUint16(34), hmtx = view('hmtx');
    this.advances = new Uint16Array(this.glyphCount);
    for (let g = 0; g < this.glyphCount; g++) this.advances[g] = hmtx.getUint16(4 * Math.min(g, metrics - 1));
    this.cmap = fontCharacterMap(tables.get('cmap'), this.glyphCount);
    this.used = new Map();
    this.missing = new Map();
    this.glyphCache = new Map();
  }
  fallbackAdvance() { return this.advances[0] || Math.round(this.units * 0.5); }
  glyph(code) {
    let id = this.glyphCache.get(code);
    if (id === undefined) { id = this.cmap.glyph(code) || 0; this.glyphCache.set(code, id); }
    return id;
  }
  shape(text, size, record = false) {
    const glyphs = []; let width = 0;
    for (const char of text) {
      const code = char.codePointAt(0);
      let id = this.glyph(code);
      if (!id) {
        width += this.fallbackAdvance() * size / this.units;
        if (record) {
          id = this.missing.get(char);
          if (id === undefined) { id = this.glyphCount + this.missing.size; this.missing.set(char, id); this.used.set(id, char); }
        }
        glyphs.push(id || 0);
        continue;
      }
      glyphs.push(id); width += this.advances[id] * size / this.units;
      if (record && !this.used.has(id)) this.used.set(id, char);
    }
    return {glyphs, width};
  }
  anchor(base, mark) {
    this.anchors ||= readAnchors(this.tables.get('GPOS'));
    for (const {marks, bases} of this.anchors) {
      const on = marks.get(mark), at = on && bases.get(base)?.[on.kind];
      if (at) return [at[0] - on.at[0], at[1] - on.at[1]];
    }
    return null;
  }
  box(cluster) {
    let id = this.missing.get(cluster);
    if (id === undefined) { id = this.glyphCount + this.missing.size; this.missing.set(cluster, id); this.used.set(id, cluster); }
    return id;
  }
  width(text, size) { let width = 0; for (const char of text) { const id = this.glyph(char.codePointAt(0)); width += (id ? this.advances[id] : this.fallbackAdvance()) * size / this.units; } return width; }
  subset() {
    const glyf = this.tables.get('glyf'), loca = this.tables.get('loca');
    const lv = new DataView(loca.buffer, loca.byteOffset, loca.byteLength), gv = new DataView(glyf.buffer, glyf.byteOffset, glyf.byteLength);
    const offset = g => this.longLoca ? lv.getUint32(g * 4) : lv.getUint16(g * 2) * 2;
    const keep = new Set([0, ...[...this.used.keys()].filter(g => g < this.glyphCount)]), queue = [...keep];
    while (queue.length) {
      const g = queue.pop(), start = offset(g), end = offset(g + 1);
      if (end - start < 10 || gv.getInt16(start) >= 0) continue;
      let at = start + 10;
      for (;;) {
        const flags = gv.getUint16(at), component = gv.getUint16(at + 2);
        if (!keep.has(component)) { keep.add(component); queue.push(component); }
        at += 4 + (flags & 1 ? 4 : 2) + (flags & 8 ? 2 : flags & 0x40 ? 4 : flags & 0x80 ? 8 : 0);
        if (!(flags & 0x20)) break;
      }
    }
    const parts = [], newLoca = new DataView(new ArrayBuffer((this.glyphCount + 1) * 4));
    let length = 0;
    for (let g = 0; g < this.glyphCount; g++) {
      newLoca.setUint32(g * 4, length);
      if (keep.has(g)) { const bytes = glyf.subarray(offset(g), offset(g + 1)); parts.push(bytes); length += bytes.length; if (length % 4) { const pad = 4 - length % 4; parts.push(new Uint8Array(pad)); length += pad; } }
    }
    newLoca.setUint32(this.glyphCount * 4, length);
    const newGlyf = new Uint8Array(length); let at = 0;
    for (const part of parts) { newGlyf.set(part, at); at += part.length; }
    const head = this.tables.get('head').slice(); new DataView(head.buffer).setInt16(50, 1);
    const tables = new Map();
    for (const tag of ['cmap', 'cvt ', 'fpgm', 'hhea', 'hmtx', 'maxp', 'name', 'OS/2', 'post', 'prep']) if (this.tables.has(tag)) tables.set(tag, this.tables.get(tag));
    tables.set('head', head); tables.set('loca', new Uint8Array(newLoca.buffer)); tables.set('glyf', newGlyf);
    return writeSfnt(0x00010000, tables);
  }
}

function readAnchors(table) {
  const found = []; if (!table) return found;
  const view = new DataView(table.buffer, table.byteOffset, table.byteLength), u = at => view.getUint16(at), point = at => [view.getInt16(at + 2), view.getInt16(at + 4)];
  const covered = at => {
    const glyphs = [];
    for (let row = 0; row < u(at + 2); row++) if (u(at) === 1) glyphs.push(u(at + 4 + row * 2)); else for (let glyph = u(at + 4 + row * 6); glyph <= u(at + 6 + row * 6); glyph++) glyphs.push(glyph);
    return glyphs;
  };
  const list = u(8);
  for (let n = 0; n < u(list); n++) {
    const lookup = list + u(list + 2 + n * 2);
    for (let k = 0; k < u(lookup + 4); k++) {
      let at = lookup + u(lookup + 6 + k * 2), kind = u(lookup);
      if (kind === 9) { kind = u(at + 2); at += view.getUint32(at + 4); }
      if (kind < 4 || kind > 6) continue;
      const classes = u(at + 6), markRows = at + u(at + 8), baseRows = at + u(at + 10), anchors = (row, from) => Array.from({length: classes}, (_, c) => { const offset = u(row + c * 2); return offset ? point(from + offset) : null; });
      const marks = new Map(covered(at + u(at + 2)).map((glyph, i) => [glyph, {kind: u(markRows + 2 + i * 4), at: point(markRows + u(markRows + 4 + i * 4))}]));
      const bases = new Map(covered(at + u(at + 4)).map((glyph, i) => {
        if (kind !== 5) return [glyph, anchors(baseRows + 2 + i * classes * 2, baseRows)];
        const joined = baseRows + u(baseRows + 2 + i * 2); return [glyph, anchors(joined + 2 + (u(joined) - 1) * classes * 2, joined)];
      }));
      found.push({marks, bases});
    }
  }
  return found;
}

export async function writePdfFace(pdf, face) {
  const program = face.subset(), scale = 1000 / face.units;
  const fontFile = await pdf.stream('/Length1 ' + program.length, program);
  const tag = [...face.name].reduce((hash, char) => (hash * 31 + char.charCodeAt(0)) >>> 0, face.used.size + 7).toString(26).toUpperCase().replace(/[0-9]/g, d => 'ABCDEFGHIJ'[d]).padEnd(6, 'X').slice(0, 6);
  const base = tag + '+' + face.name;
  const descriptor = pdf.add('<</Type/FontDescriptor/FontName/' + base + '/Flags 32/FontBBox[' + face.bbox.map(v => Math.round(v * scale)).join(' ') +
    ']/ItalicAngle 0/Ascent ' + Math.round(face.ascent * scale) + '/Descent ' + Math.round(face.descent * scale) + '/CapHeight ' + Math.round(face.capHeight * scale) + '/StemV 80/FontFile2 ' + fontFile + ' 0 R>>');
  const ids = [...face.used.keys()].sort((a, b) => a - b);
  const widths = ids.map(id => id + '[' + Math.round((id < face.glyphCount ? face.advances[id] : face.fallbackAdvance()) * scale) + ']').join(' ');
  let cidMap = '/Identity';
  if (face.missing.size) {
    const map = new Uint8Array((face.glyphCount + face.missing.size) * 2);
    for (let g = 0; g < face.glyphCount; g++) { map[g * 2] = g >> 8; map[g * 2 + 1] = g & 255; }
    cidMap = ' ' + (await pdf.stream('', map)) + ' 0 R';
  }
  const cid = pdf.add('<</Type/Font/Subtype/CIDFontType2/BaseFont/' + base + '/CIDSystemInfo<</Registry(Adobe)/Ordering(Identity)/Supplement 0>>/FontDescriptor ' + descriptor + ' 0 R/DW 0/W[' + widths + ']/CIDToGIDMap' + cidMap + '>>');
  const hex = value => value.toString(16).padStart(4, '0');
  const utf16 = text => [...text].map(char => { const code = char.codePointAt(0); return code > 0xffff
    ? hex(0xd800 + ((code - 0x10000) >> 10)) + hex(0xdc00 + ((code - 0x10000) & 0x3ff)) : hex(code); }).join('');
  const rows = ids.map(id => '<' + hex(id) + '><' + utf16(face.used.get(id)) + '>');
  const blocks = []; for (let i = 0; i < rows.length; i += 100) blocks.push(rows.slice(i, i + 100).length + ' beginbfchar\n' + rows.slice(i, i + 100).join('\n') + '\nendbfchar');
  const cmap = '/CIDInit/ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo<</Registry(Adobe)/Ordering(UCS)/Supplement 0>>def\n/CMapName/Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<0000><ffff>\nendcodespacerange\n' + blocks.join('\n') + '\nendcmap\nCMapName currentdict/CMap defineresource pop\nend\nend';
  const toUnicode = await pdf.stream('', cmap);
  return pdf.add('<</Type/Font/Subtype/Type0/BaseFont/' + base + '/Encoding/Identity-H/DescendantFonts[' + cid + ' 0 R]/ToUnicode ' + toUnicode + ' 0 R>>');
}

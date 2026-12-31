// SPDX-License-Identifier: MIT
import {deflate} from './render-work.mjs';
export const PDF_SOURCE_DIGEST = '/RapierSourceDigest <' + '0'.repeat(64) + '>';

export async function pdfSourceDigest(bytes, start, end) {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start + 64 > end || end > bytes.length)
    throw new Error('Invalid PDF source digest range.');
  const bound = bytes.slice(0, end);
  bound.fill(48, start, start + 64);
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bound)), byte => byte.toString(16).padStart(2, '0')).join('');
}

export function _rapierPrintWillMetrics(markers) {
	const size = 2, natural = 200, line = 216;
	const longest = markers.reduce((most, marker) => Math.max(most, Array.from(marker).length), 1);
	return { size, advance: Math.max(1, Math.min(natural, Math.floor(line * 1000 / (longest * size)))) };
}

export function _rapierPrintWillFont(markers, advanceOverride) {
	const metrics = _rapierPrintWillMetrics(markers);
	const size = metrics.size;
	const advance = advanceOverride ?? metrics.advance;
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
		else out.push({ start: code, end: code, glyph });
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
	const tables = {
		'OS/2': cat(u16(4), u16(advance), u16(400), u16(5), u16(0), u16(650), u16(600), u16(0), u16(75), u16(650), u16(600), u16(0), u16(350),
			u16(50), u16(300), u16(0), new Array(10).fill(0), u32(0), u32(0), u32(0), u32(0), [78, 79, 78, 69], u16(0x40),
			u16(order.find(code => code < 0xffff) || 0x20), u16(order.filter(code => code < 0xffff).pop() || 0x20), u16(500), u16(-500), u16(0),
			u16(500), u16(500), u32(1), u32(0), u16(500), u16(700), u16(0), u16(32), u16(0)),
		cmap,
		glyf: Array.from({ length: count }, () => outline).flat(),
		head: cat(u32(0x00010000), u32(0x00010000), u32(0), u32(0x5f0f3cf5), u16(1), u16(1000), new Array(16).fill(0), bounds.map(u16),
			u16(0), u16(8), u16(2), u16(1), u16(0)),
		hhea: cat(u32(0x00010000), u16(500), u16(-500), u16(0), u16(advance), u16(0), u16(advance - 10), u16(10), u16(1), u16(0), u16(0), new Array(8).fill(0), u16(0), u16(count)),
		hmtx: Array.from({ length: count }, () => cat(u16(advance), u16(0))).flat(),
		loca: Array.from({ length: count + 1 }, (_, index) => u32(index * outline.length)).flat(),
		maxp: cat(u32(0x00010000), u16(count), u16(3), u16(1), u16(0), u16(0), u16(2), new Array(16).fill(0)),
		name: cat(u16(0), u16(names.length), u16(6 + names.length * 12),
			names.map(([id, text]) => { const at = offset; offset += text.length * 2; return cat(u16(3), u16(1), u16(0x409), u16(id), u16(text.length * 2), u16(at)); }),
			names.map(([, text]) => utf16(text))),
		post: cat(u32(0x00030000), u32(0), u16(-100), u16(50), new Array(20).fill(0)),
	};
	const tags = Object.keys(tables).sort();
	const padded = table => table.length % 4 ? table.concat(new Array(4 - table.length % 4).fill(0)) : table;
	const sum = bytes => { let total = 0; for (let at = 0; at < bytes.length; at += 4) total = (total + ((bytes[at] << 24 | bytes[at + 1] << 16 | bytes[at + 2] << 8 | bytes[at + 3]) >>> 0)) >>> 0; return total; };
	let place = 12 + tags.length * 16;
	const directory = tags.map(tag => { const at = place; place += padded(tables[tag]).length; return cat([...tag].map(ch => ch.charCodeAt(0)), u32(sum(padded(tables[tag]))), u32(at), u32(tables[tag].length)); });
	let tableSelect = 0;
	while (2 << tableSelect <= tags.length) tableSelect++;
	const file = cat(u32(0x00010000), u16(tags.length), u16((1 << tableSelect) * 16), u16(tableSelect), u16(tags.length * 16 - (1 << tableSelect) * 16), directory, tags.map(tag => padded(tables[tag])));
	const headAt = 12 + tags.length * 16 + tags.slice(0, tags.indexOf('head')).reduce((total, tag) => total + padded(tables[tag]).length, 0);
	file.splice(headAt + 8, 4, ...u32((0xb1b0afba - sum(file)) >>> 0));
	return { family: 'RapierWillCarrier', bytes: Uint8Array.from(file), size, codes: order, bounds };
}

export function _rapierPrintSlots(text, rtl) {
	const pieces = [];
	let scalars = 0, count = 0;
	for (const {segment} of new Intl.Segmenter(undefined, {granularity: 'grapheme'}).segment(text)) {
		const dir = /[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]/u.test(segment) ? 'r' : /\p{L}/u.test(segment) ? 'l' : '';
		const cluster = {from: scalars, length: Array.from(segment).length}, last = pieces.at(-1);
		scalars += cluster.length; count++;
		if (last && (!dir || !last.dir || last.dir === dir)) { last.clusters.push(cluster); last.dir ||= dir; }
		else pieces.push({dir, clusters: [cluster]});
	}
	const slots = new Array(scalars);
	let slot = 0;
	for (const piece of rtl ? pieces.reverse() : pieces) {
		for (const cluster of (piece.dir || (rtl ? 'r' : 'l')) === 'r' ? piece.clusters.reverse() : piece.clusters) {
			slots.fill(slot++, cluster.from, cluster.from + cluster.length);
		}
	}
	return {slots, count};
}

export async function writeRasterPdf({pages, textPages, linkPages = [], vectorPages = [], backdrop = null, canonical, bom = false, filename, title, lang = '', font, width, height, margins, pixelWidth, pixelHeight, pageNumbers, maxBytes, check}) {
	const encoder = new TextEncoder(), encode = value => encoder.encode(value);
	const fail = code => { throw Object.assign(new Error(code), {code}); };
	const concat = parts => {
		const length = parts.reduce((sum, part) => sum + part.length, 0), bytes = new Uint8Array(length);
		let at = 0; for (const part of parts) {bytes.set(part, at); at += part.length;} return bytes;
	};
	const compressed = async bytes => {
		check();
		const result = await deflate(bytes); check(); return result;
	};
	const objects = [null, null, null];
	let used = 0;
	const put = (id, bytes) => {
		bytes = typeof bytes === 'string' ? encode(bytes) : bytes;
		used += bytes.length + 32; if (used > maxBytes) fail('export_too_large'); objects[id] = bytes; return id;
	};
	const add = bytes => {objects.push(null); return put(objects.length - 1, bytes);};
	const stream = (dict, bytes) => add(concat([encode('<<' + dict + ' /Length ' + bytes.length + '>>\nstream\n'), bytes, encode('\nendstream')]));
	const hex = value => Array.from({length: value.length}, (_, index) => value.charCodeAt(index).toString(16).padStart(4, '0')).join('');
	const literal = value => '(' + String(value).replace(/[\\()\r\n]/g, character => ({'\\': '\\\\', '(': '\\(', ')': '\\)', '\r': '\\r', '\n': '\\n'}[character])) + ')';
	const source = encoder.encode((bom ? '\uFEFF' : '') + canonical);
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
            }
			else if (part.text !== '\u00ad') previous = part;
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
	fallbackIds.forEach((id, index) => {fallbackMap[(index + 1) * 2] = id >> 8; fallbackMap[(index + 1) * 2 + 1] = id & 255;});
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
		if (!variants) {variants = []; nativeFonts.set(part.font, variants);}
		let entry = variants.find(entry => !cff || !entry.rows.some(row => row.code === cid && glyphKey(row) !== key));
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
		check();
		const face = entry.font, scale = 1000 / face.units;
		if (!fontNames.has(face)) {
			const prefix = face.asset.subset ? fontNames.size.toString(26).padStart(6, '0').replace(/[0-9a-p]/g, c => String.fromCharCode(65 + parseInt(c, 26))) + '+' : '';
			fontNames.set(face, prefix + (face.asset.postscriptName || 'Rapier' + entry.name.slice(1) + '-' + face.asset.family + (face.weight >= 550 || /bold/i.test(face.asset.style || '') ? '-Bold' : '')).replace(/[^a-z0-9-]/gi, ''));
		}
		const name = fontNames.get(face);
		let unicode = '/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /' + name + 'Unicode def\n/CMapType 2 def\n1 begincodespacerange\n' + (face.type3 ? '<00> <ff>' : '<0000> <ffff>') + '\nendcodespacerange\n';
		for (let at = 0; at < entry.rows.length; at += 100) {const rows = entry.rows.slice(at, at + 100); unicode += rows.length + ' beginbfchar\n' + rows.map(row => '<' + row.code.toString(16).padStart(face.type3 ? 2 : 4, '0') + '> <' + hex(row.unicode) + '>').join('\n') + '\nendbfchar\n';}
		unicode += 'endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend';
		const mapping = stream('/Filter /FlateDecode', await compressed(encode(unicode)));
		if (face.type3) {
			if (entry.rows.length > 255) fail('pdf_text_glyph_limit');
			const widths = entry.rows.map(row => decimal(row.width / row.size / (row.scaleX || 1) * 1000));
			const paths = [];
			for (let index = 0; index < entry.rows.length; index++) {
				const row = entry.rows[index], drawing = widths[index] + ' 0 d0\n' + face.commands;
				paths[index] = '/g' + row.code + ' ' + stream('/Filter /FlateDecode', await compressed(encode(drawing))) + ' 0 R';
			}
			const type = add('<< /Type /Font /Subtype /Type3 /Name /' + name + ' /FontBBox [' + face.bbox.join(' ') + '] /FontMatrix [.001 0 0 .001 0 0] /CharProcs << ' + paths.join(' ') + ' >> /Encoding << /Type /Encoding /Differences [1 ' + entry.rows.map(row => '/g' + row.code).join(' ') + '] >> /FirstChar 1 /LastChar ' + entry.rows.length + ' /Widths [' + widths.join(' ') + '] /Resources << >> /ToUnicode ' + mapping + ' 0 R >>');
			nativeResources.push(entry.name + ' ' + type + ' 0 R'); continue;
		}
		let descriptor = fontFiles.get(face);
		if (!descriptor) {
			const file = stream((face.outline === 'cff' ? '/Subtype /OpenType ' : '/Length1 ' + face.bytes.length) + ' /Filter /FlateDecode', await compressed(face.bytes));
			descriptor = add('<< /Type /FontDescriptor /FontName /' + name + ' /Flags ' + (face.italic ? 96 : 32) + ' /FontBBox [' + face.bbox.map(value => decimal(value * scale)).join(' ') + '] /ItalicAngle ' + decimal(face.italicAngle || 0) + ' /Ascent ' + decimal(face.ascent * scale)
				+ ' /Descent ' + decimal(face.descent * scale) + ' /CapHeight ' + decimal(face.capHeight * scale) + ' /StemV 80 /' + (face.outline === 'cff' ? 'FontFile3' : 'FontFile2') + ' ' + file + ' 0 R >>');
			fontFiles.set(face, descriptor);
		}
		let glyphMap = '';
		if (face.outline !== 'cff') {
			const ids = new Uint8Array((entry.rows.length + 1) * 2);
			for (const row of entry.rows) {ids[row.code * 2] = row.glyph >> 8; ids[row.code * 2 + 1] = row.glyph & 255;}
			glyphMap = ' /CIDToGIDMap ' + stream('/Filter /FlateDecode', await compressed(ids)) + ' 0 R';
		}
		const descendant = add('<< /Type /Font /Subtype /' + (face.outline === 'cff' ? 'CIDFontType0' : 'CIDFontType2') + ' /BaseFont /' + name + ' /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor ' + descriptor + ' 0 R' + glyphMap + ' /W [' + entry.rows.map(row => row.code + ' [' + decimal(row.width / row.size / (row.scaleX || 1) * 1000) + ']').join(' ') + '] >>');
		const type = add('<< /Type /Font /Subtype /Type0 /BaseFont /' + name + ' /Encoding /Identity-H /DescendantFonts [' + descendant + ' 0 R] /ToUnicode ' + mapping + ' 0 R >>');
		nativeResources.push(entry.name + ' ' + type + ' 0 R');
	}
	const sharedImages = new Map();
	const structs = new Map(), documentElement = {role: 'Document', kids: []}, parentTree = [], headings = [];
	const structOf = tags => {
		let parent = documentElement;
		for (const {node, role} of tags) {
			let element = structs.get(node);
			if (!element) {element = {role, kids: [], parent}; structs.set(node, element); parent.kids.push(element);}
			parent = element;
		}
		return parent === documentElement ? null : parent;
	};
	for (let index = 0; index < pages.length; index++) {
		check();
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
			if (!run.text && !run.parts?.some(part => part.font)) {
				if (run.alt) {
					const figure = structOf(run.tags || []);
					if (figure) {
						figure.alt = run.alt;
						figure.kids.push({page: index, mcid: marked.length});
						commands += `/${figure.role} << /MCID ${marked.length} >> BDC\nEMC\n`;
						marked.push(figure);
					}
				}
				continue;
			}
			const element = structOf(run.tags || []);
			if (element) {element.kids.push({page: index, mcid: marked.length}); commands += `/${element.role} << /MCID ${marked.length} >> BDC\n`; marked.push(element);}
			if (element && /^H[1-6]$/.test(element.role)) {if (!element.at) {element.at = {page: index, y: run.y}; headings.push(element);} element.title = (element.title || '') + run.text + ' ';}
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
			let gs = '', rgb = '', tf = '', tz = '100', tr = -1;
			const emit = (g, c, f, z, r) => {
				if (g && g !== gs) text += (gs = g) + ' gs\n';
				if (c && c !== rgb) text += (rgb = c) + ' rg\n';
				if (f !== tf) text += (tf = f) + ' Tf\n';
				if (z !== tz) text += (tz = z) + ' Tz\n';
				if (r !== tr) text += (tr = r) + ' Tr\n';
			};
			for (const part of shown) {
				if (part.font) {
					const entry = part.pdfFont, value = entry.codes.get(glyphKey(part)).toString(16).padStart(part.font.type3 ? 2 : 4, '0'), alpha = decimal(part.rgba[3]);
					let state = textAlphas.get(alpha);
					if (!state) {state = '/Gs' + states.length; states.push(state + ' ' + add('<< /Type /ExtGState /ca ' + alpha + ' >>') + ' 0 R'); textAlphas.set(alpha, state);}
					emit(state, part.rgba.slice(0, 3).map(decimal).join(' '), `${entry.name} ${decimal(part.size * .75)}`, decimal((part.scaleX || 1) * 100), 0);
					text += `1 0 ${decimal((part.skew || 0) * (part.scaleX || 1))} 1 ${decimal(margins.left + part.x * .75)} ${decimal(height - margins.top - part.baseline * .75)} Tm\n<${value}> Tj\n`;
				} else {
					const characters = fallbackCharacters(part, run.carrier); if (!characters.length) continue;
					const {slots, count} = _rapierPrintSlots(part.text, part.rtl), advance = part.width * .75 / count;
					const baseline = decimal(height - margins.top - (!run.carrier && lineBaseline !== undefined ? lineBaseline : part.baseline ?? part.y + part.height * .8) * .75);
					for (let letter = 0; letter < characters.length; letter++) {
						const size = Math.max(.1, advance * 2 * [...characters[letter].replace(/\n/g, '')].length), scaleY = Math.max(.1, part.height * .75) / size;
						const value = (codes.get(characters[letter]) || codes.get(characters[letter].codePointAt(0))).toString(16).padStart(4, '0');
						emit('', '', `${run.carrier ? '/Fc' : '/F1'} ${decimal(size)}`, '100', 3);
						text += `1 0 0 ${decimal(scaleY)} ${decimal(margins.left + part.x * .75 + slots[letter] * advance)} ${baseline} Tm\n<${value}> Tj\n`;
					}
				}
			}
				commands += `q\n${text}ET\nEMC\nQ\n`;
			}
			commands += 'Q\n' + (element ? 'EMC\n' : '');
		}
		textPages[index] = null;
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
	for (const [element, id] of ids) put(id, '<< /Type /StructElem /S /' + element.role + (element.alt ? ' /Alt <feff' + hex(element.alt) + '>' : '') + ' /P ' + (element.parent ? ids.get(element.parent) : tree) + ' 0 R /K [' +
		element.kids.map(kid => kid.kids ? ids.get(kid) + ' 0 R' : '<< /Type /MCR /Pg ' + kids[kid.page] + ' 0 R /MCID ' + kid.mcid + ' >>').join(' ') + '] >>');
	const parents = add('<< /Nums [' + parentTree.map((marked, index) => index + ' [' + marked.map(element => ids.get(element) + ' 0 R').join(' ') + ']').join(' ') + '] >>');
	put(tree, '<< /Type /StructTreeRoot /K [' + ids.get(documentElement) + ' 0 R] /ParentTree ' + parents + ' 0 R /ParentTreeNextKey ' + parentTree.length + ' >>');
	let outline = '';
	const titled = headings.filter(heading => heading.title.trim());
	if (titled.length) {
		const top = {id: add(''), kids: []}, open = [top];
		for (const heading of titled) {
			const item = {id: add(''), kids: [], heading, level: +heading.role[1]};
			while (open.length > 1 && open.at(-1).level >= item.level) open.pop();
			open.at(-1).kids.push(item); open.push(item);
		}
		const below = item => item.kids.reduce((sum, kid) => sum + 1 + below(kid), 0);
		const links = item => item.kids.length ? ' /First ' + item.kids[0].id + ' 0 R /Last ' + item.kids.at(-1).id + ' 0 R /Count ' + below(item) : '';
		const write = item => item.kids.forEach((kid, n) => {
			put(kid.id, '<< /Title <feff' + hex(kid.heading.title.replace(/\s+/g, ' ').trim()) + '> /Parent ' + item.id + ' 0 R' +
				(n ? ' /Prev ' + item.kids[n - 1].id + ' 0 R' : '') + (item.kids[n + 1] ? ' /Next ' + item.kids[n + 1].id + ' 0 R' : '') + links(kid) +
				' /Dest [' + kids[kid.heading.at.page] + ' 0 R /XYZ null ' + decimal(height - margins.top - kid.heading.at.y * .75) + ' null] >>');
			write(kid);
		});
		put(top.id, '<< /Type /Outlines' + links(top) + ' >>'); write(top);
		outline = ' /Outlines ' + top.id + ' 0 R';
	}
	put(1, '<< /Type /Catalog /Pages 2 0 R /MarkInfo << /Marked true >> /StructTreeRoot ' + tree + ' 0 R' + outline + (lang ? ' /Lang ' + literal(lang) : '') + ' /ViewerPreferences << /DisplayDocTitle true >> /Names << /EmbeddedFiles << /Names [<feff' + hex(filename) + '> ' + file + ' 0 R] >> >> /AF [' + file + ' 0 R] >>');
	const info = add('<< /Producer (Rapier) /Creator (Rapier) /Title <feff' + hex(title || filename.replace(/\.[^.]*$/, '')) + '> >>');
	const header = encode('%PDF-1.7\n%\u00e2\u00e3\u00cf\u00d3\n'), offsets = new Array(objects.length);
	let cursor = header.length;
	for (let id = 1; id < objects.length; id++) {
		offsets[id] = cursor;
		cursor += (id + ' 0 obj\n').length + objects[id].length + 8;
	}
	const xrefAt = cursor;
	const table = 'xref\n0 ' + objects.length + '\n0000000000 65535 f \n' + offsets.slice(1).map(at => String(at).padStart(10, '0') + ' 00000 n \n').join('') + 'trailer\n<< /Size ' + objects.length + ' /Root 1 0 R /Info ' + info + ' 0 R ' + PDF_SOURCE_DIGEST + ' >>\nstartxref\n' + xrefAt + '\n%%EOF\n';
	const xref = encode(table), digestAt = xrefAt + table.indexOf(PDF_SOURCE_DIGEST) + PDF_SOURCE_DIGEST.indexOf('<') + 1;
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
	bytes.set(encode(await pdfSourceDigest(bytes, digestAt, bytes.length - 1)), digestAt);
	check();
	return bytes;
}

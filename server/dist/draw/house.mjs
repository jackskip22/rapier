// SPDX-License-Identifier: AGPL-3.0-only
import {unpackFonts, fontTables, fontCharacterMap} from './font-format.mjs';
import {FONT_CUTS} from '../shell/fonts/cuts.mjs';

export {FONT_CUTS};

export const fontUnavailable = cause => Object.assign(new Error('Couldn’t load the font. Check your connection and try again.'), {code: 'font_unavailable', cause});

export const STAND_INS = Object.freeze([
	['fonts/letters/noto-kr-everyday-0-6b11688b.woff2', 'U+1100-11FF,U+3130-318F,U+AC00-B6F3'], ['fonts/letters/noto-kr-everyday-1-2a55d3ed.woff2', 'U+B6F4-C873'], ['fonts/letters/noto-kr-everyday-2-a298e257.woff2', 'U+C874-D7AF'],
	['fonts/house/mplus-u-regular-af3f39a1.woff2', 'U+3000-30FF,U+3400-9FFF,U+F900-FAFF,U+FF00-FFEF'], ['fonts/house/gothic-web-91e75b37.woff2', 'U+0-2FFF'],
].map(Object.freeze));

const slice = path => {
	const mono = path.replace('gothic-web-', 'gothic-web-mono-').slice(0, -15);
	return Object.freeze({path, weight: '1 1000', range: mono.endsWith('kanji-4') ? 'U+3400-9FFF,U+F900-FAFF' : FONT_CUTS.find(cut => cut.path.startsWith(mono + '-')).range});
};

export const HOUSE_FONTS = Object.freeze([
	Object.freeze({name: 'Gothic Web', units: 1000, ascent: .88, descent: .12, id: 'letters:gothic-web', faces: Object.freeze([
		Object.freeze({path: 'fonts/house/gothic-web-91e75b37.woff2', weight: '1 1000', range: 'U+0-ABFF,U+D7B0-10FFFF', base: true}),
		...['fonts/house/gothic-web-kana-70e68b96.woff2', 'fonts/house/gothic-web-kanji-4-ff5bed4b.woff2', 'fonts/house/gothic-web-kanji-1-320f19f3.woff2',
			'fonts/house/gothic-web-kanji-2-20b0e417.woff2', 'fonts/house/gothic-web-kanji-3-572c8177.woff2', 'fonts/house/gothic-web-korean-13-d7b934f9.woff2',
			'fonts/house/gothic-web-korean-12-75e8b5a9.woff2', 'fonts/house/gothic-web-korean-11-845c8d3d.woff2', 'fonts/house/gothic-web-korean-10-4e6f0f12.woff2',
			'fonts/house/gothic-web-korean-9-76d1c2b9.woff2', 'fonts/house/gothic-web-korean-8-15b14cee.woff2', 'fonts/house/gothic-web-korean-1-db210fc5.woff2',
			'fonts/house/gothic-web-korean-2-eda06738.woff2', 'fonts/house/gothic-web-korean-3-fbdf1622.woff2', 'fonts/house/gothic-web-korean-4-f0675290.woff2',
			'fonts/house/gothic-web-korean-5-2367161e.woff2', 'fonts/house/gothic-web-korean-6-829329a1.woff2', 'fonts/house/gothic-web-korean-7-5ae4737e.woff2'].map(slice),
	])}),
	Object.freeze({name: 'Gothic Web Edge', units: 1000, ascent: .88, descent: .12, id: 'letters:gothic-web-edge', faces: Object.freeze([
		Object.freeze({path: 'fonts/house/gothic-web-edge-fcd8ae8d.woff2', weight: '400', range: 'U+0-ABFF,U+D7B0-10FFFF', base: true}),
		Object.freeze({path: 'fonts/house/gothic-web-edge-korean-3651d647.woff2', weight: '400', range: 'U+AC00-D7AF'}),
	])}),
	Object.freeze({name: 'Gothic Web Blade', units: 1000, ascent: .88, descent: .12, id: 'letters:gothic-web-blade', faces: Object.freeze([
		Object.freeze({path: 'fonts/house/gothic-web-blade-ab932d8f.woff2', weight: '400', range: 'U+0-ABFF,U+D7B0-10FFFF', base: true}),
		Object.freeze({path: 'fonts/house/gothic-web-blade-korean-99e1e6a1.woff2', weight: '400', range: 'U+AC00-D7AF'}),
	])}),
	Object.freeze({name: 'Gothic Web Shadow', units: 1000, ascent: .88, descent: .12, id: 'letters:gothic-web-shadow', faces: Object.freeze([
		Object.freeze({path: 'fonts/house/gothic-web-shadow-d2db5ee7.woff2', weight: '400', range: 'U+0-ABFF,U+D7B0-10FFFF', base: true}),
		Object.freeze({path: 'fonts/house/gothic-web-shadow-korean-d0cc0191.woff2', weight: '400', range: 'U+AC00-D7AF'}),
	])}),
	Object.freeze({name: 'Gothic Web Neon', units: 1000, ascent: .88, descent: .12, id: 'letters:gothic-web-neon', faces: Object.freeze([
		Object.freeze({path: 'fonts/house/gothic-web-neon-ff9e2982.woff2', weight: '400', range: 'U+0-ABFF,U+D7B0-10FFFF', base: true}),
		Object.freeze({path: 'fonts/house/gothic-web-neon-korean-7c23075f.woff2', weight: '400', range: 'U+AC00-D7AF'}),
	])}),
	Object.freeze({name: 'Gothic Web Retro', units: 1000, ascent: .88, descent: .12, id: 'letters:gothic-web-retro', faces: Object.freeze([
		Object.freeze({path: 'fonts/house/gothic-web-retro-7ccb0e3e.woff2', weight: '400', range: 'U+0-ABFF,U+D7B0-10FFFF', base: true}),
		Object.freeze({path: 'fonts/house/gothic-web-retro-korean-8d3f5577.woff2', weight: '400', range: 'U+AC00-D7AF'}),
	])}),
	Object.freeze({name: 'Gothic Web Mono', units: 1000, ascent: 1.005, descent: .295, id: 'letters:gothic-web-mono', declared: true, faces: Object.freeze([
		Object.freeze({path: 'page:Gothic Web Mono', weight: '1 1000'}),
	])}),
	Object.freeze({name: '851 Gothic Cut', units: 1024, ascent: .78125, descent: .1953125, chip: '851', id: 'letters:gothic-cut', faces: Object.freeze([
		Object.freeze({path: 'fonts/house/851-gothic-cut-87552b1f.woff2', weight: '400'}),
	])}),
	Object.freeze({name: 'M PLUS U', units: 1000, ascent: 1.16, descent: .288, id: 'letters:mplus', faces: Object.freeze([
		Object.freeze({path: 'fonts/house/mplus-u-regular-af3f39a1.woff2', weight: '1 500'}),
		Object.freeze({path: 'fonts/house/mplus-u-bold-eaafff11.woff2', weight: '501 1000'}),
	])}),
]);
export const HOUSE_NAMES = Object.freeze(HOUSE_FONTS.map(font => font.name));
export const houseFont = key => HOUSE_FONTS.find(font => font.id === key || font.name === key) || null;

const loading = new Map(), held = new Map(), kept = new Map();

export async function readHouseFace(bytes, em) {
	const [sfnt] = await unpackFonts(bytes);
	const tables = fontTables(sfnt).tables, view = name => {
		const table = tables.get(name);
		return new DataView(table.buffer, table.byteOffset, table.byteLength);
	};
	const head = view('head'), hhea = view('hhea'), maxp = view('maxp'), hmtx = view('hmtx'), loca = view('loca'), glyf = view('glyf');
	const grid = head.getUint16(18), units = em || grid, long = head.getInt16(50) === 1, count = maxp.getUint16(4), metrics = hhea.getUint16(34);
	const map = fontCharacterMap(tables.get('cmap'), count), cache = new Map();
	const offset = glyph => long ? loca.getUint32(glyph * 4) : loca.getUint16(glyph * 2) * 2;
	function contours(glyph, depth = 0) {
		const start = offset(glyph);
		if (depth > 6 || glyph >= count || offset(glyph + 1) === start) return [];
		const total = glyf.getInt16(start);
		let at = start + 10;
		if (total < 0) {
			const out = [];
			for (let flags = 32; flags & 32;) {
				flags = glyf.getUint16(at);
				const part = glyf.getUint16(at + 2);
				at += 4;
				const words = flags & 1, xy = flags & 2;
				const read = () => words ? (at += 2, xy ? glyf.getInt16(at - 2) : glyf.getUint16(at - 2)) : (at += 1, xy ? glyf.getInt8(at - 1) : glyf.getUint8(at - 1));
				const dx = read(), dy = read(), scale = () => (at += 2, glyf.getInt16(at - 2) / 64 / 256);
				let a = 1, b = 0, c = 0, d = 1;
				if (flags & 8) a = d = scale();
				else if (flags & 64) { a = scale(); d = scale(); }
				else if (flags & 128) { a = scale(); b = scale(); c = scale(); d = scale(); }
				for (const contour of contours(part, depth + 1))
					out.push(contour.map(([x, y, on]) => [a * x + c * y + (xy ? dx : 0), b * x + d * y + (xy ? dy : 0), on]));
			}
			return out;
		}
		const ends = [];
		for (let i = 0; i < total; i++, at += 2) ends.push(glyf.getUint16(at));
		at += 2 + glyf.getUint16(at);
		const points = total ? ends[total - 1] + 1 : 0, flags = [];
		while (flags.length < points) {
			const flag = glyf.getUint8(at++);
			flags.push(flag);
			if (flag & 8) for (let n = glyf.getUint8(at++); n > 0; n--) flags.push(flag);
		}
		const axis = (short, same) => {
			let value = 0;
			return flags.map(flag => {
				if (flag & short) value += glyf.getUint8(at++) * (flag & same ? 1 : -1);
				else if (!(flag & same)) { value += glyf.getInt16(at); at += 2; }
				return value;
			});
		};
		const xs = axis(2, 16), ys = axis(4, 32);
		let first = 0;
		return ends.map(end => {
			const contour = [];
			for (; first <= end; first++) contour.push([xs[first], ys[first], flags[first] & 1]);
			return contour;
		});
	}
	const number = value => Math.round(value * units / grid * 10) / 10;
	function path(glyph) {
		if (!cache.has(glyph)) {
			let out = '';
			for (const contour of contours(glyph)) {
				if (contour.length < 2) continue;
				const middle = (p, q) => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, 1];
				const from = contour.findIndex(point => point[2]);
				const ring = from < 0 ? contour : contour.slice(from).concat(contour.slice(0, from));
				const start = from < 0 ? middle(ring[0], ring.at(-1)) : ring[0];
				const rest = from < 0 ? ring : ring.slice(1);
				out += 'M' + number(start[0]) + ' ' + number(start[1]);
				let control = null;
				for (const point of [...rest, start]) {
					if (point[2]) {
						out += control ? 'Q' + number(control[0]) + ' ' + number(control[1]) + ' ' + number(point[0]) + ' ' + number(point[1]) : 'L' + number(point[0]) + ' ' + number(point[1]);
						control = null;
					} else {
						if (control) { const on = middle(control, point); out += 'Q' + number(control[0]) + ' ' + number(control[1]) + ' ' + number(on[0]) + ' ' + number(on[1]); }
						control = point;
					}
				}
				out += 'Z';
			}
			cache.set(glyph, out);
		}
		return cache.get(glyph);
	}
	return Object.freeze({
		units, ascent: hhea.getInt16(4) / grid, descent: -hhea.getInt16(6) / grid,
		glyph(character) {
			const id = map.glyph(character.codePointAt(0));
			return id ? {advance: hmtx.getUint16(Math.min(id, metrics - 1) * 4) / grid, path: () => path(id)} : null;
		},
	});
}

export function faceLetters(face, text) {
	if (!face.range) return Array.from(String(text));
	const spans = face.range.split(',').map(span => span.slice(2).split('-').map(end => parseInt(end, 16)));
	return Array.from(String(text)).filter(c => spans.some(([first, last = first]) => c.codePointAt(0) >= first && c.codePointAt(0) <= last));
}
export function facesFor(font, text) {
	if (!font.faces[0].range) return font.faces;
	const left = new Set(text);
	return font.faces.toReversed().filter(face => {
		const has = faceLetters(face, [...left].join(''));
		for (const letter of has) left.delete(letter);
		return has.length;
	}).reverse();
}
function facePaths(font, bold, text) {
	if (!font.faces[0].range) return [font.faces[bold && font.faces[1] ? 1 : 0].path];
	return [...new Set([font.faces[0], ...facesFor(font, text)])].map(face => face.path);
}
export function houseLoaded(key, bold, text = '') {
	const font = houseFont(key);
	return font ? facePaths(font, bold, text).every(path => held.has(path)) : false;
}
export function houseFace(key, bold) {
	const font = houseFont(key);
	if (!font) return null;
	const ranged = !!font.faces[0].range, paths = ranged ? font.faces.map(face => face.path) : facePaths(font, bold, '');
	const parts = paths.map(path => held.get(path)).filter(Boolean), letters = kept.get(paths[0]);
	if (parts.length && !ranged) return parts[0];
	if (!parts.length && !letters) return null;
	return Object.freeze({units: font.units, ascent: font.ascent, descent: font.descent, glyph: character => {
		for (const part of parts) { const glyph = part.glyph(character); if (glyph) return glyph; }
		return letters?.get(character.codePointAt(0)) || null;
	}});
}
export function keepHouseGlyph(key, bold, point, advance, outline) {
	const font = houseFont(key);
	if (!font || !(advance >= 0 && advance <= 8) || !/^[MLQZ0-9 .-]{0,16000}$/.test(outline)) return false;
	const path = facePaths(font, bold, '')[0];
	if (!kept.has(path)) kept.set(path, new Map());
	const letters = kept.get(path);
	if (!letters.has(point)) letters.set(point, Object.freeze({advance, path: () => outline}));
	return true;
}

function loadFace(path, read, em) {
	if (held.has(path)) return Promise.resolve(held.get(path));
	if (!loading.has(path)) {
		const pending = Promise.resolve(read(path)).then(bytes => readHouseFace(bytes, em)).then(face => {
			held.set(path, face);
			return face;
		});
		loading.set(path, pending);
		pending.catch(() => loading.delete(path));
	}
	return loading.get(path);
}
export function loadHouse(key, bold, read, text = '') {
	const font = houseFont(key);
	return font ? Promise.all(facePaths(font, bold, text).map(path => loadFace(path, read, font.units))) : Promise.resolve(null);
}

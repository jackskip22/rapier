// SPDX-License-Identifier: AGPL-3.0-only
import {unpackFonts} from '../draw/font-format.mjs';
import {fontUnavailable, houseFont} from '../draw/house.mjs';
import {readFontFile} from '../draw/font-file.mjs';
import {PdfFace, writePdfFace} from '../kit/pdf-face.mjs';
import {CHINESE_LETTERS, CHINESE_SLICES, EVERYDAY_KOREAN_SLICES, JAPANESE_SLICES, KOREAN_SLICES, RARE_CHINESE_SLICES, SIGN_SLICES, ARABIC_FACES, HEBREW_FACES} from './letter-slices.mjs';
import {ARABIC, HEBREW, isRightToLeft, joinLetters, plainLetter, visualOrder} from './right-to-left.mjs';

const house = key => houseFont(key).faces.map(face => face.path);
export const LATIN_FACES = Object.freeze(['shell/fonts/carlito/Regular-0f249cce.woff2', 'shell/fonts/carlito/Bold-99d35df5.woff2']);
const FACES = Object.freeze({
	latin: {name: 'Carlito', paths: LATIN_FACES},
	hangul: {name: 'NotoSansKR', slices: EVERYDAY_KOREAN_SLICES},
	kana: {name: 'MPLUSU', paths: house('M PLUS U')},
	japanese: {name: 'NotoSansJP', slices: JAPANESE_SLICES},
	korean: {name: 'NotoSansKR', slices: KOREAN_SLICES},
	chinese: {name: 'NotoSansSC', slices: CHINESE_SLICES},
	rareChinese: {name: 'NotoSansSC', slices: RARE_CHINESE_SLICES},
	signs: {name: 'RapierSans', slices: SIGN_SLICES},
	arabic: {name: 'NotoSansArabic', paths: ARABIC_FACES},
	hebrew: {name: 'NotoSansHebrew', paths: HEBREW_FACES},
});
export const SLICE_FACES = Object.freeze([...JAPANESE_SLICES, ...EVERYDAY_KOREAN_SLICES, ...KOREAN_SLICES, ...CHINESE_SLICES, ...RARE_CHINESE_SLICES, ...SIGN_SLICES].map(([, path]) => path));
export const LETTER_FILES = Object.freeze(Object.values(FACES).flatMap(face => face.paths || face.slices.map(([, path]) => path)));
const HANGUL = /[\u1100-\u11ff\u3130-\u318f\ua960-\ua97f\uac00-\ud7ff]/u;
const CJK = /[\u2e80-\u312f\u3190-\u9fff\uf900-\ufaff\ufe30-\ufe4f\uff00-\uffef]|[\u{20000}-\u{3ffff}]/u;
const CHINESE = new Set([...CHINESE_LETTERS].map(char => char.codePointAt(0)));
const CHINESE_MARK = /^[、。〈〉《》「」『』【】〔〕〖〗！（），．：；？［］｛｝～]/u;
const orderFor = (char, chinese) => ARABIC.test(char) ? ['arabic', 'latin'] : HEBREW.test(char) ? ['hebrew', 'latin'] : chinese && CHINESE_MARK.test(char) ? ['chinese'] : HANGUL.test(char) ? ['hangul', 'korean', 'latin'] : CHINESE.has(char.codePointAt(0)) ? ['chinese'] : CJK.test(char) ? ['kana', 'japanese', 'rareChinese', 'hangul', 'latin'] : ['latin', 'signs', 'kana'];

const INVISIBLE = /[\u00ad\u034f\u061c\u180b-\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufe00-\ufe0f\ufeff]|[\u{e0000}-\u{e0fff}]/gu;
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;

const CP1252 = new Map([...'€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ'].map((char, index) => [char, 0x80 + index]).filter(([char]) => char.charCodeAt(0) > 0x9f));
export function winAnsiByte(char) {
	const code = char.codePointAt(0);
	return code >= 0x20 && code <= 0x7e || code >= 0xa1 && code <= 0xff ? code : CP1252.get(char) ?? -1;
}

const segmenter = new Intl.Segmenter('en', {granularity: 'grapheme'});
const clustersOf = text => /^[\x20-\x7e]*$/.test(text) ? [...text] : Array.from(segmenter.segment(text), part => part.segment);

export function drawnText(text) {
	return joinLetters(String(text ?? '').replace(/[^\uf900-\ufaff\u{2f800}-\u{2fa1f}]+/gu, part => part.normalize('NFC'))).replace(/[\u00a0\u2000-\u200a\u202f\u205f]/g, ' ').replace(/\t/g, '    ').replace(CONTROL, '');
}

const HELVETICA = ['278 278 355 556 556 889 667 191 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 556 556 278 278 584 584 584 556 1015 667 667 722 722 667 611 778 722 278 500 667 556 833 722 778 667 778 722 667 611 722 667 944 667 667 611 278 278 278 469 556 333 556 556 500 556 556 278 556 556 222 222 500 222 833 556 556 556 556 333 500 278 556 500 722 500 500 500 334 260 334 584 350 556 350 222 556 333 1000 556 556 333 1000 667 333 1000 350 611 350 350 222 222 333 333 350 556 1000 333 1000 500 333 944 350 500 667 278 333 556 556 556 556 260 556 333 737 370 556 584 333 737 333 400 584 333 333 333 556 537 278 333 333 365 556 834 834 834 611 667 667 667 667 667 667 1000 722 667 667 667 667 278 278 278 278 722 722 778 778 778 778 778 584 778 722 722 722 722 667 667 611 556 556 556 556 556 556 889 500 556 556 556 556 278 278 278 278 556 556 556 556 556 556 556 584 611 556 556 556 556 500 556 500',
	'278 333 474 556 556 889 722 238 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 556 556 333 333 584 584 584 611 975 722 722 722 722 667 611 778 722 278 556 722 611 833 722 778 667 778 722 667 611 722 667 944 667 667 611 333 278 333 584 556 333 556 611 556 611 556 333 611 611 278 278 556 278 889 611 611 611 611 389 556 333 611 556 778 556 556 500 389 280 389 584 350 556 350 278 556 500 1000 556 556 333 1000 667 333 1000 350 611 350 350 278 278 500 500 350 556 1000 333 1000 556 333 944 350 500 667 278 333 556 556 556 556 280 556 333 737 370 556 584 333 737 333 400 584 333 333 333 611 556 278 333 333 365 556 834 834 834 611 722 722 722 722 722 722 1000 722 667 667 667 667 278 278 278 278 722 722 778 778 778 778 778 584 778 722 722 722 722 667 667 611 556 556 556 556 556 556 889 556 556 556 556 556 278 278 278 278 611 611 611 611 611 611 611 584 611 611 611 611 611 556 611 556'].map(row => row.split(' ').map(Number));
const helveticaWidth = (char, bold) => (HELVETICA[bold ? 1 : 0][winAnsiByte(char) - 0x20] ?? 0) / 1000;

const NO_START = /^[、。，．・：；？！ー゛゜ヽヾゝゞ々’”）〕］｝〉》」』】｠〙〗ぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮヵヶ,.:;?!)\]}%]/u;
const NO_END = /[‘“（〔［｛〈《「『【｟〘〖([{]$/u;

const files = new Map();
function faceBytes(path, read) {
	if (!files.has(path)) {
		const pending = Promise.resolve().then(() => read(path)).then(unpackFonts).then(fonts => fonts[0]);
		files.set(path, pending);
		pending.catch(() => files.delete(path));
	}
	return files.get(path);
}
let reader = readFontFile;
export function setLetterReader(read) { reader = read || readFontFile; files.clear(); }

export async function lettersFor(texts, prefix = 'L') {
	const need = {false: new Set(), true: new Set()};
	for (const item of texts) {
		const {text, bold = false} = typeof item === 'string' ? {text: item} : item;
		for (const cluster of clustersOf(drawnText(text))) if ([...cluster].some(char => winAnsiByte(char) < 0)) need[bold].add(cluster);
	}
	const all = [...need.false, ...need.true].join(''), chinese = !/[\u3041-\u30ff]/.test(all) && [...all].some(char => CHINESE.has(char.codePointAt(0)));
	const faces = new Map();
	const load = async (key, bold, cluster = '') => {
		const font = FACES[key], heavy = bold && font.paths?.length > 1 && !(chinese && key === 'kana');
		const id = font.slices ? font.slices.findLast(([first]) => first <= cluster.codePointAt(0))?.[1] : font.paths[heavy ? 1 : 0];
		if (!id) return null;
		if (!faces.has(id)) {
			let bytes;
			try { bytes = await faceBytes(id, reader); }
			catch (cause) { throw fontUnavailable(cause); }
			faces.set(id, {face: new PdfFace(bytes, font.name + (heavy ? '-Bold' : '')), tag: prefix + faces.size});
		}
		return faces.get(id);
	};
	const covers = (face, cluster) => { const drawn = cluster.replace(INVISIBLE, ''); return drawn && [...drawn].every(char => face.glyph(char.codePointAt(0))); };
	const chosen = {false: new Map(), true: new Map()};
	let latin = false;
	for (const bold of [false, true]) for (const cluster of need[bold]) {
		if (!cluster.replace(INVISIBLE, '')) { chosen[bold].set(cluster, null); continue; }
		let found = null;
		for (const key of orderFor(cluster, chinese)) {
			const candidate = await load(key, bold, cluster);
			if (candidate && covers(candidate.face, cluster)) { found = {...candidate, key}; break; }
		}
		if (found?.key === 'latin' && /\p{L}/u.test(cluster)) latin = true;
		chosen[bold].set(cluster, found || {...await load('latin', bold), box: true});
	}
	const plain = {false: latin ? await load('latin', false) : null, true: latin && (need[true].size || texts.some(item => item?.bold)) ? await load('latin', true) : null};

	const runsOf = (text, bold = false, mono = false) => {
		const runs = [];
		for (const cluster of clustersOf(drawnText(text))) {
			let face = null;
			if (chosen[bold].has(cluster)) { face = chosen[bold].get(cluster); if (!face) continue; }
			else if (!mono && plain[bold] && covers(plain[bold].face, cluster)) face = plain[bold];
			const last = runs.at(-1);
			if (last && !face?.box && !last.face?.box && last.face?.face === face?.face) last.text += cluster;
			else runs.push({face, text: cluster});
		}
		return runs;
	};
	const width = (text, size, bold = false, mono = false) => {
		let sum = 0;
		for (const {face, text: part} of runsOf(text, bold, mono)) {
			if (face?.box) sum += face.face.fallbackAdvance() * size / face.face.units;
			else if (face) sum += face.face.width(part.replace(INVISIBLE, ''), size);
			else for (const char of part) sum += (mono ? 0.6 : helveticaWidth(char, bold)) * size;
		}
		return sum;
	};
	const split = (text, size, max, bold, mono) => {
		const parts = [];
		let part = '', used = 0;
		for (const cluster of clustersOf(text)) {
			const w = width(cluster, size, bold, mono);
			if (part && used + w > max) { parts.push(part); part = ''; used = 0; }
			part += cluster; used += w;
		}
		if (part) parts.push(part);
		return parts;
	};
	const marked = (face, text, size) => {
		const hex = id => id.toString(16).padStart(4, '0'), scale = 1000 / face.units; let out = '', plain = '', base = null;
		const flush = () => { if (plain) out += `<${plain}> Tj `; plain = ''; };
		for (const cluster of clustersOf(text)) for (const char of cluster.replace(INVISIBLE, '')) {
			const [glyph] = face.shape(char, size, true).glyphs, mark = /\p{M}/u.test(char) && base && face.anchor(base.glyph, glyph), wide = face.advances[glyph];
			if (!mark) { plain += hex(glyph); if (!/\p{M}/u.test(char)) base = {glyph, x: 0, y: 0, wide}; continue; }
			flush();
			const x = base.x + mark[0], y = base.y + mark[1], back = Math.round((base.wide - x) * scale);
			out += `${Math.round(y * scale * size / 10) / 100} Ts [${back} <${hex(glyph)}> ${Math.round((wide + x - base.wide) * scale)}] TJ 0 Ts `;
			base = {glyph, x, y, wide: base.wide};
		}
		flush();
		return out;
	};
	const runsWidth = (part, size) => joined(part).reduce((sum, run) => sum + width(run.text, size, run.bold, run.code), 0);
	const joined = part => {
		const out = [];
		let from = null;
		for (const [cluster, run] of part) { if (run === from) out.at(-1).text += cluster; else out.push({...run, text: cluster}); from = run; }
		return out;
	};
	const onPaper = (runs, rtl, room) => {
		if (!runs.some(run => ARABIC.test(run.text) || HEBREW.test(run.text))) return Object.assign(runs, {rtl, room});
		const parts = runs.flatMap(run => clustersOf(run.text).map(cluster => [cluster, run]));
		return Object.assign(joined(visualOrder(parts.map(([cluster]) => cluster), rtl).map(({at, cluster}) => [cluster, parts[at][1]])).map(run => ({...run, placed: true})), {rtl, room});
	};
	const flow = (runs, size, max, set = true) => {
		const rtl = isRightToLeft(runs.map(run => run.text).join(''));
		const pieces = [];
		let piece = null, previous = '';
		for (const run of runs) for (const cluster of clustersOf(run.text)) {
			const space = /^\s+$/.test(cluster);
			const breaks = !piece || piece.space !== space || !space && (CJK.test(cluster) || CJK.test(previous)) && !NO_START.test(cluster) && !NO_END.test(previous);
			if (breaks) pieces.push(piece = {space, part: []});
			piece.part.push([cluster, run]); previous = cluster;
		}
		const lines = [];
		let line = [], used = 0;
		const end = () => { while (line.length && /^\s+$/.test(line.at(-1)[0])) line.pop(); if (line.length) lines.push(set ? onPaper(joined(line), rtl, max) : joined(line)); line = []; used = 0; };
		for (const {space, part} of pieces) {
			const w = runsWidth(part, size);
			if (space && !line.length) continue;
			if (!space && line.length && used + w > max) end();
			if (!space && w > max) {
				for (const item of part) {
					const one = runsWidth([item], size);
					if (line.length && used + one > max) end();
					line.push(item); used += one;
				}
				continue;
			}
			line.push(...part); used += w;
		}
		end();
		return lines;
	};
	return {
		width,
		wrap(text, size, max, {bold = false, mono = false} = {}) {
			const clean = drawnText(text);
			if (!clean.trim()) return [''];
			return mono ? split(clean, size, max, bold, true) : flow([{text: clean, bold}], size, max, false).map(line => line.map(run => run.text).join(''));
		},
		wrapRuns: (runs, size, max) => flow(runs.map(run => ({...run, text: drawnText(run.text)})), size, max),
		show(text, size, helvetica, {bold = false, mono = false, placed = false} = {}) {
			let out = '';
			const clean = drawnText(text), line = placed || !(ARABIC.test(clean) || HEBREW.test(clean)) ? clean : onPaper([{text: clean}], isRightToLeft(clean)).map(run => run.text).join('');
			for (const {face, text: part} of runsOf(line, bold, mono)) {
				if (!face) {
					out += `/${helvetica} ${size} Tf (${[...part].map(char => {
						const byte = winAnsiByte(char);
						return byte < 0 ? '' : byte > 0x7e ? '\\' + byte.toString(8) : '\\()'.includes(char) ? '\\' + char : char;
					}).join('')}) Tj `;
					continue;
				}
				if (!face.box && face.face.tables.has('GPOS')) { out += `/${face.tag} ${size} Tf ` + marked(face.face, part, size); continue; }
				const glyphs = face.box ? [face.face.box(part)] : face.face.shape(part.replace(INVISIBLE, ''), size, true).glyphs;
				out += `/${face.tag} ${size} Tf <${glyphs.map(id => id.toString(16).padStart(4, '0')).join('')}> Tj `;
			}
			return out;
		},
		async write(pdf) {
			const entries = [];
			for (const {face, tag} of faces.values()) if (face.used.size) { for (const [glyph, letter] of face.used) face.used.set(glyph, plainLetter(letter)); entries.push([tag, await writePdfFace(pdf, face)]); }
			return entries;
		},
		boxed: () => [...new Set([...chosen.false, ...chosen.true].filter(([, face]) => face?.box).map(([cluster]) => cluster))],
	};
}

export async function deflateBytes(bytes) {
	return await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate'))).bytes();
}

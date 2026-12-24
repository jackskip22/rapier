// SPDX-License-Identifier: AGPL-3.0-only
import {unpackFonts} from '../draw/font-format.mjs';
import {houseFont} from '../draw/house.mjs';
import {PdfFace, writePdfFace} from '../kit/pdf-face.mjs';
import {JAPANESE_SLICES, KOREAN_SLICES} from './letter-slices.mjs';

const house = key => houseFont(key).faces.map(face => face.path);
export const LATIN_FACES = Object.freeze(['shell/fonts/carlito/Regular.woff2', 'shell/fonts/carlito/Bold.woff2']);
const FACES = Object.freeze({
	latin: {name: 'Carlito', paths: LATIN_FACES},
	hangul: {name: 'KIMM', paths: house('KIMM')},
	kana: {name: 'MPLUSU', paths: house('M PLUS U').slice(0, 1)},
	japanese: {name: 'NotoSansJP', slices: JAPANESE_SLICES},
	korean: {name: 'NotoSansKR', slices: KOREAN_SLICES},
});
export const SLICE_FACES = Object.freeze([...JAPANESE_SLICES, ...KOREAN_SLICES].map(([, path]) => path));
export const LETTER_FILES = Object.freeze(Object.values(FACES).flatMap(face => face.paths || face.slices.map(([, path]) => path)));
const HANGUL = /[\u1100-\u11ff\u3130-\u318f\ua960-\ua97f\uac00-\ud7ff]/u;
const CJK = /[\u2e80-\u312f\u3190-\u9fff\uf900-\ufaff\ufe30-\ufe4f\uff00-\uffef]|[\u{20000}-\u{3ffff}]/u;
const orderFor = char => HANGUL.test(char) ? ['hangul', 'korean', 'latin'] : CJK.test(char) ? ['kana', 'japanese', 'hangul', 'latin'] : ['latin', 'kana'];

const INVISIBLE = /[\u00ad\u034f\u061c\u180b-\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufe00-\ufe0f\ufeff]|[\u{e0000}-\u{e0fff}]/gu;
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;

const CP1252 = new Map([...'€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ'].map((char, index) => [char, 0x80 + index]).filter(([char]) => char.charCodeAt(0) > 0x9f));
export function winAnsiByte(char) {
	const code = char.codePointAt(0);
	return code >= 0x20 && code <= 0x7e || code >= 0xa1 && code <= 0xff ? code : CP1252.get(char) ?? -1;
}

const segmenter = typeof Intl === 'object' && typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('en', {granularity: 'grapheme'}) : null;
const clustersOf = text => /^[\x20-\x7e]*$/.test(text) || !segmenter ? [...text] : Array.from(segmenter.segment(text), part => part.segment);

export function drawnText(text) {
	return String(text ?? '').replace(/[^\uf900-\ufaff\u{2f800}-\u{2fa1f}]+/gu, part => part.normalize('NFC')).replace(/[\u00a0\u2000-\u200a\u202f\u205f]/g, ' ').replace(/\t/g, '    ').replace(CONTROL, '');
}

function helveticaWidth(char, bold) {
	if ('ilI.,:;\'|! '.includes(char)) return bold ? 0.31 : 0.28;
	if ('MW@%'.includes(char)) return bold ? 0.88 : 0.84;
	if (char >= 'A' && char <= 'Z') return bold ? 0.69 : 0.65;
	return bold ? 0.56 : 0.52;
}

const NO_START = /^[、。，．・：；？！ー゛゜ヽヾゝゞ々’”）〕］｝〉》」』】｠〙〗ぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮヵヶ,.:;?!)\]}%]/u;
const NO_END = /[‘“（〔［｛〈《「『【｟〘〖([{]$/u;

async function readFace(path) {
	const response = await fetch(new URL(path, document.baseURI));
	if (!response.ok) throw new Error('font_unavailable');
	return new Uint8Array(await response.arrayBuffer());
}
const files = new Map();
function faceBytes(path, read) {
	if (!files.has(path)) {
		const pending = Promise.resolve().then(() => read(path)).then(unpackFonts).then(fonts => fonts[0]);
		files.set(path, pending);
		pending.catch(() => files.delete(path));
	}
	return files.get(path);
}
let reader = readFace;
export function setLetterReader(read) { reader = read || readFace; files.clear(); }

export const SIGNATURE_FONT_WORDS = 'Couldn’t load the font. Check your connection and try again.';

export async function lettersFor(texts, prefix = 'L') {
	const need = {false: new Set(), true: new Set()};
	for (const item of texts) {
		const {text, bold = false} = typeof item === 'string' ? {text: item} : item;
		for (const cluster of clustersOf(drawnText(text))) if ([...cluster].some(char => winAnsiByte(char) < 0)) need[bold].add(cluster);
	}
	const faces = new Map();
	const load = async (key, bold, cluster = '') => {
		const font = FACES[key], heavy = bold && font.paths?.length > 1;
		const id = font.slices ? font.slices.findLast(([first]) => first <= cluster.codePointAt(0))?.[1] : font.paths[heavy ? 1 : 0];
		if (!id) return null;
		if (!faces.has(id)) {
			let bytes;
			try { bytes = await faceBytes(id, reader); }
			catch (cause) { throw Object.assign(new Error(SIGNATURE_FONT_WORDS), {code: 'font_unavailable', cause}); }
			faces.set(id, {face: new PdfFace(bytes, font.name + (heavy ? '-Bold' : '')), tag: prefix + faces.size, thicken: false});
		}
		return {...faces.get(id), thicken: bold && !heavy};
	};
	const covers = (face, cluster) => { const drawn = cluster.replace(INVISIBLE, ''); return drawn && [...drawn].every(char => face.glyph(char.codePointAt(0))); };
	const chosen = {false: new Map(), true: new Map()};
	let latin = false;
	for (const bold of [false, true]) for (const cluster of need[bold]) {
		if (!cluster.replace(INVISIBLE, '')) { chosen[bold].set(cluster, null); continue; }
		let found = null;
		for (const key of orderFor(cluster)) {
			const candidate = await load(key, bold, cluster);
			if (candidate && covers(candidate.face, cluster)) { found = {...candidate, key}; break; }
		}
		if (found?.key === 'latin' && /\p{L}/u.test(cluster)) latin = true;
		chosen[bold].set(cluster, found || {...await load('latin', bold), box: true});
	}
	const plain = {false: latin ? await load('latin', false) : null, true: latin && (need[true].size || texts.some(item => item?.bold)) ? await load('latin', true) : null};

	const runsOf = (text, bold = false, mono = false) => {
		const runs = [];
		for (const cluster of clustersOf(text)) {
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
	return {
		width,
		wrap(text, size, max, {bold = false, mono = false} = {}) {
			const clean = drawnText(text);
			if (!clean.trim()) return [''];
			if (mono) return split(clean, size, max, bold, true);
			const pieces = [];
			for (const [word] of clean.matchAll(/\s+|\S+/g)) {
				if (/^\s/.test(word)) { pieces.push({text: word, space: true}); continue; }
				let current = '', previous = '';
				for (const cluster of CJK.test(word) ? clustersOf(word) : [word]) {
					if (current && (CJK.test(cluster) || CJK.test(previous)) && !NO_START.test(cluster) && !NO_END.test(previous)) { pieces.push({text: current}); current = ''; }
					current += cluster; previous = cluster;
				}
				pieces.push({text: current});
			}
			const lines = [];
			let line = '', used = 0;
			for (const piece of pieces) {
				const w = width(piece.text, size, bold);
				if (piece.space) { if (line) { line += piece.text; used += w; } continue; }
				if (line && used + w > max) { lines.push(line.trimEnd()); line = ''; used = 0; }
				if (w > max) {
					const parts = split(piece.text, size, max, bold, false);
					line = parts.pop(); lines.push(...parts); used = width(line, size, bold);
					continue;
				}
				line += piece.text; used += w;
			}
			if (line.trim()) lines.push(line.trimEnd());
			return lines;
		},
		show(text, size, helvetica, {bold = false, mono = false} = {}) {
			let out = '';
			for (const {face, text: part} of runsOf(drawnText(text), bold, mono)) {
				if (!face) {
					out += `/${helvetica} ${size} Tf (${[...part].map(char => {
						const byte = winAnsiByte(char);
						return byte < 0 ? '' : byte > 0x7e ? '\\' + byte.toString(8) : '\\()'.includes(char) ? '\\' + char : char;
					}).join('')}) Tj `;
					continue;
				}
				const glyphs = face.box ? [face.face.box(part)] : face.face.shape(part.replace(INVISIBLE, ''), size, true).glyphs;
				out += `/${face.tag} ${size} Tf ${face.thicken ? `2 Tr ${(size * 0.03).toFixed(3)} w ` : ''}<${glyphs.map(id => id.toString(16).padStart(4, '0')).join('')}> Tj ${face.thicken ? '0 Tr ' : ''}`;
			}
			return out;
		},
		async write(pdf) {
			const entries = [];
			for (const {face, tag} of faces.values()) if (face.used.size) entries.push([tag, await writePdfFace(pdf, face)]);
			return entries;
		},
		boxed: () => [...new Set([...chosen.false, ...chosen.true].filter(([, face]) => face?.box).map(([cluster]) => cluster))],
	};
}

export async function deflateBytes(bytes) {
	if (typeof CompressionStream !== 'function') return null;
	return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
}

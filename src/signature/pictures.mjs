// SPDX-License-Identifier: AGPL-3.0-only
import {parseLayout} from '../spec/md-layout.mjs';

const ENTITIES = Object.fromEntries([['amp', '&'], ['lt', '<'], ['gt', '>'], ['quot', '"'], ['apos', "'"],
	...'nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml'.split(' ').map((name, at) => [name, String.fromCharCode(160 + at)]),
	...((names, letters) => names.map((name, at) => [name, letters[at]]))('OElig oelig Scaron scaron Yuml fnof circ tilde Alpha Beta Gamma Delta Epsilon Zeta Eta Theta Iota Kappa Lambda Mu Nu Xi Omicron Pi Rho Sigma Tau Upsilon Phi Chi Psi Omega alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigmaf sigma tau upsilon phi chi psi omega thetasym upsih piv ensp emsp thinsp zwnj zwj lrm rlm ndash mdash lsquo rsquo sbquo ldquo rdquo bdquo dagger Dagger bull hellip permil prime Prime lsaquo rsaquo oline frasl euro image weierp real trade alefsym larr uarr rarr darr harr crarr lArr uArr rArr dArr hArr forall part exist empty nabla isin notin ni prod sum minus lowast radic prop infin ang and or cap cup int there4 sim cong asymp ne equiv le ge sub sup nsub sube supe oplus otimes perp sdot lceil rceil lfloor rfloor lang rang loz spades clubs hearts diams'.split(' '),
		'ŒœŠšŸƒˆ˜ΑΒΓΔΕΖΗΘΙΚΛΜΝΞΟΠΡΣΤΥΦΧΨΩαβγδεζηθικλμνξοπρςστυφχψωϑϒϖ\u2002\u2003\u2009\u200c\u200d\u200e\u200f–—‘’‚“”„†‡•…‰′″‹›‾⁄€ℑ℘ℜ™ℵ←↑→↓↔↵⇐⇑⇒⇓⇔∀∂∃∅∇∈∉∋∏∑−∗√∝∞∠∧∨∩∪∫∴∼≅≈≠≡≤≥⊂⊃⊄⊆⊇⊕⊗⊥⋅⌈⌉⌊⌋〈〉◊♠♣♥♦'), ['nbsp', ' '], ['shy', '']]);
const OLD_WINDOWS = new TextDecoder('windows-1252');
export const decodeEntities = text => text.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z][a-z0-9]*));/gi, (whole, dec, hex, name) => {
	if (name) return Object.hasOwn(ENTITIES, name) ? ENTITIES[name] : whole;
	const code = dec ? Number(dec) : parseInt(hex, 16);
	return code > 127 && code < 160 ? OLD_WINDOWS.decode(new Uint8Array([code])) : code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
});

const LOOK = /<\/?(?:abbr|b|cite|code|em|font|i|ins|kbd|mark|q|small|span|strong|sub|sup|u|var)(?:\s+(?:style|class|dir|lang|color|face|size)\s*=\s*(?:"[^"<>]*"|'[^'<>]*'))*\s*>/gi;
const RAISED = '⁰¹²³⁴⁵⁶⁷⁸⁹';
export const withoutLook = text => text.replace(/<sup>([^<]*)<\/sup>/gi, (_, raised) => /^\d+$/.test(raised) ? raised.replace(/\d/g, digit => RAISED[digit]) : '^' + raised).replace(/<\/?(?:s|del|strike)>/gi, '~~').replace(/<br\s*\/?>/gi, ' ').replace(LOOK, '');

const PIECE = /(`+)(?!`).+?(?<!`)\1(?!`)|(?<!\\)!\[((?:\\.|[^\]\\])*)\](?:\[([^\]]*)\]|\(\s*(?:<([^>]*)>|([^\s)<][^\s)]*))(?:\s([^)]*))?\))(?:\s*(<!--md-layout:v1[^>]*-->))?|<img\b[^>]*>/gi;
const KEPT = /^data:image\/(?:png|jpe?g|gif|webp|avif|jxl|svg\+xml)[;,]/i;
const label = text => String(text).trim().replace(/\s+/g, ' ').toUpperCase();
export const writtenWords = text => decodeEntities(String(text ?? '').replace(/\\([!-/:-@[-`{-~])/g, '$1')).trim();

export function pictureSources(markdown) {
	const sources = new Map();
	sources.titles = new Map();
	for (const [, name, url, title] of String(markdown || '').matchAll(/^ {0,3}\[([^\]\n]+)\]:[ \t]*<?([^\s>]+)>?(.*)$/gm)) if (!sources.has(label(name))) { sources.set(label(name), url); sources.titles.set(label(name), title); }
	return sources;
}

export function splitPictures(text, sources) {
	const line = String(text ?? ''), parts = [];
	let from = 0;
	for (const found of line.matchAll(PIECE)) {
		if (found[1]) continue;
		const html = found[2] === undefined, attr = name => new RegExp('\\s' + name + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s"\'>]+))', 'i').exec(found[0])?.slice(1).find(value => value !== undefined);
		const url = html ? writtenWords(attr('src')) : found[3] === undefined ? writtenWords(found[4] ?? found[5]) : sources.get(label(found[3] || found[2]));
		if (url === undefined) continue;
		const note = found[7] ? parseLayout(found[7]) : null, layout = note || {}, raw = found[7] && !note ? found[0].slice(0, -found[7].length) : found[0], named = html || found[3] === undefined ? '' : label(found[3] || found[2]);
		const title = writtenWords(html ? attr('title') : named ? sources.titles?.get(named) : found[6]).replace(/^(["'(])(.*)["')]$/s, '$2'), wide = /^(\d+(?:\.\d+)?)%$/.exec(html ? attr('width') ?? '' : '');
		const [, name, px] = /^(.*?)(?:\|(\d{1,5})(?:x\d{1,5})?)?$/s.exec(html ? writtenWords(attr('alt')) : writtenWords(found[2]));
		if (found.index > from) parts.push(line.slice(from, found.index));
		parts.push({raw, label: named, alt: name, title, url, kept: KEPT.test(url), width: layout.width ?? (wide ? Number(wide[1]) : null), px: Number(px || (/^\d+(?:px)?$/.test(html ? attr('width') ?? '' : '') ? parseInt(attr('width'), 10) : 0)), x: layout.x ?? 0, align: layout.align || ''});
		from = found.index + raw.length;
	}
	if (from < line.length) parts.push(line.slice(from));
	return parts;
}

export const pictureName = ({alt, url, kept}) => [alt, kept ? '' : url].filter(Boolean).join(' ') || url.slice(0, url.search(/[;,]/)).replace(/^data:/, '');

let reader = null;
export function setPictureReader(read) { reader = read; }
export async function readPicture(url) { try { return await reader?.(url) || null; } catch (_) { return null; } }

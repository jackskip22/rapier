// SPDX-License-Identifier: AGPL-3.0-only
import {heicItems, readBox, tag4, u16be, u32be} from './jxl/v7/heic-items.mjs';
import {formatOf} from '../jxl/formats.mjs';
import {turnOf} from './turn.mjs';

export const isHeic = bytes => formatOf(bytes)?.id === 'heic';

function* boxes(bytes, from, to) {
	for (let at = from, box; box = readBox(bytes, at, to); at = box.end) yield box;
}
function validIcc(icc) {
	return icc.length >= 132 && u32be(icc, 0) === icc.length && tag4(icc, 36) === 'acsp' && ['RGB ', 'GRAY'].includes(tag4(icc, 16)) ? icc : null;
}

export function parseHeicMeta(bytes) {
	const out = {primaryId: null, bitDepth: 8, icc: null, nclx: null, turned: false, size: null}, props = [], owned = new Map();
	const meta = [...boxes(bytes, 0, bytes.length)].find(box => box.type === 'meta' && box.body + 4 <= box.end);
	if (!meta) return out;
	for (const {type, body, end} of boxes(bytes, meta.body + 4, meta.end)) {
		if (type === 'pitm' && body + 6 <= end) out.primaryId = !bytes[body] ? u16be(bytes, body + 4) : body + 8 <= end ? u32be(bytes, body + 4) : null;
		else if (type === 'iprp') for (const list of boxes(bytes, body, end)) {
			if (list.type === 'ipco') props.push(...boxes(bytes, list.body, list.end));
			if (list.type !== 'ipma' || list.body + 8 > list.end) continue;
			const long = bytes[list.body] > 0, wide = bytes[list.body + 3] & 1;
			for (let at = list.body + 8, left = u32be(bytes, list.body + 4); left > 0 && at + (long ? 5 : 3) <= list.end; left--) {
				const id = long ? u32be(bytes, at) : u16be(bytes, at), mine = owned.get(id) ?? [];
				at += long ? 4 : 2;
				for (let n = bytes[at++]; n > 0 && at + wide < list.end; n--, at += 1 + wide) mine.push(wide ? u16be(bytes, at) & 0x7fff : bytes[at] & 0x7f);
				owned.set(id, mine);
			}
		}
	}
	const own = owned.get(out.primaryId)?.map(n => props[n - 1]).filter(Boolean), told = own?.length ? own : props, first = type => own?.find(prop => prop.type === type);
	const cut = first('clap'), whole = first('ispe'), turn = first('irot'), word = (box, n) => u32be(bytes, box.body + 4 * n);
	const [width, height] = cut && cut.body + 16 <= cut.end ? [word(cut, 0) / word(cut, 1), word(cut, 2) / word(cut, 3)] : whole && whole.body + 12 <= whole.end ? [word(whole, 1), word(whole, 2)] : [0, 0];
	if (width >= 1 && height >= 1) out.size = turn && bytes[turn.body] & 1 ? {width: height, height: width} : {width, height};
	for (const {type, body, end} of told) {
		out.turned ||= type === 'irot' || type === 'imir';
		if (type === 'hvcC' && body + 19 <= end) out.bitDepth = Math.max(out.bitDepth, (bytes[body + 17] & 7) + 8, (bytes[body + 18] & 7) + 8);
		else if (type === 'pixi' && body + 5 <= end) out.bitDepth = Math.min(16, Math.max(out.bitDepth, ...bytes.subarray(body + 5, Math.min(end, body + 5 + bytes[body + 4]))));
		else if (type === 'colr' && body + 4 <= end) {
			const kind = tag4(bytes, body);
			if (kind === 'prof' || kind === 'rICC') out.icc ??= validIcc(bytes.slice(body + 4, end));
			else if (kind === 'nclx' && body + 11 <= end) out.nclx ??= {primaries: u16be(bytes, body + 4), transfer: u16be(bytes, body + 6), matrix: u16be(bytes, body + 8), fullRange: bytes[body + 10] > 127};
		}
	}
	return out;
}

export function heicCicp(bytes) {
	const {nclx} = parseHeicMeta(bytes);
	if (!nclx) return null;
	const colorSpace = {1: 'srgb', 2: 'srgb', 5: 'srgb', 6: 'srgb', 9: 'rec2020', 11: 'display-p3', 12: 'display-p3'}[nclx.primaries];
	const transferFunction = {1: 'srgb', 2: 'srgb', 6: 'srgb', 8: 'linear', 13: 'srgb', 14: 'srgb', 15: 'srgb', 16: 'pq', 18: 'hlg'}[nclx.transfer];
	return colorSpace && transferFunction && !(colorSpace === 'srgb' && transferFunction === 'srgb') ? {colorSpace, transferFunction} : null;
}

export function heicMetadata(bytes) {
	const out = {exif: null, xmp: null}, items = heicItems(bytes);
	if (!items) return out;
	const others = ([id]) => items.describes.get(id)?.includes(items.primaryId) ? 0 : 1;
	for (const [id, kind] of [...items.kinds].sort((a, b) => others(a) - others(b))) {
		const parts = kind === 'picture' || out[kind] ? null : items.partsOf(id);
		if (!parts?.length) continue;
		const data = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
		let at = 0;
		for (const part of parts) { data.set(part, at); at += part.length; }
		if (kind === 'xmp') { out.xmp = data; continue; }
		let from = data.length > 12 ? 4 + u32be(data, 0) : 0;
		if (tag4(data, from) === 'Exif') from += 6;
		if (['II*\0', 'MM\0*'].includes(tag4(data, from))) out.exif = data.subarray(from);
	}
	return out;
}

export const heicTurn = bytes => parseHeicMeta(bytes).turned ? 1 : turnOf(heicMetadata(bytes).exif);
export function heicSize(bytes) {
	const {size} = parseHeicMeta(bytes);
	return size && heicTurn(bytes) > 4 ? {width: size.height, height: size.width} : size;
}

// SPDX-License-Identifier: AGPL-3.0-only
import {isoBoxes, box} from './meta.mjs';
import {cropPixels} from './large-photo.mjs';

const TOLD = /hdrgm:|HDRGainMap|urn:iso:std:iso:ts:21496/;
const boxOf = (file, name) => { for (const [type, from, to] of isoBoxes(file, 12, file.length)) if (type === name) return file.subarray(from, to); return null; };

export async function gainMapOf(jpeg, {whole = null, crop = null, scale = 1, fidelity, effort, codec, signal}) {
	if (!TOLD.test(new TextDecoder('latin1').decode(jpeg))) return null;
	const held = boxOf(whole || await codec('recompress', jpeg.slice(), {effort: 1, gainMap: true}, {signal}), 'jhgm');
	if (!held) return null;
	const view = new DataView(held.buffer, held.byteOffset, held.byteLength);
	let at = 3 + view.getUint16(1);
	at += 1 + held[at];
	at += 4 + view.getUint32(at);
	let {data, width, height} = await codec('decode', held.slice(at), {format: 'uint8', colorSpace: 'original'}, {signal});
	if (crop) ({data, width, height} = cropPixels({data, width, height}, crop));
	const side = Math.max(1, Math.round(Math.max(width, height) * scale)), map = {data, width, height}, work = {signal};
	const made = side < Math.max(width, height) ? await codec('variants', map, {outputs: [{[width >= height ? 'width' : 'height']: side, fidelity}], effort: Math.min(effort, 7)}, work)
		: await codec('encode', map, {fidelity, effort: Math.min(effort, 7)}, work);
	const bare = made[0] === 0xFF ? made : boxOf(made, 'jxlc');
	return bare && box('jhgm', held.subarray(0, at), bare);
}

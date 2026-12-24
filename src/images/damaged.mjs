// SPDX-License-Identifier: AGPL-3.0-only
import {canBeClear, pictureBroken} from './whole-picture.mjs';

const damaged = () => Object.assign(new Error('This picture is damaged and can\u2019t be converted.'), {code: 'IMAGE_DAMAGED'});
export async function refuseBroken(file) {
	if (pictureBroken(new Uint8Array(await file.arrayBuffer()))) throw damaged();
}
export async function refuseEmpty(file) {
	if (!canBeClear(new Uint8Array(await file.arrayBuffer()))) throw damaged();
}

let known = false;
export function checkCanvas() {
	if (known) return;
	const canvas = document.createElement('canvas'), colours = [[200, 40, 40], [40, 160, 60], [50, 70, 190], [230, 210, 60]];
	canvas.width = colours.length; canvas.height = 1;
	const context = canvas.getContext('2d', {willReadFrequently: true});
	if (context) {
		colours.forEach((colour, at) => { context.fillStyle = 'rgb(' + colour + ')'; context.fillRect(at, 0, 1, 1); });
		const {data} = context.getImageData(0, 0, colours.length, 1);
		known = colours.every((colour, at) => [...colour, 255].every((value, part) => Math.abs(value - data[at * 4 + part]) <= 8));
	}
	if (!known) throw new Error('Image conversion is unavailable.');
}

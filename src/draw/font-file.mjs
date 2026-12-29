// SPDX-License-Identifier: AGPL-3.0-only
import {fontUnavailable} from './house.mjs';

const SITE = 'https://rapier.website/';
export async function readFontFile(path) {
	let cause;
	for (const base of globalThis.location?.protocol === 'file:' ? [SITE] : [new URL(globalThis.RAPIER_FONT_BASE ?? '', document.baseURI), SITE]) try {
		let response = await fetch(new URL(path, base));
		if (!response.ok && base === SITE) response = await fetch(new URL(path, base), {cache: 'reload'});
		if (response.ok) return new Uint8Array(await response.arrayBuffer());
	} catch (error) { cause = error; }
	throw fontUnavailable(cause);
}

export const exportFontFile = async path => globalThis.__rapierServerRenderHost === true || /^(?:android|ios|native)$/.test(globalThis.RapierPlatform?.environment?.id) ? null : readFontFile(path);

// SPDX-License-Identifier: AGPL-3.0-only
import {readFileSync} from 'node:fs';
export const DRAW_CORE_FILES = Object.freeze(['draw/door.js', 'draw/reader.js']);
export const drawSource = (root = new URL('../../', import.meta.url)) =>
	[...DRAW_CORE_FILES, 'draw/draw-document.js', 'draw/draw.js'].map(file => readFileSync(new URL(file, root), 'utf8')).join('\n');
export function handDocument(ctx, root = new URL('../../', import.meta.url)) {
	const handoff = /globalThis\.RapierDrawDocument = Object\.freeze\(\{([\s\S]*?)\}\);/.exec(readFileSync(new URL('draw/draw-document.js', root), 'utf8'))?.[1];
	if (!handoff) throw new Error('draw/draw-document.js no longer hands Drawing its owners as globalThis.RapierDrawDocument');
	ctx.RapierDrawDocument ??= Object.freeze(Object.fromEntries([...handoff.matchAll(/(\w+):\s*(?:\(\.\.\.args\)\s*=>\s*)?(_\w+)/g)]
		.map(([, key, name]) => [key, (...args) => typeof ctx[name] === 'function' ? ctx[name](...args) : undefined])));
}

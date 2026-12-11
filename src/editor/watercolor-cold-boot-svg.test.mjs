// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';

const engineSrc = readFileSync(new URL('./engine.js', import.meta.url), 'utf8');
const at = engineSrc.indexOf('async function _rapierOpenSvgBlob(');
assert.ok(at > 0, '_rapierOpenSvgBlob exists');
const openSvgSrc = engineSrc.slice(at, engineSrc.indexOf('\n}\n', at) + 3);

test('cold-boot SVG open awaits the Drawing part before checking the painting recipe', async () => {
	const toasts = [], payloads = [];
	let partLoaded = false;
	const ctx = vm.createContext({
		Blob, File, RAPIER_VECTOR_MIME: 'image/svg+xml',
		window: {RapierPlatform: {environment: {id: 'android', app: 'watercolor', native: true}}},
		RapierDrawCore: undefined,
		RapierTextCodec: {readDocumentRecord: async blob => ({text: await blob.text(), bom: false, encoding: 'utf-8', bytes: new Uint8Array()})},
		_rapierDrawPart: {state: {open: false, session: 1}, holdWatercolorOpen: () => () => {}},
		_rapierDrawOffered: () => true,
		_rapierPartReady: async id => {
			if (id !== 'drawing') return false;
			partLoaded = true;
			ctx.RapierDrawCore = {_rapierDrawReadRecipeFromSVGText: () => ({version: 1, shapes: [{id: 's1'}]})};
			return true;
		},
		showToast: (msg, kind) => toasts.push({msg, kind}),
		_rapierDocumentReadError: e => String(e),
		rapierOpenPlatformPayload: async payload => { payloads.push(payload); return true; },
	});
	ctx.globalThis = ctx;
	vm.runInContext(openSvgSrc, ctx);
	const res = await ctx._rapierOpenSvgBlob(new Blob(['<svg id="saved-painting"/>'], {type: 'image/svg+xml'}), 'Painting.svg', {}, {name: 'Painting.svg', path: 'content://paintings/Painting.svg', documentAuthority: 'auth-boot', nativeIntakeId: 1});
	assert.equal(partLoaded, true);
	assert.equal(res, true);
	assert.deepEqual(toasts, []);
	assert.equal(payloads.length, 1);
	assert.equal(payloads[0].name, 'Painting.svg');
});

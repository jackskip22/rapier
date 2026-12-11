// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';

const engineSrc = readFileSync(new URL('./engine.js', import.meta.url), 'utf8');
const at = engineSrc.indexOf('async function _rapierOpenSvgBlob(');
assert.ok(at > 0, '_rapierOpenSvgBlob exists');
const openSvgSrc = engineSrc.slice(at, engineSrc.indexOf('\n}\n', at) + 3);

test('Windows Watercolor opens a saved Painting.svg as its bound document and refuses a non-painting SVG untouched', async () => {
	const runCase = async ({platformId, svgText, hasRecipe}) => {
		const toasts = [], payloads = [];
		let held = 0, released = 0, surfaceCalls = 0;
		const ctx = vm.createContext({
			Blob, File, RAPIER_VECTOR_MIME: 'image/svg+xml',
			_rapierUiAndroid: () => platformId === 'android',
			window: {RapierPlatform: {environment: {id: platformId, app: 'watercolor', native: true}}},
			RapierDrawCore: {_rapierDrawReadRecipeFromSVGText: () => hasRecipe ? {version: 1, shapes: []} : null},
			RapierTextCodec: {readDocumentRecord: async blob => ({text: await blob.text(), bom: false, encoding: 'utf-8', bytes: new Uint8Array()})},
			_rapierDrawPart: {state: {open: true, session: 7}, holdWatercolorOpen: () => { held++; return () => { released++; }; }, surface: () => { surfaceCalls++; }},
			_rapierDrawOffered: () => true,
			_rapierPartReady: async () => true,
			showToast: (msg, kind) => toasts.push({msg, kind}),
			_rapierDocumentReadError: e => String(e),
			rapierOpenPlatformPayload: async payload => { payloads.push(payload); return true; },
		});
		ctx.globalThis = ctx;
		vm.runInContext(openSvgSrc, ctx);
		const name = hasRecipe ? 'Painting.svg' : 'icon.svg';
		const res = await ctx._rapierOpenSvgBlob(new Blob([svgText], {type: 'image/svg+xml'}), name, {}, {name, path: 'C:\\Paintings\\' + name, documentAuthority: 'auth-1', nativeIntakeId: 101});
		return {res, toasts, payloads, held, released, surfaceCalls};
	};
	const opened = await runCase({platformId: 'windows', svgText: '<svg id="painting"/>', hasRecipe: true});
	assert.equal(opened.res, true);
	assert.equal(opened.surfaceCalls, 0);
	assert.equal(opened.held, 1);
	assert.equal(opened.released, 1);
	assert.equal(opened.payloads.length, 1);
	assert.equal(opened.payloads[0].name, 'Painting.svg');
	assert.equal(opened.payloads[0].transient, undefined);
	const refused = await runCase({platformId: 'windows', svgText: '<svg><circle/></svg>', hasRecipe: false});
	assert.equal(refused.res, false);
	assert.deepEqual(refused.toasts, [{msg: 'Not a painting.', kind: 'info'}]);
	assert.equal(refused.payloads.length, 0);
});

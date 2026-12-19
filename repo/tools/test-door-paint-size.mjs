// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {encode} from '../images/jxl/v7/still.mjs';
import {configureHostedPaintRaster, HOSTED_PAINT_PIXELS} from '../mcp/paint-raster.mjs';
import {decodePaintRaster, configurePaintRasterDecoder} from '../images/paint-raster.mjs';

const painting = async (width, height) => {
	const data = new Uint8Array(width * height * 4);
	for (let at = 0; at < data.length; at += 4) { data[at] = 200; data[at + 1] = 120; data[at + 2] = 40; data[at + 3] = 255; }
	const result = await encode({data, width, height}, {fidelity: 'exact', effort: 1});
	return 'data:image/jxl;base64,' + Buffer.from(result.bytes).toString('base64');
};

test('a painting at the hosted limit opens; one pixel column more is refused by name before decoding', async t => {
	configureHostedPaintRaster(readFileSync(new URL('../tools/vendor/jxl-oxide/jxl_oxide_wasm_bg.wasm', import.meta.url)));
	t.after(() => configurePaintRasterDecoder(null));
	assert.equal(HOSTED_PAINT_PIXELS, 2048 * 1024);
	const fits = await decodePaintRaster(await painting(2048, 1024));
	assert.deepEqual([fits.width, fits.height, [...fits.data.subarray(0, 4)]], [2048, 1024, [200, 120, 40, 255]]);
	await assert.rejects(decodePaintRaster(await painting(2049, 1024)), error => error.code === 'paint_too_large_for_server');
	await assert.rejects(decodePaintRaster(await painting(1024, 2049)), error => error.code === 'paint_too_large_for_server');
});

test('the agent is told why, and that the person\'s editor opens it', async () => {
	const source = readFileSync(new URL('../agent/kernel.mjs', import.meta.url), 'utf8');
	assert.match(source, /paint_too_large_for_server: 'This painting is larger than Rapier\\'s server opens \(about 2 megapixels\)\. An editor on the person\\'s device opens it, such as Rapier\\'s view in this chat or editor_url\./);
	for (const path of ["return ['paint_raster_decoder_unavailable', 'paint_too_large_for_server'].includes(error?.code)",
		"'paint_layer_full','paint_too_large_for_server'", "error?.code === 'paint_too_large_for_server' ? 'refused' : 'invalid'"]) assert.ok(source.includes(path), path);
});

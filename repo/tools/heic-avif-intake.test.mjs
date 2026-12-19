// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {heldRecoveryFixture} from './witnesses/_held-recovery-cells.mjs';
import {declarations, engineURL} from './check-satellite-support.mjs';
import * as assets from '../images/assets.mjs';
import {recompress} from '../images/jxl/v7/jpeg.mjs';
import {productionParser} from './witnesses/_markdown-standard-lib.mjs';

const seedJpeg = new Uint8Array(readFileSync(new URL('./witnesses/fixtures/w7-flower.jpg', import.meta.url)));
const seedInfo = assets.inspectRaster(seedJpeg);
const seedJxlPromise = recompress(seedJpeg).then(r => r.bytes);

function box(type, ...parts) {
	const body = Buffer.concat(parts), head = Buffer.alloc(8);
	head.writeUInt32BE(8 + body.length, 0); head.write(type, 4, 'ascii');
	return Buffer.concat([head, body]);
}
function makeHeifHeader(brand, width, height) {
	const ftyp = box('ftyp', Buffer.from(brand + '\0\0\0\0mif1' + brand, 'binary'));
	const pitm = box('pitm', Buffer.from([0, 0, 0, 0, 0, 1]));
	const ispeBody = Buffer.alloc(12); ispeBody.writeUInt32BE(width, 4); ispeBody.writeUInt32BE(height, 8);
	const ipco = box('ipco', box('ispe', ispeBody));
	const ipma = box('ipma', Buffer.from([0, 0, 0, 0, 0, 0, 0, 1, 0, 1, 1, 0x81]));
	const meta = box('meta', Buffer.from([0, 0, 0, 0]), pitm, box('iprp', ipco, ipma));
	return new Uint8Array(Buffer.concat([ftyp, meta]));
}
function createIntakeHarness(bytes, filename, mime, decodeImpl) {
	const f = heldRecoveryFixture('unused'), c = f.context;
	f.rows.clear();
	const dialog = new AbortController();
	let form, inserted = null;
	const inert = {addEventListener() {}, getAttribute: () => 'false'};
	const inputs = [{...inert, value: 'Phone Picture'}, {...inert, checked: false}, {...inert, querySelectorAll: () => []}];
	c.document.createElement = () => ({nodeName: 'CANVAS', width: 0, height: 0, getContext: () => ({
		drawImage() {},
		getImageData: (_x, _y, w, h) => ({data: new Uint8ClampedArray(w * h * 4).fill(140)}),
	})});
	Object.assign(c, {
		_rapierDecodeRaster: decodeImpl,
		Uint8Array, Uint8ClampedArray, AbortController, DOMException, File, Blob,
		_rapierEmbed: {active: false}, _rapierUserMutationBlocked: () => false,
		_rapierJxlEncoderPresent: () => true, _rapierDefaultImageProfile: () => 'jxl',
		_rapierProgressOpen: () => ({set() {}, end() {}}),
		RapierImageAssets: assets, RapierPreferences: {read: () => 'jxl', write() {}},
		_openFieldDialog(options) { form = options; return {inputs, advanced: inert, signal: dialog.signal}; },
		RapierEmbeddedImages: {
			async codec(_op, _input, _opts, work) {
				work.signal?.throwIfAborted();
				return seedJxlPromise;
			},
			async prepare(result) { return result; },
			async insert(result, raw, _target, stamp) {
				if (!c._rapierMutationStampIsCurrent(stamp)) return false;
				const next = await assets.appendAsset(c._rapierSourceText() + '\r\n' + raw + '\r\n', result.asset);
				inserted = result;
				c.rapier.document.source = c.RapierSourceStore.create(next.source);
				return true;
			},
		},
	});
	const source = readFileSync(engineURL, 'utf8');
	vm.runInContext(declarations(source, ['_rapierReadImageFileBytes', '_rapierReadRasterFile', '_rapierNormaliseRaster',
		'_rapierImageDescription', '_rapierEscapeImageAlt', '_rapierPasteRasterImage']), c);
	vm.runInContext(declarations(readFileSync(new URL('../interchange/raster.js', import.meta.url), 'utf8'),
		['_rapierCanonicalImportedTransform']), c);
	const values = ['Phone Picture', false, 'full'];
	return {
		...f,
		open: () => c._rapierPasteRasterImage(new File([bytes], filename, {type: mime})),
		prepare: () => form.prepare(values, {signal: dialog.signal, status() {}}),
		commit: ready => form.onOk(values, ready),
		get inserted() { return inserted; },
	};
}

test('AVIF and HEIC pictures decode and embed through held-recovery intake instead of failing in keepOriginal with RASTER_SIGNATURE', async () => {
	productionParser();
	const {width: W, height: H} = seedInfo;
	const avif = createIntakeHarness(makeHeifHeader('avif', W, H), 'camera.avif', 'image/avif', async () => ({width: W, height: H, close() {}}));
	assert.equal(await avif.open(), true);
	const ready = await avif.prepare();
	assert.ok(ready?.asset, 'AVIF prepared an embeddable asset');
	assert.equal(avif.rows.size, 1, 'converted AVIF asset is parked in held recovery until durable commit');
	await avif.commit(ready);
	assert.ok(avif.inserted, 'AVIF inserted into document');
	assert.equal(avif.rows.size, 0, 'held recovery retired after durable commit');
	const heicOk = createIntakeHarness(makeHeifHeader('heic', W, H), 'photo.heic', 'image/heic', async () => ({width: W, height: H, close() {}}));
	assert.equal(await heicOk.open(), true);
	const heicReady = await heicOk.prepare();
	await heicOk.commit(heicReady);
	assert.ok(heicOk.inserted, 'HEIC inserted when host decodes HEIC');
	const heicUnsupported = createIntakeHarness(makeHeifHeader('heic', W, H), 'photo.heic', 'image/heic', async () => { throw new Error('decode failed'); });
	assert.equal(await heicUnsupported.open(), true);
	await assert.rejects(() => heicUnsupported.prepare(), {code: 'IMAGE_UNREADABLE'});
});

// SPDX-License-Identifier: AGPL-3.0-only
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {deflateSync} from 'node:zlib';
import {metadataOf, withMetadata} from '../jxl/meta.mjs';
import {avifColors, embeddedProfile} from '../jxl/profile.mjs';
import {crc32} from '../images/crc32.mjs';
import * as C from '../jxl/convert.mjs';

const enc = s => new TextEncoder().encode(s);
const dec = b => new TextDecoder().decode(b);
const u16be = n => Uint8Array.of(n >>> 8 & 255, n & 255);
const u32be = n => Uint8Array.of(n >>> 24 & 255, n >>> 16 & 255, n >>> 8 & 255, n & 255);
const cat = (...parts) => {
	const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
	let at = 0;
	for (const p of parts) { out.set(p, at); at += p.length; }
	return out;
};
const box = (type, ...parts) => {
	const body = cat(...parts);
	return cat(u32be(8 + body.length), enc(type), body);
};
const fullBox = (type, version, flags, ...parts) => box(type, Uint8Array.of(version, flags >>> 16 & 255, flags >>> 8 & 255, flags & 255), ...parts);

function makeSampleTiff() {
	const buf = new Uint8Array(120);
	const dv = new DataView(buf.buffer);
	buf[0] = 0x49; buf[1] = 0x49;
	dv.setUint16(2, 42, true);
	dv.setUint32(4, 8, true);
	dv.setUint16(8, 3, true);
	dv.setUint16(10, 0x010f, true); dv.setUint16(12, 2, true); dv.setUint32(14, 6, true); dv.setUint32(18, 54, true);
	dv.setUint16(22, 0x0112, true); dv.setUint16(24, 3, true); dv.setUint32(26, 1, true); dv.setUint16(30, 6, true);
	dv.setUint16(34, 0x8825, true); dv.setUint16(36, 4, true); dv.setUint32(38, 1, true); dv.setUint32(42, 64, true);
	dv.setUint32(46, 0, true);
	buf.set(enc('Apple\0'), 54);
	dv.setUint16(64, 2, true);
	dv.setUint16(66, 0x0001, true); dv.setUint16(68, 2, true); dv.setUint32(70, 2, true); buf[74] = 0x53; buf[75] = 0;
	dv.setUint16(78, 0x0002, true); dv.setUint16(80, 5, true); dv.setUint32(82, 3, true); dv.setUint32(86, 96, true);
	dv.setUint32(90, 0, true);
	dv.setUint32(96, 31, true); dv.setUint32(100, 1, true); dv.setUint32(104, 57, true); dv.setUint32(108, 1, true);
	return buf;
}

function pngChunk(type, data) {
	const t = enc(type), body = cat(t, data);
	return cat(u32be(data.length), body, u32be(crc32(body)));
}

test('metadataOf extracts Exif and XMP from HEIC/AVIF ISO-BMFF (mdat & idat) and blanks GPS when location is false', async () => {
	const tiff = makeSampleTiff();
	const exifPayload = cat(u32be(6), enc('Exif\0\0'), tiff);
	const xmpPayload = enc('<x:xmpmeta><rdf:Description xmp:CreatorTool="Camera" exif:GPSLatitude="31,57.14S"/></x:xmpmeta>');

	const ftyp = box('ftyp', enc('heic'), u32be(0), enc('mif1heic'));
	const infe1 = fullBox('infe', 2, 0, u16be(1), u16be(0), enc('hvc1'), Uint8Array.of(0));
	const infe2 = fullBox('infe', 2, 0, u16be(2), u16be(0), enc('Exif'), Uint8Array.of(0));
	const infe3 = fullBox('infe', 2, 0, u16be(3), u16be(0), enc('mime'), Uint8Array.of(0), enc('application/rdf+xml\0'));
	const iinf = fullBox('iinf', 0, 0, u16be(3), infe1, infe2, infe3);
	const idat = box('idat', xmpPayload);

	const makeIloc = exifFileOffset => fullBox('iloc', 1, 0,
		Uint8Array.of(0x44, 0x00),
		u16be(2),
		u16be(2), u16be(0), u16be(0), u16be(1), u32be(exifFileOffset), u32be(exifPayload.length),
		u16be(3), u16be(1), u16be(0), u16be(1), u32be(0), u32be(xmpPayload.length),
	);
	const meta0 = fullBox('meta', 0, 0, iinf, idat, makeIloc(0));
	const exifOffset = ftyp.length + meta0.length + 8;
	const heic = cat(ftyp, fullBox('meta', 0, 0, iinf, idat, makeIloc(exifOffset)), box('mdat', exifPayload));

	const kept = await metadataOf(heic, {location: true});
	assert.ok(kept?.exif, 'HEIC Exif extracted');
	assert.ok(kept?.xmp, 'HEIC XMP extracted');
	assert.equal(kept.removed, false);
	assert.equal(new DataView(kept.exif.buffer, kept.exif.byteOffset, kept.exif.byteLength).getUint16(30, true), 1, 'Exif orientation reset to 1');
	assert.equal(kept.exif[74], 0x53, 'GPS latitude ref preserved when location:true');
	assert.match(dec(kept.xmp), /exif:GPSLatitude="31,57.14S"/);

	const stripped = await metadataOf(heic, {location: false});
	assert.ok(stripped?.exif && stripped?.xmp);
	assert.equal(stripped.removed, true, 'GPS removal reported');
	assert.equal(stripped.exif[54], 0x41, 'Camera Make Apple preserved');
	assert.equal(stripped.exif[74], 0, 'Exif GPS latitude ref zeroed');
	assert.equal(stripped.exif[96], 0, 'Exif GPS latitude value zeroed');
	assert.doesNotMatch(dec(stripped.xmp), /GPSLatitude/);
	assert.match(dec(stripped.xmp), /xmp:CreatorTool="Camera"/);
});

test('avifColors and embeddedProfile select the primary item (pitm + ipma) when multiple colr boxes exist', () => {
	const ftyp = box('ftyp', enc('heic'), u32be(0), enc('mif1heic'));
	const pitm = fullBox('pitm', 0, 0, u16be(1));
	const colrP3 = box('colr', enc('nclx'), u16be(12), u16be(13), u16be(1), Uint8Array.of(0x80));
	const colrSrgb = box('colr', enc('nclx'), u16be(1), u16be(13), u16be(1), Uint8Array.of(0x80));
	const ipco = box('ipco', colrSrgb, colrP3);
	const ipma = fullBox('ipma', 0, 0, u32be(2),
		u16be(2), Uint8Array.of(1, 1),
		u16be(1), Uint8Array.of(1, 2),
	);
	const heicNclx = cat(ftyp, fullBox('meta', 0, 0, pitm, box('iprp', ipco, ipma)));
	assert.deepEqual(avifColors(heicNclx), {colorSpace: 'display-p3', transferFunction: 'srgb'});

	const makeFakeIcc = (space, marker) => {
		const icc = new Uint8Array(140);
		icc.set(u32be(140), 0);
		icc.set(enc(space), 16);
		icc[132] = marker;
		return icc;
	};
	const iccThumb = makeFakeIcc('GRAY', 0x11), iccMain = makeFakeIcc('RGB ', 0x22);
	const ipcoProf = box('ipco', box('colr', enc('prof'), iccThumb), box('colr', enc('prof'), iccMain));
	const heicProf = cat(ftyp, fullBox('meta', 0, 0, pitm, box('iprp', ipcoProf, ipma)));
	const gotIcc = embeddedProfile(heicProf);
	assert.ok(gotIcc, 'primary item ICC profile selected');
	assert.equal(gotIcc[132], 0x22);
});

test('metadataOf reads deflate-compressed PNG iTXt XMP chunks', async () => {
	const sig = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
	const ihdr = pngChunk('IHDR', cat(u32be(1), u32be(1), Uint8Array.of(8, 2, 0, 0, 0)));
	const rawXmp = enc('<x:xmpmeta><rdf:Description xmp:Rating="5" exif:GPSLongitude="115,51.6E"/></x:xmpmeta>');
	const itxt = pngChunk('iTXt', cat(enc('XML:com.adobe.xmp\0'), Uint8Array.of(1, 0, 0, 0), new Uint8Array(deflateSync(rawXmp))));
	const iend = pngChunk('IEND', new Uint8Array(0));
	const png = cat(sig, ihdr, itxt, iend);

	const meta = await metadataOf(png, {location: false});
	assert.ok(meta?.xmp, 'compressed iTXt XMP extracted');
	assert.equal(meta.removed, true);
	assert.match(dec(meta.xmp), /xmp:Rating="5"/);
	assert.doesNotMatch(dec(meta.xmp), /GPSLongitude/);
});

test('convertBack preserves Exif and XMP into output PNG chunks and honors location:false', async t => {
	const saved = {
		images: globalThis.RapierEmbeddedImages,
		assets: globalThis.RapierImageAssets,
		doc: globalThis.document,
		imageData: globalThis.ImageData,
	};
	const sig = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
	const basePng = cat(
		sig,
		pngChunk('IHDR', cat(u32be(1), u32be(1), Uint8Array.of(8, 6, 0, 0, 0))),
		pngChunk('IDAT', new Uint8Array(deflateSync(Uint8Array.of(0, 255, 0, 0, 255)))),
		pngChunk('IEND', new Uint8Array(0)),
	);
	globalThis.RapierImageAssets = {inspectJPEGXL: () => ({width: 1, height: 1, reconstruction: false})};
	globalThis.RapierEmbeddedImages = {whenJxlDisplayKnown: async () => false};
	globalThis.ImageData = class { constructor(d, w, h) { this.data = d; this.width = w; this.height = h; } };
	globalThis.document = {
		createElement: () => ({
			width: 0, height: 0,
			getContext: () => ({putImageData() {}}),
			toBlob: cb => cb(new Blob([basePng], {type: 'image/png'})),
		}),
	};
	t.after(() => {
		globalThis.RapierEmbeddedImages = saved.images;
		globalThis.RapierImageAssets = saved.assets;
		globalThis.document = saved.doc;
		globalThis.ImageData = saved.imageData;
	});

	const bare = Uint8Array.of(0xff, 0x0a, 0x00, 0x10, 0xb0, 0x00, 0x48, 0x80, 0x4b, 0x00);
	const tiff = makeSampleTiff();
	const xmp = enc('<x:xmpmeta><rdf:Description xmp:CreatorTool="Rapier" exif:GPSLatitude="31,57.14S"/></x:xmpmeta>');
	const jxlWithMeta = withMetadata(bare, {exif: tiff, xmp});

	const codec = async op => {
		assert.equal(op, 'decode');
		return {width: 1, height: 1, data: Uint8Array.of(255, 0, 0, 255)};
	};

	const kept = await C.convert(new File([jxlWithMeta], 'shot.jxl', {type: 'image/jxl'}), {location: true, complete: async () => {}, codec});
	const keptPng = new Uint8Array(await kept.blob.arrayBuffer());
	const roundKeep = await metadataOf(keptPng, {location: true});
	assert.ok(roundKeep?.exif && roundKeep?.xmp, 'output PNG carries eXIf and iTXt XMP');
	assert.equal(roundKeep.exif[54], 0x41, 'Make Apple survived JXL -> PNG roundtrip');
	assert.equal(roundKeep.exif[74], 0x53, 'GPS survived JXL -> PNG roundtrip when location:true');
	assert.match(dec(roundKeep.xmp), /GPSLatitude/);

	const clean = await C.convert(new File([jxlWithMeta], 'shot.jxl', {type: 'image/jxl'}), {location: false, complete: async () => {}, codec});
	assert.equal(clean.located, true, 'convertBack reports located:true when GPS was stripped');
	const cleanPng = new Uint8Array(await clean.blob.arrayBuffer());
	const roundClean = await metadataOf(cleanPng, {location: true});
	assert.ok(roundClean?.exif && roundClean?.xmp);
	assert.equal(roundClean.exif[54], 0x41);
	assert.equal(roundClean.exif[74], 0, 'GPS stripped on JXL -> PNG when location:false');
	assert.doesNotMatch(dec(roundClean.xmp), /GPSLatitude/);
});

test('metadataOf resets XMP tiff:Orientation attribute and element to 1 alongside Exif TIFF Orientation when pixels are rotated upright', async () => {
	const enc = s => new TextEncoder().encode(s);
	const tiff = Uint8Array.of(
		0x49, 0x49, 0x2A, 0x00, 0x08, 0x00, 0x00, 0x00,
		0x01, 0x00,
		0x12, 0x01, 0x03, 0x00, 0x01, 0x00, 0x00, 0x00, 0x06, 0x00, 0x00, 0x00,
		0x00, 0x00, 0x00, 0x00
	);
	const exifPayload = new Uint8Array(6 + tiff.length);
	exifPayload.set(enc('Exif\0\0'), 0);
	exifPayload.set(tiff, 6);
	const xmpStr = '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:tiff="http://ns.adobe.com/tiff/1.0/" tiff:Orientation="6"><tiff:Orientation>8</tiff:Orientation></rdf:Description></rdf:RDF></x:xmpmeta>';
	const xmpHdr = enc('http://ns.adobe.com/xap/1.0/\0');
	const xmpBody = enc(xmpStr);
	const xmpPayload = new Uint8Array(xmpHdr.length + xmpBody.length);
	xmpPayload.set(xmpHdr, 0);
	xmpPayload.set(xmpBody, xmpHdr.length);
	const seg = payload => {
		const len = payload.length + 2;
		const out = new Uint8Array(2 + len);
		out[0] = 0xFF; out[1] = 0xE1; out[2] = len >> 8; out[3] = len & 0xFF;
		out.set(payload, 4);
		return out;
	};
	const s1 = seg(exifPayload), s2 = seg(xmpPayload);
	const jpeg = new Uint8Array(2 + s1.length + s2.length + 2);
	jpeg[0] = 0xFF; jpeg[1] = 0xD8;
	jpeg.set(s1, 2);
	jpeg.set(s2, 2 + s1.length);
	jpeg[jpeg.length - 2] = 0xFF; jpeg[jpeg.length - 1] = 0xD9;

	const meta = await metadataOf(jpeg, {location: true});
	assert.ok(meta?.exif && meta?.xmp);
	assert.equal(meta.exif[18], 1, 'Exif TIFF Orientation reset to 1');
	const outXmp = new TextDecoder().decode(meta.xmp);
	assert.equal(outXmp.length, xmpStr.length, 'XMP packet byte length preserved');
	assert.match(outXmp, /tiff:Orientation="1"/);
	assert.match(outXmp, /<tiff:Orientation>1<\/tiff:Orientation>/);
	assert.doesNotMatch(outXmp, /tiff:Orientation="[2-8]"/);
});

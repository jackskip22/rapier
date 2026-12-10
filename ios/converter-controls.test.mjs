// SPDX-License-Identifier: MIT
// Unit tests for EngineWeb/encoder.mjs converter parity helpers:
// Quality number, Effort clamping, Size limit metadata headroom, Longer side linear-light resize plan,
// and in-place EXIF / XMP GPS removal keeping exact JPEG segment lengths.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  blankTiffLocation,
  blankXmpLocationBytes,
  blankXmpLocationString,
  buildFidelity,
  formatLimitWords,
  metadataBoxOverhead,
  normalizeTiffOrientation,
  resolveEncodePlan,
  stripJpegLocationInPlace,
  syncTiffDimensions,
  unwrapVariantsResult,
} from './JPEGXL/EngineWeb/encoder.mjs';

function makeLittleEndianTiffWithOrientationAndGPS({ orientation = 6, includeGPS = true } = {}) {
  // Layout:
  // 0..7:   TIFF header ("II", 42, IFD0 @ 8)
  // 8..9:   IFD0 count (1 or 2)
  // 10..21: Entry 0 = Orientation (0x0112, SHORT=3, count=1, value=orientation)
  // 22..33: Entry 1 = GPSInfo (0x8825, LONG=4, count=1, offset=40) [when includeGPS]
  // nextIFD (4 bytes)
  // 40..69: GPS IFD (count=2, GPSVersionID inline, GPSLatitude RATIONAL*3 @ 70..93)
  const buf = new Uint8Array(96);
  const dv = new DataView(buf.buffer);
  buf[0] = 0x49;
  buf[1] = 0x49;
  dv.setUint16(2, 42, true);
  dv.setUint32(4, 8, true);

  const ifd0Count = includeGPS ? 2 : 1;
  dv.setUint16(8, ifd0Count, true);

  // Entry 0: Orientation
  dv.setUint16(10, 0x0112, true);
  dv.setUint16(12, 3, true);
  dv.setUint32(14, 1, true);
  dv.setUint16(18, orientation, true);

  if (includeGPS) {
    // Entry 1: GPS IFD pointer -> offset 40
    dv.setUint16(22, 0x8825, true);
    dv.setUint16(24, 4, true);
    dv.setUint32(26, 1, true);
    dv.setUint32(30, 40, true);

    // GPS IFD at 40: 2 entries
    dv.setUint16(40, 2, true);
    // GPSVersionID (tag 0, BYTE=1, count=4, inline 2.3.0.0)
    dv.setUint16(42, 0x0000, true);
    dv.setUint16(44, 1, true);
    dv.setUint32(46, 4, true);
    buf.set([2, 3, 0, 0], 50);

    // GPSLatitude (tag 2, RATIONAL=5, count=3 -> 24 bytes at offset 70)
    dv.setUint16(54, 0x0002, true);
    dv.setUint16(56, 5, true);
    dv.setUint32(58, 3, true);
    dv.setUint32(62, 70, true);
    dv.setUint32(66, 0, true);

    // Non-zero latitude coordinate payload at 70..93
    for (let i = 70; i < 94; i++) buf[i] = 0x2a;
  }

  return buf;
}

function wrapFakeJPEGWithExifAndXmp(tiffBytes, xmpString) {
  const enc = new TextEncoder();
  const exifHead = enc.encode('Exif\0\0');
  const app1ExifPayloadLen = 2 + exifHead.length + tiffBytes.length;

  const xmpHead = enc.encode('http://ns.adobe.com/xap/1.0/\0');
  const xmpBody = enc.encode(xmpString);
  const app1XmpPayloadLen = 2 + xmpHead.length + xmpBody.length;

  const out = new Uint8Array(2 + 2 + app1ExifPayloadLen + 2 + app1XmpPayloadLen + 2);
  let pos = 0;
  out[pos++] = 0xff;
  out[pos++] = 0xd8;

  // APP1 Exif
  out[pos++] = 0xff;
  out[pos++] = 0xe1;
  out[pos++] = (app1ExifPayloadLen >>> 8) & 0xff;
  out[pos++] = app1ExifPayloadLen & 0xff;
  out.set(exifHead, pos);
  pos += exifHead.length;
  out.set(tiffBytes, pos);
  pos += tiffBytes.length;

  // APP1 XMP
  out[pos++] = 0xff;
  out[pos++] = 0xe1;
  out[pos++] = (app1XmpPayloadLen >>> 8) & 0xff;
  out[pos++] = app1XmpPayloadLen & 0xff;
  out.set(xmpHead, pos);
  pos += xmpHead.length;
  out.set(xmpBody, pos);
  pos += xmpBody.length;

  out[pos++] = 0xff;
  out[pos++] = 0xd9;
  return out;
}

test('buildFidelity maps 1..99 to lossy quality and 100 or exact to lossless exact', () => {
  assert.deepEqual(buildFidelity({}), { quality: 90 });
  assert.deepEqual(buildFidelity({ quality: 95 }), { quality: 95 });
  assert.deepEqual(buildFidelity({ quality: 73 }), { quality: 73 });
  assert.equal(buildFidelity({ quality: 100 }), 'exact');
  assert.equal(buildFidelity({ fidelity: 'exact' }), 'exact');
});

test('formatLimitWords matches web converter size limit labels', () => {
  assert.equal(formatLimitWords(100_000), '100 KB');
  assert.equal(formatLimitWords(250_000), '250 KB');
  assert.equal(formatLimitWords(500_000), '500 KB');
  assert.equal(formatLimitWords(1_000_000), '1 MB');
  assert.equal(formatLimitWords(2_000_000), '2 MB');
});

test('resolveEncodePlan enforces Longer side without upscaling, subtracts metadata room, and clamps effort 10 to 9 for fit/variants', () => {
  // Smaller than Longer side -> never upscaled, effort 10 preserved when no budget or resize
  const untouched = resolveEncodePlan({
    srcWidth: 768,
    srcHeight: 512,
    longerSide: 1920,
    maxBytes: 0,
    metadataOverhead: 200,
    fidelity: { quality: 90 },
    effort: 10,
  });
  assert.equal(untouched.resize, false);
  assert.equal(untouched.sized, null);
  assert.equal(untouched.effort, 10);

  // Larger landscape -> width capped at Longer side, effort 10 clamped to 9
  const landscape = resolveEncodePlan({
    srcWidth: 4032,
    srcHeight: 3024,
    longerSide: 1280,
    maxBytes: 250_000,
    metadataOverhead: 1_000,
    fidelity: { quality: 85 },
    effort: 10,
  });
  assert.equal(landscape.resize, true);
  assert.deepEqual(landscape.sized, { width: 1280 });
  assert.equal(landscape.hasBudget, true);
  assert.equal(landscape.room, 249_000);
  assert.deepEqual(landscape.fitFidelity, { quality: 85 });
  assert.equal(landscape.effort, 9);

  // Larger portrait -> height capped at Longer side
  const portrait = resolveEncodePlan({
    srcWidth: 3024,
    srcHeight: 4032,
    longerSide: 640,
    maxBytes: 0,
    fidelity: 'exact',
    effort: 7,
  });
  assert.equal(portrait.resize, true);
  assert.deepEqual(portrait.sized, { height: 640 });
  assert.equal(portrait.effort, 7);

  // Metadata larger than budget throws JXL_TARGET with human-readable limit
  assert.throws(
    () =>
      resolveEncodePlan({
        srcWidth: 1000,
        srcHeight: 800,
        maxBytes: 100_000,
        metadataOverhead: 100_500,
      }),
    (err) => err.code === 'JXL_TARGET' && err.message === 'Cannot fit under 100 KB.',
  );
});

test('metadataBoxOverhead matches ISO BMFF container + Exif + xml box headers', () => {
  assert.equal(metadataBoxOverhead({}), 0);
  const rawTiff = makeLittleEndianTiffWithOrientationAndGPS({ includeGPS: false });
  assert.equal(metadataBoxOverhead({ exif: rawTiff }), 12 + 20 + 8 + 12 + rawTiff.byteLength);

  const prefixed = new Uint8Array(4 + rawTiff.byteLength);
  prefixed.set(rawTiff, 4);
  assert.equal(metadataBoxOverhead({ exif: prefixed, xmp: '<x/>' }), 12 + 20 + 8 + (8 + prefixed.byteLength) + (8 + 4));
});

test('blankTiffLocation, normalizeTiffOrientation, and stripJpegLocationInPlace blank GPS in place while preserving length and camera tags', () => {
  const tiff = makeLittleEndianTiffWithOrientationAndGPS({ orientation: 6, includeGPS: true });
  normalizeTiffOrientation(tiff);
  assert.equal(tiff[18], 1);
  assert.equal(tiff[19], 0);

  const xmp = '<x:xmpmeta><rdf:Description exif:DateTimeOriginal="2026-12-01" exif:GPSLatitude="31,57.1S"><exif:GPSLongitude>115,51.6E</exif:GPSLongitude></rdf:Description></x:xmpmeta>';
  const jpeg = wrapFakeJPEGWithExifAndXmp(tiff, xmp);

  const stripped = stripJpegLocationInPlace(jpeg);
  assert.equal(stripped.removed, true);
  assert.equal(stripped.bytes.byteLength, jpeg.byteLength, 'In-place JPEG GPS blanking must preserve exact segment length');

  const decodedText = new TextDecoder().decode(stripped.bytes);
  assert.ok(decodedText.includes('DateTimeOriginal="2026-12-01"'), 'Camera/date XMP stays intact');
  assert.ok(!decodedText.includes('31,57.1S'), 'XMP GPS attribute removed');
  assert.ok(!decodedText.includes('115,51.6E'), 'XMP GPS element removed');

  // Second pass finds nothing left to remove
  const second = stripJpegLocationInPlace(stripped.bytes);
  assert.equal(second.removed, false);

  // String & byte XMP helpers agree
  const strRes = blankXmpLocationString(xmp);
  assert.equal(strRes.removed, true);
  assert.equal(strRes.text.length, xmp.length);
  const xmpBytes = new TextEncoder().encode(xmp);
  assert.equal(blankXmpLocationBytes(xmpBytes), true);
  assert.equal(blankTiffLocation(makeLittleEndianTiffWithOrientationAndGPS({ includeGPS: false })), false);
});

test('unwrapVariantsResult handles array and object return shapes', () => {
  const item = { bytes: new Uint8Array([0xff, 0x0a]), width: 640, height: 427 };
  assert.equal(unwrapVariantsResult([item]), item);
  assert.equal(unwrapVariantsResult({ outputs: [item] }), item);
  assert.equal(unwrapVariantsResult({ variants: [item] }), item);
  assert.equal(unwrapVariantsResult(item), item);
});

test('encoder.mjs auto decode format selects uint16 for >8-bit headers and uint8 for 8-bit headers', async () => {
	const src = (await import('node:fs')).readFileSync(new URL('./JPEGXL/EngineWeb/encoder.mjs', import.meta.url), 'utf8');
	assert.match(src, /if \(format === 'auto'\)/);
	assert.match(src, /hdrBits > 8 \? 'uint16' : 'uint8'/);
});

test('syncTiffDimensions updates IFD0 and ExifSubIFD width and height in place across II and MM endianness', () => {
  for (const little of [true, false]) {
    const buf = new Uint8Array(128);
    const dv = new DataView(buf.buffer);
    buf[0] = little ? 0x49 : 0x4d;
    buf[1] = little ? 0x49 : 0x4d;
    dv.setUint16(2, 42, little);
    dv.setUint32(4, 8, little);

    // IFD0 at 8: 3 entries (ImageWidth=0x0100 SHORT 1, ImageLength=0x0101 LONG 1, ExifIFD=0x8769 LONG -> 64)
    dv.setUint16(8, 3, little);
    dv.setUint16(10, 0x0100, little);
    dv.setUint16(12, 3, little);
    dv.setUint32(14, 1, little);
    dv.setUint16(18, 4032, little);

    dv.setUint16(22, 0x0101, little);
    dv.setUint16(24, 4, little);
    dv.setUint32(26, 1, little);
    dv.setUint32(30, 3024, little);

    dv.setUint16(34, 0x8769, little);
    dv.setUint16(36, 4, little);
    dv.setUint32(38, 1, little);
    dv.setUint32(42, 64, little);

    // ExifSubIFD at 64: 2 entries (PixelXDimension=0xa002 LONG 1, PixelYDimension=0xa003 SHORT 1)
    dv.setUint16(64, 2, little);
    dv.setUint16(66, 0xa002, little);
    dv.setUint16(68, 4, little);
    dv.setUint32(70, 1, little);
    dv.setUint32(74, 1, little);

    dv.setUint16(78, 0xa003, little);
    dv.setUint16(80, 3, little);
    dv.setUint32(82, 1, little);
    dv.setUint16(86, 1, little);

    const prefixed = new Uint8Array(4 + buf.byteLength);
    prefixed.set(buf, 4);
    const updated = syncTiffDimensions(prefixed, 1536, 2048);
    assert.equal(updated, true);
    assert.equal(prefixed.byteLength, 132);

    const outDv = new DataView(prefixed.buffer, 4);
    assert.equal(outDv.getUint16(18, little), 1536);
    assert.equal(outDv.getUint32(30, little), 2048);
    assert.equal(outDv.getUint32(74, little), 1536);
    assert.equal(outDv.getUint16(86, little), 2048);
  }
});

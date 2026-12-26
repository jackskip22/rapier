// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { stagePlace } from './stage-place.mjs';
import {
  buildFidelity,
  executeJob,
  SIZE_LIMIT_MAX_BYTES,
  SIZE_LIMIT_MIN_BYTES,
  formatLimitWords,
  parseByteLimit,
  metadataBoxOverhead,
  normalizeTiffOrientation,
  resolveEncodePlan,
  syncTiffDimensions,
  unwrapVariantsResult,
} from './JPEGXL/EngineWeb/encoder.mjs';

function makeLittleEndianTiffWithOrientationAndGPS({ orientation = 6, includeGPS = true } = {}) {
  const buf = new Uint8Array(96);
  const dv = new DataView(buf.buffer);
  buf[0] = 0x49;
  buf[1] = 0x49;
  dv.setUint16(2, 42, true);
  dv.setUint32(4, 8, true);

  const ifd0Count = includeGPS ? 2 : 1;
  dv.setUint16(8, ifd0Count, true);

  dv.setUint16(10, 0x0112, true);
  dv.setUint16(12, 3, true);
  dv.setUint32(14, 1, true);
  dv.setUint16(18, orientation, true);

  if (includeGPS) {
    dv.setUint16(22, 0x8825, true);
    dv.setUint16(24, 4, true);
    dv.setUint32(26, 1, true);
    dv.setUint32(30, 40, true);

    dv.setUint16(40, 2, true);
    dv.setUint16(42, 0x0000, true);
    dv.setUint16(44, 1, true);
    dv.setUint32(46, 4, true);
    buf.set([2, 3, 0, 0], 50);

    dv.setUint16(54, 0x0002, true);
    dv.setUint16(56, 5, true);
    dv.setUint32(58, 3, true);
    dv.setUint32(62, 70, true);
    dv.setUint32(66, 0, true);

    for (let i = 70; i < 94; i++) buf[i] = 0x2a;
  }

  return buf;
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

test('normalizeTiffOrientation turns a sideways Exif upright', () => {
  const tiff = makeLittleEndianTiffWithOrientationAndGPS({ orientation: 6, includeGPS: true });
  normalizeTiffOrientation(tiff);
  assert.equal(tiff[18], 1);
  assert.equal(tiff[19], 0);
});

test('Remove location leaves no place in a carried JPEG, whoever wrote it', async () => {
  stagePlace();
  const photo = readFileSync(new URL('./JPEGXL/DemoLibrary/IMG_4623.JPG', import.meta.url));
  const segment = (marker, ...parts) => { const body = Buffer.concat(parts.map((part) => Buffer.from(part))); return Buffer.concat([Buffer.from([0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 255]), body]); };
  const xmp = (inside) => `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" tiff:Model="KEEPCAM" ${inside}/></rdf:RDF></x:xmpmeta>`;
  const packet = (inside, as = 'utf8') => segment(0xe1, 'http://ns.adobe.com/xap/1.0/\0', Buffer.from(xmp(inside), as));
  const film = '\0\0\0\x18ftypmp42\0\0\0\0mp42isom\0\0\0\x2amoov\0\0\0\x22udta\0\0\0\x1a\xa9xyz\0\x12\x15\xc7+31.95+115.86/';
  const cases = {
    'exif:GPSLatitude': [packet('exif:GPSLatitude="31.95"')],
    'a DJI drone': [packet('drone-dji:GpsLatitude="+31.95" drone-dji:GpsLongtitude="+115.86"')],
    'a drone\'s plain names': [packet('drone-dji:Latitude="+31.95" drone-dji:Longitude="+115.86"')],
    'geo:lat': [packet('geo:lat="31.95" geo:long="115.86"')],
    'XMP in UTF-16': [packet('exif:GPSLatitude="31.95"', 'utf16le')],
    'an XMP city': [packet('photoshop:City="Perth"')],
    'an IPTC city': [segment(0xed, 'Photoshop 3.0\0', '8BIM', [4, 4, 0, 0, 0, 0, 0, 10, 0x1c, 2, 90, 0, 5], 'Perth')],
    'extended XMP': [segment(0xe1, 'http://ns.adobe.com/xmp/extension/\0' + '0'.repeat(32), [0, 0, 1, 0, 0, 0, 0, 0], xmp('exif:GPSLatitude="31.95"'))],
    'the film behind a motion photo': [Buffer.alloc(0), Buffer.from(film, 'latin1')],
  };
  const tells = (bytes) => /31\.95|115\.86|Perth/.test(Buffer.from(bytes).toString('latin1').replaceAll('\0', ''));
  const saved = { fetch: globalThis.fetch, postMessage: globalThis.postMessage }, files = new Map();
  let done;
  globalThis.postMessage = (message) => { if (message.type === 'done' || message.type === 'error') done = message; };
  globalThis.fetch = async (url, init) => {
    const key = String(url).replace(/^\.\/(?:in|out)\//, '');
    if (init?.body) { files.set(key, new Uint8Array(await new Response(init.body).arrayBuffer())); return new Response(null); }
    return files.has(key) ? new Response(files.get(key)) : new Response(null, { status: 404 });
  };
  try {
    for (const [name, [inside, behind = Buffer.alloc(0)]] of Object.entries(cases)) {
      const source = Buffer.concat([photo.subarray(0, 2), inside, photo.subarray(2), behind]);
      assert.ok(tells(source), name);
      files.set('photo', source);
      await executeJob({ id: 'photo', op: 'recompress', options: { effort: 1, removeLocation: true } });
      assert.equal(done.type, 'done', `${name}: ${done.message}`);
      assert.equal(done.meta.locationRemoved, true, name);
      files.set('back', files.get('photo/result'));
      assert.ok(!tells(files.get('back')), `${name}: the JPEG XL's own boxes`);
      await executeJob({ id: 'back', op: 'restore', options: {} });
      assert.equal(done.type, 'done', `${name}: ${done.message}`);
      assert.ok(!tells(files.get('back/result')), `${name}: the JPEG it gives back`);
    }
  } finally { Object.assign(globalThis, saved); }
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

test('parseByteLimit and formatLimitWords support arbitrary typed size limits from 1 KB to 1 GB across JS and Swift', async () => {
  assert.equal(SIZE_LIMIT_MIN_BYTES, 1_000);
  assert.equal(SIZE_LIMIT_MAX_BYTES, 1_000_000_000);
  assert.equal(parseByteLimit(''), 0);
  assert.equal(parseByteLimit('   '), 0);
  assert.equal(parseByteLimit('500'), 500_000);
  assert.equal(parseByteLimit('350 KB'), 350_000);
  assert.equal(parseByteLimit('1.5 MB'), 1_500_000);
  assert.equal(parseByteLimit('1,500 kb'), 1_500_000);
  assert.equal(parseByteLimit('.5 mb'), 500_000);
  assert.equal(parseByteLimit('1000 bytes'), 1_000);
  assert.equal(parseByteLimit('1 gb'), 1_000_000_000);
  assert.equal(parseByteLimit('999 b'), null);
  assert.equal(parseByteLimit('2 gb'), null);
  assert.equal(parseByteLimit('0'), null);
  assert.equal(parseByteLimit('abc'), null);

  assert.equal(formatLimitWords(1_500), '1.5 KB');
  assert.equal(formatLimitWords(350_000), '350 KB');
  assert.equal(formatLimitWords(1_500_000), '1.5 MB');
  assert.equal(formatLimitWords(1_250_000), '1.25 MB');
  assert.equal(formatLimitWords(1_000_000_000), '1000 MB');

  const fs = await import('node:fs');
  const prefsSrc = fs.readFileSync(new URL('./JPEGXL/UI/JXLConverterPreferences.swift', import.meta.url), 'utf8');
  const vmSrc = fs.readFileSync(new URL('./JPEGXL/UI/JXLConvertViewModel.swift', import.meta.url), 'utf8');
  const sheetSrc = fs.readFileSync(new URL('./JPEGXL/UI/JXLConvertSheet.swift', import.meta.url), 'utf8');
  assert.match(prefsSrc, /public enum JXLByteLimitParser: Sendable/);
  assert.match(prefsSrc, /public static let minBytes = 1_000/);
  assert.match(prefsSrc, /public static let maxBytes = 1_000_000_000/);
  assert.match(prefsSrc, /static let sizeLimitBytes = "jxlSizeLimitBytes"/);
  assert.match(vmSrc, /public func applyTypedSizeLimit\(_ words: String, persist: Bool = true\) -> Bool/);
  assert.match(sheetSrc, /TextField\("No limit", text: \$draftSizeLimit\)/);
  assert.match(sheetSrc, /\\\(identifierPrefix\)-size-limit-field/);
});

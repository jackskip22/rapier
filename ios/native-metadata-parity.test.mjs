import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { executeJob, extractJxlExifAndXmp, loadPlace } from './JPEGXL/EngineWeb/encoder.mjs';
import { stagePlace } from './stage-place.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const readText = (...parts) => readFileSync(join(here, ...parts), 'utf8');

function makeBox(type, ...parts) {
  const size = 8 + parts.reduce((n, p) => n + p.byteLength, 0);
  const out = new Uint8Array(size);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, size, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  let at = 8;
  for (const part of parts) {
    out.set(part, at);
    at += part.byteLength;
  }
  return out;
}

test('extractJxlExifAndXmp extracts and GPS-blanks container Exif and XMP, and Swift PNG convert-back embeds eXIf and iTXt', async () => {
  const sig = Uint8Array.of(0, 0, 0, 12, 0x4a, 0x58, 0x4c, 0x20, 0x0d, 0x0a, 0x87, 0x0a);
  const ftyp = makeBox('ftyp', Uint8Array.of(0x6a, 0x78, 0x6c, 0x20, 0, 0, 0, 0, 0x6a, 0x78, 0x6c, 0x20));
  const tiff = new Uint8Array(96);
  const dv = new DataView(tiff.buffer);
  tiff[0] = 0x49;
  tiff[1] = 0x49;
  dv.setUint16(2, 42, true);
  dv.setUint32(4, 8, true);
  dv.setUint16(8, 2, true);
  dv.setUint16(10, 0x0112, true);
  dv.setUint16(12, 3, true);
  dv.setUint32(14, 1, true);
  dv.setUint16(18, 6, true);
  dv.setUint16(22, 0x8825, true);
  dv.setUint16(24, 4, true);
  dv.setUint32(26, 1, true);
  dv.setUint32(30, 40, true);
  dv.setUint16(40, 1, true);
  dv.setUint16(42, 0x0002, true);
  dv.setUint16(44, 5, true);
  dv.setUint32(46, 3, true);
  dv.setUint32(50, 64, true);
  for (let i = 64; i < 88; i++) tiff[i] = 0x33;

  const exifBox = makeBox('Exif', new Uint8Array(4), tiff);
  const xmpXml = new TextEncoder().encode('<x:xmpmeta><rdf:Description exif:Make="Apple" exif:GPSLatitude="31,57S"/></x:xmpmeta>');
  const xmlBox = makeBox('xml ', xmpXml);
  const jxlc = makeBox('jxlc', Buffer.from('ff0a001010143702080601002c004b28154a214ac00a10c401', 'hex'));

  const container = new Uint8Array(sig.length + ftyp.length + exifBox.length + xmlBox.length + jxlc.length);
  let pos = 0;
  for (const part of [sig, ftyp, exifBox, xmlBox, jxlc]) {
    container.set(part, pos);
    pos += part.length;
  }

  const kept = await extractJxlExifAndXmp(container, { removeLocation: false });
  assert.ok(kept.exif);
  assert.equal(kept.exif[18], 1);
  assert.equal(kept.locationRemoved, false);
  assert.ok(new TextDecoder().decode(kept.xmp).includes('31,57S'));

  stagePlace();
  await loadPlace();
  const stripped = await extractJxlExifAndXmp(container, { removeLocation: true });
  assert.equal(stripped.locationRemoved, true);
  assert.ok(!new TextDecoder().decode(stripped.xmp).includes('31,57S'));
  assert.ok(new TextDecoder().decode(stripped.xmp).includes('exif:Make="Apple"'));

  const zipSwift = readText('JPEGXL', 'IO', 'JXLZipArchive.swift');
  const queueSwift = readText('JPEGXL', 'Queue', 'JXLConversionQueue.swift');
  const makerSwift = readText('JPEGXL', 'UI', 'JXLAnimationMakerModel.swift');
  assert.match(zipSwift, /public static func embedPNGMetadata\(into pngData: Data, exif: Data\?, xmp: Data\?\) -> Data/);
  assert.match(zipSwift, /makeChunk\(type: "eXIf"/);
  assert.match(zipSwift, /XML:com\.adobe\.xmp/);
  assert.match(queueSwift, /engine\.restoreJPEG\(jxlData, removeLocation: item\.options\.removeLocation\)/);
  assert.match(queueSwift, /engine\.decode\(jxlData, removeLocation: item\.options\.removeLocation\)/);
  assert.match(makerSwift, /resolveAnimationColorSpace\(/);
  assert.match(makerSwift, /extractContainerExifAndXMP\(at: url\)/);
});

function placedPhoto() {
  const app1 = (text, body) => {
    const name = new TextEncoder().encode(text);
    const size = 2 + name.length + body.length;
    return Uint8Array.of(0xff, 0xe1, size >> 8, size & 255, ...name, ...body);
  };
  const tiff = new Uint8Array(104);
  const dv = new DataView(tiff.buffer);
  tiff.set([0x49, 0x49, 42, 0, 8]);
  dv.setUint16(8, 2, true);
  [[10, 0x010f, 2, 6, 40], [22, 0x8825, 4, 1, 48]].forEach(([at, tag, type, count, value]) => {
    dv.setUint16(at, tag, true);
    dv.setUint16(at + 2, type, true);
    dv.setUint32(at + 4, count, true);
    dv.setUint32(at + 8, value, true);
  });
  tiff.set(new TextEncoder().encode('Apple'), 40);
  dv.setUint16(48, 2, true);
  [[50, 1, 2, 2, 0x53], [62, 2, 5, 3, 80]].forEach(([at, tag, type, count, value]) => {
    dv.setUint16(at, tag, true);
    dv.setUint16(at + 2, type, true);
    dv.setUint32(at + 4, count, true);
    dv.setUint32(at + 8, value, true);
  });
  [31, 57, 8].forEach((value, i) => { dv.setUint32(80 + i * 8, value, true); dv.setUint32(84 + i * 8, 1, true); });
  const small = Buffer.concat([Buffer.of(0xff, 0xd8), app1('Exif\0\0', tiff), Buffer.of(0xff, 0xda, 0, 2, 0x55, 0xff, 0xd9)]);
  const whole = new Uint8Array(134 + small.length);
  whole.set(tiff);
  whole.set(small, 134);
  const ends = new DataView(whole.buffer);
  ends.setUint32(34, 104, true);
  ends.setUint16(104, 2, true);
  [[106, 0x0201, 134], [118, 0x0202, small.length]].forEach(([at, tag, value]) => {
    ends.setUint16(at, tag, true);
    ends.setUint16(at + 2, 4, true);
    ends.setUint32(at + 4, 1, true);
    ends.setUint32(at + 8, value, true);
  });
  const caption = '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/" dc:source="At the lake"/></rdf:RDF></x:xmpmeta>';
  const photo = readFileSync(join(here, 'JPEGXL', 'DemoLibrary', 'IMG_4601.JPG'));
  const plain = [photo.subarray(0, 2)];
  for (let at = 2; ;) {
    const end = at + 2 + photo.readUInt16BE(at + 2);
    if (photo[at + 1] === 0xda) { plain.push(photo.subarray(at)); break; }
    if (photo[at + 1] !== 0xe1) plain.push(photo.subarray(at, end));
    at = end;
  }
  return new Uint8Array(Buffer.concat([plain[0], app1('Exif\0\0', whole), app1('http://ns.adobe.com/xap/1.0/\0', new TextEncoder().encode(caption)), ...plain.slice(1)]));
}

test('Save PNG takes along the Exif and XMP of a carried JPEG, without its place when asked', async (t) => {
  const staged = ['jpeg', 'decode', 'metadata'].map((name) => join(here, 'JPEGXL', 'EngineWeb', 'jpegxl', `${name}.mjs`));
  if (!staged.every(existsSync)) return t.skip('rapier-jxl modules not staged');
  stagePlace();
  const { recompress } = await import(staged[0]);
  const jpeg = placedPhoto();
  const { bytes: carried } = await recompress(jpeg, { effort: 3 });

  const saved = { postMessage: globalThis.postMessage, fetch: globalThis.fetch };
  t.after(() => Object.assign(globalThis, saved));
  for (const removeLocation of [false, true]) {
    const out = new Map();
    const messages = [];
    globalThis.postMessage = (message) => messages.push(message);
    globalThis.fetch = async (url, init) => {
      if (!init?.body) return new Response(carried);
      out.set(String(url).split('/').pop().split('?')[0], new Uint8Array(await new Response(init.body).arrayBuffer()));
      return new Response(null);
    };
    await executeJob({ id: 'png', op: 'decode', options: { removeLocation } });
    const { meta } = messages.find((message) => message.type === 'done') ?? assert.fail(JSON.stringify(messages));
    assert.equal(meta.hasExif, true);
    assert.equal(meta.hasXMP, true);
    assert.equal(meta.locationRemoved, removeLocation);
    const text = (part) => Buffer.from([...out].find(([key]) => key.includes(part))[1]).toString('latin1');
    assert.match(text('exif'), /Apple/);
    assert.match(text('xmp'), /At the lake/);
    const exif = Buffer.from([...out].find(([key]) => key.includes('exif'))[1]);
    const degrees = Buffer.alloc(8);
    degrees.writeUInt32LE(31, 0);
    degrees.writeUInt32LE(1, 4);
    assert.equal(exif.includes(degrees), !removeLocation, 'the place');
  }
});

test('a photo made smaller in bytes keeps its Exif and XMP in plain boxes, and nothing of its place when asked', async (t) => {
  const staged = ['jpeg', 'decode', 'metadata', 'max'].map((name) => join(here, 'JPEGXL', 'EngineWeb', 'jpegxl', `${name}.mjs`));
  if (!staged.every(existsSync)) return t.skip('rapier-jxl modules not staged');
  stagePlace();
  await loadPlace();
  const { inspect, carried } = await import(staged[2]);
  const saved = { postMessage: globalThis.postMessage, fetch: globalThis.fetch };
  t.after(() => Object.assign(globalThis, saved));
  const degrees = Uint8Array.of(31, 0, 0, 0, 1, 0, 0, 0, 57, 0, 0, 0, 1, 0, 0, 0);
  const convert = async (options) => {
    let file = null;
    const messages = [];
    globalThis.postMessage = (message) => messages.push(message);
    globalThis.fetch = async (url, init) => {
      if (!String(url).startsWith('./')) return saved.fetch(url, init);
      if (!init?.body) return new Response(placedPhoto());
      file = new Uint8Array(await new Response(init.body).arrayBuffer());
      return new Response(null);
    };
    await executeJob({ id: 'photo', op: 'encode', mime: 'image/jpeg', options: { quality: 85, effort: 3, webgpu: false, ...options } });
    const { meta } = messages.find((message) => message.type === 'done') ?? assert.fail(JSON.stringify(messages));
    const boxes = [];
    if (file[0] === 0) for (let at = 0, view = new DataView(file.buffer); at < file.length;) {
      const size = view.getUint32(at) || file.length - at;
      boxes.push(String.fromCharCode(...file.subarray(at + 4, at + 8)));
      at += size;
    }
    const held = file[0] === 0 ? (await inspect(file, { details: ['metadata'] })).metadata : { exif: [], xmp: [] };
    const other = carried && file[0] === 0 ? (await carried(file)).other ?? [] : [];
    const all = Buffer.concat([...held.exif, ...held.xmp, ...other.map((part) => part.data)].map((part) => Buffer.from(part)));
    return { meta, boxes, all };
  };
  const photo = readFileSync(join(here, 'JPEGXL', 'DemoLibrary', 'IMG_4601.JPG'));
  assert.ok(!photo.includes(degrees));
  for (const size of [{}, { sourceWidth: 4000, sourceHeight: 3000, longerSide: 320 }]) {
    const kept = await convert({ preserveMetadata: true, ...size });
    assert.ok(kept.boxes.includes('Exif') && kept.boxes.includes('xml ') && !kept.boxes.includes('brob'), kept.boxes.join());
    assert.ok(kept.all.includes(degrees) && kept.all.includes('Apple') && kept.all.includes('At the lake'));
    assert.equal(kept.meta.locationRemoved, false);
    const placeless = await convert({ preserveMetadata: true, removeLocation: true, ...size });
    assert.ok(!placeless.all.includes(degrees) && placeless.all.includes('Apple') && placeless.all.includes('At the lake'));
    assert.ok(!placeless.boxes.includes('brob'), placeless.boxes.join());
    assert.equal(placeless.meta.locationRemoved, true);
    const bare = await convert({ ...size });
    assert.ok(!bare.boxes.some((box) => ['Exif', 'xml ', 'brob', 'uuid'].includes(box)), bare.boxes.join());
  }
});

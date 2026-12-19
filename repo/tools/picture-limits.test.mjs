#!/usr/bin/env node
// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import {cp, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

import * as limits from '../images/limits.mjs';
import {IMAGE_LIMITS as SPEC_IMAGE_LIMITS, dataImage} from '../spec/md-assets.mjs';
import {IMAGE_LIMITS as KIT_IMAGE_LIMITS} from '../kit/assets.mjs';
import {inspectGIF} from '../images/gif.mjs';
import {createMediaPlayback} from '../images/playback.mjs';
import {inspectRaster, inspectHEIF} from '../images/raster.mjs';
import {htmlRuntimeSource} from '../spec/html-blocks.mjs';
import {LIMITS as EMBED_LIMITS, normalizeSettings, assetBytes} from '../packages/rapier-embed/contract.mjs';
import {embedWithContract, PICTURE_BYTES_LINE} from './sync-embed-contract.mjs';
import {checkPictureLimits, findPictureLimitCopiesInSource, REPO_ROOT} from './check-picture-limits.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..');

async function importRepoModule(relPath, {stubs = {}, forceStage = false, alsoImport = null} = {}) {
  if (!forceStage) {
    try {
      const main = await import(pathToFileURL(join(repoRoot, relPath)).href);
      if (!alsoImport) return main;
      const extra = {};
      for (const r of alsoImport) extra[r] = await import(pathToFileURL(join(repoRoot, r)).href);
      return {main, extra};
    } catch (error) {
      if (error?.code !== 'ERR_MODULE_NOT_FOUND') throw error;
    }
  }
  const stage = await mkdtemp(join(tmpdir(), 'rapier-mod-stage-'));
  try {
    const visited = new Set();
    const autoStubExports = new Map();
    async function copyGraph(rel) {
      const norm = rel.replaceAll('\\', '/');
      if (visited.has(norm) || Object.hasOwn(stubs, norm)) return;
      const src = join(repoRoot, norm);
      let code;
      try { code = await readFile(src, 'utf8'); } catch (e) { if (e?.code === 'ENOENT') return; throw e; }
      visited.add(norm);
      const dest = join(stage, norm);
      await mkdir(dirname(dest), {recursive: true});
      await writeFile(dest, code);
      const cleanCode = code.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '');
      const stmtRe = /(?:import|export)\s+(?:type\s+)?(\*|\{[^}]*\}|[A-Za-z_$][\w$]*(?:\s*,\s*\{[^}]*\})?)\s+from\s+['"](\.[^'"]+)['"]|import\s+['"](\.[^'"]+)['"]/g;
      for (const m of cleanCode.matchAll(stmtRe)) {
        const clause = m[1] || '', spec = m[2] || m[3];
        const child = resolve('/', dirname(norm), spec).slice(1);
        let exists = Object.hasOwn(stubs, child);
        if (!exists) {
          try { await readFile(join(repoRoot, child)); exists = true; } catch (_) {}
        }
        if (exists) {
          await copyGraph(child);
        } else {
          let set = autoStubExports.get(child);
          if (!set) { set = new Set(); autoStubExports.set(child, set); }
          if (/^\*\s*$/.test(clause.trim())) continue;
          const braces = /\{([^}]*)\}/.exec(clause);
          if (braces) {
            for (const part of braces[1].split(',')) {
              const tok = part.trim().split(/\s+as\s+/)[0].trim();
              if (tok) set.add(tok);
            }
          }
          const defMatch = /^([A-Za-z_$][\w$]*)/.exec(clause.trim());
          if (defMatch) set.add('default');
        }
      }
    }
    await copyGraph(relPath);
    for (const [missingRel, names] of autoStubExports) {
      if (Object.hasOwn(stubs, missingRel)) continue;
      const lines = [];
      for (const n of names) {
        if (n === 'default') lines.push('export default () => ({});');
        else lines.push(`export const ${n} = (..._a) => ({});`);
      }
      const dest = join(stage, missingRel);
      await mkdir(dirname(dest), {recursive: true});
      await writeFile(dest, lines.join('\n') + '\n');
    }
    for (const [stubRel, code] of Object.entries(stubs)) {
      const dest = join(stage, stubRel);
      await mkdir(dirname(dest), {recursive: true});
      await writeFile(dest, code);
    }
    const main = await import(pathToFileURL(join(stage, relPath)).href);
    if (!alsoImport) return main;
    const extra = {};
    for (const r of alsoImport) extra[r] = await import(pathToFileURL(join(stage, r)).href);
    return {main, extra};
  } finally {
    await rm(stage, {recursive: true, force: true});
  }
}

const OLD = Object.freeze({
  bytes: 16 * 1024 * 1024,
  sourceChars: 64 * 1024 * 1024,
  edge: 16384,
  assetPixels: 24_000_000,
  playbackPixels: 24_000_000,
  jpegXlEncodePixels: 40_000_000,
  keptJpegPixels: 64_000_000,
});

if (typeof Uint8Array.prototype.toBase64 !== 'function') {
  Uint8Array.prototype.toBase64 = function () {
    return Buffer.from(this.buffer, this.byteOffset, this.byteLength).toString('base64');
  };
}
if (typeof Uint8Array.prototype.setFromBase64 !== 'function') {
  Uint8Array.prototype.setFromBase64 = function (str) {
    const decoded = Buffer.from(str, 'base64');
    this.set(decoded);
    return {read: str.length, written: decoded.length};
  };
}

function minimalGifBytes(width, height) {
  return new Uint8Array([
    0x47, 0x49, 0x46, 0x38, 0x39, 0x61,
    width & 0xff, (width >>> 8) & 0xff,
    height & 0xff, (height >>> 8) & 0xff,
    0x80, 0x00, 0x00,
    0x00, 0x00, 0x00, 0xff, 0xff, 0xff,
    0x2c, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
    0x02, 0x02, 0x4c, 0x01, 0x00,
    0x3b,
  ]);
}

function minimalPngHeader(width, height) {
  const out = new Uint8Array(33);
  out.set([137, 80, 78, 71, 13, 10, 26, 10]);
  const view = new DataView(out.buffer);
  view.setUint32(8, 13);
  out.set([73, 72, 68, 82], 12);
  view.setUint32(16, width);
  view.setUint32(20, height);
  out[24] = 8; out[25] = 2;
  return out;
}

function minimalJpegSof0(width, height) {
  return new Uint8Array([
    0xff, 0xd8,
    0xff, 0xc0, 0x00, 0x0b, 0x08,
    (height >>> 8) & 0xff, height & 0xff,
    (width >>> 8) & 0xff, width & 0xff,
    0x01, 0x01, 0x11, 0x00,
    0xff, 0xd9,
  ]);
}

test('images/limits.mjs is MIT, owns every shared limit by purpose, and preserves frozen projections', async () => {
  const limitsText = await readFile(join(repoRoot, 'images/limits.mjs'), 'utf8');
  assert.match(limitsText.split('\n')[0], /^\/\/ SPDX-License-Identifier: MIT$/);

  assert.equal(limits.PICTURE_BYTES, OLD.bytes);
  assert.equal(limits.PICTURE_EDGE, OLD.edge);
  assert.equal(limits.ASSET_PIXELS, OLD.assetPixels);
  assert.equal(limits.PLAYBACK_PIXELS, OLD.playbackPixels);
  assert.equal(limits.JPEG_XL_ENCODE_PIXELS, OLD.jpegXlEncodePixels);
  assert.equal(limits.KEPT_JPEG_PIXELS, OLD.keptJpegPixels);

  assert.ok(Object.isFrozen(limits.PICTURE_LIMITS));
  assert.ok(Object.isFrozen(limits.JPEG_XL_LIMITS));
  assert.ok(Object.isFrozen(limits.JPEG_XL_PICTURE_LIMITS));

  assert.deepEqual(limits.JPEG_XL_LIMITS, {bytes: OLD.bytes, pixels: OLD.jpegXlEncodePixels, edge: OLD.edge});
  assert.deepEqual(limits.JPEG_XL_PICTURE_LIMITS, {bytes: OLD.bytes, pixels: OLD.keptJpegPixels, edge: OLD.edge});

  assert.deepEqual(limits.boundedDimensions(OLD.edge, 2441), {width: OLD.edge, height: 2441});
  assert.throws(() => limits.boundedDimensions(OLD.edge + 1, 1), {
    code: 'JXL_DIMENSIONS',
    message: 'This image exceeds the 40 megapixel image limit.',
  });
  assert.deepEqual(limits.boundedDimensions(8000, 8000, limits.JPEG_XL_PICTURE_LIMITS), {width: 8000, height: 8000});
  assert.throws(() => limits.boundedDimensions(8000, 8001, limits.JPEG_XL_PICTURE_LIMITS), {
    code: 'JXL_DIMENSIONS',
    message: 'This image exceeds the 64 megapixel image limit.',
  });
});

test('spec/md-assets.mjs and kit/assets.mjs keep sourceChars and match exact byte/edge/asset-pixel bounds', () => {
  assert.equal(SPEC_IMAGE_LIMITS, KIT_IMAGE_LIMITS);
  assert.deepEqual(SPEC_IMAGE_LIMITS, {
    bytes: OLD.bytes,
    sourceChars: OLD.sourceChars,
    dimension: OLD.edge,
    pixels: OLD.assetPixels,
  });

  const exactBase64 = 'data:image/png;base64,' + 'AAAA'.repeat(5592405) + 'AA==';
  assert.equal(dataImage(exactBase64)?.byteLength, OLD.bytes);
  const overBase64 = 'data:image/png;base64,' + 'AAAA'.repeat(5592405) + 'AAA=';
  assert.equal(dataImage(overBase64), null);
});

test('images/gif.mjs enforces shared byte, edge, and 24M asset pixel budgets with unchanged words', () => {
  assert.equal(inspectGIF(minimalGifBytes(1, 1)).width, 1);
  assert.equal(inspectGIF(minimalGifBytes(OLD.edge, 1)).width, OLD.edge);
  assert.throws(() => inspectGIF(minimalGifBytes(OLD.edge + 1, 1)), {
    code: 'GIF_ADMISSION',
    message: 'GIF dimensions exceed the image budget',
  });
  assert.equal(inspectGIF(minimalGifBytes(6000, 4000)).height, 4000);
  assert.throws(() => inspectGIF(minimalGifBytes(6001, 4000)), {
    code: 'GIF_ADMISSION',
    message: 'GIF dimensions exceed the image budget',
  });
  assert.throws(() => inspectGIF(new Uint8Array(OLD.bytes + 1)), {
    code: 'GIF_ADMISSION',
    message: 'Invalid GIF header or byte budget',
  });
});

test('images/playback.mjs and its serialized iframe source enforce shared byte, edge, and playback-pixel budgets', async () => {
  const mockWin = {
    setTimeout: (fn, _ms) => { fn(); return 1; },
    clearTimeout: () => {},
    performance: {now: () => 100},
  };
  const direct = createMediaPlayback(mockWin, inspectGIF);
  const iframePlayer = new Function('window', 'return ' + direct.source)(mockWin);

  for (const player of [direct, iframePlayer]) {
    const okState = [];
    player.raster('data:image/jxl;base64,AAAA', {width: 0, height: 0}, s => okState.push({...s}), {width: 6000, height: 4000});
    await new Promise(r => setImmediate(r));
    assert.notEqual(okState.at(-1)?.status, 'admission-failed');

    const edgeErr = [];
    player.raster('data:image/jxl;base64,AAAA', {width: 0, height: 0}, s => edgeErr.push({...s}), {width: OLD.edge + 1, height: 1});
    await new Promise(r => setImmediate(r));
    assert.equal(edgeErr.at(-1)?.status, 'admission-failed');
    assert.equal(edgeErr.at(-1)?.error, 'Animation requires bounded inspected dimensions');

    const pxErr = [];
    player.raster('data:image/jxl;base64,AAAA', {width: 0, height: 0}, s => pxErr.push({...s}), {width: 6001, height: 4000});
    await new Promise(r => setImmediate(r));
    assert.equal(pxErr.at(-1)?.status, 'admission-failed');
    assert.equal(pxErr.at(-1)?.error, 'Animation requires bounded inspected dimensions');

    const overUrl = 'data:image/jxl;base64,' + 'AAAA'.repeat(5592405) + 'AAA=';
    const byteErr = [];
    player.raster(overUrl, {width: 0, height: 0}, s => byteErr.push({...s}), {width: 10, height: 10});
    await new Promise(r => setImmediate(r));
    assert.equal(byteErr.at(-1)?.status, 'admission-failed');
    assert.equal(byteErr.at(-1)?.error, 'Animation exceeds the byte budget');
  }
});

test('spec/html-blocks.mjs htmlRuntimeSource carries bound picture limit constants for standalone HTML pages', () => {
  const runtime = htmlRuntimeSource();
  assert.match(runtime, /const \{PICTURE_BYTES,PICTURE_EDGE,ASSET_PIXELS,PLAYBACK_PIXELS/);
  assert.ok(runtime.includes(String(OLD.bytes)));
  assert.ok(runtime.includes(String(OLD.edge)));
  assert.ok(runtime.includes(String(OLD.assetPixels)));
  assert.doesNotThrow(() => new Function('document', 'window', runtime));
});

test('images/raster.mjs enforces 16 MiB byte limit, 40M encode pixels for PNG, and 64M kept-JPEG pixels for JPEG', () => {
  assert.throws(() => inspectRaster(new Uint8Array(OLD.bytes + 1)), {
    code: 'RASTER_SIZE',
    message: 'This image is empty or exceeds 16 MiB.',
  });
  assert.throws(() => inspectHEIF(new Uint8Array(OLD.bytes + 1)), {
    code: 'RASTER_SIZE',
    message: 'This image is empty or exceeds 16 MiB.',
  });

  assert.equal(inspectRaster(minimalPngHeader(8000, 5000)).width, 8000);
  assert.throws(() => inspectRaster(minimalPngHeader(8001, 5000)), {
    code: 'RASTER_DIMENSIONS',
    message: 'This image exceeds the 40 megapixel or 16,384 pixel edge limit.',
  });

  assert.equal(inspectRaster(minimalJpegSof0(8000, 8000)).width, 8000);
  assert.throws(() => inspectRaster(minimalJpegSof0(8001, 8000)), {
    code: 'RASTER_DIMENSIONS',
    message: 'This image exceeds the 64 megapixel or 16,384 pixel edge limit.',
  });
});

test('packages/rapier-embed/contract.mjs, embed.mjs, and notes/zip-reader.mjs share PICTURE_BYTES without escaping package root', async () => {
  const contractSource = await readFile(join(repoRoot, 'packages/rapier-embed/contract.mjs'), 'utf8');
  assert.doesNotMatch(contractSource, /from\s+['"]\.\.\//, 'contract.mjs must not import from outside its package');
  const synced = await embedWithContract({root: repoRoot});
  assert.equal(synced.contract, synced.nextContract);
  assert.equal(synced.embed, synced.next);
  assert.ok(synced.embed.includes(PICTURE_BYTES_LINE));

  assert.equal(EMBED_LIMITS.pictureBytes, OLD.bytes);
  assert.equal(EMBED_LIMITS.documentBytes, OLD.sourceChars);
  assert.equal(normalizeSettings({limits: {pictureBytes: OLD.bytes + 4096}}).limits.pictureBytes, OLD.bytes);
  assert.equal(assetBytes(new Uint8Array(OLD.bytes)).byteLength, OLD.bytes);
  assert.throws(() => assetBytes(new Uint8Array(OLD.bytes + 1)), {code: 'picture_too_large'});

  const {ZIP_ENTRY_MEMORY_BYTES} = await importRepoModule('notes/zip-reader.mjs', {
    stubs: {'notes/size-words.mjs': 'export const attachmentSizeWords = n => n + " B";\n'},
  });
  assert.equal(ZIP_ENTRY_MEMORY_BYTES, OLD.bytes);
});

test('browser, build, and cross-part consumers bind the exact named exports from images/limits.mjs', async () => {
  const checks = [
    ['editor/engine.js', /globalThis\.RapierImageAssets\.PICTURE_BYTES/],
    ['editor/embed-part.js', /globalThis\.RapierImageAssets\.PICTURE_BYTES/],
    ['editor/engine.js', /assets\.PICTURE_BYTES/],
    ['interchange/docx.mjs', /import \{[^}]*\bPICTURE_BYTES\b[^}]*\} from '\.\.\/images\/limits\.mjs'/],
    ['interchange/convert-import.js', /RapierImageAssets\.PICTURE_BYTES/],
    ['images/assets.mjs', /KEPT_JPEG_PIXELS/],
    ['images/browser.js', /maxPixels = assets\.KEPT_JPEG_PIXELS/],
    ['images/inspection.mjs', /PLAYBACK_PIXELS/],
    ['draw/draw.js', /globalThis\.RapierImageAssets\.PICTURE_EDGE/],
    ['draw/draw.js', /globalThis\.RapierImageAssets\.PICTURE_BYTES/],
    ['draw/core.mjs', /PICTURE_EDGE/],
    ['draw/agent-paint.mjs', /side: PICTURE_EDGE/],
    ['draw/paint-history.mjs', /PICTURE_EDGE/],
    ['draw/refraction-rendition.mjs', /PICTURE_BYTES/],
    ['notes/original-folder/core.mjs', /maxBytes = PICTURE_BYTES/],
    ['kit/stage.mjs', /'images\/limits\.mjs'/],
    ['tools/build.mjs', /check-picture-limits\.mjs/],
  ];
  for (const [rel, pattern] of checks) {
    const content = await readFile(join(repoRoot, rel), 'utf8');
    assert.match(content, pattern, `${rel} must reference ${pattern}`);
  }
});

test('tools/check-picture-limits.mjs passes on tip under 1s and refuses planted copies in any spelling including embed.mjs', async () => {
  const tipResult = await checkPictureLimits({root: REPO_ROOT});
  assert.equal(tipResult.ok, true, tipResult.failures.join('\n'));
  assert.ok(tipResult.elapsedMs < 1000, `Expected < 1000 ms, took ${tipResult.elapsedMs} ms`);

  const plantedSpellings = [
    'const copy = 16 * 1024 * 1024;',
    'const copy = 16777216;',
    'const copy = 16_777_216;',
    'const copy = 0x1000000;',
    'const copy = 16 << 20;',
    'const copy = 2 ** 24;',
    'if (w > 16384) throw 0;',
    'if (w > 16_384) throw 0;',
    'if (w > 0x4000) throw 0;',
    'if (w > (1 << 14)) throw 0;',
    'if (w > 16 * 1024) throw 0;',
    'const px = 24_000_000;',
    'const px = 24000000;',
    'const px = 24e6;',
    'const px = 24 * 1000 * 1000;',
    'const enc = 40_000_000;',
    'const enc = 40e6;',
    'const kept = 64_000_000;',
    'const kept = 64 * 1e6;',
    'const msg = `${16384}`;',
    'const b64 = 22_369_720;',
    'const pct = 50_331_667;',
    'const pctExpr = 16 * 1024 * 1024 * 3 + 19;',
  ];

  for (const snippet of plantedSpellings) {
    const hits = findPictureLimitCopiesInSource(snippet, 'editor/planted.mjs');
    assert.equal(hits.length, 1, `Expected "${snippet}" to be flagged`);
  }

  const dir = await mkdtemp(join(tmpdir(), 'rapier-limits-check-'));
  try {
    const plantedFile = join(dir, 'planted.mjs');
    await writeFile(plantedFile, 'export const BAD_DOCX_BYTES = 16 * 1024 * 1024;\nexport const BAD_EDGE = 0x4000;\n');
    const failed = await checkPictureLimits({root: dir, paths: [plantedFile]});
    assert.equal(failed.ok, false);
    assert.equal(failed.failures.length, 2);
    for (const msg of failed.failures) assert.match(msg, /images\/limits\.mjs/);

    const embedDir = join(dir, 'packages/rapier-embed');
    await mkdir(embedDir, {recursive: true});
    const origContract = await readFile(join(repoRoot, 'packages/rapier-embed/contract.mjs'), 'utf8');
    const origEmbed = await readFile(join(repoRoot, 'packages/rapier-embed/embed.mjs'), 'utf8');
    await writeFile(join(embedDir, 'contract.mjs'), origContract);
    await writeFile(
      join(embedDir, 'embed.mjs'),
      origEmbed.replace(PICTURE_BYTES_LINE, 'const PICTURE_BYTES = 16 * 1024 * 1024;')
    );
    const embedFailed = await checkPictureLimits({root: dir, paths: [embedDir]});
    assert.equal(embedFailed.ok, false, 'Expected hand-typed copy in embed.mjs to be refused');
    assert.ok(embedFailed.failures.some(msg => msg.includes('packages/rapier-embed/embed.mjs')));
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

function minimalAvifHeader(width, height) {
  const u32 = n => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
  const box = (fourcc, payload) => {
    const len = 8 + payload.length;
    return [...u32(len), ...[...fourcc].map(c => c.charCodeAt(0)), ...payload];
  };
  const fullBox = (fourcc, version, flags, payload) =>
    box(fourcc, [version, (flags >>> 16) & 0xff, (flags >>> 8) & 0xff, flags & 0xff, ...payload]);
  const ftyp = box('ftyp', [...'avif'.split('').map(c => c.charCodeAt(0)), 0, 0, 0, 0]);
  const pitm = fullBox('pitm', 0, 0, [0, 1]);
  const ispe = fullBox('ispe', 0, 0, [...u32(width), ...u32(height)]);
  const ipco = box('ipco', ispe);
  const ipma = fullBox('ipma', 0, 0, [0, 0, 0, 1, 0, 1, 1, 1]);
  const iprp = box('iprp', [...ipco, ...ipma]);
  const meta = fullBox('meta', 0, 0, [...pitm, ...iprp]);
  return new Uint8Array([...ftyp, ...meta]);
}

function buildStoredZip(entries) {
  const enc = new TextEncoder();
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[i] = c >>> 0;
  }
  const crc = bytes => {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = table[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const locals = [], centrals = [];
  let offset = 0;
  for (const [name, content] of entries) {
    const nameBytes = enc.encode(name);
    const data = typeof content === 'string' ? enc.encode(content) : content;
    const sum = crc(data);
    const local = new Uint8Array(30 + nameBytes.length + data.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint32(14, sum, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    local.set(data, 30 + nameBytes.length);
    locals.push(local);

    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint32(16, sum, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(38, 0x81a40000, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);
    centrals.push(central);
    offset += local.length;
  }
  const cdSize = centrals.reduce((s, b) => s + b.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  const total = offset + cdSize + 22;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const b of [...locals, ...centrals, eocd]) { out.set(b, pos); pos += b.length; }
  return out;
}

class MinimalXmlDomParser {
  parseFromString(xml) {
    const clean = xml.replace(/<\?xml[^>]*\?>/g, '').trim();
    const parseAttrs = (raw, inheritedNs) => {
      const ns = {...inheritedNs};
      const rawPairs = [];
      for (const m of raw.matchAll(/([A-Za-z_][\w.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
        const k = m[1], v = (m[2] ?? m[3]).replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"');
        if (k === 'xmlns') ns[''] = v;
        else if (k.startsWith('xmlns:')) ns[k.slice(6)] = v;
        rawPairs.push([k, v]);
      }
      const attrs = rawPairs.map(([name, value]) => {
        const idx = name.indexOf(':');
        const prefix = idx >= 0 ? name.slice(0, idx) : '';
        const localName = idx >= 0 ? name.slice(idx + 1) : name;
        const namespaceURI = name === 'xmlns' || prefix === 'xmlns' ? 'http://www.w3.org/2000/xmlns/' : (prefix ? ns[prefix] || null : null);
        return {name, localName, prefix: prefix || null, namespaceURI, value};
      });
      return {ns, attrs};
    };
    const makeEl = (tagName, attrs, nsMap) => {
      const idx = tagName.indexOf(':');
      const prefix = idx >= 0 ? tagName.slice(0, idx) : '';
      const localName = idx >= 0 ? tagName.slice(idx + 1) : tagName;
      const namespaceURI = nsMap[prefix] ?? null;
      return {
        nodeType: 1,
        tagName,
        nodeName: tagName,
        localName,
        prefix: prefix || null,
        namespaceURI,
        attributes: attrs,
        childNodes: [],
        get children() { return this.childNodes.filter(n => n.nodeType === 1); },
        get firstChild() { return this.childNodes[0] || null; },
        get textContent() { return this.childNodes.map(c => c.textContent).join(''); },
        parentNode: null,
        getAttribute(n) { return this.attributes.find(a => a.name === n)?.value ?? null; },
        getAttributeNS(nsUri, local) {
          return this.attributes.find(a => (nsUri == null ? a.namespaceURI == null : a.namespaceURI === nsUri) && a.localName === local)?.value ?? null;
        },
        hasAttribute(n) { return this.attributes.some(a => a.name === n); },
        hasAttributeNS(nsUri, local) {
          return this.attributes.some(a => (nsUri == null ? a.namespaceURI == null : a.namespaceURI === nsUri) && a.localName === local);
        },
      };
    };
    const stack = [{ns: {xml: 'http://www.w3.org/XML/1998/namespace'}, el: {childNodes: []}}];
    const tokenRe = /<!--([\s\S]*?)-->|<(\/?)([A-Za-z_][\w.:-]*)([^>]*?)(\/?)>|([^<]+)/g;
    for (const m of clean.matchAll(tokenRe)) {
      if (m[1] !== undefined) continue;
      if (m[6] !== undefined) {
        const text = m[6].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
        stack.at(-1).el.childNodes.push({nodeType: 3, textContent: text, data: text});
        continue;
      }
      const closing = m[2] === '/', name = m[3], attrRaw = m[4] || '', selfClose = m[5] === '/';
      if (closing) { stack.pop(); continue; }
      const {ns, attrs} = parseAttrs(attrRaw, stack.at(-1).ns);
      const el = makeEl(name, attrs, ns);
      el.parentNode = stack.at(-1).el;
      stack.at(-1).el.childNodes.push(el);
      if (!selfClose) stack.push({ns, el});
    }
    const root = stack[0].el.childNodes.find(n => n.nodeType === 1);
    return {documentElement: root};
  }
}

function buildDocxWithImage(imageBytes, contentType = 'image/png', ext = 'png') {
  return buildStoredZip([
    ['[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8"?>
      <Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
        <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
        <Default Extension="xml" ContentType="application/xml"/>
        <Default Extension="${ext}" ContentType="${contentType}"/>
        <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
      </Types>`],
    ['_rels/.rels', `<?xml version="1.0" encoding="UTF-8"?>
      <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
      </Relationships>`],
    ['word/document.xml', `<?xml version="1.0" encoding="UTF-8"?>
      <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
                  xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
                  xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
                  xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"
                  xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
        <w:body>
          <w:p><w:r><w:drawing>
            <wp:inline>
              <wp:extent cx="914400" cy="914400"/>
              <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">
                <pic:pic><pic:blipFill><a:blip r:embed="rIdImg1"/></pic:blipFill></pic:pic>
              </a:graphicData></a:graphic>
            </wp:inline>
          </w:drawing></w:r></w:p>
        </w:body>
      </w:document>`],
    ['word/_rels/document.xml.rels', `<?xml version="1.0" encoding="UTF-8"?>
      <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rIdImg1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.${ext}"/>
      </Relationships>`],
    [`word/media/image1.${ext}`, imageBytes],
  ]);
}

const DOCX_PACKET_STUBS = {};

test('route decision 1: header check refuses document pictures at 24 MP (with same words as later refusal) and converter at 40 MP', async () => {
  const png30 = minimalPngHeader(6000, 5000);
  const avif30 = minimalAvifHeader(6000, 5000);
  assert.equal(inspectRaster(png30).width, 6000);
  assert.equal(inspectHEIF(avif30).width, 6000);
  assert.throws(() => inspectHEIF(minimalAvifHeader(8001, 5000)), {
    code: 'RASTER_DIMENSIONS',
    message: 'This image exceeds the 40 megapixel or 16,384 pixel edge limit.',
  });

  assert.equal(inspectRaster(minimalPngHeader(6000, 4000), {maximumPixels: limits.ASSET_PIXELS}).width, 6000);
  assert.throws(() => inspectRaster(png30, {maximumPixels: limits.ASSET_PIXELS}), {
    code: 'RASTER_DIMENSIONS',
    message: 'This image exceeds the 24 megapixel image limit.',
  });
  assert.throws(() => inspectHEIF(avif30, {maximumPixels: limits.ASSET_PIXELS}), {
    code: 'RASTER_DIMENSIONS',
    message: 'This image exceeds the 24 megapixel image limit.',
  });
  assert.equal(inspectRaster(minimalJpegSof0(6000, 5000), {maximumPixels: limits.ASSET_PIXELS}).width, 6000);

  const prevDomParser = globalThis.DOMParser;
  globalThis.DOMParser = prevDomParser || MinimalXmlDomParser;
  try {
    const {readDocx} = await importRepoModule('interchange/docx.mjs', {stubs: DOCX_PACKET_STUBS});
    let embedCalled = false;
    const docx30MpPng = new Blob([buildDocxWithImage(png30, 'image/png', 'png')]);
    await assert.rejects(
      () => readDocx(docx30MpPng, {
        embedImage: async () => { embedCalled = true; return {reference: 'img1', url: 'data:image/png;base64,AAAA'}; },
      }),
      {
        code: 'RASTER_DIMENSIONS',
        message: 'This image exceeds the 24 megapixel image limit.',
      }
    );
    assert.equal(embedCalled, false, '30 MP PNG in DOCX import must be refused at the header before embedImage');
  } finally {
    globalThis.DOMParser = prevDomParser;
  }
});

function minimalJxlBytes(width, height, animated = false) {
  const bits = [];
  const push = (val, count) => { for (let i = 0; i < count; i++) bits.push((val >>> i) & 1); };
  push(0xff, 8); push(0x0a, 8);
  push(0, 1); push(3, 2); push(height - 1, 30); push(0, 3); push(3, 2); push(width - 1, 30);
  if (!animated) {
    push(1, 1);
  } else {
    push(0, 1);
    push(1, 1);
    push(0, 3);
    push(0, 1);
    push(0, 1);
    push(1, 1);
    push(0, 2); push(0, 2); push(0, 2); push(0, 1);
    push(0, 1); push(0, 2);
    push(1, 1);
    push(0, 2);
    push(1, 1);
    push(1, 1);
    push(1, 1);
    push(0, 2);
  }
  push(1, 1);
  const out = new Uint8Array(Math.ceil(bits.length / 8) + 4);
  for (let i = 0; i < bits.length; i++) if (bits[i]) out[i >>> 3] |= 1 << (i & 7);
  return out;
}

const JXL_METADATA_STUB = `
export function header(bytes) {
  let bit = 16;
  const read = n => { let v = 0; for (let i = 0; i < n; i++, bit++) v += ((bytes[bit >>> 3] >>> (bit & 7)) & 1) * (2 ** i); return v; };
  const u32 = c => { const [n, off] = c[read(2)]; return off + (n ? read(n) : 0); };
  const small = read(1) === 1;
  const dim = () => small ? 8 * (1 + read(5)) : u32([[9, 1], [13, 1], [18, 1], [30, 1]]);
  const height = dim(), ratio = read(3);
  const width = !ratio ? dim() : Math.floor(height * [0, 1, 12, 4, 3, 16, 5, 2][ratio] / [1, 1, 10, 3, 2, 9, 4, 1][ratio]);
  let orientation = 1, animation = null;
  if (read(1) === 0) {
    if (read(1) === 1) {
      orientation = 1 + read(3);
      if (read(1) === 1) { const s = read(1) === 1, d = () => s ? 8 * (1 + read(5)) : u32([[9, 1], [13, 1], [18, 1], [30, 1]]); d(); if (!read(3)) d(); }
      if (read(1) === 1) { const d = () => read(1) ? u32([[0, 64], [0, 512], [0, 1024], [0, 2048]]) : u32([[8, 1], [10, 257], [12, 1281], [14, 5377]]); d(); if (!read(3)) d(); }
      if (read(1) === 1) animation = {tpsNumerator: 100, tpsDenominator: 1};
    }
  }
  return {width, height, orientation, animation, intrinsicSize: null, preview: null, reconstruction: false};
}
`;

test('route decision 2: animated JPEG XL admitted to document only within PLAYBACK_PIXELS; still JPEG XL and JPEG keep 64 MP', async () => {
  const stubs = {'images/jxl/v7/metadata.mjs': JXL_METADATA_STUB};
  const assets = await importRepoModule('images/assets.mjs', {stubs});

  assert.deepEqual(assets.imageDimensions(minimalJxlBytes(8000, 8000, false), 'image/jxl'), {width: 8000, height: 8000});
  assert.throws(() => assets.imageDimensions(minimalJxlBytes(8001, 8000, false), 'image/jxl'), {
    code: 'JXL_DIMENSIONS',
    message: 'This image exceeds the 64 megapixel image limit.',
  });
  assert.deepEqual(assets.imageDimensions(minimalJpegSof0(8000, 8000), 'image/jpeg'), {width: 8000, height: 8000});

  assert.deepEqual(assets.imageDimensions(minimalJxlBytes(6000, 4000, true), 'image/jxl'), {width: 6000, height: 4000});

  assert.throws(() => assets.imageDimensions(minimalJxlBytes(6000, 5000, true), 'image/jxl'), {
    code: 'JXL_DIMENSIONS',
    message: 'This image exceeds the 24 megapixel image limit.',
  });
  await assert.rejects(() => assets.createAsset(minimalJxlBytes(6000, 5000, true)), {
    code: 'JXL_DIMENSIONS',
    message: 'This image exceeds the 24 megapixel image limit.',
  });

  const prevDomParser = globalThis.DOMParser;
  globalThis.DOMParser = prevDomParser || MinimalXmlDomParser;
  try {
    const {readDocx} = await importRepoModule('interchange/docx.mjs', {stubs});
    await assert.rejects(
      () => readDocx(new Blob([buildDocxWithImage(minimalJxlBytes(6000, 5000, true), 'image/jxl', 'jxl')]), {
        embedImage: async () => ({reference: 'jxl1', url: 'data:image/jxl;base64,AAAA'}),
      }),
      {
        code: 'JXL_DIMENSIONS',
        message: 'This image exceeds the 24 megapixel image limit.',
      }
    );
    const okStill = await readDocx(new Blob([buildDocxWithImage(minimalJxlBytes(6000, 5000, false), 'image/jxl', 'jxl')]), {
      embedImage: async () => ({reference: 'jxl1', url: 'data:image/jxl;base64,AAAA'}),
    });
    assert.ok(okStill.html.includes('jxl1'));
  } finally {
    globalThis.DOMParser = prevDomParser;
  }
});

test('route decision 3: DOCX export counts every data: picture by decoded bytes (dataImage.byteLength), never as if base64', async () => {
  const vm = await import('node:vm');
  const mdAssets = await importRepoModule('spec/md-assets.mjs');
  const interchangeCode = await readFile(join(REPO_ROOT, 'images/interchange.js'), 'utf8');
  const wordCode = await readFile(join(REPO_ROOT, 'editor/word-part.js'), 'utf8');
  const start = wordCode.indexOf('function _rapierDocxReplaceImage(');
  const end = wordCode.indexOf('function _rapierConfirmDocxWarnings(');
  assert.ok(start >= 0 && end > start, 'Expected DOCX export functions in editor/word-part.js');
  const docxSlice = wordCode.slice(start, end);

  const bodyBytes = 10 * 1024 * 1024;
  const prefix = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><!--';
  const suffix = '--></svg>';
  const fill = ' '.repeat(bodyBytes - prefix.length - suffix.length);
  const svgBytes = new TextEncoder().encode(prefix + fill + suffix);
  assert.equal(svgBytes.byteLength, bodyBytes);
  const percentSvgUrl = mdAssets.svgDataURL(svgBytes);
  assert.ok(percentSvgUrl.length > 24_000_000, 'Percent-encoded SVG URL exceeds 24M chars');
  assert.equal(mdAssets.dataImage(percentSvgUrl)?.byteLength, bodyBytes);

  const asciiSvgText = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10">' + 'a'.repeat(4000) + '</svg>';
  const asciiSvgBytes = new TextEncoder().encode(asciiSvgText);
  const asciiSvgUrl = mdAssets.svgDataURL(asciiSvgBytes);
  assert.equal(mdAssets.dataImage(asciiSvgUrl)?.byteLength, asciiSvgBytes.byteLength);

  function makeImg(url) {
    const attrs = new Map([['src', url], ['alt', 'diagram']]);
    return {
      getAttribute: k => attrs.get(k) ?? null,
      removeAttribute: k => attrs.delete(k),
      replaceWith: () => { throw new Error('Valid embedded image should not be replaced'); },
    };
  }
  function makeRoot(urls) {
    const imgs = urls.map(makeImg);
    return {
      querySelectorAll: sel => sel === 'img' ? imgs : [],
      cloneNode: function() { return this; },
    };
  }

  const sandbox = vm.createContext({
    Object, Error, Array, Map, Set, Promise, Math, String, Number, RegExp,
    RapierImageAssets: {
      PICTURE_BYTES: mdAssets.IMAGE_LIMITS.bytes,
      dataImage: mdAssets.dataImage,
      validAssetDimensions: () => true,
    },
    RapierRenderPrint: {sentinel: '__WILL__'},
    RapierMarkdownSpec: {readDocumentSettings: () => ({fontsize: {unit: 1.1}})},
    RapierEmbeddedImages: {materialize: async () => {}},
    RapierDocxImport: {
      prepareDocxTypography: async () => {},
      docxBlocksFromDom: () => ({blocks: [], unresolvedLinks: 0}),
    },
    _rapierDocumentObjects: {materialize: async ({canonical} = {}) => ({source: canonical})},
    _rapierCaptureInterchangeDocument: () => ({canonical: 'x', metadata: {docKind: 'plain', bom: false}}),
    _rapierBuildInterchangeContext: (_opts, snap, root) => ({
      canonical: snap.canonical,
      metadata: snap.metadata,
      semanticRoot: root,
      stats: {},
    }),
    _rapierRenderModule: name => name === 'render-print'
      ? {_rapierWillSentinelPlan: () => null}
      : name === 'render'
        ? {_rapierDocxRenderStyles: () => {}}
        : {_rapierProjectPortableRoot: root => root},
  });
  sandbox.globalThis = sandbox;

  vm.runInContext(interchangeCode, sandbox, {filename: 'images/interchange.js'});
  vm.runInContext(docxSlice, sandbox, {filename: 'editor/engine.js'});

  const exportCtx = {
    canonical: '',
    plain: true,
    wordLayout: false,
    metadata: {docKind: 'markdown', bom: false},
    semanticRoot: makeRoot([percentSvgUrl, asciiSvgUrl]),
    stats: {},
  };
  await sandbox._rapierBuildDocxHtml(exportCtx);
  assert.equal(exportCtx.stats.embeddedImageBytes, svgBytes.byteLength + asciiSvgBytes.byteLength);

  sandbox._rapierBuildInterchangeContext = (_opts, snap) => ({
    canonical: snap.canonical,
    metadata: snap.metadata,
    semanticRoot: makeRoot([percentSvgUrl, asciiSvgUrl]),
    stats: {},
  });
  const prepCtx = await sandbox._rapierPrepareInterchangeContext({format: 'docx'}, {canonical: 'x', metadata: {docKind: 'plain', bom: false}});
  assert.equal(prepCtx.stats.embeddedImageBytes, svgBytes.byteLength + asciiSvgBytes.byteLength);
});

test('route decision 4: kit/assets.d.mts declares what IMAGE_LIMITS holds at runtime, nothing more', async () => {
  const dts = await readFile(join(REPO_ROOT, 'kit/assets.d.mts'), 'utf8');
  const kitAssets = await importRepoModule('kit/assets.mjs');
  const match = /^export const IMAGE_LIMITS:\s*Readonly<\{([^}]*)\}>;/m.exec(dts);
  assert.ok(match, 'kit/assets.d.mts must declare IMAGE_LIMITS');
  const declaredEntries = match[1]
    .split(';')
    .map(part => part.trim())
    .filter(Boolean)
    .map(part => {
      const m = /^([A-Za-z0-9_]+):\s*(.+)$/.exec(part);
      assert.ok(m, `Invalid property declaration: ${part}`);
      return [m[1], m[2]];
    });
  const declaredKeys = declaredEntries.map(([k]) => k);
  const runtimeKeys = Object.keys(kitAssets.IMAGE_LIMITS);
  assert.deepEqual(declaredKeys, runtimeKeys);
  for (const [key, typeName] of declaredEntries) {
    assert.equal(typeName, typeof kitAssets.IMAGE_LIMITS[key]);
  }
});

function makeMockHtmlDom(initialImages = []) {
  const makeEl = (tag, ns = 'http://www.w3.org/1999/xhtml') => {
    const attrs = new Map();
    const dataset = new Proxy({}, {
      get: (_t, prop) => {
        if (typeof prop !== 'string') return undefined;
        const k = 'data-' + prop.replace(/[A-Z]/g, m => '-' + m.toLowerCase());
        return attrs.get(k);
      },
      set: (_t, prop, val) => {
        const k = 'data-' + prop.replace(/[A-Z]/g, m => '-' + m.toLowerCase());
        attrs.set(k, String(val));
        return true;
      },
      deleteProperty: (_t, prop) => {
        const k = 'data-' + prop.replace(/[A-Z]/g, m => '-' + m.toLowerCase());
        attrs.delete(k);
        return true;
      },
    });
    const el = {
      tagName: tag.toUpperCase(),
      localName: tag.toLowerCase(),
      namespaceURI: ns,
      parentNode: null,
      parentElement: null,
      ownerDocument: null,
      isConnected: true,
      offsetWidth: 320,
      offsetHeight: 180,
      naturalWidth: 320,
      naturalHeight: 180,
      style: {setProperty() {}, getPropertyValue() { return ''; }},
      dataset,
      children: [],
      get attributes() {
        return [...attrs.entries()].map(([name, value]) => ({
          name,
          localName: name.includes(':') ? name.split(':')[1] : name,
          value,
        }));
      },
      getAttribute: k => attrs.get(k.toLowerCase()) ?? null,
      setAttribute: (k, v) => { attrs.set(k.toLowerCase(), String(v)); },
      hasAttribute: k => attrs.has(k.toLowerCase()),
      removeAttribute: k => { attrs.delete(k.toLowerCase()); },
      append(...nodes) {
        for (const n of nodes) {
          if (n && typeof n === 'object') {
            n.parentNode = el;
            n.parentElement = el;
            el.children.push(n);
          }
        }
      },
      remove() {
        if (el.parentNode) {
          const idx = el.parentNode.children.indexOf(el);
          if (idx >= 0) el.parentNode.children.splice(idx, 1);
          el.parentNode = null;
          el.parentElement = null;
        }
      },
      replaceWith(replacement) {
        if (el.parentNode) {
          const idx = el.parentNode.children.indexOf(el);
          if (idx >= 0) {
            replacement.parentNode = el.parentNode;
            replacement.parentElement = el.parentElement;
            el.parentNode.children[idx] = replacement;
          }
          el.parentNode = null;
          el.parentElement = null;
        }
      },
      closest: sel => sel === '.block-read' ? el.parentElement : null,
      getBoundingClientRect: () => ({left: 0, top: 0, right: 320, bottom: 180, width: 320, height: 180}),
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => true,
      querySelector: () => null,
      querySelectorAll: sel => {
        if (sel === 'img[data-rapier-html],img[data-rapier-animation]') {
          const out = [];
          const visit = node => {
            for (const ch of node.children || []) {
              if (ch.localName === 'img' && (ch.hasAttribute('data-rapier-html') || ch.hasAttribute('data-rapier-animation'))) out.push(ch);
              visit(ch);
            }
          };
          visit(el);
          return out;
        }
        return [];
      },
      get innerHTML() {
        return el.children.map(c => `<${c.localName}></${c.localName}>`).join('');
      },
      set innerHTML(htmlStr) {
        el.children = [];
        const m = /^<img\s+src="([^"]+)"\s*\/?>$/.exec(htmlStr.trim());
        if (m) {
          const child = makeEl('img');
          child.ownerDocument = el.ownerDocument;
          child.setAttribute('src', m[1]);
          el.append(child);
        }
      },
    };
    if (tag.toLowerCase() === 'template') {
      const content = makeEl('#document-fragment');
      content.ownerDocument = {
        importNode: node => node,
        createElement: t => makeEl(t),
      };
      Object.defineProperty(el, 'innerHTML', {
        get: () => content.innerHTML,
        set: v => { content.innerHTML = v; },
      });
      el.content = content;
    }
    return el;
  };

  const head = makeEl('head');
  const body = makeEl('body');
  const blockRead = makeEl('div');
  body.append(blockRead);
  for (const imgSpec of initialImages) {
    const img = makeEl('img');
    for (const [k, v] of Object.entries(imgSpec)) img.setAttribute(k, v);
    blockRead.append(img);
  }

  const win = {
    TextEncoder,
    TextDecoder,
    Uint8Array,
    atob: s => Buffer.from(s, 'base64').toString('binary'),
    crypto: {getRandomValues: arr => arr.fill(7)},
    matchMedia: () => ({matches: false, addEventListener() {}, removeEventListener() {}}),
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    getComputedStyle: () => ({lineHeight: '24px', transform: 'none', opacity: '1', zIndex: '0'}),
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    IntersectionObserver: null,
    MutationObserver: class { observe() {} disconnect() {} },
    DOMParser: class {
      parseFromString(str) {
        const ok = str.trim().startsWith('<svg');
        const svgEl = makeEl('svg', 'http://www.w3.org/2000/svg');
        return {
          querySelector: sel => (!ok && sel === 'parsererror') ? {} : null,
          documentElement: ok ? svgEl : makeEl('parsererror'),
        };
      }
    },
    Event: class { constructor(type) { this.type = type; } },
    addEventListener: () => {},
    removeEventListener: () => {},
    setTimeout: () => 1,
    clearTimeout: () => {},
    performance: {now: () => 0},
  };
  const doc = {
    defaultView: win,
    head,
    body,
    hidden: false,
    createElement: tag => {
      const el = makeEl(tag);
      el.ownerDocument = doc;
      return el;
    },
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => true,
  };
  win.document = doc;
  return {doc, win, blockRead, images: blockRead.children.filter(c => c.localName === 'img')};
}

test('route decision 5: HTML blocks and playback derive base64 and percent data: URL ceilings once from PICTURE_BYTES', async () => {
  const freshLimits = await import('../images/limits.mjs?d5=' + Date.now());
  assert.equal(freshLimits.PICTURE_BASE64_URL_CHARS, Math.ceil(OLD.bytes / 3) * 4 + 96);
  assert.equal(freshLimits.PICTURE_PERCENT_URL_CHARS, OLD.bytes * 3 + 19);

  const {createMediaPlayback: freshPlayback} = await import('../images/playback.mjs?d5=' + Date.now());
  const mockWin = {
    setTimeout: (fn, _ms) => { fn(); return 1; },
    clearTimeout: () => {},
    performance: {now: () => 100},
  };
  const direct = freshPlayback(mockWin, inspectGIF);
  const iframePlayer = new Function('window', 'return ' + direct.source)(mockWin);
  const overBase64CeilingUrl = 'data:image/gif;base64,' + 'AAAA'.repeat(5625000);
  for (const player of [direct, iframePlayer]) {
    assert.throws(() => player.raster(overBase64CeilingUrl, {width: 0, height: 0}), {
      message: 'Unsupported animation source',
    });
  }

  const {mountHtmlBlocks, htmlRuntimeSource: freshRuntimeSource} = await import('../spec/html-blocks.mjs?d5=' + Date.now());
  const runtime = freshRuntimeSource();
  assert.match(runtime, /PICTURE_BASE64_URL_CHARS/);
  assert.match(runtime, /PICTURE_PERCENT_URL_CHARS/);

  const twoMbSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><animate attributeName="opacity" values="0;1" dur="1s"/><!--' + 'x'.repeat(2 * 1024 * 1024) + '--></svg>';
  const twoMbBase64Url = 'data:image/svg+xml;base64,' + Buffer.from(twoMbSvg, 'utf8').toString('base64');
  assert.ok(dataImage(twoMbBase64Url), 'Markdown body admits 2 MiB base64 SVG');

  const tenMbSvgBytes = new TextEncoder().encode(
    '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><animate attributeName="opacity" values="0;1" dur="1s"/><!--' +
    ' '.repeat(10 * 1024 * 1024 - 140) + '--></svg>'
  );
  const mdAssets = await importRepoModule('spec/md-assets.mjs');
  const tenMbPercentUrl = mdAssets.svgDataURL(tenMbSvgBytes);
  assert.ok(tenMbPercentUrl.length > 25_000_000, '10 MiB percent SVG URL exceeds 25M chars');
  assert.equal(dataImage(tenMbPercentUrl)?.byteLength, tenMbSvgBytes.byteLength);

  const overBytesPercentUrl = 'data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%3E' + 'a'.repeat(17 * 1024 * 1024) + '%3C%2Fsvg%3E';
  assert.equal(dataImage(overBytesPercentUrl), null);

  const dom = makeMockHtmlDom([
    {'data-rapier-animation': twoMbBase64Url},
    {'data-rapier-animation': tenMbPercentUrl},
    {'data-rapier-animation': overBytesPercentUrl},
  ]);
  const api = mountHtmlBlocks(dom.doc, {imageInfo: () => ({width: 10, height: 10, animated: false})});
  try {
    assert.equal(dom.images[0].getAttribute('data-rapier-contour'), 'pending-box');
    assert.equal(dom.images[1].getAttribute('data-rapier-contour'), 'pending-box');
    assert.equal(dom.images[2].getAttribute('data-rapier-contour'), null);
  } finally {
    api.close();
  }
});

test('route decision 6: Notes picture import admits GIF, as documents do', async () => {
  const notesStubs = {
    'notes/import-characters.mjs': String.raw`
      export function keepImportCharacters(source) { return source; }
      export function finishImportCharacters(result) { return result; }
    `,
    'notes/links.mjs': String.raw`
      export function normalizeSourcePath(name) {
        const clean = String(name || '').replace(/^\/+/, '');
        return {path: clean, outside: clean.startsWith('..')};
      }
      export function resolveAssetPath(_from, dest) {
        if (/^https?:/i.test(dest)) return {outside: true};
        return {path: String(dest || '').replace(/^\.\//, ''), outside: false};
      }
      export function resolveLink(link, {files} = {}) {
        const target = String(link.dest || '');
        const matches = [...(files || [])].filter(f => f === target || f.endsWith('/' + target));
        if (matches.length > 1) return {unresolved: 'ambiguous'};
        return {file: matches[0] || null};
      }
      export function scanLinks(source) {
        const out = [];
        for (const m of source.matchAll(/!\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g)) {
          out.push({kind: 'embed', image: true, dest: m[1], alias: m[2] || '', start: m.index, end: m.index + m[0].length});
        }
        for (const m of source.matchAll(/!\[([^\]]*)\]\(([^)\s]+)\)/g)) {
          out.push({kind: 'markdown', image: true, rawAlt: m[1], dest: m[2], start: m.index, end: m.index + m[0].length});
        }
        return out;
      }
    `,
  };

  const minimalMdFactory = () => {
    const normalizeReference = str => String(str || '').trim().replace(/\s+/g, ' ').toLowerCase().toUpperCase();
    const unescapeAll = str => String(str || '');
    const parseLinkLabel = (state, start) => state.src.indexOf(']', start + 1);
    const defRule = (state, startLine, _endLine, silent) => {
      const line = state.src.slice(state.bMarks[startLine], state.eMarks[startLine]);
      const m = /^\[([^\]]+)\]:\s*(\S+)(?:\s+"([^"]*)")?\s*$/.exec(line);
      if (!m) return false;
      if (silent) return true;
      const label = normalizeReference(m[1]);
      const refs = state.env.references ||= Object.create(null);
      if (!Object.hasOwn(refs, label)) refs[label] = {title: m[3] || '', href: m[2]};
      state.tokens.push({type: 'reference_definition', map: [startLine, startLine + 1], level: 0, meta: {label}});
      state.line = startLine + 1;
      return true;
    };
    const imgRule = (state, silent) => {
      if (state.src[state.pos] !== '!' || state.src[state.pos + 1] !== '[') return false;
      const close = parseLinkLabel(state, state.pos + 1);
      if (close < 0) return false;
      if (state.src[close + 1] === '(') {
        const endP = state.src.indexOf(')', close + 2);
        if (endP < 0) return false;
        if (!silent) state.tokens.push({type: 'image', attrs: [['src', state.src.slice(close + 2, endP)], ['alt', '']], children: []});
        state.pos = endP + 1;
        return true;
      }
      if (state.src[close + 1] === '[') {
        const close2 = state.src.indexOf(']', close + 2);
        if (close2 < 0) return false;
        const ref = normalizeReference(state.src.slice(close + 2, close2) || state.src.slice(state.pos + 2, close));
        if (!state.env.references || !Object.hasOwn(state.env.references, ref)) return false;
        if (!silent) state.tokens.push({type: 'image', attrs: [['src', state.env.references[ref].href], ['alt', '']], children: []});
        state.pos = close2 + 1;
        return true;
      }
      return false;
    };
    const md = {
      options: {html: true, maxNesting: 20},
      utils: {normalizeReference, unescapeAll},
      helpers: {parseLinkLabel},
      block: {
        ruler: {__rules__: [{name: 'reference', fn: defRule}], at(n, fn) { const r = this.__rules__.find(x => x.name === n); if (r) r.fn = fn; }},
        State: class {
          constructor(src, m, env, tokens) {
            this.src = src; this.md = m; this.env = env; this.tokens = tokens;
            this.bMarks = []; this.eMarks = []; this.tShift = []; this.sCount = []; this.bsCount = [];
            let pos = 0;
            for (const line of src.split('\n')) {
              this.bMarks.push(pos); this.eMarks.push(pos + line.length);
              this.tShift.push(0); this.sCount.push(0); this.bsCount.push(0);
              pos += line.length + 1;
            }
            this.line = 0; this.lineMax = this.bMarks.length; this.blkIndent = 0; this.level = 0;
          }
        },
        tokenize(state, startLine, endLine) {
          state.line = startLine;
          while (state.line < endLine) {
            const text = state.src.slice(state.bMarks[state.line], state.eMarks[state.line]);
            if (!text.trim()) { state.line++; continue; }
            if (this.ruler.__rules__[0].fn(state, state.line, endLine, false)) continue;
            const children = [];
            const inlineState = {src: text, md, env: state.env, pos: 0, tokens: children};
            while (inlineState.pos < text.length) {
              if (!md.inline.ruler.__rules__[0].fn(inlineState, false)) inlineState.pos++;
            }
            state.tokens.push({type: 'inline', map: [state.line, state.line + 1], content: text, children});
            state.line++;
          }
        },
      },
      inline: {ruler: {__rules__: [{name: 'image', fn: imgRule}], at(n, fn) { const r = this.__rules__.find(x => x.name === n); if (r) r.fn = fn; }}},
      core: {ruler: {after() {}, push() {}}},
      renderer: {rules: {}},
      disable() { return this; },
      enable() { return this; },
      parse(src, env = {}) {
        const tokens = [];
        const st = new this.block.State(src, this, env, tokens);
        this.block.tokenize(st, 0, st.lineMax);
        return tokens;
      },
    };
    return md;
  };



  const {webcrypto} = await import('node:crypto');
  if (!globalThis.crypto?.subtle) Object.defineProperty(globalThis, 'crypto', {value: webcrypto, configurable: true});

  const activeStubs = {};
  for (const [rel, code] of Object.entries(notesStubs)) {
    try { await readFile(join(REPO_ROOT, rel)); } catch { activeStubs[rel] = code; }
  }

  const imported = await importRepoModule('notes/import-pictures.mjs', {
    stubs: activeStubs,
    alsoImport: ['spec/md-assets.mjs'],
  });
  const {importPictures} = imported.main;
  const stagedMdAssets = imported.extra['spec/md-assets.mjs'];
  if (!globalThis.markdownit) {
    stagedMdAssets.configureParser(stagedMdAssets.installMarkdownImages(minimalMdFactory()));
  }
  const gifBytes = minimalGifBytes(4, 4);

  const convertedRes = await importPictures('See ![demo](anim.gif) here.\n', {
    rootId: 'vault',
    sourceName: 'note.md',
    pictures: [{rootId: 'vault', name: 'anim.gif', mime: 'image/gif', bytes: gifBytes}],
    convert: async pic => ({bytes: pic.bytes, codec: 'image/gif'}),
  });
  assert.equal(convertedRes.unresolved.length, 0);
  assert.equal(convertedRes.embedded.length, 1);
  assert.equal(convertedRes.embedded[0].codec, 'image/gif');
  assert.match(convertedRes.text, /data:image\/gif;base64,/);

  const directRes = await importPictures('See ![[anim.gif]] here.\n', {
    rootId: 'vault',
    sourceName: 'note.md',
    pictures: [{rootId: 'vault', name: 'anim.gif', mime: 'image/gif', bytes: gifBytes}],
  });
  assert.equal(directRes.unresolved.length, 0);
  assert.equal(directRes.embedded.length, 1);
  assert.equal(directRes.embedded[0].codec, 'image/gif');

  const badGifRes = await importPictures('See ![bad](broken.gif) here.\n', {
    rootId: 'vault',
    sourceName: 'note.md',
    pictures: [{rootId: 'vault', name: 'broken.gif', mime: 'image/gif', bytes: new Uint8Array([1, 2, 3])}],
  });
  assert.equal(badGifRes.unresolved.length, 1);
  assert.equal(badGifRes.unresolved[0].reason, 'not_embedded');
});

test('the generated PICTURE_BYTES line survives the public source stripper (the public rebuild proof)', async () => {
  const {stripperFor} = await import('./strip-comments.mjs');
  const {findPictureLimitCopiesInSource} = await import('./check-picture-limits.mjs');
  const rel = 'packages/rapier-embed/contract.mjs';
  const stripped = stripperFor(rel)(await readFile(join(dirname(fileURLToPath(import.meta.url)), '..', rel), 'utf8'));
  assert.deepEqual(findPictureLimitCopiesInSource(stripped, rel), [], 'the stripped contract keeps an allowed line');
});

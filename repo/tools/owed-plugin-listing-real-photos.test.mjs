// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, readdirSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';

const defaultRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const ROOT = resolve(process.env.RAPIER_TEST_SOURCE_ROOT || defaultRoot);
const require = createRequire(import.meta.url);

function readPngTextChunks(buf) {
  const texts = [];
  let off = 8;
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    if (type === 'tEXt' || type === 'iTXt' || type === 'zTXt') {
      texts.push(buf.subarray(off + 8, off + 8 + len).toString('latin1'));
    }
    off += 12 + len;
  }
  return texts.join('\n');
}

function cropRgba(img, x0, y0, w, h) {
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const srcStart = ((y0 + y) * img.width + x0) * 4;
    data.set(img.data.subarray(srcStart, srcStart + w * 4), y * w * 4);
  }
  return {width: w, height: h, data};
}

test('plugin-listing-pictures-show-real-photos-only-never-a-screenshot: listing PNGs and photo fixtures contain real photographs, never screenshots of rapier.website or another page', async () => {
  const standinDir = join(ROOT, 'repo/jxl-obsidian/test/standin');
  for (const fn of readdirSync(standinDir)) {
    if (!/\.(ts|mjs)$/.test(fn)) continue;
    const txt = readFileSync(join(standinDir, fn), 'utf8');
    assert.doesNotMatch(txt, /process\.env\.SHOT|Screenshot 2026-|rapier\.website/i, `standin/${fn} must not accept page screenshots`);
  }

  for (const rel of ['repo/jxl-obsidian/README.md', 'apps/video-shrinker/obsidian/README.md']) {
    const md = readFileSync(join(ROOT, rel), 'utf8');
    const imgs = [...md.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)].map(m => m[1]);
    for (const url of imgs) {
      assert.doesNotMatch(url, /rapier\.website/i, `${rel} image ${url} must not be a rapier.website screenshot`);
    }
  }

  const outDir = mkdtempSync(join(tmpdir(), 'jxl-classify-'));
  try {
    const {build} = require('esbuild');
    await build({
      entryPoints: [
        join(defaultRoot, 'repo/jxl-obsidian/src/core/classify.ts'),
        join(defaultRoot, 'repo/jxl-obsidian/src/core/png.ts'),
      ],
      bundle: true,
      platform: 'node',
      format: 'esm',
      outdir: outDir,
      outExtension: {'.js': '.mjs'},
    });
    const classifyMod = await import(pathToFileURL(join(outDir, 'classify.mjs')).href);
    const pngMod = await import(pathToFileURL(join(outDir, 'png.mjs')).href);
    const classify = classifyMod.classify || classifyMod.default;

    for (const rel of ['repo/jxl-obsidian/docs/embed.png', 'repo/jxl-obsidian/docs/convert.png', 'repo/jxl-obsidian/test/fixtures/photo.png']) {
      const bytes = readFileSync(join(ROOT, rel));
      assert.doesNotMatch(readPngTextChunks(bytes), /rapier\.website/i, `${rel} carries rapier.website metadata`);
      const decoded = await pngMod.decodePng(new Uint8Array(bytes));
      assert.ok(decoded, `decodePng failed on ${rel}`);
      const region = rel.endsWith('embed.png')
        ? cropRgba(decoded, Math.floor(decoded.width * 0.35), Math.floor(decoded.height * 0.25), Math.floor(decoded.width * 0.4), Math.floor(decoded.height * 0.6))
        : rel.endsWith('convert.png')
          ? cropRgba(decoded, Math.floor(decoded.width * 0.35), Math.floor(decoded.height * 0.15), Math.floor(decoded.width * 0.45), Math.floor(decoded.height * 0.3))
          : decoded;
      const verdict = classify(region.data, region.width, region.height);
      const look = typeof verdict === 'string' ? verdict : verdict.look;
      assert.equal(look, 'photo', `${rel} photo region must classify as a real photograph, got ${JSON.stringify(verdict)}`);
    }
  } finally {
    rmSync(outDir, {recursive: true, force: true});
  }
});

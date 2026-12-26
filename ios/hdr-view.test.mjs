// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const engine = resolve(here, '..', 'images', 'jxl', 'v7');

const half = (bits) => {
  const exponent = (bits >> 10) & 31;
  const part = bits & 1023;
  return (bits & 0x8000 ? -1 : 1) * (exponent ? 2 ** (exponent - 15) * (1 + part / 1024) : 2 ** -14 * (part / 1024));
};
const linear = (level) => (level / 255 <= 0.04045 ? level / 255 / 12.92 : ((level / 255 + 0.055) / 1.055) ** 2.4);

test('an HDR phone photo is shown with its gain map, and an ordinary one is refused', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'jxl-hdr-view-'));
  const { fetch, postMessage } = globalThis;
  try {
    const web = join(scratch, 'EngineWeb');
    cpSync(join(here, 'JPEGXL', 'EngineWeb'), web, { recursive: true });
    mkdirSync(join(web, 'jpegxl'), { recursive: true });
    for (const name of ['decode', 'metadata', 'jpeg', 'max', 'verify', 'hdr', 'animation']) {
      writeFileSync(join(web, 'jpegxl', `${name}.mjs`), `export * from ${JSON.stringify(pathToFileURL(join(engine, `${name}.mjs`)).href)};\n`);
    }
    const inputs = new Map();
    const outputs = new Map();
    let last = null;
    globalThis.fetch = async (path, init = {}) => {
      if (init.body) {
        outputs.set(String(path).slice(6), Uint8Array.from(new Uint8Array(init.body.buffer ?? init.body, init.body.byteOffset ?? 0, init.body.byteLength)));
        return { ok: true, status: 204 };
      }
      const bytes = inputs.get(String(path).slice(5));
      return bytes ? { ok: true, status: 200, arrayBuffer: async () => bytes.slice().buffer } : { ok: false, status: 404 };
    };
    globalThis.postMessage = (message) => { if (message?.type === 'done' || message?.type === 'error') last = message; };
    const { executeJob, extractIsoBox, readGainMapMetadata } = await import(pathToFileURL(join(web, 'encoder.mjs')).href);
    const { recompress } = await import(pathToFileURL(join(engine, 'jpeg.mjs')).href);
    const { decode } = await import(pathToFileURL(join(engine, 'decode.mjs')).href);
    const show = async (jpeg) => {
      const { bytes } = await recompress(new Uint8Array(readFileSync(jpeg)), { effort: 1, gainMap: true });
      inputs.set('view', bytes);
      await executeJob({ id: 'view', op: 'decodeHDR', mime: 'image/jxl' });
      return bytes;
    };

    const bytes = await show(join(engine, 'jobs', 'pictures', 'camera-iphone16.jpg'));
    assert.equal(last.type, 'done', last.message);
    const { width, height, peakLuminanceRatio } = last.meta;
    const base = await decode(bytes, { format: 'uint8', colorSpace: 'original' });
    assert.deepEqual([width, height], [base.width, base.height]);

    const { payload } = extractIsoBox(bytes, 'jhgm');
    const metadataSize = (payload[1] << 8) | payload[2];
    const metadata = readGainMapMetadata(payload.subarray(3, 3 + metadataSize));
    assert.ok(metadata.headroom > 1, 'the photo has room above white');
    const map = await decode(payload.subarray(3 + metadataSize + 1 + payload[3 + metadataSize] + 4), { format: 'uint8', colorSpace: 'original' });
    assert.equal(map.width > map.height, width > height, 'the map lies the way the picture does');

    const shown = new Uint16Array(outputs.get('view/result').buffer);
    assert.equal(shown.length, width * height * 4);
    let checked = 0;
    let brightest = 0;
    for (let y = 60; y < height - 60; y += 97) {
      for (let x = 60; x < width - 60; x += 89) {
        const mapAt = (Math.floor(((y + 0.5) * map.height) / height) * map.width + Math.floor(((x + 0.5) * map.width) / width)) * 4;
        const around = [0, 4, -4, map.width * 4, -map.width * 4].map((step) => map.data[mapAt + step]);
        if (Math.max(...around) - Math.min(...around) > 2) continue;
        const at = (y * width + x) * 4;
        for (let c = 0; c < 3; c++) {
          const color = metadata.colors[metadata.colors.length === 3 ? c : 0];
          const stops = color.min + (color.max - color.min) * (map.data[mapAt + c] / 255) ** (1 / color.gamma);
          const expected = Math.max(0, (linear(base.data[at + c]) + color.offsetBase) * 2 ** stops - color.offset);
          const got = half(shown[at + c]);
          assert.ok(Math.abs(got - expected) <= 0.03 * expected + 0.002, `${x},${y} color ${c}: ${got} for ${expected}`);
          brightest = Math.max(brightest, got);
          checked++;
        }
      }
    }
    assert.ok(checked > 1_000, `${checked} places compared`);
    assert.ok(peakLuminanceRatio >= brightest * 0.99 && peakLuminanceRatio <= 2 ** metadata.headroom * 1.05, String(peakLuminanceRatio));
    assert.ok(peakLuminanceRatio > 1.02);

    await show(join(here, 'JPEGXL', 'DemoLibrary', 'IMG_4601.JPG'));
    assert.equal(last.type, 'error');
    assert.equal(last.code, 'JXL_UNSUPPORTED');
  } finally {
    globalThis.fetch = fetch;
    globalThis.postMessage = postMessage;
    rmSync(scratch, { recursive: true, force: true });
  }
});

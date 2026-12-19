import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { traceRgbaToSvg } from '../images/svg-trace.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, '..');

test('Rapier uses its own zero-dependency repo/images/svg-trace.mjs tracer', () => {
  const traceSrc = fs.readFileSync(path.join(REPO, 'images/svg-trace.mjs'), 'utf8');
  assert.doesNotMatch(traceSrc, /from\s+['"](?:vtracer|potrace|imagetracerjs)/i);

  const w = 16, h = 16;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const inside = x >= 4 && x <= 11 && y >= 4 && y <= 11;
      rgba[i] = inside ? 24 : 244;
      rgba[i + 1] = inside ? 92 : 244;
      rgba[i + 2] = inside ? 196 : 240;
      rgba[i + 3] = 255;
    }
  }
  const result = traceRgbaToSvg(rgba, w, h, { colors: 2, detail: 'high' });
  assert.equal(typeof result.svg, 'string');
  assert.match(result.svg, /^<svg\b/);
  assert.match(result.svg, /data-rapier-traced="1"/);
});

test('negative control throws on empty zero-dimension pixel buffer', () => {
  assert.throws(() => traceRgbaToSvg(new Uint8ClampedArray(0), 0, 0), /Invalid image buffer/);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import './JPEGXL/EngineWeb/page.mjs';
import { toneMapHDRToSRGB } from './JPEGXL/EngineWeb/encoder.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const readText = (...parts) => readFileSync(join(here, ...parts), 'utf8');

test('SVG rasterizeSvgPlan, HDR toneMapHDRToSRGB, and AVIF/avis/SVG/BMP/ICO/EXR/HDR intake match web and Android', () => {
  assert.deepEqual(globalThis.rapierJXL.planSvg(800, 400, 0), { width: 800, height: 400 });
  assert.deepEqual(globalThis.rapierJXL.planSvg(4000, 2000, 1280), { width: 1280, height: 640 });
  assert.throws(() => globalThis.rapierJXL.planSvg(0, 100), /Choose a valid SVG image/);
  assert.throws(() => globalThis.rapierJXL.planSvg(20000, 20000, 0, 268_435_456), /Over 268 megapixels/);

  const hdrPixels = new Float32Array([
    0.25, 0.25, 0.25, 1.0,
    4.0, 2.0, 1.0, 1.0,
  ]);
  const mapped = toneMapHDRToSRGB({ width: 2, height: 1, data: hdrPixels });
  assert.equal(mapped.width, 2);
  assert.equal(mapped.height, 1);
  assert.equal(mapped.data.byteLength, 8);
  assert.ok(mapped.data[4] > mapped.data[0]);
  assert.equal(mapped.data[7], 255);

  const filesSwift = readText('JPEGXL', 'IO', 'JXLFilesService.swift');
  const typesSwift = readText('Shared', 'JXLTypes.swift');
  const engineSwift = readText('JPEGXL', 'Engine', 'JXLEngine.swift');
  const makerSwift = readText('JPEGXL', 'UI', 'JXLAnimationMakerModel.swift');
  const glitchScreenSwift = readText('JPEGXL', 'UI', 'JXLGlitchScreen.swift');
  const glitchModelSwift = readText('JPEGXL', 'UI', 'JXLGlitchModel.swift');
  const sceneSwift = readText('JPEGXL', 'UI', 'JXLSceneRenderer.swift');

  for (const ext of ['avif', 'svg', 'bmp', 'ico']) {
    assert.match(filesSwift, new RegExp(`"${ext}"`));
  }
  assert.match(typesSwift, /public static func isSVG\(_ data: Data\) -> Bool/);
  assert.match(typesSwift, /public static func isICO\(_ data: Data\) -> Bool/);
  assert.match(typesSwift, /public static func isAnimatedAVIF\(_ data: Data\) -> Bool/);
  assert.match(engineSwift, /public func rasterizeSVG\(/);
  assert.match(engineSwift, /public func decodeHDRFileToSRGB\(/);
  assert.match(makerSwift, /JXLSignature\.isAnimatedAVIF\(at: fileURL\)/);
  assert.match(glitchScreenSwift, /JXLUTType\.openEXR/);
  assert.match(glitchScreenSwift, /JXLUTType\.radianceHDR/);
  assert.match(glitchModelSwift, /engine\.decodeHDRFileToSRGB\(/);
  assert.match(sceneSwift, /"avif", "bmp", "ico"/);
});

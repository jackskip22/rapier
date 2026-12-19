import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {serverSourceFiles} from './stage-server.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));

test('the Door server graph stages with no browser worker loader in it', async () => {
  const files = await serverSourceFiles(root);
  assert.ok(files.has('mcp/svg-export.mjs'), 'the SVG export is in the server graph');
  assert.ok(![...files.keys()].some(path => /images\/jxl\/v7\/worker-start\.mjs$/.test(path)), 'no v7 worker loader');
});

test('the SVG export refuses malformed JPEG XL and traces valid JPEG XL through the hosted paint decoder', async () => {
  const {readFileSync} = await import('node:fs');
  const {configureHostedPaintRaster} = await import('../mcp/paint-raster.mjs');
  const {encode} = await import('../images/jxl/v7/still.mjs');
  const {exportSvgFromMarkdown} = await import('../mcp/svg-export.mjs');
  const bad = 'data:image/jxl;base64,' + Buffer.from([0xff, 0x0a, 0, 0]).toString('base64');
  const refused = await exportSvgFromMarkdown({text: `![a](${bad})\n`, filename: 'a.md', docKind: 'markdown'});
  assert.equal(refused.reason, 'export_render_unavailable');
  configureHostedPaintRaster(readFileSync(new URL('./vendor/jxl-oxide/jxl_oxide_wasm_bg.wasm', import.meta.url)));
  const pixels = new Uint8Array(8 * 8 * 4);
  for (let i = 0; i < pixels.length; i += 4) { pixels[i] = 18; pixels[i + 1] = 165; pixels[i + 2] = 148; pixels[i + 3] = 255; }
  const encoded = await encode({width: 8, height: 8, data: pixels}, {fidelity: 'exact', effort: 1});
  const valid = 'data:image/jxl;base64,' + Buffer.from(encoded.bytes).toString('base64');
  const traced = await exportSvgFromMarkdown({text: `![a](${valid})\n`, filename: 'a.md', docKind: 'markdown'});
  assert.equal(traced.mimeType, 'image/svg+xml');
  assert.match(new TextDecoder().decode(traced.bytes), /<svg\b/);
});

// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {encodePaintRaster} from '../draw/agent-paint.mjs';
import {decode} from '../images/jxl/v7/decode.mjs';
import {encode as encodeStill} from '../images/jxl/v7/still.mjs';

const layer = (width, height) => {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const at = (y * width + x) * 4, wet = Math.abs(y - height / 2 - height / 5 * Math.sin(x / 23)) < height / 7;
    data.set(wet ? [40 + x % 180, 90, 200 - y % 150, 120 + (x + y) % 136] : [x % 251, y % 199, (x ^ y) & 255, 0], at);
  }
  return {data, width, height};
};
const bytesOf = url => Uint8Array.from(atob(url.slice('data:image/jxl;base64,'.length)), c => c.charCodeAt(0));

test('an agent painting comes back exact, at its size, RGB under alpha 0 included', async () => {
  for (const [width, height] of [[1, 1], [37, 5], [300, 200]]) {
    const pixels = layer(width, height), url = await encodePaintRaster(pixels);
    assert.match(url, /^data:image\/jxl;base64,/);
    const bytes = bytesOf(url);
    const reference = await encodeStill({width, height, data: new Uint8Array(pixels.data)}, {fidelity: 'exact', effort: 2});
    assert.deepEqual(bytes, reference.bytes, `${width}x${height}: saved layer matches the full encoder`);
    const decoded = await decode(bytes);
    assert.deepEqual([decoded.width, decoded.height, decoded.data.length], [width, height, pixels.data.length], `${width}x${height}: size`);
    let differ = 0; for (let at = 0; at < pixels.data.length; at++) if (decoded.data[at] !== pixels.data[at]) differ++;
    assert.equal(differ, 0, `${width}x${height}: ${differ} samples differ`);
  }
});

test('an abort before or during the encode publishes nothing', async () => {
  const before = new AbortController(); before.abort(new Error('closed'));
  await assert.rejects(encodePaintRaster(layer(64, 64), {signal: before.signal}));
  const during = new AbortController(), job = encodePaintRaster(layer(1024, 768), {signal: during.signal});
  during.abort(new Error('closed'));
  await assert.rejects(job);
});

test('a large layer: time and memory (observed)', async () => {
  const pixels = layer(2048, 1536), start = performance.now(), heap = process.memoryUsage();
  const url = await encodePaintRaster(pixels);
  const after = process.memoryUsage(), ms = Math.round(performance.now() - start);
  const bytes = bytesOf(url);
  console.log(`# 2048x1536 exact e2: ${ms} ms, ${bytes.length} bytes, array buffers +${Math.round((after.arrayBuffers - heap.arrayBuffers) / 1048576)} MiB, rss +${Math.round((after.rss - heap.rss) / 1048576)} MiB`);
  const original = await encodeStill({width: pixels.width, height: pixels.height, data: new Uint8Array(pixels.data)}, {fidelity: 'exact', effort: 2});
  assert.deepEqual(bytes, original.bytes, 'a multi-group painter layer keeps the original exact file');
});

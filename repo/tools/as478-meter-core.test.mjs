// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import {unifiedMeterBands, planPyramid25, finishJodFromBands} from '../images/jxl/unified-meter.mjs';
import {unifiedRebuildStrips} from '../images/jxl/photo-unified-strips.mjs';
import {runStripTask} from '../images/jxl/unified-meter-strip-transport.mjs';

function picture(width, height, seed = 0) {
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const at = (y * width + x) * 4;
    for (let c = 0; c < 3; c++) rgba[at + c] = (x * 7 + y * 11 + c * 31 + seed * (1 + (x * y) % 13)) % 256;
    rgba[at + 3] = 255;
  }
  return rgba;
}

function feed(stream, width, reference, first, second, end = stream.end) {
  for (let y = stream.rows; y < end;) {
    const count = Math.min(64, end - y), start = y * width * 4, stop = (y + count) * width * 4;
    stream.push(y, count, reference.subarray(start, stop), first.subarray(start, stop), second?.subarray(start, stop));
    y += count;
  }
}

function readings(stream, two = false) {
  return two ? [stream.finish([], 0), stream.finish([], 1)] : [stream.finish()];
}

test('restoring an earlier first-pass snapshot resets the stored-reference readiness', () => {
  const width = 257, height = 385, reference = picture(width, height), first = picture(width, height, 1), second = picture(width, height, 2);
  for (const views of [1, 2]) {
    const stream = unifiedMeterBands(width, height, {keepMasks: true, views});
    try {
      feed(stream, width, reference, first, second, 64);
      const beforeReferenceCompleted = stream.save();
      feed(stream, width, reference, first, second);
      const expected = readings(stream, views === 2);
      stream.restore(beforeReferenceCompleted);
      feed(stream, width, reference, first, second);
      assert.deepEqual(readings(stream, views === 2), expected, `views ${views}: resume must not skip unfinished reference rows`);
    } finally { stream.release(); }
  }
});

test('a new stream resumes a cached-reference snapshot exactly', () => {
  const width = 257, height = 385, reference = picture(width, height), first = picture(width, height, 1), second = picture(width, height, 2);
  const options = {keepMasks: true, views: 2}, stream = unifiedMeterBands(width, height, options), resumed = unifiedMeterBands(width, height, options);
  try {
    feed(stream, width, reference, first, second);
    readings(stream, true);
    stream.rewind();
    feed(stream, width, reference, second, first, 128);
    const saved = stream.save();
    feed(stream, width, reference, second, first);
    const expected = readings(stream, true);
    resumed.restore(saved);
    feed(resumed, width, reference, second, first);
    assert.deepEqual(readings(resumed, true), expected);
  } finally { stream.release(); resumed.release(); }
});

test('coarse streams accept and resume their own snapshots with either cache setting', () => {
  const width = 129, height = 1025, reference = picture(width, height), first = picture(width, height, 1);
  for (const keepMasks of [false, true]) {
    const stream = unifiedMeterBands(width, height, {coarse: true, keepMasks});
    try {
      feed(stream, width, reference, first, null, 128);
      const saved = stream.save();
      assert.equal(stream.validateSnapshot(saved), true);
      feed(stream, width, reference, first);
      const expected = stream.finish();
      stream.restore(saved);
      feed(stream, width, reference, first);
      assert.deepEqual(stream.finish(), expected);
    } finally { stream.release(); }
  }
});

test('a strip with imported masks accepts and resumes its own snapshot', () => {
  const width = 129, height = 2905, reference = picture(width, height), first = picture(width, height, 1), second = picture(width, height, 2);
  const options = {rows: [512, 1024], top: 3, views: 2};
  const seed = unifiedMeterBands(width, height, {...options, wantMasks: true});
  let masks;
  try { feed(seed, width, reference, first, second); masks = seed.finish().masks; }
  finally { seed.release(); }
  const stream = unifiedMeterBands(width, height, {...options, masks});
  try {
    feed(stream, width, reference, first, second, stream.first + 64);
    const saved = stream.save();
    assert.equal(stream.validateSnapshot(saved), true);
    feed(stream, width, reference, first, second);
    const expected = stream.finish();
    stream.restore(saved);
    feed(stream, width, reference, first, second);
    assert.deepEqual(stream.finish(), expected);
    stream.rewind();
    feed(stream, width, reference, first, second);
    assert.deepEqual(stream.finish(), expected);
  } finally { stream.release(); }
});

test('two-view cached and coarse readings stay exact over repeated candidates', () => {
  for (const [width, height] of [[1, 1], [7, 17], [64, 48], [127, 129], [129, 1025], [257, 385]]) {
    const reference = picture(width, height), first = picture(width, height, 1), second = picture(width, height, 2);
    const expected = [first, second].map(candidate => {
      const stream = unifiedMeterBands(width, height);
      try { feed(stream, width, reference, candidate); return stream.finish(); }
      finally { stream.release(); }
    });
    const layout = planPyramid25(width, height);
    for (const keepMasks of [false, true]) {
      const pair = unifiedMeterBands(width, height, {keepMasks, views: 2});
      try {
        const bytes = pair.memoryBytes;
        for (let pass = 0; pass < 3; pass++) {
          feed(pair, width, reference, first, second);
          assert.deepEqual(readings(pair, true), expected, `${width}x${height}, cache ${keepMasks}, pass ${pass}`);
          assert.equal(pair.memoryBytes, bytes);
          if (pass < 2) pair.rewind();
        }
      } finally { pair.release(); }
      if (layout.pyrHeight) {
        const q = expected[0].qPerCh.map(channel => { const out = channel.slice(); out[0] = 0; return out; });
        const bound = finishJodFromBands(q, layout.numBands, layout.pyrHeight);
        const coarse = unifiedMeterBands(width, height, {keepMasks, coarse: true});
        try {
          for (let pass = 0; pass < 3; pass++) {
            feed(coarse, width, reference, first);
            assert.ok(Object.is(coarse.finish().jod, bound.jod), `${width}x${height}, coarse cache ${keepMasks}, pass ${pass}`);
            if (pass < 2) coarse.rewind();
          }
        } finally { coarse.release(); }
      }
    }
  }
});

test('helper strips at 1, 3 and 7 keep both views exact with cold and warm masks and local replay', () => {
  const width = 129, height = 1025, reference = picture(width, height), first = picture(width, height, 1), second = picture(width, height, 2);
  const pair = unifiedMeterBands(width, height, {views: 2});
  let expected;
  try { feed(pair, width, reference, first, second); expected = readings(pair, true); }
  finally { pair.release(); }
  const rows = (y, count) => ({refRows: reference.subarray(y * width * 4, (y + count) * width * 4),
    packageRows: first.subarray(y * width * 4, (y + count) * width * 4), nativeRows: second.subarray(y * width * 4, (y + count) * width * 4)});
  for (const helpers of [1, 3, 7]) {
    const store = {masks: []};
    let cacheBytes;
    for (let pass = 0; pass < 3; pass++) {
      const gen = unifiedRebuildStrips(reference, width, height, planPyramid25(width, height), {}, rows, helpers, () => {}, store);
      let step = gen.next();
      while (!step.done) {
        let reply;
        if (step.value.offload === 'run' && pass !== 2) reply = runStripTask(step.value.task, {unifiedMeterBands});
        step = gen.next(reply);
      }
      assert.deepEqual(step.value, expected, `helpers ${helpers}, pass ${pass}`);
      const bytes = store.masks.flat().reduce((n, mask) => n + mask.byteLength, 0);
      if (cacheBytes === undefined) cacheBytes = bytes;
      assert.equal(bytes, cacheBytes);
    }
  }
});

// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import {encoderDecoderInputs, captureRebuildInputs} from './jxl-encoder-inputs.mjs';

test('an encoder output with a decoder input is named; /decode and clean encoders are not', () => {
  const metafile = {outputs: {
    'dist/capture-complete.mjs': {inputs: {'images/jxl/photo-rebuild.mjs': {}, 'images/jxl/decode-kernels-bytes.mjs': {}}},
    'dist/still.worker.mjs': {inputs: {'images/jxl/brotli-dictionary.mjs': {}}},
    'dist/max.mjs': {inputs: {'images/jxl/decode-frame.mjs': {}}},
    'dist/upload.mjs': {inputs: {'images/jxl/rebuild-kernels-bytes.mjs': {}, 'images/jxl/kernel-engine.mjs': {}}},
    'dist/decode.mjs': {inputs: {'images/jxl/decode-frame.mjs': {}}},
  }};
  assert.deepEqual(encoderDecoderInputs(metafile), [
    {output: 'capture-complete.mjs', inputs: ['decode-kernels-bytes.mjs']},
    {output: 'still.worker.mjs', inputs: ['brotli-dictionary.mjs']},
    {output: 'max.mjs', inputs: ['decode-frame.mjs']}]);
});

test('capture-complete may carry the picture rebuild, never the whole-photo measure; lean capture carries neither', () => {
  const metafile = {outputs: {
    'dist/capture-complete.mjs': {inputs: {'images/jxl/photo-rebuild.mjs': {}, 'images/jxl/rebuild-kernels-bytes.mjs': {}, 'images/jxl/native-picture.mjs': {}}},
    'dist/capture-complete.worker.mjs': {inputs: {'images/jxl/photo-whole-rebuild.mjs': {}}},
    'dist/capture.mjs': {inputs: {'images/jxl/rgb8-output.mjs': {}, 'images/jxl/photo-rebuild.mjs': {}}},
    'dist/rapier.mjs': {inputs: {'images/jxl/photo-rebuild.mjs': {}}},
    'dist/max.mjs': {inputs: {'images/jxl/photo-rebuild.mjs': {}}},
  }};
  assert.deepEqual(captureRebuildInputs(metafile), [
    {output: 'capture-complete.worker.mjs', inputs: ['photo-whole-rebuild.mjs']},
    {output: 'capture.mjs', inputs: ['photo-rebuild.mjs']}]);
});

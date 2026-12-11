// SPDX-License-Identifier: MIT
import {bandedRGBA} from './photo-reconstruct-bands.mjs';
import {selectedYCbCrRGBA} from './photo-ycbcr-shown.mjs';
import {nativeBandOf} from './photo-output.mjs';
import {lookOf, jodAt, meterScorer} from './photo-look-meter.mjs';
import {fault} from './fault.mjs';

const GUARD = 1e-9;
export function bespokeLookMeasure(data, width, height, signal) {
  const meter = meterScorer(data, width, height), native = nativeBandOf(width);
  return {
    measure(image, want) {
      signal?.throwIfAborted();
      if (want?.arithmetic || want?.butteraugli) throw fault('JXL_INTERNAL', 'photo-look:want');
      const shown = image.ycbcr ? selectedYCbCrRGBA(image, {space: 'srgb'}, signal, true) : bandedRGBA(image, 512, native);
      return {ssimulacra2: lookOf(want?.minScore === undefined ? meter.score(shown) : meter.scoreBounded(shown, jodAt(want.minScore) - GUARD).jod)};
    },
    destroy() { meter.release(); },
  };
}

// SPDX-License-Identifier: AGPL-3.0-only
import {basename} from 'node:path';

export const JPEGA_MEASUREMENT_FILES = Object.freeze(['jfif.mjs', 'jpeg-reconstruction.mjs', 'jpeg-kernels.mjs']);
const rules = {
  'jfif.mjs': [
    ['const allPackedComp = !frame.progressive', 'const allPackedComp = __RAPIER_JXL_JPEGA__ && !frame.progressive'],
    ['if (packedComp) {', 'if (__RAPIER_JXL_JPEGA__ && packedComp) {'],
    ['const decoded = frame.progressive || !kernels || (frame.bands && journaling())',
      'const decoded = frame.progressive || !kernels || (frame.bands && (!__RAPIER_JXL_JPEGA__ || journaling()))'],
    ['if (choices && decoded.canonical', 'if (__RAPIER_JXL_JPEGA__ && choices && decoded.canonical'],
  ],
  'jpeg-reconstruction.mjs': [
    ['if (state.certifiedEnd !== undefined)', 'if (__RAPIER_JXL_JPEGA__ && state.certifiedEnd !== undefined)'],
    ['const cert = !journaling()', 'const cert = __RAPIER_JXL_JPEGA__ && !journaling()'],
    ['const cert = CERTIFIED_SCANS.get(row)', 'const cert = __RAPIER_JXL_JPEGA__ && CERTIFIED_SCANS.get(row)'],
    ['const canKernelBands = banded &&', 'const canKernelBands = __RAPIER_JXL_JPEGA__ && banded &&'],
    ['const cert = expected &&', 'const cert = __RAPIER_JXL_JPEGA__ && expected &&'],
  ],
  'jpeg-kernels.mjs': [
    ['const banded = !!frame.bands', 'const banded = __RAPIER_JXL_JPEGA__ && !!frame.bands'],
    ['const limitY = loadBand ?', 'const limitY = __RAPIER_JXL_JPEGA__ && loadBand ?'],
    ['if (loadBand) loadBand(y0);', 'if (__RAPIER_JXL_JPEGA__ && loadBand) loadBand(y0);'],
    ['const baseRow = y0 * e.v - (e.row0 || 0);',
      'const baseRow = __RAPIER_JXL_JPEGA__ ? y0 * e.v - (e.row0 || 0) : y0 * e.v;'],
    ['canonical: u32[(DPARAMS >> 2) + 12] === 0',
      'canonical: __RAPIER_JXL_JPEGA__ && u32[(DPARAMS >> 2) + 12] === 0'],
  ],
};
export function jpegaMeasurementSource(path, source, off = false) {
  if (!off) return source;
  const edits = rules[basename(path)];
  if (!edits) return source;
  for (const [from, to] of edits) {
    if (source.split(from).length !== 2)
      throw new Error('jpega measurement source drift: ' + basename(path) + ': ' + from);
    source = source.replace(from, to);
  }
  return source;
}

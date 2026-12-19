// SPDX-License-Identifier: AGPL-3.0-only
import {LOOK_SCALE} from '../images/jxl/look-scale-data.mjs';
import {fittedUnifiedLookScale} from '../images/jxl/unified-look-scale.mjs';

export function meterBuildInputs(table = LOOK_SCALE) {
  for (const name of ['JXL_UNIFIED_METER', 'JXL_S2_LOOK'])
    if (process.env[name] !== undefined && !['0', '1'].includes(process.env[name])) throw new Error(name + ' must be 0 or 1');
  const high = process.env.JXL_UNIFIED_METER !== '0', low = process.env.JXL_S2_LOOK !== '1';
  if (low && process.env.JXL_UNIFIED_LOOK) throw new Error('JXL_UNIFIED_LOOK is a high-effort research override and cannot replace the low-effort fitted scale');
  if ((high || low) && !process.env.JXL_UNIFIED_LOOK) fittedUnifiedLookScale(table);
  return {high, low, enabled: high || low};
}

export const UNSTEPPED = /^(rapier|serve|metadata|codec|decode|animation|format|cli|polyfill|hdr|helpers|capture-groups)(\.|$)/;

export function entryDefines(name) {
  const meter = meterBuildInputs();
  return {
    __RAPIER_JXL_UPLOAD__: String(/^upload(\.|$)/.test(name)), __RAPIER_JXL_JPEG__: String(/^jpeg(\.|$)/.test(name)),
    __RAPIER_JXL_JPEG_PIXELS__: String(/^(jpeg(\.|$)|verify\.node$)/.test(name)),
    __RAPIER_JXL_UNSTEPPED__: String(UNSTEPPED.test(name)),
    __RAPIER_JXL_NO_HELPERS__: String(/^(serve|metadata|codec|decode|jpeg|capture)(\.|$)/.test(name)),
    __RAPIER_JXL_CAPTURE_LEAN__: String(/^capture(\.|$)/.test(name)),
    __RAPIER_JXL_CAPTURE_PHOTO__: String(/^capture-(photo|complete)(\.|$)/.test(name)),
    __RAPIER_JXL_ENTROPY_LEAN__: String(!/^(rapier|max|jpeg)(\.|$)/.test(name)),
    __RAPIER_JXL_NO_GPU__: String(/^capture-complete(\.|$)/.test(name)),
    __RAPIER_JXL_PAGE_RECTS__: String(/^(capture-(photo|complete)|upload|resumable|cli)(\.|$)/.test(name)),
    __RAPIER_JXL_RAPIER__: String(/^rapier(\.|$)/.test(name)),
    __RAPIER_JXL_STILL__: String(/^(rapier|max|still|animation)(\.|$)/.test(name)),
    __RAPIER_JXL_TEN_DEVICE__: String(/^max(\.|$)/.test(name)),
    __RAPIER_JXL_EFFORT_TEN__: String(/^max(\.|$)/.test(name)),
    __RAPIER_JXL_RECOMPRESS__: String(/^(max|still|upload|animation|format|jpeg)(\.|$)/.test(name)),
    __RAPIER_JXL_METADATA__: String(/^metadata(\.|$)/.test(name)),
    __RAPIER_JXL_FORMAT__: String(/^format(\.|$)/.test(name)),
    __RAPIER_JXL_PROGRESSIVE__: String(/^(format|max|still|animation|upload)(\.|$)/.test(name)),
    __RAPIER_JXL_SAMPLE__: String(name === 'verify' || /^resumable(\.|$)/.test(name)),
    __RAPIER_JXL_LIBJXL_S2__: String(/^(verify|resumable)(\.|$)/.test(name)),
    __RAPIER_JXL_CLI__: String(name === 'cli'),
    __RAPIER_JXL_STAGES__: String(process.env.JXL_STAGE_TRACE === '1'),
    __RAPIER_JXL_TEACH__: String(process.env.JXL_TEACH === '1'),
    __RAPIER_JXL_SMALL_HOST__: String(/^(rapier|max|still|upload)(\.(?!browser$)|$)/.test(name)),
    __RAPIER_JXL_S2_LOOK__: String(!meter.low)
  };
}


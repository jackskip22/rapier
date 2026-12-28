// SPDX-License-Identifier: MIT
export const WORD_SIDECAR_OPEN = '<!-- rapier-word:v1\n';
export const WORD_PACKED_OPEN = '<!-- rapier-word:v2\n';
export const wordRecordAt = (source, lead = '') => Math.max(source.lastIndexOf(lead + WORD_SIDECAR_OPEN), source.lastIndexOf(lead + WORD_PACKED_OPEN));
export const WORD_BLANK = '\ua66e';
export function isWordSidecarBlock(raw) {
  return typeof raw === 'string' && /^<!-- rapier-word:v[12]\r?\n[^\r\n]*\r?\n-->[ \t\r\n]*$/.test(raw);
}

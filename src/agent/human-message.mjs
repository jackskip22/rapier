// SPDX-License-Identifier: AGPL-3.0-only

export const HUMAN_MESSAGE_CODE_POINTS = 2000;
export function clipHumanMessage(value) {
  const raw = String(value ?? '');
  let end = 0, count = 0;
  for (const point of raw) {
    if (count++ === HUMAN_MESSAGE_CODE_POINTS) break;
    end += point.length;
  }
  return {text: raw.slice(0, end), truncated: end < raw.length};
}
export const count = {type: 'integer', minimum: 0};

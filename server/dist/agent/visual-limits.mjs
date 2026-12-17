// Visual capture bounds shared by the Share film rasterizer and Agent visual inspection. SPDX-License-Identifier: AGPL-3.0-only.
export const VISUAL_LIMITS = Object.freeze({pixels: 4 * 1024 * 1024, edge: 4096, imageBytes: 2 * 1024 * 1024});

export function visualDimensions(width, height) {
  return Number.isSafeInteger(width) && width > 0 && width <= VISUAL_LIMITS.edge &&
    Number.isSafeInteger(height) && height > 0 && height <= VISUAL_LIMITS.edge && width * height <= VISUAL_LIMITS.pixels;
}

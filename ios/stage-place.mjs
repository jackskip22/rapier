// SPDX-License-Identifier: MIT
import { copyFileSync, mkdirSync } from 'node:fs';

export function stagePlace() {
  mkdirSync(new URL('./JPEGXL/EngineWeb/vendor/', import.meta.url), { recursive: true });
  copyFileSync(new URL('../jxl/place.mjs', import.meta.url), new URL('./JPEGXL/EngineWeb/vendor/place.mjs', import.meta.url));
}

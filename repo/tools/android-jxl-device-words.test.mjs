// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

test('JPEG XL view substitutes this device for this browser when RapierPlatform.environment.native is true', () => {
  const src = readFileSync(new URL('../jxl/view.js', import.meta.url), 'utf8');
  const codeLines = src.split('\n').filter(line => !line.trim().startsWith('//') && !line.trim().startsWith('*'));
  const hardcoded = codeLines.filter(line => /['"`][^'"`]*\bthis browser\b[^'"`]*['"`]/.test(line) && !line.includes('this device'));
  assert.equal(hardcoded.length, 0, 'jxl/view.js must not hardcode "this browser" on native hosts: ' + hardcoded.join(' || '));
  assert.match(src, /RapierPlatform\?\.environment\?\.native\s*\?\s*['"]this device['"]\s*:\s*['"]this browser['"]/);
});

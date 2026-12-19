// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {partPins} from './artifact-runtime.mjs';

test('a part of exactly 800000 bytes, minified to 8e5, is read', () => {
  const loader = '[{id:"drawing",label:"Drawing",file:"rapier-drawing-9db49fe1283b9a15.txt",bytes:8e5,sri:"abc=",release:"1.2.59"},' +
    '{id:"jxl",label:"JPEG XL converter",file:"rapier-jxl-922bb153e640e89a.txt",bytes:34290,sri:"def=",release:"1.2.59"}]';
  assert.deepEqual(partPins(loader), [['drawing', 'rapier-drawing-9db49fe1283b9a15.txt', 800000, 'abc='], ['jxl', 'rapier-jxl-922bb153e640e89a.txt', 34290, 'def=']]);
});

test('a pin in another shape is refused', () => {
  assert.throws(() => partPins('[{id:"jxl",file:"rapier-jxl-922bb153e640e89a.txt",bytes:1,sri:"x"}]'), /unreadable shape/);
});

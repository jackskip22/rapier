// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {prepareICC} from '../icc-write.mjs';

const fixture = () => new Uint8Array(readFileSync(new URL('../public/test/fixtures/display-p3.icc', import.meta.url)));
const invalid = [{level: '5'}, {level: null}, {compression: null}, {compression: ['auto']}, {level: 5, compression: ['auto']}];
const refused = (profile, options) => assert.throws(() => prepareICC(profile, options), error => error.code === 'JXL_INPUT', JSON.stringify(options));

test('invalid options raise JXL_INPUT on a cold call', () => {
  for (const options of invalid) refused(fixture(), options);
});

test('the same invalid options raise JXL_INPUT on a warm call over a cached valid entry', () => {
  for (const options of invalid) {
    const profile = fixture();
    prepareICC(profile);
    prepareICC(profile, {level: 5, compression: 'auto'});
    refused(profile, options);
  }
});

test('a valid warm call is a cache hit equal to the cold answer', () => {
  const profile = fixture(), cold = prepareICC(profile, {level: 5}), warm = prepareICC(profile, {level: 5});
  assert.notEqual(warm, cold);
  assert.equal(warm.iccData, cold.iccData);
  assert.deepEqual([warm.level, warm.colorChannels], [cold.level, cold.colorChannels]);
  assert.equal(prepareICC(profile).iccData, cold.iccData);
});

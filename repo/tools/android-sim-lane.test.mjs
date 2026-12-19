import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHost} from './android-sim/host.mjs';

const kotlin = readFileSync(new URL('../android/app/src/main/java/app/rapier/NativeTransport.kt', import.meta.url), 'utf8');
const lane = /const val BINARY_LANE = (true|false)/.exec(kotlin);

test('the sim reports the app\'s binaryTransport', () => {
  assert.ok(lane, 'NativeTransport.kt declares BINARY_LANE');
  const host = createHost();
  try { assert.equal(host.state().capabilities.binaryTransport, lane[1] === 'true'); }
  finally { host.dispose?.(); }
});

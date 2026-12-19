// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import {declarations} from './check-satellite-support.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const names = ['_rapierLedgerUnits', '_rapierLedgerSums'];
const ctx = vm.createContext({Math, Float64Array});
vm.runInContext(declarations(readFileSync(resolve(REPO, 'editor/engine.js'), 'utf8'), names) + '\nObject.assign(globalThis, {' + names.join(',') + '});', ctx);

test('starts and the block at an offset agree with the heights added in order, through changes', () => {
  let seed = 3;
  const random = n => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  for (let round = 0; round < 200; round++) {
    const size = 1 + random(300);
    const heights = Array.from({length: size}, () => random(5) === 0 ? 0 : (1 + random(400000)) / 1000);
    const units = Float64Array.from(heights, ctx._rapierLedgerUnits), sums = ctx._rapierLedgerSums(units);
    for (let step = 0; step < 20; step++) {
      const starts = [0];
      for (const value of units) starts.push(starts.at(-1) + value / 64);
      for (let index = 0; index <= size; index++) assert.equal(sums.prefix(index), starts[index]);
      const targets = [...Array(20)].map(() => random(Math.ceil(starts[size] + 20) * 100) / 100).concat(starts);
      for (const target of targets) {
        assert.equal(sums.leading(target), starts.filter((start, index) => index && start <= target).length);
        assert.equal(sums.leading(target, true), starts.filter((start, index) => index && start < target).length);
      }
      const index = random(size), next = ctx._rapierLedgerUnits(random(3) ? random(60000) / 100 : 0);
      sums.add(index, next - units[index]);
      units[index] = next;
    }
  }
});

#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {performance} from 'node:perf_hooks';
import {htmlRemoved} from '../spec/html-blocks.mjs';

const SIZES = [2000, 4000, 8000, 16000, 32000];
const MAX_RATIO = 2.5;
const MAX_MS_AT_32K = 50;

const CASES = [
  {
    name: "'<x>'.repeat(n)",
    make: n => '<x>'.repeat(n),
    expected: ['x'],
  },
  {
    name: "'<x><y>'.repeat(n)",
    make: n => '<x><y>'.repeat(n),
    expected: ['x', 'y'],
  },
  {
    name: "'&lt;x&gt;'.repeat(n)",
    make: n => '&lt;x&gt;'.repeat(n),
    expected: [],
  },
  {
    name: 'deep nesting (closed)',
    make: n => '<x>'.repeat(n >> 1) + '<script>1</script>' + '</x>'.repeat(n >> 1) + '<canvas></canvas>',
    expected: ['x', 'canvas'],
  },
  {
    name: 'deep nesting (unclosed outer + closed inner)',
    make: n => '<u-tag>' + '<c-tag>'.repeat(n >> 1) + '<iframe/>' + '</c-tag>'.repeat(n >> 1) + '<script></script>',
    expected: ['u-tag', 'c-tag', 'script'],
  },
  {
    name: 'long unclosed run (comments, quotes, custom tags)',
    make: n => '<x-1 title="a>b"><!-- c --><div><y:2><span>'.repeat(n >> 1) + '<form></form>',
    expected: ['x-1', 'y:2', 'form'],
  },
  {
    name: 'long unclosed run (distinct disallowed tags)',
    make: n => Array.from({length: n}, (_, i) => `<u-${i & 63}>`).join('') + '<tail-z>',
    expected: [...Array.from({length: 64}, (_, i) => `u-${i}`), 'tail-z'],
  },
];

function makeRing(sample) {
  let copies = 1;
  while (copies < 16 && copies * sample.length < 262144) copies *= 2;
  return Array.from({length: copies}, () => Buffer.from(sample, 'utf8').toString('utf8'));
}

function measureCase(ring, expected, label) {
  const mask = ring.length - 1;
  const w0 = performance.now();
  const cProbe = process.cpuUsage();
  const out = htmlRemoved(ring[0]);
  const probeCpu = (process.cpuUsage(cProbe).user + process.cpuUsage(cProbe).system) / 1000;
  const probeWall = performance.now() - w0;
  assert.deepEqual(out, expected, `${label}: unexpected result`);

  if (probeCpu >= 25 || probeWall >= 50) {
    const t0 = performance.now();
    const c0 = process.cpuUsage();
    htmlRemoved(ring[0]);
    const d = process.cpuUsage(c0);
    return {cpuMs: (d.user + d.system) / 1000, wallMs: performance.now() - t0};
  }

  let reps = 1, cpuTotal = 0;
  while (cpuTotal < 10 && reps < 65536) {
    reps *= 2;
    const c0 = process.cpuUsage();
    for (let i = 0; i < reps; i++) htmlRemoved(ring[i & mask]);
    const d = process.cpuUsage(c0);
    cpuTotal = (d.user + d.system) / 1000;
  }

  const cpuSamples = [];
  for (let t = 0; t < 5; t++) {
    const c0 = process.cpuUsage();
    for (let i = 0; i < reps; i++) htmlRemoved(ring[i & mask]);
    const d = process.cpuUsage(c0);
    cpuSamples.push((d.user + d.system) / 1000 / reps);
  }
  cpuSamples.sort((a, b) => a - b);

  let bestWall = Infinity;
  for (let t = 0; t < 5; t++) {
    const t0 = performance.now();
    htmlRemoved(ring[t & mask]);
    const dt = performance.now() - t0;
    if (dt < bestWall) bestWall = dt;
  }
  return {cpuMs: cpuSamples[1], wallMs: bestWall};
}

const warm = [
  '<x><y></y><z/>',
  '<!-- comment --><div title="a>b"><custom-long-tag></custom-long-tag><script></script>',
  '<embed><X-1:a></X-1:a>',
  '&lt;x&gt;'.repeat(32),
];
for (let i = 0; i < 400; i++) htmlRemoved(warm[i & 3]);

for (const row of CASES) {
  const measured = [];
  for (const n of SIZES) {
    const ring = makeRing(row.make(n));
    const {cpuMs, wallMs} = measureCase(ring, row.expected, `${row.name} (n=${n})`);
    if (measured.length > 0) {
      const prev = measured[measured.length - 1];
      const ratio = cpuMs / prev.cpuMs;
      assert.ok(
        ratio <= MAX_RATIO,
        `${row.name} at n=${n}: ${cpuMs.toFixed(4)} ms is ${ratio.toFixed(2)}x n=${prev.n} (${prev.cpuMs.toFixed(4)} ms), limit ${MAX_RATIO}x`,
      );
    }
    if (n === 32000) {
      assert.ok(cpuMs < MAX_MS_AT_32K, `${row.name} CPU time at n=32000: ${cpuMs.toFixed(2)} ms >= ${MAX_MS_AT_32K} ms`);
      assert.ok(wallMs < MAX_MS_AT_32K, `${row.name} wall time at n=32000: ${wallMs.toFixed(2)} ms >= ${MAX_MS_AT_32K} ms`);
    }
    measured.push({n, cpuMs, wallMs});
  }

  const line = measured
    .map((m, idx) => `${m.n}=${m.cpuMs.toFixed(3)}ms` + (idx ? `(${(m.cpuMs / measured[idx - 1].cpuMs).toFixed(2)}x)` : ''))
    .join(' ');
  console.log(`${row.name}: ${line} [32k wall=${measured[measured.length - 1].wallMs.toFixed(2)}ms]`);
}

console.log('html removed scale: ok');

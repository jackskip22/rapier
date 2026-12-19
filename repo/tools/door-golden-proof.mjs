// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import zlib from 'node:zlib';
import {fileURLToPath} from 'node:url';

export const EXPECTED = {golden43: 43, ext: 66, extPasses: 2, total: 43 + 66 * 2};
const git = (...args) => { try { return execFileSync('git', args, {cwd: fileURLToPath(new URL('..', import.meta.url)), encoding: 'utf8'}).trim(); } catch { return null; } };

async function record(out) {
  const {runGoldenSuite} = await import('./bench-door-cpu.mjs');
  const {suite, CASES_PER_PASS} = await import('./bench-door-golden-ext.mjs');
  assert.equal(CASES_PER_PASS, EXPECTED.ext);
  const rows = [];
  const golden = await runGoldenSuite();
  assert.equal(golden.length, EXPECTED.golden43, 'golden43 case count');
  golden.forEach((r, i) => rows.push({suite: 'golden43', pass: 1, index: i, label: r.label, intended: r.intended, outcome: r.outcome,
    status: r.status, headers: r.headers, bytes: r.bytes, sha256: r.sha256, raw: r.raw}));
  for (let pass = 1; pass <= EXPECTED.extPasses; pass++) {
    const ext = await suite();
    assert.equal(ext.length, EXPECTED.ext, 'ext case count');
    ext.forEach((r, i) => rows.push({suite: 'ext', pass, index: i, label: r.label, intended: r.intended, outcome: r.outcome,
      status: r.status, headers: r.headers, bytes: r.bytes, sha256: r.sha256, raw: r.raw}));
  }
  assert.equal(rows.length, EXPECTED.total, 'total case count');
  for (const r of rows) {
    assert.equal(r.outcome, r.intended, `${r.suite}:${r.pass}:${r.label}`);
    assert.ok(Buffer.isBuffer(r.raw) && r.raw.length === r.bytes && createHash('sha256').update(r.raw).digest('hex') === r.sha256, `${r.label} raw bytes`);
  }
  fs.writeFileSync(out.replace(/\.json$/, '') + '.bodies.json.gz', zlib.gzipSync(JSON.stringify(rows.map(r => r.raw.toString('base64'))), {level: 9}));
  for (const r of rows) delete r.raw;
  const dirty = git('status', '--porcelain', '--', 'agent', 'mcp', 'kernel', 'tools');
  const runtime = {node: process.version, v8: process.versions.v8, platform: `${process.platform}-${process.arch}`,
    source: git('rev-parse', 'HEAD'), sourceDirty: dirty ? dirty.split('\n') : [], recordedAt: new Date().toISOString()};
  fs.writeFileSync(out, JSON.stringify({runtime, expected: EXPECTED, rows}, null, 1));
  console.log(`Recorded ${rows.length} responses (all intended outcomes met) from ${runtime.source}${runtime.sourceDirty.length ? ' +dirty' : ''} on Node ${runtime.node} -> ${out}`);
}

function compare(basePath, tipPath, manifest) {
  const load = file => {
    const record = JSON.parse(fs.readFileSync(file, 'utf8'));
    const bodies = JSON.parse(zlib.gunzipSync(fs.readFileSync(file.replace(/\.json$/, '') + '.bodies.json.gz')));
    assert.equal(bodies.length, record.rows.length, `${file} banked bodies`);
    record.rows.forEach((r, n) => assert.equal(createHash('sha256').update(Buffer.from(bodies[n], 'base64')).digest('hex'), r.sha256, `${file} banked body ${n + 1}`));
    return record;
  };
  const base = load(basePath), tip = load(tipPath);
  assert.equal(base.rows.length, EXPECTED.total, 'base count'); assert.equal(tip.rows.length, EXPECTED.total, 'tip count');
  const lines = ['n\tsuite\tpass\tlabel\tintended\toutcome\tstatus\tbytes\tbase_sha256\ttip_sha256\tidentical'];
  let same = 0;
  base.rows.forEach((b, n) => {
    const t = tip.rows[n];
    assert.equal(`${t.suite}:${t.pass}:${t.label}`, `${b.suite}:${b.pass}:${b.label}`, `case ${n} order`);
    let identical = b.intended === t.intended && b.outcome === t.outcome && b.status === t.status && b.bytes === t.bytes && b.sha256 === t.sha256;
    try { assert.deepEqual(t.headers, b.headers); } catch { identical = false; }
    if (identical) same++;
    lines.push([n + 1, b.suite, b.pass, b.label, b.intended, t.outcome, t.status, t.bytes, b.sha256, t.sha256, identical ? 'yes' : 'NO'].join('\t'));
  });
  lines.push(`# base ${base.runtime.source}${base.runtime.sourceDirty.length ? ' +dirty' : ''} node ${base.runtime.node}; tip ${tip.runtime.source}${tip.runtime.sourceDirty.length ? ' +dirty' : ''} node ${tip.runtime.node}`);
  fs.writeFileSync(manifest, lines.join('\n') + '\n');
  console.log(`${same}/${EXPECTED.total} responses identical in status, headers and raw body bytes (SHA-256); manifest ${manifest}`);
  if (same !== EXPECTED.total) process.exitCode = 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [mode, ...rest] = process.argv.slice(2);
  if (mode === '--record') await record(rest[0]);
  else if (mode === '--compare') compare(...rest);
  else { console.log('usage: --record <out.json> | --compare <base.json> <tip.json> <manifest.tsv>'); process.exitCode = 2; }
}

#!/usr/bin/env node
// SPDX-License-Identifier: MIT
import {execFileSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {deflateSync} from 'node:zlib';
import {ssimulacra2} from '../images/jxl/ssimulacra2.mjs';
import {readPngColor} from '../images/jxl/public/bench/png-color.mjs';

const tool = process.env.JXL_SSIMULACRA2;
if (!tool) { console.error('Set JXL_SSIMULACRA2 to the libjxl ssimulacra2 to check.'); process.exit(2); }
const fixture = JSON.parse(readFileSync(new URL('../images/jxl/v7/test/fixtures/ssimulacra2-official.json', import.meta.url)));
const work = mkdtempSync(join(tmpdir(), 'jxl-meter-'));

const CRC = Uint32Array.from({length: 256}, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = b => { let c = 0xffffffff; for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function png(rgba, w, h) {
  const chunk = (kind, body) => { const b = Buffer.alloc(12 + body.length); b.writeUInt32BE(body.length, 0); b.write(kind, 4, 'latin1');
    body.copy(b, 8); b.writeUInt32BE(crc(b.subarray(4, 8 + body.length)), 8 + body.length); return b; };
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) raw[y * (w * 3 + 1) + 1 + x * 3 + c] = rgba[(y * w + x) * 4 + c];
  const head = Buffer.alloc(13); head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const pairs = [];
const pixels = r => readPngColor(Buffer.from(r.png, 'base64')).rgba;
for (const row of fixture.cases) pairs.push({name: row.name, a: Buffer.from(fixture.reference.png, 'base64'), b: Buffer.from(row.png, 'base64'),
  ra: pixels(fixture.reference), rb: pixels(row), w: fixture.width, h: fixture.height, v012: row.officialScore});
for (const row of fixture.shapes) pairs.push({name: row.name, a: Buffer.from(row.reference.png, 'base64'), b: Buffer.from(row.distorted.png, 'base64'),
  ra: pixels(row.reference), rb: pixels(row.distorted), w: row.width, h: row.height, v012: +row.officialPrinted});
const S = 1024, flat = new Uint8Array(S * S * 4);
for (let i = 0; i < S * S; i++) flat.set([200, 220, 240, 255], i * 4);
let seed = 12345;
const next = () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) >>> 30;
const one = flat.slice(); one[((S / 2) * S + S / 2) * 4 + 1] += 1;
const all = flat.slice(); for (let i = 0; i < S * S; i++) all[i * 4 + 1] += 1;
const noise = flat.slice(); for (let i = 0; i < S * S; i++) for (let c = 0; c < 3; c++) { const r = next() % 3; noise[i * 4 + c] += r - 1; }
for (const [name, b, v012] of [['flat one pixel', one, 97.71010464], ['flat every pixel', all, 90.65076535], ['flat noise', noise, 88.69138253]])
  pairs.push({name, a: png(flat, S, S), b: png(b, S, S), ra: flat, rb: b, w: S, h: S, v012});

const rows = [];
try {
  for (const p of pairs) {
    const fa = join(work, 'a.png'), fb = join(work, 'b.png');
    writeFileSync(fa, p.a); writeFileSync(fb, p.b);
    const score = +execFileSync(tool, [fa, fb]).toString().trim();
    const ours = ssimulacra2({rgba: p.ra}, {rgba: p.rb}, p.w, p.h).score;
    rows.push({name: p.name, tool: score, ours, libjxl012: p.v012});
  }
} finally { rmSync(work, {recursive: true, force: true}); }
const same012 = rows.every(r => r.libjxl012 === null || Math.abs(r.tool - r.libjxl012) <= 5e-8 * Math.max(1, Math.abs(r.tool)) + 1e-8);
const isOurs = rows.every(r => Math.abs(r.tool - r.ours) <= 0.001);
const verdict = isOurs ? 'ours' : same012 ? "libjxl 0.12.0's binary32 meter" : 'changed';
if (process.argv.includes('--json')) console.log(JSON.stringify({tool, verdict, rows}, null, 2));
else {
  for (const r of rows) console.log(`${r.name.padEnd(20)} tool ${r.tool.toFixed(8)}  ours ${r.ours.toFixed(8)}  tool-ours ${(r.tool - r.ours).toFixed(6)}`);
  console.log(`verdict: ${verdict}`);
}

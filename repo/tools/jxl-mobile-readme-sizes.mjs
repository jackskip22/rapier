// SPDX-License-Identifier: AGPL-3.0-only
import {cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {deflateRawSync} from 'node:zlib';

const here = dirname(fileURLToPath(import.meta.url)), v7 = resolve(here, '../images/jxl/v7');
const args = process.argv.slice(2), check = args.includes('--check');
const pkg = resolve(args.find(a => !a.startsWith('--')) || process.env.JXL_PACKAGE || resolve(here, '../dist/jxl7'));
const fmt = n => n.toLocaleString('en-US');
const {prepareAssets: prepareAndroid} = await import(join(v7, 'examples/android/prepare-assets.mjs'));
const {prepareAssets: prepareFlutter} = await import(join(v7, 'examples/flutter/prepare-assets.mjs'));

const tmp = mkdtempSync(join(tmpdir(), 'jxl-mobile-readme-'));
let a, f;
try {
  cpSync(join(v7, 'examples/android'), join(tmp, 'android'), {recursive: true});
  cpSync(join(v7, 'examples/flutter'), join(tmp, 'flutter'), {recursive: true});
  ({report: a} = await prepareAndroid({example: join(tmp, 'android'), packageDir: pkg}));
  f = await prepareFlutter({example: join(tmp, 'flutter'), packageDir: pkg});
} finally { rmSync(tmp, {recursive: true, force: true}); }

const by = Object.fromEntries(a.files.map(e => [e.path, e]));
const big = ['jpegxl/animation.mjs', 'jpegxl/animation.browser.mjs', 'jpegxl/jpeg.mjs'];
const rest = a.files.filter(e => !big.includes(e.path)), sum = key => rest.reduce((s, x) => s + x[key], 0);
const row = (label, e) => `| ${label} | ${fmt(e.bytes)} | ${fmt(e.deflateBytes)} | ${fmt(e.brotliBytes)} |`;
const androidRows = [
  ['| `animation.mjs` (photos and video worker) |', row('`animation.mjs` (photos and video worker)', by[big[0]])],
  ['| `animation.browser.mjs` (reads video frames) |', row('`animation.browser.mjs` (reads video frames)', by[big[1]])],
  ['| `jpeg.mjs` (recompress and restore) |', row('`jpeg.mjs` (recompress and restore)', by[big[2]])],
  ['| Page, worker, headers, and license |', row('Page, worker, headers, and license', {bytes: sum('bytes'), deflateBytes: sum('deflateBytes'), brotliBytes: sum('brotliBytes')})],
  ['| Total encoder assets (all CPU architectures) |', row('Total encoder assets (all CPU architectures)', {bytes: a.totalBytes, deflateBytes: a.totalDeflateBytes, brotliBytes: a.totalBrotliBytes})],
];
const uploadDef = deflateRawSync(readFileSync(join(pkg, 'dist/upload.mjs')), {level: 9}).length;
const jpegDef = by[big[2]].deflateBytes, animDef = by[big[0]].deflateBytes + by[big[1]].deflateBytes;
const kb = [uploadDef, uploadDef + jpegDef, animDef].map(n => fmt(Math.round(n / 1000)));
const mb = `**${(a.totalDeflateBytes / 1e6).toFixed(2)} MB** compressed (${(a.totalBrotliBytes / 1e6).toFixed(2)} MB Brotli)`;
const flutter = `(~${(f.totalBytes / 1e6).toFixed(2)} MB uncompressed, ${fmt(Math.round(f.totalDeflateBytes / 1000))} KB Deflate-9, ${fmt(Math.round(f.totalBrotliBytes / 1000))} KB Brotli 11)`;

const changes = [];
const write = (file, text) => {
  const path = join(v7, file), before = readFileSync(path, 'utf8');
  if (before === text) return;
  changes.push(file);
  if (!check) writeFileSync(path, text);
};
let android = readFileSync(join(v7, 'examples/android/README.md'), 'utf8');
for (const [start, line] of androidRows) {
  const lines = android.split('\n'), i = lines.findIndex(l => l.startsWith(start));
  if (i < 0) throw new Error(`Android README has no row starting ${start}`);
  lines[i] = line; android = lines.join('\n');
}
let n = 0;
android = android.replace(/adds [\d,]+ KB/g, m => n < kb.length ? `adds ${kb[n++]} KB` : m);
if (n !== kb.length) throw new Error(`Android README has ${n} "adds N KB" figures, expected ${kb.length}`);
android = android.replace(/\*\*[\d.]+ MB\*\* compressed \([\d.]+ MB Brotli\)/, mb);
write('examples/android/README.md', android);
const flutterText = readFileSync(join(v7, 'examples/flutter/README.md'), 'utf8')
  .replace(/\(~[\d.]+ MB uncompressed, [\d,]+ KB Deflate-9, [\d,]+ KB Brotli 11\)/, flutter);
write('examples/flutter/README.md', flutterText);
console.log(changes.length ? `${check ? 'would change' : 'wrote'}: ${changes.join(', ')}` : 'both READMEs match the package');
if (check && changes.length) process.exitCode = 1;

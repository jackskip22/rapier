// SPDX-License-Identifier: AGPL-3.0-only
import {createHash} from 'node:crypto';
import {existsSync, readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {Worker} from 'node:worker_threads';
import {deflateSync, gunzipSync} from 'node:zlib';

const here = new URL('../draw/', import.meta.url), previous = JSON.parse(readFileSync(new URL('elements/index.json', here), 'utf8'));
const vendor = fileURLToPath(new URL('./vendor/zopfli/index.js', import.meta.url));
const repack = process.argv.includes('--repack');
const ZOPFLI_OPTIONS = {numiterations: 15, blocksplittingmax: 15};
const WORKERS = Math.max(1, Number(process.env.RAPIER_ORNAMENT_WORKERS) || 2);
const sha384 = bytes => createHash('sha384').update(bytes).digest('base64');

const canonical = (bytes, file) => {
  const row = JSON.parse(bytes);
  if (JSON.stringify(row) !== bytes.toString('utf8')) throw new Error(file + ' is not written as JSON.stringify bytes; write it again with JSON.stringify and no trailing newline');
  return row;
};

async function zopfliBatch(items) {
  if (!items.length) return new Map();
  const results = new Map();
  let next = 0, done = 0;
  const runWorker = () => new Promise((resolve, reject) => {
    const worker = new Worker(`const {parentPort, workerData} = require('node:worker_threads'), zopfli = require(workerData);
parentPort.on('message', ({id, input, options}) => zopfli.gzipAsync(input, options).then(
  out => parentPort.postMessage({id, out}),
  error => parentPort.postMessage({id, error: String(error && error.stack || error)})
));`, {eval: true, workerData: vendor});
    const send = () => {
      if (next >= items.length) { worker.terminate(); resolve(); return; }
      const idx = next++;
      worker.postMessage({id: idx, input: items[idx].bytes, options: ZOPFLI_OPTIONS});
    };
    worker.on('message', ({id, out, error}) => {
      if (error) { worker.terminate(); reject(new Error(items[id].path + ': ' + error)); return; }
      const gz = Buffer.from(out);
      if (Buffer.compare(gunzipSync(gz), items[id].bytes) !== 0) {
        worker.terminate();
        reject(new Error(items[id].path + '.gz does not inflate back to source'));
        return;
      }
      results.set(items[id].path, gz);
      done++;
      if (done % 25 === 0 || done === items.length) console.error('zopfli ' + done + '/' + items.length);
      send();
    });
    worker.on('error', err => { worker.terminate(); reject(err); });
    send();
  });
  await Promise.all(Array.from({length: Math.min(WORKERS, items.length)}, runWorker));
  return results;
}

const pending = [], entries = [];
const stageZip = (path, bytes) => {
  const target = new URL(path + '.gz', here);
  const kept = existsSync(target) ? readFileSync(target) : null;
  const validKept = kept && Buffer.compare(gunzipSync(kept), bytes) === 0 ? kept : null;
  if (repack || !validKept) pending.push({path, target, bytes, validKept});
  return {path, target, bytes, validKept};
};

const order = JSON.parse(readFileSync(new URL('border-order.json', here), 'utf8')), rank = file => {
  const at = order.indexOf(file.replace(/\.json$/, ''));
  return at < 0 ? order.length : at;
};
const templateItems = readdirSync(new URL('templates/', here)).filter(name => /^border-\d+\.json$/.test(name)).sort().sort((a, b) => rank(a) - rank(b)).map(file => {
  const bytes = readFileSync(new URL('templates/' + file, here)), row = JSON.parse(bytes);
  return {row, file, bytes, zip: stageZip('templates/' + file, bytes)};
});
const packItems = readdirSync(new URL('elements/', here)).filter(name => /^elements-.*\.json$/.test(name)).sort().map(file => {
  const bytes = readFileSync(new URL('elements/' + file, here)), row = canonical(bytes, 'elements/' + file);
  return {row, file, bytes, zip: stageZip('elements/' + file, bytes)};
});
const letterItems = [];
for (const dir of ['letters', 'letters-partial']) for (const file of readdirSync(new URL(dir + '/', here)).filter(name => /^[a-z][a-z0-9-]*\.json$/.test(name)).sort()) {
  const bytes = readFileSync(new URL(dir + '/' + file, here)), row = canonical(bytes, dir + '/' + file);
  letterItems.push({dir, row, file, bytes, zip: stageZip(dir + '/' + file, bytes)});
}

const packed = await zopfliBatch(pending);
let savedBytes = 0;
const finishZip = ({path, target, validKept}) => {
  const gz = packed.get(path);
  if (!gz) return {zbytes: validKept.length, zsha384: sha384(validKept)};
  if (validKept && validKept.length <= gz.length) return {zbytes: validKept.length, zsha384: sha384(validKept)};
  if (validKept) savedBytes += validKept.length - gz.length;
  writeFileSync(target, gz);
  return {zbytes: gz.length, zsha384: sha384(gz)};
};

const templates = templateItems.map(({row, file, bytes, zip}) => ({
  kind: 'template', id: row.id, name: row.name, file: 'templates/' + file, w: row.w, h: row.h, bytes: bytes.length, sha384: sha384(bytes), ...finishZip(zip),
}));
const packs = packItems.map(({row, file, bytes, zip}) => ({
  kind: 'elements', id: row.id, group: row.items[0].group, items: row.items.length, file: 'elements/' + file, bytes: bytes.length, deflated: deflateSync(bytes, {level: 9}).length, sha384: sha384(bytes), ...finishZip(zip),
}));
const lettersets = letterItems.map(({dir, row, file, bytes, zip}) => ({
  id: row.id, name: row.name, partial: row.partial === true, glyphs: Object.keys(row.glyphs || {}).length, file: dir + '/' + file, bytes: bytes.length, sha384: sha384(bytes), ...finishZip(zip),
}));

const lettersModule = new URL('letters.mjs', here), catalogueLine = /^const CATALOGUE = (\[.*\]);$/m;
const lettersSource = readFileSync(lettersModule, 'utf8'), drawSets = JSON.parse(catalogueLine.exec(lettersSource)[1]).map(entry => entry.id);
const catalogue = drawSets.map(id => {
  const row = lettersets.find(each => each.id === id && each.file === 'letters/' + id + '.json');
  if (!row) throw new Error('draw/letters.mjs offers ' + id + ', which is not a complete letter set in draw/letters/');
  const set = JSON.parse(readFileSync(new URL(row.file, here)));
  return {id, name: set.name, bearing: set.bearing, space: set.space, advances: [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map(c => set.glyphs[c][0]), bytes: row.bytes, sha384: row.sha384};
});
writeFileSync(lettersModule, lettersSource.replace(catalogueLine, () => 'const CATALOGUE = ' + JSON.stringify(catalogue) + ';'));
writeFileSync(new URL('elements/index.json', here), JSON.stringify({source: previous.source, packs, templates}, null, '\t') + '\n');
const pins = rows => rows.map(row => ({...row, kind: undefined, deflated: undefined}));
writeFileSync(new URL('../presets/pins.mjs', import.meta.url), '// SPDX-License-Identifier: AGPL-3.0-only\n// Generated by tools/ornament-pins.mjs from draw/templates/ and draw/elements/ -- do not edit by hand.\n' +
  '// The length and SHA-384 (base64) of each border and Elements file, and of every file\'s gzip (`zbytes`, `zsha384`) which the page downloads at <origin>templates/<id>.json.gz, elements/<id>.json.gz or lettersets/<id>.json.gz.\n' +
  'export const BORDER_PINS = Object.freeze(' + JSON.stringify(pins(templates).map(({id, name, w, h, bytes, sha384, zbytes, zsha384}) => ({id, name, w, h, bytes, sha384, zbytes, zsha384}))) + ');\n' +
  'export const LETTERSET_PINS = Object.freeze(' + JSON.stringify(lettersets.map(({id, name, partial, glyphs, file, zbytes, zsha384}) => ({id, name, partial, glyphs, file, zbytes, zsha384}))) + ');\n' +
  'export const ELEMENT_PINS = Object.freeze(' + JSON.stringify(pins(packs).map(({id, group, items, bytes, sha384, zbytes, zsha384}) => ({id, group, items, bytes, sha384, zbytes, zsha384}))) + ');\n');
const zTotal = [...templates, ...packs, ...lettersets].reduce((n, r) => n + r.zbytes, 0);
console.log('templates ' + templates.length + ' (' + templates.reduce((n, r) => n + r.zbytes, 0) + ' gz B), packs ' + packs.length + ' (' + packs.reduce((n, r) => n + r.zbytes, 0) + ' gz B), lettersets ' + lettersets.length + ' (' + lettersets.reduce((n, r) => n + r.zbytes, 0) + ' gz B), total gz ' + zTotal + ' B, saved ' + savedBytes + ' B');

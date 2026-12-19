// SPDX-License-Identifier: AGPL-3.0-only
import {createHash} from 'node:crypto';
process.env.RAPIER_NATIVE_APPS ||= '1';
import {gunzipSync} from 'node:zlib';
import {readdir, readFile, rm, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {unpackGroup} from './packed-group.mjs';
import acorn from '../agent/vendor/acorn.mjs';
import {shareAndroidMaxSource, shareAndroidJpegSources, shareAndroidGlitchSource} from './android-vendor-source.mjs';
import {createMediabunnyReader} from '../jxl/mediabunny-reader.mjs';
import {carriedParts} from './watercolor-profile.mjs';
import {checkNativeOnlyApp} from './check-native-only.mjs';

const GROUP = /\/\* RAPIER_VENDOR_GROUP bytes=[^\n]*\*\/\n[\s\S]*?\n\/\* RAPIER_VENDOR_SPANS_END \*\/\n/g;
const SEARCH = /<!-- RAPIER_SEO_BEGIN -->[\s\S]*?<!-- RAPIER_SEO_END -->\n?/g;
const SPAN = /\/\* RAPIER_VENDOR_SPAN (\S+) offset=(\d+) bytes=(\d+) \*\/\n/g;
const ESCAPE = {'<': 'l', '\r': 'r', '\0': 'z', '\x01': '\x01'};
const sha384 = text => createHash('sha384').update(text).digest('base64');
const fail = message => { throw new Error('Android page: ' + message); };
export const KEPT_PACKED = new Set(['lib-acorn']);

function readSpans(block) {
  const {bytes, to} = unpackGroup(block);
  let covered = 0;
  const spans = [];
  for (const [, name, offset, length] of block.slice(to).matchAll(SPAN)) {
    if (Number(offset) !== covered) fail(name + ' does not tile its group');
    const input = new TextDecoder('utf-8', {fatal: true}).decode(bytes.subarray(covered, covered += Number(length)));
    spans.push({name, source: input});
  }
  if (!spans.length || covered !== bytes.length) fail("a group's spans do not cover it");
  return spans;
}

export function plainGroup(block, rewrite = (name, source) => source) {
  return plainSpans(readSpans(block).map(({name, source}) => ({name, source: rewrite(name, source)})));
}

function plainSpans(spans) {
  let body = '', markers = '', offset = 0;
  for (const {name, source} of spans) {
    const length = Buffer.byteLength(source);
    markers += '/* RAPIER_VENDOR_SPAN ' + name + ' offset=' + offset + ' bytes=' + length + ' */\n';
    body += source;
    offset += length;
  }
  const stored = body.replace(/[<\r\0\x01]/g, character => '\x01' + ESCAPE[character]);
  if (stored.includes('\n/* RAPIER_VENDOR_GROUP_END */') || /\/\* RAPIER_VENDOR_SPAN \S+ offset=\d+ bytes=\d+ \*\//.test(stored))
    fail('a plain body carries an envelope marker');
  const plain = '/* RAPIER_VENDOR_GROUP bytes=' + Buffer.byteLength(body) + ' stored=plain */\n' + stored +
    '\n/* RAPIER_VENDOR_GROUP_END */\n' + markers + '/* RAPIER_VENDOR_SPANS_END */\n';
  if (!unpackGroup(plain).bytes.equals(Buffer.from(body))) fail('a plain group does not read back');
  return plain;
}

const WATERCOLOR_PARTS = new Set(carriedParts());

function watercolorParts(source) {
  const candidates = [];
  const visit = node => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'ArrayExpression' && node.elements.length) {
      const rows = node.elements.map(element => {
        if (element?.type !== 'ObjectExpression') return null;
        const fields = Object.fromEntries(element.properties.filter(property => property.type === 'Property')
          .map(property => [property.key.name ?? property.key.value, property.value]));
        return fields.id?.type === 'Literal' && fields.file?.type === 'Literal' &&
          /^rapier-[a-z]+-[0-9a-f]{16}\.txt$/.test(fields.file.value) && fields.bytes && fields.sri
          ? {id: fields.id.value, node: element} : null;
      });
      if (rows.every(Boolean)) candidates.push({node, rows});
    }
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) value.forEach(visit);
      else if (value && typeof value === 'object') visit(value);
    }
  };
  visit(acorn.parse(source, {ecmaVersion: 'latest'}));
  if (candidates.length !== 1) fail('Watercolor must have one compiled part registry');
  const {node, rows} = candidates[0], kept = rows.filter(row => WATERCOLOR_PARTS.has(row.id));
  if (rows.filter(row => row.id === 'drawing').length !== 1) fail('Watercolor must carry one Drawing part');
  for (const id of WATERCOLOR_PARTS) if (kept.filter(row => row.id === id).length !== 1) fail('Watercolor must carry ' + id + ' once (tools/watercolor-profile.mjs carriedParts)');
  return source.slice(0, node.start) + '[' + kept.map(row => source.slice(row.node.start, row.node.end)).join(',') + ']' + source.slice(node.end);
}

async function stageMediabunny(folder, vendor) {
  const bytes = gunzipSync(await readFile(vendor));
  if (sha384(bytes) !== 'yqWq5iwtjYvnjYuRryhUt8nvvRp1tged7aWhdXFmvbJAHlwnLlSpfpm4uDAYNCZa') fail('Mediabunny 1.66.5 differs from its SHA-384 pin');
  const source = new TextDecoder('utf-8', {fatal: true}).decode(bytes);
  const body = '\n' + plainSpans([
    {name: 'rapier-part-mediabunny-shared.js', source: '"use strict";'},
    {name: 'rapier-part-mediabunny-styles.json', source: '[]'},
    {name: 'rapier-part-mediabunny.js', source: '(() => {\n' + source + '\nglobalThis._rapierMediabunnyPart=(' + createMediabunnyReader.toString() + ')(Mediabunny);\n})();'},
  ]);
  const file = 'rapier-mediabunny.txt';
  await writeFile(join(folder, 'parts', file), body);
  return {id: 'mediabunny', label: 'Mediabunny', file, bytes: Buffer.byteLength(body), sri: sha384(body)};
}

export async function stageAndroidPage(folder, vendor, {app = 'rapier'} = {}) {
  if (!['rapier', 'watercolor'].includes(app)) fail('unknown Android app');
  const page = await readFile(join(folder, 'rapier.html'), 'utf8');
  const pins = new Map();
  const omitted = [];
  const embedded = /<script\b[^>]*\bid="rapier-jxl-worker"[^>]*>([\s\S]*?)<\/script>/.exec(page)?.[1];
  const stillSpans = embedded ? readSpans(embedded) : [];
  const stillFiles = new Map(stillSpans.map(row => [row.name, row.source]));
  const jpeg = shareAndroidJpegSources(stillFiles);
  const parts = join(folder, 'parts');
  const listed = await readdir(parts).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
  const webMedia = listed.filter(name => /^rapier-mediabunny-[0-9a-f]{16}\.txt$/.test(name));
  for (const name of webMedia) await rm(join(parts, name));
  const names = listed.filter(name => !webMedia.includes(name));
  for (const file of names.filter(name => /^rapier-[a-z]+-[0-9a-f]{16}\.txt$/.test(name))) {
    if (app === 'watercolor' && !WATERCOLOR_PARTS.has(/^rapier-([a-z]+)-/.exec(file)[1])) {
      omitted.push(file);
      await rm(join(parts, file));
      continue;
    }
    const text = await readFile(join(parts, file), 'utf8');
    if (text.match(GROUP)?.length !== 1) fail(file + ' is not one packed group');
    const name = file.replace(/-[0-9a-f]{16}\.txt$/, '.txt');
    const plain = name === 'rapier-acorn.txt' ? text : text.replace(GROUP, block => plainGroup(block, (span, source) => {
      if (!stillFiles.size) return source;
      if (name === 'rapier-jxlmax.txt' && span === 'rapier-part-jxlmax.js') return shareAndroidMaxSource(source, stillFiles);
      if (name === 'rapier-jxlglitch.txt' && span === 'rapier-part-jxlglitch.js') return shareAndroidGlitchSource(source, stillFiles);
      return source;
    }));
    const escape = value => value.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
    pins.set({file, bytes: Buffer.byteLength(text), pattern: new RegExp('file:' + escape(JSON.stringify(file)) + ',bytes:([0-9.e+]+),sri:' + escape(JSON.stringify(sha384(text))), 'g')},
      'file:' + JSON.stringify(name) + ',bytes:' + Buffer.byteLength(plain) + ',sri:' + JSON.stringify(sha384(plain)));
    await writeFile(join(parts, name), plain);
    await rm(join(parts, file));
  }
  const mediaPin = vendor && app !== 'watercolor' ? await stageMediabunny(folder, vendor) : null;
  let mediaPinsAdded = 0;
  const bare = page.replace(SEARCH, '');
  if (/RAPIER_SEO_(?:BEGIN|END)|<section id="rapier-seo"[\s>]/.test(bare.replace(GROUP, ''))) fail('a search region is unbalanced');
  let groups = 0, repinned = 0, packed = 0, jpegReaders = 0;
  const staged = bare.replace(GROUP, (block, at) => {
    groups++;
    const element = /<script\b[^>]*\bid="([^"]+)"[^>]*>\n?$/.exec(bare.slice(Math.max(0, at - 200), at))?.[1];
    if (KEPT_PACKED.has(element)) {
      if (block.includes('rapier-first-paint.json') || block.includes('rapier-parts.js')) fail(element + ' carries a span staging must read');
      packed++;
      return block;
    }
    if (element === 'rapier-jxl-worker') {
      return plainSpans(stillSpans.map(({name, source}) => ({name, source: jpeg?.shared.get(name) ?? source})));
    }
    return plainGroup(block, (name, source) => {
      if (name === 'rapier-first-paint.json') fail('site pictures do not belong in the Android editor');
      if (jpeg && element === 'rapier-platform-runtime' && name === 'rapier-bundle-io.js') {
        jpegReaders++;
        return source + jpeg.reader;
      }
      if (name !== 'rapier-parts.js') return source;
      if (webMedia.length) {
        const record = /\{id:"mediabunny",label:"[^"]+",file:"rapier-mediabunny-[0-9a-f]{16}\.txt",bytes:[0-9.e+]+,sri:"[^"]+",release:"[^"]+"\}/g;
        const found = source.match(record) || [];
        if (found.length !== 1) fail('core does not pin the web Mediabunny part once');
        source = source.includes(',' + found[0]) ? source.replace(',' + found[0], '') : source.replace(found[0] + ',', '');
        if (source.includes(found[0])) fail('the web Mediabunny pin could not be taken out');
      }
      if (app === 'watercolor') source = watercolorParts(source);
      for (const [from, to] of pins) {
        const found = [...source.matchAll(from.pattern)];
        if (found.length !== 1 || Number(found[0][1]) !== from.bytes) fail('core does not pin its part once: ' + from.file + ', ' + from.bytes + ' bytes');
        source = source.replace(from.pattern, () => to);
        repinned++;
      }
      const missed = /file:"(rapier-[a-z]+)-[0-9a-f]{16}\.txt"/.exec(source);
      if (missed) fail('core pins a part the build did not stage: ' + missed[1]);
      if (mediaPin) {
        const complete = /\{id:"jxlcomplete",label:"[^"]+",file:"rapier-jxlcomplete\.txt",bytes:\d+,sri:"[^"]+",release:"([^"]+)"\}/g;
        source = source.replace(complete, (record, release) => {
          mediaPinsAdded++;
          const fields = Object.entries({...mediaPin, release}).map(([key, value]) => key + ':' + JSON.stringify(value));
          return record + ',{' + fields.join(',') + '}';
        });
      }
      return source;
    });
  });
  if (jpeg && jpegReaders !== 1) fail('shared JPEG workers need one platform reader');
  if (groups !== page.split('/* RAPIER_VENDOR_GROUP bytes=').length - 1) fail('a packed group was not staged');
  if (mediaPin && mediaPinsAdded !== 1) fail('the Android page must pin Mediabunny once beside Complete');
  if (repinned !== pins.size) fail('core did not re-pin every part');
  const expectedPacked = [...KEPT_PACKED].filter(id => new RegExp('<script\\b[^>]*\\bid="' + id + '"[^>]*>').test(bare)).length;
  if (packed !== expectedPacked) fail('a group kept packed is not in the page');
  await writeFile(join(folder, 'rapier.html'), staged);
  return {groups, parts: pins.size + mediaPinsAdded, packed, bytes: Buffer.byteLength(staged), ...(app === 'watercolor' ? {app, omitted} : {})};
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) throw new Error('usage: node tools/stage-android-page.mjs staged-assets-folder');
  const at = process.argv.indexOf('--app');
  const vendor = process.argv[3] && !process.argv[3].startsWith('--') ? process.argv[3] : undefined;
  checkNativeOnlyApp(resolve(process.argv[2], 'rapier.html'));
  console.log(JSON.stringify(await stageAndroidPage(resolve(process.argv[2]), vendor, {app: at < 0 ? 'rapier' : process.argv[at + 1]})));
}

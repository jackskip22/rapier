// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFile, writeFile, mkdtemp, mkdir, rm, copyFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {gzipSync, gunzipSync} from 'node:zlib';
import {checkPackedPluginPins} from './check-packed-plugin-pins.mjs';
import {unpackGroup} from './packed-group.mjs';
import {encodeBase124, decodeBase124} from './base124.mjs';
import acorn from '../agent/vendor/acorn.mjs';

if (process.argv.length > 3) throw new Error('usage: node tools/test-release-artifact-resources.mjs [repo-root]');
const root = resolve(process.argv[2] || resolve(dirname(fileURLToPath(import.meta.url)), '..'));
const {pluginPackFiles} = await import(pathToFileURL(join(root, 'tools/stage-plugin-pack.mjs')).href);
const manifest = JSON.parse(await readFile(join(root, 'packages/rapier-embed/rapier-plugins.json'), 'utf8'));
const files = await pluginPackFiles({root});
const artifacts = [
  ['full', 'full', 'rapier.html'],
  ['reader', 'reader', 'rapier-reader.html'],
  ['portable', 'portable', 'dist/chatgpt/rapier.html'],
  ['apps', 'portable', 'dist/chatgpt/rapier-app.html'],
];
const pages = Object.fromEntries(await Promise.all(artifacts.map(async ([name, , path]) =>
  [name, await readFile(join(root, path), 'utf8')])));
const temp = await mkdtemp(join(tmpdir(), 'rapier-artifact-resource-faults-'));
const originalFetch = globalThis.fetch;
let positives = 0, negatives = 0, network = 0;
globalThis.fetch = () => { network++; throw new Error('network forbidden in artifact resource test'); };

function repack(html, group, change) {
  let count = 0;
  const changed = html.replace(/(<script\b([^>]*)>)([\s\S]*?)(<\/script>)/g, (whole, open, attrs, body, close) => {
    if (!attrs.includes('id="' + group + '"')) return whole;
    count++;
    if (group === 'rapier-pack') {
      const split = body.indexOf('\n'), header = JSON.parse(body.slice(0, split));
      const bytes = gunzipSync(Buffer.from(decodeBase124(body.slice(split + 1))));
      const next = change(bytes, header);
      assert.equal(next.length, bytes.length, 'reader fault must preserve packed span lengths');
      return open + JSON.stringify(header) + '\n' + encodeBase124(gzipSync(next)) + close;
    }
    const unpacked = unpackGroup(body), next = change(Buffer.from(unpacked.bytes));
    assert.equal(next.length, unpacked.bytes.length, 'editor fault must preserve packed span lengths');
    return open + body.slice(0, body.indexOf('/* RAPIER_VENDOR_GROUP ')) +
      '/* RAPIER_VENDOR_GROUP bytes=' + next.length + ' stored=gzip+base124 */\n' +
      encodeBase124(gzipSync(next)) + body.slice(unpacked.to) + close;
  });
  assert.equal(count, 1, 'fault must change exactly one packed group: ' + group);
  return changed;
}

function replace(before, after) {
  assert.equal(Buffer.byteLength(before), Buffer.byteLength(after));
  return bytes => {
    const source = bytes.toString('utf8');
    assert.equal(source.split(before).length, 2, 'fault target must occur once: ' + before);
    return Buffer.from(source.replace(before, after));
  };
}

const wrongHost = url => url.replace(/^(https:\/\/)(.)/, (_, protocol, first) => protocol + (first === 'x' ? 'y' : 'x'));

function changeReader(html, change) {
  let groups = 0;
  const changed = html.replace(/(<script\b([^>]*)>)([\s\S]*?)(<\/script>)/g, (whole, open, attrs, body, close) => {
    if (!attrs.includes('id="rapier-pack"')) return whole;
    groups++;
    const split = body.indexOf('\n'), header = JSON.parse(body.slice(0, split));
    const bytes = gunzipSync(Buffer.from(decodeBase124(body.slice(split + 1))));
    const index = header.spans.findIndex(span => span[1] === 'reader.js');
    assert(index >= 0, 'reader fault needs the reader.js owner');
    const start = header.spans.slice(0, index).reduce((total, span) => total + span[2], 0);
    const end = start + header.spans[index][2], source = bytes.subarray(start, end).toString('utf8');
    const script = Buffer.from(change(source));
    const delta = script.length - (end - start);
    header.bytes += delta;
    header.spans[index][2] += delta;
    const next = Buffer.concat([bytes.subarray(0, start), script, bytes.subarray(end)]);
    return open + JSON.stringify(header) + '\n' + encodeBase124(gzipSync(next)) + close;
  });
  assert.equal(groups, 1, 'fault must change exactly one reader group');
  return changed;
}

function readerPlugin(source, owner) {
  const matches = [];
  function visit(node, parent = null) {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'ObjectExpression' && parent?.type === 'CallExpression' && parent.arguments.includes(node)) {
      const key = node.properties.find(property => property.type === 'Property' &&
        (property.key.name || property.key.value) === 'key' && property.value.value === owner);
      if (key) matches.push({call: parent, key});
    }
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) for (const child of value) visit(child, node);
      else if (value && typeof value === 'object') visit(value, node);
    }
  }
  visit(acorn.parse(source, {ecmaVersion: 'latest', sourceType: 'script'}));
  assert.equal(matches.length, 1, 'fault needs exactly one actual loader call: ' + owner);
  return matches[0];
}

function extraReaderPlugin(html, malformed = false) {
  return changeReader(html, source => {
    const {call, key} = readerPlugin(source, 'math'), original = source.slice(call.start, call.end);
    let extra = original.slice(0, key.value.start - call.start) + '"unowned"' + original.slice(key.value.end - call.start);
    if (malformed) {
      assert(extra.includes('bytes:'), 'fault needs the static bytes property');
      extra = extra.replace('bytes:', '["bytes"]:');
    }
    return source.slice(0, call.start) + '(' + original + ',' + extra + ')' + source.slice(call.end);
  });
}

function builtFileFault(html, change) {
  return changeReader(html, source => {
    const {call} = readerPlugin(source, 'flowchart');
    const wrapper = call.arguments.find(node => node.type === 'ObjectExpression');
    const property = wrapper.properties.find(property => (property.key.name || property.key.value) === 'files');
    assert(property?.value?.type === 'ArrayExpression', 'fault needs a files array');
    const replacement = change(source.slice(property.start, property.end), source.slice(property.value.elements[0].start, property.value.elements[0].end));
    return source.slice(0, property.start) + replacement + source.slice(property.end);
  });
}

async function refused(name, profile, html) {
  const path = join(temp, name + '.html');
  await writeFile(path, html);
  await assert.rejects(checkPackedPluginPins(path, files, {root, profile, manifest}));
  console.log('PASS ' + name);
  negatives++;
}

try {
  const receipt = JSON.parse(await readFile(join(root, 'dist/BUILD.json'), 'utf8'));
  await mkdir(join(temp, 'parts'), {recursive: true});
  for (const part of receipt.profiles.full.parts) await copyFile(join(root, 'parts', part.file), join(temp, 'parts', part.file));
  for (const [name, , artifactPath] of artifacts) {
    const inventories = [...pages[name].matchAll(/<script\b[^>]*\bid="rapier-builtin-plugins"[^>]*>([\s\S]*?)<\/script>/g)];
    assert(inventories.length <= 1, 'fixture page has repeated built-in inventories: ' + name);
    for (const group of inventories.length ? JSON.parse(inventories[0][1]) : []) {
      if (!group.asset) continue;
      assert(/^rapier-plugin-[a-z-]+-[0-9a-f]{16}\.txt$/.test(group.asset.file), 'fixture asset filename is not pinned: ' + group.asset.file);
      await mkdir(join(temp, 'editor-assets'), {recursive: true});
      await copyFile(join(root, dirname(artifactPath), 'editor-assets', group.asset.file), join(temp, 'editor-assets', group.asset.file));
    }
  }

  for (const [name, profile] of artifacts) {
    const path = join(temp, name + '.html');
    await writeFile(path, pages[name]);
    await checkPackedPluginPins(path, files, {root, profile, manifest});
    console.log('PASS exact ' + name + ' resource closure');
    positives++;
  }
  const math = files.find(file => file.id === 'rapier-math');
  const digest = (math.sri[0] === 'A' ? 'B' : 'A') + math.sri.slice(1);
  await refused('reader-math-digest', 'reader', repack(pages.reader, 'rapier-pack', replace(math.sri, digest)));
  await refused('reader-math-actual-url', 'reader', repack(pages.reader, 'rapier-pack', replace(math.url, wrongHost(math.url))));
  const docx = manifest.plugins.find(plugin => plugin.name === 'docx').files[0];
  await refused('reader-built-url', 'reader', repack(pages.reader, 'rapier-pack', replace(docx.url, wrongHost(docx.url))));
  await refused('reader-built-digest', 'reader', repack(pages.reader, 'rapier-pack', replace(docx.sri, (docx.sri[0] === 'A' ? 'B' : 'A') + docx.sri.slice(1))));
  await refused('reader-built-detached-pin', 'reader', builtFileFault(pages.reader, (_, file) => 'files:[],decoy:' + file));
  await refused('reader-built-extra-file', 'reader', builtFileFault(pages.reader, (_, file) => 'files:[' + file + ',' + file + ']'));
  await refused('reader-built-computed-files', 'reader', builtFileFault(pages.reader, property => property.replace('files:', '["files"]:')));
  await refused('reader-built-host-override', 'reader', builtFileFault(pages.reader, (_, file) => 'files:[' + file.slice(0, -1) + ',flat:"other.js"}]'));
  await refused('reader-extra-pinned-consumer', 'reader', extraReaderPlugin(pages.reader));
  await refused('reader-extra-ambiguous-consumer', 'reader', extraReaderPlugin(pages.reader, true));
  await refused('reader-repeated-span', 'reader', repack(pages.reader, 'rapier-pack', (bytes, header) => {
    header.spans[1][1] = header.spans[0][1];
    return bytes;
  }));
  const ocrBase = new URL('.', files.find(file => file.id === 'rapier-ocr-runtime').url).href;
  await refused('portable-ocr-url-binding', 'portable', repack(pages.portable, 'rapier-part-ocr', replace(ocrBase, wrongHost(ocrBase))));
  const lettersBase = new URL('.', files.find(file => file.plugin === 'letters').url).href;
  await refused('portable-letters-route', 'portable', repack(pages.portable, 'rapier-part-drawing', replace(lettersBase, wrongHost(lettersBase))));
  const pdfUrl = files.find(file => file.plugin === 'pdf').url, pdfBase = pdfUrl.slice(0, pdfUrl.indexOf('/pdfjs-dist-') + '/pdfjs-dist-'.length);
  assert(pdfBase.endsWith('/pdfjs-dist-'), 'PDF resource source has no version prefix');
  await refused('portable-pdf-route', 'portable', repack(pages.portable, 'rapier-part-pdf', replace(pdfBase, wrongHost(pdfBase))));
  await refused('portable-corrupt-carried-math', 'portable', repack(pages.portable, 'rapier-plugin-math', bytes => {
    bytes[0] ^= 1;
    return bytes;
  }));
  let inventories = 0;
  const missing = pages.portable.replace(/(<script type="application\/json" id="rapier-builtin-plugins">)([\s\S]*?)(<\/script>)/g,
    (_, open, body, close) => {
      inventories++;
      const groups = JSON.parse(body);
      groups[0].files = [];
      return open + JSON.stringify(groups) + close;
    });
  assert.equal(inventories, 1, 'fault must change exactly one carried inventory');
  await refused('portable-missing-inventory-file', 'portable', missing);
  const group = pages.portable.match(/<script type="application\/rapier-runtime" id="rapier-plugin-math">[\s\S]*?<\/script>/)?.[0];
  assert(group, 'portable artifact must carry the Math payload group');
  await refused('portable-repeated-payload-group', 'portable', pages.portable + group);
  assert.equal(network, 0);
  console.log(JSON.stringify({positiveCases: positives, negativeCases: negatives, networkCalls: network, node: process.version}));
} finally {
  globalThis.fetch = originalFetch;
  await rm(temp, {recursive: true, force: true});
}

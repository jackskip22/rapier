// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFile, writeFile, mkdtemp, rm, symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {gzipSync} from 'node:zlib';
import acorn from '../agent/vendor/acorn.mjs';
import {checkPackedPluginPins} from './check-packed-plugin-pins.mjs';
import {unpackGroup} from './packed-group.mjs';
import {encodeBase124} from './base124.mjs';
import {BORDER_PINS} from '../presets/pins.mjs';
import {lexicalBindings} from './engine-census.mjs';

const root = resolve(process.argv[2] || resolve(dirname(fileURLToPath(import.meta.url)), '..'));
const {pluginPackFiles} = await import(pathToFileURL(join(root, 'tools/stage-plugin-pack.mjs')).href);
const files = await pluginPackFiles({root});
const manifest = JSON.parse(await readFile(join(root, 'packages/rapier-embed/rapier-plugins.json'), 'utf8'));
const page = await readFile(join(root, 'dist/chatgpt/rapier.html'), 'utf8');
const temp = await mkdtemp(join(tmpdir(), 'rapier-presets-pin-owner-'));
await symlink(join(root, 'dist/chatgpt/editor-assets'), join(temp, 'editor-assets'));
const originalFetch = globalThis.fetch;
let network = 0, positives = 0, negatives = 0;
globalThis.fetch = () => { network++; throw new Error('network forbidden in pin owner controls'); };
const key = node => node?.name || node?.value;
function literalArray(node) {
  if (node?.type === 'CallExpression' && node.callee.type === 'MemberExpression' && !node.callee.computed &&
    node.callee.object.name === 'Object' && node.callee.property.name === 'freeze' && node.arguments.length === 1)
    node = node.arguments[0];
  if (node?.type === 'CallExpression' && node.callee.type === 'MemberExpression' && !node.callee.computed &&
    node.callee.property.name === 'map' && node.arguments.length === 1 && node.arguments[0].type === 'MemberExpression' &&
    !node.arguments[0].computed && node.arguments[0].object.name === 'Object' && node.arguments[0].property.name === 'freeze')
    node = node.callee.object;
  assert.equal(node?.type, 'ArrayExpression', 'fixture needs the actual literal collection');
  return node;
}


function changePresetsSpan(html, ownerName, change) {
  let groups = 0;
  const changed = html.replace(/(<script\b([^>]*)>)([\s\S]*?)(<\/script>)/g, (whole, open, attrs, body, close) => {
    if (!attrs.includes('id="rapier-part-presets"')) return whole;
    groups++;
    const unpacked = unpackGroup(body);
    const records = [...body.matchAll(/\/\* RAPIER_VENDOR_SPAN (\S+) offset=(\d+) bytes=(\d+) \*\//g)]
      .map(([, name, offset, bytes]) => ({name, offset: Number(offset), bytes: Number(bytes)}));
    assert.equal(records.filter(row => row.name === ownerName).length, 1);
    const spans = records.map(row => {
      const bytes = Buffer.from(unpacked.bytes.subarray(row.offset, row.offset + row.bytes));
      return {name: row.name, bytes: row.name === ownerName ? Buffer.from(change(bytes.toString('utf8'))) : bytes};
    });
    const bytes = Buffer.concat(spans.map(span => span.bytes));
    let packed = '\n/* RAPIER_VENDOR_GROUP bytes=' + bytes.length + ' stored=gzip+base124 */\n' +
      encodeBase124(gzipSync(bytes)) + '\n/* RAPIER_VENDOR_GROUP_END */\n', offset = 0;
    for (const span of spans) {
      packed += '/* RAPIER_VENDOR_SPAN ' + span.name + ' offset=' + offset + ' bytes=' + span.bytes.length + ' */\n';
      offset += span.bytes.length;
    }
    return open + packed + '/* RAPIER_VENDOR_SPANS_END */\n' + close;
  });
  assert.equal(groups, 1);
  return changed;
}

function fixture(kind) {
  return changePresetsSpan(page, 'rapier-part-presets-shared.js', source => {
    const tree = acorn.parse(source, {ecmaVersion: 'latest'}), owners = new Map();
    function visit(node) {
      if (!node || typeof node !== 'object') return;
      if (node.type === 'AssignmentExpression' && node.left.type === 'MemberExpression' && node.left.computed &&
        node.left.object.name === 'modules' && node.left.property.type === 'Literal') owners.set(node.left.property.value, node);
      for (const value of Object.values(node)) {
        if (Array.isArray(value)) value.forEach(visit);
        else if (value && typeof value === 'object') visit(value);
      }
    }
    visit(tree);
    const owner = owners.get('presets/pins.mjs'), preview = owners.get('presets/gallery-previews.mjs');
    assert.equal(owner.right.type, 'ObjectExpression');
    const exported = owner.right.properties.find(property => key(property.key) === 'BORDER_PINS');
    const array = literalArray(exported.value), row = array.elements[0];
    assert.equal(array.type, 'ArrayExpression');
    assert.equal(row.type, 'ObjectExpression');
    const text = source.slice(row.start, row.end);
    const id = row.properties.find(property => key(property.key) === 'id').value.value;
    const sha = row.properties.find(property => key(property.key) === 'zsha384');
    const metadata = JSON.stringify({id, name: 'Preview with the same id', w: 10, h: 10, src: 'data:image/webp;base64,AA=='});
    const previewArray = literalArray(preview.right.properties.find(property => key(property.key) === 'GALLERY_PREVIEWS').value);
    assert.equal(previewArray.type, 'ArrayExpression');
    const edits = [];
    const insert = (at, value) => edits.push({start: at, end: at, value});
    const replace = (node, value) => edits.push({start: node.start, end: node.end, value});
    if (['raw-const-iife', 'aliased-export', 'async-iife', 'generator-iife'].includes(kind)) {
      const fields = owner.right.properties.map((property, index) => ({name: key(property.key), value: source.slice(property.value.start, property.value.end), local: 'catalogue' + index}));
      const open = kind === 'async-iife' ? '(async()=>{' : kind === 'generator-iife' ? '(function*(){' : '(()=>{';
      replace(owner.right, open + fields.map(field => 'const ' + field.local + '=' + field.value + ';').join('') +
        'return {' + fields.map(field => field.name + ':' + (kind === 'aliased-export' && field.name === 'ELEMENT_PINS' ? fields[0].local : field.local)).join(',') + '};})()');
    }
    if (kind === 'preview-identity') insert(previewArray.end - 1, ',' + metadata);
    if (kind === 'duplicate-pin') insert(array.end - 1, ',' + text);
    if (kind === 'malformed-duplicate') insert(array.end - 1, ',' + JSON.stringify({id, bytes: 1}));
    if (kind === 'computed-id-duplicate') insert(array.end - 1, ',' + text.replace(/\bid:/, '["id"]:'));
    if (kind === 'unidentified-entry') insert(array.end - 1, ',{name:"unidentified",bytes:1}');
    if (kind === 'detached-pin') {
      replace(row, metadata);
      insert(previewArray.end - 1, ',' + text);
    }
    if (kind === 'wrong-pin-with-decoy') {
      replace(sha.value, JSON.stringify((sha.value.value[0] === 'A' ? 'B' : 'A') + sha.value.value.slice(1)));
      insert(previewArray.end - 1, ',' + text);
    }
    if (kind === 'cross-export-decoy') {
      replace(row, metadata);
      const other = literalArray(owner.right.properties.find(property => key(property.key) === 'ELEMENT_PINS').value);
      insert(other.end - 1, ',' + text);
    }
    if (kind === 'duplicate-export') insert(owner.right.end - 1, ',' + source.slice(exported.start, exported.end));
    if (kind === 'computed-export') replace(exported.key, '["BORDER_PINS"]');
    if (kind === 'duplicate-module') insert(owner.end, ';' + source.slice(owner.start, owner.end));
    assert(edits.length, 'unknown fixture: ' + kind);
    for (const edit of edits.sort((a, b) => b.start - a.start)) source = source.slice(0, edit.start) + edit.value + source.slice(edit.end);
    return source;
  });
}

function routeFixture(kind) {
  return changePresetsSpan(page, 'rapier-part-presets.js', source => {
    const tree = acorn.parse(source, {ecmaVersion: 'latest', locations: true}), nodes = [], parents = new WeakMap();
    function visit(node, parent = null) {
      if (!node || typeof node !== 'object') return;
      nodes.push(node); parents.set(node, parent);
      for (const value of Object.values(node)) {
        if (Array.isArray(value)) value.forEach(child => visit(child, node));
        else if (value && typeof value === 'object') visit(value, node);
      }
    }
    visit(tree);
    const loader = nodes.find(node => node.type === 'CallExpression' && node.callee.type === 'MemberExpression' &&
      node.callee.object.name === 'RapierPluginLoader' && node.callee.property.name === 'files');
    assert(loader);
    const wrapper = loader.arguments[0];
    const property = name => wrapper.properties.find(property => key(property.key) === name);
    const kindName = property('key').value.name;
    const scope = lexicalBindings(tree), fileReference = property('files').value;
    const map = scope.bindingAt(fileReference.name, fileReference).init;
    const record = map.arguments[0].body;
    const route = record.properties.find(property => key(property.key) === 'url');
    const flat = record.properties.find(property => key(property.key) === 'flat');
    const original = source.slice(record.start, record.end);
    const edits = [];
    const insert = (at, value) => edits.push({start: at, end: at, value});
    const replace = (node, value) => edits.push({start: node.start, end: node.end, value});
    if (kind === 'wrong-kind-url' || kind === 'detached-route-decoy') {
      replace(route.value, '"https://wrong.invalid/"+' + JSON.stringify('border.json'));
      if (kind === 'detached-route-decoy') insert(source.length, ';void (' + original + ');');
    }
    if (kind === 'wrong-flat-kind') replace(flat.value, '"elements-"+' + source.slice(record.properties.find(property => key(property.key) === 'name').value.start, record.properties.find(property => key(property.key) === 'name').value.end) + '+".json"');
    if (kind === 'wrong-letterset-catalogue' || kind === 'async-pins-getter') {
      const getters = nodes.filter(node => node.type === 'ArrowFunctionExpression' && node.params.length === 0 &&
        node.body.type === 'MemberExpression' && node.body.object.name === 'RapierPins' && node.body.property.name === 'LETTERSET_PINS');
      assert.equal(getters.length, 1);
      if (kind === 'async-pins-getter') insert(getters[0].start, 'async ');
      else replace(getters[0].body.property, 'BORDER_PINS');
    }
    if (kind === 'async-map-callback') insert(map.arguments[0].start, 'async ');
    if (kind === 'detached-files') replace(property('files').value, '[]');
    if (kind === 'literal-loader-key') replace(property('key').value, '"templates"');
    if (kind === 'computed-route-override') insert(record.end - 1, ',["url"]:"https://wrong.invalid/"');
    if (kind === 'duplicate-route-loader') insert(source.length, ';' + source.slice(loader.start, loader.end) + ';');
    if (kind === 'mutated-kind') {
      let owner = loader;
      while (owner && owner.type !== 'FunctionDeclaration') owner = parents.get(owner);
      assert(owner); insert(owner.body.start + 1, kindName + '++;');
    }
    assert(edits.length, 'unknown route fixture: ' + kind);
    for (const edit of edits.sort((a, b) => b.start - a.start)) source = source.slice(0, edit.start) + edit.value + source.slice(edit.end);
    return source;
  });
}

async function check(name, html, error = null) {
  const path = join(temp, name + '.html');
  await writeFile(path, html);
  const run = () => checkPackedPluginPins(path, files, {root, profile: 'portable', manifest});
  if (error) { await assert.rejects(run, error); negatives++; }
  else { await run(); positives++; }
  console.log('PASS ' + name);
}

try {
  await check('exact presets owner', page);
  await check('preview identity is not a second pin', fixture('preview-identity'));
  await check('raw const IIFE pin owner', fixture('raw-const-iife'));
  for (const kind of ['duplicate-pin', 'malformed-duplicate', 'computed-id-duplicate', 'detached-pin', 'wrong-pin-with-decoy', 'cross-export-decoy'])
    await check(kind, fixture(kind), new RegExp('packed resource pin differs: rapier-templates-' + BORDER_PINS[0].id + '$'));
  await check('unidentified-entry', fixture('unidentified-entry'), /unowned or ambiguous packed resource descriptor/);
  for (const kind of ['duplicate-export', 'computed-export'])
    await check(kind, fixture(kind), /packed presets pin export is ambiguous/);
  await check('duplicate-module', fixture('duplicate-module'), /packed presets pin module must occur once/);
  await check('aliased-export', fixture('aliased-export'), /packed presets pin entry has multiple catalogue owners/);
  for (const kind of ['async-iife', 'generator-iife'])
    await check(kind, fixture(kind), /packed presets pin module is not static data/);
  for (const kind of ['wrong-kind-url', 'wrong-flat-kind', 'detached-route-decoy'])
    await check(kind, routeFixture(kind), /packed templates resource route differs/);
  for (const kind of ['wrong-letterset-catalogue', 'async-pins-getter', 'async-map-callback', 'detached-files', 'literal-loader-key', 'computed-route-override', 'duplicate-route-loader', 'mutated-kind'])
    await check(kind, routeFixture(kind), /packed presets resource route/);

  assert.equal(network, 0);
  console.log(JSON.stringify({positiveCases: positives, negativeCases: negatives, networkCalls: network, node: process.version}));
} finally {
  globalThis.fetch = originalFetch;
  await rm(temp, {recursive: true, force: true});
}

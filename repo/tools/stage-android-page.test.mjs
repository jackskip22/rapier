// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir, mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runInNewContext} from 'node:vm';
import {stageAndroidPage} from './stage-android-page.mjs';
import {unpackGroup} from './packed-group.mjs';

import {shareAndroidMaxSource, shareAndroidGlitchSource} from './android-vendor-source.mjs';
import {stillFiles} from './jxl-vendor.mjs';
const [STILL, STILL_CLIENT] = stillFiles(JSON.parse(await readFile(new URL('../images/vendor/rapier-jxl/PIN.json', import.meta.url), 'utf8')).version);

test('Android restores both original Max modules from the offline still files', async () => {
  const {runInNewContext} = await import('node:vm');
  const {deflateRawSync} = await import('node:zlib');
  const {sha256} = await import('../kit/ledger/hash.mjs');
  const vendor = new URL('../images/vendor/rapier-jxl/', import.meta.url);
  const load = name => readFile(new URL(name, vendor), 'utf8');
  const names = ['max.mjs', 'max.browser.mjs'], sources = Object.fromEntries(
    await Promise.all(names.map(async name => [name, await load(name)])));
  const bases = new Map(await Promise.all([STILL, STILL_CLIENT].map(async name => [name, await load(name)])));
  const part = (await readFile(new URL('../jxl/max.js', import.meta.url), 'utf8'))
    .replace("JSON.parse('RAPIER_JXL_MAX_FILES')", () => JSON.stringify(sources));
  const staged = shareAndroidMaxSource(part, bases);
  assert.ok(deflateRawSync(staged).length < deflateRawSync(part).length);
  let lookup;
  runInNewContext(staged, {atob, _rapierJxlMaxPart: null, RapierLedger: {sha256},
    RapierEmbeddedImages: {provideModuleFiles: fn => { lookup = fn; }}});
  assert.equal(lookup('hdr.mjs'), null);
  for (const name of names) {
    const read = lookup(name);
    assert.equal(typeof read, 'function');
    await assert.rejects(read(async () => null), /still encoder differs/);
    await assert.rejects(read(async from => ' '.repeat(bases.get(from).length)));
    assert.equal(await read(async from => bases.get(from)), sources[name]);
  }
});

test('Glitch reads and verifies the installed still source only when the tab asks', async () => {
  const {runInNewContext} = await import('node:vm');
  const {deflateRawSync} = await import('node:zlib');
  const {sha256} = await import('../kit/ledger/hash.mjs');
  const engine = await readFile(new URL('../images/vendor/rapier-jxl-glitch/engine.js', import.meta.url), 'utf8');
  const base = await readFile(new URL('../images/vendor/rapier-jxl/' + STILL, import.meta.url), 'utf8');
  const originals = new Map([[STILL, base]]);
  const part = 'globalThis.engine = ' + JSON.stringify(engine) + ';globalThis.openGlitch = () => engine.readGlitchSource();';
  const staged = shareAndroidGlitchSource(part, originals);
  assert.ok(deflateRawSync(staged).length < deflateRawSync(part).length);
  let input = base, reads = 0;
  const realm = {atob, RapierLedger: {sha256},
    _rapierWhenRuntime: async id => assert.equal(id, 'rapier-jxl-worker'),
    _rapierInflateVendor: async () => { reads++; return [{name: STILL, source: input}]; }};
  runInNewContext(staged, realm);
  assert.equal(reads, 0);
  assert.equal(await realm.openGlitch(), engine);
  assert.equal(reads, 1);
  input = ' '.repeat(base.length);
  await assert.rejects(realm.openGlitch(), /differs|source range/);
  input = base;
  assert.equal(await realm.openGlitch(), engine);
});

const source = 'globalThis.x = "<!-- RAPIER_SEO_BEGIN --> stays in code";';
const group = '/* RAPIER_VENDOR_GROUP bytes=' + Buffer.byteLength(source) + ' stored=plain */\n' +
  source.replace(/</g, '\x01l') + '\n/* RAPIER_VENDOR_GROUP_END */\n/* RAPIER_VENDOR_SPAN rapier-x.js offset=0 bytes=' +
  Buffer.byteLength(source) + ' */\n/* RAPIER_VENDOR_SPANS_END */\n';
const page = '<!doctype html><html><head><title>Rapier</title>\n<!-- RAPIER_SEO_BEGIN -->\n<meta name="description" content="d">\n' +
  '<!-- RAPIER_SEO_END -->\n</head><body>\n<!-- RAPIER_SEO_BEGIN -->\n<section id="rapier-seo"><h1>Rapier</h1></section>\n' +
  '<!-- RAPIER_DOOR_PRIVACY_BEGIN -->\n<template><section id="rapier-seo"><h1>Privacy</h1></section></template>\n' +
  '<!-- RAPIER_DOOR_PRIVACY_END -->\n<!-- RAPIER_SEO_END -->\n<main class="rapier-boot-failure"></main>\n' +
  '<template id="rapier-ui-slot"></template>\n<script type="application/rapier-runtime" id="rapier-x">\n' + group + '</script>\n' +
  '<script type="text/rapier-vendor" id="lib-acorn">' + group.replace('rapier-x.js', 'acorn.js').replace(' stored=plain', ' stored=packedmark') +
  '</script>\n<script type="application/rapier-jxl-worker" id="rapier-jxl-worker">\n' + group.replace('rapier-x.js', 'rapier-jxl-worker.js') +
  '</script>\n</body></html>';

test('the staged page carries no search regions and keeps the app and its code', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'rapier-android-page-'));
  try {
    await writeFile(join(folder, 'rapier.html'), page);
    await stageAndroidPage(folder);
    const staged = await readFile(join(folder, 'rapier.html'), 'utf8');
    assert.doesNotMatch(staged, /<meta name="description"|<section id="rapier-seo">|RAPIER_DOOR_PRIVACY/);
    assert.match(staged, /<main class="rapier-boot-failure"><\/main>\n<template id="rapier-ui-slot"><\/template>/);
    assert.ok(staged.includes('stays in code'), 'code that names the markers is kept');
    assert.doesNotMatch(staged, /rapier-first-paint/, 'the editor carries no site pictures');
  } finally { await rm(folder, {recursive: true, force: true}); }
});

test('an unbalanced search region refuses', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'rapier-android-page-'));
  try {
    await writeFile(join(folder, 'rapier.html'), page.replace('<!-- RAPIER_DOOR_PRIVACY_END -->\n<!-- RAPIER_SEO_END -->', '<!-- RAPIER_DOOR_PRIVACY_END -->'));
    await assert.rejects(stageAndroidPage(folder), /search region/);
  } finally { await rm(folder, {recursive: true, force: true}); }
});

test('a site-picture payload is refused as an Android editor input', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'rapier-android-page-'));
  try {
    await writeFile(join(folder, 'rapier.html'), page.replace('rapier-x.js offset=', 'rapier-first-paint.json offset='));
    await assert.rejects(stageAndroidPage(folder), /site pictures do not belong/);
  } finally { await rm(folder, {recursive: true, force: true}); }
});

test('Acorn stays as the web packs it; every other group, the JPEG XL worker included, is stored plain', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'rapier-android-page-'));
  try {
    await writeFile(join(folder, 'rapier.html'), page);
    assert.equal((await stageAndroidPage(folder)).packed, 1);
    const staged = await readFile(join(folder, 'rapier.html'), 'utf8'), near = id => staged.slice(staged.indexOf('id="' + id + '">'), staged.indexOf('id="' + id + '">') + 200);
    assert.ok(near('lib-acorn').includes('stored=packedmark'), 'Acorn is left as the web page holds it');
    assert.ok(near('rapier-jxl-worker').includes('stored=plain'), 'the JPEG XL worker is stored plain');
    assert.match(staged, /id="rapier-x">\n\/\* RAPIER_VENDOR_GROUP bytes=\d+ stored=plain/);
  } finally { await rm(folder, {recursive: true, force: true}); }
});

test('shared JPEG spans keep the original source and export bytes, including when Gradle stages an older page', async () => {
  const {runInNewContext} = await import('node:vm');
  const {gzipSync} = await import('node:zlib');
  const {encodeBase124} = await import('./base124.mjs');
  const {unpackGroup} = await import('./packed-group.mjs');
  const {sha256} = await import('../kit/ledger/hash.mjs');
  const names = [STILL, STILL_CLIENT, 'jpeg.mjs', 'jpeg.browser.mjs'];
  const original = new Map(await Promise.all(names.map(async name => [name,
    await readFile(new URL('../images/vendor/rapier-jxl/' + name, import.meta.url), 'utf8')])));
  const bytes = Buffer.from([...original.values()].join(''));
  let offset = 0;
  const markers = [...original].map(([name, text]) => {
    const at = offset, size = Buffer.byteLength(text);
    offset += size;
    return '/* RAPIER_VENDOR_SPAN ' + name + ' offset=' + at + ' bytes=' + size + ' */\n';
  }).join('');
  const packed = '/* RAPIER_VENDOR_GROUP bytes=' + bytes.length + ' stored=gzip+base124 */\n' +
    encodeBase124(gzipSync(bytes)) + '\n/* RAPIER_VENDOR_GROUP_END */\n' + markers + '/* RAPIER_VENDOR_SPANS_END */\n';
  const input = page.replace(group.replace('rapier-x.js', 'rapier-jxl-worker.js'), () => packed)
    .replace('</body>', '<script id="rapier-platform-runtime">\n' + group.replace('rapier-x.js', 'rapier-bundle-io.js') + '</script></body>');
  function rows(html, id) {
    const text = html.split('id="' + id + '">')[1].split('</script>')[0], {bytes} = unpackGroup(text);
    return [...text.matchAll(/RAPIER_VENDOR_SPAN (\S+) offset=(\d+) bytes=(\d+)/g)].map(([, name, at, size]) => {
      const value = bytes.subarray(Number(at), Number(at) + Number(size));
      return {name, source: value.toString(), bytes: value};
    });
  }
  const folder = await mkdtemp(join(tmpdir(), 'rapier-android-jpeg-')), path = join(folder, 'rapier.html');
  try {
    await writeFile(path, input);
    await stageAndroidPage(folder);
    const html = await readFile(path, 'utf8'), raw = rows(html, 'rapier-jxl-worker');
    assert.deepEqual(raw.map(row => row.name), names);
    assert.ok(raw.slice(2).every(row => row.source.startsWith('/* RAPIER_SHARED_WORKER_SOURCE */')));
    let digests = 0;
    const realm = {atob, TextEncoder, RapierLedger: {sha256(text) { digests++; return sha256(text); }}};
    runInNewContext(rows(html, 'rapier-platform-runtime')[0].source, realm);
    const restored = realm.RapierAndroidWorkerSources(raw);
    assert.strictEqual(restored[0], raw[0]);
    assert.equal(restored[0].source, original.get(STILL));
    assert.equal(digests, 0, 'ordinary still use leaves the JPEG files unread');
    for (const row of restored.slice(2)) {
      assert.ok(Buffer.from(row.bytes).equals(Buffer.from(original.get(row.name))));
      assert.equal(row.source, original.get(row.name));
      assert.strictEqual(row.bytes, row.bytes);
    }
    assert.equal(digests, 2, 'source and bytes share one verified reconstruction per file');
    const corrupted = raw.map(row => row.name === STILL ? {...row, source: ' '.repeat(row.source.length)} : row);
    assert.throws(() => realm.RapierAndroidWorkerSources(corrupted)[2].bytes, /differs|source range/);
  } finally { await rm(folder, {recursive: true, force: true}); }
});

test('a part pinned with its size written short is re-pinned', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'rapier-android-page-'));
  try {
    const partSource = 'x'.repeat(1000 - 1), partGroup = '/* RAPIER_VENDOR_GROUP bytes=' + partSource.length + ' stored=plain */\n' + partSource +
      '\n/* RAPIER_VENDOR_GROUP_END */\n/* RAPIER_VENDOR_SPAN rapier-drawing.js offset=0 bytes=' + partSource.length + ' */\n/* RAPIER_VENDOR_SPANS_END */\n';
    const text = partGroup + ' '.repeat(3000 - Buffer.byteLength(partGroup)), file = 'rapier-drawing-0123456789abcdef.txt';
    assert.equal(Buffer.byteLength(text), 3000);
    const sri = createHash('sha384').update(text).digest('base64');
    const core = 'const pins={drawing:{file:"' + file + '",bytes:3e3,sri:"' + sri + '"}};';
    const coreGroup = '/* RAPIER_VENDOR_GROUP bytes=' + core.length + ' stored=plain */\n' + core +
      '\n/* RAPIER_VENDOR_GROUP_END */\n/* RAPIER_VENDOR_SPAN rapier-parts.js offset=0 bytes=' + core.length + ' */\n/* RAPIER_VENDOR_SPANS_END */\n';
    await mkdir(join(folder, 'parts'));
    await writeFile(join(folder, 'parts', file), text);
    await writeFile(join(folder, 'rapier.html'), page.replace('<template id="rapier-ui-slot"></template>\n',
      '<template id="rapier-ui-slot"></template>\n<script type="application/rapier-runtime" id="rapier-core">\n' + coreGroup + '</script>\n'));
    assert.equal((await stageAndroidPage(folder)).parts, 1);
    assert.deepEqual(await readdir(join(folder, 'parts')), ['rapier-drawing.txt']);
    assert.match(await readFile(join(folder, 'rapier.html'), 'utf8'), /file:"rapier-drawing\.txt",bytes:\d+,sri:"/);
  } finally { await rm(folder, {recursive: true, force: true}); }
});

const sha384 = value => createHash('sha384').update(value).digest('base64');
function plainSpan(name, body) {
  const size = Buffer.byteLength(body);
  return '/* RAPIER_VENDOR_GROUP bytes=' + size + ' stored=plain */\n' + body.replace(/</g, '\x01l') +
    '\n/* RAPIER_VENDOR_GROUP_END */\n/* RAPIER_VENDOR_SPAN ' + name + ' offset=0 bytes=' + size +
    ' */\n/* RAPIER_VENDOR_SPANS_END */\n';
}
async function writePartRegistry(folder, ids = ['notes', 'drawing', 'document']) {
  const rows = ids.map((id, at) => {
    const source = 'globalThis.part = "' + id + ': retained bytes < ☃";';
    const body = plainSpan('rapier-part-' + id + '.js', source);
    const file = 'rapier-' + id + '-' + (at + 1).toString(16).padStart(16, '0') + '.txt';
    return {id, file, bytes: Buffer.byteLength(body), sri: sha384(body), source, body};
  });
  const core = 'const unrelated=[{id:"preferences",value:7}];const PINS=[' + rows.map(({id, file, bytes, sri}) =>
    '{id:' + JSON.stringify(id) + ',file:' + JSON.stringify(file) + ',bytes:' + bytes + ',sri:' + JSON.stringify(sri) + '}').join(',') + '];';
  await mkdir(join(folder, 'parts'));
  for (const row of rows) await writeFile(join(folder, 'parts', row.file), row.body);
  await writeFile(join(folder, 'rapier.html'), page.replace('<template id="rapier-ui-slot"></template>\n',
    '<template id="rapier-ui-slot"></template>\n<script type="application/rapier-runtime" id="rapier-core">\n' +
    plainSpan('rapier-parts.js', core) + '</script>\n'));
  return rows;
}
async function readPartRegistry(folder) {
  const html = await readFile(join(folder, 'rapier.html'), 'utf8');
  const block = /<script type="application\/rapier-runtime" id="rapier-core">\n([\s\S]*?)<\/script>/.exec(html)?.[1];
  assert.ok(block, 'the compiled part registry remains in core');
  const core = unpackGroup(block).bytes.toString('utf8');
  return {html, core, ...JSON.parse(runInNewContext(core + ';JSON.stringify({pins:PINS,unrelated})'))};
}

test('Watercolor stages Drawing and the parts Drawing needs, with their exact new pins, from the compiled array registry', async () => {
  const needed = ['drawing', 'partshared', 'archive', 'jxlcomplete'];
  const folder = await mkdtemp(join(tmpdir(), 'watercolor-android-page-'));
  try {
    const original = await writePartRegistry(folder, ['notes', 'drawing', 'partshared', 'sheets', 'archive', 'jxlcomplete', 'document']);
    const result = await stageAndroidPage(folder, undefined, {app: 'watercolor'});
    assert.equal(result.app, 'watercolor');
    assert.equal(result.parts, needed.length);
    const dropped = original.filter(row => !needed.includes(row.id));
    assert.deepEqual(result.omitted.sort(), dropped.map(row => row.file).sort());
    assert.deepEqual((await readdir(join(folder, 'parts'))).sort(), needed.map(id => 'rapier-' + id + '.txt').sort());
    const {html, core, pins, unrelated} = await readPartRegistry(folder);
    assert.deepEqual(pins.map(row => row.id).sort(), [...needed].sort());
    assert.deepEqual(unrelated, [{id: 'preferences', value: 7}]);
    for (const omitted of dropped) {
      assert.ok(!core.includes(omitted.file) && !core.includes(omitted.sri), omitted.id + ' has no executable pin');
      assert.ok(!html.includes(omitted.id + ': retained bytes'), omitted.id + ' bytes were not inlined into the page');
    }
    for (const pin of pins) {
      const bytes = await readFile(join(folder, 'parts', pin.file));
      assert.equal(pin.file, 'rapier-' + pin.id + '.txt');
      assert.equal(pin.bytes, bytes.length);
      assert.equal(pin.sri, sha384(bytes), 'the loader admits exactly the staged ' + pin.id + ' file');
      assert.equal(unpackGroup(bytes.toString('utf8')).bytes.toString('utf8'), original.find(row => row.id === pin.id).source);
    }
  } finally { await rm(folder, {recursive: true, force: true}); }
});

test('Watercolor refuses a registry that lacks a part Drawing needs', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'watercolor-android-page-'));
  try {
    await writePartRegistry(folder, ['drawing', 'sheets']);
    await assert.rejects(stageAndroidPage(folder, undefined, {app: 'watercolor'}), /Watercolor must carry partshared/);
  } finally { await rm(folder, {recursive: true, force: true}); }
});

test('the default Rapier stage retains every part in the same compiled array registry', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'rapier-android-page-'));
  try {
    const original = await writePartRegistry(folder);
    assert.equal((await stageAndroidPage(folder)).parts, original.length);
    const {pins} = await readPartRegistry(folder);
    assert.deepEqual(pins.map(row => row.id), original.map(row => row.id));
    assert.deepEqual((await readdir(join(folder, 'parts'))).sort(), original.map(row => 'rapier-' + row.id + '.txt').sort());
    for (const pin of pins) {
      const bytes = await readFile(join(folder, 'parts', pin.file));
      assert.equal(pin.bytes, bytes.length);
      assert.equal(pin.sri, sha384(bytes));
      assert.equal(unpackGroup(bytes.toString('utf8')).bytes.toString('utf8'), original.find(row => row.id === pin.id).source);
    }
  } finally { await rm(folder, {recursive: true, force: true}); }
});

test('Watercolor refuses a compiled registry with no unique Drawing owner', async () => {
  for (const ids of [['notes', 'document'], ['drawing', 'notes', 'drawing']]) {
    const folder = await mkdtemp(join(tmpdir(), 'watercolor-android-page-'));
    try {
      await writePartRegistry(folder, ids);
      await assert.rejects(stageAndroidPage(folder, undefined, {app: 'watercolor'}), /Watercolor must carry one Drawing part/);
    } finally { await rm(folder, {recursive: true, force: true}); }
  }
});

test('the Android page pins the exact Mediabunny runtime delivered with Complete', async () => {
  const {createHash} = await import('node:crypto');
  const {mkdir} = await import('node:fs/promises');
  const {runInNewContext} = await import('node:vm');
  const {gunzipSync} = await import('node:zlib');
  const {unpackGroup} = await import('./packed-group.mjs');
  const {partPins} = await import('./artifact-runtime.mjs');
  const sha384 = value => createHash('sha384').update(value).digest('base64');
  const vendor = new URL('../images/vendor/mediabunny/mediabunny-1.66.5.min.cjs.gz', import.meta.url);
  const file = 'rapier-jxlcomplete-0123456789abcdef.txt';
  const core = 'const pins=[{id:"jxlcomplete",label:"JPEG XL complete",file:"' + file + '",bytes:' +
    Buffer.byteLength(group) + ',sri:"' + sha384(group) + '",release:"1.2.81"}];';
  const coreGroup = '/* RAPIER_VENDOR_GROUP bytes=' + core.length + ' stored=plain */\n' + core +
    '\n/* RAPIER_VENDOR_GROUP_END */\n/* RAPIER_VENDOR_SPAN rapier-parts.js offset=0 bytes=' + core.length + ' */\n/* RAPIER_VENDOR_SPANS_END */\n';
  const folder = await mkdtemp(join(tmpdir(), 'rapier-android-media-'));
  try {
    await mkdir(join(folder, 'parts'));
    await writeFile(join(folder, 'parts', file), group);
    await writeFile(join(folder, 'rapier.html'), page.replace('</body>', '<script id="core">\n' + coreGroup + '</script>\n</body>'));
    assert.equal((await stageAndroidPage(folder, vendor)).parts, 2);
    const html = await readFile(join(folder, 'rapier.html'), 'utf8');
    const loader = unpackGroup(html.match(/<script id="core">([\s\S]*?)<\/script>/)[1]).bytes.toString();
    const pins = partPins(loader);
    assert.deepEqual(pins.map(pin => pin[0]), ['jxlcomplete', 'mediabunny']);
    const [, name, length, sri] = pins[1];
    const body = await readFile(join(folder, 'parts', name), 'utf8');
    assert.equal(length, Buffer.byteLength(body));
    assert.equal(sri, sha384(body));
    const {bytes} = unpackGroup(body);
    const spans = [...body.matchAll(/RAPIER_VENDOR_SPAN (\S+) offset=(\d+) bytes=(\d+)/g)];
    assert.deepEqual(spans.map(row => row[1]), ['rapier-part-mediabunny-shared.js', 'rapier-part-mediabunny-styles.json', 'rapier-part-mediabunny.js']);
    const [, , start, size] = spans[2], script = bytes.subarray(Number(start), Number(start) + Number(size));
    assert.ok(script.includes(gunzipSync(await readFile(vendor))), 'keep the licensed browser bundle byte for byte');
    const realm = {TextEncoder, TextDecoder, URL, Blob, AbortController, ReadableStream, TransformStream};
    runInNewContext(script.toString(), realm);
    assert.equal(realm._rapierMediabunnyPart.version, '1.66.5');
    assert.equal(typeof realm._rapierMediabunnyPart.read, 'function');
  } finally { await rm(folder, {recursive: true, force: true}); }
});

test('the web Mediabunny part and its pin leave the Android page, and Android pins its own beside Complete', async () => {
  const {createHash} = await import('node:crypto');
  const {mkdir, readdir} = await import('node:fs/promises');
  const {unpackGroup} = await import('./packed-group.mjs');
  const {partPins} = await import('./artifact-runtime.mjs');
  const sha384 = value => createHash('sha384').update(value).digest('base64');
  const vendor = new URL('../images/vendor/mediabunny/mediabunny-1.66.5.min.cjs.gz', import.meta.url);
  const file = 'rapier-jxlcomplete-0123456789abcdef.txt', web = 'rapier-mediabunny-fedcba9876543210.txt';
  const pin = (id, label, name) => '{id:"' + id + '",label:"' + label + '",file:"' + name + '",bytes:' +
    Buffer.byteLength(group) + ',sri:"' + sha384(group) + '",release:"1.2.81"}';
  const core = 'const pins=[' + pin('jxlcomplete', 'JPEG XL complete', file) + ',' + pin('mediabunny', 'Mediabunny', web) + '];';
  const coreGroup = '/* RAPIER_VENDOR_GROUP bytes=' + core.length + ' stored=plain */\n' + core +
    '\n/* RAPIER_VENDOR_GROUP_END */\n/* RAPIER_VENDOR_SPAN rapier-parts.js offset=0 bytes=' + core.length + ' */\n/* RAPIER_VENDOR_SPANS_END */\n';
  const folder = await mkdtemp(join(tmpdir(), 'rapier-android-webmedia-'));
  try {
    await mkdir(join(folder, 'parts'));
    await writeFile(join(folder, 'parts', file), group);
    await writeFile(join(folder, 'parts', web), group);
    await writeFile(join(folder, 'rapier.html'), page.replace('</body>', '<script id="core">\n' + coreGroup + '</script>\n</body>'));
    assert.equal((await stageAndroidPage(folder, vendor)).parts, 2);
    assert.ok(!(await readdir(join(folder, 'parts'))).includes(web), 'the web part is not staged');
    const html = await readFile(join(folder, 'rapier.html'), 'utf8');
    const loader = unpackGroup(html.match(/<script id="core">([\s\S]*?)<\/script>/)[1]).bytes.toString();
    assert.ok(!loader.includes(web), 'the web pin is gone');
    const pins = partPins(loader);
    assert.deepEqual(pins.map(row => row[0]), ['jxlcomplete', 'mediabunny']);
    const body = await readFile(join(folder, 'parts', pins[1][1]), 'utf8');
    assert.equal(pins[1][3], sha384(body));
  } finally { await rm(folder, {recursive: true, force: true}); }
});

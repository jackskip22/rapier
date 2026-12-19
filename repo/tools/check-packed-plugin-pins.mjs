// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {basename, dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import acorn from '../agent/vendor/acorn.mjs';
import {packedArtifact} from './artifact-runtime.mjs';
import {lexicalBindings} from './engine-census.mjs';
import {pluginPackFiles, PLUGIN_ORIGIN} from './stage-plugin-pack.mjs';
import {BUILTIN_PLUGIN_IDS, builtinGroupHas} from './builtin-plugins.mjs';
import {PDF_JS_RESOURCE_ROOT, pdfResourceRootText} from '../interchange/pdf-resources.mjs';
import {CDN_ORIGIN, GALLERY_ORIGIN} from '../version.mjs';
import {GALLERY_PATHS} from './cdn-paths.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const failure = message => 'Android plugin catalogue: ' + message;
const pinFields = new Set(['key', 'name', 'id', 'bytes', 'sri', 'sha384', 'zbytes', 'zsha384', 'url', 'cdn', 'file', 'flat', 'version']);
const propertyName = node => node?.type === 'Identifier' ? node.name : node?.type === 'Literal' ? node.value : null;
const member = (node, object, property) => node?.type === 'MemberExpression' && !node.computed &&
  node.object.type === 'Identifier' && node.object.name === object && node.property.name === property;

function inspect(source) {
  const tree = acorn.parse(source, {ecmaVersion: 'latest', sourceType: 'script', locations: true});
  const lexical = lexicalBindings(tree), changed = new Set(), declared = new Set();
  for (const node of lexical.nodes) {
    if (node.type === 'VariableDeclarator' && node.id.type === 'Identifier') {
      const binding = lexical.bindingAt(node.id.name, node.id);
      if (declared.has(binding)) changed.add(binding);
      declared.add(binding);
    }
    if (node.type === 'UpdateExpression' && node.argument.type === 'Identifier')
      changed.add(lexical.bindingAt(node.argument.name, node.argument));
  }
  const scalar = (node, substitute = () => undefined, seen = new Set()) => {
    if (!node) return undefined;
    const replacement = substitute(node);
    if (replacement !== undefined) return replacement;
    if (node.type === 'Literal' && ['string', 'number'].includes(typeof node.value)) return node.value;
    if (node.type === 'BinaryExpression' && node.operator === '+') {
      const left = scalar(node.left, substitute, seen), right = scalar(node.right, substitute, seen);
      return left === undefined || right === undefined ? undefined : left + right;
    }
    if (node.type !== 'Identifier') return undefined;
    const binding = lexical.bindingAt(node.name, node);
    if (!binding || !['const', 'let', 'var'].includes(binding.kind) || binding.path.length ||
        binding.writes.length || changed.has(binding) || seen.has(binding)) return undefined;
    return scalar(binding.init, substitute, new Set([...seen, binding]));
  };
  const objects = lexical.nodes.filter(node => node.type === 'ObjectExpression').map(node => descriptor(node, scalar));
  return {lexical, scalar, objects};
}

function descriptor(node, scalar) {
  const row = {}, fields = new Map(), seen = new Set();
  let valid = true, shape = true;
  for (const property of node.properties) {
    if (property.type !== 'Property') { shape = valid = false; continue; }
    if (property.computed) shape = valid = false;
    const key = property.computed ? scalar(property.key) : propertyName(property.key);
    if (!pinFields.has(key)) continue;
    if (seen.has(key) || property.kind !== 'init' || property.method) shape = valid = false;
    seen.add(key);
    fields.set(key, property.value);
    const value = scalar(property.value);
    if (value === undefined) valid = false;
    else row[key] = value;
  }
  return {node, row, valid, shape, fields};
}

function identity(file) {
  if (file.id === 'rapier-math') return ['rapier-plugin-loader.js', 'file', basename(file.path)];
  if (file.id.startsWith('rapier-mermaid-')) return ['rapier-plugin-loader.js', 'name', file.id.slice('rapier-mermaid-'.length)];
  if (file.id === 'rapier-font-subset' && typeof file.name === 'string') return ['rapier-font-subset-plugin.js', 'name', file.name];
  if (file.id.startsWith('rapier-ocr-')) return ['rapier-part-ocr-shared.js', 'name', file.id.slice('rapier-ocr-'.length)];
  if (file.id.startsWith('rapier-heic-')) return ['rapier-part-largephoto-shared.js', 'flat', file.hostFile];
  if (file.id.startsWith('rapier-letters-')) return ['rapier-shared.js', 'id', file.id.slice('rapier-letters-'.length)];
  for (const kind of ['templates', 'elements', 'lettersets'])
    if (file.id.startsWith('rapier-' + kind + '-')) return ['rapier-part-presets-shared.js', 'id', file.id.slice(('rapier-' + kind + '-').length)];
  throw new Error(failure('no packed descriptor owner for resource: ' + file.id));
}

export function presetPinCatalogues(inspection) {
  const modulePath = 'presets/pins.mjs';
  const owners = inspection.lexical.nodes.filter(node => node.type === 'AssignmentExpression' &&
    node.left.type === 'MemberExpression' && node.left.computed && node.left.object.type === 'Identifier' &&
    node.left.object.name === 'modules' && node.left.property.type === 'Literal' && node.left.property.value === modulePath);
  assert(owners.length === 1 && owners[0].operator === '=', failure('packed presets pin module must occur once'));
  let object = owners[0].right;
  const bindings = new Map();
  const literal = (node, seen = new Set()) => {
    if (node?.type !== 'Identifier') return node;
    assert(bindings.has(node.name) && !seen.has(node.name), failure('packed presets pin export is not static'));
    return literal(bindings.get(node.name), new Set([...seen, node.name]));
  };
  if (object.type !== 'ObjectExpression') {
    assert(object.type === 'CallExpression' && object.arguments.length === 0 &&
      ['ArrowFunctionExpression', 'FunctionExpression'].includes(object.callee.type) && !object.callee.async && !object.callee.generator &&
      object.callee.body.type === 'BlockStatement', failure('packed presets pin module is not static data'));
    const statements = object.callee.body.body;
    assert(statements.at(-1)?.type === 'ReturnStatement', failure('packed presets pin module has no final return'));
    for (const statement of statements.slice(0, -1)) {
      assert(statement.type === 'VariableDeclaration' && statement.kind === 'const', failure('packed presets pin module is not static'));
      for (const entry of statement.declarations) {
        assert(entry.id.type === 'Identifier' && entry.init && !bindings.has(entry.id.name), failure('packed presets pin binding is not unique'));
        bindings.set(entry.id.name, entry.init);
      }
    }
    object = literal(statements.at(-1).argument);
  }
  assert(object?.type === 'ObjectExpression', failure('packed presets pin exports are not static'));
  const exports = new Map();
  for (const property of object.properties) {
    const key = propertyName(property.key);
    assert(property.type === 'Property' && !property.computed && property.kind === 'init' && !property.method &&
      typeof key === 'string' && !exports.has(key), failure('packed presets pin export is ambiguous'));
    exports.set(key, literal(property.value));
  }
  const catalogues = new Map(), records = new Set();
  const descriptors = new Map(inspection.objects.map(record => [record.node, record]));
  for (const [kind, key] of [['templates', 'BORDER_PINS'], ['elements', 'ELEMENT_PINS'], ['lettersets', 'LETTERSET_PINS']]) {
    let array = exports.get(key);
    if (array?.type === 'CallExpression' && member(array.callee, 'Object', 'freeze') && array.arguments.length === 1)
      array = literal(array.arguments[0]);
    assert(array?.type === 'ArrayExpression', failure('packed presets pin catalogue is not a literal array: ' + key));
    const rows = array.elements.map(node => {
      assert(node?.type === 'ObjectExpression' && descriptors.has(node), failure('packed presets pin entry is not a literal object: ' + key));
      const record = descriptors.get(node);
      assert(!records.has(record), failure('packed presets pin entry has multiple catalogue owners'));
      records.add(record);
      return record;
    });
    catalogues.set(kind, rows);
  }
  return {catalogues, records};
}

function pluginName(file) {
  if (file.plugin) return file.plugin;
  if (file.id === 'rapier-font-subset') return 'font-subset';
  const key = file.id.slice('rapier-'.length).split('-')[0];
  return key === 'mermaid' ? 'diagrams' : key;
}

function checkLetterRoutes(inspection, files, admitted, kind = 'letters') {
  if (!inspection) return;
  for (const file of files.filter(file => file.id.startsWith('rapier-' + kind + '-') && file.url)) {
    const id = file.id.slice(('rapier-' + kind + '-').length);
    const matching = inspection.objects.filter(({shape, fields}) => {
      if (!shape) return false;
      const name = fields.get('name');
      if (name?.type !== 'MemberExpression' || name.computed || name.property.name !== 'id' || name.object.type !== 'Identifier') return false;
      const binding = inspection.lexical.bindingAt(name.object.name, name.object);
      const same = (node, property) => node?.type === 'MemberExpression' && !node.computed && node.property.name === property &&
        node.object.type === 'Identifier' && inspection.lexical.bindingAt(node.object.name, node.object) === binding;
      if (!binding || !same(fields.get('bytes'), 'bytes') || !same(fields.get('sri'), 'sha384')) return false;
      const substitute = node => same(node, 'id') ? id : undefined;
      return inspection.scalar(fields.get('url'), substitute) === file.url &&
        inspection.scalar(fields.get('flat'), substitute) === file.hostFile;
    });
    assert.equal(matching.length, 1, failure('packed ' + kind + ' resource route differs: ' + file.id));
    admitted.add(matching[0]);
  }
}

function checkPresetRoutes(inspection, files, admitted) {
  assert(inspection, failure('packed presets resource route owner is absent'));
  const {lexical, scalar} = inspection;
  const reject = message => failure('packed presets resource route ' + message);
  const properties = (node, label) => {
    assert(node?.type === 'ObjectExpression', reject(label + ' is not a static object'));
    const values = new Map();
    for (const property of node.properties) {
      const key = propertyName(property.key);
      assert(property.type === 'Property' && !property.computed && property.kind === 'init' && !property.method &&
        typeof key === 'string' && !values.has(key), reject(label + ' is ambiguous'));
      values.set(key, property.value);
    }
    return values;
  };
  const binding = node => node?.type === 'Identifier' ? lexical.bindingAt(node.name, node) : null;
  const untouched = found => found && !found.writes.length && !lexical.nodes.some(node =>
    node.type === 'UpdateExpression' && binding(node.argument) === found);
  const initializer = (node, label) => {
    const found = binding(node);
    assert(untouched(found) && found.kind === 'const' && !found.path.length && found.init, reject(label + ' is not an immutable binding'));
    return found.init;
  };
  const calls = lexical.nodes.filter(node => node.type === 'CallExpression' && member(node.callee, 'RapierPluginLoader', 'files'));
  assert(calls.length === 1 && calls[0].arguments.length === 1, reject('loader must occur once'));
  const loader = properties(calls[0].arguments[0], 'loader');
  const map = initializer(loader.get('files'), 'files');
  assert(map.type === 'CallExpression' && map.callee.type === 'MemberExpression' && !map.callee.computed &&
    map.callee.property.name === 'map' && map.arguments.length === 1, reject('files are not the catalogue map'));
  const callback = map.arguments[0];
  assert(callback.type === 'ArrowFunctionExpression' && !callback.async && callback.params.length === 1 && callback.params[0].type === 'Identifier' &&
    callback.body.type === 'ObjectExpression', reject('map callback is not a pin record'));
  const pinBinding = binding(callback.params[0]);
  assert(untouched(pinBinding) && pinBinding.kind === 'parameter', reject('pin is not the map parameter'));
  let pinCall = initializer(map.callee.object, 'pins');
  if (pinCall.type === 'CallExpression' && pinCall.callee.type === 'MemberExpression' && !pinCall.callee.computed &&
    pinCall.callee.property.name === 'filter' && pinCall.arguments.length === 1) pinCall = pinCall.callee.object;
  assert(pinCall.type === 'CallExpression' && pinCall.arguments.length === 0 && pinCall.callee.type === 'MemberExpression' &&
    !pinCall.callee.computed && pinCall.callee.property.name === 'pins', reject('catalogue getter differs'));
  const spec = initializer(pinCall.callee.object, 'kind specification');
  assert(spec.type === 'MemberExpression' && spec.computed, reject('kind lookup differs'));
  const kindBinding = binding(spec.property);
  assert(untouched(kindBinding) && kindBinding.kind === 'parameter', reject('kind is not the loader parameter'));
  const keyBinding = binding(loader.get('key'));
  const slot = keyBinding !== kindBinding && untouched(keyBinding) && keyBinding.kind === 'const' && !keyBinding.path.length && keyBinding.init;
  assert(keyBinding === kindBinding || slot?.type === 'CallExpression' && binding(slot.arguments[0]) === kindBinding, reject('key is not the loader kind'));
  let table = initializer(spec.object, 'kind table');
  if (table.type === 'CallExpression' && member(table.callee, 'Object', 'freeze') && table.arguments.length === 1) table = table.arguments[0];
  const kinds = properties(table, 'kind table');
  const records = inspection.objects.filter(record => record.node === callback.body);
  assert(records.length === 1 && records[0].shape, reject('pin record is ambiguous'));
  const record = records[0];
  const pinField = (node, property) => node?.type === 'MemberExpression' && !node.computed &&
    node.property.name === property && binding(node.object) === pinBinding;
  assert(pinField(record.fields.get('name'), 'id') && pinField(record.fields.get('bytes'), 'zbytes') &&
    pinField(record.fields.get('sri'), 'zsha384'), reject('pin fields have different owners'));
  for (const [kind, name] of [['templates', 'BORDER_PINS'], ['elements', 'ELEMENT_PINS'], ['lettersets', 'LETTERSET_PINS']]) {
    const getter = properties(kinds.get(kind), kind + ' specification').get('pins');
    assert(getter?.type === 'ArrowFunctionExpression' && !getter.async && getter.params.length === 0 &&
      member(getter.body, 'RapierPins', name), reject(kind + ' does not select its own catalogue'));
    for (const file of files.filter(file => file.id.startsWith('rapier-' + kind + '-') && file.url)) {
      const id = file.id.slice(('rapier-' + kind + '-').length);
      const substitute = node => pinField(node, 'id') ? id : binding(node) === kindBinding ? kind : undefined;
      assert(scalar(record.fields.get('url'), substitute) === file.url &&
        scalar(record.fields.get('flat'), substitute) === file.hostFile,
        failure('packed ' + kind + ' resource route differs: ' + file.id));
    }
  }
  admitted.add(record);
}

function resourceShaped({fields, row}) {
  if (!fields.has('bytes') || !fields.has('sri') && !fields.has('sha384')) return false;
  if (fields.has('url') || fields.has('cdn') || fields.has('key')) return true;
  return fields.has('id') && (fields.has('sha384') || typeof row.id === 'string' ||
    typeof row.bytes === 'number' || typeof row.sri === 'string');
}

function checkPdfRoute(inspection, version) {
  const {lexical, scalar} = inspection;
  const owner = lexical.nodes.filter(node => node.type === 'AssignmentExpression' && member(node.left, 'globalThis', 'RapierPdfPlugin'));
  assert.equal(owner.length, 1, failure('packed PDF loader must occur once'));
  const alias = (node, seen = new Set()) => {
    if (node?.type !== 'Identifier') return node;
    const binding = lexical.bindingAt(node.name, node);
    if (!binding || binding.writes.length || seen.has(binding)) return null;
    return alias(binding.init, new Set([...seen, binding]));
  };
  const calls = lexical.nodes.filter(node => node.start >= owner[0].right.start && node.end <= owner[0].right.end &&
    node.type === 'CallExpression' && member(node.callee, 'RapierPluginLoader', 'files') && node.arguments.length === 1);
  assert.equal(calls.length, 1, failure('packed PDF loader call must occur once'));
  const matching = inspection.objects.filter(({node, shape, fields, row}) => {
    if (!shape || node.start < calls[0].start || node.end > calls[0].end) return false;
    const name = fields.get('name');
    if (name?.type !== 'MemberExpression' || !name.computed || name.property?.value !== 0 || name.object?.type !== 'Identifier') return false;
    const rowBinding = lexical.bindingAt(name.object.name, name.object);
    if (!rowBinding || rowBinding.writes.length) return false;
    const isRow = (n, idx) => n?.type === 'MemberExpression' && n.computed && n.property?.value === idx &&
      n.object?.type === 'Identifier' && lexical.bindingAt(n.object.name, n.object) === rowBinding;
    if (!isRow(fields.get('bytes'), 1)) return false;
    const substitute = value => {
      if (isRow(value, 0)) return '{path}';
      if (value?.type === 'MemberExpression' && !value.computed && value.property.name === 'PDF_JS_VERSION' &&
          member(alias(value.object), 'globalThis', 'RapierPdf')) return version;
      return undefined;
    };
    return scalar(fields.get('url'), substitute) === PLUGIN_ORIGIN + 'pdfjs-dist-' + version + '/{path}' &&
      scalar(fields.get('flat'), substitute) === 'pdfjs-dist-' + version + '/{path}' && row.sri === undefined;
  });
  assert.equal(matching.length, 1, failure('packed PDF download or host-directory route differs'));
}

function checkCarried(packed, files, required) {
  const tags = [...packed.html.matchAll(/<script\b[^>]*\bid="rapier-builtin-plugins"[^>]*>([\s\S]*?)<\/script>/g)];
  if (!required && !tags.length) return 0;
  assert.equal(tags.length, 1, failure('portable resource inventory must occur once'));
  const inventory = JSON.parse(tags[0][1]);
  assert(Array.isArray(inventory), failure('portable inventory is not an array'));
  assert.deepEqual(inventory.map(group => group.id).sort(), [...BUILTIN_PLUGIN_IDS].sort(), failure('portable resource groups differ'));
  const elements = inventory.map(group => group.element).sort();
  assert.deepEqual([...packed.groups.keys()].filter(id => id.startsWith('rapier-plugin-')).sort(), elements,
    failure('portable payload groups differ from inventory'));
  let checked = 0;
  for (const group of inventory) {
    const expected = files.filter(file => builtinGroupHas(group.id, file.id));
    assert(expected.length && group.delivery === 'built-in' && group.element === 'rapier-plugin-' + group.id &&
      group.kind === (group.id === 'math' ? 'script' : 'files'), failure('portable resource group differs: ' + group.id));
    assert.deepEqual(group.files?.map(file => file.id), expected.map(file => file.id), failure('portable file set differs: ' + group.id));
    assert.equal(group.bytes, expected.reduce((sum, file) => sum + file.bytes, 0), failure('portable group length differs: ' + group.id));
    const spans = packed.groups.get(group.element);
    assert.equal(spans?.length, expected.length, failure('portable payload file set differs: ' + group.id));
    for (let index = 0; index < expected.length; index++) {
      const file = expected[index], held = group.files[index], span = spans[index];
      const name = basename(file.path || new URL(file.url).pathname);
      assert(held.name === name && held.version === (file.version || file.sri) && held.bytes === file.bytes && held.sri === file.sri &&
        span.name === name && span.bytes.length === file.bytes && createHash('sha384').update(span.bytes).digest('base64') === file.sri,
        failure('portable bytes or pin differ: ' + file.id));
      checked++;
    }
  }
  return checked;
}

function pdfExports(assignments) {
  assert.equal(assignments.length, 1, failure('packed PDF resource module must occur once'));
  const call = assignments[0].right, bindings = new Map();
  let object = call;
  if (call.type !== 'ObjectExpression') {
    assert(call.type === 'CallExpression' && call.arguments.length === 0 &&
      ['ArrowFunctionExpression', 'FunctionExpression'].includes(call.callee.type) &&
      call.callee.body.type === 'BlockStatement', failure('packed PDF resource module is not static data'));
    const returns = [];
    for (const statement of call.callee.body.body) {
      if (statement.type === 'ReturnStatement') { returns.push(statement); continue; }
      assert(statement.type === 'VariableDeclaration' && statement.kind === 'const', failure('packed PDF resource module is not static'));
      for (const entry of statement.declarations) {
        assert(entry.id.type === 'Identifier' && entry.init && !bindings.has(entry.id.name), failure('packed PDF binding is not unique'));
        bindings.set(entry.id.name, entry.init);
      }
    }
    assert(returns.length === 1 && returns[0].argument?.type === 'ObjectExpression', failure('packed PDF exports are not static'));
    object = returns[0].argument;
  }
  const exports = new Map();
  for (const property of object.properties) {
    const key = propertyName(property.key);
    assert(property.type === 'Property' && !property.computed && property.kind === 'init' && !property.method &&
      typeof key === 'string' && !exports.has(key), failure('packed PDF export is ambiguous'));
    exports.set(key, property.value.type === 'Identifier' ? bindings.get(property.value.name) : property.value);
  }
  const root = exports.get('PDF_JS_RESOURCE_ROOT');
  assert(root?.type === 'Literal' && typeof root.value === 'string', failure('packed PDF root is not a literal binding'));
  let manifest = exports.get('PDF_JS_RESOURCE_MANIFEST');
  if (manifest?.type === 'CallExpression' && member(manifest.callee, 'Object', 'freeze') && manifest.arguments.length === 1) manifest = manifest.arguments[0];
  if (manifest?.type === 'CallExpression' && manifest.callee.type === 'MemberExpression' && !manifest.callee.computed &&
      manifest.callee.property.name === 'map' && manifest.arguments.length === 1 && member(manifest.arguments[0], 'Object', 'freeze')) {
    manifest = manifest.callee.object;
  }
  assert(manifest?.type === 'ArrayExpression', failure('packed PDF manifest is not a literal array'));
  const rows = manifest.elements.map(row => {
    assert(row?.type === 'ArrayExpression' && row.elements.length === 2 &&
      row.elements[0]?.type === 'Literal' && typeof row.elements[0].value === 'string' &&
      row.elements[1]?.type === 'Literal' && Number.isSafeInteger(row.elements[1].value), failure('packed PDF manifest row is not literal'));
    return row.elements.map(value => value.value);
  });
  const version = exports.get('PDF_JS_VERSION');
  assert(version?.type === 'Literal' && typeof version.value === 'string', failure('packed PDF version is not a literal binding'));
  return {root: root.value, rows, version: version.value};
}

export async function checkPackedPluginPins(page, files = null, {profile = 'full', manifest = null, root = ROOT} = {}) {
  assert(['full', 'reader', 'portable'].includes(profile), failure('unknown artifact profile: ' + profile));
  files ??= await pluginPackFiles();
  if (!manifest && profile !== 'full') manifest = JSON.parse(await readFile(resolve(root, 'packages/rapier-embed/rapier-plugins.json'), 'utf8'));
  const build = profile === 'portable' ? 'full' : profile;
  const manifestFiles = manifest?.plugins.flatMap(plugin => plugin.files.map(file => ({plugin, file}))) || [];
  const namedBy = (native, {plugin, file}) => plugin.name === pluginName(native) && file.sri === native.sri && file.bytes === native.bytes &&
    (!native.hostFile || file.file === native.hostFile);
  if (manifest) for (const file of files)
    assert.equal(manifestFiles.filter(row => namedBy(file, row)).length, 1, failure('manifest does not uniquely name native resource: ' + file.id));
  const selected = manifest ? manifestFiles.filter(({plugin, file}) => (file.builds || plugin.builds).includes(build)) : null;
  const native = selected ? files.filter(file => selected.some(row => namedBy(file, row))) : files;
  const packed = await packedArtifact(root, resolve(root, page));
  assert.equal(packed.reader, profile === 'reader', failure('packed format differs from requested profile'));
  const fontPin = JSON.parse(await readFile(resolve(root, 'fonts/catalog-pin.json'), 'utf8'));
  assert(/^https:\/\/cdn\.jsdelivr\.net\/gh\/jackskip22\/rapier-plugins@[0-9a-f]{40}\/[^/]+\.json$/.test(fontPin.url) && /^sha384-/.test(fontPin.sri),
    failure('the font catalog pin is not a commit-pinned rapier-plugins route with its SHA-384'));
  const origins = [CDN_ORIGIN, GALLERY_ORIGIN, fontPin.url];
  for (const text of [packed.outside, ...packed.spans.values()]) {
    assert(!/@main\b/.test(text), failure('a route names the main branch'));
    assert(!/https:\/\/cdn\.jsdelivr\.net\/gh\/jackskip22\/rapier@/.test(text), failure('a route names the public repository, whose tree jsDelivr refuses (rapier@): name rapier-plugins@'));
    for (const [route] of text.matchAll(/https:\/\/cdn\.jsdelivr\.net\/gh\/[^'"`\s]*/g)) {
      assert(origins.some(origin => route.startsWith(origin)), failure('a route does not name this release\'s tag: ' + route));
      for (const [origin, gallery] of [[CDN_ORIGIN, false], [GALLERY_ORIGIN, true]]) if (route.startsWith(origin) && route.length > origin.length)
        assert(GALLERY_PATHS.some(prefix => route.slice(origin.length).startsWith(prefix)) === gallery, failure('a route names the wrong CDN tag for its folder: ' + route));
    }
  }
  const direct = native.filter(file => !file.id.startsWith('rapier-pdf-'));
  const wanted = files.filter(file => !file.id.startsWith('rapier-pdf-')).map(file =>
    ({file, identity: identity(file), required: native.includes(file)}));
  if (packed.reader) for (const item of wanted) item.identity[0] = 'reader.js';
  const built = selected?.filter(row => !files.some(file => namedBy(file, row))) || [];
  assert(packed.reader || !built.length, failure('manifest names an unknown editor resource'));
  for (const {plugin, file} of built) wanted.push({file: {...file, id: plugin.name, url: file.url}, identity: ['reader.js', 'key', plugin.name], built: true, required: true});
  const owners = new Set(wanted.filter(item => item.required || packed.spans.has(item.identity[0])).map(item => item.identity[0]));
  if (!packed.reader) { owners.add('rapier-shared.js'); owners.add('rapier-editor.js'); }
  if (packed.spans.has('rapier-part-drawing.js')) owners.add('rapier-part-drawing.js');
  if (packed.spans.has('rapier-part-presets.js')) owners.add('rapier-part-presets.js');
  if (packed.spans.has('rapier-part-ocr-shared.js')) owners.add('rapier-part-ocr-shared.js');
  if (packed.spans.has('rapier-part-partshared-shared.js')) owners.add('rapier-part-partshared-shared.js');
  if (packed.spans.has('rapier-part-largephoto-shared.js')) owners.add('rapier-part-largephoto-shared.js');
  if (packed.spans.has('rapier-part-ocr.js')) owners.add('rapier-part-ocr.js');
  if (packed.spans.has('rapier-part-pdf-shared.js')) owners.add('rapier-part-pdf-shared.js');
  if (packed.spans.has('rapier-part-pdf.js')) owners.add('rapier-part-pdf.js');
  const inspections = new Map(), pdfModules = [];
  for (const name of owners) {
    const source = packed.spans.get(name);
    assert(source, failure('packed descriptor owner is absent: ' + name));
    const inspected = inspect(source);
    for (const node of inspected.lexical.nodes) {
      if ((name === 'rapier-part-pdf-shared.js' || name === 'rapier-shared.js') && node.type === 'AssignmentExpression' && node.operator === '=' &&
          node.left.type === 'MemberExpression' && node.left.computed && node.left.object.type === 'Identifier' &&
          node.left.object.name === 'modules' && node.left.property.type === 'Literal' &&
          node.left.property.value === 'interchange/pdf-resources.mjs') pdfModules.push(node);
    }
    inspections.set(name, inspected);
  }
  const presetInspection = !packed.reader && inspections.get('rapier-part-presets-shared.js');
  const {catalogues, records: catalogueRecords} = presetInspection ? presetPinCatalogues(presetInspection) :
    {catalogues: new Map(), records: new Set()};
  const admitted = new Set();
  for (const {file, identity: [owner, key, value], built, required} of wanted) {
    const inspection = inspections.get(owner);
    const candidates = owner === 'rapier-part-presets-shared.js' ? catalogues.get(pluginName(file)) : inspection?.objects;
    let matching = candidates?.filter(({row}) => row[key] === value) || [];
    if (!required && !matching.length) continue;
    if (built) {
      assert(matching.length === 1 && matching[0].valid && matching[0].row.version === manifest.release,
        failure('packed resource owner differs: ' + file.id));
      const properties = matching[0].node.properties.filter(property => propertyName(property.key) === 'files');
      const property = properties[0], entries = property?.value;
      assert(properties.length === 1 && !property.computed && property.kind === 'init' && !property.method &&
        entries?.type === 'ArrayExpression' && entries.elements.length === 1 && entries.elements[0]?.type === 'ObjectExpression',
        failure('packed resource file set differs: ' + file.id));
      matching = inspection.objects.filter(candidate => candidate.node === entries.elements[0]);
      assert(matching[0]?.row.name === file.file, failure('packed resource name differs: ' + file.id));
      assert(!matching[0].fields.has('flat'), failure('packed resource host filename differs: ' + file.id));
    }
    const zipped = owner === 'rapier-part-presets-shared.js';
    assert(matching.length === 1 && matching[0].valid && matching[0].row[zipped ? 'zbytes' : 'bytes'] === file.bytes &&
      matching[0].row[zipped ? 'zsha384' : key === 'id' ? 'sha384' : 'sri'] === file.sri, failure('packed resource pin differs: ' + file.id));
    const row = matching[0].row;
    if (file.version) assert.equal(row.version, file.version, failure('packed resource version differs: ' + file.id));
    if (file.url && key !== 'id')
      assert.equal(row[built ? 'url' : key === 'key' ? 'cdn' : 'url'], file.url, failure('packed resource URL differs: ' + file.id));
    if (built || file.file || file.path && file.id === 'rapier-math')
      assert.equal(row.file, file.file || basename(file.path), failure('packed resource filename differs: ' + file.id));
    if ((file.id.startsWith('rapier-ocr-') || file.id.startsWith('rapier-heic-')) && file.hostFile)
      assert.equal(row.flat, file.hostFile, failure('packed resource host filename differs: ' + file.id));
    admitted.add(matching[0]);
  }
  const pins = JSON.parse(await readFile(resolve(root, 'interchange/pdf-pins.json'), 'utf8'));
  const pdfRoot = createHash('sha384').update(pdfResourceRootText(pins.files)).digest('base64');
  assert.equal(pdfRoot, PDF_JS_RESOURCE_ROOT, failure('canonical PDF set differs from loader root'));
  if (!packed.reader) {
    const pdf = pdfExports(pdfModules);
    assert.equal(pdf.root, pdfRoot, failure('packed PDF complete-set root differs'));
    assert.equal(pdf.version, pins.version, failure('packed PDF version differs'));
    assert.deepEqual(pdf.rows, pins.files.map(([path, bytes]) => [path, bytes]), failure('packed PDF filenames/lengths differ'));
    checkLetterRoutes(inspections.get('rapier-part-drawing.js') || inspections.get('rapier-editor.js'), native, admitted);
    checkPdfRoute(inspections.get('rapier-part-pdf.js') || inspections.get('rapier-editor.js'), pins.version);
    checkPresetRoutes(inspections.get('rapier-part-presets.js'), native, admitted);
  }
  assert.equal(native.filter(file => file.id.startsWith('rapier-pdf-')).length, pins.files.length,
    failure('canonical PDF file count differs'));
  for (const [owner, inspection] of inspections) for (const candidate of inspection.objects) {
    if (!resourceShaped(candidate) && !catalogueRecords.has(candidate)) continue;
    const name = candidate.row.key || candidate.row.name || candidate.row.id || '(ambiguous)';
    assert(admitted.has(candidate), failure('unowned or ambiguous packed resource descriptor in ' + owner + ': ' + name));
  }
  const carriedFiles = checkCarried(packed, files, profile === 'portable');
  return {artifact: packed.identity, directPins: direct.length, pdfFiles: pins.files.length, ...(built.length ? {builtPins: built.length} : {}), ...(carriedFiles ? {carriedFiles} : {})};
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) throw new Error('usage: node tools/check-packed-plugin-pins.mjs staged-rapier.html');
  console.log(JSON.stringify(await checkPackedPluginPins(process.argv[2])));
}

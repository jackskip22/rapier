// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {convertOnDoor} from '../mcp/convert-door.mjs';
import * as converter from '../jxl/convert.mjs';

const source = readFileSync(new URL('../agent/apps.js', import.meta.url), 'utf8');
const viewSource = readFileSync(new URL('../jxl/view.js', import.meta.url), 'utf8');
const defaults = {quality: 90, effort: 7, maxBytes: 0, side: 0, location: true};
const section = (from, to) => {
  const start = source.indexOf(from), end = source.indexOf(to, start);
  assert.ok(start >= 0 && end > start, 'the production converter adapter is present');
  return source.slice(start, end);
};
const saving = section('  async function saveFile(', '\n  // A host file by its id');
const conversion = section('  const CHAT_PICTURE_BYTES =', '\n  // Remove exactly the draft');
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return {promise, resolve, reject}; };
const turn = () => new Promise(resolve => setImmediate(resolve));

function harness(options = {}) {
  const reports = [], widgets = [], notices = [], added = [], downloads = [], uploads = [];
  let settled, opened = false;
  const window = {openai: {
    widgetState: {},
    setWidgetState: async value => { window.openai.widgetState = value; widgets.push(value); },
    ...(options.upload ? {uploadFile: async (file, settings) => { uploads.push({file, settings}); return options.upload(file, settings); }} : {})
  }};
  const view = options.view || {
    open: () => { opened = options.opens !== false; }, configure() {},
    get state() { return {open: opened, settings: {...defaults}, revision: 0}; },
    settled: callback => { settled = callback; }, changed() {},
    add: files => { added.push(...files); }, has: file => added.includes(file), say() {}
  };
  const env = {window, host: {notify: (...args) => notices.push(args)},
    capabilities: options.download === undefined ? {downloadFile: {}} : options.download ? {downloadFile: {}} : {},
    request: async (method, params) => {
      reports.push({method, ...structuredClone(params)});
      return options.report ? options.report(method, params) : {};
    },
    exportFile: async (blob, filename) => { downloads.push({blob, filename}); return options.export ? options.export(blob, filename) : true; },
    hostDownload: async (...args) => { if (options.view) await turn(); return options.read ? options.read(...args) : [new Uint8Array([1, 2, 3])]; },
    _rapierPartAvailable: () => options.available !== false,
    _rapierPartReady: options.ready || (async () => true), _rapierJxlPart: view};
  const api = new Function('env', `
    const {window, host, capabilities, request, exportFile, hostDownload, _rapierPartAvailable, _rapierPartReady, _rapierJxlPart} = env;
    const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
    const canUpload = () => typeof window.openai?.uploadFile === 'function';
    let closed = false, initialized = true, modelAvailable = true, pairedId = null;
    ${saving}\n${conversion}
    return {openConverter, saveFile};
  `)(env);
  return {api, reports, widgets, notices, added, downloads, uploads,
    settle: (rows, detail = {settings: {...defaults}, canceled: false, revision: 0}) => settled(rows, detail),
    receipt: () => reports.at(-1)?.structuredContent?.converter};
}


function liveView({stored = {}} = {}) {
  class Node extends EventTarget {
    closest() { return null; }
    constructor(tag) { super(); this.tag = tag; this.children = []; this.dataset = {}; this.attributes = new Map(); this.className = ''; this.style = {setProperty() {}};
      this.classList = {add: name => this.classList.toggle(name, true), remove: name => this.classList.toggle(name, false),
        toggle: (name, force) => { const names = new Set(this.className.split(/\s+/).filter(Boolean)), on = force ?? !names.has(name); if (on) names.add(name); else names.delete(name); this.className = [...names].join(' '); return on; }}; }
    set textContent(value) { this.text = String(value); this.children = []; }
    get textContent() { return this.text || this.children.map(node => node.textContent).join(''); }
    get firstElementChild() { return this.children[0]; }
    append(...nodes) { for (const node of nodes) { if (node.tag === '#fragment') { this.append(...node.children); continue; } node.remove(); node.parentElement = this; this.children.push(node); } }
    remove() { if (this.parentElement) { this.parentElement.children.splice(this.parentElement.children.indexOf(this), 1); this.parentElement = null; } }
    setAttribute(key, value) { this.attributes.set(key, String(value)); }
    getAttribute(key) { return this.attributes.get(key) ?? null; }
    hasAttribute(key) { return this.attributes.has(key); }
    removeAttribute(key) { this.attributes.delete(key); }
    toggleAttribute(key, value = !this.hasAttribute(key)) { if (value) this.setAttribute(key, ''); else this.removeAttribute(key); }
    matches(selector) { return selector.startsWith('.') ? this.className.split(/\s+/).includes(selector.slice(1)) : selector === this.tag; }
    querySelectorAll(selector) { return this.children.flatMap(node => [...(node.matches(selector) ? [node] : []), ...node.querySelectorAll(selector)]); }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    contains(node) { return node === this || this.children.some(child => child.contains(node)); }
    focus() {}
    click() { this.dispatchEvent(new Event('click')); }
  }
  const body = new Node('body'), document = {body, documentElement: new Node('html'), activeElement: null,
    createElement: tag => new Node(tag), createElementNS: (_namespace, tag) => new Node(tag), createDocumentFragment: () => new Node('#fragment'),
    createTextNode: value => { const node = new Node('#text'); node.textContent = value; return node; },
    getElementById: () => null, querySelector: selector => body.querySelector(selector), querySelectorAll: selector => body.querySelectorAll(selector)};
  const calls = [], settled = [], changed = [], delayed = [], preferences = {...stored};
  const env = {document, Node, Element: Node, window: {}, _rapierJxlDoor: {born: false},
    IntersectionObserver: class { observe() {} disconnect() {} },
    _rapierJxlEncoderPresent: () => true, _rapierSwitchSlide() {}, _rapierProgressOpen: () => ({set() {}, now() {}, end() {}}), _rapierPartAvailable: () => false, _rapierToolAlso: () => new Node('aside'),
    _rapierJxlMakerPart: {tabs: (body, nodes) => body.append(...nodes), bind: () => ({unbind() {}})},
    RapierPreferences: {read: key => preferences[key], write: (key, value) => { preferences[key] = value; }},
    RapierJxlConvert: {...converter, pickLabel: node => node, liftToLabel() {},
      createPicture: () => ({source() {}, finish() {}, stop() {}, close() {}}),
      convert: (file, options) => { const work = deferred(); calls.push({file, options, ...work});
        options.signal.addEventListener('abort', () => work.reject(options.signal.reason), {once: true}); return work.promise; }}
  };
  const api = new Function('env', `
    const globalThis = env;
    const {document, Node, Element, window, IntersectionObserver, _rapierJxlDoor, _rapierJxlEncoderPresent, _rapierSwitchSlide, _rapierProgressOpen,
      _rapierPartAvailable, _rapierToolAlso, _rapierJxlMakerPart, RapierPreferences} = env;
    let _rapierJxlPart;
    ${viewSource}
    return _rapierJxlPart;
  `)(env);
  const result = {calls, settled, changed, delaySettled: false,
    api: {open: api.open, close: api.close, configure: api.configure, add: api.add, has: api.has, say: api.say,
      get state() { return api.state; },
      settled: callback => api.settled((rows, detail) => { settled.push({rows, detail}); const publish = () => callback(rows, detail);
        if (result.delaySettled) delayed.push(publish); else publish(); }),
      ...(api.changed ? {changed: callback => api.changed((settings, detail) => { changed.push({settings, detail}); callback(settings, detail); })} : {})},
    release: () => { result.delaySettled = false; for (const publish of delayed.splice(0)) publish(); },
    cancel: () => body.querySelector('.rapier-jxl-view__summary').children[1].click(),
    remove: (index = 0) => body.querySelectorAll('.rapier-jxl-view__row')[index].querySelector('.navigator-close').click(),
    finish: (index, count) => { const call = calls[index], blob = new Blob([new Uint8Array(count)], {type: 'image/jxl'});
      call.result = {blob, before: call.file.size, size: blob.size, mode: 'high'}; call.resolve(call.result); return blob; }};
  return result;
}

const output = new Blob([new Uint8Array([0xff, 0x0a, 1])], {type: 'image/jxl'});
const row = {name: 'photo.png', state: 'done', before: 101, size: output.size};

test('the Door receipt is a handoff, with no claim that a picture was encoded or saved', () => {
  const {reply} = convertOnDoor({files: [{file_id: 'photo', file_name: 'photo.png', download_url: 'https://private.example/secret'}]});
  assert.deepEqual(reply.receipt, {stage: 'handed_off'});
  assert.equal(reply.converted, undefined);
  assert.equal(reply.saved, undefined);
  assert.doesNotMatch(JSON.stringify(reply), /private\.example|secret/);
});

test('an opened converter has a rendered receipt before any conversion', async () => {
  const h = harness();
  await h.api.openConverter({files: []}); await turn();
  assert.equal(h.receipt()?.stage, 'rendered');
  assert.deepEqual(h.receipt().files, []);
  assert.deepEqual(h.receipt().save, {status: 'not_requested'});
});

test('an absent converter never reports a rendered or encoded result', async () => {
  const h = harness({available: false});
  await h.api.openConverter({files: []}); await turn();
  assert.equal(h.receipt()?.stage, 'handed_off');
  assert.equal(h.receipt().reason, 'converter_unavailable');
});

test('a late chat-file refusal keeps an earlier encoded receipt', async () => {
  const late = deferred();
  const h = harness({read: async id => id === 'late' ? late.promise : [new Uint8Array([1])]});
  const opening = h.api.openConverter({files: [{file_id: 'photo', name: 'photo.png'}, {file_id: 'late', name: 'late.png'}]});
  await turn();
  const added = h.added.length;
  h.settle([{...row, file: h.added[0]}]); await turn();
  const encoded = h.receipt()?.stage;
  late.reject(new Error('FILE_UNAVAILABLE')); await opening; await turn();
  assert.equal(added, 1);
  assert.equal(encoded, 'encoded');
  assert.equal(h.receipt().stage, 'encoded');
  assert.deepEqual(h.receipt().files, [{name: 'photo.png', status: 'encoded', before: 101, bytes: output.size}]);
  assert.equal(h.receipt().unread.length, 1);
  assert.equal(h.receipt().save.status, 'not_requested');
});

test('a failed encode is a file refusal, not an encoded result', async () => {
  const h = harness();
  await h.api.openConverter({files: []});
  h.settle([{name: 'broken.png', state: 'failed', say: 'Bad picture'}]); await turn();
  assert.equal(h.receipt()?.stage, 'rendered');
  assert.deepEqual(h.receipt().files, [{name: 'broken.png', status: 'failed'}]);
  assert.equal(h.receipt().save.status, 'not_requested');
});

test('a download acknowledgment reports dispatch without inventing a disk-save acknowledgment', async () => {
  const h = harness();
  await h.api.openConverter({files: []}); h.settle([row]); await turn();
  assert.equal(await h.api.saveFile(output, 'photo.jxl'), true); await turn();
  assert.equal(h.downloads.length, 1);
  assert.equal(h.receipt()?.stage, 'encoded');
  assert.deepEqual(h.receipt().save, {artifact: 1, operation: 1, stage: 'made', current_results: 'unverified', status: 'dispatched', destination: 'download', name: 'photo.jxl', bytes: 3, mimeType: 'image/jxl'});
});

test('a host-created file gives a confirmed save receipt only after its upload is acknowledged', async () => {
  const wait = deferred(), h = harness({download: false, upload: () => wait.promise});
  await h.api.openConverter({files: []}); h.settle([row]); await turn();
  const saving = h.api.saveFile(output, 'photo.jxl'); await turn();
  assert.equal(h.receipt()?.save.stage, 'made');
  wait.resolve({fileId: 'created-file'});
  assert.equal(await saving, true); await turn();
  assert.equal(h.receipt().stage, 'encoded');
  assert.deepEqual(h.receipt().save, {artifact: 1, operation: 1, stage: 'saved', current_results: 'unverified', status: 'confirmed', destination: 'chatgpt_file', name: 'photo.jxl', bytes: 3, mimeType: 'image/jxl'});
  assert.equal(h.uploads[0].settings.library, true);
});

test('in ChatGPT, Download saves to ChatGPT Files and says so, even where the host also advertises a download', async () => {
  const h = harness({download: true, upload: async () => ({fileId: 'created-file'})});
  await h.api.openConverter({files: []}); h.settle([row]); await turn();
  assert.equal(await h.api.saveFile(output, 'photo.jxl'), true); await turn();
  assert.equal(h.downloads.length, 0, 'no download request ChatGPT may drop');
  assert.equal(h.uploads.length, 1);
  assert.equal(h.receipt().save.destination, 'chatgpt_file');
  assert.equal(h.receipt().save.status, 'confirmed');
  assert.deepEqual(h.notices.at(-1), ['Saved photo.jxl to ChatGPT Files.', 'info'], 'the person sees where it went');
});

test('missing upload acknowledgment and a thrown download stay unconfirmed, with no automatic retry', async () => {
  for (const options of [{download: false, upload: async () => ({})}, {export: async () => { throw new Error('TIMEOUT'); }}]) {
    const h = harness(options);
    await h.api.openConverter({files: []}); h.settle([row]); await turn();
    assert.equal(await h.api.saveFile(output, 'photo.jxl'), false); await turn();
    assert.equal(h.receipt()?.stage, 'encoded');
    assert.equal(h.receipt().save.status, 'unconfirmed');
    assert.equal(h.downloads.length + h.uploads.length, 1);
  }
});

test('a host with no save route or a refused download reports refusal without claiming a save', async () => {
  for (const options of [{download: false}, {export: async () => false}]) {
    const h = harness(options);
    await h.api.openConverter({files: []}); h.settle([row]); await turn();
    assert.equal(await h.api.saveFile(output, 'photo.jxl'), false); await turn();
    assert.equal(h.receipt()?.stage, 'encoded');
    assert.equal(h.receipt().save.status, 'refused');
  }
});

test('a delayed context acknowledgment cannot overwrite a newer converter receipt', async () => {
  const first = deferred(); let count = 0;
  const h = harness({report: () => ++count === 1 ? first.promise : {}});
  await h.api.openConverter({files: []}); await turn();
  h.settle([row]);
  await h.api.saveFile(output, 'photo.jxl'); await turn();
  const inFlight = h.reports.length;
  first.resolve({}); await turn(); await turn();
  assert.equal(inFlight, 1, 'one context write at a time');
  assert.equal(h.receipt()?.stage, 'encoded');
  assert.equal(h.receipt().save.status, 'dispatched');
});

test('a late module load from an older call cannot replace the current call receipt', async () => {
  const first = deferred(); let count = 0;
  const h = harness({ready: () => ++count === 1 ? first.promise : true});
  const old = h.api.openConverter({files: [{file_id: 'old', name: 'old.png'}]});
  await h.api.openConverter({files: []}); first.resolve(true); await old; await turn();
  assert.equal(h.added.length, 0);
  assert.equal(h.receipt()?.stage, 'rendered');
});

test('a late upload from an older call cannot mark the new call saved', async () => {
  const wait = deferred(), h = harness({download: false, upload: () => wait.promise});
  await h.api.openConverter({files: []}); h.settle([row]); await turn();
  const saving = h.api.saveFile(output, 'old.jxl');
  await h.api.openConverter({files: []});
  wait.resolve({fileId: 'old-file'}); assert.equal(await saving, true); await turn();
  assert.equal(h.receipt().stage, 'rendered');
  assert.equal(h.receipt().operation, 2);
  assert.equal(h.receipt().save.operation, 1);
  assert.equal(h.receipt().save.stage, 'saved');
  assert.equal(h.receipt().save.current_results, 'unverified');
  assert.deepEqual(h.receipt().files, []);
  assert.equal(h.receipt().earlierFiles[0].status, 'encoded');
});

test('a late upload cannot mark a newly encoded result saved, even when its name and size match', async () => {
  const wait = deferred(), h = harness({download: false, upload: () => wait.promise});
  await h.api.openConverter({files: []}); h.settle([row]); await turn();
  const saving = h.api.saveFile(output, 'photo.jxl');
  h.settle([{...row}]);
  wait.resolve({fileId: 'older-output'}); assert.equal(await saving, true); await turn();
  assert.equal(h.receipt().stage, 'encoded');
  assert.equal(h.receipt().save.stage, 'saved');
  assert.equal(h.receipt().save.current_results, 'unverified');
});

test('a late earlier save response cannot overwrite the newer save receipt', async () => {
  const first = deferred(), second = deferred(); let count = 0;
  const h = harness({download: false, upload: () => ++count === 1 ? first.promise : second.promise});
  await h.api.openConverter({files: []}); h.settle([row]); await turn();
  const oldSave = h.api.saveFile(output, 'first.jxl'), newSave = h.api.saveFile(output, 'second.jxl');
  second.resolve({fileId: 'new-output'}); assert.equal(await newSave, true);
  first.resolve({}); assert.equal(await oldSave, false); await turn();
  assert.equal(h.receipt().stage, 'encoded');
  assert.equal(h.receipt().save.name, 'second.jxl');
  assert.equal(h.receipt().save.status, 'confirmed');
});

test('a row saved before aggregate completion retains its acknowledged artifact, whichever finishes first', async () => {
  for (const ackFirst of [true, false]) {
    const wait = deferred(), h = harness({download: false, upload: () => wait.promise});
    await h.api.openConverter({files: []});
    const saving = h.api.saveFile(output, 'photo.jxl');
    if (ackFirst) { wait.resolve({fileId: 'saved-a'}); await saving; }
    h.settle([row, {...row, name: 'second.png', size: 4}]);
    if (!ackFirst) { wait.resolve({fileId: 'saved-a'}); await saving; }
    await turn();
    assert.equal(h.receipt().stage, 'encoded');
    assert.equal(h.receipt().save.status, 'confirmed');
    assert.equal(h.receipt().save.stage, 'saved');
    assert.equal(h.receipt().save.name, 'photo.jxl');
    assert.equal(h.receipt().save.bytes, output.size);
    assert.equal(h.receipt().save.current_results, 'unverified');
    assert.equal(h.uploads.length, 1);
  }
});

test('a repeated file call retains earlier encoding evidence without claiming the new settings were encoded', async () => {
  let reads = 0;
  const h = harness({read: async () => { reads++; return [new Uint8Array([1])]; }});
  const input = {files: [{file_id: 'photo', name: 'photo.png'}]};
  await h.api.openConverter(input);
  h.settle([{...row, file: h.added[0]}]); await turn();
  await h.api.saveFile(output, 'photo.jxl');
  await h.api.openConverter({...input, quality: 'lossless'}); await turn();
  assert.equal(reads, 1);
  assert.equal(h.added.length, 1);
  assert.equal(h.receipt().stage, 'rendered');
  assert.deepEqual(h.receipt().files, []);
  assert.deepEqual(h.receipt().earlierFiles, [{name: 'photo.png', status: 'encoded', before: 101, bytes: output.size}]);
  assert.equal(h.receipt().save.status, 'dispatched');
  assert.equal(h.receipt().save.operation, 1);
  assert.equal(h.receipt().save.current_results, 'unverified');
});

test('an old failed read cannot delete a newer call\'s already added file', async () => {
  const old = deferred(); let reads = 0;
  const h = harness({read: () => ++reads === 1 ? old.promise : [new Uint8Array([1])]});
  const input = {files: [{file_id: 'photo', name: 'photo.png'}]};
  const first = h.api.openConverter(input); await turn();
  await h.api.openConverter(input);
  old.reject(new Error('FILE_UNAVAILABLE')); await first;
  await h.api.openConverter(input);
  assert.equal(reads, 2);
  assert.equal(h.added.length, 1);
});


const photoCall = {files: [{file_id: 'photo', name: 'photo.png'}], quality: 'lossless', effort: 1};
const lossless = {...defaults, quality: 100, effort: 1};

test('real settled batch, settings change and Cancel replace the next context without losing a confirmed save', async () => {
  const real = liveView(); let held = null;
  const h = harness({view: real.api, download: false, upload: async () => ({fileId: 'saved-photo'}), report: () => held?.promise || {}});
  await h.api.openConverter(photoCall); await turn();
  const file = real.finish(0, 11); await turn();
  await h.api.saveFile(file, 'photo.jxl'); await turn();
  const prior = h.receipt(), saved = structuredClone(prior.save);
  held = deferred();
  real.api.configure({quality: 95, effort: 2});
  const inFlight = h.receipt();
  real.cancel(); await turn();
  held.resolve({}); held = null; await turn(); await turn();
  const canceled = h.receipt();
  assert.equal(inFlight.stage, 'rendered', 'changed settings retire the earlier encoded claim before remake');
  assert.deepEqual(inFlight.files, []);
  assert.equal(inFlight.earlierFiles[0].bytes, 11);
  assert.deepEqual(prior.settings, lossless);
  assert.equal(canceled.reason, 'canceled');
  assert.equal(canceled.stage, 'rendered');
  assert.deepEqual(canceled.settings, {...lossless, quality: 95, effort: 2});
  assert.deepEqual(canceled.files, [{name: 'photo.png', status: 'stopped'}]);
  assert.deepEqual(canceled.save, saved);
  assert.deepEqual(h.widgets.at(-1).modelContent.converter, canceled);
  assert.equal(real.settled.at(-1).detail.canceled, true);
  assert.equal(real.calls[1].options.signal.aborted, true);
  assert.equal(h.uploads.length, 1);
});

test('a second same-name call gets effective new settings and only its completed result', async () => {
  const real = liveView(); let reads = 0;
  const h = harness({view: real.api, read: async () => { reads++; return [new Uint8Array(101)]; }});
  await h.api.openConverter(photoCall); await turn(); real.finish(0, 11); await turn();
  const before = h.receipt();
  await h.api.openConverter({...photoCall, quality: 'veryhigh', effort: 2, max_bytes: 250000, longer_side: 640, remove_location: true});
  await turn(); const changing = h.receipt();
  real.finish(1, 7); await turn(); const done = h.receipt();
  assert.deepEqual(changing.settings, {quality: 95, effort: 2, maxBytes: 250000, side: 640, location: false});
  assert.equal(changing.stage, 'rendered'); assert.deepEqual(changing.files, []);
  assert.equal(changing.earlierFiles[0].bytes, 11);
  assert.equal(done.operation, before.operation + 1);
  assert.deepEqual(done.settings, changing.settings);
  assert.deepEqual(done.files, [{name: 'photo.png', status: 'encoded', before: 101, bytes: 7}]);
  assert.equal(reads, 1, 'the actual queue deduplicates the file identity without reusing a settings receipt');
  assert.equal(real.calls.length, 2);
});

test('effective view settings survive an unchanged call and report actual clamped choices', async () => {
  const real = liveView({stored: {jxlQuality: 83, jxlSizeLimit: 250000, jxlLongerSide: 1280, jxlRemoveLocation: true}}), h = harness({view: real.api});
  await h.api.openConverter({}); await turn(); const first = h.receipt();
  await h.api.openConverter({}); await turn(); const unchanged = h.receipt();
  await h.api.openConverter({quality: 1000, effort: -10, max_bytes: 17, longer_side: 63, remove_location: false}); await turn();
  assert.deepEqual(first.settings, {quality: 83, effort: 7, maxBytes: 250000, side: 1280, location: false});
  assert.deepEqual(unchanged.settings, first.settings);
  assert.deepEqual(h.receipt().settings, {quality: 100, effort: 1, maxBytes: 0, side: 0, location: true});
  assert.equal(real.calls.length, 0);
});

test('a change during an encode settles only the bytes belonging to the new effective tuple', async () => {
  const real = liveView(), h = harness({view: real.api});
  await h.api.openConverter(photoCall); await turn();
  real.api.configure({quality: 95, effort: 2});
  real.finish(0, 11); await turn(); const pending = h.receipt();
  assert.equal(real.calls.length, 2, 'the real lane remakes the row after its old-key result arrives');
  real.finish(1, 6); await turn();
  assert.equal(pending.stage, 'rendered'); assert.deepEqual(pending.files, []);
  assert.deepEqual(h.receipt().settings, {...lossless, quality: 95, effort: 2});
  assert.equal(h.receipt().files[0].bytes, 6);
  assert.equal(real.settled.at(-1).detail.canceled, false);
});

test('settings changed before the aborted finally cannot inherit old encoded bytes or erase earlier rows', async () => {
  const real = liveView(), h = harness({view: real.api});
  await h.api.openConverter(photoCall); await turn(); real.finish(0, 11); await turn();
  real.api.configure({quality: 95});
  real.cancel();
  real.api.configure({quality: 88, effort: 3});
  const changing = h.receipt();
  await turn(); const ended = h.receipt();
  assert.equal(changing.stage, 'rendered'); assert.equal(changing.earlierFiles[0].bytes, 11);
  assert.deepEqual(ended.settings, {...lossless, quality: 88, effort: 3});
  assert.equal(ended.reason, 'canceled'); assert.equal(ended.stage, 'rendered');
  assert.deepEqual(ended.files, [{name: 'photo.png', status: 'stopped'}]);
  assert.equal(real.calls[1].options.quality, 95, 'the interrupted work itself belonged to the previous tuple');
});

test('a canceled mixed batch keeps current-key completed bytes beside stopped rows', async () => {
  const real = liveView(), h = harness({view: real.api});
  await h.api.openConverter({...photoCall, files: [...photoCall.files, {file_id: 'second', name: 'second.png'}]}); await turn();
  real.finish(0, 11); await turn(); real.finish(1, 12); await turn();
  real.api.configure({quality: 95});
  real.finish(2, 7); await turn(); real.cancel(); await turn();
  assert.equal(h.receipt().reason, 'canceled');
  assert.deepEqual(h.receipt().settings, {...lossless, quality: 95});
  assert.equal(h.receipt().stage, 'encoded');
  assert.deepEqual(h.receipt().files.map(({name, status, bytes}) => ({name, status, bytes})),
    [{name: 'photo.png', status: 'encoded', bytes: 7}, {name: 'second.png', status: 'stopped', bytes: undefined}]);
  real.api.configure({quality: 100}); await turn();
  assert.equal(h.receipt().reason, undefined, 'another change clears the previous cancellation');
  assert.deepEqual(h.receipt().settings, lossless);
  assert.deepEqual(h.receipt().files.map(file => file.bytes), [11, 12], 'the current-key cached outputs are valid evidence');
});

test('a delayed real settled hook cannot restore a previous settings receipt after changed', async () => {
  const real = liveView(), h = harness({view: real.api});
  await h.api.openConverter(photoCall); await turn();
  real.delaySettled = true; real.finish(0, 11); await turn();
  const old = real.settled.at(-1);
  real.api.configure({quality: 95});
  real.release(); await turn(); const pending = h.receipt();
  real.finish(1, 6); await turn();
  assert.equal(pending.stage, 'rendered'); assert.deepEqual(pending.files, []);
  assert.deepEqual(old.detail.settings, lossless, 'the old view snapshot stays detached from later controls');
  assert.deepEqual(h.receipt().settings, {...lossless, quality: 95});
  assert.equal(h.receipt().files[0].bytes, 6);
});

test('a retired view cancellation cannot report after a manual reopen in the same Apps call', async () => {
  const real = liveView(), h = harness({view: real.api});
  await h.api.openConverter(photoCall); await turn();
  real.finish(0, 11); await turn();
  real.api.configure({quality: 95}); await turn();
  real.api.close(); const ended = structuredClone(h.receipt()), count = h.reports.length;
  real.api.open(); await turn();
  assert.equal(real.calls[1].options.signal.aborted, true);
  assert.equal(ended.stage, 'closed');
  assert.equal(ended.reason, 'converter_closed');
  assert.deepEqual(ended.files, []);
  assert.equal(ended.earlierFiles[0].bytes, 11);
  assert.equal(h.reports.length, count, 'the retired view does not publish into the manually reopened view');
  assert.deepEqual(h.receipt(), ended);
  assert.equal(real.settled.filter(row => row.detail?.canceled === true).length, 0);
});

test('removing one of two finished rows keeps the survivor current and preserves the confirmed save', async () => {
  const real = liveView(), h = harness({view: real.api, download: false, upload: async () => ({fileId: 'saved-first'})});
  await h.api.openConverter({...photoCall, files: [...photoCall.files, {file_id: 'second', name: 'second.png'}]});
  await turn();
  const first = real.finish(0, 11); await turn();
  real.finish(1, 12); await turn();
  assert.equal(await h.api.saveFile(first, 'photo.jxl'), true); await turn();
  const before = structuredClone(h.receipt());
  assert.deepEqual(before.files.map(file => [file.name, file.bytes]), [['photo.png', 11], ['second.png', 12]]);
  assert.equal(before.save.status, 'confirmed');
  real.remove(0); await turn();
  const after = h.receipt();
  assert.deepEqual(after.files, [before.files[1]]);
  assert.equal(after.stage, 'encoded');
  assert.deepEqual(after.settings, before.settings);
  assert.deepEqual(after.save, before.save);
  assert.deepEqual(h.widgets.at(-1).modelContent.converter, after);
  assert.equal(real.calls.length, 2);
  assert.equal(h.uploads.length, 1);
});

test('a delayed two-row snapshot cannot restore a removed row after the survivor is published', async () => {
  const real = liveView(), h = harness({view: real.api});
  await h.api.openConverter({...photoCall, files: [...photoCall.files, {file_id: 'second', name: 'second.png'}]});
  await turn();
  real.delaySettled = true;
  real.finish(0, 11); await turn();
  real.finish(1, 12); await turn();
  const previous = real.settled.at(-1);
  assert.equal(previous.rows.length, 2);
  real.delaySettled = false;
  real.remove(1); await turn();
  const current = structuredClone(h.receipt());
  assert.deepEqual(current.files, [{name: 'photo.png', status: 'encoded', before: 3, bytes: 11}]);
  assert.ok(real.api.state.revision > previous.detail.revision);
  const count = h.reports.length;
  real.release(); await turn();
  assert.deepEqual(h.receipt(), current);
  assert.deepEqual(h.widgets.at(-1).modelContent.converter, current);
  assert.equal(h.reports.length, count);
  assert.equal(real.calls.length, 2);
});

test('removing the last settled row retires its receipt and preserves its confirmed save', async () => {
  const real = liveView(), h = harness({view: real.api, download: false, upload: async () => ({fileId: 'saved-photo'})});
  await h.api.openConverter(photoCall); await turn();
  const file = real.finish(0, 11); await turn();
  await h.api.saveFile(file, 'photo.jxl'); await turn();
  const before = structuredClone(h.receipt());
  assert.equal(before.stage, 'encoded');
  assert.equal(before.save.status, 'confirmed');
  real.remove(); await turn();
  const after = h.receipt();
  assert.equal(real.api.state.open, true);
  assert.equal(after.stage, 'rendered');
  assert.deepEqual(after.files, []);
  assert.deepEqual(after.earlierFiles, before.files);
  assert.deepEqual(after.settings, before.settings);
  assert.deepEqual(after.save, before.save);
  assert.deepEqual(h.widgets.at(-1).modelContent.converter, after);
  assert.equal(real.calls.length, 1, 'removal never encodes another file');
});

test('a delayed settled callback cannot restore a removed final row at unchanged settings', async () => {
  const real = liveView(), h = harness({view: real.api});
  await h.api.openConverter(photoCall); await turn();
  real.delaySettled = true; real.finish(0, 11); await turn();
  const delayed = real.settled.at(-1);
  real.remove();
  assert.deepEqual(delayed.detail.settings, real.api.state.settings, 'the stale result has the same settings');
  real.release(); await turn();
  assert.equal(h.receipt().stage, 'rendered');
  assert.deepEqual(h.receipt().files, []);
  assert.deepEqual(h.widgets.at(-1).modelContent.converter, h.receipt());
});

test('removing the last working row keeps retired bytes when its empty batch settles', async () => {
  const real = liveView(), h = harness({view: real.api});
  await h.api.openConverter(photoCall); await turn(); real.finish(0, 11); await turn();
  const before = structuredClone(h.receipt());
  real.api.configure({quality: 95}); await turn();
  assert.equal(real.calls.length, 2);
  real.remove(); await turn();
  assert.equal(real.calls[1].options.signal.aborted, true);
  assert.equal(h.receipt().stage, 'rendered');
  assert.deepEqual(h.receipt().files, []);
  assert.deepEqual(h.receipt().earlierFiles, before.files);
  assert.deepEqual(h.receipt().settings, {...lossless, quality: 95});
});

test('closing and reopening cannot accept a delayed settled callback with the same settings', async () => {
  const real = liveView(), h = harness({view: real.api});
  await h.api.openConverter(photoCall); await turn();
  real.delaySettled = true; real.finish(0, 11); await turn();
  const delayed = real.settled.at(-1);
  real.api.close();
  real.api.open(); real.api.configure({quality: 100, effort: 1}); await turn();
  assert.deepEqual(delayed.detail.settings, real.api.state.settings, 'reopening alone cannot refresh an earlier callback');
  real.release(); await turn();
  assert.equal(h.receipt().stage, 'closed');
  assert.equal(h.receipt().reason, 'converter_closed');
  assert.deepEqual(h.receipt().files, []);
  const priorOperation = h.receipt().operation;
  await h.api.openConverter({quality: 'lossless', effort: 1}); await turn();
  assert.equal(h.receipt().stage, 'rendered');
  assert.ok(h.receipt().operation > priorOperation);
  assert.equal(h.receipt().reason, undefined);
  assert.deepEqual(h.receipt().files, []);
  assert.equal(real.calls.length, 1);
});

test('a chat-file read finishing after close cannot enter a manually reopened converter', async () => {
  for (const succeeds of [true, false]) {
    const wait = deferred(), real = liveView(); let reads = 0;
    const h = harness({view: real.api, read: () => { reads++; return wait.promise; }});
    const opening = h.api.openConverter(photoCall); await turn(); await turn();
    assert.equal(reads, 1);
    real.api.close();
    const ended = structuredClone(h.receipt());
    real.api.open(); real.api.configure({quality: 100, effort: 1}); await turn();
    if (succeeds) wait.resolve([new Uint8Array([1, 2, 3])]); else wait.reject(new Error('FILE_UNAVAILABLE'));
    await opening; await turn();
    assert.equal(real.calls.length, 0, 'a retired read cannot add an encode to the new view');
    assert.equal(h.receipt().stage, 'closed');
    assert.equal(h.receipt().reason, 'converter_closed');
    assert.deepEqual(h.receipt(), ended, 'neither a late file nor a late refusal refreshes the closed receipt');
    assert.deepEqual(h.widgets.at(-1).modelContent.converter, ended);
    real.api.close();
  }
});

test('a pending save can confirm its artifact after removal and close without restoring current results', async () => {
  const wait = deferred(), real = liveView(), h = harness({view: real.api, download: false, upload: () => wait.promise});
  await h.api.openConverter(photoCall); await turn();
  const file = real.finish(0, 11); await turn();
  const before = structuredClone(h.receipt()), saving = h.api.saveFile(file, 'photo.jxl'); await turn();
  const pending = structuredClone(h.receipt().save);
  real.remove(); real.api.close(); await turn();
  wait.resolve({fileId: 'saved-after-close'}); assert.equal(await saving, true); await turn();
  const after = h.receipt();
  assert.equal(after.stage, 'closed');
  assert.equal(after.reason, 'converter_closed');
  assert.deepEqual(after.files, []);
  assert.deepEqual(after.earlierFiles, before.files);
  assert.deepEqual(after.save, {...pending, status: 'confirmed', stage: 'saved'});
  assert.deepEqual(h.widgets.at(-1).modelContent.converter, after);
  assert.equal(h.uploads.length, 1, 'closure cannot retry or discard the independently submitted artifact');
});


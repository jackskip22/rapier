// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {EDITOR_PLUGINS, EDITOR_ACTIONS} from '../agent/editor.mjs';
import {mcpDescriptors, publishedSchema, TOOLS, PAGE_TOOLS} from '../agent/catalog.mjs';
import {convert, EFFORT, STILL_EFFORT} from '../jxl/convert.mjs';
import {LETTER_SETS} from '../draw/letters.mjs';
import {DOOR_LIMITS} from '../mcp/limits.mjs';
import './test-door-human-message-limit.mjs';

const source = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

test('the guides never teach show {target:"preset"}, which the catalog refused', () => {
  const targets = TOOLS.find(tool => tool.name === 'show').inputSchema.properties.target.enum;
  assert.ok(!targets.includes('preset'));
  assert.ok(!EDITOR_ACTIONS.includes('save_preset'));
  for (const path of ['agent/guide.mjs', 'skills/rapier-agent-door/SKILL.md']) assert.doesNotMatch(source(path), /target:\s*["']preset["']/, path);
});

test('every shipped letter set can be installed by name', () => {
  for (const set of LETTER_SETS) assert.ok(EDITOR_PLUGINS.includes('letters-' + set.id), set.id);
});

test('tools/list publishes no top-level allOf, oneOf or anyOf', () => {
  for (const tool of mcpDescriptors()) {
    const schema = publishedSchema(tool.inputSchema);
    for (const key of ['allOf', 'oneOf', 'anyOf']) assert.equal(schema[key], undefined, tool.name + ' ' + key);
  }
});

test('the workshop teaches only the six tools, and its in-page example runs', async () => {
  const doc = readFileSync(new URL('../../docs/agent-workshop.md', import.meta.url), 'utf8');
  assert.doesNotMatch(doc, /rapier\.open|document\.(?:read|observe|edit|find|replace|save|create_return|wait_for_user)/);
  const code = doc.match(/<!-- example:in-page -->\n```js\n([\s\S]*?)```/)[1];
  const {createKernel, createState} = await import('../agent/kernel.mjs');
  let id = 0;
  const kernel = createKernel({state: createState({documentId: 'w', filename: 'workshop.md', text: 'Anything\n'}), host: {}, clock: () => 1700000000000, mintId: p => p + ++id});
  const door = {ready: Promise.resolve(), invoke: (name, args) => kernel.invoke(name, args, {actor: 'agent', principal: 'platform', transport: 'platform'})};
  const lines = [];
  await new Function('window', 'console', 'return (async () => {' + code + '})()')({RapierAgentBrowser: door}, {log: line => lines.push(line)});
  assert.equal(lines[0], '# Workshop\n\nGoodbye world.\n');
});

test('DOOR_LIMITS names each limit once', () => {
  const keys = [...source('mcp/limits.mjs').matchAll(/^\s+(\w+):/gm)].map(match => match[1]);
  assert.deepEqual(keys, [...new Set(keys)]);
  assert.equal(DOOR_LIMITS.dayMs, 86400000);
});

test('a fence that is not JSON says how it failed', async () => {
  const {createKernel, createState} = await import('../agent/kernel.mjs');
  let id = 0;
  const kernel = createKernel({state: createState({documentId: 'w', filename: 'w.md', text: '# T\n\nHello.\n'}), host: {}, clock: () => 1700000000000, mintId: p => p + ++id});
  const who = {actor: 'agent', principal: 'platform', transport: 'platform'};
  const {revision} = await kernel.invoke('read', {}, who);
  const refused = await kernel.invoke('edit', {revision, changes: [{old: 'Hello.', new: 'Hello.\n\n```rapier-draw id=d1 alt=x\n{"figures":[{"kind":"rect",}]}\n```\n'}]}, who);
  assert.equal(refused.reason, 'block_json_invalid');
  assert.match(refused.hint, /rapier-draw fence.*JSON.*position|rapier-draw fence.*JSON/);
});

test('a drawing edit, a prose edit that names figures, and a plain read stay in page custody', async () => {
  const {relayable} = await import('../mcp/custody-wire.mjs');
  const fence = '```rapier-draw id=d1 alt=x\n{"figures":[{"kind":"rect"}],"shapes":[],"recipe":{}}\n```';
  assert.equal(relayable({operation: 'edit', args: {document: 'd', revision: 1, changes: [{old: 'a', new: fence}]}}), true);
  assert.equal(relayable({operation: 'edit', args: {document: 'd', revision: 1, changes: [{old: 'a', new: 'the "figures": and "actions": above'}]}}), true);
  assert.equal(relayable({operation: 'read', args: {document: 'd', return_id: 'r1'}}), false);
});

function converterPorts(t) {
  class Canvas {
    constructor(width = 0, height = 0) { this.width = width; this.height = height; }
    getContext(kind) {
      if (kind === 'webgl') return null;
      assert.equal(kind, '2d');
      return {clearRect() {}, drawImage() {}, getImageData: () => ({data: new Uint8ClampedArray(this.width * this.height * 4).fill(255)})};
    }
  }
  class Video extends EventTarget {
    constructor() { super(); this.style = {}; this.videoWidth = 2; this.videoHeight = 2; this.duration = 1 / 30; this.currentTime = 0; this.readyState = 2; }
    set src(value) { queueMicrotask(() => this.dispatchEvent(new Event('loadedmetadata'))); }
    setAttribute() {}
    removeAttribute() {}
    requestVideoFrameCallback() {}
    async play() { queueMicrotask(() => { this.currentTime = this.duration; this.dispatchEvent(new Event('ended')); }); }
    pause() {}
    load() {}
    remove() {}
  }
  class Decoder {
    static async isTypeSupported(type) { return type === 'image/gif'; }
    constructor() { this.tracks = {ready: Promise.resolve(), selectedTrack: {frameCount: 2, repetitionCount: 0}}; this.completed = Promise.resolve(); }
    async decode() {
      return {image: {displayWidth: 2, displayHeight: 2, duration: 100000, format: 'RGBA', allocationSize: () => 16,
        copyTo: async data => { data.fill(255); return [{offset: 0, stride: 8}]; }, close() {}}};
    }
    close() {}
  }
  const ports = {ImageDecoder: Decoder, OffscreenCanvas: Canvas,
    createImageBitmap: async () => ({width: 8, height: 4, close() {}}),
    document: {body: {append() {}}, createElement: tag => {
      assert.ok(tag === 'video' || tag === 'canvas', tag);
      return tag === 'video' ? new Video() : new Canvas();
    }},
    RapierEmbeddedImages: {whenJxlDisplayKnown: async () => false}};
  for (const [name, value] of Object.entries(ports)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, {value, configurable: true, writable: true});
    t.after(() => { if (original) Object.defineProperty(globalThis, name, original); else delete globalThis[name]; });
  }
  const calls = [];
  return {calls, codec: async (operation, input, options) => {
    calls.push({operation, options: structuredClone(options), frames: input.frames?.length || 0});
    return Uint8Array.of(0xff, 0x0a, 1);
  }};
}

const stillFile = () => new File([Uint8Array.of(82, 73, 70, 70, 0, 0, 0, 0, 87, 69, 66, 80)], 'photo.webp', {type: 'image/webp'});
const effortRoutes = [
  {name: 'animation', words: /\banimations?\b/i, file: () => new File(['GIF89a'], 'clip.gif', {type: 'image/gif'}), operation: 'encode', frames: 2},
  {name: 'video', words: /\bvideos?\b/i, file: () => new File([Uint8Array.of(0x1a, 0x45, 0xdf, 0xa3)], 'clip.webm', {type: 'video/webm'}), operation: 'encode', frames: 1},
  {name: 'resizing', words: /\bresiz(?:e|ed|ing)\b/i, file: stillFile, options: {side: 4}, operation: 'variants', frames: 0},
  {name: 'size fitting', words: /\bmax_bytes\b.*\bfitting search\b|\bsize fitting\b/i, file: stillFile, options: {maxBytes: 100000}, operation: 'fit', frames: 0},
];

for (const route of effortRoutes) test('convert ' + route.name + ' advertises the effort its route uses', {timeout: 5000}, async t => {
  const {calls, codec} = converterPorts(t), requested = STILL_EFFORT.max;
  const made = await convert(route.file(), {quality: 90, effort: requested, ...route.options, codec});
  assert.equal(calls.length, 1);
  assert.equal(calls[0].operation, route.operation);
  assert.equal(calls[0].frames, route.frames);
  assert.equal(calls[0].options.effort, EFFORT.max);
  assert.ok(calls[0].options.effort < requested);
  assert.equal(made.size, 3);
  for (const [surface, tools] of [['local', TOOLS], ['page', PAGE_TOOLS], ['MCP', mcpDescriptors()]]) {
    const descriptor = tools.find(tool => tool.name === 'convert');
    const statement = descriptor.description.split(/[.!?]/).find(line => route.words.test(line) && /(?:at most|up to) effort \d+/i.test(line));
    assert.ok(statement, surface + ' convert must qualify ' + route.name + ' at its actual effort limit');
    assert.equal(Number(statement.match(/(?:at most|up to) effort (\d+)/i)[1]), calls[0].options.effort);
    assert.match(statement, new RegExp('\\b' + requested + '\\b'), surface + ' qualifies the requested high effort');
  }
});

test('convert keeps effort 10 for a still already within the requested longer side', async t => {
  const {calls, codec} = converterPorts(t);
  await convert(stillFile(), {quality: 90, effort: STILL_EFFORT.max, side: 640, codec});
  assert.equal(calls.length, 1);
  assert.equal(calls[0].operation, 'encode');
  assert.equal(calls[0].frames, 0);
  assert.equal(calls[0].options.effort, STILL_EFFORT.max);
  for (const tools of [TOOLS, PAGE_TOOLS, mcpDescriptors()]) assert.equal(tools.find(tool => tool.name === 'convert').inputSchema.properties.effort.maximum, STILL_EFFORT.max);
});


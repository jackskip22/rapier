#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {test} from 'node:test';
import {checkPublicVoice, publicVoiceHits, voiceHits} from './public-voice.mjs';

const seeds = process.argv[2] || fileURLToPath(new URL('../images/jxl/public/test/seeds/', import.meta.url));
const fixtures = [
  ['jxl-rs-default-squeeze.rgba', 32, '349663f8904567812af21a77902f484cf6c66e94'],
  ['photo-decoder-difference.rgba', 256, 'df9a44293dc61275fba7da46ed985656d172796e'],
  ['hurry-inner.rgba', 24576, '253a9a8b2e62d02f170dc2a2dc89b76ccdf53ed2'],
];
const scratch = run => {
  const root = mkdtempSync(join(tmpdir(), 'rapier-voice-binary-'));
  try { run(root); } finally { rmSync(root, {recursive: true, force: true}); }
};
const put = (root, path, bytes) => {
  const file = join(root, path); mkdirSync(dirname(file), {recursive: true}); writeFileSync(file, bytes);
};

test('exact camera model fields retain their names without admitting task references', () => {
  for (const model of ['Galaxy A' + 15, 'Galaxy A' + 55 + ' 5G'])
    assert.deepEqual(voiceHits('        "model": ' + JSON.stringify(model) + ','), []);
  for (const text of ['task A' + 15, '"note": "Galaxy A' + 55 + ' 5G"',
    '"model": "Galaxy A' + 15 + '", task A' + 55])
    assert.ok(voiceHits(text).some(hit => hit.kind === 'process ref'));
});

test('all three exact raw RGBA regression fixtures pass the production directory gate unchanged', () => scratch(root => {
  for (const [name, length, sha] of fixtures) {
    const bytes = readFileSync(resolve(seeds, name));
    assert.equal(bytes.length, length);
    assert.equal(createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex'), sha);
    assert.equal(bytes.subarray(0, 8000).includes(0), false);
    assert.throws(() => new TextDecoder('utf-8', {fatal: true}).decode(bytes));
    const path = 'test/seeds/' + name; put(root, path, bytes);
    assert.deepEqual(publicVoiceHits(root), []); checkPublicVoice(root);
    assert.deepEqual(readFileSync(join(root, path)), bytes);
  }
}));

test('invalid UTF-8 text and unknown extensions refuse with their exact relative path', () => scratch(root => {
  for (const path of ['docs/broken.txt', 'docs/broken.unknown']) {
    put(root, path, Buffer.of(0xc0, 0xaf));
    assert.throws(() => checkPublicVoice(root), error => error.code === 'ERR_ENCODING_INVALID_ENCODED_DATA' && error.message.includes(path));
    rmSync(join(root, path));
  }
}));

test('forbidden prose is a notice, and NUL-prefixed packed text still refuses', () => scratch(root => {
  put(root, 'docs/text.txt', 'founder');
  assert.ok(publicVoiceHits(root).some(hit => hit.kind === 'founder'));
  const log = console.log; console.log = () => {};
  try { assert.ok(checkPublicVoice(root).some(hit => hit.kind === 'founder'), 'wording is returned as a notice, never thrown'); } finally { console.log = log; }
  put(root, 'docs/text.txt', '\0\n/* RAPIER_VENDOR_GROUP broken */\nfounder');
  assert.throws(() => checkPublicVoice(root), /Unfinished packed voice source/);
}));

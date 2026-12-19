// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {pictureBase} from '../packages/rapier-embed/contract.mjs';

const base = 'https://trusted.example.test/docs/', origin = new URL(base).origin;

test('same-origin relative, parent, root and query pictures resolve and are vouched', () => {
  const resolve = pictureBase(base);
  for (const [ref, want] of [['images/a.png', 'https://trusted.example.test/docs/images/a.png'],
    ['../shared.png', 'https://trusted.example.test/shared.png'], ['/root.png', 'https://trusted.example.test/root.png'],
    ['?format=png', 'https://trusted.example.test/docs/?format=png']]) {
    assert.equal(resolve(ref), want);
    assert.ok(resolve.vouched.has(want));
  }
});

test('a reference the parser reads as another host is refused and never vouched', () => {
  const resolve = pictureBase(base);
  for (const ref of ['\\\\foreign.example.test/track.png', '/\\foreign.example.test/track.png', '\\/foreign.example.test/track.png']) {
    assert.notEqual(new URL(ref, base).origin, origin, 'the probe changes origin: ' + JSON.stringify(ref));
    assert.equal(resolve(ref), null, JSON.stringify(ref));
  }
  assert.equal(resolve.vouched.size, 0);
});

test('no prefix of slashes, backslashes or escapes vouches another origin', () => {
  const resolve = pictureBase(base);
  const prefixes = ['', '/', '//', '\\', '\\\\', '/\\', '\\/', '///', '../', './', '%5c%5c', '%2f%5c'];
  const suffixes = ['foreign.example.test/img.png', '../a.png', '?a=b', './logo.svg', 'user@foreign.example.test/x'];
  for (const p of prefixes) for (const s of suffixes) {
    const url = resolve(p + s);
    if (url) assert.equal(new URL(url).origin, origin, JSON.stringify(p + s));
  }
  for (const url of resolve.vouched) assert.equal(new URL(url).origin, origin);
});

test('http on localhost stays allowed, and only its own origin', () => {
  const resolve = pictureBase('http://localhost:8787/static/');
  assert.equal(resolve('pic.jpg'), 'http://localhost:8787/static/pic.jpg');
  assert.equal(resolve('\\\\foreign.example.test/x.jpg'), null);
  for (const bad of ['http://remote.example.test/', 'https://alice:secret@trusted.example.test/', 'not-a-url'])
    assert.throws(() => pictureBase(bad), {code: 'invalid_base_url'});
});

// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import vm from 'node:vm';
import {PART_IDS} from './parts.mjs';

test('shell/parts.js maps door paths to valid PART_IDS including pair converters, /math -> mathview, and /commercial -> sheets', () => {
  const src = fs.readFileSync(new URL('../shell/parts.js', import.meta.url), 'utf8');
  const m = src.match(/const doorParts\s*=\s*(\{[^}]+\})/);
  assert.ok(m, 'doorParts map exists in shell/parts.js');
  const map = vm.runInNewContext('(' + m[1] + ')');
  const validIds = new Set(PART_IDS);
  for (const [route, partId] of Object.entries(map)) {
    assert.ok(validIds.has(partId), `${route} maps to valid part id (${partId})`);
  }
  for (const route of ['/convert', '/markdown-to-pdf', '/markdown-to-word', '/word-to-markdown', '/pdf-to-markdown']) {
    assert.equal(map[route], 'convert', route + ' pre-warms convert');
  }
  assert.equal(map['/math'], 'mathview', '/math pre-warms mathview');
  assert.equal(map['/commercial'], 'sheets', '/commercial pre-warms sheets');
});

test('RapierParts.warm pre-warms required pin.needs dependencies alongside the requested part', async () => {
  const src = fs.readFileSync(new URL('../shell/parts.js', import.meta.url), 'utf8');
  const bodyA = new TextEncoder().encode('partshared body');
  const bodyB = new TextEncoder().encode('sheets body');
  const hash = b => createHash('sha384').update(b).digest('base64');
  const pins = [
    {id: 'partshared', label: 'Shared', file: 'rapier-partshared-1.txt', bytes: bodyA.length, sri: hash(bodyA), release: '1.3.8'},
    {id: 'sheets', label: 'Sheets', file: 'rapier-sheets-1.txt', bytes: bodyB.length, sri: hash(bodyB), release: '1.3.8', needs: ['partshared']},
  ];
  const fetchedUrls = [];
  const store = {get: async () => null, has: async () => false, keys: async () => [], put: async () => true, remove: async () => true};
  const ctx = vm.createContext({
    document: {readyState: 'complete', getElementById: () => null, querySelector: () => null, querySelectorAll: () => []},
    location: {pathname: '/'},
    queueMicrotask,
    URL,
    TextDecoder,
    CustomEvent: class {},
    dispatchEvent() {},
    console: {error() {}},
    window: {RapierPlatform: {environment: {id: 'web'}}, dispatchEvent() {}},
    RapierBundleIO: {
      store: () => store,
      hostedUrl: () => null,
      pluginUrl: () => null,
      sameOriginUrl: p => 'https://rapier.website/' + p,
      shortUrl: x => x,
      verifySha384: async b => b,
      fetchBytes: async url => {
        fetchedUrls.push(url);
        return url.includes('partshared') ? bodyA : bodyB;
      },
    },
    _rapierInflateVendor: async () => [],
    _rapierExecuteBootSource: async () => {},
    _rapierStyleElements: () => [],
  });
  const parts = vm.runInContext(src.replace('/* RAPIER_PARTS */ null', JSON.stringify(pins)) + '\nRapierParts;', ctx);
  assert.equal(parts.warm('sheets'), true);
  await new Promise(r => setTimeout(r, 15));
  assert.ok(fetchedUrls.some(u => u.includes('rapier-sheets-1.txt')), 'warmed sheets');
  assert.ok(fetchedUrls.some(u => u.includes('rapier-partshared-1.txt')), 'warmed sheets dependency partshared');
});

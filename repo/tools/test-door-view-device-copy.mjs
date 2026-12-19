// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const source = readFileSync(new URL('../agent/apps.js', import.meta.url), 'utf8');
const slice = (from, to) => { const a = source.indexOf(from), b = source.indexOf(to, a); assert.ok(a >= 0 && b > a, from); return source.slice(a, b); };
const code = slice('  function pairedCopies(mode, run) {', '  const keepPairedCopy') + slice('  const VIEW_COPY_MS', '\n\n');

function fakeIndexedDB() {
  const rows = new Map();
  const later = fn => setTimeout(fn, 0);
  return {rows, open() {
    const request = {};
    later(() => {
      const db = {close() {}, createObjectStore() {}, transaction() {
        const tx = {};
        const store = {put: (value, key) => { rows.set(key, structuredClone(value)); return {}; }, delete: key => { rows.delete(key); return {}; },
          get: key => { const r = {result: rows.has(key) ? structuredClone(rows.get(key)) : undefined}; return r; }};
        tx.objectStore = () => store;
        later(() => tx.oncomplete?.());
        return tx;
      }};
      request.result = db;
      request.onsuccess?.();
    });
    return request;
  }};
}

function view({token = 'rpr_' + 'a'.repeat(43), library = false, paired = null} = {}) {
  const indexedDB = fakeIndexedDB(), state = {base: null};
  const make = new Function('indexedDB', 'state', 'token', 'pairedId', 'librarySaveFor', 'object',
    'let base; const sync = () => { base = state.base; };\n' + code.replace(/\bbase\b/g, 'state.base') + '\nreturn {keepViewCopy, keptViewCopy};');
  const fns = make(indexedDB, state, token, paired, new Set(library ? [token] : []), value => value !== null && typeof value === 'object' && !Array.isArray(value));
  return {indexedDB, state, ...fns};
}

test('the in-chat view keeps its copy under a digest, never the document value, and finds it again', async () => {
  const v = view();
  v.state.base = {documentId: 'doc-1', revision: 4, filename: 'plan.md', docKind: 'markdown', text: '# Plan\n\nTyped by the person.\n'};
  await v.keepViewCopy();
  const [key] = v.indexedDB.rows.keys();
  assert.match(key, /^v:[0-9a-f]{64}$/);
  assert.doesNotMatch(JSON.stringify([...v.indexedDB.rows]), /rpr_/);
  const kept = await v.keptViewCopy();
  assert.equal(kept.text, '# Plan\n\nTyped by the person.\n');
  assert.equal(kept.revision, 4);
});

test('no copy in ChatGPT (its library holds the file) or on a paired page (it has its own)', async () => {
  for (const options of [{library: true}, {paired: 'ws_x'}]) {
    const v = view(options);
    v.state.base = {documentId: 'doc-1', revision: 0, filename: 'a.md', text: 'x'};
    await v.keepViewCopy();
    assert.equal(v.indexedDB.rows.size, 0, JSON.stringify(options));
  }
});

test('a copy older than 30 days is dropped, not handed back', async () => {
  const v = view();
  v.state.base = {documentId: 'doc-1', revision: 0, filename: 'a.md', text: 'old'};
  const realNow = Date.now;
  Date.now = () => realNow() - 31 * 86400000;
  try { await v.keepViewCopy(); } finally { Date.now = realNow; }
  assert.equal(await v.keptViewCopy(), null);
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(v.indexedDB.rows.size, 0);
});

test('when the Door says it is gone and nothing is loaded, the view hands its device copy back', () => {
  const branch = slice("if (code === 'DOCUMENT_UNAVAILABLE' && !base && !pairedId && token", "if (code === 'DOCUMENT_UNAVAILABLE') {");
  assert.match(branch, /keptViewCopy\(\)\.then\(kept =>/);
  assert.match(branch, /if \(kept\) return restoreCopy\(kept\);/);
  assert.match(source, /if \(value === 'ready'\) \{[^}]*void keepViewCopy\(\);/);
});

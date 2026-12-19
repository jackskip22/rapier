import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, readFile, readdir, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {seedPinnedDependencies} from './public-rebuild-proof.mjs';

test('rebuild dependency transport admits only exact external pins', async () => {
  const root = await mkdtemp(join(tmpdir(), 'proof-dependencies-'));
  try {
    const cache = join(root, 'cache'), destination = join(root, 'scratch', 'dist', 'plugin-cache');
    await mkdir(cache);
    const body = Buffer.from('known immutable dependency'), sri = createHash('sha384').update(body).digest('base64');
    const pin = id => ({id, bytes: body.length, sri});
    for (const id of ['valid.mjs', 'wrong-size', 'wrong-hash', 'local-source', 'unselected-output']) await writeFile(join(cache, id), body);
    const files = [pin('valid.mjs'), {...pin('wrong-size'), bytes: body.length + 1}, {...pin('wrong-hash'), sri: 'invalid'},
      pin('missing'), {...pin('local-source'), path: 'owned-source.js'}, pin('../escape')];
    assert.equal(await seedPinnedDependencies(files, cache, destination), 1);
    assert.deepEqual(await readdir(destination), ['valid.mjs']);
    assert.deepEqual(await readFile(join(destination, 'valid.mjs')), body);
  } finally { await rm(root, {recursive: true, force: true}); }
});


test('only the named immutable PDF fallback can use original owned bytes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'proof-pdf-'));
  try {
    const sourceRoot = join(root, 'owner'), cache = join(root, 'cache'), destination = join(root, 'destination');
    await mkdir(join(sourceRoot, 'interchange'), {recursive: true});
    const body = Buffer.from('immutable source-owned PDF dependency');
    await writeFile(join(sourceRoot, 'interchange/pdf-reader.mjs'), body);
    const pin = {id: 'rapier-pdf-rapier-pdf-reader.mjs', path: '/scratch/src/interchange/pdf-reader.mjs',
      url: 'https://cdn.jsdelivr.net/gh/owner/plugins@cdn-v1.3.0/pdfjs-dist-6.3.289/rapier-pdf-reader-9d85862b9e4a6121.mjs',
      bytes: body.length, sri: createHash('sha384').update(body).digest('base64')};
    for (const bad of [{...pin, sri: 'invalid'}, {...pin, bytes: body.length + 1}, {...pin, id: 'other-local'},
      {...pin, path: '/scratch/src/editor/engine.js'}, {...pin, url: 'https://example.test/mutable.mjs'}])
      assert.equal(await seedPinnedDependencies([bad], cache, destination, {sourceRoot}), 0);
    assert.equal(await seedPinnedDependencies([pin], cache, destination, {sourceRoot}), 1);
    assert.deepEqual(await readFile(join(destination, pin.id)), body);
    assert.deepEqual(await readFile(join(sourceRoot, 'interchange/pdf-reader.mjs')), body);
  } finally { await rm(root, {recursive: true, force: true}); }
});

// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {packageNameHits} from './check-jxl-package-name.mjs';

async function stage(files) {
  const directory = await mkdtemp(join(tmpdir(), 'jxl-name-'));
  for (const [path, text] of Object.entries(files)) { await mkdir(join(directory, path, '..'), {recursive: true}); await writeFile(join(directory, path), text); }
  return directory;
}

test('advice naming rapier-jxl is refused in dist, types and docs', async () => {
  const root = await stage({
    'pkg/dist/a.mjs': 'throw new Error("use rapier-jxl for efforts 4-9.");\n',
    'pkg/dist/b.mjs': 'const m = "pass decode from rapier-jxl/decode";\n',
    'pkg/types/c.d.mts': '/** run npx rapier-jxl photo.png */\n',
    'docs/cli.html': '<code>npx rapier-jxl photo.png</code>\n',
  });
  const hits = await packageNameHits(join(root, 'pkg'), join(root, 'docs'));
  assert.equal(hits.length, 4);
  assert.ok(hits.some(hit => hit.startsWith('dist/a.mjs:1')) && hits.some(hit => hit.startsWith('jxl/docs/cli.html:1')));
});

test('internal names, README prose and clean words pass', async () => {
  const root = await stage({
    'pkg/dist/a.mjs': 'serveRole("rapier-jxl/upload", {}); const k = Symbol.for("rapier-jxl.verify.steps"); throw new Error("use jpegxl for efforts 4-9.");\n',
    'pkg/README.md': 'Run `npx rapier-jxl`.\n',
    'pkg/examples/x.mjs': 'import {encode} from "rapier-jxl";\n',
    'docs/index.html': '<code>npm install jpegxl</code>\n',
  });
  assert.deepEqual(await packageNameHits(join(root, 'pkg'), join(root, 'docs')), []);
});

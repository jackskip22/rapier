import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {pageData, DOORS} from '../door-worker.js';

const find = (node, type) => JSON.stringify(node).includes('"' + type + '"');
const graph = path => { const data = pageData(path); return JSON.parse(typeof data === 'string' ? data : JSON.stringify(data)); };

test('a door picture is captioned with its own caption in the structured data, not the share image\'s alt', () => {
  const door = DOORS['/watercolor'];
  assert.ok(door.picture && door.pictureCaption, 'the watercolor door has a picture and a caption');
  const text = JSON.stringify(pageData('/watercolor'));
  const marker = '"@type":"ImageObject"';
  const at = text.indexOf(marker);
  assert.ok(at >= 0, 'the page carries an ImageObject');
  const object = text.slice(at, text.indexOf('}', at));
  assert.ok(object.includes(door.picture), object);
  assert.ok(object.includes(door.pictureCaption), 'caption is the picture caption: ' + object);
  assert.equal(object.includes(door.imageAlt), false, 'not the share image alt: ' + object);
});

test('the bench page is noindex at the address it is served from, /bench, not only at its file name', () => {
  const headers = readFileSync(new URL('../_headers', import.meta.url), 'utf8');
  assert.match(headers, /^\/bench\n  X-Robots-Tag: noindex$/m);
  assert.match(headers, /^\/rapier-bench\.html\n  X-Robots-Tag: noindex$/m);
});

test('the build refuses when robots.txt or llms.txt drift from door-worker.js', () => {
  const build = readFileSync(new URL('./build.mjs', import.meta.url), 'utf8');
  assert.match(build, /import \{buildSiteSurfaces\} from '\.\/build-site-surfaces\.mjs';/);
  assert.match(build, /await buildSiteSurfaces\(root, \{check: true\}\);/);
});

test('the freshness check names the file that drifted', async () => {
  const {mkdtempSync, writeFileSync, rmSync} = await import('node:fs');
  const {tmpdir} = await import('node:os');
  const {join} = await import('node:path');
  const {buildSiteSurfaces} = await import('./build-site-surfaces.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'surfaces-'));
  try {
    await buildSiteSurfaces(dir);
    assert.match(await buildSiteSurfaces(dir, {check: true}), /match/);
    writeFileSync(join(dir, 'llms.txt'), 'stale\n');
    await assert.rejects(buildSiteSurfaces(dir, {check: true}), /llms\.txt drifted/);
  } finally { rmSync(dir, {recursive: true, force: true}); }
});

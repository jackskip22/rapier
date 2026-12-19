import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

test('the renderer and the editor sheet name the auto-width properties --md-image-*', () => {
  for (const path of ['kit/render-markdown.mjs', 'editor/styles/rapier-app.css']) {
    const text = read(path);
    assert.ok(text.includes('--md-image-auto-width'), path + ' names --md-image-auto-width');
    assert.ok(!text.includes('--rapier-image-auto-width') && !text.includes('--rapier-image-natural-width'), path + ' has no --rapier-image width property');
  }
  assert.ok(read('kit/render-markdown.mjs').includes('--md-image-natural-width'));
});

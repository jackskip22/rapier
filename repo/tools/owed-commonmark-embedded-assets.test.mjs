import test from 'node:test';
import assert from 'node:assert/strict';
import markdownit from '../agent/vendor/markdownit.mjs';
import * as assetsMod from '../images/assets.mjs';

globalThis.markdownit = markdownit;

test('single-file Markdown embeds inline data: assets as standard CommonMark reference links', async () => {
  const pngBytes = new Uint8Array([
    137, 80, 78, 71, 13, 10, 26, 10,
    0, 0, 0, 13, 73, 72, 68, 82,
    0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0,
    31, 21, 196, 137, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
  ]);
  const asset = await assetsMod.createAsset(pngBytes, { width: 1, height: 1 }, { title: 'Sketch' });
  assert.ok(asset && typeof asset.url === 'string' && asset.url.startsWith('data:image/'));
  const baseMd = '# Field Note\n\nPlain Markdown paragraph.\n\n![' + asset.label + '][' + asset.label + ']\n';
  const res = await assetsMod.appendAsset(baseMd, asset);
  assert.equal(res.added, true);
  assert.match(res.source, /data:image\//);

  const parsed = assetsMod.documentAssets(res.source);
  assert.equal(parsed.assets.size, 1);
});

test('negative control finds zero embedded assets when reference definitions are missing', () => {
  const empty = assetsMod.documentAssets('# Plain Note\n\n![Missing][img-1]\n');
  assert.equal(empty.assets.size, 0);
});

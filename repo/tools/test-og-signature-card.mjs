// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync, readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {SITE_PAGES} from '../door-worker.js';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('rapier-website-signatures-share-card-is-his-chosen-image-the-han', () => {
	const sigPage = SITE_PAGES['/signature'];
	assert.ok(sigPage, '/signature page exists in SITE_PAGES');
	assert.equal(sigPage.image, 'og-signature.png', '/signature door names og-signature.png');
	assert.deepEqual(sigPage.imageSize, [1200, 630], '/signature imageSize is 1200 x 630');

	const pngPath = resolve(repo, 'og-signature.png');
	assert.equal(existsSync(pngPath), true, 'repo/og-signature.png exists');
	const bytes = readFileSync(pngPath);
	assert.equal(bytes.readUInt32BE(0), 0x89504e47, 'og-signature.png is a valid PNG');
	assert.equal(bytes.readUInt32BE(16), 1200, 'og-signature.png width is 1200');
	assert.equal(bytes.readUInt32BE(20), 630, 'og-signature.png height is 630');
	assert.equal(createHash('sha256').update(bytes).digest('hex'), 'd024894f2b5065bcc80b3a01bb6f1bf9d97d7237b07fb81d59429092aca06141', 'og-signature.png is his chosen image, byte for byte');

	const ignore = readFileSync(resolve(repo, '.assetsignore'), 'utf8');
	assert.match(ignore, /^!\/og-signature\.png$/m, '.assetsignore publishes /og-signature.png');
	const ogCard = readFileSync(resolve(repo, 'tools/og-card.mjs'), 'utf8');
	assert.match(ogCard, /file:\s*'og-signature\.png',\s*kept:\s*true/, 'tools/og-card.mjs marks og-signature.png as kept');
});

// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {checkAppIconPng, extractPageVersion, stageAppIconCatalog, stripExternalPurchaseMarkup} from './stage-web.mjs';

function pngChunk(type, payload = Buffer.alloc(0)) {
	const head = Buffer.alloc(8);
	head.writeUInt32BE(payload.length, 0);
	head.write(type, 4, 4, 'ascii');
	const crc = Buffer.alloc(4);
	return Buffer.concat([head, payload, crc]);
}

function buildTestPng({width = 1024, height = 1024, depth = 8, colorType = 2, extraChunks = [], includeIEND = true} = {}) {
	const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(width, 0);
	ihdr.writeUInt32BE(height, 4);
	ihdr[8] = depth;
	ihdr[9] = colorType;
	const parts = [sig, pngChunk('IHDR', ihdr), ...extraChunks, pngChunk('IDAT', Buffer.from([0x78, 0x9c, 0x03, 0x00, 0x00, 0x00, 0x00, 0x01]))];
	if (includeIEND) parts.push(pngChunk('IEND'));
	return Buffer.concat(parts);
}

test('checkAppIconPng accepts opaque 1024x1024 8-bit RGB PNG and rejects tRNS or truncated streams', () => {
	checkAppIconPng(buildTestPng());

	assert.throws(
		() => checkAppIconPng(buildTestPng({extraChunks: [pngChunk('tRNS', Buffer.from([0, 0, 0, 0, 0, 0]))]})),
		/tRNS/
	);
	assert.throws(
		() => checkAppIconPng(buildTestPng({includeIEND: false})),
		/incomplete/
	);
	assert.throws(
		() => checkAppIconPng(buildTestPng({colorType: 6})),
		/no alpha channel/
	);
	assert.throws(
		() => checkAppIconPng(buildTestPng({width: 512, height: 512})),
		/512x512/
	);
});

test('stageAppIconCatalog refuses --release without AppIcon-1024.png and stages valid icon', () => {
	const tempRoot = mkdtempSync(join(tmpdir(), 'wc-icon-test-'));
	try {
		assert.throws(() => stageAppIconCatalog(tempRoot, {required: true}), /needs the app icon/);
		assert.equal(stageAppIconCatalog(tempRoot, {required: false}), false);

		writeFileSync(join(tempRoot, 'AppIcon-1024.png'), buildTestPng());
		assert.equal(stageAppIconCatalog(tempRoot, {required: true}), true);
	} finally {
		rmSync(tempRoot, {recursive: true, force: true});
	}
});

test('stripExternalPurchaseMarkup removes commercial checkout blocks and hides #licenses-commercial', () => {
	const raw = [
		'<meta name="rapier-version" content="1.2.82">',
		'<!-- RAPIER_COMMERCIAL_BEGIN --><div id="checkout"><a href="https://buy.stripe.com/123">Buy</a></div><!-- RAPIER_COMMERCIAL_END -->',
		'<a id="licenses-commercial" class="licenses-link" href="https://rapier.website/commercial">commercial licensing</a>',
	].join('\n');
	assert.equal(extractPageVersion(raw), '1.2.82');
	const cleaned = stripExternalPurchaseMarkup(raw);
	assert.ok(!cleaned.includes('buy.stripe.com'));
	assert.ok(!cleaned.includes('rapier.website/commercial'));
	assert.ok(cleaned.includes('<a id="licenses-commercial" class="licenses-link" hidden></a>'));
});

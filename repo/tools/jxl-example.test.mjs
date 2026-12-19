// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {GIF_BYTES, JXL} from '../jxl/example.mjs';

test('the example is the JPEG XL its header names, smaller than its GIF', async () => {
	const bytes = Buffer.from(JXL, 'base64'), header = await readFile(new URL('../jxl/example.mjs', import.meta.url), 'utf8');
	assert.equal(bytes.subarray(0, 2).toString('hex'), 'ff0a', 'a JPEG XL codestream');
	assert.match(header, new RegExp('JPEG XL sha256 ' + createHash('sha256').update(bytes).digest('hex')));
	assert.ok(GIF_BYTES > bytes.length && bytes.length > 0);
	assert.equal(Math.round((1 - bytes.length / GIF_BYTES) * 100), 72);
});

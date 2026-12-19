// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {textBytes} from '../agent/text-surface.mjs';

const encoder = new TextEncoder();
test('the counted length is the encoded length', () => {
	let seed = 5;
	const random = n => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
	const pieces = ['a', 'Z', ' ', '\n', 'é', 'ß', '€', '中', '😀', '\uD800', '\uDC00', '\uDBFF\uDFFF', '\u07FF', '\u0800', '\uFFFF', '\x7f', '\x80'];
	for (let round = 0; round < 3000; round++) {
		let text = '';
		for (let i = 0, n = random(40); i < n; i++) text += pieces[random(pieces.length)];
		assert.equal(textBytes(text), encoder.encode(text).length, JSON.stringify(text));
	}
	const long = 'word '.repeat(30000) + '😀\uD800é';
	assert.equal(textBytes(long), encoder.encode(long).length);
	assert.equal(textBytes(long), encoder.encode(long).length);
	const other = long.slice(0, -1) + 'x';
	assert.equal(textBytes(other), encoder.encode(other).length);
});

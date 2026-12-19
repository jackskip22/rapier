// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import {declarations} from './check-satellite-support.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const engine = readFileSync(resolve(REPO, 'editor/engine.js'), 'utf8');

test('a range touches exactly the blocks a check of every block finds, converting few offsets', () => {
	let seed = 11;
	const random = n => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
	for (let round = 0; round < 300; round++) {
		const spans = [];
		let at = random(20);
		for (let index = 0, count = 1 + random(400); index < count; index++) {
			const start = at + (index ? random(4) : 0), end = start + random(30);
			spans.push(Object.freeze({id: 100 + index, start, end}));
			at = end;
		}
		const prefix = random(50);
		let converted = 0;
		const ctx = vm.createContext({_rapierCurrentBodyBlockSpans: () => spans, _rapierCanonicalOffsetOfBody: offset => (converted++, offset + prefix)});
		vm.runInContext(declarations(engine, ['_rapierCanonicalBlocksTouching']) + '\nglobalThis.touching = _rapierCanonicalBlocksTouching;', ctx);
		for (let step = 0; step < 20; step++) {
			const start = random(at + prefix + 10), end = random(3) ? start + random(40) : start;
			const expected = spans.filter(span => {
				const first = span.start + prefix, last = span.end + prefix;
				return start === end ? first <= start && last >= end : first < end && last > start;
			}).map(span => span.id);
			converted = 0;
			assert.deepEqual([...ctx.touching(start, end)], expected, JSON.stringify({start, end, prefix}));
			assert(converted <= 2 * Math.ceil(Math.log2(spans.length + 1)) + 2 * expected.length + 2, 'converted ' + converted + ' of ' + spans.length);
		}
	}
});

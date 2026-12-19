// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import test from 'node:test';
import acorn from '../agent/vendor/acorn.mjs';
import {lexicalBindings} from '../tools/engine-census.mjs';

test('draw.js declares every _rapierWatercolor name it reads', () => {
	const source = readFileSync(new URL('./draw.js', import.meta.url), 'utf8');
	const ast = acorn.parse(source, {ecmaVersion: 'latest', sourceType: 'script', locations: true});
	const lexical = lexicalBindings(ast);
	const others = readdirSync(new URL('.', import.meta.url)).filter(name => name.endsWith('.js') && name !== 'draw.js').map(name => readFileSync(new URL('./' + name, import.meta.url), 'utf8')).join('\n');
	const declaredElsewhere = name => new RegExp('(?:function\\s+|(?:const|let|var)\\s+)' + name + '\\b').test(others);
	const undeclared = new Map();
	for (const node of lexical.nodes) {
		if (!lexical.isReference(node) || lexical.bindingAt(node.name, node) || !/^_rapierWatercolor/.test(node.name) || declaredElsewhere(node.name)) continue;
		const before = source.slice(Math.max(0, node.start - 8), node.start);
		if (/typeof\s+$/.test(before)) continue;
		undeclared.set(node.name, (undeclared.get(node.name) || 0) + 1);
	}
	assert.deepEqual([...undeclared], [], 'names read but declared nowhere in draw.js: ' + [...undeclared].map(([name, count]) => name + ' x' + count).join(', '));
});

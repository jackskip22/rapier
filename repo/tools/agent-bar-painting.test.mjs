// SPDX-License-Identifier: AGPL-3.0-only
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../editor/agent-bar.js', import.meta.url), 'utf8');
const body = /function _rapierAgentBarInvocationPaints\([\s\S]*?\n}\n/.exec(source)[0];
const paints = vm.runInNewContext(body + '_rapierAgentBarInvocationPaints;');

test('an edit that paints is Painting; others are not', () => {
	const fence = (kind) => ({changes: [{after: '# A', insert: '\n```' + kind + ' {"id":"w"}\n{"actions":[]}\n```\n'}]});
	assert.equal(paints('edit', fence('rapier-water')), true);
	assert.equal(paints('document.edit', fence('rapier-paint')), true);
	assert.equal(paints('edit', {changes: [{after: 'x', insert: JSON.stringify({figures: [{kind: 'paint', mode: 'water'}]})}]}), true);
	assert.equal(paints('edit', {changes: [{after: 'x', insert: 'a painting of the sea'}]}), false);
	assert.equal(paints('agent', fence('rapier-water')), true);
	assert.equal(paints('edit', {changes: [{after: 'x', insert: '```rapier-draw id=w\n' + JSON.stringify({shapes: [{recognized: 'paint'}]}) + '\n```'}]}), true);
	assert.equal(paints('read', fence('rapier-water')), false);
	assert.equal(paints('edit', null), false);
});

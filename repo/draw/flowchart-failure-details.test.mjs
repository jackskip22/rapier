// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {lowerFlowchart, renderFlowchart} from './flowchart-core.mjs';

test('flowchart failures name the offending node, shape, subgraph, or edge with structured detail', () => {
	const badShape = lowerFlowchart({direction: 'TD', nodes: [{id: 'BillingStep', shape: 'octagon', label: 'Charge card'}], edges: [], groups: []});
	assert.equal(badShape.ok, false);
	assert.match(badShape.reason, /BillingStep.*octagon/);
	assert.deepEqual(badShape.detail, {kind: 'shape', id: 'BillingStep', shape: 'octagon'});

	const longNode = lowerFlowchart({direction: 'TD', nodes: [{id: 'SummaryBox', shape: 'rect', label: 'x'.repeat(5000)}], edges: [], groups: []});
	assert.equal(longNode.ok, false);
	assert.match(longNode.reason, /SummaryBox/);
	assert.equal(longNode.detail?.id, 'SummaryBox');

	const badEdge = lowerFlowchart({direction: 'LR', nodes: [{id: 'Start', shape: 'rect', label: 'Start'}], edges: [{from: 'Start', to: 'MissingTarget', kind: 'arrow', headStart: false, headEnd: true, dash: false, thick: false}], groups: []});
	assert.equal(badEdge.ok, false);
	assert.match(badEdge.reason, /Start -> MissingTarget/);
	assert.deepEqual(badEdge.detail, {kind: 'edge', from: 'Start', to: 'MissingTarget'});

	const badGroup = lowerFlowchart({direction: 'TD', nodes: [{id: 'A', shape: 'rect', label: 'A'}], edges: [], groups: [{id: 'ClusterOne', title: '', members: ['A']}]});
	assert.equal(badGroup.ok, false);
	assert.match(badGroup.reason, /ClusterOne/);
	assert.equal(badGroup.detail?.id, 'ClusterOne');

	const blocked = renderFlowchart('flowchart TD\n%% rapier-at A=100,100 B=100,100\nA[First] --> B[Second]');
	assert.equal(blocked.ok, false);
	assert.ok(Boolean(blocked.detail?.id || blocked.detail?.from));
});

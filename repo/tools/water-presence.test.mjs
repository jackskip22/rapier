// SPDX-License-Identifier: AGPL-3.0-only
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createKernel, createState} from '../agent/kernel.mjs';
import {resolveCaller} from '../agent/door-identity.mjs';

const context = id => ({...resolveCaller({actor: 'human', principal: 'remote:test', session: 'editor', requestId: id}, {transport: 'mcp'}), serverNow: 1000});
const report = (kernel, water, sequence) => kernel.humanContext({contextId: 'c1', sequence, expectedRevision: 0, visible: true, editing: false, ...(water ? {water} : {})}, context('c1'));

test('the editor\'s Water state reaches presence', () => {
	let serial = 0;
	const kernel = createKernel({state: createState({documentId: 'w', text: '# A\n'}), clock: () => 1000, mintId: prefix => prefix + ++serial});
	assert.equal(report(kernel, null, 1).outcome !== 'invalid', true);
	assert.equal(kernel.collaboration().presence.water, undefined);
	report(kernel, 'unavailable', 2);
	assert.equal(kernel.collaboration().presence.water, 'unavailable');
	report(kernel, 'verified', 3);
	assert.equal(kernel.collaboration().presence.water, 'verified');
	assert.equal(report(kernel, 'maybe', 4).outcome, 'invalid');
});

// SPDX-License-Identifier: AGPL-3.0-only
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {pendingTurnAnswer} from '../mcp/page-relay.mjs';

test('a pending paint edit says painting; other pending turns do not', () => {
	const water = {changes: [{after: '# A', insert: '\n```rapier-water id=w paper=cold-press\n{"actions":[]}\n```\n'}]};
	const painted = pendingTurnAnswer('edit', water);
	assert.equal(painted.painting, true);
	assert.equal(painted.reason, 'editor_unavailable');
	assert.match(painted.retry, /Still painting/);
	assert.equal(pendingTurnAnswer('edit', {changes: [{after: '# A', insert: 'words'}]}).painting, undefined);
	assert.equal(pendingTurnAnswer('read', water).painting, undefined);
});

// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('clear-in-rapier-draw-asks-before-it-clears-a-painting-undo-still', () => {
	const drawSrc = readFileSync(resolve(repo, 'draw/draw.js'), 'utf8');
	assert.ok(drawSrc.includes('async function _rapierDrawRequestClear()'), 'Draw defines _rapierDrawRequestClear confirmation flow');
	assert.ok(drawSrc.includes("title: 'Clear the painting?'"), 'Clear asks for confirmation before clearing');
	assert.ok(drawSrc.includes("message: 'Undo brings it back.'"), 'Confirmation states Undo brings it back');
	const clearIdx = drawSrc.indexOf('async function _rapierDrawClearAll(session)');
	assert.ok(clearIdx > 0, 'Confirmed Clear runs _rapierDrawClearAll');
	const clearBody = drawSrc.slice(clearIdx, clearIdx + 2000);
	assert.ok(clearBody.includes("_rapierDrawEditSelection({ type: 'delete' }, ids)"), 'Clearing deletes shapes through undoable edit history');
});

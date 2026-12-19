// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {mergeText, inspectTextConflicts, resolveTextConflict} from '../kit/ledger/text-merge.mjs';

const ids = {oursId: 'laptop', theirsId: 'phone'};
const versions = text => inspectTextConflicts(text).flatMap(block => block.variants.map(v => [v.device, v.text]));

test('two whole copies, one CRLF and one LF, keep their exact text in the conflict copy', () => {
	for (const [ours, theirs] of [['First draft.\r\n', 'Shopping list.\n'], ['Shopping list.\n', 'First draft.\r\n'], ['\ufeffA\r\nB\r\n', 'C\nD\n']]) {
		const merged = mergeText(null, ours, theirs, ids);
		assert.equal(merged.clean, false);
		assert.deepEqual(versions(merged.text), [['laptop', ours.replace(/^\ufeff/, '')], ['phone', theirs]]);
		for (const [index, copy] of [[0, ours], [1, theirs]]) assert.equal(resolveTextConflict(merged.text, merged.conflicts[0], index), copy.replace(/^\ufeff/, ''));
	}
});

test('a conflict inside a note keeps the note to one line ending', () => {
	const merged = mergeText('# Title\n\nMeet at 5pm\n', '# Title\n\nMeet at 6pm\n', '\ufeff# Title\r\n\r\nMeet at 7pm\r\n', ids);
	assert.equal(merged.clean, false);
	const chosen = resolveTextConflict(merged.text, merged.conflicts[0], 'phone');
	const endings = new Set(chosen.match(/\r\n|\r|\n/g));
	assert.equal(endings.size, 1, 'one line ending after choosing: ' + JSON.stringify(chosen));
});

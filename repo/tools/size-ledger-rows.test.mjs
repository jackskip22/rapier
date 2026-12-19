// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {GROUPS} from './size-ledger.mjs';
import {PARTS} from './parts.mjs';

test('every ledger row\'s omission changes today\'s sources', async () => {
	for (const group of GROUPS) for (const [path, change] of Object.entries(group.edits)) {
		const before = await readFile(new URL('../' + path, import.meta.url), 'utf8');
		assert.notEqual(change(before), before, group.id + ': its omission changes nothing in ' + path);
	}
});

test('no ledger row measures a module that a fetched part carries', () => {
	const carried = new Set(PARTS.flatMap(part => [...Object.values(part.globals || {}), ...(part.roots || [])]));
	assert.equal(GROUPS.some(group => group.id === 'pdf'), false, 'the PDF import is a fetched part, not a ledger row');
	assert.ok(carried.has('interchange/pdf.mjs'), 'tools/parts.mjs carries the PDF import as a part');
});

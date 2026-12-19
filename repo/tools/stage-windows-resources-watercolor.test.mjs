// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {existsSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {stageWindowsResources} from './stage-windows-resources.mjs';

test('stageWindowsResources stages watercolor completely offline with zero network fetches', async () => {
	const out = mkdtempSync(join(tmpdir(), 'win-wc-stage-'));
	const originalFetch = globalThis.fetch;
	let fetchCalls = 0;
	globalThis.fetch = async url => {
		fetchCalls += 1;
		throw new Error('unexpected network fetch during offline watercolor staging: ' + url);
	};
	try {
		const receipt = await stageWindowsResources(out, 'watercolor');
		assert.equal(fetchCalls, 0, 'staging watercolor must make zero network calls');
		assert.equal(receipt.app, 'watercolor');
		assert.equal(receipt.parts, 4);
		assert.ok(existsSync(join(out, 'resources.rc')));
		assert.ok(existsSync(join(out, 'resources.h')));
		const header = readFileSync(join(out, 'resources.h'), 'utf8');
		assert.doesNotMatch(header, /kOptionalPlugin/);
		assert.match(header, /rapier-letters-/);
		assert.doesNotMatch(header, /rapier-ocr-|rapier-pdf-/);
	} finally {
		globalThis.fetch = originalFetch;
		rmSync(out, {recursive: true, force: true});
	}
});

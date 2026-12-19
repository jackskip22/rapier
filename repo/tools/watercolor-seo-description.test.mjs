// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {DOORS, llmsTxt} from '../door-worker.js';

const EXPECTED = 'Paint real watercolor in your browser with simulated fluid and painting studio. Free, no account, no ads. Use real pigments and watercolor techniques with spectral color mixing. Choose your canvas texture and export paintings with transparent backgrounds in multiple formats.';

test('/watercolor description matches his 7 Dec 15:37 words verbatim across DOORS and llmsTxt() with no semicolons', () => {
	assert.equal(EXPECTED.includes(';'), false);
	assert.equal(DOORS['/watercolor'].description, EXPECTED);
	assert.ok(llmsTxt().includes(EXPECTED));
});

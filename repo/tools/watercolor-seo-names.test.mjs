// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {DOORS} from '../door-worker.js';

test('/watercolor carries title "Free realistic watercolor painting online" and description opening with "Paint real watercolor in your browser"', () => {
	const wc = DOORS['/watercolor'];
	assert.equal(wc.title, 'Free realistic watercolor painting online | Rapier Watercolor');
	assert.equal(wc.h1, 'Realistic watercolor painting online');
	assert.match(wc.description, /^Paint real watercolor in your browser\b/);
});

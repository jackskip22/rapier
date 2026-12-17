// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {SYNC_UNAVAILABLE} from './sync-config.mjs';
import {PROVIDERS} from './sync-providers.mjs';
import {DOORS} from '../door-worker.js';

const DATE_PROMISE = /\b(?:january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec|monday|tuesday|wednesday|thursday|friday|saturday|sunday|tomorrow|next week|this week|tonight|\d{1,2}\s+(?:dec|jan)|202[6-9])\b/i;

test('public Sync and 1.3.0 availability copy quotes no ship date', () => {
	assert.doesNotMatch(SYNC_UNAVAILABLE, DATE_PROMISE);
	for (const [id, p] of Object.entries(PROVIDERS)) {
		assert.doesNotMatch(p.soon, DATE_PROMISE, id);
	}
	assert.doesNotMatch(DOORS['/notes'].description, DATE_PROMISE);
	assert.doesNotMatch(DOORS['/notes'].lead, DATE_PROMISE);
});

import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import {minimalHistorySplice} from '../kit/ledger/inverse-source.mjs';
import * as RapierLedger from '../kit/rapier-ledger.mjs';
import {declarations} from './check-satellite-support.mjs';

test('minimalHistorySplice backs off split surrogates, CRLF pairs, and multi-codepoint emoji graphemes', () => {
	const crlfA = 'alpha\r\nbeta';
	const crlfB = 'alpha\rX\nbeta';
	const crlfSplice = minimalHistorySplice(crlfA, crlfB);
	assert.equal(crlfA.slice(0, crlfSplice.pos) + crlfSplice.inserted + crlfA.slice(crlfSplice.pos + crlfSplice.removed.length), crlfB);
	assert.equal(crlfSplice.pos, 5);
	assert.equal(crlfSplice.removed, '\r\n');
	assert.equal(crlfSplice.inserted, '\rX\n');

	const crlfTailA = 'line\r\n';
	const crlfTailB = 'line\r\r\n';
	const crlfTail = minimalHistorySplice(crlfTailA, crlfTailB);
	assert.equal(crlfTail.pos, 4);
	assert.equal(crlfTail.removed, '');
	assert.equal(crlfTail.inserted, '\r');

	const crlfSufA = 'alpha\r\nbeta';
	const crlfSufB = 'alpha\rXbeta';
	const crlfSuf = minimalHistorySplice(crlfSufA, crlfSufB);
	assert.equal(crlfSuf.pos, 5);
	assert.equal(crlfSuf.removed, '\r\n');
	assert.equal(crlfSuf.inserted, '\rX');

	const emojiA = 'hi 👨‍👩‍👧‍👦 bye';
	const emojiB = 'hi 👨🏽‍👩‍👧‍👦 bye';
	const emojiSplice = minimalHistorySplice(emojiA, emojiB);
	assert.equal(emojiSplice.pos, 3);
	assert.equal(emojiSplice.removed, '👨‍👩‍👧‍👦');
	assert.equal(emojiSplice.inserted, '👨🏽‍👩‍👧‍👦');

	const flagA = 'go 🇦🇺 now';
	const flagB = 'go 🇦🇹 now';
	const flagSplice = minimalHistorySplice(flagA, flagB);
	assert.equal(flagSplice.pos, 3);
	assert.equal(flagSplice.removed, '🇦🇺');
	assert.equal(flagSplice.inserted, '🇦🇹');

	assert.equal(typeof RapierLedger.minimalHistorySplice, 'function');
	const engineSrc = readFileSync(new URL('../editor/engine.js', import.meta.url), 'utf8');
	const ctx = vm.createContext({RapierLedger});
	vm.runInContext(declarations(engineSrc, ['_rapierPrefixSuffixDiff']), ctx);
	assert.deepEqual(ctx._rapierPrefixSuffixDiff(emojiA, emojiB), emojiSplice);
	assert.deepEqual(ctx._rapierPrefixSuffixDiff(crlfA, crlfB), crlfSplice);
});

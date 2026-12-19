import assert from 'node:assert/strict';
import test from 'node:test';
import {productionParser} from './witnesses/_markdown-standard-lib.mjs';
import {
	_rapierFindLiteralHits,
	_rapierHiddenSourceRanges,
	_rapierPlanVisibleReplacement,
} from '../editor/visible-source.mjs';

test('visible-source maps cross-line inline marks and links across tab-indented list and blockquote lines without fallback drift', () => {
	const md = productionParser();

	const listEm = '- *open\n\tclose*';
	const emHidden = _rapierHiddenSourceRanges(listEm, md);
	assert.deepEqual(
		emHidden.map(r => [r.start, r.end, listEm.slice(r.start, r.end), r.kind]),
		[
			[2, 3, '*', 'mark'],
			[14, 15, '*', 'mark'],
		],
	);

	const listSpaced = '- *open\n\t  close*';
	const spacedHidden = _rapierHiddenSourceRanges(listSpaced, md);
	assert.deepEqual(
		spacedHidden.map(r => [r.start, r.end, listSpaced.slice(r.start, r.end), r.kind]),
		[
			[2, 3, '*', 'mark'],
			[16, 17, '*', 'mark'],
		],
	);

	const listDoubleTab = '- *open\n\t\tclose*';
	const doubleTabHidden = _rapierHiddenSourceRanges(listDoubleTab, md);
	assert.deepEqual(
		doubleTabHidden.map(r => [r.start, r.end, listDoubleTab.slice(r.start, r.end), r.kind]),
		[
			[2, 3, '*', 'mark'],
			[15, 16, '*', 'mark'],
		],
	);

	const listLink = '- [label\n\tmore](https://example.com)';
	const linkHidden = _rapierHiddenSourceRanges(listLink, md);
	assert.deepEqual(
		linkHidden.map(r => [r.start, r.end, listLink.slice(r.start, r.end), r.kind]),
		[
			[2, 3, '[', 'mark'],
			[14, 15, ']', 'mark'],
			[15, 36, '(https://example.com)', 'destination'],
		],
	);
	const starHits = _rapierFindLiteralHits(listEm, '*', Infinity, emHidden);
	assert.equal(starHits.hits.length, 0, 'hidden emphasis delimiters are excluded from visible hits');
	const urlPlan = _rapierPlanVisibleReplacement(listLink, [{start: 16, end: 35}], 'https://other.test', true, md);
	assert.equal(urlPlan.splices.length, 0, 'hidden link destination is refused for visible replacement');
	assert.equal(urlPlan.refused.length, 1);

	const quoteList = '> - **bold\n>\twords**';
	const quoteHidden = _rapierHiddenSourceRanges(quoteList, md);
	assert.deepEqual(
		quoteHidden.map(r => [r.start, r.end, quoteList.slice(r.start, r.end), r.kind]),
		[
			[4, 6, '**', 'mark'],
			[18, 20, '**', 'mark'],
		],
	);
});

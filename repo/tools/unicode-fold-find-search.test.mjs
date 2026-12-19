import assert from 'node:assert/strict';
import test from 'node:test';
import '../agent/markdown-server.mjs';
import {markdownParser} from '../spec/md-assets.mjs';
import {
	_rapierFindLiteralHits,
	_rapierFindFlexibleSeparatorHits,
	_rapierPlanVisibleReplacement,
} from '../editor/visible-source.mjs';
import {
	buildSearchIndex,
	search,
	confirmSearch,
	snippetFor,
} from '../notes/search.mjs';

test('Find matches NFC/NFD, Arabic and Hebrew marks and variants, German ss, and Turkish I with exact UTF-16 whole-grapheme offsets', () => {
	const parser = markdownParser();
	const doc = [
		'Cafe\u0301 and Café',
		'Straße and STRAẞE',
		'İstanbul and ışık and I\u0307stanbul',
		'مَرْحَبًا أَحْمَد في مَدْرَسَة مُوسَى وكتـاب مسؤول بئر',
		'שָׁלוֹם מֶלֶךְ בָּאָרֶץ',
		'किताब और かぎ',
	].join('\n');

	const cafeHits = _rapierFindLiteralHits(doc, 'cafe').hits;
	assert.equal(cafeHits.length, 2);
	assert.equal(doc.slice(cafeHits[0].start, cafeHits[0].end), 'Cafe\u0301');
	assert.equal(doc.slice(cafeHits[1].start, cafeHits[1].end), 'Café');

	const nfdQueryHits = _rapierFindLiteralHits(doc, 'Cafe\u0301').hits;
	assert.equal(nfdQueryHits.length, 2);

	const strasseHits = _rapierFindLiteralHits(doc, 'strasse').hits;
	assert.equal(strasseHits.length, 2);
	assert.equal(doc.slice(strasseHits[0].start, strasseHits[0].end), 'Straße');
	assert.equal(doc.slice(strasseHits[1].start, strasseHits[1].end), 'STRAẞE');

	const sharpQueryHits = _rapierFindLiteralHits(doc, 'straße').hits;
	assert.equal(sharpQueryHits.length, 2);

	const singleSOnStrasse = _rapierFindLiteralHits('Straße', 's').hits;
	assert.deepEqual(singleSOnStrasse, [{start: 0, end: 1}]);

	const istanbulHits = _rapierFindLiteralHits(doc, 'istanbul').hits;
	assert.equal(istanbulHits.length, 2);
	assert.equal(doc.slice(istanbulHits[0].start, istanbulHits[0].end), 'İstanbul');
	assert.equal(doc.slice(istanbulHits[1].start, istanbulHits[1].end), 'I\u0307stanbul');

	assert.deepEqual(_rapierFindLiteralHits(doc, 'ISIK').hits, [], 'the dotless ı is its own letter');
	const isikHits = _rapierFindLiteralHits(doc, 'ışık').hits;
	assert.equal(isikHits.length, 1);
	assert.equal(doc.slice(isikHits[0].start, isikHits[0].end), 'ışık');

	for (const [q, expected] of [
		['مرحبا', 'مَرْحَبًا'],
		['احمد', 'أَحْمَد'],
		['مدرسه', 'مَدْرَسَة'],
		['موسي', 'مُوسَى'],
		['كتاب', 'كتـاب'],
		['مسوول', 'مسؤول'],
		['بير', 'بئر'],
		['שלום', 'שָׁלוֹם'],
		['שלומ', 'שָׁלוֹם'],
		['מלכ', 'מֶלֶךְ'],
		['בארצ', 'בָּאָרֶץ'],
	]) {
		const hits = _rapierFindLiteralHits(doc, q).hits;
		assert.equal(hits.length, 1, q);
		assert.equal(doc.slice(hits[0].start, hits[0].end), expected, q);
	}

	assert.deepEqual(_rapierFindLiteralHits('किताब', 'क').hits, []);
	assert.deepEqual(_rapierFindLiteralHits('かぎ', 'かき').hits, []);

	const flex = _rapierFindFlexibleSeparatorHits('İstanbul_Straße', 'istanbul strasse');
	assert.equal(flex.hits.length, 1);
	assert.equal(flex.flexible, true);

	const plan = _rapierPlanVisibleReplacement(doc, cafeHits, 'Coffee', true, parser);
	assert.equal(plan.refused.length, 0);
	assert.equal(plan.splices.length, 2);
	assert.equal(plan.splices[0].removed, 'Cafe\u0301');
	assert.equal(plan.splices[1].removed, 'Café');
});

test('Notes search and snippets share the same Unicode fold across Arabic, Hebrew, German, Turkish, and NFC/NFD', () => {
	const texts = new Map([
		['ar.md', '# مَدْرَسَة الأَمَل\n\nقراءة كتـاب مُوسَى وأَحْمَد.\n'],
		['he.md', '# שָׁלוֹם עוֹלָם\n\nסיפור על מֶלֶךְ בָּאָרֶץ.\n'],
		['tr.md', '# İstanbul Rehberi\n\nSabah ışıkları.\n'],
		['de.md', '# Große Straße\n\nCafe\u0301 am Eck.\n'],
	]);
	const sidecar = {
		notes: Object.fromEntries([...texts.keys()].map((f, i) => [f, {modified: 100 - i}])),
		sections: [],
	};
	const index = buildSearchIndex(texts, sidecar);

	for (const [q, expectedFile, expectedSlice] of [
		['مدرسه الامل', 'ar.md', 'مَدْرَسَة'],
		['كتاب موسي', 'ar.md', 'كتـاب'],
		['שלומ', 'he.md', 'שָׁלוֹם'],
		['מלכ', 'he.md', 'מֶלֶךְ'],
		['istanbul', 'tr.md', 'İstanbul'],
		['ışıkları', 'tr.md', 'ışıkları'],
		['grosse strasse', 'de.md', 'Große'],
		['"grosse strasse"', 'de.md', 'Große Straße'],
		['"café am"', 'de.md', 'Cafe\u0301 am'],
	]) {
		const res = confirmSearch(search(index, q), texts).results;
		assert.deepEqual(res.map(r => r.file), [expectedFile], q);
		const note = index.notes.get(expectedFile);
		const snip = snippetFor(note, q, texts.get(expectedFile));
		assert.equal(snip.text.slice(snip.from, snip.to), expectedSlice, 'snippet for ' + q);
	}
});

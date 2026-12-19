// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {textTargets} from '../agent/text-surface.mjs';
import {ensureMarkdownParser} from '../spec/md-parser-runtime.mjs';

ensureMarkdownParser();

const fresh = async () => (await import('../agent/text-surface.mjs?fresh=' + Math.random())).textTargets;
const rows = outline => Array.from({length: outline.count}, (_, row) => outline.row(row));

let seed = 7;
const random = n => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
const pick = list => list[random(list.length)];
const WORDS = ['alpha', 'beta', 'gamma', 'delta', 'word', 'note', 'idea', 'Plan', 'x', 'éclair', '42'];
const LINES = [
	() => '# ' + pick(WORDS) + ' ' + pick(WORDS), () => '## ' + pick(WORDS), () => '### ' + pick(WORDS) + ' [link]',
	() => pick(WORDS) + ' ' + pick(WORDS) + ' ' + pick(WORDS) + '.', () => pick(WORDS) + ' ' + pick(WORDS),
	() => '- ' + pick(WORDS) + ' ' + pick(WORDS), () => '1. ' + pick(WORDS) + ' ' + pick(WORDS), () => '> ' + pick(WORDS) + ' ' + pick(WORDS),
	() => '===', () => '---', () => '```', () => '~~~ ' + pick(WORDS), () => '<div>', () => '<foo> ' + pick(WORDS),
	() => '[link]: /url ' + pick(WORDS), () => '[link]:', () => '  /url', () => "  'title " + pick(WORDS) + "'",
	() => '*[HTML]: ' + pick(WORDS), () => '[^1]: ' + pick(WORDS), () => pick(WORDS) + '[^1] ' + pick(WORDS),
	() => '    ' + pick(WORDS) + ' code', () => '| ' + pick(WORDS) + ' | b |', () => '|---|---|', () => '',  () => '', () => '',
	() => ': ' + pick(WORDS), () => '$$', () => pick(WORDS) + '  ', () => '#' + pick(WORDS),
];
const documentText = () => {
	const lines = [];
	if (random(4) === 0) lines.push('---', 'title: ' + pick(WORDS), '---');
	for (let i = 0, n = 8 + random(40); i < n; i++) lines.push(pick(LINES)());
	return lines.join(random(6) === 0 ? '\r\n' : '\n') + (random(2) ? '\n' : '');
};
const INSERTS = ['word', ' more', 'é', ', and', '', 'x', '-', ':', '"', "'", '(', '%', '=', '#', '`', '[', ']', '*', '|', '<', '\n', '  ', '1.', '-- '];
const edited = text => {
	const at = random(text.length + 1), cut = random(4) ? random(Math.min(6, text.length - at) + 1) : 0;
	return text.slice(0, at) + pick(INSERTS) + text.slice(at + cut);
};

test('the outline after a words-only edit is the one a fresh parse finds, over random documents and edits', async () => {
	let carried = 0, total = 0;
	for (let round = 0; round < 400; round++) {
		let text = documentText();
		textTargets(text).outline;
		for (let step = 0; step < 6; step++) {
			const next = edited(text);
			if (next === text) continue;
			const before = textTargets(text).outline, after = textTargets(next).outline;
			total++;
			if (after.titles === before.titles) carried++;
			const parse = await fresh();
			assert.deepEqual(rows(after), rows(parse(next).outline), JSON.stringify({text, next}));
			text = next;
		}
	}
	assert(carried > total / 20, `carried ${carried} of ${total}`);
});

test('a word changed in a 200 KiB book keeps the outline read before it', () => {
	const parts = [];
	for (let i = 0; parts.join('\n').length < 200 * 1024; i++) parts.push(i % 8 ? 'This is paragraph ' + i + ' with words.\n' : '## Part ' + i + '\n');
	const text = parts.join('\n'), before = textTargets(text).outline;
	const next = text.replace('This is paragraph 401 with', 'This is paragraph 401 now with');
	const after = textTargets(next).outline;
	assert.equal(after.titles, before.titles);
	assert.equal(after.count, before.count);
	const moved = before.starts.findIndex(start => start > text.indexOf('paragraph 401'));
	assert.equal(after.starts[moved], before.starts[moved] + 4);
	assert.equal(after.starts[moved - 1], before.starts[moved - 1]);
});

test('a page above the cache bound keeps its outline when read again and when a word changes', () => {
	const parts = [];
	for (let i = 0; parts.join('\n').length < 4.2 * 1024 * 1024; i++) parts.push(i % 8 ? 'This is paragraph ' + i + ' with words.\n' : '## Part ' + i + '\n');
	const text = parts.join('\n'), first = textTargets(text).outline;
	assert.equal(textTargets(text).outline, first);
	const next = text.replace('This is paragraph 90001 with', 'This is paragraph 90001 now with');
	assert.notEqual(next, text);
	const after = textTargets(next).outline;
	assert.equal(after.titles, first.titles);
	const moved = first.starts.findIndex(start => start > text.indexOf('paragraph 90001 '));
	assert.equal(after.starts[moved], first.starts[moved] + 4);
});

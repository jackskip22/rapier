import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import acorn from '../agent/vendor/acorn.mjs';
import {buildSearchIndex, confirmSearch, search, snippetFor} from './search.mjs';

function extractCopyText(source) {
	const ast = acorn.parse(source, {ecmaVersion: 'latest', sourceType: 'module'});
	for (const node of ast.body) {
		const decl = node.type === 'ExportNamedDeclaration' ? node.declaration : node;
		if (decl?.type === 'FunctionDeclaration' && decl.id?.name === 'copyText') {
			return source.slice(decl.start, decl.end);
		}
	}
	throw new Error('copyText declaration not found');
}

const searchSource = readFileSync(new URL('./search.mjs', import.meta.url), 'utf8');
const ctx = vm.createContext({});
const vmStringProto = vm.runInContext('String.prototype', ctx);
vm.runInContext(extractCopyText(searchSource), ctx);
const {copyText} = ctx;

function assertExactCodeUnits(actual, expected) {
	assert.equal(typeof actual, 'string');
	assert.equal(actual.length, expected.length);
	for (let i = 0; i < expected.length; i++) {
		assert.equal(actual.charCodeAt(i), expected.charCodeAt(i));
	}
	assert.equal(actual, expected);
}

test('copyText detaches without per-character Array split and preserves every UTF-16 sequence including surrogate pairs and lone surrogates', () => {
	let splitCalls = 0;
	const origSplit = vmStringProto.split;
	vmStringProto.split = function (...args) {
		if (args[0] === '') splitCalls++;
		return origSplit.apply(this, args);
	};
	try {
		const cases = [
			'',
			'a',
			'harbor',
			'twelvelength',
			'thirteenchars',
			'ASCII and Latin-1 café naïve résumé 0123456789',
			'😀🎉🚀🧭𝌆 astral surrogate pairs 🏳️‍🌈👨‍👩‍👧‍👦',
			'\uD800',
			'\uD9AB',
			'\uDBFF',
			'\uDC00',
			'\uDEAD',
			'\uDFFF',
			'\uDC00\uD800',
			'prefix-\uD800-middle-\uDC00-pair-\uD83D\uDE80-reversed-\uDE80\uD83D-tail-\uDBFF',
			'\0\u0001\r\n\t\u2028\u2029\uFEFF\uFFFD\uFFFF',
		];

		const backing = 'padding-'.repeat(4096) + cases.join('|') + '-suffix'.repeat(4096);
		let cursor = 'padding-'.length * 4096;
		for (const expected of cases) {
			assertExactCodeUnits(copyText(expected), expected);
			const sliced = backing.slice(cursor, cursor + expected.length);
			assertExactCodeUnits(copyText(sliced), expected);
			cursor += expected.length + 1;
		}

		for (let unit = 0; unit <= 0xFFFF; unit++) {
			const single = String.fromCharCode(unit);
			assert.equal(copyText(single).charCodeAt(0), unit);
			const framed = ('prefix-' + single + '-suffix-long-enough').slice(7, 8);
			const copied = copyText(framed);
			assert.equal(copied.length, 1);
			assert.equal(copied.charCodeAt(0), unit);
		}

		const allSurrogates = [];
		for (let unit = 0xD800; unit <= 0xDFFF; unit++) allSurrogates.push(String.fromCharCode(unit));
		const surrogateBlock = ('header-'.repeat(100) + allSurrogates.join('') + '-footer'.repeat(100))
			.slice(700, 700 + allSurrogates.length);
		const detachedBlock = copyText(surrogateBlock);
		assert.equal(detachedBlock.length, 2048);
		for (let i = 0; i < 2048; i++) {
			assert.equal(detachedBlock.charCodeAt(i), 0xD800 + i);
		}

		assert.equal(splitCalls, 0);
	} finally {
		vmStringProto.split = origSplit;
	}
});

test('copyText releases parent backing strings in V8 heap and preserves search index titles, tags, headings, excerpts and snippets', () => {
	const fnCode = JSON.stringify(extractCopyText(searchSource));
	const childCode = [
		"import vm from 'node:vm';",
		"const c = vm.createContext({});",
		"vm.runInContext(" + fnCode + ", c);",
		"globalThis.gc();",
		"const before = process.memoryUsage().heapUsed;",
		"const held = [];",
		"for (let i = 0; i < 160; i++) {",
		"  const huge = 'x'.repeat(524288) + '# Heading ' + i + ' \\uD83D\\uDE00 \\uD800 \\uDC00 tail';",
		"  held.push(c.copyText(huge.slice(524288, 524288 + 24)));",
		"}",
		"globalThis.gc(); globalThis.gc();",
		"const delta = process.memoryUsage().heapUsed - before;",
		"console.log(JSON.stringify({count: held.length, delta}));",
	].join('\n');

	const out = JSON.parse(execFileSync(process.execPath, ['--expose-gc', '--input-type=module', '-e', childCode], {
		cwd: new URL('../..', import.meta.url),
		encoding: 'utf8',
	}).trim());
	assert.equal(out.count, 160);
	assert.ok(out.delta < 12000000, 'expected parent strings to be collected, delta=' + out.delta);

	const noteText = '---\ntags:\n  - harbor-\uD83E\uDDED\n---\n\n# Beacon \uD83D\uDD26 \uD800\n\n## Subhead \uDC00\n\nLantern bearing steady across the harbor channel \uD83D\uDEA2.\n';
	const texts = new Map([['beacon.md', noteText]]);
	const idx = buildSearchIndex(texts, {notes: {'beacon.md': {id: 'n:1', modified: 100}}});
	const stored = idx.notes.get('beacon.md');
	assertExactCodeUnits(stored.title, 'Beacon \uD83D\uDD26 \uD800');
	assert.ok(stored.headings.some(h => h.text === 'Subhead \uDC00'));
	assertExactCodeUnits(stored.tags[0], 'harbor-\uD83E\uDDED');

	const ans = confirmSearch(search(idx, 'lantern'), texts);
	assert.equal(ans.results.length, 1);
	assert.equal(ans.results[0].file, 'beacon.md');
	const snip = snippetFor(stored, 'lantern', noteText);
	assert.ok(snip.text.includes('Lantern bearing'));
});

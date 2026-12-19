import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {runInNewContext} from 'node:vm';
import acorn from '../agent/vendor/acorn.mjs';
import {RAPIER_HIGHLIGHT_COLORS} from '../agent/markdown-spec.mjs';
import {editorAcceptanceParser} from './witnesses/_exactness-browser-parser.mjs';
import {rng, minimizeSequence} from './witnesses/_proving-ground.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const name = '_rapierExpandWholeRunMarks';

async function owner(engine) {
	if (!engine) return (await import(pathToFileURL(resolve(root, 'editor/inline-source.mjs'))))[name];
	const path = typeof engine === 'string' ? resolve(engine) : resolve(root, 'editor/engine.js');
	const source = readFileSync(path, 'utf8'), declarations = [];
	const visit = node => {
		if (!node || typeof node !== 'object') return;
		if (node.type === 'FunctionDeclaration' && node.id?.name === name)
			declarations.push(source.slice(node.start, node.end));
		for (const value of Object.values(node)) {
			if (Array.isArray(value)) value.forEach(visit);
			else if (value?.type) visit(value);
		}
	};
	visit(acorn.parse(source, {ecmaVersion: 'latest', sourceType: 'script'}));
	assert.equal(declarations.length, 1, 'one current whole-run owner');
	return runInNewContext(`'use strict';\n(${declarations[0]})`, {RAPIER_HIGHLIGHT_COLORS}, {timeout: 1000});
}

function boundaries(text) {
	const result = [0];
	for (const character of text) result.push(result[result.length - 1] + character.length);
	return result;
}

function invoke(expand, raw, start, end) {
	const actual = expand(raw, start, end);
	return {start: actual.start, end: actual.end, text: actual.text};
}

function checkBounds(expand, row) {
	const actual = invoke(expand, row.raw, row.start, row.end);
	assert.ok(Number.isSafeInteger(actual.start) && Number.isSafeInteger(actual.end), 'integer source bounds');
	assert.ok(0 <= actual.start && actual.start <= row.start && row.end <= actual.end && actual.end <= row.raw.length,
		'bounds enclose the valid input selection and remain within source');
	const scalar = boundaries(row.raw);
	assert.ok(scalar.includes(actual.start) && scalar.includes(actual.end), 'whole Unicode scalars at both endpoints');
	assert.equal(actual.text, row.raw.slice(actual.start, actual.end), 'text is the exact source slice');
	assert.deepEqual(invoke(expand, row.raw, actual.start, actual.end), actual, 'expansion reaches a fixed point');
	return actual;
}

function checkExact(expand, row) {
	assert.deepEqual(checkBounds(expand, row), row.expected, row.name || 'constructed whole-run syntax');
}

const marks = [
	{name: 'emphasis-star', open: '*', close: '*', family: '*'},
	{name: 'emphasis-underscore', open: '_', close: '_', family: '_'},
	{name: 'strong-star', open: '**', close: '**', family: '*'},
	{name: 'strong-underscore', open: '__', close: '__', family: '_'},
	{name: 'strike', open: '~~', close: '~~', family: '~'},
	{name: 'underline', open: '++', close: '++', family: '+'},
	{name: 'highlight', open: '==', close: '==', family: '='},
	...Object.entries(RAPIER_HIGHLIGHT_COLORS).map(([color, marker]) =>
		({name: `highlight-${color}`, open: '==' + marker, close: '==', family: '='})),
	{name: 'link', open: '[', close: '](https://example.invalid/path)', family: 'link'},
];
const code = [
	{name: 'code-one', open: '`', close: '`', family: '`'},
	{name: 'code-two', open: '``', close: '``', family: '`'},
];

function legalChain(chain) {
	if (chain.filter(mark => mark.family === 'link').length > 1) return false;
	return chain.every((mark, index) => (!index || chain[index - 1].family !== mark.family) &&
		(mark.family !== '`' || index === 0));
}

function construct(chain, text, context = 0) {
	let raw = text, start = 0, end = text.length;
	for (const mark of chain) {
		raw = mark.open + raw + mark.close;
		start += mark.open.length; end += mark.open.length;
	}
	const target = raw;
	const prefix = context === 0 ? '' : context === 1 ? 'left ' : '~~left ';
	const suffix = context === 0 ? '' : context === 1 ? ' right' : ' right~~';
	return {raw: prefix + raw + suffix, start: prefix.length + start, end: prefix.length + end,
		expected: {start: prefix.length, end: prefix.length + target.length, text: target}};
}

function checkConstruction(expand, chain, text, context) {
	assert.ok(legalChain(chain), 'constructor only emits its declared legal nesting domain');
	const row = construct(chain, text, context);
	checkExact(expand, row);
	checkExact(expand, {...row, start: row.expected.start});
	checkExact(expand, {...row, end: row.expected.end});
	checkExact(expand, {...row, start: row.expected.start, end: row.expected.end});
	const scalar = boundaries(text);
	if (scalar.length > 3) {
		const start = row.start + scalar[1], end = row.start + scalar[scalar.length - 2];
		checkExact(expand, {raw: row.raw, start, end, expected: {start, end, text: row.raw.slice(start, end)}});
	}
	return row;
}

function randomChain(random) {
	const chain = random.bool() ? [random.pick(code)] : [];
	for (let count = random.int(1, 7); count > 0; count--) {
		const candidates = marks.filter(mark => legalChain([...chain, mark]));
		chain.push(random.pick(candidates));
	}
	return chain;
}

async function shrinkConstruction(expand, chain, text, context) {
	const reduced = await minimizeSequence(chain, candidate => {
		if (!legalChain(candidate)) return false;
		try { checkConstruction(expand, candidate, text, context); return false; } catch (_) { return true; }
	});
	const leaf = await minimizeSequence(Array.from(text), candidate => {
		if (!candidate.length) return false;
		try { checkConstruction(expand, reduced.value, candidate.join(''), context); return false; } catch (_) { return true; }
	});
	return {chain: reduced.value.map(mark => mark.name), text: leaf.value.join(''), context,
		fixture: construct(reduced.value, leaf.value.join(''), context)};
}

async function shrinkBounds(expand, row) {
	const scalars = Array.from(row.raw), limits = boundaries(row.raw);
	const selected = scalars.map((text, index) => ({text, selected: limits[index] >= row.start && limits[index] < row.end}));
	const assemble = list => {
		let raw = '', start = null, end = null;
		for (const item of list) {
			if (item.selected && start == null) start = raw.length;
			raw += item.text;
			if (item.selected) end = raw.length;
		}
		return {raw, start: start ?? 0, end: end ?? 0};
	};
	const result = await minimizeSequence(selected, candidate => {
		try { checkBounds(expand, assemble(candidate)); return false; } catch (_) { return true; }
	});
	return assemble(result.value);
}

export async function checkInlineSource({engine = false} = {}) {
	const started = performance.now(), implementation = await owner(engine), parser = editorAcceptanceParser();
	const rules = parser.inline.ruler.__rules__.map(({name, enabled, fn}) => ({name, enabled, fn}));
	const parserKeys = Reflect.ownKeys(parser), statePush = parser.inline.State.prototype.push, tokenize = parser.inline.tokenize;
	const helpers = Object.freeze({parseLinkDestination: parser.helpers.parseLinkDestination,
		parseLinkTitle: parser.helpers.parseLinkTitle});
	const expand = (raw, start, end) => implementation(raw, start, end, helpers);
	let helperChecks = 0;
	for (const destination of ['a(b(c)d)e', 'a\\)b', 'a\\(b', '<a(b)c>', '<>']) {
		const result = parser.helpers.parseLinkDestination(destination, 0, destination.length);
		assert.ok(result.ok, 'valid destination helper fixture');
		assert.equal(result.pos, destination.length, 'destination helper returns the complete lexical end');
		helperChecks++;
	}
	for (const title of ['"a)b(c)"', "'a)b(c)'", '(a\\)b)', '"a\nb"']) {
		const result = parser.helpers.parseLinkTitle(title, 0, title.length);
		assert.ok(result.ok, 'valid title helper fixture');
		assert.equal(result.pos, title.length, 'title helper returns the complete lexical end');
		helperChecks++;
	}
	const vectors = JSON.parse(readFileSync(resolve(root, 'tools/vectors/inline-source-a2.json'), 'utf8'));
	let literal = 0, enumerated = 0, generated = 0, bounded = 0;
	for (const row of vectors.cases) { checkExact(expand, Object.freeze(row)); literal++; }
	for (const inner of [...marks, ...code]) for (const outer of marks) {
		const chain = [inner, outer];
		if (!legalChain(chain)) continue;
		for (const text of ['word', '😀é漢字', 'two words']) for (const context of [0, 1, 2]) {
			checkConstruction(expand, chain, text, context); enumerated++;
		}
	}
	const random = rng(vectors.seed);
	for (let index = 0; index < 1500; index++) {
		const chain = randomChain(random), text = random.pick(['word', '😀é漢字', 'two words', 'étiquette', 'a\r\nb']);
		const context = random.int(0, 2);
		try { checkConstruction(expand, chain, text, context); }
		catch (error) {
			throw new Error(`inline seed ${vectors.seed}, case ${index}, reduced ${JSON.stringify(await shrinkConstruction(expand, chain, text, context))}`, {cause: error});
		}
		generated++;
	}
	const alphabet = ['a', 'b', '*', '_', '~', '+', '=', '[', ']', '(', ')', '`', '\\', ' ', '\n', '\r', '😀', '🟢', 'é', '漢'];
	for (let index = 0; index < 3000; index++) {
		const raw = Array.from({length: random.int(0, 80)}, () => random.pick(alphabet)).join('');
		const scalar = boundaries(raw), startIndex = random.int(0, scalar.length - 1), endIndex = random.int(startIndex, scalar.length - 1);
		const row = {raw, start: scalar[startIndex], end: scalar[endIndex]};
		try { checkBounds(expand, row); }
		catch (error) {
			throw new Error(`inline bounds seed ${vectors.seed}, case ${index}, reduced ${JSON.stringify(await shrinkBounds(expand, row))}`, {cause: error});
		}
		bounded++;
	}
	for (const row of vectors.deficiencies) { checkExact(expand, row); literal++; }
	const additions = JSON.parse(readFileSync(resolve(root, 'tools/vectors/inline-source-a3.json'), 'utf8'));
	const contextRows = new Set(['code span excludes link', 'long code span excludes link',
		'inline HTML attribute excludes link', 'image label is not a link label']);
	const contextObservations = [];
	for (const row of additions) {
		if (contextRows.has(row.name)) contextObservations.push({name: row.name,
			actual: checkBounds(expand, row), expected: row.expected});
		else { checkExact(expand, row); literal++; }
	}
	let mappedCases = 0;
	for (const count of [0, 1, 2, 7, 64, 257]) {
		const prefix = '😀 before\r\n'.repeat(count), text = '[word](a(b)c\r\n "a)b")', raw = prefix + text + '\r\nafter';
		checkExact(expand, {raw, start: prefix.length + 1, end: prefix.length + 5,
			expected: {start: prefix.length, end: prefix.length + text.length, text}});
		mappedCases++;
	}
	const repeated = '[word](a(b)c)\r\n'.repeat(512), selected = repeated.lastIndexOf('[word]');
	checkExact(expand, {raw: repeated, start: selected + 1, end: selected + 5,
		expected: {start: selected, end: selected + 13, text: '[word](a(b)c)'}});
	mappedCases++;
	let alternatingCalls = 0;
	for (let index = 0; index < 8; index++) {
		const calls = [], observedHelpers = Object.freeze(Object.fromEntries(Object.entries(helpers).map(([name, fn]) =>
			[name, (...args) => { calls.push(name); return fn(...args); }])));
		const raw = '[word](target "a)b")';
		const actual = implementation(raw, 1, 5, observedHelpers);
		assert.deepEqual({start: actual.start, end: actual.end, text: actual.text}, {start: 0, end: raw.length, text: raw});
		assert.deepEqual(calls, ['parseLinkDestination', 'parseLinkTitle'], 'the explicit helpers own both lexical endpoints');
		checkExact(expand, {raw: '\\[word](a(b)c)', start: 2, end: 6, expected: {start: 2, end: 6, text: 'word'}});
		checkExact(expand, {raw: '[word](a(b)c)', start: 1, end: 5, expected: {start: 0, end: 13, text: '[word](a(b)c)'}});
		alternatingCalls += 3;
	}
	assert.deepEqual(parser.inline.ruler.__rules__.map(({name, enabled, fn}) => ({name, enabled, fn})), rules,
		'copy never replaces the parser or changes its enabled grammar');
	assert.deepEqual(Reflect.ownKeys(parser), parserKeys, 'copy does not publish parser state');
	assert.equal(parser.inline.State.prototype.push, statePush, 'copy never changes the State prototype');
	assert.equal(parser.inline.tokenize, tokenize, 'copy never replaces the shared tokenizer');
	const input = Object.freeze({raw: '**word**', start: 2, end: 6});
	const expected = invoke(expand, input.raw, input.start, input.end);
	const dirty = expand(input.raw, input.start, input.end); dirty.start = 99; dirty.text = 'changed';
	invoke(expand, 'unrelated', 1, 3);
	assert.deepEqual(invoke(expand, input.raw, input.start, input.end), expected, 'no retained selection state');
	return {law: 'whole-inline-source', owner: engine ? 'engine' : 'satellite', literal, enumerated,
		generated, bounded, helperChecks, mappedCases, alternatingCalls, strict: true, seed: vectors.seed,
		strictScope: 'A2 source completion and parser destination/title helpers; context admission remains a separate finding',
		contextObservations, wallMs: Math.round(performance.now() - started)};
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const arg = process.argv.find(value => value.startsWith('--engine='));
	console.log(JSON.stringify(await checkInlineSource({engine: arg ? arg.slice(9) : process.argv.includes('--engine')})));
}

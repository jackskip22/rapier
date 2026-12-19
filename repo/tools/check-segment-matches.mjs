import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {runInNewContext} from 'node:vm';
import acorn from '../agent/vendor/acorn.mjs';
import {rng, minimizeSequence} from './witnesses/_proving-ground.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const names = ['_rapierBodySegmentSpans', '_rapierStableBlockIdentityKey',
	'_rapierProvenSegmentMatches', '_rapierSplicedSegmentMatches'];

async function owner(engine) {
	if (!engine) return import(pathToFileURL(resolve(root, 'editor/segment-matches.mjs')));
	const path = typeof engine === 'string' ? resolve(engine) : resolve(root, 'editor/engine.js');
	const source = readFileSync(path, 'utf8'), declarations = new Map();
	const visit = node => {
		if (!node || typeof node !== 'object') return;
		if (node.type === 'FunctionDeclaration' && names.includes(node.id?.name)) {
			assert.ok(!declarations.has(node.id.name), `duplicate owner ${node.id.name}`);
			declarations.set(node.id.name, source.slice(node.start, node.end));
		}
		for (const value of Object.values(node)) {
			if (Array.isArray(value)) value.forEach(visit);
			else if (value?.type) visit(value);
		}
	};
	visit(acorn.parse(source, {ecmaVersion: 'latest', sourceType: 'script'}));
	assert.equal(declarations.size, names.length, 'extract all four original owners');
	return runInNewContext(`'use strict';\n${[...declarations.values()].join('\n')}\n({${names.join(',')}})`, {}, {timeout: 1000});
}

function freeze(value) {
	if (value && typeof value === 'object' && !Object.isFrozen(value)) {
		Reflect.ownKeys(value).forEach(key => freeze(value[key]));
		Object.freeze(value);
	}
	return value;
}

const entries = value => value === null ? null : Array.from(value, ([index, id]) => [index, id]);
const plain = value => JSON.parse(JSON.stringify(value));
const snapshot = value => JSON.stringify({value, prefix: value?._rapierPrefix});

function sameValue(a, b) { return a.raw === b.raw; }

function longestCandidates(before, after) {
	const candidates = [];
	for (let next = 0; next < after.length; next++) {
		const old = before.map((row, index) => sameValue(row, after[next]) ? index : -1).filter(index => index >= 0);
		if (old.length === 1 && after.filter(row => sameValue(row, after[next])).length === 1)
			candidates.push({old: old[0], next});
	}
	let length = 0;
	for (let mask = 0; mask < 2 ** candidates.length; mask++) {
		let previous = -1, count = 0, increasing = true;
		for (let index = 0; index < candidates.length; index++) {
			if (!(mask & 2 ** index)) continue;
			if (candidates[index].old <= previous) { increasing = false; break; }
			previous = candidates[index].old;
			count++;
		}
		if (increasing) length = Math.max(length, count);
	}
	return {candidates, length};
}

function checkSubsequence(api, before, after) {
	freeze(before); freeze(after);
	const input = snapshot([before, after]);
	const expected = longestCandidates(before, after);
	const result = entries(api._rapierProvenSegmentMatches(before, after));
	assert.equal(result.length, expected.length, 'maximum admissible reuse length');
	let old = -1, next = -1;
	const reused = new Set();
	for (const [index, id] of result) {
		const at = before.findIndex(row => row.id === id);
		assert.ok(index > next && at > old, 'old and new order both increase');
		assert.ok(expected.candidates.some(row => row.old === at && row.next === index), 'only unique equal-value candidates');
		assert.ok(!reused.has(id), 'identity never reused twice');
		reused.add(id); old = at; next = index;
	}
	assert.equal(snapshot([before, after]), input, 'observation leaves inputs exact');
	return result;
}

function smallSequences(alphabet, limit) {
	const result = [[]];
	let level = [[]];
	for (let depth = 1; depth <= limit; depth++) {
		level = level.flatMap(value => alphabet.map(letter => [...value, letter]));
		result.push(...level);
	}
	return result;
}

const sequenceBlocks = sequence => sequence.map((raw, index) => ({id: 100 + index, type: 'paragraph', raw}));

function scalarBoundaries(text) {
	const result = [0];
	for (const character of text) result.push(result[result.length - 1] + character.length);
	return result;
}

function projectRuns(body) {
	const rows = [], spans = [];
	let previousEnd = 0;
	for (const match of body.matchAll(/[^\r\n]+/g)) {
		rows.push({id: 700 + rows.length, type: match[0].startsWith('# ') ? 'heading' : 'paragraph',
			raw: match[0], leading: body.slice(previousEnd, match.index)});
		spans.push({start: match.index, end: match.index + match[0].length});
		previousEnd = match.index + match[0].length;
	}
	rows._rapierPrefix = body.slice(0, spans[0]?.start ?? body.length);
	return {rows, spans};
}

function transportFixture(fixture) {
	const beforeProjection = projectRuns(fixture.body);
	const before = beforeProjection.rows;
	before.forEach((row, index) => { row.id = 1000 + index; });
	let source = fixture.frontmatter + fixture.body;
	let frontmatter = fixture.frontmatter;
	const tape = Array.from({length: source.length}, () => null);
	beforeProjection.spans.forEach((span, index) => {
		for (let unit = span.start; unit < span.end; unit++)
			tape[frontmatter.length + unit] = {block: index, unit: unit - span.start};
	});
	for (const edit of fixture.edits) {
		assert.equal(source.slice(edit.pos, edit.pos + edit.removed.length), edit.removed, 'splice removes the actual current source');
		if (edit.removed === edit.inserted) continue;
		const boundaries = scalarBoundaries(source);
		assert.ok(boundaries.includes(edit.pos) && boundaries.includes(edit.pos + edit.removed.length), 'splice endpoints are scalar boundaries');
		source = source.slice(0, edit.pos) + edit.inserted + source.slice(edit.pos + edit.removed.length);
		tape.splice(edit.pos, edit.removed.length, ...Array(edit.inserted.length).fill(null));
		if (edit.frontmatter != null) frontmatter = edit.frontmatter;
	}
	assert.ok(source.startsWith(frontmatter), 'explicit frontmatter owner matches source');
	const afterProjection = projectRuns(source.slice(frontmatter.length));
	const expected = [];
	afterProjection.spans.forEach((span, index) => {
		const start = span.start + frontmatter.length, end = span.end + frontmatter.length;
		const provenance = tape.slice(start, end), first = provenance[0];
		if (!first || first.unit !== 0) return;
		const old = before[first.block], next = afterProjection.rows[index];
		if (provenance.length !== old.raw.length || !sameValue(old, next)) return;
		if (provenance.every((unit, offset) => unit?.block === first.block && unit.unit === offset))
			expected.push([index, old.id]);
	});
	return {before, after: afterProjection.rows, prefix: before._rapierPrefix,
		edits: fixture.edits.map(({pos, removed, inserted}) => ({pos, removed, inserted})),
		offsets: {before: fixture.frontmatter.length, after: frontmatter.length}, expected};
}

function checkTransport(api, fixture) {
	const data = transportFixture(fixture);
	freeze(data.before); freeze(data.after); freeze(data.edits); freeze(data.offsets);
	const before = [snapshot(data.before), snapshot(data.after), snapshot(data.edits), snapshot(data.offsets)];
	const actual = entries(api._rapierSplicedSegmentMatches(data.before, data.after, data.prefix, data.edits, data.offsets));
	assert.deepEqual(actual, data.expected, 'reuse exactly the unchanged source-unit runs at transported positions');
	assert.deepEqual([snapshot(data.before), snapshot(data.after), snapshot(data.edits), snapshot(data.offsets)], before, 'transport observes frozen source facts');
	return actual;
}

function randomTransport(random) {
	const eol = random.pick(['\n', '\r\n', '\r']);
	const raw = ['alpha', 'beta', '😀é', '漢字', '# Head', 'same'];
	const blocks = Array.from({length: random.int(1, 7)}, () => random.pick(raw));
	const body = eol.repeat(random.int(0, 2)) + blocks.join(eol.repeat(2)) + eol.repeat(random.int(0, 2));
	const frontmatter = random.bool() ? '---\ntitle: old\n---\n' : '';
	const edits = [];
	let source = frontmatter + body, currentFrontmatter = frontmatter;
	for (let count = random.int(1, 5); count > 0; count--) {
		if (frontmatter && random.int(0, 5) === 0) {
			const replacement = random.pick(['---\ntitle: new longer\n---\n', '---\na: b\n---\n']);
			edits.push({pos: 0, removed: currentFrontmatter, inserted: replacement, frontmatter: replacement});
			source = replacement + source.slice(currentFrontmatter.length);
			currentFrontmatter = replacement;
			continue;
		}
		const boundaries = scalarBoundaries(source.slice(currentFrontmatter.length)).map(value => value + currentFrontmatter.length);
		const at = random.int(0, boundaries.length - 1), to = Math.min(boundaries.length - 1, at + random.int(0, 5));
		const pos = boundaries[at], removed = source.slice(pos, boundaries[to]);
		const inserted = random.pick(['', 'x', '🙂', eol + eol + 'new' + eol + eol, '# ', removed]);
		edits.push({pos, removed, inserted});
		source = source.slice(0, pos) + inserted + source.slice(pos + removed.length);
	}
	return {frontmatter, body, edits};
}

async function shrinkTransport(api, fixture) {
	let value = fixture;
	for (let length = 0; length < value.edits.length; length++) {
		const candidate = {...value, edits: value.edits.slice(0, length)};
		try { checkTransport(api, candidate); }
		catch (_) { value = candidate; break; }
	}
	return value;
}

export async function checkSegmentMatches({engine = false} = {}) {
	const started = performance.now(), api = await owner(engine);
	const vectors = JSON.parse(readFileSync(resolve(root, 'tools/vectors/segment-matches-a2.json'), 'utf8'));
	let literal = 0, exhaustive = 0, generated = 0, transport = 0, spans = 0;
	for (const row of vectors.cases) {
		let actual;
		if (row.kind === 'spans') actual = plain(api._rapierBodySegmentSpans(freeze(row.rows), row.prefix));
		else if (row.kind === 'key') actual = api._rapierStableBlockIdentityKey(freeze(row.block));
		else if (row.kind === 'proven') actual = entries(api._rapierProvenSegmentMatches(freeze(row.before), freeze(row.after)));
		else if (row.kind === 'spliced') {
			row.after._rapierPrefix = row.afterPrefix;
			actual = entries(api._rapierSplicedSegmentMatches(freeze(row.before), freeze(row.after), row.prefix,
				freeze(row.edits), freeze(row.offsets)));
		} else throw new Error(`unknown vector kind ${row.kind}`);
		assert.deepEqual(actual, row.expected, row.name);
		literal++;
	}
	const sequences = smallSequences(['A', 'B', 'C'], 4);
	for (const before of sequences) for (const after of sequences) {
		checkSubsequence(api, sequenceBlocks(before), sequenceBlocks(after));
		exhaustive++;
	}
	const random = rng(vectors.seed);
	for (let index = 0; index < 1000; index++) {
		const before = Array.from({length: random.int(0, 9)}, () => random.pick(['A', 'B', 'C', '😀', 'é', 'é', '漢字', 'D']));
		const after = Array.from({length: random.int(0, 9)}, () => random.pick(['A', 'B', 'C', '😀', 'é', 'é', '漢字', 'D']));
		try { checkSubsequence(api, sequenceBlocks(before), sequenceBlocks(after)); }
		catch (error) {
			const reducedBefore = await minimizeSequence(before, candidate => {
				try { checkSubsequence(api, sequenceBlocks(candidate), sequenceBlocks(after)); return false; } catch (_) { return true; }
			});
			const reducedAfter = await minimizeSequence(after, candidate => {
				try { checkSubsequence(api, sequenceBlocks(reducedBefore.value), sequenceBlocks(candidate)); return false; } catch (_) { return true; }
			});
			throw new Error(`segment seed ${vectors.seed}, case ${index}, reduced ${JSON.stringify({before: reducedBefore.value, after: reducedAfter.value})}`, {cause: error});
		}
		generated++;
	}
	for (let index = 0; index < 750; index++) {
		const fixture = randomTransport(random);
		try { checkTransport(api, fixture); }
		catch (error) { throw new Error(`transport seed ${vectors.seed}, case ${index}, reduced ${JSON.stringify(await shrinkTransport(api, fixture))}`, {cause: error}); }
		transport++;
		const {before, prefix} = transportFixture(fixture);
		let text = prefix;
		const expected = before.map((row, at) => {
			if (at) text += row.leading;
			const start = text.length;
			text += row.raw;
			return {id: row.id, start, end: text.length};
		});
		assert.deepEqual(plain(api._rapierBodySegmentSpans(freeze(before), prefix)), expected, 'spans name exact constructed source slices');
		spans++;
	}
	for (const fixture of vectors.transport) { checkTransport(api, fixture); transport++; }
	const first = freeze(sequenceBlocks(['A', 'B'])), second = freeze(sequenceBlocks(['B', 'A']));
	const expected = entries(api._rapierProvenSegmentMatches(first, second));
	const dirty = api._rapierProvenSegmentMatches(first, second); dirty.clear(); dirty.set(99, 123);
	api._rapierProvenSegmentMatches(freeze(sequenceBlocks(['C'])), freeze(sequenceBlocks(['D'])));
	assert.deepEqual(entries(api._rapierProvenSegmentMatches(first, second)), expected, 'no retained correspondence state');
	const bodyResult = api._rapierBodySegmentSpans(first, ''); bodyResult[0].start = 500;
	assert.equal(api._rapierBodySegmentSpans(first, '')[0].start, 0, 'span records are independently allocated');
	const unchanged = api._rapierSplicedSegmentMatches(first, first, '', Object.freeze([]));
	unchanged.clear(); unchanged.set(99, 123);
	api._rapierSplicedSegmentMatches(second, Object.freeze([]), '', Object.freeze([]));
	assert.deepEqual(entries(api._rapierSplicedSegmentMatches(first, first, '', Object.freeze([]))), [[0, 100], [1, 101]],
		'no retained splice correspondence state');
	return {law: 'segment-correspondence', owner: engine ? 'engine' : 'satellite', literal, exhaustive,
		generated, transport, spans, seed: vectors.seed, wallMs: Math.round(performance.now() - started)};
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const arg = process.argv.find(value => value.startsWith('--engine='));
	console.log(JSON.stringify(await checkSegmentMatches({engine: arg ? arg.slice(9) : process.argv.includes('--engine')})));
}

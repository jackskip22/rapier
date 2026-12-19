import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
const read = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8');

function extractFunction(source, name) {
	const start = source.indexOf('function ' + name + '(');
	assert.notEqual(start, -1, name + ' is missing');
	let depth = 0, seen = false;
	for (let i = source.indexOf('{', start); i < source.length; i++) {
		const ch = source[i];
		if (ch === '{') { depth++; seen = true; }
		else if (ch === '}') {
			depth--;
			if (seen && depth === 0) return source.slice(start, i + 1);
		}
	}
	throw new Error(name + ' did not close');
}

function load(source, name) {
	return new Function(extractFunction(source, name) + '\nreturn ' + name + ';')();
}

const door = read('draw/door.js');
const route = load(door, '_rapierExternalFileRoute');
const nameOf = load(door, '_nativeIntakeDocumentName');
const engine = read('editor/engine.js');
const kindOf = new Function(
	['_extOf', '_classifyDocKind', '_rapierIntakeDocKind'].map(name => extractFunction(engine, name)).join('\n') +
	'\nreturn _rapierIntakeDocKind;',
)();
const fixture = readFileSync(new URL('./fixtures/android-external-plain.txt', import.meta.url));

test('an external file opens in the editor unless Start in Notes', () => {
	assert.equal(route('editor', true), 'editor');
	assert.equal(route('paint', true), 'editor');
	assert.equal(route('notes', true), 'notes');
	assert.equal(route('editor', false), null);
	assert.equal(route('notes', false), null);
	assert.equal(route(undefined, true), 'editor');
});

test('a plain-text name is not rewritten to Markdown', () => {
	assert.equal(nameOf('report.txt', 'text/plain'), 'report.txt');
	assert.equal(nameOf('  notes.txt  ', 'text/plain'), 'notes.txt');
	assert.equal(nameOf('', 'text/plain'), 'shared.txt');
	assert.equal(nameOf('   ', 'text/plain'), 'shared.txt');
	assert.equal(nameOf('', 'text/markdown'), 'shared');
	assert.equal(nameOf('shared.md', 'text/plain'), 'shared.md');
	assert.equal(kindOf('report.txt', 'text/plain'), 'text');
	assert.equal(kindOf('shared.txt', 'text/plain'), 'text');
	assert.equal(kindOf('shared', 'text/plain'), 'text');
	assert.equal(kindOf('notes.md', 'text/plain'), 'markdown');
	assert.equal(fixture.includes(Buffer.from('Synthetic fixture')), true);
	assert.equal(fixture.at(-1), 0x0a);
});

test('the page waits for a pending file and does not invent shared.md', () => {
	const platform = read('shell/platform.js');
	const engineSource = read('editor/engine.js');
	const notes = read('notes/notes.js');
	const draw = read('draw/draw.js');
	assert.equal(platform.includes("message.name || 'shared.md'"), false);
	assert.match(engineSource, /hasPendingBoot\(\);\n[^\n]*\n\t\tconst initial = await \(pending \? Promise\.race\(\[platform\.files\.takeBoot\(\)/);
	assert.match(notes, /_rapierExternalFileRoute/);
	assert.match(draw, /_rapierDrawDoorYielded/);
	assert.equal(read('android/app/src/main/java/app/rapier/RapierDocuments.kt').includes('name.ifBlank { "shared.md" }'), false);
	assert.equal(read('android/app/src/main/java/app/rapier/RapierShareIntake.kt').includes('NativeShareInbox.Input("shared.md", "text/plain")'), false);
});

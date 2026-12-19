import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
const read = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8');

function extractFunction(source, name) {
	const start = source.search(new RegExp('(async )?function ' + name + '\\('));
	assert.notEqual(start, -1, name + ' is missing');
	let depth = 0, seen = false;
	for (let i = source.indexOf('{', start); i < source.length; i++) {
		const ch = source[i];
		if (ch === '{') { depth++; seen = true; }
		else if (ch === '}') { depth--; if (seen && depth === 0) return source.slice(start, i + 1); }
	}
	throw new Error(name + ' did not close');
}

function engineNew(runtime) {
	const made = [];
	const fn = new Function('_rapierBootstrapRuntime', 'rapierNewDocument', '_rapierDocumentNameIsAdmissible',
		extractFunction(read('editor/engine.js'), '_rapierHostNewDocument') + '\nreturn _rapierHostNewDocument;')(
		runtime, name => { made.push(name); return Promise.resolve(true); }, () => true);
	return {fn, made};
}

test('the host New runs once the page has started', async () => {
	const runtime = {complete: true, failed: false}, {fn, made} = engineNew(runtime);
	await fn({name: 'untitled 2.md', superseded: () => false});
	assert.deepEqual(made, ['untitled 2.md']);
});

test('a document delivered before the New runs supersedes it', async () => {
	const runtime = {complete: true, failed: false}, {fn, made} = engineNew(runtime);
	await fn({name: 'untitled.md', superseded: () => true});
	assert.deepEqual(made, []);
});

test('a delivery that arrives while the page is still starting supersedes the New', async () => {
	const runtime = {complete: false, failed: false}, {fn, made} = engineNew(runtime);
	let delivered = false;
	const pending = fn({name: 'untitled.md', superseded: () => delivered});
	await new Promise(done => setTimeout(done, 150));
	delivered = true; runtime.complete = true;
	await pending;
	assert.deepEqual(made, []);
});

test('the platform asks for the New with a check of later deliveries', () => {
	const runtime = {generation: 4}, asked = [];
	const fn = new Function('_nativeIntakeRuntime', '_rapierHostNewDocument',
		extractFunction(read('shell/platform.js'), '_nativeHostNewDocument') + '\nreturn _nativeHostNewDocument;')(
		runtime, detail => { asked.push(detail); return Promise.resolve(); });
	fn({name: 'untitled.md'});
	assert.equal(asked.length, 1);
	assert.equal(asked[0].name, 'untitled.md');
	assert.equal(asked[0].superseded(), false);
	runtime.generation += 1;
	assert.equal(asked[0].superseded(), true);
});

// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync, mkdtempSync, writeFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {test} from 'node:test';
import {packedWelcome, checkWelcome} from './check-welcome-current.mjs';
import {runtime} from './artifact-runtime.mjs';
import {welcomeMarkdown} from './seo-page.mjs';
import {VERSION} from '../version.mjs';
import {formatColorRun} from '../spec/md-marks.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const actual = await runtime(root, 'rapier.html');
const code = actual.spans.get('rapier-editor.js');
const expected = welcomeMarkdown(readFileSync(join(root, 'editor/engine.js'), 'utf8'));
const emitted = (declaration, value = 'run("#04917a", "hello")') =>
	`(function(){${declaration};function welcome(){return "## rapier\\n" + ${value};}})();`;
const owner = 'const {formatColorRun:run}=globalThis.RapierMarkdownSpec';

test('the actual packed welcome and version equal this source', () => {
	assert.equal(packedWelcome(code, VERSION), expected);
	assert.deepEqual(checkWelcome(root, join(root, 'rapier.html')), []);
});
test('a changed word in the emitted welcome fails exact equality', () => {
	const changed = code.replace('A small, fast Markdown editor', 'A small, slow Markdown editor');
	assert.notEqual(changed, code);
	assert.notEqual(packedWelcome(changed, VERSION), expected);
});
test('the actual emitted colour binding cannot be missing or replaced', () => {
	const changed = code.replace(/formatColorRun:([$A-Z_a-z][$\w]*)/, 'UNKNOWN_RUN:$1');
	assert.notEqual(changed, code);
	assert.throws(() => packedWelcome(changed, VERSION), /is not defined/);
});
test('emitted owner names resolve independently of private aliases', () => {
	const want = '## rapier\n' + formatColorRun('#04917a', 'hello');
	assert.equal(packedWelcome(emitted(owner), VERSION), want);
	assert.equal(packedWelcome(emitted(owner.replace(':run', ':x'), 'x("#04917a", "hello")'), VERSION), want);
});
test('a changed colour fails exact equality', () => {
	const good = packedWelcome(emitted(owner), VERSION);
	assert.notEqual(packedWelcome(emitted(owner, 'run("#04917b", "hello")'), VERSION), good);
});
test('missing and invalid colour bindings refuse', () => {
	assert.throws(() => packedWelcome(emitted('const {}=globalThis.RapierMarkdownSpec'), VERSION), /run is not defined/);
	assert.throws(() => packedWelcome(emitted(owner.replace('formatColorRun', 'UNKNOWN_RUN')), VERSION), /run is not defined/);
	assert.throws(() => packedWelcome(emitted(owner.replace('RapierMarkdownSpec', 'UnrelatedOwner')), VERSION), /run is not defined/);
	assert.throws(() => packedWelcome(emitted(owner.replace('run}', 'run=String}')), VERSION), /run is not defined/);
});
test('an unsupported inner binding cannot borrow an outer owner', () => {
	const nested = `(function(){${owner};{const run=String;function welcome(){return "## rapier"+run("#04917a", "x");}}})();`;
	assert.throws(() => packedWelcome(nested, VERSION), /run is not defined/);
});
test('an unrelated callee is never supplied a colour helper', () => {
	assert.throws(() => packedWelcome(emitted(owner, 'other("#04917a")'), VERSION), /other is not defined/);
});
test('the actual page with a wrong version refuses', () => {
	const dir = mkdtempSync(join(tmpdir(), 'rapier-welcome-'));
	try {
		const html = readFileSync(join(root, 'rapier.html'), 'utf8');
		const wrong = html.replace(`<meta name="rapier-version" content="${VERSION}">`, '<meta name="rapier-version" content="0.0.0">');
		assert.notEqual(wrong, html);
		const path = join(dir, 'wrong-version.html');
		writeFileSync(path, wrong);
		assert(checkWelcome(root, path).some(problem => problem.includes('the page is version 0.0.0')));
	} finally { rmSync(dir, {recursive: true}); }
});

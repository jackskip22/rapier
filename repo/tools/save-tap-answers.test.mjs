// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';

import {declarations} from './check-satellite-support.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const engine = readFileSync(resolve(root, 'editor/engine.js'), 'utf8');

function realm() {
	const toasts = [], timers = [];
	const ctx = vm.createContext({
		console, Promise, Error, String, Number, Object,
		setTimeout: (fn, ms) => { timers.push({fn, ms}); return timers.length; },
		clearTimeout: id => { if (timers[id - 1]) timers[id - 1].fn = null; },
		showToast: (msg, type) => { ctx.tap.spoke(); toasts.push({msg, type}); },
	});
	vm.runInContext(declarations(engine, ['_rapierDirtyMarkOwner', '_rapierErrorWords']) + '\nglobalThis.tap = _rapierDirtyMarkOwner;', ctx);
	const fire = () => { for (const t of timers.splice(0)) t.fn?.(); };
	return {ctx, tap: ctx.tap, toasts, fire};
}

test('both buttons go through the one answer', () => {
	assert.match(engine, /'save-document': \(\) => (?:_rapierDirtyMarkOwner\.saveTap\(|\{[^}]*?return _rapierDirtyMarkOwner\.saveTap\()/);
	assert.match(engine, /'save-as-document': \(\) => _rapierDirtyMarkOwner\.saveTap\(/);
	assert.match(engine, /function showToast\([^)]*\) \{\n\ttry \{ _rapierDirtyMarkOwner\.spoke\(\); \} catch \(_\) \{\}/);
});

test('a save that said nothing is answered from its receipt', async () => {
	for (const [receipt, line] of [
		[{status: 'saved', saved: true, filename: 'notes.md'}, 'Saved notes.md.'],
		[{status: 'unchanged', saved: true, filename: 'notes.md'}, 'Already saved.'],
		[{status: 'cancelled', saved: false}, 'Not saved: cancelled.'],
		[{status: 'failed', saved: false, errorCode: 'native_save_failed'}, 'Not saved: native_save_failed.'],
		[false, 'Not saved: no answer from the save.'],
	]) {
		const {ctx, toasts} = realm();
		await ctx.tap.saveTap(async () => receipt);
		assert.deepEqual(toasts.map(t => t.msg), [line]);
	}
});

test('a save that already said something adds nothing', async () => {
	const {ctx, toasts} = realm();
	await ctx.tap.saveTap(async () => { ctx.showToast('Saved notes.md'); return {status: 'saved', saved: true}; });
	assert.deepEqual(toasts.map(t => t.msg), ['Saved notes.md']);
});

test('a failure is said in Rapier\'s own words, a browser exception plainly', async () => {
	const {ctx, toasts} = realm();
	await ctx.tap.saveTap(async () => { throw new Error('The folder refused the file.'); });
	await ctx.tap.saveTap(async () => { throw new TypeError('URL.parse is not a function'); });
	assert.deepEqual(toasts.map(t => [t.msg, t.type]), [['Not saved: The folder refused the file.', 'error'], ['Not saved: the save stopped.', 'error']]);
});

test('a save still unanswered says where it waits, once', async () => {
	const {ctx, toasts, fire} = realm();
	let finish;
	const pending = ctx.tap.saveTap(() => new Promise(done => { finish = done; }));
	ctx.tap.saveStage('preparing fonts');
	fire();
	assert.deepEqual(toasts.map(t => t.msg), ['Not saved yet: waiting at preparing fonts.']);
	finish({status: 'saved', saved: true, filename: 'a.md'});
	await pending;
	assert.deepEqual(toasts.map(t => t.msg), ['Not saved yet: waiting at preparing fonts.', 'Saved a.md.']);
});

test('the system picker being open is not a wait to report', async () => {
	const {ctx, toasts, fire} = realm();
	let finish;
	const pending = ctx.tap.saveTap(() => new Promise(done => { finish = done; }));
	ctx.tap.saveStage('choosing where');
	fire();
	assert.deepEqual(toasts, []);
	finish({status: 'cancelled', saved: false});
	await pending;
	assert.deepEqual(toasts.map(t => t.msg), ['Not saved: cancelled.']);
});

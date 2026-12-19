// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const library = readFileSync(new URL('../notes/library.js', import.meta.url), 'utf8');
const start = library.indexOf('async function _rapierOriginalFolderOpen(');
const source = library.slice(start, library.indexOf('\n}\n', start) + 2);

function open(resumed) {
	const calls = [], toasts = [], shown = [];
	const context = vm.createContext({
		globalThis: {RapierOriginalFolder: {choose: async ({resume = false} = {}) => {
			calls.push(resume ? 'resume' : 'picker');
			if (!resume) return {status: 'selected'};
			if (resumed instanceof Error) throw resumed;
			return resumed;
		}}},
		showToast: (words, kind) => toasts.push([words, kind]),
		_rapierOriginalFolderShow: async () => { shown.push('folder'); }});
	vm.runInContext(source, context);
	return {run: () => context._rapierOriginalFolderOpen({resume: true}), calls, toasts, shown};
}

test('a kept folder that opens is shown without the picker', async () => {
	const one = open({status: 'selected'}); await one.run();
	assert.deepEqual(one.calls, ['resume']); assert.deepEqual(one.shown, ['folder']); assert.deepEqual(one.toasts, []);
});

for (const [why, resumed] of [['permission refused', {status: 'denied'}], ['nothing kept', {status: 'none'}],
	['folder revoked or moved', Object.assign(new Error('unavailable'), {code: 'unavailable'})]]) {
	test(why + ' falls back to the folder picker with no error', async () => {
		const one = open(resumed); await one.run();
		assert.deepEqual(one.calls, ['resume', 'picker']);
		assert.deepEqual(one.shown, ['folder']);
		assert.deepEqual(one.toasts, [], 'nothing said');
	});
}

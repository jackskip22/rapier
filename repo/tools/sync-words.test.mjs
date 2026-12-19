// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';

const FILES = ['../notes/sync-ui.js', '../notes/sync-provider-session.mjs', '../notes/sync-plain-keys.mjs', '../notes/github-oauth.mjs', '../notes/icloud-auth.mjs', '../notes/onedrive-oauth.mjs'];
const LITERAL = /'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g;

test('Sync words have no semicolons', () => {
	const found = [];
	for (const file of FILES) {
		const lines = readFileSync(new URL(file, import.meta.url), 'utf8').split('\n');
		for (const [index, line] of lines.entries()) {
			if (/^\s*\/\//.test(line)) continue;
			for (const match of line.matchAll(LITERAL)) {
				const text = match[1] ?? match[2] ?? match[3] ?? '';
				if (text.includes(';') && /[a-z]{2}/i.test(text) && !/[{}()=<>]/.test(text)) found.push(file.slice(3) + ':' + (index + 1) + ' ' + text);
			}
		}
	}
	assert.deepEqual(found, [], 'semicolons in words a person reads:\n' + found.join('\n'));
});

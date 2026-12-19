import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
for (const path of ['jxl/view.js', 'interchange/convert-view.js']) {
	test(path + ' says 1 file converted, not 1 files', () => {
		const source = readFileSync(join(ROOT, path), 'utf8');
		const words = new Function(source.match(/const convertedWords = [^\n]+/)[0] + '; return convertedWords;')();
		assert.equal(words(1), '1 file converted');
		assert.equal(words(0), '0 files converted');
		assert.equal(words(2), '2 files converted');
		assert.match(source, /createTextNode\(convertedWords\(/, 'the sr-live line uses it');
	});
}

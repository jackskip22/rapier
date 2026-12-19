import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = readFileSync(join(ROOT, 'editor/engine.js'), 'utf8');
test('the guide says a JPEG restores exactly the same with the Lossless setting', () => {
	assert.ok(source.includes('A JPEG restores exactly the same when you use the Lossless setting'));
	assert.ok(!source.includes('turned back into the exact original JPEG'), 'no promise of the exact original at the default setting');
});
test('the guide names the ••• menu and Settings both', () => {
	assert.ok(source.includes('**Switch modes from •••**'));
	assert.ok(source.includes('open **Settings**'));
});

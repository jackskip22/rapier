// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

function delayAfterRevoke(path, marker) {
	const source = read(path), start = source.indexOf(marker);
	assert.ok(start >= 0, path + ' has ' + marker);
	const revoke = source.indexOf('revokeObjectURL', start);
	assert.ok(revoke >= 0, path + ' revokes its download address');
	const delay = /,\s*(\d+)\s*\)/.exec(source.slice(revoke, revoke + 160));
	assert.ok(delay, path + ' delays the revoke');
	return Number(delay[1]);
}

test('a browser download keeps its blob address long enough for a large file to start', () => {
	for (const [path, marker] of [
		['shell/platform.js', 'async function _webDownload('],
		['editor/engine.js', 'async function _download('],
	]) assert.ok(delayAfterRevoke(path, marker) >= 30000, path);
	const view = read('jxl/view.js'), at = view.indexOf('link.download = name;');
	assert.match(view.slice(at, at + 600), /revokeObjectURL\(url\), [^;]*\? 60000 : 4000\)/);
});

// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');

test('a second paragraph of the same words reuses their hyphen points', {timeout: 120000}, async () => {
	const server = createServer(async (request, response) => {
		const path = new URL(request.url, 'http://x').pathname;
		if (path === '/') { response.writeHead(200, {'content-type': 'text/html'}); return response.end('<!doctype html><meta charset="utf-8"><body></body>'); }
		try { const body = await readFile(join(repo, path)); response.writeHead(200, {'content-type': 'text/javascript'}); response.end(body); }
		catch { response.writeHead(404); response.end(); }
	});
	const {chromium} = createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE || 'playwright-core');
	const browser = await chromium.launch({executablePath: process.env.CHROME || '/opt/pw-browsers/chromium'});
	try {
		await new Promise(done => server.listen(0, '127.0.0.1', done));
		const tab = await browser.newPage();
		await tab.goto('http://127.0.0.1:' + server.address().port + '/');
		const result = await tab.evaluate(async () => {
			const {paragraphHyphens} = await import('/layout/hyphenation.mjs');
			const text = 'Die Anerkennung der angeborenen Würde und der gleichen und unveräußerlichen Rechte aller Mitglieder';
			const words = () => [...text.matchAll(/\S+/g)].map(match => ({start: match.index, end: match.index + match[0].length}));
			const run = () => [...paragraphHyphens(words(), text, [{}], [0, text.length], 'de', document).values()];
			const first = run();
			let asked = 0;
			const rects = Range.prototype.getClientRects;
			Range.prototype.getClientRects = function () { asked++; return rects.call(this); };
			try { return {first, second: run(), asked}; } finally { Range.prototype.getClientRects = rects; }
		});
		assert.ok(result.first.some(cuts => cuts.length), 'German words got no hyphen points at all');
		assert.deepEqual(result.second, result.first);
		assert.equal(result.asked, 0, `the second paragraph asked the browser ${result.asked} times`);
	} finally { await browser.close(); server.close(); }
});

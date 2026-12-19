import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';

test('_headers sets X-Robots-Tag: noindex on both /rapier-bench.html and rewritten /bench route without noindexing public doors', () => {
	const headersText = readFileSync(new URL('../_headers', import.meta.url), 'utf8');
	const redirectsText = readFileSync(new URL('../_redirects', import.meta.url), 'utf8');

	assert.match(redirectsText, /^\/bench\s+\/rapier-bench\.html\s+200\b/m);
	for (const standalone of ['/rapier.html', '/rapier-reader.html', '/rapier-bench.html', '/bench']) {
		const block = new RegExp('^' + standalone.replace('.', '\\.') + '\\n(?:  [^\\n]+\\n)*  X-Robots-Tag: noindex\\b', 'm');
		assert.match(headersText, block, '_headers sets X-Robots-Tag: noindex on ' + standalone);
	}
	for (const publicPath of ['/', '/jxl', '/watercolor', '/markdown-to-pdf']) {
		const block = new RegExp('^' + publicPath.replace('/', '\\/') + '\\n(?:  [^\\n]+\\n)*  X-Robots-Tag: noindex\\b', 'm');
		assert.doesNotMatch(headersText, block, '_headers does not noindex ' + publicPath);
	}
});

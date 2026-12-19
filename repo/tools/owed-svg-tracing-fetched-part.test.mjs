// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {dirname, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

import {PARTS} from './parts.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export function checkTracePartSeparation({parts, html, imagetoolsJs, drawJs, convertMjs}) {
	const tracePart = parts.find(p => p.id === 'trace');
	if (!tracePart) return 'trace part missing from PARTS';
	if (!tracePart.scripts.includes('images/svg-trace.js') || tracePart.globals?.RapierSvgTrace !== 'images/svg-trace.mjs') {
		return 'trace part must own images/svg-trace.js and images/svg-trace.mjs';
	}
	if (/id="rapier-part-trace"/.test(html) || /RapierSvgTracePart\s*=/.test(html)) {
		return 'rapier.html must never carry the SVG tracer inline';
	}
	for (const [label, src] of [['editor/imagetools.js', imagetoolsJs], ['draw/draw.js', drawJs], ['jxl/convert.mjs', convertMjs]]) {
		if (!/(?:_rapierPartReady|RapierParts\.need)\(\s*['"]trace['"]/.test(src)) {
			return `${label} must fetch the trace part on first use`;
		}
	}
	return null;
}

test('raster-to-SVG tracing lives in the trace part fetched on first use and never inside rapier.html', async () => {
	const [html, imagetoolsJs, drawJs, convertMjs] = await Promise.all([
		readFile(resolve(repoRoot, 'rapier.html'), 'utf8'),
		readFile(resolve(repoRoot, 'editor/imagetools.js'), 'utf8'),
		readFile(resolve(repoRoot, 'draw/draw.js'), 'utf8'),
		readFile(resolve(repoRoot, 'jxl/convert.mjs'), 'utf8'),
	]);

	assert.equal(
		checkTracePartSeparation({parts: PARTS, html, imagetoolsJs, drawJs, convertMjs}),
		null
	);
});

test('negative control: checkTracePartSeparation fails if trace is inlined into rapier.html', () => {
	assert.match(
		checkTracePartSeparation({
			parts: PARTS,
			html: '<script id="rapier-part-trace"></script>',
			imagetoolsJs: "_rapierPartReady('trace')",
			drawJs: "_rapierPartReady('trace')",
			convertMjs: "_rapierPartReady('trace')",
		}) || '',
		/never carry the SVG tracer inline/
	);
});

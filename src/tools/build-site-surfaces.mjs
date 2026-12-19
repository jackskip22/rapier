// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFile, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {llmsTxt, robotsTxt} from '../door-worker.js';

const defaultRepo = fileURLToPath(new URL('..', import.meta.url));

export async function buildSiteSurfaces(directory = defaultRepo, {check = false} = {}) {
	const expected = [
		['robots.txt', robotsTxt()],
		['llms.txt', llmsTxt()],
	];
	if (check) {
		for (const [name, content] of expected) {
			const actual = await readFile(join(directory, name), 'utf8');
			assert.equal(actual, content, name + ' drifted from door-worker.js; run node tools/build-site-surfaces.mjs');
		}
		return 'robots.txt and llms.txt match door-worker.js';
	}
	for (const [name, content] of expected) await writeFile(join(directory, name), content);
	return 'wrote ' + expected.map(([name, content]) => name + ' (' + Buffer.byteLength(content) + ' B)').join(', ');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const args = process.argv.slice(2);
	const check = args.includes('--check');
	const target = args.find(arg => !arg.startsWith('--')) || defaultRepo;
	buildSiteSurfaces(resolve(target), {check}).then(report => { console.log(report); }, error => {
		console.error(error);
		process.exitCode = 1;
	});
}

// SPDX-License-Identifier: AGPL-3.0-only
import {createHash} from 'node:crypto';
import {stripperFor} from './strip-comments.mjs';
import {cachedCodeIdentitySync, cachedStepSync, keepStepSync, runtimeIdentitySync, sha256, stepKey} from './build-cache.mjs';

export function searchCacheVersion(parts) {
	const rows = [];
	for (const [name, source] of parts) {
		if (typeof name !== 'string' || typeof source !== 'string') throw new TypeError('cache version needs named source strings');
		rows.push([name, source, sha256(source)]);
	}
	const tool = cachedCodeIdentitySync([import.meta.url]), runtime = runtimeIdentitySync();
	const wholeKey = stepKey('search-cache-version', {tool, runtime, parts: rows.map(([name, , h]) => [name, h])});
	const hit = cachedStepSync(wholeKey, v => typeof v === 'string' && v.length === 64);
	if (hit) return hit;

	const hash = createHash('sha256');
	for (const [name, source, srcHash] of rows) {
		const strip = stripperFor(name);
		let code;
		if (strip && source.length >= 2048) {
			const itemKey = stepKey('search-cache-part', {tool, runtime, name, source: srcHash});
			code = cachedStepSync(itemKey, v => typeof v === 'string');
			if (code === null) {
				code = strip(source).replace(/[ \t]*\n\s*/g, '\n');
				keepStepSync(itemKey, code);
			}
		} else {
			code = (strip ? strip(source) : source).replace(/[ \t]*\n\s*/g, '\n');
		}
		hash.update(JSON.stringify([name, code])); hash.update('\n');
	}
	const digest = hash.digest('hex');
	keepStepSync(wholeKey, digest);
	return digest;
}

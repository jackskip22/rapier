// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {checkToolchain} from './check-toolchain.mjs';

test('checkToolchain with absent: skip checks present files and skips missing windows/Rapier.vcxproj when windows/open-build exists', () => {
	const repo = mkdtempSync(join(tmpdir(), 'rapier-toolchain-cut-'));
	try {
		mkdirSync(join(repo, 'tools'), {recursive: true});
		mkdirSync(join(repo, '.github/workflows'), {recursive: true});
		mkdirSync(join(repo, 'android/app'), {recursive: true});
		mkdirSync(join(repo, 'windows/open-build'), {recursive: true});
		writeFileSync(join(repo, 'tools/toolchain.json'), readFileSync(new URL('./toolchain.json', import.meta.url)));
		writeFileSync(join(repo, '.github/workflows/rapier.yml'), readFileSync(new URL('../.github/workflows/rapier.yml', import.meta.url)));
		writeFileSync(join(repo, 'android/app/build.gradle.kts'), readFileSync(new URL('../android/app/build.gradle.kts', import.meta.url)));
		writeFileSync(join(repo, 'windows/open-build/pack-msix.mjs'), '// open-build\n');

		const skipped = checkToolchain({root: repo, absent: 'skip'});
		assert.deepEqual(skipped.problems, []);
		assert.deepEqual(skipped.absent, ['windows/Rapier.vcxproj']);

		writeFileSync(join(repo, 'android/app/build.gradle.kts'),
			readFileSync(new URL('../android/app/build.gradle.kts', import.meta.url), 'utf8').replace(/compileSdk\s*=\s*\d+/, 'compileSdk = 99'));
		const drifted = checkToolchain({root: repo, absent: 'skip'});
		assert.equal(drifted.problems.length, 1);
		assert.match(drifted.problems[0], /compileSdk=99/);
	} finally {
		rmSync(repo, {recursive: true, force: true});
	}
});

test('build.mjs checks exact native host and probe files in absentFromTree rather than parent directories that carry open-build tools', () => {
	const build = readFileSync(new URL('./build.mjs', import.meta.url), 'utf8');
	assert.match(build, /checkToolchain\(\{root, absent: 'skip'\}\)/);
	assert.match(build, /absentFromTree\('tools\/probes\/scan-assembled-collisions\.mjs'\)/);
	assert.doesNotMatch(build, /absentFromTree\('windows'\)/);
	assert.doesNotMatch(build, /absentFromTree\('windows', 'android'\)/);
});

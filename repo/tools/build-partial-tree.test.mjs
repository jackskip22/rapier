// SPDX-License-Identifier: AGPL-3.0-only
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {buildMissingPaths} from './build-reuse.mjs';

test('build.mjs checks exact native host files rather than top-level native directories', () => {
	const scratch = mkdtempSync(join(tmpdir(), 'rapier-partial-tree-'));
	try {
		mkdirSync(join(scratch, 'windows/open-build'), {recursive: true});
		writeFileSync(join(scratch, 'windows/open-build/pack-msix.mjs'), '// open-build helper\n');
		assert.deepEqual(buildMissingPaths({root: scratch, paths: ['windows']}), [],
			'directory check misses absent native host files when windows/open-build/ exists');
		assert.deepEqual(
			buildMissingPaths({root: scratch, paths: ['windows/Rapier.vcxproj', 'windows/rapier.cpp']}),
			['windows/Rapier.vcxproj', 'windows/rapier.cpp'],
		);
	} finally {
		rmSync(scratch, {recursive: true, force: true});
	}

	const build = readFileSync(new URL('./build.mjs', import.meta.url), 'utf8');
	assert.match(build, /checkToolchain\(\{root, absent: 'skip'\}\)/);
	assert.match(build, /absentFromTree\('windows\/rapier\.cpp',[^)]*'android\/app\/src\/main\/java\/app\/rapier\/RapierBridge\.kt'\)/);
	assert.match(build, /absentFromTree\('android\/app\/src\/main\/java\/app\/rapier\/MainActivity\.kt'\)/);
	assert.match(build, /absentFromTree\('windows\/rapier\.cpp'\)/);
	assert.match(build, /absentFromTree\('ios\/Watercolor\/LocalAssetServer\.swift'\)/);
	assert.match(build, /absentFromTree\('tools\/probes\/scan-assembled-collisions\.mjs'\)/);
});

test('stageSiteFiles skips docs/jxl-job.html copy when images/jxl/v7/jobs/run.html is absent from a partial cut', () => {
	const stageSite = readFileSync(new URL('./stage-site.mjs', import.meta.url), 'utf8');
	assert.match(stageSite, /existsSync\([^\n]*images\/jxl\/v7\/jobs\/run\.html/);
});

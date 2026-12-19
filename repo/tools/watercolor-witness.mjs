// SPDX-License-Identifier: AGPL-3.0-only
import {spawnSync} from 'node:child_process';
import {cp, mkdir, readFile, rm, stat, writeFile} from 'node:fs/promises';
import {join, resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {stageAndroidPage} from './stage-android-page.mjs';
import {stageWatercolorWeb} from '../ios/stage-web.mjs';
import {WATERCOLOR_FOLDER} from './watercolor-build.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const at = process.argv.indexOf('--out');
const out = resolve(at < 0 ? '/tmp/watercolor-witness' : process.argv[at + 1]);
const page = join(repo, WATERCOLOR_FOLDER);
const build = process.argv.indexOf('--build');
if (build >= 0) {
	const fast = process.argv[build + 1] === 'fast';
	for (const envExtra of [
		{RAPIER_PROFILE: 'watercolor'},
		{RAPIER_CARRIED: 'ios', RAPIER_PROFILE: 'watercolor-strict'},
	]) {
		const made = spawnSync('flock', ['/tmp/rapier-full-build.lock', process.execPath, join(repo, 'tools/build.mjs')], {cwd: repo, encoding: 'utf8', maxBuffer: 1 << 28,
			env: {...process.env, RAPIER_NATIVE_APPS: '1', ...envExtra, ...(fast ? {RAPIER_PACK: 'fast'} : {})}});
		if (made.status !== 0) { console.error((made.stderr || made.stdout).slice(-2000)); process.exit(1); }
		console.error(made.stdout.trim().split('\n').at(-1));
	}
}
const receipt = JSON.parse(await readFile(join(page, 'BUILD.json'), 'utf8'));
await rm(out, {recursive: true, force: true});
await mkdir(out, {recursive: true});

const android = join(out, 'android');
await mkdir(android, {recursive: true});
await cp(join(page, 'rapier.html'), join(android, 'rapier.html'));
await cp(join(page, 'parts'), join(android, 'parts'), {recursive: true});
const androidStage = await stageAndroidPage(android, join(repo, '../apps/video-shrinker/vendor/mediabunny-1.66.5.min.cjs.gz'), {app: 'watercolor'});
const iosDir = join(out, 'ios-project');
await mkdir(iosDir, {recursive: true});
const iosStage = await stageWatercolorWeb({repoDir: repo, iosDir, outDir: join(out, 'ios'), buildNumber: '1'});

const runs = [];
for (const [host, root, flags] of [['android', android, []], ['ios', join(out, 'ios'), ['--ios']]])
	for (const witness of ['watercolor-boot', 'watercolor-history']) {
		const folder = join(out, host + '-' + witness);
		const extra = witness === 'watercolor-boot' ? ['--pro'] : [];
		const run = spawnSync(process.execPath, [join(repo, 'tools/android-sim', witness + '.mjs'), '--root', root, '--out', folder, ...flags, ...extra], {encoding: 'utf8', timeout: 900000});
		let summary = null;
		try { summary = JSON.parse(await readFile(join(folder, 'summary.json'), 'utf8')); } catch (_) {}
		runs.push({host, witness, status: run.status === 0 && summary?.status === 'passed' ? 'passed' : 'failed',
			steps: summary?.steps?.map(row => row.name + ':' + row.status), error: summary?.error?.slice(0, 300) || (run.status ? run.stderr.slice(-300) : undefined)});
	}
const result = {page: receipt.page.bytes, pageSha256: receipt.page.sha256, mode: receipt.page.mode, parts: Object.fromEntries(receipt.page.parts.map(row => [row.id, row.bytes])),
	android: {bytes: androidStage.bytes, omitted: androidStage.omitted.length}, ios: {html: iosStage.html.bytes, total: iosStage.totalBytes}, runs};
await writeFile(join(out, 'summary.json'), JSON.stringify(result, null, 1) + '\n');
console.log(JSON.stringify({page: result.page, mode: result.mode, runs: runs.map(row => row.host + ' ' + row.witness + ' ' + row.status)}));
process.exit(runs.every(row => row.status === 'passed') ? 0 : 1);

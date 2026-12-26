#!/usr/bin/env node
// SPDX-License-Identifier: MIT
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = dirname(here);
const versionFile = join(here, 'build-version.xcconfig');
const version = readFileSync(versionFile);
const work = mkdtempSync(join(tmpdir(), 'jpegxl-check-'));
try {
	const fixtures = join(work, 'fixtures');
	const clips = join(work, 'clips');
	mkdirSync(fixtures);
	mkdirSync(clips);
	for (const name of ['kodim03.png', 'kodim23.png']) copyFileSync(join(repo, 'images/jxl/photos/kodak', name), join(fixtures, name));
	copyFileSync(join(repo, '../handover/returns/jobs/am1/upload-color/fixtures/phone01-pixel9.jpg'), join(fixtures, 'phone01-pixel9.jpg'));

	let engine = process.env.JXL_PACKAGE_TGZ && resolve(process.env.JXL_PACKAGE_TGZ);
	if (!engine) {
		const pin = JSON.parse(readFileSync(join(repo, 'images/vendor/rapier-jxl/PIN.json'), 'utf8'));
		execFileSync('npm', ['pack', '--silent', `jpegxl@${pin.version}`], { cwd: work });
		engine = join(work, `jpegxl-${pin.version}.tgz`);
	}

	for (const [name, ...codec] of [
		['mkv-h264-gop10s.mkv', '-c:v', 'libx264', '-g', '300', '-keyint_min', '300', '-sc_threshold', '0', '-c:a', 'aac'],
		['mov-hevc.mov', '-c:v', 'libx265', '-tag:v', 'hvc1', '-x265-params', 'log-level=error', '-c:a', 'aac'],
		['mp4-h264.mp4', '-c:v', 'libx264', '-c:a', 'aac'],
		['webm-vp9.webm', '-c:v', 'libvpx-vp9', '-b:v', '300k', '-deadline', 'realtime', '-c:a', 'libopus'],
	]) {
		execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=30:duration=12', '-f', 'lavfi', '-i', 'sine=duration=12',
			'-pix_fmt', 'yuv420p', ...codec, join(clips, name)]);
	}

	execFileSync(process.execPath, [join(here, 'stage-jxl.mjs'), '--package-tgz', engine, '--fixtures', fixtures, '--version', '1.0.0', '--build-number', '1'], { cwd: repo });
	const tests = readdirSync(here).filter((name) => name.endsWith('.test.mjs'));
	const run = spawnSync(process.execPath, ['--test', ...tests], {
		cwd: here,
		env: { ...process.env, JXL_PACKAGE_TGZ: engine, JXL_FIXTURES: fixtures, JXL_CLIPS: clips },
		encoding: 'utf8',
		maxBuffer: 1 << 28,
	});
	process.stdout.write(run.stdout);
	process.stderr.write(run.stderr);
	const skipped = Number(/^\D*skipped (\d+)$/m.exec(run.stdout)?.[1]);
	if (skipped !== 0) console.error(`${skipped} skipped`);
	process.exitCode = run.status || (skipped === 0 ? 0 : 1);
} finally {
	writeFileSync(versionFile, version);
	rmSync(work, { recursive: true, force: true });
}

// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {createHash, sign} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {signProLicense} from '../pro-server.js';
import {deviceOf, license, makeKeyPair} from '../windows/pro-license.test.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const winDir = join(repoRoot, 'windows');
const b64u = bytes => Buffer.from(bytes).toString('base64url');

test('DeviceOf and ThisDevice return empty when MachineGuid is empty, refusing both empty-bound and legacy empty-hash codes', async () => {
	const products = ['rapier-windows-pro', 'watercolor-windows-pro', 'jpegxl-converter-windows', 'opus-converter-windows', 'video-shrinker-windows'];
	for (const product of products) {
		assert.equal(deviceOf(product, ''), '', `JS deviceOf(${product}, "") must be empty`);
	}

	const header = readFileSync(join(winDir, 'pro-license.h'), 'utf8');
	assert.match(header, /if\s*\(\s*machine_guid\.empty\(\)\s*\)\s*return\s*\{\};/, 'DeviceOf must return empty when machine_guid is empty');

	const kp = makeKeyPair();
	const pem = kp.privateKey.export({format: 'pem', type: 'pkcs8'});
	await assert.rejects(
		() => signProLicense('cs_test_empty_guid', 1790000000, pem, 'opus-converter-windows', ''),
		/missing device/,
		'pro-server.js signProLicense must refuse an empty device ID',
	);

	const work = mkdtempSync(join(tmpdir(), 'pro-empty-guid-'));
	try {
		const legacySharedId = p =>
			b64u(createHash('sha256').update('rapier-pro-device|' + p + '|').digest()).slice(0, 22);
		const emptyPayloadCode = p => {
			const msg = 'RPRO2.' + b64u(JSON.stringify({v: 2, p, s: 'a'.repeat(32), d: '', iat: 1790000000}));
			return msg + '.' + b64u(sign(null, Buffer.from(msg), kp.privateKey));
		};

		const driver = join(work, 'driver.cpp');
		writeFileSync(driver, `#include "pro-license.h"
#include <cassert>
#include <filesystem>
#include <string>

int main(int argc, char** argv) {
  assert(argc == 3);
  RapierLicense::Key key{};
  assert(RapierLicense::DecodeKey(argv[1], key));
  const std::filesystem::path root(argv[2]);

  for (const auto product : RapierLicense::kProducts) {
    assert(RapierLicense::DeviceOf(product, "").empty());
  }
  return 0;
}
`);
		const bin = join(work, 'driver');
		const compile = spawnSync(process.env.CXX || 'g++', ['-std=c++20', '-O2', '-Wall', '-Wextra', '-Werror', '-I' + winDir, driver, '-o', bin], {
			encoding: 'utf8',
			timeout: 60000,
		});
		assert.equal(compile.status, 0, compile.stdout + compile.stderr);
		const run = spawnSync(bin, [kp.publicKey, work], {encoding: 'utf8', timeout: 30000});
		assert.equal(run.status, 0, run.stdout + run.stderr);

		const checker = join(work, 'pro-license-test');
		const compileChecker = spawnSync(
			process.env.CXX || 'g++',
			['-std=c++20', '-O2', '-Wall', '-Wextra', '-Werror', '-I' + winDir, join(winDir, 'pro-license-test.cpp'), '-o', checker],
			{encoding: 'utf8', timeout: 60000},
		);
		assert.equal(compileChecker.status, 0, compileChecker.stdout + compileChecker.stderr);

		const driver2 = join(work, 'driver2.cpp');
		writeFileSync(driver2, `#include "pro-license.h"
#include <cassert>
#include <filesystem>
#include <string>

int main(int argc, char** argv) {
  assert(argc == 5);
  RapierLicense::Key key{};
  assert(RapierLicense::DecodeKey(argv[1], key));
  const std::string legacy_code = argv[2];
  const std::string empty_d_code = argv[3];
  const std::filesystem::path lic_file = std::filesystem::path(argv[4]) / "license.txt";

  const std::string no_device = RapierLicense::DeviceOf("opus-converter-windows", "");
  assert(no_device.empty());
  assert(RapierLicense::Check(legacy_code, "opus-converter-windows", no_device, key).verdict == RapierLicense::Verdict::OtherComputer);
  assert(RapierLicense::Check(empty_d_code, "opus-converter-windows", no_device, key).verdict == RapierLicense::Verdict::Forged);
  const auto redeemed = RapierLicense::Redeem(legacy_code, "opus-converter-windows", no_device, "Opus Converter", key, lic_file);
  assert(!redeemed.unlocked);
  assert(!std::filesystem::exists(lic_file));
  return 0;
}
`);
		const bin2 = join(work, 'driver2');
		const compile2 = spawnSync(process.env.CXX || 'g++', ['-std=c++20', '-O2', '-Wall', '-Wextra', '-Werror', '-I' + winDir, driver2, '-o', bin2], {
			encoding: 'utf8',
			timeout: 60000,
		});
		assert.equal(compile2.status, 0, compile2.stdout + compile2.stderr);
		const run2 = spawnSync(
			bin2,
			[
				kp.publicKey,
				license(kp.privateKey, 'opus-converter-windows', legacySharedId('opus-converter-windows')),
				emptyPayloadCode('opus-converter-windows'),
				work,
			],
			{encoding: 'utf8', timeout: 30000},
		);
		assert.equal(run2.status, 0, run2.stdout + run2.stderr);
	} finally {
		rmSync(work, {recursive: true, force: true});
	}
});

// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('ShareDataRoot prefers ApplicationData::Current().LocalFolder() when packaged and falls back to LocalDataRoot() unpackaged', () => {
	const rapier = readFileSync(join(repoRoot, 'windows/rapier.cpp'), 'utf8');
	const start = rapier.indexOf('std::wstring ShareDataRoot()');
	const end = rapier.indexOf('\n}\n', start) + 2;
	assert(start > 0 && end > start, 'missing ShareDataRoot() in windows/rapier.cpp');
	const shareFn = rapier.slice(start, end);

	assert.match(shareFn, /ApplicationData::Current\(\)\.LocalFolder\(\)\.Path\(\)/, 'ShareDataRoot must query ApplicationData LocalFolder');

	const work = mkdtempSync(join(tmpdir(), 'win-share-root-'));
	try {
		const driver = join(work, 'driver.cpp');
		writeFileSync(driver, `#include <cassert>
#include <stdexcept>
#include <string>

bool g_packaged = true;
std::wstring g_pkg_local = L"C:\\\\Users\\\\Person\\\\AppData\\\\Local\\\\Packages\\\\Rapier\\\\LocalState";
std::wstring g_unpkg_local = L"C:\\\\Users\\\\Person\\\\AppData\\\\Local\\\\Rapier";
int g_slot = 2;

namespace winrt::Windows::Storage {
struct HStringStub {
  std::wstring value;
  const wchar_t* c_str() const { return value.c_str(); }
};
struct FolderStub {
  HStringStub Path() const { return {g_pkg_local}; }
};
struct AppDataStub {
  static AppDataStub Current() {
    if (!g_packaged) throw std::runtime_error("APPMODEL_ERROR_NO_PACKAGE");
    return {};
  }
  FolderStub LocalFolder() const { return {}; }
};
using ApplicationData = AppDataStub;
}

std::wstring LocalDataRoot() { return g_unpkg_local; }

${shareFn}

int main() {
  g_packaged = true;
  assert(ShareDataRoot() == g_pkg_local + L"\\\\Share\\\\2");

  g_packaged = false;
  assert(ShareDataRoot() == g_unpkg_local + L"\\\\Share\\\\2");
  return 0;
}
`);
		const bin = join(work, 'driver');
		const compile = spawnSync(process.env.CXX || 'g++', ['-std=c++20', '-O2', '-Wall', '-Wextra', '-Werror', driver, '-o', bin], {
			encoding: 'utf8',
			timeout: 60000,
		});
		assert.equal(compile.status, 0, compile.stdout + compile.stderr);
		const run = spawnSync(bin, [], {encoding: 'utf8', timeout: 30000});
		assert.equal(run.status, 0, run.stdout + run.stderr);
	} finally {
		rmSync(work, {recursive: true, force: true});
	}
});

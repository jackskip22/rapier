// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('rapier.cpp and converter.cpp ignore RAPIER_TEST_DEVTOOLS_PORT when packaged and honor it only when unpackaged', () => {
	const rapier = readFileSync(join(repoRoot, 'windows/rapier.cpp'), 'utf8');
	const converter = readFileSync(join(repoRoot, 'windows/converter/converter.cpp'), 'utf8');

	const rapierStart = rapier.indexOf('std::wstring browserArguments =');
	const rapierEnd = rapier.indexOf('if (FAILED(options->put_AdditionalBrowserArguments', rapierStart);
	assert(rapierStart > 0 && rapierEnd > rapierStart);
	const rapierSlice = rapier.slice(rapierStart, rapierEnd);

	const convStart = converter.indexOf('std::wstring arguments =');
	const convEnd = converter.indexOf('options->put_AdditionalBrowserArguments', convStart);
	assert(convStart > 0 && convEnd > convStart);
	const convSlice = converter.slice(convStart, convEnd);

	assert.match(rapierSlice, /CurrentPackageName\(\)\.empty\(\)/, 'rapier.cpp must guard DevTools port with CurrentPackageName().empty()');
	assert.match(convSlice, /!Packaged\(\)/, 'converter.cpp must guard DevTools port with !Packaged()');

	const work = mkdtempSync(join(tmpdir(), 'win-devtools-gate-'));
	try {
		const driver = join(work, 'driver.cpp');
		writeFileSync(driver, `#include <algorithm>
#include <cassert>
#include <cwchar>
#include <string>

using DWORD = unsigned long;
std::wstring g_env_port;
std::wstring g_pkg_name;

DWORD GetEnvironmentVariableW(const wchar_t*, wchar_t* out, DWORD cap) {
  if (g_env_port.empty() || g_env_port.size() >= cap) return 0;
  std::wcscpy(out, g_env_port.c_str());
  return static_cast<DWORD>(g_env_port.size());
}
std::wstring CurrentPackageName() { return g_pkg_name; }
bool Packaged() { return !g_pkg_name.empty(); }

std::wstring RapierArgs() {
  ${rapierSlice}
  return browserArguments;
}

std::wstring ConverterArgs() {
  ${convSlice}
  return arguments;
}

int main() {
  g_env_port = L"9222";

  // Packaged Store run: remote debugging port MUST NOT be added in either host!
  g_pkg_name = L"Watercolor_1.3.8.0_x64__publisher";
  assert(RapierArgs().find(L"--remote-debugging-port") == std::wstring::npos);
  assert(ConverterArgs().find(L"--remote-debugging-port") == std::wstring::npos);

  // Unpackaged test run: numeric port is still honored on loopback.
  g_pkg_name.clear();
  assert(RapierArgs().find(L"--remote-debugging-port=9222") != std::wstring::npos);
  assert(ConverterArgs().find(L"--remote-debugging-port=9222") != std::wstring::npos);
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

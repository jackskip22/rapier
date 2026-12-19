// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {deviceOf, license, makeKeyPair} from '../windows/pro-license.test.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const winDir = join(repoRoot, 'windows');

function extractFunction(text, signature) {
	const start = text.indexOf(signature);
	assert(start >= 0, `missing signature: ${signature}`);
	let at = text.indexOf('{', start);
	let depth = 0;
	let quote = null;
	let comment = null;
	while (at < text.length) {
		const ch = text[at];
		const nxt = text.slice(at, at + 2);
		if (comment === 'line') {
			if (ch === '\n') comment = null;
		} else if (comment === 'block') {
			if (nxt === '*/') { comment = null; at += 1; }
		} else if (quote) {
			if (ch === '\\') at += 1;
			else if (ch === quote) quote = null;
		} else if (nxt === '//') {
			comment = 'line'; at += 1;
		} else if (nxt === '/*') {
			comment = 'block'; at += 1;
		} else if (ch === '"' || ch === "'") {
			quote = ch;
		} else if (ch === '{') {
			depth += 1;
		} else if (ch === '}') {
			depth -= 1;
			if (depth === 0) return text.slice(start, at + 1);
		}
		at += 1;
	}
	throw new Error(`unclosed function: ${signature}`);
}

test('ArchiveLicence stays locked when run unpackaged in CONVERTER_PACKAGE_REQUIRED or keyed Store builds, while unkeyed test builds stay open', () => {
	const cpp = readFileSync(join(winDir, 'converter/converter.cpp'), 'utf8');
	const archiveOpenFn = extractFunction(cpp, 'bool ArchiveOpen()');
	const archiveLicenceFn = extractFunction(cpp, 'void ArchiveLicence(');
	const kp = makeKeyPair();
	const guid = '6f1c2b0e-1d2a-4c3b-9e8f-0a1b2c3d4e5f';
	const dev = deviceOf('jpegxl-converter-windows', guid);
	const validCode = license(kp.privateKey, 'jpegxl-converter-windows', dev);

	const work = mkdtempSync(join(tmpdir(), 'conv-pro-gates-'));
	try {
		const driver = join(work, 'driver.cpp');
		writeFileSync(driver, `#include "pro-license.h"
#include "rapier-products.h"
#include <cassert>
#include <cstdint>
#include <cwchar>
#include <filesystem>
#include <string>

namespace fs = std::filesystem;
using DWORD = unsigned long;
using HWND = void*;
constexpr int SW_SHOWNORMAL = 1;
constexpr const char* kArchiveProduct = "jpegxl-converter-windows";

#ifndef RAPIER_PRO_PUBLIC_KEY
#define RAPIER_PRO_PUBLIC_KEY ""
#endif

struct ArchiveState {
  std::wstring licence = L"checking";
  std::wstring licenceMessage;
  std::wstring ownership;
  std::uint64_t proRevision = 0;
  bool resume = false;
} g_archive;

HWND g_window = nullptr;
bool g_ready = false;
bool g_packaged = false;
std::wstring g_test_env;
std::string g_device;
fs::path g_license_file;
int g_quiet_ends = 0;

bool Packaged() { return g_packaged; }
DWORD GetEnvironmentVariableW(const wchar_t*, wchar_t* buf, DWORD cap) {
  if (g_test_env.empty() || g_test_env.size() >= cap) return 0;
  std::wcscpy(buf, g_test_env.c_str());
  return static_cast<DWORD>(g_test_env.size());
}
void ShellExecuteW(HWND, const wchar_t*, const wchar_t*, const wchar_t*, const wchar_t*, int) {}
std::wstring Wide(const std::string& s) { return std::wstring(s.begin(), s.end()); }
std::string Narrow(const std::wstring& w) { return std::string(w.begin(), w.end()); }
const std::string& Device() { return g_device; }
RapierLicense::Key ProKey() {
  RapierLicense::Key key{};
  RapierLicense::DecodeKey(RAPIER_PRO_PUBLIC_KEY, key);
  return key;
}
fs::path LicenseFile() { return g_license_file; }
void ArchiveStart() {}
void ArchiveQuietEnd() { ++g_quiet_ends; }
void SendArchive() {}
void StoreReply(const std::wstring&) {}

${archiveOpenFn}
${archiveLicenceFn}

int main(int argc, char** argv) {
  assert(argc == 4);
  const std::string mode = argv[1];
  g_device = argv[2];
  const std::wstring code = Wide(argv[3]);
  g_license_file = fs::temp_directory_path() / ("conv-gate-lic-" + mode + ".txt");
  std::error_code ec;
  fs::remove(g_license_file, ec);

  g_packaged = false;
  ArchiveLicence(L"check");
  if (mode == "unkeyed") {
    assert(g_archive.licence == L"unpackaged" && ArchiveOpen());
    g_test_env = L"locked";
    ArchiveLicence(L"check");
    assert(g_archive.licence == L"locked" && !ArchiveOpen());
  } else {
    assert(g_archive.licence == L"locked" && !ArchiveOpen());
    ArchiveLicence(L"redeem", L"r1", code);
    assert(g_archive.licence == L"owned" && ArchiveOpen());
    g_archive.licence = L"checking";
    ArchiveLicence(L"check");
    assert(g_archive.licence == L"owned" && ArchiveOpen());
  }
  fs::remove(g_license_file, ec);
  return 0;
}
`);

		for (const [mode, extraDefines] of [
			['pkg-required', ['-DCONVERTER_PACKAGE_REQUIRED=1', `-DRAPIER_PRO_PUBLIC_KEY="${kp.publicKey}"`]],
			['keyed-host', [`-DRAPIER_PRO_PUBLIC_KEY="${kp.publicKey}"`]],
			['unkeyed', []],
		]) {
			const bin = join(work, `driver-${mode}`);
			const compile = spawnSync(
				process.env.CXX || 'g++',
				['-std=c++20', '-O2', '-Wall', '-Wextra', '-Werror', '-I' + winDir, ...extraDefines, driver, '-o', bin],
				{encoding: 'utf8', timeout: 60000},
			);
			assert.equal(compile.status, 0, `${mode}: ${compile.stdout}${compile.stderr}`);
			const run = spawnSync(bin, [mode, dev, validCode], {encoding: 'utf8', timeout: 30000});
			assert.equal(run.status, 0, `${mode}: ${run.stdout}${run.stderr}`);
		}
	} finally {
		rmSync(work, {recursive: true, force: true});
	}
});

test('OnCopyRequest gates HDR share copies on ArchiveOpen() with HTTP 403 and open-build/build.sh enforces converter Pro defines', () => {
	const cpp = readFileSync(join(winDir, 'converter/converter.cpp'), 'utf8');
	const onCopy = extractFunction(cpp, 'HRESULT OnCopyRequest(');
	const firstMethodRead = onCopy.indexOf('request->get_Method');
	const gateIdx = onCopy.indexOf('if (!ArchiveOpen())');
	assert(gateIdx > 0 && gateIdx < firstMethodRead, 'OnCopyRequest must check ArchiveOpen() before reading the request');
	assert.match(onCopy, /if\s*\(\s*!ArchiveOpen\(\)\s*\)\s*\{\s*Respond\(args,\s*403,\s*L"\{\}"\);\s*return\s+S_OK;\s*\}/);

	const openBuild = readFileSync(join(winDir, 'open-build/build.sh'), 'utf8');
	assert.match(openBuild, /CONVERTER_PACKAGE_REQUIRED=1/, 'open-build/build.sh must pass CONVERTER_PACKAGE_REQUIRED=1 when building converter');
});

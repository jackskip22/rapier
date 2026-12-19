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

test('SaveArchiveSettings, LoadArchiveSettings, ArchiveStart, ArchiveStop, ArchiveChooseFolder, and RapierConverterRun enforce atSignIn and early license exit', () => {
	const cpp = readFileSync(join(winDir, 'converter/converter.cpp'), 'utf8');

	const archiveStruct = cpp.slice(cpp.indexOf('struct ArchiveRun {'), cpp.indexOf('struct ScanResult {'));
	assert.match(archiveStruct, /bool\s+atSignIn\s*=\s*false;/, 'ArchiveRun must carry bool atSignIn = false');

	const startFn = extractFunction(cpp, 'void ArchiveStart()');
	assert.match(startFn, /g_archive\.atSignIn\s*=\s*true;\s*SaveArchiveSettings\(\);/, 'ArchiveStart must set atSignIn = true before saving settings');

	const stopFn = extractFunction(cpp, 'void ArchiveStop(bool closing)');
	assert.match(stopFn, /if\s*\(\s*!closing\s*\)\s*\{\s*g_archive\.atSignIn\s*=\s*false;\s*SaveArchiveSettings\(\);/, 'User Stop (!closing) must clear atSignIn = false');

	const chooseFn = extractFunction(cpp, 'void ArchiveChooseFolder(');
	assert.match(chooseFn, /g_archive\.atSignIn\s*=\s*false;\s*SaveArchiveSettings\(\);/, 'Choosing a new folder for scan must clear atSignIn until Start is pressed');

	const runFn = extractFunction(cpp, 'int RapierConverterRun(');
	const mutexIdx = runFn.indexOf('HANDLE mutex = CreateMutexW(');
	const signInCheckIdx = runFn.indexOf('!g_archive.atSignIn');
	const keptCheckIdx = runFn.indexOf('RapierLicense::Kept(kArchiveProduct');
	assert(signInCheckIdx > 0 && signInCheckIdx < mutexIdx, 'RapierConverterRun must exit on !g_archive.atSignIn before CreateMutexW');
	assert(keptCheckIdx > signInCheckIdx && keptCheckIdx < mutexIdx, 'RapierConverterRun must check Kept license before CreateMutexW/WebView2');

	const quoteFn = extractFunction(cpp, 'std::wstring Quote(');
	const parseFlatFn = extractFunction(cpp, 'std::map<std::wstring, std::wstring> ParseFlat(');
	const saveSettingsFn = extractFunction(cpp, 'void SaveArchiveSettings()');
	const loadSettingsFn = extractFunction(cpp, 'void LoadArchiveSettings()');
	const bgBlock = runFn.slice(runFn.indexOf('if (g_background) {'), mutexIdx);

	const kp = makeKeyPair();
	const dev = deviceOf('jpegxl-converter-windows', '6f1c2b0e-1d2a-4c3b-9e8f-0a1b2c3d4e5f');
	const validCode = license(kp.privateKey, 'jpegxl-converter-windows', dev);

	const work = mkdtempSync(join(tmpdir(), 'conv-signin-'));
	try {
		const driver = join(work, 'driver.cpp');
		writeFileSync(driver, `#include "pro-license.h"
#include <algorithm>
#include <cassert>
#include <cstdint>
#include <cstdio>
#include <cwchar>
#include <filesystem>
#include <fstream>
#include <map>
#include <string>
#include <vector>

namespace fs = std::filesystem;
using DWORD = unsigned long;
using HANDLE = FILE*;
const HANDLE INVALID_HANDLE_VALUE = nullptr;
constexpr DWORD GENERIC_READ = 1;
constexpr DWORD GENERIC_WRITE = 2;
constexpr DWORD FILE_SHARE_READ = 1;
constexpr DWORD CREATE_ALWAYS = 2;
constexpr DWORD OPEN_EXISTING = 3;
constexpr DWORD FILE_ATTRIBUTE_NORMAL = 0;
constexpr DWORD MOVEFILE_REPLACE_EXISTING = 1;
constexpr DWORD MOVEFILE_WRITE_THROUGH = 2;
constexpr bool kArchiveRemoveOriginals = true;
constexpr const char* kArchiveProduct = "jpegxl-converter-windows";

std::string Narrow(const std::wstring& w) {
  std::string out;
  for (wchar_t c : w) out.push_back(static_cast<char>(c));
  return out;
}
std::wstring Wide(const std::string& s) { return std::wstring(s.begin(), s.end()); }
std::wstring Bool(bool v) { return v ? L"true" : L"false"; }

HANDLE CreateFileW(const wchar_t* path, DWORD access, DWORD, void*, DWORD disp, DWORD, void*) {
  const std::string p = Narrow(path);
  if (access == GENERIC_WRITE && disp == CREATE_ALWAYS) return std::fopen(p.c_str(), "wb");
  if (access == GENERIC_READ && disp == OPEN_EXISTING) return std::fopen(p.c_str(), "rb");
  return nullptr;
}
bool WriteFile(HANDLE f, const void* buf, DWORD len, DWORD* put, void*) {
  const std::size_t n = std::fwrite(buf, 1, len, f);
  *put = static_cast<DWORD>(n);
  return n == len;
}
bool ReadFile(HANDLE f, void* buf, DWORD len, DWORD* got, void*) {
  const std::size_t n = std::fread(buf, 1, len, f);
  *got = static_cast<DWORD>(n);
  return true;
}
bool FlushFileBuffers(HANDLE f) { return std::fflush(f) == 0; }
void CloseHandle(HANDLE f) { if (f) std::fclose(f); }
bool MoveFileExW(const wchar_t* src, const wchar_t* dst, DWORD) {
  std::error_code ec;
  fs::rename(Narrow(src), Narrow(dst), ec);
  return !ec;
}
DWORD GetEnvironmentVariableW(const wchar_t*, wchar_t*, DWORD) { return 0; }

struct ArchiveStub {
  std::wstring root;
  std::vector<std::wstring> more;
  int effort = 7;
  bool remove = true, watch = false, gifs = false, import = false, resume = false, atSignIn = false;
  std::wstring state = L"idle";
} g_archive;

std::wstring g_settings_path;
fs::path g_license_path;
std::string g_device;
bool g_packaged = true;

std::wstring SettingsPath() { return g_settings_path; }
fs::path LicenseFile() { return g_license_path; }
const std::string& Device() { return g_device; }
bool Packaged() { return g_packaged; }
RapierLicense::Key ProKey() {
  RapierLicense::Key key{};
  RapierLicense::DecodeKey(RAPIER_PRO_PUBLIC_KEY, key);
  return key;
}

${quoteFn}
${parseFlatFn}
${saveSettingsFn}
${loadSettingsFn}

int CheckBackgroundStart() {
  const bool g_background = true;
  ${bgBlock}
  return 1;  // reached window/WebView creation
}

int main(int argc, char** argv) {
  assert(argc == 4);
  const fs::path dir(argv[1]);
  g_device = argv[2];
  const std::string valid_code = argv[3];
  g_settings_path = Wide((dir / "archive.json").string());
  g_license_path = dir / "license.txt";

  // 1. Free scan saved a root without pressing Start: background sign-in must exit 0.
  g_archive = {};
  g_archive.root = L"C:\\\\Photos";
  g_archive.atSignIn = false;
  SaveArchiveSettings();
  g_archive = {};
  assert(CheckBackgroundStart() == 0);

  // 2. User pressed Start (atSignIn = true), run finished (state = done -> resume = false), NO license yet: must exit 0 before WebView2!
  g_archive = {};
  g_archive.root = L"C:\\\\Photos";
  g_archive.state = L"done";
  g_archive.atSignIn = true;
  SaveArchiveSettings();
  g_archive = {};
  assert(CheckBackgroundStart() == 0);

  // 3. Valid license redeemed: finished run with atSignIn = true proceeds to convert new photos at sign-in (returns 1).
  assert(RapierLicense::Redeem(valid_code, kArchiveProduct, g_device, "JPEG XL Converter", ProKey(), g_license_path).unlocked);
  g_archive = {};
  assert(CheckBackgroundStart() == 1);
  assert(g_archive.atSignIn && !g_archive.resume);

  // 4. User pressed Stop (!closing): clears atSignIn = false -> next sign-in exits 0 even with valid license!
  g_archive.state = L"idle";
  g_archive.atSignIn = false;
  SaveArchiveSettings();
  g_archive = {};
  assert(CheckBackgroundStart() == 0);

  // 5. Legacy archive.json without "signin": "resume":false -> exits 0; "resume":true -> proceeds when licensed.
  { std::ofstream f(dir / "archive.json", std::ios::binary | std::ios::trunc); f << "{\\"root\\":\\"C:\\\\\\\\Photos\\",\\"resume\\":false}"; }
  g_archive = {};
  assert(CheckBackgroundStart() == 0);
  { std::ofstream f(dir / "archive.json", std::ios::binary | std::ios::trunc); f << "{\\"root\\":\\"C:\\\\\\\\Photos\\",\\"resume\\":true}"; }
  g_archive = {};
  assert(CheckBackgroundStart() == 1);
  return 0;
}
`);
		const bin = join(work, 'driver');
		const compile = spawnSync(
			process.env.CXX || 'g++',
			[
				'-std=c++20', '-O2', '-Wall', '-Wextra', '-Werror',
				'-I' + winDir, '-DCONVERTER_PACKAGE_REQUIRED=1', `-DRAPIER_PRO_PUBLIC_KEY="${kp.publicKey}"`,
				driver, '-o', bin,
			],
			{encoding: 'utf8', timeout: 60000},
		);
		assert.equal(compile.status, 0, compile.stdout + compile.stderr);
		const run = spawnSync(bin, [work, dev, validCode], {encoding: 'utf8', timeout: 30000});
		assert.equal(run.status, 0, run.stdout + run.stderr);
	} finally {
		rmSync(work, {recursive: true, force: true});
	}
});

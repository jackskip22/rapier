// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

test('rapier.cpp releases g_sync, g_proState, and WinRT share handles before winrt::uninit_apartment()', () => {
	const rapier = readFileSync(join(repoRoot, 'windows/rapier.cpp'), 'utf8');
	const mainTail = rapier.slice(rapier.lastIndexOf('while (GetMessageW('));
	const uninitIdx = mainTail.indexOf('winrt::uninit_apartment();');
	assert(uninitIdx > 0, 'wWinMain must uninitialize the WinRT apartment');

	const beforeUninit = mainTail.slice(0, uninitIdx);
	for (const required of [
		'g_sync.reset();',
		'g_proState.reset();',
		'g_shareManager = nullptr;',
		'g_shareFile = nullptr;',
		'g_shareLookup = nullptr;',
	]) {
		assert(beforeUninit.includes(required), `missing "${required}" before winrt::uninit_apartment()`);
	}
});

test('converter.cpp clears g_live, g_saveAs, and g_unmatched before WebView2 environment teardown and CoUninitialize()', () => {
	const converter = readFileSync(join(repoRoot, 'windows/converter/converter.cpp'), 'utf8');
	const runTail = converter.slice(converter.lastIndexOf('while (GetMessageW('));
	const envIdx = runTail.indexOf('g_environment = nullptr;');
	const coUninitIdx = runTail.indexOf('CoUninitialize();');
	assert(envIdx > 0 && coUninitIdx > envIdx, 'RapierConverterRun must release WebView2 before CoUninitialize()');

	const beforeEnvReset = runTail.slice(0, envIdx);
	for (const required of [
		'g_live.clear();',
		'g_saveAs.clear();',
		'g_unmatched.clear();',
	]) {
		assert(beforeEnvReset.includes(required), `missing "${required}" before WebView2 environment reset`);
	}

	const work = mkdtempSync(join(tmpdir(), 'win-exit-release-'));
	try {
		const rapierFull = readFileSync(join(repoRoot, 'windows/rapier.cpp'), 'utf8');
		const rapierExit = rapierFull.slice(
			rapierFull.lastIndexOf('g_io.reset();'),
			rapierFull.lastIndexOf('winrt::uninit_apartment();') + 'winrt::uninit_apartment();'.length,
		);
		const convExit = runTail.slice(
			runTail.indexOf('g_live.clear();'),
			runTail.indexOf('CoUninitialize();') + 'CoUninitialize();'.length,
		);
		const driver = join(work, 'driver.cpp');
		writeFileSync(driver, `#include <cassert>
#include <cstdint>
#include <map>
#include <memory>
#include <optional>
#include <string>
#include <vector>

bool g_winrt_alive = true;
bool g_com_alive = true;

struct WinRtRef {
  bool held = false;
  WinRtRef() = default;
  explicit WinRtRef(std::nullptr_t) : held(false) {}
  static WinRtRef Make() { WinRtRef r; r.held = true; return r; }
  WinRtRef(const WinRtRef&) = default;
  WinRtRef& operator=(const WinRtRef&) = default;
  WinRtRef& operator=(std::nullptr_t) {
    if (held) assert(g_winrt_alive);
    held = false;
    return *this;
  }
  ~WinRtRef() {
    if (held) assert(g_winrt_alive);
  }
};

struct ComRef {
  bool held = false;
  ComRef() = default;
  explicit ComRef(bool h) : held(h) {}
  ComRef& operator=(std::nullptr_t) {
    if (held) assert(g_com_alive);
    held = false;
    return *this;
  }
  ~ComRef() {
    if (held) assert(g_com_alive);
  }
};

struct DummyIo {};
struct DummySync {};
std::unique_ptr<DummyIo> g_io = std::make_unique<DummyIo>();
std::unique_ptr<DummySync> g_sync = std::make_unique<DummySync>();
struct DummyNotes {};
std::unique_ptr<DummyNotes> g_notesLeases = std::make_unique<DummyNotes>();
std::unique_ptr<DummyNotes> g_lockedStore = std::make_unique<DummyNotes>();
std::unique_ptr<DummyNotes> g_notesStore = std::make_unique<DummyNotes>();
std::map<std::wstring, DummyNotes> g_folders{{L"folder", DummyNotes{}}};
void CancelLockedTransfer() {}
void* g_slotMutex = nullptr;
namespace RapierWindows { void ReleaseSlot(void*&) {} }
std::optional<WinRtRef> g_proState = WinRtRef::Make();
WinRtRef g_shareManager = WinRtRef::Make();
WinRtRef g_shareFile = WinRtRef::Make();
WinRtRef g_shareLookup = WinRtRef::Make();
namespace winrt { void uninit_apartment() { g_winrt_alive = false; } }

std::map<std::uint64_t, ComRef> g_live;
std::vector<ComRef> g_saveAs;
std::map<std::wstring, ComRef> g_unmatched;
ComRef g_controller{true}, g_webview{true}, g_environment{true};
bool roInitialized = false;
void (*roUninit)() = nullptr;
void* combase = nullptr;
void FreeLibrary(void*) {}
void CoUninitialize() { g_com_alive = false; }

int main() {
  g_live.emplace(1, ComRef{true});
  g_saveAs.emplace_back(true);
  g_unmatched.emplace(L"blob:1", ComRef{true});

  {
    ${rapierExit}
  }
  {
    ${convExit}
  }
  assert(!g_winrt_alive && !g_com_alive);
  assert(!g_notesLeases && !g_lockedStore && !g_notesStore && g_folders.empty());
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

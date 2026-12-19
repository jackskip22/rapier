// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const convPath = join(repoRoot, 'windows/converter/converter.cpp');

test('converter.cpp WM_COPYDATA returns TRUE before Admit runs and dispatches queued handover once on kAdmitMessage', () => {
	const cpp = readFileSync(convPath, 'utf8');
	const copyStart = cpp.indexOf('    case WM_COPYDATA: {');
	const saveAsStart = cpp.indexOf('    case kSaveAsMessage:', copyStart);
	assert(copyStart > 0 && saveAsStart > copyStart);
	const copyBlock = cpp.slice(copyStart, saveAsStart);

	assert.doesNotMatch(copyBlock, /\bAdmit\s*\(/, 'WM_COPYDATA must not call Admit synchronously');
	assert.match(copyBlock, /PostMessageW\(window,\s*kAdmitMessage\b/, 'WM_COPYDATA must post kAdmitMessage');

	const admitCaseStart = cpp.indexOf('    case kAdmitMessage: {');
	assert(admitCaseStart > saveAsStart, 'WindowProc must handle kAdmitMessage');
	const admitCaseEnd = cpp.indexOf('      return 0;\n    }', admitCaseStart) + '      return 0;\n    }'.length;
	const admitCaseBlock = cpp.slice(admitCaseStart, admitCaseEnd);

	const handOverFns = cpp.slice(
		cpp.indexOf('std::wstring HandOverText('),
		cpp.indexOf('void ApplyDark('),
	);

	const work = mkdtempSync(join(tmpdir(), 'conv-handover-nb-'));
	try {
		const driver = join(work, 'driver.cpp');
		writeFileSync(driver, `#include <cassert>
#include <cstdint>
#include <deque>
#include <string>
#include <vector>

using HWND = void*;
using UINT = unsigned int;
using DWORD = unsigned long;
using ULONG_PTR = std::uintptr_t;
using WPARAM = std::uintptr_t;
using LPARAM = std::intptr_t;
using LRESULT = std::intptr_t;
using BOOL = int;
constexpr BOOL TRUE = 1;
constexpr BOOL FALSE = 0;
constexpr int SW_SHOW = 5;
constexpr int SW_RESTORE = 9;
constexpr UINT WM_COPYDATA = 0x004A;
constexpr UINT WM_APP = 0x8000;
constexpr ULONG_PTR kHandOver = 0x4A584C31;
constexpr std::size_t kHandOverChars = 4u * 1024u * 1024u;
constexpr UINT kAdmitMessage = WM_APP + 7;

struct COPYDATASTRUCT {
  ULONG_PTR dwData;
  DWORD cbData;
  void* lpData;
};

bool IsWindowVisible(HWND) { return true; }
bool IsIconic(HWND) { return false; }
void ShowWindow(HWND, int) {}
void SetForegroundWindow(HWND) {}

std::deque<std::wstring> g_handedOver;
std::vector<UINT> g_posted;
bool g_post_ok = true;
int g_admit_calls = 0;
std::vector<std::wstring> g_last_paths;
bool g_last_convert = false;

BOOL PostMessageW(HWND, UINT msg, WPARAM, LPARAM) {
  if (!g_post_ok) return FALSE;
  g_posted.push_back(msg);
  return TRUE;
}
void Admit(const std::vector<std::wstring>& paths, bool convert) {
  ++g_admit_calls;
  g_last_paths = paths;
  g_last_convert = convert;
}

${handOverFns}

LRESULT Dispatch(HWND window, UINT message, LPARAM lParam) {
  switch (message) {
${copyBlock}
${admitCaseBlock}
  }
  return 0;
}

int main() {
  HWND hwnd = reinterpret_cast<HWND>(0x1);
  const std::vector<std::wstring> sent = {L"rapier-pro-jpegxl:RPRO2.a.b", L"C:\\\\Photos\\\\a.jpg"};
  const std::wstring wire = HandOverText(sent, true);
  COPYDATASTRUCT cds{
      kHandOver,
      static_cast<DWORD>(wire.size() * sizeof(wchar_t)),
      const_cast<wchar_t*>(wire.data()),
  };

  assert(Dispatch(hwnd, WM_COPYDATA, reinterpret_cast<LPARAM>(&cds)) == TRUE);
  assert(g_admit_calls == 0);
  assert(g_posted.size() == 1 && g_posted[0] == kAdmitMessage);

  Dispatch(hwnd, kAdmitMessage, 0);
  assert(g_admit_calls == 1);
  assert(g_last_paths == sent && g_last_convert == true);
  assert(g_handedOver.empty());

  g_post_ok = false;
  assert(Dispatch(hwnd, WM_COPYDATA, reinterpret_cast<LPARAM>(&cds)) == FALSE);
  assert(g_handedOver.empty());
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

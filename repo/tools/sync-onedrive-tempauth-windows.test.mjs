// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {spawn, execFileSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, writeFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import http from 'node:http';
import {otherWorld, REGISTRATIONS} from './witnesses/_other-storage-fakes.mjs';
import {beginProviderSignIn, providerOAuth} from '../notes/sync-providers.mjs';
import {createOneDrivePlainStore} from '../notes/plain-onedrive.mjs';
import {createProviderSession} from '../notes/sync-provider-session.mjs';
import {createWindowsFetch, WINDOWS_REDIRECTS} from '../notes/sync-windows.mjs';
import {createFolder} from '../notes/folder.mjs';
import {emptyIndex, serializeIndex} from '../notes/model.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoDir = resolve(here, '..');
const windowsIncludeDir = resolve(repoDir, 'windows');
const te = new TextEncoder();
const ONEDRIVE_SCOPES = 'https://graph.microsoft.com/Files.ReadWrite.AppFolder offline_access';
const ALLOWED_FILE_HOSTS = new Set([
	'fixture.files.1drv.com',
	'public.bn.files.1drv.com',
	'contoso.sharepoint.com',
	'my.microsoftpersonalcontent.com',
]);

const WIN32_POSIX_SHIM = String.raw`#pragma once
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <sys/select.h>
#include <netinet/in.h>
#include <arpa/inet.h>
#include <fcntl.h>
#include <unistd.h>
#include <cerrno>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <codecvt>
#include <locale>
#include <string>
#include <vector>

using BOOL = int;
constexpr BOOL TRUE = 1;
constexpr BOOL FALSE = 0;
using BYTE = unsigned char;
using UCHAR = unsigned char;
using PUCHAR = unsigned char*;
using DWORD = std::uint32_t;
using ULONG = std::uint32_t;
using DWORD_PTR = std::uintptr_t;
using LPVOID = void*;
using LPCVOID = const void*;
using WCHAR = wchar_t;
using PWSTR = wchar_t*;
using LPWSTR = wchar_t*;
using LPCWSTR = const wchar_t*;
using HANDLE = void*;
#define INVALID_HANDLE_VALUE reinterpret_cast<HANDLE>(static_cast<std::intptr_t>(-1))
#define CALLBACK

union LARGE_INTEGER { std::int64_t QuadPart; };
using HRESULT = long;
#define SUCCEEDED(hr) ((hr) >= 0)

constexpr DWORD CP_UTF8 = 65001;
constexpr DWORD MB_ERR_INVALID_CHARS = 8;
constexpr DWORD WC_ERR_INVALID_CHARS = 128;

constexpr DWORD ERROR_SUCCESS = 0;
constexpr DWORD ERROR_FILE_NOT_FOUND = 2;
constexpr DWORD ERROR_INSUFFICIENT_BUFFER = 122;
constexpr DWORD ERROR_ALREADY_EXISTS = 183;
constexpr DWORD ERROR_IO_PENDING = 997;

inline thread_local DWORD g_last_error = 0;
inline DWORD GetLastError() { return g_last_error; }
inline void SetLastError(DWORD e) { g_last_error = e; }

inline bool ValidUtf8(const char* s, std::size_t n) {
  for (std::size_t i = 0; i < n;) {
    unsigned char c = static_cast<unsigned char>(s[i]);
    std::size_t len = 0; std::uint32_t cp = 0, minCp = 0;
    if (c < 0x80) { len = 1; cp = c; minCp = 0; }
    else if ((c & 0xE0) == 0xC0) { len = 2; cp = c & 0x1F; minCp = 0x80; }
    else if ((c & 0xF0) == 0xE0) { len = 3; cp = c & 0x0F; minCp = 0x800; }
    else if ((c & 0xF8) == 0xF0) { len = 4; cp = c & 0x07; minCp = 0x10000; }
    else return false;
    if (i + len > n) return false;
    for (std::size_t k = 1; k < len; ++k) {
      unsigned char cc = static_cast<unsigned char>(s[i + k]);
      if ((cc & 0xC0) != 0x80) return false;
      cp = (cp << 6) | (cc & 0x3F);
    }
    if (cp < minCp || cp > 0x10FFFF || (cp >= 0xD800 && cp <= 0xDFFF)) return false;
    i += len;
  }
  return true;
}

inline int MultiByteToWideChar(DWORD, DWORD, const char* src, int srcLen, wchar_t* dst, int dstLen) {
  if (srcLen <= 0 || !ValidUtf8(src, static_cast<std::size_t>(srcLen))) return 0;
  std::wstring_convert<std::codecvt_utf8<wchar_t>> conv;
  std::wstring w = conv.from_bytes(src, src + srcLen);
  if (dstLen == 0) return static_cast<int>(w.size());
  if (dstLen < static_cast<int>(w.size())) return 0;
  std::memcpy(dst, w.data(), w.size() * sizeof(wchar_t));
  return static_cast<int>(w.size());
}

inline int WideCharToMultiByte(DWORD, DWORD, const wchar_t* src, int srcLen, char* dst, int dstLen, const char*, BOOL*) {
  if (srcLen <= 0) return 0;
  for (int i = 0; i < srcLen; ++i) if (src[i] >= 0xD800 && src[i] <= 0xDFFF) return 0;
  std::wstring_convert<std::codecvt_utf8<wchar_t>> conv;
  std::string u = conv.to_bytes(src, src + srcLen);
  if (dstLen == 0) return static_cast<int>(u.size());
  if (dstLen < static_cast<int>(u.size())) return 0;
  std::memcpy(dst, u.data(), u.size());
  return static_cast<int>(u.size());
}

inline std::string PosixPath(const std::wstring& w) {
  std::wstring clean = w.rfind(L"\\\\?\\", 0) == 0 ? w.substr(4) : w;
  for (auto& c : clean) if (c == L'\\') c = L'/';
  std::wstring_convert<std::codecvt_utf8<wchar_t>> conv;
  return conv.to_bytes(clean);
}

// Security / SID / ACL shims
using PSID = DWORD*;
using PSECURITY_DESCRIPTOR = void*;
using SECURITY_DESCRIPTOR_CONTROL = unsigned short;
constexpr SECURITY_DESCRIPTOR_CONTROL SE_DACL_PROTECTED = 0x1000;
constexpr DWORD SDDL_REVISION_1 = 1;
constexpr DWORD TOKEN_QUERY = 8;
enum TOKEN_INFORMATION_CLASS { TokenUser = 1 };
struct SID_AND_ATTRIBUTES { PSID Sid; DWORD Attributes; };
struct TOKEN_USER { SID_AND_ATTRIBUTES User; };
enum SE_OBJECT_TYPE { SE_FILE_OBJECT = 1 };
constexpr DWORD OWNER_SECURITY_INFORMATION = 1;
constexpr DWORD DACL_SECURITY_INFORMATION = 4;
struct ACE_HEADER { BYTE AceType; BYTE AceFlags; unsigned short AceSize; };
struct ACCESS_ALLOWED_ACE { ACE_HEADER Header; DWORD Mask; DWORD SidStart; };
constexpr BYTE ACCESS_ALLOWED_ACE_TYPE = 0;
constexpr BYTE INHERIT_ONLY_ACE = 8;
constexpr DWORD FILE_ALL_ACCESS = 0x1F01FF;
enum WELL_KNOWN_SID_TYPE { WinLocalSystemSid = 22 };
struct PACL_STRUCT { DWORD AceCount; ACCESS_ALLOWED_ACE Ace; };
using PACL = PACL_STRUCT*;
struct SECURITY_ATTRIBUTES { DWORD nLength; LPVOID lpSecurityDescriptor; BOOL bInheritHandle; };

struct PosixHandle { int fd = -1; bool isDir = false; bool deleteOnClose = false; std::string path; };
inline DWORD g_fake_sid = 0x12345678;

inline HANDLE GetCurrentProcess() { return reinterpret_cast<HANDLE>(1); }
inline BOOL OpenProcessToken(HANDLE, DWORD, HANDLE* out) {
  auto* h = new PosixHandle(); *out = h; return TRUE;
}
inline BOOL GetTokenInformation(HANDLE, TOKEN_INFORMATION_CLASS, LPVOID info, DWORD len, DWORD* retLen) {
  *retLen = sizeof(TOKEN_USER);
  if (!info || len < sizeof(TOKEN_USER)) { SetLastError(ERROR_INSUFFICIENT_BUFFER); return FALSE; }
  static_cast<TOKEN_USER*>(info)->User.Sid = &g_fake_sid;
  static_cast<TOKEN_USER*>(info)->User.Attributes = 0;
  return TRUE;
}
inline BOOL ConvertSidToStringSidW(PSID, LPWSTR* out) {
  const wchar_t s[] = L"S-1-5-21-1";
  auto* buf = static_cast<wchar_t*>(std::malloc(sizeof(s)));
  std::memcpy(buf, s, sizeof(s)); *out = buf; return TRUE;
}
inline BOOL ConvertStringSecurityDescriptorToSecurityDescriptorW(LPCWSTR, DWORD, PSECURITY_DESCRIPTOR* out, ULONG*) {
  auto* acl = static_cast<PACL_STRUCT*>(std::malloc(sizeof(PACL_STRUCT)));
  acl->AceCount = 1;
  acl->Ace.Header.AceType = ACCESS_ALLOWED_ACE_TYPE;
  acl->Ace.Header.AceFlags = 0;
  acl->Ace.Mask = FILE_ALL_ACCESS;
  acl->Ace.SidStart = g_fake_sid;
  *out = acl; return TRUE;
}
inline void LocalFree(void* p) { std::free(p); }
inline DWORD GetSecurityInfo(HANDLE, SE_OBJECT_TYPE, DWORD, PSID* owner, PSID*, PACL* dacl, PACL*, PSECURITY_DESCRIPTOR* desc) {
  auto* acl = static_cast<PACL_STRUCT*>(std::malloc(sizeof(PACL_STRUCT)));
  acl->AceCount = 1;
  acl->Ace.Header.AceType = ACCESS_ALLOWED_ACE_TYPE;
  acl->Ace.Header.AceFlags = 0;
  acl->Ace.Mask = FILE_ALL_ACCESS;
  acl->Ace.SidStart = g_fake_sid;
  if (owner) *owner = &g_fake_sid;
  if (dacl) *dacl = acl;
  if (desc) *desc = acl;
  return ERROR_SUCCESS;
}
inline BOOL EqualSid(PSID a, PSID b) { return a && b && *a == *b; }
inline BOOL GetSecurityDescriptorControl(PSECURITY_DESCRIPTOR, SECURITY_DESCRIPTOR_CONTROL* ctrl, DWORD* rev) {
  *ctrl = SE_DACL_PROTECTED; *rev = 1; return TRUE;
}
inline BOOL GetAce(PACL acl, DWORD idx, void** ace) {
  if (!acl || idx >= acl->AceCount) return FALSE;
  *ace = &acl->Ace; return TRUE;
}
inline BOOL IsWellKnownSid(PSID, WELL_KNOWN_SID_TYPE) { return FALSE; }

// Filesystem shims
constexpr DWORD FILE_ATTRIBUTE_DIRECTORY = 0x10;
constexpr DWORD FILE_ATTRIBUTE_NORMAL = 0x80;
constexpr DWORD FILE_ATTRIBUTE_TEMPORARY = 0x100;
constexpr DWORD FILE_ATTRIBUTE_REPARSE_POINT = 0x400;
constexpr DWORD FILE_LIST_DIRECTORY = 1, FILE_READ_ATTRIBUTES = 0x80, FILE_WRITE_ATTRIBUTES = 0x100;
constexpr DWORD READ_CONTROL = 0x20000, DELETE = 0x10000, GENERIC_READ = 0x80000000U, GENERIC_WRITE = 0x40000000U;
constexpr DWORD FILE_SHARE_READ = 1, FILE_SHARE_WRITE = 2;
constexpr DWORD CREATE_NEW = 1, OPEN_EXISTING = 3, OPEN_ALWAYS = 4;
constexpr DWORD FILE_FLAG_WRITE_THROUGH = 0x80000000U, FILE_FLAG_BACKUP_SEMANTICS = 0x02000000U, FILE_FLAG_OPEN_REPARSE_POINT = 0x00200000U;
constexpr DWORD FILE_TYPE_DISK = 1;
constexpr DWORD MOVEFILE_REPLACE_EXISTING = 1, MOVEFILE_WRITE_THROUGH = 8;

struct BY_HANDLE_FILE_INFORMATION {
  DWORD dwFileAttributes;
  DWORD dwVolumeSerialNumber;
  DWORD nFileIndexHigh;
  DWORD nFileIndexLow;
};
enum FILE_INFO_BY_HANDLE_CLASS { FileBasicInfo = 0, FileDispositionInfo = 4 };
struct FILE_BASIC_INFO { DWORD FileAttributes; };
struct FILE_DISPOSITION_INFO { BOOL DeleteFile; };

inline BOOL CloseHandle(HANDLE raw) {
  if (!raw || raw == INVALID_HANDLE_VALUE) return FALSE;
  auto* h = static_cast<PosixHandle*>(raw);
  if (h->fd >= 0) ::close(h->fd);
  if (h->deleteOnClose && !h->path.empty()) ::unlink(h->path.c_str());
  delete h;
  return TRUE;
}
inline BOOL CreateDirectoryW(LPCWSTR path, SECURITY_ATTRIBUTES*) {
  std::string p = PosixPath(path);
  if (::mkdir(p.c_str(), 0700) == 0) { SetLastError(0); return TRUE; }
  SetLastError(errno == EEXIST ? ERROR_ALREADY_EXISTS : 1);
  return FALSE;
}
inline DWORD GetFileAttributesW(LPCWSTR path) {
  struct stat st{};
  if (::lstat(PosixPath(path).c_str(), &st) != 0) return 0xFFFFFFFFU;
  if (S_ISLNK(st.st_mode)) return FILE_ATTRIBUTE_REPARSE_POINT;
  return S_ISDIR(st.st_mode) ? FILE_ATTRIBUTE_DIRECTORY : FILE_ATTRIBUTE_NORMAL;
}
inline HANDLE CreateFileW(LPCWSTR wpath, DWORD access, DWORD, SECURITY_ATTRIBUTES*, DWORD disp, DWORD, HANDLE) {
  std::string p = PosixPath(wpath);
  struct stat st{};
  bool exists = (::lstat(p.c_str(), &st) == 0);
  if (exists && S_ISLNK(st.st_mode)) { SetLastError(1); return INVALID_HANDLE_VALUE; }
  if (exists && S_ISDIR(st.st_mode)) {
    int fd = ::open(p.c_str(), O_RDONLY | O_DIRECTORY);
    if (fd < 0) { SetLastError(ERROR_FILE_NOT_FOUND); return INVALID_HANDLE_VALUE; }
    auto* h = new PosixHandle{fd, true, false, p};
    return h;
  }
  int flags = (access & GENERIC_WRITE) ? ((access & GENERIC_READ) ? O_RDWR : O_WRONLY) : O_RDONLY;
  if (disp == CREATE_NEW) flags |= O_CREAT | O_EXCL;
  else if (disp == OPEN_ALWAYS) flags |= O_CREAT;
  int fd = ::open(p.c_str(), flags, 0600);
  if (fd < 0) {
    SetLastError(errno == ENOENT ? ERROR_FILE_NOT_FOUND : errno == EEXIST ? ERROR_ALREADY_EXISTS : 1);
    return INVALID_HANDLE_VALUE;
  }
  auto* h = new PosixHandle{fd, false, false, p};
  return h;
}
inline DWORD GetFileType(HANDLE) { return FILE_TYPE_DISK; }
inline BOOL GetFileInformationByHandle(HANDLE raw, BY_HANDLE_FILE_INFORMATION* info) {
  auto* h = static_cast<PosixHandle*>(raw);
  struct stat st{};
  if (::fstat(h->fd, &st) != 0) return FALSE;
  info->dwFileAttributes = S_ISDIR(st.st_mode) ? FILE_ATTRIBUTE_DIRECTORY : FILE_ATTRIBUTE_NORMAL;
  info->dwVolumeSerialNumber = static_cast<DWORD>(st.st_dev);
  info->nFileIndexHigh = static_cast<DWORD>((static_cast<std::uint64_t>(st.st_ino) >> 32) & 0xFFFFFFFFU);
  info->nFileIndexLow = static_cast<DWORD>(st.st_ino & 0xFFFFFFFFU);
  return TRUE;
}
inline BOOL GetFileSizeEx(HANDLE raw, LARGE_INTEGER* sz) {
  auto* h = static_cast<PosixHandle*>(raw);
  struct stat st{};
  if (::fstat(h->fd, &st) != 0) return FALSE;
  sz->QuadPart = st.st_size;
  return TRUE;
}
inline BOOL ReadFile(HANDLE raw, LPVOID buf, DWORD len, DWORD* got, void*) {
  auto* h = static_cast<PosixHandle*>(raw);
  ssize_t r = ::pread(h->fd, buf, len, 0);
  if (r < 0) return FALSE;
  *got = static_cast<DWORD>(r);
  return TRUE;
}
inline BOOL WriteFile(HANDLE raw, LPCVOID buf, DWORD len, DWORD* wrote, void*) {
  auto* h = static_cast<PosixHandle*>(raw);
  ssize_t w = ::write(h->fd, buf, len);
  if (w < 0) return FALSE;
  *wrote = static_cast<DWORD>(w);
  return TRUE;
}
inline BOOL FlushFileBuffers(HANDLE raw) {
  auto* h = static_cast<PosixHandle*>(raw);
  return ::fsync(h->fd) == 0 ? TRUE : FALSE;
}
inline BOOL SetFileInformationByHandle(HANDLE raw, FILE_INFO_BY_HANDLE_CLASS cls, LPVOID info, DWORD) {
  auto* h = static_cast<PosixHandle*>(raw);
  if (cls == FileDispositionInfo) h->deleteOnClose = static_cast<FILE_DISPOSITION_INFO*>(info)->DeleteFile != FALSE;
  return TRUE;
}
inline BOOL MoveFileExW(LPCWSTR from, LPCWSTR to, DWORD) {
  return ::rename(PosixPath(from).c_str(), PosixPath(to).c_str()) == 0 ? TRUE : FALSE;
}

constexpr int FOLDERID_LocalAppData = 0, KF_FLAG_CREATE = 0;
inline HRESULT SHGetKnownFolderPath(int, int, HANDLE, PWSTR* out) {
  const wchar_t p[] = L"/tmp";
  auto* buf = static_cast<wchar_t*>(std::malloc(sizeof(p)));
  std::memcpy(buf, p, sizeof(p)); *out = buf; return 0;
}
inline void CoTaskMemFree(void* p) { std::free(p); }
inline void OutputDebugStringA(const char*) {}
inline void SecureZeroMemory(void* p, std::size_t n) { volatile unsigned char* v = static_cast<volatile unsigned char*>(p); while (n--) *v++ = 0; }

// SHA-256 + RNG + Base64 + DPAPI
using BCRYPT_ALG_HANDLE = void*;
using BCRYPT_HASH_HANDLE = void*;
constexpr LPCWSTR BCRYPT_SHA256_ALGORITHM = L"SHA256";
constexpr LPCWSTR BCRYPT_OBJECT_LENGTH = L"ObjectLength";
constexpr ULONG BCRYPT_USE_SYSTEM_PREFERRED_RNG = 2;

struct Sha256Ctx {
  std::uint32_t state[8];
  std::uint64_t bitlen;
  unsigned char data[64];
  std::size_t datalen;
};
inline void Sha256Transform(Sha256Ctx* ctx, const unsigned char data[64]) {
  static constexpr std::uint32_t k[64] = {
    0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
    0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
    0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
    0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
    0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
    0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
    0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
    0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2
  };
  auto rotr = [](std::uint32_t x, unsigned n) { return (x >> n) | (x << (32 - n)); };
  std::uint32_t m[64];
  for (int i = 0; i < 16; ++i)
    m[i] = (static_cast<std::uint32_t>(data[i*4]) << 24) | (static_cast<std::uint32_t>(data[i*4+1]) << 16) |
           (static_cast<std::uint32_t>(data[i*4+2]) << 8) | static_cast<std::uint32_t>(data[i*4+3]);
  for (int i = 16; i < 64; ++i) {
    std::uint32_t s0 = rotr(m[i-15], 7) ^ rotr(m[i-15], 18) ^ (m[i-15] >> 3);
    std::uint32_t s1 = rotr(m[i-2], 17) ^ rotr(m[i-2], 19) ^ (m[i-2] >> 10);
    m[i] = m[i-16] + s0 + m[i-7] + s1;
  }
  std::uint32_t a=ctx->state[0], b=ctx->state[1], c=ctx->state[2], d=ctx->state[3];
  std::uint32_t e=ctx->state[4], f=ctx->state[5], g=ctx->state[6], h=ctx->state[7];
  for (int i = 0; i < 64; ++i) {
    std::uint32_t S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
    std::uint32_t ch = (e & f) ^ ((~e) & g);
    std::uint32_t temp1 = h + S1 + ch + k[i] + m[i];
    std::uint32_t S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
    std::uint32_t maj = (a & b) ^ (a & c) ^ (b & c);
    std::uint32_t temp2 = S0 + maj;
    h = g; g = f; f = e; e = d + temp1; d = c; c = b; b = a; a = temp1 + temp2;
  }
  ctx->state[0]+=a; ctx->state[1]+=b; ctx->state[2]+=c; ctx->state[3]+=d;
  ctx->state[4]+=e; ctx->state[5]+=f; ctx->state[6]+=g; ctx->state[7]+=h;
}

inline int BCryptOpenAlgorithmProvider(BCRYPT_ALG_HANDLE* out, LPCWSTR, LPCWSTR, ULONG) { *out = reinterpret_cast<void*>(1); return 0; }
inline int BCryptCloseAlgorithmProvider(BCRYPT_ALG_HANDLE, ULONG) { return 0; }
inline int BCryptGetProperty(BCRYPT_ALG_HANDLE, LPCWSTR, PUCHAR out, ULONG, ULONG* got, ULONG) {
  DWORD sz = sizeof(Sha256Ctx); std::memcpy(out, &sz, sizeof(sz)); *got = sizeof(sz); return 0;
}
inline int BCryptCreateHash(BCRYPT_ALG_HANDLE, BCRYPT_HASH_HANDLE* out, PUCHAR, ULONG, PUCHAR, ULONG, ULONG) {
  auto* ctx = new Sha256Ctx{{0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19}, 0, {}, 0};
  *out = ctx; return 0;
}
inline int BCryptHashData(BCRYPT_HASH_HANDLE h, PUCHAR data, ULONG len, ULONG) {
  auto* ctx = static_cast<Sha256Ctx*>(h);
  for (ULONG i = 0; i < len; ++i) {
    ctx->data[ctx->datalen++] = data[i];
    if (ctx->datalen == 64) { Sha256Transform(ctx, ctx->data); ctx->bitlen += 512; ctx->datalen = 0; }
  }
  return 0;
}
inline int BCryptFinishHash(BCRYPT_HASH_HANDLE h, PUCHAR hash, ULONG, ULONG) {
  auto* ctx = static_cast<Sha256Ctx*>(h);
  std::size_t i = ctx->datalen;
  if (ctx->datalen < 56) { ctx->data[i++] = 0x80; while (i < 56) ctx->data[i++] = 0; }
  else { ctx->data[i++] = 0x80; while (i < 64) ctx->data[i++] = 0; Sha256Transform(ctx, ctx->data); std::memset(ctx->data, 0, 56); }
  ctx->bitlen += ctx->datalen * 8;
  for (int k = 0; k < 8; ++k) ctx->data[63 - k] = static_cast<unsigned char>((ctx->bitlen >> (k * 8)) & 0xFF);
  Sha256Transform(ctx, ctx->data);
  for (int j = 0; j < 8; ++j) {
    hash[j*4] = (ctx->state[j] >> 24) & 0xFF; hash[j*4+1] = (ctx->state[j] >> 16) & 0xFF;
    hash[j*4+2] = (ctx->state[j] >> 8) & 0xFF; hash[j*4+3] = ctx->state[j] & 0xFF;
  }
  return 0;
}
inline int BCryptDestroyHash(BCRYPT_HASH_HANDLE h) { delete static_cast<Sha256Ctx*>(h); return 0; }
inline int BCryptGenRandom(BCRYPT_ALG_HANDLE, PUCHAR buf, ULONG len, ULONG) {
  int fd = ::open("/dev/urandom", O_RDONLY);
  if (fd < 0) return -1;
  ULONG off = 0;
  while (off < len) { ssize_t r = ::read(fd, buf + off, len - off); if (r <= 0) { ::close(fd); return -1; } off += static_cast<ULONG>(r); }
  ::close(fd); return 0;
}

constexpr DWORD CRYPT_STRING_BASE64 = 1;
constexpr DWORD CRYPT_STRING_NOCRLF = 0x40000000U;
inline BOOL CryptBinaryToStringA(const BYTE* src, DWORD srcLen, DWORD, char* dst, DWORD* dstLen) {
  static const char tbl[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  std::string out; out.reserve(((srcLen + 2) / 3) * 4);
  for (DWORD i = 0; i < srcLen; i += 3) {
    std::uint32_t v = static_cast<std::uint32_t>(src[i]) << 16;
    if (i + 1 < srcLen) v |= static_cast<std::uint32_t>(src[i + 1]) << 8;
    if (i + 2 < srcLen) v |= static_cast<std::uint32_t>(src[i + 2]);
    out.push_back(tbl[(v >> 18) & 63]);
    out.push_back(tbl[(v >> 12) & 63]);
    out.push_back(i + 1 < srcLen ? tbl[(v >> 6) & 63] : '=');
    out.push_back(i + 2 < srcLen ? tbl[v & 63] : '=');
  }
  if (!dst) { *dstLen = static_cast<DWORD>(out.size() + 1); return TRUE; }
  if (*dstLen <= out.size()) return FALSE;
  std::memcpy(dst, out.c_str(), out.size() + 1);
  *dstLen = static_cast<DWORD>(out.size());
  return TRUE;
}
inline BOOL CryptStringToBinaryA(const char* src, DWORD srcLen, DWORD, BYTE* dst, DWORD* dstLen, DWORD*, DWORD*) {
  if (srcLen % 4 != 0) return FALSE;
  auto val = [](char c) -> int {
    if (c >= 'A' && c <= 'Z') return c - 'A';
    if (c >= 'a' && c <= 'z') return c - 'a' + 26;
    if (c >= '0' && c <= '9') return c - '0' + 52;
    if (c == '+') return 62;
    if (c == '/') return 63;
    return -1;
  };
  std::vector<BYTE> out;
  for (DWORD i = 0; i < srcLen; i += 4) {
    int a = val(src[i]), b = val(src[i+1]);
    int c = src[i+2] == '=' ? -2 : val(src[i+2]);
    int d = src[i+3] == '=' ? -2 : val(src[i+3]);
    if (a < 0 || b < 0 || c == -1 || d == -1 || (c == -2 && d != -2) || (c == -2 && i + 4 != srcLen)) return FALSE;
    std::uint32_t v = (static_cast<std::uint32_t>(a) << 18) | (static_cast<std::uint32_t>(b) << 12) |
                      (static_cast<std::uint32_t>(c < 0 ? 0 : c) << 6) | static_cast<std::uint32_t>(d < 0 ? 0 : d);
    out.push_back(static_cast<BYTE>((v >> 16) & 0xFF));
    if (c >= 0) out.push_back(static_cast<BYTE>((v >> 8) & 0xFF));
    if (d >= 0) out.push_back(static_cast<BYTE>(v & 0xFF));
  }
  if (!dst) { *dstLen = static_cast<DWORD>(out.size()); return TRUE; }
  if (*dstLen < out.size()) return FALSE;
  if (!out.empty()) std::memcpy(dst, out.data(), out.size());
  *dstLen = static_cast<DWORD>(out.size());
  return TRUE;
}

struct DATA_BLOB { DWORD cbData; BYTE* pbData; };
constexpr DWORD CRYPTPROTECT_UI_FORBIDDEN = 1;
inline BOOL CryptProtectData(DATA_BLOB* in, LPCWSTR, DATA_BLOB*, void*, void*, DWORD, DATA_BLOB* out) {
  out->cbData = in->cbData;
  out->pbData = static_cast<BYTE*>(std::malloc(in->cbData ? in->cbData : 1));
  for (DWORD i = 0; i < in->cbData; ++i) out->pbData[i] = in->pbData[i] ^ 0xA5;
  return TRUE;
}
inline BOOL CryptUnprotectData(DATA_BLOB* in, LPWSTR*, DATA_BLOB*, void*, void*, DWORD, DATA_BLOB* out) {
  out->cbData = in->cbData;
  out->pbData = static_cast<BYTE*>(std::malloc(in->cbData ? in->cbData : 1));
  for (DWORD i = 0; i < in->cbData; ++i) out->pbData[i] = in->pbData[i] ^ 0xA5;
  return TRUE;
}

// Shell
struct SHELLEXECUTEINFOW { DWORD cbSize; DWORD fMask; LPCWSTR lpVerb; LPCWSTR lpFile; int nShow; };
constexpr DWORD SEE_MASK_FLAG_NO_UI = 0x400, SEE_MASK_NOASYNC = 0x100;
constexpr int SW_SHOWNORMAL = 1;
inline BOOL ShellExecuteExW(SHELLEXECUTEINFOW*) { return FALSE; }

// Sockets
using SOCKET = int;
constexpr SOCKET INVALID_SOCKET = -1;
constexpr int SOCKET_ERROR = -1;
constexpr int SO_EXCLUSIVEADDRUSE = SO_REUSEADDR;
struct WSADATA {};
inline unsigned short MAKEWORD(int a, int b) { return static_cast<unsigned short>((b << 8) | a); }
inline int WSAStartup(unsigned short, WSADATA*) { return 0; }
inline int WSACleanup() { return 0; }
inline int closesocket(SOCKET s) { return ::close(s); }
inline int win32_setsockopt(SOCKET s, int level, int optname, const char* optval, socklen_t optlen) {
  if (level == SOL_SOCKET && (optname == SO_RCVTIMEO || optname == SO_SNDTIMEO) && optlen == sizeof(DWORD)) {
    DWORD ms = *reinterpret_cast<const DWORD*>(optval);
    timeval tv{static_cast<time_t>(ms / 1000), static_cast<suseconds_t>((ms % 1000) * 1000)};
    return ::setsockopt(s, level, optname, &tv, sizeof(tv));
  }
  return ::setsockopt(s, level, optname, optval, optlen);
}
#define setsockopt win32_setsockopt
inline SOCKET win32_accept(SOCKET s, sockaddr* addr, int* addrlen) {
  socklen_t len = addrlen ? static_cast<socklen_t>(*addrlen) : 0;
  SOCKET c = ::accept(s, addr, addrlen ? &len : nullptr);
  if (addrlen) *addrlen = static_cast<int>(len);
  return c;
}
#define accept win32_accept
inline int win32_select(int, fd_set* r, fd_set* w, fd_set* e, timeval* tv) { return ::select(FD_SETSIZE, r, w, e, tv); }
#define select win32_select

// WinHTTP compile-time stubs (Broker uses config.transport in tests)
using HINTERNET = void*;
struct WINHTTP_ASYNC_RESULT { DWORD dwError; };
constexpr DWORD ERROR_WINHTTP_INTERNAL_ERROR = 12004;
constexpr DWORD WINHTTP_CALLBACK_STATUS_REQUEST_ERROR = 1, WINHTTP_CALLBACK_STATUS_HANDLE_CLOSING = 2;
constexpr DWORD WINHTTP_CALLBACK_STATUS_SENDREQUEST_COMPLETE = 3, WINHTTP_CALLBACK_STATUS_HEADERS_AVAILABLE = 4, WINHTTP_CALLBACK_STATUS_READ_COMPLETE = 5;
constexpr DWORD WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY = 4;
#define WINHTTP_NO_PROXY_NAME nullptr
#define WINHTTP_NO_PROXY_BYPASS nullptr
constexpr DWORD WINHTTP_FLAG_ASYNC = 0x10000000U, INTERNET_DEFAULT_HTTPS_PORT = 443;
using INTERNET_PORT = std::uint16_t;
#define WINHTTP_NO_REFERER nullptr
#define WINHTTP_DEFAULT_ACCEPT_TYPES nullptr
constexpr DWORD WINHTTP_FLAG_SECURE = 0x00800000U;
constexpr DWORD WINHTTP_OPTION_DISABLE_FEATURE = 63, WINHTTP_DISABLE_COOKIES = 1, WINHTTP_DISABLE_REDIRECTS = 2, WINHTTP_DISABLE_AUTHENTICATION = 4;
constexpr DWORD WINHTTP_OPTION_REDIRECT_POLICY = 88, WINHTTP_OPTION_REDIRECT_POLICY_NEVER = 0;
constexpr DWORD WINHTTP_OPTION_AUTOLOGON_POLICY = 77, WINHTTP_AUTOLOGON_SECURITY_LEVEL_HIGH = 2;
constexpr DWORD WINHTTP_OPTION_MAX_RESPONSE_HEADER_SIZE = 92, WINHTTP_OPTION_ENABLE_FEATURE = 79, WINHTTP_ENABLE_SSL_REVOCATION = 1;
constexpr DWORD WINHTTP_CALLBACK_FLAG_ALL_COMPLETIONS = 1, WINHTTP_CALLBACK_FLAG_HANDLES = 2;
constexpr DWORD WINHTTP_OPTION_CONTEXT_VALUE = 45;
#define WINHTTP_NO_ADDITIONAL_HEADERS nullptr
#define WINHTTP_NO_REQUEST_DATA nullptr
constexpr DWORD WINHTTP_QUERY_STATUS_CODE = 19, WINHTTP_QUERY_FLAG_NUMBER = 0x20000000U, WINHTTP_QUERY_RAW_HEADERS_CRLF = 22;
#define WINHTTP_HEADER_NAME_BY_INDEX nullptr
#define WINHTTP_NO_HEADER_INDEX nullptr
using WINHTTP_STATUS_CALLBACK = void(*)(HINTERNET, DWORD_PTR, DWORD, LPVOID, DWORD);
#define WINHTTP_INVALID_STATUS_CALLBACK reinterpret_cast<WINHTTP_STATUS_CALLBACK>(-1)
inline HINTERNET WinHttpOpen(LPCWSTR, DWORD, LPCWSTR, LPCWSTR, DWORD) { return nullptr; }
inline BOOL WinHttpSetTimeouts(HINTERNET, int, int, int, int) { return FALSE; }
inline HINTERNET WinHttpConnect(HINTERNET, LPCWSTR, DWORD, DWORD) { return nullptr; }
inline HINTERNET WinHttpOpenRequest(HINTERNET, LPCWSTR, LPCWSTR, LPCWSTR, LPCWSTR, LPCWSTR*, DWORD) { return nullptr; }
inline BOOL WinHttpSetOption(HINTERNET, DWORD, void*, DWORD) { return FALSE; }
inline WINHTTP_STATUS_CALLBACK WinHttpSetStatusCallback(HINTERNET, WINHTTP_STATUS_CALLBACK, DWORD, DWORD_PTR) { return WINHTTP_INVALID_STATUS_CALLBACK; }
inline BOOL WinHttpSendRequest(HINTERNET, LPCWSTR, DWORD, const void*, DWORD, DWORD, DWORD_PTR) { return FALSE; }
inline BOOL WinHttpReceiveResponse(HINTERNET, void*) { return FALSE; }
inline BOOL WinHttpQueryHeaders(HINTERNET, DWORD, LPCWSTR, void*, DWORD*, DWORD*) { return FALSE; }
inline BOOL WinHttpReadData(HINTERNET, void*, DWORD, DWORD*) { return FALSE; }
inline BOOL WinHttpCloseHandle(HINTERNET) { return TRUE; }
`;

const BROKER_DRIVER_CPP = String.raw`#include "sync-native.h"
#include <iostream>

using namespace RapierSync;

static std::mutex g_stdio;
static std::condition_variable g_reply_cv;
static std::map<std::string, Json> g_replies;
static std::uint64_t g_tx_seq = 0;

static Json CallJs(const Json& msg) {
  std::unique_lock<std::mutex> lock(g_stdio);
  std::cout << msg.dump() << "\n" << std::flush;
  const std::string tx = String(msg, "tx", 64);
  g_reply_cv.wait(lock, [&] { return g_replies.count(tx) > 0; });
  Json out = std::move(g_replies[tx]);
  g_replies.erase(tx);
  return out;
}

int main(int argc, char** argv) {
  if (argc < 2) return 2;
  Config config;
  config.clients["drive"] = "fixture-client";
  config.clients["dropbox"] = "fixture-client";
  config.clients["onedrive"] = "fixture-client";
  config.vaultDirectory = Wide(argv[1]);
  config.openBrowser = [](const std::wstring& url) {
    std::string tx = "open-" + std::to_string(++g_tx_seq);
    Json msg = Json::object();
    msg["tx"] = tx;
    msg["kind"] = "openBrowser";
    msg["url"] = Utf8(url);
    const auto ans = CallJs(msg);
    return Flag(ans, "ok");
  };
  config.transport = [](Transfer& t) {
    std::string tx = "http-" + std::to_string(++g_tx_seq);
    Json msg = Json::object();
    msg["tx"] = tx;
    msg["kind"] = "transport";
    msg["service"] = t.service;
    msg["url"] = t.url;
    msg["method"] = t.method;
    msg["headers"] = t.headers;
    // Chunk base64 in 96 KiB slices because Unbase64 caps at kChunk (128 KiB).
    Json reqParts = Json::array();
    for (std::size_t at = 0; at < t.request.size(); at += 98304) {
      const auto n = std::min<std::size_t>(98304, t.request.size() - at);
      reqParts.push(Base64(t.request.data() + at, n));
    }
    msg["bodyParts"] = std::move(reqParts);
    const auto ans = CallJs(msg);
    t.status = static_cast<DWORD>(Number(ans, "status", 599));
    t.responseHeaders = *ans.find("headers");
    t.response.clear();
    for (const auto& part : ans.find("bodyParts")->items()) {
      const auto decoded = Unbase64(part.str());
      t.response.insert(t.response.end(), decoded.begin(), decoded.end());
    }
  };

  std::mutex wakeMutex;
  std::condition_variable wakeCv;
  bool woke = false;
  Broker broker(config, [&] {
    { std::lock_guard<std::mutex> lock(wakeMutex); woke = true; }
    wakeCv.notify_all();
  });

  std::thread drainer([&] {
    for (;;) {
      std::deque<Completion> done;
      {
        std::unique_lock<std::mutex> lock(wakeMutex);
        wakeCv.wait_for(lock, std::chrono::milliseconds(50), [&] { return woke; });
        woke = false;
      }
      done = broker.Drain();
      if (done.empty()) continue;
      std::lock_guard<std::mutex> io(g_stdio);
      for (const auto& c : done) {
        if (c.id == "__stop__") return;
        Json msg = Json::object();
        msg["kind"] = "completion";
        msg["id"] = c.id;
        msg["ok"] = c.ok;
        if (c.ok) msg["result"] = c.result;
        else { msg["error"] = c.error; msg["errorCode"] = c.errorCode; }
        std::cout << msg.dump() << "\n" << std::flush;
      }
    }
  });

  std::string line;
  while (std::getline(std::cin, line)) {
    if (line.empty()) continue;
    Json msg;
    if (!Json::parse(line, msg) || !msg.isObject()) continue;
    const auto kind = String(msg, "kind", 32);
    if (kind == "reply") {
      {
        std::lock_guard<std::mutex> lock(g_stdio);
        g_replies[String(msg, "tx", 64)] = *msg.find("value");
      }
      g_reply_cv.notify_all();
    } else if (kind == "checkTarget") {
      Json out = Json::object();
      out["kind"] = "checkTargetResult";
      out["id"] = String(msg, "id", 64);
      try {
        CheckTarget(String(msg, "service", 16), String(msg, "url", 16384), String(msg, "method", 16), *msg.find("headers"));
        out["ok"] = true;
      } catch (const Refusal& e) {
        out["ok"] = false;
        out["error"] = e.what();
      }
      std::lock_guard<std::mutex> lock(g_stdio);
      std::cout << out.dump() << "\n" << std::flush;
    } else if (kind == "submit") {
      const auto id = String(msg, "id", 64);
      const auto op = String(msg, "op", 64);
      const auto owner = Number(msg, "owner", 1024);
      if (!broker.Submit(owner, id, op, *msg.find("args"))) {
        Json out = Json::object();
        out["kind"] = "completion";
        out["id"] = id;
        out["ok"] = false;
        out["error"] = "broker refused submit";
        out["errorCode"] = "sync:busy";
        std::lock_guard<std::mutex> lock(g_stdio);
        std::cout << out.dump() << "\n" << std::flush;
      }
    } else if (kind == "quit") {
      break;
    }
  }
  broker.Submit(1, "__stop__", "sync.bootstrap", Json::object());
  drainer.join();
  return 0;
}
`;

let compiledDir = null, compiledBin = null;
function ensureNativeBinary() {
	if (compiledBin) return compiledBin;
	compiledDir = mkdtempSync(join(tmpdir(), 'rapier-win-tempauth-'));
	const shimDir = join(compiledDir, 'shim');
	mkdirSync(shimDir, {recursive: true});
	writeFileSync(join(shimDir, 'win32_posix_shim.h'), WIN32_POSIX_SHIM);
	for (const hdr of ['winsock2.h', 'ws2tcpip.h', 'windows.h', 'winhttp.h', 'bcrypt.h', 'wincrypt.h', 'shellapi.h', 'shlobj.h', 'aclapi.h', 'sddl.h']) {
		writeFileSync(join(shimDir, hdr), '#pragma once\n#include "win32_posix_shim.h"\n');
	}
	const driverCpp = join(compiledDir, 'driver.cpp');
	writeFileSync(driverCpp, BROKER_DRIVER_CPP);
	compiledBin = join(compiledDir, 'broker_driver');
	execFileSync('g++', ['-std=c++20', '-O2', '-pthread', '-I', shimDir, '-I', windowsIncludeDir, driverCpp, '-o', compiledBin], {stdio: 'pipe'});
	return compiledBin;
}

test.after(() => {
	if (compiledDir) rmSync(compiledDir, {recursive: true, force: true});
});

function makeTempauthWorld({omitRefreshToken = false} = {}) {
	const state = {
		tempauthRetired: false,
		rejectFileBearer: false,
		downloadUrlTransform: url => url,
		uploadUrlTransform: url => url,
		failOnce503OnFileHost: false,
		fileCalls: [],
		foreignCalls: [],
		liveTokens: new Set(),
	};
	const winReg = {...REGISTRATIONS, onedrive: {...REGISTRATIONS.onedrive, clientId: 'fixture-client', redirectUri: WINDOWS_REDIRECTS.onedrive}};
	const base = otherWorld({registrations: winReg, onedriveUploadHost: 'fixture.files.1drv.com'});

	async function fetch(input, init = {}) {
		const raw = String(input), url = new URL(raw), headers = new Headers(init.headers);
		const auth = headers.get('authorization');

		if (ALLOWED_FILE_HOSTS.has(url.hostname)) {
			state.fileCalls.push({href: url.href, host: url.hostname, method: (init.method || 'GET').toUpperCase(), auth});
			if (state.tempauthRetired) {
				if (!auth) return new Response(JSON.stringify({error: {code: 'unauthenticated'}}), {status: 401, headers: {'content-type': 'application/json'}});
				const bearer = auth.startsWith('Bearer ') ? auth.slice(7) : '';
				if (state.rejectFileBearer || !state.liveTokens.has(bearer)) {
					return new Response(JSON.stringify({error: {code: 'invalidAuthenticationToken'}}), {status: 401, headers: {'content-type': 'application/json'}});
				}
			} else if (auth) {
				return new Response('unexpected bearer while tempauth active', {status: 400});
			}
			if (state.failOnce503OnFileHost) {
				state.failOnce503OnFileHost = false;
				return new Response('transient', {status: 503, headers: {'retry-after': '0'}});
			}
			const rewritten = new URL(url.href);
			rewritten.hostname = 'fixture.files.1drv.com';
			const strippedHeaders = new Headers(headers);
			strippedHeaders.delete('authorization');
			return base.fetch(rewritten.href, {...init, headers: strippedHeaders});
		}

		if (url.origin !== 'https://graph.microsoft.com' && url.origin !== 'https://login.microsoftonline.com') {
			state.foreignCalls.push({href: url.href, auth});
			return new Response('foreign host reached', {status: 200});
		}

		const response = await base.fetch(input, init);
		if (url.origin === 'https://login.microsoftonline.com' && response.status === 200) {
			const body = await response.json();
			body.scope = ONEDRIVE_SCOPES;
			if (body?.access_token) state.liveTokens.add(body.access_token);
			if (omitRefreshToken) delete body.refresh_token;
			return Response.json(body);
		}
		if (url.origin === 'https://graph.microsoft.com' && (response.status === 200 || response.status === 201)) {
			const text = await response.text();
			if (!text) return new Response(null, {status: response.status, headers: response.headers});
			const json = JSON.parse(text);
			const patchRow = row => {
				if (row?.parentReference) row.parentReference.driveId = 'fixture-drive';
				if (row && typeof row['@microsoft.graph.downloadUrl'] === 'string') {
					row['@microsoft.graph.downloadUrl'] = state.downloadUrlTransform(row['@microsoft.graph.downloadUrl']);
				}
			};
			if (Array.isArray(json?.value)) json.value.forEach(patchRow);
			else patchRow(json);
			if (typeof json?.['@odata.deltaLink'] === 'string') {
				json['@odata.deltaLink'] = json['@odata.deltaLink'].replace('/me/drive<local-path>?', '/me/drive/delta?');
			}
			if (typeof json?.uploadUrl === 'string') json.uploadUrl = state.uploadUrlTransform(json.uploadUrl);
			return new Response(JSON.stringify(json), {status: response.status, headers: response.headers});
		}
		return response;
	}

	return {base, state, fetch};
}

function startNativeBroker(world) {
	const bin = ensureNativeBinary();
	const vaultDir = mkdtempSync(join(tmpdir(), 'rapier-win-vault-'));
	const child = spawn(bin, [vaultDir], {stdio: ['pipe', 'pipe', 'pipe']});
	let seq = 0;
	const pending = new Map();
	const send = obj => child.stdin.write(JSON.stringify(obj) + '\n');

	createInterface({input: child.stdout}).on('line', async line => {
		if (!line) return;
		const msg = JSON.parse(line);
		if (msg.kind === 'completion' || msg.kind === 'checkTargetResult') {
			const slot = pending.get(msg.id);
			if (!slot) return;
			pending.delete(msg.id);
			if (msg.kind === 'checkTargetResult') slot.resolve(msg);
			else if (msg.ok) slot.resolve(msg.result);
			else slot.reject(Object.assign(new Error(msg.errorCode || 'sync:fault'), {diagnostic: msg.error}));
			return;
		}
		if (msg.kind === 'openBrowser') {
			try {
				const callbackUrl = new URL(world.base.consent(msg.url));
				setTimeout(() => {
					const req = http.request({
						host: '127.0.0.1',
						port: Number(callbackUrl.port),
						path: callbackUrl.pathname + callbackUrl.search,
						method: 'GET',
						headers: {Host: '127.0.0.1:' + callbackUrl.port},
					}, res => { res.resume(); });
					req.on('error', () => {});
					req.end();
				}, 15);
				send({kind: 'reply', tx: msg.tx, value: {ok: true}});
			} catch {
				send({kind: 'reply', tx: msg.tx, value: {ok: false}});
			}
			return;
		}
		if (msg.kind === 'transport') {
			const chunks = (msg.bodyParts || []).map(b => Buffer.from(b, 'base64'));
			const reqBody = chunks.length ? Buffer.concat(chunks) : undefined;
			const res = await world.fetch(msg.url, {
				method: msg.method,
				headers: msg.headers,
				body: ['GET', 'HEAD'].includes(msg.method) ? undefined : reqBody,
			});
			const resBytes = Buffer.from(await res.arrayBuffer());
			const resHeaders = {};
			for (const [k, v] of res.headers.entries()) resHeaders[k] = v;
			resHeaders['content-length'] = String(resBytes.length);
			const bodyParts = [];
			for (let at = 0; at < resBytes.length; at += 98304) {
				bodyParts.push(resBytes.subarray(at, Math.min(resBytes.length, at + 98304)).toString('base64'));
			}
			send({kind: 'reply', tx: msg.tx, value: {status: res.status, headers: resHeaders, bodyParts}});
		}
	});

	const call = (op, args = {}, owner = 1) => new Promise((resolveCall, rejectCall) => {
		const id = 'j' + (++seq);
		pending.set(id, {resolve: resolveCall, reject: rejectCall});
		send({kind: 'submit', id, op, args, owner});
	});
	const checkTarget = (service, url, method, headers = {}) => new Promise(resolveCall => {
		const id = 'c' + (++seq);
		pending.set(id, {resolve: resolveCall});
		send({kind: 'checkTarget', id, service, url, method, headers});
	});
	const close = async () => {
		try { send({kind: 'quit'}); child.stdin.end(); } catch {}
		await new Promise(done => child.once('close', done));
		rmSync(vaultDir, {recursive: true, force: true});
	};
	return {call, checkTarget, close};
}

function makeFolder(id) {
	const data = new Map([['notes.json', te.encode(serializeIndex(emptyIndex()))]]);
	const store = {
		read: async key => data.get(key)?.slice() ?? null,
		list: async (prefix = '') => [...data.keys()]
			.filter(name => prefix ? name.startsWith(prefix + '/') && !name.slice(prefix.length + 1).includes('/') : !name.includes('/'))
			.map(name => prefix ? name.slice(prefix.length + 1) : name),
		write: async (key, bytes) => { data.set(key, bytes.slice()); },
		remove: async key => { data.delete(key); },
	};
	return {folder: createFolder({store, shared: false, namespace: () => id}), data};
}

async function seedRemoteStore(world) {
	const reg = {...REGISTRATIONS.onedrive, clientId: 'fixture-client', redirectUri: WINDOWS_REDIRECTS.onedrive};
	const began = await beginProviderSignIn('onedrive', reg);
	const back = new URL(world.base.consent(began.url));
	const token = await providerOAuth('onedrive', {fetch: world.fetch, ...reg}).exchange({
		code: back.searchParams.get('code'),
		verifier: began.verifier,
	});
	const store = createOneDrivePlainStore({fetch: world.fetch, wait: async () => {}, token, folder: 'Notes'});
	await store.destinationIdentity({create: true});
	await store.connect();
	return {store, token};
}

async function createWindowsOneDriveSession(world, broker, id) {
	const local = makeFolder(id);
	const bootstrap = {
		schema: 1,
		available: true,
		providers: {
			onedrive: {
				registered: true,
				qualified: true,
				available: true,
				clientId: 'fixture-client',
				redirectUri: WINDOWS_REDIRECTS.onedrive,
				scopes: ONEDRIVE_SCOPES,
			},
		},
	};
	const session = createProviderSession({
		folder: local.folder,
		provider: 'onedrive',
		windows: {call: broker.call, bootstrap},
		fetch: () => { assert.fail('Windows native Sync must not use browser fetch'); },
		pendingStorage: {
			getItem: () => { assert.fail('Windows native Sync must not use browser pendingStorage'); },
			setItem: () => { assert.fail('Windows native Sync must not use browser pendingStorage'); },
			removeItem: () => { assert.fail('Windows native Sync must not use browser pendingStorage'); },
		},
	});
	await session.beginSignIn();
	assert.equal(session.status().authorized, true);
	return {local, session};
}

test('windows native download GET goes bare first and retries 401 once with Bearer through sync-windows.mjs and C++ sync-native.h', async () => {
	const world = makeTempauthWorld();
	const {store: remote} = await seedRemoteStore(world);
	const noteBytes = te.encode('# Windows\n\nnative OneDrive tempauth download\n');
	await remote.put('WinNote.md', noteBytes, {ifAbsent: true});

	const broker = startNativeBroker(world);
	const win = await createWindowsOneDriveSession(world, broker, 'win-download');
	try {
		world.state.fileCalls.length = 0;
		await win.session.plainConnect({place: 'Notes'});
		const initialSnap = await win.local.folder.read({bodies: ['WinNote.md']});
		assert.deepEqual(initialSnap.bodies.get('WinNote.md'), noteBytes);
		assert.ok(world.state.fileCalls.length >= 1);
		assert.ok(world.state.fileCalls.every(c => c.auth === null), 'no bearer sent when bare download succeeds');

		world.state.tempauthRetired = true;
		for (const [idx, host] of ['public.bn.files.1drv.com', 'contoso.sharepoint.com', 'my.microsoftpersonalcontent.com'].entries()) {
			const name = `Host${idx + 1}.md`, body = te.encode(`from ${host}\n`);
			world.state.downloadUrlTransform = raw => { const u = new URL(raw); u.hostname = host; return u.href; };
			await remote.put(name, body, {ifAbsent: true});
			world.state.fileCalls.length = 0;
			await win.session.plainSyncNow();
			const snap = await win.local.folder.read({bodies: [name]});
			assert.deepEqual(snap.bodies.get(name), body);
			const hostGets = world.state.fileCalls.filter(c => c.host === host && c.method === 'GET');
			assert.ok(hostGets.length >= 2 && hostGets.length % 2 === 0, 'expected paired bare 401 then Bearer 200 GETs on ' + host);
			for (let i = 0; i < hostGets.length; i += 2) {
				assert.equal(hostGets[i].auth, null);
				assert.match(hostGets[i + 1].auth || '', /^Bearer /);
				for (const tok of world.state.liveTokens) assert.ok(!hostGets[i + 1].href.includes(tok));
			}
		}
	} finally {
		await win.local.folder.close();
		await broker.close();
	}
});

test('windows native upload-session PUT goes bare first and retries 401 once with Bearer through sync-windows.mjs and C++ sync-native.h', async () => {
	const world = makeTempauthWorld();
	const broker = startNativeBroker(world);
	const win = await createWindowsOneDriveSession(world, broker, 'win-upload');
	try {
		await win.session.plainConnect({place: 'Notes'});

		const bareBig = new Uint8Array(5 * 1024 * 1024 + 13);
		bareBig[0] = 0x42; bareBig[bareBig.length - 1] = 0x7a;
		await win.local.folder.createAttachment('BareBig.bin', bareBig, {exact: true});
		await win.local.folder.create('See [bare](attachments/BareBig.bin)\n', 'WithBare.md');
		world.state.fileCalls.length = 0;
		await win.session.plainSyncNow();
		const barePuts = world.state.fileCalls.filter(c => c.method === 'PUT');
		assert.equal(barePuts.length, 1);
		assert.equal(barePuts[0].auth, null);

		world.state.tempauthRetired = true;
		world.state.uploadUrlTransform = raw => { const u = new URL(raw); u.hostname = 'my.microsoftpersonalcontent.com'; return u.href; };
		const authBig = new Uint8Array(5 * 1024 * 1024 + 29);
		for (let i = 0; i < authBig.length; i += 8191) authBig[i] = (i * 13) & 0xff;
		await win.local.folder.createAttachment('AuthedBig.bin', authBig, {exact: true});
		await win.local.folder.create('See [authed](attachments/AuthedBig.bin)\n', 'WithAuthed.md');
		world.state.fileCalls.length = 0;
		await win.session.plainSyncNow();

		const authPuts = world.state.fileCalls.filter(c => c.method === 'PUT' && c.host === 'my.microsoftpersonalcontent.com');
		assert.equal(authPuts.length, 2, 'expected bare 401 PUT then Bearer 201 PUT through C++ Broker');
		assert.equal(authPuts[0].auth, null);
		assert.match(authPuts[1].auth || '', /^Bearer /);

		const {store: verifier} = await seedRemoteStore(world);
		const readBack = await verifier.area('attachments').get('AuthedBig.bin');
		assert.deepEqual(readBack.bytes, authBig);
	} finally {
		await win.local.folder.close();
		await broker.close();
	}
});

test('windows second 401 after bare 401 and Bearer retry enters sign-in-again path without leaking token', async () => {
	const world = makeTempauthWorld({omitRefreshToken: true});
	const {store: remote} = await seedRemoteStore(world);
	const broker = startNativeBroker(world);
	const win = await createWindowsOneDriveSession(world, broker, 'win-second-401');
	try {
		await win.session.plainConnect({place: 'Notes'});
		assert.equal(win.session.status().authorized, true);

		await remote.put('NeedsAuth.md', te.encode('remote text\n'), {ifAbsent: true});
		world.state.tempauthRetired = true;
		world.state.rejectFileBearer = true;
		world.state.fileCalls.length = 0;

		let caught = null, result = null;
		try { result = await win.session.plainSyncNow(); } catch (err) { caught = err; }
		assert.equal(world.state.fileCalls.length, 2);
		assert.equal(world.state.fileCalls[0].auth, null);
		assert.match(world.state.fileCalls[1].auth || '', /^Bearer /);
		assert.equal(win.session.status().authorized, false, 'second 401 requires Windows OneDrive sign-in again');
		assert.ok(caught?.code === 'auth' || result?.attention?.some(r => r?.reason === 'auth'));
		if (caught) for (const tok of world.state.liveTokens) assert.ok(!String(caught.message).includes(tok));
	} finally {
		await win.local.folder.close();
		await broker.close();
	}
});

test('windows JS seam and C++ CheckTarget/DataRequest refuse foreign hosts, non-Bearer headers, URL tokens and mismatched receipts', async () => {
	const world = makeTempauthWorld();
	const broker = startNativeBroker(world);
	const win = await createWindowsOneDriveSession(world, broker, 'win-host-bounds');
	try {
		for (const method of ['GET', 'PUT', 'DELETE']) {
			for (const url of [
				'https://example.files.1drv.com/up/1',
				'https://public.bn.files.1drv.com/dl/1',
				'https://contoso.sharepoint.com/_api/v2.0/drives/x/items/y/uploadSession',
				'https://my.microsoftpersonalcontent.com/personal/x/uploadSession',
			]) {
				assert.equal((await broker.checkTarget('onedrive', url, method, {})).ok, true, 'bare allowed: ' + method + ' ' + url);
				assert.equal((await broker.checkTarget('onedrive', url, method, {authorization: 'Bearer fixture-token'})).ok, true, 'Bearer allowed: ' + method + ' ' + url);
			}
		}

		const listed = await broker.call('sync.credentials.list', {service: 'onedrive'});
		const receipt = listed.records[0].receipt;
		const activeToken = listed.records[0].token.accessToken;
		const winFetch = createWindowsFetch({call: broker.call, service: 'onedrive', sourceReceipt: receipt});

		for (const badUrl of [
			'https://evil.example/file',
			'https://files.1drv.com.evil.example/file',
			'https://sharepoint.com.evil.example/file',
			'https://.files.1drv.com/file',
			'https://a..files.1drv.com/file',
			'https://sub.contoso.sharepoint.com/file',
			'https://sub.my.microsoftpersonalcontent.com/file',
			'http://fixture.files.1drv.com/file',
			'https://fixture.files.1drv.com:444/file',
			'https://user@fixture.files.1drv.com/file',
			'https://fixture.files.1drv.com/file#frag',
		]) {
			await assert.rejects(winFetch(badUrl, {headers: {Authorization: 'Bearer ' + activeToken}}), err => err.nativeClass === 'fault');
			assert.equal((await broker.checkTarget('onedrive', badUrl, 'GET', {authorization: 'Bearer ' + activeToken})).ok, false, 'C++ CheckTarget must refuse ' + badUrl);
		}
		assert.equal(world.state.foreignCalls.length, 0);

		await assert.rejects(winFetch('https://fixture.files.1drv.com/file', {headers: {Authorization: 'Basic dXNlcjpwYXNz'}}), err => err.nativeClass === 'fault');
		assert.equal((await broker.checkTarget('onedrive', 'https://fixture.files.1drv.com/file', 'GET', {authorization: 'Basic dXNlcjpwYXNz'})).ok, false);

		world.state.fileCalls.length = 0;
		await assert.rejects(
			winFetch('https://fixture.files.1drv.com/file', {headers: {Authorization: 'Bearer forged-other-token'}}),
			err => err.nativeClass === 'fault',
			'C++ DataRequest must refuse any Bearer other than the sealed custody receipt',
		);
		await assert.rejects(
			winFetch('https://fixture.files.1drv.com/file?access_token=' + encodeURIComponent(activeToken)),
			err => err.nativeClass === 'fault',
			'C++ DataRequest must refuse access_token in URL query string',
		);
		assert.equal(world.state.fileCalls.length, 0, 'C++ DataRequest refused tampered credential/query before transport');
	} finally {
		await win.local.folder.close();
		await broker.close();
	}
});

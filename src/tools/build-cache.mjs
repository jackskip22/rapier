// SPDX-License-Identifier: AGPL-3.0-only
import {createHash, randomBytes} from 'node:crypto';
import {mkdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync} from 'node:fs';
import {mkdir, readdir, readFile, rename, rm, stat, utimes, writeFile} from 'node:fs/promises';
import {dirname, isAbsolute, join, relative, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {stripperFor} from './strip-comments.mjs';
import {buildTimingNow, executableSha256, unobservedBuildIO} from './build-reuse.mjs';

const setting = process.env.RAPIER_PACK_CACHE;
export const BUILD_CACHE = setting === 'off' ? null : setting || fileURLToPath(new URL('../dist/cache/build/', import.meta.url));
if (BUILD_CACHE && !isAbsolute(BUILD_CACHE)) throw new Error('RAPIER_PACK_CACHE must be an absolute path or off');
export const STEP_CACHE = setting === 'off' ? null : setting ? join(dirname(setting), 'steps') : fileURLToPath(new URL('../dist/cache/steps/', import.meta.url));
const ROOT = fileURLToPath(new URL('../', import.meta.url));
const TOUCH_INTERVAL_MS = 60 * 60 * 1000;
const DEFAULT_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
const DEFAULT_MAX_BYTES = 512 * 1024 * 1024;
const DEFAULT_TEMP_AGE_MS = 10 * 60 * 1000;
const PRUNE_INTERVAL_MS = 60 * 60 * 1000;

const stringHashCache = new Map();
const STRING_HASH_MAX = 4096;
export const sha256 = bytes => {
  if (typeof bytes === 'string' && bytes.length >= 256) {
    const cached = stringHashCache.get(bytes);
    if (cached !== undefined) return cached;
    const digest = createHash('sha256').update(bytes).digest('hex');
    if (stringHashCache.size >= STRING_HASH_MAX) stringHashCache.delete(stringHashCache.keys().next().value);
    stringHashCache.set(bytes, digest);
    return digest;
  }
  return createHash('sha256').update(bytes).digest('hex');
};

const gateFileCache = new Map();
export function readGateFileSync(path) {
  const abs = toPath(path);
  let entry = gateFileCache.get(abs);
  if (!entry) {
    const bytes = readFileSync(abs);
    entry = {bytes, text: null, hash: createHash('sha256').update(bytes).digest('hex')};
    gateFileCache.set(abs, entry);
  }
  return entry;
}
export function readGateTextSync(path) {
  const entry = readGateFileSync(path);
  if (entry.text === null) entry.text = entry.bytes.toString('utf8');
  return entry;
}
export async function readGateFile(path) {
  const abs = toPath(path);
  let entry = gateFileCache.get(abs);
  if (!entry) {
    const bytes = await readFile(abs);
    entry = {bytes, text: null, hash: createHash('sha256').update(bytes).digest('hex')};
    gateFileCache.set(abs, entry);
  }
  return entry;
}
export async function readGateText(path) {
  const entry = await readGateFile(path);
  if (entry.text === null) entry.text = entry.bytes.toString('utf8');
  return entry;
}

let runtimeHex = null;
const runtimeDigest = () => sha256(JSON.stringify({node: process.versions, executable: executableSha256(), platform: process.platform, arch: process.arch}));
export const runtimeIdentitySync = () => runtimeHex ||= runtimeDigest();
export const runtimeIdentity = () => Promise.resolve(runtimeIdentitySync());

const IMPORT_PATTERN = /(?:\bfrom\s*|\bimport\s*(?:\(\s*)?|\brequire\s*\(\s*|\)\s*\(\s*)['"](\.{1,2}\/[^'"]+)['"]/g;
const toPath = url => url instanceof URL || String(url).startsWith('file:') ? fileURLToPath(url) : resolve(String(url));

export async function codeIdentity(urls, {stripComments = false} = {}) {
  const seen = new Map(), queue = urls.map(toPath);
  while (queue.length) {
    const path = queue.shift();
    if (seen.has(path)) continue;
    const bytes = await unobservedBuildIO(() => readFile(path)).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
    const strip = stripComments && stripperFor(relative(ROOT, path));
    const source = bytes && (strip ? strip(bytes.toString('utf8')) : bytes);
    seen.set(path, bytes === null ? null : sha256(source));
    if (!bytes) continue;
    if (!/\.(?:mjs|cjs|js)$/.test(path)) continue;
    for (const [, local] of source.toString('utf8').matchAll(IMPORT_PATTERN))
      queue.push(resolve(dirname(path), local));
  }
  return sha256(JSON.stringify([...seen].map(([path, digest]) => [relative(ROOT, path), digest]).sort()));
}

export function codeIdentitySync(urls, {stripComments = false} = {}) {
  const seen = new Map(), queue = urls.map(toPath);
  while (queue.length) {
    const path = queue.shift();
    if (seen.has(path)) continue;
    let bytes = null;
    try { bytes = unobservedBuildIO(() => readFileSync(path)); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    const strip = stripComments && stripperFor(relative(ROOT, path));
    const source = bytes && (strip ? strip(bytes.toString('utf8')) : bytes);
    seen.set(path, bytes === null ? null : sha256(source));
    if (!bytes || !/\.(?:mjs|cjs|js)$/.test(path)) continue;
    for (const [, local] of source.toString('utf8').matchAll(IMPORT_PATTERN))
      queue.push(resolve(dirname(path), local));
  }
  return sha256(JSON.stringify([...seen].map(([path, digest]) => [relative(ROOT, path), digest]).sort()));
}

const codeIdSyncMemo = new Map();
const codeIdAsyncMemo = new Map();
export function cachedCodeIdentitySync(urls, options = {}) {
  const key = (options.stripComments ? '1:' : '0:') + urls.map(toPath).join('\0');
  let id = codeIdSyncMemo.get(key);
  if (id === undefined) { id = codeIdentitySync(urls, options); codeIdSyncMemo.set(key, id); }
  return id;
}
export function cachedCodeIdentity(urls, options = {}) {
  const key = (options.stripComments ? '1:' : '0:') + urls.map(toPath).join('\0');
  let id = codeIdSyncMemo.get(key);
  if (id !== undefined) return Promise.resolve(id);
  let pending = codeIdAsyncMemo.get(key);
  if (!pending) {
    pending = codeIdentity(urls, options).then(hex => { codeIdSyncMemo.set(key, hex); return hex; });
    codeIdAsyncMemo.set(key, pending);
  }
  return pending;
}

export const stepKey = (step, payload) => sha256(JSON.stringify({v: 1, step, ...payload}));

function touchSync(path) {
  try {
    const now = buildTimingNow();
    if (now - statSync(path).mtimeMs > TOUCH_INTERVAL_MS) { const sec = now / 1000; utimesSync(path, sec, sec); }
  } catch (_) {}
}
async function touchAsync(path) {
  try {
    const now = buildTimingNow();
    if (now - (await stat(path)).mtimeMs > TOUCH_INTERVAL_MS) { const sec = now / 1000; await utimes(path, sec, sec); }
  } catch (_) {}
}

export async function cachedRecord(key, accept) {
  if (!BUILD_CACHE) return null;
  const path = join(BUILD_CACHE, key + '.json');
  try {
    const record = JSON.parse(await unobservedBuildIO(() => readFile(path, 'utf8')));
    if (record.key === key && accept(record)) {
      await unobservedBuildIO(() => touchAsync(path));
      return record;
    }
  } catch (_) {   }
  return null;
}
export async function keepRecord(key, record, before = async () => {}) {
  if (!BUILD_CACHE) return;
  await unobservedBuildIO(async () => {
    const path = join(BUILD_CACHE, key + '.json'), temporary = path + '.' + process.pid + '.' + randomBytes(6).toString('hex') + '.tmp';
    await mkdir(BUILD_CACHE, {recursive: true});
    try {
      await writeFile(temporary, JSON.stringify({key, ...record}) + '\n', {flag: 'wx'});
      await before();
      await rename(temporary, path);
    } finally { await rm(temporary, {force: true}); }
  });
}

const STEP_VALUE_MARKER = Buffer.from('","value":');
const STEP_TAIL = Buffer.from('}\n');
function parseVerifiedStepBuf(buf, key, accept) {
  const prefix = Buffer.from(`{"key":${JSON.stringify(key)},"digest":"`);
  if (buf.length > prefix.length + 12 && buf.subarray(0, prefix.length).equals(prefix) && buf.subarray(buf.length - 2).equals(STEP_TAIL)) {
    const digestEnd = buf.indexOf(STEP_VALUE_MARKER, prefix.length);
    if (digestEnd > prefix.length) {
      const digest = buf.subarray(prefix.length, digestEnd).toString('utf8');
      const valBuf = buf.subarray(digestEnd + STEP_VALUE_MARKER.length, buf.length - 2);
      if (sha256(valBuf) !== digest) return {ok: false, value: null};
      const value = JSON.parse(valBuf.toString('utf8'));
      if (accept && !accept(value)) return {ok: false, value: null};
      return {ok: true, value};
    }
  }
  const record = JSON.parse(buf.toString('utf8'));
  if (!record || record.key !== key || typeof record.digest !== 'string') return {ok: false, value: null};
  if (sha256(JSON.stringify(record.value)) !== record.digest) return {ok: false, value: null};
  if (accept && !accept(record.value)) return {ok: false, value: null};
  return {ok: true, value: record.value};
}

export async function cachedStep(key, accept = null, {dir = STEP_CACHE} = {}) {
  if (!dir) return null;
  const path = join(dir, key + '.json');
  let raw;
  try { raw = await unobservedBuildIO(() => readFile(path)); }
  catch (_) { return null; }
  try {
    const parsed = parseVerifiedStepBuf(raw, key, accept);
    if (parsed.ok) {
      await unobservedBuildIO(() => touchAsync(path));
      return parsed.value;
    }
  } catch (_) {}
  await unobservedBuildIO(() => rm(path, {force: true})).catch(() => {});
  return null;
}

export function cachedStepSync(key, accept = null, {dir = STEP_CACHE} = {}) {
  if (!dir) return null;
  const path = join(dir, key + '.json');
  let raw;
  try { raw = unobservedBuildIO(() => readFileSync(path)); }
  catch (_) { return null; }
  try {
    const parsed = parseVerifiedStepBuf(raw, key, accept);
    if (parsed.ok) {
      unobservedBuildIO(() => touchSync(path));
      return parsed.value;
    }
  } catch (_) {}
  try { unobservedBuildIO(() => rmSync(path, {force: true})); } catch (_) {}
  return null;
}

function encodeStep(key, value) {
  const body = JSON.stringify(value);
  const digest = sha256(body);
  return `{"key":${JSON.stringify(key)},"digest":${JSON.stringify(digest)},"value":${body}}\n`;
}

export async function keepStep(key, value, {dir = STEP_CACHE} = {}) {
  if (!dir) return;
  await unobservedBuildIO(async () => {
    const path = join(dir, key + '.json'), temporary = path + '.' + process.pid + '.' + randomBytes(6).toString('hex') + '.tmp';
    await mkdir(dir, {recursive: true});
    try {
      await writeFile(temporary, encodeStep(key, value), {flag: 'wx'});
      await rename(temporary, path);
    } finally { await rm(temporary, {force: true}); }
  });
}

export function keepStepSync(key, value, {dir = STEP_CACHE} = {}) {
  if (!dir) return;
  unobservedBuildIO(() => {
    const path = join(dir, key + '.json'), temporary = path + '.' + process.pid + '.' + randomBytes(6).toString('hex') + '.tmp';
    mkdirSync(dir, {recursive: true});
    try {
      writeFileSync(temporary, encodeStep(key, value), {flag: 'wx'});
      renameSync(temporary, path);
    } finally { try { rmSync(temporary, {force: true}); } catch (_) {} }
  });
}

let atomicSeq = 0;
export async function atomicWriteFile(path, data) {
  const target = toPath(path);
  gateFileCache.delete(target);
  const temporary = target + '.' + process.pid + '.' + (++atomicSeq) + '.' + unobservedBuildIO(() => randomBytes(4).toString('hex')) + '.part';
  try {
    await writeFile(temporary, data);
    await rename(temporary, target);
  } catch (error) {
    await unobservedBuildIO(() => rm(temporary, {force: true})).catch(() => {});
    throw error;
  }
}

export function atomicWriteFileSync(path, data) {
  const target = toPath(path);
  gateFileCache.delete(target);
  const temporary = target + '.' + process.pid + '.' + (++atomicSeq) + '.' + unobservedBuildIO(() => randomBytes(4).toString('hex')) + '.part';
  try {
    writeFileSync(temporary, data);
    renameSync(temporary, target);
  } catch (error) {
    try { unobservedBuildIO(() => rmSync(temporary, {force: true})); } catch (_) {}
    throw error;
  }
}

function isDeadPid(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0 || pid === process.pid) return false;
  try { process.kill(pid, 0); return false; }
  catch (error) { return error?.code === 'ESRCH'; }
}

const STALE_PART = /\.(\d+)\.(?:\d+\.[0-9a-f]{8}|reuse)\.part$/;
const STALE_TEMP = /\.(\d+)\.[0-9a-f]+\.(?:tmp|part)$/;

export async function cleanStaleParts(dirs, {tempAgeMs = DEFAULT_TEMP_AGE_MS} = {}) {
  return unobservedBuildIO(async () => {
    const now = buildTimingNow();
    let removed = 0;
    for (const dir of dirs) {
      if (!dir) continue;
      let names;
      try { names = await readdir(dir); } catch (_) { continue; }
      for (const name of names) {
        const match = STALE_PART.exec(name);
        if (!match) continue;
        const full = join(dir, name);
        let stale = isDeadPid(Number(match[1]));
        if (!stale) {
          try { stale = now - (await stat(full)).mtimeMs > tempAgeMs; } catch (_) {}
        }
        if (stale) {
          await rm(full, {force: true}).catch(() => {});
          removed++;
        }
      }
    }
    return removed;
  });
}

export async function pruneCache({dirs = [STEP_CACHE, BUILD_CACHE], maxAgeMs = DEFAULT_MAX_AGE_MS, maxBytes = DEFAULT_MAX_BYTES, tempAgeMs = DEFAULT_TEMP_AGE_MS, force = true} = {}) {
  return unobservedBuildIO(async () => {
    const now = buildTimingNow(), uniqueDirs = [...new Set(dirs.filter(Boolean))];
    const stampPath = uniqueDirs[0] ? join(uniqueDirs[0], '.prune-stamp') : null;
    if (!force && stampPath) {
      try {
        if (now - (await stat(stampPath)).mtimeMs < PRUNE_INTERVAL_MS) return {removed: 0, remainingBytes: 0, remainingFiles: 0, skipped: true};
      } catch (_) {}
    }
    const kept = [];
    let removed = 0;
    for (const dir of uniqueDirs) {
      let names;
      try { names = await readdir(dir); } catch (_) { continue; }
      for (let i = 0; i < names.length; i += 64) {
        await Promise.all(names.slice(i, i + 64).map(async name => {
          if (name === '.prune-stamp') return;
          const full = join(dir, name);
          let info;
          try { info = await stat(full); } catch (_) { return; }
          if (!info.isFile()) return;
          if (name.endsWith('.tmp') || name.endsWith('.part')) {
            const match = STALE_TEMP.exec(name);
            if ((match && isDeadPid(Number(match[1]))) || now - info.mtimeMs > tempAgeMs) {
              await rm(full, {force: true}).catch(() => {});
              removed++;
            }
            return;
          }
          if (!name.endsWith('.json')) return;
          if (now - info.mtimeMs > maxAgeMs) {
            await rm(full, {force: true}).catch(() => {});
            removed++;
          } else {
            kept.push({path: full, size: info.size, mtimeMs: info.mtimeMs});
          }
        }));
      }
    }
    let totalBytes = kept.reduce((sum, entry) => sum + entry.size, 0);
    if (totalBytes > maxBytes) {
      kept.sort((a, b) => a.mtimeMs - b.mtimeMs);
      for (const entry of kept) {
        if (totalBytes <= maxBytes) break;
        await rm(entry.path, {force: true}).catch(() => {});
        totalBytes -= entry.size;
        removed++;
      }
    }
    if (stampPath) {
      try { await mkdir(uniqueDirs[0], {recursive: true}); await writeFile(stampPath, String(now) + '\n'); } catch (_) {}
    }
    return {removed, remainingBytes: totalBytes, remainingFiles: kept.length};
  });
}

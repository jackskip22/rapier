// SPDX-License-Identifier: AGPL-3.0-only
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {deflateRawSync, inflateRawSync} from 'node:zlib';
import {unpackGroup} from './packed-group.mjs';

export function zipEntries(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), entries = new Map();
  let end = bytes.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error('not a zip archive');
  let at = view.getUint32(end + 16, true);
  for (let i = view.getUint16(end + 10, true); i > 0; i--) {
    if (view.getUint32(at, true) !== 0x02014b50) throw new Error('damaged zip directory');
    const method = view.getUint16(at + 10, true), size = view.getUint32(at + 20, true);
    const nameLength = view.getUint16(at + 28, true), extra = view.getUint16(at + 30, true), comment = view.getUint16(at + 32, true);
    const local = view.getUint32(at + 42, true), name = Buffer.from(bytes.subarray(at + 46, at + 46 + nameLength)).toString('utf8');
    at += 46 + nameLength + extra + comment;
    if (name.endsWith('/') || name.startsWith('META-INF/') || !name.includes('/')) continue;
    const data = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true), raw = bytes.subarray(data, data + size);
    if (method !== 0 && method !== 8) throw new Error(name + ': unsupported zip method ' + method);
    entries.set(name, method === 0 ? Buffer.from(raw) : inflateRawSync(raw));
  }
  return entries;
}

const WINDOW = 32, STRIDE = 8;
const deflated = bytes => bytes.length ? deflateRawSync(bytes, {level: 9}).length : 0;

export function entryPatch(before, now) {
  if (!before) return deflated(now);
  if (before.equals(now)) return 0;
  const hash = (bytes, at) => {
    let h = 0;
    for (let i = 0; i < WINDOW; i++) h = Math.imul(h, 31) + bytes[at + i] | 0;
    return h;
  };
  const index = new Map();
  for (let at = 0; at + WINDOW <= before.length; at += STRIDE) {
    const h = hash(before, at);
    if (!index.has(h)) index.set(h, at);
  }
  let power = 1;
  for (let i = 0; i < WINDOW; i++) power = Math.imul(power, 31);
  const literals = [];
  let runs = 0, from = 0, i = 0, h = now.length >= WINDOW ? hash(now, 0) : 0;
  while (i + WINDOW <= now.length) {
    const at = index.get(h);
    if (at !== undefined && before.compare(now, i, i + WINDOW, at, at + WINDOW) === 0) {
      let start = i, old = at;
      while (start > from && old > 0 && now[start - 1] === before[old - 1]) { start--; old--; }
      let stop = i + WINDOW, oldStop = at + WINDOW;
      while (stop < now.length && oldStop < before.length && now[stop] === before[oldStop]) { stop++; oldStop++; }
      if (start > from) literals.push(now.subarray(from, start));
      runs++;
      from = i = stop;
      if (i + WINDOW <= now.length) h = hash(now, i);
      continue;
    }
    if (i + WINDOW < now.length) h = Math.imul(h, 31) - Math.imul(now[i], power) + now[i + WINDOW] | 0;
    i++;
  }
  if (from < now.length) literals.push(now.subarray(from));
  return deflated(Buffer.concat(literals)) + runs * 12;
}

export function bundlePatch(before, now) {
  const rows = [];
  for (const [name, bytes] of now) rows.push({name, bytes: bytes.length, patch: entryPatch(before.get(name), bytes), kind: !before.has(name) ? 'new' : before.get(name).equals(bytes) ? 'same' : 'changed'});
  for (const [name, bytes] of before) if (!now.has(name)) rows.push({name, bytes: 0, patch: 0, kind: 'removed', was: bytes.length});
  const modules = new Map();
  for (const row of rows) {
    const module = row.name.split('/')[0];
    if (!modules.has(module)) modules.set(module, {patch: 0, same: 0, changed: 0, new: 0, removed: 0});
    const sum = modules.get(module);
    sum.patch += row.patch; sum[row.kind]++;
  }
  return {rows: rows.sort((a, b) => b.patch - a.patch || (a.name < b.name ? -1 : 1)), modules, total: rows.reduce((sum, row) => sum + row.patch, 0)};
}

export function patchTable({rows, modules, total}, {top = 25} = {}) {
  const n = value => value.toLocaleString('en-US');
  const lines = ['patch (est.)  entry bytes  kind     entry'];
  for (const row of rows.filter(row => row.kind !== 'same').slice(0, top))
    lines.push(n(row.patch).padStart(12) + '  ' + n(row.kind === 'removed' ? row.was : row.bytes).padStart(11) + '  ' + row.kind.padEnd(7) + '  ' + row.name);
  const hidden = rows.filter(row => row.kind !== 'same').length - Math.min(top, rows.filter(row => row.kind !== 'same').length);
  if (hidden > 0) lines.push('… ' + hidden + ' more changed entries');
  for (const [module, sum] of modules)
    lines.push(module + ': ' + n(sum.patch) + ' B (' + sum.same + ' same, ' + sum.changed + ' changed, ' + sum.new + ' new, ' + sum.removed + ' removed)');
  lines.push('total: ' + n(total) + ' B');
  return lines.join('\n');
}

const GROUP = /\/\* RAPIER_VENDOR_GROUP bytes=[^\n]*\*\/\n[\s\S]*?\n\/\* RAPIER_VENDOR_GROUP_END \*\/\n/g;
export const stableName = name => name.replace(/-[0-9a-f]{16}(\.txt)$/, '$1');
export function meaning(name, bytes) {
  if (!/\.(?:html|txt)$/.test(name)) return bytes;
  const text = bytes.toString('utf8');
  return text.includes('RAPIER_VENDOR_GROUP bytes=') ? Buffer.from(text.replace(GROUP, block => Buffer.from(unpackGroup(block).bytes).toString('utf8') + '\n')) : bytes;
}

export function updateGate(before, now) {
  const stable = entries => new Map([...entries].map(([name, bytes]) => [stableName(name), meaning(name, bytes)]));
  const stored = bundlePatch(before, now), meant = bundlePatch(stable(before), stable(now));
  const allowed = 2 * meant.total + 65536;
  return {stored, meant, allowed, ok: stored.total <= allowed};
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [before, now, ...options] = process.argv.slice(2);
  if (!before || !now) throw new Error('Usage: node tools/android-patch-estimate.mjs <old.aab> <new.aab>');
  const top = Number(options.find(o => o.startsWith('--top='))?.slice(6)) || 25;
  const old = zipEntries(readFileSync(before)), fresh = zipEntries(readFileSync(now));
  if (!options.includes('--gate')) console.log(patchTable(bundlePatch(old, fresh), {top}));
  else {
    const {stored, meant, allowed, ok} = updateGate(old, fresh), accept = options.find(o => o.startsWith('--accept='))?.slice(9);
    console.log('Stored patch (what Play sends):\n' + patchTable(stored, {top}) + '\n\nMeaning patch (groups unpacked, stable names):\n' + patchTable(meant, {top}));
    const n = value => value.toLocaleString('en-US');
    if (ok) console.log('UPDATE SIZE OK: ' + n(stored.total) + ' B, allowed ' + n(allowed) + ' B');
    else if (accept) console.log('UPDATE SIZE ACCEPTED for ' + accept + ': ' + n(stored.total) + ' B, allowed ' + n(allowed) + ' B');
    else {
      console.error('UPDATE SIZE REFUSED: the update patch is ' + n(stored.total) + ' B for a change worth ' + n(meant.total) + ' B (allowed ' +
        n(allowed) + ' B). A packed or renamed file re-sends itself whole; see the table above. A release that changes the stored form on ' +
        'purpose runs once with RAPIER_UPDATE_SIZE_ACCEPT=<version>.');
      process.exitCode = 1;
    }
  }
}

// SPDX-License-Identifier: AGPL-3.0-only
export function sourceForCopies(base, renames) {
  if (!renames) return base;
  const names = new Map(renames);
  return base + '\0' + base.replace(/[A-Za-z_$][\w$]*/g, name => names.get(name) ?? name);
}

export function restoreModuleSource(base, patch) {
  if (typeof base !== 'string' || base.length !== (patch.original ?? patch.base)) throw new Error('The bundled still encoder differs');
  base = sourceForCopies(base, patch.renames);
  if (base.length !== patch.base) throw new Error('The bundled still encoder differs');
  const input = atob(patch.copies), parts = [];
  let cursor = 0, literal = 0, previous = 0;
  const number = () => {
    let value = 0, scale = 1;
    while (cursor < input.length && scale <= 2 ** 28) {
      const byte = input.charCodeAt(cursor++);
      value += (byte % 128) * scale;
      if (byte < 128) return value;
      scale *= 128;
    }
    throw new Error('Invalid encoder copy length');
  };
  while (cursor < input.length) {
    const add = number(), offset = number(), size = number();
    const from = previous + (offset % 2 ? -(offset + 1) / 2 : offset / 2);
    if (literal + add > patch.added.length || from < 0 || !size || from + size > base.length)
      throw new Error('Invalid encoder source range');
    parts.push(patch.added.slice(literal, literal + add), base.slice(from, from + size));
    literal += add;
    previous = from + size;
  }
  parts.push(patch.added.slice(literal));
  const result = parts.join('');
  if (result.length !== patch.length) throw new Error('The bundled encoder differs');
  return result;
}

export const ANDROID_WORKER_MARKER = '/* RAPIER_SHARED_WORKER_SOURCE */\n';

export function readAndroidWorkerSources(spans, marker, hash) {
  const still = spans.some(row => row.name === 'rapier.mjs') ? 'rapier' : 'index';
  const bases = new Map(spans.filter(row => row.name === still + '.mjs' || row.name === still + '.browser.mjs')
    .map(row => [row.name, row.source]));
  return spans.map(row => {
    if (!row.source?.startsWith(marker)) return row;
    const name = row.name;
    if (name !== 'jpeg.mjs' && name !== 'jpeg.browser.mjs') throw new Error('Unknown shared JPEG worker ' + name);
    const base = bases.get(name.replace(/^jpeg/, still));
    let encoded = row.source, source, bytes;
    function read() {
      if (source === undefined) {
        const {patch, sha256} = JSON.parse(encoded.slice(marker.length));
        const restored = restoreModuleSource(base, patch);
        if (hash(restored) !== sha256) throw new Error('The bundled JPEG worker differs: ' + name);
        source = restored;
        encoded = undefined;
      }
      return source;
    }
    return {
      name,
      get source() { return read(); },
      get bytes() { return bytes ??= new TextEncoder().encode(read()); },
    };
  });
}

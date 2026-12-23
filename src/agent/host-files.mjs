// SPDX-License-Identifier: AGPL-3.0-only
export function fileInput(value) {
  if (!value || typeof value !== 'object' || typeof value.name !== 'string' ||
      !value.name || /[\\/\u0000-\u001f\u007f]/.test(value.name) ||
      typeof value.resourceUri !== 'string' || !value.resourceUri.trim()) return null;
  return Object.freeze({name: value.name, resourceUri: value.resourceUri});
}

async function readResourceRow(request, file, adapter) {
  const result = await request('resources/read', adapter.readParams(file.resourceUri));
  const rows = result?.contents;
  if (!Array.isArray(rows) || rows.length !== 1 || rows[0]?.uri !== file.resourceUri) throw new Error('FILE_INVALID');
  return rows[0];
}

function decodeBase64Bytes(blob, maxBytes) {
  if (blob.length > Math.ceil(maxBytes / 3) * 4) throw new Error('FILE_TOO_LARGE');
  if (blob.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(blob)) throw new Error('FILE_INVALID');
  const binary = atob(blob);
  if (binary.length > maxBytes) throw new Error('FILE_TOO_LARGE');
  return Uint8Array.from(binary, c => c.charCodeAt(0));
}

function decodeResourceText(row, maxBytes) {
  if (typeof row.blob === 'string' && row.text === undefined) {
    return new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(decodeBase64Bytes(row.blob, maxBytes));
  }
  if (typeof row.text === 'string' && row.blob === undefined) {
    const bytes = new TextEncoder().encode(row.text);
    if (bytes.length > maxBytes) throw new Error('FILE_TOO_LARGE');
    if (new TextDecoder('utf-8', {ignoreBOM: true}).decode(bytes) !== row.text) throw new Error('FILE_INVALID');
    return row.text;
  }
  throw new Error('FILE_INVALID');
}

function decodeResourceBytes(row, maxBytes) {
  if (typeof row.blob !== 'string' || row.text !== undefined) throw new Error('FILE_INVALID');
  return {
    bytes: decodeBase64Bytes(row.blob, maxBytes),
    mimeType: typeof row.mimeType === 'string' ? row.mimeType : '',
  };
}

async function readBoundFile(request, file, maxBytes, adapter, selectAdapter) {
  const row = await readResourceRow(request, file, adapter);
  const text = decodeResourceText(row, maxBytes);
  const chosen = selectAdapter ? selectAdapter(row) : adapter;
  const info = chosen.inspect(row);
  const resource = Object.freeze({
    text,
    writable: info?.writable === true,
    etag: typeof info?.etag === 'string' && info.etag ? info.etag : null,
  });
  return {resource, chosen};
}

async function readBoundBytes(request, file, maxBytes, adapter, selectAdapter) {
  const row = await readResourceRow(request, file, adapter);
  const {bytes, mimeType} = decodeResourceBytes(row, maxBytes);
  const chosen = selectAdapter ? selectAdapter(row) : adapter;
  const info = chosen.inspect(row);
  return Object.freeze({
    bytes,
    mimeType,
    writable: info?.writable === true,
    etag: typeof info?.etag === 'string' && info.etag ? info.etag : null,
  });
}

function bindHostFile({request, file, resource, maxBytes, adapter, selectAdapter, changed = () => {}, baselineVerified = true}) {
  let saved = resource, latest = baselineVerified ? null : resource, uncertain = null, issue = baselineVerified ? '' : 'conflict', disposed = false, busy = 0;
  let activeAdapter = adapter;
  let queue = Promise.resolve();
  const current = () => { if (disposed) throw new Error('FILE_CLOSED'); };
  const serialized = work => {
    const task = queue.then(async () => {
      current();
      busy++;
      try { return await work(); }
      finally { busy--; if (!disposed) changed(); }
    });
    queue = task.catch(() => {});
    return task;
  };
  const read = async () => {
    const {resource: value, chosen} = await readBoundFile(request, file, maxBytes, activeAdapter, selectAdapter);
    current();
    activeAdapter = chosen;
    if (!baselineVerified) { latest = value; issue = 'conflict'; }
    else if (uncertain && value.text === uncertain.text) {
      saved = value;
      uncertain = null;
      latest = null;
      issue = '';
    } else if (value.text === saved.text) {
      saved = value;
      uncertain = null;
      latest = null;
      issue = '';
    } else {
      latest = value;
      uncertain = null;
      issue = 'conflict';
    }
    return value;
  };
  const isSaved = text => baselineVerified && text === saved.text && !uncertain && (!latest || latest.text === text);
  return Object.freeze({
    file,
    get resource() { return saved; },
    get incoming() { return latest; },
    get pending() { return busy > 0 || !!uncertain; },
    get issue() { return issue; },
    isSaved,
    refresh: () => serialized(read),
    save: text => serialized(async () => {
      if (uncertain) await read();
      if (isSaved(text)) return true;
      if (latest) { issue = 'conflict'; return false; }
      if (!saved.writable || typeof activeAdapter?.save !== 'function') { issue = 'read_only'; return false; }
      if (!saved.etag) { issue = 'unversioned'; return false; }
      const sent = {text, etag: saved.etag};
      uncertain = sent;
      let result;
      try { result = await activeAdapter.save(request, file.resourceUri, sent); }
      catch (error) { issue = 'unconfirmed'; throw error; }
      current();
      if (result?.outcome === 'saved' && typeof result.etag === 'string' && result.etag) {
        saved = Object.freeze({text, etag: result.etag, writable: true});
        uncertain = null;
        issue = '';
        return true;
      }
      if (result?.outcome === 'conflict') {
        await read();
        return isSaved(text);
      }
      if (result?.outcome === 'too_large') {
        uncertain = null;
        issue = 'too_large';
        return false;
      }
      issue = 'unconfirmed';
      throw new Error('FILE_WRITE_INVALID');
    }),
    accept: value => {
      current();
      if (busy || uncertain || value !== latest) return false;
      saved = value; baselineVerified = true;
      latest = null;
      issue = '';
      changed();
      return true;
    },
    settled: () => queue,
    dispose: () => { disposed = true; },
  });
}

export const standardHostAdapter = Object.freeze({
  readParams: uri => ({uri}),
  inspect: () => ({writable: false, etag: null}),
  save: null,
});

export const openaiHostAdapter = Object.freeze({
  matches: row => Boolean(row?._meta && typeof row._meta['openai/resource'] === 'object' && row._meta['openai/resource'] !== null),
  readParams: uri => ({uri, _meta: {'openai/resource': {representation: 'blob'}}}),
  inspect: row => {
    const meta = row?._meta?.['openai/resource'];
    return {
      writable: meta?.writable === true,
      etag: typeof meta?.etag === 'string' && meta.etag ? meta.etag : null,
    };
  },
  save: async (request, uri, {etag, text}) => {
    const result = await request('openai/resources/write', {uri, ifMatch: etag, text});
    if (result?.outcome === 'saved' && typeof result.etag === 'string' && result.etag) {
      return {outcome: 'saved', etag: result.etag};
    }
    if (result?.outcome === 'conflict') return {outcome: 'conflict'};
    if (result?.outcome === 'too-large') return {outcome: 'too_large'};
    return null;
  },
});

export function chooseHostAdapter(row) {
  return openaiHostAdapter.matches(row) ? openaiHostAdapter : standardHostAdapter;
}

function resolveHostAdapter(adapter) {
  if (adapter === 'standard') return {adapter: standardHostAdapter, selectAdapter: chooseHostAdapter};
  if (adapter && typeof adapter === 'object' && typeof adapter.readParams === 'function') {
    const builtin = adapter === openaiHostAdapter || adapter === standardHostAdapter;
    return {adapter, selectAdapter: builtin ? chooseHostAdapter : null};
  }
  return {adapter: openaiHostAdapter, selectAdapter: chooseHostAdapter};
}

const boundAdapters = new WeakMap();

export async function readHostFile(request, file, maxBytes, adapter) {
  const resolved = resolveHostAdapter(adapter);
  const {resource, chosen} = await readBoundFile(request, file, maxBytes, resolved.adapter, resolved.selectAdapter);
  boundAdapters.set(resource, {adapter: chosen, selectAdapter: resolved.selectAdapter});
  return resource;
}

export async function readHostBytes(request, file, maxBytes, adapter) {
  const resolved = resolveHostAdapter(adapter);
  return readBoundBytes(request, file, maxBytes, resolved.adapter, resolved.selectAdapter);
}

export function createHostFileBinding({request, file, resource, maxBytes, changed = () => {}, baselineVerified = true, adapter}) {
  const resolved = adapter !== undefined
    ? resolveHostAdapter(adapter)
    : boundAdapters.get(resource) || {adapter: openaiHostAdapter, selectAdapter: chooseHostAdapter};
  return bindHostFile({
    request,
    file,
    resource,
    maxBytes,
    adapter: resolved.adapter,
    selectAdapter: resolved.selectAdapter,
    changed,
    baselineVerified,
  });
}

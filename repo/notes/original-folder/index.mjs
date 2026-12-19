import {Folder, fail} from './core.mjs';
import {browserTree} from './browser.mjs';
import {nativeTree} from './native.mjs';
import {prepareOriginal, currentOriginal} from './intake.mjs';
export {currentOriginal};

const HANDLES = Object.freeze({database: 'rapier-original-folder', table: 'handles', key: 'chosen'});
export function handleStore(factory = globalThis.indexedDB) {
  if (!factory?.open) return null;
  const open = () => new Promise((resolve, reject) => {
    const request = factory.open(HANDLES.database, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(HANDLES.table);
    request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
  });
  const run = (mode, act) => open().then(db => new Promise((resolve, reject) => {
    const tx = db.transaction(HANDLES.table, mode), request = act(tx.objectStore(HANDLES.table));
    tx.oncomplete = () => { db.close(); resolve(request.result); };
    tx.onerror = tx.onabort = () => { db.close(); reject(tx.error); };
  }));
  return Object.freeze({get: () => run('readonly', table => table.get(HANDLES.key)),
    set: handle => run('readwrite', table => table.put(handle, HANDLES.key)), clear: () => run('readwrite', table => table.delete(HANDLES.key))});
}
const keptHandle = async handles => { try { const handle = await handles?.get(); return handle?.kind === 'directory' ? handle : null; } catch { return null; } };
export async function remembered({handles = handleStore()} = {}) { return (await keptHandle(handles))?.name || null; }
export async function resume(platform = globalThis.RapierPlatform, {handles = handleStore()} = {}) {
  if (platform?.environment?.id !== 'web') return {status: 'none'};
  const handle = await keptHandle(handles);
  if (!handle) return {status: 'none'};
  let permission = await handle.queryPermission({mode: 'readwrite'});
  if (permission !== 'granted') permission = await handle.requestPermission({mode: 'readwrite'});
  if (permission !== 'granted') return {status: 'denied'};
  const folder = new Folder(await browserTree(handle));
  return Object.freeze({status: 'selected', folder, handle, capabilities: folder.capabilities});
}

export async function choose(platform = globalThis.RapierPlatform, {handles = handleStore()} = {}) {
  const host = platform?.host?.originalFolder;
  let provider, pickedHandle = null;
  if (host) {
    const selected = await host.choose();
    if (!selected || selected.cancelled) return {status: 'cancelled'};
    if (selected.status === 'unavailable') return Object.freeze(selected);
    const call = async (method, args = {}) => {
      const reply = await host.call(selected.token, method, args);
      if (reply.error) throw fail(reply.error);
      return reply.value;
    };
    provider = nativeTree(selected, call, () => host.close(selected.token));
  } else if (platform?.environment?.id === 'web' && typeof globalThis.showDirectoryPicker === 'function') {
    let handle;
    try { handle = await globalThis.showDirectoryPicker({mode: 'readwrite'}); pickedHandle = handle; provider = await browserTree(handle); }
    catch (error) { if (error?.name === 'AbortError') return {status: 'cancelled'}; throw error; }
    try { await handles?.set(handle); } catch {   }
  } else return Object.freeze({status: 'unavailable', provider: platform?.environment?.id || 'unknown',
    reason: 'original_folder_picker_unavailable'});
  const folder = new Folder(provider);
  return Object.freeze({status: 'selected', folder, ...(pickedHandle ? {handle: pickedHandle} : {}), capabilities: folder.capabilities});
}

export async function prepare(folder, entry, files, options) {
  const snapshot = await folder.open(entry, options);
  try { return await prepareOriginal(folder, snapshot, files); }
  catch (error) { await folder.closeDocument(snapshot); throw error; }
}

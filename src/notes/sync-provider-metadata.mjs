// SPDX-License-Identifier: AGPL-3.0-only
import {readSyncState, readSyncStateFrozen, updateSyncState} from './sync-state.mjs';
const te = new TextEncoder(), td = new TextDecoder('utf-8', {fatal: true});
const fail = () => { throw Object.assign(new Error('The provider operation record could not be kept.'), {code: 'storage'}); };
function encode(bytes) {
 if (!(bytes instanceof Uint8Array)) fail();
 let text = '';
 for (let at = 0; at < bytes.length; at += 8192) text += String.fromCharCode(...bytes.subarray(at, at + 8192));
 return btoa(text);
}
function decode(value) {
 if (typeof value !== 'string') fail();
 let bytes; try { bytes = Uint8Array.from(atob(value), char => char.charCodeAt(0)); } catch { fail(); }
 if (encode(bytes) !== value) fail(); return bytes;
}
export function createProviderMetadata({folder, provider, admit = () => true}) {
 if (!folder?.owner || !/^[a-z][a-z0-9-]{0,31}$/.test(provider || '')) fail();
 const keyOf = key => { if (typeof key !== 'string' || !key || /[\x00-\x1f\x7f]/.test(key)) fail(); return key; };
 const rows = state => {
  const value = state.providerMetadata?.[provider] ?? {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(); return value;
 };
 const disk = Object.freeze({
  async keys() { return Object.keys(rows(await readSyncState(folder))); },
  async get(key) { keyOf(key); const saved = rows(await readSyncState(folder)); return Object.hasOwn(saved, key) ? decode(saved[key]) : null; },
  async put(key, bytes) {
   keyOf(key); const value = encode(bytes);
   await updateSyncState(folder, state => {
    if (!admit(state.plain)) throw Object.assign(new Error('the plain-files connection changed.'), {code: 'connection'});
    const current = rows(state);
    if (Object.hasOwn(current, key) && current[key] === value) return null;
    return {...state, providerMetadata: {...state.providerMetadata, [provider]: {...current, [key]: value}}};
   });
   const confirmed = rows(await readSyncStateFrozen(folder.store));
   if (!Object.hasOwn(confirmed, key) || encode(decode(confirmed[key])) !== value) fail();
  },
  async delete(key) {
   keyOf(key);
   await updateSyncState(folder, state => {
    if (!admit(state.plain)) throw Object.assign(new Error('the plain-files connection changed.'), {code: 'connection'});
    const current = rows(state);
    if (!Object.hasOwn(current, key)) return null;
    const saved = {...current}; delete saved[key];
    return {...state, providerMetadata: {...state.providerMetadata, [provider]: saved}};
   });
   if (Object.hasOwn(rows(await readSyncStateFrozen(folder.store)), key)) fail();
  },
 });
 const operations = Object.freeze({
  async get(key) { const bytes = await disk.get(key); if (bytes === null) return null; try { return JSON.parse(td.decode(bytes)); } catch { fail(); } },
  async put(key, value) { await disk.put(key, te.encode(JSON.stringify(value))); },
 });
 return Object.freeze({disk, operations});
}

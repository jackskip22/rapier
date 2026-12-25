import {attachmentSizeWords} from './size-words.mjs';
const te = new TextEncoder(), td = new TextDecoder('utf-8', {fatal:true});
const fail = () => Object.assign(new Error('this device could not safely keep sync credentials.'), {code:'device'});
const storageBlocked = () => Object.assign(new Error('your browser blocked cookies or site storage.'), {code:'cookies_blocked'});
const defaultIndexedDB = () => { try { return globalThis.indexedDB; } catch { return null; } };
const providerOf = binding => { try { return JSON.parse(binding)?.provider; } catch { return undefined; } };
const originOf = binding => { try { const origin = JSON.parse(binding)?.origin; return typeof origin === 'string' ? origin : ''; } catch { return ''; } };
const revision = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2,'0')).join('');
export function createDeviceStorage({scope = '', factory = defaultIndexedDB()} = {}) {
 let database;
 async function open() {
  if (!factory) throw fail();
  if (!database) database = new Promise((resolve,reject) => {
   let request;
   try { request = factory.open('rapier-sync-device',1); }
   catch (error) { reject(error?.name === 'SecurityError' ? storageBlocked() : fail()); return; }
   request.onupgradeneeded = () => request.result.createObjectStore('devices');
   request.onerror = request.onblocked = () => reject(request.error?.name === 'SecurityError' ? storageBlocked() : fail());
   request.onsuccess = () => { const db=request.result;db.onversionchange=()=>{db.close();database=null;};resolve(db); };
  }).catch(error => {database=null;throw error;});
  return database;
 }
 return Object.freeze({
  available: !!factory,
  async update(change) {
   const db=await open();
   return new Promise((resolve,reject) => {
    const tx=db.transaction('devices','readwrite'), store=tx.objectStore('devices');let result,failure;
    tx.onerror=tx.onabort=()=>reject(failure || fail());tx.oncomplete=()=>resolve(result);
    const request=store.get(scope);
    request.onsuccess=()=>{try {result=change(request.result || null);if(result !== undefined) store.put(result,scope);else result=request.result || null;}catch (error) {failure=error;tx.abort();}};
   });
  },
 });
}
export const sealingKey = text => crypto.subtle.importKey('raw', Uint8Array.from(atob(text), c => c.charCodeAt(0)), 'AES-GCM', false, ['encrypt', 'decrypt']);
export function createRememberedDevice({storage, keyring} = {}) {
 if (!storage || typeof storage.update !== 'function') throw fail();
 let observed = null, enabled = true, inspected = false;
 async function readRecord() {
  const record=await storage.update(()=>undefined);
  observed=record?.revision || null;enabled=record?.enabled !== false;inspected=true;return record;
 }
 async function commit(next,before=observed) {
  const id=revision();
  await storage.update(current=>{
   if ((current?.revision || null)!==before) throw fail();
   return {...next,revision:id};
  });observed=id;
  return id;
 }
 async function seal(binding,data,extra={}) {
  const before=observed;
  const held=await keyring?.(), key=held || await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);
  const nonce=crypto.getRandomValues(new Uint8Array(12)), plain=te.encode(JSON.stringify(data));
  let payload;
  try {payload=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv:nonce,additionalData:te.encode(binding)},key,plain));}
  finally {plain.fill(0);}
  return commit({enabled:true,binding,...(held ? {} : {key}),nonce,payload,...extra},before);
 }
 return Object.freeze({
  available: storage.available !== false,
  async read(binding) {
   if (storage.available === false) return {enabled:false,data:null};
   const record=await readRecord();
   const pending={revocationPending:record?.revocationPending===true,revocationUnresolved:record?.revocationUnresolved===true,revision:observed};
   if (pending.revocationPending && !record.payload && typeof record.service==='string') pending.service=record.service;
   if (!enabled || !record?.payload) return {enabled,data:null,...pending,revocationRecoverable:false};
   try {
    const key=record.key || await keyring?.(true);
    const hides=keyring && !record.key && !pending.revocationPending, hidden={enabled,data:null,...pending,revocationRecoverable:false};
    if (hides && !key) return hidden;
    if (typeof record.binding!=='string' || key?.type!=='secret' || key.extractable!==false || key.algorithm?.name!=='AES-GCM' ||
     key.algorithm.length!==256 || !['encrypt','decrypt'].every(use => key.usages?.includes(use)) || record.nonce?.length!==12) throw fail();
    const stored=originOf(record.binding), asked=originOf(binding);
    if (stored && asked && stored!==asked) throw fail();
    const plain=await crypto.subtle.decrypt({name:'AES-GCM',iv:record.nonce,additionalData:te.encode(record.binding)},key,record.payload).catch(error => { if (!hides) throw error; });
    if (!plain) return hidden;
    const bytes=new Uint8Array(plain);
    try {
     const data=JSON.parse(td.decode(bytes));
     if (pending.revocationPending) return {enabled,data:null,retired:{grant:null,credentials:data.credentials,reauthorization:data.reauthorization},binding:record.binding,...pending,revocationRecoverable:true};
     if (record.binding===binding) return {enabled,data,binding:record.binding};
     if (Array.isArray(data.key)) data.key.fill(0);
     return {enabled,data:null,retired:{grant:data.grant,credentials:data.credentials},binding:record.binding};
    } finally {bytes.fill(0);}
   } catch {throw fail();}
  },
  async keep(binding,data) {
   if (!enabled) return;
   await seal(binding,data);
  },
  async keepRevocation(binding,credentials,{persistCredentials=false,unresolved=false,reauthorization}={}) {
   if (storage.available===false) return {persisted:false,revision:null};
   const service=providerOf(binding), extra={revocationPending:true,...(unresolved ? {revocationUnresolved:true} : {}),...(service ? {service} : {})};
   const persisted=enabled && persistCredentials;
   if (reauthorization !== undefined && (!persisted || unresolved || !/^[a-f0-9]{64}$/.test(reauthorization) || !credentials.length)) throw fail();
   const id=persisted ? await seal(binding,{grant:null,credentials,...(reauthorization ? {reauthorization} : {})},extra) : await commit({enabled,...extra});
   return {persisted,revision:id};
  },
  async erase(binding) {
   if (storage.available === false) return {erased:false};
   const id=revision();let erased=false;
   const kept=await storage.update(current=>{
    if (!current?.payload || current.revocationPending || current.binding!==binding) return undefined;
    erased=true;return {enabled:current.enabled!==false,revision:id};
   });
   if (erased) {observed=kept?.revision || null;enabled=kept?.enabled!==false;}
   return {erased};
  },
  async remember(binding,value) {
   if (storage.available === false) throw fail();
   const id=revision(),before=observed,seen=inspected;let kept=false;
   const next=await storage.update(current=>{
    if (seen && (current?.revision || null)!==before) throw Object.assign(fail(),{code:'device_stale'});
    const debt=current?.revocationPending===true || current?.revocationUnresolved===true;
    const custody=!!(current?.payload || current?.key || current?.binding);
    if (debt || (custody && (binding===null || current.binding!==binding))) throw Object.assign(fail(),{code:'device_other'});
    if (value && current?.payload) {kept=true;return {...current,enabled:true,revision:id};}
    return {enabled:value,revision:id};
   });
   observed=next.revision;enabled=next.enabled!==false;inspected=true;
   return {kept};
  },
  async forget(value,{revocationPending=false,unresolved=false,service}={}) {
   if (storage.available === false) return;
   const before=observed,id=revision(),kept=await storage.update(current=>{
    if ((current?.revision || null)!==before) throw Object.assign(fail(),{code:'device_stale'});
    return {enabled:value ?? current?.enabled !== false,revision:id,...(revocationPending ? {revocationPending:true,...(service ? {service} : {})} : {}),...(unresolved ? {revocationUnresolved:true} : {})};
   });observed=id;enabled=kept.enabled;
   return {revision:id};
  },
 });
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DEVICE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

export function deviceLabel(env = {}) {
 const hasExplicit = env && (Object.hasOwn(env, 'userAgent') || Object.hasOwn(env, 'platform') || Object.hasOwn(env, 'android') || Object.hasOwn(env, 'native'));
 const ua = String(env?.userAgent ?? (hasExplicit ? '' : globalThis.navigator?.userAgent) ?? '');
 const plat = String(env?.platform ?? (hasExplicit ? '' : (globalThis.navigator?.userAgentData?.platform || globalThis.navigator?.platform)) ?? '');
 const isAndroidApp = env?.android ?? (!hasExplicit && globalThis.RapierPlatform?.environment?.android === true);
 const isNative = env?.native ?? (!hasExplicit && globalThis.RapierPlatform?.environment?.native === true);
 if (!isAndroidApp && !isNative && /\b(?:jsdom|Node\.js)\b/i.test(ua)) return '';
 let os = '';
 if (isAndroidApp || /Android/i.test(ua)) {
  const tablet = /Tablet|Pad/i.test(ua) || (/Android/i.test(ua) && !/Mobile/i.test(ua));
  os = tablet ? 'Android tablet' : 'Android phone';
 } else if (/iPad/i.test(ua) || (/Macintosh/i.test(ua) && !hasExplicit && Number(globalThis.navigator?.maxTouchPoints) > 1)) os = 'iPad';
 else if (/iPhone|iPod/i.test(ua)) os = 'iPhone';
 else if (/^Win/i.test(plat) || /Windows/i.test(ua)) os = 'Windows';
 else if (/^Mac/i.test(plat) || /Macintosh|Mac OS X/i.test(ua)) os = 'Mac';
 else if (/CrOS/i.test(ua)) os = 'Chromebook';
 else if (/Linux/i.test(plat) || /X11|Linux/i.test(ua)) os = 'Linux';
 if (isNative || isAndroidApp || /^(?:Android|iPhone|iPad)/.test(os)) return os;
 let browser = '';
 if (/Edg\//i.test(ua)) browser = 'Edge';
 else if (/OPR\/|Opera/i.test(ua)) browser = 'Opera';
 else if (/Firefox\/|FxiOS\//i.test(ua)) browser = 'Firefox';
 else if (/CriOS\/|Chrome\/|Chromium\//i.test(ua)) browser = 'Chrome';
 else if (/Safari\//i.test(ua)) browser = 'Safari';
 return os && browser ? os + ', ' + browser : os || browser;
}

export function conflictWhenWords(at, now = Date.now()) {
 if (!Number.isSafeInteger(at) || at <= 0) return '';
 const d = new Date(at), cur = new Date(Number.isFinite(now) ? now : Date.now());
 if (Number.isNaN(d.getTime())) return '';
 const hhmm = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
 const day = x => Math.floor(Date.UTC(x.getFullYear(), x.getMonth(), x.getDate()) / 86400000);
 const diff = day(cur) - day(d);
 if (diff === 0) return 'today ' + hhmm;
 if (diff === 1) return 'yesterday ' + hhmm;
 const date = d.getDate() + ' ' + MONTHS[d.getMonth()] + (d.getFullYear() === cur.getFullYear() ? '' : ' ' + d.getFullYear());
 return date + ' ' + hhmm;
}

export function formatConflictSource(rawDevice, {file = '', cards = null, ownDevice = '', ownLabel = '', now = Date.now()} = {}) {
 const devs = cards?.devices && typeof cards.devices === 'object' && !Array.isArray(cards.devices) ? cards.devices : null;
 const id = typeof rawDevice === 'string' && DEVICE_ID_RE.test(rawDevice) && rawDevice !== 'files' ? rawDevice : '';
 const mapped = id && typeof devs?.[id]?.label === 'string' ? devs[id].label.trim() : '';
 const who = mapped || (id && ownDevice && id === ownDevice ? (ownLabel || deviceLabel() || 'this device') : 'another device');
 const row = file && cards?.notes && typeof cards.notes === 'object' ? cards.notes[file] : null;
 const stamp = (id && Number.isSafeInteger(row?.writers?.[id]) && row.writers[id] > 0 ? row.writers[id] : 0) ||
  (id && row?.by === id && Number.isSafeInteger(row?.at) && row.at > 0 ? row.at : 0);
 const when = conflictWhenWords(stamp, now);
 return when ? who + ', ' + when : who;
}

export function pendingSyncWords(counts, formatBytes = attachmentSizeWords) {
	if (!counts || !counts.total) return '';
	const parts = [];
	if (counts.notes > 0) parts.push(counts.notes === 1 ? '1 note' : counts.notes + ' notes');
	if (counts.pictures > 0) parts.push(counts.pictures === 1 ? '1 picture' : counts.pictures + ' pictures');
	if (counts.recordings > 0) parts.push(counts.recordings === 1 ? '1 recording' : counts.recordings + ' recordings');
	if (counts.files > 0) parts.push(counts.files === 1 ? '1 file' : counts.files + ' files');
	if (counts.removals > 0) parts.push(counts.removals === 1 ? '1 removal' : counts.removals + ' removals');
	if (!parts.length) return '';
	const size = Number.isFinite(counts.bytes) && counts.bytes >= 1000 ? ' (' + formatBytes(counts.bytes) + ')' : '';
	return parts.join(', ') + size + ' waiting';
}

export function uploadProgressWords(info, formatBytes = attachmentSizeWords) {
	if (!info || !Number.isSafeInteger(info.total) || info.total < 1) return 'Syncing notes';
	const done = Math.min(info.total, Math.max(1, info.done || 1));
	const noun = info.total === 1 ? ' file' : ' files';
	const size = Number.isFinite(info.bytes) && info.bytes > 0 ? ' (' + formatBytes(info.bytes) + ')' : '';
	const verb = info.phase === 'download' ? 'Receiving ' : 'Sending ';
	return verb + done + ' of ' + info.total + noun + size;
}

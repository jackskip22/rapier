// SPDX-License-Identifier: AGPL-3.0-only
import {CLOUDFLARE_SYNC, OTHER_SYNC, syncAvailability} from './sync-config.mjs';
import {PROVIDERS, OTHER_PROVIDERS, providerAvailability, providerSoon, isOtherProvider, providerUsesSignIn,
 providerOAuth, beginProviderSignIn, readProviderRedirect, readProviderTokenReturn, providerReturnsToken,
 revokeProviderGrant} from './sync-providers.mjs';
import {availability as listedProviders} from './cloud-providers.mjs';
import {createVerifier, challengeFor, authorizeUrl, readRedirect, createOAuthClient} from './cloudflare-oauth.mjs';
import {CLOUDFLARE_SETUP_ORIGIN, CLOUDFLARE_R2_SCOPE, enableCloudflareSyncR2, requestCloudflareSyncStorage, RAPIER_SYNC_WORKER_VERSION, isCloudflareDeviceKey, listCloudflareAccounts, ensureCloudflareSyncWorker, readCloudflareSyncHealth, awaitCloudflareSyncIdentity, readCloudflareSyncIdentity, mintCloudflareDeviceKey, listCloudflareDevices, removeCloudflareDevice, cloudflareSyncTarget} from './cloudflare-setup.mjs';
import {SCOPES as DRIVE_SCOPES} from './drive-oauth.mjs';
import {SCOPES as DROPBOX_SCOPES} from './dropbox-oauth.mjs';
import {SCOPES as ONEDRIVE_SCOPES} from './onedrive-oauth.mjs';
import {SCOPES as GITHUB_SCOPES, beginSignIn as beginGitHubSignIn, readInstallationReturn, discoverSelectedRepository} from './github-oauth.mjs';
import {SCOPES as ICLOUD_SCOPES, CLOUDKIT_API_ORIGIN, ICLOUD_SESSION_SECONDS, readICloudRedirect, isICloudContentOrigin} from './icloud-auth.mjs';
import {createPlainSession} from './sync-plain-session.mjs';
import {HISTORY_PROVIDERS} from './sync-history.mjs';
import {plainStore, plainPlace} from './plain-stores.mjs';
import {cloudflareStorePlace} from './plain-cloudflare.mjs';
import {createProviderMetadata} from './sync-provider-metadata.mjs';
import {refuse as refuseProvider, oneDriveUploadPlace} from './provider-http.mjs';
import {MICROSOFT_IDENTITY_SCOPES, plainScope} from './provider-oauth.mjs';
import {readSyncState, readSyncStateBytes, updateSyncState} from './sync-state.mjs';
import {sha256} from './integrity.mjs';
export {readSyncState, PROVIDERS, OTHER_PROVIDERS, providerAvailability, providerSoon, isOtherProvider, providerUsesSignIn};
import {createDeviceStorage, createRememberedDevice, sealingKey, deviceLabel, conflictWhenWords, formatConflictSource, pendingSyncWords, uploadProgressWords} from './sync-device.mjs';
import {createDoorGrantClient} from './door-grant-client.mjs';
const base64url = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
import {openDrivePicker, pickerRegistered} from './drive-picker.mjs';
import {PLAIN_DETAIL} from './sync-plain.mjs';
import {createWindowsAccount, windowsProviderGate} from './sync-windows.mjs';
export {createDeviceStorage, createRememberedDevice, sealingKey, deviceLabel, conflictWhenWords, formatConflictSource, pendingSyncWords, uploadProgressWords, openDrivePicker, pickerRegistered, PLAIN_DETAIL, windowsProviderGate};
export const DRIVE_PICKER = OTHER_SYNC.drive;
export function providerGate(provider, environment = {}, windows = null) {
 if (windows) return windowsProviderGate(provider, windows.bootstrap);
 return providerAvailability(provider, {environment, registration: OTHER_SYNC[provider], listed: listedProviders});
}
const fail = (code, message) => Object.assign(new Error(message), {code});
const PENDING_MS = 10 * 60 * 1000;
const scopes = {drive: DRIVE_SCOPES, dropbox: DROPBOX_SCOPES, onedrive: ONEDRIVE_SCOPES, github: GITHUB_SCOPES, icloud: ICLOUD_SCOPES};
const API_ORIGINS = Object.freeze({
 github: ['https://api.github.com'],
 icloud: [CLOUDKIT_API_ORIGIN],
 drive: ['https://www.googleapis.com'],
 dropbox: ['https://api.dropboxapi.com', 'https://content.dropboxapi.com'],
 onedrive: ['https://graph.microsoft.com'],
 cloudflare: [CLOUDFLARE_SETUP_ORIGIN],
});
const oneDriveFileOrigin = url => url.protocol === 'https:' && !url.port &&
 (/^(?:[a-z0-9-]+\.)+files\.1drv\.com$/.test(url.hostname) || /^[a-z0-9-]+\.sharepoint\.com$/.test(url.hostname) || /^[a-z0-9-]+\.microsoftpersonalcontent\.com$/.test(url.hostname));
const tokenString = value => typeof value === 'string' && value.length > 0 && !/[\x00-\x20\x7f]/.test(value);
const replayableBody = body => body == null || typeof body === 'string' || body instanceof Uint8Array ||
 body instanceof ArrayBuffer || ArrayBuffer.isView(body) || typeof Blob !== 'undefined' && body instanceof Blob;
const sameConnection = (a, b) => !!a && !!b && ['provider', 'place', 'device', 'connectionId', 'destination'].every(key => a[key] === b[key]) && JSON.stringify(a.binding) === JSON.stringify(b.binding);
const connectionAuthority = value => value ? structuredClone(Object.fromEntries(['provider', 'place', 'device', 'connectionId', 'destination', 'binding', 'cloudflareTarget'].map(key => [key, value[key]]))) : null;
const publicConnection = value => value ? Object.freeze({provider: value.provider, place: value.place, connectionId: value.connectionId, destination: value.destination}) : null;

export function createProviderSession({folder, fetch: fetchFn, storageFetch = fetchFn, pendingStorage, pendingKey = 'rapier:provider:pending',
 provider = null, mode = provider && provider !== 'cloudflare' ? 'provider' : 'oauth', config = CLOUDFLARE_SYNC, registrations = OTHER_SYNC,
 listed = listedProviders, environment = {}, device = null, doorStorage = null, windows = null, personal = null, detectBlock = null, now = Date.now, onChange = () => {}} = {}) {
 if (provider === 'cloudflare') provider = null;
 if (!folder?.owner || !windows && (typeof fetchFn !== 'function' || typeof storageFetch !== 'function')) throw fail('config', 'sync needs the notes folder and the network.');
 if (!['provider', 'oauth'].includes(mode) || mode === 'provider' && !providerUsesSignIn(provider)) throw fail('config', 'choose a storage service you sign in to.');
 const other = mode === 'provider', service = other ? provider : 'cloudflare';
 const metadata = createProviderMetadata({folder, provider: service});
 const doorClient = createDoorGrantClient({storage: doorStorage, fetch: fetchFn});
 if (windows && (!other || device)) throw fail('config', 'native provider credentials belong to Windows.');
 const native = windows ? createWindowsAccount({...windows, service}) : null;
 provider = other ? provider : null;
 config = Object.freeze({...config, scopes: Object.freeze([...(config.scopes || [])])});
 environment = Object.freeze({...environment});
 const rawRegistration = native ? native.registration : other ? registrations[provider] : config;
 const registration = Object.freeze({...rawRegistration, ...(service === 'icloud' ? {clientId: rawRegistration?.apiToken !== undefined ? rawRegistration.apiToken : (rawRegistration?.clientId || '')} : {})});
 let verifiedDoor = environment.verification === true;
 if (!other && !verifiedDoor && pendingStorage) {
  try {
   const saved = JSON.parse(pendingStorage.getItem(pendingKey));
   if (saved?.provider === 'cloudflare' && saved.verification === true && saved.clientId === registration.clientId &&
    saved.redirectUri === registration.redirectUri && Number.isFinite(saved.at) && now() - saved.at <= PENDING_MS) verifiedDoor = true;
  } catch {}
 }
 const currentGate = () => Object.freeze(native ? native.gate : other ? providerAvailability(provider, {environment, registration, listed})
  : syncAvailability({...environment, verification: verifiedDoor}, config));
 const who = other ? PROVIDERS[provider].label : 'Cloudflare';
 const removeAccessLine = (name = who) => 'signed out. remove rapier\'s access in your ' + name + ' account settings too.';
 let removalOwed = false;
 let grant = null, grantValid = false, connection = null, bound = null, folderIdentity = null, epoch = 0, work = null;
 let stopping = null, locking = null, revoking = null, cancelling = null, forgetting = null, refreshing = null;
 let locked = false, needsRevoke = false, rememberDevice = !!device && device.available !== false, deviceInspected = false;
 let explicitLock = false, unresolvedRevocation = false, coveredMarkerRevision = null, reauthorizationCustody = null;
 let stage = 'signed-out', notice = '', plainTransport = null, idlePlain = null, selectedAccountId = null, selectedRepository = null;
 const credentials = new Map(), transports = new Set(), plains = new Set(), issuances = new Set();
 const localWorks = new Set(), plainStops = new Set();
 const trackLocal = item => { const entry = item.finally(() => localWorks.delete(entry)); entry.catch(() => {}); localWorks.add(entry); return item; };
 const busy = () => !!(work || stopping || locking || revoking || cancelling || forgetting || issuances.size);
 const isDeviceGrant = (value = grant) => !other && !!value && (value.deviceKey === true || isCloudflareDeviceKey(value.accessToken));
 const cloudflareSetupTuple = value => value ? Object.freeze({accountId: value.accountId, scriptName: value.scriptName, subdomain: value.subdomain, endpoint: value.endpoint, storage: value.storage}) : null;
 function browserDeviceName() {
  const explicit = typeof environment?.deviceName === 'string' ? environment.deviceName.replace(/[\x00-\x1f\x7f-\x9f]+/g, ' ').trim().slice(0, 64) : '';
  if (explicit) return explicit;
  const ua = String(environment?.userAgent || globalThis.navigator?.userAgent || '');
  if (/Android/i.test(ua)) return 'Android browser';
  if (/iPad/i.test(ua)) return 'iPad browser';
  if (/iPhone|iPod/i.test(ua)) return 'iPhone browser';
  if (/Macintosh|Mac OS X/i.test(ua)) return 'Mac browser';
  if (/Windows/i.test(ua)) return 'Windows browser';
  if (/Linux/i.test(ua)) return 'Linux browser';
  return 'web browser';
 }
 const lapsed = () => !!grant && !isDeviceGrant(grant) && !grant.refreshToken && grant.expiresAt <= now() + 30000;
 const status = () => Object.freeze({stage, mode, provider, authorized: !!grant && grantValid && !locked && !needsRevoke && !lapsed(),
  locked, hasConnection: !!connection, connection: publicConnection(connection), rememberDevice,
  rememberAvailable: !!device && device.available !== false, busy: busy(), revocationPending: needsRevoke,
  notice, gate: currentGate(), backedUpAt: connection?.syncedAt || null, plainAvailable: true,
  ...(!other ? {hasR2Scope: !!grant?.scope && grant.scope.split(/\s+/).includes(CLOUDFLARE_R2_SCOPE)} : {}),
  ...(!other && selectedAccountId ? {accountId: selectedAccountId} : {}),
  ...(service === 'github' && selectedRepository ? {repository: selectedRepository.repository, branch: selectedRepository.branch} : {})});
 const announce = (next, text = '') => { stage = next; notice = text; onChange(status()); };
 const active = ticket => { if (ticket !== epoch || needsRevoke) throw fail('cancelled', 'sync stopped. your notes are kept.'); };
 const ready = () => { const gate = currentGate(); if (!gate.ready) throw fail('unavailable', gate.reason); };
 const custodyKey = row => JSON.stringify([row.provider, row.clientId, row.token]);
 function prune() { for (const [key, row] of credentials) if (row.hint === 'access_token' && Number.isFinite(row.expiresAt) && row.expiresAt <= now()) credentials.delete(key); }
 function capture(token, registrationFacts = registration, grantProvider = service, family = crypto.randomUUID()) {
  if (grantProvider === 'cloudflare' && (token?.deviceKey === true || isCloudflareDeviceKey(token?.accessToken))) {
   const setup = token.cloudflareSetup ? cloudflareSetupTuple(token.cloudflareSetup) : null;
   return {accessToken: token.accessToken, tokenType: 'Bearer', deviceKey: true,
    ...(typeof token.deviceId === 'string' ? {deviceId: token.deviceId} : {}),
    ...(typeof token.deviceName === 'string' ? {deviceName: token.deviceName} : {}),
    ...(setup ? {cloudflareSetup: setup} : {}),
    provider: 'cloudflare', family, expiresAt: null, refreshToken: null};
  }
  const expiresAt = token.expiresAt ?? (Number.isFinite(token.expiresIn) ? now() + token.expiresIn * 1000 : null);
  const held = {...token, provider: grantProvider, family, expiresAt};
  if (native) return held;
  for (const [value, hint] of [[held.accessToken, 'access_token'], [held.refreshToken, 'refresh_token']]) if (tokenString(value)) {
   const row = {token: value, hint, provider: grantProvider, clientId: registrationFacts.clientId,
    redirectUri: registrationFacts.redirectUri, family, expiresAt: hint === 'access_token' ? expiresAt : null};
   credentials.set(custodyKey(row), row);
  }
  prune(); return held;
 }
 function checkScopes(value = grant, {requireR2 = false} = {}) {
  if (!other && (value?.deviceKey === true || isCloudflareDeviceKey(value?.accessToken))) {
   if (!isCloudflareDeviceKey(value.accessToken) || value.refreshToken != null ||
    value.deviceId != null && !/^[a-f0-9-]{36}$/i.test(value.deviceId))
    throw fail('auth', 'the saved Cloudflare device key is not readable.');
   return;
  }
  if (!value || !tokenString(value.accessToken) || !Number.isFinite(value.expiresAt) || value.expiresAt <= 0 ||
   value.refreshToken != null && !tokenString(value.refreshToken)) throw fail('auth', 'the provider returned no usable sign-in expiry.');
  const normalize = plainScope;
  const baseWanted = (other ? scopes[provider].split(' ').filter(Boolean) : config.scopes).map(normalize);
  const wanted = !other && requireR2 && !baseWanted.includes(CLOUDFLARE_R2_SCOPE) ? [...baseWanted, CLOUDFLARE_R2_SCOPE] : baseWanted;
  const allowed = [...(!other && !baseWanted.includes(CLOUDFLARE_R2_SCOPE) ? [...baseWanted, CLOUDFLARE_R2_SCOPE] : baseWanted),
   ...(service === 'onedrive' ? MICROSOFT_IDENTITY_SCOPES.map(normalize) : [])];
  const got = value.scope ? value.scope.split(/\s+/).filter(Boolean).map(normalize) : wanted;
  if (wanted.some(scope => scope !== 'offline_access' && !got.includes(scope)) || got.some(scope => !allowed.includes(scope)))
   throw fail('permission', who + ' did not grant the requested storage access. sign out and try again.');
 }
 async function readLocal() {
  const snapshot = await folder.read();
  folderIdentity = snapshot.index.folderDeviceId;
  const saved = (await readSyncState(folder)).plain || null;
  connection = saved?.provider === service ? saved : null;
  if (connection) bound ||= {...connection};
  return saved;
 }
 function binding() {
  return JSON.stringify({folder: folderIdentity, provider: service, connection: publicConnection(connection),
   registration: [registration.clientId, registration.redirectUri, other ? scopes[provider] : config.scopes], origin: new URL(environment.url).origin});
 }
 async function restoreDevice(ticket, custodyOnly = false) {
  if (native) {
   if (deviceInspected && !custodyOnly) return;
   const restored = await native.inspect();
   deviceInspected = true;
   if (restored.pending) {
    needsRevoke = true; locked = true; grantValid = false; stage = 'revocation-pending';
    notice = 'rapier could not remove its access yet.';
   }
   if (restored.otherActive) throw fail('busy', 'let the current sync finish, or lock sync to stop it.');
   if (!custodyOnly && ticket !== epoch) throw fail('cancelled', 'sync stopped. your notes are kept.');
   return;
  }
  if (!device || deviceInspected && !custodyOnly) return;
  const restored = await device.read(binding()), data = restored.data, custody = data || restored.retired;
  const rows = custody?.credentials || [];
  if (!Array.isArray(rows) || rows.some(row => !row || !tokenString(row.token) || !['access_token', 'refresh_token'].includes(row.hint) ||
   !['cloudflare', ...Object.keys(PROVIDERS)].includes(row.provider) || !tokenString(row.clientId) || typeof row.redirectUri !== 'string' ||
   typeof row.family !== 'string' || !row.family || row.expiresAt !== null && !Number.isFinite(row.expiresAt))) throw fail('device', 'this device could not read its saved sign-in.');
  for (const row of rows) credentials.set(custodyKey(row), {...row});
  reauthorizationCustody = restored.revocationRecoverable && !restored.revocationUnresolved && rows.length &&
   restored.binding === binding() && /^[a-f0-9]{64}$/.test(custody?.reauthorization || '')
   ? {proof: custody.reauthorization, revision: restored.revision} : null;
  deviceInspected = true; prune(); rememberDevice = restored.enabled;
  if (restored.revocationPending && !rows.length) {
   await device.forget();
   if (!credentials.size && restored.service) { removalOwed = true; announce('signed-out', removeAccessLine(PROVIDERS[restored.service]?.label || 'Cloudflare')); }
  }
  else if (restored.revocationPending && (needsRevoke || restored.revision !== coveredMarkerRevision)) {
   needsRevoke = true; locked = true; grantValid = false;
   if (restored.revocationUnresolved || !restored.revocationRecoverable && restored.revision !== coveredMarkerRevision) unresolvedRevocation = true;
   stage = 'revocation-pending';
   notice = 'rapier could not remove its access yet.';
  }
  if (custodyOnly) return;
  if (ticket !== epoch) throw fail('cancelled', 'sync stopped. your notes are kept.');
  if (needsRevoke) return;
  if (!data?.grant || locked) return;
  if (data.grant.provider !== service || typeof data.grant.family !== 'string') throw fail('device', 'this device remembered another storage service.');
  checkScopes(data.grant);
  grant = capture(data.grant, registration, service, data.grant.family);
  if (service === 'github') selectedRepository = grant.github || null;
  if (typeof data.grantValid !== 'boolean') throw fail('device', 'this device could not read its saved sign-in.');
  grantValid = data.grantValid && (service !== 'github' || !!selectedRepository);
  if (connection) bound = {...connection};
  stage = connection ? 'ready' : 'signed-in';
 }
 async function keepDevice(ticket) {
  active(ticket);
  if (!device || !rememberDevice || locked || !grant && !credentials.size) return;
  prune();
  try { await device.keep(binding(), {grant, grantValid, credentials: [...credentials.values()].map(row => ({...row}))}); }
  catch { throw fail('device', 'this device could not remember the changed sign-in. try again or turn off remember this device.'); }
  active(ticket);
 }
 async function validateHeld(ticket) {
  try { checkScopes(); }
  catch (error) { active(ticket); await keepDevice(ticket); throw error; }
 }
 function run(fn, {network = false, allowRevocation = false, local = false} = {}) {
  if (network) ready();
  if (busy()) throw Object.assign(fail('busy', 'let the current sync finish, or lock sync to stop it.'), {notesSyncStarted: false});
  if (needsRevoke && !allowRevocation) throw fail('revoke', 'retry removing provider access before syncing.');
  const ticket = epoch;
  work = Promise.resolve().then(async () => {
   const check = () => { if (ticket !== epoch || needsRevoke && !allowRevocation) throw fail(needsRevoke ? 'revoke' : 'cancelled', 'retry removing provider access before syncing.'); };
   check();
   if (!local && !deviceInspected) { await readLocal(); check(); await restoreDevice(ticket); check(); }
   return fn(ticket);
  }).finally(() => { work = null; onChange(status()); });
  onChange(status()); return work;
 }
 const oauth = (record = {provider: service, ...registration}, onToken) => record.provider === 'cloudflare'
  ? createOAuthClient({fetch: fetchFn, clientId: record.clientId, redirectUri: record.redirectUri, ...(detectBlock ? {detectBlock} : {}), onToken})
  : providerOAuth(record.provider, {fetch: fetchFn, clientId: record.clientId, redirectUri: record.redirectUri, appSlug: registration.appSlug,
   containerId: registration.containerId, apiToken: registration.apiToken, environment: registration.environment, ...(detectBlock ? {detectBlock} : {}), onToken});
 function ownIssuance(action) {
  const pending = Promise.resolve().then(action); issuances.add(pending);
  const settled = () => issuances.delete(pending); pending.then(settled, settled);
  return pending;
 }
 function afterLocal(action) {
  const only = () => localWorks.size && !stopping && !locking && !revoking && !cancelling && !forgetting && !issuances.size;
  if (!only()) return action();
  const entry = epoch;
  return (async () => {
   while (only()) {
    await Promise.allSettled([...localWorks]);
    if (entry !== epoch || needsRevoke) throw Object.assign(fail('cancelled', 'sync stopped. your notes are kept.'), {notesSyncStarted: false});
   }
   return action();
  })();
 }
 async function drainIssuances() { while (issuances.size) await Promise.allSettled([...issuances]); }
 async function authority(ticket, {forceRefresh = false} = {}) {
  active(ticket);
  if (!grant || locked) throw fail('auth', 'sign in with ' + who + ' first.');
  if (isDeviceGrant(grant)) {
   if (forceRefresh) throw fail('auth', 'sign in with ' + who + ' again.');
   checkScopes();
   return Object.freeze({provider: service, tokenType: 'Bearer', accessToken: grant.accessToken});
  }
  if (refreshing) await refreshing;
  else if (forceRefresh || grant.expiresAt <= now() + 30000) {
   if (!grant.refreshToken) throw fail('auth', 'your ' + who + ' sign-in lapsed. sign in again.');
   const previous = grant, previouslyValid = grantValid;
   const pending = refreshing = ownIssuance(async () => {
    active(ticket);
    let issued = false, refreshed;
    const client = native ? null : oauth(undefined, token => { issued = true; capture(token, registration, service, previous.family); });
    grantValid = false;
    try { refreshed = native ? await native.refresh(previous) : await client.refresh({refreshToken: previous.refreshToken}); }
    catch (error) {
     if (native) { needsRevoke ||= native.pending(); locked ||= needsRevoke; throw error; }
     if (needsRevoke) throw error;
     if (service === 'github' && !issued && (error?.code === 'authorization_unconfirmed' || error?.unconfirmed === true)) {
      for (const [key, row] of credentials) if (row.family === previous.family) credentials.delete(key);
      grant = null; grantValid = false;
      try { await eraseRemembered(); } catch {}
      throw error;
     }
     if (issued || ['auth', 'permission', 'scopes', 'response'].includes(error?.code)) {
      active(ticket); await keepDevice(ticket);
     } else {
      grantValid = previouslyValid;
     }
     throw error;
    }
    finally { client?.pause(); }
    grantValid = false; grant = capture({...refreshed, refreshToken: refreshed.refreshToken || previous.refreshToken, scope: refreshed.scope || previous.scope,
     ...(previous.github ? {github: previous.github} : {})}, registration, service, previous.family);
    if (refreshed.refreshToken && refreshed.refreshToken !== previous.refreshToken)
     for (const [key, row] of credentials) if (row.family === previous.family && row.token === previous.refreshToken) credentials.delete(key);
    await validateHeld(ticket); grantValid = previouslyValid; active(ticket); await keepDevice(ticket);
   });
   try { await pending; } finally { if (refreshing === pending) refreshing = null; }
  }
  active(ticket); checkScopes(); return Object.freeze({provider: service, tokenType: 'Bearer', accessToken: grant.accessToken});
 }
 function authorizedStoreFetch(ticket, allowedOrigins, guard = () => {}) {
  return async (input, init = {}) => {
   const check = async () => { active(ticket); await guard(); active(ticket); };
   await check();
   const target = new URL(String(input)), headers = new Headers(init.headers);
   if (service === 'icloud') {
    const contentHost = isICloudContentOrigin(target.origin);
    if (!allowedOrigins.has(target.origin) && !contentHost) throw fail('authority', 'the request is outside the pinned provider authority');
    if (headers.has('authorization')) throw fail('authority', 'CloudKit requests do not carry bearer headers');
    if (contentHost) {
     if (target.searchParams.has('ckAPIToken') || target.searchParams.has('ckWebAuthToken')) throw fail('authority', 'CloudKit credentials must not be sent to asset hosts');
     await check();
     const assetResponse = await fetchFn(input, {...init, headers});
     await check();
     return assetResponse;
    }
    const currentToken = await authority(ticket);
    const sentToken = currentToken.accessToken;
    await check();
    const authed = new URL(target.href);
    authed.searchParams.set('ckAPIToken', registration.apiToken ?? registration.clientId);
    authed.searchParams.set('ckWebAuthToken', sentToken);
    const response = await fetchFn(authed.href, {...init, headers});
    await check();
    const rotated = response.headers.get('x-apple-cloudkit-web-auth-token')?.trim() || '';
    if (rotated && tokenString(rotated) && grant && !locked && !needsRevoke && rotated !== grant.accessToken) {
     const oldToken = grant.accessToken;
     grant = capture({...grant, accessToken: rotated, expiresIn: ICLOUD_SESSION_SECONDS, expiresAt: now() + ICLOUD_SESSION_SECONDS * 1000}, registration, service, grant.family);
     for (const [key, row] of credentials) if (row.family === grant.family && row.hint === 'access_token' && row.token === oldToken) credentials.delete(key);
     if (plainTransport?.family === grant.family) plainTransport.accessToken = rotated;
     await keepDevice(ticket);
    }
    if ((response.status === 401 || response.status === 421) && grant?.accessToken === sentToken) {
     grantValid = false; await check(); await keepDevice(ticket);
    }
    return response;
   }
   const carriesBearer = headers.has('authorization') || (!other && allowedOrigins.has(target.origin));
   if ((!other || carriesBearer) && !allowedOrigins.has(target.origin) && !(service === 'onedrive' && (oneDriveFileOrigin(target) || !carriesBearer && oneDriveUploadPlace(target)))) throw fail('authority', 'the request is outside the pinned provider authority');
   const dispatch = async currentHeaders => {
    await check();
    const response = await (native ? native.fetch(grant) : !other && !API_ORIGINS.cloudflare.includes(target.origin) ? storageFetch : fetchFn)(input, {...init, headers: currentHeaders});
    await check(); return response;
   };
   if (!carriesBearer) return dispatch(headers);
   const currentToken = await authority(ticket);
   let sentToken = currentToken.accessToken;
   await check();
   headers.set('Authorization', 'Bearer ' + currentToken.accessToken);
   let response = await dispatch(headers);
   const redirectedFile401 = service === 'onedrive' && response.status === 401 && response.redirected && !!response.url && oneDriveFileOrigin(URL.parse(response.url) || {});
   if (response.status === 401 && !redirectedFile401 && grant?.refreshToken && replayableBody(init.body) && !init.signal?.aborted) {
    await response.body?.cancel?.().catch(() => {});
    await check();
    const refreshed = grant.accessToken === currentToken.accessToken ? await authority(ticket, {forceRefresh: true}) : await authority(ticket);
    await check();
    const retryHeaders = new Headers(init.headers);
    retryHeaders.set('Authorization', 'Bearer ' + refreshed.accessToken);
    sentToken = refreshed.accessToken;
    response = await dispatch(retryHeaders);
   }
   if (response.status === 401 && !redirectedFile401 && grant?.accessToken === sentToken) {
    grantValid = false; await check(); await keepDevice(ticket);
   }
   return response;
  };
 }
 function assertBound(value) {
  if (!value || value.provider !== service || !value.connectionId || !value.destination || bound && !sameConnection(bound, value))
   throw fail('connection', 'the sync folder changed. open it again before syncing.');
 }
 async function current(ticket) {
  const value = (await readSyncStateBytes(folder.store)).state.plain; active(ticket); assertBound(value);
  bound ||= {...value}; connection = value; return value;
 }
 function localPlain(value, ticket, store = {place: value.binding?.storePlace}) {
  let retiring = false, retirement = null;
  const given = service === 'cloudflare' ? new Proxy(store, {get(_target, key) {
   return key === 'place' && retiring ? value.binding?.storePlace : store[key];
  }}) : store;
  const opened = createPlainSession({folder, store: given, provider: value.provider, place: value.place, device: value.device,
   deviceLabel: deviceLabel(environment), connectionId: value.connectionId, destination: value.destination, binding: value.binding, personal,
   now, guard: () => {
    if (!retiring) active(ticket);
   }});
  const plain = Object.freeze({...opened, lock() { retiring = true; return retirement ||= opened.lock(); }});
  plains.add(plain); return plain;
 }
 function discardPlainTransport() {
  if (!plainTransport) return;
  plainTransport.store.pause(); transports.delete(plainTransport.store); plainTransport = null;
 }
 const cloudflareDestination = (target, storePlace) => sha256(JSON.stringify(['cloudflare', target, storePlace]));
 function checkedCloudflareBinding(target, value) {
  const keys = ['accountId', 'scriptName', 'endpoint', 'workspaceId', 'folder', 'marker', 'storePlace'];
  if (!value || Array.isArray(value) || typeof value !== 'object' || Object.keys(value).length !== keys.length ||
   Object.keys(value).some(key => !keys.includes(key)) || keys.slice(0, 5).some(key => value[key] !== target[key]) ||
   value.storePlace !== cloudflareStorePlace(target, value.marker))
   throw fail('connection', 'the saved cloudflare folder does not match. stop syncing, then connect again.');
  return value;
 }
 async function adoptCloudflareDeviceKey(ticket, minted, setup) {
  active(ticket);
  const oauthRows = [...credentials.values()].filter(row => row.provider === 'cloudflare')
   .sort((a, b) => (a.hint === 'refresh_token' ? -1 : 1) - (b.hint === 'refresh_token' ? -1 : 1));
  for (const row of oauthRows) {
   const client = oauth(row);
   try { await client.revoke({token: row.token, hint: row.hint}); } catch {} finally { client.pause(); }
   credentials.delete(custodyKey(row));
  }
  for (const [key, row] of credentials) if (row.provider === 'cloudflare') credentials.delete(key);
  active(ticket);
  grant = capture({accessToken: minted.deviceKey, deviceKey: true, deviceId: minted.device.id,
   deviceName: minted.device.name, cloudflareSetup: cloudflareSetupTuple(setup)}, registration, 'cloudflare');
  grantValid = true;
  await keepDevice(ticket);
 }
 async function resolveCloudflareTarget(ticket, where, connect, authFetch, allowedOrigins, accountId = selectedAccountId) {
  if (isDeviceGrant(grant)) {
   const savedSetup = grant.cloudflareSetup;
   if (!savedSetup || accountId && accountId !== savedSetup.accountId) {
    grantValid = false; await keepDevice(ticket); announce('signed-out');
    throw fail('auth', 'sign in with ' + who + ' again.');
   }
   allowedOrigins.add(savedSetup.endpoint);
   let workspaceId;
   try { workspaceId = await readCloudflareSyncIdentity(savedSetup, {fetch: authFetch, authorizedFetch: true}); }
   catch (error) {
    allowedOrigins.delete(savedSetup.endpoint);
    if (['auth', 'provider', 'connection'].includes(error?.code)) {
     grantValid = false; await keepDevice(ticket); announce('signed-out');
     throw fail('auth', 'sign in with ' + who + ' again.');
    }
    throw error;
   }
   active(ticket);
   selectedAccountId = savedSetup.accountId;
   return cloudflareSyncTarget({...savedSetup, workspaceId, folder: where}, where);
  }
  const setup = await ensureCloudflareSyncWorker({fetch: authFetch, authorizedFetch: true, create: connect, accountId});
  active(ticket);
  allowedOrigins.add(setup.endpoint);
  let workspaceId;
  const wait = async ms => { await new Promise(done => setTimeout(done, ms)); active(ticket); };
  try { workspaceId = await (connect ? awaitCloudflareSyncIdentity : readCloudflareSyncIdentity)(setup, {fetch: authFetch, authorizedFetch: true}, {wait}); }
  catch (error) { allowedOrigins.delete(setup.endpoint); throw error; }
  active(ticket);
  selectedAccountId = setup.accountId;
  return cloudflareSyncTarget({...setup, workspaceId, folder: where}, where);
 }
 async function plainRun(ticket, place, fn, {connect = false, repository, branch, accountId} = {}) {
  const kept = connect ? (await readSyncStateBytes(folder.store)).state.plain : await current(ticket);
  active(ticket);
  if (kept) assertBound(kept);
  if (!grantValid) throw fail('auth', 'sign in with ' + who + ' first.');
  const where = plainPlace(service, place), selected = service === 'github' ? selectedRepository || kept?.binding : null;
  if (service === 'github' && (!selected?.repository || repository !== undefined && repository !== selected.repository ||
   branch !== undefined && branch !== selected.branch)) throw fail('connection', 'use the repository selected in the GitHub App installation.');
  let cloudflareTarget;
  if (service === 'cloudflare' && kept) {
   cloudflareTarget = cloudflareSyncTarget(kept.cloudflareTarget, where);
   const identity = checkedCloudflareBinding(cloudflareTarget, kept.binding);
   if (kept.place !== where || kept.destination !== await cloudflareDestination(cloudflareTarget, identity.storePlace) || accountId && accountId !== cloudflareTarget.accountId)
    throw fail('connection', 'this sign-in names another folder. your notes were not sent.');
   active(ticket);
  }
  const token = await authority(ticket);
  active(ticket);
  if (plainTransport && (plainTransport.epoch !== ticket || plainTransport.where !== where ||
   (!grant.refreshToken && plainTransport.accessToken !== token.accessToken) || plainTransport.receipt !== grant.receipt ||
   plainTransport.family !== grant.family || !kept || plainTransport.connectionId !== kept.connectionId ||
   plainTransport.destination !== kept.destination)) discardPlainTransport();
  let store = plainTransport?.store, plain;
  try {
   if (!store) {
    const admission = {connection: kept};
    const checkConnection = async () => {
     active(ticket);
     const value = (await readSyncStateBytes(folder.store)).state.plain; active(ticket);
     if (admission.connection ? !sameConnection(value, admission.connection) : value !== undefined)
      refuseProvider('connection', 'the sync folder changed.');
    };
    const allowedOrigins = new Set(API_ORIGINS[service] || []);
    const storeFetch = authorizedStoreFetch(ticket, allowedOrigins, checkConnection);
    let destination, identityBinding;
    if (service === 'cloudflare') {
     let setup = cloudflareTarget;
     if (setup && !isDeviceGrant(grant)) {
      allowedOrigins.add(setup.endpoint);
      const health = await readCloudflareSyncHealth(setup, {fetch: storeFetch, authorizedFetch: true, minVersion: '3'});
      active(ticket);
      if (health.workspaceId !== setup.workspaceId) throw fail('connection', 'this sign-in names another folder. your notes were not sent.');
      if (Number(health.version) < Number(RAPIER_SYNC_WORKER_VERSION)) {
       const upgraded = await ensureCloudflareSyncWorker({fetch: storeFetch, authorizedFetch: true, create: true, accountId: setup.accountId});
       active(ticket);
       if (upgraded.endpoint !== setup.endpoint) throw fail('connection', 'this cloudflare sync setup does not match. stop syncing, then connect again.');
       const verifiedWs = await readCloudflareSyncIdentity(setup, {fetch: storeFetch, authorizedFetch: true});
       active(ticket);
       if (verifiedWs !== setup.workspaceId) throw fail('connection', 'this sign-in names another folder. your notes were not sent.');
      }
     } else if (!setup) {
      setup = await resolveCloudflareTarget(ticket, where, connect, storeFetch, allowedOrigins, accountId);
     }
     allowedOrigins.add(setup.endpoint);
     store = plainStore('cloudflare', {place: where, token, fetch: storeFetch,
      settings: {...setup, place: kept?.binding?.storePlace, disk: metadata.disk, now, ...(detectBlock ? {detectBlock} : {}), authorizedFetch: true}});
     transports.add(store);
     identityBinding = await store.destinationIdentity({create: connect && !kept});
     await store.connect();
     await checkConnection();
     if (cloudflareTarget && isDeviceGrant(grant)) {
      const health = await readCloudflareSyncHealth(setup, {fetch: storeFetch, authorizedFetch: true, minVersion: '3'});
      active(ticket);
      if (Number(health.version) < Number(RAPIER_SYNC_WORKER_VERSION)) {
       grantValid = false; await keepDevice(ticket); announce('signed-out');
       throw fail('auth', 'sign in with ' + who + ' again.');
      }
     }
     if (!isDeviceGrant(grant)) {
      const minted = await mintCloudflareDeviceKey(setup, setup.workspaceId, {
       fetch: storeFetch, authorizedFetch: true, name: browserDeviceName(),
      });
      await checkConnection();
      await adoptCloudflareDeviceKey(ticket, minted, setup);
     }
     cloudflareTarget = setup; selectedAccountId = setup.accountId;
     destination = await cloudflareDestination(setup, identityBinding.storePlace);
    } else {
     store = plainStore(service, {place: where, token, fetch: storeFetch,
      settings: {...(selected || {}), binding: kept?.binding, place: kept?.binding?.storePlace,
       disk: metadata.disk, operations: metadata.operations, ...(detectBlock ? {detectBlock} : {}),
       ...(service === 'icloud' ? {containerId: registration.containerId, environment: registration.environment, authorizedFetch: true, now} : {})}}); transports.add(store);
     const identity = await store.destinationIdentity({create: connect && !kept});
     await checkConnection();
     destination = await sha256(JSON.stringify([service, identity]));
     identityBinding = service === 'github' ? {...identity, repository: selected.repository, accountId: selected.accountId, installationId: selected.installationId} : identity;
    }
    await checkConnection();
    if (kept && (kept.place !== where || kept.destination !== destination)) throw fail('connection', 'this sign-in names another folder. your notes were not sent.');
    if (service !== 'cloudflare') {
     await store.connect(service === 'github' ? {reconnect: !!kept} : undefined); await checkConnection();
     identityBinding = {...identityBinding, ...(service === 'github' ? store.binding : {}), storePlace: store.place};
    }
    plainTransport = {store, epoch: ticket, where, destination, cloudflareTarget, binding: identityBinding, admission,
     connectionId: kept?.connectionId, accessToken: grant.accessToken, family: grant.family, receipt: grant.receipt};
   }
   const value = kept || {provider: service, place: where, destination: plainTransport.destination, binding: plainTransport.binding,
    device: folder.deviceId && folder.deviceId !== 'files' ? folder.deviceId : 'rapier'};
   plain = localPlain(value, ticket, store);
   const result = await fn(plain, store, kept); active(ticket);
   await readLocal(); active(ticket); assertBound(connection); bound = {...connection};
   await keepDevice(ticket); active(ticket);
   plainTransport.connectionId = connection.connectionId;
   if (service === 'cloudflare' && (!grantValid || result?.attention?.some(row => row?.reason === 'auth'))) {
    discardPlainTransport(); announce('signed-out');
    throw fail('auth', 'sign in with ' + who + ' again.');
   }
   if (service === 'cloudflare' && result?.attention?.some(row => ['daily_limit', 'connection'].includes(row?.reason))) {
    const reason = result.attention.find(row => ['daily_limit', 'connection'].includes(row?.reason)).reason;
    discardPlainTransport(); announce('attention');
    throw fail(reason, reason === 'daily_limit'
     ? "cloudflare reached today's free limit. sync resumes after 00:00 utc."
     : 'the sync folder does not match. stop syncing, then connect again.');
   }
   announce('ready'); return result;
  } catch (error) {
   if (store) { store.pause(); transports.delete(store); }
   if (plainTransport?.store === store) plainTransport = null;
   throw error;
  } finally { plains.delete(plain); if (plainTransport?.store === store) idlePlain = plain; }
 }

 function clearPending() {
  if (native || !pendingStorage) return;
  try {
   pendingStorage.removeItem(pendingKey);
   if (pendingStorage.getItem(pendingKey) !== null) throw new Error();
  } catch { throw fail('cookies_blocked', 'your browser blocked site storage for sign-in.'); }
 }
 async function keepSignInProof(proof, ticket) {
  let custodyRevision;
  if (locked && credentials.size) {
   if (!device || !rememberDevice || device.available === false || unresolvedRevocation)
    throw fail('device', 'this device could not preserve revocation custody. retry before leaving this page.');
   const saved = await device.keepRevocation(binding(), [...credentials.values()].map(row => ({...row})),
    {persistCredentials: true, reauthorization: await sha256(JSON.stringify(proof))});
   active(ticket); custodyRevision = saved.revision; coveredMarkerRevision = saved.revision;
  }
  const text = JSON.stringify({...proof, ...(custodyRevision ? {custodyRevision} : {})});
  try { pendingStorage.setItem(pendingKey, text); if (pendingStorage.getItem(pendingKey) !== text) throw new Error(); }
  catch { throw fail('cookies_blocked', 'your browser blocked cookies or site storage for sign-in.'); }
 }
 function interrupt({retire = true} = {}) {
  epoch++;
  if (native) void native.cancel().catch(() => {});
  for (const plain of new Set([...plains, ...(idlePlain ? [idlePlain] : [])])) {
   let stopped; try { stopped = Promise.resolve(retire ? plain.lock() : plain.pause()); } catch (error) { stopped = Promise.reject(error); }
   stopped.catch(() => {}); plainStops.add(stopped);
  }
  if (retire) idlePlain = null;
  for (const store of transports) store.pause();
  transports.clear(); plainTransport = null;
 }
 async function drainPlains() {
  let failure;
  while (plainStops.size) {
   const pending = [...plainStops];
   for (const result of await Promise.allSettled(pending)) if (result.status === 'rejected') failure ||= result.reason;
   for (const stopped of pending) plainStops.delete(stopped);
  }
  if (failure) throw failure;
 }
 async function keepRevocation() {
  if (!device) return;
  prune();
  const saved = await device.keepRevocation(binding(), [...credentials.values()].map(row => ({...row})),
   {persistCredentials: rememberDevice && !explicitLock && credentials.size > 0, unresolved: unresolvedRevocation, service});
  coveredMarkerRevision = saved?.revision;
 }
 async function eraseRemembered(value) {
  if (!device) return;
  const saved = await device.forget(value, {revocationPending: !!(credentials.size || needsRevoke || unresolvedRevocation), unresolved: unresolvedRevocation, service});
  coveredMarkerRevision = saved?.revision;
 }
 async function stopNative() {
  if (!native) return;
  let failure;
  try { await native.cancel(); } catch (error) { failure = error; }
  try { const pending = await native.retire(); needsRevoke ||= pending; } catch (error) { needsRevoke = true; failure ||= error; }
  locked = true; grantValid = false;
  if (failure) throw failure;
 }
 function stop({forRevocation = false} = {}) {
  if (stopping) return stopping;
  interrupt(); locked = true;
  let pendingError; try { clearPending(); } catch (error) { pendingError = error; }
  stopping = (async () => {
   try { await work; } catch {}
   await drainIssuances();
   await drainPlains();
   await stopNative();
   if (device) {
    try { await readLocal(); } catch {}
    try { await restoreDevice(epoch, true); }
    catch { throw fail('revoke', 'this device could not read its saved sign-in. retry before removing access.'); }
    try { if (forRevocation) await keepRevocation(); else await eraseRemembered(); }
    catch (error) {
     if (forRevocation) { try { await eraseRemembered(); } catch {} }
     throw fail(error.code === 'device_stale' ? 'revoke' : 'device', 'this device could not preserve revocation custody. retry before leaving this page.');
    }
   }
   if (pendingError) throw pendingError;
  })().finally(() => { stopping = null; });
  return stopping;
 }
 function signOut() {
  if (revoking) return revoking;
  needsRevoke = true; announce('revoking');
  if (native) {
   revoking = (async () => {
    let failure, done;
    try { await stop({forRevocation: true}); } catch (error) { failure = error; }
    try { done = await native.signOut(); } catch (error) { failure ||= error; }
    grant = null; grantValid = false;
    if (failure) { announce('revocation-pending', failure.message); throw failure; }
    needsRevoke = done.revoked !== true && done.noLocalCredentials !== true;
    announce(needsRevoke ? 'revocation-pending' : 'signed-out', done.message || 'signed out. your notes and files are kept.');
    return done;
   })().finally(() => { revoking = null; onChange(status()); });
   return revoking;
  }
  const hadDeviceKey = isDeviceGrant(grant);
  const deviceCleanup = !other && hadDeviceKey && grant.deviceId
   ? {token: grant.accessToken, deviceId: grant.deviceId, setup: connection?.cloudflareTarget || grant.cloudflareSetup}
   : null;
  revoking = (async () => {
   let removalError; try { await doorClient.revoke({connection, quiet: true}); await stop({forRevocation: true}); await keepRevocation(); } catch (error) { removalError = error; }
   const targetSetup = deviceCleanup && (connection?.cloudflareTarget || deviceCleanup.setup);
   if (deviceCleanup && targetSetup?.endpoint && targetSetup?.workspaceId) {
    try {
     await removeCloudflareDevice(targetSetup, targetSetup.workspaceId, deviceCleanup.deviceId, {
      fetch: storageFetch,
      token: {provider: 'cloudflare', tokenType: 'Bearer', accessToken: deviceCleanup.token},
     });
    } catch {}
   }
   prune(); let unrevoked = ''; const hadCredentials = credentials.size > 0 || hadDeviceKey;
   const families = new Map();
   for (const row of credentials.values()) {
    const key = JSON.stringify([row.provider, row.clientId, row.redirectUri, row.family]);
    const family = families.get(key) || {record: row, rows: []}; family.rows.push(row); families.set(key, family);
   }
   for (const {record, rows} of families.values()) {
    if (record.provider === 'cloudflare') {
     for (const row of rows.sort((a, b) => (a.hint === 'refresh_token' ? -1 : 1) - (b.hint === 'refresh_token' ? -1 : 1))) {
      const client = oauth(row);
      try { await client.revoke({token: row.token, hint: row.hint}); credentials.delete(custodyKey(row)); await keepRevocation(); } catch {} finally { client.pause(); }
     }
    } else {
     const held = hint => rows.findLast(row => row.hint === hint)?.token;
     try {
      let accessToken = held('access_token'), refreshToken = held('refresh_token');
      if (record.provider === 'dropbox') {
       if (!accessToken && refreshToken) {
        const client = oauth(record, token => capture(token, record, record.provider, record.family)); let token;
        try { token = await client.refresh({refreshToken}); } finally { client.pause(); }
        const minted = capture(token, record, record.provider, record.family); accessToken = minted.accessToken;
        if (minted.refreshToken && minted.refreshToken !== refreshToken)
         for (const [key, row] of credentials) if (row.family === record.family && row.token === refreshToken) credentials.delete(key);
        await keepRevocation();
       }
       refreshToken = null;
      }
      const done = await revokeProviderGrant(record.provider, {fetch: fetchFn, clientId: record.clientId, redirectUri: record.redirectUri,
       grant: {accessToken, refreshToken}});
      if (!done.revoked) unrevoked = done.message;
      for (const [key, row] of credentials) if (row.provider === record.provider && row.clientId === record.clientId && row.family === record.family) credentials.delete(key);
      await keepRevocation();
     } catch {}
    }
   }
   try {
    if (credentials.size || removalError) await keepRevocation();
    else if (device) await device.forget();
   } catch (error) { removalError = error; }
   if (credentials.size || removalError) {
    announce('revocation-pending', removalError?.message || 'rapier could not remove its access yet.');
    throw fail('revoke', notice);
   }
   grant = null; grantValid = false; selectedAccountId = null; selectedRepository = null;
   needsRevoke = false;
   if (unresolvedRevocation || removalOwed) {
    unresolvedRevocation = false; removalOwed = false;
    announce('signed-out', unrevoked || removeAccessLine());
    return {revoked: false, actionRequired: true, message: notice};
   }
   if (unrevoked) {
    announce('signed-out', unrevoked);
    return {revoked: false, actionRequired: true, message: notice};
   }
   announce('signed-out', hadCredentials ? 'signed out. provider access was removed. your notes and files are kept.' : 'signed out. this device held no provider credentials to revoke.');
   return {revoked: hadCredentials, ...(!hadCredentials ? {noLocalCredentials: true} : {})};
  })().finally(() => { revoking = null; onChange(status()); });
  return revoking;
 }
 return Object.freeze({
  status,
  selectAccount(id) {
   if (other) throw fail('config', 'only Cloudflare sign-in selects an account.');
   if (id !== null && (typeof id !== 'string' || !/^[a-f0-9]{32}$/i.test(id))) throw fail('config', 'choose a valid Cloudflare account.');
   selectedAccountId = id ? id.toLowerCase() : null;
   discardPlainTransport();
   onChange(status());
   return status();
  },
  cloudflareAccounts() {
   if (other) throw fail('config', 'only Cloudflare sign-in lists Cloudflare accounts.');
   return run(async ticket => {
    await authority(ticket); active(ticket);
    const allowedOrigins = new Set(API_ORIGINS.cloudflare);
    return listCloudflareAccounts({fetch: authorizedStoreFetch(ticket, allowedOrigins), authorizedFetch: true});
   }, {network: true});
  },
  cloudflareStorage() {
   if (other) throw fail('config', 'only Cloudflare sign-in reads Cloudflare storage.');
   return run(async ticket => {
    const kept = await current(ticket);
    if (!grantValid) throw fail('auth', 'sign in with ' + who + ' first.');
    const target = cloudflareSyncTarget(kept.cloudflareTarget, kept.place);
    checkedCloudflareBinding(target, kept.binding);
    await authority(ticket); active(ticket);
    const storeFetch = authorizedStoreFetch(ticket, new Set([target.endpoint]));
    return requestCloudflareSyncStorage(target, {fetch: storeFetch, authorizedFetch: true});
   }, {network: true});
  },
  configureCloudflareStorage(changes = {}) {
   if (other) throw fail('config', 'only Cloudflare sign-in changes Cloudflare storage.');
   return run(async ticket => {
    const kept = await current(ticket);
    if (!grantValid) throw fail('auth', 'sign in with ' + who + ' first.');
    const target = cloudflareSyncTarget(kept.cloudflareTarget, kept.place);
    checkedCloudflareBinding(target, kept.binding);
    await authority(ticket); active(ticket);
    const storeFetch = authorizedStoreFetch(ticket, new Set([target.endpoint]));
    return requestCloudflareSyncStorage(target, {fetch: storeFetch, authorizedFetch: true}, changes);
   }, {network: true});
  },
  enableCloudflareR2() {
   if (other) throw fail('config', 'only Cloudflare sign-in adds R2 storage.');
   return run(async ticket => {
    const kept = await current(ticket);
    if (!grantValid) throw fail('auth', 'sign in with ' + who + ' first.');
    if (isDeviceGrant(grant) || !grant?.scope?.split(/\s+/).includes(CLOUDFLARE_R2_SCOPE)) throw fail('r2_scope_required', 'sign in with cloudflare to allow r2 setup.');
    const target = cloudflareSyncTarget(kept.cloudflareTarget, kept.place);
    checkedCloudflareBinding(target, kept.binding);
    await authority(ticket); active(ticket);
    const authFetch = authorizedStoreFetch(ticket, new Set([...API_ORIGINS.cloudflare, target.endpoint]));
    await enableCloudflareSyncR2({accountId: target.accountId, fetch: authFetch, authorizedFetch: true});
    active(ticket);
    return requestCloudflareSyncStorage(target, {fetch: authFetch, authorizedFetch: true});
   }, {network: true});
  },
  cloudflareDevices() {
   if (other) throw fail('config', 'only Cloudflare lists Worker device keys.');
   return run(async ticket => {
    const kept = await current(ticket);
    if (!grantValid) throw fail('auth', 'sign in with ' + who + ' first.');
    const target = cloudflareSyncTarget(kept.cloudflareTarget, kept.place);
    checkedCloudflareBinding(target, kept.binding);
    const allowedOrigins = new Set([target.endpoint]);
    const storeFetch = authorizedStoreFetch(ticket, allowedOrigins);
    try {
     return await listCloudflareDevices(target, target.workspaceId, {fetch: storeFetch, authorizedFetch: true});
    } catch (error) {
     if (error?.code === 'auth') { discardPlainTransport(); announce('signed-out'); }
     throw error;
    }
   }, {network: true});
  },
  removeCloudflareDevice(deviceId) {
   if (other) throw fail('config', 'only Cloudflare removes Worker device keys.');
   return run(async ticket => {
    const kept = await current(ticket);
    if (!grantValid) throw fail('auth', 'sign in with ' + who + ' first.');
    const target = cloudflareSyncTarget(kept.cloudflareTarget, kept.place);
    checkedCloudflareBinding(target, kept.binding);
    const removingSelf = isDeviceGrant(grant) && grant.deviceId === deviceId;
    const allowedOrigins = new Set([target.endpoint]);
    const storeFetch = authorizedStoreFetch(ticket, allowedOrigins);
    let out;
    try {
     out = await removeCloudflareDevice(target, target.workspaceId, deviceId, {fetch: storeFetch, authorizedFetch: true});
    } catch (error) {
     if (error?.code === 'auth') { discardPlainTransport(); announce('signed-out'); }
     throw error;
    }
    if (removingSelf) {
     discardPlainTransport();
     grant = null; grantValid = false;
     if (device) await device.forget();
     announce('signed-out');
    }
    return out;
   }, {network: true});
  },
  inspect() { return run(async ticket => { await readLocal(); if (ticket !== epoch) throw fail('cancelled', 'sync stopped.'); return status(); }, {allowRevocation: true}); },
  async plainConnection() { return publicConnection((await readSyncState(folder)).plain); },
  beginSignIn({r2 = false, install = false} = {}) { return afterLocal(() => run(async ticket => {
   if (r2 && other) throw fail('config', 'only Cloudflare sign-in adds R2 storage.');
   if (!r2 && grant && grantValid && !locked && !lapsed()) throw fail('auth', 'this page is already signed in.');
   if (native) {
    announce('signing-in'); let received;
    try { received = await native.begin(); }
    catch (error) { needsRevoke ||= native.pending(); locked ||= needsRevoke; throw error; }
    grantValid = false; grant = capture(received);
    active(ticket); await validateHeld(ticket); grantValid = true; locked = false; explicitLock = false;
    await readLocal(); active(ticket);
    announce(connection ? 'ready' : 'signed-in'); return null;
   }
   const observed = await readLocal(); active(ticket);
   if (bound && !sameConnection(bound, connection)) throw fail('connection', 'the sync folder changed.');
   let begun;
   if (other) begun = await beginProviderSignIn(provider, {...registration, fetch: fetchFn, ...(detectBlock ? {detectBlock} : {}), reauthorize: service === 'github' && !install});
   else {
    const random = n => crypto.getRandomValues(new Uint8Array(n)), verifier = createVerifier(random), state = createVerifier(random);
    const challenge = await challengeFor(verifier, bytes => crypto.subtle.digest('SHA-256', bytes));
    const requestedScopes = r2 ? [...new Set([...config.scopes, CLOUDFLARE_R2_SCOPE])] : config.scopes;
    begun = {verifier, state, url: authorizeUrl({...config, scopes: requestedScopes, state, challenge})};
   }
   active(ticket);
   const verification = !other && !config.browserRoundTripVerified && (verifiedDoor || new URL(environment.url).hash === '#sync-verify');
   const proof = {provider: service, verifier: begun.verifier, state: begun.state, at: now(), ...(r2 ? {r2Upgrade: true} : {}),
    redirectUri: registration.redirectUri, clientId: registration.clientId, verification,
    connection: connectionAuthority(observed),
    ...(service === 'github' ? {phase: begun.phase, ...(connection?.binding?.installationId ? {installationId: connection.binding.installationId} : {})} : {})};
   await keepSignInProof(proof, ticket);
   announce('signing-in'); return begun.url;
  }, {network: true})); },
  finishSignIn(search, callbackUrl) { return run(async ticket => {
   if (native) throw fail('redirect', 'Windows owns this sign-in return.');
   const returned = URL.parse(callbackUrl);
   if (!returned) throw fail('redirect', 'the full sign-in return address is required.');
   let pending;
   if (returned.origin + returned.pathname !== registration.redirectUri || returned.username || returned.password ||
    (other && providerReturnsToken(provider) ? returned.search : returned.hash)) throw fail('redirect', 'this is not the registered sign-in return.');
   let rawPending;
   try { rawPending = pendingStorage.getItem(pendingKey); }
   catch { throw fail('cookies_blocked', 'your browser blocked cookies or site storage for sign-in.'); }
   try { pending = JSON.parse(rawPending); } catch { throw fail('state', 'this sign-in cannot be checked. sign in again.'); }
   if (!pending || pending.provider !== service || pending.clientId !== registration.clientId || pending.redirectUri !== registration.redirectUri ||
    !Number.isFinite(pending.at)) throw fail('state', 'this sign-in expired or belongs to another copy. sign in again.');
   if (now() - pending.at > PENDING_MS || service === 'icloud' && pending.at - now() > 60000) { clearPending(); throw fail('state', 'this sign-in expired or belongs to another copy. sign in again.'); }
   if (pending.custodyRevision || needsRevoke) {
    if (service !== 'icloud') {
     const echo = new URLSearchParams(search.replace(/^[?#]/, ''));
     if (echo.getAll('state').length !== 1 || echo.get('state') !== pending.state) throw fail('state', 'this sign-in cannot be checked. sign in again.');
    }
    await restoreDevice(ticket, true);
    const {custodyRevision, ...proof} = pending;
    if (ticket !== epoch) throw fail('cancelled', 'sync stopped. your notes are kept.');
    const proofHash = await sha256(JSON.stringify(proof));
    if (ticket !== epoch) throw fail('cancelled', 'sync stopped. your notes are kept.');
    if (unresolvedRevocation || !reauthorizationCustody || custodyRevision !== reauthorizationCustody.revision ||
     proofHash !== reauthorizationCustody.proof) {
     if (other && providerReturnsToken(provider)) {
      const family = crypto.randomUUID(); let issued = false;
      try { readProviderTokenReturn(provider, search, pending.state, token => { capture(token, registration, service, family); issued = true; }); }
      catch {   }
      if (issued && ticket === epoch) {
       needsRevoke = true; grantValid = false; locked = true; explicitLock = false;
       await keepRevocation(); clearPending();
      }
     }
     throw fail('revoke', 'retry removing provider access before syncing.');
    }
    needsRevoke = false; locked = true; grantValid = false; coveredMarkerRevision = custodyRevision;
   }
   const checkSignInConnection = async () => {
    active(ticket);
    if (!Object.hasOwn(pending, 'connection')) throw fail('state', 'this sign-in cannot be checked. sign in again.');
    const saved = (await readSyncStateBytes(folder.store)).state.plain; active(ticket);
    if ((pending.connection ? !sameConnection(saved, pending.connection) : saved !== undefined) ||
     !other && JSON.stringify(saved?.cloudflareTarget) !== JSON.stringify(pending.connection?.cloudflareTarget))
     refuseProvider('connection', 'the sync folder changed.');
   };
   if (!(other && providerReturnsToken(provider))) await checkSignInConnection();
   if (!other && pending.verification === true) verifiedDoor = true;
   if (service === 'github' && pending.phase === 'install') {
    let install;
    try { install = readInstallationReturn(search, pending.state); }
    catch (error) { if (credentials.size) { needsRevoke = true; await keepRevocation(); } if (error.code === 'denied') clearPending(); throw error; }
    clearPending();
    const begun = await beginGitHubSignIn({...registration, reauthorize: true}); active(ticket);
    const proof = {provider: service, phase: begun.phase, verifier: begun.verifier, state: begun.state, at: now(),
     installationId: install, redirectUri: registration.redirectUri, clientId: registration.clientId, connection: pending.connection};
    await keepSignInProof(proof, ticket);
    announce('signing-in'); return begun.url;
   }
   if (service === 'github' && pending.phase !== 'authorize') throw fail('state', 'this sign-in cannot be checked. sign in again.');
   const family = crypto.randomUUID(); let issued = false, token;
   const custody = value => {
    capture(value, registration, service, family); issued = true;
    if (ticket === epoch && !needsRevoke) { grantValid = false; locked = false; explicitLock = false; }
   };
   const keepFailedSignIn = async () => {
    active(ticket); grantValid = false; locked = true; needsRevoke = true;
    await keepRevocation();
   };
   try {
    token = other && providerReturnsToken(provider) ? readProviderTokenReturn(provider, search, pending.state, value => { custody(value); clearPending(); }) : null;
    await checkSignInConnection();
   } catch (error) { if (error?.code === 'denied') clearPending(); if (issued) await keepFailedSignIn(); throw error; }
   let code;
   try { code = token ? null : service === 'icloud' ? readICloudRedirect(search) : (other ? readProviderRedirect : readRedirect)(search, pending.state); }
   catch (error) { if (error.code === 'denied' || error.code === 'cookies_blocked') clearPending(); throw error; }
   clearPending();
   announce('signing-in');
   const client = token ? null : oauth(undefined, custody); let received;
   try { received = token || await ownIssuance(() => { active(ticket); return client.exchange({code, verifier: pending.verifier}); }); }
   catch (error) { if (issued && !needsRevoke) await keepFailedSignIn(); throw error; }
   finally { client?.pause(); }
   grantValid = false; grant = capture(received, registration, service, family);
   active(ticket);
   try { checkScopes(grant, {requireR2: pending.r2Upgrade === true}); } catch (error) { await keepFailedSignIn(); throw error; }
   locked = false; explicitLock = false;
   if (service === 'github') selectedRepository = null;
   await keepDevice(ticket);
   try {
    await checkSignInConnection(); await readLocal(); active(ticket); await checkSignInConnection();
    if (other || connection) {
     const allowedOrigins = new Set(API_ORIGINS[service]);
     let target;
     if (!other) {
      target = cloudflareSyncTarget(connection.cloudflareTarget, connection.place);
      const identity = checkedCloudflareBinding(target, connection.binding);
      if (connection.destination !== await cloudflareDestination(target, identity.storePlace)) throw fail('connection', 'this sign-in names another folder. your notes were not sent.');
      allowedOrigins.add(target.endpoint);
     }
     const authorized = authorizedStoreFetch(ticket, allowedOrigins, checkSignInConnection);
     if (connection) {
      if (!connection.binding?.marker || !connection.binding?.storePlace) throw fail('connection', 'the sync folder does not match. stop syncing, then connect again.');
      const previous = plainStore(service, {place: connection.place, token: await authority(ticket), fetch: authorized,
       settings: {...connection.binding, binding: connection.binding, place: connection.binding.storePlace,
        disk: metadata.disk, operations: metadata.operations, now, ...(detectBlock ? {detectBlock} : {}),
        ...(service === 'icloud' ? {containerId: registration.containerId, environment: registration.environment, authorizedFetch: true} : {authorizedFetch: !other})}});
      transports.add(previous);
      try {
       const identity = await previous.destinationIdentity({create: false}); await checkSignInConnection();
       const destination = other ? await sha256(JSON.stringify([service, identity])) : await cloudflareDestination(target, identity.storePlace);
       if (destination !== connection.destination) throw fail('connection', 'this sign-in names another folder. your notes were not sent.');
       if (service === 'github') await previous.connect({reconnect: true});
       if (previous.place !== connection.binding.storePlace) throw fail('connection', 'this sign-in names another folder. your notes were not sent.');
       await checkSignInConnection();
      } finally { previous.pause(); transports.delete(previous); }
     }
     if (service === 'github') {
      let selected;
      try {
       selected = await discoverSelectedRepository({fetch: authorized, token: await authority(ticket), appSlug: registration.appSlug,
        installationId: pending.installationId}); active(ticket);
      } catch (error) {
       if (!connection && !pending.installationId && error?.code === 'installation' && error?.installRequired === true) {
        if (device && rememberDevice && device.available !== false && !unresolvedRevocation) {
         grant = null; grantValid = false; locked = true;
        } else {
         grant = null; grantValid = false; credentials.clear();
         if (device) await eraseRemembered();
        }
        const begun = await beginGitHubSignIn({...registration, reauthorize: false}); active(ticket);
        const proof = {provider: service, phase: begun.phase, verifier: null, state: begun.state, at: now(),
         redirectUri: registration.redirectUri, clientId: registration.clientId, connection: pending.connection};
        await keepSignInProof(proof, ticket);
        announce('signing-in'); return begun.url;
       }
       throw error;
      }
      if (connection && (String(selected.repositoryId) !== String(connection.binding.repositoryId) ||
       selected.repositoryNodeId !== connection.binding.repositoryNodeId || selected.accountId !== connection.binding.accountId ||
       selected.repository !== connection.binding.repository)) throw fail('connection', 'this sign-in names another GitHub repository. your notes were not sent.');
      selectedRepository = connection ? {...selected, branch: connection.binding.branch} : selected;
      grant = {...grant, github: selectedRepository};
     }
    }
    await checkSignInConnection(); grantValid = true; await keepDevice(ticket);
   } catch (error) { announce('attention', error.message); throw error; }
   announce(connection ? 'ready' : 'signed-in'); return pending.r2Upgrade === true ? Object.freeze({...status(), r2Upgrade: true}) : status();
  }, {network: true, allowRevocation: true}); },
  plainConnect({place, accountId, repository, branch, onProgress = null} = {}) { return run(ticket => {
   if (accountId !== undefined) {
    if (other) throw fail('config', 'only Cloudflare sign-in selects an account.');
    if (accountId !== null && (typeof accountId !== 'string' || !/^[a-f0-9]{32}$/i.test(accountId))) throw fail('config', 'choose a valid Cloudflare account.');
    accountId = accountId ? accountId.toLowerCase() : null;
   }
   return plainRun(ticket, place, async (plain, _store, kept) => {
    const connected = await plain.connect({expectedConnectionId: kept?.connectionId ?? null}); active(ticket);
    if (service === 'cloudflare' && !kept) await updateSyncState(folder, state => {
     active(ticket);
     if (!sameConnection(connected, state.plain)) throw fail('connection', 'the sync folder changed.');
     return {...state, plain: {...state.plain, cloudflareTarget: plainTransport.cloudflareTarget}};
    }, {guard: () => active(ticket)});
    await readLocal(); active(ticket);
    if (!sameConnection(connected, connection)) throw fail('connection', 'the sync folder changed.');
    plainTransport.admission.connection = connection;
    bound = {...connection}; await keepDevice(ticket);
    return plain.syncNow({onProgress});
   }, {connect: true, repository, branch, accountId});
  }, {network: true}); },
  async plainPending() {
   const value = (await readSyncState(folder)).plain;
   if (!value || value.provider !== service) return {notes: 0, pictures: 0, recordings: 0, files: 0, removals: 0, bytes: 0, total: 0};
   return createPlainSession({folder, store: {place: value.binding?.storePlace || value.place, pause: () => Promise.resolve()}, provider: value.provider, place: value.place, device: value.device, connectionId: value.connectionId, destination: value.destination, binding: value.binding, personal, now}).pending();
  },
  plainSyncNow({onProgress = null} = {}) {
   const runNow = () => run(async ticket => {
    const kept = await current(ticket); return plainRun(ticket, kept.place, plain => plain.syncNow({onProgress}));
   }, {network: true});
   return afterLocal(runNow);
  },
  handoffLocal() {
   if (locked || stopping || locking || revoking || cancelling || forgetting) return Promise.reject(fail('cancelled', 'sync stopped. your notes are kept.'));
   const runHandoff = async () => {
    const ticket = epoch, kept = await current(ticket);
    for (;;) {
     active(ticket);
     if (work) { await work.catch(() => {}); continue; }
     return trackLocal(run(async () => {
      const value = await current(ticket);
      if (!sameConnection(kept, value)) throw fail('connection', 'the sync folder changed.');
      const plain = localPlain(value, ticket);
      try { return await plain.handoffLocal(); }
      finally { plains.delete(plain); if (ticket === epoch) idlePlain = plain; }
     }, {local: true}));
    }
   };
   return !work || localWorks.size ? trackLocal(runHandoff()) : runHandoff();
  },
  plainDrivePicker() { return run(async ticket => {
   if (native) throw fail('unavailable', 'Sign in at rapier.website.');
   const kept = await current(ticket);
   if (service !== 'drive') throw fail('connection', 'choose google drive in sync first.');
   return plainRun(ticket, kept.place, async (_plain, store) => {
    const folderId = await store.folderId(); active(ticket);
    return Object.freeze({folderId, accessToken: grant.accessToken});
   });
  }, {network: true}); },
  syncHistory(options = {}) {
   if (!HISTORY_PROVIDERS.includes(service)) return Promise.resolve({supported: false, uploadedVersions: 0, uploadedMedia: 0, uploadedRemoved: 0, prunedHistory: 0, prunedRemoved: 0});
   return trackLocal(run(async ticket => {
    const kept = await current(ticket); return plainRun(ticket, kept.place, plain => plain.syncHistory(options));
   }, {network: true}));
  },
  readNoteHistory(options = {}) {
   if (!HISTORY_PROVIDERS.includes(service)) return Promise.resolve([]);
   return run(async ticket => {
    const kept = await current(ticket); return plainRun(ticket, kept.place, plain => plain.readNoteHistory(options));
   }, {network: true});
  },
  restoreNoteHistoryMedia(options = {}) {
   if (!HISTORY_PROVIDERS.includes(service)) return Promise.resolve({text: options?.text ?? '', restoredMedia: []});
   return run(async ticket => {
    const kept = await current(ticket); return plainRun(ticket, kept.place, plain => plain.restoreNoteHistoryMedia(options));
   }, {network: true});
  },
  removedNotes(options = {}) {
   if (!HISTORY_PROVIDERS.includes(service)) return Promise.resolve([]);
   return run(async ticket => {
    const kept = await current(ticket); return plainRun(ticket, kept.place, plain => plain.removedNotes(options));
   }, {network: true});
  },
  restoreRemovedNote(target) {
   target = structuredClone(target);
   return run(async ticket => {
    const kept = await current(ticket); return plainRun(ticket, kept.place, plain => plain.restoreRemovedNote(target));
   }, {network: true});
  },
  conflicts() { return run(async ticket => {
   const value = await current(ticket), plain = localPlain(value, ticket);
   try { return await plain.conflicts(); } finally { plains.delete(plain); }
  }); },
  mediaChoice(target) { target = structuredClone(target); return run(async ticket => {
   const value = await current(ticket);
   return plainRun(ticket, value.place, plain => plain.mediaChoice(target));
  }, {network: true}); },
  resolve(choice) { choice = structuredClone(choice); return run(async ticket => {
   if (locked) throw fail('auth', 'sign in before choosing a synced version.');
   const value = await current(ticket);
   if (choice?.kind === 'media') return plainRun(ticket, value.place, plain => plain.resolve(choice));
   const plain = localPlain(value, ticket);
   try { return await plain.resolve(choice); } finally { plains.delete(plain); }
  }, {network: choice?.kind === 'media'}); },
  setRememberDevice(enabled) { return run(async ticket => {
   if (!device || device.available === false || typeof enabled !== 'boolean') throw fail('device', 'this device cannot remember sync.');
   await readLocal(); if (ticket !== epoch) throw fail('cancelled', 'sync stopped.'); await restoreDevice(ticket, true);
   if (ticket !== epoch) throw fail('cancelled', 'sync stopped.');
   await eraseRemembered(enabled); rememberDevice = enabled;
   if (enabled) { if (needsRevoke) await keepRevocation(); else await keepDevice(ticket); }
   return status();
  }, {allowRevocation: true}); },
  lock() {
   if (locking) { interrupt(); return locking; }
   explicitLock = true;
   locking = (async () => { await stop(); await eraseRemembered(); if (!revoking && !needsRevoke) announce('locked', 'sync is locked. your notes are kept.'); return status(); })()
    .finally(() => { locking = null; onChange(status()); });
   return locking;
  },
  async pause() {
   interrupt({retire: false});
   try { await work; } catch {}
   await drainIssuances();
   await drainPlains();
  },
  cancelSetup() {
   if (cancelling) return cancelling;
   interrupt(); const ticket = epoch;
   let pendingError; try { clearPending(); } catch (error) { pendingError = error; }
   cancelling = (async () => {
    try { await work; } catch {}
    await drainIssuances();
    await drainPlains();
    if (native) { await stopNative(); announce(needsRevoke ? 'revocation-pending' : 'locked'); }
    if (ticket === epoch && !needsRevoke && !locking && !stopping) {
     try { await keepDevice(ticket); }
     catch { if (ticket === epoch && !needsRevoke && !locking && !stopping) await signOut(); }
    }
    if (pendingError) throw pendingError;
    return status();
   })().finally(() => { cancelling = null; onChange(status()); });
   return cancelling;
  },
  plainForget() {
   if (forgetting) return forgetting;
   let expected = bound && {...bound}; interrupt(); const ticket = epoch;
   forgetting = (async () => {
    let failure;
    try {
     const alive = () => { if (needsRevoke) throw fail('cancelled', 'sync stopped. your notes are kept.'); };
     try { await work; } catch {}
     await drainIssuances();
     await drainPlains();
     alive();
     expected ||= bound && {...bound};
     await readLocal(); alive();
     if (!deviceInspected) { await restoreDevice(epoch); alive(); }
     const value = (await readSyncStateBytes(folder.store)).state.plain;
     alive();
     if (value) {
      if (value.provider !== service || expected && !sameConnection(expected, value)) throw fail('connection', 'the sync folder changed.');
      await doorClient.revoke({connection: value, quiet: true});
      const plain = localPlain(value, epoch);
      try { await plain.forget({connectionId: value.connectionId}); alive(); connection = bound = null; if (ticket === epoch) await keepDevice(ticket); }
      finally { plains.delete(plain); }
     } else if (ticket === epoch) await keepDevice(ticket);
    } catch (error) { failure = error; }
    try { await stopNative(); } catch (error) { failure ||= error; }
    if (failure) throw failure;
    if (ticket === epoch) announce(native ? needsRevoke ? 'revocation-pending' : 'locked' : grant && !locked ? 'signed-in' : 'signed-out'); return null;
   })().finally(() => { forgetting = null; onChange(status()); });
   return forgetting;
  },
  doorStatus({doorOrigin, refresh = false} = {}) {
   return (async () => {
    const value = connection || (await readSyncStateBytes(folder.store)).state.plain;
    if (!value || value.provider !== service) return {granted: false, code: null, ownerBound: false, paired: false};
    return doorClient.status(value, {doorOrigin, refresh});
   })();
  },
  grantDoor({doorOrigin} = {}) {
   return run(async ticket => {
    const kept = await current(ticket);
    if (!['cloudflare', 'github'].includes(service)) throw fail('config', 'agent access supports cloudflare, github, s3, and webdav.');
    if (!kept.binding?.marker || !kept.binding?.storePlace) throw fail('connection', 'sync once in notes before turning on agent access.');
    await authority(ticket); active(ticket);
    let settings;
    if (service === 'cloudflare') {
     settings = {...cloudflareSyncTarget(kept.cloudflareTarget, kept.place)};
    } else {
     let admissionProof;
     if (kept.binding.admission) {
      const admBytes = await metadata.disk.get('github/admission/' + kept.binding.admission);
      if (admBytes instanceof Uint8Array) admissionProof = base64url(admBytes);
     }
     settings = {
      repository: kept.binding.repository,
      branch: kept.binding.branch,
      repositoryId: kept.binding.repositoryId,
      repositoryNodeId: kept.binding.repositoryNodeId,
      accountId: kept.binding.accountId,
      installationId: kept.binding.installationId,
      binding: kept.binding,
      ...(admissionProof ? {admissionProof} : {}),
     };
    }
    const payload = {
     provider: service,
     place: kept.place,
     marker: kept.binding.marker,
     storePlace: kept.binding.storePlace,
     settings,
     token: {
      accessToken: grant.accessToken,
      ...(grant.refreshToken ? {refreshToken: grant.refreshToken} : {}),
      ...(Number.isFinite(grant.expiresAt) ? {expiresAt: grant.expiresAt} : {}),
      clientId: registration.clientId,
      redirectUri: registration.redirectUri,
      ...(registration.appSlug ? {appSlug: registration.appSlug} : {}),
     },
    };
    return doorClient.grant({connection: kept, payload, doorOrigin});
   }, {network: true});
  },
  revokeDoor({doorOrigin} = {}) {
   return (async () => {
    const value = connection || (await readSyncStateBytes(folder.store)).state.plain;
    return doorClient.revoke({connection: value, doorOrigin});
   })();
  },
  cloudflareSignatureTarget() {
   if (service !== 'cloudflare') return Promise.resolve(null);
   return run(async ticket => {
    if (!grantValid || !grant || locked) return null;
    const token = await authority(ticket); active(ticket);
    let setup = connection?.cloudflareTarget || grant.cloudflareSetup || null;
    if (!setup?.endpoint) {
     const allowedOrigins = new Set(API_ORIGINS.cloudflare);
     const authFetch = authorizedStoreFetch(ticket, allowedOrigins);
     setup = await ensureCloudflareSyncWorker({fetch: authFetch, authorizedFetch: true, create: true, accountId: selectedAccountId});
     active(ticket);
    }
    return Object.freeze({endpoint: setup.endpoint, accountId: setup.accountId || '', accessToken: token.accessToken});
   }, {network: false});
  },
  onedriveSignatureTarget() {
   return this.ownStorageSignatureTarget('onedrive');
  },
  dropboxSignatureTarget() {
   return this.ownStorageSignatureTarget('dropbox');
  },
  ownStorageSignatureTarget(provider) {
   if (service !== provider) return Promise.resolve(null);
   return run(async ticket => {
    if (!grantValid || !grant || locked) return null;
    const token = await authority(ticket); active(ticket);
    return Object.freeze({
     provider,
     get accessToken() { return grant?.accessToken || token.accessToken; },
    });
   }, {network: false});
  },
  icloudSignatureTarget() {
   if (service !== 'icloud') return Promise.resolve(null);
   return run(async ticket => {
    if (!grantValid || !grant || locked) return null;
    const token = await authority(ticket); active(ticket);
    const apiToken = registration.apiToken ?? registration.clientId ?? '';
    return Object.freeze({
     provider: 'icloud',
     containerId: registration.containerId,
     apiToken,
     environment: registration.environment || 'production',
     get webAuthToken() { return grant?.accessToken || token.accessToken; },
     userRecordName: grant.userRecordName || '',
     async rotateWebAuthToken(next) {
      if (!next || !tokenString(next) || !grant || locked || needsRevoke || next === grant.accessToken) return;
      const oldToken = grant.accessToken;
      grant = capture({...grant, accessToken: next, expiresIn: ICLOUD_SESSION_SECONDS, expiresAt: now() + ICLOUD_SESSION_SECONDS * 1000}, registration, service, grant.family);
      for (const [key, row] of credentials) if (row.family === grant.family && row.hint === 'access_token' && row.token === oldToken) credentials.delete(key);
      if (plainTransport?.family === grant.family) plainTransport.accessToken = next;
      try { await keepDevice(ticket); } catch {}
     },
    });
   }, {network: false});
  },
  signOut,
  revoke: signOut,
 });
}

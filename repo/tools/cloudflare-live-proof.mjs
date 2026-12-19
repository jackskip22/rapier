// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {createHash, randomBytes, webcrypto} from 'node:crypto';
import {readFile, readdir, realpath, stat, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {isAbsolute, join, relative, resolve, sep} from 'node:path';
import {createInterface} from 'node:readline';
import {fileURLToPath, pathToFileURL} from 'node:url';
import vm from 'node:vm';
import {acquireWitnessLock} from './witness-lock.mjs';

const SITE = 'https://rapier.website';
const START = SITE + '/notes#sync-verify';
const SCOPES = Object.freeze(['workers-scripts.write', 'account-settings.read', 'offline_access']);
const PAGES = new Set(['/', '/index.html', '/rapier.html', '/notes', '/notes/', '/draw', '/draw/']);
const RELAYS = new Map([['/api/sync/cloudflare/accounts', 'GET'], ['/api/sync/cloudflare/connect', 'POST']]);
const PART = /^\/parts\/rapier-[a-z0-9-]+-[a-f0-9]{16}\.txt$/;
const PUBLIC_FILES = new Set(['/manifest.json', '/icon-192.png', '/icon-512.png', '/favicon.ico']);
const STORAGE_PAGE = '/plain-storage.html';
const STORAGE_POLICY = "default-src 'none'; script-src 'unsafe-inline'; connect-src https:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'";
const KINDS = ['oauth-code', 'oauth-refresh', 'oauth-revoke', 'relay-accounts', 'relay-connect',
  'worker-health', 'worker-read', 'worker-write', 'worker-remove'];
const sha = value => createHash('sha256').update(value).digest('hex');
const stop = code => Object.assign(new Error(code), {proofCode: code});
const buckets = () => Object.fromEntries(KINDS.map(kind => [kind, {started: 0, completed: 0, ok: 0, refused: 0, failed: 0}]));
const PICTURES = Object.freeze({
  A: 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEUlEQVR4nGP476DwH4QZYAwAVYoJeQXE9TAAAAAASUVORK5CYII=',
  B: 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEUlEQVR4nGNQSPj/H4QZYAwAU1IJ+fQrdMYAAAAASUVORK5CYII=',
});
const CHECKS = ['canonical_registration_csp', 'canonical_storage_relay_csp', 'two_public_config_wrappers', 'automatic_connect_A',
  'fixture_created_through_notes', 'automatic_connect_B', 'same_persistent_destination',
  'note_and_picture_A_to_B', 'note_and_second_picture_B_to_A', 'A_real_revoke_and_retained_bytes',
  'offline_edit_retained_and_not_sent', 'A_reauthentication_same_binding', 'offline_edit_A_to_B',
  'final_real_revoke_both_profiles', 'final_retained_bytes_both_profiles', 'credential_custody_drained'];
const PROOF_SOURCES = ['security/csp.mjs', '_headers', 'plain-storage.html', 'notes/sync-config.mjs', 'notes/cloudflare-setup.mjs', 'notes/sync-ui.js',
  'notes/sync-provider-session.mjs', 'notes/sync-plain-session.mjs', 'notes/plain-relay.mjs', 'notes/plain-stores.mjs',
  'notes/plain-workspace.mjs', 'notes/sync-replica.mjs', 'cloudflare-setup-server.mjs',
  'workspace/sync-sqlite-worker.mjs', 'workspace/sync-sqlite-source.mjs', 'tools/cloudflare-live-proof.mjs'];

function fixtureFacts(runId = randomBytes(12).toString('hex')) {
  if (!/^[a-f0-9]{24}$/.test(runId)) throw stop('fixture_identity_invalid');
  const stem = 'Cloudflare-live-proof-' + runId, note = stem + '.md';
  const pictures = Object.fromEntries(Object.entries(PICTURES).map(([label, base64]) => [label,
    {name: stem + '-' + label + '.png', base64}]));
  const first = '# Cloudflare live proof\n\nDisposable verification fixture ' + runId + '.\n\n' +
    '![Picture A](attachments/' + pictures.A.name + ')\n';
  return {runId, note, pictures, texts: {
    initial: first + '\nCreated in browser A.\n',
    'from-b': first + '\n![Picture B](attachments/' + pictures.B.name + ')\n\nEdited in browser B.\n',
    'offline-a': first + '\n![Picture B](attachments/' + pictures.B.name + ')\n\nEdited offline in browser A after revocation.\n',
  }};
}

export function classifyRoute(raw, method, assets = new Set()) {
  let url;
  try { url = new URL(raw); } catch { return {kind: 'deny'}; }
  if (url.origin !== SITE) return {kind: 'network'};
  if (url.username || url.password || /%|\\/.test(url.pathname)) return {kind: 'deny'};
  if (RELAYS.has(url.pathname)) return method === RELAYS.get(url.pathname) && !url.search
    ? {kind: 'relay', operation: url.pathname.endsWith('/accounts') ? 'accounts' : 'connect'} : {kind: 'deny'};
  if (!['GET', 'HEAD'].includes(method)) return {kind: 'deny'};
  if (PAGES.has(url.pathname)) return {kind: 'asset', path: '/rapier.html'};
  if (url.pathname === STORAGE_PAGE) return !url.search && assets.has(STORAGE_PAGE) ? {kind: 'asset', path: STORAGE_PAGE} : {kind: 'deny'};
  return (PART.test(url.pathname) || PUBLIC_FILES.has(url.pathname)) && assets.has(url.pathname)
    ? {kind: 'asset', path: url.pathname} : {kind: 'deny'};
}

export function qualificationPage(html, canonicalPolicy, registeredPolicy) {
  const matches = [...html.matchAll(/<meta http-equiv="Content-Security-Policy" content="([^"]*)">/g)];
  if (matches.length !== 1 || matches[0][1] !== canonicalPolicy || /["<>\r\n]/.test(registeredPolicy))
    throw stop('build_csp_mismatch');
  return html.replace(matches[0][0], '<meta http-equiv="Content-Security-Policy" content="' + registeredPolicy + '">');
}

export function registeredEditorPolicy(policy) {
  const rows = typeof policy === 'string' ? policy.split(';').map(row => row.trim().split(/\s+/)).filter(row => row[0] === 'connect-src') : [];
  if (rows.length !== 1) throw stop('registered_csp_not_fixed');
  const connect = rows[0].slice(1);
  if (!connect.includes('https://dash.cloudflare.com') || !connect.includes('https://api.cloudflare.com'))
    throw stop('registered_csp_missing_cloudflare');
  for (const source of connect) {
    if (source === "'self'") continue;
    let url; try { url = new URL(source); } catch { throw stop('registered_csp_not_fixed'); }
    if (!['https:', 'wss:'].includes(url.protocol) || url.origin !== source || source.includes('*') ||
      url.hostname === 'workers.dev' || url.hostname.endsWith('.workers.dev')) throw stop('registered_csp_not_fixed');
  }
  return policy;
}

export function storageRelayPolicy(headers) {
  const matches = [...String(headers).matchAll(/^\/plain-storage\.html[ \t]*\r?\n((?:[ \t]+[^\r\n]*(?:\r?\n|$))*)/gm)];
  if (matches.length !== 1) throw stop('storage_relay_csp_mismatch');
  const rows = matches[0][1].split(/\r?\n/).map(row => row.trim()).filter(Boolean);
  const removals = rows.filter(row => /^! Content-Security-Policy$/i.test(row));
  const policies = rows.filter(row => /^Content-Security-Policy:/i.test(row));
  const policy = policies[0]?.replace(/^Content-Security-Policy:\s*/i, '');
  if (removals.length !== 1 || policies.length !== 1 || rows.indexOf(removals[0]) > rows.indexOf(policies[0]) ||
    policy.split(';').map(row => row.trim()).filter(Boolean).join('; ') !== STORAGE_POLICY) throw stop('storage_relay_csp_mismatch');
  return policy;
}

export function installPublicRegistration({config, fixture}) {
  if (globalThis.location.origin !== 'https://rapier.website') return;
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'RapierNotesSyncSession');
  if (descriptor) throw new Error('live_proof_api_already_present');
  const facts = Object.freeze({...config, scopes: Object.freeze([...config.scopes])});
  let wrapped, latest = null, folder = null, writing = false, assignments = 0, gateCalls = 0, sessionCalls = 0;
  const fail = code => { throw Object.assign(new Error(code), {proofCode: code}); };
  if (!fixture || !/^[a-f0-9]{24}$/.test(fixture.runId) || fixture.note !== 'Cloudflare-live-proof-' + fixture.runId + '.md')
    fail('fixture_identity_invalid');
  const known = JSON.parse(JSON.stringify(fixture));
  for (const key of ['A', 'B']) if (known.pictures[key].name !== 'Cloudflare-live-proof-' + known.runId + '-' + key + '.png')
    fail('fixture_identity_invalid');
  const digest = async value => [...new Uint8Array(await crypto.subtle.digest('SHA-256',
    typeof value === 'string' ? new TextEncoder().encode(value) : value))].map(n => n.toString(16).padStart(2, '0')).join('');
  const picture = key => Uint8Array.from(atob(known.pictures[key].base64), character => character.charCodeAt(0));
  const requireFolder = () => {
    if (!folder || typeof folder.read !== 'function' || typeof folder.store?.read !== 'function') fail('fixture_folder_unavailable');
    return folder;
  };
  const snapshot = () => {
    const value = latest?.status();
    return {apiReady: !!wrapped, assignments, gateCalls, sessionCalls, hasSession: !!latest, hasFolder: !!folder,
      authorized: value?.authorized === true, busy: value?.busy === true, locked: value?.locked === true,
      revocationPending: value?.revocationPending === true, hasConnection: value?.hasConnection === true,
      destination: typeof value?.connection?.destination === 'string' ? value.connection.destination : null,
      connectionId: typeof value?.connection?.connectionId === 'string' ? value.connection.connectionId : null,
      signingIn: value?.stage === 'signing-in'};
  };
  const state = async () => {
    const owned = requireFolder(), index = (await owned.read()).index;
    const bytes = await owned.store.read(known.note), noteSha256 = bytes == null ? null : await digest(bytes);
    const pictures = {};
    for (const key of ['A', 'B']) {
      const bytes = await owned.store.read('attachments/' + known.pictures[key].name);
      const sha256 = bytes == null ? null : await digest(bytes);
      pictures[key] = {sha256, bytes: bytes?.length ?? 0, decoded: false};
      if (bytes != null && sha256 === await digest(picture(key))) {
        const url = URL.createObjectURL(new Blob([bytes], {type: 'image/png'}));
        try { const image = new Image(); image.src = url; await image.decode(); pictures[key].decoded = image.naturalWidth === 2 && image.naturalHeight === 2; }
        finally { URL.revokeObjectURL(url); }
      }
    }
    return {noteSha256, noteBytes: bytes?.length ?? 0, noteIdSha256: typeof index.notes[known.note]?.id === 'string'
      ? await digest(index.notes[known.note].id) : null, pictures};
  };
  const checkedState = async phase => {
    if (!Object.hasOwn(known.texts, phase)) fail('fixture_phase_invalid');
    const value = await state();
    if (value.noteSha256 !== await digest(known.texts[phase]) || !value.noteIdSha256) fail('fixture_note_mismatch');
    for (const key of phase === 'initial' ? ['A'] : ['A', 'B']) {
      if (value.pictures[key].sha256 !== await digest(picture(key)) || !value.pictures[key].decoded) fail('fixture_picture_mismatch');
    }
    return value;
  };
  const attempt = async operation => {
    try { return {ok: true, value: await operation()}; }
    catch (error) {
      const allowed = ['busy', 'auth', 'revoke', 'connection', 'cancelled', 'permission', 'unavailable', 'quota', 'size'];
      return {ok: false, code: /^fixture_[a-z_]+$/.test(error?.proofCode || '') ? error.proofCode
        : allowed.includes(error?.code) ? error.code : 'operation_failed'};
    }
  };
  const mutate = operation => attempt(async () => {
    if (writing || latest?.status().busy) fail('fixture_operation_busy');
    writing = true; try { return await operation(); } finally { writing = false; }
  });
  Object.defineProperty(globalThis, 'RapierNotesSyncSession', {
    configurable: false, enumerable: true,
    get() { return wrapped; },
    set(api) {
      if (wrapped || !api || typeof api.syncAvailability !== 'function' || typeof api.createProviderSession !== 'function')
        throw new Error('live_proof_api_contract');
      assignments++;
      wrapped = Object.freeze({...api,
        syncAvailability(environment) { gateCalls++; return api.syncAvailability(environment, facts); },
        createProviderSession(options) {
          if (options?.provider && options.provider !== 'cloudflare' || options?.mode === 'provider')
            return api.createProviderSession(options);
          sessionCalls++;
          const opened = api.createProviderSession({...options, config: facts});
          if (!opened || typeof opened.status !== 'function') throw new Error('live_proof_session_contract');
          latest = opened; folder = options.folder; return opened;
        },
      });
    },
  });
  Object.defineProperty(globalThis, '__rapierCloudflareLiveProof', {configurable: false, writable: false,
    value: Object.freeze({snapshot,
      fixtureState: () => attempt(state),
      createFixture: () => mutate(async () => {
        const owned = requireFolder();
        if (!snapshot().authorized || !snapshot().hasConnection) fail('fixture_connection_required');
        const before = await state();
        if (before.noteSha256 || before.pictures.A.sha256 || before.pictures.B.sha256) fail('fixture_name_collision');
        const saved = await owned.createAttachment(known.pictures.A.name, picture('A'), {exact: true});
        if (saved.name !== known.pictures.A.name) fail('fixture_picture_name_changed');
        const note = await owned.create(known.texts.initial, known.note);
        if (note.file !== known.note) fail('fixture_note_name_changed');
        return checkedState('initial');
      }),
      editFixture: phase => mutate(async () => {
        if (!['from-b', 'offline-a'].includes(phase)) fail('fixture_phase_invalid');
        const value = snapshot();
        if (!value.hasConnection || phase === 'from-b' && !value.authorized || phase === 'offline-a' && value.authorized)
          fail('fixture_authority_state_wrong');
        const owned = requireFolder(), before = await checkedState(phase === 'from-b' ? 'initial' : 'from-b');
        if (phase === 'from-b') {
          if (before.pictures.B.sha256) fail('fixture_name_collision');
          const saved = await owned.createAttachment(known.pictures.B.name, picture('B'), {exact: true});
          if (saved.name !== known.pictures.B.name) fail('fixture_picture_name_changed');
        }
        const index = (await owned.read()).index;
        await owned.save({file: known.note, id: index.notes[known.note]?.id, expectedDigest: before.noteSha256, text: known.texts[phase]});
        return checkedState(phase);
      }),
      sync: () => attempt(async () => {
        if (!latest || typeof latest.plainSyncNow !== 'function') fail('fixture_session_unavailable');
        const result = await latest.plainSyncNow();
        return {conflicts: Number(result?.conflicts || 0), held: Array.isArray(result?.held) ? result.held.length : 0};
      }),
      signOut: () => attempt(async () => {
        if (!latest || typeof latest.signOut !== 'function') fail('fixture_session_unavailable');
        await latest.signOut(); return snapshot();
      }),
    }),
  });
}

function publicConfig(clientId) {
  if (typeof clientId !== 'string' || !/^[A-Za-z0-9._-]{8,512}$/.test(clientId) || /^PENDING/i.test(clientId))
    throw stop('public_client_id_required');
  return Object.freeze({clientId, redirectUri: SITE + '/notes', scopes: SCOPES, browserRoundTripVerified: false});
}

async function boundedLocalFile(root, path, limit) {
  const target = await realpath(join(root, path));
  const within = relative(root, target);
  if (within === '..' || within.startsWith('..' + sep) || isAbsolute(within)) throw stop('build_asset_outside_root');
  const info = await stat(target);
  if (!info.isFile() || info.size > limit) throw stop('build_asset_invalid');
  return readFile(target);
}

export function sourceManifest(value) {
  if (!value || !/^[a-f0-9]{40}$/.test(value.commit || '') || !Array.isArray(value.files) || !value.files.length || value.files.length > 10000)
    throw stop('immutable_source_manifest_required');
  const names = new Set();
  const files = value.files.map(file => {
    if (!file || typeof file.path !== 'string' || !/^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/.test(file.path) ||
      file.path.split('/').some(part => part === '.' || part === '..') || !/^[a-f0-9]{64}$/.test(file.sha256 || '') || names.has(file.path))
      throw stop('source_manifest_entry_invalid');
    names.add(file.path); return {path: file.path, sha256: file.sha256};
  });
  return {commit: value.commit, files};
}

async function prepareBuild(directory, config, manifestPath) {
  const root = await realpath(directory);
  const manifestInfo = await stat(manifestPath);
  if (!manifestInfo.isFile() || manifestInfo.size > 8 * 1024 * 1024) throw stop('source_manifest_invalid');
  const manifestBytes = await readFile(manifestPath), manifest = sourceManifest(JSON.parse(manifestBytes));
  const manifestFiles = new Map(manifest.files.map(file => [file.path, file.sha256]));
  for (const path of [...PROOF_SOURCES, 'rapier.html', 'dist/BUILD.json'])
    if (!manifestFiles.has(path)) throw stop('source_manifest_missing_required_file');
  for (const file of manifest.files)
    if (sha(await boundedLocalFile(root, file.path, 128 * 1024 * 1024)) !== file.sha256) throw stop('source_manifest_hash_mismatch');
  if (sha(await readFile(fileURLToPath(import.meta.url))) !== manifestFiles.get('tools/cloudflare-live-proof.mjs'))
    throw stop('running_harness_differs_from_manifest');
  const htmlBytes = await boundedLocalFile(root, 'rapier.html', 16 * 1024 * 1024);
  const receiptBytes = await boundedLocalFile(root, 'dist/BUILD.json', 8 * 1024 * 1024), receipt = JSON.parse(receiptBytes);
  if (receipt.profile !== 'full' || receipt.editor?.path !== 'rapier.html' ||
      receipt.editor.sha256 !== sha(htmlBytes) || receipt.editor.bytes !== htmlBytes.length) throw stop('full_build_receipt_mismatch');
  const {csp} = await import(pathToFileURL(join(root, 'security/csp.mjs')).href);
  if (typeof csp !== 'function') throw stop('canonical_csp_unavailable');
  const originalPolicy = csp('web'), registeredPolicy = registeredEditorPolicy(csp('web', config));
  const relayPolicy = storageRelayPolicy((await boundedLocalFile(root, '_headers', 2 * 1024 * 1024)).toString('utf8'));
  const html = qualificationPage(htmlBytes.toString('utf8'), originalPolicy, registeredPolicy);
  const assets = new Map([['/rapier.html', {bytes: Buffer.from(html), type: 'text/html; charset=utf-8'}]]);
  for (const entry of await readdir(join(root, 'parts'), {withFileTypes: true})) {
    const path = '/parts/' + entry.name;
    if (!PART.test(path)) continue;
    if (!entry.isFile()) throw stop('build_part_not_regular');
    assets.set(path, {bytes: await boundedLocalFile(root, path.slice(1), 32 * 1024 * 1024), type: 'text/plain; charset=utf-8'});
  }
  if (assets.size < 2) throw stop('build_parts_missing');
  assets.set(STORAGE_PAGE, {bytes: await boundedLocalFile(root, STORAGE_PAGE.slice(1), 2 * 1024 * 1024),
    type: 'text/html; charset=utf-8', headers: {'Content-Security-Policy': relayPolicy, 'X-Robots-Tag': 'noindex', 'Referrer-Policy': 'no-referrer'}});
  for (const path of PUBLIC_FILES) {
    try {
      assets.set(path, {bytes: await boundedLocalFile(root, path.slice(1), 2 * 1024 * 1024),
        type: path.endsWith('.json') ? 'application/manifest+json' : path.endsWith('.png') ? 'image/png' : 'image/x-icon'});
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  for (const path of assets.keys()) if (!manifestFiles.has(path.slice(1))) throw stop('source_manifest_missing_served_asset');
  const sources = {};
  for (const path of PROOF_SOURCES)
    sources[path] = sha(await boundedLocalFile(root, path, 2 * 1024 * 1024));
  const generated = await import(pathToFileURL(join(root, 'workspace/sync-sqlite-source.mjs')).href);
  if (sha(generated.SYNC_SQLITE_WORKER_SOURCE || '') !== sources['workspace/sync-sqlite-worker.mjs'])
    throw stop('fixed_worker_source_mismatch');
  const {receiveCloudflareSetup} = await import(pathToFileURL(join(root, 'cloudflare-setup-server.mjs')).href);
  if (typeof receiveCloudflareSetup !== 'function') throw stop('fixed_setup_relay_unavailable');
  return {assets, receiveCloudflareSetup, receipt: {
    sourceManifest: {commit: manifest.commit, sha256: sha(manifestBytes), fileCount: manifest.files.length},
    buildReceiptSha256: sha(receiptBytes),
    originalPageSha256: sha(htmlBytes), qualificationPageSha256: sha(html),
    originalPolicySha256: sha(originalPolicy), qualificationPolicySha256: sha(registeredPolicy),
    storageRelayPolicySha256: sha(relayPolicy),
    assetCount: assets.size, assetsSha256: sha(JSON.stringify([...assets].map(([path, item]) => [path, sha(item.bytes)]).sort())),
    sourceSha256: sources,
  }};
}

function requestKind(request) {
  const url = new URL(request.url()), method = request.method();
  if (url.origin === 'https://dash.cloudflare.com' && method === 'POST') {
    if (url.pathname === '/oauth2/revoke') return 'oauth-revoke';
    if (url.pathname === '/oauth2/token') {
      const type = new URLSearchParams(request.postData() || '').get('grant_type');
      return type === 'authorization_code' ? 'oauth-code' : type === 'refresh_token' ? 'oauth-refresh' : null;
    }
  }
  if (url.origin === SITE && RELAYS.has(url.pathname)) return url.pathname.endsWith('/accounts') ? 'relay-accounts' : 'relay-connect';
  if (url.protocol !== 'https:' || !/^rapier-sync\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.workers\.dev$/.test(url.hostname)) return null;
  if (url.pathname === '/health' && method === 'GET') return 'worker-health';
  if (url.pathname !== '/workspace/files') return null;
  return method === 'PUT' ? 'worker-write' : method === 'DELETE' ? 'worker-remove' : ['GET', 'HEAD'].includes(method) ? 'worker-read' : null;
}

function observeNetwork(context, row) {
  const requests = new WeakMap();
  context.on('request', request => {
    try {
      const kind = requestKind(request);
      if (kind) { requests.set(request, kind); row.network[kind].started++; row.outstanding++; }
    } catch { row.observerFailures++; }
  });
  context.on('requestfinished', async request => {
    const kind = requests.get(request); if (!kind) return;
    requests.delete(request);
    try {
      const response = await request.response(), status = response?.status();
      row.network[kind].completed++;
      if (status >= 200 && status < 300) row.network[kind].ok++;
      else row.network[kind].refused++;
    } catch { row.observerFailures++; }
    finally { row.outstanding--; }
  });
  context.on('requestfailed', request => {
    const kind = requests.get(request); if (!kind) return;
    requests.delete(request); row.outstanding--; row.network[kind].failed++;
  });
  context.on('page', page => page.on('pageerror', () => {
    try { if (new URL(page.url()).origin === SITE) row.pageErrors++; } catch {}
  }));
}

async function attachRoutes(context, build, row) {
  const assets = new Set(build.assets.keys());
  await context.route(SITE + '/**', async route => {
    const request = route.request(), choice = classifyRoute(request.url(), request.method(), assets);
    try {
      if (choice.kind === 'asset') {
        row.assetsServed++;
        const asset = build.assets.get(choice.path);
        return await route.fulfill({status: 200, contentType: asset.type,
          headers: {'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...asset.headers},
          body: request.method() === 'HEAD' ? Buffer.alloc(0) : asset.bytes});
      }
      if (choice.kind === 'relay') {
        const bytes = request.postDataBuffer();
        if (bytes && bytes.length > 1024) { row.deniedRoutes++; return await route.abort('blockedbyclient'); }
        const incoming = new Request(request.url(), {method: request.method(), headers: await request.allHeaders(),
          ...(bytes ? {body: bytes} : {})});
        const response = await build.receiveCloudflareSetup(incoming, {__cloudflareFetch: globalThis.fetch});
        if (!response) throw stop('fixed_relay_route_missing');
        return await route.fulfill({status: response.status, headers: Object.fromEntries(response.headers), body: Buffer.from(await response.arrayBuffer())});
      }
      row.deniedRoutes++; await route.abort('blockedbyclient');
    } catch { row.routeFailures++; try { await route.abort('failed'); } catch {} }
  });
}

async function snapshot(page) {
  try {
    return await page.evaluate(() => {
      if (location.origin !== 'https://rapier.website') return {onSite: false};
      const proof = globalThis.__rapierCloudflareLiveProof;
      const visible = element => !!element && !!element.getClientRects().length;
      const connect = document.querySelector('[data-sync-key="plain-connect"]');
      const account = document.querySelector('#notes-sync-overlay select');
      const folder = [...document.querySelectorAll('#notes-sync-overlay label')]
        .some(label => visible(label) && label.querySelector('input') && label.querySelector('.export-choice__label')?.textContent === 'folder name');
      return {onSite: true, ...(proof ? proof.snapshot() : {apiReady: false}),
        uiBusy: globalThis.__rapierNotesWitness?.().syncUi?.status()?.busy === true,
        connectControl: visible(connect), accountControl: visible(account), folderControl: folder};
    });
  } catch { return {onSite: false}; }
}

function safeView(row) {
  const latest = row.latest || {};
  return {label: row.label, network: row.network, assetsServed: row.assetsServed, deniedRoutes: row.deniedRoutes,
    routeFailures: row.routeFailures, observerFailures: row.observerFailures, pageErrors: row.pageErrors,
    apiObserved: row.apiObserved, codeSessionUsable: row.codeSessionUsable, refreshedSessionUsable: row.refreshedSessionUsable,
    authorized: latest.authorized === true, busy: latest.busy === true, revocationPending: latest.revocationPending === true,
    connected: latest.hasConnection === true, onSite: latest.onSite === true,
    initialBindingSha256: row.originalBinding ? sha(JSON.stringify(row.originalBinding)) : null,
    fixtureNoteIdentitySha256: row.noteIdentity || null,
    journey: {connectControlObserved: row.connectControlObserved, folderControlObserved: row.folderControlObserved,
      multipleAccountControlObserved: row.accountControlObserved}};
}

function proofReceipt(build, config, fixture, browserVersion, rows, state) {
  const liveJourneyPassed = !state.failure && CHECKS.every(name => state.checks.has(name));
  const refreshObserved = rows.some(row => row.refreshedSessionUsable);
  return {kind: 'cloudflare-live-browser-proof', recordedAt: new Date().toISOString(), mode: 'real-network',
    liveJourneyPassed, refreshObserved, productionQualified: false,
    result: liveJourneyPassed ? 'LIVE_JOURNEY_PASS' : 'INCOMPLETE', failure: state.failure,
    node: process.version, browserVersion,
    registration: {clientIdSha256: sha(config.clientId), redirectUri: config.redirectUri, scopes: config.scopes,
      browserRoundTripVerified: false}, build: build.receipt, contexts: rows.map(safeView),
    fixtures: {runId: fixture.runId, noteName: fixture.note,
      notes: Object.fromEntries(Object.entries(fixture.texts).map(([phase, text]) => [phase, {sha256: sha(text), bytes: Buffer.byteLength(text)}])),
      pictures: Object.fromEntries(Object.entries(fixture.pictures).map(([key, value]) => [key,
        {name: value.name, sha256: sha(Buffer.from(value.base64, 'base64')), bytes: Buffer.from(value.base64, 'base64').length}]))},
    checks: CHECKS.map(name => ({name, result: state.checks.has(name) ? 'PASS' : 'NOT_PROVEN'})),
    remaining: [...(!refreshObserved ? ['Natural OAuth refresh was not observed; the complete live qualification remains open.'] : []),
      'HTTP revoke completion and drained local custody do not prove provider propagation after the Worker authorization-cache lifetime.',
      'Two Chromium contexts do not replace independent phone-browser and signed Android-pair proof.',
      'The known disposable note and pictures remain in the owner account. Local retention is checked before the isolated browser contexts close; this script deletes no remote notes or resources.',
      'No production qualification or configuration switch is supplied by this receipt.'],
  };
}

async function live(options) {
  if (process.versions.node !== '22.23.4') throw stop('node_22_23_4_required');
  if (process.env.DEBUG || process.env.PWDEBUG || process.env.NODE_DEBUG) throw stop('debug_logging_must_be_off');
  const config = publicConfig(options['client-id']);
  const fixture = fixtureFacts();
  for (const key of ['build-root', 'source-manifest', 'playwright', 'chrome', 'out'])
    if (!options[key] || !isAbsolute(options[key])) throw stop('absolute_paths_required');
  const build = await prepareBuild(options['build-root'], config, options['source-manifest']);
  const {chromium} = createRequire(import.meta.url)(options.playwright);
  if (typeof chromium?.launch !== 'function') throw stop('playwright_chromium_required');
  const lock = await acquireWitnessLock();
  let browser, terminal, polling = null, closing = false;
  const rows = [], contexts = [], pages = [];
  const state = {checks: new Set(['canonical_registration_csp', 'canonical_storage_relay_csp']), failure: null, aborted: false, disconnected: false, retryCleanup: false};
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  const require = (condition, code) => { if (!condition) throw stop(code); };
  const poll = () => polling ||= (async () => {
      const values = await Promise.all(pages.map(snapshot));
      values.forEach((value, i) => {
        const row = rows[i]; row.latest = value;
        row.apiObserved ||= value.apiReady === true && value.assignments === 1 && value.gateCalls > 0 && value.sessionCalls > 0;
        row.codeSessionUsable ||= value.authorized === true && row.network['oauth-code'].ok > 0;
        row.refreshedSessionUsable ||= value.authorized === true && row.network['oauth-refresh'].ok > 0;
        const settled = value.authorized && !value.busy && !value.uiBusy;
        row.connectControlObserved ||= settled && value.connectControl === true;
        row.folderControlObserved ||= settled && value.folderControl === true;
        row.accountControlObserved ||= settled && value.accountControl === true;
      });
  })().finally(() => { polling = null; });
  const saveReceipt = async () => writeFile(options.out,
    JSON.stringify(proofReceipt(build, config, fixture, browser?.version() || 'unavailable', rows, state), null, 2) + '\n', {mode: 0o600});
  const mark = async name => { state.checks.add(name); await saveReceipt(); process.stdout.write('PASS ' + name + '\n'); };
  const wait = async (code, predicate, milliseconds = 120000, allowAbort = true) => {
    const end = Date.now() + milliseconds;
    while (Date.now() < end) {
      if (state.disconnected) throw stop('browser_disconnected');
      if (allowAbort && state.aborted) throw stop('operator_aborted');
      await poll();
      if (await predicate()) return;
      await pause(500);
    }
    throw stop(code);
  };
  const idle = (i, allowAbort = true) => wait('session_did_not_settle', () => rows[i].latest?.onSite && rows[i].latest.hasSession &&
    !rows[i].latest.busy && !rows[i].latest.uiBusy && !rows[i].outstanding, 120000, allowAbort);
  const call = async (i, operation, phase) => {
    try {
      return await pages[i].evaluate(async ({operation, phase}) => {
        const proof = globalThis.__rapierCloudflareLiveProof;
        if (!proof) return {ok: false, code: 'fixture_api_unavailable'};
        if (operation === 'read') return proof.fixtureState();
        if (operation === 'create') return proof.createFixture();
        if (operation === 'edit') return proof.editFixture(phase);
        if (operation === 'sync') return proof.sync();
        if (operation === 'revoke') return proof.signOut();
        return {ok: false, code: 'fixture_operation_invalid'};
      }, {operation, phase});
    } catch { throw stop('browser_operation_did_not_complete'); }
  };
  const readKnown = async (i, phase) => {
    const answer = await call(i, 'read'); require(answer?.ok, 'fixture_read_failed');
    const value = answer.value;
    require(value.noteSha256 === sha(fixture.texts[phase]) && value.noteBytes === Buffer.byteLength(fixture.texts[phase]), 'fixture_note_bytes_differ');
    require(/^[a-f0-9]{64}$/.test(value.noteIdSha256 || ''), 'fixture_note_identity_missing');
    if (rows[i].noteIdentity) require(value.noteIdSha256 === rows[i].noteIdentity, 'fixture_local_note_identity_changed');
    else rows[i].noteIdentity = value.noteIdSha256;
    for (const key of phase === 'initial' ? ['A'] : ['A', 'B']) {
      const bytes = Buffer.from(fixture.pictures[key].base64, 'base64');
      require(value.pictures[key].sha256 === sha(bytes) && value.pictures[key].bytes === bytes.length && value.pictures[key].decoded,
        'fixture_picture_bytes_or_decode_differ');
    }
    return value;
  };
  const synchronize = async i => {
    for (let attempt = 0; attempt < 3; attempt++) {
      await idle(i);
      const answer = await call(i, 'sync');
      if (answer.code === 'busy') continue;
      require(answer.ok, 'real_sync_did_not_complete');
      require(answer.value.conflicts === 0 && answer.value.held === 0, 'real_sync_held_or_conflicted');
      await idle(i); return;
    }
    throw stop('real_sync_remained_busy');
  };
  const binding = i => ({destination: rows[i].latest.destination, connectionId: rows[i].latest.connectionId});
  const sameBinding = i => JSON.stringify(binding(i)) === JSON.stringify(rows[i].originalBinding);
  const signIn = async (i, reauthentication = false) => {
    const page = pages[i], row = rows[i], before = row.network['oauth-code'].ok;
    await page.bringToFront();
    await wait('notes_ui_unavailable', async () => page.evaluate(() =>
      typeof globalThis.__rapierNotesWitness?.().syncUi?.open === 'function'), 60000);
    await page.evaluate(() => globalThis.__rapierNotesWitness().syncUi.open());
    row.signInStarted = true;
    await page.locator('[data-sync-key="cloudflare"]').click({timeout: 30000, noWaitAfter: true});
    process.stdout.write('OWNER ' + row.label + (reauthentication ? ' REAUTH' : '') + ': complete Cloudflare login/consent in the browser; choose the same single intended account. The proof continues automatically.\n');
    await wait('automatic_connection_not_completed', () => {
      const value = row.latest;
      if (value?.authorized && !value.busy && !value.uiBusy && !value.hasConnection && (value.connectControl || value.folderControl || value.accountControl))
        throw stop(value.accountControl ? 'multiple_accounts_require_owner_choice' : 'additional_connect_form_observed');
      return value?.authorized && value.hasConnection && !value.busy && !value.uiBusy && !row.outstanding &&
        row.network['oauth-code'].ok > before && /^[a-f0-9]{64}$/.test(value.destination || '') && typeof value.connectionId === 'string';
    }, 9 * 60 * 1000);
    require(row.apiObserved && !row.connectControlObserved && !row.folderControlObserved, 'registration_wrapper_or_single_consent_unproven');
    if (reauthentication) require(sameBinding(i), 'reauthentication_changed_saved_binding');
    else row.originalBinding = binding(i);
  };
  const revoke = async (i, allowAbort = true) => {
    await idle(i, allowAbort);
    const before = rows[i].network['oauth-revoke'].ok;
    const answer = await call(i, 'revoke'); require(answer.ok, 'real_revoke_not_confirmed');
    await wait('revocation_custody_not_drained', () => {
      const value = rows[i].latest;
      return value?.onSite && value.hasSession && !value.authorized && !value.busy && !value.revocationPending &&
        !value.signingIn && !rows[i].outstanding;
    }, 120000, allowAbort);
    require(rows[i].network['oauth-revoke'].ok > before, 'direct_revoke_completion_not_observed');
    require(sameBinding(i), 'revocation_changed_saved_binding');
  };
  const clean = () => rows.every(row => {
    const value = row.latest || {}, neverStarted = !row.signInStarted && !row.network['oauth-code'].started;
    return (neverStarted || value.onSite && value.apiReady && value.hasSession) && !value.authorized &&
      !value.busy && !value.revocationPending && !value.signingIn && !row.outstanding;
  });
  const cleanup = async () => {
    for (const context of contexts) await context.setOffline(false).catch(() => {});
    await poll();
    for (let i = 0; i < rows.length; i++) {
      const value = rows[i].latest;
      if (value?.onSite && value.hasSession && (value.authorized || value.revocationPending || value.signingIn)) {
        try { await call(i, 'revoke'); } catch {}
      }
    }
    try { await wait('cleanup_not_complete', clean, 30000, false); } catch {}
    return clean();
  };
  const interrupted = () => { state.aborted = true; state.retryCleanup = true; };
  try {
    await saveReceipt();
    browser = await chromium.launch({executablePath: options.chrome, headless: false, chromiumSandbox: true,
      args: [], ignoreDefaultArgs: ['--enable-unsafe-swiftshader', '--unsafely-disable-devtools-self-xss-warnings', '--disable-dev-shm-usage']});
    for (const label of ['A', 'B']) {
      const context = await browser.newContext({serviceWorkers: 'block', acceptDownloads: false, ignoreHTTPSErrors: false,
        bypassCSP: false, viewport: {width: 1280, height: 900}});
      contexts.push(context);
      const row = {label, network: buckets(), assetsServed: 0, deniedRoutes: 0, routeFailures: 0, observerFailures: 0,
        pageErrors: 0, outstanding: 0, latest: null, apiObserved: false, codeSessionUsable: false,
        refreshedSessionUsable: false, connectControlObserved: false, folderControlObserved: false, accountControlObserved: false,
        signInStarted: false, originalBinding: null, noteIdentity: null};
      rows.push(row); observeNetwork(context, row);
      await context.addInitScript(installPublicRegistration, {config, fixture});
      await attachRoutes(context, build, row);
      const page = await context.newPage(); pages.push(page);
      await page.goto(START, {waitUntil: 'domcontentloaded', timeout: 60000});
    }
    await poll();
    process.stdout.write('READY: two fresh isolated profiles. This explicit live run creates one known disposable note and two pictures in the intended account.\n');
    process.stdout.write('OAuth, token, revoke and own-Worker calls are real. Only Cloudflare login/consent is manual; no extra Connect press is permitted.\n');
    process.stdout.write('Commands: status; abort; retry-cleanup. Never enter passwords, codes or tokens here.\n');
    terminal = createInterface({input: process.stdin, output: process.stdout, terminal: false});
    terminal.on('line', line => {
      const command = line.trim();
      if (command === 'status') void poll().then(() => process.stdout.write(JSON.stringify({contexts: rows.map(safeView), checksPassed: state.checks.size}) + '\n'))
        .catch(() => process.stdout.write('HOLD status unavailable.\n'));
      else if (command === 'abort') interrupted();
      else if (command === 'retry-cleanup') state.retryCleanup = true;
      else process.stdout.write('Commands: status; abort; retry-cleanup.\n');
    });
    terminal.on('close', () => { if (!closing) interrupted(); });
    process.on('SIGINT', interrupted); process.on('SIGTERM', interrupted);
    lock.signal.addEventListener('abort', interrupted, {once: true});
    browser.on('disconnected', () => { if (!closing) { state.disconnected = true; state.failure ||= 'browser_disconnected'; } });
    await signIn(0); await mark('automatic_connect_A');
    let answer = await call(0, 'create'); require(answer.ok, 'notes_fixture_creation_failed');
    await readKnown(0, 'initial'); await mark('fixture_created_through_notes');
    await synchronize(0);
    await signIn(1); await mark('automatic_connect_B');
    require(rows.every(row => row.apiObserved), 'public_config_wrapper_missing'); await mark('two_public_config_wrappers');
    require(rows[0].originalBinding.destination === rows[1].originalBinding.destination, 'profiles_named_different_storage');
    await mark('same_persistent_destination');
    await synchronize(1); await readKnown(1, 'initial'); await mark('note_and_picture_A_to_B');
    await idle(1); answer = await call(1, 'edit', 'from-b'); require(answer.ok, 'notes_reverse_edit_failed');
    await readKnown(1, 'from-b'); await synchronize(1); await synchronize(0);
    await readKnown(0, 'from-b'); await mark('note_and_second_picture_B_to_A');
    await revoke(0); await readKnown(0, 'from-b'); await mark('A_real_revoke_and_retained_bytes');
    const beforeOffline = KINDS.map(kind => rows[0].network[kind].started);
    await contexts[0].setOffline(true);
    answer = await call(0, 'edit', 'offline-a'); require(answer.ok, 'offline_notes_edit_failed');
    await readKnown(0, 'offline-a');
    answer = await call(0, 'sync'); require(!answer.ok && ['auth', 'revoke', 'cancelled'].includes(answer.code), 'signed_out_sync_not_refused');
    require(KINDS.every((kind, n) => rows[0].network[kind].started === beforeOffline[n]), 'signed_out_network_attempt_observed');
    await synchronize(1); await readKnown(1, 'from-b'); await mark('offline_edit_retained_and_not_sent');
    await contexts[0].setOffline(false);
    await signIn(0, true); await mark('A_reauthentication_same_binding');
    await readKnown(0, 'offline-a'); await synchronize(0); await synchronize(1); await readKnown(1, 'offline-a');
    await mark('offline_edit_A_to_B');
    await revoke(0); await revoke(1); await mark('final_real_revoke_both_profiles');
    await readKnown(0, 'offline-a'); await readKnown(1, 'offline-a'); await mark('final_retained_bytes_both_profiles');
    await poll(); require(clean(), 'final_credential_custody_not_drained');
    require(rows.every(row => !row.routeFailures && !row.observerFailures && !row.deniedRoutes && !row.pageErrors), 'browser_or_route_failure_observed');
    await mark('credential_custody_drained');
  } catch (error) {
    state.failure ||= /^[a-z0-9_]+$/.test(error?.proofCode || '') ? error.proofCode : 'live_step_failed';
    process.stdout.write('INCOMPLETE ' + state.failure + '; attempting actual session cleanup. No failed mutation is replayed.\n');
  } finally {
    if (browser && !state.disconnected && !await cleanup()) {
      state.failure ||= 'cleanup_not_complete';
      try { await saveReceipt(); } catch { process.stderr.write('HOLD receipt could not be saved.\n'); }
      process.stdout.write('HOLD cleanup: return both pages to Rapier after completing or cancelling Cloudflare login, open Sync if necessary, then enter retry-cleanup. The real session must revoke held credentials before this browser closes.\n');
      while (!state.disconnected && !clean()) {
        await pause(1000); await poll();
        if (state.retryCleanup) { state.retryCleanup = false; await cleanup(); }
      }
    }
    if (state.disconnected) state.failure ||= 'browser_disconnected';
    let recorded = true;
    try { await saveReceipt(); }
    catch { state.failure ||= 'receipt_save_failed'; recorded = false; process.stderr.write('BLOCKED receipt could not be saved.\n'); }
    const passed = !state.failure && CHECKS.every(name => state.checks.has(name));
    if (recorded) process.stdout.write(passed ? 'SAVED LIVE_JOURNEY_PASS. Natural refresh is recorded separately; productionQualified remains false.\n'
      : 'SAVED INCOMPLETE receipt. No production qualification was claimed.\n');
    closing = true; terminal?.close();
    process.off('SIGINT', interrupted); process.off('SIGTERM', interrupted);
    for (const context of contexts) await context.close().catch(() => {});
    await browser?.close().catch(() => {});
    await lock.release();
    if (!passed) process.exitCode = 1;
  }
}

export async function selfTest() {
  const assets = new Set(['/parts/rapier-notes-0123456789abcdef.txt', '/manifest.json', '/plain-storage.html']);
  assert.deepEqual(classifyRoute(SITE + '/notes?code=fixture-code&state=fixture-state', 'GET', assets), {kind: 'asset', path: '/rapier.html'});
  assert.deepEqual(classifyRoute(SITE + '/api/sync/cloudflare/accounts', 'GET', assets), {kind: 'relay', operation: 'accounts'});
  assert.deepEqual(classifyRoute(SITE + '/api/sync/cloudflare/connect', 'POST', assets), {kind: 'relay', operation: 'connect'});
  assert.equal(classifyRoute(SITE + '/parts/rapier-notes-0123456789abcdef.txt', 'GET', assets).kind, 'asset');
  assert.deepEqual(classifyRoute(SITE + '/plain-storage.html#https%3A%2F%2Frapier-sync.fixture.workers.dev', 'GET', assets),
    {kind: 'asset', path: '/plain-storage.html'});
  assert.deepEqual(classifyRoute(SITE + '/plain-storage.html', 'HEAD', assets), {kind: 'asset', path: '/plain-storage.html'});
  assert.equal(classifyRoute(SITE + '/plain-storage.html', 'GET', new Set()).kind, 'deny');
  for (const [url, method] of [[SITE + '/api/sync/cloudflare/connect?url=https://example.invalid', 'POST'],
    [SITE + '/api/sync/cloudflare/accounts', 'POST'], [SITE + '/api/sync/cloudflare/arbitrary', 'GET'],
    [SITE + '/api/sync/cloudflare/connect', 'PUT'], [SITE + '/notes', 'POST'], [SITE + '/notes%2fother', 'GET'],
    [SITE + '/parts/rapier-notes-ffffffffffffffff.txt', 'GET'], [SITE + '/notes/sync-config.mjs', 'GET'],
    [SITE + '/plain-storage.html', 'POST'], [SITE + '/plain-storage.html?url=https://foreign.invalid', 'GET']])
    assert.equal(classifyRoute(url, method, assets).kind, 'deny');
  for (const url of ['https://dash.cloudflare.com/oauth2/auth?client_id=fixture', 'https://dash.cloudflare.com/oauth2/token',
    'https://rapier-sync.fixture.workers.dev/workspace/files?path=Notes/fixture.md', 'https://api.cloudflare.com/client/v4/accounts'])
    assert.equal(classifyRoute(url, 'POST', assets).kind, 'network');
  const html = '<meta http-equiv="Content-Security-Policy" content="default-src &#39;none&#39;">';
  assert.match(qualificationPage(html, 'default-src &#39;none&#39;', 'default-src &#39;none&#39;; connect-src fixture'), /connect-src fixture/);
  assert.throws(() => qualificationPage(html, 'other policy', 'fixture'), /build_csp_mismatch/);
  assert.throws(() => qualificationPage(html + html, 'default-src &#39;none&#39;', 'fixture'), /build_csp_mismatch/);
  const fixedPolicy = "default-src 'none'; connect-src 'self' https://dash.cloudflare.com https://api.cloudflare.com https://mcp.rapier.website wss://mcp.rapier.website";
  assert.equal(registeredEditorPolicy(fixedPolicy), fixedPolicy);
  for (const forbidden of ['https://*.workers.dev', 'https://rapier-sync.fixture.workers.dev', 'https://workers.dev',
    'https:', '*', 'https://*.example.invalid', 'http://api.cloudflare.com', 'blob:'])
    assert.throws(() => registeredEditorPolicy(fixedPolicy + ' ' + forbidden), /registered_csp_not_fixed/);
  assert.throws(() => registeredEditorPolicy(fixedPolicy.replace('https://dash.cloudflare.com', '')), /registered_csp_missing_cloudflare/);
  assert.throws(() => registeredEditorPolicy(fixedPolicy + '; connect-src https:'), /registered_csp_not_fixed/);
  const relayPolicy = "default-src 'none'; script-src 'unsafe-inline'; connect-src https:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'";
  const relayHeaders = '/plain-storage.html\n  ! Content-Security-Policy\n  Content-Security-Policy: ' + relayPolicy + '\n  X-Robots-Tag: noindex\n';
  assert.equal(storageRelayPolicy(relayHeaders), relayPolicy);
  assert.equal(storageRelayPolicy(await readFile(new URL('../_headers', import.meta.url), 'utf8')), relayPolicy);
  for (const changed of [relayHeaders.replace('  ! Content-Security-Policy\n', ''), relayHeaders + relayHeaders,
    relayHeaders.replace("frame-ancestors 'self'", 'frame-ancestors *'), relayHeaders.replace('connect-src https:', 'connect-src *'),
    relayHeaders.replace("default-src 'none'", 'default-src https:'), relayHeaders.replace('/plain-storage.html', '/another.html')])
    assert.throws(() => storageRelayPolicy(changed), /storage_relay_csp_mismatch/);
  const relayBytes = await readFile(new URL('../plain-storage.html', import.meta.url));
  let routeHandler, fulfilled;
  const routeCounts = {assetsServed: 0, deniedRoutes: 0, routeFailures: 0};
  await attachRoutes({async route(pattern, handler) { assert.equal(pattern, SITE + '/**'); routeHandler = handler; }},
    {assets: new Map([[STORAGE_PAGE, {bytes: relayBytes, type: 'text/html; charset=utf-8', headers: {'Content-Security-Policy': relayPolicy}}]])}, routeCounts);
  await routeHandler({request: () => ({url: () => SITE + STORAGE_PAGE, method: () => 'GET'}),
    fulfill: async value => { fulfilled = value; }, abort: async () => { throw new Error('fixture asset refused'); }});
  assert.equal(fulfilled.headers['Content-Security-Policy'], relayPolicy); assert.deepEqual(fulfilled.body, relayBytes);
  assert.deepEqual(routeCounts, {assetsServed: 1, deniedRoutes: 0, routeFailures: 0});
  const manifest = {commit: 'a'.repeat(40), files: [{path: 'notes/sync-ui.js', sha256: 'b'.repeat(64)}]};
  assert.equal(sourceManifest(manifest).commit, manifest.commit);
  assert.throws(() => sourceManifest({...manifest, commit: 'a'.repeat(7)}), /immutable_source_manifest_required/);
  for (const path of ['../escape', '/absolute', 'notes/../escape', 'notes\\escape', 'https://example.invalid/source'])
    assert.throws(() => sourceManifest({...manifest, files: [{path, sha256: 'b'.repeat(64)}]}), /source_manifest_entry_invalid/);
  assert.throws(() => sourceManifest({...manifest, files: [...manifest.files, ...manifest.files]}), /source_manifest_entry_invalid/);
  const config = publicConfig('fixture-public-client'), fixture = fixtureFacts('0123456789abcdef01234567');
  const files = new Map(), notes = {}, calls = [], secret = 'self-test-credential-never-exported';
  let authorized = true;
  const folder = {
    read: async () => ({index: {notes}}),
    store: {read: async path => files.get(path) ?? null},
    createAttachment: async (name, bytes, options) => {
      assert.equal(options.exact, true); calls.push('attachment'); files.set('attachments/' + name, new Uint8Array(bytes)); return {name};
    },
    create: async (text, file) => {
      calls.push('create'); files.set(file, new TextEncoder().encode(text)); notes[file] = {id: 'fixture-local-note-identity'}; return {file};
    },
    save: async value => {
      assert.equal(value.id, notes[value.file].id); assert.equal(value.expectedDigest, sha(files.get(value.file)));
      calls.push('save'); files.set(value.file, new TextEncoder().encode(value.text));
    },
  };
  const session = {credential: secret,
    status: () => ({authorized, busy: false, hasConnection: true, credential: secret,
      connection: {destination: '1'.repeat(64), connectionId: 'fixture-local-connection'}}),
    plainSyncNow: async () => {
      if (!authorized) throw Object.assign(new Error(secret), {code: 'auth'});
      calls.push('sync'); return {conflicts: 0, held: []};
    },
    signOut: async () => { calls.push('revoke'); authorized = false; return {credential: secret}; },
  };
  const TestImage = class { naturalWidth = 2; naturalHeight = 2; async decode() {} };
  const context = vm.createContext({location: {origin: SITE}, init: {config, fixture}, saved: [], gateSaved: [],
    crypto: webcrypto, TextEncoder, Uint8Array, Blob, URL, atob, Image: TestImage, fixtureFolder: folder, fixtureSession: session});
  vm.runInContext('(' + installPublicRegistration.toString() + ')(init)', context);
  vm.runInContext(`
    globalThis.RapierNotesSyncSession = Object.freeze({
      syncAvailability(environment, facts) { gateSaved.push({environment, facts}); return {ready: false}; },
      createProviderSession(options) { saved.push(options); return fixtureSession; },
      unrelated: 41
    });
    const environment = {url: 'https://rapier.website/notes#sync-verify'};
    globalThis.RapierNotesSyncSession.syncAvailability(environment);
    const fn = () => {}, storageFetch = () => {}, folder = fixtureFolder, options = {folder, fetch: fn, storageFetch, provider: 'cloudflare'};
    const session = globalThis.RapierNotesSyncSession.createProviderSession(options);
    if (saved[0].fetch !== fn || saved[0].storageFetch !== storageFetch || saved[0].folder !== folder || saved[0].config.browserRoundTripVerified !== false || Object.hasOwn(options, 'config')) throw Error('wrapper_changed_authority');
    const other = {provider: 'dropbox', fetch: fn}; globalThis.RapierNotesSyncSession.createProviderSession(other);
    if (saved[1] !== other || globalThis.RapierNotesSyncSession.unrelated !== 41) throw Error('wrapper_changed_other_provider');
  `, context);
  assert.equal(context.saved[0].config.clientId, config.clientId);
  assert.equal(context.gateSaved[0].facts.clientId, config.clientId);
  const observed = vm.runInContext('globalThis.__rapierCloudflareLiveProof.snapshot()', context);
  assert.equal(observed.assignments, 1); assert.equal(observed.gateCalls, 1); assert.equal(observed.sessionCalls, 1);
  assert.equal(observed.authorized, true);
  const proof = vm.runInContext('globalThis.__rapierCloudflareLiveProof', context);
  assert.equal((await proof.createFixture()).ok, true);
  assert.deepEqual(calls, ['attachment', 'create']);
  const duplicate = await proof.createFixture(); assert.equal(duplicate.code, 'fixture_name_collision');
  assert.deepEqual(calls, ['attachment', 'create']);
  assert.equal((await proof.editFixture('../../unknown')).code, 'fixture_phase_invalid');
  assert.equal((await proof.editFixture('from-b')).ok, true);
  assert.deepEqual(calls, ['attachment', 'create', 'attachment', 'save']);
  assert.equal((await proof.sync()).ok, true);
  assert.equal((await proof.signOut()).ok, true);
  assert.equal(proof.snapshot().authorized, false);
  assert.equal((await proof.editFixture('offline-a')).ok, true);
  assert.equal((await proof.sync()).code, 'auth');
  const kept = await proof.fixtureState(); assert.equal(kept.value.noteSha256, sha(fixture.texts['offline-a']));
  assert.equal(JSON.stringify([proof.snapshot(), kept]).includes(secret), false);
  assert.deepEqual(Object.keys(proof).sort(), ['createFixture', 'editFixture', 'fixtureState', 'signOut', 'snapshot', 'sync']);
  assert.deepEqual(calls, ['attachment', 'create', 'attachment', 'save', 'sync', 'revoke', 'save']);
  const row = {label: 'fixture-only', latest: {}, network: buckets()};
  const complete = proofReceipt({receipt: {}}, config, fixture, 'fixture-only', [row], {failure: null, checks: new Set(CHECKS)});
  assert.equal(complete.liveJourneyPassed, true); assert.equal(complete.refreshObserved, false); assert.equal(complete.productionQualified, false);
  const incomplete = proofReceipt({receipt: {}}, config, fixture, 'fixture-only', [row], {failure: null, checks: new Set(CHECKS.slice(0, -1))});
  assert.equal(incomplete.liveJourneyPassed, false);
  assert.throws(() => vm.runInContext('globalThis.RapierNotesSyncSession = {}', context), /live_proof_api_contract/);
  process.stdout.write('PASS self-test: exact routes and storage-page asset, immutable source manifest, fixed-host editor CSP, actual storage-relay header policy, public-config-only wrapper, fixed Notes operations, no credential output, complete-only journey receipt. No browser or account request ran.\n');
}

function argumentsOf(argv) {
  const options = {}, flags = new Set(['live', 'self-test', 'help']), values = new Set(['client-id', 'build-root', 'source-manifest', 'playwright', 'chrome', 'out']);
  for (let i = 0; i < argv.length; i++) {
    const name = /^--([a-z-]+)$/.exec(argv[i])?.[1];
    if (!name || Object.hasOwn(options, name)) throw stop('invalid_arguments');
    if (flags.has(name)) options[name] = true;
    else if (values.has(name) && argv[i + 1] && !argv[i + 1].startsWith('--')) options[name] = argv[++i];
    else throw stop('invalid_arguments');
  }
  return options;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const options = argumentsOf(process.argv.slice(2));
    if (options['self-test']) {
      if (Object.keys(options).length !== 1) throw stop('self_test_accepts_no_live_options');
      await selfTest();
    } else if (options.help || !options.live) {
      process.stdout.write('Use --self-test, or --live --client-id PUBLIC_ID --build-root ABSOLUTE_REPO --source-manifest ABSOLUTE_MANIFEST --playwright ABSOLUTE_MODULE --chrome ABSOLUTE_CHROME --out ABSOLUTE_RECEIPT.\n');
    } else await live(options);
  } catch (error) {
    const code = /^[a-z0-9_]+$/.test(error?.proofCode || '') ? error.proofCode : 'proof_precondition_or_runtime_failure';
    process.stderr.write('BLOCKED ' + code + '. No exception detail, request, credential or note was logged.\n');
    process.exitCode = 1;
  }
}

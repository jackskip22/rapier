// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {createHash, randomBytes, timingSafeEqual, webcrypto} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import vm from 'node:vm';

import {declarations} from './check-satellite-support.mjs';
import {createDoubles} from './live/doubles.mjs';
import {fixture as makeFixture, PROVIDERS, publicFixtures, refused, requireProof, SAVE_STEPS, sha, SITE, STEPS} from './live/fixtures.mjs';
import {installFixture} from './live/page.mjs';
import {runSaveCases} from './live/save-cases.mjs';
import {installSaveProbe} from './live/save-probe.mjs';
import {queuedRevocationRefused} from './live/common.mjs';
import {publicScope, requestMatchesScope} from './live/transport-scope.mjs';
import {otherWorld} from './witnesses/_other-storage-fakes.mjs';
import * as Api from '../notes/sync-api.mjs';
import {listProviders} from '../notes/cloud-providers.mjs';
import {providerAvailability} from '../notes/sync-provider-session.mjs';
import {createFolder} from '../notes/folder.mjs';
import * as History from '../notes/history.mjs';
import * as Integrity from '../notes/integrity.mjs';
import * as Model from '../notes/model.mjs';
import {signV4, EMPTY_SHA256} from '../notes/s3-wire.mjs';
import * as Trash from '../notes/trash.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const repoRoot = resolve(__dirname, '..');

export const TAIL_STEPS = Object.freeze(STEPS.slice(STEPS.indexOf('rename_exact_in_both_profiles') + 1));

function installWorkerStreamPolyfills() {
  if (!globalThis.FixedLengthStream) {
    globalThis.FixedLengthStream = class FixedLengthStream extends TransformStream {
      constructor(expected) {
        let seen = 0;
        super({
          transform(chunk, controller) {
            seen += chunk.byteLength;
            if (seen > expected) controller.error(new TypeError('FixedLengthStream exceeded expected byte length'));
            else controller.enqueue(chunk);
          },
          flush(controller) {
            if (seen !== expected) controller.error(new TypeError('FixedLengthStream truncated before expected byte length'));
          },
        });
      }
    };
  }
  if (!ReadableStream.prototype.__byobPatched) {
    const origGetReader = ReadableStream.prototype.getReader;
    ReadableStream.prototype.getReader = function getReader(options) {
      if (options?.mode === 'byob') {
        const base = origGetReader.call(this);
        let stash = new Uint8Array(0);
        return {
          async readAtLeast(minBytes, view) {
            const limit = view.byteLength;
            const acc = new Uint8Array(limit);
            let offset = 0;
            if (stash.byteLength) {
              const take = Math.min(stash.byteLength, limit);
              acc.set(stash.subarray(0, take), 0);
              offset += take;
              stash = stash.subarray(take);
            }
            while (offset < minBytes) {
              const {done, value} = await base.read();
              if (value?.byteLength) {
                const room = limit - offset;
                const take = Math.min(value.byteLength, room);
                acc.set(value.subarray(0, take), offset);
                offset += take;
                if (value.byteLength > take) stash = value.subarray(take);
              }
              if (done) return {done: true, value: offset ? acc.subarray(0, offset) : undefined};
            }
            return {done: false, value: acc.subarray(0, offset)};
          },
          cancel: reason => base.cancel(reason),
          releaseLock: () => base.releaseLock(),
        };
      }
      return origGetReader.call(this, options);
    };
    ReadableStream.prototype.__byobPatched = true;
  }
}

function createSqliteStorage(dbPath) {
  const db = new DatabaseSync(dbPath);
  let depth = 0;
  const convertRow = row => {
    if (!row) return row;
    const out = {};
    for (const [k, v] of Object.entries(row)) {
      out[k] = v instanceof Uint8Array ? v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength) : v;
    }
    return out;
  };
  const sql = {
    get databaseSize() {
      const count = db.prepare('PRAGMA page_count').get()?.page_count || 0;
      const size = db.prepare('PRAGMA page_size').get()?.page_size || 4096;
      return Number(count) * Number(size);
    },
    exec(query, ...params) {
      const trimmed = query.trim();
      const normalized = params.map(p => p instanceof ArrayBuffer ? new Uint8Array(p) : p);
      if (normalized.length === 0 && trimmed.includes(';') && trimmed.indexOf(';') < trimmed.length - 1) {
        db.exec(query);
        return {toArray: () => [], one: () => { throw new Error('Expected one row'); }};
      }
      const stmt = db.prepare(query);
      const isReader = /^\s*(SELECT|PRAGMA)\b/i.test(trimmed) || /\bRETURNING\b/i.test(trimmed);
      const rows = isReader ? stmt.all(...normalized).map(convertRow) : (stmt.run(...normalized), []);
      return {
        toArray: () => rows,
        one() {
          if (rows.length !== 1) throw new Error('Expected exactly one SQL row, got ' + rows.length);
          return rows[0];
        },
      };
    },
  };
  return {
    db,
    sql,
    transactionSync(fn) {
      const sp = 'sp_' + (++depth);
      db.exec('SAVEPOINT ' + sp);
      try {
        const result = fn();
        db.exec('RELEASE SAVEPOINT ' + sp);
        return result;
      } catch (error) {
        try { db.exec('ROLLBACK TO SAVEPOINT ' + sp); db.exec('RELEASE SAVEPOINT ' + sp); } catch {}
        throw error;
      } finally {
        depth--;
      }
    },
    async sync() {},
  };
}

let cachedWorkerModule = null;
async function loadWorkerModule(source, outboundHandler) {
  installWorkerStreamPolyfills();
  const stub = 'data:text/javascript,' + encodeURIComponent(
    'export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }\n'
  );
  const patched = 'const NativeRequest = globalThis.Request; const Request = class extends NativeRequest { constructor(i, init) { super(i, init && ((i && i.body) || init.body) ? {duplex: "half", ...init} : init); } };\n' +
    source
      .replace("from 'cloudflare:workers'", `from '${stub}'`)
      .replace('await fetch(', 'await globalThis.__cfWorkerOutboundFetch(');
  const url = 'data:text/javascript,' + encodeURIComponent(patched + '\n//# sourceURL=sync-sqlite-worker-instance-' + randomBytes(6).toString('hex') + '.mjs');
  globalThis.__cfWorkerOutboundFetch = (input, init) => outboundHandler(new Request(input, init));
  cachedWorkerModule = await import(url);
  return cachedWorkerModule;
}

export class Miniflare {
  constructor(config) {
    this.config = config;
    this.workerConfig = config.workers[0];
    this.persist = config.resourcePersistencePath;
    this.outbound = this.workerConfig.dev.outboundService.handler;
    this.source = this.workerConfig.config.manifest.modules['sync-sqlite-worker.mjs'].contents;
    this.storages = new Map();
    this.instances = new Map();
    this.waitPromises = new Set();
    this.ready = null;
  }
  async ensureReady() {
    if (!this.ready) this.ready = loadWorkerModule(this.source, this.outbound);
    return this.ready;
  }
  getStorage(name) {
    if (!this.storages.has(name)) {
      const safe = createHash('sha256').update(name).digest('hex').slice(0, 24);
      this.storages.set(name, createSqliteStorage(join(this.persist, safe + '.sqlite')));
    }
    return this.storages.get(name);
  }
  async getObject(mod, name) {
    if (!this.instances.has(name)) {
      const storage = this.getStorage(name);
      const ctx = {
        storage,
        waitUntil: promise => {
          const tracked = Promise.resolve(promise).catch(() => {}).finally(() => this.waitPromises.delete(tracked));
          this.waitPromises.add(tracked);
        },
      };
      this.instances.set(name, new mod.CloudflareSyncFiles(ctx, this.env));
    }
    return this.instances.get(name);
  }
  async getShard(mod, name) {
    const key = 'shard:' + name;
    if (!this.instances.has(key)) {
      const ctx = {storage: this.getStorage(key), waitUntil: () => {}};
      this.instances.set(key, new mod.CloudflareSyncShard(ctx, this.env));
    }
    return this.instances.get(key);
  }
  async dispatchFetch(url, init = {}) {
    const mod = await this.ensureReady();
    globalThis.__cfWorkerOutboundFetch = (input, reqInit) => this.outbound(new Request(input, reqInit));
    const rawEnv = this.workerConfig.config.env;
    this.env ||= {
      RAPIER_ACCOUNT_ID: rawEnv.RAPIER_ACCOUNT_ID.value,
      RAPIER_SYNC_WORKER_VERSION: rawEnv.RAPIER_SYNC_WORKER_VERSION.value,
      ...(mod.CloudflareSyncShard ? {SHARDS: {getByName: name => {
        const call = method => async (...args) => (await this.getShard(mod, name))[method](...args);
        return {put: call('put'), get: call('get'), drop: call('drop'), bookmarkAt: call('bookmarkAt'), restoreTo: call('restoreTo'), restartSoon: call('restartSoon')};
      }}} : {}),
      ...(rawEnv.R2 ? {R2: this.r2 = (() => {
        const objects = new Map(), bucket = {objects, puts: 0, gets: 0, failNextPut: false,
          async put(key, bytes) {
            bucket.puts++;
            if (bucket.failNextPut) { bucket.failNextPut = false; throw new Error('r2 put failed'); }
            objects.set(key, new Uint8Array(bytes).slice().buffer); return {key};
          },
          async get(key) { bucket.gets++; const body = objects.get(key); return body ? {arrayBuffer: async () => body.slice(0)} : null; },
          async delete(keys) { for (const key of [].concat(keys)) objects.delete(key); },
        };
        return bucket;
      })()} : {}),
      FILES: {
        idFromName: name => ({toString: () => 'do:' + name}),
        getByName: name => ({
          fetch: async request => {
            const obj = await this.getObject(mod, name);
            return obj.fetch(request);
          },
        }),
      },
    };
    const bodyBytes = init.body != null ? new Uint8Array(init.body) : undefined;
    const request = new Request(url, {
      method: init.method || 'GET',
      headers: init.headers,
      ...(bodyBytes ? {body: bodyBytes} : {}),
    });
    return mod.default.fetch(request, this.env);
  }
  async unsafeGetDurableObjectStorage(_workerName, _className, {name}) {
    await this.ensureReady();
    const storage = this.getStorage(name);
    return {
      exec: async (query, ...params) => storage.sql.exec(query, ...params).toArray(),
    };
  }
  async dispose() {
    await Promise.allSettled([...this.waitPromises]);
    for (const storage of this.storages.values()) {
      try { storage.db.close(); } catch {}
    }
    this.storages.clear();
    this.instances.clear();
  }
}
const RuntimeResponse = globalThis.Response;
export {RuntimeResponse as Response};

function browserCorsResponse(response) {
  if (!response) return null;
  const headers = new Headers(response.headers);
  headers.set('Access-Control-Allow-Origin', SITE);
  headers.set('Access-Control-Allow-Methods', 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS, PROPFIND, MKCOL, REPORT');
  headers.set('Access-Control-Allow-Headers', 'authorization, content-type, accept, if-match, if-none-match, depth, range, dropbox-api-arg, x-amz-date, x-amz-content-sha256, x-github-api-version, x-rapier-workspace');
  headers.set('Access-Control-Expose-Headers', 'ETag, Content-Length, Content-Type, Content-Range, Location, Dropbox-API-Result, X-Rapier-Workspace, X-Rapier-Sequence, Retry-After');
  headers.set('Cache-Control', 'no-store');
  return new Response(response.body, {status: response.status, statusText: response.statusText, headers});
}

const sameSecret = (left, right) => {
  const a = Buffer.from(left), b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
};

async function createInProcessKeyDouble({provider, runId}) {
  const dav = provider === 'webdav';
  const endpoint = dav ? 'https://dav.fixture.example/dav/' : 'https://objects.fixture.example';
  const backendWebdav = {endpoint: 'https://dav.fixture.example/dav/', username: 'fixture', password: 'backend-dav-' + randomBytes(16).toString('hex')};
  const backendS3 = {endpoint: 'https://objects.fixture.example', bucket: 'rapier-proof', region: 'us-east-1',
    accessKeyId: 'BACKENDKEY' + randomBytes(8).toString('hex').toUpperCase(),
    secretAccessKey: 'backend-s3-secret-' + randomBytes(16).toString('hex')};
  const world = otherWorld({webdav: backendWebdav, s3: backendS3, pageSize: 100});
  const testFields = dav
    ? {endpoint, username: 'fixture', password: 'dav-password-' + randomBytes(24).toString('hex')}
    : {endpoint, bucket: 'rapier-proof', region: 'us-east-1',
        accessKeyId: 'as616-key-' + randomBytes(24).toString('hex'),
        secretAccessKey: 's3-secret-' + randomBytes(24).toString('hex')};
  const unrelated = new URL('/__rapier-proof/unrelated-401', endpoint).href;
  let revoked = false, credentialRotations = 0, requests = 0, mutations = 0;
  let authorizationRefusals = 0, failures = 0, unsupported = 0, absenceProbes = 0, unrelatedRefusals = 0;
  const authRefusal = () => { authorizationRefusals++; return new Response(null, {status: 401}); };

  const authenticated = async (request, url, body) => {
    if (dav) return sameSecret(request.headers.get('authorization') || '',
      'Basic ' + Buffer.from(testFields.username + ':' + testFields.password).toString('base64'));
    try {
      const authorization = request.headers.get('authorization') || '';
      const match = /^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\d{8})\/([a-z0-9-]+)\/s3\/aws4_request, SignedHeaders=([^,]+), Signature=([a-f0-9]{64})$/.exec(authorization);
      if (!match || match[1] !== testFields.accessKeyId || match[3] !== testFields.region) return false;
      const names = match[4].split(';');
      if (new Set(names).size !== names.length || [...names].sort().join(';') !== match[4] ||
          names.some(name => !/^[a-z0-9-]+$/.test(name) || name === 'authorization') ||
          !['host', 'x-amz-date', 'x-amz-content-sha256'].every(name => names.includes(name))) return false;
      const signedHeaders = {};
      for (const name of names) {
        const value = name === 'host' ? url.host : request.headers.get(name);
        if (value === null) return false;
        signedHeaders[name] = value;
      }
      if (request.headers.has('host') && request.headers.get('host') !== url.host || signedHeaders['x-amz-date'].slice(0, 8) !== match[2]) return false;
      const payloadHash = createHash('sha256').update(body || new Uint8Array()).digest('hex');
      if (signedHeaders['x-amz-content-sha256'] !== payloadHash) return false;
      const signed = await signV4({method: request.method, path: decodeURIComponent(url.pathname), query: [...url.searchParams],
        headers: signedHeaders, payloadHash, region: testFields.region, accessKeyId: testFields.accessKeyId, secretAccessKey: testFields.secretAccessKey});
      return sameSecret(signed.authorization, authorization);
    } catch { return false; }
  };

  return {
    testFields,
    unrelatedRefusal: () => unrelated,
    async census() { return {available: false, reason: 'census_unsupported', scope: 'top-level-markdown', complete: false, truncated: false, totalCount: null, rows: []}; },
    async absenceProbe(name) {
      const place = 'Sync-proof-' + runId;
      if (!/^[a-f0-9]{24}$/.test(runId || '') || name !== place + '-reconnect.md')
        throw Object.assign(new Error('fixture_absence_unverified'), {proofCode: 'fixture_absence_unverified'});
      if (dav) {
        const store = world.stores.webdav;
        if (!store.get('/dav/' + place + '/.rapier-sync')?.bytes)
          throw Object.assign(new Error('fixture_absence_unverified'), {proofCode: 'fixture_absence_unverified'});
        absenceProbes++;
        return !store.has('/dav/' + place + '/' + name);
      }
      const store = world.stores.s3;
      if (!store.get(place + '/.rapier-sync'))
        throw Object.assign(new Error('fixture_absence_unverified'), {proofCode: 'fixture_absence_unverified'});
      absenceProbes++;
      return !store.has(place + '/' + name);
    },
    async fetch(request) {
      try {
        if (request.url === unrelated && ['GET', 'OPTIONS'].includes(request.method)) {
          if (request.method === 'OPTIONS') return browserCorsResponse(new Response(null, {status: 204}));
          unrelatedRefusals++;
          return browserCorsResponse(Response.json({error: 'invalid_grant'}, {status: 401}));
        }
        const url = new URL(request.url);
        if (url.origin === SITE) return null;
        if (url.origin !== new URL(endpoint).origin) {
          unsupported++;
          return browserCorsResponse(Response.json({error: 'fixture_request_failed'}, 502));
        }
        if (request.method === 'OPTIONS') return browserCorsResponse(new Response(null, {status: 204}));
        requests++;
        if (revoked) return browserCorsResponse(authRefusal());
        const generation = credentialRotations;
        const body = ['GET', 'HEAD'].includes(request.method) ? undefined : new Uint8Array(await request.arrayBuffer());
        if (!await authenticated(request, url, body) || revoked || generation !== credentialRotations)
          return browserCorsResponse(authRefusal());
        const headers = new Headers(request.headers);
        if (dav) {
          headers.set('authorization', 'Basic ' + Buffer.from(backendWebdav.username + ':' + backendWebdav.password).toString('base64'));
        } else {
          const date = headers.get('x-amz-date') || new Date().toISOString().replace(/[:-]|\.\d{3}/g, '');
          const payloadHash = createHash('sha256').update(body || new Uint8Array()).digest('hex');
          const signHeaders = {host: url.host, 'x-amz-date': date, 'x-amz-content-sha256': payloadHash};
          for (const extra of ['if-match', 'if-none-match', 'content-type']) {
            if (headers.has(extra)) signHeaders[extra] = headers.get(extra);
          }
          const signed = await signV4({method: request.method, path: decodeURIComponent(url.pathname), query: [...url.searchParams],
            headers: signHeaders, payloadHash, region: backendS3.region, accessKeyId: backendS3.accessKeyId, secretAccessKey: backendS3.secretAccessKey});
          headers.set('authorization', signed.authorization);
          headers.set('x-amz-date', date);
          headers.set('x-amz-content-sha256', payloadHash);
        }
        const response = await world.fetch(request.url, {method: request.method, headers, body});
        if (response.ok && ['PUT', 'DELETE', 'MKCOL'].includes(request.method)) mutations++;
        return browserCorsResponse(response);
      } catch {
        failures++;
        return browserCorsResponse(Response.json({error: 'fixture_request_failed'}, 502));
      }
    },
    async revoke() { revoked = true; },
    async restore() {
      if (!revoked) return;
      if (dav) testFields.password = 'dav-password-' + randomBytes(24).toString('hex');
      else {
        testFields.accessKeyId = 'as616-key-' + randomBytes(24).toString('hex');
        testFields.secretAccessKey = 's3-secret-' + randomBytes(24).toString('hex');
      }
      credentialRotations++;
      revoked = false;
    },
    async close() {},
    summary: () => ({provider, backend: 'other-storage-fakes', requests, mutations, revoked, credentialRotations,
      authorizationRefusals, failures, unsupported, absenceProbes, unrelatedRefusals}),
  };
}

export async function openProviderDoubles({provider, runId}) {
  let shimDir = null;
  if (provider === 'cloudflare' && !process.env.MINIFLARE_MODULE) {
    globalThis.__rapierTailMiniflare = {Miniflare, Response: globalThis.Response};
    shimDir = await mkdtemp(join(tmpdir(), 'tail-mf-'));
    const shimFile = join(shimDir, 'mf.cjs');
    await writeFile(shimFile, 'module.exports = globalThis.__rapierTailMiniflare;\n');
    process.env.MINIFLARE_MODULE = shimFile;
  }
  const registration = publicFixtures[provider];
  let doubles;
  try {
    doubles = await createDoubles({provider, repoRoot, runId, registration});
  } catch (error) {
    if (['webdav', 's3'].includes(provider) && error?.message === 'local_provider_unavailable') {
      doubles = await createInProcessKeyDouble({provider, runId});
    } else {
      throw error;
    }
  }
  if (shimDir) {
    delete process.env.MINIFLARE_MODULE;
    await rm(shimDir, {recursive: true, force: true});
  }
  return doubles;
}

const notesProgram = declarations(readFileSync(join(repoRoot, 'notes/notes.js'), 'utf8'), [
  '_rapierNotesSave', '_rapierNotesTake', '_rapierNotesDocumentBound', '_rapierNotesCopyIndex', '_rapierNotesIsLocked', '_rapierNotesLock',
]);
const syncUiSource = readFileSync(join(repoRoot, 'notes/sync-ui.js'), 'utf8');
const syncReturnHtml = readFileSync(join(repoRoot, 'sync-return.html'), 'utf8');
const syncReturnScript = /<script>([\s\S]*?)<\/script>/.exec(syncReturnHtml)?.[1] || '';

class DomElement {
  constructor(tag = 'div', ownerDoc = null) {
    this.tagName = String(tag).toUpperCase();
    this.ownerDocument = ownerDoc;
    this.parentElement = null;
    this.children = [];
    this.attrs = new Map();
    this.listeners = new Map();
    this.style = {};
    this.ownText = '';
    this.disabled = false;
    this.checked = false;
    this.readOnly = false;
    this.type = '';
    this.value = '';
    this.isConnected = true;
    const classes = new Set();
    this.classList = {
      add: (...items) => items.forEach(item => item && classes.add(item)),
      remove: (...items) => items.forEach(item => classes.delete(item)),
      contains: item => classes.has(item),
      toggle: (item, force) => {
        const next = force === undefined ? !classes.has(item) : !!force;
        if (next) classes.add(item); else classes.delete(item);
        return next;
      },
      toString: () => [...classes].join(' '),
    };
    this.dataset = new Proxy({}, {
      get: (_, key) => this.getAttribute('data-' + String(key).replace(/[A-Z]/g, c => '-' + c.toLowerCase())) ?? undefined,
      set: (_, key, val) => {
        this.setAttribute('data-' + String(key).replace(/[A-Z]/g, c => '-' + c.toLowerCase()), String(val));
        return true;
      },
    });
  }
  get className() { return this.classList.toString(); }
  set className(val) {
    for (const c of String(this.classList).split(/\s+/).filter(Boolean)) this.classList.remove(c);
    for (const c of String(val || '').split(/\s+/).filter(Boolean)) this.classList.add(c);
  }
  get id() { return this.getAttribute('id') || ''; }
  set id(val) { this.setAttribute('id', val); }
  get inert() { return this.attrs.has('inert'); }
  set inert(val) { if (val) this.attrs.set('inert', ''); else this.attrs.delete('inert'); }
  get hidden() { return this.attrs.has('hidden'); }
  set hidden(val) { if (val) this.attrs.set('hidden', ''); else this.attrs.delete('hidden'); }
  get textContent() { return this.ownText + this.children.map(c => c.textContent).join(''); }
  set textContent(val) { this.ownText = String(val ?? ''); this.children = []; }
  setAttribute(k, v) { this.attrs.set(String(k), String(v)); }
  getAttribute(k) { return this.attrs.get(String(k)) ?? null; }
  hasAttribute(k) { return this.attrs.has(String(k)); }
  removeAttribute(k) { this.attrs.delete(String(k)); }
  toggleAttribute(k, force) {
    const next = force === undefined ? !this.attrs.has(String(k)) : !!force;
    if (next) this.attrs.set(String(k), ''); else this.attrs.delete(String(k));
    return next;
  }
  append(...nodes) {
    for (const node of nodes) {
      if (!node) continue;
      if (node.parentElement) node.parentElement.children = node.parentElement.children.filter(c => c !== node);
      node.parentElement = this;
      node.ownerDocument = this.ownerDocument;
      this.children.push(node);
    }
  }
  appendChild(node) { this.append(node); return node; }
  replaceChildren(...nodes) {
    for (const c of this.children) c.parentElement = null;
    this.children = [];
    this.ownText = '';
    this.append(...nodes);
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  dispatch(type, extra = {}) {
    const event = {type, target: this, currentTarget: this, isTrusted: true, preventDefault() {}, stopPropagation() {}, ...extra};
    if (type === 'click' && this.ownerDocument) {
      for (const fn of this.ownerDocument.captureListeners.get('click') || []) fn(event);
    }
    for (const fn of [...(this.listeners.get(type) || [])]) fn(event);
  }
  click() {
    if (this.disabled) return;
    if (this.type === 'checkbox') {
      this.checked = !this.checked;
      this.dispatch('click');
      this.dispatch('change');
      return;
    }
    this.dispatch('click');
  }
  focus() {}
  matches(selector) {
    return selector.split(',').some(branch => {
      let rest = branch.trim();
      if (!rest) return false;
      let ok = true;
      while (rest && ok) {
        let m;
        if ((m = /^:not\(([^)]+)\)/.exec(rest))) ok = !this.matches(m[1]);
        else if ((m = /^#([\w-]+)/.exec(rest))) ok = this.id === m[1];
        else if ((m = /^\.([\w-]+)/.exec(rest))) ok = this.classList.contains(m[1]);
        else if ((m = /^\[([\w-]+)(?:="([^"]*)")?\]/.exec(rest))) {
          ok = m[2] === undefined ? this.hasAttribute(m[1]) : this.getAttribute(m[1]) === m[2];
        } else if ((m = /^[a-zA-Z][\w-]*/.exec(rest))) ok = this.tagName === m[0].toUpperCase();
        else return false;
        rest = rest.slice(m[0].length);
      }
      return ok;
    });
  }
  closest(selector) {
    for (let at = this; at; at = at.parentElement) if (at.matches(selector)) return at;
    return null;
  }
  querySelectorAll(selector) {
    const Answer = [];
    for (const branch of selector.split(',').map(s => s.trim()).filter(Boolean)) {
      const parts = branch.split(/\s+/);
      const matchesChain = node => {
        if (!node.matches(parts.at(-1))) return false;
        let cur = node.parentElement;
        for (let i = parts.length - 2; i >= 0; i--) {
          while (cur && !cur.matches(parts[i])) cur = cur.parentElement;
          if (!cur) return false;
          cur = cur.parentElement;
        }
        return true;
      };
      const walk = node => {
        for (const child of node.children) {
          if (matchesChain(child) && !Answer.includes(child)) Answer.push(child);
          walk(child);
        }
      };
      walk(this);
    }
    return Answer;
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
}

function createWebStorage(backing = new Map()) {
  return {
    backing,
    get length() { return backing.size; },
    key: index => [...backing.keys()][index] ?? null,
    getItem: key => backing.has(String(key)) ? backing.get(String(key)) : null,
    setItem: (key, value) => { backing.set(String(key), String(value)); },
    removeItem: key => { backing.delete(String(key)); },
    clear: () => { backing.clear(); },
  };
}

function createMemoryDeviceSlot() {
  let stored;
  return {
    available: true,
    inspect: () => structuredClone(stored),
    async update(fn) {
      const next = await fn(structuredClone(stored));
      if (next !== undefined) stored = structuredClone(next);
      return structuredClone(stored);
    },
  };
}

const td = new TextDecoder('utf-8', {fatal: true});
const te = new TextEncoder();

function createDeviceProfile({label, provider, facts, doubles}) {
  const diskData = new Map([['notes.json', te.encode(Model.serializeIndex(Model.emptyIndex()))]]);
  const deviceMap = new Map();
  const sessionMap = new Map();
  const getDeviceSlot = scope => {
    if (!deviceMap.has(scope)) deviceMap.set(scope, createMemoryDeviceSlot());
    return deviceMap.get(scope);
  };

  const row = {
    label,
    offline: false,
    requests: 0,
    pending: 0,
    refused: 0,
    probe: null,
    probeAttempts: 0,
    probeRefused: 0,
    unrelatedControlRefused: false,
    queuedNoteAbsent: null,
    absenceEvidence: null,
    reauthorizedForAbsence: false,
    replyHold: null,
    scope: null,
    scopeSha256: null,
    destination: null,
    connection: null,
    corePlace: null,
    proUnlocked: provider !== 'cloudflare',
    routeFailures: 0,
    pageErrors: 0,
    observations: new Set(),
    consentPendingUrl: null,
    navigationChain: Promise.resolve(),
  };

  let realm = null;

  async function dispatchHttp(input, init = {}, {frameUrl, navigation = false} = {}) {
    const requestUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = (init.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();
    const headers = new Headers(input instanceof Request ? input.headers : undefined);
    if (init.headers) {
      if (typeof init.headers.entries === 'function') {
        for (const [k, v] of init.headers.entries()) headers.set(k, v);
      } else if (Array.isArray(init.headers)) {
        for (const [k, v] of init.headers) headers.set(k, v);
      } else {
        for (const [k, v] of Object.entries(init.headers)) if (v !== undefined) headers.set(k, String(v));
      }
    }
    if (!navigation && !headers.has('origin')) headers.set('Origin', SITE);
    let rawBody = init.body !== undefined ? init.body : undefined;
    let bodyString = null;
    let bodyBytes = undefined;
    if (typeof rawBody === 'string') {
      bodyString = rawBody;
      bodyBytes = te.encode(rawBody);
    } else if (rawBody instanceof URLSearchParams) {
      bodyString = rawBody.toString();
      bodyBytes = te.encode(bodyString);
    } else if (rawBody instanceof Uint8Array) {
      bodyBytes = rawBody.slice();
      try { bodyString = td.decode(bodyBytes); } catch { bodyString = null; }
    } else if (rawBody instanceof ArrayBuffer || ArrayBuffer.isView(rawBody)) {
      bodyBytes = new Uint8Array(rawBody instanceof ArrayBuffer ? rawBody : rawBody.buffer.slice(rawBody.byteOffset, rawBody.byteOffset + rawBody.byteLength));
      try { bodyString = td.decode(bodyBytes); } catch { bodyString = null; }
    }

    const urlObj = new URL(requestUrl);
    const isAsset = urlObj.origin === SITE && !urlObj.pathname.startsWith('/api/');
    if (row.offline && !isAsset) {
      throw new TypeError('Failed to fetch (offline)');
    }

    const inProof = !isAsset && !(navigation && urlObj.pathname === '/__rapier-proof/consent');
    const candidate = inProof && row.probe ? {ticket: row.probe, frameUrl, rapierFrame: true} : null;
    if (inProof) {
      row.requests++;
      row.pending++;
    }
    try {
      const incoming = new Request(requestUrl, {
        method,
        headers,
        ...(bodyBytes && !['GET', 'HEAD'].includes(method) ? {body: bodyBytes} : {}),
      });
      const response = await doubles.fetch(incoming);
      requireProof(response instanceof Response, 'transport_response_missing');

      if (inProof && ([401, 403].includes(response.status) || provider === 'icloud' && response.status === 421)) {
        row.refused++;
        if (candidate && row.scope) {
          const scopeHeaders = {
            'Dropbox-API-Arg': headers.get('dropbox-api-arg'),
            'X-Rapier-Workspace': headers.get('x-rapier-workspace'),
          };
          if (requestMatchesScope(provider, row.scope, {
            url: requestUrl,
            method,
            frameUrl: candidate.frameUrl,
            rapierFrame: candidate.rapierFrame,
            navigation,
            body: bodyString,
            headers: scopeHeaders,
          })) {
            candidate.ticket.refused++;
            row.probeRefused++;
          }
        }
      }

      if (row.replyHold && row.scope && inProof) {
        const scopeHeaders = {
          'Dropbox-API-Arg': headers.get('dropbox-api-arg'),
          'X-Rapier-Workspace': headers.get('x-rapier-workspace'),
        };
        if (requestMatchesScope(provider, row.scope, {
          url: requestUrl,
          method,
          frameUrl,
          rapierFrame: true,
          navigation,
          body: bodyString,
          headers: scopeHeaders,
        })) {
          await row.replyHold.enter({status: response.status, method});
        }
      }

      const respBytes = new Uint8Array(await response.arrayBuffer());
      return new Response(response.status === 204 || method === 'HEAD' ? null : respBytes, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    } finally {
      if (inProof) row.pending--;
    }
  }

  async function bootRealm(initialUrl) {
    if (realm?.folder) {
      try { await realm.folder.close(); } catch {}
    }
    const timers = new Set();
    const sessionStorage = createWebStorage(sessionMap);
    const doc = {
      hidden: false,
      captureListeners: new Map(),
      listeners: new Map(),
      body: null,
      activeElement: null,
      createElement: tag => new DomElement(tag, doc),
      addEventListener(type, fn, capture) {
        const map = capture ? doc.captureListeners : doc.listeners;
        if (!map.has(type)) map.set(type, []);
        map.get(type).push(fn);
      },
      querySelector: sel => doc.body.querySelector(sel),
      querySelectorAll: sel => doc.body.querySelectorAll(sel),
      getElementById: id => doc.body.querySelector('#' + id),
    };
    doc.body = new DomElement('body', doc);
    doc.body.classList.add('rapier-first-ready', 'rapier-notes-open');
    doc.activeElement = doc.body;

    const settingsOverlay = new DomElement('div', doc);
    settingsOverlay.id = 'rapier-notes-settings-overlay';
    settingsOverlay.className = 'settings-overlay';
    settingsOverlay.inert = true;
    settingsOverlay.setAttribute('aria-hidden', 'true');
    const settingsPanel = new DomElement('div', doc);
    settingsPanel.id = 'rapier-notes-settings-panel';
    settingsPanel.className = 'settings-panel';
    const settingsClose = new DomElement('button', doc);
    settingsClose.setAttribute('data-notes-act', 'settings-close');
    const syncActBtn = new DomElement('button', doc);
    syncActBtn.setAttribute('data-notes-act', 'sync');
    const syncOtherBtn = new DomElement('button', doc);
    syncOtherBtn.setAttribute('data-notes-act', 'sync-other');
    settingsPanel.append(settingsClose, syncActBtn, syncOtherBtn);
    settingsOverlay.append(settingsPanel);

    const syncOverlay = new DomElement('div', doc);
    syncOverlay.id = 'notes-sync-overlay';
    syncOverlay.className = 'settings-overlay';
    syncOverlay.inert = true;
    syncOverlay.setAttribute('aria-hidden', 'true');
    const syncPanel = new DomElement('div', doc);
    syncPanel.className = 'settings-panel';
    const syncHeading = new DomElement('h2', doc);
    syncHeading.className = 'settings-heading';
    const syncClose = new DomElement('button', doc);
    syncClose.className = 'notes-sync-close';
    const syncBody = new DomElement('div', doc);
    syncBody.className = 'notes-sync-body';
    syncPanel.append(syncHeading, syncClose, syncBody);
    syncOverlay.append(syncPanel);

    const notesSettingsRoleBtn = new DomElement('button', doc);
    notesSettingsRoleBtn.roleName = 'notes settings';
    const backToNotesBtn = new DomElement('button', doc);
    backToNotesBtn.roleName = 'back to notes';
    const editorBlocks = new DomElement('div', doc);
    editorBlocks.id = 'editor-blocks';
    const cardsHost = new DomElement('div', doc);
    cardsHost.className = 'rapier-notes-surface';

    doc.body.append(settingsOverlay, syncOverlay, notesSettingsRoleBtn, backToNotesBtn, cardsHost, editorBlocks);

    let currentUrl = new URL(initialUrl);
    let navigatingTo = null;
    const locationProxy = {
      get href() { return currentUrl.href; },
      get origin() { return currentUrl.origin; },
      get protocol() { return currentUrl.protocol; },
      get host() { return currentUrl.host; },
      get hostname() { return currentUrl.hostname; },
      get pathname() { return currentUrl.pathname; },
      get search() { return currentUrl.search; },
      get hash() { return currentUrl.hash; },
      assign(targetUrl) {
        navigatingTo = new URL(targetUrl, currentUrl.href).href;
        row.navigationChain = row.navigationChain.then(() => handleAssign(navigatingTo));
      },
      replace(targetUrl) {
        navigatingTo = new URL(targetUrl, currentUrl.href).href;
      },
    };

    const historyProxy = {
      replaceState(_state, _title, nextPath) {
        currentUrl = new URL(nextPath, currentUrl.origin);
      },
    };

    const windowFetch = (url, init) => dispatchHttp(url, init, {frameUrl: currentUrl.href, navigation: false});
    const win = {
      fetch: windowFetch,
      get location() { return locationProxy; },
    };
    win.top = win;

    const blobRegistry = new Map();
    const RealmURL = class extends URL {
      static createObjectURL(blob) {
        const id = 'blob:https://rapier.website/' + randomBytes(8).toString('hex');
        blobRegistry.set(id, blob);
        return id;
      }
      static revokeObjectURL(id) {
        blobRegistry.delete(id);
      }
    };
    class FakeImage {
      constructor() {
        this.naturalWidth = 0;
        this.naturalHeight = 0;
        this._src = '';
      }
      set src(val) {
        this._src = String(val);
      }
      get src() { return this._src; }
      async decode() {
        let buf = null;
        const prefix = 'data:image/png;base64,';
        if (this._src.startsWith(prefix)) {
          buf = Buffer.from(this._src.slice(prefix.length), 'base64');
        } else if (blobRegistry.has(this._src)) {
          buf = Buffer.from(await blobRegistry.get(this._src).arrayBuffer());
        }
        if (buf && buf.length >= 24 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
          this.naturalWidth = buf.readUInt32BE(16);
          this.naturalHeight = buf.readUInt32BE(20);
        }
        if (!this.naturalWidth || !this.naturalHeight) throw new Error('Image decode failed');
      }
    }

    const opfsModule = {
      createByteStore(options = {}) {
        const store = {
          kind: 'opfs',
          ascii: false,
          async prepare() { return true; },
          async read(name) {
            await options.beforeStep?.('read', name, null);
            return diskData.has(name) ? diskData.get(name).slice() : null;
          },
          async write(name, bytes) {
            const copy = bytes instanceof Uint8Array ? bytes.slice() : new Uint8Array(bytes);
            await options.beforeStep?.('write', name, copy);
            diskData.set(name, copy);
          },
          async remove(name) {
            await options.beforeStep?.('remove', name, null);
            diskData.delete(name);
          },
          async list(prefix = '') {
            const out = [];
            for (const key of diskData.keys()) {
              if (!prefix) {
                if (!key.includes('/')) out.push(key);
              } else if (key.startsWith(prefix + '/')) {
                const rest = key.slice(prefix.length + 1);
                if (rest && !rest.includes('/')) out.push(rest);
              }
            }
            return out.sort();
          },
          async removeThumbnails() {},
        };
        return store;
      },
    };

    let activeByteStore = null;
    let folder = null;
    const notesState = {
      current: null,
      currentProof: null,
      savedGen: -1,
      savedReceipt: null,
      savingGen: -1,
      savingText: null,
      savingDigest: null,
      savingLedger: null,
      saveTask: null,
      inputSaveTask: null,
      orderOperation: null,
      renaming: null,
      saveFailed: false,
      open: true,
      mode: false,
      index: Model.emptyIndex(),
      texts: new Map(),
      titles: new Map(),
      attempted: new Map(),
      attemptedLedger: new Map(),
      captured: new Set(),
      selected: new Set(),
      untitled: new Set(),
      thumbQueue: [],
      locking: false,
      reloading: null,
    };

    const rapierGlobal = {
      identity: {authority: null, epoch: 0, saveAsRequired: false},
      document: {filename: '', source: {rootId: 'r0', contentId: 'c0'}},
      revision: {generation: 0, liveSourceDirty: false},
      undo: {cursor: 0, branch: []},
    };

    let currentSourceText = '';
    let currentLedger = null;

    const sandbox = {
      console,
      crypto: webcrypto,
      URL: RealmURL,
      Blob,
      FormData,
      ReadableStream,
      TransformStream,
      atob,
      btoa,
      structuredClone,
      queueMicrotask,
      URLSearchParams,
      Headers,
      Request,
      Response,
      DOMException,
      TextEncoder,
      TextDecoder,
      Uint8Array,
      ArrayBuffer,
      Buffer,
      AbortController,
      Image: FakeImage,
      window: win,
      location: locationProxy,
      history: historyProxy,
      navigator: {onLine: !row.offline, userAgent: 'Mozilla/5.0'},
      sessionStorage,
      document: doc,
      RapierNotesOPFS: opfsModule,
      RapierNotesTrash: Trash,
      RapierNotesHistory: History,
      RapierNotesIntegrity: Integrity,
      RapierStorage: {scope: '/profile-' + label},
      RapierProducts: {WEB_FREE_SYNC: Object.freeze(['cloudflare'])},
      RapierPlatform: {
        environment: {id: 'web'},
        pro: {
          supported: true,
          state: () => ({unlocked: row.proUnlocked}),
        },
        host: {},
      },
      _rapierFeatureAllowed: feature => feature === 'sync' ? row.proUnlocked : true,
      _rapierRequireFeature: () => row.proUnlocked,
      _rapierBootPathAndQuery: () => currentUrl.pathname + (provider === 'cloudflare' && currentUrl.hash === '#sync-verify' ? '#sync-verify' : ''),
      addEventListener() {},
      removeEventListener() {},
      setTimeout: (fn, delay, ...args) => {
        if (delay >= 1500) {
          const fake = {autoTimer: true, delay, fn};
          timers.add(fake);
          return fake;
        }
        const t = setTimeout(() => { timers.delete(t); fn(...args); }, delay);
        timers.add(t);
        return t;
      },
      clearTimeout: t => {
        timers.delete(t);
        if (t && !t.autoTimer) clearTimeout(t);
      },
      openDialog(overlayEl) {
        overlayEl.classList.add('open');
        overlayEl.inert = false;
        overlayEl.setAttribute('aria-hidden', 'false');
      },
      closeDialog(overlayEl) {
        overlayEl.classList.remove('open');
        overlayEl.inert = true;
        overlayEl.setAttribute('aria-hidden', 'true');
      },
      renderSettings() {},
      showToast() {},
      _rapierProgressOver: () => ({open: () => ({set() {}, end() {}}), release() {}}),
      _rapierNotes: notesState,
      _rapierNotesStore: null,
      rapier: rapierGlobal,
      _rapierNotesReady: async () => {},
      _rapierNotesRemindSync() {},
      _rapierNotesAskPersistenceOnce() {},
      _rapierNotesModel: () => Model,
      _rapierNotesPending: {
        known: () => null,
        digest: text => createHash('sha256').update(text).digest('hex'),
        retain: () => true,
        entry: () => null,
        forget() {},
        retireExact: () => true,
      },
      _rapierMutationStamp: () => ({epoch: rapierGlobal.identity.epoch}),
      _rapierMutationStampIsCurrent: stamp => stamp?.epoch === rapierGlobal.identity.epoch,
      _rapierMutationStampSharesDocument: stamp => stamp?.epoch === rapierGlobal.identity.epoch,
      _rapierNotesStorageKind: async () => 'persistent',
      _rapierIsDirty: () => notesState.current ? currentSourceText !== notesState.currentProof?.text : false,
      _rapierSourceText: () => currentSourceText,
      _rapierNotesHasStore: () => true,
      _rapierNotesSyncBoxWear() {},
      _rapierNotesEditor: async () => false,
      _rapierNotesLoad: async () => {
        const snap = await folder.read();
        notesState.index = snap.index;
        await rebuildCards();
      },
      _rapierNotesFolderChanged: async () => {
        const snap = await folder.read();
        notesState.index = snap.index;
        if (notesState.current && snap.index.notes[notesState.current]) {
          const entry = snap.index.notes[notesState.current];
          if (!entry.trashed) {
            try {
              const canon = await folder.readCanonical({file: notesState.current, id: entry.id});
              if (currentSourceText === notesState.currentProof?.text) {
                currentSourceText = canon.text;
                currentLedger = canon.ledger;
                rapierGlobal.identity.authority = canon.documentAuthority;
                notesState.currentProof = Object.freeze({
                  file: notesState.current,
                  id: canon.id,
                  text: canon.text,
                  digest: canon.digest,
                  ledger: canon.ledger.sha256,
                  folder,
                  bytes: activeByteStore,
                  authority: canon.documentAuthority,
                  epoch: rapierGlobal.identity.epoch,
                });
              }
            } catch {}
          }
        }
        await rebuildCards();
      },
      _rapierNotesFlush: async () => {
        if (notesState.current && notesState.currentProof) {
          while (notesState.saveTask) await notesState.saveTask;
          const runSave = (async () => {
            const file = notesState.current;
            const text = currentSourceText;
            const unchanged = text === notesState.currentProof.text && currentLedger?.sha256 === notesState.currentProof.ledger;
            notesState.savingText = text;
            try {
              const saved = await context._rapierNotesSave(file, text, unchanged ? currentLedger : null, {input: false, exact: unchanged});
              const canon = await folder.readCanonical({file: saved.file, id: saved.index.notes[saved.file].id});
              currentSourceText = canon.text;
              currentLedger = canon.ledger;
              notesState.index = canon.index;
              notesState.current = saved.file;
              notesState.currentProof = Object.freeze({
                file: saved.file,
                id: canon.id,
                text: canon.text,
                digest: canon.digest,
                ledger: canon.ledger.sha256,
                folder,
                bytes: activeByteStore,
                authority: canon.documentAuthority,
                epoch: rapierGlobal.identity.epoch,
              });
            } finally {
              notesState.savingText = null;
            }
          })();
          notesState.saveTask = runSave;
          try { await runSave; }
          finally { if (notesState.saveTask === runSave) notesState.saveTask = null; }
        }
        return {epoch: rapierGlobal.identity.epoch};
      },
    };

    const context = vm.createContext(sandbox);

    vm.runInContext(`(${installFixture.toString()})(${JSON.stringify({fixture: facts, doubles: true})})`, context);
    vm.runInContext(`(${installSaveProbe.toString()})(${JSON.stringify({fixture: facts})})`, context);

    activeByteStore = context.RapierNotesOPFS.createByteStore({
      beforeStep: async (kind, name, bytes) => {
        if (kind === 'write' && typeof context.__rapierNotesHoldWrite === 'function') {
          await context.__rapierNotesHoldWrite(name, /\.md$/i.test(name) ? td.decode(bytes) : bytes);
        }
      },
    });
    folder = createFolder({
      store: activeByteStore,
      shared: false,
      namespace: () => 'tail-folder-' + label + '-' + facts.runId,
    });

    const storeWrapper = {
      folder,
      bytes: activeByteStore,
      kind: async () => 'opfs',
      settle: async () => {},
      read: async name => {
        const raw = await activeByteStore.read(name);
        return raw ? td.decode(raw) : null;
      },
    };
    context._rapierNotesStore = storeWrapper;

    const listed = listProviders(publicFixtures);
    const sessionApi = {
      ...Api,
      WEB_SYNC_PRO: true,
      OTHER_SYNC: publicFixtures,
      OTHER_PROVIDERS: Object.freeze(Object.keys(Api.PROVIDERS)),
      syncAvailability: env => Api.syncAvailability(env, publicFixtures.cloudflare),
      providerGate: (id, env, winArg) => winArg
        ? Api.windowsProviderGate(id, winArg.bootstrap)
        : providerAvailability(id, {environment: env, registration: publicFixtures[id], listed}),
      createDeviceStorage: ({scope}) => getDeviceSlot(scope),
      createPlainRelay: ({origin}) => (url, init) => {
        const targetOrigin = new URL(url).origin;
        const relayFrame = origin + '/plain-storage.html#' + encodeURIComponent(targetOrigin);
        return dispatchHttp(url, init, {frameUrl: relayFrame, navigation: false});
      },
      createProviderSession: opts => Api.createProviderSession({
        ...opts,
        config: publicFixtures.cloudflare,
        registrations: publicFixtures,
        listed,
      }),
    };
    context.RapierNotesSyncSession = sessionApi;

    let bootFactsResolve;
    context._rapierBootFactsPublished = new Promise(r => { bootFactsResolve = r; });

    vm.runInContext(
      notesProgram + '\n' + syncUiSource + '\n;globalThis.__syncUi = _rapierNotesSyncUi;\n' +
      'globalThis.__rapierNotesWitness = () => ({state: _rapierNotes, store: _rapierNotesStore, ready: _rapierNotesReady, take: _rapierNotesTake, folderChanged: _rapierNotesFolderChanged, syncUi: _rapierNotesSyncUi});',
      context,
      {filename: 'notes-and-sync-ui.js'}
    );

    async function rebuildCards() {
      const snap = await folder.read();
      notesState.index = snap.index;
      cardsHost.replaceChildren();
      for (const [file, entry] of Object.entries(snap.index.notes)) {
        if (entry.trashed) continue;
        const card = new DomElement('button', doc);
        card.className = 'rapier-notes-card';
        card.setAttribute('data-notes-file', file);
        card.addEventListener('click', () => { void openNoteInEditor(file); });
        cardsHost.append(card);
      }
    }

    function renderEditorBlocks() {
      editorBlocks.replaceChildren();
      if (!notesState.current) return;
      const chunks = currentSourceText.replace(/\n+$/, '').split(/\n\n+/);
      for (let idx = 0; idx < chunks.length; idx++) {
        const para = chunks[idx];
        const wrapper = new DomElement('div', doc);
        wrapper.className = 'block-wrapper';
        wrapper.setAttribute('data-block-id', 'b' + idx);
        const readEl = new DomElement('div', doc);
        readEl.className = 'block-read';
        readEl.ownText = para;
        readEl.isContentEditable = true;
        const editEl = new DomElement('textarea', doc);
        editEl.className = 'block-edit';
        editEl.ownText = para;
        editEl.value = para;
        editEl.hidden = true;
        readEl.addEventListener('click', () => {
          wrapper.classList.add('block-wrapper--editing');
          readEl.hidden = true;
          editEl.hidden = false;
        });
        wrapper.append(readEl, editEl);
        editorBlocks.append(wrapper);
      }
    }

    async function openNoteInEditor(file) {
      await context._rapierNotesFlush();
      const snap = await folder.read();
      const entry = snap.index.notes[file];
      requireProof(entry && !entry.trashed, 'open_note_missing');
      const canon = await folder.readCanonical({file, id: entry.id});
      notesState.index = canon.index;
      notesState.current = file;
      currentSourceText = canon.text;
      currentLedger = canon.ledger;
      rapierGlobal.identity.epoch++;
      rapierGlobal.identity.authority = canon.documentAuthority;
      rapierGlobal.document.filename = file;
      notesState.currentProof = Object.freeze({
        file,
        id: canon.id,
        text: canon.text,
        digest: canon.digest,
        ledger: canon.ledger.sha256,
        folder,
        bytes: activeByteStore,
        authority: canon.documentAuthority,
        epoch: rapierGlobal.identity.epoch,
      });
      notesState.open = false;
      notesState.mode = true;
      doc.body.classList.remove('rapier-notes-open');
      renderEditorBlocks();
    }

    async function editBlockInEditor(editEl, nextParagraph) {
      const oldParagraph = editEl.ownText;
      requireProof(currentSourceText.split(oldParagraph).length === 2, 'editable_paragraph_ambiguous');
      const updated = currentSourceText.replace(oldParagraph, nextParagraph);
      editEl.ownText = nextParagraph;
      editEl.value = nextParagraph;
      currentSourceText = updated;
      const savePromise = (async () => {
        notesState.savingText = updated;
        try {
          const saved = await context._rapierNotesSave(notesState.current, updated, null, {input: true, exact: false});
          const canon = await folder.readCanonical({file: saved.file, id: saved.index.notes[saved.file].id});
          currentSourceText = canon.text;
          currentLedger = canon.ledger;
          notesState.index = canon.index;
          notesState.current = saved.file;
          notesState.currentProof = Object.freeze({
            file: saved.file,
            id: canon.id,
            text: canon.text,
            digest: canon.digest,
            ledger: canon.ledger.sha256,
            folder,
            bytes: activeByteStore,
            authority: canon.documentAuthority,
            epoch: rapierGlobal.identity.epoch,
          });
          context.__syncUi.changed('saved');
        } finally {
          notesState.savingText = null;
        }
      })();
      notesState.inputSaveTask = savePromise;
      try { await savePromise; }
      finally { if (notesState.inputSaveTask === savePromise) notesState.inputSaveTask = null; }
      renderEditorBlocks();
    }

    notesSettingsRoleBtn.addEventListener('click', () => {
      context.openDialog(settingsOverlay);
    });
    settingsClose.addEventListener('click', () => {
      context.closeDialog(settingsOverlay);
    });
    syncActBtn.addEventListener('click', () => {
      settingsOverlay.inert = true;
      settingsOverlay.setAttribute('aria-hidden', 'true');
      context.__syncUi.open({others: false});
    });
    syncOtherBtn.addEventListener('click', () => {
      settingsOverlay.inert = true;
      settingsOverlay.setAttribute('aria-hidden', 'true');
      context.__syncUi.open({others: true});
    });
    syncClose.addEventListener('click', () => {
      if (settingsOverlay.classList.contains('open')) {
        settingsOverlay.inert = false;
        settingsOverlay.setAttribute('aria-hidden', 'false');
      }
    });
    backToNotesBtn.addEventListener('click', () => {
      void (async () => {
        await context._rapierNotesFlush();
        notesState.open = true;
        doc.body.classList.add('rapier-notes-open');
        await rebuildCards();
      })();
    });

    await rebuildCards();
    bootFactsResolve();

    if (currentUrl.pathname === '/notes' && (currentUrl.search || (currentUrl.hash && currentUrl.hash !== '#sync-verify'))) {
      context.__syncUi.consume({params: new URLSearchParams(currentUrl.search), hash: currentUrl.hash});
    }

    realm = {
      context,
      doc,
      folder,
      store: activeByteStore,
      timers,
      get url() { return currentUrl.href; },
      editBlockInEditor,
      openNoteInEditor,
    };
    return realm;
  }

  async function handleAssign(targetHref) {
    const target = new URL(targetHref);
    if (target.origin === SITE) {
      if (target.pathname === '/sync/github') {
        let redirected = null;
        const returnCtx = vm.createContext({
          location: {
            origin: SITE,
            host: target.host,
            pathname: target.pathname,
            search: target.search,
            replace(dest) { redirected = new URL(dest, SITE).href; },
          },
          history: {replaceState() {}},
          navigator: {userAgent: 'Mozilla/5.0'},
          sessionStorage: createWebStorage(sessionMap),
          document: {getElementById: () => ({textContent: '', hidden: true, href: ''})},
          URLSearchParams,
          Date,
        });
        vm.runInContext(syncReturnScript, returnCtx);
        requireProof(redirected === SITE + '/notes', 'github_return_handoff_failed');
        await bootRealm(redirected);
        return;
      }
      await bootRealm(target.href);
      return;
    }
    const res = await dispatchHttp(target.href, {method: 'GET'}, {frameUrl: target.href, navigation: true});
    const html = await res.text();
    const ticketMatch = /name="id"\s+value="([^"]+)"/.exec(html) || /value="([^"]+)"\s+name="id"/.exec(html);
    requireProof(ticketMatch && html.includes('data-proof-consent'), 'consent_page_missing_ticket');
    row.consentPendingUrl = target.origin + '/__rapier-proof/consent?id=' + encodeURIComponent(ticketMatch[1]);
  }

  async function clickConsent() {
    const consentUrl = row.consentPendingUrl;
    row.consentPendingUrl = null;
    const res = await dispatchHttp(consentUrl, {method: 'GET'}, {frameUrl: consentUrl, navigation: true});
    requireProof(res.status === 302, 'consent_redirect_missing');
    const location = res.headers.get('location');
    requireProof(location, 'consent_location_missing');
    await handleAssign(location);
  }

  function isNodeVisible(el) {
    if (!el || row.consentPendingUrl) return false;
    if (el === realm.doc.body) return true;
    for (let at = el; at; at = at.parentElement) {
      if (at.hidden) return false;
      if (at.classList.contains('settings-overlay') && !at.classList.contains('open')) return false;
    }
    if (el.roleName === 'back to notes' && realm.doc.body.classList.contains('rapier-notes-open')) return false;
    if (el.id === 'editor-blocks' && realm.doc.body.classList.contains('rapier-notes-open')) return false;
    return true;
  }

  function makeLocator(resolveNodes) {
    const api = {
      count: async () => resolveNodes().length,
      isVisible: async () => {
        const n = resolveNodes()[0];
        return !!n && isNodeVisible(n);
      },
      isEnabled: async () => {
        const n = resolveNodes()[0];
        return !!n && !n.disabled && !n.closest('[inert]');
      },
      isEditable: async () => {
        const n = resolveNodes()[0];
        return !!n && !n.readOnly && !n.disabled && !n.closest('[inert]');
      },
      textContent: async () => {
        const n = resolveNodes()[0];
        return n ? n.textContent : null;
      },
      getAttribute: async name => {
        const n = resolveNodes()[0];
        return n ? n.getAttribute(name) : null;
      },
      click: async ({timeout = 15000} = {}) => {
        const start = Date.now();
        let n = null;
        while (Date.now() - start < timeout) {
          const nodes = resolveNodes();
          if (nodes.length === 1 && isNodeVisible(nodes[0]) && !nodes[0].disabled && !nodes[0].closest('[inert]')) {
            n = nodes[0];
            break;
          }
          await new Promise(r => setTimeout(r, 10));
        }
        requireProof(n, 'locator_click_not_actionable');
        n.click();
        await row.navigationChain;
        await new Promise(r => setImmediate(r));
      },
      check: async () => {
        const nodes = resolveNodes();
        requireProof(nodes.length === 1, 'locator_check_not_unique');
        const n = nodes[0];
        if (!n.checked) {
          n.checked = true;
          n.dispatch('change');
          await new Promise(r => setImmediate(r));
        }
      },
      fill: async val => {
        const nodes = resolveNodes();
        requireProof(nodes.length === 1, 'locator_fill_not_unique');
        const n = nodes[0];
        if (n.classList.contains('block-edit')) {
          await realm.editBlockInEditor(n, String(val));
        } else {
          n.value = String(val);
          n.dispatch('input');
          n.dispatch('change');
        }
        await new Promise(r => setImmediate(r));
      },
      waitFor: async ({state = 'visible', timeout = 15000} = {}) => {
        const start = Date.now();
        while (Date.now() - start < timeout) {
          const nodes = resolveNodes();
          const ok = state === 'attached' ? nodes.length > 0
            : state === 'hidden' ? (nodes.length === 0 || !isNodeVisible(nodes[0]))
            : (nodes.length > 0 && isNodeVisible(nodes[0]));
          if (ok) return;
          await new Promise(r => setTimeout(r, 10));
        }
        throw refused('wait_for_timeout_' + state);
      },
      locator: subSelector => makeLocator(() => resolveNodes().flatMap(n => n.querySelectorAll(subSelector))),
      filter: ({hasText}) => makeLocator(() => resolveNodes().filter(n => n.textContent.includes(hasText))),
      evaluate: async (fn, arg) => {
        const n = resolveNodes()[0];
        requireProof(n, 'locator_evaluate_missing');
        return fn(n, arg);
      },
    };
    return api;
  }

  const page = {
    url: () => realm.url,
    bringToFront: async () => {},
    goto: async targetUrl => { await bootRealm(targetUrl); },
    reload: async () => { await bootRealm(realm.url); },
    locator: selector => {
      if (selector === '[data-proof-consent]') {
        return {
          isVisible: async () => !!row.consentPendingUrl,
          click: async () => { await clickConsent(); },
        };
      }
      if (selector === 'body.rapier-first-ready') {
        return makeLocator(() => realm.doc.body.classList.contains('rapier-first-ready') ? [realm.doc.body] : []);
      }
      if (selector === 'body.rapier-boot-failed') {
        return makeLocator(() => realm.doc.body.classList.contains('rapier-boot-failed') ? [realm.doc.body] : []);
      }
      return makeLocator(() => realm.doc.body.querySelectorAll(selector));
    },
    getByRole: (role, {name, exact} = {}) => {
      if (role === 'switch') {
        assert.ok(name instanceof RegExp);
        return makeLocator(() => {
          const all = [];
          const walk = node => {
            if (node.getAttribute?.('role') === 'switch' && name.test(node.getAttribute('aria-label') ?? node.textContent)) all.push(node);
            for (const c of node.children || []) walk(c);
          };
          walk(realm.doc.body);
          return all;
        });
      }
      assert.equal(role, 'button');
      assert.equal(exact, true);
      return makeLocator(() => {
        const all = [];
        const walk = node => {
          if (node.roleName === name) all.push(node);
          for (const c of node.children) walk(c);
        };
        walk(realm.doc.body);
        return all;
      });
    },
    getByLabel: (labelText, {exact} = {}) => {
      assert.equal(exact, true);
      return makeLocator(() => {
        const labels = realm.doc.body.querySelectorAll('label.export-choice');
        const matches = [];
        for (const lbl of labels) {
          const span = lbl.querySelector('span.export-choice__label');
          if (span && span.textContent === labelText) {
            const input = lbl.querySelector('input');
            if (input) matches.push(input);
          }
        }
        return matches;
      });
    },
    evaluate: async (fn, arg) => {
      await row.navigationChain;
      const src = typeof fn === 'function'
        ? `(${fn.toString()})(${arg === undefined ? '' : JSON.stringify(arg)})`
        : String(fn);
      const result = vm.runInContext(src, realm.context);
      if (!result || typeof result.then !== 'function') return result;
      let timer = null;
      try {
        return await Promise.race([
          result,
          new Promise((_, reject) => {
            timer = setTimeout(() => {
              try { realm.context.__as622SaveProbe?.release?.(); } catch {}
              reject(refused('stop_api_deadlocked_on_folder_lease'));
            }, 5000);
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    },
    waitForFunction: async (fn, arg, {timeout = 15000} = {}) => {
      const start = Date.now();
      while (Date.now() - start < timeout) {
        if (await page.evaluate(fn, arg)) return;
        await new Promise(r => setTimeout(r, 10));
      }
      throw refused('wait_for_function_timeout');
    },
    frames: () => {
      const list = [{
        url: () => realm.url,
        evaluate: (fn, arg) => page.evaluate(fn, arg),
      }];
      if (['cloudflare', 'webdav', 's3'].includes(provider) && row.scope?.origin) {
        const relayUrl = SITE + '/plain-storage.html#' + encodeURIComponent(row.scope.origin);
        list.push({
          url: () => relayUrl,
          evaluate: async (_fn, targetUrl) => {
            const resp = await dispatchHttp(targetUrl, {}, {frameUrl: relayUrl, navigation: false});
            return resp.status;
          },
        });
      }
      return list;
    },
    mainFrame: () => ({
      url: () => realm.url,
      evaluate: async (_fn, targetUrl) => {
        const resp = await dispatchHttp(targetUrl, {}, {frameUrl: realm.url, navigation: false});
        return resp.status;
      },
    }),
  };

  return {
    row,
    page,
    diskData,
    boot: () => bootRealm(SITE + '/notes' + (provider === 'cloudflare' ? '#sync-verify' : '')),
    openNoteInEditor: name => realm.openNoteInEditor(name),
    close: async () => { if (realm?.folder) await realm.folder.close(); },
  };
}

export async function runProviderTail(provider, {
  runId = randomBytes(12).toString('hex'),
  continueAfterFailure = false,
} = {}) {
  requireProof(PROVIDERS.includes(provider), 'fixture_identity_invalid');
  const facts = makeFixture(provider, runId);
  if (provider === 'github') facts.expectedRepository = 'owner/notes';
  const registration = publicFixtures[provider];
  const doubles = await openProviderDoubles({provider, runId});
  const devices = [
    createDeviceProfile({label: 'A', provider, facts, doubles}),
    createDeviceProfile({label: 'B', provider, facts, doubles}),
  ];
  const rows = devices.map(d => d.row);
  const pages = devices.map(d => d.page);

  const checks = new Map(TAIL_STEPS.map(step => [step, {name: step, result: 'NOT_RUN'}]));
  const saveCases = new Map();
  const failures = [];

  const wait = async (code, fn, timeout = 20000) => {
    const start = Date.now();
    for (;;) {
      if (await fn()) return;
      requireProof(Date.now() - start < timeout, code);
      await new Promise(r => setTimeout(r, 15));
    }
  };
  const call = (i, method, ...args) => pages[i].evaluate(({method, args}) => globalThis.__as616?.[method]?.(...args), {method, args});
  const snapshot = i => call(i, 'snapshot').then(r => r?.ok ? r.value : null);
  const settled = async i => {
    await Promise.allSettled([...rows[i].observations]);
    const s = await snapshot(i);
    return !!s && !s.busy && rows[i].pending === 0;
  };
  const idle = i => wait('sync_not_idle', () => settled(i), 20000);

  const sync = async (i, expected = true) => {
    let answer;
    for (let n = 0; n < 3; n++) {
      answer = await call(i, 'sync');
      if (answer?.code !== 'busy' && answer?.value?.reason !== 'notes_sync_busy') break;
      await idle(i);
    }
    const complete = answer?.ok && answer.value?.synced && answer.value.complete && !answer.value.held && !answer.value.conflicts;
    if (expected) requireProof(complete, 'sync_not_complete:' + (answer?.value?.reason || answer?.code || 'unknown'));
    await idle(i);
    if (expected) requireProof((await snapshot(i))?.coreSettled === true, 'core_publication_waiting');
    return answer;
  };

  const exact = async (i, name, phase, trashed = false) => {
    const answer = await call(i, 'read');
    const noteRow = answer?.value?.notes?.[name];
    const pic = answer?.value?.picture;
    const bytes = Buffer.from(facts.picture.base64, 'base64');
    requireProof(answer?.ok && noteRow?.sha256 === sha(facts.texts[phase]) && noteRow.bytes === Buffer.byteLength(facts.texts[phase]) &&
      noteRow.trashed === trashed && /^[a-f0-9]{64}$/.test(noteRow.identity || ''), 'note_bytes_or_trash_differ');
    requireProof(answer.value.liveNotes.every(n => [facts.note, facts.renamed, facts.reconnect].includes(n)), 'unexpected_live_note');
    requireProof(pic?.sha256 === sha(bytes) && pic.bytes === bytes.length && pic.decoded, 'picture_bytes_or_decode_differ');
    return answer.value;
  };

  const mutate = async (i, method, ...args) => {
    await idle(i);
    const res = await call(i, method, ...args);
    requireProof(res?.ok, 'notes_' + method + '_refused:' + (res?.code || 'unknown'));
  };

  const openSync = async (i, others = false) => {
    const page = pages[i], overlay = page.locator('#notes-sync-overlay');
    if (await overlay.isVisible()) return;
    const settings = page.locator('#rapier-notes-settings-overlay');
    if (!await settings.isVisible()) {
      const back = page.getByRole('button', {name: 'back to notes', exact: true});
      if (await back.isVisible()) await back.click();
      await page.getByRole('button', {name: 'notes settings', exact: true}).click();
      await settings.waitFor({state: 'visible'});
    }
    await settings.locator('[data-notes-act="' + (others ? 'sync-other' : 'sync') + '"]').click();
    await overlay.waitFor({state: 'visible'});
  };

  const revocationAttempt = async i => {
    await openSync(i);
    await idle(i);
    const row = rows[i], ticket = {refused: 0};
    requireProof(row.scope && !row.probe, 'revocation_scope_missing');
    row.probe = ticket;
    row.probeAttempts++;
    try {
      const answer = await call(i, 'sync');
      await idle(i);
      requireProof(answer?.ok && answer.value && !answer.value.refused &&
        !['notes_locked', 'notes_sync_locked', 'notes_sync_not_configured', 'pro_required'].includes(answer.value.reason),
        'revocation_probe_wrong_gate:' + (answer?.value?.reason || answer?.code));
      return {answer, refused: ticket.refused};
    } finally {
      row.probe = null;
    }
  };

  const unrelatedControl = async i => {
    const row = rows[i], ticket = {refused: 0};
    requireProof(row.scope && !row.probe, 'revocation_scope_missing');
    const frame = ['cloudflare', 'webdav', 's3'].includes(provider)
      ? pages[i].frames().find(f => {
          try {
            const at = new URL(f.url());
            return at.origin === SITE && at.pathname === '/plain-storage.html' && decodeURIComponent(at.hash.slice(1)) === row.scope.origin;
          } catch { return false; }
        })
      : pages[i].mainFrame();
    requireProof(frame, 'storage_relay_not_found');
    row.probe = ticket;
    try {
      const status = await frame.evaluate(url => fetch(url).then(r => r.status), doubles.unrelatedRefusal());
      await idle(i);
      requireProof(status === 401 && ticket.refused === 0, 'unrelated_refusal_qualified');
      row.unrelatedControlRefused = true;
    } finally {
      row.probe = null;
    }
  };

  const connect = async (i, again = false) => {
    const page = pages[i], key = ['webdav', 's3'].includes(provider);
    await wait('notes_ui_missing', async () => (await snapshot(i))?.ready === true);
    await openSync(i, !again && provider !== 'cloudflare');
    const button = page.locator('[data-sync-key="' + (provider === 'cloudflare' ? 'cloudflare' : key ? 'plain-key:' + provider : 'provider:' + provider) + '"]');
    if (!key || !again) await button.click();
    let submitted = false;
    await wait('connection_not_completed', async () => {
      const consent = page.locator('[data-proof-consent]');
      if (await consent.isVisible()) { await consent.click(); return false; }
      const s = await snapshot(i);
      if (!s || s.busy) return false;
      if (s.connected && s.authorized && rows[i].pending === 0) {
        requireProof(s.core === true, 'selected_core_not_active');
        requireProof(provider === 'cloudflare' ? s.proUnlocked === false : s.proUnlocked === true, 'entitlement_state_not_proved');
        if (provider === 'github') requireProof(s.repositoryMatches === true, 'github_repository_not_selected');
        if (again) requireProof(s.destination === rows[i].destination && s.connection === rows[i].connection && s.corePlace === rows[i].corePlace, 'reauthorization_changed_destination');
        else Object.assign(rows[i], {destination: s.destination, connection: s.connection, corePlace: s.corePlace,
          ...(provider === 'github' ? {githubSharedDestination: s.githubSharedDestination, githubBindingFacts: s.githubBindingFacts} : {})});
        const projection = await call(i, 'scope');
        const scope = projection?.ok && publicScope(provider, projection.value, registration);
        requireProof(scope, 'destination_request_scope_unavailable');
        const scopeSha256 = sha(JSON.stringify(scope));
        if (again) requireProof(scopeSha256 === rows[i].scopeSha256, 'reauthorization_changed_request_scope');
        else Object.assign(rows[i], {scope, scopeSha256});
        return true;
      }
      if (key && !submitted) {
        const labels = {endpoint: provider === 'webdav' ? 'webdav address' : 'endpoint', username: 'user name', password: 'app password',
          bucket: 'bucket', region: 'region', accessKeyId: 'access key id', secretAccessKey: 'secret access key'};
        if (again) await doubles.restore();
        for (const [field, value] of Object.entries(doubles.testFields)) await page.getByLabel(labels[field], {exact: true}).fill(value);
      } else if (!s.authorized || key) return false;
      const control = page.locator('[data-sync-key="' + (again && key ? 'sync' : 'plain-connect') + '"]');
      if (!submitted && await control.isVisible()) {
        const field = page.getByLabel('folder name', {exact: true});
        if (await field.isVisible()) await field.fill(facts.place);
        submitted = true;
        await control.click();
      }
      return false;
      const alertText = await page.evaluate(() => {
        const ps = document.getElementById('notes-sync-overlay')?.querySelectorAll('p') || [];
        const a = ps.find(p => p.getAttribute('role') === 'alert');
        return a ? a.textContent : '';
      });
      if (alertText) throw refused('connect_ui_alert:' + alertText);
      return false;
    }, 30000);
    await idle(i);
  };

  const runRow = async (name, fn) => {
    if (process.env.TAIL_TRACE) console.error('-> ROW', provider, name);
    try {
      await fn();
      checks.set(name, {name, result: 'PASS'});
      if (process.env.TAIL_TRACE) console.error('<- PASS', provider, name);
    } catch (error) {
      const code = error?.proofCode || error?.code || error?.message || 'row_failed';
      checks.set(name, {name, result: 'FAIL', code});
      if (process.env.TAIL_TRACE) console.error('<- FAIL', provider, name, code);
      failures.push({step: name, code, message: String(error?.message || error)});
      if (!continueAfterFailure) throw error;
    }
  };

  try {
    await devices[0].boot();
    await devices[1].boot();

    await connect(0);
    await connect(1);
    requireProof(rows[0].corePlace === rows[1].corePlace && !!rows[0].corePlace &&
      (provider === 'github'
        ? rows[0].githubSharedDestination === rows[1].githubSharedDestination && rows[0].scopeSha256 === rows[1].scopeSha256
        : rows[0].destination === rows[1].destination), 'different_destinations');

    await pages[0].evaluate(async ({renamed, merged}) => {
      const w = globalThis.__rapierNotesWitness();
      const created = await w.store.folder.create(merged, renamed, {}, undefined, {});
      if (created.file !== renamed) throw new Error('converged_setup_name_changed');
      await w.folderChanged();
      await w.syncUi.handoffLocal();
    }, {renamed: facts.renamed, merged: facts.texts.merged});
    await idle(0);
    await sync(0);
    await sync(1);
    for (const i of [0, 1]) {
      const res = await exact(i, facts.renamed, 'merged', false);
      requireProof(res.notes[facts.note].sha256 === null, 'old_name_remains_after_sync');
    }
    await devices[1].openNoteInEditor(facts.renamed);

    await runRow('delete_recoverable_in_both_profiles', async () => {
      await mutate(0, 'remove', sha(facts.texts.merged));
      await sync(0);
      await sync(1);
      await exact(0, facts.renamed, 'merged', true);
      await exact(1, facts.renamed, 'merged', true);
    });

    await runRow('revoked_access_refused', async () => {
      const coldRevocation = ['drive', 'dropbox'].includes(provider);
      if (coldRevocation) {
        await openSync(1);
        const remember = pages[1].getByRole('switch', {name: /^remember this device/});
        requireProof(await remember.isVisible(), 'remembered_probe_unavailable');
        if (await remember.getAttribute('aria-checked') === 'false') await remember.click();
        await idle(1);
      }
      await openSync(1);
      await unrelatedControl(1);
      await doubles.revoke();
      if (coldRevocation) {
        await pages[1].reload();
        await wait('cold_sync_ui_missing', async () => (await snapshot(1))?.ready === true);
      }
      const attempt = await revocationAttempt(1);
      requireProof(attempt.refused > 0, 'revoked_access_not_refused');
    });

    await runRow('revoked_edit_retained', async () => {
      const afterRefusal = await snapshot(1);
      requireProof(afterRefusal?.destination === rows[1].destination && afterRefusal.connection === rows[1].connection, 'revocation_changed_destination');
      rows[1].offline = true;
      try {
        await mutate(1, 'reconnect');
        await exact(1, facts.reconnect, 'reconnect');
        requireProof(await doubles.absenceProbe(facts.reconnect, rows[1].scope.folder), 'queued_note_already_remote');
      } finally {
        rows[1].offline = false;
      }
      const queued = await revocationAttempt(1);
      requireProof(queuedRevocationRefused(queued), 'queued_revocation_not_proved');
      await exact(1, facts.reconnect, 'reconnect');
      requireProof(await doubles.absenceProbe(facts.reconnect, rows[1].scope.folder), 'revoked_note_reached_storage');
      rows[1].queuedNoteAbsent = true;
      rows[1].absenceEvidence = 'independent fixture backend read';
    });

    await runRow('reauthorized_same_destination', async () => {
      requireProof((await call(1, 'lock'))?.ok, 'session_lock_refused');
      await connect(1, true);
      await sync(1);
      const reauthorized = await snapshot(1);
      const verifiedScope = await call(1, 'scope');
      requireProof(reauthorized?.destination === rows[1].destination &&
        reauthorized.connection === rows[1].connection &&
        reauthorized.corePlace === rows[1].corePlace &&
        verifiedScope?.ok &&
        sha(JSON.stringify(publicScope(provider, verifiedScope.value, registration))) === rows[1].scopeSha256,
        'reauthorized_destination_not_verified');
    });

    await runRow('queued_edit_and_picture_synced', async () => {
      if (!rows[0].reauthorizedForAbsence) {
        requireProof((await call(0, 'lock'))?.ok, 'session_lock_refused');
        await connect(0, true);
      }
      await sync(0);
      const readA = await exact(0, facts.reconnect, 'reconnect');
      const readB = await exact(1, facts.reconnect, 'reconnect');
      await exact(0, facts.renamed, 'merged', true);
      await exact(1, facts.renamed, 'merged', true);
      requireProof(readA.liveNotes.length === 1 && readA.liveNotes[0] === facts.reconnect &&
        readB.liveNotes.length === 1 && readB.liveNotes[0] === facts.reconnect, 'unexpected_duplicate_or_missing_live_note');
      requireProof(!await doubles.absenceProbe(facts.reconnect, rows[1].scope.folder), 'reauthorized_note_missing_remotely');
    });

    try {
      await runSaveCases({
        page: pages[1],
        facts,
        openSync: () => openSync(1),
        wait,
        requests: () => rows[1].requests,
        pendingRequests: () => rows[1].pending,
        prepareCold: async () => {
          await openSync(1);
          await idle(1);
          const remember = pages[1].getByRole('switch', {name: /^remember this device/});
          if (await remember.isVisible()) { if (await remember.getAttribute('aria-checked') === 'false') await remember.click(); await idle(1); }
        },
        coldReload: async () => {
          const before = rows[1].requests;
          await pages[1].goto(SITE + '/notes' + (provider === 'cloudflare' ? '#sync-verify' : ''));
          await pages[1].locator('body.rapier-first-ready').waitFor({state: 'attached'});
          requireProof(await pages[1].locator('body.rapier-boot-failed').count() === 0, 'cold_page_boot_failed');
          const proUnlocked = await pages[1].evaluate(() => globalThis.RapierPlatform?.pro?.state?.()?.unlocked === true);
          requireProof(provider === 'cloudflare' ? !proUnlocked : proUnlocked, 'cold_page_entitlement_not_restored');
          requireProof(rows[1].requests === before, 'cold_page_dispatched_before_save');
          return {sameProfile: true, typedVerificationEntry: provider === 'cloudflare', providerRequests: 0, proUnlocked};
        },
        prepareSyncForm: async () => {
          if (!['webdav', 's3'].includes(provider)) return;
          const secretLabel = provider === 'webdav' ? 'app password' : 'secret access key';
          if (!await pages[1].getByLabel(secretLabel, {exact: true}).isVisible()) return;
          const labels = {endpoint: provider === 'webdav' ? 'webdav address' : 'endpoint', username: 'user name', password: 'app password',
            bucket: 'bucket', region: 'region', accessKeyId: 'access key id', secretAccessKey: 'secret access key'};
          for (const [field, value] of Object.entries(doubles.testFields))
            await pages[1].getByLabel(labels[field], {exact: true}).fill(value);
        },
        holdResponse: () => {
          requireProof(!rows[1].replyHold || rows[1].replyHold.status().released, 'provider_reply_delay_already_armed');
          let release, entered = false, released = false, observation = null;
          const held = new Promise(done => { release = done; });
          return rows[1].replyHold = Object.freeze({
            async enter({status, method}) {
              if (entered || released || !Number.isInteger(status) || status < 200 || status >= 300) return;
              entered = true; observation = {status, method};
              await held;
            },
            status: () => ({entered, released, observation}),
            release() { released = true; release(); },
          });
        },
        record: async (name, result) => {
          requireProof(SAVE_STEPS.includes(name) && !saveCases.has(name), 'save_case_receipt_invalid');
          saveCases.set(name, result);
          if (process.env.TAIL_TRACE) console.error('<- SAVE_CASE', provider, name, result.result, result.code || '');
          checks.set(name, {name, result: result.result, ...(result.code ? {code: result.code} : {})});
          if (result.result !== 'PASS') {
            failures.push({step: name, code: result.code || 'save_case_failed', message: result.code || 'save_case_failed'});
          }
        },
        doubles: true,
      });
    } catch (error) {
      if (!continueAfterFailure && !failures.length) {
        failures.push({step: 'save_cases', code: error?.proofCode || 'save_case_failed', message: String(error?.message || error)});
      }
    }

    const failedCase = [...saveCases.values()].find(r => r.result !== 'PASS');
    if (failedCase && !failures.some(f => f.code === failedCase.code)) {
      failures.push({step: 'save_cases', code: failedCase.code || 'save_case_failed', message: failedCase.code || 'save_case_failed'});
    }
    const summary = doubles.summary();
    requireProof(!summary.failures && !summary.unsupported, 'double_transport_incomplete');
    return {
      provider,
      result: failures.length === 0 && [...checks.values()].every(c => c.result === 'PASS') ? 'PASS' : 'FAIL',
      checks: [...checks.values()],
      failures,
      doubles: summary,
      notRunInNode: [
        'Browser pixel decode, CSS layout visibility, elementFromPoint, and PNG screenshots in picture()',
        'Cross-document iframe MessageChannel postMessage HTML boundary for plain-storage.html',
        'Interactive Chromium Pro license sheet UI (#pro-sheet-overlay) and live external OAuth consent pages',
      ],
    };
  } catch (error) {
    if (!failures.length) {
      failures.push({step: 'journey_tail', code: error?.proofCode || error?.code || 'journey_tail_failed', message: String(error?.message || error)});
    }
    return {
      provider,
      result: 'FAIL',
      checks: [...checks.values()],
      failures,
      doubles: doubles.summary(),
      notRunInNode: [
        'Browser pixel decode, CSS layout visibility, elementFromPoint, and PNG screenshots in picture()',
        'Cross-document iframe MessageChannel postMessage HTML boundary for plain-storage.html',
        'Interactive Chromium Pro license sheet UI (#pro-sheet-overlay) and live external OAuth consent pages',
      ],
    };
  } finally {
    await Promise.allSettled(devices.map(d => d.close()));
    await doubles.close();
  }
}

async function main() {
  const {values} = parseArgs({
    options: {
      provider: {type: 'string'},
      out: {type: 'string'},
      'continue-after-failure': {type: 'boolean', default: false},
    },
    strict: true,
  });
  const selected = values.provider ? [values.provider] : PROVIDERS;
  for (const p of selected) requireProof(PROVIDERS.includes(p), 'unknown_provider:' + p);

  const results = [];
  for (const provider of selected) {
    const report = await runProviderTail(provider, {
      continueAfterFailure: values['continue-after-failure'],
    });
    results.push(report);
    for (const check of report.checks) {
      if (check.result !== 'NOT_RUN') {
        process.stdout.write(`${check.result} ${provider} ${check.name}${check.code ? ' ' + check.code : ''}\n`);
      }
    }
    process.stdout.write(`SUMMARY ${provider} ${report.result}${report.failures.length ? ' (' + report.failures.map(f => f.step + ':' + f.code).join(', ') + ')' : ''}\n`);
  }

  if (values.out) {
    const outPath = resolve(values.out);
    await mkdir(dirname(outPath), {recursive: true});
    await writeFile(outPath, JSON.stringify({recordedAt: new Date().toISOString(), node: process.version, results}, null, 2) + '\n');
  }

  if (results.some(r => r.result !== 'PASS')) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === __filename) {
  main().catch(err => { console.error(err); process.exitCode = 1; });
}

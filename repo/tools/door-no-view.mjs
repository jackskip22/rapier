// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFile, writeFile} from 'node:fs/promises';
import {dirname, resolve} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath} from 'node:url';
import {EDITOR_PLUGINS} from '../agent/editor.mjs';
import {TOOLS, mcpDescriptors, publishedSchema, UI_RESOURCE} from '../agent/catalog.mjs';
import {createPaintPNGCodec} from '../draw/paint-png.mjs';
import {handleMcp, PROTOCOL_VERSION} from '../mcp/worker.mjs';
import {exportRenderer} from '../mcp/export-port.mjs';
import {PREFERENCE_DEFINITIONS} from '../shell/preferences.mjs';
import {rateLimitBinding, realBudgetBinding, stubRuntime, toolValue} from './witnesses/_hosted-lib.mjs';
import {randomBytes} from 'node:crypto';
import {consistentGrants} from '../mcp/oauth.mjs';
import {mintAccessToken} from '../mcp/oauth-access.mjs';
import {editorSecretKeyMaterial} from '../mcp/editor-keys.mjs';
import {createPlainKeySession} from '../notes/sync-plain-keys.mjs';
import {createRememberedDevice} from '../notes/sync-device.mjs';
import {owned, memoryDevice} from './witnesses/_notes-rig.mjs';
import {openProviderDoubles} from './sync-journey-tail.mjs';
import {fixture as providerFixture} from './live/fixtures.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(HERE, '..');
export const DEFAULT_TABLE_PATH = resolve(REPO_ROOT, '../docs/door-no-view.md');
const EXPECTED_TOOL_NAMES = Object.freeze(['open', 'read', 'edit', 'undo', 'show', 'export', 'convert', 'feedback']);

function localFeedbackD1() {
  const db = new DatabaseSync(':memory:');
  db.exec(
    "CREATE TABLE feedback (id TEXT NOT NULL PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('bug','idea','other')), " +
    'message TEXT NOT NULL, version TEXT NOT NULL, source TEXT NOT NULL, received_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, tool TEXT, host TEXT)',
  );
  const prepared = (sql, args = []) => ({
    sql,
    args,
    bind: (...values) => prepared(sql, values),
    run: async () => ({success: true, meta: {changes: db.prepare(sql).run(...args).changes}}),
    first: async () => {
      const row = db.prepare(sql).get(...args);
      return row ? {...row} : null;
    },
  });
  return {
    db,
    prepare: sql => prepared(sql),
    async batch(statements) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const out = statements.map(({sql, args}) => ({success: true, meta: {changes: db.prepare(sql).run(...args).changes}}));
        db.exec('COMMIT');
        return out;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
  };
}

async function ensureHostedTextRenderer() {
  if (exportRenderer()) return 'configured';
  try {
    (await import('../mcp/render-export.mjs')).configureHostedExportRenderer();
    return 'render-export';
  } catch (error) {
    if (error?.code !== 'ERR_MODULE_NOT_FOUND') throw error;
    throw new Error('The no-view table needs repo/mcp\'s packages: run npm ci in repo/mcp. ' + error.message);
  }
}

export async function createNoViewClient({url = null, envOverrides = {}, authorization = null, env: sharedEnv = null} = {}) {
  const rendererMode = url ? 'remote' : await ensureHostedTextRenderer();
  const d1 = url ? null : localFeedbackD1();
  const env = url ? null : sharedEnv ?? stubRuntime({
    FIXTURE_KIND: 'anonymous',
    BUDGET: realBudgetBinding(),
    MODEL_CALLS: rateLimitBinding(6000),
    EDITOR_CALLS: rateLimitBinding(6000),
    FEEDBACK_DB: d1,
    OAUTH_AUTHORIZATION_SERVER: class {},
    OAUTH_ERROR: class extends Error {},
    ...envOverrides,
  });
  const endpoint = url || 'https://rapier.example/mcp';
  let nextId = 1;
  let sessionId = null;

  async function sendHttp(targetUrl, init) {
    if (url) return fetch(targetUrl, init);
    return handleMcp(new Request(targetUrl, init), env);
  }

  async function rpc(method, params = {}) {
    const isNotification = method.startsWith('notifications/');
    const id = isNotification ? undefined : nextId++;
    const headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': PROTOCOL_VERSION,
      ...(sessionId ? {'Mcp-Session-Id': sessionId} : {}),
      ...(authorization ? {Authorization: authorization} : {}),
    };
    const response = await sendHttp(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({jsonrpc: '2.0', ...(id !== undefined ? {id} : {}), method, params}),
    });
    if (method === 'initialize') {
      sessionId = response.headers.get('Mcp-Session-Id');
    }
    const text = await response.text();
    return {status: response.status, headers: response.headers, body: text ? JSON.parse(text) : null};
  }

  const init = await rpc('initialize', {
    protocolVersion: PROTOCOL_VERSION,
    capabilities: {},
    clientInfo: {name: url ? 'd1-read-replay' : 'no-view-standin', version: '1.0.0'},
  });
  assert.equal(init.status, 200, 'initialize HTTP 200');
  assert.equal(init.body?.error, undefined, 'initialize succeeded');
  const note = await rpc('notifications/initialized', {});
  assert.equal(note.status, 202, 'notifications/initialized HTTP 202');

  async function callTool(name, args = {}) {
    const {status, body} = await rpc('tools/call', {name, arguments: args});
    assert.equal(status, 200, `${name} HTTP status`);
    assert.equal(body?.error, undefined, `${name} JSON-RPC error: ${JSON.stringify(body?.error)}`);
    const raw = body.result;
    const value = toolValue(raw) || {};
    const isError = raw?.isError === true;
    const outcome = typeof value.outcome === 'string' ? value.outcome : (isError ? 'refused' : 'ok');
    const reason = typeof value.reason === 'string'
      ? value.reason
      : typeof value.receipt?.reason === 'string'
        ? value.receipt.reason
        : null;
    const works = !isError && reason === null;
    return {
      result: works ? 'works' : 'refuses',
      outcome,
      reason: reason ?? '-',
      isError,
      value,
      raw,
    };
  }

  return {
    env,
    endpoint,
    rendererMode,
    rpc,
    callTool,
    sendHttp,
    close() {
      d1?.db?.close();
    },
  };
}

const NOTE_FILE = 'Launch Checklist.md';
async function ownerCookie(env, ownerId) {
  const key = await crypto.subtle.importKey('raw', editorSecretKeyMaterial(env.EDITOR_KEY_SECRET, 'rapier-anonymous-owner-v1\0'),
    {name: 'HMAC', hash: 'SHA-256'}, false, ['sign']);
  const body = `ro1.${ownerId}.${Date.now()}`;
  return '__Host-rapier-owner=' + body + '.' + Buffer.from(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body))).toString('base64url');
}
export async function connectAccount(env, ownerId = 'owner_' + randomBytes(32).toString('base64url').slice(0, 43)) {
  const connectionId = 'connection_' + randomBytes(32).toString('base64url').slice(0, 43), grantId = 'grant_' + randomBytes(16).toString('base64url');
  const clientId = 'https://chat.example/client', audience = env.OAUTH_ORIGIN + '/mcp', scopes = ['rapier:read', 'rapier:write'];
  await consistentGrants(env).OAUTH_KV.put('grant:' + ownerId + ':' + grantId, JSON.stringify({id: grantId, userId: ownerId, clientId,
    metadata: {connectionId}, resource: audience, scope: scopes, expiresAt: Math.floor(Date.now() / 1000) + 86400}));
  const token = await mintAccessToken(env.EDITOR_KEY_SECRET, {ownerId, connectionId, grantId, clientId, audience, scopes}, {now: Date.now()});
  return createNoViewClient({env, authorization: 'Bearer ' + token});
}
export async function openAccount(env) {
  const runId = randomBytes(12).toString('hex'), origin = env.ALLOWED_ORIGINS;
  const doubles = await openProviderDoubles({provider: 'webdav', runId});
  const withOrigin = async (input, init, send, extra = {}) => {
    const req = input instanceof Request ? input : new Request(String(input), init);
    const headers = new Headers(req.headers);
    if (!headers.has('Origin')) headers.set('Origin', origin);
    for (const [k, v] of Object.entries(extra)) headers.set(k, v);
    const body = ['GET', 'HEAD'].includes(req.method) ? undefined : await req.arrayBuffer();
    return send(new Request(req.url, {method: req.method, headers, body}));
  };
  const storeFetch = (input, init = {}) => withOrigin(input, init, req => doubles.fetch(req));
  env.NOTES_FETCH = storeFetch;
  const ownerId = 'owner_' + randomBytes(32).toString('base64url').slice(0, 43), cookie = await ownerCookie(env, ownerId);
  const doorFetch = (input, init = {}) => withOrigin(input, init, req => handleMcp(req, env), {Cookie: cookie});
  const row = owned('no-view-' + runId);
  const session = createPlainKeySession({folder: row.folder, fetch: storeFetch, doorFetch, doorStorage: memoryDevice(),
    device: createRememberedDevice({storage: memoryDevice()}), origin});
  await row.folder.create('# Launch Checklist\n\n- [ ] Fuel check\n', NOTE_FILE);
  await session.connect({provider: 'webdav', place: providerFixture('webdav', runId).place, settings: doubles.testFields, remember: true});
  await session.syncNow();
  const granted = await session.grantDoor({doorOrigin: env.OAUTH_ORIGIN});
  assert.equal(granted.ownerBound, true, 'Agent access turned on while signed in binds the library to the account');
  const client = await connectAccount(env, ownerId);
  const opened = await client.callTool('open', {text: '# Account workspace\n\nBody.\n', filename: 'account.md'});
  assert.equal(opened.result, 'works', 'the connected account opens its own workspace');
  const found = await client.callTool('read', {document: opened.value.document, search: ''});
  const note = found.value.notes?.find(n => n.file === NOTE_FILE);
  assert.ok(note, 'the granted library lists its note through the account');
  const read = await client.callTool('read', {document: opened.value.document, note: note.note_ref});
  return {client, doc: opened.value.document, editorUrl: opened.value.editor_url, noteRef: note.note_ref, revision: read.value.revision,
    async close() { await session.pause().catch(() => {}); await row.folder.close(); await doubles.close(); }};
}

async function makeSeedPngDataUrl() {
  const width = 24, height = 24;
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const inside = x >= 5 && x < 19 && y >= 5 && y < 19;
      data[idx] = inside ? 24 : 250;
      data[idx + 1] = inside ? 96 : 248;
      data[idx + 2] = inside ? 196 : 244;
      data[idx + 3] = 255;
    }
  }
  return createPaintPNGCodec().compressed({width, height, data});
}

export function collectSchemaEnums(schema, path = '', insideNot = false) {
  const found = [];
  if (!schema || typeof schema !== 'object') return found;
  if (!insideNot && Array.isArray(schema.enum)) {
    found.push({path, values: [...schema.enum]});
  }
  if (schema.properties && typeof schema.properties === 'object') {
    for (const [key, child] of Object.entries(schema.properties)) {
      found.push(...collectSchemaEnums(child, path ? `${path}.${key}` : key, insideNot));
    }
  }
  if (schema.items && typeof schema.items === 'object') {
    found.push(...collectSchemaEnums(schema.items, `${path}[]`, insideNot));
  }
  if (schema.not && typeof schema.not === 'object') {
    found.push(...collectSchemaEnums(schema.not, path, true));
  }
  for (const branchKey of ['oneOf', 'anyOf', 'allOf', 'then', 'else']) {
    const branch = schema[branchKey];
    if (Array.isArray(branch)) {
      for (const item of branch) found.push(...collectSchemaEnums(item, path, insideNot));
    } else if (branch && typeof branch === 'object') {
      found.push(...collectSchemaEnums(branch, path, insideNot));
    }
  }
  const byPath = new Map();
  for (const entry of found) {
    if (!byPath.has(entry.path)) byPath.set(entry.path, new Set());
    for (const v of entry.values) byPath.get(entry.path).add(v);
  }
  return [...byPath.entries()].map(([p, set]) => ({path: p, values: [...set]}));
}

function getAtPath(obj, path) {
  const parts = path.split('.');
  let cur = [obj];
  for (const part of parts) {
    const arrayItem = part.endsWith('[]');
    const key = arrayItem ? part.slice(0, -2) : part;
    const next = [];
    for (const item of cur) {
      if (!item || typeof item !== 'object') continue;
      const val = key ? item[key] : item;
      if (arrayItem) {
        if (Array.isArray(val)) next.push(...val);
      } else if (val !== undefined) {
        next.push(val);
      }
    }
    cur = next;
  }
  return cur;
}

function preferenceSampleValue(name) {
  const def = PREFERENCE_DEFINITIONS[name];
  assert.ok(def, `Missing PREFERENCE_DEFINITIONS entry for ${name}`);
  if (Array.isArray(def.values) && def.values.length) return def.values[0];
  return def.fallback;
}

const NOTE_PLACEHOLDER_REF = 'note_000000000000000000000000';
const ACCOUNT_NOTES = 'Through the connected account\'s Notes library (Agent access turned on while signed in, no pairing code).';

export function buildRowDefinitions() {
  const readProps = TOOLS.find(t => t.name === 'read').inputSchema.properties;
  const editColourEnum = TOOLS.find(t => t.name === 'edit').inputSchema.properties.fields.properties.colour.enum;
  const showProps = TOOLS.find(t => t.name === 'show').inputSchema.properties;
  const exportProps = TOOLS.find(t => t.name === 'export').inputSchema.properties;
  const convertProps = TOOLS.find(t => t.name === 'convert').inputSchema.properties;
  const feedbackProps = TOOLS.find(t => t.name === 'feedback').inputSchema.properties;

  const rows = [];
  const add = row => rows.push(row);

  add({
    tool: 'open',
    call: 'open {text, filename}',
    result: 'works',
    outcome: 'created',
    reason: '-',
    standing: 'works',
    note: 'Creates a hosted workspace with Markdown source and returns its private document capability.',
    args: ctx => ({text: ctx.seedMarkdown, filename: 'seed.md'}),
    after: (res, ctx) => {
      ctx.doc = res.value.document;
      ctx.rev = res.value.revision;
      ctx.editorUrl = res.value.editor_url;
    },
  });
  add({
    tool: 'open',
    call: 'open {text, filename, createToken}',
    result: 'works',
    outcome: 'created',
    reason: '-',
    standing: 'works',
    note: 'Creates a workspace addressed deterministically by a 22+ char random createToken.',
    args: () => ({text: '# Token workspace\n\nBody.\n', filename: 'token.md', createToken: 'tok_' + randomBytes(18).toString('base64url')}),
  });
  add({
    tool: 'open',
    call: 'open {document}',
    result: 'works',
    outcome: 'resumed',
    reason: '-',
    standing: 'works',
    note: 'Resumes an existing workspace by its private document capability.',
    args: ctx => ({document: ctx.doc}),
  });
  add({
    tool: 'open',
    call: 'open {file:{name, resourceUri}}',
    result: 'works',
    outcome: 'created',
    reason: '-',
    standing: 'works',
    note: 'Creates an empty workspace with hydration:"pending" (the Worker never fetches caller file URLs itself).',
    args: () => ({file: {name: 'upload.md', resourceUri: 'https://files.oaiusercontent.com/upload.md'}}),
    check: res => assert.equal(res.value.hydration?.status, 'pending', 'open {file} stays hydration:pending without a host view'),
  });
  add({
    tool: 'open',
    call: 'open {url}',
    result: 'works',
    outcome: 'resumed',
    reason: '-',
    standing: 'works',
    note: 'A connected account opens its own document from its editor link with no browser cookie (an anonymous chat is refused: the link grants nothing).',
    via: 'account',
    check: (res, ctx) => assert.equal(res.value.filename, 'account.md', 'open {url} resumes the account document'),
    args: ctx => ({url: ctx.account.editorUrl}),
  });
  add({
    tool: 'open',
    call: 'open {document, note:"new", title, text}',
    result: 'works',
    outcome: 'resumed',
    reason: '-',
    standing: 'works',
    note: ACCOUNT_NOTES + ' Creates a Note there.',
    via: 'account',
    check: res => assert.equal(res.value.applied && res.value.file, 'Draft Note.md', 'the Note is created in the granted library'),
    args: ctx => ({document: ctx.account.doc, note: 'new', title: 'Draft Note', text: '# Draft Note\n\nWords.\n'}),
  });
  add({
    tool: 'open',
    call: 'open {document, note}',
    result: 'works',
    outcome: 'resumed',
    reason: '-',
    standing: 'works',
    note: ACCOUNT_NOTES + ' Binds the workspace to one of its Notes.',
    via: 'account',
    check: (res, ctx) => assert.equal(res.value.note_ref, ctx.account.noteRef, 'the workspace binds the granted Note'),
    args: ctx => ({document: ctx.account.doc, note: ctx.account.noteRef}),
  });

  for (const topic of readProps.guide.enum) {
    add({
      tool: 'read',
      call: `read {guide:${JSON.stringify(topic)}}`,
      result: 'works',
      outcome: 'ok',
      reason: '-',
      standing: 'works',
      note: `Returns the static ${topic} guide without a workspace or editor.`,
      args: () => ({guide: topic}),
      after: (res, ctx) => {
        if (topic === 'water') {
          const match = String(res.value.instructions || '').match(/```json\n([\s\S]+?)\n```/);
          if (match) ctx.waterRegistry = JSON.parse(match[1]);
        }
      },
    });
  }
  add({
    tool: 'read',
    call: 'read {document}',
    result: 'works',
    outcome: 'ok',
    reason: '-',
    standing: 'works',
    note: 'Reads the full Markdown text and current revision of the workspace.',
    args: ctx => ({document: ctx.doc}),
  });
  for (const representation of readProps.as.enum) {
    const isImage = representation === 'image';
    add({
      tool: 'read',
      call: `read {document, as:${JSON.stringify(representation)}}`,
      result: isImage ? 'refuses' : 'works',
      outcome: isImage ? 'refused' : 'ok',
      reason: isImage ? 'editor_unavailable' : '-',
      standing: isImage ? 'limit to lift' : 'works',
      note: isImage
        ? 'A whole document as an image needs browser layout (prose, tables, wrapping). Pictures, drawings, signatures and flowcharts read as images on the Door by block.'
        : representation === 'outline'
          ? 'Reads headings and fenced-block opening lines with 1-based line numbers.'
          : 'Reads the workspace source explicitly as text.',
      args: ctx => ({document: ctx.doc, as: representation}),
    });
  }
  add({
    tool: 'read',
    call: 'read {document, heading}',
    result: 'works',
    outcome: 'ok',
    reason: '-',
    standing: 'works',
    note: 'Reads a single section selected by heading title or path.',
    args: ctx => ({document: ctx.doc, heading: 'Section Two'}),
  });
  add({
    tool: 'read',
    call: 'read {document, block}',
    result: 'works',
    outcome: 'ok',
    reason: '-',
    standing: 'works',
    note: 'Reads a single fenced block by its stable id and lists any sanitized HTML elements.',
    args: ctx => ({document: ctx.doc, block: 'anim'}),
  });
  add({
    tool: 'read',
    call: 'read {document, lines}',
    result: 'works',
    outcome: 'ok',
    reason: '-',
    standing: 'works',
    note: 'Reads an inclusive 1-based line slice of the workspace.',
    args: ctx => ({document: ctx.doc, lines: [1, 4]}),
  });
  add({
    tool: 'read',
    call: 'read {document, query}',
    result: 'works',
    outcome: 'ok',
    reason: '-',
    standing: 'works',
    note: 'Finds literal text matches with line numbers across the workspace.',
    args: ctx => ({document: ctx.doc, query: 'Alpha paragraph'}),
  });
  add({
    tool: 'read',
    call: 'read {cursor}',
    result: 'works',
    outcome: 'ok',
    reason: '-',
    standing: 'works',
    note: 'Continues a paged read using the sealed next_cursor token alone.',
    setup: async ctx => {
      const page1 = await ctx.client.callTool('read', {document: ctx.doc, limit: 24});
      assert.equal(page1.result, 'works');
      assert.equal(typeof page1.value.next_cursor, 'string');
      ctx.readCursor = page1.value.next_cursor;
    },
    args: ctx => ({cursor: ctx.readCursor}),
  });
  add({
    tool: 'read',
    call: 'read {document, state:true}',
    result: 'works',
    outcome: 'ok',
    reason: '-',
    standing: 'works',
    note: 'Reports receipts, pending work, returns, capabilities and collaboration state.',
    args: ctx => ({document: ctx.doc, state: true}),
  });
  add({
    tool: 'read',
    call: 'read {document, preferences:true}',
    result: 'works',
    outcome: 'ok',
    reason: '-',
    standing: 'works',
    note: 'Reports workspace state together with any stored editor preferences snapshot.',
    args: ctx => ({document: ctx.doc, preferences: true}),
  });
  add({
    tool: 'read',
    call: 'read {document, history:true}',
    result: 'works',
    outcome: 'ok',
    reason: '-',
    standing: 'works',
    note: 'Lists retained acts in the workspace journal.',
    args: ctx => ({document: ctx.doc, history: true}),
  });
  add({
    tool: 'read',
    call: 'read {document, since}',
    result: 'works',
    outcome: 'ok',
    reason: '-',
    standing: 'works',
    note: 'Reads changes since an observation continuation cursor.',
    setup: async ctx => {
      const anchors = Array.from({length: 16}, (_, k) => `Anchor ${k}: base.`).join('\n');
      const manyOpen = await ctx.client.callTool('open', {text: `# Many\n\n${anchors}\n`, filename: 'many.md'});
      let mDoc = manyOpen.value.document, mRev = manyOpen.value.revision;
      await ctx.client.callTool('read', {document: mDoc});
      for (let i = 1; i <= 22; i++) {
        const step = await ctx.client.callTool('edit', {
          document: mDoc,
          revision: mRev,
          agent: 'other-writer',
          label: `Peer revision ${i} adding detail to section`,
          changes: Array.from({length: 16}, (_, k) => ({after: `Anchor ${k}:`, insert: ` s${i}`})),
        });
        assert.equal(step.result, 'works');
        mRev = step.value.revision;
      }
      const obs = await ctx.client.callTool('read', {document: mDoc, limit: 32});
      ctx.sinceDoc = mDoc;
      ctx.sinceCursor = obs.value.continuation?.next?.arguments?.since;
      assert.equal(typeof ctx.sinceCursor, 'string', 'expected observation continuation.next.arguments.since cursor');
    },
    args: ctx => ({document: ctx.sinceDoc, since: ctx.sinceCursor}),
  });
  add({
    tool: 'read',
    call: 'read {document, comparison:true}',
    result: 'works',
    outcome: 'ok',
    reason: '-',
    standing: 'works',
    note: 'Reads the baseline and alternative texts of an open workspace comparison.',
    setup: async ctx => {
      const openedCmp = await ctx.client.callTool('show', {
        document: ctx.doc,
        target: 'comparison',
        text: '# Heading One\n\nAlternative draft.\n',
        name: 'Alt',
      });
      assert.equal(openedCmp.result, 'works');
      ctx.compareId = openedCmp.value.compareId;
    },
    args: ctx => ({document: ctx.doc, comparison: true}),
  });
  add({
    tool: 'read',
    call: 'read {document, return_id}',
    result: 'works',
    outcome: 'ok',
    reason: '-',
    standing: 'works',
    note: 'Reads Markdown sent back to a one-use return_url from an exported offline copy.',
    setup: async ctx => {
      const retOpen = await ctx.client.callTool('open', {text: '# Handout\n\nDraft.\n', filename: 'handout.md'});
      ctx.returnDoc = retOpen.value.document;
      const minted = await ctx.client.callTool('show', {document: ctx.returnDoc, target: 'return'});
      assert.equal(minted.result, 'works');
      ctx.returnId = minted.value.return_id;
      const post = await ctx.client.sendHttp(minted.value.return_url, {
        method: 'POST',
        headers: {'Content-Type': 'text/markdown; charset=utf-8', 'X-Rapier-Name': 'handout-edited.md'},
        body: '# Handout\n\nEdited offline and sent back.\n',
      });
      assert.equal(post.status, 200, 'POST to return_url succeeded');
    },
    args: ctx => ({document: ctx.returnDoc, return_id: ctx.returnId}),
  });
  add({
    tool: 'read',
    call: 'read {document, after_revision, wait_ms}',
    result: 'works',
    outcome: 'ok',
    reason: '-',
    standing: 'works',
    note: 'Waits up to wait_ms for a revision past after_revision and returns immediately when already ahead.',
    args: ctx => ({document: ctx.doc, after_revision: 0, wait_ms: 10}),
  });
  add({
    tool: 'read',
    call: 'read {document, search}',
    result: 'works',
    outcome: 'ok',
    reason: '-',
    standing: 'works',
    note: ACCOUNT_NOTES + ' Searches its titles and text.',
    via: 'account',
    check: res => assert.equal(res.value.notes?.[0]?.file, 'Launch Checklist.md', 'search finds the granted Note'),
    args: ctx => ({document: ctx.account.doc, search: ' checklist'}),
  });
  add({
    tool: 'read',
    call: 'read {document, note}',
    result: 'works',
    outcome: 'ok',
    reason: '-',
    standing: 'works',
    note: ACCOUNT_NOTES + ' Reads a Note with its fields and Connections.',
    via: 'account',
    check: res => assert.equal(res.value.found, true, 'the granted Note is read'),
    args: ctx => ({document: ctx.account.doc, note: ctx.account.noteRef}),
  });
  add({
    tool: 'read',
    call: 'read {document, note, versions:true}',
    result: 'works',
    outcome: 'ok',
    reason: '-',
    standing: 'works',
    note: ACCOUNT_NOTES + ' Lists a Note\'s versions.',
    via: 'account',
    check: res => assert.ok(res.value.versions?.length >= 1, 'the Note lists its versions'),
    args: ctx => ({document: ctx.account.doc, note: ctx.account.noteRef, versions: true}),
  });
  add({
    tool: 'read',
    call: 'read {document, note, version}',
    result: 'works',
    outcome: 'ok',
    reason: '-',
    standing: 'works',
    note: ACCOUNT_NOTES + ' Reads one earlier version of a Note.',
    via: 'account',
    check: res => assert.match(res.value.text ?? '', /Fuel check/, 'version 1 holds the Note\'s first text'),
    args: ctx => ({document: ctx.account.doc, note: ctx.account.noteRef, version: 1}),
  });

  add({
    tool: 'edit',
    call: 'edit {changes:[{old, new}]}',
    result: 'works',
    outcome: 'applied',
    reason: '-',
    standing: 'works',
    note: 'Replaces an exact unique text match at the inspected revision and records an undoable act.',
    args: ctx => ({
      document: ctx.doc,
      revision: ctx.rev,
      turn_id: 'turn-replace',
      label: 'Update alpha',
      changes: [{old: 'Alpha paragraph.', new: 'Alpha paragraph updated.'}],
    }),
    after: (res, ctx) => {
      ctx.rev = res.value.revision;
      ctx.replaceAct = res.value.act;
    },
  });
  add({
    tool: 'edit',
    call: 'edit {changes:[{after, insert}]}',
    result: 'works',
    outcome: 'applied',
    reason: '-',
    standing: 'works',
    note: 'Inserts text immediately after an exact anchor match and records an undoable act.',
    args: ctx => ({
      document: ctx.doc,
      revision: ctx.rev,
      turn_id: 'turn-insert',
      changes: [{after: 'Beta line one.', insert: '\nBeta inserted line.'}],
    }),
    after: (res, ctx) => {
      ctx.rev = res.value.revision;
    },
  });
  add({
    tool: 'edit',
    call: 'edit {changes:[{text}]}',
    result: 'works',
    outcome: 'applied',
    reason: '-',
    standing: 'works',
    note: 'Replaces the whole document source at the current revision while retaining journal history.',
    setup: async ctx => {
      const whole = await ctx.client.callTool('open', {text: '# Whole\n\nOld.\n', filename: 'whole.md'});
      ctx.wholeDoc = whole.value.document;
      ctx.wholeRev = whole.value.revision;
    },
    args: ctx => ({document: ctx.wholeDoc, revision: ctx.wholeRev, changes: [{text: '# Whole\n\nReplaced.\n'}]}),
  });
  add({
    tool: 'edit',
    call: 'edit {filename}',
    result: 'works',
    outcome: 'applied',
    reason: '-',
    standing: 'works',
    note: 'Renames the workspace filename stem while preserving its extension and history.',
    args: ctx => ({document: ctx.doc, revision: ctx.rev, filename: 'seed-renamed.md'}),
    after: (res, ctx) => {
      ctx.rev = res.value.revision;
    },
  });
  add({
    tool: 'edit',
    call: 'edit rapier-draw fence',
    result: 'works',
    outcome: 'applied',
    reason: '-',
    standing: 'works',
    note: 'Compiles vector figures into portable SVG in the document (thumbnail preview reports editor_not_present).',
    args: ctx => ({
      document: ctx.doc,
      revision: ctx.rev,
      changes: [{
        after: 'Alpha paragraph updated.',
        insert: '\n\n```rapier-draw id=flow alt="Flow"\n{"figures":[{"kind":"rect","id":"a","label":"Start"},{"kind":"rect","id":"b","label":"End"},{"kind":"arrow","from":"a","to":"b"}]}\n```',
      }],
    }),
    after: (res, ctx) => {
      ctx.rev = res.value.revision;
    },
  });
  add({
    tool: 'edit',
    call: 'edit rapier-signature fence',
    result: 'works',
    outcome: 'applied',
    reason: '-',
    standing: 'works',
    note: 'Places a signature box in Markdown and marks signing_ready:true with editor_url for signing.',
    args: ctx => ({
      document: ctx.doc,
      revision: ctx.rev,
      changes: [{after: 'Alpha paragraph updated.', insert: '\n\n```rapier-signature id=sig_1 label="Approve"\n```'}],
    }),
    after: (res, ctx) => {
      ctx.rev = res.value.revision;
    },
  });
  add({
    tool: 'edit',
    call: 'edit rapier-comment fence',
    result: 'works',
    outcome: 'applied',
    reason: '-',
    standing: 'works',
    note: 'Anchors a discussion thread in portable Markdown comment data without an open editor.',
    args: ctx => ({
      document: ctx.doc,
      revision: ctx.rev,
      changes: [{after: 'Alpha paragraph updated.', insert: '\n\n```rapier-comment id=c1 on="Alpha paragraph updated." by=agent\nCheck wording.\n```'}],
    }),
    after: (res, ctx) => {
      ctx.rev = res.value.revision;
    },
  });
  add({
    tool: 'edit',
    call: 'edit html preview fence',
    result: 'works',
    outcome: 'applied',
    reason: '-',
    standing: 'works',
    note: 'Writes a self-contained HTML preview fence and reports any stripped active elements.',
    args: ctx => ({
      document: ctx.doc,
      revision: ctx.rev,
      changes: [{after: 'Beta line two.', insert: '\n\n```html {#card height=4}\n<div>Card preview</div>\n```'}],
    }),
    after: (res, ctx) => {
      ctx.rev = res.value.revision;
    },
  });
  add({
    tool: 'edit',
    call: 'edit rapier-paint fence',
    result: 'refuses',
    outcome: 'pending',
    reason: 'surface_fact_required',
    standing: 'limit to lift',
    note: 'Brush strokes render on the browser canvas the person paints on. The Worker has no canvas, and a hosted browser would bill him.',
    setup: async ctx => {
      const pOpen = await ctx.client.callTool('open', {text: '# Canvas\n\nPaint here.\n', filename: 'paint.md'});
      ctx.paintDoc = pOpen.value.document;
      ctx.paintRev = pOpen.value.revision;
    },
    args: ctx => ({
      document: ctx.paintDoc,
      revision: ctx.paintRev,
      operation_id: 'op-no-view-paint',
      changes: [{
        after: 'Paint here.',
        insert: '\n\n```rapier-paint id=p1 alt="Stroke" seed=1\n{"strokes":[{"brush":"dieterle/round-1","colour":"#2b5b84","size":20,"points":[[120,180,0.7],[180,195,0.8]]}]}\n```',
      }],
    }),
  });
  add({
    tool: 'edit',
    call: 'edit rapier-water fence',
    result: 'refuses',
    outcome: 'pending',
    reason: 'surface_fact_required',
    standing: 'limit to lift',
    note: 'The watercolor wash runs on the browser\'s WebGPU. The Worker has no GPU, and a hosted browser would bill him.',
    setup: async ctx => {
      const wOpen = await ctx.client.callTool('open', {text: '# Wash\n\nWater here.\n', filename: 'water.md'});
      ctx.waterDoc = wOpen.value.document;
      ctx.waterRev = wOpen.value.revision;
      const paper = ctx.waterRegistry?.papers?.[0]?.id || 'cold-press';
      const strokeExample = ctx.waterRegistry?.actions?.stroke || {
        kind: 'stroke',
        brush: 'water/round',
        pigment: 'ultramarine',
        controls: {size: 44, water: 0.68, load: 0.65},
        paths: [[[10, 10, 0.65, 0], [30, 20, 0.65, 12]]],
      };
      ctx.waterFence = `\`\`\`rapier-water id=w1 alt="Wash" paper=${paper} seed=1\n${JSON.stringify({actions: [strokeExample]})}\n\`\`\``;
    },
    args: ctx => ({
      document: ctx.waterDoc,
      revision: ctx.waterRev,
      operation_id: 'op-no-view-water',
      changes: [{after: 'Water here.', insert: '\n\n' + ctx.waterFence}],
    }),
  });
  add({
    tool: 'edit',
    call: 'edit {note, revision, changes}',
    result: 'works',
    outcome: 'ok',
    reason: '-',
    standing: 'works',
    note: ACCOUNT_NOTES + ' Replaces exact text in a Note at its read revision.',
    via: 'account',
    check: res => assert.equal(res.value.applied, true, 'the Note text edit is applied'),
    args: ctx => ({
      document: ctx.account.doc,
      note: ctx.account.noteRef,
      revision: ctx.account.revision,
      changes: [{old: 'Fuel check', new: 'Fuel checked'}],
    }),
    after: (res, ctx) => { if (res.value.revision) ctx.account.revision = res.value.revision; },
  });
  for (const colour of editColourEnum) {
    add({
      tool: 'edit',
      call: `edit {note, revision, fields:{colour:${JSON.stringify(colour)}}}`,
      result: 'works',
      outcome: 'ok',
      reason: '-',
      standing: 'works',
      note: ACCOUNT_NOTES + ' Sets a Note\'s colour in the library\'s shared card choices.',
      via: 'account',
      check: res => assert.deepEqual(res.value.changed, {colour}, 'the colour is set'),
      args: ctx => ({
        document: ctx.account.doc,
        note: ctx.account.noteRef,
        revision: ctx.account.revision,
        fields: {colour},
      }),
      after: (res, ctx) => { if (res.value.revision) ctx.account.revision = res.value.revision; },
    });
  }
  const fieldWorks = what => ({result: 'works', outcome: 'ok', reason: '-', standing: 'works', note: ACCOUNT_NOTES + ' ' + what});
  for (const [fieldLabel, fieldObj, row] of [
    ['pinned:true', {pinned: true}, fieldWorks('Pins a Note in the library\'s shared card choices.')],
    ['section:"work"', {section: 'work'}, fieldWorks('Files a Note in a section of the library\'s shared card choices.')],
    ['tags:["plan"]', {tags: ['plan']}, fieldWorks('Sets a Note\'s tags.')],
    ['archived:true', {archived: true}, fieldWorks('Archives a Note in the library\'s shared card choices.')],
    ['trashed:false', {trashed: false}, fieldWorks('Keeps or restores a Note out of Trash.')],
    ['reminder:{at}', {reminder: {at: 1800000000000}}, {result: 'refuses', outcome: 'refused', reason: 'notes_reminder_app_only', standing: 'limit to lift',
      note: 'Reminders stay on the device that scheduled them (notes/sync-plain-cards.mjs). Syncing them through the cards would ring every device, a change he decides.'}],
  ]) {
    add({
      tool: 'edit',
      call: `edit {note, revision, fields:{${fieldLabel}}}`,
      ...row,
      via: 'account',
      ...(row.result === 'works' ? {check: res => assert.deepEqual(Object.keys(res.value.changed ?? {}), Object.keys(fieldObj), fieldLabel + ' is set')} : {}),
      args: ctx => ({
        document: ctx.account.doc,
        note: ctx.account.noteRef,
        revision: ctx.account.revision,
        fields: fieldObj,
      }),
      after: (res, ctx) => { if (res.value.revision) ctx.account.revision = res.value.revision; },
    });
  }

  add({
    tool: 'undo',
    call: 'undo {document, act}',
    result: 'works',
    outcome: 'applied',
    reason: '-',
    standing: 'works',
    note: 'Selectively reverses a single committed act while keeping later unrelated edits.',
    args: ctx => ({document: ctx.doc, act: ctx.replaceAct}),
    after: (res, ctx) => {
      ctx.rev = res.value.revision;
    },
  });
  add({
    tool: 'undo',
    call: 'undo {document, turn_id}',
    result: 'works',
    outcome: 'applied',
    reason: '-',
    standing: 'works',
    note: 'Selectively reverses all acts sharing turn_id while keeping later unrelated edits.',
    args: ctx => ({document: ctx.doc, turn_id: 'turn-insert'}),
    after: (res, ctx) => {
      ctx.rev = res.value.revision;
    },
  });

  add({
    tool: 'show',
    call: 'show {target:"passage"}',
    result: 'refuses',
    outcome: 'refused',
    reason: 'editor_unavailable',
    standing: 'by nature',
    note: 'Scrolls and highlights a text passage on screen for the person to look at.',
    args: ctx => ({document: ctx.doc, target: 'passage', text: 'Beta line one.'}),
  });
  add({
    tool: 'show',
    call: 'show {target:"block"}',
    result: 'refuses',
    outcome: 'refused',
    reason: 'editor_unavailable',
    standing: 'by nature',
    note: 'Reveals a block in the live editor viewport for the person to see.',
    args: ctx => ({document: ctx.doc, target: 'block', block: 'anim'}),
  });
  add({
    tool: 'show',
    call: 'show {target:"pointer"}',
    result: 'refuses',
    outcome: 'deferred',
    reason: 'editor_unavailable',
    standing: 'by nature',
    note: 'Draws a temporary labelled pointer on screen for the person\'s eyes.',
    args: ctx => ({document: ctx.doc, target: 'pointer', text: 'Beta line one.', words: 'Check this line', lifetime: 5}),
  });
  add({
    tool: 'show',
    call: 'show {target:"read_aloud"}',
    result: 'refuses',
    outcome: 'refused',
    reason: 'editor_unavailable',
    standing: 'by nature',
    note: 'Speaks a passage aloud through device speech to the person.',
    args: ctx => ({document: ctx.doc, target: 'read_aloud', text: 'Beta line one.'}),
  });
  add({
    tool: 'show',
    call: 'show {target:"playback"}',
    result: 'refuses',
    outcome: 'refused',
    reason: 'editor_unavailable',
    standing: 'by nature',
    note: 'Pauses or resumes visual animation playback on the screen the person is watching.',
    args: ctx => ({document: ctx.doc, target: 'playback', block: 'anim', revision: ctx.rev, value: false}),
  });
  add({
    tool: 'show',
    call: 'show {target:"comparison"}',
    result: 'works',
    outcome: 'ok',
    reason: '-',
    standing: 'works',
    note: 'Stores a non-destructive document comparison in workspace state (readable via read and HTML export).',
    args: ctx => ({document: ctx.doc, target: 'comparison', text: '# Heading One\n\nSecond comparison draft.\n', name: 'Draft B'}),
    after: (res, ctx) => {
      ctx.compareId = res.value.compareId;
    },
  });
  add({
    tool: 'show',
    call: 'show {target:"comparison", close:true}',
    result: 'works',
    outcome: 'ok',
    reason: '-',
    standing: 'works',
    note: 'Closes the open workspace comparison without requiring a paired browser editor.',
    args: ctx => ({document: ctx.doc, target: 'comparison', compare_id: ctx.compareId, close: true}),
    after: (_res, ctx) => {
      ctx.compareId = null;
    },
  });
  for (const viewMode of showProps.view.enum) {
    add({
      tool: 'show',
      call: `show {target:"view", view:${JSON.stringify(viewMode)}}`,
      result: 'refuses',
      outcome: 'refused',
      reason: 'editor_unavailable',
      standing: 'by nature',
      note: `Switches the person's live editor screen to the ${viewMode} view.`,
      args: ctx => ({document: ctx.doc, target: 'view', view: viewMode}),
    });
  }
  for (const prefName of showProps.preference.enum) {
    const sample = preferenceSampleValue(prefName);
    add({
      tool: 'show',
      call: `show {target:"preferences", preference:${JSON.stringify(prefName)}}`,
      result: 'works',
      outcome: 'ok',
      reason: '-',
      standing: 'works',
      note: 'With no editor open, the workspace holds the newest value and the next editor that opens applies it (receipt status "held").',
      args: ctx => ({document: ctx.doc, target: 'preferences', preference: prefName, value: sample}),
    });
  }
  add({
    tool: 'show',
    call: 'show {target:"plugin", name}',
    result: 'works',
    outcome: 'ok',
    reason: '-',
    standing: 'works',
    note: 'With no editor open, the workspace holds the plugin and the next editor that opens installs it (receipt status "held").',
    args: ctx => ({document: ctx.doc, target: 'plugin', name: EDITOR_PLUGINS[0]}),
  });
  add({
    tool: 'show',
    call: 'show {target:"file"}',
    result: 'refuses',
    outcome: 'refused',
    reason: 'editor_unavailable',
    standing: 'by nature',
    note: 'Opens a local file picker on screen for the person to choose a device file.',
    args: ctx => ({document: ctx.doc, target: 'file'}),
  });
  add({
    tool: 'show',
    call: 'show {target:"record"}',
    result: 'refuses',
    outcome: 'refused',
    reason: 'editor_unavailable',
    standing: 'by nature',
    note: 'Asks the person on screen to confirm and record live microphone audio.',
    args: ctx => ({document: ctx.doc, target: 'record'}),
  });
  add({
    tool: 'show',
    call: 'show {target:"attachment"}',
    result: 'refuses',
    outcome: 'refused',
    reason: 'editor_unavailable',
    standing: 'by nature',
    note: 'Opens a picker on screen for the person to confirm and attach local files.',
    args: ctx => ({document: ctx.doc, target: 'attachment'}),
  });
  for (const waitMode of showProps.wait.enum) {
    add({
      tool: 'show',
      call: `show {target:"ask", wait:${JSON.stringify(waitMode)}}`,
      result: 'refuses',
      outcome: 'refused',
      reason: 'editor_unavailable',
      standing: 'by nature',
      note: waitMode === 'selection'
        ? 'Asks the person a question and waits for them to select a passage or drawing on screen.'
        : 'Asks the person a question and waits for their typed reply.',
      args: ctx => ({document: ctx.doc, target: 'ask', wait: waitMode, question: 'Which section next?', timeout_ms: 1000}),
    });
  }
  add({
    tool: 'show',
    call: 'show {target:"return"}',
    result: 'works',
    outcome: 'ok',
    reason: '-',
    standing: 'works',
    note: 'Mints a one-use Send-back return_url and return_id for an offline HTML copy.',
    args: ctx => ({document: ctx.doc, target: 'return'}),
  });
  add({
    tool: 'show',
    call: 'show {target:"note"}',
    result: 'refuses',
    outcome: 'ok',
    reason: 'notes_not_configured',
    standing: 'by nature',
    note: 'Opens a Note on screen in the person\'s editor (headless reading uses read {note}).',
    args: ctx => ({document: ctx.doc, target: 'note', note: NOTE_PLACEHOLDER_REF}),
  });
  add({
    tool: 'show',
    call: 'show {target:"pair", code}',
    result: 'refuses',
    outcome: 'refused',
    reason: 'pairing_code_unknown',
    standing: 'by nature',
    note: 'Pairs a live browser window using the 4-letter code shown on screen before the person taps ALLOW.',
    args: ctx => ({document: ctx.doc, target: 'pair', code: 'BCDF'}),
  });

  const fileWorksFormats = new Set(['markdown', 'html', 'txt', 'svg', 'plain', 'formatted', 'complete', 'page', 'docx', 'pdf']);
  const fileAliases = {plain: 'txt', formatted: 'html', complete: 'markdown'};
  const clipboardValidFormats = new Set(['markdown', 'plain', 'formatted', 'complete', 'html', 'txt']);

  for (const to of exportProps.to.enum) {
    if (to === 'sync') {
      add({
        tool: 'export',
        call: 'export {to:"sync"}',
        result: 'works',
        outcome: 'ok',
        reason: '-',
        standing: 'works',
        note: ACCOUNT_NOTES + ' Runs its Sync now and reports what settled.',
        via: 'account',
        check: res => assert.equal(res.value.synced, true, 'the granted library syncs'),
        args: ctx => ({document: ctx.account.doc, to: 'sync'}),
      });
    }
    for (const format of exportProps.format.enum) {
      if (to === 'file') {
        const works = fileWorksFormats.has(format);
        add({
          tool: 'export',
          call: `export {to:"file", format:${JSON.stringify(format)}}`,
          result: works ? 'works' : 'refuses',
          outcome: works ? 'ok' : 'refused',
          reason: works ? '-' : 'editor_unavailable',
          standing: works ? 'works' : 'limit to lift',
          note: !works
            ? 'An editor is needed for this format.'
            : fileAliases[format]
              ? `Writes the copy format ${JSON.stringify(format)} as a ${fileAliases[format]} file and resource_link on the Worker without an editor.`
              : `Publishes a downloadable ${format} artifact and resource_link on the Worker without an editor.`,
          args: ctx => ({
            document: ctx.doc,
            to: 'file',
            format,
            ...(format === 'html' && ctx.compareId ? {compare_id: ctx.compareId} : {}),
          }),
          check: res => {
            if (res.result === 'works') {
              assert.equal(
                Boolean(res.raw.content?.some(item => item.type === 'resource_link')),
                true,
                `export {to:"file", format:${JSON.stringify(format)}} must include a resource_link`,
              );
            }
          },
        });
      } else if (to === 'save') {
        add({
          tool: 'export',
          call: `export {to:"save", format:${JSON.stringify(format)}}`,
          result: 'works',
          outcome: 'ok',
          reason: '-',
          standing: 'works',
          note: 'Verifies and saves current workspace source to destination:"workspace" (format is ignored by save).',
          args: ctx => ({document: ctx.doc, to: 'save', format, revision: ctx.rev}),
        });
      } else if (to === 'clipboard') {
        const validClip = clipboardValidFormats.has(format);
        add({
          tool: 'export',
          call: `export {to:"clipboard", format:${JSON.stringify(format)}}`,
          result: validClip ? 'works' : 'refuses',
          outcome: validClip ? 'ok' : 'invalid',
          reason: validClip ? '-' : 'clipboard_format_invalid',
          standing: validClip ? 'works' : 'by nature',
          note: validClip
            ? 'With no editor open, returns the copied passage in the receipt (clipboard.text, and clipboard.html when formatted).'
            : `A ${format} is a file, not clipboard text: the refusal names to:"file", which writes it.`,
          args: ctx => ({document: ctx.doc, to: 'clipboard', format, text: 'Beta line one.'}),
          check: res => {
            if (validClip) assert.equal(typeof res.value.clipboard?.text, 'string', `export {to:"clipboard", format:${JSON.stringify(format)}} must return clipboard.text`);
          },
        });
      } else if (to === 'sync') {
        add({
          tool: 'export',
          call: `export {to:"sync", format:${JSON.stringify(format)}}`,
          result: 'works',
          outcome: 'ok',
          reason: '-',
          standing: 'works',
          note: ACCOUNT_NOTES + ' Sync sends the Notes as they are, so format is ignored.',
          via: 'account',
          check: res => assert.equal(res.value.synced, true, 'the granted library syncs whatever format is named'),
          args: ctx => ({document: ctx.account.doc, to: 'sync', format}),
        });
      }
    }
  }

  const sampleConvertFiles = [{
    file_id: 'file_1',
    download_url: 'https://files.oaiusercontent.com/sample.png',
    mime_type: 'image/png',
    file_name: 'sample.png',
  }];
  add({
    tool: 'convert',
    call: 'convert {}',
    result: 'works',
    outcome: 'converter',
    reason: '-',
    standing: 'works',
    note: 'Hands off an empty converter receipt with website URL and npx jpegxl --json CLI fallback.',
    args: () => ({}),
    check: res => assert.equal(res.value.receipt?.stage, 'handed_off'),
  });
  for (const to of convertProps.to.enum) {
    add({
      tool: 'convert',
      call: `convert {to:${JSON.stringify(to)}}`,
      result: 'works',
      outcome: 'converter',
      reason: '-',
      standing: 'works',
      note: to === 'svg'
        ? 'Hands off stage:"handed_off" with Rapier link (the Worker converts no picture bytes).'
        : 'Hands off stage:"handed_off" with converter link and npx jpegxl --json CLI fallback (the Worker converts no bytes).',
      args: () => ({files: sampleConvertFiles, to}),
      check: res => assert.equal(res.value.receipt?.stage, 'handed_off'),
    });
  }
  for (const quality of convertProps.quality.oneOf[0].enum) {
    add({
      tool: 'convert',
      call: `convert {quality:${JSON.stringify(quality)}}`,
      result: 'works',
      outcome: 'converter',
      reason: '-',
      standing: 'works',
      note: `Hands off converter receipt carrying quality:${JSON.stringify(quality)} and CLI fallback.`,
      args: () => ({files: sampleConvertFiles, quality}),
    });
  }
  for (const maxBytes of convertProps.max_bytes.enum) {
    add({
      tool: 'convert',
      call: `convert {max_bytes:${maxBytes}}`,
      result: 'works',
      outcome: 'converter',
      reason: '-',
      standing: 'works',
      note: `Hands off converter receipt carrying max_bytes:${maxBytes}.`,
      args: () => ({files: sampleConvertFiles, max_bytes: maxBytes}),
    });
  }
  for (const side of convertProps.longer_side.enum) {
    add({
      tool: 'convert',
      call: `convert {longer_side:${side}}`,
      result: 'works',
      outcome: 'converter',
      reason: '-',
      standing: 'works',
      note: `Hands off converter receipt carrying longer_side:${side}.`,
      args: () => ({files: sampleConvertFiles, longer_side: side}),
    });
  }
  for (const traceMode of convertProps.trace.enum) {
    add({
      tool: 'convert',
      call: `convert {trace:${JSON.stringify(traceMode)}}`,
      result: 'works',
      outcome: 'converter',
      reason: '-',
      standing: 'works',
      note: `Hands off SVG trace converter receipt carrying to:"svg" and trace:${JSON.stringify(traceMode)}.`,
      args: () => ({files: sampleConvertFiles, trace: traceMode}),
    });
  }
  add({
    tool: 'convert',
    call: 'convert {quality:85}',
    result: 'works',
    outcome: 'converter',
    reason: '-',
    standing: 'works',
    note: 'Hands off converter receipt carrying integer quality (1-100) and CLI fallback.',
    args: () => ({files: sampleConvertFiles, quality: 85}),
  });
  add({
    tool: 'convert',
    call: 'convert {effort, remove_location}',
    result: 'works',
    outcome: 'converter',
    reason: '-',
    standing: 'works',
    note: 'Hands off converter receipt carrying numeric effort and remove_location boolean.',
    args: () => ({files: sampleConvertFiles, effort: 7, remove_location: true}),
  });

  add({
    tool: 'feedback',
    call: 'feedback {text}',
    result: 'works',
    outcome: 'received',
    reason: '-',
    standing: 'works',
    note: 'Stores one identifier-free report row in FEEDBACK_DB without an open workspace or editor.',
    args: () => ({text: 'NO-VIEW check report without tool.'}),
  });
  for (const targetTool of feedbackProps.tool.enum) {
    add({
      tool: 'feedback',
      call: `feedback {text, tool:${JSON.stringify(targetTool)}}`,
      result: 'works',
      outcome: 'received',
      reason: '-',
      standing: 'works',
      note: `Stores one identifier-free report row tagged tool:${JSON.stringify(targetTool)} in FEEDBACK_DB.`,
      args: () => ({text: `NO-VIEW check report for ${targetTool}.`, tool: targetTool, host: 'no-view-check'}),
    });
  }

  return rows;
}

const escapeCell = value => String(value).replaceAll('|', '\\|').replaceAll('\n', ' ');

export function summarizeRows(rows) {
  const works = rows.filter(r => r.result === 'works').length;
  const refuses = rows.filter(r => r.result === 'refuses').length;
  const byNature = rows.filter(r => r.standing === 'by nature').length;
  const limitToLift = rows.filter(r => r.standing === 'limit to lift').length;
  assert.equal(works + refuses, rows.length, 'every row is works or refuses');
  assert.equal(byNature + limitToLift, refuses, 'every refusing row is either by nature or limit to lift');
  return {total: rows.length, works, refuses, byNature, limitToLift};
}

export function renderMarkdownTable(rows) {
  const counts = summarizeRows(rows);
  const lines = [
    '# Door with no view and no editor',
    '',
    'Generated and guarded by `node repo/tools/door-no-view.mjs` (`node --test repo/tools/door-no-view.test.mjs`). ' +
      'Drives `/mcp` with no MCP Apps UI capability and no paired browser editor across every listed tool and every schema enum value.',
    '',
    `total: ${counts.total}; works: ${counts.works}; refuses: ${counts.refuses} (by nature: ${counts.byNature}; limit to lift: ${counts.limitToLift}).`,
    '',
    '| Tool | Call | Result | Outcome | Reason | Standing | Why or what lifts it |',
    '|---|---|---|---|---|---|---|',
    ...rows.map(r => '| ' + [r.tool, r.call, r.result, r.outcome, r.reason, r.standing, r.note].map(escapeCell).join(' | ') + ' |'),
    '',
  ];
  return lines.join('\n');
}

export function parseMarkdownTable(markdown) {
  const lines = String(markdown).split('\n');
  const countLine = lines.find(line => /^total:\s*\d+;/.test(line));
  assert.ok(countLine, 'docs/door-no-view.md is missing its summary count line');
  const countMatch = /^total:\s*(\d+);\s*works:\s*(\d+);\s*refuses:\s*(\d+)\s*\(by nature:\s*(\d+);\s*limit to lift:\s*(\d+)\)\.$/.exec(countLine.trim());
  assert.ok(countMatch, `Malformed summary count line: ${countLine}`);
  const headerIdx = lines.findIndex(line => line.trim() === '| Tool | Call | Result | Outcome | Reason | Standing | Why or what lifts it |');
  assert.ok(headerIdx >= 0, 'docs/door-no-view.md is missing the expected table header');
  assert.equal(lines[headerIdx + 1]?.trim(), '|---|---|---|---|---|---|---|', 'docs/door-no-view.md is missing separator line');

  const rows = [];
  for (let i = headerIdx + 2; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    assert.ok(line.startsWith('| ') && line.endsWith(' |'), `Malformed table row at line ${i + 1}: ${line}`);
    const cells = line
      .slice(2, -2)
      .split(' | ')
      .map(cell => cell.replaceAll('\\|', '|'));
    assert.equal(cells.length, 7, `Expected 7 columns at line ${i + 1}, got ${cells.length}`);
    const [tool, call, result, outcome, reason, standing, note] = cells;
    assert.ok(['works', 'refuses'].includes(result), `Invalid Result "${result}" on ${tool} ${call}`);
    if (result === 'works') {
      assert.equal(reason, '-', `Working row "${tool} ${call}" must have "-" as Reason`);
      assert.equal(standing, 'works', `Working row "${tool} ${call}" must have "works" as Standing`);
    } else {
      assert.notEqual(reason, '-', `Refusing row "${tool} ${call}" must name its refusal Reason`);
      assert.ok(reason.length > 0, `Refusing row "${tool} ${call}" has empty Reason`);
      assert.ok(['by nature', 'limit to lift'].includes(standing), `Refusing row "${tool} ${call}" Standing must be "by nature" or "limit to lift"`);
    }
    assert.ok(note.trim().length >= 12 && !note.includes('\n'), `Row "${tool} ${call}" needs one descriptive line in "Why or what lifts it"`);
    rows.push({tool, call, result, outcome, reason, standing, note});
  }
  const expectedCounts = {
    total: Number(countMatch[1]),
    works: Number(countMatch[2]),
    refuses: Number(countMatch[3]),
    byNature: Number(countMatch[4]),
    limitToLift: Number(countMatch[5]),
  };
  assert.deepEqual(summarizeRows(rows), expectedCounts, 'Summary counts in docs/door-no-view.md do not match its rows');
  return {rows, counts: expectedCounts};
}

export function verifyCatalogCoverage({listedTools, catalogTools = TOOLS, executedCalls}) {
  const listedNames = listedTools.map(t => t.name);
  assert.equal(listedTools.length, 8, `Expected 8 tools in tools/list, got ${listedTools.length}`);
  assert.deepEqual(listedNames, [...EXPECTED_TOOL_NAMES], 'The 8 listed tool names must stay unchanged');

  const calledByTool = new Map();
  for (const entry of executedCalls) {
    if (!calledByTool.has(entry.tool)) calledByTool.set(entry.tool, []);
    calledByTool.get(entry.tool).push(entry);
  }

  for (const name of listedNames) {
    assert.ok(calledByTool.has(name) && calledByTool.get(name).length > 0, `Listed tool "${name}" has no row in the no-view table`);
  }
  for (const name of calledByTool.keys()) {
    assert.ok(listedNames.includes(name), `Table contains row for unlisted tool "${name}"`);
  }

  const schemasByTool = new Map();
  for (const source of [listedTools, catalogTools]) {
    for (const tool of source) {
      if (!schemasByTool.has(tool.name)) schemasByTool.set(tool.name, []);
      schemasByTool.get(tool.name).push(tool.inputSchema);
    }
  }

  for (const [toolName, schemas] of schemasByTool.entries()) {
    const enumMap = new Map();
    for (const schema of schemas) {
      for (const {path, values} of collectSchemaEnums(schema)) {
        if (!enumMap.has(path)) enumMap.set(path, new Set());
        for (const v of values) enumMap.get(path).add(v);
      }
    }
    const calls = calledByTool.get(toolName) || [];
    for (const [path, values] of enumMap.entries()) {
      for (const expectedVal of values) {
        const covered = calls.some(c => getAtPath(c.args, path).some(actual => actual === expectedVal));
        assert.equal(
          covered,
          true,
          `Missing no-view table row for enum value ${toolName}.${path}=${JSON.stringify(expectedVal)}`,
        );
      }
    }
  }

  const exportTool = listedTools.find(t => t.name === 'export');
  if (exportTool) {
    const formats = exportTool.inputSchema.properties?.format?.enum || [];
    const targets = exportTool.inputSchema.properties?.to?.enum || [];
    const exportCalls = calledByTool.get('export') || [];
    for (const to of targets) {
      for (const format of formats) {
        const hit = exportCalls.some(c => c.args.to === to && c.args.format === format);
        assert.equal(hit, true, `Missing no-view export row for to=${JSON.stringify(to)} format=${JSON.stringify(format)}`);
      }
    }
    if (targets.includes('sync')) {
      const bareSync = exportCalls.some(c => c.args.to === 'sync' && c.args.format === undefined);
      assert.equal(bareSync, true, 'Missing no-view export row for to="sync" without format');
    }
  }
}

export async function runDoorNoView({url = null, skipFeedbackOnLive = false, envOverrides = {}} = {}) {
  const definitions = buildRowDefinitions();
  const client = await createNoViewClient({url, envOverrides});
  let ctx = null;
  try {
    const listReply = await client.rpc('tools/list', {});
    assert.equal(listReply.status, 200);
    assert.equal(listReply.body?.error, undefined);
    const listedTools = listReply.body.result.tools;

    const pngUrl = await makeSeedPngDataUrl();
    ctx = {
      client,
      pngUrl,
      seedMarkdown:
        '# Heading One\n\nAlpha paragraph.\n\n# Section Two\n\nBeta line one.\nBeta line two.\n\n' +
        '```html {#anim height=4}\n<div>Animated box</div>\n```\n\n' +
        `![Brand mark][logo]\n\n[logo]: ${pngUrl}\n`,
    };

    const executed = [];
    for (const def of definitions) {
      if (url && skipFeedbackOnLive && def.tool === 'feedback') continue;
      if (url && def.via === 'account') continue;
      if (def.via === 'account' && !ctx.account) ctx.account = await openAccount(client.env);
      if (def.setup) await def.setup(ctx);
      const args = def.args(ctx);
      const res = await (def.via === 'account' ? ctx.account.client : client).callTool(def.tool, args);
      if (def.check) await def.check(res, ctx);
      if (def.after) await def.after(res, ctx);
      executed.push({
        tool: def.tool,
        call: def.call,
        args,
        expected: {
          tool: def.tool,
          call: def.call,
          result: def.result,
          outcome: def.outcome,
          reason: def.reason,
          standing: def.standing,
          note: def.note,
        },
        actual: {
          result: res.result,
          outcome: res.outcome,
          reason: res.reason,
        },
      });
    }

    if (!(url && skipFeedbackOnLive)) {
      verifyCatalogCoverage({listedTools, catalogTools: TOOLS, executedCalls: executed});
    }

    return {
      rendererMode: client.rendererMode,
      listedTools,
      definitions,
      executed,
      expectedMarkdown: renderMarkdownTable(definitions.map(d => ({
        tool: d.tool,
        call: d.call,
        result: d.result,
        outcome: d.outcome,
        reason: d.reason,
        standing: d.standing,
        note: d.note,
      }))),
    };
  } finally {
    await ctx?.account?.close();
    ctx?.account?.client.close();
    client.close();
  }
}

export async function checkDoorNoView({
  tablePath = DEFAULT_TABLE_PATH,
  tableMarkdown = null,
  url = null,
  skipFeedbackOnLive = false,
  envOverrides = {},
  precomputedRun = null,
} = {}) {
  const markdownOnDisk = tableMarkdown ?? await readFile(tablePath, 'utf8');
  const parsed = parseMarkdownTable(markdownOnDisk);
  const run = precomputedRun ?? await runDoorNoView({url, skipFeedbackOnLive, envOverrides});

  const accountCalls = new Set(buildRowDefinitions().filter(d => d.via === 'account').map(d => d.tool + ' ' + d.call));
  const expectedRows = parsed.rows.filter(r => !(url && skipFeedbackOnLive && r.tool === 'feedback') && !(url && accountCalls.has(r.tool + ' ' + r.call)));

  assert.equal(
    run.executed.length,
    expectedRows.length,
    `Table row count (${expectedRows.length}) differs from executed no-view row count (${run.executed.length})`,
  );

  const mismatches = [];
  for (let i = 0; i < run.executed.length; i++) {
    const exec = run.executed[i];
    const tableRow = expectedRows[i];
    if (
      tableRow.tool !== exec.tool ||
      tableRow.call !== exec.call ||
      tableRow.result !== exec.actual.result ||
      tableRow.outcome !== exec.actual.outcome ||
      tableRow.reason !== exec.actual.reason
    ) {
      mismatches.push(
        `row ${i + 1} (${exec.tool} ${exec.call}): table has [${tableRow.tool} | ${tableRow.call} | ${tableRow.result} | ${tableRow.outcome} | ${tableRow.reason}], ` +
        `Door returned [${exec.tool} | ${exec.call} | ${exec.actual.result} | ${exec.actual.outcome} | ${exec.actual.reason}]`,
      );
    }
  }
  assert.deepEqual(mismatches, [], 'No-view Door results differed from docs/door-no-view.md:\n' + mismatches.join('\n'));

  if (!(url && skipFeedbackOnLive)) {
    assert.equal(
      markdownOnDisk,
      run.expectedMarkdown,
      'docs/door-no-view.md differs from canonical formatting; regenerate with `node repo/tools/door-no-view.mjs --write` in the same patch',
    );
  }
  return {counts: parsed.counts, rendererMode: run.rendererMode, rows: parsed.rows};
}

export async function verifyNoToolWordingChanges() {
  const agentTools = JSON.parse(await readFile(resolve(REPO_ROOT, 'AGENT-TOOLS.json'), 'utf8'));
  const hostedPublished = mcpDescriptors({uiResource: UI_RESOURCE}).map(tool => ({
    ...tool,
    inputSchema: publishedSchema(tool.inputSchema),
  }));
  assert.equal(TOOLS.length, 8, 'The eight tools stay eight');
  assert.deepEqual(TOOLS.map(t => t.name), [...EXPECTED_TOOL_NAMES]);
  assert.deepEqual(JSON.parse(JSON.stringify(TOOLS)), agentTools.core, 'Core tool catalog wording and schemas must remain unchanged');
  assert.deepEqual(JSON.parse(JSON.stringify(hostedPublished)), agentTools.mcp, 'Hosted MCP tool wording and schemas must remain unchanged');

  const agentsMd = await readFile(resolve(REPO_ROOT, '../docs/agents.md'), 'utf8');
  const lines = new Set(agentsMd.split('\n'));
  for (const descriptor of hostedPublished) {
    assert.equal(
      lines.has(`- **\`${descriptor.name}\`**: ${descriptor.description}`),
      true,
      `docs/agents.md tool wording drifted for ${descriptor.name}`,
    );
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const write = args.includes('--write');
  const skipFeedbackOnLive = args.includes('--skip-feedback');
  const urlIdx = args.indexOf('--url');
  const url = urlIdx >= 0 ? args[urlIdx + 1] : null;
  if (write) {
    const run = await runDoorNoView({url});
    for (const row of run.executed) {
      assert.deepEqual(
        row.actual,
        {result: row.expected.result, outcome: row.expected.outcome, reason: row.expected.reason},
        `Row ${row.tool} ${row.call} did not match declared expectation`,
      );
    }
    await writeFile(DEFAULT_TABLE_PATH, run.expectedMarkdown);
    console.log(JSON.stringify({wrote: DEFAULT_TABLE_PATH, counts: summarizeRows(parseMarkdownTable(run.expectedMarkdown).rows), rendererMode: run.rendererMode}));
  } else {
    const verdict = await checkDoorNoView({url, skipFeedbackOnLive});
    await verifyNoToolWordingChanges();
    console.log(JSON.stringify({ok: true, counts: verdict.counts, rendererMode: verdict.rendererMode}));
  }
}

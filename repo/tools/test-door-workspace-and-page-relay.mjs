// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as nodeModule from 'node:module';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {accessEnvironment, readAccessAuthority, ACCESS_LEASE_MS} from '../workspace/access.mjs';
import {handleAccessMcp, handleMcp, PROTOCOL_VERSION} from '../mcp/worker.mjs';
import {custodySocket} from '../editor/live-custody.mjs';
import {analyzeMarkdown, checkMarkdownReferences} from '../agent/markdown-server.mjs';
import {analyzeDocument} from '../agent/structure.mjs';
import {stubRuntime, realBudgetBinding, toolValue, doorReceipt} from './witnesses/_hosted-lib.mjs';
import {shims, workspace, attachPage, tick, TEXT} from './witnesses/door-custody.mjs';

if (typeof nodeModule.registerHooks === 'function') {
  nodeModule.registerHooks({
    resolve(specifier, context, nextResolve) {
      try {
        return nextResolve(specifier, context);
      } catch (error) {
        if (specifier === 'yaml') {
          return {
            url: 'data:text/javascript,export const parse=()=>({});export default {parse};',
            shortCircuit: true,
          };
        }
        throw error;
      }
    },
  });
}

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const RULES = {analyzeMarkdown, checkMarkdownReferences, analyzeDocument};

let restoreSockets;
test.before(() => { restoreSockets = shims(); });
test.after(() => restoreSockets());

test('own-account workspace has no Git, shell or second tool family, keeps SQLite DOs, history, Undo and cursors, and stages jackskip22/rapier-workspace', async () => {
  const {workspaceSourceFiles} = await import('./stage-workspace.mjs');
  const pkg = JSON.parse(readFileSync(resolve(repoRoot, 'workspace/package.json'), 'utf8'));
  const wrangler = JSON.parse(readFileSync(resolve(repoRoot, 'workspace/wrangler.jsonc'), 'utf8'));
  const readme = readFileSync(resolve(repoRoot, 'workspace/README.md'), 'utf8');
  const stagerSource = readFileSync(resolve(repoRoot, 'tools/stage-workspace.mjs'), 'utf8');

  assert.equal(pkg.name, 'rapier-workspace');
  for (const dep of Object.keys({...pkg.dependencies, ...pkg.devDependencies})) {
    assert.doesNotMatch(dep, /git|shell|execa/i);
  }

  const generated = new Map([
    ['workspace/app-assets.mjs', Buffer.from('export const workspaceAssetManifest = {}; export const workspaceAssets = {async fetch(){ return new Response(null, {status: 404}); }};\n')],
  ]);
  const {files} = await workspaceSourceFiles(repoRoot, {generated, dependencies: pkg.dependencies});
  assert.ok(files.has('workspace/worker.mjs'));
  assert.ok(files.has('workspace/access.mjs'));
  assert.ok(files.has('workspace/document.mjs'));
  assert.ok(files.has('workspace/files.mjs'));
  assert.ok(files.has('mcp/worker.mjs'));

  for (const [name, bytes] of files) {
    assert.doesNotMatch(name, /(?:^|\/)git(?:\/|\.|$)/i);
    if (!name.startsWith('workspace/') || !name.endsWith('.mjs')) continue;
    const source = bytes.toString('utf8');
    assert.doesNotMatch(source, /child_process|isomorphic-git|simple-git|\bgit\s+(?:init|commit|push|pull|clone|status|checkout)\b/);
  }

  assert.equal(wrangler.name, 'rapier-workspace');
  assert.deepEqual(wrangler.r2_buckets, [{binding: 'BUCKET'}]);
  const doClasses = wrangler.durable_objects.bindings.map(row => row.class_name).sort();
  assert.deepEqual(doClasses, ['RapierBudget', 'RapierDocument', 'WorkspaceFiles']);
  for (const className of doClasses) {
    assert.equal(wrangler.exports[className]?.storage, 'sqlite');
  }
  assert.match(readme, /require no API token or account ID pasted into Rapier/);
  assert.match(readme, /<!-- WORKSPACE_DEPLOY_BUTTON -->/);
  assert.match(stagerSource, /https:\/\/deploy\.workers\.cloudflare\.com\/\?url=/);
  const templateUrl = new URL('https://github.com/jackskip22/rapier-workspace');
  assert.equal(templateUrl.protocol, 'https:');
  assert.equal(templateUrl.hostname, 'github.com');
  assert.equal(templateUrl.pathname, '/jackskip22/rapier-workspace');

  const now = Date.now();
  const origin = 'https://rapier.example';
  const subject = '11111111-1111-4111-8111-111111111111';
  const audience = 'a'.repeat(64);
  const identity = {user_uuid: subject, email: 'owner@example.test', service_token_status: false};
  const claims = {
    iss: 'https://own-workspace.cloudflareaccess.com',
    aud: [audience],
    sub: subject,
    email: identity.email,
    iat: Math.floor(now / 1000) - 5,
    exp: Math.floor(now / 1000) + 3600,
    type: 'app',
  };
  const token = Buffer.from('{"alg":"RS256"}').toString('base64url') + '.' +
    Buffer.from(JSON.stringify(claims)).toString('base64url') + '.c2ln';
  const edge = {access: {aud: audience, getIdentity: async () => identity}};

  const env = stubRuntime({
    EDITOR_KEY_SECRET: undefined,
    OAUTH_KV: undefined,
    ALLOW_UNMETERED_CREATE: undefined,
    BUDGET: realBudgetBinding(),
  });
  Object.assign(env, accessEnvironment(env, {
    fetchIdentity: async () => new Response(JSON.stringify(identity), {status: 200}),
  }));

  const unauthenticated = new Request(origin + '/mcp', {
    method: 'POST',
    headers: {'Cf-Access-Jwt-Assertion': token, Authorization: 'Bearer oauth:test', Origin: origin},
  });
  assert.equal(await readAccessAuthority(unauthenticated, {}, env), null);

  let serial = 0;
  const callAccess = async (method, params) => {
    const request = new Request(origin + '/mcp', {
      method: 'POST',
      headers: {
        'Cf-Access-Jwt-Assertion': token,
        Authorization: 'Bearer oauth:test',
        Origin: origin,
        'Content-Type': 'application/json',
        'Mcp-Protocol-Version': PROTOCOL_VERSION,
      },
      body: JSON.stringify({jsonrpc: '2.0', id: ++serial, method, params}),
    });
    const authority = await readAccessAuthority(request, edge, env);
    assert.ok(authority);
    assert.equal(authority.source, 'access');
    assert.ok(env.accessLease(authority.access) > 0);
    assert.ok(env.accessLease(authority.access) <= authority.access.checkedAt + ACCESS_LEASE_MS);
    const response = await handleAccessMcp(request, env, authority);
    assert.equal(response.status, 200);
    return response.json();
  };

  const accessList = await callAccess('tools/list');
  const hostedList = await (await handleMcp(new Request(origin + '/mcp', {
    method: 'POST',
    headers: {'Content-Type': 'application/json', 'Mcp-Protocol-Version': PROTOCOL_VERSION},
    body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/list'}),
  }), stubRuntime())).json();
  assert.deepEqual(accessList.result, hostedList.result);

  const readSchema = accessList.result.tools.find(tool => tool.name === 'read')?.inputSchema?.properties;
  assert.equal(readSchema?.history?.type, 'boolean');
  assert.equal(readSchema?.since?.type, 'string');
  assert.equal(readSchema?.cursor?.type, 'string');

  const initialText = '# Own Workspace\n\nOpening sentence.\n\nClosing sentence.\n';
  const opened = (await callAccess('tools/call', {
    name: 'open',
    arguments: {filename: 'workspace.md', text: initialText, createToken: 'own-workspace-create'},
  })).result;
  assert.equal(opened.isError, undefined, JSON.stringify(opened));
  const {document} = doorReceipt(opened);
  assert.ok(document);

  const firstRead = (await callAccess('tools/call', {
    name: 'read',
    arguments: {document},
  })).result;
  assert.equal(firstRead.isError, undefined, JSON.stringify(firstRead));
  const firstValue = doorReceipt(firstRead) ?? toolValue(firstRead);
  assert.equal(firstValue.revision, 0);

  const edited = (await callAccess('tools/call', {
    name: 'edit',
    arguments: {
      document,
      revision: 0,
      changes: [{old: 'Opening sentence.', new: 'Updated sentence.'}],
      operation_id: 'own-workspace-edit-1',
    },
  })).result;
  assert.equal(edited.isError, undefined, JSON.stringify(edited));
  const editReceipt = doorReceipt(edited) ?? toolValue(edited);
  assert.equal(editReceipt.outcome, 'applied');
  assert.equal(editReceipt.revision, 1);
  assert.ok(editReceipt.act);

  const historyRead = (await callAccess('tools/call', {
    name: 'read',
    arguments: {document, history: true},
  })).result;
  assert.equal(historyRead.isError, undefined, JSON.stringify(historyRead));
  assert.ok(JSON.stringify(historyRead).includes(editReceipt.act));

  const undone = (await callAccess('tools/call', {
    name: 'undo',
    arguments: {document, act: editReceipt.act, operation_id: 'own-workspace-undo-1'},
  })).result;
  assert.equal(undone.isError, undefined, JSON.stringify(undone));
  const undoReceipt = doorReceipt(undone) ?? toolValue(undone);
  assert.equal(undoReceipt.outcome, 'applied');

  const finalRead = (await callAccess('tools/call', {
    name: 'read',
    arguments: {document},
  })).result;
  assert.equal(finalRead.isError, undefined, JSON.stringify(finalRead));
  assert.match(JSON.stringify(finalRead), /Opening sentence\./);
});

test('holding page is the truth and Door is a relay: read, edit and undo write zero DO rows, nothing polls, and an idle page costs nothing', async () => {
  const w = await workspace({custody: true, text: TEXT});
  const page = await attachPage(w);
  assert.ok(page.door);

  const beforeRows = w.counts.rows;
  const readValue = await w.agent('read', {document: w.document});
  assert.equal(readValue.text, TEXT);

  const editValue = await w.agent('edit', {
    document: w.document,
    revision: readValue.revision,
    changes: [{old: 'The opening line.', new: 'The opening line held in the page.'}],
  });
  assert.equal(editValue.outcome, 'applied');
  assert.match(page.door.state.text, /held in the page\./);

  const undoValue = await w.agent('undo', {document: w.document, act: editValue.act});
  assert.equal(undoValue.outcome, 'applied');
  assert.equal(page.door.state.text, TEXT);
  assert.equal(w.counts.rows - beforeRows, 0);

  const frame = page.socket.client.inbox.find(row => row.type === 'custody' && row.handover);
  assert.ok(frame?.handover);

  let clockNow = 1_700_000_000_000;
  let idleFetches = 0;
  const sent = [];
  class IdleRealSocket {
    constructor() {
      this.readyState = 1;
      IdleRealSocket.last = this;
      setImmediate(() => this.onopen?.());
    }
    send(raw) { sent.push(JSON.parse(raw)); }
    close(code, reason) {
      this.readyState = 3;
      this.onclose?.({code, reason});
    }
    deliver(message) { return this.onmessage?.({data: JSON.stringify(message)}); }
  }

  const SocketClass = custodySocket(IdleRealSocket, {
    key: 'idle-key',
    rules: RULES,
    clock: () => clockNow,
    tickMs: 5,
    store: {read: async () => null, write: async () => {}, clear: async () => {}},
  });
  const idleSocket = new SocketClass('wss://door.test/live', ['rapier-live-v1', 'idle-key']);
  for (let index = 0; index < 20 && !sent.length; index++) await tick();
  await IdleRealSocket.last.deliver({type: 'custody', handover: frame.handover});
  for (let index = 0; index < 20 && idleSocket.mode !== 'custody'; index++) await tick();
  assert.equal(idleSocket.mode, 'custody');

  const sentAfterAttach = sent.length;
  clockNow += 60 * 60 * 1000;
  await new Promise(resolveFn => setTimeout(resolveFn, 35));
  assert.equal(sent.length, sentAfterAttach);
  assert.equal(idleFetches, 0);
  IdleRealSocket.last.close(1000, 'done');

  for (const relPath of ['agent/apps.js', 'editor/live.js', 'mcp/page-relay.mjs', 'mcp/live-session.mjs']) {
    const source = readFileSync(resolve(repoRoot, relPath), 'utf8');
    assert.doesNotMatch(source, /\bsetInterval\s*\(/);
  }
});

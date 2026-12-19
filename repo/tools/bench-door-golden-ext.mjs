// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {stubRuntime, toolValue, APPS_CAPABILITIES} from './witnesses/_hosted-lib.mjs';
import {handleMcp, PROTOCOL_VERSION, RapierDocument} from '../mcp/worker.mjs';

const SECRET_B = Buffer.alloc(32, 0x42).toString('base64url');

function deterministic(fn) {
  const realNow = Date.now, realUuid = crypto.randomUUID.bind(crypto), realRandom = crypto.getRandomValues.bind(crypto), realTimeout = globalThis.setTimeout;
  let clock = 1760000000000, uuid = 1, seed = 0x12345678;
  Date.now = () => (clock += 10);
  crypto.randomUUID = () => `00000000-0000-4000-8000-${(uuid++).toString(16).padStart(12, '0')}`;
  crypto.getRandomValues = array => {
    const view = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
    for (let i = 0; i < view.length; i++) { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; view[i] = (seed >>> 16) & 0xff; }
    return array;
  };
  globalThis.setTimeout = (cb, ms, ...rest) => realTimeout(cb, ms === 25 ? 60000 : ms, ...rest);
  return Promise.resolve().then(fn).finally(() => {
    Date.now = realNow; crypto.randomUUID = realUuid; crypto.getRandomValues = realRandom; globalThis.setTimeout = realTimeout;
  });
}

async function raw(env, body, {url, headers = {}, rawBody} = {}) {
  const request = new Request(url || env.OAUTH_ORIGIN + '/mcp', {method: 'POST', headers: {
    'Content-Type': 'application/json', 'Accept': 'application/json, text/event-stream', 'MCP-Protocol-Version': PROTOCOL_VERSION,
    'CF-Connecting-IP': '203.0.113.10', ...headers}, body: rawBody ?? JSON.stringify(body)});
  const response = await handleMcp(request, env);
  const bytes = Buffer.from(await response.arrayBuffer());
  const hdrs = {};
  for (const [k, v] of response.headers.entries()) hdrs[k.toLowerCase()] = v;
  const text = bytes.toString('utf8');
  let json = null; try { json = text ? JSON.parse(text) : null; } catch {}
  return {status: response.status, headers: hdrs, bytes, json, value: json?.result ? toolValue(json.result) : undefined};
}

const coldWake = env => { for (const [id, inst] of env.__instances.entries()) env.__instances.set(id, new RapierDocument({storage: inst.ctx.storage}, env)); };

function bigDoc(sections, tag) {
  const out = ['# Big ' + tag + '\n\n'];
  for (let i = 1; i <= sections; i++) out.push(`## Part ${i}\n\nLine ${i} of ${tag}: "quoted" \\back\\slash\\ text, tabs\there, ünïcödé ✓ 漢字 😀.\n\n` +
    '```js\nconst v' + i + ' = "' + i + '";\n```\n\n');
  return out.join('');
}
const UNI_DOC = '# Unicode 漢字 😀\n\nQuotes "a" \\b\\ \\u0001 </script> end\u2028sep\u2029.\n\n## Emoji 👩‍👩‍👧 section\n\nText to edit here. Ω≈ç√∫ — “curly” \t tab.\n';
const CTL_DOC = '# Ctl\n\nA \u0001 control \u001f char.\n';
const SURROGATE_DOC = '# Lone\n\nLone \ud800 high and \udc00 low.\n';

export const CASES_PER_PASS = 66;
export const INTENT = {
  'resources/list': '200:rpc-error',
  'refuse:unknown-tool': '200:rpc-error',
  'refuse:unknown-method': '200:rpc-error',
  'refuse:malformed-json': '400:rpc-error',
  'refuse:unknown-document': '200:tool-error',
  'refuse:open:control-chars': '200:tool-error',
  'refuse:open:lone-surrogate': '200:tool-error',
  'refuse:seq:replay-changed': '200:tool-error',
  'refuse:seq:missing-old': '200:tool-error',
  'editor:B:context-stale-key': '401:rpc-error',
};

export async function suite() {
  return deterministic(async () => {
    const out = [];
    let id = 1, op = 1;
    const nid = p => `${p}-${op++}`;
    const rec = async (label, env, body, opts) => {
      const res = await raw(env, {jsonrpc: '2.0', id: 'x' + (id++), ...body}, opts);
      const outcome = `${res.status}:${res.json?.error ? 'rpc-error' : res.json?.result?.isError ? 'tool-error' : 'ok'}`;
      const intended = INTENT[label] ?? '200:ok';
      if (outcome !== intended) throw new Error(`${label}: intended ${intended}, got ${outcome}: ${res.bytes.toString('utf8').slice(0, 300)}`);
      out.push({label, intended, outcome, status: res.status, headers: res.headers, sha256: createHash('sha256').update(res.bytes).digest('hex'), bytes: res.bytes.length, body: res.bytes.length <= 4096 ? res.bytes.toString('base64') : undefined});
      Object.defineProperty(out.at(-1), 'raw', {value: res.bytes});
      return res;
    };
    const call = (name, args) => ({method: 'tools/call', params: {name, arguments: {operation_id: nid(name), ...args}}});

    const env = stubRuntime();
    await rec('initialize:plain', env, {method: 'initialize', params: {protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: {name: 'plain', version: '1'}}});
    await rec('tools/list:plain', env, {method: 'tools/list', params: {}});
    await rec('initialize:apps', env, {method: 'initialize', params: {protocolVersion: PROTOCOL_VERSION, capabilities: APPS_CAPABILITIES, clientInfo: {name: 'apps', version: '1'}}});
    await rec('initialize:legacy', env, {method: 'initialize', params: {protocolVersion: '2025-03-26', capabilities: {}, clientInfo: {name: 'legacy', version: '1'}}});
    const envAll = stubRuntime({HOST_TOOLS_LISTING: 'all'});
    await rec('tools/list:all', envAll, {method: 'tools/list', params: {}});
    await rec('tools/list:all-again', envAll, {method: 'tools/list', params: {}});
    await rec('resources/list', env, {method: 'resources/list', params: {}});
    await rec('prompts/list', env, {method: 'prompts/list', params: {}});

    await rec('refuse:unknown-tool', env, call('no_such_tool', {}));
    await rec('refuse:unknown-method', env, {method: 'no/such', params: {}});
    await rec('refuse:malformed-json', env, null, {rawBody: '{"jsonrpc":"2.0","id":1,"method":'});
    await rec('refuse:unknown-document', env, call('read', {document: 'https://rapier.example/w/nope'}));

    await rec('refuse:open:control-chars', env, call('open', {filename: 'ctl.md', text: CTL_DOC}));
    await rec('refuse:open:lone-surrogate', env, call('open', {filename: 'sur.md', text: SURROGATE_DOC}));
    const u = await rec('open:unicode', env, call('open', {filename: 'uni.md', text: UNI_DOC}));
    const uDoc = u.value?.document; let uRev = u.value?.revision;
    assert.ok(uDoc && uRev != null, 'open:unicode returned no document');
    {
      const e = await rec('edit:unicode', env, call('edit', {document: uDoc, revision: uRev, changes: [{old: 'Text to edit here.', new: 'Edited 😀 "x" \\y\\ \\n </b> tail.'}]}));
      uRev = e.value?.revision ?? uRev;
      await rec('read:unicode', env, call('read', {document: uDoc}));
      await rec('read:unicode:history', env, call('read', {document: uDoc, history: true, state: true}));
      coldWake(env);
      await rec('read:unicode:cold', env, call('read', {document: uDoc}));
      await rec('export:unicode', env, call('export', {document: uDoc, format: 'markdown'}));
    }

    const s = await rec('open:seq', env, call('open', {filename: 'seq.md', text: '# Seq\n\nAlpha one.\n\nBeta two.\n\nGamma three.\n'}));
    const sDoc = s.value?.document; let sRev = s.value?.revision;
    assert.ok(sDoc && sRev != null, 'open:seq returned no document');
    {
      const a = await rec('edit:seq:a', env, call('edit', {document: sDoc, revision: sRev, turn_id: 'turn_a', changes: [{old: 'Alpha one.', new: 'Alpha ONE.'}]}));
      sRev = a.value?.revision ?? sRev;
      const replayBody = call('edit', {document: sDoc, revision: sRev, turn_id: 'turn_b', changes: [{old: 'Beta two.', new: 'Beta TWO.'}]});
      const b = await rec('edit:seq:b', env, replayBody);
      sRev = b.value?.revision ?? sRev;
      await rec('replay:seq:b', env, replayBody);
      await rec('refuse:seq:replay-changed', env, {...replayBody, params: {...replayBody.params, arguments: {...replayBody.params.arguments, changes: [{old: 'Gamma three.', new: 'G.'}]}}});
      await rec('edit:seq:stale-revision', env, call('edit', {document: sDoc, revision: 1, changes: [{old: 'Gamma three.', new: 'G3.'}]}));
      await rec('refuse:seq:missing-old', env, call('edit', {document: sDoc, revision: sRev, changes: [{old: 'Not present at all.', new: 'x'}]}));
      const ua = await rec('undo:seq:a', env, call('undo', {document: sDoc, act: a.value?.act}));
      sRev = ua.value?.revision ?? sRev;
      coldWake(env);
      const c = await rec('edit:seq:c', env, call('edit', {document: sDoc, revision: sRev, changes: [{old: 'G3.', new: 'Gamma THREE.'}]}));
      sRev = c.value?.revision ?? sRev;
      const ub = await rec('undo:seq:turn_b', env, call('undo', {document: sDoc, turn_id: 'turn_b'}));
      sRev = ub.value?.revision ?? sRev;
      await rec('read:seq:history', env, call('read', {document: sDoc, history: true, state: true}));
      coldWake(env);
      await rec('read:seq:cold', env, call('read', {document: sDoc}));
      await rec('edit:seq:d', env, call('edit', {document: sDoc, revision: sRev, changes: [{old: 'Gamma THREE.', new: 'Gamma done.'}]}));
      await rec('read:seq:history2', env, call('read', {document: sDoc, history: true, state: true}));
    }

    for (const [tag, sections] of [['l600k', 3300], ['l1600k', 8800]]) {
      const o = await rec(`open:${tag}`, env, call('open', {filename: tag + '.md', text: bigDoc(sections, tag)}));
      const doc = o.value?.document; let rev = o.value?.revision, lastAct;
      assert.ok(doc && rev != null, `open:${tag} returned no document`);
      for (let i = 1; i <= 3; i++) {
        const e = await rec(`edit:${tag}:${i}`, env, call('edit', {document: doc, revision: rev, changes: [{heading: `Part ${i * 7}`, old: `Line ${i * 7} of ${tag}:`, new: `Line ${i * 7} (edited ${i}) of ${tag}:`}]}));
        rev = e.value?.revision ?? rev; lastAct = e.value?.act;
        if (i === 2) coldWake(env);
      }
      await rec(`read:${tag}:outline`, env, call('read', {document: doc, as: 'outline', state: true}));
      const page = await rec(`read:${tag}:default`, env, call('read', {document: doc}));
      const cursor = page.value?.cursor ?? page.value?.next_cursor ?? page.value?.next?.cursor;
      assert.equal(typeof cursor, 'string', `read:${tag}:default returned no cursor`);
      await rec(`read:${tag}:cursor`, env, call('read', {document: doc, cursor}));
      await rec(`read:${tag}:query`, env, call('read', {document: doc, query: 'edited 2'}));
      await rec(`undo:${tag}`, env, call('undo', {document: doc, act: lastAct}));
      await rec(`read:${tag}:history`, env, call('read', {document: doc, history: true}));
      await rec(`export:${tag}`, env, call('export', {document: doc, format: 'markdown'}));
    }

    const init = await raw(env, {jsonrpc: '2.0', id: 'apps', method: 'initialize', params: {protocolVersion: PROTOCOL_VERSION, capabilities: APPS_CAPABILITIES, clientInfo: {name: 'apps-golden', version: '1'}}});
    const sessionHeaders = {'Mcp-Session-Id': init.headers['mcp-session-id']};
    const ao = await rec('open:apps', env, call('open', {filename: 'apps.md', text: '# Apps\n\nHello editor.\n'}), {headers: sessionHeaders});
    const meta = ao.json?.result?._meta?.rapier;
    let seq = 0;
    const ctx = (label, e) => rec(label, e, {method: 'tools/call', params: {name: 'document.human_context', arguments: {document: meta.editorDocument, editorKey: meta.editorKey,
      expectedRevision: ao.value?.revision, contextId: 'ctx_golden', sequence: ++seq, visible: true, editing: false, view: 'formatted'}, _meta: {'rapier/editorKey': meta.editorKey}}},
      {url: meta.editorTransport.url, headers: {Authorization: 'Bearer ' + meta.editorTransport.ticket}});
    assert.ok(meta?.editorKey, 'open:apps returned no editor channel');
    {
      await ctx('editor:A:context', env);
      await rec('read:apps:session', env, call('read', {document: ao.value?.document}), {headers: sessionHeaders});
      env.EDITOR_KEY_SECRET = SECRET_B;
      await ctx('editor:B:context-stale-key', env);
      await rec('read:apps:session:B', env, call('read', {document: ao.value?.document}), {headers: sessionHeaders});
      env.EDITOR_KEY_SECRET = stubRuntime().EDITOR_KEY_SECRET;
      await ctx('editor:A:context-again', env);
    }

    {
      env.EDITOR_KEY_SECRET = SECRET_B;
      await rec('rotate:B:read', env, call('read', {document: sDoc}));
      await rec('rotate:B:open-new', env, call('open', {filename: 'b.md', text: '# B\n\nUnder B.\n'}));
      await rec('rotate:B:tools/list', env, {method: 'tools/list', params: {}});
      const env2 = env; env2.EDITOR_KEY_SECRET = stubRuntime().EDITOR_KEY_SECRET;
      await rec('rotate:A:read', env2, call('read', {document: sDoc}));
    }
    assert.equal(out.length, CASES_PER_PASS, 'case count');
    return out;
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
const args = process.argv.slice(2);
const passes = [];
for (let pass = 1; pass <= 2; pass++) passes.push(await suite());
assert.deepEqual(passes[1].map(r => r.label), passes[0].map(r => r.label));
if (args[0] === '--save') {
  fs.writeFileSync(args[1], JSON.stringify(passes, null, 1));
  const same = passes[0].filter((r, i) => r.sha256 === passes[1][i].sha256).length;
  console.log(`Saved ${passes[0].length} cases x 2 passes to ${args[1]} (base pass1==pass2 on ${same}/${passes[0].length})`);
  console.log(passes[0].map(r => `${r.label} ${r.status} ${r.bytes}B`).join('\n'));
} else if (args[0] === '--verify') {
  const expected = JSON.parse(fs.readFileSync(args[1], 'utf8'));
  let ok = 0, total = 0;
  const bad = [];
  for (let p = 0; p < 2; p++) for (let i = 0; i < expected[p].length; i++) {
    total++;
    const a = passes[p][i], e = expected[p][i];
    try { assert.deepEqual({...a, body: undefined}, {...e, body: undefined}); ok++; } catch { bad.push(`pass${p + 1}:${e.label}`); }
  }
  console.log(`Verified ${ok}/${total} raw-byte responses identical (status, headers, sha256 of body bytes).`);
  if (bad.length) { console.log('MISMATCH: ' + bad.join(', ')); process.exitCode = 1; }
} else console.log('usage: --save <file> | --verify <file>');
}

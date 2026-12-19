// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import inspector from 'node:inspector';
import {performance} from 'node:perf_hooks';
import {stubRuntime, toolValue, APPS_CAPABILITIES} from './witnesses/_hosted-lib.mjs';
import {handleMcp, PROTOCOL_VERSION, RapierDocument} from '../mcp/worker.mjs';

function buildLargeMarkdown(sections = 60) {
  const parts = ['# System Architecture & Operational Handbook\n\nThis handbook documents the production protocol, state machine, storage layout, and operational procedures.\n'];
  for (let i = 1; i <= sections; i++) {
    parts.push(
      `\n## Section ${i}: Subsystem Component ${i}\n\n` +
      `Paragraph ${i}.1 explains the responsibilities of component ${i} under normal and degraded load. ` +
      `Every request entering stage ${i} carries an authority token, a revision expectation, and a bounded payload.\n\n` +
      `Paragraph ${i}.2 details the invariant checks for stage ${i}: scalar boundaries, UTF-8 byte limits, ` +
      `and idempotent replay receipts keyed by caller principal and operation identity.\n\n` +
      `| Metric | Target (${i}) | Limit (${i}) | Action |\n` +
      `| --- | --- | --- | --- |\n` +
      `| Latency p50 | ${i} ms | ${i * 3} ms | Observe |\n` +
      `| Latency p99 | ${i * 2} ms | 10 ms | Shed tail |\n\n` +
      '```javascript\n' +
      `export function verifyStage${i}(state, input) {\n` +
      `  if (state.revision !== input.expectedRevision) return {outcome: 'conflict', stage: ${i}};\n` +
      `  return {outcome: 'ok', stage: ${i}, chars: state.text.length};\n` +
      '}\n' +
      '```\n'
    );
  }
  return parts.join('');
}

const SMALL_DOC = '# Notes\n\nFirst paragraph of the small note.\n\n## Second Heading\n\nSecond paragraph with a few words to edit.\n';
const LARGE_DOC = buildLargeMarkdown(60);
const XL_DOC = buildLargeMarkdown(140);

function withDeterministicEnv(fn) {
  const realNow = Date.now;
  const realUuid = crypto.randomUUID.bind(crypto);
  const realRandomValues = crypto.getRandomValues.bind(crypto);
  const realSetTimeout = globalThis.setTimeout;
  let clock = 1760000000000;
  let uuidCounter = 1;
  let byteSeed = 0x12345678;
  Date.now = () => {
    clock += 10;
    return clock;
  };
  crypto.randomUUID = () => {
    const hex = (uuidCounter++).toString(16).padStart(12, '0');
    return `00000000-0000-4000-8000-${hex}`;
  };
  crypto.getRandomValues = array => {
    const view = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
    for (let i = 0; i < view.length; i++) {
      byteSeed = (Math.imul(byteSeed, 1664525) + 1013904223) >>> 0;
      view[i] = (byteSeed >>> 16) & 0xff;
    }
    return array;
  };
  globalThis.setTimeout = (cb, ms, ...rest) => realSetTimeout(cb, ms === 25 ? 60000 : ms, ...rest);
  return Promise.resolve().then(fn).finally(() => {
    Date.now = realNow;
    crypto.randomUUID = realUuid;
    crypto.getRandomValues = realRandomValues;
    globalThis.setTimeout = realSetTimeout;
  });
}

async function rawMcp(env, body, {url, headers = {}, ip = '203.0.113.10'} = {}) {
  const request = new Request(url || (env?.OAUTH_ORIGIN || 'https://rapier.example') + '/mcp', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Accept': 'application/json, text/event-stream',
      'MCP-Protocol-Version': PROTOCOL_VERSION,
      'CF-Connecting-IP': ip,
      ...headers,
    },
    body: JSON.stringify(body),
  });
  const response = await handleMcp(request, env);
  const bytes = Buffer.from(await response.arrayBuffer());
  const text = new TextDecoder().decode(bytes);
  const capturedHeaders = {};
  for (const [k, v] of response.headers.entries()) capturedHeaders[k.toLowerCase()] = v;
  const json = text ? JSON.parse(text) : null;
  const value = json?.result ? toolValue(json.result) : undefined;
  return {status: response.status, headers: capturedHeaders, bytes, text, json, value};
}

function extractEditorChannel(openRes) {
  const rapier = openRes.json?.result?._meta?.rapier;
  assert.ok(rapier?.editorKey && rapier?.editorTransport && rapier?.editorDocument, 'Expected Apps editor channel metadata on open');
  return {
    editorKey: rapier.editorKey,
    transport: rapier.editorTransport,
    editorDocument: rapier.editorDocument,
    seq: 0,
  };
}

async function syncHumanContext(env, channel, revision, rpcId = 'ctx') {
  channel.seq++;
  const res = await rawMcp(env, {
    jsonrpc: '2.0',
    id: rpcId,
    method: 'tools/call',
    params: {
      name: 'document.human_context',
      arguments: {
        document: channel.editorDocument,
        editorKey: channel.editorKey,
        expectedRevision: revision,
        contextId: 'ctx_bench',
        sequence: channel.seq,
        visible: true,
        editing: false,
        view: 'formatted',
      },
      _meta: {'rapier/editorKey': channel.editorKey},
    },
  }, {
    url: channel.transport.url,
    headers: {Authorization: 'Bearer ' + channel.transport.ticket},
  });
  if (res.json?.result?.isError || res.json?.error) {
    throw new Error(`syncHumanContext failed: ${res.text}`);
  }
  return res;
}

function simulateColdWakeup(env) {
  for (const [id, instance] of env.__instances.entries()) {
    env.__instances.set(id, new RapierDocument({storage: instance.ctx.storage}, env));
  }
}

export function outcomeOf(res) {
  return `${res.status}:${res.json?.error ? 'rpc-error' : res.json?.result?.isError ? 'tool-error' : 'ok'}`;
}
const wire = (label, res, intended) => Object.defineProperty({label, intended, outcome: outcomeOf(res), status: res.status, headers: res.headers,
  sha256: createHash('sha256').update(res.bytes).digest('hex'), bytes: res.bytes.length, text: res.text}, 'raw', {value: res.bytes});

export async function runGoldenSuite() {
  return withDeterministicEnv(async () => {
    const env = stubRuntime();
    const responses = [];
    let rpcId = 1;
    let opSeq = 1;
    const nextOpId = prefix => `${prefix}-${opSeq++}`;
    const record = async (label, body, {expectError = false, ...opts} = {}) => {
      const res = await rawMcp(env, {jsonrpc: '2.0', id: 'r' + (rpcId++), ...body}, opts);
      const intended = expectError ? '200:tool-error' : '200:ok';
      if (outcomeOf(res) !== intended) throw new Error(`${label}: intended ${intended}, got ${outcomeOf(res)}: ${res.text.slice(0, 300)}`);
      responses.push(wire(label, res, intended));
      return res;
    };

    const initRes = await record('initialize', {
      method: 'initialize',
      params: {protocolVersion: PROTOCOL_VERSION, capabilities: APPS_CAPABILITIES, clientInfo: {name: 'bench-client', version: '1.0.0'}},
    });
    const sessionId = initRes.headers['mcp-session-id'];
    const sessionHeaders = {'Mcp-Session-Id': sessionId};

    await record('tools/list:anon', {method: 'tools/list', params: {}});

    const openSmall = await record('open:small', {
      method: 'tools/call',
      params: {name: 'open', arguments: {operation_id: nextOpId('open'), filename: 'small.md', text: SMALL_DOC}},
    }, {headers: sessionHeaders});
    const smallDoc = openSmall.value.document;
    let smallRev = openSmall.value.revision;
    const smallChannel = extractEditorChannel(openSmall);

    await record('read:small:default', {
      method: 'tools/call',
      params: {name: 'read', arguments: {operation_id: nextOpId('read'), document: smallDoc}},
    });
    await record('read:small:outline', {
      method: 'tools/call',
      params: {name: 'read', arguments: {operation_id: nextOpId('read'), document: smallDoc, as: 'outline', state: true}},
    });
    await record('read:small:guide', {
      method: 'tools/call',
      params: {name: 'read', arguments: {operation_id: nextOpId('read'), guide: 'overview'}},
    });

    const editSmall = await record('edit:small', {
      method: 'tools/call',
      params: {
        name: 'edit',
        arguments: {
          operation_id: nextOpId('edit'),
          document: smallDoc,
          revision: smallRev,
          changes: [{
            heading: 'Second Heading',
            old: 'a few words to edit.',
            new: 'updated words after the first edit.',
          }],
        },
      },
    });
    smallRev = editSmall.value.revision;
    const smallAct = editSmall.value.act;

    const ctxSmall = await syncHumanContext(env, smallChannel, smallRev, 'r' + (rpcId++));
    responses.push(wire('editor:small:human_context', ctxSmall, '200:ok'));

    await record('show:small:passage', {
      method: 'tools/call',
      params: {name: 'show', arguments: {operation_id: nextOpId('show'), document: smallDoc, target: 'passage', text: 'updated words after the first edit.'}},
    });
    await record('export:small:markdown', {
      method: 'tools/call',
      params: {name: 'export', arguments: {operation_id: nextOpId('export'), document: smallDoc, format: 'markdown'}},
    });

    await record('undo:small', {
      method: 'tools/call',
      params: {name: 'undo', arguments: {operation_id: nextOpId('undo'), document: smallDoc, act: smallAct}},
    });

    const openXl = await record('open:xl', {
      method: 'tools/call',
      params: {name: 'open', arguments: {operation_id: nextOpId('open'), filename: 'handbook.md', text: XL_DOC}},
    }, {headers: sessionHeaders});
    const xlDoc = openXl.value.document;
    let xlRev = openXl.value.revision;
    const xlChannel = extractEditorChannel(openXl);
    let lastXlAct = null;

    for (let i = 1; i <= 15; i++) {
      const edited = await record(`edit:xl:seq-${i}`, {
        method: 'tools/call',
        params: {
          name: 'edit',
          arguments: {
            operation_id: nextOpId('edit'),
            document: xlDoc,
            revision: xlRev,
            turn_id: `turn_${Math.ceil(i / 3)}`,
            label: `Update subsystem ${i}`,
            changes: [{
              heading: `Section ${i}: Subsystem Component ${i}`,
              old: `Paragraph ${i}.1 explains the responsibilities of component ${i} under normal and degraded load.`,
              new: `Paragraph ${i}.1 explains the verified responsibilities of component ${i} under normal, peak, and degraded load (rev ${i}).`,
            }],
          },
        },
      });
      xlRev = edited.value.revision;
      lastXlAct = edited.value.act;
    }

    simulateColdWakeup(env);

    await record('read:xl:cold-outline', {
      method: 'tools/call',
      params: {name: 'read', arguments: {operation_id: nextOpId('read'), document: xlDoc, as: 'outline', state: true}},
    });
    await record('read:xl:section', {
      method: 'tools/call',
      params: {name: 'read', arguments: {operation_id: nextOpId('read'), document: xlDoc, heading: 'Section 10: Subsystem Component 10'}},
    });
    await record('read:xl:query', {
      method: 'tools/call',
      params: {name: 'read', arguments: {operation_id: nextOpId('read'), document: xlDoc, query: 'verified responsibilities'}},
    });
    await record('read:xl:history', {
      method: 'tools/call',
      params: {name: 'read', arguments: {operation_id: nextOpId('read'), document: xlDoc, history: true, state: true}},
    });

    const ctxXl = await syncHumanContext(env, xlChannel, xlRev, 'r' + (rpcId++));
    responses.push(wire('editor:xl:human_context', ctxXl, '200:ok'));

    await record('show:xl:passage', {
      method: 'tools/call',
      params: {name: 'show', arguments: {operation_id: nextOpId('show'), document: xlDoc, target: 'passage', heading: 'Section 12: Subsystem Component 12'}},
    });
    await record('show:xl:pointer', {
      method: 'tools/call',
      params: {name: 'show', arguments: {operation_id: nextOpId('show'), document: xlDoc, target: 'pointer', heading: 'Section 5: Subsystem Component 5', words: 'Check this invariant'}},
    });
    await record('show:xl:view', {
      method: 'tools/call',
      params: {name: 'show', arguments: {operation_id: nextOpId('show'), document: xlDoc, target: 'view', view: 'formatted'}},
    });
    await record('show:xl:comparison', {
      method: 'tools/call',
      params: {name: 'show', arguments: {operation_id: nextOpId('show'), document: xlDoc, target: 'comparison', turn_id: 'turn_2', name: 'Turn 2 review'}},
    });

    await record('export:xl:markdown', {
      method: 'tools/call',
      params: {name: 'export', arguments: {operation_id: nextOpId('export'), document: xlDoc, format: 'markdown'}},
    });
    await record('export:xl:html', {
      method: 'tools/call',
      params: {name: 'export', arguments: {operation_id: nextOpId('export'), document: xlDoc, format: 'html'}},
    });
    await record('export:xl:save', {
      method: 'tools/call',
      params: {name: 'export', arguments: {operation_id: nextOpId('export'), document: xlDoc, to: 'save'}},
    });

    await record('undo:xl:last', {
      method: 'tools/call',
      params: {name: 'undo', arguments: {operation_id: nextOpId('undo'), document: xlDoc, act: lastXlAct}},
    });
    await record('undo:xl:turn', {
      method: 'tools/call',
      params: {name: 'undo', arguments: {operation_id: nextOpId('undo'), document: xlDoc, turn_id: 'turn_4'}},
    });

    await record('open:xl:resume', {
      method: 'tools/call',
      params: {name: 'open', arguments: {operation_id: nextOpId('open'), document: xlDoc}},
    });

    await record('error:invalid-args', {
      method: 'tools/call',
      params: {name: 'read', arguments: {operation_id: nextOpId('read'), document: xlDoc, unknown_field: true}},
    }, {expectError: true});

    return responses;
  });
}

function measureCpuMs(fn) {
  const startCpu = process.cpuUsage();
  const startWall = performance.now();
  return Promise.resolve().then(fn).then(result => {
    const cpu = process.cpuUsage(startCpu);
    const wallMs = performance.now() - startWall;
    const cpuMs = (cpu.user + cpu.system) / 1000;
    return {result, cpuMs, userMs: cpu.user / 1000, sysMs: cpu.system / 1000, wallMs};
  });
}

function stats(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const sum = sorted.reduce((a, b) => a + b, 0);
  const pick = p => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
  return {
    count: sorted.length,
    mean: +(sum / sorted.length).toFixed(3),
    p50: +pick(0.50).toFixed(3),
    p90: +pick(0.90).toFixed(3),
    p95: +pick(0.95).toFixed(3),
    p99: +pick(0.99).toFixed(3),
    max: +sorted[sorted.length - 1].toFixed(3),
  };
}

async function runBenchmark({iterations = 25, profile = false} = {}) {
  const env = stubRuntime();
  let rpcId = 1;
  let opSeq = 1;
  const nextOpId = prefix => `${prefix}-${opSeq++}`;
  const call = async (body, opts) => {
    const res = await rawMcp(env, {jsonrpc: '2.0', id: 'b' + (rpcId++), ...body}, opts);
    if (res.json?.result?.isError) {
      throw new Error(`Benchmark tool call failed (${body.params?.name}): ${res.text}`);
    }
    return res;
  };

  const initRes = await call({method: 'initialize', params: {protocolVersion: PROTOCOL_VERSION, capabilities: APPS_CAPABILITIES, clientInfo: {name: 'bench', version: '1.0'}}});
  const sessionHeaders = {'Mcp-Session-Id': initRes.headers['mcp-session-id']};
  await call({method: 'tools/list', params: {}});

  const smallOpen = await call({method: 'tools/call', params: {name: 'open', arguments: {operation_id: nextOpId('open'), filename: 'small.md', text: SMALL_DOC}}}, {headers: sessionHeaders});
  const smallDoc = smallOpen.value.document;
  let smallRev = smallOpen.value.revision;

  const xlOpen = await call({method: 'tools/call', params: {name: 'open', arguments: {operation_id: nextOpId('open'), filename: 'handbook.md', text: XL_DOC}}}, {headers: sessionHeaders});
  const xlDoc = xlOpen.value.document;
  let xlRev = xlOpen.value.revision;
  const xlChannel = extractEditorChannel(xlOpen);

  for (let i = 1; i <= 20; i++) {
    const res = await call({
      method: 'tools/call',
      params: {
        name: 'edit',
        arguments: {
          operation_id: nextOpId('edit'),
          document: xlDoc,
          revision: xlRev,
          turn_id: `turn_${i}`,
          label: `Initial history act ${i}`,
          changes: [{
            heading: `Section ${i}: Subsystem Component ${i}`,
            old: `Latency p50 | ${i} ms`,
            new: `Latency p50 | ${i}.0 ms`,
          }],
        },
      },
    });
    xlRev = res.value.revision;
  }

  const buckets = new Map();
  const allSamples = [];
  const recordSample = (name, cpuMs) => {
    if (!buckets.has(name)) buckets.set(name, []);
    buckets.get(name).push(cpuMs);
    allSamples.push({name, cpuMs});
  };

  let session = null;
  if (profile) {
    session = new inspector.Session();
    session.connect();
    await new Promise((resolve, reject) => session.post('Profiler.enable', err => err ? reject(err) : resolve()));
    await new Promise((resolve, reject) => session.post('Profiler.start', err => err ? reject(err) : resolve()));
  }

  for (let iter = 0; iter < iterations; iter++) {
    {
      const m = await measureCpuMs(() => call({
        method: 'initialize',
        params: {protocolVersion: PROTOCOL_VERSION, capabilities: APPS_CAPABILITIES, clientInfo: {name: 'bench', version: '1.0'}},
      }));
      recordSample('initialize', m.cpuMs);
    }
    {
      const m = await measureCpuMs(() => call({method: 'tools/list', params: {}}));
      recordSample('tools/list', m.cpuMs);
    }
    {
      const m = await measureCpuMs(() => call({
        method: 'tools/call',
        params: {name: 'open', arguments: {operation_id: nextOpId('open'), filename: `note-${iter}.md`, text: SMALL_DOC}},
      }, {ip: `203.0.113.${10 + (iter % 200)}`}));
      recordSample('open:small', m.cpuMs);
    }
    if (iter % 5 === 0) {
      const m = await measureCpuMs(() => call({
        method: 'tools/call',
        params: {name: 'open', arguments: {operation_id: nextOpId('open'), filename: `large-${iter}.md`, text: LARGE_DOC}},
      }, {ip: `198.51.100.${10 + (iter % 200)}`}));
      recordSample('open:large(48KB)', m.cpuMs);
    }
    {
      const m = await measureCpuMs(() => call({
        method: 'tools/call',
        params: {name: 'read', arguments: {operation_id: nextOpId('read'), document: smallDoc}},
      }));
      recordSample('read:small', m.cpuMs);
    }
    {
      const target = iter % 2 === 0 ? 'a few words to edit.' : 'updated words in small note.';
      const replacement = iter % 2 === 0 ? 'updated words in small note.' : 'a few words to edit.';
      const m = await measureCpuMs(() => call({
        method: 'tools/call',
        params: {
          name: 'edit',
          arguments: {
            operation_id: nextOpId('edit'),
            document: smallDoc,
            revision: smallRev,
            changes: [{heading: 'Second Heading', old: target, new: replacement}],
          },
        },
      }));
      smallRev = m.result.value.revision;
      recordSample('edit:small', m.cpuMs);
    }
    {
      const m = await measureCpuMs(() => call({
        method: 'tools/call',
        params: {name: 'read', arguments: {operation_id: nextOpId('read'), document: xlDoc, as: 'outline', state: true}},
      }));
      recordSample('read:xl:outline', m.cpuMs);
    }
    {
      const section = 25 + (iter % 50);
      const m = await measureCpuMs(() => call({
        method: 'tools/call',
        params: {name: 'read', arguments: {operation_id: nextOpId('read'), document: xlDoc, query: `Subsystem Component ${section}`}},
      }));
      recordSample('read:xl:query', m.cpuMs);
    }
    {
      const m = await measureCpuMs(() => call({
        method: 'tools/call',
        params: {name: 'read', arguments: {operation_id: nextOpId('read'), document: xlDoc, history: true, state: true}},
      }));
      recordSample('read:xl:history', m.cpuMs);
    }
    {
      const section = 30 + (iter % 40);
      const editM = await measureCpuMs(() => call({
        method: 'tools/call',
        params: {
          name: 'edit',
          arguments: {
            operation_id: nextOpId('edit'),
            document: xlDoc,
            revision: xlRev,
            changes: [{
              heading: `Section ${section}: Subsystem Component ${section}`,
              old: `Paragraph ${section}.1 explains the responsibilities of component ${section} under normal and degraded load.`,
              new: `Paragraph ${section}.1 explains the responsibilities of component ${section} under normal, burst, and degraded load (iter ${iter}).`,
            }],
          },
        },
      }));
      xlRev = editM.result.value.revision;
      const actId = editM.result.value.act;
      recordSample('edit:xl(112KB,20acts)', editM.cpuMs);

      const undoM = await measureCpuMs(() => call({
        method: 'tools/call',
        params: {name: 'undo', arguments: {operation_id: nextOpId('undo'), document: xlDoc, act: actId}},
      }));
      xlRev = undoM.result.value.revision;
      recordSample('undo:xl(112KB,21acts)', undoM.cpuMs);
    }
    {
      const ctxM = await measureCpuMs(() => syncHumanContext(env, xlChannel, xlRev, 'ctx' + (rpcId++)));
      recordSample('editor:xl:human_context', ctxM.cpuMs);

      const m1 = await measureCpuMs(() => call({
        method: 'tools/call',
        params: {name: 'show', arguments: {operation_id: nextOpId('show'), document: xlDoc, target: 'passage', heading: 'Section 40: Subsystem Component 40'}},
      }));
      recordSample('show:xl:passage', m1.cpuMs);

      const m2 = await measureCpuMs(() => call({
        method: 'tools/call',
        params: {name: 'show', arguments: {operation_id: nextOpId('show'), document: xlDoc, target: 'comparison', turn_id: 'turn_2'}},
      }));
      recordSample('show:xl:comparison', m2.cpuMs);
    }
    {
      const mMd = await measureCpuMs(() => call({
        method: 'tools/call',
        params: {name: 'export', arguments: {operation_id: nextOpId('export'), document: xlDoc, format: 'markdown'}},
      }));
      recordSample('export:xl:markdown', mMd.cpuMs);

      if (iter % 5 === 0) {
        const mHtml = await measureCpuMs(() => call({
          method: 'tools/call',
          params: {name: 'export', arguments: {operation_id: nextOpId('export'), document: xlDoc, format: 'html'}},
        }));
        recordSample('export:xl:html', mHtml.cpuMs);
      }
    }
    if (iter % 5 === 0) {
      simulateColdWakeup(env);
      const mCold = await measureCpuMs(() => call({
        method: 'tools/call',
        params: {name: 'read', arguments: {operation_id: nextOpId('read'), document: xlDoc, as: 'outline', state: true}},
      }));
      recordSample('read:xl:cold-do-wakeup', mCold.cpuMs);
    }
  }

  let profileTop = null;
  if (session) {
    const {profile: cpuProfile} = await new Promise((resolve, reject) =>
      session.post('Profiler.stop', (err, res) => err ? reject(err) : resolve(res)));
    session.disconnect();
    const selfHits = new Map();
    for (const node of cpuProfile.nodes) {
      if (!node.hitCount) continue;
      const cf = node.callFrame;
      if (!cf.url || cf.url.startsWith('node:')) continue;
      const shortUrl = cf.url.replace(/^.*\/repo\//, 'repo/');
      const key = `${cf.functionName || '(anonymous)'} (${shortUrl}:${cf.lineNumber + 1})`;
      selfHits.set(key, (selfHits.get(key) || 0) + node.hitCount);
    }
    profileTop = [...selfHits.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 25)
      .map(([fn, hits]) => ({fn, hits}));
  }

  const perOperation = {};
  for (const [name, values] of buckets.entries()) {
    perOperation[name] = stats(values);
  }
  const overall = stats(allSamples.map(s => s.cpuMs));
  const slowestSamples = [...allSamples].sort((a, b) => b.cpuMs - a.cpuMs).slice(0, 10);

  return {overall, perOperation, slowestSamples, profileTop};
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
const args = process.argv.slice(2);
const saveIdx = args.indexOf('--save-baseline');
const verifyIdx = args.indexOf('--verify-baseline');
const profile = args.includes('--profile');
const iterIdx = args.indexOf('--iterations');
const iterations = iterIdx >= 0 ? Number(args[iterIdx + 1]) : 25;

if (saveIdx >= 0) {
  const target = args[saveIdx + 1];
  const golden = await runGoldenSuite();
  fs.writeFileSync(target, JSON.stringify(golden, null, 2));
  console.log(`Saved ${golden.length} golden wire responses to ${target}`);
} else if (verifyIdx >= 0) {
  const target = args[verifyIdx + 1];
  const expected = JSON.parse(fs.readFileSync(target, 'utf8'));
  const actual = await runGoldenSuite();
  assert.equal(actual.length, expected.length, 'Golden response count mismatch');
  for (let i = 0; i < expected.length; i++) {
    assert.equal(actual[i].label, expected[i].label, `Label mismatch at ${i}`);
    assert.equal(actual[i].status, expected[i].status, `Status mismatch for ${expected[i].label}`);
    assert.deepEqual(actual[i].headers, expected[i].headers, `Headers mismatch for ${expected[i].label}`);
    assert.equal(actual[i].text, expected[i].text, `Wire body mismatch for ${expected[i].label}`);
  }
  console.log(`Verified ${actual.length}/${expected.length} responses: status, headers and decoded text identical (raw-byte proof: tools/door-golden-proof.mjs).`);
} else {
  const report = await runBenchmark({iterations, profile});
  console.log(JSON.stringify(report, null, 2));
}
}

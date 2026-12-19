// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {existsSync, mkdtempSync, readFileSync, rmSync, statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, extname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {TOOLS, mcpDescriptors, publishedSchema, UI_RESOURCE} from '../agent/catalog.mjs';
import {convertOnDoor} from '../mcp/convert-door.mjs';
import {handleMcp} from '../mcp/worker.mjs';
import {createUseObservation} from '../mcp/use-observation.mjs';
import {inspectSVG} from '../images/assets.mjs';
import {stillFiles} from './jxl-vendor.mjs';
import {decoder} from '../images/jxl/public/test/decoder.mjs';
import {launch, openPage} from './witness.mjs';
import {stubRuntime, rpc, appsRpc} from './witnesses/_hosted-lib.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const HOSTED_TOOLS_LIST_CEILING = 14485;
const PLAIN_TOOLS_LIST_CEILING = 14109;
const EXPECTED_TOOLS = ['open', 'read', 'edit', 'undo', 'show', 'export', 'convert', 'feedback'];

test('catalog: all 8 tools open with Use this when, state Not for, have no semicolons, and stay within tools/list byte ceiling', () => {
  const appsRaw = mcpDescriptors({uiResource: UI_RESOURCE});
  const plainRaw = mcpDescriptors();
  const appsPublished = appsRaw.map(t => ({...t, inputSchema: publishedSchema(t.inputSchema)}));
  const plainPublished = plainRaw.map(t => ({...t, inputSchema: publishedSchema(t.inputSchema)}));

  assert.deepEqual(TOOLS.map(t => t.name), EXPECTED_TOOLS);
  assert.deepEqual(appsPublished.map(t => t.name), EXPECTED_TOOLS);

  const appsBytes = Buffer.byteLength(JSON.stringify({tools: appsPublished}), 'utf8');
  const plainBytes = Buffer.byteLength(JSON.stringify({tools: plainPublished}), 'utf8');
  assert.ok(
    appsBytes <= HOSTED_TOOLS_LIST_CEILING,
    `hosted tools/list grew to ${appsBytes} bytes (ceiling ${HOSTED_TOOLS_LIST_CEILING})`,
  );
  assert.ok(
    plainBytes <= PLAIN_TOOLS_LIST_CEILING,
    `plain tools/list grew to ${plainBytes} bytes (ceiling ${PLAIN_TOOLS_LIST_CEILING})`,
  );

  for (const [surface, list] of [['core', TOOLS], ['hosted', appsPublished], ['plain', plainPublished]]) {
    for (const tool of list) {
      assert.match(tool.description, /^Use this when /, `${surface} ${tool.name} must open with "Use this when "`);
      assert.match(tool.description, /\bNot for /, `${surface} ${tool.name} must state what it is not for`);
      assert.ok(tool.description.length <= 512, `${surface} ${tool.name} description exceeds 512 chars (${tool.description.length})`);
      assert.equal(tool.description.includes(';'), false, `${surface} ${tool.name} description contains a semicolon`);
      for (const [prop, schema] of Object.entries(tool.inputSchema.properties || {})) {
        if (typeof schema.description === 'string') {
          assert.equal(schema.description.includes(';'), false, `${surface} ${tool.name}.${prop} description contains a semicolon`);
        }
      }
    }
  }

  for (const convertTool of [TOOLS.find(t => t.name === 'convert'), appsPublished.find(t => t.name === 'convert')]) {
    assert.ok(convertTool);
    for (const term of ['convert', 'shrink', 'resize', 'pictures', 'video', 'JPEG XL', 'SVG', 'PNG']) {
      assert.ok(convertTool.description.includes(term), `convert description missing "${term}": ${convertTool.description}`);
    }
    const props = convertTool.inputSchema.properties;
    assert.deepEqual(props.to?.enum, ['jxl', 'svg'], 'convert.to enum must be ["jxl", "svg"]');
    for (const opt of ['quality', 'effort']) {
      assert.ok(props[opt]?.description?.length > 0, `convert.${opt} must carry its setting description`);
    }
    assert.doesNotMatch(convertTool.description, /\beffort \d+-\d+\b/, 'effort range belongs on effort property description');
  }

  const agentsMd = readFileSync(join(REPO, '../docs/agents.md'), 'utf8');
  const lines = new Set(agentsMd.split('\n'));
  for (const descriptor of appsRaw) {
    assert.equal(
      lines.has('- **`' + descriptor.name + '`**: ' + descriptor.description),
      true,
      `docs/agents.md out of sync with ${descriptor.name}`,
    );
  }
});

test('convertOnDoor and /mcp tools/call hand off to:"svg" without converting on the server and observe format svg', async () => {
  const direct = convertOnDoor({
    files: [{file_id: 'f-logo', download_url: 'https://files.example/logo', mime_type: 'image/png', file_name: 'logo.png'}],
    to: 'svg',
  }, 0, 'openai');
  assert.equal(direct.reply.outcome, 'converter');
  assert.equal(direct.reply.to, 'svg');
  assert.deepEqual(direct.reply.receipt, {stage: 'handed_off'});
  assert.equal(direct.reply.converted, undefined);
  assert.equal(direct.reply.pictures, 1);
  assert.match(direct.reply.message, /trace to SVG on the person's own device/);
  assert.doesNotMatch(direct.reply.hint, /npx jpegxl/, 'SVG hint must not point shell callers to npx jpegxl');
  assert.equal(JSON.stringify(direct).includes('files.example'), false);

  const env = stubRuntime();
  let observed = null;
  const obs = createUseObservation('mcp', {sink: (_line, row) => { observed = row; }, now: () => 0});
  const res = await handleMcp(new Request('https://rapier.example/mcp', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': '2025-11-25',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 'svg-1',
      method: 'tools/call',
      params: {
        name: 'convert',
        arguments: {
          files: [{file_id: 'f-photo', download_url: 'https://files.example/photo', mime_type: 'image/png', file_name: 'photo.png'}],
          to: 'svg',
        },
      },
    }),
  }), env, {}, obs);
  obs.finish(res.status);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.result.isError, undefined, JSON.stringify(body));
  assert.equal(body.result.structuredContent.outcome, 'converter');
  assert.equal(body.result.structuredContent.to, 'svg');
  assert.equal(observed?.tool, 'convert');
  assert.equal(observed?.feature, 'convert');
  assert.equal(observed?.format, 'svg');
  assert.equal(observed?.outcome, 'succeeded');

  const badTarget = await rpc(env, 'tools/call', {name: 'convert', arguments: {to: 'webp'}});
  assert.equal(badTarget.result?.isError, true, 'unsupported convert target must be refused');
});

test('door-prompts.json holds ~30 direct, indirect and negative prompts covering Rapier tools and non-Rapier prompts', () => {
  const promptsPath = join(REPO, 'tools/door-prompts.json');
  assert.equal(existsSync(promptsPath), true, 'tools/door-prompts.json must exist');
  const raw = JSON.parse(readFileSync(promptsPath, 'utf8'));
  const rows = Array.isArray(raw) ? raw : raw.prompts;
  assert.ok(Array.isArray(rows), 'door-prompts.json must hold a prompts array');
  assert.ok(rows.length >= 28 && rows.length <= 36, `expected ~30 prompts, got ${rows.length}`);
  const allowedTools = new Set([...EXPECTED_TOOLS, null]);
  const kinds = new Set();
  const seen = new Set();
  for (const row of rows) {
    assert.equal(typeof row.prompt, 'string');
    assert.ok(row.prompt.trim().length >= 6);
    assert.equal(seen.has(row.prompt), false, `duplicate prompt: ${row.prompt}`);
    seen.add(row.prompt);
    assert.ok(['direct', 'indirect', 'negative'].includes(row.kind), `unexpected kind: ${row.kind}`);
    kinds.add(row.kind);
    assert.ok(allowedTools.has(row.tool), `unexpected tool: ${row.tool}`);
    if (row.kind === 'negative') assert.equal(row.tool, null, `negative prompt must expect null tool: ${row.prompt}`);
    else assert.notEqual(row.tool, null, `${row.kind} prompt must name a tool: ${row.prompt}`);
  }
  assert.deepEqual([...kinds].sort(), ['direct', 'indirect', 'negative']);
  assert.ok(rows.filter(r => r.tool === 'convert' && /svg|vector/i.test(r.prompt)).length >= 3, 'include SVG/vector convert prompts');
  assert.ok(rows.filter(r => r.kind === 'negative').length >= 6, 'include negative prompts');
});

test('AGENT-TOOLS.json, rapier.html, and converter first-screen contract stay current with catalog and converter view', () => {
  const agentTools = JSON.parse(readFileSync(join(REPO, 'AGENT-TOOLS.json'), 'utf8'));
  const expectedMcp = mcpDescriptors({uiResource: UI_RESOURCE}).map(tool => ({...tool, inputSchema: publishedSchema(tool.inputSchema)}));
  assert.deepEqual(agentTools.core, JSON.parse(JSON.stringify(TOOLS)));
  assert.deepEqual(agentTools.mcp, JSON.parse(JSON.stringify(expectedMcp)));

  const rapierHtml = readFileSync(join(REPO, 'rapier.html'), 'utf8');
  assert.deepEqual(rapierHtml.match(/id="rapier-part-[a-z0-9-]*"/g) || [], []);

  const firstScreen = JSON.parse(readFileSync(join(REPO, 'editor/first-screen.json'), 'utf8'));
  assert.equal(firstScreen.paths?.['/jxl']?.part?.id, 'jxl');
  assert.match(firstScreen.paths['/jxl'].part.html, /aria-label="JPEG XL converter"/);
  assert.match(firstScreen.paths['/jxl'].part.html, /<div class="rapier-jxl-view__title">JPEG XL converter<\/div>/);

  const buildJsonPath = join(REPO, 'dist/BUILD.json');
  if (existsSync(buildJsonPath)) {
    const buildReceipt = JSON.parse(readFileSync(buildJsonPath, 'utf8'));
    assert.deepEqual(buildReceipt.tools, EXPECTED_TOOLS);
    if (buildReceipt.profile === 'full' && buildReceipt.mode === 'release') {
      assert.equal(buildReceipt.firstScreen?.current, true, 'firstScreen must stay current in release dist/BUILD.json');
    }
  }
});

function buildLiveConverterAssets() {
  const appsSource = readFileSync(join(REPO, 'agent/apps.js'), 'utf8');
  const slice = (from, to) => {
    const start = appsSource.indexOf(from), end = appsSource.indexOf(to, start);
    assert.ok(start >= 0 && end > start, `missing ${from} in agent/apps.js`);
    return appsSource.slice(start, end);
  };
  const savingAndDownload = slice('  async function saveFile(', '\n  async function importFile(');
  const converterAdapter = slice('  const CHAT_PICTURE_BYTES =', '\n  // Remove exactly the draft');
  const pin = JSON.parse(readFileSync(join(REPO, 'images/vendor/rapier-jxl/PIN.json'), 'utf8'));
  const uploadKb = Math.round(pin.sizes.upload / 1000);
  const viewSource = readFileSync(join(REPO, 'jxl/view.js'), 'utf8')
    .replace(/JSON\.parse\((['"])RAPIER_JXL_VERSION\1\)/, JSON.stringify(JSON.stringify(pin.version)))
    .replace(/JSON\.parse\((['"])RAPIER_JXL_UPLOAD_KB\1\)/, JSON.stringify(JSON.stringify(uploadKb)));
  const makerSource = readFileSync(join(REPO, 'jxl/maker.js'), 'utf8');
  const firstScreen = JSON.parse(readFileSync(join(REPO, 'editor/first-screen.json'), 'utf8'));
  const earlyJxlHtml = firstScreen.paths['/jxl'].part.html;

  const pageHtml = `<!doctype html>
<meta charset="utf-8">
<div id="early-holder">${earlyJxlHtml}</div>
<script type="module" src="/__door-svg-harness.mjs"></script>`;

  const [jxlStill, jxlStillClient] = stillFiles(JSON.parse(readFileSync(new URL('../images/vendor/rapier-jxl/PIN.json', import.meta.url), 'utf8')).version);
  const harnessMjs = `import * as RapierImageAssets from '/images/assets.mjs';
import * as RapierSvgTrace from '/images/svg-trace.mjs';
import * as RapierLargePhoto from '/jxl/large-photo.mjs';
import * as RapierJxlConvert from '/jxl/convert.mjs';
import * as RapierJxlMaker from '/jxl/maker.mjs';
import * as jxlClient from '/images/vendor/rapier-jxl/${jxlStillClient}';
import * as jxlMaxClient from '/images/vendor/rapier-jxl/max.browser.mjs';

try {
  globalThis.RAPIER_FILE_DOWNLOAD_ORIGINS = ['https://files.example'];
  globalThis.RapierImageAssets = RapierImageAssets;
  globalThis.RapierSvgTrace = RapierSvgTrace;
  globalThis.RapierLargePhoto = RapierLargePhoto;
  globalThis.RapierJxlConvert = RapierJxlConvert;
  globalThis.RapierJxlMaker = RapierJxlMaker;

  jxlClient.configure({
    maxPixels: 268435456,
    maxPendingBytes: 268435456 * 4,
    workerFactory: () => new Worker('/images/vendor/rapier-jxl/${jxlStill}', {type: 'module', name: '${jxlStill === 'rapier.mjs' ? 'rapier-jxl/rapier worker' : 'rapier-jxl worker'}'}),
  });

  jxlMaxClient.configure({
    maxPixels: 268435456,
    maxPendingBytes: 268435456 * 4,
    workerFactory: () => new Worker('/images/vendor/rapier-jxl/max.mjs', {type: 'module', name: 'rapier-jxl/max worker'}),
  });
  const usesMax = (operation, options) => operation === 'fit' || operation === 'variants' ||
    operation === 'encode' && (options?.effort === 10 || options?.effort === 1 ||
      options?.fidelity !== 'exact' && options?.fidelity?.quality !== 100 && (options?.effort ?? 7) < 6);
  globalThis.RapierEmbeddedImages = {
    codec: async (operation, input, options, work = {}) => {
      const client = usesMax(operation, options) ? jxlMaxClient : jxlClient;
      const res = await client[operation](input, {...options, signal: work.signal, onProgress: work.progress});
      if (operation === 'decode') return res;
      const rec = operation === 'variants' ? res?.[0] : res;
      return rec?.bytes ?? null;
    },
    whenJxlDisplayKnown: async () => false,
  };

  let tracePartLoads = 0;
  function loadClassicScript(src) {
    return new Promise((ok, no) => {
      const el = document.createElement('script');
      el.src = src;
      el.onload = () => ok();
      el.onerror = () => no(new Error('Failed to load ' + src));
      document.head.append(el);
    });
  }

  globalThis._rapierPartAvailable = id => id === 'jxl' || id === 'trace';
  globalThis.RapierParts = {
    status: id => ({status: id === 'trace' && globalThis.RapierSvgTracePart ? 'ready' : 'available'}),
    pin: () => ({bytes: 0}),
    check: async () => {},
    need: async id => {
      if (id === 'jxl') return;
      if (id === 'trace') {
        if (!globalThis.RapierSvgTracePart) {
          tracePartLoads++;
          await loadClassicScript('/images/svg-trace.js');
        }
        return;
      }
      throw new Error('Unexpected part need: ' + id);
    },
  };
  globalThis._rapierPartReady = id => globalThis.RapierParts.need(id).then(() => true, () => false);

  globalThis._rapierJxlDoor = {born: false, tab: ''};
  globalThis._rapierJxlEncoderPresent = () => true;
  globalThis._rapierSwitchSlide = () => {};
  globalThis._rapierProgressOpen = () => ({set() {}, now() {}, end() {}});
  globalThis._rapierToolAlso = () => {
    const aside = document.createElement('aside');
    aside.className = 'rapier-tool-footer rapier-tool-also';
    return aside;
  };
  globalThis._rapierInfoSheetShow = () => document.createElement('ul');
  globalThis.showToast = () => {};
  globalThis.rapierConfirm = async () => true;
  const prefs = {};
  globalThis.RapierPreferences = {read: k => prefs[k], write: (k, v) => { prefs[k] = v; }};

  let _rapierJxlMakerPart = null;
  let _rapierJxlPart = null;
  ${makerSource}
  globalThis._rapierJxlMakerPart = _rapierJxlMakerPart;
  ${viewSource}
  globalThis._rapierJxlPart = _rapierJxlPart;

  const earlySurface = document.querySelector('#early-holder > .rapier-jxl-view');
  _rapierJxlPart.open();
  const liveDefaultSurface = document.querySelector('body > .rapier-jxl-view');
  globalThis.__freshJxlCheck = {
    earlyTitle: earlySurface?.querySelector('.rapier-jxl-view__title')?.textContent,
    liveTitle: liveDefaultSurface?.querySelector('.rapier-jxl-view__title')?.textContent,
    liveAriaLabel: liveDefaultSurface?.getAttribute('aria-label'),
    quickHidden: liveDefaultSurface?.querySelector('.rapier-jxl-view__quick')?.hidden,
    qualityHidden: liveDefaultSurface?.querySelector('.rapier-jxl-view__part')?.hidden,
  };
  _rapierJxlPart.close();
  document.getElementById('early-holder').remove();

  const receipts = [];
  const downloads = [];
  const notices = [];
  const capabilities = {downloadFile: {}};
  const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const canUpload = () => typeof window.openai?.uploadFile === 'function';
  const host = {notify: (msg, level) => notices.push({msg, level})};
  let closed = false, initialized = true, modelAvailable = true, pairedId = null;

  async function request(method, params) {
    if (method === 'ui/update-model-context' && params?.structuredContent?.converter) {
      receipts.push(structuredClone(params.structuredContent.converter));
    }
    return {};
  }

  async function exportFile(blob, filename) {
    const buf = new Uint8Array(await blob.arrayBuffer());
    let bin = '';
    for (let i = 0; i < buf.length; i += 0x8000) {
      bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    }
    downloads.push({
      uri: 'file:///' + filename,
      mimeType: blob.type || 'application/octet-stream',
      blob: btoa(bin),
    });
    return true;
  }

  ${savingAndDownload}
  ${converterAdapter}

  window.RapierMcpApp = {saveFile};
  globalThis.__doorSvgHarness = {
    openConverter,
    rememberChatLinks,
    receipts,
    downloads,
    notices,
    getTracePartLoads: () => tracePartLoads,
  };
  globalThis.__doorSvgReady = true;
} catch (err) {
  globalThis.__doorSvgInitError = String(err?.stack || err);
}
`;

  return {pageHtml, harnessMjs};
}

test('browser: hosted Door convert {to:"svg"} traces a real photo and a logo to valid SVG, and converts SVG to JPEG XL', async () => {
  const photoPng = readFileSync(join(REPO, 'images/jxl/photos/kodak/kodim03.png'));
  const logoPng = readFileSync(join(REPO, 'images/jxl/photos/graphics/logo.png'));
  const {pageHtml, harnessMjs} = buildLiveConverterAssets();

  const env = stubRuntime({FILE_DOWNLOAD_ORIGINS: 'https://files.example'});
  const svgArgs = {
    files: [
      {file_id: 'file-kodak', download_url: 'https://files.example/file-kodak', mime_type: 'image/png', file_name: 'kodim03.png'},
      {file_id: 'file-logo', download_url: 'https://files.example/file-logo', mime_type: 'image/png', file_name: 'logo.png'},
    ],
    to: 'svg',
  };
  const svgCall = (await appsRpc(env, 'tools/call', {name: 'convert', arguments: svgArgs})).result;
  assert.equal(svgCall.structuredContent.outcome, 'converter');
  assert.equal(svgCall.structuredContent.to, 'svg');

  const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.wasm': 'application/wasm',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
  };

  let tracedLogoSvg = null;
  const missingUrls = [];
  const staticServer = await new Promise(ok => {
    const srv = createServer((req, res) => {
      const p = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
      if (p === '/converter-harness.html') {
        res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store'});
        res.end(pageHtml);
        return;
      }
      if (p === '/__door-svg-harness.mjs') {
        res.writeHead(200, {'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store'});
        res.end(harnessMjs);
        return;
      }
      if (p.startsWith('/__host-file/')) {
        const id = p.slice('/__host-file/'.length);
        const payload = id === 'file-kodak' ? {type: 'image/png', bytes: photoPng}
          : id === 'file-logo' ? {type: 'image/png', bytes: logoPng}
          : id === 'file-svg' && tracedLogoSvg ? {type: 'image/svg+xml', bytes: Buffer.from(tracedLogoSvg, 'utf8')}
          : null;
        if (!payload) {
          res.writeHead(404);
          res.end();
          return;
        }
        res.writeHead(200, {
          'Content-Type': payload.type,
          'Content-Length': String(payload.bytes.byteLength),
          'Cache-Control': 'no-store',
        });
        res.end(payload.bytes);
        return;
      }
      const full = resolve(REPO, '.' + p);
      if (!full.startsWith(REPO + '/') || !existsSync(full) || statSync(full).isDirectory()) {
        if (p !== '/favicon.ico') missingUrls.push(p);
        res.writeHead(404);
        res.end();
        return;
      }
      res.writeHead(200, {'Content-Type': MIME[extname(full)] || 'application/octet-stream', 'Cache-Control': 'no-store'});
      res.end(readFileSync(full));
    });
    const host = existsSync('/etc/chromium/policies/managed') || existsSync('/etc/opt/chrome/policies/managed') ? '127.0.0.2' : '127.0.0.1';
    srv.listen(0, host, () => ok({srv, host}));
  });
  const {srv: httpSrv, host: httpHost} = staticServer;
  const origin = `http://${httpHost}:${httpSrv.address().port}`;

  const profile = mkdtempSync(join(tmpdir(), 'door-svg-cdp-'));
  const browser = await launch(profile);
  let page = null;
  try {
    page = await openPage(browser);
    await page.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `(() => {
        const nativeFetch = window.fetch.bind(window);
        window.openai = {
          getFileDownloadUrl: async ({fileId}) => ({downloadUrl: "https://files.example/" + encodeURIComponent(fileId)}),
        };
        window.fetch = (input, init) => {
          const href = typeof input === "string" ? input : input?.url || "";
          if (href.startsWith("https://files.example/")) {
            const id = new URL(href).pathname.slice(1);
            return nativeFetch(${JSON.stringify(origin + '/__host-file/')} + id, init);
          }
          return nativeFetch(input, init);
        };
      })();`,
    });

    await page.goto(origin + '/converter-harness.html');
    await page.waitFor('globalThis.__doorSvgReady === true || !!globalThis.__doorSvgInitError', {
      timeout: 20000,
      label: 'converter harness ready',
    }).catch(err => {
      throw new Error(`${err.message} (404s=${JSON.stringify(missingUrls)}, exceptions=${JSON.stringify(page.exceptions)}, console=${JSON.stringify(page.console)})`);
    });

    const initErr = await page.evalFn(() => globalThis.__doorSvgInitError || null);
    assert.equal(initErr, null, `converter harness init error: ${initErr}`);

    const freshJxlCheck = await page.evalFn(() => globalThis.__freshJxlCheck);
    assert.deepEqual(freshJxlCheck, {
      earlyTitle: 'JPEG XL converter',
      liveTitle: 'JPEG XL converter',
      liveAriaLabel: 'JPEG XL converter',
      quickHidden: false,
      qualityHidden: false,
    });

    await page.evalFn((args, structured) => {
      globalThis.__doorSvgHarness.rememberChatLinks(args);
      return globalThis.__doorSvgHarness.openConverter(structured);
    }, svgArgs, svgCall.structuredContent);

    await page.waitFor('document.querySelector(".rapier-jxl-view") !== null', {timeout: 15000, label: 'converter view opened'});
    await page.waitFor(
      'document.querySelectorAll(".rapier-jxl-view__row-download:not([hidden])").length === 2',
      {timeout: 90000, label: 'both photo and logo traced to SVG'},
    ).catch(async err => {
      const state = await page.evalFn(() => document.querySelector('.rapier-jxl-view__list')?.textContent);
      throw new Error(`${err.message} (rows=${JSON.stringify(state)}, 404s=${JSON.stringify(missingUrls)}, exceptions=${JSON.stringify(page.exceptions)})`);
    });

    const uiState = await page.evalFn(() => {
      const view = document.querySelector('.rapier-jxl-view');
      return {
        title: view.querySelector('.rapier-jxl-view__title')?.textContent,
        ariaLabel: view.getAttribute('aria-label'),
        quickHidden: view.querySelector('.rapier-jxl-view__quick')?.hidden,
        tracePartLoads: globalThis.__doorSvgHarness.getTracePartLoads(),
        names: [...view.querySelectorAll('.rapier-jxl-view__row-name')].map(n => n.textContent),
        notes: [...view.querySelectorAll('.rapier-jxl-view__row-note')].map(n => n.textContent),
        lastReceipt: globalThis.__doorSvgHarness.receipts.at(-1),
      };
    });
    assert.equal(uiState.title, 'Trace to SVG');
    assert.equal(uiState.ariaLabel, 'Trace to SVG');
    assert.equal(uiState.quickHidden, true, 'JXL quality/effort controls hide in SVG trace mode');
    assert.equal(uiState.tracePartLoads, 1, 'rapier-trace part loaded once on first SVG trace');
    assert.deepEqual(uiState.names, ['kodim03.png', 'logo.png']);
    for (const note of uiState.notes) assert.match(note, /· SVG$/);
    assert.equal(uiState.lastReceipt?.stage, 'encoded');
    assert.equal(uiState.lastReceipt?.settings?.to, 'svg');

    await page.evalFn(() => {
      for (const btn of document.querySelectorAll('.rapier-jxl-view__row-download')) btn.click();
    });
    await page.waitFor('globalThis.__doorSvgHarness.downloads.length === 2', {timeout: 15000, label: 'two SVG downloads'});

    const svgDownloads = await page.evalFn(() => globalThis.__doorSvgHarness.downloads.slice(0, 2));
    const byUri = Object.fromEntries(svgDownloads.map(d => [d.uri.split('/').pop(), d]));
    for (const [name, expectedW, expectedH] of [['kodim03.svg', 768, 512], ['logo.svg', 300, 200]]) {
      const item = byUri[name];
      assert.ok(item, `missing downloaded ${name}`);
      assert.equal(item.mimeType, 'image/svg+xml');
      const svgBytes = Buffer.from(item.blob, 'base64');
      const svgText = svgBytes.toString('utf8');
      assert.match(svgText, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
      assert.match(svgText, /\bdata-rapier-traced="1"/);
      assert.match(svgText, /<(?:path|rect|circle|ellipse)\b/);
      const info = inspectSVG(new Uint8Array(svgBytes));
      assert.equal(info.width, expectedW);
      assert.equal(info.height, expectedH);
      if (name === 'logo.svg') tracedLogoSvg = svgText;
    }

    const jxlArgs = {
      files: [{file_id: 'file-svg', download_url: 'https://files.example/file-svg', mime_type: 'image/svg+xml', file_name: 'logo.svg'}],
      quality: 'lossless',
      effort: 3,
    };
    const jxlCall = (await appsRpc(env, 'tools/call', {name: 'convert', arguments: jxlArgs})).result;
    await page.evalFn((args, structured) => {
      globalThis.__doorSvgHarness.rememberChatLinks(args);
      return globalThis.__doorSvgHarness.openConverter(structured);
    }, jxlArgs, jxlCall.structuredContent);

    await page.waitFor(
      `(() => {
        const rows = [...document.querySelectorAll(".rapier-jxl-view__row")];
        const svgRow = rows.find(r => r.querySelector(".rapier-jxl-view__row-name")?.textContent === "logo.svg");
        return !!svgRow && !svgRow.querySelector(".rapier-jxl-view__row-download")?.hidden;
      })()`,
      {timeout: 60000, label: 'SVG input converted to JPEG XL'},
    ).catch(async err => {
      const state = await page.evalFn(() => document.querySelector('.rapier-jxl-view__list')?.textContent);
      throw new Error(`${err.message} (rows=${JSON.stringify(state)}, exceptions=${JSON.stringify(page.exceptions)})`);
    });

    const jxlUi = await page.evalFn(() => ({
      title: document.querySelector('.rapier-jxl-view__title')?.textContent,
      quickHidden: document.querySelector('.rapier-jxl-view__quick')?.hidden,
      lastReceipt: globalThis.__doorSvgHarness.receipts.at(-1),
    }));
    assert.equal(jxlUi.title, 'JPEG XL converter');
    assert.equal(jxlUi.quickHidden, false);
    assert.equal(jxlUi.lastReceipt?.settings?.to, undefined);

    await page.evalFn(() => {
      const rows = [...document.querySelectorAll('.rapier-jxl-view__row')];
      rows.find(r => r.querySelector('.rapier-jxl-view__row-name')?.textContent === 'logo.svg')
        .querySelector('.rapier-jxl-view__row-download').click();
    });
    await page.waitFor('globalThis.__doorSvgHarness.downloads.length === 3', {timeout: 15000, label: 'JXL download'});

    const jxlSaved = await page.evalFn(() => globalThis.__doorSvgHarness.downloads[2]);
    assert.equal(jxlSaved.mimeType, 'image/jxl');
    assert.match(jxlSaved.uri, /\/logo(?:-2)?\.jxl$/);

    const decode = await decoder();
    const jxlBytes = new Uint8Array(Buffer.from(jxlSaved.blob, 'base64'));
    assert.ok(
      (jxlBytes[0] === 0xff && jxlBytes[1] === 0x0a) || Buffer.from(jxlBytes.subarray(4, 8)).toString('latin1') === 'JXL ',
      'valid JPEG XL signature',
    );
    const decoded = decode(jxlBytes);
    assert.equal(decoded.width, 300);
    assert.equal(decoded.height, 200);
    let nonWhite = 0;
    for (let i = 0; i < decoded.width * decoded.height; i++) {
      const o = i * decoded.channels;
      if (decoded.data[o] < 245 || decoded.data[o + 1] < 245 || decoded.data[o + 2] < 245) nonWhite++;
    }
    assert.ok(nonWhite > 500, `expected rendered logo pixels in JPEG XL output, got nonWhite=${nonWhite}`);
    assert.deepEqual(page.exceptions, []);
  } finally {
    try { page?.ws?.close(); } catch (_) {}
    try { await browser.send('Browser.close'); } catch (_) {}
    if (browser.proc.exitCode === null) {
      browser.proc.kill('SIGKILL');
      await new Promise(r => browser.proc.once('exit', r));
    }
    httpSrv.closeAllConnections?.();
    await new Promise(r => httpSrv.close(r));
    await new Promise(r => setTimeout(r, 150));
    try { rmSync(profile, {recursive: true, force: true, maxRetries: 10, retryDelay: 100}); } catch (_) {}
  }
});

const JOB_FILES = {
  photo: {name: 'kodim03.png', type: 'image/png', path: 'images/jxl/photos/kodak/kodim03.png'},
  icon: {name: 'icon-512.png', type: 'image/png', path: 'icon-512.png'},
  screenshot: {name: 'screenshot-mdn.png', type: 'image/png', path: 'images/jxl/v7/jobs/pictures/screenshot-mdn.png'},
  gif: {name: 'two-frames.gif', type: 'image/gif', path: 'images/jxl/v7/fixtures/two-frames.gif'},
  video: {name: 'train.mp4', type: 'video/mp4', path: 'images/jxl/v7/examples/desktop/fixtures/train.mp4'},
  jxl: {name: 'small-libjxl.jxl', type: 'image/jxl', path: 'images/jxl/v7/fixtures/small-libjxl.jxl'},
};
const DELIVERED = [
  ['photo', 'svg'], ['icon', 'svg'], ['screenshot', 'svg'],
  ['photo', 'jxl'], ['icon', 'jxl'], ['screenshot', 'jxl'], ['photo', 'jxl', {effort: 9, max_bytes: 100000}], ['photo', 'jxl', {effort: 10}],
];
async function runJobs(JOBS) {
  const {pageHtml, harnessMjs} = buildLiveConverterAssets();
  const env = stubRuntime({FILE_DOWNLOAD_ORIGINS: 'https://files.example'});
  const MIME = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png'};
  const missingUrls = [];
  const srv = await new Promise(ok => {
    const s = createServer((req, res) => {
      const p = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
      const send = (status, type, body) => { res.writeHead(status, {'Content-Type': type, 'Cache-Control': 'no-store'}); res.end(body); };
      if (p === '/converter-harness.html') return send(200, 'text/html; charset=utf-8', pageHtml);
      if (p === '/__door-svg-harness.mjs') return send(200, 'text/javascript; charset=utf-8', harnessMjs);
      if (p.startsWith('/__host-file/')) {
        const file = JOB_FILES[p.slice('/__host-file/'.length)];
        return file ? send(200, file.type, readFileSync(join(REPO, file.path))) : send(404, 'text/plain', '');
      }
      const full = resolve(REPO, '.' + p);
      if (!full.startsWith(REPO + '/') || !existsSync(full) || statSync(full).isDirectory()) { if (p !== '/favicon.ico') missingUrls.push(p); return send(404, 'text/plain', ''); }
      send(200, MIME[extname(full)] || 'application/octet-stream', readFileSync(full));
    });
    const host = existsSync('/etc/chromium/policies/managed') || existsSync('/etc/opt/chrome/policies/managed') ? '127.0.0.2' : '127.0.0.1';
    s.listen(0, host, () => ok({s, host}));
  });
  const origin = `http://${srv.host}:${srv.s.address().port}`;
  const profile = mkdtempSync(join(tmpdir(), 'door-jobs-cdp-'));
  const browser = await launch(profile);
  const decode = await decoder();
  const results = [], failures = [];
  try {
    for (const [kind, to, options = {}] of JOBS) {
      const file = JOB_FILES[kind];
      const page = await openPage(browser);
      try {
        await page.send('Page.addScriptToEvaluateOnNewDocument', {source: `(() => {
          const nativeFetch = window.fetch.bind(window);
          window.openai = {getFileDownloadUrl: async ({fileId}) => ({downloadUrl: "https://files.example/" + encodeURIComponent(fileId)})};
          window.fetch = (input, init) => {
            const href = typeof input === "string" ? input : input?.url || "";
            if (href.startsWith("https://files.example/")) return nativeFetch(${JSON.stringify(origin + '/__host-file/')} + new URL(href).pathname.slice(1), init);
            return nativeFetch(input, init);
          };
        })();`});
        await page.goto(origin + '/converter-harness.html');
        await page.waitFor('globalThis.__doorSvgReady === true || !!globalThis.__doorSvgInitError', {timeout: 20000, label: 'converter harness ready'});
        assert.equal(await page.evalFn(() => globalThis.__doorSvgInitError || null), null);
        const args = {files: [{file_id: kind, download_url: 'https://files.example/' + kind, mime_type: file.type, file_name: file.name}], ...(to === 'svg' ? {to: 'svg'} : {}), ...options};
        const call = (await appsRpc(env, 'tools/call', {name: 'convert', arguments: args})).result;
        assert.equal(call.isError, undefined, `${kind} to ${to}: the Door refused it: ${JSON.stringify(call)}`);
        assert.equal(call.structuredContent.outcome, 'converter', `${kind} to ${to}`);
        await page.evalFn((a, s) => { globalThis.__doorSvgHarness.rememberChatLinks(a); return globalThis.__doorSvgHarness.openConverter(s); }, args, call.structuredContent);
        await page.waitFor('document.querySelector(".rapier-jxl-view") !== null', {timeout: 15000, label: 'converter view opened'});
        await page.waitFor('document.querySelectorAll(".rapier-jxl-view__row-download:not([hidden])").length === 1 || /cannot be read|could not|failed/i.test(document.querySelector(".rapier-jxl-view__list")?.textContent || "")', {timeout: 180000, label: `${kind} to ${to}`}).catch(async err => {
          const state = await page.evalFn(() => document.querySelector('.rapier-jxl-view__list')?.textContent);
          throw new Error(`${kind} to ${to}: ${err.message} (rows=${JSON.stringify(state)}, 404s=${JSON.stringify(missingUrls)}, exceptions=${JSON.stringify(page.exceptions)})`);
        });
        const rowText = await page.evalFn(() => document.querySelector('.rapier-jxl-view__list')?.textContent || '');
        assert.ok(await page.evalFn(() => !!document.querySelector('.rapier-jxl-view__row-download:not([hidden])')), `${kind} to ${to}: the converter says: ${rowText}`);
        await page.evalFn(() => document.querySelector('.rapier-jxl-view__row-download').click());
        await page.waitFor('globalThis.__doorSvgHarness.downloads.length === 1', {timeout: 30000, label: `${kind} to ${to} download`});
        const saved = await page.evalFn(() => globalThis.__doorSvgHarness.downloads[0]);
        const bytes = Buffer.from(saved.blob, 'base64');
        if (to === 'svg') {
          assert.equal(saved.mimeType, 'image/svg+xml', `${kind} to svg`);
          assert.match(bytes.toString('utf8'), /<(?:path|rect|circle|ellipse)\b/, `${kind} to svg draws shapes`);
          assert.ok(inspectSVG(new Uint8Array(bytes)).width > 0, `${kind} to svg has a size`);
        } else if (to === 'back') {
          assert.match(saved.mimeType, /^image\/(?:png|jpeg)$/, `${kind}: a JPEG XL file comes back as a PNG or JPEG`);
        } else {
          assert.equal(saved.mimeType, 'image/jxl', `${kind} to jxl`);
          const u8 = new Uint8Array(bytes);
          assert.ok((u8[0] === 0xff && u8[1] === 0x0a) || Buffer.from(u8.subarray(4, 8)).toString('latin1') === 'JXL ', `${kind} to jxl is a JPEG XL file`);
          if (kind !== 'video' && kind !== 'gif') assert.ok(decode(u8).width > 0, `${kind} to jxl decodes`);
        }
        results.push(`${kind} to ${to} ${JSON.stringify(options)}: ${saved.uri.split('/').pop()} ${bytes.length} B`);
        assert.deepEqual(page.exceptions, [], `${kind} to ${to}`);
      } catch (error) { failures.push(`${kind} to ${to} ${JSON.stringify(options)}: ${error.message}`); console.log('FAULT', failures.at(-1).slice(0, 400)); } finally { try { page.ws?.close(); } catch (_) {} }
    }
    console.log(results.join('\n'));
    assert.deepEqual(failures, [], 'jobs the Door names that the converter view does not deliver');
  } finally {
    try { await browser.send('Browser.close'); } catch (_) {}
    if (browser.proc.exitCode === null) { browser.proc.kill('SIGKILL'); await new Promise(r => browser.proc.once('exit', r)); }
    srv.s.closeAllConnections?.();
    await new Promise(r => srv.s.close(r));
    try { rmSync(profile, {recursive: true, force: true, maxRetries: 10, retryDelay: 100}); } catch (_) {}
  }
}
test('browser: hosted Door convert delivers a photo, an icon and a screenshot to SVG and to JPEG XL, with a size limit and at effort 10', {timeout: 900000}, () => runJobs(DELIVERED));

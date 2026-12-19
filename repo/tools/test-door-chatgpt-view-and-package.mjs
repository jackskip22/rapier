// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import Module from 'node:module';
import {cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {UI_RESOURCE, mcpDescriptors, publishedSchema} from '../agent/catalog.mjs';
import {openaiToolMeta, openaiResourceMeta} from '../agent/openai-host.mjs';
import {convertOnDoor} from '../mcp/convert-door.mjs';
import {VERSION} from '../version.mjs';
import {SKILLS, stageSkills} from './plugin-package.mjs';
import {LISTING_WORDS, OPENAI_PACKAGE_ENDPOINT, STARTERS, refuseListingClaims, stageOpenAiPackage} from './stage-openai-package.mjs';
import {stubRuntime, appsRpc, toolValue} from './witnesses/_hosted-lib.mjs';

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  try {
    return originalLoad.call(this, request, parent, isMain);
  } catch (error) {
    if (request === 'yaml' && error?.code === 'MODULE_NOT_FOUND') {
      return {
        parseDocument(source) {
          const fields = {};
          const errors = [];
          for (const rawLine of String(source).split(/\r?\n/)) {
            const line = rawLine.trim();
            if (!line) continue;
            const sep = line.indexOf(':');
            if (sep <= 0) {
              errors.push(new Error('invalid line'));
              continue;
            }
            const key = line.slice(0, sep).trim();
            let val = line.slice(sep + 1).trim();
            if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
              try {
                val = val.startsWith('"') ? JSON.parse(val) : val.slice(1, -1);
              } catch {
                val = val.slice(1, -1);
              }
            }
            fields[key] = val;
          }
          return {errors, warnings: [], toJS: () => fields};
        },
      };
    }
    throw error;
  }
};

const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

class MiniNode {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.attrs = new Map();
    this.className = '';
    this.id = '';
    this.hidden = false;
    this.title = '';
    this.listeners = new Map();
    const self = this;
    this.style = {
      props: new Map(),
      setProperty(k, v) { self.style.props.set(k, String(v)); },
      getPropertyValue(k) { return self.style.props.get(k) || ''; },
    };
    this.classList = {
      has(cls) { return self.className.split(/\s+/).filter(Boolean).includes(cls); },
      add(cls) { if (!this.has(cls)) self.className = (self.className + ' ' + cls).trim(); },
      remove(cls) { self.className = self.className.split(/\s+/).filter(c => c && c !== cls).join(' '); },
      toggle(cls, force) {
        const on = force === undefined ? !this.has(cls) : Boolean(force);
        if (on) this.add(cls); else this.remove(cls);
        return on;
      },
    };
  }
  setAttribute(k, v) {
    const s = String(v);
    this.attrs.set(k, s);
    if (k === 'id') this.id = s;
    if (k === 'class') this.className = s;
  }
  getAttribute(k) {
    if (k === 'id' && this.id) return this.id;
    if (k === 'class' && this.className) return this.className;
    return this.attrs.get(k) ?? null;
  }
  append(...items) {
    for (const item of items) if (item && typeof item === 'object') this.children.push(item);
  }
  appendChild(item) { this.append(item); return item; }
  addEventListener(type, fn) { this.listeners.set(type, fn); }
  click() { return this.listeners.get('click')?.(); }
  matchesSingle(sel) {
    const s = sel.trim();
    if (s.startsWith('#')) return this.id === s.slice(1);
    if (s.startsWith('.')) return this.classList.has(s.slice(1));
    return this.tagName === s.toUpperCase();
  }
  querySelectorAll(selector) {
    if (selector === '#rapier-draw-surface .rapier-draw-head-end') {
      const surface = this.querySelector('#rapier-draw-surface');
      return surface ? surface.querySelectorAll('.rapier-draw-head-end') : [];
    }
    if (selector === '.rapier-jxl-view__panel > *') {
      return this.querySelectorAll('.rapier-jxl-view__panel').flatMap(p => p.children);
    }
    const out = [];
    const walk = node => {
      for (const child of node.children || []) {
        if (child.matchesSingle?.(selector)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }
}

test('ChatGPT and Claude views always mount fullscreen in the right-most top-bar slot across editor, converter and Draw', () => {
  const appsSource = readFileSync(join(REPO_ROOT, 'agent/apps.js'), 'utf8');
  const mountStart = appsSource.indexOf("    document.getElementById('top-actions')?.append(modeButton());");
  const mountEnd = appsSource.indexOf('    let swipe = null;', mountStart);
  const modeStart = appsSource.indexOf('  function modeButton()');
  const modeEnd = appsSource.indexOf('  function lock()', modeStart);
  const layoutStart = appsSource.indexOf('  function updateFrameLayout()');
  const layoutEnd = appsSource.indexOf('\n  function ', layoutStart + 30);
  const heightStart = appsSource.indexOf('  function contentHeight()');
  const heightEnd = appsSource.indexOf('\n  function ', appsSource.indexOf('  function toolViewHeight()') + 30);
  assert.ok(mountStart > 0 && mountEnd > mountStart && modeStart > 0 && layoutStart > 0 && heightStart > 0);

  const root = new MiniNode('html');
  const body = new MiniNode('body');
  root.append(body);

  const topActions = new MiniNode('div');
  topActions.id = 'top-actions';
  const findBtn = new MiniNode('button'); findBtn.id = 'btn-find';
  const kebabBtn = new MiniNode('button'); kebabBtn.id = 'btn-overflow';
  topActions.append(findBtn, kebabBtn);

  const jxlView = new MiniNode('div'); jxlView.className = 'rapier-jxl-view';
  const jxlBar = new MiniNode('div'); jxlBar.className = 'rapier-jxl-view__bar';
  const jxlClose = new MiniNode('button'); jxlClose.className = 'navigator-close';
  jxlBar.append(jxlClose);
  jxlView.append(jxlBar);

  const drawSurface = new MiniNode('div'); drawSurface.id = 'rapier-draw-surface';
  const drawHeadEnd = new MiniNode('div'); drawHeadEnd.className = 'rapier-draw-head-end';
  const drawDone = new MiniNode('button'); drawDone.className = 'rapier-draw-done';
  drawHeadEnd.append(drawDone);
  drawSurface.append(drawHeadEnd);

  body.append(topActions, jxlView, drawSurface);

  const context = {displayMode: 'inline', availableDisplayModes: ['inline', 'fullscreen']};
  const modeRequests = [];
  const modeButtons = [];
  const document = {
    documentElement: root,
    body,
    getElementById: id => root.querySelector('#' + id),
    querySelector: sel => root.querySelector(sel),
    querySelectorAll: sel => root.querySelectorAll(sel),
    createElementNS: (_ns, tag) => new MiniNode(tag),
  };
  const button = (_text, onClick, cls) => {
    const b = new MiniNode('button');
    b.className = cls;
    b.addEventListener('click', onClick);
    return b;
  };
  const requestDisplayMode = mode => {
    modeRequests.push(mode);
    context.displayMode = mode;
    for (const b of modeButtons) harness.paintModeButton(b);
    harness.updateFrameLayout();
  };
  class FakeObserver { observe() {} disconnect() {} }

  const snippet = [
    appsSource.slice(modeStart, modeEnd),
    appsSource.slice(layoutStart, layoutEnd),
    appsSource.slice(heightStart, heightEnd),
    'function mount() {',
    appsSource.slice(mountStart, mountEnd),
    '}',
    'return {mount, paintModeButton, updateFrameLayout};',
  ].join('\n');

  const harness = new Function(
    'document', 'window', 'context', 'button', 'requestDisplayMode', 'modeButtons',
    'ResizeObserver', 'MutationObserver', 'notifySize', 'getComputedStyle', 'pairedId', 'initialized',
    snippet,
  )(document, {openai: {}}, context, button, requestDisplayMode, modeButtons, FakeObserver, FakeObserver, () => {}, () => ({paddingBottom: '0'}), null, false);

  harness.mount();

  assert.equal(modeButtons.length, 3);
  assert.equal(topActions.children.at(-1), modeButtons[0]);
  assert.equal(topActions.children.at(-2), kebabBtn);
  assert.equal(jxlBar.children.at(-1), modeButtons[1]);
  assert.equal(jxlBar.children[0], jxlClose);
  assert.equal(drawHeadEnd.children.at(-1), modeButtons[2]);
  assert.equal(drawHeadEnd.children[0], drawDone);

  for (const btn of modeButtons) {
    assert.equal(btn.hidden, false);
    assert.equal(btn.getAttribute('aria-label'), 'Expand editor');
  }
  assert.equal(root.classList.has('rapier-app-inline'), true);

  modeButtons[0].click();
  assert.deepEqual(modeRequests, ['fullscreen']);
  assert.equal(root.classList.has('rapier-app-inline'), false);
  assert.equal(modeButtons[0].getAttribute('aria-label'), 'Exit fullscreen');

  modeButtons[1].click();
  assert.deepEqual(modeRequests, ['fullscreen', 'inline']);
  assert.equal(root.classList.has('rapier-app-inline'), true);
});

test('converter layout is compact inline in ChatGPT and full in fullscreen with picked files under the pick box', () => {
  const jxlViewJs = readFileSync(join(REPO_ROOT, 'jxl/view.js'), 'utf8');
  const jxlCss = readFileSync(join(REPO_ROOT, 'editor/styles/rapier-jxl.css'), 'utf8');
  const firstScreen = readFileSync(join(REPO_ROOT, 'editor/first-screen.json'), 'utf8');

  assert.match(jxlViewJs, /fold\.append\(pick,\s*files,\s*quick,\s*quality,\s*effort,\s*advanced\.node\)/);
  assert.match(jxlViewJs, /qualityDrop\s*=\s*switchOf\('Quality',\s*'rapier-jxl-view__drop'\)/);
  assert.match(jxlViewJs, /effortDrop\s*=\s*switchOf\('Effort',\s*'rapier-jxl-view__drop'\)/);
  assert.match(jxlViewJs, /quality\.classList\.add\('rapier-jxl-view__full'\);\s*effort\.classList\.add\('rapier-jxl-view__full'\)/);

  for (const sheet of [jxlCss, firstScreen]) {
    assert.match(sheet, /\.rapier-jxl-view__quick\{display:none/);
    assert.match(sheet, /html\.rapier-app-inline \.rapier-jxl-view__quick\{display:block\}/);
    assert.match(sheet, /html\.rapier-app-inline \.rapier-jxl-view__full\{display:none\}/);
    assert.match(sheet, /html\.rapier-app-inline \.rapier-jxl-view__pick\{min-height:56px\}/);
    assert.match(sheet, /html\.rapier-app-inline \.rapier-jxl-view__pick-picture\{display:none\}/);
    assert.match(sheet, /html\.rapier-app-inline \.rapier-jxl-view__fold>\.rapier-jxl-view__files\{order:1\}/);
    assert.match(sheet, /html:not\(\.rapier-app-inline\) \.rapier-jxl-view__pick\[data-filled\]\{height:300px;min-height:300px/);
  }
});

test('ChatGPT converter accepts pictures automatically by file_id and manually via empty picker, and open sets invoking/invoked status', async () => {
  const openMeta = openaiToolMeta({name: 'open', editor: false, uiResource: UI_RESOURCE});
  assert.equal(openMeta.tail['openai/toolInvocation/invoking'], 'Opening Rapier');
  assert.equal(openMeta.tail['openai/toolInvocation/invoked'], 'Document opened');
  assert.ok(Array.isArray(openMeta.tail['openai/ui']?.entrypoints));

  const editorToolMeta = openaiToolMeta({name: 'open', editor: true, uiResource: UI_RESOURCE});
  assert.equal(editorToolMeta.lead['openai/widgetAccessible'], true);

  const resourceMeta = openaiResourceMeta({domain: 'https://mcp.rapier.website', connectDomains: [], resourceDomains: []});
  assert.deepEqual(resourceMeta['openai/ui'].availableDisplayModes, ['inline', 'fullscreen']);

  const convertMeta = openaiToolMeta({name: 'convert', editor: false, uiResource: UI_RESOURCE});
  assert.deepEqual(convertMeta.tail['openai/fileParams'], ['files']);
  assert.equal(convertMeta.tail['openai/toolInvocation/invoking'], 'Opening converter');
  assert.equal(convertMeta.tail['openai/toolInvocation/invoked'], 'Converter ready');

  const descriptors = mcpDescriptors({uiResource: UI_RESOURCE});
  assert.equal(descriptors.find(t => t.name === 'open')._meta.ui.resourceUri, UI_RESOURCE);
  assert.equal(descriptors.find(t => t.name === 'convert')._meta.ui.resourceUri, UI_RESOURCE);

  const autoHandoff = convertOnDoor({
    files: [{file_id: 'file-auto-1', file_name: 'holiday.png', mime_type: 'image/png'}],
    quality: 'lossless',
    effort: 7,
  }, 0, 'openai');
  assert.equal(autoHandoff.reply.outcome, 'converter');
  assert.equal(autoHandoff.reply.pictures, 1);
  assert.deepEqual(autoHandoff.reply.files, [{name: 'holiday.png', file_id: 'file-auto-1', mime_type: 'image/png'}]);

  const manualHandoff = convertOnDoor({}, 0, 'openai');
  assert.equal(manualHandoff.reply.outcome, 'converter');
  assert.equal(manualHandoff.reply.pictures, 0);
  assert.match(manualHandoff.reply.message, /person chooses pictures there/);

  const jxlViewJs = readFileSync(join(REPO_ROOT, 'jxl/view.js'), 'utf8');
  assert.match(jxlViewJs, /input\.type\s*=\s*'file';\s*input\.accept\s*=\s*'image\/\*,video\/\*,.*';\s*input\.multiple\s*=\s*true;/);

  const appsSource = readFileSync(join(REPO_ROOT, 'agent/apps.js'), 'utf8');
  const convStart = appsSource.indexOf('  const CHAT_PICTURE_BYTES = ');
  const convEnd = appsSource.indexOf('\n  function retireStrandedDraft', convStart);
  assert.ok(convStart > 0 && convEnd > convStart);

  const addedFiles = [];
  const configured = [];
  const widgetUpdates = [];
  const fakeJxlPart = {
    state: {open: false, revision: 1, settings: {to: 'jxl', quality: 'high', effort: 7}},
    open() { this.state.open = true; },
    changed() {},
    settled() {},
    configure(opts) { configured.push(opts); Object.assign(this.state.settings, opts); },
    add(files) { addedFiles.push(...files); },
    has() { return false; },
    say() {},
  };
  const downloadedIds = [];
  const hostDownload = async id => {
    downloadedIds.push(id);
    return [new Uint8Array([137, 80, 78, 71])];
  };
  const openConverter = new Function(
    'window', 'object', 'initialized', 'modelAvailable', 'pairedId', 'closed',
    'request', '_rapierPartAvailable', '_rapierPartReady', '_rapierJxlPart', 'hostDownload',
    appsSource.slice(convStart, convEnd) + '\nreturn openConverter;',
  )(
    {
      openai: {
        toolInput: {files: [{file_id: 'file-auto-1', download_url: 'https://files.example/pic.png'}]},
        widgetState: {},
        setWidgetState: async s => { widgetUpdates.push(s); },
      },
    },
    v => v !== null && typeof v === 'object',
    true, false, null, false,
    async () => ({}),
    part => part === 'jxl',
    async () => true,
    fakeJxlPart,
    hostDownload,
  );

  await openConverter(autoHandoff.reply);
  assert.deepEqual(downloadedIds, ['file-auto-1']);
  assert.equal(addedFiles.length, 1);
  assert.equal(addedFiles[0].name, 'holiday.png');
  assert.equal(addedFiles[0].type, 'image/png');
  assert.equal(configured[0].quality, 'lossless');
  assert.ok(widgetUpdates.length >= 1);

  const env = stubRuntime();
  const openedWithNulls = toolValue((await appsRpc(env, 'tools/call', {
    name: 'open',
    arguments: {text: '# ChatGPT Doc\n', filename: 'chat.md', document: null, url: null, note: null, title: null},
  })).result);
  assert.equal(openedWithNulls.outcome, 'created');
  const convertedWithNulls = toolValue((await appsRpc(env, 'tools/call', {
    name: 'convert',
    arguments: {files: null, to: null, quality: 'high', effort: null, trace: null},
  })).result);
  assert.equal(convertedWithNulls.outcome, 'converter');
  assert.equal(convertedWithNulls.pictures, 0);
});

test('ChatGPT listing words version 11 omit refused 20-year and comparative claims, carry skill helpers, and stageOpenAiPackage compares against approved', () => {
  const allListingText = JSON.stringify(LISTING_WORDS);
  assert.doesNotMatch(allListingText, /in 20 years/i);
  assert.equal(STARTERS.length, 3);
  for (const starter of STARTERS) assert.ok(starter.length <= 128);

  refuseListingClaims({
    description: LISTING_WORDS.description,
    extensions: {'com.openai': {interface: {...LISTING_WORDS, defaultPrompt: [...STARTERS]}, publication: {release_notes: 'Rapier 1.3.9'}}},
  });
  for (const bad of [
    'Open your files, now or in 20 years.',
    'Produces smaller files than other encoders.',
    'Faster than other Markdown editors.',
    'Unlike Notion, Rapier works offline.',
  ]) {
    assert.throws(() => refuseListingClaims({description: bad}), /OpenAI refuses/);
  }

  const work = mkdtempSync(join(tmpdir(), 'chatgpt-pkg-'));
  try {
    const sourceSnap = join(work, 'source');
    const approvedDir = join(work, 'approved');
    const stagedOut = join(work, 'out-package');
    const version = '1.3.10';

    stageSkills(REPO_ROOT, sourceSnap, OPENAI_PACKAGE_ENDPOINT, VERSION, {
      packageVersion: version,
      helpers: 'carried',
    });
    cpSync(join(REPO_ROOT, 'LICENSE'), join(sourceSnap, 'LICENSE'));
    writeFileSync(join(sourceSnap, 'PRIVACY.md'), '# Privacy\n\nRapier runs without ads or tracking.\n');
    writeFileSync(join(sourceSnap, 'plugin.json'), JSON.stringify({
      $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
      name: 'rapier',
      version,
      description: LISTING_WORDS.description,
      homepage: 'https://rapier.website',
      repository: 'https://github.com/jackskip22/rapier-plugins',
      license: 'AGPL-3.0-only',
      author: {name: 'Rapier'},
      keywords: ['markdown'],
    }, null, 2) + '\n');
    writeFileSync(join(sourceSnap, 'mcp.json'), JSON.stringify({
      $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
      mcpServers: {rapier: {type: 'streamable-http', url: OPENAI_PACKAGE_ENDPOINT}},
    }, null, 2) + '\n');
    writeFileSync(join(sourceSnap, 'mcp_config.json'), JSON.stringify({
      mcpServers: {rapier: {serverUrl: OPENAI_PACKAGE_ENDPOINT}},
    }, null, 2) + '\n');

    for (const helper of ['rapier-html/cli.mjs', 'rapier-html/page.mjs', 'embed-rapier/cli.mjs', 'embed-rapier/embed.mjs']) {
      assert.equal(existsSync(join(sourceSnap, 'skills', helper)), true, `missing carried helper ${helper}`);
    }
    for (const skill of SKILLS) {
      const skillText = readFileSync(join(sourceSnap, 'skills', skill, 'SKILL.md'), 'utf8');
      assert.doesNotMatch(skillText, /in 20 years/i);
    }
    assert.doesNotMatch(readFileSync(join(sourceSnap, 'skills/embed-rapier/SKILL.md'), 'utf8'), /\bnpx\b/);

    mkdirSync(join(approvedDir, 'assets'), {recursive: true});
    const pngBytes = readFileSync(join(REPO_ROOT, 'icon-512.png'));
    writeFileSync(join(approvedDir, 'assets/composer.png'), pngBytes);
    writeFileSync(join(approvedDir, 'assets/logo.png'), pngBytes);
    writeFileSync(join(approvedDir, 'mcp.json'), JSON.stringify({
      mcpServers: {rapier: {type: 'streamable-http', url: OPENAI_PACKAGE_ENDPOINT}},
    }, null, 2) + '\n');
    writeFileSync(join(approvedDir, 'plugin.json'), JSON.stringify({
      $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
      name: 'rapier',
      version: '1.3.9',
      description: LISTING_WORDS.description,
      homepage: 'https://rapier.website',
      repository: 'https://github.com/jackskip22/rapier-plugins',
      license: 'AGPL-3.0-only',
      author: {name: 'Rapier'},
      keywords: ['markdown'],
      extensions: {
        'com.openai': {
          interface: {
            displayName: 'Rapier - Markdown Editor & Art',
            developerName: 'Rapier',
            shortDescription: LISTING_WORDS.shortDescription,
            longDescription: LISTING_WORDS.longDescription,
            defaultPrompt: [...STARTERS],
            composerIcon: './assets/composer.png',
            logo: './assets/logo.png',
            websiteURL: 'https://rapier.website',
            supportURL: 'https://rapier.website/feedback',
            privacyPolicyURL: 'https://rapier.website/privacy',
            termsOfServiceURL: 'https://rapier.website/privacy',
          },
          publication: {release_notes: 'Rapier 1.3.9'},
          review: {notes: 'Approved baseline'},
        },
      },
    }, null, 2) + '\n');

    const canonicalTools = mcpDescriptors({uiResource: UI_RESOURCE}).map(tool => ({
      ...tool,
      inputSchema: publishedSchema(tool.inputSchema),
    }));
    const contract = {
      endpoint: OPENAI_PACKAGE_ENDPOINT,
      sourceCommit: 'f6f876fd77690000000000000000000000000000',
      tools: canonicalTools,
    };
    const reviewCases = {
      positive: [
        {description: 'Open markdown', prompt: 'Open a plan in Rapier', tools_triggered: 'open', expected_behavior: 'Opens inline'},
        {description: 'Edit markdown', prompt: 'Edit the plan', tools_triggered: 'read, edit', expected_behavior: 'Applies marked edit'},
        {description: 'Convert JXL', prompt: 'Convert photo to JXL', tools_triggered: 'convert', expected_behavior: 'Opens inline converter'},
        {description: 'Trace SVG', prompt: 'Trace logo to SVG', tools_triggered: 'convert', expected_behavior: 'Traces on device'},
        {description: 'Report failure', prompt: 'Report export bug', tools_triggered: 'feedback', expected_behavior: 'Sends one line'},
      ],
      negative: [
        {description: 'Weather', prompt: 'Forecast for tomorrow'},
        {description: 'Audio', prompt: 'Convert WAV to MP3'},
        {description: 'Email', prompt: 'Send an email'},
      ],
    };

    const receipt = stageOpenAiPackage({
      source: sourceSnap,
      approved: approvedDir,
      out: stagedOut,
      version,
      endpoint: OPENAI_PACKAGE_ENDPOINT,
      contract,
      reviewCases,
    });
    assert.equal(receipt.tools, 8);
    const outManifest = JSON.parse(readFileSync(join(stagedOut, 'plugin.json'), 'utf8'));
    assert.equal(outManifest.description, LISTING_WORDS.description);
    assert.doesNotMatch(JSON.stringify(outManifest), /in 20 years/i);

    const wrongApproved = join(work, 'wrong-approved');
    cpSync(approvedDir, wrongApproved, {recursive: true});
    writeFileSync(join(wrongApproved, 'mcp.json'), JSON.stringify({
      mcpServers: {rapier: {type: 'streamable-http', url: 'https://wrong.example/mcp'}},
    }, null, 2) + '\n');
    assert.throws(() => stageOpenAiPackage({
      source: sourceSnap,
      approved: wrongApproved,
      out: join(work, 'out-bad'),
      version,
      endpoint: OPENAI_PACKAGE_ENDPOINT,
      contract,
      reviewCases,
    }), /Approved Rapier identity is required/);

    assert.throws(() => stageOpenAiPackage({
      source: sourceSnap,
      approved: approvedDir,
      out: join(work, 'out-no-feedback'),
      version,
      endpoint: OPENAI_PACKAGE_ENDPOINT,
      contract: {...contract, tools: canonicalTools.filter(tool => tool.name !== 'feedback')},
      reviewCases,
    }), /shared eight tools/);
  } finally {
    rmSync(work, {recursive: true, force: true});
  }
});

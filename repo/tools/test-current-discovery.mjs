// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {VERSION} from '../version.mjs';
import {MCP_DOOR, CURRENT_DOOR, mcpServer, aiCatalog, mcpWellKnown, agentsGuide, REGISTRY_NAME, RETIRED_REGISTRY_NAME} from './discovery.mjs';
import {currentPluginTarget} from './plugin-package.mjs';
import {SITE_FILES, stageSiteFiles, stageDocumentation} from './stage-site.mjs';
import {currentDiscoveryText, OPENAI_PACKAGE_DOOR} from './current-discovery-text.mjs';
import {PUBLIC_DOC_FILES, publicReference} from './public-documents.mjs';

const repo = fileURLToPath(new URL('..', import.meta.url));
const endpoint = 'https://mcp.rapier.website/door/mcp';
const packageVersion = VERSION.replace(/\d+$/, patch => String(Number(patch) + 1));
const current = currentPluginTarget(repo, {endpoint, packageVersion});
const card = catalog => catalog.entries[0].data;

test('registry and catalog share the selected endpoint and distinct connector version; defaults stay canonical', () => {
  const original = mcpServer(), selected = mcpServer(current);
  assert.equal(original.remotes[0].url, MCP_DOOR);
  assert.equal(original.version, VERSION);
  assert.deepEqual(selected, {...original, version: packageVersion, remotes: [{type: 'streamable-http', url: endpoint}]});
  assert.deepEqual(card(aiCatalog(current)), {...selected, $schema: card(aiCatalog()).$schema});
  assert.deepEqual(card(aiCatalog()), {...original, $schema: card(aiCatalog()).$schema});
  assert.deepEqual(mcpServer(currentPluginTarget(repo)), original);
  assert.deepEqual(aiCatalog(currentPluginTarget(repo)), aiCatalog());
});

const siteRuntime = 'rapier-editor-0123456789abcdef.txt';
const siteIndex = '<meta name="rapier-runtime-file" content="' + siteRuntime + ' sha384-AAAA lib-markdownit">\n';
test('site staging publishes only the explicit target and does not leak it into later canonical stages', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'rapier-current-discovery-'));
  try {
    const root = join(temp, 'source'); await mkdir(root);
    const sources = Object.fromEntries(await Promise.all(SITE_FILES.map(async file => [file, file === 'sitemap.xml' ? '<urlset><url><loc>https://rapier.website/</loc></url></urlset>\n' : file === 'manifest.json' ? '{}\n' : file === 'llms.txt' ? await readFile(join(repo, file), 'utf8') : file === 'index.html' ? siteIndex : file + '\n'])));
    for (const [file, source] of Object.entries(sources)) await writeFile(join(root, file), source);
    await writeFile(join(root, siteRuntime), 'editor runtime\n');
    await mkdir(join(root, 'dist'));
    await writeFile(join(root, 'dist/BUILD.json'), '{}\n');
    const resources = new Map([['plugins/fixture.txt', Buffer.from('verified resource bytes\n')]]);
    for (const [name, target] of [['canonical-before', undefined], ['current', current], ['canonical-after', undefined]]) {
      const out = join(temp, name);
      await stageSiteFiles(root, out, '2026-10-13T00:00:00.000Z', resources, target);
      const catalog = JSON.parse(await readFile(join(out, '.well-known/ai-catalog.json'), 'utf8'));
      assert.deepEqual(catalog, aiCatalog(target));
      const wellKnown = JSON.parse(await readFile(join(out, '.well-known/mcp.json'), 'utf8'));
      assert.deepEqual(wellKnown, mcpWellKnown(target));
      assert.equal(wellKnown.remotes[0].url, target ? endpoint : MCP_DOOR);
      const served = JSON.parse(await readFile(join(out, '.well-known/mcp/server-card.json'), 'utf8'));
      assert.deepEqual(served, card(catalog));
      assert.equal(served.$schema, 'https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json');
      const guide = await readFile(join(out, 'AGENTS.md'), 'utf8');
      assert.equal(guide, agentsGuide(target));
      assert.ok(guide.includes('`' + (target ? endpoint : MCP_DOOR) + '`'));
      assert.equal(card(catalog).remotes[0].url, target ? endpoint : MCP_DOOR);
      assert.equal(card(catalog).version, target ? packageVersion : VERSION);
      const llms = await readFile(join(out, 'llms.txt'), 'utf8');
      assert.equal(llms, currentDiscoveryText(sources['llms.txt'], 'llms.txt', target));
      assert.ok(llms.includes('Connect an MCP client to `' + (target ? endpoint : MCP_DOOR) + '`'));
      if (target) assert.ok(llms.includes('(Streamable HTTP, anonymous, without OAuth)'));
      assert.equal(await readFile(join(out, 'plugins/fixture.txt'), 'utf8'), 'verified resource bytes\n');
      assert.equal(await readFile(join(out, siteRuntime), 'utf8'), 'editor runtime\n');
      assert.doesNotMatch(await readFile(join(out, 'sitemap.xml'), 'utf8'), /<lastmod>/);
    }
    assert.equal(await readFile(join(temp, 'canonical-before/.well-known/ai-catalog.json'), 'utf8'),
      await readFile(join(temp, 'canonical-after/.well-known/ai-catalog.json'), 'utf8'));
    for (const file of SITE_FILES) assert.equal(await readFile(join(root, file), 'utf8'), sources[file]);
  } finally { await rm(temp, {recursive: true, force: true}); }
});

test('all current publication stagers refuse omitted, partial, frozen and invalid targets before touching the prior stage', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'rapier-current-discovery-refusal-'));
  try {
    const out = join(temp, 'previous'); await mkdir(out); await writeFile(join(out, 'sentinel'), 'previous stage\n');
    for (const tool of ['stage-plugin.mjs', 'stage-public.mjs', 'stage-plugins-repo.mjs']) {
      for (const [args, error] of [
        [[], /explicit current endpoint and explicit current package version/],
        [['--current-package-version=' + packageVersion], /explicit current endpoint/],
        [['--current-endpoint=' + endpoint], /explicit current package version/],
        [['--current-endpoint=' + MCP_DOOR, '--current-package-version=' + packageVersion], /frozen review endpoint/],
        [['--current-endpoint=https://user:password@example.test/door/mcp', '--current-package-version=' + packageVersion], /without credentials/],
      ]) {
        const result = spawnSync(process.execPath, [join(repo, 'tools', tool), out, ...args], {encoding: 'utf8'});
        assert.notEqual(result.status, 0, tool + ' must refuse invalid discovery identity');
        assert.match(result.stderr, error);
        assert.equal(await readFile(join(out, 'sentinel'), 'utf8'), 'previous stage\n');
        assert.deepEqual(await readdir(out), ['sentinel']);
      }
    }
  } finally { await rm(temp, {recursive: true, force: true}); }
});


test('current guidance changes only installation instructions and preserves independent OpenAI, Muse and historical URLs', async () => {
  const historic = '\nSubmitted OpenAI URL: `' + MCP_DOOR + '`.\n> Connect an MCP client to `' + MCP_DOOR + '` (Streamable HTTP, with or without OAuth).\n';
  for (const kind of ['README.md', 'AGENTS.md', 'llms.txt', 'CONTRIBUTING.md']) {
    const source = await readFile(join(repo, kind), 'utf8') + historic;
    assert.equal(currentDiscoveryText(source, kind), source);
    assert.equal(currentDiscoveryText(source, kind, currentPluginTarget(repo)), source);
    const selected = currentDiscoveryText(source, kind, current);
    assert.ok(selected.includes(endpoint));
    assert.ok(selected.endsWith(historic));
    assert.equal(currentDiscoveryText(selected, kind, current), selected, 'staged guidance is idempotent');
    if (kind === 'README.md') {
      assert.equal(selected.slice(0, -historic.length).includes('`' + MCP_DOOR + '`'), false, 'a README installation line kept the frozen address');
      assert.equal(selected.includes('developer mode'), false, 'the README sends no one to developer mode');
    }
    if (kind === 'llms.txt') {
      assert.ok(selected.includes('anonymous, without OAuth'));
      assert.equal(selected.includes('rapier.website/muse'), false, '/muse is listed nowhere');
    }
  }
});

test('served docs and llms-full carry current instructions while preserving source and canonical assembly', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'rapier-current-reference-'));
  try {
    const root = join(temp, 'source'), out = join(temp, 'public'), encoder = join(temp, 'encoder');
    const put = async (path, text) => { await mkdir(join(path, '..'), {recursive: true}); await writeFile(path, text); };
    const llms = await readFile(join(repo, 'llms.txt'), 'utf8');
    const readme = await readFile(join(repo, 'README.md'), 'utf8');
    const live = '1. **Work together live.** Connect to `' + MCP_DOOR + '`, then call `open` to share one document with the person.\n';
    const guide = await readFile(join(repo, '../docs/agents.md'), 'utf8') + '\nSubmitted OpenAI URL: `' + MCP_DOOR + '`.\n';
    await put(join(root, 'llms.txt'), llms);
    await put(join(root, 'kit/README.md'), live);
    await put(join(root, 'packages/rapier-embed/README.md'), live);
    await put(join(encoder, 'README.md'), '# JPEG XL\n');
    for (const name of ['rapier-agent-door', 'rapier-html', 'rapier-markdown', 'embed-rapier'])
      await put(join(out, 'plugin/skills', name, 'SKILL.md'), '# Skill\n' + live);
    let canonical;
    for (const [mode, target] of [['before', undefined], ['current', current], ['after', undefined]]) {
      await put(join(out, 'README.md'), currentDiscoveryText(readme, 'README.md', target));
      for (const file of PUBLIC_DOC_FILES.filter(file => file.endsWith('.md')))
        await put(join(out, 'docs', file), currentDiscoveryText(file === 'agents.md' ? guide : '# Public document\n', file, target));
      await stageDocumentation(join(out, 'docs'), join(out, 'site'), PUBLIC_DOC_FILES);
      const served = await readFile(join(out, 'site/docs/agents.md'), 'utf8');
      const full = await publicReference({out, repo: root, encoder, target});
      if (mode === 'before') canonical = full;
      else if (mode === 'after') assert.equal(full, canonical);
      else {
        assert.ok(served.includes('- `' + endpoint + '`: Streamable HTTP MCP, without OAuth.'));
        assert.ok(served.includes('OAuth on the OpenAI connector at `' + OPENAI_PACKAGE_DOOR + '` and Muse'));
        assert.ok(full.includes('Connect an MCP client to `' + endpoint + '` (Streamable HTTP, anonymous, without OAuth)'));
        assert.ok(!full.includes('1. **Work together live.** Connect to `' + MCP_DOOR + '`'));
        assert.ok(full.includes('Submitted OpenAI URL: `' + MCP_DOOR + '`.'));
      }
    }
    assert.equal(await readFile(join(root, 'llms.txt'), 'utf8'), llms);
    assert.equal(await readFile(join(root, 'kit/README.md'), 'utf8'), live);
    assert.equal(await readFile(join(root, 'packages/rapier-embed/README.md'), 'utf8'), live);
  } finally { await rm(temp, {recursive: true, force: true}); }
});

test('the real staged llms.txt, /agents guide and Server Card agree on the generic MCP address', async () => {
  const target = currentPluginTarget(repo, {endpoint: CURRENT_DOOR, packageVersion});
  const llms = currentDiscoveryText(await readFile(join(repo, 'llms.txt'), 'utf8'), 'llms.txt', target);
  const guide = currentDiscoveryText(await readFile(join(repo, '../docs/agents.md'), 'utf8'), 'agents.md', target);
  const doors = text => [...text.matchAll(/https:\/\/mcp\.rapier\.website\/[a-z/]*mcp\b/g)].map(match => match[0]);
  assert.deepEqual([...new Set(doors(llms))], [CURRENT_DOOR], 'every MCP address in the staged llms.txt is the current Door');
  assert.ok(llms.includes('Any other MCP client uses `' + CURRENT_DOOR + '`.'));
  const generic = /For any other client that supports MCP, add this server address:\n\n`([^`]+)`/.exec(guide)?.[1];
  assert.equal(generic, CURRENT_DOOR, "the guide's generic address");
  assert.equal(mcpServer(target).remotes[0].url, CURRENT_DOOR, "the Server Card's address");
  assert.ok(guide.includes('1. Add a custom connector with the URL `' + MCP_DOOR + '`.'), 'Claude Team keeps its own address');
  for (const [name, text] of [['llms.txt', llms], ['agents.md', guide]])
    for (const line of text.split('\n').filter(line => line.includes('`' + CURRENT_DOOR + '`')))
      assert.ok(!/with or without OAuth/.test(line), name + ' offers OAuth on the anonymous Door: ' + line);
});

test('public text names the registry entry by REGISTRY_NAME only', async () => {
  for (const file of [join(repo, 'llms.txt'), join(repo, '../docs/agents.md')]) {
    const text = await readFile(file, 'utf8');
    for (const name of [REGISTRY_NAME, encodeURIComponent(REGISTRY_NAME)]) assert.ok(text.includes(name), file + ' names ' + name);
    for (const name of [RETIRED_REGISTRY_NAME, encodeURIComponent(RETIRED_REGISTRY_NAME)]) assert.ok(!text.includes(name), file + ' still names ' + name);
  }
  assert.equal(mcpServer().name, REGISTRY_NAME);
});

test('the site serves its Server Card as JSON to any origin, as the catalog beside it', async () => {
  const headers = await readFile(new URL('../_headers', import.meta.url), 'utf8');
  const block = headers.split(/\n(?=\S)/).find(part => part.startsWith('/.well-known/mcp/server-card.json\n'));
  assert.ok(block, 'a _headers rule for the Server Card');
  assert.match(block, /Content-Type: application\/json; charset=utf-8/);
  assert.match(block, /Access-Control-Allow-Origin: \*/);
});

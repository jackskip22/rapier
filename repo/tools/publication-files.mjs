// SPDX-License-Identifier: AGPL-3.0-only
import {readdir, readFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {join, resolve} from 'node:path';
import acorn from '../agent/vendor/acorn.mjs';

async function templates(root, file) {
  const text = await readFile(join(root, file), 'utf8'), tree = acorn.parse(text, {ecmaVersion: 'latest', sourceType: 'module'});
  const variables = new Map(), calls = [], spans = [];
  const walk = node => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'VariableDeclarator' && node.id.type === 'Identifier') variables.set(node.id.name, node.init);
    if (node.type === 'CallExpression' && /^(?:writeFile|writeFileSync)$/.test(node.callee.name || node.callee.property?.name || '')) calls.push(node.arguments[1]);
    for (const value of Object.values(node)) if (Array.isArray(value)) value.forEach(walk); else if (value && typeof value === 'object') walk(value);
  };
  walk(tree);
  const visited = new Set();
  const emitted = node => {
    if (!node || visited.has(node)) return; visited.add(node);
    if (node.type === 'Identifier') { emitted(variables.get(node.name)); return; }
    if (node.type === 'Literal' && typeof node.value === 'string') { spans.push([node.start + 1, node.end - 1]); return; }
    if (node.type === 'TemplateElement') { spans.push([node.start, node.end]); return; }
    if (node.type === 'CallExpression' && /^(?:readFile|readFileSync)$/.test(node.callee.name || '')) return;
    for (const [key, value] of Object.entries(node)) {
      if (['key', 'callee'].includes(key)) continue;
      if (Array.isArray(value)) value.forEach(emitted); else if (value && typeof value === 'object') emitted(value);
    }
  };
  calls.forEach(emitted);
  const mask = text.replace(/[^\r\n]/g, ' ').split('');
  for (const [from, to] of spans) for (let at = from; at < to; at++) mask[at] = text[at];
  return {source: join(root, file), path: 'publication-template.txt', content: mask.join(''), strip: false};
}

export const PUBLIC_TOP = ['README.md', 'LICENSE', 'rapier.html', 'rapier-reader.html', 'wrangler.jsonc', 'door-worker.js', 'feedback-server.js', 'feedback-mail.js', 'jxl-docs-server.js', 'pro-server.js', 'signature-links-server.mjs', '.claude-plugin/marketplace.json',
  'github-auth-server.mjs', 'cloudflare-setup-server.mjs', 'notes/github-oauth.mjs', 'notes/provider-http.mjs', 'notes/provider-oauth.mjs', 'kit/json-depth.mjs', 'workspace/sync-sqlite-source.mjs'];
export const PUBLIC_PAPERS = {'LICENSE-MIT': 'docs/LICENSE-MIT', 'LICENSING.md': 'docs/LICENSING.md', 'CLA.md': 'docs/CLA.md',
  'CONTRIBUTORS.md': 'docs/CONTRIBUTORS.md', 'CONTRIBUTING.md': '.github/CONTRIBUTING.md', 'SECURITY.md': '.github/SECURITY.md',
  'AGENTS.md': 'agents/AGENTS.md'};
export const EMBED_FILES = ['embed.mjs', 'embed.d.mts', 'contract.mjs', 'contract.d.mts', 'cli.mjs', 'rapier-plugins.json', 'skills/rapier-embed/SKILL.md', 'LICENSE'];
export const WILL_FILES = ['README.md', 'CONTRIBUTING.md', 'will.mjs', 'will.d.mts', 'vectors.json',
  'hosts/python/will.py', 'hosts/python/README.md', 'hosts/go/go.mod', 'hosts/go/will.go', 'hosts/go/request.go',
  'hosts/go/cmd/will/main.go', 'hosts/go/README.md', 'hosts/check-adapter.py', 'hosts/adapter-vectors.json', '.github/workflows/conformance.yml'];

export async function filesUnder(root, prefix = '') {
  const result = [];
  for (const entry of await readdir(join(root, prefix), {withFileTypes: true})) {
    const path = prefix ? prefix + '/' + entry.name : entry.name;
    if (entry.name === '.git' || entry.name === 'node_modules') continue;
    if (entry.isDirectory()) result.push(...await filesUnder(root, path));
    else if (entry.isFile()) result.push(path);
    else throw new Error('publication input is not a regular file: ' + join(root, path));
  }
  return result.sort();
}

export async function jxlBuildInputs(root) {
  const codec = join(root, 'images/jxl'), inputs = [];
  const walk = async dir => { for (const entry of await readdir(join(codec, dir), {withFileTypes: true})) {
    const path = dir ? dir + '/' + entry.name : entry.name;
    if (entry.isDirectory()) { if (!/^(?:test|bench|examples|fixtures|public|github|node_modules)$/.test(entry.name)) await walk(path); }
    else if (/\.(?:mjs|js|wat)$/.test(entry.name) || dir === 'v7' && entry.name.endsWith('.d.mts')) inputs.push('images/jxl/' + path);
  } };
  await walk('');
  for (const path of ['LICENSE', 'package.json', 'CONTRIBUTING.md', 'public/encoder-sizes.json', 'v7/README.md', 'v7/CHANGELOG.md',
    'v7/THIRD_PARTY_NOTICES', 'v7/skills/rapier-jxl/SKILL.md', 'v7/uploads.json', 'v7/comparison.json', 'v7/github/publish.yml'])
    if (existsSync(join(codec, path))) inputs.push('images/jxl/' + path);
  for (const path of await filesUnder(codec, 'v7/examples')) inputs.push('images/jxl/' + path);
  for (const path of ['jxl7-build.mjs', 'jxl-kernel-strip.mjs', 'jxl-shaders.mjs', 'jxl-version.mjs', 'jxl-budgets.mjs', 'changelog.mjs', 'release-notes.mjs', 'fixtures/jxl-published-notes.json', 'jxl7-bundler-check.mjs', 'jxl-offline-check.mjs', 'jxl-offline-hook.mjs', 'check-jxl-public-words.mjs'])
    if (existsSync(join(root, 'tools', path))) inputs.push('tools/' + path);
  return inputs.sort();
}

export async function publicationFiles(name, root, {artifacts = true} = {}) {
  const rows = [], add = (source, path = source, strip = false) => rows.push({source: resolve(root, source), path, strip});
  const tree = async (prefix, destination = prefix, strip = false) => {
    for (const path of await filesUnder(join(root, prefix))) add(prefix + '/' + path, destination + '/' + path, strip);
  };
  if (name === 'public') {
    const {publicSourceSelection} = await import('./public-source.mjs');
    const {PUBLIC_DOC_FILES} = await import('./public-documents.mjs');
    const {SITE_FILES} = await import('./stage-site.mjs');
    const {serverSourceFiles} = await import('./stage-server.mjs');
    for (const path of PUBLIC_TOP) add(path);
    add('CHANGELOG.md');
    for (const [from, to] of Object.entries(PUBLIC_PAPERS)) add(from, to);
    for (const path of SITE_FILES) if (existsSync(join(root, path))) add(path, 'site/' + path);
    add('images/jxl/v7/jobs/run.html', 'site/docs/jxl-job.html');
    for (const path of PUBLIC_DOC_FILES) add('../docs/' + path, 'docs/' + path);
    for (const path of (await publicSourceSelection(root)).reasons.keys()) add(path, 'src/' + path, true);
    for (const path of (await serverSourceFiles(root)).keys()) add(path, 'server/dist/' + path, true);
    for (const path of ['server/package.json', 'server/README.md']) add(path);
    for (const path of ['cla-workflow.yml', 'release-tag-workflow.yml', 'clean-ci-workflow.yml', 'ISSUE_TEMPLATE/bug_report.md',
      'ISSUE_TEMPLATE/feature_request.md', 'ISSUE_TEMPLATE/config.yml', 'PULL_REQUEST_TEMPLATE.md']) add('.github/' + path);
  } else if (name === 'jxl') {
    for (const path of await jxlBuildInputs(root)) {
      if (path.startsWith('tools/')) continue;
      add(path, path, /\.(?:mjs|js)$/.test(path) && !path.includes('/examples/'));
    }
    await tree('images/jxl/v7/jobs', 'jobs');
    add('images/jxl/v7/github/job-result.yml', '.github/ISSUE_TEMPLATE/job-result.yml');
  } else if (name === 'will') {
    for (const path of WILL_FILES) add('spec/will/' + path, path, path === 'will.mjs');
    add('spec/will/CHANGELOG.md', 'CHANGELOG.md');
  } else if (name === 'plugins') {
    const {kitSelection} = await import('../kit/stage.mjs');
    for (const path of EMBED_FILES) add('packages/rapier-embed/' + path, 'npm/rapier-embed/' + path, true);
    for (const path of ['package.json', 'README.md']) add('packages/rapier-embed/' + path, 'npm/rapier-embed/' + path);
    for (const path of (await kitSelection(root)).files) add(path, 'npm/rapier-markdown-kit/dist/' + path, true);
    for (const path of ['kit/package.json', 'kit/README.md', 'LICENSE-MIT']) add(path);
    const {readerPluginSources} = await import('./reader-plugin-offer.mjs');
    for (const path of await readerPluginSources(root)) add(path, 'sources/reader/' + path, true);
    for (const path of ['skills/rapier-html/package.json', 'skills/rapier-html/README.md', 'LICENSE', '.github/release-tag-workflow.yml']) add(path);
    const {FILES: OBSIDIAN_FILES, FOLDER} = await import('./stage-obsidian-plugin.mjs');
    for (const path of OBSIDIAN_FILES) add('jxl-obsidian/' + path, FOLDER + '/' + path);
    await tree('jxl-obsidian/src', FOLDER + '/src');
    add('jxl-obsidian/README.md', 'README.md');
  } else throw new Error('unknown publication target: ' + name);
  if (['public', 'plugins'].includes(name)) {
    const {SKILLS} = await import('./plugin-package.mjs');
    for (const skill of SKILLS) await tree('skills/' + skill, 'skills/' + skill);
    for (const path of ['.claude-plugin/plugin.json', '.claude-plugin/marketplace.json', '.mcp.json']) add(path);
    const {pluginPackFiles} = await import('./stage-plugin-pack.mjs');
    const {resourceDestinations} = await import('./release-resources.mjs');
    const native = await pluginPackFiles({root}), target = name === 'public' ? 'site' : 'plugins';
    for (const file of native) for (const path of resourceDestinations(file)[target])
      add(file.path || 'dist/plugin-cache/' + file.id, path);
    const built = artifacts && existsSync(join(root, 'dist/BUILD.json')) ? JSON.parse(await readFile(join(root, 'dist/BUILD.json'), 'utf8')) : null;
    for (const part of built?.profiles?.full?.parts || []) add('parts/' + part.file, 'parts/' + part.file);
    if (name !== 'public') {
      if (artifacts) {
        add('dist/chatgpt/rapier.html', 'npm/rapier-html/dist/rapier.html');
        const manifest = JSON.parse(await readFile(join(root, 'packages/rapier-embed/rapier-plugins.json'), 'utf8'));
        const nativeNames = new Set(native.map(file => file.hostFile));
        for (const plugin of manifest.plugins) for (const file of plugin.files) if (!nativeNames.has(file.file))
          for (const path of resourceDestinations({...file, hostFile: file.file}).plugins) add('dist/plugins/' + file.file, path);
      }
      for (const path of ['draw/vendor-notices/british-library-letters-CC0.txt', 'draw/vendor-notices/luidl-huber-ornaments-CC0.txt', 'math/LICENSE-MIT']) add(path);
      const {mathComponents} = await import('./math-components.mjs');
      const math = await mathComponents({root, created: built?.builtAt || '2000-01-01T00:00:00.000Z'});
      for (const [path, content] of Object.entries(math.files)) rows.push({source: join(root, 'shell/math-resources.json'), path: 'math/' + path, content: Buffer.from(content).toString('utf8')});
    }
    const {pluginNotices} = await import('./compliance-pack.mjs');
    const notices = await pluginNotices({root});
    if (name === 'public') {
      for (const [key, path] of [['zenuml-NOTICE.txt', 'plugins/rapier-zenuml-NOTICES.txt'], ['font-subset-NOTICE.txt', 'plugins/rapier-font-subset-NOTICES.txt']])
        rows.push({source: join(root, 'tools/compliance-pack.mjs'), path, content: String(notices[key])});
      const {libheifResources} = await import('./release-resources.mjs');
      const libheif = await libheifResources({root});
      rows.push({source: join(root, 'images/vendor/libheif/NOTICES.txt'), path: 'plugins/rapier-libheif-NOTICES.txt', content: libheif.notices.toString('utf8')});
      add('images/vendor/libheif/LGPL-3.0.txt', 'plugins/libheif-LGPL-3.0.txt');
      add('images/vendor/libheif/GPL-3.0.txt', 'plugins/libheif-GPL-3.0.txt');
    }
  }
  const stager = {public: 'stage-public', plugins: 'stage-plugins-repo', jxl: 'stage-jxl-repo', will: 'stage-will-repo'}[name];
  for (const file of ['tools/' + stager + '.mjs', ...(['public', 'plugins'].includes(name) ? ['tools/stage-plugin.mjs', 'tools/stage-site.mjs'] : [])])
    rows.push(await templates(root, file));
  return rows;
}



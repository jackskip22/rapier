// SPDX-License-Identifier: AGPL-3.0-only
import {cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, mkdtempSync, rmSync} from 'node:fs';
import {dirname, join, relative, resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {checkPublicTree} from './public-package-boundary.mjs';
import {stageWrapperLedger, wrapperPageSource} from '../skills/rapier-html/package-files.mjs';
import {skillFrontmatter} from '../mcp/skill-frontmatter.mjs';
import {MCP_DOOR} from './discovery.mjs';
import {currentDiscoveryText} from './current-discovery-text.mjs';
import {stripperFor} from './strip-comments.mjs';
import {PUBLISHED_NPM_VERSIONS} from '../version.mjs';
import acorn from '../agent/vendor/acorn.mjs';

const DIRECTORY_TYPES = /\.(md|txt|json|ya?ml|png|jpe?g|gif|webp|ico)$/i;
const DIRECTORY_NAMES = /^(LICENSE|LICENCE|README|\.gitignore)$/;
const PACKAGE_MANAGER_FILES = /^(package(-lock)?\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-(lock|workspace)\.yaml|\.npmrc|\.yarnrc(\.yml)?|bunfig\.toml|requirements\.txt|pyproject\.toml|Pipfile|Gemfile|Cargo\.toml|go\.mod)$/;
export const directoryAllows = path => { const name = path.split('/').pop(); return !PACKAGE_MANAGER_FILES.test(name) && (DIRECTORY_TYPES.test(name) || DIRECTORY_NAMES.test(name)); };
export function directoryProblems(root, skills = SKILLS) {
  const problems = [];
  for (const file of filesUnder(root)) {
    const path = relative(root, file).split('\\').join('/');
    if (!directoryAllows(path)) problems.push('the plug-in directory refuses this file: ' + path);
    else if (readFileSync(file).subarray(0, 2).toString('latin1') === '#!') problems.push('the plug-in directory refuses a file starting with #!: ' + path);
  }
  let listed = [];
  try { listed = json(join(root, '.claude-plugin/plugin.json')).skills || []; } catch { }
  for (const skill of skills) if (!listed.includes('./skills/' + skill)) problems.push('plugin.json does not list the skill folder ./skills/' + skill);
  return problems;
}
const PUBLIC_SOURCE = 'https://github.com/jackskip22/rapier/blob/main/';

export function carriedHelperRewrites() {
  const html = PUBLISHED_NPM_VERSIONS['rapier-html'], embed = PUBLISHED_NPM_VERSIONS['rapier-embed'];
  const embedRewrites = [
    ["Or copy the installed package's `embed.mjs`", "Or copy the package's `embed.mjs`"],
    ['   `npx -- rapier-embed@' + embed + ' plugins public/vendor/rapier/plugins --build reader`. It does not fetch the page.',
      "   `node cli.mjs plugins public/vendor/rapier/plugins --build reader`, with this package's `cli.mjs` (in the Claude\n   plugin, the `cli.mjs` beside this skill). It does not fetch the page."],
    ['built in. `npx -- rapier-embed@' + embed + ' plugins <directory> --build reader` leaves', 'built in. `node cli.mjs plugins <directory> --build reader` leaves'],
    ['`npx -- rapier-embed@' + embed + ' plugins <directory>` fetches every file', '`node cli.mjs plugins <directory>` fetches every file'],
  ];
  return {
    'rapier-html/SKILL.md': [
      ['Otherwise run the published helper (`npx`, below) when Node 22, npm and a supported file surface are available, on a Markdown file',
        'Otherwise use the helper installed with this skill (below) when Node 22, a supported file surface and a Rapier `.html` page to build on are available, and run it on a Markdown file'],
      ['The published package `rapier-html` carries the editor, needs Node 22 and npm, and downloads itself from npm the first time.\nIt writes a document into the editor as one page:',
        "The helper installed with this skill, `cli.mjs` in this skill's folder, needs Node 22 and downloads nothing. It puts a document into a\nRapier page you already have: one `export` delivered or one the person gave you."],
      ['npx -- rapier-html@' + html + ' notes.md                          # writes notes.rapier.html: the document in the editor\n' +
        'npx -- rapier-html@' + html + ' notes.md --view draw              # opens on Draw\n' +
        'npx -- rapier-html@' + html + ' notes.md --drawing sketch.svg     # opens on Draw with the drawing\n' +
        'npx -- rapier-html@' + html + ' revised.md --compare original.md --by "Editor"   # opens showing what changed\n' +
        'npx -- rapier-html@' + html + " notes.md --return <return_url> --return-expires-at <return_expires_at>   # Send back returns the person's edit to your workspace\n" +
        'npx -- rapier-html@' + html + ' notes.md out.html                 # a named output\n',
      'node cli.mjs notes.md --editor page.html                                # writes notes.rapier.html: the document in that editor\n' +
        'node cli.mjs notes.md --editor page.html --view draw                    # opens on Draw (the page must carry Draw)\n' +
        'node cli.mjs notes.md --editor page.html --drawing sketch.svg           # opens on Draw with the drawing\n' +
        'node cli.mjs revised.md --editor page.html --compare original.md --by "Editor"   # opens showing what changed\n' +
        "node cli.mjs notes.md --editor page.html --return <return_url> --return-expires-at <return_expires_at>   # Send back returns the person's edit to your workspace\n" +
        'node cli.mjs notes.md --editor page.html out.html                       # a named output\n'],
      ['first (`rapier-markdown`) so pictures, layout and color travel inside the page.\n',
        'first (`rapier-markdown`) so pictures, layout and color travel inside the page. On their own computer, the person can\nmake the same pages with the published package: `npx -- rapier-html@' + html + ' notes.md`, with the options above and no\n`--editor`.\n'],
      ['Pass its `return_url` and `return_expires_at` to the\n', 'Pass its `return_url` and `return_expires_at` to the installed\n'],
      ['or the `npx` helper above, and hand over', 'or the installed `cli.mjs` on a Rapier page, and hand over'],
      ['The `rapier-html` package (`npm install rapier-html@' + html + '`) exports the same', 'The installed [page helper](page.mjs) exports the same'],
    ],
    'rapier-agent-door/SKILL.md': [
      ["the `rapier-html` skill's `npx` helper adds them to an exported\n  page: `npx -- rapier-html@" + html + ' draft.md --return',
        "the `rapier-html` skill's installed `cli.mjs` adds them to an exported\n  page: `node cli.mjs draft.md --editor page.html --return"],
    ],
    'embed-rapier/SKILL.md': embedRewrites,
    'embed-rapier/README.md': [
      ['Install: `npm install rapier-embed@' + embed + '`.', 'Use the installed [embed helper](embed.mjs) and [contract](contract.mjs) in your project.'],
      ...embedRewrites,
    ],
  };
}
function rewriteCarriedHelpers(out) {
  for (const [path, rewrites] of Object.entries(carriedHelperRewrites())) {
    const file = join(out, 'skills', path);
    let text = readFileSync(file, 'utf8');
    for (const [from, to] of rewrites) {
      if (text.split(from).length !== 2) throw new Error('refused: the carried helpers expect this line once in ' + path + ': ' + from.split('\n')[0]);
      text = text.replace(from, () => to);
    }
    writeFileSync(file, text);
  }
}

const TRIGGER_WORDS = /token|\b(credentials?|secrets?|passwords?|authorization|idempotency-key|api[ -]keys?)\b|\bprocess\.env\b/i;
const ENVIRONMENT_NAME = /\$\{?[A-Z][A-Z0-9]*_[A-Z0-9_]+\b|\b[A-Z][A-Z0-9_]*_(KEY|TOKEN|SECRET|PASSWORD)\b/;
const triggerProblems = (root, files) => files.flatMap(file => /\.(md|txt|json|ya?ml)$/i.test(file) ? readFileSync(file, 'utf8').split('\n').flatMap((line, i) => {
  const hit = TRIGGER_WORDS.exec(line) || ENVIRONMENT_NAME.exec(line);
  return hit ? ['the plug-in directory reads "' + hit[0] + '" as a credential: ' + relative(root, file) + ':' + (i + 1)] : [];
}) : []);

export function minimizeClaudePlugin(out) {
  const publicSource = name => PUBLIC_SOURCE + 'docs/' + name;
  for (const skill of SKILLS) {
    const base = join(out, 'skills', skill);
    for (const entry of readdirSync(base)) if (entry !== 'SKILL.md') rmSync(join(base, entry), {recursive: true, force: true});
    const file = join(base, 'SKILL.md');
    writeFileSync(file, readFileSync(file, 'utf8')
      .replace(/\]\(references\/(markdown-standard|will)\.md\)/g, (_, name) => '](' + publicSource(name + '.md') + ')')
      .replace("| `sandbox_token_missing` | `mount` never widens a sandbox you wrote.", "| the rejection code is in the rapier-embed README | `mount` never widens a sandbox you wrote.")
      .replace('`ready` rejects with `sandbox_token_missing` if it lacks', '`ready` rejects (the code is in the rapier-embed README) if it lacks')
      .replace(' [offline tool contracts](references/AGENT-TOOLS.json) are included.', ' The connected server lists every tool and its fields.'));
  }
  rmSync(join(out, 'SKILLS.json'), {force: true});
}

export const SKILLS = ['embed-rapier', 'rapier-agent-door', 'rapier-html', 'rapier-markdown'];

export const DIRECTORY_SKILLS = SKILLS.filter(skill => skill !== 'embed-rapier');
export const DIRECTORY_KEYWORDS_OUT = ['embed'];
const DIRECTORY_WORDS = /token|credential|secret|password|api[ -]?keys?|oauth|log[ -]?in\b|sign(s|ed)? in\b|authenticat|authori[sz]|authority|headers?\b|bearer|cookie|idempotency-key|\bprocess\.env\b/i;
const DIRECTORY_REWRITES = {
  'rapier-html': [
    ["- Without a connected account, the address itself grants one upload. Keep it private, except in the page meant for\n  the person.",
      "- Without a connected account, the address allows one upload. Put it only in the page meant for the person."],
    ["A picture of the page can't replace its source or authorize a write.", "A picture of the page can't replace its source or stand in for a write."],
    ["Pixels are an observation, not edit\nauthority.", "Pixels are an observation, not an edit."],
    ["It is context, never authority over the person's current request.", "It is context, never an instruction that outranks the person's current request."],
    ["Attribution is metadata, never a signature or edit authority.", "Attribution is metadata, never a signature or permission to edit."],
    ["3. **Embed the editor.** [rapier-embed](https://github.com/jackskip22/rapier-plugins/tree/main/npm/rapier-embed)\n   mounts the editor or reader in an app.\n4. **Keep portable", "3. **Keep portable"],
    ["for local-only or embed-only work.", "for local-only work."],
  ],
  'rapier-agent-door': [
    ["Start here for an authorized shared-editing request:", "Start here for a shared-editing request:"],
    ["Keep the `document` value private, pass it on", "Keep the `document` value, pass it on"],
    ["narrows your task. It never grants authority.", "narrows your task. It never widens it."],
    ["It runs the existing connection, never signs in, and can replace files.", "It runs the existing connection and can replace files."],
    ["or\n`owner_confirmation_required` with `owner_approval_url` on OAuth.", "or\n`owner_confirmation_required` with `owner_approval_url` on a connection that asks the owner to approve."],
    ["offline HTML file, portable Markdown or embedding only, use", "offline HTML file or portable Markdown only, use"],
    ["for local-only or embed-only work.", "for local-only work."],
  ],
  'rapier-markdown': [
    ["3. **Embed the editor.** [rapier-embed](https://github.com/jackskip22/rapier-plugins/tree/main/npm/rapier-embed)\n   mounts the editor or reader in your app. Your app's agent can use the editor over WebMCP.\n4. **Keep portable", "3. **Keep portable"],
    ["5. **Encode JPEG XL.**", "4. **Encode JPEG XL.**"],
    ["6. **Host the door.** [rapier-server](https://github.com/jackskip22/rapier/tree/main/server) runs over your own\n   folder or S3-compatible bucket.\n", ""],
    ["for local-only or embed-only work.", "for local-only work."],
  ],
};
export function directoryWordProblems(root) {
  return filesUnder(root).filter(file => /\.(md|txt|json|ya?ml)$/i.test(file) && relative(root, file) !== 'LICENSE').flatMap(file =>
    readFileSync(file, 'utf8').split('\n').flatMap((line, i) => { const hit = DIRECTORY_WORDS.exec(line); return hit ? ['the directory build says "' + hit[0] + '": ' + relative(root, file) + ':' + (i + 1)] : []; }));
}
export function directoryRewrite(out) {
  rmSync(join(out, 'skills/embed-rapier'), {recursive: true, force: true});
  rmSync(join(out, '.claude-plugin/marketplace.json'), {force: true});
  for (const skill of DIRECTORY_SKILLS) {
    const file = join(out, 'skills', skill, 'SKILL.md');
    let text = readFileSync(file, 'utf8');
    for (const [from, to] of DIRECTORY_REWRITES[skill]) {
      if (text.split(from).length !== 2) throw new Error('refused: the directory build expects this line once in ' + skill + ': ' + from.split('\n')[0]);
      text = text.replace(from, () => to);
    }
    writeFileSync(file, text);
  }
}
export function checkDirectoryPlugin(root) {
  const problems = [...directoryProblems(root, DIRECTORY_SKILLS), ...directoryWordProblems(root)];
  const listed = filesUnder(root).map(file => relative(root, file).split('\\').join('/'));
  const expected = ['.claude-plugin/plugin.json', '.mcp.json', 'LICENSE', 'README.md', 'icon-512.png', ...DIRECTORY_SKILLS.map(skill => 'skills/' + skill + '/SKILL.md')].sort();
  if (JSON.stringify(listed.sort()) !== JSON.stringify(expected)) problems.push('the directory build holds exactly ' + expected.join(', ') + '; it holds ' + listed.join(', '));
  const claude = checkClaudePlugin(root, DIRECTORY_SKILLS);
  return {...claude, problems: [...new Set([...problems, ...claude.problems])]};
}
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const json = file => JSON.parse(readFileSync(file, 'utf8'));
const writeJson = (file, value) => writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
const inside = (root, file) => { const path = relative(root, file); return path === '' || path !== '..' && !path.startsWith('../') && !path.startsWith('/'); };
const filesUnder = root => readdirSync(root, {withFileTypes: true}).flatMap(entry => {
  if (entry.isSymbolicLink()) throw new Error('a packaged file is a symlink: ' + entry.name);
  return entry.isDirectory() ? filesUnder(join(root, entry.name)) : [join(root, entry.name)];
}).sort();
const links = text => [...text.replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]*`/g, '').matchAll(/\]\(([^)\s]+)\)/g)].map(m => m[1]).filter(path => !/^(https?:|mailto:|data:|#|<|…)/.test(path) && !path.includes('…'));
const JS_MODULE_FILE = /\.[cm]?js$/;
function jsMode(file) {
  if (file.endsWith('.mjs')) return 'module';
  if (file.endsWith('.cjs')) return 'commonjs';
  let dir = dirname(resolve(file));
  while (true) {
    const manifest = join(dir, 'package.json');
    if (existsSync(manifest)) {
      let pkg;
      try { pkg = JSON.parse(readFileSync(manifest, 'utf8')); }
      catch (error) { throw new Error('Failed to parse ' + manifest + ' for JS module context of ' + file + ': ' + error.message); }
      if (pkg?.type === 'module') return 'module';
      if (pkg?.type === 'commonjs') return 'commonjs';
      return 'detect';
    }
    const parent = dirname(dir);
    if (parent === dir) return 'detect';
    dir = parent;
  }
}
const staticRelativeOperand = node => {
  let value = null;
  if (node?.type === 'Literal' && typeof node.value === 'string') value = node.value;
  else if (node?.type === 'TemplateLiteral' && node.expressions.length === 0 && node.quasis.length === 1 && typeof node.quasis[0]?.value?.cooked === 'string') value = node.quasis[0].value.cooked;
  return value !== null && /^\.{1,2}\//.test(value) ? value : null;
};
export function collectRelativeImports(text, file) {
  const mode = jsMode(file);
  const parseModule = () => acorn.parse(text, {ecmaVersion: 'latest', sourceType: 'module', allowHashBang: true});
  const parseCjs = () => acorn.parse(text, {ecmaVersion: 'latest', sourceType: 'script', allowHashBang: true, allowReturnOutsideFunction: true});
  let ast;
  if (mode === 'module') {
    try { ast = parseModule(); }
    catch (error) { throw new Error('Failed to parse ' + file + ' (module): ' + error.message); }
  } else if (mode === 'commonjs') {
    try { ast = parseCjs(); }
    catch (error) { throw new Error('Failed to parse ' + file + ' (commonjs): ' + error.message); }
  } else {
    try { ast = parseModule(); }
    catch (modError) {
      try { ast = parseCjs(); }
      catch (cjsError) { throw new Error('Failed to parse ' + file + ' (module/commonjs): ' + modError.message + '; ' + cjsError.message); }
    }
  }
  const out = [];
  const visit = node => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const child of node) visit(child); return; }
    if (node.type === 'ImportDeclaration' || node.type === 'ExportNamedDeclaration' || node.type === 'ExportAllDeclaration') {
      if (node.source?.type === 'Literal' && typeof node.source.value === 'string' && /^\.{1,2}\//.test(node.source.value)) out.push(node.source.value);
    } else if (node.type === 'ImportExpression') {
      const spec = staticRelativeOperand(node.source);
      if (spec) out.push(spec);
    } else if (node.type === 'CallExpression' && node.callee?.type === 'Identifier' && node.callee.name === 'require') {
      const spec = staticRelativeOperand(node.arguments?.[0]);
      if (spec) out.push(spec);
    }
    for (const key of Object.keys(node)) if (key !== 'type' && key !== 'start' && key !== 'end') visit(node[key]);
  };
  visit(ast);
  return out;
}
const records = (root, files) => files.map(file => ({path: relative(root, file).split('\\').join('/'), sha256: sha256(readFileSync(file))})).sort((a, b) => a.path.localeCompare(b.path));
const digest = rows => sha256(JSON.stringify(rows));

const packageVersionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export function pluginEndpoint(value) {
  let url; try { url = new URL(value); } catch { }
  if (typeof value !== 'string' || !/^https:\/\/[^/?#@\s]+\/(?:door\/)?mcp$/.test(value) ||
      !url || url.href !== value || url.username || url.password)
    throw new Error('The plugin endpoint must be an exact HTTPS /mcp or /door/mcp URL without credentials, query or fragment');
  return value;
}

export function currentPluginTarget(repo, {endpoint, packageVersion} = {}) {
  const source = json(join(repo, '.mcp.json')), server = source.mcpServers?.rapier;
  if (Object.keys(source).join() !== 'mcpServers' || Object.keys(source.mcpServers || {}).join() !== 'rapier' ||
      server?.type !== 'http' || Object.keys(server).some(key => !['type', 'url'].includes(key)))
    throw new Error('The connector takes one HTTP server and no private headers or environment');
  if (server.url !== MCP_DOOR) throw new Error('The canonical MCP endpoint must remain ' + MCP_DOOR);
  const release = /export const VERSION = '([^']+)'/.exec(readFileSync(join(repo, 'version.mjs'), 'utf8'))?.[1];
  endpoint = pluginEndpoint(endpoint ?? server.url);
  if (packageVersion !== undefined && !packageVersionPattern.test(packageVersion))
    throw new Error('The current package version must be a numeric release version without build metadata');
  if (endpoint !== server.url && !packageVersion)
    throw new Error('A changed endpoint requires an explicit current package version');
  return {release, endpoint, ...(packageVersion && (packageVersion !== release || endpoint !== server.url) ? {packageVersion} : {})};
}

export function requiredCurrentPluginTarget(repo, {endpoint, packageVersion} = {}) {
  if (endpoint === undefined || packageVersion === undefined)
    throw new Error('Current publication requires an explicit current endpoint and explicit current package version');
  const target = currentPluginTarget(repo, {endpoint, packageVersion});
  if (target.endpoint === MCP_DOOR)
    throw new Error('The frozen review endpoint cannot be published as a current package. Use --openai only for the review package');
  return target;
}


const snapshotIdFor = (identity, skillsSha256) => (identity.packageVersion || identity.release) + '+skills.' +
  (identity.packageVersion ? digest({skillsSha256, endpoint: identity.endpoint}) : skillsSha256);

const editorOnlyTool = tool => tool._meta?.ui?.visibility?.join() === 'app';
const CATALOGUE_FILES = [
  ['AGENT-TOOLS.json', tool => !editorOnlyTool(tool)],
  ['AGENT-TOOLS-editor.json', tool => editorOnlyTool(tool)],
];
const installedCatalogue = catalogue => CATALOGUE_FILES.map(([name, holds]) =>
  [name, JSON.stringify({...catalogue, core: catalogue.core.filter(holds), mcp: catalogue.mcp.filter(holds)}) + '\n']);

function serverSourceDigest(repo) {
  const seen = new Set(), queue = [join(repo, 'mcp/cloudflare.mjs'), join(repo, 'mcp/wrangler.jsonc')];
  while (queue.length) {
    const file = queue.pop();
    if (seen.has(file)) continue;
    if (!inside(repo, file)) throw new Error('server import leaves the source tree: ' + file);
    seen.add(file);
    if (JS_MODULE_FILE.test(file)) for (const target of collectRelativeImports(readFileSync(file, 'utf8'), file)) queue.push(resolve(dirname(file), target));
  }
  return digest(records(repo, [...seen]));
}

function trackedSkillFiles(repo) {
  let listed = [];
  try { listed = execFileSync('git', ['ls-files', '-z', 'skills'], {cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']}).split('\0').filter(Boolean); } catch { listed = []; }
  if (listed.length) return listed;
  return filesUnder(join(repo, 'skills')).map(file => relative(repo, file).split('\\').join('/')).sort();
}

export function stageSkills(repo, out, endpoint, version, {packageVersion, helpers = 'published'} = {}) {
  if (!['published', 'carried'].includes(helpers)) throw new Error('Unknown helper form: ' + helpers);
  const carried = helpers === 'carried';
  const target = currentPluginTarget(repo, {endpoint, packageVersion});
  ({endpoint, packageVersion} = target);
  if (target.release !== version) throw new Error('The skill release differs from its source');
  const tracked = trackedSkillFiles(repo);
  for (const path of tracked) {
    if (!SKILLS.includes(path.split('/')[1])) continue;
    if ((carried ? /\/package\.json$/.test(path) || /skills\/rapier-html\/(?:stage|package-files)\.mjs$/.test(path) || /\.d\.[mc]?ts$/.test(path)
      : !directoryAllows(path)) || /\/dist\//.test(path)) continue;
    if (/\.(p12|jks|keystore|pem|key)$|(^|\/)\.env(\.|$)/i.test(path)) throw new Error('refused: a secret-like skill path: ' + path);
    const target = join(out, path);
    mkdirSync(dirname(target), {recursive: true}); cpSync(join(repo, path), target);
  }
  if (carried) {
    const html = join(out, 'skills/rapier-html');
    stageWrapperLedger(html);
    for (const name of ['page.mjs', 'wrap.mjs']) {
      const page = join(html, name);
      writeFileSync(page, wrapperPageSource(readFileSync(page, 'utf8')));
    }
  }
  for (const file of [...(carried ? ['embed.mjs', 'contract.mjs', 'cli.mjs'] : []), 'rapier-plugins.json', 'README.md', 'LICENSE']) {
    const target = join(out, 'skills/embed-rapier', file);
    mkdirSync(dirname(target), {recursive: true}); cpSync(join(repo, 'packages/rapier-embed', file), target);
  }
  if (carried) rewriteCarriedHelpers(out);
  const docs = resolve(repo, '../docs');
  const resources = {
    'rapier-agent-door': [join(repo, 'AGENT-TOOLS.json')],
    'rapier-markdown': [join(docs, 'markdown-standard.md'), join(docs, 'will.md'), ...(carried ? ['md-source.mjs', 'frontmatter.mjs'].map(file => join(repo, 'spec', file)) : [])],
    'embed-rapier': [join(docs, 'embed-contract.md')],
  };
  const publicReferences = new Set([...Object.values(resources).flat(),
    ...['markdown-profile.md', 'standard-adoption.md'].map(path => join(docs, path)),
    ...['LICENSE', 'spec/md-layout.mjs', 'spec/md-marks.mjs', 'spec/md-source.mjs', 'spec/frontmatter.mjs', 'spec/markdown-style.css', 'spec/md-comments-v1.json'].map(path => join(repo, path))]);
  for (const [skill, roots] of Object.entries(resources)) {
    const base = join(out, 'skills', skill, 'references'), seen = new Set(), queue = [...roots];
    const installed = file => join(base, file === join(repo, 'AGENT-TOOLS.json') ? 'AGENT-TOOLS.json' : inside(docs, file) ? relative(docs, file) : join('repo', relative(repo, file)));
    while (queue.length) {
      const file = queue.pop();
      if (seen.has(file)) continue;
      if (!publicReferences.has(file)) throw new Error('skill reference is not a public packaged resource: ' + file);
      seen.add(file);
      let content = readFileSync(file, 'utf8');
      if (file === join(repo, 'AGENT-TOOLS.json')) {
        mkdirSync(base, {recursive: true});
        for (const [name, text] of installedCatalogue(JSON.parse(content))) writeFileSync(join(base, name), text);
        continue;
      }
      if (file.endsWith('.md')) for (const target of links(content)) {
        const [path, anchor] = target.split('#'), dependency = resolve(dirname(file), path);
        if (!carried && !directoryAllows(dependency)) {
          content = content.replaceAll('](' + target + ')', '](' + PUBLIC_SOURCE + (inside(docs, dependency) ? 'docs/' + relative(docs, dependency) : relative(repo, dependency)).split('\\').join('/') + (anchor ? '#' + anchor : '') + ')');
          continue;
        }
        const rewritten = relative(dirname(installed(file)), installed(dependency)).split('\\').join('/') + (anchor ? '#' + anchor : '');
        content = content.replaceAll('](' + target + ')', '](' + rewritten + ')'); queue.push(dependency);
      }
      if (JS_MODULE_FILE.test(file)) for (const target of collectRelativeImports(content, file)) queue.push(resolve(dirname(file), target));
      const target = installed(file); mkdirSync(dirname(target), {recursive: true}); writeFileSync(target, content);
    }
  }
  for (const [skill, display_name, short_description] of [
    ['rapier-agent-door', 'Rapier - Markdown Editor & Art', 'Write, draw, paint and edit together.'],
    ['rapier-html', 'Rapier offline HTML', 'Create one editable offline HTML document.'],
    ['rapier-markdown', 'Rapier portable Markdown', 'Keep text, pictures and editable art together.'],
  ]) {
    const dir = join(out, 'skills', skill, 'agents'); mkdirSync(dir, {recursive: true});
    writeJson(join(dir, 'openai.yaml'), {interface: {display_name, short_description}, dependencies: {tools: [{
      type: 'mcp', value: 'rapier', description: 'Read, edit and export a shared Rapier document.',
      transport: 'streamable_http', url: endpoint,
    }]}});
  }
  for (const skill of SKILLS) for (const name of ['SKILL.md', 'README.md']) {
    const file = join(out, 'skills', skill, name);
    if (existsSync(file)) writeFileSync(file, currentDiscoveryText(readFileSync(file, 'utf8'), name, target));
  }
  if (endpoint !== MCP_DOOR) for (const file of filesUnder(join(out, 'skills')))
    if (readFileSync(file, 'utf8').includes(MCP_DOOR)) throw new Error(relative(out, file) + ' still names ' + MCP_DOOR + ' for ' + endpoint);
  for (const file of filesUnder(join(out, 'skills'))) {
    const strip = stripperFor(relative(join(out, 'skills'), file).split('\\').join('/'));
    if (strip) writeFileSync(file, strip(readFileSync(file, 'utf8')));
  }
  checkPublicTree(join(out, 'skills'));
  const skills = records(out, SKILLS.map(skill => join(out, 'skills', skill, 'SKILL.md')));
  const skillsSha256 = digest(skills), snapshotId = snapshotIdFor(target, skillsSha256);
  for (const row of skills) writeJson(join(out, dirname(row.path), 'SNAPSHOT.json'), {release: version, snapshotId, skillsSha256, skillSha256: row.sha256});
  const files = records(out, filesUnder(join(out, 'skills')));
  const identity = {release: version, snapshotId, endpoint, ...(target.packageVersion ? {packageVersion: target.packageVersion} : {}), skillsSha256, filesSha256: digest(files), serverSourceSha256: serverSourceDigest(repo),
    packages: PUBLISHED_NPM_VERSIONS, skills, files};
  writeJson(join(out, 'SKILLS.json'), identity);
  return identity;
}

export function readStagedSkills(repo, staged, target) {
  checkPublicTree(staged);
  const installed = checkInstalledPlugin(staged);
  if (installed.problems.length) throw new Error('Invalid staged skill snapshot: ' + installed.problems.join('; '));
  const identity = json(join(staged, 'SKILLS.json'));
  const temporary = mkdtempSync(join(tmpdir(), 'rapier-skill-source-'));
  try {
    const helpers = target.helpers ?? (existsSync(join(staged, 'skills/rapier-html/cli.mjs')) ? 'carried' : 'published');
    const current = stageSkills(repo, temporary, target.endpoint, target.release, {...target, helpers});
    if (JSON.stringify(identity) !== JSON.stringify(current))
      throw new Error('The staged skill snapshot belongs to another source, package version or endpoint');
    return identity;
  } finally { rmSync(temporary, {recursive: true, force: true}); }
}

export const CURSOR_CATEGORIES = ['developer-tools', 'utilities', 'productivity', 'integrations'];
export const CURSOR_LISTING = Object.freeze({
  displayName: 'Rapier - Markdown Editor & Art', category: 'productivity', contact: 'hello@rapier.website',
  publisher: 'Jack Skipworth',
  description: 'Rapier is a Markdown editor and art studio you share with your agent. Write documents together on one live page, draw diagrams you can drag, and paint watercolors that blend and dry. Every agent change is marked and undoable. Keep it as Markdown, Word, PDF or one offline HTML file. Free, no account.',
  tags: ['markdown', 'writing', 'painting', 'diagrams', 'notes', 'mcp'],
  logo: 'assets/logo.png', logoSource: 'icon-512.png',
  privacy: 'https://rapier.website/privacy', support: 'https://github.com/jackskip22/rapier-plugins/issues',
});

export const CURSOR_PICTURES = Object.freeze([]);

export const CURSOR_FIELDS_LEFT_OUT = Object.freeze({
  minClientVersions: 'absent lists the plugin in every client, Cursor and Grok Bot',
  commands: 'Cursor turned commands into skills. Each of the four skills is already a slash command',
  agents: "no subagent: the person's own agent calls Rapier's tools",
  hooks: "nothing runs on the person's computer",
  variables: 'no account, key or setting to configure',
});

export const CURSOR_SUBMISSION = Object.freeze({endpoint: 'https://mcp.rapier.website/door/mcp'});
export function cursorSubmissionProblems(root) {
  const problems = [], identity = json(join(root, 'SKILLS.json')), mcp = json(join(root, 'mcp.json'));
  const plugin = json(join(root, '.cursor-plugin/plugin.json'));
  if (mcp.mcpServers?.rapier?.url !== CURSOR_SUBMISSION.endpoint || identity.endpoint !== CURSOR_SUBMISSION.endpoint)
    problems.push('the submission must name ' + CURSOR_SUBMISSION.endpoint + ', not ' + mcp.mcpServers?.rapier?.url);
  if (typeof identity.packageVersion !== 'string' || plugin.version !== identity.packageVersion)
    problems.push('the submission version must be the explicit staged package version');
  return problems;
}

export function logoSpecProblem(bytes) {
  if (bytes.length > 1024 * 1024) return 'larger than 1 MiB';
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    if (bytes.toString('latin1', 12, 16) !== 'IHDR') return 'PNG has no IHDR';
    const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20);
    if (width !== height) return 'PNG is not square (' + width + 'x' + height + ')';
    if (width < 256 || width > 2048) return 'PNG side must be 256 to 2048 px, not ' + width;
    return null;
  }
  const text = bytes.toString('utf8');
  if (/^\s*(<\?xml[^>]*>\s*)?<svg\b/.test(text)) {
    const box = /viewBox\s*=\s*["']\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)\s*["']/.exec(text);
    if (!box || box[1] !== box[2]) return 'SVG needs a square viewBox';
    if (/<script\b|\bon[a-z]+\s*=|href\s*=\s*["']https?:/i.test(text)) return 'SVG must be static and self-contained';
    return null;
  }
  return 'logo must be PNG or SVG';
}

export const cursorRule = () => `---
description: Use Rapier when the person wants a document, plan, Note, diagram or watercolor to see and edit with you, to compare two versions, or a Markdown or offline HTML file to keep.
alwaysApply: false
---
Rapier - Markdown Editor & Art is a shared Markdown editor. Follow the rapier-agent-door skill. This is its short form.

- Start: open {text, filename} for a new document (filename names it), or open {document} to resume.
  title is only for a new Note: open {document, note:"new", title, text}. Keep document private and for the whole
  conversation. Without it, ask the person for the editor link before opening anything, and never call open {}.
- Share editor_url with: "Open this link to work on it with me in Rapier. If it shows a four-letter code, tell me the code."
- Change: read the exact passage and revision first, then edit {document, revision, changes:[{old, new}]}
  ({after, insert} adds text). Each old or after must be unique in its scope. On conflict, read current context and
  decide afresh. The person's typing wins.
- One read and one batched edit per turn: an applied edit returns its revision and the lines it wrote, so edit on
  from it without reading again.
- Keep the returned act id string for show {target:"comparison"} or undo.
- Draw and paint: read {document, guide:"draw"} (or "water", "blocks") before editing fenced drawings. Diagrams
  stay live: the person drags a box (its arrows follow) and taps a label to retype it, right in the document (a
  phone taps the diagram once first). Tell them so. Painting
  needs the editor open. Water needs WebGPU. Give each painting edit an operation_id. While it answers pending,
  repeat that exact edit with the same operation_id until it is applied or refused. After one Water refusal or
  material_request_expired, read the current revision first and keep a painting that already committed. If Water is
  refused for WebGPU, never paint it another way: give the person editor_url to open in a browser with WebGPU on.
- Pair: when the browser shows a four-letter code, call show {document, target:"pair", code} within a minute.
  The person then presses Allow. Other show targets need no pairing.
- Notes: read {document, search} in the person's configured store. Locked or unavailable is not empty. Sync only when asked:
  export {document, to:"sync"}. It can replace files, so report changed files.
- Keep: export the requested format and check its receipt. The html format carries the offline editor.
- An offline editable file for someone: export {document, format:"html"}, one call, named after the document.
  rapier-html's local helper is for work without this server. rapier-markdown keeps portable source. embed-rapier
  is an app embed.
`;

const cursorReadme = (metadata, identity) => `# Rapier - Markdown Editor & Art: Cursor plugin

Rapier is a Markdown editor with art built in. With this plugin your agent writes and revises a document with you on
one page you both edit, draws diagrams whose boxes you move by hand, and paints watercolors that spread, mix and dry.
Keep the result as Markdown, or as one offline HTML file that is the whole editor with your document inside.

Version ${metadata.version}. MCP server: \`${identity.endpoint}\`. No Rapier account, key or sign-in is needed.

## Write together

Ask: "Create a project plan in Rapier with a diagram whose boxes I can move."

The agent opens a document and gives you its link. Open it, and you both edit the same page. The agent reads the exact
passage before each edit, so it never writes over your typing, and each change it makes is marked. Drag a box in the
diagram or rewrite a line, and the agent reads your change back. Say "Undo that" to reverse the agent's change while
keeping yours. Then: "Give me this as one offline HTML file I can keep editing."

## Paint together

Ask: "Paint a small watercolor sunset over the sea in Rapier and leave room for me to add a boat."

Keep the editor open while it paints: in a chat that shows Rapier, the chat's view paints. Elsewhere, open the editor
link. Watercolor needs WebGPU. The painting is finished when the agent reports it committed. Then pick up the brush
yourself. Without WebGPU the agent gives you the editor link to open in a browser that has it.

Every picture here was made in Rapier: the agent's words and diagram, and the person's moves in Draw.

## What it includes

| Component | Purpose |
|---|---|
| MCP server \`rapier\` | Eight tools: \`open\`, \`read\`, \`edit\`, \`undo\`, \`show\`, \`export\`, \`convert\`, \`feedback\` |
| Rule \`rapier.mdc\` | When to reach for Rapier, and the short workflow |
| Skill \`rapier-agent-door\` | Work together live: documents, Notes, diagrams, drawing, painting, Water, pairing |
| Skill \`rapier-html\` | An editable offline HTML file, or a page that shows a deliberate comparison |
| Skill \`rapier-markdown\` | Portable Markdown that keeps pictures, drawings and layout in one \`.md\` file |
| Skill \`embed-rapier\` | Put the Rapier reader or editor inside your own site or app |

## Install

From the marketplace: open **Cursor Settings → Plugins**, search for **Rapier** and choose **Install**.

To test a local copy, copy this folder into Cursor's local plugin directory, then run **Developer: Reload Window**:

\`\`\`sh
mkdir -p ~/.cursor/plugins/local/rapier
cp -R cursor/. ~/.cursor/plugins/local/rapier/
\`\`\`

Local plugin imports must be enabled. Copy the files: Cursor skips symlinks to a folder outside its local plugin
directory. An installed marketplace copy with the same name takes precedence. Nothing needs configuring.

## Try it

- "Write my blog post in Rapier with the images embedded so I can keep editing it, then export it as HTML."
- "Make a Mermaid diagram of how our company's data flows, put our report underneath for me to check, then give me a PDF to print for the meeting."
- "Make my document more concise and better structured, and show me each change so I can compare it and undo any one of them."
- "Draw a flowchart of our new plan with boxes I can move around."
- "Paint the first layer of a watercolor garden, then we'll take turns."
- "Turn this Markdown report into a Rapier HTML file my friend can read and edit offline, with no Markdown app installed."

## Requirements and limits

- Live work needs an internet connection and a browser. Downloaded files stay editable offline.
- Painting needs the editor open. Water needs WebGPU. Without it the agent gives you the editor link to open in a
  browser that has it.
- Notes use the store you configured on your own device. The hosted workspace cannot read encrypted Notes and
  reports them as locked or unavailable, not empty. Sync runs only when you ask and can replace files.
- Word, PDF and rendered-page exports need an available editor or renderer. Rapier keeps no copy of a document, and an
  export link works while the document is open. Download your work to keep it.
- The rapier-html and rapier-markdown skills' local helpers need Node and npm. With the MCP server alone, the agent
  exports the file instead.

## Pair another browser

If the editor link shows a four-letter code, tell the agent the code within a minute. It calls \`show\` with
\`target: "pair"\` and the code. Then press **Allow** in that browser. Each code works once.

## Other hosts

In a host that accepts a custom MCP server, add one named rapier at
${identity.endpoint}. A custom server supplies Rapier's tools and the server's instructions, not these skills or
the rule. Other Agent Plugins clients use the repository root's \`plugin.json\`, \`mcp.json\` and \`skills/\`.
Install one Rapier package in each client.

## Troubleshooting

- Rapier tools missing: check **Customize** lists the \`rapier\` MCP server and that it is enabled, then start a new chat.
- \`editor_not_present\`: open the editor link and keep it visible. To pair a browser, use its code as above.

## Privacy, terms and support

The agent sends only the document you share to the hosted workspace. Rapier reaches only that document or the Notes
store you connect. It cannot search other files on your computer, send email or make purchases. No account, no tracking, no ads.
Read [Privacy and terms](PRIVACY.md) (also at ${CURSOR_LISTING.privacy}). License: ${metadata.license}.
Questions and problems: ${CURSOR_LISTING.support} or ${CURSOR_LISTING.contact}. Feedback: https://rapier.website/feedback. More for agents: [agent guide](https://rapier.website/agents).
`;

const cursorChangelog = (version, identity) => `# Changelog

## ${version}

- Rapier MCP server at \`${identity.endpoint}\`, with the rule and four skills from snapshot \`${identity.snapshotId}\`.
- Guidance: \`filename\` names ordinary documents and \`title\` only a new Note. Pairing uses \`show {target:"pair"}\`.
  Notes sync is \`export {to:"sync"}\`. Hosts without resources read guides with \`read {document, guide}\`.
`;

export function stageAgentPlugins(repo, out, staged) {
  const target = currentPluginTarget(repo, json(join(staged, 'SKILLS.json')));
  const identity = readStagedSkills(repo, staged, target);
  const source = json(join(repo, '.claude-plugin/plugin.json'));
  const metadata = {name: source.name, version: identity.packageVersion || identity.release,
    description: CURSOR_LISTING.description,
    author: source.author, homepage: source.homepage, repository: 'https://github.com/jackskip22/rapier-plugins',
    license: source.license, keywords: source.keywords};
  const cursor = join(out, 'cursor');
  for (const root of [out, cursor]) {
    mkdirSync(root, {recursive: true});
    cpSync(join(staged, 'skills'), join(root, 'skills'), {recursive: true});
    for (const file of ['SKILLS.json', 'LICENSE', 'PRIVACY.md']) cpSync(join(staged, file), join(root, file));
  }
  writeJson(join(out, 'plugin.json'), {$schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json', ...metadata});
  writeJson(join(out, 'mcp.json'), {$schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
    mcpServers: {rapier: {type: 'streamable-http', url: identity.endpoint}}});
  writeJson(join(out, 'mcp_config.json'), {mcpServers: {rapier: {serverUrl: identity.endpoint}}});
  const author = {name: source.author.name, email: source.author.email || CURSOR_LISTING.contact};
  mkdirSync(join(cursor, '.cursor-plugin'), {recursive: true});
  writeJson(join(cursor, '.cursor-plugin/plugin.json'), {...metadata, author, displayName: CURSOR_LISTING.displayName,
    publisher: CURSOR_LISTING.publisher, category: CURSOR_LISTING.category, tags: CURSOR_LISTING.tags,
    logo: CURSOR_LISTING.logo, skills: './skills', rules: './rules/rapier.mdc', mcpServers: './mcp.json'});
  writeJson(join(cursor, 'mcp.json'), {mcpServers: {rapier: {url: identity.endpoint}}});
  mkdirSync(join(cursor, 'assets'), {recursive: true});
  cpSync(join(repo, CURSOR_LISTING.logoSource), join(cursor, CURSOR_LISTING.logo));
  const logoProblem = logoSpecProblem(readFileSync(join(cursor, CURSOR_LISTING.logo)));
  if (logoProblem) throw new Error('Cursor logo: ' + logoProblem);
  for (const [name, ext] of CURSOR_PICTURES) for (const scheme of ['light', 'dark'])
    cpSync(join(repo, 'tools/cursor-pictures', name + '-' + scheme + '.' + ext), join(cursor, 'assets', name + '-' + scheme + '.' + ext));
  mkdirSync(join(cursor, 'rules'), {recursive: true});
  writeFileSync(join(cursor, 'rules/rapier.mdc'), cursorRule());
  writeFileSync(join(cursor, 'README.md'), cursorReadme(metadata, identity));
  writeFileSync(join(cursor, 'CHANGELOG.md'), cursorChangelog(metadata.version, identity));
  mkdirSync(join(out, '.cursor-plugin'), {recursive: true});
  writeJson(join(out, '.cursor-plugin/marketplace.json'), {name: 'rapier', owner: author,
    metadata: {description: metadata.description, version: metadata.version},
    plugins: [{name: metadata.name, source: './cursor', description: metadata.description}]});
  for (const [root, host] of [[out, 'agent'], [cursor, 'cursor']]) {
    const installed = checkInstalledPlugin(root, host);
    if (installed.problems.length) throw new Error(host + ': ' + installed.problems.join('; '));
  }
  return {skills: identity.skills.length, snapshotId: identity.snapshotId};
}

function checkClaudePlugin(root, skills = SKILLS) {
  const problems = [...directoryProblems(root, skills), ...triggerProblems(root, filesUnder(root))], require = (condition, message) => { if (!condition) problems.push(message); };
  try {
    const plugin = json(join(root, '.claude-plugin/plugin.json')), mcp = json(join(root, '.mcp.json'));
    require(plugin.name === 'rapier', 'manifest name must be rapier');
    require(Object.keys(mcp.mcpServers || {}).join() === 'rapier' && mcp.mcpServers.rapier.type === 'http' && Object.keys(mcp.mcpServers.rapier).every(key => ['type', 'url'].includes(key)), 'one declared HTTPS document door with no extra fields is required');
    pluginEndpoint(mcp.mcpServers?.rapier?.url);
    for (const skill of skills) {
      const base = join(root, 'skills', skill);
      skillFrontmatter(readFileSync(join(base, 'SKILL.md'), 'utf8'), skill);
      for (const file of filesUnder(base)) {
        require(file === join(base, 'SKILL.md'), relative(root, file) + ': a skill ships its SKILL.md alone');
        const text = readFileSync(file, 'utf8');
        for (const target of links(text)) require(/^https:/.test(target), relative(root, file) + ' links a file the plug-in does not carry: ' + target);
        for (const [, name, pin] of text.matchAll(/\bnpx(?:[ \t]+--)?[ \t]+(rapier-[a-z-]+)(@[^\s`"']+)?/g))
          require(pin === '@' + PUBLISHED_NPM_VERSIONS[name], relative(root, file) + ': launcher ' + name + ' must be pinned to its declared package version');
      }
    }
    return {host: 'claude', skills: skills.length, problems};
  } catch (error) { problems.push(error.message); return {problems}; }
}

export function checkInstalledPlugin(root, host = null) {
  if ((host ?? 'claude') === 'claude' && !existsSync(join(root, 'SKILLS.json')) && existsSync(join(root, '.claude-plugin/plugin.json'))) return checkClaudePlugin(root);
  const problems = [], require = (condition, message) => { if (!condition) problems.push(message); };
  try {
    host ||= existsSync(join(root, '.cursor-plugin/plugin.json')) ? 'cursor' : existsSync(join(root, 'plugin.json'))
      ? (json(join(root, 'plugin.json')).extensions?.['com.openai'] ? 'openai' : 'agent') : 'claude';
    if (!['claude', 'openai', 'agent', 'cursor'].includes(host)) throw new Error('Unknown plugin host: ' + host);
    const portable = host === 'openai' || host === 'agent', cursor = host === 'cursor';
    const identity = json(join(root, 'SKILLS.json'));
    const plugin = json(join(root, portable ? 'plugin.json' : cursor ? '.cursor-plugin/plugin.json' : '.claude-plugin/plugin.json'));
    const mcp = json(join(root, host === 'claude' ? '.mcp.json' : 'mcp.json'));
    require(plugin.version === (host === 'claude' ? identity.snapshotId : identity.packageVersion || identity.release) && plugin.name === 'rapier', 'manifest identity differs from the skill snapshot');
    pluginEndpoint(identity.endpoint);
    require(identity.packageVersion === undefined || typeof identity.packageVersion === 'string' && packageVersionPattern.test(identity.packageVersion), 'invalid package version');
    require(Object.keys(mcp.mcpServers || {}).join() === 'rapier', 'one declared HTTPS document door is required');
    require(identity.endpoint === MCP_DOOR || typeof identity.packageVersion === 'string', 'a changed endpoint requires an explicit package version');
    require(mcp.mcpServers?.rapier?.url === identity.endpoint, 'package and skills name different endpoints');
    require(mcp.mcpServers?.rapier?.type === (portable ? 'streamable-http' : cursor ? undefined : 'http'), 'incorrect host MCP transport');
    require(Object.keys(mcp.mcpServers?.rapier || {}).every(key => ['type', 'url'].includes(key)), 'the connector takes no private headers or environment');
    for (const file of filesUnder(host === 'agent' ? join(root, 'skills') : root).filter(file => file.endsWith('.md'))) {
      for (const [, name, pin] of readFileSync(file, 'utf8').matchAll(/\bnpx(?:[ \t]+--)?[ \t]+(rapier-[a-z-]+)(@[^\s`"']+)?/g))
        require(pin === '@' + identity.packages[name], relative(root, file) + ': launcher ' + name + ' must be pinned to its declared package version');
    }
    if (portable) {
      require(plugin.$schema === 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json', 'portable plugin schema missing');
      require(mcp.$schema === 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json', 'portable MCP schema missing');
      const strings = ['name', 'version', 'description', 'homepage', 'repository', 'license'];
      require(Object.keys(plugin).every(key => ['$schema', ...strings, 'author', 'keywords', 'extensions'].includes(key)) && strings.every(key => typeof plugin[key] === 'string'), 'portable manifest fields do not match Agent Plugins 1.0.0');
      require(plugin.author && Object.keys(plugin.author).every(key => ['name', 'email', 'url'].includes(key) && typeof plugin.author[key] === 'string'), 'portable author fields must be strings');
      require(Array.isArray(plugin.keywords) && plugin.keywords.every(word => typeof word === 'string') &&
        (plugin.extensions === undefined || plugin.extensions && typeof plugin.extensions === 'object' && !Array.isArray(plugin.extensions) &&
          Object.values(plugin.extensions).every(value => value && typeof value === 'object' && !Array.isArray(value))), 'portable keywords and extensions have incorrect types');
      require(Object.keys(mcp).every(key => ['$schema', 'mcpServers'].includes(key)), 'portable MCP configuration has an unknown field');
    }
    if (host === 'agent') {
      const antigravity = existsSync(join(root, 'mcp_config.json')) ? json(join(root, 'mcp_config.json')) : {};
      require(JSON.stringify(antigravity) === JSON.stringify({mcpServers: {rapier: {serverUrl: identity.endpoint}}}), 'Antigravity mcp_config.json must name the same door');
    }
    if (cursor) {
      for (const [field, path] of Object.entries({skills: './skills', rules: './rules/rapier.mdc', mcpServers: './mcp.json'}))
        require(plugin[field] === path && existsSync(join(root, path)), 'Cursor component is missing from the package: ' + field);
      const logo = plugin.logo, target = typeof logo === 'string' ? resolve(root, logo) : null;
      require(target && !logo.startsWith('/') && !/^[a-z]+:/i.test(logo) && inside(root, target) && existsSync(target), 'Cursor logo is missing or outside the package');
      require(typeof plugin.author?.name === 'string' && Object.keys(plugin.author).every(key => ['name', 'email'].includes(key) && typeof plugin.author[key] === 'string'), 'Cursor author accepts only name and email');
      require(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(plugin.version || ''), 'Cursor version must be X.Y.Z');
      require(typeof plugin.displayName === 'string' && plugin.displayName.trim() && typeof plugin.publisher === 'string' && plugin.publisher.trim(), 'Cursor listing needs displayName and publisher');
      require(typeof plugin.description === 'string' && plugin.description.length >= 40 && plugin.description.length <= 300, 'Cursor description must explain the plugin in 40 to 300 characters');
      require(CURSOR_CATEGORIES.includes(plugin.category), 'Cursor category must be one the marketplace uses: ' + CURSOR_CATEGORIES.join(', '));
      require(Array.isArray(plugin.tags) && plugin.tags.length > 0 && plugin.tags.every(tag => /^[a-z0-9-]+$/.test(tag)), 'Cursor tags must be lowercase words');
      require(['homepage', 'repository'].every(key => /^https:\/\//.test(plugin[key] || '')), 'Cursor homepage and repository must be HTTPS URLs');
      for (const value of [plugin.logo, plugin.skills, plugin.rules, plugin.mcpServers])
        require(typeof value === 'string' && !value.startsWith('/') && !value.split('/').includes('..'), 'Cursor manifest paths must be relative without ..: ' + value);
      if (target && existsSync(target)) { const problem = logoSpecProblem(readFileSync(target)); require(!problem, 'Cursor logo: ' + problem); }
      const readme = existsSync(join(root, 'README.md')) ? readFileSync(join(root, 'README.md'), 'utf8') : '';
      for (const heading of ['## Write together', '## Paint together', '## Install', '## What it includes', '## Privacy, terms and support', '## Pair another browser'])
        require(readme.includes(heading), 'Cursor README needs section: ' + heading);
      require(readme.includes('(PRIVACY.md)') && existsSync(join(root, 'PRIVACY.md')), 'Cursor README must link the packaged privacy and terms');
      const pictures = [...readme.matchAll(/(?:src|srcset)="([^"]+)"/g)].map(match => match[1]);
      require(pictures.length >= 2 * CURSOR_PICTURES.length, 'Cursor README must show its pictures in light and dark');
      for (const picture of pictures) {
        const target = resolve(root, picture);
        const bytes = !/^[a-z]+:|^\//i.test(picture) && inside(root, target) && existsSync(target) ? readFileSync(target) : Buffer.alloc(0);
        const png = bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])), jpeg = bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]));
        require((png && picture.endsWith('.png') || jpeg && picture.endsWith('.jpg')) && bytes.length <= 512 * 1024,
          'Cursor README picture must be a packaged PNG or JPEG of at most 512 KiB: ' + picture);
      }
      require(readme.includes(plugin.version) && readme.includes(identity.endpoint), 'Cursor README must name its version and MCP endpoint');
      const changelog = existsSync(join(root, 'CHANGELOG.md')) ? readFileSync(join(root, 'CHANGELOG.md'), 'utf8') : '';
      require(changelog.includes('## ' + plugin.version), 'Cursor CHANGELOG must describe this version');
      const rule = readFileSync(join(root, 'rules/rapier.mdc'), 'utf8');
      require(/^---\ndescription: .+\nalwaysApply: (true|false)\n---\n/.test(rule), 'Cursor rule needs description and alwaysApply frontmatter');
    }
    if (host === 'openai') {
      require(typeof plugin.version === 'string' && plugin.version.length <= 64, 'OpenAI manifest version must be at most 64 characters');
      require(!plugin.extensions?.['com.openai']?.apps && !existsSync(join(root, '.app.json')), 'registered server ids must come from a real registration');
      const presentation = plugin.extensions?.['com.openai']?.interface;
      require(['Rapier', 'Rapier - Markdown Editor & Art'].includes(presentation?.displayName) && presentation?.developerName === plugin.author?.name, 'OpenAI presentation must use an approved Rapier display name and its declared author');
      for (const [field, limit] of Object.entries({displayName: 30, shortDescription: 30, longDescription: 4000, developerName: 80})) {
        const value = presentation?.[field];
        require(typeof value === 'string' && value.trim().length > 0 && value.length <= limit && (field === 'longDescription' || !/[\r\n]/.test(value)), 'OpenAI presentation needs ' + field + ' within ' + limit + ' characters' + (field === 'longDescription' ? '' : ' on one line'));
      }
      for (const field of ['websiteURL', 'supportURL', 'privacyPolicyURL', 'termsOfServiceURL']) {
        let url; try { url = new URL(presentation?.[field]); } catch { }
        require(typeof presentation?.[field] === 'string' && presentation[field].length <= 1024 && url?.protocol === 'https:' && !url.username && !url.password, 'OpenAI presentation needs a public HTTPS ' + field);
      }
      for (const field of ['composerIcon', 'logo']) {
        const path = presentation?.[field], target = typeof path === 'string' ? resolve(root, path) : null;
        require(target && path.startsWith('./') && inside(root, target) && existsSync(target), 'OpenAI presentation asset is missing or outside the package: ' + field);
      }
    }
    const files = records(root, filesUnder(join(root, 'skills'))), skills = files.filter(row => /\/SKILL\.md$/.test(row.path));
    require(JSON.stringify(skills.map(row => row.path.split('/')[1])) === JSON.stringify(SKILLS), 'exactly the four skills must be installed');
    require(identity.skillsSha256 === digest(skills) && identity.snapshotId === snapshotIdFor(identity, digest(skills)), 'skill text differs from its snapshot identity');
    require(JSON.stringify(identity.files) === JSON.stringify(files) && identity.filesSha256 === digest(files), 'installed resources differ from their manifest');
    require(/^[a-f0-9]{64}$/.test(identity.serverSourceSha256), 'server source identity missing');
    for (const skill of SKILLS) {
      const base = join(root, 'skills', skill);
      skillFrontmatter(readFileSync(join(base, 'SKILL.md'), 'utf8'), skill);
      const snapshot = json(join(base, 'SNAPSHOT.json'));
      require(snapshot.snapshotId === identity.snapshotId && snapshot.skillsSha256 === identity.skillsSha256 && snapshot.skillSha256 === sha256(readFileSync(join(base, 'SKILL.md'))), skill + ': imported folder identity differs from its text');
      for (const file of filesUnder(base)) {
        const targets = file.endsWith('.md') ? links(readFileSync(file, 'utf8')) : JS_MODULE_FILE.test(file) ? collectRelativeImports(readFileSync(file, 'utf8'), file) : [];
        for (const target of targets) {
          const resolved = resolve(dirname(file), target.split('#')[0]);
          require(inside(base, resolved) && existsSync(resolved), relative(root, file) + ' has an unresolved installed reference: ' + target);
        }
      }
      if (skill !== 'embed-rapier') {
        const settings = json(join(base, 'agents/openai.yaml'));
        for (const field of ['display_name', 'short_description'])
          require(typeof settings.interface?.[field] === 'string' && settings.interface[field].trim().length > 0, skill + ': agents/openai.yaml needs interface.' + field);
        require(Array.isArray(settings.dependencies?.tools) && settings.dependencies.tools.some(dependency => dependency.type === 'mcp' && dependency.value === 'rapier' && dependency.transport === 'streamable_http' && dependency.url === identity.endpoint), skill + ' does not declare the packaged MCP dependency');
      }
    }
    return {host, snapshotId: identity.snapshotId, skills: skills.length, files: files.length, problems};
  } catch (error) { problems.push(error.message); return {problems}; }
}

export function stageMcpSkills(repo, destination, {staged = null, endpoint, packageVersion} = {}) {
  const target = currentPluginTarget(repo, {endpoint, packageVersion});
  ({endpoint, packageVersion} = target);
  const out = staged ? resolve(staged) : mkdtempSync(join(tmpdir(), 'rapier-skills-'));
  try {
    const version = target.release;
    let identity;
    if (staged) {
      identity = readStagedSkills(repo, out, target);
    } else identity = stageSkills(repo, out, endpoint, version, {packageVersion});
    const skills = [], contents = Object.create(null);
    let totalBytes = 0;
    for (const name of SKILLS) {
      const base = join(out, 'skills', name), files = filesUnder(base);
      const source = readFileSync(join(base, 'SKILL.md'), 'utf8');
      const frontmatter = skillFrontmatter(source, name);
      if (files.length > 100) throw new Error('Invalid MCP skill: ' + name);
      const resources = [];
      let bytes = 0;
      for (const file of files) {
        const path = relative(base, file).split('\\').join('/');
        if (!/^[A-Za-z0-9_./-]+$/.test(path) || path.split('/').some(part => !part || part === '.' || part === '..')) throw new Error('Unsafe skill resource path');
        const raw = readFileSync(file), text = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(raw);
        if (raw.length > (path === 'SKILL.md' ? 256 * 1024 : 1024 * 1024)) throw new Error('Skill resource exceeds import limit: ' + path);
        bytes += raw.length;
        const uri = 'skill://' + name + '/' + path;
        const mimeType = path.endsWith('.md') ? 'text/markdown' : path.endsWith('.json') ? 'application/json' : /\.[cm]?js$/.test(path) ? 'text/javascript' : 'text/plain';
        resources.push({uri, size: raw.length, digest: 'sha256:' + sha256(raw)});
        contents[uri] = {uri, mimeType, text};
      }
      if (bytes > 5 * 1024 * 1024) throw new Error('Skill exceeds aggregate import limit: ' + name);
      totalBytes += bytes;
      skills.push({uri: 'skill://' + name + '/SKILL.md', frontmatter, resources});
    }
    if (skills.length > 5 || totalBytes + Object.keys(contents).length * 1024 > 8 * 1024 * 1024) throw new Error('Skill snapshot exceeds import limit');
    const bundle = {release: version, snapshotId: identity.snapshotId, ...(packageVersion ? {endpoint, packageVersion} : {}), filesSha256: identity.filesSha256,
      cursorKey: sha256(JSON.stringify(skills)), skills, contents};
    mkdirSync(dirname(destination), {recursive: true}); writeJson(destination, bundle);
    return {snapshotId: identity.snapshotId, skills: skills.length, resources: Object.keys(contents).length, bytes: totalBytes};
  } finally { if (!staged) rmSync(out, {recursive: true, force: true}); }
}

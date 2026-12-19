#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
import {existsSync, mkdtempSync, readFileSync, readdirSync, rmSync} from 'node:fs';
import {basename, dirname, join, resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {execFileSync, spawnSync} from 'node:child_process';
import {VERSION} from '../version.mjs';
import {syncVersion} from './version-sync.mjs';
import {checkInstalledPlugin} from './plugin-package.mjs';
import {skillFrontmatter} from '../mcp/skill-frontmatter.mjs';

const installedAt = process.argv.indexOf('--installed');
if (installedAt >= 0) {
	const installed = resolve(process.argv[installedAt + 1]);
	const result = checkInstalledPlugin(installed);
	console.log(JSON.stringify({law: 'installed-plugin', ...result}));
	process.exit(result.problems.length ? 1 : 0);
}

const positional = process.argv.slice(2).filter(arg => !arg.startsWith('--'));
const root = resolve(positional[0] || resolve(dirname(fileURLToPath(import.meta.url)), '..'));
const read = path => readFileSync(resolve(root, path), 'utf8');
const problems = [];
const json = path => { try { return JSON.parse(read(path)); } catch (error) { problems.push(path + ': ' + error.message); return null; } };

const plugin = json('.claude-plugin/plugin.json'), market = json('.claude-plugin/marketplace.json'), mcp = json('.mcp.json');
if (plugin) {
	if (plugin.name !== 'rapier') problems.push('plugin.json: the plugin is named ' + JSON.stringify(plugin.name) + ', not "rapier"');
	if (plugin.version !== VERSION) problems.push('plugin.json: version ' + plugin.version + ' is not the release ' + VERSION);
	for (const rel of (await syncVersion({check: true})).drifted) problems.push(rel + ': its version is not the release ' + VERSION + ' (node tools/version-sync.mjs writes it)');
	for (const key of ['description', 'license', 'repository', 'homepage']) if (typeof plugin[key] !== 'string' || !plugin[key]) problems.push('plugin.json: no ' + key);
	if (typeof plugin.author?.name !== 'string') problems.push('plugin.json: the author has no name');
	if (plugin.license !== 'AGPL-3.0-only') problems.push('plugin.json: the licence is ' + plugin.license + '; rapier.html is AGPL-3.0-only');
}
let door = null;
if (mcp) {
	const servers = Object.entries(mcp.mcpServers || {});
	if (servers.length !== 1 || servers[0][0] !== 'rapier') problems.push('.mcp.json: one server, "rapier"');
	const [, server] = servers[0] || [];
	if (server) {
		if (server.type !== 'http' || !/^https:\/\/[^/]+\/mcp$/.test(server.url || '')) problems.push('.mcp.json: the door is an https server at /mcp');
		if (Object.keys(server).some(key => key !== 'type' && key !== 'url')) problems.push('.mcp.json: the door takes no headers, environment or secret; the workspace capability is its whole authority');
		door = server.url;
	}
}
const wrangler = resolve(root, 'mcp/wrangler.jsonc');
if (existsSync(wrangler)) {
	let config = null;
	try { config = JSON.parse(read('mcp/wrangler.jsonc').replace(/^\s*\/\/.*$/gm, '')); } catch (error) { problems.push('mcp/wrangler.jsonc: ' + error.message); }
	const custom = (config?.routes || []).find(route => route.custom_domain === true)?.pattern;
	if (!custom) problems.push('mcp/wrangler.jsonc: no custom domain route for the door');
	else if (door && door !== 'https://' + custom + '/mcp') problems.push('.mcp.json names ' + door + ' but the worker deploys to https://' + custom);
}
if (market) {
	const entry = (market.plugins || [])[0];
	if ((market.plugins || []).length !== 1 || entry?.name !== 'rapier' || !['.', './plugin'].includes(entry?.source)) problems.push('marketplace.json: one entry, "rapier", whose source is the root or ./plugin');
	if (market.name !== 'rapier') problems.push('marketplace.json: the marketplace is named ' + JSON.stringify(market.name));
}
const skills = existsSync(resolve(root, 'skills')) ? readdirSync(resolve(root, 'skills'), {withFileTypes: true}).filter(e => e.isDirectory()).map(e => e.name) : [];
if (!skills.length) problems.push('skills/: no skill folders');
for (const skill of skills) {
	const path = 'skills/' + skill + '/SKILL.md';
	if (!existsSync(resolve(root, path))) { problems.push(path + ' is missing'); continue; }
	try { skillFrontmatter(read(path), skill); }
	catch (error) { problems.push(path + ': ' + error.message); }
}
if (existsSync(resolve(root, 'bin'))) problems.push('a top-level bin/ keeps claude.ai and Cowork from installing the plugin');
for (const file of ['README.md', 'LICENSE']) if (!existsSync(resolve(root, file))) problems.push(file + ' is missing at the root');
const flag = name => process.argv.find(arg => arg.startsWith(name + '='))?.slice(name.length + 1);
const currentTarget = () => {
	const endpoint = flag('--current-endpoint'), packageVersion = flag('--current-package-version');
	if (endpoint || packageVersion) return {endpoint, packageVersion};
	const freeze = resolve(root, '../handover/door-release/FREEZE.json');
	if (!existsSync(freeze)) return null;
	try { return JSON.parse(readFileSync(freeze, 'utf8')).currentTarget || null; } catch { return null; }
};
const temporary = positional[1] ? null : mkdtempSync(join(tmpdir(), 'rapier-plugin-check-'));
const staged = temporary || resolve(root, positional[1]);
let stagedFiles = null;
try {
	if (temporary) {
		const target = currentTarget();
		if (!target) problems.push('no current package target: pass --current-endpoint and --current-package-version, or keep handover/door-release/FREEZE.json beside repo/');
		else execFileSync(process.execPath, [resolve(root, 'tools/stage-plugin.mjs'), staged,
			'--current-endpoint=' + target.endpoint, '--current-package-version=' + target.packageVersion], {cwd: root, stdio: ['ignore', 'ignore', 'inherit']});
	}
	if (!existsSync(staged)) problems.push('staged plugin folder is missing: ' + staged);
	if (existsSync(staged)) {
		for (const problem of checkInstalledPlugin(staged, 'claude').problems) problems.push('plugin/: ' + problem);
		const walk = dir => readdirSync(dir, {withFileTypes: true}).flatMap(e => e.isDirectory() ? walk(resolve(dir, e.name)) : [resolve(dir, e.name)]);
		const files = walk(staged);
		stagedFiles = files.length;
		if (files.length > 512) problems.push('plugin/: ' + files.length + ' files; the directory holds a plugin over 512 for a reviewer');
		for (const file of files) {
			const size = readFileSync(file).length, name = file.slice(staged.length + 1);
			const image = /\.(png|jpe?g|gif|webp|svg|woff2?|ttf|otf)$/i.test(name);
			if (!image && size > 256 * 1024) problems.push('plugin/' + name + ': ' + size + ' bytes; a file over 256 KiB is held for a reviewer');
			if (!image && !/\.(md|json|mjs|js|cjs|ts|txt|py|sh|css|html|yaml|yml|toml)$/i.test(name) && !/(^|\/)(LICENSE|LICENSE-MIT|NOTICE)$/.test(name)) problems.push('plugin/' + name + ': a file the directory cannot read as text or an image is held');
			if (/(^|\/)(\.DS_Store|Thumbs\.db|desktop\.ini|__MACOSX)/.test(name)) problems.push('plugin/' + name + ': a system file blocks submission');
		}
		if (!existsSync(resolve(staged, 'LICENSE'))) problems.push('plugin/LICENSE is missing');
		if (!existsSync(resolve(staged, 'README.md'))) problems.push('plugin/README.md is missing');
		const stagedMcp = existsSync(resolve(staged, '.mcp.json')) ? JSON.parse(readFileSync(resolve(staged, '.mcp.json'), 'utf8')) : null;
		if (!stagedMcp || !/^https:\/\//.test(stagedMcp.mcpServers?.rapier?.url || '')) problems.push('plugin/.mcp.json: the door is not an https server');
		const own = existsSync(resolve(staged, '.claude-plugin/marketplace.json'));
		const marketPath = own ? resolve(staged, '.claude-plugin/marketplace.json') : resolve(staged, '../.claude-plugin/marketplace.json');
		const wanted = own ? '.' : './' + basename(staged);
		if (!existsSync(marketPath)) problems.push('no marketplace beside or inside the staged plugin folder');
		else if (JSON.parse(readFileSync(marketPath, 'utf8')).plugins?.[0]?.source !== wanted || !['.', './plugin', './claude'].includes(wanted)) problems.push('the staged marketplace does not point at the plugin folder');
	}
} finally { if (temporary) rmSync(temporary, {recursive: true, force: true}); }
let letters = null;
try {
	const {pluginPackFiles, readPluginFile} = await import(pathToFileURL(resolve(root, 'tools/stage-plugin-pack.mjs')).href);
	const files = (await pluginPackFiles({root})).filter(file => file.plugin === 'letters');
	if (!files.length) problems.push('letters/: the page offers no letter set');
	for (const file of files) await readPluginFile(file);
	if (!read('draw/vendor-notices/british-library-letters-CC0.txt').trim()) problems.push('letters/: the CC0 notice is missing');
	letters = files.length + 1;
} catch (error) { problems.push('letters/: ' + String(error?.message || error).split('\n')[0]); }
let manifestFiles = null;
try {
	if (existsSync(resolve(root, 'packages/rapier-embed/rapier-plugins.json')) && existsSync(resolve(root, 'tools/reader-plugins.mjs'))) {
		const {pluginManifest, builtFromManifest} = await import(pathToFileURL(resolve(root, 'tools/reader-plugins.mjs')).href);
		const committed = JSON.parse(read('packages/rapier-embed/rapier-plugins.json'));
		const again = await pluginManifest({root, version: committed.release, loader: read('shell/plugin-loader.js'), built: builtFromManifest(committed)});
		if (JSON.stringify(again) !== JSON.stringify(committed)) problems.push('packages/rapier-embed/rapier-plugins.json is not what the sources pin now (a release build of the reader writes it: RAPIER_PROFILE=reader node tools/build.mjs)');
		manifestFiles = committed.plugins.reduce((sum, entry) => sum + entry.files.length, 0);
	}
} catch (error) { problems.push('rapier-plugins.json: ' + String(error?.message || error).split('\n')[0]); }
const cli = spawnSync('claude', ['plugin', 'validate', '--strict', '--json', resolve(root, '.claude-plugin/plugin.json')], {encoding: 'utf8'});
let validated = null;
if (cli.error?.code === 'ENOENT') validated = 'not run: the claude CLI is not on the path';
else {
	let report = null;
	try { report = JSON.parse(cli.stdout); } catch { }
	const passed = cli.status === 0 && report?.success === true && report?.manifest?.type === 'plugin';
	if (!passed) problems.push('claude plugin validate --strict: ' + (report ? JSON.stringify({type: report.manifest?.type, errors: report.manifest?.errors, warnings: report.manifest?.warnings}) : (cli.stderr || cli.stdout || 'exit ' + cli.status).trim()));
	validated = passed ? 'passed' : 'failed';
}
console.log(JSON.stringify({law: 'plugin', version: VERSION, door, skills, staged: stagedFiles, letters, cli: validated, problems: problems.length}));
if (problems.length) { for (const line of problems) console.error('  ' + line); process.exit(1); }
console.log('plugin: ' + skills.length + ' skills, the door at ' + door + ', version ' + VERSION + (stagedFiles === null ? '' : '; the staged plugin folder ' + stagedFiles + ' files, every one small and readable') + '; the plug-ins repository\'s letters/ ' + letters + ' files, each set as the page pins it; the plug-in manifest ' + (manifestFiles === null ? 'not present' : manifestFiles + ' files, each as the sources pin it') + '; claude plugin validate --strict ' + validated);

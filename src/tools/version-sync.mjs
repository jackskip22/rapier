// SPDX-License-Identifier: AGPL-3.0-only
import {readFile, writeFile} from 'node:fs/promises';
import {withPluginTable} from './embed-plugin-table.mjs';
import {existsSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {VERSION, CDN_TAG, GALLERY_TAG, PUBLISHED_NPM_VERSIONS} from '../version.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const VERSIONED_FILES = ['.claude-plugin/plugin.json', 'packages/rapier-embed/package.json', 'skills/rapier-html/package.json', 'kit/package.json', 'server/package.json',
	'skills/README.md', 'skills/embed-rapier/SKILL.md', 'skills/rapier-agent-door/SKILL.md',
	'skills/rapier-html/SKILL.md', 'skills/rapier-html/README.md', 'skills/rapier-markdown/SKILL.md',
	'images/jxl/public/skills/rapier-jxl-photography/SKILL.md', 'images/jxl/public/skills/rapier-jxl-single-file-app/SKILL.md'];
export const ROUTE_FILES = ['draw/draw.js', 'editor/composer.js', 'shell/parts.js', 'shell/plugin-loader.js', 'interchange/pdf-plugin.js',
	'shell/font-subset-resources.json', 'shell/mermaid-resources.json', 'images/ocr.mjs'];
export const namesItself = (text, name, version = VERSION) => text.replaceAll(name + '@' + PUBLISHED_NPM_VERSIONS[name], name + '@' + version);
const ROUTE = /(https:\/\/cdn\.jsdelivr\.net\/gh\/jackskip22\/rapier-plugins@)([^/'"\s]+)/g;

const EMBED_README_HEAD = `Put Rapier's Markdown editor or reader in your web app, each one offline HTML file.

Try the embedded editor at [rapier.website/embed](https://rapier.website/embed).
Install: \`npm install rapier-embed@${PUBLISHED_NPM_VERSIONS['rapier-embed']}\`.

The helper is MIT. Framing an unmodified \`rapier.html\` or reader in an iframe does not make your page a derivative work of it.

`;

export async function releaseBuild(root) {
	const record = await readFile(resolve(root, 'dist/BUILD.json'), 'utf8').then(text => JSON.parse(text).profiles?.reader).catch(() => null);
	if (!record || record.mode !== 'release') return null;
	const reader = await readFile(resolve(root, 'rapier-reader.html')).catch(() => null);
	if (!reader || createHash('sha256').update(reader).digest('hex') !== record.sha256) return null;
	const manifest = await readFile(resolve(root, 'packages/rapier-embed/rapier-plugins.json'), 'utf8').then(JSON.parse).catch(() => null);
	return {reader: reader.length, manifest};
}

export async function syncVersion({check = false, absent = 'refuse', root = ROOT, artifacts = true} = {}) {
	const drifted = [], missing = [], problems = [], locations = {};
	const read = async rel => {
		try { return await readFile(resolve(root, rel), 'utf8'); }
		catch (error) {
			if (!check) throw error;
			problems.push({path: rel, line: 1, message: error.message}); return null;
		}
	};
	const location = (rel, text, next) => {
		const after = next.split('\n');
		locations[rel] = Math.max(1, text.split('\n').findIndex((line, at) => line !== after[at]) + 1);
	};
	for (const rel of VERSIONED_FILES) {
		const path = resolve(root, rel);
		if (absent === 'skip' && !existsSync(path)) { missing.push(rel); continue; }
		const text = await read(rel); if (text === null) continue;
		const next = rel.endsWith('.json') ? text.replace(/("version"\s*:\s*")[^"]*(")/, (all, open, close) => open + VERSION + close)
			: text.replace(/\b((?:npx(?:[ \t]+--)?|npm[ \t]+install)[ \t]+(rapier-(?:html|embed|markdown-kit)))(?:@[^\s`"']+)?/g, (_, command, name) => command + '@' + PUBLISHED_NPM_VERSIONS[name]);
		if (rel.endsWith('.json') && !/"version"\s*:/.test(text)) {
			if (!check) throw new Error(rel + ' has no "version" field to write');
			problems.push({path: rel, line: 1, message: 'No version field'}); continue;
		}
		if (next === text) continue;
		drifted.push(rel); location(rel, text, next);
		if (!check) await writeFile(path, next);
	}
	for (const rel of ROUTE_FILES) {
		const path = resolve(root, rel);
		if (absent === 'skip' && !existsSync(path)) { missing.push(rel); continue; }
		const text = await read(rel); if (text === null) continue;
		for (const [at, line] of text.split('\n').entries()) if (/https:\/\/cdn\.jsdelivr\.net\/gh\/jackskip22\/rapier@/.test(line))
			problems.push({path: rel, line: at + 1, message: 'A jsDelivr route names rapier@, whose tree jsDelivr refuses as over 50 MB; name rapier-plugins@'});
		const next = text.replace(ROUTE, (_, route, ref) => route + (ref.startsWith('cdn-g-') ? GALLERY_TAG : CDN_TAG));
		if (next === text) continue;
		drifted.push(rel); location(rel, text, next);
		if (!check) await writeFile(path, next);
	}
	{
		const rel = 'packages/rapier-embed/embed.mjs', path = resolve(root, rel);
		if (absent !== 'skip' || existsSync(path)) {
			const text = await read(rel);
			if (text !== null) {
				if (!/const PACKAGE_VERSION = '[^']*';/.test(text)) problems.push({path: rel, line: 1, message: 'No PACKAGE_VERSION'});
				const next = text.replace(/(const PACKAGE_VERSION = ')[^']*(';)/, (_, open, close) => open + VERSION + close);
				if (next !== text) { drifted.push(rel); location(rel, text, next); if (!check) await writeFile(path, next); }
			}
		}
	}
	const skill = resolve(root, 'skills/embed-rapier/SKILL.md'), readme = resolve(root, 'packages/rapier-embed/README.md');
	if (existsSync(skill)) {
		const authored = await readFile(skill, 'utf8');
		const built = artifacts ? await releaseBuild(root) : null;
		const tabled = built ? withPluginTable(authored, built.manifest && {...built.manifest, release: VERSION}, built.reader) : authored;
		if (tabled !== authored) { drifted.push('skills/embed-rapier/SKILL.md'); location('skills/embed-rapier/SKILL.md', authored, tabled); if (!check) await writeFile(skill, tabled); }
		if (absent !== 'skip' || existsSync(readme)) {
			const body = tabled.replace(/^---\n[\s\S]*?\n---\n\s*/, '').replace(/^(# [^\n]*\n\n)/, (_, title) => title + EMBED_README_HEAD);
			const current = existsSync(readme) ? await readFile(readme, 'utf8') : '';
			if (current !== body) { drifted.push('packages/rapier-embed/README.md'); location('packages/rapier-embed/README.md', current, body); if (!check) await writeFile(readme, body); }
		}
	}
	return {version: VERSION, files: VERSIONED_FILES.length + ROUTE_FILES.length, drifted, absent: missing, problems, locations};
}

export const perthDate = (now = new Date()) => new Intl.DateTimeFormat('en-CA', {timeZone: 'Australia/Perth', year: 'numeric', month: '2-digit', day: '2-digit'}).format(now);
const onNpm = async name => {
	const response = await fetch('https://registry.npmjs.org/' + name + '/latest', {signal: AbortSignal.timeout(20000)});
	if (!response.ok) throw new Error('npm answered ' + response.status + ' for ' + name);
	return (await response.json()).version;
};
export async function bumpVersion(next, {root = ROOT, now = new Date(), date = perthDate(now), current = VERSION, published = onNpm} = {}) {
	if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(next)) throw new Error('--bump wants a version like 1.3.7, not "' + next + '"');
	if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('--date wants YYYY-MM-DD, not "' + date + '"');
	const ordered = value => value.split('.').map(Number), before = ordered(current), after = ordered(next);
	const at = after.findIndex((number, index) => number !== before[index]);
	if (at >= 0 && after[at] < before[at]) throw new Error('a release cannot decrease the version ' + current + ' to ' + next);
	const written = [];
	const versionPath = resolve(root, 'version.mjs'), versionText = await readFile(versionPath, 'utf8');
	if (current !== next) {
		const bumped = versionText.replace(/^export const VERSION = '[^']+';/m, "export const VERSION = '" + next + "';");
		if (bumped === versionText) throw new Error('version.mjs has no canonical "export const VERSION" line to write');
		await writeFile(versionPath, bumped); written.push('version.mjs');
	}
	let unread = null;
	try {
		const versions = await Promise.all(Object.keys(PUBLISHED_NPM_VERSIONS).map(async name => [name, await published(name)]));
		const before = await readFile(versionPath, 'utf8');
		const after = versions.reduce((text, [name, version]) => text.replace(new RegExp("^(  '" + name + "': ')[^']*(',)$", 'm'), (_, open, close) => open + version + close), before);
		if (after !== before) { await writeFile(versionPath, after); if (!written.includes('version.mjs')) written.push('version.mjs'); }
	} catch (error) { unread = error.message; }
	const changelogPath = resolve(root, 'CHANGELOG.md'), changelog = await readFile(changelogPath, 'utf8');
	if (!changelog.split('\n').some(line => line === '## ' + next || line.startsWith('## ' + next + ' '))) {
		const top = /^## (\d+\.\d+\.\d+)(?: |$)/m.exec(changelog)?.[1];
		if (!top) throw new Error('CHANGELOG.md has no version section to follow');
		const newer = ordered(next).findIndex((number, index) => number !== ordered(top)[index]);
		if (newer < 0 || ordered(next)[newer] < ordered(top)[newer]) throw new Error('CHANGELOG.md already holds ' + top + ', which is not older than ' + next);
		const section = '## ' + next + ' (' + date + ')\n\n**Full Changelog**: https://github.com/jackskip22/rapier/compare/v' + top + '...v' + next + '\n\n';
		const first = changelog.indexOf('\n## ');
		await writeFile(changelogPath, changelog.slice(0, first + 1) + section + changelog.slice(first + 1)); written.push('CHANGELOG.md');
	}
	const sync = spawnSync(process.execPath, [fileURLToPath(import.meta.url)], {cwd: root, encoding: 'utf8'});
	if (sync.status !== 0) throw new Error('version-sync failed after the bump: ' + (sync.stderr || sync.stdout).trim().split('\n').slice(-3).join(' '));
	return {version: next, written, synced: JSON.parse(sync.stdout.trim().split('\n').pop()).drifted, unbuilt: !(await releaseBuild(root)), unread};
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const bump = process.argv.indexOf('--bump');
	if (bump >= 0) {
		const date = process.argv.indexOf('--date');
		try {
			const result = await bumpVersion(process.argv[bump + 1] || '', date >= 0 ? {date: process.argv[date + 1] || ''} : {});
			const wrote = [...result.written, ...result.synced];
			console.log(wrote.length ? 'bumped to ' + result.version + ': wrote ' + wrote.join(', ') + '. Commit these together and land them, then release ' + result.version + '.'
				+ (result.unbuilt ? ' This tree has no release build, so skills/embed-rapier/SKILL.md and packages/rapier-embed/README.md keep their plug-in table until the release build writes it.' : '')
				: 'already at ' + result.version + ': version.mjs, the CHANGELOG section and every synced file say so. Nothing to write.');
			if (result.unread) console.log('NOTICE: npm was not read (' + result.unread + '), so the install commands keep the versions in version.mjs. Run the same --bump again.');
		} catch (error) { console.error('refused: ' + error.message); process.exit(1); }
		process.exit(0);
	}
	const check = process.argv.includes('--check');
	const result = await syncVersion({check, artifacts: !process.argv.includes('--source-only')});
	console.log(JSON.stringify({law: 'one version', ...result, mode: check ? 'check' : 'write'}));
	if (result.problems.length) { for (const row of result.problems) console.error(row.path + ':' + row.line + ': ' + row.message); process.exit(1); }
	if (check && result.drifted.length) { console.error('version drift: ' + result.drifted.join(', ') + ' do not say ' + VERSION); process.exit(1); }
}

// SPDX-License-Identifier: AGPL-3.0-only
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync} from 'node:fs';
import {stageSkills, minimizeClaudePlugin, directoryRewrite} from './plugin-package.mjs';
import {tmpdir} from 'node:os';
import {basename, dirname, extname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {VERSION} from '../version.mjs';
import {publicationFiles, filesUnder} from './publication-files.mjs';
import {stripOwnTree, stripOwn, ownCommentHits, kindOf, pinDigests, isPinned, THIRD_PARTY, LICENSE} from './own-comments.mjs';
import {stripperFor} from './strip-comments.mjs';
import {checkPublicTree} from './public-package-boundary.mjs';
import {createVoiceReader, publicVoiceFileHits, PROSE} from './public-voice.mjs';
import {publicWordHits} from './check-jxl-public-words.mjs';
import {obsidianEntries} from './stage-obsidian-plugin.mjs';
import {serverSourceFiles} from './stage-server.mjs';
import {workspaceSourceFiles} from './stage-workspace.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BINARY = /\.(?:png|jpe?g|gif|webp|heic|heif|avif|ico|jxl|rgba|wasm|woff2?|ttf|otf|pfb|zip|gz|br|pdf|exe|p12|bin|onnx|tflite|bcmap|jar|mp4|webm|icc|myb|asset)$/i;

const PRIVATE_RULES = [
	['owner quote or internal role', /\b(?:his words|his \d\d:\d\d words|owner's explicit approval|agent or lead proposal|current intent and handoff|CLAIMS9|owed-decisions)\b/i],
	['work date or review note', /(?:3 December 2026 receiving revision|left the page for its own part \(tools\/parts\.mjs\) on \d+ Dec|\(\d{1,2} Dec \d\d:[0-9x]{2}\)|built \d{1,2} Dec by|derives from base commit `[0-9a-f]{8,}`)/],
	['local machine path', /(?:\/home\/[a-zA-Z0-9_-]+|\/Users\/[a-zA-Z0-9_-]+|\/working_dir\/|C:\\Users\\)/],
	['todo or review marker', /\b(?:FIXME|DO NOT DISTRIBUTE)\b/],
];

function independentCommentHits(rel, text) {
	if (THIRD_PARTY.test(rel) || /(^|\/)(LICENSE|NOTICE|COPYING|THIRD_PARTY_NOTICES)[^/]*$/.test(rel)) return [];
	const base = basename(rel), ext = extname(base).toLowerCase(), hits = [];
	if (['.jsonc', '.rs', '.go', '.dart', '.php', '.c', '.cc', '.cpp', '.h', '.hpp'].includes(ext) || base === 'go.mod') {
		for (let i = 0; i < text.length; i++) {
			const c = text[i], d = text[i + 1];
			if (c === '/' && d === '/') {
				let e = text.indexOf('\n', i); if (e < 0) e = text.length;
				const raw = text.slice(i, e);
				if (!LICENSE.test(raw)) hits.push({line: text.slice(0, i).split('\n').length, text: raw.slice(0, 100)});
				i = e - 1; continue;
			}
			if (base !== 'go.mod' && c === '/' && d === '*') {
				const e = text.indexOf('*/', i + 2); if (e < 0) break;
				const raw = text.slice(i, e + 2);
				if (!LICENSE.test(raw) && !/^\/\*\*[\s\S]*?^\s*\*\s*Plugin Name:/m.test(raw))
					hits.push({line: text.slice(0, i).split('\n').length, text: raw.split('\n')[0].slice(0, 100)});
				i = e + 1; continue;
			}
			if (ext === '.rs' && (c === 'r' || ((c === 'b' || c === 'c') && d === 'r')) && (i === 0 || !/[\w]/.test(text[i - 1]))) {
				let k = i + (c === 'r' ? 1 : 2), h = 0;
				while (text[k] === '#') { h++; k++; }
				if (text[k] === '"') { const end = text.indexOf('"' + '#'.repeat(h), k + 1); i = end < 0 ? text.length : end + h; continue; }
			}
			if (c === '`' && ext === '.go') { const end = text.indexOf('`', i + 1); i = end < 0 ? text.length : end; continue; }
			if (c === '"') { for (i++; i < text.length && text[i] !== '"'; i++) if (text[i] === '\\') i++; continue; }
			if (c === "'") {
				if (ext === '.rs') {
					const m = /^'(?:\\(?:x[0-9a-fA-F]{2}|u\{[0-9a-fA-F_]+\}|.)|[^'\\\n])'/.exec(text.slice(i));
					if (m) i += m[0].length - 1;
				} else {
					for (i++; i < text.length && text[i] !== "'" && text[i] !== '\n'; i++) if (text[i] === '\\') i++;
				}
			}
		}
	} else if (['.gitignore', '.vscodeignore', '.assetsignore', '_headers', '_redirects', 'Cargo.lock'].includes(base)) {
		text.split('\n').forEach((line, idx) => {
			if (/^[ \t]*#/.test(line) && !LICENSE.test(line)) hits.push({line: idx + 1, text: line.trim().slice(0, 100)});
		});
	} else if (['.yml', '.yaml', '.sh', '.bash', '.toml'].includes(ext) || rel.endsWith('linux/rapier')) {
		text.split('\n').forEach((line, idx) => {
			if (idx === 0 && line.startsWith('#!')) return;
			if (/^[ \t]*#/.test(line)) { if (!LICENSE.test(line)) hits.push({line: idx + 1, text: line.trim().slice(0, 100)}); return; }
			let q = '';
			for (let i = 0; i < line.length; i++) {
				const c = line[i];
				if (q) { if (c === '\\' && q === '"') { i++; continue; } if (c === q) q = ''; continue; }
				if ((c === '"' || c === "'") && (i === 0 || /[\s=:,(\[{-]/.test(line[i - 1]))) { q = c; continue; }
				if (c === '#' && i > 0 && (line[i - 1] === ' ' || line[i - 1] === '\t')) {
					const raw = line.slice(i);
					if (!LICENSE.test(raw)) hits.push({line: idx + 1, text: raw.slice(0, 100)});
					break;
				}
			}
		});
	} else if (ext === '.md') {
		let inFence = false, fc = '', fl = 0;
		const masked = text.split('\n').map(line => {
			if (!inFence) {
				const m = /^\s*(`{3,}|~{3,})/.exec(line);
				if (m) { inFence = true; fc = m[1][0]; fl = m[1].length; return ''; }
				return line.replace(/`+[^`]*`+/g, '');
			}
			const t = line.trim();
			if (t.length >= fl && [...t].every(ch => ch === fc)) inFence = false;
			return '';
		}).join('\n');
		for (const m of masked.matchAll(/<!--[\s\S]*?-->/g)) {
			const raw = m[0].trim();
			if (/^<!--\s*(?:[A-Z][A-Z0-9_-]*[A-Z0-9]|md-layout:v\d+\b[\s\S]*?|\/?(?:will(?:\/\S+)?|md-comments:v\d+|note-conflict:v\d+|rapier:[a-z-]+)(?:\s[\s\S]*?)?|This page is a Rapier document:[\s\S]*?)\s*-->$/.test(raw) || LICENSE.test(raw)) continue;
			hits.push({line: masked.slice(0, m.index).split('\n').length, text: raw.slice(0, 100)});
		}
	} else if (rel.endsWith('rapier-jxl-glitch/engine.js') && text.trimStart().startsWith('/*') && !text.trimStart().startsWith('/*!')) {
		hits.push({line: 1, text: text.split('\n')[0].slice(0, 100)});
	}
	return hits;
}

const SKIP_HEAVY = /^(?:rapier(?:-reader)?\.html|site\/door-[^/]+\.html|src\/rapier\.html|src\/images\/vendor\/rapier-jxl\/.*\.mjs|src\/images\/jxl\/(?:.*-bytes|visual-lexer-seed.*)\.mjs|math\/rapier-math-.*)$/;

function collectFiles(dir, prefix = '') {
	const out = [];
	for (const entry of readdirSync(dir, {withFileTypes: true})) {
		if (entry.name === '.git' || entry.name === 'node_modules') continue;
		const rel = prefix ? prefix + '/' + entry.name : entry.name;
		if (entry.isDirectory()) out.push(...collectFiles(join(dir, entry.name), rel));
		else if (entry.isFile()) out.push(rel);
	}
	return out.sort();
}

function stripTreeCached(root, {skip = () => false, pins = new Set(), cache}) {
	for (const rel of collectFiles(root)) {
		if (skip(rel)) continue;
		const kind = kindOf(rel);
		if (!kind) continue;
		const full = join(root, rel), bytes = readFileSync(full);
		if (pins.size && isPinned(bytes, pins)) continue;
		const text = bytes.toString('utf8'), key = kind + '\0' + text;
		let out = cache.get(key);
		if (out === undefined) { out = stripOwn(rel, text); cache.set(key, out); }
		if (out !== text) writeFileSync(full, out);
	}
}

async function stageAllPublicTrees(baseDir) {
	const trees = {}, cache = new Map();
	for (const name of ['public', 'plugins', 'will']) {
		const out = join(baseDir, name);
		mkdirSync(out, {recursive: true});
		for (const row of await publicationFiles(name, repo, {artifacts: false})) {
			if (row.path === 'CHANGELOG.md' || row.path === 'publication-template.txt' || SKIP_HEAVY.test(row.path) || String(row.source || '').includes('dist/plugin-cache/')) continue;
			if (row.content === undefined && !existsSync(row.source)) continue;
			const target = join(out, row.path);
			mkdirSync(dirname(target), {recursive: true});
			writeFileSync(target, row.content !== undefined ? Buffer.from(row.content, 'utf8') : readFileSync(row.source));
		}
		if (name === 'public') {
			for (const extra of ['images/jxl/v7/bench/README.md', 'images/jxl/v7/finished-sizes.json', 'images/vendor/rapier-jxl-glitch/engine.js', 'images/vendor/rapier-jxl-glitch/PIN.json', 'shell/font-subset/woff2-binding.cpp', 'shell/font-subset/woff2-provenance.json']) {
				if (existsSync(join(repo, extra))) {
					const t = join(out, 'src', extra);
					mkdirSync(dirname(t), {recursive: true});
					writeFileSync(t, readFileSync(join(repo, extra)));
				}
			}
			const pins = pinDigests(out);
			const PINNED = rel => /(^|\/)vendor\/(rapier-math-|rapier-jxl|font-subset\/rapier-font-subset)/.test(rel);
			stripTreeCached(join(out, 'src'), {skip: PINNED, pins, cache});
			const BOUND = rel => /^(src\/|rapier(-reader)?\.html$|parts\/|examples\/|server\/dist\/dist\/|server\/BUILD\.json$|vscode\/dist\/|rapier-linux)/.test(rel);
			stripTreeCached(out, {skip: BOUND, pins, cache});
			const stagePubSrc = readFileSync(join(repo, 'tools/stage-public.mjs'), 'utf8');
			const giMatch = /writeFile\(join\(out, '\.gitignore'\), '([^']+)'\)/.exec(stagePubSrc);
			if (giMatch) writeFileSync(join(out, '.gitignore'), giMatch[1].replace(/\\n/g, '\n'));
		} else if (name === 'plugins') {
			const obs = await obsidianEntries({allowOlderCodec: true, allowMissingPictures: true});
			for (const entry of obs.entries) {
				const t = join(out, entry.path);
				mkdirSync(dirname(t), {recursive: true});
				writeFileSync(t, entry.bytes);
			}
			stripTreeCached(out, {cache});
		} else {
			stripTreeCached(out, {cache});
		}
		trees[name] = out;
	}

	{
		const out = join(baseDir, 'jxl'), v7 = join(repo, 'images/jxl/v7');
		mkdirSync(join(out, 'dist'), {recursive: true});
		mkdirSync(join(out, 'types'), {recursive: true});
		for (const f of readdirSync(v7).filter(n => n.endsWith('.d.mts')))
			writeFileSync(join(out, 'types', f), readFileSync(join(v7, f)));
		for (const rel of await filesUnder(join(v7, 'examples'))) {
			if (rel.includes('node_modules/')) continue;
			const t = join(out, 'examples', rel);
			mkdirSync(dirname(t), {recursive: true});
			writeFileSync(t, readFileSync(join(v7, 'examples', rel)));
		}
		for (const [srcDir, dstDir] of [[join(v7, 'bench'), 'bench'], [join(v7, 'jobs'), 'jobs'], [join(repo, 'images/jxl/photos'), 'photos'], [join(v7, 'skills'), 'skills']]) {
			for (const rel of await filesUnder(srcDir)) {
				const t = join(out, dstDir, rel);
				mkdirSync(dirname(t), {recursive: true});
				writeFileSync(t, readFileSync(join(srcDir, rel)));
			}
		}
		mkdirSync(join(out, '.github/workflows'), {recursive: true});
		mkdirSync(join(out, '.github/ISSUE_TEMPLATE'), {recursive: true});
		writeFileSync(join(out, '.github/workflows/publish.yml'), readFileSync(join(v7, 'github/publish.yml')));
		writeFileSync(join(out, '.github/ISSUE_TEMPLATE/job-result.yml'), readFileSync(join(v7, 'github/job-result.yml')));
		writeFileSync(join(out, 'README.md'), readFileSync(join(v7, 'README.md')));
		writeFileSync(join(out, 'LICENSE'), readFileSync(join(repo, 'images/jxl/LICENSE')));
		writeFileSync(join(out, 'THIRD_PARTY_NOTICES'), readFileSync(join(v7, 'THIRD_PARTY_NOTICES')));
		writeFileSync(join(out, 'dist/polyfill-auto.mjs'), readFileSync(join(v7, 'polyfill-auto.mjs')));
		stripTreeCached(out, {skip: p => /^dist\//.test(p), cache});
		trees['jxl'] = out;
	}

	{
		const out = join(baseDir, 'jxl-obsidian');
		mkdirSync(out, {recursive: true});
		for (const rel of await filesUnder(join(repo, 'jxl-obsidian'))) {
			if (rel === 'CHANGELOG.md' || rel === 'main.js' || rel.startsWith('test/standin/') || /^test\/(browser|table|feedback-reader)\.(mjs|ts)$/.test(rel) || rel === 'test/owed-decisions.test.mjs') continue;
			const t = join(out, rel);
			mkdirSync(dirname(t), {recursive: true});
			const bytes = readFileSync(join(repo, 'jxl-obsidian', rel));
			writeFileSync(t, rel === 'run-tests.mjs' ? Buffer.from(bytes.toString('utf8').split(", 'test/owed-decisions.test.mjs'").join('')) : bytes);
		}
		stripTreeCached(out, {cache});
		trees['jxl-obsidian'] = out;
	}
	for (const [label, folder] of [['diff', 'packages/rapier-diff'], ['math', 'math']]) {
		const out = join(baseDir, label);
		mkdirSync(out, {recursive: true});
		for (const rel of await filesUnder(join(repo, folder))) {
			if (rel === 'CHANGELOG.md' || rel.includes('.test.')) continue;
			const t = join(out, rel);
			mkdirSync(dirname(t), {recursive: true});
			writeFileSync(t, readFileSync(join(repo, folder, rel)));
		}
		stripTreeCached(out, {cache});
		trees[label] = out;
	}
	{
		const out = join(baseDir, 'workspace');
		mkdirSync(out, {recursive: true});
		const wsTool = readFileSync(join(repo, 'tools/stage-workspace.mjs'), 'utf8');
		const fakeAssetMod = wsTool.includes('// These are in-process Worker Data modules.')
			? '// SPDX-License-Identifier: AGPL-3.0-only\n// These are in-process Worker Data modules.\nexport const workspaceAssets = {};\n'
			: '// SPDX-License-Identifier: AGPL-3.0-only\nexport const workspaceAssets = {};\n';
		const pkg = JSON.parse(readFileSync(join(repo, 'workspace/package.json'), 'utf8'));
		const generated = new Map([['workspace/app-assets.mjs', Buffer.from(fakeAssetMod)]]);
		const {files} = await workspaceSourceFiles(repo, {generated, dependencies: pkg.dependencies});
		for (const [name, bytes] of files) {
			const t = join(out, 'src', name);
			mkdirSync(dirname(t), {recursive: true});
			writeFileSync(t, bytes);
		}
		stripTreeCached(join(out, 'src'), {skip: rel => generated.has(rel), cache});
		const rawWrangler = readFileSync(join(repo, 'workspace/wrangler.jsonc'), 'utf8');
		const stripsWrangler = wsTool.includes("stripperFor('wrangler.jsonc')");
		writeFileSync(join(out, 'wrangler.jsonc'), stripsWrangler && stripperFor('wrangler.jsonc') ? stripperFor('wrangler.jsonc')(rawWrangler) : rawWrangler);
		trees['workspace'] = out;
	}
	{
		const out = join(baseDir, 'server');
		mkdirSync(out, {recursive: true});
		for (const [name, bytes] of await serverSourceFiles(repo)) {
			const t = join(out, 'dist', name);
			mkdirSync(dirname(t), {recursive: true});
			writeFileSync(t, bytes);
		}
		stripTreeCached(join(out, 'dist'), {cache});
		writeFileSync(join(out, 'README.md'), stripOwn('README.md', readFileSync(join(repo, 'server/README.md'), 'utf8')));
		trees['server'] = out;
	}
	{
		const out = join(baseDir, 'claude-directory');
		mkdirSync(join(out, '.claude-plugin'), {recursive: true});
		copyFileSync(join(repo, 'LICENSE'), join(out, 'LICENSE'));
		stageSkills(repo, out, 'https://mcp.rapier.website/door/mcp', VERSION, {packageVersion: VERSION, helpers: 'published'});
		writeFileSync(join(out, '.claude-plugin/plugin.json'), readFileSync(join(repo, '.claude-plugin/plugin.json')));
		writeFileSync(join(out, '.mcp.json'), readFileSync(join(repo, '.mcp.json')));
		minimizeClaudePlugin(out);
		directoryRewrite(out);
		stripOwnTree(out);
		trees['claude-directory'] = out;
	}
	return trees;
}

test('every staged public tree carries zero surviving comments of ours and zero private details', async () => {
	const temp = mkdtempSync(join(tmpdir(), 'rapier-public-sweep-'));
	try {
		const trees = await stageAllPublicTrees(temp);
		const leaks = [], readVoice = createVoiceReader(), commentCache = new Map();
		const origLog = console.log;

		for (const [treeName, root] of Object.entries(trees)) {
			const notices = [];
			console.log = line => { if (String(line).startsWith('NOTICE ')) notices.push(String(line)); };
			try { checkPublicTree(root); } finally { console.log = origLog; }
			for (const n of notices) origLog(treeName + ': ' + n);

			if (treeName === 'jxl') {
				for (const hit of await publicWordHits(root)) leaks.push('jxl/' + hit);
			}

			for (const rel of collectFiles(root)) {
				if (BINARY.test(rel)) continue;
				const bytes = readFileSync(join(root, rel));
				if (bytes.includes(0)) continue;
				const text = bytes.toString('utf8');

				if (treeName !== 'jxl' || PROSE.test(rel)) {
					for (const hit of publicVoiceFileHits(bytes, rel, readVoice))
						leaks.push(treeName + '/' + rel + ':' + hit.line + ' [voice:' + hit.kind + '] ' + hit.match);
				}

				const cKey = (kindOf(rel) || basename(rel)) + '\0' + text;
				let cHits = commentCache.get(cKey);
				if (!cHits) {
					cHits = [];
					if (kindOf(rel)) for (const hit of ownCommentHits(rel, text)) cHits.push(['own-comment', hit.line, hit.text]);
					for (const hit of independentCommentHits(rel, text)) cHits.push(['comment', hit.line, hit.text]);
					commentCache.set(cKey, cHits);
				}
				for (const [tag, ln, tx] of cHits) leaks.push(treeName + '/' + rel + ':' + ln + ' [' + tag + '] ' + tx);

				if (THIRD_PARTY.test(rel)) continue;
				const lines = text.split('\n');
				for (let i = 0; i < lines.length; i++) {
					const line = lines[i];
					if (line.length > 4000 && !rel.endsWith('.json') && !rel.endsWith('.md')) continue;
					for (const [kind, re] of PRIVATE_RULES) {
						const m = re.exec(line);
						if (m) leaks.push(treeName + '/' + rel + ':' + (i + 1) + ' [' + kind + '] ' + m[0]);
					}
				}
			}
		}

		assert.deepEqual(leaks, [], 'Public sweep found surviving comments or private details (' + leaks.length + ' total):\n' + leaks.slice(0, 80).join('\n'));
	} finally {
		rmSync(temp, {recursive: true, force: true});
	}
});

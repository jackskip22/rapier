// SPDX-License-Identifier: AGPL-3.0-only
import {mkdir, readFile, writeFile, readdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {dirname, join, relative, basename} from 'node:path';
import {spawnSync} from 'node:child_process';

export const EXCLUDE_DIRS = new Set(['.git', 'node_modules', 'dist']);
export const EXCLUDE_FILES = new Set(['AGENT-TOOLS.json']);

function isExcludedRelPath(rel) {
	const dir = dirname(rel);
	const segments = dir === '.' ? [] : dir.split('/');
	if (segments.some((seg) => EXCLUDE_DIRS.has(seg))) return true;
	if (dir === '.' && EXCLUDE_FILES.has(basename(rel))) return true;
	return false;
}

export async function walkSourceFiles(dir, base = dir, out = []) {
	for (const entry of await readdir(dir, {withFileTypes: true})) {
		if (entry.isDirectory()) {
			if (EXCLUDE_DIRS.has(entry.name)) continue;
			await walkSourceFiles(join(dir, entry.name), base, out);
		} else if (entry.isFile()) {
			const rel = relative(base, join(dir, entry.name));
			if (dirname(rel) === '.' && EXCLUDE_FILES.has(entry.name)) continue;
			out.push(rel);
		}
	}
	return out;
}

export async function sha256File(path) { return createHash('sha256').update(await readFile(path)).digest('hex'); }
export function sha256Buffer(buf) { return createHash('sha256').update(buf).digest('hex'); }
export function sha256Text(text) { return createHash('sha256').update(text).digest('hex'); }

function manifestFromRows(rows) {
	const sorted = [...rows].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
	return {digest: sha256Text(JSON.stringify(sorted)), files: sorted.length, rows: sorted};
}

export async function sourceManifestFromTree(root) {
	const files = (await walkSourceFiles(root)).sort();
	const rows = [];
	for (const rel of files) rows.push({path: rel, sha256: await sha256File(join(root, rel))});
	return manifestFromRows(rows);
}

function git(args, opts) {
	const r = spawnSync('git', args, {encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, ...opts});
	if (r.error) throw r.error;
	if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${(r.stderr || '').trim() || 'exit ' + r.status}`);
	return r.stdout;
}

function gitTopLevel(repoRoot) { return git(['-C', repoRoot, 'rev-parse', '--show-toplevel']).trim(); }
function gitResolveCommit(repoRoot, ref) { return git(['-C', repoRoot, 'rev-parse', ref]).trim(); }

function gitListFiles(repoRoot, commit) {
	const gitRoot = gitTopLevel(repoRoot);
	const relRoot = relative(gitRoot, repoRoot);
	const pathspec = relRoot === '' ? '.' : relRoot;
	const prefix = relRoot === '' ? '' : relRoot + '/';
	const out = git(['-C', gitRoot, 'ls-tree', '-r', '--name-only', '-z', commit, '--', pathspec]);
	return out.split('\0').filter(Boolean).map((p) => {
		if (prefix && !p.startsWith(prefix)) throw new Error(`internal: git ls-tree returned a path outside ${prefix}: ${p}`);
		return {gitRootRelPath: p, repoRelPath: prefix ? p.slice(prefix.length) : p};
	}).filter(({repoRelPath}) => !isExcludedRelPath(repoRelPath));
}

function gitShowBlob(repoRoot, gitRootRelPath, commit) {
	const gitRoot = gitTopLevel(repoRoot);
	const r = spawnSync('git', ['-C', gitRoot, 'show', `${commit}:${gitRootRelPath}`], {maxBuffer: 256 * 1024 * 1024});
	if (r.error) throw r.error;
	if (r.status !== 0) throw new Error(`git show ${commit}:${gitRootRelPath} failed: ${(r.stderr || '').toString().trim() || 'exit ' + r.status}`);
	return r.stdout;
}

export async function freezeDocsFromCommit(repoRoot, ref, dest) {
	const commit = gitResolveCommit(repoRoot, ref), gitRoot = gitTopLevel(repoRoot);
	const paths = git(['-C', gitRoot, 'ls-tree', '-r', '--name-only', '-z', commit, '--', 'docs']).split('\0').filter(Boolean);
	for (const path of paths) {
		if (!path.startsWith('docs/')) throw new Error(`internal: git ls-tree returned a path outside docs/: ${path}`);
		const out = join(dest, path.slice('docs/'.length));
		await mkdir(dirname(out), {recursive: true});
		await writeFile(out, gitShowBlob(repoRoot, path, commit));
	}
	return {commit, files: paths.length};
}

export async function freezeSourceFromCommit(repoRoot, ref, dest) {
	const commit = gitResolveCommit(repoRoot, ref);
	const entries = gitListFiles(repoRoot, commit);
	entries.sort((a, b) => (a.repoRelPath < b.repoRelPath ? -1 : a.repoRelPath > b.repoRelPath ? 1 : 0));
	const rows = [];
	for (const {gitRootRelPath, repoRelPath} of entries) {
		const bytes = gitShowBlob(repoRoot, gitRootRelPath, commit);
		if (dest) {
			const out = join(dest, repoRelPath);
			await mkdir(dirname(out), {recursive: true});
			await writeFile(out, bytes);
		}
		rows.push({path: repoRelPath, sha256: sha256Buffer(bytes)});
	}
	return {commit, ...manifestFromRows(rows)};
}

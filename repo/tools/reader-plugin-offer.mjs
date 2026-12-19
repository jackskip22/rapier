// SPDX-License-Identifier: AGPL-3.0-only
import {readFile, writeFile, mkdir, copyFile, lstat} from 'node:fs/promises';
import {resolve, dirname, relative, isAbsolute, sep} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {execFileSync} from 'node:child_process';
import {identity, checkMode} from './reader-plugin-build.mjs';
import {stripperFor} from './strip-comments.mjs';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {existsSync} from 'node:fs';
import {READER_PLUGIN_ENTRIES, READER_PLUGIN_READS} from './reader-plugin-generator.mjs';

const HERE = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const MANIFEST = 'tools/reader-plugin-source.json';
export const ACCOMPANYING = [
	'LICENSE', 'README.reader-plugins.md',
	'agent/vendor/NOTICE.txt', 'agent/vendor/hyphen-en-us/LICENSE', 'agent/vendor/hyphen-en-us/SOURCE.json',
	'agent/vendor/hyphen-en-us/hyph-en-us.hyp.txt', 'agent/vendor/hyphen-en-us/hyph-en-us.pat.txt',
	'agent/vendor/pretext/LICENSE', 'agent/vendor/pretext/NOTICE', 'agent/vendor/pretext/SOURCE.json', 'agent/vendor/pretext/package.json',
	'editor/ui.html',
	'shell/fonts/Geist.original.woff2', 'shell/fonts/Geist.wght400-700.woff2', 'shell/fonts/GeistMono.original.woff2',
	'shell/fonts/GeistMono.wght400-700.woff2', 'shell/fonts/PROVENANCE.json', 'shell/vendor/PROVENANCE.json',
	'tools/build-docx-fonts.py', 'tools/compile-hyphens.mjs', 'tools/toolchain.json',
	'tools/reader-build.mjs', 'tools/reader-plugin-build.mjs', 'tools/reader-plugin-build.test.mjs', 'tools/reader-plugin-offline.mjs',
	'tools/vendor/terser/LICENSE', 'tools/vendor/terser/README.md', 'tools/vendor/terser/package.json',
];

export async function readerPluginSources(root = HERE) {
	const selected = new Set(), queue = [...ACCOMPANYING, ...READER_PLUGIN_ENTRIES, ...READER_PLUGIN_READS, 'tools/reader-plugin-generator.mjs'];
	while (queue.length) {
		const path = queue.pop(); if (selected.has(path)) continue;
		if (path.startsWith('../') || isAbsolute(path)) throw new Error('Reader source selection escapes the source tree: ' + path);
		const bytes = await readFile(resolve(root, path)); selected.add(path);
		if (!/\.(?:mjs|cjs|js)$/.test(path)) continue;
		const text = bytes.toString('utf8');
		for (const [, specifier] of text.matchAll(/(?:\bfrom\s*|\bimport\s*(?:\(\s*)?|\brequire\s*\(\s*|\bURL\(\s*|\)\s*\(\s*)['"](\.{1,2}\/[^'"]+)['"]/g)) {
			const full = resolve(root, dirname(path), specifier);
			if (existsSync(full) && (await lstat(full)).isFile()) queue.push(relative(root, full).replaceAll('\\', '/'));
		}
	}
	return [...selected].filter(path => path !== MANIFEST).sort();
}

async function generate(root) {
	const script = `
		process.env.RAPIER_PACK_CACHE = 'off';
		const {offlinePluginBuild} = await import(${JSON.stringify(pathToFileURL(resolve(root, 'tools/reader-plugin-offline.mjs')).href)});
		const boundary = offlinePluginBuild(${JSON.stringify(root)}, [], {record: true});
		let generated, observation;
		try {
			const {buildReaderPlugins} = await import(${JSON.stringify(pathToFileURL(resolve(root, 'tools/reader-plugin-generator.mjs')).href)});
			generated = await buildReaderPlugins({root: ${JSON.stringify(root)}});
		} finally { observation = boundary.finish(); }
		process.stdout.write(JSON.stringify({reads: observation.reads, files: Object.fromEntries(Object.entries(generated.files).map(([file, bytes]) => [file, bytes.toString('base64')]))}));`;
	const env = {...process.env};
	for (const key of ['NODE_OPTIONS', 'NODE_PATH', 'RAPIER_READER_NOMINIFY', 'RAPIER_PACK', 'RAPIER_PROFILE']) delete env[key];
	const result = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], {cwd: root, env, encoding: 'utf8', maxBuffer: 1 << 28}));
	return {reads: result.reads, files: Object.fromEntries(Object.entries(result.files).map(([file, text]) => [file, Buffer.from(text, 'base64')]))};
}

export async function writePluginOffer({out, root = HERE}) {
	if (!out) throw new Error('Usage: node tools/reader-plugin-offer.mjs <new-directory>');
	const toolchain = JSON.parse(await readFile(resolve(root, 'tools/toolchain.json'), 'utf8'));
	checkMode(process.version, toolchain);
	const destination = resolve(out), rel = relative(root, destination);
	if (!rel || !rel.startsWith('..' + sep) && rel !== '..' && !isAbsolute(rel)) throw new Error('The source offer must be written outside the source tree');
	try { await lstat(destination); throw new Error('The source offer directory already exists: ' + destination); } catch (error) { if (error.code !== 'ENOENT') throw error; }
	const {VERSION} = await import(pathToFileURL(resolve(root, 'version.mjs')).href);
	const {reads, files} = await generate(root);
	const paths = await readerPluginSources(root);
	const absent = reads.filter(path => !paths.includes(path));
	if (absent.length) throw new Error('Reader source selection lacks generated inputs: ' + absent.join(', ') + '; add their source owners to readerPluginSources');
	const sources = [], bodies = new Map();
	for (const path of paths) {
		const full = resolve(root, path);
		if (!(await lstat(full)).isFile()) throw new Error('A source offer file is not a regular file: ' + path);
		const bytes = await readFile(full), strip = stripperFor(path);
		bodies.set(path, strip ? Buffer.from(strip(bytes.toString('utf8'))) : bytes);
		sources.push({path, ...identity(bodies.get(path))});
	}
	const outputs = Object.fromEntries(Object.entries(files).sort(([a], [b]) => a.localeCompare(b)).map(([file, bytes]) => [file, identity(bytes)]));
	const manifest = {schema: 'rapier-reader-plugin-source/1', version: VERSION, sources, outputs};
	for (const {path} of sources) {
		await mkdir(dirname(resolve(destination, path)), {recursive: true});
		await writeFile(resolve(destination, path), bodies.get(path), {flag: 'wx'});
	}
	await writeFile(resolve(destination, MANIFEST), JSON.stringify(manifest, null, 2) + '\n', {flag: 'wx'});
	const proof = await mkdtemp(resolve(tmpdir(), 'rapier-reader-offer-build-'));
	try {
		execFileSync(process.execPath, ['tools/reader-plugin-build.mjs', '--manifest', MANIFEST, '--out', resolve(proof, 'out')], {cwd: destination, stdio: ['ignore', 'ignore', 'inherit']});
	} finally { await rm(proof, {recursive: true, force: true}); }
	return {out: destination, version: VERSION, files: sources.length + 1, bytes: sources.reduce((sum, row) => sum + row.bytes, 0), reads: reads.length, outputs};
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	console.log(JSON.stringify(await writePluginOffer({out: process.argv[2]}), null, 2));
}

#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
import {cp, mkdir, mkdtemp, readFile, rename, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {createHash, randomBytes} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {digestRecords, treeDigest} from './release-digest.mjs';
import {inlineParts} from './parts.mjs';
import {PUBLIC_TEST_FILES} from './public-tests.mjs';
import {codeIdentity} from './build-cache.mjs';
import {pluginPackFiles} from './stage-plugin-pack.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sha = async p => createHash('sha256').update(await readFile(p)).digest('hex');
export const ticketPath = out => out.replace(/\/+$/, '') + '.proof.json';
const stagedAt = (out, file) => join(out, ['sw.js', 'AGENT-TOOLS.json', 'rapier-bench.html'].includes(file) ? 'site' : '', file);

export async function proofToolchain() {
	return {node: process.versions, executable: await sha(process.execPath), platform: process.platform, arch: process.arch,
		proof: await codeIdentity([import.meta.url])};
}

const proofInputs = async out => ({
	docs: await treeDigest(join(out, 'docs')),
	tests: await Promise.all([...PUBLIC_TEST_FILES].sort().map(async path => [path, await sha(join(repo, path))])),
});

export async function seedPinnedDependencies(files, cache, destination, {sourceRoot} = {}) {
	let copied = 0;
	for (const file of files) {
		const pdfFallback = sourceRoot && file.id === 'rapier-pdf-rapier-pdf-reader.mjs' &&
			file.path?.endsWith('/interchange/pdf-reader.mjs') &&
			/\/pdfjs-dist-[0-9.]+\/rapier-pdf-reader-[a-f0-9]{16}\.mjs$/.test(file.url || '');
		if ((file.path && !pdfFallback) || !/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(file.id) || !Number.isSafeInteger(file.bytes) || file.bytes < 0 || !file.sri) continue;
		const bytes = await readFile(pdfFallback ? join(sourceRoot, 'interchange/pdf-reader.mjs') : join(cache, file.id)).catch(error => {
			if (error.code === 'ENOENT') return null;
			throw error;
		});
		if (!bytes || bytes.length !== file.bytes || createHash('sha384').update(bytes).digest('base64') !== file.sri) continue;
		await mkdir(destination, {recursive: true});
		await writeFile(join(destination, file.id), bytes, {flag: 'wx'});
		copied++;
	}
	return copied;
}

export async function proveRebuild({out, ticket, proofCache, packCache = null}) {
	const {source, settings, expected} = ticket;
	if (await treeDigest(join(out, 'src')) !== source) throw new Error('refused: the staged source is not the source this proof was ticketed for');
	for (const [file, hash] of Object.entries(expected)) {
		if (await sha(stagedAt(out, file)) !== hash) throw new Error('refused: ' + file + ' is not the staged output this proof was ticketed for');
	}
	const toolchain = await proofToolchain(), inputs = await proofInputs(out);
	const key = digestRecords({source, toolchain, settings, expected, inputs});
	const cacheFile = join(proofCache, key + '.json');
	const cached = await readFile(cacheFile, 'utf8').then(JSON.parse).catch(() => null);
	let unchecked, rebuildProof;
	if (cached?.key === key && digestRecords({source: cached.source, toolchain: cached.toolchain, settings: cached.settings, expected: cached.expected, inputs: cached.inputs}) === key &&
		cached.proved === expected['rapier.html'] && Array.isArray(cached.unchecked) && cached.unchecked.every(value => typeof value === 'string') &&
		cached.checksum === digestRecords({key, proved: cached.proved, unchecked: cached.unchecked})) {
		unchecked = cached.unchecked;
		rebuildProof = {key, cached: true};
	} else {
		const scratch = await mkdtemp(join(tmpdir(), 'rapier-public-proof-'));
		try {
			const buildRoot = join(scratch, 'src');
			await cp(join(out, 'docs'), join(scratch, 'docs'), {recursive: true});
			await cp(join(out, 'src'), buildRoot, {recursive: true});
			if (await treeDigest(join(scratch, 'docs')) !== inputs.docs) throw new Error('refused: public docs changed while making their rebuild copy');
			if (await treeDigest(buildRoot) !== source) throw new Error('refused: public source changed while making its rebuild copy');
			await seedPinnedDependencies(await pluginPackFiles({root: buildRoot}), join(repo, 'dist/plugin-cache'), join(buildRoot, 'dist/plugin-cache'), {sourceRoot: repo});
			for (const [rel, hash] of inputs.tests) {
				await mkdir(dirname(join(buildRoot, rel)), {recursive: true});
				await cp(join(repo, rel), join(buildRoot, rel));
				if (await sha(join(buildRoot, rel)) !== hash) throw new Error('refused: a source check changed while making its rebuild copy: ' + rel);
			}
			const env = {...process.env, NODE_PATH: '', NODE_OPTIONS: '', RAPIER_READER_SIZES: ''};
			delete env.NODE_TEST_CONTEXT;
			if (packCache) env.RAPIER_PACK_CACHE = packCache;
			execFileSync(process.execPath, ['--test', 'tools/test-public.mjs'], {cwd: buildRoot, env, timeout: 900_000, stdio: 'inherit'});
			for (const profile of settings.profiles) execFileSync(process.execPath, ['tools/build.mjs'], {
				cwd: buildRoot, env: {...env, RAPIER_PROFILE: profile}, stdio: ['ignore', 'ignore', 'inherit'],
			});
			unchecked = JSON.parse(await readFile(join(buildRoot, 'dist/BUILD.json'), 'utf8')).unchecked;
			if (!Array.isArray(unchecked) || !unchecked.every(value => typeof value === 'string')) throw new Error('refused: the public rebuild has no valid checked-scope report');
			for (const [file, hash] of Object.entries(expected)) {
				if (await sha(join(buildRoot, file)) !== hash) throw new Error('refused: public source rebuilt a different ' + file + '; rebuild the profiles, full last, before staging');
			}
			const rebuilt = JSON.parse(await readFile(join(buildRoot, 'dist/BUILD.json'), 'utf8'));
			const rebuiltPage = await readFile(join(buildRoot, 'rapier.html'), 'utf8');
			const rebuiltParts = [];
			for (const part of rebuilt.profiles?.full?.parts || []) {
				const body = await readFile(join(buildRoot, 'parts', part.file));
				if (body.length !== part.bytes) throw new Error('refused: the rebuilt part ' + part.file + ' does not match its receipt');
				rebuiltParts.push({id: part.id, body: body.toString('utf8')});
			}
			const editorEmbed = createHash('sha256').update(inlineParts(rebuiltPage, rebuiltParts)).digest('hex');
			if (editorEmbed !== settings.editorEmbedSha256) throw new Error('refused: public source rebuilt a different editor embed; rebuild the profiles, full last, before staging');
			if (await treeDigest(join(out, 'src')) !== source) throw new Error('refused: staged source changed during its rebuild proof');
			await mkdir(proofCache, {recursive: true});
			const temporary = cacheFile + '.' + randomBytes(8).toString('hex') + '.tmp';
			try {
				await writeFile(temporary, JSON.stringify({key, source, toolchain, settings, expected, inputs, proved: expected['rapier.html'], unchecked,
					checksum: digestRecords({key, proved: expected['rapier.html'], unchecked})}) + '\n', {flag: 'wx'});
				await rename(temporary, cacheFile);
			} finally { await rm(temporary, {force: true}); }
			rebuildProof = {key, cached: false};
		} finally { await rm(scratch, {recursive: true, force: true}); }
	}
	if (await treeDigest(join(out, 'src')) !== source) throw new Error('refused: staged source changed during its rebuild proof');
	for (const [file, hash] of Object.entries(expected)) {
		if (await sha(stagedAt(out, file)) !== hash) throw new Error('refused: a staged output changed during its rebuild proof: ' + file);
	}
	if (digestRecords(await proofInputs(out)) !== digestRecords(inputs)) throw new Error('refused: public docs or source checks changed during their rebuild proof');
	return {unchecked, rebuildProof, proved: expected['rapier.html']};
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	try {
		const stage = process.argv[2];
		if (!stage || process.argv.length !== 3) throw new Error('usage: node tools/public-rebuild-proof.mjs <stage>');
		const out = resolve(stage), cache = resolve(repo, process.env.RAPIER_PUBLIC_PROOF_CACHE || 'dist/public-proof');
		if (cache === out || cache.startsWith(out + '/') || out.startsWith(cache + '/')) throw new Error('refused: the proof cache must be separate from the staged tree');
		const ticket = JSON.parse(await readFile(ticketPath(out), 'utf8'));
		const {unchecked, rebuildProof, proved} = await proveRebuild({out, ticket, proofCache: cache,
			packCache: process.env.RAPIER_PACK_CACHE ? resolve(repo, process.env.RAPIER_PACK_CACHE) : null});
		console.log(JSON.stringify({proved: proved.slice(0, 16), rebuildProof, unchecked}, null, 1));
	} catch (error) { console.error('PUBLIC REBUILD PROOF FAILED: ' + error.message); process.exitCode = 1; }
}

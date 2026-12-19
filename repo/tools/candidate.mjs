import {mkdir, cp, rm, readFile, writeFile, rename} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {resolve, dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {freezeSourceFromCommit, freezeDocsFromCommit, sha256File} from './candidate-source.mjs';
import {ARTIFACT_CHECKS, checkReleaseGate} from './release-gate.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const docsDir = resolve(root, '../docs');
const WITNESS_LOCK = '/tmp/claude-0/witness.lock';
const DEFAULT_SHARDS = 2;

const HELP = `node tools/candidate.mjs [--commit <ref>] [--shards N] [--skip-sweep] [--names <witness>...]

Freezes source at a git commit (HEAD if --commit is omitted), never the live working tree,
builds both profiles inside an isolated copy, runs the headless contract
gate and the browser sweep against that frozen copy, and admits or refuses the result. See the
comment block at the top of this file for the full contract.`;

function run(cmd, args, opts) {
	const r = spawnSync(cmd, args, {stdio: 'inherit', ...opts});
	if (r.error) throw r.error;
	return r.status === 0;
}

function log(msg) { console.log('[candidate] ' + msg); }

async function main() {
	const args = process.argv.slice(2);
	if (args.includes('--help') || args.includes('-h')) { console.log(HELP); return; }
	const skipSweep = args.includes('--skip-sweep');
	const commitIdx = args.indexOf('--commit');
	const commitRef = commitIdx >= 0 ? args[commitIdx + 1] : 'HEAD';
	if (commitIdx >= 0 && !commitRef) { console.error('[candidate] --commit requires a ref'); process.exit(2); }
	const namesIdx = args.indexOf('--names');
	const shardsIdx = args.indexOf('--shards');
	let sweepNames = namesIdx >= 0 ? args.slice(namesIdx + 1) : [];
	sweepNames = sweepNames.filter((a) => !a.startsWith('--'));
	let shards = DEFAULT_SHARDS;
	if (shardsIdx >= 0) {
		const raw = args[shardsIdx + 1];
		shards = Number(raw);
		if (!Number.isInteger(shards) || shards < 1) { console.error('[candidate] --shards requires a positive integer'); process.exit(2); }
		if (namesIdx >= 0 && shardsIdx > namesIdx) sweepNames = sweepNames.filter((a) => a !== raw);
	}

	let before, candidateRoot, copyRoot;
	log(`freezing source at commit ${commitRef} (git show, never the working tree)...`);
	const tmpDir = resolve(root, 'dist/candidate', `.tmp-freeze-${process.pid}-${Date.now()}`);
	await mkdir(tmpDir, {recursive: true});
	before = await freezeSourceFromCommit(root, commitRef, tmpDir);
	log(`source digest ${before.digest} over ${before.files} files (commit ${before.commit})`);
	candidateRoot = resolve(root, 'dist/candidate', before.digest);
	copyRoot = join(candidateRoot, 'repo');
	if (existsSync(candidateRoot)) {
		log('candidate directory already exists for this exact source digest; reusing it (rm -rf it first to force a clean rebuild)');
		await rm(tmpDir, {recursive: true, force: true});
	} else {
		await mkdir(candidateRoot, {recursive: true});
		await rename(tmpDir, copyRoot);
		log(`froze ${before.files} authored files from commit ${before.commit} into the isolated candidate directory (dist/candidate/${before.digest}/repo) -- the working tree is free to change now`);
	}
	if (!existsSync(join(candidateRoot, 'docs'))) {
		const docs = await freezeDocsFromCommit(root, commitRef, join(candidateRoot, 'docs'));
		log(`froze ${docs.files} documents from commit ${docs.commit} beside the source (dist/candidate/${before.digest}/docs), outside the source digest`);
	}

	const buildEnv = {...process.env};
	delete buildEnv.RAPIER_PACK;

	log('building the reader inside the frozen copy (RAPIER_PROFILE=reader, Zopfli)...');
	const builtReader = run(process.execPath, ['tools/build.mjs'], {cwd: copyRoot, env: {...buildEnv, RAPIER_PROFILE: 'reader'}});
	if (!builtReader) { console.error('[candidate] reader build FAILED inside the frozen copy; refusing to proceed'); process.exit(1); }
	const readerReceipt = JSON.parse(await readFile(join(copyRoot, 'dist/BUILD.json'), 'utf8'));
	const readerDigest = await sha256File(join(copyRoot, 'rapier-reader.html'));
	if (readerReceipt.profiles?.reader?.sha256 !== readerDigest) throw new Error('internal: the reader build did not write a reader receipt');
	log(`reader ${readerDigest} (${readerReceipt.profiles.reader.bytes} bytes), built from this candidate's own source`);

	log('building the release packing inside the frozen copy (node tools/build.mjs, Zopfli, ~40s)...');
	const built = run(process.execPath, ['tools/build.mjs'], {cwd: copyRoot, env: buildEnv});
	if (!built) { console.error('[candidate] build FAILED inside the frozen copy; refusing to proceed'); process.exit(1); }

	const htmlPath = join(copyRoot, 'rapier.html');
	const htmlDigestAtBuild = await sha256File(htmlPath);
	const buildReceipt = JSON.parse(await readFile(join(copyRoot, 'dist/BUILD.json'), 'utf8'));
	if (buildReceipt.editor.sha256 !== htmlDigestAtBuild) throw new Error('internal: build.mjs\'s own receipt disagrees with a fresh hash of the file it just wrote');
	if (buildReceipt.mode !== 'release') { console.error(`[candidate] build.json mode is '${buildReceipt.mode}', not 'release' -- refusing to certify a development pack as a candidate`); process.exit(1); }
	log(`candidate HTML digest ${htmlDigestAtBuild} (${buildReceipt.editor.bytes} bytes), recorded before any test`);

	await writeFile(join(candidateRoot, 'candidate-manifest.json'), JSON.stringify({
		sourceDigest: before.digest, sourceFiles: before.files, sourceCommit: before.commit ?? null, htmlDigestAtBuild, builtAt: buildReceipt.builtAt,
		reader: {sha256: readerDigest, bytes: readerReceipt.profiles.reader.bytes},
		node: buildReceipt.node, toolchainCanonical: buildReceipt.toolchain?.canonical ?? null, release: buildReceipt.release,
	}, null, 2) + '\n');

	log('running the headless contract gate from the frozen source (node tools/qualify-headless.mjs)...');
	const qualified = run(process.execPath, ['tools/qualify-headless.mjs'], {cwd: copyRoot});
	if (!qualified) log('headless contract gate reported failures (see above); the browser stage will not start');


	log('running the shipped-artifact checks against the frozen candidate\'s own bytes (arrow two)...');
	const artifactChecks = ARTIFACT_CHECKS.map(([script, scriptArgs, label]) => {
		const ok = run(process.execPath, [script, ...scriptArgs], {cwd: copyRoot});
		log(`  ${ok ? 'green' : 'RED  '}  ${script} -- ${label}`);
		return {script, args: scriptArgs, label, ok};
	});
	const artifactOk = artifactChecks.every(row => row.ok);
	await writeFile(join(copyRoot, 'dist/artifact-checks.json'), JSON.stringify({
		artifact: 'rapier.html', sha256: htmlDigestAtBuild, bytes: buildReceipt.editor.bytes,
		scope: 'each check executes the built artifact; none reads the working tree',
		green: artifactOk, checks: artifactChecks,
	}, null, 2) + '\n');
	if (!artifactOk) log('shipped-artifact checks reported failures (see above); the browser stage will not start');

	if (!qualified || !artifactOk) {
		log('REFUSED before browser checks: repair the failed contract or package check above. Existing docs receipts are unchanged.');
		process.exitCode = 1;
		return;
	}

	let sweepOk = true;
	if (skipSweep) {
		log('SKIPPING the browser sweep (--skip-sweep): this candidate is NOT release-gate-complete. Development use only.');
	} else {
		log('running the browser sweep against the frozen candidate bytes (node tools/witness.mjs --candidate)...');
		log(`this is the exclusive Chromium harness, shared across lanes -- serialized through flock on ${process.env.RAPIER_WITNESS_LOCK || WITNESS_LOCK}, taken once for the whole sweep (never per shard), not a pgrep-then-launch race.`);
		log(`shards ${shards} (each Chromium serves the same frozen snapshot; digest checked before every witness on every shard and once at the end)`);
		const lock = process.env.RAPIER_WITNESS_LOCK || WITNESS_LOCK;
		await mkdir(dirname(lock), {recursive: true});
		if (!existsSync(lock)) await writeFile(lock, '');
		const witnessArgs = [lock, process.execPath, resolve(copyRoot, 'tools/witness.mjs'), '--candidate', copyRoot, '--shards', String(shards), ...sweepNames];
		const env = {...process.env, RAPIER_WITNESS_LOCKED: '1', RAPIER_WITNESS_LOCK: lock};
		sweepOk = run('flock', witnessArgs, {cwd: copyRoot, env});
		if (!sweepOk) log('browser sweep reported failures (see above); the browser stage will not start');
	}

	const htmlDigestFinal = await sha256File(htmlPath);
	if (htmlDigestFinal !== htmlDigestAtBuild) {
		console.error(`[candidate] REFUSED: the candidate HTML changed after it was built (built ${htmlDigestAtBuild}, now ${htmlDigestFinal}) -- something wrote into the isolated candidate directory during this run`);
		process.exit(1);
	}

	const receiptsDir = join(candidateRoot, 'receipts');
	await mkdir(receiptsDir, {recursive: true});
	await cp(join(copyRoot, 'dist/BUILD.json'), join(receiptsDir, 'build.json'));
	await cp(join(copyRoot, 'dist/qualify.json'), join(receiptsDir, 'qualify.json'));
	await cp(join(copyRoot, 'dist/artifact-checks.json'), join(receiptsDir, 'artifact-checks.json'));
	const witnessSrc = join(copyRoot, 'dist/witness/witness.json');
	let witnessPresent = existsSync(witnessSrc);
	if (witnessPresent) await cp(witnessSrc, join(receiptsDir, 'witness.json'));

	const gate = checkReleaseGate(receiptsDir);
	const admitted = qualified && artifactOk && sweepOk && !skipSweep && gate.ok;
	const refusal = [...gate.problems];
	if (!qualified) refusal.push('the headless command failed in this run');
	if (!artifactOk) refusal.push('the shipped-artifact checks failed in this run');
	if (!sweepOk) refusal.push('the browser sweep failed in this run');
	if (skipSweep) refusal.push('the browser sweep was skipped in this run');

	console.log('\n' + '='.repeat(72));
	console.log(`candidate ${before.digest}`);
	console.log(`  source: ${before.files} authored files, digest ${before.digest}, commit ${before.commit}`);
	console.log(`  html:   ${buildReceipt.editor.bytes} bytes, digest ${htmlDigestAtBuild} (unchanged at end: ${htmlDigestFinal === htmlDigestAtBuild})`);
	console.log(`  build mode: ${buildReceipt.mode}, packing: ${buildReceipt.packing}, node: ${buildReceipt.node}${buildReceipt.toolchain?.canonical ? '' : ' (NON-CANONICAL Node)'}`);
	console.log(`  qualify-headless: ${qualified ? 'green' : 'RED'}`);
	console.log(`  shipped-artifact checks: ${artifactOk ? 'green' : 'RED -- ' + artifactChecks.filter(row => !row.ok).map(row => row.script).join(', ')}`);
	console.log(`  browser sweep: ${skipSweep ? 'SKIPPED (--skip-sweep; not release-gate-complete)' : (sweepOk ? 'green' : 'RED') + (witnessPresent ? '' : ' (no witness.json produced)')}`);
	console.log(admitted ? '  release gate: ADMITS this candidate' : '  release gate: REFUSES this candidate --\n    ' + refusal.join('\n    '));
	console.log('='.repeat(72));

	if (admitted) {
		log('gate admitted; copying receipts to docs/ (the location tools/check-docs.mjs and tools/release-truth.mjs already read)');
		await mkdir(docsDir, {recursive: true});
		await cp(join(receiptsDir, 'build.json'), join(docsDir, 'build.json'));
		await cp(join(receiptsDir, 'qualify.json'), join(docsDir, 'qualify.json'));
		await cp(join(receiptsDir, 'artifact-checks.json'), join(docsDir, 'artifact-checks.json'));
		await cp(join(receiptsDir, 'witness.json'), join(docsDir, 'witness.json'));
		await cp(join(candidateRoot, 'candidate-manifest.json'), join(docsDir, 'candidate.json'));
		log('checking the working tree\'s own rapier.html against the receipts just promoted...');
		const treeMatches = run(process.execPath, ['tools/check-tree-artifact.mjs'], {cwd: root});
		if (!treeMatches) log('the working tree ships a DIFFERENT rapier.html from the one just certified. The candidate is fine; the tree is not it. Rebuild the tree or copy the candidate\'s artifact before anything reads docs/release.md as describing what is here.');
	} else {
		log('gate refused; docs/ receipts left untouched (never hand-edit a hash to make a refused candidate look admitted)');
	}

	process.exitCode = admitted ? 0 : 1;
}

main().catch((e) => { console.error(e); process.exit(1); });

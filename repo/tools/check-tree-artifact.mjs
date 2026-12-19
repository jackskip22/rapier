import {readFileSync, existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {resolve, dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (n, d) => process.argv.find(a => a.startsWith('--' + n + '='))?.slice(n.length + 3) ?? d;
const asJson = process.argv.includes('--json');
const DOCS = resolve(ROOT, arg('docs', '../docs'));

const readJson = p => (existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null);
const onDisk = rel => {
	const p = join(ROOT, rel);
	if (!existsSync(p)) return null;
	const bytes = readFileSync(p);
	return {path: rel, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex')};
};

const build = readJson(join(DOCS, 'build.json'));
const witness = readJson(join(DOCS, 'witness.json'));
const candidate = readJson(join(DOCS, 'candidate.json'));
const artifacts = ['rapier.html'].map(onDisk).filter(Boolean);
const claim = (source, data, expectedPath) => data && {source, ...data, expectedPath};
const claims = [
	claim('docs/build.json (editor)', build?.editor, 'rapier.html'),
	claim('docs/build.json (profiles.full)', build?.profiles?.full, 'rapier.html'),
	claim('docs/witness.json (the page the sweep served)', witness?.html && {...witness.html, ranAt: witness.ranAt}, 'rapier.html'),
	claim('docs/candidate.json (full)', candidate?.htmlDigestAtBuild ? {sha256: candidate.htmlDigestAtBuild} : candidate?.html, 'rapier.html'),
].filter(c => c && c.sha256);
const rows = claims.map(c => {
	const artifact = artifacts.find(a => a.path === c.expectedPath);
	const match = artifact && artifact.sha256 === c.sha256 && (c.bytes == null || artifact.bytes === c.bytes);
	return {...c, matches: match ? artifact.path : null,
		drift: match ? 0 : artifact && c.bytes != null ? artifact.bytes - c.bytes : null};
});
const unmatched = rows.filter(r => !r.matches);
const unclaimed = artifacts.filter(a => !rows.some(r => r.expectedPath === a.path));
const ok = artifacts.some(a => a.path === 'rapier.html') && claims.length > 0 && unmatched.length === 0 && unclaimed.length === 0;

if (asJson) {
	console.log(JSON.stringify({green: ok, artifacts, claims: rows, unmatched: unmatched.length, unclaimed}, null, 2));
} else {
	console.log('the artifact in this tree, against every receipt beside it\n');
	for (const a of artifacts) console.log(`  ON DISK   ${a.path.padEnd(38)} ${String(a.bytes).padStart(9)} bytes  ${a.sha256.slice(0, 16)}`);
	console.log('');
	if (!claims.length) {
		console.log('  no receipt in ' + DOCS + ' names a page at all, so nothing here can be checked.');
	}
	for (const r of rows) {
		const state = r.matches ? 'matches ' + r.matches : 'NO MATCH IN THIS TREE';
		console.log(`  ${r.matches ? 'ok  ' : 'RED '}  ${r.source}`);
		console.log(`        ${String(r.bytes ?? '—').padStart(9)} bytes  ${r.sha256.slice(0, 16)}  ${state}` +
			(r.ranAt ? `  (run ${r.ranAt})` : '') +
			(r.drift ? `  -- the tree's page is ${r.drift > 0 ? '+' : ''}${r.drift} bytes` : ''));
	}
	for (const a of unclaimed) console.log('  RED  no receipt names ' + a.path);
	console.log('');
	console.log(ok
		? '  green: every checked receipt matches its named artifact in this tree.'
		: '  RED: this tree ships a rapier.html that no receipt beside it describes. Any number read\n' +
		  '  out of those receipts -- size, witness verdicts, "release truth" -- is about a different\n' +
		  '  page. Rebuild the receipts, or say so in the same breath as the numbers.');
}
process.exitCode = ok ? 0 : 1;

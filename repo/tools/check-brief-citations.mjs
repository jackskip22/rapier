import {readFileSync, readdirSync, existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {join, resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name, fallback) => (process.argv.find(a => a.startsWith('--' + name + '='))?.slice(name.length + 3)) ?? fallback;
const asJson = process.argv.includes('--json');

const briefPath = resolve(ROOT, arg('brief', '../docs/notes-owner.md'));
const receiptPath = resolve(ROOT, arg('receipt', '../docs/witness.json'));
if (!existsSync(briefPath)) { console.error('no brief at ' + briefPath); process.exit(2); }
if (!existsSync(receiptPath)) { console.error('no receipt at ' + receiptPath); process.exit(2); }

const brief = readFileSync(briefPath, 'utf8');
const receipt = JSON.parse(readFileSync(receiptPath, 'utf8'));
const verdicts = new Map((receipt.results || []).map(r => [r.name, r]));

const artifactPath = resolve(ROOT, arg('html', 'rapier.html'));
const currentSha256 = existsSync(artifactPath) ? createHash('sha256').update(readFileSync(artifactPath)).digest('hex') : null;
const receiptSha256 = receipt.html && typeof receipt.html === 'object' ? receipt.html.sha256 || null : null;
const artifactMatch = currentSha256 && receiptSha256 ? currentSha256 === receiptSha256 : null;

const dir = join(ROOT, 'tools/witnesses');
const witnesses = new Set(readdirSync(dir).filter(f => f.endsWith('.mjs') && !f.startsWith('_')).map(f => f.slice(0, -4)));
const helpers = new Set(readdirSync(dir).filter(f => f.endsWith('.mjs') && f.startsWith('_')).map(f => f.slice(0, -4)));

const lines = brief.split('\n');
const claimOf = line => {
	const cells = line.split('|').map(c => c.trim()).filter(Boolean);
	const first = cells.findIndex(c => c && !/^\**\d+\**$/.test(c));
	return (cells[first === -1 ? 0 : first] || line).replace(/\*\*/g, '').replace(/`/g, '').trim().slice(0, 120);
};

const cited = [];
lines.forEach((line, i) => {
	const onLine = new Set();
	for (const [, explicit, name] of line.matchAll(/`(witness:)?([_a-z0-9][_a-z0-9-]*)`/g)) {
		if (!explicit && !witnesses.has(name) && !helpers.has(name) && !verdicts.has(name)) continue;
		if (onLine.has(name)) continue;
		onLine.add(name);
		const row = verdicts.get(name), helper = helpers.has(name);
		cited.push({name, line: i + 1, claim: claimOf(line),
			kind: helper ? 'helper' : 'witness', current: witnesses.has(name),
			verdict: helper ? 'helper (not a sweep row)' : (row ? row.verdict : 'missing'),
			detail: row ? String(row.detail || '').slice(0, 200) : ''});
	}
});
const rows = cited.filter(r => r.kind === 'witness');
const notPassing = rows.filter(r => r.verdict !== 'pass');
const notExecuted = rows.filter(r => ['skip', 'inapplicable', 'missing'].includes(r.verdict));
const report = {brief: briefPath, receipt: receiptPath, ranAt: receipt.ranAt ?? null,
	html: receipt.html ?? null, currentArtifact: {path: artifactPath, sha256: currentSha256, matchesReceipt: artifactMatch},
	cited: cited.length, witnessCitations: rows.length, distinctWitnesses: new Set(rows.map(r => r.name)).size,
	notPassing: notPassing.length, notExecuted: notExecuted.length, rows: cited};

if (asJson) console.log(JSON.stringify(report, null, 2));
else {
	console.log('Brief citations against the recorded receipt (' + (receipt.ranAt || 'undated') + ').');
	console.log('Current artifact vs receipt: ' + (artifactMatch === true ? 'MATCH'
		: artifactMatch === false ? 'DIFFERENT -- not evidence for current bytes (receipt ' + (receipt.html.bytes ?? '?') + ' B '
			+ receiptSha256.slice(0, 16) + ', on disk ' + readFileSync(artifactPath).length + ' B ' + currentSha256.slice(0, 16)
			+ '; tools/check-tree-artifact.mjs owns this)'
		: 'UNVERIFIED') + '.');
	console.log(rows.length + ' witness citations (' + report.distinctWitnesses + ' distinct); ' +
		notPassing.length + ' not passing, including ' + notExecuted.length + ' not executed/missing.');
	for (const r of notPassing) {
		console.log('  brief line ' + r.line + ' ' + r.name + ': ' + String(r.verdict).toUpperCase());
		console.log('    claims: ' + r.claim);
		if (r.detail) console.log('    row says: ' + r.detail);
	}
	for (const r of cited.filter(r => r.kind === 'helper')) console.log('  line ' + r.line + ' ' + r.name + ': HELPER, not execution evidence.');
	for (const r of rows.filter(r => !r.current)) console.log('  line ' + r.line + ' ' + r.name + ': no current witness file.');
	if (!rows.length) console.log('No witness citations found; no green claim can be made.');
	else if (!notPassing.length) console.log('All cited witnesses passed IN THIS RECEIPT; this is not a new run.');
	if (rows.some(r => r.verdict === 'missing')) console.log('Missing names have no evidence in this receipt; why they are missing is unknown.');
	console.log('Informational only. A red row may be a stale witness or a product defect; neither skipped nor missing is a pass.');
}
process.exitCode = 0;

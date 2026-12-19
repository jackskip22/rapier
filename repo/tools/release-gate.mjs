import {readFileSync, readdirSync, existsSync} from 'node:fs';
import {resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {QUALIFY_SUITE_SCRIPTS} from './qualify-headless.mjs';
import {WITNESSES} from './verification.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const readJson = path => existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null;

export function witnessManifest() {
	return [...WITNESSES];
}

export function qualifySuiteManifest() {
	return [...QUALIFY_SUITE_SCRIPTS].sort();
}

export const ARTIFACT_CHECKS = [
	['tools/check-shipped-capabilities.mjs', ['.'], 'every published capability is actually bundled'],
	['tools/check-offline-install.mjs', ['.'], 'sw.js\'s install handler with a cache write failing'],
	['tools/check-plugin.mjs', [], 'the plugin manifest, the door and the skills agree with the release'],
	['tools/check-welcome-current.mjs', ['.'], 'the page\'s welcome is this tree\'s welcome, headed by this release'],
];

export function websiteProSwitchProblem(sourceRoot = root) {
	let config, checkout;
	try { config = readFileSync(resolve(sourceRoot, 'notes/sync-config.mjs'), 'utf8'); } catch { return 'notes/sync-config.mjs is missing, so WEB_SYNC_PRO cannot be read'; }
	const switches = [...config.matchAll(/^export const WEB_SYNC_PRO = (true|false);$/gm)];
	if (switches.length !== 1) return 'notes/sync-config.mjs must state WEB_SYNC_PRO exactly once as true or false';
	if (switches[0][1] === 'false') return null;
	try { checkout = JSON.parse(readFileSync(resolve(sourceRoot, 'pro-checkout.json'), 'utf8')); } catch { return 'WEB_SYNC_PRO is on but pro-checkout.json is missing or unreadable'; }
	if (!checkout?.pro || typeof checkout.publicKey !== 'string' || !checkout.publicKey) {
		return 'WEB_SYNC_PRO is on with no Pro checkout in pro-checkout.json: a gray Sync option would open nothing';
	}
	return null;
}

export function checkReleaseGate(docsDir, {sourceRoot = root} = {}) {
	const problems = [];
	const proSwitch = websiteProSwitchProblem(sourceRoot);
	if (proSwitch) problems.push(proSwitch);
	const build = readJson(resolve(docsDir, 'build.json'));
	const witness = readJson(resolve(docsDir, 'witness.json'));
	const qualify = readJson(resolve(docsDir, 'qualify.json'));
	const artifacts = readJson(resolve(docsDir, 'artifact-checks.json'));
	if (!build) problems.push('build.json is missing');
	if (!witness) problems.push('witness.json is missing');
	if (!qualify) problems.push('qualify.json is missing');
	if (!artifacts) problems.push('artifact-checks.json is missing');
	if (problems.length) return {ok: false, problems};

	const manifest = witnessManifest();
	const results = Array.isArray(witness.results) ? witness.results : [];
	const byName = new Map(results.map(row => [row.name, row]));
	const missing = manifest.filter(name => !byName.has(name));
	if (missing.length) {
		problems.push(`witness.json is missing ${missing.length} of ${manifest.length} witness(es) under tools/witnesses/: ${missing.slice(0, 6).join(', ')}${missing.length > 6 ? ', ...' : ''}`);
	}
	const notPassing = manifest.map(name => byName.get(name)).filter(row => row && row.verdict !== 'pass' && row.verdict !== 'inapplicable');
	if (notPassing.length) {
		problems.push(`${notPassing.length} witness(es) in witness.json did not pass: ${notPassing.slice(0, 6).map(row => row.name + ' (' + row.verdict + ')').join(', ')}${notPassing.length > 6 ? ', ...' : ''}`);
	}
	const unexplainedInapplicable = manifest.map(name => byName.get(name)).filter(row => row && row.verdict === 'inapplicable' && !String(row.detail || '').trim());
	if (unexplainedInapplicable.length) {
		problems.push(`${unexplainedInapplicable.length} witness(es) marked inapplicable with no reason recorded: ${unexplainedInapplicable.slice(0, 6).map(row => row.name).join(', ')}`);
	}

	const suiteManifest = qualifySuiteManifest();
	const suites = Array.isArray(qualify.suites) ? qualify.suites : [];
	const suiteByScript = new Map(suites.map(row => [row.script, row]));
	const missingSuites = suiteManifest.filter(script => !suiteByScript.has(script));
	if (missingSuites.length) {
		problems.push(`qualify.json is missing ${missingSuites.length} of ${suiteManifest.length} canonical suite(s): ${missingSuites.join(', ')}`);
	}
	const failedSuites = suiteManifest.map(script => suiteByScript.get(script)).filter(row => row && row.ok !== true);
	if (failedSuites.length) {
		problems.push(`qualify.json names ${failedSuites.length} suite(s) that did not pass (ok:true required): ${failedSuites.map(row => row.script).join(', ')}${qualify.green ? ' (qualify.json.green was true regardless -- not trusted)' : ''}`);
	}
	if (qualify.green !== (missingSuites.length === 0 && failedSuites.length === 0)) {
		problems.push(`qualify.json.green (${qualify.green}) disagrees with its own suites array; the suites array is what this gate trusts`);
	}
	if (!qualify.build || !qualify.build.sha256 || !qualify.build.release) {
		problems.push('qualify.json carries no build identity -- re-run node tools/qualify-headless.mjs after node tools/build.mjs');
	} else {
		if (build.editor && qualify.build.sha256 !== build.editor.sha256) {
			problems.push('qualify.json was run against a different rapier.html than build.json (sha256 differs)');
		}
		if (qualify.build.release !== build.release) {
			problems.push(`qualify.json names release ${qualify.build.release}, build.json names ${build.release}`);
		}
	}

	const checks = Array.isArray(artifacts.checks) ? artifacts.checks : [];
	let artifactRowsOk = checks.length === ARTIFACT_CHECKS.length;
	for (const [script, args] of ARTIFACT_CHECKS) {
		const named = checks.filter(row => row && row.script === script);
		if (named.length !== 1 || named[0].ok !== true || JSON.stringify(named[0].args) !== JSON.stringify(args)) {
			artifactRowsOk = false;
			problems.push('artifact-checks.json requires one passing exact invocation of ' + script);
		}
	}
	if (!artifactRowsOk || artifacts.green !== true) problems.push('artifact-checks.json is not a complete green shipped-artifact receipt');
	if (artifacts.artifact !== 'rapier.html' || !build.editor?.sha256 || artifacts.sha256 !== build.editor.sha256 ||
		!Number.isSafeInteger(build.editor.bytes) || build.editor.bytes < 1 || artifacts.bytes !== build.editor.bytes) {
		problems.push('artifact-checks.json does not identify the exact rapier.html bytes in build.json');
	}

	if (!(witness.html && build.editor && witness.html.sha256 === build.editor.sha256)) {
		problems.push('witness.json was run against a different rapier.html than build.json (sha256 differs)');
	}

	if (build.packing !== 'zopfli') {
		problems.push(`build.json packing is '${build.packing}', not the release pack (zopfli)`);
	}
	if (build.mode !== 'release') {
		problems.push(`build.json mode is '${build.mode || 'unrecorded'}', not 'release'`);
	}

	const profile = build.profile;
	if (profile !== 'full') {
		problems.push(`build.json profile is '${profile}', not the release profile (full)`);
	}

	const records = build.profiles && typeof build.profiles === 'object' ? build.profiles : null;
	for (const name of ['full', 'reader']) {
		const record = records?.[name];
		if (!record || typeof record !== 'object') { problems.push(`build.json profiles.${name} is missing -- the release path builds the full page and the reader, each with its own record`); continue; }
		for (const field of ['builtAt', 'node', 'mode', 'packing']) if (typeof record[field] !== 'string') problems.push(`build.json profiles.${name} carries no ${field} of its own`);
		if (typeof record.mode === 'string' && record.mode !== 'release') problems.push(`build.json profiles.${name} mode is '${record.mode}', not 'release'`);
		if (typeof record.packing === 'string' && record.packing !== 'zopfli') problems.push(`build.json profiles.${name} packing is '${record.packing}', not the release pack (zopfli)`);
	}
	if (records?.full && build.editor && (records.full.sha256 !== build.editor.sha256 || records.full.bytes !== build.editor.bytes)) {
		problems.push('build.json profiles.full does not name the editor bytes the receipt names (sha256 or bytes differ)');
	}

	{
		let pin = null;
		try {
			pin = JSON.parse(readFileSync(resolve(root, 'tools/toolchain.json'), 'utf8')).chromium.product;
		} catch (e) {
			problems.push('tools/toolchain.json could not be read for the browser pin: ' + (e && e.message || e));
		}
		if (pin) {
			if (!witness.browser) {
				problems.push('browser is not the pin (witness.json carries no browser identity; pin ' + pin + ')');
			} else if (witness.browser !== pin) {
				problems.push('browser is not the pin (receipt ' + witness.browser + ', pin ' + pin + ')');
			}
			if (witness.shards && witness.shards.reports) {
				for (const [key, report] of Object.entries(witness.shards.reports)) {
					if (report && report.browser && report.browser !== pin) {
						problems.push('browser is not the pin (shard ' + key + ' ran ' + report.browser + ', pin ' + pin + ')');
					}
				}
			}
		}
	}

	const shards = witness.shards;
	if (!shards || typeof shards !== 'object' || Array.isArray(shards)) {
		problems.push('witness.json.shards is missing or not a shard record');
	} else {
		const count = shards.count;
		if (!Number.isInteger(count) || count < 1) {
			problems.push('witness.json.shards.count is missing or not a positive integer');
		} else {
			const assignments = shards.assignments && typeof shards.assignments === 'object' ? shards.assignments : {};
			const reports = shards.reports && typeof shards.reports === 'object' ? shards.reports : {};
			for (let i = 0; i < count; i++) {
				const key = String(i);
				const report = reports[key];
				if (!report || report.reported !== true) {
					problems.push(`a shard that never reported (shard ${i})`);
				}
			}
			const assigned = [];
			for (let i = 0; i < count; i++) {
				const list = assignments[String(i)];
				if (Array.isArray(list)) assigned.push(...list);
			}
			const resultNames = new Set(results.map(row => row.name));
			const missingFromResults = assigned.filter(name => !resultNames.has(name));
			if (missingFromResults.length) {
				problems.push(`missing one shard's results: ${missingFromResults.slice(0, 6).join(', ')}${missingFromResults.length > 6 ? ', ...' : ''}`);
			}
			const digests = [];
			for (let i = 0; i < count; i++) {
				const report = reports[String(i)];
				if (report && report.htmlSha256) digests.push(report.htmlSha256);
			}
			if (new Set(digests).size > 1) {
				problems.push('shards disagree on the frozen digest');
			}
			if (witness.html && witness.html.sha256 && digests.some(d => d !== witness.html.sha256)) {
				problems.push('shards disagree on the frozen digest (a shard htmlSha256 differs from witness.json.html.sha256)');
			}
		}
	}

	return {ok: problems.length === 0, problems};
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const docsDir = resolve(root, process.argv[2] || '../docs');
	const {ok, problems} = checkReleaseGate(docsDir);
	if (ok) console.log('release gate: admits this source/artifact pair (complete witness manifest, green headless receipt with matching build identity, matching HTML hash, release packing, full profile)');
	else console.log('release gate: REFUSES this source/artifact pair --\n  ' + problems.join('\n  '));
	process.exit(ok ? 0 : 1);
}

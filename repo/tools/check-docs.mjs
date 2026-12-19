import {readFileSync} from 'node:fs';
import {resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {VERSION} from '../version.mjs';
import {releaseTruth} from './release-truth.mjs';
import {checkReleaseGate} from './release-gate.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const docs = resolve(root, process.argv[2] || '../docs');
const release = process.env.RAPIER_RELEASE || '';
const failures = [];
const openWork = readFileSync(resolve(docs, 'open-work.md'), 'utf8');
const facts = releaseTruth(docs, release);
for (const [name, text] of [['open-work.md', openWork]]) {
	for (const line of text.split('\n')) {
		if (/witnesses[^.\n]{0,80}\bpass\b/i.test(line) && !/release\.md/.test(line) && !/(?:had|have) (?:passed|flaked)|passed alone|passed (?:in|on) R\d/.test(line)) failures.push('docs/' + name + ' claims a witness pass state by hand; release.md owns it: ' + line.slice(0, 120));
	}
}
for (const row of facts.witness.failed) if (!openWork.includes('`' + row.name + '`')) failures.push('docs/open-work.md does not name the not-passing witness `' + row.name + '`');

let buildProfile = 'unknown (docs/build.json missing or unreadable)';
try { buildProfile = JSON.parse(readFileSync(resolve(docs, 'build.json'), 'utf8')).profile || 'full'; } catch (_) {}
console.log('docs/build.json profile: ' + buildProfile);

const gate = checkReleaseGate(docs);
console.log(gate.ok
	? 'release gate: admits this source/artifact pair (complete witness manifest, green headless receipt with matching build identity, matching HTML hash, release packing, full profile)'
	: 'release gate: REFUSES this source/artifact pair --\n  ' + gate.problems.join('\n  '));
if (!gate.ok && release) failures.push('release mode (RAPIER_RELEASE=' + release + '): the release gate refused this source/artifact pair (see above) -- packaging is unconditional on it');

if (failures.length) { console.error(failures.join('\n')); process.exit(1); }
console.log('docs name release ' + VERSION + (release ? ' (' + release + ')' : '') + '; release.md written: ' + facts.witness.pass + '/' + facts.witness.total + ' witnesses');

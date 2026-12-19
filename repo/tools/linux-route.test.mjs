import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const rules = readFileSync(new URL('../_redirects', import.meta.url), 'utf8').split('\n').map(line => line.trim())
	.filter(line => line && !line.startsWith('#')).map(line => { const [from, to, status] = line.split(/\s+/); return {from, to, status: Number(status || 301)}; });
const LATEST = 'https://github.com/jackskip22/rapier/releases/latest/download/rapier-linux';

test('/linux, /linux/ and /rapier-linux send the Linux app from the latest release', () => {
	for (const from of ['/linux', '/linux/', '/rapier-linux']) {
		const rule = rules.find(r => r.from === from);
		assert.ok(rule, from + ' has a rule');
		assert.equal(rule.to, LATEST, from);
		assert.equal(rule.status, 302, from + ' redirects for now, never for good');
	}
});

test('the release attaches rapier-linux to the latest release, so the redirect lands on a file', () => {
	const workflow = readFileSync(new URL('../.github/release-tag-workflow.yml', import.meta.url), 'utf8');
	assert.match(workflow, /releases\/latest\/download\/rapier-linux always answers/);
	assert.match(workflow, /set -- "\$@" rapier-linux/);
});

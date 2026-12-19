// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {websiteProSwitchProblem} from './release-gate.mjs';

async function source({switchOn, checkout}) {
	const root = await mkdtemp(join(tmpdir(), 'rapier-release-sync-pro-'));
	await mkdir(join(root, 'notes'));
	await writeFile(join(root, 'notes/sync-config.mjs'), ` \nexport const WEB_SYNC_PRO = ${switchOn};\n`);
	if (checkout !== undefined) await writeFile(join(root, 'pro-checkout.json'), JSON.stringify(checkout, null, 2) + '\n');
	return root;
}
const configured = {pro: {link: 'https://buy.stripe.com/fixture'}, publicKey: 'fixture-public-key'};

test('a release with the Sync Pro switch on and a null checkout is refused', async () => {
	const root = await source({switchOn: true, checkout: {pro: null, publicKey: null}});
	try { assert.match(websiteProSwitchProblem(root) || '', /WEB_SYNC_PRO/); } finally { await rm(root, {recursive: true}); }
});

test('a release with the switch on and a checkout missing its public key is refused', async () => {
	const root = await source({switchOn: true, checkout: {pro: configured.pro, publicKey: null}});
	try { assert.match(websiteProSwitchProblem(root) || '', /WEB_SYNC_PRO/); } finally { await rm(root, {recursive: true}); }
});

test('the switch on with a configured checkout, or the switch off, is admitted', async () => {
	for (const [switchOn, checkout] of [[true, configured], [false, {pro: null, publicKey: null}], [false, configured]]) {
		const root = await source({switchOn, checkout});
		try { assert.equal(websiteProSwitchProblem(root), null, JSON.stringify({switchOn, checkout})); } finally { await rm(root, {recursive: true}); }
	}
});

test('an unreadable switch or a missing checkout is refused, never admitted', async () => {
	const missing = await source({switchOn: true, checkout: undefined});
	try { assert.match(websiteProSwitchProblem(missing) || '', /pro-checkout\.json/); } finally { await rm(missing, {recursive: true}); }
	const root = await mkdtemp(join(tmpdir(), 'rapier-release-sync-pro-'));
	try {
		await mkdir(join(root, 'notes'));
		await writeFile(join(root, 'notes/sync-config.mjs'), 'export const SOMETHING_ELSE = true;\n');
		await writeFile(join(root, 'pro-checkout.json'), JSON.stringify(configured));
		assert.match(websiteProSwitchProblem(root) || '', /WEB_SYNC_PRO/);
	} finally { await rm(root, {recursive: true}); }
});

test('this tree as committed is admitted', async () => {
	assert.equal(websiteProSwitchProblem(new URL('..', import.meta.url).pathname), null);
});

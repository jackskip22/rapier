// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import * as Api from '../notes/sync-api.mjs';
import {owned, memoryDevice, pendingStorage} from './witnesses/_notes-rig.mjs';
import {gitServer} from './witnesses/_sync-plain-github-server.mjs';

const REG = {github: {on: true, clientId: 'Iv23liOJVS6E01tCaN5Y', appSlug: 'rapier-sync', redirectUri: 'https://rapier.website/sync/github'}};
const LISTED = Object.keys(Api.PROVIDERS).map(id => ({id, ready: true}));

function makeGitHubAuthWorld(git, {installedInitially = true} = {}) {
	let installed = installedInitially, seq = 0;
	const codes = new Map();
	return {
		isInstalled: () => installed,
		authorize(urlStr) {
			const u = new URL(urlStr);
			if (u.pathname === '/apps/rapier-sync/installations/new') {
				if (installed) {
					return 'https://github.com/settings/installations/45';
				}
				installed = true;
				return `https://rapier.website/sync/github?installation_id=45&setup_action=install&state=${encodeURIComponent(u.searchParams.get('state'))}`;
			}
			assert.equal(u.pathname, '/login/oauth/authorize');
			const code = 'code_' + (++seq);
			codes.set(code, u.searchParams.get('code_challenge'));
			return `https://rapier.website/sync/github?code=${code}&state=${encodeURIComponent(u.searchParams.get('state'))}`;
		},
		async fetch(input, init = {}) {
			const u = new URL(String(input));
			if (u.href === 'https://rapier.website/api/github/oauth/token') {
				const body = JSON.parse(String(init.body || '{}'));
				const expected = codes.get(body.code);
				codes.delete(body.code);
				assert.ok(expected);
				assert.equal(createHash('sha256').update(body.verifier).digest('base64url'), expected);
				const n = ++seq;
				return Response.json({access_token: 'ghu_tok_' + n, refresh_token: 'ghr_tok_' + n, token_type: 'bearer', expires_in: 28800, refresh_token_expires_in: 15897600, scope: ''});
			}
			if (u.origin === 'https://api.github.com' && u.pathname === '/user/installations') {
				const list = installed ? [{id: 45, app_slug: 'rapier-sync', repository_selection: 'selected', suspended_at: null, account: git.metadata.owner, permissions: {contents: 'write', metadata: 'read'}}] : [];
				return Response.json({total_count: list.length, installations: list});
			}
			if (u.origin === 'https://api.github.com' && u.pathname === '/user/installations/45/repositories') {
				return Response.json({total_count: 1, repositories: [{id: Number(git.metadata.id), node_id: git.metadata.node_id, full_name: git.metadata.full_name, owner: git.metadata.owner, archived: false, disabled: false, permissions: {push: true}, default_branch: git.metadata.default_branch}]});
			}
			return git.fetch(input, init);
		},
	};
}

test('GitHub sign-in succeeds in one OAuth round-trip when rapier-sync is already installed on the account (and again after sign-out)', async () => {
	const git = await gitServer();
	const row = owned('gh-already-installed');
	const mem = memoryDevice(), pending = pendingStorage();
	const world = makeGitHubAuthWorld(git, {installedInitially: true});
	try {
		const openSession = () => Api.createProviderSession({
			folder: row.folder, provider: 'github', mode: 'provider', fetch: (u, i) => world.fetch(u, i),
			pendingStorage: pending, registrations: REG, listed: LISTED,
			environment: {url: 'https://rapier.website/notes'}, device: Api.createRememberedDevice({storage: mem}),
		});
		const s1 = openSession();
		const step1 = await s1.beginSignIn();
		assert.equal(new URL(step1).pathname, '/login/oauth/authorize', 'must start with OAuth authorize so already-installed accounts are not trapped on /settings/installations');
		const cb1 = world.authorize(step1);
		assert.ok(cb1.startsWith('https://rapier.website/sync/github?code='));
		const st1 = await s1.finishSignIn(new URL(cb1).search, 'https://rapier.website/sync/github');
		assert.equal(st1.authorized, true);
		await s1.plainConnect({place: 'Rapier Notes'});
		assert.equal(s1.status().hasConnection, true);

		await s1.plainForget();
		await s1.signOut();
		assert.equal(s1.status().authorized, false);

		const s2 = openSession();
		const step2 = await s2.beginSignIn();
		assert.equal(new URL(step2).pathname, '/login/oauth/authorize');
		const cb2 = world.authorize(step2);
		const st2 = await s2.finishSignIn(new URL(cb2).search, 'https://rapier.website/sync/github');
		assert.equal(st2.authorized, true);
	} finally {
		await row.folder.close();
		await git.close();
	}
});

test('GitHub sign-in automatically chains to installation setup when the account has zero rapier-sync installations, preserving device custody across reloads', async () => {
	const git = await gitServer();
	const row = owned('gh-zero-installs');
	const mem = memoryDevice(), pending = pendingStorage();
	const world = makeGitHubAuthWorld(git, {installedInitially: false});
	try {
		const openSession = () => Api.createProviderSession({
			folder: row.folder, provider: 'github', mode: 'provider', fetch: (u, i) => world.fetch(u, i),
			pendingStorage: pending, registrations: REG, listed: LISTED,
			environment: {url: 'https://rapier.website/notes'}, device: Api.createRememberedDevice({storage: mem}),
		});
		const s1 = openSession();
		const authUrl1 = await s1.beginSignIn();
		assert.equal(new URL(authUrl1).pathname, '/login/oauth/authorize');
		const cb1 = world.authorize(authUrl1);

		const installUrl = await s1.finishSignIn(new URL(cb1).search, 'https://rapier.website/sync/github');
		assert.equal(typeof installUrl, 'string');
		assert.equal(new URL(installUrl).pathname, '/apps/rapier-sync/installations/new');

		const installCb = world.authorize(installUrl);
		const s2 = openSession();
		await s2.inspect();
		const authUrl2 = await s2.finishSignIn(new URL(installCb).search, 'https://rapier.website/sync/github');
		assert.equal(new URL(authUrl2).pathname, '/login/oauth/authorize');

		const cb2 = world.authorize(authUrl2);
		const s3 = openSession();
		await s3.inspect();
		const finalStatus = await s3.finishSignIn(new URL(cb2).search, 'https://rapier.website/sync/github');
		assert.equal(finalStatus.authorized, true);
		assert.equal(finalStatus.repository, git.metadata.full_name);
	} finally {
		await row.folder.close();
		await git.close();
	}
});

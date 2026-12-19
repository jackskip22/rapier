// SPDX-License-Identifier: AGPL-3.0-only
import {owned, edit, memoryDevice, pendingStorage} from './witnesses/_notes-rig.mjs';
import {REGISTRATIONS} from './witnesses/_other-storage-fakes.mjs';
import {gitServer} from './witnesses/_sync-plain-github-server.mjs';
import * as Api from '../notes/sync-api.mjs';

export async function measureFirstConnect({notes = 40, requestMs = 250, commitMs = 1200, second = false, pictures = 0, pictureBytes = 200000} = {}) {
	const git = await gitServer(), rows = [];
	const kinds = new Map(); let simulated = 0;
	const fetch = async (input, init = {}) => {
		const url = new URL(String(input)), body = typeof init.body === 'string' ? init.body : '';
		const kind = url.origin !== 'https://api.github.com' ? url.hostname : url.pathname === '/graphql' ? (body.includes('createCommitOnBranch') ? 'graphql commit' : 'graphql head')
			: (init.method || 'GET') + ' ' + url.pathname.replace(/\/repos\/[^/]+\/[^/]+/, '').replace(/[0-9a-f]{40}/g, ':sha').replace(/\/installations\/\d+/, '/installations/:id') + (url.search.includes('recursive') ? '?recursive=1' : '');
		kinds.set(kind, (kinds.get(kind) || 0) + 1);
		if (process.env.GITHUB_ORDER) console.log(kind);
		const ms = kind === 'graphql commit' ? commitMs : requestMs;
		simulated += ms;
		if (url.origin === 'https://api.github.com') await new Promise(done => setTimeout(done, ms));
		if (url.origin === 'https://rapier.website' && /\/(token|refresh)$/.test(url.pathname))
			return Response.json({access_token: 'ghu_fixture', refresh_token: 'ghr_fixture', token_type: 'bearer', expires_in: 28800, refresh_token_expires_in: 15897600, scope: ''});
		if (url.origin === 'https://api.github.com' && url.pathname === '/user/installations')
			return Response.json({total_count: 1, installations: [{id: 12, app_slug: 'rapier-sync', repository_selection: 'selected', suspended_at: null, account: {id: 7}, permissions: {contents: 'write', metadata: 'read'}}]});
		if (url.origin === 'https://api.github.com' && url.pathname === '/user/installations/12/repositories')
			return Response.json({total_count: 1, repositories: [{id: Number(git.metadata.id), node_id: git.metadata.node_id, full_name: git.metadata.full_name, owner: {id: 7}, archived: false, disabled: false, permissions: {push: true}, default_branch: git.metadata.default_branch}]});
		return git.fetch(input, init);
	};
	async function connect(id, count) {
		const row = owned(id, {clock: () => Date.now()}); rows.push(row);
		for (let index = 0; index < count; index++) {
			const file = 'Note ' + index + '.md';
			await row.folder.create('# Note ' + index + '\n\nWords for note ' + index + '.\n', file);
			await edit(row, '# Note ' + index + '\n\nWords for note ' + index + ', written again.\n', file);
			if (index < pictures) {
				const bytes = new Uint8Array(pictureBytes); bytes.set([137, 80, 78, 71]); bytes.fill(index % 251, 4);
				await row.folder.createAttachment('Picture ' + index + '.png', bytes, {exact: true});
				await row.folder.create('# Picture ' + index + '\n\n![Picture](attachments/Picture%20' + index + '.png)\n', 'Picture ' + index + '.md');
			}
		}
		const session = Api.createProviderSession({folder: row.folder, provider: 'github', mode: 'provider', fetch, pendingStorage: pendingStorage(),
			registrations: {...REGISTRATIONS, github: {on: true, clientId: 'Iv1.fixture', appSlug: 'rapier-sync', redirectUri: 'https://rapier.website/sync/github'}},
			listed: Object.keys(Api.PROVIDERS).map(id => ({id, ready: true})), environment: {url: 'https://rapier.website/notes'},
			device: Api.createRememberedDevice({storage: memoryDevice()})});
		const authorize = new URL(await session.beginSignIn());
		await session.finishSignIn('?code=gh-code&state=' + authorize.searchParams.get('state'), 'https://rapier.website/sync/github');
		kinds.clear(); simulated = 0;
		const started = Date.now(), run = await session.plainConnect({place: 'Rapier Notes'});
		const local = Object.keys((await row.folder.read()).index.notes).length;
		return {state: run?.state, notesHere: local, requests: [...kinds.values()].reduce((a, b) => a + b, 0), commits: kinds.get('graphql commit') || 0,
			serialSeconds: Math.round(simulated / 100) / 10, seconds: Math.round((Date.now() - started) / 100) / 10, kinds: Object.fromEntries([...kinds].sort((a, b) => b[1] - a[1]))};
	}
	try {
		const first = await connect('github-first-connect', notes);
		return second ? {notes, first, second: await connect('github-second-device', 0)} : {notes, first};
	} finally { for (const row of rows) await row.folder.close?.(); await git.close(); }
}

if (import.meta.url === 'file://' + process.argv[1]) {
	const [notes = 40, requestMs = 250, commitMs = 1200] = process.argv.slice(2).filter(arg => /^\d+$/.test(arg)).map(Number);
	const pictures = Number(process.argv.find(arg => arg.startsWith('--pictures='))?.slice(11) || 0);
	console.log(JSON.stringify(await measureFirstConnect({notes, requestMs, commitMs, pictures, second: process.argv.includes('--second')}), null, 1));
}

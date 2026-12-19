// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {createFolder} from '../notes/folder.mjs';
import {emptyIndex, serializeIndex} from '../notes/model.mjs';
import {createGitHubPlainStore} from '../notes/plain-github.mjs';
import {createPlainSession} from '../notes/sync-plain-session.mjs';
import {owned, edit, td} from './witnesses/_notes-rig.mjs';

const te = new TextEncoder();
const RECURSIVE_LIMIT = 100_000;

function gitSha1(kind, body) {
	const head = Buffer.from(`${kind} ${body.length}\0`, 'utf8');
	return createHash('sha1').update(head).update(body).digest('hex');
}

function compareTreeKey(a, b) {
	const len = Math.min(a.length, b.length);
	for (let i = 0; i < len; i++) if (a[i] !== b[i]) return a[i] - b[i];
	return a.length - b.length;
}

function encodeGitTree(entries) {
	const prepared = entries.map(entry => {
		const dir = entry.type === 'tree';
		const sort = Buffer.from(entry.name + (dir ? '/' : ''), 'utf8');
		const header = Buffer.from(`${dir ? '40000' : entry.mode} ${entry.name}\0`, 'utf8');
		const shaBytes = Buffer.from(entry.sha, 'hex');
		return {entry, sort, header, shaBytes};
	}).sort((a, b) => compareTreeKey(a.sort, b.sort));
	const body = Buffer.concat(prepared.flatMap(row => [row.header, row.shaBytes]));
	return {sha: gitSha1('tree', body), entries: prepared.map(row => row.entry)};
}

export function createBigGitHubFake({
	outsidePackages = 120,
	filesPerPackage = 1_000,
	folder = 'docs/notes',
	initialFiles = {},
	strictIsolation = false,
} = {}) {
	const blobs = new Map();
	const trees = new Map();
	const commits = new Map();
	const outsideTreeShas = new Set();
	const outsideBlobShas = new Set();
	const folderTreeShas = new Set();
	let seq = 0;

	function putBlob(bytes, outside = false) {
		const buf = Buffer.from(bytes);
		const sha = gitSha1('blob', buf);
		if (!blobs.has(sha)) blobs.set(sha, buf);
		if (outside) outsideBlobShas.add(sha);
		return {sha, size: buf.length};
	}

	function putTree(entries, outside = false) {
		const {sha, entries: sorted} = encodeGitTree(entries);
		trees.set(sha, sorted);
		if (outside) outsideTreeShas.add(sha);
		return sha;
	}

	const templateLeaves = [];
	for (let f = 0; f < filesPerPackage - 1; f++) {
		const fileName = `mod-${String(f).padStart(4, '0')}.ts`;
		const {sha, size} = putBlob(te.encode(`export const mod_${f} = ${f};\n`), true);
		templateLeaves.push({name: fileName, mode: '100644', type: 'blob', sha, size});
	}
	const pkgEntries = [];
	for (let p = 0; p < outsidePackages; p++) {
		const pkgName = `pkg-${String(p).padStart(4, '0')}`;
		const pkgJson = putBlob(te.encode(`{"name":"@monorepo/${pkgName}"}\n`), true);
		const leaves = [...templateLeaves, {name: 'package.json', mode: '100644', type: 'blob', sha: pkgJson.sha, size: pkgJson.size}];
		const pkgSha = putTree(leaves, true);
		pkgEntries.push({name: pkgName, mode: '040000', type: 'tree', sha: pkgSha});
	}
	const monorepoSha = putTree(pkgEntries, true);
	const readme = putBlob(te.encode('# Big Monorepo\n'), true);
	const guide = putBlob(te.encode('# Docs Guide\n'), true);

	const liveFiles = new Map([
		['README.md', {mode: '100644', type: 'blob', sha: readme.sha, size: readme.size}],
		['docs/guide.md', {mode: '100644', type: 'blob', sha: guide.sha, size: guide.size}],
	]);
	for (const [path, bytes] of Object.entries(initialFiles)) {
		const isOutside = !(path === folder || path.startsWith(folder + '/'));
		const b = putBlob(bytes, isOutside);
		liveFiles.set(path, {mode: '100644', type: 'blob', sha: b.sha, size: b.size});
	}

	function buildRootFromLiveFiles() {
		const dirs = new Map([['', new Map()]]);
		const ensureDir = dir => {
			if (dirs.has(dir)) return dirs.get(dir);
			const map = new Map();
			dirs.set(dir, map);
			const slash = dir.lastIndexOf('/');
			const parent = slash < 0 ? '' : dir.slice(0, slash);
			const name = slash < 0 ? dir : dir.slice(slash + 1);
			ensureDir(parent).set(name, {kind: 'dir', dir});
			return map;
		};
		for (const [path, leaf] of liveFiles) {
			const slash = path.lastIndexOf('/');
			const parent = slash < 0 ? '' : path.slice(0, slash);
			const name = slash < 0 ? path : path.slice(slash + 1);
			ensureDir(parent).set(name, {kind: 'leaf', entry: {name, ...leaf}});
		}
		dirs.get('').set('monorepo', {kind: 'prebuilt', entry: {name: 'monorepo', mode: '040000', type: 'tree', sha: monorepoSha}});

		const materialize = dir => {
			const entries = [];
			for (const item of dirs.get(dir).values()) {
				if (item.kind === 'dir') {
					const childSha = materialize(item.dir);
					const name = item.dir.slice(item.dir.lastIndexOf('/') + 1);
					const isOutside = !(item.dir === folder || item.dir.startsWith(folder + '/') || folder.startsWith(item.dir + '/'));
					if (isOutside) outsideTreeShas.add(childSha);
					if (item.dir === folder) folderTreeShas.add(childSha);
					entries.push({name, mode: '040000', type: 'tree', sha: childSha});
				} else {
					entries.push(item.entry);
				}
			}
			const isOutside = dir !== '' && !(dir === folder || dir.startsWith(folder + '/') || folder.startsWith(dir + '/'));
			const sha = putTree(entries, isOutside);
			if (dir === folder) folderTreeShas.add(sha);
			return sha;
		};
		return materialize('');
	}

	function putCommit(treeSha, parents, message) {
		const ts = 1780000000 + (++seq);
		const lines = [
			`tree ${treeSha}`,
			...parents.map(p => `parent ${p}`),
			`author Fixture <fixture@example.invalid> ${ts} +0000`,
			`committer Fixture <fixture@example.invalid> ${ts} +0000`,
			'',
			message,
		].join('\n');
		const sha = gitSha1('commit', Buffer.from(lines, 'utf8'));
		commits.set(sha, {sha, tree: treeSha, parents, message});
		return sha;
	}

	let headSha = putCommit(buildRootFromLiveFiles(), [], 'Initial monorepo');
	const metadata = {
		id: 42,
		get node_id() { return Buffer.from('Repository:' + this.id).toString('base64'); },
		full_name: 'owner/monorepo',
		default_branch: 'main',
		owner: {id: 97},
		archived: false,
		disabled: false,
		permissions: {push: true},
	};
	const refId = () => Buffer.from('Ref:' + metadata.id + ':refs/heads/main').toString('base64');

	const state = {
		requests: [],
		publications: [],
		outsideReads: [],
		outsideMutations: [],
		strictIsolation,
		truncateFolderTree: false,
		dropNextPublication: false,
		omitFromFolderTree: null,
		get head() { return headSha; },
		outsideFileCount: outsidePackages * filesPerPackage + 2,
		monorepoSha,
		read(path) {
			const leaf = liveFiles.get(path);
			return leaf ? new Uint8Array(blobs.get(leaf.sha)) : null;
		},
		changeOutside(path, bytes) {
			if (path === folder || path.startsWith(folder + '/')) throw new Error('Expected outside path');
			if (bytes === null) liveFiles.delete(path);
			else {
				const b = putBlob(bytes, true);
				liveFiles.set(path, {mode: '100644', type: 'blob', sha: b.sha, size: b.size});
			}
			headSha = putCommit(buildRootFromLiveFiles(), [headSha], 'External outside commit');
			return headSha;
		},
		treeShaAt(commitSha, relDir) {
			const commit = commits.get(commitSha);
			if (!commit) return null;
			let sha = commit.tree;
			if (!relDir) return sha;
			for (const part of relDir.split('/')) {
				const found = trees.get(sha)?.find(e => e.name === part && e.type === 'tree');
				if (!found) return null;
				sha = found.sha;
			}
			return sha;
		},
	};

	function listTree(treeSha, recursive) {
		const entries = trees.get(treeSha);
		if (!entries) return null;
		const out = [];
		let truncated = false;
		const walk = (sha, prefix) => {
			for (const entry of trees.get(sha)) {
				if (out.length >= RECURSIVE_LIMIT) { truncated = true; return; }
				const path = prefix + entry.name;
				if (state.omitFromFolderTree && folderTreeShas.has(treeSha) && path === state.omitFromFolderTree) continue;
				const row = {path, mode: entry.mode, type: entry.type, sha: entry.sha};
				if (entry.type === 'blob') row.size = entry.size;
				out.push(row);
				if (recursive && entry.type === 'tree') {
					walk(entry.sha, path + '/');
					if (truncated) return;
				}
			}
		};
		walk(treeSha, '');
		if (recursive && state.truncateFolderTree && folderTreeShas.has(treeSha)) truncated = true;
		return {sha: treeSha, tree: out, truncated};
	}

	async function fetch(url, init = {}) {
		const target = new URL(String(url));
		const method = init.method || 'GET';
		const rawBody = init.body ? (typeof init.body === 'string' ? init.body : Buffer.from(init.body).toString('utf8')) : '';
		const body = rawBody ? JSON.parse(rawBody) : null;
		const route = decodeURIComponent(target.pathname);
		state.requests.push({method, route, query: Object.fromEntries(target.searchParams), body});

		if (target.origin === 'https://rapier.website' && /\/(token|refresh)$/.test(route)) {
			return Response.json({
				access_token: 'ghu_big_repo_fixture',
				refresh_token: 'ghr_big_repo_fixture',
				token_type: 'bearer',
				expires_in: 28800,
				refresh_token_expires_in: 15897600,
				scope: '',
			});
		}
		if (target.origin !== 'https://api.github.com') throw new Error('Unexpected origin: ' + target.origin);

		if (method === 'GET' && route === '/user/installations') {
			return Response.json({total_count: 1, installations: [{
				id: 12,
				app_slug: 'rapier-sync',
				repository_selection: 'selected',
				suspended_at: null,
				account: {id: metadata.owner.id},
				permissions: {contents: 'write', metadata: 'read'},
			}]});
		}
		if (method === 'GET' && route === '/user/installations/12/repositories') {
			return Response.json({total_count: 1, repositories: [metadata]});
		}

		if (method === 'POST' && route === '/graphql') {
			if (!body?.query?.includes('createCommitOnBranch')) {
				const ref = body?.variables?.branch === 'refs/heads/main'
					? {id: refId(), target: {oid: headSha, __typename: 'Commit'}}
					: null;
				return Response.json({data: {node: {
					id: metadata.node_id,
					databaseId: metadata.id,
					nameWithOwner: metadata.full_name,
					isArchived: metadata.archived,
					viewerPermission: 'WRITE',
					ref,
				}}});
			}
			const input = body.variables.input;
			if (input.branch?.id !== refId()) return Response.json({errors: [{type: 'NOT_FOUND', message: 'Unknown branch'}]});
			if (input.expectedHeadOid !== headSha) return Response.json({errors: [{type: 'UNPROCESSABLE', message: 'Expected head changed'}]});
			const additions = input.fileChanges?.additions || [];
			const deletions = input.fileChanges?.deletions || [];
			for (const row of [...additions, ...deletions]) {
				if (!(row.path === folder || row.path.startsWith(folder + '/'))) {
					state.outsideMutations.push(row.path);
					if (state.strictIsolation) throw new Error('Forbidden write or delete outside chosen folder: ' + row.path);
				}
			}
			for (const row of additions) {
				const bytes = Buffer.from(row.contents, 'base64');
				const b = putBlob(bytes, false);
				liveFiles.set(row.path, {mode: '100644', type: 'blob', sha: b.sha, size: b.size});
			}
			for (const row of deletions) liveFiles.delete(row.path);
			const nextTree = buildRootFromLiveFiles();
			const msg = input.message.headline + (input.message.body ? '\n\n' + input.message.body : '');
			const before = headSha;
			headSha = putCommit(nextTree, [before], msg);
			state.publications.push({before, after: headSha});
			if (state.dropNextPublication) {
				state.dropNextPublication = false;
				throw new TypeError('fetch failed');
			}
			return Response.json({data: {createCommitOnBranch: {commit: {oid: headSha}}}});
		}

		const repoPrefix = '/repos/owner/monorepo';
		if (!route.startsWith(repoPrefix)) return Response.json({message: 'Not found'}, {status: 404});
		const sub = route.slice(repoPrefix.length);
		if (method === 'GET' && sub === '') return Response.json(metadata);
		let match;
		if (method === 'GET' && (match = /^\/git\/commits\/([0-9a-f]{40})$/.exec(sub))) {
			const c = commits.get(match[1]);
			if (!c) return Response.json({message: 'Not found'}, {status: 404});
			return Response.json({sha: c.sha, message: c.message, tree: {sha: c.tree}, parents: c.parents.map(sha => ({sha}))});
		}
		if (method === 'GET' && (match = /^\/git\/trees\/([0-9a-f]{40})$/.exec(sub))) {
			const sha = match[1];
			if (outsideTreeShas.has(sha)) {
				state.outsideReads.push({kind: 'tree', sha});
				if (state.strictIsolation) throw new Error('Forbidden outside tree read: ' + sha);
			}
			const listed = listTree(sha, target.searchParams.has('recursive'));
			if (!listed) return Response.json({message: 'Not found'}, {status: 404});
			return Response.json(listed);
		}
		if (method === 'GET' && (match = /^\/git\/blobs\/([0-9a-f]{40})$/.exec(sub))) {
			const sha = match[1];
			if (outsideBlobShas.has(sha)) {
				state.outsideReads.push({kind: 'blob', sha});
				if (state.strictIsolation) throw new Error('Forbidden outside blob read: ' + sha);
			}
			const bytes = blobs.get(sha);
			if (!bytes) return Response.json({message: 'Not found'}, {status: 404});
			return new Response(bytes, {status: 200, headers: {'Content-Type': 'application/octet-stream', 'Content-Length': String(bytes.length)}});
		}
		return Response.json({message: 'Unsupported'}, {status: 404});
	}

	state.fetch = fetch;
	return state;
}

export function memoryDisk() {
	const map = new Map();
	return {
		async get(key) { return map.get(key)?.slice() ?? null; },
		async put(key, bytes) { map.set(key, Uint8Array.from(bytes)); },
		async delete(key) { map.delete(key); },
		async keys() { return [...map.keys()]; },
	};
}

test('GitHub Sync syncs a chosen folder, attachments/ and audio/ when the repository root exceeds the recursive tree limit', async () => {
	const marker = '0123456789abcdef0123456789abcdef\n';
	const fake = createBigGitHubFake({
		outsidePackages: 120,
		filesPerPackage: 1_000,
		folder: 'docs/notes',
		initialFiles: {
			'docs/notes/.rapier-sync': te.encode(marker),
			'docs/notes/Existing.md': te.encode('# Existing\n\nAlready in the folder.\n'),
		},
	});

	const rootCommit = await (await fake.fetch(`https://api.github.com/repos/owner/monorepo/git/commits/${fake.head}`)).json();
	const rootRecursive = await (await fake.fetch(`https://api.github.com/repos/owner/monorepo/git/trees/${rootCommit.tree.sha}?recursive=1`)).json();
	assert.equal(rootRecursive.truncated, true, 'root recursive tree is truncated past 100,000 files');
	fake.requests.length = 0;
	fake.outsideReads.length = 0;

	const device = owned('big-repo-device');
	try {
		const picture = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);
		const recording = new Uint8Array([26, 69, 223, 163, 9, 8, 7, 6, 5, 4]);
		await device.folder.createAttachment('sketch.png', picture, {exact: true});
		await device.folder.create('# Field\n\n', 'Field.md');
		const rec = await device.folder.createAudio('Field.md', 'audio/webm', recording, 'Field.1.webm');
		const fieldText = `# Field\n\n![sketch](attachments/sketch.png)\n[Recording 0:02](audio/${rec.name})\n`;
		await edit(device, fieldText, 'Field.md');

		const store = createGitHubPlainStore({
			fetch: fake.fetch,
			token: {provider: 'github', tokenType: 'Bearer', accessToken: 'ghu_big_repo_fixture'},
			repository: 'owner/monorepo',
			branch: 'main',
			folder: 'docs/notes',
			disk: memoryDisk(),
		});
		const session = createPlainSession({
			folder: device.folder,
			store,
			provider: 'github',
			place: 'owner/monorepo/docs/notes',
			device: 'deviceA',
		});
		await session.connect();
		await session.syncNow();

		assert.equal(session.status().state, 'synced');
		assert.equal(device.text('Existing.md'), '# Existing\n\nAlready in the folder.\n');
		assert.deepEqual(fake.read('docs/notes/Field.md'), te.encode(fieldText));
		assert.deepEqual(fake.read('docs/notes/attachments/sketch.png'), picture);
		assert.deepEqual(fake.read('docs/notes/audio/' + rec.name), recording);
		assert.deepEqual(fake.outsideReads, [], 'no subtree or blob outside the chosen folder path was read');
		assert.deepEqual(fake.outsideMutations, [], 'no file outside the chosen folder was written or deleted');
		await session.pause();
	} finally {
		await device.folder.close();
	}
});

test('a truncated listing of the chosen folder itself is still refused', async () => {
	const marker = '0123456789abcdef0123456789abcdef\n';
	const fake = createBigGitHubFake({
		outsidePackages: 120,
		filesPerPackage: 1_000,
		folder: 'docs/notes',
		initialFiles: {
			'docs/notes/.rapier-sync': te.encode(marker),
			'docs/notes/Keep.md': te.encode('# Keep\n'),
		},
	});
	fake.truncateFolderTree = true;
	const store = createGitHubPlainStore({
		fetch: fake.fetch,
		token: {provider: 'github', tokenType: 'Bearer', accessToken: 'ghu_big_repo_fixture'},
		repository: 'owner/monorepo',
		branch: 'main',
		folder: 'docs/notes',
		disk: memoryDisk(),
	});
	const beforeHead = fake.head;
	await assert.rejects(() => store.connect(), {code: 'listing'});
	await assert.rejects(() => store.list(), {code: 'listing'});
	assert.equal(fake.head, beforeHead);
	assert.equal(fake.publications.length, 0);
	assert.deepEqual(fake.outsideReads, []);
});

test('an omitted row in the chosen folder is never treated as a confirmed deletion, and batch recovery uses the base_tree Spine', async () => {
	const marker = '0123456789abcdef0123456789abcdef\n';
	const oldBytes = te.encode('# Old\n\nKeep unless genuinely deleted.\n');
	const newBytes = te.encode('# Added\n\nPublished atomically.\n');
	const fake = createBigGitHubFake({
		outsidePackages: 120,
		filesPerPackage: 1_000,
		folder: 'docs/notes',
		initialFiles: {
			'docs/notes/.rapier-sync': te.encode(marker),
			'docs/notes/Old.md': oldBytes,
			'docs/notes/Stay.md': te.encode('# Stay\n'),
		},
	});
	const disk = memoryDisk();
	const options = {
		fetch: fake.fetch,
		token: {provider: 'github', tokenType: 'Bearer', accessToken: 'ghu_big_repo_fixture'},
		repository: 'owner/monorepo',
		branch: 'main',
		folder: 'docs/notes',
		disk,
	};
	const store = createGitHubPlainStore(options);
	await store.connect();
	await store.beginPoll();
	const initialList = await store.list();
	store.endPoll();
	const oldRev = initialList.find(r => r.name === 'Old.md').rev;

	fake.omitFromFolderTree = 'Stay.md';
	const probeStore = createGitHubPlainStore({...options, disk: undefined});
	await assert.rejects(async () => {
		await probeStore.beginPoll();
		try { await probeStore.list(); } finally { probeStore.endPoll(); }
	}, {code: 'listing'});
	fake.omitFromFolderTree = null;

	const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
	const manifest = {
		id: '1'.repeat(32),
		place: store.place,
		expectedHead: store.observedHead,
		operations: [
			{id: '2'.repeat(32), op: 'put', area: 'notes', name: 'Added.md', sha256: sha256(newBytes), condition: {ifAbsent: true}},
			{id: '3'.repeat(32), op: 'remove', area: 'notes', name: 'Old.md', sha256: sha256(oldBytes), condition: {ifRev: oldRev}},
		],
	};
	fake.dropNextPublication = true;
	await assert.rejects(() => store.commitBatch(manifest, [newBytes, oldBytes]));
	const batchCommit = fake.head;
	fake.changeOutside('docs/guide.md', te.encode('# Updated Docs Guide Outside Notes\n'));

	const cold = createGitHubPlainStore({...options, binding: structuredClone(store.binding), disk: undefined});
	fake.omitFromFolderTree = 'Stay.md';
	await assert.rejects(() => cold.readBatch(manifest, [newBytes, oldBytes]), {code: 'listing'});
	fake.omitFromFolderTree = null;

	const recovered = await cold.readBatch(manifest, [newBytes, oldBytes]);
	assert.equal(recovered?.commit, batchCommit);
	assert.equal(recovered?.receipts.length, 2);
	assert.equal(recovered?.receipts[1].rev, null);
	assert.deepEqual(fake.outsideReads, [], 'batch recovery never reads outside subtrees or blobs');
	assert.deepEqual(fake.outsideMutations, []);
});

function makeDevice(id, {clock = () => Date.now()} = {}) {
	const data = new Map([['notes.json', te.encode(serializeIndex(emptyIndex()))]]);
	const store = {
		read: async key => data.get(key)?.slice() ?? null,
		list: async (prefix = '') => [...data.keys()]
			.filter(n => prefix ? n.startsWith(prefix + '/') && !n.slice(prefix.length + 1).includes('/') : !n.includes('/'))
			.map(n => prefix ? n.slice(prefix.length + 1) : n),
		write: async (key, value) => { data.set(key, Uint8Array.from(value)); },
		remove: async key => { data.delete(key); },
		stat: async key => data.has(key) ? {size: data.get(key).byteLength} : null,
		removeThumbnails: async () => {},
	};
	const folder = createFolder({store, shared: false, namespace: () => id, clock});
	return {
		folder,
		data,
		store,
		text: file => data.has(file) ? td.decode(data.get(file)) : null,
	};
}

async function settle(session, maxPasses = 4) {
	let last = null;
	for (let i = 0; i < maxPasses; i++) {
		last = await session.syncNow();
		if (last.state === 'synced') return last;
	}
	return last;
}

test('200,000-file repository two-device round trip: note edited on two devices, picture in attachments/, recording in audio/, note deleted and restored without touching outside files', async () => {
	const fake = createBigGitHubFake({
		outsidePackages: 200,
		filesPerPackage: 1_000,
		folder: 'docs/notes',
	});
	assert.equal(fake.outsideFileCount, 200_002, '200,002 files sit outside docs/notes');

	const initialRootSha = fake.treeShaAt(fake.head, '');
	const rootRecursive = await (await fake.fetch(`https://api.github.com/repos/owner/monorepo/git/trees/${initialRootSha}?recursive=1`)).json();
	assert.equal(rootRecursive.truncated, true, '200,000-file root recursive listing is truncated');
	fake.strictIsolation = true;
	await assert.rejects(
		() => fake.fetch(`https://api.github.com/repos/owner/monorepo/git/trees/${fake.monorepoSha}`),
		/Forbidden outside tree read/,
		'strictIsolation guard immediately fails if any outside tree or blob is read',
	);
	fake.requests.length = 0;
	fake.outsideReads.length = 0;
	fake.outsideMutations.length = 0;

	let clockMs = Date.UTC(2026, 11, 15, 9, 0, 0);
	const deviceA = makeDevice('roundtrip-device-a', {clock: () => clockMs});
	const deviceB = makeDevice('roundtrip-device-b', {clock: () => clockMs});
	try {
		const makeStore = async ({create = false, disk = memoryDisk()} = {}) => {
			const store = createGitHubPlainStore({
				fetch: fake.fetch,
				token: {provider: 'github', tokenType: 'Bearer', accessToken: 'ghu_big_repo_fixture'},
				repository: 'owner/monorepo',
				branch: 'main',
				folder: 'docs/notes',
				disk,
			});
			await store.destinationIdentity({create});
			await store.connect();
			return store;
		};

		const storeA = await makeStore({create: true});
		const sessionA = createPlainSession({
			folder: deviceA.folder,
			store: storeA,
			provider: 'github',
			place: 'owner/monorepo/docs/notes',
			device: 'deviceA',
			now: () => clockMs,
		});
		await sessionA.connect();

		const initialShared = '# Shared Plan\n\nFirst paragraph from Device A.\n\nSecond paragraph from Device A.\n';
		const restoreText = '# Ephemeral Idea\n\nDelete this note and bring every word back.\n';
		await deviceA.folder.create(initialShared, 'Shared.md');
		await deviceA.folder.create(restoreText, 'RestoreMe.md');
		await settle(sessionA);

		const storeB = await makeStore({create: false});
		const sessionB = createPlainSession({
			folder: deviceB.folder,
			store: storeB,
			provider: 'github',
			place: 'owner/monorepo/docs/notes',
			device: 'deviceB',
			now: () => clockMs,
		});
		await sessionB.connect();
		await settle(sessionB);

		assert.equal(deviceB.text('Shared.md'), initialShared);
		assert.equal(deviceB.text('RestoreMe.md'), restoreText);

		clockMs += 60_000;
		const sequentialB = '# Shared Plan\n\nFirst paragraph from Device A.\n\nSecond paragraph refined on Device B.\n';
		await edit(deviceB, sequentialB, 'Shared.md');
		await settle(sessionB);
		await settle(sessionA);
		assert.equal(deviceA.text('Shared.md'), sequentialB);

		clockMs += 60_000;
		await edit(deviceA, '# Shared Plan\n\nFirst paragraph updated on Device A.\n\nSecond paragraph refined on Device B.\n', 'Shared.md');
		await edit(deviceB, '# Shared Plan\n\nFirst paragraph from Device A.\n\nSecond paragraph expanded on Device B.\n', 'Shared.md');
		await settle(sessionA);
		await settle(sessionB);
		await settle(sessionA);
		const mergedShared = '# Shared Plan\n\nFirst paragraph updated on Device A.\n\nSecond paragraph expanded on Device B.\n';
		assert.equal(deviceA.text('Shared.md'), mergedShared);
		assert.equal(deviceB.text('Shared.md'), mergedShared);
		assert.deepEqual(fake.read('docs/notes/Shared.md'), te.encode(mergedShared));

		clockMs += 60_000;
		const pictureBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 42, 43, 44, 45, 46]);
		await deviceA.folder.createAttachment('diagram.png', pictureBytes, {exact: true});
		const withPic = mergedShared + '\n![diagram](attachments/diagram.png)\n';
		await edit(deviceA, withPic, 'Shared.md');
		await settle(sessionA);
		await settle(sessionB);
		assert.deepEqual(deviceB.data.get('attachments/diagram.png'), pictureBytes);
		assert.deepEqual(fake.read('docs/notes/attachments/diagram.png'), pictureBytes);

		clockMs += 60_000;
		const audioBytes = new Uint8Array([26, 69, 223, 163, 101, 102, 103, 104, 105]);
		const rec = await deviceB.folder.createAudio('Shared.md', 'audio/webm', audioBytes, 'Shared.1.webm');
		const withPicAndAudio = withPic + `[Voice memo 0:04](audio/${rec.name})\n`;
		await edit(deviceB, withPicAndAudio, 'Shared.md');
		await settle(sessionB);
		await settle(sessionA);
		assert.equal(deviceA.text('Shared.md'), withPicAndAudio);
		assert.deepEqual(deviceA.data.get('audio/' + rec.name), audioBytes);
		assert.deepEqual(fake.read('docs/notes/audio/' + rec.name), audioBytes);

		clockMs += 60_000;
		await deviceA.folder.mark(['RestoreMe.md']);
		await settle(sessionA);
		assert.equal(fake.read('docs/notes/RestoreMe.md'), null, 'deleted note removed from GitHub');
		await settle(sessionB);
		assert.ok((await deviceB.folder.read()).index.notes['RestoreMe.md']?.trashedAt > 0, 'deleted note moved to Trash on Device B');

		const hist = await sessionA.syncHistory({deviceLabel: 'Mac'});
		assert.equal(hist.supported, true);
		assert.equal(hist.uploadedRemoved, 1);

		clockMs += 8 * 86_400_000;
		await deviceA.folder.trash({mode: 'expiry'});
		await deviceB.folder.trash({mode: 'expiry'});
		assert.equal(deviceA.text('RestoreMe.md'), null, 'purged after Trash expiry on Device A');
		assert.equal(deviceB.text('RestoreMe.md'), null, 'purged after Trash expiry on Device B');

		const removedOnB = await sessionB.removedNotes();
		const targetRemoved = removedOnB.find(entry => entry.file === 'RestoreMe.md');
		assert.ok(targetRemoved, 'Device B sees deleted note in removedNotes()');
		const restored = await sessionB.restoreRemovedNote(targetRemoved);
		assert.equal(restored.file, 'RestoreMe.md');
		assert.equal(deviceB.text('RestoreMe.md'), restoreText);

		clockMs += 60_000;
		await settle(sessionB);
		await settle(sessionA);
		assert.equal(deviceA.text('RestoreMe.md'), restoreText);
		assert.equal(deviceB.text('RestoreMe.md'), restoreText);
		assert.equal((await deviceA.folder.read()).index.notes['RestoreMe.md']?.trashedAt ?? null, null);
		assert.equal((await deviceB.folder.read()).index.notes['RestoreMe.md']?.trashedAt ?? null, null);
		assert.deepEqual(fake.read('docs/notes/RestoreMe.md'), te.encode(restoreText));

		assert.deepEqual(fake.outsideReads, [], 'zero subtrees or blobs outside docs/notes were ever read');
		assert.deepEqual(fake.outsideMutations, [], 'zero files outside docs/notes were ever written or deleted');
		assert.equal(fake.treeShaAt(fake.head, 'monorepo'), fake.monorepoSha, '200,000-file monorepo subtree SHA-1 is unchanged');
		assert.deepEqual(fake.read('README.md'), te.encode('# Big Monorepo\n'));
		assert.deepEqual(fake.read('docs/guide.md'), te.encode('# Docs Guide\n'));

		await sessionA.pause();
		await sessionB.pause();
	} finally {
		await deviceA.folder.close();
		await deviceB.folder.close();
	}
});

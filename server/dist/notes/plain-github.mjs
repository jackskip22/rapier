// SPDX-License-Identifier: AGPL-3.0-only
import {createHTTP, jsonBody, fail, refuse, retryAfter, tokenFor} from './provider-http.mjs';
import {plainConflict, plainName, plainProbeName, plainBytes, plainFolder, sameBytes, areaName, areaPrefix} from './plain-store.mjs';
import {plainPoll} from './plain-poll.mjs';

const GITHUB_API_ORIGIN = 'https://api.github.com';
const SHA = /^[0-9a-f]{40}$/;
const OWNER = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const REPO = /^(?!\.\.?$)(?!.*\.git$)[A-Za-z0-9._-]{1,100}$/i;
const MAX_BYTES = 100000000;
const MAX_CACHED_BYTES = 16 * 1024 * 1024;
const BATCH_LIMITS = Object.freeze({operations: 512, bytes: 8 * 1024 * 1024});
const BATCH_HISTORY_LIMIT = 128;
const BLOB_AHEAD = 6, MAX_PREFETCH_BYTES = 1024 * 1024;
const encoder = new TextEncoder();
const COMMIT = 'mutation($input:CreateCommitOnBranchInput!){createCommitOnBranch(input:$input){commit{oid}}}';
const HEAD = 'query($repository:ID!,$branch:String!){node(id:$repository){id ... on Repository{databaseId nameWithOwner isArchived viewerPermission ref(qualifiedName:$branch){id target{oid __typename}}}}}';
const MARKER = '.rapier-sync';
const REUSE_FLOOR = 64 * 1024;
function markerId(bytes) {
	if (!(bytes instanceof Uint8Array) || bytes.length !== 33) refuse('authority', 'the sync destination marker changed');
	const text = new TextDecoder().decode(bytes);
	if (!/^[0-9a-f]{32}\n$/.test(text)) refuse('authority', 'the sync destination marker changed');
	return text.slice(0, 32);
}
const userName = (name, area) => { if (plainName(name, {area}) === MARKER) refuse('authority', 'the sync marker is not a note'); return name; };

function validGitBranch(branch) {
	return typeof branch === 'string' && !!branch && branch.length <= 250 && branch !== '@' &&
		!/[\x00-\x20\x7f~^:?*\[\\]/.test(branch) && !branch.includes('..') && !branch.includes('@{') &&
		!branch.endsWith('.') && branch.split('/').every(part => part && !part.startsWith('.') && !part.endsWith('.lock'));
}
export function parseRepositorySlug(value) {
	const parts = typeof value === 'string' ? value.trim().split('/') : [];
	if (parts.length !== 2 || !OWNER.test(parts[0]) || !REPO.test(parts[1])) refuse('config', 'enter the repository as owner/repository');
	return {owner: parts[0], repo: parts[1], repository: parts.join('/')};
}
export function parseGitHubPlace(value) {
	const parts = typeof value === 'string' ? value.trim().replace(/^\/+|\/+$/g, '').split('/') : [];
	if (parts.length < 3) refuse('config', 'enter the repository and folder as owner/repository/folder');
	return {...parseRepositorySlug(parts.slice(0, 2).join('/')), folder: checkedFolder(parts.slice(2).join('/'))};
}
function checkedFolder(value) {
	const parts = plainFolder(value);
	if (parts.some(part => part.toLowerCase() === '.git')) refuse('config', 'choose a folder outside .git');
	return parts.join('/');
}
export async function gitBlobSha(bytes) {
	plainBytes(bytes, MAX_BYTES);
	const header = encoder.encode('blob ' + bytes.length + '\0'), whole = new Uint8Array(header.length + bytes.length);
	whole.set(header); whole.set(bytes, header.length);
	return [...new Uint8Array(await crypto.subtle.digest('SHA-1', whole))].map(byte => byte.toString(16).padStart(2, '0')).join('');
}
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
function base64(bytes) {
	if (typeof Buffer === 'function') return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
	const parts = [];
	for (let at = 0; at < bytes.length; at += 24576) {
		const sub = bytes.subarray(at, at + 24576);
		let chunk = '';
		for (let i = 0; i < sub.length; i += 3) {
			const n = (sub[i] << 16) | ((sub[i + 1] || 0) << 8) | (sub[i + 2] || 0);
			chunk += B64[n >>> 18] + B64[(n >>> 12) & 63] + (i + 1 < sub.length ? B64[(n >>> 6) & 63] : '=') + (i + 2 < sub.length ? B64[n & 63] : '=');
		}
		parts.push(chunk);
	}
	return parts.join('');
}
const digest = async bytes => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(byte => byte.toString(16).padStart(2, '0')).join('');
function canonicalBatch(value, depth = 0, seen = new Set()) {
	if (depth > 16) refuse('batch', 'the declared batch is too deeply nested');
	if (value === null || typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);
	if (!value || typeof value !== 'object' || seen.has(value) || !Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype) refuse('batch', 'the declared batch is invalid');
	seen.add(value);
	const encoded = Array.isArray(value) ? '[' + Array.from(value, row => canonicalBatch(row, depth + 1, seen)).join(',') + ']'
		: '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonicalBatch(value[key], depth + 1, seen)).join(',') + '}';
	seen.delete(value); return encoded;
}
const sameMessage = (actual, expected) => actual === expected || actual === expected + '\n';

export function createGitHubPlainStore(options = {}) {
	const chosen = options.repository ? {...parseRepositorySlug(options.repository), folder: checkedFolder(options.folder ?? options.place)} : parseGitHubPlace(options.place ?? options.folder);
	if (options.branch !== undefined && !validGitBranch(options.branch)) refuse('config', 'choose a valid Git branch');
	const authorization = tokenFor(options.token, 'github');
	const http = createHTTP({fetch: options.fetch, signal: options.signal, timeoutMs: options.timeoutMs ?? 30000, wait: options.wait, detectBlock: options.detectBlock});
	const route = '/repos/' + encodeURIComponent(chosen.owner) + '/' + encodeURIComponent(chosen.repo);
	const prefix = chosen.folder + '/';
	const binding = options.binding;
	if (binding && (typeof binding.marker !== 'string' || !/^[0-9a-f]{32}$/.test(binding.marker))) refuse('authority', 'the sync destination marker changed');
	let repositoryId = binding?.repositoryId ?? (options.repositoryId == null ? null : String(options.repositoryId)), branch = binding?.branch ?? options.branch ?? null;
	let repositoryNodeId = binding?.repositoryNodeId ?? null, branchNodeId = binding?.branchNodeId ?? null;
	let marker = binding?.marker ?? null, markerRevision = null, markerChecked = false, markerCommit = null, firstPoll = true;
	let cached = null, listing = null, ready = null, admitted = false, admission = null;
	const folderParts = chosen.folder.split('/'), commitTrees = new Map();
	let pollDepth = 0, writePass = null, passReads = 0, lastWalk = null;
	const blobsInFlight = new Map();
	const ownedProbe = (path, row, probe) => probe && path === probe.path && row.type === 'blob' && row.sha === probe.sha;
	const verifiedBytes = new Map();
	let verifiedSize = 0, cacheLoaded = false;
	const disk = options.disk;
	if (disk && ['get', 'put'].some(method => typeof disk[method] !== 'function')) refuse('storage', 'the provider checkpoint is unavailable');
	const rootPlace = () => JSON.stringify(['github', repositoryId, branch, chosen.folder, marker]);
	const cacheKey = () => 'sync-cursor:' + rootPlace();
	const savedAdmission = binding?.admission;
	const admissionKey = id => 'github/admission/' + id;
	async function keepAdmission(proof) {
		if (!disk) return;
		const id = [...crypto.getRandomValues(new Uint8Array(16))].map(byte => byte.toString(16).padStart(2, '0')).join('');
		const body = JSON.stringify({version: 1, id, place: rootPlace(), repositoryNodeId, branchNodeId, ...proof});
		const bytes = encoder.encode(JSON.stringify({body, sha256: await digest(encoder.encode(body))}));
		await disk.put(admissionKey(id), bytes.slice());
		const back = await disk.get(admissionKey(id));
		if (!(back instanceof Uint8Array) || !sameBytes(back, bytes)) refuse('storage', 'this browser could not save github sync setup. allow site storage and try again');
		admission = id;
	}
	async function reconnect() {
		if (!disk || !/^[a-f0-9]{32}$/.test(savedAdmission || '')) refuse('connection', 'your saved github sync setup is missing. stop syncing, then connect again.');
		const bytes = await disk.get(admissionKey(savedAdmission));
		let proof;
		try {
			if (!(bytes instanceof Uint8Array) || bytes.length > 4096) throw new Error();
			const envelope = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes));
			if (typeof envelope.body !== 'string' || await digest(encoder.encode(envelope.body)) !== envelope.sha256) throw new Error();
			proof = JSON.parse(envelope.body);
			if (proof.version !== 1 || proof.id !== savedAdmission || proof.place !== rootPlace() ||
				proof.repositoryNodeId !== repositoryNodeId || proof.branchNodeId !== branchNodeId ||
				typeof proof.probe !== 'string' || !/^\.rapier-plain-check-[a-f0-9-]{36}$/.test(proof.probe) ||
				!['created', 'updated', 'removed'].every(key => SHA.test(proof[key]?.commit || '') && SHA.test(proof[key]?.tree || '')) ||
				new Set([proof.created.commit, proof.updated.commit, proof.removed.commit]).size !== 3) throw new Error();
		} catch { refuse('connection', 'your saved github sync setup could not be checked. stop syncing, then connect again.'); }
		await identity(); await checkMarker({force: true}); http.check();
		admission = savedAdmission; admitted = true; ready = Promise.resolve(true);
		return true;
	}
	function keepBytes(sha, bytes) {
		if (verifiedBytes.has(sha) || bytes.length > MAX_CACHED_BYTES) return;
		while (verifiedSize + bytes.length > MAX_CACHED_BYTES) {
			const old = verifiedBytes.keys().next().value;
			verifiedSize -= verifiedBytes.get(old).length; verifiedBytes.delete(old);
		}
		verifiedBytes.set(sha, bytes.slice()); verifiedSize += bytes.length;
	}
	async function saveSnapshot(view) {
		if (!disk) return;
		const body = JSON.stringify({version: 1, place: rootPlace(), commit: view.commit, tree: view.tree, markerRevision, rows: [...view.rows.values()]});
		const bytes = encoder.encode(JSON.stringify({body, sha256: await digest(encoder.encode(body))}));
		await disk.put(cacheKey(), bytes.slice());
		const back = await disk.get(cacheKey());
		if (!(back instanceof Uint8Array) || !sameBytes(back, bytes)) refuse('storage', 'the provider checkpoint could not be kept');
	}
	async function restoreSnapshot(view) {
		if (!disk || cacheLoaded) return null;
		const bytes = await disk.get(cacheKey());
		if (bytes === null || bytes === undefined) { cacheLoaded = true; return null; }
		let envelope, saved;
		try {
			if (!(bytes instanceof Uint8Array) || bytes.length > 32 * 1024 * 1024) throw new Error();
			envelope = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes));
			if (typeof envelope.body !== 'string' || await digest(encoder.encode(envelope.body)) !== envelope.sha256) throw new Error();
			saved = JSON.parse(envelope.body);
			if (saved.version !== 1 || saved.place !== rootPlace() || !SHA.test(saved.commit || '') || !SHA.test(saved.tree || '') || !SHA.test(saved.markerRevision || '') || !Array.isArray(saved.rows)) throw new Error();
		} catch { refuse('storage', 'the provider checkpoint could not be read'); }
		const rows = rowsFrom(saved.rows);
		if (rows.get(prefix + MARKER)?.sha !== saved.markerRevision) refuse('storage', 'the provider checkpoint lost its marker');
		cacheLoaded = true;
		return saved.commit === view.commit && saved.tree === view.tree && saved.markerRevision === markerRevision ? {...view, rows} : null;
	}

	const rateDelay = response => {
		const ms = retryAfter(response);
		if (ms > 0 || response.headers.get('x-ratelimit-remaining') !== '0') return ms;
		const reset = Number(response.headers.get('x-ratelimit-reset')) * 1000;
		const serverNow = Date.parse(response.headers.get('date') || '');
		return Number.isFinite(reset) ? Math.max(0, Math.ceil(reset - (Number.isFinite(serverNow) ? serverNow : Date.now()))) : 0;
	};
	async function request(method, path, body, maxBytes = 8 * 1024 * 1024, accept = 'application/vnd.github+json') {
		const target = GITHUB_API_ORIGIN + (path === '/graphql' ? path : route + path);
		const safe = method === 'GET' || path === '/graphql' && body?.query === HEAD;
		const response = await http.retry(() => http.request(target, {
			origin: GITHUB_API_ORIGIN, exactTarget: true, method, maxBytes,
			headers: {Authorization: authorization, Accept: accept, 'X-GitHub-Api-Version': '2026-03-10',
				...(body === undefined ? {} : {'Content-Type': 'application/json'})},
			body: body === undefined ? undefined : JSON.stringify(body),
		}), res => {
			const rate = res.status === 429 || res.status === 403 && (res.headers.has('retry-after') || res.headers.get('x-ratelimit-remaining') === '0');
			return rate || res.status >= 500 && res.status !== 507
				? {error: fail(rate ? 'rate' : 'server', 'GitHub could not complete the request', {status: res.status}), delay: rateDelay(res)} : null;
		}, safe);
		if (response.status === 413) throw fail('too_large', 'GitHub refused a file over its size limit', {status: 413});
		if (response.status === 507) throw fail('quota', 'GitHub repository storage is full', {status: 507});
		if (response.status === 401 || response.status === 403) throw fail(response.status === 401 ? 'auth' : 'permission', 'GitHub refused access to this repository', {status: response.status});
		return response;
	}
	function confirmed(response, status) {
		if (response.status !== status) throw fail('http', 'GitHub did not confirm the request', {status: response.status});
		return jsonBody(response);
	}
	async function identity() {
		const response = await request('GET', '');
		if (response.status === 404) refuse('missing_root', 'the chosen repository is unavailable');
		const data = confirmed(response, 200);
		if (!Number.isSafeInteger(data.id) || data.id <= 0 || typeof data.full_name !== 'string' || data.full_name.toLowerCase() !== chosen.repository.toLowerCase()) refuse('authority', 'GitHub returned a different repository');
		if (repositoryId !== null && repositoryId !== String(data.id)) refuse('authority', 'the repository identity changed');
		if (typeof data.node_id !== 'string' || !data.node_id || repositoryNodeId !== null && repositoryNodeId !== data.node_id) refuse('authority', 'the repository identity changed');
		if (data.permissions?.push === false || data.archived === true || data.disabled === true) refuse('permission', 'the chosen repository does not accept writes');
		repositoryId = String(data.id);
		repositoryNodeId = data.node_id;
		branch ||= data.default_branch;
		if (!validGitBranch(branch)) refuse('config', 'choose an initialized repository and branch');
		return Object.freeze({id: repositoryId, branch, folder: chosen.folder});
	}
	async function head() {
		const data = confirmed(await request('POST', '/graphql', {query: HEAD, variables: {repository: repositoryNodeId, branch: 'refs/heads/' + branch}}), 200);
		if (data.errors?.some(error => error.type === 'FORBIDDEN')) refuse('permission', 'GitHub refused access to this branch');
		if (data.errors?.some(error => error.type !== 'NOT_FOUND')) refuse('provider', 'GitHub could not read the chosen branch');
		const repository = data.data?.node, ref = repository?.ref;
		if (!repository) refuse('authority', 'the repository identity changed');
		if (!ref) refuse('missing_root', 'the chosen branch is unavailable');
		if (repository.id !== repositoryNodeId || typeof ref.id !== 'string' || !ref.id || branchNodeId !== null && ref.id !== branchNodeId) refuse('authority', 'the branch identity changed');
		if (String(repository.databaseId) !== repositoryId || repository.nameWithOwner?.toLowerCase() !== chosen.repository.toLowerCase()) refuse('authority', 'the repository identity changed');
		if (repository.isArchived || !['WRITE', 'MAINTAIN', 'ADMIN'].includes(repository.viewerPermission)) refuse('permission', 'the chosen repository does not accept writes');
		if (ref.target?.__typename !== 'Commit' || !SHA.test(ref.target?.oid || '')) refuse('response', 'GitHub returned a different branch');
		branchNodeId = ref.id;
		return ref.target.oid;
	}
	function keepCommitTree(commit, tree) {
		if (commitTrees.has(commit)) return tree;
		if (commitTrees.size >= 32) commitTrees.delete(commitTrees.keys().next().value);
		commitTrees.set(commit, tree);
		return tree;
	}
	async function current() {
		if (!repositoryNodeId) await identity();
		const commit = await head();
		if (cached?.commit === commit) return cached;
		let tree = commitTrees.get(commit);
		if (!tree) {
			const data = confirmed(await request('GET', '/git/commits/' + commit), 200);
			if (data.sha !== commit || !SHA.test(data.tree?.sha || '')) refuse('response', 'GitHub returned a different commit');
			tree = keepCommitTree(commit, data.tree.sha);
		}
		return {commit, tree};
	}
	async function treeAt(sha, recursive = false, walk = false) {
		const tree = confirmed(await request('GET', '/git/trees/' + sha + (recursive ? '?recursive=1' : ''), undefined, 32 * 1024 * 1024), 200);
		if (walk && tree.sha === sha && tree.truncated === true) return null;
		if (tree.sha !== sha || tree.truncated !== false || !Array.isArray(tree.tree)) refuse('listing', 'GitHub returned an incomplete tree');
		return tree.tree;
	}
	async function walkedTree(folderSha) {
		const out = [], queue = [{sha: folderSha, at: ''}];
		while (queue.length) {
			const {sha, at} = queue.shift();
			for (const row of await directTree(sha)) {
				const path = at + row.path;
				out.push({...row, path});
				if (row.type === 'tree') queue.push({sha: row.sha, at: path + '/'});
			}
		}
		return out;
	}
	const validGitEntry = row => !!(row && (
		row.type === 'tree' && row.mode === '040000' ||
		row.type === 'blob' && ['100644', '100755', '120000'].includes(row.mode) && Number.isSafeInteger(row.size) && row.size >= 0 ||
		row.type === 'commit' && row.mode === '160000'
	));
	const orderTreeKey = (a, b) => {
		const count = Math.min(a.length, b.length);
		for (let index = 0; index < count; index++) if (a[index] !== b[index]) return a[index] - b[index];
		return a.length - b.length;
	};
	async function hashTreeEntries(entries) {
		const prepared = entries.map(row => {
			const name = row.name ?? row.path.slice(row.path.lastIndexOf('/') + 1), directory = row.type === 'tree';
			return {sha: row.sha, sort: encoder.encode(name + (directory ? '/' : '')), header: encoder.encode((directory ? '40000' : row.mode) + ' ' + name + '\0')};
		}).sort((a, b) => orderTreeKey(a.sort, b.sort));
		const length = prepared.reduce((sum, row) => sum + row.header.length + 20, 0), header = encoder.encode('tree ' + length + '\0');
		const bytes = new Uint8Array(header.length + length); bytes.set(header); let at = header.length;
		for (const entry of prepared) {
			bytes.set(entry.header, at); at += entry.header.length;
			bytes.set(Uint8Array.from(entry.sha.match(/../g), hex => Number.parseInt(hex, 16)), at); at += 20;
		}
		return [...new Uint8Array(await crypto.subtle.digest('SHA-1', bytes))].map(byte => byte.toString(16).padStart(2, '0')).join('');
	}
	async function directTree(sha) {
		const rows = await treeAt(sha, false), names = new Set();
		for (const row of rows) {
			if (!row || typeof row.path !== 'string' || !row.path || !row.path.isWellFormed() || row.path === '.' || row.path === '..' ||
				/[/\0]/.test(row.path) || names.has(row.path) || !SHA.test(row.sha || '') || !validGitEntry(row))
				refuse('listing', 'GitHub returned an invalid tree entry');
			names.add(row.path);
		}
		if (await hashTreeEntries(rows) !== sha) refuse('listing', 'GitHub returned an incomplete or altered tree');
		return rows;
	}
	async function walkToFolder(rootTree) {
		let sha = rootTree;
		const spine = [];
		for (const part of folderParts) {
			const entries = await directTree(sha);
			spine.push({sha, part, entries});
			const row = entries.find(entry => entry.path === part);
			if (!row) return {rootTree, spine, folderSha: null};
			if (row.type !== 'tree' || row.mode !== '040000') refuse('authority', 'the chosen folder is not a directory');
			sha = row.sha;
		}
		return {rootTree, spine, folderSha: sha};
	}
	async function completeFolderTree(folderSha, checkBeforeHash = null) {
		if (!folderSha) {
			const empty = new Map();
			checkBeforeHash?.(empty);
			return {folderEntries: empty, rows: empty};
		}
		const relative = new Map(), children = new Map([['', []]]), prefixed = [];
		for (const row of await treeAt(folderSha, true, true) ?? await walkedTree(folderSha)) {
			if (!row || typeof row.path !== 'string' || !row.path.isWellFormed() || row.path.includes('\0') ||
				row.path.split('/').some(part => !part || part === '.' || part === '..') || relative.has(row.path) || !SHA.test(row.sha || '') ||
				!validGitEntry(row)) refuse('listing', 'GitHub returned an invalid tree entry');
			relative.set(row.path, row); if (row.type === 'tree') children.set(row.path, []);
			prefixed.push({...row, path: prefix + row.path});
		}
		const rows = rowsFrom(prefixed);
		checkBeforeHash?.(rows);
		for (const row of relative.values()) {
			const slash = row.path.lastIndexOf('/'), parent = slash < 0 ? '' : row.path.slice(0, slash);
			if (!children.has(parent)) refuse('listing', 'GitHub omitted a tree ancestor');
			children.get(parent).push(row);
		}
		for (const path of [...children.keys()].sort((a, b) => b.split('/').length - a.split('/').length || b.length - a.length)) {
			if (await hashTreeEntries(children.get(path)) !== (path ? relative.get(path).sha : folderSha))
				refuse('listing', 'GitHub returned an incomplete or altered tree');
		}
		return {folderEntries: new Map(prefixed.map(row => [row.path, row])), rows};
	}
	async function rebuildRootFromSpine(spine, nextFolderSha) {
		let childSha = nextFolderSha;
		const nextSpine = new Array(folderParts.length);
		for (let index = folderParts.length - 1; index >= spine.length; index--) {
			const entries = childSha ? [{path: folderParts[index], mode: '040000', type: 'tree', sha: childSha}] : [];
			childSha = entries.length ? await hashTreeEntries(entries) : null;
			nextSpine[index] = {sha: childSha, part: folderParts[index], entries};
		}
		for (let index = spine.length - 1; index >= 0; index--) {
			const level = spine[index], entries = level.entries.filter(row => row.path !== level.part);
			if (childSha) entries.push({path: level.part, mode: '040000', type: 'tree', sha: childSha});
			childSha = entries.length || index === 0 ? await hashTreeEntries(entries) : null;
			nextSpine[index] = {sha: childSha, part: level.part, entries};
		}
		return {rootTree: childSha, spine: nextSpine, folderSha: nextFolderSha};
	}
	async function predictCommitted(spine, folderEntries, changes) {
		const leaves = new Map();
		for (const [fullPath, row] of folderEntries) {
			if (row.type !== 'tree') leaves.set(fullPath.slice(prefix.length), {mode: row.mode, type: row.type, sha: row.sha});
		}
		for (const {path, bytes} of changes) {
			const rel = path.slice(prefix.length);
			if (bytes === null) leaves.delete(rel);
			else leaves.set(rel, {mode: '100644', type: 'blob', sha: await gitBlobSha(bytes)});
		}
		let folderSha = null;
		if (leaves.size) {
			const dirs = new Map([['', []]]);
			const ensureDir = dir => {
				if (dirs.has(dir)) return;
				dirs.set(dir, []);
				const slash = dir.lastIndexOf('/');
				ensureDir(slash < 0 ? '' : dir.slice(0, slash));
			};
			for (const [rel, leaf] of leaves) {
				const slash = rel.lastIndexOf('/'), parent = slash < 0 ? '' : rel.slice(0, slash), name = slash < 0 ? rel : rel.slice(slash + 1);
				ensureDir(parent);
				dirs.get(parent).push({path: name, mode: leaf.mode, type: leaf.type, sha: leaf.sha});
			}
			const shas = new Map();
			for (const dir of [...dirs.keys()].sort((a, b) => b.split('/').length - a.split('/').length || b.length - a.length)) {
				const entries = [...dirs.get(dir)];
				for (const [childDir, childSha] of shas) {
					if (!childDir) continue;
					const slash = childDir.lastIndexOf('/'), parent = slash < 0 ? '' : childDir.slice(0, slash);
					if (parent === dir) entries.push({path: slash < 0 ? childDir : childDir.slice(slash + 1), mode: '040000', type: 'tree', sha: childSha});
				}
				shas.set(dir, await hashTreeEntries(entries));
			}
			folderSha = shas.get('');
		}
		return rebuildRootFromSpine(spine, folderSha);
	}
	async function markerRow(view) {
		const walked = await walkToFolder(view.tree);
		lastWalk = walked;
		if (!walked.folderSha) return null;
		const row = (await directTree(walked.folderSha)).find(entry => entry.path === MARKER);
		if (!row) return null;
		if (row.type !== 'blob' || !['100644', '100755'].includes(row.mode) || row.size !== 33) refuse('authority', 'the sync destination marker changed');
		return row;
	}
	async function acceptMarker(row) {
		try {
			if (!row || row.type !== 'blob' || !['100644', '100755'].includes(row.mode) || row.size !== 33) refuse('authority', 'the sync destination marker changed');
			const value = markerId((await read(prefix + MARKER, {rows: new Map([[prefix + MARKER, row]])})).bytes);
			if (marker !== null && marker !== value) refuse('authority', 'the sync destination marker changed');
			marker = value; markerRevision = row.sha; markerChecked = true;
		} catch (error) { if (writePass) writePass.failure ||= error; throw error; }
	}
	async function checkMarker({create = false, force = false} = {}) {
		if (markerChecked && !force) return;
		try {
			let view = await current();
			if (markerChecked && view.commit === markerCommit) return;
			let row = await markerRow(view);
			if (!row && create && !binding && marker === null) {
				const id = [...crypto.getRandomValues(new Uint8Array(16))].map(byte => byte.toString(16).padStart(2, '0')).join('');
				let issue;
				try { await publish(prepare(view, prefix + MARKER, encoder.encode(id + '\n'))); } catch (error) { issue = error; }
				row = await markerRow(view = await current());
				if (!row && issue) throw issue;
			}
			await acceptMarker(row);
			markerCommit = view.commit;
		} catch (error) { if (writePass) writePass.failure ||= error; throw error; }
	}
	function rowsFrom(tree) {
		const rows = new Map();
		for (const row of tree) {
			if (!row || typeof row.path !== 'string' || !row.path || row.path.includes('\0') || row.path.split('/').some(part => !part || part === '.' || part === '..')) refuse('listing', 'GitHub returned an invalid tree entry');
			if (prefix.startsWith(row.path + '/') && row.type !== 'tree') refuse('authority', 'the chosen folder is not a directory');
			if (!row.path.startsWith(prefix)) continue;
			const rel = row.path.slice(prefix.length), slash = rel.indexOf('/');
			if (slash !== -1 && !areaName(rel, 'files') && !['.rapier-cards', '.rapier-settings'].includes(rel.slice(0, slash)) && !/^\.rapier\/(?:history|removed)(?:\/[^/]+)?$/.test(rel)) continue;
			if (rows.has(row.path) || !SHA.test(row.sha || '')) refuse('listing', 'GitHub returned an invalid tree entry');
			if (row.type === 'tree' && row.mode === '040000') { rows.set(row.path, row); continue; }
			if (row.type !== 'blob' || !['100644', '100755'].includes(row.mode)) refuse('authority', 'the sync folder contains a link or submodule');
			if (!Number.isSafeInteger(row.size) || row.size < 0 || row.size > MAX_BYTES) refuse('too_large', 'the repository file exceeds the sync limit');
			rows.set(row.path, row);
		}
		return rows;
	}
	async function snapshot() {
		try {
			await checkMarker();
			const view = await current();
			if (cached?.commit === view.commit) return cached;
			const restored = await restoreSnapshot(view);
			if (restored) { cached = restored; return cached; }
			const walked = lastWalk?.rootTree === view.tree ? lastWalk : await walkToFolder(view.tree);
			lastWalk = walked;
			const {folderEntries, rows} = cached?.folderSha && cached.folderSha === walked.folderSha && cached.folderEntries
				? {folderEntries: cached.folderEntries, rows: cached.rows} : await completeFolderTree(walked.folderSha);
			const markerEntry = rows.get(prefix + MARKER);
			if (!markerEntry || markerEntry.sha !== markerRevision) await acceptMarker(markerEntry);
			const complete = {...view, spine: walked.spine, folderSha: walked.folderSha, folderEntries, rows};
			await saveSnapshot(complete);
			cached = complete;
			return cached;
		} catch (error) { if (writePass && ['authority', 'missing_root'].includes(error.code)) writePass.failure ||= error; throw error; }
	}
	async function read(path, view = null, probe) {
		const row = (view || (pollDepth && listing) || await snapshot()).rows.get(path);
		if (!row) return null;
		if (row.type !== 'blob') refuse('authority', 'the selected file is a directory');
		const parts = path.slice(prefix.length).split('/'), leaf = parts.pop(), area = areaName(path.slice(prefix.length), 'files') ? 'files' : parts.join('/'), name = area === 'files' ? path.slice(prefix.length) : leaf;
		if (ownedProbe(path, row, probe)) plainProbeName(name, probe.name, {area});
		else plainName(name, {area});
		const kept = path !== prefix + MARKER && verifiedBytes.get(row.sha);
		if (kept) return {bytes: kept.slice(), rev: row.sha};
		const listed = view || (pollDepth && listing);
		if (listed && path !== prefix + MARKER && ++passReads > 2) {
			for (const [other, next] of listed.rows) {
				if (blobsInFlight.size >= BLOB_AHEAD) break;
				if (other === path || other === prefix + MARKER || next.type !== 'blob' || next.size > MAX_PREFETCH_BYTES || verifiedBytes.has(next.sha) || blobsInFlight.has(next.sha)) continue;
				blob(next).catch(() => {});
			}
		}
		return {bytes: (await blob(row)).slice(), rev: row.sha};
	}
	function blob(row) {
		let pending = blobsInFlight.get(row.sha);
		if (pending) return pending;
		pending = (async () => {
			const response = await request('GET', '/git/blobs/' + row.sha, undefined, row.size, 'application/vnd.github.raw+json');
			if (response.status !== 200 || response.bytes.length !== row.size || await gitBlobSha(response.bytes) !== row.sha) refuse('response', 'GitHub file bytes did not match their revision');
			keepBytes(row.sha, response.bytes);
			return response.bytes;
		})().finally(() => blobsInFlight.delete(row.sha));
		blobsInFlight.set(row.sha, pending);
		return pending;
	}
	const writeContext = () => ({markerRevision, gate: null, failure: null});
	async function writing(run, forceMarker = false) {
		let write = writePass;
		if (write?.failure) throw write.failure;
		try {
			await checkMarker({force: forceMarker});
			write ||= writeContext();
			return await run(write);
		} catch (error) {
			if (write && (['authority', 'missing_root'].includes(error.code) || error.refMoved)) write.failure ||= error;
			throw error;
		}
	}
	async function beforeWrite(write, view) {
		if (!write || !SHA.test(write.markerRevision || '')) refuse('authority', 'GitHub has no validated destination marker');
		if (write.failure) throw write.failure;
		write.gate ??= (async () => {
			if (markerRevision !== write.markerRevision || view.rows?.get(prefix + MARKER)?.sha !== write.markerRevision || view.rows.get(prefix + MARKER).size !== 33)
				refuse('authority', 'the sync destination marker changed before writing');
			if (await head() !== view.commit) throw Object.assign(plainConflict(), {refMoved: true});
		})().catch(error => { write.failure = error; throw error; });
		return write.gate;
	}
	const prepare = (view, path, bytes) => ({
		view, sha: bytes === null ? null : gitBlobSha(bytes),
		changes: [{path, bytes}],
		input: {branch: {id: branchNodeId}, expectedHeadOid: view.commit,
			message: {headline: 'Rapier: 1 file updated'},
			fileChanges: bytes === null ? {deletions: [{path}]} : {additions: [{path, contents: base64(bytes)}]}},
	});
	async function publishReused(proposed) {
		if (!proposed.view.rows || !proposed.view.tree) return null;
		const known = new Set([...proposed.view.rows.values()].filter(row => row.type === 'blob').map(row => row.sha)), entries = [];
		let saved = 0;
		for (const {path, bytes} of proposed.changes) {
			const sha = bytes === null ? null : await gitBlobSha(bytes), reuse = sha !== null && known.has(sha);
			if (reuse) saved += bytes.length;
			entries.push({path, mode: proposed.view.rows.get(path)?.mode || '100644', type: 'blob', sha, bytes: reuse || bytes === null ? null : bytes});
		}
		if (saved < REUSE_FLOOR) return null;
		const made = async (path, body, method = 'POST', status = 201) => { const response = await request(method, path, body); return response.status === status ? jsonBody(response) : null; };
		for (const row of entries) {
			if (row.bytes && (await made('/git/blobs', {content: base64(row.bytes), encoding: 'base64'}))?.sha !== row.sha) return null;
			delete row.bytes;
		}
		const tree = await made('/git/trees', {base_tree: proposed.view.tree, tree: entries});
		if (!SHA.test(tree?.sha || '')) return null;
		const message = proposed.batchMessage || proposed.input.message.headline;
		const commit = await made('/git/commits', {message, tree: tree.sha, parents: [proposed.view.commit]});
		if (!SHA.test(commit?.sha || '')) return null;
		const moved = await made('/git/refs/heads/' + branch.split('/').map(encodeURIComponent).join('/'), {sha: commit.sha, force: false}, 'PATCH', 200);
		if (moved?.object?.sha === commit.sha) return commit.sha;
		const now = await head();
		if (now === commit.sha) return commit.sha;
		if (now !== proposed.view.commit) throw Object.assign(plainConflict(), {refMoved: true});
		return null;
	}
	async function publish(proposed, write, probe) {
		if (markerChecked) await beforeWrite(write, proposed.view);
		let response = null;
		const reused = await publishReused(proposed);
		if (!reused) try { response = await request('POST', '/graphql', {query: COMMIT, variables: {input: proposed.input}}); }
		catch (error) {
			if (['auth', 'permission', 'rate', 'quota', 'too_large'].includes(error?.code)) error.uncommitted = true;
			throw error;
		}
		const data = reused ? {data: {createCommitOnBranch: {commit: {oid: reused}}}} : confirmed(response, 200);
		if (Array.isArray(data.errors) && data.errors.length) {
			if (await head() !== proposed.view.commit) throw Object.assign(plainConflict(), {refMoved: true});
			const detail = data.errors.map(error => String(error?.message || '')).join(' ');
			const code = /too large|100 ?mb|maximum.*blob/i.test(detail) ? 'too_large'
				: /quota|size limit|disk|exceed/i.test(detail) ? 'quota'
				: data.errors.some(error => error.type === 'FORBIDDEN') ? 'permission' : 'provider';
			throw fail(code, 'GitHub refused the conditional commit', {uncommitted: true});
		}
		const oid = data.data?.createCommitOnBranch?.commit?.oid;
		if (!SHA.test(oid || '')) refuse('response', 'GitHub did not confirm publication');
		const commit = confirmed(await request('GET', '/git/commits/' + oid), 200);
		if (commit.sha !== oid || commit.parents?.length !== 1 || commit.parents[0]?.sha !== proposed.view.commit || !SHA.test(commit.tree?.sha || '')) refuse('response', 'GitHub did not confirm the observed parent');
		if (proposed.batchMessage && !sameMessage(commit.message, proposed.batchMessage)) refuse('response', 'GitHub did not confirm the declared batch authority');
		keepCommitTree(oid, commit.tree.sha);
		const baseSpine = proposed.view.spine || (lastWalk?.rootTree === proposed.view.tree ? lastWalk.spine : null);
		const baseEntries = proposed.view.folderEntries || (lastWalk?.rootTree === proposed.view.tree && !lastWalk.folderSha ? new Map() : null);
		let walked = null;
		if (baseSpine && baseEntries) {
			const predicted = await predictCommitted(baseSpine, baseEntries, proposed.changes);
			if (predicted.rootTree === commit.tree.sha) walked = predicted;
		}
		walked ||= await walkToFolder(commit.tree.sha);
		lastWalk = walked;
		const checkReturnedMarker = rows => {
			if (markerChecked && (rows.get(prefix + MARKER)?.sha !== markerRevision || rows.get(prefix + MARKER)?.size !== 33))
				refuse('authority', 'the sync destination marker changed');
		};
		const {folderEntries, rows} = await completeFolderTree(walked.folderSha, checkReturnedMarker), kept = [];
		for (const {path, bytes} of proposed.changes) {
			const row = rows.get(path), sha = bytes === null ? null : await gitBlobSha(bytes);
			if (bytes === null ? !!row : row?.type !== 'blob' || row.sha !== sha || row.size !== bytes.length) refuse('response', 'GitHub did not confirm the submitted file');
			if (probe && path === probe.path && bytes !== null) {
				if (!ownedProbe(path, row, probe)) refuse('authority', 'GitHub did not confirm the owned setup file');
				plainProbeName(path.slice(prefix.length), probe.name);
			}
			if (bytes !== null && path !== prefix + MARKER) kept.push([sha, bytes.slice()]);
		}
		const complete = {commit: oid, tree: commit.tree.sha, spine: walked.spine, folderSha: walked.folderSha, folderEntries, rows};
		if (markerChecked) await saveSnapshot(complete);
		for (const [sha, bytes] of kept) keepBytes(sha, bytes);
		cached = complete;
		if (listing) listing = complete;
		return {commit: oid, tree: commit.tree.sha, sha: await proposed.sha};
	}
	function checkChange(view, path, bytes, condition) {
		const absent = condition?.ifAbsent === true, rev = condition?.ifRev;
		if (absent ? bytes === null || rev !== undefined : typeof rev !== 'string' || !SHA.test(rev)) refuse('conditional', 'a file needs exactly one observed write condition');
		const prior = view.rows.get(path);
		if (prior && prior.type !== 'blob') throw plainConflict();
		if (absent ? !!prior : prior && prior.sha !== rev) throw plainConflict();
		if (!absent && !prior) { if (bytes === null) return false; throw plainConflict(); }
		for (const [name, row] of view.rows) if (path.startsWith(name + '/') && row.type !== 'tree') throw plainConflict();
		return true;
	}
	async function mutate(path, bytes, condition, write, probe) {
		const view = await snapshot();
		if (!checkChange(view, path, bytes, condition)) return false;
		const result = await publish(prepare(view, path, bytes), write, probe);
		return bytes === null ? true : {rev: result.sha};
	}
	async function captureBatch(manifest, bodies) {
		if (!manifest || !Array.isArray(manifest.operations) || !Array.isArray(bodies) || !manifest.operations.length ||
			manifest.operations.length !== bodies.length || manifest.operations.length > BATCH_LIMITS.operations) refuse('batch_limit', 'the declared batch exceeds the provider packing limit');
		let declared;
		try { declared = structuredClone(manifest); } catch { refuse('batch', 'the declared batch is invalid'); }
		const payloads = bodies.map(bytes => plainBytes(bytes, MAX_BYTES).slice());
		if (payloads.length > 1 && payloads.reduce((sum, bytes) => sum + bytes.length, 0) > BATCH_LIMITS.bytes) refuse('batch_limit', 'the declared batch exceeds the provider packing limit');
		if (!/^[0-9a-f]{32}$/.test(declared.id || '') || !SHA.test(declared.expectedHead || '') || declared.place !== rootPlace()) refuse('authority', 'the declared batch names another destination');
		const ids = new Set(), paths = new Set(), changes = [], receipts = [], dependencies = new Map();
		for (let index = 0; index < declared.operations.length; index++) {
			const row = declared.operations[index], body = payloads[index];
			if (!row || !/^[0-9a-f]{32}$/.test(row.id || '') || ids.has(row.id) || !['put', 'remove'].includes(row.op) ||
				!['notes', 'files', '.rapier-cards', '.rapier-settings'].includes(row.area) || !/^[0-9a-f]{64}$/.test(row.sha256 || '') ||
				row.dependencies !== undefined && !Array.isArray(row.dependencies) || await digest(body) !== row.sha256) refuse('batch', 'the declared batch does not match its retained bytes');
			if (row.op === 'remove' && await gitBlobSha(body) !== row.condition?.ifRev) refuse('batch', 'the declared removal does not match its retained revision');
			const absent = row.condition?.ifAbsent === true, revision = row.condition?.ifRev;
			if (absent ? row.op === 'remove' || revision !== undefined : typeof revision !== 'string' || !SHA.test(revision)) refuse('conditional', 'a file needs exactly one observed write condition');
			const path = prefix + areaPrefix(row.area === 'notes' ? '' : row.area) + userName(row.name, row.area === 'notes' ? '' : row.area);
			if (paths.has(path)) refuse('batch', 'the declared batch contains a repeated file');
			const referenced = new Set();
			for (const dependency of row.dependencies || []) {
				if (!dependency || !['files', '.rapier-settings'].includes(dependency.area) || !/^[0-9a-f]{64}$/.test(dependency.sha256 || '') ||
					!Number.isSafeInteger(dependency.size) || dependency.size < 0 || dependency.size > MAX_BYTES) refuse('batch', 'the declared dependency is invalid');
				const target = prefix + areaPrefix(dependency.area) + userName(dependency.name, dependency.area), prior = dependencies.get(target);
				if (referenced.has(target) || prior && (prior.sha256 !== dependency.sha256 || prior.size !== dependency.size)) refuse('batch', 'the declared dependencies disagree');
				referenced.add(target); dependencies.set(target, {path: target, sha256: dependency.sha256, size: dependency.size});
			}
			ids.add(row.id); paths.add(path);
			changes.push({path, bytes: row.op === 'put' ? body : null, condition: row.condition});
			receipts.push({id: row.id, rev: row.op === 'put' ? await gitBlobSha(body) : null, sha256: row.op === 'put' ? row.sha256 : null});
		}
		for (const path of paths) if ([...paths].some(other => other.startsWith(path + '/'))) throw plainConflict();
		const authority = encoder.encode(canonicalBatch(declared));
		if (authority.length > 1024 * 1024) refuse('batch_limit', 'the declared batch exceeds the provider authority limit');
		const message = {headline: 'Rapier: ' + changes.length + ' files updated',
			body: 'Rapier-Batch: ' + declared.id + '\nRapier-Batch-Authority: sha256:' + await digest(authority)};
		return {declared, changes, receipts, dependencies: [...dependencies.values()], message, batchMessage: message.headline + '\n\n' + message.body};
	}
	async function checkBatchDependencies(view, changes, receipts, dependencies) {
		const proposed = new Map(changes.map((change, index) => [change.path, {bytes: change.bytes, sha256: receipts[index].sha256}])), verified = new Map();
		for (const dependency of dependencies) {
			if (proposed.has(dependency.path)) {
				const row = proposed.get(dependency.path);
				if (row.bytes === null || row.bytes.length !== dependency.size || row.sha256 !== dependency.sha256) refuse('dependency', 'the declared dependency does not match this cohort');
				continue;
			}
			const row = view.rows.get(dependency.path);
			if (row?.type !== 'blob' || !['100644', '100755'].includes(row.mode) || row.size !== dependency.size) refuse('dependency', 'the dependency changed at the original observed head');
			if (!verified.has(row.sha)) {
				const actual = await read(dependency.path, view);
				verified.set(row.sha, {size: actual.bytes.length, sha256: await digest(actual.bytes)});
			}
			const actual = verified.get(row.sha);
			if (actual.size !== dependency.size || actual.sha256 !== dependency.sha256) refuse('dependency', 'the dependency changed at the original observed head');
		}
	}
	async function commitBatch(manifest, bodies) {
		const {declared, changes, receipts, dependencies, message, batchMessage} = await captureBatch(manifest, bodies);
		return writing(async write => {
			const view = await snapshot();
			if (view.commit !== declared.expectedHead) return {id: declared.id, place: declared.place, expectedHead: declared.expectedHead,
				reason: 'head_changed', evidence: 'preflight', operations: declared.operations.map(({id, sha256}) => ({id, sha256}))};
			for (const change of changes) {
				if (!checkChange(view, change.path, change.bytes, change.condition)) throw plainConflict();
			}
			await checkBatchDependencies(view, changes, receipts, dependencies);
			await admit(write);
			const result = await publish({view, changes, batchMessage, input: {branch: {id: branchNodeId}, expectedHeadOid: declared.expectedHead,
				message, fileChanges: {
					additions: changes.filter(row => row.bytes !== null).map(row => ({path: row.path, contents: base64(row.bytes)})),
					deletions: changes.filter(row => row.bytes === null).map(row => ({path: row.path})),
				}}}, write);
			return {id: declared.id, place: declared.place, expectedHead: declared.expectedHead, commit: result.commit, tree: result.tree, receipts};
		});
	}
	async function readBatch(manifest, bodies) {
		const {declared, changes, receipts, dependencies, batchMessage} = await captureBatch(manifest, bodies);
		if (!repositoryId || !repositoryNodeId || !branchNodeId || !marker) refuse('authority', 'batch recovery needs the original destination binding');
		const markerSha = await gitBlobSha(encoder.encode(marker + '\n')), commits = new Map();
		const commitAt = async oid => {
			if (commits.has(oid)) return commits.get(oid);
			const value = confirmed(await request('GET', '/git/commits/' + oid, undefined, 1024 * 1024), 200);
			if (value.sha !== oid || !SHA.test(value.tree?.sha || '') || typeof value.message !== 'string' || !Array.isArray(value.parents) || value.parents.length > BATCH_HISTORY_LIMIT ||
				value.parents.some(row => !SHA.test(row?.sha || '') || row.sha === oid) || new Set(value.parents.map(row => row.sha)).size !== value.parents.length)
				refuse('response', 'GitHub returned invalid commit ancestry');
			commits.set(oid, value); return value;
		};
		const markerAt = rows => {
			const row = rows.get(prefix + MARKER);
			if (row?.type !== 'blob' || !['100644', '100755'].includes(row.mode) || row.size !== 33 || row.sha !== markerSha) refuse('authority', 'the sync destination marker changed');
		};
		const walkAndComplete = async rootTree => {
			const walked = await walkToFolder(rootTree);
			const completed = await completeFolderTree(walked.folderSha);
			return {...walked, ...completed};
		};
		const latest = await commitAt(await head()), latestTree = await walkAndComplete(latest.tree.sha); markerAt(latestTree.rows);
		const pending = [latest.sha], seen = new Set(), found = []; let reached = false;
		while (pending.length) {
			const oid = pending.shift();
			reached ||= oid === declared.expectedHead;
			if (oid === declared.expectedHead || seen.has(oid)) continue;
			if (seen.size === BATCH_HISTORY_LIMIT) return null;
			seen.add(oid); const row = await commitAt(oid);
			if (sameMessage(row.message, batchMessage)) {
				if (row.parents.length !== 1 || row.parents[0].sha !== declared.expectedHead) refuse('response', 'GitHub returned a batch with a different original parent');
				found.push(row); if (found.length > 1) refuse('batch_ambiguous', 'GitHub returned more than one possible batch publication');
			}
			pending.push(...row.parents.map(parent => parent.sha));
		}
		if (!found.length) return reached ? false : null;
		const visiting = new Set(), checked = new Set();
		const ancestry = oid => {
			if (oid === declared.expectedHead || checked.has(oid)) return;
			if (visiting.has(oid)) refuse('response', 'GitHub returned cyclic commit ancestry');
			visiting.add(oid);
			for (const parent of commits.get(oid).parents) ancestry(parent.sha);
			visiting.delete(oid); checked.add(oid);
		};
		ancestry(latest.sha);
		const result = found[0], original = await commitAt(declared.expectedHead), before = await walkAndComplete(original.tree.sha);
		markerAt(before.rows);
		const after = result.sha === latest.sha ? latestTree : await walkAndComplete(result.tree.sha); markerAt(after.rows);
		const view = {commit: original.sha, tree: original.tree.sha, rows: before.rows};
		await checkBatchDependencies(view, changes, receipts, dependencies);
		const expected = new Map([...before.folderEntries].filter(([, row]) => row.type !== 'tree'));
		for (let index = 0; index < changes.length; index++) {
			const change = changes[index];
			if (!checkChange(view, change.path, change.bytes, change.condition)) throw plainConflict();
			if (change.bytes === null) expected.delete(change.path);
			else expected.set(change.path, {type: 'blob', sha: receipts[index].rev, size: change.bytes.length, mode: null});
		}
		for (const [path, row] of after.folderEntries) {
			if (row.type === 'tree') {
				if (!changes.some(change => change.path.startsWith(path + '/')) && before.folderEntries.get(path)?.sha !== row.sha) refuse('response', 'GitHub changed an undeclared directory');
				continue;
			}
			const kept = expected.get(path);
			if (!kept || kept.type !== row.type || kept.sha !== row.sha || kept.size !== row.size ||
				(kept.mode === null ? !['100644', '100755'].includes(row.mode) : kept.mode !== row.mode)) refuse('response', 'GitHub did not confirm the exact declared batch tree');
			expected.delete(path);
		}
		if (expected.size) refuse('response', 'GitHub omitted an undeclared file from the batch tree');
		for (const [path, row] of before.folderEntries) if (row.type === 'tree' && !after.folderEntries.has(path) && !changes.some(change => change.path.startsWith(path + '/')))
			refuse('response', 'GitHub omitted an undeclared directory from the batch tree');
		const rebuilt = await rebuildRootFromSpine(before.spine, after.folderSha);
		if (rebuilt.rootTree !== result.tree.sha) refuse('response', 'GitHub changed an undeclared directory');
		return {id: declared.id, place: declared.place, expectedHead: declared.expectedHead, commit: result.sha, tree: result.tree.sha, receipts};
	}
	function admit(write) {
		ready ??= (async () => {
			const name = '.rapier-plain-check-' + crypto.randomUUID(), path = prefix + plainProbeName(name, name);
			const first = new Uint8Array([1, 2, 3]), second = new Uint8Array([3, 2, 1]);
			const probe = {name, path, sha: await gitBlobSha(first)};
			await mutate(path, first, {ifAbsent: true}, write, probe);
			const created = {commit: cached.commit, tree: cached.tree};
			const view = await snapshot(), old = view.rows.get(path);
			if (!old || old.sha !== probe.sha) refuse('conditional', 'GitHub did not preserve the setup file');
			probe.sha = await gitBlobSha(second);
			const update = await publish(prepare(view, path, second), write, probe);
			try { await publish(prepare(view, path, null), write, probe); refuse('conditional', 'GitHub did not enforce conditional publication'); }
			catch (error) { if (error.code !== 'conflict') throw error; }
			const actual = await read(path, null, probe);
			if (!actual || actual.rev !== update.sha || !sameBytes(actual.bytes, second)) refuse('conditional', 'GitHub did not preserve the refused change');
			if (await mutate(path, null, {ifRev: update.sha}, write, probe) !== true) refuse('conditional', 'GitHub did not confirm conditional removal of the setup file');
			await keepAdmission({probe: name, created, updated: {commit: update.commit, tree: update.tree}, removed: {commit: cached.commit, tree: cached.tree}});
			admitted = true;
			return true;
		})();
		ready.catch(() => { ready = null; });
		return ready;
	}
	const connect = ({reconnect: kept = false} = {}) => kept ? reconnect() : writing(write => admit(write), true);
	const poll = plainPoll(async () => {
		if (firstPoll) { await checkMarker({force: true}); firstPoll = false; }
		listing = await snapshot();
	});
	async function destinationIdentity({create = false} = {}) {
		if (writePass?.failure) throw writePass.failure;
		try { await checkMarker({create: create === true, force: true}); }
		catch (error) { if (writePass) writePass.failure ||= error; throw error; }
		return Object.freeze({repositoryId, repositoryNodeId, branchNodeId, branch, marker});
	}
	const areas = new Map();
	function area(parts) {
		const own = parts.join('/'), at = prefix + areaPrefix(own);
		return Object.freeze({
			pause: http.pause, connect,
			async beginPoll() { await poll.begin(); if (!pollDepth) { writePass = writeContext(); passReads = 0; } pollDepth++; },
			endPoll() { poll.end(); if (pollDepth) pollDepth--; if (!pollDepth) writePass = null; },
			destinationIdentity,
			commitBatch: parts.length ? undefined : commitBatch,
			readBatch: parts.length ? undefined : readBatch,
			batchLimits: parts.length ? undefined : BATCH_LIMITS,
			get observedHead() {
				return admitted && listing ? listing.commit : null;
			},
			get binding() {
				if (!markerChecked) refuse('connection', 'connect the github repository first.');
				return Object.freeze({repositoryId, repositoryNodeId, branchNodeId, branch, marker, ...(admission ? {admission} : {})});
			},
			get place() {
				if (!admitted) refuse('connection', 'connect the github repository first.');
				return JSON.stringify(['github', repositoryId, branch, chosen.folder, marker, ...parts]);
			},
			area(name) {
				if (parts.length || !['files', '.rapier-cards', '.rapier-settings', '.rapier/history', '.rapier/removed'].includes(name)) refuse('authority', 'area');
				if (!areas.has(name)) areas.set(name, area(name.split('/')));
				return areas.get(name);
			},
			async list() {
				await poll.read(); http.check();
				const rows = [];
				for (const [path, row] of listing.rows) {
					const name = path.startsWith(prefix) && path !== prefix + MARKER ? areaName(path.slice(prefix.length), own) : null;
					if (name === null) continue;
					if (row.type === 'blob') { rows.push({name, rev: row.sha, size: row.size}); continue; }
					if (own === 'files') { if (name.slice(name.lastIndexOf('/') + 1).startsWith('.')) rows.push({name, rev: row.sha}); continue; }
					try { plainName(name, {area: own}); }
					catch (error) {
						if (error.code !== 'authority') throw error;
						rows.push({name, rev: row.sha});
					}
				}
				return rows;
			},
			get(name) { return read(at + userName(name, own)); },
			async put(name, bytes, condition = {}) {
				const path = at + userName(name, own), copy = plainBytes(bytes, MAX_BYTES).slice();
				return writing(async write => { await admit(write); return mutate(path, copy, condition, write); });
			},
			async remove(name, condition = {}) { const path = at + userName(name, own); return writing(async write => { await admit(write); return mutate(path, null, condition, write); }); },
		});
	}
	return area([]);
}

// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {createProviderSession} from '../notes/sync-provider-session.mjs';
import {createRememberedDevice} from '../notes/sync-device.mjs';
import {owned} from './witnesses/_notes-rig.mjs';
import {otherWorld, REGISTRATIONS} from './witnesses/_other-storage-fakes.mjs';

const storage = () => { const data = new Map(); return {getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value), removeItem: key => data.delete(key)}; };
function deviceStore() { let record = null; return {available: true, inspect: () => record, async update(change) { const next = change(record); if (next !== undefined) record = next; return record; }}; }

test('0001 a saved sign-in for a service no longer registered is not restored, and nothing signs in or connects', async () => {
	const row = owned('fence'), world = otherWorld(), remembered = deviceStore();
	const args = {folder: row.folder, provider: 'dropbox', mode: 'provider', fetch: world.fetch, pendingStorage: storage(),
		environment: {url: 'https://rapier.website/notes'}, listed: ['dropbox', 'drive', 'onedrive'].map(id => ({id, ready: true}))};
	const registered = createProviderSession({...args, registrations: REGISTRATIONS, device: createRememberedDevice({storage: remembered})});
	await registered.setRememberDevice(true);
	const url = await registered.beginSignIn(), callback = new URL(world.consent(url));
	await registered.finishSignIn(callback.search, callback.href);
	assert.equal(registered.status().authorized, true, 'the fixture signed in while registered');
	await registered.lock();
	const pending = {...REGISTRATIONS, dropbox: {...REGISTRATIONS.dropbox, clientId: ''}};
	const fenced = createProviderSession({...args, pendingStorage: storage(), registrations: pending, device: createRememberedDevice({storage: remembered})});
	await fenced.inspect();
	assert.equal(fenced.status().authorized, false, 'the kept sign-in stays on the device, unused');
	assert.equal(fenced.status().gate.soon, true);
	await assert.rejects(async () => fenced.beginSignIn(), error => error.code === 'unavailable');
	await assert.rejects(async () => fenced.plainConnect({place: 'Rapier Notes'}), error => error.code === 'unavailable');
	assert.ok(remembered.inspect(), 'the device record is kept, for a later build that registers the service');
});

import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {createPlainRelay} from '../notes/plain-relay.mjs';
const PRIVATE = ['http://storage.example.com', 'https://user:pw@storage.example.com', 'https://localhost', 'https://box.local',
	'https://127.0.0.1', 'https://10.1.2.3', 'https://172.16.0.9', 'https://192.168.1.20', 'https://169.254.169.254', 'https://100.64.0.1',
	'https://0.0.0.0', 'https://[::1]', 'https://[fe80::1]', 'https://[fd00::1]', 'https://[::ffff:10.0.0.1]'];
test('0002 the relay refuses a cleartext, credentialed, local or private storage address before opening a frame', async () => {
	let frames = 0;
	const document = {createElement: () => ({dataset: {}, setAttribute() {}, remove() {}}), body: {append() { frames++; }}};
	const relay = createPlainRelay({document, window: {addEventListener() {}}, origin: 'https://rapier.website', timeoutMs: 50});
	for (const address of PRIVATE) await assert.rejects(relay(address + '/Notes/A.md'), error => error.code === 'authority', address);
	assert.equal(frames, 0, 'no frame for a refused address');
});
test('0002 the relay page installs no request handler for a local or private target', async () => {
	const html = await readFile(new URL('../plain-storage.html', import.meta.url), 'utf8'), script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
	for (const target of PRIVATE.filter(address => address.startsWith('https://') && !address.includes('@'))) {
		const listeners = [], parent = {postMessage() {}};
		const context = vm.createContext({window: {parent}, document: {head: {append() {}}, body: {}, createElement: () => ({})}, URL, decodeURIComponent,
			location: {origin: 'https://rapier.website', hash: '#' + encodeURIComponent(new URL(target).origin)}, addEventListener: (type, fn) => listeners.push(type), fetch: () => { throw new Error('no fetch'); }});
		vm.runInContext(script, context);
		assert.deepEqual(listeners, [], target);
	}
});

import {plainKeySettings} from '../notes/sync-plain-keys.mjs';
test('0003 WebDAV and S3 settings take only a public HTTPS address', () => {
	const dav = endpoint => plainKeySettings('webdav', {endpoint, username: 'me', password: 'pw'});
	const s3 = endpoint => plainKeySettings('s3', {endpoint, bucket: 'notes', region: 'us-east-1', accessKeyId: 'AKIA', secretAccessKey: 'secret'});
	for (const endpoint of ['https://dav.example.net/notes/', 'https://cloud.example.com/remote.php/dav/files/me/']) assert.ok(dav(endpoint).endpoint, endpoint);
	for (const endpoint of ['https://s3.us-east-2.amazonaws.com', 's3.eu-central-1.wasabisys.com', 'https://minio.example.com:9000']) assert.ok(s3(endpoint).endpoint, endpoint);
	for (const endpoint of ['http://dav.example.net/notes/', 'https://me:pw@dav.example.net/notes/', 'https://dav.example.net/notes/?x=1', 'https://dav.example.net/notes/#a',
		'https://10.0.0.5/dav/', 'https://localhost/dav/', 'https://[::1]/dav/', 'https://nas.local/dav/'])
		assert.throws(() => dav(endpoint), error => error.code === 'connection', endpoint);
	for (const endpoint of ['http://minio.example.com', 'https://me:pw@s3.example.com', 'https://s3.example.com/?x=1', 'https://s3.example.com#a',
		'https://127.0.0.1:9000', 'https://192.168.1.20', '169.254.169.254', 'https://[fd00::2]'])
		assert.throws(() => s3(endpoint), error => error.code === 'connection', endpoint);
});

import {authorizeUrl as cloudflareAuthorizeUrl, createOAuthClient as createCloudflareOAuth} from '../notes/cloudflare-oauth.mjs';
const VERIFIER = 'v'.repeat(43);
const cloudflare = body => createCloudflareOAuth({clientId: 'client', redirectUri: 'https://rapier.website/notes',
	fetch: async () => new Response(JSON.stringify(body), {status: 200, headers: {'content-type': 'application/json'}})});
test('0004 the Cloudflare redirect is an exact https address', () => {
	const base = {clientId: 'client', scopes: ['offline_access'], state: 's'.repeat(16), challenge: 'c'.repeat(43)};
	assert.ok(cloudflareAuthorizeUrl({...base, redirectUri: 'https://rapier.website/notes'}));
	for (const redirectUri of ['http://rapier.website/notes', 'https://me:pw@rapier.website/notes', 'https://rapier.website/notes?x=1', 'https://rapier.website/notes#a', 'https:/rapier.website/notes'])
		assert.throws(() => cloudflareAuthorizeUrl({...base, redirectUri}), error => error.code === 'redirect', redirectUri);
});
test('0004 a token lifetime is finite and a refresh must return a usable bearer', async () => {
	for (const expires_in of [undefined, 0, -5, 'soon', Infinity, null]) {
		const token = await cloudflare({access_token: 'access', token_type: 'Bearer', expires_in}).exchange({code: 'code', verifier: VERIFIER});
		assert.equal(token.expiresIn, null, String(expires_in) + ' gives no lifetime, which the session refuses');
	}
	assert.equal((await cloudflare({access_token: 'access', token_type: 'bearer', expires_in: 7200}).exchange({code: 'code', verifier: VERIFIER})).expiresIn, 7200);
	const capped = await cloudflare({access_token: 'access', token_type: 'bearer', expires_in: 1e12}).exchange({code: 'code', verifier: VERIFIER});
	assert.ok(capped.expiresIn <= 30 * 86400, 'a lifetime past 30 days is cut to 30 days');
	await assert.rejects(cloudflare({access_token: '', token_type: 'bearer', expires_in: 60}).refresh({refreshToken: 'r'}), error => error.code === 'response');
	await assert.rejects(cloudflare({access_token: 'a', token_type: 'mac', expires_in: 60}).refresh({refreshToken: 'r'}), error => error.code === 'response');
	await assert.rejects(cloudflare({access_token: 'a', token_type: 'bearer'}).exchange({code: 'code', verifier: 'short'}), error => error.code === 'verifier');
});

test('0005 an expired sign-in proof is refused and removed', async () => {
	for (const [label, shift] of [['expired', 11 * 60 * 1000]]) {
		let clock = 1_800_000_000_000;
		const row = owned('pending-' + label), pendingStorage = storage();
		const session = createProviderSession({folder: row.folder, fetch: async () => { throw new Error('no request expected'); }, pendingStorage,
			config: {clientId: 'fixture', redirectUri: 'https://rapier.website/notes', scopes: ['workers-scripts.write', 'account-settings.read', 'offline_access'], browserRoundTripVerified: true},
			environment: {url: 'https://rapier.website/notes'}, now: () => clock});
		const auth = new URL(await session.beginSignIn());
		assert.ok(pendingStorage.getItem('rapier:provider:pending'), 'the proof is kept for the return');
		clock += shift;
		const callback = 'https://rapier.website/notes?code=fixture&state=' + auth.searchParams.get('state');
		await assert.rejects(session.finishSignIn(new URL(callback).search, callback), error => error.code === 'state', label);
		assert.equal(pendingStorage.getItem('rapier:provider:pending'), null, label + ' proof is removed');
		await row.folder.close();
	}
	const row = owned('pending-none'), session = createProviderSession({folder: row.folder, fetch: async () => { throw new Error('no request expected'); }, pendingStorage: storage(),
		config: {clientId: 'fixture', redirectUri: 'https://rapier.website/notes', scopes: ['workers-scripts.write', 'account-settings.read', 'offline_access'], browserRoundTripVerified: true}, environment: {url: 'https://rapier.website/notes'}});
	await assert.rejects(session.finishSignIn('?code=x&state=' + 's'.repeat(32), 'https://rapier.website/notes?code=x&state=' + 's'.repeat(32)), error => error.code === 'state', 'an unsolicited return');
	await row.folder.close();
});

test('0006 an unsolicited token fragment leaves the address before anything else runs', async () => {
	const engine = await readFile(new URL('../editor/engine.js', import.meta.url), 'utf8');
	const start = engine.indexOf('function _rapierCfConsumeCallback('), source = engine.slice(start, engine.indexOf('\nfunction ', start + 10));
	for (const hash of ['#access_token=leak', '#id_token=leak', '#token=leak&x=1', '#refresh_token=leak', '#code=leak', '#error=denied',
		'#state=only', '#a=1&access_token=leak']) {
		const replaced = [], consumed = [];
		const sandbox = {URLSearchParams, history: {replaceState: (_a, _b, value) => replaced.push(value)}, _rapierBootPathAndQuery: () => '/notes',
			_rapierNotesPart: {sync: {consume: context => consumed.push(context)}}, _rapierPartAvailable: () => true, _rapierPartReady: async () => true};
		vm.runInNewContext(source + '\n_rapierCfConsumeCallback(context);', {...sandbox, context: {hash, params: new URLSearchParams()}});
		assert.deepEqual(replaced, ['/notes'], `${hash} leaves the address`);
		assert.equal(consumed.length, 0, `${hash} is not a sign-in this page sent for`);
	}
	for (const hash of ['#n/abc', '#sync-verify', '']) {
		const replaced = [];
		vm.runInNewContext(source + '\n_rapierCfConsumeCallback(context);', {URLSearchParams, history: {replaceState: (_a, _b, value) => replaced.push(value)},
			_rapierBootPathAndQuery: () => '/notes', _rapierNotesPart: {sync: {consume() {}}}, _rapierPartAvailable: () => true,
			_rapierPartReady: async () => true, context: {hash, params: new URLSearchParams()}});
		assert.deepEqual(replaced, [], `${hash || 'no hash'} stays`);
	}
});

test('0006 the GitHub return page takes a minute of clock skew, refuses a proof dated further ahead and names Rapier Notes', async () => {
	const html = await readFile(new URL('../sync-return.html', import.meta.url), 'utf8'), script = /<script>([\s\S]*?)<\/script>/.exec(html)[1];
	const callback = 'https://rapier.website/sync/github', prefix = 'rapier:provider:pending';
	const run = (ahead, android = false) => {
		const saved = new Map([[prefix, JSON.stringify({provider: 'github', phase: 'authorize', clientId: 'fixture', redirectUri: callback,
			state: 's', verifier: 'v'.repeat(43), at: Date.now() + ahead})]]), replaced = [], nodes = {said: {textContent: ''}, open: {hidden: true}};
		const search = '?code=one&state=s', location = {origin: 'https://rapier.website', host: 'rapier.website', pathname: '/sync/github', search,
			replace: value => replaced.push(value)};
		const storage = {get length() { return saved.size; }, key: i => [...saved.keys()][i], getItem: key => saved.get(key) ?? null,
			setItem: (key, value) => saved.set(key, value), removeItem: key => saved.delete(key)};
		vm.runInNewContext(script, {location, history: {replaceState: (_a, _b, value) => replaced.push(value)}, sessionStorage: storage, URLSearchParams,
			Date, navigator: {userAgent: android ? 'Android' : 'Desktop'}, document: {getElementById: id => nodes[id]}});
		return {replaced, nodes};
	};
	assert.equal(run(30000).replaced.at(-1), '/notes', 'thirty seconds ahead is clock skew');
	const ahead = run(120000);
	assert.notEqual(ahead.replaced.at(-1), '/notes', 'two minutes ahead is refused');
	assert.match(ahead.nodes.said.textContent, /Rapier Notes/);
	assert.equal(run(-601000).replaced.at(-1), '/sync/github', 'an expired proof is refused');
});

test('0007 the device record refuses a wrong key and another origin', async () => {
	const bindingFor = origin => JSON.stringify({folder: 'f', provider: 'cloudflare', connection: null, registration: ['id', 'https://rapier.website/x', []], origin});
	const data = {grant: {token: 'g'}, credentials: [{token: 't', hint: 'access_token'}]};
	async function tampered(algorithm, usages) {
		const raw = crypto.getRandomValues(new Uint8Array(algorithm.length / 8)), binding = bindingFor('https://rapier.website');
		const sealer = await crypto.subtle.importKey('raw', raw, algorithm, false, ['encrypt']);
		const key = await crypto.subtle.importKey('raw', raw, algorithm, false, usages), nonce = crypto.getRandomValues(new Uint8Array(12));
		const payload = new Uint8Array(await crypto.subtle.encrypt({name: 'AES-GCM', iv: nonce, additionalData: new TextEncoder().encode(binding)}, sealer,
			new TextEncoder().encode(JSON.stringify(data))));
		const store = deviceStore(); await store.update(() => ({enabled: true, binding, key, nonce, payload, revision: 'r'}));
		return {store, binding};
	}
	for (const [algorithm, usages] of [[{name: 'AES-GCM', length: 128}, ['encrypt', 'decrypt']], [{name: 'AES-GCM', length: 256}, ['decrypt']]]) {
		const {store, binding} = await tampered(algorithm, usages);
		await assert.rejects(createRememberedDevice({storage: store}).read(binding), error => error.code === 'device', `${algorithm.length} ${usages}`);
	}
	const store = deviceStore(), device = createRememberedDevice({storage: store});
	await device.keep(bindingFor('https://elsewhere.example'), data);
	await assert.rejects(createRememberedDevice({storage: store}).read(bindingFor('https://rapier.website')), error => error.code === 'device', 'another origin');
	const retired = await createRememberedDevice({storage: store}).read('different-binding');
	assert.equal(retired.data, null); assert.equal(retired.retired.credentials[0].token, 't');
	const same = await createRememberedDevice({storage: store}).read(bindingFor('https://elsewhere.example'));
	assert.equal(same.data.grant.token, 'g');
});

import {createCloudflarePlainStore} from '../notes/plain-cloudflare.mjs';
function endlessWorker({repeat = false} = {}) {
	const id = '11111111-2222-4333-8444-555555555555', files = new Map(), seen = {pages: 0};
	const head = extra => ({'x-rapier-workspace': id, ...extra});
	return {seen, store: createCloudflarePlainStore({accountId: 'a'.repeat(32), scriptName: 'rapier-sync', endpoint: 'https://rapier-sync.fixture.workers.dev/',
		workspaceId: id, folder: 'notes', token: 'cf_fixture', wait: async () => {}, fetch: async (url, init = {}) => {
			const query = new URL(url).searchParams, method = init.method || 'GET';
			if (query.has('prefix')) {
				const page = seen.pages++, rows = Array.from({length: 1000}, (_, at) => ({path: `notes/f${page}-${at}.md`, etag: `e${page}-${at}`, bytes: 1}));
				return new Response(JSON.stringify({files: rows, complete: false, seq: 5, cursor: repeat ? 'same' : 'c' + page}), {status: 200, headers: head({'x-rapier-sequence': '5'})});
			}
			const path = query.get('path');
			if (method === 'PUT') { files.set(path, new Uint8Array(await new Response(init.body).arrayBuffer())); return new Response(null, {status: 200, headers: head({etag: '"m1"'})}); }
			if (!files.has(path)) return new Response(null, {status: 404, headers: head()});
			return new Response(method === 'HEAD' ? null : files.get(path), {status: 200, headers: head({etag: '"m1"'})});
		}})};
}
test('0008 a Worker listing stops at a hundred thousand files and refuses a repeated cursor', async () => {
	const endless = endlessWorker();
	await endless.store.destinationIdentity({create: true});
	await assert.rejects(endless.store.list(), error => error.code === 'too_large');
	assert.ok(endless.seen.pages <= 101, `asked for ${endless.seen.pages} pages`);
	const cycle = endlessWorker({repeat: true});
	await cycle.store.destinationIdentity({create: true});
	await assert.rejects(cycle.store.list(), error => error.code === 'cursor');
	assert.equal(cycle.seen.pages, 2);
});

import {DatabaseSync} from 'node:sqlite';
import {registerHooks} from 'node:module';
import {receiveCloudflareSetup} from '../cloudflare-setup-server.mjs';
async function nodeWorker() {
	registerHooks({resolve: (specifier, context, next) => specifier === 'cloudflare:workers'
		? {shortCircuit: true, url: 'data:text/javascript,export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }'}
		: next(specifier, context)});
	const {CloudflareSyncFiles} = await import('../workspace/sync-sqlite-worker.mjs');
	const db = new DatabaseSync(':memory:'), cursor = rows => ({[Symbol.iterator]: () => rows[Symbol.iterator](), toArray: () => rows,
		one: () => { if (!rows.length) throw new Error('no row'); return rows[0]; }});
	const sql = {exec(query, ...bindings) {
		if (!bindings.length && /;\s*\S/.test(query.trim().replace(/;\s*$/, ''))) { db.exec(query); return cursor([]); }
		const statement = db.prepare(query);
		return cursor(/^\s*(select|with)/i.test(query) || /returning/i.test(query) ? statement.all(...bindings) : (statement.run(...bindings), []));
	}};
	const transactionSync = work => { db.exec('BEGIN IMMEDIATE'); try { const out = work(); db.exec('COMMIT'); return out; } catch (error) { db.exec('ROLLBACK'); throw error; } };
	return new CloudflareSyncFiles({storage: {sql, transactionSync}, waitUntil() {}}, {});
}
test('0009 the Worker refuses a path part over 255 UTF-8 bytes or one Windows cannot keep', async () => {
	const worker = await nodeWorker(), id = worker.workspaceId();
	const status = async name => (await worker.fetch(new Request('https://w.fixture/workspace/files?' + new URLSearchParams({path: 'notes/' + name}),
		{method: 'HEAD', headers: {'X-Rapier-Workspace': id}}))).status;
	assert.equal(await status('Plain note.md'), 404, 'a plain name is a missing file, not a refused path');
	assert.equal(await status('中'.repeat(84) + '.md'), 404, '255 bytes are kept');
	for (const name of ['中'.repeat(100) + '.md', 'Trailing.', 'Trailing ', 'a:b.md', 'a*b.md', 'a?b.md', 'a|b.md', 'a\u0085b.md'])
		assert.equal(await status(name), 400, JSON.stringify(name));
});
test('0009 the setup server refuses cross-site, a near account and a reconnect whose address is off', async () => {
	const accountId = '1234567890abcdef1234567890abcdef', root = '/client/v4/accounts/' + accountId, script = root + '/workers/scripts/rapier-sync';
	const ok = result => Response.json({success: true, result});
	const settings = (text = accountId) => ({bindings: [{type: 'plain_text', name: 'RAPIER_ACCOUNT_ID', text},
		{type: 'plain_text', name: 'RAPIER_SYNC_WORKER_VERSION', text: '5'}, {type: 'durable_object_namespace', name: 'FILES', class_name: 'CloudflareSyncFiles'},
		{type: 'durable_object_namespace', name: 'SHARDS', class_name: 'CloudflareSyncShard'}]});
	const api = ({text, route = true} = {}) => { const calls = []; return {calls, env: {__cloudflareFetch: async (value, init) => {
		const path = new URL(value).pathname + new URL(value).search; calls.push([init.method || 'GET', path]);
		if (path === '/client/v4/accounts?per_page=50') return ok([{id: accountId, name: 'Local account'}]);
		if (path === script + '/settings') return ok(settings(text));
		if (path === root + '/workers/subdomain') return ok({subdomain: 'local-account'});
		if (path === script + '/subdomain') return ok({enabled: route});
		return Response.json({success: false}, {status: 400});
	}}}; };
	const post = (headers = {}) => new Request('https://rapier.website/api/sync/cloudflare/connect', {method: 'POST',
		headers: {Authorization: 'Bearer fixture', 'Content-Type': 'application/json', ...headers}, body: JSON.stringify({accountId, create: false})});
	const crossSite = api();
	assert.equal((await receiveCloudflareSetup(post({'Sec-Fetch-Site': 'cross-site'}), crossSite.env)).status, 403);
	assert.deepEqual(crossSite.calls, [], 'nothing reaches Cloudflare');
	assert.equal((await receiveCloudflareSetup(post({'Sec-Fetch-Site': 'same-site'}), api().env)).status, 403);
	assert.equal((await receiveCloudflareSetup(post(), api({text: accountId.toUpperCase()}).env)).status, 409, 'the binding names the exact account');
	const off = api({route: false});
	assert.equal((await receiveCloudflareSetup(post(), off.env)).status, 409, 'a Worker whose address is off is not handed out');
	assert.ok(off.calls.every(([method]) => method === 'GET'), 'a reconnect only reads');
	const on = api();
	assert.equal((await receiveCloudflareSetup(post({'Sec-Fetch-Site': 'same-origin', Origin: 'https://rapier.website'}), on.env)).status, 200);
	assert.deepEqual(on.calls.map(([method, path]) => method + ' ' + path.replace(root, '')), ['GET /client/v4/accounts?per_page=50',
		'GET /workers/scripts/rapier-sync/settings', 'GET /workers/subdomain', 'GET /workers/scripts/rapier-sync/subdomain']);
});

test('a GitHub removal record without credentials never blocks the next sign-in', async () => {
	const row = owned('github-stuck'), remembered = deviceStore();
	await createRememberedDevice({storage: remembered}).forget(true, {revocationPending: true, unresolved: true});
	const github = {clientId: 'Iv23liFixture', appSlug: 'rapier-sync', redirectUri: 'https://rapier.website/sync/github', on: true};
	const session = createProviderSession({folder: row.folder, provider: 'github', mode: 'provider', fetch: async () => { throw new Error('no request expected'); },
		pendingStorage: storage(), environment: {url: 'https://rapier.website/notes'}, registrations: {...REGISTRATIONS, github},
		listed: [{id: 'github', ready: true}], device: createRememberedDevice({storage: remembered})});
	await session.inspect();
	assert.equal(session.status().revocationPending, false, 'nothing is left to remove');
	const url = new URL(await session.beginSignIn());
	assert.equal(url.origin, 'https://github.com', 'the next sign-in starts at GitHub');
	assert.equal(remembered.inspect()?.revocationPending, undefined, 'the record no longer says removal is pending');
});

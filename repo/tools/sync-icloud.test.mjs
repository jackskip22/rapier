// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

import {FREE_SYNC, pageProducts} from '../family/products.mjs';
import {csp, CSP_SURFACES} from '../security/csp.mjs';
import {OTHER_SYNC} from '../notes/sync-config.mjs';
import {listProviders} from '../notes/cloud-providers.mjs';
import {
	PROVIDERS,
	PROVIDER_ORIGINS,
	providerRegistered,
	providerConnectOrigins,
	providerAvailability,
} from '../notes/sync-providers.mjs';
import {
	CLOUDKIT_API_ORIGIN,
	readICloudRedirect,
	readICloudPostMessage,
	beginSignIn as beginICloudSignIn,
	createOAuthClient as createICloudOAuthClient,
	REVOCATION as ICLOUD_REVOCATION,
} from '../notes/icloud-auth.mjs';
import {createICloudPlainStore, DEFAULT_ZONE_NAME, RECORD_TYPE, CHUNK_BYTES, chunkCount, chunkName, recordNameForPath} from '../notes/plain-icloud.mjs';
import {createHash} from 'node:crypto';
import {detectBrowserBlock} from '../notes/provider-http.mjs';
import {createProviderSession} from '../notes/sync-provider-session.mjs';
import {createDeviceStorage, createRememberedDevice} from '../notes/sync-device.mjs';
import {markTrashed} from '../notes/trash.mjs';
import {owned, edit, contentHash, memoryDevice, pendingStorage} from './witnesses/_notes-rig.mjs';
import {createICloudFake, ICLOUD_FIXTURE_REGISTRATION} from './witnesses/_icloud-cloudkit-fake.mjs';

const te = new TextEncoder();
const SITE_NOTES = 'https://rapier.website/notes';
const REGISTERED_OTHERS = Object.freeze({
	...OTHER_SYNC,
	icloud: Object.freeze({...ICLOUD_FIXTURE_REGISTRATION, readOnly: false}),
});

async function signInSession(session, cloudkit, options = {}) {
	const redirectUrl = await session.beginSignIn();
	assert.match(redirectUrl, /^https:\/\/idmsa\.apple\.com\/IDMSWebAuth\/auth\?ckSignInTicket=/);
	const callback = new URL(cloudkit.consent(redirectUrl, options));
	return session.finishSignIn(callback.search, callback.origin + callback.pathname);
}

test('iCloud ships with the Production web token, is grayed out without one, and is free without Pro', () => {
	assert.equal(OTHER_SYNC.icloud.containerId, 'iCloud.website.rapier');
	assert.match(OTHER_SYNC.icloud.apiToken, /^[0-9a-f]{64}$/);
	assert.equal(OTHER_SYNC.icloud.environment, 'production');
	assert.equal(OTHER_SYNC.icloud.redirectUri, SITE_NOTES);
	assert.equal(providerRegistered('icloud', OTHER_SYNC.icloud), true);
	assert.equal(listProviders().find(row => row.id === 'icloud')?.ready, true);

	const unregistered = {...OTHER_SYNC.icloud, apiToken: ''};
	assert.equal(providerRegistered('icloud', unregistered), false);
	assert.equal(providerRegistered('icloud', {...OTHER_SYNC.icloud, apiToken: 'PENDING_TOKEN'}), false);
	const defaultListed = listProviders({...OTHER_SYNC, icloud: unregistered});
	assert.equal(defaultListed.find(row => row.id === 'icloud')?.ready, false);
	const lockedGate = providerAvailability('icloud', {
		environment: {url: SITE_NOTES},
		registration: unregistered,
		listed: defaultListed,
	});
	assert.deepEqual(lockedGate, {
		ready: false,
		soon: true,
		reason: 'Sign in with iCloud is coming soon.',
	});

	assert.equal(providerRegistered('icloud', ICLOUD_FIXTURE_REGISTRATION), true);
	const activeListed = listProviders(REGISTERED_OTHERS);
	assert.equal(activeListed.find(row => row.id === 'icloud')?.ready, true);
	assert.deepEqual(
		providerAvailability('icloud', {
			environment: {url: SITE_NOTES, native: false, framed: false},
			registration: ICLOUD_FIXTURE_REGISTRATION,
			listed: activeListed,
		}),
		{ready: true, soon: false, reason: ''},
	);
	assert.equal(
		providerAvailability('icloud', {
			environment: {url: SITE_NOTES, native: true, framed: false},
			registration: ICLOUD_FIXTURE_REGISTRATION,
			listed: activeListed,
		}).ready,
		false,
	);
	assert.equal(
		providerAvailability('icloud', {
			environment: {url: SITE_NOTES, native: false, framed: true},
			registration: ICLOUD_FIXTURE_REGISTRATION,
			listed: activeListed,
		}).ready,
		false,
	);
	assert.ok(FREE_SYNC.includes('icloud'), 'iCloud is free in FREE_SYNC');
	const products = pageProducts();
	assert.ok(products.WEB_FREE_SYNC.includes('icloud'), 'iCloud is free on rapier.website');
	assert.equal(products.APP_FREE_SYNC, undefined, 'Android has no free Sync in 1.3.0');
	assert.ok(Object.keys(PROVIDERS).includes('icloud'));
	assert.equal(ICLOUD_REVOCATION.message.includes(';'), false);
	assert.equal(ICLOUD_REVOCATION.message, ICLOUD_REVOCATION.message.toLowerCase());
});

test('page CSPs admit exact CloudKit and iCloud asset hosts only on sync-capable web surfaces when registered', () => {
	assert.deepEqual([...PROVIDER_ORIGINS.icloud], ['https://api.apple-cloudkit.com', 'https://*.icloud-content.com']);
	const withoutToken = {...OTHER_SYNC, icloud: {...OTHER_SYNC.icloud, apiToken: ''}};
	const unregisteredOthers = {registrations: withoutToken, listed: listProviders(withoutToken)};
	assert.equal(providerConnectOrigins(unregisteredOthers).some(o => o.includes('apple-cloudkit') || o.includes('icloud-content')), false);
	assert.ok(csp('web').includes('https://api.apple-cloudkit.com'), 'web admits CloudKit with the shipped token');

	for (const surface of CSP_SURFACES) {
		const unregistered = csp(surface, undefined, unregisteredOthers);
		assert.equal(unregistered.includes('apple-cloudkit.com'), false, `${surface} must not list CloudKit while unregistered`);
		assert.equal(unregistered.includes('icloud-content.com'), false, `${surface} must not list icloud-content while unregistered`);
	}

	const others = {registrations: REGISTERED_OTHERS, listed: listProviders(REGISTERED_OTHERS)};
	for (const surface of ['web', 'hosted', 'embed']) {
		const policy = csp(surface, undefined, others);
		const connectSrc = /connect-src ([^;]+)/.exec(policy)?.[1]?.split(' ') || [];
		assert.ok(connectSrc.includes('https://api.apple-cloudkit.com'), `${surface} connect-src includes api.apple-cloudkit.com`);
		assert.ok(connectSrc.includes('https://*.icloud-content.com'), `${surface} connect-src includes *.icloud-content.com`);
		assert.equal(connectSrc.includes('https://*.icloud.com'), false, `${surface} admits no Apple upload host: Sync uploads no Asset`);
		assert.equal(policy.includes('cdn.apple-cloudkit.com'), false, `${surface} loads no cloudkit.js script`);
		assert.match(policy, /frame-src 'self';/, `${surface} widens no frame-src`);
	}

	for (const surface of ['native', 'reader']) {
		const policy = csp(surface, undefined, others);
		assert.equal(policy.includes('apple-cloudkit.com'), false, `${surface} stays free of CloudKit origins`);
		assert.equal(policy.includes('icloud-content.com'), false, `${surface} stays free of icloud-content origins`);
	}
	assert.match(csp('native', undefined, others), /connect-src 'self'(?:;|$)/);
});

test('CloudKit sign-in callback scrubbing, ckSession/ckWebAuthToken/postMessage parsing, and non-Apple redirect refusal', async () => {
	const sampleToken = 'ck_tok_99+abc/def==';
	const rawToken = 'ck_tok_99+abc/def==', other = 'second+token/value==';
	assert.deepEqual(readICloudRedirect('?ckSession=' + encodeURIComponent(rawToken)), [rawToken]);
	assert.deepEqual(readICloudRedirect('?ckWebAuthToken=' + encodeURIComponent(rawToken)), [rawToken]);
	assert.deepEqual(readICloudRedirect('?ckSession=' + rawToken), [rawToken], 'a raw plus stays a plus');
	assert.deepEqual(readICloudRedirect('?ckWebAuthToken=' + rawToken), [rawToken]);
	assert.deepEqual(readICloudRedirect('?ckWebAuthToken=' + other + '&ckSession=' + rawToken), [rawToken, other]);
	assert.deepEqual(readICloudRedirect('?ckWebAuthToken=' + rawToken + '&ckSession=' + rawToken), [rawToken]);
	assert.deepEqual(readICloudRedirect('&' + 'ckSession=' + rawToken), [rawToken]);
	assert.deepEqual(readICloudRedirect('?x=1#ckSession=' + rawToken), [rawToken]);
	assert.deepEqual(readICloudRedirect('?extra=1&ckWebAuthToken=' + rawToken + '&utm=a+b'), [rawToken]);
	assert.throws(() => readICloudRedirect('?ckError=USER_CANCELLED'), {code: 'denied'});
	assert.throws(() => readICloudRedirect('?ckError=oops'), {code: 'auth'});
	assert.throws(() => readICloudRedirect('?extra=1'), {code: 'code'});
	assert.throws(() => readICloudRedirect('?ckWebAuthToken='), {code: 'code'});
	assert.throws(() => readICloudRedirect('?ckWebAuthToken=short'), {code: 'code'});
	assert.throws(() => readICloudRedirect('?ckSession=%E0%A4%A'), {code: 'code'});

	const ck = createICloudFake();
	const begun = await beginICloudSignIn({...ICLOUD_FIXTURE_REGISTRATION, fetch: ck.fetch});
	const posted = ck.consentPostMessage(begun.url);
	assert.equal(typeof readICloudPostMessage(posted.data, posted.origin), 'string');
	assert.equal(readICloudPostMessage({ckWebAuthToken: other, ckSession: rawToken}, 'https://idmsa.apple.com'), rawToken, 'ckSession first, as cloudkit.js takes it');
	assert.equal(readICloudPostMessage({ckWebAuthToken: rawToken, other: 1}, 'https://idmsa.apple.com'), rawToken);
	assert.throws(() => readICloudPostMessage(posted.data, 'https://evil.example'), {code: 'authority'});

	await assert.rejects(
		beginICloudSignIn({
			...ICLOUD_FIXTURE_REGISTRATION,
			fetch: async () => Response.json({
				serverErrorCode: 'AUTHENTICATION_REQUIRED',
				redirectURL: 'https://evil.example/phish',
			}, {status: 421}),
		}),
		{code: 'redirect'},
	);

	const engine = await readFile(new URL('../editor/engine.js', import.meta.url), 'utf8');
	const start = engine.indexOf('function _rapierCfConsumeCallback(');
	const source = engine.slice(start, engine.indexOf('\nfunction ', start + 10));

	for (const badHash of ['#ckSession=leak_token_1234', '#ckWebAuthToken=leak_token_1234']) {
		const replaced = [], consumed = [];
		vm.runInNewContext(source + '\n_rapierCfConsumeCallback(context);', {
			URLSearchParams,
			history: {replaceState: (_a, _b, value) => replaced.push(value)},
			_rapierBootPathAndQuery: () => '/notes',
			_rapierNotesPart: {sync: {consume: c => consumed.push(c)}},
			_rapierPartAvailable: () => true,
			_rapierPartReady: async () => true,
			context: {hash: badHash, search: '', params: new URLSearchParams()},
		});
		assert.deepEqual(replaced, ['/notes']);
		assert.equal(consumed.length, 1);
		assert.equal(consumed[0].hash, badHash);
	}

	{
		const replaced = [], consumed = [];
		vm.runInNewContext(source + '\n_rapierCfConsumeCallback(context);', {
			URLSearchParams,
			history: {replaceState: (_a, _b, value) => replaced.push(value)},
			_rapierBootPathAndQuery: () => '/notes',
			_rapierNotesPart: null,
			_rapierPartAvailable: () => true,
			_rapierPartReady: async () => false,
			context: {hash: '', search: '?ckSession=secret_session_1234', params: new URLSearchParams('ckSession=secret_session_1234')},
		});
		assert.deepEqual(replaced, ['/notes'], 'ckSession query leaves the address bar before async part load');
		assert.equal(consumed.length, 0);
	}
});

test('iCloud end-to-end lifecycle: sign-in, token rotation, first sync, 1-request quiet pass, two-device edit, conflict, rename, delete, and sign-out', async t => {
	const cloudkit = createICloudFake();
	const devA = owned('icloud-dev-a');
	const devB = owned('icloud-dev-b');
	t.after(async () => {
		await devA.folder.close();
		await devB.folder.close();
	});

	const listed = listProviders(REGISTERED_OTHERS);
	const rememberedA = memoryDevice();
	const rememberedB = memoryDevice();
	let clockMs = Date.UTC(2026, 11, 8, 12, 0, 0);

	const makeSession = (dev, remembered) => createProviderSession({
		folder: dev.folder,
		provider: 'icloud',
		fetch: cloudkit.fetch,
		pendingStorage: pendingStorage(),
		registrations: REGISTERED_OTHERS,
		listed,
		environment: {url: SITE_NOTES},
		device: createRememberedDevice({storage: remembered}),
		now: () => clockMs,
	});

	const sessionA = makeSession(devA, rememberedA);
	const sessionB = makeSession(devB, rememberedB);

	await assert.rejects(
		sessionA.finishSignIn('?ckSession=unsolicited_token_1234', SITE_NOTES),
		{code: 'state'},
	);

	await signInSession(sessionA, cloudkit);
	assert.equal(sessionA.status().authorized, true);
	assert.equal(sessionA.status().stage, 'signed-in');

	await devA.folder.create('# Welcome\n\nFirst paragraph from A.\n\nSecond paragraph from A.\n', 'Welcome.md');
	await devA.folder.create('# Ideas\n\nDraft list.\n', 'Ideas.md');
	const jxlBytes = new Uint8Array([0xff, 0x0a, 0x00, 0x07, 0x01, 0x02, 0x03, 0x04]);
	await devA.folder.store.write('attachments/diagram.jxl', jxlBytes);
	await edit(devA, '# Welcome\n\nFirst paragraph from A.\n\nSecond paragraph from A.\n\n![Diagram](attachments/diagram.jxl)\n', 'Welcome.md');

	const firstRun = await sessionA.plainConnect({place: 'Rapier Notes'});
	assert.equal(firstRun.state, 'synced');
	assert.equal(sessionA.status().stage, 'ready');
	assert.equal(sessionA.status().hasConnection, true);

	const zone = cloudkit.zoneState(DEFAULT_ZONE_NAME);
	assert.ok(zone, 'custom zone RapierNotes created in private database');
	const storedRecords = [...zone.records.values()].filter(r => !r.deleted && r.recordName.startsWith('rf_'));
	const storedPaths = storedRecords.map(r => r.fields.path.value).sort();
	assert.ok(storedPaths.includes('Rapier Notes/.rapier-sync'));
	assert.ok(storedPaths.includes('Rapier Notes/Welcome.md'));
	assert.ok(storedPaths.includes('Rapier Notes/Ideas.md'));
	assert.ok(storedPaths.includes('Rapier Notes/attachments/diagram.jxl'));
	for (const rec of storedRecords) {
		assert.equal(rec.recordType, RECORD_TYPE);
		assert.equal(rec.fields.data.type, 'BYTES', 'the bytes live in the record, not in an Asset');
		assert.equal(rec.fields.asset, undefined);
		assert.match(rec.fields.hash.value, /^[a-f0-9]{64}$/);
		assert.equal(typeof rec.fields.mtime.value, 'number');
		assert.equal(typeof rec.fields.size.value, 'number');
	}

	cloudkit.rotateOnNextRequest();
	const beforeQuiet = cloudkit.requests.length;
	const quietRun = await sessionA.plainSyncNow();
	assert.equal(quietRun.state, 'synced');
	const quietRequests = cloudkit.requests.slice(beforeQuiet);
	assert.equal(quietRequests.length, 1, 'quiet incremental pass after token rotation makes exactly 1 request');
	assert.ok(quietRequests[0].pathname.endsWith('/private/changes/zone'));
	const quietBody = JSON.parse(new TextDecoder().decode(quietRequests[0].body));
	assert.match(quietBody.zones[0].syncToken, /^st_\d+$/);
	assert.equal(quietBody.zones[0].desiredKeys.includes('asset'), false, 'census omits asset downloadURLs');

	const beforeSecondQuiet = cloudkit.requests.length;
	const secondQuiet = await sessionA.plainSyncNow();
	assert.equal(secondQuiet.state, 'synced');
	assert.equal(cloudkit.requests.length - beforeSecondQuiet, 1);

	const redirectB = await sessionB.beginSignIn();
	const callbackB = new URL(cloudkit.consent(redirectB, {param: 'ckWebAuthToken'}));
	await sessionB.finishSignIn(callbackB.search, callbackB.origin + callbackB.pathname);
	const connectB = await sessionB.plainConnect({place: 'Rapier Notes'});
	assert.equal(connectB.state, 'synced');
	assert.equal(devB.text('Welcome.md'), devA.text('Welcome.md'));
	assert.equal(devB.text('Ideas.md'), '# Ideas\n\nDraft list.\n');
	assert.deepEqual(await devB.folder.store.read('attachments/diagram.jxl'), jxlBytes);

	clockMs += 5000;
	await edit(devB, '# Welcome\n\nFirst paragraph from A.\n\nUpdated second paragraph from B.\n\n![Diagram](attachments/diagram.jxl)\n', 'Welcome.md');
	assert.equal((await sessionB.plainSyncNow()).state, 'synced');
	assert.equal((await sessionA.plainSyncNow()).state, 'synced');
	assert.equal(devA.text('Welcome.md'), devB.text('Welcome.md'));

	clockMs += 5000;
	await edit(devA, '# Welcome\n\nEdited first paragraph on A.\n\nUpdated second paragraph from B.\n\n![Diagram](attachments/diagram.jxl)\n', 'Welcome.md');
	await edit(devB, '# Welcome\n\nFirst paragraph from A.\n\nEdited second paragraph on B.\n\n![Diagram](attachments/diagram.jxl)\n', 'Welcome.md');
	assert.equal((await sessionA.plainSyncNow()).state, 'synced');
	assert.equal((await sessionB.plainSyncNow()).state, 'synced');
	assert.equal((await sessionA.plainSyncNow()).state, 'synced');
	assert.equal(devA.text('Welcome.md'), devB.text('Welcome.md'));
	assert.match(devA.text('Welcome.md'), /Edited first paragraph on A\./);
	assert.match(devA.text('Welcome.md'), /Edited second paragraph on B\./);

	clockMs += 5000;
	await edit(devA, '# Ideas\n\nDevice A conflicting line.\n', 'Ideas.md');
	await edit(devB, '# Ideas\n\nDevice B conflicting line.\n', 'Ideas.md');
	assert.equal((await sessionA.plainSyncNow()).state, 'synced');
	const conflictRun = await sessionB.plainSyncNow();
	assert.ok((conflictRun.attention || []).some(row => row.reason === 'conflict' && row.name === 'Ideas.md'));
	const conflicts = await sessionB.conflicts();
	assert.equal(conflicts.length, 1);
	assert.equal(conflicts[0].file, 'Ideas.md');
	await sessionB.resolve({...conflicts[0], variant: 0});
	assert.equal((await sessionB.plainSyncNow()).state, 'synced');
	assert.equal((await sessionA.plainSyncNow()).state, 'synced');
	assert.equal(devA.text('Ideas.md'), devB.text('Ideas.md'));
	assert.equal((await sessionB.conflicts()).length, 0);

	clockMs += 5000;
	const beforeRenameSnap = await devA.folder.read();
	const ideasNoteId = beforeRenameSnap.index.notes['Ideas.md'].id;
	const ideasDigest = await contentHash(devA.text('Ideas.md'));
	await devA.folder.rename({file: 'Ideas.md', id: ideasNoteId, expectedDigest: ideasDigest, wanted: 'Roadmap.md'});
	assert.equal((await sessionA.plainSyncNow()).state, 'synced');
	assert.equal((await sessionB.plainSyncNow()).state, 'synced');
	assert.equal(devB.data.has('Ideas.md'), false, 'old renamed file removed on Device B');
	assert.equal(devB.text('Roadmap.md'), devA.text('Roadmap.md'), 'new renamed file synced to Device B');

	clockMs += 5000;
	const beforeDeleteSnap = await devA.folder.read();
	const roadmapDigest = await contentHash(devA.text('Roadmap.md'));
	const trashedIndex = markTrashed(beforeDeleteSnap.index, 'Roadmap.md', {digest: roadmapDigest, now: clockMs});
	await devA.folder.metadata(beforeDeleteSnap.index, trashedIndex);
	assert.equal((await sessionA.plainSyncNow()).state, 'synced');
	assert.equal((await sessionB.plainSyncNow()).state, 'synced');
	assert.equal((await devB.folder.read()).index.notes['Roadmap.md']?.trashed, true, 'deleted note moved to Trash on Device B');
	assert.equal([...cloudkit.storeView().values()].some(r => r.path === 'Rapier Notes/Roadmap.md'), false, 'Roadmap.md record deleted from CloudKit');

	cloudkit.expireSyncTokens(DEFAULT_ZONE_NAME);
	clockMs += 5000;
	await devB.folder.create('# After Token Expiry\n\nRecovered cleanly.\n', 'Recovered.md');
	assert.equal((await sessionB.plainSyncNow()).state, 'synced');
	assert.equal((await sessionA.plainSyncNow()).state, 'synced');
	assert.equal(devA.text('Recovered.md'), '# After Token Expiry\n\nRecovered cleanly.\n');

	cloudkit.expireSessions();
	await edit(devA, '# After Token Expiry\n\nEdited while signed out on server.\n', 'Recovered.md');
	await sessionA.handoffLocal();
	const expiredRun = await sessionA.plainSyncNow();
	assert.ok((expiredRun.attention || []).some(row => row?.reason === 'auth'), 'first pass after 421 reports auth attention');
	assert.equal(sessionA.status().authorized, false, '421 marks session unauthorized');
	await assert.rejects(sessionA.plainSyncNow(), {code: 'auth'});

	await assert.rejects(
		signInSession(sessionA, cloudkit, {userRecordName: '_icloud_user_other'}),
		{code: 'connection'},
	);
	assert.equal(cloudkit.storeView('_icloud_user_other').size, 0, 'zero files leaked to another Apple Account');

	await signInSession(sessionA, cloudkit);
	assert.equal(sessionA.status().authorized, true);
	assert.equal((await sessionA.plainSyncNow()).state, 'synced');
	await sessionB.plainSyncNow();
	assert.equal(sessionB.status().authorized, false);
	await signInSession(sessionB, cloudkit);
	assert.equal((await sessionB.plainSyncNow()).state, 'synced');
	assert.equal(devB.text('Recovered.md'), '# After Token Expiry\n\nEdited while signed out on server.\n');

	const signedOut = await sessionA.signOut();
	assert.equal(signedOut.revoked, false);
	assert.equal(signedOut.actionRequired, true);
	assert.equal(sessionA.status().authorized, false);
	assert.equal(sessionA.status().stage, 'signed-out');
	assert.equal(sessionA.status().revocationPending, false);
	assert.equal(devA.text('Recovered.md'), '# After Token Expiry\n\nEdited while signed out on server.\n');
	assert.ok(cloudkit.storeView().size >= 3, 'remote CloudKit files stay untouched after sign-out');
});

async function androidAssetWrite(cloudkit, token, fullPath, bytes) {
	const base = `${CLOUDKIT_API_ORIGIN}/database/1/${ICLOUD_FIXTURE_REGISTRATION.containerId}/production/private/`;
	const query = `?ckAPIToken=${ICLOUD_FIXTURE_REGISTRATION.apiToken}&ckWebAuthToken=${encodeURIComponent(token)}`;
	const post = async (sub, body) => (await cloudkit.fetch(base + sub + query, {method: 'POST', headers: {'Content-Type': 'text/plain'}, body: JSON.stringify(body)})).json();
	const recordName = await recordNameForPath(fullPath);
	const zoneID = {zoneName: DEFAULT_ZONE_NAME};
	const {tokens: [slot]} = await post('assets/upload', {zoneID, tokens: [{recordName, recordType: RECORD_TYPE, fieldName: 'asset'}]});
	const {singleFile} = await (await cloudkit.fetch(slot.url, {method: 'POST', body: bytes})).json();
	const hash = createHash('sha256').update(bytes).digest('hex');
	const {records: [saved]} = await post('records/modify', {zoneID, operations: [{operationType: 'create', record: {recordName, recordType: RECORD_TYPE, fields: {
		path: {value: fullPath, type: 'STRING'}, hash: {value: hash, type: 'STRING'}, size: {value: bytes.length, type: 'INT64'},
		mtime: {value: 1, type: 'TIMESTAMP'}, asset: {value: singleFile, type: 'ASSET'}}}}]});
	return saved;
}

test('plain-icloud reads a file Rapier for Android saved as an Asset, and refuses an off-origin downloadURL without contacting it', async () => {
	const cloudkit = createICloudFake();
	const token = cloudkit.mintSession();
	const foreignHits = [];
	const store = createICloudPlainStore({...ICLOUD_FIXTURE_REGISTRATION, token, folder: 'FromAndroid', fetch: cloudkit.fetch});
	await store.destinationIdentity({create: true});
	await androidAssetWrite(cloudkit, token, 'FromAndroid/Phone.md', te.encode('# Written on Android\n'));
	assert.equal(new TextDecoder().decode((await store.get('Phone.md')).bytes), '# Written on Android\n');

	const tampered = createICloudPlainStore({
		...ICLOUD_FIXTURE_REGISTRATION,
		token,
		folder: 'FromAndroid',
		place: store.place,
		fetch: async (input, init) => {
			const url = new URL(String(input));
			if (url.origin !== CLOUDKIT_API_ORIGIN && url.origin !== 'https://cvws.icloud-content.com') foreignHits.push(url.href);
			const res = await cloudkit.fetch(input, init);
			if (url.pathname.endsWith('/private/records/lookup')) {
				const body = await res.json();
				if (body.records?.[0]?.fields?.asset) body.records[0].fields.asset.value.downloadURL = 'https://evil.example/steal/${f}';
				return Response.json(body);
			}
			return res;
		},
	});
	await tampered.destinationIdentity({create: false});
	await assert.rejects(tampered.get('Phone.md'), {code: 'authority'});
	assert.deepEqual(foreignHits, []);
});

test('iCloud exchange tries ckSession first and ckWebAuthToken once on 421, keeping the rotated token', async () => {
	const seen = [];
	const fetch = async url => {
		const token = new URL(url).searchParams.get('ckWebAuthToken');
		seen.push(token);
		if (token === 'session+token/one==') return Response.json({serverErrorCode: 'AUTHENTICATION_REQUIRED', redirectURL: 'https://idmsa.apple.com/x'}, {status: 421});
		return Response.json({userRecordName: '_abc123'}, {status: 200, headers: {'X-Apple-CloudKit-Web-Auth-Token': 'rotated+token/two=='}});
	};
	const client = createICloudOAuthClient({...ICLOUD_FIXTURE_REGISTRATION, fetch});
	const token = await client.exchange({code: ['session+token/one==', 'webauth+token/two==']});
	assert.deepEqual(seen, ['session+token/one==', 'webauth+token/two==']);
	assert.equal(token.accessToken, 'rotated+token/two==');
	seen.length = 0;
	await assert.rejects(createICloudOAuthClient({...ICLOUD_FIXTURE_REGISTRATION, fetch: async url => { seen.push(url); return Response.json({}, {status: 421}); }})
		.exchange({code: ['session+token/one==', 'webauth+token/two==']}), {code: 'auth'});
	assert.equal(seen.length, 2, 'each candidate is tried once');
});

test('plain-icloud sends every request to api.apple-cloudkit.com as Apple\'s cloudkit.js does: text/plain, no credentials header', async () => {
	const cloudkit = createICloudFake();
	const token = cloudkit.mintSession();
	const store = createICloudPlainStore({...ICLOUD_FIXTURE_REGISTRATION, token, folder: 'OneHost', fetch: cloudkit.fetch});
	await store.destinationIdentity({create: true});
	const big = new Uint8Array(CHUNK_BYTES * 2 + 17).map((_, i) => i * 7);
	const put = await store.put('Hello.md', te.encode('# Hello\n'), {ifAbsent: true});
	await store.put('Big.bin', big, {ifAbsent: true});
	await store.beginPoll();
	try { await store.list(); } finally { store.endPoll(); }
	assert.equal(new TextDecoder().decode((await store.get('Hello.md')).bytes), '# Hello\n');
	assert.deepEqual((await store.get('Big.bin')).bytes, big);
	await store.remove('Hello.md', {ifRev: put.rev});

	assert.ok(cloudkit.requests.length >= 8);
	for (const req of cloudkit.requests) {
		assert.equal(req.origin, CLOUDKIT_API_ORIGIN, 'no request leaves the API host: no asset upload, no asset download');
		assert.equal(req.method, 'POST');
		assert.deepEqual(Object.keys(req.headers), ['content-type'], 'only the CORS-safelisted Content-Type, as cloudkit.js sends');
		assert.equal(req.headers['content-type'], 'text/plain');
	}
});

test('a file over one chunk is stored as a head and ordered chunks, and read back whole', async () => {
	const cloudkit = createICloudFake();
	const token = cloudkit.mintSession();
	const store = createICloudPlainStore({...ICLOUD_FIXTURE_REGISTRATION, token, folder: 'Chunks', fetch: cloudkit.fetch});
	await store.destinationIdentity({create: true});
	const bytes = new Uint8Array(CHUNK_BYTES * 3 + 5).map((_, i) => (i * 31 + 7) & 0xff);
	const put = await store.put('Recording.m4a', bytes, {ifAbsent: true});
	const zone = cloudkit.zoneState(DEFAULT_ZONE_NAME);
	const head = zone.records.get(await recordNameForPath('Chunks/Recording.m4a'));
	assert.equal(head.fields.size.value, bytes.length);
	assert.equal(Buffer.from(head.fields.data.value, 'base64').length, CHUNK_BYTES);
	for (let i = 1; i <= 3; i++) {
		const chunk = zone.records.get(chunkName(head.recordName, head.fields.hash.value, i));
		assert.ok(chunk && !chunk.deleted, 'chunk ' + i + ' stored');
		assert.ok(Buffer.from(chunk.fields.data.value, 'base64').length <= CHUNK_BYTES);
	}
	assert.equal(chunkCount(bytes.length), 4);
	const got = await store.get('Recording.m4a');
	assert.equal(got.rev, put.rev);
	assert.deepEqual(got.bytes, bytes);
	await store.beginPoll();
	try { assert.deepEqual((await store.list()).map(row => row.name), ['Recording.m4a']); } finally { store.endPoll(); }
	assert.equal(cloudkit.storeView().get(head.recordName).bytes.length, bytes.length);
});

test('a replace that shrinks a file deletes its now-unused chunks in the same atomic records/modify, and a conflict changes nothing', async () => {
	const cloudkit = createICloudFake();
	const token = cloudkit.mintSession();
	const store = createICloudPlainStore({...ICLOUD_FIXTURE_REGISTRATION, token, folder: 'Shrink', fetch: cloudkit.fetch});
	await store.destinationIdentity({create: true});
	const big = new Uint8Array(CHUNK_BYTES * 2 + 9).map((_, i) => i & 0xff);
	const first = await store.put('Note.md', big, {ifAbsent: true});
	const zone = cloudkit.zoneState(DEFAULT_ZONE_NAME);
	const recordName = await recordNameForPath('Shrink/Note.md');
	const oldHash = zone.records.get(recordName).fields.hash.value;
	const oldChunks = [1, 2].map(i => chunkName(recordName, oldHash, i));
	assert.ok(oldChunks.every(name => zone.records.get(name) && !zone.records.get(name).deleted));

	const before = cloudkit.requests.length;
	await assert.rejects(store.put('Note.md', te.encode('stale'), {ifRev: 'etag_0'}), {code: 'conflict'});
	assert.ok(cloudkit.requests.slice(before).every(req => !req.pathname.endsWith('/records/modify')), 'a conflict is found before any write');
	assert.deepEqual((await store.get('Note.md')).bytes, big);

	const modifyAt = cloudkit.requests.length;
	const second = await store.put('Note.md', te.encode('# Short now\n'), {ifRev: first.rev});
	const modifies = cloudkit.requests.slice(modifyAt).filter(req => req.pathname.endsWith('/records/modify'));
	assert.equal(modifies.length, 1, 'one small file is one records/modify');
	const sent = JSON.parse(new TextDecoder().decode(modifies[0].body));
	assert.equal(sent.atomic, true);
	assert.deepEqual(sent.operations.map(op => op.operationType), ['replace', 'forceDelete', 'forceDelete']);
	assert.deepEqual(sent.operations.slice(1).map(op => op.record.recordName).sort(), [...oldChunks].sort());
	assert.ok(oldChunks.every(name => zone.records.get(name).deleted), 'the old chunks are gone');
	assert.equal(new TextDecoder().decode((await store.get('Note.md')).bytes), '# Short now\n');

	const grown = new Uint8Array(CHUNK_BYTES + 3).map((_, i) => (i * 5) & 0xff);
	const third = await store.put('Note.md', grown, {ifRev: second.rev});
	const grownHash = zone.records.get(recordName).fields.hash.value;
	cloudkit.injectFault({subpath: 'records/modify', status: 200, body: {records: [
		{recordName, serverErrorCode: 'ATOMIC_ERROR', reason: 'atomic batch failed'},
		{recordName: chunkName(recordName, grownHash, 1), serverErrorCode: 'NOT_FOUND', reason: 'record not found'}]}});
	const failed = await store.put('Note.md', te.encode('x'), {ifRev: third.rev}).then(() => null, error => error);
	assert.equal(failed?.code, 'provider');
	assert.equal(failed.serverErrorCode, 'NOT_FOUND', 'the failing chunk row says why');
	assert.deepEqual((await store.get('Note.md')).bytes, grown);

	const now = await store.get('Note.md');
	assert.equal(await store.remove('Note.md', {ifRev: now.rev}), true);
	assert.equal([...zone.records.values()].filter(rec => !rec.deleted && rec.recordName.includes(recordName.slice(3))).length, 0);
});

test('iCloud tells apart offline, dead network, browser cross-site blocking (Shields/strict/CSP), mid-stream drops, and blocked cookies/storage', async t => {
	const listed = listProviders(REGISTERED_OTHERS);
	const makeSession = (dev, {fetch, detectBlock, pending = pendingStorage(), device = null} = {}) => createProviderSession({
		folder: dev.folder,
		provider: 'icloud',
		fetch,
		pendingStorage: pending,
		registrations: REGISTERED_OTHERS,
		listed,
		environment: {url: SITE_NOTES},
		...(device ? {device} : {}),
		...(detectBlock ? {detectBlock} : {}),
	});

	const makeDetectBlock = (siteFetch, reaches = () => false) => request => detectBrowserBlock(request, {pageOrigin: 'https://rapier.website',
		fetch: async (url, init) => {
			if (new URL(url).origin === 'https://rapier.website') return siteFetch(url, init);
			assert.equal(init.mode, 'no-cors');
			if (!reaches(new URL(url).origin)) throw new TypeError('Failed to fetch');
			return new Response(null, {status: 200});
		}});

	{
		const dev = owned('icloud-offline');
		t.after(() => dev.folder.close());
		let probes = 0, fetches = 0;
		const prevNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
		Object.defineProperty(globalThis, 'navigator', {configurable: true, value: {onLine: false}});
		try {
			const session = makeSession(dev, {
				fetch: async () => { fetches++; throw new TypeError('Failed to fetch'); },
				detectBlock: async () => { probes++; return 'browser_blocked'; },
			});
			await assert.rejects(session.beginSignIn(), {code: 'offline'});
			assert.equal(fetches, 1);
			assert.equal(probes, 0, 'offline short-circuits before probing');
		} finally {
			if (prevNav) Object.defineProperty(globalThis, 'navigator', prevNav);
			else delete globalThis.navigator;
		}
	}

	{
		const dev = owned('icloud-dead-net');
		t.after(() => dev.folder.close());
		const session = makeSession(dev, {
			fetch: async () => { throw new TypeError('Failed to fetch'); },
			detectBlock: makeDetectBlock(async () => { throw new TypeError('Failed to fetch'); }),
		});
		await assert.rejects(session.beginSignIn(), {code: 'network'});
	}

	{
		const cloudkit = createICloudFake();
		const dev = owned('icloud-shields-block');
		t.after(() => dev.folder.close());
		let blockApi = true, blockedHits = 0;
		const session = makeSession(dev, {
			fetch: async (input, init) => {
				const url = new URL(String(input));
				if (blockApi && url.origin === CLOUDKIT_API_ORIGIN) { blockedHits++; throw new TypeError('Failed to fetch'); }
				return cloudkit.fetch(input, init);
			},
			detectBlock: makeDetectBlock(async (url, init) => {
				assert.equal(url, 'https://rapier.website/manifest.json');
				assert.equal(init.method, 'HEAD');
				return new Response('', {status: 200});
			}, origin => !(blockApi && origin === CLOUDKIT_API_ORIGIN)),
		});
		await assert.rejects(session.beginSignIn(), {code: 'browser_blocked'});
		assert.equal(blockedHits, 1, 'browser_blocked does not retry');

		blockApi = false;
		await signInSession(session, cloudkit);
		blockApi = true;
		blockedHits = 0;
		await assert.rejects(session.plainConnect({place: 'Rapier Notes'}), {code: 'browser_blocked'});
		assert.equal(blockedHits, 1);

		blockApi = false;
		assert.equal((await session.plainConnect({place: 'Rapier Notes'})).state, 'synced');
		blockApi = true;
		blockedHits = 0;
		const heldRun = await session.plainSyncNow();
		assert.equal(heldRun.state, 'attention');
		assert.ok(heldRun.attention.some(row => row.reason === 'browser_blocked'));
		assert.equal(blockedHits, 1, 'http.retry does not loop on browser_blocked');

		blockApi = false;
		assert.equal((await session.plainSyncNow()).state, 'synced');
	}

	{
		const cloudkit = createICloudFake();
		const dev = owned('icloud-unreadable-reply');
		t.after(() => dev.folder.close());
		let unreadable = false;
		const session = makeSession(dev, {
			fetch: async (input, init) => {
				if (unreadable && new URL(String(input)).pathname.endsWith('/records/modify')) throw new TypeError('Failed to fetch');
				return cloudkit.fetch(input, init);
			},
			detectBlock: makeDetectBlock(async () => new Response('', {status: 200}), () => true),
		});
		await signInSession(session, cloudkit);
		unreadable = true;
		const refused = await session.plainConnect({place: 'Rapier Notes'}).then(() => null, error => error);
		assert.equal(refused?.code, 'reply_unreadable');
		assert.equal(refused.unanswered, false, 'Apple answered, so a write may have landed: unconfirmed, never unanswered');
		assert.equal(refused.step, 'records/modify', 'the failure names the step it came from');
		assert.equal(refused.host, 'api.apple-cloudkit.com');
		unreadable = false;
		assert.equal((await session.plainConnect({place: 'Rapier Notes'})).state, 'synced');
	}

	{
		const listeners = new Set();
		const prevDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
		Object.defineProperty(globalThis, 'document', {
			configurable: true,
			value: {
				addEventListener: (name, fn) => { if (name === 'securitypolicyviolation') listeners.add(fn); },
				removeEventListener: (name, fn) => { if (name === 'securitypolicyviolation') listeners.delete(fn); },
			},
		});
		try {
			await assert.rejects(
				beginICloudSignIn({
					...ICLOUD_FIXTURE_REGISTRATION,
					fetch: async url => {
						for (const fn of listeners) fn({effectiveDirective: 'connect-src', blockedURI: String(url)});
						throw new TypeError('Failed to fetch');
					},
				}),
				{code: 'browser_blocked'},
			);
			assert.equal(listeners.size, 0, 'CSP listener cleaned up');
		} finally {
			if (prevDoc) Object.defineProperty(globalThis, 'document', prevDoc);
			else delete globalThis.document;
		}
	}

	{
		const cloudkit = createICloudFake();
		const token = cloudkit.mintSession();
		const seed = createICloudPlainStore({...ICLOUD_FIXTURE_REGISTRATION, token, folder: 'MidStream', fetch: cloudkit.fetch});
		await seed.destinationIdentity({create: true});
		await seed.put('Note.md', te.encode('# Hello mid-stream\n'), {ifAbsent: true});

		let detectCalls = 0, cutArmed = false;
		const reader = createICloudPlainStore({
			...ICLOUD_FIXTURE_REGISTRATION,
			token,
			folder: 'MidStream',
			place: seed.place,
			wait: async () => {},
			detectBlock: async () => { detectCalls++; return 'browser_blocked'; },
			fetch: async (input, init) => {
				const url = new URL(String(input));
				if (cutArmed && url.pathname.endsWith('/records/lookup') && new TextDecoder().decode(init.body).includes('"data"')) {
					const broken = new ReadableStream({
						start(controller) {
							controller.enqueue(te.encode('{"records":[{"recordName'));
							controller.error(new TypeError('network connection lost'));
						},
					});
					return new Response(broken, {status: 200, headers: {'content-type': 'application/json'}});
				}
				return cloudkit.fetch(input, init);
			},
		});
		await reader.destinationIdentity({create: false});
		cutArmed = true;
		await assert.rejects(reader.get('Note.md'), {code: 'network'});
		assert.equal(detectCalls, 0, 'mid-stream cut never probes for browser blocking');
	}

	{
		assert.throws(() => readICloudRedirect('?ckError=AUTH_PERSIST_ERROR'), {code: 'cookies_blocked'});
		assert.throws(() => readICloudPostMessage({ckError: 'AUTH_PERSIST_ERROR'}, 'https://idmsa.apple.com'), {code: 'cookies_blocked'});

		const cloudkit = createICloudFake();
		const dev = owned('icloud-cookies-blocked');
		t.after(() => dev.folder.close());
		const blockedStorage = {
			getItem() { throw new DOMException('Access is denied', 'SecurityError'); },
			setItem() { throw new DOMException('Access is denied', 'SecurityError'); },
			removeItem() { throw new DOMException('Access is denied', 'SecurityError'); },
		};
		const session = makeSession(dev, {fetch: cloudkit.fetch, pending: blockedStorage});
		await assert.rejects(session.beginSignIn(), {code: 'cookies_blocked'});

		const devStorage = createDeviceStorage({
			scope: 'cookies-blocked-test',
			factory: {open() { throw new DOMException('The user denied permission to access the database.', 'SecurityError'); }},
		});
		await assert.rejects(devStorage.update(() => null), {code: 'cookies_blocked'});

		const uiSource = await readFile(new URL('../notes/sync-ui.js', import.meta.url), 'utf8');
		const replaced = [], alerts = [];
		const makeEl = tag => {
			const el = {
				tagName: String(tag).toUpperCase(), className: '', textContent: '', style: {}, dataset: {}, children: [],
				setAttribute(k, v) { if (k === 'role' && v === 'alert') alerts.push(el); },
				getAttribute: () => null, removeAttribute() {}, toggleAttribute() {},
				append(...nodes) { for (const n of nodes) if (n && typeof n === 'object') el.children.push(n); },
				appendChild(n) { el.children.push(n); return n; },
				replaceChildren(...nodes) { el.children.length = 0; for (const n of nodes) if (n && typeof n === 'object') el.children.push(n); },
				addEventListener() {}, removeEventListener() {}, focus() {},
				querySelector: () => null, querySelectorAll: () => [],
				classList: {add() {}, remove() {}, contains: () => true, toggle() {}},
			};
			return el;
		};
		const overlay = makeEl('dialog'), body = makeEl('div'), title = makeEl('h2'), closeBtn = makeEl('button');
		overlay.id = 'notes-sync-overlay';
		overlay.querySelector = sel => sel === '.notes-sync-body' ? body : sel === '.settings-section__title' ? title : sel === '.notes-sync-close' ? closeBtn : null;
		let opened = false;
		const ctx = vm.createContext({
			URL, URLSearchParams, DOMException, TextDecoder, TextEncoder, AbortController, crypto, setTimeout, clearTimeout,
			location: new URL('https://rapier.website/notes?ckSession=blocked_cookie_token_1234'),
			history: {replaceState(_s, _t, u) { replaced.push(u); }},
			navigator: {onLine: true},
			sessionStorage: blockedStorage,
			window: {fetch: async () => new Response('', {status: 200}), addEventListener() {}},
			document: {hidden: false, body: makeEl('body'), createElement: makeEl, getElementById: id => id === 'notes-sync-overlay' ? overlay : null, addEventListener() {}, removeEventListener() {}, querySelector: () => null},
			addEventListener() {}, removeEventListener() {},
			openDialog() { opened = true; }, closeDialog() {}, showToast() {}, renderSettings() {},
			_rapierProgressOver: () => ({open: () => ({end() {}}), release() {}}),
			_rapierNotesIsLocked: () => false, _rapierNotesReady: async () => {}, _rapierNotesStore: {kind: async () => 'persistent', folder: dev.folder},
			_rapierNotesFlush: async () => ({}), _rapierMutationStampIsCurrent: () => true, _rapierNotesStorageKind: async () => 'persistent',
			_rapierIsDirty: () => false, _rapierNotes: {current: null, index: {notes: {}}}, rapier: {document: {filename: ''}},
			_rapierNotesFolderChanged: async () => {}, _rapierBootPathAndQuery: () => '/notes', _rapierBootFactsPublished: Promise.resolve(),
			RapierStorage: {scope: ''}, RapierPlatform: {environment: {id: 'web', native: false}},
			RapierNotesSyncSession: {
				WEB_SYNC_PRO: false, PLAIN_DETAIL: 'not private',
				PROVIDERS, OTHER_PROVIDERS: ['github', 'icloud', 'onedrive'],
				KEY_PLAIN_PROVIDERS: ['webdav', 's3'], KEY_PLAIN_LABELS: {webdav: 'webdav', s3: 's3'},
				syncAvailability: () => ({ready: false, reason: 'soon'}),
				providerUsesSignIn: () => true, isOtherProvider: id => id === 'icloud',
				providerGate: () => ({ready: true, reason: ''}),
				readSyncState: async () => ({}),
				createDeviceStorage, createRememberedDevice, createProviderSession,
			},
		});
		ctx.window.top = ctx.window;
		ctx.globalThis = ctx;
		vm.runInContext(uiSource + '\n;globalThis.__ui = _rapierNotesSyncUi;', ctx);
		ctx.__ui.consume({hash: '', search: '?ckSession=blocked_cookie_token_1234', params: new URLSearchParams('ckSession=blocked_cookie_token_1234')});
		assert.deepEqual(replaced, ['/notes'], 'blocked callback still scrubs URL bar');
		assert.equal(opened, true, 'sheet opens to explain blocked cookies/storage');
		assert.ok(alerts.some(n => /cookies|site storage/i.test(n.textContent) && !/waiting for a connection/i.test(n.textContent)),
			'alert explains blocked cookies/storage, got: ' + alerts.map(n => n.textContent).join(' | '));
	}
});

test('a refused iCloud request keeps its step, host, readable HTTP status and Apple\'s reason', async () => {
	const cloudkit = createICloudFake();
	const token = cloudkit.mintSession();
	const store = createICloudPlainStore({...ICLOUD_FIXTURE_REGISTRATION, token, folder: 'StepEvidence', fetch: cloudkit.fetch});
	cloudkit.injectFault({subpath: 'records/modify', status: 400, body: {serverErrorCode: 'BAD_REQUEST', reason: "Did not find field: 'data' in type: 'RapierFile'"}});
	const refused = await store.destinationIdentity({create: true}).then(() => null, error => error);
	assert.equal(refused?.code, 'http');
	assert.deepEqual({step: refused.step, host: refused.host, status: refused.status, serverErrorCode: refused.serverErrorCode},
		{step: 'records/modify', host: 'api.apple-cloudkit.com', status: 400, serverErrorCode: 'BAD_REQUEST'});
	assert.match(refused.reason, /Did not find field: 'data'/);

	await store.destinationIdentity({create: true});
	cloudkit.injectFault({subpath: 'records/lookup', status: 421, body: {serverErrorCode: 'AUTHENTICATION_REQUIRED', redirectURL: 'https://idmsa.apple.com/x'}});
	const lapsed = await store.get('Missing.md').then(() => null, error => error);
	assert.equal(lapsed?.code, 'auth');
	assert.deepEqual({step: lapsed.step, host: lapsed.host, status: lapsed.status}, {step: 'records/lookup', host: 'api.apple-cloudkit.com', status: 421});
});

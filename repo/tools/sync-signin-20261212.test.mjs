// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import test from 'node:test';
import {createProviderSession} from '../notes/sync-provider-session.mjs';
import {createRememberedDevice} from '../notes/sync-device.mjs';
import {owned} from './witnesses/_notes-rig.mjs';
import {otherWorld, REGISTRATIONS} from './witnesses/_other-storage-fakes.mjs';

const storage = () => { const data = new Map(); return {getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value), removeItem: key => data.delete(key)}; };
function deviceStore() { let record = null; return {available: true, inspect: () => record, async update(change) { const next = change(record); if (next !== undefined) record = next; return record; }}; }
const SIGN_IN = {icloud: 'https://idmsa.apple.com', onedrive: 'https://login.microsoftonline.com'};

function sessionFor(provider, row, world, remembered) {
	return createProviderSession({folder: row.folder, provider, mode: 'provider', fetch: world.fetch, pendingStorage: storage(),
		environment: {url: 'https://rapier.website/notes'}, registrations: {...REGISTRATIONS, icloud: {...REGISTRATIONS.icloud, readOnly: false}},
		listed: ['icloud', 'onedrive'].map(id => ({id, ready: true})), device: createRememberedDevice({storage: remembered})});
}
async function signIn(session, world) {
	const url = await session.beginSignIn(), callback = new URL(world.consent(url));
	await session.finishSignIn(callback.search, callback.origin + callback.pathname);
}
async function through(provider, row, world, remembered) {
	const session = sessionFor(provider, row, world, remembered);
	await session.inspect();
	assert.equal(session.status().revocationPending, false, provider + ': nothing blocks the sign-in');
	await signIn(session, world);
	assert.equal(session.status().authorized, true, provider + ' signed in');
	await session.plainConnect({place: 'Rapier Notes'});
	assert.equal(session.status().hasConnection, true, provider + ' synced');
	await session.plainForget();
	const out = await session.signOut();
	const state = session.status();
	assert.equal(state.revocationPending, false, provider + ': sign-out never loops on remove access again');
	assert.equal(state.stage, 'signed-out');
	assert.match(state.notice, /^(this device )?signed out\./, provider + ' says it signed out');
	assert.ok(out.actionRequired && /apple|microsoft/i.test(out.message), provider + ' says once where to remove access');
	assert.notEqual(remembered.inspect()?.revocationPending, true, provider + ': no removal record is left for the next service');
}

for (const order of [['icloud', 'onedrive'], ['onedrive', 'icloud']]) {
	test('Sync signs in, syncs and signs out with ' + order.join(' then ') + ', and again, on one device', async () => {
		const row = owned('signin-' + order.join('-')), world = otherWorld(), remembered = deviceStore();
		for (const provider of [...order, ...order]) await through(provider, row, world, remembered);
	});
	test('a removal record with no credentials left by ' + order[0] + ' never blocks ' + order[1], async () => {
		const row = owned('stuck-' + order.join('-')), world = otherWorld(), remembered = deviceStore();
		await createRememberedDevice({storage: remembered}).forget(true, {revocationPending: true, unresolved: true});
		for (const provider of order) {
			const session = sessionFor(provider, row, world, remembered);
			await session.inspect();
			assert.equal(session.status().revocationPending, false, provider + ': nothing is left to remove');
			assert.equal(new URL(await session.beginSignIn()).origin, SIGN_IN[provider], provider + ': the sign-in starts at the service');
			await session.lock();
		}
		assert.notEqual(remembered.inspect()?.revocationPending, true, 'the record no longer says removal is pending');
	});
}

import {readToken} from '../notes/provider-oauth.mjs';
import {SCOPES as ONEDRIVE_SCOPES} from '../notes/onedrive-oauth.mjs';
test('a Microsoft token that also covers its sign-in scopes is accepted, and a token reaching other files is still refused', () => {
	const body = scope => ({access_token: 'EwB-fixture-token', token_type: 'Bearer', expires_in: 3599, refresh_token: 'M.C-fixture-refresh', scope});
	const token = readToken(body('https://graph.microsoft.com/Files.ReadWrite.AppFolder https://graph.microsoft.com/User.Read openid profile email'), 'onedrive', ONEDRIVE_SCOPES);
	assert.equal(token.accessToken, 'EwB-fixture-token');
	assert.equal(readToken(body('files.readwrite.appfolder'), 'onedrive', ONEDRIVE_SCOPES).accessToken, 'EwB-fixture-token', 'case is Microsoft\'s own');
	assert.throws(() => readToken(body('Files.ReadWrite.AppFolder Files.ReadWrite.All'), 'onedrive', ONEDRIVE_SCOPES), error => error.code === 'scopes');
	assert.throws(() => readToken(body('workers-scripts.write openid'), 'dropbox', 'files.content.write'), error => error.code === 'scopes', 'only Microsoft adds sign-in scopes');
});

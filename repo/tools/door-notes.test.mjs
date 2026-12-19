// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {stubRuntime, realBudgetBinding, rpc, doorReceipt, operationId} from './witnesses/_hosted-lib.mjs';
import {owned, edit as editLocalNote, memoryDevice} from './witnesses/_notes-rig.mjs';
import {openProviderDoubles} from './sync-journey-tail.mjs';
import {fixture as makeFixture, SITE} from './live/fixtures.mjs';
import {handleMcp} from '../mcp/worker.mjs';
import {consistentGrants} from '../mcp/oauth.mjs';
import {TOOLS} from '../agent/catalog.mjs';
import {createPlainKeySession} from '../notes/sync-plain-keys.mjs';
import {createRememberedDevice} from '../notes/sync-device.mjs';

function makeDoorEnv(remoteFetch) {
	const env = stubRuntime({FIXTURE_KIND: 'anonymous', BUDGET: realBudgetBinding()});
	env.NOTES_FETCH = remoteFetch;
	env.ALLOWED_ORIGINS = SITE;
	return env;
}

function makeDoorFetch(env) {
	return async (input, init = {}) => {
		const req = input instanceof Request ? input : new Request(String(input), init);
		const headers = new Headers(req.headers);
		if (!headers.has('Origin')) headers.set('Origin', SITE);
		const body = ['GET', 'HEAD'].includes(req.method) ? undefined : await req.arrayBuffer();
		return handleMcp(new Request(req.url, {method: req.method, headers, body}), env);
	};
}

function wrapDoublesFetch(doubles) {
	return async (input, init = {}) => {
		const req = input instanceof Request ? input : new Request(String(input), init);
		const headers = new Headers(req.headers);
		if (!headers.has('Origin')) headers.set('Origin', SITE);
		const body = ['GET', 'HEAD'].includes(req.method) ? undefined : await req.arrayBuffer();
		return doubles.fetch(new Request(req.url, {method: req.method, headers, body}));
	};
}

async function callDoor(env, name, args = {}) {
	const body = await rpc(env, 'tools/call', {
		name,
		arguments: {operation_id: operationId(), ...args},
	});
	assert.equal(body.error, undefined, `${name} RPC error: ${JSON.stringify(body.error)}`);
	return {raw: body.result, receipt: doorReceipt(body.result)};
}

function createDeviceReplica(id, fetchFn, doorEnv) {
	const row = owned(id);
	const session = createPlainKeySession({
		folder: row.folder,
		fetch: fetchFn,
		doorFetch: makeDoorFetch(doorEnv),
		doorStorage: memoryDevice(),
		device: createRememberedDevice({storage: memoryDevice()}),
		origin: SITE,
	});
	return {row, folder: row.folder, session};
}

test('Door keeps its exact 8-tool list and ungranted read explains how to grant Notes', async () => {
	const env = makeDoorEnv(async () => new Response('unused', {status: 500}));
	const listed = await rpc(env, 'tools/list', {});
	const names = listed.result.tools.map(t => t.name);
	assert.deepEqual(names, ['open', 'read', 'edit', 'undo', 'show', 'export', 'convert', 'feedback']);
	assert.equal(TOOLS.length, 8);

	const opened = (await callDoor(env, 'open', {text: '# Workspace\n\nScratch.\n'})).receipt;
	const searchNoGrant = (await callDoor(env, 'read', {document: opened.document, search: ''})).receipt;
	assert.equal(searchNoGrant.availability, 'unavailable');
	assert.equal(searchNoGrant.reason, 'notes_not_configured');
	assert.deepEqual(searchNoGrant.notes, []);
	assert.match(searchNoGrant.hint, /Agent access/);
	assert.equal(searchNoGrant.hint.includes(';'), false, 'no semicolons in user-facing copy');

	const readNoGrant = (await callDoor(env, 'read', {document: opened.document, note: 'note_000000000000000000000000'})).receipt;
	assert.equal(readNoGrant.availability, 'unavailable');
	assert.equal(readNoGrant.reason, 'notes_not_configured');
	assert.match(readNoGrant.hint, /Sync/);

	const doorFetch = makeDoorFetch(env);
	for (const provider of ['folder', 'companion']) {
		const res = await doorFetch('https://mcp.rapier.website/notes/grant', {
			method: 'POST',
			headers: {'Content-Type': 'application/json', Origin: SITE},
			body: JSON.stringify({provider, place: 'My Mac Folder'}),
		});
		assert.equal(res.status, 400);
		const body = await res.json();
		assert.equal(body.message, 'A folder on a device stays out of reach of the Door.');
		assert.equal(body.message.includes(';'), false);
	}
});

test('grant, list, search, read, create, edit, undo, [[wiki links]], Connections, zero DO at-rest notes, and revoke', async t => {
	const runId = randomBytes(12).toString('hex');
	const facts = makeFixture('webdav', runId);
	const doubles = await openProviderDoubles({provider: 'webdav', runId});
	const fetchFn = wrapDoublesFetch(doubles);
	const env = makeDoorEnv(fetchFn);
	const deviceA = createDeviceReplica('devA-' + runId, fetchFn, env);
	t.after(async () => {
		await deviceA.session.pause().catch(() => {});
		await deviceA.folder.close();
		await doubles.close();
	});

	await deviceA.folder.create('# Launch Checklist\n\n- [ ] Fuel check\n', 'Launch Checklist.md');
	await deviceA.folder.create('# Mission Brief\n\nReview [[Launch Checklist]] before flight.\n', 'Mission Brief.md');
	await deviceA.folder.create('# Logbook\n\nWe discussed Mission Brief during standup.\n', 'Logbook.md');

	await deviceA.session.connect({provider: 'webdav', place: facts.place, settings: doubles.testFields, remember: true});
	await deviceA.session.syncNow();

	const granted = await deviceA.session.grantDoor({doorOrigin: 'https://mcp.rapier.website'});
	assert.equal(granted.granted, true);
	assert.match(granted.code, /^[A-HJ-NP-Z]{4}$/);
	assert.equal(Object.hasOwn(granted, 'revokeToken'), false, 'revoke token stays inside private session custody');

	const doc = (await callDoor(env, 'open', {text: '# Scratch\n'})).receipt.document;
	const paired = (await callDoor(env, 'show', {document: doc, target: 'pair', code: granted.code})).receipt;
	assert.equal(paired.outcome, 'paired');
	assert.equal(paired.notes, 'granted');

	const listed = (await callDoor(env, 'read', {document: doc, search: ''})).receipt;
	assert.equal(listed.availability, 'available');
	assert.equal(listed.notes.length, 3);

	const searched = (await callDoor(env, 'read', {document: doc, search: 'Fuel'})).receipt;
	assert.equal(searched.notes.length, 1);
	assert.equal(searched.notes[0].file, 'Launch Checklist.md');

	const brief = (await callDoor(env, 'read', {document: doc, note: '[[Mission Brief]]'})).receipt;
	assert.equal(brief.found, true);
	assert.equal(brief.file, 'Mission Brief.md');
	assert.ok(brief.connections, 'connections returned on whole note read');
	assert.equal(brief.connections.links_to.length, 1);
	assert.equal(brief.connections.links_to[0].file, 'Launch Checklist.md');
	assert.equal(brief.connections.mentioned_in.length, 1);
	assert.equal(brief.connections.mentioned_in[0].file, 'Logbook.md');

	const checklist = (await callDoor(env, 'read', {document: doc, note: '[[Launch Checklist]]'})).receipt;
	assert.equal(checklist.found, true);
	assert.equal(checklist.connections.linked_from.length, 1);
	assert.equal(checklist.connections.linked_from[0].file, 'Mission Brief.md');

	const created = (await callDoor(env, 'open', {
		document: doc,
		note: 'new',
		title: 'Flight Rules',
		text: '# Flight Rules\n\nSee [[Launch Checklist]] and [[Mission Brief]].\n',
	})).receipt;
	assert.equal(created.applied, true);
	assert.equal(created.file, 'Flight Rules.md');

	const edited = (await callDoor(env, 'edit', {
		document: doc,
		note: checklist.note_ref,
		revision: checklist.revision,
		changes: [{old: '- [ ] Fuel check', new: '- [x] Fuel check\n- [ ] Telemetry check'}],
	})).receipt;
	assert.equal(edited.applied, true);
	assert.match(edited.act, /^notes-source:/);

	const checklistAfter = (await callDoor(env, 'read', {document: doc, note: checklist.note_ref})).receipt;
	assert.ok(checklistAfter.text.includes('- [x] Fuel check'));
	assert.equal(checklistAfter.connections.linked_from.length, 2);

	const undone = (await callDoor(env, 'undo', {document: doc, act: edited.act})).receipt;
	assert.equal(undone.applied, true);
	const restored = (await callDoor(env, 'read', {document: doc, note: checklist.note_ref})).receipt;
	assert.ok(restored.text.includes('- [ ] Fuel check'));
	assert.equal(restored.text.includes('Telemetry check'), false);

	const doDump = JSON.stringify([...env.__instances.values()].map(inst => inst.ctx.storage.dump()));
	const secretPass = String(doubles.testFields.password || doubles.testFields.secretAccessKey || '');
	for (const forbidden of ['Fuel check', 'Launch Checklist.md', 'Mission Brief.md', 'Flight Rules', ...(secretPass ? [secretPass] : [])]) {
		assert.equal(doDump.includes(forbidden), false, `DO storage must never retain ${forbidden}`);
	}
	const kv = consistentGrants(env).OAUTH_KV;
	const grantId = [...env.__instances.values()][0].ctx.storage.kv.get('head').notesGrantId;
	const rawGrant = await kv.get('notes-grant:' + grantId);
	if (secretPass) assert.equal(rawGrant.includes(secretPass), false, 'sealed grant never stores plaintext secret');
	assert.equal(rawGrant.includes('Launch Checklist.md'), false, 'grant record stores zero note filenames');

	await deviceA.session.revokeDoor({doorOrigin: 'https://mcp.rapier.website'});
	const afterRevokeList = (await callDoor(env, 'read', {document: doc, search: ''})).receipt;
	assert.equal(afterRevokeList.availability, 'unavailable');
	assert.equal(afterRevokeList.reason, 'notes_grant_revoked');

	const afterRevokeEdit = await callDoor(env, 'edit', {
		document: doc,
		note: restored.note_ref,
		revision: restored.revision,
		changes: [{old: '- [ ] Fuel check', new: '- [x] Blocked'}],
	});
	assert.equal(afterRevokeEdit.raw.isError, true);
	assert.equal(afterRevokeEdit.receipt.reason, 'notes_grant_revoked');
});

test('agent edit arrives on a second device as a synced change, and concurrent offline edit reconciles via Core A conflict', async t => {
	const runId = randomBytes(12).toString('hex');
	const facts = makeFixture('webdav', runId);
	const doubles = await openProviderDoubles({provider: 'webdav', runId});
	const fetchFn = wrapDoublesFetch(doubles);
	const env = makeDoorEnv(fetchFn);
	const deviceA = createDeviceReplica('devA-' + runId, fetchFn, env);
	const deviceB = createDeviceReplica('devB-' + runId, fetchFn, env);
	t.after(async () => {
		await deviceA.session.pause().catch(() => {});
		await deviceB.session.pause().catch(() => {});
		await deviceA.folder.close();
		await deviceB.folder.close();
		await doubles.close();
	});

	await deviceA.folder.create('# Roadmap\n\nMilestone: alpha\n', 'roadmap.md');
	await deviceA.session.connect({provider: 'webdav', place: facts.place, settings: doubles.testFields, remember: true});
	await deviceA.session.syncNow();

	await deviceB.session.connect({provider: 'webdav', place: facts.place, settings: doubles.testFields, remember: true});
	await deviceB.session.syncNow();
	assert.equal(deviceB.row.text('roadmap.md'), '# Roadmap\n\nMilestone: alpha\n');

	const granted = await deviceA.session.grantDoor({doorOrigin: 'https://mcp.rapier.website'});
	const doc = (await callDoor(env, 'open', {text: '# Scratch\n'})).receipt.document;
	await callDoor(env, 'show', {document: doc, target: 'pair', code: granted.code});

	const r1 = (await callDoor(env, 'read', {document: doc, note: '[[Roadmap]]'})).receipt;
	const e1 = (await callDoor(env, 'edit', {
		document: doc,
		note: r1.note_ref,
		revision: r1.revision,
		changes: [{old: 'Milestone: alpha', new: 'Milestone: beta from agent'}],
	})).receipt;
	assert.equal(e1.applied, true);

	const pullB = await deviceB.session.syncNow();
	assert.equal(pullB.conflicts || 0, 0);
	assert.equal(deviceB.row.text('roadmap.md'), '# Roadmap\n\nMilestone: beta from agent\n');

	await deviceA.session.syncNow();
	assert.equal(deviceA.row.text('roadmap.md'), '# Roadmap\n\nMilestone: beta from agent\n');

	const staleAttempt = await callDoor(env, 'edit', {
		document: doc,
		note: r1.note_ref,
		revision: r1.revision,
		changes: [{old: 'Milestone: alpha', new: 'Stale write'}],
	});
	assert.equal(staleAttempt.raw.isError, true);
	assert.equal(staleAttempt.receipt.outcome, 'conflict');
	assert.equal(staleAttempt.receipt.reason, 'revision_changed');

	await editLocalNote(deviceA.row, '# Roadmap\n\nMilestone: person offline on device A\n', 'roadmap.md');
	const r2 = (await callDoor(env, 'read', {document: doc, note: r1.note_ref})).receipt;
	const e2 = (await callDoor(env, 'edit', {
		document: doc,
		note: r2.note_ref,
		revision: r2.revision,
		changes: [{old: 'Milestone: beta from agent', new: 'Milestone: concurrent agent edit'}],
	})).receipt;
	assert.equal(e2.applied, true);

	const mergeRun = await deviceA.session.syncNow();
	const mergedText = deviceA.row.text('roadmap.md');
	assert.ok(mergedText.includes('<!-- note-conflict:v1'), 'Core A embeds note-conflict:v1 marker so neither side loses words');
	assert.ok(mergedText.includes('Milestone: person offline on device A'));
	assert.ok(mergedText.includes('Milestone: concurrent agent edit'));
	const conflicts = await deviceA.session.conflicts();
	assert.ok(conflicts.length >= 1 || (mergeRun.conflicts || 0) >= 1, 'device surfaces attention state for conflict');
});

test('S3 synced library grant reads and edits notes through the Door', async t => {
	const runId = randomBytes(12).toString('hex');
	const facts = makeFixture('s3', runId);
	const doubles = await openProviderDoubles({provider: 's3', runId});
	const fetchFn = wrapDoublesFetch(doubles);
	const env = makeDoorEnv(fetchFn);
	const deviceS3 = createDeviceReplica('devS3-' + runId, fetchFn, env);
	t.after(async () => {
		await deviceS3.session.pause().catch(() => {});
		await deviceS3.folder.close();
		await doubles.close();
	});

	await deviceS3.folder.create('# S3 Note\n\nStored in object bucket.\n', 's3-note.md');
	await deviceS3.session.connect({provider: 's3', place: facts.place, settings: doubles.testFields, remember: true});
	await deviceS3.session.syncNow();

	const s3Grant = await deviceS3.session.grantDoor({doorOrigin: 'https://mcp.rapier.website'});
	assert.equal(s3Grant.granted, true);

	const s3Doc = (await callDoor(env, 'open', {text: '# S3 Scratch\n'})).receipt.document;
	await callDoor(env, 'show', {document: s3Doc, target: 'pair', code: s3Grant.code});
	const s3Read = (await callDoor(env, 'read', {document: s3Doc, note: '[[S3 Note]]'})).receipt;
	assert.equal(s3Read.found, true);
	assert.ok(s3Read.text.includes('Stored in object bucket.'));

	const s3Edit = (await callDoor(env, 'edit', {
		document: s3Doc,
		note: s3Read.note_ref,
		revision: s3Read.revision,
		changes: [{old: 'Stored in object bucket.', new: 'Edited in S3 through the Door.'}],
	})).receipt;
	assert.equal(s3Edit.applied, true);

	await deviceS3.session.syncNow();
	assert.ok(deviceS3.row.text('s3-note.md').includes('Edited in S3 through the Door.'));
});

test('Door Notes edit avoids O(N) full-library reads, preserves controls after text write, and applies changes + fields in one call', async t => {
	const runId = randomBytes(12).toString('hex');
	const facts = makeFixture('webdav', runId);
	const doubles = await openProviderDoubles({provider: 'webdav', runId});
	let getCalls = 0, unrelatedGets = 0;
	const baseFetch = wrapDoublesFetch(doubles);
	const countedFetch = async (input, init = {}) => {
		const req = input instanceof Request ? input : new Request(String(input), init);
		if ((init.method || req.method) === 'GET') {
			getCalls++;
			if (decodeURIComponent(req.url).includes('Extra ')) unrelatedGets++;
		}
		return baseFetch(input, init);
	};
	const env = makeDoorEnv(countedFetch);
	const device = createDeviceReplica('devFast-' + runId, baseFetch, env);
	t.after(async () => {
		await device.session.pause().catch(() => {});
		await device.folder.close();
		await doubles.close();
	});

	await device.folder.create('# Target Note\n\n- [ ] Step one\n', 'Target Note.md');
	for (let i = 1; i <= 25; i++) {
		await device.folder.create(`# Extra ${i}\n\nBody ${i}.\n`, `Extra ${i}.md`);
	}
	await device.session.connect({provider: 'webdav', place: facts.place, settings: doubles.testFields, remember: true});
	await device.session.syncNow();

	const granted = await device.session.grantDoor({doorOrigin: 'https://mcp.rapier.website'});
	const doc = (await callDoor(env, 'open', {text: '# Scratch\n'})).receipt.document;
	await callDoor(env, 'show', {document: doc, target: 'pair', code: granted.code});

	const readTarget = (await callDoor(env, 'read', {document: doc, note: 'Target Note.md'})).receipt;
	assert.equal(readTarget.found, true);

	getCalls = 0; unrelatedGets = 0;
	const combined = (await callDoor(env, 'edit', {
		document: doc,
		note: readTarget.note_ref,
		revision: readTarget.revision,
		changes: [{old: '- [ ] Step one', new: '- [x] Step one\n- [ ] Step two'}],
		fields: {pinned: true, colour: 'teal'},
	})).receipt;
	assert.equal(combined.applied, true);
	assert.deepEqual(combined.changed, {pinned: true, colour: 'teal'});
	assert.equal(unrelatedGets, 0, 'single-note edit must not download unrelated notes');
	assert.ok(getCalls <= 10, `expected constant O(1) GETs on single-note edit, got ${getCalls}`);

	const textOnly = (await callDoor(env, 'edit', {
		document: doc,
		note: readTarget.note_ref,
		revision: combined.revision,
		changes: [{old: '- [ ] Step two', new: '- [x] Step two'}],
	})).receipt;
	assert.equal(textOnly.applied, true);
	const fieldsAfterWrite = (await callDoor(env, 'edit', {
		document: doc,
		note: readTarget.note_ref,
		revision: textOnly.revision,
		fields: {colour: 'blue'},
	})).receipt;
	assert.deepEqual(fieldsAfterWrite.changed, {colour: 'blue'});
});

test('undo {turn_id} on Notes undoes every Note edit of that turn, newest first, and leaves other turns alone', async t => {
	const runId = randomBytes(12).toString('hex');
	const facts = makeFixture('webdav', runId);
	const doubles = await openProviderDoubles({provider: 'webdav', runId});
	const fetchFn = wrapDoublesFetch(doubles);
	const env = makeDoorEnv(fetchFn);
	const deviceA = createDeviceReplica('devT-' + runId, fetchFn, env);
	t.after(async () => {
		await deviceA.session.pause().catch(() => {});
		await deviceA.folder.close();
		await doubles.close();
	});
	await deviceA.folder.create('# Launch Checklist\n\n- [ ] Fuel check\n', 'Launch Checklist.md');
	await deviceA.folder.create('# Logbook\n\nWe flew at dawn.\n', 'Logbook.md');
	await deviceA.session.connect({provider: 'webdav', place: facts.place, settings: doubles.testFields, remember: true});
	await deviceA.session.syncNow();
	const granted = await deviceA.session.grantDoor({doorOrigin: 'https://mcp.rapier.website'});
	const doc = (await callDoor(env, 'open', {text: '# Scratch\n'})).receipt.document;
	assert.equal((await callDoor(env, 'show', {document: doc, target: 'pair', code: granted.code})).receipt.outcome, 'paired');
	const read = async note => (await callDoor(env, 'read', {document: doc, note})).receipt;
	const checklist = await read('[[Launch Checklist]]'), logbook = await read('[[Logbook]]');
	const editNote = async (note, revision, old, text, turn) => (await callDoor(env, 'edit', {document: doc, note, revision, changes: [{old, new: text}], ...(turn ? {turn_id: turn} : {})})).receipt;
	const first = await editNote(checklist.note_ref, checklist.revision, 'Fuel check', 'Fuel check done', 'turn-a');
	const second = await editNote(logbook.note_ref, logbook.revision, 'dawn', 'dusk', 'turn-a');
	assert.ok(first.applied && second.applied);
	const undoneA = (await callDoor(env, 'undo', {document: doc, turn_id: 'turn-a'})).receipt;
	assert.equal(undoneA.applied, true);
	assert.ok((await read(logbook.note_ref)).text.includes('dawn'), 'the turn is undone on the second note');
	const restored = await read(checklist.note_ref);
	assert.equal(restored.text.includes('done'), false, 'and on the first');
	const again = await editNote(checklist.note_ref, restored.revision, 'Fuel check', 'Fuel check b', 'turn-b');
	const after = await read(checklist.note_ref);
	const later = await editNote(checklist.note_ref, after.revision, 'Fuel check b', 'Fuel check c');
	assert.ok(again.applied && later.applied);
	const refused = await callDoor(env, 'undo', {document: doc, turn_id: 'turn-b'});
	assert.match(JSON.stringify(refused.raw), /notes_changed/, 'a turn whose note changed since is refused whole');
	assert.ok((await read(checklist.note_ref)).text.includes('Fuel check c'), 'and the newer work is kept');
});

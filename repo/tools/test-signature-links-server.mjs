// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import worker from '../door-worker.js';
import {
	MAX_SIGNATURE_BODY_BYTES,
	SIGNATURE_DAILY_LIMIT_MESSAGE,
} from '../signature-links-server.mjs';
import {
	generateLinkCredentials,
	encryptSignaturePayload,
	decryptSignaturePayload,
	sha256Hex,
} from '../signature/links.mjs';

const ORIGIN = 'https://rapier.website';
const encoder = new TextEncoder();

function createLocalD1({failWritesWith = null} = {}) {
	const db = new DatabaseSync(':memory:');
	const isWriteSql = sql => /^\s*(?:INSERT|UPDATE|DELETE)\b/i.test(sql);
	const makeRun = (sql, args) => async () => {
		if (failWritesWith && isWriteSql(sql)) {
			throw new Error(failWritesWith);
		}
		const res = db.prepare(sql).run(...args);
		return {success: true, meta: {changes: Number(res.changes || 0)}};
	};
	return {
		db,
		prepare(sql) {
			return {
				run: makeRun(sql, []),
				first: async () => {
					const row = db.prepare(sql).get();
					return row ? {...row} : null;
				},
				all: async () => ({
					success: true,
					results: db.prepare(sql).all().map(r => ({...r})),
				}),
				bind(...args) {
					return {
						run: makeRun(sql, args),
						first: async () => {
							const row = db.prepare(sql).get(...args);
							return row ? {...row} : null;
						},
						all: async () => ({
							success: true,
							results: db.prepare(sql).all(...args).map(r => ({...r})),
						}),
					};
				},
			};
		},
	};
}

function makeEnv(overrides = {}) {
	let nowMs = Date.UTC(2026, 11, 8, 14, 0, 0);
	const d1 = overrides.FEEDBACK_DB || createLocalD1();
	const pending = [];
	const ctx = {
		waitUntil(p) { pending.push(Promise.resolve(p)); },
		async drain() { while (pending.length) await Promise.all(pending.splice(0)); },
	};
	const env = {
		FEEDBACK_DB: d1,
		ASSETS: {fetch: async () => new Response('Not found', {status: 404})},
		__now: () => nowMs,
		advanceMs(delta) { nowMs += delta; },
		setNow(next) { nowMs = next; },
		...overrides,
	};
	return {env, d1, ctx};
}

test('routes: create, write once, second write refused, read with right/wrong sender token, and delete', async () => {
	const {env, d1, ctx} = makeEnv();
	const creds = await generateLinkCredentials();
	const wrongCreds = await generateLinkCredentials();
	const routeUrl = `${ORIGIN}/signature/s/${creds.id}`;

	const createRes = await worker.fetch(new Request(routeUrl, {
		method: 'PUT',
		headers: {'Content-Type': 'application/json'},
		body: JSON.stringify({senderHash: creds.senderHash, ttlSeconds: 604800}),
	}), env, ctx);
	await ctx.drain();
	assert.equal(createRes.status, 201);
	const created = await createRes.json();
	assert.equal(created.ok, true);
	assert.equal(created.id, creds.id);

	const dupCreate = await worker.fetch(new Request(routeUrl, {
		method: 'PUT',
		headers: {'Content-Type': 'application/json'},
		body: JSON.stringify({senderHash: creds.senderHash, ttlSeconds: 86400}),
	}), env, ctx);
	assert.equal(dupCreate.status, 409);

	const badFields = await worker.fetch(new Request(`${ORIGIN}/signature/s/${wrongCreds.id}`, {
		method: 'PUT',
		headers: {'Content-Type': 'application/json'},
		body: JSON.stringify({senderHash: wrongCreds.senderHash, key: wrongCreds.key}),
	}), env, ctx);
	assert.equal(badFields.status, 400);

	const rawRow = d1.db.prepare('SELECT * FROM signature_links WHERE id = ?').get(creds.id);
	assert.equal(rawRow.sender_hash, creds.senderHash);
	assert.equal(rawRow.signature_blob, null);
	assert.deepEqual(
		d1.db.prepare('PRAGMA table_info(signature_links)').all().map(c => c.name),
		['id', 'sender_hash', 'expires_at', 'created_at', 'signed_at', 'signature_blob'],
	);

	const noTokGet = await worker.fetch(new Request(routeUrl), env, ctx);
	assert.equal(noTokGet.status, 403);

	const wrongTokGet = await worker.fetch(new Request(routeUrl, {
		headers: {'X-Rapier-Sender': wrongCreds.senderToken},
	}), env, ctx);
	assert.equal(wrongTokGet.status, 403);

	const waitingGet = await worker.fetch(new Request(routeUrl, {
		headers: {'X-Rapier-Sender': creds.senderToken},
	}), env, ctx);
	assert.equal(waitingGet.status, 200);
	assert.deepEqual(await waitingGet.json(), {
		status: 'Waiting',
		signedAt: null,
		expiresAt: created.expiresAt,
		ciphertext: null,
	});

	env.advanceMs(45_000);
	const docSha = await sha256Hex('# Sample Agreement\n');
	const ciphertext = await encryptSignaturePayload({
		key: creds.key,
		id: creds.id,
		signedAt: '2026-12-08T14:00:45.000Z',
		documentSha256: docSha,
		boxes: [{id: 'sig-1', strokes: [[[10, 20], [50, 35], [95, 22]]]}],
	});
	const signRes = await worker.fetch(new Request(routeUrl, {
		method: 'PUT',
		headers: {'Content-Type': 'application/json'},
		body: JSON.stringify({ciphertext}),
	}), env, ctx);
	await ctx.drain();
	assert.equal(signRes.status, 200);
	const signJson = await signRes.json();
	assert.equal(signJson.status, 'Signed');

	const secondCiphertext = await encryptSignaturePayload({
		key: creds.key,
		id: creds.id,
		signedAt: '2026-12-08T14:05:00.000Z',
		documentSha256: docSha,
		boxes: [{id: 'sig-1', strokes: [[[1, 1], [9, 9]]]}],
	});
	const secondWrite = await worker.fetch(new Request(routeUrl, {
		method: 'PUT',
		headers: {'Content-Type': 'application/json'},
		body: JSON.stringify({ciphertext: secondCiphertext}),
	}), env, ctx);
	assert.equal(secondWrite.status, 409);

	const signedGet = await worker.fetch(new Request(routeUrl, {
		headers: {'X-Rapier-Sender': creds.senderToken},
	}), env, ctx);
	assert.equal(signedGet.status, 200);
	const signedBody = await signedGet.json();
	assert.equal(signedBody.status, 'Signed');
	assert.equal(signedBody.ciphertext, ciphertext);
	const unlocked = await decryptSignaturePayload({
		key: creds.key,
		id: creds.id,
		ciphertext: signedBody.ciphertext,
	});
	assert.equal(unlocked.documentSha256, docSha);

	const wrongDel = await worker.fetch(new Request(routeUrl, {
		method: 'DELETE',
		headers: {'X-Rapier-Sender': wrongCreds.senderToken},
	}), env, ctx);
	assert.equal(wrongDel.status, 403);

	const okDel = await worker.fetch(new Request(routeUrl, {
		method: 'DELETE',
		headers: {'X-Rapier-Sender': creds.senderToken},
	}), env, ctx);
	assert.equal(okDel.status, 200);
	assert.deepEqual(await okDel.json(), {deleted: true, id: creds.id});

	const afterDel = await worker.fetch(new Request(routeUrl, {
		headers: {'X-Rapier-Sender': creds.senderToken},
	}), env, ctx);
	assert.equal(afterDel.status, 404);
});

test('expiry (1 day, 1 week, 1 month), prune on read, and scheduled() Worker cleanup', async () => {
	const {env, d1, ctx} = makeEnv();
	const dayLink = await generateLinkCredentials();
	const weekLink = await generateLinkCredentials();
	const monthLink = await generateLinkCredentials();

	for (const [c, ttl] of [[dayLink, 86400], [weekLink, 604800], [monthLink, 2592000]]) {
		const res = await worker.fetch(new Request(`${ORIGIN}/signature/s/${c.id}`, {
			method: 'PUT',
			headers: {'Content-Type': 'application/json'},
			body: JSON.stringify({senderHash: c.senderHash, ttlSeconds: ttl}),
		}), env, ctx);
		assert.equal(res.status, 201);
	}
	await ctx.drain();
	assert.equal(d1.db.prepare('SELECT COUNT(*) AS n FROM signature_links').get().n, 3);

	env.advanceMs(2 * 86400 * 1000);
	const expiredRead = await worker.fetch(new Request(`${ORIGIN}/signature/s/${dayLink.id}`, {
		headers: {'X-Rapier-Sender': dayLink.senderToken},
	}), env, ctx);
	assert.equal(expiredRead.status, 404);
	assert.equal(d1.db.prepare('SELECT COUNT(*) AS n FROM signature_links WHERE id = ?').get(dayLink.id).n, 0,
		'expired row removed from D1 on read');

	env.advanceMs(8 * 86400 * 1000);
	await worker.scheduled({}, env, ctx);
	await ctx.drain();
	assert.equal(d1.db.prepare('SELECT COUNT(*) AS n FROM signature_links WHERE id = ?').get(weekLink.id).n, 0,
		'scheduled() pruned expired 1-week row');
	assert.equal(d1.db.prepare('SELECT COUNT(*) AS n FROM signature_links WHERE id = ?').get(monthLink.id).n, 1,
		'1-month row remains active at day 10');
});

test('oversize body (> 16 KB) refused with 413 and free-plan D1 daily write limit refused with 429', async () => {
	const {env, d1, ctx} = makeEnv();
	const creds = await generateLinkCredentials();

	const bigBody = JSON.stringify({ciphertext: 'A'.repeat(MAX_SIGNATURE_BODY_BYTES + 128)});
	const resDeclared = await worker.fetch(new Request(`${ORIGIN}/signature/s/${creds.id}`, {
		method: 'PUT',
		headers: {'Content-Type': 'application/json', 'Content-Length': String(bigBody.length)},
		body: bigBody,
	}), env, ctx);
	assert.equal(resDeclared.status, 413);

	const stream = new ReadableStream({
		start(controller) {
			controller.enqueue(encoder.encode('{"ciphertext":"'));
			controller.enqueue(new Uint8Array(MAX_SIGNATURE_BODY_BYTES + 32).fill(0x41));
			controller.enqueue(encoder.encode('"}'));
			controller.close();
		},
	});
	const resStreamed = await worker.fetch(new Request(`${ORIGIN}/signature/s/${creds.id}`, {
		method: 'PUT',
		headers: {'Content-Type': 'application/json'},
		body: stream,
		duplex: 'half',
	}), env, ctx);
	assert.equal(resStreamed.status, 413);
	assert.equal(d1.db.prepare('SELECT COUNT(*) AS n FROM signature_links').get().n, 0);

	const limitedD1 = createLocalD1({
		failWritesWith: 'D1_ERROR: Exceeded free plan daily rows written limit (100,000 rows/day)',
	});
	const limitedEnv = makeEnv({FEEDBACK_DB: limitedD1});
	const limitRes = await worker.fetch(new Request(`${ORIGIN}/signature/s/${creds.id}`, {
		method: 'PUT',
		headers: {'Content-Type': 'application/json'},
		body: JSON.stringify({senderHash: creds.senderHash, ttlSeconds: 604800}),
	}), limitedEnv.env, limitedEnv.ctx);
	assert.equal(limitRes.status, 429);
	assert.ok(Number(limitRes.headers.get('retry-after')) >= 1);
	const limitJson = await limitRes.json();
	assert.equal(limitJson.error, 'daily_write_limit');
	assert.equal(limitJson.message, SIGNATURE_DAILY_LIMIT_MESSAGE);
	assert.equal(limitJson.message.includes(';'), false);
});

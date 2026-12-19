// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';

import {OTHER_SYNC} from '../notes/sync-config.mjs';
import {listProviders} from '../notes/cloud-providers.mjs';
import {createProviderSession} from '../notes/sync-provider-session.mjs';
import {createRememberedDevice} from '../notes/sync-device.mjs';
import {owned, memoryDevice, pendingStorage} from './witnesses/_notes-rig.mjs';
import {createICloudFake} from './witnesses/_icloud-cloudkit-fake.mjs';
import {
	receiveSignatureLinks,
	SIGNATURE_RATE_LIMIT_MESSAGE,
} from '../signature-links-server.mjs';
import {
	SIGNATURE_APPLE_PRIVACY_WORDS,
	parseSignatureLinkFragment,
	toBase64Url,
	sha256Hex,
} from '../signature/links.mjs';
import {buildSignedMarkdownPdf, readPdfInfoFields} from '../signature/pdf-writer.mjs';
import {checkPendingSigning} from '../signature/pending.mjs';
import {
	APPLE_PUBLIC_CONFIG,
	APPLE_PRIVATE_FOLDER,
	APPLE_CLOUDKIT_FREE_ALLOWANCE,
	APPLE_CLOUDKIT_GUARD_LIMITS,
	ESTIMATED_PUBLIC_RECORD_DB_BYTES,
	MAX_APPLE_DOCUMENT_BYTES,
	MAX_APPLE_OPEN_LINKS_PER_SENDER,
	MAX_APPLE_TTL_SECONDS,
	APPLE_SIGNING_WORDS,
	publicRecordNameForId,
	createAppleRateLimiter,
	inspectPublicDatabaseUsage,
	sendAppleSigningLink,
	readAppleClientDocument,
	submitAppleClientSignature,
	checkAndPickupAppleSignature,
	deleteAppleSigningLink,
} from '../signature/apple.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const te = new TextEncoder();
const td = new TextDecoder('utf-8');

function createFakeD1() {
	const sqlite = new DatabaseSync(':memory:');
	return {
		sqlite,
		prepare(sql) {
			return {
				_params: [],
				bind(...params) { this._params = params; return this; },
				async first() {
					const row = sqlite.prepare(sql).get(...this._params);
					return row === undefined ? null : row;
				},
				async run() {
					const info = sqlite.prepare(sql).run(...this._params);
					return {success: true, meta: {changes: Number(info.changes || 0)}};
				},
			};
		},
	};
}

function createCombinedFetch({cloudkit, doorEnv, doorOrigin = 'https://rapier.website', clientIp = null}) {
	return async (input, init = {}) => {
		const raw = String(input);
		const url = raw.startsWith('/') ? new URL(raw, doorOrigin) : new URL(raw);
		if (url.origin === 'https://api.apple-cloudkit.com' || url.origin === 'https://cvws.icloud-content.com' || /^p[0-9]+-contentws\.icloud\.com$/.test(url.hostname)) {
			return cloudkit.fetch(url.href, init);
		}
		if (url.origin === doorOrigin && url.pathname.startsWith('/signature/s/')) {
			const headers = new Headers(init.headers);
			if (clientIp && !headers.has('cf-connecting-ip')) headers.set('cf-connecting-ip', clientIp);
			const req = new Request(url.href, {...init, headers});
			const res = await receiveSignatureLinks(req, doorEnv, null);
			if (res) return res;
		}
		throw new Error('Unexpected fetch target in Apple signing test: ' + url.href);
	};
}

async function makeSamplePdf(text = 'Master Services Agreement') {
	return buildSignedMarkdownPdf({
		markdown: `# ${text}\n\nBoth parties agree to the terms below.\n\n\`\`\`rapier-signature id=sig-1 label="Client"\n\`\`\``,
		boxes: [],
		signedAt: '',
		documentSha256: '',
	});
}

test('Apple config parity, public copy rules (zero semicolons, American spelling), and SIGN IN WITH APPLE placement under Cloudflare', () => {
	assert.equal(APPLE_PUBLIC_CONFIG.containerId, OTHER_SYNC.icloud.containerId);
	assert.equal(APPLE_PUBLIC_CONFIG.apiToken, OTHER_SYNC.icloud.apiToken);
	assert.equal(APPLE_PUBLIC_CONFIG.environment, OTHER_SYNC.icloud.environment);
	assert.equal(MAX_APPLE_DOCUMENT_BYTES, 10 * 1024 * 1024);
	assert.equal(MAX_APPLE_OPEN_LINKS_PER_SENDER, 20);
	assert.equal(MAX_APPLE_TTL_SECONDS, 7 * 24 * 60 * 60);

	assert.ok(APPLE_CLOUDKIT_GUARD_LIMITS.maxAssetBytes < APPLE_CLOUDKIT_FREE_ALLOWANCE.assetStorageBytes);
	assert.ok(APPLE_CLOUDKIT_GUARD_LIMITS.maxDatabaseBytes < APPLE_CLOUDKIT_FREE_ALLOWANCE.databaseStorageBytes);
	assert.ok(APPLE_CLOUDKIT_GUARD_LIMITS.maxDailyTransferBytes < APPLE_CLOUDKIT_FREE_ALLOWANCE.dailyTransferBytes);

	const publicStrings = [
		SIGNATURE_APPLE_PRIVACY_WORDS,
		SIGNATURE_RATE_LIMIT_MESSAGE,
		...Object.values(APPLE_SIGNING_WORDS),
	];
	for (const s of publicStrings) {
		assert.equal(s.includes(';'), false, `public copy must have zero semicolons: ${s}`);
		assert.equal(/\b(colour|honour|organise|licence|centre|cancelled)\b/i.test(s), false, `American spelling required: ${s}`);
	}

	const viewJs = readFileSync(resolve(repoRoot, 'signature/view.js'), 'utf8');
	assert.equal(/\.(?:innerHTML|outerHTML|srcdoc)\s*=/.test(viewJs), false, 'view.js keeps zero HTML sinks');
	const cfIdx = viewJs.indexOf('SIGN IN WITH CLOUDFLARE');
	const appleIdx = viewJs.indexOf('SIGN IN WITH APPLE');
	assert.ok(cfIdx > 0 && appleIdx > 0, 'both Cloudflare and Apple buttons exist in signature/view.js');
	assert.ok(viewJs.includes('p2Dock.append(p2SignInBtn, p2AppleSignInBtn, p2AuthedWrap)'),
		'SIGN IN WITH APPLE sits right under SIGN IN WITH CLOUDFLARE in Pathway 2 dock');
	assert.ok(viewJs.includes('rapier-apple__logo'), 'Apple button uses the same Apple logo class as Settings');
	assert.ok(viewJs.includes('rapier-signature-apple'), 'Apple button uses its own class so notes.js sync toggle cannot clobber its hidden state');
	assert.equal(/rapier-signature-choice\s+rapier-apple\b/.test(viewJs), false, 'signature Apple button must not carry bare .rapier-apple class');
	assert.ok(viewJs.includes("err?.code === 'auth'") && viewJs.includes('store.signInBtn(self).hidden = false'),
		'status page must reveal SIGN IN WITH APPLE button if an expired CloudKit session returns 421/auth');
});

test('End-to-end Apple Pathway Two (PDF + Markdown): Sync session sign-in, token rotation, private iCloud original, public encrypted copy, unauthenticated client sign, and pickup to private iCloud', async t => {
	const cloudkit = createICloudFake({
		containerId: APPLE_PUBLIC_CONFIG.containerId,
		apiToken: APPLE_PUBLIC_CONFIG.apiToken,
		environment: APPLE_PUBLIC_CONFIG.environment,
		rotateEvery: 3,
	});
	let nowMs = Date.UTC(2026, 11, 9, 10, 0, 0);
	const db = createFakeD1();
	const doorEnv = {
		SIGNATURE_DB: db,
		__now: () => nowMs,
	};
	const combinedFetch = createCombinedFetch({cloudkit, doorEnv});

	const dev = owned('sig-apple-sender');
	t.after(async () => { await dev.folder.close(); });
	const session = createProviderSession({
		folder: dev.folder,
		provider: 'icloud',
		fetch: cloudkit.fetch,
		pendingStorage: pendingStorage(),
		registrations: OTHER_SYNC,
		listed: listProviders(OTHER_SYNC),
		environment: {url: 'https://rapier.website/signature'},
		device: createRememberedDevice({storage: memoryDevice()}),
		now: () => nowMs,
	});
	const signInUrl = await session.beginSignIn();
	const cb = new URL(cloudkit.consent(signInUrl, {userRecordName: '_sender_alice'}));
	await session.finishSignIn(cb.search, cb.origin + cb.pathname);
	const target = await session.icloudSignatureTarget();
	assert.ok(target && target.apiToken === APPLE_PUBLIC_CONFIG.apiToken && target.webAuthToken);
	assert.equal(target.userRecordName, '_sender_alice');

	const pdfBytes = await makeSamplePdf('Consulting Contract');
	const pdfSha = await sha256Hex(pdfBytes);
	const rateLimiter = createAppleRateLimiter({now: () => nowMs, minIntervalMs: 0});
	const boxes = [{id: 'sig-1', label: 'Client', pageIndex: 0, x: 54, y: 220, width: 240, height: 48}];

	const sent = await sendAppleSigningLink({
		target,
		kind: 'pdf',
		filename: 'contract.pdf',
		pdfBytes,
		boxes,
		ttlSeconds: MAX_APPLE_TTL_SECONDS,
		doorOrigin: 'https://rapier.website',
		fetch: combinedFetch,
		now: () => nowMs,
		rateLimiter,
	});
	assert.equal(sent.provider, 'icloud');
	assert.equal(sent.expiresAt, nowMs + MAX_APPLE_TTL_SECONDS * 1000);
	assert.ok(sent.clientLink.startsWith('https://rapier.website/signature#p2='));
	assert.ok(sent.statusLink.startsWith('https://rapier.website/signature#st2='));

	const pending = () => checkPendingSigning({provider: 'icloud', target, fetch: combinedFetch, now: () => nowMs, rateLimiter});
	assert.deepEqual((await pending()).map(row => [row.id, row.filename, row.status]), [[sent.id, 'contract.pdf', 'Waiting']], 'the sender app finds the link in the sender iCloud and reads Waiting');

	const privateFiles = [...cloudkit.storeView('_sender_alice').values()].map(r => r.path);
	assert.ok(privateFiles.includes(`${APPLE_PRIVATE_FOLDER}/${sent.id}/contract.pdf`), 'original PDF stored in sender private iCloud');
	assert.ok(privateFiles.includes(`${APPLE_PRIVATE_FOLDER}/${sent.id}/meta.json`), 'metadata stored in sender private iCloud');

	const pubRec = cloudkit.publicRecords().get(publicRecordNameForId(sent.id));
	assert.ok(pubRec, 'public RapierSignature record exists');
	assert.equal(td.decode(pubRec.bytes.subarray(0, 5), {stream: false}).startsWith('%PDF-'), false, 'public DB holds ciphertext, never plaintext PDF');

	const anonWrite = await cloudkit.fetch(
		`https://api.apple-cloudkit.com/database/1/${encodeURIComponent(APPLE_PUBLIC_CONFIG.containerId)}/production/public/records/modify?ckAPIToken=${encodeURIComponent(APPLE_PUBLIC_CONFIG.apiToken)}`,
		{method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({operations: []})},
	);
	assert.equal(anonWrite.status, 421, 'CloudKit stand-in refuses anonymous public writes');

	const clientFrag = await parseSignatureLinkFragment(sent.clientFragment);
	assert.equal(clientFrag.pathway, 2);
	assert.equal(clientFrag.provider, 'icloud');
	assert.equal(clientFrag.role, 'sign');

	const reqBeforeClient = cloudkit.requests.length;
	const clientDoc = await readAppleClientDocument({
		id: clientFrag.id,
		key: clientFrag.key,
		fetch: combinedFetch,
		now: () => nowMs,
		rateLimiter,
	});
	const clientCkReqs = cloudkit.requests.slice(reqBeforeClient).filter(r => r.origin === 'https://api.apple-cloudkit.com');
	assert.ok(clientCkReqs.length >= 1);
	for (const req of clientCkReqs) {
		assert.equal(new URL(req.url).searchParams.has('ckWebAuthToken'), false, 'client never sends ckWebAuthToken');
	}
	assert.equal(clientDoc.kind, 'pdf');
	assert.equal(clientDoc.filename, 'contract.pdf');
	assert.equal(clientDoc.documentSha256, pdfSha);
	assert.equal(Buffer.compare(Buffer.from(clientDoc.pdfBytes), Buffer.from(pdfBytes)), 0);

	const signedAt = '2026-12-09T10:15:00.000Z';
	const strokes = [[[12, 40], [56, 18], [98, 42], [140, 26]]];
	const submitted = await submitAppleClientSignature({
		id: clientFrag.id,
		key: clientFrag.key,
		boxes: [{id: 'sig-1', label: 'Client', pageIndex: 0, x: 54, y: 220, width: 240, height: 48, strokes}],
		signedAt,
		documentSha256: clientDoc.documentSha256,
		doorOrigin: 'https://rapier.website',
		fetch: combinedFetch,
	});
	assert.equal(submitted.status, 'Signed');
	assert.deepEqual((await pending()).map(row => row.status), ['Signed'], 'the sender app reads Signed without decrypting anything');

	await assert.rejects(
		submitAppleClientSignature({
			id: clientFrag.id,
			key: clientFrag.key,
			boxes: [{id: 'sig-1', strokes}],
			signedAt,
			documentSha256: clientDoc.documentSha256,
			doorOrigin: 'https://rapier.website',
			fetch: combinedFetch,
		}),
		{code: 'already_signed'},
	);

	const statusFrag = await parseSignatureLinkFragment(sent.statusFragment);
	assert.equal(statusFrag.pathway, 2);
	assert.equal(statusFrag.provider, 'icloud');
	assert.equal(statusFrag.role, 'status');

	const picked = await checkAndPickupAppleSignature({
		target,
		id: statusFrag.id,
		key: statusFrag.key,
		senderToken: statusFrag.senderToken,
		filename: statusFrag.filename,
		doorOrigin: 'https://rapier.website',
		fetch: combinedFetch,
		now: () => nowMs,
		rateLimiter,
	});
	assert.equal(picked.status, 'Signed');
	assert.deepEqual(await pending(), [], 'a picked up link leaves the sender list');
	assert.equal(picked.signedAt, signedAt);
	assert.equal(picked.filename, 'contract-signed.pdf');
	assert.equal(picked.publicDeleted, true);
	assert.equal(cloudkit.publicRecords().has(publicRecordNameForId(sent.id)), false, 'public record deleted after pickup');

	const privateAfter = [...cloudkit.storeView('_sender_alice').values()];
	const savedSigned = privateAfter.find(r => r.path === `${APPLE_PRIVATE_FOLDER}/${sent.id}/contract-signed.pdf`);
	assert.ok(savedSigned, 'signed PDF written into sender private iCloud');
	assert.equal(Buffer.compare(Buffer.from(savedSigned.bytes), Buffer.from(picked.signedPdfBytes)), 0);
	assert.equal(Buffer.compare(Buffer.from(savedSigned.bytes.subarray(0, pdfBytes.byteLength)), Buffer.from(pdfBytes)), 0,
		'incremental signed PDF preserves original PDF bytes verbatim');
	const pdfInfo = await readPdfInfoFields(savedSigned.bytes);
	assert.equal(pdfInfo.DocumentSHA256, pdfSha);
	assert.equal(pdfInfo.SigningDate, signedAt);

	const pickedAgain = await checkAndPickupAppleSignature({
		target,
		id: statusFrag.id,
		key: statusFrag.key,
		senderToken: statusFrag.senderToken,
		filename: statusFrag.filename,
		doorOrigin: 'https://rapier.website',
		fetch: combinedFetch,
		now: () => nowMs,
		rateLimiter,
	});
	assert.equal(pickedAgain.status, 'Signed');
	assert.equal(pickedAgain.alreadyInICloud, true);
	assert.equal(Buffer.compare(Buffer.from(pickedAgain.signedPdfBytes), Buffer.from(picked.signedPdfBytes)), 0);

	const mdSent = await sendAppleSigningLink({
		target,
		kind: 'markdown',
		filename: 'nda.docx.md',
		markdown: '# Mutual NDA\n\nConfidential terms.\n\n```rapier-signature id=sig-1 label="Partner"\n```\n',
		boxes: [{id: 'sig-1', label: 'Partner'}],
		ttlSeconds: 86400,
		doorOrigin: 'https://rapier.website',
		fetch: combinedFetch,
		now: () => nowMs,
		rateLimiter,
	});
	const mdClient = await readAppleClientDocument({
		id: mdSent.id,
		key: mdSent.key,
		fetch: combinedFetch,
		now: () => nowMs,
		rateLimiter,
	});
	assert.equal(mdClient.kind, 'markdown');
	assert.ok(mdClient.markdown.includes('# Mutual NDA'));
	const waiting = await checkAndPickupAppleSignature({
		target,
		id: mdSent.id,
		key: mdSent.key,
		senderToken: mdSent.senderToken,
		doorOrigin: 'https://rapier.website',
		fetch: combinedFetch,
		now: () => nowMs,
		rateLimiter,
	});
	assert.equal(waiting.status, 'Waiting');

	const del = await deleteAppleSigningLink({
		target,
		id: mdSent.id,
		senderToken: mdSent.senderToken,
		doorOrigin: 'https://rapier.website',
		fetch: combinedFetch,
		now: () => nowMs,
		rateLimiter,
	});
	assert.equal(del.deleted, true);
	assert.equal(del.publicDeleted, true);
	assert.equal(cloudkit.publicRecords().size, 0);
});

test('Expiry: TTL capped at 7 days, client refuses expired record, and next signed-in page deletes expired records from CloudKit public DB', async () => {
	const cloudkit = createICloudFake({
		containerId: APPLE_PUBLIC_CONFIG.containerId,
		apiToken: APPLE_PUBLIC_CONFIG.apiToken,
		environment: APPLE_PUBLIC_CONFIG.environment,
	});
	let nowMs = Date.UTC(2026, 11, 9, 12, 0, 0);
	const doorEnv = {SIGNATURE_DB: createFakeD1(), __now: () => nowMs};
	const combinedFetch = createCombinedFetch({cloudkit, doorEnv});

	const aliceToken = cloudkit.mintSession('_alice');
	const bobToken = cloudkit.mintSession('_bob');
	const aliceTarget = {...APPLE_PUBLIC_CONFIG, webAuthToken: aliceToken, userRecordName: '_alice'};
	const bobTarget = {...APPLE_PUBLIC_CONFIG, webAuthToken: bobToken, userRecordName: '_bob'};
	const rateLimiter = createAppleRateLimiter({now: () => nowMs, minIntervalMs: 0, maxPerHour: 100});

	const sent = await sendAppleSigningLink({
		target: aliceTarget,
		kind: 'markdown',
		filename: 'lease.md',
		markdown: '# Lease\n\nTerms.\n',
		boxes: [{id: 'sig-1', label: 'Tenant'}],
		ttlSeconds: 30 * 86400,
		doorOrigin: 'https://rapier.website',
		fetch: combinedFetch,
		now: () => nowMs,
		rateLimiter,
	});
	assert.equal(sent.expiresAt, nowMs + MAX_APPLE_TTL_SECONDS * 1000, 'expiry never exceeds 7 days');

	nowMs += MAX_APPLE_TTL_SECONDS * 1000 + 1000;

	await assert.rejects(
		readAppleClientDocument({
			id: sent.id,
			key: sent.key,
			fetch: combinedFetch,
			now: () => nowMs,
			rateLimiter,
		}),
		{code: 'expired'},
	);

	assert.equal(cloudkit.publicRecords().size, 1);
	const bobSent = await sendAppleSigningLink({
		target: bobTarget,
		kind: 'markdown',
		filename: 'fresh.md',
		markdown: '# Fresh\n\nSign here.\n',
		boxes: [{id: 'sig-1', label: 'Client'}],
		doorOrigin: 'https://rapier.website',
		fetch: combinedFetch,
		now: () => nowMs,
		rateLimiter,
	});
	assert.equal(cloudkit.publicRecords().has(publicRecordNameForId(sent.id)), false, 'expired record deleted by next page');
	assert.equal(cloudkit.publicRecords().has(publicRecordNameForId(bobSent.id)), true, 'fresh record kept');
	assert.equal(bobSent.usage.prunedCount, 1);

	nowMs += MAX_APPLE_TTL_SECONDS * 1000 + 1000;
	cloudkit.injectFault({
		database: 'public',
		subpath: 'records/modify',
		status: 403,
		body: {serverErrorCode: 'ACCESS_DENIED'},
	});
	const after403 = await sendAppleSigningLink({
		target: aliceTarget,
		kind: 'markdown',
		filename: 'after403.md',
		markdown: '# After 403\n\nStill works.\n',
		boxes: [{id: 'sig-1', label: 'Client'}],
		doorOrigin: 'https://rapier.website',
		fetch: combinedFetch,
		now: () => nowMs,
		rateLimiter,
	});
	assert.ok(after403.id, 'HTTP 403 on opportunistic prune does not abort sending');
});

test('Caps: 10 MB per-document size cap and 20 open links per sender cap', async () => {
	const cloudkit = createICloudFake({
		containerId: APPLE_PUBLIC_CONFIG.containerId,
		apiToken: APPLE_PUBLIC_CONFIG.apiToken,
		environment: APPLE_PUBLIC_CONFIG.environment,
	});
	const nowMs = Date.UTC(2026, 11, 9, 14, 0, 0);
	const doorEnv = {SIGNATURE_DB: createFakeD1(), __now: () => nowMs};
	const combinedFetch = createCombinedFetch({cloudkit, doorEnv});

	const aliceTarget = {...APPLE_PUBLIC_CONFIG, webAuthToken: cloudkit.mintSession('_alice'), userRecordName: '_alice'};
	const bobTarget = {...APPLE_PUBLIC_CONFIG, webAuthToken: cloudkit.mintSession('_bob'), userRecordName: '_bob'};
	const rateLimiter = createAppleRateLimiter({now: () => nowMs, minIntervalMs: 0, maxPerHour: 100});

	const beforeOversize = cloudkit.requests.length;
	const tooBig = new Uint8Array(MAX_APPLE_DOCUMENT_BYTES + 1);
	await assert.rejects(
		sendAppleSigningLink({
			target: aliceTarget,
			kind: 'pdf',
			filename: 'huge.pdf',
			pdfBytes: tooBig,
			boxes: [{id: 'sig-1'}],
			doorOrigin: 'https://rapier.website',
			fetch: combinedFetch,
			now: () => nowMs,
			rateLimiter,
		}),
		{code: 'too_large'},
	);
	assert.equal(cloudkit.requests.length, beforeOversize, 'oversize document refused before touching CloudKit');

	const created = [];
	for (let i = 0; i < MAX_APPLE_OPEN_LINKS_PER_SENDER; i++) {
		const res = await sendAppleSigningLink({
			target: aliceTarget,
			kind: 'markdown',
			filename: `doc-${i}.md`,
			markdown: `# Doc ${i}\n\nBody.\n`,
			boxes: [{id: 'sig-1'}],
			doorOrigin: 'https://rapier.website',
			fetch: combinedFetch,
			now: () => nowMs,
			rateLimiter,
		});
		created.push(res);
	}
	assert.equal(created.length, 20);

	await assert.rejects(
		sendAppleSigningLink({
			target: aliceTarget,
			kind: 'markdown',
			filename: 'doc-21.md',
			markdown: '# Doc 21\n\nBody.\n',
			boxes: [{id: 'sig-1'}],
			doorOrigin: 'https://rapier.website',
			fetch: combinedFetch,
			now: () => nowMs,
			rateLimiter,
		}),
		{code: 'sender_open_limit'},
	);

	const bobLink = await sendAppleSigningLink({
		target: bobTarget,
		kind: 'markdown',
		filename: 'bob.md',
		markdown: '# Bob\n\nBody.\n',
		boxes: [{id: 'sig-1'}],
		doorOrigin: 'https://rapier.website',
		fetch: combinedFetch,
		now: () => nowMs,
		rateLimiter,
	});
	assert.ok(bobLink.id);

	await deleteAppleSigningLink({
		target: aliceTarget,
		id: created[0].id,
		senderToken: created[0].senderToken,
		doorOrigin: 'https://rapier.website',
		fetch: combinedFetch,
		now: () => nowMs,
		rateLimiter,
	});
	const replacement = await sendAppleSigningLink({
		target: aliceTarget,
		kind: 'markdown',
		filename: 'doc-replacement.md',
		markdown: '# Replacement\n\nBody.\n',
		boxes: [{id: 'sig-1'}],
		doorOrigin: 'https://rapier.website',
		fetch: combinedFetch,
		now: () => nowMs,
		rateLimiter,
	});
	assert.ok(replacement.id);
});

test('Quota guard refuses new links before Apple public-database asset, database, and daily transfer ceilings are reached', async () => {
	const cloudkit = createICloudFake({
		containerId: APPLE_PUBLIC_CONFIG.containerId,
		apiToken: APPLE_PUBLIC_CONFIG.apiToken,
		environment: APPLE_PUBLIC_CONFIG.environment,
	});
	const nowMs = Date.UTC(2026, 11, 9, 15, 0, 0);
	const doorEnv = {SIGNATURE_DB: createFakeD1(), __now: () => nowMs};
	const combinedFetch = createCombinedFetch({cloudkit, doorEnv});
	const target = {...APPLE_PUBLIC_CONFIG, webAuthToken: cloudkit.mintSession('_alice'), userRecordName: '_alice'};
	const rateLimiter = createAppleRateLimiter({now: () => nowMs, minIntervalMs: 0, maxPerHour: 100});

	const first = await sendAppleSigningLink({
		target,
		kind: 'markdown',
		filename: 'first.md',
		markdown: '# First\n\n' + 'Agreement clause. '.repeat(20),
		boxes: [{id: 'sig-1'}],
		doorOrigin: 'https://rapier.website',
		fetch: combinedFetch,
		now: () => nowMs,
		rateLimiter,
	});

	await assert.rejects(
		sendAppleSigningLink({
			target,
			kind: 'markdown',
			filename: 'second.md',
			markdown: '# Second\n\nMore text.\n',
			boxes: [{id: 'sig-1'}],
			doorOrigin: 'https://rapier.website',
			fetch: combinedFetch,
			now: () => nowMs,
			rateLimiter,
			guardLimits: {
				maxAssetBytes: first.encryptedBytes + 10,
				maxDatabaseBytes: 100 * 1024 * 1024,
				maxDailyTransferBytes: 100 * 1024 * 1024,
			},
		}),
		err => err?.code === 'quota_guard' && err.metric === 'assetStorage',
	);

	await assert.rejects(
		sendAppleSigningLink({
			target,
			kind: 'markdown',
			filename: 'second.md',
			markdown: '# Second\n\nMore text.\n',
			boxes: [{id: 'sig-1'}],
			doorOrigin: 'https://rapier.website',
			fetch: combinedFetch,
			now: () => nowMs,
			rateLimiter,
			guardLimits: {
				maxAssetBytes: 100 * 1024 * 1024,
				maxDatabaseBytes: ESTIMATED_PUBLIC_RECORD_DB_BYTES + 100,
				maxDailyTransferBytes: 100 * 1024 * 1024,
			},
		}),
		err => err?.code === 'quota_guard' && err.metric === 'databaseStorage',
	);

	await assert.rejects(
		sendAppleSigningLink({
			target,
			kind: 'markdown',
			filename: 'second.md',
			markdown: '# Second\n\nMore text.\n',
			boxes: [{id: 'sig-1'}],
			doorOrigin: 'https://rapier.website',
			fetch: combinedFetch,
			now: () => nowMs,
			rateLimiter,
			guardLimits: {
				maxAssetBytes: 100 * 1024 * 1024,
				maxDatabaseBytes: 100 * 1024 * 1024,
				maxDailyTransferBytes: first.encryptedBytes * 2 + 10,
			},
		}),
		err => err?.code === 'quota_guard' && err.metric === 'dailyTransfer',
	);

	assert.equal(cloudkit.publicRecords().size, 1);
	const usage = await inspectPublicDatabaseUsage({target, fetch: combinedFetch, now: () => nowMs, rateLimiter});
	assert.equal(usage.activeCount, 1);
	assert.equal(usage.totalAssetBytes, first.encryptedBytes);
});

test('Smart rate limiting: per-sender caps, CloudKit THROTTLED retryAfter backoff, QUOTA_EXCEEDED cooldown, and per-client-IP Door limits', async () => {
	const cloudkit = createICloudFake({
		containerId: APPLE_PUBLIC_CONFIG.containerId,
		apiToken: APPLE_PUBLIC_CONFIG.apiToken,
		environment: APPLE_PUBLIC_CONFIG.environment,
	});
	let nowMs = Date.UTC(2026, 11, 9, 16, 0, 0);
	const db = createFakeD1();
	const doorEnv = {
		SIGNATURE_DB: db,
		__now: () => nowMs,
		__rateLimits: {
			create: {max: 3, windowMs: 3600 * 1000},
			sign: {max: 2, windowMs: 3600 * 1000},
			read: {max: 2, windowMs: 60 * 1000},
		},
	};
	const target = {...APPLE_PUBLIC_CONFIG, webAuthToken: cloudkit.mintSession('_alice'), userRecordName: '_alice'};

	const waits = [];
	const fakeWait = async ms => { waits.push(ms); nowMs += ms; };
	cloudkit.injectFault({
		database: 'public',
		subpath: 'records/query',
		status: 429,
		body: {serverErrorCode: 'THROTTLED', retryAfter: 3},
	});
	const senderLimiter = createAppleRateLimiter({maxPerHour: 2, minIntervalMs: 5000, now: () => nowMs});
	const ip1Fetch = createCombinedFetch({cloudkit, doorEnv, clientIp: '203.0.113.10'});

	const ok1 = await sendAppleSigningLink({
		target,
		kind: 'markdown',
		filename: 'r1.md',
		markdown: '# One\n\nText.\n',
		boxes: [{id: 'sig-1'}],
		doorOrigin: 'https://rapier.website',
		fetch: ip1Fetch,
		now: () => nowMs,
		wait: fakeWait,
		rateLimiter: senderLimiter,
	});
	assert.ok(ok1.id);
	assert.deepEqual(waits, [3000], 'backed off exactly retryAfter (3s) on CloudKit THROTTLED');

	await assert.rejects(
		sendAppleSigningLink({
			target,
			kind: 'markdown',
			filename: 'r2.md',
			markdown: '# Two\n\nText.\n',
			boxes: [{id: 'sig-1'}],
			doorOrigin: 'https://rapier.website',
			fetch: ip1Fetch,
			now: () => nowMs,
			wait: fakeWait,
			rateLimiter: senderLimiter,
		}),
		{code: 'rate_limited'},
	);
	nowMs += 6000;
	const ok2 = await sendAppleSigningLink({
		target,
		kind: 'markdown',
		filename: 'r2.md',
		markdown: '# Two\n\nText.\n',
		boxes: [{id: 'sig-1'}],
		doorOrigin: 'https://rapier.website',
		fetch: ip1Fetch,
		now: () => nowMs,
		wait: fakeWait,
		rateLimiter: senderLimiter,
	});
	assert.ok(ok2.id);

	nowMs += 6000;
	await assert.rejects(
		sendAppleSigningLink({
			target,
			kind: 'markdown',
			filename: 'r3.md',
			markdown: '# Three\n\nText.\n',
			boxes: [{id: 'sig-1'}],
			doorOrigin: 'https://rapier.website',
			fetch: ip1Fetch,
			now: () => nowMs,
			wait: fakeWait,
			rateLimiter: senderLimiter,
		}),
		{code: 'rate_limited'},
	);

	const quotaLimiter = createAppleRateLimiter({maxPerHour: 100, minIntervalMs: 0, now: () => nowMs});
	cloudkit.injectFault({
		database: 'public',
		subpath: 'records/query',
		status: 413,
		body: {serverErrorCode: 'QUOTA_EXCEEDED', retryAfter: 600},
	});
	await assert.rejects(
		inspectPublicDatabaseUsage({target, fetch: ip1Fetch, now: () => nowMs, wait: fakeWait, rateLimiter: quotaLimiter}),
		err => err?.code === 'quota_exceeded' && err.retryAfter === 600,
	);
	const reqsBeforeCooldownCheck = cloudkit.requests.length;
	await assert.rejects(
		inspectPublicDatabaseUsage({target, fetch: ip1Fetch, now: () => nowMs, wait: fakeWait, rateLimiter: quotaLimiter}),
		{code: 'quota_exceeded'},
	);
	assert.equal(cloudkit.requests.length, reqsBeforeCooldownCheck, 'fast-fails during QUOTA_EXCEEDED cooldown without calling CloudKit');

	const fastLimiter = createAppleRateLimiter({maxPerHour: 100, minIntervalMs: 0, now: () => nowMs});
	const ok3 = await sendAppleSigningLink({
		target,
		kind: 'markdown',
		filename: 'r3-ip1.md',
		markdown: '# Three\n\nText.\n',
		boxes: [{id: 'sig-1'}],
		doorOrigin: 'https://rapier.website',
		fetch: ip1Fetch,
		now: () => nowMs,
		wait: fakeWait,
		rateLimiter: fastLimiter,
	});
	assert.ok(ok3.id);
	const pubCountBefore429 = cloudkit.publicRecords().size;
	await assert.rejects(
		sendAppleSigningLink({
			target,
			kind: 'markdown',
			filename: 'r4-ip1.md',
			markdown: '# Four\n\nText.\n',
			boxes: [{id: 'sig-1'}],
			doorOrigin: 'https://rapier.website',
			fetch: ip1Fetch,
			now: () => nowMs,
			wait: fakeWait,
			rateLimiter: fastLimiter,
		}),
		err => err?.code === 'rate_limited' && err.status === 429,
	);
	assert.equal(cloudkit.publicRecords().size, pubCountBefore429, 'rolled back CloudKit public record on Door 429');

	const ip2Fetch = createCombinedFetch({cloudkit, doorEnv, clientIp: '198.51.100.77'});
	const okIp2 = await sendAppleSigningLink({
		target,
		kind: 'markdown',
		filename: 'ip2.md',
		markdown: '# IP2\n\nText.\n',
		boxes: [{id: 'sig-1'}],
		doorOrigin: 'https://rapier.website',
		fetch: ip2Fetch,
		now: () => nowMs,
		wait: fakeWait,
		rateLimiter: fastLimiter,
	});
	assert.ok(okIp2.id);

	const rows = db.sqlite.prepare('SELECT bucket FROM signature_rate_limits').all();
	assert.ok(rows.length >= 2);
	for (const r of rows) {
		assert.equal(r.bucket.includes('203.0.113.10'), false, 'raw IP must never be stored in D1');
		assert.equal(r.bucket.includes('198.51.100.77'), false, 'raw IP must never be stored in D1');
	}
});

test('Tampered record and wrong key are refused cleanly on both client read and sender pickup', async () => {
	const cloudkit = createICloudFake({
		containerId: APPLE_PUBLIC_CONFIG.containerId,
		apiToken: APPLE_PUBLIC_CONFIG.apiToken,
		environment: APPLE_PUBLIC_CONFIG.environment,
	});
	const nowMs = Date.UTC(2026, 11, 9, 17, 0, 0);
	const doorEnv = {SIGNATURE_DB: createFakeD1(), __now: () => nowMs};
	const combinedFetch = createCombinedFetch({cloudkit, doorEnv});
	const target = {...APPLE_PUBLIC_CONFIG, webAuthToken: cloudkit.mintSession('_alice'), userRecordName: '_alice'};
	const rateLimiter = createAppleRateLimiter({now: () => nowMs, minIntervalMs: 0, maxPerHour: 100});

	const sent = await sendAppleSigningLink({
		target,
		kind: 'markdown',
		filename: 'tamper.md',
		markdown: '# Integrity Test\n\nDo not modify.\n',
		boxes: [{id: 'sig-1'}],
		doorOrigin: 'https://rapier.website',
		fetch: combinedFetch,
		now: () => nowMs,
		rateLimiter,
	});

	const wrongKey = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
	await assert.rejects(
		readAppleClientDocument({
			id: sent.id,
			key: wrongKey,
			fetch: combinedFetch,
			now: () => nowMs,
			rateLimiter,
		}),
		{code: 'decrypt_failed'},
	);

	const recName = publicRecordNameForId(sent.id);
	cloudkit.tamperPublicAsset(recName, 'docAsset');
	await assert.rejects(
		readAppleClientDocument({
			id: sent.id,
			key: sent.key,
			fetch: combinedFetch,
			now: () => nowMs,
			rateLimiter,
		}),
		{code: 'tampered'},
	);

	const tamperedBytes = cloudkit.publicRecords().get(recName).bytes.slice();
	tamperedBytes[tamperedBytes.length - 1] ^= 0xff;
	cloudkit.tamperPublicField(recName, 'docHash', await sha256Hex(tamperedBytes));
	await assert.rejects(
		readAppleClientDocument({
			id: sent.id,
			key: sent.key,
			fetch: combinedFetch,
			now: () => nowMs,
			rateLimiter,
		}),
		{code: 'decrypt_failed'},
	);

	const bogusCiphertext = toBase64Url(crypto.getRandomValues(new Uint8Array(96)));
	const putTampered = await combinedFetch(`https://rapier.website/signature/s/${sent.id}`, {
		method: 'PUT',
		headers: {'Content-Type': 'application/json'},
		body: JSON.stringify({ciphertext: bogusCiphertext}),
	});
	assert.equal(putTampered.status, 200);
	await assert.rejects(
		checkAndPickupAppleSignature({
			target,
			id: sent.id,
			key: sent.key,
			senderToken: sent.senderToken,
			doorOrigin: 'https://rapier.website',
			fetch: combinedFetch,
			now: () => nowMs,
			rateLimiter,
		}),
		{code: 'decrypt_failed'},
	);
	assert.equal(cloudkit.publicRecords().has(recName), true, 'public record not deleted when signature decryption fails');
});

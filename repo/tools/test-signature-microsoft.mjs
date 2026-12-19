// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import '../agent/markdown-server.mjs';
import {receiveSignatureLinks} from '../signature-links-server.mjs';
import {parseSignatureLinkFragment, makePathwayTwoMicrosoftLinks, SIGNATURE_MICROSOFT_PRIVACY_WORDS} from '../signature/links.mjs';
import {buildSignedMarkdownPdf, readPdfInfoFields} from '../signature/pdf-writer.mjs';
import {createAppleRateLimiter} from '../signature/apple.mjs';
import {
	MICROSOFT_SIGNING_FOLDER,
	MAX_MICROSOFT_DOCUMENT_BYTES,
	MAX_MICROSOFT_OPEN_LINKS_PER_SENDER,
	MICROSOFT_SIGNING_WORDS,
	sendMicrosoftSigningLink,
	readMicrosoftClientDocument,
	submitMicrosoftClientSignature,
	checkAndPickupMicrosoftSignature,
	deleteMicrosoftSigningLink,
} from '../signature/microsoft.mjs';
import {checkPendingSigning} from '../signature/pending.mjs';
import {createOneDriveSigningFake} from './witnesses/_onedrive-signing-fake.mjs';

Promise.try ??= (fn, ...args) => new Promise(resolve => resolve(fn(...args)));
Uint8Array.prototype.toHex ??= function () { return Buffer.from(this).toString('hex'); };
Map.prototype.getOrInsertComputed ??= function (k, fn) { if (this.has(k)) return this.get(k); const v = fn(k); this.set(k, v); return v; };

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const td = new TextDecoder('utf-8');
const DOOR = 'https://rapier.website';

function createFakeD1() {
	const sqlite = new DatabaseSync(':memory:');
	return {
		sqlite,
		prepare(sql) {
			return {
				_params: [],
				bind(...params) { this._params = params; return this; },
				async first() { const row = sqlite.prepare(sql).get(...this._params); return row === undefined ? null : row; },
				async run() { const info = sqlite.prepare(sql).run(...this._params); return {success: true, meta: {changes: Number(info.changes || 0)}}; },
			};
		},
	};
}

function world({nowMs = Date.UTC(2026, 11, 9, 10, 0, 0), quotaBytes} = {}) {
	const onedrive = createOneDriveSigningFake({quotaBytes});
	const state = {nowMs, doorStatus: 0};
	const doorEnv = {SIGNATURE_DB: createFakeD1(), __now: () => state.nowMs};
	const calls = [];
	const doorCalls = [];
	const fetch = async (input, init = {}) => {
		const raw = String(input);
		const url = raw.startsWith('/') ? new URL(raw, DOOR) : new URL(raw);
		calls.push({url: url.href, method: init.method || 'GET', auth: new Headers(init.headers).has('authorization'), bearer: new Headers(init.headers).get('authorization') || ''});
		if (url.origin === 'https://graph.microsoft.com' || url.origin === 'https://api.onedrive.com') return onedrive.fetch(url.href, init);
		if (url.origin === DOOR && url.pathname.startsWith('/signature/s/')) {
			doorCalls.push({url: url.href, method: init.method || 'GET', auth: new Headers(init.headers).has('authorization')});
			if (state.doorStatus && (init.method || 'GET') === 'PUT') return new Response(JSON.stringify({message: 'busy'}), {status: state.doorStatus, headers: {'Content-Type': 'application/json'}});
			const res = await receiveSignatureLinks(new Request(url.href, init), doorEnv, null);
			if (res) return res;
		}
		throw new Error('Unexpected fetch target in the Microsoft signing test: ' + url.href);
	};
	const limiter = () => createAppleRateLimiter({now: () => state.nowMs, minIntervalMs: 0, maxPerHour: 1000});
	return {onedrive, state, doorEnv, fetch, calls, doorCalls, limiter};
}

const baseArgs = (w, token, extra = {}) => ({
	target: {accessToken: token},
	shareToken: w.onedrive.widen(token),
	fetch: w.fetch,
	now: () => w.state.nowMs,
	wait: async () => {},
	rateLimiter: w.limiter(),
	doorOrigin: DOOR,
	baseUrl: DOOR + '/signature',
	...extra,
});

const markdownDoc = 'Rental agreement\n\nThe tenant agrees to the terms.\n\n```rapier-signature id=sig-1 label="Tenant"\n```\n';
const strokes = [[[10, 10, 0], [40, 30, 40], [80, 12, 90]]];

async function samplePdf() {
	return buildSignedMarkdownPdf({markdown: markdownDoc, boxes: [], signedAt: '', documentSha256: ''});
}

test('Microsoft link fragments: the sign link carries the share and the expiry, the status link carries the sender token', async () => {
	const links = await makePathwayTwoMicrosoftLinks({share: 'u!aHR0cHM6Ly8xZHJ2Lm1zL2Ivc2hhcmU', expiresAt: 1234567890000, filename: 'lease.pdf'});
	const sign = await parseSignatureLinkFragment(links.clientFragment);
	assert.equal(sign.provider, 'onedrive');
	assert.equal(sign.role, 'sign');
	assert.equal(sign.share, 'u!aHR0cHM6Ly8xZHJ2Lm1zL2Ivc2hhcmU');
	assert.equal(sign.expiresAt, 1234567890000);
	assert.equal(sign.senderToken, null);
	const status = await parseSignatureLinkFragment(links.statusFragment);
	assert.equal(status.role, 'status');
	assert.equal(status.senderToken, links.senderToken);
	assert.equal(status.filename, 'lease.pdf');
	assert.equal(status.share, null, 'the status link never carries the signer\'s view link');
});

test('Microsoft send, sign with no sign-in, and pick up (PDF and Markdown)', async () => {
	const w = world();
	const alice = w.onedrive.signIn('alice');
	for (const kind of ['pdf', 'markdown']) {
		const pdfBytes = kind === 'pdf' ? await samplePdf() : null;
		const out = await sendMicrosoftSigningLink(baseArgs(w, alice, {kind, filename: kind === 'pdf' ? 'lease.pdf' : 'lease.md', pdfBytes, markdown: kind === 'markdown' ? markdownDoc : '',
			boxes: [{id: 'sig-1', label: 'Tenant', pageIndex: 0, x: 72, y: 600, width: 180, height: 46}]}));
		assert.equal(out.provider, 'onedrive');
		assert.ok(out.clientLink.startsWith(DOOR + '/signature#p2='));
		assert.ok(out.statusLink.startsWith(DOOR + '/signature#st2='));
		assert.ok(out.expiresAt > w.state.nowMs);

		const files = w.onedrive.files(alice);
		for (const name of ['original', 'meta.json', 'locked.bin']) assert.ok(files.includes(`${MICROSOFT_SIGNING_FOLDER}/${out.id}/${name}`), name + ' is in the sender\'s OneDrive');
		const locked = w.onedrive.read(alice, `${MICROSOFT_SIGNING_FOLDER}/${out.id}/locked.bin`);
		assert.equal(td.decode(locked.subarray(0, 40)).includes('Rental agreement'), false, 'the locked copy is not readable');

		const pending = args => checkPendingSigning({provider: 'onedrive', target: {accessToken: alice}, fetch: w.fetch, now: () => w.state.nowMs, wait: async () => {}, ...args});
		assert.deepEqual((await pending()).map(row => [row.id, row.filename, row.status]), [[out.id, kind === 'pdf' ? 'lease.pdf' : 'lease.md', 'Waiting']], 'the sender app finds the link and reads Waiting');

		w.calls.length = 0;
		const sign = await parseSignatureLinkFragment(out.clientFragment);
		const doc = await readMicrosoftClientDocument({id: sign.id, key: sign.key, share: sign.share, expiresAt: sign.expiresAt, fetch: w.fetch, now: () => w.state.nowMs});
		assert.equal(doc.kind, kind);
		assert.ok(doc.boxes.length >= 1);
		const signed = await submitMicrosoftClientSignature({id: sign.id, key: sign.key, boxes: [{id: 'sig-1', strokes}], documentSha256: doc.documentSha256, doorOrigin: DOOR, fetch: w.fetch});
		assert.equal(signed.status, 'Signed');
		assert.equal(w.calls.some(c => c.auth), false, 'the signer never carries a sign-in or a token on any request');
		assert.equal(w.calls.some(c => c.url.startsWith('https://graph.microsoft.com')), false, 'the signer never talks to Graph');
		assert.deepEqual((await pending()).map(row => row.status), ['Signed'], 'the sender app reads Signed without decrypting anything');

		const status = await parseSignatureLinkFragment(out.statusFragment);
		const picked = await checkAndPickupMicrosoftSignature(baseArgs(w, alice, {id: status.id, key: status.key, senderToken: status.senderToken, filename: status.filename}));
		assert.equal(picked.status, 'Signed');
		assert.ok(picked.signedPdfBytes.byteLength > 500);
		if (kind === 'pdf') {
			assert.equal(picked.filename, 'lease-signed.pdf');
			assert.ok(td.decode(picked.signedPdfBytes.subarray(0, 5)).startsWith('%PDF'));
			const info = await readPdfInfoFields(picked.signedPdfBytes);
			assert.ok(info, 'the signed file carries its Info record');
		} else {
			assert.equal(picked.filename, 'lease-signed.md');
			const signedMd = td.decode(picked.signedPdfBytes);
			assert.ok(signedMd.includes('Rental agreement'));
			assert.ok(signedMd.includes('data:image/svg+xml'));
		}
		assert.ok(w.onedrive.files(alice).includes(`${MICROSOFT_SIGNING_FOLDER}/${out.id}/${picked.filename}`), 'the signed file is saved in the sender\'s OneDrive');
		assert.equal(w.onedrive.files(alice).includes(`${MICROSOFT_SIGNING_FOLDER}/${out.id}/locked.bin`), false, 'the locked copy and its anonymous link are gone once signed');
		await assert.rejects(readMicrosoftClientDocument({id: sign.id, key: sign.key, share: sign.share, expiresAt: sign.expiresAt, fetch: w.fetch, now: () => w.state.nowMs}), {code: 'not_found'});

		const again = await checkAndPickupMicrosoftSignature(baseArgs(w, alice, {id: status.id, key: status.key, senderToken: status.senderToken, filename: status.filename}));
		assert.equal(again.status, 'Signed');
		assert.equal(again.alreadyInOneDrive, true);
		assert.deepEqual(await pending(), [], 'a picked up link leaves the list');
	}
});

test('Microsoft waiting status, and a status link from another sender is refused', async () => {
	const w = world();
	const alice = w.onedrive.signIn('alice');
	const out = await sendMicrosoftSigningLink(baseArgs(w, alice, {kind: 'markdown', filename: 'a.md', markdown: markdownDoc}));
	const status = await parseSignatureLinkFragment(out.statusFragment);
	const waiting = await checkAndPickupMicrosoftSignature(baseArgs(w, alice, {id: status.id, key: status.key, senderToken: status.senderToken}));
	assert.equal(waiting.status, 'Waiting');
	await assert.rejects(checkAndPickupMicrosoftSignature(baseArgs(w, alice, {id: status.id, key: status.key, senderToken: 'x'.repeat(43)})), {code: 'forbidden'});
});

test('Microsoft caps: 4 MB per document, 20 open links per sender, a deleted link frees its slot', async () => {
	const w = world();
	const alice = w.onedrive.signIn('alice'), bob = w.onedrive.signIn('bob');
	await assert.rejects(sendMicrosoftSigningLink(baseArgs(w, alice, {kind: 'pdf', filename: 'big.pdf', pdfBytes: new Uint8Array(MAX_MICROSOFT_DOCUMENT_BYTES + 1)})), {code: 'too_large', message: MICROSOFT_SIGNING_WORDS.tooLarge});
	await assert.rejects(sendMicrosoftSigningLink(baseArgs(w, alice, {kind: 'pdf', filename: 'none.pdf', pdfBytes: new Uint8Array(0)})), {code: 'empty_document'});
	const first = [];
	for (let i = 0; i < MAX_MICROSOFT_OPEN_LINKS_PER_SENDER; i++) {
		first.push(await sendMicrosoftSigningLink(baseArgs(w, alice, {kind: 'markdown', filename: `d${i}.md`, markdown: markdownDoc + i})));
	}
	await assert.rejects(sendMicrosoftSigningLink(baseArgs(w, alice, {kind: 'markdown', filename: 'over.md', markdown: markdownDoc})), {code: 'sender_open_limit', message: MICROSOFT_SIGNING_WORDS.senderOpenLimit});
	await sendMicrosoftSigningLink(baseArgs(w, bob, {kind: 'markdown', filename: 'b.md', markdown: markdownDoc}));
	const gone = await deleteMicrosoftSigningLink({target: {accessToken: alice}, id: first[0].id, senderToken: first[0].senderToken, doorOrigin: DOOR, fetch: w.fetch, wait: async () => {}});
	assert.equal(gone.deleted, true);
	await sendMicrosoftSigningLink(baseArgs(w, alice, {kind: 'markdown', filename: 'again.md', markdown: markdownDoc}));
	const s = await parseSignatureLinkFragment(first[0].clientFragment);
	await assert.rejects(readMicrosoftClientDocument({id: s.id, key: s.key, share: s.share, expiresAt: s.expiresAt, fetch: w.fetch, now: () => w.state.nowMs}), {code: 'not_found'});
});

test('Microsoft rate limit per sender', async () => {
	const w = world();
	const alice = w.onedrive.signIn('alice');
	const limiter = createAppleRateLimiter({now: () => w.state.nowMs, minIntervalMs: 2000, maxPerHour: 10});
	await sendMicrosoftSigningLink(baseArgs(w, alice, {kind: 'markdown', filename: 'a.md', markdown: markdownDoc, rateLimiter: limiter}));
	await assert.rejects(sendMicrosoftSigningLink(baseArgs(w, alice, {kind: 'markdown', filename: 'b.md', markdown: markdownDoc, rateLimiter: limiter})), {code: 'rate_limited'});
	w.state.nowMs += 3000;
	await sendMicrosoftSigningLink(baseArgs(w, alice, {kind: 'markdown', filename: 'c.md', markdown: markdownDoc, rateLimiter: limiter}));
});

test('Microsoft expiry: the signer is told, and the sender\'s next send retires the locked copy', async () => {
	const w = world();
	const alice = w.onedrive.signIn('alice');
	const out = await sendMicrosoftSigningLink(baseArgs(w, alice, {kind: 'markdown', filename: 'a.md', markdown: markdownDoc, ttlSeconds: 86400}));
	const sign = await parseSignatureLinkFragment(out.clientFragment);
	w.state.nowMs += 2 * 86400 * 1000;
	await assert.rejects(readMicrosoftClientDocument({id: sign.id, key: sign.key, share: sign.share, expiresAt: sign.expiresAt, fetch: w.fetch, now: () => w.state.nowMs}), {code: 'expired'});
	assert.ok(w.onedrive.files(alice).includes(`${MICROSOFT_SIGNING_FOLDER}/${out.id}/locked.bin`), 'still there until the sender is back');
	await sendMicrosoftSigningLink(baseArgs(w, alice, {kind: 'markdown', filename: 'b.md', markdown: markdownDoc + 'x'}));
	assert.equal(w.onedrive.files(alice).includes(`${MICROSOFT_SIGNING_FOLDER}/${out.id}/locked.bin`), false, 'the expired locked copy and its anonymous link are retired');
	const status = await parseSignatureLinkFragment(out.statusFragment);
	const checked = await checkAndPickupMicrosoftSignature(baseArgs(w, alice, {id: status.id, key: status.key, senderToken: status.senderToken}));
	assert.equal(checked.status, 'Expired');
});

test('Microsoft: a link opened twice, two signers at once, wrong key, tampered file, malformed and unknown links', async () => {
	const w = world();
	const alice = w.onedrive.signIn('alice');
	const out = await sendMicrosoftSigningLink(baseArgs(w, alice, {kind: 'markdown', filename: 'a.md', markdown: markdownDoc}));
	const sign = await parseSignatureLinkFragment(out.clientFragment);
	const read = () => readMicrosoftClientDocument({id: sign.id, key: sign.key, share: sign.share, expiresAt: sign.expiresAt, fetch: w.fetch, now: () => w.state.nowMs});
	const [d1, d2] = await Promise.all([read(), read()]);
	assert.equal(d1.documentSha256, d2.documentSha256, 'a link opened twice shows the same document');
	const results = await Promise.allSettled([
		submitMicrosoftClientSignature({id: sign.id, key: sign.key, boxes: [{id: 'sig-1', strokes}], documentSha256: d1.documentSha256, doorOrigin: DOOR, fetch: w.fetch}),
		submitMicrosoftClientSignature({id: sign.id, key: sign.key, boxes: [{id: 'sig-1', strokes: [[[1, 1, 0], [9, 9, 30]]]}], documentSha256: d2.documentSha256, doorOrigin: DOOR, fetch: w.fetch}),
	]);
	assert.equal(results.filter(r => r.status === 'fulfilled').length, 1, 'exactly one of two simultaneous signers wins');
	assert.equal(results.find(r => r.status === 'rejected').reason.code, 'already_signed');

	const out2 = await sendMicrosoftSigningLink(baseArgs(w, alice, {kind: 'markdown', filename: 'b.md', markdown: markdownDoc + '2'}));
	const s2 = await parseSignatureLinkFragment(out2.clientFragment);
	await assert.rejects(readMicrosoftClientDocument({id: s2.id, key: sign.key, share: s2.share, expiresAt: s2.expiresAt, fetch: w.fetch, now: () => w.state.nowMs}), {code: 'decrypt_failed', message: MICROSOFT_SIGNING_WORDS.wrongKey});
	const lockedPath = `${MICROSOFT_SIGNING_FOLDER}/${out2.id}/locked.bin`;
	const bytes = new Uint8Array(w.onedrive.read(alice, lockedPath));
	bytes[bytes.length - 3] ^= 0xff;
	w.onedrive.write(alice, lockedPath, bytes);
	await assert.rejects(readMicrosoftClientDocument({id: s2.id, key: s2.key, share: s2.share, expiresAt: s2.expiresAt, fetch: w.fetch, now: () => w.state.nowMs}), {code: 'decrypt_failed'});
	await assert.rejects(readMicrosoftClientDocument({id: s2.id, key: s2.key, share: 'not-a-share', fetch: w.fetch}), {code: 'tampered'});
	await assert.rejects(readMicrosoftClientDocument({id: s2.id, key: s2.key, share: 'u!AAAAAAAAAAAAAAAA', fetch: w.fetch}), {code: 'not_found'});
});

test('Microsoft: an expired sign-in asks for sign-in again, a throttled Graph is waited out, a full OneDrive says so', async () => {
	const w = world();
	const alice = w.onedrive.signIn('alice');
	w.onedrive.failures.throttleNext = 2;
	const waits = [];
	const out = await sendMicrosoftSigningLink(baseArgs(w, alice, {kind: 'markdown', filename: 'a.md', markdown: markdownDoc, wait: async ms => { waits.push(ms); }}));
	assert.ok(out.id && waits.length === 2, 'two 429s were waited out and the link still came');
	w.onedrive.expire(alice);
	await assert.rejects(sendMicrosoftSigningLink(baseArgs(w, alice, {kind: 'markdown', filename: 'b.md', markdown: markdownDoc})), {code: 'auth', message: MICROSOFT_SIGNING_WORDS.authRequired});
	await assert.rejects(sendMicrosoftSigningLink(baseArgs(w, alice, {target: {}, kind: 'markdown', filename: 'b.md', markdown: markdownDoc})), {code: 'auth'});
	const bob = w.onedrive.signIn('bob');
	w.onedrive.failures.quotaFull = true;
	await assert.rejects(sendMicrosoftSigningLink(baseArgs(w, bob, {kind: 'markdown', filename: 'c.md', markdown: markdownDoc})), {code: 'quota', message: MICROSOFT_SIGNING_WORDS.quota});
	assert.deepEqual(w.onedrive.files(bob), [], 'nothing is left behind in the sender\'s OneDrive');
});

test('Microsoft: when rapier.website refuses the slot nothing is left in the sender\'s OneDrive', async () => {
	const w = world();
	const alice = w.onedrive.signIn('alice');
	w.state.doorStatus = 429;
	await assert.rejects(sendMicrosoftSigningLink(baseArgs(w, alice, {kind: 'markdown', filename: 'a.md', markdown: markdownDoc})), {code: 'rate_limited'});
	assert.deepEqual(w.onedrive.files(alice), [], 'the files and the anonymous link were rolled back');
	w.state.doorStatus = 500;
	await assert.rejects(sendMicrosoftSigningLink(baseArgs(w, alice, {kind: 'markdown', filename: 'a.md', markdown: markdownDoc})), {code: 'provider'});
	assert.deepEqual(w.onedrive.files(alice), []);
});

test('Microsoft: createLink needs the wider ask, a refusal is a plain line and leaves nothing behind', async () => {
	const w = world();
	const alice = w.onedrive.signIn('alice');
	const doc = {kind: 'markdown', filename: 'a.md', markdown: markdownDoc};
	await assert.rejects(sendMicrosoftSigningLink(baseArgs(w, alice, {...doc, shareToken: ''})), {code: 'share_needed', message: MICROSOFT_SIGNING_WORDS.shareNeeded});
	assert.deepEqual(w.onedrive.files(alice), []);
	await assert.rejects(sendMicrosoftSigningLink(baseArgs(w, alice, {...doc, shareToken: alice})), {code: 'share_refused', message: MICROSOFT_SIGNING_WORDS.shareRefused});
	assert.deepEqual(w.onedrive.files(alice), []);
	assert.equal(w.onedrive.log.some(l => l.op === 'createLinkRefused'), true);
	const ok = await sendMicrosoftSigningLink(baseArgs(w, alice, doc));
	assert.ok(ok.clientLink);
	const wideCalls = w.calls.filter(c => /wide-/.test(c.bearer));
	assert.ok(wideCalls.every(c => /createLink$/.test(c.url)), 'the wider token touches createLink only');
});

test('Microsoft sender store: the document and the signature never meet rapier.website readable', async () => {
	const w = world();
	const alice = w.onedrive.signIn('alice');
	const out = await sendMicrosoftSigningLink(baseArgs(w, alice, {kind: 'markdown', filename: 'a.md', markdown: markdownDoc}));
	const sign = await parseSignatureLinkFragment(out.clientFragment);
	const doc = await readMicrosoftClientDocument({id: sign.id, key: sign.key, share: sign.share, expiresAt: sign.expiresAt, fetch: w.fetch, now: () => w.state.nowMs});
	await submitMicrosoftClientSignature({id: sign.id, key: sign.key, boxes: [{id: 'sig-1', strokes}], documentSha256: doc.documentSha256, doorOrigin: DOOR, fetch: w.fetch});
	const doorSees = JSON.stringify(w.doorCalls) + JSON.stringify(w.doorEnv.SIGNATURE_DB.sqlite.prepare('select * from sqlite_master').all());
	assert.equal(doorSees.includes('Rental agreement'), false, 'the Door never sees the document');
	const rows = JSON.stringify(w.doorEnv.SIGNATURE_DB.sqlite.prepare("select name from sqlite_master where type = 'table'").all());
	for (const table of JSON.parse(rows).map(r => r.name)) {
		const all = JSON.stringify(w.doorEnv.SIGNATURE_DB.sqlite.prepare(`select * from ${table}`).all());
		assert.equal(all.includes('Rental agreement'), false, `${table} holds no readable document`);
		assert.equal(all.includes(sign.key), false, `${table} never holds the link key`);
	}
});

test('Sign mode in signature/view.js: two pathways, Apple and Microsoft send, Cloudflare faded, no HTML sinks, public copy rules', () => {
	const view = readFileSync(resolve(repoRoot, 'signature/view.js'), 'utf8');
	assert.equal(/\.(?:innerHTML|outerHTML|srcdoc)\s*=/.test(view), false, 'view.js keeps zero HTML sinks');
	assert.ok(view.includes("'SIGN A DOCUMENT'") && view.includes("'SEND FOR SIGNING'"), 'the first screen has the two pathways');
	assert.equal(view.includes("'WRITE OR PASTE A DOCUMENT'") && view.indexOf("'BETA'), signOwnPick, sendBtn)") > 0, true, 'the first screen\'s choices are exactly the two, under BETA');
	assert.ok(view.includes("choices.append(make('div', 'rapier-signature-beta', 'BETA'), signOwnPick, sendBtn)"), 'BETA sits in the choice screen, right above its two buttons');
	assert.equal(/beta\.hidden|environment\?\.store === true/.test(view), false, 'BETA shows on the web and in the app: no store hide');
	const css = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../editor/styles/rapier-signature.css'), 'utf8');
	assert.match(css, /\.rapier-signature-beta \{[^}]*align-self: center;[^}]*font-size: 28px;/, 'BETA is much bigger and centered');
	assert.ok(view.includes('const CLOUDFLARE_SENDING = false'), 'Cloudflare stays faded until its Sync sign-in is finished');
	assert.ok(view.includes('rapier-signature-faded') && view.includes('sendCloudflareBtn.disabled = true'));
	assert.ok(view.includes('const MICROSOFT_SENDING = true') && view.includes('sendMicrosoftBtn.disabled = true') && view.includes('MICROSOFT_SENDING ? resolveOneDriveTarget() : null'), 'Microsoft sending is on (his 18 Dec 21:56 privacy text) and Cloudflare stays faded');
	assert.ok(view.includes("makeMicrosoftButton('send-microsoft-signin')") && view.includes("makeAppleButton('send-apple-signin')"));
	assert.ok(view.indexOf('send-apple-signin') < view.indexOf('send-microsoft-signin'), 'Apple above Microsoft, the same order as Sync');
	assert.ok(view.includes('rapier-mode-scrim-host') && view.includes('_rapierCreateModeSelector'), 'Sign mode carries the five-part mode switch');
	for (const s of [SIGNATURE_MICROSOFT_PRIVACY_WORDS, ...Object.values(MICROSOFT_SIGNING_WORDS)]) {
		assert.equal(s.includes(';'), false, `public copy has no semicolons: ${s}`);
		assert.equal(/\b(colour|honour|organise|licence|centre|cancelled)\b/i.test(s), false, `American spelling: ${s}`);
	}
});

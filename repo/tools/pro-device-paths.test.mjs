// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {receivePro, verifyProLicense, toBase64Url} from '../pro-server.js';

const PRODUCT = 'opus-converter-windows', EMAIL = 'buyer@example.com', NOW = 1800000000;
const A = 'A'.repeat(22), B = 'B'.repeat(22), C = 'C'.repeat(22);

function d1() {
	const db = new DatabaseSync(':memory:');
	const rows = sql => /^\s*(SELECT|WITH)/i.test(sql) || /RETURNING/i.test(sql);
	const stmt = (sql, args = []) => ({
		bind: (...next) => stmt(sql, next),
		first: async () => db.prepare(sql).get(...args) ?? null,
		all: async () => ({success: true, results: db.prepare(sql).all(...args)}),
		run: async () => { db.prepare(sql).run(...args); return {success: true}; },
		go: () => rows(sql) ? {success: true, results: db.prepare(sql).all(...args)} : (db.prepare(sql).run(...args), {success: true, results: []}),
	});
	return {prepare: sql => stmt(sql), batch: async list => list.map(one => one.go())};
}

async function world() {
	const pair = await crypto.subtle.generateKey({name: 'Ed25519'}, true, ['sign', 'verify']);
	const env = {
		FEEDBACK_DB: d1(), __NOW_SEC: NOW, STRIPE_WEBHOOK_SECRET: 'whsec_test', STRIPE_SECRET_KEY: 'rk_test_x',
		PRO_LICENSE_SIGNING_KEY: toBase64Url(new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey))),
		PRO_PAYMENT_LINKS: JSON.stringify({[PRODUCT]: {link: 'plink_opus01', url: 'https://buy.stripe.com/test_opus'}}),
		STRIPE_FETCH: async () => new Response(JSON.stringify({data: [{paid: true, receipt_number: '1234-5678'}]}), {status: 200}),
	};
	return {env, publicKey: toBase64Url(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)))};
}

async function hook(env, event) {
	const body = JSON.stringify(event), text = new TextEncoder();
	const key = await crypto.subtle.importKey('raw', text.encode(env.STRIPE_WEBHOOK_SECRET), {name: 'HMAC', hash: 'SHA-256'}, false, ['sign']);
	const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, text.encode(NOW + '.' + body)));
	const v1 = [...mac].map(b => b.toString(16).padStart(2, '0')).join('');
	return receivePro(new Request('https://rapier.website/api/pro/webhook', {method: 'POST', headers: {'stripe-signature': `t=${NOW},v1=${v1}`}, body}), env);
}

const session = (id, extra = {}) => ({id, object: 'checkout.session', livemode: false, mode: 'payment', payment_status: 'paid',
	payment_link: 'plink_opus01', currency: 'usd', amount_total: 100, created: NOW - 60, payment_intent: 'pi_' + id.slice(8),
	customer_details: {email: EMAIL}, ...extra});

const redeem = (env, device, receipt = '1234-5678') => receivePro(new Request('https://rapier.website/pro/redeem', {method: 'POST',
	headers: {origin: 'https://rapier.website', 'content-type': 'application/x-www-form-urlencoded'},
	body: new URLSearchParams({product: PRODUCT, device, email: EMAIL, receipt}).toString()}), env);

test('a Windows purchase paid without its computer is unlocked by Restore Purchase, twice and never a third time', async () => {
	const {env, publicKey} = await world();
	const paid = await hook(env, {type: 'checkout.session.completed', livemode: false, data: {object: session('cs_test_nodevice0001')}});
	assert.deepEqual(await paid.json(), {received: true, status: 'paid'});
	const thanks = await receivePro(new Request('https://rapier.website/pro/thanks?session_id=cs_test_nodevice0001'), env);
	const words = await thanks.text();
	assert.equal(thanks.status, 200);
	assert.match(words, /press Restore Purchase/);
	assert.doesNotMatch(words, /RPRO2\.|hello@rapier\.website/);
	for (const device of [A, B]) {
		const page = await redeem(env, device), html = await page.text();
		assert.equal(page.status, 200);
		const license = /<pre id="key">([^<]+)<\/pre>/.exec(html)[1];
		assert.ok(await verifyProLicense(license, publicKey, PRODUCT, device));
	}
	assert.equal((await redeem(env, C)).status, 403);
});

test('the Restore Purchase form is served under a referrer policy that keeps Origin on its POST', async () => {
	const {env} = await world();
	const form = await receivePro(new Request(`https://rapier.website/pro/redeem?product=${PRODUCT}&device=${A}`), env);
	assert.equal(form.headers.get('referrer-policy'), 'same-origin');
	const again = await redeem(env, A, '0000-0000');
	assert.equal(again.status, 404);
	assert.equal(again.headers.get('referrer-policy'), 'same-origin');
});

test('a disputed purchase issues no further code', async () => {
	const {env} = await world();
	await hook(env, {type: 'checkout.session.completed', livemode: false, data: {object: session('cs_test_disputed0001', {client_reference_id: A})}});
	assert.equal((await redeem(env, A)).status, 200);
	await hook(env, {type: 'charge.dispute.created', livemode: false, data: {object: {object: 'dispute', payment_intent: 'pi_disputed0001'}}});
	assert.equal((await redeem(env, B)).status, 404);
});

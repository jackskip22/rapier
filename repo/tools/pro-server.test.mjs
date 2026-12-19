// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import {DatabaseSync} from 'node:sqlite';
import worker from '../door-worker.js';
import {signProLicense, verifyProLicense, toBase64Url, emailHash, normalizeReceipt} from '../pro-server.js';
import {proPage} from './pro-page.mjs';
import {PUBLIC_TOP} from './publication-files.mjs';
import {WATERCOLOR_FREE} from '../draw/watercolor-order.mjs';
import {pageProducts} from '../family/products.mjs';
import * as RapierPro from '../family/pro-state.mjs';

if (!globalThis.crypto) globalThis.crypto = webcrypto;
const subtle = globalThis.crypto.subtle;
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const ORIGIN = 'https://rapier.website';
const LINK = 'plink_1RapierProWeb0001';

class LocalD1 {
  constructor() { this.db = new DatabaseSync(':memory:'); this.serial = Promise.resolve(); this.failing = false; this.before = null; }
  prepare(sql) {
    const self = this;
    const go = () => { if (self.failing) throw new Error('synthetic D1 outage'); self.before?.(sql); };
    const bound = args => ({
      sql, args,
      first: async () => { go(); return self.db.prepare(sql).get(...args) ?? null; },
      all: async () => { go(); return {success: true, results: self.db.prepare(sql).all(...args)}; },
      run: async () => { go(); return {success: true, meta: {changes: self.db.prepare(sql).run(...args).changes}}; },
    });
    return {sql, args: [], bind: (...args) => bound(args)};
  }
  async batch(stmts) {
    const job = () => {
      if (this.failing) throw new Error('synthetic D1 outage');
      this.db.exec('BEGIN IMMEDIATE');
      try {
        const out = stmts.map(({sql, args = []}) => /^\s*SELECT\s/i.test(sql)
          ? {success: true, results: this.db.prepare(sql).all(...args)}
          : {success: true, results: [], meta: this.db.prepare(sql).run(...args)});
        this.db.exec('COMMIT');
        return out;
      } catch (err) { this.db.exec('ROLLBACK'); throw err; }
    };
    const out = this.serial.then(job, job);
    this.serial = out.then(() => {}, () => {});
    return out;
  }
  purchases() { return this.db.prepare('SELECT * FROM pro_purchases ORDER BY session_id').all(); }
  tables() { return this.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(r => r.name); }
}

async function makeKeys() {
  const pair = await subtle.generateKey({name: 'Ed25519'}, true, ['sign', 'verify']);
  return {
    publicKey: toBase64Url(new Uint8Array(await subtle.exportKey('raw', pair.publicKey))),
    signingKey: toBase64Url(new Uint8Array(await subtle.exportKey('pkcs8', pair.privateKey))),
  };
}

async function stripeSign(rawBody, secret, timestamp) {
  const key = await subtle.importKey('raw', new TextEncoder().encode(secret), {name: 'HMAC', hash: 'SHA-256'}, false, ['sign']);
  const sig = new Uint8Array(await subtle.sign('HMAC', key, new TextEncoder().encode(`${timestamp}.${rawBody}`)));
  return `t=${timestamp},v1=${Array.from(sig, b => b.toString(16).padStart(2, '0')).join('')}`;
}

function harness(keys, overrides = {}) {
  const db = new LocalD1(), sessions = new Map(), receipts = new Map(), calls = [];
  let stripeDown = false;
  const env = {
    FEEDBACK_DB: db,
    STRIPE_SECRET_KEY: 'rk_live_testfixture000001',
    STRIPE_WEBHOOK_SECRET: 'whsec_testfixture000001',
    PRO_LICENSE_SIGNING_KEY: keys.signingKey,
    PRO_PAYMENT_LINK: LINK,
    __NOW_SEC: 1795900000,
    ASSETS: {fetch: async req => new Response('static:' + new URL(req.url).pathname)},
    STRIPE_FETCH: async url => {
      calls.push(url);
      if (stripeDown) return new Response('{}', {status: 503});
      const u = new URL(url), json = body => new Response(JSON.stringify(body), {status: 200, headers: {'content-type': 'application/json'}});
      const byId = /^\/v1\/checkout\/sessions\/(cs_[^/]+)$/.exec(u.pathname);
      if (byId) return sessions.has(byId[1]) ? json(sessions.get(byId[1])) : new Response('{}', {status: 404});
      if (u.pathname === '/v1/checkout/sessions') return json({data: [...sessions.values()].filter(s => s.payment_intent === u.searchParams.get('payment_intent'))});
      if (u.pathname === '/v1/charges') {
        const pi = u.searchParams.get('payment_intent');
        return json({data: [{id: 'ch_' + pi, paid: true, payment_intent: pi, receipt_number: receipts.get(pi) ?? null}]});
      }
      return new Response('{}', {status: 404});
    },
    ...overrides,
  };
  return {env, db, sessions, receipts, calls, setStripeDown(v) { stripeDown = v; }};
}

const session = (id, pi, email, extra = {}) => ({id, object: 'checkout.session', livemode: true, mode: 'payment', payment_status: 'paid',
  amount_total: 500, currency: 'usd', payment_intent: pi, payment_link: LINK, customer_details: {email}, created: 1795899950, ...extra});
const hook = async (h, type, object, at = h.env.__NOW_SEC) => {
  const body = JSON.stringify({id: 'evt_' + Math.random().toString(36).slice(2), type, livemode: true, data: {object}});
  return worker.fetch(new Request(ORIGIN + '/api/pro/webhook', {method: 'POST', headers: {'stripe-signature': await stripeSign(body, h.env.STRIPE_WEBHOOK_SECRET, at)}, body}), h.env);
};
const thanks = (h, id, init) => worker.fetch(new Request(`${ORIGIN}/pro/thanks?session_id=${id}`, init), h.env);
const restore = (h, body, {ip = '198.51.100.7', origin = ORIGIN, type = 'application/json'} = {}) => worker.fetch(new Request(ORIGIN + '/api/pro/restore',
  {method: 'POST', headers: {origin, 'content-type': type, 'CF-Connecting-IP': ip}, body: JSON.stringify(body)}), h.env);
const licenseIn = html => /<pre id="key">([^<]+)<\/pre>/.exec(html)?.[1] ?? null;
const visibleText = html => html.replace(/<style[\s\S]*?<\/style>/g, '').replace(/<script[\s\S]*?<\/script>/g, '').replace(/<[^>]+>/g, ' ');
function publicWords(text, label) {
  assert.equal(text.includes(';'), false, label + ' has no semicolons: ' + text);
  assert.equal(/\b(?:we|we're|we've|we'll|our|us)\b/i.test(text), false, label + ' never says we: ' + text);
}

const keys = await makeKeys(), otherKeys = await makeKeys();

{
  const ui = await readFile(join(repoRoot, 'editor/ui.html'), 'utf8');
  assert.equal(ui.split('<!-- PRO_CHECKOUT -->').length, 2, 'ui.html carries the Pro slot once');
  assert.equal(proPage(ui, {pro: null, publicKey: null}).includes('rapier-pro-config'), false, 'no configuration, no element');
  const filled = proPage(ui, {pro: 'https://buy.stripe.com/test_rapier_web_pro', publicKey: keys.publicKey});
  assert.ok(filled.includes('<script type="application/json" id="rapier-pro-config">'));
  assert.throws(() => proPage(ui, {pro: 'https://buy.stripe.com/abc', publicKey: null}), /together/);
  assert.throws(() => proPage(ui, {pro: 'https://evil.example/pay', publicKey: keys.publicKey}), /buy\.stripe\.com/);
  assert.throws(() => proPage(ui, {pro: 'https://buy.stripe.com/pay', publicKey: 'short'}), /32-byte/);
  assert.deepEqual(JSON.parse(await readFile(join(repoRoot, 'pro-checkout.json'), 'utf8')), {pro: null, publicKey: null}, 'Pro lands off until configured');

  const headers = await readFile(join(repoRoot, '_headers'), 'utf8');
  const csp = headers.split('\n').find(l => l.startsWith('  Content-Security-Policy:'));
  assert.equal(/stripe/i.test(csp), false, 'the page loads no Stripe script, frame or form');
  assert.ok(csp.includes("form-action 'none'") && csp.includes("connect-src 'self'"));

  const wrangler = JSON.parse((await readFile(join(repoRoot, 'wrangler.jsonc'), 'utf8')).replace(/^\s*\/\/.*$/gm, ''));
  for (const route of ['/api/pro/webhook', '/api/pro/restore', '/pro/thanks', '/pro/thanks/']) assert.ok(wrangler.assets.run_worker_first.includes(route), route);
  assert.equal(wrangler.send_email, undefined, 'no email binding: nothing is mailed');
  assert.equal(JSON.stringify(wrangler).includes('PRO_'), false, 'no Pro value in the config: secrets live in the Worker');
  assert.ok(PUBLIC_TOP.includes('pro-server.js'), 'the public repository carries the module door-worker.js imports');
  const source = await readFile(join(repoRoot, 'pro-server.js'), 'utf8');
  assert.equal(/console\.|PRO_EMAIL|send\(/.test(source), false, 'no log line and no email');
}

{
  const valid = await signProLicense('cs_live_1111111111111111', 1795900000, keys.signingKey);
  assert.ok(valid.startsWith('RPRO1.') && !valid.includes('cs_live_'), 'the session id is hashed');
  assert.equal(await signProLicense('cs_live_1111111111111111', 1795900000, keys.signingKey), valid, 'deterministic');
  assert.ok(await verifyProLicense(`  ${valid}\n`, keys.publicKey));
  assert.equal(await verifyProLicense(valid, otherKeys.publicKey), null, 'another key');
  const [prefix, payload, sig] = valid.split('.');
  const forged = toBase64Url(new TextEncoder().encode(JSON.stringify({v: 1, p: 'rapier-web-pro', s: '0'.repeat(32), iat: 1795900001})));
  assert.equal(await verifyProLicense(`${prefix}.${forged}.${sig}`, keys.publicKey), null, 'altered payload');
  const flipped = sig.split(''); flipped[10] = flipped[10] === 'A' ? 'B' : 'A';
  assert.equal(await verifyProLicense(`${prefix}.${payload}.${flipped.join('')}`, keys.publicKey), null, 'altered signature');
  assert.equal(await verifyProLicense(`RPRO2.${payload}.${sig}`, keys.publicKey), null, 'other version');
  assert.equal(await verifyProLicense(`${prefix}.${payload}=.${sig}`, keys.publicKey), null, 'padded base64');
  const other = toBase64Url(new TextEncoder().encode(JSON.stringify({v: 1, p: 'rapier-android-pro', s: 'a'.repeat(32), iat: 1795900000})));
  const signKey = await subtle.importKey('pkcs8', Buffer.from(keys.signingKey.replace(/-/g, '+').replace(/_/g, '/'), 'base64'), {name: 'Ed25519'}, false, ['sign']);
  const otherSig = toBase64Url(new Uint8Array(await subtle.sign({name: 'Ed25519'}, signKey, new TextEncoder().encode('RPRO1.' + other))));
  assert.equal(await verifyProLicense(`RPRO1.${other}.${otherSig}`, keys.publicKey), null, 'another product');
  assert.equal(normalizeReceipt(' #1234-5678 '), '12345678');
  assert.equal(normalizeReceipt('12-3'), '', 'too short');
}

{
  const h = harness(keys);
  const s = session('cs_live_webhookFirst000001', 'pi_live_001', 'Alice.Buyer@Example.com');
  h.receipts.set('pi_live_001', '1234-5678');
  const body = JSON.stringify({id: 'evt_1', type: 'checkout.session.completed', livemode: true, data: {object: s}});
  const post = sig => worker.fetch(new Request(ORIGIN + '/api/pro/webhook', {method: 'POST', headers: {'stripe-signature': sig}, body}), h.env);
  assert.equal((await post('t=1795900000,v1=' + '00'.repeat(32))).status, 400, 'forged signature');
  assert.equal((await post(await stripeSign(body, h.env.STRIPE_WEBHOOK_SECRET, h.env.__NOW_SEC - 301))).status, 400, 'outside the 300 s window');
  assert.equal((await post(await stripeSign(body, 'whsec_wrong', h.env.__NOW_SEC))).status, 400, 'another secret');
  const ok = await post(await stripeSign(body, h.env.STRIPE_WEBHOOK_SECRET, h.env.__NOW_SEC));
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), {received: true, status: 'paid'});
  assert.deepEqual(h.db.tables(), ['pro_activations', 'pro_purchases', 'pro_restore_rate']);
  const [row] = h.db.purchases();
  assert.equal(row.email_hash, await emailHash('alice.buyer@example.com'), 'the email is kept only as its digest');
  assert.equal(JSON.stringify(row).toLowerCase().includes('alice'), false, 'no address in the row');
  assert.equal(row.receipt_norm, '12345678', 'the receipt number is read when the purchase is recorded');

  const other = await hook(h, 'checkout.session.completed', session('cs_live_otherProduct00001', 'pi_live_x', 'x@example.com', {payment_link: 'plink_SomethingElse01'}));
  assert.deepEqual(await other.json(), {received: true, ignored: true});
  assert.equal(h.db.purchases().length, 1);
  assert.equal((await thanks(h, 'cs_live_otherProduct00001')).status, 400, 'its thanks page unlocks nothing');

  assert.equal((await thanks(h, s.id, {method: 'HEAD'})).status, 204);
  assert.equal((await thanks(h, s.id, {headers: {'sec-purpose': 'prefetch'}})).status, 204);
  assert.equal(h.db.purchases()[0].thanks_shown_at, null, 'HEAD and prefetch spend nothing');
  h.setStripeDown(true);
  const first = await thanks(h, s.id);
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('cache-control'), 'no-store');
  const csp = first.headers.get('content-security-policy');
  assert.ok(/script-src 'nonce-[A-Za-z0-9_-]{22}'/.test(csp) && !csp.includes('unsafe-inline'), 'the thanks page runs only its own script');
  const html = await first.text();
  const license = licenseIn(html);
  assert.ok(await verifyProLicense(license, keys.publicKey), 'the thanks page signs with Stripe down: the webhook recorded it');
  publicWords(visibleText(html), 'thanks page');
  const second = await (await thanks(h, s.id)).text();
  assert.equal(licenseIn(second), null, 'shown once');
  publicWords(visibleText(second), 'thanks page, second visit');
  h.setStripeDown(false);
  assert.equal((await post(await stripeSign(body, h.env.STRIPE_WEBHOOK_SECRET, h.env.__NOW_SEC))).status, 200, 'a replay is accepted');
  assert.equal(h.db.purchases().length, 1);
  assert.notEqual(h.db.purchases()[0].thanks_shown_at, null, 'and changes nothing');

  const bare = harness(keys, {PRO_PAYMENT_LINK: undefined});
  assert.equal((await hook(bare, 'checkout.session.completed', s)).status, 503);
}

{
  const h = harness(keys);
  const s = session('cs_live_underpaid000001', 'pi_live_under', '', {amount_total: 100, currency: 'aud'});
  h.db.failing = true;
  assert.equal((await hook(h, 'checkout.session.completed', s)).status, 503, 'D1 down');
  h.db.failing = false;
  const res = await hook(h, 'checkout.session.completed', s);
  assert.deepEqual(await res.json(), {received: true, status: 'reconcile'});
  const [row] = h.db.purchases();
  assert.ok(row.note.includes('unexpected_currency:aud') && row.note.includes('unexpected_amount:100') && row.note.includes('missing_buyer_email'));
  const page = await thanks(h, s.id);
  assert.equal(page.status, 202);
  assert.equal(licenseIn(await page.text()), null, 'no license for an unsettled payment');
  const abroad = session('cs_live_adaptive0000001', 'pi_live_eur', 'eu@example.org', {currency: 'eur', amount_total: 470,
    currency_conversion: {source_currency: 'usd', amount_total: 500, amount_subtotal: 500, fx_rate: '0.94'}});
  assert.deepEqual(await (await hook(h, 'checkout.session.completed', abroad)).json(), {received: true, status: 'paid'});
}

{
  const h = harness(keys);
  const s = session('cs_live_thanksFirst000002', 'pi_live_002', 'bob@example.org');
  h.sessions.set(s.id, s);
  h.setStripeDown(true);
  const down = await thanks(h, s.id);
  assert.equal(down.status, 503, 'Stripe down and no webhook yet');
  assert.equal(h.db.purchases().length, 0);
  h.setStripeDown(false);
  const page = await thanks(h, s.id);
  assert.equal(page.status, 200, 'Stripe confirms the session');
  const license = licenseIn(await page.text());
  assert.ok(await verifyProLicense(license, keys.publicKey));
  assert.equal(h.db.purchases()[0].receipt_norm, null, 'Stripe had not sent the receipt yet');
  assert.equal((await hook(h, 'checkout.session.completed', s)).status, 200, 'the later webhook');
  assert.notEqual(h.db.purchases()[0].thanks_shown_at, null);

  h.receipts.set('pi_live_002', '2468-1357');
  assert.equal((await restore(h, {email: 'bob@example.org', receipt: '1111-2222'})).status, 404, 'a wrong number');
  const good = await restore(h, {email: '  BOB@Example.org ', receipt: '#2468 1357'});
  assert.equal(good.status, 200);
  assert.equal((await good.json()).license, license, 'the same license the thanks page showed');
  assert.equal(h.db.purchases()[0].receipt_norm, '24681357', 'kept after the first read');
  const calls = h.calls.length;
  assert.equal((await restore(h, {email: 'bob@example.org', receipt: '24681357'}, {ip: '198.51.100.8'})).status, 200);
  assert.equal(h.calls.length, calls, 'a kept number needs no Stripe call');
  assert.equal((await restore(h, {email: 'stranger@example.org', receipt: '24681357'}, {ip: '198.51.100.9'})).status, 404, 'another email');

  assert.equal((await restore(h, {email: 'bob@example.org', receipt: '24681357'}, {origin: 'https://evil.example'})).status, 403);
  assert.equal((await restore(h, {email: 'bob@example.org', receipt: '24681357'}, {type: 'text/plain'})).status, 415);
  assert.equal((await restore(h, {email: 'bob@example.org'})).status, 400);
  h.db.failing = true;
  assert.equal((await restore(h, {email: 'bob@example.org', receipt: '24681357'}, {ip: '198.51.100.10'})).status, 503, 'D1 down');
  h.db.failing = false;

  const e = harness(keys);
  for (let i = 0; i < 5; i++) assert.equal((await restore(e, {email: 'eve@example.org', receipt: '0000000' + i}, {ip: '203.0.113.' + i})).status, 404);
  assert.equal((await restore(e, {email: 'eve@example.org', receipt: '00000009'}, {ip: '203.0.113.99'})).status, 429, 'sixth try for one email');
  for (let i = 0; i < 10; i++) assert.equal((await restore(e, {email: `p${i}@example.org`, receipt: '00000001'}, {ip: '192.0.2.1'})).status, 404);
  assert.equal((await restore(e, {email: 'p99@example.org', receipt: '00000001'}, {ip: '192.0.2.1'})).status, 429, 'eleventh try from one network');
  e.env.__NOW_SEC += 3600;
  assert.equal((await restore(e, {email: 'eve@example.org', receipt: '00000009'}, {ip: '203.0.113.99'})).status, 404, 'the next hour');
  const stored = e.db.db.prepare('SELECT identity FROM pro_restore_rate').all().map(r => r.identity).join(' ');
  assert.equal(/eve|203\.0|192\.0/.test(stored), false, 'the limits keep digests only');

  const r = await hook(h, 'charge.refunded', {id: 'ch_live_002', object: 'charge', payment_intent: 'pi_live_002', amount: 500, amount_refunded: 500, refunded: true});
  assert.equal(r.status, 200);
  assert.equal(h.db.purchases()[0].status, 'refunded');
  h.env.__NOW_SEC += 3600;
  assert.equal((await restore(h, {email: 'bob@example.org', receipt: '24681357'}, {ip: '198.51.100.11'})).status, 404);
  assert.equal((await thanks(h, s.id)).status, 403);
  await hook(h, 'checkout.session.completed', s);
  assert.equal(h.db.purchases()[0].status, 'refunded');
  assert.ok(await verifyProLicense(license, keys.publicKey), 'a browser already unlocked stays unlocked offline');
}

{
  const h = harness(keys);
  const s = session('cs_live_sameSecond000001', 'pi_live_same', 'same@example.org');
  assert.equal((await hook(h, 'checkout.session.completed', s)).status, 200);
  const realRandom = crypto.getRandomValues.bind(crypto);
  crypto.getRandomValues = array => { array.fill(7); return array; };
  let pages;
  try { pages = await Promise.all([thanks(h, s.id), thanks(h, s.id)]); } finally { crypto.getRandomValues = realRandom; }
  const shown = (await Promise.all(pages.map(async res => licenseIn(await res.text())))).filter(Boolean);
  assert.equal(shown.length, 1, 'one of two concurrent claims shows the license');

  const g = harness(keys, {PRO_LICENSE_SIGNING_KEY: 'not-a-signing-key'});
  const t = session('cs_live_signFailure000001', 'pi_live_sign', 'sign@example.org');
  assert.equal((await hook(g, 'checkout.session.completed', t)).status, 200);
  assert.equal((await thanks(g, t.id)).status, 503, 'a signing failure asks for a reload');
  assert.equal(g.db.purchases()[0].thanks_shown_at, null, 'and leaves the showing unspent');
  g.env.PRO_LICENSE_SIGNING_KEY = keys.signingKey;
  const retry = await thanks(g, t.id);
  assert.equal(retry.status, 200);
  assert.ok(await verifyProLicense(licenseIn(await retry.text()), keys.publicKey), 'the reload shows the license');

  const r = harness(keys);
  const u = session('cs_live_refundMidThanks01', 'pi_live_mid', 'mid@example.org');
  assert.equal((await hook(r, 'checkout.session.completed', u)).status, 200);
  r.db.before = sql => { if (/^UPDATE pro_purchases SET thanks_shown_at/.test(sql)) { r.db.before = null; r.db.db.exec("UPDATE pro_purchases SET status = 'refunded'"); } };
  const mid = await thanks(r, u.id);
  assert.equal(mid.status, 403, 'a concurrent refund is named');
  assert.equal(licenseIn(await mid.text()), null);
  assert.equal(r.db.purchases()[0].thanks_shown_at, null, 'nothing was shown');

  const q = harness(keys);
  const v = session('cs_live_refundMidRestore1', 'pi_live_hyd', 'hyd@example.org');
  assert.equal((await hook(q, 'checkout.session.completed', v)).status, 200);
  assert.equal(q.db.purchases()[0].receipt_norm, null, 'no receipt number yet');
  q.receipts.set('pi_live_hyd', '1357-2468');
  const stripe = q.env.STRIPE_FETCH;
  q.env.STRIPE_FETCH = async url => {
    if (new URL(url).pathname === '/v1/charges') q.db.db.exec("UPDATE pro_purchases SET status = 'refunded'");
    return stripe(url);
  };
  assert.equal((await restore(q, {email: 'hyd@example.org', receipt: '1357-2468'})).status, 404, 'a purchase refunded mid-restore issues nothing');
  q.env.STRIPE_FETCH = stripe;
  q.db.db.exec("UPDATE pro_purchases SET status = 'paid'");
  const back = await restore(q, {email: 'hyd@example.org', receipt: '1357-2468'}, {ip: '198.51.100.20'});
  assert.equal(back.status, 200, 'the control: the same restore of a paid purchase issues');
}

const platformCode = await readFile(join(repoRoot, 'shell/platform.js'), 'utf8');
function page({origin = ORIGIN, pathname = '/', framed = false, carried = false, config = {pro: 'https://buy.stripe.com/test_webpro', publicKey: keys.publicKey}, fetchFn = null, openReturns = {}, stored = null, cryptoImpl = webcrypto} = {}) {
  const store = new Map(stored ? [['rapier:pro:license', stored]] : []), opened = [], listeners = new Map(), saves = [];
  const win = {
    location: {origin, protocol: new URL(origin).protocol, hostname: new URL(origin).hostname, pathname, search: '', hash: '', href: origin + pathname},
    navigator: {userAgent: 'Mozilla/5.0 Chrome/155.0'},
    history: {state: null, length: 1, pushState() {}, replaceState() {}, go() {}},
    localStorage: {getItem: k => store.has(k) ? store.get(k) : null, setItem: (k, v) => { saves.push(String(v)); store.set(k, String(v)); }, removeItem: k => { store.delete(k); }},
    sessionStorage: {getItem: () => null, setItem() {}, removeItem() {}},
    RapierPreferenceDefinitions: {PREFERENCE_ACCENTS: [], PREFERENCE_DEFINITIONS: {}},
    RapierProducts: pageProducts(), RapierPro,
    crypto: cryptoImpl, TextEncoder, TextDecoder, URL, URLSearchParams, Blob, EventTarget,
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
    BroadcastChannel: class { postMessage() {} addEventListener() {} close() {} },
    open(url, target, features) { opened.push({url, target, features}); return openReturns; },
    addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, []); listeners.get(type).push(fn); },
    removeEventListener() {},
    dispatchEvent(ev) { for (const fn of listeners.get(ev.type) || []) fn(ev); return true; },
    matchMedia: () => ({matches: false, addEventListener() {}}),
    fetch: fetchFn || (async () => { throw new Error('offline'); }),
    atob: s => Buffer.from(s, 'base64').toString('binary'), btoa: s => Buffer.from(s, 'binary').toString('base64'),
    setTimeout, clearTimeout, requestAnimationFrame: fn => setTimeout(fn, 0),
    document: {
      readyState: 'complete', visibilityState: 'visible',
      documentElement: {style: {setProperty() {}}, classList: {add() {}}, hasAttribute: () => false},
      head: {appendChild() {}}, body: {classList: {contains: () => false}},
      createElement: () => ({setAttribute() {}, style: {}, classList: {add() {}, remove() {}}}),
      getElementById: id => id === 'rapier-document' ? (carried ? {} : null) : id === 'rapier-pro-config' && config ? {textContent: JSON.stringify(config)} : null,
      querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, removeEventListener() {},
    },
  };
  win.window = win; win.globalThis = win; win.self = win; win.top = framed ? {} : win; win.parent = win.top;
  vm.runInNewContext(platformCode, win, {filename: 'platform.js'});
  return {win, store, saves, opened, pro: win.RapierPlatform.pro};
}
const signed = await signProLicense('cs_live_webbrowser0001', 1795900000, keys.signingKey);
{
  assert.equal(page({config: null}).pro.supported, false, 'no configuration: the website sells nothing and stays free');
  assert.equal(page({framed: true}).pro.supported, false, 'framed');
  assert.equal(page({carried: true}).pro.supported, false, 'a carried document');
  assert.equal(page({origin: 'https://other.example'}).pro.supported, false, 'another origin');
  assert.equal(page({pathname: '/embed/'}).pro.supported, false, 'an embed');
  assert.equal('freeColors' in page().win.RapierPlatform.water, false, 'the free counts live once, in draw/watercolor-order.mjs');
  assert.deepEqual(WATERCOLOR_FREE, {rapier: {colors: 7, brushes: 5}, watercolor: {colors: 7, brushes: 5}, web: {colors: 12, brushes: 6}, ios: {colors: 12, brushes: 6}});

  const web = page({fetchFn: async (url, init) => {
    assert.equal(url, '/api/pro/restore');
    assert.deepEqual(JSON.parse(init.body), {email: 'alice@example.com', receipt: '#1234-5678'});
    return new Response(JSON.stringify({license: signed}), {status: 200});
  }});
  await web.win.RapierPlatform.environment.ready();
  assert.equal(web.pro.supported, true);
  assert.equal(web.pro.state().unlocked, false);
  const bought = await web.pro.purchase();
  assert.deepEqual(web.opened, [{url: 'https://buy.stripe.com/test_webpro', target: '_blank', features: undefined}], 'one plain link, in a new tab');
  assert.equal(bought.message, '', 'nothing said: the checkout tab is what the person sees');
  const blocked = page({openReturns: null});
  await blocked.win.RapierPlatform.environment.ready();
  assert.equal((await blocked.pro.purchase()).message, 'Allow pop-ups to buy.');

  const forgedKey = signed.slice(0, -20) + (signed.at(-20) === 'A' ? 'B' : 'A') + signed.slice(-19);
  assert.notEqual(forgedKey, signed);
  assert.equal((await web.pro.restore(forgedKey)).message, 'That license key is not valid.');
  assert.equal((await web.pro.restore('alice@example.com', '')).message, 'Enter your email and receipt number.');
  const restored = await web.pro.restore('Alice@Example.com', '#1234-5678');
  assert.equal(restored.unlocked, true);
  assert.equal(restored.message, 'Rapier Pro unlocked.');
  assert.equal(web.store.get('rapier:pro:license'), signed);
  assert.equal((await web.pro.refresh()).unlocked, true, 'offline, still unlocked');
  for (const message of [bought.message, blocked.pro.state().message, restored.message, 'That license key is not valid.', 'Enter your email and receipt number.',
    'No purchase matches.', 'Too many tries. Try later.', 'Restore is unavailable. Try later.']) {
    publicWords(message, 'toast');
    assert.ok(message.split(/\s+/).length <= 6, 'a toast is 2 to 6 words: ' + message);
  }

  const forger = page({fetchFn: async () => new Response(JSON.stringify({license: await signProLicense('cs_live_forged000000001', 1795900000, otherKeys.signingKey)}), {status: 200})});
  await forger.win.RapierPlatform.environment.ready();
  assert.equal((await forger.pro.restore('a@example.com', '12345678')).unlocked, false);
  for (const [status, words] of [[404, 'No purchase matches.'], [429, 'Too many tries. Try later.'], [503, 'Restore is unavailable. Try later.']]) {
    const p = page({fetchFn: async () => new Response('{}', {status})});
    await p.win.RapierPlatform.environment.ready();
    assert.equal((await p.pro.restore('a@example.com', '12345678')).message, words);
  }
  const offline = page();
  await offline.win.RapierPlatform.environment.ready();
  assert.equal((await offline.pro.restore('a@example.com', '12345678')).message, 'You’re offline.');
  assert.equal((await offline.pro.restore(signed)).unlocked, true, 'a license key unlocks with no network');

  const wrongKey = page({config: {pro: 'https://buy.stripe.com/test_webpro', publicKey: otherKeys.publicKey}, stored: signed});
  await wrongKey.win.RapierPlatform.environment.ready();
  assert.equal(wrongKey.pro.state().unlocked, false);
  assert.equal(wrongKey.store.get('rapier:pro:license'), signed, 'kept');
  const boot = page({stored: signed});
  await boot.win.RapierPlatform.environment.ready();
  assert.equal(boot.pro.state().unlocked, true, 'a stored license unlocks at boot, with no network');
}

const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return {promise, resolve}; };
const tick = () => new Promise(r => setTimeout(r, 0));
const signedOld = await signProLicense('cs_live_webbrowserOld01', 1795900000, keys.signingKey);
const signedNew = await signProLicense('cs_live_webbrowserNew01', 1795900000, keys.signingKey);
function heldCrypto(license, hold) {
  const sig = Buffer.from(license.split('.')[2].replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  return {getRandomValues: a => webcrypto.getRandomValues(a), subtle: {
    importKey: (...args) => webcrypto.subtle.importKey(...args),
    verify: async (alg, key, signature, data) => {
      const real = await webcrypto.subtle.verify(alg, key, signature, data);
      return Buffer.from(signature).equals(sig) ? (await hold.promise) && real : real;
    },
  }};
}
{
  const endings = [
    ['404', () => new Response('{}', {status: 404})],
    ['429', () => new Response('{}', {status: 429})],
    ['503', () => new Response('{}', {status: 503})],
    ['offline', () => { throw new Error('offline'); }],
    ['a forged answer', async () => new Response(JSON.stringify({license: await signProLicense('cs_live_forged000000002', 1795900000, otherKeys.signingKey)}), {status: 200})],
    ['an older license', () => new Response(JSON.stringify({license: signedOld}), {status: 200})],
  ];
  for (const [label, ending] of endings) {
    const answer = deferred();
    const p = page({fetchFn: async () => { await answer.promise; return ending(); }});
    await p.win.RapierPlatform.environment.ready();
    assert.equal(p.pro.state().unlocked, false, label + ': starts locked');
    const receipt = p.pro.restore('alice@example.com', '#1234-5678');
    await tick();
    const key = await p.pro.restore(signedNew);
    assert.equal(key.unlocked, true, label + ': the key unlocks');
    answer.resolve();
    const late = await receipt;
    assert.equal(late.unlocked, true, label + ': the older receipt restore does not lock a verified buyer');
    assert.equal(p.pro.state().unlocked, true, label + ': still unlocked');
    assert.equal(p.pro.state().message, 'Rapier Pro unlocked.', label + ': the newer result stands');
    assert.equal(p.store.get('rapier:pro:license'), signedNew, label + ': the newer key stays stored');
    assert.deepEqual(p.saves, [signedNew], label + ': saved once');
    assert.equal(p.win.RapierPlatform.water.available, false, label + ': Pro Watercolor stays in native apps only');
    assert.equal(p.win.RapierPlatform.water.authorize, null, label + ': website never authorizes Pro Watercolor');
  }
  const hold = deferred();
  const p = page({stored: signedOld, cryptoImpl: heldCrypto(signedOld, hold)});
  void p.win.RapierPlatform.environment.ready();
  await tick();
  const key = await p.pro.restore(signedNew);
  assert.equal(key.unlocked, true, 'the newer key unlocks while the old check is held');
  hold.resolve(false);
  await p.win.RapierPlatform.environment.ready();
  await tick();
  assert.equal(p.pro.state().unlocked, true, 'a stale failed refresh does not lock a verified buyer');
  assert.equal(p.store.get('rapier:pro:license'), signedNew, 'the newer key stays stored');
  assert.deepEqual(p.saves, [signedNew], 'saved once');
  assert.equal((await p.pro.refresh()).unlocked, true, 'a fresh refresh agrees');
  assert.equal(p.win.RapierPlatform.water.available, false, 'Pro Watercolor stays in native apps only');

  const tab = page();
  await tab.win.RapierPlatform.environment.ready();
  assert.equal((await tab.pro.restore(signedNew)).unlocked, true);
  tab.store.set('rapier:pro:license', 'RPRO1.not.valid');
  tab.win.dispatchEvent({type: 'storage', key: 'rapier:pro:license'});
  await tick(); await tick();
  assert.equal((await tab.pro.refresh()).unlocked, true, 'a failed refresh never locks a verified buyer');

  const slow = deferred();
  const two = page({fetchFn: async () => { await slow.promise; return new Response(JSON.stringify({license: signedOld}), {status: 200}); }});
  await two.win.RapierPlatform.environment.ready();
  const first = two.pro.restore('alice@example.com', '12345678');
  await tick();
  await two.pro.restore(signedNew);
  slow.resolve();
  await first;
  assert.equal(two.store.get('rapier:pro:license'), signedNew, 'a stale successful restore does not overwrite a newer key');
  assert.deepEqual(two.saves, [signedNew]);

  const plain = page();
  await plain.win.RapierPlatform.environment.ready();
  assert.equal(plain.pro.state().unlocked, false);
  assert.equal((await plain.pro.restore('RPRO1.not.valid')).unlocked, false);
  assert.equal((await plain.pro.restore(signedNew.slice(0, -20) + (signedNew.at(-20) === 'A' ? 'B' : 'A') + signedNew.slice(-19))).unlocked, false);
  assert.equal(plain.pro.state().unlocked, false);
  assert.equal(plain.win.RapierPlatform.water.available, false);
  assert.deepEqual(plain.saves, []);
}

{
  const engine = await readFile(join(repoRoot, 'editor/engine.js'), 'utf8');
  const slice = engine.slice(engine.indexOf('function _rapierProFeatures()'), engine.indexOf('function _rapierAnnouncementTarget()'));
  const unlocked = page({stored: signed}); await unlocked.win.RapierPlatform.environment.ready();
  const locked = page(); await locked.win.RapierPlatform.environment.ready();
  const gate = {window: {RapierPlatform: locked.win.RapierPlatform}, RapierProducts: pageProducts(), RapierPro,
    _rapierPaints: () => true, _rapierUiOpenProSheet: () => {}};
  vm.runInNewContext(slice, gate);
  const all = Array.from(gate._rapierProFeatures(), f => f.id), here = Array.from(gate._rapierProFeaturesHere(), f => f.id);
  assert.deepEqual(here, all.filter(id => !['widget', 'icon', 'lockedNotes', 'palettes', 'video', 'trace', 'watercolorColors', 'watercolorBrushes', 'mixing', 'values', 'sync'].includes(id)), 'website excludes device-only, Sync, and native-only Pro Watercolor');
  assert.ok(!here.includes('sync'), 'the website\'s Pro sheet does not list Sync, it is free there (the owner, 9 December)');
  assert.equal(gate._rapierProFeatures().find(f => f.id === 'sync').name, 'Sync with Cloudflare, Apple, Microsoft, GitHub or your own storage', 'Android\'s Pro names the Sync choices that ship (the owner, 9 December: Google left out, no Sync free on Android)');
  assert.ok(here.includes('presets') && !here.includes('watercolorColors') && here.includes('compare.full'));
  assert.equal(gate._rapierProStore(), 'rapier.website');
  for (const id of all)
    assert.equal(gate._rapierFeatureAllowedForPlatform(id, locked.win.RapierPlatform), false, id + ': the website gate reads the whole list, as Android\'s');
  assert.equal(gate._rapierFeatureAllowedForPlatform('markdownExport', locked.win.RapierPlatform), true, 'what is not Pro stays free');
  assert.equal(gate._rapierFeatureAllowedForPlatform('focus', unlocked.win.RapierPlatform), true, 'a license unlocks');
  assert.equal(gate._rapierFeatureAllowedForPlatform('focus', page({framed: true}).win.RapierPlatform), true, 'an embed stays free');
  const android = {environment: {id: 'android'}, pro: {supported: true, state: () => ({unlocked: false})}};
  assert.equal(gate._rapierFeatureAllowedForPlatform('watercolorColors', android), false);
  assert.equal(gate._rapierProFeaturesHere(android).length, 17);
}

{
  const order = await import('../draw/watercolor-order.mjs'), data = await import('../draw/water-data.mjs');
  const waterPro = await readFile(join(repoRoot, 'draw/water-pro.js'), 'utf8');
  const gateSource = 'let _rapierIosWaterOwner = null;\n' + ['_rapierWaterOwner', '_rapierWaterCarriedHost', '_rapierWaterProAvailable', '_rapierWaterProOffered', '_rapierWaterProFree'].map(name => {
    const at = waterPro.indexOf('function ' + name + '('); let depth = 0, i = waterPro.indexOf('{', at);
    for (; i < waterPro.length; i++) { if (waterPro[i] === '{') depth++; else if (waterPro[i] === '}' && --depth === 0) break; }
    return waterPro.slice(at, i + 1);
  }).join('\n');
  const ordered = order.watercolorOrdered(data.WATER_PIGMENTS), brushesOrdered = order.watercolorBrushesOrdered(data.WATER_BRUSHES);
  const check = async ({pathname = '/', stored = null, config} = {}) => {
    const p = page({pathname, stored, ...(config === undefined ? {} : {config})});
    await p.win.RapierPlatform.environment.ready();
    const ctx = {globalThis: {RapierPlatform: p.win.RapierPlatform, RapierWatercolorOrder: order}, _rapierWaterEngine: () => data};
    vm.runInNewContext(gateSource + '\nglobalThis.free = _rapierWaterProFree; globalThis.offered = _rapierWaterProOffered; globalThis.available = _rapierWaterProAvailable;', ctx);
    const g = ctx.globalThis;
    return {p, offered: g.offered(), available: g.available(), color: n => g.free('pigment', ordered[n].id), brush: n => g.free('brush', brushesOrdered[n].id)};
  };
  const site = await check();
  assert.equal(site.offered, true, 'the website sells watercolor Pro');
  assert.equal(site.available, false);
  assert.ok(site.color(order.WATERCOLOR_FREE.web.colors - 1) && !site.color(order.WATERCOLOR_FREE.web.colors), 'the website\'s broader free color range');
  assert.ok(site.brush(order.WATERCOLOR_FREE.web.brushes - 1) && !site.brush(order.WATERCOLOR_FREE.web.brushes));
  assert.equal(site.p.win.RapierPlatform.water.readPalettes, null, 'no saved palettes on the web');
  assert.equal(site.p.win.RapierPlatform.water.shareVideo, null, 'no time-lapse video on the web');
  const wc = await check({pathname: '/watercolor'});
  assert.ok(wc.color(order.WATERCOLOR_FREE.web.colors - 1) && !wc.color(order.WATERCOLOR_FREE.web.colors), 'the website\'s broader free color range on /watercolor too');
  assert.ok(wc.brush(order.WATERCOLOR_FREE.web.brushes - 1) && !wc.brush(order.WATERCOLOR_FREE.web.brushes));
  for (const pathname of ['/', '/watercolor']) {
    const pro = await check({pathname, stored: signed});
    assert.equal(pro.available, false, 'Pro Watercolor stays in native apps only on ' + pathname);
    assert.equal(pro.p.win.RapierPlatform.water.authorize, null, 'website never authorizes Pro Watercolor on ' + pathname);
  }
  const off = await check({config: null});
  assert.equal(off.p.win.RapierPlatform.pro.supported, false, 'payment stays off while Stripe config is null');
  assert.equal(off.offered, true, 'the website still shows the full watercolor range and Pro offer while payment is off');
  assert.equal(off.available, false);
  assert.ok(off.color(order.WATERCOLOR_FREE.web.colors - 1) && !off.color(order.WATERCOLOR_FREE.web.colors));
  assert.ok(off.brush(order.WATERCOLOR_FREE.web.brushes - 1) && !off.brush(order.WATERCOLOR_FREE.web.brushes));
  const otherHost = page({origin: 'https://other.example', config: null});
  await otherHost.win.RapierPlatform.environment.ready();
  assert.equal(otherHost.win.RapierPlatform.water.authorize, null, 'non-site hosts offer no watercolor Pro');
}

async function heldHydration(failCharges) {
  const h = harness(keys), inner = h.env.STRIPE_FETCH;
  let hold = false, release;
  const gate = new Promise(r => { release = r; });
  h.env.STRIPE_FETCH = async (url, ...rest) => {
    if (hold && new URL(url).pathname === '/v1/charges') { await gate; if (failCharges) throw new Error('Stripe went away'); }
    return inner(url, ...rest);
  };
  const s = session('cs_live_hydrationHeld' + (failCharges ? '0004' : '0003'), 'pi_live_00' + (failCharges ? '4' : '3'), 'cy@example.org');
  h.sessions.set(s.id, s);
  assert.equal((await hook(h, 'checkout.session.completed', s)).status, 200);
  assert.equal(h.db.purchases()[0].receipt_norm, null, 'Stripe has not sent the receipt yet');
  h.receipts.set(s.payment_intent, '3141-5926');
  hold = true;
  const waits = [], ctx = {waitUntil: p => { waits.push(p); }, passThroughOnException() {}};
  const answer = await Promise.race([worker.fetch(new Request(`${ORIGIN}/pro/thanks?session_id=${s.id}`), h.env, ctx),
    new Promise(r => setTimeout(() => r('held'), 3000))]);
  assert.notEqual(answer, 'held', 'the key response settles while receipt hydration is still held');
  assert.equal(answer.status, 200);
  assert.ok(await verifyProLicense(licenseIn(await answer.text()), keys.publicKey), 'and it carries the key');
  assert.notEqual(h.db.purchases()[0].thanks_shown_at, null, 'the one showing is spent');
  assert.ok(waits.length >= 1, 'hydration runs under the Worker lifetime');
  assert.equal(h.db.purchases()[0].receipt_norm, null, 'not stored while held');
  release();
  await Promise.all(waits);
  return h;
}
{
  const held = await heldHydration(false);
  assert.equal(held.db.purchases()[0].receipt_norm, '31415926', 'the receipt number is stored after the answer');
  const failed = await heldHydration(true);
  assert.equal(failed.db.purchases()[0].receipt_norm, null, 'a failed hydration stores nothing and the key answer already succeeded');
}

console.log('pro-server.test.mjs: Worker, D1, Stripe, receipt restore, rate limits, refunds, the build slot, platform.pro and the web gate pass.');
